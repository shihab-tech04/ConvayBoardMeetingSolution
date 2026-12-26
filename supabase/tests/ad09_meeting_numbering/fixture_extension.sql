-- Only for the isolated PostgreSQL fixture based on mt26_next_meeting/fixture.sql.
ALTER TABLE convay_private.tenants ADD COLUMN display_name text NOT NULL DEFAULT 'Fixture company';
INSERT INTO convay_private.tenant_memberships
  VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','44444444-4444-4444-8444-444444444444','active',NULL,1);
CREATE OR REPLACE FUNCTION convay_private.has_permission(permission_code text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS (SELECT 1 FROM public.user_profiles
    WHERE user_id=auth.uid() AND account_role='super_admin' AND account_status='active')
$$;
