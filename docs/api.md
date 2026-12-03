# DAWWIN API dan MCP

Menghubungkan data audit organisasi Anda ke aplikasi lain (REST API) dan ke asisten AI (server MCP).
Tersedia untuk paket Professional dan Enterprise. Spec teknis: `docs/specs/005-api-key-mcp.md`.

## 1. Membuat API key
Masuk ke DAWWIN sebagai **owner** atau **admin** → kaki sidebar → **API & MCP** → isi nama, pilih hak, **Buat kunci**.
- Kunci (`dwk_…`) hanya ditampilkan **sekali**. DAWWIN menyimpan hash-nya saja.
- Hak **Baca saja** (bawaan) atau **Baca + tulis temuan**.
- Maksimal 10 kunci aktif per organisasi. Kunci bisa dicabut kapan saja.
- Kunci berhenti bekerja bila dicabut, kedaluwarsa, langganan berakhir, atau pembuatnya bukan lagi owner/admin.

Setiap permintaan membawa header:
```
Authorization: Bearer dwk_xxxxxxxx
```
Batas: 60 permintaan per menit per kunci (lebih → `429`, coba lagi setelah 60 detik). Body maksimal 100 KB.
API ini untuk pemakaian server ke server: permintaan dari halaman web (ber-header `Origin`) ditolak.

## 2. REST API
Alamat dasar: `https://dawwin.mshadianto.id/api/v1`

| Metode | Path | Hak | Keterangan |
|---|---|---|---|
| GET | `/me` | baca | Organisasi, paket, nama dan hak kunci |
| GET | `/reports` | baca | Daftar LHA. `limit` (1-200, bawaan 50), `offset` |
| GET | `/reports/{id}` | baca | Satu LHA dengan temuan, indikator fraud, profil risiko |
| GET | `/lha-findings` | baca | Temuan LHA. Filter `report_id`, `risk_type`, `q` (min. 3 huruf/angka), `limit`, `offset` |
| GET | `/fraud-indicators` | baca | Indikator fraud. Filter `report_id`, `severity`, `limit`, `offset` |
| GET | `/audit` | baca | Penugasan audit berjalan: info, tim, COSO, rekap temuan |
| GET | `/audit/findings` | baca | Temuan penugasan (C4R). Filter `status`, `rating` |
| POST | `/audit/findings` | tulis | Tambah temuan. Wajib `title`, `condition` |
| PATCH | `/audit/findings/{id}` | tulis | Ubah temuan, mis. `F003` |

Field temuan yang bisa ditulis: `title` (200), `condition`, `criteria`, `cause`, `effect`, `recommendation`, `managementResponse` (masing-masing 5.000 karakter),
`rating` (`high`/`medium`/`low`), `status` (`open`/`in_progress`/`closed`), `pic` (120), `domain` (120), `targetDate` (`YYYY-MM-DD`).
Field lain ditolak (`422`); teks yang terlalu panjang ditolak, tidak dipotong. Temuan buatan API diberi `source: "api"`, dan setiap perubahan tercatat (kunci, waktu, ID temuan).

Contoh:
```bash
curl -H "Authorization: Bearer $DAWWIN_KEY" "https://dawwin.mshadianto.id/api/v1/lha-findings?q=pengadaan&limit=10"

curl -X POST -H "Authorization: Bearer $DAWWIN_KEY" -H "Content-Type: application/json" \
  -d '{"title":"SLA tindak lanjut terlewati","condition":"Tiket #812 belum ditutup 14 hari setelah tenggat","rating":"medium"}' \
  https://dawwin.mshadianto.id/api/v1/audit/findings

curl -X PATCH -H "Authorization: Bearer $DAWWIN_KEY" -H "Content-Type: application/json" \
  -d '{"status":"in_progress","pic":"Budi"}' https://dawwin.mshadianto.id/api/v1/audit/findings/F003
```

Galat selalu berbentuk `{"error": {"code": "...", "message": "..."}}`:
`401` kunci salah/dicabut/kedaluwarsa · `403` hak, paket, langganan, atau origin · `404` · `409` konflik atau dokumen belum ada · `413` · `422` validasi · `429` · `503`.

Catatan: bila seseorang sedang menyunting temuan di aplikasi pada saat API menulis, aplikasinya memuat versi terbaru dari server dan ketikannya yang belum tersimpan (sekitar 1,5 detik terakhir) perlu diulang.

## 3. Server MCP
Alamat: `https://dawwin.mshadianto.id/mcp` (Streamable HTTP, header `Authorization` yang sama).
Mendukung spesifikasi MCP 2026-07-28 (tanpa handshake) dan klien lama berbasis `initialize` (2025-03-26 sampai 2025-11-25).

Claude Code:
```bash
claude mcp add --transport http dawwin https://dawwin.mshadianto.id/mcp --header "Authorization: Bearer dwk_xxxxxxxx"
```
Klien yang memakai berkas konfigurasi (Cursor, VS Code, `.mcp.json`):
```json
{ "mcpServers": { "dawwin": { "type": "http", "url": "https://dawwin.mshadianto.id/mcp", "headers": { "Authorization": "Bearer dwk_xxxxxxxx" } } } }
```

| Tool | Hak | Fungsi |
|---|---|---|
| `dawwin_info` | baca | Organisasi, paket, hak kunci |
| `list_lha_reports` | baca | Daftar LHA |
| `get_lha_report` | baca | Satu LHA lengkap |
| `search_lha_findings` | baca | Cari temuan LHA |
| `list_fraud_indicators` | baca | Indikator fraud |
| `get_audit_workspace` | baca | Ringkasan penugasan audit |
| `list_audit_findings` | baca | Temuan penugasan audit |
| `create_audit_finding` | tulis | Tambah draf temuan |
| `update_audit_finding` | tulis | Ubah temuan |

Pengaman khusus MCP: asisten AI **tidak bisa menutup temuan atau mengubah rating**; itu dilakukan auditor di aplikasi (atau integrasi lewat REST). Daftar dibatasi 50 baris per panggilan.
Untuk asisten AI, pakai kunci **Baca saja** kecuali memang perlu menulis: isi LHA adalah teks pihak ketiga dan bisa memuat kalimat yang mencoba mengarahkan asisten.

## 4. Yang belum ada
- Login OAuth untuk MCP. Konektor yang hanya menerima OAuth (mis. konektor kustom di aplikasi web Claude atau ChatGPT) belum bisa dipakai; klien yang mendukung header bisa.
- Webhook keluar, unggah LHA lewat API.
- Data Analytics: datanya diproses di browser dan tidak pernah dikirim ke server, jadi tidak ada di API.
