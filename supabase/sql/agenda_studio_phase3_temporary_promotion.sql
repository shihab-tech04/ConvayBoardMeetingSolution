-- C16: permanent Studio draft from an exact reviewed temporary source.
-- The original temporary row, meeting, sessions and decisions are never rewritten.
-- No automatic recipients, approval, tenant assignment or activation.
ALTER TABLE convay_private.studio_runtime_contract ADD COLUMN phase3_temporary_promotion_enabled boolean NOT NULL DEFAULT false;
CREATE TABLE convay_private.studio_temporary_promotions(
 tenant_id uuid NOT NULL REFERENCES convay_private.tenants(id),
 source_id text NOT NULL, source_meeting_id text NOT NULL, source_revision bigint NOT NULL CHECK(source_revision>0),
 source_sha256 text NOT NULL CHECK(source_sha256~'^[0-9a-f]{64}$'),
 promoted_root_id text NOT NULL UNIQUE, promoted_version_no int NOT NULL DEFAULT 1 CHECK(promoted_version_no=1),
 actor_id uuid NOT NULL REFERENCES auth.users(id),created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 PRIMARY KEY(tenant_id,source_id),
 FOREIGN KEY(tenant_id,promoted_root_id,promoted_version_no) REFERENCES convay_private.studio_versions(tenant_id,root_id,version_no) ON DELETE RESTRICT
);
CREATE TABLE convay_private.studio_temporary_promotion_receipts(
 tenant_id uuid NOT NULL, actor_id uuid NOT NULL REFERENCES auth.users(id),request_id uuid NOT NULL,
 source_id text NOT NULL,input_sha256 text NOT NULL CHECK(input_sha256~'^[0-9a-f]{64}$'),result jsonb NOT NULL,
 PRIMARY KEY(tenant_id,actor_id,request_id),
 FOREIGN KEY(tenant_id,source_id) REFERENCES convay_private.studio_temporary_promotions(tenant_id,source_id) ON DELETE RESTRICT
);
ALTER TABLE convay_private.studio_temporary_promotions ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.studio_temporary_promotion_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_temporary_promotions,convay_private.studio_temporary_promotion_receipts FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER studio_temp_promotion_immutable BEFORE UPDATE OR DELETE ON convay_private.studio_temporary_promotions FOR EACH ROW EXECUTE FUNCTION convay_private.studio_immutable_receipt_event();
CREATE TRIGGER studio_temp_promotion_receipt_immutable BEFORE UPDATE OR DELETE ON convay_private.studio_temporary_promotion_receipts FOR EACH ROW EXECUTE FUNCTION convay_private.studio_immutable_receipt_event();

