// Bahasa ekspresi Data Analytics (spec 003): tokenizer + recursive descent + evaluator AST.
// Tidak memakai eval/Function. Field dan fungsi tak dikenal = error saat kompilasi.

import { columnIndex } from "./table.js";

const MAX_DEPTH = 64, MAX_TOKENS = 2000;
const OPS2 = new Set(["<>", "<=", ">=", "!="]);
const OPS1 = new Set(["+", "-", "*", "/", "=", "<", ">", "(", ")", ","]);

/** Teks -> token[]. Tiap token: {t: num|str|date|id|qid|op, v, pos}. `qid` = [nama dalam kurung siku]. */
export function tokenize(src) {
  const out = [];
  let i = 0;
  const s = String(src);
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (/\d/.test(ch) || (ch === "." && /\d/.test(s[i + 1] || ""))) {
      const m = s.slice(i).match(/^\d*\.?\d+(?:[eE][+-]?\d+)?|^\d+\.?/);
      out.push({ t: "num", v: Number(m[0]), pos: i }); i += m[0].length; continue;
    }
    if (ch === '"' || ch === "'") {
      const end = s.indexOf(ch, i + 1);
      if (end < 0) throw new Error(`Teks tidak ditutup dengan ${ch} (posisi ${i + 1})`);
      out.push({ t: "str", v: s.slice(i + 1, end), pos: i }); i = end + 1; continue;
    }
    if (ch === "`") {
      const end = s.indexOf("`", i + 1);
      const body = end < 0 ? "" : s.slice(i + 1, end).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(body)) throw new Error("Tanggal ditulis `YYYY-MM-DD` (posisi " + (i + 1) + ")");
      out.push({ t: "date", v: body, pos: i }); i = end + 1; continue;
    }
    if (ch === "[") {
      const end = s.indexOf("]", i + 1);
      if (end < 0) throw new Error(`Kurung siku tidak ditutup (posisi ${i + 1})`);
      out.push({ t: "qid", v: s.slice(i + 1, end).trim(), pos: i }); i = end + 1; continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const m = s.slice(i).match(/^[A-Za-z_][A-Za-z0-9_]*/);
      out.push({ t: "id", v: m[0], pos: i }); i += m[0].length; continue;
    }
    const two = s.slice(i, i + 2);
    if (OPS2.has(two)) { out.push({ t: "op", v: two === "!=" ? "<>" : two, pos: i }); i += 2; continue; }
    if (OPS1.has(ch)) { out.push({ t: "op", v: ch, pos: i }); i++; continue; }
    throw new Error(`Karakter tidak dikenal "${ch}" (posisi ${i + 1})`);
  }
  return out;
}

const isKw = (tok, kw) => tok && tok.t === "id" && tok.v.toUpperCase() === kw;
const isOp = (tok, op) => tok && tok.t === "op" && tok.v === op;

/** token[] -> AST. Melempar error bila ada sisa token. */
export function parseTokens(tokens) {
  let p = 0;
  const peek = () => tokens[p];
  const next = () => tokens[p++];
  const fail = (msg) => { throw new Error(msg); };

  function primary() {
    const tok = next();
    if (!tok) fail("Ekspresi terpotong");
    if (tok.t === "num") return { k: "lit", v: tok.v };
    if (tok.t === "str" || tok.t === "date") return { k: "lit", v: tok.v };
    if (tok.t === "qid") return { k: "field", name: tok.v };
    if (isOp(tok, "(")) {
      const e = or();
      if (!isOp(next(), ")")) fail("Kurung tidak ditutup");
      return e;
    }
    if (tok.t === "id") {
      const up = tok.v.toUpperCase();
      if (up === "TRUE") return { k: "lit", v: true };
      if (up === "FALSE") return { k: "lit", v: false };
      if (isOp(peek(), "(")) {
        next();
        const args = [];
        if (!isOp(peek(), ")")) {
          do { args.push(or()); } while (isOp(peek(), ",") && next());
        }
        if (!isOp(next(), ")")) fail(`Kurung fungsi ${up} tidak ditutup`);
        return { k: "call", name: up, args };
      }
      return { k: "field", name: tok.v };
    }
    return fail(`Tidak terduga: "${tok.v}"`);
  }
  function unary() {
    if (isOp(peek(), "-")) { next(); return { k: "neg", a: unary() }; }
    if (isOp(peek(), "+")) { next(); return unary(); }
    return primary();
  }
  function mul() {
    let a = unary();
    while (isOp(peek(), "*") || isOp(peek(), "/")) { const op = next().v; a = { k: "bin", op, a, b: unary() }; }
    return a;
  }
  function add() {
    let a = mul();
    while (isOp(peek(), "+") || isOp(peek(), "-")) { const op = next().v; a = { k: "bin", op, a, b: mul() }; }
    return a;
  }
  function cmp() {
    const a = add();
    const tok = peek();
    if (tok && tok.t === "op" && ["=", "<>", "<", ">", "<=", ">="].includes(tok.v)) {
      next();
      return { k: "cmp", op: tok.v, a, b: add() };
    }
    return a;
  }
  function not() {
    if (isKw(peek(), "NOT")) { next(); return { k: "not", a: not() }; }
    return cmp();
  }
  function and() {
    let a = not();
    while (isKw(peek(), "AND")) { next(); a = { k: "and", a, b: not() }; }
    return a;
  }
  function or() {
    let a = and();
    while (isKw(peek(), "OR")) { next(); a = { k: "or", a, b: and() }; }
    return a;
  }

  if (!tokens.length) fail("Ekspresi kosong");
  let depth = 0, deepest = 0;
  for (const tok of tokens) { if (isOp(tok, "(")) deepest = Math.max(deepest, ++depth); else if (isOp(tok, ")")) depth--; }
  if (deepest > MAX_DEPTH || tokens.length > MAX_TOKENS) fail("Ekspresi terlalu rumit");
  const ast = or();
  if (p < tokens.length) fail(`Tidak terduga: "${tokens[p].v}"`);
  return ast;
}

