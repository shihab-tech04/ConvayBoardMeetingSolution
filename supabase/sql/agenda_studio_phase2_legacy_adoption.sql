-- Agenda Studio legacy adoption candidate. NOT an installed migration.
-- Operator-only, reviewed source and independent data recovery required before use.
-- Do not supply actual production identities/data in GitHub. Never spoof auth.uid().
-- Activate the already-approved tenant and phase1 in the SAME cutover transaction,
-- after recovery and acceptance gates. No global ownership migration or auto-grants.
CREATE TABLE convay_private.studio_legacy_adoption_authority (
 transaction_id bigint NOT NULL, backend_pid int NOT NULL, record_id text NOT NULL,
 tenant_id uuid NOT NULL, owner_id uuid NOT NULL, root_id text NOT NULL,
 old_revision bigint NOT NULL, old_payload_sha256 text NOT NULL, new_payload_sha256 text NOT NULL,
 PRIMARY KEY(transaction_id,backend_pid,record_id)
);
ALTER TABLE convay_private.studio_legacy_adoption_authority ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_legacy_adoption_authority FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION convay_private.studio_legacy_adoption_allowed(o public.convay_entity_records,n public.convay_entity_records)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF session_user <> 'postgres' OR auth.uid() IS NOT NULL THEN RETURN false; END IF;
 RETURN o.entity_key='bms.agenda' AND n.entity_key=o.entity_key
 AND n.record_id=o.record_id AND n.created_by=o.created_by AND n.created_at=o.created_at
 AND o.tenant_id IS NULL AND n.tenant_id IS NOT NULL
 AND o.payload->>'approval_status'='Draft' AND n.payload->>'approval_status'='Draft'
 AND o.payload->>'owner_user_id'=o.created_by::text
 AND NOT (o.payload ? 'studio_root_id' OR o.payload ? 'studio_version_no')
 AND n.payload->>'studio_version_no'='1'
 AND EXISTS(SELECT 1 FROM convay_private.studio_legacy_adoption_authority a
 WHERE a.transaction_id=txid_current() AND a.backend_pid=pg_backend_pid() AND a.record_id=o.record_id
 AND a.tenant_id=n.tenant_id AND a.owner_id=o.created_by AND a.root_id=n.payload->>'studio_root_id'
 AND a.old_revision=o.revision AND a.old_payload_sha256=encode(sha256(convert_to(o.payload::text,'UTF8')),'hex')
 AND a.new_payload_sha256=encode(sha256(convert_to(n.payload::text,'UTF8')),'hex'));
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_legacy_adoption_allowed(public.convay_entity_records,public.convay_entity_records) FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION convay_private.deny_unactivated_tenant_claim()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
 -- Exact, non-public operator migration intent. Ordinary callers retain every original guard.
 IF TG_OP='UPDATE' AND session_user='postgres' AND auth.uid() IS NULL THEN
  IF convay_private.studio_legacy_adoption_allowed(OLD,NEW) THEN
   RETURN NEW;
  END IF;
 END IF;
 IF TG_OP='INSERT' AND NEW.tenant_id IS NOT NULL THEN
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
  RAISE EXCEPTION 'Tenant ownership is not yet activated' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
  RAISE EXCEPTION 'Tenant ownership cannot be changed before activation' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION convay_private.guard_agenda_role_and_parent_approval()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
 v_previous text := coalesce(OLD.payload->>'approval_status','Draft');
 v_next text := coalesce(NEW.payload->>'approval_status','Draft');
 v_invalid boolean := false;
