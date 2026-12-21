-- Direct preparation to template selection. Existing records and optional governance scopes remain valid.
CREATE OR REPLACE FUNCTION convay_private.studio_validate_progression(p_tenant uuid, p_data jsonb)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $function$
DECLARE
 root jsonb:=p_data->'root'; meta jsonb:=root->'agenda_studio';
 actor uuid:=convay_private.studio_require_maker(p_tenant);
 body_id text:=NULLIF(root->>'governance_body_id',''); conf text:=root->>'confidentiality';
 row_data jsonb; k text; u text; html text; visible text; duration text;
BEGIN
 -- The root is the agenda container. Its optional governance fields never
 -- create a separate completion step. Preserve an explicitly selected scope.
 FOREACH k IN ARRAY ARRAY['agenda_title','purpose','priority','confidentiality'] LOOP
  IF NULLIF(convay_private.studio_js_trim(root->>k),'') IS NULL THEN
   RAISE EXCEPTION 'Required agenda field missing: %',k USING ERRCODE='22023';
  END IF;
 END LOOP;
 IF convay_private.studio_confidentiality_rank(conf) IS NULL THEN
  RAISE EXCEPTION 'Unknown confidentiality classification' USING ERRCODE='22023';
 END IF;
 IF body_id IS NOT NULL AND (
  NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.govbodies'
   AND e.tenant_id=p_tenant AND e.record_id=body_id AND e.payload->>'status'='Active')
  OR NOT convay_private.studio_recipient_eligible(p_tenant,actor,actor,body_id,conf,'governance')
 ) THEN RAISE EXCEPTION 'Selected governance scope is unavailable' USING ERRCODE='42501'; END IF;
 FOREACH k IN ARRAY ARRAY['owner_user_id','presenter_user_id'] LOOP
  u:=NULLIF(root->>k,'');
  IF u IS NOT NULL AND NOT convay_private.studio_recipient_eligible(p_tenant,actor,u::uuid,body_id,conf,'governance') THEN
   RAISE EXCEPTION 'Selected owner or presenter unavailable' USING ERRCODE='42501';
  END IF;
 END LOOP;
 PERFORM convay_private.studio_validate_recipient_ids(p_tenant,body_id,convay_private.studio_effective_classification(p_data),
  (SELECT COALESCE(jsonb_agg(x->'user_id'),'[]') FROM jsonb_array_elements(meta->'recipients_to') x),
  (SELECT COALESCE(jsonb_agg(x->'user_id'),'[]') FROM jsonb_array_elements(meta->'recipients_cc') x));
 IF jsonb_typeof(p_data->'items') IS DISTINCT FROM 'array' OR jsonb_array_length(p_data->'items')=0 THEN
  RAISE EXCEPTION 'At least one agenda item required' USING ERRCODE='22023';
 END IF;
 FOR row_data IN SELECT value FROM jsonb_array_elements(p_data->'items') LOOP
  IF NULLIF(convay_private.studio_js_trim(row_data->>'agenda_title'),'') IS NULL
   OR NULLIF(convay_private.studio_js_trim(row_data->>'purpose'),'') IS NULL
   OR convay_private.studio_confidentiality_rank(row_data->>'confidentiality') IS NULL
   OR convay_private.studio_confidentiality_rank(row_data->>'confidentiality')<convay_private.studio_confidentiality_rank(conf)
  THEN RAISE EXCEPTION 'Item title, purpose or classification is invalid' USING ERRCODE='22023'; END IF;
  duration:=NULLIF(row_data->>'estimated_duration','');
  IF duration IS NOT NULL AND (duration !~ '^[1-9][0-9]{0,2} min$' OR split_part(duration,' ',1)::int>480) THEN
   RAISE EXCEPTION 'Item duration must be 1 to 480 minutes when provided' USING ERRCODE='22023';
  END IF;
  IF (row_data->>'voting_required'='Yes' OR row_data->>'purpose' IN ('For Decision','For Approval'))
   AND NULLIF(convay_private.studio_js_trim(row_data->>'proposed_decision'),'') IS NULL THEN
   RAISE EXCEPTION 'Proposed decision required for a voting item' USING ERRCODE='22023';
  END IF;
  html:=convay_private.studio_sanitize_rich_text(COALESCE(row_data->>'description',''));
  visible:=regexp_replace(regexp_replace(html,'<[^>]*>','','g'),'&(nbsp|#0*160|#x0*[aA]0|#0*32|#x0*20);',' ','gi');
  IF convay_private.studio_js_trim(visible)='' THEN RAISE EXCEPTION 'Item description required' USING ERRCODE='22023'; END IF;
  u:=NULLIF(row_data->>'presenter_user_id','');
  IF u IS NOT NULL AND NOT convay_private.studio_recipient_eligible(p_tenant,actor,u::uuid,body_id,row_data->>'confidentiality','governance') THEN
   RAISE EXCEPTION 'Item presenter unavailable' USING ERRCODE='42501';
  END IF;
 END LOOP;
END $function$;

