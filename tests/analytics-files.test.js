import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { buildTable, makeTable } from "../src/analytics/table.js";
import { readXLS } from "../src/analytics/xls.js";
import { readXLSX } from "../src/analytics/xlsx.js";
import { writeXLSX, sheetNames } from "../src/analytics/xlsxWrite.js";
import { decodeText, readAny, readHTMLTable, sniff } from "../src/analytics/importFile.js";
import { databaseName, planSave } from "../src/analytics/store.js";
import { setActiveTenant } from "../src/lib/tenantScope.js";

// Fixture buatan LibreOffice (filter "MS Excel 97") dari workbook 3 lembar; lihat docs/specs/004.
const XLS = new Uint8Array(readFileSync(new URL("./fixtures/contoh.xls", import.meta.url)));
const enc = s => new TextEncoder().encode(s);

describe("pembaca .xls (BIFF8)", () => {
  it("lembar pertama: teks, tanggal, angka, boolean, formula (nilai tersimpan), sel error, nol depan, unicode", () => {
    const r = readXLS(XLS);
    expect(r.sheetNames).toEqual(["Transaksi", "Vendor", "Panjang"]);
    expect(r.sheet).toBe("Transaksi");
    expect(r.headers).toEqual(["No Faktur", "Tanggal", "Jumlah", "Keterangan", "Lunas", "Pajak", "Kode", "Galat"]);
    expect(r.rows).toEqual([
      ["INV-0001", "2026-01-15", "1250000.5", "Pembelian ATK", "TRUE", "137500.055", "00123", ""],
      ["INV-0002", "2026-02-28", "50000000", "Jasa konsultan — tahap 1", "FALSE", "5500000", "00456", ""],
      ["INV-0003", "2024-02-29", "-75000", "Retur “kertas” A4", "", "-8250", "A-9", ""],
      ["INV-0004", "", "0.1", "", "TRUE", "ok-INV-0004", "7", ""],
      ["INV-0005", "1999-12-31", "1073741823", "日本語 テスト", "", "", "x", ""],
      ["INV-0006", "2026-12-31", "123456789.125", "Señor Ñandú & <co>", "", "", "y", ""],
    ]);
  });
  it("menjadi tabel bertipe benar", () => {
    const r = readXLS(XLS);
    const t = buildTable("t", r.headers, r.rows);
    expect(t.columns.map(c => c.type)).toEqual(["text", "date", "number", "text", "text", "text", "text", "text"]);
    expect(t.rows[0][2]).toBe(1250000.5);
    expect(t.rows[0][6]).toBe("00123");
  });
  it("memilih lembar; tabel teks panjang yang menyambung lintas rekaman CONTINUE utuh", () => {
    expect(readXLS(XLS, { sheetName: "Vendor" }).rows).toEqual([["V001", "PT Sumber Makmur"], ["V002", "CV Maju Jaya"], ["V003", "PT Sumber Makmur Tbk"]]);
    const long = readXLS(XLS, { sheetName: "Panjang" });
    expect(long.rows.length).toBe(800);
    long.rows.forEach((row, n) => {
      const i = n + 1;
      expect(row).toEqual([String(i), `Baris ${String(i).padStart(4, "0")} ${"data panjang ".repeat(3)}${i % 7 === 0 ? "ü" : ""}${i % 11 === 0 ? "語" : ""} akhir-${i * 7919}`]);
    });
    expect(() => readXLS(XLS, { sheetName: "Tidak Ada" })).toThrow(/Lembar "Tidak Ada" tidak ada. Tersedia: Transaksi, Vendor, Panjang/);
    expect(() => readXLS(XLS, { sheetName: "Panjang", maxRows: 100 })).toThrow(/lebih dari 100 baris/);
  });
  it("berkas terpotong atau rusak selalu berakhir dengan Error, tidak pernah hang atau galat mentah", () => {
    expect(() => readXLS(enc("bukan xls sama sekali, hanya teks".repeat(40)))).toThrow(/bukan \.xls yang valid/);
    for (const cut of [8, 512, 513, 2000, 20000, XLS.length - 700, XLS.length - 1]) {
      let error = null;
      try { readXLS(XLS.slice(0, cut)); } catch (e) { error = e; }
      if (error) expect(error.message).toMatch(/\.xls|Lembar|lembar/);
    }
    // Acak-acak byte secara deterministik: hasil boleh berbeda, tetapi harus selesai dan galatnya berbahasa Indonesia.
    let seed = 12345;
    const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
    for (let round = 0; round < 300; round++) {
      const copy = XLS.slice();
      for (let k = 0; k < 6; k++) copy[next() % copy.length] = next() & 0xff;
      try { readXLS(copy); readXLS(copy, { sheetName: "Panjang" }); } catch (e) {
        expect(e).toBeInstanceOf(Error);
        expect(e.name).toBe("Error");                               // bukan RangeError/TypeError dari akses di luar batas
      }
    }
  });
  it("rantai sektor yang berputar ditolak", () => {
    const loop = XLS.slice();
    const dv = new DataView(loop.buffer);
    const dirStart = dv.getUint32(48, true), fatSector = dv.getUint32(76 + Math.floor(dirStart / 128) * 4, true);
    dv.setUint32((fatSector + 1) * 512 + (dirStart % 128) * 4, dirStart, true);  // direktori menunjuk dirinya sendiri
    expect(() => readXLS(loop)).toThrow(/rusak/);
  });
});

