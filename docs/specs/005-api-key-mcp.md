# Spec 005: API key, REST API, dan server MCP

Status: disetujui untuk implementasi (permintaan pemilik produk: "berikan fasilitas API Key atau MCP biar bisa konek dengan apps lain").

## Tujuan
Tenant berbayar bisa menghubungkan data DAWWIN miliknya ke aplikasi lain (n8n, Make, skrip, BI) lewat REST API,
dan ke asisten AI (Claude Desktop/Code, Cursor, VS Code) lewat server MCP. Autentikasi dengan API key yang dibuat dan
dicabut sendiri oleh owner/admin tenant.

## Di luar cakupan v1
- OAuth untuk MCP (dibutuhkan konektor Claude.ai web dan ChatGPT; v1 hanya header `Authorization: Bearer`).
- Kunci di dalam URL (rawan bocor lewat log/riwayat); webhook keluar; unggah/parsing LHA lewat API.
- Data Tahlil (Data Analytics): tidak pernah ada di server, jadi tidak ada di API.
- Pengguna lisensi tanpa akun (mode demo): tidak punya data di server, jadi tidak punya API.

## Model ancaman
Batas kepercayaan: (1) internet → Edge Function `api` (kunci, path, query, body JSON-RPC tidak tepercaya);
(2) Edge Function → PostgREST (memakai JWT berumur pendek); (3) browser owner/admin → RPC kelola kunci.
Aset: data audit tenant (temuan, LHA, indikator fraud), kunci API, `JWT_SECRET`.

| Ancaman | Mitigasi |
|---|---|
| Menebak/mencuri kunci | 244 bit acak; hanya hash SHA-256 yang disimpan; kunci tampil sekali; cabut kapan saja; kedaluwarsa opsional; `last_used_at` terlihat |
| Lintas tenant (IDOR) | Semua kueri data dijalankan sebagai **pengguna pembuat kunci** lewat JWT 60 detik, sehingga RLS yang sudah diuji (0001) tetap menjadi pagar; handler tidak pernah memakai service role untuk data |
| Eskalasi hak | Kunci `read` tidak bisa menulis (dicek di handler); kunci `write` tetap tunduk pada peran pembuatnya (viewer ditolak RLS dan dicek lebih dulu); pembuat keluar dari tenant → kunci mati |
| Injeksi filter PostgREST | Parameter divalidasi dengan allowlist (UUID, enum, angka); teks pencarian disaring ke huruf/angka/spasi/`.-_` maks 100 karakter |
| DoS | Batas 120 permintaan/menit per kunci (di database, satu transaksi dengan resolve); body maks 100 KB; `limit` maks 200; kunci berformat salah ditolak tanpa menyentuh database |
| Bocor lewat galat/log | Galat generik ke klien; kunci dan hash tidak pernah di-log |
| CSRF/DNS rebinding | Tanpa cookie; permintaan ber-`Origin` di luar allowlist ditolak 403; tidak ada header CORS wildcard |
| Penyangkalan | `last_used_at`, `created_by`, `revoked_at`, `revoked_by` tersimpan |

## 1. Database: `supabase/migrations/0003_api_keys.sql`
Tabel `api_keys`: `id uuid pk`, `tenant_id` (FK cascade), `created_by uuid` (FK auth.users, cascade), `name text` (1..60),
`key_prefix text` (12 karakter pertama, untuk tampilan), `key_hash text unique` (hex SHA-256), `scope text check in ('read','write')`,
`created_at`, `expires_at null`, `last_used_at null`, `revoked_at null`, `revoked_by null`, `window_start timestamptz`, `window_count int`.
RLS aktif **tanpa policy**; `REVOKE ALL` dari anon/authenticated. Semua akses lewat fungsi SECURITY DEFINER (`search_path = public, pg_temp`):

- `create_api_key(p_name text, p_scope text default 'read', p_expires_days int default null) returns jsonb` — untuk `authenticated`.
  Syarat: pemanggil owner/admin; tenant berpaket `professional`/`enterprise` dan masih aktif; kunci aktif tenant < 10;
  nama 1..60 setelah trim; scope valid; `p_expires_days` null atau 1..3650.
  Kunci = `dwk_` + 64 hex dari dua `gen_random_uuid()`. Mengembalikan `{id, key, key_prefix, name, scope, expires_at}`; `key` tidak pernah bisa diambil lagi.
