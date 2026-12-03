// Model tabel + inferensi tipe (spec 003). Baris disimpan sebagai array agar nama kolom
// seperti "__proto__" atau "constructor" tidak pernah menjadi kunci objek.

const MONTHS = {
  jan: 1, januari: 1, january: 1, feb: 2, februari: 2, february: 2, mar: 3, maret: 3, march: 3,
  apr: 4, april: 4, mei: 5, may: 5, jun: 6, juni: 6, june: 6, jul: 7, juli: 7, july: 7,
  agu: 8, agt: 8, agustus: 8, aug: 8, august: 8, sep: 9, sept: 9, september: 9,
  okt: 10, oktober: 10, oct: 10, october: 10, nov: 11, november: 11, nop: 11, des: 12, desember: 12, dec: 12, december: 12,
};

const pad = n => String(n).padStart(2, "0");

function validDate(y, m, d) {
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1) return null;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return d <= last ? `${y}-${pad(m)}-${pad(d)}` : null;
}

/** Teks -> "YYYY-MM-DD" atau null. order: "DMY" (default Indonesia) atau "MDY". */
export function parseDate(raw, order = "DMY") {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/);
  if (m) return validDate(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})$/);
  if (m) return order === "MDY" ? validDate(+m[3], +m[1], +m[2]) : validDate(+m[3], +m[2], +m[1]);
  m = s.match(/^(\d{1,2})[ \-]([A-Za-z]+)[ \-](\d{4})$/);
  if (m && MONTHS[m[2].toLowerCase()]) return validDate(+m[3], MONTHS[m[2].toLowerCase()], +m[1]);
  return null;
}

/**
 * Teks -> number atau null. Mengenali 1.234.567,89 (ID), 1,234,567.89 (EN), Rp, kurung negatif.
 * Pengenal ber-nol-depan ("00123") dan bilangan > 15 digit sengaja BUKAN angka (tetap teks).
 */
export function parseNumber(raw, style) {
  let s = String(raw ?? "").trim();
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1).trim(); }
  s = s.replace(/^(rp\.?|idr|usd|\$)\s*/i, "").replace(/\s+/g, "");
  if (s.startsWith("-")) { negative = !negative; s = s.slice(1); }
  else if (s.endsWith("-")) { negative = !negative; s = s.slice(0, -1); }
  if (!/^\d[\d.,]*$/.test(s) && !/^[.,]\d+$/.test(s)) return null;
  const dots = (s.match(/\./g) || []).length, commas = (s.match(/,/g) || []).length;
  let normalized;
  if (dots && commas) {
    const decimal = s.lastIndexOf(",") > s.lastIndexOf(".") ? "," : ".";
    const thousand = decimal === "," ? "." : ",";
    if ((decimal === "," ? commas : dots) > 1) return null;
    const [intPart, frac = ""] = s.split(decimal);
    if (!/^\d{1,3}(\d{3})*$/.test(intPart.split(thousand).join("")) || !intPart.split(thousand).slice(1).every(g => g.length === 3)) return null;
    normalized = intPart.split(thousand).join("") + "." + frac;
  } else if (dots || commas) {
    const sep = dots ? "." : ",";
    const parts = s.split(sep);
    const groups = parts.slice(1).every(g => g.length === 3) && parts[0].length <= 3 && parts[0].length > 0;
    const sepIsThousand = style === "ID" ? sep === "." : style === "EN" ? sep === "," : null;
    if (parts.length > 2) {
      if (!groups) return null;
      normalized = parts.join("");
    } else if (sepIsThousand === true) {
      if (!groups) return null;
      normalized = parts.join("");
    } else if (sepIsThousand === false) {
      normalized = parts.join(".");
    } else {
      // Satu pemisah tanpa petunjuk gaya: "1.234" ambigu. Titik = desimal, koma = desimal (ID),
      // kecuali pola ribuan sempurna dengan koma ("1,234") yang lazim di ekspor EN.
      normalized = sep === "," && groups ? parts.join("") : parts.join(".");
    }
  } else {
    if (s.length > 1 && s.startsWith("0")) return null;      // 00123 = pengenal, bukan angka
    normalized = s;
  }
  if (normalized.replace(/\D/g, "").length > 15) return null;  // presisi double tidak cukup
  const n = Number(normalized);
  if (!Number.isFinite(n)) return null;
  return negative ? -n : n;
}

