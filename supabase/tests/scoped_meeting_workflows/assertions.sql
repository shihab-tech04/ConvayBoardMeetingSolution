-- These assertions execute in a disposable database only.
DO $test$
DECLARE t uuid:='00000000-0000-0000-0000-000000000101';
 other_t uuid:='00000000-0000-0000-0000-000000000102';
 maker uuid:='00000000-0000-0000-0000-000000000001';
 a uuid:='00000000-0000-0000-0000-000000000002';
 b uuid:='00000000-0000-0000-0000-000000000003';
 outsider uuid:='00000000-0000-0000-0000-000000000004';
 cfg jsonb; r jsonb; d uuid; req uuid; body jsonb; v integer;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',maker::text,true);
 IF has_function_privilege('anon','public.convay_meeting_workflow_admin(uuid,text,uuid,integer,uuid,jsonb)','execute')
  OR has_table_privilege('authenticated','convay_private.meeting_workflow_versions','select')
 THEN RAISE EXCEPTION 'Workflow data exposed'; END IF;
 cfg:=jsonb_build_object('name','Two reviewers','allow_self_approval',false,'allow_revision',true,'steps',
  jsonb_build_array(jsonb_build_object('name','First','approver_ids',jsonb_build_array(a)),
                    jsonb_build_object('name','Second','approver_ids',jsonb_build_array(b))));
 req:=gen_random_uuid();
 r:=public.convay_meeting_workflow_admin(t,'save',NULL,0,req,cfg);
 d:=(r->>'id')::uuid; v:=(r->>'revision')::integer;
 IF v<>1 OR (r->>'active_version') IS NOT NULL THEN RAISE EXCEPTION 'Draft creation failed'; END IF;
 IF (public.convay_meeting_workflow_admin(t,'save',NULL,0,req,cfg)->>'replayed')::boolean IS NOT TRUE
 THEN RAISE EXCEPTION 'Retry not idempotent'; END IF;
 BEGIN PERFORM public.convay_meeting_workflow_admin(t,'save',NULL,0,req,cfg||'{"name":"Changed"}');
  RAISE EXCEPTION 'Conflicting request accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 BEGIN PERFORM public.convay_meeting_workflow_admin(other_t,'read',d,NULL,NULL,NULL);
  RAISE EXCEPTION 'Foreign read accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.convay_meeting_workflow_admin(t,'save',d,0,gen_random_uuid(),cfg);
  RAISE EXCEPTION 'Stale revision accepted'; EXCEPTION WHEN serialization_failure THEN NULL; END;
 BEGIN PERFORM public.convay_meeting_workflow_admin(t,'save',d,v,gen_random_uuid(),
   jsonb_set(cfg,'{steps,0,approver_ids}',jsonb_build_array(outsider)));
  RAISE EXCEPTION 'Ineligible reviewer accepted'; EXCEPTION WHEN check_violation THEN NULL; END;
 r:=public.convay_meeting_workflow_admin(t,'activate',d,v,gen_random_uuid(),'{}');
 v:=(r->>'revision')::integer;
 body:='{"id":"meeting-a","meeting_id":"meeting-a","meeting_title":"First meeting","approval_status":"Draft"}';
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload)
  VALUES('bms.meetings','meeting-a',t,body);
 UPDATE public.convay_entity_records SET payload=payload||'{"approval_status":"Pending Approval"}' WHERE record_id='meeting-a';
 IF (public.convay_meeting_workflow_status(t,'meeting-a')->>'version')::integer<>1
 THEN RAISE EXCEPTION 'Submission not pinned'; END IF;
 -- Editing a definition creates a draft version without changing in-flight requests.
 r:=public.convay_meeting_workflow_admin(t,'save',d,v,gen_random_uuid(),cfg||'{"name":"Version two"}');
 v:=(r->>'revision')::integer;
 IF (r->>'active_version')::integer<>1 OR (r->>'current_version')::integer<>2 THEN RAISE EXCEPTION 'Version pin changed'; END IF;
 PERFORM public.convay_meeting_workflow_admin(t,'activate',d,v,gen_random_uuid(),'{}');
 IF (public.convay_meeting_workflow_status(t,'meeting-a')->>'version')::integer<>1
 THEN RAISE EXCEPTION 'In-flight version changed'; END IF;
 BEGIN UPDATE public.convay_entity_records SET payload=payload||'{"approval_status":"Approved"}' WHERE record_id='meeting-a';
  RAISE EXCEPTION 'Self approval accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub',b::text,true);
 BEGIN UPDATE public.convay_entity_records SET payload=payload||'{"approval_status":"Approved"}' WHERE record_id='meeting-a';
  RAISE EXCEPTION 'Skipped step accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub',a::text,true);
 r:=convay_private.approve_meeting_request('meeting-a','First review');
 IF r->>'approval_status'<>'Pending Approval' THEN RAISE EXCEPTION 'Intermediate approval misreported'; END IF;
 IF (public.convay_meeting_workflow_status(t,'meeting-a')->>'next_step')::integer<>2 THEN RAISE EXCEPTION 'Step not advanced'; END IF;
 PERFORM set_config('request.jwt.claim.sub',b::text,true);
 r:=convay_private.approve_meeting_request('meeting-a','Final review');
 IF r->>'approval_status'<>'Approved' OR public.convay_meeting_workflow_status(t,'meeting-a')->>'state'<>'Approved'
 THEN RAISE EXCEPTION 'Final approval failed'; END IF;
 -- A later lifecycle state must not remove the content lock.
 UPDATE public.convay_entity_records SET payload=payload||'{"approval_status":"Scheduled"}' WHERE record_id='meeting-a';
 BEGIN UPDATE public.convay_entity_records SET payload=payload||'{"unexpected_field":"changed"}' WHERE record_id='meeting-a';
  RAISE EXCEPTION 'Scheduled content changed'; EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN UPDATE public.convay_entity_records SET payload=payload-'approval_status' WHERE record_id='meeting-a';
  RAISE EXCEPTION 'Approved status removed'; EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN UPDATE public.convay_entity_records SET record_id='renamed' WHERE record_id='meeting-a';
  RAISE EXCEPTION 'Governed identity changed'; EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN UPDATE public.convay_entity_records SET payload=payload||'{"meeting_date":"2030-01-01"}' WHERE record_id='meeting-a';
  RAISE EXCEPTION 'Schedule changed without rescheduling'; EXCEPTION WHEN check_violation THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub',maker::text,true);
 UPDATE public.convay_entity_records SET payload=payload||'{"approval_status":"Rescheduled","meeting_date":"2030-01-01"}' WHERE record_id='meeting-a';
 PERFORM set_config('request.jwt.claim.sub',b::text,true);
 BEGIN DELETE FROM public.convay_entity_records WHERE record_id='meeting-a';
  RAISE EXCEPTION 'Governed history deleted'; EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN UPDATE public.convay_entity_records SET payload=payload||'{"meeting_title":"Altered"}' WHERE record_id='meeting-a';
  RAISE EXCEPTION 'Approved content changed'; EXCEPTION WHEN check_violation THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub',maker::text,true);
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload)
  VALUES('bms.meetings','meeting-b',t,'{"id":"meeting-b","meeting_id":"meeting-b","approval_status":"Pending Approval"}');
 PERFORM set_config('request.jwt.claim.sub',a::text,true);
 UPDATE public.convay_entity_records SET payload=payload||'{"approval_status":"Revision Requested","revision_instructions":"Please correct title"}'
  WHERE record_id='meeting-b';
 PERFORM set_config('request.jwt.claim.sub',maker::text,true);
 UPDATE public.convay_entity_records SET payload=payload||'{"approval_status":"Draft","meeting_title":"Corrected"}' WHERE record_id='meeting-b';
 UPDATE public.convay_entity_records SET payload=payload||'{"approval_status":"Pending Approval"}' WHERE record_id='meeting-b';
 r:=public.convay_meeting_workflow_status(t,'meeting-b');
 IF (r->>'attempt')::integer<>2 OR (r->>'version')::integer<>2 OR jsonb_array_length(r->'events')<>3
 THEN RAISE EXCEPTION 'Revision history incorrect: %',r; END IF;
 PERFORM set_config('request.jwt.claim.sub',a::text,true);
 UPDATE public.convay_entity_records SET payload=payload||'{"approval_status":"Rejected","rejection_reason":"Insufficient details"}'
  WHERE record_id='meeting-b';
 IF public.convay_meeting_workflow_status(t,'meeting-b')->>'state'<>'Rejected' THEN RAISE EXCEPTION 'Rejection missing'; END IF;
 BEGIN UPDATE public.convay_entity_records SET payload=payload||'{"meeting_title":"Altered"}' WHERE record_id='meeting-b';
  RAISE EXCEPTION 'Rejected content changed'; EXCEPTION WHEN check_violation THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub',outsider::text,true);
 BEGIN PERFORM public.convay_meeting_workflow_status(t,'meeting-a'); RAISE EXCEPTION 'Unprivileged read accepted';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub',maker::text,true);
 BEGIN UPDATE convay_private.meeting_workflow_versions SET config='{}' WHERE definition_id=d;
  RAISE EXCEPTION 'Immutable version changed'; EXCEPTION WHEN check_violation THEN NULL; END;
 IF jsonb_array_length(public.convay_meeting_workflow_admin(t,'history',d,NULL,NULL,NULL)->'versions')<>2
 THEN RAISE EXCEPTION 'Version history missing'; END IF;
END $test$;
