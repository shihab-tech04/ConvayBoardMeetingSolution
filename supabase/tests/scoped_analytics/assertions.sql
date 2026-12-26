-- Synthetic PostgreSQL fixture. Never run against production.
INSERT INTO public.user_profiles(user_id,display_name,account_role,account_status) VALUES
 ('10000000-0000-0000-0000-000000000001','Viewer','user','active'),
 ('10000000-0000-0000-0000-000000000002','Other','user','active'),
 ('10000000-0000-0000-0000-000000000003','Legacy','super_admin','active');
INSERT INTO convay_private.tenants VALUES
 ('20000000-0000-0000-0000-000000000001','A','active'),
 ('20000000-0000-0000-0000-000000000002','B','active');
INSERT INTO convay_private.tenant_memberships VALUES
 ('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','active',NULL,'member',1),
 ('20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002','active',NULL,'member',1);
INSERT INTO convay_private.fixture_permissions VALUES
 ('10000000-0000-0000-0000-000000000001','rep_meeting'),
 ('10000000-0000-0000-0000-000000000001','rep_attendance'),
 ('10000000-0000-0000-0000-000000000001','rep_governance'),
 ('10000000-0000-0000-0000-000000000001','rep_decisions');
INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload) VALUES
 ('bms.meetings','m1','20000000-0000-0000-0000-000000000001','{"meeting_id":"M1","meeting_title":"Board A","committee":"Board","meeting_date":"2026-12-20","mode":"Virtual","approval_status":"Completed","virtual_link":"secret"}'),
 ('bms.meetings','m2','20000000-0000-0000-0000-000000000001','{"meeting_id":"M2","meeting_title":"Board B","committee":"Other","meeting_date":"2026-12-21","mode":"Physical","approval_status":"Scheduled"}'),
 ('bms.meetings','foreign','20000000-0000-0000-0000-000000000002','{"meeting_id":"FX","meeting_title":"Foreign","committee":"Board"}'),
 ('bms.meetings','legacy',NULL,'{"meeting_id":"L","meeting_title":"Legacy"}'),
 ('bms.participants','p1','20000000-0000-0000-0000-000000000001','{"meeting_id":"M1","user_id":"person1","email":"secret"}'),
 ('bms.participants','p2','20000000-0000-0000-0000-000000000001','{"meeting_id":"M1","user_id":"person1"}'),
 ('bms.participants','p3','20000000-0000-0000-0000-000000000001','{"meeting_id":"M1","user_id":"person2"}'),
 ('bms.quorum','q1','20000000-0000-0000-0000-000000000001','{"meeting_id":"M1","quorum_met":"Yes","recorded_at":"2026-12-20T10:00:00Z"}'),
 ('bms.quorum','q2','20000000-0000-0000-0000-000000000001','{"meeting_id":"M1","quorum_met":"No","recorded_at":"2026-12-20T11:00:00Z"}'),
 ('bms.govbodies','g1','20000000-0000-0000-0000-000000000001','{"body_id":"B1","body_name":"Board","status":"Active"}'),
 ('bms.resolutions','r1','20000000-0000-0000-0000-000000000001','{"meeting_id":"M1","approval_status":"Adopted","resolution_text":"secret"}'),
 ('bms.decisions','d1','20000000-0000-0000-0000-000000000001','{"decision_id":"D1","decision_title":"Decision","source_meeting":"M1","financial_impact":"BDT 100","implementation_status":"Completed"}'),
 ('bms.decisions','d2','20000000-0000-0000-0000-000000000001','{"decision_id":"D2","source_meeting":"M2","financial_impact":" n/a ","implementation_status":"Pending"}'),
 ('bms.actionitems','a1','20000000-0000-0000-0000-000000000001','{"source_decision":"D1","due_date":"2026-12-01","implementation_status":"Open"}'),
 ('bms.actionitems','a2','20000000-0000-0000-0000-000000000001','{"source_decision":"D1","due_date":"2026-12-01","implementation_status":"Closed"}'),
 ('bms.actionitems','a3','20000000-0000-0000-0000-000000000001','{"source_decision":"D1","due_date":"2026-02-30","implementation_status":"Open"}');

