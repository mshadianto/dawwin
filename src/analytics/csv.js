// Parser dan penulis CSV untuk modul Data Analytics (spec 003). Murni, tanpa DOM.

const DELIMITERS = [",", ";", "\t", "|"];

/** Tebak pemisah dari baris pertama (di luar tanda kutip). */
export function detectDelimiter(text) {
  const firstLine = text.split(/\r?\n/, 1)[0] || "";
  let best = ",", bestCount = -1;
  for (const d of DELIMITERS) {
    let count = 0, quoted = false;
    for (const ch of firstLine) {
      if (ch === '"') quoted = !quoted;
      else if (ch === d && !quoted) count++;
    }
    if (count > bestCount) { best = d; bestCount = count; }
  }
  return best;
}

/** Hasil: { headers: string[], rows: string[][], delimiter }. Baris kosong dilewati. */
export function parseCSV(input, delimiter) {
  let text = String(input ?? "");
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const d = delimiter || detectDelimiter(text);
  const records = [];
  let field = "", record = [], quoted = false, i = 0, sawAny = false;
  const pushField = () => { record.push(field); field = ""; };
  const pushRecord = () => {
    pushField();
    if (record.length > 1 || record[0].trim() !== "") records.push(record);
    record = []; sawAny = false;
  };
  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      field += ch; i++; continue;
    }
    if (ch === '"' && field === "") { quoted = true; sawAny = true; i++; continue; }
    if (ch === d) { pushField(); sawAny = true; i++; continue; }
    if (ch === "\r") { i++; continue; }
    if (ch === "\n") { pushRecord(); i++; continue; }
    field += ch; sawAny = true; i++;
  }
  if (sawAny || field !== "" || record.length) pushRecord();
  if (!records.length) return { headers: [], rows: [], delimiter: d };
  const headers = records[0].map(h => h.trim());
  const rows = records.slice(1).map(r => {
    const out = r.slice(0, headers.length);
    while (out.length < headers.length) out.push("");
    return out;
  });
  return { headers, rows, delimiter: d };
}

// Sel teks yang diawali = + - @ bisa dieksekusi sebagai formula saat dibuka di Excel.
const FORMULA_START = /^[=+\-@\t\r]/;

function cell(value, type) {
  if (value === null || value === undefined) return "";
  let s = String(value);
  if (type !== "number" && FORMULA_START.test(s)) s = "'" + s;
  return /[",\n\r;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/** Tabel -> teks CSV (pemisah koma, aman dari formula injection). */
export function toCSV(table) {
  const lines = [table.columns.map(c => cell(c.label || c.name, "text")).join(",")];
  for (const row of table.rows) lines.push(row.map((v, i) => cell(v, table.columns[i].type)).join(","));
  return lines.join("\r\n");
}
