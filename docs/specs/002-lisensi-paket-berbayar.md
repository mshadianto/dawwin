# Spec 002 — Lisensi paket berbayar (gating fitur per paket)

Status: diimplementasi Des 2026. Lanjutan P0-3 di `docs/agents/monetization-readiness.md`.

## Konteks
- Pembayaran sudah live di landing `dawwin.mshadianto.id`: checkout QRIS SumoPod lewat Wasith
  (app `dawwin`, prefix `DWN-`). Setelah lunas, API `dawwin_api` menerbitkan kunci
  `DWN-XXXX-XXXX-XXXX` dan menyimpannya di SQLite server.
- `GET https://dawwin.mshadianto.id/api/license/{kunci}` → `{valid, plan, valid_until}`.
- Project Supabase lama (`wgbtsdrgjlmakjoxvvbv`) tidak lagi ter-resolve (NXDOMAIN, Des 2026),
  jadi gating tidak bisa bergantung pada `tenants.plan` saat ini.

## Tujuan
1. Aplikasi membedakan paket **starter** (gratis), **professional**, **enterprise**.
2. Tab di luar paket tetap terlihat di sidebar dengan ikon gembok; membukanya menampilkan
   panel upgrade (berlangganan atau masukkan kunci lisensi), bukan isi tab.
3. Kunci lisensi diaktifkan di aplikasi, diverifikasi ke API, dan disimpan per browser.

## Pemetaan paket → tab
| Paket | Tab |
|---|---|
| starter | dashboard, info, coso, findings, observations, actionplan, timeline, aisettings, analytics, risk, data_source |
| professional | starter + committee, report, crosslha, compare, fraud_heatmap, audit_universe, audit_plan, fraud, iso31000, roi |
| enterprise | semua tab (termasuk xai, drift, mlpipeline, autofe, copilot) |

Tab baru yang belum dipetakan dianggap **enterprise** (gagal tertutup).

## Aturan lisensi
- Penyimpanan: `localStorage[scopedKey("dawwin-license")]` = `{key, plan, validUntil, checkedAt}`.
- Verifikasi ulang ke API saat aplikasi dibuka bila `checkedAt` > 12 jam.
- API menjawab `valid:false` → lisensi dihapus, kembali ke starter.
- API tidak terjangkau → pakai cache selama `validUntil` belum lewat (grace offline).
- `validUntil` lewat → starter, kunci tetap tersimpan agar bisa dicek ulang setelah perpanjangan.
- Mode tenant: bila `tenant.plan` bernilai professional/enterprise dan `active_until` belum lewat,
  paket efektif = yang lebih tinggi antara lisensi dan tenant.

## API
- CORS `GET /api/license/*` untuk origin `https://mshadianto.github.io` (aplikasi juga
  disajikan same-origin di `dawwin.mshadianto.id/dawwin/`).
- Base URL dari `VITE_LICENSE_API`, default `https://dawwin.mshadianto.id`.

## Batasan yang disadari
- Gating sisi klien bisa diakali oleh pengguna teknis (mengubah localStorage). Ini cukup untuk
  MVP; data tenant dan kuota AI tetap harus dijaga di server (RLS, Edge Function) saat backend
  Supabase dipulihkan.

## Test
`tests/license.test.js`: pemetaan tab, tab tak dikenal = enterprise, resolusi paket
(valid, kedaluwarsa, cache basi + API gagal, tenant lebih tinggi), normalisasi kunci.
