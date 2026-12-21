-- AD-13 / NI-02. Versioned, workspace-owned communication templates.
-- No provider is installed or enabled by this migration.
CREATE TABLE convay_private.communication_templates (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid REFERENCES convay_private.tenants(id) ON DELETE RESTRICT,
 channel text NOT NULL CHECK(channel IN ('Email','SMS','System Notification','Portal Alert')),
 trigger_event text NOT NULL CHECK(trigger_event IN ('Meeting Scheduled','RSVP Pending','Agenda Published',
   'Board Pack Released','Minutes Distributed','Action Due Soon','Meeting Cancelled','Approval Requested','Resolution Published')),
 language text NOT NULL CHECK(language IN ('English','Bengali','Both')),
 current_revision integer NOT NULL DEFAULT 1 CHECK(current_revision>0),
 active_revision integer CHECK(active_revision>0 AND active_revision<=current_revision),
 archived boolean NOT NULL DEFAULT false,
 created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(NOT archived OR active_revision IS NULL)
);
CREATE UNIQUE INDEX communication_template_active_scope ON convay_private.communication_templates
 (coalesce(tenant_id,'00000000-0000-0000-0000-000000000000'::uuid),channel,trigger_event)
 WHERE active_revision IS NOT NULL AND NOT archived;
CREATE TABLE convay_private.communication_template_versions (
 template_id uuid NOT NULL REFERENCES convay_private.communication_templates(id) ON DELETE RESTRICT,
 revision integer NOT NULL CHECK(revision>0), name text NOT NULL,
 subject text NOT NULL, body text NOT NULL, created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(template_id,revision)
);
ALTER TABLE convay_private.communication_templates ADD CONSTRAINT communication_template_active_version_fk
 FOREIGN KEY(id,active_revision) REFERENCES convay_private.communication_template_versions(template_id,revision)
 DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE convay_private.communication_template_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 template_id uuid NOT NULL REFERENCES convay_private.communication_templates(id) ON DELETE RESTRICT,
 actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT, action text NOT NULL,
 revision integer NOT NULL, occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE convay_private.communication_template_requests (
 actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT, request_id uuid NOT NULL,
 intent jsonb NOT NULL, response jsonb NOT NULL, PRIMARY KEY(actor_id,request_id)
);
CREATE TABLE convay_private.meeting_communication_pins (
 outbox_id uuid PRIMARY KEY REFERENCES convay_private.meeting_invitation_outbox(id) ON DELETE RESTRICT,
 template_id uuid NOT NULL, revision integer NOT NULL,
 FOREIGN KEY(template_id,revision) REFERENCES convay_private.communication_template_versions(template_id,revision) ON DELETE RESTRICT
);
ALTER TABLE convay_private.communication_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.communication_template_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.communication_template_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.communication_template_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.meeting_communication_pins ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.communication_templates,convay_private.communication_template_versions,
 convay_private.communication_template_events,convay_private.communication_template_requests,
 convay_private.meeting_communication_pins FROM public,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE convay_private.communication_template_events_id_seq FROM public,anon,authenticated,service_role;

CREATE FUNCTION convay_private.immutable_communication_version() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN RAISE EXCEPTION 'Communication history is immutable' USING errcode='42501'; END $$;
REVOKE ALL ON FUNCTION convay_private.immutable_communication_version() FROM public,anon,authenticated,service_role;
CREATE TRIGGER communication_version_immutable BEFORE UPDATE OR DELETE
 ON convay_private.communication_template_versions FOR EACH ROW EXECUTE FUNCTION convay_private.immutable_communication_version();
CREATE TRIGGER communication_event_immutable BEFORE UPDATE OR DELETE
 ON convay_private.communication_template_events FOR EACH ROW EXECUTE FUNCTION convay_private.immutable_communication_version();
CREATE TRIGGER communication_pin_immutable BEFORE UPDATE OR DELETE
 ON convay_private.meeting_communication_pins FOR EACH ROW EXECUTE FUNCTION convay_private.immutable_communication_version();

-- Only these public, meeting-specific values may be interpolated. No arbitrary
-- database lookup, expressions, HTML or recipient lists are evaluated.
CREATE FUNCTION convay_private.validate_communication_text(p_text text,p_max integer) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE token text; remainder text;
BEGIN
 IF p_text IS NULL OR length(btrim(p_text)) NOT BETWEEN 1 AND p_max THEN
  RAISE EXCEPTION 'Template text is required and must fit the field limit' USING errcode='22023'; END IF;
 FOR token IN SELECT (regexp_matches(p_text,'\{\{([a-z_]+)\}\}','g'))[1] LOOP
  IF token NOT IN ('meeting_title','meeting_date','start_time','time_zone','meeting_id','recipient_name') THEN
   RAISE EXCEPTION 'Unsupported template variable: %',token USING errcode='22023'; END IF;
 END LOOP;
 remainder:=regexp_replace(p_text,'\{\{[a-z_]+\}\}','','g');
 IF remainder ~ '[{}]' THEN RAISE EXCEPTION 'Invalid template variable syntax' USING errcode='22023'; END IF;
