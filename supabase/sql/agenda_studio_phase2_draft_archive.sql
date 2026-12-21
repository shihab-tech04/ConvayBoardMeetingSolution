-- C12 archive/restore of the current unsubmitted draft under the existing
-- approver archive grant, maker privacy, and exact revision. No hard deletion.
ALTER TABLE convay_private.studio_requests DROP CONSTRAINT studio_requests_outcome_round;
ALTER TABLE convay_private.studio_requests ADD CONSTRAINT studio_requests_outcome_round CHECK ((CASE WHEN result->'ok'='true'::jsonb THEN result->>'outcome'='committed' AND
 CASE WHEN operation='comment_post' THEN result->>'status' IN ('Pending Approval','Partially Approved')
 WHEN operation IN ('send_submit','review_decision') THEN result->>'status' IN ('Pending Approval','Partially Approved','Approved','Rejected','Revision Requested')
 WHEN operation IN ('version_archive','version_restore') THEN result->>'status' IN ('Draft','Approved','Rejected','Revision Requested')
 ELSE result->>'status'='Draft' END ELSE result->>'outcome'='definitive_noncommit' AND result->>'status'='rejected' END) IS TRUE);
CREATE FUNCTION convay_private.studio_lock_archived_draft_tree(p_tenant uuid,p_root text,p_version int,p_expected jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE v convay_private.studio_versions; o jsonb; actor uuid; root public.convay_entity_records;
BEGIN
 actor:=convay_private.studio_require_maker(p_tenant);
 SELECT * INTO root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=p_root FOR UPDATE;
 IF NOT FOUND OR root.created_by IS DISTINCT FROM actor THEN RAISE EXCEPTION 'Archived draft unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version FOR UPDATE;
 IF NOT FOUND OR v.created_by IS DISTINCT FROM actor OR v.state<>'Draft' OR v.archived_at IS NULL OR v.revision<>root.revision
 OR EXISTS(SELECT 1 FROM convay_private.studio_versions x WHERE x.tenant_id=p_tenant AND x.root_id=p_root AND x.version_no>p_version)
 THEN RAISE EXCEPTION 'Archived draft unavailable' USING ERRCODE='42501';END IF;
 IF p_expected IS NOT NULL AND convay_private.studio_parse_revision(p_expected)<>v.revision THEN RAISE EXCEPTION 'Archived draft revision conflict' USING ERRCODE='40001';END IF;
 -- Scope markers are server-assigned on Studio-created rows; legacy rows are never imported implicitly.
 PERFORM 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=p_tenant
 AND e.payload->>'studio_root_id'=p_root ORDER BY e.record_id COLLATE "C" FOR UPDATE;
 IF EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=p_tenant
 AND e.payload->>'studio_root_id'=p_root AND (e.created_by IS DISTINCT FROM actor OR e.payload->>'id' IS DISTINCT FROM e.record_id
 OR e.payload->>'studio_version_no' IS DISTINCT FROM p_version::text OR e.payload->>'approval_status' IS DISTINCT FROM 'Draft'
 OR NULLIF(e.payload->>'archived_at','')::timestamptz IS DISTINCT FROM v.archived_at)) THEN RAISE EXCEPTION 'Invalid Studio row identity' USING ERRCODE='23514'; END IF;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.record_id,'parent',NULLIF(e.payload->>'parent_agenda_id',''),'level',e.payload->'agenda_level','order',e.payload->'display_order','title',e.payload->>'agenda_title','revision',e.revision::text) ORDER BY e.record_id COLLATE "C"),'[]') INTO o
 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=p_tenant AND e.payload->>'studio_root_id'=p_root;
 IF NOT convay_private.studio_tree_valid(p_root,o) THEN RAISE EXCEPTION 'Incomplete or invalid Studio tree' USING ERRCODE='23514'; END IF;
 -- Never hide an attached row that lacks the expected marker/version or belongs to a foreign tenant.
 IF EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.payload->>'parent_agenda_id' IN (SELECT x->>'id' FROM jsonb_array_elements(o) x)
 AND (e.tenant_id IS DISTINCT FROM p_tenant OR e.payload->>'studio_root_id' IS DISTINCT FROM p_root OR e.payload->>'studio_version_no' IS DISTINCT FROM p_version::text)) THEN RAISE EXCEPTION 'Unscoped descendant detected' USING ERRCODE='23514'; END IF;
 PERFORM 1 FROM convay_private.studio_attachment_link l WHERE l.tenant_id=p_tenant AND l.root_id=p_root AND l.version_no=p_version ORDER BY l.link_id FOR UPDATE;
 IF EXISTS(SELECT 1 FROM convay_private.studio_attachment_link l WHERE l.tenant_id=p_tenant AND l.root_id=p_root AND l.version_no=p_version AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(o) x WHERE x->>'id'=l.item_id)) THEN RAISE EXCEPTION 'Orphan attachment pin' USING ERRCODE='23514'; END IF;
 -- Existing generic link rows cannot silently disappear in the new projection.
 IF EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agendaDocumentLinks' AND e.payload->>'agenda_id' IN(SELECT x->>'id' FROM jsonb_array_elements(o) x)) THEN RAISE EXCEPTION 'Legacy attachment reconciliation required' USING ERRCODE='23503'; END IF;
 RETURN o;
