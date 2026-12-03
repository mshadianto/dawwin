import { describe, it, expect } from "vitest";
import { parseCSV, toCSV } from "../src/analytics/csv.js";
import { buildTable, parseNumber, parseDate, safeNames, sum, makeTable } from "../src/analytics/table.js";
import { compile, leadingDigits } from "../src/analytics/expr.js";
import * as cmd from "../src/analytics/commands.js";

const T = (name, headers, rows) => buildTable(name, headers, rows.map(r => r.map(String)));
const col = (t, name) => { const i = t.columns.findIndex(c => c.name === name); return t.rows.map(r => r[i]); };

describe("CSV", () => {
  it("koma, kutip, kutip ganda, baris baru dalam kutip, BOM", () => {
    const r = parseCSV('﻿a,b,c\r\n1,"x, y","dia bilang ""hai"""\r\n2,"baris\nbaru",z\r\n');
    expect(r.headers).toEqual(["a", "b", "c"]);
    expect(r.rows).toEqual([["1", "x, y", 'dia bilang "hai"'], ["2", "baris\nbaru", "z"]]);
  });
  it("deteksi titik koma dan tab; baris pendek dilengkapi", () => {
    expect(parseCSV("a;b;c\n1;2\n").rows).toEqual([["1", "2", ""]]);
    expect(parseCSV("a\tb\n1\t2").delimiter).toBe("\t");
  });
  it("ekspor menetralkan formula injection hanya pada teks", () => {
    const t = makeTable("t", [{ name: "nama", type: "text" }, { name: "n", type: "number" }], [["=HYPERLINK(1)", -5], ["+62", 1], ["@x", 2], ["biasa", 3]]);
    expect(toCSV(t).split("\r\n")).toEqual(["nama,n", "'=HYPERLINK(1),-5", "'+62,1", "'@x,2", "biasa,3"]);
  });
});

describe("inferensi tipe", () => {
  it("angka Indonesia dan internasional", () => {
    expect(parseNumber("1.234.567,89")).toBe(1234567.89);
    expect(parseNumber("1,234,567.89")).toBe(1234567.89);
    expect(parseNumber("Rp 1.500.000")).toBe(1500000);
    expect(parseNumber("(2.500,50)")).toBe(-2500.5);
    expect(parseNumber("-12")).toBe(-12);
    expect(parseNumber("12,5")).toBe(12.5);
    expect(parseNumber("1.234", "ID")).toBe(1234);
    expect(parseNumber("1.234", "EN")).toBe(1.234);
    expect(parseNumber("abc")).toBe(null);
    expect(parseNumber("12.34.56")).toBe(null);
  });
  it("pengenal ber-nol-depan dan bilangan > 15 digit tetap teks", () => {
    expect(parseNumber("00123")).toBe(null);
    expect(parseNumber("3174012345678901")).toBe(null);
    const t = T("t", ["NIK", "Rekening", "Nilai"], [["3174012345678901", "0012345", "10"], ["3174012345678902", "0012346", "20"]]);
    expect(t.columns.map(c => c.type)).toEqual(["text", "text", "number"]);
    expect(t.rows[0][1]).toBe("0012345");
  });
  it("tanggal: ISO, DD/MM/YYYY (default), nama bulan, tanggal mustahil", () => {
    expect(parseDate("2026-02-28")).toBe("2026-02-28");
    expect(parseDate("03/04/2026")).toBe("2026-04-03");
    expect(parseDate("03/04/2026", "MDY")).toBe("2026-03-04");
    expect(parseDate("5 Agustus 2026")).toBe("2026-08-05");
    expect(parseDate("31/02/2026")).toBe(null);
  });
  it("kolom tanggal MDY terdeteksi hanya bila ada bukti", () => {
    expect(T("t", ["tgl"], [["01/13/2026"], ["02/01/2026"]]).rows[1][0]).toBe("2026-02-01");
    expect(T("t", ["tgl"], [["13/01/2026"], ["02/01/2026"]]).rows[1][0]).toBe("2026-01-02");
  });
  it("gaya angka ditentukan per kolom; nilai tak valid dihitung dan dianggap kosong", () => {
    const t = T("t", ["a"], [["1.250.000,50"], ["2.500"], ...Array.from({ length: 30 }, () => ["100"]), ["n/a"]]);
    expect(t.columns[0].type).toBe("number");
    expect(t.rows[1][0]).toBe(2500);
    expect(t.columns[0].invalid).toBe(1);
    expect(t.rows[32][0]).toBe(null);
  });
  it("nama kolom: aman, unik, kata kunci dihindari, __proto__ tidak berbahaya", () => {
    expect(safeNames(["Tgl Faktur", "Jumlah (Rp)", "TO", "Jumlah (Rp)", "", "__proto__", "2024"])).toEqual(["tgl_faktur", "jumlah_rp", "to_", "jumlah_rp_2", "kolom_5", "proto", "k_2024"]);
    const t = T("t", ["__proto__", "constructor"], [["a", "b"]]);
    expect(t.rows[0]).toEqual(["a", "b"]);
    expect({}.a).toBeUndefined();
  });
  it("sum terkompensasi", () => {
    expect(sum([0.1, 0.2, 0.3])).toBe(0.6);
    expect(sum(Array.from({ length: 1000 }, () => 0.01))).toBe(10);
  });
});

