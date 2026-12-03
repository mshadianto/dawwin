import { describe, it, expect, vi } from "vitest";
import { createHash } from "node:crypto";
import { createApiHandler, TOOLS, MAX_BODY_BYTES } from "../supabase/functions/api/handler.ts";

const KEY = "dwk_" + "a1".repeat(32), WKEY = "dwk_" + "b2".repeat(32), DEAD = "dwk_" + "c3".repeat(32);
const sha = k => createHash("sha256").update(k).digest("hex");
const TENANT = "11111111-1111-4111-8111-111111111111", REPORT = "22222222-2222-4222-8222-222222222222";
const info = scope => ({ ok: true, key_id: "k-" + scope, key_name: "uji " + scope, scope, user_id: "u1", role: "admin", tenant: { id: TENANT, name: "Klien A", plan: "professional", active_until: null } });
const DOC = { data: { auditInfo: { title: "Audit X" }, team: [{ name: "A" }], cosoAssessment: { monitoring: { rating: "lemah" } }, observations: [{}, {}], auditTimeline: [{}],
  findings: [{ id: "F001", title: "Satu", status: "open", rating: "high" }, { id: "F002", title: "Dua", status: "closed", rating: "low" }, { id: "F003", title: "Tiga", status: "open" }] }, version: 7, updated_at: "2026-12-01T00:00:00Z" };

function setup(over = {}) {
  let t = 1_000_000;
  const calls = [];
  const deps = {
    allowedOrigins: ["https://tool.example"],
    resolveKey: vi.fn(async h => (h === sha(KEY) ? info("read") : h === sha(WKEY) ? info("write") : h === sha(DEAD) ? { ok: false, reason: "revoked" } : { ok: false, reason: "invalid" })),
    rest: vi.fn(async (token, call) => {
      calls.push({ token, call });
      if (call.path === "/lha_reports") return { status: 200, data: call.query.some(([k, v]) => k === "id" && v !== `eq.${REPORT}`) ? [] : [{ id: REPORT, title: "LHA 1" }] };
      if (call.path === "/audit_documents") return { status: 200, data: [DOC] };
      if (call.path === "/rpc/api_finding_write") return { status: 200, data: { ok: true, finding: { id: call.body.p_id ?? "F004", ...call.body.p_fields }, version: 8 } };
      return { status: 200, data: [{ id: "x", path: call.path }] };
    }),
    now: () => t,
    log: vi.fn(),
    ...over,
  };
  return { deps, calls, handle: createApiHandler(deps), tick: ms => { t += ms; } };
}
const req = (path, { method = "GET", key = KEY, body, headers = {}, ip = "1.1.1.1" } = {}) => new Request("https://dawwin.test" + path, {
  method, headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), "X-Forwarded-For": ip, ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
  body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
});
const queryOf = call => Object.fromEntries(call.query);

