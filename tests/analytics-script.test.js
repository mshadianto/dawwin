import { describe, it, expect } from "vitest";
import { deflateRawSync } from "node:zlib";
import { buildTable } from "../src/analytics/table.js";
import { parseLine, parseScript, runScript, createWorkspace, addTable, fieldRef } from "../src/analytics/script.js";
import { BUILTIN_MACROS, sampleProcurement, sampleReceivables } from "../src/analytics/sample.js";
import { readXLSX } from "../src/analytics/xlsx.js";

const T = (name, headers, rows) => buildTable(name, headers, rows.map(r => r.map(String)));
const now = () => "2026-12-03T00:00:00.000Z";
function ws(...tables) { return tables.reduce(addTable, createWorkspace()); }

describe("parser skrip", () => {
  it("klausa dan daftar", () => {
    expect(parseLine("summarize on vendor, unit subtotal jumlah to hasil")).toMatchObject({ op: "SUMMARIZE", on: ["vendor", "unit"], subtotal: ["jumlah"], to: "hasil" });
    expect(parseLine("SORT ON jumlah DESC, tgl TO s").on).toEqual([{ field: "jumlah", desc: true }, { field: "tgl", desc: false }]);
    expect(parseLine("STRATIFY ON jumlah BOUNDS -100, 0, 1000.5 TO s").bounds).toEqual([-100, 0, 1000.5]);
    expect(parseLine("AGE ON tgl CUTOFF `2026-12-31` BOUNDS 0,30 SUBTOTAL saldo TO a")).toMatchObject({ cutoff: "2026-12-31", bounds: [0, 30], subtotal: "saldo" });
    expect(parseLine("SAMPLE MUS ON jumlah SIZE 25 SEED 7 TO s")).toMatchObject({ op: "SAMPLE MUS", on: "jumlah", size: 25, seed: 7 });
    expect(parseLine("SAMPLE INTERVAL 10 START 3 TO s")).toMatchObject({ op: "SAMPLE INTERVAL", interval: 10, start: 3 });
    expect(parseLine("JOIN KEY a, b WITH vendor KEY x, y TYPE unmatched TO j")).toMatchObject({ key: ["a", "b"], keys2: ["x", "y"], with: "vendor", type: "UNMATCHED" });
  });
  it("IF sebagai klausa vs fungsi; TO di dalam teks; field berkurung siku", () => {
    const c = parseLine('EXTRACT FIELDS a, [to_] IF IF(a > 0, "TO x", "y") = "TO x" AND (b = 1) TO hasil');
    expect(c.fields).toEqual(["a", "to_"]);
    expect(c.to).toBe("hasil");
    expect(c.if.length).toBeGreaterThan(10);
    expect(parseLine("COMMENT apa saja TO ( [ ` boleh")).toEqual({ op: "COMMENT", text: "apa saja TO ( [ ` boleh" });
  });
  it("error sintaks menyebut nomor baris", () => {
    expect(() => parseScript("OPEN a\nSUMMARIZE TO x")).toThrow(/^Baris 2: SUMMARIZE butuh klausa ON/);
    expect(() => parseScript("OPEN a\n\nHAPUS semua")).toThrow(/^Baris 3: Perintah "HAPUS" tidak dikenal/);
    expect(() => parseScript("EXTRACT IF a > TO x")).toThrow(/^Baris 1:/);
    expect(() => parseScript("EXTRACT IF a > 1 TO x TO y")).toThrow(/TO ditulis dua kali/);
    expect(() => parseScript('OPEN "x y"')).toThrow(/Baris 1/);
    expect(() => parseScript("STRATIFY ON a INTERVALS 5 BOUNDS 1,2")).toThrow(/tidak keduanya/);
    expect(() => parseScript("x".repeat(300000))).toThrow(/terlalu besar/);
  });
  it("PARAM dan substitusi", () => {
    const p = parseScript("PARAM batas = 500\nPARAM tgl = `2026-12-31`\nOPEN t\nEXTRACT IF n > %batas% TO x");
    expect(p.params).toEqual([{ name: "batas", type: "num", value: 500 }, { name: "tgl", type: "date", value: "2026-12-31" }]);
    expect(() => parseScript("EXTRACT IF n > %tidak_ada% TO x")).toThrow(/Parameter %tidak_ada%/);
  });
  it("fieldRef", () => {
    expect(fieldRef("jumlah")).toBe("jumlah");
    expect(fieldRef("size")).toBe("[size]");
  });
});