BEGIN
 -- Exact, non-public operator migration intent. Ordinary callers retain every original guard.
 IF TG_OP='UPDATE' AND session_user='postgres' AND auth.uid() IS NULL THEN
  IF convay_private.studio_legacy_adoption_allowed(OLD,NEW) THEN
   RETURN NEW;
  END IF;
 END IF;
 IF TG_OP='UPDATE' THEN
  IF OLD.entity_key='bms.agenda' AND OLD.payload ? 'studio_root_id' THEN
   IF convay_private.studio_revision_intent_target(OLD,NEW) IS NOT NULL THEN RETURN NEW; END IF;
  END IF;
 END IF;
 IF OLD.entity_key <> 'bms.agenda' THEN RETURN NEW; END IF;
 IF NEW.created_by IS DISTINCT FROM OLD.created_by THEN
   RAISE EXCEPTION 'Agenda creator identity cannot be reassigned' USING ERRCODE='42501';
 END IF;
 IF NOT (convay_private.has_permission('agd_review') OR convay_private.has_permission('agd_approve'))
    AND OLD.created_by IS DISTINCT FROM auth.uid() THEN
   RAISE EXCEPTION 'Agenda author may edit only their own records' USING ERRCODE='42501';
 END IF;
 IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
   RAISE EXCEPTION 'Agenda tenant cannot change through ordinary editing' USING ERRCODE='42501';
 END IF;
 -- A review-only account must never archive, reopen, approve or otherwise
 -- change a lifecycle field by bypassing the UI or by calling the generic RPC.
 IF v_next IS DISTINCT FROM v_previous THEN
   IF v_next='Revision Requested'
      AND v_previous IN ('Pending Approval','Pending Review','Ready for Review','Partially Approved') THEN
     IF NOT convay_private.has_permission('agd_review') THEN
       RAISE EXCEPTION 'Agenda review permission required' USING ERRCODE='42501';
     END IF;
   ELSIF v_next='Pending Approval'
      AND v_previous IN ('Draft','Incomplete','Reopened','Revision Requested') THEN
     IF NOT convay_private.has_permission('agd_submit') THEN
       RAISE EXCEPTION 'Agenda submission permission required' USING ERRCODE='42501';
     END IF;
   ELSIF NOT convay_private.has_permission('agd_approve') THEN
     RAISE EXCEPTION 'Agenda approver permission required for this transition'
       USING ERRCODE='42501';
   END IF;
 END IF;
 IF (NEW.payload->'archived_at' IS DISTINCT FROM OLD.payload->'archived_at'
     OR NEW.payload->'archived_by' IS DISTINCT FROM OLD.payload->'archived_by')
    AND NOT convay_private.has_permission('agd_approve') THEN
   RAISE EXCEPTION 'Agenda archiving requires approver permission' USING ERRCODE='42501';
 END IF;
 IF NEW.payload->'meeting_readiness' IS DISTINCT FROM OLD.payload->'meeting_readiness'
    AND v_next = v_previous AND NOT convay_private.has_permission('agd_approve') THEN
   RAISE EXCEPTION 'Agenda readiness requires an approver transition' USING ERRCODE='42501';
 END IF;
 IF NOT convay_private.has_permission('agd_submit') AND
    (NEW.payload - ARRAY['approval_status','approval_history','meeting_readiness',
       'updated_at','updated_by','archived_at','archived_by']) IS DISTINCT FROM
    (OLD.payload - ARRAY['approval_status','approval_history','meeting_readiness',
       'updated_at','updated_by','archived_at','archived_by']) THEN
   RAISE EXCEPTION 'Agenda reviewer cannot change content' USING ERRCODE='42501';
 END IF;

 IF v_next = 'Approved' AND v_previous <> 'Approved' THEN
   IF v_previous NOT IN ('Pending Approval','Pending Review','Ready for Review','Partially Approved') THEN
     RAISE EXCEPTION 'Submit an agenda for review before approval' USING ERRCODE='23514';
   END IF;
   IF NOT convay_private.has_permission('agd_approve') THEN
     RAISE EXCEPTION 'Agenda approver authorization required' USING ERRCODE='42501';
   END IF;
   IF coalesce(NEW.payload->'approval_history'->-1->>'action','') <> 'approve' THEN
     RAISE EXCEPTION 'Agenda approval requires an explicit approver decision' USING ERRCODE='23514';
   END IF;
   WITH RECURSIVE descendants(record_id,payload,path) AS (
     SELECT r.record_id,r.payload,ARRAY[r.record_id]
       FROM public.convay_entity_records r
       WHERE r.entity_key='bms.agenda'
         AND r.payload->>'parent_agenda_id' IN (OLD.record_id,OLD.payload->>'agenda_id')
     UNION ALL
     SELECT r.record_id,r.payload,d.path||r.record_id
       FROM public.convay_entity_records r
       JOIN descendants d ON r.payload->>'parent_agenda_id'
         IN (d.record_id,d.payload->>'agenda_id')
       WHERE r.entity_key='bms.agenda' AND NOT r.record_id=ANY(d.path)
   )
   SELECT EXISTS (
     SELECT 1 FROM descendants d
     WHERE coalesce(d.payload->>'approval_status','Draft')<>'Archived'
       AND nullif(d.payload->>'archived_at','') IS NULL
       AND d.payload->>'approval_status'<>'Approved'
   ) INTO v_invalid;
   IF v_invalid THEN
     RAISE EXCEPTION 'Approve all active child agendas before approving their parent'
       USING ERRCODE='23514';
   END IF;
 END IF;

 IF NEW.payload->>'meeting_readiness' = 'Meeting Ready' AND v_next <> 'Approved' THEN
   RAISE EXCEPTION 'Only approved agendas may be Meeting Ready' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION convay_private.studio_guard_registry_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE a uuid:=auth.uid(); row_data public.convay_entity_records; token convay_private.studio_registry_write_authority;
 protected boolean:=false; review_token convay_private.studio_review_write_authority; archive_token convay_private.studio_archive_write_authority; revision_target bigint;