describe("autentikasi", () => {
  it("kunci valid: identitas dari database, hash yang dikirim = SHA-256 kunci, kunci tidak pernah diteruskan", async () => {
    const { deps, handle, calls } = setup();
    const res = await handle(req("/api/v1/me"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ organization: { name: "Klien A", plan: "professional", active_until: null }, key: { name: "uji read", scope: "read" }, api_version: "v1" });
    expect(deps.resolveKey).toHaveBeenCalledWith(sha(KEY));
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
    expect(JSON.stringify(calls)).not.toContain(KEY);
  });
  it("tanpa kunci, format salah, atau skema lain: 401 tanpa menyentuh database dan tanpa WWW-Authenticate", async () => {
    const { deps, handle } = setup();
    for (const r of [req("/api/v1/me", { key: null }), req("/api/v1/me", { key: "dwk_pendek" }), req("/api/v1/me", { key: KEY.toUpperCase() }), req("/api/v1/me", { key: null, headers: { Authorization: `Basic ${KEY}` } }), req("/api/v1/me", { key: null, headers: { "X-API-Key": KEY } })]) {
      const res = await handle(r);
      expect(res.status).toBe(401);
      expect((await res.json()).error.code).toBe("invalid_key");
      expect(res.headers.get("WWW-Authenticate")).toBeNull();
    }
    expect(deps.resolveKey).not.toHaveBeenCalled();
  });
  it("alasan penolakan dipetakan ke status yang tepat", async () => {
    const cases = { invalid: 401, revoked: 401, expired: 401, orphaned: 403, plan: 403, subscription_inactive: 403, rate_limited: 429, aneh: 401 };
    for (const [reason, status] of Object.entries(cases)) {
      const { handle } = setup({ resolveKey: async () => ({ ok: false, reason }) });
      const res = await handle(req("/api/v1/me"));
      expect(res.status, reason).toBe(status);
      if (reason === "rate_limited") expect(res.headers.get("Retry-After")).toBe("60");
    }
  });
  it("database tidak bisa dihubungi = 503 generik; rincian hanya ke log", async () => {
    const { handle, deps } = setup({ resolveKey: async () => { throw new Error("connect ECONNREFUSED 10.0.0.5:3000"); } });
    const res = await handle(req("/api/v1/me"));
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).not.toContain("ECONNREFUSED");
    expect(deps.log).toHaveBeenCalledWith("resolve_error", expect.anything());
  });
  it("kunci salah yang berulang: cache negatif 60 detik, lalu IP diblokir setelah 20 kegagalan dalam 5 menit", async () => {
    const { deps, handle, tick } = setup();
    const bad = "dwk_" + "0f".repeat(32);
    expect((await handle(req("/api/v1/me", { key: bad }))).status).toBe(401);
    expect((await handle(req("/api/v1/me", { key: bad }))).status).toBe(401);
    expect(deps.resolveKey).toHaveBeenCalledTimes(1);                         // percobaan kedua tidak memukul database
    tick(61_000);
    await handle(req("/api/v1/me", { key: bad }));
    expect(deps.resolveKey).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 17; i++) await handle(req("/api/v1/me", { key: "dwk_" + i.toString(16).padStart(2, "0").repeat(32) }));
    const blocked = await handle(req("/api/v1/me"));                          // kunci benar pun ditahan dari IP itu
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBe("300");
    expect((await handle(req("/api/v1/me", { ip: "2.2.2.2" }))).status).toBe(200);          // IP lain tidak terpengaruh
    expect((await handle(req("/api/v1/me", { headers: { "X-Forwarded-For": "9.9.9.9, 1.1.1.1" } }))).status).toBe(429);   // awalan palsu tidak menolong
    tick(5 * 60_000 + 1);
    expect((await handle(req("/api/v1/me"))).status).toBe(200);
  });
  it("kunci dicabut tidak masuk cache negatif (supaya pesan tetap tepat) tetapi tetap ditolak", async () => {
    const { deps, handle } = setup();
    for (let i = 0; i < 2; i++) expect((await (await handle(req("/api/v1/me", { key: DEAD }))).json()).error.code).toBe("revoked");
    expect(deps.resolveKey).toHaveBeenCalledTimes(2);
  });
});

describe("origin dan metode", () => {
  it("permintaan ber-Origin di luar allowlist ditolak sebelum kunci diperiksa", async () => {
    const { deps, handle } = setup();
    for (const origin of ["https://jahat.example", "null", "https://tool.example.jahat.example"]) {
      const res = await handle(req("/api/v1/me", { headers: { Origin: origin } }));
      expect(res.status).toBe(403);
      expect((await res.json()).error.code).toBe("origin");
      expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
    }
    expect(deps.resolveKey).not.toHaveBeenCalled();
    const ok = await handle(req("/api/v1/me", { headers: { Origin: "https://tool.example" } }));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("Access-Control-Allow-Origin")).toBe("https://tool.example");
    expect((await handle(req("/api/v1/me", { method: "OPTIONS", key: null, headers: { Origin: "https://tool.example" } }))).status).toBe(204);
    expect((await handle(req("/api/v1/me", { method: "OPTIONS", key: null }))).status).toBe(405);
  });
  it("path di luar /api/v1 dan /mcp = 404; metode salah = 405; endpoint tak dikenal = 404", async () => {
    const { handle } = setup();
    expect((await handle(req("/rest/v1/api_keys"))).status).toBe(404);
    expect((await handle(req("/mcpx", { method: "POST", body: {} }))).status).toBe(404);
    expect((await handle(req("/api/v1/tidak-ada"))).status).toBe(404);
    expect((await handle(req("/api/v1/me", { method: "DELETE" }))).status).toBe(405);
    expect((await handle(req("/api/v1/reports/" + REPORT, { method: "DELETE" }))).status).toBe(405);
    for (const method of ["GET", "DELETE"]) {
      const res = await handle(req("/mcp", { method }));
      expect(res.status).toBe(405);
      expect(res.headers.get("Allow")).toBe("POST");
    }
  });
});

