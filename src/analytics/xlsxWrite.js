// Penulis XLSX minimal (spec 004). Teks ditulis sebagai inlineStr (tidak pernah formula),
// XML lembar dibangun per potongan dan dialirkan ke kompresor.

const encoder = new TextEncoder();
const MAX_ROWS = 1048575;
const CHUNK_ROWS = 2000;

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crcUpdate(crc, bytes) {
  let c = crc;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return c;
}

const xml = s => String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "").replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function colRef(n) {
  let s = "";
  for (let x = n + 1; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(65 + ((x - 1) % 26)) + s;
  return s;
}

const EPOCH = Date.UTC(1899, 11, 30), MIN_SERIAL_DATE = Date.UTC(1900, 2, 1);
function dateSerial(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(t) || t < MIN_SERIAL_DATE ? null : Math.round((t - EPOCH) / 86400000);
}

const textCell = (ref, v, style = "") => `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`;

/** Nama lembar: <= 31 karakter, tanpa []:*?/\\, unik tanpa beda huruf besar. */
export function sheetNames(names) {
  const used = new Set();
  return names.map((raw, i) => {
    const base = String(raw ?? "").replace(/[[\]:*?/\\]/g, "_").replace(/^'+|'+$/g, "").trim().slice(0, 31) || `Lembar${i + 1}`;
    let name = base, n = 2;
    while (used.has(name.toLowerCase())) { const suffix = `_${n++}`; name = base.slice(0, 31 - suffix.length) + suffix; }
    used.add(name.toLowerCase());
    return name;
  });
}

function* sheetChunks(table) {
  const widths = table.columns.map(c => Math.min(60, Math.max(10, c.name.length + 2)));
  yield `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols><sheetData>`;
  yield `<row r="1">${table.columns.map((c, i) => textCell(`${colRef(i)}1`, c.name, ' s="2"')).join("")}</row>`;
  const refs = table.columns.map((_, i) => colRef(i));
  let buf = "";
  for (let r = 0; r < table.rows.length; r++) {
    const row = table.rows[r], n = r + 2;
    buf += `<row r="${n}">`;
    for (let c = 0; c < refs.length; c++) {
      const v = row[c];
      if (v === null || v === undefined || v === "") continue;
      if (typeof v === "number") { buf += Number.isFinite(v) ? `<c r="${refs[c]}${n}"><v>${v}</v></c>` : ""; continue; }
      const serial = table.columns[c].type === "date" ? dateSerial(v) : null;
      buf += serial === null ? textCell(`${refs[c]}${n}`, v) : `<c r="${refs[c]}${n}" s="1"><v>${serial}</v></c>`;
    }
    buf += "</row>";
    if ((r + 1) % CHUNK_ROWS === 0) { yield buf; buf = ""; }
  }
  yield `${buf}</sheetData></worksheet>`;
}

async function pack(chunks) {
  let crc = 0xffffffff, size = 0;
  const useDeflate = typeof CompressionStream !== "undefined";
  const out = [];
  let reading = null, writer = null;
  if (useDeflate) {
    const cs = new CompressionStream("deflate-raw");
    writer = cs.writable.getWriter();
    const reader = cs.readable.getReader();
    reading = (async () => { for (;;) { const { done, value } = await reader.read(); if (done) break; out.push(value); } })();
  }
  for (const text of chunks) {
    const bytes = encoder.encode(text);
    crc = crcUpdate(crc, bytes); size += bytes.length;
    if (writer) await writer.write(bytes); else out.push(bytes);
  }
  if (writer) { await writer.close(); await reading; }
  return { method: useDeflate ? 8 : 0, crc: (crc ^ 0xffffffff) >>> 0, size, parts: out, compSize: out.reduce((n, p) => n + p.length, 0) };
}

/**
 * [{name, table}] -> Uint8Array berkas .xlsx. `table`: {columns: [{name, type}], rows: [[...]]}.
 * Baris pertama tiap lembar = nama field (tebal, dibekukan).
 */
export async function writeXLSX(sheets) {
  if (!sheets.length) throw new Error("Tidak ada tabel untuk diekspor.");
  for (const s of sheets) if (s.table.rows.length > MAX_ROWS) throw new Error(`Tabel ${s.name} berisi lebih dari ${MAX_ROWS.toLocaleString("id-ID")} baris; ekspor sebagai CSV.`);
  const names = sheetNames(sheets.map(s => s.name));
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const files = [
    ["[Content_Types].xml", [`${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`]],
    ["_rels/.rels", [`${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`]],
    ["xl/workbook.xml", [`${head}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${xml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`]],
    ["xl/_rels/workbook.xml.rels", [`${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${names.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`]],
    ["xl/styles.xml", [`${head}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>`]],
    ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetChunks(s.table)]),
  ];

  const parts = [], central = [];
  let offset = 0;
  const u16 = n => [n & 0xff, (n >>> 8) & 0xff], u32 = n => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
  for (const [name, chunks] of files) {
    const nameBytes = encoder.encode(name);
    const e = await pack(chunks);
    if (e.size > 0xfffffffe || offset > 0xfffffffe) throw new Error("Hasil ekspor terlalu besar untuk XLSX; ekspor sebagai CSV.");
    const common = [...u16(20), ...u16(0x0800), ...u16(e.method), ...u16(0), ...u16(0x21), ...u32(e.crc), ...u32(e.compSize), ...u32(e.size), ...u16(nameBytes.length), ...u16(0)];
    parts.push(new Uint8Array([...u32(0x04034b50), ...common]), nameBytes, ...e.parts);
    central.push(new Uint8Array([...u32(0x02014b50), ...u16(20), ...common, ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset)]), nameBytes);
    offset += 30 + nameBytes.length + e.compSize;
  }
  const centralSize = central.reduce((n, p) => n + p.length, 0);
  parts.push(...central, new Uint8Array([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length), ...u32(centralSize), ...u32(offset), ...u16(0)]));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