END $$;

CREATE FUNCTION convay_private.studio_read_archived_draft(p_tenant uuid,p_root text,p_version int) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE tree jsonb; root jsonb; items jsonb; revs jsonb; lib jsonb; staged jsonb; h record; p jsonb; meta jsonb; snaps jsonb:='[]'; comments jsonb:='[]'; timeline jsonb:='[]';
BEGIN
 tree:=convay_private.studio_lock_archived_draft_tree(p_tenant,p_root,p_version,NULL);
 SELECT payload||jsonb_build_object('tenant_id',tenant_id,'created_by',created_by) INTO root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=p_root AND tenant_id=p_tenant;
 SELECT COALESCE(jsonb_agg(payload||jsonb_build_object('tenant_id',tenant_id,'created_by',created_by) ORDER BY (payload->>'agenda_level')::int,payload->>'parent_agenda_id',(payload->>'display_order')::int,record_id),'[]') INTO items
 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND payload->>'studio_root_id'=p_root AND record_id<>p_root;
 SELECT jsonb_object_agg(x->>'id',x->'revision') INTO revs FROM jsonb_array_elements(tree) x;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',link_id,'agenda_id',item_id,'document_id',document_id,'document_version_id',document_version_id,'display_order',display_order,'origin','library','tenant_id',tenant_id,'linked_at',linked_at,'linked_by',linked_by) ORDER BY item_id,display_order,link_id),'[]') INTO lib FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND origin='library';
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',link_id,'agenda_id',item_id,'upload_id',upload_id,'file_name',file_name,'mime_type',mime_type,'bytes',bytes,'sha256',sha256,'display_order',display_order,'origin','staged','tenant_id',tenant_id,'linked_at',linked_at,'linked_by',linked_by) ORDER BY item_id,display_order,link_id),'[]') INTO staged FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND origin='staged';
 meta:=root->'agenda_studio';
 FOR h IN SELECT version_no FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p_root AND version_no<p_version ORDER BY version_no LOOP
  p:=convay_private.studio_project_frozen_tree(p_tenant,p_root,h.version_no);
  snaps:=snaps||(p->'root'->'agenda_studio'->'snapshots');
  comments:=comments||(p->'root'->'agenda_studio'->'comments');
  timeline:=timeline||(p->'root'->'agenda_studio'->'timeline');
 END LOOP;
 root:=root||jsonb_build_object('agenda_studio',meta||jsonb_build_object('staged_attachments',staged,'snapshots',snaps,'comments',comments,'timeline',timeline));
 IF meta->'lifecycle_reopened'='true'::jsonb THEN root:=root||jsonb_build_object('approval_status','Reopened'); END IF;
 RETURN jsonb_build_object('root',root,'items',items,'revisions',revs,'links',lib,'staged_attachments',staged,'tenant_id',p_tenant,'actor_id',auth.uid(),'version_no',p_version,'read_only',true);
