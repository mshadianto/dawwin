-- DAWWIN 0003 — API key per tenant untuk REST API dan server MCP.
-- Spec: docs/specs/005-api-key-mcp.md
-- BACKUP DATABASE SEBELUM MENJALANKAN. Jalankan sekali.

BEGIN;

CREATE TABLE api_keys (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  created_by   UUID REFERENCES auth.users(id) ON DELETE SET NULL,   -- NULL = pembuat dihapus; kunci mati, jejak tetap ada
  name         TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  key_prefix   TEXT NOT NULL,
  key_hash     TEXT NOT NULL UNIQUE,                 -- hex SHA-256; kunci aslinya tidak pernah disimpan
  scope        TEXT NOT NULL DEFAULT 'read' CHECK (scope IN ('read', 'write')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  revoked_at   TIMESTAMPTZ,
  revoked_by   UUID,
  window_start TIMESTAMPTZ,                          -- jendela batas laju 60 detik
  window_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX api_keys_tenant_idx ON api_keys (tenant_id);

-- Tidak ada policy: tabel hanya terjangkau lewat fungsi di bawah.
ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON api_keys FROM PUBLIC, anon, authenticated;

-- Jejak perubahan lewat API: siapa (kunci mana) mengubah temuan apa. Hanya ditambah, tidak pernah diubah.
CREATE TABLE api_audit_log (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id      UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  key_id         UUID NOT NULL,                      -- tanpa FK: jejak bertahan walau kunci dihapus
  action         TEXT NOT NULL,
  finding_id     TEXT,
  version_before BIGINT,
  version_after  BIGINT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX api_audit_log_tenant_time ON api_audit_log (tenant_id, created_at DESC);
ALTER TABLE api_audit_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON api_audit_log FROM PUBLIC, anon, authenticated;

-- ── Token API ─────────────────────────────────────────────────────────────
-- Edge Function `api` menjalankan kueri sebagai pembuat kunci dengan JWT berumur pendek yang membawa
-- klaim dwk_scope dan dwk_key_id. Sesi login biasa tidak punya klaim itu.
CREATE FUNCTION api_token_scope() RETURNS TEXT
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'dwk_scope'
$$;
CREATE FUNCTION api_token_key() RETURNS UUID
LANGUAGE sql STABLE AS $$
  SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'dwk_key_id')::uuid
$$;

-- Token API tidak pernah boleh INSERT/UPDATE/DELETE langsung di tabel data, apa pun scope-nya dan
-- apa pun bug di handler. Tulis hanya lewat fungsi api_finding_* di bawah. Policy RESTRICTIVE
-- di-AND-kan dengan policy tenant_* dari 0001/0002.
DO $$
DECLARE t TEXT;
BEGIN
  FOR t IN SELECT tablename FROM pg_policies WHERE schemaname = 'public' AND policyname = 'tenant_insert' ORDER BY 1
  LOOP
    EXECUTE format('CREATE POLICY api_token_no_insert ON %I AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK ((SELECT api_token_scope()) IS NULL)', t);
    EXECUTE format('CREATE POLICY api_token_no_update ON %I AS RESTRICTIVE FOR UPDATE TO authenticated USING ((SELECT api_token_scope()) IS NULL)', t);
    EXECUTE format('CREATE POLICY api_token_no_delete ON %I AS RESTRICTIVE FOR DELETE TO authenticated USING ((SELECT api_token_scope()) IS NULL)', t);
  END LOOP;
END $$;

-- Paket yang berhak memakai API, dan langganan masih berjalan.
CREATE FUNCTION api_plan_allows(p_plan TEXT, p_active_until TIMESTAMPTZ) RETURNS TEXT
LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN p_plan NOT IN ('professional', 'enterprise') THEN 'plan'
    WHEN p_active_until IS NOT NULL AND p_active_until < now() THEN 'subscription_inactive'
    ELSE NULL END
$$;

CREATE FUNCTION create_api_key(p_name TEXT, p_scope TEXT DEFAULT 'read', p_expires_days INTEGER DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_user   UUID := auth.uid();
  v_member tenant_members%ROWTYPE;
  v_tenant tenants%ROWTYPE;
  v_name   TEXT := btrim(coalesce(p_name, ''));
  v_scope  TEXT := coalesce(p_scope, 'read');
  v_key    TEXT;
  v_row    api_keys%ROWTYPE;
  v_block  TEXT;
BEGIN
  IF api_token_scope() IS NOT NULL THEN RAISE EXCEPTION 'API key tidak bisa mengelola API key.' USING ERRCODE = '42501'; END IF;
  IF v_user IS NULL THEN RAISE EXCEPTION 'Sesi tidak valid.' USING ERRCODE = '28000'; END IF;
  SELECT * INTO v_member FROM tenant_members WHERE user_id = v_user LIMIT 1;
  IF NOT FOUND OR v_member.role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Hanya owner atau admin organisasi yang boleh membuat API key.' USING ERRCODE = '42501';
  END IF;
  -- Kunci baris tenant: dua permintaan bersamaan tidak sama-sama lolos dari batas jumlah kunci.
  SELECT * INTO v_tenant FROM tenants WHERE id = v_member.tenant_id FOR UPDATE;
  v_block := api_plan_allows(v_tenant.plan, v_tenant.active_until);
  IF v_block = 'plan' THEN
    RAISE EXCEPTION 'API dan MCP tersedia untuk paket Professional dan Enterprise.' USING ERRCODE = '42501';
  ELSIF v_block IS NOT NULL THEN
    RAISE EXCEPTION 'Masa langganan organisasi Anda sudah berakhir.' USING ERRCODE = '42501';
  END IF;
  IF char_length(v_name) NOT BETWEEN 1 AND 60 THEN
    RAISE EXCEPTION 'Nama kunci wajib diisi, maksimal 60 karakter.' USING ERRCODE = '22023';
  END IF;
  IF v_scope NOT IN ('read', 'write') THEN
    RAISE EXCEPTION 'Scope harus read atau write.' USING ERRCODE = '22023';
  END IF;
  IF p_expires_days IS NOT NULL AND p_expires_days NOT BETWEEN 1 AND 3650 THEN
    RAISE EXCEPTION 'Masa berlaku harus 1 sampai 3650 hari.' USING ERRCODE = '22023';
  END IF;
  IF (SELECT count(*) FROM api_keys
       WHERE tenant_id = v_tenant.id AND revoked_at IS NULL
         AND (expires_at IS NULL OR expires_at > now())) >= 10 THEN
    RAISE EXCEPTION 'Maksimal 10 API key aktif per organisasi. Cabut yang tidak dipakai.' USING ERRCODE = '54000';
  END IF;

  IF (SELECT count(*) FROM api_keys WHERE tenant_id = v_tenant.id AND created_at > now() - interval '24 hours') >= 20 THEN
    RAISE EXCEPTION 'Terlalu banyak API key dibuat hari ini. Coba lagi besok.' USING ERRCODE = '54000';
  END IF;

  v_key := 'dwk_' || replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  INSERT INTO api_keys (tenant_id, created_by, name, key_prefix, key_hash, scope, expires_at)
  VALUES (v_tenant.id, v_user, v_name, left(v_key, 12), encode(sha256(convert_to(v_key, 'UTF8')), 'hex'), v_scope,
          CASE WHEN p_expires_days IS NULL THEN NULL ELSE now() + make_interval(days => p_expires_days) END)
  RETURNING * INTO v_row;
  RETURN jsonb_build_object('id', v_row.id, 'key', v_key, 'key_prefix', v_row.key_prefix, 'name', v_row.name,
                            'scope', v_row.scope, 'expires_at', v_row.expires_at);
END $$;

CREATE FUNCTION list_api_keys()
RETURNS TABLE (id UUID, name TEXT, key_prefix TEXT, scope TEXT, created_at TIMESTAMPTZ, expires_at TIMESTAMPTZ,
               last_used_at TIMESTAMPTZ, revoked_at TIMESTAMPTZ, created_by_email TEXT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT k.id, k.name, k.key_prefix, k.scope, k.created_at, k.expires_at, k.last_used_at, k.revoked_at, u.email::text
    FROM api_keys k
    JOIN tenant_members m ON m.tenant_id = k.tenant_id AND m.user_id = auth.uid() AND m.role IN ('owner', 'admin')
    LEFT JOIN auth.users u ON u.id = k.created_by
   WHERE api_token_scope() IS NULL
   ORDER BY k.created_at DESC
$$;

CREATE FUNCTION revoke_api_key(p_id UUID) RETURNS BOOLEAN
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE api_keys k SET revoked_at = coalesce(k.revoked_at, now()), revoked_by = coalesce(k.revoked_by, auth.uid())
   WHERE k.id = p_id AND api_token_scope() IS NULL
     AND EXISTS (SELECT 1 FROM tenant_members m
                  WHERE m.tenant_id = k.tenant_id AND m.user_id = auth.uid() AND m.role IN ('owner', 'admin'));
  RETURN FOUND;
END $$;

-- Dipanggil Edge Function `api` untuk setiap permintaan lewat role dawwin_api_resolver, yang tidak punya
-- hak lain apa pun: validasi + batas laju dalam satu transaksi.
CREATE FUNCTION api_key_resolve(p_hash TEXT) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_key    api_keys%ROWTYPE;
  v_tenant tenants%ROWTYPE;
  v_role   TEXT;
  v_block  TEXT;
BEGIN
  IF p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid');
  END IF;
  SELECT * INTO v_key FROM api_keys WHERE key_hash = p_hash FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'invalid'); END IF;
  IF v_key.revoked_at IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'revoked'); END IF;
  IF v_key.expires_at IS NOT NULL AND v_key.expires_at <= now() THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'expired');
  END IF;
  -- Kunci hidup selama pembuatnya masih owner/admin tenant itu dan akunnya tidak diblokir.
  SELECT m.role INTO v_role FROM tenant_members m JOIN auth.users u ON u.id = m.user_id
   WHERE m.tenant_id = v_key.tenant_id AND m.user_id = v_key.created_by AND m.role IN ('owner', 'admin')
     AND (u.banned_until IS NULL OR u.banned_until <= now());
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'orphaned'); END IF;
  SELECT * INTO v_tenant FROM tenants WHERE id = v_key.tenant_id;
  v_block := api_plan_allows(v_tenant.plan, v_tenant.active_until);
  IF v_block IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'reason', v_block); END IF;

  IF v_key.window_start IS NULL OR v_key.window_start <= now() - interval '60 seconds' THEN
    UPDATE api_keys SET window_start = now(), window_count = 1, last_used_at = now() WHERE id = v_key.id;
  ELSIF v_key.window_count >= 60 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'rate_limited');
  ELSE
    UPDATE api_keys SET window_count = window_count + 1, last_used_at = now() WHERE id = v_key.id;
  END IF;

  RETURN jsonb_build_object('ok', true, 'key_id', v_key.id, 'key_name', v_key.name, 'scope', v_key.scope,
    'user_id', v_key.created_by, 'role', v_role,
    'tenant', jsonb_build_object('id', v_tenant.id, 'name', v_tenant.name, 'plan', v_tenant.plan, 'active_until', v_tenant.active_until));