// Workbook BIFF8 minimal dalam kontainer CFB, untuk kasus yang tidak dihasilkan LibreOffice.
function tinyXLS(globals, sheet) {
  const rec = (id, data) => [id & 0xff, id >> 8, data.length & 0xff, data.length >> 8, ...data];
  const u16 = n => [n & 0xff, (n >> 8) & 0xff], u32 = n => [...u16(n & 0xffff), ...u16(n >>> 16)];
  const bof = type => rec(0x0809, [...u16(0x0600), ...u16(type), ...new Array(12).fill(0)]);
  const build = offset => [...bof(5), ...rec(0x0085, [...u32(offset), 0, 0, 1, 0, 0x41]), ...globals(rec, u16, u32), ...rec(0x000a, [])];
  const head = build(build(0).length);
  const stream = [...head, ...bof(0x10), ...sheet(rec, u16, u32), ...rec(0x000a, [])];
  while (stream.length < 4608) stream.push(0);                       // >= 4096 supaya tidak masuk mini stream
  const sectors = Math.ceil(stream.length / 512);
  const out = new Uint8Array(512 * (3 + sectors)), dv = new DataView(out.buffer);
  out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  dv.setUint16(24, 0x3e, true); dv.setUint16(26, 3, true); dv.setUint16(28, 0xfffe, true); dv.setUint16(30, 9, true); dv.setUint16(32, 6, true);
  dv.setUint32(44, 1, true); dv.setUint32(48, 1, true); dv.setUint32(56, 4096, true); dv.setUint32(60, 0xfffffffe, true); dv.setUint32(68, 0xfffffffe, true);
  for (let i = 0; i < 109; i++) dv.setUint32(76 + i * 4, i ? 0xffffffff : 0, true);
  const fat = 512;                                                    // sektor 0 = FAT, 1 = direktori, 2.. = stream
  for (let i = 0; i < 128; i++) dv.setUint32(fat + i * 4, 0xffffffff, true);
  dv.setUint32(fat, 0xfffffffd, true); dv.setUint32(fat + 4, 0xfffffffe, true);
  for (let i = 0; i < sectors; i++) dv.setUint32(fat + (2 + i) * 4, i === sectors - 1 ? 0xfffffffe : 3 + i, true);
  const entry = (n, name, type, start, size) => {
    const o = 1024 + n * 128;
    [...name].forEach((ch, i) => dv.setUint16(o + i * 2, ch.charCodeAt(0), true));
    dv.setUint16(o + 64, (name.length + 1) * 2, true); out[o + 66] = type; dv.setUint32(o + 116, start, true); dv.setUint32(o + 120, size, true);
  };
  entry(0, "Root Entry", 5, 0xfffffffe, 0); entry(1, "Workbook", 2, 2, stream.length);
  out.set(stream, 1536);
  return out;
}

