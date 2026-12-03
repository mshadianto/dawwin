import { describe, it, expect, beforeAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const sql = (p) => readFileSync(new URL(p, import.meta.url), "utf-8");

const ALICE = "00000000-0000-0000-0000-0000000000a1"; // auditor, tenant A
const VERA = "00000000-0000-0000-0000-0000000000a2"; // viewer, tenant A
const BOB = "00000000-0000-0000-0000-0000000000b1"; // owner, tenant B
const NOBODY = "00000000-0000-0000-0000-0000000000c1"; // logged in, no tenant
const PENDING = "00000000-0000-0000-0000-0000000000d1"; // signed up, email not confirmed

let db, tenantA, tenantB;

async function asService(fn) {
  await db.exec("RESET ROLE; SET ROLE service_role");
  try { return await fn(); } finally { await db.exec("RESET ROLE"); }
}

async function as(userId, fn) {
  await db.exec("RESET ROLE");
  await db.query("SELECT set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claims', '', false)", [userId ?? ""]);
  await db.exec(userId ? "SET ROLE authenticated" : "SET ROLE anon");
  try { return await fn(); } finally { await db.exec("RESET ROLE"); }
}
const rows = async (q, p) => (await db.query(q, p)).rows;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(sql("./fixtures/supabase-stub.sql"));
  await db.exec(sql("./fixtures/legacy-schema.sql"));
  await db.exec(sql("./fixtures/legacy-ml-schema.sql"));
  // Pre-migration state: rows written through the old open policies.
  await db.exec(`
    INSERT INTO audit_documents (slug, data) VALUES ('default', '{"legacy":true}');
    INSERT INTO lha_reports (source_file, title) VALUES ('lama.pdf', 'Laporan lama');
    INSERT INTO lha_findings (report_id, title) SELECT id, 'Temuan lama' FROM lha_reports;
    INSERT INTO ml_workspaces (owner_id) VALUES ('anon');
    -- Keadaan live yang tidak tercermin di file schema: policy buatan dashboard
    -- dengan nama lain, dan constraint unik dengan nama lain.
    CREATE POLICY "Enable all" ON audit_documents FOR ALL USING (true) WITH CHECK (true);
    CREATE POLICY "Enable read access for all users" ON lha_findings FOR SELECT USING (true);
    CREATE POLICY "public ml" ON ml_experiments FOR ALL USING (true) WITH CHECK (true);
    ALTER TABLE audit_documents RENAME CONSTRAINT audit_documents_slug_key TO slug_unik_buatan_dashboard;
  `);
  await db.exec(sql("../supabase/migrations/0001_tenancy_rls.sql"));
  await db.exec(sql("../supabase/migrations/0002_ml_tenancy_rls.sql"));
  await db.exec(sql("../supabase/migrations/0003_api_keys.sql"));

  await db.exec(`INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    ('${ALICE}','alice@a.test', now()), ('${VERA}','vera@a.test', now()), ('${BOB}','bob@b.test', now()),
    ('${NOBODY}','nobody@x.test', now()), ('${PENDING}','pending@x.test', NULL)`);
  tenantA = (await rows("SELECT admin_create_tenant('Klien A','alice@a.test','pro', now() + interval '30 days') AS id"))[0].id;
  tenantB = (await rows("SELECT admin_create_tenant('Klien B','bob@b.test','pro', now() + interval '30 days') AS id"))[0].id;
  await db.query("INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'viewer')", [tenantA, VERA]);
  await db.query("UPDATE tenant_members SET role = 'auditor' WHERE user_id = $1", [ALICE]);
});

