-- Only for disposable SQL contract testing.
CREATE TABLE auth.users(id uuid PRIMARY KEY);
INSERT INTO auth.users SELECT user_id FROM public.user_profiles;
UPDATE public.user_profiles SET account_role='super_admin' WHERE user_id='00000000-0000-0000-0000-000000000001';
INSERT INTO convay_private.actor_permissions
 SELECT '00000000-0000-0000-0000-000000000001',p FROM unnest(ARRAY[
 'admin_templates','min_create','res_create','doc_upload','mtg_view']) p ON CONFLICT DO NOTHING;
