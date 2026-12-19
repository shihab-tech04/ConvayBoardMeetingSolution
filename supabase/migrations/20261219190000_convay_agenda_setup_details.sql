-- Save setup fields and recipient changes in one authoritative transaction.
-- Older title/recipient-only callers remain supported.
CREATE FUNCTION convay_private.studio_setup_details(
 p_tenant uuid,p_root text,p_version int,p_expected jsonb,p_title text,
 p_to jsonb,p_cc jsonb,p_fields jsonb,p_reference text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=convay_private.studio_require_maker(p_tenant);
 root jsonb; patch jsonb; meta jsonb; recipients jsonb; child jsonb;
 body_id text; body_name text; conf text; u text; k text; ref text;
BEGIN
 PERFORM convay_private.studio_lock_tree(p_tenant,p_root,p_version,p_expected);
 IF jsonb_typeof(p_fields) IS DISTINCT FROM 'object' OR EXISTS(
  SELECT 1 FROM jsonb_object_keys(p_fields) f WHERE f NOT IN
   ('governance_body_id','meeting_type','agenda_category','submitting_division','owner_user_id',
    'presenter_user_id','purpose','priority','confidentiality','voting_required','estimated_duration',
    'preferred_meeting_date','proposed_decision','financial_impact','background_summary')
 ) THEN RAISE EXCEPTION 'Invalid setup fields' USING ERRCODE='22023'; END IF;
 patch:=convay_private.studio_validate_field_patch(p_fields||jsonb_build_object('agenda_title',p_title),1,'Internal');
 SELECT payload INTO STRICT root FROM public.convay_entity_records
  WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=p_root;
 root:=root||patch; body_id:=NULLIF(root->>'governance_body_id',''); conf:=root->>'confidentiality';
 IF body_id IS NOT NULL THEN
  SELECT e.payload->>'body_name' INTO body_name FROM public.convay_entity_records e
   WHERE e.entity_key='bms.govbodies' AND e.tenant_id=p_tenant AND e.record_id=body_id AND e.payload->>'status'='Active';
  IF NOT FOUND OR NULLIF(body_name,'') IS NULL OR NOT convay_private.studio_recipient_eligible(p_tenant,actor,actor,body_id,conf,'cc') THEN
   RAISE EXCEPTION 'Body access not certified' USING ERRCODE='42501'; END IF;
 ELSE body_name:=''; END IF;
 root:=root||jsonb_build_object('committee',body_name);
 FOREACH k IN ARRAY ARRAY['owner_user_id','presenter_user_id'] LOOP
  u:=NULLIF(root->>k,'');
  IF u IS NOT NULL AND NOT convay_private.studio_recipient_eligible(p_tenant,actor,u::uuid,body_id,conf,'cc') THEN
   RAISE EXCEPTION 'Owner or presenter not eligible' USING ERRCODE='42501'; END IF;
 END LOOP;
 IF NULLIF(root->>'owner_user_id','') IS NOT NULL AND root->>'owner_user_id'=root->>'presenter_user_id' THEN
  RAISE EXCEPTION 'Owner and presenter must be distinct' USING ERRCODE='22023'; END IF;
 recipients:=convay_private.studio_validate_recipient_ids(p_tenant,body_id,conf,p_to,p_cc);
 FOR child IN SELECT e.payload FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda'
  AND e.tenant_id=p_tenant AND e.payload->>'studio_root_id'=p_root AND e.record_id<>p_root LOOP
  IF convay_private.studio_confidentiality_rank(child->>'confidentiality') IS NULL OR
   convay_private.studio_confidentiality_rank(child->>'confidentiality')<convay_private.studio_confidentiality_rank(conf) THEN
   RAISE EXCEPTION 'Item confidentiality below root' USING ERRCODE='22023'; END IF;
  u:=NULLIF(child->>'presenter_user_id','');
  IF u IS NOT NULL AND NOT convay_private.studio_recipient_eligible(p_tenant,actor,u::uuid,body_id,child->>'confidentiality','cc') THEN
   RAISE EXCEPTION 'Item presenter not eligible' USING ERRCODE='42501'; END IF;
 END LOOP;
 ref:=COALESCE(NULLIF(btrim(p_reference),''),p_root);
 IF length(ref)>180 OR ref ~ '[<>[:cntrl:]]' THEN RAISE EXCEPTION 'Invalid agenda reference' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||':agenda-reference',0));
 IF EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=p_tenant
  AND e.record_id<>p_root AND NULLIF(e.payload->>'parent_agenda_id','') IS NULL
  AND lower(e.payload->>'agenda_reference')=lower(ref)) THEN
  RAISE EXCEPTION 'Agenda reference already exists' USING ERRCODE='23505'; END IF;
 meta:=convay_private.studio_clear_template(root->'agenda_studio'||jsonb_build_object(
  'recipients_to',recipients->'recipients_to','recipients_cc',recipients->'recipients_cc'));
 root:=root||jsonb_build_object('agenda_reference',ref,'agenda_studio',meta);
 PERFORM convay_private.studio_update_root_revision(p_tenant,p_root,p_version,root);
 RETURN convay_private.studio_read_draft(p_tenant,p_root,p_version);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_setup_details(uuid,text,int,jsonb,text,jsonb,jsonb,jsonb,text)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.studio_dispatch_phase1_internal(p_tenant uuid,p_operation text,p_request jsonb,p_trusted_transfer boolean,p_storage_version text,p_stored_bytes bytea,p_office_proof jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid; req uuid; root text; ver int; exp jsonb; a jsonb; d jsonb; prior jsonb; v convay_private.studio_versions; op text:=p_operation; keys text[]; err text; code text; msg text; mutation boolean; original_op text;
BEGIN
 actor:=convay_private.studio_require_maker(p_tenant);
 IF jsonb_typeof(p_request) IS DISTINCT FROM 'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','args','tenant_id'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid request envelope' USING ERRCODE='22023'; END IF;
 -- A tenant hint never grants authority; match only the already validated server scope.
 IF p_request ? 'tenant_id' AND p_request->'tenant_id' <> 'null'::jsonb
 AND (jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' IS DISTINCT FROM p_tenant::text)
 THEN RAISE EXCEPTION 'Tenant context mismatch' USING ERRCODE='42501'; END IF;
 req:=(p_request->>'request_id')::uuid;a:=p_request->'args';root:=p_request->>'root_id';exp:=NULLIF(p_request->'expected_revision','null'::jsonb);
 IF root IS NOT NULL AND (jsonb_typeof(p_request->'root_id')<>'string' OR length(root) NOT BETWEEN 1 AND 180 OR root<>btrim(root)) THEN RAISE EXCEPTION 'Invalid root identity' USING ERRCODE='22023'; END IF;
 IF p_request->>'version_no' IS NOT NULL THEN
  IF jsonb_typeof(p_request->'version_no')<>'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$' THEN RAISE EXCEPTION 'Invalid version identity' USING ERRCODE='22023'; END IF;
  ver:=(p_request->>'version_no')::int;
 END IF;
 IF op IS NULL THEN RAISE EXCEPTION 'Operation required' USING ERRCODE='22023'; END IF;
 mutation:=op IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm');
 keys:=CASE op
 WHEN 'capabilities' THEN ARRAY[]::text[]
 WHEN 'result' THEN ARRAY['lookup_request_id','expected_operation','expected_version_no']
 WHEN 'setup_create' THEN ARRAY['title','to_user_ids','cc_user_ids','fields','reference']
 WHEN 'setup_update' THEN ARRAY['title','to_user_ids','cc_user_ids','fields','reference']
 WHEN 'draft_read' THEN ARRAY[]::text[]
 WHEN 'draft_list' THEN ARRAY['query','limit','offset']
 WHEN 'draft_save_batch' THEN ARRAY['items','cover']
 WHEN 'item_mutate' THEN ARRAY['action','source_id','target_parent_id','target_order','title','revisions']
 WHEN 'recipients_search' THEN ARRAY['query','body_id','confidentiality','kind','cursor']
 WHEN 'attachment_list_library' THEN ARRAY['query','cursor']
 WHEN 'attachment_reserve' THEN ARRAY['item_id','file_name','mime_type','bytes','sha256']
 WHEN 'attachment_complete' THEN ARRAY['item_id','upload_id','file_name','mime_type','bytes','sha256','storage_path']
 WHEN 'attachment_link' THEN ARRAY['item_id','origin','upload_id','document_id','document_version_id','link_id','linked_at','linked_by','is_primary','display_order','invalidate_template_confirmed']
 WHEN 'attachment_unlink' THEN ARRAY['item_id','link_id','origin','upload_id','document_id','document_version_id','invalidate_template_confirmed']
 WHEN 'attachment_read' THEN ARRAY['item_id','link_id','upload_id']
 WHEN 'template_confirm' THEN ARRAY['template_key','template_revision','content_sha256']
 ELSE NULL END;
 IF keys IS NULL THEN RAISE EXCEPTION 'Operation outside Phase 1' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_object_keys(a) k WHERE NOT(k=ANY(keys))) THEN RAISE EXCEPTION 'Unknown operation argument' USING ERRCODE='22023'; END IF;
 -- C05: accept the existing React metadata hints without making them
 -- authority. Keep p_request untouched for exact immutable receipt hashing.
 IF op IN ('attachment_link','attachment_unlink') THEN
  IF a ? 'invalidate_template_confirmed' AND a->'invalidate_template_confirmed' IS DISTINCT FROM 'true'::jsonb THEN
   RAISE EXCEPTION 'Template confirmation must be invalidated' USING ERRCODE='22023';END IF;
  IF op='attachment_link' THEN
   IF (a ? 'link_id' AND (jsonb_typeof(a->'link_id') IS DISTINCT FROM 'string' OR length(a->>'link_id') NOT BETWEEN 1 AND 180))
    OR (a ? 'linked_at' AND jsonb_typeof(a->'linked_at') IS DISTINCT FROM 'string')
    OR (a ? 'linked_by' AND jsonb_typeof(a->'linked_by') IS DISTINCT FROM 'string')
    OR (a ? 'is_primary' AND jsonb_typeof(a->'is_primary') IS DISTINCT FROM 'boolean')
    OR (a ? 'display_order' AND (jsonb_typeof(a->'display_order') IS DISTINCT FROM 'number' OR a->>'display_order' !~ '^[1-9][0-9]{0,8}$'))
   THEN RAISE EXCEPTION 'Invalid display-only link metadata' USING ERRCODE='22023';END IF;
   IF NOT (a ? 'origin') AND a ? 'upload_id' THEN a:=a||jsonb_build_object('origin','staged');END IF;
  END IF;
 END IF;
 -- Evidence is an internal argument, never accepted inside the wire envelope.
 IF p_trusted_transfer IS NOT TRUE AND (p_storage_version IS NOT NULL OR p_stored_bytes IS NOT NULL OR p_office_proof IS NOT NULL) THEN
  RAISE EXCEPTION 'Unexpected private transfer evidence' USING ERRCODE='42501';
 END IF;
 IF (p_storage_version IS NOT NULL OR p_stored_bytes IS NOT NULL OR p_office_proof IS NOT NULL) AND NOT (op='attachment_complete' OR (op='attachment_link' AND a->>'origin'='library')) THEN
  RAISE EXCEPTION 'Unexpected private transfer evidence' USING ERRCODE='22023';
 END IF;
 IF op='result' THEN
  original_op:=a->>'expected_operation';
  IF original_op IS NULL OR original_op NOT IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm')
  OR a->>'lookup_request_id' IS DISTINCT FROM req::text OR exp IS NOT NULL
  OR ((root IS NULL OR ver IS NULL) AND NOT(original_op='setup_create' AND root IS NULL AND ver IS NULL)) THEN RAISE EXCEPTION 'Exact original request scope required' USING ERRCODE='22023'; END IF;
  IF a ? 'expected_version_no' AND (jsonb_typeof(a->'expected_version_no') IS DISTINCT FROM 'number' OR a->>'expected_version_no' IS DISTINCT FROM ver::text) THEN RAISE EXCEPTION 'Lookup version mismatch' USING ERRCODE='22023'; END IF;
  d:=convay_private.studio_lookup_receipt(p_tenant,original_op,req,root,ver);
  IF d->>'code'='UNKNOWN_COMMIT' THEN RETURN d||jsonb_build_object('operation',original_op,'root_id',root,'version_no',ver,'tenant_id',p_tenant,'actor_id',actor,'outcome','unknown','status','unknown'); END IF;
  -- Preserve stored receipt and business state; expose explicit terminal lookup status only on the read adapter.
  IF d->'ok'='true'::jsonb AND d->'committed'='true'::jsonb AND d->>'outcome'='committed' AND d->>'status'='Draft' THEN
   RETURN d||jsonb_build_object('status','committed','draft_status',d->'status');
  END IF;
  -- A definitive rejection must be identical to the original stored failure.
  -- Never turn malformed or unresolved evidence into a terminal outcome.
  RETURN d;
 END IF;
 IF op IN ('capabilities','setup_create') THEN
  IF root IS NOT NULL OR ver IS NOT NULL OR exp IS NOT NULL THEN RAISE EXCEPTION 'Unexpected create or capability scope' USING ERRCODE='22023'; END IF;
 ELSIF op IN ('recipients_search','attachment_list_library','draft_list') AND root IS NULL AND ver IS NULL THEN
  IF exp IS NOT NULL THEN RAISE EXCEPTION 'Unexpected read revision' USING ERRCODE='22023'; END IF;
 ELSE
  -- The current React client uses a null version for a fresh working-draft read.
  -- Resolve only the unique active draft owned by this authorized actor. No
  -- historical/latest fallback and no relaxation of mutation/receipt scope.
  IF op IN ('draft_read','attachment_list_library') AND root IS NOT NULL AND ver IS NULL THEN
   SELECT min(version_no) INTO ver FROM convay_private.studio_versions
    WHERE tenant_id=p_tenant AND root_id=root AND created_by=actor AND state='Draft' AND archived_at IS NULL
    HAVING count(*)=1;
   IF ver IS NULL THEN RAISE EXCEPTION 'Draft not available' USING ERRCODE='42501'; END IF;
  END IF;
  IF root IS NULL OR ver IS NULL THEN RAISE EXCEPTION 'Exact draft scope required' USING ERRCODE='22023'; END IF;
  v:=convay_private.studio_lock_draft(p_tenant,root,ver,NULL);
 END IF;
 IF NOT mutation THEN
  IF exp IS NOT NULL THEN RAISE EXCEPTION 'Unexpected read revision' USING ERRCODE='22023'; END IF;
  CASE op
   WHEN 'capabilities' THEN d:=jsonb_build_object('enabled',false,'operations','[]'::jsonb,'reason','Candidate not activated');
   WHEN 'draft_read' THEN d:=convay_private.studio_read_draft(p_tenant,root,ver);
   WHEN 'draft_list' THEN d:=convay_private.studio_list_active_drafts(p_tenant,a);
   WHEN 'recipients_search' THEN d:=convay_private.studio_search_recipients(p_tenant,a->>'body_id',a->>'confidentiality',a->>'kind',a->>'query',NULLIF(a->>'cursor','')::uuid);
   WHEN 'attachment_list_library' THEN d:=convay_private.studio_project_library_catalog(p_tenant,a->>'query',a->>'cursor');
   WHEN 'attachment_read' THEN
    IF p_trusted_transfer IS NOT TRUE THEN RAISE EXCEPTION 'Certified private transfer not enabled' USING ERRCODE='23503'; END IF;
    IF a ? 'upload_id' AND NOT (a ? 'item_id' OR a ? 'link_id') THEN
     SELECT jsonb_build_object('item_id',x.item_id,'link_id',x.link_id) INTO d FROM convay_private.studio_attachment_link x
     WHERE x.tenant_id=p_tenant AND x.root_id=root AND x.version_no=ver AND x.origin='staged' AND x.upload_id=(a->>'upload_id')::uuid
     ORDER BY x.link_id LIMIT 1;
     IF d IS NULL THEN RAISE EXCEPTION 'Exact staged attachment unavailable' USING ERRCODE='42501';END IF;
     a:=d;
    ELSIF a ? 'upload_id' OR NOT (a ? 'item_id' AND a ? 'link_id') THEN RAISE EXCEPTION 'Exact attachment pin required' USING ERRCODE='22023';END IF;
    d:=convay_private.studio_attachment_object(p_tenant,root,ver,a->>'item_id',(a->>'link_id')::uuid)||jsonb_build_object('item_id',a->>'item_id','link_id',a->>'link_id');
   ELSE RAISE EXCEPTION 'Certified private transfer not enabled' USING ERRCODE='23503';
  END CASE;
  RETURN jsonb_build_object('ok',true,'tenant_id',p_tenant,'actor_id',actor,'request_id',req,'operation',op,'root_id',root,'version_no',ver,'revision',v.revision::text,'status',v.state,'server_time',statement_timestamp(),'data',d);
 END IF;
 IF op<>'setup_create' THEN PERFORM convay_private.studio_parse_revision(exp); END IF;
 prior:=convay_private.studio_request_replay(p_tenant,op,req,p_request,root,ver);
 IF prior IS NOT NULL THEN RETURN prior; END IF;
 BEGIN
  IF op<>'setup_create' THEN v:=convay_private.studio_lock_draft(p_tenant,root,ver,exp); END IF;
  CASE op
   WHEN 'setup_create' THEN
    IF jsonb_typeof(a->'title') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Title required' USING ERRCODE='22023'; END IF;
    d:=convay_private.studio_create_draft(p_tenant,a->>'title',a->'to_user_ids',a->'cc_user_ids');root:=d->'root'->>'id';ver:=1;
    IF a ? 'fields' THEN
     IF a ? 'reference' AND jsonb_typeof(a->'reference') NOT IN ('string','null') THEN RAISE EXCEPTION 'Invalid reference' USING ERRCODE='22023'; END IF;
     d:=convay_private.studio_setup_details(p_tenant,root,ver,d->'revisions'->root,a->>'title',
      a->'to_user_ids',a->'cc_user_ids',a->'fields',a->>'reference');
    ELSIF a ? 'reference' THEN RAISE EXCEPTION 'Setup fields required' USING ERRCODE='22023'; END IF;
   WHEN 'setup_update' THEN
    IF jsonb_typeof(a->'title') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Title required' USING ERRCODE='22023'; END IF;
    IF a ? 'fields' THEN
     IF a ? 'reference' AND jsonb_typeof(a->'reference') NOT IN ('string','null') THEN RAISE EXCEPTION 'Invalid reference' USING ERRCODE='22023'; END IF;
     d:=convay_private.studio_setup_details(p_tenant,root,ver,exp,a->>'title',
      a->'to_user_ids',a->'cc_user_ids',a->'fields',a->>'reference');
    ELSE
     IF a ? 'reference' THEN RAISE EXCEPTION 'Setup fields required' USING ERRCODE='22023'; END IF;
     d:=convay_private.studio_setup_update(p_tenant,root,ver,exp,a->>'title',a->'to_user_ids',a->'cc_user_ids');
    END IF;
   WHEN 'draft_save_batch' THEN d:=convay_private.studio_save_batch(p_tenant,root,ver,exp,a->'items',a->'cover');
   WHEN 'item_mutate' THEN d:=convay_private.studio_apply_hierarchy(p_tenant,root,ver,exp,a);
   WHEN 'attachment_unlink' THEN
    IF NOT EXISTS(SELECT 1 FROM convay_private.studio_attachment_link l WHERE l.tenant_id=p_tenant AND l.root_id=root AND l.version_no=ver
     AND l.item_id=a->>'item_id' AND l.link_id=(a->>'link_id')::uuid
     AND (NOT a ? 'origin' OR a->>'origin'=l.origin) AND (NOT a ? 'upload_id' OR a->>'upload_id'=l.upload_id::text)
     AND (NOT a ? 'document_id' OR a->>'document_id'=l.document_id)
     AND (NOT a ? 'document_version_id' OR a->>'document_version_id'=l.document_version_id))
    THEN RAISE EXCEPTION 'Exact attachment unlink scope mismatch' USING ERRCODE='42501';END IF;
    d:=convay_private.studio_unlink_attachment(p_tenant,root,ver,exp,a->>'item_id',(a->>'link_id')::uuid);
   WHEN 'attachment_reserve' THEN
    IF p_trusted_transfer IS NOT TRUE THEN RAISE EXCEPTION 'Certified private transfer not enabled' USING ERRCODE='23503'; END IF;
    IF jsonb_typeof(a->'bytes') IS DISTINCT FROM 'number' OR a->>'bytes' !~ '^[1-9][0-9]{0,7}$' THEN RAISE EXCEPTION 'Invalid attachment size' USING ERRCODE='22023'; END IF;
    -- Store only the reservation identity, not the provider path or bearer token.
    d:=convay_private.studio_reserve_attachment(p_tenant,root,ver,exp,a->>'item_id',a->>'file_name',a->>'mime_type',(a->>'bytes')::bigint,a->>'sha256')-'storage_path';
   WHEN 'attachment_complete' THEN
    IF p_trusted_transfer IS NOT TRUE OR p_storage_version IS NULL OR p_stored_bytes IS NULL THEN RAISE EXCEPTION 'Certified private transfer not enabled' USING ERRCODE='23503'; END IF;
    -- Optional wire metadata is a correlation check, never evidence of provider content.
    IF (a ? 'file_name' OR a ? 'mime_type' OR a ? 'bytes' OR a ? 'sha256' OR a ? 'storage_path') AND NOT EXISTS(
     SELECT 1 FROM convay_private.studio_uploads u WHERE u.tenant_id=p_tenant AND u.root_id=root AND u.version_no=ver AND u.upload_id=(a->>'upload_id')::uuid AND u.reserved_item_id=a->>'item_id' AND u.creator_id=actor
     AND (NOT a ? 'file_name' OR a->>'file_name'=u.file_name)
     AND (NOT a ? 'mime_type' OR a->>'mime_type'=u.mime_type)
     AND (NOT a ? 'bytes' OR (jsonb_typeof(a->'bytes')='number' AND a->>'bytes'=u.bytes::text))
     AND (NOT a ? 'sha256' OR a->>'sha256'=u.sha256)
     AND (NOT a ? 'storage_path' OR a->>'storage_path' IN ('',u.storage_path))
     ) THEN RAISE EXCEPTION 'Reservation metadata mismatch' USING ERRCODE='23514'; END IF;
    d:=convay_private.studio_complete_stored_attachment(p_tenant,root,ver,exp,a->>'item_id',(a->>'upload_id')::uuid,p_storage_version,p_stored_bytes,p_office_proof);
   WHEN 'attachment_link' THEN
    IF a->>'origin'='staged' AND NOT (a ? 'document_id' OR a ? 'document_version_id') THEN
     d:=convay_private.studio_link_staged_attachment(p_tenant,root,ver,exp,a->>'item_id',(a->>'upload_id')::uuid);
    ELSIF a->>'origin'='library' AND NOT a ? 'upload_id' AND p_trusted_transfer IS TRUE AND p_storage_version IS NOT NULL AND p_stored_bytes IS NOT NULL THEN
     d:=convay_private.studio_link_library_stored(p_tenant,root,ver,exp,a->>'item_id',a->>'document_id',a->>'document_version_id',p_storage_version,p_stored_bytes,p_office_proof);
    ELSE RAISE EXCEPTION 'Certified Library byte transport required' USING ERRCODE='23503'; END IF;
   WHEN 'template_confirm' THEN
    IF jsonb_typeof(a->'template_revision') IS DISTINCT FROM 'number' OR a->>'template_revision' IS DISTINCT FROM '1' THEN RAISE EXCEPTION 'Invalid template revision' USING ERRCODE='22023'; END IF;
    d:=convay_private.studio_confirm_template(p_tenant,root,ver,exp,a->>'template_key',1,a->>'content_sha256');
   ELSE RAISE EXCEPTION 'Certified private transfer not enabled' USING ERRCODE='23503';
  END CASE;
  v:=convay_private.studio_lock_draft(p_tenant,root,ver,NULL);
  RETURN convay_private.studio_store_receipt(p_tenant,op,req,p_request,root,ver,v.revision,d);
 EXCEPTION WHEN SQLSTATE '22023' OR SQLSTATE '22P02' OR SQLSTATE '40001' OR SQLSTATE '23503' OR SQLSTATE '23514' OR SQLSTATE '23505' OR SQLSTATE '42501' THEN
  GET STACKED DIAGNOSTICS err=RETURNED_SQLSTATE;
  IF op='setup_create' THEN root:=NULL;ver:=NULL;v:=NULL; END IF;
  code:=CASE err WHEN '40001' THEN 'CONFLICT' WHEN '23503' THEN 'DEPENDENCY_UNAVAILABLE' WHEN '42501' THEN 'FORBIDDEN' WHEN '23514' THEN 'INVALID_STATE' WHEN '23505' THEN 'CONFLICT' ELSE 'VALIDATION' END;
  msg:=CASE code WHEN 'CONFLICT' THEN 'Draft revision conflict' WHEN 'DEPENDENCY_UNAVAILABLE' THEN 'Required dependency unavailable' WHEN 'FORBIDDEN' THEN 'Operation not permitted' WHEN 'INVALID_STATE' THEN 'Operation is not valid for the current draft state' ELSE 'Invalid operation input' END;
  d:=jsonb_build_object('ok',false,'committed',false,'request_id',req,'operation',op,'root_id',root,'version_no',ver,'revision',v.revision::text,'tenant_id',p_tenant,'actor_id',actor,'code',code,'message',msg,'status','rejected','retryable',code IN ('CONFLICT','DEPENDENCY_UNAVAILABLE'),'outcome','definitive_noncommit','server_time',statement_timestamp());
  INSERT INTO convay_private.studio_requests(tenant_id,actor_id,operation,request_id,root_id,version_no,input_hash,result)
  VALUES(p_tenant,actor,op,req,root,ver,encode(sha256(convert_to(p_request::text,'UTF8')),'hex'),d);
  RETURN d;
 END;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_dispatch_phase1_internal(uuid,text,jsonb,boolean,text,bytea,jsonb) FROM PUBLIC,anon,authenticated,service_role;
NOTIFY pgrst,'reload schema';
