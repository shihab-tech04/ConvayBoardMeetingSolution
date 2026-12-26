-- Run after the exact AU-01 migration against the synthetic fixture.
BEGIN;
INSERT INTO public.user_profiles VALUES
 ('11111111-1111-4111-8111-111111111111','Tenant admin','user','active'),
 ('22222222-2222-4222-8222-222222222222','Other admin','user','active'),
 ('33333333-3333-4333-8333-333333333333','Legacy admin','super_admin','active'),
 ('44444444-4444-4444-8444-444444444444','No permission','user','active');
INSERT INTO public.user_admin_audit VALUES
 (1,'33333333-3333-4333-8333-333333333333','11111111-1111-4111-8111-111111111111',
  'user_updated','{"secret":"private-user-admin"}',now()),
 (2,'33333333-3333-4333-8333-333333333333',null,'role_created','{"secret":"private-role-admin"}',now());
INSERT INTO convay_private.tenants VALUES
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Workspace A','active'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','Workspace B','active');
INSERT INTO convay_private.tenant_memberships VALUES
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','active',null,'tenant_admin',1),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','22222222-2222-4222-8222-222222222222','active',null,'tenant_admin',1);
INSERT INTO convay_private.fixture_permissions VALUES
 ('11111111-1111-4111-8111-111111111111','admin_audit_log'),
 ('22222222-2222-4222-8222-222222222222','admin_audit_log');
CREATE TRIGGER fixture_track BEFORE INSERT OR UPDATE OR DELETE ON public.convay_entity_records
 FOR EACH ROW EXECUTE FUNCTION convay_private.track_entity_change();
SELECT set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload) VALUES
 ('bms.meetings','a-1','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','{"secret":"private-a"}'),
 ('bms.meetings','b-1','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','{"secret":"private-b"}'),
 ('bms.meetings','legacy-1',null,'{"secret":"private-legacy"}'),
 ('bms.votes','confidential-ballot','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','{"secret":"private-vote"}');
UPDATE public.convay_entity_records SET payload='{"secret":"updated-private-a","fixture_revision":7}' WHERE record_id='a-1';
DO $test$ BEGIN
  IF (SELECT revision FROM public.convay_entity_records WHERE record_id='a-1')<>7 THEN
    RAISE EXCEPTION 'Studio revision intent was not preserved';
  END IF;
