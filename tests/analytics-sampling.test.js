import { describe, it, expect } from "vitest";
import { buildTable } from "../src/analytics/table.js";
import { binomCDF, confidenceFactor, evaluateAttribute, evaluateMUS, gammaQ, reliabilityFactor, sizeAttribute, sizeMUS, upperDeviationRate } from "../src/analytics/sampling.js";
import { runScript, parseScript, createWorkspace, addTable } from "../src/analytics/script.js";
import { BUILTIN_MACROS, sampleProcurement } from "../src/analytics/sample.js";

const T = (name, headers, rows) => buildTable(name, headers, rows.map(r => r.map(v => (v === null ? "" : String(v)))));
const stat = (t, name) => t.rows.find(r => r[0] === name)[1];

describe("faktor keyakinan vs tabel baku", () => {
  it("Poisson: Q(k+1, λ) cocok dengan jumlah langsung", () => {
    const direct = (k, l) => { let s = 0, term = Math.exp(-l); for (let i = 0; i <= k; i++) { if (i) term *= l / i; s += term; } return s; };
    for (const [k, l] of [[0, 3], [1, 4.75], [3, 7.76], [10, 2.5], [5, 40]]) expect(gammaQ(k + 1, l)).toBeCloseTo(direct(k, l), 10);
  });
  it("faktor keandalan 95% dan 90% (dibulatkan ke atas)", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(k => reliabilityFactor(k, 95))).toEqual([3, 4.75, 6.3, 7.76, 9.16, 10.52, 11.85, 13.15, 14.44, 15.71, 16.97]);
    expect([0, 1, 2].map(k => reliabilityFactor(k, 90))).toEqual([2.31, 3.89, 5.33]);
    expect(reliabilityFactor(0, 99)).toBe(4.61);
  });
  it("faktor keyakinan menurut rasio salah saji diharapkan", () => {
    expect([0, 0.1, 0.2, 0.5].map(r => confidenceFactor(r, 95))).toEqual([3, 3.68, 4.63, 11.54]);
  });
  it("binomial: nilai hitung tangan dan n besar tidak underflow", () => {
    expect(binomCDF(0, 59, 0.05)).toBeCloseTo(0.95 ** 59, 12);
    expect(binomCDF(1, 93, 0.05)).toBeCloseTo(0.95 ** 93 + 93 * 0.05 * 0.95 ** 92, 12);
    expect(binomCDF(5000, 5000, 0.5)).toBe(1);
    expect(binomCDF(2500, 5000, 0.5)).toBeGreaterThan(0.5);
  });
});

