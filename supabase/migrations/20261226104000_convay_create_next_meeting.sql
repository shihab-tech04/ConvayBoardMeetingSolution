-- MT-26: create a separate Draft from an authorized Completed meeting.
-- Existing meetings and their child records are not copied or modified.
-- The request receipt and new meeting are committed in one transaction.

create table convay_private.next_meeting_receipts (
  actor_id uuid not null,
  request_id text not null check (length(request_id) between 1 and 180),
  tenant_id uuid,
  source_meeting_id text not null,
  source_revision bigint not null check (source_revision > 0),
  next_meeting_id text not null unique,
  requested_values jsonb not null check (jsonb_typeof(requested_values) = 'object'),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  primary key (actor_id, request_id)
);
alter table convay_private.next_meeting_receipts enable row level security;
revoke all on convay_private.next_meeting_receipts from public, anon, authenticated, service_role;

-- A receipt is a durable source identity, not editable client metadata.
create function convay_private.guard_next_meeting_provenance()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  receipt convay_private.next_meeting_receipts%rowtype;
begin
  if tg_op = 'UPDATE' and old.entity_key = 'bms.meetings' then
    select * into receipt from convay_private.next_meeting_receipts
      where next_meeting_id = old.record_id;
    if found then
      if new.entity_key is distinct from old.entity_key
        or new.record_id is distinct from old.record_id
        or new.tenant_id is distinct from receipt.tenant_id
        or new.payload->>'id' is distinct from receipt.next_meeting_id
        or new.payload->>'meeting_id' is distinct from receipt.next_meeting_id
        or new.payload->>'source_meeting_id' is distinct from receipt.source_meeting_id then
        raise exception 'Next meeting provenance is immutable' using errcode = '42501';
      end if;
    elsif old.payload ? 'source_meeting_id' then
      -- Preserve previously existing legacy source links without adopting them.
      if new.payload->'source_meeting_id' is distinct from old.payload->'source_meeting_id' then
        raise exception 'Legacy meeting provenance is immutable' using errcode = '42501';
      end if;
    elsif new.entity_key = 'bms.meetings' and new.payload ? 'source_meeting_id' then
      raise exception 'Next meeting provenance requires an authorized receipt' using errcode = '42501';
    end if;
  elsif tg_op = 'INSERT' and new.entity_key = 'bms.meetings'
      and new.payload ? 'source_meeting_id' then
    if not exists (
      select 1 from convay_private.next_meeting_receipts r
      where r.next_meeting_id = new.record_id
        and r.source_meeting_id = new.payload->>'source_meeting_id'
        and r.tenant_id is not distinct from new.tenant_id
        and new.payload->>'meeting_id' = new.record_id
    ) then
      raise exception 'Next meeting provenance requires an authorized receipt' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
revoke all on function convay_private.guard_next_meeting_provenance() from public, anon, authenticated, service_role;
create trigger convay_next_meeting_provenance
before insert or update of entity_key, record_id, tenant_id, payload
on public.convay_entity_records
for each row execute function convay_private.guard_next_meeting_provenance();

