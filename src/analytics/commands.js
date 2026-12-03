// Perintah analitik audit (spec 003). Setiap fungsi: (tabel, opsi) -> tabel baru; sumber tidak diubah.
// Pengelompokan selalu lewat Map (bukan objek polos) sehingga nilai seperti "__proto__" aman.

import { LIMITS, columnIndex, inferType, keyOf, makeTable, round4, sum } from "./table.js";
import { daysBetween, leadingDigits } from "./expr.js";

const SEP = "\u0001";
const fmt = n => (typeof n === "number" ? n.toLocaleString("id-ID", { maximumFractionDigits: 2 }) : String(n));

function requireType(table, index, type, command) {
  const col = table.columns[index];
  if (col.type !== type) throw new Error(`${command}: field ${col.name} bertipe ${col.type}, dibutuhkan ${type === "number" ? "angka" : type === "date" ? "tanggal" : "teks"}.`);
}

const idx = (table, fields) => fields.map(f => columnIndex(table, f));
const cols = (table, indexes) => indexes.map(i => ({ ...table.columns[i] }));
const pct = (part, whole) => (whole ? round4((part / whole) * 100) : 0);

const withRowNo = table => [{ name: "no_baris", type: "number" }, ...cols(table, table.columns.map((_, i) => i))];

function checkOutput(rows, command) {
  if (rows.length > LIMITS.outputRows) throw new Error(`${command}: hasil ${rows.length.toLocaleString("id-ID")} baris melebihi batas ${LIMITS.outputRows.toLocaleString("id-ID")}.`);
  return rows;
}

/** PRNG ber-seed (mulberry32): hasil sama di semua browser untuk seed yang sama. */
export function rng(seed) {
  let a = (Number(seed) >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Urutan tetap lintas browser: kosong di akhir, angka < teks, teks dibanding per kode karakter (huruf besar).
export function compareValues(a, b) {
  if (a === null || a === undefined) return b === null || b === undefined ? 0 : 1;
  if (b === null || b === undefined) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "number") return -1;
  if (typeof b === "number") return 1;
  const x = String(a).toUpperCase(), y = String(b).toUpperCase();
  return x < y ? -1 : x > y ? 1 : 0;
}

export function verify(table, { to }) {
  const rows = table.columns.map(c => [c.name, c.label, c.type, table.rows.length - c.blank - c.invalid, c.blank, c.invalid, (c.invalidSamples || []).join("; ") || null]);
  return makeTable(to, [
    { name: "field", type: "text" }, { name: "judul_asli", type: "text" }, { name: "tipe", type: "text" },
    { name: "valid", type: "number" }, { name: "kosong", type: "number" }, { name: "tidak_valid", type: "number" }, { name: "contoh_tidak_valid", type: "text" },
  ], rows, { note: rows.some(r => r[5] > 0) ? "Ada nilai yang tidak sesuai tipe kolom; nilai itu dianggap kosong pada perhitungan." : "Semua nilai sesuai tipe kolomnya." });
}

export function statistics(table, { fields, to }) {
  const targets = fields && fields.length ? idx(table, fields) : table.columns.map((c, i) => (c.type === "number" ? i : -1)).filter(i => i >= 0);
  if (!targets.length) throw new Error("STATISTICS: tidak ada field angka.");
  const rows = targets.map(i => {
    requireType(table, i, "number", "STATISTICS");
    const v = table.rows.map(r => r[i]).filter(x => typeof x === "number");
    const total = sum(v), n = v.length, mean = n ? total / n : null;
    const variance = n > 1 ? v.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1) : null;
    return [table.columns[i].name, n, table.rows.length - n, total, round4(mean), n ? Math.min(...minmax(v)) : null, n ? Math.max(...minmax(v)) : null,
      variance === null ? null : round4(Math.sqrt(variance)), v.filter(x => x > 0).length, v.filter(x => x < 0).length, v.filter(x => x === 0).length,
      sum(v.map(Math.abs))];
  });
  return makeTable(to, ["field:text", "jumlah_data", "kosong", "total", "rata_rata", "minimum", "maksimum", "simpangan_baku", "positif", "negatif", "nol", "total_absolut"].map(colSpec), rows,
    { note: "Simpangan baku sampel (n-1)." });
}

// Math.min(...array) gagal untuk array sangat besar; ringkas dulu jadi [min, max].
function minmax(values) {
  let lo = Infinity, hi = -Infinity;
  for (const x of values) { if (x < lo) lo = x; if (x > hi) hi = x; }
  return [lo, hi];
}

function colSpec(spec) {
  const [name, type = "number"] = spec.split(":");
  return { name, type };
}

