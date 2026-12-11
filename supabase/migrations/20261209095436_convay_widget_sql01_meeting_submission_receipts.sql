-- Exact hosted migration 20261209095436; source replay transaction wrapper only.
-- Scoped recovery PASS: 48275035398 (legacy write, real Auth, exact rollback, receipt preservation).
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
LOCK TABLE public.convay_entity_records IN SHARE ROW EXCLUSIVE MODE;
DO $preflight$
BEGIN
 IF (SELECT md5(string_agg(tgname||':'||pg_get_triggerdef(oid)||':'||tgenabled::text, E'\n' ORDER BY tgname)) FROM pg_trigger WHERE tgrelid='public.convay_entity_records'::regclass AND NOT tgisinternal) IS DISTINCT FROM '31e550038da2c27fc4e9f57d61a85d74' OR (SELECT md5(string_agg(policyname||':'||permissive||':'||roles::text||':'||cmd||':'||coalesce(qual,'')||':'||coalesce(with_check,''), E'\n' ORDER BY policyname)) FROM pg_policies WHERE schemaname='public' AND tablename='convay_entity_records') IS DISTINCT FROM 'ba05d35db5e0a24c248f7eb22759c720' OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.convay_entity_records'::regclass)
 THEN RAISE EXCEPTION 'Existing shared registry trigger/RLS baseline changed' USING ERRCODE='55000'; END IF;
 IF to_regclass('convay_private.meeting_submission_receipts') IS NOT NULL OR to_regprocedure('convay_private.record_meeting_submission_request()') IS NOT NULL OR to_regprocedure('convay_private.record_meeting_submission_child()') IS NOT NULL OR to_regprocedure('convay_private.require_complete_meeting_submission()') IS NOT NULL OR to_regprocedure('public.convay_read_meeting_submission(uuid)') IS NOT NULL OR to_regprocedure('public.convay_read_meeting_submission_batch(uuid)') IS NOT NULL OR to_regprocedure('public.convay_apply_meeting_submission(uuid,uuid,jsonb)') IS NOT NULL
 THEN RAISE EXCEPTION 'Partial submission installation; refuse overwrite' USING ERRCODE='55000'; END IF;
 IF EXISTS(SELECT 1 FROM public.convay_entity_records WHERE entity_key='bms.meetings' AND payload->>'request_id' IS NOT NULL)
 THEN RAISE EXCEPTION 'Existing meeting request identities require separate recovery reconciliation' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.legacy_unscoped_authorized()'::regprocedure)) IS DISTINCT FROM 'ed9741f0923af8306e0a547476fc519e' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.legacy_unscoped_authorized()'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres}' THEN RAISE EXCEPTION 'Existing submission dependency changed' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.registry_authorized(text,text)'::regprocedure)) IS DISTINCT FROM '1c22bb5857e7abb92deba7ac1f234425' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.registry_authorized(text,text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres}' THEN RAISE EXCEPTION 'Existing submission dependency changed' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.tenant_member_active(uuid)'::regprocedure)) IS DISTINCT FROM '339a7f832cecd239256768bcb976b7e2' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.tenant_member_active(uuid)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres}' THEN RAISE EXCEPTION 'Existing submission dependency changed' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('public.convay_apply_entity_batch(jsonb)'::regprocedure)) IS DISTINCT FROM '9fc423aad57882b0ca902d41e69a4034' OR (SELECT proacl::text FROM pg_proc WHERE oid='public.convay_apply_entity_batch(jsonb)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres}' THEN RAISE EXCEPTION 'Existing submission dependency changed' USING ERRCODE='55000'; END IF;
 PERFORM set_config('convay.sql01_install_row_fingerprint',(SELECT md5(coalesce(string_agg(to_jsonb(r)::text,E'\n' ORDER BY entity_key,record_id),'')) FROM public.convay_entity_records r),true);
