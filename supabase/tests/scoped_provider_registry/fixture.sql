ALTER ROLE service_role BYPASSRLS;
GRANT USAGE ON SCHEMA public,convay_private,auth TO authenticated,service_role;
UPDATE public.user_profiles SET account_role='super_admin'
 WHERE user_id='00000000-0000-0000-0000-000000000001';
