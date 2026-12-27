-- AD-11/12. Company-scoped content templates. Published versions and generated
-- source snapshots are immutable. Existing documents and minutes are untouched.
CREATE TABLE convay_private.content_templates (
 tenant_id uuid NOT NULL REFERENCES convay_private.tenants(id) ON DELETE RESTRICT,
 id uuid NOT NULL DEFAULT gen_random_uuid(), kind text NOT NULL CHECK(kind IN ('minutes','resolution','document')),
 body_record_id text, current_revision integer NOT NULL CHECK(current_revision>0),
 active_revision integer CHECK(active_revision>0 AND active_revision<=current_revision),
 archived boolean NOT NULL DEFAULT false, created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,id), CHECK(NOT archived OR active_revision IS NULL)
);
CREATE TABLE convay_private.content_template_versions (
 tenant_id uuid NOT NULL, template_id uuid NOT NULL, revision integer NOT NULL CHECK(revision>0),
 name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 160),
 category text NOT NULL CHECK(length(btrim(category)) BETWEEN 1 AND 100),
 language text NOT NULL CHECK(language IN ('English','Bengali','Both')),
 file_format text NOT NULL CHECK(file_format IN ('Text','PDF','DOCX','XLSX')),
 description text NOT NULL CHECK(length(description)<=2000),
 body text NOT NULL CHECK(length(btrim(body)) BETWEEN 1 AND 100000),
 body_sha256 text NOT NULL, created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,template_id,revision),
 FOREIGN KEY(tenant_id,template_id) REFERENCES convay_private.content_templates(tenant_id,id) ON DELETE RESTRICT
);
ALTER TABLE convay_private.content_templates ADD CONSTRAINT content_template_current_fk
 FOREIGN KEY(tenant_id,id,current_revision) REFERENCES convay_private.content_template_versions(tenant_id,template_id,revision)
 DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE convay_private.content_templates ADD CONSTRAINT content_template_active_fk
 FOREIGN KEY(tenant_id,id,active_revision) REFERENCES convay_private.content_template_versions(tenant_id,template_id,revision)
 DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE convay_private.content_template_events (
 tenant_id uuid NOT NULL, template_id uuid NOT NULL, event_id uuid NOT NULL DEFAULT gen_random_uuid(),
 actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT, action text NOT NULL, revision integer NOT NULL,
 occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(tenant_id,event_id),
 FOREIGN KEY(tenant_id,template_id,revision) REFERENCES convay_private.content_template_versions(tenant_id,template_id,revision)
);
CREATE TABLE convay_private.content_template_bindings (
 tenant_id uuid NOT NULL, template_id uuid NOT NULL, revision integer NOT NULL, target_key text NOT NULL,
 target_id text NOT NULL, meeting_record_id text, rendered_body text NOT NULL, rendered_sha256 text NOT NULL,
 actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,target_key,target_id),
 FOREIGN KEY(tenant_id,template_id,revision) REFERENCES convay_private.content_template_versions(tenant_id,template_id,revision)
);
CREATE TABLE convay_private.content_template_receipts (
 tenant_id uuid NOT NULL, actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
 request_id uuid NOT NULL, intent jsonb NOT NULL, result jsonb NOT NULL, PRIMARY KEY(tenant_id,actor_id,request_id)
);
ALTER TABLE convay_private.content_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.content_template_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.content_template_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.content_template_bindings ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.content_template_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.content_templates,convay_private.content_template_versions,
 convay_private.content_template_events,convay_private.content_template_bindings,convay_private.content_template_receipts
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.content_template_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN RAISE EXCEPTION 'Template history is immutable' USING errcode='42501'; END $$;
REVOKE ALL ON FUNCTION convay_private.content_template_immutable() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER content_template_version_immutable BEFORE UPDATE OR DELETE ON convay_private.content_template_versions
 FOR EACH ROW EXECUTE FUNCTION convay_private.content_template_immutable();
CREATE TRIGGER content_template_event_immutable BEFORE UPDATE OR DELETE ON convay_private.content_template_events
 FOR EACH ROW EXECUTE FUNCTION convay_private.content_template_immutable();
