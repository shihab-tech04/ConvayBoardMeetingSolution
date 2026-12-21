-- C14: deliver new in-app notifications inside the same business transaction.
-- Failed delivery retains the original outbox row for bounded service retry.
-- No new public inbox or permission; the existing owner-only inbox remains.
ALTER TABLE convay_private.studio_runtime_contract ADD COLUMN phase2_notification_delivery_enabled boolean NOT NULL DEFAULT false;
CREATE FUNCTION convay_private.studio_deliver_new_notification() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE t uuid;
BEGIN
 SELECT tenant_id INTO STRICT t FROM convay_private.studio_events WHERE event_id=NEW.event_id;
 IF convay_private.studio_tenant_enabled(t) AND EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase2_notification_delivery_enabled) THEN
  BEGIN
   PERFORM convay_private.studio_deliver_round_notification(NEW.event_id,NEW.recipient_id);
  EXCEPTION WHEN OTHERS THEN
   UPDATE convay_private.studio_notification_outbox SET state='retry',attempt=attempt+1,next_attempt_at=statement_timestamp()+interval '1 minute'
   WHERE event_id=NEW.event_id AND recipient_id=NEW.recipient_id AND channel='in_app' AND state<>'sent' AND suppressed_at IS NULL;
  END;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_deliver_new_notification() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER studio_notification_deliver_after_insert AFTER INSERT ON convay_private.studio_notification_outbox
 FOR EACH ROW EXECUTE FUNCTION convay_private.studio_deliver_new_notification();

-- Bounded recovery only for the trusted service, with tenant activation and
-- current recipient permissions checked independently for each delivery.
CREATE FUNCTION public.convay_agenda_notification_retry(p_limit int DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE q record; o jsonb; sent int:=0; retries int:=0; suppressed int:=0; attempted int:=0;
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Invalid retry limit' USING ERRCODE='22023';END IF;
 IF NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase2_notification_delivery_enabled) THEN RAISE EXCEPTION 'Notification delivery not activated' USING ERRCODE='42501';END IF;
 FOR q IN SELECT n.event_id,n.recipient_id FROM convay_private.studio_notification_outbox n JOIN convay_private.studio_events e USING(event_id)
  WHERE n.channel='in_app' AND n.state IN ('queued','retry') AND n.suppressed_at IS NULL AND n.next_attempt_at<=statement_timestamp() AND convay_private.studio_tenant_enabled(e.tenant_id)
  ORDER BY n.next_attempt_at,n.event_id,n.recipient_id LIMIT p_limit FOR UPDATE OF n SKIP LOCKED
 LOOP
  attempted:=attempted+1;
  BEGIN
   o:=convay_private.studio_deliver_round_notification(q.event_id,q.recipient_id);
   CASE o->>'state' WHEN 'sent' THEN sent:=sent+1;WHEN 'suppressed' THEN suppressed:=suppressed+1;WHEN 'retry' THEN retries:=retries+1;ELSE RAISE EXCEPTION 'Invalid result' USING ERRCODE='23514';END CASE;
  EXCEPTION WHEN OTHERS THEN
   UPDATE convay_private.studio_notification_outbox SET state='retry',attempt=attempt+1,next_attempt_at=statement_timestamp()+make_interval(secs=>least(3600,60*power(2,least(attempt,6))::int))
   WHERE event_id=q.event_id AND recipient_id=q.recipient_id AND channel='in_app' AND state<>'sent' AND suppressed_at IS NULL;
   retries:=retries+1;
  END;
 END LOOP;
 RETURN jsonb_build_object('attempted',attempted,'sent',sent,'retry',retries,'suppressed',suppressed);
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_notification_retry(int) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_notification_retry(int) TO service_role;