export function extract(table, { fields, predicate, to }) {
  const keep = fields && fields.length ? idx(table, fields) : table.columns.map((_, i) => i);
  const rows = [];
  for (const row of table.rows) if (!predicate || predicate(row)) rows.push(keep.map(i => row[i]));
  return makeTable(to, cols(table, keep), rows, { note: `${fmt(rows.length)} dari ${fmt(table.rows.length)} baris memenuhi syarat.` });
}

export function sort(table, { keys, to }) {
  const spec = keys.map(k => ({ i: columnIndex(table, k.field), dir: k.desc ? -1 : 1 }));
  const order = table.rows.map((row, n) => ({ row, n }));
  order.sort((a, b) => {
    for (const { i, dir } of spec) {
      const av = a.row[i], bv = b.row[i];
      const aNull = av === null || av === undefined, bNull = bv === null || bv === undefined;
      if (aNull || bNull) { if (aNull !== bNull) return aNull ? 1 : -1; continue; }   // kosong selalu di akhir
      const c = compareValues(av, bv);
      if (c) return c * dir;
    }
    return a.n - b.n;
  });
  return makeTable(to, cols(table, table.columns.map((_, i) => i)), order.map(o => o.row.slice()), {});
}

function group(table, keyIdx) {
  const groups = new Map();
  for (const row of table.rows) {
    const key = keyIdx.map(i => keyOf(row[i])).join(SEP);
    let g = groups.get(key);
    if (!g) { g = { first: row, rows: [] }; groups.set(key, g); }
    g.rows.push(row);
  }
  return groups;
}

export function summarize(table, { keys, subtotals = [], to }) {
  const keyIdx = idx(table, keys), subIdx = idx(table, subtotals);
  subIdx.forEach(i => requireType(table, i, "number", "SUMMARIZE"));
  const rows = [];
  for (const g of group(table, keyIdx).values()) {
    rows.push([...keyIdx.map(i => g.first[i]), g.rows.length, pct(g.rows.length, table.rows.length), ...subIdx.map(i => sum(g.rows.map(r => r[i])))]);
  }
  rows.sort((a, b) => { for (let k = 0; k < keyIdx.length; k++) { const c = compareValues(a[k], b[k]); if (c) return c; } return 0; });
  const columns = [...cols(table, keyIdx), { name: "jumlah_baris", type: "number" }, { name: "persen_baris", type: "number" },
    ...subIdx.map(i => ({ name: `total_${table.columns[i].name}`, type: "number" }))];
  return makeTable(to, columns, rows, { controlTotals: subIdx.map(i => ({ field: table.columns[i].name, source: sum(table.rows.map(r => r[i])), result: sum(rows.map(r => r[keyIdx.length + 2 + subIdx.indexOf(i)])) })) });
}

export function crosstab(table, { row, column, subtotal, to }) {
  const r = columnIndex(table, row), c = columnIndex(table, column), s = subtotal ? columnIndex(table, subtotal) : -1;
  if (s >= 0) requireType(table, s, "number", "CROSSTAB");
  const colValues = new Map(), cells = new Map();
  for (const rw of table.rows) {
    const ck = keyOf(rw[c]);
    if (!colValues.has(ck)) {
      if (colValues.size >= LIMITS.crosstabColumns) throw new Error(`CROSSTAB: field ${column} punya lebih dari ${LIMITS.crosstabColumns} nilai berbeda.`);
      colValues.set(ck, rw[c]);
    }
    const rk = keyOf(rw[r]);
    let line = cells.get(rk);
    if (!line) { line = { label: rw[r], values: new Map() }; cells.set(rk, line); }
    line.values.set(ck, (line.values.get(ck) || 0) + (s >= 0 ? (typeof rw[s] === "number" ? rw[s] : 0) : 1));
  }
  const ordered = [...colValues.entries()].sort((a, b) => compareValues(a[1], b[1]));
  const rows = [...cells.values()].sort((a, b) => compareValues(a.label, b.label)).map(line => {
    const vals = ordered.map(([k]) => round4(line.values.get(k) || 0));
    return [line.label, ...vals, sum(vals)];
  });
  const used = new Set([table.columns[r].name, "total"]);
  const columns = [{ ...table.columns[r] }, ...ordered.map(([, v], n) => {
    let name = String(v === null ? "kosong" : v).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || `nilai_${n + 1}`;
    if (/^\d/.test(name)) name = "n_" + name;
    while (used.has(name)) name += "_";
    used.add(name);
    return { name, label: String(v === null ? "(kosong)" : v), type: "number" };
  }), { name: "total", type: "number" }];
  return makeTable(to, columns, rows, { note: s >= 0 ? `Isi sel: total ${subtotal}.` : "Isi sel: jumlah baris." });
}

