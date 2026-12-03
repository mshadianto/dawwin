import { useMemo, useRef, useState } from "react";
import { scopedKey } from "../lib/tenantScope";
import { parseCSV, toCSV } from "../analytics/csv";
import { buildTable } from "../analytics/table";
import { readXLSX } from "../analytics/xlsx";
import { addTable, createWorkspace, fieldRef, parseScript, runScript, MAX_SCRIPT_BYTES } from "../analytics/script";
import { BUILTIN_MACROS, sampleProcurement, sampleReceivables } from "../analytics/sample";

// Tahlil (تحليل): analitik data audit ala IDEA/ACL. Spec: docs/specs/003-data-analytics-idea-acl.md
// Seluruh data diproses di browser; yang disimpan hanya teks macro.

const mono = "'JetBrains Mono', monospace";
const serif = "'Source Serif 4', serif";
const NAVY = "#0F172A", GOLD = "#C9A84C", LINE = "#E2E8F0", MUTED = "#64748B";
const MAX_FILE = 100 * 1024 * 1024;
const PAGE = 100;
const MACRO_KEY = "dawwin-macros";

const btn = (primary, small) => ({
  padding: small ? "5px 10px" : "8px 14px", borderRadius: 3, cursor: "pointer", fontFamily: mono, fontSize: small ? 10 : 11, fontWeight: 700, letterSpacing: 0.5,
  border: primary ? "none" : `1px solid ${LINE}`, background: primary ? NAVY : "#fff", color: primary ? "#fff" : "#334155", whiteSpace: "nowrap",
});
const input = { padding: "7px 9px", border: "1px solid #CBD5E1", borderRadius: 3, fontSize: 12, fontFamily: "'DM Sans', sans-serif", width: "100%", boxSizing: "border-box", background: "#fff", color: NAVY };
const label = { fontSize: 10, fontWeight: 700, color: "#475569", fontFamily: mono, letterSpacing: 0.5, display: "block", marginBottom: 4 };
const card = { background: "#fff", border: `1px solid ${LINE}`, borderRadius: 3, padding: 16 };

