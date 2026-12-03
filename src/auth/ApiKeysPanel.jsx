import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { supabase } from "../lib/supabase";
import { useAuth } from "./AuthContext";
import { SUBSCRIBE_URL } from "../license/plans";
import { API_BASE, EXPIRY_CHOICES, MCP_URL, claudeCodeCommand, curlExample, keyStatus, mcpConfig, planAllowsApi, shortDate } from "./apiAccess";

// Kelola API key untuk REST API dan server MCP (spec 005). Hanya owner/admin.
// Kunci baru hanya hidup di state komponen ini: tidak pernah masuk localStorage, dan hilang saat dialog ditutup.

const mono = { fontFamily: "'JetBrains Mono', monospace" };
const btn = primary => ({ padding: "8px 14px", borderRadius: 3, cursor: "pointer", fontSize: 11, fontWeight: 700, letterSpacing: 0.5, ...mono,
  border: primary ? "none" : "1px solid #CBD5E1", background: primary ? "#0F172A" : "#fff", color: primary ? "#fff" : "#334155" });
const field = { padding: "8px 10px", border: "1px solid #CBD5E1", borderRadius: 3, fontSize: 13, width: "100%", boxSizing: "border-box", background: "#fff", color: "#0F172A" };
const label = { fontSize: 10, fontWeight: 700, color: "#475569", letterSpacing: 0.5, display: "block", marginBottom: 4, ...mono };
const code = { ...mono, fontSize: 11, background: "#0F172A", color: "#E2E8F0", padding: 12, borderRadius: 3, whiteSpace: "pre-wrap", wordBreak: "break-all", margin: 0 };

function Copyable({ title, text }) {
  const [done, setDone] = useState(false);
  const copy = async () => { try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1500); } catch { /* pengguna bisa menyalin manual */ } };
  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
        <span style={label}>{title}</span>
        <button onClick={copy} style={{ ...btn(false), padding: "3px 8px", fontSize: 10 }}>{done ? "TERSALIN" : "SALIN"}</button>
      </div>
      <pre style={code}>{text}</pre>
    </div>
  );
}

