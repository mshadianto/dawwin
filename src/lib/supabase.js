import { createClient } from "@supabase/supabase-js";

// Anon key memang publik. Yang melindungi data adalah RLS per tenant
// (supabase/migrations/0001_tenancy_rls.sql), bukan kerahasiaan key ini.
// Backend: Supabase self-host di VPS Grigitan, di belakang Caddy (dawwin.mshadianto.id/sb).
// Project cloud lama (wgbtsdrgjlmakjoxvvbv) sudah tidak aktif sejak Des 2026.
export const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || "https://dawwin.mshadianto.id/sb";
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY || "eyJhbGciOiAiSFMyNTYiLCAidHlwIjogIkpXVCJ9.eyJyb2xlIjogImFub24iLCAiaXNzIjogInN1cGFiYXNlIiwgImlhdCI6IDE3OTYxMjc0NDAsICJleHAiOiAyMTExNDg3NDQwfQ.uhTv4O6Nwug74OF3xxVddKpOBAeKmvNui1scOAhU-aE";

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
