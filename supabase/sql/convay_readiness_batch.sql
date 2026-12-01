
-- Batch C: reminders reuse the approved adapter/lease/outbox boundary.
-- Readiness is a read-only evidence summary; never asserts actual room health,
-- live quorum, PDF delivery, host unlock or a started meeting.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('convay-readiness-batch'));

-- Exact manager-visible audience and due time, reused at queue inside the
-- same meeting lock. No raw document contents, names, or acknowledgement
-- records belonging to another tenant are returned.
CREATE OR REPLACE FUNCTION convay_private.reminder_recipient_preview(
 m public.convay_entity_records, p_roster jsonb, p_scope text, p_hours numeric
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $preview$
DECLARE w tstzrange; due timestamptz; ids jsonb; missing_ids jsonb:='[]'::jsonb;
 pack_row public.convay_entity_records%ROWTYPE; f convay_private.meeting_pack_freezes%ROWTYPE;
 pack_count int:=0; freeze_ids uuid[]:='{}';
BEGIN
 PERFORM convay_private.premeeting_manager(m);
 IF p_scope IS NULL OR p_scope NOT IN ('All Meeting Participants','Pending RSVPs','Unacknowledged Documents')
  OR p_hours IS NULL OR p_hours NOT BETWEEN 1 AND 720 OR trunc(p_hours*3600)<>p_hours*3600
 THEN RAISE EXCEPTION 'Invalid reminder scope or lead time' USING ERRCODE='22023'; END IF;
 w:=convay_private.meeting_window(m.payload->>'meeting_date',m.payload->>'start_time',m.payload->>'end_time',m.payload->>'time_zone');
 IF w IS NULL OR lower(w)<=clock_timestamp() OR coalesce(m.payload->>'approval_status','') NOT IN ('Scheduled','Published')
 THEN RAISE EXCEPTION 'Upcoming scheduled meeting required' USING ERRCODE='23514'; END IF;
 due:=lower(w)-make_interval(secs=>(p_hours*3600)::double precision);
 IF due<=clock_timestamp() OR due>=lower(w)
 THEN RAISE EXCEPTION 'Reminder lead time has elapsed; choose a shorter lead time' USING ERRCODE='23514'; END IF;
 IF p_scope='Unacknowledged Documents' THEN
  IF m.tenant_id IS NULL THEN RAISE EXCEPTION 'Verified document acknowledgement recipients are unavailable' USING ERRCODE='23514'; END IF;
  PERFORM convay_private.premeeting_actor(m.tenant_id,'pack_view');
  -- Match the existing freeze/manifest eligibility and finalization contract.
  IF (convay_private.active_roster_finalization(m)).action IS DISTINCT FROM 'finalize'
    OR NOT EXISTS(SELECT 1 FROM convay_private.meeting_roster_confirmations c
      WHERE c.id=(convay_private.active_roster_finalization(m)).confirmation_id
       AND c.tenant_id=m.tenant_id AND c.meeting_record_id=m.record_id AND c.meeting_revision=m.revision
       AND c.roster_hash=encode(sha256(convert_to(p_roster::text,'UTF8')),'hex')
       AND c.policy_hash=encode(sha256(convert_to(convay_private.premeeting_quorum_forecast(m,p_roster)::text,'UTF8')),'hex'))
  THEN RAISE EXCEPTION 'Current finalized participant confirmation required' USING ERRCODE='23514'; END IF;
  FOR pack_row IN SELECT * FROM public.convay_entity_records x WHERE x.entity_key='bms.boardpacks'
   AND x.tenant_id=m.tenant_id AND x.payload->>'meeting_id'=m.payload->>'meeting_id'
   AND x.payload->>'approval_status'='Published' ORDER BY x.record_id FOR SHARE NOWAIT LOOP
   IF pack_row.payload ? 'related_meeting' AND pack_row.payload->>'related_meeting' IS DISTINCT FROM m.payload->>'meeting_id'
   THEN RAISE EXCEPTION 'Pack meeting identity changed' USING ERRCODE='23514'; END IF;
   SELECT * INTO f FROM convay_private.meeting_pack_freezes x WHERE x.pack_record_id=pack_row.record_id
    AND x.pack_revision=pack_row.revision AND x.tenant_id=m.tenant_id AND x.meeting_record_id=m.record_id
    AND x.meeting_revision=m.revision;
   IF NOT FOUND OR f.pins IS DISTINCT FROM convay_private.pack_pins(pack_row)
   THEN RAISE EXCEPTION 'Verified document acknowledgement recipients are unavailable' USING ERRCODE='23514'; END IF;
   pack_count:=pack_count+1;
   freeze_ids:=array_append(freeze_ids,f.id);
   IF f.ack_required THEN
    SELECT missing_ids||coalesce(jsonb_agg(v.value->'user_id'),'[]'::jsonb) INTO missing_ids
    FROM jsonb_array_elements(p_roster) v WHERE v.value->>'response'='Accepted'
      AND NOT EXISTS(SELECT 1 FROM convay_private.meeting_pack_acknowledgements a
                     WHERE a.freeze_id=f.id AND a.actor_id::text=v.value->>'user_id');
   END IF;
  END LOOP;
  IF pack_count=0 THEN RAISE EXCEPTION 'Verified document acknowledgement recipients are unavailable' USING ERRCODE='23514'; END IF;
  SELECT coalesce(jsonb_agg(DISTINCT value ORDER BY value),'[]'::jsonb) INTO ids FROM jsonb_array_elements(missing_ids);
 ELSE
  SELECT coalesce(jsonb_agg(v.value->'user_id' ORDER BY v.value->'user_id'),'[]'::jsonb) INTO ids
  FROM jsonb_array_elements(p_roster) v
  WHERE p_scope='All Meeting Participants' OR v.value->>'response'='Pending';
 END IF;
 RETURN jsonb_build_object('tenant_id',m.tenant_id,'record_id',m.record_id,'meeting_revision',m.revision,
  'target_scope',p_scope,'hours_before',p_hours,'user_ids',ids,'freeze_ids',to_jsonb(freeze_ids),
  'scheduled_for',to_char(due AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'));
END $preview$;
REVOKE ALL ON FUNCTION convay_private.reminder_recipient_preview(public.convay_entity_records,jsonb,text,numeric) FROM PUBLIC,anon,authenticated,service_role;

-- Private lease-time scope guard. This is not an actor's document access
-- endpoint: it returns only eligibility to the existing trusted worker.
-- No service-role or client grant is added to this helper.
CREATE OR REPLACE FUNCTION convay_private.reminder_scope_still_eligible(
 m public.convay_entity_records,o convay_private.meeting_invitation_outbox,item jsonb,p_roster jsonb
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $scope$
DECLARE p public.convay_entity_records%ROWTYPE; f convay_private.meeting_pack_freezes%ROWTYPE;
 pin jsonb; current_ids uuid[]:='{}'; missing boolean:=false;
BEGIN
 IF o.reminder_target_scope='All Meeting Participants' THEN RETURN true; END IF;
 IF o.reminder_target_scope='Pending RSVPs' THEN RETURN item->>'response'='Pending'; END IF;
 IF o.reminder_target_scope IS DISTINCT FROM 'Unacknowledged Documents' OR m.tenant_id IS NULL
    OR item->>'response' IS DISTINCT FROM 'Accepted' OR cardinality(o.reminder_freeze_ids)=0 THEN RETURN false; END IF;
 IF (convay_private.active_roster_finalization(m)).action IS DISTINCT FROM 'finalize'
    OR NOT EXISTS(SELECT 1 FROM convay_private.meeting_roster_confirmations c
      WHERE c.id=(convay_private.active_roster_finalization(m)).confirmation_id
       AND c.tenant_id=m.tenant_id AND c.meeting_record_id=m.record_id AND c.meeting_revision=m.revision
       AND c.roster_hash=encode(sha256(convert_to(p_roster::text,'UTF8')),'hex')
       AND c.policy_hash=encode(sha256(convert_to(convay_private.premeeting_quorum_forecast(m,p_roster)::text,'UTF8')),'hex'))
 THEN RETURN false; END IF;
 FOR p IN SELECT * FROM public.convay_entity_records x WHERE x.entity_key='bms.boardpacks'
   AND x.tenant_id=m.tenant_id AND x.payload->>'meeting_id'=m.payload->>'meeting_id'
   AND x.payload->>'approval_status'='Published' ORDER BY x.record_id FOR SHARE NOWAIT LOOP
   IF p.payload ? 'related_meeting' AND p.payload->>'related_meeting' IS DISTINCT FROM m.payload->>'meeting_id' THEN RETURN false; END IF;
   SELECT * INTO f FROM convay_private.meeting_pack_freezes x WHERE x.pack_record_id=p.record_id
    AND x.pack_revision=p.revision AND x.tenant_id=m.tenant_id AND x.meeting_record_id=m.record_id
    AND x.meeting_revision=m.revision FOR SHARE NOWAIT;
   IF NOT FOUND OR NOT(f.id=ANY(o.reminder_freeze_ids)) THEN RETURN false; END IF;
   current_ids:=array_append(current_ids,f.id);
   -- Confirm immutable version and object identity; never expose file data.
   IF (SELECT count(*) FROM public.convay_entity_records x WHERE x.entity_key='bms.doc.pack_links'
     AND x.tenant_id=m.tenant_id AND x.payload->>'board_pack_id' IN (p.record_id,p.payload->>'pack_id')
     AND x.payload->>'link_status'='active')<>jsonb_array_length(f.pins) THEN RETURN false; END IF;
   FOR pin IN SELECT value FROM jsonb_array_elements(f.pins) LOOP
     PERFORM 1 FROM public.convay_entity_records l
      JOIN public.convay_entity_records d ON d.entity_key='bms.documents' AND d.tenant_id=l.tenant_id AND d.record_id=pin->>'document_id'
      JOIN public.convay_entity_records v ON v.entity_key='bms.docversions' AND v.tenant_id=l.tenant_id AND v.record_id=pin->>'version_id'
      JOIN public.convay_document_content c ON c.id=pin->>'content_id' AND c.document_id=d.record_id AND c.version_id=v.record_id
      JOIN storage.objects obj ON obj.bucket_id='convay-documents' AND obj.name=c.storage_path
      JOIN storage.buckets b ON b.id=obj.bucket_id AND NOT b.public
      WHERE l.entity_key='bms.doc.pack_links' AND l.tenant_id=m.tenant_id AND l.record_id=pin->>'link_id'
        AND l.revision=(pin->>'link_revision')::bigint AND l.payload->>'board_pack_id' IN (p.record_id,p.payload->>'pack_id')
        AND l.payload->>'link_status'='active' AND l.payload->>'document_id'=d.record_id AND l.payload->>'linked_version_id'=v.record_id
        AND d.payload->>'doc_id'=d.record_id AND d.payload->>'approval_status' IN ('Approved','Published')
        AND v.payload->>'document_id'=d.record_id AND v.payload->>'version_id'=v.record_id
        AND c.content_type='original_file' AND c.storage_path=pin->>'storage_path'
        AND c.file_name=pin->>'fileName' AND c.size=(pin->>'sizeBytes')::bigint
        AND obj.version=pin->>'storage_version' AND obj.metadata->>'size'=c.size::text AND obj.metadata->>'mimetype'=c.mime_type
      FOR SHARE OF l,d,v,c,obj,b NOWAIT;
     IF NOT FOUND THEN RETURN false; END IF;
   END LOOP;
   IF f.ack_required AND NOT EXISTS(SELECT 1 FROM convay_private.meeting_pack_acknowledgements a
     WHERE a.freeze_id=f.id AND a.actor_id=o.user_id) THEN missing:=true; END IF;
 END LOOP;
 RETURN current_ids=o.reminder_freeze_ids AND missing;
END $scope$;
REVOKE ALL ON FUNCTION convay_private.reminder_scope_still_eligible(public.convay_entity_records,convay_private.meeting_invitation_outbox,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.manage_meeting_reminders(p_action text,p_tenant_id uuid,p_record_id text,p_request_id uuid,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $reminder$
DECLARE m public.convay_entity_records%ROWTYPE; roster jsonb; item jsonb; uid text;
 due_at timestamptz; w tstzrange; a uuid:=auth.uid(); prior convay_private.meeting_premeeting_requests%ROWTYPE;
 o convay_private.meeting_invitation_outbox%ROWTYPE; users jsonb; intent jsonb; result jsonb:='[]'; preview jsonb;
BEGIN
 IF p_action NOT IN ('queue','read','retry') OR p_payload IS NULL OR pg_catalog.jsonb_typeof(p_payload) IS DISTINCT FROM 'object'
 OR octet_length(p_payload::text)>65536 THEN RAISE EXCEPTION 'Invalid reminder operation' USING ERRCODE='22023'; END IF;
 m:=convay_private.premeeting_root(p_tenant_id,p_record_id,'mtg_view');
 PERFORM convay_private.premeeting_manager(m);
 roster:=convay_private.premeeting_roster(m);
 IF p_action='read' THEN
   IF p_payload<>'{}'::jsonb THEN
    IF p_request_id IS NOT NULL OR p_payload-ARRAY['target_scope','hours_before']<>'{}'::jsonb
      OR jsonb_typeof(p_payload->'hours_before') IS DISTINCT FROM 'number'
    THEN RAISE EXCEPTION 'Invalid reminder preview request' USING ERRCODE='22023'; END IF;
    RETURN convay_private.reminder_recipient_preview(m,roster,p_payload->>'target_scope',(p_payload->>'hours_before')::numeric);
   END IF;
   RETURN pg_catalog.jsonb_build_object('meeting_revision',m.revision,'provider_configured',
     EXISTS(SELECT 1 FROM convay_private.meeting_invitation_adapters WHERE enabled),
     'items',coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id',x.id,'user_id',x.user_id,
        'state',x.state,'revision',x.revision,'attempt',x.attempt,'scheduled_for',x.not_before,'meeting_revision',x.meeting_revision,
        'failure_code',x.failure_code,'provider_message_id',x.provider_message_id) ORDER BY x.not_before,x.id)
        FROM convay_private.meeting_invitation_outbox x WHERE x.tenant_id IS NOT DISTINCT FROM p_tenant_id
        AND x.meeting_record_id=m.record_id AND x.message_kind='reminder'),'[]'::jsonb));
 END IF;
 IF p_request_id IS NULL OR coalesce(p_payload->>'meeting_revision','') !~ '^[1-9][0-9]{0,17}$'
 THEN RAISE EXCEPTION 'Reminder request and meeting revision required' USING ERRCODE='22023'; END IF;
 intent:=p_payload;
 IF p_action='queue' THEN
   IF pg_catalog.jsonb_typeof(p_payload->'user_ids') IS DISTINCT FROM 'array'
     OR coalesce(p_payload->>'scheduled_for','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(Z|[+-][0-9]{2}:[0-9]{2})$'
     THEN RAISE EXCEPTION 'Exact UTC or offset reminder and recipient IDs required' USING ERRCODE='22023'; END IF;
   due_at:=(p_payload->>'scheduled_for')::timestamptz;
   IF pg_catalog.jsonb_array_length(p_payload->'user_ids') NOT BETWEEN 1 AND 200 OR
    (SELECT count(DISTINCT value) FROM pg_catalog.jsonb_array_elements(p_payload->'user_ids'))<>pg_catalog.jsonb_array_length(p_payload->'user_ids')
    THEN RAISE EXCEPTION 'Unique recipients required' USING ERRCODE='22023'; END IF;
   SELECT pg_catalog.jsonb_agg(value ORDER BY value) INTO users FROM pg_catalog.jsonb_array_elements(p_payload->'user_ids');
   intent:=p_payload||pg_catalog.jsonb_build_object('user_ids',users,'scheduled_for',due_at);
 END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(a::text||':'||p_request_id::text,0));
 SELECT * INTO prior FROM convay_private.meeting_premeeting_requests WHERE actor_id=a AND request_id=p_request_id;
 IF FOUND THEN
  IF prior.action<>'reminder_'||p_action OR prior.tenant_id IS DISTINCT FROM p_tenant_id OR prior.meeting_record_id<>p_record_id
   OR prior.intent IS DISTINCT FROM intent THEN RAISE EXCEPTION 'Reminder intent differs' USING ERRCODE='22023'; END IF;
  RETURN prior.result||'{"replayed":true}'::jsonb;
 END IF;
 IF m.revision<>(p_payload->>'meeting_revision')::bigint THEN RAISE EXCEPTION 'Stale meeting revision' USING ERRCODE='40001'; END IF;
 w:=convay_private.meeting_window(m.payload->>'meeting_date',m.payload->>'start_time',m.payload->>'end_time',m.payload->>'time_zone');
 IF w IS NULL OR lower(w)<=clock_timestamp() OR coalesce(m.payload->>'approval_status','') NOT IN ('Scheduled','Published')
 THEN RAISE EXCEPTION 'Upcoming scheduled meeting required' USING ERRCODE='23514'; END IF;
 IF p_action='queue' THEN
  IF due_at<=clock_timestamp() OR due_at>=lower(w) THEN RAISE EXCEPTION 'Reminder must be before meeting start and in future' USING ERRCODE='23514'; END IF;
  -- Keep the original explicit-user queue contract compatible. New scope-aware
  -- clients bind the exact current audience and lead time to their request.
  IF p_payload ? 'target_scope' OR p_payload ? 'hours_before' THEN
   IF p_payload-ARRAY['meeting_revision','user_ids','scheduled_for','target_scope','hours_before']<>'{}'::jsonb
      OR jsonb_typeof(p_payload->'hours_before') IS DISTINCT FROM 'number'
   THEN RAISE EXCEPTION 'Invalid scoped reminder request' USING ERRCODE='22023'; END IF;
   preview:=convay_private.reminder_recipient_preview(m,roster,p_payload->>'target_scope',(p_payload->>'hours_before')::numeric);
   IF preview->'user_ids' IS DISTINCT FROM users OR (preview->>'scheduled_for')::timestamptz IS DISTINCT FROM due_at
   THEN RAISE EXCEPTION 'Reminder audience or schedule changed; refresh and retry' USING ERRCODE='40001'; END IF;
  END IF;
  FOR uid IN SELECT value#>>'{}' FROM pg_catalog.jsonb_array_elements(users) LOOP
    SELECT value INTO item FROM pg_catalog.jsonb_array_elements(roster) WHERE value->>'user_id'=uid;
    IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM auth.users u WHERE u.id=uid::uuid AND u.email_confirmed_at IS NOT NULL AND nullif(u.email,'') IS NOT NULL)
     THEN RAISE EXCEPTION 'Recipient unavailable' USING ERRCODE='42501'; END IF;
    IF NOT EXISTS(SELECT 1 FROM convay_private.meeting_invitation_outbox x WHERE x.meeting_record_id=m.record_id
     AND x.tenant_id IS NOT DISTINCT FROM p_tenant_id AND x.meeting_revision=m.revision AND x.user_id=uid::uuid
     AND x.link_id=item->>'link_id' AND x.link_revision=(item->>'link_revision')::bigint
     AND x.message_kind='invitation' AND x.state IN ('sent','delivered'))
     THEN RAISE EXCEPTION 'Verified invitation required for reminder' USING ERRCODE='23514'; END IF;
    INSERT INTO convay_private.meeting_invitation_outbox(tenant_id,meeting_record_id,meeting_revision,user_id,link_id,link_revision,queued_by,message_kind,not_before,reminder_target_scope,reminder_freeze_ids)
     VALUES(p_tenant_id,m.record_id,m.revision,uid::uuid,item->>'link_id',(item->>'link_revision')::bigint,a,'reminder',due_at,p_payload->>'target_scope',ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(coalesce(preview->'freeze_ids','[]'::jsonb))))
     ON CONFLICT(meeting_record_id,meeting_revision,user_id,message_kind,not_before) DO NOTHING;
    SELECT * INTO STRICT o FROM convay_private.meeting_invitation_outbox x WHERE x.meeting_record_id=m.record_id AND x.meeting_revision=m.revision
     AND x.tenant_id IS NOT DISTINCT FROM p_tenant_id AND x.user_id=uid::uuid AND x.message_kind='reminder' AND x.not_before=due_at;
    IF o.link_id IS DISTINCT FROM item->>'link_id' OR o.link_revision<>(item->>'link_revision')::bigint
      OR o.reminder_target_scope IS DISTINCT FROM p_payload->>'target_scope'
      OR o.reminder_freeze_ids IS DISTINCT FROM ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(coalesce(preview->'freeze_ids','[]'::jsonb))) THEN
     RAISE EXCEPTION 'Reminder recipient changed' USING ERRCODE='40001'; END IF;
    result:=result||pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('id',o.id,'user_id',o.user_id,'state',o.state,
      'revision',o.revision,'scheduled_for',o.not_before));
  END LOOP;
  result:=pg_catalog.jsonb_build_object('items',result,'provider_configured',EXISTS(SELECT 1 FROM convay_private.meeting_invitation_adapters WHERE enabled));
 ELSE
  IF coalesce(p_payload->>'outbox_id','') !~ '^[0-9a-f-]{36}$' OR coalesce(p_payload->>'revision','') !~ '^[1-9][0-9]{0,17}$'
  THEN RAISE EXCEPTION 'Reminder identity and revision required' USING ERRCODE='22023'; END IF;
  SELECT * INTO o FROM convay_private.meeting_invitation_outbox x WHERE x.id=(p_payload->>'outbox_id')::uuid
   AND x.tenant_id IS NOT DISTINCT FROM p_tenant_id AND x.meeting_record_id=m.record_id AND x.meeting_revision=m.revision
   AND x.message_kind='reminder' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reminder unavailable' USING ERRCODE='42501'; END IF;
  IF o.revision<>(p_payload->>'revision')::bigint THEN RAISE EXCEPTION 'Stale reminder revision' USING ERRCODE='40001'; END IF;
  IF o.state<>'failed' OR o.attempt>=5 OR o.provider_message_id IS NOT NULL THEN
   RAISE EXCEPTION 'Only definitively failed reminders can retry' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_catalog.jsonb_array_elements(roster) v WHERE v.value->>'user_id'=o.user_id::text
   AND v.value->>'link_id'=o.link_id AND (v.value->>'link_revision')::bigint=o.link_revision)
   THEN RAISE EXCEPTION 'Reminder recipient changed' USING ERRCODE='40001'; END IF;
  UPDATE convay_private.meeting_invitation_outbox SET state='queued',revision=revision+1,lease_id=NULL,lease_until=NULL,
    failure_code=NULL,provider_key=NULL,updated_at=clock_timestamp() WHERE id=o.id RETURNING * INTO o;
  result:=pg_catalog.jsonb_build_object('id',o.id,'state',o.state,'revision',o.revision);
 END IF;
 INSERT INTO convay_private.meeting_premeeting_requests(actor_id,request_id,tenant_id,meeting_record_id,action,intent,result)
 VALUES(a,p_request_id,p_tenant_id,m.record_id,'reminder_'||p_action,intent,result);
 RETURN result||'{"replayed":false}'::jsonb;