- `list_api_keys() returns table(id, name, key_prefix, scope, created_at, expires_at, last_used_at, revoked_at, created_by_email)` — owner/admin; hanya tenant sendiri; tanpa hash.
- `revoke_api_key(p_id uuid) returns boolean` — owner/admin tenant yang sama; idempoten.
- `api_key_resolve(p_hash text) returns jsonb` — **hanya service_role**. Satu transaksi: cari kunci, tolak bila dicabut (`revoked`),
  kedaluwarsa (`expired`), pembuat bukan lagi anggota tenant itu (`orphaned`), paket bukan professional/enterprise (`plan`), langganan habis
  (`subscription_inactive`), atau > 120 permintaan dalam jendela 60 detik (`rate_limited`). Lolos → perbarui `last_used_at` + hitungan jendela,
  kembalikan `{ok:true, key_id, key_name, scope, user_id, role, tenant:{id,name,plan,active_until}}`. Kunci tak dikenal → `{ok:false, reason:'invalid'}`.
Hak eksekusi dicabut dari PUBLIC/anon; diberikan persis seperti di atas. Test di `tests/rls.test.js`.

## 2. Edge Function `supabase/functions/api/` (`handler.ts` teruji Vitest, `index.ts` wiring Deno)
Dependensi yang disuntik: `resolveKey(hash)`, `rest(userId, {method, path, query, body, prefer})` → `{status, data}`, `allowedOrigins`, `log`, `now`.
`index.ts`: menandatangani JWT HS256 (`role: service_role` 30 dtk untuk resolve; `role: authenticated, sub: user_id` 60 dtk untuk data)
dengan `JWT_SECRET` dari env, lalu `fetch` ke PostgREST internal. Tidak ada dependensi baru.

Autentikasi: `Authorization: Bearer dwk_…` atau `X-API-Key`. Format `^dwk_[0-9a-f]{64}$`; selain itu 401 tanpa menyentuh database.
Galat: `{error: {code, message}}` (REST). 401 `invalid_key`/`revoked`/`expired`; 403 `plan`/`subscription_inactive`/`orphaned`/`scope`/`origin`;
429 `rate_limited` (+ `Retry-After: 60`); 404; 405; 413; 422 `validation`; 409 `conflict`; 503 `unavailable`.

### REST, prefiks `/api/v1`
| Metode + path | Scope | Isi |
|---|---|---|
| GET `/me` | read | tenant (nama, paket, aktif sampai), nama kunci, scope |
| GET `/reports` | read | LHA: `limit` (1..200, bawaan 50), `offset` |
| GET `/reports/{id}` | read | satu LHA + temuan, indikator fraud, profil risiko |
| GET `/lha-findings` | read | filter `report_id`, `risk_type`, `q` (judul/kondisi), `limit`, `offset` |
| GET `/fraud-indicators` | read | filter `report_id`, `severity` (low/medium/high/critical), `limit`, `offset` |
| GET `/audit` | read | dokumen kerja audit: info, penilaian COSO, jumlah temuan/observasi/rencana aksi, versi |
| GET `/audit/findings` | read | temuan dokumen kerja; filter `status`, `rating` |
| POST `/audit/findings` | write | tambah temuan (C4R). Wajib `title`, `condition`. ID = `F` + (nomor terbesar + 1) |
| PATCH `/audit/findings/{id}` | write | ubah field yang diizinkan |
Daftar mengembalikan `{data: [...], limit, offset}`. Field temuan yang boleh ditulis (allowlist, teks dipotong): `title` (200), `condition`/`criteria`/`cause`/
`effect`/`recommendation`/`managementResponse` (5000), `rating` (high/medium/low), `status` (open/in_progress/closed), `pic` (120), `targetDate` (YYYY-MM-DD atau kosong), `domain` (120).
Tulis memakai kontrol versi yang sama dengan aplikasi: `PATCH audit_documents?slug=eq.default&version=eq.N`; 0 baris → baca ulang dan coba lagi (maks 3) → 409.
Dokumen belum ada → 409 `no_document` ("buka aplikasi sekali untuk membuat dokumen"). Pengguna yang sedang menyunting di aplikasi akan memuat versi server (perilaku konflik yang sudah ada).

