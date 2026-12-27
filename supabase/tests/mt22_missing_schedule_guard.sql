-- Rollback-only regression for incomplete legacy meeting schedules.
BEGIN;
DO $test$
DECLARE
  v_actor uuid;
  v_id text := 'MT22-NO-DATE-' || gen_random_uuid()::text;
  v_rejected boolean := false;
  v_state jsonb;
BEGIN
  SELECT user_id INTO v_actor FROM public.user_profiles
    WHERE account_role='super_admin' AND account_status='active' LIMIT 1;
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Active Super Admin required'; END IF;
  PERFORM set_config('request.jwt.claim.sub',v_actor::text,true);
  INSERT INTO public.convay_entity_records(entity_key,record_id,payload,created_by,updated_by)
  VALUES ('bms.meetings',v_id,jsonb_build_object('id',v_id,'meeting_id',v_id,
    'approval_status','Approved','start_time','09:00','time_zone','UTC',
    'chairperson_user_id',v_actor::text,'organizer_user_id',v_actor::text),v_actor,v_actor);
  PERFORM public.convay_schedule_meeting(v_id);
  PERFORM public.convay_publish_meeting(v_id);
  BEGIN
    PERFORM public.convay_apply_entity_batch(jsonb_build_array(jsonb_build_object(
      'entity_key','bms.meetings','action','update','record_id',v_id,
      'payload',jsonb_build_object('approval_status','In Progress'))));
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM <> 'A valid saved meeting date, time, and time zone are required before the meeting can start' THEN
      RAISE;
    END IF;
    v_rejected := true;
  END;
  IF NOT v_rejected THEN RAISE EXCEPTION 'A meeting without a saved date started'; END IF;
  SELECT payload INTO v_state FROM public.convay_entity_records
    WHERE entity_key='bms.meetings' AND record_id=v_id;
  IF v_state->>'approval_status' <> 'Published' OR v_state ? 'started_at' THEN
    RAISE EXCEPTION 'Rejected start changed the meeting';
  END IF;
END $test$;
ROLLBACK;
