-- Align the existing agenda classification choices with the existing role,
-- governance membership and recipient rules in the editor. No new grants.
CREATE OR REPLACE FUNCTION convay_private.studio_effective_classification(p_content jsonb)
RETURNS text LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE root_conf text; item jsonb; rank int; item_rank int;
BEGIN
 IF jsonb_typeof(p_content->'root') IS DISTINCT FROM 'object'
 OR jsonb_typeof(p_content->'items') IS DISTINCT FROM 'array' THEN RETURN NULL; END IF;
 root_conf:=p_content->'root'->>'confidentiality';
 rank:=convay_private.studio_confidentiality_rank(root_conf);
 IF rank IS NULL THEN RETURN NULL; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(p_content->'items') LOOP
  item_rank:=convay_private.studio_confidentiality_rank(COALESCE(NULLIF(item->>'confidentiality',''),root_conf));
  IF item_rank IS NULL THEN RETURN NULL; END IF;
  rank:=greatest(rank,item_rank);
 END LOOP;
 RETURN CASE rank WHEN 1 THEN 'Public' WHEN 2 THEN 'Internal' WHEN 3 THEN 'Confidential' WHEN 4 THEN 'Strictly Confidential' END;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_effective_classification(jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.studio_recipient_eligible(
 p_tenant uuid,p_actor uuid,p_user uuid,p_body text,p_confidentiality text,p_kind text
) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE b jsonb; rank int; user_type text;
BEGIN
 rank:=convay_private.studio_confidentiality_rank(p_confidentiality);
 IF p_kind IS NULL OR p_kind NOT IN ('to','cc','maker','reader','governance') OR p_user IS NULL OR rank IS NULL
 OR NOT convay_private.studio_user_has_grant(p_tenant,p_user,CASE WHEN p_kind='to' THEN 'agd_approve' ELSE 'agd_view' END)
 THEN RETURN false; END IF;
 SELECT u.user_type INTO user_type FROM public.user_profiles u WHERE u.user_id=p_user AND u.account_status='active';
 IF NOT FOUND OR user_type='Service Account' THEN RETURN false; END IF;
 -- Match the editor: confidential To and strictly confidential CC exclude
 -- external participants. Strict CC also requires an existing review grant.
 IF (rank>=3 AND p_kind IN ('to','reader') AND user_type='External Participant')
 OR (rank=4 AND p_kind IN ('cc','governance') AND user_type='External Participant')
 OR (rank=4 AND p_kind='cc' AND NOT (
  convay_private.studio_user_has_grant(p_tenant,p_user,'agd_approve')
  OR convay_private.studio_user_has_grant(p_tenant,p_user,'agd_review')))
 THEN RETURN false; END IF;
 IF p_kind='to' AND p_user=p_actor AND NOT EXISTS(
  SELECT 1 FROM convay_private.tenant_memberships m WHERE m.tenant_id=p_tenant AND m.user_id=p_actor
   AND m.membership_role='tenant_admin' AND m.membership_state='active' AND m.revoked_at IS NULL
 ) THEN RETURN false; END IF;
 IF p_body IS NOT NULL THEN
  SELECT payload INTO b FROM public.convay_entity_records
   WHERE entity_key='bms.govbodies' AND tenant_id=p_tenant AND record_id=p_body AND payload->>'status'='Active';
  IF NOT FOUND OR NOT convay_private.studio_user_has_grant(p_tenant,p_actor,'gov_body_view') OR
   (SELECT count(*) FROM public.convay_entity_records m WHERE m.entity_key='bms.governance_memberships' AND m.tenant_id=p_tenant
     AND m.payload->>'user_id'=p_actor::text AND m.payload->>'status'='active'
     AND m.payload->>'gov_body_id'=COALESCE(NULLIF(b->>'body_id',''),p_body)
     AND convay_private.studio_membership_date(m.payload->>'start_date')<=current_date
     AND (NULLIF(m.payload->>'end_date','') IS NULL OR convay_private.studio_membership_date(m.payload->>'end_date')>=current_date))<>1
   OR (SELECT count(*) FROM public.convay_entity_records m WHERE m.entity_key='bms.governance_memberships' AND m.tenant_id=p_tenant
     AND m.payload->>'user_id'=p_user::text AND m.payload->>'status'='active'
     AND m.payload->>'gov_body_id'=COALESCE(NULLIF(b->>'body_id',''),p_body)
     AND convay_private.studio_membership_date(m.payload->>'start_date')<=current_date
     AND (NULLIF(m.payload->>'end_date','') IS NULL OR convay_private.studio_membership_date(m.payload->>'end_date')>=current_date))<>1
  THEN RETURN false; END IF;
 END IF;
 RETURN true;
END $$;


CREATE OR REPLACE FUNCTION convay_private.studio_validate_recipient_ids(
 p_tenant uuid,p_body text,p_confidentiality text,p_to jsonb,p_cc jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE v_actor uuid:=convay_private.studio_require_maker(p_tenant); e jsonb; k text; u uuid;
 v_to jsonb:='[]';v_cc jsonb:='[]';v_seen uuid[]:=ARRAY[]::uuid[]; n text;role_label text;
BEGIN
 IF jsonb_typeof(p_to) IS DISTINCT FROM 'array' OR jsonb_typeof(p_cc) IS DISTINCT FROM 'array' OR jsonb_array_length(p_to)=0 THEN
   RAISE EXCEPTION 'At least one To recipient required' USING ERRCODE='22023';
 END IF;
 IF convay_private.studio_confidentiality_rank(p_confidentiality) IS NULL THEN
   RAISE EXCEPTION 'Unknown confidentiality classification' USING ERRCODE='23503';
 END IF;
 FOR k,e IN SELECT 'to',value FROM jsonb_array_elements(p_to) UNION ALL SELECT 'cc',value FROM jsonb_array_elements(p_cc) LOOP
   IF jsonb_typeof(e) IS DISTINCT FROM 'string' OR e#>>'{}' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
     RAISE EXCEPTION 'Invalid recipient identity' USING ERRCODE='22023';
   END IF;
   u:=(e#>>'{}')::uuid;
   IF u=ANY(v_seen) THEN RAISE EXCEPTION 'Duplicate or overlapping recipients' USING ERRCODE='22023'; END IF;
   IF NOT convay_private.studio_recipient_eligible(p_tenant,v_actor,u,p_body,p_confidentiality,k) THEN
     RAISE EXCEPTION 'Recipient no longer eligible in this scope' USING ERRCODE='42501';
   END IF;
   SELECT p.display_name INTO n FROM public.user_profiles p WHERE p.user_id=u;
   SELECT string_agg(DISTINCT r.name,', ' ORDER BY r.name) INTO role_label FROM public.convay_user_roles ur JOIN public.convay_roles r ON r.id=ur.role_id WHERE ur.user_id=u AND r.status='Active';
   v_seen:=array_append(v_seen,u);
   IF k='to' THEN v_to:=v_to||jsonb_build_array(jsonb_build_object('user_id',u,'name',n,'role',COALESCE(role_label,''),'kind',k));
   ELSE v_cc:=v_cc||jsonb_build_array(jsonb_build_object('user_id',u,'name',n,'role',COALESCE(role_label,''),'kind',k)); END IF;
 END LOOP;
 RETURN jsonb_build_object('recipients_to',v_to,'recipients_cc',v_cc,'provisional',p_body IS NULL);
END $$;

CREATE OR REPLACE FUNCTION convay_private.studio_search_recipients(
 p_tenant uuid,p_body text,p_confidentiality text,p_kind text,p_query text,p_cursor uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=convay_private.studio_require_maker(p_tenant);rows jsonb;more boolean;next_cursor text;
BEGIN
 IF p_kind IS NULL OR p_kind NOT IN ('to','cc','governance') OR length(COALESCE(p_query,''))>250 THEN RAISE EXCEPTION 'Invalid recipient query' USING ERRCODE='22023'; END IF;
 IF convay_private.studio_confidentiality_rank(p_confidentiality) IS NULL THEN RAISE EXCEPTION 'Unknown confidentiality classification' USING ERRCODE='23503'; END IF;
 IF p_body IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.convay_entity_records b WHERE b.entity_key='bms.govbodies' AND b.tenant_id=p_tenant AND b.record_id=p_body AND b.payload->>'status'='Active') THEN
   RAISE EXCEPTION 'Governance body unavailable' USING ERRCODE='42501';
 END IF;
 WITH allowed AS (
  SELECT p.user_id,p.display_name,
   COALESCE((SELECT string_agg(DISTINCT r.name,', ' ORDER BY r.name) FROM public.convay_user_roles ur JOIN public.convay_roles r ON r.id=ur.role_id WHERE ur.user_id=p.user_id AND r.status='Active'),'') role
   FROM public.user_profiles p
   WHERE (p_cursor IS NULL OR p.user_id>p_cursor) AND p.account_status='active'
     AND (COALESCE(p_query,'')='' OR position(lower(p_query) in lower(COALESCE(p.display_name,'')))>0)
     AND convay_private.studio_recipient_eligible(p_tenant,actor,p.user_id,p_body,p_confidentiality,p_kind)
   ORDER BY p.user_id LIMIT 51
 ), first_page AS (SELECT * FROM allowed ORDER BY user_id LIMIT 50)
 SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('user_id',user_id,'name',display_name,'role',role,'kind',p_kind) ORDER BY user_id) FROM first_page),'[]'),
  (SELECT count(*)>50 FROM allowed),(SELECT user_id::text FROM first_page ORDER BY user_id DESC LIMIT 1)
 INTO rows,more,next_cursor;
 RETURN jsonb_build_object('recipients',rows,'cursor',CASE WHEN more THEN next_cursor ELSE NULL END,'provisional',p_body IS NULL);