END $$;

-- ── Tulis temuan lewat API: atomik, tervalidasi, tercatat ─────────────────
CREATE FUNCTION api_finding_write(p_id TEXT, p_fields JSONB) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  c_allowed CONSTANT TEXT[] := ARRAY['title','condition','criteria','cause','effect','recommendation','managementResponse','rating','status','pic','targetDate','domain'];
  v_user   UUID := auth.uid();
  v_key    api_keys%ROWTYPE;
  v_doc    audit_documents%ROWTYPE;
  v_list   JSONB;
  v_idx    INTEGER;
  v_hits   INTEGER;
  v_max    BIGINT;
  v_item   JSONB;
  v_after  BIGINT;
  v_bad    TEXT;
  v_now    TEXT := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
BEGIN
  -- Hanya token API ber-scope write, dari kunci yang masih hidup, milik pemanggil, yang masih boleh menulis.
  IF api_token_scope() IS DISTINCT FROM 'write' THEN RETURN jsonb_build_object('ok', false, 'reason', 'scope'); END IF;
  SELECT * INTO v_key FROM api_keys
   WHERE id = api_token_key() AND created_by = v_user AND scope = 'write' AND revoked_at IS NULL
     AND (expires_at IS NULL OR expires_at > now()) AND tenant_id = current_tenant_id();
  IF NOT FOUND OR NOT current_tenant_can_write() THEN RETURN jsonb_build_object('ok', false, 'reason', 'scope'); END IF;

  IF p_fields IS NULL OR jsonb_typeof(p_fields) <> 'object' THEN RETURN jsonb_build_object('ok', false, 'reason', 'validation', 'detail', 'body'); END IF;
  SELECT k INTO v_bad FROM jsonb_each(p_fields) AS e(k, v)
   WHERE NOT (k = ANY (c_allowed)) OR jsonb_typeof(v) <> 'string' OR char_length(v #>> '{}') > 5000 LIMIT 1;
  IF v_bad IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'validation', 'detail', v_bad); END IF;
  IF p_fields ? 'rating' AND NOT (p_fields ->> 'rating' IN ('high', 'medium', 'low')) THEN RETURN jsonb_build_object('ok', false, 'reason', 'validation', 'detail', 'rating'); END IF;
  IF p_fields ? 'status' AND NOT (p_fields ->> 'status' IN ('open', 'in_progress', 'closed')) THEN RETURN jsonb_build_object('ok', false, 'reason', 'validation', 'detail', 'status'); END IF;

  SELECT * INTO v_doc FROM audit_documents WHERE tenant_id = v_key.tenant_id AND slug = 'default' FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'no_document'); END IF;
  v_list := v_doc.data -> 'findings';
  IF v_list IS NULL OR jsonb_typeof(v_list) <> 'array' THEN RETURN jsonb_build_object('ok', false, 'reason', 'bad_document'); END IF;

  IF p_id IS NULL THEN
    IF btrim(coalesce(p_fields ->> 'title', '')) = '' OR btrim(coalesce(p_fields ->> 'condition', '')) = '' THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'validation', 'detail', 'title/condition');
    END IF;
    SELECT coalesce(max(substr(e ->> 'id', 2)::bigint), 0) INTO v_max
      FROM jsonb_array_elements(v_list) AS e WHERE e ->> 'id' ~ '^F[0-9]{1,6}$';
    v_item := jsonb_build_object('rating', 'medium', 'domain', '', 'cosoComponents', '[]'::jsonb, 'riskCategories', '[]'::jsonb,
                'criteria', '', 'cause', '', 'effect', '', 'recommendation', '', 'managementResponse', '', 'targetDate', '', 'pic', '', 'status', 'open')
              || p_fields
              || jsonb_build_object('id', 'F' || lpad((v_max + 1)::text, 3, '0'), 'createdDate', left(v_now, 10), 'source', 'api', 'updatedAt', v_now);
    v_list := v_list || jsonb_build_array(v_item);
  ELSE
    IF p_id !~ '^F[0-9]{1,6}$' THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_found'); END IF;
    SELECT count(*), min(o) INTO v_hits, v_idx FROM jsonb_array_elements(v_list) WITH ORDINALITY AS a(e, o) WHERE e ->> 'id' = p_id;
    IF v_hits = 0 THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_found'); END IF;
    IF v_hits > 1 THEN RETURN jsonb_build_object('ok', false, 'reason', 'duplicate_id'); END IF;
    IF p_fields = '{}'::jsonb THEN RETURN jsonb_build_object('ok', false, 'reason', 'validation', 'detail', 'body'); END IF;
    v_item := (v_list -> (v_idx - 1)) || p_fields || jsonb_build_object('updatedAt', v_now);
    v_list := jsonb_set(v_list, ARRAY[(v_idx - 1)::text], v_item);
  END IF;

  UPDATE audit_documents SET data = jsonb_set(v_doc.data, '{findings}', v_list) WHERE id = v_doc.id RETURNING version INTO v_after;
  INSERT INTO api_audit_log (tenant_id, key_id, action, finding_id, version_before, version_after)
  VALUES (v_key.tenant_id, v_key.id, CASE WHEN p_id IS NULL THEN 'finding.create' ELSE 'finding.update' END, v_item ->> 'id', v_doc.version, v_after);
  RETURN jsonb_build_object('ok', true, 'finding', v_item, 'version', v_after);
