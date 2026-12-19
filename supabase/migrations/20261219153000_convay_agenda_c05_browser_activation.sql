-- Enable the existing authenticated C05 path after private storage and
-- transfer/verification functions have been checked for this project.
DO $activation$
BEGIN
 IF NOT EXISTS (
  SELECT 1 FROM convay_private.studio_runtime_contract
  WHERE singleton AND phase1_enabled AND private_transfer_origin IS NOT NULL
   AND NOT private_transfer_enabled AND NOT c05_browser_enabled
 ) THEN
  RAISE EXCEPTION 'C05 activation requires the existing Phase 1 and transfer origin';
 END IF;
 IF NOT EXISTS (
  SELECT 1 FROM storage.buckets
  WHERE id='agenda-staging' AND NOT public AND file_size_limit=15728640
 ) THEN
  RAISE EXCEPTION 'C05 activation requires the private staging bucket';
 END IF;
 IF NOT EXISTS (
  SELECT 1 FROM convay_private.studio_tenant_activation WHERE enabled
 ) THEN
  RAISE EXCEPTION 'C05 activation requires an enabled Agenda Studio tenant';
 END IF;
 UPDATE convay_private.studio_runtime_contract
 SET private_transfer_enabled=true,c05_browser_enabled=true
 WHERE singleton;
END $activation$;
