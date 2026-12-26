-- AD-09. Explicitly configured meeting references are allocated in the same
-- transaction as the meeting insert. Existing meeting IDs and records stay intact.
-- No default numbering policy is activated by this migration.
CREATE TABLE convay_private.meeting_numbering_settings (
  scope_key text PRIMARY KEY,
  tenant_id uuid,
  prefix text NOT NULL CHECK (prefix ~ '^[A-Z][A-Z0-9_-]{0,19}$'),
  minimum_digits integer NOT NULL CHECK (minimum_digits BETWEEN 1 AND 12),
  next_value bigint NOT NULL CHECK (next_value BETWEEN 1 AND 1000000000000),
  revision bigint NOT NULL CHECK (revision > 0),
  updated_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (scope_key = coalesce(tenant_id::text, 'legacy'))
);
CREATE TABLE convay_private.meeting_numbering_changes (
  scope_key text NOT NULL,
  revision bigint NOT NULL,
  actor_id uuid NOT NULL,
  request_id uuid NOT NULL,
  intent jsonb NOT NULL,
  receipt jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (scope_key, revision),
  UNIQUE (scope_key, actor_id, request_id)
);
CREATE TABLE convay_private.meeting_numbering_receipts (
  scope_key text NOT NULL,
  meeting_record_id text NOT NULL,
  reference text NOT NULL,
  prefix text NOT NULL,
  sequence_no bigint NOT NULL CHECK (sequence_no BETWEEN 1 AND 999999999999),
  allocated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (scope_key, meeting_record_id),
  UNIQUE (scope_key, reference),
  UNIQUE (scope_key, prefix, sequence_no)
);
ALTER TABLE convay_private.meeting_numbering_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.meeting_numbering_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.meeting_numbering_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.meeting_numbering_settings,
  convay_private.meeting_numbering_changes, convay_private.meeting_numbering_receipts
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION convay_private.meeting_numbering_admin(p_tenant uuid)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid := auth.uid();
BEGIN
  IF a IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.user_profiles p WHERE p.user_id=a
      AND p.account_status='active' AND p.account_role='super_admin' FOR SHARE
  ) THEN RAISE EXCEPTION 'Active platform Super Admin required' USING errcode='42501'; END IF;
  -- The existing scope helper also checks membership, permissions and legacy access.
  PERFORM convay_private.premeeting_actor(p_tenant,'admin_config');
  RETURN a;
END $$;
REVOKE ALL ON FUNCTION convay_private.meeting_numbering_admin(uuid)
  FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.convay_meeting_numbering_scopes()
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid := auth.uid(); result jsonb;
BEGIN
  IF a IS NULL OR NOT EXISTS (SELECT 1 FROM public.user_profiles p WHERE p.user_id=a
    AND p.account_status='active' AND p.account_role='super_admin') THEN
    RAISE EXCEPTION 'Active platform Super Admin required' USING errcode='42501';
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('tenant_id',s.tenant_id,'label',s.label)
    ORDER BY s.label),'[]'::jsonb) INTO result FROM (
    SELECT NULL::uuid tenant_id,'Legacy workspace'::text label
      WHERE convay_private.legacy_unscoped_authorized()
    UNION ALL
    SELECT t.id,t.display_name FROM convay_private.tenants t
      JOIN convay_private.tenant_memberships m ON m.tenant_id=t.id
      WHERE m.user_id=a AND m.membership_state='active' AND m.revoked_at IS NULL
        AND m.revision>0 AND t.lifecycle_state='active'
  ) s;
  RETURN result;
END $$;

