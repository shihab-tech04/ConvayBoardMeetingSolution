-- RP-09 search and report-action permissions, isolated synthetic records only.
BEGIN;
INSERT INTO public.user_profiles VALUES
 ('11111111-1111-4111-8111-111111111111','Audit reader','user','active'),
 ('22222222-2222-4222-8222-222222222222','Private actor','user','active');
INSERT INTO convay_private.tenants VALUES
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','A','active'),('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','B','active');
INSERT INTO convay_private.tenant_memberships VALUES
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','active',null,'tenant_admin',1);
INSERT INTO convay_private.fixture_permissions VALUES
 ('11111111-1111-4111-8111-111111111111','admin_audit_log');
INSERT INTO convay_private.entity_changes(entity_key,record_id,revision,operation,actor_id,scope_recorded,tenant_id,happened_at) VALUES
 ('bms.meetings','old-needle',1,'UPDATE','11111111-1111-4111-8111-111111111111',true,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','2026-12-01T00:00:00Z'),
 ('bms.meetings','new-record',2,'INSERT','11111111-1111-4111-8111-111111111111',true,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','2026-12-02T23:59:59Z'),
 ('bms.meetings','other-tenant',1,'UPDATE','22222222-2222-4222-8222-222222222222',true,'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','2026-12-03T00:00:00Z'),
 ('bms.votes','private-ballot',1,'INSERT','22222222-2222-4222-8222-222222222222',true,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','2026-12-02T10:00:00Z');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
DO $test$ DECLARE v jsonb; c jsonb; BEGIN
  v:=public.convay_audit_query('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','old-needle');
  IF jsonb_array_length(v->'events')<>1 OR v::text NOT LIKE '%old-needle%' THEN RAISE EXCEPTION 'Search failed: %',v; END IF;
  v:=public.convay_audit_query('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','updated');
  IF jsonb_array_length(v->'events')<>1 THEN RAISE EXCEPTION 'Action search failed: %',v; END IF;
  v:=public.convay_audit_query('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Audit reader');
  IF jsonb_array_length(v->'events')<>2 THEN RAISE EXCEPTION 'Actor search failed: %',v; END IF;
  v:=public.convay_audit_query('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Private actor');
  IF jsonb_array_length(v->'events')<>0 THEN RAISE EXCEPTION 'Restricted actor matched: %',v; END IF;
  v:=public.convay_audit_query('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','private-ballot');
  IF jsonb_array_length(v->'events')<>0 THEN RAISE EXCEPTION 'Restricted ID matched: %',v; END IF;
  v:=public.convay_audit_query('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',null,'2026-12-02','2026-12-02',null,null,1);
  IF jsonb_array_length(v->'events')<>1 OR v->'next_cursor'='null'::jsonb THEN RAISE EXCEPTION 'Date pagination failed: %',v; END IF;
  c:=v->'next_cursor';
  v:=public.convay_audit_query('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',null,'2026-12-02','2026-12-02',
    (c->>'occurred_at')::timestamptz,c->>'event_id',1);
  IF jsonb_array_length(v->'events')<>1 OR v->'next_cursor'<>'null'::jsonb THEN RAISE EXCEPTION 'Cursor failed: %',v; END IF;
  BEGIN PERFORM public.convay_audit_query('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    RAISE EXCEPTION 'Cross-tenant query allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.convay_audit_query('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',null,null,null,null,null,100,'export');
    RAISE EXCEPTION 'Export without permission'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.convay_audit_query('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',null,null,null,null,null,100,'print');
    RAISE EXCEPTION 'Print without permission'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.convay_audit_query('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',null,'2026-12-03','2026-12-01');
    RAISE EXCEPTION 'Reversed dates allowed'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  BEGIN PERFORM public.convay_audit_query('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',repeat('x',201));
    RAISE EXCEPTION 'Oversized search allowed'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
END $test$;
RESET ROLE;
INSERT INTO convay_private.fixture_permissions VALUES
 ('11111111-1111-4111-8111-111111111111','rep_export'),('11111111-1111-4111-8111-111111111111','rep_print');
SET LOCAL ROLE authenticated;
DO $test$ DECLARE a jsonb; b jsonb; BEGIN
 a:=public.convay_audit_query('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','old-needle',null,null,null,null,100,'export');
 b:=public.convay_audit_query('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','old-needle',null,null,null,null,100,'print');
 IF a<>b OR jsonb_array_length(a->'events')<>1 THEN RAISE EXCEPTION 'Report scope mismatch'; END IF;
END $test$;
RESET ROLE;
DELETE FROM convay_private.fixture_permissions WHERE permission='admin_audit_log';
SET LOCAL ROLE authenticated;
DO $test$ BEGIN
 BEGIN PERFORM public.convay_audit_query('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',null,null,null,null,null,100,'export');
  RAISE EXCEPTION 'Revoked audit grant allowed export'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $test$;
ROLLBACK;
