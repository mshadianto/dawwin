// Tanpa impor jarak jauh: fungsi ini bisa menyala walau registri paket tidak terjangkau.
import { createApiHandler, type RestCall, type Token } from "./handler.ts";

// Env wajib: JWT_SECRET (sama dengan PostgREST), REST_URL (alamat internal PostgREST, mis. http://dawwin-sb-rest:3000).
// Opsional: API_ALLOWED_ORIGINS (dipisah koma; kosong = semua permintaan ber-Origin ditolak).
// Fungsi ini tidak pernah memegang service role key. JWT_SECRET hanya dipakai di berkas ini untuk
// menandatangani dua jenis token berumur pendek:
//   - role dawwin_api_resolver (30 dtk): hanya bisa memanggil api_key_resolve;
//   - role authenticated + sub pembuat kunci + klaim dwk_* (60 dtk): tunduk pada RLS tenant dan
//     policy RESTRICTIVE api_token_no_* (tidak bisa menulis langsung ke tabel).
const REST_URL = (Deno.env.get("REST_URL") ?? "").replace(/\/$/, "");
const SECRET = Deno.env.get("JWT_SECRET") ?? "";
if (!REST_URL || SECRET.length < 32) throw new Error("REST_URL dan JWT_SECRET wajib diset.");

const encoder = new TextEncoder();
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const signingKey = await crypto.subtle.importKey("raw", encoder.encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
const HEADER = b64url(encoder.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));

async function sign(claims: Record<string, unknown>, ttlSeconds: number): Promise<string> {
  const iat = Math.floor(Date.now() / 1000);
  const body = `${HEADER}.${b64url(encoder.encode(JSON.stringify({ ...claims, iat, exp: iat + ttlSeconds })))}`;
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", signingKey, encoder.encode(body)));
  return `${body}.${b64url(signature)}`;
}

async function postgrest(jwt: string, call: RestCall): Promise<{ status: number; data: unknown }> {
  // Path selalu konstanta dari handler; query disusun lewat URLSearchParams.
  const url = new URL(REST_URL + call.path);
  for (const [k, v] of call.query ?? []) url.searchParams.append(k, v);
  const res = await fetch(url, {
    method: call.method,
    headers: { Authorization: `Bearer ${jwt}`, Accept: "application/json", ...(call.body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: call.body === undefined ? undefined : JSON.stringify(call.body),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await res.text();
  let data: unknown = null;
  if (text) { try { data = JSON.parse(text); } catch { data = null; } }
  return { status: res.status, data };
}

const handler = createApiHandler({
  allowedOrigins: (Deno.env.get("API_ALLOWED_ORIGINS") ?? "").split(",").map((s) => s.trim()).filter(Boolean),

  async resolveKey(hash) {
    const jwt = await sign({ role: "dawwin_api_resolver" }, 30);
    const res = await postgrest(jwt, { method: "POST", path: "/rpc/api_key_resolve", body: { p_hash: hash } });
    if (res.status !== 200 || !res.data || typeof res.data !== "object") throw new Error(`resolve ${res.status}`);
    return res.data as never;
  },

  async rest(token: Token, call) {
    const jwt = await sign({ role: "authenticated", aud: "authenticated", sub: token.userId, dwk_scope: token.scope, dwk_key_id: token.keyId }, 60);
    return postgrest(jwt, call);
  },

  log(event, detail) {
    console.error(JSON.stringify({ event, ...detail }));
  },
});

Deno.serve(handler);
