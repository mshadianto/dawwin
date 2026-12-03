// Bahasa skrip/macro Data Analytics (spec 003): satu perintah per baris, gaya ACL.
// Seluruh baris di-tokenisasi (tidak pernah dipotong mentah pada "TO" atau koma).

import { RESERVED } from "./table.js";
import { compile, parseTokens, tokenize } from "./expr.js";
import * as cmd from "./commands.js";
import * as smp from "./sampling.js";

export const MAX_SCRIPT_BYTES = 200 * 1024;
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
const MAX_DEPTH = 5, MAX_STEPS = 2000;
/** Variabel yang diisi perintah (bukan PARAM). Namanya dicadangkan. */
export const RESULT_VARS = ["ukuran_sampel", "interval_sampel"];

// kata kunci klausa -> jenis nilainya
const CLAUSES = {
  VERIFY: {},
  STATISTICS: { ON: "fields" },
  EXTRACT: { FIELDS: "fields", IF: "expr" },
  SORT: { ON: "sortkeys" },
  SUMMARIZE: { ON: "fields", SUBTOTAL: "fields" },
  CROSSTAB: { ON: "field", COLUMNS: "field", SUBTOTAL: "field" },
  STRATIFY: { ON: "field", SUBTOTAL: "field", INTERVALS: "number", BOUNDS: "numbers" },
  AGE: { ON: "field", CUTOFF: "date", BOUNDS: "numbers", SUBTOTAL: "field" },
  DUPLICATES: { ON: "fields", DIFFERENT: "field" },
  TOP: { ON: "field", LOWEST: "flag" },
  FUZZYDUP: { ON: "field", THRESHOLD: "number" },
  GAPS: { ON: "field" },
  SEQUENCE: { ON: "field" },
  BENFORD: { ON: "field", LEADING: "number" },
  OUTLIERS: { ON: "field", METHOD: "word", LIMIT: "number" },
  "SAMPLE RANDOM": { SIZE: "number", SEED: "number" },
  "SAMPLE INTERVAL": { START: "number" },
  "SAMPLE MUS": { ON: "field", SIZE: "number", SEED: "number" },
  "SIZE MUS": { ON: "field", CONFIDENCE: "number", TOLERABLE: "number", EXPECTED: "number" },
  "SIZE ATTRIBUTE": { CONFIDENCE: "number", TOLERABLE: "number", EXPECTED: "number" },
  "EVALUATE MUS": { ON: "field", AUDITED: "field", INTERVAL: "number", CONFIDENCE: "number", TOLERABLE: "number", POPULATION: "number" },
  "EVALUATE ATTRIBUTE": { ERRORS: "number", SIZE: "number", CONFIDENCE: "number", TOLERABLE: "number", IF: "expr" },
  JOIN: { KEY: "fields", WITH: "name", TYPE: "word" },
  APPEND: {},
};
const REQUIRED = {
  SORT: ["ON"], SUMMARIZE: ["ON"], CROSSTAB: ["ON", "COLUMNS"], STRATIFY: ["ON"], AGE: ["ON", "CUTOFF"], DUPLICATES: ["ON"],
  FUZZYDUP: ["ON"], GAPS: ["ON"], SEQUENCE: ["ON"], BENFORD: ["ON"], OUTLIERS: ["ON"], "SAMPLE RANDOM": ["SIZE"], "SAMPLE MUS": ["ON", "SIZE"], JOIN: ["KEY", "WITH"],
  TOP: ["ON"], "SIZE MUS": ["ON", "TOLERABLE"], "SIZE ATTRIBUTE": ["TOLERABLE"], "EVALUATE MUS": ["ON", "AUDITED", "INTERVAL"],
};

export const COMMAND_NAMES = ["OPEN", "COMMENT", "PARAM", "DO", "DEFINE FIELD", ...Object.keys(CLAUSES)];
const TWO_WORD = new Set(["SAMPLE", "SIZE", "EVALUATE"]);
const SETS_VARS = new Set(["SIZE MUS", "SIZE ATTRIBUTE", "SAMPLE MUS", "DO"]);

const up = tok => (tok && tok.t === "id" ? tok.v.toUpperCase() : null);

function nameOf(tok, what) {
  if (!tok || (tok.t !== "id" && tok.t !== "qid")) throw new Error(`${what} belum diisi`);
  if (!NAME_RE.test(tok.v)) throw new Error(`${what} "${tok.v}" tidak valid (huruf, angka, garis bawah; maksimal 40 karakter)`);
  return tok.v.toLowerCase();
}