END $$;
CREATE FUNCTION convay_private.render_communication_text(p_text text,p_values jsonb) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE token text; val jsonb; result text:=p_text;
BEGIN
 PERFORM convay_private.validate_communication_text(p_text,4000);
 IF p_values IS NULL OR jsonb_typeof(p_values)<>'object' THEN
  RAISE EXCEPTION 'Template variables must be an object' USING errcode='22023'; END IF;
 FOR token,val IN SELECT key,value FROM jsonb_each(p_values) LOOP
  IF token NOT IN ('meeting_title','meeting_date','start_time','time_zone','meeting_id','recipient_name')
    OR jsonb_typeof(val)<>'string' OR length(val#>>'{}')>512 OR (val#>>'{}') ~ '[{}[:cntrl:]]' THEN
   RAISE EXCEPTION 'Unsupported template variable value' USING errcode='22023'; END IF;
 END LOOP;
 FOR token IN SELECT (regexp_matches(p_text,'\{\{([a-z_]+)\}\}','g'))[1] LOOP
  IF nullif(btrim(p_values->>token),'') IS NULL THEN
   RAISE EXCEPTION 'Missing template variable: %',token USING errcode='22023'; END IF;
  result:=replace(result,'{{'||token||'}}',p_values->>token);
 END LOOP;
 IF length(result)>4000 THEN RAISE EXCEPTION 'Rendered template is too long' USING errcode='22023'; END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION convay_private.validate_communication_text(text,integer),
 convay_private.render_communication_text(text,jsonb) FROM public,anon,authenticated,service_role;

CREATE FUNCTION public.convay_communication_template_scopes(p_surface text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
 IF auth.uid() IS NULL OR coalesce(p_surface,'') NOT IN ('templates','notifications')
   OR convay_private.has_permission(CASE WHEN p_surface='templates' THEN 'admin_templates' ELSE 'admin_notifications' END) IS NOT TRUE
 THEN RAISE EXCEPTION 'Communication template access denied' USING errcode='42501'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('tenant_id',s.tenant_id,'label',s.label) ORDER BY s.label,s.tenant_id),'[]'::jsonb)
 INTO result FROM (
   SELECT NULL::uuid AS tenant_id,'Legacy workspace'::text AS label WHERE convay_private.legacy_unscoped_authorized()
   UNION ALL SELECT t.id,t.display_name FROM convay_private.tenants t JOIN convay_private.tenant_memberships m ON m.tenant_id=t.id
     WHERE m.user_id=auth.uid() AND convay_private.tenant_member_active(t.id)
 ) s;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.convay_communication_template_scopes(text) FROM public,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_communication_template_scopes(text) TO authenticated;

CREATE FUNCTION public.convay_communication_template_manage(p_action text,p_tenant_id uuid,p_payload jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); surface text:=p_payload->>'surface'; root boolean; c convay_private.communication_templates%ROWTYPE;
 v convay_private.communication_template_versions%ROWTYPE; req uuid; prior convay_private.communication_template_requests%ROWTYPE;
 intent jsonb; result jsonb; name_value text; subj text; body_value text; ch text; ev text; lang text; expected integer;