DO $test$
DECLARE r jsonb; t uuid:='20000000-0000-0000-0000-000000000001';
BEGIN
  PERFORM set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',true);
  r:=public.convay_report_query('meeting_performance',t,'read',NULL,NULL,NULL,NULL,NULL,'2026-12-21',0,1);
  IF (r->>'total')::int<>2 OR jsonb_array_length(r->'rows')<>1 OR r->'rows'->0->>'quorum_observed'<>'Not Met'
    OR r->'rows'->0->>'participant_count'<>'2' OR r::text LIKE '%secret%' OR r::text LIKE '%Foreign%' THEN RAISE EXCEPTION 'Meeting report failed: %',r; END IF;
  IF (r->'metrics'->>'participants')::int<>2 OR (r->'metrics'->>'quorum_met')::int<>0 THEN RAISE EXCEPTION 'Meeting metrics failed'; END IF;
  r:=public.convay_report_query('participation',t,'read','Board',NULL,NULL,'Board',NULL,'2026-12-21',0,500);
  IF (r->>'total')::int<>1 OR (r->'metrics'->>'virtual')::int<>1 THEN RAISE EXCEPTION 'Participation filtering failed'; END IF;
  r:=public.convay_report_query('meeting_performance',t,'read',NULL,NULL,NULL,NULL,NULL,NULL,0,500,'{"committee":"Board"}');
  IF (r->>'total')::int<>1 OR NOT (r->'options'->'dimensions'->'committee' ? 'Board') THEN RAISE EXCEPTION 'Dimension filter failed'; END IF;
  BEGIN PERFORM public.convay_report_query('meeting_performance',t,'read',NULL,NULL,NULL,NULL,NULL,NULL,0,500,'{"virtual_link":"secret"}'); RAISE EXCEPTION 'Unknown dimension allowed'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  r:=public.convay_report_query('governance',t);
  IF r->'rows'->0->>'meetings_held'<>'1' OR r->'rows'->0->>'resolutions_passed'<>'1' THEN RAISE EXCEPTION 'Governance report failed: %',r; END IF;
  r:=public.convay_report_query('decisions_actions',t,'read',NULL,NULL,NULL,NULL,NULL,'2026-12-21');
  IF r->'rows'->0->>'linked_actions'<>'3' OR r->'rows'->0->>'completed_actions'<>'1' OR r->'rows'->0->>'overdue_actions'<>'1' THEN RAISE EXCEPTION 'Action metrics failed: %',r; END IF;
  r:=public.convay_report_query('financial_resource_impact',t);
  IF (r->>'total')::int<>1 OR r->'rows'->0->>'financial_impact'<>'BDT 100' THEN RAISE EXCEPTION 'Financial report failed'; END IF;
  BEGIN PERFORM public.convay_report_query('meeting_performance',t,'export'); RAISE EXCEPTION 'Export allowed without grant'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.convay_report_query('meeting_performance',t,'print'); RAISE EXCEPTION 'Print allowed without grant'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.convay_report_query('meeting_performance','20000000-0000-0000-0000-000000000002'); RAISE EXCEPTION 'Foreign tenant allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.convay_report_query('meeting_performance',NULL); RAISE EXCEPTION 'Legacy allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.convay_report_query('unknown',t); RAISE EXCEPTION 'Unknown report allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.convay_report_query('meeting_performance',t,'read',NULL,'2026-12-22','2026-12-20'); RAISE EXCEPTION 'Invalid dates allowed'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  -- Historical records with conflicting references, dates, or quorum evidence fail closed.
  INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload) VALUES
    ('bms.resolutions','r-conflict',t,'{"meeting_id":"M1","source_meeting":"M2","approval_status":"Adopted"}'),
    ('bms.meetings','m3',t,'{"meeting_id":"M3","meeting_title":"Ambiguous","committee":"Board","meeting_date":"2026-02-30"}'),
    ('bms.quorum','q3',t,'{"meeting_id":"M3","quorum_met":"Yes","recorded_at":"bad"}'),
    ('bms.quorum','q4',t,'{"meeting_id":"M3","quorum_met":"No","recorded_at":"2026-12-21T11:00:00Z"}'),
    ('bms.decisions','d-conflict',t,'{"decision_id":"D3","meeting_id":"M1","source_meeting":"M2","financial_impact":0}');
  r:=public.convay_report_query('governance',t);
  IF r->'rows'->0->>'resolutions_passed'<>'1' THEN RAISE EXCEPTION 'Conflicting resolution attributed'; END IF;
  r:=public.convay_report_query('meeting_performance',t,'read','Ambiguous');
  IF r->'rows'->0->>'quorum_observed'<>'Unverified' THEN RAISE EXCEPTION 'Ambiguous quorum attributed'; END IF;
  r:=public.convay_report_query('meeting_performance',t,'read',NULL,'2026-01-01','2026-12-31');
  IF (r->>'total')::int<>2 OR NOT (r->'options'->'dimensions'->'meeting_year' ? '2026') THEN RAISE EXCEPTION 'Invalid meeting date or year'; END IF;
  r:=public.convay_report_query('decisions_actions',t,'read','D3');
  IF r->'rows'->0->>'source_meeting' IS NOT NULL OR r->'rows'->0 ? 'financial_impact' THEN RAISE EXCEPTION 'Decision projection leaked or misattributed'; END IF;
  r:=public.convay_report_query('financial_resource_impact',t);
  IF (r->>'total')::int<>1 THEN RAISE EXCEPTION 'Non-text financial impact counted'; END IF;
  r:=public.convay_report_query('decisions_actions',t,'read',NULL,NULL,NULL,'Board');
  IF (r->>'total')::int<>1 THEN RAISE EXCEPTION 'Conflicting decision attributed to body'; END IF;
  IF public.convay_report_query('meeting_performance',t,'read',NULL,NULL,NULL,NULL,NULL,NULL,0,1)->>'fingerprint'
    IS DISTINCT FROM public.convay_report_query('meeting_performance',t,'read',NULL,NULL,NULL,NULL,NULL,NULL,1,1)->>'fingerprint' THEN
    RAISE EXCEPTION 'Pagination fingerprints differ'; END IF;
  INSERT INTO convay_private.fixture_permissions VALUES ('10000000-0000-0000-0000-000000000001','rep_export'),('10000000-0000-0000-0000-000000000001','rep_print');
  PERFORM public.convay_report_query('meeting_performance',t,'export');
  PERFORM public.convay_report_query('meeting_performance',t,'print');
  UPDATE convay_private.tenant_memberships SET revoked_at=now() WHERE user_id='10000000-0000-0000-0000-000000000001';
  BEGIN PERFORM public.convay_report_query('meeting_performance',t); RAISE EXCEPTION 'Revoked membership allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000003',true);
  r:=public.convay_report_query('meeting_performance',NULL);
  IF (r->>'total')::int<>1 OR r->'rows'->0->>'meeting_id'<>'L' THEN RAISE EXCEPTION 'Legacy scope failed'; END IF;
  IF has_function_privilege('anon','public.convay_report_query(text,uuid,text,text,date,date,text,text,date,integer,integer,jsonb)','execute')
    OR NOT has_function_privilege('authenticated','public.convay_report_query(text,uuid,text,text,date,date,text,text,date,integer,integer,jsonb)','execute') THEN
    RAISE EXCEPTION 'Report ACL failed'; END IF;
END $test$;