CREATE FUNCTION public.convay_meeting_numbering_read(p_tenant uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE k text := coalesce(p_tenant::text,'legacy'); s convay_private.meeting_numbering_settings%ROWTYPE;
BEGIN
  PERFORM convay_private.meeting_numbering_admin(p_tenant);
  SELECT * INTO s FROM convay_private.meeting_numbering_settings WHERE scope_key=k;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('tenant_id',p_tenant,'revision',0,'configured',false);
  END IF;
  RETURN jsonb_build_object('tenant_id',p_tenant,'revision',s.revision,'configured',true,
    'prefix',s.prefix,'minimum_digits',s.minimum_digits,'next_value',s.next_value,
    'updated_at',s.updated_at);
END $$;

CREATE FUNCTION public.convay_meeting_numbering_configure(
  p_tenant uuid,p_expected_revision bigint,p_request_id uuid,
  p_prefix text,p_minimum_digits integer,p_next_value bigint
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  a uuid; k text := coalesce(p_tenant::text,'legacy');
  s convay_private.meeting_numbering_settings%ROWTYPE;
  old_request convay_private.meeting_numbering_changes%ROWTYPE;
  intent jsonb; receipt jsonb; high_water bigint; next_revision bigint;
BEGIN
  a := convay_private.meeting_numbering_admin(p_tenant);
  IF p_request_id IS NULL OR p_expected_revision IS NULL OR p_expected_revision<0
    OR p_prefix IS NULL OR p_prefix !~ '^[A-Z][A-Z0-9_-]{0,19}$'
    OR p_minimum_digits IS NULL OR p_minimum_digits NOT BETWEEN 1 AND 12
    OR p_next_value IS NULL OR p_next_value NOT BETWEEN 1 AND 999999999999 THEN
    RAISE EXCEPTION 'Invalid numbering configuration' USING errcode='22023';
  END IF;
  intent:=jsonb_build_object('expected_revision',p_expected_revision,'prefix',p_prefix,
    'minimum_digits',p_minimum_digits,'next_value',p_next_value);
  PERFORM pg_advisory_xact_lock(hashtextextended('convay-meeting-numbering:'||k,0));
  SELECT * INTO old_request FROM convay_private.meeting_numbering_changes
    WHERE scope_key=k AND actor_id=a AND request_id=p_request_id;
  IF FOUND THEN
    IF old_request.intent IS DISTINCT FROM intent THEN
      RAISE EXCEPTION 'Numbering request ID reused with different input' USING errcode='23505';
    END IF;
    RETURN old_request.receipt;
  END IF;
  SELECT * INTO s FROM convay_private.meeting_numbering_settings WHERE scope_key=k FOR UPDATE;
  IF coalesce(s.revision,0) <> p_expected_revision THEN
    RAISE EXCEPTION 'Numbering configuration changed; reload before saving' USING errcode='40001';
  END IF;
  SELECT coalesce(max(sequence_no),0) INTO high_water
    FROM convay_private.meeting_numbering_receipts WHERE scope_key=k AND prefix=p_prefix;
  IF p_next_value <= high_water OR
     (s.prefix=p_prefix AND p_next_value < s.next_value) THEN
    RAISE EXCEPTION 'Meeting sequences cannot be reused or moved backwards' USING errcode='23514';
  END IF;
  next_revision:=p_expected_revision+1;
  INSERT INTO convay_private.meeting_numbering_settings
    (scope_key,tenant_id,prefix,minimum_digits,next_value,revision,updated_by)
  VALUES(k,p_tenant,p_prefix,p_minimum_digits,p_next_value,next_revision,a)
  ON CONFLICT(scope_key) DO UPDATE SET prefix=excluded.prefix,minimum_digits=excluded.minimum_digits,
    next_value=excluded.next_value,revision=excluded.revision,updated_by=excluded.updated_by,
    updated_at=clock_timestamp();
  receipt:=jsonb_build_object('tenant_id',p_tenant,'revision',next_revision,'prefix',p_prefix,
    'minimum_digits',p_minimum_digits,'next_value',p_next_value,'request_id',p_request_id);
  INSERT INTO convay_private.meeting_numbering_changes(scope_key,revision,actor_id,request_id,intent,receipt)
    VALUES(k,next_revision,a,p_request_id,intent,receipt);
  RETURN receipt;
END $$;

CREATE FUNCTION convay_private.assign_meeting_number()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  k text; s convay_private.meeting_numbering_settings%ROWTYPE;
  n bigint; ref text; r convay_private.meeting_numbering_receipts%ROWTYPE;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF OLD.entity_key<>'bms.meetings' AND NEW.entity_key<>'bms.meetings' THEN RETURN NEW; END IF;
    IF NEW.entity_key IS DISTINCT FROM OLD.entity_key OR NEW.record_id IS DISTINCT FROM OLD.record_id
      OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
      OR NEW.payload->'meeting_reference' IS DISTINCT FROM OLD.payload->'meeting_reference' THEN
      RAISE EXCEPTION 'Meeting reference and scope cannot be changed' USING errcode='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.entity_key<>'bms.meetings' THEN RETURN NEW; END IF;
  IF NEW.payload ? 'meeting_reference' THEN
    RAISE EXCEPTION 'Meeting reference is assigned by SQL' USING errcode='23514';
  END IF;
  -- Serialize the globally unique record identity before allocating. This also
  -- prevents an INSERT ... ON CONFLICT DO NOTHING from committing an orphan
  -- allocation for an already existing meeting.
  PERFORM pg_advisory_xact_lock(hashtextextended('convay-meeting-numbering-record:'||NEW.record_id,0));
  IF EXISTS (SELECT 1 FROM public.convay_entity_records
    WHERE entity_key='bms.meetings' AND record_id=NEW.record_id) THEN
    RAISE EXCEPTION 'Meeting identity already exists' USING errcode='23505';
  END IF;
  k:=coalesce(NEW.tenant_id::text,'legacy');
  PERFORM pg_advisory_xact_lock(hashtextextended('convay-meeting-numbering:'||k,0));
  SELECT * INTO r FROM convay_private.meeting_numbering_receipts
    WHERE scope_key=k AND meeting_record_id=NEW.record_id;
  IF FOUND THEN RAISE EXCEPTION 'Meeting identity has already been numbered' USING errcode='23505'; END IF;
  SELECT * INTO s FROM convay_private.meeting_numbering_settings WHERE scope_key=k FOR UPDATE;
  IF NOT FOUND THEN RETURN NEW; END IF;
  n:=s.next_value;
  LOOP
    IF n>999999999999 THEN
      RAISE EXCEPTION 'Meeting numbering sequence is exhausted' USING errcode='22003';
    END IF;
    ref:=s.prefix||lpad(n::text,greatest(s.minimum_digits,length(n::text)),'0');
    EXIT WHEN NOT EXISTS (SELECT 1 FROM convay_private.meeting_numbering_receipts
        WHERE scope_key=k AND reference=ref)
      AND NOT EXISTS (SELECT 1 FROM public.convay_entity_records m
        WHERE m.entity_key='bms.meetings' AND m.tenant_id IS NOT DISTINCT FROM NEW.tenant_id
          AND (m.record_id=ref OR m.payload->>'meeting_id'=ref OR m.payload->>'meeting_reference'=ref));
    n:=n+1;
  END LOOP;
  INSERT INTO convay_private.meeting_numbering_receipts(scope_key,meeting_record_id,reference,prefix,sequence_no)
    VALUES(k,NEW.record_id,ref,s.prefix,n);
  UPDATE convay_private.meeting_numbering_settings SET next_value=n+1 WHERE scope_key=k;
  NEW.payload:=NEW.payload||jsonb_build_object('meeting_reference',ref);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION convay_private.assign_meeting_number() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER convay_assign_meeting_number
  BEFORE INSERT OR UPDATE OF payload,entity_key,record_id,tenant_id ON public.convay_entity_records
  FOR EACH ROW EXECUTE FUNCTION convay_private.assign_meeting_number();

REVOKE ALL ON FUNCTION public.convay_meeting_numbering_scopes(),
  public.convay_meeting_numbering_read(uuid),
  public.convay_meeting_numbering_configure(uuid,bigint,uuid,text,integer,bigint)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_meeting_numbering_scopes(),
  public.convay_meeting_numbering_read(uuid),
  public.convay_meeting_numbering_configure(uuid,bigint,uuid,text,integer,bigint)
  TO authenticated;
