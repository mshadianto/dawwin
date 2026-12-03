import { useState } from "react";
import { findingDraft } from "../analytics/finding";

// Bagian UI Tahlil yang berdiri sendiri (spec 004): grafik hasil, dialog temuan, dialog pilih lembar.

const mono = "'JetBrains Mono', monospace";
const serif = "'Source Serif 4', serif";
const NAVY = "#0F172A", GOLD = "#C9A84C", LINE = "#E2E8F0", MUTED = "#64748B";

export const btn = (primary, small) => ({
  padding: small ? "5px 10px" : "8px 14px", borderRadius: 3, cursor: "pointer", fontFamily: mono, fontSize: small ? 10 : 11, fontWeight: 700, letterSpacing: 0.5,
  border: primary ? "none" : `1px solid ${LINE}`, background: primary ? NAVY : "#fff", color: primary ? "#fff" : "#334155", whiteSpace: "nowrap",
});
export const input = { padding: "7px 9px", border: "1px solid #CBD5E1", borderRadius: 3, fontSize: 12, fontFamily: "'DM Sans', sans-serif", width: "100%", boxSizing: "border-box", background: "#fff", color: NAVY };
export const label = { fontSize: 10, fontWeight: 700, color: "#475569", fontFamily: mono, letterSpacing: 0.5, display: "block", marginBottom: 4 };

const short = n => (Math.abs(n) >= 1e9 ? `${(n / 1e9).toLocaleString("id-ID", { maximumFractionDigits: 1 })} M` : Math.abs(n) >= 1e6 ? `${(n / 1e6).toLocaleString("id-ID", { maximumFractionDigits: 1 })} jt` : n.toLocaleString("id-ID", { maximumFractionDigits: 2 }));