CREATE TRIGGER content_template_binding_immutable BEFORE UPDATE OR DELETE ON convay_private.content_template_bindings
 FOR EACH ROW EXECUTE FUNCTION convay_private.content_template_immutable();
CREATE TRIGGER content_template_receipt_immutable BEFORE UPDATE OR DELETE ON convay_private.content_template_receipts
 FOR EACH ROW EXECUTE FUNCTION convay_private.content_template_immutable();

CREATE FUNCTION convay_private.validate_content_template(p jsonb) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE body text:=p->>'body'; token text; rest text;
BEGIN
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR
  p-ARRAY['name','category','language','file_format','description','body','body_record_id']<>'{}'::jsonb
  OR coalesce(length(btrim(p->>'name')),0) NOT BETWEEN 1 AND 160
  OR coalesce(length(btrim(p->>'category')),0) NOT BETWEEN 1 AND 100
  OR coalesce(p->>'language','') NOT IN ('English','Bengali','Both')
  OR coalesce(p->>'file_format','') NOT IN ('Text','PDF','DOCX','XLSX')
  OR length(coalesce(p->>'description',''))>2000 OR coalesce(length(btrim(body)),0) NOT BETWEEN 1 AND 100000
 THEN RAISE EXCEPTION 'Invalid content template fields' USING errcode='22023'; END IF;
 FOR token IN SELECT (regexp_matches(body,'\{\{([a-z_]+)\}\}','g'))[1] LOOP
  IF token NOT IN ('meeting_title','meeting_date','governance_body') THEN
   RAISE EXCEPTION 'Unsupported template variable' USING errcode='22023'; END IF;
 END LOOP;
 rest:=regexp_replace(body,'\{\{[a-z_]+\}\}','','g');
 IF rest ~ '[{}]' THEN RAISE EXCEPTION 'Invalid template variable syntax' USING errcode='22023'; END IF;
