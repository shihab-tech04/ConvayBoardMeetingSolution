-- Phase 1 Studio registry isolation. Additive candidate only.
-- This never modifies, disables, or bypasses the existing tenant activation
-- trigger, RLS, legacy agenda hierarchy/review/finalization or meeting guards.
-- Exact one-row authority is consumed in the same transaction before each write.
CREATE TABLE convay_private.studio_registry_write_authority (
 transaction_id bigint NOT NULL,backend_pid int NOT NULL,
 actor_id uuid NOT NULL,tenant_id uuid NOT NULL,root_id text NOT NULL,
 version_no int NOT NULL CHECK(version_no>0),record_id text NOT NULL,
 action text NOT NULL CHECK(action IN ('INSERT','UPDATE','DELETE')),
 payload_sha256 text NOT NULL CHECK(payload_sha256 ~ '^[0-9a-f]{64}$'),
 PRIMARY KEY(transaction_id,backend_pid,record_id,action)
);
ALTER TABLE convay_private.studio_registry_write_authority ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_registry_write_authority FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_registry_protected(p_key text,p_id text,p_payload jsonb)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT CASE
 WHEN p_key='bms.agenda' THEN
  COALESCE(p_payload ? 'studio_root_id' OR p_payload ? 'studio_version_no',false)
  OR EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.root_id=p_id)
  OR EXISTS(SELECT 1 FROM public.convay_entity_records a WHERE a.entity_key='bms.agenda'
      AND a.record_id=p_payload->>'parent_agenda_id' AND (a.payload ? 'studio_root_id' OR a.payload ? 'studio_version_no'))
 WHEN p_key IN ('bms.agendaDocumentLinks','bms.meetingAgendaLinks') THEN
  EXISTS(SELECT 1 FROM public.convay_entity_records a WHERE a.entity_key='bms.agenda'
    AND a.record_id=p_payload->>'agenda_id' AND (a.payload ? 'studio_root_id' OR a.payload ? 'studio_version_no'))
 ELSE false END
$$;
REVOKE ALL ON FUNCTION convay_private.studio_registry_protected(text,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_guard_registry_mutation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); row_data public.convay_entity_records; token convay_private.studio_registry_write_authority;
 protected boolean:=false;
BEGIN
 IF TG_OP<>'INSERT' THEN protected:=convay_private.studio_registry_protected(OLD.entity_key,OLD.record_id,OLD.payload); END IF;
 IF TG_OP<>'DELETE' THEN protected:=protected OR convay_private.studio_registry_protected(NEW.entity_key,NEW.record_id,NEW.payload); END IF;
 IF NOT protected THEN RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END; END IF;
 row_data:=CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
 -- Generic document and meeting links may never be introduced for Phase 1 drafts.
 IF a IS NULL OR row_data.entity_key<>'bms.agenda' OR row_data.tenant_id IS NULL OR row_data.created_by IS DISTINCT FROM a
 OR row_data.payload->>'id' IS DISTINCT FROM row_data.record_id
 OR row_data.payload->>'approval_status' IS DISTINCT FROM 'Draft'
 OR NULLIF(row_data.payload->>'archived_at','') IS NOT NULL THEN
  RAISE EXCEPTION 'Studio registry change requires the authorized transaction' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by,NEW.payload->>'studio_root_id',NEW.payload->>'studio_version_no') IS DISTINCT FROM
 (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by,OLD.payload->>'studio_root_id',OLD.payload->>'studio_version_no') THEN
  RAISE EXCEPTION 'Studio row identity is immutable' USING ERRCODE='42501';
 END IF;
 DELETE FROM convay_private.studio_registry_write_authority m
 WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
 AND m.actor_id=a AND m.tenant_id=row_data.tenant_id AND m.record_id=row_data.record_id
 AND m.root_id=row_data.payload->>'studio_root_id' AND m.version_no::text=row_data.payload->>'studio_version_no'
 AND m.action=TG_OP AND m.payload_sha256=encode(sha256(convert_to(row_data.payload::text,'UTF8')),'hex')
 RETURNING * INTO token;
 IF NOT FOUND OR NOT convay_private.studio_user_has_grant(token.tenant_id,a,'agd_view') OR NOT convay_private.studio_user_has_grant(token.tenant_id,a,'agd_submit') THEN
  RAISE EXCEPTION 'Studio registry change requires the authorized transaction' USING ERRCODE='42501';
 END IF;
 IF TG_OP='DELETE' AND token.record_id=token.root_id THEN RAISE EXCEPTION 'Phase 1 root deletion unavailable' USING ERRCODE='42501'; END IF;
 RETURN row_data;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_guard_registry_mutation() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER convay_studio_registry_authority_guard BEFORE INSERT OR UPDATE OR DELETE ON public.convay_entity_records
 FOR EACH ROW EXECUTE FUNCTION convay_private.studio_guard_registry_mutation();

