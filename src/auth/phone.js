// Nomor WhatsApp Indonesia -> format E.164 (+62...). Null bila tidak masuk akal.
export function normalizePhone(raw) {
  let d = String(raw || "").replace(/\D/g, "");
  if (d.startsWith("0")) d = "62" + d.slice(1);
  else if (d.startsWith("8")) d = "62" + d;
  if (!/^62\d{8,13}$/.test(d)) return null;
  return "+" + d;
}

// Pesan error GoTrue -> bahasa yang dimengerti pengguna.
export function otpErrorMessage(err) {
  const m = String(err?.message || err || "").toLowerCase();
  if (m.includes("signup") || m.includes("not found") || m.includes("otp_disabled")) return "Nomor ini belum terdaftar di DAWWIN. Hubungi tim DAWWIN untuk akses.";
  if (m.includes("expired") || m.includes("invalid") || m.includes("token")) return "Kode salah atau sudah kedaluwarsa. Minta kode baru.";
  if (m.includes("rate") || m.includes("seconds") || m.includes("frequency")) return "Tunggu sebentar sebelum meminta kode lagi.";
  if (m.includes("whatsapp")) return err.message;
  return "Kode belum bisa dikirim. Coba lagi sebentar lagi.";
}