/** Tebak gaya angka kolom: "ID" bila ada bukti titik-ribuan/koma-desimal, "EN" sebaliknya. */
export function detectNumberStyle(values) {
  let id = 0, en = 0;
  for (const v of values) {
    const s = String(v ?? "").trim();
    if (/\d\.\d{3},\d/.test(s) || /^\D*\d{1,3}(\.\d{3}){2,}\D*$/.test(s) || /\d,\d{1,2}\)?$/.test(s) && !/,\d{3}/.test(s)) id++;
    else if (/\d,\d{3}\.\d/.test(s) || /^\D*\d{1,3}(,\d{3}){2,}\D*$/.test(s) || /\d\.\d{1,2}\)?$/.test(s) && !/\.\d{3}/.test(s)) en++;
  }
  return id > en ? "ID" : en > id ? "EN" : id ? "ID" : null;
}

/** Tebak urutan tanggal: MDY hanya bila ada bukti (bagian kedua > 12) dan tak ada bukti DMY. */
export function detectDateOrder(values) {
  let dmy = 0, mdy = 0;
  for (const v of values) {
    const m = String(v ?? "").trim().match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.]\d{4}$/);
    if (!m) continue;
    if (+m[1] > 12) dmy++;
    else if (+m[2] > 12) mdy++;
  }
  return mdy > 0 && dmy === 0 ? "MDY" : "DMY";
}

export const RESERVED = new Set([
  "OPEN", "COMMENT", "DEFINE", "FIELD", "COMPUTED", "VERIFY", "STATISTICS", "EXTRACT", "FIELDS", "IF", "TO",
  "SORT", "ON", "DESC", "ASC", "SUMMARIZE", "SUBTOTAL", "CROSSTAB", "COLUMNS", "STRATIFY", "INTERVALS", "BOUNDS",
  "AGE", "CUTOFF", "DUPLICATES", "FUZZYDUP", "THRESHOLD", "GAPS", "SEQUENCE", "BENFORD", "LEADING",
  "OUTLIERS", "METHOD", "LIMIT", "SAMPLE", "RANDOM", "INTERVAL", "MUS", "SIZE", "SEED", "START",
  "JOIN", "KEY", "WITH", "TYPE", "APPEND", "PARAM", "AND", "OR", "NOT", "TRUE", "FALSE",
]);