describe("pembaca .xls: kasus buatan", () => {
  const labels = rec => [...rec(0x00fd, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), ...rec(0x00fd, [1, 0, 0, 0, 0, 0, 1, 0, 0, 0])];
  it("teks yang menyambung ke CONTINUE boleh berganti lebar karakter (byte opsi baru)", () => {
    const sst = (rec, u16, u32) => [
      ...rec(0x00fc, [...u32(2), ...u32(2), ...u16(6), 0, 0x41, 0x42, 0x43]),                        // "ABC" 8-bit, 3 karakter lagi menyusul
      ...rec(0x003c, [1, 0x44, 0, 0xc9, 0, 0x46, 0, ...u16(2), 0, 0x6f, 0x6b]),                      // lanjut 16-bit "DÉF", lalu teks kedua "ok"
    ];
    const r = readXLS(tinyXLS(sst, labels));
    expect(r.sheetNames).toEqual(["A"]);
    expect(r.headers).toEqual(["ABCDÉF"]);
    expect(r.rows).toEqual([["ok"]]);
  });
  it("berkata sandi dan versi lama ditolak dengan pesan jelas", () => {
    expect(() => readXLS(tinyXLS(rec => rec(0x002f, [0, 0]), labels))).toThrow(/berkata sandi/);
    const old = tinyXLS(() => [], labels);
    old[1536 + 4] = 0; old[1536 + 5] = 5;                              // BOF versi 0x0500 (Excel 95)
    expect(() => readXLS(old)).toThrow(/versi lama/);
  });
  it("lembar sangat lebar dengan banyak baris ditolak sebelum memori habis", () => {
    const wide = (rec, u16) => { const out = []; for (let r = 0; r < 1300; r++) out.push(...rec(0x0203, [...u16(r), ...u16(16383), 0, 0, 0, 0, 0, 0, 0, 0, 0xf0, 0x3f])); return out; };
    expect(() => readXLS(tinyXLS(() => [], wide))).toThrow(/20 juta sel/);
  });
});

describe("mengenali isi berkas", () => {
  it("dari byte, bukan dari ekstensi", async () => {
    expect(sniff(XLS)).toBe("xls");
    expect(sniff(enc("a;b\n1;2"))).toBe("text");
    expect(sniff(enc("﻿ \n<HTML><body><table>"))).toBe("html");
    expect(sniff(enc('<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet">'))).toBe("xml2003");
    const xlsx = await writeXLSX([{ name: "a", table: makeTable("a", [{ name: "x", type: "number" }], [[1]]) }]);
    expect(sniff(xlsx)).toBe("xlsx");
    expect((await readAny(XLS, { sheetName: "Vendor" })).rows.length).toBe(3);
    expect((await readAny(enc("no;jumlah\n1;2,5"))).rows).toEqual([["1", "2,5"]]);
    await expect(readAny(enc('<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet">'))).rejects.toThrow(/XML Spreadsheet 2003/);
  });
  it("teks UTF-16 ber-BOM dan Windows-1252", () => {
    const utf16 = new Uint8Array([0xff, 0xfe, 0x61, 0x00, 0x3b, 0x00, 0xe9, 0x00]);
    expect(decodeText(utf16)).toBe("a;é");
    expect(decodeText(new Uint8Array([0x61, 0xe9]))).toBe("aé");
  });
});

