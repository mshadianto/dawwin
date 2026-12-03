# Spec 003 — Tahlil: Data Analytics ala IDEA/ACL + Macro

Status: diimplementasi Des 2026. Sudah melalui review independen (sesi terpisah); keputusan hasil review ada di bagian akhir.

## Tujuan
Auditor bisa mengimpor data transaksi (CSV/XLSX), menjalankan uji audit standar yang biasa
dikerjakan di CaseWare IDEA atau ACL Analytics, dan merekam langkahnya sebagai **macro** yang
bisa dijalankan ulang pada data periode berikutnya. Tab baru `dataanalytics` ("Data Analytics"),
paket **Professional**.

## Keputusan desain
1. **Seluruh pemrosesan di browser.** Data klien tidak pernah dikirim ke server DAWWIN: tidak ke
   Supabase, tidak ke AI. Tabel hidup di memori selama sesi; yang disimpan hanya macro (teks skrip)
   lewat `localStorage[scopedKey("dawwin-macros")]`. Alasan: kerahasiaan data audit dan mode demo
   yang dilarang memanggil tabel Supabase.
2. **Tanpa `eval`/`Function`.** Ekspresi dan skrip di-parse sendiri (tokenizer + recursive descent)
   lalu dievaluasi atas AST. Nama field/fungsi tak dikenal = error, bukan akses objek global.
3. **Tanpa dependensi baru.** CSV: parser sendiri (deteksi pemisah `,` `;` tab `|`, kutip ganda,
   BOM). XLSX: pembaca minimal (ZIP + `DecompressionStream("deflate-raw")` + XML sheet pertama,
   shared strings, deteksi format tanggal). `.xls` lama tidak didukung.
4. **Satu bahasa untuk UI dan macro.** Setiap perintah dari form UI diterjemahkan menjadi satu baris
   skrip, dijalankan oleh interpreter yang sama, dan dicatat di Log. Macro = kumpulan baris Log.
5. **Hasil selalu berupa tabel baru** (`TO nama`), tabel sumber tidak pernah diubah (prinsip
   read-only IDEA/ACL). Setiap tabel hasil mencatat asalnya (perintah + tabel sumber) untuk jejak audit.
6. **Deterministik.** Sampling memakai PRNG ber-seed (mulberry32); seed dicatat di skrip sehingga
   sampel bisa direproduksi oleh reviewer.

## Tipe data
`number`, `date` (disimpan sebagai string ISO `YYYY-MM-DD`), `text`. Inferensi per kolom saat impor:
angka format Indonesia (`1.234.567,89`) dan internasional (`1,234,567.89`), `Rp`, kurung = negatif;
tanggal `YYYY-MM-DD`, `DD/MM/YYYY`, `DD-MM-YYYY`, `DD MMM YYYY`. Kolom dianggap bertipe X bila
>= 95% nilai tak-kosongnya valid; sisanya dilaporkan sebagai anomali tipe oleh `VERIFY`.

## Bahasa ekspresi
Operator `+ - * /`, `= <> < > <= >=`, `AND OR NOT`, kurung, literal angka, `"teks"`/`'teks'`,
tanggal `` `2026-12-31` ``. Nama field case-insensitive. Fungsi: `ABS ROUND INT MOD MIN MAX`,
`UPPER LOWER TRIM LEN SUBSTR LEFT RIGHT FIND`, `ISBLANK IF BETWEEN MATCH`, `YEAR MONTH DAY DOW AGE`,
`VALUE STRING DIGITS`.

## Perintah (sintaks skrip)
```
OPEN tabel
COMMENT teks bebas
DEFINE FIELD nama COMPUTED ekspresi
VERIFY                                      -- validasi tipe & nilai kosong per kolom
STATISTICS ON f1, f2                        -- n, total, rata-rata, min, max, std, negatif, nol
EXTRACT [FIELDS f1, f2] [IF ekspresi] TO t
SORT ON f1 [DESC], f2 [DESC] TO t
SUMMARIZE ON k1, k2 [SUBTOTAL n1, n2] TO t  -- hitung + subtotal per kelompok
CROSSTAB ON baris COLUMNS kolom [SUBTOTAL n] TO t
STRATIFY ON n [SUBTOTAL n2] (INTERVALS k | BOUNDS a,b,c) TO t
AGE ON tgl CUTOFF `tgl` [BOUNDS 0,30,60,90] [SUBTOTAL n] TO t
DUPLICATES ON k1, k2 TO t
FUZZYDUP ON teks [THRESHOLD 0.85] TO t      -- kemiripan (Levenshtein ternormalisasi), dibatasi
GAPS ON n TO t                              -- nomor urut hilang
SEQUENCE ON f TO t                          -- baris yang melanggar urutan naik
BENFORD ON n [LEADING 1|2] TO t             -- frekuensi aktual vs harapan, selisih, z-stat, MAD
OUTLIERS ON n [METHOD ZSCORE|IQR] [LIMIT x] TO t
SAMPLE RANDOM SIZE n [SEED s] TO t
SAMPLE INTERVAL k [START j] TO t
SAMPLE MUS ON n SIZE n [SEED s] TO t        -- monetary unit sampling (interval tetap, mulai acak)
JOIN KEY k WITH t2 KEY k2 [TYPE MATCHED|UNMATCHED|ALL|UNMATCHED2] TO t
APPEND t2 TO t
```
Kata kunci case-insensitive. Satu perintah per baris. Baris kosong dan `COMMENT` diabaikan.
Error menyebut nomor baris dan menghentikan macro; tabel yang sudah dihasilkan tetap ada.