END $reminder$;
CREATE OR REPLACE FUNCTION public.convay_manage_meeting_reminders(p_action text,p_tenant_id uuid,p_record_id text,p_request_id uuid,p_payload jsonb)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path='' AS $api$
 SELECT convay_private.manage_meeting_reminders(p_action,p_tenant_id,p_record_id,p_request_id,p_payload)
$api$;

CREATE OR REPLACE FUNCTION convay_private.read_meeting_readiness(p_tenant_id uuid,p_record_id text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $ready$
DECLARE m public.convay_entity_records%ROWTYPE; roster jsonb; conf jsonb;
 inv_count int; required_count int; ack_missing int; pack_count int; blockers text[]:='{}'; room text;
 pack_row public.convay_entity_records%ROWTYPE; f convay_private.meeting_pack_freezes%ROWTYPE;
BEGIN
 m:=convay_private.premeeting_root(p_tenant_id,p_record_id,'mtg_view');
 PERFORM convay_private.premeeting_manager(m);
 roster:=convay_private.premeeting_roster(m);
 conf:=convay_private.confirm_premeeting_roster(p_tenant_id,p_record_id,NULL,NULL,NULL,false);
 IF m.payload->>'approval_status' NOT IN ('Scheduled','Published') THEN blockers:=array_append(blockers,'meeting_not_scheduled'); END IF;
 IF conf->>'state'<>'confirmed' THEN blockers:=array_append(blockers,'roster_not_confirmed'); END IF;
 IF (convay_private.active_roster_finalization(m)).action IS DISTINCT FROM 'finalize' THEN blockers:=array_append(blockers,'roster_not_finalized'); END IF;
 IF conf->'quorum'->>'state'<>'expected' THEN blockers:=array_append(blockers,'quorum_forecast_not_met'); END IF;
 SELECT count(*) FILTER(WHERE value->'is_required'='true'::jsonb),count(*) FILTER(WHERE value->'is_required'='true'::jsonb AND EXISTS(
  SELECT 1 FROM convay_private.meeting_invitation_outbox o WHERE o.tenant_id IS NOT DISTINCT FROM p_tenant_id AND o.meeting_record_id=m.record_id
    AND o.meeting_revision=m.revision AND o.user_id::text=value->>'user_id' AND o.link_id=value->>'link_id'
    AND o.link_revision=(value->>'link_revision')::bigint AND o.message_kind='invitation' AND o.state IN ('sent','delivered')))
 INTO required_count,inv_count FROM pg_catalog.jsonb_array_elements(roster);
 IF inv_count<required_count THEN blockers:=array_append(blockers,'required_invitations_unverified'); END IF;
 pack_count:=0;ack_missing:=0;
 FOR pack_row IN SELECT * FROM public.convay_entity_records x WHERE x.entity_key='bms.boardpacks'
   AND x.tenant_id IS NOT DISTINCT FROM p_tenant_id AND x.payload->>'meeting_id'=m.payload->>'meeting_id'
   AND x.payload->>'approval_status'='Published' ORDER BY x.record_id FOR SHARE NOWAIT LOOP
   SELECT * INTO f FROM convay_private.meeting_pack_freezes x WHERE x.pack_record_id=pack_row.record_id AND x.pack_revision=pack_row.revision
    AND x.tenant_id=p_tenant_id AND x.meeting_record_id=m.record_id AND x.meeting_revision=m.revision;
   IF NOT FOUND THEN blockers:=array_append(blockers,'published_pack_not_frozen'); CONTINUE; END IF;
   BEGIN
     IF convay_private.pack_pins(pack_row) IS DISTINCT FROM f.pins THEN blockers:=array_append(blockers,'material_versions_changed'); CONTINUE; END IF;
   EXCEPTION WHEN insufficient_privilege OR check_violation THEN blockers:=array_append(blockers,'materials_unavailable'); CONTINUE;
   END;
   pack_count:=pack_count+1;
   IF f.ack_required THEN
     ack_missing:=ack_missing+(SELECT count(*) FROM pg_catalog.jsonb_array_elements(roster) v WHERE v.value->>'response'='Accepted'
      AND NOT EXISTS(SELECT 1 FROM convay_private.meeting_pack_acknowledgements a WHERE a.freeze_id=f.id AND a.actor_id::text=v.value->>'user_id'));
   END IF;
 END LOOP;
 IF pack_count=0 THEN blockers:=array_append(blockers,'material_applicability_unverified'); END IF;
 IF ack_missing>0 THEN blockers:=array_append(blockers,'material_acknowledgements_missing'); END IF;
 room:='unverified';
 -- No client metadata or absence of external data is accepted as room health.
 blockers:=array_append(blockers,'room_or_physical_readiness_unverified');
 RETURN pg_catalog.jsonb_build_object('meeting_revision',m.revision,'confirmation',conf,'required_invitation_count',required_count,
  'verified_invitation_count',inv_count,'frozen_pack_count',pack_count,'missing_acknowledgements',ack_missing,
  'room_health',room,'live_quorum_verified',false,'host_unlock_verified',false,'state','unverified','blockers',to_jsonb(blockers));
END $ready$;
CREATE OR REPLACE FUNCTION public.convay_read_meeting_readiness(p_tenant_id uuid,p_record_id text)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path='' AS $api$
 SELECT convay_private.read_meeting_readiness(p_tenant_id,p_record_id)
$api$;
REVOKE ALL ON FUNCTION convay_private.manage_meeting_reminders(text,uuid,text,uuid,jsonb),public.convay_manage_meeting_reminders(text,uuid,text,uuid,jsonb),
 convay_private.read_meeting_readiness(uuid,text),public.convay_read_meeting_readiness(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION convay_private.manage_meeting_reminders(text,uuid,text,uuid,jsonb),public.convay_manage_meeting_reminders(text,uuid,text,uuid,jsonb),
 convay_private.read_meeting_readiness(uuid,text),public.convay_read_meeting_readiness(uuid,text) TO authenticated;
COMMIT;