### MCP, endpoint `POST /mcp` (Streamable HTTP, respons `application/json`)
Dua era dilayani di endpoint yang sama (spesifikasi 2026-07-28 "dual-era"):
- **Modern (2026-07-28)**: tanpa handshake. Wajib header `MCP-Protocol-Version` = `_meta["io.modelcontextprotocol/protocolVersion"]` dan `Mcp-Method` = `method`
  (untuk `tools/call`, `Mcp-Name` = `params.name`, mendukung sentinel `=?base64?…?=`); tidak cocok → 400 `-32020`. Versi tak didukung → 400 `-32022` dengan `supported`.
  Metode: `server/discover`, `tools/list`, `tools/call`; lainnya → 404 `-32601`. Hasil membawa `resultType: "complete"` dan
  `_meta["io.modelcontextprotocol/serverInfo"]`; `tools/list` dan `server/discover` membawa `ttlMs` + `cacheScope: "private"`.
- **Legacy (2025-03-26, 2025-06-18, 2025-11-25)**: `initialize` (mengembalikan versi klien bila didukung, selain itu 2025-11-25), `notifications/*` → 202,
  `ping`, `tools/list`, `tools/call`; metode lain → 200 dengan galat `-32601`. Tanpa sesi (`Mcp-Session-Id` diabaikan).
Era ditentukan per permintaan: ada `_meta` versi protokol modern atau header `MCP-Protocol-Version: 2026-07-28` → modern; selain itu legacy.
GET/DELETE → 405. Batch (array) → 400. Permintaan tanpa kunci valid → 401 + `WWW-Authenticate: Bearer`.

Tool (daftar tetap untuk semua kunci, urutan deterministik; tool tulis menolak kunci `read` lewat `isError`):
`dawwin_info`, `list_lha_reports`, `get_lha_report`, `search_lha_findings`, `list_fraud_indicators`, `get_audit_workspace`,
`list_audit_findings`, `create_audit_finding`, `update_audit_finding`. Tiap tool punya `inputSchema` (JSON Schema, `additionalProperties: false`),
`annotations` (`readOnlyHint`), dan mengembalikan `content: [{type:"text", text: JSON}]` + `structuredContent`. Argumen divalidasi oleh kode yang sama dengan REST.
Galat eksekusi tool → hasil `isError: true` (bukan galat protokol). Isi data dikembalikan sebagai data, tanpa instruksi tambahan.

## 3. UI (`src/auth/ApiKeysPanel.jsx`, dibuka dari panel akun)
Hanya mode tenant dan peran owner/admin. Daftar kunci (nama, awalan, scope, dibuat, terakhir dipakai, kedaluwarsa, status), buat kunci
(nama, scope baca / baca+tulis, masa berlaku 30/90/365 hari/tanpa batas), cabut (konfirmasi). Kunci baru tampil **sekali** dengan tombol salin,
contoh `curl`, dan konfigurasi MCP siap tempel. Kunci tidak pernah disimpan di localStorage. Paket tidak memenuhi → penjelasan + tautan langganan.
Dokumentasi: `docs/api.md`.

## 4. Infrastruktur (Grigitan)
Kontainer baru `dawwin-sb-api` (edge-runtime yang sama, `--main-service /home/deno/functions/api`, 127.0.0.1:8234, env `JWT_SECRET`, `REST_URL=http://dawwin-sb-rest:3000`, `ALLOWED_ORIGINS`).
Terpisah dari `dawwin-sb-functions` supaya galat API tidak menjatuhkan ai-proxy. Caddy: `handle /api/v1/*` dan `handle /mcp*` → 127.0.0.1:8234 (sebelum `handle /api/*`).
Migrasi dijalankan di `dawwin-sb-db` setelah `pg_dump`. Rollback: hapus dua blok Caddy + hentikan kontainer; tabel boleh tetap ada (tidak dipakai).

## Pengujian
- `tests/rls.test.js`: buat/daftar/cabut oleh tiap peran, tenant lain tidak melihat, hash tidak terbaca, resolve hanya service role, tiap alasan penolakan, batas laju, batas 10 kunci.
- `tests/api.test.js`: autentikasi, tiap endpoint dan filter, validasi dan sanitasi, scope, konflik versi, kedua era MCP (header mismatch, versi tak didukung, discover, tools/list, tools/call, isError), Origin.
- Live: buat tenant uji, kunci baca dan tulis, panggil REST dengan curl dan MCP dengan klien SDK resmi, pastikan tenant lain tidak terlihat, lalu hapus tenant uji.

