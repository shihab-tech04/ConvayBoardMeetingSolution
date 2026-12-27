create trigger test_scoped_tenant_guard before insert or update on public.convay_entity_records
 for each row execute function convay_private.deny_unactivated_tenant_claim();
