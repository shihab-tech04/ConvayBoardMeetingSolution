-- SQL-01 candidate; deploy only after recovery and acceptance gates.
create table convay_private.meeting_submission_receipts (
 actor_id uuid not null, request_id uuid not null, tenant_id uuid,
 record_id text not null check (length(record_id) between 1 and 180),
 record_created_at timestamptz not null,
 operation text not null check (operation in ('create','update')),
 recorded_at timestamptz not null default pg_catalog.clock_timestamp(),
 primary key(actor_id,request_id)
);
alter table convay_private.meeting_submission_receipts enable row level security;
revoke all on convay_private.meeting_submission_receipts from public,anon,authenticated;
grant select on convay_private.meeting_submission_receipts to authenticated;
create policy meeting_submission_receipt_actor_read on convay_private.meeting_submission_receipts
for select to authenticated using (
 actor_id=(select auth.uid()) and convay_private.registry_authorized('bms.meetings','read')
 and ((tenant_id is null and convay_private.legacy_unscoped_authorized())
 or convay_private.tenant_member_active(tenant_id))
);
-- Canonical meeting write and receipt are in the same transaction.
create function convay_private.record_meeting_submission_request()
returns trigger language plpgsql security definer set search_path='' as $$
declare
 v_actor uuid:=auth.uid();
 v_request_text text:=new.payload->>'request_id';
begin
 if new.entity_key<>'bms.meetings' then return new; end if;
 if tg_op='UPDATE' then
  if v_request_text is not distinct from old.payload->>'request_id' then return new; end if;
 end if;
 if v_request_text is null then return new; end if;
 if v_actor is null then raise exception 'Authenticated meeting request required' using errcode='42501'; end if;
 if v_request_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
  raise exception 'Invalid meeting request ID' using errcode='22023';
 end if;
 if not ((new.tenant_id is null and convay_private.legacy_unscoped_authorized())
 or convay_private.tenant_member_active(new.tenant_id)) then
  raise exception 'Meeting request scope denied' using errcode='42501';
 end if;
 insert into convay_private.meeting_submission_receipts(actor_id,request_id,tenant_id,record_id,record_created_at,operation)
 values(v_actor,v_request_text::uuid,new.tenant_id,new.record_id,new.created_at,
 case when tg_op='INSERT' then 'create' else 'update' end)
 on conflict(actor_id,request_id) do nothing;
 if not found then raise exception 'Meeting request already committed; recover its original record' using errcode='23505'; end if;
 return new;
end $$;
revoke all on function convay_private.record_meeting_submission_request() from public,anon,authenticated;
create trigger convay_z9_meeting_submission_receipt
after insert or update of payload on public.convay_entity_records
for each row when(new.entity_key='bms.meetings')
execute function convay_private.record_meeting_submission_request();
-- Read-only recovery: canonical row RLS remains authoritative.
create function public.convay_read_meeting_submission(p_request_id uuid)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
 v_actor uuid:=auth.uid();
 v_receipt convay_private.meeting_submission_receipts%rowtype;
begin
 if v_actor is null or not convay_private.registry_authorized('bms.meetings','read') then
  raise exception 'Meeting read permission required' using errcode='42501';
 end if;
 if p_request_id is null then raise exception 'Request ID required' using errcode='22023'; end if;
 select * into v_receipt from convay_private.meeting_submission_receipts
 where actor_id=v_actor and request_id=p_request_id;
 if not found then return pg_catalog.jsonb_build_object('request_id',p_request_id,'state','not_found'); end if;
 if not exists(select 1 from public.convay_entity_records r where r.entity_key='bms.meetings'
 and r.record_id=v_receipt.record_id and r.created_at=v_receipt.record_created_at
 and r.tenant_id is not distinct from v_receipt.tenant_id) then
  return pg_catalog.jsonb_build_object('request_id',p_request_id,'state','unavailable');
 end if;
 return pg_catalog.jsonb_build_object('request_id',p_request_id,'state','committed',
 'record_id',v_receipt.record_id,'tenant_id',v_receipt.tenant_id,'operation',v_receipt.operation,
 'recorded_at',v_receipt.recorded_at);
end $$;
revoke all on function public.convay_read_meeting_submission(uuid) from public,anon,authenticated;
grant execute on function public.convay_read_meeting_submission(uuid) to authenticated;
-- Duplicate creation safeguard, not exact-batch replay. Existing clients
-- without request IDs remain compatible. Frontend must recover the original
-- record and verify children; same-record unchanged-request updates remain legacy writes.