function fieldOf(tokens, what) {
  if (tokens.length !== 1 || (tokens[0].t !== "id" && tokens[0].t !== "qid")) throw new Error(`${what} butuh tepat satu nama field`);
  return tokens[0].v;
}

function splitCommas(tokens) {
  const parts = [[]];
  for (const tok of tokens) { if (tok.t === "op" && tok.v === ",") parts.push([]); else parts[parts.length - 1].push(tok); }
  return parts;
}

function numberOf(tokens, what) {
  let sign = 1, t = tokens;
  if (t.length === 2 && t[0].t === "op" && (t[0].v === "-" || t[0].v === "+")) { sign = t[0].v === "-" ? -1 : 1; t = t.slice(1); }
  if (t.length !== 1 || t[0].t !== "num") throw new Error(`${what} butuh angka`);
  return sign * t[0].v;
}

function clauseValue(kind, tokens, key) {
  if (kind === "flag") { if (tokens.length) throw new Error(`${key} tidak diikuti nilai`); return true; }
  if (!tokens.length) throw new Error(`${key} belum diisi`);
  switch (kind) {
    case "field": return fieldOf(tokens, key);
    case "fields": return splitCommas(tokens).map(p => fieldOf(p, key));
    case "sortkeys": return splitCommas(tokens).map(p => {
      const last = up(p[p.length - 1]);
      const desc = p.length === 2 && last === "DESC", asc = p.length === 2 && last === "ASC";
      return { field: fieldOf(desc || asc ? p.slice(0, 1) : p, key), desc };
    });
    case "number": return numberOf(tokens, key);
    case "numbers": return splitCommas(tokens).map(p => numberOf(p, key));
    case "name": return nameOf(tokens.length === 1 ? tokens[0] : null, `Nama tabel setelah ${key}`);
    case "word": if (tokens.length !== 1 || tokens[0].t !== "id") throw new Error(`${key} butuh satu kata`); return tokens[0].v.toUpperCase();
    case "date": if (tokens.length !== 1 || tokens[0].t !== "date") throw new Error(`${key} butuh tanggal, contoh \`2026-12-31\``); return tokens[0].v;
    case "expr": parseTokens(tokens); return tokens;
    default: throw new Error(`Klausa ${key} tidak dikenal`);
  }
}