// Definisi form perintah. kind: field | fields | expr | number | text | date | select | table | name
const F = (key, kind, text, extra = {}) => ({ key, kind, text, ...extra });
const COMMANDS = [
  { op: "EXTRACT", label: "Saring / ekstrak baris", hint: "Ambil baris yang memenuhi syarat.", fields: [F("if", "expr", "Syarat (IF)", { optional: true, placeholder: 'jumlah > 50000000 AND WEEKEND(tanggal)' }), F("fields", "fields", "Hanya field (opsional)", { optional: true })],
    build: v => `EXTRACT${v.fields ? ` FIELDS ${v.fields}` : ""}${v.if ? ` IF ${v.if}` : ""}` },
  { op: "DUPLICATES", label: "Duplikat", hint: "Baris dengan kunci yang sama lebih dari sekali (mis. faktur ganda).", fields: [F("on", "fields", "Field kunci")], build: v => `DUPLICATES ON ${v.on}` },
  { op: "GAPS", label: "Nomor urut hilang", hint: "Celah pada nomor cek, PO, faktur.", fields: [F("on", "field", "Field nomor")], build: v => `GAPS ON ${v.on}` },
  { op: "SUMMARIZE", label: "Ringkas per kelompok", hint: "Jumlah baris dan total per nilai kunci.", fields: [F("on", "fields", "Kelompokkan menurut"), F("subtotal", "fields", "Total field angka (opsional)", { optional: true, type: "number" })],
    build: v => `SUMMARIZE ON ${v.on}${v.subtotal ? ` SUBTOTAL ${v.subtotal}` : ""}` },
  { op: "STRATIFY", label: "Stratifikasi", hint: "Sebaran nilai per rentang.", fields: [F("on", "field", "Field angka", { type: "number" }), F("intervals", "number", "Jumlah rentang", { optional: true, placeholder: "10" }), F("bounds", "text", "atau batas sendiri", { optional: true, placeholder: "0, 1000000, 10000000, 50000000" })],
    build: v => `STRATIFY ON ${v.on}${v.bounds ? ` BOUNDS ${v.bounds}` : ` INTERVALS ${v.intervals || 10}`}` },
  { op: "AGE", label: "Umur (aging)", hint: "Kelompok umur terhadap tanggal cutoff.", fields: [F("on", "field", "Field tanggal", { type: "date" }), F("cutoff", "date", "Tanggal cutoff"), F("bounds", "text", "Batas hari", { optional: true, placeholder: "0, 30, 60, 90, 120" }), F("subtotal", "field", "Total field angka (opsional)", { optional: true, type: "number" })],
    build: v => `AGE ON ${v.on} CUTOFF \`${v.cutoff}\`${v.bounds ? ` BOUNDS ${v.bounds}` : ""}${v.subtotal ? ` SUBTOTAL ${v.subtotal}` : ""}` },
  { op: "BENFORD", label: "Uji Benford", hint: "Digit terdepan aktual vs hukum Benford (indikasi angka rekayasa).", fields: [F("on", "field", "Field angka", { type: "number" }), F("leading", "select", "Digit terdepan", { options: ["1", "2"] })], build: v => `BENFORD ON ${v.on} LEADING ${v.leading || 1}` },
  { op: "OUTLIERS", label: "Pencilan", hint: "Nilai yang jauh dari kebanyakan.", fields: [F("on", "field", "Field angka", { type: "number" }), F("method", "select", "Metode", { options: ["ZSCORE", "IQR"] }), F("limit", "number", "Batas (opsional)", { optional: true, placeholder: "3 atau 1.5" })],
    build: v => `OUTLIERS ON ${v.on} METHOD ${v.method || "ZSCORE"}${v.limit ? ` LIMIT ${v.limit}` : ""}` },
  { op: "SAMPLE RANDOM", label: "Sampel acak", hint: "Acak tanpa pengembalian; seed dicatat agar bisa diulang.", fields: [F("size", "number", "Ukuran sampel"), F("seed", "number", "Seed", { optional: true, placeholder: "1" })], build: v => `SAMPLE RANDOM SIZE ${v.size}${v.seed ? ` SEED ${v.seed}` : ""}` },
  { op: "SAMPLE MUS", label: "Sampel MUS (satuan moneter)", hint: "Peluang terpilih sebanding nilai rupiah.", fields: [F("on", "field", "Field nilai", { type: "number" }), F("size", "number", "Jumlah titik sampel"), F("seed", "number", "Seed", { optional: true, placeholder: "1" })],
    build: v => `SAMPLE MUS ON ${v.on} SIZE ${v.size}${v.seed ? ` SEED ${v.seed}` : ""}` },
  { op: "SAMPLE INTERVAL", label: "Sampel sistematis", hint: "Setiap baris ke-k.", fields: [F("interval", "number", "Interval (k)"), F("start", "number", "Mulai baris", { optional: true, placeholder: "1" })], build: v => `SAMPLE INTERVAL ${v.interval}${v.start ? ` START ${v.start}` : ""}` },
  { op: "JOIN", label: "Gabung / cocokkan dua tabel", hint: "Mis. transaksi tanpa vendor terdaftar (UNMATCHED).", fields: [F("key", "fields", "Kunci tabel aktif"), F("with", "table", "Tabel kedua"), F("key2", "text", "Kunci tabel kedua", { placeholder: "vendor_id" }), F("type", "select", "Jenis", { options: ["MATCHED", "UNMATCHED", "ALL", "UNMATCHED2"] })],
    build: v => `JOIN KEY ${v.key} WITH ${v.with} KEY ${v.key2} TYPE ${v.type || "MATCHED"}` },
  { op: "FUZZYDUP", label: "Nama mirip (fuzzy)", hint: "Vendor/pegawai dengan nama hampir sama.", fields: [F("on", "field", "Field teks"), F("threshold", "number", "Ambang kemiripan", { optional: true, placeholder: "0.85" })], build: v => `FUZZYDUP ON ${v.on}${v.threshold ? ` THRESHOLD ${v.threshold}` : ""}` },
  { op: "STATISTICS", label: "Statistik", hint: "Jumlah, total, rata-rata, min, maks, simpangan baku.", fields: [F("on", "fields", "Field angka (kosong = semua)", { optional: true, type: "number" })], build: v => `STATISTICS${v.on ? ` ON ${v.on}` : ""}` },
  { op: "VERIFY", label: "Verifikasi data", hint: "Tipe kolom, nilai kosong, nilai tidak valid.", fields: [], build: () => "VERIFY" },
  { op: "CROSSTAB", label: "Tabulasi silang", hint: "Baris x kolom.", fields: [F("on", "field", "Baris"), F("columns", "field", "Kolom"), F("subtotal", "field", "Isi: total field (opsional)", { optional: true, type: "number" })], build: v => `CROSSTAB ON ${v.on} COLUMNS ${v.columns}${v.subtotal ? ` SUBTOTAL ${v.subtotal}` : ""}` },
  { op: "SORT", label: "Urutkan", hint: "Tulis DESC setelah nama field untuk urutan turun.", fields: [F("on", "text", "Field", { placeholder: "jumlah DESC, tanggal" })], build: v => `SORT ON ${v.on}` },
  { op: "SEQUENCE", label: "Uji urutan", hint: "Baris yang nilainya turun dari baris sebelumnya.", fields: [F("on", "field", "Field")], build: v => `SEQUENCE ON ${v.on}` },
  { op: "DEFINE FIELD", label: "Field hitung baru", hint: "Tambah kolom dari rumus.", noTo: true, fields: [F("name", "name", "Nama field", { placeholder: "ppn" }), F("expr", "expr", "Rumus", { placeholder: "ROUND(jumlah * 0.11, 0)" })], build: v => `DEFINE FIELD ${v.name} COMPUTED ${v.expr}` },
  { op: "APPEND", label: "Tumpuk dua tabel", hint: "Gabung baris tabel lain di bawah tabel aktif.", fields: [F("table", "table", "Tabel kedua")], build: v => `APPEND ${v.table}` },
];

const fmtCell = (v, type) => (v === null || v === undefined ? "" : type === "number" && typeof v === "number" ? v.toLocaleString("id-ID", { maximumFractionDigits: 4 }) : String(v));
const TYPE_LABEL = { number: "angka", date: "tanggal", text: "teks" };

