import { useState } from "react";
import ApiKeysPanel from "./ApiKeysPanel";
import { canManageKeys } from "./apiAccess";
import { createPortal } from "react-dom";
import { useAuth } from "./AuthContext";
import { supabase } from "../lib/supabase";
import { normalizePhone, otpErrorMessage } from "./phone";

const mono = { fontFamily: "'JetBrains Mono', monospace", letterSpacing: 0.5 };
const inputStyle = {
  width: "100%", boxSizing: "border-box", padding: "9px 10px", borderRadius: 3,
  border: "1px solid #CBD5E1", fontSize: 13, fontFamily: "'DM Sans', sans-serif", marginTop: 4,
};

function LoginDialog({ onClose }) {
  const { signIn } = useAuth();
  const [mode, setMode] = useState("wa");          // "wa" | "email"
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [phone, setPhone] = useState("");
  const [sentTo, setSentTo] = useState(null);       // nomor E.164 setelah kode dikirim
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const run = async (fn) => {
    setBusy(true);
    setError("");
    try { await fn(); } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  const submit = (e) => {
    e.preventDefault();
    if (mode === "email") return run(async () => { await signIn(email, password); onClose(); });
    if (!sentTo) {
      const e164 = normalizePhone(phone);
      if (!e164) return setError("Nomor WhatsApp belum valid. Contoh: 0812 3456 7890");
      return run(async () => {
        const { error: err } = await supabase.auth.signInWithOtp({ phone: e164, options: { shouldCreateUser: false } });
        if (err) throw new Error(otpErrorMessage(err));
        setSentTo(e164);
      });
    }
    return run(async () => {
      const { error: err } = await supabase.auth.verifyOtp({ phone: sentTo, token: code.trim(), type: "sms" });
      if (err) throw new Error(otpErrorMessage(err));
      onClose();
    });
  };

  const tab = (id, label) => (
    <button type="button" onClick={() => { setMode(id); setError(""); }} style={{
      flex: 1, padding: "7px 8px", fontSize: 11, fontWeight: 700, cursor: "pointer", ...mono,
      border: "1px solid #CBD5E1", background: mode === id ? "#0F172A" : "#fff", color: mode === id ? "#fff" : "#475569",
    }}>{label}</button>
  );
  const labelStyle = { fontSize: 11, fontWeight: 600, color: "#475569", display: "block", marginBottom: 12 };
  const submitLabel = busy ? "Memeriksa..." : mode === "email" ? "Masuk" : sentTo ? "Masuk" : "Kirim kode";

  // Portal ke body: sidebar ber-`position: sticky` membuat stacking context sendiri.
  return createPortal(
    <div role="dialog" aria-modal="true" aria-labelledby="login-title" onClick={onClose} style={{
      position: "fixed", inset: 0, background: "rgba(15,23,42,0.6)", zIndex: 1000,
      display: "flex", alignItems: "center", justifyContent: "center",
    }}>
      <form onSubmit={submit} onClick={e => e.stopPropagation()} style={{
        background: "#fff", borderRadius: 4, padding: 28, width: 340, color: "#0F172A",
        borderTop: "3px solid #C9A84C", fontFamily: "'DM Sans', sans-serif",
      }}>
        <h2 id="login-title" style={{ margin: "0 0 4px", fontFamily: "'Source Serif 4', serif", fontSize: 20 }}>Masuk ke DAWWIN</h2>
        <p style={{ margin: "0 0 14px", fontSize: 12, color: "#64748B" }}>
          Gunakan akun yang diundang oleh administrator organisasi Anda.
        </p>
        <div style={{ display: "flex", marginBottom: 16 }}>{tab("wa", "WHATSAPP")}{tab("email", "EMAIL")}</div>
        {mode === "email" ? (
          <>
            <label style={labelStyle}>
              Email
              <input type="email" required autoFocus autoComplete="username" value={email}
                onChange={e => setEmail(e.target.value)} style={inputStyle} />
            </label>
            <label style={labelStyle}>
              Kata sandi
              <input type="password" required autoComplete="current-password" value={password}
                onChange={e => setPassword(e.target.value)} style={inputStyle} />
            </label>
          </>
        ) : !sentTo ? (
          <label style={labelStyle}>
            Nomor WhatsApp
            <input type="tel" required autoFocus autoComplete="tel" inputMode="tel" placeholder="0812 3456 7890" value={phone}
              onChange={e => setPhone(e.target.value)} style={inputStyle} />
          </label>
        ) : (
          <>
            <p style={{ fontSize: 12, color: "#334155", margin: "0 0 10px" }}>
              Kode 6 digit dikirim lewat WhatsApp ke <b>{sentTo}</b>.
            </p>
            <label style={labelStyle}>
              Kode
              <input required autoFocus autoComplete="one-time-code" inputMode="numeric" maxLength={6} pattern="[0-9]{6}"
                value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ""))}
                style={{ ...inputStyle, ...mono, fontSize: 18, letterSpacing: 6, textAlign: "center" }} />
            </label>
            <button type="button" onClick={() => { setSentTo(null); setCode(""); setError(""); }} style={{
              background: "none", border: "none", padding: 0, marginBottom: 12, fontSize: 11, color: "#64748B", cursor: "pointer",
            }}>Ganti nomor / kirim ulang</button>
          </>
        )}
        {error && <div role="alert" style={{ fontSize: 12, color: "#DC2626", marginBottom: 12 }}>{error}</div>}
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <button type="button" onClick={onClose} style={{
            background: "transparent", border: "1px solid #CBD5E1", borderRadius: 3, padding: "8px 14px",
            fontSize: 12, cursor: "pointer", color: "#475569",
          }}>Batal</button>
          <button type="submit" disabled={busy} style={{
            background: "#0F172A", border: "none", borderRadius: 3, padding: "8px 18px",
            fontSize: 12, fontWeight: 700, cursor: busy ? "wait" : "pointer", color: "#fff",
          }}>{submitLabel}</button>
        </div>
      </form>
    </div>,
    document.body
  );
}

