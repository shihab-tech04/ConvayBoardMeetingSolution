-- NI-03. Read actual in-app rule attempts and meeting invitation events within
-- an authorized workspace. External provider credentials and message IDs are never returned.
CREATE TABLE convay_private.notification_rule_attempt_events(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 run_id uuid NOT NULL REFERENCES convay_private.notification_rule_runs(id) ON DELETE RESTRICT,
 attempt integer NOT NULL CHECK(attempt>0),
 status text NOT NULL CHECK(status IN ('delivered','failed')),
 recipient_count integer NOT NULL CHECK(recipient_count>=0),
 occurred_at timestamptz NOT NULL,
 UNIQUE(run_id,attempt,status)
);
ALTER TABLE convay_private.notification_rule_attempt_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.notification_rule_attempt_events FROM public,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE convay_private.notification_rule_attempt_events_id_seq FROM public,anon,authenticated,service_role;
-- Preserve the last recorded outcome of any run that predates this journal.
INSERT INTO convay_private.notification_rule_attempt_events(run_id,attempt,status,recipient_count,occurred_at)
 SELECT id,attempt,status,recipient_count,updated_at FROM convay_private.notification_rule_runs
 WHERE status IN ('delivered','failed');
CREATE TRIGGER notification_rule_attempt_immutable BEFORE UPDATE OR DELETE
 ON convay_private.notification_rule_attempt_events FOR EACH ROW
 EXECUTE FUNCTION convay_private.notification_rule_immutable();
CREATE FUNCTION convay_private.record_notification_rule_attempt() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NEW.status IN ('delivered','failed') THEN
  INSERT INTO convay_private.notification_rule_attempt_events(run_id,attempt,status,recipient_count,occurred_at)
   VALUES(NEW.id,NEW.attempt,NEW.status,NEW.recipient_count,NEW.updated_at)
   ON CONFLICT(run_id,attempt,status) DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION convay_private.record_notification_rule_attempt() FROM public,anon,authenticated,service_role;
CREATE TRIGGER record_notification_rule_attempt AFTER INSERT OR UPDATE OF status
 ON convay_private.notification_rule_runs FOR EACH ROW
 EXECUTE FUNCTION convay_private.record_notification_rule_attempt();