END $$;

CREATE FUNCTION list_api_audit_log(p_limit INTEGER DEFAULT 100)
RETURNS TABLE (created_at TIMESTAMPTZ, key_name TEXT, key_prefix TEXT, action TEXT, finding_id TEXT, version_after BIGINT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT l.created_at, k.name, k.key_prefix, l.action, l.finding_id, l.version_after
    FROM api_audit_log l
    JOIN tenant_members m ON m.tenant_id = l.tenant_id AND m.user_id = auth.uid() AND m.role IN ('owner', 'admin')
    LEFT JOIN api_keys k ON k.id = l.key_id
   WHERE api_token_scope() IS NULL
   ORDER BY l.created_at DESC, l.id DESC
   LIMIT least(greatest(coalesce(p_limit, 100), 1), 500)
$$;

-- ── Hak ───────────────────────────────────────────────────────────────────
-- Role sempit untuk resolve: Edge Function tidak pernah memakai service_role.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dawwin_api_resolver') THEN
    CREATE ROLE dawwin_api_resolver NOLOGIN;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN
    GRANT dawwin_api_resolver TO authenticator;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO dawwin_api_resolver;

REVOKE EXECUTE ON FUNCTION api_plan_allows(TEXT, TIMESTAMPTZ), create_api_key(TEXT, TEXT, INTEGER), list_api_keys(),
  revoke_api_key(UUID), api_key_resolve(TEXT), api_finding_write(TEXT, JSONB), list_api_audit_log(INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION create_api_key(TEXT, TEXT, INTEGER), list_api_keys(), revoke_api_key(UUID),
  api_finding_write(TEXT, JSONB), list_api_audit_log(INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION api_token_scope(), api_token_key() TO authenticated, dawwin_api_resolver;
GRANT EXECUTE ON FUNCTION api_key_resolve(TEXT) TO dawwin_api_resolver;

COMMIT;