describe("menjalankan skrip", () => {
  const t = () => T("trx", ["no", "vendor", "jumlah"], [[1, "A", 100], [2, "B", 250], [3, "A", 100], [5, "C", 900]]);
  it("rantai perintah, log, jejak audit", () => {
    const r = runScript("OPEN trx\nDEFINE FIELD ppn COMPUTED ROUND(jumlah * 0.11, 0)\nEXTRACT IF ppn > 20 TO besar\nOPEN besar\nSTATISTICS ON ppn TO st", ws(t()), { now });
    expect(r.error).toBe(null);
    expect(r.ws.tables.get("besar").rows.map(x => x[3])).toEqual([28, 99]);
    expect(r.ws.tables.get("besar").meta).toMatchObject({ source: "trx", rowsIn: 4, rowsOut: 2, command: "EXTRACT IF ppn > 20 TO besar", at: now() });
    expect(r.ws.tables.get("st").rows[0][3]).toBe(127);
    expect(r.log.map(l => l.ok)).toEqual([true, true, true, true, true]);
    expect(r.log[2]).toMatchObject({ output: "besar", rowsIn: 4, rowsOut: 2 });
  });
  it("tabel sumber tidak berubah; DEFINE menghasilkan versi baru", () => {
    const src = t(), w = ws(src);
    const r = runScript("OPEN trx\nDEFINE FIELD x COMPUTED jumlah * 2\nSORT ON jumlah DESC TO s", w, { now });
    expect(src.columns.length).toBe(3);
    expect(src.rows[0]).toEqual([1, "A", 100]);
    expect(w.tables.get("trx").columns.length).toBe(3);
    expect(r.ws.tables.get("trx").columns.length).toBe(4);
  });
  it("berhenti di error pertama dengan nomor baris; hasil sebelumnya tetap ada", () => {
    const r = runScript("OPEN trx\nDUPLICATES ON vendor TO d\nBENFORD ON vendor TO b\nGAPS ON no TO g", ws(t()), { now });
    expect(r.error).toMatchObject({ line: 3 });
    expect(r.ws.tables.has("d")).toBe(true);
    expect(r.ws.tables.has("g")).toBe(false);
  });
  it("tabel impor tidak boleh ditimpa; hasil macro boleh ditimpa saat dijalankan ulang", () => {
    const w = ws(t(), T("vendor", ["id"], [["A"]]));
    expect(runScript("OPEN trx\nEXTRACT TO vendor", w, { now }).error.message).toMatch(/tidak boleh ditimpa/);
    const once = runScript("OPEN trx\nEXTRACT IF jumlah > 100 TO x", w, { now });
    expect(runScript("OPEN trx\nEXTRACT IF jumlah > 200 TO x", once.ws, { now }).ws.tables.get("x").rows.length).toBe(2);
  });
  it("tabel belum diimpor / belum OPEN", () => {
    expect(runScript("OPEN gaji", ws(t()), { now }).error.message).toMatch(/Impor dulu/);
    expect(runScript("VERIFY", createWorkspace(), { now }).error.message).toMatch(/OPEN/);
  });
  it("nama hasil otomatis bila TO tidak ditulis", () => {
    const r = runScript("OPEN trx\nDUPLICATES ON vendor\nDUPLICATES ON jumlah", ws(t()), { now });
    expect([...r.ws.tables.keys()]).toEqual(["trx", "duplicates_1", "duplicates_2"]);
  });
  it("PARAM bisa ditimpa saat menjalankan, dengan validasi tipe", () => {
    const s = "PARAM batas = 500\nOPEN trx\nEXTRACT IF jumlah > %batas% TO x";
    expect(runScript(s, ws(t()), { now }).ws.tables.get("x").rows.length).toBe(1);
    expect(runScript(s, ws(t()), { now, params: { batas: "99" } }).ws.tables.get("x").rows.length).toBe(4);
    expect(runScript(s, ws(t()), { now, params: { batas: "1); OPEN x" } }).error.message).toMatch(/harus angka/);
    const txt = 'PARAM v = "A"\nOPEN trx\nEXTRACT IF vendor = %v% TO x';
    expect(runScript(txt, ws(t()), { now, params: { v: 'B" OR "1"="1' } }).ws.tables.get("x").rows.length).toBe(0);
  });
});