END $preflight$;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('convay-sql01-meeting-submission-recovery'));
create table convay_private.meeting_submission_receipts (
 actor_id uuid not null, request_id uuid not null, tenant_id uuid,
 record_id text not null check (length(record_id) between 1 and 180),
 record_created_at timestamptz not null,
 operation text not null check (operation in ('create','update')),
 batch_hash text,
 meeting_id text,
 batch_size integer,
 child_events integer not null default 0,
 child_refs jsonb not null default '{}'::jsonb,
 recorded_xid xid8 not null default pg_catalog.pg_current_xact_id(),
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
 v_context jsonb:=nullif(pg_catalog.current_setting('convay.submission_context',true),'')::jsonb;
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
 if not coalesce(((new.tenant_id is null and convay_private.legacy_unscoped_authorized())
 or convay_private.tenant_member_active(new.tenant_id)),false) then
  raise exception 'Meeting request scope denied' using errcode='42501';
 end if;
 if v_context is not null and (
   v_context->>'request_id' is distinct from v_request_text
   or (v_context->>'tenant_id')::uuid is distinct from new.tenant_id
   or v_context->>'record_id' is distinct from new.record_id
   or v_context->>'actor_id' is distinct from v_actor::text
   or nullif(new.payload->>'meeting_id','') is null
   or v_context->>'batch_hash' is distinct from pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to((v_context->'ops')::text,'UTF8')),'hex')
   or (v_context->>'batch_size')::integer is distinct from pg_catalog.jsonb_array_length(v_context->'ops')
   or v_context->'ops'->0->>'entity_key' is distinct from new.entity_key
   or v_context->'ops'->0->>'action' is distinct from (case when tg_op='INSERT' then 'create' else 'update' end)
   or coalesce(v_context->'ops'->0->>'record_id',v_context->'ops'->0->>'id',v_context->'ops'->0->'payload'->>'id') is distinct from new.record_id
   or not coalesce(new.payload @> (v_context->'ops'->0->'payload'),false)
 ) then raise exception 'Submission context mismatch' using errcode='22023'; end if;
 insert into convay_private.meeting_submission_receipts(actor_id,request_id,tenant_id,record_id,record_created_at,operation,batch_hash,meeting_id,batch_size)
 values(v_actor,v_request_text::uuid,new.tenant_id,new.record_id,new.created_at,
 case when tg_op='INSERT' then 'create' else 'update' end,
 v_context->>'batch_hash',new.payload->>'meeting_id',(v_context->>'batch_size')::integer)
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
 if v_actor is null or not coalesce(convay_private.registry_authorized('bms.meetings','read'),false) then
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

-- SQL-01 exact-batch candidate. The original batch remains the sole write
-- engine (SECURITY INVOKER); existing RLS, triggers and activation gates apply.
-- A private AFTER trigger captures the actual child identities in the same
-- transaction, including delete/recreate pairs. No receipt write grants.
create function convay_private.record_meeting_submission_child()
returns trigger language plpgsql security definer set search_path='' as $$
declare
 v_context jsonb:=nullif(pg_catalog.current_setting('convay.submission_context',true),'')::jsonb;
 v_row public.convay_entity_records%rowtype;
 v_receipt convay_private.meeting_submission_receipts%rowtype;
 v_op jsonb;
 v_action text;
begin
 if v_context is null then return null; end if;
 if tg_op='DELETE' then v_row:=old; v_action:='delete';
 elsif tg_op='INSERT' then v_row:=new; v_action:='create';
 else v_row:=new; v_action:='update'; end if;
 if v_row.entity_key not in ('bms.meetingParticipantLinks','bms.participants','bms.rsvp','bms.meetingAgendaLinks','bms.meetingDocumentLinks') then return null; end if;
 select * into v_receipt from convay_private.meeting_submission_receipts
 where actor_id=auth.uid() and request_id=(v_context->>'request_id')::uuid
 and recorded_xid=pg_catalog.pg_current_xact_id() for update;
 if not found or v_receipt.batch_hash is distinct from v_context->>'batch_hash'
 or v_context->>'actor_id' is distinct from auth.uid()::text
 or v_context->>'record_id' is distinct from v_receipt.record_id
 or (v_context->>'tenant_id')::uuid is distinct from v_receipt.tenant_id
 or (v_context->>'batch_size')::integer is distinct from v_receipt.batch_size
 or v_receipt.batch_hash is distinct from pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to((v_context->'ops')::text,'UTF8')),'hex')
 or v_row.tenant_id is distinct from v_receipt.tenant_id
 or v_row.payload->>'meeting_id' is distinct from v_receipt.meeting_id then
   raise exception 'Submission child scope mismatch' using errcode='42501';
 end if;
 -- Both sides of an update must belong to the frozen submission; checking
 -- only NEW permits an existing child to be moved from another meeting.
 if tg_op='UPDATE' then
   if old.tenant_id is distinct from v_receipt.tenant_id
      or old.payload->>'meeting_id' is distinct from v_receipt.meeting_id then
     raise exception 'Submission child original scope mismatch' using errcode='42501';
   end if;
 end if;
 v_op:=v_context->'ops'->(v_receipt.child_events+1);
 if v_op->>'entity_key' is distinct from v_row.entity_key
 or v_op->>'action' is distinct from v_action
 or coalesce(v_op->>'record_id',v_op->>'id',v_op->'payload'->>'id') is distinct from v_row.record_id
 or (v_action<>'delete' and not coalesce(v_row.payload @> (v_op->'payload'),false)) then
   raise exception 'Submission child operation mismatch' using errcode='22023';
 end if;
 update convay_private.meeting_submission_receipts
 set child_events=child_events+1,
 child_refs=child_refs||pg_catalog.jsonb_build_object(v_row.entity_key||':'||v_row.record_id,
 pg_catalog.jsonb_build_object('entity_key',v_row.entity_key,'record_id',v_row.record_id,
 'created_at',v_row.created_at,'action',v_action))
 where actor_id=v_receipt.actor_id and request_id=v_receipt.request_id;
 return null;