create function convay_private.create_next_meeting(
  p_source_meeting_id text,
  p_expected_source_revision bigint,
  p_request_id text,
  p_next_values jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  source public.convay_entity_records%rowtype;
  prior convay_private.next_meeting_receipts%rowtype;
  target public.convay_entity_records%rowtype;
  permitted constant text[] := array[
    'meeting_title','committee','meeting_type','meeting_date','start_time','end_time',
    'time_zone','mode','language','confidentiality','purpose'
  ];
  required constant text[] := array[
    'meeting_title','committee','meeting_type','meeting_date','start_time','end_time',
    'time_zone','mode'
  ];
  k text;
  v jsonb;
  normalized jsonb := '{}'::jsonb;
  meeting_day date;
  new_id text;
begin
  if actor is null then
    raise exception 'Meeting access denied' using errcode = '42501';
  end if;
  if p_source_meeting_id is null or p_source_meeting_id <> btrim(p_source_meeting_id)
    or length(p_source_meeting_id) not between 1 and 180
    or p_request_id is null or p_request_id <> btrim(p_request_id)
    or length(p_request_id) not between 1 and 180 or p_request_id ~ '[[:cntrl:]]'
    or p_expected_source_revision is null or p_expected_source_revision < 1
    or jsonb_typeof(p_next_values) is distinct from 'object' then
    raise exception 'Invalid next meeting request' using errcode = '22023';
  end if;

  for k, v in select key, value from pg_catalog.jsonb_each(p_next_values) loop
    if not (k = any(permitted)) or jsonb_typeof(v) is distinct from 'string'
      or length(v #>> '{}') > 500 then
      raise exception 'Invalid next meeting value' using errcode = '22023';
    end if;
    normalized := normalized || pg_catalog.jsonb_build_object(k, btrim(v #>> '{}'));
  end loop;
  foreach k in array required loop
    if coalesce(normalized->>k, '') = '' then
      raise exception 'Required next meeting value missing' using errcode = '22023';
    end if;
  end loop;
  if normalized->>'meeting_date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or normalized->>'start_time' !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    or normalized->>'end_time' !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    or normalized->>'end_time' <= normalized->>'start_time'
    or normalized->>'time_zone' not in (
      'Asia/Dhaka (GMT+6)','UTC','Asia/Kolkata (GMT+5:30)',
      'Asia/Singapore (GMT+8)','Europe/London (GMT+0/+1)'
    )
    or normalized->>'mode' not in ('Physical','Virtual','Hybrid') then
    raise exception 'Invalid next meeting schedule' using errcode = '22023';
  end if;
  begin
    meeting_day := (normalized->>'meeting_date')::date;
  exception when invalid_datetime_format or datetime_field_overflow then
    raise exception 'Invalid next meeting date' using errcode = '22023';
  end;
  if pg_catalog.to_char(meeting_day, 'YYYY-MM-DD') <> normalized->>'meeting_date' then
    raise exception 'Invalid next meeting date' using errcode = '22023';
  end if;

  -- Serialize retries of the same actor/request while allowing a different
  -- request to create a second independently identified meeting.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('convay-mt26:' || actor::text || ':' || p_request_id, 0)
  );
  select * into source from public.convay_entity_records
    where entity_key = 'bms.meetings' and record_id = p_source_meeting_id;
  if not found or source.payload->>'id' is distinct from p_source_meeting_id
    or source.payload->>'meeting_id' is distinct from p_source_meeting_id then
    raise exception 'Meeting access denied' using errcode = '42501';
  end if;
  -- This existing helper checks the current actor, active profile, permissions,
  -- workspace membership and locks the relevant scope against revocation.
  begin
    perform convay_private.premeeting_actor(source.tenant_id, 'mtg_view');
    perform convay_private.premeeting_actor(source.tenant_id, 'mtg_create');
  exception when insufficient_privilege then
    raise exception 'Meeting access denied' using errcode = '42501';
  end;
  select * into source from public.convay_entity_records
    where entity_key = 'bms.meetings' and record_id = p_source_meeting_id
    for share;
  if not found then
    raise exception 'Meeting access denied' using errcode = '42501';
  end if;
  -- Recheck after locking in case the source was moved between workspaces.
  begin
    perform convay_private.premeeting_actor(source.tenant_id, 'mtg_view');
    perform convay_private.premeeting_actor(source.tenant_id, 'mtg_create');
  exception when insufficient_privilege then
    raise exception 'Meeting access denied' using errcode = '42501';
  end;

  select * into prior from convay_private.next_meeting_receipts
    where actor_id = actor and request_id = p_request_id;
  if found then
    if prior.source_meeting_id is distinct from p_source_meeting_id
      or prior.source_revision is distinct from p_expected_source_revision
      or prior.tenant_id is distinct from source.tenant_id
      or prior.requested_values is distinct from normalized then
      raise exception 'Request already used for different meeting details' using errcode = '23505';
    end if;
    select * into target from public.convay_entity_records
      where entity_key = 'bms.meetings' and record_id = prior.next_meeting_id;
    if not found or target.tenant_id is distinct from prior.tenant_id
      or target.payload->>'id' is distinct from prior.next_meeting_id
      or target.payload->>'meeting_id' is distinct from prior.next_meeting_id
      or target.payload->>'source_meeting_id' is distinct from prior.source_meeting_id then
      raise exception 'Previously created next meeting is unavailable' using errcode = '55000';
    end if;
    return pg_catalog.jsonb_build_object(
      'source_meeting_id', prior.source_meeting_id, 'new_meeting_id', prior.next_meeting_id,
      'request_id', prior.request_id, 'outcome', 'already_created'
    );
  end if;
  if source.revision is distinct from p_expected_source_revision then
    raise exception 'Source meeting revision changed' using errcode = '40001';
  end if;
  if coalesce(source.payload->>'approval_status', source.payload->>'status', '') <> 'Completed' then
    raise exception 'Completed source meeting required' using errcode = '23514';
  end if;

  new_id := 'MTG-' || pg_catalog.gen_random_uuid()::text;
  insert into convay_private.next_meeting_receipts(
    actor_id, request_id, tenant_id, source_meeting_id, source_revision, next_meeting_id, requested_values
  ) values (
    actor, p_request_id, source.tenant_id, p_source_meeting_id, source.revision, new_id, normalized
  );
  insert into public.convay_entity_records(entity_key, record_id, tenant_id, payload)
  values ('bms.meetings', new_id, source.tenant_id,
    normalized || pg_catalog.jsonb_build_object(
      'id', new_id, 'meeting_id', new_id, 'source_meeting_id', p_source_meeting_id,
      'approval_status', 'Draft', 'status', 'Draft'
    )
  );
  return pg_catalog.jsonb_build_object(
    'source_meeting_id', p_source_meeting_id, 'new_meeting_id', new_id,
    'request_id', p_request_id, 'outcome', 'created'
  );
end $$;
revoke all on function convay_private.create_next_meeting(text,bigint,text,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function convay_private.create_next_meeting(text,bigint,text,jsonb) to authenticated;

create function public.convay_create_next_meeting(
  p_source_meeting_id text,
  p_expected_source_revision bigint,
  p_request_id text,
  p_next_values jsonb
) returns jsonb language sql security invoker set search_path = '' as $$
  select convay_private.create_next_meeting(
    p_source_meeting_id, p_expected_source_revision, p_request_id, p_next_values
  )
$$;
revoke all on function public.convay_create_next_meeting(text,bigint,text,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.convay_create_next_meeting(text,bigint,text,jsonb) to authenticated;