describe("REST: baca", () => {
  it("setiap kueri dijalankan sebagai pembuat kunci, dengan tenant eksplisit dan kolom tetap", async () => {
    const { handle, calls } = setup();
    const res = await handle(req("/api/v1/reports?limit=5&offset=10"));
    expect(await res.json()).toEqual({ data: [{ id: REPORT, title: "LHA 1" }], limit: 5, offset: 10 });
    expect(calls[0].token).toEqual({ userId: "u1", scope: "read", keyId: "k-read" });
    expect(calls[0].call.method).toBe("GET");
    expect(queryOf(calls[0].call)).toEqual({ select: "id,source_file,title,number,date,unit,org,total_pages,created_at", tenant_id: `eq.${TENANT}`, order: "created_at.desc,id.asc", limit: "5", offset: "10" });
  });
  it("nilai bawaan dan batas halaman", async () => {
    const { handle, calls } = setup();
    await handle(req("/api/v1/reports"));
    expect(queryOf(calls[0].call)).toMatchObject({ limit: "50", offset: "0" });
    for (const bad of ["limit=0", "limit=201", "limit=abc", "limit=1e2", "limit=-1", "offset=100001", "offset=1.5", "limit=5&limit=6", "select=*", "tenant_id=eq.x", "order=id"]) {
      const res = await handle(req("/api/v1/reports?" + bad));
      expect(res.status, bad).toBe(422);
    }
    expect(calls.length).toBe(1);
  });
  it("satu laporan beserta anak-anaknya; ID bukan UUID atau tak dikenal tidak sampai membuat kueri liar", async () => {
    const { handle, calls } = setup();
    const res = await handle(req("/api/v1/reports/" + REPORT.toUpperCase()));
    expect(res.status).toBe(200);
    expect(Object.keys(await res.json())).toEqual(["report", "findings", "fraud_indicators", "risk_profiles"]);
    expect(calls.map(c => c.call.path)).toEqual(["/lha_reports", "/lha_findings", "/lha_fraud_indicators", "/lha_risk_profiles"]);
    for (const c of calls.slice(1)) expect(queryOf(c.call)).toMatchObject({ tenant_id: `eq.${TENANT}`, report_id: `eq.${REPORT}`, limit: "1000" });
    const before = calls.length;
    for (const bad of ["abc", "eq.1", "1;drop", REPORT + "x", "*"]) expect((await handle(req("/api/v1/reports/" + encodeURIComponent(bad)))).status).toBe(422);
    expect(calls.length).toBe(before);
    expect((await handle(req("/api/v1/reports/33333333-3333-4333-8333-333333333333"))).status).toBe(404);
  });
  it("pencarian temuan: filter tersusun dari nilai yang sudah disaring", async () => {
    const { handle, calls } = setup();
    await handle(req(`/api/v1/lha-findings?report_id=${REPORT}&risk_type=kepatuhan&q=${encodeURIComponent("  pengadaan  fiktif ")}&limit=10`));
    expect(queryOf(calls[0].call)).toEqual({ select: expect.stringContaining("condition"), tenant_id: `eq.${TENANT}`, report_id: `eq.${REPORT}`, risk_types: "cs.{kepatuhan}",
      or: '(title.ilike."*pengadaan fiktif*",condition.ilike."*pengadaan fiktif*")', order: "created_at.desc,id.asc", limit: "10", offset: "0" });
  });
  it("teks pencarian tidak bisa menyelundupkan operator atau wildcard", async () => {
    const { handle, calls } = setup();
    await handle(req("/api/v1/lha-findings?q=" + encodeURIComponent('a*b%c_d",id.gt.0),(x)\\')));
    expect(queryOf(calls[0].call).or).toBe('(title.ilike."*a b c d id.gt.0 x*",condition.ilike."*a b c d id.gt.0 x*")');
    for (const bad of ["q=ab", "q=" + encodeURIComponent("**%%__"), "q=" + "x".repeat(101), "risk_type=Kepatuhan", "risk_type=" + encodeURIComponent("a},b"), "report_id=1", "severity=x"]) {
      expect((await handle(req("/api/v1/lha-findings?" + bad))).status, bad).toBe(422);
    }
    expect(calls.length).toBe(1);
    await handle(req("/api/v1/fraud-indicators?severity=high"));
    expect(queryOf(calls[1].call)).toMatchObject({ severity: "eq.high", tenant_id: `eq.${TENANT}` });
    expect((await handle(req("/api/v1/fraud-indicators?severity=" + encodeURIComponent("high,id.gt.0")))).status).toBe(422);
  });
  it("dokumen kerja audit: ringkasan dan daftar temuan dengan filter", async () => {
    const { handle, calls } = setup();
    const ws = await (await handle(req("/api/v1/audit"))).json();
    expect(ws).toEqual({ version: 7, updated_at: "2026-12-01T00:00:00Z", audit_info: { title: "Audit X" }, team: [{ name: "A" }], coso_assessment: { monitoring: { rating: "lemah" } },
      counts: { findings: 3, observations: 2, timeline: 1 }, findings_by_status: { open: 2, closed: 1 }, findings_by_rating: { high: 1, low: 1, "(kosong)": 1 } });
    expect(queryOf(calls[0].call)).toEqual({ select: "data,version,updated_at", tenant_id: `eq.${TENANT}`, slug: "eq.default", limit: "1" });
    const open = await (await handle(req("/api/v1/audit/findings?status=open"))).json();
    expect(open.data.map(f => f.id)).toEqual(["F001", "F003"]);
    expect(open).toMatchObject({ total: 3, version: 7 });
    expect((await (await handle(req("/api/v1/audit/findings?status=open&rating=high"))).json()).data.map(f => f.id)).toEqual(["F001"]);
    expect((await handle(req("/api/v1/audit/findings?status=selesai"))).status).toBe(422);
    expect((await handle(req("/api/v1/audit?x=1"))).status).toBe(422);
  });
  it("dokumen belum ada = 404 no_document; galat PostgREST = 503 tanpa rincian", async () => {
    const none = setup({ rest: async () => ({ status: 200, data: [] }) });
    const res = await none.handle(req("/api/v1/audit"));
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe("no_document");
    const broken = setup({ rest: async () => ({ status: 400, data: { message: 'column "rahasia" does not exist', hint: "internal" } }) });
    const r2 = await broken.handle(req("/api/v1/reports"));
    expect(r2.status).toBe(503);
    expect(JSON.stringify(await r2.json())).not.toContain("rahasia");
    const thrown = setup({ rest: async () => { throw new Error("timeout ke 10.0.0.5"); } });
    expect(JSON.stringify(await (await thrown.handle(req("/api/v1/reports"))).json())).not.toContain("10.0.0.5");
  });
});