describe("perintah dan macro tambahan (spec 004)", () => {
  const t = T("trx", ["faktur", "vendor", "jumlah"], [["F1", "V1", 100], ["F2", "V1", 100], ["F3", "V2", 900], ["F4", "V3", 50]]);
  it("parser: DIFFERENT, TOP, SIZE, EVALUATE, DO", () => {
    expect(parseLine("DUPLICATES ON vendor, jumlah DIFFERENT faktur TO d")).toMatchObject({ on: ["vendor", "jumlah"], different: "faktur", to: "d" });
    expect(parseLine("TOP 5 ON jumlah LOWEST TO k")).toMatchObject({ op: "TOP", count: 5, on: "jumlah", lowest: true, to: "k" });
    expect(parseLine("top 5 on jumlah").lowest).toBeUndefined();
    expect(() => parseLine("TOP 5 ON jumlah LOWEST 3")).toThrow(/LOWEST tidak diikuti nilai/);
    expect(() => parseLine("TOP ON jumlah")).toThrow(/TOP butuh angka/);
    expect(parseLine("SIZE MUS ON jumlah CONFIDENCE 95 TOLERABLE 500 EXPECTED 50 TO u")).toMatchObject({ op: "SIZE MUS", on: "jumlah", confidence: 95, tolerable: 500, expected: 50 });
    expect(parseLine("EVALUATE MUS ON buku AUDITED audit INTERVAL 1000.5 POPULATION 9 TO e")).toMatchObject({ op: "EVALUATE MUS", audited: "audit", interval: 1000.5, population: 9 });
    expect(() => parseLine("EVALUATE MUS ON buku INTERVAL 5")).toThrow(/butuh klausa AUDITED/);
    expect(() => parseLine("SIZE APA ON x")).toThrow(/Perintah "SIZE APA" tidak dikenal/);
    expect(parseLine('DO "Uji Pengadaan (11 uji)"')).toEqual({ op: "DO", macro: "Uji Pengadaan (11 uji)", with: [] });
    expect(parseLine('DO bulanan WITH cutoff = `2026-12-31`, batas = 5, unit = "TI"').with).toEqual([{ name: "cutoff", type: "date", value: "2026-12-31" }, { name: "batas", type: "num", value: 5 }, { name: "unit", type: "str", value: "TI" }]);
    for (const bad of ["DO", 'DO "x" DENGAN a = 1', 'DO "x" WITH a', 'DO "x" WITH a = b', 'DO "x" WITH a = 1, a = 2', 'DO ""']) expect(() => parseLine(bad)).toThrow();
  });
  it("DIFFERENT dan TOP lewat skrip", () => {
    const r = runScript("OPEN trx\nDUPLICATES ON vendor, jumlah DIFFERENT faktur TO d\nTOP 1 ON jumlah TO besar\nTOP 1 ON jumlah LOWEST TO kecil", ws(t), { now });
    expect(r.error).toBeNull();
    expect(r.ws.tables.get("d").rows.length).toBe(2);
    expect(r.ws.tables.get("besar").rows[0][1]).toBe("F3");
    expect(r.ws.tables.get("kecil").rows[0][1]).toBe("F4");
  });

  const macros = [
    { name: "Besar", script: "PARAM batas = 500\nPARAM unit = \"x\"\nOPEN trx\nEXTRACT IF jumlah > %batas% TO besar" },
    { name: "Induk", script: "PARAM batas = 60\nDO \"besar\" WITH batas = %batas%\nOPEN trx\nTOP 1 ON jumlah TO t1" },
    { name: "A", script: "DO B" }, { name: "B", script: "DO a" },
    { name: "Ukur", script: "OPEN trx\nSIZE MUS ON jumlah TOLERABLE 300 TO uk" },
    { name: "Rusak", script: "OPEN trx\nEXTRACT IF tidak_ada > 1 TO r" },
  ];
  it("DO: lingkup anak terisolasi, parameter hanya lewat WITH, tabel kembali ke induk", () => {
    const plain = runScript('PARAM batas = 60\nDO "Besar"', ws(t), { now, macros });
    expect(plain.error).toBeNull();
    expect(plain.ws.tables.get("besar").rows.length).toBe(1);                 // anak memakai bawaannya (500), bukan 60 milik induk
    const passed = runScript('DO "Induk"', ws(t), { now, macros });
    expect(passed.error).toBeNull();
    expect(passed.ws.tables.get("besar").rows.length).toBe(3);                // 60 diteruskan lewat WITH
    expect(passed.ws.tables.has("t1")).toBe(true);
    expect(passed.log.map(l => l.text)).toContain("[Induk] [Besar] EXTRACT IF jumlah > 60 TO besar");
    expect(passed.log[passed.log.length - 1]).toMatchObject({ text: 'DO "Induk"', ok: true, line: 1 });
  });
  it("DO: variabel hasil anak tersedia di induk; PARAM anak tidak bocor", () => {
    const r = runScript('DO Ukur\nSAMPLE MUS ON jumlah SIZE %ukuran_sampel% SEED 3 TO s', ws(t), { now, macros });
    expect(r.error).toBeNull();
    expect(r.log[r.log.length - 1].text).toBe(`SAMPLE MUS ON jumlah SIZE ${r.ws.tables.get("uk").meta.stats.size} SEED 3 TO s`);
    expect(() => parseScript("DO Ukur\nSAMPLE MUS ON jumlah SIZE %ukuran_sampel%")).not.toThrow();
    const leak = runScript('DO "Besar"\nEXTRACT IF jumlah > %batas% TO x', ws(t), { now, macros });
    expect(leak.error).toMatchObject({ line: 2 });
    expect(leak.error.message).toMatch(/%batas% belum didefinisikan/);
  });
  it("DO: macro tak dikenal, nama ganda, WITH tak dikenal, tipe salah, error di anak", () => {
    expect(runScript('DO "Tidak Ada"', ws(t), { now, macros }).error.message).toMatch(/Macro "Tidak Ada" tidak ditemukan/);
    expect(runScript("DO besar", ws(t), { now, macros: [...macros, { name: "BESAR ", script: "OPEN trx" }] }).error.message).toMatch(/Ada 2 macro bernama/);
    expect(runScript('DO "Besar" WITH cutoff = 1', ws(t), { now, macros }).error.message).toMatch(/tidak punya PARAM cutoff/);
    expect(runScript('DO "Besar" WITH batas = "banyak"', ws(t), { now, macros }).error.message).toMatch(/macro "Besar" baris 1: Parameter batas harus angka/);
    const broken = runScript('OPEN trx\nDO "Rusak"\nTOP 1 ON jumlah TO tidak_jalan', ws(t), { now, macros });
    expect(broken.error).toEqual({ line: 2, message: expect.stringMatching(/^macro "Rusak" baris 2: Field "tidak_ada" tidak ada/) });
    expect(broken.ws.tables.has("tidak_jalan")).toBe(false);
    expect(broken.log.filter(l => !l.ok).map(l => l.text)).toEqual(["[Rusak] EXTRACT IF tidak_ada > 1 TO r", 'DO "Rusak"']);
  });
  it("DO: siklus dan anggaran langkah", () => {
    expect(runScript("DO A", ws(t), { now, macros }).error.message).toMatch(/memanggil dirinya sendiri: a -> b -> a/);
    const chain = Array.from({ length: 7 }, (_, i) => ({ name: `m${i}`, script: i < 6 ? `DO m${i + 1}` : "OPEN trx" }));
    expect(runScript("DO m0", ws(t), { now, macros: chain }).error.message).toMatch(/lebih dari 5 tingkat/);
    const wide = [{ name: "daun", script: Array(60).fill("OPEN trx").join("\n") }, { name: "akar", script: Array(40).fill("DO daun").join("\n") }];
    expect(runScript("DO akar", ws(t), { now, macros: wide }).error.message).toMatch(/melebihi 2\.000 perintah/);
    expect(runScript("DO daun\nDO daun", ws(t), { now, macros: wide }).error).toBeNull();     // memanggil macro yang sama dua kali berurutan bukan siklus
  });
});

