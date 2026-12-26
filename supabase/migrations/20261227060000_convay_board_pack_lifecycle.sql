-- Scoped board-pack lifecycle. Existing unscoped records and permission codes
-- remain unchanged. Publication delegates to the existing frozen-pack contract.
DO $preflight$ BEGIN
 IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('convay_private.deny_unactivated_tenant_claim()'))
    IS DISTINCT FROM '11d35cdb465872b8f1f562693296a070'
 OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('convay_private.guard_frozen_pack_history()'))
    IS DISTINCT FROM 'f86c1d45bbaaa7b4f250947ab2298058'
 OR to_regclass('convay_private.pack_lifecycle_requests') IS NOT NULL
 OR EXISTS(SELECT 1 FROM public.convay_entity_records WHERE entity_key='bms.boardpacks'
     AND tenant_id IS NOT NULL AND payload->>'pack_family_id' IS NOT NULL)
 THEN RAISE EXCEPTION 'Board pack lifecycle dependencies changed'; END IF;
END $preflight$;

CREATE TABLE convay_private.pack_write_authority (
 transaction_id xid8 NOT NULL, backend_pid integer NOT NULL, actor_id uuid NOT NULL,
 tenant_id uuid NOT NULL, entity_key text NOT NULL, record_id text NOT NULL,
 operation text NOT NULL CHECK(operation IN ('INSERT','UPDATE')), payload_hash text NOT NULL,
 PRIMARY KEY(transaction_id,backend_pid,entity_key,record_id,operation)
);
CREATE TABLE convay_private.pack_family_heads (
 tenant_id uuid NOT NULL, family_id text NOT NULL, current_record_id text NOT NULL,
 frozen_revision bigint NOT NULL CHECK(frozen_revision>0), version_number integer NOT NULL CHECK(version_number>0),
 archived boolean NOT NULL DEFAULT false, PRIMARY KEY(tenant_id,family_id)
);
ALTER TABLE convay_private.pack_family_heads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.pack_family_heads FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE convay_private.pack_lifecycle_requests (
 actor_id uuid NOT NULL, request_id uuid NOT NULL, tenant_id uuid NOT NULL,
 action text NOT NULL, intent_hash text NOT NULL, result jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(actor_id,request_id)
);
ALTER TABLE convay_private.pack_write_authority ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.pack_lifecycle_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.pack_write_authority,convay_private.pack_lifecycle_requests
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.pack_write_allowed(p_operation text,r public.convay_entity_records)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM convay_private.pack_write_authority a
  WHERE a.transaction_id=pg_current_xact_id() AND a.backend_pid=pg_backend_pid()
   AND a.actor_id=auth.uid() AND a.tenant_id=r.tenant_id AND a.entity_key=r.entity_key
   AND a.record_id=r.record_id AND a.operation=p_operation
   AND a.payload_hash=encode(sha256(convert_to(r.payload::text,'UTF8')),'hex'))
$$;
REVOKE ALL ON FUNCTION convay_private.pack_write_allowed(text,public.convay_entity_records)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION convay_private.pack_write_allowed(text,public.convay_entity_records) TO authenticated;

-- A pack is visible to its manager/creator or, once published, an accepted
-- canonical meeting participant. Link visibility follows its owning pack.
CREATE FUNCTION convay_private.scoped_pack_readable(t uuid,k text,rid text,p jsonb,creator uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); m public.convay_entity_records%ROWTYPE;
 parent public.convay_entity_records%ROWTYPE; n integer;