/** Strata [batas_i, batas_i+1), strata terakhir tertutup. Nilai di luar batas dan kosong dilaporkan tersendiri. */
export function stratify(table, { field, subtotal, intervals, bounds, to }) {
  const f = columnIndex(table, field), s = columnIndex(table, subtotal || field);
  requireType(table, f, "number", "STRATIFY"); requireType(table, s, "number", "STRATIFY");
  const values = table.rows.map(r => r[f]).filter(v => typeof v === "number");
  if (!values.length) throw new Error("STRATIFY: tidak ada nilai angka.");
  let edges = bounds;
  if (!edges) {
    const k = intervals || 10;
    if (!Number.isInteger(k) || k < 1 || k > 1000) throw new Error("STRATIFY: INTERVALS harus 1 sampai 1000.");
    const [lo, hi] = minmax(values);
    edges = Array.from({ length: k + 1 }, (_, i) => round4(lo + ((hi - lo) * i) / k));
    edges[k] = hi;
  }
  if (edges.length < 2 || edges.some((e, i) => i && e <= edges[i - 1])) throw new Error("STRATIFY: BOUNDS harus menaik, minimal 2 nilai.");
  const n = edges.length - 1;
  const buckets = Array.from({ length: n + 3 }, () => ({ count: 0, vals: [] }));   // n strata + bawah + atas + kosong
  for (const row of table.rows) {
    const v = row[f];
    let b;
    if (typeof v !== "number") b = n + 2;
    else if (v < edges[0]) b = n;
    else if (v > edges[n]) b = n + 1;
    else { b = n - 1; for (let i = 0; i < n; i++) if (v < edges[i + 1]) { b = i; break; } }
    buckets[b].count++; buckets[b].vals.push(row[s]);
  }
  const totalValue = sum(table.rows.map(r => r[s]));
  const line = (label, lo, hi, b) => [label, lo, hi, b.count, pct(b.count, table.rows.length), sum(b.vals), pct(sum(b.vals), totalValue)];
  const rows = [];
  if (buckets[n].count) rows.push(line(`< ${fmt(edges[0])}`, null, edges[0], buckets[n]));
  for (let i = 0; i < n; i++) rows.push(line(`${fmt(edges[i])} s.d. ${i === n - 1 ? "" : "< "}${fmt(edges[i + 1])}`, edges[i], edges[i + 1], buckets[i]));
  if (buckets[n + 1].count) rows.push(line(`> ${fmt(edges[n])}`, edges[n], null, buckets[n + 1]));
  if (buckets[n + 2].count) rows.push(line("(kosong)", null, null, buckets[n + 2]));
  return makeTable(to, ["strata:text", "dari", "sampai", "jumlah_baris", "persen_baris", "total_nilai", "persen_nilai"].map(colSpec), rows,
    { chart: { label: "strata", series: [{ field: "jumlah_baris", name: "Jumlah baris" }] },
      controlTotals: [{ field: table.columns[s].name, source: totalValue, result: sum(rows.map(r => r[5])) }, { field: "jumlah_baris", source: table.rows.length, result: sum(rows.map(r => r[3])) }] });
}

/** Umur = cutoff - tanggal (hari). Kelompok [b_i, b_i+1); terakhir ">= b_n". Tanggal setelah cutoff dan kosong tersendiri. */
export function age(table, { field, cutoff, bounds, subtotal, to }) {
  const f = columnIndex(table, field), s = subtotal ? columnIndex(table, subtotal) : -1;
  requireType(table, f, "date", "AGE");
  if (s >= 0) requireType(table, s, "number", "AGE");
  const edges = bounds && bounds.length ? bounds : [0, 30, 60, 90, 120];
  if (edges.some((e, i) => i && e <= edges[i - 1])) throw new Error("AGE: BOUNDS harus menaik.");
  const n = edges.length;
  const buckets = Array.from({ length: n + 2 }, () => ({ count: 0, vals: [] }));   // n kelompok + sebelum batas pertama + kosong
  for (const row of table.rows) {
    const days = daysBetween(row[f], cutoff);
    let b;
    if (days === null) b = n + 1;
    else if (days < edges[0]) b = n;
    else { b = n - 1; for (let i = 0; i < n - 1; i++) if (days < edges[i + 1]) { b = i; break; } }
    buckets[b].count++; if (s >= 0) buckets[b].vals.push(row[s]);
  }
  const totalValue = s >= 0 ? sum(table.rows.map(r => r[s])) : 0;
  const line = (label, b) => [label, b.count, pct(b.count, table.rows.length), ...(s >= 0 ? [sum(b.vals), pct(sum(b.vals), totalValue)] : [])];
  const rows = [];
  if (buckets[n].count) rows.push(line(`< ${edges[0]} hari (setelah cutoff)`, buckets[n]));
  for (let i = 0; i < n; i++) rows.push(line(i === n - 1 ? `>= ${edges[i]} hari` : `${edges[i]} - ${edges[i + 1] - 1} hari`, buckets[i]));
  if (buckets[n + 1].count) rows.push(line("(tanggal kosong)", buckets[n + 1]));
  const columns = ["kelompok_umur:text", "jumlah_baris", "persen_baris", ...(s >= 0 ? ["total_nilai", "persen_nilai"] : [])].map(colSpec);
  return makeTable(to, columns, rows, { note: `Cutoff ${cutoff}.`, chart: { label: "kelompok_umur", series: [{ field: s >= 0 ? "total_nilai" : "jumlah_baris", name: s >= 0 ? "Total nilai" : "Jumlah baris" }] }, controlTotals: [{ field: "jumlah_baris", source: table.rows.length, result: sum(rows.map(r => r[1])) },
    ...(s >= 0 ? [{ field: table.columns[s].name, source: totalValue, result: sum(rows.map(r => r[3])) }] : [])] });
}