END $$;

CREATE OR REPLACE FUNCTION convay_private.studio_frozen_capacity(p_tenant uuid,p_root text,p_version int,p_user uuid)
RETURNS text LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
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
 IF body_id IS NULL OR conf IS NULL OR NOT convay_private.studio_recipient_eligible(p_tenant,p_user,p_user,body_id,conf,eligibility)
 THEN RETURN NULL; END IF;
 RETURN k;
END $$;

CREATE OR REPLACE FUNCTION convay_private.studio_prepare_render(p_tenant uuid,p_request jsonb,p_locale text) RETURNS jsonb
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
 IF convay_private.studio_effective_classification(d) IS NULL THEN RAISE EXCEPTION 'Unknown confidentiality classification' USING ERRCODE='22023'; END IF;
 rec:=convay_private.studio_validate_recipient_ids(p_tenant,NULLIF(root->>'governance_body_id',''),convay_private.studio_effective_classification(d),args->'to_user_ids',args->'cc_user_ids');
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

CREATE OR REPLACE FUNCTION convay_private.studio_submit_review(p_tenant uuid,p_root text,p_version int,p_request_id uuid,p_expected jsonb,p_args jsonb,p_presentation jsonb,p_artifact_path text,p_storage_version text,p_artifact_bytes bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=convay_private.studio_require_maker(p_tenant); v convay_private.studio_versions; prior convay_private.studio_requests; d jsonb; root jsonb; meta jsonb; rec jsonb; cover jsonb; h text; actual text; artifact_hash text; expected_path text; p record; ev uuid; vote jsonb; o jsonb; u jsonb; k text;
BEGIN
 IF p_request_id IS NULL OR jsonb_typeof(p_args) IS DISTINCT FROM 'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_args) AS arg_keys(key) WHERE arg_keys.key NOT IN ('to_user_ids','cc_user_ids','subject','message','template_key','template_revision','content_sha256','self_approve'))
 OR jsonb_typeof(p_args->'self_approve') IS DISTINCT FROM 'boolean' OR jsonb_typeof(p_args->'template_key') IS DISTINCT FROM 'string'
 OR p_args->'template_revision' IS DISTINCT FROM '1'::jsonb OR jsonb_typeof(p_args->'content_sha256') IS DISTINCT FROM 'string' OR p_args->>'content_sha256' !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Invalid submission envelope' USING ERRCODE='22023'; END IF;
 PERFORM convay_private.studio_parse_revision(p_expected);
 h:=encode(sha256(convert_to(jsonb_build_object('root_id',p_root,'version_no',p_version,'expected_revision',p_expected,'args',p_args)::text,'UTF8')),'hex');
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||a::text||':send_submit:'||p_request_id::text,0));
 PERFORM 1 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=p_root FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Draft unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND created_by=a FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Draft unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO prior FROM convay_private.studio_requests WHERE tenant_id=p_tenant AND actor_id=a AND operation='send_submit' AND request_id=p_request_id;
 IF FOUND THEN
  IF prior.root_id IS DISTINCT FROM p_root OR prior.version_no IS DISTINCT FROM p_version OR prior.input_hash<>h THEN RAISE EXCEPTION 'Request identity conflict' USING ERRCODE='40001'; END IF;
  IF convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,a) IS NULL THEN RAISE EXCEPTION 'Frozen version unavailable' USING ERRCODE='42501'; END IF;
  RETURN prior.result;
 END IF;
 PERFORM convay_private.studio_lock_tree(p_tenant,p_root,p_version,p_expected);
 d:=convay_private.studio_read_draft(p_tenant,p_root,p_version);root:=d->'root';meta:=root->'agenda_studio';
 PERFORM convay_private.studio_validate_progression(p_tenant,d);
 IF convay_private.studio_effective_classification(d) IS NULL THEN RAISE EXCEPTION 'Unknown confidentiality classification' USING ERRCODE='22023'; END IF;
 rec:=convay_private.studio_validate_recipient_ids(p_tenant,NULLIF(root->>'governance_body_id',''),convay_private.studio_effective_classification(d),p_args->'to_user_ids',p_args->'cc_user_ids');
 cover:=convay_private.studio_validate_cover(jsonb_build_object('subject',p_args->'subject','message',p_args->'message'));
 IF NULLIF(cover->>'subject','') IS NULL OR cover->>'subject' IS DISTINCT FROM meta->>'subject' OR cover->>'message' IS DISTINCT FROM meta->>'message' OR
 (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(rec->'recipients_to') x) IS DISTINCT FROM
 (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(meta->'recipients_to') x) OR
 (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(rec->'recipients_cc') x) IS DISTINCT FROM
 (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(meta->'recipients_cc') x) THEN RAISE EXCEPTION 'Confirmed cover or recipients changed' USING ERRCODE='40001'; END IF;
 actual:=convay_private.studio_content_hash(root,d->'items',meta,d->'links',d->'staged_attachments');
 IF meta->'template_confirmed' IS DISTINCT FROM 'true'::jsonb OR meta->>'template_confirmed_revision' IS DISTINCT FROM v.revision::text OR meta->>'template_key' IS DISTINCT FROM p_args->>'template_key' OR
 meta->'template_revision' IS DISTINCT FROM p_args->'template_revision' OR actual IS DISTINCT FROM meta->>'template_confirmed_sha256' OR actual IS DISTINCT FROM p_args->>'content_sha256' THEN RAISE EXCEPTION 'Confirmed exact template/content required' USING ERRCODE='40001'; END IF;
 FOR p IN SELECT item_id,link_id FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version ORDER BY link_id LOOP
  PERFORM convay_private.studio_attachment_object(p_tenant,p_root,p_version,p.item_id,p.link_id);
 END LOOP;
 IF jsonb_typeof(p_presentation) IS DISTINCT FROM 'object' OR p_presentation->>'content_sha256' IS DISTINCT FROM actual OR COALESCE(p_presentation->>'locale','') NOT IN ('en','bn')
 OR NULLIF(p_presentation->>'renderer_revision','') IS NULL OR jsonb_typeof(p_presentation->'organization') IS DISTINCT FROM 'object' OR jsonb_typeof(p_presentation->'assets') IS DISTINCT FROM 'object'
 OR p_artifact_bytes IS NULL OR p_storage_version IS NULL OR p_storage_version='' THEN RAISE EXCEPTION 'Trusted immutable printable artifact required' USING ERRCODE='23503'; END IF;
 artifact_hash:=encode(sha256(p_artifact_bytes),'hex');
 expected_path:=p_tenant::text||'/'||encode(convert_to(p_root,'UTF8'),'hex')||'/'||p_version::text||'/'||artifact_hash||'/print.pdf';
 IF p_artifact_path IS DISTINCT FROM expected_path OR p_presentation->>'artifact_sha256' IS DISTINCT FROM artifact_hash OR NOT EXISTS(
 SELECT 1 FROM storage.objects so JOIN storage.buckets sb ON sb.id=so.bucket_id AND NOT sb.public WHERE so.bucket_id='agenda-artifacts' AND so.name=expected_path
 AND so.version=p_storage_version AND so.metadata->>'size'=octet_length(p_artifact_bytes)::text AND so.metadata->>'mimetype'='application/pdf' FOR SHARE OF so,sb) THEN RAISE EXCEPTION 'Exact private printable object unavailable' USING ERRCODE='23503'; END IF;
 PERFORM convay_private.studio_verify_file_bytes(p_artifact_bytes,'print.pdf','application/pdf',octet_length(p_artifact_bytes),artifact_hash);
 meta:=meta||jsonb_build_object('recipients_to',rec->'recipients_to','recipients_cc',rec->'recipients_cc','snapshots','[]'::jsonb,'comments','[]'::jsonb,'timeline','[]'::jsonb);
 d:=jsonb_set(d,'{root,agenda_studio}',meta,true);
 -- Include immutable Library pin checksums without exposing provider paths.
 d:=jsonb_set(d,'{links}',COALESCE((SELECT jsonb_agg(x||jsonb_build_object('sha256',l.sha256,'file_name',l.file_name,'mime_type',l.mime_type,'bytes',l.bytes) ORDER BY l.item_id,l.display_order,l.link_id)
 FROM jsonb_array_elements(d->'links') x JOIN convay_private.studio_attachment_link l ON l.link_id::text=x->>'id' AND l.tenant_id=p_tenant AND l.root_id=p_root AND l.version_no=p_version),'[]'),true);
 INSERT INTO convay_private.studio_snapshots(tenant_id,root_id,version_no,frozen_by,content,template_key,template_revision,presentation,artifact_path,artifact_sha256,content_sha256)
 VALUES(p_tenant,p_root,p_version,a,d,meta->>'template_key',1,p_presentation||jsonb_build_object('storage_version',p_storage_version),expected_path,artifact_hash,actual);
 FOR k,u IN SELECT 'to',value FROM jsonb_array_elements(rec->'recipients_to') UNION ALL SELECT 'cc',value FROM jsonb_array_elements(rec->'recipients_cc') LOOP
  INSERT INTO convay_private.studio_recipients(tenant_id,root_id,version_no,user_id,kind,metadata) VALUES(p_tenant,p_root,p_version,(u->>'user_id')::uuid,k,u);
 END LOOP;
 PERFORM convay_private.studio_review_transition(p_tenant,p_root,p_version,'Draft','Pending Approval','submit');
 UPDATE convay_private.studio_versions SET state='Pending Approval',revision=revision+1 WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version RETURNING * INTO v;
 INSERT INTO convay_private.studio_events(tenant_id,root_id,version_no,actor_id,action,data) VALUES(p_tenant,p_root,p_version,a,'send_submit',jsonb_build_object('status_to','Pending Approval','revision',v.revision::text,'content_sha256',actual)) RETURNING event_id INTO ev;
 INSERT INTO convay_private.studio_notification_outbox(event_id,recipient_id) SELECT ev,r.user_id FROM convay_private.studio_recipients r WHERE r.tenant_id=p_tenant AND r.root_id=p_root AND r.version_no=p_version;
 IF (p_args->>'self_approve')::boolean THEN vote:=convay_private.studio_apply_review_vote(p_tenant,p_root,p_version,'approved',NULL,NULL); END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 o:=jsonb_build_object('ok',true,'committed',true,'outcome','committed','operation','send_submit','request_id',p_request_id,'tenant_id',p_tenant,'actor_id',a,'root_id',p_root,'version_no',p_version,'status',v.state,'revision',v.revision::text,'server_time',statement_timestamp(),'data',convay_private.studio_read_frozen_version(p_tenant,p_root,p_version)||jsonb_build_object('self_approval',vote));
 INSERT INTO convay_private.studio_requests(tenant_id,actor_id,operation,request_id,root_id,version_no,input_hash,result) VALUES(p_tenant,a,'send_submit',p_request_id,p_root,p_version,h,o);
 RETURN o;