BEGIN
 IF t IS NULL OR a IS NULL OR NOT coalesce(convay_private.tenant_member_active(t),false)
  OR NOT coalesce(convay_private.has_permission('pack_view'),false) THEN RETURN false; END IF;
 IF k='bms.doc.pack_links' THEN
  SELECT count(*) INTO n FROM public.convay_entity_records x WHERE x.entity_key='bms.boardpacks'
   AND x.tenant_id=t AND (x.record_id=p->>'board_pack_id' OR x.payload->>'pack_id'=p->>'board_pack_id');
  IF n<>1 THEN RETURN false; END IF;
  SELECT * INTO parent FROM public.convay_entity_records x WHERE x.entity_key='bms.boardpacks'
   AND x.tenant_id=t AND (x.record_id=p->>'board_pack_id' OR x.payload->>'pack_id'=p->>'board_pack_id');
  RETURN convay_private.scoped_pack_readable(t,'bms.boardpacks',parent.record_id,parent.payload,parent.created_by);
 END IF;
 IF k<>'bms.boardpacks' OR nullif(p->>'meeting_id','') IS NULL
  OR (p ? 'related_meeting' AND p->>'related_meeting' IS DISTINCT FROM p->>'meeting_id') THEN RETURN false; END IF;
 SELECT count(*) INTO n FROM public.convay_entity_records x WHERE x.entity_key='bms.meetings'
  AND x.tenant_id=t AND x.payload->>'meeting_id'=p->>'meeting_id';
 IF n<>1 THEN RETURN false; END IF;
 SELECT * INTO m FROM public.convay_entity_records x WHERE x.entity_key='bms.meetings'
  AND x.tenant_id=t AND x.payload->>'meeting_id'=p->>'meeting_id';
 IF (creator=a AND coalesce(convay_private.has_permission('pack_create'),false))
  OR (coalesce(convay_private.has_permission('mtg_participants'),false) AND
    (a::text IN (m.payload->>'organizer_user_id',m.payload->>'secretary_user_id')
     OR EXISTS(SELECT 1 FROM convay_private.tenant_memberships x WHERE x.tenant_id=t AND x.user_id=a
      AND x.membership_role='tenant_admin' AND x.membership_state='active' AND x.revoked_at IS NULL)))
 THEN RETURN true; END IF;
 IF p->>'approval_status' IS DISTINCT FROM 'Published'
  OR (convay_private.active_roster_finalization(m)).action IS DISTINCT FROM 'finalize' OR NOT EXISTS(
  SELECT 1 FROM convay_private.meeting_pack_freezes f WHERE f.tenant_id=t AND f.pack_record_id=rid
   AND f.meeting_record_id=m.record_id AND f.meeting_revision=m.revision) THEN RETURN false; END IF;
 RETURN EXISTS(SELECT 1 FROM public.convay_entity_records l
  JOIN public.convay_entity_records v ON v.entity_key='bms.participants' AND v.tenant_id=t
   AND v.payload->>'meeting_id'=m.payload->>'meeting_id' AND v.payload->>'user_id'=a::text
   AND v.payload->>'participant_id'=v.record_id
  JOIN public.convay_entity_records s ON s.entity_key='bms.rsvp' AND s.tenant_id=t
   AND s.payload->>'meeting_id'=m.payload->>'meeting_id' AND s.payload->>'participant_id'=v.record_id
   AND s.payload->>'rsvp_id'=s.record_id AND s.payload->>'response'='Accepted'
  WHERE l.entity_key='bms.meetingParticipantLinks' AND l.tenant_id=t
   AND l.payload->>'meeting_id'=m.payload->>'meeting_id' AND l.payload->>'user_id'=a::text
   AND v.payload->>'rsvp_status'='Accepted');
END $$;
REVOKE ALL ON FUNCTION convay_private.scoped_pack_readable(uuid,text,text,jsonb,uuid)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION convay_private.scoped_pack_readable(uuid,text,text,jsonb,uuid) TO authenticated;
CREATE POLICY convay_scoped_pack_visibility ON public.convay_entity_records AS RESTRICTIVE
 FOR SELECT TO authenticated USING (
  tenant_id IS NULL OR entity_key NOT IN ('bms.boardpacks','bms.doc.pack_links')
  OR convay_private.scoped_pack_readable(tenant_id,entity_key,record_id,payload,created_by)
 );

-- Permit only the exact controlled payload during the existing ownership
-- guard's insert check. All existing Agenda and meeting branches are preserved.
CREATE OR REPLACE FUNCTION convay_private.deny_unactivated_tenant_claim() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF TG_OP='INSERT' AND NEW.tenant_id IS NOT NULL THEN
  -- Permit only the exact row authorized by the scoped meeting transaction.
  IF convay_private.scoped_meeting_insert_allowed(NEW) THEN RETURN NEW; END IF;
  IF NEW.entity_key IN ('bms.boardpacks','bms.doc.pack_links')
   AND NEW.created_by=auth.uid() AND convay_private.pack_write_allowed('INSERT',NEW)
  THEN RETURN NEW; END IF;
  IF NEW.entity_key='bms.agenda' AND auth.uid() IS NOT NULL AND NEW.created_by=auth.uid()
   AND NEW.payload->>'id'=NEW.record_id AND NEW.payload->>'approval_status'='Draft'
   AND NEW.payload->>'studio_version_no' ~ '^[1-9][0-9]{0,8}$' AND NULLIF(NEW.payload->>'studio_root_id','') IS NOT NULL THEN
   IF convay_private.studio_tenant_enabled(NEW.tenant_id)
    AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'agd_view')
    AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'agd_submit')
    AND EXISTS(SELECT 1 FROM convay_private.studio_registry_write_authority m
     WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
     AND m.actor_id=auth.uid() AND m.tenant_id=NEW.tenant_id AND m.record_id=NEW.record_id
     AND m.root_id=NEW.payload->>'studio_root_id' AND m.version_no::text=NEW.payload->>'studio_version_no'
     AND m.action='INSERT' AND m.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex')) THEN
    RETURN NEW;
   END IF;
  END IF;
  IF NEW.entity_key='bms.meetingAgendaLinks' AND auth.uid() IS NOT NULL AND NEW.created_by=auth.uid() THEN
   DELETE FROM convay_private.studio_meeting_link_intent z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid() AND z.actor_id=auth.uid() AND z.tenant_id=NEW.tenant_id AND z.record_id=NEW.record_id AND z.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
   IF FOUND THEN
    PERFORM convay_private.studio_validate_meeting_pin(NEW);
    RETURN NEW;
   END IF;
  END IF;
  IF NEW.entity_key IN ('bms.documents','bms.docversions','bms.doc.access') AND NEW.created_by=auth.uid()
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_view')
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_upload')
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_approve')
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_share')
   AND convay_private.studio_tenant_enabled(NEW.tenant_id) THEN
   DELETE FROM convay_private.studio_publication_intent i WHERE i.transaction_id=txid_current() AND i.backend_pid=pg_backend_pid()
    AND i.actor_id=auth.uid() AND i.tenant_id=NEW.tenant_id AND i.entity_key=NEW.entity_key AND i.record_id=NEW.record_id
    AND i.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
   IF FOUND THEN RETURN NEW;END IF;
  END IF;
  IF NEW.entity_key IN ('bms.agenda','bms.meetingInteractions') AND auth.uid() IS NOT NULL AND NEW.created_by=auth.uid()
   AND convay_private.studio_tenant_enabled(NEW.tenant_id)
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'agd_submit') THEN
   DELETE FROM convay_private.studio_temporary_write_intent z WHERE z.transaction_id=txid_current()
    AND z.backend_pid=pg_backend_pid() AND z.actor_id=auth.uid() AND z.tenant_id=NEW.tenant_id
    AND z.entity_key=NEW.entity_key AND z.record_id=NEW.record_id AND z.action='INSERT'
    AND z.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
   IF FOUND THEN RETURN NEW;END IF;
  END IF;
  IF NEW.entity_key IN ('bms.govbodies','bms.governance_memberships')
   AND NEW.created_by=auth.uid()
   AND convay_private.studio_tenant_enabled(NEW.tenant_id)
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'gov_body_manage') THEN
   DELETE FROM convay_private.studio_governance_write_intent z
   WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid()
    AND z.actor_id=auth.uid() AND z.tenant_id=NEW.tenant_id AND z.entity_key=NEW.entity_key
    AND z.record_id=NEW.record_id AND z.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
   IF FOUND THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'Tenant ownership is not yet activated' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
  RAISE EXCEPTION 'Tenant ownership cannot be changed before activation' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION convay_private.guard_frozen_pack_history()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $history$