describe("ekspresi", () => {
  const t = T("t", ["jumlah", "nama", "tgl", "kosong"], [["1500", "PT Abc", "2026-03-14", ""], ["-200", "cv xyz", "2026-03-16", ""]]);
  const ev = (src, row = 0) => compile(src, t)(t.rows[row]);
  it("presedensi dan kurung", () => {
    expect(ev("1 + 2 * 3")).toBe(7);
    expect(ev("(1 + 2) * 3")).toBe(9);
    expect(ev("-jumlah + 10")).toBe(-1490);
    expect(ev("jumlah > 1000 AND NOT nama = 'x' OR FALSE")).toBe(true);
  });
  it("teks dibanding tanpa beda huruf besar; kosong tidak pernah memenuhi perbandingan", () => {
    expect(ev('nama = "pt abc"')).toBe(true);
    expect(ev("kosong > 0")).toBe(false);
    expect(ev("kosong < 0")).toBe(false);
    expect(ev("kosong + 1")).toBe(null);
    expect(ev("jumlah / 0")).toBe(null);
    expect(ev("ISBLANK(kosong)")).toBe(true);
  });
  it("fungsi", () => {
    expect(ev("ABS(jumlah)", 1)).toBe(200);
    expect(ev("ROUND(jumlah / 7, 2)")).toBe(214.29);
    expect(ev("MOD(jumlah, 1000)")).toBe(500);
    expect(ev("UPPER(LEFT(nama, 2))")).toBe("PT");
    expect(ev('FIND("abc", nama)')).toBe(true);
    expect(ev("BETWEEN(jumlah, 1000, 2000)")).toBe(true);
    expect(ev('MATCH(nama, "x", "PT ABC")')).toBe(true);
    expect(ev('IF(jumlah > 0, "debit", "kredit")', 1)).toBe("kredit");
    expect(ev("YEAR(tgl) * 100 + MONTH(tgl)")).toBe(202603);
    expect(ev("DOW(tgl)")).toBe(6);                       // 14 Maret 2026 = Sabtu
    expect(ev("WEEKEND(tgl)")).toBe(true);
    expect(ev("WEEKEND(tgl)", 1)).toBe(false);
    expect(ev("AGE(tgl, `2026-03-31`)")).toBe(17);
    expect(ev("tgl >= `2026-03-15`", 1)).toBe(true);
  });
  it("field/fungsi tak dikenal = error; tidak ada akses ke objek global", () => {
    expect(() => compile("tidak_ada > 1", t)).toThrow(/tidak ada di tabel/);
    expect(() => compile("constructor", t)).toThrow(/tidak ada di tabel/);
    expect(() => compile("__proto__", t)).toThrow();
    expect(() => compile("EVAL(1)", t)).toThrow(/tidak dikenal/);
    expect(() => compile("TOSTRING(1)", t)).toThrow(/tidak dikenal/);
    expect(() => compile("jumlah >", t)).toThrow();
    expect(() => compile("1 2", t)).toThrow(/Tidak terduga/);
  });
  it("kosong: hanya = dan <> yang bisa benar; ekspresi terlalu dalam ditolak", () => {
    expect(ev("kosong = kosong")).toBe(true);
    expect(ev("kosong <> 5")).toBe(true);
    expect(ev("kosong >= kosong")).toBe(false);
    expect(ev("NOT (kosong < 1)")).toBe(true);
    expect(() => compile("(".repeat(100) + "1" + ")".repeat(100), t)).toThrow(/terlalu rumit/);
  });
  it("digit terdepan", () => {
    expect(leadingDigits(4750000000, 1)).toBe(4);
    expect(leadingDigits(-0.0123, 2)).toBe(12);
    expect(leadingDigits(0, 1)).toBe(null);
    expect(leadingDigits(7, 2)).toBe(null);
    expect(leadingDigits(7.5, 2)).toBe(75);
  });
});