describe("ukuran sampel", () => {
  const pop = T("pop", ["id", "nilai"], [["a", 400000], ["b", 600000], ["c", -50000], ["d", 0], ["e", null]]);
  it("atribut cocok dengan tabel AICPA", () => {
    const n = (c, tr, er) => sizeAttribute(pop, { confidence: c, tolerable: tr, expected: er, to: "u" }).meta.stats;
    expect(n(95, 5, 0)).toEqual({ size: 59, allowed: 0 });
    expect(n(95, 5, 1)).toEqual({ size: 93, allowed: 1 });
    expect(n(95, 10, 0)).toEqual({ size: 29, allowed: 0 });
    expect(n(90, 5, 0)).toEqual({ size: 45, allowed: 0 });
    expect(n(95, 5, 2)).toEqual({ size: 181, allowed: 4 });      // 0,02 * n tidak boleh terpeleset floating point
    expect(n(95, 7, 3)).toEqual({ size: 129, allowed: 4 });
    expect(n(90, 5, 3.5)).toEqual({ size: 400, allowed: 14 });   // 0,035 * 400 = 14,000000000000002: tanpa toleransi jadi 15 dan n = 423
  });
  it("atribut: masukan tidak masuk akal ditolak", () => {
    expect(() => sizeAttribute(pop, { tolerable: 5, expected: 5, to: "u" })).toThrow(/EXPECTED harus kurang/);
    expect(() => sizeAttribute(pop, { tolerable: 0, to: "u" })).toThrow(/lebih dari 0/);
    expect(() => sizeAttribute(pop, { tolerable: 0.05, to: "u" })).toThrow(/5\.000/);
    expect(() => sizeAttribute(pop, { confidence: 40, tolerable: 5, to: "u" })).toThrow(/CONFIDENCE/);
    expect(sizeAttribute(pop, { tolerable: 5, to: "u" }).meta.note).toMatch(/melebihi populasi/);
  });
  it("MUS: populasi = nilai positif; interval = tertoleransi / faktor; ukuran dibulatkan ke atas", () => {
    const r = sizeMUS(pop, { field: "nilai", confidence: 95, tolerable: 50000, expected: 0, to: "u" });
    // populasi 1.000.000; faktor 3,00; n = 1.000.000 * 3 / 50.000 = 60 tepat; interval dibulatkan ke bawah
    expect(stat(r, "populasi")).toBe(1000000);
    expect(stat(r, "interval_sampel")).toBe(16666.6666);
    expect(stat(r, "ukuran_sampel")).toBe(60);
    expect(r.meta.vars).toEqual({ ukuran_sampel: 60, interval_sampel: 16666.6666 });
    // dengan salah saji diharapkan 10% dari tertoleransi: faktor 3,68; interval 13.586,9565; n = 74
    const e = sizeMUS(pop, { field: "nilai", confidence: 95, tolerable: 50000, expected: 5000, to: "u" });
    expect(stat(e, "faktor_keyakinan")).toBe(3.68);
    expect(stat(e, "ukuran_sampel")).toBe(74);
  });
  it("MUS: kasus tepi", () => {
    expect(() => sizeMUS(T("z", ["nilai"], [[0], [-1]]), { field: "nilai", tolerable: 10, to: "u" })).toThrow(/tidak ada nilai positif/);
    expect(() => sizeMUS(pop, { field: "nilai", tolerable: 0, to: "u" })).toThrow(/TOLERABLE/);
    expect(() => sizeMUS(pop, { field: "nilai", tolerable: 100, expected: 100, to: "u" })).toThrow(/EXPECTED/);
    expect(() => sizeMUS(pop, { field: "nilai", tolerable: 100, expected: 95, to: "u" })).toThrow(/90%/);
    expect(() => sizeMUS(pop, { field: "id", tolerable: 100, to: "u" })).toThrow(/angka/);
    const one = sizeMUS(pop, { field: "nilai", tolerable: 5000000, to: "u" });
    expect(stat(one, "ukuran_sampel")).toBe(1);
    expect(one.meta.note).toMatch(/PERHATIAN/);
  });
});