CREATE FUNCTION convay_private.notification_delivery_rows(p_tenant uuid)
RETURNS TABLE(event_id text,occurred_at timestamptz,source text,rule_name text,
 recipient text,status text,attempt integer,retry_run_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT 'rule:'||e.id::text||coalesce(':'||d.recipient_id::text,''),e.occurred_at,'In-app rule'::text,
   v.name,CASE WHEN d.recipient_id IS NULL THEN NULL ELSE p.display_name END,e.status,e.attempt,
   CASE WHEN e.status='failed' AND r.status='failed' AND e.attempt=r.attempt THEN r.id ELSE NULL END
 FROM convay_private.notification_rule_attempt_events e
 JOIN convay_private.notification_rule_runs r ON r.id=e.run_id
 JOIN convay_private.notification_rule_catalog c ON c.id=r.rule_id
 JOIN convay_private.notification_rule_versions v ON v.rule_id=r.rule_id AND v.revision=r.rule_revision
 LEFT JOIN convay_private.notification_rule_deliveries d ON d.run_id=r.id AND e.status='delivered'
 LEFT JOIN public.user_profiles p ON p.user_id=d.recipient_id
 WHERE c.tenant_id IS NOT DISTINCT FROM p_tenant
 UNION ALL
 SELECT 'invitation:'||e.id::text,e.occurred_at,
   CASE WHEN o.message_kind='reminder' THEN 'Meeting reminder' ELSE 'Meeting invitation' END,
   CASE WHEN o.message_kind='reminder' THEN 'Meeting reminder' ELSE 'Meeting invitation' END,
   p.display_name,e.state,NULL::integer,NULL::uuid
 FROM convay_private.meeting_invitation_events e
 JOIN convay_private.meeting_invitation_outbox o ON o.id=e.outbox_id
 LEFT JOIN public.user_profiles p ON p.user_id=o.user_id
 WHERE o.tenant_id IS NOT DISTINCT FROM p_tenant
$$;
REVOKE ALL ON FUNCTION convay_private.notification_delivery_rows(uuid) FROM public,anon,authenticated,service_role;

CREATE FUNCTION convay_private.authorize_notification_delivery_log(p_tenant uuid) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT EXISTS(SELECT 1 FROM public.user_profiles WHERE user_id=auth.uid()
   AND account_role='super_admin' AND account_status='active')
   OR convay_private.has_permission('admin_notifications') IS NOT TRUE
   OR (p_tenant IS NULL AND convay_private.legacy_unscoped_authorized() IS NOT TRUE)
   OR (p_tenant IS NOT NULL AND convay_private.tenant_member_active(p_tenant) IS NOT TRUE)
 THEN RAISE EXCEPTION 'Notification delivery workspace access denied' USING errcode='42501'; END IF;
END $$;
REVOKE ALL ON FUNCTION convay_private.authorize_notification_delivery_log(uuid) FROM public,anon,authenticated,service_role;
CREATE FUNCTION convay_private.validate_notification_delivery_filters(p_search text,p_from date,p_to date)
RETURNS void LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
BEGIN
 IF length(coalesce(p_search,''))>200 OR (p_from IS NOT NULL AND (p_from<'1900-01-01' OR p_from>'2100-12-31'))
  OR (p_to IS NOT NULL AND (p_to<'1900-01-01' OR p_to>'2100-12-31'))
  OR (p_from IS NOT NULL AND p_to IS NOT NULL AND p_from>p_to)
 THEN RAISE EXCEPTION 'Invalid delivery filters' USING errcode='22023'; END IF;
END $$;
REVOKE ALL ON FUNCTION convay_private.validate_notification_delivery_filters(text,date,date)
 FROM public,anon,authenticated,service_role;
CREATE FUNCTION convay_private.filtered_notification_delivery_rows(p_tenant uuid,p_search text,p_from date,p_to date)
RETURNS TABLE(event_id text,occurred_at timestamptz,source text,rule_name text,
 recipient text,status text,attempt integer,retry_run_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT r.* FROM convay_private.notification_delivery_rows(p_tenant) r
 WHERE (nullif(btrim(p_search),'') IS NULL OR strpos(lower(concat_ws(' ',r.source,r.rule_name,r.recipient,r.status)),
    lower(btrim(p_search)))>0)
  AND (p_from IS NULL OR r.occurred_at >= p_from::timestamp AT TIME ZONE 'UTC')
  AND (p_to IS NULL OR r.occurred_at < (p_to+1)::timestamp AT TIME ZONE 'UTC')
$$;
REVOKE ALL ON FUNCTION convay_private.filtered_notification_delivery_rows(uuid,text,date,date)
 FROM public,anon,authenticated,service_role;

CREATE FUNCTION public.convay_notification_delivery_log(p_tenant uuid,p_search text DEFAULT NULL,
 p_from date DEFAULT NULL,p_to date DEFAULT NULL,p_before timestamptz DEFAULT NULL,p_before_id text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
 PERFORM convay_private.authorize_notification_delivery_log(p_tenant);
 PERFORM convay_private.validate_notification_delivery_filters(p_search,p_from,p_to);
 IF (p_before IS NULL)<>(p_before_id IS NULL) OR (p_before_id IS NOT NULL
   AND (length(p_before_id)>100 OR p_before_id !~ '^(rule|invitation):[0-9a-f:-]+$'))
 THEN RAISE EXCEPTION 'Invalid delivery cursor' USING errcode='22023'; END IF;
 WITH page AS (
  SELECT * FROM convay_private.filtered_notification_delivery_rows(p_tenant,p_search,p_from,p_to) r
  WHERE p_before IS NULL OR (r.occurred_at,r.event_id)<(p_before,p_before_id)
  ORDER BY r.occurred_at DESC,r.event_id DESC LIMIT 101
 ), displayed AS (
  SELECT * FROM page ORDER BY occurred_at DESC,event_id DESC LIMIT 100
 )
 SELECT jsonb_build_object('tenant_id',p_tenant,
  'items',coalesce((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.occurred_at DESC,d.event_id DESC) FROM displayed d),'[]'::jsonb),
  'next_cursor',CASE WHEN (SELECT count(*) FROM page)>100 THEN
   (SELECT jsonb_build_object('occurred_at',d.occurred_at,'event_id',d.event_id)
    FROM displayed d ORDER BY d.occurred_at,d.event_id LIMIT 1) ELSE NULL END) INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.convay_notification_delivery_log(uuid,text,date,date,timestamptz,text)
 FROM public,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_notification_delivery_log(uuid,text,date,date,timestamptz,text) TO authenticated;

-- A bounded export is audited before the client receives the redacted rows.
CREATE TABLE convay_private.notification_delivery_exports(
 actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,request_id uuid NOT NULL,
 tenant_id uuid,filters jsonb NOT NULL,row_count integer NOT NULL CHECK(row_count BETWEEN 0 AND 1000),
 content_hash text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(actor_id,request_id)
);
ALTER TABLE convay_private.notification_delivery_exports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.notification_delivery_exports FROM public,anon,authenticated,service_role;
CREATE TRIGGER notification_delivery_export_immutable BEFORE UPDATE OR DELETE
 ON convay_private.notification_delivery_exports FOR EACH ROW EXECUTE FUNCTION convay_private.notification_rule_immutable();
CREATE FUNCTION public.convay_notification_delivery_export(p_tenant uuid,p_request uuid,p_search text DEFAULT NULL,
 p_from date DEFAULT NULL,p_to date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); rows_json jsonb; count_rows integer; filters_json jsonb; digest text;
 prior convay_private.notification_delivery_exports%ROWTYPE;
BEGIN
 PERFORM convay_private.authorize_notification_delivery_log(p_tenant);
 PERFORM convay_private.validate_notification_delivery_filters(p_search,p_from,p_to);
 IF p_request IS NULL THEN RAISE EXCEPTION 'Export request identity required' USING errcode='22023'; END IF;
 SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.occurred_at DESC,r.event_id DESC),'[]'::jsonb) INTO rows_json
 FROM (SELECT * FROM convay_private.filtered_notification_delivery_rows(p_tenant,p_search,p_from,p_to)
  ORDER BY occurred_at DESC,event_id DESC LIMIT 1001) r;
 count_rows:=jsonb_array_length(rows_json);
 IF count_rows>1000 THEN RAISE EXCEPTION 'More than 1000 records. Narrow the export filters.' USING errcode='22023'; END IF;
 filters_json:=jsonb_build_object('tenant',p_tenant,'search',nullif(btrim(p_search),''),
  'from',p_from,'to',p_to);
 digest:=md5(rows_json::text);
 PERFORM pg_advisory_xact_lock(hashtextextended('convay-delivery-export:'||a::text||':'||p_request::text,0));
 SELECT * INTO prior FROM convay_private.notification_delivery_exports WHERE actor_id=a AND request_id=p_request;
 IF FOUND THEN
  IF prior.filters IS DISTINCT FROM filters_json OR prior.content_hash<>digest OR prior.row_count<>count_rows
  THEN RAISE EXCEPTION 'Export changed. Start a new export.' USING errcode='40001'; END IF;
 ELSE
  INSERT INTO convay_private.notification_delivery_exports(actor_id,request_id,tenant_id,filters,row_count,content_hash)
   VALUES(a,p_request,p_tenant,filters_json,count_rows,digest);
 END IF;
 RETURN jsonb_build_object('request_id',p_request,'tenant_id',p_tenant,'items',rows_json);
END $$;
REVOKE ALL ON FUNCTION public.convay_notification_delivery_export(uuid,uuid,text,date,date)
 FROM public,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_notification_delivery_export(uuid,uuid,text,date,date) TO authenticated;