CREATE FUNCTION convay_private.studio_write_agenda_row(
 p_tenant uuid,p_root text,p_version int,p_id text,p_action text,p_payload jsonb,p_expected bigint
) RETURNS bigint LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=convay_private.studio_require_maker(p_tenant); old_row public.convay_entity_records; proposed jsonb; rev bigint;
BEGIN
 IF p_action NOT IN ('INSERT','UPDATE','DELETE') OR p_id IS NULL OR p_root IS NULL OR p_version IS NULL OR p_version<1 THEN
  RAISE EXCEPTION 'Invalid internal write intent' USING ERRCODE='22023';
 END IF;
 IF p_action='INSERT' THEN
  IF p_expected IS NOT NULL THEN RAISE EXCEPTION 'Unexpected insert revision' USING ERRCODE='22023'; END IF;
  proposed:=p_payload;
 ELSE
  SELECT * INTO old_row FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=p_id AND tenant_id=p_tenant FOR UPDATE;
  IF NOT FOUND OR old_row.created_by IS DISTINCT FROM actor OR old_row.payload->>'studio_root_id' IS DISTINCT FROM p_root
   OR old_row.payload->>'studio_version_no' IS DISTINCT FROM p_version::text THEN RAISE EXCEPTION 'Studio row unavailable' USING ERRCODE='42501'; END IF;
  IF p_expected IS NULL OR old_row.revision<>p_expected THEN RAISE EXCEPTION 'Studio row revision conflict' USING ERRCODE='40001'; END IF;
  proposed:=CASE WHEN p_action='DELETE' THEN old_row.payload ELSE p_payload END;
 END IF;
 IF jsonb_typeof(proposed) IS DISTINCT FROM 'object' OR proposed->>'id' IS DISTINCT FROM p_id
  OR proposed->>'studio_root_id' IS DISTINCT FROM p_root OR proposed->>'studio_version_no' IS DISTINCT FROM p_version::text
  OR proposed->>'approval_status' IS DISTINCT FROM 'Draft' OR NULLIF(proposed->>'archived_at','') IS NOT NULL THEN
  RAISE EXCEPTION 'Invalid Studio row intent' USING ERRCODE='42501';
 END IF;
 IF p_action='INSERT' AND p_id=p_root THEN
  IF p_version<>1 OR proposed->>'parent_agenda_id' IS NOT NULL OR EXISTS(SELECT 1 FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root) THEN
   RAISE EXCEPTION 'Invalid new Studio root' USING ERRCODE='42501'; END IF;
 ELSE
  -- Existing version and root must remain locked/authorized on every write.
  PERFORM convay_private.studio_lock_draft(p_tenant,p_root,p_version,NULL);
 END IF;
 INSERT INTO convay_private.studio_registry_write_authority(transaction_id,backend_pid,actor_id,tenant_id,root_id,version_no,record_id,action,payload_sha256)
 VALUES(txid_current(),pg_backend_pid(),actor,p_tenant,p_root,p_version,p_id,p_action,encode(sha256(convert_to(proposed::text,'UTF8')),'hex'));
 IF p_action='INSERT' THEN
  INSERT INTO public.convay_entity_records(entity_key,record_id,payload,tenant_id,created_by) VALUES('bms.agenda',p_id,proposed,p_tenant,actor) RETURNING revision INTO rev;
 ELSIF p_action='UPDATE' THEN
  UPDATE public.convay_entity_records SET payload=proposed WHERE entity_key='bms.agenda' AND record_id=p_id AND tenant_id=p_tenant AND revision=p_expected RETURNING revision INTO rev;
 ELSE
  DELETE FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=p_id AND tenant_id=p_tenant AND revision=p_expected RETURNING revision INTO rev;
 END IF;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM convay_private.studio_registry_write_authority WHERE transaction_id=txid_current() AND backend_pid=pg_backend_pid()) THEN
  RAISE EXCEPTION 'Studio write did not consume exact row authority' USING ERRCODE='40001';
 END IF;
 RETURN rev;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_write_agenda_row(uuid,text,int,text,text,jsonb,bigint) FROM PUBLIC,anon,authenticated,service_role;