describe("isolasi tenant", () => {
  it("anon tidak bisa membaca atau menulis apa pun", async () => {
    await as(null, async () => {
      for (const t of ["audit_documents", "lha_reports", "lha_findings", "lha_fraud_indicators", "lha_risk_profiles", "ml_workspaces", "ml_experiments", "ml_run_log", "tenants", "tenant_members", "ai_usage"]) {
        await expect(db.query(`SELECT * FROM ${t}`), t).rejects.toThrow(/permission denied/);
      }
      await expect(db.query("INSERT INTO audit_documents (slug, data) VALUES ('x','{}')")).rejects.toThrow();
    });
  });

  it("data lama tidak terlihat oleh tenant baru, tetapi tidak dihapus", async () => {
    expect(await as(ALICE, () => rows("SELECT * FROM lha_reports"))).toEqual([]);
    expect(await as(ALICE, () => rows("SELECT * FROM audit_documents"))).toEqual([]);
    const legacy = await rows("SELECT t.name FROM lha_reports r JOIN tenants t ON t.id = r.tenant_id WHERE r.source_file = 'lama.pdf'");
    expect(legacy).toEqual([{ name: "Legacy (pra-migrasi)" }]);
  });

  it("auditor menulis ke tenantnya sendiri tanpa menyebut tenant_id", async () => {
    await as(ALICE, () => db.query("INSERT INTO audit_documents (slug, data) VALUES ('default', '{\"a\":1}')"));
    const [row] = await rows("SELECT tenant_id FROM audit_documents WHERE data = '{\"a\":1}'");
    expect(row.tenant_id).toBe(tenantA);
  });

  it("dua tenant boleh memakai slug yang sama dan tidak saling melihat", async () => {
    await as(BOB, () => db.query("INSERT INTO audit_documents (slug, data) VALUES ('default', '{\"b\":1}')"));
    expect(await as(ALICE, () => rows("SELECT data FROM audit_documents"))).toEqual([{ data: { a: 1 } }]);
    expect(await as(BOB, () => rows("SELECT data FROM audit_documents"))).toEqual([{ data: { b: 1 } }]);
  });

  it("tenant lain tidak bisa mengubah atau menghapus baris", async () => {
    await as(BOB, () => db.exec("UPDATE audit_documents SET data = '{\"hacked\":1}'; DELETE FROM audit_documents WHERE data = '{\"a\":1}'"));
    expect(await as(ALICE, () => rows("SELECT data FROM audit_documents"))).toEqual([{ data: { a: 1 } }]);
  });

  it("menulis dengan tenant_id milik tenant lain ditolak", async () => {
    await expect(as(BOB, () => db.query("INSERT INTO lha_reports (source_file, tenant_id) VALUES ('curi.pdf', $1)", [tenantA]))).rejects.toThrow(/row-level security/);
    await expect(as(BOB, () => db.query("UPDATE audit_documents SET tenant_id = $1", [tenantA]))).rejects.toThrow(/row-level security/);
  });

  it("temuan tidak bisa ditempelkan ke laporan tenant lain", async () => {
    await as(ALICE, () => db.query("INSERT INTO lha_reports (source_file, title) VALUES ('a.pdf','A')"));
    const [{ id }] = await rows("SELECT id FROM lha_reports WHERE source_file = 'a.pdf'");
    await expect(as(BOB, () => db.query("INSERT INTO lha_findings (report_id, title) VALUES ($1, 'sisipan')", [id]))).rejects.toThrow(/foreign key/);
    await as(ALICE, () => db.query("INSERT INTO lha_findings (report_id, title) VALUES ($1, 'sah')", [id]));
    expect(await as(BOB, () => rows("SELECT * FROM lha_findings"))).toEqual([]);
  });

  it("viewer bisa membaca tetapi tidak bisa menulis atau menghapus", async () => {
    expect((await as(VERA, () => rows("SELECT * FROM audit_documents"))).length).toBe(1);
    await expect(as(VERA, () => db.query("INSERT INTO lha_reports (source_file) VALUES ('v.pdf')"))).rejects.toThrow(/row-level security/);
    await as(VERA, () => db.exec("UPDATE audit_documents SET data = '{\"v\":1}'; DELETE FROM audit_documents; DELETE FROM lha_reports"));
    expect(await as(ALICE, () => rows("SELECT data FROM audit_documents"))).toEqual([{ data: { a: 1 } }]);
    expect((await as(ALICE, () => rows("SELECT * FROM lha_reports"))).length).toBe(1);
  });

  it("temuan tidak bisa dipindahkan ke laporan tenant lain", async () => {
    await as(BOB, () => db.query("INSERT INTO lha_reports (source_file) VALUES ('b.pdf')"));
    await as(BOB, () => db.exec("INSERT INTO lha_findings (report_id, title) SELECT id, 'milik B' FROM lha_reports"));
    const [{ id: reportA }] = await rows("SELECT id FROM lha_reports WHERE source_file = 'a.pdf'");
    await expect(as(BOB, () => db.query("UPDATE lha_findings SET report_id = $1", [reportA]))).rejects.toThrow(/foreign key/);
  });

  it("TRUNCATE (yang melewati RLS) tidak tersedia bagi user", async () => {
    await expect(as(BOB, () => db.exec("TRUNCATE audit_documents"))).rejects.toThrow(/permission denied/);
    await expect(as(BOB, () => db.exec("TRUNCATE ml_experiments CASCADE"))).rejects.toThrow(/permission denied/);
  });

  it("tulis dari salinan basi ditolak lewat nomor versi", async () => {
    const [{ version }] = await as(ALICE, () => rows("SELECT version FROM audit_documents"));
    const write = (data) => as(ALICE, () => rows(
      "UPDATE audit_documents SET data = $1 WHERE slug = 'default' AND version = $2 RETURNING version", [data, version]));
    expect(await write('{"a":2}')).toEqual([{ version: version + 1 }]); // penulis pertama menang
    expect(await write('{"a":"basi"}')).toEqual([]);                    // penulis kedua, versi lama: 0 baris
    expect(await as(ALICE, () => rows("SELECT data FROM audit_documents"))).toEqual([{ data: { a: 2 } }]);
    await as(ALICE, () => db.exec("UPDATE audit_documents SET data = '{\"a\":1}'"));
  });

  it("tidak ada policy lama yang tersisa di tabel data", async () => {
    // Policy PERMISSIVE hanya empat tenant_*. Policy api_token_no_* (0003) wajib RESTRICTIVE:
    // hanya mempersempit, tidak pernah membuka akses.
    const left = await rows(`SELECT tablename, policyname FROM pg_policies
      WHERE schemaname = 'public' AND tablename NOT IN ('tenants','tenant_members','ai_usage')
        AND permissive = 'PERMISSIVE'
        AND policyname NOT IN ('tenant_select','tenant_insert','tenant_update','tenant_delete')`);
    expect(left).toEqual([]);
    const extra = await rows(`SELECT DISTINCT policyname, permissive FROM pg_policies
      WHERE schemaname = 'public' AND policyname NOT IN ('tenant_select','tenant_insert','tenant_update','tenant_delete')
        AND tablename NOT IN ('tenants','tenant_members','ai_usage') ORDER BY 1`);
    expect(extra).toEqual([
      { policyname: "api_token_no_delete", permissive: "RESTRICTIVE" },
      { policyname: "api_token_no_insert", permissive: "RESTRICTIVE" },
      { policyname: "api_token_no_update", permissive: "RESTRICTIVE" },
    ]);
    const counts = await rows(`SELECT tablename, count(*)::int AS n FROM pg_policies
      WHERE schemaname = 'public' AND permissive = 'PERMISSIVE' AND tablename NOT IN ('tenants','tenant_members','ai_usage') GROUP BY 1`);
    expect(counts.length).toBe(8);
    for (const c of counts) expect(c.n, c.tablename).toBe(4);
  });

  it("email yang belum terkonfirmasi tidak bisa dijadikan owner tenant", async () => {
    await expect(db.query("SELECT admin_create_tenant('Palsu','pending@x.test','pro', null)")).rejects.toThrow(/belum terkonfirmasi/);
  });

  it("user login tanpa tenant tidak melihat dan tidak bisa menulis apa pun", async () => {
    expect(await as(NOBODY, () => rows("SELECT * FROM audit_documents"))).toEqual([]);
    await expect(as(NOBODY, () => db.query("INSERT INTO audit_documents (slug, data) VALUES ('n','{}')"))).rejects.toThrow();
  });

  it("anggota tidak bisa mengubah keanggotaan, peran, atau paket", async () => {
    await expect(as(VERA, () => db.query("UPDATE tenant_members SET role = 'owner' WHERE user_id = $1", [VERA]))).rejects.toThrow(/permission denied/);
    await expect(as(BOB, () => db.query("INSERT INTO tenant_members (tenant_id, user_id) VALUES ($1, $2)", [tenantA, BOB]))).rejects.toThrow(/permission denied/);
    await expect(as(ALICE, () => db.exec("UPDATE tenants SET ai_monthly_quota = 999999"))).rejects.toThrow(/permission denied/);
    await expect(as(ALICE, () => db.query("SELECT admin_create_tenant('X','alice@a.test','pro', null)"))).rejects.toThrow(/permission denied/);
    expect(await as(ALICE, () => rows("SELECT name FROM tenants"))).toEqual([{ name: "Klien A" }]);
  });

  it("tabel ML mengikuti aturan yang sama", async () => {
    await as(ALICE, () => db.query("INSERT INTO ml_workspaces (owner_id, name) VALUES ($1, 'WS A')", [ALICE]));
    expect(await as(BOB, () => rows("SELECT * FROM ml_workspaces"))).toEqual([]);
    const [{ id }] = await as(ALICE, () => rows("SELECT id FROM ml_workspaces"));
    await expect(as(BOB, () => db.query("INSERT INTO ml_experiments (workspace_id, experiment_name) VALUES ($1, 'x')", [id]))).rejects.toThrow(/foreign key/);
  });
});

