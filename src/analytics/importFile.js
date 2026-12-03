// Impor berkas (spec 004): kenali isi berkas dari byte-nya, bukan dari ekstensi.
// Banyak sistem mengekspor HTML atau teks berekstensi .xls.

import { parseCSV } from "./csv.js";
import { readXLSX, unescapeXml } from "./xlsx.js";
import { readXLS } from "./xls.js";

/** "xlsx" | "xls" | "html" | "xml2003" | "text" */
export function sniff(bytes) {
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) return "xlsx";
  if (bytes.length >= 8 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) return "xls";
  const head = decodeText(bytes.subarray(0, 4096)).replace(/^\uFEFF/, "").trimStart().toLowerCase();
  if (head.startsWith("<") && head.includes("urn:schemas-microsoft-com:office:spreadsheet")) return "xml2003";
  if (head.startsWith("<") && /<(table|html|!doctype html)\b/.test(head)) return "html";
  return "text";
}

/** UTF-8 (dengan/ tanpa BOM), UTF-16 ber-BOM, selain itu Windows-1252. */
export function decodeText(bytes) {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return new TextDecoder("windows-1252").decode(bytes); }
}

const NAMED = { nbsp: " ", ndash: "–", mdash: "—", copy: "©", reg: "®", trade: "™", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };
const decodeEntities = s => unescapeXml(s.replace(/&([a-z]+);/g, (m, n) => (Object.prototype.hasOwnProperty.call(NAMED, n) ? NAMED[n] : m)));

/**
 * Tabel HTML pertama -> {headers, rows}. Pemindai satu lintasan; markup tidak pernah dirender.
 * Isi <script>/<style> dilewati, tabel bersarang diratakan, colspan mengisi sel kosong.
 */
export function readHTMLTable(text, { maxRows = 500000 } = {}) {
  const lower = text.toLowerCase();
  const grid = [];
  let row = null, cell = null, span = 1, depth = 0, i = 0, started = false;
  const closeCell = () => {
    if (cell === null) return;
    row.push(decodeEntities(cell).replace(/\s+/g, " ").trim());
    for (let k = 1; k < span; k++) row.push("");
    cell = null; span = 1;
  };
  const closeRow = () => {
    closeCell();
    if (row && row.some(x => x !== "")) { grid.push(row); if (grid.length > maxRows + 1) throw new Error(`Tabel berisi lebih dari ${maxRows.toLocaleString("id-ID")} baris.`); }
    row = null;
  };
  while (i < text.length) {
    const lt = text.indexOf("<", i);
    if (lt < 0) { if (cell !== null) cell += text.slice(i); break; }
    if (cell !== null && lt > i) cell += text.slice(i, lt);
    if (lower.startsWith("<!--", lt)) { const e = text.indexOf("-->", lt + 4); i = e < 0 ? text.length : e + 3; continue; }
    const gt = text.indexOf(">", lt + 1);
    if (gt < 0) break;
    const tag = lower.slice(lt + 1, gt), closing = tag[0] === "/";
    const name = (closing ? tag.slice(1) : tag).match(/^[a-z0-9]+/)?.[0] || "";
    i = gt + 1;
    if (!closing && (name === "script" || name === "style")) { const e = lower.indexOf(`</${name}`, i); i = e < 0 ? text.length : e; continue; }
    if (name === "table") {
      if (!closing) { depth++; started = true; } else if (--depth <= 0 && started) { closeRow(); break; }
    } else if (!depth) continue;
    else if (name === "tr") { closeRow(); if (!closing) row = []; }
    else if (name === "td" || name === "th") {
      if (closing) closeCell();
      else {
        if (!row) row = [];
        closeCell();
        cell = "";
        const m = tag.match(/\bcolspan\s*=\s*["']?(\d{1,3})/);
        span = m ? Math.min(Math.max(Number(m[1]), 1), 200) : 1;
      }
    } else if (name === "br" && cell !== null) cell += " ";
  }
  closeRow();
  if (!started) throw new Error("Berkas HTML ini tidak memuat tabel.");
  if (!grid.length) return { headers: [], rows: [] };
  const width = grid.reduce((w, r) => Math.max(w, r.length), 0);
  if (width > 16384) throw new Error("Tabel HTML terlalu lebar.");
  const fill = r => Array.from({ length: width }, (_, k) => r[k] ?? "");
  return { headers: fill(grid[0]), rows: grid.slice(1).map(fill) };
}

/** Baca berkas apa pun yang didukung. Hasil: {kind, headers, rows, sheet?, sheetNames?}. */
export async function readAny(input, { sheetName, maxRows } = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const kind = sniff(bytes);
  if (kind === "xlsx") return { kind, ...(await readXLSX(bytes, { sheetName, maxRows })) };
  if (kind === "xls") return { kind, ...readXLS(bytes, { sheetName, maxRows }) };
  if (kind === "xml2003") throw new Error("Format XML Spreadsheet 2003 belum didukung. Buka di Excel lalu simpan sebagai .xlsx.");
  if (kind === "html") return { kind, ...readHTMLTable(decodeText(bytes), { maxRows }) };
  return { kind, ...parseCSV(decodeText(bytes)) };
}