/** Nama kolom aman untuk skrip: huruf kecil, angka, garis bawah; unik. */
export function safeNames(headers) {
  const used = new Set();
  return headers.map((h, i) => {
    let base = String(h ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
      .replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    if (!base) base = `kolom_${i + 1}`;
    if (/^\d/.test(base)) base = "k_" + base;
    if (RESERVED.has(base.toUpperCase())) base += "_";
    let name = base, n = 2;
    while (used.has(name)) name = `${base}_${n++}`;
    used.add(name);
    return name;
  });
}

const THRESHOLD = 0.95;

export const LIMITS = { rows: 500000, columns: 300, outputRows: 500000, crosstabColumns: 200, fuzzyValues: 5000, gapRows: 10000 };

/** Bangun tabel bertipe dari header + baris teks mentah. `types` (opsional) memaksa tipe per kolom. */
export function buildTable(name, headers, rawRows, meta = {}, types = null) {
  if (headers.length > LIMITS.columns) throw new Error(`Terlalu banyak kolom (${headers.length}); batas ${LIMITS.columns}.`);
  if (rawRows.length > LIMITS.rows) throw new Error(`Terlalu banyak baris (${rawRows.length.toLocaleString("id-ID")}); batas ${LIMITS.rows.toLocaleString("id-ID")}.`);
  const names = safeNames(headers);
  const columns = names.map((n, i) => ({ name: n, label: String(headers[i] ?? n), type: "text", invalid: 0, blank: 0 }));
  const rows = rawRows.map(r => r.slice());
  columns.forEach((col, c) => {
    const values = rawRows.map(r => String(r[c] ?? "").trim());
    const filled = values.filter(v => v !== "");
    col.blank = values.length - filled.length;
    if (!filled.length) { rows.forEach(r => { r[c] = null; }); return; }
    const order = detectDateOrder(filled), style = detectNumberStyle(filled);
    const dates = filled.filter(v => parseDate(v, order) !== null).length;
    const numbers = filled.filter(v => parseNumber(v, style) !== null).length;
    const forced = types && types[c];
    if (forced === "number" || forced === "date" || forced === "text") col.type = forced;
    else if (numbers / filled.length >= THRESHOLD) col.type = "number";
    else if (dates / filled.length >= THRESHOLD) col.type = "date";
    if (col.type === "date") col.dateOrder = order;
    if (col.type === "number" && style) col.numberStyle = style;
    const invalidSamples = [];
    rows.forEach((r, i) => {
      const v = values[i];
      if (v === "") { r[c] = null; return; }
      if (col.type === "text") { r[c] = v; return; }
      const parsed = col.type === "number" ? parseNumber(v, style) : parseDate(v, order);
      if (parsed === null) { col.invalid++; if (invalidSamples.length < 5) invalidSamples.push(`baris ${i + 1}: ${v}`); }
      r[c] = parsed;
    });
    if (invalidSamples.length) col.invalidSamples = invalidSamples;
  });
  const totals = columns.map((col, c) => (col.type === "number" ? sum(rows.map(r => r[c])) : null));
  return { name, columns, rows, raw: { headers, rows: rawRows }, meta: { source: "impor", rowCount: rows.length, totals, ...meta } };
}

/** Jumlah terkompensasi (Neumaier), dibulatkan 4 desimal agar total bisa direkonsiliasi. */
export function sum(values) {
  let s = 0, c = 0;
  for (const v of values) {
    if (typeof v !== "number") continue;
    const t = s + v;
    c += Math.abs(s) >= Math.abs(v) ? (s - t) + v : (v - t) + s;
    s = t;
  }
  return round4(s + c);
}

export const round4 = x => (typeof x === "number" && Number.isFinite(x) ? Math.round(x * 1e4) / 1e4 : null);

/** Kunci pengelompokan: kosong, angka, dan teks (trim + huruf besar) tidak pernah bertabrakan. */
export function keyOf(v) {
  if (v === null || v === undefined) return "\u0000";
  return typeof v === "number" ? "n" + v : "s" + String(v).trim().toUpperCase();
}

/** Tabel hasil perintah. columns: [{name, type, label?}] */
export function makeTable(name, columns, rows, meta = {}) {
  return { name, columns: columns.map(c => ({ label: c.name, invalid: 0, blank: 0, ...c })), rows, meta };
}

export function columnIndex(table, fieldName) {
  const key = String(fieldName).toLowerCase();
  const i = table.columns.findIndex(c => c.name.toLowerCase() === key);
  if (i < 0) throw new Error(`Field "${fieldName}" tidak ada di tabel ${table.name}. Tersedia: ${table.columns.map(c => c.name).join(", ")}`);
  return i;
}

export function inferType(values) {
  let type = null;
  for (const v of values) {
    if (v === null || v === undefined) continue;
    const t = typeof v === "number" ? "number" : typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? "date" : "text";
    if (type === null) type = t;
    else if (type !== t) return "text";
  }
  return type || "text";
}