const DAY = 86400000;
const toTime = d => (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) ? Date.parse(d + "T00:00:00Z") : NaN);
const num = v => (typeof v === "number" ? v : null);
const str = v => (v === null || v === undefined ? "" : String(v));

/** Selisih hari b - a untuk dua tanggal ISO; null bila salah satu bukan tanggal. */
export function daysBetween(a, b) {
  const ta = toTime(a), tb = toTime(b);
  return Number.isNaN(ta) || Number.isNaN(tb) ? null : Math.round((tb - ta) / DAY);
}

/** Digit terdepan nilai absolut (k = 1 atau 2). null untuk nol/kosong atau nilai yang kurang digit. */
export function leadingDigits(value, k = 1) {
  if (typeof value !== "number" || !Number.isFinite(value) || value === 0) return null;
  let x = Math.abs(value);
  const digits = x.toExponential(14).replace(".", "").replace(/e.*$/, "");
  if (k === 2 && x < 10 && Number.isInteger(x)) return null;   // 1 digit: tidak ikut uji dua digit
  return Number(digits.slice(0, k));
}

function datePart(v, part) {
  const t = toTime(v);
  if (Number.isNaN(t)) return null;
  const d = new Date(t);
  if (part === "Y") return d.getUTCFullYear();
  if (part === "M") return d.getUTCMonth() + 1;
  if (part === "D") return d.getUTCDate();
  return ((d.getUTCDay() + 6) % 7) + 1;           // 1 = Senin ... 7 = Minggu
}

// arity: [min, max]
const FUNCS = {
  ABS: [[1, 1], a => (num(a) === null ? null : Math.abs(a))],
  ROUND: [[1, 2], (a, d = 0) => (num(a) === null ? null : Math.round((a + Number.EPSILON) * 10 ** d) / 10 ** d)],
  INT: [[1, 1], a => (num(a) === null ? null : Math.trunc(a))],
  MOD: [[2, 2], (a, b) => (num(a) === null || !num(b) ? null : a % b)],
  MIN: [[1, 99], (...xs) => { const v = xs.filter(x => x !== null); return v.length ? v.reduce((m, x) => (x < m ? x : m)) : null; }],
  MAX: [[1, 99], (...xs) => { const v = xs.filter(x => x !== null); return v.length ? v.reduce((m, x) => (x > m ? x : m)) : null; }],
  UPPER: [[1, 1], a => str(a).toUpperCase()],
  LOWER: [[1, 1], a => str(a).toLowerCase()],
  TRIM: [[1, 1], a => str(a).trim()],
  LEN: [[1, 1], a => str(a).length],
  SUBSTR: [[2, 3], (a, start, len) => str(a).substr(Math.max(0, (num(start) ?? 1) - 1), len === undefined ? undefined : num(len) ?? 0)],
  LEFT: [[2, 2], (a, n) => str(a).slice(0, Math.max(0, num(n) ?? 0))],
  RIGHT: [[2, 2], (a, n) => { const k = Math.max(0, num(n) ?? 0); return k ? str(a).slice(-k) : ""; }],
  FIND: [[2, 2], (needle, hay) => str(hay).toUpperCase().includes(str(needle).toUpperCase())],
  ISBLANK: [[1, 1], a => a === null || a === undefined || (typeof a === "string" && a.trim() === "")],
  BETWEEN: [[3, 3], (x, lo, hi) => x !== null && lo !== null && hi !== null && x >= lo && x <= hi],
  MATCH: [[2, 99], (x, ...xs) => x !== null && xs.some(v => v === x || (typeof v === "string" && typeof x === "string" && v.toUpperCase() === x.toUpperCase()))],
  YEAR: [[1, 1], a => datePart(a, "Y")],
  MONTH: [[1, 1], a => datePart(a, "M")],
  DAY: [[1, 1], a => datePart(a, "D")],
  DOW: [[1, 1], a => datePart(a, "W")],
  WEEKEND: [[1, 1], a => { const w = datePart(a, "W"); return w === null ? false : w >= 6; }],
  AGE: [[2, 2], (d, cutoff) => daysBetween(d, cutoff)],
  VALUE: [[1, 1], a => { if (typeof a === "number") return a; const n = Number(str(a).replace(/[^\d.\-]/g, "")); return str(a).trim() !== "" && Number.isFinite(n) ? n : null; }],
  STRING: [[1, 1], a => str(a)],
  LEADING: [[1, 2], (a, k = 1) => leadingDigits(a, k === 2 ? 2 : 1)],
};