end $$;
revoke all on function convay_private.record_meeting_submission_child() from public,anon,authenticated;
create trigger convay_z9_meeting_submission_child
after insert or update or delete on public.convay_entity_records
for each row execute function convay_private.record_meeting_submission_child();

-- Read only: recheck current actor authorization and the actual canonical rows.
-- A committed receipt is not a guarantee that later legitimate edits never occurred.
create function public.convay_read_meeting_submission_batch(p_request_id uuid)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
 v_base jsonb:=public.convay_read_meeting_submission(p_request_id);
 v_receipt convay_private.meeting_submission_receipts%rowtype;
 v_ref jsonb;
begin
 if v_base->>'state'<>'committed' then return v_base; end if;
 select * into strict v_receipt from convay_private.meeting_submission_receipts
 where actor_id=auth.uid() and request_id=p_request_id;
 if v_receipt.batch_hash is null then return v_base||'{"state":"legacy_receipt"}'::jsonb; end if;
 -- The historical receipt remains recoverable; this exact endpoint must not
 -- acknowledge a superseded draft/schedule as the current submission.
 if not exists(select 1 from public.convay_entity_records r
   where r.entity_key='bms.meetings' and r.record_id=v_receipt.record_id
   and r.created_at=v_receipt.record_created_at
   and r.tenant_id is not distinct from v_receipt.tenant_id
   and r.payload->>'meeting_id'=v_receipt.meeting_id
   and r.payload->>'request_id'=p_request_id::text) then
   return v_base||'{"state":"unavailable"}'::jsonb;
 end if;
 if v_receipt.child_events<>v_receipt.batch_size-1 then
   return v_base||'{"state":"unavailable"}'::jsonb;
 end if;
 for v_ref in select value from pg_catalog.jsonb_each(v_receipt.child_refs) loop
   if not coalesce(convay_private.registry_authorized(v_ref->>'entity_key','read'),false) then
     return v_base||'{"state":"unavailable"}'::jsonb;
   end if;
   if v_ref->>'action'='delete' then
     if exists(select 1 from public.convay_entity_records r where r.entity_key=v_ref->>'entity_key' and r.record_id=v_ref->>'record_id') then
       return v_base||'{"state":"unavailable"}'::jsonb;
     end if;
   elsif not exists(select 1 from public.convay_entity_records r
     where r.entity_key=v_ref->>'entity_key' and r.record_id=v_ref->>'record_id'
     and r.created_at=(v_ref->>'created_at')::timestamptz
     and r.tenant_id is not distinct from v_receipt.tenant_id
     and r.payload->>'meeting_id'=v_receipt.meeting_id) then
       return v_base||'{"state":"unavailable"}'::jsonb;
   end if;
 end loop;
 return v_base||pg_catalog.jsonb_build_object('batch_size',v_receipt.batch_size,'child_refs',v_receipt.child_refs,'meeting_id',v_receipt.meeting_id);