/**
 * Semua anggota kelompok yang kuncinya muncul > 1 kali. Teks dibanding tanpa beda huruf besar/spasi tepi; kunci kosong semua dilewati.
 * Dengan `different`: hanya kelompok yang punya > 1 nilai berbeda pada field itu (kosong diabaikan), mis. vendor + jumlah sama
 * tetapi nomor faktur berbeda.
 */
export function duplicates(table, { keys, different, to }) {
  const keyIdx = idx(table, keys), d = different ? columnIndex(table, different) : -1;
  if (d >= 0 && keyIdx.includes(d)) throw new Error("DUPLICATES: field DIFFERENT tidak boleh termasuk field kunci.");
  const rows = [];
  let groups = 0;
  for (const g of group(table, keyIdx).values()) {
    if (g.rows.length < 2 || keyIdx.every(i => g.first[i] === null)) continue;
    let distinct = 0;
    if (d >= 0) {
      distinct = new Set(g.rows.filter(r => r[d] !== null).map(r => keyOf(r[d]))).size;
      if (distinct < 2) continue;
    }
    groups++;
    for (const r of g.rows) rows.push(d >= 0 ? [...r, g.rows.length, distinct] : [...r, g.rows.length]);
  }
  rows.sort((a, b) => { for (const i of keyIdx) { const c = compareValues(a[i], b[i]); if (c) return c; } return 0; });
  const extra = [{ name: "jumlah_duplikat", type: "number" }, ...(d >= 0 ? [{ name: "nilai_berbeda", type: "number" }] : [])];
  return makeTable(to, [...cols(table, table.columns.map((_, i) => i)), ...extra], checkOutput(rows, "DUPLICATES"),
    { note: d >= 0 ? `${fmt(groups)} kelompok berkunci sama dengan ${table.columns[d].name} berbeda, ${fmt(rows.length)} baris.` : `${fmt(groups)} kelompok duplikat, ${fmt(rows.length)} baris.` });
}

/** n baris dengan nilai terbesar (atau terkecil dengan `lowest`). Kosong dikeluarkan; seri diputus urutan asal. */
export function top(table, { field, count, lowest = false, to }) {
  const f = columnIndex(table, field);
  if (!Number.isInteger(count) || count < 1 || count > 100000) throw new Error("TOP: jumlah baris harus bilangan bulat 1 sampai 100.000.");
  const order = [];
  table.rows.forEach((row, n) => { if (row[f] !== null && row[f] !== undefined) order.push({ row, n }); });
  const dir = lowest ? 1 : -1;
  order.sort((a, b) => compareValues(a.row[f], b.row[f]) * dir || a.n - b.n);
  const picked = order.slice(0, count);
  return makeTable(to, withRowNo(table), picked.map(o => [o.n + 1, ...o.row]),
    { note: `${fmt(picked.length)} baris dengan ${table.columns[f].name} ${lowest ? "terkecil" : "terbesar"} dari ${fmt(order.length)} baris berisi.` });
}

function levenshtein(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i), cur = new Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    let best = cur[0];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1));
      if (cur[j] < best) best = cur[j];
    }
    if (best > max) return max + 1;
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}

const normalizeText = v => String(v).toUpperCase().replace(/[^A-Z0-9]+/g, " ").replace(/\b(PT|CV|TBK|UD|PD)\b/g, " ").replace(/\s+/g, " ").trim();

