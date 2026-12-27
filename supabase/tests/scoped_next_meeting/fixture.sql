-- Minimal disposable dependencies for the actual scoped submission migration.
-- Full Auth replay also tests the complete source schema without these stubs.
drop trigger test_existing_tenant_claim_guard on public.convay_entity_records;
create function convay_private.tenant_member_active(t uuid) returns boolean
language sql stable as $$
 select exists(select 1 from convay_private.test_members where actor_id=auth.uid() and tenant_id=t and active)
$$;
create function convay_private.registry_authorized(e text,a text) returns boolean
language sql stable as $$
 select exists(select 1 from convay_private.test_members where actor_id=auth.uid() and active
  and case a when 'read' then can_view when 'create' then can_create when 'update' then can_create else false end)
$$;
create table convay_private.meeting_submission_receipts(
 actor_id uuid,request_id uuid,tenant_id uuid,batch_hash text,primary key(actor_id,request_id)
);
create function public.convay_read_meeting_submission_batch(p_request_id uuid) returns jsonb
language sql as $$
 select jsonb_build_object('state','committed','tenant_id',tenant_id,'batch_size',1)
 from convay_private.meeting_submission_receipts where actor_id=auth.uid() and request_id=p_request_id
$$;
create function convay_private.test_record_submission() returns trigger
language plpgsql as $$
declare c jsonb:=nullif(current_setting('convay.submission_context',true),'')::jsonb;
begin
 if c is not null then
  insert into convay_private.meeting_submission_receipts values
   (auth.uid(),(c->>'request_id')::uuid,new.tenant_id,c->>'batch_hash');
 end if;
 return new;
end $$;
create trigger test_record_submission after insert on public.convay_entity_records
 for each row execute function convay_private.test_record_submission();
create function convay_private.studio_user_has_grant(uuid,uuid,text) returns boolean
language sql immutable as $$select false$$;
create function convay_private.studio_tenant_enabled(uuid) returns boolean
language sql immutable as $$select false$$;
