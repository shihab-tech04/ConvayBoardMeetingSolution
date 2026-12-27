-- Production transactional voting backend.
-- Reuses the existing immutable AD-07 approved policy versions. No policy is seeded.
-- The DB command gate defaults off. Legacy unscoped voting remains unchanged; company-scoped generic writes stay blocked.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
-- Default-off database activation for the scoped transactional RPC.
create table convay_private.transactional_voting_gate(
  singleton boolean primary key default true check(singleton),
  enabled boolean not null default false
);
alter table convay_private.transactional_voting_gate enable row level security;
revoke all on convay_private.transactional_voting_gate from public,anon,authenticated,service_role;
insert into convay_private.transactional_voting_gate(singleton,enabled) values(true,false);


-- Keep generic company motion/ballot registry writes out of the new authority.
-- Keep generic company motion/ballot writes on the trusted scoped RPC path.
-- Legacy unscoped records retain their existing registry contract.
create function convay_private.guard_transactional_voting_registry() returns trigger
language plpgsql security definer set search_path='' as $$
declare e text; tenant uuid; mid text; sid text; state text; voting_enabled boolean;begin
 if tg_op='DELETE' then e:=old.entity_key;tenant:=old.tenant_id;else e:=new.entity_key;tenant:=new.tenant_id;end if;
 if tenant is not null and e in ('bms.motions','bms.votes') then
   select enabled into voting_enabled from convay_private.transactional_voting_gate where singleton=true for share;
   if voting_enabled is distinct from false then raise exception 'Company voting requires transactional command' using errcode='42501';end if;
 end if;
 if tg_op='UPDATE' and old.tenant_id is not null and old.entity_key in ('bms.motions','bms.votes') then
   select enabled into voting_enabled from convay_private.transactional_voting_gate where singleton=true for share;
   if voting_enabled is distinct from false then raise exception 'Company voting requires transactional command' using errcode='42501';end if;
 end if;
 -- A generic meeting terminal transition must not bypass an open round by
 -- changing only the meeting row, deleting it or rewriting its scope.
 if tg_op in ('UPDATE','DELETE') and old.entity_key='bms.meetings' and old.tenant_id is not null then
   mid:=coalesce(nullif(old.payload->>'meeting_id',''),old.record_id);
   if tg_op='DELETE' then state:='ended';else
     state:=case when lower(coalesce(new.payload->>'approval_status','')) in ('awaiting minutes','completed','ended','archived','cancelled','canceled','rejected') or lower(coalesce(new.payload->>'workflow_status','')) in ('awaiting minutes','completed','ended','archived','cancelled','canceled','rejected') or lower(coalesce(new.payload->>'status','')) in ('awaiting minutes','completed','ended','archived','cancelled','canceled','rejected') or new.tenant_id is distinct from old.tenant_id or new.record_id is distinct from old.record_id or coalesce(nullif(new.payload->>'meeting_id',''),new.record_id) is distinct from mid or new.entity_key is distinct from old.entity_key then 'ended' else 'active' end;
   end if;
   if state='ended' and exists(select 1 from convay_private.vote_rounds where tenant_id=old.tenant_id and meeting_id=mid and vote_rounds.state='Open') then raise exception 'Close the active voting round before ending its meeting' using errcode='23514';end if;
 end if;
 if tg_op in ('UPDATE','DELETE') and old.entity_key='bms.liveSessions' and old.tenant_id is not null then
   mid:=old.payload->>'meeting_id';sid:=old.record_id;
   if tg_op='DELETE' then state:='ended';else state:=lower(coalesce(new.payload->>'session_status',''));end if;
   if (state not in ('active','paused') or (tg_op='UPDATE' and (new.tenant_id is distinct from old.tenant_id or new.record_id is distinct from old.record_id or new.payload->>'meeting_id' is distinct from mid))) and exists(select 1 from convay_private.vote_rounds where tenant_id=old.tenant_id and meeting_id=mid and session_id=sid and vote_rounds.state='Open') then raise exception 'Close the active voting round before ending its session' using errcode='23514';end if;
 end if;
 if tg_op='DELETE' then return old;end if;return new;
end$$;
revoke all on function convay_private.guard_transactional_voting_registry() from public,anon,authenticated,service_role;
create trigger convay_a1_guard_transactional_voting before insert or update or delete on public.convay_entity_records for each row execute function convay_private.guard_transactional_voting_registry();
-- Verify logging configuration before any vote payload is forwarded to SQL.
-- Does not guarantee privileged WAL, host telemetry, or future config changes.
create function public.convay_vote_logging_preflight() returns boolean
language sql stable security definer set search_path='' as $$select
 current_setting('log_statement',true) in ('none','ddl')
 and current_setting('log_min_duration_statement',true)='-1'
 and coalesce(current_setting('log_min_duration_sample',true),'-1')='-1'
 and coalesce(current_setting('log_transaction_sample_rate',true),'0')='0'
 and current_setting('log_parameter_max_length_on_error',true)='0'
 and coalesce(current_setting('pgaudit.log_parameter',true),'off')='off'
$$;
revoke all on function public.convay_vote_logging_preflight() from public,anon,authenticated,service_role;
grant execute on function public.convay_vote_logging_preflight() to service_role;