## Macro
- **Rekam**: Log sesi (semua perintah sukses) bisa disimpan sebagai macro bernama.
- **Sunting**: editor teks skrip; validasi sintaks sebelum simpan.
- **Jalankan**: terhadap tabel yang sedang terbuka di sesi. Bila `OPEN x` merujuk tabel yang belum
  diimpor, macro berhenti dengan pesan "impor dulu tabel x".
- **Ekspor/impor** macro sebagai file teks `.dwmacro` supaya bisa dibagikan antar auditor.
- 3 macro contoh bawaan (uji pengadaan, uji piutang, uji jurnal) + dataset contoh sintetis
  (dibangkitkan dengan seed, berisi anomali tertanam) agar bisa dicoba tanpa data sendiri.

## Batasan v1 (disadari)
- Kapasitas mengikuti memori browser; ditargetkan lancar sampai ~200 ribu baris. `FUZZYDUP`
  dibatasi 5.000 nilai unik (O(n^2)).
- Tabel tidak dipersistenkan: tutup tab = impor ulang. (Kandidat v2: IndexedDB.)
- Tidak ada konektor database/ODBC, tidak kompatibel dengan IDEAScript/ACLScript asli.
- Tidak ada "kirim ke Temuan" otomatis (kandidat v2).

## Test
`tests/analytics-*.test.js`: parser CSV (pemisah, kutip, BOM), inferensi tipe (angka ID/EN, tanggal),
ekspresi (presedensi, fungsi, field tak dikenal = error, tanpa akses prototype), tiap perintah
terhadap fixture kecil dengan hasil yang dihitung tangan (Benford, MUS, aging, join 4 tipe,
duplikat, gap), parser skrip (error bernomor baris), determinisme sampling, pembaca XLSX
(fixture dibangun di test), macro end-to-end pada dataset contoh menemukan anomali tertanam.

## Keputusan setelah review independen
Review menemukan 8 blocker; semuanya diadopsi kecuali yang dicatat sebagai batasan.
- **Nama field**: judul kolom dinormalkan saat impor (huruf kecil, garis bawah, unik; kata kunci diberi akhiran `_`),
  judul asli disimpan sebagai label. Nama yang bukan identifier polos ditulis `[dalam kurung siku]`.
- **Tata bahasa**: seluruh baris di-tokenisasi. Tidak ada komentar `--`; komentar hanya baris `COMMENT`.
  Di dalam klausa `IF`, hanya `TO` (kedalaman kurung 0) yang mengakhiri ekspresi. `IF(`/`AGE(` di dalam ekspresi = fungsi.
  Urutan turun ditulis `DESC` (bukan `D`).
- **Semantik kosong**: aritmetika dengan kosong = kosong; pembagian nol = kosong; perbandingan `< > <= >=` dengan kosong
  selalu salah; teks dibanding tanpa beda huruf besar dan spasi tepi; beda tipe tidak pernah sama.
- **Total**: penjumlahan terkompensasi (Neumaier) dibulatkan 4 desimal. `SUMMARIZE`, `STRATIFY`, `AGE` membandingkan total
  hasil dengan sumber dan gagal bila selisih > 0,01. `JOIN` mencatat primer = cocok + tidak cocok.
- **Tipe**: nol-depan dan > 15 digit tetap teks. Gaya angka (ID/EN) dan urutan tanggal (DMY/MDY) ditebak per kolom dari
  bukti di datanya, default Indonesia; pengguna bisa mengganti tipe kolom di tampilan tabel (tercatat di Log).
  Nilai yang tidak sesuai tipe dihitung (`VERIFY`) dan diperlakukan kosong.
- **Jejak audit**: impor mencatat nama berkas, ukuran, SHA-256, lembar, jumlah baris. Tiap tabel hasil mencatat perintah,
  tabel sumber, baris masuk/keluar, waktu. Log bisa diekspor.
- **MUS**: populasi = nilai positif; nol/negatif/kosong dikeluarkan dan dilaporkan; interval = total / SIZE; titik awal acak
  (ber-seed) di (0, interval]; nilai >= interval pasti terpilih, sehingga jumlah baris bisa < SIZE. Penentuan ukuran sampel
  dan proyeksi salah saji di luar cakupan.
- **Benford**: nilai absolut; nol/kosong dikeluarkan (dua digit: bilangan bulat satu digit juga); z-stat dengan koreksi
  kontinuitas dan ambang MAD mengikuti Nigrini; peringatan bila n < 300.
- **Definisi lain**: lihat komentar tiap fungsi di `src/analytics/commands.js` (tepi strata/umur, duplikat = semua anggota
  kelompok, celah per awalan nomor, kuantil interpolasi linear, simpangan baku sampel, urutan sort tetap lintas browser,
  JOIN banyak-ke-banyak dengan peringatan kunci ganda).
- **Keamanan**: baris disimpan sebagai array dan pengelompokan memakai `Map` (aman dari `__proto__`); batas baris, kolom,
  hasil, kedalaman ekspresi, ukuran skrip, dan ukuran XLSX setelah dibuka; ekspor CSV menetralkan formula injection.
  Impor `.dwmacro` divalidasi dan dibuka di editor dulu, tidak pernah langsung dijalankan.
- **Parameter macro**: `PARAM nama = nilai` + `%nama%`; nilai ditanya saat macro dijalankan dan divalidasi menurut tipe.
- **TO**: menimpa tabel hasil diperbolehkan (agar macro bisa diulang); menimpa tabel impor = error.
- **Tidak diadopsi di v1**: Web Worker yang bisa dibatalkan (perintah berjalan sinkron), pratinjau impor terpisah
  (diganti penggantian tipe per kolom setelah impor), pilihan lembar XLSX (hanya lembar pertama, diberi tahu),
  ZIP64, ekspor XLSX.