/** Satu baris -> objek perintah {op, ...}. Melempar Error (tanpa nomor baris). */
export function parseLine(line) {
  const text = line.trim();
  if (!text) return null;
  const head = text.match(/^([A-Za-z]+)\b/);
  const first = head ? head[1].toUpperCase() : "";
  if (first === "COMMENT") return { op: "COMMENT", text: text.slice(7).trim() };
  const tokens = tokenize(text);
  if (first === "PARAM") {
    if (tokens.length !== 4 || !(tokens[2].t === "op" && tokens[2].v === "=") || !["num", "str", "date"].includes(tokens[3].t)) throw new Error("PARAM ditulis: PARAM nama = nilai (angka, \"teks\", atau `tanggal`)");
    const name = nameOf(tokens[1], "Nama parameter");
    if (RESULT_VARS.includes(name)) throw new Error(`Nama parameter "${name}" dicadangkan untuk hasil perintah sampling`);
    return { op: "PARAM", name, type: tokens[3].t, value: tokens[3].v };
  }
  if (first === "DO") {
    const target = tokens[1];
    if (!target || !["id", "qid", "str"].includes(target.t) || !String(target.v).trim()) throw new Error('DO ditulis: DO "nama macro" [WITH parameter = nilai, ...]');
    const out = { op: "DO", macro: String(target.v).trim(), with: [] };
    if (tokens.length > 2) {
      if (up(tokens[2]) !== "WITH" || tokens.length < 6) throw new Error('DO ditulis: DO "nama macro" [WITH parameter = nilai, ...]');
      for (const part of splitCommas(tokens.slice(3))) {
        if (part.length !== 3 || !(part[1].t === "op" && part[1].v === "=") || !["num", "str", "date"].includes(part[2].t)) throw new Error("WITH ditulis: parameter = nilai (angka, \"teks\", atau `tanggal`), dipisah koma");
        const name = nameOf(part[0], "Nama parameter");
        if (out.with.some(w => w.name === name)) throw new Error(`Parameter ${name} ditulis dua kali di WITH`);
        out.with.push({ name, type: part[2].t, value: part[2].v });
      }
    }
    return out;
  }
  if (first === "OPEN") {
    if (tokens.length !== 2) throw new Error("OPEN butuh satu nama tabel");
    return { op: "OPEN", table: nameOf(tokens[1], "Nama tabel") };
  }
  if (first === "DEFINE") {
    if (up(tokens[1]) !== "FIELD" || up(tokens[3]) !== "COMPUTED" || tokens.length < 5) throw new Error("DEFINE ditulis: DEFINE FIELD nama COMPUTED ekspresi");
    const name = nameOf(tokens[2], "Nama field");
    if (RESERVED.has(name.toUpperCase())) throw new Error(`Nama field "${name}" adalah kata kunci`);
    const expr = tokens.slice(4);
    parseTokens(expr);
    return { op: "DEFINE FIELD", name, expr };
  }
  let op = first, rest = tokens.slice(1);
  if (TWO_WORD.has(first)) { op = `${first} ${up(rest[0]) || ""}`; rest = rest.slice(1); }
  if (!Object.prototype.hasOwnProperty.call(CLAUSES, op)) throw new Error(`Perintah "${op.trim() || text.split(/\s+/)[0]}" tidak dikenal`);
  const defs = CLAUSES[op];
  const out = { op };

  // Pecah menjadi kepala + klausa. Di dalam klausa ekspresi (IF) hanya TO yang mengakhiri.
  const clauses = [];
  let headTokens = [], current = null, depth = 0;
  for (const tok of rest) {
    if (tok.t === "op" && tok.v === "(") depth++;
    if (tok.t === "op" && tok.v === ")") depth--;
    const kw = depth === 0 ? up(tok) : null;
    const inExpr = current && defs[current.key] === "expr";
    if (kw && (kw === "TO" || (!inExpr && Object.prototype.hasOwnProperty.call(defs, kw)))) { current = { key: kw, tokens: [] }; clauses.push(current); continue; }
    (current ? current.tokens : headTokens).push(tok);
  }

  if (op === "APPEND") { if (headTokens.length !== 1) throw new Error("APPEND butuh satu nama tabel"); out.table = nameOf(headTokens[0], "Nama tabel"); }
  else if (op === "SAMPLE INTERVAL") out.interval = numberOf(headTokens, "SAMPLE INTERVAL");
  else if (op === "TOP") out.count = numberOf(headTokens, "TOP");
  else if (headTokens.length) throw new Error(`Tidak terduga setelah ${op}: "${headTokens[0].v}"`);

  const seen = new Set();
  for (const c of clauses) {
    if (c.key === "TO") { if (out.to) throw new Error("TO ditulis dua kali"); out.to = nameOf(c.tokens.length === 1 ? c.tokens[0] : null, "Nama tabel hasil setelah TO"); continue; }
    if (op === "JOIN" && c.key === "KEY" && seen.has("KEY")) { if (out.keys2) throw new Error("KEY ditulis lebih dari dua kali"); out.keys2 = clauseValue("fields", c.tokens, "KEY"); continue; }
    if (seen.has(c.key)) throw new Error(`${c.key} ditulis dua kali`);
    seen.add(c.key);
    out[c.key.toLowerCase()] = clauseValue(defs[c.key], c.tokens, c.key);
  }
  for (const need of REQUIRED[op] || []) if (!seen.has(need)) throw new Error(`${op} butuh klausa ${need}`);
  if (op === "JOIN" && !out.keys2) throw new Error("JOIN butuh KEY kedua setelah WITH: JOIN KEY a WITH tabel KEY b");
  if (op === "EVALUATE ATTRIBUTE" && seen.has("ERRORS") === seen.has("IF")) throw new Error("EVALUATE ATTRIBUTE butuh tepat salah satu: ERRORS jumlah, atau IF syarat (IF ditulis paling akhir)");
  if (op === "STRATIFY" && out.intervals !== undefined && out.bounds) throw new Error("STRATIFY: pilih INTERVALS atau BOUNDS, tidak keduanya");
  return out;
}

/** Ganti %nama% dengan literal parameter. params: Map/obj nama -> {type, value}. */
function substitute(line, params) {
  return line.replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (_, name) => {
    const p = params.get(name.toLowerCase());
    if (!p) throw new Error(`Parameter %${name}% belum didefinisikan dengan PARAM`);
    if (p.type === "num") return String(Number(p.value));
    if (p.type === "date") return "`" + String(p.value) + "`";
    return '"' + String(p.value).replace(/"/g, "'") + '"';
  });
}