describe("kuota AI", () => {
  const MODEL = "llama-3.3-70b-versatile";
  const consume = (u) => asService(async () => (await rows("SELECT consume_ai_quota($1, $2) AS r", [u, MODEL]))[0].r);

  it("hanya service role yang bisa memanggil fungsi kuota", async () => {
    for (const who of [null, ALICE, VERA]) {
      await expect(as(who, () => db.query("SELECT consume_ai_quota($1, $2)", [ALICE, MODEL]))).rejects.toThrow(/permission denied/);
      await expect(as(who, () => db.query("SELECT refund_ai_quota($1, 1)", [ALICE]))).rejects.toThrow(/permission denied/);
    }
  });

  it("user tanpa tenant ditolak", async () => {
    expect(await consume(NOBODY)).toEqual({ allowed: false, reason: "no_tenant" });
  });

  it("mencatat pemakaian dan menolak setelah kuota bulanan habis", async () => {
    await db.query("UPDATE tenants SET ai_monthly_quota = 2 WHERE id = $1", [tenantB]);
    expect(await consume(BOB)).toMatchObject({ allowed: true, remaining: 1 });
    expect(await consume(BOB)).toMatchObject({ allowed: true, remaining: 0 });
    expect(await consume(BOB)).toEqual({ allowed: false, reason: "quota_exceeded" });
    expect((await rows("SELECT count(*)::int AS n FROM ai_usage WHERE tenant_id = $1", [tenantB]))[0].n).toBe(2);
  });

  it("refund mengembalikan satu pemakaian, hanya untuk pemilik catatan itu", async () => {
    const [{ id }] = await rows("SELECT id FROM ai_usage WHERE tenant_id = $1 ORDER BY id DESC LIMIT 1", [tenantB]);
    const refund = (u) => asService(async () => (await rows("SELECT refund_ai_quota($1, $2) AS ok", [u, id]))[0].ok);
    expect(await refund(ALICE)).toBe(false);
    expect(await refund(BOB)).toBe(true);
    expect(await refund(BOB)).toBe(false);
    expect((await consume(BOB)).allowed).toBe(true);
  });

  it("kuota satu tenant tidak memengaruhi tenant lain", async () => {
    expect((await consume(ALICE)).allowed).toBe(true);
  });

  it("menolak tenant yang masa aktifnya habis", async () => {
    await db.query("UPDATE tenants SET active_until = now() - interval '1 day' WHERE id = $1", [tenantA]);
    expect(await consume(ALICE)).toEqual({ allowed: false, reason: "subscription_inactive" });
    await db.query("UPDATE tenants SET active_until = now() + interval '30 days' WHERE id = $1", [tenantA]);
  });

  it("membatasi 10 panggilan per menit per user", async () => {
    await db.query("UPDATE tenants SET ai_monthly_quota = 1000 WHERE id = $1", [tenantA]);
    await db.query("DELETE FROM ai_usage WHERE tenant_id = $1", [tenantA]);
    for (let i = 0; i < 10; i++) expect((await consume(ALICE)).allowed).toBe(true);
    expect(await consume(ALICE)).toEqual({ allowed: false, reason: "rate_limited" });
  });

  it("anggota bisa melihat pemakaian tenantnya tetapi tidak bisa mengubahnya", async () => {
    expect((await as(VERA, () => rows("SELECT * FROM ai_usage"))).length).toBe(10);
    expect(await as(BOB, () => rows("SELECT * FROM ai_usage WHERE tenant_id = $1", [tenantA]))).toEqual([]);
    await expect(as(ALICE, () => db.exec("DELETE FROM ai_usage"))).rejects.toThrow(/permission denied/);
  });
});

