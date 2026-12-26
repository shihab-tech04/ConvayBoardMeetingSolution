-- Pending-only SQL10 live scope replacement; NOT an automatic migration.
-- Source body: frozen 0d99c8096cf92775ca5470c6a8ead602163d8ba2.
-- Existing additive lifecycle and phase answer history must remain intact.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
LOCK TABLE public.convay_entity_records,convay_private.live_attendance_commands,convay_private.live_quorum_snapshots,convay_private.live_attendance_release_gate,convay_private.meeting_submission_receipts,convay_private.meeting_phase_answers,convay_private.meeting_phase_answer_receipts,convay_private.lifecycle_commands,convay_private.minutes_distribution_jobs,convay_private.minutes_distribution_adapters,convay_private.minutes_distribution_events,convay_private.tenants IN SHARE ROW EXCLUSIVE MODE;
DO $preflight$
BEGIN
 IF EXISTS(SELECT 1 FROM public.convay_entity_records WHERE (entity_key='bms.liveSessions' AND lower(coalesce(payload->>'session_status','')) IN ('active','paused','in progress','started','running')) OR (entity_key='bms.meetings' AND lower(coalesce(payload->>'approval_status','')) IN ('in progress','live','ongoing'))) THEN RAISE EXCEPTION 'Active meeting sessions; lifecycle replacement must not proceed' USING ERRCODE='55000'; END IF;
 IF EXISTS(SELECT 1 FROM convay_private.tenants) OR EXISTS(SELECT 1 FROM public.convay_entity_records WHERE tenant_id IS NOT NULL) THEN RAISE EXCEPTION 'Existing company scope requires separate recovery reconciliation' USING ERRCODE='55000'; END IF;
 IF (SELECT md5(string_agg(tgname||':'||pg_get_triggerdef(oid)||':'||tgenabled::text,E'\n' ORDER BY tgname)) FROM pg_trigger WHERE tgrelid='public.convay_entity_records'::regclass AND NOT tgisinternal) IS DISTINCT FROM 'a58bb5899cad705395fbd213177c831e' OR (SELECT md5(string_agg(policyname||':'||permissive||':'||roles::text||':'||cmd||':'||coalesce(qual,'')||':'||coalesce(with_check,''),E'\n' ORDER BY policyname)) FROM pg_policies WHERE schemaname='public' AND tablename='convay_entity_records') IS DISTINCT FROM 'ba05d35db5e0a24c248f7eb22759c720' THEN RAISE EXCEPTION 'Existing trigger or RLS baseline changed' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.enforce_authoritative_live_meeting_writes()'::regprocedure)) IS DISTINCT FROM '3e2d3e6ac07657759d31ac0599142271' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.enforce_authoritative_live_meeting_writes()'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.enforce_authoritative_live_meeting_writes()'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Live scope function contract mismatch: convay_private.enforce_authoritative_live_meeting_writes()' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.invalidate_live_quorum_on_scope_change()'::regprocedure)) IS DISTINCT FROM 'c911ad4d5c633d67b324c50ca5e006fe' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.invalidate_live_quorum_on_scope_change()'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.invalidate_live_quorum_on_scope_change()'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Live scope function contract mismatch: convay_private.invalidate_live_quorum_on_scope_change()' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('public.convay_commit_live_attendance(uuid,text,text,text,bigint,text,boolean,text)'::regprocedure)) IS DISTINCT FROM 'd4203f17bf20ac10775acce6fe5a5e0e' OR (SELECT proacl::text FROM pg_proc WHERE oid='public.convay_commit_live_attendance(uuid,text,text,text,bigint,text,boolean,text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='public.convay_commit_live_attendance(uuid,text,text,text,bigint,text,boolean,text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Live scope function contract mismatch: public.convay_commit_live_attendance(uuid,text,text,text,bigint,text,boolean,text)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('public.convay_read_live_attendance(uuid,text,text)'::regprocedure)) IS DISTINCT FROM 'db3dc24f2617257e35cbe4656bde8227' OR (SELECT proacl::text FROM pg_proc WHERE oid='public.convay_read_live_attendance(uuid,text,text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='public.convay_read_live_attendance(uuid,text,text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Live scope function contract mismatch: public.convay_read_live_attendance(uuid,text,text)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.audit_minutes_distribution()'::regprocedure)) IS DISTINCT FROM 'd93d2b93f6cae0db752b3d5b3559857a' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.audit_minutes_distribution()'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.audit_minutes_distribution()'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Live scope function contract mismatch: convay_private.audit_minutes_distribution()' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb)'::regprocedure)) IS DISTINCT FROM '8efb14bd672f42b82722e4775e39f25e' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Live scope function contract mismatch: convay_private.commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.minutes_distribution_recipients(public.convay_entity_records,jsonb,text)'::regprocedure)) IS DISTINCT FROM '39d91bc4f771c2174a7b78e814f78cf8' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.minutes_distribution_recipients(public.convay_entity_records,jsonb,text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.minutes_distribution_recipients(public.convay_entity_records,jsonb,text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Live scope function contract mismatch: convay_private.minutes_distribution_recipients(public.convay_entity_records,jsonb,text)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.read_minutes_distribution(uuid,text,text)'::regprocedure)) IS DISTINCT FROM '5683c9b1ed37d93a6ea21592fc93254f' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.read_minutes_distribution(uuid,text,text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.read_minutes_distribution(uuid,text,text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Live scope function contract mismatch: convay_private.read_minutes_distribution(uuid,text,text)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.require_legacy_live_scope(text)'::regprocedure)) IS DISTINCT FROM 'a8152e7db8ed70d897ab993c4e517b5e' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.require_legacy_live_scope(text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.require_legacy_live_scope(text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Live scope function contract mismatch: convay_private.require_legacy_live_scope(text)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('public.convay_commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb)'::regprocedure)) IS DISTINCT FROM 'e43d1c45848706f545d66f74d49c21ac' OR (SELECT proacl::text FROM pg_proc WHERE oid='public.convay_commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='public.convay_commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Live scope function contract mismatch: public.convay_commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('public.convay_minutes_delivery_worker(text,text,jsonb)'::regprocedure)) IS DISTINCT FROM '5131dda8e19cfbc7f43ea59fb0dfc112' OR (SELECT proacl::text FROM pg_proc WHERE oid='public.convay_minutes_delivery_worker(text,text,jsonb)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='public.convay_minutes_delivery_worker(text,text,jsonb)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Live scope function contract mismatch: public.convay_minutes_delivery_worker(text,text,jsonb)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('public.convay_read_minutes_distribution(uuid,text,text)'::regprocedure)) IS DISTINCT FROM '289cd7fc06068a18dfd5c23b7302a148' OR (SELECT proacl::text FROM pg_proc WHERE oid='public.convay_read_minutes_distribution(uuid,text,text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='public.convay_read_minutes_distribution(uuid,text,text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Live scope function contract mismatch: public.convay_read_minutes_distribution(uuid,text,text)' USING ERRCODE='55000'; END IF;
 PERFORM set_config('convay.live_scope_digest_0',(SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM public.convay_entity_records row_data),true);
 PERFORM set_config('convay.live_scope_digest_1',(SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.live_attendance_commands row_data),true);
 PERFORM set_config('convay.live_scope_digest_2',(SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.live_quorum_snapshots row_data),true);
 PERFORM set_config('convay.live_scope_digest_3',(SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.live_attendance_release_gate row_data),true);
 PERFORM set_config('convay.live_scope_digest_4',(SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.meeting_submission_receipts row_data),true);
 PERFORM set_config('convay.live_scope_digest_5',(SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.meeting_phase_answers row_data),true);
 PERFORM set_config('convay.live_scope_digest_6',(SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.meeting_phase_answer_receipts row_data),true);
 PERFORM set_config('convay.live_scope_digest_7',(SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.lifecycle_commands row_data),true);
 PERFORM set_config('convay.live_scope_digest_8',(SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.minutes_distribution_jobs row_data),true);
 PERFORM set_config('convay.live_scope_digest_9',(SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.minutes_distribution_adapters row_data),true);
 PERFORM set_config('convay.live_scope_digest_10',(SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.minutes_distribution_events row_data),true);
 PERFORM set_config('convay.live_scope_digest_11',(SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.tenants row_data),true);
END $preflight$;
create or replace function public.convay_commit_live_attendance(
  p_actor_id uuid, p_meeting_id text, p_participant_id text,
  p_next_status text, p_expected_revision bigint, p_request_id text,
  p_provider_confirmed boolean, p_attendance_mode text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_meeting record;
  v_previous record;
  v_existing record;
  v_session_count integer;
  v_link_count integer;
  v_link jsonb;
  v_rule jsonb;
  v_state record;
  v_actor_name text;
  v_account_role text;
  v_participant_name text;
  v_actual_mid text;
  v_mode text;
  v_actor_can_join boolean;
  v_actor_can_attend boolean;
  v_actor_is_leader boolean;
  v_role text;
  v_required_roles text[] := array[]::text[];
  v_required_roles_met boolean := true;
  v_key text;
  v_att_id text;
  v_att_revision bigint;
  v_payload jsonb;
  v_quorum_revision bigint;
  v_total integer;
  v_present integer;
  v_min integer;
  v_percent numeric;
  v_required integer;
  v_met boolean;
  v_record_at timestamptz := clock_timestamp();
  v_receipt jsonb;
begin
  -- CALLER TRUST: this RPC has EXECUTE only for service_role. Edge verifies the
  -- Supabase Auth JWT, project account state and actual LiveKit participant.
  -- Never grant this RPC to authenticated/anon.
  if (select enabled from convay_private.live_attendance_release_gate
      where singleton=true) is distinct from true then
    raise exception 'Authoritative live attendance has not been activated'
      using errcode='42501';
  end if;
  if p_actor_id is null or p_meeting_id !~ '^[A-Za-z0-9_-]{1,180}$'
    or p_participant_id !~ '^[A-Za-z0-9_-]{1,180}$'
    or p_request_id !~ '^[A-Za-z0-9_-]{16,120}$'
    or p_expected_revision is null or p_expected_revision < 0
    or p_next_status not in ('Not Joined','Present','Temporarily Away','Left','Excused','Recused')
    or p_attendance_mode not in ('Online','In-Person') then
    raise exception 'Invalid attendance command' using errcode='22023';
  end if;

  select p.display_name, p.account_role into v_actor_name, v_account_role
    from public.user_profiles p
    where p.user_id=p_actor_id and p.account_status='active';
  if v_actor_name is null then
    raise exception 'Active verified Convay account required' using errcode='42501';
  end if;
  -- Bind the service-side verified actor to audit and existing RLS helpers.
  perform pg_catalog.set_config('request.jwt.claim.sub',p_actor_id::text,true);
  v_actor_can_join := convay_private.has_permission('mtg_join');
  v_actor_can_attend := convay_private.has_permission('mtg_attendance');
  if not convay_private.has_permission('mtg_view') then
    raise exception 'Meeting read permission required' using errcode='42501';
  end if;

  select * into v_meeting from convay_private.require_legacy_live_scope(p_meeting_id);
  v_actual_mid:=coalesce(nullif(v_meeting.payload->>'meeting_id',''),v_meeting.record_id);
  -- Session state establishes live activity; approval may still be
  -- "Approved". Any contradictory forbidden lifecycle alias fails closed.
  if lower(coalesce(v_meeting.payload->>'approval_status','')) in
      ('draft','cancelled','canceled','rejected','completed','ended','archived')
     or lower(coalesce(v_meeting.payload->>'status','')) in
      ('draft','cancelled','canceled','rejected','completed','ended','archived')
     or lower(coalesce(v_meeting.payload->>'workflow_status','')) in
      ('draft','cancelled','canceled','rejected','completed','ended','archived') then
    raise exception 'Meeting is not in an active state' using errcode='23514';
  end if;
  select count(*) into v_session_count from public.convay_entity_records s
    where s.tenant_id IS NULL and s.entity_key='bms.liveSessions' and s.payload->>'meeting_id'=v_actual_mid
      and lower(s.payload->>'session_status') in ('active','paused');
  if v_session_count <> 1 then
    raise exception 'Exactly one active or paused session required' using errcode='23514';
  end if;

  -- Contradictory persisted mode aliases must not elevate admission.
  if nullif(v_meeting.payload->>'mode','') is not null
     and nullif(v_meeting.payload->>'meeting_mode','') is not null
     and v_meeting.payload->>'mode' <> v_meeting.payload->>'meeting_mode' then
    raise exception 'Conflicting saved meeting mode aliases' using errcode='23514';
  end if;
  v_mode:=coalesce(nullif(v_meeting.payload->>'mode',''),v_meeting.payload->>'meeting_mode');
  if v_mode not in ('Virtual','Hybrid','Physical') then
    raise exception 'A supported meeting mode is required' using errcode='23514';
  end if;
  if (v_mode='Physical' and p_attendance_mode='Online')
    or (v_mode='Virtual' and p_attendance_mode='In-Person') then
    raise exception 'Attendance mode conflicts with meeting mode' using errcode='23514';
  end if;

  select count(*) into v_link_count from public.convay_entity_records l
    where l.tenant_id IS NULL and l.entity_key='bms.meetingParticipantLinks'
      and l.payload->>'meeting_id'=v_actual_mid
      and l.payload->>'user_id'=p_participant_id;
  if v_link_count <> 1 then
    raise exception 'Exactly one saved participant relationship required' using errcode='23503';
  end if;
  select l.payload into v_link from public.convay_entity_records l
    where l.tenant_id IS NULL and l.entity_key='bms.meetingParticipantLinks'
      and l.payload->>'meeting_id'=v_actual_mid
      and l.payload->>'user_id'=p_participant_id limit 1;
  v_actor_is_leader:=convay_private.is_meeting_leader(p_actor_id,v_meeting.payload,v_meeting.created_by);
  if p_actor_id::text=p_participant_id then
    if p_attendance_mode='Online' and not v_actor_can_join then
      raise exception 'Meeting join permission required' using errcode='42501';
    end if;
    if p_attendance_mode='In-Person' and not (v_actor_can_attend and (v_actor_is_leader or v_account_role='super_admin')) then
      raise exception 'Manual attendance requires authorized meeting leadership' using errcode='42501';
    end if;
    if p_next_status in ('Not Joined','Recused','Excused') and not (v_actor_can_attend and (v_actor_is_leader or v_account_role='super_admin')) then
      raise exception 'Only meeting leadership may set formal absence or recusal' using errcode='42501';
    end if;
  elsif not (v_actor_can_attend and (v_actor_is_leader or v_account_role='super_admin')) then
    raise exception 'Only authorized meeting leadership may edit another participant' using errcode='42501';
  end if;
  if p_attendance_mode='Online' and p_next_status='Present'
    and p_provider_confirmed is distinct from true then
    raise exception 'LiveKit presence confirmation required' using errcode='42501';
  end if;

  -- This per-meeting row lock serializes attendance and quorum updates.
  select * into v_previous from convay_private.live_attendance_commands
    where request_id=p_request_id;
  if found then
    if v_previous.actor_id<>p_actor_id or v_previous.meeting_id<>v_actual_mid
       or v_previous.participant_id<>p_participant_id
       or v_previous.next_status<>p_next_status
       or v_previous.expected_revision<>p_expected_revision then
      raise exception 'An idempotency key was reused for another command' using errcode='23505';
    end if;
    return v_previous.receipt;
  end if;

  select count(*) into v_link_count from public.convay_entity_records a
    where a.tenant_id IS NULL and a.entity_key='bms.attendance' and a.payload->>'meeting_id'=v_actual_mid
      and a.payload->>'participant_id'=p_participant_id;
  if v_link_count>1 then
    raise exception 'Duplicate attendance records require reconciliation' using errcode='23505';
  end if;
  select a.* into v_existing from public.convay_entity_records a
    where a.tenant_id IS NULL and a.entity_key='bms.attendance' and a.payload->>'meeting_id'=v_actual_mid
      and a.payload->>'participant_id'=p_participant_id limit 1 for update;
  if not found and p_next_status<>'Present' then
    raise exception 'Join must be confirmed before leaving or changing status' using errcode='23514';
  end if;
  if coalesce(v_existing.revision,0)<>p_expected_revision then
    raise exception 'Attendance revision changed; refresh before retrying' using errcode='40001';
  end if;

  select display_name into v_participant_name from public.user_profiles
    where user_id::text=p_participant_id and account_status='active';
  v_participant_name:=coalesce(v_participant_name,p_participant_id);
  v_role:=coalesce(nullif(v_link->>'participant_type',''),'Member');
  perform pg_catalog.set_config('convay.authorized_live_attendance_write','true',true);

  if v_existing.record_id is null then
    v_att_id:='ATT-'||pg_catalog.gen_random_uuid()::text;
    v_payload:=pg_catalog.jsonb_build_object(
      'id',v_att_id,'attendance_id',v_att_id,'meeting_id',v_actual_mid,
      'meeting_title',coalesce(v_meeting.payload->>'meeting_title',''),
      'participant_id',p_participant_id,'participant_name',v_participant_name,
      'designation','','role',v_role,'check_in_time',v_record_at,
      'check_out_time','','attendance_mode',p_attendance_mode,
      'attendance_status',p_next_status,'quorum_eligible',
        case when coalesce(v_link->>'quorum_eligible','false')='true' then 'Yes' else 'No' end,
      'signed','No','notes','','created_at',v_record_at,
      'recorded_by_user_id',p_actor_id::text
    );
    insert into public.convay_entity_records(entity_key,record_id,payload)
       values ('bms.attendance',v_att_id,v_payload)
       returning revision into v_att_revision;
  else
    v_att_id:=v_existing.record_id;
    v_payload:=v_existing.payload || pg_catalog.jsonb_build_object(
      'attendance_status',p_next_status,
      'check_in_time',case when p_next_status in ('Present','Temporarily Away') then v_record_at::text
        else coalesce(v_existing.payload->>'check_in_time','') end,
      'check_out_time',case when p_next_status='Left' then v_record_at::text
        else coalesce(v_existing.payload->>'check_out_time','') end,
      'recorded_by_user_id',p_actor_id::text,
      'quorum_eligible',case when coalesce(v_link->>'quorum_eligible','false')='true'
        and p_next_status<>'Recused' then 'Yes' else 'No' end
    );
    update public.convay_entity_records set payload=v_payload
      where tenant_id IS NULL and entity_key='bms.attendance' and record_id=v_att_id
      returning revision into v_att_revision;
  end if;

  select count(distinct l.payload->>'user_id') into v_total
  from public.convay_entity_records l
  where l.tenant_id IS NULL and l.entity_key='bms.meetingParticipantLinks'
    and l.payload->>'meeting_id'=v_actual_mid
    and l.payload->>'quorum_eligible'='true';
  select count(distinct l.payload->>'user_id') into v_present
  from public.convay_entity_records l
  join public.convay_entity_records a
    on a.tenant_id IS NULL and a.entity_key='bms.attendance'
    and a.payload->>'meeting_id'=v_actual_mid
    and a.payload->>'participant_id'=l.payload->>'user_id'
  where l.tenant_id IS NULL and l.entity_key='bms.meetingParticipantLinks'
    and l.payload->>'meeting_id'=v_actual_mid
    and l.payload->>'quorum_eligible'='true'
    and coalesce(a.payload->>'attendance_status',
      case when coalesce(a.payload->>'check_out_time','')<>'' then 'Left'
        when coalesce(a.payload->>'check_in_time','')<>'' then 'Present'
        else 'Not Joined' end) in ('Present','Temporarily Away');

  -- Resolve the same active rule model as the approved governance registry:
  -- meeting-specific > governance body > legacy display-name matching.
  select q.payload into v_rule from public.convay_entity_records q
  where q.tenant_id IS NULL and q.entity_key='bms.quorumrules'
    and q.payload->>'status'='Active'
    and (
      q.payload->>'meeting_id'=v_actual_mid
      or (
        nullif(q.payload->>'meeting_id','') is null
        and (
          q.payload->>'governance_body_id'=v_meeting.payload->>'committee'
          or q.payload->>'body_name'=v_meeting.payload->>'committee'
          or exists (
            select 1 from public.convay_entity_records g
            where g.tenant_id IS NULL and g.entity_key='bms.governanceBodies'
              and q.payload->>'governance_body_id' in (g.record_id,g.payload->>'body_id')
              and v_meeting.payload->>'committee' in
                (g.record_id,g.payload->>'body_id',g.payload->>'body_name')
          )
        )
      )
    )
  order by (q.payload->>'meeting_id'=v_actual_mid) desc, q.record_id
  limit 1;
  v_min:=coalesce(
    nullif(v_rule->>'minimum_members_count','')::integer,
    nullif(pg_catalog.regexp_replace(coalesce(v_rule->>'minimum_members',''),'[^0-9]','','g'),'')::integer,0);
  v_percent:=coalesce(
    nullif(v_rule->>'minimum_percentage','')::numeric,
    nullif(pg_catalog.regexp_replace(coalesce(v_rule->>'quorum_percent',''),'[^0-9.]','','g'),'')::numeric,0);
  if v_min<0 or v_min>100000 or v_percent<0 or v_percent>100 then
    raise exception 'Invalid configured quorum limits' using errcode='23514';
  end if;
  -- A newer role-based rule must never silently fall back to a weaker legacy
  -- threshold if required role IDs cannot be resolved to persisted link roles.
  if v_rule->>'rule_type'='role_based' then
    -- A normalized role-based rule requires actual role-ID mappings not
    -- supplied by the legacy participant link. Do not infer eligibility.
    v_required_roles_met:=false;
  end if;
  -- Explicit remote-attendance exclusion is enforced from the persisted
  -- attendance mode. Hybrid online participants cannot inflate physical quorum.
  if v_rule->>'count_virtual_attendance'='false' then
    select count(distinct l.payload->>'user_id') into v_present
    from public.convay_entity_records l
    join public.convay_entity_records a
      on a.tenant_id IS NULL and a.entity_key='bms.attendance'
      and a.payload->>'meeting_id'=v_actual_mid
      and a.payload->>'participant_id'=l.payload->>'user_id'
    where l.tenant_id IS NULL and l.entity_key='bms.meetingParticipantLinks'
      and l.payload->>'meeting_id'=v_actual_mid
      and l.payload->>'quorum_eligible'='true'
      and a.payload->>'attendance_mode'='In-Person'
      and coalesce(a.payload->>'attendance_status',
        case when coalesce(a.payload->>'check_out_time','')<>'' then 'Left'
          when coalesce(a.payload->>'check_in_time','')<>'' then 'Present'
          else 'Not Joined' end) in ('Present','Temporarily Away');
  end if;
  if v_percent<0 or v_percent>100 then
    raise exception 'Invalid configured quorum percentage' using errcode='23514';
  end if;
  v_required:=greatest(v_min,pg_catalog.ceil(v_total*v_percent/100)::integer);
  -- A configured quorum may require a particular role to be physically or
  -- virtually present. It is not sufficient that the role was invited.
  if pg_catalog.jsonb_typeof(v_rule->'required_roles')='array' then
    select coalesce(pg_catalog.array_agg(value),array[]::text[])
      into v_required_roles
      from pg_catalog.jsonb_array_elements_text(v_rule->'required_roles') as role(value);
  elsif pg_catalog.jsonb_typeof(v_rule->'required_roles')='string' then
    v_required_roles:=pg_catalog.string_to_array(v_rule->>'required_roles',',');
  end if;
  foreach v_role in array v_required_roles loop
    v_role:=pg_catalog.btrim(v_role);
    if v_role<>'' and not exists (
      select 1 from public.convay_entity_records l
      join public.convay_entity_records a
        on a.tenant_id IS NULL and a.entity_key='bms.attendance'
        and a.payload->>'meeting_id'=v_actual_mid
        and a.payload->>'participant_id'=l.payload->>'user_id'
      where l.tenant_id IS NULL and l.entity_key='bms.meetingParticipantLinks'
        and l.payload->>'meeting_id'=v_actual_mid
        and l.payload->>'participant_type'=v_role
        and coalesce(a.payload->>'attendance_status',
          case when coalesce(a.payload->>'check_out_time','')<>'' then 'Left'
            when coalesce(a.payload->>'check_in_time','')<>'' then 'Present'
            else 'Not Joined' end) in ('Present','Temporarily Away')
    ) then
      v_required_roles_met:=false;
    end if;
  end loop;
  v_met:=v_rule is not null and v_total>0 and v_required>0
    and v_present>=v_required and v_required_roles_met;

  select * into v_state from convay_private.live_quorum_snapshots
    where meeting_id=v_actual_mid for update;
  if v_state.meeting_id is null then
    insert into convay_private.live_quorum_snapshots(meeting_id,revision,required,present,met)
      values(v_actual_mid,1,v_required,v_present,v_met)
      returning revision into v_quorum_revision;
  else
    update convay_private.live_quorum_snapshots
      set revision=revision+1,required=v_required,present=v_present,met=v_met,updated_at=now()
      where meeting_id=v_actual_mid returning revision into v_quorum_revision;
  end if;

  if (v_state.meeting_id is not null and v_state.met is distinct from v_met)
     or (v_state.meeting_id is null and v_met) then
    v_key:='QRM-'||pg_catalog.gen_random_uuid()::text;
    insert into public.convay_entity_records(entity_key,record_id,payload) values (
      'bms.quorum',v_key,pg_catalog.jsonb_build_object(
        'id',v_key,'event_id',v_key,'meeting_id',v_actual_mid,
        'meeting_title',coalesce(v_meeting.payload->>'meeting_title',''),
        'event_type',case when v_met then 'Quorum Restored' else 'Quorum Lost' end,
        'quorum_required',v_required::text,'quorum_present',v_present::text,
        'quorum_met',case when v_met then 'Yes' else 'No' end,
        'recorded_at',v_record_at,'recorded_by','System',
        'recorded_by_user_id',p_actor_id::text,
        'notes',case when v_met then 'Quorum met' else 'Quorum lost' end,
        'created_at',v_record_at
      )
    );
  end if;
  v_receipt:=pg_catalog.jsonb_build_object(
    'requestId',p_request_id,'meetingId',v_actual_mid,'participantId',p_participant_id,
    'status',p_next_status,'attendanceId',v_att_id,'attendanceRevision',v_att_revision,
    'quorum',pg_catalog.jsonb_build_object('revision',v_quorum_revision,
      'required',v_required,'present',v_present,'met',v_met)
  );
  insert into convay_private.live_attendance_commands(
    request_id,actor_id,meeting_id,participant_id,next_status,expected_revision,receipt
  ) values(p_request_id,p_actor_id,v_actual_mid,p_participant_id,p_next_status,p_expected_revision,v_receipt);
  return v_receipt;
end;
$$;
revoke all on function public.convay_commit_live_attendance(uuid,text,text,text,bigint,text,boolean,text)
  from public,anon,authenticated;
grant execute on function public.convay_commit_live_attendance(uuid,text,text,text,bigint,text,boolean,text)
  to service_role;


-- Readback is service-role-only and always rechecks the verified actor and
-- selected meeting. No authenticated browser is granted private SQL access.
create or replace function public.convay_read_live_attendance(
  p_actor_id uuid, p_meeting_id text, p_participant_id text
) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  v_mid text;
  v_meeting record;
  v_profile record;
  v_row record;
  v_snapshot record;
  v_latest record;
  v_attendees jsonb;
  v_status text;
  v_quorum jsonb;
  v_authorized boolean;
begin
  if p_actor_id is null or p_meeting_id is null or p_participant_id is null
    or p_meeting_id !~ '^[A-Za-z0-9_-]{1,180}$'
    or p_participant_id !~ '^[A-Za-z0-9_-]{1,180}$' then
    raise exception 'Invalid attendance readback' using errcode='22023';
  end if;
  select p.display_name,p.account_role into v_profile from public.user_profiles p
    where p.user_id=p_actor_id and p.account_status='active';
  if not found then
    raise exception 'Active account required' using errcode='42501';
  end if;
  perform pg_catalog.set_config('request.jwt.claim.sub',p_actor_id::text,true);
  if not convay_private.has_permission('mtg_view') then
    raise exception 'Meeting read permission required' using errcode='42501';
  end if;
  select * into v_meeting from convay_private.require_legacy_live_scope(p_meeting_id);
  v_mid:=coalesce(nullif(v_meeting.payload->>'meeting_id',''),v_meeting.record_id);
  if not exists (
    select 1 from public.convay_entity_records link
      where link.tenant_id IS NULL and link.entity_key='bms.meetingParticipantLinks'
      and link.payload->>'meeting_id'=v_mid
      and link.payload->>'user_id'=p_participant_id
  ) then
    raise exception 'Participant not registered in this meeting' using errcode='42501';
  end if;
  v_authorized:=p_actor_id::text=p_participant_id
    and convay_private.has_permission('mtg_join');
  if not v_authorized then
    v_authorized:=convay_private.has_permission('mtg_attendance')
      and (v_profile.account_role='super_admin'
        or convay_private.is_meeting_leader(p_actor_id,v_meeting.payload,v_meeting.created_by));
  end if;
  if not v_authorized then
    raise exception 'Attendance readback denied' using errcode='42501';
  end if;

  select a.* into v_row from public.convay_entity_records a
    where a.tenant_id IS NULL and a.entity_key='bms.attendance'
      and a.payload->>'meeting_id'=v_mid
      and a.payload->>'participant_id'=p_participant_id
    limit 1;
  select s.* into v_snapshot from convay_private.live_quorum_snapshots s
    where s.meeting_id=v_mid;
  select c.* into v_latest from convay_private.live_attendance_commands c
    where c.meeting_id=v_mid and c.participant_id=p_participant_id
    order by c.recorded_at desc, c.request_id desc limit 1;
  select coalesce(pg_catalog.jsonb_object_agg(a.payload->>'participant_id',
      coalesce(a.payload->>'attendance_status',
        case when coalesce(a.payload->>'check_out_time','')<>'' then 'Left'
          when coalesce(a.payload->>'check_in_time','')<>'' then 'Present'
          else 'Not Joined' end)), '{}'::jsonb)
    into v_attendees
    from public.convay_entity_records a
    where a.tenant_id IS NULL and a.entity_key='bms.attendance'
      and a.payload->>'meeting_id'=v_mid
      and nullif(a.payload->>'participant_id','') is not null;
  v_status:=coalesce(v_row.payload->>'attendance_status',
    case when coalesce(v_row.payload->>'check_out_time','')<>'' then 'Left'
      when coalesce(v_row.payload->>'check_in_time','')<>'' then 'Present'
      else 'Not Joined' end);
  v_quorum:=pg_catalog.jsonb_build_object(
    'revision',coalesce(v_snapshot.revision,0),
    'required',coalesce(v_snapshot.required,0),
    'present',coalesce(v_snapshot.present,0),
    'met',coalesce(v_snapshot.met,false)
  );
  return pg_catalog.jsonb_build_object(
    'requestId',coalesce(v_latest.request_id,'initial_1234567890123456'),
    'meetingId',v_mid,'participantId',p_participant_id,
    'status',v_status,'attendanceId',coalesce(v_row.record_id,''),
    'attendanceRevision',coalesce(v_row.revision,0),
    'quorum',v_quorum,'attendanceMap',v_attendees
  );
end;
$$;
revoke all on function public.convay_read_live_attendance(uuid,text,text)
  from public,anon,authenticated;
grant execute on function public.convay_read_live_attendance(uuid,text,text)
  to service_role;

create or replace function convay_private.enforce_authoritative_live_meeting_writes()
returns trigger language plpgsql security definer set search_path='' as $$
declare
 v_entity text := case when tg_op='DELETE' then old.entity_key else new.entity_key end;
 v_tenant uuid := case when tg_op='DELETE' then old.tenant_id else new.tenant_id end;
 v_payload jsonb := case when tg_op='DELETE' then old.payload else new.payload end;
 v_mid text := v_payload->>'meeting_id';
 v_meeting jsonb;
 v_mode text;
 v_active boolean;
 v_enabled boolean;
 v_met boolean;
begin
 if v_entity not in ('bms.attendance','bms.quorum','bms.votes') then
   if tg_op='DELETE' then return old; end if;
   return new;
 end if;
 select enabled into v_enabled
   from convay_private.live_attendance_release_gate where singleton=true;
 if v_enabled is not true then
   if tg_op='DELETE' then return old; end if;
   return new;
 end if;
 if v_mid is null then
   if tg_op='DELETE' then return old; end if;
   return new;
 end if;
 select payload into v_meeting from public.convay_entity_records
   where entity_key='bms.meetings' and tenant_id IS NOT DISTINCT FROM v_tenant and (record_id=v_mid or payload->>'meeting_id'=v_mid)
   limit 1;
 if v_meeting is null then
   if tg_op='DELETE' then return old; end if;
   return new;
 end if;
 v_mode:=coalesce(nullif(v_meeting->>'mode',''),v_meeting->>'meeting_mode');
 if v_mode not in ('Virtual','Hybrid') then
   if tg_op='DELETE' then return old; end if;
   return new;
 end if;
 select exists(
   select 1 from public.convay_entity_records s
    where s.entity_key='bms.liveSessions' AND s.tenant_id IS NOT DISTINCT FROM v_tenant
     and s.payload->>'meeting_id'=v_mid
     and lower(s.payload->>'session_status') in ('active','paused')
 ) into v_active;
 if not v_active then
   if tg_op='DELETE' then return old; end if;
   return new;
 end if;
 if v_tenant IS NOT NULL then
   raise exception 'Company live attendance persistence is not activated' using errcode='42501';
 end if;
 if v_entity in ('bms.attendance','bms.quorum') then
   if current_setting('convay.authorized_live_attendance_write',true) is distinct from 'true' then
     raise exception 'Online attendance and quorum must use the trusted transaction'
       using errcode='42501';
   end if;
 else
   select coalesce(q.met,false) into v_met
     from convay_private.live_quorum_snapshots q where q.meeting_id=v_mid;
   if v_met is distinct from true then
     raise exception 'Cannot write online votes without SQL-confirmed quorum'
       using errcode='42501';
   end if;
 end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end;
$$;
revoke all on function convay_private.enforce_authoritative_live_meeting_writes()
  from public,anon,authenticated,service_role;
drop trigger if exists convay_a0_authoritative_live_guard on public.convay_entity_records;
create trigger convay_a0_authoritative_live_guard
before insert or update or delete on public.convay_entity_records
for each row execute function convay_private.enforce_authoritative_live_meeting_writes();



-- AD-06 / MT-04 production repair: the quorum-policy INSERT trigger previously
-- attempted an unrestricted UPDATE of live quorum snapshots. Production's SQL
-- safety guard rejects UPDATE without WHERE (SQLSTATE 21000), rolling back
-- otherwise-authorized quorum rule creation (HTTP 400).
--
-- Keep all prior security/role gates, revision invalidation and fail-closed
-- semantics unchanged. meeting_id is a NOT NULL primary key on this table,
-- so this qualifying predicate covers *every* persisted snapshot, including
-- unverified/false ones; it does not silently skip a meeting.
create or replace function convay_private.invalidate_live_quorum_on_scope_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_entity text := case when tg_op='DELETE' then old.entity_key else new.entity_key end;
  v_mid_old text := case when tg_op in ('UPDATE','DELETE') then old.payload->>'meeting_id' end;
  v_mid_new text := case when tg_op in ('INSERT','UPDATE') then new.payload->>'meeting_id' end;
  v_enabled boolean;
  v_tenant uuid := case when tg_op='DELETE' then old.tenant_id else new.tenant_id end;
begin
  -- Legacy snapshots cannot be invalidated by a company-owned row.
  if v_tenant IS NOT NULL then
    if tg_op='DELETE' then return old; end if;
    return new;
  end if;
  if v_entity not in ('bms.meetingParticipantLinks','bms.liveSessions',
      'bms.meetings','bms.quorumrules') then
    if tg_op='DELETE' then return old; end if;
    return new;
  end if;

  select enabled into v_enabled from convay_private.live_attendance_release_gate
    where singleton=true;
  if v_enabled is not true then
    if tg_op='DELETE' then return old; end if;
    return new;
  end if;

  -- A governance-policy version may affect *every* live meeting. Invalidate
  -- all snapshots and increment every revision, but always use a real WHERE
  -- predicate so production's safe-update protection does not abort the
  -- outer authorized quorum-rule INSERT/UPDATE.
  if v_entity='bms.quorumrules' then
    update convay_private.live_quorum_snapshots
      set met=false,revision=revision+1,updated_at=now()
      where meeting_id is not null;
  else
    if v_entity='bms.meetings' then
      v_mid_old:=coalesce(nullif(v_mid_old,''),case when tg_op in ('UPDATE','DELETE') then old.record_id end);
      v_mid_new:=coalesce(nullif(v_mid_new,''),case when tg_op in ('INSERT','UPDATE') then new.record_id end);
    end if;
    update convay_private.live_quorum_snapshots
      set met=false,revision=revision+1,updated_at=now()
      where meeting_id in (v_mid_old,v_mid_new);
  end if;

  if tg_op='DELETE' then return old; end if;
  return new;
end;
$body$;

DO $postflight$
BEGIN
 IF (SELECT md5(string_agg(tgname||':'||pg_get_triggerdef(oid)||':'||tgenabled::text,E'\n' ORDER BY tgname)) FROM pg_trigger WHERE tgrelid='public.convay_entity_records'::regclass AND NOT tgisinternal) IS DISTINCT FROM 'a58bb5899cad705395fbd213177c831e' OR (SELECT md5(string_agg(policyname||':'||permissive||':'||roles::text||':'||cmd||':'||coalesce(qual,'')||':'||coalesce(with_check,''),E'\n' ORDER BY policyname)) FROM pg_policies WHERE schemaname='public' AND tablename='convay_entity_records') IS DISTINCT FROM 'ba05d35db5e0a24c248f7eb22759c720' THEN RAISE EXCEPTION 'Existing trigger or RLS baseline changed' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.enforce_authoritative_live_meeting_writes()'::regprocedure)) IS NOT DISTINCT FROM '3e2d3e6ac07657759d31ac0599142271' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.enforce_authoritative_live_meeting_writes()'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.enforce_authoritative_live_meeting_writes()'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Live scope function contract mismatch: convay_private.enforce_authoritative_live_meeting_writes()' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.invalidate_live_quorum_on_scope_change()'::regprocedure)) IS NOT DISTINCT FROM 'c911ad4d5c633d67b324c50ca5e006fe' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.invalidate_live_quorum_on_scope_change()'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.invalidate_live_quorum_on_scope_change()'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Live scope function contract mismatch: convay_private.invalidate_live_quorum_on_scope_change()' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('public.convay_commit_live_attendance(uuid,text,text,text,bigint,text,boolean,text)'::regprocedure)) IS NOT DISTINCT FROM 'd4203f17bf20ac10775acce6fe5a5e0e' OR (SELECT proacl::text FROM pg_proc WHERE oid='public.convay_commit_live_attendance(uuid,text,text,text,bigint,text,boolean,text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='public.convay_commit_live_attendance(uuid,text,text,text,bigint,text,boolean,text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Live scope function contract mismatch: public.convay_commit_live_attendance(uuid,text,text,text,bigint,text,boolean,text)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('public.convay_read_live_attendance(uuid,text,text)'::regprocedure)) IS NOT DISTINCT FROM 'db3dc24f2617257e35cbe4656bde8227' OR (SELECT proacl::text FROM pg_proc WHERE oid='public.convay_read_live_attendance(uuid,text,text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='public.convay_read_live_attendance(uuid,text,text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Live scope function contract mismatch: public.convay_read_live_attendance(uuid,text,text)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.audit_minutes_distribution()'::regprocedure)) IS DISTINCT FROM 'd93d2b93f6cae0db752b3d5b3559857a' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.audit_minutes_distribution()'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.audit_minutes_distribution()'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Live scope function contract mismatch: convay_private.audit_minutes_distribution()' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb)'::regprocedure)) IS DISTINCT FROM '8efb14bd672f42b82722e4775e39f25e' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Live scope function contract mismatch: convay_private.commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.minutes_distribution_recipients(public.convay_entity_records,jsonb,text)'::regprocedure)) IS DISTINCT FROM '39d91bc4f771c2174a7b78e814f78cf8' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.minutes_distribution_recipients(public.convay_entity_records,jsonb,text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.minutes_distribution_recipients(public.convay_entity_records,jsonb,text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Live scope function contract mismatch: convay_private.minutes_distribution_recipients(public.convay_entity_records,jsonb,text)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.read_minutes_distribution(uuid,text,text)'::regprocedure)) IS DISTINCT FROM '5683c9b1ed37d93a6ea21592fc93254f' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.read_minutes_distribution(uuid,text,text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.read_minutes_distribution(uuid,text,text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Live scope function contract mismatch: convay_private.read_minutes_distribution(uuid,text,text)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.require_legacy_live_scope(text)'::regprocedure)) IS DISTINCT FROM 'a8152e7db8ed70d897ab993c4e517b5e' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.require_legacy_live_scope(text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.require_legacy_live_scope(text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Live scope function contract mismatch: convay_private.require_legacy_live_scope(text)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('public.convay_commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb)'::regprocedure)) IS DISTINCT FROM 'e43d1c45848706f545d66f74d49c21ac' OR (SELECT proacl::text FROM pg_proc WHERE oid='public.convay_commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='public.convay_commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Live scope function contract mismatch: public.convay_commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('public.convay_minutes_delivery_worker(text,text,jsonb)'::regprocedure)) IS DISTINCT FROM '5131dda8e19cfbc7f43ea59fb0dfc112' OR (SELECT proacl::text FROM pg_proc WHERE oid='public.convay_minutes_delivery_worker(text,text,jsonb)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='public.convay_minutes_delivery_worker(text,text,jsonb)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Live scope function contract mismatch: public.convay_minutes_delivery_worker(text,text,jsonb)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('public.convay_read_minutes_distribution(uuid,text,text)'::regprocedure)) IS DISTINCT FROM '289cd7fc06068a18dfd5c23b7302a148' OR (SELECT proacl::text FROM pg_proc WHERE oid='public.convay_read_minutes_distribution(uuid,text,text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='public.convay_read_minutes_distribution(uuid,text,text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Live scope function contract mismatch: public.convay_read_minutes_distribution(uuid,text,text)' USING ERRCODE='55000'; END IF;
 IF (SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM public.convay_entity_records row_data) IS DISTINCT FROM current_setting('convay.live_scope_digest_0',true) THEN RAISE EXCEPTION 'Preserved data changed: public.convay_entity_records' USING ERRCODE='55000'; END IF;
 IF (SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.live_attendance_commands row_data) IS DISTINCT FROM current_setting('convay.live_scope_digest_1',true) THEN RAISE EXCEPTION 'Preserved data changed: convay_private.live_attendance_commands' USING ERRCODE='55000'; END IF;
 IF (SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.live_quorum_snapshots row_data) IS DISTINCT FROM current_setting('convay.live_scope_digest_2',true) THEN RAISE EXCEPTION 'Preserved data changed: convay_private.live_quorum_snapshots' USING ERRCODE='55000'; END IF;
 IF (SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.live_attendance_release_gate row_data) IS DISTINCT FROM current_setting('convay.live_scope_digest_3',true) THEN RAISE EXCEPTION 'Preserved data changed: convay_private.live_attendance_release_gate' USING ERRCODE='55000'; END IF;
 IF (SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.meeting_submission_receipts row_data) IS DISTINCT FROM current_setting('convay.live_scope_digest_4',true) THEN RAISE EXCEPTION 'Preserved data changed: convay_private.meeting_submission_receipts' USING ERRCODE='55000'; END IF;
 IF (SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.meeting_phase_answers row_data) IS DISTINCT FROM current_setting('convay.live_scope_digest_5',true) THEN RAISE EXCEPTION 'Preserved data changed: convay_private.meeting_phase_answers' USING ERRCODE='55000'; END IF;
 IF (SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.meeting_phase_answer_receipts row_data) IS DISTINCT FROM current_setting('convay.live_scope_digest_6',true) THEN RAISE EXCEPTION 'Preserved data changed: convay_private.meeting_phase_answer_receipts' USING ERRCODE='55000'; END IF;
 IF (SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.lifecycle_commands row_data) IS DISTINCT FROM current_setting('convay.live_scope_digest_7',true) THEN RAISE EXCEPTION 'Preserved data changed: convay_private.lifecycle_commands' USING ERRCODE='55000'; END IF;
 IF (SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.minutes_distribution_jobs row_data) IS DISTINCT FROM current_setting('convay.live_scope_digest_8',true) THEN RAISE EXCEPTION 'Preserved data changed: convay_private.minutes_distribution_jobs' USING ERRCODE='55000'; END IF;
 IF (SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.minutes_distribution_adapters row_data) IS DISTINCT FROM current_setting('convay.live_scope_digest_9',true) THEN RAISE EXCEPTION 'Preserved data changed: convay_private.minutes_distribution_adapters' USING ERRCODE='55000'; END IF;
 IF (SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.minutes_distribution_events row_data) IS DISTINCT FROM current_setting('convay.live_scope_digest_10',true) THEN RAISE EXCEPTION 'Preserved data changed: convay_private.minutes_distribution_events' USING ERRCODE='55000'; END IF;
 IF (SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.tenants row_data) IS DISTINCT FROM current_setting('convay.live_scope_digest_11',true) THEN RAISE EXCEPTION 'Preserved data changed: convay_private.tenants' USING ERRCODE='55000'; END IF;
END $postflight$;
NOTIFY pgrst,'reload schema';
COMMIT;