END $$;

CREATE OR REPLACE FUNCTION convay_private.studio_dispatch_revision(p_tenant uuid,p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=convay_private.studio_require_maker(p_tenant); r text; ver int; req uuid; args jsonb; v convay_private.studio_versions; sn convay_private.studio_snapshots;
 prior convay_private.studio_requests; e public.convay_entity_records; op text; exp bigint; hash text; actor_name text; reason text; payload_next jsonb; meta jsonb; frozen jsonb;
 o jsonb; n int; next_ver int; target bigint; root_rev bigint; pin record; h jsonb; rec jsonb; saved jsonb;
BEGIN
 IF p_operation IS NULL OR p_operation NOT IN ('version_create','version_reopen','result') OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$' OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Invalid revision envelope' USING ERRCODE='22023'; END IF;
 IF p_request->>'tenant_id' IS NOT NULL AND p_request->>'tenant_id' IS DISTINCT FROM p_tenant::text THEN RAISE EXCEPTION 'Authorized revision scope required' USING ERRCODE='42501'; END IF;
 r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;req:=(p_request->>'request_id')::uuid;args:=p_request->'args';
 op:=CASE WHEN p_operation='result' THEN args->>'expected_operation' ELSE p_operation END;
 IF op IS NULL OR op NOT IN ('version_create','version_reopen') THEN RAISE EXCEPTION 'Exact revision operation required' USING ERRCODE='22023'; END IF;
 IF convay_private.studio_frozen_capacity(p_tenant,r,ver,a) IS DISTINCT FROM 'maker' THEN RAISE EXCEPTION 'Authorized source maker required' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||a::text||':'||op||':'||req::text,0));
 SELECT * INTO prior FROM convay_private.studio_requests WHERE tenant_id=p_tenant AND actor_id=a AND operation=op AND request_id=req;
 IF p_operation='result' THEN
  IF p_request->>'expected_revision' IS NOT NULL OR EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('lookup_request_id','expected_operation','expected_version_no'))
   OR args->>'lookup_request_id' IS DISTINCT FROM req::text OR (args ? 'expected_version_no' AND args->'expected_version_no' IS DISTINCT FROM to_jsonb(ver))
  THEN RAISE EXCEPTION 'Exact source receipt required' USING ERRCODE='22023';END IF;
  IF prior.request_id IS NULL THEN RETURN jsonb_build_object('ok',false,'code','UNKNOWN_COMMIT','status','unknown','outcome','unknown','request_id',req,'operation',op,'root_id',r,'version_no',ver,'retryable',true); END IF;
 ELSE
  exp:=convay_private.studio_parse_revision(p_request->'expected_revision');
  IF args->'from_version' IS DISTINCT FROM to_jsonb(ver) THEN RAISE EXCEPTION 'Exact source version required' USING ERRCODE='22023'; END IF;
  IF op='version_create' THEN
   IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('from_version','from_status','target_status'))
   OR args->>'from_status' NOT IN ('Approved','Rejected','Revision Requested') OR args->>'target_status' IS DISTINCT FROM (CASE WHEN args->>'from_status'='Revision Requested' THEN 'Revision Requested' ELSE 'Reopened' END)
   THEN RAISE EXCEPTION 'Invalid revision transition' USING ERRCODE='22023'; END IF;
  ELSE
   IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('from_version','reason')) OR jsonb_typeof(args->'reason') IS DISTINCT FROM 'string'
   OR length(convay_private.studio_js_trim(args->>'reason'))>4000 THEN RAISE EXCEPTION 'Invalid reopen reason' USING ERRCODE='22023';END IF;
   reason:=convay_private.studio_js_trim(args->>'reason');
  END IF;
  hash:=encode(sha256(convert_to(p_request::text,'UTF8')),'hex');
 END IF;
 IF prior.request_id IS NOT NULL THEN
  IF prior.root_id IS DISTINCT FROM r OR prior.version_no IS DISTINCT FROM ver OR (p_operation<>'result' AND prior.input_hash IS DISTINCT FROM hash)
   THEN RAISE EXCEPTION 'Revision receipt identity conflict' USING ERRCODE='40001'; END IF;
  RETURN prior.result||jsonb_build_object('status','committed','draft_status','Draft');
 END IF;
 PERFORM 1 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=r FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Current registry unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver FOR UPDATE;
 IF v.revision IS DISTINCT FROM exp THEN RAISE EXCEPTION 'Source revision conflict' USING ERRCODE='40001'; END IF;
 IF v.created_by IS DISTINCT FROM a OR v.archived_at IS NOT NULL OR v.state NOT IN ('Approved','Rejected','Revision Requested')
 OR (op='version_create' AND args->>'from_status' IS DISTINCT FROM v.state)
 OR EXISTS(SELECT 1 FROM convay_private.studio_versions z WHERE z.tenant_id=p_tenant AND z.root_id=r AND z.version_no>ver)
 THEN RAISE EXCEPTION 'Current terminal source with no newer draft required' USING ERRCODE='23514'; END IF;
 IF v.state='Approved' AND NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_approve') THEN RAISE EXCEPTION 'Existing reopen authority required' USING ERRCODE='42501'; END IF;
 PERFORM convay_private.studio_project_frozen_snapshot(p_tenant,r,ver);
 SELECT * INTO STRICT sn FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver;
 PERFORM 1 FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r ORDER BY x.record_id COLLATE "C" FOR UPDATE;
 SELECT count(*) INTO n FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r;
 IF n<>1+jsonb_array_length(sn.content->'items') OR EXISTS(SELECT 1 FROM public.convay_entity_records z WHERE z.entity_key='bms.meetingAgendaLinks' AND z.payload->>'agenda_id' IN
 (SELECT x.record_id FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r))
 THEN RAISE EXCEPTION 'Bound agenda or inconsistent source tree' USING ERRCODE='23514'; END IF;
 SELECT display_name INTO actor_name FROM public.user_profiles WHERE user_id=a AND account_status='active';
 IF actor_name IS NULL THEN RAISE EXCEPTION 'Current maker required' USING ERRCODE='42501';END IF;
 next_ver:=ver+1;
 INSERT INTO convay_private.studio_versions(tenant_id,root_id,version_no,base_version,state,created_by,revision) VALUES(p_tenant,r,next_ver,ver,'Draft',a,v.revision+1);
 meta:=sn.content->'root'->'agenda_studio';
 -- Revalidate exact frozen recipients under current authorization; never
 -- silently replace a revoked checker or copy a changed Library pin.
 rec:=convay_private.studio_validate_recipient_ids(p_tenant,NULLIF(sn.content->'root'->>'governance_body_id',''),convay_private.studio_effective_classification(sn.content),
 (SELECT COALESCE(jsonb_agg(x->>'user_id'),'[]') FROM jsonb_array_elements(meta->'recipients_to') x),
 (SELECT COALESCE(jsonb_agg(x->>'user_id'),'[]') FROM jsonb_array_elements(meta->'recipients_cc') x));
 meta:=convay_private.studio_clear_template(meta||jsonb_build_object('business_version',next_ver,'round_version',next_ver,'round_decisions','[]'::jsonb,
 'recipients_to',rec->'recipients_to','recipients_cc',rec->'recipients_cc','snapshots','[]'::jsonb,'comments','[]'::jsonb,'timeline','[]'::jsonb,'staged_attachments','[]'::jsonb,
 'approved_version',NULL,'lifecycle_reopened',op='version_reopen' OR v.state<>'Revision Requested'));
 FOR e IN SELECT x.* FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r ORDER BY (x.payload->>'agenda_level')::int DESC,x.record_id COLLATE "C" LOOP
  frozen:=CASE WHEN e.record_id=r THEN sn.content->'root' ELSE (SELECT x FROM jsonb_array_elements(sn.content->'items') x WHERE x->>'id'=e.record_id) END;
  IF frozen IS NULL OR e.created_by IS DISTINCT FROM a OR e.payload->>'studio_version_no' IS DISTINCT FROM ver::text OR e.payload->>'approval_status' IS DISTINCT FROM v.state OR NULLIF(e.payload->>'meeting_id','') IS NOT NULL OR NULLIF(e.payload->>'archived_at','') IS NOT NULL
   OR convay_private.studio_hash_row(e.payload) IS DISTINCT FROM convay_private.studio_hash_row(frozen)
  THEN RAISE EXCEPTION 'Source registry differs from frozen version' USING ERRCODE='23514'; END IF;
  h:=COALESCE(e.payload->'approval_history','[]');
  IF jsonb_typeof(h)<>'array' THEN RAISE EXCEPTION 'Invalid approval history' USING ERRCODE='23514';END IF;
  payload_next:=e.payload||jsonb_build_object('studio_version_no',next_ver,'approval_status','Draft','meeting_readiness','In Review','updated_at',statement_timestamp(),'updated_by',actor_name,
   'approval_history',h||jsonb_build_array(jsonb_build_object('status','Draft','prev_status',v.state,'action','new_version_draft','actor',actor_name,'actor_id',a,'at',statement_timestamp(),'reason',reason)));
  IF e.record_id=r THEN payload_next:=payload_next||jsonb_build_object('agenda_studio',meta);END IF;
  target:=CASE WHEN e.record_id=r THEN greatest(e.revision+1,v.revision+1) ELSE e.revision+1 END;
  INSERT INTO convay_private.studio_revision_write_authority VALUES(txid_current(),pg_backend_pid(),a,p_tenant,r,ver,e.record_id,e.revision,target,encode(sha256(convert_to(payload_next::text,'UTF8')),'hex'));
  UPDATE public.convay_entity_records SET payload=payload_next WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=e.record_id AND revision=e.revision;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM convay_private.studio_revision_write_authority z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid()) THEN RAISE EXCEPTION 'Revision authority not consumed' USING ERRCODE='40001'; END IF;
  IF e.record_id=r THEN root_rev:=target;END IF;
 END LOOP;
 UPDATE convay_private.studio_versions SET revision=root_rev WHERE tenant_id=p_tenant AND root_id=r AND version_no=next_ver;
 IF (SELECT count(*) FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver)<>jsonb_array_length(sn.content->'links')+jsonb_array_length(sn.content->'staged_attachments')
 THEN RAISE EXCEPTION 'Frozen attachment associations diverged' USING ERRCODE='23514';END IF;
 INSERT INTO convay_private.studio_attachment_link(tenant_id,root_id,version_no,item_id,origin,upload_id,document_id,document_version_id,library_storage_path,library_storage_version,display_order,sha256,file_name,mime_type,bytes)
 SELECT tenant_id,root_id,next_ver,item_id,origin,upload_id,document_id,document_version_id,library_storage_path,library_storage_version,display_order,sha256,file_name,mime_type,bytes
 FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver;
 FOR pin IN SELECT item_id,link_id FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=r AND version_no=next_ver ORDER BY link_id LOOP
  PERFORM convay_private.studio_attachment_object(p_tenant,r,next_ver,pin.item_id,pin.link_id);
 END LOOP;
 saved:=convay_private.studio_read_draft(p_tenant,r,next_ver);
 o:=jsonb_build_object('ok',true,'committed',true,'outcome','committed','status','Draft','request_id',req,'operation',op,'tenant_id',p_tenant,'actor_id',a,'root_id',r,'version_no',ver,'revision',root_rev::text,'server_time',statement_timestamp(),
 'data',saved||jsonb_build_object('version_no',next_ver,'base_version_no',ver,'approval_status',saved->'root'->>'approval_status','committed',true));
 INSERT INTO convay_private.studio_requests(tenant_id,actor_id,operation,request_id,root_id,version_no,input_hash,result) VALUES(p_tenant,a,op,req,r,ver,hash,o);
 INSERT INTO convay_private.studio_events(tenant_id,root_id,version_no,actor_id,action,data) VALUES(p_tenant,r,next_ver,a,op,jsonb_build_object('request_id',req,'base_version_no',ver,'status_from',v.state,'status_to','Draft','reason',reason));
 RETURN o||jsonb_build_object('status','committed','draft_status','Draft');
