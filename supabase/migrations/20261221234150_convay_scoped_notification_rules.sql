-- NI-01. Explicitly activated in-app rules for the existing Meeting Scheduled
-- transition. No rules are seeded and external delivery providers stay disabled.
CREATE TABLE convay_private.notification_rule_catalog(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid,
 trigger_event text NOT NULL CHECK(trigger_event='Meeting Scheduled'),
 current_revision integer NOT NULL DEFAULT 1 CHECK(current_revision>0),
 active_revision integer,archived boolean NOT NULL DEFAULT false,
 created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(active_revision IS NULL OR active_revision BETWEEN 1 AND current_revision),
 CHECK(NOT archived OR active_revision IS NULL)
);
CREATE UNIQUE INDEX notification_rule_one_active
 ON convay_private.notification_rule_catalog(tenant_id,trigger_event) NULLS NOT DISTINCT
 WHERE active_revision IS NOT NULL AND NOT archived;
CREATE TABLE convay_private.notification_rule_versions(
 rule_id uuid NOT NULL REFERENCES convay_private.notification_rule_catalog(id) ON DELETE RESTRICT,
 revision integer NOT NULL CHECK(revision>0),name text NOT NULL CHECK(length(name) BETWEEN 3 AND 160),
 template_id uuid NOT NULL,template_revision integer NOT NULL,
 created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(rule_id,revision),
 FOREIGN KEY(template_id,template_revision) REFERENCES convay_private.communication_template_versions(template_id,revision)
);
CREATE TABLE convay_private.notification_rule_events(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 rule_id uuid NOT NULL REFERENCES convay_private.notification_rule_catalog(id) ON DELETE RESTRICT,
 revision integer NOT NULL,action text NOT NULL,actor_id uuid NOT NULL,occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE convay_private.notification_rule_requests(
 actor_id uuid NOT NULL,request_id uuid NOT NULL,intent jsonb NOT NULL,response jsonb NOT NULL,
 PRIMARY KEY(actor_id,request_id)
);
CREATE TABLE convay_private.notification_rule_runs(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),rule_id uuid NOT NULL,rule_revision integer NOT NULL,
 meeting_record_id text NOT NULL,meeting_revision bigint NOT NULL,status text NOT NULL
   CHECK(status IN ('processing','delivered','failed')),recipient_count integer NOT NULL DEFAULT 0,
 attempt integer NOT NULL DEFAULT 1,failure_code text,created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(rule_id,rule_revision,meeting_record_id,meeting_revision),
 FOREIGN KEY(rule_id,rule_revision) REFERENCES convay_private.notification_rule_versions(rule_id,revision)
);
CREATE TABLE convay_private.notification_rule_deliveries(
 run_id uuid NOT NULL REFERENCES convay_private.notification_rule_runs(id) ON DELETE RESTRICT,
 recipient_id uuid NOT NULL,notification_id uuid NOT NULL,
 PRIMARY KEY(run_id,recipient_id)
);
ALTER TABLE convay_private.notification_rule_catalog ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.notification_rule_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.notification_rule_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.notification_rule_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.notification_rule_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.notification_rule_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.notification_rule_catalog,convay_private.notification_rule_versions,
 convay_private.notification_rule_events,convay_private.notification_rule_requests,
 convay_private.notification_rule_runs,convay_private.notification_rule_deliveries
 FROM public,anon,authenticated,service_role;

CREATE FUNCTION convay_private.notification_rule_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN RAISE EXCEPTION 'Notification rule history is immutable' USING errcode='23514'; END $$;
REVOKE ALL ON FUNCTION convay_private.notification_rule_immutable() FROM public,anon,authenticated,service_role;
CREATE TRIGGER notification_rule_version_immutable BEFORE UPDATE OR DELETE
 ON convay_private.notification_rule_versions FOR EACH ROW EXECUTE FUNCTION convay_private.notification_rule_immutable();