/** Batang SVG untuk hasil yang membawa meta.chart. Seri kedua (bila ada) digambar sebagai penanda pembanding. */
export function ResultChart({ table }) {
  const chart = table.meta?.chart;
  if (!chart || !table.rows.length || table.rows.length > 120) return null;
  const at = name => table.columns.findIndex(c => c.name === name);
  const li = at(chart.label), si = chart.series.map(s => at(s.field));
  if (li < 0 || si.some(i => i < 0)) return null;
  const rows = table.rows.map(r => ({ label: String(r[li] ?? "(kosong)"), values: si.map(i => (typeof r[i] === "number" ? r[i] : 0)) }));
  const max = Math.max(1e-9, ...rows.flatMap(r => r.values.map(v => Math.abs(v))));
  const W = 900, H = 220, left = 8, bottom = 34, top = 16, n = rows.length;
  const slot = (W - left * 2) / n, bar = Math.max(2, Math.min(48, slot * 0.62));
  const y = v => top + (H - top - bottom) * (1 - Math.abs(v) / max);
  const everyLabel = Math.ceil(n / 14), showValues = n <= 14;
  return (
    <figure style={{ margin: 0, padding: "12px 16px 4px", borderBottom: `1px solid ${LINE}` }}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Grafik ${chart.series.map(s => s.name).join(" dan ")} per ${chart.label}`} style={{ width: "100%", height: "auto", display: "block" }}>
        <line x1={left} x2={W - left} y1={H - bottom} y2={H - bottom} stroke="#CBD5E1" />
        {rows.map((r, i) => {
          const cx = left + slot * i + slot / 2;
          return (
            <g key={i}>
              <rect x={cx - bar / 2} y={y(r.values[0])} width={bar} height={H - bottom - y(r.values[0])} fill={NAVY} opacity={0.88}><title>{`${r.label}: ${r.values[0].toLocaleString("id-ID")}`}</title></rect>
              {r.values.length > 1 && <line x1={cx - bar / 2 - 3} x2={cx + bar / 2 + 3} y1={y(r.values[1])} y2={y(r.values[1])} stroke={GOLD} strokeWidth={3}><title>{`${chart.series[1].name}: ${r.values[1].toLocaleString("id-ID")}`}</title></line>}
              {showValues && <text x={cx} y={y(r.values[0]) - 4} textAnchor="middle" fontSize={11} fontFamily={mono} fill="#334155">{short(r.values[0])}</text>}
              {i % everyLabel === 0 && <text x={cx} y={H - bottom + 14} textAnchor="middle" fontSize={10} fontFamily={mono} fill={MUTED}>{r.label.length > 16 ? `${r.label.slice(0, 15)}…` : r.label}</text>}
            </g>
          );
        })}
      </svg>
      <figcaption style={{ fontSize: 11, color: MUTED, fontFamily: mono, display: "flex", gap: 16, flexWrap: "wrap", paddingBottom: 6 }}>
        <span><span style={{ display: "inline-block", width: 10, height: 10, background: NAVY, marginRight: 6 }} />{chart.series[0].name}</span>
        {chart.series[1] && <span><span style={{ display: "inline-block", width: 14, height: 3, background: GOLD, marginRight: 6, verticalAlign: "middle" }} />{chart.series[1].name}</span>}
      </figcaption>
    </figure>
  );
}

const overlay = { position: "fixed", inset: 0, background: "rgba(15,23,42,0.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 50, padding: 16 };
const sheet = { background: "#fff", borderRadius: 4, padding: 20, width: "min(620px, 100%)", maxHeight: "90vh", overflowY: "auto", boxShadow: "0 20px 50px rgba(0,0,0,0.3)" };

/** Draf temuan yang bisa disunting. Yang tersimpan hanya teks di dialog ini, bukan isi tabel. */
export function FindingDialog({ table, synced, onSave, onClose }) {
  const [withCommand, setWithCommand] = useState(false);
  const [draft, setDraft] = useState(() => findingDraft(table));
  const toggle = on => { setWithCommand(on); setDraft(d => ({ title: d.title, condition: findingDraft(table, { includeCommand: on }).condition })); };
  return (
    <div style={overlay} role="dialog" aria-modal="true" aria-label="Jadikan temuan">
      <div style={sheet}>
        <div style={{ fontFamily: serif, fontSize: 20, fontWeight: 700, color: NAVY, marginBottom: 4 }}>Jadikan draf Temuan</div>
        <p style={{ fontSize: 13, color: "#475569", lineHeight: 1.6, margin: "0 0 12px" }}>
          Hanya teks di bawah ini yang disimpan sebagai temuan. Isi baris tabel <b>{table.name}</b> tidak ikut.
          {synced ? " Seperti temuan lain, teks ini akan disinkronkan ke server akun Anda." : " Teks ini tersimpan di browser ini."} Periksa dulu agar tidak memuat data yang tidak semestinya.
        </p>
        <span style={label}>JUDUL</span>
        <input value={draft.title} onChange={e => setDraft({ ...draft, title: e.target.value })} style={{ ...input, marginBottom: 10 }} aria-label="Judul temuan" maxLength={200} />
        <span style={label}>KONDISI</span>
        <textarea value={draft.condition} onChange={e => setDraft({ ...draft, condition: e.target.value })} rows={7} style={{ ...input, lineHeight: 1.6, resize: "vertical" }} aria-label="Kondisi temuan" maxLength={5000} />
        <label style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 12, color: "#475569", margin: "10px 0 14px", cursor: "pointer" }}>
          <input type="checkbox" checked={withCommand} onChange={e => toggle(e.target.checked)} style={{ marginTop: 2 }} />
          <span>Sertakan teks perintah. Perintah bisa memuat nilai yang Anda ketik di syarat saringan (mis. nama vendor). Mencentang ini menyusun ulang kolom Kondisi.</span>
        </label>
        <div style={{ fontSize: 12, color: MUTED, marginBottom: 14 }}>Kriteria, sebab, akibat, dan rekomendasi dilengkapi di tab Temuan.</div>
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <button onClick={onClose} style={btn(false)}>BATAL</button>
          <button onClick={() => onSave(draft)} disabled={!draft.title.trim() || !draft.condition.trim()} style={{ ...btn(true), opacity: draft.title.trim() && draft.condition.trim() ? 1 : 0.5 }}>SIMPAN SEBAGAI TEMUAN</button>
        </div>
      </div>
    </div>
  );
}

/** Pilih lembar yang diimpor dari workbook berisi lebih dari satu lembar. */
export function SheetDialog({ pick, onConfirm, onClose }) {
  const [chosen, setChosen] = useState(() => new Set([pick.names[0]]));
  const flip = name => setChosen(prev => { const next = new Set(prev); if (next.has(name)) next.delete(name); else next.add(name); return next; });
  return (
    <div style={overlay} role="dialog" aria-modal="true" aria-label="Pilih lembar">
      <div style={sheet}>
        <div style={{ fontFamily: serif, fontSize: 20, fontWeight: 700, color: NAVY, marginBottom: 4 }}>Pilih lembar</div>
        <p style={{ fontSize: 13, color: "#475569", margin: "0 0 12px", wordBreak: "break-word" }}><b>{pick.fileName}</b> berisi {pick.names.length} lembar. Tiap lembar yang dipilih menjadi satu tabel.</p>
        <div style={{ maxHeight: 280, overflowY: "auto", border: `1px solid ${LINE}`, borderRadius: 3, marginBottom: 14 }}>
          {pick.names.map(name => (
            <label key={name} style={{ display: "flex", gap: 10, alignItems: "center", padding: "8px 12px", borderBottom: `1px solid ${LINE}`, fontSize: 13, cursor: "pointer" }}>
              <input type="checkbox" checked={chosen.has(name)} onChange={() => flip(name)} />
              <span style={{ fontFamily: mono }}>{name}</span>
            </label>
          ))}
        </div>
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
          <button onClick={() => setChosen(new Set(chosen.size === pick.names.length ? [] : pick.names))} style={btn(false)}>{chosen.size === pick.names.length ? "KOSONGKAN" : "PILIH SEMUA"}</button>
          <button onClick={onClose} style={btn(false)}>BATAL</button>
          <button onClick={() => onConfirm(pick.names.filter(n => chosen.has(n)))} disabled={!chosen.size} style={{ ...btn(true), opacity: chosen.size ? 1 : 0.5 }}>IMPOR {chosen.size} LEMBAR</button>
        </div>
      </div>
    </div>
  );
}