CREATE OR REPLACE FUNCTION convay_private.studio_frozen_capacity(p_tenant uuid, p_root text, p_version integer, p_user uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
DECLARE v convay_private.studio_versions; s convay_private.studio_snapshots; k text; body_id text; conf text; eligibility text;
BEGIN
 IF p_user IS NULL OR NOT convay_private.studio_user_has_grant(p_tenant,p_user,'agd_view') THEN RETURN NULL; END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 IF NOT FOUND OR v.state='Draft' THEN RETURN NULL; END IF;
 SELECT * INTO s FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 IF NOT FOUND THEN RETURN NULL; END IF;
 body_id:=NULLIF(s.content->'root'->>'governance_body_id','');
 conf:=convay_private.studio_effective_classification(s.content);
 IF v.created_by=p_user AND convay_private.studio_user_has_grant(p_tenant,p_user,'agd_submit') THEN
  k:='maker'; eligibility:='maker';
 ELSE
  SELECT kind INTO k FROM convay_private.studio_recipients WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND user_id=p_user;
  IF k IS NULL THEN RETURN NULL; END IF;
  eligibility:=CASE WHEN k='cc' THEN 'cc' ELSE 'reader' END;
 END IF;
 IF conf IS NULL OR NOT convay_private.studio_recipient_eligible(p_tenant,p_user,p_user,body_id,conf,eligibility)
 THEN RETURN NULL; END IF;
 RETURN k;
END $function$
;

CREATE OR REPLACE FUNCTION convay_private.studio_plan_round_decision(p_tenant uuid, p_root text, p_version integer, p_decision text, p_reason text DEFAULT NULL::text, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE a uuid:=auth.uid(); v convay_private.studio_versions; s convay_private.studio_snapshots;
 to_count int; approved_count int; already_count int; next_state text; closed jsonb; body_id text; conf text; reason text;
BEGIN
 IF a IS NULL OR NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_view') OR NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_approve') THEN
  RAISE EXCEPTION 'Current checker authority required' USING ERRCODE='42501';
 END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Review version unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO s FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM convay_private.studio_recipients WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND user_id=a AND kind='to') THEN
  RAISE EXCEPTION 'Exact frozen To assignment required' USING ERRCODE='42501';
 END IF;
 body_id:=NULLIF(s.content->'root'->>'governance_body_id',''); conf:=s.content->'root'->>'confidentiality';
 IF convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,a) IS NULL
 OR (a=v.created_by AND (NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_submit') OR NOT EXISTS(
 SELECT 1 FROM convay_private.tenant_memberships m WHERE m.tenant_id=p_tenant AND m.user_id=a AND m.membership_role='tenant_admin' AND m.membership_state='active' AND m.revoked_at IS NULL))) THEN
  RAISE EXCEPTION 'Current scoped eligibility required' USING ERRCODE='42501';
 END IF;
 IF v.archived_at IS NOT NULL OR v.state NOT IN ('Pending Approval','Partially Approved') THEN RAISE EXCEPTION 'Review round closed' USING ERRCODE='23514'; END IF;
 IF p_decision IS NULL OR p_decision NOT IN ('approved','rejected','revision_requested') OR length(COALESCE(p_note,''))>4000 THEN
  RAISE EXCEPTION 'Invalid decision or note' USING ERRCODE='22023';
 END IF;
 reason:=NULLIF(convay_private.studio_js_trim(p_reason),'');
 IF length(COALESCE(reason,''))>4000 OR (p_decision<>'approved' AND reason IS NULL) THEN RAISE EXCEPTION 'Decision reason required' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT 1 FROM convay_private.studio_decisions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND user_id=a) THEN
  RAISE EXCEPTION 'Checker already decided' USING ERRCODE='23505';
 END IF;
 SELECT count(*) INTO to_count FROM convay_private.studio_recipients WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND kind='to';
 SELECT count(*),count(*) FILTER(WHERE decision='approved') INTO already_count,approved_count
 FROM convay_private.studio_decisions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 IF to_count<1 OR already_count<>approved_count OR approved_count>=to_count OR (v.state='Pending Approval')<>(approved_count=0) THEN
  RAISE EXCEPTION 'Review progress inconsistent' USING ERRCODE='23514';
 END IF;
 next_state:=CASE WHEN p_decision='rejected' THEN 'Rejected' WHEN p_decision='revision_requested' THEN 'Revision Requested'
 WHEN approved_count+1=to_count THEN 'Approved' ELSE 'Partially Approved' END;
 SELECT COALESCE(jsonb_agg(r.user_id ORDER BY r.user_id),'[]') INTO closed
 FROM convay_private.studio_recipients r WHERE r.tenant_id=p_tenant AND r.root_id=p_root AND r.version_no=p_version AND r.kind='to'
 AND r.user_id<>a AND p_decision<>'approved' AND NOT EXISTS(
 SELECT 1 FROM convay_private.studio_decisions d WHERE d.tenant_id=r.tenant_id AND d.root_id=r.root_id AND d.version_no=r.version_no AND d.user_id=r.user_id);
 RETURN jsonb_build_object('actor_id',a,'root_id',p_root,'version_no',p_version,'decision',p_decision,'reason',reason,'note',p_note,
 'status_from',v.state,'status_to',next_state,'total_to',to_count,'approved_count',approved_count+CASE WHEN p_decision='approved' THEN 1 ELSE 0 END,
 'closed_unvoted',closed,'final_approval',next_state='Approved');
END $function$
;

