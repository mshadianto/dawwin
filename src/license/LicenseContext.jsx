import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { scopedKey } from "../lib/tenantScope";
import { effectivePlan, needsRecheck, normalizeKey, verifyLicense, LICENSE_STORAGE_KEY } from "./plans";

const LicenseContext = createContext({ plan: "starter", license: null, activate: async () => ({ ok: false }), clear: () => {} });

function load(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function save(key, value) {
  try {
    if (value) localStorage.setItem(key, JSON.stringify(value));
    else localStorage.removeItem(key);
  } catch {
    /* penyimpanan browser tidak tersedia: lisensi berlaku untuk sesi ini saja */
  }
}

/** Sumber paket aktif. Dirender di dalam subtree per tenant sehingga kuncinya ikut terpisah. */
export function LicenseProvider({ tenant, children }) {
  const storageKey = scopedKey(LICENSE_STORAGE_KEY);
  const [license, setLicense] = useState(() => load(storageKey));

  const store = useCallback(value => { save(storageKey, value); setLicense(value); }, [storageKey]);

  // Cek ulang berkala; jaringan gagal = tetap pakai cache (grace offline).
  useEffect(() => {
    if (!license?.key || !needsRecheck(license)) return;
    let cancelled = false;
    verifyLicense(license.key).then(r => {
      if (cancelled || r.status === "offline") return;
      store(r.status === "invalid" ? null : r.license);
    });
    return () => { cancelled = true; };
  }, [license, store]);

  const activate = useCallback(async raw => {
    const key = normalizeKey(raw);
    if (!key) return { ok: false, message: "Format kunci: DWN-XXXX-XXXX-XXXX" };
    const r = await verifyLicense(key);
    if (r.status === "offline") return { ok: false, message: "Server lisensi tidak terjangkau. Coba lagi sebentar lagi." };
    if (r.status === "invalid") return { ok: false, message: "Kunci tidak dikenal." };
    store(r.license);
    if (r.status === "expired") return { ok: false, message: "Masa berlaku kunci ini sudah habis. Perpanjang langganan untuk mengaktifkannya lagi." };
    return { ok: true };
  }, [store]);

  const clear = useCallback(() => store(null), [store]);

  const value = useMemo(() => ({
    plan: effectivePlan(license, tenant),
    license,
    activate,
    clear,
  }), [license, tenant, activate, clear]);

  return <LicenseContext.Provider value={value}>{children}</LicenseContext.Provider>;
}

export function useLicense() {
  return useContext(LicenseContext);
}
