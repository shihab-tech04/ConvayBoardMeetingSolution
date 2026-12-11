-- Exact hosted migration 20261209032033; replay transaction wrapper only.
-- Source: SQL03 read-only additive slice, verified in run 48212658638.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('convay-sql03-template-runtime-validation'));
DO $preflight$
BEGIN
 IF pg_catalog.to_regprocedure('convay_private.meeting_window(text,text,text,text)') IS NOT NULL
 OR pg_catalog.to_regprocedure('public.convay_read_participant_availability(uuid,uuid[],text,text,text,text,text)') IS NOT NULL
 OR pg_catalog.to_regprocedure('convay_private.resolve_staged_file_reference(uuid,text,text)') IS NOT NULL
 OR pg_catalog.to_regprocedure('public.convay_read_staged_file_reference(uuid,text,text)') IS NOT NULL THEN
   RAISE EXCEPTION 'Candidate objects already exist; do not overwrite' USING ERRCODE='55000';
 END IF;
 IF pg_catalog.to_regprocedure('convay_private.registry_authorized(text,text)') IS NULL
 OR pg_catalog.to_regprocedure('convay_private.document_scope_authorized(text,text)') IS NULL
 OR pg_catalog.to_regprocedure('convay_private.storage_tenant_member_active(text)') IS NULL THEN
   RAISE EXCEPTION 'Required authorization helper missing' USING ERRCODE='55000';
 END IF;
END $preflight$;
CREATE FUNCTION convay_private.meeting_window(p_day text,p_start text,p_end text,p_zone text)
RETURNS tstzrange LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $window$
DECLARE z text; d date; s time; e time; start_at timestamptz; end_at timestamptz;
BEGIN
 IF p_day IS NULL OR p_day !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
   OR coalesce(p_start,'') !~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$'
   OR coalesce(p_end,'') !~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$' THEN RETURN NULL; END IF;
 z:=split_part(coalesce(p_zone,''),' (',1);
 IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=z) THEN RETURN NULL; END IF;
 BEGIN d:=p_day::date;s:=p_start::time;e:=p_end::time;
 EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN RETURN NULL; END;
 IF e<=s THEN RETURN NULL; END IF;
 start_at:=(d+s) AT TIME ZONE z;end_at:=(d+e) AT TIME ZONE z;
 IF end_at<=start_at OR (start_at AT TIME ZONE z)<>(d+s) OR (end_at AT TIME ZONE z)<>(d+e) THEN RETURN NULL; END IF;
 RETURN tstzrange(start_at,end_at,'[)');
END $window$;
REVOKE ALL ON FUNCTION convay_private.meeting_window(text,text,text,text) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.convay_read_participant_availability(
 p_tenant_id uuid,p_user_ids uuid[],p_meeting_date text,p_start_time text,p_end_time text,p_time_zone text,
 p_exclude_meeting_id text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $availability$
DECLARE w tstzrange; uid uuid; result jsonb:='[]'; conflicts int; unknowns int;
BEGIN
 IF auth.uid() IS NULL OR p_tenant_id IS NULL THEN RAISE EXCEPTION 'Company access required' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM convay_private.tenant_memberships m JOIN convay_private.tenants t ON t.id=m.tenant_id
 JOIN public.user_profiles p ON p.user_id=m.user_id
 WHERE m.tenant_id=p_tenant_id AND m.user_id=auth.uid() AND m.membership_role='tenant_admin'
   AND m.membership_state='active' AND m.revoked_at IS NULL AND p.account_status='active'
   AND t.lifecycle_state IN ('active','provisioning') FOR SHARE OF m,t,p NOWAIT;
 IF NOT FOUND THEN RAISE EXCEPTION 'Company access required' USING ERRCODE='42501'; END IF;
 w:=convay_private.meeting_window(p_meeting_date,p_start_time,p_end_time,p_time_zone);
 IF w IS NULL OR coalesce(cardinality(p_user_ids),0) NOT BETWEEN 1 AND 200
    OR (SELECT count(DISTINCT x) FROM unnest(p_user_ids) x)<>cardinality(p_user_ids)
 THEN RAISE EXCEPTION 'Valid meeting window and unique member IDs required' USING ERRCODE='22023'; END IF;
 FOR uid IN SELECT x FROM unnest(p_user_ids) x ORDER BY x LOOP
   PERFORM 1 FROM convay_private.tenant_memberships m JOIN public.user_profiles p ON p.user_id=m.user_id
     WHERE m.tenant_id=p_tenant_id AND m.user_id=uid AND m.membership_state='active'
       AND m.revoked_at IS NULL AND p.account_status='active' FOR SHARE OF m,p NOWAIT;
   IF NOT FOUND THEN RAISE EXCEPTION 'Company participant unavailable' USING ERRCODE='42501'; END IF;
   WITH meetings AS (
     SELECT convay_private.meeting_window(m.payload->>'meeting_date',m.payload->>'start_time',
       m.payload->>'end_time',m.payload->>'time_zone') AS mw
     FROM public.convay_entity_records m WHERE m.entity_key='bms.meetings' AND m.tenant_id=p_tenant_id
      AND m.record_id IS DISTINCT FROM p_exclude_meeting_id
      AND (p_exclude_meeting_id IS NULL OR m.payload->>'meeting_id' IS DISTINCT FROM p_exclude_meeting_id)
      AND m.payload->>'approval_status' IN ('Scheduled','Published','In Progress')
      AND EXISTS(SELECT 1 FROM public.convay_entity_records l
        WHERE l.entity_key='bms.meetingParticipantLinks' AND l.tenant_id=p_tenant_id
          AND l.payload->>'meeting_id' IN (m.record_id,m.payload->>'meeting_id')
          AND l.payload->>'user_id'=uid::text)
   )
   SELECT count(*) FILTER(WHERE mw && w),count(*) FILTER(WHERE mw IS NULL) INTO conflicts,unknowns FROM meetings;
   result:=result||pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('user_id',uid,
      'known_conflicts',conflicts,'unknown_commitments',unknowns,
      'state',CASE WHEN conflicts>0 THEN 'conflict' WHEN unknowns>0 THEN 'unknown' ELSE 'no_known_conflict' END));
 END LOOP;
 RETURN pg_catalog.jsonb_build_object('tenant_id',p_tenant_id,'source','convay_scheduled_meetings',
   'external_calendar_verified',false,'participants',result);