function loadMacros() {
  try { const raw = localStorage.getItem(scopedKey(MACRO_KEY)); const list = raw ? JSON.parse(raw) : []; return Array.isArray(list) ? list.filter(m => m && typeof m.name === "string" && typeof m.script === "string") : []; } catch { return []; }
}
function saveMacros(list) {
  try { localStorage.setItem(scopedKey(MACRO_KEY), JSON.stringify(list)); return true; } catch { return false; }
}
function download(name, text, type = "text/plain") {
  const url = URL.createObjectURL(new Blob(["﻿" + text], { type: `${type};charset=utf-8` }));
  const a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function sha256(buffer) {
  try { const d = await crypto.subtle.digest("SHA-256", buffer); return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join(""); } catch { return null; }
}
function decodeText(buffer) {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buffer); } catch { return new TextDecoder("windows-1252").decode(buffer); }
}
const tableNameFrom = (file, taken) => {
  let base = file.replace(/\.[^.]+$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30) || "tabel";
  if (/^\d/.test(base)) base = "t_" + base;
  let name = base, n = 2;
  while (taken.has(name)) name = `${base}_${n++}`;
  return name;
};

function CommandForm({ table, tables, onRun }) {
  const [op, setOp] = useState("EXTRACT");
  const [values, setValues] = useState({});
  const [to, setTo] = useState("");
  const def = COMMANDS.find(c => c.op === op);
  const set = (k, v) => setValues(prev => ({ ...prev, [k]: v }));
  const fieldsOf = type => (table ? table.columns.filter(c => !type || c.type === type) : []);
  let line = "";
  try { line = def.build(values) + (to.trim() && !def.noTo ? ` TO ${to.trim()}` : ""); } catch { line = ""; }
  const missing = def.fields.some(f => !f.optional && f.kind !== "select" && !String(values[f.key] ?? "").trim());

  const control = f => {
    const v = values[f.key] ?? "";
    if (f.kind === "field") return (
      <select value={v} onChange={e => set(f.key, e.target.value)} style={input} aria-label={f.text}>
        <option value="">{f.optional ? "(tidak ada)" : "pilih field"}</option>
        {fieldsOf(f.type).map(c => <option key={c.name} value={fieldRef(c.name)}>{c.name} · {TYPE_LABEL[c.type]}</option>)}
      </select>
    );
    if (f.kind === "fields") {
      const picked = v ? v.split(",").map(s => s.trim()).filter(Boolean) : [];
      return (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
          {fieldsOf(f.type).map(c => {
            const ref = fieldRef(c.name), on = picked.includes(ref);
            return <button key={c.name} type="button" onClick={() => set(f.key, (on ? picked.filter(x => x !== ref) : [...picked, ref]).join(", "))} style={{
              padding: "3px 8px", borderRadius: 999, fontSize: 11, cursor: "pointer", fontFamily: mono,
              border: `1px solid ${on ? NAVY : "#CBD5E1"}`, background: on ? NAVY : "#fff", color: on ? "#fff" : "#475569",
            }}>{c.name}</button>;
          })}
          {!fieldsOf(f.type).length && <span style={{ fontSize: 11, color: MUTED }}>Tidak ada field {TYPE_LABEL[f.type] || ""} di tabel ini.</span>}
        </div>
      );
    }
    if (f.kind === "select") return <select value={v || f.options[0]} onChange={e => set(f.key, e.target.value)} style={input} aria-label={f.text}>{f.options.map(o => <option key={o}>{o}</option>)}</select>;
    if (f.kind === "table") return (
      <select value={v} onChange={e => set(f.key, e.target.value)} style={input} aria-label={f.text}>
        <option value="">pilih tabel</option>
        {tables.filter(t => !table || t.name !== table.name).map(t => <option key={t.name}>{t.name}</option>)}
      </select>
    );
    return <input value={v} onChange={e => set(f.key, e.target.value)} placeholder={f.placeholder || ""} type={f.kind === "date" ? "date" : f.kind === "number" ? "number" : "text"}
      step="any" spellCheck={false} aria-label={f.text} style={{ ...input, fontFamily: f.kind === "expr" ? mono : input.fontFamily }} />;
  };

  return (
    <div style={card}>
      <div style={{ fontFamily: mono, fontSize: 10, letterSpacing: 2, color: "#94A3B8", marginBottom: 10 }}>PERINTAH</div>
      <select value={op} onChange={e => { setOp(e.target.value); setValues({}); setTo(""); }} style={{ ...input, fontWeight: 700, marginBottom: 6 }} aria-label="Jenis perintah">
        {COMMANDS.map(c => <option key={c.op} value={c.op}>{c.label}</option>)}
      </select>
      <div style={{ fontSize: 12, color: MUTED, marginBottom: 12 }}>{def.hint}</div>
      {def.fields.map(f => <div key={f.key} style={{ marginBottom: 10 }}><span style={label}>{f.text.toUpperCase()}</span>{control(f)}</div>)}
      {!def.noTo && <div style={{ marginBottom: 10 }}><span style={label}>NAMA TABEL HASIL (OPSIONAL)</span><input value={to} onChange={e => setTo(e.target.value)} placeholder="otomatis" spellCheck={false} style={{ ...input, fontFamily: mono }} aria-label="Nama tabel hasil" /></div>}
      <div style={{ fontFamily: mono, fontSize: 11, background: "#F8FAFC", border: `1px dashed ${LINE}`, padding: "8px 10px", borderRadius: 3, color: "#334155", marginBottom: 10, wordBreak: "break-word" }}>{line || "…"}</div>
      <button onClick={() => onRun(line)} disabled={!table || missing || !line} style={{ ...btn(true), opacity: !table || missing ? 0.5 : 1, width: "100%" }}>JALANKAN</button>
      {!table && <div style={{ fontSize: 11, color: "#B45309", marginTop: 8 }}>Impor data atau muat data contoh dulu.</div>}
    </div>
  );
}