describe("macro bawaan pada dataset contoh menemukan anomali tertanam", () => {
  const { pengadaan, vendor } = sampleProcurement();
  const base = ws(pengadaan, vendor, sampleReceivables());
  it("dataset bertipe benar dan deterministik", () => {
    expect(pengadaan.rows.length).toBe(600);
    expect(pengadaan.columns.map(c => [c.name, c.type])).toEqual([["no_po", "text"], ["no_faktur", "text"], ["tanggal", "date"], ["vendor_id", "text"], ["jumlah", "number"], ["unit", "text"], ["pembuat", "text"], ["penyetuju", "text"]]);
    expect(sampleProcurement().pengadaan.rows).toEqual(pengadaan.rows);
  });
  it("uji pengadaan", () => {
    const r = runScript(BUILTIN_MACROS[0].script, base, { now });
    expect(r.error).toBe(null);
    const n = name => r.ws.tables.get(name).rows.length;
    expect(n("p2_faktur_ganda")).toBe(8);                          // 4 pasang
    expect(r.ws.tables.get("p3_po_hilang").rows.map(x => x[3])).toEqual([1, 1, 1, 1]);
    expect(n("p4_dekat_batas")).toBeGreaterThanOrEqual(12);
    expect(n("p5_akhir_pekan")).toBe(4);
    expect(n("p6_tanpa_pemisahan_fungsi")).toBe(3);
    expect(n("p7_vendor_tak_terdaftar")).toBe(3);
    expect(r.ws.tables.get("p9_pencilan").rows[0][4]).toBe(4750000000);
    expect(n("p11_vendor_mirip")).toBe(2);
    expect(n("p12_npwp_ganda")).toBe(2);
    expect(n("p13_tagihan_berulang")).toBe(4);                     // 2 pasang; faktur ganda (nomor sama) tidak ikut
    expect(r.ws.tables.get("p14_sepuluh_terbesar").rows[0][5]).toBe(4750000000);
    expect(n("p14_sepuluh_terbesar")).toBe(10);
    expect(r.ws.tables.get("p10_per_vendor").meta.controlTotals[0].source).toBe(r.ws.tables.get("p1_statistik").rows[0][3]);
  });
  it("aging dan sampling", () => {
    const a = runScript(BUILTIN_MACROS[1].script, base, { now, params: { cutoff: "2026-12-31" } });
    expect(a.error).toBe(null);
    const umur = a.ws.tables.get("u1_umur");
    expect(umur.rows.reduce((s, x) => s + x[1], 0)).toBe(180);
    const s = runScript(BUILTIN_MACROS[2].script, base, { now });
    expect(s.error).toBe(null);
    expect(s.ws.tables.get("s0_ukuran_mus").meta.stats.size).toBe(Math.ceil((s.ws.tables.get("s0_ukuran_mus").meta.stats.population * 3) / 1e9));
    expect(s.ws.tables.get("s3_sampel_acak").rows.length).toBe(59);      // atribut 95% / 5% / 0%
    expect(s.ws.tables.get("s1_sampel_mus").rows.map(x => x[5])).toContain(4750000000);
    expect(runScript(BUILTIN_MACROS[2].script, base, { now }).ws.tables.get("s1_sampel_mus").rows).toEqual(s.ws.tables.get("s1_sampel_mus").rows);
  });
  it("semua macro bawaan lolos validasi sintaks", () => {
    for (const m of BUILTIN_MACROS) expect(() => parseScript(m.script)).not.toThrow();
  });
});

