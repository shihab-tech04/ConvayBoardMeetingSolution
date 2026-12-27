-- Preserve the existing company-scoped legacy voting path until transactional voting is explicitly activated.
-- When the gate is enabled, generic writes are blocked under a shared gate lock and the scoped RPC is authoritative.
BEGIN;
create or replace function convay_private.guard_transactional_voting_registry() returns trigger
language plpgsql security definer set search_path='' as $$
declare e text; tenant uuid; mid text; sid text; state text; voting_enabled boolean;begin
 if tg_op='DELETE' then e:=old.entity_key;tenant:=old.tenant_id;else e:=new.entity_key;tenant:=new.tenant_id;end if;
 if tenant is not null and e in ('bms.motions','bms.votes') then
   select enabled into voting_enabled from convay_private.transactional_voting_gate where singleton=true for share;
   if voting_enabled is distinct from false then raise exception 'Company voting requires transactional command' using errcode='42501';end if;
 end if;
 if tg_op='UPDATE' and old.tenant_id is not null and old.entity_key in ('bms.motions','bms.votes') then
   select enabled into voting_enabled from convay_private.transactional_voting_gate where singleton=true for share;
   if voting_enabled is distinct from false then raise exception 'Company voting requires transactional command' using errcode='42501';end if;
 end if;
 -- A generic meeting terminal transition must not bypass an open round by
 -- changing only the meeting row, deleting it or rewriting its scope.
 if tg_op in ('UPDATE','DELETE') and old.entity_key='bms.meetings' and old.tenant_id is not null then
   mid:=coalesce(nullif(old.payload->>'meeting_id',''),old.record_id);
   if tg_op='DELETE' then state:='ended';else
     state:=case when lower(coalesce(new.payload->>'approval_status','')) in ('awaiting minutes','completed','ended','archived','cancelled','canceled','rejected') or lower(coalesce(new.payload->>'workflow_status','')) in ('awaiting minutes','completed','ended','archived','cancelled','canceled','rejected') or lower(coalesce(new.payload->>'status','')) in ('awaiting minutes','completed','ended','archived','cancelled','canceled','rejected') or new.tenant_id is distinct from old.tenant_id or new.record_id is distinct from old.record_id or coalesce(nullif(new.payload->>'meeting_id',''),new.record_id) is distinct from mid or new.entity_key is distinct from old.entity_key then 'ended' else 'active' end;
   end if;
   if state='ended' and exists(select 1 from convay_private.vote_rounds where tenant_id=old.tenant_id and meeting_id=mid and vote_rounds.state='Open') then raise exception 'Close the active voting round before ending its meeting' using errcode='23514';end if;
 end if;
 if tg_op in ('UPDATE','DELETE') and old.entity_key='bms.liveSessions' and old.tenant_id is not null then
   mid:=old.payload->>'meeting_id';sid:=old.record_id;
   if tg_op='DELETE' then state:='ended';else state:=lower(coalesce(new.payload->>'session_status',''));end if;
   if (state not in ('active','paused') or (tg_op='UPDATE' and (new.tenant_id is distinct from old.tenant_id or new.record_id is distinct from old.record_id or new.payload->>'meeting_id' is distinct from mid))) and exists(select 1 from convay_private.vote_rounds where tenant_id=old.tenant_id and meeting_id=mid and session_id=sid and vote_rounds.state='Open') then raise exception 'Close the active voting round before ending its session' using errcode='23514';end if;
 end if;
 if tg_op='DELETE' then return old;end if;return new;
end$$;
revoke all on function convay_private.guard_transactional_voting_registry() from public,anon,authenticated,service_role;
COMMIT;