create table convay_private.vote_recusal_scope (
  tenant_id uuid not null, meeting_id text not null, session_id text not null,
  agenda_id text not null, voter_id uuid not null,
  primary key(tenant_id,meeting_id,session_id,agenda_id,voter_id)
);
-- Recusal requests are append-only receipts. A retry must not create a second
-- event, and a request ID cannot be repurposed for another participant/agenda.
create table convay_private.vote_recusal_receipts (
  tenant_id uuid not null, actor_id uuid not null, request_id text not null,
  meeting_id text not null, session_id text not null, agenda_id text not null,
  voter_id uuid not null, created_at timestamptz not null default clock_timestamp(),
  primary key(tenant_id,actor_id,request_id)
);
create table convay_private.vote_motions (
  tenant_id uuid not null, meeting_id text not null, session_id text not null,
  motion_id uuid not null default gen_random_uuid(), agenda_id text not null,
  title text not null check(length(btrim(title)) between 1 and 500),
  wording text not null check(length(btrim(wording)) between 1 and 20000),
  proposer uuid not null, seconder uuid, notes text not null default '',
  amendments text not null default '', voting_required boolean not null default true,
  create_request text not null, created_at timestamptz not null default clock_timestamp(),
  primary key(tenant_id,motion_id), unique(tenant_id,meeting_id,session_id,proposer,create_request),
  check(seconder is null or seconder<>proposer), check(length(notes)<=20000 and length(amendments)<=20000)
);
create table convay_private.vote_rounds (
  tenant_id uuid not null, motion_id uuid not null, round_id uuid not null default gen_random_uuid(),
  round_number integer not null check(round_number>0), meeting_id text not null, session_id text not null,
  policy_id text not null, policy_version integer not null,
  state text not null default 'Open' check(state in ('Open','Closed')),
  opened_by uuid not null, open_request text not null, opened_at timestamptz not null default clock_timestamp(),
  vote_title text not null default '', vote_notes text not null default '',
  reopen_reason text, prior_round uuid, closed_by uuid, close_request text, closed_at timestamptz,
  electorate_count integer not null check(electorate_count>0),
  for_count integer not null default 0 check(for_count>=0),
  against_count integer not null default 0 check(against_count>=0),
  abstain_count integer not null default 0 check(abstain_count>=0),
  outcome text check(outcome in ('Passed','Rejected')),
  primary key(tenant_id,round_id), unique(tenant_id,motion_id,round_number),
  unique(tenant_id,meeting_id,session_id,opened_by,open_request),
  foreign key(tenant_id,motion_id) references convay_private.vote_motions(tenant_id,motion_id),
  foreign key(tenant_id,policy_id,policy_version) references convay_private.approved_vote_policy_versions(tenant_id,policy_id,version),
  check(for_count+against_count+abstain_count<=electorate_count),
  check(length(vote_title)<=500 and length(vote_notes)<=20000),
  check((state='Open' and outcome is null and closed_at is null) or (state='Closed' and outcome is not null and closed_at is not null))
);
create unique index vote_one_open_round_per_session on convay_private.vote_rounds(tenant_id,meeting_id,session_id) where state='Open';
create table convay_private.vote_electorate (
  tenant_id uuid not null, round_id uuid not null, voter_id uuid not null,
  primary key(tenant_id,round_id,voter_id), foreign key(tenant_id,round_id) references convay_private.vote_rounds(tenant_id,round_id)
);
-- Secret participation marker never contains choice or timestamp. Secret
-- choices increment aggregate counters under the locked round; no named
-- ballot row is written. This is app-level minimization, not cryptographic anonymity.
create table convay_private.vote_participation (
  tenant_id uuid not null, round_id uuid not null, voter_id uuid not null, request_id text not null,
  primary key(tenant_id,round_id,voter_id),
  foreign key(tenant_id,round_id,voter_id) references convay_private.vote_electorate(tenant_id,round_id,voter_id)
);
create table convay_private.vote_named_ballots (
  tenant_id uuid not null, round_id uuid not null, voter_id uuid not null,
  choice text not null check(choice in ('For','Against','Abstain')), cast_at timestamptz not null default clock_timestamp(),
  primary key(tenant_id,round_id,voter_id),
  foreign key(tenant_id,round_id,voter_id) references convay_private.vote_participation(tenant_id,round_id,voter_id)
);
do $$declare t text; begin foreach t in array array['vote_recusal_scope','vote_recusal_receipts','vote_motions','vote_rounds','vote_electorate','vote_participation','vote_named_ballots'] loop
  execute format('alter table convay_private.%I enable row level security',t);
  execute format('revoke all on convay_private.%I from public,anon,authenticated,service_role',t);
end loop; end$$;

-- All command paths take the same existing meeting lock as attendance before
-- accessing a round. No caller-supplied actor, quorum, tally or role is accepted.
create function convay_private.vote_scope(p_tenant uuid,p_meeting text,p_session text,p_leader boolean,p_quorum boolean) returns text
language plpgsql security definer set search_path='' as $$
declare s record; m public.convay_entity_records%rowtype; actor uuid:=auth.uid(); legacy_enabled boolean; company_enabled boolean; voting_enabled boolean;
begin
  if p_tenant is null or p_session is null or actor is null then raise exception 'Explicit authenticated company/session scope required' using errcode='42501';end if;
  -- Lock release rows in attendance's order before meeting/session locks, even
  -- for a read or idempotent receipt lookup that may later require quorum.
  -- Suspension cannot race a new ballot or deadlock against a scope lock.
  select enabled into voting_enabled from convay_private.transactional_voting_gate where singleton=true for share;
  if voting_enabled is distinct from true then raise exception 'Transactional voting is not active' using errcode='55000';end if;
  select enabled into legacy_enabled from convay_private.live_attendance_release_gate where singleton=true for share;
  select enabled into company_enabled from convay_private.live_attendance_company_gate where singleton=true for share;
  if p_quorum and (legacy_enabled is distinct from true or company_enabled is distinct from true) then
    raise exception 'Authoritative company attendance gate required' using errcode='42501';
  end if;
  perform 1 from convay_private.tenants where id=p_tenant and lifecycle_state='active' for share;
  if not found then raise exception 'Active company required' using errcode='42501';end if;
  perform 1 from convay_private.tenant_memberships where tenant_id=p_tenant and user_id=actor and membership_state='active' and revoked_at is null for share;
  if not found then raise exception 'Active company membership required' using errcode='42501';end if;
  perform 1 from public.user_profiles where user_id=actor and account_status='active' for share;
  if not found then raise exception 'Active account required' using errcode='42501';end if;
  select * into strict s from convay_private.resolve_live_attendance_scope(p_tenant,p_meeting,p_session);
  select * into strict m from public.convay_entity_records where entity_key='bms.meetings' and tenant_id=p_tenant and record_id=s.meeting_record_id;
  if lower(coalesce(m.payload->>'approval_status','')) in ('draft','cancelled','canceled','rejected','awaiting minutes','completed','ended','archived') or lower(coalesce(m.payload->>'status','')) in ('draft','cancelled','canceled','rejected','awaiting minutes','completed','ended','archived') or lower(coalesce(m.payload->>'workflow_status','')) in ('draft','cancelled','canceled','rejected','awaiting minutes','completed','ended','archived') then raise exception 'Meeting not live' using errcode='23514';end if;
  if not convay_private.has_permission('mtg_view') or not convay_private.has_permission('mtg_join') then raise exception 'Meeting permission required' using errcode='42501';end if;
  if (select count(*) from public.convay_entity_records where entity_key='bms.meetingParticipantLinks' and tenant_id=p_tenant and payload->>'meeting_id'=s.canonical_meeting_id and payload->>'user_id'=actor::text)<>1 then raise exception 'Meeting participant required' using errcode='42501';end if;
  if p_leader and (not convay_private.has_permission('mtg_start') or not convay_private.is_meeting_leader(actor,m.payload,m.created_by)) then raise exception 'Assigned meeting leader required' using errcode='42501';end if;
  if p_quorum then
    perform 1 from convay_private.live_quorum_snapshots where tenant_id=p_tenant and meeting_id=s.canonical_meeting_id and session_id=p_session and met=true for share;
    if not found then raise exception 'Authoritative quorum required' using errcode='42501';end if;
    if not exists(select 1 from public.convay_entity_records where entity_key='bms.liveSessions' and tenant_id=p_tenant and record_id=p_session and lower(payload->>'session_status')='active') then raise exception 'Active proceedings required' using errcode='23514';end if;
  end if;
  return s.canonical_meeting_id;
