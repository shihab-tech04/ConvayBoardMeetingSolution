-- C07: trusted render preparation and immutable verified artifact commit.
-- The renderer and its assets must be independently certified before activation.
-- This migration never enables a renderer, advertises send_submit, or grants browser access.
ALTER TABLE convay_private.studio_runtime_contract ADD COLUMN phase2_submission_enabled boolean NOT NULL DEFAULT false;
CREATE TABLE convay_private.studio_render_certifications(
 tenant_id uuid NOT NULL REFERENCES convay_private.tenants(id), locale text NOT NULL CHECK(locale IN ('en','bn')),
 renderer_revision text NOT NULL CHECK(length(renderer_revision) BETWEEN 1 AND 180),
 organization jsonb NOT NULL CHECK(jsonb_typeof(organization)='object'),
 assets jsonb NOT NULL CHECK(jsonb_typeof(assets)='object'),
 enabled boolean NOT NULL DEFAULT false, PRIMARY KEY(tenant_id,locale)
);
CREATE TABLE convay_private.studio_submission_claims(
 tenant_id uuid NOT NULL, actor_id uuid NOT NULL, request_id uuid NOT NULL,
 root_id text NOT NULL, version_no int NOT NULL, locale text NOT NULL,
 input_sha256 text NOT NULL CHECK(input_sha256 ~ '^[0-9a-f]{64}$'),
 render_sha256 text NOT NULL CHECK(render_sha256 ~ '^[0-9a-f]{64}$'),
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,actor_id,request_id)
);
ALTER TABLE convay_private.studio_render_certifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.studio_submission_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_render_certifications,convay_private.studio_submission_claims FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_prepare_render(p_tenant uuid,p_request jsonb,p_locale text) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=convay_private.studio_require_maker(p_tenant); req uuid; r text; ver int; exp jsonb; args jsonb; d jsonb; v convay_private.studio_versions; mode text; k text; expected jsonb; got jsonb;
 root jsonb; meta jsonb; rec jsonb; cover jsonb; actual text; p record; config convay_private.studio_render_certifications; names jsonb;
