-- Schedule recovery for the existing, service-only Agenda publication worker.
-- No workflow gates or tenant policies are changed by this migration.
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_cron;

CREATE OR REPLACE FUNCTION convay_private.studio_schedule_delivery_tick()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
 c convay_private.studio_runtime_contract;
 worker_key text;
 origin text;
 publication_due boolean:=false;
 notification_due boolean:=false;
 submitted integer:=0;
BEGIN
 -- A disabled workflow never makes an HTTP request.
 SELECT * INTO c FROM convay_private.studio_runtime_contract WHERE singleton;
 IF NOT FOUND OR NOT c.phase2_workflow_enabled
    OR NOT (c.phase2_publication_enabled OR c.phase2_notification_delivery_enabled) THEN
  RETURN jsonb_build_object('state','disabled','submitted',0);
 END IF;
 origin:=c.private_transfer_origin;
 IF origin IS NULL OR origin !~ '^https://[a-z0-9]{20}\.supabase\.co$' THEN
  RETURN jsonb_build_object('state','origin_unavailable','submitted',0);
 END IF;
 SELECT decrypted_secret INTO worker_key FROM vault.decrypted_secrets
 WHERE name='convay_agenda_worker_service_role' LIMIT 1;
 IF worker_key IS NULL OR length(worker_key) NOT BETWEEN 32 AND 4096
    OR worker_key ~ E'[\r\n]' THEN
  RETURN jsonb_build_object('state','secret_unavailable','submitted',0);
 END IF;
 IF c.phase2_publication_enabled THEN
  SELECT EXISTS(
   SELECT 1 FROM convay_private.studio_publications p
   JOIN convay_private.studio_publication_policy pol ON pol.tenant_id=p.tenant_id AND pol.enabled
   WHERE p.state IN ('queued','retry','processing')
    AND p.next_attempt_at<=statement_timestamp()
    AND convay_private.studio_tenant_enabled(p.tenant_id)
  ) INTO publication_due;
 END IF;
 IF c.phase2_notification_delivery_enabled THEN
  SELECT EXISTS(
   SELECT 1 FROM convay_private.studio_notification_outbox n
   JOIN convay_private.studio_events e USING(event_id)
   WHERE n.channel='in_app' AND n.state IN ('queued','retry')
    AND n.suppressed_at IS NULL AND n.next_attempt_at<=statement_timestamp()
    AND convay_private.studio_tenant_enabled(e.tenant_id)
  ) INTO notification_due;
 END IF;
 IF publication_due THEN
  PERFORM net.http_post(
   url:=origin||'/functions/v1/convay-agenda-publication',
   body:='{"limit":1}'::jsonb,
   headers:=jsonb_build_object('Content-Type','application/json',
    'Authorization','Bearer '||worker_key,'apikey',worker_key),
   timeout_milliseconds:=120000);
  submitted:=submitted+1;
 END IF;
 IF notification_due THEN
  PERFORM net.http_post(
   url:=origin||'/functions/v1/convay-agenda-publication',
   body:='{"notification_limit":100}'::jsonb,
   headers:=jsonb_build_object('Content-Type','application/json',
    'Authorization','Bearer '||worker_key,'apikey',worker_key),
   timeout_milliseconds:=30000);
  submitted:=submitted+1;
 END IF;
 RETURN jsonb_build_object('state',CASE WHEN submitted=0 THEN 'idle' ELSE 'submitted' END,'submitted',submitted);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_schedule_delivery_tick() FROM PUBLIC,anon,authenticated,service_role;

-- The named job is idempotently replaced. It remains idle until the existing
-- workflow gates, a private Vault credential, and due records are present.
SELECT cron.schedule(
 'convay-agenda-delivery-tick','* * * * *',
 'select convay_private.studio_schedule_delivery_tick()'
);
