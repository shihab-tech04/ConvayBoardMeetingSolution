-- C05 trusted byte verification. Service-only RPC, invoked by the Edge API
-- after validating the caller's actual bearer with GoTrue. No browser grant.
-- The original request envelope is retained for exact idempotency.
CREATE FUNCTION public.convay_agenda_transfer_verified_operation(
 p_actor uuid,p_operation text,p_request jsonb,p_stage text,
 p_storage_version text DEFAULT NULL,p_bytes_b64 text DEFAULT NULL,p_office_proof jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE old_sub text:=current_setting('request.jwt.claim.sub',true); old_claims text:=current_setting('request.jwt.claims',true);
 t uuid; r text; ver int; req uuid; args jsonb; prior jsonb; result jsonb; actor uuid;
BEGIN
 IF p_actor IS NULL OR p_operation IS NULL OR p_operation NOT IN ('attachment_complete','attachment_link')
 OR p_stage IS NULL OR p_stage NOT IN ('resolve','commit') OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string'
 OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'
 THEN RAISE EXCEPTION 'Invalid trusted verification request' USING ERRCODE='22023';END IF;
 args:=p_request->'args';r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;req:=(p_request->>'request_id')::uuid;
 IF p_operation='attachment_link' AND (args->>'origin' IS DISTINCT FROM 'library' OR args ? 'upload_id'
  OR NULLIF(args->>'document_id','') IS NULL OR NULLIF(args->>'document_version_id','') IS NULL)
 OR p_operation='attachment_complete' AND (args->>'upload_id' IS NULL OR args->>'upload_id' !~* '^[0-9a-f-]{36}$')
 OR jsonb_typeof(args->'item_id') IS DISTINCT FROM 'string' OR length(args->>'item_id') NOT BETWEEN 1 AND 180
 THEN RAISE EXCEPTION 'Exact verified attachment operation required' USING ERRCODE='22023';END IF;
 IF p_stage='resolve' AND (p_storage_version IS NOT NULL OR p_bytes_b64 IS NOT NULL OR p_office_proof IS NOT NULL)
 OR p_stage='commit' AND (p_storage_version IS NULL OR length(p_storage_version) NOT BETWEEN 1 AND 180 OR p_bytes_b64 IS NULL
  OR length(p_bytes_b64) NOT BETWEEN 4 AND 20971520 OR p_bytes_b64 !~ '^[A-Za-z0-9+/]+={0,2}$' OR length(p_bytes_b64)%4<>0)
 THEN RAISE EXCEPTION 'Invalid trusted provider evidence' USING ERRCODE='22023';END IF;
 PERFORM convay_private.studio_parse_revision(p_request->'expected_revision');
 -- Only the service-role grant can reach this adapter. Scope the effective
 -- principal to the verified user for existing actor-based SQL checks. Restore
 -- the request GUCs before returning; exceptions rollback the local changes.
 PERFORM set_config('request.jwt.claim.sub',p_actor::text,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated')::text,true);
 actor:=auth.uid();
 IF actor IS DISTINCT FROM p_actor THEN RAISE EXCEPTION 'Verified actor context unavailable' USING ERRCODE='42501';END IF;
 t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
 -- Original receipts are readable with current authorization even if paused.
 prior:=convay_private.studio_request_replay(t,p_operation,req,p_request,r,ver);
 IF prior IS NOT NULL THEN
  result:=jsonb_build_object('receipt',CASE WHEN prior->'ok'='true'::jsonb AND prior->'committed'='true'::jsonb AND prior->>'outcome'='committed' AND prior->>'status'='Draft'
    THEN prior||jsonb_build_object('status','committed','draft_status','Draft') ELSE prior END);
 ELSE
  IF NOT convay_private.studio_tenant_enabled(t) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND private_transfer_enabled)
   THEN RAISE EXCEPTION 'Verified attachment transfer is not activated' USING ERRCODE='42501';END IF;
  IF p_stage='resolve' THEN
   result:=jsonb_build_object('claim',convay_private.studio_resolve_verification_object(t,r,ver,p_request->'expected_revision',args->>'item_id',
    CASE WHEN p_operation='attachment_complete' THEN (args->>'upload_id')::uuid END,
    CASE WHEN p_operation='attachment_link' THEN args->>'document_id' END,
    CASE WHEN p_operation='attachment_link' THEN args->>'document_version_id' END));
  ELSE
   prior:=convay_private.studio_dispatch_phase1_transfer(t,p_operation,p_request,p_storage_version,decode(p_bytes_b64,'base64'),p_office_proof);
   result:=jsonb_build_object('receipt',CASE WHEN prior->'ok'='true'::jsonb AND prior->'committed'='true'::jsonb AND prior->>'outcome'='committed' AND prior->>'status'='Draft'
    THEN prior||jsonb_build_object('status','committed','draft_status','Draft') ELSE prior END);
  END IF;
 END IF;
 PERFORM set_config('request.jwt.claim.sub',COALESCE(old_sub,''),true);
 PERFORM set_config('request.jwt.claims',COALESCE(old_claims,''),true);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_transfer_verified_operation(uuid,text,jsonb,text,text,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_transfer_verified_operation(uuid,text,jsonb,text,text,text,jsonb) TO service_role;
