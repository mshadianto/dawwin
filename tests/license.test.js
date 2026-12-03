import { describe, it, expect, vi } from "vitest";
import {
  PLAN_ORDER, requiredPlanFor, canAccess, effectivePlan, normalizeKey, needsRecheck, verifyLicense,
} from "../src/license/plans.js";

const NOW = new Date("2026-12-01T12:00:00Z").getTime();
const future = "2026-12-31T00:00:00+00:00";
const past = "2026-11-01T00:00:00+00:00";

describe("pemetaan paket → tab", () => {
  it("modul dokumentasi dasar gratis", () => {
    for (const id of ["dashboard", "info", "coso", "findings", "observations", "actionplan", "risk"]) {
      expect(requiredPlanFor(id)).toBe("starter");
    }
  });
  it("fraud & ISO 31000 butuh professional, ML butuh enterprise", () => {
    expect(requiredPlanFor("fraud")).toBe("professional");
    expect(requiredPlanFor("iso31000")).toBe("professional");
    expect(requiredPlanFor("dataanalytics")).toBe("professional");
    expect(requiredPlanFor("mlpipeline")).toBe("enterprise");
  });
  it("tab tak dikenal gagal tertutup (enterprise)", () => {
    expect(requiredPlanFor("tab-baru-xyz")).toBe("enterprise");
  });
  it("canAccess mengikuti urutan paket", () => {
    expect(PLAN_ORDER).toEqual(["starter", "professional", "enterprise"]);
    expect(canAccess("starter", "fraud")).toBe(false);
    expect(canAccess("professional", "fraud")).toBe(true);
    expect(canAccess("professional", "copilot")).toBe(false);
    expect(canAccess("enterprise", "copilot")).toBe(true);
  });
});

describe("paket efektif", () => {
  it("tanpa lisensi = starter", () => {
    expect(effectivePlan(null, null, NOW)).toBe("starter");
  });
  it("lisensi aktif dipakai", () => {
    expect(effectivePlan({ plan: "professional", validUntil: future }, null, NOW)).toBe("professional");
  });
  it("lisensi kedaluwarsa kembali ke starter", () => {
    expect(effectivePlan({ plan: "enterprise", validUntil: past }, null, NOW)).toBe("starter");
  });
  it("paket tak dikenal diabaikan", () => {
    expect(effectivePlan({ plan: "platinum", validUntil: future }, null, NOW)).toBe("starter");
  });
  it("tenant aktif dengan paket lebih tinggi menang", () => {
    const tenant = { plan: "enterprise", active_until: future };
    expect(effectivePlan({ plan: "professional", validUntil: future }, tenant, NOW)).toBe("enterprise");
  });
  it("tenant kedaluwarsa atau trial tidak menaikkan paket", () => {
    expect(effectivePlan(null, { plan: "enterprise", active_until: past }, NOW)).toBe("starter");
    expect(effectivePlan(null, { plan: "trial", active_until: null }, NOW)).toBe("starter");
  });
  it("tenant tanpa batas waktu (null) dianggap aktif", () => {
    expect(effectivePlan(null, { plan: "professional", active_until: null }, NOW)).toBe("professional");
  });
});

describe("kunci dan verifikasi", () => {
  it("normalisasi kunci", () => {
    expect(normalizeKey("  dwn-abcd-efgh-jkmn ")).toBe("DWN-ABCD-EFGH-JKMN");
    expect(normalizeKey("DWN-ABC")).toBe(null);
    expect(normalizeKey("bukan kunci")).toBe(null);
  });
  it("cek ulang setelah 12 jam", () => {
    expect(needsRecheck({ checkedAt: NOW - 11 * 3600e3 }, NOW)).toBe(false);
    expect(needsRecheck({ checkedAt: NOW - 13 * 3600e3 }, NOW)).toBe(true);
    expect(needsRecheck(null, NOW)).toBe(false);
  });
  it("verifyLicense: valid → cache baru", async () => {
    const fetchFn = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ valid: true, plan: "professional", valid_until: future }) });
    const r = await verifyLicense("DWN-ABCD-EFGH-JKMN", { fetchFn, now: NOW, base: "https://x.test" });
    expect(fetchFn).toHaveBeenCalledWith("https://x.test/api/license/DWN-ABCD-EFGH-JKMN", expect.anything());
    expect(r).toEqual({ status: "valid", license: { key: "DWN-ABCD-EFGH-JKMN", plan: "professional", validUntil: future, checkedAt: NOW } });
  });
  it("verifyLicense: tidak valid", async () => {
    const fetchFn = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ valid: false }) });
    expect((await verifyLicense("DWN-ABCD-EFGH-JKMN", { fetchFn, now: NOW })).status).toBe("invalid");
  });
  it("verifyLicense: jaringan gagal → offline (cache dipertahankan pemanggil)", async () => {
    const fetchFn = vi.fn().mockRejectedValue(new Error("net"));
    expect((await verifyLicense("DWN-ABCD-EFGH-JKMN", { fetchFn, now: NOW })).status).toBe("offline");
    const fetch500 = vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
    expect((await verifyLicense("DWN-ABCD-EFGH-JKMN", { fetchFn: fetch500, now: NOW })).status).toBe("offline");
  });
  it("verifyLicense: kunci kedaluwarsa dilaporkan expired, bukan invalid", async () => {
    const fetchFn = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ valid: false, plan: "professional", valid_until: past }) });
    const r = await verifyLicense("DWN-ABCD-EFGH-JKMN", { fetchFn, now: NOW });
    expect(r.status).toBe("expired");
    expect(r.license.validUntil).toBe(past);
  });
});