END $$;

CREATE OR REPLACE FUNCTION convay_private.studio_publication_claim(p_tenant uuid,p_upload uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE p convay_private.studio_publications; v convay_private.studio_versions; s convay_private.studio_snapshots; u convay_private.studio_uploads;
 policy convay_private.studio_publication_policy; candidate uuid; owner uuid; owner_name text; conf text; rank int; pins jsonb; viewers jsonb; dest text; to_count int; ok_count int;
BEGIN
 IF NOT convay_private.studio_tenant_enabled(p_tenant) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase2_workflow_enabled AND phase2_publication_enabled) THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO policy FROM convay_private.studio_publication_policy WHERE tenant_id=p_tenant AND enabled FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Existing Library policy not certified' USING ERRCODE='23503';END IF;
 SELECT * INTO p FROM convay_private.studio_publications WHERE tenant_id=p_tenant AND upload_id=p_upload FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Approved publication unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p.root_id AND version_no=p.version_no FOR SHARE;
 SELECT * INTO STRICT s FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p.root_id AND version_no=p.version_no FOR SHARE;
 SELECT * INTO STRICT u FROM convay_private.studio_uploads WHERE tenant_id=p_tenant AND upload_id=p_upload AND root_id=p.root_id FOR SHARE;
 SELECT count(*),count(*) FILTER(WHERE d.decision='approved') INTO to_count,ok_count FROM convay_private.studio_recipients r LEFT JOIN convay_private.studio_decisions d ON d.tenant_id=r.tenant_id AND d.root_id=r.root_id AND d.version_no=r.version_no AND d.user_id=r.user_id WHERE r.tenant_id=p_tenant AND r.root_id=p.root_id AND r.version_no=p.version_no AND r.kind='to';
 IF v.state IS DISTINCT FROM 'Approved' OR v.archived_at IS NOT NULL OR to_count<1 OR to_count<>ok_count OR u.state IS DISTINCT FROM 'verified'
 OR s.content_sha256 IS DISTINCT FROM convay_private.studio_content_hash(s.content->'root',s.content->'items',s.content->'root'->'agenda_studio',s.content->'links',s.content->'staged_attachments')
 THEN RAISE EXCEPTION 'Approved immutable publication unavailable' USING ERRCODE='23514';END IF;
 SELECT jsonb_agg(x ORDER BY x->>'agenda_id',x->>'id') INTO pins FROM jsonb_array_elements(s.content->'staged_attachments') x WHERE x->>'upload_id'=p_upload::text;
 IF pins IS NULL OR EXISTS(SELECT 1 FROM jsonb_array_elements(pins) x WHERE x->>'sha256' IS DISTINCT FROM u.sha256 OR x->>'file_name' IS DISTINCT FROM u.file_name OR x->>'mime_type' IS DISTINCT FROM u.mime_type OR x->>'bytes' IS DISTINCT FROM u.bytes::text)
 THEN RAISE EXCEPTION 'Approved attachment pins differ' USING ERRCODE='23514';END IF;
 SELECT max(convay_private.studio_confidentiality_rank(x->>'confidentiality')) INTO rank FROM (SELECT s.content->'root' x UNION ALL SELECT value FROM jsonb_array_elements(s.content->'items') WHERE value->>'id' IN (SELECT y->>'agenda_id' FROM jsonb_array_elements(pins) y)) rows;
 -- Preserve the highest classification of every pinned item.
 conf:=CASE rank WHEN 1 THEN 'Public' WHEN 2 THEN 'Internal' WHEN 3 THEN 'Confidential' WHEN 4 THEN 'Strictly Confidential' END;
 IF conf IS NULL THEN RAISE EXCEPTION 'Unknown confidentiality classification' USING ERRCODE='22023';END IF;
 IF NOT EXISTS(SELECT 1 FROM storage.objects o JOIN storage.buckets b ON b.id=o.bucket_id AND NOT b.public WHERE o.bucket_id='agenda-staging' AND o.name=u.storage_path AND o.version=u.storage_version AND o.metadata->>'size'=u.bytes::text AND o.metadata->>'mimetype'=u.mime_type FOR SHARE OF o,b)
 OR NOT EXISTS(SELECT 1 FROM storage.buckets b WHERE b.id='convay-documents' AND NOT b.public AND b.file_size_limit>=u.bytes FOR SHARE)
 THEN RAISE EXCEPTION 'Exact private source or destination unavailable' USING ERRCODE='23503';END IF;
 IF s.content->'root'->>'owner_user_id' ~* '^[0-9a-f-]{36}$' THEN candidate:=(s.content->'root'->>'owner_user_id')::uuid;END IF;
 owner:=CASE WHEN convay_private.studio_publication_owner_allowed(p_tenant,p.root_id,p.version_no,candidate) THEN candidate WHEN convay_private.studio_publication_owner_allowed(p_tenant,p.root_id,p.version_no,v.created_by) THEN v.created_by END;
 IF owner IS NULL THEN RAISE EXCEPTION 'No existing authorized Library owner' USING ERRCODE='42501';END IF;
 SELECT display_name INTO STRICT owner_name FROM public.user_profiles WHERE user_id=owner AND account_status='active';
 -- Always include the owner grant. Existing unshared non-sensitive documents
 -- otherwise have tenant-wide access. Only currently eligible frozen users
 -- with existing doc_view can receive a view grant; no invented permissions.
 SELECT COALESCE(jsonb_agg(x ORDER BY x),'[]') INTO viewers FROM (
  SELECT owner x UNION SELECT r.user_id FROM convay_private.studio_recipients r
  WHERE r.tenant_id=p_tenant AND r.root_id=p.root_id AND r.version_no=p.version_no AND convay_private.studio_frozen_capacity(p_tenant,p.root_id,p.version_no,r.user_id) IS NOT NULL AND convay_private.studio_user_has_grant(p_tenant,r.user_id,'doc_view')
 ) members;
 dest:=p.document_id||'/'||p.document_version_id||'/original/'||p_upload::text;
 RETURN jsonb_build_object('tenant_id',p_tenant,'upload_id',p_upload,'root_id',p.root_id,'version_no',p.version_no,'owner_user_id',owner,'owner_name',owner_name,
 'document_id',p.document_id,'document_version_id',p.document_version_id,'doc_type',policy.doc_type,'folder_id',NULL,'confidentiality',conf,'viewers',viewers,
 'source_bucket','agenda-staging','source_path',u.storage_path,'source_version',u.storage_version,'destination_bucket','convay-documents','destination_path',dest,'sha256',u.sha256,'bytes',u.bytes,'file_name',u.file_name,'mime_type',u.mime_type,'pins',pins);