export const FUNCTION_NAMES = Object.keys(FUNCS).concat("IF");

function compare(op, a, b) {
  // Kosong (null): hanya "=" dan "<>" yang bisa benar; lewat cabang beda-tipe / sama-nilai di bawah.
  if (a === undefined) a = null;
  if (b === undefined) b = null;
  if ((a === null || b === null) && op !== "=" && op !== "<>") return false;
  if (typeof a === "string" && typeof b === "string" && (op === "=" || op === "<>")) {
    const eq = a.trim().toUpperCase() === b.trim().toUpperCase();
    return op === "=" ? eq : !eq;
  }
  if (typeof a !== typeof b) return op === "<>";
  switch (op) {
    case "=": return a === b;
    case "<>": return a !== b;
    case "<": return a < b;
    case ">": return a > b;
    case "<=": return a <= b;
    default: return a >= b;
  }
}

function build(node, table) {
  switch (node.k) {
    case "lit": { const v = node.v; return () => v; }
    case "field": { const i = columnIndex(table, node.name); return row => (row[i] === undefined ? null : row[i]); }
    case "neg": { const a = build(node.a, table); return row => { const v = a(row); return typeof v === "number" ? -v : null; }; }
    case "not": { const a = build(node.a, table); return row => !a(row); }
    case "and": { const a = build(node.a, table), b = build(node.b, table); return row => Boolean(a(row)) && Boolean(b(row)); }
    case "or": { const a = build(node.a, table), b = build(node.b, table); return row => Boolean(a(row)) || Boolean(b(row)); }
    case "cmp": { const a = build(node.a, table), b = build(node.b, table), op = node.op; return row => compare(op, a(row), b(row)); }
    case "bin": {
      const a = build(node.a, table), b = build(node.b, table), op = node.op;
      return row => {
        const x = a(row), y = b(row);
        if (op === "+" && (typeof x === "string" || typeof y === "string")) return str(x) + str(y);
        if (typeof x !== "number" || typeof y !== "number") return null;
        if (op === "+") return x + y;
        if (op === "-") return x - y;
        if (op === "*") return x * y;
        return y === 0 ? null : x / y;
      };
    }
    case "call": {
      const args = node.args.map(a => build(a, table));
      if (node.name === "IF") {
        if (args.length !== 3) throw new Error("IF butuh 3 argumen: IF(syarat, jika_benar, jika_salah)");
        return row => (args[0](row) ? args[1](row) : args[2](row));
      }
      if (!Object.prototype.hasOwnProperty.call(FUNCS, node.name)) throw new Error(`Fungsi ${node.name} tidak dikenal. Tersedia: ${FUNCTION_NAMES.join(", ")}`);
      const [[min, max], fn] = FUNCS[node.name];
      if (args.length < min || args.length > max) throw new Error(`Fungsi ${node.name} butuh ${min === max ? min : `${min}-${max}`} argumen`);
      return row => fn(...args.map(a => a(row)));
    }
    default: throw new Error("Ekspresi tidak valid");
  }
}

/** Kompilasi ekspresi (teks atau token[]) terhadap tabel -> fungsi (row) => nilai. */
export function compile(source, table) {
  const tokens = Array.isArray(source) ? source : tokenize(source);
  return build(parseTokens(tokens), table);
}