// ---- fixture XLSX dibangun di sini (ZIP + deflate-raw) ----
function crc32(buf) {
  let c, crc = ~0;
  for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; crc = (crc >>> 8) ^ c; }
  return ~crc >>> 0;
}
function zip(files, { store = false } = {}) {
  const parts = [], central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content, "utf8"), data = store ? raw : deflateRawSync(raw), nameBuf = Buffer.from(name);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(store ? 0 : 8, 8);
    head.writeUInt32LE(crc32(raw), 14); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(raw.length, 22); head.writeUInt16LE(nameBuf.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(store ? 0 : 8, 10);
    cd.writeUInt32LE(crc32(raw), 16); cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(raw.length, 24); cd.writeUInt16LE(nameBuf.length, 28); cd.writeUInt32LE(offset, 42);
    parts.push(head, nameBuf, data); central.push(cd, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cdBuf = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, cdBuf, end]));
}
const XLSX_FILES = {
  "xl/workbook.xml": '<workbook xmlns:r="x"><sheets><sheet name="Data &amp; Transaksi" sheetId="1" r:id="rId1"/><sheet name="Lain" sheetId="2" r:id="rId2"/></sheets></workbook>',
  "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>',
  "xl/sharedStrings.xml": '<sst><si><t>No Faktur</t></si><si><t>Tanggal</t></si><si><t>Jumlah</t></si><si><r><t>PT </t></r><r><t xml:space="preserve">A &amp; B</t></r></si><si><t>F-001</t></si></sst>',
  "xl/styles.xml": '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/><numFmt numFmtId="165" formatCode="#,##0.00"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="14"/></cellXfs></styleSheet>',
  "xl/worksheets/sheet1.xml": '<worksheet><sheetData>' +
    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="inlineStr"><is><t>Vendor</t></is></c></row>' +
    '<row r="2"><c r="A2" t="s"><v>4</v></c><c r="B2" s="1"><v>46357</v></c><c r="C2" s="2"><v>1250000.5</v></c><c r="D2" t="s"><v>3</v></c></row>' +
    '<row r="3"><c r="A3" t="str"><f>"F-"&amp;"002"</f><v>F-002</v></c><c r="B3" s="3"><v>46022.75</v></c><c r="C3"><v>-300</v></c><c r="D3" t="e"><v>#N/A</v></c></row>' +
    '<row r="4"></row>' +
    '<row r="5"><c r="A5" t="inlineStr"><is><t>F-003</t></is></c><c r="C5"><v>1E3</v></c></row>' +
    '</sheetData></worksheet>',
  "xl/worksheets/sheet2.xml": '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>x</t></is></c></row></sheetData></worksheet>',
};