/** Validasi sintaks seluruh skrip. Hasil: {commands: [{line, text, command}], params: [{name,type,value}]}. Error menyebut nomor baris. */
export function parseScript(source) {
  const text = String(source ?? "");
  if (text.length > MAX_SCRIPT_BYTES) throw new Error("Skrip terlalu besar (batas 200 KB).");
  const params = new Map(), known = new Map(), commands = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    try {
      const pre = /^\s*(COMMENT|PARAM)\b/i.test(raw) ? raw : substitute(raw, known);
      const command = parseLine(pre);
      if (!command) return;
      if (command.op === "PARAM") { const p = { name: command.name, type: command.type, value: command.value }; params.set(p.name, p); known.set(p.name, p); }
      // Variabel hasil baru diketahui nilainya saat dijalankan; untuk validasi sintaks cukup nilai pengganti.
      if (SETS_VARS.has(command.op)) for (const v of RESULT_VARS) if (!known.has(v)) known.set(v, { type: "num", value: 1 });
      commands.push({ line: i + 1, text: raw.trim(), command });
    } catch (e) {
      throw new Error(`Baris ${i + 1}: ${e.message}`);
    }
  });
  return { commands, params: [...params.values()] };
}

export function createWorkspace() {
  return { tables: new Map(), current: null };
}

export function addTable(ws, table) {
  const tables = new Map(ws.tables);
  tables.set(table.name.toLowerCase(), table);
  return { tables, current: ws.current || table.name.toLowerCase() };
}

function getTable(ws, name) {
  const t = ws.tables.get(String(name).toLowerCase());
  if (!t) throw new Error(`Tabel "${name}" belum ada. Impor dulu tabel itu, atau periksa namanya.`);
  return t;
}

const DEFAULT_PREFIX = { "SAMPLE RANDOM": "sampel", "SAMPLE INTERVAL": "sampel", "SAMPLE MUS": "sampel_mus", "SIZE MUS": "ukuran", "SIZE ATTRIBUTE": "ukuran", "EVALUATE MUS": "evaluasi", "EVALUATE ATTRIBUTE": "evaluasi" };