describe("API key (spec 005)", () => {
  const OLA = "00000000-0000-0000-0000-0000000000a3"; // admin, tenant A
  const sha = (k) => rows("SELECT encode(sha256(convert_to($1, 'UTF8')), 'hex') AS h", [k]).then(r => r[0].h);
  const resolve = async (hash) => {
    await db.exec("RESET ROLE; SET ROLE dawwin_api_resolver");
    try { return (await rows("SELECT api_key_resolve($1) AS r", [hash]))[0].r; } finally { await db.exec("RESET ROLE"); }
  };
  // Token API: JWT buatan Edge Function, berjalan sebagai pembuat kunci dengan klaim dwk_*.
  const asToken = async (userId, scope, keyId, fn) => {
    await db.exec("RESET ROLE");
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claims', $2, false)",
      [userId, JSON.stringify({ sub: userId, role: "authenticated", dwk_scope: scope, dwk_key_id: keyId })]);
    await db.exec("SET ROLE authenticated");
    try { return await fn(); } finally { await db.exec("RESET ROLE"); await db.query("SELECT set_config('request.jwt.claims', '', false)"); }
  };
  const write = (userId, scope, keyId, id, fields) => asToken(userId, scope, keyId, async () => (await rows("SELECT api_finding_write($1, $2::jsonb) AS r", [id, JSON.stringify(fields)]))[0].r);
  const create = (who, ...args) => as(who, async () => (await rows("SELECT create_api_key($1, $2, $3) AS r", [args[0], args[1] ?? "read", args[2] ?? null]))[0].r);
  let keyA, hashA;

  beforeAll(async () => {
    await db.exec(`INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('${OLA}','ola@a.test', now())`);
    await db.query("INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'admin')", [tenantA, OLA]);
    await db.query("UPDATE tenants SET plan = 'professional', active_until = now() + interval '30 days' WHERE id = ANY($1)", [[tenantA, tenantB]]);
  });

  it("admin membuat kunci; kunci tampil sekali dan hanya hash yang tersimpan", async () => {
    keyA = await create(OLA, "  n8n produksi  ", "read", 30);
    expect(keyA.key).toMatch(/^dwk_[0-9a-f]{64}$/);
    expect(keyA).toMatchObject({ name: "n8n produksi", scope: "read", key_prefix: keyA.key.slice(0, 12) });
    hashA = await sha(keyA.key);
    expect(hashA).toBe(createHash("sha256").update(keyA.key).digest("hex"));          // sama dengan hash yang dihitung Edge Function
    const [stored] = await rows("SELECT * FROM api_keys WHERE id = $1", [keyA.id]);
    expect(stored.key_hash).toBe(hashA);
    expect(JSON.stringify(stored)).not.toContain(keyA.key);
    expect(stored.tenant_id).toBe(tenantA);
    expect(stored.created_by).toBe(OLA);
    expect(new Date(stored.expires_at) - Date.now()).toBeGreaterThan(29 * 864e5);
    const other = await create(OLA, "kedua");
    expect(other.key).not.toBe(keyA.key);
  });

  it("auditor, viewer, user tanpa tenant, dan anon tidak bisa membuat kunci", async () => {
    for (const who of [ALICE, VERA, NOBODY]) await expect(create(who, "x")).rejects.toThrow(/owner atau admin/);
    await expect(as(null, () => db.query("SELECT create_api_key('x')"))).rejects.toThrow(/permission denied/);
  });

  it("masukan tidak valid ditolak", async () => {
    await expect(create(OLA, "   ")).rejects.toThrow(/Nama kunci/);
    await expect(create(OLA, "x".repeat(61))).rejects.toThrow(/Nama kunci/);
    await expect(create(OLA, "x", "admin")).rejects.toThrow(/Scope/);
    await expect(create(OLA, "x", "read", 0)).rejects.toThrow(/Masa berlaku/);
    await expect(create(OLA, "x", "read", 3651)).rejects.toThrow(/Masa berlaku/);
  });

  it("tabel tidak terbaca langsung; daftar hanya untuk owner/admin tenant sendiri dan tanpa hash", async () => {
    for (const who of [OLA, ALICE, BOB]) await expect(as(who, () => rows("SELECT * FROM api_keys"))).rejects.toThrow(/permission denied/);
    const list = await as(OLA, () => rows("SELECT * FROM list_api_keys()"));
    expect(list.map(k => k.name).sort()).toEqual(["kedua", "n8n produksi"]);
    expect(Object.keys(list[0]).sort()).toEqual(["created_at", "created_by_email", "expires_at", "id", "key_prefix", "last_used_at", "name", "revoked_at", "scope"]);
    expect(list[0].created_by_email).toBe("ola@a.test");
    expect(await as(BOB, () => rows("SELECT * FROM list_api_keys()"))).toEqual([]);      // owner tenant lain
    expect(await as(ALICE, () => rows("SELECT * FROM list_api_keys()"))).toEqual([]);    // auditor tenant sama
    await expect(as(null, () => rows("SELECT * FROM list_api_keys()"))).rejects.toThrow(/permission denied/);
  });

  it("resolve hanya untuk role resolver (bukan user, bukan service role) dan mengembalikan identitas pembuat kunci", async () => {
    for (const who of [null, OLA, BOB]) await expect(as(who, () => db.query("SELECT api_key_resolve($1)", [hashA]))).rejects.toThrow(/permission denied/);
    await expect(asService(() => db.query("SELECT api_key_resolve($1)", [hashA]))).rejects.toThrow(/permission denied/);
    // Role resolver tidak bisa apa-apa selain itu.
    await db.exec("RESET ROLE; SET ROLE dawwin_api_resolver");
    try {
      for (const q of ["SELECT * FROM api_keys", "SELECT * FROM tenants", "SELECT * FROM audit_documents", "SELECT create_api_key('x')", "SELECT * FROM list_api_keys()"]) await expect(db.query(q)).rejects.toThrow(/permission denied/);
    } finally { await db.exec("RESET ROLE"); }
    const r = await resolve(hashA);
    expect(r).toMatchObject({ ok: true, key_id: keyA.id, key_name: "n8n produksi", scope: "read", user_id: OLA, role: "admin" });
    expect(r.tenant).toMatchObject({ id: tenantA, name: "Klien A", plan: "professional" });
    expect((await rows("SELECT last_used_at, window_count FROM api_keys WHERE id = $1", [keyA.id]))[0]).toMatchObject({ window_count: 1 });
    expect((await rows("SELECT last_used_at FROM api_keys WHERE id = $1", [keyA.id]))[0].last_used_at).not.toBeNull();
  });

  it("kunci tak dikenal atau berformat salah = invalid", async () => {
    expect(await resolve("0".repeat(64))).toEqual({ ok: false, reason: "invalid" });
    for (const bad of [null, "", "abc", hashA.toUpperCase(), hashA + "0", "' OR 1=1 --"]) expect(await resolve(bad)).toEqual({ ok: false, reason: "invalid" });
  });

  it("batas laju 60 per 60 detik per kunci, lalu pulih di jendela berikutnya", async () => {
    await db.query("UPDATE api_keys SET window_count = 59 WHERE id = $1", [keyA.id]);
    expect((await resolve(hashA)).ok).toBe(true);
    expect(await resolve(hashA)).toEqual({ ok: false, reason: "rate_limited" });
    expect((await rows("SELECT window_count FROM api_keys WHERE id = $1", [keyA.id]))[0].window_count).toBe(60);
    await db.query("UPDATE api_keys SET window_start = now() - interval '61 seconds' WHERE id = $1", [keyA.id]);
    expect((await resolve(hashA)).ok).toBe(true);
    expect((await rows("SELECT window_count FROM api_keys WHERE id = $1", [keyA.id]))[0].window_count).toBe(1);
  });

  it("paket, masa langganan, kedaluwarsa, dan keanggotaan pembuat diperiksa di setiap permintaan", async () => {
    await db.query("UPDATE tenants SET plan = 'trial' WHERE id = $1", [tenantA]);
    expect(await resolve(hashA)).toEqual({ ok: false, reason: "plan" });
    await expect(create(OLA, "x")).rejects.toThrow(/Professional dan Enterprise/);
    await db.query("UPDATE tenants SET plan = 'enterprise', active_until = now() - interval '1 day' WHERE id = $1", [tenantA]);
    expect(await resolve(hashA)).toEqual({ ok: false, reason: "subscription_inactive" });
    await expect(create(OLA, "x")).rejects.toThrow(/langganan/);
    await db.query("UPDATE tenants SET active_until = NULL WHERE id = $1", [tenantA]);
    expect((await resolve(hashA)).ok).toBe(true);

    await db.query("UPDATE api_keys SET expires_at = now() - interval '1 second' WHERE id = $1", [keyA.id]);
    expect(await resolve(hashA)).toEqual({ ok: false, reason: "expired" });
    await db.query("UPDATE api_keys SET expires_at = NULL WHERE id = $1", [keyA.id]);

    await db.query("DELETE FROM tenant_members WHERE user_id = $1", [OLA]);
    expect(await resolve(hashA)).toEqual({ ok: false, reason: "orphaned" });
    // Pindah ke tenant lain: kunci lama tidak ikut membuka tenant barunya.
    await db.query("INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'admin')", [tenantB, OLA]);
    expect(await resolve(hashA)).toEqual({ ok: false, reason: "orphaned" });
    await db.query("DELETE FROM tenant_members WHERE user_id = $1", [OLA]);
    // Turun peran: kunci mati selama pembuatnya bukan owner/admin.
    for (const role of ["viewer", "auditor"]) {
      await db.query("INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, user_id) DO UPDATE SET role = EXCLUDED.role", [tenantA, OLA, role]);
      expect(await resolve(hashA)).toEqual({ ok: false, reason: "orphaned" });
    }
    await db.query("UPDATE tenant_members SET role = 'admin' WHERE user_id = $1", [OLA]);
    expect(await resolve(hashA)).toMatchObject({ ok: true, role: "admin" });
    // Akun diblokir: JWT buatan Edge Function tidak lewat GoTrue, jadi diperiksa di sini.
    await db.query("UPDATE auth.users SET banned_until = now() + interval '1 day' WHERE id = $1", [OLA]);
    expect(await resolve(hashA)).toEqual({ ok: false, reason: "orphaned" });
    await db.query("UPDATE auth.users SET banned_until = now() - interval '1 day' WHERE id = $1", [OLA]);
    expect((await resolve(hashA)).ok).toBe(true);
    await db.query("UPDATE auth.users SET banned_until = NULL WHERE id = $1", [OLA]);
  });

  it("token API (apa pun scope-nya) tidak bisa menulis atau menghapus langsung di tabel data, dan tidak bisa mengelola kunci", async () => {
    const [doc] = await rows("SELECT id FROM audit_documents WHERE tenant_id = $1 LIMIT 1", [tenantA]);
    for (const scope of ["read", "write"]) {
      await asToken(OLA, scope, keyA.id, async () => {
        expect((await rows("SELECT id FROM audit_documents")).map(r => r.id)).toContain(doc.id);          // baca tetap tunduk pada RLS tenant
        expect((await rows("SELECT id FROM audit_documents WHERE tenant_id = $1", [tenantB]))).toEqual([]);
        await expect(db.query("INSERT INTO audit_documents (slug, data) VALUES ('api', '{}')")).rejects.toThrow(/row-level security/);
        await expect(db.query("INSERT INTO lha_reports (source_file, title) VALUES ('api.pdf', 'x')")).rejects.toThrow(/row-level security/);
        await expect(db.query("INSERT INTO ml_workspaces (owner_id) VALUES ('api')")).rejects.toThrow(/row-level security/);
        expect((await db.query("UPDATE audit_documents SET data = '{}' WHERE id = $1", [doc.id])).affectedRows).toBe(0);
        expect((await db.query("DELETE FROM audit_documents WHERE id = $1", [doc.id])).affectedRows).toBe(0);
        expect((await db.query("DELETE FROM lha_reports")).affectedRows).toBe(0);
        await expect(db.query("SELECT create_api_key('dari token', 'write')")).rejects.toThrow(/tidak bisa mengelola/);
        expect(await rows("SELECT * FROM list_api_keys()")).toEqual([]);
        expect((await rows("SELECT revoke_api_key($1) AS ok", [keyA.id]))[0].ok).toBe(false);
        expect(await rows("SELECT * FROM list_api_audit_log()")).toEqual([]);
      });
    }
    // Sesi login biasa (tanpa klaim token) tetap bisa menulis seperti sebelumnya.
    expect((await as(OLA, () => db.query("UPDATE audit_documents SET data = data WHERE id = $1", [doc.id]))).affectedRows).toBe(1);
    expect((await rows("SELECT policyname FROM pg_policies WHERE policyname LIKE 'api_token_no_%'")).length).toBe(24);   // 8 tabel x 3
  });

  describe("tulis temuan lewat fungsi atomik", () => {
    let wkey, docId;
    beforeAll(async () => {
      wkey = await create(OLA, "integrasi tulis", "write");
      await db.query("DELETE FROM audit_documents WHERE tenant_id = $1", [tenantA]);
      docId = (await rows("INSERT INTO audit_documents (tenant_id, slug, data) VALUES ($1, 'default', $2::jsonb) RETURNING id",
        [tenantA, JSON.stringify({ auditInfo: { title: "Audit X" }, findings: [{ id: "F001", title: "Lama", condition: "c", status: "open", rating: "high" }, { id: "F007", title: "Tujuh" }, { id: "X-9", title: "ID asing" }] })]))[0].id;
    });
    const doc = async () => (await rows("SELECT data, version FROM audit_documents WHERE id = $1", [docId]))[0];

    it("hanya token write dari kunci hidup milik pemanggil; sesi biasa dan token read ditolak", async () => {
      expect(await as(OLA, async () => (await rows("SELECT api_finding_write(NULL, $1::jsonb) AS r", ['{"title":"a","condition":"b"}']))[0].r)).toEqual({ ok: false, reason: "scope" });
      expect(await write(OLA, "read", keyA.id, null, { title: "a", condition: "b" })).toEqual({ ok: false, reason: "scope" });
      expect(await write(OLA, "write", keyA.id, null, { title: "a", condition: "b" })).toEqual({ ok: false, reason: "scope" });      // klaim write, kunci aslinya read
      expect(await write(BOB, "write", wkey.id, null, { title: "a", condition: "b" })).toEqual({ ok: false, reason: "scope" });       // kunci orang lain
      expect(await write(ALICE, "write", wkey.id, null, { title: "a", condition: "b" })).toEqual({ ok: false, reason: "scope" });     // rekan satu tenant yang boleh menulis, tetapi bukan pembuat kunci
      expect(await write(OLA, "read", wkey.id, null, { title: "a", condition: "b" })).toEqual({ ok: false, reason: "scope" });        // klaim read, walau menunjuk kunci write
      await expect(as(null, () => db.query("SELECT api_finding_write(NULL, '{}'::jsonb)"))).rejects.toThrow(/permission denied/);
      expect((await doc()).data.findings.length).toBe(3);
    });

    it("menambah temuan: ID berikutnya, nilai bawaan, penanda sumber, versi naik, tercatat di jejak", async () => {
      const before = await doc();
      const r = await write(OLA, "write", wkey.id, null, { title: "Dari tiket", condition: "Kondisi", rating: "low" });
      expect(r.ok).toBe(true);
      expect(r.finding).toMatchObject({ id: "F008", title: "Dari tiket", condition: "Kondisi", rating: "low", status: "open", source: "api", criteria: "", cosoComponents: [] });
      expect(r.finding.createdDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      const after = await doc();
      expect(Number(after.version)).toBe(Number(before.version) + 1);
      expect(Number(r.version)).toBe(Number(after.version));
      expect(after.data.findings.map(f => f.id)).toEqual(["F001", "F007", "X-9", "F008"]);
      expect(after.data.auditInfo).toEqual({ title: "Audit X" });                           // bagian lain dokumen utuh
      const [log] = await rows("SELECT * FROM api_audit_log ORDER BY id DESC LIMIT 1");
      expect(log).toMatchObject({ tenant_id: tenantA, key_id: wkey.id, action: "finding.create", finding_id: "F008" });
      expect(Number(log.version_before)).toBe(Number(before.version));
      expect(Number(log.version_after)).toBe(Number(after.version));
    });

    it("mengubah temuan: hanya field yang dikirim; yang lain tetap", async () => {
      const r = await write(OLA, "write", wkey.id, "F001", { status: "in_progress", managementResponse: "Sedang ditangani" });
      expect(r.finding).toMatchObject({ id: "F001", title: "Lama", condition: "c", rating: "high", status: "in_progress", managementResponse: "Sedang ditangani" });
      expect((await doc()).data.findings[0]).toEqual(r.finding);
      expect((await doc()).data.findings.length).toBe(4);
      expect((await rows("SELECT action, finding_id FROM api_audit_log ORDER BY id DESC LIMIT 1"))[0]).toEqual({ action: "finding.update", finding_id: "F001" });
    });

    it("validasi: field tak dikenal, tipe salah, terlalu panjang, enum, kosong, ID", async () => {
      const v = (id, f) => write(OLA, "write", wkey.id, id, f);
      const version = (await doc()).version;
      expect(await v(null, { title: "a", condition: "b", id: "F999" })).toEqual({ ok: false, reason: "validation", detail: "id" });
      expect(await v(null, { title: "a", condition: "b", cosoComponents: "x" })).toEqual({ ok: false, reason: "validation", detail: "cosoComponents" });
      expect(await v(null, { title: "a", condition: 5 })).toEqual({ ok: false, reason: "validation", detail: "condition" });
      expect(await v(null, { title: "a", condition: "x".repeat(5001) })).toEqual({ ok: false, reason: "validation", detail: "condition" });
      expect(await v(null, { title: "a", condition: "b", rating: "critical" })).toEqual({ ok: false, reason: "validation", detail: "rating" });
      expect(await v("F001", { status: "selesai" })).toEqual({ ok: false, reason: "validation", detail: "status" });
      expect(await v(null, { title: "  ", condition: "b" })).toEqual({ ok: false, reason: "validation", detail: "title/condition" });
      expect(await v(null, { title: "a" })).toEqual({ ok: false, reason: "validation", detail: "title/condition" });
      expect(await v("F001", {})).toEqual({ ok: false, reason: "validation", detail: "body" });
      expect(await v("F002", { status: "closed" })).toEqual({ ok: false, reason: "not_found" });
      expect(await v("X-9", { status: "closed" })).toEqual({ ok: false, reason: "not_found" });
      expect(await v("F001'; DROP TABLE api_keys; --", { status: "closed" })).toEqual({ ok: false, reason: "not_found" });
      expect((await doc()).version).toBe(version);                                           // tidak ada yang tertulis
    });

    it("ID ganda, dokumen rusak, dan dokumen belum ada tidak pernah ditimpa", async () => {
      await db.query("UPDATE audit_documents SET data = jsonb_set(data, '{findings}', data->'findings' || '[{\"id\":\"F007\"}]'::jsonb) WHERE id = $1", [docId]);
      expect(await write(OLA, "write", wkey.id, "F007", { status: "closed" })).toEqual({ ok: false, reason: "duplicate_id" });
      const good = (await doc()).data;
      await db.query("UPDATE audit_documents SET data = '{\"findings\": \"bukan array\"}' WHERE id = $1", [docId]);
      expect(await write(OLA, "write", wkey.id, null, { title: "a", condition: "b" })).toEqual({ ok: false, reason: "bad_document" });
      expect((await doc()).data).toEqual({ findings: "bukan array" });
      await db.query("UPDATE audit_documents SET slug = 'lain' WHERE id = $1", [docId]);
      expect(await write(OLA, "write", wkey.id, null, { title: "a", condition: "b" })).toEqual({ ok: false, reason: "no_document" });
      await db.query("UPDATE audit_documents SET slug = 'default', data = $2::jsonb WHERE id = $1", [docId, JSON.stringify(good)]);
    });

    it("kunci dicabut atau pembuat turun menjadi viewer: tulis berhenti; jejak hanya terbaca owner/admin tenant itu", async () => {
      await db.query("UPDATE tenant_members SET role = 'viewer' WHERE user_id = $1", [OLA]);
      expect(await write(OLA, "write", wkey.id, "F001", { status: "closed" })).toEqual({ ok: false, reason: "scope" });
      await db.query("UPDATE tenant_members SET role = 'admin' WHERE user_id = $1", [OLA]);
      const log = await as(OLA, () => rows("SELECT * FROM list_api_audit_log()"));
      expect(log.map(l => [l.action, l.finding_id, l.key_name])).toEqual([["finding.update", "F001", "integrasi tulis"], ["finding.create", "F008", "integrasi tulis"]]);
      expect(await as(BOB, () => rows("SELECT * FROM list_api_audit_log()"))).toEqual([]);
      expect(await as(ALICE, () => rows("SELECT * FROM list_api_audit_log()"))).toEqual([]);
      for (const who of [OLA, BOB]) await expect(as(who, () => rows("SELECT * FROM api_audit_log"))).rejects.toThrow(/permission denied/);
      await as(OLA, () => db.query("SELECT revoke_api_key($1)", [wkey.id]));
      expect(await write(OLA, "write", wkey.id, "F001", { status: "closed" })).toEqual({ ok: false, reason: "scope" });
      expect((await doc()).data.findings[0].status).toBe("in_progress");
    });
  });

  it("cabut: hanya owner/admin tenant yang sama; setelah dicabut kunci mati", async () => {
    expect(await as(BOB, async () => (await rows("SELECT revoke_api_key($1) AS ok", [keyA.id]))[0].ok)).toBe(false);
    expect(await as(ALICE, async () => (await rows("SELECT revoke_api_key($1) AS ok", [keyA.id]))[0].ok)).toBe(false);
    expect((await resolve(hashA)).ok).toBe(true);
    expect(await as(OLA, async () => (await rows("SELECT revoke_api_key($1) AS ok", [keyA.id]))[0].ok)).toBe(true);
    expect(await resolve(hashA)).toEqual({ ok: false, reason: "revoked" });
    const [row] = await rows("SELECT revoked_at, revoked_by FROM api_keys WHERE id = $1", [keyA.id]);
    expect(row.revoked_by).toBe(OLA);
    expect(await as(OLA, async () => (await rows("SELECT revoke_api_key($1) AS ok", [keyA.id]))[0].ok)).toBe(true);     // idempoten
    expect((await rows("SELECT revoked_at FROM api_keys WHERE id = $1", [keyA.id]))[0].revoked_at).toEqual(row.revoked_at);
  });

  it("maksimal 20 kunci dibuat per tenant per 24 jam", async () => {
    await db.query("INSERT INTO api_keys (tenant_id, created_by, name, key_prefix, key_hash, revoked_at) SELECT $1, $2, 'bekas', 'dwk_b', md5(g::text) || md5(g::text || 'x'), now() FROM generate_series(1, 20) g", [tenantB, BOB]);
    await expect(create(BOB, "ke-21")).rejects.toThrow(/Terlalu banyak API key dibuat hari ini/);
    await db.query("UPDATE api_keys SET created_at = now() - interval '25 hours' WHERE tenant_id = $1", [tenantB]);
  });

  it("maksimal 10 kunci aktif per tenant; yang dicabut tidak dihitung; tenant lain tidak terpengaruh", async () => {
    const active = (await rows("SELECT count(*)::int AS n FROM api_keys WHERE tenant_id = $1 AND revoked_at IS NULL", [tenantA]))[0].n;
    for (let i = active; i < 10; i++) await create(OLA, `k${i}`);
    await expect(create(OLA, "kelebihan")).rejects.toThrow(/Maksimal 10/);
    expect((await create(BOB, "milik B", "write")).scope).toBe("write");
    const [{ id }] = await rows("SELECT id FROM api_keys WHERE tenant_id = $1 AND revoked_at IS NULL LIMIT 1", [tenantA]);
    await as(OLA, () => db.query("SELECT revoke_api_key($1)", [id]));
    expect((await create(OLA, "pengganti")).name).toBe("pengganti");
  });

  it("menghapus tenant menghapus kuncinya", async () => {
    const t = (await rows("INSERT INTO tenants (name, plan) VALUES ('Sementara', 'professional') RETURNING id"))[0].id;
    await db.query("INSERT INTO api_keys (tenant_id, created_by, name, key_prefix, key_hash) VALUES ($1, $2, 'x', 'dwk_x', $3)", [t, BOB, "f".repeat(64)]);
    await db.query("DELETE FROM tenants WHERE id = $1", [t]);
    expect(await resolve("f".repeat(64))).toEqual({ ok: false, reason: "invalid" });
  });

  it("menghapus akun pembuat mematikan kunci tetapi tidak menghapus barisnya", async () => {
    const TMP = "00000000-0000-0000-0000-0000000000e1";
    await db.exec(`INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('${TMP}','tmp@b.test', now())`);
    await db.query("INSERT INTO api_keys (tenant_id, created_by, name, key_prefix, key_hash) VALUES ($1, $2, 'y', 'dwk_y', $3)", [tenantB, TMP, "e".repeat(64)]);
    await db.query("DELETE FROM auth.users WHERE id = $1", [TMP]);
    expect((await rows("SELECT created_by FROM api_keys WHERE key_hash = $1", ["e".repeat(64)]))[0].created_by).toBeNull();
    expect(await resolve("e".repeat(64))).toEqual({ ok: false, reason: "orphaned" });
  });
});