/** Pasangan nilai teks yang mirip (1 - jarak Levenshtein / panjang terpanjang >= ambang) tetapi tidak sama persis. */
export function fuzzydup(table, { field, threshold = 0.85, to }) {
  const f = columnIndex(table, field);
  if (!(threshold > 0 && threshold <= 1)) throw new Error("FUZZYDUP: THRESHOLD antara 0 dan 1.");
  const values = new Map();
  for (const row of table.rows) {
    if (row[f] === null) continue;
    const raw = String(row[f]).trim(), norm = normalizeText(raw);
    if (!norm) continue;
    const e = values.get(raw) || { raw, norm, count: 0 };
    e.count++; values.set(raw, e);
  }
  if (values.size > LIMITS.fuzzyValues) throw new Error(`FUZZYDUP: ${fmt(values.size)} nilai unik melebihi batas ${fmt(LIMITS.fuzzyValues)}. Saring dulu dengan EXTRACT.`);
  const list = [...values.values()].sort((a, b) => a.norm.length - b.norm.length);
  const rows = [];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j], longest = b.norm.length;
      const allowed = Math.floor((1 - threshold) * longest + 1e-9);
      if (b.norm.length - a.norm.length > allowed) break;
      const d = a.norm === b.norm ? 0 : levenshtein(a.norm, b.norm, allowed);
      if (d <= allowed) rows.push([a.raw, b.raw, round4(1 - d / longest), a.count, b.count]);
    }
  }
  rows.sort((x, y) => y[2] - x[2] || compareValues(x[0], y[0]));
  return makeTable(to, ["nilai_a:text", "nilai_b:text", "kemiripan", "jumlah_a", "jumlah_b"].map(colSpec), checkOutput(rows, "FUZZYDUP"),
    { note: `Ambang ${threshold}. Dibandingkan setelah huruf besar, tanda baca, dan bentuk badan usaha (PT/CV/Tbk) dibuang.` });
}

function trailingNumber(v) {
  if (typeof v === "number") return Number.isInteger(v) ? { prefix: "", n: v } : null;
  const m = String(v ?? "").trim().match(/^(.*?)(\d{1,15})$/);
  return m ? { prefix: m[1].toUpperCase(), n: Number(m[2]) } : null;
}

/** Nomor urut hilang, per awalan (mis. INV-0001). Angka: harus bulat. */
export function gaps(table, { field, to }) {
  const f = columnIndex(table, field);
  const series = new Map();
  let skipped = 0;
  for (const row of table.rows) {
    const t = trailingNumber(row[f]);
    if (!t) { if (row[f] !== null) skipped++; continue; }
    if (!series.has(t.prefix)) series.set(t.prefix, new Set());
    series.get(t.prefix).add(t.n);
  }
  const rows = [];
  for (const [prefix, set] of [...series.entries()].sort((a, b) => compareValues(a[0], b[0]))) {
    const nums = [...set].sort((a, b) => a - b);
    for (let i = 1; i < nums.length; i++) {
      if (nums[i] - nums[i - 1] > 1) {
        rows.push([prefix || null, nums[i - 1] + 1, nums[i] - 1, nums[i] - nums[i - 1] - 1]);
        if (rows.length > LIMITS.gapRows) throw new Error(`GAPS: lebih dari ${fmt(LIMITS.gapRows)} celah; field ini tampaknya bukan nomor urut.`);
      }
    }
  }
  return makeTable(to, ["awalan:text", "hilang_dari", "hilang_sampai", "jumlah_hilang"].map(colSpec), rows,
    { note: `${fmt(rows.length)} celah, ${fmt(sum(rows.map(r => r[3])))} nomor hilang.${skipped ? ` ${fmt(skipped)} nilai tanpa angka di akhir dilewati.` : ""}` });
}

/** Baris yang nilainya lebih kecil dari baris sebelumnya (urutan tabel). */
export function sequence(table, { field, to }) {
  const f = columnIndex(table, field);
  const rows = [];
  let prev = null;
  table.rows.forEach((row, i) => {
    const v = row[f];
    if (v === null) return;
    if (prev !== null && compareValues(v, prev) < 0) rows.push([i + 1, ...row, prev]);
    prev = v;
  });
  return makeTable(to, [{ name: "no_baris", type: "number" }, ...cols(table, table.columns.map((_, i) => i)), { name: "nilai_sebelumnya", type: table.columns[f].type }], rows,
    { note: `${fmt(rows.length)} baris melanggar urutan naik.` });
}

const BENFORD_LIMITS = { 1: [0.006, 0.012, 0.015], 2: [0.0012, 0.0018, 0.0022] };

/**
 * Uji Benford atas digit terdepan nilai absolut. Nol dan kosong dikeluarkan; untuk dua digit,
 * bilangan bulat satu digit juga dikeluarkan. z-stat dan ambang MAD mengikuti Nigrini (2012).
 */