describe("tabel HTML berekstensi .xls", () => {
  it("tabel pertama; script/style dilewati; entitas; colspan; br; tabel bersarang diratakan", () => {
    const html = `<html><head><style>td{color:red}</style><script>var x = "<table><tr><td>palsu</td></tr></table>";</script></head><body>
      <!-- <table><tr><td>komentar</td></tr></table> -->
      <TABLE border=1><tr><th>No</th><th colspan="2">Nama &amp; Alamat</th><th>Jumlah</th></tr>
      <tr><td>1</td><td>PT A<br>Jakarta</td><td>&nbsp;</td><td>1.250.000,50</td>
      <tr><td>2<td>&#x110000;B&#65;</td><td><table><tr><td>dalam</td></tr></table></td><td>3</td></tr>
      </table><table><tr><td>tabel kedua</td></tr></table>`;
    const r = readHTMLTable(html);
    expect(r.headers).toEqual(["No", "Nama & Alamat", "", "Jumlah"]);
    expect(r.rows).toEqual([["1", "PT A Jakarta", "", "1.250.000,50"], ["2", "BA", "", ""], ["dalam", "", "", ""], ["3", "", "", ""]]);
    expect(buildTable("t", r.headers, [r.rows[0]]).rows[0][3]).toBe(1250000.5);
  });
  it("sel di luar tabel diabaikan", () => {
    expect(readHTMLTable("<td>luar</td><tr><td>juga luar</td></tr><table><tr><td>a</td></tr><tr><td>b</td></tr></table>")).toEqual({ headers: ["a"], rows: [["b"]] });
  });
  it("tanpa tabel = error; tag tak tertutup tidak membuat macet", () => {
    expect(() => readHTMLTable("<html><p>halo</p></html>")).toThrow(/tidak memuat tabel/);
    const big = "<table>" + "<tr><td>x".repeat(50000) + "<td " + "a".repeat(200000);
    const started = Date.now();
    expect(readHTMLTable(big).rows.length).toBe(49999);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(() => readHTMLTable("<table>" + "<tr><td>x</td></tr>".repeat(12), { maxRows: 10 })).toThrow(/lebih dari 10 baris/);
  });
});

describe("ekspor XLSX", () => {
  const table = makeTable("hasil", [{ name: "no_faktur", type: "text" }, { name: "tanggal", type: "date" }, { name: "jumlah", type: "number" }, { name: "catatan", type: "text" }], [
    ["00123", "2026-01-15", 1250000.5, '=HYPERLINK("http://x","klik")'],
    ["F-2", null, -3, "a & <b> \u0001 ' \" 日本語"],
    ["F-3", "2024-02-29", 0, null],
    [null, null, 12345678901234, "+cmd|' /C calc'!A0"],
  ]);
  it("bolak-balik: nilai dan tipe bertahan; teks berawalan = tidak menjadi formula", async () => {
    const bytes = await writeXLSX([{ name: "hasil", table }]);
    const r = await readXLSX(bytes);
    expect(r.headers).toEqual(["no_faktur", "tanggal", "jumlah", "catatan"]);
    expect(r.rows).toEqual([
      ["00123", "2026-01-15", "1250000.5", '=HYPERLINK("http://x","klik")'],
      ["F-2", "", "-3", "a & <b>  ' \" 日本語"],
      ["F-3", "2024-02-29", "0", ""],
      ["", "", "12345678901234", "+cmd|' /C calc'!A0"],
    ]);
    const back = buildTable("b", r.headers, r.rows);
    expect(back.columns.map(c => c.type)).toEqual(["text", "date", "number", "text"]);
    expect(back.rows[0]).toEqual(["00123", "2026-01-15", 1250000.5, '=HYPERLINK("http://x","klik")']);
    // Tanggal sebelum 1 Maret 1900 (wilayah bug kabisat Excel) ditulis sebagai teks, bukan nomor seri.
    const old = await readXLSX(await writeXLSX([{ name: "t", table: makeTable("t", [{ name: "tgl", type: "date" }], [["1899-12-31"], ["1900-03-01"]]) }]));
    expect(old.rows).toEqual([["1899-12-31"], ["1900-03-01"]]);
  });
  it("banyak lembar; nama lembar disanitasi dan unik tanpa beda huruf besar", async () => {
    expect(sheetNames(["Hasil: uji/1", "hasil: uji/1", "", "x".repeat(40), "x".repeat(40)])).toEqual(["Hasil_ uji_1", "hasil_ uji_1_2", "Lembar3", "x".repeat(31), "x".repeat(29) + "_2"]);
    const bytes = await writeXLSX([{ name: "A", table }, { name: "a", table: makeTable("v", [{ name: "x", type: "number" }], [[7]]) }]);
    const first = await readXLSX(bytes);
    expect(first.sheetNames).toEqual(["A", "a_2"]);
    expect((await readXLSX(bytes, { sheetName: "a_2" })).rows).toEqual([["7"]]);
  });
  it("tabel besar ditulis per potongan dan terbaca utuh", async () => {
    const rows = Array.from({ length: 5001 }, (_, i) => [i + 1, `baris ${i + 1}`]);
    const bytes = await writeXLSX([{ name: "besar", table: makeTable("b", [{ name: "n", type: "number" }, { name: "t", type: "text" }], rows) }]);
    const r = await readXLSX(bytes);
    expect(r.rows.length).toBe(5001);
    expect(r.rows[2000]).toEqual(["2001", "baris 2001"]);
    expect(r.rows[5000]).toEqual(["5001", "baris 5001"]);
  });
  it("tanpa tabel = error", async () => {
    await expect(writeXLSX([])).rejects.toThrow(/Tidak ada tabel/);
  });
  it("tanpa CompressionStream: ditulis tanpa kompresi dan tetap terbaca; tanggal sebelum 1 Maret 1900 berupa teks", async () => {
    const original = globalThis.CompressionStream;
    globalThis.CompressionStream = undefined;
    let bytes;
    try { bytes = await writeXLSX([{ name: "t", table: makeTable("t", [{ name: "tgl", type: "date" }, { name: "teks", type: "text" }], [["1900-02-28", "=1+1"], ["2026-01-15", "x"]]) }]); }
    finally { globalThis.CompressionStream = original; }
    const raw = new TextDecoder().decode(bytes);
    expect(raw).toContain('<c r="A2" t="inlineStr"><is><t xml:space="preserve">1900-02-28</t></is></c>');     // nomor seri Excel di rentang ini bergeser sehari
    expect(raw).toContain('<c r="A3" s="1"><v>46037</v></c>');
    expect(raw).toContain('<t xml:space="preserve">=1+1</t>');
    expect(raw).not.toContain("<f>");                                                                             // tidak pernah ada sel formula
    expect((await readXLSX(bytes)).rows).toEqual([["1900-02-28", "=1+1"], ["2026-01-15", "x"]]);
  });
});