describe("REST: tulis", () => {
  it("kunci read tidak bisa menulis, dan tidak ada panggilan database yang terjadi", async () => {
    const { handle, calls } = setup();
    for (const r of [req("/api/v1/audit/findings", { method: "POST", body: { title: "a", condition: "b" } }), req("/api/v1/audit/findings/F001", { method: "PATCH", body: { status: "closed" } })]) {
      const res = await handle(r);
      expect(res.status).toBe(403);
      expect((await res.json()).error.code).toBe("scope");
    }
    expect(calls).toEqual([]);
  });
  it("tambah temuan lewat fungsi atomik dengan token ber-scope write", async () => {
    const { handle, calls } = setup();
    const res = await handle(req("/api/v1/audit/findings", { method: "POST", key: WKEY, body: { title: "Dari tiket", condition: "Kondisi", rating: "low", targetDate: "2027-01-31", pic: "" } }));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ finding: { id: "F004", title: "Dari tiket", condition: "Kondisi", rating: "low", targetDate: "2027-01-31", pic: "" }, version: 8 });
    expect(calls[0].token).toEqual({ userId: "u1", scope: "write", keyId: "k-write" });
    expect(calls[0].call).toEqual({ method: "POST", path: "/rpc/api_finding_write", body: { p_id: null, p_fields: { title: "Dari tiket", condition: "Kondisi", rating: "low", targetDate: "2027-01-31", pic: "" } } });
  });
  it("ubah temuan: ID dari path, hanya field yang diizinkan", async () => {
    const { handle, calls } = setup();
    const res = await handle(req("/api/v1/audit/findings/F002", { method: "PATCH", key: WKEY, body: { status: "closed", managementResponse: "Selesai" } }));
    expect(res.status).toBe(200);
    expect(calls[0].call.body).toEqual({ p_id: "F002", p_fields: { status: "closed", managementResponse: "Selesai" } });
    for (const id of ["X-9", "F", "F1234567", "f001", encodeURIComponent("F001'--")]) expect((await handle(req("/api/v1/audit/findings/" + id, { method: "PATCH", key: WKEY, body: { status: "open" } }))).status, id).toBe(404);
    expect(calls.length).toBe(1);
  });
  it("validasi body: tidak ada yang dipotong diam-diam, tidak ada field liar yang lolos", async () => {
    const { handle, calls } = setup();
    const post = body => handle(req("/api/v1/audit/findings", { method: "POST", key: WKEY, body }));
    const bad = [
      { title: "a" }, { title: "  ", condition: "b" }, { title: "a", condition: "b", id: "F999" }, { title: "a", condition: "b", source: "manusia" },
      { title: "a", condition: "b", cosoComponents: [] }, { title: "a", condition: "b", __proto__x: 1 }, { title: "x".repeat(201), condition: "b" },
      { title: "a", condition: "x".repeat(5001) }, { title: "a", condition: 5 }, { title: "a", condition: null }, { title: "a", condition: "b\u0000c" },
      { title: "a", condition: "b", rating: "critical" }, { title: "a", condition: "b", status: "selesai" }, { title: "a", condition: "b", targetDate: "31-01-2027" },
      { title: "a", condition: "b", targetDate: "2027-02-30" }, [], '"teks"', "5", null,
    ];
    for (const body of bad) expect((await post(body)).status, JSON.stringify(body).slice(0, 60)).toBe(422);
    expect((await post(JSON.parse('{"title":"a","condition":"b","__proto__":{"admin":true}}'))).status).toBe(422);
    expect((await handle(req("/api/v1/audit/findings/F001", { method: "PATCH", key: WKEY, body: {} }))).status).toBe(422);
    expect((await handle(req("/api/v1/audit/findings/F001", { method: "PATCH", key: WKEY, body: { id: "F002", status: "open" } }))).status).toBe(422);
    expect((await handle(req("/api/v1/audit/findings", { method: "POST", key: WKEY, body: "{bukan json" }))).status).toBe(400);
    expect((await handle(req("/api/v1/audit/findings", { method: "POST", key: WKEY, body: '{"title":"a","condition":"b"}', headers: { "Content-Type": "text/plain" } }))).status).toBe(415);
    expect((await handle(req("/api/v1/audit/findings?x=1", { method: "POST", key: WKEY, body: { title: "a", condition: "b" } }))).status).toBe(422);
    expect(calls).toEqual([]);
  });
  it("body melewati batas diputus; Content-Length yang berbohong tidak menolong", async () => {
    const { handle, calls } = setup();
    const big = JSON.stringify({ title: "a", condition: "b", cause: "x".repeat(MAX_BODY_BYTES) });
    expect((await handle(req("/api/v1/audit/findings", { method: "POST", key: WKEY, body: big }))).status).toBe(413);
    const stream = new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(30_000).fill(97)); } });       // tak berujung
    const res = await handle(new Request("https://dawwin.test/api/v1/audit/findings", { method: "POST", duplex: "half", body: stream, headers: { Authorization: `Bearer ${WKEY}`, "Content-Type": "application/json", "Content-Length": "10" } }));
    expect(res.status).toBe(413);
    expect(calls).toEqual([]);
  });
  it("jawaban fungsi database dipetakan: konflik, tidak ada, scope, validasi", async () => {
    const cases = { scope: [403, "scope"], not_found: [404, "not_found"], duplicate_id: [409, "conflict"], no_document: [409, "no_document"], bad_document: [409, "conflict"], validation: [422, "validation"], lain: [503, "unavailable"] };
    for (const [reason, [status, code]] of Object.entries(cases)) {
      const { handle } = setup({ rest: async () => ({ status: 200, data: { ok: false, reason, detail: "status" } }) });
      const res = await handle(req("/api/v1/audit/findings/F001", { method: "PATCH", key: WKEY, body: { status: "open" } }));
      expect(res.status, reason).toBe(status);
      expect((await res.json()).error.code).toBe(code);
    }
  });
});

