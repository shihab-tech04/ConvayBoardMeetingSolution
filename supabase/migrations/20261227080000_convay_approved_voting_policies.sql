-- AD-07. An explicit platform-owner action issues an immutable policy version.
-- Existing proposals remain drafts. No voting gate is enabled and no policy is seeded.
CREATE TABLE convay_private.approved_vote_policy_versions (
 tenant_id uuid NOT NULL REFERENCES convay_private.tenants(id),
 policy_id text NOT NULL, version integer NOT NULL CHECK(version>0),
 proposal_revision integer NOT NULL CHECK(proposal_revision>0),
 governance_body_record_id text NOT NULL CHECK(length(governance_body_record_id) BETWEEN 1 AND 180),
 eligibility_rule text NOT NULL CHECK(eligibility_rule='present_eligible_nonrecused'),
 method text NOT NULL CHECK(method IN ('Open','Secret Ballot')),
 numerator integer NOT NULL CHECK(numerator BETWEEN 1 AND 10000),
 denominator integer NOT NULL CHECK(denominator BETWEEN 1 AND 10000 AND numerator<=denominator),
 basis text NOT NULL CHECK(basis IN ('decisive','cast','electorate')),
 comparison text NOT NULL CHECK(comparison IN ('gt','gte')),
 min_cast integer NOT NULL CHECK(min_cast BETWEEN 1 AND 10000),
 reopen_allowed boolean NOT NULL, seconder_required boolean NOT NULL, recheck_at_close boolean NOT NULL,
 visible_live_tally boolean NOT NULL, visible_named_ballots boolean NOT NULL,
 approval_ref text NOT NULL, approved_by uuid NOT NULL, approved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 parameters jsonb NOT NULL, parameters_sha256 text NOT NULL,
 PRIMARY KEY(tenant_id,policy_id,version), UNIQUE(tenant_id,policy_id,proposal_revision),
 FOREIGN KEY(tenant_id,policy_id,proposal_revision)
  REFERENCES convay_private.vote_policy_proposals(tenant_id,policy_id,revision),
 CHECK(method<>'Secret Ballot' OR (NOT visible_live_tally AND NOT visible_named_ballots))
);
CREATE TABLE convay_private.vote_policy_issue_receipts (
 tenant_id uuid NOT NULL, actor_id uuid NOT NULL, request_id uuid NOT NULL,
 intent jsonb NOT NULL, result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,actor_id,request_id)
);
ALTER TABLE convay_private.approved_vote_policy_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.vote_policy_issue_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.approved_vote_policy_versions,convay_private.vote_policy_issue_receipts
 FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION convay_private.vote_policy_issue_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN RAISE EXCEPTION 'Issued voting policy history is immutable' USING errcode='23514'; END $$;
REVOKE ALL ON FUNCTION convay_private.vote_policy_issue_immutable() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER vote_policy_version_immutable BEFORE UPDATE OR DELETE ON convay_private.approved_vote_policy_versions
 FOR EACH ROW EXECUTE FUNCTION convay_private.vote_policy_issue_immutable();
CREATE TRIGGER vote_policy_receipt_immutable BEFORE UPDATE OR DELETE ON convay_private.vote_policy_issue_receipts
 FOR EACH ROW EXECUTE FUNCTION convay_private.vote_policy_issue_immutable();

-- Match the existing draft-policy authorization and check the live Auth session.
CREATE FUNCTION convay_private.require_voting_policy_issuer() RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); sid uuid;
BEGIN
 BEGIN sid:=(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'session_id')::uuid;
 EXCEPTION WHEN invalid_text_representation THEN
  RAISE EXCEPTION 'Authenticated session unavailable' USING errcode='42501'; END;
 IF a IS NULL OR sid IS NULL THEN RAISE EXCEPTION 'Authenticated session unavailable' USING errcode='42501'; END IF;
 PERFORM 1 FROM auth.sessions s WHERE s.id=sid AND s.user_id=a
  AND (s.not_after IS NULL OR s.not_after>clock_timestamp()) FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Authenticated session unavailable' USING errcode='42501'; END IF;
 IF (SELECT count(*) FROM public.user_profiles WHERE account_role='super_admin' AND account_status='active')<>1
 THEN RAISE EXCEPTION 'Sole active platform administrator required' USING errcode='42501'; END IF;
 PERFORM 1 FROM public.user_profiles WHERE user_id=a AND account_role='super_admin' AND account_status='active' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Sole active platform administrator required' USING errcode='42501'; END IF;
 RETURN a;