END $$;
REVOKE ALL ON FUNCTION convay_private.validate_content_template(jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Management uses the existing template permission and the platform root.
-- Rendering uses the permission to create the relevant governed record.
CREATE FUNCTION public.convay_content_template_command(
 p_tenant uuid,p_kind text,p_action text,p_template uuid,p_revision integer,p_request uuid,p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid; perm text; is_admin boolean; c convay_private.content_templates%ROWTYPE;
 v convay_private.content_template_versions%ROWTYPE; prior convay_private.content_template_receipts%ROWTYPE;
 intent jsonb; result jsonb; body jsonb:=p_payload; id_value uuid; next_revision integer;
 m public.convay_entity_records%ROWTYPE; target public.convay_entity_records%ROWTYPE;
 target_key text; target_id text; meeting text; rendered text; token text; val text; body_id text;
BEGIN
 IF p_tenant IS NULL OR coalesce(p_kind,'') NOT IN ('minutes','resolution','document')
  OR coalesce(p_action,'') NOT IN ('list','available','read','history','create','revise','activate','archive','duplicate','render','bind')
  OR jsonb_typeof(p_payload) IS DISTINCT FROM 'object' THEN
  RAISE EXCEPTION 'Invalid content template request' USING errcode='22023'; END IF;
 is_admin:=p_action IN ('create','revise','activate','archive','duplicate','history','list','read');
 perm:=CASE WHEN is_admin THEN 'admin_templates' WHEN p_kind='minutes' THEN 'min_create'
  WHEN p_kind='resolution' THEN 'res_create' ELSE 'doc_upload' END;
 a:=convay_private.premeeting_actor(p_tenant,perm);
 IF is_admin AND p_action IN ('create','revise','activate','archive','duplicate')
  AND NOT EXISTS(SELECT 1 FROM public.user_profiles WHERE user_id=a AND account_role='super_admin' AND account_status='active')
 THEN RAISE EXCEPTION 'Platform administrator required' USING errcode='42501'; END IF;
 -- Mutation receipts are checked before re-reading mutable state, including a
 -- target that may have been edited since the original successful bind.
 IF p_action IN ('create','revise','activate','archive','duplicate','bind') THEN
  IF p_request IS NULL THEN RAISE EXCEPTION 'Request ID required' USING errcode='22023'; END IF;
  intent:=jsonb_build_object('kind',p_kind,'action',p_action,'template',p_template,'revision',p_revision,'payload',p_payload);
  PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||a::text||':'||p_request::text,0));
  SELECT * INTO prior FROM convay_private.content_template_receipts WHERE tenant_id=p_tenant AND actor_id=a AND request_id=p_request;
  IF FOUND THEN
   IF prior.intent IS DISTINCT FROM intent THEN RAISE EXCEPTION 'Request identity reused' USING errcode='23505'; END IF;
   RETURN prior.result||'{"replayed":true}'::jsonb;
  END IF;
 END IF;
 IF p_action='available' THEN
  meeting:=nullif(p_payload->>'meeting_id','');
  IF meeting IS NOT NULL THEN m:=convay_private.premeeting_root(p_tenant,meeting,'mtg_view'); END IF;
  IF p_kind IN ('minutes','resolution') AND meeting IS NULL THEN
   RAISE EXCEPTION 'Meeting required' USING errcode='22023'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',t.id,'revision',t.active_revision,
   'name',w.name,'category',w.category,'language',w.language,'fileFormat',w.file_format,
   'bodyRecordId',t.body_record_id) ORDER BY w.name,t.id),'[]'::jsonb) INTO result
  FROM convay_private.content_templates t JOIN convay_private.content_template_versions w
   ON w.tenant_id=t.tenant_id AND w.template_id=t.id AND w.revision=t.active_revision
  WHERE t.tenant_id=p_tenant AND t.kind=p_kind AND NOT t.archived AND
   (t.body_record_id IS NULL OR (meeting IS NOT NULL AND
    coalesce(m.payload->>'governance_body_id',m.payload->>'committee_id','')=t.body_record_id));
  RETURN jsonb_build_object('templates',result);
 END IF;
 IF p_action='list' THEN
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',t.id,'kind',t.kind,'bodyRecordId',t.body_record_id,
   'revision',t.current_revision,'activeRevision',t.active_revision,'archived',t.archived,'name',w.name,
   'category',w.category,'language',w.language,'fileFormat',w.file_format) ORDER BY w.name,t.id),'[]'::jsonb)
  INTO result FROM convay_private.content_templates t JOIN convay_private.content_template_versions w
   ON w.tenant_id=t.tenant_id AND w.template_id=t.id AND w.revision=t.current_revision
  WHERE t.tenant_id=p_tenant AND t.kind=p_kind;
  RETURN jsonb_build_object('templates',result);
 END IF;
 IF p_action<>'create' THEN
  SELECT * INTO c FROM convay_private.content_templates WHERE tenant_id=p_tenant AND id=p_template AND kind=p_kind FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Template unavailable' USING errcode='42501'; END IF;
 END IF;
 IF p_action IN ('read','history') THEN
  IF p_action='history' THEN
   SELECT coalesce(jsonb_agg(jsonb_build_object('revision',revision,'name',name,'createdAt',created_at,'sha256',body_sha256)
    ORDER BY revision DESC),'[]'::jsonb) INTO result FROM convay_private.content_template_versions
    WHERE tenant_id=p_tenant AND template_id=c.id;
   RETURN jsonb_build_object('versions',result);
  END IF;
  SELECT * INTO v FROM convay_private.content_template_versions WHERE tenant_id=p_tenant AND template_id=c.id
   AND revision=coalesce(p_revision,c.current_revision);
  IF NOT FOUND THEN RAISE EXCEPTION 'Template version unavailable' USING errcode='42501'; END IF;
  RETURN jsonb_build_object('id',c.id,'kind',c.kind,'revision',v.revision,'activeRevision',c.active_revision,
   'archived',c.archived,'bodyRecordId',c.body_record_id,'name',v.name,'category',v.category,
   'language',v.language,'fileFormat',v.file_format,'description',v.description,'body',v.body,'sha256',v.body_sha256);
 END IF;
 IF p_action IN ('render','bind') THEN
  IF c.archived OR c.active_revision IS NULL OR p_revision IS DISTINCT FROM c.active_revision THEN
   RAISE EXCEPTION 'Active template version required' USING errcode='40001'; END IF;
  SELECT * INTO STRICT v FROM convay_private.content_template_versions WHERE tenant_id=p_tenant
   AND template_id=c.id AND revision=c.active_revision;
  meeting:=nullif(p_payload->>'meeting_id','');
  IF p_kind IN ('minutes','resolution') AND meeting IS NULL THEN RAISE EXCEPTION 'Meeting required' USING errcode='22023'; END IF;
  IF meeting IS NOT NULL THEN
   m:=convay_private.premeeting_root(p_tenant,meeting,'mtg_view');
  END IF;
  IF c.body_record_id IS NOT NULL AND (meeting IS NULL OR
   coalesce(m.payload->>'governance_body_id',m.payload->>'committee_id','')<>c.body_record_id) THEN
   RAISE EXCEPTION 'Template governance body does not match meeting' USING errcode='42501'; END IF;
  rendered:=v.body;
  FOR token IN SELECT (regexp_matches(v.body,'\{\{([a-z_]+)\}\}','g'))[1] LOOP
   val:=CASE token WHEN 'meeting_title' THEN m.payload->>'meeting_title'
    WHEN 'meeting_date' THEN m.payload->>'meeting_date' WHEN 'governance_body' THEN m.payload->>'committee' END;
   IF nullif(btrim(val),'') IS NULL OR val ~ '[{}]' THEN
    RAISE EXCEPTION 'Template source value unavailable' USING errcode='22023'; END IF;
   rendered:=replace(rendered,'{{'||token||'}}',val);
  END LOOP;
  IF length(rendered)>100000 THEN RAISE EXCEPTION 'Rendered template too large' USING errcode='22023'; END IF;
  IF p_action='render' THEN RETURN jsonb_build_object('templateId',c.id,'revision',v.revision,'body',rendered,
   'sha256',encode(sha256(convert_to(rendered,'UTF8')),'hex'),'fileFormat',v.file_format); END IF;
  target_key:=CASE p_kind WHEN 'minutes' THEN 'bms.minutes' WHEN 'resolution' THEN 'bms.resolutions' ELSE 'bms.documents' END;
  target_id:=nullif(p_payload->>'target_id','');
  IF target_id IS NULL OR length(target_id)>180 THEN RAISE EXCEPTION 'Draft target required' USING errcode='22023'; END IF;
  SELECT * INTO target FROM public.convay_entity_records WHERE tenant_id=p_tenant AND entity_key=target_key
   AND record_id=target_id FOR SHARE;
  IF NOT FOUND OR target.created_by IS DISTINCT FROM a OR
    (p_kind='minutes' AND (target.payload->>'approval_status' IS DISTINCT FROM 'Draft' OR meeting IS NULL
     OR target.payload->>'meeting_id' IS DISTINCT FROM m.payload->>'meeting_id'
     OR target.payload->>'discussion_summary' IS DISTINCT FROM rendered)) OR
    (p_kind='resolution' AND (target.payload->>'approval_status' IS DISTINCT FROM 'Pending' OR meeting IS NULL
     OR target.payload->>'meeting_id' IS DISTINCT FROM m.payload->>'meeting_id'
     OR target.payload->>'resolution_text' IS DISTINCT FROM rendered)) OR
    (p_kind='document' AND (target.payload->>'approval_status' IS DISTINCT FROM 'Draft'
     OR coalesce(target.payload->>'is_template','false')<>'false'
     OR target.payload->>'content_body' IS DISTINCT FROM rendered
     OR convay_private.document_scope_authorized(target_id,'edit') IS NOT TRUE))
  THEN RAISE EXCEPTION 'Matching owned draft unavailable' USING errcode='42501'; END IF;
  IF p_kind<>'document' AND NOT convay_private.registry_authorized(target_key,'read') THEN
   RAISE EXCEPTION 'Target read permission required' USING errcode='42501'; END IF;
 END IF;
 IF p_action='bind' THEN
  INSERT INTO convay_private.content_template_bindings VALUES(p_tenant,c.id,v.revision,target_key,target_id,meeting,
   rendered,encode(sha256(convert_to(rendered,'UTF8')),'hex'),a,clock_timestamp());
  result:=jsonb_build_object('templateId',c.id,'revision',v.revision,'targetId',target_id,'targetKey',target_key);
 ELSE
  IF p_action IN ('activate','archive') AND p_payload<>'{}'::jsonb THEN
   RAISE EXCEPTION 'Unexpected template fields' USING errcode='22023'; END IF;
  IF p_action IN ('create','duplicate','revise') THEN
   IF p_action='duplicate' THEN
    SELECT jsonb_build_object('name',p_payload->>'name','category',w.category,'language',w.language,
     'file_format',w.file_format,'description',w.description,'body',w.body,'body_record_id',c.body_record_id)
    INTO body FROM convay_private.content_template_versions w WHERE w.tenant_id=p_tenant
     AND w.template_id=c.id AND w.revision=c.current_revision;
   END IF;
   PERFORM convay_private.validate_content_template(body);
   body_id:=nullif(body->>'body_record_id','');
   IF body_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.convay_entity_records WHERE tenant_id=p_tenant
    AND entity_key='bms.govbodies' AND record_id=body_id AND payload->>'status'='Active' FOR SHARE)
   THEN RAISE EXCEPTION 'Governance body unavailable' USING errcode='42501'; END IF;
  END IF;
  IF p_action IN ('create','duplicate') THEN
   IF p_action='create' AND (p_template IS NOT NULL OR coalesce(p_revision,0)<>0) THEN
    RAISE EXCEPTION 'New template identity required' USING errcode='22023'; END IF;
   IF p_action='duplicate' AND p_revision IS DISTINCT FROM c.current_revision THEN
    RAISE EXCEPTION 'Stale template revision' USING errcode='40001'; END IF;
   id_value:=gen_random_uuid(); next_revision:=1;
   INSERT INTO convay_private.content_templates(tenant_id,id,kind,body_record_id,current_revision,created_by)
    VALUES(p_tenant,id_value,p_kind,body_id,1,a);
  ELSE
   IF c.archived OR p_revision IS DISTINCT FROM c.current_revision THEN
    RAISE EXCEPTION 'Stale or archived template' USING errcode='40001'; END IF;
   id_value:=c.id; next_revision:=c.current_revision;
   IF p_action='revise' THEN
    IF body_id IS DISTINCT FROM c.body_record_id THEN RAISE EXCEPTION 'Template scope is immutable' USING errcode='42501'; END IF;
    next_revision:=c.current_revision+1;
    UPDATE convay_private.content_templates SET current_revision=next_revision WHERE tenant_id=p_tenant AND id=c.id;
   ELSIF p_action='activate' THEN
    UPDATE convay_private.content_templates SET active_revision=next_revision WHERE tenant_id=p_tenant AND id=c.id;
   ELSIF p_action='archive' THEN
    UPDATE convay_private.content_templates SET archived=true,active_revision=NULL WHERE tenant_id=p_tenant AND id=c.id;
   END IF;
  END IF;
  IF p_action IN ('create','duplicate','revise') THEN
   INSERT INTO convay_private.content_template_versions(tenant_id,template_id,revision,name,category,language,file_format,
    description,body,body_sha256,created_by) VALUES(p_tenant,id_value,next_revision,body->>'name',body->>'category',
    body->>'language',body->>'file_format',coalesce(body->>'description',''),body->>'body',
    encode(sha256(convert_to(body->>'body','UTF8')),'hex'),a);
  END IF;
  INSERT INTO convay_private.content_template_events(tenant_id,template_id,actor_id,action,revision)
   VALUES(p_tenant,id_value,a,p_action,next_revision);
  result:=jsonb_build_object('templateId',id_value,'revision',next_revision,'action',p_action);
 END IF;
 INSERT INTO convay_private.content_template_receipts VALUES(p_tenant,a,p_request,intent,result);
 RETURN result||'{"replayed":false}'::jsonb;
END $$;
REVOKE ALL ON FUNCTION public.convay_content_template_command(uuid,text,text,uuid,integer,uuid,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_content_template_command(uuid,text,text,uuid,integer,uuid,jsonb) TO authenticated;