end $$;
revoke all on function public.convay_read_meeting_submission_batch(uuid) from public,anon,authenticated;
grant execute on function public.convay_read_meeting_submission_batch(uuid) to authenticated;

create function public.convay_apply_meeting_submission(p_request_id uuid,p_tenant_id uuid,p_ops jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
 v_actor uuid:=auth.uid();
 v_hash text;
 v_first jsonb;
 v_record_id text;
 v_op jsonb;
 v_receipt convay_private.meeting_submission_receipts%rowtype;
 v_result jsonb;
 v_count integer;
begin
 if v_actor is null or not coalesce(convay_private.registry_authorized('bms.meetings','read'),false)
 or not coalesce(case when p_tenant_id is null then convay_private.legacy_unscoped_authorized()
 else convay_private.tenant_member_active(p_tenant_id) end,false) then
   raise exception 'Submission scope denied' using errcode='42501';
 end if;
 if p_request_id is null or pg_catalog.jsonb_typeof(p_ops) is distinct from 'array' then
   raise exception 'Invalid submission' using errcode='22023';
 end if;
 if pg_catalog.jsonb_array_length(p_ops) not between 1 and 500 then
   raise exception 'Invalid submission size' using errcode='22023';
 end if;
 v_first:=p_ops->0;
 v_record_id:=coalesce(v_first->>'record_id',v_first->>'id',v_first->'payload'->>'id');
 if v_first->>'entity_key' is distinct from 'bms.meetings'
 or coalesce(v_first->>'action','') not in ('create','update')
 or v_first->'payload'->>'request_id' is distinct from p_request_id::text
 or v_record_id is null then raise exception 'Invalid meeting operation' using errcode='22023'; end if;
 for v_op in select value from pg_catalog.jsonb_array_elements(p_ops) with ordinality a(value,n) where n>1 loop
   if coalesce(v_op->>'entity_key','') not in ('bms.meetingParticipantLinks','bms.participants','bms.rsvp','bms.meetingAgendaLinks','bms.meetingDocumentLinks')
   or coalesce(v_op->>'action','') not in ('create','update','delete') then
     raise exception 'Invalid meeting child operation' using errcode='22023';
   end if;
 end loop;
 v_hash:=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_ops::text,'UTF8')),'hex');
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_actor::text||':'||p_request_id::text,0));
 select * into v_receipt from convay_private.meeting_submission_receipts
 where actor_id=v_actor and request_id=p_request_id;
 if found then
   if v_receipt.batch_hash is distinct from v_hash or v_receipt.tenant_id is distinct from p_tenant_id then
     raise exception 'Request already committed with different or legacy intent' using errcode='22023';
   end if;
   v_result:=public.convay_read_meeting_submission_batch(p_request_id);
   if v_result->>'state'<>'committed' then raise exception 'Committed submission no longer available' using errcode='55000'; end if;
   return v_result||'{"replayed":true}'::jsonb;
 end if;
 if nullif(pg_catalog.current_setting('convay.submission_context',true),'') is not null then
   raise exception 'Nested meeting submission is not permitted' using errcode='22023';
 end if;
 perform pg_catalog.set_config('convay.submission_context',pg_catalog.jsonb_build_object(
 'actor_id',v_actor,'request_id',p_request_id,'tenant_id',p_tenant_id,'record_id',v_record_id,
 'batch_hash',v_hash,'batch_size',pg_catalog.jsonb_array_length(p_ops),'ops',p_ops)::text,true);
 v_count:=public.convay_apply_entity_batch(p_ops);
 perform pg_catalog.set_config('convay.submission_context','',true);
 v_result:=public.convay_read_meeting_submission_batch(p_request_id);
 if v_count<>pg_catalog.jsonb_array_length(p_ops) or v_result->>'state'<>'committed'
 or (v_result->>'batch_size')::integer is distinct from v_count then
   raise exception 'Incomplete submission readback' using errcode='55000';
 end if;
 return v_result||'{"replayed":false}'::jsonb;