BEGIN
 SELECT p.account_role='super_admin' INTO root FROM public.user_profiles p WHERE p.user_id=a AND p.account_status='active';
 IF a IS NULL OR root IS NULL OR coalesce(surface,'') NOT IN ('templates','notifications')
   OR convay_private.has_permission(CASE WHEN surface='templates' THEN 'admin_templates' ELSE 'admin_notifications' END) IS NOT TRUE
   OR (p_tenant_id IS NULL AND convay_private.legacy_unscoped_authorized() IS NOT TRUE)
   OR (p_tenant_id IS NOT NULL AND convay_private.tenant_member_active(p_tenant_id) IS NOT TRUE) THEN
  RAISE EXCEPTION 'Communication template workspace access denied' USING errcode='42501'; END IF;
 IF p_payload IS NULL OR jsonb_typeof(p_payload)<>'object' OR coalesce(p_action,'') NOT IN
  ('list','read','history','create','revise','activate','deactivate','archive','preview','test') THEN
  RAISE EXCEPTION 'Invalid communication template request' USING errcode='22023'; END IF;
 IF p_action='list' THEN
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.id,'template_id','CT-'||x.id::text,
    'template_name',w.name,'channel',x.channel,'trigger_event',x.trigger_event,'language',x.language,
    'version',x.current_revision,'active_revision',x.active_revision,'status',CASE WHEN x.archived THEN 'Archived'
      WHEN x.active_revision IS NOT NULL THEN 'Active' ELSE 'Draft' END,
    'subject',w.subject,'body',w.body,'created_by',x.created_by,'created_at',x.created_at,'updated_at',x.updated_at)
    ORDER BY x.updated_at DESC,x.id),'[]'::jsonb) INTO result
  FROM convay_private.communication_templates x JOIN convay_private.communication_template_versions w
    ON w.template_id=x.id AND w.revision=x.current_revision
  WHERE x.tenant_id IS NOT DISTINCT FROM p_tenant_id;
  RETURN jsonb_build_object('templates',result);
 END IF;
 IF p_action<>'create' THEN
  IF coalesce(p_payload->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
   RAISE EXCEPTION 'Template ID required' USING errcode='22023'; END IF;
  SELECT * INTO c FROM convay_private.communication_templates x WHERE x.id=(p_payload->>'id')::uuid
   AND x.tenant_id IS NOT DISTINCT FROM p_tenant_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Template unavailable' USING errcode='42501'; END IF;
 END IF;
 IF p_action='history' THEN
  SELECT coalesce(jsonb_agg(jsonb_build_object('revision',w.revision,'name',w.name,'created_at',w.created_at)
    ORDER BY w.revision DESC),'[]'::jsonb) INTO result
  FROM convay_private.communication_template_versions w WHERE w.template_id=c.id;
  RETURN jsonb_build_object('versions',result);
 END IF;
 IF p_action IN ('read','preview') THEN
  IF p_payload ? 'revision' AND coalesce(p_payload->>'revision','') !~ '^[1-9][0-9]{0,6}$' THEN
   RAISE EXCEPTION 'Invalid revision' USING errcode='22023'; END IF;
  SELECT * INTO v FROM convay_private.communication_template_versions w WHERE w.template_id=c.id
    AND w.revision=coalesce((p_payload->>'revision')::integer,c.current_revision);
  IF NOT FOUND THEN RAISE EXCEPTION 'Template version unavailable' USING errcode='P0002'; END IF;
  IF p_action='preview' THEN
   subj:=convay_private.render_communication_text(v.subject,p_payload->'values');
   IF length(subj)>180 THEN RAISE EXCEPTION 'Rendered subject is too long' USING errcode='22023'; END IF;
   RETURN jsonb_build_object('subject',subj,
    'body',convay_private.render_communication_text(v.body,p_payload->'values'),'revision',v.revision);
  END IF;
  RETURN jsonb_build_object('id',c.id,'revision',v.revision,'current_revision',c.current_revision,
   'active_revision',c.active_revision,'archived',c.archived,'channel',c.channel,'trigger_event',c.trigger_event,
   'language',c.language,'name',v.name,'subject',v.subject,'body',v.body);
 END IF;
 IF root IS NOT TRUE THEN RAISE EXCEPTION 'Platform configuration writes require the active Super Admin' USING errcode='42501'; END IF;
 IF coalesce(p_payload->>'request_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
  RAISE EXCEPTION 'Request ID required' USING errcode='22023'; END IF;
 req:=(p_payload->>'request_id')::uuid; intent:=jsonb_build_object('action',p_action,'tenant',p_tenant_id,'payload',p_payload-'request_id');
 PERFORM pg_advisory_xact_lock(hashtextextended('convay-communication:'||a::text,0));
 SELECT * INTO prior FROM convay_private.communication_template_requests WHERE actor_id=a AND request_id=req;
 IF FOUND THEN
  IF prior.intent IS DISTINCT FROM intent THEN RAISE EXCEPTION 'Request ID reused with changed input' USING errcode='23505'; END IF;
  RETURN prior.response;
 END IF;
 IF p_action IN ('create','revise') THEN
  name_value:=btrim(p_payload->>'name'); subj:=btrim(p_payload->>'subject'); body_value:=p_payload->>'body';
  IF coalesce(length(name_value),0) NOT BETWEEN 3 AND 160 OR coalesce(length(subj),0) NOT BETWEEN 1 AND 180
    OR subj ~ E'[\r\n]' THEN RAISE EXCEPTION 'Valid name and single-line subject required' USING errcode='22023'; END IF;
  PERFORM convay_private.validate_communication_text(subj,180);
  PERFORM convay_private.validate_communication_text(body_value,4000);
 END IF;
 IF p_action='create' THEN
  ch:=p_payload->>'channel'; ev:=p_payload->>'trigger_event'; lang:=p_payload->>'language';
  IF coalesce(ch,'') NOT IN ('Email','SMS','System Notification','Portal Alert') OR
   coalesce(ev,'') NOT IN ('Meeting Scheduled','RSVP Pending','Agenda Published','Board Pack Released',
    'Minutes Distributed','Action Due Soon','Meeting Cancelled','Approval Requested','Resolution Published')
   OR coalesce(lang,'') NOT IN ('English','Bengali','Both') THEN
   RAISE EXCEPTION 'Invalid channel, event or language' USING errcode='22023'; END IF;
  INSERT INTO convay_private.communication_templates(tenant_id,channel,trigger_event,language,created_by)
   VALUES(p_tenant_id,ch,ev,lang,a) RETURNING * INTO c;
  INSERT INTO convay_private.communication_template_versions(template_id,revision,name,subject,body,created_by)
   VALUES(c.id,1,name_value,subj,body_value,a);
 ELSE
  SELECT * INTO c FROM convay_private.communication_templates x WHERE x.id=c.id
   AND x.tenant_id IS NOT DISTINCT FROM p_tenant_id FOR UPDATE;
  IF NOT FOUND OR c.archived THEN RAISE EXCEPTION 'Template is unavailable or archived' USING errcode='23514'; END IF;
  IF coalesce(p_payload->>'expected_revision','') !~ '^[1-9][0-9]{0,6}$' THEN
   RAISE EXCEPTION 'Expected revision required' USING errcode='22023'; END IF;
  expected:=(p_payload->>'expected_revision')::integer;
  IF c.current_revision<>expected THEN RAISE EXCEPTION 'Template changed. Reload before saving.' USING errcode='40001'; END IF;
  IF NOT (p_payload ? 'expected_active_revision') OR
    (p_payload->>'expected_active_revision' IS NOT NULL AND
     coalesce(p_payload->>'expected_active_revision','') !~ '^[1-9][0-9]{0,6}$') THEN
   RAISE EXCEPTION 'Expected active revision required' USING errcode='22023'; END IF;
  IF (p_payload->>'expected_active_revision')::integer IS DISTINCT FROM c.active_revision THEN
   RAISE EXCEPTION 'Template activation changed. Reload before saving.' USING errcode='40001'; END IF;
  IF p_action='revise' THEN
   UPDATE convay_private.communication_templates SET current_revision=current_revision+1,updated_at=now() WHERE id=c.id RETURNING * INTO c;
   INSERT INTO convay_private.communication_template_versions(template_id,revision,name,subject,body,created_by)
    VALUES(c.id,c.current_revision,name_value,subj,body_value,a);
  ELSIF p_action='activate' THEN
   IF EXISTS(SELECT 1 FROM convay_private.communication_templates x WHERE x.id<>c.id
     AND x.tenant_id IS NOT DISTINCT FROM c.tenant_id AND x.channel=c.channel AND x.trigger_event=c.trigger_event
     AND x.active_revision IS NOT NULL AND NOT x.archived) THEN
    RAISE EXCEPTION 'Another template is active for this channel and event. Deactivate it first.' USING errcode='23505'; END IF;
   UPDATE convay_private.communication_templates SET active_revision=current_revision,updated_at=now() WHERE id=c.id RETURNING * INTO c;
  ELSIF p_action='deactivate' THEN
   UPDATE convay_private.communication_templates SET active_revision=NULL,updated_at=now() WHERE id=c.id RETURNING * INTO c;
  ELSIF p_action='archive' THEN
   UPDATE convay_private.communication_templates SET active_revision=NULL,archived=true,updated_at=now() WHERE id=c.id RETURNING * INTO c;
  ELSIF p_action='test' THEN
   IF c.channel NOT IN ('System Notification','Portal Alert') THEN
    RAISE EXCEPTION 'External delivery requires its approved provider' USING errcode='23514'; END IF;
   SELECT * INTO STRICT v FROM convay_private.communication_template_versions w WHERE w.template_id=c.id AND w.revision=c.current_revision;
   INSERT INTO public.convay_user_notifications(recipient_user_id,type,priority,title,message,module,destination)
   VALUES(a,'system','low',convay_private.render_communication_text(v.subject,p_payload->'values'),
    convay_private.render_communication_text(v.body,p_payload->'values'),'Board Meeting',
    '{"main":"home","sub":"notifications"}'::jsonb) RETURNING id INTO req;
   result:=jsonb_build_object('id',c.id,'revision',c.current_revision,'notification_id',req);
  END IF;
 END IF;
 IF result IS NULL THEN
  result:=jsonb_build_object('id',c.id,'revision',c.current_revision,'active_revision',c.active_revision,'archived',c.archived);
 END IF;
 INSERT INTO convay_private.communication_template_events(template_id,actor_id,action,revision) VALUES(c.id,a,p_action,c.current_revision);
 INSERT INTO convay_private.communication_template_requests(actor_id,request_id,intent,response)
  VALUES(a,(p_payload->>'request_id')::uuid,intent,result);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.convay_communication_template_manage(text,uuid,jsonb) FROM public,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_communication_template_manage(text,uuid,jsonb) TO authenticated;

-- Pin the active email version when an invitation or reminder is queued.
CREATE FUNCTION convay_private.pin_meeting_communication() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c convay_private.communication_templates%ROWTYPE;
BEGIN
 SELECT * INTO c FROM convay_private.communication_templates x WHERE x.tenant_id IS NOT DISTINCT FROM NEW.tenant_id
   AND x.channel='Email' AND x.trigger_event=CASE NEW.message_kind WHEN 'invitation' THEN 'Meeting Scheduled'
     WHEN 'reminder' THEN 'RSVP Pending' END AND x.active_revision IS NOT NULL AND NOT x.archived;
 IF FOUND THEN INSERT INTO convay_private.meeting_communication_pins(outbox_id,template_id,revision)
  VALUES(NEW.id,c.id,c.active_revision); END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION convay_private.pin_meeting_communication() FROM public,anon,authenticated,service_role;
CREATE TRIGGER pin_meeting_communication AFTER INSERT ON convay_private.meeting_invitation_outbox
 FOR EACH ROW EXECUTE FUNCTION convay_private.pin_meeting_communication();

-- Preserve the existing worker contract and add the pinned text when configured.
ALTER FUNCTION public.convay_premeeting_delivery_worker(text,text,jsonb) SET SCHEMA convay_private;
ALTER FUNCTION convay_private.convay_premeeting_delivery_worker(text,text,jsonb) RENAME TO premeeting_delivery_worker_base;
REVOKE ALL ON FUNCTION convay_private.premeeting_delivery_worker_base(text,text,jsonb) FROM public,anon,authenticated,service_role;
CREATE FUNCTION public.convay_premeeting_delivery_worker(p_action text,p_provider text,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb; v convay_private.communication_template_versions%ROWTYPE; values_json jsonb; recipient text;
BEGIN
 result:=convay_private.premeeting_delivery_worker_base(p_action,p_provider,p_payload);
 IF p_action='claim' AND result->>'state'='dispatching' THEN
  SELECT w.* INTO v FROM convay_private.meeting_communication_pins p
   JOIN convay_private.communication_template_versions w ON w.template_id=p.template_id AND w.revision=p.revision
   WHERE p.outbox_id=(result->>'id')::uuid;
  IF FOUND THEN
   SELECT u.display_name INTO recipient FROM public.user_profiles u
    JOIN convay_private.meeting_invitation_outbox o ON o.user_id=u.user_id WHERE o.id=(result->>'id')::uuid;
   values_json:=jsonb_strip_nulls(jsonb_build_object('meeting_title',result->>'meeting_title','meeting_date',result->>'meeting_date',
    'start_time',result->>'start_time','time_zone',result->>'time_zone','meeting_id',result->>'meeting_id','recipient_name',recipient));
   BEGIN
    IF length(convay_private.render_communication_text(v.subject,values_json))>180 THEN
     RAISE EXCEPTION 'Rendered subject is too long' USING errcode='22023'; END IF;
    result:=result||jsonb_build_object('message_subject',convay_private.render_communication_text(v.subject,values_json),
      'message_body',convay_private.render_communication_text(v.body,values_json),
      'template_id',v.template_id,'template_revision',v.revision);
   EXCEPTION WHEN invalid_parameter_value THEN
    UPDATE convay_private.meeting_invitation_outbox SET state='cancelled',revision=revision+1,
      failure_code='template_values_unavailable',updated_at=clock_timestamp() WHERE id=(result->>'id')::uuid;
    RETURN jsonb_build_object('state','cancelled','id',result->>'id');
   END;
  END IF;
 END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.convay_premeeting_delivery_worker(text,text,jsonb) FROM public,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_premeeting_delivery_worker(text,text,jsonb) TO service_role;