END $test$;
DELETE FROM public.convay_entity_records WHERE record_id='a-1';
INSERT INTO convay_private.studio_events VALUES
 ('cccccccc-cccc-4ccc-8ccc-cccccccccccc','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'agenda-a',2,'11111111-1111-4111-8111-111111111111','draft_save_batch',now(),'{"secret":"studio-private"}');
INSERT INTO convay_private.tenant_control_events VALUES
 (1,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','member_added',now(),'{"secret":"admin-private"}');
INSERT INTO convay_private.meeting_roster_finalization_events VALUES
 (1,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','finalized',now(),'a-1',2);

SET LOCAL ROLE authenticated;
DO $test$
DECLARE v jsonb; c jsonb; e jsonb; all_events jsonb:='[]'::jsonb; seen integer:=0;
BEGIN
  v:=public.convay_audit_scopes();
  IF jsonb_array_length(v)<>1 OR v->0->>'tenant_id'<>'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' THEN
    RAISE EXCEPTION 'Wrong authorized scopes: %',v;
  END IF;
  BEGIN PERFORM public.convay_audit_read('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    RAISE EXCEPTION 'Cross-tenant read was allowed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.convay_audit_read(null);
    RAISE EXCEPTION 'Legacy read was allowed to a tenant member';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.convay_audit_read('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',now(),null,1);
    RAISE EXCEPTION 'Incomplete cursor was allowed';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  v:=public.convay_audit_read('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',null,null,2);
  LOOP
    all_events:=all_events||(v->'events');
    c:=v->'next_cursor';
    EXIT WHEN c IS NULL OR c='null'::jsonb;
    seen:=seen+1;
    IF seen>10 THEN RAISE EXCEPTION 'Cursor did not advance'; END IF;
    v:=public.convay_audit_read('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      (c->>'occurred_at')::timestamptz,c->>'event_id',2);
  END LOOP;
  IF jsonb_array_length(all_events)<>7 THEN RAISE EXCEPTION 'Missing events: %',all_events; END IF;
  IF (SELECT count(DISTINCT x->>'event_id') FROM jsonb_array_elements(all_events) x)<>7 THEN
    RAISE EXCEPTION 'Duplicate events';
  END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(all_events) x
    WHERE x->>'entity_type'='bms.votes' AND
      (x->>'actor_id' IS NOT NULL OR x->>'entity_id'<>'Restricted' OR x->>'revision' IS NOT NULL)) THEN
    RAISE EXCEPTION 'Confidential ballot metadata leaked';
  END IF;
  IF all_events::text LIKE '%confidential-ballot%' OR all_events::text LIKE '%private%' OR all_events::text LIKE '%b-1%'
    OR all_events::text LIKE '%old-unknown%' OR all_events::text LIKE '%legacy-1%'
    OR all_events::text LIKE '%user administration%' THEN
    RAISE EXCEPTION 'Unexpected payload or scope in events: %',all_events;
  END IF;
  IF (SELECT has_table_privilege(current_user,c.oid,'SELECT') FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='convay_private' AND c.relname='entity_changes') THEN
    RAISE EXCEPTION 'Private audit table directly readable';
  END IF;
END $test$;

SELECT set_config('request.jwt.claim.sub','44444444-4444-4444-8444-444444444444',true);
DO $test$ BEGIN
  BEGIN PERFORM public.convay_audit_scopes();
    RAISE EXCEPTION 'Unprivileged scope list was allowed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.convay_audit_read(null);
    RAISE EXCEPTION 'Unprivileged audit read was allowed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $test$;
SELECT set_config('request.jwt.claim.sub','33333333-3333-4333-8333-333333333333',true);
DO $test$ DECLARE v jsonb; BEGIN
  v:=public.convay_audit_read(null);
  IF jsonb_array_length(v->'events')<>3 OR v::text LIKE '%old-unknown%' OR v::text LIKE '%private-%'
     OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v->'events') e WHERE e->>'event_id'='user:1'
       AND e->>'entity_id'='11111111-1111-4111-8111-111111111111' AND e->>'entity_type'='user administration')
     OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v->'events') e WHERE e->>'event_id'='user:2'
       AND e->>'entity_id'='Platform') THEN
    RAISE EXCEPTION 'Legacy history scope is incorrect: %',v;
  END IF;
END $test$;
RESET ROLE;
INSERT INTO convay_private.fixture_permissions VALUES
 ('44444444-4444-4444-8444-444444444444','admin_audit_log');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','44444444-4444-4444-8444-444444444444',true);
DO $test$ DECLARE v jsonb; BEGIN
  v:=public.convay_audit_read(null);
  IF v::text LIKE '%user administration%' THEN
    RAISE EXCEPTION 'Non-super-admin can read platform user audit: %',v;
  END IF;
END $test$;
SELECT set_config('request.jwt.claim.sub','33333333-3333-4333-8333-333333333333',true);
RESET ROLE;
INSERT INTO convay_private.tenant_memberships VALUES
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','33333333-3333-4333-8333-333333333333','active',null,'tenant_admin',1);
SET LOCAL ROLE authenticated;
DO $test$ DECLARE v jsonb; BEGIN
  v:=public.convay_audit_read('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
  IF v::text LIKE '%user administration%' THEN
    RAISE EXCEPTION 'Platform audit leaked into tenant workspace: %',v;
  END IF;
END $test$;
RESET ROLE;
UPDATE convay_private.tenant_memberships SET membership_state='revoked',revoked_at=now()
 WHERE user_id='11111111-1111-4111-8111-111111111111';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
DO $test$ BEGIN
  BEGIN PERFORM public.convay_audit_read('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    RAISE EXCEPTION 'Revoked member was allowed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $test$;
ROLLBACK;
