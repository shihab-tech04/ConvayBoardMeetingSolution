-- Preserve approved and rejected meeting history across lifecycle updates.
CREATE OR REPLACE FUNCTION convay_private.guard_meeting_workflow() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $workflow$
DECLARE r convay_private.meeting_workflow_requests%ROWTYPE;
 d convay_private.meeting_workflow_definitions%ROWTYPE; cfg jsonb; step_cfg jsonb;
 a uuid:=auth.uid(); t uuid; rec text; prior text; dest text; reason text; action text; n integer;
BEGIN
 IF TG_OP='UPDATE' AND OLD.entity_key='bms.meetings'
  AND (NEW.entity_key IS DISTINCT FROM OLD.entity_key OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
   OR NEW.record_id IS DISTINCT FROM OLD.record_id) AND EXISTS(
    SELECT 1 FROM convay_private.meeting_workflow_requests
    WHERE tenant_id=OLD.tenant_id AND meeting_record_id=OLD.record_id) THEN
  RAISE EXCEPTION 'Governed meeting identity cannot change' USING errcode='23514';
 END IF;
 IF TG_OP='DELETE' THEN t:=OLD.tenant_id;rec:=OLD.record_id;
 ELSE t:=NEW.tenant_id;rec:=NEW.record_id; END IF;
 IF t IS NULL OR (TG_OP='DELETE' AND OLD.entity_key<>'bms.meetings')
  OR (TG_OP<>'DELETE' AND NEW.entity_key<>'bms.meetings') THEN
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
 END IF;
 SELECT * INTO r FROM convay_private.meeting_workflow_requests
  WHERE tenant_id=t AND meeting_record_id=rec FOR UPDATE;
 IF TG_OP='DELETE' THEN
  IF FOUND THEN RAISE EXCEPTION 'Governed meeting history cannot be deleted' USING errcode='23514'; END IF;
  RETURN OLD;
 END IF;
 IF TG_OP='UPDATE' THEN prior:=OLD.payload->>'approval_status'; END IF;
 dest:=NEW.payload->>'approval_status';
 IF r.meeting_record_id IS NULL THEN
  -- Pin only a new submission. A request already pending before activation
  -- retains its original behavior and is never assigned a policy retroactively.
  IF TG_OP='UPDATE' AND prior NOT IN ('Draft','Revision Requested') THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('convay-meeting-workflow:'||t::text,0));
  SELECT * INTO d FROM convay_private.meeting_workflow_definitions
   WHERE tenant_id=t AND active_version IS NOT NULL AND NOT archived;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF dest='Draft' THEN RETURN NEW; END IF;
  IF dest IS DISTINCT FROM 'Pending Approval' THEN
   RAISE EXCEPTION 'An active workflow requires meeting submission for approval' USING errcode='23514'; END IF;
  IF a IS NULL THEN RAISE EXCEPTION 'Authenticated submitter required' USING errcode='42501'; END IF;
  PERFORM convay_private.premeeting_actor(t,CASE WHEN TG_OP='INSERT' THEN 'mtg_create' ELSE 'mtg_update' END);
  INSERT INTO convay_private.meeting_workflow_requests
   VALUES(t,rec,d.id,d.active_version,1,a,1,'Pending Approval');
  INSERT INTO convay_private.meeting_workflow_events
   (tenant_id,meeting_record_id,definition_id,definition_version,attempt,step,action,actor_id,snapshot)
   VALUES(t,rec,d.id,d.active_version,1,0,'submit',a,NEW.payload);
  RETURN NEW;
 END IF;
 SELECT v.config INTO STRICT cfg FROM convay_private.meeting_workflow_versions v
  WHERE v.definition_id=r.definition_id AND v.version=r.definition_version;
 IF prior IN ('Revision Requested','Draft') AND r.state='Revision Requested' THEN
  IF dest IN ('Draft','Revision Requested') THEN
   IF a IS DISTINCT FROM r.submitted_by THEN RAISE EXCEPTION 'Original submitter required to revise' USING errcode='42501'; END IF;
   PERFORM convay_private.premeeting_actor(t,'mtg_update');
   RETURN NEW;
  END IF;
  IF dest IS DISTINCT FROM 'Pending Approval' THEN
   RAISE EXCEPTION 'Revised meeting must be resubmitted' USING errcode='23514'; END IF;
  IF a IS DISTINCT FROM r.submitted_by THEN RAISE EXCEPTION 'Original submitter required to resubmit' USING errcode='42501'; END IF;
  PERFORM convay_private.premeeting_actor(t,'mtg_update');
  UPDATE convay_private.meeting_workflow_requests SET attempt=attempt+1,next_step=1,state='Pending Approval'
   WHERE tenant_id=t AND meeting_record_id=rec RETURNING * INTO r;
  INSERT INTO convay_private.meeting_workflow_events
   (tenant_id,meeting_record_id,definition_id,definition_version,attempt,step,action,actor_id,snapshot)
   VALUES(t,rec,r.definition_id,r.definition_version,r.attempt,0,'resubmit',a,NEW.payload);
  RETURN NEW;
 END IF;
 IF prior='Pending Approval' AND r.state='Pending Approval' THEN
  IF dest='Pending Approval' THEN
   IF NEW.payload IS DISTINCT FROM OLD.payload THEN
    RAISE EXCEPTION 'Pending meeting content cannot be edited' USING errcode='23514'; END IF;
   RETURN NEW;
  END IF;
  IF dest NOT IN ('Approved','Rejected','Revision Requested') OR dest IS NULL THEN
   RAISE EXCEPTION 'Required approval steps cannot be skipped' USING errcode='23514'; END IF;
  IF convay_private.meeting_workflow_content(NEW.payload) IS DISTINCT FROM
     convay_private.meeting_workflow_content(OLD.payload) THEN
   RAISE EXCEPTION 'Decision cannot change submitted content' USING errcode='23514'; END IF;
  IF (NEW.payload->'status' IS DISTINCT FROM OLD.payload->'status' AND NEW.payload->>'status' IS DISTINCT FROM dest)
   OR (NEW.payload->'workflow_status' IS DISTINCT FROM OLD.payload->'workflow_status'
       AND NEW.payload->>'workflow_status' IS DISTINCT FROM dest) THEN
   RAISE EXCEPTION 'Invalid meeting status alias' USING errcode='23514'; END IF;
  PERFORM convay_private.premeeting_actor(t,'mtg_approve');
  step_cfg:=cfg->'steps'->(r.next_step-1);
  IF a IS NULL OR NOT convay_private.meeting_workflow_reviewer(t,a)
   OR NOT (step_cfg->'approver_ids' ? a::text)
   OR (a=r.submitted_by AND NOT (cfg->>'allow_self_approval')::boolean) THEN
   RAISE EXCEPTION 'Current approval step does not permit this reviewer' USING errcode='42501'; END IF;
  IF dest='Revision Requested' AND NOT (cfg->>'allow_revision')::boolean THEN
   RAISE EXCEPTION 'Revision is not enabled for this workflow' USING errcode='23514'; END IF;
  reason:=nullif(btrim(CASE dest WHEN 'Rejected' THEN NEW.payload->>'rejection_reason'
    WHEN 'Revision Requested' THEN NEW.payload->>'revision_instructions' ELSE NEW.payload->>'approval_remark' END),'');
  IF (dest='Rejected' AND coalesce(length(reason),0)<5)
   OR (dest='Revision Requested' AND coalesce(length(reason),0)<10) OR length(coalesce(reason,''))>4000 THEN
   RAISE EXCEPTION 'Review reason required or too long' USING errcode='22023'; END IF;
  action:=CASE dest WHEN 'Approved' THEN 'approve' WHEN 'Rejected' THEN 'reject' ELSE 'request_revision' END;
  INSERT INTO convay_private.meeting_workflow_events
   (tenant_id,meeting_record_id,definition_id,definition_version,attempt,step,action,actor_id,reason)
   VALUES(t,rec,r.definition_id,r.definition_version,r.attempt,r.next_step,action,a,reason);
  n:=jsonb_array_length(cfg->'steps');
  IF dest='Approved' AND r.next_step<n THEN
   UPDATE convay_private.meeting_workflow_requests SET next_step=next_step+1
    WHERE tenant_id=t AND meeting_record_id=rec;
   NEW.payload:=OLD.payload;
  ELSE
   UPDATE convay_private.meeting_workflow_requests SET state=dest
    WHERE tenant_id=t AND meeting_record_id=rec;
  END IF;
  RETURN NEW;
 END IF;
 IF r.state='Approved' THEN
  -- The approved content remains pinned throughout the meeting lifecycle.
  -- Only lifecycle stamps and status aliases may change after approval.
  IF dest IS NULL OR dest NOT IN ('Approved','Scheduled','Published','Ready to Start','Rescheduled',
    'In Progress','Live','Ongoing','Paused','On Break','Adjourned','Awaiting Minutes',
    'Minutes Under Review','Minutes Approved','Minutes Published','Awaiting Closure','Completed',
    'Closed','Cancelled','Postponed','Archived','Released') THEN
   RAISE EXCEPTION 'Approved meeting cannot return to an unreviewed state' USING errcode='23514';
  END IF;
  IF (NEW.payload->'status' IS DISTINCT FROM OLD.payload->'status'
      AND NEW.payload->>'status' IS DISTINCT FROM dest)
   OR (NEW.payload->'workflow_status' IS DISTINCT FROM OLD.payload->'workflow_status'
      AND NEW.payload->>'workflow_status' IS DISTINCT FROM dest) THEN
   RAISE EXCEPTION 'Invalid meeting status alias' USING errcode='23514';
  END IF;
  IF (NEW.payload->'meeting_date' IS DISTINCT FROM OLD.payload->'meeting_date'
   OR NEW.payload->'start_time' IS DISTINCT FROM OLD.payload->'start_time'
   OR NEW.payload->'end_time' IS DISTINCT FROM OLD.payload->'end_time') THEN
   IF dest<>'Rescheduled' THEN
    RAISE EXCEPTION 'Approved meeting schedule requires rescheduling' USING errcode='23514'; END IF;
   PERFORM convay_private.premeeting_actor(t,'mtg_postpone');
   IF a IS NULL OR (a IS DISTINCT FROM OLD.created_by
     AND a::text IS DISTINCT FROM OLD.payload->>'chairperson_user_id'
     AND a::text IS DISTINCT FROM OLD.payload->>'organizer_user_id') THEN
    RAISE EXCEPTION 'Meeting leader required to reschedule' USING errcode='42501'; END IF;
  END IF;
  IF (NEW.payload - ARRAY['approval_status','status','workflow_status','updated_at','updated_by',
    'scheduled_at','scheduled_by','published_at','published_by','started_at','started_by',
    'ended_at','ended_by','session_status','adjournment_closing_note','reopened_at','reopened_by',
    'archived_at','archived_by','archive_retention_years','archive_legal_hold_note',
    'cancelled_at','cancelled_by','cancellation_reason','postponed_at','postponed_by',
    'postponement_reason','rescheduled_at','rescheduled_by','reschedule_reason','reschedule_history',
    'meeting_date','start_time','end_time'])
   IS DISTINCT FROM
   (OLD.payload - ARRAY['approval_status','status','workflow_status','updated_at','updated_by',
    'scheduled_at','scheduled_by','published_at','published_by','started_at','started_by',
    'ended_at','ended_by','session_status','adjournment_closing_note','reopened_at','reopened_by',
    'archived_at','archived_by','archive_retention_years','archive_legal_hold_note',
    'cancelled_at','cancelled_by','cancellation_reason','postponed_at','postponed_by',
    'postponement_reason','rescheduled_at','rescheduled_by','reschedule_reason','reschedule_history',
    'meeting_date','start_time','end_time']) THEN
   RAISE EXCEPTION 'Approved meeting content cannot be overwritten' USING errcode='23514'; END IF;
 END IF;
 IF r.state='Rejected' AND (NEW.payload IS DISTINCT FROM OLD.payload) THEN
  RAISE EXCEPTION 'Rejected meeting history cannot be overwritten' USING errcode='23514'; END IF;
 IF r.state IN ('Rejected','Revision Requested') AND prior IS DISTINCT FROM 'Revision Requested'
  AND prior IS DISTINCT FROM 'Draft' AND dest IS DISTINCT FROM prior THEN
  RAISE EXCEPTION 'Review state changed' USING errcode='23514'; END IF;
 RETURN NEW;
END $workflow$;
REVOKE ALL ON FUNCTION convay_private.guard_meeting_workflow() FROM PUBLIC,anon,authenticated,service_role;