BEGIN
 IF OLD.tenant_id IS NOT NULL AND OLD.entity_key='bms.boardpacks' AND
  EXISTS(SELECT 1 FROM convay_private.meeting_pack_freezes f
   WHERE f.tenant_id=OLD.tenant_id AND f.pack_record_id=OLD.record_id) THEN
   -- Archival is an exact, actor-bound controlled transition. The frozen
   -- content and its original revision remain in the immutable freeze.
   IF TG_OP='UPDATE' AND OLD.payload->>'approval_status'='Published'
    AND NEW.payload->>'approval_status'='Archived'
    AND convay_private.pack_write_allowed('UPDATE',NEW)
    AND (NEW.payload-ARRAY['approval_status','archived_at','archived_by'])
      =(OLD.payload-ARRAY['approval_status','archived_at','archived_by'])
   THEN RETURN NEW; END IF;
   -- The existing publisher inserts the freeze immediately before updating
   -- the approved pack. Permit exactly that transition and no other edits.
   IF TG_OP='UPDATE' AND OLD.payload->>'approval_status'='Approved'
    AND NEW.entity_key=OLD.entity_key AND NEW.record_id=OLD.record_id AND NEW.tenant_id=OLD.tenant_id
    AND NEW.payload->>'approval_status'='Published'
    AND (NEW.payload-ARRAY['approval_status','published_at','frozen_revision','frozen_pack_id'])
        = (OLD.payload-ARRAY['approval_status','published_at','frozen_revision','frozen_pack_id'])
    AND EXISTS(SELECT 1 FROM convay_private.meeting_pack_freezes f
     WHERE f.tenant_id=OLD.tenant_id AND f.pack_record_id=OLD.record_id
      AND f.pack_revision=OLD.revision+1 AND f.frozen_by=auth.uid()
      AND f.id::text=NEW.payload->>'frozen_pack_id'
      AND f.pack_revision::text=NEW.payload->>'frozen_revision')
   THEN RETURN NEW; END IF;
   RAISE EXCEPTION 'Frozen board pack history cannot be changed or deleted' USING errcode='23514';
 ELSIF OLD.tenant_id IS NOT NULL AND OLD.entity_key='bms.doc.pack_links' AND
  EXISTS(SELECT 1 FROM public.convay_entity_records p
   JOIN convay_private.meeting_pack_freezes f ON f.tenant_id=p.tenant_id AND f.pack_record_id=p.record_id
   WHERE p.entity_key='bms.boardpacks' AND p.tenant_id=OLD.tenant_id
    AND OLD.payload->>'board_pack_id' IN (p.record_id,p.payload->>'pack_id')) THEN
   RAISE EXCEPTION 'Frozen board pack links cannot be changed or deleted' USING errcode='23514';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $history$;

-- Publication updates the family pointer in the same transaction as the
-- immutable freeze, including calls made through the existing publisher.
CREATE FUNCTION convay_private.advance_pack_family_head()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE p public.convay_entity_records%ROWTYPE; h convay_private.pack_family_heads%ROWTYPE;
 family text; ver integer;
