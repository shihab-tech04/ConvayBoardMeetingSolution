-- Reconcile Quick Meeting media even when no host page is open.
-- The existing pg_cron / pg_net / Vault and Quick Meeting Edge function are reused.
-- The outbound job stays idle until the project origin is configured in Vault.
alter table public.convay_quick_meetings
  add column provider_cleanup_pending boolean not null default false,
  add column provider_checked_at timestamptz;

create index convay_quick_provider_check_idx
  on public.convay_quick_meetings(provider_checked_at nulls first);

-- Bind a minted provider identity to its current link before it can connect.
create table public.convay_quick_meeting_admissions (
  meeting_id uuid not null references public.convay_quick_meetings(id) on delete cascade,
  livekit_identity text not null check (livekit_identity ~ '^(qh|qg)-[0-9a-f]{48}$'),
  participant_kind text not null check (participant_kind in ('host','guest')),
  user_id uuid,
  share_link_id uuid references public.convay_quick_meeting_links(id) on delete cascade,
  expires_at timestamptz not null,
  primary key (meeting_id, livekit_identity)
);
alter table public.convay_quick_meeting_admissions enable row level security;
revoke all on public.convay_quick_meeting_admissions from public, anon, authenticated;
grant all on public.convay_quick_meeting_admissions to service_role;
create index convay_quick_admissions_expiry_idx on public.convay_quick_meeting_admissions(expires_at);

create function public.convay_reserve_quick_admission(
  p_meeting_id uuid, p_identity text, p_kind text, p_user_id uuid, p_link_id uuid
) returns void language plpgsql security definer set search_path = '' as $$
declare m public.convay_quick_meetings%rowtype; link_expiry timestamptz;
begin
  select * into m from public.convay_quick_meetings where id=p_meeting_id for update;
  if not found or m.status <> 'active' or m.expires_at <= clock_timestamp()
     or not public.convay_quick_meeting_scope_valid(p_meeting_id) then
    raise exception 'Quick meeting is unavailable';
  end if;
  if p_identity is null or p_kind is null or p_kind not in ('host','guest')
     or p_identity !~ '^(qh|qg)-[0-9a-f]{48}$' then raise exception 'Invalid admission'; end if;
  if p_kind='host' then
    if p_user_id is distinct from m.owner_id or p_link_id is not null or p_identity not like 'qh-%' then
      raise exception 'Invalid host admission';
    end if;
    link_expiry := m.expires_at;
  else
    if p_user_id is not null or p_identity not like 'qg-%' then raise exception 'Invalid guest admission'; end if;
    select expires_at into link_expiry from public.convay_quick_meeting_links
      where id=p_link_id and meeting_id=p_meeting_id and revoked_at is null and expires_at>clock_timestamp();
    if not found or exists(select 1 from public.convay_quick_meeting_removed_guests
      where meeting_id=p_meeting_id and livekit_identity=p_identity) then raise exception 'Guest admission revoked'; end if;
    if m.admission_locked and not exists(select 1 from public.convay_quick_meeting_attendance
      where meeting_id=p_meeting_id and livekit_identity=p_identity and participant_kind='guest'
        and share_link_id=p_link_id) then raise exception 'New guest admission is paused'; end if;
  end if;
  insert into public.convay_quick_meeting_admissions(meeting_id,livekit_identity,participant_kind,user_id,share_link_id,expires_at)
    values(p_meeting_id,p_identity,p_kind,p_user_id,p_link_id,least(m.expires_at,link_expiry,clock_timestamp()+interval '120 seconds'))
    on conflict(meeting_id,livekit_identity) do update set expires_at=excluded.expires_at
    where public.convay_quick_meeting_admissions.participant_kind=excluded.participant_kind
      and public.convay_quick_meeting_admissions.user_id is not distinct from excluded.user_id
      and public.convay_quick_meeting_admissions.share_link_id is not distinct from excluded.share_link_id;
  if not found then raise exception 'Admission identity does not match'; end if;
end $$;
revoke all on function public.convay_reserve_quick_admission(uuid,text,text,uuid,uuid) from public, anon, authenticated;
grant execute on function public.convay_reserve_quick_admission(uuid,text,text,uuid,uuid) to service_role;

create function public.convay_quick_mark_cleanup_pending()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.status <> 'ended' and new.status = 'ended' then
    new.provider_cleanup_pending := true;
    new.provider_checked_at := null;
  end if;
  return new;
end $$;
revoke all on function public.convay_quick_mark_cleanup_pending() from public, anon, authenticated;
grant execute on function public.convay_quick_mark_cleanup_pending() to service_role;
create trigger convay_quick_mark_cleanup_pending
  before update of status on public.convay_quick_meetings
  for each row execute function public.convay_quick_mark_cleanup_pending();

-- Only the Edge service role can validate the private scheduler credential.
create function public.convay_quick_cleanup_authorized(p_key text)
returns boolean language sql security definer set search_path = '' as $$
  select coalesce(length(p_key) = 72 and exists (
    select 1 from vault.decrypted_secrets s
    where s.name = 'convay_quick_cleanup_key' and s.decrypted_secret = p_key
  ), false);
$$;
revoke all on function public.convay_quick_cleanup_authorized(text) from public, anon, authenticated;
grant execute on function public.convay_quick_cleanup_authorized(text) to service_role;

-- Generate the scheduler credential inside Vault. It never enters the source tree.
do $$ begin
  if not exists (select 1 from vault.decrypted_secrets where name = 'convay_quick_cleanup_key') then
    perform vault.create_secret(gen_random_uuid()::text || gen_random_uuid()::text, 'convay_quick_cleanup_key');
  end if;
end $$;

create function convay_private.quick_meeting_cleanup_tick()
returns void language plpgsql security definer set search_path = '' as $$
declare v_key text; v_origin text;
begin
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'convay_quick_cleanup_key' limit 1;
  select decrypted_secret into v_origin from vault.decrypted_secrets where name = 'convay_quick_cleanup_origin' limit 1;
  if v_key is null or length(v_key) <> 72 or v_origin is null
     or v_origin !~ '^https://[a-z0-9]{20}\.supabase\.co$' then return; end if;
  -- No provider request is needed if there are no Quick Meetings to reconcile.
  if not exists (select 1 from public.convay_quick_meetings
    where status = 'active' or provider_cleanup_pending
       or (status = 'ended' and ended_at > now() - interval '11 minutes')) then return; end if;
  perform net.http_post(
    url := v_origin || '/functions/v1/convay-quick-meeting',
    body := '{"action":"cleanup-tick"}'::jsonb,
    headers := jsonb_build_object('Content-Type','application/json','x-convay-quick-cleanup-key',v_key),
    timeout_milliseconds := 120000
  );
end $$;
revoke all on function convay_private.quick_meeting_cleanup_tick() from public, anon, authenticated, service_role;
select cron.schedule('convay-quick-meeting-cleanup', '* * * * *', 'select convay_private.quick_meeting_cleanup_tick()');
