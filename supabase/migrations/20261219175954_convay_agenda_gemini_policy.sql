-- Authorize the selected Gemini model for this single active Agenda Studio tenant.
-- Attachment analysis remains off. No provider key or workflow flag is stored here.
DO $policy$
DECLARE t uuid;
BEGIN
 IF (SELECT count(*) FROM convay_private.studio_tenant_activation WHERE enabled) <> 1 THEN
  RAISE EXCEPTION 'Exactly one active Agenda Studio tenant is required';
 END IF;
 SELECT tenant_id INTO STRICT t FROM convay_private.studio_tenant_activation WHERE enabled;
 IF NOT EXISTS (SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase1_enabled) THEN
  RAISE EXCEPTION 'Active Agenda Studio is required';
 END IF;
 INSERT INTO convay_private.studio_ai_processing(tenant_id,provider,model,enabled,attachment_analysis_enabled)
 VALUES(t,'gemini','gemini-3.8-flash',true,false)
 ON CONFLICT(tenant_id,provider,model) DO NOTHING;
 IF NOT EXISTS (SELECT 1 FROM convay_private.studio_ai_processing WHERE tenant_id=t
  AND provider='gemini' AND model='gemini-3.8-flash' AND enabled AND NOT attachment_analysis_enabled) THEN
  RAISE EXCEPTION 'An existing Gemini policy requires review';
 END IF;
END $policy$;
