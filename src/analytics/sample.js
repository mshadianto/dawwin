// Dataset contoh sintetis (ber-seed, berisi anomali tertanam) dan macro bawaan (spec 003).
// Tidak ada data nyata: nama vendor dan pegawai fiktif.

import { buildTable } from "./table.js";
import { rng } from "./commands.js";

const pad = (n, w) => String(n).padStart(w, "0");
const iso = (y, m, d) => `${y}-${pad(m, 2)}-${pad(d, 2)}`;

const VENDORS = [
  ["V001", "PT Sinar Jaya Abadi", "01.234.567.8-011.000"], ["V002", "CV Mitra Sejahtera", "02.345.678.9-012.000"],
  ["V003", "PT Nusantara Teknologi", "03.456.789.0-013.000"], ["V004", "PT Karya Bersama Mandiri", "04.567.890.1-014.000"],
  ["V005", "CV Berkah Abadi", "05.678.901.2-015.000"], ["V006", "PT Global Solusi Prima", "06.789.012.3-016.000"],
  ["V007", "PT Anugerah Cipta Media", "07.890.123.4-017.000"], ["V008", "CV Tiga Saudara", "08.901.234.5-018.000"],
  ["V009", "PT Mega Konstruksi Utama", "09.012.345.6-019.000"], ["V010", "PT Lintas Data Persada", "10.123.456.7-020.000"],
  ["V011", "PT. Sinar Jaya Abadi", "11.234.567.8-021.000"],        // mirip V001
  ["V012", "CV Mitra Sejahtra", "02.345.678.9-012.000"],           // mirip V002, NPWP sama
];
const STAFF = ["Andi", "Budi", "Citra", "Dewi", "Eko", "Fitri"];
const MANAGERS = ["Hendra", "Indah", "Joko"];
const UNITS = ["Umum", "TI", "Keuangan", "Operasional", "SDM"];

/** Tabel `pengadaan` (transaksi) dan `vendor` (master). Anomali: lihat komentar di bawah. */
export function sampleProcurement(seed = 2026) {
  const r = rng(seed);
  const pick = list => list[Math.floor(r() * list.length)];
  const rows = [];
  let po = 1000;
  for (let i = 0; i < 600; i++) {
    po++;
    if (i === 120 || i === 121 || i === 305 || i === 480) po++;         // nomor PO hilang (4 celah)
    const month = 1 + Math.floor(r() * 12);
    let day = 1 + Math.floor(r() * 28);
    let dow = new Date(Date.UTC(2026, month - 1, day)).getUTCDay();
    if (dow === 0) day += 1; else if (dow === 6) day += 2;              // hari kerja
    if (day > 28) day -= 7;
    const vendor = VENDORS[Math.floor(r() * 10)];
    const amount = Math.round(10 ** (5.3 + r() * 3) / 100) * 100;       // mendekati Benford
    rows.push([`PO-${po}`, `F-${pad(5000 + i, 6)}`, iso(2026, month, day), vendor[0], amount, pick(UNITS), pick(STAFF), pick(MANAGERS)]);
  }
  const set = (i, patch) => { rows[i] = rows[i].map((v, c) => (patch[c] === undefined ? v : patch[c])); };
  // 1. Faktur ganda: nomor faktur + vendor + nilai sama, dibayar dua kali.
  [[40, 41], [210, 260], [333, 334], [501, 560]].forEach(([a, b]) => set(b, [undefined, rows[a][1], undefined, rows[a][3], rows[a][4]]));
  // 2. Pemecahan pengadaan tepat di bawah batas persetujuan Rp 50 juta.
  [70, 71, 72, 150, 151, 152, 153, 290, 291, 400, 401, 402].forEach((i, k) => set(i, [undefined, undefined, undefined, "V008", 49000000 + k * 75000, "Umum", "Eko"]));
  // 3. Transaksi akhir pekan.
  set(88, [undefined, undefined, "2026-03-14"]); set(189, [undefined, undefined, "2026-06-21"]); set(377, [undefined, undefined, "2026-09-05"]); set(455, [undefined, undefined, "2026-11-15"]);
  // 4. Vendor tidak ada di master.
  set(99, [undefined, undefined, undefined, "V099"]); set(245, [undefined, undefined, undefined, "V099"]); set(512, [undefined, undefined, undefined, "V077"]);
  // 5. Pembuat = penyetuju (tidak ada pemisahan fungsi).
  [130, 275, 430].forEach(i => set(i, [undefined, undefined, undefined, undefined, undefined, undefined, "Hendra", "Hendra"]));
  // 6. Nilai pencilan.
  set(345, [undefined, undefined, undefined, "V009", 4750000000]);
  // 7. Vendor mirip (V011, V012) dipakai bertransaksi.
  set(160, [undefined, undefined, undefined, "V011"]); set(420, [undefined, undefined, undefined, "V012"]);
  // 8. Tagihan berulang: vendor + nilai sama, nomor faktur berbeda (lolos dari uji faktur ganda biasa).
  [[225, 226], [537, 538]].forEach(([a, b]) => set(b, [undefined, undefined, undefined, rows[a][3], rows[a][4]]));
  const fmtID = n => n.toLocaleString("id-ID");
  const pengadaan = buildTable("pengadaan",
    ["No PO", "No Faktur", "Tanggal", "Vendor ID", "Jumlah", "Unit", "Pembuat", "Penyetuju"],
    rows.map(x => [x[0], x[1], x[2], x[3], fmtID(x[4]), x[5], x[6], x[7]]), { file: "contoh-pengadaan (sintetis)" });
  const vendor = buildTable("vendor", ["Vendor ID", "Nama Vendor", "NPWP"], VENDORS.map(v => v.slice()), { file: "contoh-vendor (sintetis)" });
  return { pengadaan, vendor };
}