describe("perintah", () => {
  const trx = T("trx", ["no", "vendor", "jumlah", "tgl"], [
    [1, "A", 100, "2026-12-31"], [2, "B", 250, "2026-12-01"], [3, "a ", 100, "2026-11-01"], [5, "C", 900, "2026-09-15"],
    [6, "B", 50, "2026-06-01"], [9, "C", 0, ""], [10, "D", -40, "2027-01-05"],
  ]);

  it("STATISTICS", () => {
    const r = cmd.statistics(trx, { fields: ["jumlah"], to: "s" }).rows[0];
    expect(r.slice(0, 4)).toEqual(["jumlah", 7, 0, 1360]);
    expect(r[5]).toBe(-40); expect(r[6]).toBe(900);
    expect(r.slice(8, 12)).toEqual([5, 1, 1, 1440]);
  });
  it("SUMMARIZE: kunci teks dinormalisasi, total kontrol cocok", () => {
    const s = cmd.summarize(trx, { keys: ["vendor"], subtotals: ["jumlah"], to: "s" });
    expect(s.rows.map(r => [r[0], r[1], r[3]])).toEqual([["A", 2, 200], ["B", 2, 300], ["C", 2, 900], ["D", 1, -40]]);
    expect(s.meta.controlTotals[0]).toEqual({ field: "jumlah", source: 1360, result: 1360 });
  });
  it("STRATIFY dengan BOUNDS: tepi kiri inklusif, strata terakhir tertutup, di luar batas dilaporkan", () => {
    const s = cmd.stratify(trx, { field: "jumlah", bounds: [0, 100, 900], to: "s" });
    expect(s.rows.map(r => [r[0], r[3], r[5]])).toEqual([["< 0", 1, -40], ["0 s.d. < 100", 2, 50], ["100 s.d. 900", 4, 1350]]);
    expect(sum(s.rows.map(r => r[5]))).toBe(1360);
  });
  it("STRATIFY INTERVALS merekonsiliasi jumlah baris", () => {
    const s = cmd.stratify(trx, { field: "jumlah", intervals: 4, to: "s" });
    expect(sum(s.rows.map(r => r[3]))).toBe(7);
  });
  it("AGE: kelompok [0,30) [30,60) [60,90) >=90, setelah cutoff, kosong", () => {
    const a = cmd.age(trx, { field: "tgl", cutoff: "2026-12-31", bounds: [0, 30, 60, 90], subtotal: "jumlah", to: "a" });
    expect(a.rows.map(r => [r[0], r[1], r[3]])).toEqual([
      ["< 0 hari (setelah cutoff)", 1, -40], ["0 - 29 hari", 1, 100], ["30 - 59 hari", 1, 250], ["60 - 89 hari", 1, 100], [">= 90 hari", 2, 950], ["(tanggal kosong)", 1, 0],
    ]);
  });
  it("DUPLICATES: semua anggota kelompok, kunci majemuk", () => {
    const d = cmd.duplicates(trx, { keys: ["vendor", "jumlah"], to: "d" });
    expect(d.rows.map(r => [r[0], r[4]])).toEqual([[1, 2], [3, 2]]);
  });
  it("GAPS: angka dan nomor berawalan", () => {
    expect(cmd.gaps(trx, { field: "no", to: "g" }).rows).toEqual([[null, 4, 4, 1], [null, 7, 8, 2]]);
    const inv = T("inv", ["no"], [["INV-0001"], ["INV-0002"], ["INV-0005"], ["KW-10"], ["KW-12"]]);
    expect(cmd.gaps(inv, { field: "no", to: "g" }).rows).toEqual([["INV-", 3, 4, 2], ["KW-", 11, 11, 1]]);
  });
  it("SEQUENCE", () => {
    const s = T("s", ["no"], [[1], [2], [5], [4], [6]]);
    expect(cmd.sequence(s, { field: "no", to: "q" }).rows).toEqual([[4, 4, 5]]);
  });
  it("SORT: stabil, turun, kosong di akhir", () => {
    const s = cmd.sort(trx, { keys: [{ field: "tgl", desc: true }], to: "s" });
    expect(col(s, "no")).toEqual([10, 1, 2, 3, 5, 6, 9]);
  });
  it("EXTRACT dengan FIELDS", () => {
    const e = cmd.extract(trx, { fields: ["no"], predicate: compile("jumlah >= 250", trx), to: "e" });
    expect(e.rows).toEqual([[2], [5]]);
  });
  it("CROSSTAB", () => {
    const c = cmd.crosstab(T("c", ["unit", "status", "n"], [["TI", "open", 5], ["TI", "closed", 2], ["SDM", "open", 1], ["TI", "open", 3]]), { row: "unit", column: "status", subtotal: "n", to: "x" });
    expect(c.columns.map(x => x.name)).toEqual(["unit", "closed", "open", "total"]);
    expect(c.rows).toEqual([["SDM", 0, 1, 1], ["TI", 2, 8, 10]]);
  });
  it("BENFORD: frekuensi, harapan, MAD; populasi yang patuh dinyatakan sesuai", () => {
    const t = T("b", ["x"], [[1], [1], [1], [2], [2], [3], [4], [5], [9], [0]]);
    const b = cmd.benford(t, { field: "x", leading: 1, to: "b" });
    expect(b.meta.stats.n).toBe(9); expect(b.meta.stats.excluded).toBe(1);
    expect(b.rows[0].slice(0, 3)).toEqual([1, 3, 2.7093]);     // 9 * log10(2)
    expect(b.rows[0][3]).toBe(33.3333);
    const obey = T("o", ["x"], Array.from({ length: 5000 }, (_, i) => [Math.round(10 ** (2 + ((i * 0.6180339887) % 1) * 4))]));
    expect(cmd.benford(obey, { field: "x", to: "b" }).meta.stats.verdict).toMatch(/^sangat sesuai|^sesuai/);
    const fake = T("f", ["x"], Array.from({ length: 900 }, (_, i) => [5000 + (i % 400) * 10]));
    expect(cmd.benford(fake, { field: "x", to: "b" }).meta.stats.verdict).toBe("TIDAK sesuai");
    expect(cmd.benford(obey, { field: "x", leading: 2, to: "b" }).rows.length).toBe(90);
  });
  it("BENFORD z-stat memakai koreksi kontinuitas 1/(2n) (Nigrini)", () => {
    const t = T("z", ["x"], [...Array.from({ length: 40 }, () => [1]), ...Array.from({ length: 60 }, () => [2])]);
    // digit 1: |0,40 - 0,30103| - 1/200 = 0,09397; / sqrt(0,30103 * 0,69897 / 100) = 2,0486
    expect(cmd.benford(t, { field: "x", to: "b" }).rows[0][6]).toBeCloseTo(2.0486, 3);
  });
  it("OUTLIERS z-score dan IQR", () => {
    const t = T("o", ["x"], [...Array.from({ length: 20 }, (_, i) => [100 + i]), [100000]]);
    expect(cmd.outliers(t, { field: "x", to: "o" }).rows.map(r => r[0])).toEqual([100000]);
    expect(cmd.outliers(t, { field: "x", method: "IQR", to: "o" }).rows.map(r => r[0])).toEqual([100000]);
  });
  it("FUZZYDUP: mirip tapi tidak identik; bentuk badan usaha diabaikan", () => {
    const t = T("v", ["nama"], [["PT Sinar Jaya Abadi"], ["PT. Sinar Jaya Abadi"], ["CV Mitra Sejahtera"], ["CV Mitra Sejahtra"], ["PT Lain Sekali"]]);
    const f = cmd.fuzzydup(t, { field: "nama", threshold: 0.85, to: "f" });
    expect(f.rows.map(r => [r[0], r[1]]).sort()).toEqual([["CV Mitra Sejahtra", "CV Mitra Sejahtera"], ["PT Sinar Jaya Abadi", "PT. Sinar Jaya Abadi"]]);
    expect(f.rows.find(r => r[0].includes("Sinar"))[2]).toBe(1);
  });
  it("sampling: deterministik per seed, tanpa pengembalian, interval", () => {
    const big = T("p", ["n"], Array.from({ length: 100 }, (_, i) => [i + 1]));
    const a = cmd.sampleRandom(big, { size: 10, seed: 7, to: "s" }).rows.map(r => r[0]);
    expect(cmd.sampleRandom(big, { size: 10, seed: 7, to: "s" }).rows.map(r => r[0])).toEqual(a);
    expect(cmd.sampleRandom(big, { size: 10, seed: 8, to: "s" }).rows.map(r => r[0])).not.toEqual(a);
    expect(new Set(a).size).toBe(10);
    expect(a).toEqual([...a].sort((x, y) => x - y));
    expect(cmd.sampleInterval(big, { interval: 25, start: 5, to: "s" }).rows.map(r => r[0])).toEqual([5, 30, 55, 80]);
    expect(() => cmd.sampleRandom(big, { size: 101, to: "s" })).toThrow(/melebihi populasi/);
  });
  it("MUS: interval = total/size, nilai >= interval pasti terpilih, nol/negatif dikeluarkan", () => {
    const t = T("m", ["v"], [[100], [0], [5000], [200], [-50], [300], [400]]);
    const m = cmd.sampleMUS(t, { field: "v", size: 3, seed: 1, to: "s" });
    expect(m.meta.stats.population).toBe(6000);
    expect(m.meta.stats.interval).toBe(2000);
    expect(m.meta.stats.excluded).toBe(2);
    const picked = m.rows.map(r => r[0]);
    expect(picked).toContain(3);                                  // 5000 >= interval
    expect(sum(m.rows.map(r => r[r.length - 1]))).toBe(3);        // tepat 3 titik sampel
    expect(m.meta.stats.start).toBeGreaterThan(0); expect(m.meta.stats.start).toBeLessThanOrEqual(2000);
    expect(cmd.sampleMUS(t, { field: "v", size: 3, seed: 1, to: "s" }).rows).toEqual(m.rows);
  });
  it("JOIN: empat tipe, rekonsiliasi primer, kunci teks vs angka, kunci ganda diperingatkan", () => {
    const p = T("p", ["id", "v"], [["1", "x"], ["2", "y"], ["3", "z"], ["", "kosong"]]);
    const s = T("s", ["kode", "nama"], [["1", "satu"], ["2", "dua"], ["2", "dua lagi"], ["9", "sembilan"]]);
    const opt = type => ({ keys: ["id"], keys2: ["kode"], type, to: "j" });
    const m = cmd.join(p, s, opt("MATCHED"));
    expect(m.rows.map(r => [r[0], r[3]])).toEqual([[1, "satu"], [2, "dua"], [2, "dua lagi"]]);
    expect(m.meta.stats).toMatchObject({ primary: 4, matchedPrimary: 2, unmatchedPrimary: 2, duplicateSecondaryKeys: 1 });
    expect(cmd.join(p, s, opt("UNMATCHED")).rows.map(r => r[1])).toEqual(["z", "kosong"]);
    expect(cmd.join(p, s, opt("ALL")).rows.length).toBe(5);
    expect(cmd.join(p, s, opt("UNMATCHED2")).rows.map(r => r[1])).toEqual(["sembilan"]);
    const lead = T("l", ["kode"], [["001"], ["002"]]);
    expect(cmd.join(p, lead, { keys: ["id"], keys2: ["kode"], type: "MATCHED", to: "j" }).rows.length).toBe(0);
    const clash = cmd.join(p, T("q", ["id", "v"], [["1", "lain"]]), { keys: ["id"], keys2: ["id"], to: "j" });
    expect(clash.columns.map(c => c.name)).toEqual(["id", "v", "id_2", "v_2"]);
  });
  it("APPEND menurut nama field", () => {
    const a = T("a", ["id", "x"], [[1, "a"]]), b = T("b", ["x", "y", "id"], [["b", 9, 2]]);
    const r = cmd.append(a, b, { to: "u" });
    expect(r.columns.map(c => c.name)).toEqual(["id", "x", "y"]);
    expect(r.rows).toEqual([[1, "a", null], [2, "b", 9]]);
  });
  it("nilai seperti __proto__ aman sebagai kunci kelompok", () => {
    const t = T("t", ["k", "n"], [["__proto__", 1], ["constructor", 2], ["__proto__", 3], ["toString", 4]]);
    expect(cmd.summarize(t, { keys: ["k"], subtotals: ["n"], to: "s" }).rows.map(r => [r[0], r[3]])).toEqual([["constructor", 2], ["toString", 4], ["__proto__", 4]]);
    expect(cmd.crosstab(t, { row: "k", column: "k", to: "c" }).rows.length).toBe(3);
    expect({}.polluted).toBeUndefined();
  });
  it("tipe field salah ditolak dengan pesan jelas", () => {
    expect(() => cmd.benford(trx, { field: "vendor", to: "b" })).toThrow(/dibutuhkan angka/);
    expect(() => cmd.age(trx, { field: "jumlah", cutoff: "2026-12-31", to: "a" })).toThrow(/dibutuhkan tanggal/);
  });
});

