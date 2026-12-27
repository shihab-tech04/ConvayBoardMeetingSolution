-- AD-14/15. Versioned policy records cannot change the platform authorization
-- rules. Retention defaults to retain. No policy or legal hold is seeded.
CREATE TABLE convay_private.governance_controls (
 tenant_id uuid NOT NULL REFERENCES convay_private.tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(),
 kind text NOT NULL CHECK(kind IN ('security','retention','hold')), current_revision integer NOT NULL CHECK(current_revision>0),
 active_revision integer CHECK(active_revision>0 AND active_revision<=current_revision),
 created_by uuid NOT NULL REFERENCES auth.users(id), created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,id)
);
CREATE TABLE convay_private.governance_control_versions (
 tenant_id uuid NOT NULL, control_id uuid NOT NULL, revision integer NOT NULL CHECK(revision>0),
 status text NOT NULL CHECK(status IN ('Draft','Under Review','Active','Archived','Released')),
 definition jsonb NOT NULL CHECK(jsonb_typeof(definition)='object'),
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 4000),
 actor_id uuid NOT NULL REFERENCES auth.users(id), created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,control_id,revision),
 FOREIGN KEY(tenant_id,control_id) REFERENCES convay_private.governance_controls(tenant_id,id)
);
ALTER TABLE convay_private.governance_controls ADD FOREIGN KEY(tenant_id,id,current_revision)
 REFERENCES convay_private.governance_control_versions(tenant_id,control_id,revision) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE convay_private.governance_controls ADD FOREIGN KEY(tenant_id,id,active_revision)
 REFERENCES convay_private.governance_control_versions(tenant_id,control_id,revision) DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE convay_private.governance_control_receipts (
 tenant_id uuid NOT NULL, actor_id uuid NOT NULL REFERENCES auth.users(id), request_id uuid NOT NULL,
 intent jsonb NOT NULL, result jsonb NOT NULL, PRIMARY KEY(tenant_id,actor_id,request_id)
);
-- A deleted document's queued file can be checked against its original scope
-- and date, including any hold placed before the storage cleanup occurs.
-- Only drafts created after this migration can use the draft-delete workflow.
-- Once a record leaves Draft, its retention protection cannot be downgraded.
CREATE TABLE convay_private.retention_record_origins (
 tenant_id uuid NOT NULL, entity_key text NOT NULL, record_id text NOT NULL,
 draft_deletable boolean NOT NULL, draft_parent_id text, PRIMARY KEY(tenant_id,entity_key,record_id)
);
CREATE TABLE convay_private.retention_document_disposals (
 storage_path text PRIMARY KEY, tenant_id uuid NOT NULL, document_id text NOT NULL,
 document_payload jsonb NOT NULL, document_created_at timestamptz NOT NULL
);
ALTER TABLE convay_private.governance_controls ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.governance_control_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.governance_control_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.retention_document_disposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.retention_record_origins ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.governance_controls,convay_private.governance_control_versions,
 convay_private.governance_control_receipts,convay_private.retention_document_disposals,
 convay_private.retention_record_origins FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION convay_private.governance_history_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN RAISE EXCEPTION 'Governance history is immutable' USING errcode='42501'; END $$;
REVOKE ALL ON FUNCTION convay_private.governance_history_immutable() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER governance_version_immutable BEFORE UPDATE OR DELETE ON convay_private.governance_control_versions
 FOR EACH ROW EXECUTE FUNCTION convay_private.governance_history_immutable();
CREATE TRIGGER governance_receipt_immutable BEFORE UPDATE OR DELETE ON convay_private.governance_control_receipts
 FOR EACH ROW EXECUTE FUNCTION convay_private.governance_history_immutable();
CREATE TRIGGER retention_disposal_immutable BEFORE UPDATE OR DELETE ON convay_private.retention_document_disposals
 FOR EACH ROW EXECUTE FUNCTION convay_private.governance_history_immutable();

CREATE FUNCTION convay_private.governance_actor(t uuid,k text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); sid uuid; permission text;
BEGIN
 IF t IS NULL OR k NOT IN ('security','retention','hold') OR a IS NULL THEN
  RAISE EXCEPTION 'Governance access denied' USING errcode='42501'; END IF;
 permission:=CASE WHEN k='security' THEN 'admin_config' ELSE 'admin_retention' END;
 PERFORM convay_private.premeeting_actor(t,permission);
 BEGIN sid:=(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'session_id')::uuid;
 EXCEPTION WHEN invalid_text_representation THEN RAISE EXCEPTION 'Authenticated session required' USING errcode='42501'; END;
 PERFORM 1 FROM auth.sessions WHERE id=sid AND user_id=a AND (not_after IS NULL OR not_after>clock_timestamp()) FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Authenticated session required' USING errcode='42501'; END IF;
 IF ((SELECT count(*) FROM public.user_profiles WHERE account_role='super_admin' AND account_status='active')<>1
  OR NOT EXISTS(SELECT 1 FROM public.user_profiles WHERE user_id=a AND account_role='super_admin' AND account_status='active'))
 THEN RAISE EXCEPTION 'Sole active platform administrator required' USING errcode='42501'; END IF;
 RETURN a;