describe("pembaca XLSX", () => {
  it("shared string, rich text, inline, formula (nilai tersimpan), tanggal, sel error, baris kosong", async () => {
    for (const store of [false, true]) {
      const r = await readXLSX(zip(XLSX_FILES, { store }));
      expect(r.sheetNames).toEqual(["Data & Transaksi", "Lain"]);
      expect(r.headers).toEqual(["No Faktur", "Tanggal", "Jumlah", "Vendor"]);
      expect(r.rows).toEqual([["F-001", "2026-12-01", "1250000.5", "PT A & B"], ["F-002", "2025-12-31", "-300", ""], ["F-003", "", "1000", ""]]);
      const t = buildTable("x", r.headers, r.rows);
      expect(t.columns.map(c => c.type)).toEqual(["text", "date", "number", "text"]);
      expect(t.rows[0][2]).toBe(1250000.5);
    }
  });
  it("memilih lembar; lembar tak dikenal = error", async () => {
    expect((await readXLSX(zip(XLSX_FILES), { sheetName: "Lain" })).headers).toEqual(["x"]);
    await expect(readXLSX(zip(XLSX_FILES), { sheetName: "Tidak Ada" })).rejects.toThrow(/tidak ada/);
  });
  it("berkas bukan ZIP / bukan XLSX ditolak dengan pesan jelas", async () => {
    await expect(readXLSX(new TextEncoder().encode("ini,csv,biasa\n1,2,3"))).rejects.toThrow(/bukan XLSX/);
    await expect(readXLSX(zip({ "catatan.txt": "halo" }))).rejects.toThrow(/workbook\.xml tidak ada/);
  });
  it("ukuran terdeklarasi berlebihan ditolak (zip bomb)", async () => {
    const z = zip(XLSX_FILES);
    let cd = -1;
    for (let i = 0; i < z.length - 4; i++) if (z[i] === 0x50 && z[i + 1] === 0x4b && z[i + 2] === 1 && z[i + 3] === 2) { cd = i; break; }
    new DataView(z.buffer).setUint32(cd + 24, 0xfffffff0, true);
    await expect(readXLSX(z)).rejects.toThrow(/terlalu besar/);
  });
});
