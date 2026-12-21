-- AR-17. Export only the authorized, current archive projection. Never return
-- raw registry payloads, private document paths, individual votes or draft agendas.
CREATE OR REPLACE FUNCTION convay_private.archive_export_project(p jsonb, fields text[])
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path='' AS $fn$
  SELECT coalesce(pg_catalog.jsonb_object_agg(e.key,e.value),'{}'::jsonb)
  FROM pg_catalog.jsonb_each(coalesce(p,'{}'::jsonb)) e
  WHERE e.key=ANY(fields) AND jsonb_typeof(e.value) IN ('string','number','boolean')
$fn$;
REVOKE ALL ON FUNCTION convay_private.archive_export_project(jsonb,text[]) FROM public,anon,authenticated;

CREATE OR REPLACE FUNCTION public.convay_archive_record_snapshot(p_record_id text,p_purpose text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
  m public.convay_entity_records; mid text; result jsonb; sections jsonb; events jsonb:='[]'::jsonb;
  omitted jsonb; n bigint; event_count bigint; unresolved bigint; actor uuid:=auth.uid();
BEGIN
  IF actor IS NULL OR convay_private.has_permission('arc_view') IS NOT TRUE
    OR convay_private.registry_authorized('bms.meetings','read') IS NOT TRUE
    OR p_purpose IS NULL OR p_purpose NOT IN ('export','print')
    OR (p_purpose='export' AND convay_private.has_permission('rep_export') IS NOT TRUE)
    OR (p_purpose='print' AND convay_private.has_permission('rep_print') IS NOT TRUE) THEN
    RAISE EXCEPTION 'Archive output access denied' USING errcode='42501';
  END IF;
  IF p_record_id IS NULL OR length(p_record_id) NOT BETWEEN 1 AND 180 THEN
    RAISE EXCEPTION 'Invalid meeting record ID' USING errcode='22023';
  END IF;
  SELECT * INTO m FROM public.convay_entity_records
    WHERE entity_key='bms.meetings' AND record_id=p_record_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Archive record unavailable' USING errcode='42501'; END IF;
  IF (m.tenant_id IS NULL AND convay_private.legacy_unscoped_authorized() IS NOT TRUE)
    OR (m.tenant_id IS NOT NULL AND convay_private.tenant_member_active(m.tenant_id) IS NOT TRUE)
    OR coalesce(m.payload->>'approval_status','') NOT IN ('Completed','Archived','Minutes Approved','Awaiting Minutes','Closed') THEN
    RAISE EXCEPTION 'Archive record unavailable' USING errcode='42501';
  END IF;
  mid:=coalesce(nullif(m.payload->>'meeting_id',''),m.record_id);

  -- A linked Studio agenda must use its approved, pinned frozen snapshot.
  -- Its mutable registry row is never used as an alternative.
  WITH definitions(key,label,fields) AS (VALUES
    ('bms.participants','Participants',ARRAY['participant_id','name','participant_name','designation','organization','role','rsvp_status','attendance_status']),
    ('bms.attendance','Attendance',ARRAY['attendance_id','participant_name','designation','role','check_in_time','check_out_time','attendance_mode','quorum_eligible','signed']),
    ('bms.quorum','Quorum history',ARRAY['event_id','event_type','quorum_required','quorum_present','quorum_met','recorded_at','recorded_by']),
    ('bms.motions','Motions',ARRAY['motion_id','agenda_item','motion_title','motion_text','proposed_by','seconded_by','status','votes_for','votes_against','abstentions','created_at']),
    ('bms.decisions','Decisions',ARRAY['decision_id','decision_title','decision_reference','source_meeting','agenda_item','decision_type','decision_owner','effective_date','implementation_deadline','financial_impact','implementation_status','approval_status','created_at']),
    ('bms.resolutions','Resolutions',ARRAY['resolution_id','resolution_title','resolution_reference','source_meeting','source_decision','source_motion','source_vote','agenda_item','resolution_type','resolution_text','proposed_by','seconded_by','vote_result','votes_for','votes_against','abstentions','effective_date','approval_status','created_at']),
    ('bms.actionitems','Actions',ARRAY['action_id','action_title','source_meeting','source_decision','assigned_to','action_owner','priority','due_date','completion_date','progress','implementation_status','completion_status','action_status','approval_status','created_at']),
    ('bms.minutes','Minutes',ARRAY['minutes_id','meeting_title','version','minutes_template','minute_taker','co_authors','quorum_statement','discussion_summary','notes','next_meeting_date','closing_time','approval_status','created_at']),
    ('bms.meetingAgendaLinks','Agenda links',ARRAY['agenda_id','display_order','approved_version_no','approved_content_sha256']),
    ('bms.documents','Documents',ARRAY['doc_id','doc_name','document_title','doc_number','doc_type','version','current_version_id','approval_status','confidentiality'])
  ), records AS (
    SELECT d.key,d.label,r.record_id,r.revision,convay_private.archive_export_project(r.payload,d.fields) AS fields
    FROM definitions d JOIN public.convay_entity_records r ON r.entity_key=d.key
    WHERE r.tenant_id IS NOT DISTINCT FROM m.tenant_id
      AND convay_private.registry_authorized(d.key,'read') IS TRUE
      AND CASE
        WHEN d.key IN ('bms.decisions','bms.resolutions','bms.actionitems')
          THEN convay_private.report_source_meeting(r.payload) IN (mid,m.record_id)
        WHEN d.key='bms.documents' THEN
          convay_private.document_scope_authorized(r.record_id,'view') IS TRUE AND
          (r.payload->>'related_meeting' IN (mid,m.record_id) OR EXISTS (
            SELECT 1 FROM public.convay_entity_records l
            WHERE l.entity_key='bms.meetingDocumentLinks' AND l.tenant_id IS NOT DISTINCT FROM m.tenant_id
              AND l.payload->>'meeting_id' IN (mid,m.record_id)
              AND l.payload->>'document_id' IN (r.record_id,r.payload->>'doc_id')
              AND convay_private.registry_authorized('bms.meetingDocumentLinks','read') IS TRUE
          ))
        ELSE r.payload->>'meeting_id' IN (mid,m.record_id)
      END
  ), grouped AS (
    SELECT key,label,pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id',record_id,'revision',revision,'fields',fields) ORDER BY record_id) AS rows
    FROM records GROUP BY key,label
  )
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('key',key,'label',label,'records',rows) ORDER BY label),'[]'::jsonb),
    (SELECT count(*) FROM records) INTO sections,n FROM grouped;

  -- Legacy agenda records are included only when linked and not Studio-managed.
  -- Frozen Studio items require the exact approved hash and the existing
  -- classification and recipient checks. Missing pins stay visibly unresolved.
  IF convay_private.registry_authorized('bms.agenda','read') IS TRUE THEN
    WITH links AS (
      SELECT l.payload FROM public.convay_entity_records l
      WHERE l.entity_key='bms.meetingAgendaLinks' AND l.tenant_id IS NOT DISTINCT FROM m.tenant_id
        AND l.payload->>'meeting_id' IN (mid,m.record_id)
    ), legacy AS (
      SELECT a.record_id,a.revision,convay_private.archive_export_project(a.payload,
        ARRAY['agenda_id','agenda_title','agenda_reference','agenda_category','purpose','description','proposed_decision','display_order','approval_status']) fields
      FROM public.convay_entity_records a JOIN links l ON l.payload->>'agenda_id' IN (a.record_id,a.payload->>'agenda_id')
      WHERE a.entity_key='bms.agenda' AND a.tenant_id IS NOT DISTINCT FROM m.tenant_id
        AND NOT (a.payload ? 'agenda_studio') AND NOT (l.payload ? 'approved_version_no')
        AND NOT (l.payload ? 'approved_content_sha256')
    ), pinned AS (
      SELECT s.root_id,s.version_no,s.content FROM links l
      JOIN convay_private.studio_snapshots s ON s.tenant_id=m.tenant_id
        AND s.root_id=l.payload->>'agenda_id'
        AND s.version_no=CASE WHEN l.payload->>'approved_version_no' ~ '^[1-9][0-9]{0,8}$'
          THEN (l.payload->>'approved_version_no')::integer END
        AND s.content_sha256=l.payload->>'approved_content_sha256'
      JOIN convay_private.studio_versions v USING(tenant_id,root_id,version_no)
      WHERE v.state='Approved' AND convay_private.studio_frozen_capacity(s.tenant_id,s.root_id,s.version_no,actor) IS NOT NULL
    ), rows AS (
      SELECT record_id AS id,revision,fields FROM legacy
      UNION ALL
      SELECT p.root_id,p.version_no::bigint,convay_private.archive_export_project(p.content->'root',
        ARRAY['agenda_id','agenda_title','agenda_reference','agenda_category','purpose','description','proposed_decision'])
        || pg_catalog.jsonb_build_object('approved_version_no',p.version_no) FROM pinned p
      UNION ALL
      SELECT i->>'id',p.version_no::bigint,convay_private.archive_export_project(i,
        ARRAY['agenda_id','agenda_title','agenda_category','purpose','description','proposed_decision','display_order','parent_agenda_id'])
        || pg_catalog.jsonb_build_object('root_id',p.root_id,'approved_version_no',p.version_no)
      FROM pinned p CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(p.content->'items') i
    ) SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id',id,'revision',revision,'fields',fields) ORDER BY id),'[]'::jsonb),
      count(*) INTO result,event_count FROM rows;
    IF event_count>0 THEN
      sections:=sections||pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('key','bms.agenda','label','Agendas','records',result));
      n:=n+event_count;
    END IF;
  END IF;
  SELECT count(*) INTO unresolved FROM public.convay_entity_records l
  WHERE l.entity_key='bms.meetingAgendaLinks' AND l.tenant_id IS NOT DISTINCT FROM m.tenant_id
    AND l.payload->>'meeting_id' IN (mid,m.record_id)
    AND NOT (
      (NOT (l.payload ? 'approved_version_no') AND NOT (l.payload ? 'approved_content_sha256')
        AND convay_private.registry_authorized('bms.agenda','read') IS TRUE AND EXISTS (
          SELECT 1 FROM public.convay_entity_records a WHERE a.entity_key='bms.agenda'
            AND a.tenant_id IS NOT DISTINCT FROM m.tenant_id
            AND l.payload->>'agenda_id' IN (a.record_id,a.payload->>'agenda_id') AND NOT (a.payload ? 'agenda_studio')
        )) OR EXISTS (
        SELECT 1 FROM convay_private.studio_snapshots s
        JOIN convay_private.studio_versions v USING(tenant_id,root_id,version_no)
        WHERE s.tenant_id=m.tenant_id AND s.root_id=l.payload->>'agenda_id'
          AND s.version_no=CASE WHEN l.payload->>'approved_version_no' ~ '^[1-9][0-9]{0,8}$'
            THEN (l.payload->>'approved_version_no')::integer END
          AND s.content_sha256=l.payload->>'approved_content_sha256' AND v.state='Approved'
          AND convay_private.studio_frozen_capacity(s.tenant_id,s.root_id,s.version_no,actor) IS NOT NULL
      )
    );
  IF n>2000 THEN RAISE EXCEPTION 'Archive record exceeds the output limit' USING errcode='54000'; END IF;

  SELECT coalesce(pg_catalog.jsonb_agg(label ORDER BY label),'[]'::jsonb) INTO omitted FROM (VALUES
    ('bms.participants','Participants'),('bms.attendance','Attendance'),('bms.quorum','Quorum history'),
    ('bms.motions','Motions'),('bms.decisions','Decisions'),('bms.resolutions','Resolutions'),
    ('bms.actionitems','Actions'),('bms.minutes','Minutes'),('bms.meetingAgendaLinks','Agenda links'),
    ('bms.agenda','Agendas'),('bms.documents','Documents')
  ) d(key,label) WHERE convay_private.registry_authorized(key,'read') IS NOT TRUE;
  IF convay_private.has_permission('admin_audit_log') IS TRUE THEN
    WITH included AS (
      SELECT 'bms.meetings' AS key,m.record_id AS id
      UNION ALL
      SELECT s->>'key',r->>'id' FROM pg_catalog.jsonb_array_elements(sections) s
      CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(s->'records') r
      WHERE s->>'key'<>'bms.agenda'
    ), ev AS (
      SELECT 'registry:'||c.change_id::text AS event_id,c.entity_key,c.record_id,c.revision::text,c.operation,c.happened_at
      FROM convay_private.entity_changes c JOIN included i ON i.key=c.entity_key AND i.id=c.record_id
      WHERE c.scope_recorded AND c.tenant_id IS NOT DISTINCT FROM m.tenant_id
      UNION ALL
      SELECT 'studio:'||e.event_id::text,'bms.agenda',e.root_id,e.version_no::text,e.action,e.occurred_at
      FROM convay_private.studio_events e
      JOIN convay_private.studio_snapshots s USING(tenant_id,root_id,version_no)
      JOIN convay_private.studio_versions v USING(tenant_id,root_id,version_no)
      JOIN public.convay_entity_records l ON l.entity_key='bms.meetingAgendaLinks'
        AND l.tenant_id=e.tenant_id AND l.payload->>'agenda_id'=e.root_id
        AND l.payload->>'approved_version_no'=e.version_no::text
        AND l.payload->>'approved_content_sha256'=s.content_sha256
      WHERE e.tenant_id=m.tenant_id AND l.payload->>'meeting_id' IN (mid,m.record_id)
        AND v.state='Approved' AND convay_private.studio_frozen_capacity(e.tenant_id,e.root_id,e.version_no,actor) IS NOT NULL
    ) SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'event_id',event_id,'entity',entity_key,'id',record_id,'revision',revision,'action',operation,'at',happened_at
    ) ORDER BY happened_at,event_id),'[]'::jsonb),count(*) INTO events,event_count FROM ev;
    IF event_count>5000 THEN RAISE EXCEPTION 'Archive audit history exceeds the output limit' USING errcode='54000'; END IF;
  END IF;
  result:=pg_catalog.jsonb_build_object('id',m.record_id,'tenant_id',m.tenant_id,'revision',m.revision,
    'updated_at',m.updated_at,'meeting',convay_private.archive_export_project(m.payload,
      ARRAY['meeting_id','meeting_title','committee','governance_body','meeting_type','meeting_date','start_time','end_time','time_zone','mode','meeting_mode','venue','chairperson','secretary','company_secretary','purpose','description','confidentiality','approval_status']),
    'sections',sections,'audit_events',events,'audit_available',convay_private.has_permission('admin_audit_log'),
    'restricted_sections',omitted,'unresolved_agenda_links',unresolved);
  RETURN result||pg_catalog.jsonb_build_object('fingerprint',md5(result::text));
END $fn$;
REVOKE ALL ON FUNCTION public.convay_archive_record_snapshot(text,text) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_archive_record_snapshot(text,text) TO authenticated;
