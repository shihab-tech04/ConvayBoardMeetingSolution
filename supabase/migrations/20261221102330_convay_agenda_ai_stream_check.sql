-- Recheck a live AI lease without consuming it while a suggestion is streaming.
-- Only the authenticated Edge gateway may call the public adapter.
CREATE OR REPLACE FUNCTION convay_private.studio_ai_check(p_actor uuid,p_request uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE l convay_private.studio_ai_leases; ctx jsonb; valid boolean:=false;
BEGIN
 IF p_actor IS NULL OR p_request IS NULL THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('studio-ai:'||p_actor::text,0));
 SELECT * INTO l FROM convay_private.studio_ai_leases
 WHERE actor_id=p_actor AND request_id=p_request FOR UPDATE;
 IF NOT FOUND OR l.finished_at IS NOT NULL OR l.expires_at<=clock_timestamp() THEN RETURN false; END IF;
 BEGIN
  ctx:=convay_private.studio_ai_context(p_actor,l.root_id,l.version_no,l.item_id,l.item_revision,l.provider,l.model,l.context_scope);
  valid:=(ctx->>'tenant_id')=l.tenant_id::text AND (ctx->>'root_revision')=l.root_revision::text;
  IF valid AND l.context_scope='attachments_authorized' THEN
   IF l.attachment_manifest_sha256 IS NULL THEN valid:=false;
   ELSE PERFORM convay_private.studio_ai_attachment_claims(p_actor,p_request,l.attachment_ids); END IF;
  END IF;
 EXCEPTION WHEN insufficient_privilege OR serialization_failure OR invalid_parameter_value THEN valid:=false;
 END;
 RETURN COALESCE(valid,false);
END $$;
CREATE OR REPLACE FUNCTION public.convay_agenda_ai_check(p_actor uuid,p_request uuid)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 SELECT convay_private.studio_ai_check(p_actor,p_request)
$$;
REVOKE ALL ON FUNCTION convay_private.studio_ai_check(uuid,uuid),
 public.convay_agenda_ai_check(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_ai_check(uuid,uuid) TO service_role;
NOTIFY pgrst,'reload schema';
