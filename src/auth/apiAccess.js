// Teks bantu untuk panel API & MCP (spec 005). Murni, supaya bisa diuji.

export const API_BASE = "https://dawwin.mshadianto.id/api/v1";
export const MCP_URL = "https://dawwin.mshadianto.id/mcp";
export const API_PLANS = ["professional", "enterprise"];
export const EXPIRY_CHOICES = [
  { days: 90, label: "90 hari" }, { days: 30, label: "30 hari" }, { days: 365, label: "1 tahun" }, { days: null, label: "Tanpa batas" },
];

export const canManageKeys = role => role === "owner" || role === "admin";

/** Paket dan masa aktif tenant mengizinkan API? (Server tetap memeriksa ulang di setiap permintaan.) */
export function planAllowsApi(tenant, now = Date.now()) {
  if (!tenant || !API_PLANS.includes(tenant.plan)) return false;
  return !tenant.active_until || Date.parse(tenant.active_until) > now;
}

export function keyStatus(key, now = Date.now()) {
  if (key.revoked_at) return { code: "revoked", label: "Dicabut" };
  if (key.expires_at && Date.parse(key.expires_at) <= now) return { code: "expired", label: "Kedaluwarsa" };
  return { code: "active", label: "Aktif" };
}

export const curlExample = key => `curl -H "Authorization: Bearer ${key}" ${API_BASE}/reports`;

/** Blok konfigurasi untuk klien MCP yang mendukung server HTTP ber-header (Claude Code, Cursor, VS Code, dll). */
export function mcpConfig(key) {
  return JSON.stringify({ mcpServers: { dawwin: { type: "http", url: MCP_URL, headers: { Authorization: `Bearer ${key}` } } } }, null, 2);
}
export const claudeCodeCommand = key => `claude mcp add --transport http dawwin ${MCP_URL} --header "Authorization: Bearer ${key}"`;

const DATE = new Intl.DateTimeFormat("id-ID", { day: "2-digit", month: "short", year: "numeric" });
export const shortDate = iso => (iso ? DATE.format(new Date(iso)) : "-");