describe("evaluasi MUS (hitung tangan di spec 004)", () => {
  const sample = T("s", ["no", "buku", "audit"], [
    ["a", 10000, 5000], ["b", 20000, 18000], ["c", 150000, 140000], ["d", 30000, 30000], ["e", 40000, 44000], ["f", 0, 0], ["g", -500, -500],
  ]);
  it("presisi dasar + proyeksi + cadangan + strata atas", () => {
    const r = evaluateMUS(sample, { field: "buku", audited: "audit", interval: 100000, confidence: 95, to: "e" });
    expect(r.meta.stats).toMatchObject({ items: 5, errors: 4, basicPrecision: 300000, projected: 60000, allowance: 43000, knownOver: 10000, understatement: 10000, upperLimit: 413000, acceptable: null });
    expect(r.rows.map(x => [x[0], x[5], x[6], x[7]])).toEqual([
      [1, "lebih saji", 50000, 37500], [2, "lebih saji", 10000, 5500], [3, "strata atas (diketahui)", 10000, 0], [5, "kurang saji", -10000, 0],
    ]);
    expect(r.meta.note).toMatch(/2 baris tanpa nilai buku positif dilewati/);
  });
  it("urutan tainting menentukan cadangan, bukan urutan baris", () => {
    const flipped = T("s", ["buku", "audit"], [[20000, 18000], [10000, 5000]]);
    expect(evaluateMUS(flipped, { field: "buku", audited: "audit", interval: 100000, to: "e" }).meta.stats.allowance).toBe(43000);
  });
  it("kesimpulan terhadap salah saji tertoleransi", () => {
    const ok = evaluateMUS(sample, { field: "buku", audited: "audit", interval: 100000, tolerable: 413000, to: "e" });
    expect(ok.meta.stats.acceptable).toBe(true);
    const no = evaluateMUS(sample, { field: "buku", audited: "audit", interval: 100000, tolerable: 412999, to: "e" });
    expect(no.meta.stats.acceptable).toBe(false);
    expect(no.meta.note).toMatch(/TIDAK dapat diterima/);
    expect(ok.meta.note).toMatch(/DAPAT DITERIMA/);
    expect(ok.meta.note).not.toMatch(/TIDAK dapat diterima/);
  });
  it("tanpa salah saji: batas atas = presisi dasar", () => {
    const clean = T("s", ["buku", "audit"], [[100, 100], [200, 200]]);
    const r = evaluateMUS(clean, { field: "buku", audited: "audit", interval: 1000, confidence: 90, to: "e" });
    expect(r.rows).toEqual([]);
    expect(r.meta.stats.upperLimit).toBe(2310);
  });
  it("nilai audit kosong = sampel belum selesai (error), bukan dianggap benar", () => {
    const half = T("s", ["buku", "audit"], [[100, 100], [200, null]]);
    expect(() => evaluateMUS(half, { field: "buku", audited: "audit", interval: 1000, to: "e" })).toThrow(/1 baris belum punya nilai audit/);
  });
  it("peringatan: tainting > 100% dan interval tidak cocok dengan populasi", () => {
    const neg = T("s", ["buku", "audit"], [[100, -50], [200, 200]]);
    const r = evaluateMUS(neg, { field: "buku", audited: "audit", interval: 1000, population: 2000, to: "e" });
    expect(r.rows[0][4]).toBe(1.5);
    expect(r.meta.stats.warnings.join(" ")).toMatch(/tainting > 100%/);
    expect(r.meta.stats.warnings.join(" ")).not.toMatch(/menyiratkan/);
    const wrong = evaluateMUS(neg, { field: "buku", audited: "audit", interval: 1000, population: 500000, to: "e" });
    expect(wrong.meta.stats.warnings.join(" ")).toMatch(/menyiratkan 2 titik.*500/);
  });
  it("nilai buku tepat sama dengan interval masuk strata atas (tidak diproyeksikan)", () => {
    const edge = T("s", ["buku", "audit"], [[1000, 900], [400, 400]]);
    const r = evaluateMUS(edge, { field: "buku", audited: "audit", interval: 1000, confidence: 95, to: "e" });
    expect(r.meta.stats).toMatchObject({ projected: 0, allowance: 0, knownOver: 100, upperLimit: 3100 });
  });
  it("cek kecocokan populasi menghitung baris strata atas sebagai buku / interval titik", () => {
    const big = T("s", ["buku", "audit"], [[5000, 5000]]);
    expect(evaluateMUS(big, { field: "buku", audited: "audit", interval: 1000, population: 5000, to: "e" }).meta.stats.warnings).toEqual([]);
  });
  it("masukan tidak valid", () => {
    expect(() => evaluateMUS(sample, { field: "buku", audited: "audit", interval: 0, to: "e" })).toThrow(/INTERVAL/);
    expect(() => evaluateMUS(sample, { field: "no", audited: "audit", interval: 1, to: "e" })).toThrow(/angka/);
    expect(() => evaluateMUS(T("z", ["buku", "audit"], [[0, 0]]), { field: "buku", audited: "audit", interval: 1, to: "e" })).toThrow(/tidak ada baris bernilai buku positif/);
    expect(() => evaluateMUS(sample, { field: "buku", audited: "audit", interval: 1, population: 0, to: "e" })).toThrow(/POPULATION/);
  });
});

