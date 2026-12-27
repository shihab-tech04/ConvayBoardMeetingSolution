-- Keep missing meeting dates from bypassing the start window through SQL NULL.
CREATE OR REPLACE FUNCTION convay_private.enforce_meeting_start_authority()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_old_status text := '';
  v_new_status text := '';
  v_actor uuid;
  v_timezone text;
  v_scheduled_at timestamptz;
  v_now timestamptz;
  v_is_initial_start boolean := false;
  v_is_resume boolean := false;
  v_is_force boolean := false;
begin
  if new.entity_key <> 'bms.meetings' then return new; end if;

  if tg_op = 'INSERT' then
    if lower(btrim(coalesce(new.payload->>'approval_status', ''))) in
      ('in progress','live','ongoing')
       or lower(btrim(coalesce(new.payload->>'status', ''))) in
      ('in progress','live','ongoing')
       or lower(btrim(coalesce(new.payload->>'workflow_status', ''))) in
      ('in progress','live','ongoing') then
      raise exception 'A meeting must be published before it can start'
        using errcode='23514';
    end if;
    if new.payload ? 'started_by' or new.payload ? 'started_at' then
      raise exception 'Meeting start actor and time are set only by the start transition'
        using errcode='42501';
    end if;
    return new;
  end if;

  v_old_status := lower(btrim(coalesce(
    nullif(old.payload->>'approval_status',''),
    nullif(old.payload->>'status',''),
    nullif(old.payload->>'workflow_status',''),
    ''
  )));
  v_new_status := lower(btrim(coalesce(
    nullif(new.payload->>'approval_status',''),
    nullif(new.payload->>'status',''),
    nullif(new.payload->>'workflow_status',''),
    ''
  )));

  -- An active lifecycle alias must not be used to bypass the canonical
  -- approval_status write that the current start/resume action already uses.
  if (
    (new.payload->'status' is distinct from old.payload->'status'
      and lower(btrim(coalesce(new.payload->>'status',''))) in ('in progress','live','ongoing'))
    or
    (new.payload->'workflow_status' is distinct from old.payload->'workflow_status'
      and lower(btrim(coalesce(new.payload->>'workflow_status',''))) in ('in progress','live','ongoing'))
  ) and v_new_status <> 'in progress' then
    raise exception 'Meeting start must update the canonical approval_status'
      using errcode='23514';
  end if;

  -- The flag is only set inside the dedicated admin RPC; the trigger
  -- independently verifies the JWT-bound active Super Admin identity.
  v_is_force := coalesce(current_setting('convay.admin_force_start',true),'false') = 'true'
    and v_old_status in ('draft','pending approval','approved','scheduled','rescheduled','published','ready to start')
    and v_new_status = 'in progress'
    and exists (
      select 1 from public.user_profiles p where p.user_id = auth.uid()
        and p.account_status='active' and p.account_role='super_admin'
    );
  v_is_initial_start := (v_old_status in ('published','ready to start') or v_is_force)
    and v_new_status = 'in progress';
  v_is_resume := v_old_status in ('paused','on break','adjourned')
    and v_new_status = 'in progress';

  if v_is_initial_start or v_is_resume then
    v_actor := auth.uid();
    if v_actor is null or not convay_private.has_permission('mtg_start') then
      raise exception 'An authenticated meeting leader with mtg_start permission is required'
        using errcode='42501';
    end if;
    if not v_is_force and not convay_private.is_meeting_leader(v_actor, new.payload, old.created_by) then
      raise exception 'Only the assigned chairperson, organizer, or meeting creator can start or resume this meeting'
        using errcode='42501';
    end if;

    if v_is_initial_start then
      if old.payload->>'started_by' is not null or old.payload->>'started_at' is not null then
        raise exception 'A previously started meeting must be resumed from its saved lifecycle state'
          using errcode='23514';
      end if;
      v_timezone := coalesce(
        nullif(split_part(btrim(coalesce(new.payload->>'time_zone','')), ' ', 1), ''),
        'Asia/Dhaka'
      );
      begin
        v_scheduled_at := (
          (new.payload->>'meeting_date')::date
          + coalesce(nullif(btrim(new.payload->>'start_time'),''), '00:00')::time
        ) at time zone v_timezone;
      exception
        when invalid_datetime_format or datetime_field_overflow or invalid_parameter_value then
          raise exception 'A valid saved meeting date, time, and time zone are required before the meeting can start'
            using errcode='23514';
      end;
      -- A missing JSON date produces SQL NULL without raising a cast error.
      -- Reject it explicitly before evaluating the permitted start window.
      if v_scheduled_at is null then
        raise exception 'A valid saved meeting date, time, and time zone are required before the meeting can start'
          using errcode='23514';
      end if;
      v_now := clock_timestamp();
      if not v_is_force and (v_now < v_scheduled_at - interval '15 minutes'
         or v_now > v_scheduled_at + interval '120 minutes') then
        raise exception 'Meeting can start only from 15 minutes before through 2 hours after its scheduled time'
          using errcode='23514';
      end if;
      new.payload := jsonb_set(
        jsonb_set(new.payload, '{started_by}', to_jsonb(v_actor::text), true),
        '{started_at}', to_jsonb(v_now), true
      );
      if v_is_force then
        new.payload := jsonb_set(jsonb_set(new.payload,
          '{admin_force_started_by}',to_jsonb(v_actor::text),true),
          '{admin_force_started_at}',to_jsonb(v_now),true);
      end if;
    elsif new.payload->'started_by' is distinct from old.payload->'started_by'
       or new.payload->'started_at' is distinct from old.payload->'started_at' then
      raise exception 'Resuming a meeting cannot replace its original start actor or time'
        using errcode='42501';
    end if;
  elsif new.payload->'started_by' is distinct from old.payload->'started_by'
     or new.payload->'started_at' is distinct from old.payload->'started_at' then
    raise exception 'Meeting start actor and time cannot be changed outside its start transition'
      using errcode='42501';
  end if;

  if (new.payload->'admin_force_started_by' is distinct from old.payload->'admin_force_started_by'
     or new.payload->'admin_force_started_at' is distinct from old.payload->'admin_force_started_at')
     and not v_is_force then
    raise exception 'Only the verified Super Admin force-start transaction can stamp override evidence' using errcode='42501';
  end if;
  return new;
end
$function$
;
