// Kertas kerja (spec 004): satu workbook berisi ringkasan, sumber data, log, dan tiap tabel hasil.

import { makeTable } from "./table.js";

const text = name => ({ name, type: "text" }), number = name => ({ name, type: "number" });

/** tables: tabel ruang kerja; log: log sesi. Hasil: [{name, table}] untuk writeXLSX. */
export function workpaperSheets(tables, log, { maxRows = 50000, exportedAt = new Date().toISOString() } = {}) {
  const imports = tables.filter(t => t.meta?.source === "impor"), results = tables.filter(t => t.meta?.source !== "impor");
  const summary = makeTable("ringkasan", [text("tabel_hasil"), text("perintah"), text("tabel_sumber"), number("baris_masuk"), number("baris_keluar"), text("catatan"), text("waktu"), text("di_kertas_kerja")],
    results.map(t => [t.name, t.meta.command || "", t.meta.source || "", t.meta.rowsIn ?? null, t.rows.length, t.meta.note || "", t.meta.at || "",
      t.rows.length > maxRows ? `dipotong: ${maxRows.toLocaleString("id-ID")} baris pertama` : "lengkap"]));
  const sources = makeTable("sumber", [text("tabel"), text("berkas"), text("lembar"), number("ukuran_byte"), text("sha256"), number("baris"), number("kolom")],
    imports.map(t => [t.name, t.meta.file || "", t.meta.sheet || "", t.meta.bytes ?? null, t.meta.sha256 || "", t.rows.length, t.columns.length]));
  const journal = makeTable("log", [text("waktu"), text("status"), text("perintah"), text("pesan"), text("tabel_hasil"), number("baris_masuk"), number("baris_keluar")],
    [[exportedAt, "INFO", "Kertas kerja diekspor dari DAWWIN Data Analytics", "", "", null, null],
      ...log.map(l => [l.at || "", l.ok ? "OK" : "GAGAL", l.text || "", l.message || "", l.output || "", l.rowsIn ?? null, l.rowsOut ?? null])]);
  return [
    { name: "Ringkasan", table: summary }, { name: "Sumber Data", table: sources }, { name: "Log", table: journal },
    ...results.map(t => ({ name: t.name, table: t.rows.length > maxRows ? { ...t, rows: t.rows.slice(0, maxRows) } : t })),
  ];
}
