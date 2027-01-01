-- TEN-03/TEN-08/QM-01: complete the shared legacy revocation boundary for
-- privileged lifecycle mutations, assigned participants, notification targets
-- and actual Quick Meeting admission. The same UI/room architecture remains.
-- First migration establishes the updated actor predicate; existing role and
-- lifecycle conditions, service-only Quick RPC grants and legacy data remain.
begin;

CREATE OR REPLACE FUNCTION convay_private.guard_scoped_meeting_actor()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF OLD.entity_key='bms.meetings' AND auth.uid() IS NOT NULL AND
    (CASE WHEN OLD.tenant_id IS NULL THEN convay_private.legacy_unscoped_authorized()
      ELSE convay_private.tenant_member_active(OLD.tenant_id) END) IS NOT TRUE THEN
  RAISE EXCEPTION 'Meeting workspace access denied' USING errcode='42501'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION convay_private.guard_scoped_meeting_actor() FROM public,anon,authenticated,service_role;
DROP TRIGGER convay_a0b_scoped_meeting_actor ON public.convay_entity_records;
CREATE TRIGGER convay_a0b_scoped_meeting_actor
 BEFORE UPDATE OR DELETE ON public.convay_entity_records
 FOR EACH ROW WHEN (OLD.entity_key='bms.meetings')
 EXECUTE FUNCTION convay_private.guard_scoped_meeting_actor();

CREATE OR REPLACE FUNCTION convay_private.premeeting_member(p_tenant uuid,p_user uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF p_tenant IS NULL THEN
   PERFORM 1 FROM public.user_profiles p WHERE p.user_id=p_user AND p.account_status='active'
     AND (p.account_role='super_admin' OR NOT EXISTS(SELECT 1 FROM convay_private.tenant_memberships m
       WHERE m.user_id=p_user)) FOR SHARE NOWAIT;
 ELSE
   PERFORM 1 FROM convay_private.tenant_memberships m JOIN public.user_profiles p ON p.user_id=m.user_id
     JOIN convay_private.tenants t ON t.id=m.tenant_id
     WHERE m.tenant_id=p_tenant AND m.user_id=p_user AND m.membership_state='active'
       AND m.revoked_at IS NULL AND m.revision>0 AND p.account_status='active' AND t.lifecycle_state='active'
     FOR SHARE OF m,p,t NOWAIT;
 END IF;
 IF NOT FOUND THEN RAISE EXCEPTION 'Participant unavailable' USING ERRCODE='42501'; END IF;
END $$;
REVOKE ALL ON FUNCTION convay_private.premeeting_member(uuid,uuid) FROM public,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.notification_rule_recipient_allowed(t uuid,u uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(
  SELECT 1 FROM public.user_profiles p WHERE p.user_id=u AND p.account_status='active'
   AND (p.account_role='super_admin' OR EXISTS(
    SELECT 1 FROM public.convay_user_roles ur JOIN public.convay_roles r ON r.id=ur.role_id
     JOIN public.convay_role_permissions rp ON rp.role_id=r.id
     JOIN public.convay_permissions cp ON cp.id=rp.permission_id
    WHERE ur.user_id=u AND r.status='Active' AND cp.id='mtg_view' AND cp.status='Active'))
   AND (CASE WHEN t IS NULL THEN p.account_role='super_admin' OR NOT EXISTS(
     SELECT 1 FROM convay_private.tenant_memberships m WHERE m.user_id=u)
    ELSE EXISTS(SELECT 1 FROM convay_private.tenant_memberships m JOIN convay_private.tenants w ON w.id=m.tenant_id
     WHERE m.tenant_id=t AND m.user_id=u AND m.membership_state='active' AND m.revoked_at IS NULL
      AND m.revision>0 AND w.lifecycle_state='active') END)
 )
$$;
REVOKE ALL ON FUNCTION convay_private.notification_rule_recipient_allowed(uuid,uuid) FROM public,anon,authenticated,service_role;

create or replace function public.convay_quick_host_scope(p_owner_id uuid)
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
    -- A current zero-membership count is not proof of a legacy account.
    if exists (select 1 from convay_private.tenant_memberships m where m.user_id=p_owner_id)
      and not exists (select 1 from public.user_profiles p where p.user_id=p_owner_id
        and p.account_role='super_admin' and p.account_status='active') then
      return jsonb_build_object('allowed',false,'tenant_id',null);
    end if;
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
REVOKE ALL ON FUNCTION public.convay_quick_host_scope(uuid) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_quick_host_scope(uuid) TO service_role;

commit;