BEGIN
 IF jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k1 WHERE k1 NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid submission wire envelope' USING ERRCODE='22023'; END IF;
 IF p_request->>'tenant_id' IS NOT NULL AND (jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' IS DISTINCT FROM p_tenant::text)
 THEN RAISE EXCEPTION 'Authorized submission required' USING ERRCODE='42501'; END IF;
 req:=(p_request->>'request_id')::uuid;r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;exp:=p_request->'expected_revision';args:=p_request->'args';mode:=args->>'self_approve_mode';
 PERFORM convay_private.studio_parse_revision(exp);
 IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k1 WHERE k1 NOT IN ('to_user_ids','cc_user_ids','subject','message','template_key','template_revision','content_sha256','item_ids','library_link_ids','staged_upload_ids','self_approve_mode'))
 OR NOT (args ? 'self_approve_mode') OR (mode IS NOT NULL AND (jsonb_typeof(args->'self_approve_mode') IS DISTINCT FROM 'string' OR mode NOT IN ('sole','partial')))
 THEN RAISE EXCEPTION 'Invalid submission wire arguments' USING ERRCODE='22023'; END IF;
 FOREACH k IN ARRAY ARRAY['to_user_ids','cc_user_ids','item_ids','library_link_ids','staged_upload_ids'] LOOP
  IF jsonb_typeof(args->k) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Missing submission manifest' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(args->k) x WHERE jsonb_typeof(x) IS DISTINCT FROM 'string' OR length(x#>>'{}') NOT BETWEEN 1 AND 180)
  THEN RAISE EXCEPTION 'Invalid submission manifest identity' USING ERRCODE='22023'; END IF;
 END LOOP;
 IF mode IS NOT NULL AND (NOT (args->'to_user_ids' ? a::text) OR (mode='sole') IS DISTINCT FROM (jsonb_array_length(args->'to_user_ids')=1))
 THEN RAISE EXCEPTION 'Self approval mode does not match exact To set' USING ERRCODE='22023'; END IF;
 -- Same lock order as the underlying immutable request transaction.
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||a::text||':send_submit:'||req::text,0));
 PERFORM 1 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=r FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Draft unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver AND created_by=a FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Draft unavailable' USING ERRCODE='42501'; END IF;
 IF v.state='Draft' THEN
  d:=convay_private.studio_read_draft(p_tenant,r,ver);
 ELSE
  IF convay_private.studio_frozen_capacity(p_tenant,r,ver,a) IS NULL OR NOT EXISTS(SELECT 1 FROM convay_private.studio_requests z WHERE z.tenant_id=p_tenant AND z.root_id=r AND z.version_no=ver AND z.actor_id=a AND z.operation='send_submit' AND z.request_id=req)
  THEN RAISE EXCEPTION 'Exact original submission required' USING ERRCODE='42501'; END IF;
  SELECT content INTO STRICT d FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver;
 END IF;
 FOREACH k IN ARRAY ARRAY['item_ids','library_link_ids','staged_upload_ids'] LOOP
  SELECT COALESCE(jsonb_agg(x ORDER BY x COLLATE "C"),'[]') INTO got FROM jsonb_array_elements_text(args->k) x;
  SELECT COALESCE(jsonb_agg(x ORDER BY x COLLATE "C"),'[]') INTO expected FROM (
   SELECT e->>CASE k WHEN 'staged_upload_ids' THEN 'upload_id' ELSE 'id' END AS x
   FROM jsonb_array_elements(CASE k WHEN 'item_ids' THEN d->'items' WHEN 'library_link_ids' THEN d->'links' ELSE d->'staged_attachments' END) e
  ) ids;
  IF got IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Submission manifest changed: %',k USING ERRCODE='40001'; END IF;
 END LOOP;

 IF v.state IS DISTINCT FROM 'Draft' THEN RAISE EXCEPTION 'Draft render unavailable' USING ERRCODE='23514';END IF;
 PERFORM convay_private.studio_lock_tree(p_tenant,r,ver,exp);
 d:=convay_private.studio_read_draft(p_tenant,r,ver);root:=d->'root';meta:=root->'agenda_studio';
 PERFORM convay_private.studio_validate_progression(p_tenant,d);
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(d->'items') x WHERE x->>'confidentiality' NOT IN ('Public','Internal')) THEN RAISE EXCEPTION 'Classification mapping not certified' USING ERRCODE='23503'; END IF;
 rec:=convay_private.studio_validate_recipient_ids(p_tenant,NULLIF(root->>'governance_body_id',''),root->>'confidentiality',args->'to_user_ids',args->'cc_user_ids');
 cover:=convay_private.studio_validate_cover(jsonb_build_object('subject',args->'subject','message',args->'message'));
 IF NULLIF(cover->>'subject','') IS NULL OR cover->>'subject' IS DISTINCT FROM meta->>'subject' OR cover->>'message' IS DISTINCT FROM meta->>'message' OR
 (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(rec->'recipients_to') x) IS DISTINCT FROM
 (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(meta->'recipients_to') x) OR
 (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(rec->'recipients_cc') x) IS DISTINCT FROM
 (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(meta->'recipients_cc') x) THEN RAISE EXCEPTION 'Confirmed cover or recipients changed' USING ERRCODE='40001'; END IF;
 actual:=convay_private.studio_content_hash(root,d->'items',meta,d->'links',d->'staged_attachments');
 IF meta->'template_confirmed' IS DISTINCT FROM 'true'::jsonb OR meta->>'template_confirmed_revision' IS DISTINCT FROM v.revision::text OR meta->>'template_key' IS DISTINCT FROM args->>'template_key' OR
 meta->'template_revision' IS DISTINCT FROM args->'template_revision' OR actual IS DISTINCT FROM meta->>'template_confirmed_sha256' OR actual IS DISTINCT FROM args->>'content_sha256' THEN RAISE EXCEPTION 'Confirmed exact template/content required' USING ERRCODE='40001'; END IF;
 FOR p IN SELECT item_id,link_id FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver ORDER BY link_id LOOP
  PERFORM convay_private.studio_attachment_object(p_tenant,r,ver,p.item_id,p.link_id);
 END LOOP;

 SELECT * INTO config FROM convay_private.studio_render_certifications WHERE tenant_id=p_tenant AND locale=p_locale AND enabled FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Certified renderer unavailable' USING ERRCODE='23503';END IF;
 -- Use the same recipient metadata and exact pin metadata as the frozen snapshot.
 meta:=meta||jsonb_build_object('recipients_to',rec->'recipients_to','recipients_cc',rec->'recipients_cc','snapshots','[]'::jsonb,'comments','[]'::jsonb,'timeline','[]'::jsonb);
 d:=jsonb_set(d,'{root,agenda_studio}',meta,true);
 d:=jsonb_set(d,'{links}',COALESCE((SELECT jsonb_agg(x||jsonb_build_object('sha256',l.sha256,'file_name',l.file_name,'mime_type',l.mime_type,'bytes',l.bytes,
 'version_label',(SELECT 'v'||NULLIF(e.payload->>'version_number','') FROM public.convay_entity_records e WHERE e.entity_key='bms.docversions' AND e.record_id=l.document_version_id AND e.tenant_id=p_tenant)) ORDER BY l.item_id,l.display_order,l.link_id)
 FROM jsonb_array_elements(d->'links') x JOIN convay_private.studio_attachment_link l ON l.link_id::text=x->>'id' AND l.tenant_id=p_tenant AND l.root_id=r AND l.version_no=ver),'[]'),true);
 -- Resolve immutable display identities only for referenced, currently scoped
 -- users; never fetch live names in the private rendering browser.
 SELECT COALESCE(jsonb_object_agg(u.user_id::text,u.display_name),'{}'::jsonb) INTO names
 FROM public.user_profiles u JOIN convay_private.tenant_memberships m ON m.user_id=u.user_id AND m.tenant_id=p_tenant
 WHERE u.account_status='active' AND m.membership_state='active' AND m.revoked_at IS NULL
 AND u.user_id::text IN (SELECT x->>'owner_user_id' FROM (SELECT d->'root' x UNION ALL SELECT value FROM jsonb_array_elements(d->'items')) q
 UNION SELECT x->>'presenter_user_id' FROM (SELECT d->'root' x UNION ALL SELECT value FROM jsonb_array_elements(d->'items')) q);
 IF EXISTS(SELECT 1 FROM (SELECT d->'root' x UNION ALL SELECT value FROM jsonb_array_elements(d->'items')) q
 CROSS JOIN LATERAL (VALUES(x->>'owner_user_id'),(x->>'presenter_user_id')) ids(id)
 WHERE NULLIF(ids.id,'') IS NOT NULL AND NULLIF(names->>ids.id,'') IS NULL)
 THEN RAISE EXCEPTION 'Exact scoped render display identity unavailable' USING ERRCODE='23503';END IF;
 RETURN jsonb_build_object('tenant_id',p_tenant,'actor_id',a,'root_id',r,'version_no',ver,'revision',v.revision::text,'content',d,
 'presentation',jsonb_build_object('locale',p_locale,'renderer_revision',config.renderer_revision,'organization',config.organization,'assets',config.assets,'content_sha256',actual,'resolved_user_names',names));
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_prepare_render(uuid,jsonb,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.convay_agenda_submit_verified(p_actor uuid,p_request jsonb,p_locale text,p_stage text,p_render_sha256 text DEFAULT NULL,p_storage_version text DEFAULT NULL,p_bytes_b64 text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE old_sub text:=current_setting('request.jwt.claim.sub',true); old_claims text:=current_setting('request.jwt.claims',true);
 t uuid; req uuid; r text; ver int; h text; render jsonb; rh text; c convay_private.studio_submission_claims; result jsonb; bytes bytea; ah text; path text;
BEGIN
 IF p_actor IS NULL OR p_locale IS NULL OR p_locale NOT IN ('en','bn') OR p_stage IS NULL OR p_stage NOT IN ('resolve','commit')
 OR jsonb_typeof(p_request) IS DISTINCT FROM 'object' OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 THEN RAISE EXCEPTION 'Invalid trusted submission request' USING ERRCODE='22023';END IF;
 IF p_stage='resolve' AND (p_render_sha256 IS NOT NULL OR p_storage_version IS NOT NULL OR p_bytes_b64 IS NOT NULL)
 OR p_stage='commit' AND (p_render_sha256 IS NULL OR p_render_sha256 !~ '^[0-9a-f]{64}$' OR p_storage_version IS NULL OR length(p_storage_version) NOT BETWEEN 1 AND 180
 OR p_bytes_b64 IS NULL OR length(p_bytes_b64) NOT BETWEEN 4 AND 20971520 OR length(p_bytes_b64)%4<>0 OR p_bytes_b64 !~ '^[A-Za-z0-9+/]+={0,2}$')
 THEN RAISE EXCEPTION 'Invalid trusted artifact evidence' USING ERRCODE='22023';END IF;
 PERFORM set_config('request.jwt.claim.sub',p_actor::text,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated')::text,true);
 IF auth.uid() IS DISTINCT FROM p_actor THEN RAISE EXCEPTION 'Verified actor unavailable' USING ERRCODE='42501';END IF;
 t:=convay_private.studio_resolve_tenant_context('send_submit',p_request);
 r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;req:=(p_request->>'request_id')::uuid;
 h:=encode(sha256(convert_to(jsonb_build_object('request',p_request,'locale',p_locale)::text,'UTF8')),'hex');
 PERFORM pg_advisory_xact_lock(hashtextextended(t::text||':'||p_actor::text||':send_submit:'||req::text,0));
 SELECT * INTO c FROM convay_private.studio_submission_claims WHERE tenant_id=t AND actor_id=p_actor AND request_id=req FOR UPDATE;
 IF FOUND AND (c.input_sha256 IS DISTINCT FROM h OR c.root_id IS DISTINCT FROM r OR c.version_no IS DISTINCT FROM ver OR c.locale IS DISTINCT FROM p_locale) THEN RAISE EXCEPTION 'Submission request identity conflict' USING ERRCODE='40001';END IF;
 IF c.request_id IS NOT NULL AND EXISTS(SELECT 1 FROM convay_private.studio_requests z WHERE z.tenant_id=t AND z.actor_id=p_actor AND z.request_id=req AND z.operation='send_submit') THEN
  IF p_stage='commit' THEN
   IF p_render_sha256 IS DISTINCT FROM c.render_sha256 THEN RAISE EXCEPTION 'Render identity changed' USING ERRCODE='40001';END IF;
   -- A recovery commit must describe exactly the already committed artifact.
   -- Do not depend on mutable Storage availability for a receipt lookup.
   IF NOT EXISTS(SELECT 1 FROM convay_private.studio_snapshots z
    WHERE z.tenant_id=t AND z.root_id=r AND z.version_no=ver
      AND z.artifact_sha256=encode(sha256(decode(p_bytes_b64,'base64')),'hex')
      AND z.presentation->>'storage_version'=p_storage_version
      AND z.presentation->>'render_sha256'=c.render_sha256)
   THEN RAISE EXCEPTION 'Committed artifact evidence changed' USING ERRCODE='40001';END IF;
  END IF;
  result:=jsonb_build_object('receipt',convay_private.studio_dispatch_submit(t,p_request,NULL,NULL,NULL,NULL));
 ELSE
  IF NOT convay_private.studio_tenant_enabled(t) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase2_workflow_enabled AND phase2_submission_enabled)
  THEN RAISE EXCEPTION 'Trusted submission not activated' USING ERRCODE='42501';END IF;
  render:=convay_private.studio_prepare_render(t,p_request,p_locale);
  rh:=encode(sha256(convert_to(render::text,'UTF8')),'hex');
  IF c.request_id IS NOT NULL AND c.render_sha256 IS DISTINCT FROM rh THEN RAISE EXCEPTION 'Render source changed' USING ERRCODE='40001';END IF;
  IF p_stage='resolve' THEN
   INSERT INTO convay_private.studio_submission_claims(tenant_id,actor_id,request_id,root_id,version_no,locale,input_sha256,render_sha256)
   VALUES(t,p_actor,req,r,ver,p_locale,h,rh) ON CONFLICT DO NOTHING;
   result:=jsonb_build_object('claim',render||jsonb_build_object('render_sha256',rh));
  ELSE
   IF c.request_id IS NULL OR p_render_sha256 IS DISTINCT FROM rh THEN RAISE EXCEPTION 'Exact prepared render required' USING ERRCODE='40001';END IF;
   bytes:=decode(p_bytes_b64,'base64');ah:=encode(sha256(bytes),'hex');
   path:=t::text||'/'||encode(convert_to(r,'UTF8'),'hex')||'/'||ver::text||'/'||ah||'/print.pdf';
   result:=jsonb_build_object('receipt',convay_private.studio_dispatch_submit(t,p_request,(render->'presentation')||jsonb_build_object('artifact_sha256',ah,'render_sha256',rh),path,p_storage_version,bytes));
  END IF;
 END IF;
 PERFORM set_config('request.jwt.claim.sub',COALESCE(old_sub,''),true);
 PERFORM set_config('request.jwt.claims',COALESCE(old_claims,''),true);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_submit_verified(uuid,jsonb,text,text,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_submit_verified(uuid,jsonb,text,text,text,text,text) TO service_role;

-- The trusted submission transport must re-read the exact private Storage
-- version before and after byte verification. Browser actors cannot call this.
CREATE FUNCTION public.convay_agenda_submit_artifact_version(p_actor uuid,p_request jsonb,p_locale text,p_render_sha256 text,p_artifact_sha256 text,p_bytes bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE x jsonb; c jsonb; path text; o storage.objects;
BEGIN
 IF p_render_sha256 IS NULL OR p_render_sha256 !~ '^[0-9a-f]{64}$' OR p_artifact_sha256 IS NULL OR p_artifact_sha256 !~ '^[0-9a-f]{64}$'
 OR p_bytes IS NULL OR p_bytes NOT BETWEEN 1 AND 15728640 THEN RAISE EXCEPTION 'Invalid artifact identity' USING ERRCODE='22023';END IF;
 x:=public.convay_agenda_submit_verified(p_actor,p_request,p_locale,'resolve');
 IF x ? 'receipt' THEN
  RETURN x;
 END IF;
 c:=x->'claim';
 IF c->>'render_sha256' IS DISTINCT FROM p_render_sha256 THEN RAISE EXCEPTION 'Render claim changed' USING ERRCODE='40001';END IF;
 path:=(c->>'tenant_id')||'/'||encode(convert_to(c->>'root_id','UTF8'),'hex')||'/'||(c->>'version_no')||'/'||p_artifact_sha256||'/print.pdf';
 IF NOT EXISTS(SELECT 1 FROM storage.buckets b WHERE b.id='agenda-artifacts' AND NOT b.public FOR SHARE) THEN RAISE EXCEPTION 'Private artifact bucket unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO o FROM storage.objects WHERE bucket_id='agenda-artifacts' AND name=path FOR SHARE;
 IF NOT FOUND THEN RETURN jsonb_build_object('storage_version',NULL);END IF;
 IF NULLIF(o.version,'') IS NULL OR o.metadata->>'size' IS DISTINCT FROM p_bytes::text OR o.metadata->>'mimetype' IS DISTINCT FROM 'application/pdf'
 THEN RAISE EXCEPTION 'Artifact object metadata changed' USING ERRCODE='40001';END IF;
 RETURN jsonb_build_object('storage_version',o.version);
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_submit_artifact_version(uuid,jsonb,text,text,text,bigint) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_submit_artifact_version(uuid,jsonb,text,text,text,bigint) TO service_role;