end$$;
create function convay_private.vote_eligible(p_tenant uuid,p_meeting text,p_session text,p_agenda text,p_voter uuid) returns boolean
language sql stable security definer set search_path='' as $$
select exists(select 1 from public.user_profiles u join convay_private.tenant_memberships tm on tm.user_id=u.user_id
  where u.user_id=p_voter and u.account_status='active' and tm.tenant_id=p_tenant and tm.membership_state='active' and tm.revoked_at is null)
 and (select count(*) from public.convay_entity_records l where l.entity_key='bms.meetingParticipantLinks' and l.tenant_id=p_tenant and l.payload->>'meeting_id'=p_meeting and l.payload->>'user_id'=p_voter::text)=1
 and exists(select 1 from public.convay_entity_records l where l.entity_key='bms.meetingParticipantLinks' and l.tenant_id=p_tenant and l.payload->>'meeting_id'=p_meeting and l.payload->>'user_id'=p_voter::text and l.payload->>'voting_eligible'='true' and coalesce(l.payload->>'participant_type','') not in ('Observer','Guest'))
 and exists(select 1 from public.convay_entity_records a where a.entity_key='bms.attendance' and a.tenant_id=p_tenant and a.payload->>'meeting_id'=p_meeting and a.payload->>'live_session_id'=p_session and a.payload->>'participant_id'=p_voter::text and a.payload->>'attendance_status'='Present')
 and not exists(select 1 from convay_private.vote_recusal_scope where tenant_id=p_tenant and meeting_id=p_meeting and session_id=p_session and agenda_id=p_agenda and voter_id=p_voter)
$$;
create function convay_private.vote_request(p_request text) returns void language plpgsql set search_path='' as $$begin
 if p_request is null or p_request !~ '^[A-Za-z0-9_-]{16,128}$' then raise exception 'Invalid request identity' using errcode='22023';end if;
end$$;
-- A meeting-wide quorum is not sufficient for an agenda from which members
-- have recused. Retain the existing configured threshold and deduct present
-- recused quorum members. Do not infer missing role or quorum rules.
create function convay_private.vote_agenda_quorum(p_tenant uuid,p_meeting text,p_session text,p_agenda text)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare q convay_private.live_quorum_snapshots%rowtype; meeting jsonb; rule jsonb;
  excluded integer; required_roles text[] := array[]::text[]; role_name text;
begin
 select * into q from convay_private.live_quorum_snapshots
   where tenant_id=p_tenant and meeting_id=p_meeting and session_id=p_session and met=true;
 if not found or q.required<=0 then return false;end if;
 if not exists(select 1 from convay_private.vote_recusal_scope r where r.tenant_id=p_tenant
   and r.meeting_id=p_meeting and r.session_id=p_session and r.agenda_id=p_agenda) then return true;end if;
 select x.payload into meeting from public.convay_entity_records x where x.tenant_id=p_tenant
   and x.entity_key='bms.meetings' and coalesce(nullif(x.payload->>'meeting_id',''),x.record_id)=p_meeting;
 select x.payload into rule from public.convay_entity_records x where x.tenant_id=p_tenant
   and x.entity_key='bms.quorumrules' and x.payload->>'status'='Active'
   and (x.payload->>'meeting_id'=p_meeting or (nullif(x.payload->>'meeting_id','') is null and
     (x.payload->>'governance_body_id'=meeting->>'committee' or x.payload->>'body_name'=meeting->>'committee'
       or exists(select 1 from public.convay_entity_records g where g.tenant_id=p_tenant
         and g.entity_key='bms.governanceBodies' and x.payload->>'governance_body_id' in (g.record_id,g.payload->>'body_id')
         and meeting->>'committee' in (g.record_id,g.payload->>'body_id',g.payload->>'body_name')))))
   order by (x.payload->>'meeting_id'=p_meeting) desc,x.record_id limit 1;
 if rule is null or rule->>'rule_type'='role_based' then return false;end if;
 select count(distinct r.voter_id) into excluded from convay_private.vote_recusal_scope r
 join public.convay_entity_records l on l.tenant_id=p_tenant and l.entity_key='bms.meetingParticipantLinks'
   and l.payload->>'meeting_id'=p_meeting and l.payload->>'user_id'=r.voter_id::text and l.payload->>'quorum_eligible'='true'
 join public.convay_entity_records a on a.tenant_id=p_tenant and a.entity_key='bms.attendance'
   and a.payload->>'meeting_id'=p_meeting and a.payload->>'live_session_id'=p_session and a.payload->>'participant_id'=r.voter_id::text
 where r.tenant_id=p_tenant and r.meeting_id=p_meeting and r.session_id=p_session and r.agenda_id=p_agenda
   and a.payload->>'attendance_status' in ('Present','Temporarily Away')
   and (rule->>'count_virtual_attendance' is distinct from 'false' or a.payload->>'attendance_mode'='In-Person');
 if pg_catalog.jsonb_typeof(rule->'required_roles')='array' then
   select coalesce(pg_catalog.array_agg(value),array[]::text[]) into required_roles
     from pg_catalog.jsonb_array_elements_text(rule->'required_roles') as roles(value);
 elsif pg_catalog.jsonb_typeof(rule->'required_roles')='string' then
   required_roles:=pg_catalog.string_to_array(rule->>'required_roles',',');
 end if;
 foreach role_name in array required_roles loop
   if pg_catalog.btrim(role_name)<>'' and not exists(
     select 1 from public.convay_entity_records l
     join public.convay_entity_records a on a.tenant_id=p_tenant and a.entity_key='bms.attendance'
       and a.payload->>'meeting_id'=p_meeting and a.payload->>'live_session_id'=p_session and a.payload->>'participant_id'=l.payload->>'user_id'
       and a.payload->>'attendance_status' in ('Present','Temporarily Away')
     where l.tenant_id=p_tenant and l.entity_key='bms.meetingParticipantLinks' and l.payload->>'meeting_id'=p_meeting
       and l.payload->>'participant_type'=pg_catalog.btrim(role_name)
       and not exists(select 1 from convay_private.vote_recusal_scope r where r.tenant_id=p_tenant and r.meeting_id=p_meeting
         and r.session_id=p_session and r.agenda_id=p_agenda and r.voter_id::text=l.payload->>'user_id')
   ) then return false;end if;
 end loop;
 return q.present-excluded>=q.required;
end$$;