END $$;

CREATE OR REPLACE FUNCTION convay_private.studio_save_batch(p_tenant uuid, p_root text, p_version integer, p_expected jsonb, p_items jsonb, p_cover jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE tree jsonb; root jsonb; actor uuid:=convay_private.studio_require_maker(p_tenant); nodes jsonb:='{}'; patches jsonb:='{}'; row_data jsonb; q jsonb; id text; oldrev bigint; rev bigint; patch jsonb; meta jsonb; body_id text; conf text; body_name text; u text; k text;
BEGIN
 tree:=convay_private.studio_lock_tree(p_tenant,p_root,p_version,p_expected);
 IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Expected item patches' USING ERRCODE='22023'; END IF;
 FOR q IN SELECT value FROM jsonb_array_elements(p_items) LOOP
  IF jsonb_typeof(q) IS DISTINCT FROM 'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(q) x WHERE x NOT IN('item_id','expected_revision','field_patch')) OR jsonb_typeof(q->'item_id') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Invalid item patch envelope' USING ERRCODE='22023'; END IF;
  id:=q->>'item_id';
  IF patches ? id THEN RAISE EXCEPTION 'Duplicate item patch' USING ERRCODE='22023'; END IF;
  SELECT x INTO row_data FROM jsonb_array_elements(tree) x WHERE x->>'id'=id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown scoped item' USING ERRCODE='42501'; END IF;
  IF convay_private.studio_parse_revision(q->'expected_revision')<>(row_data->>'revision')::bigint THEN RAISE EXCEPTION 'Item revision conflict' USING ERRCODE='40001'; END IF;
  patches:=patches||jsonb_build_object(id,q->'field_patch');
 END LOOP;
 SELECT payload INTO root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=p_root;
 IF patches ? p_root THEN
  patch:=convay_private.studio_validate_field_patch(patches->p_root,1,root->>'confidentiality');
  IF patch ? 'description' THEN patch:=jsonb_set(patch,'{description}',to_jsonb(convay_private.studio_sanitize_rich_text(patch->>'description'))); END IF;
  root:=root||patch;
 END IF;
 body_id:=NULLIF(root->>'governance_body_id','');conf:=root->>'confidentiality';
 IF convay_private.studio_confidentiality_rank(conf) IS NULL THEN RAISE EXCEPTION 'Invalid root confidentiality' USING ERRCODE='23514'; END IF;
 IF body_id IS NOT NULL THEN
  SELECT e.payload->>'body_name' INTO body_name FROM public.convay_entity_records e WHERE e.entity_key='bms.govbodies' AND e.tenant_id=p_tenant AND e.record_id=body_id AND e.payload->>'status'='Active';
  IF NOT FOUND OR NULLIF(body_name,'') IS NULL OR NOT convay_private.studio_recipient_eligible(p_tenant,actor,actor,body_id,conf,'governance') THEN RAISE EXCEPTION 'Body access not certified' USING ERRCODE='42501'; END IF;
  root:=root||jsonb_build_object('committee',body_name);
 ELSE root:=root||jsonb_build_object('committee',''); END IF;
 FOREACH k IN ARRAY ARRAY['owner_user_id','presenter_user_id'] LOOP
  u:=NULLIF(root->>k,'');
  IF u IS NOT NULL AND NOT convay_private.studio_recipient_eligible(p_tenant,actor,u::uuid,body_id,conf,'governance') THEN RAISE EXCEPTION 'Owner or presenter not eligible' USING ERRCODE='42501'; END IF;
 END LOOP;
 meta:=root->'agenda_studio';
 IF p_cover IS NOT NULL AND p_cover<>'null'::jsonb THEN meta:=meta||convay_private.studio_validate_cover(p_cover); END IF;
 root:=root||jsonb_build_object('agenda_studio',convay_private.studio_clear_template(meta));
 FOR q IN SELECT value FROM jsonb_array_elements(tree) WHERE value->>'id'<>p_root LOOP
  id:=q->>'id'; SELECT payload INTO row_data FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=id;
  IF patches ? id THEN
   patch:=convay_private.studio_validate_field_patch(patches->id,(q->>'level')::int,conf);
   IF patch ? 'description' THEN patch:=jsonb_set(patch,'{description}',to_jsonb(convay_private.studio_sanitize_rich_text(patch->>'description'))); END IF;
   row_data:=row_data||patch;
  END IF;
  IF convay_private.studio_confidentiality_rank(row_data->>'confidentiality') IS NULL OR convay_private.studio_confidentiality_rank(row_data->>'confidentiality')<convay_private.studio_confidentiality_rank(conf) THEN RAISE EXCEPTION 'Item confidentiality below root' USING ERRCODE='22023'; END IF;
  u:=NULLIF(row_data->>'presenter_user_id','');
  IF u IS NOT NULL AND NOT convay_private.studio_recipient_eligible(p_tenant,actor,u::uuid,body_id,row_data->>'confidentiality','governance') THEN RAISE EXCEPTION 'Item presenter not eligible' USING ERRCODE='42501'; END IF;
  IF patches ? id THEN nodes:=nodes||jsonb_build_object(id,row_data); END IF;
 END LOOP;
 -- All proposed values have passed the whitelist and scope checks before any write.
 FOR id,row_data IN SELECT key,value FROM jsonb_each(nodes) ORDER BY key COLLATE "C" LOOP
  SELECT (x->>'revision')::bigint INTO oldrev FROM jsonb_array_elements(tree) x WHERE x->>'id'=id;
  rev:=convay_private.studio_write_agenda_row(p_tenant,p_root,p_version,id,'UPDATE',row_data,oldrev);
  IF rev IS DISTINCT FROM oldrev+1 THEN RAISE EXCEPTION 'Item revision conflict' USING ERRCODE='40001'; END IF;
 END LOOP;
 PERFORM convay_private.studio_update_root_revision(p_tenant,p_root,p_version,root);
 RETURN convay_private.studio_read_draft(p_tenant,p_root,p_version);
END $function$;

CREATE OR REPLACE FUNCTION convay_private.studio_setup_details(p_tenant uuid, p_root text, p_version integer, p_expected jsonb, p_title text, p_to jsonb, p_cc jsonb, p_fields jsonb, p_reference text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
  IF NOT FOUND OR NULLIF(body_name,'') IS NULL OR NOT convay_private.studio_recipient_eligible(p_tenant,actor,actor,body_id,conf,'governance') THEN
   RAISE EXCEPTION 'Body access not certified' USING ERRCODE='42501'; END IF;
 ELSE body_name:=''; END IF;
 root:=root||jsonb_build_object('committee',body_name);
 FOREACH k IN ARRAY ARRAY['owner_user_id','presenter_user_id'] LOOP
  u:=NULLIF(root->>k,'');
  IF u IS NOT NULL AND NOT convay_private.studio_recipient_eligible(p_tenant,actor,u::uuid,body_id,conf,'governance') THEN
   RAISE EXCEPTION 'Owner or presenter not eligible' USING ERRCODE='42501'; END IF;
 END LOOP;
 recipients:=convay_private.studio_validate_recipient_ids(p_tenant,body_id,conf,p_to,p_cc);
 FOR child IN SELECT e.payload FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda'
  AND e.tenant_id=p_tenant AND e.payload->>'studio_root_id'=p_root AND e.record_id<>p_root LOOP
  IF convay_private.studio_confidentiality_rank(child->>'confidentiality') IS NULL OR
   convay_private.studio_confidentiality_rank(child->>'confidentiality')<convay_private.studio_confidentiality_rank(conf) THEN
   RAISE EXCEPTION 'Item confidentiality below root' USING ERRCODE='22023'; END IF;
  u:=NULLIF(child->>'presenter_user_id','');
  IF u IS NOT NULL AND NOT convay_private.studio_recipient_eligible(p_tenant,actor,u::uuid,body_id,child->>'confidentiality','governance') THEN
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
END $function$;

CREATE OR REPLACE FUNCTION convay_private.studio_validate_progression(p_tenant uuid, p_data jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE root jsonb:=p_data->'root'; meta jsonb:=root->'agenda_studio'; actor uuid:=convay_private.studio_require_maker(p_tenant); body_id text; conf text; row_data jsonb; k text; user_id text; html text; visible text;
BEGIN
 body_id:=NULLIF(root->>'governance_body_id','');conf:=root->>'confidentiality';
 FOREACH k IN ARRAY ARRAY['agenda_title','governance_body_id','committee','meeting_type','agenda_category','submitting_division','owner_user_id','presenter_user_id','purpose','priority','confidentiality'] LOOP
  IF NULLIF(convay_private.studio_js_trim(root->>k),'') IS NULL THEN RAISE EXCEPTION 'Required root field missing: %',k USING ERRCODE='22023'; END IF;
 END LOOP;
 IF NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.govbodies' AND e.tenant_id=p_tenant AND e.record_id=body_id AND e.payload->>'status'='Active' AND e.payload->>'body_name'=root->>'committee')
 OR NOT convay_private.studio_recipient_eligible(p_tenant,actor,actor,body_id,conf,'governance') THEN RAISE EXCEPTION 'Governance scope not certified' USING ERRCODE='42501'; END IF;
 FOREACH k IN ARRAY ARRAY['owner_user_id','presenter_user_id'] LOOP
  IF NOT convay_private.studio_recipient_eligible(p_tenant,actor,(root->>k)::uuid,body_id,conf,'governance') THEN RAISE EXCEPTION 'Owner or presenter unavailable' USING ERRCODE='42501'; END IF;
 END LOOP;
 PERFORM convay_private.studio_validate_recipient_ids(p_tenant,body_id,conf,
 (SELECT COALESCE(jsonb_agg(x->'user_id'),'[]') FROM jsonb_array_elements(meta->'recipients_to') x),
 (SELECT COALESCE(jsonb_agg(x->'user_id'),'[]') FROM jsonb_array_elements(meta->'recipients_cc') x));
 IF jsonb_array_length(p_data->'items')=0 THEN RAISE EXCEPTION 'At least one active agenda item required' USING ERRCODE='22023'; END IF;
 FOR row_data IN SELECT root UNION ALL SELECT value FROM jsonb_array_elements(p_data->'items') LOOP
  IF NULLIF(convay_private.studio_js_trim(row_data->>'agenda_title'),'') IS NULL OR NULLIF(convay_private.studio_js_trim(row_data->>'purpose'),'') IS NULL
  OR convay_private.studio_confidentiality_rank(row_data->>'confidentiality') IS NULL OR convay_private.studio_confidentiality_rank(row_data->>'confidentiality')<convay_private.studio_confidentiality_rank(conf) THEN RAISE EXCEPTION 'Item fields or confidentiality invalid' USING ERRCODE='22023'; END IF;
  IF row_data->>'voting_required'='Yes' OR row_data->>'purpose' IN ('For Decision','For Approval') THEN
   IF NULLIF(convay_private.studio_js_trim(row_data->>'proposed_decision'),'') IS NULL THEN RAISE EXCEPTION 'Proposed decision required' USING ERRCODE='22023'; END IF;
  END IF;
  IF row_data->>'id'<>root->>'id' THEN
   IF COALESCE(row_data->>'estimated_duration','') !~ '^[1-9][0-9]{0,2} min$' OR split_part(row_data->>'estimated_duration',' ',1)::int>480 THEN RAISE EXCEPTION 'Item duration required' USING ERRCODE='22023'; END IF;
   html:=convay_private.studio_sanitize_rich_text(COALESCE(row_data->>'description',''));
   visible:=regexp_replace(regexp_replace(html,'<[^>]*>','','g'),'&(nbsp|#0*160|#x0*[aA]0|#0*32|#x0*20);',' ','gi');
   IF convay_private.studio_js_trim(visible)='' THEN RAISE EXCEPTION 'Item description required' USING ERRCODE='22023'; END IF;
   user_id:=NULLIF(row_data->>'presenter_user_id','');
   IF user_id IS NOT NULL AND NOT convay_private.studio_recipient_eligible(p_tenant,actor,user_id::uuid,body_id,row_data->>'confidentiality','governance') THEN RAISE EXCEPTION 'Item presenter unavailable' USING ERRCODE='42501'; END IF;
  END IF;
 END LOOP;
END $function$;

NOTIFY pgrst, 'reload schema';