END $$;
REVOKE ALL ON FUNCTION convay_private.governance_actor(uuid,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.validate_governance_definition(t uuid,k text,d jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE item jsonb; s text; mid text;
BEGIN
 IF jsonb_typeof(d) IS DISTINCT FROM 'object' OR octet_length(d::text)>20000 THEN
  RAISE EXCEPTION 'Invalid governance definition' USING errcode='22023'; END IF;
 IF k='security' THEN
  IF d-ARRAY['policy_name','policy_type','applies_to','effective_date','review_date','description','impact']<>'{}'::jsonb
   OR coalesce(length(btrim(d->>'policy_name')),0) NOT BETWEEN 1 AND 160
   OR coalesce(d->>'policy_type','') NOT IN ('Access Control','Data Retention','Encryption','Authentication','Authorization','Audit')
   OR coalesce(length(btrim(d->>'description')),0) NOT BETWEEN 1 AND 4000
   OR coalesce(length(btrim(d->>'impact')),0) NOT BETWEEN 1 AND 4000
   OR jsonb_typeof(d->'applies_to') IS DISTINCT FROM 'array' THEN
   RAISE EXCEPTION 'Invalid security policy metadata' USING errcode='22023'; END IF;
  IF jsonb_array_length(d->'applies_to') NOT BETWEEN 1 AND 5 THEN RAISE EXCEPTION 'Invalid policy audience' USING errcode='22023'; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(d->'applies_to') LOOP
   IF jsonb_typeof(item)<>'string' OR item#>>'{}' NOT IN ('All Users','Board Members','Secretariat','Observers','Administrators')
    THEN RAISE EXCEPTION 'Invalid policy audience' USING errcode='22023'; END IF;
  END LOOP;
 ELSIF k='retention' THEN
  IF d-ARRAY['policy_name','entity_type','retention_period','disposal_method','legal_basis','effective_date']<>'{}'::jsonb
   OR coalesce(length(btrim(d->>'policy_name')),0) NOT BETWEEN 1 AND 160
   OR coalesce(d->>'entity_type','') NOT IN ('Meeting Records','Minutes','Resolutions','Documents','Attendance Records','All Records')
   OR coalesce(d->>'retention_period','') NOT IN ('1 Year','2 Years','3 Years','5 Years','7 Years','10 Years','Permanent')
   OR coalesce(d->>'disposal_method','') NOT IN ('Secure Delete','Archive','Transfer to Records Management')
  THEN RAISE EXCEPTION 'Invalid retention policy' USING errcode='22023'; END IF;
 ELSIF k='hold' THEN
  IF d-ARRAY['hold_title','reference','legal_matter','record_scope','meeting_record_id','reason','custodian',
   'start_date','review_date','release_date']<>'{}'::jsonb
   OR coalesce(length(btrim(d->>'hold_title')),0) NOT BETWEEN 1 AND 160
   OR coalesce(length(btrim(d->>'reference')),0) NOT BETWEEN 1 AND 160
   OR coalesce(length(btrim(d->>'reason')),0) NOT BETWEEN 1 AND 4000
   OR coalesce(length(btrim(d->>'custodian')),0) NOT BETWEEN 1 AND 160
   OR jsonb_typeof(d->'record_scope') IS DISTINCT FROM 'array' THEN
   RAISE EXCEPTION 'Invalid legal hold' USING errcode='22023'; END IF;
  IF jsonb_array_length(d->'record_scope') NOT BETWEEN 1 AND 6 THEN RAISE EXCEPTION 'Invalid hold scope' USING errcode='22023'; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(d->'record_scope') LOOP
   IF jsonb_typeof(item)<>'string' OR item#>>'{}' NOT IN
    ('All Meeting Records','Specific Meeting','Resolutions','Documents','Minutes','Attendance Records') THEN
    RAISE EXCEPTION 'Invalid hold scope' USING errcode='22023'; END IF;
  END LOOP;
  IF d->'record_scope' ? 'Specific Meeting' THEN
   mid:=d->>'meeting_record_id';
   IF mid IS NULL OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records WHERE tenant_id=t
    AND entity_key='bms.meetings' AND record_id=mid FOR SHARE) THEN
    RAISE EXCEPTION 'Hold meeting unavailable' USING errcode='42501'; END IF;
  ELSIF d->>'meeting_record_id' IS NOT NULL THEN RAISE EXCEPTION 'Unexpected hold meeting' USING errcode='22023'; END IF;
 ELSE RAISE EXCEPTION 'Unknown governance kind' USING errcode='22023'; END IF;
 FOREACH s IN ARRAY ARRAY['effective_date','review_date','start_date','release_date'] LOOP
  IF d->>s IS NOT NULL AND convay_private.report_day(d->>s) IS NULL THEN
   RAISE EXCEPTION 'Invalid governance date' USING errcode='22023'; END IF;
 END LOOP;
 IF k='retention' AND convay_private.report_day(d->>'effective_date') IS NULL
  OR k='hold' AND convay_private.report_day(d->>'start_date') IS NULL THEN
  RAISE EXCEPTION 'Required governance date missing' USING errcode='22023'; END IF;
END $$;
REVOKE ALL ON FUNCTION convay_private.validate_governance_definition(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.convay_governance_control(p_tenant uuid,p_kind text,p_action text,p_id uuid,
 p_revision integer,p_request uuid,p_definition jsonb,p_reason text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid; c convay_private.governance_controls%ROWTYPE; v convay_private.governance_control_versions%ROWTYPE;
 prior convay_private.governance_control_receipts%ROWTYPE; intent jsonb; result jsonb; d jsonb; st text; cid uuid; n integer;
BEGIN
 IF coalesce(p_kind,'') NOT IN ('security','retention','hold') OR coalesce(p_action,'') NOT IN
  ('list','read','history','create','revise','activate','review','archive','release') THEN
  RAISE EXCEPTION 'Invalid governance command' USING errcode='22023'; END IF;
 -- Acquire the tenant lock before the actor's shared lock on mutations.
 IF p_action NOT IN ('list','read','history') THEN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Governance access denied' USING errcode='42501'; END IF;
  PERFORM 1 FROM convay_private.tenants WHERE id=p_tenant FOR UPDATE NOWAIT;
 END IF;
 a:=convay_private.governance_actor(p_tenant,p_kind);
 IF p_action='list' THEN
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',c0.id,'revision',c0.current_revision,'activeRevision',c0.active_revision,
   'status',v0.status,'definition',v0.definition) ORDER BY c0.created_at DESC,c0.id),'[]'::jsonb) INTO result
  FROM convay_private.governance_controls c0 JOIN convay_private.governance_control_versions v0
   ON (v0.tenant_id,v0.control_id,v0.revision)=(c0.tenant_id,c0.id,c0.current_revision)
  WHERE c0.tenant_id=p_tenant AND c0.kind=p_kind;
  RETURN jsonb_build_object('controls',result);
 END IF;
 IF p_action IN ('read','history') THEN
  SELECT * INTO c FROM convay_private.governance_controls WHERE tenant_id=p_tenant AND id=p_id AND kind=p_kind;
  IF NOT FOUND THEN RAISE EXCEPTION 'Governance record unavailable' USING errcode='42501'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('revision',revision,'status',status,'definition',definition,
    'reason',reason,'actor',actor_id,'at',created_at) ORDER BY revision DESC),'[]'::jsonb)
   INTO result FROM convay_private.governance_control_versions WHERE tenant_id=p_tenant AND control_id=p_id
    AND (p_action='history' OR revision=coalesce(p_revision,c.current_revision));
  RETURN jsonb_build_object('id',c.id,'activeRevision',c.active_revision,'versions',result);
 END IF;
 IF p_request IS NULL OR coalesce(length(btrim(p_reason)),0) NOT BETWEEN 1 AND 4000 THEN
  RAISE EXCEPTION 'Request and impact reason required' USING errcode='22023'; END IF;
 intent:=jsonb_build_object('kind',p_kind,'action',p_action,'id',p_id,'revision',p_revision,
  'definition',p_definition,'reason',p_reason);
 SELECT * INTO prior FROM convay_private.governance_control_receipts
  WHERE tenant_id=p_tenant AND actor_id=a AND request_id=p_request;
 IF FOUND THEN
  IF prior.intent IS DISTINCT FROM intent THEN RAISE EXCEPTION 'Request identity reused' USING errcode='23505'; END IF;
  RETURN prior.result||'{"replayed":true}'::jsonb;
 END IF;
 IF p_action='create' THEN
  IF p_id IS NOT NULL OR coalesce(p_revision,0)<>0 THEN RAISE EXCEPTION 'New identity required' USING errcode='22023'; END IF;
  PERFORM convay_private.validate_governance_definition(p_tenant,p_kind,p_definition);
  cid:=gen_random_uuid(); n:=1; d:=p_definition; st:=CASE WHEN p_kind='hold' THEN 'Active' ELSE 'Draft' END;
  INSERT INTO convay_private.governance_controls(tenant_id,id,kind,current_revision,active_revision,created_by)
   VALUES(p_tenant,cid,p_kind,1,CASE WHEN p_kind='hold' THEN 1 ELSE NULL END,a);
 ELSE
  SELECT * INTO c FROM convay_private.governance_controls WHERE tenant_id=p_tenant AND id=p_id AND kind=p_kind FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Governance record unavailable' USING errcode='42501'; END IF;
  IF p_revision IS DISTINCT FROM c.current_revision THEN RAISE EXCEPTION 'Stale governance revision' USING errcode='40001'; END IF;
  SELECT * INTO STRICT v FROM convay_private.governance_control_versions
   WHERE tenant_id=p_tenant AND control_id=p_id AND revision=c.current_revision;
  cid:=c.id; n:=c.current_revision+1; d:=v.definition;
  IF p_action='revise' AND p_kind<>'hold' AND v.status<>'Archived' THEN
   PERFORM convay_private.validate_governance_definition(p_tenant,p_kind,p_definition); d:=p_definition; st:='Draft';
  ELSIF p_action='activate' AND p_kind<>'hold' AND v.status IN ('Draft','Under Review') THEN st:='Active';
  ELSIF p_action='review' AND v.status IN ('Draft','Active','Under Review') THEN st:='Under Review';
  ELSIF p_action='archive' AND p_kind<>'hold' AND v.status<>'Archived' THEN st:='Archived';
  ELSIF p_action='release' AND p_kind='hold' AND v.status IN ('Active','Under Review') THEN st:='Released';
  ELSE RAISE EXCEPTION 'Invalid governance transition' USING errcode='23514'; END IF;
  IF p_action<>'revise' AND coalesce(p_definition,'{}'::jsonb)<>'{}'::jsonb THEN
   RAISE EXCEPTION 'Unexpected governance fields' USING errcode='22023'; END IF;
  UPDATE convay_private.governance_controls SET current_revision=n,
   active_revision=CASE WHEN st='Active' THEN n WHEN st IN ('Archived','Released') THEN NULL ELSE active_revision END
   WHERE tenant_id=p_tenant AND id=cid;
 END IF;
 INSERT INTO convay_private.governance_control_versions VALUES(p_tenant,cid,n,st,d,btrim(p_reason),a,clock_timestamp());
 result:=jsonb_build_object('id',cid,'revision',n,'status',st);
 INSERT INTO convay_private.governance_control_receipts VALUES(p_tenant,a,p_request,intent,result);
 RETURN result||'{"replayed":false}'::jsonb;