/** Ganti password akun yang sedang login (akun dari pembayaran memakai password sementara). */
function ChangePassword({ onDone }) {
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const field = {
    width: "100%", boxSizing: "border-box", padding: "6px 8px", marginTop: 6, borderRadius: 3,
    border: "1px solid #334155", background: "#0B1220", color: "#F8FAFC", fontSize: 11,
  };
  const submit = async e => {
    e.preventDefault();
    if (pw.length < 10) return setMsg("Minimal 10 karakter.");
    if (pw !== pw2) return setMsg("Kedua password tidak sama.");
    setBusy(true);
    const { error } = await supabase.auth.updateUser({ password: pw });
    setBusy(false);
    if (error) return setMsg(error.message || "Gagal mengganti password.");
    setMsg(null); setPw(""); setPw2(""); onDone();
    alert("Password berhasil diganti.");
  };
  return (
    <form onSubmit={submit} style={{ marginTop: 8 }}>
      <input type="password" autoComplete="new-password" placeholder="Password baru" value={pw} onChange={e => setPw(e.target.value)} style={field} />
      <input type="password" autoComplete="new-password" placeholder="Ulangi password" value={pw2} onChange={e => setPw2(e.target.value)} style={field} />
      {msg && <div role="alert" style={{ fontSize: 10, color: "#FCA5A5", marginTop: 6 }}>{msg}</div>}
      <button type="submit" disabled={busy} style={{
        marginTop: 6, width: "100%", padding: "6px 8px", borderRadius: 3, border: "none", background: "#C9A84C",
        color: "#0F172A", fontSize: 10, fontWeight: 700, cursor: busy ? "wait" : "pointer", ...mono,
      }}>{busy ? "MENYIMPAN..." : "SIMPAN PASSWORD"}</button>
    </form>
  );
}

/** Blok akun di kaki sidebar: status mode, tombol Masuk / Keluar. */
export default function AccountPanel() {
  const { status, user, tenant, role, signOut } = useAuth();
  const [open, setOpen] = useState(false);
  const [pwOpen, setPwOpen] = useState(false);
  const [apiOpen, setApiOpen] = useState(false);
  const button = {
    background: "#1E293B", border: "1px solid #334155", borderRadius: 3, padding: "6px 10px",
    color: "#CBD5E1", fontSize: 10, cursor: "pointer", fontWeight: 600, ...mono,
  };

  return (
    <div style={{ marginBottom: 12, paddingBottom: 12, borderBottom: "1px solid #1E293B" }}>
      {status === "tenant" ? (
        <>
          <div style={{ fontSize: 12, fontWeight: 700, color: "#F8FAFC", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {tenant.name}
          </div>
          <div style={{ fontSize: 10, color: "#64748B", marginBottom: 8, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {user.email || (user.phone ? "+" + user.phone : "")} · {role}
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <button onClick={() => setPwOpen(v => !v)} style={button}>GANTI PASSWORD</button>
            {canManageKeys(role) && <button onClick={() => setApiOpen(true)} style={button}>API &amp; MCP</button>}
            <button onClick={signOut} style={button}>KELUAR</button>
          </div>
          {pwOpen && <ChangePassword onDone={() => setPwOpen(false)} />}
        </>
      ) : (
        <>
          <div style={{ fontSize: 10, fontWeight: 700, color: "#C9A84C", marginBottom: 4, ...mono }}>
            {status === "no_tenant" ? "BELUM ADA ORGANISASI" : "MODE DEMO"}
          </div>
          <div style={{ fontSize: 10, color: "#64748B", marginBottom: 8, lineHeight: 1.4 }}>
            {status === "no_tenant"
              ? "Akun Anda belum terhubung ke organisasi. Hubungi administrator."
              : "Data contoh, tersimpan hanya di browser ini."}
          </div>
          {status === "no_tenant"
            ? <button onClick={signOut} style={button}>KELUAR</button>
            : <button onClick={() => setOpen(true)} style={{ ...button, background: "#C9A84C", borderColor: "#C9A84C", color: "#0F172A" }}>MASUK</button>}
        </>
      )}
      {open && <LoginDialog onClose={() => setOpen(false)} />}
      {apiOpen && status === "tenant" && canManageKeys(role) && <ApiKeysPanel onClose={() => setApiOpen(false)} />}
    </div>
  );
}
