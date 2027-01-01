-- Exact source functions extracted from their immutable historical migrations.
-- Disposable fixtures for dependencies only; original ACLs are reproduced.
create role service_role nologin;
grant usage on schema auth,convay_private to service_role;
create table auth.users(id uuid primary key,email_confirmed_at timestamptz);
insert into auth.users select user_id,now() from public.user_profiles;
create function convay_private.has_permission(p text) returns boolean language sql stable set search_path='' as $$
 select p='mtg_create' and exists(select 1 from public.user_profiles u where u.user_id=auth.uid() and u.account_status='active')
$$;
create table public.convay_user_roles(user_id uuid,role_id text);
create table public.convay_roles(id text,status text);
create table public.convay_role_permissions(role_id text,permission_id text);
create table public.convay_permissions(id text,status text);
insert into public.convay_roles values('fixture','Active');
insert into public.convay_permissions values('mtg_view','Active');
insert into public.convay_role_permissions values('fixture','mtg_view');
insert into public.convay_user_roles select user_id,'fixture' from public.user_profiles;
CREATE FUNCTION convay_private.guard_scoped_meeting_actor()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF OLD.entity_key='bms.meetings' AND OLD.tenant_id IS NOT NULL
  AND auth.uid() IS NOT NULL AND convay_private.tenant_member_active(OLD.tenant_id) IS NOT TRUE THEN
  RAISE EXCEPTION 'Meeting company access denied' USING errcode='42501'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION convay_private.premeeting_member(p_tenant uuid,p_user uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF p_tenant IS NULL THEN
   PERFORM 1 FROM public.user_profiles p WHERE p.user_id=p_user AND p.account_status='active'
     AND (p.account_role='super_admin' OR NOT EXISTS(SELECT 1 FROM convay_private.tenant_memberships m
       JOIN convay_private.tenants t ON t.id=m.tenant_id WHERE m.user_id=p_user AND m.membership_state='active'
       AND m.revoked_at IS NULL AND t.lifecycle_state<>'offboarded')) FOR SHARE NOWAIT;
 ELSE
   PERFORM 1 FROM convay_private.tenant_memberships m JOIN public.user_profiles p ON p.user_id=m.user_id
     WHERE m.tenant_id=p_tenant AND m.user_id=p_user AND m.membership_state='active'
       AND m.revoked_at IS NULL AND m.revision>0 AND p.account_status='active'
     FOR SHARE OF m,p NOWAIT;
 END IF;
 IF NOT FOUND THEN RAISE EXCEPTION 'Participant unavailable' USING ERRCODE='42501'; END IF;
END $$;

CREATE FUNCTION convay_private.notification_rule_recipient_allowed(t uuid,u uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(
  SELECT 1 FROM public.user_profiles p WHERE p.user_id=u AND p.account_status='active'
   AND (p.account_role='super_admin' OR EXISTS(
    SELECT 1 FROM public.convay_user_roles ur JOIN public.convay_roles r ON r.id=ur.role_id
     JOIN public.convay_role_permissions rp ON rp.role_id=r.id
     JOIN public.convay_permissions cp ON cp.id=rp.permission_id
    WHERE ur.user_id=u AND r.status='Active' AND cp.id='mtg_view' AND cp.status='Active'))
   AND (CASE WHEN t IS NULL THEN p.account_role='super_admin' OR NOT EXISTS(
     SELECT 1 FROM convay_private.tenant_memberships m JOIN convay_private.tenants w ON w.id=m.tenant_id
     WHERE m.user_id=u AND m.membership_state='active' AND m.revoked_at IS NULL AND w.lifecycle_state<>'offboarded')
    ELSE EXISTS(SELECT 1 FROM convay_private.tenant_memberships m JOIN convay_private.tenants w ON w.id=m.tenant_id
     WHERE m.tenant_id=t AND m.user_id=u AND m.membership_state='active' AND m.revoked_at IS NULL
      AND m.revision>0 AND w.lifecycle_state='active') END)
 )
$$;

create function public.convay_quick_host_scope(p_owner_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_count integer;
  v_tenant uuid;
  v_lifecycle text;
  v_prior_sub text;
  v_permitted boolean;
begin
  if not exists (
    select 1 from auth.users u join public.user_profiles p on p.user_id=u.id
    where u.id=p_owner_id and u.email_confirmed_at is not null and p.account_status='active'
  ) then return jsonb_build_object('allowed',false,'tenant_id',null); end if;
  v_prior_sub := current_setting('request.jwt.claim.sub',true);
  perform pg_catalog.set_config('request.jwt.claim.sub',p_owner_id::text,true);
  v_permitted := convay_private.has_permission('mtg_create');
  perform pg_catalog.set_config('request.jwt.claim.sub',coalesce(v_prior_sub,''),true);
  if v_permitted is distinct from true then
    return jsonb_build_object('allowed',false,'tenant_id',null);
  end if;
  select count(*) into v_count
    from convay_private.tenant_memberships m join convay_private.tenants t on t.id=m.tenant_id
    where m.user_id=p_owner_id and m.membership_state='active' and m.revoked_at is null
      and t.lifecycle_state<>'offboarded';
  if v_count=0 then
    return jsonb_build_object('allowed',true,'tenant_id',null);
  end if;
  -- The current approved Quick Meeting UI does not contain a company selector.
  -- Never guess which of several memberships should own a private room.
  if v_count<>1 then return jsonb_build_object('allowed',false,'tenant_id',null); end if;
  select m.tenant_id,t.lifecycle_state into v_tenant,v_lifecycle
    from convay_private.tenant_memberships m join convay_private.tenants t on t.id=m.tenant_id
    where m.user_id=p_owner_id and m.membership_state='active' and m.revoked_at is null
      and t.lifecycle_state<>'offboarded' and m.revision>0;
  if v_tenant is null or v_lifecycle is distinct from 'active' then
    return jsonb_build_object('allowed',false,'tenant_id',null);
  end if;
  return jsonb_build_object('allowed',true,'tenant_id',v_tenant);
end $$;
REVOKE ALL ON FUNCTION convay_private.guard_scoped_meeting_actor(),convay_private.premeeting_member(uuid,uuid),
 convay_private.notification_rule_recipient_allowed(uuid,uuid) FROM public,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.convay_quick_host_scope(uuid) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_quick_host_scope(uuid) TO service_role;
CREATE TRIGGER convay_a0b_scoped_meeting_actor
 BEFORE UPDATE OR DELETE ON public.convay_entity_records
 FOR EACH ROW WHEN (OLD.entity_key='bms.meetings' AND OLD.tenant_id IS NOT NULL)
 EXECUTE FUNCTION convay_private.guard_scoped_meeting_actor();
-- Representative old SECURITY DEFINER lifecycle mutation. It bypasses RLS
-- by design, hence the original real row guard is the subject under test.
create function public.fixture_legacy_mutate_meeting() returns void language sql security definer set search_path='' as $$
 update public.convay_entity_records set payload=payload||'{"fixture_mutation":true}' where record_id='legacy-meeting';
$$;
revoke all on function public.fixture_legacy_mutate_meeting() from public,anon;
grant execute on function public.fixture_legacy_mutate_meeting() to authenticated;
