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