CREATE TRIGGER notification_rule_event_immutable BEFORE UPDATE OR DELETE
 ON convay_private.notification_rule_events FOR EACH ROW EXECUTE FUNCTION convay_private.notification_rule_immutable();
CREATE TRIGGER notification_rule_delivery_immutable BEFORE UPDATE OR DELETE
 ON convay_private.notification_rule_deliveries FOR EACH ROW EXECUTE FUNCTION convay_private.notification_rule_immutable();

-- Use the same active workspace membership and existing meeting-view permission
-- for each recipient that the meeting surface requires.
CREATE FUNCTION convay_private.notification_rule_recipient_allowed(t uuid,u uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(
  SELECT 1 FROM public.user_profiles p WHERE p.user_id=u AND p.account_status='active'
   AND (p.account_role='super_admin' OR EXISTS(
    SELECT 1 FROM public.convay_user_roles ur JOIN public.convay_roles r ON r.id=ur.role_id
     JOIN public.convay_role_permissions rp ON rp.role_id=r.id
     JOIN public.convay_permissions cp ON cp.id=rp.permission_id
    WHERE ur.user_id=u AND r.status='Active' AND cp.id='mtg_view' AND cp.status='Active'))
   AND (CASE WHEN t IS NULL THEN p.account_role='super_admin' OR NOT EXISTS(
     SELECT 1 FROM convay_private.tenant_memberships m JOIN convay_private.tenants w ON w.id=m.tenant_id
     WHERE m.user_id=u AND m.membership_state='active' AND m.revoked_at IS NULL AND w.lifecycle_state<>'offboarded')
    ELSE EXISTS(SELECT 1 FROM convay_private.tenant_memberships m JOIN convay_private.tenants w ON w.id=m.tenant_id
     WHERE m.tenant_id=t AND m.user_id=u AND m.membership_state='active' AND m.revoked_at IS NULL
      AND m.revision>0 AND w.lifecycle_state='active') END)
 )
$$;
REVOKE ALL ON FUNCTION convay_private.notification_rule_recipient_allowed(uuid,uuid)
 FROM public,anon,authenticated,service_role;

CREATE FUNCTION convay_private.dispatch_notification_rule(
 m public.convay_entity_records,p_rule uuid,p_revision integer,p_retry boolean
) RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE c convay_private.notification_rule_catalog%ROWTYPE;
 v convay_private.notification_rule_versions%ROWTYPE;
 t convay_private.communication_template_versions%ROWTYPE;
 run convay_private.notification_rule_runs%ROWTYPE; roster jsonb; item jsonb; uid uuid;
 recipient_name text; values_json jsonb; title text; body text; notification uuid; delivered integer:=0;
BEGIN
 SELECT * INTO STRICT c FROM convay_private.notification_rule_catalog WHERE id=p_rule FOR SHARE;
 IF c.tenant_id IS DISTINCT FROM m.tenant_id OR c.archived OR c.active_revision IS DISTINCT FROM p_revision
   OR m.entity_key<>'bms.meetings' OR m.payload->>'approval_status' IS DISTINCT FROM 'Scheduled'
 THEN RAISE EXCEPTION 'Active rule and scheduled meeting required' USING errcode='23514'; END IF;
 SELECT * INTO STRICT v FROM convay_private.notification_rule_versions WHERE rule_id=c.id AND revision=p_revision;
 INSERT INTO convay_private.notification_rule_runs(rule_id,rule_revision,meeting_record_id,meeting_revision,status)
  VALUES(c.id,p_revision,m.record_id,m.revision,'processing') ON CONFLICT DO NOTHING RETURNING * INTO run;
 IF NOT FOUND THEN
  SELECT * INTO STRICT run FROM convay_private.notification_rule_runs
   WHERE rule_id=c.id AND rule_revision=p_revision AND meeting_record_id=m.record_id AND meeting_revision=m.revision
   FOR UPDATE;
  IF NOT p_retry OR run.status<>'failed' THEN RETURN run.id; END IF;
  UPDATE convay_private.notification_rule_runs SET status='processing',attempt=attempt+1,failure_code=NULL,
   updated_at=now() WHERE id=run.id RETURNING * INTO run;
 END IF;
 -- Keep the meeting transition intact if optional notification delivery fails.
 -- The subtransaction rolls back every inbox insert on failure.
 BEGIN
  PERFORM 1 FROM convay_private.communication_templates x
   WHERE x.id=v.template_id AND x.tenant_id IS NOT DISTINCT FROM c.tenant_id
    AND x.trigger_event=c.trigger_event AND x.channel IN ('System Notification','Portal Alert')
    AND x.active_revision=v.template_revision AND NOT x.archived FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Template is no longer active' USING errcode='23514'; END IF;
  SELECT * INTO STRICT t FROM convay_private.communication_template_versions
   WHERE template_id=v.template_id AND revision=v.template_revision;
  roster:=convay_private.premeeting_roster(m);
  IF jsonb_typeof(roster) IS DISTINCT FROM 'array' OR jsonb_array_length(roster) NOT BETWEEN 1 AND 200
  THEN RAISE EXCEPTION 'Canonical roster required' USING errcode='23514'; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(roster) LOOP
   IF coalesce(item->>'user_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   THEN RAISE EXCEPTION 'Invalid recipient' USING errcode='23514'; END IF;
   uid:=(item->>'user_id')::uuid;
   IF convay_private.notification_rule_recipient_allowed(c.tenant_id,uid) IS NOT TRUE
   THEN RAISE EXCEPTION 'Recipient meeting access denied' USING errcode='42501'; END IF;
   SELECT display_name INTO recipient_name FROM public.user_profiles WHERE user_id=uid;
   values_json:=jsonb_strip_nulls(jsonb_build_object(
    'meeting_title',m.payload->>'meeting_title','meeting_date',m.payload->>'meeting_date',
    'start_time',m.payload->>'start_time','time_zone',m.payload->>'time_zone',
    'meeting_id',m.payload->>'meeting_id','recipient_name',recipient_name));
   title:=convay_private.render_communication_text(t.subject,values_json);
   body:=convay_private.render_communication_text(t.body,values_json);
   IF length(title)>180 THEN RAISE EXCEPTION 'Rendered subject too long' USING errcode='22023'; END IF;
   INSERT INTO public.convay_user_notifications(recipient_user_id,type,priority,title,message,module,destination)
    VALUES(uid,'system','low',title,body,'Board Meeting','{"main":"home","sub":"notifications"}'::jsonb)
    RETURNING id INTO notification;
   INSERT INTO convay_private.notification_rule_deliveries(run_id,recipient_id,notification_id)
    VALUES(run.id,uid,notification);
   delivered:=delivered+1;
  END LOOP;
  UPDATE convay_private.notification_rule_runs SET status='delivered',recipient_count=delivered,
   failure_code=NULL,updated_at=now() WHERE id=run.id;
 EXCEPTION WHEN OTHERS THEN
  UPDATE convay_private.notification_rule_runs SET status='failed',recipient_count=0,
   failure_code=SQLSTATE,updated_at=now() WHERE id=run.id;
 END;
 RETURN run.id;
END $$;
REVOKE ALL ON FUNCTION convay_private.dispatch_notification_rule(public.convay_entity_records,uuid,integer,boolean)
 FROM public,anon,authenticated,service_role;

CREATE FUNCTION convay_private.on_meeting_scheduled_notification_rule() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE c convay_private.notification_rule_catalog%ROWTYPE;
BEGIN
 IF NEW.entity_key<>'bms.meetings' OR NEW.payload->>'approval_status' IS DISTINCT FROM 'Scheduled'
   OR OLD.payload->>'approval_status' IS NOT DISTINCT FROM 'Scheduled' THEN RETURN NEW; END IF;
 SELECT * INTO c FROM convay_private.notification_rule_catalog
  WHERE tenant_id IS NOT DISTINCT FROM NEW.tenant_id AND trigger_event='Meeting Scheduled'
   AND active_revision IS NOT NULL AND NOT archived FOR SHARE;
 IF FOUND THEN PERFORM convay_private.dispatch_notification_rule(NEW,c.id,c.active_revision,false); END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION convay_private.on_meeting_scheduled_notification_rule() FROM public,anon,authenticated,service_role;
CREATE TRIGGER convay_meeting_scheduled_notification_rule AFTER UPDATE OF payload ON public.convay_entity_records
 FOR EACH ROW EXECUTE FUNCTION convay_private.on_meeting_scheduled_notification_rule();

CREATE FUNCTION public.convay_notification_rule_scopes() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT EXISTS(SELECT 1 FROM public.user_profiles
   WHERE user_id=auth.uid() AND account_role='super_admin' AND account_status='active')
 THEN RAISE EXCEPTION 'Platform administrator required' USING errcode='42501'; END IF;
 RETURN public.convay_communication_template_scopes('notifications');
END $$;
REVOKE ALL ON FUNCTION public.convay_notification_rule_scopes() FROM public,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_notification_rule_scopes() TO authenticated;

CREATE FUNCTION public.convay_notification_rule_manage(p_action text,p_tenant_id uuid,p_payload jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); c convay_private.notification_rule_catalog%ROWTYPE;
 v convay_private.notification_rule_versions%ROWTYPE; t convay_private.communication_templates%ROWTYPE;
 prior convay_private.notification_rule_requests%ROWTYPE; run convay_private.notification_rule_runs%ROWTYPE;
 m public.convay_entity_records%ROWTYPE; req uuid; rid uuid; tid uuid; expected integer;
 intent jsonb; result jsonb; rule_name text;
BEGIN
 IF a IS NULL OR NOT EXISTS(SELECT 1 FROM public.user_profiles WHERE user_id=a
   AND account_role='super_admin' AND account_status='active')
   OR convay_private.has_permission('admin_notifications') IS NOT TRUE
   OR (p_tenant_id IS NULL AND convay_private.legacy_unscoped_authorized() IS NOT TRUE)
   OR (p_tenant_id IS NOT NULL AND convay_private.tenant_member_active(p_tenant_id) IS NOT TRUE)
 THEN RAISE EXCEPTION 'Notification rule workspace access denied' USING errcode='42501'; END IF;
 IF p_payload IS NULL OR jsonb_typeof(p_payload)<>'object' OR coalesce(p_action,'') NOT IN
  ('list','templates','history','create','revise','activate','deactivate','archive','retry')
 THEN RAISE EXCEPTION 'Invalid notification rule request' USING errcode='22023'; END IF;
 IF p_action='list' THEN
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',rc.id,'name',rv.name,'trigger_event',rc.trigger_event,
   'channel',ct.channel,'template_id',rv.template_id,'template_revision',rv.template_revision,
   'version',rc.current_revision,'active_revision',rc.active_revision,
   'status',CASE WHEN rc.archived THEN 'Archived' WHEN rc.active_revision IS NOT NULL THEN 'Active'
    WHEN EXISTS(SELECT 1 FROM convay_private.notification_rule_events e WHERE e.rule_id=rc.id AND e.action='activate')
      THEN 'Inactive' ELSE 'Draft' END,
   'updated_at',rc.updated_at) ORDER BY rc.updated_at DESC,rc.id),'[]'::jsonb) INTO result
  FROM convay_private.notification_rule_catalog rc JOIN convay_private.notification_rule_versions rv
    ON rv.rule_id=rc.id AND rv.revision=rc.current_revision
   JOIN convay_private.communication_templates ct ON ct.id=rv.template_id
  WHERE rc.tenant_id IS NOT DISTINCT FROM p_tenant_id;
  RETURN result;
 ELSIF p_action='templates' THEN
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',ct.id,'name',tv.name,'channel',ct.channel,
   'revision',ct.active_revision) ORDER BY tv.name,ct.id),'[]'::jsonb) INTO result
  FROM convay_private.communication_templates ct JOIN convay_private.communication_template_versions tv
   ON tv.template_id=ct.id AND tv.revision=ct.active_revision
  WHERE ct.tenant_id IS NOT DISTINCT FROM p_tenant_id AND ct.trigger_event='Meeting Scheduled'
   AND ct.channel IN ('System Notification','Portal Alert') AND ct.active_revision IS NOT NULL AND NOT ct.archived;
  RETURN result;
 END IF;
 IF p_action='history' THEN
  IF coalesce(p_payload->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  THEN RAISE EXCEPTION 'Rule identity required' USING errcode='22023'; END IF;
  rid:=(p_payload->>'id')::uuid;
  SELECT * INTO c FROM convay_private.notification_rule_catalog
   WHERE id=rid AND tenant_id IS NOT DISTINCT FROM p_tenant_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Rule unavailable' USING errcode='42501'; END IF;
  RETURN jsonb_build_object(
   'versions',(SELECT coalesce(jsonb_agg(jsonb_build_object('revision',x.revision,'name',x.name,
     'template_id',x.template_id,'template_revision',x.template_revision,'created_at',x.created_at)
     ORDER BY x.revision DESC),'[]'::jsonb) FROM convay_private.notification_rule_versions x WHERE x.rule_id=rid),
   'events',(SELECT coalesce(jsonb_agg(jsonb_build_object('action',x.action,'revision',x.revision,
     'occurred_at',x.occurred_at) ORDER BY x.id DESC),'[]'::jsonb)
     FROM convay_private.notification_rule_events x WHERE x.rule_id=rid),
   'runs',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.id,'status',x.status,'count',x.recipient_count,
     'attempt',x.attempt,'failure_code',x.failure_code,'updated_at',x.updated_at) ORDER BY x.created_at DESC,x.id),'[]'::jsonb)
     FROM convay_private.notification_rule_runs x WHERE x.rule_id=rid));
 END IF;
 IF coalesce(p_payload->>'request_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 THEN RAISE EXCEPTION 'Request identity required' USING errcode='22023'; END IF;
 req:=(p_payload->>'request_id')::uuid;
 intent:=jsonb_build_object('action',p_action,'tenant_id',p_tenant_id,'payload',p_payload-'request_id');
 PERFORM pg_advisory_xact_lock(hashtextextended('convay-notification-rule:'||a::text,0));
 SELECT * INTO prior FROM convay_private.notification_rule_requests WHERE actor_id=a AND request_id=req;
 IF FOUND THEN
  IF prior.intent IS DISTINCT FROM intent THEN RAISE EXCEPTION 'Request identity conflict' USING errcode='23505'; END IF;
  RETURN prior.response;
 END IF;
 IF p_action='retry' THEN
  IF coalesce(p_payload->>'run_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  THEN RAISE EXCEPTION 'Run identity required' USING errcode='22023'; END IF;
  SELECT x.* INTO run FROM convay_private.notification_rule_runs x
   JOIN convay_private.notification_rule_catalog y ON y.id=x.rule_id
   WHERE x.id=(p_payload->>'run_id')::uuid AND y.tenant_id IS NOT DISTINCT FROM p_tenant_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Run unavailable' USING errcode='42501'; END IF;
  SELECT * INTO m FROM public.convay_entity_records WHERE entity_key='bms.meetings'
   AND record_id=run.meeting_record_id AND tenant_id IS NOT DISTINCT FROM p_tenant_id
   AND revision=run.meeting_revision FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Meeting version changed' USING errcode='40001'; END IF;
  PERFORM convay_private.dispatch_notification_rule(m,run.rule_id,run.rule_revision,true);
  SELECT * INTO STRICT run FROM convay_private.notification_rule_runs WHERE id=run.id;
  result:=jsonb_build_object('id',run.id,'status',run.status);
 ELSE
  IF p_action<>'create' THEN
   IF coalesce(p_payload->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR coalesce(p_payload->>'expected_revision','') !~ '^[1-9][0-9]{0,6}$'
     OR NOT (p_payload ? 'expected_active_revision')
   THEN RAISE EXCEPTION 'Expected rule version required' USING errcode='22023'; END IF;
   SELECT * INTO c FROM convay_private.notification_rule_catalog
    WHERE id=(p_payload->>'id')::uuid AND tenant_id IS NOT DISTINCT FROM p_tenant_id FOR UPDATE;
   IF NOT FOUND OR c.archived THEN RAISE EXCEPTION 'Rule unavailable or archived' USING errcode='23514'; END IF;
   expected:=(p_payload->>'expected_revision')::integer;
   IF c.current_revision<>expected OR coalesce(p_payload->>'expected_active_revision','null')
     IS DISTINCT FROM coalesce(c.active_revision::text,'null')
   THEN RAISE EXCEPTION 'Rule version changed' USING errcode='40001'; END IF;
  END IF;
  IF p_action IN ('create','revise') THEN
   rule_name:=btrim(p_payload->>'name');
   IF coalesce(length(rule_name),0) NOT BETWEEN 3 AND 160
     OR coalesce(p_payload->>'template_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   THEN RAISE EXCEPTION 'Valid name and active template required' USING errcode='22023'; END IF;
   tid:=(p_payload->>'template_id')::uuid;
   SELECT * INTO t FROM convay_private.communication_templates WHERE id=tid
    AND tenant_id IS NOT DISTINCT FROM p_tenant_id AND trigger_event='Meeting Scheduled'
    AND channel IN ('System Notification','Portal Alert') AND active_revision IS NOT NULL AND NOT archived FOR SHARE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Active in-app template required' USING errcode='23514'; END IF;
   IF p_action='create' THEN
    INSERT INTO convay_private.notification_rule_catalog(tenant_id,trigger_event,created_by)
     VALUES(p_tenant_id,'Meeting Scheduled',a) RETURNING * INTO c;
   ELSE
    UPDATE convay_private.notification_rule_catalog SET current_revision=current_revision+1,updated_at=now()
     WHERE id=c.id RETURNING * INTO c;
   END IF;
   INSERT INTO convay_private.notification_rule_versions(rule_id,revision,name,template_id,template_revision,created_by)
    VALUES(c.id,c.current_revision,rule_name,t.id,t.active_revision,a);
  ELSIF p_action='activate' THEN
   SELECT * INTO STRICT v FROM convay_private.notification_rule_versions WHERE rule_id=c.id AND revision=c.current_revision;
   PERFORM 1 FROM convay_private.communication_templates x WHERE x.id=v.template_id
    AND x.tenant_id IS NOT DISTINCT FROM p_tenant_id AND x.trigger_event=c.trigger_event
    AND x.channel IN ('System Notification','Portal Alert') AND x.active_revision=v.template_revision AND NOT x.archived FOR SHARE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Template changed. Revise the rule first.' USING errcode='40001'; END IF;
   UPDATE convay_private.notification_rule_catalog SET active_revision=current_revision,updated_at=now()
    WHERE id=c.id RETURNING * INTO c;
  ELSIF p_action='deactivate' THEN
   UPDATE convay_private.notification_rule_catalog SET active_revision=NULL,updated_at=now() WHERE id=c.id RETURNING * INTO c;
  ELSIF p_action='archive' THEN
   UPDATE convay_private.notification_rule_catalog SET active_revision=NULL,archived=true,updated_at=now()
    WHERE id=c.id RETURNING * INTO c;
  END IF;
  INSERT INTO convay_private.notification_rule_events(rule_id,revision,action,actor_id)
   VALUES(c.id,c.current_revision,p_action,a);
  result:=jsonb_build_object('id',c.id,'revision',c.current_revision,'active_revision',c.active_revision);
 END IF;
 INSERT INTO convay_private.notification_rule_requests(actor_id,request_id,intent,response) VALUES(a,req,intent,result);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.convay_notification_rule_manage(text,uuid,jsonb) FROM public,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_notification_rule_manage(text,uuid,jsonb) TO authenticated;