-- Only the participant or an assigned attendance manager can record a
-- recusal. Restoration remains unavailable until its review policy exists.
create function convay_private.vote_recuse(p_tenant uuid,p_meeting text,p_session text,p_agenda text,p_voter uuid,p_request text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare mid text; actor uuid:=auth.uid(); m public.convay_entity_records%rowtype;
  prior convay_private.vote_recusal_receipts%rowtype;
begin
 perform convay_private.vote_request(p_request);
 mid:=convay_private.vote_scope(p_tenant,p_meeting,p_session,false,false);
 select * into strict m from public.convay_entity_records x where x.tenant_id=p_tenant and x.entity_key='bms.meetings'
   and coalesce(nullif(x.payload->>'meeting_id',''),x.record_id)=mid;
 if p_voter is null or (actor<>p_voter and (convay_private.has_permission('mtg_attendance') is distinct from true
   or convay_private.is_meeting_leader(actor,m.payload,m.created_by) is distinct from true)) then
   raise exception 'Recusal permission denied' using errcode='42501';end if;
 if (select count(*) from public.convay_entity_records l where l.tenant_id=p_tenant and l.entity_key='bms.meetingParticipantLinks'
     and l.payload->>'meeting_id'=mid and l.payload->>'user_id'=p_voter::text)<>1
   or not exists(select 1 from convay_private.tenant_memberships tm join public.user_profiles u on u.user_id=tm.user_id
     where tm.tenant_id=p_tenant and tm.user_id=p_voter and tm.membership_state='active' and tm.revoked_at is null and u.account_status='active')
   or not exists(select 1 from public.convay_entity_records l where l.tenant_id=p_tenant and l.entity_key='bms.meetingAgendaLinks'
     and l.payload->>'meeting_id'=mid and l.payload->>'agenda_id'=p_agenda)
   or not exists(select 1 from public.convay_entity_records a where a.tenant_id=p_tenant and a.entity_key='bms.agenda'
     and (a.record_id=p_agenda or a.payload->>'agenda_id'=p_agenda)) then
   raise exception 'Recusal scope unavailable' using errcode='42501';end if;
 select * into prior from convay_private.vote_recusal_receipts where tenant_id=p_tenant and actor_id=actor and request_id=p_request;
 if found then
   if (prior.meeting_id,prior.session_id,prior.agenda_id,prior.voter_id) is distinct from (mid,p_session,p_agenda,p_voter)
     then raise exception 'Request already used' using errcode='23505';end if;
   return jsonb_build_object('agendaId',p_agenda,'voterId',p_voter,'recorded',true,'replayed',true);
 end if;
 insert into convay_private.vote_recusal_scope values(p_tenant,mid,p_session,p_agenda,p_voter) on conflict do nothing;
 insert into convay_private.vote_recusal_receipts(tenant_id,actor_id,request_id,meeting_id,session_id,agenda_id,voter_id)
   values(p_tenant,actor,p_request,mid,p_session,p_agenda,p_voter);
 return jsonb_build_object('agendaId',p_agenda,'voterId',p_voter,'recorded',true,'replayed',false);
end$$;
create function convay_private.vote_create_motion(p_tenant uuid,p_meeting text,p_session text,p_agenda text,p_title text,p_wording text,p_seconder uuid,p_notes text,p_request text,p_amendments text default '',p_voting_required boolean default true) returns uuid
language plpgsql security definer set search_path='' as $$
declare mid text; m convay_private.vote_motions%rowtype; actor uuid:=auth.uid();begin
  perform convay_private.vote_request(p_request);mid:=convay_private.vote_scope(p_tenant,p_meeting,p_session,false,true);
  if not exists(select 1 from public.convay_entity_records a where a.entity_key='bms.agenda' and a.tenant_id=p_tenant and (a.record_id=p_agenda or a.payload->>'agenda_id'=p_agenda)) or not exists(select 1 from public.convay_entity_records l where l.entity_key='bms.meetingAgendaLinks' and l.tenant_id=p_tenant and l.payload->>'meeting_id'=mid and l.payload->>'agenda_id'=p_agenda) then raise exception 'Agenda not linked to meeting' using errcode='42501';end if;
  if not convay_private.vote_eligible(p_tenant,mid,p_session,p_agenda,actor) or (p_seconder is not null and (p_seconder=actor or not convay_private.vote_eligible(p_tenant,mid,p_session,p_agenda,p_seconder))) then raise exception 'Eligible distinct motion identities required' using errcode='42501';end if;
  select * into m from convay_private.vote_motions where tenant_id=p_tenant and meeting_id=mid and session_id=p_session and proposer=actor and create_request=p_request;
  if found then
    if (m.agenda_id,m.title,m.wording,m.seconder,m.notes,m.amendments,m.voting_required) is distinct from (p_agenda,p_title,p_wording,p_seconder,coalesce(p_notes,''),coalesce(p_amendments,''),p_voting_required) then raise exception 'Request already used' using errcode='23505';end if;return m.motion_id;
  end if;
  if not convay_private.vote_agenda_quorum(p_tenant,mid,p_session,p_agenda) then raise exception 'Agenda quorum required' using errcode='42501';end if;
  insert into convay_private.vote_motions(tenant_id,meeting_id,session_id,agenda_id,title,wording,proposer,seconder,notes,create_request,amendments,voting_required)
  values(p_tenant,mid,p_session,p_agenda,p_title,p_wording,actor,p_seconder,coalesce(p_notes,''),p_request,coalesce(p_amendments,''),p_voting_required) returning * into m;return m.motion_id;
end$$;
create function convay_private.vote_open(p_tenant uuid,p_meeting text,p_session text,p_motion uuid,p_policy text,p_version integer,p_request text,p_prior uuid default null,p_reason text default null,p_vote_title text default '',p_vote_notes text default '') returns uuid
language plpgsql security definer set search_path='' as $$
declare mid text; m convay_private.vote_motions%rowtype; p convay_private.approved_vote_policy_versions%rowtype; r convay_private.vote_rounds%rowtype; prior convay_private.vote_rounds%rowtype; electorate uuid[]; actor uuid:=auth.uid(); n integer:=1;begin
  perform convay_private.vote_request(p_request);mid:=convay_private.vote_scope(p_tenant,p_meeting,p_session,true,true);
  select * into m from convay_private.vote_motions where tenant_id=p_tenant and meeting_id=mid and session_id=p_session and motion_id=p_motion for update;
  if not found then raise exception 'Motion unavailable' using errcode='42501';end if;
  if not m.voting_required then raise exception 'Motion does not require voting' using errcode='23514';end if;
  select * into p from convay_private.approved_vote_policy_versions where tenant_id=p_tenant and policy_id=p_policy and version=p_version for share;
  if not found then raise exception 'Approved versioned policy required' using errcode='42501';end if;
  select * into r from convay_private.vote_rounds where tenant_id=p_tenant and meeting_id=mid and session_id=p_session and opened_by=actor and open_request=p_request;
  if found then if (r.motion_id,r.policy_id,r.policy_version,r.prior_round,r.reopen_reason,r.vote_title,r.vote_notes) is distinct from (p_motion,p_policy,p_version,p_prior,p_reason,coalesce(nullif(p_vote_title,''),m.title),coalesce(p_vote_notes,'')) then raise exception 'Request already used' using errcode='23505';end if;return r.round_id;end if;
  if not convay_private.vote_agenda_quorum(p_tenant,mid,p_session,m.agenda_id) then raise exception 'Agenda quorum required' using errcode='42501';end if;
  if p.seconder_required and m.seconder is null then raise exception 'Seconding required by policy' using errcode='23514';end if;
  if p_prior is not null then
    select * into prior from convay_private.vote_rounds where tenant_id=p_tenant and motion_id=p_motion and round_id=p_prior and meeting_id=mid and session_id=p_session for update;
    if not found or prior.state<>'Closed' or not p.reopen_allowed or prior.policy_id<>p_policy or prior.policy_version<>p_version or nullif(btrim(p_reason),'') is null or exists(select 1 from convay_private.vote_rounds where tenant_id=p_tenant and motion_id=p_motion and round_number>prior.round_number) then raise exception 'Reopen not permitted by policy/history' using errcode='42501';end if;
    n:=prior.round_number+1;
  elsif p_reason is not null or exists(select 1 from convay_private.vote_rounds where tenant_id=p_tenant and motion_id=p_motion) then raise exception 'Motion already has vote history' using errcode='23514';end if;
  select array_agg(u.user_id order by u.user_id) into electorate from public.user_profiles u where convay_private.vote_eligible(p_tenant,mid,p_session,m.agenda_id,u.user_id);
  if coalesce(cardinality(electorate),0)<p.min_cast then raise exception 'Insufficient eligible electorate' using errcode='23514';end if;
  insert into convay_private.vote_rounds(tenant_id,motion_id,round_number,meeting_id,session_id,policy_id,policy_version,opened_by,open_request,prior_round,reopen_reason,electorate_count,vote_title,vote_notes)
  values(p_tenant,p_motion,n,mid,p_session,p_policy,p_version,actor,p_request,p_prior,p_reason,cardinality(electorate),coalesce(nullif(p_vote_title,''),m.title),coalesce(p_vote_notes,'')) returning * into r;
  insert into convay_private.vote_electorate(tenant_id,round_id,voter_id) select p_tenant,r.round_id,unnest(electorate);return r.round_id;
end$$;
create function convay_private.vote_cast(p_tenant uuid,p_meeting text,p_session text,p_round uuid,p_choice text,p_request text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare mid text; r convay_private.vote_rounds%rowtype; m convay_private.vote_motions%rowtype; p convay_private.approved_vote_policy_versions%rowtype; old convay_private.vote_participation%rowtype; actor uuid:=auth.uid();begin
  perform convay_private.vote_request(p_request);mid:=convay_private.vote_scope(p_tenant,p_meeting,p_session,false,false);
  if p_choice is null or p_choice not in ('For','Against','Abstain') then raise exception 'Invalid ballot choice' using errcode='22023';end if;
  select * into r from convay_private.vote_rounds where tenant_id=p_tenant and meeting_id=mid and session_id=p_session and round_id=p_round for update;
  if not found then raise exception 'Round unavailable' using errcode='42501';end if;
  select * into m from convay_private.vote_motions where tenant_id=p_tenant and motion_id=r.motion_id;
  select * into p from convay_private.approved_vote_policy_versions where tenant_id=p_tenant and policy_id=r.policy_id and version=r.policy_version;
  if not exists(select 1 from convay_private.vote_electorate where tenant_id=p_tenant and round_id=p_round and voter_id=actor) or not convay_private.vote_eligible(p_tenant,mid,p_session,m.agenda_id,actor) then raise exception 'Current voting eligibility required' using errcode='42501';end if;
  select * into old from convay_private.vote_participation where tenant_id=p_tenant and round_id=p_round and voter_id=actor;
  if found then
    if old.request_id<>p_request then raise exception 'Ballot already recorded' using errcode='23505';end if;
    -- Secret replay never confirms which choice was recorded, including a changed-choice retry.
    if p.method='Open' and not exists(select 1 from convay_private.vote_named_ballots where tenant_id=p_tenant and round_id=p_round and voter_id=actor and choice=p_choice) then raise exception 'Request already used' using errcode='23505';end if;
    return jsonb_build_object('roundId',p_round,'recorded',true,'replayed',true);
  end if;
  perform convay_private.vote_scope(p_tenant,p_meeting,p_session,false,true);
  if not convay_private.vote_agenda_quorum(p_tenant,mid,p_session,m.agenda_id) then raise exception 'Agenda quorum required' using errcode='42501';end if;
  if r.state<>'Open' then raise exception 'Round closed' using errcode='23514';end if;
  insert into convay_private.vote_participation values(p_tenant,p_round,actor,p_request);
  if p.method='Open' then insert into convay_private.vote_named_ballots(tenant_id,round_id,voter_id,choice) values(p_tenant,p_round,actor,p_choice);end if;
  update convay_private.vote_rounds set for_count=for_count+(p_choice='For')::int,against_count=against_count+(p_choice='Against')::int,abstain_count=abstain_count+(p_choice='Abstain')::int where tenant_id=p_tenant and round_id=p_round;
  return jsonb_build_object('roundId',p_round,'recorded',true,'replayed',false);
end$$;
create function convay_private.vote_close(p_tenant uuid,p_meeting text,p_session text,p_round uuid,p_request text) returns text
language plpgsql security definer set search_path='' as $$
declare mid text; r convay_private.vote_rounds%rowtype; p convay_private.approved_vote_policy_versions%rowtype; agenda text; total integer; base integer; passed boolean; actor uuid:=auth.uid();begin
  perform convay_private.vote_request(p_request);mid:=convay_private.vote_scope(p_tenant,p_meeting,p_session,true,false);
  select * into r from convay_private.vote_rounds where tenant_id=p_tenant and meeting_id=mid and session_id=p_session and round_id=p_round for update;
  if not found then raise exception 'Round unavailable' using errcode='42501';end if;
  if r.state='Closed' then if r.close_request=p_request and r.closed_by=actor then return r.outcome;end if;raise exception 'Round already closed' using errcode='23514';end if;
  perform convay_private.vote_scope(p_tenant,p_meeting,p_session,true,true);
  select * into p from convay_private.approved_vote_policy_versions where tenant_id=p_tenant and policy_id=r.policy_id and version=r.policy_version;
  select agenda_id into strict agenda from convay_private.vote_motions where tenant_id=p_tenant and motion_id=r.motion_id;
  if not convay_private.vote_agenda_quorum(p_tenant,mid,p_session,agenda) then raise exception 'Agenda quorum required' using errcode='42501';end if;
  -- A recusal recorded after a ballot must never silently contribute to an
  -- outcome. Reconciliation needs an approved policy; do not guess or alter
  -- a secret ballot. This applies even when other rechecks are disabled.
  if exists(select 1 from convay_private.vote_participation b join convay_private.vote_recusal_scope x
    on x.tenant_id=b.tenant_id and x.meeting_id=mid and x.session_id=p_session and x.agenda_id=agenda and x.voter_id=b.voter_id
    where b.tenant_id=p_tenant and b.round_id=p_round) then
    raise exception 'Recorded ballot requires recusal review' using errcode='42501';end if;
  if p.recheck_at_close then
    if exists(select 1 from convay_private.vote_participation b where b.tenant_id=p_tenant and b.round_id=p_round and not convay_private.vote_eligible(p_tenant,mid,p_session,agenda,b.voter_id)) then raise exception 'Previously recorded voter no longer eligible; policy review required' using errcode='42501';end if;
  end if;
  total:=r.for_count+r.against_count+r.abstain_count;
  if total<p.min_cast or total<>(select count(*) from convay_private.vote_participation where tenant_id=p_tenant and round_id=p_round) then raise exception 'Ballot count not ready or reconciled' using errcode='23514';end if;
  base:=case p.basis when 'decisive' then r.for_count+r.against_count when 'cast' then total else r.electorate_count end;
  if base=0 then raise exception 'No valid policy denominator' using errcode='23514';end if;
  passed:=case p.comparison when 'gte' then r.for_count::bigint*p.denominator>=base::bigint*p.numerator else r.for_count::bigint*p.denominator>base::bigint*p.numerator end;
  update convay_private.vote_rounds set state='Closed',closed_by=actor,close_request=p_request,closed_at=clock_timestamp(),outcome=case when passed then 'Passed' else 'Rejected' end where tenant_id=p_tenant and round_id=p_round returning * into r;return r.outcome;
end$$;
create function convay_private.vote_read(p_tenant uuid,p_meeting text,p_session text,p_round uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare mid text; r convay_private.vote_rounds%rowtype; p convay_private.approved_vote_policy_versions%rowtype; result jsonb;begin
  mid:=convay_private.vote_scope(p_tenant,p_meeting,p_session,false,false);
  select * into r from convay_private.vote_rounds where tenant_id=p_tenant and meeting_id=mid and session_id=p_session and round_id=p_round;
  if not found then raise exception 'Round unavailable' using errcode='42501';end if;
  select * into p from convay_private.approved_vote_policy_versions where tenant_id=p_tenant and policy_id=r.policy_id and version=r.policy_version;
  result:=jsonb_build_object('roundId',p_round,'motionId',r.motion_id,'round',r.round_number,'state',r.state,'method',p.method,'policyId',p.policy_id,'policyVersion',p.version,'priorRound',r.prior_round,'reopenReason',r.reopen_reason,'voteTitle',r.vote_title,'voteNotes',r.vote_notes,'myRecorded',exists(select 1 from convay_private.vote_participation where tenant_id=p_tenant and round_id=p_round and voter_id=auth.uid()));
  if r.state='Closed' or (p.method='Open' and p.visible_live_tally) then result:=result||jsonb_build_object('for',r.for_count,'against',r.against_count,'abstain',r.abstain_count,'outcome',r.outcome);end if;
  if p.method='Open' and p.visible_named_ballots and (r.state='Closed' or p.visible_live_tally) then result:=result||jsonb_build_object('ballots',coalesce((select jsonb_agg(jsonb_build_object('voter',voter_id,'choice',choice) order by voter_id) from convay_private.vote_named_ballots where tenant_id=p_tenant and round_id=p_round),'[]'::jsonb));end if;
  return result;
end$$;
-- Do not expose private candidate via any browser, service-role or Data API.
do $$declare f record;begin for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='convay_private' and p.proname in ('vote_scope','vote_eligible','vote_request','vote_agenda_quorum','vote_recuse','vote_create_motion','vote_open','vote_cast','vote_close','vote_read') loop execute format('revoke all on function %s from public,anon,authenticated,service_role',f.sig);end loop;end$$;
-- Immutable policy versions and closed rounds. Administrative issuance is a
-- separate protected contract, not an inferred policy approval.
create function convay_private.vote_immutable_recusal_receipt() returns trigger language plpgsql set search_path='' as $$begin
 raise exception 'Recusal receipts are immutable' using errcode='42501';
end$$;
create trigger vote_recusal_receipt_immutable before update or delete on convay_private.vote_recusal_receipts for each row execute function convay_private.vote_immutable_recusal_receipt();
revoke all on function convay_private.vote_immutable_recusal_receipt() from public,anon,authenticated,service_role;

-- Authenticated session and archive projections for the staged gateway.
-- No secret participation, per-voter choice, or private request ID is exported.
create function convay_private.vote_workspace(p_tenant uuid,p_meeting text,p_session text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare mid text; m public.convay_entity_records%rowtype; actor uuid:=auth.uid(); motions jsonb; rounds jsonb; policies jsonb; eligible_agendas jsonb; recusals jsonb; quorum boolean; leader boolean; begin
 mid:=convay_private.vote_scope(p_tenant,p_meeting,p_session,false,false);
 select * into strict m from public.convay_entity_records where tenant_id=p_tenant and entity_key='bms.meetings' and coalesce(nullif(payload->>'meeting_id',''),record_id)=mid;
 leader:=convay_private.has_permission('mtg_start') and convay_private.is_meeting_leader(actor,m.payload,m.created_by);
 quorum:=exists(select 1 from convay_private.live_quorum_snapshots where tenant_id=p_tenant and meeting_id=mid and session_id=p_session and met=true)
  and exists(select 1 from convay_private.live_attendance_release_gate where singleton=true and enabled=true)
  and exists(select 1 from convay_private.live_attendance_company_gate where singleton=true and enabled=true)
  and exists(select 1 from convay_private.transactional_voting_gate where singleton=true and enabled=true)
  and exists(select 1 from public.convay_entity_records where tenant_id=p_tenant and entity_key='bms.liveSessions' and record_id=p_session and lower(payload->>'session_status')='active');
 -- Limit is explicit: never silently omit a round that might be open.
 if (select count(*) from convay_private.vote_rounds where tenant_id=p_tenant and meeting_id=mid and session_id=p_session)>500 or (select count(*) from convay_private.vote_motions where tenant_id=p_tenant and meeting_id=mid and session_id=p_session)>500 then raise exception 'Voting workspace requires history pagination' using errcode='54000';end if;
 select coalesce(jsonb_agg(jsonb_build_object('motionId',x.motion_id,'agendaId',x.agenda_id,'title',x.title,'wording',x.wording,'proposerId',x.proposer,'seconderId',x.seconder,'notes',x.notes,'amendments',x.amendments,'votingRequired',x.voting_required,'createdAt',x.created_at) order by x.created_at,x.motion_id),'[]'::jsonb) into motions from convay_private.vote_motions x where x.tenant_id=p_tenant and x.meeting_id=mid and x.session_id=p_session;
 select coalesce(jsonb_agg(convay_private.vote_read(p_tenant,mid,p_session,r.round_id)||jsonb_build_object('canCast',quorum and r.state='Open' and exists(select 1 from convay_private.vote_electorate e where e.tenant_id=p_tenant and e.round_id=r.round_id and e.voter_id=actor) and convay_private.vote_eligible(p_tenant,mid,p_session,x.agenda_id,actor) and convay_private.vote_agenda_quorum(p_tenant,mid,p_session,x.agenda_id),'reopenAllowed',p.reopen_allowed) order by r.opened_at,r.round_id),'[]'::jsonb) into rounds
 from convay_private.vote_rounds r join convay_private.vote_motions x on x.tenant_id=r.tenant_id and x.motion_id=r.motion_id join convay_private.approved_vote_policy_versions p on p.tenant_id=r.tenant_id and p.policy_id=r.policy_id and p.version=r.policy_version where r.tenant_id=p_tenant and r.meeting_id=mid and r.session_id=p_session;
 select coalesce(jsonb_agg(jsonb_build_object('policyId',p.policy_id,'version',p.version,'method',p.method,'numerator',p.numerator,'denominator',p.denominator,'basis',p.basis,'comparison',p.comparison,'seconderRequired',p.seconder_required,'reopenAllowed',p.reopen_allowed) order by p.policy_id,p.version),'[]'::jsonb) into policies from convay_private.approved_vote_policy_versions p where p.tenant_id=p_tenant;
 select coalesce(jsonb_agg(distinct l.payload->>'agenda_id'),'[]'::jsonb) into eligible_agendas from public.convay_entity_records l where l.tenant_id=p_tenant and l.entity_key='bms.meetingAgendaLinks' and l.payload->>'meeting_id'=mid and nullif(l.payload->>'agenda_id','') is not null and convay_private.vote_eligible(p_tenant,mid,p_session,l.payload->>'agenda_id',actor) and convay_private.vote_agenda_quorum(p_tenant,mid,p_session,l.payload->>'agenda_id');
 if (select count(*) from convay_private.vote_recusal_scope x where x.tenant_id=p_tenant and x.meeting_id=mid and x.session_id=p_session)>5000 then raise exception 'Recusal workspace requires pagination' using errcode='54000';end if;
 select coalesce(jsonb_agg(jsonb_build_object('agendaId',x.agenda_id,'voterId',x.voter_id) order by x.agenda_id,x.voter_id),'[]'::jsonb) into recusals
 from convay_private.vote_recusal_scope x where x.tenant_id=p_tenant and x.meeting_id=mid and x.session_id=p_session;
 return jsonb_build_object('motions',motions,'rounds',rounds,'policies',policies,'recusals',recusals,'canManage',leader,'quorumMet',quorum,'eligibleAgendaIds',eligible_agendas);
end$$;
revoke all on function convay_private.vote_workspace(uuid,text,text) from public,anon,authenticated,service_role;

-- Read-only archive projection is independent of the current active session.
-- A meeting participant with current account/company/meeting-view permission
-- may see closed aggregates and versioned rules, never secret participation.
create function convay_private.vote_archive(p_tenant uuid,p_meeting text,p_session text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare m public.convay_entity_records%rowtype; sess public.convay_entity_records%rowtype; actor uuid:=auth.uid(); mid text; result jsonb; begin
 if actor is null or p_tenant is null or p_session is null or convay_private.tenant_member_active(p_tenant) is distinct from true or convay_private.has_permission('mtg_view') is distinct from true then raise exception 'Archive access denied' using errcode='42501';end if;
 perform 1 from convay_private.tenants where id=p_tenant and lifecycle_state='active' for share;
 if not found then raise exception 'Archive access denied' using errcode='42501';end if;
 perform 1 from convay_private.tenant_memberships where tenant_id=p_tenant and user_id=actor and membership_state='active' and revoked_at is null for share;
 if not found then raise exception 'Archive access denied' using errcode='42501';end if;
 perform 1 from public.user_profiles where user_id=actor and account_status='active' for share;
 if not found then raise exception 'Archive access denied' using errcode='42501';end if;
 begin
 select * into strict m from public.convay_entity_records x where x.tenant_id=p_tenant and x.entity_key='bms.meetings' and (x.record_id=p_meeting or x.payload->>'meeting_id'=p_meeting or x.payload->>'id'=p_meeting) for share;
 mid:=coalesce(nullif(m.payload->>'meeting_id',''),m.record_id);
 select * into strict sess from public.convay_entity_records x where x.tenant_id=p_tenant and x.entity_key='bms.liveSessions' and x.record_id=p_session and x.payload->>'id'=p_session and x.payload->>'meeting_id'=mid and lower(x.payload->>'session_status')='ended' for share;
 exception when no_data_found or too_many_rows then raise exception 'Archive scope unavailable' using errcode='42501';end;
 if (select count(*) from public.convay_entity_records x where x.tenant_id=p_tenant and x.entity_key='bms.meetingParticipantLinks' and x.payload->>'meeting_id'=mid and x.payload->>'user_id'=actor::text)<>1 then raise exception 'Archive access denied' using errcode='42501';end if;
 if exists(select 1 from convay_private.vote_rounds where tenant_id=p_tenant and meeting_id=mid and session_id=p_session and state<>'Closed') then raise exception 'Unresolved voting round' using errcode='23514';end if;
 select coalesce(jsonb_agg(jsonb_build_object('roundId',r.round_id,'motionId',r.motion_id,'agendaId',x.agenda_id,'title',x.title,'wording',x.wording,'round',r.round_number,'state',r.state,'method',p.method,'policyId',p.policy_id,'policyVersion',p.version,'numerator',p.numerator,'denominator',p.denominator,'basis',p.basis,'comparison',p.comparison,'priorRound',r.prior_round,'reopenReason',r.reopen_reason,'voteTitle',r.vote_title,'voteNotes',r.vote_notes,'for',r.for_count,'against',r.against_count,'abstain',r.abstain_count,'outcome',r.outcome,'closedAt',r.closed_at) || case when p.method='Open' and p.visible_named_ballots then jsonb_build_object('ballots',coalesce((select jsonb_agg(jsonb_build_object('voter',b.voter_id,'choice',b.choice) order by b.voter_id) from convay_private.vote_named_ballots b where b.tenant_id=p_tenant and b.round_id=r.round_id),'[]'::jsonb)) else '{}'::jsonb end order by r.opened_at,r.round_id),'[]'::jsonb) into result
 from convay_private.vote_rounds r join convay_private.vote_motions x on x.tenant_id=r.tenant_id and x.motion_id=r.motion_id join convay_private.approved_vote_policy_versions p on p.tenant_id=r.tenant_id and p.policy_id=r.policy_id and p.version=r.policy_version where r.tenant_id=p_tenant and r.meeting_id=mid and r.session_id=p_session and r.state='Closed';
 return jsonb_build_object('rounds',result);
end$$;
revoke all on function convay_private.vote_archive(uuid,text,text) from public,anon,authenticated,service_role;

-- The verified Edge actor and verified JWT session id must be derived from
-- trusted Auth verification. SQL rechecks that Auth session and current scope.
create function public.convay_vote_command_scoped(p_actor_id uuid,p_auth_session_id uuid,p_tenant_id uuid,p_meeting_id text,p_session_id text,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare action text; allowed text[]; required text[]; result jsonb; rid uuid;begin
 if p_actor_id is null or p_auth_session_id is null then raise exception 'Verified authentication required' using errcode='42501';end if;
 perform 1 from auth.sessions where id=p_auth_session_id and user_id=p_actor_id and (not_after is null or not_after>clock_timestamp()) for share;
 if not found then raise exception 'Authenticated session unavailable' using errcode='42501';end if;
 if jsonb_typeof(p_command) is distinct from 'object' then raise exception 'Invalid command' using errcode='22023';end if;
 action:=p_command->>'action';
 if action not in ('workspace','archive','read') then
  perform 1 from convay_private.transactional_voting_gate where singleton=true and enabled=true for share;
  if not found then raise exception 'Transactional voting not activated' using errcode='42501';end if;
 end if;
 -- The Edge preflight is not a substitute for command-boundary enforcement.
 -- The role executing this RPC must also meet the database logging contract.
 -- This cannot undo payload logging before execution; deployment must verify
 -- actual service/host log settings before accepting any secret ballots.
 if action='cast' and public.convay_vote_logging_preflight() is distinct from true then
  raise exception 'Voting privacy verification is unavailable' using errcode='42501';
 end if;
 case action
 when 'motion' then allowed:=array['action','agendaId','title','wording','seconderId','notes','requestId','amendments','votingRequired'];required:=array['action','agendaId','title','wording','requestId'];
 when 'recuse' then allowed:=array['action','agendaId','voterId','requestId'];required:=allowed;
 when 'open' then required:=array['action','motionId','policyId','policyVersion','requestId'];allowed:=required||array['voteTitle','voteNotes'];
 when 'cast' then allowed:=array['action','roundId','choice','requestId'];required:=allowed;
 when 'close' then allowed:=array['action','roundId','requestId'];required:=allowed;
 when 'reopen' then required:=array['action','motionId','policyId','policyVersion','requestId','priorRoundId','reason'];allowed:=required||array['voteTitle','voteNotes'];
 when 'read' then allowed:=array['action','roundId'];required:=allowed;
 when 'workspace' then allowed:=array['action'];required:=allowed;
 when 'archive' then allowed:=array['action'];required:=allowed;
 else raise exception 'Unsupported command' using errcode='22023';end case;
 if not (p_command ?& required) or exists(select 1 from jsonb_object_keys(p_command) k where not(k=any(allowed))) or exists(select 1 from unnest(required) k where p_command->k='null'::jsonb) then raise exception 'Unexpected or missing command fields' using errcode='22023';end if;
 if exists(select 1 from jsonb_each(p_command) x where (x.key='policyVersion' and jsonb_typeof(x.value)<>'number') or (x.key='votingRequired' and jsonb_typeof(x.value)<>'boolean') or (x.key not in ('policyVersion','votingRequired') and jsonb_typeof(x.value)<>'string' and not (x.key='seconderId' and jsonb_typeof(x.value)='null'))) then raise exception 'Invalid command field types' using errcode='22023';end if;
 perform pg_catalog.set_config('request.jwt.claim.sub',p_actor_id::text,true);
 case action
 when 'motion' then rid:=convay_private.vote_create_motion(p_tenant_id,p_meeting_id,p_session_id,p_command->>'agendaId',p_command->>'title',p_command->>'wording',(p_command->>'seconderId')::uuid,p_command->>'notes',p_command->>'requestId',coalesce(p_command->>'amendments',''),coalesce((p_command->>'votingRequired')::boolean,true));result:=jsonb_build_object('motionId',rid);
 when 'recuse' then result:=convay_private.vote_recuse(p_tenant_id,p_meeting_id,p_session_id,p_command->>'agendaId',(p_command->>'voterId')::uuid,p_command->>'requestId');
 when 'open' then rid:=convay_private.vote_open(p_tenant_id,p_meeting_id,p_session_id,(p_command->>'motionId')::uuid,p_command->>'policyId',(p_command->>'policyVersion')::integer,p_command->>'requestId',null,null,coalesce(p_command->>'voteTitle',''),coalesce(p_command->>'voteNotes',''));result:=jsonb_build_object('roundId',rid);
 when 'reopen' then rid:=convay_private.vote_open(p_tenant_id,p_meeting_id,p_session_id,(p_command->>'motionId')::uuid,p_command->>'policyId',(p_command->>'policyVersion')::integer,p_command->>'requestId',(p_command->>'priorRoundId')::uuid,p_command->>'reason',coalesce(p_command->>'voteTitle',''),coalesce(p_command->>'voteNotes',''));result:=jsonb_build_object('roundId',rid);
 when 'cast' then result:=convay_private.vote_cast(p_tenant_id,p_meeting_id,p_session_id,(p_command->>'roundId')::uuid,p_command->>'choice',p_command->>'requestId');
 when 'close' then result:=jsonb_build_object('roundId',(p_command->>'roundId')::uuid,'outcome',convay_private.vote_close(p_tenant_id,p_meeting_id,p_session_id,(p_command->>'roundId')::uuid,p_command->>'requestId'));
 when 'read' then result:=convay_private.vote_read(p_tenant_id,p_meeting_id,p_session_id,(p_command->>'roundId')::uuid);
 when 'workspace' then result:=convay_private.vote_workspace(p_tenant_id,p_meeting_id,p_session_id);
 when 'archive' then result:=convay_private.vote_archive(p_tenant_id,p_meeting_id,p_session_id);
 end case;
 return result||jsonb_build_object('tenantId',p_tenant_id,'meetingId',p_meeting_id,'sessionId',p_session_id);
end$$;
revoke all on function public.convay_vote_command_scoped(uuid,uuid,uuid,text,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.convay_vote_command_scoped(uuid,uuid,uuid,text,text,jsonb) to service_role;

COMMIT;
