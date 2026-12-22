-- Draft-only policy storage. A proposal is not an approved voting policy.
-- No proposal is copied into vote_policy_versions, selected by a ballot, or
-- treated as signed governance evidence. Issuance needs a verified approval.
-- Applicability and eligible-voter text is preserved for review only; it is
-- never interpreted as an enforceable rule by this draft-only candidate.
create table convay_private.vote_policy_proposals (
  tenant_id uuid not null, policy_id text not null, revision integer not null check(revision>0),
  submitted_by uuid not null, request_id text not null, expected_revision integer not null,
  parameters jsonb not null, created_at timestamptz not null default clock_timestamp(),
  primary key(tenant_id,policy_id,revision), unique(tenant_id,submitted_by,request_id)
);
alter table convay_private.vote_policy_proposals enable row level security;
revoke all on convay_private.vote_policy_proposals from public,anon,authenticated,service_role;
create function convay_private.vote_policy_proposal_immutable() returns trigger
language plpgsql set search_path='' as $$begin
 raise exception 'Voting policy proposals are immutable' using errcode='42501';
end$$;
revoke all on function convay_private.vote_policy_proposal_immutable() from public,anon,authenticated,service_role;
create trigger vote_policy_proposal_immutable before update or delete on convay_private.vote_policy_proposals
for each row execute function convay_private.vote_policy_proposal_immutable();

create function convay_private.prepare_voting_policy_proposal(p_tenant uuid,p_policy text,p_expected_revision integer,p_request text,p_parameters jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); session_text text; session_id uuid; prior convay_private.vote_policy_proposals%rowtype;
 current_revision integer; next_revision integer; required text[]:=array['method','numerator','denominator','basis','comparison','min_cast','reopen_allowed','seconder_required','recheck_at_close','visible_live_tally','visible_named_ballots','applicable_to','eligible_voters'];
begin
 -- A valid JWT can outlive its server-side session. Check the actual Auth
 -- session in the same transaction as the proposal; do not trust a caller-
 -- supplied session parameter or let a signed-out administrator keep writing.
 begin
   session_text:=nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'session_id';
   session_id:=session_text::uuid;
 exception when invalid_text_representation then
   raise exception 'Authenticated session unavailable' using errcode='42501';
 end;
 if actor is null or session_id is null then
   raise exception 'Authenticated session unavailable' using errcode='42501';end if;
 perform 1 from auth.sessions s where s.id=session_id and s.user_id=actor
   and (s.not_after is null or s.not_after>clock_timestamp()) for share;
 if not found then raise exception 'Authenticated session unavailable' using errcode='42501';end if;
 if actor is null or (select count(*) from public.user_profiles u where u.account_role='super_admin' and u.account_status='active')<>1 then
   raise exception 'Sole active platform administrator required' using errcode='42501';end if;
 perform 1 from public.user_profiles u where u.user_id=actor and u.account_role='super_admin' and u.account_status='active' for share;
 if not found then raise exception 'Sole active platform administrator required' using errcode='42501';end if;
 if p_tenant is null or p_policy is null or p_policy !~ '^[A-Za-z0-9_-]{1,180}$' or p_expected_revision is null or p_expected_revision<0
   or p_request is null or p_request !~ '^[A-Za-z0-9_-]{16,128}$' or jsonb_typeof(p_parameters) is distinct from 'object'
   or not (p_parameters ?& required) or exists(select 1 from jsonb_object_keys(p_parameters) k where not(k=any(required))) then
   raise exception 'Invalid voting policy proposal' using errcode='22023';end if;
 if p_parameters->>'method' not in ('Open','Secret Ballot') or p_parameters->>'basis' not in ('decisive','cast','electorate')
   or p_parameters->>'comparison' not in ('gt','gte')
   or exists(select 1 from unnest(array['method','basis','comparison','applicable_to','eligible_voters']) k where jsonb_typeof(p_parameters->k)<>'string')
   or length(btrim(p_parameters->>'applicable_to')) not between 1 and 500 or length(btrim(p_parameters->>'eligible_voters')) not between 1 and 500
   or exists(select 1 from unnest(array['numerator','denominator','min_cast']) k where jsonb_typeof(p_parameters->k)<>'number' or p_parameters->>k !~ '^[0-9]{1,5}$')
   or exists(select 1 from unnest(array['reopen_allowed','seconder_required','recheck_at_close','visible_live_tally','visible_named_ballots']) k where jsonb_typeof(p_parameters->k)<>'boolean') then
   raise exception 'Unsupported voting policy proposal' using errcode='22023';end if;
 if (p_parameters->>'numerator')::integer not between 1 and 10000
   or (p_parameters->>'denominator')::integer not between 1 and 10000
   or (p_parameters->>'numerator')::integer>(p_parameters->>'denominator')::integer
   or (p_parameters->>'min_cast')::integer not between 1 and 10000
   or (p_parameters->>'method'='Secret Ballot' and ((p_parameters->>'visible_live_tally')::boolean or (p_parameters->>'visible_named_ballots')::boolean)) then
   raise exception 'Invalid voting policy limits or visibility' using errcode='22023';end if;
 -- The tenant row serializes proposal versions and prevents a concurrent
 -- tenant lifecycle change from racing a save.
 perform 1 from convay_private.tenants t where t.id=p_tenant and t.lifecycle_state='active' for update;
 if not found then raise exception 'Active company required' using errcode='42501';end if;
 select * into prior from convay_private.vote_policy_proposals where tenant_id=p_tenant and submitted_by=actor and request_id=p_request;
 if found then
   if (prior.policy_id,prior.expected_revision,prior.parameters) is distinct from (p_policy,p_expected_revision,p_parameters) then
     raise exception 'Request already used' using errcode='23505';end if;
   return jsonb_build_object('tenantId',p_tenant,'policyId',p_policy,'revision',prior.revision,'status','Draft','replayed',true);
 end if;
 select coalesce(max(revision),0) into current_revision from convay_private.vote_policy_proposals where tenant_id=p_tenant and policy_id=p_policy;
 if current_revision<>p_expected_revision then raise exception 'Policy proposal revision changed' using errcode='40001';end if;
 next_revision:=current_revision+1;
 insert into convay_private.vote_policy_proposals(tenant_id,policy_id,revision,submitted_by,request_id,expected_revision,parameters)
 values(p_tenant,p_policy,next_revision,actor,p_request,p_expected_revision,p_parameters);
 return jsonb_build_object('tenantId',p_tenant,'policyId',p_policy,'revision',next_revision,'status','Draft','replayed',false);