export function benford(table, { field, leading = 1, to }) {
  const f = columnIndex(table, field);
  requireType(table, f, "number", "BENFORD");
  if (leading !== 1 && leading !== 2) throw new Error("BENFORD: LEADING harus 1 atau 2.");
  const lo = leading === 1 ? 1 : 10, hi = leading === 1 ? 9 : 99;
  const counts = new Array(hi + 1).fill(0);
  let n = 0, excluded = 0;
  for (const row of table.rows) {
    const d = leadingDigits(row[f], leading);
    if (d === null) { excluded++; continue; }
    counts[d]++; n++;
  }
  if (!n) throw new Error("BENFORD: tidak ada nilai yang bisa diuji.");
  const rows = [];
  let mad = 0, chi = 0;
  for (let d = lo; d <= hi; d++) {
    const pe = Math.log10(1 + 1 / d), pa = counts[d] / n, diff = Math.abs(pa - pe);
    const corr = 1 / (2 * n);
    const z = (diff > corr ? diff - corr : diff) / Math.sqrt((pe * (1 - pe)) / n);
    mad += diff; chi += ((counts[d] - pe * n) ** 2) / (pe * n);
    rows.push([d, counts[d], round4(pe * n), round4(pa * 100), round4(pe * 100), round4((pa - pe) * 100), round4(z), z > 1.96 ? "Ya" : null]);
  }
  mad /= hi - lo + 1;
  const [close, ok, marginal] = BENFORD_LIMITS[leading];
  const verdict = mad <= close ? "sangat sesuai" : mad <= ok ? "sesuai" : mad <= marginal ? "sesuai marginal" : "TIDAK sesuai";
  return makeTable(to, ["digit", "aktual", "harapan", "persen_aktual", "persen_harapan", "selisih_persen", "z_stat", "signifikan:text"].map(colSpec), rows, {
    note: `n = ${fmt(n)} (${fmt(excluded)} dikeluarkan: nol/kosong${leading === 2 ? "/satu digit" : ""}). MAD = ${mad.toFixed(5)}: ${verdict} dengan hukum Benford. Chi-kuadrat = ${chi.toFixed(2)} (db ${hi - lo}).${n < 300 ? " PERHATIAN: n < 300, hasil kurang andal." : ""}`,
    stats: { n, excluded, mad: Math.round(mad * 1e5) / 1e5, chiSquare: round4(chi), verdict },
    chart: { label: "digit", series: [{ field: "persen_aktual", name: "Aktual %" }, { field: "persen_harapan", name: "Benford %" }] },
  });
}

function quantile(sorted, q) {
  const pos = (sorted.length - 1) * q, base = Math.floor(pos), rest = pos - base;
  return sorted[base + 1] !== undefined ? sorted[base] + rest * (sorted[base + 1] - sorted[base]) : sorted[base];
}

/** ZSCORE: |x - rata2| / simpangan baku sampel > LIMIT (default 3). IQR: di luar Q1 - k*IQR .. Q3 + k*IQR (k default 1,5; kuantil interpolasi linear). */
export function outliers(table, { field, method = "ZSCORE", limit, to }) {
  const f = columnIndex(table, field);
  requireType(table, f, "number", "OUTLIERS");
  const values = table.rows.map(r => r[f]).filter(v => typeof v === "number");
  if (values.length < 3) throw new Error("OUTLIERS: butuh minimal 3 nilai.");
  let score, note;
  if (method === "IQR") {
    const sorted = values.slice().sort((a, b) => a - b), k = limit ?? 1.5;
    const q1 = quantile(sorted, 0.25), q3 = quantile(sorted, 0.75), iqr = q3 - q1;
    const lo = q1 - k * iqr, hi = q3 + k * iqr;
    score = v => (v < lo ? round4((v - lo) / (iqr || 1)) : v > hi ? round4((v - hi) / (iqr || 1)) : null);
    note = `IQR: Q1 ${fmt(q1)}, Q3 ${fmt(q3)}, batas ${fmt(lo)} s.d. ${fmt(hi)}.`;
  } else if (method === "ZSCORE") {
    const mean = sum(values) / values.length, k = limit ?? 3;
    const sd = Math.sqrt(values.reduce((s, x) => s + (x - mean) ** 2, 0) / (values.length - 1));
    if (!sd) throw new Error("OUTLIERS: semua nilai sama.");
    score = v => { const z = (v - mean) / sd; return Math.abs(z) > k ? round4(z) : null; };
    note = `Z-score: rata-rata ${fmt(mean)}, simpangan baku ${fmt(sd)}, batas ${k}.`;
  } else throw new Error("OUTLIERS: METHOD harus ZSCORE atau IQR.");
  const rows = [];
  for (const row of table.rows) {
    if (typeof row[f] !== "number") continue;
    const sc = score(row[f]);
    if (sc !== null) rows.push([...row, sc]);
  }
  rows.sort((a, b) => Math.abs(b[b.length - 1]) - Math.abs(a[a.length - 1]));
  return makeTable(to, [...cols(table, table.columns.map((_, i) => i)), { name: "skor", type: "number" }], rows, { note: `${note} ${fmt(rows.length)} pencilan.` });
}