END $availability$;
REVOKE ALL ON FUNCTION public.convay_read_participant_availability(uuid,uuid[],text,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_read_participant_availability(uuid,uuid[],text,text,text,text,text) TO authenticated;

-- SQL03 file reference: reuse versioned document content and actual private
-- Storage object identity. No bytes, browser File, mutable latest pointer,
-- arbitrary URLs, client size or client MIME can substitute for a stored file.
CREATE FUNCTION convay_private.resolve_staged_file_reference(
 p_tenant_id uuid,p_document_id text,p_version_id text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $file$
DECLARE
 c public.convay_document_content%ROWTYPE;
 o storage.objects%ROWTYPE;
 v_actor uuid:=auth.uid();
BEGIN
 IF v_actor IS NULL OR p_tenant_id IS NULL OR p_document_id IS NULL OR p_version_id IS NULL
    OR length(p_document_id) NOT BETWEEN 1 AND 160 OR length(p_version_id) NOT BETWEEN 1 AND 160
    OR p_document_id !~ '^[a-zA-Z0-9_-]+$' OR p_version_id !~ '^[a-zA-Z0-9_-]+$'
    OR p_version_id='latest' THEN
   RAISE EXCEPTION 'Canonical document and version required' USING ERRCODE='23514';
 END IF;
 PERFORM 1 FROM convay_private.tenant_memberships m
 JOIN convay_private.tenants t ON t.id=m.tenant_id
 JOIN public.user_profiles p ON p.user_id=m.user_id
 WHERE m.tenant_id=p_tenant_id AND m.user_id=v_actor
   AND m.membership_state='active' AND m.revoked_at IS NULL AND m.revision>0
   AND t.lifecycle_state='active' AND p.account_status='active'
 FOR SHARE OF m,t,p NOWAIT;
 IF NOT FOUND OR NOT coalesce(convay_private.registry_authorized('bms.documents','read'),false)
    OR NOT coalesce(convay_private.registry_authorized('bms.docversions','read'),false)
    OR NOT coalesce(convay_private.document_scope_authorized(p_document_id,'view'),false) THEN
   RAISE EXCEPTION 'Document reference unavailable' USING ERRCODE='42501';
 END IF;
 PERFORM 1 FROM public.convay_entity_records d
 JOIN public.convay_entity_records v ON v.entity_key='bms.docversions'
    AND v.record_id=p_version_id AND v.tenant_id=d.tenant_id
    AND v.payload->>'document_id'=d.record_id AND v.payload->>'version_id'=v.record_id
 WHERE d.entity_key='bms.documents' AND d.record_id=p_document_id
   AND d.tenant_id=p_tenant_id AND d.payload->>'doc_id'=p_document_id
 FOR SHARE OF d,v NOWAIT;
 IF NOT FOUND THEN RAISE EXCEPTION 'Document reference unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO c FROM public.convay_document_content
 WHERE id='file:'||p_document_id||':'||p_version_id
   AND document_id=p_document_id AND version_id=p_version_id AND content_type='original_file'
 FOR SHARE NOWAIT;
 IF NOT FOUND OR c.storage_path IS NULL
    OR split_part(c.storage_path,'/',1)<>p_document_id
    OR split_part(c.storage_path,'/',2)<>p_version_id
    OR split_part(c.storage_path,'/',3)<>'original'
    OR split_part(c.storage_path,'/',4) !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR array_length(string_to_array(c.storage_path,'/'),1)<>4
    OR NOT coalesce(convay_private.storage_tenant_member_active(c.storage_path),false) THEN
   RAISE EXCEPTION 'Document content unavailable' USING ERRCODE='42501';
 END IF;
 SELECT * INTO o FROM storage.objects
 WHERE bucket_id='convay-documents' AND name=c.storage_path
 FOR SHARE NOWAIT;
 IF NOT FOUND OR nullif(o.version,'') IS NULL OR o.metadata IS NULL
    OR coalesce(o.metadata->>'size','') !~ '^[0-9]{1,12}$'
    OR nullif(o.metadata->>'mimetype','') IS NULL
    OR NOT EXISTS (SELECT 1 FROM storage.buckets b WHERE b.id='convay-documents' AND NOT b.public)
 THEN RAISE EXCEPTION 'Private stored object unavailable' USING ERRCODE='42501'; END IF;
 -- EntryForm file default: max 5 files, 2 MB each. The authoritative
 -- object metadata (not user metadata or request fields) must match content.
 IF (o.metadata->>'size')::bigint NOT BETWEEN 1 AND 2097152
    OR c.size IS DISTINCT FROM (o.metadata->>'size')::bigint
    OR c.mime_type IS DISTINCT FROM o.metadata->>'mimetype' THEN
   RAISE EXCEPTION 'Stored file metadata or size invalid' USING ERRCODE='23514';
 END IF;
 RETURN pg_catalog.jsonb_build_object('document_id',p_document_id,'version_id',p_version_id,
   'content_id',c.id,'storage_path',c.storage_path,'storage_version',o.version);
END $file$;
REVOKE ALL ON FUNCTION convay_private.resolve_staged_file_reference(uuid,text,text) FROM PUBLIC,anon,authenticated;

-- Narrow read-only lookup for Gemini; no write, download or extra access grant.
CREATE FUNCTION public.convay_read_staged_file_reference(
 p_tenant_id uuid,p_document_id text,p_version_id text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
 RETURN convay_private.resolve_staged_file_reference(p_tenant_id,p_document_id,p_version_id);
END $fn$;
REVOKE ALL ON FUNCTION public.convay_read_staged_file_reference(uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_read_staged_file_reference(uuid,text,text) TO authenticated;

DO $acl$
DECLARE f regprocedure;
BEGIN
 FOREACH f IN ARRAY ARRAY[
 'public.convay_read_participant_availability(uuid,uuid[],text,text,text,text,text)'::regprocedure,
 'public.convay_read_staged_file_reference(uuid,text,text)'::regprocedure] LOOP
   IF pg_catalog.has_function_privilege('anon',f,'EXECUTE') OR NOT pg_catalog.has_function_privilege('authenticated',f,'EXECUTE') THEN
     RAISE EXCEPTION 'RPC grant mismatch' USING ERRCODE='42501';
   END IF;
 END LOOP;
 FOREACH f IN ARRAY ARRAY['convay_private.meeting_window(text,text,text,text)'::regprocedure,'convay_private.resolve_staged_file_reference(uuid,text,text)'::regprocedure] LOOP
   IF pg_catalog.has_function_privilege('anon',f,'EXECUTE') OR pg_catalog.has_function_privilege('authenticated',f,'EXECUTE') THEN
     RAISE EXCEPTION 'Private helper grant mismatch' USING ERRCODE='42501';
   END IF;
 END LOOP;
END $acl$;
DO $test$
BEGIN
 IF convay_private.meeting_window('2026-12-09','09:00','10:00','Asia/Dhaka') IS DISTINCT FROM tstzrange('2026-12-09 03:00+00','2026-12-09 04:00+00','[)') THEN RAISE EXCEPTION 'Valid time window failed'; END IF;
 IF convay_private.meeting_window('2026-12-09','10:00','09:00','Asia/Dhaka') IS NOT NULL OR convay_private.meeting_window('2026-02-30','09:00','10:00','Asia/Dhaka') IS NOT NULL OR convay_private.meeting_window('2026-12-09','09:00','10:00','INVALID') IS NOT NULL THEN RAISE EXCEPTION 'Invalid window accepted'; END IF;
END $test$;
SET LOCAL ROLE authenticated;
DO $deny$
BEGIN
 BEGIN
  PERFORM public.convay_read_participant_availability(NULL,ARRAY[]::uuid[],'2026-12-09','09:00','10:00','Asia/Dhaka',NULL);
  RAISE EXCEPTION 'Missing authentication accepted';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
  PERFORM public.convay_read_staged_file_reference(NULL,'missing','missing');
  RAISE EXCEPTION 'Missing authentication accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
END $deny$;
RESET ROLE;
NOTIFY pgrst, 'reload schema';
COMMIT;