BEGIN
 -- Exact, non-public operator migration intent. Ordinary callers retain every original guard.
 IF TG_OP='UPDATE' AND session_user='postgres' AND auth.uid() IS NULL THEN
  IF convay_private.studio_legacy_adoption_allowed(OLD,NEW) THEN
   DELETE FROM convay_private.studio_legacy_adoption_authority a WHERE a.transaction_id=txid_current() AND a.backend_pid=pg_backend_pid() AND a.record_id=OLD.record_id;
   RETURN NEW;
  END IF;
 END IF;
 IF TG_OP<>'INSERT' THEN protected:=convay_private.studio_registry_protected(OLD.entity_key,OLD.record_id,OLD.payload); END IF;
 IF TG_OP<>'DELETE' THEN protected:=protected OR convay_private.studio_registry_protected(NEW.entity_key,NEW.record_id,NEW.payload); END IF;
 -- Only the exact C15 path may introduce a Studio meeting link. All legacy
 -- link constraints, registry RLS and existing meeting guards remain active.
 IF TG_OP='INSERT' AND NEW.entity_key='bms.meetingAgendaLinks' AND
  (protected OR NEW.payload ? 'approved_version_no' OR NEW.payload ? 'approved_content_sha256' OR NEW.payload ? 'snapshot_sha256') THEN
  PERFORM convay_private.studio_validate_meeting_pin(NEW);
  RETURN NEW;
 END IF;
 IF TG_OP='UPDATE' AND (OLD.entity_key='bms.meetingAgendaLinks' OR NEW.entity_key='bms.meetingAgendaLinks') AND
  (protected OR OLD.payload ? 'approved_version_no' OR OLD.payload ? 'approved_content_sha256' OR OLD.payload ? 'snapshot_sha256'
   OR NEW.payload ? 'approved_version_no' OR NEW.payload ? 'approved_content_sha256' OR NEW.payload ? 'snapshot_sha256') THEN
  RAISE EXCEPTION 'Existing immutable Studio link cannot be rebound' USING ERRCODE='42501';
 END IF;
 IF TG_OP='DELETE' AND OLD.entity_key='bms.meetingAgendaLinks' AND protected THEN
  -- Only the existing draft owner with a current edit grant may unlink an
  -- unsubmitted planning record. Published/live/closed pins remain immutable.
  IF a IS NULL OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'mtg_update')
   OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records m WHERE m.entity_key='bms.meetings'
    AND m.tenant_id=OLD.tenant_id AND m.record_id=OLD.payload->>'meeting_id'
    AND m.created_by=a AND m.payload->>'approval_status'='Draft' FOR SHARE)
  THEN RAISE EXCEPTION 'Frozen meeting link cannot be removed' USING ERRCODE='42501'; END IF;
  RETURN OLD;
 END IF;
 IF NOT protected THEN RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END; END IF;

 IF TG_OP='UPDATE' AND OLD.entity_key='bms.agenda' AND a IS NOT NULL THEN
  revision_target:=convay_private.studio_revision_intent_target(OLD,NEW);
  IF revision_target IS NOT NULL THEN
   IF NEW.revision IS DISTINCT FROM revision_target THEN RAISE EXCEPTION 'Revision tracker did not record exact version advance' USING ERRCODE='40001'; END IF;
   DELETE FROM convay_private.studio_revision_write_authority z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid() AND z.record_id=OLD.record_id;
   RETURN NEW;
  END IF;
 END IF;
 -- C12 never changes content or review decisions; consume a one-row intent.
 IF TG_OP='UPDATE' AND OLD.entity_key='bms.agenda' AND a IS NOT NULL THEN
  DELETE FROM convay_private.studio_archive_write_authority m
  WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
   AND m.actor_id=a AND m.tenant_id=OLD.tenant_id AND m.record_id=OLD.record_id
   AND m.root_id=OLD.payload->>'studio_root_id' AND m.version_no::text=OLD.payload->>'studio_version_no'
   AND m.old_revision=OLD.revision AND m.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex')
  RETURNING * INTO archive_token;
  IF FOUND THEN
   IF (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by) IS DISTINCT FROM (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by)
    OR (NEW.payload-ARRAY['archived_at','archived_by','updated_at','updated_by']) IS DISTINCT FROM
       (OLD.payload-ARRAY['archived_at','archived_by','updated_at','updated_by'])
    OR OLD.payload->>'approval_status' NOT IN ('Draft','Approved','Rejected','Revision Requested')
    OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_approve')
    OR NOT (CASE WHEN OLD.payload->>'approval_status'='Draft' THEN OLD.created_by=a AND convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_view') AND convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_submit')
     AND EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=OLD.tenant_id AND v.root_id=archive_token.root_id AND v.version_no=archive_token.version_no AND v.state='Draft' AND v.created_by=a)
    ELSE convay_private.studio_frozen_capacity(OLD.tenant_id,archive_token.root_id,archive_token.version_no,a) IS NOT NULL END)
   THEN RAISE EXCEPTION 'Invalid exact archive authority' USING ERRCODE='42501'; END IF;
   RETURN NEW;
  END IF;
 END IF;
 -- Review authority is separate from the Phase 1 maker-only write intent.
 IF TG_OP='UPDATE' AND OLD.entity_key='bms.agenda' AND a IS NOT NULL THEN
  DELETE FROM convay_private.studio_review_write_authority m WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
   AND m.actor_id=a AND m.tenant_id=OLD.tenant_id AND m.record_id=OLD.record_id
   AND m.root_id=OLD.payload->>'studio_root_id' AND m.version_no::text=OLD.payload->>'studio_version_no'
   AND m.old_revision=OLD.revision AND m.state_from=OLD.payload->>'approval_status' AND m.state_to=NEW.payload->>'approval_status'
   AND m.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex') RETURNING * INTO review_token;
  IF FOUND THEN
   IF (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by) IS DISTINCT FROM (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by)
    OR (NEW.payload-ARRAY['approval_status','approval_history','meeting_readiness','updated_at','updated_by']) IS DISTINCT FROM
       (OLD.payload-ARRAY['approval_status','approval_history','meeting_readiness','updated_at','updated_by'])
    OR NOT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=review_token.tenant_id AND v.root_id=review_token.root_id AND v.version_no=review_token.version_no AND v.state=review_token.state_from AND v.archived_at IS NULL)
    OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_view') THEN RAISE EXCEPTION 'Invalid exact review write authority' USING ERRCODE='42501'; END IF;
   IF review_token.state_from='Draft' THEN
    IF review_token.state_to<>'Pending Approval' OR OLD.created_by IS DISTINCT FROM a OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_submit') THEN RAISE EXCEPTION 'Invalid submission authority' USING ERRCODE='42501'; END IF;
   ELSE
    IF review_token.state_from NOT IN ('Pending Approval','Partially Approved') OR review_token.state_to NOT IN ('Partially Approved','Approved','Rejected','Revision Requested')
     OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_approve')
     OR NOT EXISTS(SELECT 1 FROM convay_private.studio_recipients r WHERE r.tenant_id=review_token.tenant_id AND r.root_id=review_token.root_id AND r.version_no=review_token.version_no AND r.user_id=a AND r.kind='to')
     OR convay_private.studio_frozen_capacity(review_token.tenant_id,review_token.root_id,review_token.version_no,a) IS NULL
     OR (review_token.state_to='Revision Requested' AND NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_review')) THEN RAISE EXCEPTION 'Invalid checker authority' USING ERRCODE='42501'; END IF;
   END IF;
   RETURN NEW;
  END IF;
 END IF;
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
END $function$;

CREATE FUNCTION convay_private.studio_adopt_legacy_drafts(p_tenant uuid,p_owner uuid,p_manifest jsonb,p_request uuid,p_recovery_sha256 text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE row_count int; root_count int; q record; r public.convay_entity_records; p jsonb; v_rev bigint; tree jsonb; m_hash text; previous jsonb;
BEGIN
 IF current_user<>'postgres' OR session_user<>'postgres' OR auth.uid() IS NOT NULL THEN
  RAISE EXCEPTION 'Authorized database operator required' USING ERRCODE='42501';END IF;
 IF p_request IS NULL OR p_tenant IS NULL OR p_owner IS NULL OR p_recovery_sha256 IS NULL OR p_recovery_sha256 !~ '^[0-9a-f]{64}$'
  OR jsonb_typeof(p_manifest) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Explicit approved manifest and recovery reference required' USING ERRCODE='22023';END IF;
 row_count:=jsonb_array_length(p_manifest);
 IF row_count NOT BETWEEN 1 AND 1000 OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_manifest) x WHERE jsonb_typeof(x) IS DISTINCT FROM 'object')
 THEN RAISE EXCEPTION 'Invalid adoption manifest size or object' USING ERRCODE='22023';END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_manifest) x
 WHERE (SELECT count(*) FROM jsonb_object_keys(x))<>4 OR jsonb_typeof(x->'record_id') IS DISTINCT FROM 'string'
 OR jsonb_typeof(x->'root_id') IS DISTINCT FROM 'string' OR jsonb_typeof(x->'revision') IS DISTINCT FROM 'string'
 OR jsonb_typeof(x->'payload_sha256') IS DISTINCT FROM 'string'
 OR length(x->>'record_id') NOT BETWEEN 1 AND 180 OR length(x->>'root_id') NOT BETWEEN 1 AND 180
 OR x->>'revision' !~ '^[1-9][0-9]{0,18}$' OR x->>'payload_sha256' !~ '^[0-9a-f]{64}$')
 OR (SELECT count(DISTINCT x->>'record_id') FROM jsonb_array_elements(p_manifest) x)<>row_count
 THEN RAISE EXCEPTION 'Invalid or duplicate manifest entries' USING ERRCODE='22023';END IF;
 m_hash:=encode(sha256(convert_to(p_manifest::text,'UTF8')),'hex');
 PERFORM pg_advisory_xact_lock(hashtext('convay-studio-legacy-adoption:'||p_tenant::text));
 SELECT e.details INTO previous FROM convay_private.tenant_control_events e
 WHERE e.tenant_id=p_tenant AND e.actor_id=p_owner AND e.request_id=p_request AND e.action='agenda_legacy_adopt';
 IF FOUND THEN
  IF previous->>'manifest_sha256' IS DISTINCT FROM m_hash OR previous->>'recovery_sha256' IS DISTINCT FROM p_recovery_sha256
  THEN RAISE EXCEPTION 'Adoption request input changed' USING ERRCODE='23505';END IF;
  RETURN previous||jsonb_build_object('replayed',true);
 END IF;
 IF NOT convay_private.studio_tenant_enabled(p_tenant)
 OR NOT EXISTS(SELECT 1 FROM convay_private.tenant_memberships a WHERE a.tenant_id=p_tenant AND a.user_id=p_owner AND a.membership_role='tenant_admin' AND a.membership_state='active' AND a.revoked_at IS NULL)
 OR NOT convay_private.studio_user_has_grant(p_tenant,p_owner,'agd_view')
 OR NOT convay_private.studio_user_has_grant(p_tenant,p_owner,'agd_submit')
 THEN RAISE EXCEPTION 'Exact approved active company and maker required' USING ERRCODE='42501';END IF;
 -- One bounded maintenance transaction; prevent concurrent new descendants or links during cutover.
 LOCK TABLE public.convay_entity_records IN SHARE ROW EXCLUSIVE MODE;
 FOR q IN SELECT x->>'record_id' id,x->>'root_id' root,x->>'revision' rev,x->>'payload_sha256' hash FROM jsonb_array_elements(p_manifest) x ORDER BY x->>'record_id' LOOP
  SELECT * INTO r FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.record_id=q.id FOR UPDATE;
  IF NOT FOUND OR r.tenant_id IS NOT NULL OR r.created_by IS DISTINCT FROM p_owner OR r.payload->>'owner_user_id' IS DISTINCT FROM p_owner::text
  OR r.payload->>'id' IS DISTINCT FROM q.id OR r.revision::text IS DISTINCT FROM q.rev OR r.payload->>'approval_status' IS DISTINCT FROM 'Draft'
  OR NULLIF(r.payload->>'archived_at','') IS NOT NULL OR r.payload->'is_temporary'='true'::jsonb
  OR r.payload ? 'studio_root_id' OR r.payload ? 'studio_version_no'
  OR encode(sha256(convert_to(r.payload::text,'UTF8')),'hex') IS DISTINCT FROM q.hash
  THEN RAISE EXCEPTION 'Legacy source changed, ineligible or outside approved owner scope' USING ERRCODE='42501';END IF;
  IF q.id=q.root AND (NULLIF(r.payload->>'parent_agenda_id','') IS NOT NULL OR r.payload->'agenda_studio'->>'business_version' IS DISTINCT FROM '1')
  THEN RAISE EXCEPTION 'Only existing version-one draft roots may be adopted' USING ERRCODE='23514';END IF;
  IF EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.root_id=q.root)
  THEN RAISE EXCEPTION 'Existing authoritative version must not be overwritten' USING ERRCODE='23505';END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda'
 AND e.payload->>'parent_agenda_id' IN(SELECT x->>'record_id' FROM jsonb_array_elements(p_manifest) x)
 AND e.record_id NOT IN(SELECT x->>'record_id' FROM jsonb_array_elements(p_manifest) x))
 OR EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key IN('bms.agendaDocumentLinks','bms.meetingAgendaLinks')
 AND e.payload->>'agenda_id' IN(SELECT x->>'record_id' FROM jsonb_array_elements(p_manifest) x))
 THEN RAISE EXCEPTION 'Incomplete tree or legacy links require reconciliation' USING ERRCODE='23503';END IF;
 root_count:=0;
 FOR q IN SELECT DISTINCT x->>'root_id' root FROM jsonb_array_elements(p_manifest) x LOOP
  SELECT jsonb_agg(jsonb_build_object('id',e.record_id,'parent',nullif(e.payload->>'parent_agenda_id',''),'level',e.payload->'agenda_level',
   'order',e.payload->'display_order','title',e.payload->>'agenda_title','revision',e.revision::text)) INTO tree
  FROM public.convay_entity_records e JOIN jsonb_array_elements(p_manifest) x ON e.record_id=x->>'record_id'
  WHERE e.entity_key='bms.agenda' AND x->>'root_id'=q.root;
  IF NOT COALESCE(convay_private.studio_tree_valid(q.root,tree),false) THEN RAISE EXCEPTION 'Invalid or incomplete approved tree' USING ERRCODE='23514';END IF;
  root_count:=root_count+1;
 END LOOP;
 FOR q IN SELECT x->>'record_id' id,x->>'root_id' root,x->>'revision' rev,x->>'payload_sha256' hash FROM jsonb_array_elements(p_manifest) x ORDER BY x->>'record_id' LOOP
  SELECT * INTO STRICT r FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.record_id=q.id;
  p:=r.payload||jsonb_build_object('studio_root_id',q.root,'studio_version_no',1);
  IF q.id=q.root THEN p:=jsonb_set(p,'{agenda_studio}',convay_private.studio_clear_template(p->'agenda_studio'));END IF;
  INSERT INTO convay_private.studio_legacy_adoption_authority VALUES(txid_current(),pg_backend_pid(),q.id,p_tenant,p_owner,q.root,r.revision,q.hash,encode(sha256(convert_to(p::text,'UTF8')),'hex'));
  UPDATE public.convay_entity_records e SET tenant_id=p_tenant,payload=p WHERE e.entity_key='bms.agenda' AND e.record_id=q.id RETURNING e.revision INTO v_rev;
  IF NOT FOUND OR v_rev<>r.revision+1 OR EXISTS(SELECT 1 FROM convay_private.studio_legacy_adoption_authority a WHERE a.transaction_id=txid_current() AND a.backend_pid=pg_backend_pid() AND a.record_id=q.id)
  OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.record_id=q.id AND e.payload=p AND e.tenant_id=p_tenant AND e.created_by=p_owner AND e.created_at=r.created_at)
  THEN RAISE EXCEPTION 'Exact adoption readback failed' USING ERRCODE='40001';END IF;
  IF q.id=q.root THEN INSERT INTO convay_private.studio_versions(tenant_id,root_id,version_no,state,created_by,created_at,revision)
   VALUES(p_tenant,q.id,1,'Draft',p_owner,r.created_at,v_rev);END IF;
 END LOOP;
 previous:=jsonb_build_object('manifest_sha256',m_hash,'recovery_sha256',p_recovery_sha256,'rows',row_count,'roots',root_count,
 'executor',session_user,'actor_id_semantics','approved legacy owner; delegated database operator, not authenticated application request');
 INSERT INTO convay_private.tenant_control_events(tenant_id,actor_id,request_id,action,target_user_id,details)
 VALUES(p_tenant,p_owner,p_request,'agenda_legacy_adopt',p_owner,previous);
 RETURN previous||jsonb_build_object('replayed',false);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_adopt_legacy_drafts(uuid,uuid,jsonb,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
