-- Include bounded metadata from the selected, authorized agenda item.
CREATE OR REPLACE FUNCTION convay_private.studio_ai_context(p_actor uuid, p_root text, p_version integer, p_item text, p_revision bigint, p_provider text, p_model text, p_scope text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE tenants uuid[]; t uuid; v convay_private.studio_versions; rr public.convay_entity_records;
 it public.convay_entity_records; ctx jsonb; extra jsonb; items jsonb; body_id text; conf text;
BEGIN
 IF p_actor IS NULL OR p_root IS NULL OR length(p_root) NOT BETWEEN 1 AND 180 OR p_item IS NULL OR length(p_item) NOT BETWEEN 1 AND 180
 OR p_version IS NULL OR p_version<1 OR p_revision IS NULL OR p_revision<1 OR p_scope IS NULL OR p_scope NOT IN ('current_item','full_agenda','attachments_authorized')
 OR p_provider IS NULL OR p_provider NOT IN ('gemini','openai') OR p_model IS NULL OR p_model !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$'
 THEN RAISE EXCEPTION 'Invalid AI context identity' USING ERRCODE='22023'; END IF;
 SELECT array_agg(DISTINCT z.tenant_id) INTO tenants FROM convay_private.studio_versions z
 JOIN convay_private.studio_ai_processing p ON p.tenant_id=z.tenant_id AND p.enabled AND p.provider=p_provider AND p.model=p_model
 WHERE (p_scope<>'attachments_authorized' OR p.attachment_analysis_enabled) AND z.root_id=p_root AND z.version_no=p_version AND z.created_by=p_actor AND z.state='Draft' AND z.archived_at IS NULL
 AND convay_private.studio_tenant_enabled(z.tenant_id)
 AND convay_private.studio_user_has_grant(z.tenant_id,p_actor,'agd_view') AND convay_private.studio_user_has_grant(z.tenant_id,p_actor,'agd_submit');
 IF COALESCE(cardinality(tenants),0)<>1 THEN RAISE EXCEPTION 'AI context not authorized' USING ERRCODE='42501'; END IF;
 t:=tenants[1];
 SELECT * INTO rr FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=t AND record_id=p_root FOR SHARE;
 IF NOT FOUND OR rr.created_by IS DISTINCT FROM p_actor OR rr.payload->>'studio_root_id' IS DISTINCT FROM p_root OR rr.payload->>'studio_version_no' IS DISTINCT FROM p_version::text
 OR rr.payload->>'approval_status' IS DISTINCT FROM 'Draft' OR NULLIF(rr.payload->>'archived_at','') IS NOT NULL THEN RAISE EXCEPTION 'AI draft unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=t AND root_id=p_root AND version_no=p_version FOR SHARE;
 IF v.state<>'Draft' OR v.archived_at IS NOT NULL OR v.revision<>rr.revision THEN RAISE EXCEPTION 'AI draft changed' USING ERRCODE='40001'; END IF;
 body_id:=NULLIF(rr.payload->>'governance_body_id','');conf:=rr.payload->>'confidentiality';
 IF conf IS NULL OR conf NOT IN ('Public','Internal')
 OR NOT convay_private.studio_recipient_eligible(t,p_actor,p_actor,body_id,conf,'cc')
 THEN RAISE EXCEPTION 'AI classification/scope denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO it FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=t AND record_id=p_item AND created_by=p_actor
 AND payload->>'studio_root_id'=p_root AND payload->>'studio_version_no'=p_version::text AND payload->>'approval_status'='Draft'
 AND NULLIF(payload->>'archived_at','') IS NULL FOR SHARE;
 IF NOT FOUND OR COALESCE(it.payload->>'confidentiality',conf) NOT IN ('Public','Internal') THEN RAISE EXCEPTION 'AI item unavailable' USING ERRCODE='42501'; END IF;
 IF it.revision IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'AI item revision changed' USING ERRCODE='40001'; END IF;
 -- Only approved writing fields are returned. No attachments, URLs, recipient
 -- profiles, email addresses, arbitrary client text, or unrelated records.
 ctx:=jsonb_build_object('title',it.payload->>'agenda_title','purpose',it.payload->>'purpose',
 'priority',it.payload->>'priority','confidentiality',COALESCE(it.payload->>'confidentiality',conf),
 'proposedDecision',it.payload->>'proposed_decision','financialImpact',it.payload->>'financial_impact',
 'currentDescription',COALESCE(it.payload->>'description',''));
 IF p_scope='full_agenda' THEN
  PERFORM 1 FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=t AND x.payload->>'studio_root_id'=p_root ORDER BY x.record_id COLLATE "C" FOR SHARE;
  IF EXISTS(SELECT 1 FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=t AND x.payload->>'studio_root_id'=p_root
    AND (x.created_by IS DISTINCT FROM p_actor OR x.payload->>'studio_version_no' IS DISTINCT FROM p_version::text OR x.payload->>'approval_status' IS DISTINCT FROM 'Draft' OR NULLIF(x.payload->>'archived_at','') IS NOT NULL OR COALESCE(x.payload->>'confidentiality',conf) NOT IN ('Public','Internal')))
  THEN RAISE EXCEPTION 'Expanded AI context denied' USING ERRCODE='42501'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('title',x.payload->>'agenda_title','description',x.payload->>'description','purpose',x.payload->>'purpose','level',x.payload->'agenda_level')
   ORDER BY (x.payload->>'agenda_level')::int,x.payload->>'parent_agenda_id',(x.payload->>'display_order')::int,x.record_id),'[]') INTO items
  FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=t AND x.payload->>'studio_root_id'=p_root;
  ctx:=ctx||jsonb_build_object('fullAgenda',items);
 END IF;
 -- Include additional writing fields from this authorized item only.
 -- Omit optional fields if the existing context is already at its size limit.
 extra:=jsonb_strip_nulls(jsonb_build_object(
  'category',left(it.payload->>'agenda_category',120),
  'meetingType',left(it.payload->>'meeting_type',80),
  'duration',left(it.payload->>'estimated_duration',80),
  'votingRequired',left(it.payload->>'voting_required',20),
  'backgroundSummary',left(it.payload->>'background_summary',2000)));
 IF length((ctx||extra)::text)<=24000 THEN ctx:=ctx||extra; END IF;
 IF length(ctx::text)>24000 THEN RAISE EXCEPTION 'AI context exceeds approved limit' USING ERRCODE='22023'; END IF;
 RETURN jsonb_build_object('tenant_id',t,'root_revision',v.revision::text,'item_revision',it.revision::text,'context',ctx);
END $function$;