function execute(c, ws, counter) {
  if (c.op === "OPEN") { getTable(ws, c.table); return { ws: { ...ws, current: c.table }, message: `Tabel aktif: ${c.table}` }; }
  if (!ws.current) throw new Error("Belum ada tabel aktif. Mulai dengan OPEN nama_tabel.");
  const table = getTable(ws, ws.current);
  if (c.op === "DEFINE FIELD") {
    const next = cmd.defineField(table, { name: c.name, fn: compile(c.expr, table) });
    return { ws: { ...ws, tables: new Map(ws.tables).set(ws.current, next) }, message: `Field ${c.name} ditambahkan ke ${table.name}`, output: ws.current };
  }
  let to = c.to;
  if (!to) {
    const base = DEFAULT_PREFIX[c.op] || c.op.toLowerCase().replace(/\s+/g, "_");
    do { to = `${base}_${counter.n++}`; } while (ws.tables.has(to));
  }
  const existing = ws.tables.get(to);
  if (existing && existing.meta.source === "impor") throw new Error(`TO ${to}: nama itu dipakai tabel impor dan tidak boleh ditimpa.`);
  if (to === ws.current) throw new Error(`TO ${to}: tidak boleh sama dengan tabel aktif.`);

  let result;
  switch (c.op) {
    case "VERIFY": result = cmd.verify(table, { to }); break;
    case "STATISTICS": result = cmd.statistics(table, { fields: c.on, to }); break;
    case "EXTRACT": result = cmd.extract(table, { fields: c.fields, predicate: c.if ? compile(c.if, table) : null, to }); break;
    case "SORT": result = cmd.sort(table, { keys: c.on, to }); break;
    case "SUMMARIZE": result = cmd.summarize(table, { keys: c.on, subtotals: c.subtotal, to }); break;
    case "CROSSTAB": result = cmd.crosstab(table, { row: c.on, column: c.columns, subtotal: c.subtotal, to }); break;
    case "STRATIFY": result = cmd.stratify(table, { field: c.on, subtotal: c.subtotal, intervals: c.intervals, bounds: c.bounds, to }); break;
    case "AGE": result = cmd.age(table, { field: c.on, cutoff: c.cutoff, bounds: c.bounds, subtotal: c.subtotal, to }); break;
    case "DUPLICATES": result = cmd.duplicates(table, { keys: c.on, different: c.different, to }); break;
    case "TOP": result = cmd.top(table, { field: c.on, count: c.count, lowest: Boolean(c.lowest), to }); break;
    case "SIZE MUS": result = smp.sizeMUS(table, { field: c.on, confidence: c.confidence, tolerable: c.tolerable, expected: c.expected, to }); break;
    case "SIZE ATTRIBUTE": result = smp.sizeAttribute(table, { confidence: c.confidence, tolerable: c.tolerable, expected: c.expected, to }); break;
    case "EVALUATE MUS": result = smp.evaluateMUS(table, { field: c.on, audited: c.audited, interval: c.interval, confidence: c.confidence, tolerable: c.tolerable, population: c.population, to }); break;
    case "EVALUATE ATTRIBUTE": result = smp.evaluateAttribute(table, { errors: c.errors, predicate: c.if ? compile(c.if, table) : null, size: c.size, confidence: c.confidence, tolerable: c.tolerable, to }); break;
    case "FUZZYDUP": result = cmd.fuzzydup(table, { field: c.on, threshold: c.threshold, to }); break;
    case "GAPS": result = cmd.gaps(table, { field: c.on, to }); break;
    case "SEQUENCE": result = cmd.sequence(table, { field: c.on, to }); break;
    case "BENFORD": result = cmd.benford(table, { field: c.on, leading: c.leading, to }); break;
    case "OUTLIERS": result = cmd.outliers(table, { field: c.on, method: c.method, limit: c.limit, to }); break;
    case "SAMPLE RANDOM": result = cmd.sampleRandom(table, { size: c.size, seed: c.seed, to }); break;
    case "SAMPLE INTERVAL": result = cmd.sampleInterval(table, { interval: c.interval, start: c.start, to }); break;
    case "SAMPLE MUS": result = cmd.sampleMUS(table, { field: c.on, size: c.size, seed: c.seed, to }); break;
    case "JOIN": result = cmd.join(table, getTable(ws, c.with), { keys: c.key, keys2: c.keys2, type: c.type, to }); break;
    case "APPEND": result = cmd.append(table, getTable(ws, c.table), { to }); break;
    default: throw new Error(`Perintah ${c.op} belum didukung`);
  }
  for (const t of result.meta.controlTotals || []) {
    if (Math.abs((t.source ?? 0) - (t.result ?? 0)) > 0.01) throw new Error(`${c.op}: total kontrol ${t.field} tidak cocok (sumber ${t.source}, hasil ${t.result}).`);
  }
  result.meta = { ...result.meta, source: table.name, rowsIn: table.rows.length, rowsOut: result.rows.length };
  return { ws: { ...ws, tables: new Map(ws.tables).set(to, result) }, output: to, message: result.meta.note || `${result.rows.length} baris`, vars: result.meta.vars };
}

function findMacro(macros, name) {
  const key = name.trim().toLowerCase();
  const hits = (macros || []).filter(m => m && typeof m.name === "string" && typeof m.script === "string" && m.name.trim().toLowerCase() === key);
  if (!hits.length) throw new Error(`Macro "${name}" tidak ditemukan. Simpan dulu macro itu, atau periksa namanya.`);
  if (hits.length > 1) throw new Error(`Ada ${hits.length} macro bernama "${name}". Ganti nama salah satunya.`);
  return hits[0];
}

/**
 * Jalankan skrip. Berhenti di error pertama; tabel yang sudah dihasilkan tetap ada.
 * Hasil: {ws, log: [{line, text, ok, message, output, rowsIn, rowsOut, at, macro?}], error: null | {line, message}}.
 * opts.params: {nama: nilai} untuk menimpa nilai bawaan PARAM. opts.now: () => ISO string.
 * opts.macros: [{name, script}] yang boleh dipanggil dengan DO.
 */
export function runScript(source, workspace, opts = {}) {
  const ctx = { now: opts.now || (() => new Date().toISOString()), macros: opts.macros || [], counter: { n: 1 }, steps: 0, stack: [] };
  const r = run(source, workspace, opts.params, ctx);
  return { ws: r.ws, log: r.log, error: r.error };
}

