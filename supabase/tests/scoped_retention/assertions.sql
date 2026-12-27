DO $test$
DECLARE
 t uuid:='00000000-0000-0000-0000-000000000101'; other uuid:='00000000-0000-0000-0000-000000000102';
 actor uuid:='00000000-0000-0000-0000-000000000001';
 hold_id uuid:=gen_random_uuid(); policy_id uuid:=gen_random_uuid(); req uuid:=gen_random_uuid();
 hold jsonb; policy jsonb; r jsonb; r2 jsonb;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',actor::text,true);
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload,created_at) VALUES
  ('bms.meetings','meeting-a',t,'{"id":"meeting-a","meeting_id":"meeting-a"}',now()-interval '4 years'),
  ('bms.meetings','meeting-b',t,'{"id":"meeting-b","meeting_id":"meeting-b"}',now()-interval '4 years'),
  ('bms.documents','doc-a',t,'{"id":"doc-a","meeting_id":"meeting-a"}',now()-interval '4 years'),
  ('bms.documents','doc-b',t,'{"id":"doc-b","meeting_id":"meeting-b"}',now()-interval '4 years'),
  ('bms.documents','doc-unknown',t,'{"id":"doc-unknown"}',now()-interval '4 years'),
  ('bms.docversions','ver-a',t,'{"id":"ver-a","document_id":"doc-a"}',now()-interval '4 years'),
  ('bms.documents','other-doc',other,'{"id":"other-doc"}',now()-interval '4 years');
 r:=public.convay_retention_purge_check(t,'bms.documents','doc-a');
 IF r->>'reason'<>'no_policy' OR (r->>'eligible')::boolean THEN RAISE EXCEPTION 'Missing policy must retain'; END IF;
 policy:=jsonb_build_object('policy_name','Document policy','entity_type','Documents',
  'retention_period','2 Years','disposal_method','Secure Delete','effective_date','2000-01-01','status','Active');
 r:=public.convay_retention_manage(t,'policy','create',policy_id,0,gen_random_uuid(),policy);
 IF (r->>'revision')::int<>1 OR NOT (public.convay_retention_purge_check(t,'bms.documents','doc-a')->>'eligible')::boolean
 THEN RAISE EXCEPTION 'Elapsed policy not recognized'; END IF;
 hold:=jsonb_build_object('hold_title','Case hold','reference','REF-1','record_scope',jsonb_build_array('Specific Meeting'),
  'meeting_id','meeting-a','reason','Preserve records','custodian','Legal','start_date','2000-01-01','status','Active');
 r:=public.convay_retention_manage(t,'hold','create',hold_id,0,req,hold);
 r2:=public.convay_retention_manage(t,'hold','create',hold_id,0,req,hold);
 IF r<>r2 THEN RAISE EXCEPTION 'Retry receipt mismatch'; END IF;
 BEGIN
  PERFORM public.convay_retention_manage(t,'hold','create',hold_id,0,req,hold||'{"reason":"Changed"}');
  RAISE EXCEPTION 'Conflicting request accepted';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 IF public.convay_retention_purge_check(t,'bms.documents','doc-a')->>'reason'<>'legal_hold'
  OR public.convay_retention_purge_check(t,'bms.documents','doc-unknown')->>'reason'<>'legal_hold'
  OR NOT (public.convay_retention_purge_check(t,'bms.documents','doc-b')->>'eligible')::boolean
 THEN RAISE EXCEPTION 'Incorrect specific hold scope'; END IF;
 BEGIN DELETE FROM public.convay_entity_records WHERE record_id='doc-a';
  RAISE EXCEPTION 'Held document deleted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN DELETE FROM public.convay_entity_records WHERE record_id='ver-a';
  RAISE EXCEPTION 'Held version deleted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN UPDATE public.convay_entity_records SET payload=payload||'{"meeting_id":"meeting-b"}' WHERE record_id='doc-a';
  RAISE EXCEPTION 'Held reference moved'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF NOT convay_private.retention_storage_allowed('doc-b/file') OR convay_private.retention_storage_allowed('doc-a/file')
 THEN RAISE EXCEPTION 'Storage hold scope incorrect'; END IF;
 INSERT INTO storage.objects(bucket_id,name) VALUES('convay-documents','doc-a/file'),('convay-documents','doc-b/file');
 PERFORM set_config('role','authenticated',true);
 DELETE FROM storage.objects WHERE name IN ('doc-a/file','doc-b/file');
 IF NOT EXISTS(SELECT 1 FROM storage.objects WHERE name='doc-a/file')
  OR EXISTS(SELECT 1 FROM storage.objects WHERE name='doc-b/file') THEN RAISE EXCEPTION 'Storage RLS failed'; END IF;
 PERFORM set_config('role','none',true);
 PERFORM set_config('role','service_role',true);
 BEGIN DELETE FROM storage.objects WHERE name='doc-a/file';
  RAISE EXCEPTION 'Service role deleted held file'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('role','none',true);
 BEGIN
  PERFORM public.convay_retention_manage(t,'hold','revise',hold_id,1,gen_random_uuid(),hold||'{"meeting_id":"meeting-b"}');
  RAISE EXCEPTION 'Hold scope changed'; EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  PERFORM public.convay_retention_manage(t,'hold','revise',hold_id,0,gen_random_uuid(),hold);
  RAISE EXCEPTION 'Stale revision accepted'; EXCEPTION WHEN serialization_failure THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',true);
 BEGIN PERFORM public.convay_retention_read(t); RAISE EXCEPTION 'Unprivileged read accepted';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000005',true);
 BEGIN PERFORM public.convay_retention_read(t); RAISE EXCEPTION 'Foreign tenant read accepted';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF public.convay_retention_read(other)<>'[]'::jsonb THEN RAISE EXCEPTION 'Tenant records leaked'; END IF;
 PERFORM set_config('request.jwt.claim.sub',actor::text,true);
 r:=public.convay_retention_manage(t,'hold','release',hold_id,1,gen_random_uuid(),'{"release_reason":"Legal release approved"}');
 IF r->'record'->>'status'<>'Released' OR jsonb_array_length(public.convay_retention_history(t,hold_id))<>2
  OR NOT (public.convay_retention_purge_check(t,'bms.documents','doc-a')->>'eligible')::boolean
 THEN RAISE EXCEPTION 'Release or history failed'; END IF;
 BEGIN UPDATE convay_private.retention_versions SET record='{}' WHERE id=hold_id;
  RAISE EXCEPTION 'History changed'; EXCEPTION WHEN check_violation THEN NULL; END;
 IF has_function_privilege('anon','public.convay_retention_manage(uuid,text,text,uuid,bigint,uuid,jsonb)','EXECUTE')
  OR has_table_privilege('authenticated','convay_private.retention_records','SELECT')
 THEN RAISE EXCEPTION 'Unexpected direct grant'; END IF;
END $test$;