CREATE FUNCTION convay_private.studio_promote_temporary(p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid();t uuid;req uuid;sid text;mid text;args jsonb;src public.convay_entity_records;m public.convay_entity_records;
 prior convay_private.studio_temporary_promotion_receipts;prom convay_private.studio_temporary_promotions;
 conf text;body_id text;body_name text;session_id text;interaction_id text;source_hash text;input_hash text;expected bigint;
 rid text;root jsonb;meta jsonb;patch jsonb;name text;presenter text;rev bigint;result jsonb;
BEGIN
 IF a IS NULL OR p_operation NOT IN ('temp_agenda_promote','result') OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR p_request->'version_no' IS DISTINCT FROM '1'::jsonb OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Exact temporary promotion envelope required' USING ERRCODE='22023';END IF;
 sid:=p_request->>'root_id';req:=(p_request->>'request_id')::uuid;args:=p_request->'args';
 IF p_operation='result' THEN
  IF p_request->>'expected_revision' IS NOT NULL OR EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('lookup_request_id','expected_operation','expected_version_no'))
   OR args->>'expected_operation' IS DISTINCT FROM 'temp_agenda_promote' OR args->>'lookup_request_id' IS DISTINCT FROM req::text OR (args?'expected_version_no' AND args->'expected_version_no' IS DISTINCT FROM '1'::jsonb)
  THEN RAISE EXCEPTION 'Exact promotion receipt required' USING ERRCODE='22023';END IF;
 ELSE
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('temp_agenda_id','source_meeting_id')) OR args->>'temp_agenda_id' IS DISTINCT FROM sid
   OR jsonb_typeof(args->'source_meeting_id') IS DISTINCT FROM 'string' OR length(args->>'source_meeting_id') NOT BETWEEN 1 AND 180
  THEN RAISE EXCEPTION 'Exact temporary source required' USING ERRCODE='22023';END IF;
  expected:=convay_private.studio_parse_revision(p_request->'expected_revision');input_hash:=encode(sha256(convert_to(p_request::text,'UTF8')),'hex');
 END IF;
 -- Resolve the actual source tenant; a client hint never confers membership.
 SELECT tenant_id INTO t FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=sid
 AND tenant_id IS NOT NULL AND (p_request->>'tenant_id' IS NULL OR tenant_id::text=p_request->>'tenant_id');
 IF t IS NULL OR NOT convay_private.studio_user_has_grant(t,a,'agd_view') OR NOT convay_private.studio_user_has_grant(t,a,'agd_submit')
 OR NOT convay_private.studio_user_has_grant(t,a,'agd_approve') OR NOT convay_private.studio_user_has_grant(t,a,'mtg_view')
 THEN RAISE EXCEPTION 'Authorized temporary agenda required' USING ERRCODE='42501';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(t::text||':'||a::text||':temp_agenda_promote:'||req::text,0));
 PERFORM pg_advisory_xact_lock(hashtextextended(t::text||':temp-source:'||sid,0));
 SELECT * INTO src FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=t AND record_id=sid FOR SHARE;
 IF NOT FOUND OR src.payload->'is_temporary' IS DISTINCT FROM 'true'::jsonb OR src.payload->>'approval_status' IS DISTINCT FROM 'Approved'
 OR src.payload?'studio_root_id' OR NULLIF(src.payload->>'archived_at','') IS NOT NULL
 OR NULLIF(src.payload->>'parent_agenda_id','') IS NOT NULL OR COALESCE(src.payload->>'agenda_level','1')<>'1'
 OR jsonb_typeof(src.payload->'approval_history') IS DISTINCT FROM 'array'
 OR src.payload->'approval_history'->-1->>'action' IS DISTINCT FROM 'approve'
 OR src.payload->'approval_history'->-1->>'status' IS DISTINCT FROM 'Approved'
 THEN RAISE EXCEPTION 'Reviewed approved temporary source required' USING ERRCODE='23514';END IF;
 mid:=COALESCE(NULLIF(src.payload->>'source_meeting_id',''),NULLIF(src.payload->>'meeting_id',''));
 session_id:=NULLIF(src.payload->>'source_session_id','');interaction_id:=NULLIF(src.payload->>'source_interaction_id','');
 IF mid IS NULL OR session_id IS NULL OR interaction_id IS NULL OR (NULLIF(src.payload->>'meeting_id','') IS NOT NULL AND src.payload->>'meeting_id' IS DISTINCT FROM mid)
 OR (p_operation<>'result' AND args->>'source_meeting_id' IS DISTINCT FROM mid)
 THEN RAISE EXCEPTION 'Exact historical meeting provenance required' USING ERRCODE='23514';END IF;
 SELECT * INTO m FROM public.convay_entity_records WHERE entity_key='bms.meetings' AND tenant_id=t AND record_id=mid FOR SHARE;
 IF NOT FOUND OR m.payload->>'meeting_id' IS DISTINCT FROM mid OR COALESCE(m.payload->>'approval_status','') NOT IN
 ('Awaiting Minutes','Completed','Closed','Minutes Under Review','Minutes Approved','Minutes Published','Archived')
 THEN RAISE EXCEPTION 'Closed source meeting required' USING ERRCODE='23514';END IF;
 body_id:=NULLIF(m.payload->>'governance_body_id','');conf:=src.payload->>'confidentiality';
 IF body_id IS NULL OR (NULLIF(src.payload->>'governance_body_id','') IS NOT NULL AND src.payload->>'governance_body_id' IS DISTINCT FROM body_id)
 OR NOT convay_private.studio_recipient_eligible(t,a,a,body_id,conf,'cc') THEN RAISE EXCEPTION 'Current meeting/body/classification scope required' USING ERRCODE='42501';END IF;
 PERFORM 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.liveSessions' AND e.payload->>'meeting_id'=mid ORDER BY e.record_id FOR SHARE;
 IF EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.liveSessions' AND e.payload->>'meeting_id'=mid AND (e.tenant_id IS DISTINCT FROM t OR e.payload->>'session_status' IS DISTINCT FROM 'ended'))
 OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.liveSessions' AND e.tenant_id=t AND e.record_id=session_id AND e.payload->>'meeting_id'=mid AND e.payload->>'session_status'='ended')
 OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.meetingInteractions' AND e.tenant_id=t AND e.record_id=interaction_id AND e.created_by=src.created_by AND e.payload->>'meeting_id'=mid AND e.payload->>'agenda_id'=sid AND e.payload->>'interaction_type'='agenda_change' AND e.payload->'metadata'->'is_temporary'='true'::jsonb AND e.payload->'metadata'->>'session_id'=session_id FOR SHARE)
 THEN RAISE EXCEPTION 'Exact closed session and temporary interaction required' USING ERRCODE='23514';END IF;
 source_hash:=encode(sha256(convert_to(src.payload::text,'UTF8')),'hex');
 SELECT * INTO prior FROM convay_private.studio_temporary_promotion_receipts WHERE tenant_id=t AND actor_id=a AND request_id=req;
 SELECT * INTO prom FROM convay_private.studio_temporary_promotions WHERE tenant_id=t AND source_id=sid;
 IF prior.request_id IS NOT NULL AND (prior.source_id IS DISTINCT FROM sid OR (p_operation<>'result' AND prior.input_sha256 IS DISTINCT FROM input_hash)) THEN RAISE EXCEPTION 'Promotion request identity conflict' USING ERRCODE='40001';END IF;
 IF prom.source_id IS NOT NULL THEN
  IF prom.actor_id IS DISTINCT FROM a THEN RAISE EXCEPTION 'Private promoted lineage not available to this actor' USING ERRCODE='42501';END IF;
  IF prom.source_meeting_id IS DISTINCT FROM mid OR prom.source_revision IS DISTINCT FROM src.revision OR prom.source_sha256 IS DISTINCT FROM source_hash
  OR NOT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=t AND v.root_id=prom.promoted_root_id AND v.version_no=1 AND v.created_by=a)
  THEN RAISE EXCEPTION 'Original promotion provenance changed' USING ERRCODE='40001';END IF;
 END IF;
 IF prior.request_id IS NOT NULL THEN RETURN prior.result;END IF;
 IF p_operation='result' THEN RETURN jsonb_build_object('ok',false,'committed',false,'outcome','unknown','code','UNKNOWN_COMMIT','request_id',req,'operation','temp_agenda_promote','root_id',sid,'version_no',1,'tenant_id',t,'actor_id',a,'retryable',true);END IF;
 IF src.revision IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Temporary source revision changed' USING ERRCODE='40001';END IF;
 IF NOT convay_private.studio_tenant_enabled(t) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase3_temporary_promotion_enabled)
 THEN RAISE EXCEPTION 'Temporary promotion unavailable' USING ERRCODE='42501';END IF;
 IF prom.source_id IS NULL THEN
  SELECT p.display_name INTO name FROM public.user_profiles p WHERE p.user_id=a AND p.account_status='active';
  SELECT e.payload->>'body_name' INTO body_name FROM public.convay_entity_records e WHERE e.entity_key='bms.govbodies' AND e.tenant_id=t AND e.record_id=body_id AND e.payload->>'status'='Active';
  IF name IS NULL OR NULLIF(body_name,'') IS NULL THEN RAISE EXCEPTION 'Actor/body profile unavailable' USING ERRCODE='42501';END IF;
  -- An independently approved permanent agenda cannot inherit approvers, votes,
  -- template confirmation or meeting binding. Maker must explicitly select To.
  SELECT COALESCE(jsonb_object_agg(key,value),'{}') INTO patch FROM jsonb_each(src.payload)
  WHERE key IN ('agenda_title','meeting_type','agenda_category','submitting_division','purpose','priority','confidentiality','estimated_duration','preferred_meeting_date','voting_required','proposed_decision','financial_impact','description','background_summary') AND value<>'null'::jsonb;
  -- Legacy live temporary items store the purpose label in the category field.
  -- Preserve their immutable source. The independent Studio draft keeps its
  -- existing Governance default rather than passing an invalid category value.
  IF patch->>'agenda_category'='For Discussion' AND patch->>'purpose'='For Discussion' THEN patch:=patch-'agenda_category';END IF;
  patch:=convay_private.studio_validate_field_patch(patch,1,conf);
  IF patch->>'agenda_title' IS NULL THEN RAISE EXCEPTION 'Source title unavailable' USING ERRCODE='22023';END IF;
  IF patch?'description' THEN patch:=jsonb_set(patch,'{description}',to_jsonb(convay_private.studio_sanitize_rich_text(patch->>'description')));END IF;
  presenter:=NULLIF(src.payload->>'presenter_user_id','');
  IF presenter=a::text THEN presenter:=NULL;END IF;
  IF presenter IS NOT NULL AND (presenter!~* '^[0-9a-f-]{36}$' OR NOT convay_private.studio_recipient_eligible(t,a,presenter::uuid,body_id,conf,'cc')) THEN RAISE EXCEPTION 'Source presenter scope unavailable' USING ERRCODE='42501';END IF;
  rid:=convay_private.studio_next_root_id();
  meta:=convay_private.studio_clear_template(jsonb_build_object('business_version',1,'approved_version',NULL,'template_key','classic_board','template_revision',1,'recipients_to','[]'::jsonb,'recipients_cc','[]'::jsonb,'subject','','message','','round_version',1,'round_decisions','[]'::jsonb,'comments','[]'::jsonb,'timeline','[]'::jsonb,'snapshots','[]'::jsonb,'staged_attachments','[]'::jsonb));
  root:=jsonb_build_object('id',rid,'agenda_id',rid,'agenda_reference',rid,'parent_agenda_id',NULL,'agenda_level',1,'display_order',1,'approval_status','Draft','meeting_id','','meeting_title','','committee',body_name,'governance_body_id',body_id,'meeting_type','','agenda_category','Governance','submitted_by',name,'submitting_division','','owner_user_id',a::text,'presenter_user_id',COALESCE(presenter,''),'purpose','For Discussion','proposed_decision','','priority','Normal','confidentiality',conf,'estimated_duration','','voting_required','No','financial_impact','','description','','background_summary','','preferred_meeting_date','','submission_date','','created_at',statement_timestamp(),'studio_root_id',rid,'studio_version_no',1,'agenda_studio',meta,
   'is_temporary',false,'source_temporary_agenda_id',sid,'source_meeting_id',mid,'source_temporary_revision',src.revision::text,'source_temporary_sha256',source_hash)||patch;
  rev:=convay_private.studio_write_agenda_row(t,rid,1,rid,'INSERT',root,NULL);
  INSERT INTO convay_private.studio_versions(tenant_id,root_id,version_no,state,created_by,revision) VALUES(t,rid,1,'Draft',a,rev);
  PERFORM convay_private.studio_read_draft(t,rid,1);
  INSERT INTO convay_private.studio_temporary_promotions(tenant_id,source_id,source_meeting_id,source_revision,source_sha256,promoted_root_id,actor_id) VALUES(t,sid,mid,src.revision,source_hash,rid,a);
 ELSE
  rid:=prom.promoted_root_id;
  -- A new request is not recovery of the original historical receipt.
  -- Only the same current editable v1 can be acknowledged as an existing
  -- Draft. Do not relabel a submitted, archived or superseded agenda as Draft.
  -- Read through the existing maker-only current-draft authority, with the
  -- same root -> version lock order as C02/C12. No new grants or mutation.
  IF NOT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=t AND v.root_id=rid
   AND v.version_no=1 AND v.created_by=a AND v.state='Draft' AND v.archived_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM convay_private.studio_versions newer WHERE newer.tenant_id=t AND newer.root_id=rid AND newer.version_no>1))
  THEN RAISE EXCEPTION 'Existing permanent lineage is not an editable initial draft; open its authorized history' USING ERRCODE='23514';END IF;
  PERFORM convay_private.studio_lock_tree(t,rid,1,NULL);
  SELECT revision INTO STRICT rev FROM convay_private.studio_versions WHERE tenant_id=t AND root_id=rid AND version_no=1;
 END IF;
 result:=jsonb_build_object('ok',true,'committed',true,'outcome','committed','status',CASE WHEN prom.source_id IS NULL THEN 'committed' ELSE 'no_op' END,'operation','temp_agenda_promote','request_id',req,'tenant_id',t,'actor_id',a,'root_id',sid,'version_no',1,'revision',src.revision::text,'server_time',statement_timestamp(),
 'data',jsonb_build_object('promoted_agenda_id',rid,'source_temp_agenda_id',sid,'source_meeting_id',mid,'source_revision',src.revision::text,'source_unchanged',true,'source_sha256',source_hash,'promoted_revision',rev::text,'approval_status','Draft'));
 INSERT INTO convay_private.studio_temporary_promotion_receipts(tenant_id,actor_id,request_id,source_id,input_sha256,result) VALUES(t,a,req,sid,input_hash,result);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_promote_temporary(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