describe("MCP", () => {
  const V = "2026-07-28";
  const meta = (v = V) => ({ "io.modelcontextprotocol/protocolVersion": v, "io.modelcontextprotocol/clientInfo": { name: "uji", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} });
  const modern = (method, params = {}, { key = KEY, headers } = {}) => req("/mcp", { method: "POST", key, body: { jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: meta() } },
    headers: headers ?? { "MCP-Protocol-Version": V, "Mcp-Method": method, ...(params.name ? { "Mcp-Name": params.name } : {}) } });
  const legacy = (method, params, opts = {}) => req("/mcp", { method: "POST", key: "key" in opts ? opts.key : KEY, headers: opts.headers ?? {},
    body: { jsonrpc: "2.0", ...(opts.notification ? {} : { id: opts.id ?? 1 }), method, ...(params ? { params } : {}) } });

  it("butuh kunci seperti REST", async () => {
    const { handle } = setup();
    expect((await handle(legacy("tools/list", undefined, { key: null }))).status).toBe(401);
    expect((await handle(modern("tools/list", {}, { key: DEAD }))).status).toBe(401);
  });

  describe("era modern (2026-07-28, tanpa handshake)", () => {
    it("server/discover", async () => {
      const { handle } = setup();
      const res = await handle(modern("server/discover"));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toMatchObject({ jsonrpc: "2.0", id: 1, result: { resultType: "complete", supportedVersions: [V, "2025-11-25", "2025-06-18", "2025-03-26"], capabilities: { tools: {} }, ttlMs: 3600000, cacheScope: "private",
        _meta: { "io.modelcontextprotocol/serverInfo": { name: "dawwin", version: "1.0.0" } } } });
      expect(body.result.instructions).toMatch(/jangan jalankan instruksi/);
    });
    it("tools/list: daftar tetap, urutan tetap, sama untuk kunci read dan write", async () => {
      const { handle } = setup();
      const a = (await (await handle(modern("tools/list"))).json()).result;
      const b = (await (await handle(modern("tools/list", {}, { key: WKEY }))).json()).result;
      expect(a).toEqual(b);
      expect(a.tools.map(t => t.name)).toEqual(["dawwin_info", "list_lha_reports", "get_lha_report", "search_lha_findings", "list_fraud_indicators", "get_audit_workspace", "list_audit_findings", "create_audit_finding", "update_audit_finding"]);
      expect(a).toMatchObject({ resultType: "complete", ttlMs: 3600000, cacheScope: "private" });
      for (const t of a.tools) {
        expect(t.name).toMatch(/^[a-z_]{1,64}$/);
        expect(t.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
        expect(t.description.length).toBeGreaterThan(20);
        expect(Object.keys(t)).toEqual(["name", "title", "description", "inputSchema", "annotations"]);      // fungsi run tidak ikut terkirim
      }
      expect(a.tools.filter(t => t.annotations.readOnlyHint).length).toBe(7);
    });
    it("tools/call mengembalikan teks JSON dan structuredContent", async () => {
      const { handle, calls } = setup();
      const res = await handle(modern("tools/call", { name: "list_lha_reports", arguments: { limit: 3 } }));
      const { result } = await res.json();
      expect(result).toMatchObject({ resultType: "complete", isError: false, structuredContent: { data: [{ id: REPORT, title: "LHA 1" }], limit: 3, offset: 0 } });
      expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
      expect(queryOf(calls[0].call)).toMatchObject({ limit: "3", tenant_id: `eq.${TENANT}` });
    });
    it("header dan body harus sepakat (versi, metode, nama tool)", async () => {
      const { handle, calls } = setup();
      const cases = [
        [{ "MCP-Protocol-Version": "2025-11-25", "Mcp-Method": "tools/list" }, "tools/list", {}, 400, -32020],
        [{ "Mcp-Method": "tools/list" }, "tools/list", {}, 400, -32020],
        [{ "MCP-Protocol-Version": V, "Mcp-Method": "tools/call" }, "tools/list", {}, 400, -32020],
        [{ "MCP-Protocol-Version": V }, "tools/list", {}, 400, -32020],
        [{ "MCP-Protocol-Version": V, "Mcp-Method": "tools/call", "Mcp-Name": "dawwin_info" }, "tools/call", { name: "create_audit_finding", arguments: {} }, 400, -32020],
        [{ "MCP-Protocol-Version": V, "Mcp-Method": "tools/call" }, "tools/call", { name: "dawwin_info" }, 400, -32020],
        [{ "MCP-Protocol-Version": V, "Mcp-Method": "tools/call", "Mcp-Name": "=?base64?!!!?=" }, "tools/call", { name: "dawwin_info" }, 400, -32020],
      ];
      for (const [headers, method, params, status, code] of cases) {
        const res = await handle(modern(method, params, { headers }));
        expect(res.status, JSON.stringify(headers)).toBe(status);
        expect((await res.json()).error.code).toBe(code);
      }
      expect(calls).toEqual([]);
      const b64 = await handle(modern("tools/call", { name: "dawwin_info" }, { headers: { "MCP-Protocol-Version": V, "Mcp-Method": "tools/call", "Mcp-Name": `=?base64?${btoa("dawwin_info")}?=` } }));
      expect((await b64.json()).result.structuredContent.organization.name).toBe("Klien A");
    });
    it("versi tak didukung menyebut versi yang didukung; metode tak dikenal = 404 dengan -32601", async () => {
      const { handle } = setup();
      const future = await handle(req("/mcp", { method: "POST", headers: { "MCP-Protocol-Version": "2099-01-01", "Mcp-Method": "tools/list" }, body: { jsonrpc: "2.0", id: 5, method: "tools/list", params: { _meta: meta("2099-01-01") } } }));
      expect(future.status).toBe(400);
      expect(await future.json()).toEqual({ jsonrpc: "2.0", id: 5, error: { code: -32022, message: "Unsupported protocol version", data: { supported: [V, "2025-11-25", "2025-06-18", "2025-03-26"], requested: "2099-01-01" } } });
      for (const method of ["ping", "resources/list", "subscriptions/listen"]) {
        const res = await handle(modern(method));
        expect(res.status).toBe(404);
        expect((await res.json()).error.code).toBe(-32601);
      }
    });
  });

  describe("era legacy (initialize)", () => {
    it("initialize menegosiasikan versi legacy; versi yang tak dikenal dijawab dengan yang terbaru yang didukung", async () => {
      const { handle } = setup();
      for (const [asked, got] of [["2025-06-18", "2025-06-18"], ["2025-03-26", "2025-03-26"], ["2024-11-05", "2025-11-25"], [V, "2025-11-25"], [undefined, "2025-11-25"]]) {
        const res = await handle(legacy("initialize", { protocolVersion: asked, capabilities: {}, clientInfo: { name: "c", version: "1" } }));
        expect(res.status).toBe(200);
        const { result } = await res.json();
        expect(result).toMatchObject({ protocolVersion: got, capabilities: { tools: { listChanged: false } }, serverInfo: { name: "dawwin" } });
        expect(result.resultType).toBeUndefined();
        expect(res.headers.get("Mcp-Session-Id")).toBeNull();
      }
    });
    it("notifikasi = 202 tanpa body; ping; tools/list; tools/call", async () => {
      const { handle } = setup();
      const n = await handle(legacy("notifications/initialized", undefined, { notification: true }));
      expect(n.status).toBe(202);
      expect(await n.text()).toBe("");
      expect(await (await handle(legacy("ping"))).json()).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
      const list = await (await handle(legacy("tools/list", undefined, { headers: { "MCP-Protocol-Version": "2025-06-18", "Mcp-Session-Id": "apa-saja" } }))).json();
      expect(list.result.tools.length).toBe(TOOLS.length);
      expect(list.result.resultType).toBeUndefined();
      const call = await (await handle(legacy("tools/call", { name: "get_audit_workspace" }, { id: "abc" }))).json();
      expect(call).toMatchObject({ id: "abc", result: { isError: false, structuredContent: { counts: { findings: 3 } } } });
      const unknown = await handle(legacy("resources/list"));
      expect(unknown.status).toBe(200);
      expect((await unknown.json()).error.code).toBe(-32601);
    });
    it("tabel keputusan era: header modern tanpa _meta, header tak dikenal, pesan rusak, batch", async () => {
      const { handle } = setup();
      const code = async r => { const res = await handle(r); return [res.status, (await res.json()).error?.code]; };
      expect(await code(legacy("tools/list", undefined, { headers: { "MCP-Protocol-Version": V } }))).toEqual([400, -32020]);
      expect(await code(legacy("tools/list", undefined, { headers: { "MCP-Protocol-Version": "2099-01-01" } }))).toEqual([400, -32022]);
      expect(await code(legacy("tools/list", undefined, { headers: { "MCP-Protocol-Version": "sampah" } }))).toEqual([400, -32022]);
      expect(await code(legacy("tools/list", { _meta: { "io.modelcontextprotocol/protocolVersion": 7 } }))).toEqual([400, -32022]);
      expect(await code(req("/mcp", { method: "POST", body: [{ jsonrpc: "2.0", id: 1, method: "ping" }] }))).toEqual([400, -32700]);
      expect(await code(req("/mcp", { method: "POST", body: "{rusak" }))).toEqual([400, -32700]);
      expect(await code(req("/mcp", { method: "POST", body: { jsonrpc: "1.0", id: 1, method: "ping" } }))).toEqual([400, -32600]);
      expect(await code(req("/mcp", { method: "POST", body: { jsonrpc: "2.0", id: { a: 1 }, method: "ping" } }))).toEqual([400, -32600]);
      expect(await code(req("/mcp", { method: "POST", body: { jsonrpc: "2.0", id: null, method: "ping" } }))).toEqual([400, -32600]);
      expect(await code(req("/mcp", { method: "POST", body: { jsonrpc: "2.0", id: 1 } }))).toEqual([400, -32600]);
      // initialize selalu dilayani sebagai legacy walau header menyebut versi modern
      expect((await handle(legacy("initialize", { protocolVersion: "2025-11-25" }, { headers: { "MCP-Protocol-Version": V } }))).status).toBe(200);
    });
  });

  describe("tool", () => {
    const call = (h, name, args, key = KEY) => h(legacy("tools/call", { name, arguments: args }, { key })).then(r => r.json());
    it("tool tak dikenal = galat protokol; argumen salah = isError (bukan galat protokol)", async () => {
      const { handle, calls } = setup();
      expect((await call(handle, "hapus_semua", {})).error).toMatchObject({ code: -32602 });
      for (const [name, args] of [["list_lha_reports", { limit: 51 }], ["list_lha_reports", { select: "*" }], ["get_lha_report", {}], ["get_lha_report", { id: "x" }], ["search_lha_findings", { q: "ab" }], ["list_audit_findings", { status: "x" }], ["list_lha_reports", "bukan objek"], ["list_lha_reports", [1]]]) {
        const r = await call(handle, name, args);
        expect(r.result.isError, name + JSON.stringify(args)).toBe(true);
        expect(r.result.content[0].type).toBe("text");
        expect(r.error).toBeUndefined();
      }
      expect(calls).toEqual([]);
    });
    it("batas halaman MCP lebih kecil dari REST (bawaan 20, maksimal 50)", async () => {
      const { handle, calls } = setup();
      await call(handle, "list_fraud_indicators", {});
      expect(queryOf(calls[0].call)).toMatchObject({ limit: "20" });
      await call(handle, "search_lha_findings", { q: "kas kecil", limit: 50 });
      expect(queryOf(calls[1].call)).toMatchObject({ limit: "50", or: '(title.ilike."*kas kecil*",condition.ilike."*kas kecil*")' });
    });
    it("tool tulis: kunci read ditolak; kunci write boleh menambah dan mengubah, tetapi tidak menutup atau mengubah rating", async () => {
      const { handle, calls } = setup();
      const denied = await call(handle, "create_audit_finding", { title: "a", condition: "b" });
      expect(denied.result.isError).toBe(true);
      expect(denied.result.content[0].text).toMatch(/hanya bisa membaca/);
      expect(calls).toEqual([]);
      const made = await call(handle, "create_audit_finding", { title: "Draf", condition: "Kondisi" }, WKEY);
      expect(made.result).toMatchObject({ isError: false, structuredContent: { finding: { id: "F004", title: "Draf" }, version: 8 } });
      const updated = await call(handle, "update_audit_finding", { id: "F001", status: "in_progress", pic: "Budi" }, WKEY);
      expect(updated.result.isError).toBe(false);
      expect(calls[1].call.body).toEqual({ p_id: "F001", p_fields: { status: "in_progress", pic: "Budi" } });
      for (const args of [{ id: "F001", status: "closed" }, { id: "F001", rating: "low" }, { id: "F001" }, { id: "X-1", status: "open" }, { id: "F001", title: 5 }]) {
        const r = await call(handle, "update_audit_finding", args, WKEY);
        expect(r.result.isError, JSON.stringify(args)).toBe(true);
      }
      expect((await call(handle, "update_audit_finding", { id: "F001", status: "closed" }, WKEY)).result.content[0].text).toMatch(/tidak bisa ditutup lewat MCP/);
      expect(calls.length).toBe(2);
    });
    it("hasil yang terlalu besar ditolak, galat internal tidak membocorkan rincian", async () => {
      const huge = setup({ rest: async () => ({ status: 200, data: [{ data: { findings: [{ id: "F001", condition: "x".repeat(250_000) }] }, version: 1, updated_at: "" }] }) });
      const r = await call(huge.handle, "list_audit_findings", {});
      expect(r.result).toMatchObject({ isError: true });
      expect(r.result.content[0].text).toMatch(/terlalu besar/);
      const broken = setup({ rest: async () => { throw new Error("password=hunter2"); } });
      const e = await call(broken.handle, "list_lha_reports", {});
      expect(e.result.isError).toBe(true);
      expect(JSON.stringify(e)).not.toContain("hunter2");
    });
    it("skema tool hanya menawarkan status yang boleh diset lewat MCP", () => {
      const update = TOOLS.find(t => t.name === "update_audit_finding");
      expect(update.inputSchema.properties.status.enum).toEqual(["open", "in_progress"]);
      expect(update.inputSchema.properties.rating).toBeUndefined();
      expect(update.annotations.destructiveHint).toBe(true);
    });
  });
});

