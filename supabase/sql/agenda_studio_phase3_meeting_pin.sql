-- C15 first consumer slice: enforce exact approved snapshot pins in the
-- existing meeting relationship transaction. No new grant, no public route,
-- no legacy policy replacement and no historical backfill.
ALTER TABLE convay_private.studio_runtime_contract ADD COLUMN phase3_meeting_binding_enabled boolean NOT NULL DEFAULT false;

CREATE FUNCTION convay_private.studio_validate_meeting_pin(p_link public.convay_entity_records)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); t uuid:=p_link.tenant_id; r text; mid text; ver int; h text;
 root public.convay_entity_records; m public.convay_entity_records; v convay_private.studio_versions;
 s convay_private.studio_snapshots; x jsonb; l convay_private.studio_attachment_link;
 u convay_private.studio_uploads; p convay_private.studio_publications; frozen jsonb;
BEGIN
 IF a IS NULL OR t IS NULL OR p_link.entity_key IS DISTINCT FROM 'bms.meetingAgendaLinks'
 OR p_link.payload->>'id' IS DISTINCT FROM p_link.record_id
 OR NOT convay_private.studio_tenant_enabled(t)
 OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase3_meeting_binding_enabled)
 OR NOT convay_private.studio_user_has_grant(t,a,'agd_view')
 OR NOT (convay_private.studio_user_has_grant(t,a,'mtg_create') OR convay_private.studio_user_has_grant(t,a,'mtg_update'))
 THEN RAISE EXCEPTION 'Authorized meeting binding unavailable' USING ERRCODE='42501';END IF;
 r:=p_link.payload->>'agenda_id';mid:=p_link.payload->>'meeting_id';h:=p_link.payload->>'approved_content_sha256';
 IF r IS NULL OR r='' OR r<>btrim(r) OR mid IS NULL OR mid='' OR mid<>btrim(mid)
 OR jsonb_typeof(p_link.payload->'approved_version_no') IS DISTINCT FROM 'number'
 OR p_link.payload->>'approved_version_no' !~ '^[1-9][0-9]{0,8}$'
 OR jsonb_typeof(p_link.payload->'approved_content_sha256') IS DISTINCT FROM 'string' OR h !~ '^[0-9a-f]{64}$'
 OR (p_link.payload ? 'snapshot_sha256' AND p_link.payload->>'snapshot_sha256' IS DISTINCT FROM h)
 THEN RAISE EXCEPTION 'Exact approved version and content checksum required' USING ERRCODE='22023';END IF;
 ver:=(p_link.payload->>'approved_version_no')::int;
 -- Match existing meeting batch's meeting -> agenda lock order. Reopen and
 -- archive both lock the agenda root before checking for bound links.
 SELECT * INTO m FROM public.convay_entity_records WHERE entity_key='bms.meetings' AND record_id=mid AND tenant_id=t FOR UPDATE;
 IF NOT FOUND OR m.payload->>'meeting_id' IS DISTINCT FROM mid OR m.payload->>'approval_status' NOT IN ('Draft','Pending Approval')
 OR (m.created_by IS DISTINCT FROM a AND NOT convay_private.studio_user_has_grant(t,a,'mtg_update'))
 THEN RAISE EXCEPTION 'Authorized editable meeting required' USING ERRCODE='42501';END IF;
 SELECT * INTO root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=r AND tenant_id=t FOR UPDATE;
 IF NOT FOUND OR root.payload->>'studio_root_id' IS DISTINCT FROM r
 OR root.payload->>'studio_version_no' IS DISTINCT FROM ver::text
 OR root.payload->>'approval_status' IS DISTINCT FROM 'Approved'
 OR NULLIF(root.payload->>'parent_agenda_id','') IS NOT NULL OR NULLIF(root.payload->>'archived_at','') IS NOT NULL
 OR root.payload->>'meeting_readiness' IS DISTINCT FROM 'Meeting Ready'
 OR NULLIF(root.payload->>'governance_body_id','') IS NULL
 OR m.payload->>'governance_body_id' IS DISTINCT FROM root.payload->>'governance_body_id'
 THEN RAISE EXCEPTION 'Current approved, ready, same-body Studio root required' USING ERRCODE='23514';END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=t AND root_id=r AND version_no=ver FOR SHARE;
 IF NOT FOUND OR v.state IS DISTINCT FROM 'Approved' OR v.archived_at IS NOT NULL
 OR EXISTS(SELECT 1 FROM convay_private.studio_versions z WHERE z.tenant_id=t AND z.root_id=r AND z.version_no>ver)
 OR convay_private.studio_frozen_capacity(t,r,ver,a) IS NULL
 THEN RAISE EXCEPTION 'Exact eligible approved version required' USING ERRCODE='42501';END IF;
 SELECT * INTO STRICT s FROM convay_private.studio_snapshots WHERE tenant_id=t AND root_id=r AND version_no=ver;
 frozen:=convay_private.studio_project_frozen_snapshot(t,r,ver)->'snapshot';
 IF s.content_sha256 IS DISTINCT FROM h OR frozen->>'approval_status' IS DISTINCT FROM 'Approved'
 OR frozen->>'content_sha256' IS DISTINCT FROM h
 OR convay_private.studio_hash_row(root.payload) IS DISTINCT FROM convay_private.studio_hash_row(s.content->'root')
 THEN RAISE EXCEPTION 'Approved snapshot content mismatch' USING ERRCODE='40001';END IF;
 IF NOT EXISTS(SELECT 1 FROM storage.objects o JOIN storage.buckets b ON b.id=o.bucket_id AND NOT b.public
  WHERE o.bucket_id='agenda-artifacts' AND o.name=s.artifact_path AND o.version=s.presentation->>'storage_version'
   AND o.metadata->>'mimetype'='application/pdf' FOR SHARE OF o,b)
 THEN RAISE EXCEPTION 'Pinned printable artifact unavailable' USING ERRCODE='23503';END IF;
 PERFORM 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=t AND e.payload->>'studio_root_id'=r ORDER BY e.record_id COLLATE "C" FOR SHARE;
 IF (SELECT count(*) FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=t AND e.payload->>'studio_root_id'=r)<>1+jsonb_array_length(s.content->'items')
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(s.content->'items') i
  LEFT JOIN public.convay_entity_records e ON e.entity_key='bms.agenda' AND e.tenant_id=t AND e.record_id=i->>'id'
  WHERE e.record_id IS NULL OR e.payload->>'approval_status' IS DISTINCT FROM 'Approved'
   OR e.payload->>'studio_root_id' IS DISTINCT FROM r OR e.payload->>'studio_version_no' IS DISTINCT FROM ver::text
   OR NULLIF(e.payload->>'archived_at','') IS NOT NULL OR convay_private.studio_hash_row(e.payload) IS DISTINCT FROM convay_private.studio_hash_row(i))
 THEN RAISE EXCEPTION 'Approved descendant tree changed' USING ERRCODE='23514';END IF;
 -- Publication and provider version must be verified, not inferred from a
 -- queued job or the latest Library version.
 IF (SELECT count(*) FROM convay_private.studio_attachment_link WHERE tenant_id=t AND root_id=r AND version_no=ver)
 <>jsonb_array_length(s.content->'links')+jsonb_array_length(s.content->'staged_attachments')
 THEN RAISE EXCEPTION 'Frozen attachment count mismatch' USING ERRCODE='23514';END IF;
 FOR x IN SELECT value FROM jsonb_array_elements((s.content->'links')||(s.content->'staged_attachments')) LOOP
  SELECT * INTO l FROM convay_private.studio_attachment_link WHERE tenant_id=t AND root_id=r AND version_no=ver AND link_id=(x->>'id')::uuid FOR SHARE;
  IF NOT FOUND OR l.item_id IS DISTINCT FROM x->>'agenda_id' OR l.sha256 IS DISTINCT FROM x->>'sha256' OR l.origin IS DISTINCT FROM x->>'origin'
  THEN RAISE EXCEPTION 'Frozen attachment identity changed' USING ERRCODE='23514';END IF;
  IF l.origin='staged' THEN
   SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=t AND root_id=r AND upload_id=l.upload_id AND state='verified' FOR SHARE;
   IF NOT FOUND OR u.upload_id::text IS DISTINCT FROM x->>'upload_id' OR u.sha256 IS DISTINCT FROM l.sha256 OR NOT EXISTS(
    SELECT 1 FROM storage.objects o JOIN storage.buckets b ON b.id=o.bucket_id AND NOT b.public
    WHERE o.bucket_id='agenda-staging' AND o.name=u.storage_path AND o.version=u.storage_version
    AND o.metadata->>'size'=l.bytes::text AND o.metadata->>'mimetype'=l.mime_type FOR SHARE OF o,b)
   THEN RAISE EXCEPTION 'Staged pin unavailable' USING ERRCODE='23503';END IF;
   SELECT * INTO p FROM convay_private.studio_publications WHERE tenant_id=t AND upload_id=l.upload_id AND root_id=r AND state='registered' FOR SHARE;
   IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records d JOIN public.convay_entity_records dv
    ON dv.entity_key='bms.docversions' AND dv.tenant_id=d.tenant_id AND dv.record_id=p.document_version_id AND dv.payload->>'document_id'=d.record_id
    JOIN public.convay_document_content c ON c.document_id=d.record_id AND c.version_id=dv.record_id AND c.content_type='original_file'
    JOIN storage.objects o ON o.bucket_id='convay-documents' AND o.name=c.storage_path
    JOIN storage.buckets b ON b.id=o.bucket_id AND NOT b.public
    WHERE d.entity_key='bms.documents' AND d.tenant_id=t AND d.record_id=p.document_id
     AND d.payload->>'approval_status'='Approved' AND dv.payload->>'approval_status'='Approved'
     AND NULLIF(d.payload->>'archived_at','') IS NULL AND NULLIF(dv.payload->>'archived_at','') IS NULL
     AND dv.payload->>'checksum'=l.sha256 AND c.size=l.bytes AND c.mime_type=l.mime_type
     AND o.metadata->>'size'=l.bytes::text AND o.metadata->>'mimetype'=l.mime_type AND NULLIF(o.version,'') IS NOT NULL FOR SHARE OF d,dv,c,o,b)
   THEN RAISE EXCEPTION 'Exact approved document publication incomplete' USING ERRCODE='23503';END IF;
  ELSE
   IF (l.document_id,l.document_version_id) IS DISTINCT FROM (x->>'document_id',x->>'document_version_id')
   OR NOT convay_private.studio_library_actor_allowed(t,a,l.document_id)
   OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records d JOIN public.convay_entity_records dv ON dv.entity_key='bms.docversions' AND dv.tenant_id=d.tenant_id
     AND dv.record_id=l.document_version_id AND dv.payload->>'document_id'=d.record_id
    JOIN public.convay_document_content c ON c.document_id=d.record_id AND c.version_id=dv.record_id AND c.content_type='original_file'
    JOIN storage.objects o ON o.bucket_id='convay-documents' AND o.name=c.storage_path JOIN storage.buckets b ON b.id=o.bucket_id AND NOT b.public
    WHERE d.entity_key='bms.documents' AND d.tenant_id=t AND d.record_id=l.document_id
     AND d.payload->>'approval_status'='Approved' AND dv.payload->>'approval_status'='Approved'
     AND NULLIF(d.payload->>'archived_at','') IS NULL AND NULLIF(dv.payload->>'archived_at','') IS NULL
     AND dv.payload->>'checksum'=l.sha256 AND c.storage_path=l.library_storage_path AND o.version=l.library_storage_version
     AND c.size=l.bytes AND c.mime_type=l.mime_type AND o.metadata->>'size'=l.bytes::text AND o.metadata->>'mimetype'=l.mime_type FOR SHARE OF d,dv,c,o,b)
   THEN RAISE EXCEPTION 'Exact Library pin unavailable' USING ERRCODE='42501';END IF;
  END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM public.convay_entity_records z WHERE z.entity_key='bms.meetingAgendaLinks' AND z.tenant_id=t
  AND z.payload->>'meeting_id'=mid AND z.payload->>'agenda_id'=r AND z.record_id<>p_link.record_id)
 THEN RAISE EXCEPTION 'Duplicate meeting agenda selection' USING ERRCODE='23505';END IF;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_validate_meeting_pin(public.convay_entity_records) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.studio_guard_registry_mutation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); row_data public.convay_entity_records; token convay_private.studio_registry_write_authority;
 protected boolean:=false; review_token convay_private.studio_review_write_authority; archive_token convay_private.studio_archive_write_authority; revision_target bigint;
BEGIN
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
    OR OLD.payload->>'approval_status' NOT IN ('Approved','Rejected','Revision Requested')
    OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_approve')
    OR convay_private.studio_frozen_capacity(OLD.tenant_id,archive_token.root_id,archive_token.version_no,a) IS NULL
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
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_guard_registry_mutation() FROM PUBLIC,anon,authenticated,service_role;