BEGIN
 SELECT * INTO p FROM public.convay_entity_records WHERE entity_key='bms.boardpacks'
  AND tenant_id=NEW.tenant_id AND record_id=NEW.pack_record_id;
 IF NOT FOUND OR coalesce(p.payload->>'version','') !~ '^V[1-9][0-9]{0,5}$' THEN
  RAISE EXCEPTION 'Canonical pack version required' USING errcode='23514'; END IF;
 family:=coalesce(p.payload->>'pack_family_id',p.record_id);
 ver:=substring(p.payload->>'version' FROM 2)::integer;
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text||':pack-family:'||family,0));
 SELECT * INTO h FROM convay_private.pack_family_heads WHERE tenant_id=NEW.tenant_id AND family_id=family FOR UPDATE;
 IF FOUND THEN
  IF p.payload->>'supersedes_pack_record_id' IS DISTINCT FROM h.current_record_id OR ver<>h.version_number+1 THEN
   RAISE EXCEPTION 'A newer board pack version exists' USING errcode='40001'; END IF;
  UPDATE convay_private.pack_family_heads SET current_record_id=p.record_id,frozen_revision=NEW.pack_revision,
   version_number=ver,archived=false WHERE tenant_id=NEW.tenant_id AND family_id=family;
 ELSE
  IF ver<>1 OR p.payload->>'supersedes_pack_record_id' IS NOT NULL THEN
   RAISE EXCEPTION 'Previous published version is required' USING errcode='23514'; END IF;
  INSERT INTO convay_private.pack_family_heads VALUES(NEW.tenant_id,family,p.record_id,NEW.pack_revision,ver,false);
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION convay_private.advance_pack_family_head() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER convay_pack_family_head AFTER INSERT ON convay_private.meeting_pack_freezes
 FOR EACH ROW EXECUTE FUNCTION convay_private.advance_pack_family_head();

-- An ordinary registry write can edit draft metadata. Identity, lineage and
-- state changes are controlled by the lifecycle API.
CREATE FUNCTION convay_private.guard_scoped_pack_state()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF OLD.entity_key<>'bms.boardpacks' OR OLD.tenant_id IS NULL THEN RETURN NEW; END IF;
 IF convay_private.pack_write_allowed('UPDATE',NEW) THEN RETURN NEW; END IF;
 IF OLD.payload->>'approval_status'='Approved' AND NEW.payload->>'approval_status'='Published'
  AND EXISTS(SELECT 1 FROM convay_private.meeting_pack_freezes f WHERE f.tenant_id=OLD.tenant_id
   AND f.pack_record_id=OLD.record_id AND f.pack_revision=OLD.revision+1 AND f.frozen_by=auth.uid()
   AND f.id::text=NEW.payload->>'frozen_pack_id') THEN RETURN NEW; END IF;
 IF OLD.payload->>'approval_status' IS DISTINCT FROM 'Draft'
  OR NEW.payload->>'approval_status' IS DISTINCT FROM 'Draft'
  OR EXISTS(SELECT 1 FROM unnest(ARRAY['id','pack_id','meeting_id','related_meeting','version',
    'version_number','pack_family_id','pack_base_ref','supersedes_pack_record_id','status','workflow_status',
    'frozen_pack_id','frozen_revision','published_at','archived_at','archived_by','approved_by',
    'approved_at','review_reason','created_by','created_at','document_count','meeting_title','committee','meeting_date']) k
    WHERE NEW.payload->k IS DISTINCT FROM OLD.payload->k)
 THEN RAISE EXCEPTION 'Use the controlled board pack lifecycle' USING errcode='23514'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION convay_private.guard_scoped_pack_state() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER convay_a0d_scoped_pack_state BEFORE UPDATE ON public.convay_entity_records
 FOR EACH ROW WHEN (OLD.entity_key='bms.boardpacks' AND OLD.tenant_id IS NOT NULL)
 EXECUTE FUNCTION convay_private.guard_scoped_pack_state();

CREATE FUNCTION convay_private.write_pack_record(t uuid,k text,rid text,p jsonb,expected bigint)
RETURNS public.convay_entity_records LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); r public.convay_entity_records%ROWTYPE;
 op text:=CASE WHEN expected IS NULL THEN 'INSERT' ELSE 'UPDATE' END;
BEGIN
 IF a IS NULL OR t IS NULL OR k NOT IN ('bms.boardpacks','bms.doc.pack_links')
  OR p->>'id' IS DISTINCT FROM rid THEN RAISE EXCEPTION 'Invalid pack write' USING errcode='22023'; END IF;
 INSERT INTO convay_private.pack_write_authority VALUES(pg_current_xact_id(),pg_backend_pid(),a,t,k,rid,op,
  encode(sha256(convert_to(p::text,'UTF8')),'hex'));
 IF op='INSERT' THEN
  INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload)
   VALUES(k,rid,t,p) RETURNING * INTO r;
 ELSE
  UPDATE public.convay_entity_records SET payload=p
   WHERE entity_key=k AND record_id=rid AND tenant_id=t AND revision=expected RETURNING * INTO r;
  IF NOT FOUND THEN RAISE EXCEPTION 'Board pack changed concurrently' USING errcode='40001'; END IF;
 END IF;
 DELETE FROM convay_private.pack_write_authority WHERE transaction_id=pg_current_xact_id()
  AND backend_pid=pg_backend_pid() AND actor_id=a AND tenant_id=t AND entity_key=k
  AND record_id=rid AND operation=op;
 RETURN r;
END $$;
REVOKE ALL ON FUNCTION convay_private.write_pack_record(uuid,text,text,jsonb,bigint)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.pack_lifecycle_result(p public.convay_entity_records)
RETURNS jsonb LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT jsonb_build_object('recordId',p.record_id,'packId',p.payload->>'pack_id',
  'version',p.payload->>'version','status',p.payload->>'approval_status','revision',p.revision,
  'familyId',coalesce(p.payload->>'pack_family_id',p.record_id))
