-- Preserve the readable version of each exact, tenant-scoped Library pin in new snapshots.
-- Existing immutable snapshots remain unchanged.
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
 d:=jsonb_set(d,'{links}',COALESCE((SELECT jsonb_agg(x||jsonb_build_object('sha256',l.sha256,'file_name',l.file_name,'mime_type',l.mime_type,'bytes',l.bytes,
 'version_label',(SELECT 'v'||NULLIF(e.payload->>'version_number','') FROM public.convay_entity_records e
 WHERE e.entity_key='bms.docversions' AND e.record_id=l.document_version_id AND e.tenant_id=p_tenant
 AND e.payload->>'document_id'=l.document_id)) ORDER BY l.item_id,l.display_order,l.link_id)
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
