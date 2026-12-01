import { describe, it, expect } from "vitest";
import { normalizePhone, otpErrorMessage } from "../src/auth/phone.js";

describe("normalizePhone", () => {
  it("menerima format umum", () => {
    for (const x of ["081905054423", "0819-0505-4423", "+62 819 0505 4423", "6281905054423", "81905054423"]) {
      expect(normalizePhone(x)).toBe("+6281905054423");
    }
  });
  it("menolak yang tidak masuk akal", () => {
    for (const x of ["", "123", "0812", "+1 415 555 0100", "abc"]) expect(normalizePhone(x)).toBe(null);
  });
});

describe("otpErrorMessage", () => {
  it("nomor belum terdaftar", () => {
    expect(otpErrorMessage({ message: "Signups not allowed for otp" })).toMatch(/belum terdaftar/);
  });
  it("kode salah", () => {
    expect(otpErrorMessage({ message: "Token has expired or is invalid" })).toMatch(/Kode salah/);
  });
  it("pesan dari pengirim WhatsApp diteruskan", () => {
    expect(otpErrorMessage({ message: "Kode tidak terkirim lewat WhatsApp. Coba lagi sebentar lagi." })).toMatch(/WhatsApp/);
  });
});
