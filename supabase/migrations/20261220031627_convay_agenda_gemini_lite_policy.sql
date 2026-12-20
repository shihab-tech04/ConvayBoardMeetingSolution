-- Add the lower-latency drafting model for the already authorized Gemini tenant.
-- Attachment processing and all workflow gates remain unchanged.
DO $policy$
DECLARE t uuid;
BEGIN
 IF (SELECT count(*) FROM convay_private.studio_tenant_activation WHERE enabled)<>1 THEN
  RAISE EXCEPTION 'Exactly one active Agenda Studio tenant is required';
 END IF;
 SELECT tenant_id INTO STRICT t FROM convay_private.studio_tenant_activation WHERE enabled;
 IF NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase1_enabled)
 OR NOT EXISTS(SELECT 1 FROM convay_private.studio_ai_processing WHERE tenant_id=t
  AND provider='gemini' AND model='gemini-3.8-flash' AND enabled AND NOT attachment_analysis_enabled) THEN
  RAISE EXCEPTION 'Existing Gemini drafting policy is required';
 END IF;
 INSERT INTO convay_private.studio_ai_processing(tenant_id,provider,model,enabled,attachment_analysis_enabled)
 VALUES(t,'gemini','gemini-3.5-flash-lite',true,false)
 ON CONFLICT(tenant_id,provider,model) DO NOTHING;
 IF NOT EXISTS(SELECT 1 FROM convay_private.studio_ai_processing WHERE tenant_id=t
  AND provider='gemini' AND model='gemini-3.5-flash-lite' AND enabled AND NOT attachment_analysis_enabled) THEN
  RAISE EXCEPTION 'An existing Flash-Lite policy requires review';
 END IF;
END $policy$;