describe("evaluasi atribut", () => {
  const sample = T("s", ["no", "hasil"], Array.from({ length: 59 }, (_, i) => [i + 1, i < 2 ? "gagal" : "ok"]));
  it("batas atas Clopper-Pearson, dibulatkan ke atas", () => {
    expect(upperDeviationRate(0, 59, 95)).toBeCloseTo(1 - 0.05 ** (1 / 59), 9);
    const r = evaluateAttribute(sample, { errors: 0, confidence: 95, tolerable: 5, to: "e" });
    expect(r.meta.stats).toEqual({ size: 59, errors: 0, upperPercent: 4.96, acceptable: true });
    expect(evaluateAttribute(sample, { errors: 59, to: "e" }).meta.stats.upperPercent).toBe(100);
  });
  it("IF menghitung penyimpangan dari tabel sampel", () => {
    const r = evaluateAttribute(sample, { predicate: row => row[1] === "gagal", confidence: 95, tolerable: 5, to: "e" });
    expect(r.meta.stats).toMatchObject({ size: 59, errors: 2, acceptable: false });
    expect(r.meta.stats.upperPercent).toBeGreaterThan(10.2);
    expect(r.meta.stats.upperPercent).toBeLessThan(10.4);
  });
  it("masukan tidak valid", () => {
    expect(() => evaluateAttribute(sample, { to: "e" })).toThrow(/tepat salah satu/);
    expect(() => evaluateAttribute(sample, { errors: 1, predicate: () => true, to: "e" })).toThrow(/tepat salah satu/);
    expect(() => evaluateAttribute(sample, { errors: 60, to: "e" })).toThrow(/melebihi ukuran sampel/);
    expect(() => evaluateAttribute(sample, { errors: 1.5, to: "e" })).toThrow(/bilangan bulat/);
    expect(() => evaluateAttribute(sample, { predicate: () => false, size: 10, to: "e" })).toThrow(/SIZE lebih kecil/);
  });
});

describe("sampling lewat skrip", () => {
  const now = () => "2026-12-03T00:00:00.000Z";
  const base = () => { const { pengadaan, vendor } = sampleProcurement(); return [vendor, pengadaan].reduce(addTable, createWorkspace()); };
  it("SIZE MUS mengisi %ukuran_sampel%, SAMPLE MUS mengisi %interval_sampel%", () => {
    const script = "OPEN pengadaan\nSIZE MUS ON jumlah CONFIDENCE 95 TOLERABLE 500000000 TO uk\nSAMPLE MUS ON jumlah SIZE %ukuran_sampel% SEED 7 TO smp\nOPEN smp\nDEFINE FIELD audit COMPUTED jumlah\nEVALUATE MUS ON jumlah AUDITED audit INTERVAL %interval_sampel% TOLERABLE 500000000 TO ev";
    expect(() => parseScript(script)).not.toThrow();
    const r = runScript(script, base(), { now });
    expect(r.error).toBeNull();
    const size = r.ws.tables.get("uk").meta.stats.size;
    expect(r.log[1].message).toMatch(new RegExp(`%ukuran_sampel% = ${size}`));
    expect(r.log[2].text).toBe(`SAMPLE MUS ON jumlah SIZE ${size} SEED 7 TO smp`);
    const ev = r.ws.tables.get("ev").meta.stats;
    expect(ev.errors).toBe(0);
    expect(ev.acceptable).toBe(true);                 // tanpa salah saji, batas atas = presisi dasar <= tertoleransi
    expect(ev.warnings).toEqual([]);
  });
  it("variabel hasil yang belum terisi = error saat dijalankan; nama dicadangkan", () => {
    expect(() => parseScript("OPEN pengadaan\nSAMPLE RANDOM SIZE %ukuran_sampel%")).toThrow(/Baris 2: Parameter %ukuran_sampel% belum/);
    expect(() => parseScript("PARAM ukuran_sampel = 5")).toThrow(/dicadangkan/);
  });
  it("EVALUATE ATTRIBUTE dengan IF di skrip; ERRORS dan IF bersamaan ditolak", () => {
    const ws = addTable(createWorkspace(), T("uji", ["no", "hasil"], [[1, "ok"], [2, "gagal"], [3, "ok"]]));
    const r = runScript('OPEN uji\nEVALUATE ATTRIBUTE CONFIDENCE 90 IF hasil = "gagal" TO ev', ws, { now });
    expect(r.error).toBeNull();
    expect(r.ws.tables.get("ev").meta.stats).toMatchObject({ size: 3, errors: 1 });
    expect(() => parseScript("OPEN uji\nEVALUATE ATTRIBUTE ERRORS 1 IF hasil = 1")).toThrow(/tepat salah satu/);
    expect(() => parseScript("OPEN uji\nEVALUATE ATTRIBUTE CONFIDENCE 90")).toThrow(/tepat salah satu/);
  });
  it("macro bawaan sampling berjalan pada data contoh", () => {
    const m = BUILTIN_MACROS.find(x => x.id === "builtin-sampling");
    const r = runScript(m.script, base(), { now });
    expect(r.error).toBeNull();
    expect(r.ws.tables.get("s1_sampel_mus").rows.length).toBeGreaterThan(5);
  });
});