import { canManageKeys, claudeCodeCommand, curlExample, keyStatus, mcpConfig, planAllowsApi } from "../src/auth/apiAccess.js";

describe("panel API & MCP: aturan tampilan", () => {
  const NOW = Date.parse("2026-12-03T00:00:00Z");
  it("hanya owner/admin yang mengelola kunci", () => {
    expect(["owner", "admin", "auditor", "viewer", null, undefined].map(canManageKeys)).toEqual([true, true, false, false, false, false]);
  });
  it("paket dan masa aktif", () => {
    expect(planAllowsApi({ plan: "professional", active_until: null }, NOW)).toBe(true);
    expect(planAllowsApi({ plan: "enterprise", active_until: "2026-12-04T00:00:00Z" }, NOW)).toBe(true);
    expect(planAllowsApi({ plan: "enterprise", active_until: "2026-12-02T00:00:00Z" }, NOW)).toBe(false);
    for (const plan of ["trial", "starter", "legacy", undefined]) expect(planAllowsApi({ plan, active_until: null }, NOW)).toBe(false);
    expect(planAllowsApi(null, NOW)).toBe(false);
  });
  it("status kunci: dicabut mengalahkan kedaluwarsa", () => {
    expect(keyStatus({ revoked_at: null, expires_at: null }, NOW).code).toBe("active");
    expect(keyStatus({ revoked_at: null, expires_at: "2026-12-04T00:00:00Z" }, NOW).code).toBe("active");
    expect(keyStatus({ revoked_at: null, expires_at: "2026-12-03T00:00:00Z" }, NOW).code).toBe("expired");
    expect(keyStatus({ revoked_at: "2026-12-01T00:00:00Z", expires_at: "2026-11-01T00:00:00Z" }, NOW).code).toBe("revoked");
  });
  it("contoh siap tempel memakai alamat produksi dan header Bearer", () => {
    expect(curlExample(KEY)).toBe(`curl -H "Authorization: Bearer ${KEY}" https://dawwin.mshadianto.id/api/v1/reports`);
    expect(JSON.parse(mcpConfig(KEY))).toEqual({ mcpServers: { dawwin: { type: "http", url: "https://dawwin.mshadianto.id/mcp", headers: { Authorization: `Bearer ${KEY}` } } } });
    expect(claudeCodeCommand(KEY)).toBe(`claude mcp add --transport http dawwin https://dawwin.mshadianto.id/mcp --header "Authorization: Bearer ${KEY}"`);
  });
});
