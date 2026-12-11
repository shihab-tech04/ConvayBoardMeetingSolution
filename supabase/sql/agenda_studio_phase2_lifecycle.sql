
-- C12 terminal-version archive/restore, separate from revision creation.
-- Preserve immutable snapshots, votes, attachment pins and original status.
-- No public grant or capability activation.
ALTER TABLE convay_private.studio_requests DROP CONSTRAINT studio_requests_operation_round;
ALTER TABLE convay_private.studio_requests ADD CONSTRAINT studio_requests_operation_round CHECK(operation IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm','comment_post','send_submit','review_decision','version_archive','version_restore'));
ALTER TABLE convay_private.studio_events DROP CONSTRAINT studio_events_action_round;
ALTER TABLE convay_private.studio_events ADD CONSTRAINT studio_events_action_round CHECK(action IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm','comment_post','send_submit','review_decision','version_archive','version_restore'));
ALTER TABLE convay_private.studio_requests DROP CONSTRAINT studio_requests_outcome_round;
ALTER TABLE convay_private.studio_requests ADD CONSTRAINT studio_requests_outcome_round CHECK ((CASE WHEN result->'ok'='true'::jsonb THEN result->>'outcome'='committed' AND
 CASE WHEN operation='comment_post' THEN result->>'status' IN ('Pending Approval','Partially Approved')
 WHEN operation IN ('send_submit','review_decision') THEN result->>'status' IN ('Pending Approval','Partially Approved','Approved','Rejected','Revision Requested')
 WHEN operation IN ('version_archive','version_restore') THEN result->>'status' IN ('Approved','Rejected','Revision Requested')
 ELSE result->>'status'='Draft' END
 ELSE result->>'outcome'='definitive_noncommit' AND result->>'status'='rejected' END) IS TRUE);

CREATE FUNCTION convay_private.studio_dispatch_terminal_archive(p_tenant uuid,p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); r text; ver int; req uuid; args jsonb; v convay_private.studio_versions;
 prior convay_private.studio_requests; sn convay_private.studio_snapshots; e public.convay_entity_records;
 op text; exp bigint; hash text; marker timestamptz; actor_name text; reason text; payload_next jsonb; o jsonb; n int;
BEGIN
 IF a IS NULL OR NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_approve') THEN RAISE EXCEPTION 'Existing archive authority required' USING ERRCODE='42501'; END IF;
 IF p_operation IS NULL OR p_operation NOT IN ('version_archive','version_restore','result')
 OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Invalid archive envelope' USING ERRCODE='22023'; END IF;
 IF p_request->>'tenant_id' IS NOT NULL AND p_request->>'tenant_id' IS DISTINCT FROM p_tenant::text THEN RAISE EXCEPTION 'Authorized archive scope required' USING ERRCODE='42501'; END IF;
 r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;req:=(p_request->>'request_id')::uuid;args:=p_request->'args';
 op:=CASE WHEN p_operation='result' THEN args->>'expected_operation' ELSE p_operation END;
 IF op IS NULL OR op NOT IN ('version_archive','version_restore') THEN RAISE EXCEPTION 'Exact archive operation required' USING ERRCODE='22023'; END IF;
 IF convay_private.studio_frozen_capacity(p_tenant,r,ver,a) IS NULL THEN RAISE EXCEPTION 'Authorized terminal version required' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||a::text||':'||op||':'||req::text,0));
 SELECT * INTO prior FROM convay_private.studio_requests WHERE tenant_id=p_tenant AND actor_id=a AND operation=op AND request_id=req;
 IF p_operation='result' THEN
  IF p_request->>'expected_revision' IS NOT NULL OR EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('lookup_request_id','expected_operation','expected_version_no'))
   OR args->>'lookup_request_id' IS DISTINCT FROM req::text OR (args ? 'expected_version_no' AND args->'expected_version_no' IS DISTINCT FROM to_jsonb(ver))
  THEN RAISE EXCEPTION 'Exact archive receipt required' USING ERRCODE='22023'; END IF;
  IF prior.request_id IS NULL THEN RETURN jsonb_build_object('ok',false,'committed',false,'outcome','unknown','code','UNKNOWN_COMMIT','request_id',req,'operation',op,'root_id',r,'version_no',ver,'retryable',true); END IF;
 ELSE
  exp:=convay_private.studio_parse_revision(p_request->'expected_revision');
  IF op='version_archive' THEN
   IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('soft_archive','reason')) OR args->'soft_archive' IS DISTINCT FROM 'true'::jsonb OR jsonb_typeof(args->'reason') IS DISTINCT FROM 'string'
    OR length(convay_private.studio_js_trim(args->>'reason')) NOT BETWEEN 1 AND 4000 THEN RAISE EXCEPTION 'Archive reason required' USING ERRCODE='22023'; END IF;
   reason:=convay_private.studio_js_trim(args->>'reason');
  ELSE
   IF args IS DISTINCT FROM '{"restore":true}'::jsonb THEN RAISE EXCEPTION 'Explicit restore required' USING ERRCODE='22023'; END IF;
  END IF;
  hash:=encode(sha256(convert_to(p_request::text,'UTF8')),'hex');
 END IF;
 IF prior.request_id IS NOT NULL THEN
  IF prior.root_id IS DISTINCT FROM r OR prior.version_no IS DISTINCT FROM ver OR (p_operation<>'result' AND prior.input_hash IS DISTINCT FROM hash)
  THEN RAISE EXCEPTION 'Archive receipt identity conflict' USING ERRCODE='40001'; END IF;
  RETURN prior.result||jsonb_build_object('status','committed');
 END IF;
 PERFORM 1 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=r FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Current registry unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver FOR UPDATE;
 IF v.revision IS DISTINCT FROM exp THEN RAISE EXCEPTION 'Archive revision conflict' USING ERRCODE='40001'; END IF;
 IF v.state NOT IN ('Approved','Rejected','Revision Requested') OR EXISTS(SELECT 1 FROM convay_private.studio_versions z WHERE z.tenant_id=p_tenant AND z.root_id=r AND z.version_no>ver)
 OR (op='version_archive') IS DISTINCT FROM (v.archived_at IS NULL)
 THEN RAISE EXCEPTION 'Current unbound terminal version required' USING ERRCODE='23514'; END IF;
 IF convay_private.studio_frozen_capacity(p_tenant,r,ver,a) IS NULL OR NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_approve') THEN RAISE EXCEPTION 'Current archive authority required' USING ERRCODE='42501'; END IF;
 PERFORM convay_private.studio_project_frozen_snapshot(p_tenant,r,ver);
 SELECT * INTO STRICT sn FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver;
 PERFORM 1 FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r ORDER BY x.record_id COLLATE "C" FOR UPDATE;
 SELECT count(*) INTO n FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r;
 IF n<>1+jsonb_array_length(sn.content->'items') OR EXISTS(SELECT 1 FROM public.convay_entity_records l
 WHERE l.entity_key='bms.meetingAgendaLinks' AND l.payload->>'agenda_id' IN (SELECT x.record_id FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r))
 THEN RAISE EXCEPTION 'Bound agenda or inconsistent tree cannot be archived/restored' USING ERRCODE='23514'; END IF;
 SELECT display_name INTO actor_name FROM public.user_profiles WHERE user_id=a AND account_status='active';
 IF actor_name IS NULL THEN RAISE EXCEPTION 'Current actor required' USING ERRCODE='42501'; END IF;
 marker:=CASE WHEN op='version_archive' THEN statement_timestamp() END;
 FOR e IN SELECT x.* FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r ORDER BY (x.payload->>'agenda_level')::int DESC,x.record_id COLLATE "C" LOOP
  IF e.payload->>'studio_version_no' IS DISTINCT FROM ver::text OR e.payload->>'approval_status' IS DISTINCT FROM v.state OR NULLIF(e.payload->>'meeting_id','') IS NOT NULL
   OR NULLIF(e.payload->>'archived_at','')::timestamptz IS DISTINCT FROM v.archived_at
   OR convay_private.studio_hash_row(e.payload) IS DISTINCT FROM convay_private.studio_hash_row(CASE WHEN e.record_id=r THEN sn.content->'root' ELSE (SELECT x FROM jsonb_array_elements(sn.content->'items') x WHERE x->>'id'=e.record_id) END)
  THEN RAISE EXCEPTION 'Registry differs from terminal snapshot' USING ERRCODE='23514'; END IF;
  payload_next:=e.payload||jsonb_build_object('archived_at',marker,'archived_by',CASE WHEN marker IS NOT NULL THEN actor_name END,'updated_at',statement_timestamp(),'updated_by',actor_name);
  INSERT INTO convay_private.studio_archive_write_authority VALUES(txid_current(),pg_backend_pid(),a,p_tenant,r,ver,e.record_id,e.revision,encode(sha256(convert_to(payload_next::text,'UTF8')),'hex'));
  UPDATE public.convay_entity_records SET payload=payload_next WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=e.record_id AND revision=e.revision;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM convay_private.studio_archive_write_authority z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid()) THEN RAISE EXCEPTION 'Archive authority not consumed' USING ERRCODE='40001'; END IF;
 END LOOP;
 UPDATE convay_private.studio_versions SET archived_at=marker,revision=revision+1 WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver RETURNING * INTO v;
 o:=jsonb_build_object('ok',true,'committed',true,'outcome','committed','status',v.state,'request_id',req,'operation',op,'tenant_id',p_tenant,'actor_id',a,'root_id',r,'version_no',ver,'revision',v.revision::text,'server_time',statement_timestamp(),'data',jsonb_build_object('approval_status',v.state,'archived_at',marker,'committed',true));
 INSERT INTO convay_private.studio_requests(tenant_id,actor_id,operation,request_id,root_id,version_no,input_hash,result) VALUES(p_tenant,a,op,req,r,ver,hash,o);
 INSERT INTO convay_private.studio_events(tenant_id,root_id,version_no,actor_id,action,data) VALUES(p_tenant,r,ver,a,op,jsonb_build_object('request_id',req,'status_from',v.state,'status_to',v.state,'archived_at',marker,'reason',reason));
 RETURN o||jsonb_build_object('status','committed');
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_dispatch_terminal_archive(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