export default function ApiKeysPanel({ onClose }) {
  const { tenant } = useAuth();
  const allowed = planAllowsApi(tenant);
  const [keys, setKeys] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [scope, setScope] = useState("read");
  const [days, setDays] = useState(90);
  const [fresh, setFresh] = useState(null);

  const load = useCallback(async () => {
    const { data, error: e } = await supabase.rpc("list_api_keys");
    if (e) setError(e.message || "Gagal memuat daftar kunci."); else setKeys(data || []);
  }, []);
  useEffect(() => { if (allowed) load(); }, [allowed, load]);

  const create = async e => {
    e.preventDefault();
    if (!name.trim()) return setError("Beri nama kunci, mis. nama aplikasi yang memakainya.");
    setBusy(true); setError(null);
    const { data, error: err } = await supabase.rpc("create_api_key", { p_name: name.trim(), p_scope: scope, p_expires_days: days });
    setBusy(false);
    if (err) return setError(err.message || "Gagal membuat kunci.");
    setFresh(data); setName(""); setScope("read");
    load();
  };
  const revoke = async key => {
    if (!confirm(`Cabut kunci "${key.name}"?\n\nAplikasi yang memakainya langsung kehilangan akses. Tindakan ini tidak bisa dibatalkan.`)) return;
    const { error: err } = await supabase.rpc("revoke_api_key", { p_id: key.id });
    if (err) setError(err.message || "Gagal mencabut kunci."); else load();
  };

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label="API dan MCP" style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,0.6)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 60, padding: 16 }}>
      <div style={{ background: "#fff", borderRadius: 4, padding: 22, width: "min(720px, 100%)", maxHeight: "92vh", overflowY: "auto", boxShadow: "0 20px 50px rgba(0,0,0,0.35)", color: "#0F172A" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
          <div>
            <div style={{ fontFamily: "'Source Serif 4', serif", fontSize: 22, fontWeight: 700 }}>API &amp; MCP</div>
            <p style={{ fontSize: 13, color: "#475569", lineHeight: 1.6, margin: "4px 0 14px" }}>
              Hubungkan data {tenant?.name} ke aplikasi lain lewat REST API, atau ke asisten AI lewat server MCP. Setiap kunci hanya membuka data organisasi ini.
            </p>
          </div>
          <button onClick={onClose} aria-label="Tutup" style={btn(false)}>TUTUP</button>
        </div>

        {!allowed ? (
          <div style={{ padding: 16, background: "#FFFBEB", border: "1px solid #FDE68A", borderRadius: 3, fontSize: 13, lineHeight: 1.6 }}>
            API dan MCP tersedia untuk paket Professional dan Enterprise yang masih aktif.{" "}
            <a href={SUBSCRIBE_URL} target="_blank" rel="noreferrer" style={{ color: "#92400E", fontWeight: 700 }}>Lihat paket</a>
          </div>
        ) : (
          <>
            {fresh && (
              <div style={{ padding: 14, background: "#F0FDF4", border: "1px solid #86EFAC", borderRadius: 3, marginBottom: 16 }}>
                <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 4 }}>Kunci "{fresh.name}" dibuat. Salin sekarang: kunci ini tidak akan ditampilkan lagi.</div>
                <p style={{ fontSize: 12, color: "#475569", margin: "0 0 10px" }}>Simpan seperti password. Jangan taruh di kode yang dibagikan atau di halaman web.</p>
                <Copyable title="API KEY" text={fresh.key} />
                <Copyable title="CONTOH REST" text={curlExample(fresh.key)} />
                <Copyable title="CLAUDE CODE" text={claudeCodeCommand(fresh.key)} />
                <Copyable title="KONFIGURASI MCP (CURSOR, VS CODE, DAN KLIEN LAIN YANG MENDUKUNG HEADER)" text={mcpConfig(fresh.key)} />
                <button onClick={() => setFresh(null)} style={btn(false)}>SUDAH SAYA SIMPAN</button>
              </div>
            )}

            <form onSubmit={create} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10, alignItems: "end", marginBottom: 8 }}>
              <label><span style={label}>NAMA KUNCI</span>
                <input value={name} onChange={e => setName(e.target.value)} maxLength={60} placeholder="mis. n8n produksi" style={field} aria-label="Nama kunci" /></label>
              <label><span style={label}>HAK</span>
                <select value={scope} onChange={e => setScope(e.target.value)} style={field} aria-label="Hak kunci">
                  <option value="read">Baca saja</option>
                  <option value="write">Baca + tulis temuan</option>
                </select></label>
              <label><span style={label}>MASA BERLAKU</span>
                <select value={days ?? ""} onChange={e => setDays(e.target.value === "" ? null : Number(e.target.value))} style={field} aria-label="Masa berlaku">
                  {EXPIRY_CHOICES.map(c => <option key={c.label} value={c.days ?? ""}>{c.label}</option>)}
                </select></label>
              <button type="submit" disabled={busy} style={{ ...btn(true), background: "#C9A84C", color: "#0F172A", height: 36 }}>{busy ? "MEMBUAT..." : "BUAT KUNCI"}</button>
            </form>
            {scope === "write" && <p style={{ fontSize: 12, color: "#92400E", margin: "0 0 8px" }}>Kunci tulis bisa menambah dan mengubah temuan penugasan audit. Berikan hanya ke integrasi yang memang perlu menulis. Setiap perubahan tercatat.</p>}
            {error && <div role="alert" style={{ fontSize: 12, color: "#B91C1C", margin: "0 0 8px" }}>{error}</div>}

            <div style={{ border: "1px solid #E2E8F0", borderRadius: 3, overflowX: "auto", margin: "12px 0 16px" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                <thead><tr style={{ background: "#F8FAFC", textAlign: "left" }}>
                  {["Nama", "Awalan", "Hak", "Dibuat", "Terakhir dipakai", "Berlaku sampai", "Status", ""].map(h => <th key={h} style={{ padding: "8px 10px", ...mono, fontSize: 10, color: "#475569" }}>{h}</th>)}
                </tr></thead>
                <tbody>
                  {keys === null && <tr><td colSpan={8} style={{ padding: 14, color: "#64748B" }}>Memuat...</td></tr>}
                  {keys?.length === 0 && <tr><td colSpan={8} style={{ padding: 14, color: "#64748B" }}>Belum ada kunci. Buat satu di atas.</td></tr>}
                  {keys?.map(k => {
                    const s = keyStatus(k);
                    return (
                      <tr key={k.id} style={{ borderTop: "1px solid #E2E8F0", opacity: s.code === "active" ? 1 : 0.55 }}>
                        <td style={{ padding: "8px 10px", fontWeight: 600 }}>{k.name}</td>
                        <td style={{ padding: "8px 10px", ...mono }}>{k.key_prefix}…</td>
                        <td style={{ padding: "8px 10px" }}>{k.scope === "write" ? "Baca + tulis" : "Baca"}</td>
                        <td style={{ padding: "8px 10px" }}>{shortDate(k.created_at)}</td>
                        <td style={{ padding: "8px 10px" }}>{k.last_used_at ? shortDate(k.last_used_at) : "Belum pernah"}</td>
                        <td style={{ padding: "8px 10px" }}>{k.expires_at ? shortDate(k.expires_at) : "Tanpa batas"}</td>
                        <td style={{ padding: "8px 10px" }}>{s.label}</td>
                        <td style={{ padding: "8px 10px", textAlign: "right" }}>{s.code === "active" && <button onClick={() => revoke(k)} style={{ ...btn(false), padding: "4px 8px", fontSize: 10, color: "#B91C1C" }}>CABUT</button>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div style={{ fontSize: 12, color: "#475569", lineHeight: 1.7 }}>
              <div><b>REST API:</b> <span style={mono}>{API_BASE}</span> dengan header <span style={mono}>Authorization: Bearer &lt;kunci&gt;</span>.</div>
              <div><b>Server MCP:</b> <span style={mono}>{MCP_URL}</span> (Streamable HTTP, header yang sama).</div>
              <div>Batas 60 permintaan per menit per kunci. Data Analytics tidak tersedia lewat API karena datanya tidak pernah meninggalkan browser Anda.</div>
              <div>Dokumentasi: <a href="https://github.com/mshadianto/dawwin/blob/main/docs/api.md" target="_blank" rel="noreferrer" style={{ color: "#0F172A", fontWeight: 700 }}>docs/api.md</a></div>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body
  );
}