## Keputusan setelah review independen
Reviewer (sesi terpisah) menemukan 3 blocker dan 14 hal penting. Semuanya diadopsi kecuali yang ditandai; bagian di atas yang bertentangan dianggap diganti.
- **Scope dijaga database, bukan hanya handler.** JWT data membawa klaim `dwk_scope` dan `dwk_key_id`. Policy `RESTRICTIVE` `api_token_no_insert/update/delete`
  di kedelapan tabel data menolak semua tulis/hapus langsung dari token API, apa pun scope-nya. Fungsi kelola kunci menolak token API.
- **Tanpa service role.** Resolve dijalankan sebagai role `dawwin_api_resolver` (NOLOGIN, hanya EXECUTE `api_key_resolve`). `JWT_SECRET` hanya ada di `index.ts`.
- **Tulis atomik + jejak.** Satu fungsi `api_finding_write(p_id, p_fields)` (SECURITY DEFINER; `SELECT … FOR UPDATE`; menolak bila `findings` bukan array;
  tidak pernah menimpa dokumen) dan tabel append-only `api_audit_log` (kunci, aksi, ID temuan, versi sebelum/sesudah). Tidak ada lagi baca-ubah-tulis di Edge.
  `created_by` memakai `ON DELETE SET NULL`; kunci tanpa pembuat = `orphaned`.
- **Isi body**: objek dibangun dari allowlist; field tak dikenal, tipe salah, atau terlalu panjang → 422 (tidak dipotong diam-diam); `\u0000` ditolak;
  server menambah `source: "api"` dan `updatedAt`. ID path `^F\d{1,6}$`; ID ganda di dokumen → 409.
- **Pencarian `q`**: ASCII `[A-Za-z0-9 .-]`, minimal 3 karakter setelah disaring (kurang → 422), selalu dikutip ganda di dalam `or=(…)`.
- **URL PostgREST**: nama tabel dan `select` konstan; query, `Prefer`, `Range` klien tidak pernah diteruskan; `tenant_id=eq.` eksplisit di samping RLS; timeout 10 detik; `offset` ≤ 100.000.
- **Batas**: 60 permintaan/menit per kunci (10 kunci → 600/menit per tenant); 20 kunci dibuat per tenant per 24 jam; kunci kedaluwarsa tidak dihitung aktif.
  Kunci salah: cache negatif hash 60 detik dan penghitung gagal per IP (20 per 5 menit → 429) di memori (satu instans), IP dari `X-Forwarded-For` yang diisi Caddy.
- **Body** dibaca mengalir dan diputus di 100 KB.
- **Hanya `Authorization: Bearer`**; `X-API-Key` dihapus.
- **Pembuat kunci** harus tetap owner/admin tenant itu dan tidak diblokir (`banned_until`); turun peran, pindah tenant, atau diblokir → `orphaned`.
- **Era MCP** (tabel keputusan, diuji): `initialize` → selalu legacy. Ada `_meta` versi → modern: header `MCP-Protocol-Version` harus sama (−32020), versi harus 2026-07-28 (−32022),
  `Mcp-Method` harus sama, `tools/call` wajib `Mcp-Name`. Tanpa `_meta` versi: header 2026-07-28 → −32020; header versi tak dikenal → −32022; header kosong atau versi legacy → legacy.
  Notifikasi (tanpa `id`) → 202. `id` bukan string/angka atau `jsonrpc` bukan "2.0" → 400 −32600.
- **Prompt injection**: lewat MCP, `update_audit_finding` tidak bisa menutup temuan (`status: closed`) atau mengubah `rating`; itu hanya lewat REST atau aplikasi.
  Deskripsi tool menyatakan isi yang dikembalikan adalah data tidak tepercaya. UI membuat kunci `read` secara bawaan. MCP membatasi `limit` 50 dan ukuran respons 200 KB.
- **401 tanpa `WWW-Authenticate`** (agar klien tidak memulai discovery OAuth yang tidak ada). Caddy hanya mencocokkan `/mcp` dan `/api/v1/*`.
- **Origin** diperiksa sebelum kunci; `Origin` apa pun di luar allowlist (termasuk `null`) → 403. Klien berbasis browser tidak didukung di v1.
- Tidak diadopsi sekarang: `statement_timeout` per role (mengubah perilaku seluruh aplikasi; data tenant masih kecil dan `limit` dibatasi 200) — dicatat sebagai pekerjaan lanjutan.