describe("penyimpanan di browser", () => {
  it("planSave hanya menulis tabel yang objeknya berganti; tidak pernah menghapus", () => {
    const a = { name: "a" }, b = { name: "b" }, b2 = { name: "b" }, c = { name: "c" };
    const saved = new Map([["a", a], ["b", b], ["lama", { name: "lama" }]]);
    expect(planSave(saved, new Map([["a", a], ["b", b2], ["c", c]]))).toEqual([b2, c]);
    expect(planSave(new Map(), new Map([["a", a]]))).toEqual([a]);
    expect(planSave(saved, new Map())).toEqual([]);
  });
  it("database terpisah per tenant dan per pengguna", () => {
    setActiveTenant(null);
    expect(databaseName(null)).toBe("dawwin-tahlil");
    expect(databaseName("u1")).toBe("dawwin-tahlil:u1");
    setActiveTenant("t9");
    expect(databaseName("u1")).toBe("dawwin-tahlil:t9:u1");
    expect(databaseName("u2")).not.toBe(databaseName("u1"));
    setActiveTenant(null);
  });
});

import { findingDraft, newFinding, nextFindingId, testLabel } from "../src/analytics/finding.js";
import { workpaperSheets } from "../src/analytics/workpaper.js";
import { runScript, createWorkspace, addTable } from "../src/analytics/script.js";

