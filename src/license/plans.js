// Paket langganan dan aturan lisensi. Spec: docs/specs/002-lisensi-paket-berbayar.md
// Murni (tanpa React/DOM) supaya bisa diuji di Vitest.

export const PLAN_ORDER = ["starter", "professional", "enterprise"];

export const PLAN_LABELS = {
  starter: "Starter",
  professional: "Professional",
  enterprise: "Enterprise",
};

const STARTER_TABS = [
  "dashboard", "info", "coso", "findings", "observations", "actionplan",
  "timeline", "aisettings", "analytics", "risk", "data_source",
];
const PROFESSIONAL_TABS = [
  "committee", "report", "crosslha", "compare", "fraud_heatmap",
  "audit_universe", "audit_plan", "fraud", "iso31000", "roi", "dataanalytics",
];

const REQUIRED = Object.fromEntries([
  ...STARTER_TABS.map(id => [id, "starter"]),
  ...PROFESSIONAL_TABS.map(id => [id, "professional"]),
]);

export const LICENSE_API = (import.meta.env?.VITE_LICENSE_API || "https://dawwin.mshadianto.id").replace(/\/$/, "");
export const SUBSCRIBE_URL = "https://dawwin.mshadianto.id/";
export const LICENSE_STORAGE_KEY = "dawwin-license";
const RECHECK_MS = 12 * 3600 * 1000;

const rank = plan => PLAN_ORDER.indexOf(plan);

/** Paket minimum untuk sebuah tab. Tab yang belum dipetakan = enterprise (gagal tertutup). */
export function requiredPlanFor(tabId) {
  return REQUIRED[tabId] || "enterprise";
}

export function canAccess(plan, tabId) {
  return rank(plan) >= rank(requiredPlanFor(tabId));
}

function active(until, now) {
  if (until === null || until === undefined) return null;
  const t = Date.parse(until);
  return Number.isFinite(t) && t > now;
}

/** Paket efektif dari lisensi tersimpan dan (opsional) tenant Supabase. */
export function effectivePlan(license, tenant, now = Date.now()) {
  let best = "starter";
  if (license && rank(license.plan) > 0 && active(license.validUntil, now) === true) best = license.plan;
  if (tenant && rank(tenant.plan) > rank(best)) {
    const a = active(tenant.active_until, now);
    if (a === null || a === true) best = tenant.plan;
  }
  return best;
}

const KEY_RE = /^DWN-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/;

export function normalizeKey(raw) {
  const k = String(raw || "").trim().toUpperCase();
  return KEY_RE.test(k) ? k : null;
}

export function needsRecheck(license, now = Date.now()) {
  return Boolean(license && now - (license.checkedAt || 0) > RECHECK_MS);
}

/**
 * Tanya API lisensi. Hasil: {status: "valid"|"expired"|"invalid"|"offline", license?}.
 * "offline" berarti pemanggil sebaiknya mempertahankan cache yang ada.
 */
export async function verifyLicense(key, { fetchFn = globalThis.fetch, now = Date.now(), base = LICENSE_API } = {}) {
  let res;
  try {
    res = await fetchFn(`${base}/api/license/${encodeURIComponent(key)}`, { headers: { Accept: "application/json" } });
  } catch {
    return { status: "offline" };
  }
  if (!res.ok) return { status: "offline" };
  let body;
  try { body = await res.json(); } catch { return { status: "offline" }; }
  if (!body.plan) return { status: "invalid" };
  const license = { key, plan: body.plan, validUntil: body.valid_until, checkedAt: now };
  return { status: body.valid ? "valid" : "expired", license };
}
