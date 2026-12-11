-- Private transaction primitives. No public RPC or registry ownership activation.
-- Lock root -> version -> ordered child rows/pins in the eventual dispatcher.
CREATE OR REPLACE FUNCTION convay_private.studio_lock_draft(p_tenant uuid,p_root text,p_version int,p_expected jsonb DEFAULT NULL)
RETURNS convay_private.studio_versions LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=convay_private.studio_require_maker(p_tenant); r public.convay_entity_records; v convay_private.studio_versions;
BEGIN
 IF p_root IS NULL OR p_root='' OR p_version IS NULL OR p_version<1 THEN RAISE EXCEPTION 'Invalid draft identity' USING ERRCODE='22023'; END IF;
 SELECT * INTO r FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=p_root AND tenant_id=p_tenant FOR UPDATE;
 IF NOT FOUND OR r.created_by IS DISTINCT FROM actor THEN RAISE EXCEPTION 'Draft not available' USING ERRCODE='42501'; END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version FOR UPDATE;
 IF NOT FOUND OR v.created_by IS DISTINCT FROM actor THEN RAISE EXCEPTION 'Draft not available' USING ERRCODE='42501'; END IF;
 IF v.state<>'Draft' OR v.archived_at IS NOT NULL OR r.payload->>'approval_status' IS DISTINCT FROM 'Draft' THEN RAISE EXCEPTION 'Draft is not editable' USING ERRCODE='23514'; END IF;
 IF r.revision<>v.revision THEN RAISE EXCEPTION 'Registry and version revisions diverged' USING ERRCODE='40001'; END IF;
 IF p_expected IS NOT NULL AND convay_private.studio_parse_revision(p_expected)<>v.revision THEN RAISE EXCEPTION 'Draft revision conflict' USING ERRCODE='40001'; END IF;
 RETURN v;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_request_replay(p_tenant uuid,p_operation text,p_request_id uuid,p_request jsonb,p_root text,p_version int)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=convay_private.studio_require_maker(p_tenant); prior convay_private.studio_requests; h text;
BEGIN
 IF p_request_id IS NULL OR p_operation IS NULL OR jsonb_typeof(p_request) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid request identity' USING ERRCODE='22023'; END IF;
 -- Serialize identical request identities including create before a root exists.
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||actor::text||':'||p_operation||':'||p_request_id::text,0));
 SELECT * INTO prior FROM convay_private.studio_requests WHERE tenant_id=p_tenant AND actor_id=actor AND operation=p_operation AND request_id=p_request_id;
 IF NOT FOUND THEN RETURN NULL; END IF;
 h:=encode(sha256(convert_to(p_request::text,'UTF8')),'hex');
 IF prior.input_hash<>h OR (p_operation<>'setup_create' AND (prior.root_id IS DISTINCT FROM p_root OR prior.version_no IS DISTINCT FROM p_version)) THEN RAISE EXCEPTION 'Request identity already used for a different operation payload' USING ERRCODE='40001'; END IF;
 IF prior.root_id IS NOT NULL THEN PERFORM convay_private.studio_lock_draft(p_tenant,prior.root_id,prior.version_no,NULL); END IF;
 RETURN prior.result;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_store_receipt(p_tenant uuid,p_operation text,p_request_id uuid,p_request jsonb,p_root text,p_version int,p_revision bigint,p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=convay_private.studio_require_maker(p_tenant); v convay_private.studio_versions; o jsonb;
BEGIN
 IF p_request_id IS NULL OR jsonb_typeof(p_request) IS DISTINCT FROM 'object' OR jsonb_typeof(p_data) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid receipt' USING ERRCODE='22023'; END IF;
 v:=convay_private.studio_lock_draft(p_tenant,p_root,p_version,to_jsonb(p_revision::text));
 o:=jsonb_build_object('ok',true,'committed',true,'outcome','committed','tenant_id',p_tenant,'actor_id',actor,'request_id',p_request_id,'operation',p_operation,'root_id',p_root,'version_no',p_version,'revision',p_revision::text,'status',v.state,'server_time',statement_timestamp(),'data',p_data);
 INSERT INTO convay_private.studio_requests(tenant_id,actor_id,operation,request_id,root_id,version_no,input_hash,result)
 VALUES(p_tenant,actor,p_operation,p_request_id,p_root,p_version,encode(sha256(convert_to(p_request::text,'UTF8')),'hex'),o);
 INSERT INTO convay_private.studio_events(tenant_id,root_id,version_no,actor_id,action,data)
 VALUES(p_tenant,p_root,p_version,actor,p_operation,jsonb_build_object('request_id',p_request_id,'revision',p_revision::text));
 RETURN o;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_lookup_receipt(p_tenant uuid,p_operation text,p_request_id uuid,p_root text DEFAULT NULL,p_version int DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=convay_private.studio_require_maker(p_tenant); prior convay_private.studio_requests;
BEGIN
 IF p_request_id IS NULL OR p_operation IS NULL OR ((p_root IS NULL OR p_version IS NULL) AND NOT (p_operation='setup_create' AND p_root IS NULL AND p_version IS NULL)) THEN RAISE EXCEPTION 'Exact original request scope required' USING ERRCODE='22023'; END IF;
 SELECT * INTO prior FROM convay_private.studio_requests WHERE tenant_id=p_tenant AND actor_id=actor AND operation=p_operation AND request_id=p_request_id
 AND (p_root IS NULL OR root_id=p_root) AND (p_version IS NULL OR version_no=p_version);
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'request_id',p_request_id,'code','UNKNOWN_COMMIT','message','No authorized matching committed receipt','retryable',true); END IF;
 IF prior.root_id IS NOT NULL THEN PERFORM convay_private.studio_lock_draft(p_tenant,prior.root_id,prior.version_no,NULL); END IF;
 RETURN prior.result;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_lock_draft(uuid,text,int,jsonb),convay_private.studio_request_replay(uuid,text,uuid,jsonb,text,int),convay_private.studio_store_receipt(uuid,text,uuid,jsonb,text,int,bigint,jsonb),convay_private.studio_lookup_receipt(uuid,text,uuid,text,int) FROM PUBLIC,anon,authenticated;