function TableView({ table, onRetype, onExport }) {
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(table.rows.length / PAGE));
  const p = Math.min(page, pages - 1);
  const rows = table.rows.slice(p * PAGE, p * PAGE + PAGE);
  const imported = table.meta.source === "impor";
  return (
    <div style={{ ...card, padding: 0, overflow: "hidden" }}>
      <div style={{ padding: "14px 16px", borderBottom: `1px solid ${LINE}`, display: "flex", justifyContent: "space-between", gap: 12, alignItems: "flex-start", flexWrap: "wrap" }}>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontFamily: serif, fontSize: 18, fontWeight: 700, color: NAVY }}>{table.name} <span style={{ fontFamily: mono, fontSize: 11, color: MUTED, fontWeight: 400 }}>{table.rows.length.toLocaleString("id-ID")} baris · {table.columns.length} kolom</span></div>
          <div style={{ fontSize: 11, color: MUTED, marginTop: 4, fontFamily: mono, wordBreak: "break-word" }}>
            {imported ? `Impor: ${table.meta.file || "-"}${table.meta.sha256 ? ` · SHA-256 ${table.meta.sha256.slice(0, 16)}…` : ""}` : `${table.meta.command || ""}${table.meta.rowsIn !== undefined ? ` · dari ${table.meta.source} (${table.meta.rowsIn.toLocaleString("id-ID")} baris)` : ""}`}
          </div>
          {table.meta.note && <div style={{ fontSize: 13, color: "#1E293B", marginTop: 8, lineHeight: 1.6, background: "#FFFBEB", borderLeft: `3px solid ${GOLD}`, padding: "8px 10px" }}>{table.meta.note}</div>}
        </div>
        <button onClick={onExport} style={btn(false, true)}>EKSPOR CSV</button>
      </div>
      <div style={{ overflowX: "auto", maxHeight: 460, overflowY: "auto" }}>
        <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 12 }}>
          <thead>
            <tr>
              <th style={{ position: "sticky", top: 0, background: "#F1F5F9", padding: "6px 8px", fontFamily: mono, fontSize: 10, color: "#94A3B8", textAlign: "right", borderBottom: `1px solid ${LINE}` }}>#</th>
              {table.columns.map((c, i) => (
                <th key={c.name} style={{ position: "sticky", top: 0, background: "#F1F5F9", padding: "6px 10px", textAlign: c.type === "number" ? "right" : "left", borderBottom: `1px solid ${LINE}`, whiteSpace: "nowrap", verticalAlign: "top" }}>
                  <div style={{ fontFamily: mono, fontSize: 11, color: NAVY }} title={c.label}>{c.name}</div>
                  {imported && onRetype ? (
                    <select value={c.type} onChange={e => onRetype(i, e.target.value)} aria-label={`Tipe kolom ${c.name}`} style={{ fontSize: 10, border: "none", background: "transparent", color: c.invalid ? "#B45309" : MUTED, fontFamily: mono, padding: 0, cursor: "pointer" }}>
                      {Object.entries(TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                  ) : <div style={{ fontSize: 10, color: MUTED, fontFamily: mono }}>{TYPE_LABEL[c.type]}</div>}
                  {c.invalid > 0 && <div style={{ fontSize: 10, color: "#B45309" }} title={(c.invalidSamples || []).join("\n")}>{c.invalid} tidak valid</div>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={p * PAGE + i} style={{ background: i % 2 ? "#FAFAFA" : "#fff" }}>
                <td style={{ padding: "5px 8px", fontFamily: mono, fontSize: 10, color: "#94A3B8", textAlign: "right" }}>{p * PAGE + i + 1}</td>
                {r.map((v, c) => <td key={c} style={{ padding: "5px 10px", textAlign: table.columns[c].type === "number" ? "right" : "left", fontFamily: table.columns[c].type === "number" ? mono : "inherit", whiteSpace: "nowrap", maxWidth: 320, overflow: "hidden", textOverflow: "ellipsis", color: v === null ? "#CBD5E1" : "#1E293B" }}>{v === null ? "·" : fmtCell(v, table.columns[c].type)}</td>)}
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={table.columns.length + 1} style={{ padding: 24, textAlign: "center", color: MUTED }}>Tidak ada baris. Untuk uji pengecualian, ini berarti tidak ada temuan.</td></tr>}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <div style={{ padding: "8px 16px", borderTop: `1px solid ${LINE}`, display: "flex", gap: 8, alignItems: "center", fontSize: 11, color: MUTED, fontFamily: mono }}>
          <button onClick={() => setPage(Math.max(0, p - 1))} disabled={p === 0} style={btn(false, true)}>‹</button>
          baris {(p * PAGE + 1).toLocaleString("id-ID")} - {Math.min(table.rows.length, (p + 1) * PAGE).toLocaleString("id-ID")}
          <button onClick={() => setPage(Math.min(pages - 1, p + 1))} disabled={p >= pages - 1} style={btn(false, true)}>›</button>
        </div>
      )}
    </div>
  );
}

function MacroPanel({ macros, setMacros, log, onRunMacro, notify }) {
  const [editing, setEditing] = useState(null);      // {id, name, script}
  const [running, setRunning] = useState(null);      // {macro, params: [...], values: {}}
  const fileRef = useRef(null);
  const all = [...BUILTIN_MACROS, ...macros];
  const sessionScript = log.filter(l => l.ok && !l.importNote).map(l => l.text).join("\n");

  const persist = list => { setMacros(list); if (!saveMacros(list)) notify("Macro tidak tersimpan: penyimpanan browser penuh atau diblokir."); };
  const saveEdit = () => {
    const name = editing.name.trim();
    if (!name) return notify("Beri nama macro.");
    try { parseScript(editing.script); } catch (e) { return notify(e.message); }
    const item = { id: editing.id || `m-${Date.now()}`, name: name.slice(0, 80), script: editing.script };
    persist(editing.id ? macros.map(m => (m.id === editing.id ? item : m)) : [...macros, item]);
    setEditing(null);
  };
  const start = macro => {
    let parsed;
    try { parsed = parseScript(macro.script); } catch (e) { return notify(e.message); }
    if (!parsed.params.length) return onRunMacro(macro, {});
    setRunning({ macro, params: parsed.params, values: Object.fromEntries(parsed.params.map(p => [p.name, String(p.value)])) });
  };
  const importFile = async e => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > MAX_SCRIPT_BYTES) return notify("Berkas macro terlalu besar (batas 200 KB).");
    const script = await file.text();
    try { parseScript(script); } catch (err) { return notify(`Macro tidak valid. ${err.message}`); }
    setEditing({ id: null, name: file.name.replace(/\.[^.]+$/, ""), script });       // ditinjau dulu, tidak langsung dijalankan
  };

  return (
    <div style={card}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
        <div style={{ fontFamily: mono, fontSize: 10, letterSpacing: 2, color: "#94A3B8" }}>MACRO</div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button onClick={() => setEditing({ id: null, name: "", script: sessionScript })} disabled={!sessionScript} style={{ ...btn(false, true), opacity: sessionScript ? 1 : 0.5 }} title="Simpan semua perintah sukses di Log sebagai macro">REKAM DARI LOG</button>
          <button onClick={() => setEditing({ id: null, name: "", script: "COMMENT Macro baru\nOPEN nama_tabel\n" })} style={btn(false, true)}>BARU</button>
          <button onClick={() => fileRef.current?.click()} style={btn(false, true)}>IMPOR .DWMACRO</button>
          <input ref={fileRef} type="file" accept=".dwmacro,.txt" onChange={importFile} style={{ display: "none" }} />
        </div>
      </div>
      {all.map(m => (
        <div key={m.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 0", borderTop: `1px solid ${LINE}`, flexWrap: "wrap" }}>
          <div style={{ flex: 1, minWidth: 160 }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: NAVY }}>{m.name}{m.builtin && <span style={{ fontFamily: mono, fontSize: 9, color: GOLD, marginLeft: 8, letterSpacing: 1 }}>BAWAAN</span>}</div>
            <div style={{ fontSize: 11, color: MUTED, fontFamily: mono }}>{m.script.split("\n").filter(l => l.trim() && !/^\s*(COMMENT|PARAM)/i.test(l)).length} perintah{m.needs ? ` · butuh tabel: ${m.needs.join(", ")}` : ""}</div>
          </div>
          <button onClick={() => start(m)} style={btn(true, true)}>JALANKAN</button>
          <button onClick={() => setEditing(m.builtin ? { id: null, name: `${m.name} (salinan)`, script: m.script } : { ...m })} style={btn(false, true)}>{m.builtin ? "SALIN & SUNTING" : "SUNTING"}</button>
          <button onClick={() => download(`${m.name.replace(/[^\w\- ]+/g, "").trim() || "macro"}.dwmacro`, m.script)} style={btn(false, true)}>EKSPOR</button>
          {!m.builtin && <button onClick={() => { if (confirm(`Hapus macro "${m.name}"?`)) persist(macros.filter(x => x.id !== m.id)); }} style={{ ...btn(false, true), color: "#B91C1C" }}>HAPUS</button>}
        </div>
      ))}
      <div style={{ fontSize: 11, color: MUTED, marginTop: 10, lineHeight: 1.6 }}>
        Macro tersimpan di browser ini saja. Hindari menulis data rahasia (nama, nomor rekening) di dalam skrip; pakai PARAM untuk nilai yang berubah tiap periode.
      </div>

      {running && (
        <div style={{ marginTop: 12, padding: 12, background: "#F8FAFC", border: `1px solid ${LINE}`, borderRadius: 3 }}>
          <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Parameter untuk "{running.macro.name}"</div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 10 }}>
            {running.params.map(p => (
              <div key={p.name}><span style={label}>{p.name.toUpperCase()}</span>
                <input type={p.type === "date" ? "date" : p.type === "num" ? "number" : "text"} step="any" value={running.values[p.name]} aria-label={p.name}
                  onChange={e => setRunning({ ...running, values: { ...running.values, [p.name]: e.target.value } })} style={input} /></div>
            ))}
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
            <button onClick={() => { onRunMacro(running.macro, running.values); setRunning(null); }} style={btn(true, true)}>JALANKAN</button>
            <button onClick={() => setRunning(null)} style={btn(false, true)}>BATAL</button>
          </div>
        </div>
      )}
      {editing && (
        <div style={{ marginTop: 12, padding: 12, background: "#F8FAFC", border: `1px solid ${LINE}`, borderRadius: 3 }}>
          <span style={label}>NAMA MACRO</span>
          <input value={editing.name} onChange={e => setEditing({ ...editing, name: e.target.value })} style={{ ...input, marginBottom: 8 }} aria-label="Nama macro" />
          <span style={label}>SKRIP (SATU PERINTAH PER BARIS)</span>
          <textarea value={editing.script} onChange={e => setEditing({ ...editing, script: e.target.value })} rows={12} spellCheck={false} aria-label="Skrip macro"
            style={{ ...input, fontFamily: mono, fontSize: 12, lineHeight: 1.6, resize: "vertical" }} />
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <button onClick={saveEdit} style={btn(true, true)}>SIMPAN</button>
            <button onClick={() => setEditing(null)} style={btn(false, true)}>BATAL</button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function DataAnalyticsTab() {
  const [ws, setWs] = useState(createWorkspace);
  const [view, setView] = useState(null);
  const [log, setLog] = useState([]);
  const [macros, setMacros] = useState(loadMacros);
  const [message, setMessage] = useState(null);
  const [busy, setBusy] = useState(false);
  const [cli, setCli] = useState("");
  const [panel, setPanel] = useState("perintah");
  const fileRef = useRef(null);

  const tables = useMemo(() => [...ws.tables.values()], [ws]);
  const active = ws.current ? ws.tables.get(ws.current) : null;
  const shown = (view && ws.tables.get(view)) || active;
  const notify = text => setMessage(text);

  const register = (table, note) => {
    setWs(prev => ({ ...addTable(prev, table), current: table.name }));
    setView(table.name);
    setLog(prev => [...prev, { line: 0, text: `COMMENT ${note}`, ok: true, message: "", at: new Date().toISOString(), importNote: true }]);
  };

  const importFiles = async e => {
    const files = [...(e.target.files || [])];
    e.target.value = "";
    setBusy(true); setMessage(null);
    let taken = new Set(ws.tables.keys());
    for (const file of files) {
      try {
        if (file.size > MAX_FILE) throw new Error("berkas lebih dari 100 MB");
        const buffer = await file.arrayBuffer();
        const isXlsx = /\.xlsx$/i.test(file.name);
        if (/\.xls$/i.test(file.name)) throw new Error("format .xls lama belum didukung; simpan ulang sebagai .xlsx atau .csv");
        const parsed = isXlsx ? await readXLSX(buffer) : parseCSV(decodeText(buffer));
        if (!parsed.headers.length) throw new Error("berkas kosong");
        const name = tableNameFrom(file.name, taken);
        taken.add(name);
        const hash = await sha256(buffer);
        const table = buildTable(name, parsed.headers, parsed.rows, { file: file.name, bytes: file.size, sha256: hash, sheet: parsed.sheet });
        register(table, `IMPOR ${file.name} sebagai ${name}: ${table.rows.length} baris, ${table.columns.length} kolom, ${file.size} byte${hash ? `, SHA-256 ${hash}` : ""}${parsed.sheet ? `, lembar "${parsed.sheet}"` : ""}`);
        if (parsed.sheetNames?.length > 1) notify(`${file.name}: hanya lembar pertama ("${parsed.sheet}") yang dibaca dari ${parsed.sheetNames.length} lembar.`);
      } catch (err) {
        notify(`Gagal mengimpor ${file.name}: ${err.message}`);
      }
    }
    setBusy(false);
  };

  const loadSample = () => {
    const { pengadaan, vendor } = sampleProcurement();
    const piutang = sampleReceivables();
    let next = ws;
    for (const t of [vendor, piutang, pengadaan]) next = addTable(next, t);
    setWs({ ...next, current: "pengadaan" });
    setView("pengadaan");
    setLog(prev => [...prev, { line: 0, text: "COMMENT Data contoh sintetis dimuat: pengadaan (600), vendor (12), piutang (180)", ok: true, message: "", at: new Date().toISOString(), importNote: true }]);
    notify("Data contoh dimuat. Coba macro \"Uji Pengadaan\" di tab MACRO: ada 9 jenis anomali yang sengaja ditanam.");
  };

  const execute = (script, params) => {
    setMessage(null);
    const r = runScript(script, ws, { params });
    setWs(r.ws);
    setLog(prev => [...prev, ...r.log]);
    const last = [...r.log].reverse().find(l => l.ok && l.output);
    if (last) setView(last.output);
    if (r.error) notify(`Baris ${r.error.line}: ${r.error.message}`);
    return r;
  };

  const runLine = line => { execute(line); };

  const retype = (index, type) => {
    const t = shown;
    if (!t?.raw) return;
    try {
      const types = t.columns.map((c, i) => (i === index ? type : c.type));
      const rebuilt = buildTable(t.name, t.raw.headers, t.raw.rows, { ...t.meta }, types);
      setWs(prev => ({ ...prev, tables: new Map(prev.tables).set(t.name, rebuilt) }));
      setLog(prev => [...prev, { line: 0, text: `COMMENT Tipe kolom ${t.columns[index].name} di ${t.name} diubah menjadi ${TYPE_LABEL[type]}`, ok: true, message: "", at: new Date().toISOString(), importNote: true }]);
    } catch (err) { notify(err.message); }
  };

  const removeTable = name => {
    setWs(prev => { const m = new Map(prev.tables); m.delete(name); return { tables: m, current: prev.current === name ? (m.keys().next().value ?? null) : prev.current }; });
    if (view === name) setView(null);
  };

  const exportLog = () => download(`dawwin-log-analitik-${new Date().toISOString().slice(0, 10)}.txt`,
    ["LOG ANALITIK DATA - DAWWIN", `Diekspor: ${new Date().toISOString()}`, "",
      ...log.map(l => `[${l.at}] ${l.ok ? "OK   " : "GAGAL"} ${l.text}${l.message ? `\n        -> ${l.message}` : ""}${l.rowsOut !== undefined ? `\n        -> ${l.rowsIn ?? "-"} baris masuk, ${l.rowsOut} baris keluar, tabel ${l.output}` : ""}`)].join("\r\n"));

  const tabBtn = (id, text) => (
    <button onClick={() => setPanel(id)} style={{ padding: "8px 14px", border: "none", borderBottom: `2px solid ${panel === id ? GOLD : "transparent"}`, background: "none", cursor: "pointer", fontFamily: mono, fontSize: 11, fontWeight: 700, letterSpacing: 1, color: panel === id ? NAVY : "#94A3B8" }}>{text}</button>
  );

  return (
    <div>
      <div style={{ display: "flex", alignItems: "baseline", gap: 12, flexWrap: "wrap" }}>
        <h1 style={{ fontFamily: serif, fontSize: 26, margin: 0, color: NAVY }}>Data Analytics</h1>
        <span style={{ fontFamily: mono, fontSize: 10, letterSpacing: 2, background: NAVY, color: "#fff", padding: "3px 8px", borderRadius: 3 }}>TAHLIL · تحليل</span>
      </div>
      <p style={{ color: "#475569", fontSize: 14, margin: "6px 0 16px", lineHeight: 1.6 }}>
        Uji data transaksi ala IDEA/ACL: duplikat, celah nomor, Benford, stratifikasi, aging, sampling, pencocokan antartabel, dan macro yang bisa dijalankan ulang.
        Data Anda diproses di browser ini dan tidak dikirim ke server.
      </p>

      <div style={{ ...card, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }}>
        <button onClick={() => fileRef.current?.click()} disabled={busy} style={btn(true)}>{busy ? "MEMBACA..." : "IMPOR CSV / XLSX"}</button>
        <input ref={fileRef} type="file" accept=".csv,.txt,.tsv,.xlsx" multiple onChange={importFiles} style={{ display: "none" }} />
        <button onClick={loadSample} style={btn(false)}>MUAT DATA CONTOH</button>
        <div style={{ flex: 1 }} />
        {tables.map(t => (
          <span key={t.name} style={{ display: "inline-flex", alignItems: "center", borderRadius: 999, border: `1px solid ${t.name === ws.current ? NAVY : "#CBD5E1"}`, background: shown?.name === t.name ? "#F1F5F9" : "#fff", overflow: "hidden" }}>
            <button onClick={() => { setView(t.name); if (t.meta.source === "impor") execute(`OPEN ${t.name}`); }} title={t.meta.source === "impor" ? "Lihat dan jadikan tabel aktif" : "Lihat hasil"} style={{ border: "none", background: "none", cursor: "pointer", padding: "4px 4px 4px 10px", fontFamily: mono, fontSize: 11, color: NAVY, fontWeight: t.name === ws.current ? 700 : 400 }}>
              {t.name === ws.current ? "● " : ""}{t.name} <span style={{ color: "#94A3B8" }}>{t.rows.length.toLocaleString("id-ID")}</span>
            </button>
            {t.name !== ws.current && shown?.name === t.name && t.meta.source !== "impor" && <button onClick={() => execute(`OPEN ${t.name}`)} title="Jadikan tabel aktif" style={{ border: "none", background: "none", cursor: "pointer", fontSize: 10, color: MUTED, fontFamily: mono }}>aktifkan</button>}
            <button onClick={() => removeTable(t.name)} aria-label={`Tutup tabel ${t.name}`} style={{ border: "none", background: "none", cursor: "pointer", padding: "4px 8px 4px 2px", color: "#94A3B8", fontSize: 12 }}>×</button>
          </span>
        ))}
      </div>

      {message && <div role="alert" style={{ background: "#FEF3C7", border: "1px solid #FCD34D", color: "#78350F", padding: "10px 12px", borderRadius: 3, fontSize: 13, marginBottom: 12, display: "flex", justifyContent: "space-between", gap: 12 }}>
        <span>{message}</span><button onClick={() => setMessage(null)} aria-label="Tutup pesan" style={{ border: "none", background: "none", cursor: "pointer", color: "#78350F" }}>×</button></div>}

      <div style={{ display: "flex", borderBottom: `1px solid ${LINE}`, marginBottom: 12 }}>
        {tabBtn("perintah", "PERINTAH")}{tabBtn("macro", `MACRO (${BUILTIN_MACROS.length + macros.length})`)}{tabBtn("log", `LOG (${log.length})`)}
      </div>

      <div style={{ display: "grid", gridTemplateColumns: panel === "perintah" ? "minmax(260px, 320px) minmax(0, 1fr)" : "minmax(0, 1fr)", gap: 16, alignItems: "start" }}>
        {panel === "perintah" && (
          <div>
            <CommandForm key={active?.name || "none"} table={active} tables={tables} onRun={runLine} />
            <div style={{ ...card, marginTop: 12 }}>
              <span style={label}>BARIS PERINTAH</span>
              <form onSubmit={e => { e.preventDefault(); if (cli.trim()) { const r = execute(cli); if (!r.error) setCli(""); } }} style={{ display: "flex", gap: 6 }}>
                <input value={cli} onChange={e => setCli(e.target.value)} placeholder="DUPLICATES ON no_faktur TO ganda" spellCheck={false} aria-label="Baris perintah" style={{ ...input, fontFamily: mono }} />
                <button type="submit" style={btn(true, true)}>↵</button>
              </form>
              <div style={{ fontSize: 11, color: MUTED, marginTop: 6 }}>Tabel aktif: <b style={{ fontFamily: mono }}>{ws.current || "-"}</b>. Ganti dengan <span style={{ fontFamily: mono }}>OPEN nama</span>.</div>
            </div>
          </div>
        )}
        <div style={{ minWidth: 0 }}>
          {panel === "macro" && <div style={{ marginBottom: 16 }}><MacroPanel macros={macros} setMacros={setMacros} log={log} notify={notify}
            onRunMacro={(m, params) => { const r = execute(m.script, params); const made = r.log.filter(l => l.output).length; notify(r.error ? `Macro "${m.name}" berhenti di baris ${r.error.line}: ${r.error.message}` : `Macro "${m.name}" selesai: ${made} tabel hasil. Lihat rinciannya di tab LOG.`); }} /></div>}
          {panel === "log" && (
            <div style={{ ...card, marginBottom: 16 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8, gap: 8, flexWrap: "wrap" }}>
                <div style={{ fontFamily: mono, fontSize: 10, letterSpacing: 2, color: "#94A3B8" }}>LOG SESI (JEJAK AUDIT)</div>
                <div style={{ display: "flex", gap: 6 }}>
                  <button onClick={exportLog} disabled={!log.length} style={btn(false, true)}>EKSPOR LOG</button>
                  <button onClick={() => { if (confirm("Kosongkan log sesi?")) setLog([]); }} disabled={!log.length} style={btn(false, true)}>KOSONGKAN</button>
                </div>
              </div>
              {!log.length && <div style={{ fontSize: 13, color: MUTED }}>Belum ada perintah. Setiap perintah yang Anda jalankan tercatat di sini dan bisa direkam menjadi macro.</div>}
              <div style={{ maxHeight: 360, overflowY: "auto" }}>
                {log.map((l, i) => (
                  <div key={i} style={{ padding: "6px 0", borderTop: i ? `1px solid ${LINE}` : "none", fontSize: 12 }}>
                    <div style={{ fontFamily: mono, color: l.ok ? "#0F172A" : "#B91C1C", wordBreak: "break-word" }}><span style={{ color: l.ok ? "#059669" : "#DC2626" }}>{l.ok ? "✓" : "✗"}</span> {l.text}</div>
                    {(l.message || l.output) && <div style={{ color: MUTED, marginLeft: 16, marginTop: 2 }}>
                      {l.output && <button onClick={() => setView(l.output)} style={{ border: "none", background: "none", padding: 0, cursor: "pointer", color: "#1D4ED8", fontFamily: mono, fontSize: 11, marginRight: 8 }}>{l.output} ({l.rowsOut?.toLocaleString("id-ID")} baris)</button>}
                      {l.message}
                    </div>}
                  </div>
                ))}
              </div>
            </div>
          )}
          {shown ? <TableView key={shown.name + shown.rows.length} table={shown} onRetype={retype} onExport={() => download(`${shown.name}.csv`, toCSV(shown), "text/csv")} />
            : <div style={{ ...card, textAlign: "center", padding: 40, color: MUTED }}>
                <div style={{ fontFamily: serif, fontSize: 18, color: NAVY, marginBottom: 6 }}>Belum ada data</div>
                Impor berkas CSV atau XLSX, atau muat data contoh untuk mencoba.
              </div>}
        </div>
      </div>
    </div>
  );
}
