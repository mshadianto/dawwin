# Spec 004: Tahlil lengkap (menutup batasan v1 Data Analytics)

Status: disetujui untuk implementasi. Melanjutkan spec 003. Tanpa dependensi baru, tanpa perubahan skema/RLS/Edge Function.

## Tujuan
Menutup batasan v1 supaya modul layak dijual sebagai pengganti kerja harian IDEA/ACL untuk auditor internal:
1. Sampling statistik utuh: ukuran sampel dan evaluasi hasil (MUS dan atribut).
2. Uji tambahan: duplikat "sama-sama-beda", TOP n.
3. Macro: memanggil macro lain (`DO`), variabel hasil (`%ukuran_sampel%`, `%interval_sampel%`).
4. Berkas: `.xls` (Excel 97-2003), `.xls` palsu (HTML/teks), pilih lembar XLSX/XLS, ekspor XLSX, kertas kerja satu workbook.
5. Tabel bisa disimpan di browser (opt-in) agar tidak hilang saat tab ditutup.
6. Hasil uji bisa dikirim menjadi draf Temuan (hanya ringkasan agregat).
7. Grafik untuk Benford, stratifikasi, aging.

## Di luar cakupan (tetap batasan, dinyatakan ke pengguna)
- Konektor database/ODBC (browser tidak bisa membuka koneksi database).
- Menjalankan skrip IDEAScript/ACL asli.
- LOOP/GROUP/IF bersyarat di macro.
- `.xls` BIFF5 (Excel 95) dan `.xls` berkata sandi; `.xlsb`; ZIP64.
- Evaluasi MUS untuk kurang saji sebagai batas tersendiri (dilaporkan sebagai proyeksi saja).

## 1. Sampling statistik (`src/analytics/sampling.js`)

### Faktor keyakinan Poisson
`Q(a, x)` = fungsi gamma tak lengkap atas teregulasi (deret + pecahan berlanjut, lgamma Lanczos).
`P(X <= k; λ) = Q(k + 1, λ)`, diperluas kontinu untuk k tidak bulat.
- `reliabilityFactor(k, C)` = λ yang memenuhi `Q(k + 1, λ) = 1 - C`, **dibulatkan ke atas 2 desimal** (konservatif;
  mereproduksi tabel baku: 95% → 3,00; 4,75; 6,30; 7,76; 9,16; 10,52 dan 90% → 2,31; 3,89; 5,33).
- `confidenceFactor(r, C)` untuk rasio r = salah saji diharapkan / salah saji tertoleransi (0 <= r < 1):
  λ yang memenuhi `Q(r·λ + 1, λ) = 1 - C`, dibulatkan ke atas 2 desimal (95%: r=0 → 3,00; 0,1 → 3,68; 0,2 → 4,63; 0,5 → 11,54).
- CONFIDENCE dalam persen, 50 sampai 99,9.

### `SIZE MUS ON field CONFIDENCE c TOLERABLE tm [EXPECTED em] [TO t]`
Populasi BV = total nilai positif field (sama dengan `SAMPLE MUS`). Syarat: tm > 0, 0 <= em < tm, r = em/tm <= 0,9.
`CF = confidenceFactor(r, c)`, interval `J = tm / CF`, ukuran `n = ceil(BV / J)`.
Hasil: tabel `parameter, nilai` (populasi, baris positif, keyakinan, tertoleransi, diharapkan, faktor keyakinan, interval, ukuran sampel).
Variabel: `%ukuran_sampel%` = n, `%interval_sampel%` = J (4 desimal).

### `SIZE ATTRIBUTE CONFIDENCE c TOLERABLE tr [EXPECTED er] [TO t]`
tr, er dalam persen; 0 < tr <= 50; 0 <= er < tr. n terkecil (1..5000) dengan `BinomCDF(ceil(er·n) ; n, tr) <= 1 - c`.
Tidak ditemukan sampai 5000 → error. Tanpa koreksi populasi terbatas (dicatat). Uji baku: 95/5/0 → 59; 95/5/1 → 93; 95/10/0 → 29; 90/5/0 → 45.
Variabel: `%ukuran_sampel%`.