END $$;
REVOKE ALL ON FUNCTION convay_private.require_voting_policy_issuer() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.convay_issue_voting_policy(
 p_tenant uuid,p_policy text,p_proposal_revision integer,p_expected_version integer,p_request uuid,
 p_body_record text,p_eligibility_rule text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid; proposal convay_private.vote_policy_proposals%ROWTYPE;
 receipt convay_private.vote_policy_issue_receipts%ROWTYPE; c jsonb; intent jsonb; result jsonb;
 current_version integer; latest_proposal integer; body public.convay_entity_records%ROWTYPE;
BEGIN
 a:=convay_private.require_voting_policy_issuer();
 IF p_tenant IS NULL OR p_policy IS NULL OR p_policy !~ '^[A-Za-z0-9_-]{1,180}$'
  OR coalesce(p_proposal_revision,0)<1 OR p_expected_version IS NULL OR p_expected_version<0
  OR p_request IS NULL OR nullif(btrim(p_body_record),'') IS NULL OR length(p_body_record)>180
  OR p_eligibility_rule IS DISTINCT FROM 'present_eligible_nonrecused'
 THEN RAISE EXCEPTION 'Invalid policy approval' USING errcode='22023'; END IF;
 -- Draft creation takes the same tenant lock, so an approval cannot race a new draft.
 PERFORM 1 FROM convay_private.tenants WHERE id=p_tenant AND lifecycle_state='active' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Active company required' USING errcode='42501'; END IF;
 intent:=jsonb_build_object('policy',p_policy,'proposal_revision',p_proposal_revision,
  'expected_version',p_expected_version,'body',p_body_record,'eligibility_rule',p_eligibility_rule);
 SELECT * INTO receipt FROM convay_private.vote_policy_issue_receipts
  WHERE tenant_id=p_tenant AND actor_id=a AND request_id=p_request;
 IF FOUND THEN
  IF receipt.intent IS DISTINCT FROM intent THEN RAISE EXCEPTION 'Request identity reused' USING errcode='23505'; END IF;
  RETURN receipt.result||'{"replayed":true}'::jsonb;
 END IF;
 SELECT coalesce(max(version),0) INTO current_version FROM convay_private.approved_vote_policy_versions
  WHERE tenant_id=p_tenant AND policy_id=p_policy;
 SELECT coalesce(max(revision),0) INTO latest_proposal FROM convay_private.vote_policy_proposals
  WHERE tenant_id=p_tenant AND policy_id=p_policy;
 IF current_version<>p_expected_version OR latest_proposal<>p_proposal_revision THEN
  RAISE EXCEPTION 'Policy or proposal changed' USING errcode='40001'; END IF;
 SELECT * INTO STRICT proposal FROM convay_private.vote_policy_proposals
  WHERE tenant_id=p_tenant AND policy_id=p_policy AND revision=p_proposal_revision;
 -- The owner explicitly selects the canonical body and eligibility rule.
 -- Free-text proposal descriptions never become executable policy.
 SELECT * INTO body FROM public.convay_entity_records
  WHERE entity_key='bms.govbodies' AND tenant_id=p_tenant AND record_id=p_body_record
  AND payload->>'status'='Active' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Active governance body unavailable' USING errcode='42501'; END IF;
 c:=proposal.parameters;
 INSERT INTO convay_private.approved_vote_policy_versions(
  tenant_id,policy_id,version,proposal_revision,governance_body_record_id,eligibility_rule,
  method,numerator,denominator,basis,comparison,min_cast,reopen_allowed,seconder_required,recheck_at_close,
  visible_live_tally,visible_named_ballots,approval_ref,approved_by,parameters,parameters_sha256)
 VALUES(p_tenant,p_policy,current_version+1,p_proposal_revision,p_body_record,p_eligibility_rule,
  c->>'method',(c->>'numerator')::integer,(c->>'denominator')::integer,c->>'basis',c->>'comparison',
  (c->>'min_cast')::integer,(c->>'reopen_allowed')::boolean,(c->>'seconder_required')::boolean,
  (c->>'recheck_at_close')::boolean,(c->>'visible_live_tally')::boolean,(c->>'visible_named_ballots')::boolean,
  'proposal:'||p_policy||':'||p_proposal_revision::text,a,c,encode(sha256(convert_to(c::text,'UTF8')),'hex'));
 result:=jsonb_build_object('tenantId',p_tenant,'policyId',p_policy,'version',current_version+1,
  'proposalRevision',p_proposal_revision,'bodyRecordId',p_body_record,'status','Approved','replayed',false);
 INSERT INTO convay_private.vote_policy_issue_receipts VALUES(p_tenant,a,p_request,intent,result,clock_timestamp());
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.convay_issue_voting_policy(uuid,text,integer,integer,uuid,text,text)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_issue_voting_policy(uuid,text,integer,integer,uuid,text,text) TO authenticated;

CREATE FUNCTION public.convay_read_approved_voting_policy(p_tenant uuid,p_policy text,p_version integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE v convay_private.approved_vote_policy_versions%ROWTYPE;
BEGIN
 PERFORM convay_private.require_voting_policy_issuer();
 IF p_tenant IS NULL OR p_policy IS NULL OR p_policy !~ '^[A-Za-z0-9_-]{1,180}$'
  OR (p_version IS NOT NULL AND p_version<1) THEN RAISE EXCEPTION 'Invalid policy scope' USING errcode='22023'; END IF;
 PERFORM 1 FROM convay_private.tenants WHERE id=p_tenant AND lifecycle_state='active' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Active company required' USING errcode='42501'; END IF;
 SELECT * INTO v FROM convay_private.approved_vote_policy_versions WHERE tenant_id=p_tenant AND policy_id=p_policy
  AND (p_version IS NULL OR version=p_version) ORDER BY version DESC LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('tenantId',v.tenant_id,'policyId',v.policy_id,'version',v.version,
  'proposalRevision',v.proposal_revision,'bodyRecordId',v.governance_body_record_id,
  'eligibilityRule',v.eligibility_rule,'status','Approved','approvedBy',v.approved_by,
  'approvedAt',v.approved_at,'parameters',v.parameters,'parametersSha256',v.parameters_sha256);
END $$;
REVOKE ALL ON FUNCTION public.convay_read_approved_voting_policy(uuid,text,integer)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_read_approved_voting_policy(uuid,text,integer) TO authenticated;
