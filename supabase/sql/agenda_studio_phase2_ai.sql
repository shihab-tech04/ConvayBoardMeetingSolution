-- C13: trusted server-only context, provider authorization and request leases.
-- No provider configuration or active grants are seeded. No prompts or outputs
-- are persisted. The Edge gateway authenticates the actual bearer before using
-- the service-only public adapter; all resource checks occur here.
CREATE TABLE convay_private.studio_ai_processing (
 tenant_id uuid NOT NULL REFERENCES convay_private.tenants(id) ON DELETE RESTRICT,
 provider text NOT NULL CHECK(provider IN ('gemini','openai')),
 model text NOT NULL CHECK(model ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$'),
 enabled boolean NOT NULL DEFAULT false,
 attachment_analysis_enabled boolean NOT NULL DEFAULT false,
 PRIMARY KEY(tenant_id,provider,model)
);
CREATE TABLE convay_private.studio_ai_leases (
 actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
 request_id uuid NOT NULL,
 tenant_id uuid NOT NULL,root_id text NOT NULL,version_no int NOT NULL,item_id text NOT NULL,
 item_revision bigint NOT NULL,root_revision bigint NOT NULL,
 provider text NOT NULL,model text NOT NULL,
 context_scope text NOT NULL CHECK(context_scope IN ('current_item','full_agenda','attachments_authorized')),
 started_at timestamptz NOT NULL,expires_at timestamptz NOT NULL,finished_at timestamptz,
 attachment_ids jsonb, attachment_manifest_sha256 text,
 PRIMARY KEY(actor_id,request_id),
 FOREIGN KEY(tenant_id,root_id,version_no) REFERENCES convay_private.studio_versions ON DELETE RESTRICT,
 CHECK(expires_at=started_at+interval '60 seconds'),
 CHECK(finished_at IS NULL OR finished_at>=started_at)
);
CREATE INDEX studio_ai_lease_time_idx ON convay_private.studio_ai_leases(actor_id,started_at);
ALTER TABLE convay_private.studio_ai_processing ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.studio_ai_leases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_ai_processing,convay_private.studio_ai_leases FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_ai_models(p_actor uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT COALESCE(jsonb_agg(DISTINCT jsonb_build_object('provider',p.provider,'model',p.model,'attachment_analysis_enabled',p.attachment_analysis_enabled)),'[]')
 FROM convay_private.studio_ai_processing p
 JOIN convay_private.studio_tenant_activation a ON a.tenant_id=p.tenant_id AND a.enabled
 JOIN convay_private.studio_runtime_contract c ON c.singleton AND c.phase1_enabled
 WHERE p.enabled AND convay_private.studio_user_has_grant(p.tenant_id,p_actor,'agd_view')
 AND convay_private.studio_user_has_grant(p.tenant_id,p_actor,'agd_submit')
$$;
CREATE FUNCTION convay_private.studio_ai_context(p_actor uuid,p_root text,p_version int,p_item text,p_revision bigint,p_provider text,p_model text,p_scope text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE tenants uuid[]; t uuid; v convay_private.studio_versions; rr public.convay_entity_records;
 it public.convay_entity_records; ctx jsonb; items jsonb; body_id text; conf text;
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
 IF length(ctx::text)>24000 THEN RAISE EXCEPTION 'AI context exceeds approved limit' USING ERRCODE='22023'; END IF;
 RETURN jsonb_build_object('tenant_id',t,'root_revision',v.revision::text,'item_revision',it.revision::text,'context',ctx);
END $$;
CREATE FUNCTION convay_private.studio_ai_begin(p_actor uuid,p_request uuid,p_root text,p_version int,p_item text,p_revision bigint,p_provider text,p_model text,p_scope text,p_confirm boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE ctx jsonb; now_at timestamptz:=clock_timestamp();
BEGIN
 IF p_request IS NULL OR p_actor IS NULL OR (p_scope IN ('full_agenda','attachments_authorized') AND p_confirm IS DISTINCT FROM true) THEN RAISE EXCEPTION 'Explicit AI request/consent required' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('studio-ai:'||p_actor::text,0));
 IF EXISTS(SELECT 1 FROM convay_private.studio_ai_leases WHERE actor_id=p_actor AND request_id=p_request)
 OR EXISTS(SELECT 1 FROM convay_private.studio_ai_leases WHERE actor_id=p_actor AND finished_at IS NULL AND expires_at>now_at)
 OR (SELECT count(*) FROM convay_private.studio_ai_leases WHERE actor_id=p_actor AND started_at>now_at-interval '60 seconds')>=10
 THEN RAISE EXCEPTION 'AI request limit or replay' USING ERRCODE='P0001'; END IF;
 ctx:=convay_private.studio_ai_context(p_actor,p_root,p_version,p_item,p_revision,p_provider,p_model,p_scope);
 now_at:=clock_timestamp();
 INSERT INTO convay_private.studio_ai_leases(actor_id,request_id,tenant_id,root_id,version_no,item_id,item_revision,root_revision,provider,model,context_scope,started_at,expires_at)
 VALUES(p_actor,p_request,(ctx->>'tenant_id')::uuid,p_root,p_version,p_item,p_revision,(ctx->>'root_revision')::bigint,p_provider,p_model,p_scope,now_at,now_at+interval '60 seconds');
 RETURN ctx;
END $$;
-- The service adapter resolves exact consented links, not browser paths or content.
CREATE FUNCTION convay_private.studio_ai_attachment_claims(p_actor uuid,p_request uuid,p_ids jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE l convay_private.studio_ai_leases; pin convay_private.studio_attachment_link;
 ctx jsonb; claims jsonb:='[]'; o jsonb; ident text; ids jsonb; manifest text; total bigint:=0;
 seen uuid[]:='{}'; old_sub text:=current_setting('request.jwt.claim.sub',true);
 old_claims text:=current_setting('request.jwt.claims',true);
BEGIN
 IF jsonb_typeof(p_ids) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Exact attachment IDs required' USING ERRCODE='22023'; END IF;
 IF jsonb_array_length(p_ids) NOT BETWEEN 1 AND 5 OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_ids) x WHERE jsonb_typeof(x)<>'string' OR length(x#>>'{}') NOT BETWEEN 1 AND 160)
 OR (SELECT count(DISTINCT x) FROM jsonb_array_elements_text(p_ids) x)<>jsonb_array_length(p_ids)
 THEN RAISE EXCEPTION 'Invalid attachment selection' USING ERRCODE='22023'; END IF;
 SELECT jsonb_agg(x ORDER BY x COLLATE "C") INTO ids FROM jsonb_array_elements_text(p_ids) x;
 PERFORM pg_advisory_xact_lock(hashtextextended('studio-ai:'||p_actor::text,0));
 SELECT * INTO l FROM convay_private.studio_ai_leases WHERE actor_id=p_actor AND request_id=p_request FOR UPDATE;
 IF NOT FOUND OR l.context_scope<>'attachments_authorized' OR l.finished_at IS NOT NULL OR l.expires_at<=clock_timestamp()
 OR (l.attachment_ids IS NOT NULL AND l.attachment_ids IS DISTINCT FROM ids)
 THEN RAISE EXCEPTION 'Attachment lease unavailable' USING ERRCODE='42501'; END IF;
 ctx:=convay_private.studio_ai_context(p_actor,l.root_id,l.version_no,l.item_id,l.item_revision,l.provider,l.model,l.context_scope);
 IF ctx->>'tenant_id' IS DISTINCT FROM l.tenant_id::text OR ctx->>'root_revision' IS DISTINCT FROM l.root_revision::text
 THEN RAISE EXCEPTION 'Attachment context changed' USING ERRCODE='40001'; END IF;
 PERFORM set_config('request.jwt.claim.sub',p_actor::text,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated')::text,true);
 IF auth.uid() IS DISTINCT FROM p_actor THEN RAISE EXCEPTION 'Actor unavailable' USING ERRCODE='42501'; END IF;
 FOR ident IN SELECT jsonb_array_elements_text(ids) LOOP
  IF (SELECT count(*) FROM convay_private.studio_attachment_link x WHERE x.tenant_id=l.tenant_id AND x.root_id=l.root_id AND x.version_no=l.version_no AND x.item_id=l.item_id AND (x.link_id::text=ident OR (x.origin='library' AND x.document_id=ident)))<>1
  THEN RAISE EXCEPTION 'Exact attachment unavailable' USING ERRCODE='42501'; END IF;
  SELECT * INTO STRICT pin FROM convay_private.studio_attachment_link x WHERE x.tenant_id=l.tenant_id AND x.root_id=l.root_id AND x.version_no=l.version_no AND x.item_id=l.item_id AND (x.link_id::text=ident OR (x.origin='library' AND x.document_id=ident)) FOR SHARE;
  IF pin.link_id=ANY(seen) OR pin.mime_type NOT IN ('application/pdf','text/plain','text/csv','application/csv','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.openxmlformats-officedocument.presentationml.presentation') THEN RAISE EXCEPTION 'Attachment extraction unavailable' USING ERRCODE='22023'; END IF;
  seen:=array_append(seen,pin.link_id);total:=total+pin.bytes;
  IF total>15728640 THEN RAISE EXCEPTION 'Attachment byte budget exceeds approved limit' USING ERRCODE='22023'; END IF;
  IF pin.origin='library' AND NOT EXISTS(SELECT 1 FROM public.convay_entity_records d WHERE d.entity_key='bms.documents' AND d.tenant_id=l.tenant_id AND d.record_id=pin.document_id AND d.payload->>'confidentiality' IN ('Public','Internal') FOR SHARE)
  THEN RAISE EXCEPTION 'Attachment classification denied' USING ERRCODE='42501'; END IF;
  o:=convay_private.studio_attachment_object(l.tenant_id,l.root_id,l.version_no,l.item_id,pin.link_id);
  claims:=claims||jsonb_build_array(o||jsonb_build_object('tenant_id',l.tenant_id,'actor_id',p_actor,'root_id',l.root_id,'version_no',l.version_no,'item_id',l.item_id,'kind','verify','upload_id',pin.upload_id,'document_id',pin.document_id,'document_version_id',pin.document_version_id,'expires_at',l.expires_at));
 END LOOP;
 manifest:=encode(sha256(convert_to(claims::text,'UTF8')),'hex');
 IF l.attachment_manifest_sha256 IS NOT NULL AND l.attachment_manifest_sha256 IS DISTINCT FROM manifest THEN RAISE EXCEPTION 'Attachment manifest changed' USING ERRCODE='40001'; END IF;
 UPDATE convay_private.studio_ai_leases SET attachment_ids=ids,attachment_manifest_sha256=manifest WHERE actor_id=p_actor AND request_id=p_request;
 PERFORM set_config('request.jwt.claim.sub',COALESCE(old_sub,''),true);
 PERFORM set_config('request.jwt.claims',COALESCE(old_claims,''),true);
 RETURN claims;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_ai_attachment_claims(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.convay_agenda_ai_attachment_claims(p_actor uuid,p_request uuid,p_ids jsonb) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$ SELECT convay_private.studio_ai_attachment_claims(p_actor,p_request,p_ids) $$;
REVOKE ALL ON FUNCTION public.convay_agenda_ai_attachment_claims(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_ai_attachment_claims(uuid,uuid,jsonb) TO service_role;

CREATE FUNCTION convay_private.studio_ai_finish(p_actor uuid,p_request uuid,p_verify boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE l convay_private.studio_ai_leases; ctx jsonb; valid boolean:=false;
BEGIN
 IF p_actor IS NULL OR p_request IS NULL THEN RAISE EXCEPTION 'Exact AI lease required' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('studio-ai:'||p_actor::text,0));
 SELECT * INTO l FROM convay_private.studio_ai_leases WHERE actor_id=p_actor AND request_id=p_request FOR UPDATE;
 IF NOT FOUND OR l.finished_at IS NOT NULL THEN RETURN false; END IF;
 IF p_verify IS TRUE AND l.expires_at>clock_timestamp() THEN
  BEGIN
   ctx:=convay_private.studio_ai_context(p_actor,l.root_id,l.version_no,l.item_id,l.item_revision,l.provider,l.model,l.context_scope);
   valid:=(ctx->>'tenant_id')=l.tenant_id::text AND (ctx->>'root_revision')=l.root_revision::text;
   IF valid AND l.context_scope='attachments_authorized' THEN
    IF l.attachment_manifest_sha256 IS NULL THEN valid:=false;
    ELSE PERFORM convay_private.studio_ai_attachment_claims(p_actor,p_request,l.attachment_ids); END IF;
   END IF;
  EXCEPTION WHEN insufficient_privilege OR serialization_failure OR invalid_parameter_value THEN valid:=false;
  END;
 END IF;
 UPDATE convay_private.studio_ai_leases SET finished_at=clock_timestamp() WHERE actor_id=p_actor AND request_id=p_request;
 RETURN valid;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_ai_models(uuid),convay_private.studio_ai_context(uuid,text,int,text,bigint,text,text,text),
 convay_private.studio_ai_begin(uuid,uuid,text,int,text,bigint,text,text,text,boolean),convay_private.studio_ai_finish(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated,service_role;

-- The Edge server authenticates the bearer with Auth getUser. These private
-- service adapters accept only a server-verified actor, not browser JWT claims.
CREATE FUNCTION public.convay_agenda_ai_models(p_actor uuid) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$ SELECT convay_private.studio_ai_models(p_actor) $$;
CREATE FUNCTION public.convay_agenda_ai_begin(p_actor uuid,p_request uuid,p_root text,p_version int,p_item text,p_revision text,p_provider text,p_model text,p_scope text,p_confirm boolean) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$ SELECT convay_private.studio_ai_begin(p_actor,p_request,p_root,p_version,p_item,convay_private.studio_parse_revision(to_jsonb(p_revision)),p_provider,p_model,p_scope,p_confirm) $$;
CREATE FUNCTION public.convay_agenda_ai_finish(p_actor uuid,p_request uuid,p_verify boolean) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$ SELECT convay_private.studio_ai_finish(p_actor,p_request,p_verify) $$;
REVOKE ALL ON FUNCTION public.convay_agenda_ai_models(uuid),public.convay_agenda_ai_begin(uuid,uuid,text,int,text,text,text,text,text,boolean),public.convay_agenda_ai_finish(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_ai_models(uuid),public.convay_agenda_ai_begin(uuid,uuid,text,int,text,text,text,text,text,boolean),public.convay_agenda_ai_finish(uuid,uuid,boolean) TO service_role;