describe("draf temuan dari hasil uji", () => {
  const src = buildTable("pengadaan", ["faktur", "vendor"], [["F1", "PT Rahasia Sekali"], ["F1", "PT Rahasia Sekali"], ["F2", "CV Lain"]]);
  const run = runScript('OPEN pengadaan\nDUPLICATES ON faktur TO ganda\nEXTRACT IF vendor = "PT Rahasia Sekali" TO saring', addTable(createWorkspace(), src), { now: () => "2026-12-03T07:00:00.000Z" });
  it("draf bawaan hanya ringkasan: tanpa isi baris dan tanpa teks perintah", () => {
    const d = findingDraft(run.ws.tables.get("saring"));
    expect(d.title).toBe("[Analitik] Penyaringan baris pada pengadaan");
    expect(d.condition).toBe("Penyaringan baris atas tabel pengadaan (3 baris) menghasilkan 2 baris pada tabel hasil saring.\n2 dari 3 baris memenuhi syarat.\nDijalankan 2026-12-03 dengan DAWWIN Data Analytics.");
    expect(JSON.stringify(d)).not.toContain("Rahasia");
    expect(findingDraft(run.ws.tables.get("saring"), { includeCommand: true }).condition).toContain('Perintah: EXTRACT IF vendor = "PT Rahasia Sekali" TO saring');
    expect(findingDraft(run.ws.tables.get("ganda")).condition).toContain("1 kelompok duplikat, 2 baris.");
  });
  it("label uji dan ID berikutnya", () => {
    expect(testLabel("sample mus on x size 3")).toBe("Sampel MUS");
    expect(testLabel("EVALUATE ATTRIBUTE ERRORS 1")).toBe("Evaluasi sampel atribut");
    expect(testLabel("")).toBe("Uji analitik");
    expect(nextFindingId([])).toBe("F001");
    expect(nextFindingId([{ id: "F001" }, { id: "F007" }, { id: "X9" }, { id: "F003" }, null])).toBe("F008");   // tidak bertabrakan setelah ada yang dihapus
    expect(nextFindingId([{ id: "F999" }])).toBe("F1000");
  });
  it("temuan baru berbentuk sama dengan buatan tab Temuan", () => {
    const f = newFinding("F002", { title: "j", condition: "k" }, "2026-12-03");
    expect(Object.keys(f).sort()).toEqual(["cause", "condition", "cosoComponents", "createdDate", "criteria", "domain", "effect", "id", "managementResponse", "pic", "rating", "recommendation", "riskCategories", "status", "targetDate", "title"].sort());
    expect(f).toMatchObject({ id: "F002", rating: "medium", status: "open", title: "j", condition: "k", createdDate: "2026-12-03" });
  });
});

describe("kertas kerja", () => {
  it("ringkasan, sumber, log, lalu tiap tabel hasil; tabel impor tidak disalin; tabel besar dipotong", async () => {
    const src = buildTable("trx", ["n"], Array.from({ length: 30 }, (_, i) => [String(i + 1)]), { file: "trx.csv", bytes: 99, sha256: "abc" });
    const run = runScript("OPEN trx\nEXTRACT IF n > 5 TO besar\nTOP 3 ON n TO tiga\nEXTRACT IF tidak_ada = 1", addTable(createWorkspace(), src), { now: () => "2026-12-03T07:00:00.000Z" });
    const sheets = workpaperSheets([...run.ws.tables.values()], run.log, { maxRows: 10, exportedAt: "2026-12-03T08:00:00.000Z" });
    expect(sheets.map(s => s.name)).toEqual(["Ringkasan", "Sumber Data", "Log", "besar", "tiga"]);
    expect(sheets[0].table.rows).toEqual([
      ["besar", "EXTRACT IF n > 5 TO besar", "trx", 30, 25, "25 dari 30 baris memenuhi syarat.", "2026-12-03T07:00:00.000Z", "dipotong: 10 baris pertama"],
      ["tiga", "TOP 3 ON n TO tiga", "trx", 30, 3, "3 baris dengan n terbesar dari 30 baris berisi.", "2026-12-03T07:00:00.000Z", "lengkap"],
    ]);
    expect(sheets[1].table.rows).toEqual([["trx", "trx.csv", "", 99, "abc", 30, 1]]);
    expect(sheets[2].table.rows.map(r => r[1])).toEqual(["INFO", "OK", "OK", "OK", "GAGAL"]);
    expect(sheets[3].table.rows.length).toBe(10);
    expect(run.ws.tables.get("besar").rows.length).toBe(25);          // tabel asli tidak ikut terpotong
    const bytes = await writeXLSX(sheets);
    expect((await readXLSX(bytes)).sheetNames).toEqual(["Ringkasan", "Sumber Data", "Log", "besar", "tiga"]);
    expect((await readXLSX(bytes, { sheetName: "tiga" })).rows.map(r => r[1])).toEqual(["30", "29", "28"]);
  });
});