$$;
REVOKE ALL ON FUNCTION convay_private.pack_lifecycle_result(public.convay_entity_records)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.convay_board_pack_lifecycle(
 p_action text,p_tenant_id uuid,p_pack_id text,p_request_id uuid,p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $life$
DECLARE
 a uuid:=auth.uid(); p public.convay_entity_records%ROWTYPE; m public.convay_entity_records%ROWTYPE;
 l public.convay_entity_records%ROWTYPE; new_pack public.convay_entity_records%ROWTYPE;
 f convay_private.meeting_pack_freezes%ROWTYPE; prior convay_private.pack_lifecycle_requests%ROWTYPE;
 h text; result jsonb; q jsonb; pin jsonb; pins jsonb; data jsonb; r_id text; ref text; base_ref text;
 family text; mid text; title text; summary text; link_id text; document_id text; version_id text;
 expected bigint; ver integer; n integer; ord integer; year_num integer; seq bigint; needed text;
BEGIN
 IF p_tenant_id IS NULL OR a IS NULL OR p_action IS NULL
  OR p_action NOT IN ('create','add_document','remove_document','submit','approve','return',
    'publish','revise','archive','read','history')
  OR jsonb_typeof(p_payload) IS DISTINCT FROM 'object' OR octet_length(p_payload::text)>16384
 THEN RAISE EXCEPTION 'Invalid board pack operation' USING errcode='22023'; END IF;
 PERFORM convay_private.premeeting_actor(p_tenant_id,'pack_view');
 IF p_action IN ('create','add_document','remove_document','submit','revise') THEN
  PERFORM convay_private.premeeting_actor(p_tenant_id,'pack_create');
 ELSIF p_action IN ('approve','return','publish','archive') THEN
  PERFORM convay_private.premeeting_actor(p_tenant_id,'pack_publish');
 END IF;
 IF p_action NOT IN ('read','history') THEN
  IF p_request_id IS NULL THEN RAISE EXCEPTION 'Request identity required' USING errcode='22023'; END IF;
  h:=encode(sha256(convert_to(jsonb_build_object('action',p_action,'tenant',p_tenant_id,
    'pack',p_pack_id,'payload',p_payload)::text,'UTF8')),'hex');
  PERFORM pg_advisory_xact_lock(hashtextextended(a::text||':pack-lifecycle:'||p_request_id::text,0));
  SELECT * INTO prior FROM convay_private.pack_lifecycle_requests WHERE actor_id=a AND request_id=p_request_id;
  IF FOUND THEN
   IF prior.tenant_id<>p_tenant_id OR prior.action<>p_action OR prior.intent_hash<>h THEN
    RAISE EXCEPTION 'Request identity reused with different intent' USING errcode='22023'; END IF;
   IF NOT convay_private.scoped_pack_readable(p_tenant_id,'bms.boardpacks',prior.result->>'recordId',
     (SELECT payload FROM public.convay_entity_records WHERE entity_key='bms.boardpacks'
       AND tenant_id=p_tenant_id AND record_id=prior.result->>'recordId'),
     (SELECT created_by FROM public.convay_entity_records WHERE entity_key='bms.boardpacks'
       AND tenant_id=p_tenant_id AND record_id=prior.result->>'recordId'))
   THEN RAISE EXCEPTION 'Board pack unavailable' USING errcode='42501'; END IF;
   RETURN prior.result||'{"replayed":true}'::jsonb;
  END IF;
 END IF;
 IF p_action='create' THEN
  IF p_pack_id IS NOT NULL OR nullif(btrim(p_payload->>'meeting_id'),'') IS NULL
   OR nullif(btrim(p_payload->>'pack_title'),'') IS NULL OR length(btrim(p_payload->>'pack_title'))>240
  THEN RAISE EXCEPTION 'Meeting and pack title required' USING errcode='22023'; END IF;
  mid:=btrim(p_payload->>'meeting_id'); title:=btrim(p_payload->>'pack_title');
  PERFORM convay_private.premeeting_actor(p_tenant_id,'mtg_view');
 ELSE
  IF p_pack_id IS NULL OR length(p_pack_id) NOT BETWEEN 1 AND 180 THEN
   RAISE EXCEPTION 'Pack identity required' USING errcode='22023'; END IF;
  SELECT * INTO p FROM public.convay_entity_records WHERE entity_key='bms.boardpacks'
   AND record_id=p_pack_id AND tenant_id=p_tenant_id;
  IF NOT FOUND OR NOT convay_private.scoped_pack_readable(p_tenant_id,'bms.boardpacks',p.record_id,p.payload,p.created_by)
  THEN RAISE EXCEPTION 'Board pack unavailable' USING errcode='42501'; END IF;
  IF p_action='read' THEN RETURN convay_private.pack_lifecycle_result(p); END IF;
  IF p_action='history' THEN
   family:=coalesce(p.payload->>'pack_family_id',p.record_id);
   SELECT coalesce(jsonb_agg(convay_private.pack_lifecycle_result(x)||jsonb_build_object(
    'changeSummary',x.payload->>'change_summary') ORDER BY x.created_at,x.record_id),'[]'::jsonb)
    INTO result FROM public.convay_entity_records x WHERE x.entity_key='bms.boardpacks'
     AND x.tenant_id=p_tenant_id AND coalesce(x.payload->>'pack_family_id',x.record_id)=family
     AND convay_private.scoped_pack_readable(p_tenant_id,'bms.boardpacks',x.record_id,x.payload,x.created_by);
   RETURN jsonb_build_object('familyId',family,'versions',result,'currentRecordId',
    (SELECT x.current_record_id FROM convay_private.pack_family_heads x WHERE x.tenant_id=p_tenant_id AND x.family_id=family));
  END IF;
  mid:=p.payload->>'meeting_id';
 END IF;
 -- Lock the meeting before the pack, matching the existing publisher's order.
 SELECT count(*) INTO n FROM public.convay_entity_records x WHERE x.entity_key='bms.meetings'
  AND x.tenant_id=p_tenant_id AND x.payload->>'meeting_id'=mid;
 IF n<>1 THEN RAISE EXCEPTION 'Meeting unavailable or ambiguous' USING errcode='42501'; END IF;
 SELECT * INTO m FROM public.convay_entity_records x WHERE x.entity_key='bms.meetings'
  AND x.tenant_id=p_tenant_id AND x.payload->>'meeting_id'=mid FOR UPDATE NOWAIT;
 IF p_action<>'create' THEN
  SELECT * INTO p FROM public.convay_entity_records WHERE entity_key='bms.boardpacks'
   AND record_id=p_pack_id AND tenant_id=p_tenant_id AND payload->>'meeting_id'=mid FOR UPDATE NOWAIT;
  IF NOT FOUND OR NOT convay_private.scoped_pack_readable(p_tenant_id,'bms.boardpacks',p.record_id,p.payload,p.created_by)
  THEN RAISE EXCEPTION 'Board pack changed or unavailable' USING errcode='40001'; END IF;
  IF coalesce(p_payload->>'expected_revision','') !~ '^[1-9][0-9]{0,17}$' THEN
   RAISE EXCEPTION 'Exact pack revision required' USING errcode='22023'; END IF;
  expected:=(p_payload->>'expected_revision')::bigint;
  IF p.revision<>expected THEN RAISE EXCEPTION 'Board pack changed concurrently' USING errcode='40001'; END IF;
 END IF;
 IF p_action IN ('create','revise') THEN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant_id::text||':board-pack-number',0));
  r_id:=gen_random_uuid()::text;
  IF p_action='create' THEN
   year_num:=extract(year FROM current_date)::integer;
   SELECT coalesce(max(CASE WHEN x.payload->>'pack_id' ~ ('^BPK-'||year_num||'-[0-9]{1,8}$')
     THEN split_part(x.payload->>'pack_id','-',3)::bigint ELSE 0 END),0)+1 INTO seq
    FROM public.convay_entity_records x WHERE x.entity_key='bms.boardpacks' AND x.tenant_id=p_tenant_id;
   IF seq>99999999 THEN RAISE EXCEPTION 'Board pack number exhausted' USING errcode='23514'; END IF;
   ref:='BPK-'||year_num||'-'||lpad(seq::text,greatest(4,length(seq::text)),'0');
   data:=jsonb_build_object('id',r_id,'pack_id',ref,'pack_title',title,'meeting_id',mid,'related_meeting',mid,
    'meeting_title',m.payload->>'meeting_title','committee',m.payload->>'committee','meeting_date',m.payload->>'meeting_date',
    'version','V1','version_number',1,'pack_family_id',r_id,'pack_base_ref',ref,'approval_status','Draft',
    'change_summary',coalesce(p_payload->>'change_summary',''),'publication_date',coalesce(p_payload->>'publication_date',''),
    'ack_required',coalesce(p_payload->'ack_required','false'::jsonb),
    'review_deadline',coalesce(p_payload->>'review_deadline',''),'confidentiality',coalesce(p_payload->>'confidentiality','Confidential'),
    'document_count','0','review_completion','0%','created_by',a::text,'created_at',clock_timestamp());
   IF jsonb_typeof(data->'ack_required') IS DISTINCT FROM 'boolean' THEN
    RAISE EXCEPTION 'Invalid acknowledgement setting' USING errcode='22023'; END IF;
   new_pack:=convay_private.write_pack_record(p_tenant_id,'bms.boardpacks',r_id,data,NULL);
  ELSE
   PERFORM convay_private.premeeting_manager(m);
   IF p.payload->>'approval_status' NOT IN ('Published','Archived') THEN
    RAISE EXCEPTION 'Only a published or archived pack can be revised' USING errcode='23514'; END IF;
   SELECT * INTO f FROM convay_private.meeting_pack_freezes WHERE tenant_id=p_tenant_id AND pack_record_id=p.record_id
    ORDER BY pack_revision DESC LIMIT 1;
   IF NOT FOUND OR f.pins IS DISTINCT FROM convay_private.pack_pins(p) THEN
    RAISE EXCEPTION 'Frozen source documents are unavailable or changed' USING errcode='40001'; END IF;
   family:=coalesce(p.payload->>'pack_family_id',p.record_id);
   PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant_id::text||':pack-family:'||family,0));
   IF NOT EXISTS(SELECT 1 FROM convay_private.pack_family_heads x WHERE x.tenant_id=p_tenant_id AND x.family_id=family) THEN
    IF coalesce(p.payload->>'version','') !~ '^V[1-9][0-9]{0,5}$' THEN
     RAISE EXCEPTION 'Canonical source version required' USING errcode='23514'; END IF;
    INSERT INTO convay_private.pack_family_heads VALUES(p_tenant_id,family,p.record_id,f.pack_revision,
     substring(p.payload->>'version' FROM 2)::integer,p.payload->>'approval_status'='Archived');
   ELSIF NOT EXISTS(SELECT 1 FROM convay_private.pack_family_heads x WHERE x.tenant_id=p_tenant_id
    AND x.family_id=family AND x.current_record_id=p.record_id) THEN
    RAISE EXCEPTION 'Only the current published version can be revised' USING errcode='40001'; END IF;
   IF coalesce(p.payload->>'version','') !~ '^V[1-9][0-9]{0,5}$' THEN
    RAISE EXCEPTION 'Canonical source version required' USING errcode='23514'; END IF;
   ver:=substring(p.payload->>'version' FROM 2)::integer+1;
   IF ver>999999 OR EXISTS(SELECT 1 FROM public.convay_entity_records x WHERE x.entity_key='bms.boardpacks'
    AND x.tenant_id=p_tenant_id AND x.payload->>'supersedes_pack_record_id'=p.record_id) THEN
    RAISE EXCEPTION 'A successor already exists or version limit reached' USING errcode='23514'; END IF;
   summary:=nullif(btrim(p_payload->>'change_summary'),'');
   IF summary IS NULL OR length(summary)>2000 THEN RAISE EXCEPTION 'Revision summary required' USING errcode='22023'; END IF;
   family:=coalesce(p.payload->>'pack_family_id',p.record_id);
   base_ref:=coalesce(p.payload->>'pack_base_ref',p.payload->>'pack_id'); ref:=base_ref||'-V'||ver;
   IF base_ref IS NULL OR length(ref)>160 THEN RAISE EXCEPTION 'Invalid pack reference' USING errcode='23514'; END IF;
   data:=(p.payload-ARRAY['published_at','frozen_revision','frozen_pack_id','archived_at','archived_by',
    'approved_by','approved_at','review_reason'])
    ||jsonb_build_object('id',r_id,'pack_id',ref,'version','V'||ver,'version_number',ver,'pack_family_id',family,
     'pack_base_ref',base_ref,'supersedes_pack_record_id',p.record_id,'approval_status','Draft',
     'change_summary',summary,'created_by',a::text,'created_at',clock_timestamp(),
     'document_count',jsonb_array_length(f.pins)::text,'review_completion','0%');
   new_pack:=convay_private.write_pack_record(p_tenant_id,'bms.boardpacks',r_id,data,NULL);
   FOR pin IN SELECT value FROM jsonb_array_elements(f.pins) LOOP
    SELECT * INTO l FROM public.convay_entity_records WHERE entity_key='bms.doc.pack_links'
     AND tenant_id=p_tenant_id AND record_id=pin->>'link_id' FOR SHARE NOWAIT;
    IF NOT FOUND OR NOT coalesce(convay_private.document_scope_authorized(l.payload->>'document_id','edit'),false)
     OR NOT coalesce(convay_private.document_scope_authorized(l.payload->>'document_id','share'),false) THEN
     RAISE EXCEPTION 'Source document cannot be shared' USING errcode='42501'; END IF;
    link_id:=gen_random_uuid()::text;
    data:=l.payload||jsonb_build_object('id',link_id,'link_id',link_id,'board_pack_id',r_id,
      'board_pack_name',new_pack.payload->>'pack_title','added_by',a::text,'added_at',clock_timestamp());
    PERFORM convay_private.write_pack_record(p_tenant_id,'bms.doc.pack_links',link_id,data,NULL);
   END LOOP;
  END IF;
  result:=convay_private.pack_lifecycle_result(new_pack);
 ELSIF p_action IN ('add_document','remove_document') THEN
  IF p.payload->>'approval_status' IS DISTINCT FROM 'Draft' THEN
   RAISE EXCEPTION 'Only draft pack documents can change' USING errcode='23514'; END IF;
  IF p_action='add_document' THEN
   document_id:=p_payload->>'document_id'; version_id:=p_payload->>'version_id';
   IF coalesce(p_payload->>'sort_order','') !~ '^[0-9]{1,6}$' THEN
    RAISE EXCEPTION 'Document order required' USING errcode='22023'; END IF;
   ord:=(p_payload->>'sort_order')::integer;
   PERFORM convay_private.resolve_pack_file_reference(p_tenant_id,document_id,version_id);
   IF NOT coalesce(convay_private.document_scope_authorized(document_id,'edit'),false)
    OR NOT coalesce(convay_private.document_scope_authorized(document_id,'share'),false) THEN
    RAISE EXCEPTION 'Document sharing permission required' USING errcode='42501'; END IF;
   link_id:=gen_random_uuid()::text;
   data:=jsonb_build_object('id',link_id,'link_id',link_id,'board_pack_id',p.record_id,
    'document_id',document_id,'linked_version_id',version_id,'link_status','active','sort_order',ord,
    'section',coalesce(p_payload->>'section',''),'added_by',a::text,'added_at',clock_timestamp());
   PERFORM convay_private.write_pack_record(p_tenant_id,'bms.doc.pack_links',link_id,data,NULL);
  ELSE
   link_id:=p_payload->>'link_id';
   SELECT * INTO l FROM public.convay_entity_records WHERE entity_key='bms.doc.pack_links' AND tenant_id=p_tenant_id
    AND record_id=link_id AND payload->>'board_pack_id' IN (p.record_id,p.payload->>'pack_id')
    AND payload->>'link_status'='active' FOR UPDATE NOWAIT;
   IF NOT FOUND THEN RAISE EXCEPTION 'Pack document unavailable' USING errcode='42501'; END IF;
   PERFORM convay_private.write_pack_record(p_tenant_id,'bms.doc.pack_links',l.record_id,
    l.payload||'{"link_status":"removed"}'::jsonb,l.revision);
  END IF;
  SELECT count(*) INTO n FROM public.convay_entity_records x WHERE x.entity_key='bms.doc.pack_links'
   AND x.tenant_id=p_tenant_id AND x.payload->>'board_pack_id' IN (p.record_id,p.payload->>'pack_id')
   AND x.payload->>'link_status'='active';
  new_pack:=convay_private.write_pack_record(p_tenant_id,'bms.boardpacks',p.record_id,
   p.payload||jsonb_build_object('document_count',n::text),p.revision);
  result:=convay_private.pack_lifecycle_result(new_pack)||jsonb_build_object('linkId',link_id);
 ELSE
  IF p_action='submit' THEN
   IF p.payload->>'approval_status' IS DISTINCT FROM 'Draft' THEN RAISE EXCEPTION 'Draft pack required' USING errcode='23514'; END IF;
   PERFORM convay_private.pack_pins(p); data:=p.payload||'{"approval_status":"Pending Approval"}'::jsonb;
  ELSIF p_action='approve' THEN
   IF p.payload->>'approval_status' IS DISTINCT FROM 'Pending Approval' THEN RAISE EXCEPTION 'Pending pack required' USING errcode='23514'; END IF;
   PERFORM convay_private.pack_pins(p); data:=p.payload||jsonb_build_object('approval_status','Approved','approved_by',a::text,'approved_at',clock_timestamp());
  ELSIF p_action='return' THEN
   IF p.payload->>'approval_status' IS DISTINCT FROM 'Pending Approval' THEN RAISE EXCEPTION 'Pending pack required' USING errcode='23514'; END IF;
   summary:=nullif(btrim(p_payload->>'reason'),'');
   IF summary IS NULL OR length(summary)>2000 THEN RAISE EXCEPTION 'Review reason required' USING errcode='22023'; END IF;
   data:=p.payload||jsonb_build_object('approval_status','Draft','review_reason',summary);
  ELSIF p_action='publish' THEN
   PERFORM convay_private.premeeting_manager(m);
   result:=convay_private.manage_meeting_pack('freeze',p_tenant_id,p.record_id,p_request_id,
    jsonb_build_object('expected_revision',expected));
   SELECT * INTO new_pack FROM public.convay_entity_records WHERE entity_key='bms.boardpacks'
    AND record_id=p.record_id AND tenant_id=p_tenant_id;
   result:=convay_private.pack_lifecycle_result(new_pack)||result;
  ELSIF p_action='archive' THEN
   PERFORM convay_private.premeeting_manager(m);
   IF p.payload->>'approval_status' IS DISTINCT FROM 'Published' OR NOT EXISTS(
    SELECT 1 FROM convay_private.meeting_pack_freezes x WHERE x.tenant_id=p_tenant_id AND x.pack_record_id=p.record_id
     AND x.pack_revision=p.revision) THEN
    RAISE EXCEPTION 'Current frozen pack required' USING errcode='23514'; END IF;
   family:=coalesce(p.payload->>'pack_family_id',p.record_id);
   PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant_id::text||':pack-family:'||family,0));
   IF NOT EXISTS(SELECT 1 FROM convay_private.pack_family_heads x WHERE x.tenant_id=p_tenant_id AND x.family_id=family) THEN
    IF coalesce(p.payload->>'version','') !~ '^V[1-9][0-9]{0,5}$' THEN
     RAISE EXCEPTION 'Canonical source version required' USING errcode='23514'; END IF;
    INSERT INTO convay_private.pack_family_heads VALUES(p_tenant_id,family,p.record_id,p.revision,
     substring(p.payload->>'version' FROM 2)::integer,true);
   END IF;
   UPDATE convay_private.pack_family_heads SET archived=true WHERE tenant_id=p_tenant_id
    AND family_id=coalesce(p.payload->>'pack_family_id',p.record_id) AND current_record_id=p.record_id;
   data:=p.payload||jsonb_build_object('approval_status','Archived','archived_by',a::text,'archived_at',clock_timestamp());
  END IF;
  IF p_action<>'publish' THEN
   new_pack:=convay_private.write_pack_record(p_tenant_id,'bms.boardpacks',p.record_id,data,p.revision);
   result:=convay_private.pack_lifecycle_result(new_pack);
  END IF;
 END IF;
 INSERT INTO convay_private.pack_lifecycle_requests(actor_id,request_id,tenant_id,action,intent_hash,result)
 VALUES(a,p_request_id,p_tenant_id,p_action,h,result);
 RETURN result||'{"replayed":false}'::jsonb;
END $life$;
REVOKE ALL ON FUNCTION public.convay_board_pack_lifecycle(text,uuid,text,uuid,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_board_pack_lifecycle(text,uuid,text,uuid,jsonb) TO authenticated;
