-- Use the existing Library's Supporting Document type for approved agenda
-- attachments. This sets metadata for the single active tenant only.
-- Submission, publication and notification runtime gates remain unchanged.
DO $policy$
DECLARE t uuid;
BEGIN
 IF (SELECT count(*) FROM convay_private.studio_tenant_activation WHERE enabled) <> 1 THEN
  RAISE EXCEPTION 'Exactly one active Agenda Studio tenant is required';
 END IF;
 SELECT tenant_id INTO STRICT t FROM convay_private.studio_tenant_activation WHERE enabled;
 IF NOT EXISTS (SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase1_enabled)
 OR NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id='convay-documents' AND NOT public) THEN
  RAISE EXCEPTION 'The private Library destination and Phase 1 are required';
 END IF;
 INSERT INTO convay_private.studio_publication_policy(tenant_id,enabled,doc_type)
 VALUES(t,true,'Supporting Document') ON CONFLICT(tenant_id) DO NOTHING;
 IF NOT EXISTS (
  SELECT 1 FROM convay_private.studio_publication_policy
  WHERE tenant_id=t AND enabled AND doc_type='Supporting Document'
 ) THEN
  RAISE EXCEPTION 'An existing publication policy requires review';
 END IF;
END $policy$;