export function sampleRandom(table, { size, seed = 1, to }) {
  const n = table.rows.length;
  if (!Number.isInteger(size) || size < 1) throw new Error("SAMPLE RANDOM: SIZE harus bilangan bulat positif.");
  if (size > n) throw new Error(`SAMPLE RANDOM: SIZE ${size} melebihi populasi ${n}.`);
  const next = rng(seed), order = Array.from({ length: n }, (_, i) => i);
  for (let i = 0; i < size; i++) { const j = i + Math.floor(next() * (n - i)); [order[i], order[j]] = [order[j], order[i]]; }
  const picked = order.slice(0, size).sort((a, b) => a - b);
  return makeTable(to, withRowNo(table), picked.map(i => [i + 1, ...table.rows[i]]),
    { note: `Acak tanpa pengembalian, ${size} dari ${fmt(n)} baris, seed ${seed}. Urutan baris sumber menentukan hasil.` });
}

export function sampleInterval(table, { interval, start = 1, to }) {
  if (!Number.isInteger(interval) || interval < 1) throw new Error("SAMPLE INTERVAL: interval harus bilangan bulat positif.");
  if (!Number.isInteger(start) || start < 1 || start > interval) throw new Error("SAMPLE INTERVAL: START antara 1 dan interval.");
  const rows = [];
  for (let i = start - 1; i < table.rows.length; i += interval) rows.push([i + 1, ...table.rows[i]]);
  return makeTable(to, withRowNo(table), rows, { note: `Sistematis: setiap ${interval} baris mulai baris ${start}; ${fmt(rows.length)} sampel.` });
}

/**
 * Monetary unit sampling, interval tetap. Populasi = baris bernilai positif (nol, negatif, kosong
 * dikeluarkan dan dilaporkan). Interval = total populasi / SIZE; titik pertama acak di (0, interval].
 * Baris terpilih bila rentang kumulatifnya memuat titik sampel; nilai >= interval pasti terpilih
 * (bisa kena lebih dari satu titik, tetap satu baris), sehingga jumlah baris bisa < SIZE.
 * Ukuran sampel: SIZE MUS; evaluasi hasil: EVALUATE MUS (sampling.js).
 */
export function sampleMUS(table, { field, size, seed = 1, to }) {
  const f = columnIndex(table, field);
  requireType(table, f, "number", "SAMPLE MUS");
  if (!Number.isInteger(size) || size < 1) throw new Error("SAMPLE MUS: SIZE harus bilangan bulat positif.");
  const positive = [];
  let excluded = 0;
  table.rows.forEach((row, i) => { if (typeof row[f] === "number" && row[f] > 0) positive.push(i); else excluded++; });
  const total = sum(positive.map(i => table.rows[i][f]));
  if (!positive.length) throw new Error("SAMPLE MUS: tidak ada nilai positif.");
  const interval = total / size;
  const first = (1 - rng(seed)()) * interval;
  const rows = [];
  let cum = 0, point = first, certainty = 0;
  for (const i of positive) {
    const v = table.rows[i][f], from = cum;
    cum += v;
    let hits = 0;
    while (point <= cum + 1e-9 && hits < size + 1) { hits++; point += interval; }
    if (hits) { rows.push([i + 1, ...table.rows[i], round4(from), round4(cum), hits]); if (v >= interval) certainty++; }
  }
  return makeTable(to, [...withRowNo(table), { name: "kumulatif_dari", type: "number" }, { name: "kumulatif_sampai", type: "number" }, { name: "jumlah_titik", type: "number" }], rows, {
    note: `MUS: populasi ${fmt(total)} (${fmt(positive.length)} baris positif; ${fmt(excluded)} baris nol/negatif/kosong dikeluarkan). Interval ${fmt(round4(interval))}, titik awal ${fmt(round4(first))}, seed ${seed}. ${fmt(rows.length)} baris terpilih dari ${size} titik; ${fmt(certainty)} baris >= interval (pasti terpilih).`,
    stats: { population: total, interval: round4(interval), start: round4(first), excluded, certainty },
    vars: { interval_sampel: Math.floor(interval * 1e4) / 1e4 },
  });
}

const joinKey = v => (v === null || v === undefined ? null : typeof v === "number" ? String(v) : String(v).trim().toUpperCase());

/**
 * JOIN banyak-ke-banyak atas kunci (boleh majemuk). Angka dan teks dibanding sebagai teks ("1" = 1, tetapi "001" <> 1).
 * MATCHED: pasangan cocok. UNMATCHED: baris primer tanpa pasangan. ALL: semua baris primer (+ sekunder bila cocok).
 * UNMATCHED2: baris sekunder tanpa pasangan. Baris berkunci kosong tidak pernah cocok.
 */
