-- AD-08. Presentation overrides never change a machine status or a transition.
-- The catalogue follows the existing meeting action resolver and badge labels.
CREATE FUNCTION convay_private.meeting_status_catalog()
RETURNS TABLE(status_key text,default_label text,default_tone text)
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT * FROM (VALUES
    ('draft','Draft','neutral'),('pending approval','Pending Approval','warning'),
    ('revision requested','Revision Requested','warning'),('rejected','Rejected','error'),
    ('approved','Approved','success'),('scheduled','Scheduled','warning'),
    ('rescheduled','Rescheduled','warning'),('in progress','In Progress','warning'),
    ('awaiting minutes','Awaiting Minutes','warning'),('minutes approved','Minutes Approved','success'),
    ('awaiting closure','Awaiting Closure','warning'),('completed','Completed','success'),
    ('cancelled','Cancelled','error'),('postponed','Postponed','warning'),
    ('paused','Paused','warning'),('published','Published','success'),
    ('ready to start','Ready to Start','neutral'),('on break','On Break','neutral'),
    ('adjourned','Adjourned','warning'),('archived','Archived','secondary')
  ) v(status_key,default_label,default_tone)
$$;
REVOKE ALL ON FUNCTION convay_private.meeting_status_catalog() FROM PUBLIC,anon,authenticated,service_role;

CREATE TABLE convay_private.meeting_status_presentations (
  scope_key text NOT NULL, status_key text NOT NULL, tenant_id uuid,
  enabled boolean NOT NULL, label_en text, label_bn text, tone text,
  revision bigint NOT NULL CHECK(revision>0), updated_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(scope_key,status_key),
  CHECK(scope_key=coalesce(tenant_id::text,'legacy')),
  CHECK(NOT enabled OR (length(btrim(label_en)) BETWEEN 1 AND 80
    AND (label_bn IS NULL OR length(btrim(label_bn)) BETWEEN 1 AND 80)
    AND tone IN ('success','warning','error','secondary','neutral')))
);
CREATE TABLE convay_private.meeting_status_presentation_changes (
  scope_key text NOT NULL,status_key text NOT NULL,revision bigint NOT NULL,
  actor_id uuid NOT NULL,request_id uuid NOT NULL,intent jsonb NOT NULL,receipt jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(scope_key,status_key,revision),UNIQUE(scope_key,actor_id,request_id)
);
ALTER TABLE convay_private.meeting_status_presentations ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.meeting_status_presentation_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.meeting_status_presentations,
  convay_private.meeting_status_presentation_changes FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.meeting_status_admin(p_tenant uuid)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid();
BEGIN
  IF a IS NULL OR NOT EXISTS(SELECT 1 FROM public.user_profiles p
    WHERE p.user_id=a AND p.account_status='active' AND p.account_role='super_admin' FOR SHARE)
  THEN RAISE EXCEPTION 'Active platform Super Admin required' USING errcode='42501'; END IF;
  PERFORM convay_private.premeeting_actor(p_tenant,'admin_config');
  RETURN a;
