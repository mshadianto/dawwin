import { useState } from "react";
import { useLicense } from "./LicenseContext";
import { PLAN_LABELS, SUBSCRIBE_URL, requiredPlanFor } from "./plans";

const mono = "'JetBrains Mono', monospace";

function fmtDate(iso) {
  if (!iso) return "-";
  try {
    return new Date(iso).toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric" });
  } catch {
    return iso.slice(0, 10);
  }
}

function subscribeHref(plan) {
  return `${SUBSCRIBE_URL}?plan=${encodeURIComponent(plan)}`;
}

function ActivateForm({ compact = false, onDone }) {
  const { activate } = useLicense();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  const submit = async e => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const r = await activate(key);
    setBusy(false);
    if (r.ok) { setKey(""); onDone?.(); } else setMsg(r.message);
  };

  return (
    <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <input
        value={key}
        onChange={e => setKey(e.target.value)}
        placeholder="DWN-XXXX-XXXX-XXXX"
        aria-label="Kunci lisensi"
        autoComplete="off"
        spellCheck={false}
        style={{
          padding: compact ? "7px 9px" : "10px 12px", borderRadius: 3, fontFamily: mono,
          fontSize: compact ? 11 : 13, letterSpacing: 1, textTransform: "uppercase",
          border: compact ? "1px solid #334155" : "1px solid #CBD5E1",
          background: compact ? "#0B1220" : "#fff", color: compact ? "#F8FAFC" : "#0F172A",
        }}
      />
      <button type="submit" disabled={busy || !key.trim()} style={{
        padding: compact ? "7px 10px" : "10px 14px", borderRadius: 3, border: "none", cursor: "pointer",
        background: "#C9A84C", color: "#0F172A", fontWeight: 700, fontSize: compact ? 10 : 12,
        fontFamily: mono, letterSpacing: 0.5, opacity: busy || !key.trim() ? 0.6 : 1,
      }}>{busy ? "MEMERIKSA..." : "AKTIFKAN"}</button>
      {msg && <div role="alert" style={{ fontSize: compact ? 10 : 12, color: compact ? "#FCA5A5" : "#B91C1C", lineHeight: 1.5 }}>{msg}</div>}
    </form>
  );
}

/** Blok kecil di footer sidebar: paket aktif + aktivasi kunci. */
export function LicenseBadge() {
  const { plan, license, clear } = useLicense();
  const [open, setOpen] = useState(false);
  const expired = license && plan === "starter" && license.plan !== "starter";

  return (
    <div style={{ marginBottom: 10, padding: "10px", border: "1px solid #1E293B", borderRadius: 3, background: "#0B1220" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
        <span style={{ fontFamily: mono, fontSize: 9, letterSpacing: 1.5, color: "#64748B" }}>PAKET</span>
        <span style={{
          fontFamily: mono, fontSize: 10, fontWeight: 700, letterSpacing: 1,
          color: plan === "starter" ? "#94A3B8" : "#C9A84C",
        }}>{PLAN_LABELS[plan].toUpperCase()}</span>
      </div>
      {license && plan !== "starter" && (
        <div style={{ fontSize: 9, color: "#64748B", marginTop: 4, fontFamily: mono }}>s.d. {fmtDate(license.validUntil)}</div>
      )}
      {expired && (
        <div style={{ fontSize: 10, color: "#FCD34D", marginTop: 4, lineHeight: 1.4 }}>
          Lisensi {license.key} berakhir {fmtDate(license.validUntil)}.{" "}
          <a href={subscribeHref(license.plan)} target="_blank" rel="noopener noreferrer" style={{ color: "#C9A84C" }}>Perpanjang</a>
        </div>
      )}
      {plan === "starter" && !open && (
        <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
          <a href={subscribeHref("professional")} target="_blank" rel="noopener noreferrer" style={{
            flex: 1, textAlign: "center", padding: "6px 8px", borderRadius: 3, background: "#C9A84C", color: "#0F172A",
            fontSize: 9, fontWeight: 700, fontFamily: mono, letterSpacing: 0.5, textDecoration: "none",
          }}>UPGRADE</a>
          <button onClick={() => setOpen(true)} style={{
            flex: 1, padding: "6px 8px", borderRadius: 3, border: "1px solid #334155", background: "transparent",
            color: "#CBD5E1", fontSize: 9, fontWeight: 700, fontFamily: mono, letterSpacing: 0.5, cursor: "pointer",
          }}>PUNYA KUNCI</button>
        </div>
      )}
      {open && <div style={{ marginTop: 8 }}><ActivateForm compact onDone={() => setOpen(false)} /></div>}
      {license && plan !== "starter" && (
        <button onClick={() => { if (confirm("Lepas lisensi dari browser ini?")) clear(); }} style={{
          marginTop: 6, background: "none", border: "none", color: "#475569", fontSize: 9,
          fontFamily: mono, cursor: "pointer", padding: 0,
        }}>lepas lisensi</button>
      )}
    </div>
  );
}

/** Pengganti isi tab yang berada di luar paket aktif. */
export function UpgradePanel({ tabId, tabLabel }) {
  const need = requiredPlanFor(tabId);
  const price = need === "enterprise" ? "Rp 1.499.000" : "Rp 499.000";
  return (
    <div style={{ maxWidth: 560, margin: "48px auto", background: "#fff", border: "1px solid #E2E8F0", borderTop: "3px solid #C9A84C", borderRadius: 3, padding: "32px 28px" }}>
      <div style={{ fontFamily: mono, fontSize: 10, letterSpacing: 2, color: "#94A3B8" }}>FITUR {PLAN_LABELS[need].toUpperCase()}</div>
      <h2 style={{ fontFamily: "'Source Serif 4', serif", fontSize: 26, color: "#0F172A", margin: "8px 0 10px" }}>
        {tabLabel} tersedia di paket {PLAN_LABELS[need]}
      </h2>
      <p style={{ fontSize: 14, color: "#475569", lineHeight: 1.7, margin: "0 0 20px" }}>
        Berlangganan mulai {price} per bulan, bayar dengan QRIS. Kunci lisensi muncul begitu pembayaran diterima.
      </p>
      <a href={subscribeHref(need)} target="_blank" rel="noopener noreferrer" style={{
        display: "inline-block", padding: "11px 18px", borderRadius: 3, background: "#0F172A", color: "#fff",
        fontWeight: 700, fontSize: 13, textDecoration: "none", marginBottom: 24,
      }}>Berlangganan {PLAN_LABELS[need]} →</a>
      <div style={{ borderTop: "1px solid #E2E8F0", paddingTop: 18 }}>
        <div style={{ fontSize: 12, color: "#64748B", marginBottom: 8 }}>Sudah membayar? Masukkan kunci lisensi Anda:</div>
        <ActivateForm />
      </div>
    </div>
  );
}