function run(source, workspace, overrides, ctx) {
  const now = ctx.now;
  const log = [];
  let ws = workspace;
  const params = new Map(), vars = {};
  const text = String(source ?? "");
  if (text.length > MAX_SCRIPT_BYTES) return { ws, log, vars, error: { line: 0, message: "Skrip terlalu besar (batas 200 KB)." } };
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim()) continue;
    try {
      const pre = /^\s*(COMMENT|PARAM)\b/i.test(raw) ? raw : substitute(raw, params);
      const c = parseLine(pre);
      if (!c) continue;
      if (c.op === "COMMENT") { log.push({ line: i + 1, text: raw.trim(), ok: true, message: "", at: now() }); continue; }
      if (c.op === "PARAM") {
        const override = overrides && Object.prototype.hasOwnProperty.call(overrides, c.name) ? overrides[c.name] : undefined;
        let value = c.value;
        if (override !== undefined && override !== "") {
          if (c.type === "num") { value = Number(override); if (!Number.isFinite(value)) throw new Error(`Parameter ${c.name} harus angka`); }
          else if (c.type === "date") { value = String(override); if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error(`Parameter ${c.name} harus tanggal YYYY-MM-DD`); }
          else value = String(override);
        }
        params.set(c.name, { type: c.type, value });
        log.push({ line: i + 1, text: raw.trim(), ok: true, message: `${c.name} = ${value}`, at: now() });
        continue;
      }
      if (++ctx.steps > MAX_STEPS) throw new Error(`Eksekusi melebihi ${MAX_STEPS.toLocaleString("id-ID")} perintah; periksa macro yang saling memanggil.`);
      if (c.op === "DO") {
        const macro = findMacro(ctx.macros, c.macro);
        const key = macro.name.trim().toLowerCase();
        if (ctx.stack.includes(key)) throw new Error(`Macro memanggil dirinya sendiri: ${[...ctx.stack, key].join(" -> ")}`);
        if (ctx.stack.length >= MAX_DEPTH) throw new Error(`DO bersarang lebih dari ${MAX_DEPTH} tingkat.`);
        const declared = new Set(parseScript(macro.script).params.map(p => p.name));
        for (const w of c.with) if (!declared.has(w.name)) throw new Error(`Macro "${macro.name}" tidak punya PARAM ${w.name}`);
        ctx.stack.push(key);
        const child = run(macro.script, ws, Object.fromEntries(c.with.map(w => [w.name, w.value])), ctx);
        ctx.stack.pop();
        ws = child.ws;
        for (const l of child.log) log.push({ ...l, text: `[${macro.name}] ${l.text}`, macro: l.macro || macro.name });
        if (child.error) throw new Error(`macro "${macro.name}" baris ${child.error.line}: ${child.error.message}`);
        for (const [k, v] of Object.entries(child.vars)) { vars[k] = v; params.set(k, { type: "num", value: v }); }
        log.push({ line: i + 1, text: pre.trim(), ok: true, message: `Macro "${macro.name}" selesai`, at: now() });
        continue;
      }
      const r = execute(c, ws, ctx.counter);
      ws = r.ws;
      let message = r.message;
      if (r.vars) for (const [k, v] of Object.entries(r.vars)) { if (!RESULT_VARS.includes(k)) continue; vars[k] = v; params.set(k, { type: "num", value: v }); message += ` [%${k}% = ${v}]`; }
      const out = r.output ? ws.tables.get(r.output) : null;
      if (out && c.op !== "DEFINE FIELD") out.meta = { ...out.meta, command: pre.trim(), at: now() };
      log.push({ line: i + 1, text: pre.trim(), ok: true, message, output: r.output && c.op !== "DEFINE FIELD" ? r.output : undefined,
        rowsIn: out?.meta.rowsIn, rowsOut: out && c.op !== "DEFINE FIELD" ? out.rows.length : undefined, at: now() });
    } catch (e) {
      log.push({ line: i + 1, text: raw.trim(), ok: false, message: e.message, at: now() });
      return { ws, log, vars, error: { line: i + 1, message: e.message } };
    }
  }
  return { ws, log, vars, error: null };
}

/** Tulis nama field untuk skrip: pakai [kurung siku] bila kata kunci atau bukan identifier polos. */
export function fieldRef(name) {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !RESERVED.has(name.toUpperCase()) ? name : `[${name}]`;
}

