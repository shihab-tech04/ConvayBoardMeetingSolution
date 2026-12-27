-- Synthetic PostgreSQL fixture only. Never run against production.
INSERT INTO convay_private.tenant_memberships VALUES
 ('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000002','active',NULL,'member',1);
INSERT INTO convay_private.fixture_permissions VALUES
 ('10000000-0000-0000-0000-000000000001','rep_export'),
 ('10000000-0000-0000-0000-000000000002','rep_meeting'),
 ('10000000-0000-0000-0000-000000000002','rep_attendance'),
 ('10000000-0000-0000-0000-000000000002','rep_governance'),
 ('10000000-0000-0000-0000-000000000002','rep_decisions');
INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload) VALUES
 ('bms.govbodies','g2','20000000-0000-0000-0000-000000000001','{"body_id":"B2","body_name":"Other","status":"Active"}'),
 ('bms.governance_memberships','gm1','20000000-0000-0000-0000-000000000001',
  '{"gov_body_id":"B1","user_id":"10000000-0000-0000-0000-000000000001","status":"active","start_date":"2020-01-01"}'),
 ('bms.governance_memberships','gm2','20000000-0000-0000-0000-000000000001',
  '{"gov_body_id":"B2","user_id":"10000000-0000-0000-0000-000000000002","status":"active","start_date":"2020-01-01"}');
DO $test$
DECLARE r jsonb; t uuid:='20000000-0000-0000-0000-000000000001';
BEGIN
 PERFORM set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',true);
 r:=public.convay_report_query('meeting_performance',t);
 IF r->>'total'<>'1' OR r->'rows'->0->>'meeting_id'<>'M1'
  OR r::text LIKE '%Board B%' OR r->'options'->'bodies' ? 'Other' THEN
  RAISE EXCEPTION 'Meeting body scope failed: %',r; END IF;
 r:=public.convay_report_query('governance',t);
 IF r->>'total'<>'1' OR r->'rows'->0->>'body_id'<>'B1'
  OR r::text LIKE '%Other%' THEN RAISE EXCEPTION 'Governance scope failed: %',r; END IF;
 r:=public.convay_report_query('decisions_actions',t,'export');
 -- An export grant is checked separately.
 IF r->>'total'<>'1' OR r->'rows'->0->>'decision_id'<>'D1'
  OR r->'rows'->0->>'linked_actions'<>'3' THEN RAISE EXCEPTION 'Decision scope failed: %',r; END IF;
 r:=public.convay_report_query('meeting_performance',t,'read',NULL,NULL,NULL,'Other');
 IF r->>'total'<>'0' OR r->'rows'<>'[]' THEN RAISE EXCEPTION 'Foreign body filter accepted'; END IF;
 PERFORM set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000002',true);
 r:=public.convay_report_query('meeting_performance',t);
 IF r->>'total'<>'1' OR r->'rows'->0->>'meeting_id'<>'M2' OR r::text LIKE '%Board A%' THEN
  RAISE EXCEPTION 'Second body scope failed: %',r; END IF;
 r:=public.convay_report_query('decisions_actions',t);
 IF r->>'total'<>'1' OR r->'rows'->0->>'decision_id'<>'D2' THEN
  RAISE EXCEPTION 'Second decision scope failed: %',r; END IF;
 UPDATE public.convay_entity_records SET payload=payload||'{"status":"inactive"}'
  WHERE entity_key='bms.governance_memberships' AND record_id='gm2';
 r:=public.convay_report_query('meeting_performance',t);
 IF r->>'total'<>'0' THEN RAISE EXCEPTION 'Revoked membership retained access'; END IF;
 -- Duplicate aliases must not be resolved to the wrong body.
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload) VALUES
  ('bms.govbodies','g3',t,'{"body_id":"B3","body_name":"Board","status":"Active"}');
 PERFORM set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',true);
 r:=public.convay_report_query('meeting_performance',t);
 IF r->>'total'<>'0' THEN RAISE EXCEPTION 'Ambiguous body alias accepted'; END IF;
 -- Existing authorized legacy reports remain available.
 PERFORM set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000003',true);
 INSERT INTO convay_private.fixture_permissions VALUES
  ('10000000-0000-0000-0000-000000000003','rep_meeting');
 r:=public.convay_report_query('meeting_performance',NULL);
 IF r->>'total'<>'1' THEN RAISE EXCEPTION 'Legacy report changed: %',r; END IF;
END $test$;