export function join(primary, secondary, { keys, keys2, type = "MATCHED", to }) {
  if (!keys.length || keys.length !== keys2.length) throw new Error("JOIN: jumlah field KEY di kedua tabel harus sama.");
  const k1 = idx(primary, keys), k2 = idx(secondary, keys2);
  const composite = (row, ks) => { const parts = ks.map(i => joinKey(row[i])); return parts.some(p => p === null) ? null : parts.join(SEP); };
  const index = new Map();
  let dupSecondary = 0;
  secondary.rows.forEach((row, i) => {
    const k = composite(row, k2);
    if (k === null) return;
    if (index.has(k)) { index.get(k).push(i); dupSecondary++; } else index.set(k, [i]);
  });
  const used = new Set(primary.columns.map(c => c.name));
  const secCols = secondary.columns.map(c => { let name = c.name; while (used.has(name)) name += "_2"; used.add(name); return { ...c, name }; });
  const pCols = cols(primary, primary.columns.map((_, i) => i));
  const blanks = new Array(secondary.columns.length).fill(null);
  const matchedSecondary = new Set();
  let matchedPrimary = 0;
  const rows = [];
  for (const row of primary.rows) {
    const k = composite(row, k1), hits = k === null ? undefined : index.get(k);
    if (hits) {
      matchedPrimary++;
      hits.forEach(i => matchedSecondary.add(i));
      if (type === "MATCHED" || type === "ALL") for (const i of hits) { rows.push([...row, ...secondary.rows[i]]); if (rows.length > LIMITS.outputRows) checkOutput(rows, "JOIN"); }
    } else if (type === "UNMATCHED") rows.push(row.slice());
    else if (type === "ALL") rows.push([...row, ...blanks]);
  }
  const unmatchedPrimary = primary.rows.length - matchedPrimary;
  const note = `Primer ${primary.name}: ${fmt(primary.rows.length)} baris = ${fmt(matchedPrimary)} cocok + ${fmt(unmatchedPrimary)} tidak cocok. Sekunder ${secondary.name}: ${fmt(matchedSecondary.size)} dari ${fmt(secondary.rows.length)} baris terpakai.${dupSecondary ? ` PERHATIAN: ${fmt(dupSecondary)} kunci ganda di tabel sekunder, baris primer bisa berlipat.` : ""}`;
  const stats = { primary: primary.rows.length, matchedPrimary, unmatchedPrimary, secondaryUsed: matchedSecondary.size, duplicateSecondaryKeys: dupSecondary };
  if (type === "UNMATCHED2") {
    return makeTable(to, cols(secondary, secondary.columns.map((_, i) => i)), secondary.rows.filter((_, i) => !matchedSecondary.has(i)).map(r => r.slice()), { note, stats });
  }
  if (type === "UNMATCHED") return makeTable(to, pCols, rows, { note, stats });
  if (type !== "MATCHED" && type !== "ALL") throw new Error("JOIN: TYPE harus MATCHED, UNMATCHED, ALL, atau UNMATCHED2.");
  return makeTable(to, [...pCols, ...secCols], rows, { note, stats });
}

/** Gabung baris dua tabel menurut nama field. Field yang tidak ada di salah satu tabel diisi kosong; tipe berbeda menjadi teks. */
export function append(a, b, { to }) {
  const columns = cols(a, a.columns.map((_, i) => i));
  const map = b.columns.map(c => {
    const i = columns.findIndex(x => x.name.toLowerCase() === c.name.toLowerCase());
    if (i >= 0) { if (columns[i].type !== c.type) columns[i].type = "text"; return i; }
    columns.push({ ...c });
    return columns.length - 1;
  });
  const width = columns.length;
  const rows = a.rows.map(r => { const out = r.slice(); while (out.length < width) out.push(null); return out; });
  for (const r of b.rows) { const out = new Array(width).fill(null); r.forEach((v, i) => { out[map[i]] = v; }); rows.push(out); }
  columns.forEach((c, i) => { if (c.type === "text") rows.forEach(r => { if (r[i] !== null && typeof r[i] !== "string") r[i] = String(r[i]); }); });
  return makeTable(to, columns, checkOutput(rows, "APPEND"), { note: `${fmt(a.rows.length)} + ${fmt(b.rows.length)} = ${fmt(rows.length)} baris.` });
}

/** Tambah field hasil hitung; menghasilkan versi baru tabel dengan nama yang sama. */
export function defineField(table, { name, fn }) {
  if (table.columns.some(c => c.name.toLowerCase() === name.toLowerCase())) throw new Error(`DEFINE FIELD: field ${name} sudah ada.`);
  const values = table.rows.map(row => { const v = fn(row); return v === undefined || (typeof v === "number" && !Number.isFinite(v)) ? null : typeof v === "boolean" ? (v ? "Ya" : "Tidak") : v; });
  const rows = table.rows.map((r, i) => [...r, values[i]]);
  return { ...table, columns: [...table.columns, { name, label: name, type: inferType(values), invalid: 0, blank: values.filter(v => v === null).length, computed: true }], rows };
}