end $$;
revoke all on function public.convay_apply_meeting_submission(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.convay_apply_meeting_submission(uuid,uuid,jsonb) to authenticated;

-- Even a caller with raw SQL access cannot commit a partial context receipt.
-- The deferred check is independent of the RPC return path.
create function convay_private.require_complete_meeting_submission()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.batch_hash is not null and not exists(
   select 1 from convay_private.meeting_submission_receipts r
   where r.actor_id=new.actor_id and r.request_id=new.request_id
   and r.batch_size between 1 and 500 and r.child_events=r.batch_size-1
 ) then raise exception 'Incomplete meeting submission receipt' using errcode='23514'; end if;
 return null;
end $$;
revoke all on function convay_private.require_complete_meeting_submission() from public,anon,authenticated;
create constraint trigger convay_complete_meeting_submission
after insert on convay_private.meeting_submission_receipts
deferrable initially deferred for each row
execute function convay_private.require_complete_meeting_submission();
REVOKE ALL ON convay_private.meeting_submission_receipts FROM service_role;
REVOKE ALL ON FUNCTION convay_private.record_meeting_submission_request(), convay_private.record_meeting_submission_child(), convay_private.require_complete_meeting_submission(), public.convay_read_meeting_submission(uuid), public.convay_read_meeting_submission_batch(uuid), public.convay_apply_meeting_submission(uuid,uuid,jsonb) FROM service_role;
DO $verify$
DECLARE f regprocedure;
BEGIN
 IF (SELECT md5(coalesce(string_agg(to_jsonb(r)::text,E'\n' ORDER BY entity_key,record_id),'')) FROM public.convay_entity_records r) IS DISTINCT FROM current_setting('convay.sql01_install_row_fingerprint',true)
 OR (SELECT md5(string_agg(tgname||':'||pg_get_triggerdef(oid)||':'||tgenabled::text, E'\n' ORDER BY tgname)) FROM pg_trigger WHERE tgrelid='public.convay_entity_records'::regclass AND NOT tgisinternal AND tgname NOT IN ('convay_z9_meeting_submission_receipt','convay_z9_meeting_submission_child')) IS DISTINCT FROM '31e550038da2c27fc4e9f57d61a85d74'
 OR (SELECT md5(string_agg(policyname||':'||permissive||':'||roles::text||':'||cmd||':'||coalesce(qual,'')||':'||coalesce(with_check,''), E'\n' ORDER BY policyname)) FROM pg_policies WHERE schemaname='public' AND tablename='convay_entity_records') IS DISTINCT FROM 'ba05d35db5e0a24c248f7eb22759c720'
 THEN RAISE EXCEPTION 'Existing rows, triggers or policies changed during install' USING ERRCODE='55000'; END IF;
 IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='convay_private.meeting_submission_receipts'::regclass)
 OR NOT has_table_privilege('authenticated','convay_private.meeting_submission_receipts','SELECT')
 OR has_table_privilege('authenticated','convay_private.meeting_submission_receipts','INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
 OR has_table_privilege('anon','convay_private.meeting_submission_receipts','SELECT,INSERT,UPDATE,DELETE')
 OR has_table_privilege('service_role','convay_private.meeting_submission_receipts','SELECT,INSERT,UPDATE,DELETE')
 THEN RAISE EXCEPTION 'Receipt RLS or privilege mismatch' USING ERRCODE='42501'; END IF;
 FOREACH f IN ARRAY ARRAY['convay_private.record_meeting_submission_request()'::regprocedure,'convay_private.record_meeting_submission_child()'::regprocedure,'convay_private.require_complete_meeting_submission()'::regprocedure] LOOP
 IF has_function_privilege('anon',f,'EXECUTE') OR has_function_privilege('authenticated',f,'EXECUTE') OR has_function_privilege('service_role',f,'EXECUTE') THEN RAISE EXCEPTION 'Private submission function grant mismatch'; END IF;
 END LOOP;
 FOREACH f IN ARRAY ARRAY['public.convay_read_meeting_submission(uuid)'::regprocedure,'public.convay_read_meeting_submission_batch(uuid)'::regprocedure,'public.convay_apply_meeting_submission(uuid,uuid,jsonb)'::regprocedure] LOOP
 IF has_function_privilege('anon',f,'EXECUTE') OR has_function_privilege('service_role',f,'EXECUTE') OR NOT has_function_privilege('authenticated',f,'EXECUTE') THEN RAISE EXCEPTION 'Public submission grant mismatch'; END IF;
 END LOOP;
END $verify$;
NOTIFY pgrst,'reload schema';
COMMIT;