### `SAMPLE MUS` (perubahan)
Menetapkan `%interval_sampel%` = interval yang dipakai.

### `EVALUATE MUS ON buku AUDITED audit INTERVAL j CONFIDENCE c [TOLERABLE tm] [TO t]`
Tabel aktif = sampel yang sudah diisi nilai audit. Baris dengan buku <= 0 atau kosong dilewati (dihitung). Nilai audit kosong pada
baris berbuku positif → **error** (sampel belum selesai diaudit), menyebut jumlah baris.
Per baris: selisih = buku - audit; tainting t = selisih / buku.
- buku >= j (strata atas): selisih dipakai apa adanya (diketahui, tidak diproyeksikan).
- buku < j: lebih saji (t > 0) diurutkan t menurun: t1 >= t2 ...; proyeksi_i = t_i · j;
  cadangan_i = (RF(i) - RF(i-1) - 1) · t_i · j, dengan RF = reliabilityFactor(·, c).
- Presisi dasar = RF(0) · j.
- **Batas atas salah saji** = presisi dasar + Σ proyeksi + Σ cadangan + Σ lebih saji strata atas.
- Kurang saji (t < 0): dilaporkan sebagai proyeksi (|t| · j, atau selisih pada strata atas); tidak mengurangi batas atas.
Hasil: satu baris per baris bersalah saji (no baris sampel, buku, audit, selisih, tainting, jenis, proyeksi, cadangan) + ringkasan di catatan dan `meta.stats`.
Dengan TOLERABLE: kesimpulan "batas atas <= tertoleransi: dapat diterima" atau sebaliknya.
Hitung tangan (j=100.000, 95%): salah saji (10.000→5.000), (20.000→18.000), (150.000→140.000)
→ presisi 300.000; proyeksi 50.000 + 10.000; cadangan 0,75·50.000 + 0,55·10.000 = 43.000; strata atas 10.000; batas atas 413.000.

### `EVALUATE ATTRIBUTE (ERRORS k | IF ekspresi) [SIZE n] CONFIDENCE c [TOLERABLE tr] [TO t]`
n default = jumlah baris tabel aktif; dengan IF, k = jumlah baris yang memenuhi. Tepat salah satu dari ERRORS/IF.
Batas atas tingkat penyimpangan = p yang memenuhi `BinomCDF(k; n, p) = 1 - c` (Clopper-Pearson satu sisi). k = n → 100%.
Uji: n=59, k=0, 95% → 4,95%.

## 2. Uji tambahan (`commands.js`)
- `DUPLICATES ON kunci... DIFFERENT field`: kelompok berkunci sama yang punya > 1 nilai berbeda pada `field`
  (kosong diabaikan; teks dibanding tanpa beda huruf besar/spasi tepi). Keluaran: semua anggota kelompok + `jumlah_duplikat`, `nilai_berbeda`.
  Contoh: vendor + jumlah sama, nomor faktur berbeda.
- `TOP n ON field [LOWEST]`: n baris dengan nilai terbesar (atau terkecil); kosong dikeluarkan; seri diputus urutan asal. 1 <= n <= 100.000.

## 3. Macro (`script.js`)
- `DO "nama macro"` / `DO nama`: menjalankan macro tersimpan lain (cocok nama tanpa beda huruf besar; `opts.macros` = [{name, script}]).
  Kedalaman maksimum 5; memanggil diri sendiri (langsung/tidak langsung) terhenti oleh batas kedalaman dengan pesan jelas.
  PARAM di macro anak memakai nilai parameter induk bila bernama sama, selain itu nilai bawaannya.
  Tabel aktif dan variabel hasil anak terbawa kembali ke induk. Log anak diberi awalan nama macro. Error di anak menghentikan induk,
  nomor baris = baris `DO` di induk, pesan memuat baris di anak.
  `parseScript` tidak memvalidasi isi macro yang dipanggil (hanya sintaks baris `DO`).