/** Tabel `piutang` untuk uji aging. */
export function sampleReceivables(seed = 77) {
  const r = rng(seed);
  const rows = [];
  for (let i = 0; i < 180; i++) {
    const offset = Math.floor(r() ** 2 * 400) - 20;                     // sebagian besar baru, ekor panjang
    const due = new Date(Date.UTC(2026, 11, 31) - offset * 86400000);
    const amount = Math.round(10 ** (5.5 + r() * 2.3) / 1000) * 1000;
    rows.push([`INV-${pad(2000 + i, 5)}`, `C${pad(1 + Math.floor(r() * 40), 3)}`, due.toISOString().slice(0, 10).split("-").reverse().join("/"), amount.toLocaleString("id-ID")]);
  }
  return buildTable("piutang", ["No Invoice", "Pelanggan", "Jatuh Tempo", "Saldo"], rows, { file: "contoh-piutang (sintetis)" });
}

export const BUILTIN_MACROS = [
  {
    id: "builtin-pengadaan", name: "Uji Pengadaan (11 uji)", builtin: true, needs: ["pengadaan", "vendor"],
    script: [
      "COMMENT Uji substantif pengadaan. Butuh tabel: pengadaan, vendor.",
      "PARAM batas_persetujuan = 50000000",
      "OPEN pengadaan",
      "VERIFY TO p0_verifikasi",
      "STATISTICS ON jumlah TO p1_statistik",
      "DUPLICATES ON no_faktur, vendor_id TO p2_faktur_ganda",
      "GAPS ON no_po TO p3_po_hilang",
      "EXTRACT IF jumlah >= %batas_persetujuan% * 0.95 AND jumlah < %batas_persetujuan% TO p4_dekat_batas",
      "EXTRACT IF WEEKEND(tanggal) TO p5_akhir_pekan",
      "EXTRACT IF pembuat = penyetuju TO p6_tanpa_pemisahan_fungsi",
      "JOIN KEY vendor_id WITH vendor KEY vendor_id TYPE UNMATCHED TO p7_vendor_tak_terdaftar",
      "BENFORD ON jumlah LEADING 1 TO p8_benford",
      "OUTLIERS ON jumlah METHOD ZSCORE LIMIT 3 TO p9_pencilan",
      "SUMMARIZE ON vendor_id SUBTOTAL jumlah TO p10_per_vendor",
      "OPEN vendor",
      "FUZZYDUP ON nama_vendor THRESHOLD 0.85 TO p11_vendor_mirip",
      "DUPLICATES ON npwp TO p12_npwp_ganda",
      "OPEN pengadaan",
      "DUPLICATES ON vendor_id, jumlah DIFFERENT no_faktur TO p13_tagihan_berulang",
      "TOP 10 ON jumlah TO p14_sepuluh_terbesar",
    ].join("\n"),
  },
  {
    id: "builtin-piutang", name: "Umur Piutang (Aging)", builtin: true, needs: ["piutang"],
    script: [
      "COMMENT Umur piutang per tanggal cutoff. Butuh tabel: piutang.",
      "PARAM cutoff = `2026-12-31`",
      "OPEN piutang",
      "AGE ON jatuh_tempo CUTOFF %cutoff% BOUNDS 0,30,60,90,180 SUBTOTAL saldo TO u1_umur",
      "EXTRACT IF AGE(jatuh_tempo, %cutoff%) >= 90 TO u2_lebih_90_hari",
      "SUMMARIZE ON pelanggan SUBTOTAL saldo TO u3_per_pelanggan",
      "STRATIFY ON saldo INTERVALS 5 TO u4_strata_saldo",
    ].join("\n"),
  },
  {
    id: "builtin-sampling", name: "Sampling Audit (ukuran, MUS, acak)", builtin: true, needs: ["pengadaan"],
    script: [
      "COMMENT Sampling utuh: hitung ukuran sampel, lalu pilih. Seed dicatat agar sampel bisa direproduksi.",
      "COMMENT Setelah sampel diuji, isi kolom nilai audit lalu jalankan EVALUATE MUS dengan interval dari catatan s1.",
      "PARAM keyakinan = 95",
      "PARAM salah_saji_tertoleransi = 1000000000",
      "PARAM salah_saji_diharapkan = 0",
      "PARAM seed = 2026",
      "OPEN pengadaan",
      "SIZE MUS ON jumlah CONFIDENCE %keyakinan% TOLERABLE %salah_saji_tertoleransi% EXPECTED %salah_saji_diharapkan% TO s0_ukuran_mus",
      "SAMPLE MUS ON jumlah SIZE %ukuran_sampel% SEED %seed% TO s1_sampel_mus",
      "SIZE ATTRIBUTE CONFIDENCE %keyakinan% TOLERABLE 5 EXPECTED 0 TO s2_ukuran_atribut",
      "SAMPLE RANDOM SIZE %ukuran_sampel% SEED %seed% TO s3_sampel_acak",
    ].join("\n"),
  },
];