END $$;


REVOKE ALL ON FUNCTION convay_private.studio_lock_archived_draft_tree(uuid,text,int,jsonb),convay_private.studio_read_archived_draft(uuid,text,int) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION convay_private.studio_archived_draft_read_entry(p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); v convay_private.studio_versions; t uuid; r text; ver int; candidates uuid[]; d jsonb;
BEGIN
 IF a IS NULL OR jsonb_typeof(p_request) IS DISTINCT FROM 'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
 OR (p_request->>'version_no' IS NOT NULL AND (jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'))
 OR p_request->>'expected_revision' IS NOT NULL OR p_request->'args' IS DISTINCT FROM '{}'::jsonb THEN RAISE EXCEPTION 'Exact archived draft read required' USING ERRCODE='22023';END IF;
 r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;
 SELECT array_agg(z.tenant_id) INTO candidates FROM convay_private.studio_versions z WHERE z.root_id=r AND z.state='Draft' AND z.archived_at IS NOT NULL AND z.created_by=a
 AND (ver IS NULL OR z.version_no=ver) AND (p_request->>'tenant_id' IS NULL OR z.tenant_id::text=p_request->>'tenant_id')
 AND convay_private.studio_user_has_grant(z.tenant_id,a,'agd_view') AND convay_private.studio_user_has_grant(z.tenant_id,a,'agd_submit')
 AND NOT EXISTS(SELECT 1 FROM convay_private.studio_versions newer WHERE newer.tenant_id=z.tenant_id AND newer.root_id=r AND newer.version_no>z.version_no);
 IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Archived draft unavailable' USING ERRCODE='42501';END IF;
 t:=candidates[1];
 IF NOT convay_private.studio_tenant_enabled(t) THEN RAISE EXCEPTION 'Studio unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=t AND root_id=r AND state='Draft' AND archived_at IS NOT NULL AND created_by=a AND (ver IS NULL OR version_no=ver) ORDER BY version_no DESC LIMIT 1;
 d:=convay_private.studio_read_archived_draft(t,r,v.version_no);
 RETURN jsonb_build_object('ok',true,'tenant_id',t,'actor_id',a,'request_id',p_request->>'request_id','operation','draft_read','root_id',r,'version_no',v.version_no,'revision',d->'revisions'->>r,'status','Draft','server_time',statement_timestamp(),'data',d);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_archived_draft_read_entry(jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION convay_private.studio_dispatch_draft_archive(p_tenant uuid,p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); r text; ver int; req uuid; args jsonb; v convay_private.studio_versions;
 prior convay_private.studio_requests; e public.convay_entity_records;
 op text; exp bigint; hash text; marker timestamptz; actor_name text; reason text; payload_next jsonb; o jsonb; tree jsonb;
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
 IF convay_private.studio_require_maker(p_tenant) IS DISTINCT FROM a OR NOT EXISTS(SELECT 1 FROM convay_private.studio_versions z WHERE z.tenant_id=p_tenant AND z.root_id=r AND z.version_no=ver AND z.state='Draft' AND z.created_by=a) THEN RAISE EXCEPTION 'Authorized draft required' USING ERRCODE='42501';END IF;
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
 IF NOT convay_private.studio_tenant_enabled(p_tenant) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase2_workflow_enabled)
 OR v.state<>'Draft' OR v.created_by IS DISTINCT FROM a OR EXISTS(SELECT 1 FROM convay_private.studio_versions z WHERE z.tenant_id=p_tenant AND z.root_id=r AND z.version_no>ver)
 OR (op='version_archive') IS DISTINCT FROM (v.archived_at IS NULL) THEN RAISE EXCEPTION 'Current inactive-round draft required' USING ERRCODE='23514';END IF;
 IF NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_approve') THEN RAISE EXCEPTION 'Existing archive grant required' USING ERRCODE='42501';END IF;
 tree:=CASE WHEN v.archived_at IS NULL THEN convay_private.studio_lock_tree(p_tenant,r,ver,p_request->'expected_revision') ELSE convay_private.studio_lock_archived_draft_tree(p_tenant,r,ver,p_request->'expected_revision') END;
 IF EXISTS(SELECT 1 FROM public.convay_entity_records link WHERE link.entity_key='bms.meetingAgendaLinks' AND link.payload->>'agenda_id' IN (SELECT x->>'id' FROM jsonb_array_elements(tree) x))
 THEN RAISE EXCEPTION 'Bound draft cannot be archived or restored' USING ERRCODE='23514';END IF;
 SELECT display_name INTO actor_name FROM public.user_profiles WHERE user_id=a AND account_status='active';
 IF actor_name IS NULL THEN RAISE EXCEPTION 'Current actor required' USING ERRCODE='42501'; END IF;
 marker:=CASE WHEN op='version_archive' THEN statement_timestamp() END;
 FOR e IN SELECT x.* FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r ORDER BY (x.payload->>'agenda_level')::int DESC,x.record_id COLLATE "C" LOOP
  IF e.created_by IS DISTINCT FROM a OR e.payload->>'studio_version_no' IS DISTINCT FROM ver::text OR e.payload->>'approval_status' IS DISTINCT FROM 'Draft' OR NULLIF(e.payload->>'meeting_id','') IS NOT NULL
   OR NULLIF(e.payload->>'archived_at','')::timestamptz IS DISTINCT FROM v.archived_at THEN RAISE EXCEPTION 'Draft scope changed' USING ERRCODE='23514';END IF;
  payload_next:=e.payload||jsonb_build_object('archived_at',marker,'archived_by',CASE WHEN marker IS NOT NULL THEN actor_name END,'updated_at',statement_timestamp(),'updated_by',actor_name);
  -- A lifecycle mutation invalidates confirmation by advancing revision.
  -- Keep all content, IDs, recipients and pins exactly as stored.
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

REVOKE ALL ON FUNCTION convay_private.studio_dispatch_draft_archive(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION convay_private.studio_guard_registry_mutation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); row_data public.convay_entity_records; token convay_private.studio_registry_write_authority;
 protected boolean:=false; review_token convay_private.studio_review_write_authority; archive_token convay_private.studio_archive_write_authority; revision_target bigint;
BEGIN
 IF TG_OP<>'INSERT' THEN protected:=convay_private.studio_registry_protected(OLD.entity_key,OLD.record_id,OLD.payload); END IF;
 IF TG_OP<>'DELETE' THEN protected:=protected OR convay_private.studio_registry_protected(NEW.entity_key,NEW.record_id,NEW.payload); END IF;
 -- Only the exact C15 path may introduce a Studio meeting link. All legacy
 -- link constraints, registry RLS and existing meeting guards remain active.
 IF TG_OP='INSERT' AND NEW.entity_key='bms.meetingAgendaLinks' AND
  (protected OR NEW.payload ? 'approved_version_no' OR NEW.payload ? 'approved_content_sha256' OR NEW.payload ? 'snapshot_sha256') THEN
  PERFORM convay_private.studio_validate_meeting_pin(NEW);
  RETURN NEW;
 END IF;
 IF TG_OP='UPDATE' AND (OLD.entity_key='bms.meetingAgendaLinks' OR NEW.entity_key='bms.meetingAgendaLinks') AND
  (protected OR OLD.payload ? 'approved_version_no' OR OLD.payload ? 'approved_content_sha256' OR OLD.payload ? 'snapshot_sha256'
   OR NEW.payload ? 'approved_version_no' OR NEW.payload ? 'approved_content_sha256' OR NEW.payload ? 'snapshot_sha256') THEN
  RAISE EXCEPTION 'Existing immutable Studio link cannot be rebound' USING ERRCODE='42501';
 END IF;
 IF TG_OP='DELETE' AND OLD.entity_key='bms.meetingAgendaLinks' AND protected THEN
  -- Only the existing draft owner with a current edit grant may unlink an
  -- unsubmitted planning record. Published/live/closed pins remain immutable.
  IF a IS NULL OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'mtg_update')
   OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records m WHERE m.entity_key='bms.meetings'
    AND m.tenant_id=OLD.tenant_id AND m.record_id=OLD.payload->>'meeting_id'
    AND m.created_by=a AND m.payload->>'approval_status'='Draft' FOR SHARE)
  THEN RAISE EXCEPTION 'Frozen meeting link cannot be removed' USING ERRCODE='42501'; END IF;
  RETURN OLD;
 END IF;
 IF NOT protected THEN RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END; END IF;

 IF TG_OP='UPDATE' AND OLD.entity_key='bms.agenda' AND a IS NOT NULL THEN
  revision_target:=convay_private.studio_revision_intent_target(OLD,NEW);
  IF revision_target IS NOT NULL THEN
   IF NEW.revision IS DISTINCT FROM revision_target THEN RAISE EXCEPTION 'Revision tracker did not record exact version advance' USING ERRCODE='40001'; END IF;
   DELETE FROM convay_private.studio_revision_write_authority z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid() AND z.record_id=OLD.record_id;
   RETURN NEW;
  END IF;
 END IF;
 -- C12 never changes content or review decisions; consume a one-row intent.
 IF TG_OP='UPDATE' AND OLD.entity_key='bms.agenda' AND a IS NOT NULL THEN
  DELETE FROM convay_private.studio_archive_write_authority m
  WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
   AND m.actor_id=a AND m.tenant_id=OLD.tenant_id AND m.record_id=OLD.record_id
   AND m.root_id=OLD.payload->>'studio_root_id' AND m.version_no::text=OLD.payload->>'studio_version_no'
   AND m.old_revision=OLD.revision AND m.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex')
  RETURNING * INTO archive_token;
  IF FOUND THEN
   IF (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by) IS DISTINCT FROM (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by)
    OR (NEW.payload-ARRAY['archived_at','archived_by','updated_at','updated_by']) IS DISTINCT FROM
       (OLD.payload-ARRAY['archived_at','archived_by','updated_at','updated_by'])
    OR OLD.payload->>'approval_status' NOT IN ('Draft','Approved','Rejected','Revision Requested')
    OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_approve')
    OR NOT (CASE WHEN OLD.payload->>'approval_status'='Draft' THEN OLD.created_by=a AND convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_view') AND convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_submit')
     AND EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=OLD.tenant_id AND v.root_id=archive_token.root_id AND v.version_no=archive_token.version_no AND v.state='Draft' AND v.created_by=a)
    ELSE convay_private.studio_frozen_capacity(OLD.tenant_id,archive_token.root_id,archive_token.version_no,a) IS NOT NULL END)
   THEN RAISE EXCEPTION 'Invalid exact archive authority' USING ERRCODE='42501'; END IF;
   RETURN NEW;
  END IF;
 END IF;
 -- Review authority is separate from the Phase 1 maker-only write intent.
 IF TG_OP='UPDATE' AND OLD.entity_key='bms.agenda' AND a IS NOT NULL THEN
  DELETE FROM convay_private.studio_review_write_authority m WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
   AND m.actor_id=a AND m.tenant_id=OLD.tenant_id AND m.record_id=OLD.record_id
   AND m.root_id=OLD.payload->>'studio_root_id' AND m.version_no::text=OLD.payload->>'studio_version_no'
   AND m.old_revision=OLD.revision AND m.state_from=OLD.payload->>'approval_status' AND m.state_to=NEW.payload->>'approval_status'
   AND m.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex') RETURNING * INTO review_token;
  IF FOUND THEN
   IF (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by) IS DISTINCT FROM (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by)
    OR (NEW.payload-ARRAY['approval_status','approval_history','meeting_readiness','updated_at','updated_by']) IS DISTINCT FROM
       (OLD.payload-ARRAY['approval_status','approval_history','meeting_readiness','updated_at','updated_by'])
    OR NOT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=review_token.tenant_id AND v.root_id=review_token.root_id AND v.version_no=review_token.version_no AND v.state=review_token.state_from AND v.archived_at IS NULL)
    OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_view') THEN RAISE EXCEPTION 'Invalid exact review write authority' USING ERRCODE='42501'; END IF;
   IF review_token.state_from='Draft' THEN
    IF review_token.state_to<>'Pending Approval' OR OLD.created_by IS DISTINCT FROM a OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_submit') THEN RAISE EXCEPTION 'Invalid submission authority' USING ERRCODE='42501'; END IF;
   ELSE
    IF review_token.state_from NOT IN ('Pending Approval','Partially Approved') OR review_token.state_to NOT IN ('Partially Approved','Approved','Rejected','Revision Requested')
     OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_approve')
     OR NOT EXISTS(SELECT 1 FROM convay_private.studio_recipients r WHERE r.tenant_id=review_token.tenant_id AND r.root_id=review_token.root_id AND r.version_no=review_token.version_no AND r.user_id=a AND r.kind='to')
     OR convay_private.studio_frozen_capacity(review_token.tenant_id,review_token.root_id,review_token.version_no,a) IS NULL
     OR (review_token.state_to='Revision Requested' AND NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_review')) THEN RAISE EXCEPTION 'Invalid checker authority' USING ERRCODE='42501'; END IF;
   END IF;
   RETURN NEW;
  END IF;
 END IF;
 row_data:=CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
 -- Generic document and meeting links may never be introduced for Phase 1 drafts.
 IF a IS NULL OR row_data.entity_key<>'bms.agenda' OR row_data.tenant_id IS NULL OR row_data.created_by IS DISTINCT FROM a
 OR row_data.payload->>'id' IS DISTINCT FROM row_data.record_id
 OR row_data.payload->>'approval_status' IS DISTINCT FROM 'Draft'
 OR NULLIF(row_data.payload->>'archived_at','') IS NOT NULL THEN
  RAISE EXCEPTION 'Studio registry change requires the authorized transaction' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by,NEW.payload->>'studio_root_id',NEW.payload->>'studio_version_no') IS DISTINCT FROM
 (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by,OLD.payload->>'studio_root_id',OLD.payload->>'studio_version_no') THEN
  RAISE EXCEPTION 'Studio row identity is immutable' USING ERRCODE='42501';
 END IF;
 DELETE FROM convay_private.studio_registry_write_authority m
 WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
 AND m.actor_id=a AND m.tenant_id=row_data.tenant_id AND m.record_id=row_data.record_id
 AND m.root_id=row_data.payload->>'studio_root_id' AND m.version_no::text=row_data.payload->>'studio_version_no'
 AND m.action=TG_OP AND m.payload_sha256=encode(sha256(convert_to(row_data.payload::text,'UTF8')),'hex')
 RETURNING * INTO token;
 IF NOT FOUND OR NOT convay_private.studio_user_has_grant(token.tenant_id,a,'agd_view') OR NOT convay_private.studio_user_has_grant(token.tenant_id,a,'agd_submit') THEN
  RAISE EXCEPTION 'Studio registry change requires the authorized transaction' USING ERRCODE='42501';
 END IF;
 IF TG_OP='DELETE' AND token.record_id=token.root_id THEN RAISE EXCEPTION 'Phase 1 root deletion unavailable' USING ERRCODE='42501'; END IF;
 RETURN row_data;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_guard_registry_mutation() FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.studio_authenticated_entry(p_operation text,p_request jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; out jsonb; cap jsonb; enabled boolean; review_on boolean; a uuid:=auth.uid(); candidates uuid[];
 op text:=CASE WHEN p_operation='result' THEN p_request->'args'->>'expected_operation' ELSE p_operation END;
 frozen_route boolean:=false; has_draft boolean:=false; hint uuid; req uuid;
BEGIN
 IF a IS NULL OR jsonb_typeof(p_request) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Authenticated envelope required' USING ERRCODE='42501';END IF;
 IF p_operation='capabilities' THEN
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
   OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string'
   OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
   OR p_request->>'root_id' IS NOT NULL OR p_request->>'version_no' IS NOT NULL OR p_request->>'expected_revision' IS NOT NULL OR p_request->'args' IS DISTINCT FROM '{}'::jsonb
  THEN RAISE EXCEPTION 'Invalid capability envelope' USING ERRCODE='22023';END IF;
  IF p_request->>'tenant_id' IS NOT NULL THEN
   IF jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'Invalid company context' USING ERRCODE='22023'; END IF;
   hint:=(p_request->>'tenant_id')::uuid;
  END IF;
  SELECT array_agg(DISTINCT m.tenant_id) INTO candidates FROM convay_private.tenant_memberships m
  WHERE m.user_id=a AND (hint IS NULL OR m.tenant_id=hint) AND convay_private.studio_user_has_grant(m.tenant_id,a,'agd_view');
  IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Exact authorized company required' USING ERRCODE='42501';END IF;
  t:=candidates[1];req:=(p_request->>'request_id')::uuid;
  cap:=convay_private.studio_capability_registry();enabled:=convay_private.studio_tenant_enabled(t);
  SELECT c.phase2_workflow_enabled INTO review_on FROM convay_private.studio_runtime_contract c WHERE c.singleton;
  IF NOT enabled THEN cap:=cap||jsonb_build_object('enabled',false,'operations','[]'::jsonb,'template_hash_confirmation',false,'reason','Agenda Studio is not activated for this company'); END IF;
  IF enabled AND review_on THEN
   cap:=cap||jsonb_build_object('operations',(cap->'operations')||'["review_decision","comment_post","comment_reply","comments_read","version_create","version_reopen","version_archive","version_restore","version_read_exact","version_list","version_compare","notifications_resolve"]'::jsonb);
  END IF;
  IF enabled AND convay_private.studio_c05_browser_enabled(t) THEN
   cap:=cap||jsonb_build_object('private_upload_staging',true,'trusted_storage_origins',jsonb_build_array(convay_private.studio_transfer_origin()),
    'operations',(cap->'operations')||'["attachment_reserve","attachment_complete","attachment_link","attachment_unlink","attachment_read","attachment_list_library"]'::jsonb);
  END IF;
  -- The final release capability helper is installed after all dependent
  -- contracts. Partial installations stay fail-closed.
  cap:=cap||jsonb_build_object('phase2_workflow_enabled',false,'phase3_lifecycle_enabled',false,'phase3_meeting_schedule_enabled',false,'atomic_self_approval',false);
  IF to_regprocedure('convay_private.studio_release_capabilities(uuid,uuid,jsonb)') IS NOT NULL THEN
   cap:=convay_private.studio_release_capabilities(t,a,cap);
  END IF;
  RETURN jsonb_build_object('ok',true,'tenant_id',t,'actor_id',a,'request_id',req,'operation','capabilities','root_id',NULL,'version_no',NULL,'revision',NULL,'status',NULL,'server_time',statement_timestamp(),'data',cap);
 END IF;
 IF op IN ('version_archive','version_restore') AND EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.root_id=p_request->>'root_id' AND v.version_no::text=p_request->>'version_no' AND v.state='Draft' AND v.created_by=a) THEN
  t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
  RETURN convay_private.studio_dispatch_draft_archive(t,p_operation,p_request);
 END IF;
 IF p_operation='draft_read' AND EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.root_id=p_request->>'root_id' AND v.state='Draft' AND v.archived_at IS NOT NULL AND v.created_by=a AND (p_request->>'version_no' IS NULL OR v.version_no::text=p_request->>'version_no')) THEN
  RETURN convay_private.studio_archived_draft_read_entry(p_request);
 END IF;
 IF op='meeting_bind_approved' THEN RETURN convay_private.studio_bind_approved_meeting(p_operation,p_request);END IF;
 IF op='meeting_bind_approved_set' THEN RETURN convay_private.studio_bind_approved_meeting_set(p_operation,p_request);END IF;
 IF op='temp_agenda_promote' THEN RETURN convay_private.studio_promote_temporary(p_operation,p_request);END IF;
 frozen_route:=op IN ('review_decision','comment_post','comment_reply','comments_read','version_create','version_reopen','version_archive','version_restore','version_read_exact','version_list','version_compare','notifications_resolve','send_submit');
 IF p_operation='draft_read' THEN
  -- An exact/current working draft is maker-only; a frozen read is participant-only.
  BEGIN
   t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
   SELECT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=t AND v.root_id=p_request->>'root_id' AND v.created_by=a AND v.state='Draft' AND v.archived_at IS NULL AND (p_request->>'version_no' IS NULL OR v.version_no::text=p_request->>'version_no')) INTO has_draft;
  EXCEPTION WHEN insufficient_privilege THEN t:=NULL;has_draft:=false;
  END;
  frozen_route:=NOT has_draft;
 END IF;
 IF frozen_route THEN
  IF op='send_submit' AND p_operation<>'result' THEN RAISE EXCEPTION 'Certified artifact gateway not activated' USING ERRCODE='23503';END IF;
  t:=convay_private.studio_resolve_review_context(p_operation,p_request);
  SELECT c.phase2_workflow_enabled INTO review_on FROM convay_private.studio_runtime_contract c WHERE c.singleton;
  IF p_operation<>'result' AND (NOT convay_private.studio_tenant_enabled(t) OR NOT review_on) THEN RAISE EXCEPTION 'Review workflow is not activated' USING ERRCODE='23503';END IF;
  RETURN convay_private.studio_review_entry(p_operation,p_request);
 END IF;
 -- Exact frozen reads use participant authorization, never maker draft scope.
 IF p_operation='attachment_read' AND EXISTS(SELECT 1 FROM convay_private.studio_snapshots s WHERE s.root_id=p_request->>'root_id' AND s.version_no::text=p_request->>'version_no') THEN
  RETURN convay_private.studio_frozen_attachment_read(p_request);
 END IF;
 t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
 cap:=convay_private.studio_capability_registry();enabled:=convay_private.studio_tenant_enabled(t);
 IF p_operation='result' THEN
  IF op='attachment_reserve' AND convay_private.studio_c05_browser_enabled(t) THEN
   RETURN convay_private.studio_c05_browser_entry(t,p_operation,p_request);
  END IF;
  RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
 END IF;
 IF op IN ('attachment_reserve','attachment_complete','attachment_link','attachment_unlink','attachment_read','attachment_list_library') THEN
  IF NOT convay_private.studio_c05_browser_enabled(t) THEN RAISE EXCEPTION 'C05 browser transport is not activated' USING ERRCODE='23503';END IF;
  RETURN convay_private.studio_c05_browser_entry(t,p_operation,p_request);
 END IF;
 IF NOT enabled OR NOT (cap->'operations' ? p_operation) THEN RAISE EXCEPTION 'Studio operation is not activated' USING ERRCODE='23503';END IF;
 RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) TO authenticated;