end$$;
revoke all on function convay_private.prepare_voting_policy_proposal(uuid,text,integer,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function convay_private.prepare_voting_policy_proposal(uuid,text,integer,text,jsonb) to authenticated;
create function public.convay_prepare_voting_policy(p_tenant uuid,p_policy text,p_expected_revision integer,p_request text,p_parameters jsonb)
returns jsonb language sql security invoker set search_path='' as $$
 select convay_private.prepare_voting_policy_proposal(p_tenant,p_policy,p_expected_revision,p_request,p_parameters)
$$;
revoke all on function public.convay_prepare_voting_policy(uuid,text,integer,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.convay_prepare_voting_policy(uuid,text,integer,text,jsonb) to authenticated;

-- Read back the exact immutable draft after refresh or an uncertain response.
-- This is not an approval and is never used by the voting engine.
create function convay_private.read_voting_policy_proposal(p_tenant uuid,p_policy text,p_revision integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); session_text text; session_id uuid; proposal convay_private.vote_policy_proposals%rowtype;
begin
 begin
   session_text:=nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'session_id';
   session_id:=session_text::uuid;
 exception when invalid_text_representation then
   raise exception 'Authenticated session unavailable' using errcode='42501';
 end;
 if actor is null or session_id is null then raise exception 'Authenticated session unavailable' using errcode='42501';end if;
 perform 1 from auth.sessions s where s.id=session_id and s.user_id=actor
   and (s.not_after is null or s.not_after>clock_timestamp()) for share;
 if not found then raise exception 'Authenticated session unavailable' using errcode='42501';end if;
 if (select count(*) from public.user_profiles u where u.account_role='super_admin' and u.account_status='active')<>1 then
   raise exception 'Sole active platform administrator required' using errcode='42501';end if;
 perform 1 from public.user_profiles u where u.user_id=actor and u.account_role='super_admin' and u.account_status='active' for share;
 if not found then raise exception 'Sole active platform administrator required' using errcode='42501';end if;
 if p_tenant is null or p_policy is null or p_policy !~ '^[A-Za-z0-9_-]{1,180}$' or (p_revision is not null and p_revision<1) then
   raise exception 'Invalid voting policy proposal' using errcode='22023';end if;
 perform 1 from convay_private.tenants t where t.id=p_tenant and t.lifecycle_state='active' for share;
 if not found then raise exception 'Active company required' using errcode='42501';end if;
 select * into proposal from convay_private.vote_policy_proposals p
  where p.tenant_id=p_tenant and p.policy_id=p_policy and (p_revision is null or p.revision=p_revision)
  order by p.revision desc limit 1;
 if not found then return null;end if;
 return jsonb_build_object('tenantId',proposal.tenant_id,'policyId',proposal.policy_id,'revision',proposal.revision,
  'status','Draft','parameters',proposal.parameters,'createdAt',proposal.created_at);
end$$;
revoke all on function convay_private.read_voting_policy_proposal(uuid,text,integer) from public,anon,authenticated,service_role;
grant execute on function convay_private.read_voting_policy_proposal(uuid,text,integer) to authenticated;
create function public.convay_read_voting_policy_proposal(p_tenant uuid,p_policy text,p_revision integer default null)
returns jsonb language sql security invoker set search_path='' as $$
 select convay_private.read_voting_policy_proposal(p_tenant,p_policy,p_revision)
$$;
revoke all on function public.convay_read_voting_policy_proposal(uuid,text,integer) from public,anon,authenticated,service_role;
grant execute on function public.convay_read_voting_policy_proposal(uuid,text,integer) to authenticated;