END $$;
REVOKE ALL ON FUNCTION convay_private.meeting_status_admin(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.convay_meeting_status_admin_read(p_tenant uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE k text:=coalesce(p_tenant::text,'legacy'); result jsonb;
BEGIN
  PERFORM convay_private.meeting_status_admin(p_tenant);
  SELECT coalesce(jsonb_agg(jsonb_build_object('status_key',c.status_key,
    'default_label',c.default_label,'default_tone',c.default_tone,'enabled',coalesce(s.enabled,false),
    'label_en',s.label_en,'label_bn',s.label_bn,'tone',s.tone,'revision',coalesce(s.revision,0))
    ORDER BY c.status_key),'[]'::jsonb) INTO result
  FROM convay_private.meeting_status_catalog() c
  LEFT JOIN convay_private.meeting_status_presentations s ON s.scope_key=k AND s.status_key=c.status_key;
  RETURN jsonb_build_object('tenant_id',p_tenant,'statuses',result);
END $$;

CREATE FUNCTION public.convay_meeting_status_presentations(p_tenant uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE k text:=coalesce(p_tenant::text,'legacy'); result jsonb;
BEGIN
  PERFORM convay_private.premeeting_actor(p_tenant,'mtg_view');
  SELECT coalesce(jsonb_agg(jsonb_build_object('status_key',s.status_key,'label_en',s.label_en,
    'label_bn',s.label_bn,'tone',s.tone) ORDER BY s.status_key),'[]'::jsonb) INTO result
  FROM convay_private.meeting_status_presentations s WHERE s.scope_key=k AND s.enabled;
  RETURN jsonb_build_object('tenant_id',p_tenant,'statuses',result);
END $$;

CREATE FUNCTION public.convay_meeting_status_configure(
  p_tenant uuid,p_status_key text,p_expected_revision bigint,p_request_id uuid,
  p_enabled boolean,p_label_en text,p_label_bn text,p_tone text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid; k text:=coalesce(p_tenant::text,'legacy');
  s convay_private.meeting_status_presentations%ROWTYPE;
  prior convay_private.meeting_status_presentation_changes%ROWTYPE;
  intent jsonb; receipt jsonb; en text:=nullif(btrim(p_label_en),''); bn text:=nullif(btrim(p_label_bn),'');
BEGIN
  a:=convay_private.meeting_status_admin(p_tenant);
  IF p_request_id IS NULL OR p_expected_revision IS NULL OR p_expected_revision<0 OR p_enabled IS NULL
    OR NOT EXISTS(SELECT 1 FROM convay_private.meeting_status_catalog() c WHERE c.status_key=p_status_key)
    OR (p_enabled AND (en IS NULL OR length(en)>80 OR length(coalesce(bn,''))>80
      OR p_tone IS NULL OR p_tone NOT IN ('success','warning','error','secondary','neutral')))
  THEN RAISE EXCEPTION 'Invalid meeting status presentation' USING errcode='22023'; END IF;
  IF NOT p_enabled THEN en:=NULL; bn:=NULL; p_tone:=NULL; END IF;
  intent:=jsonb_build_object('status_key',p_status_key,'expected_revision',p_expected_revision,
    'enabled',p_enabled,'label_en',en,'label_bn',bn,'tone',p_tone);
  PERFORM pg_advisory_xact_lock(hashtextextended('convay-meeting-status:'||k,0));
  SELECT * INTO prior FROM convay_private.meeting_status_presentation_changes
    WHERE scope_key=k AND actor_id=a AND request_id=p_request_id;
  IF FOUND THEN
    IF prior.intent IS DISTINCT FROM intent THEN
      RAISE EXCEPTION 'Status request ID reused with different input' USING errcode='23505'; END IF;
    RETURN prior.receipt;
  END IF;
  SELECT * INTO s FROM convay_private.meeting_status_presentations
    WHERE scope_key=k AND status_key=p_status_key FOR UPDATE;
  IF coalesce(s.revision,0)<>p_expected_revision THEN
    RAISE EXCEPTION 'Status presentation changed; reload before saving' USING errcode='40001'; END IF;
  INSERT INTO convay_private.meeting_status_presentations
    (scope_key,status_key,tenant_id,enabled,label_en,label_bn,tone,revision,updated_by)
  VALUES(k,p_status_key,p_tenant,p_enabled,en,bn,p_tone,p_expected_revision+1,a)
  ON CONFLICT(scope_key,status_key) DO UPDATE SET enabled=excluded.enabled,label_en=excluded.label_en,
    label_bn=excluded.label_bn,tone=excluded.tone,revision=excluded.revision,
    updated_by=excluded.updated_by,updated_at=clock_timestamp();
  receipt:=jsonb_build_object('tenant_id',p_tenant,'status_key',p_status_key,
    'revision',p_expected_revision+1,'request_id',p_request_id,'enabled',p_enabled,
    'label_en',en,'label_bn',bn,'tone',p_tone);
  INSERT INTO convay_private.meeting_status_presentation_changes
    (scope_key,status_key,revision,actor_id,request_id,intent,receipt)
  VALUES(k,p_status_key,p_expected_revision+1,a,p_request_id,intent,receipt);
  RETURN receipt;
END $$;
REVOKE ALL ON FUNCTION public.convay_meeting_status_admin_read(uuid),
  public.convay_meeting_status_presentations(uuid),
  public.convay_meeting_status_configure(uuid,text,bigint,uuid,boolean,text,text,text)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_meeting_status_admin_read(uuid),
  public.convay_meeting_status_presentations(uuid),
  public.convay_meeting_status_configure(uuid,text,bigint,uuid,boolean,text,text,text)
  TO authenticated;
