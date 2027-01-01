-- TEN-03 / TEN-08: a revoked, suspended, provisioning or offboarded company
-- membership must never be reinterpreted as permission to use legacy data.
-- The retained membership row is the authoritative evidence of company scope.
-- Preserve existing never-enrolled legacy actors and platform Super Admin
-- access. Do not assign legacy records, rewrite IDs or change feature grants.
begin;

create or replace function convay_private.legacy_unscoped_authorized()
returns boolean
language sql stable security definer set search_path to ''
as $fn$
  select coalesce((
    select p.account_role='super_admin'
      or not exists (
        select 1
        from convay_private.tenant_memberships m
        where m.user_id=p.user_id
      )
    from public.user_profiles p
    where p.user_id=(select auth.uid())
      and p.account_status='active'
  ),false);
$fn$;

revoke all on function convay_private.legacy_unscoped_authorized()
  from public,anon,authenticated;
grant execute on function convay_private.legacy_unscoped_authorized()
  to authenticated;
comment on function convay_private.legacy_unscoped_authorized() is
  'Tenant membership history is never a legacy-workspace grant. Existing active never-enrolled legacy actors and platform Super Admin retain their prior feature-scoped access.';

commit;
