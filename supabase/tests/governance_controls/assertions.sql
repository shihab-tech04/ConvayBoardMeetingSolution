DO $$
DECLARE t uuid:='00000000-0000-0000-0000-000000000101'; other_t uuid:='00000000-0000-0000-0000-000000000102';
 sec jsonb:='{"policy_name":"Access","policy_type":"Access Control","applies_to":["All Users"],"description":"Access policy","impact":"Review access","effective_date":"2020-01-01"}';
 ret jsonb:='{"policy_name":"Documents","entity_type":"Documents","retention_period":"1 Year","disposal_method":"Secure Delete","legal_basis":"Approved schedule","effective_date":"2020-01-01"}';
 h jsonb:='{"hold_title":"Investigation","reference":"L-1","record_scope":["Specific Meeting"],"meeting_record_id":"m-1","reason":"Review","custodian":"Secretary","start_date":"2020-01-01"}';
 r jsonb; req uuid:=gen_random_uuid(); sid uuid; rid uuid; hid uuid; rev integer; n integer;
BEGIN
 PERFORM set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);
 PERFORM set_config('request.jwt.claims','{"session_id":"00000000-0000-0000-0000-000000000301"}',true);
 BEGIN
  PERFORM public.convay_governance_control(other_t,'security','list',NULL,NULL,NULL,NULL,NULL);
  RAISE EXCEPTION 'Wrong tenant accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',true);
 PERFORM set_config('request.jwt.claims','{"session_id":"00000000-0000-0000-0000-000000000302"}',true);
 BEGIN
  PERFORM public.convay_governance_control(t,'security','list',NULL,NULL,NULL,NULL,NULL);
  RAISE EXCEPTION 'Delegated administrator accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
  PERFORM public.convay_governance_control(t,'retention','list',NULL,NULL,NULL,NULL,NULL);
  RAISE EXCEPTION 'Delegated retention administrator accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);
 PERFORM set_config('request.jwt.claims','{}',true);
 BEGIN
  PERFORM public.convay_governance_control(t,'security','list',NULL,NULL,NULL,NULL,NULL);
  RAISE EXCEPTION 'Sessionless access accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claims','{"session_id":"00000000-0000-0000-0000-000000000301"}',true);
 BEGIN
  PERFORM public.convay_governance_control(t,'security','create',NULL,0,gen_random_uuid(),sec||'{"disable_root":true}','change');
  RAISE EXCEPTION 'Root protection bypass accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 r:=public.convay_governance_control(t,'security','create',NULL,0,req,sec,'initial');
 sid:=(r->>'id')::uuid;
 IF (public.convay_governance_control(t,'security','create',NULL,0,req,sec,'initial')->>'replayed')<>'true'
 THEN RAISE EXCEPTION 'Retry not idempotent'; END IF;
 BEGIN
  PERFORM public.convay_governance_control(t,'security','create',NULL,0,req,sec,'changed');
  RAISE EXCEPTION 'Request reuse accepted'; EXCEPTION WHEN unique_violation THEN NULL; END;
 r:=public.convay_governance_control(t,'security','activate',sid,1,gen_random_uuid(),NULL,'approve');
 IF r->>'status'<>'Active' THEN RAISE EXCEPTION 'Activation failed'; END IF;
 BEGIN
  PERFORM public.convay_governance_control(t,'security','revise',sid,1,gen_random_uuid(),sec,'stale');
  RAISE EXCEPTION 'Stale version accepted'; EXCEPTION WHEN serialization_failure THEN NULL; END;
 r:=public.convay_governance_control(t,'security','revise',sid,2,gen_random_uuid(),sec||'{"description":"Updated"}','reviewed');
 IF (r->>'revision')<>'3' OR jsonb_array_length(public.convay_governance_control(t,'security','history',sid,NULL,NULL,NULL,NULL)->'versions')<>3
 THEN RAISE EXCEPTION 'History not preserved'; END IF;
 BEGIN
  UPDATE convay_private.governance_control_versions SET reason='rewrite' WHERE control_id=sid;
  RAISE EXCEPTION 'History changed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload,created_by,updated_at)
 VALUES ('bms.meetings','m-1',t,'{"meeting_id":"meeting-1","approval_status":"Approved"}',auth.uid(),'2010-01-01'),
 ('bms.documents','d-1',t,'{"doc_id":"doc-1","approval_status":"Approved"}',auth.uid(),'2010-01-01'),
 ('bms.documents','d-2',t,'{"doc_id":"doc-2","approval_status":"Approved"}',auth.uid(),'2010-01-01'),
 ('bms.documents','draft-1',t,'{"doc_id":"draft-1","approval_status":"Draft"}',auth.uid(),'2010-01-01'),
 ('bms.meetingDocumentLinks','link-1',t,'{"meeting_id":"meeting-1","document_id":"doc-1"}',auth.uid(),'2010-01-01'),
 ('bms.docversions','version-1',t,'{"document_id":"doc-1"}',auth.uid(),'2010-01-01');
 BEGIN
  DELETE FROM public.convay_entity_records WHERE entity_key='bms.documents' AND record_id='d-2';
  RAISE EXCEPTION 'Missing policy permitted purge'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 UPDATE public.convay_entity_records SET payload=payload||'{"approval_status":"Draft"}' WHERE record_id='d-2';
 BEGIN
  DELETE FROM public.convay_entity_records WHERE record_id='d-2';
  RAISE EXCEPTION 'Draft downgrade permitted purge'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload,created_by)
 VALUES ('bms.meetings','draft-meeting',t,'{"meeting_id":"draft-meeting","approval_status":"Draft"}',auth.uid()),
 ('bms.participants','draft-participant',t,'{"meeting_id":"draft-meeting"}',auth.uid());
 DELETE FROM public.convay_entity_records WHERE record_id='draft-participant';
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload,created_by)
 VALUES('bms.participants','draft-participant-2',t,'{"meeting_id":"draft-meeting"}',auth.uid());
 UPDATE public.convay_entity_records SET payload=payload||'{"approval_status":"Pending Approval"}' WHERE record_id='draft-meeting';
 BEGIN
  DELETE FROM public.convay_entity_records WHERE record_id='draft-participant-2';
  RAISE EXCEPTION 'Submitted meeting child purged'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 DELETE FROM public.convay_entity_records WHERE record_id='draft-1';
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload,created_by)
 VALUES('bms.documents','draft-1',t,'{"approval_status":"Approved"}',auth.uid());
 BEGIN
  DELETE FROM public.convay_entity_records WHERE record_id='draft-1';
  RAISE EXCEPTION 'Reused draft identity permitted purge'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 UPDATE public.convay_entity_records SET updated_at='2010-01-01' WHERE record_id IN ('d-1','d-2');
 r:=public.convay_governance_control(t,'retention','create',NULL,0,gen_random_uuid(),ret,'schedule');
 rid:=(r->>'id')::uuid;
 PERFORM public.convay_governance_control(t,'retention','activate',rid,1,gen_random_uuid(),NULL,'approved');
 r:=public.convay_governance_control(t,'hold','create',NULL,0,gen_random_uuid(),h,'legal hold');
 hid:=(r->>'id')::uuid;
 IF NOT convay_private.retention_hold_applies(t,'bms.documents','d-1','{"doc_id":"doc-1"}') THEN RAISE EXCEPTION 'Linked hold missing'; END IF;
 IF NOT convay_private.retention_hold_applies(t,'bms.docversions','version-1','{"document_id":"doc-1"}')
 THEN RAISE EXCEPTION 'Linked document version was not held'; END IF;
 BEGIN
  UPDATE public.convay_entity_records SET payload='{"document_id":"other"}' WHERE record_id='version-1';
  RAISE EXCEPTION 'Held version reparented'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
  DELETE FROM public.convay_entity_records WHERE record_id='version-1';
  RAISE EXCEPTION 'Held version removed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
  DELETE FROM public.convay_entity_records WHERE record_id='link-1';
  RAISE EXCEPTION 'Held link removed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
  DELETE FROM public.convay_entity_records WHERE record_id='d-1';
  RAISE EXCEPTION 'Held document purged'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 INSERT INTO public.convay_document_content VALUES('content-1','doc-1','body','doc-1/file', '2010-01-01');
 INSERT INTO storage.objects VALUES('convay-documents','doc-1/file');
 BEGIN
  DELETE FROM public.convay_document_content WHERE id='content-1';
  RAISE EXCEPTION 'Held content purged'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
  UPDATE public.convay_document_content SET content='changed' WHERE id='content-1';
  RAISE EXCEPTION 'Held content overwritten'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF convay_private.retention_storage_delete_allowed('doc-1/file') THEN RAISE EXCEPTION 'Held storage deletion allowed'; END IF;
 PERFORM public.convay_governance_control(t,'hold','review',hid,1,gen_random_uuid(),NULL,'review');
 IF convay_private.retention_storage_delete_allowed('doc-1/file') THEN RAISE EXCEPTION 'Review lifted hold'; END IF;
 PERFORM public.convay_governance_control(t,'hold','release',hid,2,gen_random_uuid(),NULL,'release approved');
 IF NOT convay_private.retention_storage_delete_allowed('doc-1/file') THEN RAISE EXCEPTION 'Released hold still blocked'; END IF;
 BEGIN
  DELETE FROM public.convay_entity_records WHERE record_id='d-1';
  RAISE EXCEPTION 'Document deleted with attached content'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 DELETE FROM public.convay_document_content WHERE id='content-1';
 DELETE FROM public.convay_entity_records WHERE record_id='link-1';
 DELETE FROM public.convay_entity_records WHERE record_id='d-1';
 IF NOT convay_private.retention_storage_delete_allowed('doc-1/file') THEN RAISE EXCEPTION 'Eligible cleanup denied'; END IF;
 -- A hold placed after metadata deletion must still protect the queued object.
 r:=public.convay_governance_control(t,'hold','create',NULL,0,gen_random_uuid(),h||'{"record_scope":["Documents"],"meeting_record_id":null}','late hold');
 IF convay_private.retention_storage_delete_allowed('doc-1/file') THEN RAISE EXCEPTION 'Late hold did not protect queued object'; END IF;
 SET LOCAL ROLE authenticated;
 DELETE FROM storage.objects WHERE bucket_id='convay-documents' AND name='doc-1/file';
 GET DIAGNOSTICS n=ROW_COUNT;
 RESET ROLE;
 IF n<>0 THEN RAISE EXCEPTION 'Storage RLS bypassed hold'; END IF;
 BEGIN
  DELETE FROM storage.objects WHERE bucket_id='convay-documents' AND name='doc-1/file';
  RAISE EXCEPTION 'Privileged Storage deletion bypassed hold'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