describe("perintah tambahan (spec 004)", () => {
  const t = buildTable("t", ["faktur", "vendor", "jumlah", "ket"], [
    ["F1", "V1", "100", "a"], ["F2", "v1 ", "100", "b"],       // vendor+jumlah sama, faktur beda
    ["F3", "V2", "200", "c"], ["F3", "V2", "200", "d"],        // faktur sama (duplikat biasa, bukan "beda")
    ["F4", "V3", "300", "e"], ["", "V3", "300", "f"],          // satu faktur kosong: kosong diabaikan
    ["F5", "V4", "", "g"], ["F6", "V4", "", "h"],              // jumlah kosong tetapi vendor terisi: kunci tidak kosong semua
    ["F7", "V5", "50", "i"],
  ]);
  it("DUPLICATES DIFFERENT: kunci sama, field lain berbeda", () => {
    const r = cmd.duplicates(t, { keys: ["vendor", "jumlah"], different: "faktur", to: "d" });
    expect(col(r, "faktur")).toEqual(["F1", "F2", "F5", "F6"]);
    expect(col(r, "jumlah_duplikat")).toEqual([2, 2, 2, 2]);
    expect(col(r, "nilai_berbeda")).toEqual([2, 2, 2, 2]);
    expect(r.meta.note).toBe("2 kelompok berkunci sama dengan faktur berbeda, 4 baris.");
    expect(cmd.duplicates(t, { keys: ["vendor", "jumlah"], to: "d" }).rows.length).toBe(8);       // tanpa DIFFERENT: perilaku lama
    expect(() => cmd.duplicates(t, { keys: ["vendor"], different: "vendor", to: "d" })).toThrow(/tidak boleh termasuk field kunci/);
  });
  it("DIFFERENT: angka dan teks tidak pernah sama; huruf besar/spasi diabaikan", () => {
    const m = makeTable("m", [{ name: "k", type: "text" }, { name: "v", type: "text" }], [["a", "X"], ["a", " x "], ["b", 1], ["b", "1"]]);
    expect(col(cmd.duplicates(m, { keys: ["k"], different: "v", to: "d" }), "k")).toEqual(["b", "b"]);
  });
  it("TOP: terbesar/terkecil, kosong dikeluarkan, seri diputus urutan asal", () => {
    const r = cmd.top(t, { field: "jumlah", count: 3, to: "x" });
    expect(col(r, "no_baris")).toEqual([5, 6, 3]);
    expect(col(r, "jumlah")).toEqual([300, 300, 200]);
    expect(col(cmd.top(t, { field: "jumlah", count: 2, lowest: true, to: "x" }), "no_baris")).toEqual([9, 1]);
    expect(cmd.top(t, { field: "jumlah", count: 100, to: "x" }).rows.length).toBe(7);
    expect(cmd.top(t, { field: "jumlah", count: 100, to: "x" }).meta.note).toMatch(/7 baris dengan jumlah terbesar dari 7 baris berisi/);
    for (const bad of [0, 1.5, 100001]) expect(() => cmd.top(t, { field: "jumlah", count: bad, to: "x" })).toThrow(/1 sampai 100\.000/);
  });
  it("hasil Benford, stratifikasi, aging membawa definisi grafik yang merujuk kolom nyata", () => {
    const n = buildTable("n", ["v", "tgl"], Array.from({ length: 40 }, (_, i) => [String((i + 1) * 37), `2026-01-${String((i % 28) + 1).padStart(2, "0")}`]));
    for (const r of [cmd.benford(n, { field: "v", to: "b" }), cmd.stratify(n, { field: "v", intervals: 4, to: "s" }), cmd.age(n, { field: "tgl", cutoff: "2026-03-01", to: "a" }), cmd.age(n, { field: "tgl", cutoff: "2026-03-01", subtotal: "v", to: "a" })]) {
      const names = r.columns.map(c => c.name);
      expect(names).toContain(r.meta.chart.label);
      for (const s of r.meta.chart.series) expect(names).toContain(s.field);
    }
  });
  it("SAMPLE MUS melaporkan interval yang dipakai sebagai variabel (dibulatkan ke bawah)", () => {
    const p = buildTable("p", ["v"], [["100"], ["200"], ["700"]]);
    expect(cmd.sampleMUS(p, { field: "v", size: 3, seed: 1, to: "s" }).meta.vars).toEqual({ interval_sampel: 333.3333 });
  });
});
