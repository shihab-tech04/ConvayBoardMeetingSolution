INSERT INTO public.user_profiles(user_id,display_name,account_role,account_status) VALUES
 ('10000000-0000-0000-0000-000000000001','Viewer','user','active'),
 ('10000000-0000-0000-0000-000000000002','Other','user','active'),
 ('10000000-0000-0000-0000-000000000003','Legacy','super_admin','active');
INSERT INTO convay_private.tenants VALUES
 ('20000000-0000-0000-0000-000000000001','A','active'),('20000000-0000-0000-0000-000000000002','B','active');
INSERT INTO convay_private.tenant_memberships VALUES
 ('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','active',NULL,'member',1),
 ('20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002','active',NULL,'member',1);
INSERT INTO convay_private.fixture_permissions VALUES
 ('10000000-0000-0000-0000-000000000001','arc_view'),('10000000-0000-0000-0000-000000000001','mtg_view'),
 ('10000000-0000-0000-0000-000000000001','rep_export'),('10000000-0000-0000-0000-000000000001','rep_print'),
 ('10000000-0000-0000-0000-000000000001','agd_view'),('10000000-0000-0000-0000-000000000001','doc_view'),
 ('10000000-0000-0000-0000-000000000001','dec_view'),('10000000-0000-0000-0000-000000000001','admin_audit_log');
INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload) VALUES
 ('bms.meetings','m1','20000000-0000-0000-0000-000000000001','{"meeting_id":"M1","meeting_title":"Meeting A","approval_status":"Archived","virtual_link":"secret-link"}'),
 ('bms.meetings','m2','20000000-0000-0000-0000-000000000002','{"meeting_id":"M2","meeting_title":"Foreign","approval_status":"Archived"}'),
 ('bms.meetings','draft','20000000-0000-0000-0000-000000000001','{"meeting_id":"D","approval_status":"Draft"}'),
 ('bms.decisions','d1','20000000-0000-0000-0000-000000000001','{"source_meeting":"M1","decision_title":"Decision A","secret":"hidden"}'),
 ('bms.decisions','d2','20000000-0000-0000-0000-000000000002','{"source_meeting":"M1","decision_title":"Foreign decision"}'),
 ('bms.decisions','d3','20000000-0000-0000-0000-000000000001','{"source_meeting":"M1","meeting_id":"M2","decision_title":"Ambiguous"}'),
 ('bms.documents','doc1','20000000-0000-0000-0000-000000000001','{"related_meeting":"M1","doc_name":"Allowed document","storage_path":"private-path"}'),
 ('bms.documents','secret-doc','20000000-0000-0000-0000-000000000001','{"related_meeting":"M1","doc_name":"Secret document"}'),
 ('bms.agenda','mutable','20000000-0000-0000-0000-000000000001','{"agenda_id":"studio-1","agenda_title":"Mutable draft","agenda_studio":{}}'),
 ('bms.meetingAgendaLinks','l1','20000000-0000-0000-0000-000000000001','{"meeting_id":"M1","agenda_id":"studio-1","approved_version_no":2,"approved_content_sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}'),
 ('bms.meetingAgendaLinks','l2','20000000-0000-0000-0000-000000000001','{"meeting_id":"M1","agenda_id":"studio-1","approved_version_no":1,"approved_content_sha256":"wrong"}');
INSERT INTO convay_private.studio_versions VALUES ('20000000-0000-0000-0000-000000000001','studio-1',2,'Approved');
INSERT INTO convay_private.studio_snapshots VALUES ('20000000-0000-0000-0000-000000000001','studio-1',2,
 '{"root":{"id":"studio-1","agenda_title":"Frozen agenda"},"items":[{"id":"item-1","agenda_title":"Frozen item","secret":"hidden"}]}',
 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
INSERT INTO convay_private.entity_changes(entity_key,record_id,revision,operation,scope_recorded,tenant_id,new_payload) VALUES
 ('bms.meetings','m1',1,'INSERT',true,'20000000-0000-0000-0000-000000000001','{"secret":"private-history"}'),
 ('bms.meetings','m1',1,'INSERT',false,NULL,'{"secret":"unattributed"}'),
 ('bms.meetings','m2',1,'INSERT',true,'20000000-0000-0000-0000-000000000002','{}');
DO $test$
DECLARE r jsonb; p jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',true);
  r:=public.convay_archive_record_snapshot('m1','export');
  IF r->'meeting'->>'meeting_title'<>'Meeting A' OR r->>'revision'<>'1'
    OR r->>'unresolved_agenda_links'<>'1' OR jsonb_array_length(r->'audit_events')<>1
    OR r::text LIKE '%secret-link%' OR r::text LIKE '%private-path%' OR r::text LIKE '%Secret document%'
    OR r::text LIKE '%Foreign decision%' OR r::text LIKE '%Ambiguous%' OR r::text LIKE '%Mutable draft%'
    OR r::text LIKE '%private-history%' OR r::text LIKE '%hidden%'
    OR r::text NOT LIKE '%Frozen agenda%' OR r::text NOT LIKE '%Frozen item%' THEN
      RAISE EXCEPTION 'Unsafe or incomplete archive projection: %',r;
  END IF;
  p:=public.convay_archive_record_snapshot('m1','print');
  IF p->>'fingerprint' IS DISTINCT FROM r->>'fingerprint' THEN RAISE EXCEPTION 'Unstable output'; END IF;
  BEGIN PERFORM public.convay_archive_record_snapshot('m2','export'); RAISE EXCEPTION 'Foreign meeting allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.convay_archive_record_snapshot('draft','export'); RAISE EXCEPTION 'Draft allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.convay_archive_record_snapshot('m1','read'); RAISE EXCEPTION 'Invalid purpose allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  DELETE FROM convay_private.fixture_permissions WHERE permission='rep_export';
  BEGIN PERFORM public.convay_archive_record_snapshot('m1','export'); RAISE EXCEPTION 'View-only export allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  DELETE FROM convay_private.fixture_permissions WHERE permission='admin_audit_log';
  p:=public.convay_archive_record_snapshot('m1','print');
  IF jsonb_array_length(p->'audit_events')<>0 OR (p->>'audit_available')::boolean THEN RAISE EXCEPTION 'Audit permission bypass'; END IF;
  DELETE FROM convay_private.tenant_memberships WHERE user_id=auth.uid();
  BEGIN PERFORM public.convay_archive_record_snapshot('m1','print'); RAISE EXCEPTION 'Revoked scope allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  IF has_function_privilege('anon','public.convay_archive_record_snapshot(text,text)','execute')
    OR NOT has_function_privilege('authenticated','public.convay_archive_record_snapshot(text,text)','execute') THEN RAISE EXCEPTION 'Invalid RPC ACL'; END IF;
END $test$;