END $$;
REVOKE ALL ON FUNCTION public.convay_governance_control(uuid,text,text,uuid,integer,uuid,jsonb,text)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_governance_control(uuid,text,text,uuid,integer,uuid,jsonb,text) TO authenticated;

-- Holds are evaluated against current policy state, including on a queued
-- Storage cleanup. Specific-meeting holds include linked documents and agendas.
CREATE FUNCTION convay_private.retention_entity_type(k text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
 SELECT CASE
  WHEN k IN ('bms.documents','bms.docversions','bms.doc.comments','bms.doc.approvals',
   'bms.doc.approvals_v2','bms.doc.threads','bms.doc.acknowledgements','bms.doc.pack_links') THEN 'Documents'
  WHEN k IN ('bms.minutes','bms.minversions') THEN 'Minutes'
  WHEN k='bms.resolutions' THEN 'Resolutions'
  WHEN k='bms.attendance' THEN 'Attendance Records'
  WHEN k IN ('bms.meetings','bms.decisions','bms.actionitems','bms.agenda','bms.motions','bms.votes',
   'bms.quorum','bms.boardpacks','bms.packversions','bms.meetingInteractions','bms.liveSessions',
   'bms.conflicts','bms.participants','bms.meetingParticipantLinks','bms.rsvp','bms.invitations',
   'bms.notes','bms.questions','bms.polls','bms.qresponses','bms.amendments','bms.reviews') THEN 'Meeting Records'
 END
$$;
REVOKE ALL ON FUNCTION convay_private.retention_entity_type(text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.retention_hold_applies(t uuid,k text,rid text,p jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(
  SELECT 1 FROM convay_private.governance_controls c JOIN convay_private.governance_control_versions v
   ON (v.tenant_id,v.control_id,v.revision)=(c.tenant_id,c.id,c.active_revision)
  WHERE c.tenant_id=t AND c.kind='hold' AND v.status IN ('Active','Under Review')
   AND convay_private.report_day(v.definition->>'start_date')<=current_date
   AND convay_private.retention_entity_type(k) IS NOT NULL AND
   (v.definition->'record_scope' ? 'All Meeting Records'
    OR v.definition->'record_scope' ? convay_private.retention_entity_type(k)
    OR (v.definition->'record_scope' ? 'Specific Meeting' AND (
     (k='bms.meetings' AND rid=v.definition->>'meeting_record_id')
     OR EXISTS(SELECT 1 FROM public.convay_entity_records m WHERE m.tenant_id=t AND m.entity_key='bms.meetings'
      AND m.record_id=v.definition->>'meeting_record_id' AND (
       p->>'meeting_id' IN (m.record_id,m.payload->>'meeting_id')
       OR p->>'related_meeting' IN (m.record_id,m.payload->>'meeting_id')
       OR p->>'source_meeting' IN (m.record_id,m.payload->>'meeting_id')
       OR (convay_private.retention_entity_type(k)='Documents' AND (
        EXISTS(SELECT 1 FROM public.convay_entity_records l WHERE l.tenant_id=t AND l.entity_key='bms.meetingDocumentLinks'
         AND l.payload->>'meeting_id' IN (m.record_id,m.payload->>'meeting_id')
         AND l.payload->>'document_id' IN (rid,p->>'doc_id',p->>'document_id'))
        OR EXISTS(SELECT 1 FROM public.convay_entity_records a JOIN public.convay_entity_records l
          ON l.tenant_id=a.tenant_id AND l.entity_key='bms.meetingAgendaLinks'
           AND l.payload->>'agenda_id'=a.payload->>'agenda_id'
         WHERE a.tenant_id=t AND a.entity_key='bms.agendaDocumentLinks'
          AND a.payload->>'document_id' IN (rid,p->>'doc_id',p->>'document_id')
          AND l.payload->>'meeting_id' IN (m.record_id,m.payload->>'meeting_id'))
       ))
       OR (k='bms.agenda' AND EXISTS(SELECT 1 FROM public.convay_entity_records l
        WHERE l.tenant_id=t AND l.entity_key='bms.meetingAgendaLinks'
         AND l.payload->>'meeting_id' IN (m.record_id,m.payload->>'meeting_id')
         AND l.payload->>'agenda_id' IN (rid,p->>'agenda_id')))
      ))
    ))
   )
 )
$$;
REVOKE ALL ON FUNCTION convay_private.retention_hold_applies(uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.retention_delete_allowed(t uuid,k text,rid text,p jsonb,anchor timestamptz) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE entity_type text; rule record; years integer; found_rule boolean:=false;
BEGIN
 IF t IS NULL THEN RETURN true; END IF;
 PERFORM 1 FROM convay_private.tenants WHERE id=t FOR SHARE NOWAIT;
 IF NOT FOUND OR convay_private.retention_hold_applies(t,k,rid,p) THEN RETURN false; END IF;
 -- The separate draft workflow is limited to records created as drafts
 -- that have never left Draft. Existing records without proof default to retain.
 IF EXISTS(SELECT 1 FROM convay_private.retention_record_origins
  WHERE tenant_id=t AND entity_key=k AND record_id=rid AND draft_deletable) THEN RETURN true; END IF;
 entity_type:=convay_private.retention_entity_type(k);
 IF entity_type IS NULL OR anchor IS NULL THEN RETURN false; END IF;
 FOR rule IN SELECT v.definition FROM convay_private.governance_controls c
  JOIN convay_private.governance_control_versions v ON (v.tenant_id,v.control_id,v.revision)=(c.tenant_id,c.id,c.active_revision)
  WHERE c.tenant_id=t AND c.kind='retention' AND v.status='Active'
   AND v.definition->>'entity_type' IN (entity_type,'All Records')
   AND convay_private.report_day(v.definition->>'effective_date')<=current_date LOOP
  found_rule:=true;
  IF rule.definition->>'disposal_method'<>'Secure Delete' OR rule.definition->>'retention_period'='Permanent' THEN RETURN false; END IF;
  years:=split_part(rule.definition->>'retention_period',' ',1)::integer;
  IF anchor+make_interval(years=>years)>clock_timestamp() THEN RETURN false; END IF;
 END LOOP;
 RETURN found_rule;
END $$;
REVOKE ALL ON FUNCTION convay_private.retention_delete_allowed(uuid,text,text,jsonb,timestamptz)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.retention_link_held(t uuid,k text,p jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(
  SELECT 1 FROM public.convay_entity_records x WHERE x.tenant_id=t AND (
   (k IN ('bms.meetingDocumentLinks','bms.agendaDocumentLinks') AND x.entity_key='bms.documents'
    AND p->>'document_id' IN (x.record_id,x.payload->>'doc_id'))
   OR (k IN ('bms.meetingDocumentLinks','bms.meetingAgendaLinks') AND x.entity_key='bms.meetings'
    AND p->>'meeting_id' IN (x.record_id,x.payload->>'meeting_id'))
  ) AND convay_private.retention_hold_applies(t,x.entity_key,x.record_id,x.payload)
 )
 OR (k='bms.meetingAgendaLinks' AND EXISTS(
  SELECT 1 FROM public.convay_entity_records a JOIN public.convay_entity_records d
   ON d.tenant_id=a.tenant_id AND d.entity_key='bms.documents'
    AND a.payload->>'document_id' IN (d.record_id,d.payload->>'doc_id')
  WHERE a.tenant_id=t AND a.entity_key='bms.agendaDocumentLinks'
   AND a.payload->>'agenda_id'=p->>'agenda_id'
   AND convay_private.retention_hold_applies(t,d.entity_key,d.record_id,d.payload)
 ))
 OR (k='bms.agendaDocumentLinks' AND EXISTS(
  SELECT 1 FROM public.convay_entity_records l JOIN public.convay_entity_records m
   ON m.tenant_id=l.tenant_id AND m.entity_key='bms.meetings'
    AND l.payload->>'meeting_id' IN (m.record_id,m.payload->>'meeting_id')
  WHERE l.tenant_id=t AND l.entity_key='bms.meetingAgendaLinks'
   AND l.payload->>'agenda_id'=p->>'agenda_id'
   AND convay_private.retention_hold_applies(t,m.entity_key,m.record_id,m.payload)
 ))
$$;
REVOKE ALL ON FUNCTION convay_private.retention_link_held(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.guard_retained_record() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE link_keys text[]:=ARRAY['bms.meetingDocumentLinks','bms.agendaDocumentLinks','bms.meetingAgendaLinks'];
BEGIN
 IF TG_OP='UPDATE' AND (NEW.tenant_id,NEW.entity_key,NEW.record_id) IS DISTINCT FROM
  (OLD.tenant_id,OLD.entity_key,OLD.record_id)
  AND ((NEW.tenant_id IS NOT NULL AND convay_private.retention_entity_type(NEW.entity_key) IS NOT NULL)
    OR (OLD.tenant_id IS NOT NULL AND convay_private.retention_entity_type(OLD.entity_key) IS NOT NULL)) THEN
  RAISE EXCEPTION 'Cannot reparent a retained record' USING errcode='42501'; END IF;
 IF OLD.tenant_id IS NULL THEN
  IF TG_OP='UPDATE' THEN RETURN NEW; END IF; RETURN OLD;
 END IF;
 IF OLD.entity_key=ANY(link_keys) OR convay_private.retention_entity_type(OLD.entity_key) IS NOT NULL THEN
  PERFORM 1 FROM convay_private.tenants WHERE id=OLD.tenant_id FOR SHARE NOWAIT;
  IF NOT FOUND THEN RAISE EXCEPTION 'Retention scope unavailable' USING errcode='42501'; END IF;
 END IF;
 IF OLD.entity_key=ANY(link_keys) AND convay_private.retention_link_held(OLD.tenant_id,OLD.entity_key,OLD.payload)
  AND (TG_OP='DELETE' OR (NEW.tenant_id,NEW.entity_key,NEW.record_id,NEW.payload)
   IS DISTINCT FROM (OLD.tenant_id,OLD.entity_key,OLD.record_id,OLD.payload)) THEN
  RAISE EXCEPTION 'Legal hold prevents changing record links' USING errcode='42501';
 END IF;
 IF convay_private.retention_entity_type(OLD.entity_key) IS NOT NULL THEN
  IF TG_OP='UPDATE' THEN
   IF (NEW.tenant_id,NEW.entity_key,NEW.record_id,NEW.created_at) IS DISTINCT FROM
      (OLD.tenant_id,OLD.entity_key,OLD.record_id,OLD.created_at) THEN
    RAISE EXCEPTION 'Retained record identity is immutable' USING errcode='42501'; END IF;
   IF convay_private.retention_hold_applies(OLD.tenant_id,OLD.entity_key,OLD.record_id,OLD.payload)
    AND (NEW.payload->'meeting_id',NEW.payload->'related_meeting',NEW.payload->'source_meeting',NEW.payload->'doc_id',
      NEW.payload->'document_id',NEW.payload->'agenda_id',NEW.payload->'resolution_id')
     IS DISTINCT FROM (OLD.payload->'meeting_id',OLD.payload->'related_meeting',OLD.payload->'source_meeting',OLD.payload->'doc_id',
      OLD.payload->'document_id',OLD.payload->'agenda_id',OLD.payload->'resolution_id') THEN
    RAISE EXCEPTION 'Held record scope cannot change' USING errcode='42501'; END IF;
   IF (OLD.entity_key IN ('bms.meetings','bms.minutes','bms.resolutions','bms.documents')
       AND NEW.payload->>'approval_status' IS DISTINCT FROM 'Draft')
      OR NEW.payload->'meeting_id' IS DISTINCT FROM OLD.payload->'meeting_id' THEN
    UPDATE convay_private.retention_record_origins SET draft_deletable=false
     WHERE tenant_id=OLD.tenant_id AND entity_key=OLD.entity_key AND record_id=OLD.record_id AND draft_deletable;
   END IF;
   IF OLD.entity_key='bms.meetings' AND NEW.payload->>'approval_status' IS DISTINCT FROM 'Draft' THEN
    UPDATE convay_private.retention_record_origins o SET draft_deletable=false
     FROM public.convay_entity_records child WHERE o.tenant_id=OLD.tenant_id
      AND o.entity_key=child.entity_key AND o.record_id=child.record_id AND child.tenant_id=OLD.tenant_id
      AND child.payload->>'meeting_id' IN (OLD.record_id,OLD.payload->>'meeting_id') AND o.draft_deletable;
   END IF;
   RETURN NEW;
  END IF;
  IF NOT convay_private.retention_delete_allowed(OLD.tenant_id,OLD.entity_key,OLD.record_id,OLD.payload,OLD.updated_at) THEN
   RAISE EXCEPTION 'Legal hold or retention policy prevents deletion' USING errcode='42501'; END IF;
  IF OLD.entity_key='bms.documents' THEN
   IF EXISTS(SELECT 1 FROM public.convay_document_content c
    WHERE c.document_id IN (OLD.record_id,OLD.payload->>'doc_id')) THEN
    RAISE EXCEPTION 'Remove document content through the document transaction' USING errcode='42501'; END IF;
   INSERT INTO convay_private.retention_document_disposals(storage_path,tenant_id,document_id,document_payload,document_created_at)
    SELECT q.storage_path,OLD.tenant_id,OLD.record_id,OLD.payload,OLD.updated_at
    FROM convay_private.storage_cleanup_queue q WHERE q.document_id IN (OLD.record_id,OLD.payload->>'doc_id')
    ON CONFLICT(storage_path) DO NOTHING;
  END IF;
 END IF;
 IF TG_OP='UPDATE' THEN
  IF NEW.tenant_id IS NOT NULL AND convay_private.retention_entity_type(NEW.entity_key) IS NOT NULL AND
   (NEW.tenant_id,NEW.entity_key,NEW.record_id) IS DISTINCT FROM (OLD.tenant_id,OLD.entity_key,OLD.record_id) THEN
   RAISE EXCEPTION 'Cannot reparent a retained record' USING errcode='42501'; END IF;
  RETURN NEW;
 END IF;
 RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION convay_private.guard_retained_record() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER convay_retained_record BEFORE DELETE OR UPDATE
 ON public.convay_entity_records FOR EACH ROW EXECUTE FUNCTION convay_private.guard_retained_record();

CREATE FUNCTION convay_private.record_retention_origin() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NEW.tenant_id IS NOT NULL AND convay_private.retention_entity_type(NEW.entity_key) IS NOT NULL THEN
  INSERT INTO convay_private.retention_record_origins VALUES(NEW.tenant_id,NEW.entity_key,NEW.record_id,
   (NEW.entity_key IN ('bms.meetings','bms.minutes','bms.resolutions','bms.documents')
    AND coalesce(NEW.payload->>'approval_status'='Draft',false))
   OR (NEW.entity_key NOT IN ('bms.meetings','bms.minutes','bms.resolutions','bms.documents')
    AND EXISTS(SELECT 1 FROM public.convay_entity_records m JOIN convay_private.retention_record_origins o
      ON (o.tenant_id,o.entity_key,o.record_id)=(m.tenant_id,m.entity_key,m.record_id)
     WHERE m.tenant_id=NEW.tenant_id AND m.entity_key='bms.meetings' AND o.draft_deletable
      AND NEW.payload->>'meeting_id' IN (m.record_id,m.payload->>'meeting_id'))),
   CASE WHEN NEW.entity_key NOT IN ('bms.meetings','bms.minutes','bms.resolutions','bms.documents')
    THEN NEW.payload->>'meeting_id' ELSE NULL END)
  ON CONFLICT(tenant_id,entity_key,record_id) DO UPDATE SET draft_deletable=
   retention_record_origins.draft_deletable AND excluded.draft_deletable
   AND retention_record_origins.draft_parent_id IS NOT DISTINCT FROM excluded.draft_parent_id;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION convay_private.record_retention_origin() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER convay_record_retention_origin AFTER INSERT ON public.convay_entity_records
 FOR EACH ROW EXECUTE FUNCTION convay_private.record_retention_origin();

CREATE FUNCTION convay_private.guard_retained_document_content() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE d public.convay_entity_records%ROWTYPE; n integer;
BEGIN
 SELECT count(*) INTO n FROM public.convay_entity_records WHERE entity_key='bms.documents'
  AND (record_id=OLD.document_id OR payload->>'doc_id'=OLD.document_id) AND tenant_id IS NOT NULL;
 IF n>1 THEN RAISE EXCEPTION 'Ambiguous document scope' USING errcode='42501'; END IF;
 SELECT * INTO d FROM public.convay_entity_records WHERE entity_key='bms.documents'
  AND (record_id=OLD.document_id OR payload->>'doc_id'=OLD.document_id) AND tenant_id IS NOT NULL FOR SHARE NOWAIT;
 IF FOUND THEN
  PERFORM 1 FROM convay_private.tenants WHERE id=d.tenant_id FOR SHARE NOWAIT;
  IF NOT FOUND THEN RAISE EXCEPTION 'Retention scope unavailable' USING errcode='42501'; END IF;
  IF TG_OP='UPDATE' THEN
   IF (NEW.document_id,NEW.content,NEW.storage_path,NEW.stored_at) IS DISTINCT FROM
      (OLD.document_id,OLD.content,OLD.storage_path,OLD.stored_at)
    AND convay_private.retention_hold_applies(d.tenant_id,d.entity_key,d.record_id,d.payload) THEN
    RAISE EXCEPTION 'Legal hold prevents content replacement' USING errcode='42501'; END IF;
  ELSIF NOT convay_private.retention_delete_allowed(d.tenant_id,d.entity_key,d.record_id,d.payload,
    greatest(d.updated_at,OLD.stored_at)) THEN
   RAISE EXCEPTION 'Legal hold or retention policy prevents content deletion' USING errcode='42501';
  END IF;
  IF OLD.storage_path IS NOT NULL AND (TG_OP='DELETE' OR NEW.storage_path IS DISTINCT FROM OLD.storage_path) THEN
   INSERT INTO convay_private.retention_document_disposals VALUES(OLD.storage_path,d.tenant_id,d.record_id,d.payload,
    greatest(d.updated_at,OLD.stored_at)) ON CONFLICT(storage_path) DO NOTHING;
  END IF;
 END IF;
 IF TG_OP='UPDATE' THEN RETURN NEW; END IF; RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION convay_private.guard_retained_document_content() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER convay_retained_document_content BEFORE UPDATE OR DELETE ON public.convay_document_content
 FOR EACH ROW EXECUTE FUNCTION convay_private.guard_retained_document_content();

CREATE FUNCTION convay_private.retention_storage_delete_allowed(path text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE d public.convay_entity_records%ROWTYPE; receipt convay_private.retention_document_disposals%ROWTYPE;
 anchor timestamptz; n integer;
BEGIN
 SELECT count(*) INTO n FROM public.convay_entity_records x WHERE x.entity_key='bms.documents' AND x.tenant_id IS NOT NULL
  AND (x.record_id=split_part(path,'/',1) OR x.payload->>'doc_id'=split_part(path,'/',1)
   OR EXISTS(SELECT 1 FROM public.convay_document_content c WHERE c.storage_path=path
      AND c.document_id IN (x.record_id,x.payload->>'doc_id'))
   OR EXISTS(SELECT 1 FROM convay_private.storage_cleanup_queue q WHERE q.storage_path=path
      AND q.document_id IN (x.record_id,x.payload->>'doc_id')));
 IF n>1 THEN RETURN false; END IF;
 SELECT x.* INTO d FROM public.convay_entity_records x WHERE x.entity_key='bms.documents' AND x.tenant_id IS NOT NULL
  AND (x.record_id=split_part(path,'/',1) OR x.payload->>'doc_id'=split_part(path,'/',1)
   OR EXISTS(SELECT 1 FROM public.convay_document_content c WHERE c.storage_path=path
      AND c.document_id IN (x.record_id,x.payload->>'doc_id'))
   OR EXISTS(SELECT 1 FROM convay_private.storage_cleanup_queue q WHERE q.storage_path=path
      AND q.document_id IN (x.record_id,x.payload->>'doc_id')));
 IF FOUND THEN
  SELECT greatest(d.updated_at,(SELECT max(c.stored_at) FROM public.convay_document_content c
   WHERE c.storage_path=path AND c.document_id IN (d.record_id,d.payload->>'doc_id'))) INTO anchor;
  RETURN convay_private.retention_delete_allowed(d.tenant_id,d.entity_key,d.record_id,d.payload,anchor);
 END IF;
 SELECT * INTO receipt FROM convay_private.retention_document_disposals WHERE storage_path=path;
 IF FOUND THEN
  RETURN convay_private.retention_delete_allowed(receipt.tenant_id,'bms.documents',receipt.document_id,
    receipt.document_payload,receipt.document_created_at);
 END IF;
 -- Existing storage authorization still controls legacy and unreferenced staging objects.
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION convay_private.retention_storage_delete_allowed(text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION convay_private.retention_storage_delete_allowed(text) TO authenticated;
CREATE POLICY convay_retention_storage_delete ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated
 USING (bucket_id<>'convay-documents' OR convay_private.retention_storage_delete_allowed(name));

-- RLS alone does not constrain privileged cleanup jobs. Keep the same
-- retention check on metadata deletion for roles that bypass RLS as well.
CREATE FUNCTION convay_private.guard_retained_storage_object() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF OLD.bucket_id='convay-documents' AND NOT convay_private.retention_storage_delete_allowed(OLD.name) THEN
  RAISE EXCEPTION 'Legal hold or retention policy prevents Storage deletion' USING errcode='42501';
 END IF;
 RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION convay_private.guard_retained_storage_object() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER convay_retained_storage_object BEFORE DELETE ON storage.objects
 FOR EACH ROW EXECUTE FUNCTION convay_private.guard_retained_storage_object();
