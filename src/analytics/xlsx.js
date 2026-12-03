// Pembaca XLSX minimal (spec 003): ZIP (central directory) + deflate-raw bawaan platform + XML sheet.
// Hanya membaca nilai (bukan formula). Batas ukuran mencegah zip bomb.

const MAX_ENTRY = 150 * 1024 * 1024;      // byte hasil dekompresi per berkas
const MAX_TOTAL = 300 * 1024 * 1024;
export const MAX_CELLS = 20000000;
const decoder = new TextDecoder("utf-8");

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

function readDirectory(bytes) {
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (u32(bytes, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Berkas bukan XLSX yang valid (bukan arsip ZIP).");
  const count = u16(bytes, eocd + 10), offset = u32(bytes, eocd + 16);
  if (count === 0xffff || offset === 0xffffffff) throw new Error("XLSX berformat ZIP64 belum didukung. Simpan ulang sebagai CSV.");
  const entries = new Map();
  let p = offset, total = 0;
  for (let n = 0; n < count; n++) {
    if (u32(bytes, p) !== 0x02014b50) throw new Error("Direktori ZIP rusak.");
    const method = u16(bytes, p + 10), compSize = u32(bytes, p + 20), size = u32(bytes, p + 24);
    const nameLen = u16(bytes, p + 28), extraLen = u16(bytes, p + 30), commentLen = u16(bytes, p + 32), local = u32(bytes, p + 42);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    total += size;
    if (size > MAX_ENTRY || total > MAX_TOTAL) throw new Error("XLSX terlalu besar setelah dibuka (batas 300 MB). Pecah berkasnya atau pakai CSV.");
    entries.set(name, { method, compSize, size, local });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function inflate(data, limit) {
  if (typeof DecompressionStream === "undefined") throw new Error("Browser ini belum mendukung pembacaan XLSX. Pakai Chrome/Edge/Firefox terbaru atau CSV.");
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader(), chunks = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > limit) { await reader.cancel(); throw new Error("XLSX terlalu besar setelah dibuka. Pakai CSV."); }
    chunks.push(value);
  }
  const out = new Uint8Array(length);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

async function readEntry(bytes, entries, name) {
  const e = entries.get(name);
  if (!e) return null;
  if (u32(bytes, e.local) !== 0x04034b50) throw new Error("Isi ZIP rusak.");
  const start = e.local + 30 + u16(bytes, e.local + 26) + u16(bytes, e.local + 28);
  const data = bytes.subarray(start, start + e.compSize);
  if (e.method === 0) return decoder.decode(data);
  if (e.method !== 8) throw new Error("Metode kompresi XLSX tidak didukung.");
  return decoder.decode(await inflate(data, MAX_ENTRY));
}

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const codePoint = n => (Number.isInteger(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : "");
export const unescapeXml = s => s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, e) =>
  e[0] === "#" ? codePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e]);
const attr = (tag, name) => { const m = tag.match(new RegExp(`\\b${name}="([^"]*)"`)); return m ? unescapeXml(m[1]) : null; };
const texts = xml => { let out = ""; for (const m of xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) out += unescapeXml(m[1]); return out; };

export const BUILTIN_DATE = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
export const isDateFormat = code => /[dmyhs]/i.test(String(code).replace(/"[^"]*"|\[[^\]]*\]|\\./g, "")) && !/general/i.test(code);

function dateStyles(stylesXml) {
  if (!stylesXml) return [];
  const custom = new Map();
  for (const m of stylesXml.matchAll(/<numFmt\b[^>]*>/g)) custom.set(Number(attr(m[0], "numFmtId")), attr(m[0], "formatCode") || "");
  const xfs = (stylesXml.match(/<cellXfs\b[\s\S]*?<\/cellXfs>/) || [""])[0];
  return [...xfs.matchAll(/<xf\b[^>]*>/g)].map(m => {
    const id = Number(attr(m[0], "numFmtId") || 0);
    return BUILTIN_DATE.has(id) || (custom.has(id) && isDateFormat(custom.get(id)));
  });
}

export function serialToDate(serial, date1904) {
  const days = Math.floor(serial) + (date1904 ? 1462 : 0);
  const d = new Date(Date.UTC(1899, 11, 30) + days * 86400000);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
}

function colIndex(ref) {
  let n = 0;
  for (const ch of ref) { const c = ch.charCodeAt(0); if (c < 65 || c > 90) break; n = n * 26 + (c - 64); }
  return n - 1;
}

export function plainNumber(text) {
  const n = Number(text);
  if (!Number.isFinite(n)) return text;
  return /e/i.test(String(n)) ? n.toFixed(Math.abs(n) < 1 ? 10 : 0).replace(/\.?0+$/, "") : String(n);
}

/**
 * ArrayBuffer/Uint8Array -> {sheetNames, sheet, headers, rows}. Membaca lembar pertama (atau `sheetName`).
 * Baris pertama yang berisi dianggap judul kolom. Sel error dan kosong menjadi "".
 */
export async function readXLSX(input, { sheetName, maxRows = 500000 } = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const entries = readDirectory(bytes);
  const workbook = await readEntry(bytes, entries, "xl/workbook.xml");
  if (!workbook) throw new Error("Berkas bukan XLSX yang valid (xl/workbook.xml tidak ada). Berkas .xls lama tidak didukung.");
  const rels = (await readEntry(bytes, entries, "xl/_rels/workbook.xml.rels")) || "";
  const targets = new Map();
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) targets.set(attr(m[0], "Id"), attr(m[0], "Target"));
  const sheets = [...workbook.matchAll(/<sheet\b[^>]*>/g)].map(m => ({ name: attr(m[0], "name"), rid: attr(m[0], "r:id") }));
  if (!sheets.length) throw new Error("XLSX tidak punya lembar kerja.");
  const chosen = sheetName ? sheets.find(s => s.name === sheetName) : sheets[0];
  if (!chosen) throw new Error(`Lembar "${sheetName}" tidak ada. Tersedia: ${sheets.map(s => s.name).join(", ")}`);
  let target = targets.get(chosen.rid) || "worksheets/sheet1.xml";
  target = target.startsWith("/") ? target.slice(1) : "xl/" + target.replace(/^\.\//, "");
  const sheetXml = await readEntry(bytes, entries, target);
  if (sheetXml === null) throw new Error("Isi lembar kerja tidak ditemukan.");
  const date1904 = /<workbookPr\b[^>]*date1904="(1|true)"/.test(workbook);
  const shared = [];
  const sst = await readEntry(bytes, entries, "xl/sharedStrings.xml");
  if (sst) for (const m of sst.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g)) shared.push(m[1] ? texts(m[1]) : "");
  const isDate = dateStyles(await readEntry(bytes, entries, "xl/styles.xml"));

  const grid = [];
  let width = 0;
  for (const rm of sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row = [];
    let next = 0;
    for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const tag = cm[1], body = cm[2] || "";
      const ref = attr(tag, "r");
      const c = ref ? colIndex(ref) : next;
      next = c + 1;
      const type = attr(tag, "t"), style = Number(attr(tag, "s") || 0);
      const vm = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
      const v = vm ? unescapeXml(vm[1]) : "";
      let value;
      if (type === "s") value = shared[Number(v)] ?? "";
      else if (type === "inlineStr") value = texts(body);
      else if (type === "str") value = v;
      else if (type === "b") value = v === "1" ? "TRUE" : "FALSE";
      else if (type === "e") value = "";
      else if (v === "") value = "";
      else value = isDate[style] ? serialToDate(Number(v), date1904) : plainNumber(v);
      if (c >= 0 && c < 16384) { row[c] = value; if (c + 1 > width) width = c + 1; }
    }
    if (row.some(x => x !== undefined && String(x).trim() !== "")) {
      grid.push(row);
      if (grid.length > maxRows + 1) throw new Error(`Lembar berisi lebih dari ${maxRows.toLocaleString("id-ID")} baris.`);
    }
  }
  if (!grid.length) return { sheetNames: sheets.map(s => s.name), sheet: chosen.name, headers: [], rows: [] };
  if (grid.length * width > MAX_CELLS) throw new Error("Lembar terlalu lebar untuk jumlah barisnya (lebih dari 20 juta sel). Hapus kolom kosong di kanan lalu impor ulang.");
  const fill = r => Array.from({ length: width }, (_, i) => (r[i] === undefined ? "" : String(r[i])));
  return { sheetNames: sheets.map(s => s.name), sheet: chosen.name, headers: fill(grid[0]).map(h => h.trim()), rows: grid.slice(1).map(fill) };
}