- Variabel hasil: perintah boleh mengembalikan `meta.vars`; `runScript` menyimpannya sebagai parameter angka dan mencatat di log.
  `parseScript` mendaftarkan placeholder `ukuran_sampel`/`interval_sampel` setelah `SIZE ...`/`SAMPLE MUS` agar validasi statis lolos.
  `%nama%` yang belum terdefinisi saat dijalankan tetap error.

## 4. Berkas
### `src/analytics/xls.js`: `readXLS(buffer, {sheetName, maxRows})` → `{sheetNames, sheet, headers, rows}` (bentuk sama dengan `readXLSX`)
- Kontainer CFB (sektor 512/4096, FAT, DIFAT, mini stream). Stream `Workbook` atau `Book`.
- BIFF8 saja (BOF versi 0x0600); selain itu error "simpan ulang sebagai .xlsx". `FILEPASS` → error berkata sandi.
- Rekaman: BOUNDSHEET, SST (+CONTINUE, termasuk string terpotong di batas rekaman dengan byte opsi ulang), LABELSST, LABEL, RSTRING,
  NUMBER, RK, MULRK, FORMULA (nilai tersimpan angka; teks lewat STRING; boolean; error → kosong), BOOLERR, FORMAT, XF, DATEMODE (1904).
- Tanggal: XF → format id; bawaan (14-22, 27-36, 45-47, 50-58) atau kode kustom yang memuat d/m/y/h/s → `YYYY-MM-DD`.
- Batas: ukuran stream <= 300 MB, jumlah sektor dibatasi panjang berkas, rantai FAT berulang → error (anti loop), kolom < 16384, `maxRows`.
- Semua pembacaan offset dicek batasnya; berkas rusak → Error berbahasa Indonesia, tidak pernah hang.
### Penciuman isi (`src/analytics/importFile.js`)
`sniff(bytes)`: `PK\x03\x04` → xlsx; `D0 CF 11 E0` → xls; teks diawali `<` yang memuat `<table` → tabel HTML; selain itu CSV/teks.
Dipakai tanpa memandang ekstensi (banyak sistem mengekspor HTML/teks berekstensi `.xls`).
`readHTMLTable(text)`: tabel pertama; `<tr>`/`<td>`/`<th>`; tag dibuang; entitas di-decode; **tidak pernah** dimasukkan ke DOM (tanpa innerHTML).
### Pilih lembar
Workbook dengan > 1 lembar: dialog daftar lembar (centang, default lembar pertama); tiap lembar terpilih menjadi tabel sendiri.
### `src/analytics/xlsxWrite.js`: `writeXLSX([{name, table}])` → `Uint8Array` (async)
ZIP dengan CRC-32; deflate-raw lewat `CompressionStream` bila ada, selain itu tanpa kompresi. Teks = `inlineStr` (tidak pernah formula,
jadi aman dari formula injection); angka = `<v>`; tanggal = serial dengan gaya tanggal; kosong dilewati. Karakter kontrol XML dibuang.
Nama lembar: <= 31 karakter, tanpa `[]:*?/\`, unik. Baris per lembar <= 1.048.575 (lebih → error). Baris 1 = nama field, dibekukan.
Uji: bolak-balik `writeXLSX` → `readXLSX` mempertahankan nilai dan tipe.
### Kertas kerja
Satu workbook: lembar `Ringkasan` (daftar tabel hasil: nama, perintah, sumber, baris masuk/keluar, catatan, waktu), lembar `Log`,
lalu satu lembar per tabel hasil (bukan tabel impor). Tabel hasil > 50.000 baris dipotong di kertas kerja dengan catatan di Ringkasan.

## 5. Simpan tabel di browser (`src/analytics/store.js`)
- **Opt-in**, default mati. Saklar "Simpan data di browser ini" dengan peringatan: jangan aktifkan di komputer bersama.
  Pilihan disimpan di `localStorage[scopedKey("dawwin-tahlil-simpan")]`.
- IndexedDB `scopedKey("dawwin-tahlil")`, store `tables` (kunci = nama tabel) dan `state` (log, tabel aktif). Terpisah per tenant.
- Hanya tabel yang berubah (identitas objek) yang ditulis ulang; tabel yang dihapus dari ruang kerja dihapus dari store.
  `planSave(prev, next)` murni dan diuji. Tulis ditunda 800 ms.
- Saat modul dibuka dengan saklar hidup: muat kembali. Gagal baca/tulis (kuota, mode privat) → pesan, aplikasi tetap jalan di memori.
- Tombol "Hapus data tersimpan" menghapus database itu. Mematikan saklar menawarkan penghapusan. Tidak ada penghapusan otomatis.
- Data tetap hanya di perangkat pengguna; tidak ada yang dikirim ke Supabase/AI. CLAUDE.md diperbarui.

## 6. Kirim ke Temuan
- `App.jsx` meneruskan `data`/`setData` ke tab `dataanalytics`.
- Tombol "JADIKAN TEMUAN" pada tabel hasil (bukan tabel impor) membuka dialog berisi draf yang bisa disunting:
  judul = `[Analitik] <label uji> pada <tabel sumber>`; kondisi = perintah, tabel sumber, baris masuk/keluar, catatan hasil, tanggal uji.
  Kriteria/sebab/akibat/rekomendasi kosong (diisi auditor); rating `medium`; status `open`.
- **Yang dikirim hanya teks ringkasan itu.** Isi baris tabel tidak pernah ikut. Dialog menyatakannya, karena di mode tenant temuan
  disinkronkan ke server. Pengguna melihat teks persisnya sebelum menyimpan.
- ID temuan = `F` + (nomor terbesar yang ada + 1), 3 digit.
- Mode tenant tanpa hak tulis (`canWrite` salah): tombol nonaktif dengan penjelasan.

## 7. Grafik
`meta.chart = {label, series: [{field, name}]}` diisi BENFORD (aktual vs harapan %), STRATIFY dan AGE (jumlah baris).
Tab menggambar batang SVG sederhana (tanpa pustaka), dengan nilai tertulis; tabel tetap sumber kebenaran.

## UI
Form untuk perintah baru; pilihan `.xls`; tombol EKSPOR XLSX, KERTAS KERJA, JADIKAN TEMUAN; saklar simpan.
Macro bawaan "Sampling Audit" diganti: `SIZE MUS` → `SAMPLE MUS SIZE %ukuran_sampel%` → acak.
Macro bawaan pengadaan ditambah uji sama-sama-beda dan TOP 10.

## Keamanan dan privasi
- Parser biner (`xls.js`, ZIP) memperlakukan berkas sebagai tidak tepercaya: cek batas tiap offset, batas ukuran, anti loop.
- HTML dari berkas tidak pernah dirender; hanya teks sel yang diambil.
- Tidak ada `eval`/`Function`. Tidak ada jaringan. Tidak ada kredensial baru.
- Draf Temuan hanya memuat agregat; pengguna meninjau sebelum menyimpan.
- IndexedDB per tenant; opt-in; tombol hapus.

## Pengujian
`tests/analytics-sampling.test.js` (faktor vs tabel baku, ukuran, evaluasi hitung tangan), `tests/analytics-files.test.js`
(fixture `.xls` asli buatan LibreOffice di `tests/fixtures/`: multi-lembar, tanggal, angka, teks panjang lintas CONTINUE, unicode;
berkas rusak/terpotong; HTML berekstensi xls; bolak-balik XLSX; `planSave`), tambahan di `analytics-engine`/`analytics-script`
(DIFFERENT, TOP, DO, variabel hasil). IndexedDB dan dialog diuji lewat Playwright pada build.

## Rollback
Revert commit. IndexedDB yang sudah dibuat pengguna tidak tersentuh aplikasi lama (diabaikan).

## Keputusan setelah review independen
Reviewer (sesi terpisah) menghitung ulang semua angka contoh dan menyatakannya benar, lalu menemukan 4 blocker dan 9 hal penting.
Semuanya diadopsi; bagian di atas yang bertentangan dengan daftar ini dianggap diganti.
- **Floating point**: jumlah penyimpangan diharapkan = `ceil(er·n − 1e-9)`; uji tambahan 95/5/2 → 181.
- **Pembulatan**: solver bagi-dua 200 langkah; faktor = `ceil(x·100 − 1e-7) / 100`; `%interval_sampel%` dibulatkan **ke bawah** 4 desimal;
  batas atas atribut dibulatkan **ke atas** 2 desimal (n=59, k=0 → 4,96%); kesimpulan TOLERABLE memakai nilai sebelum dibulatkan.
- **Kasus tepi sampling**: populasi 0, interval <= 0, k > n, SIZE < jumlah baris IF, sampel tanpa baris positif → error.
  tm >= populasi → n = 1 dengan peringatan. Tainting > 1 (nilai audit negatif) tetap dihitung, diberi peringatan di catatan.
- **EVALUATE MUS**: klausa opsional `POPULATION bv`. Bila diisi, jumlah titik yang tersirat dari sampel
  (baris < j dihitung 1; baris >= j dihitung buku/j) dibandingkan dengan bv/j; selisih > maks(2, 10%) → PERINGATAN di catatan
  (interval atau sampel mungkin tidak cocok). Catatan `SAMPLE MUS` (populasi, interval, seed) ikut ke kertas kerja.
- **Kirim ke Temuan**: klaim "hanya agregat" diganti. Draf bawaan = label uji, jumlah baris masuk/keluar, tanggal, catatan hasil
  (buatan sistem: hitungan/total/nama tabel). Teks perintah (bisa memuat literal filter) hanya ikut bila dicentang.
  Dialog menyatakan: teks ini tersimpan sebagai temuan dan, pada mode akun, tersinkron ke server seperti temuan lain; isi baris tidak ikut;
  periksa dulu. ID: nomor terbesar berpola `F<angka>` + 1.
- **Parser .xls**: batas langkah untuk rantai DIFAT, FAT, miniFAT (= jumlah sektor); direktori dibaca linear; sector shift 9/12, mini 6;
  alokasi mengikuti rantai nyata; jumlah teks SST divalidasi terhadap ukuran stream; BOUNDSHEET <= 1.000; hanya lembar terpilih diurai;
  total sel (baris × lebar) <= 20 juta (juga diterapkan ke pembaca XLSX); stream <= 100 MB.
- **Parser HTML**: pemindai satu lintasan (tanpa regex malas); isi `<script>`/`<style>` dilewati; entitas numerik tidak valid dibuang
  (juga diperbaiki di pembaca XLSX); `colspan` mengisi sel kosong; tabel bersarang diratakan; BOM UTF-8/UTF-16 dikenali saat decode.
- **IndexedDB**: nama database = tenant + id pengguna (mode tanpa login: satu database per profil browser, dengan peringatan).
  Tidak ada penghapusan implisit: `planSave` hanya menulis tabel yang berubah; penghapusan hanya saat pengguna menutup tabel
  atau menekan "Hapus data tersimpan" (aman untuk dua tab). Keluar akun tidak menghapus; data tidak dimuat untuk pengguna lain.
- **DO**: `DO "nama" [WITH p = nilai, ...]`. Lingkup anak terisolasi: PARAM anak memakai bawaannya kecuali diisi lewat WITH
  (divalidasi menurut tipe PARAM anak). Hanya variabel hasil (`ukuran_sampel`, `interval_sampel`; nama dicadangkan, tidak boleh
  dipakai PARAM) dan tabel/tabel aktif yang kembali ke induk. Siklus dideteksi lewat tumpukan panggilan (pesan memuat rantainya);
  kedalaman <= 5; anggaran total 2.000 perintah per eksekusi. Nama macro ganda (tanpa beda huruf besar) → error.
  Validasi statis: setelah `DO`, variabel hasil dianggap mungkin terdefinisi; saat dijalankan tetap error bila belum ada.
- **Ekspor XLSX**: XML lembar dibangun per potongan dan dialirkan ke kompresor (tidak pernah satu string raksasa);
  nama lembar unik tanpa beda huruf besar setelah dipotong 31 karakter.
- **DIFFERENT**: nilai dibanding dengan aturan kunci yang sama dengan pengelompokan (angka dan teks tidak pernah sama).
