-- AD-15. Versioned retention policies and explicit legal holds.
-- No retention policy is installed automatically and no purge job is scheduled.
CREATE TABLE convay_private.retention_records (
 scope_key text NOT NULL, tenant_id uuid, id uuid NOT NULL, kind text NOT NULL
  CHECK(kind IN ('policy','hold')), revision bigint NOT NULL CHECK(revision>0),
 PRIMARY KEY(scope_key,id), CHECK(scope_key=coalesce(tenant_id::text,'legacy'))
);
CREATE TABLE convay_private.retention_versions (
 scope_key text NOT NULL, id uuid NOT NULL, revision bigint NOT NULL CHECK(revision>0),
 record jsonb NOT NULL CHECK(jsonb_typeof(record)='object'), actor_id uuid NOT NULL,
 action text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(scope_key,id,revision),
 FOREIGN KEY(scope_key,id) REFERENCES convay_private.retention_records(scope_key,id)
);
ALTER TABLE convay_private.retention_records ADD CONSTRAINT retention_current_version
 FOREIGN KEY(scope_key,id,revision) REFERENCES convay_private.retention_versions(scope_key,id,revision)
 DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE convay_private.retention_requests (
 scope_key text NOT NULL, actor_id uuid NOT NULL, request_id uuid NOT NULL,
 intent jsonb NOT NULL, result jsonb NOT NULL, PRIMARY KEY(scope_key,actor_id,request_id)
);
ALTER TABLE convay_private.retention_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.retention_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.retention_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.retention_records,convay_private.retention_versions,
 convay_private.retention_requests FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.retention_version_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN RAISE EXCEPTION 'Retention history is immutable' USING errcode='23514'; END $$;
REVOKE ALL ON FUNCTION convay_private.retention_version_immutable() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER retention_version_immutable BEFORE UPDATE OR DELETE ON convay_private.retention_versions
 FOR EACH ROW EXECUTE FUNCTION convay_private.retention_version_immutable();
CREATE TRIGGER retention_request_immutable BEFORE UPDATE OR DELETE ON convay_private.retention_requests
 FOR EACH ROW EXECUTE FUNCTION convay_private.retention_version_immutable();

CREATE FUNCTION convay_private.retention_date(v text) RETURNS date
LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
BEGIN
 IF v IS NULL OR v !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN RETURN NULL; END IF;
 RETURN v::date;
EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN RETURN NULL;
END $$;
CREATE FUNCTION convay_private.retention_class(k text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
 SELECT CASE
 WHEN k IN ('bms.minutes','bms.minversions','bms.amendments') THEN 'Minutes'
 WHEN k='bms.resolutions' THEN 'Resolutions'
 WHEN k IN ('bms.documents','bms.docversions','bms.doc.access','bms.doc.comments','bms.doc.approvals',
  'bms.doc.threads','bms.doc.access_grants','bms.doc.approvals_v2','bms.doc.pack_links',
  'bms.doc.acknowledgements','bms.meetingDocumentLinks','bms.agendaDocumentLinks') THEN 'Documents'
 WHEN k IN ('bms.attendance','bms.quorum','bms.meetingParticipantLinks') THEN 'Attendance Records'
 WHEN k IN ('bms.meetings','bms.agenda','bms.meetingAgendaLinks','bms.boardpacks','bms.packversions',
  'bms.motions','bms.votes','bms.decisions','bms.actionitems','bms.progressupdates','bms.extensions',
  'bms.completions','bms.liveSessions','bms.meetingInteractions','bms.questions','bms.notes',
  'bms.participants','bms.rsvp','bms.conflicts','bms.polls','bms.qresponses') THEN 'Meeting Records'
 END
$$;
-- Return recorded meeting references only. A document can be linked through a
-- meeting, an agenda or a board pack. Unresolved references remain unknown.
CREATE FUNCTION convay_private.retention_meetings(t uuid,k text,i text,p jsonb) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 WITH direct AS (
  SELECT nullif(p->>'meeting_id','') AS id UNION ALL SELECT nullif(p->>'source_meeting','')
  UNION ALL SELECT nullif(p->>'source_meeting_id','')
  UNION ALL SELECT i WHERE k='bms.meetings'
 ), doc AS (
  SELECT CASE WHEN k='bms.documents' THEN i ELSE nullif(p->>'document_id','') END id
 ), links AS (
  SELECT nullif(r.payload->>'meeting_id','') id FROM public.convay_entity_records r,doc
  WHERE doc.id IS NOT NULL AND r.tenant_id IS NOT DISTINCT FROM t
   AND r.entity_key IN ('bms.meetingDocumentLinks','bms.agendaDocumentLinks','bms.doc.pack_links')
   AND r.payload->>'document_id'=doc.id
  UNION ALL
  SELECT nullif(a.payload->>'meeting_id','') FROM public.convay_entity_records l
   JOIN public.convay_entity_records a ON a.tenant_id IS NOT DISTINCT FROM t AND a.entity_key='bms.agenda'
    AND (a.record_id=l.payload->>'agenda_id' OR a.payload->>'agenda_id'=l.payload->>'agenda_id')
   ,doc WHERE doc.id IS NOT NULL AND l.tenant_id IS NOT DISTINCT FROM t
    AND l.entity_key='bms.agendaDocumentLinks' AND l.payload->>'document_id'=doc.id
 ), refs AS (SELECT id FROM direct UNION SELECT id FROM links), meetings AS (
  SELECT m.record_id,m.payload->>'meeting_id' meeting_id FROM public.convay_entity_records m
  WHERE m.tenant_id IS NOT DISTINCT FROM t AND m.entity_key='bms.meetings'
   AND EXISTS(SELECT 1 FROM refs r WHERE r.id=m.record_id OR r.id=m.payload->>'meeting_id')
 ), aliases AS (SELECT record_id id FROM meetings UNION SELECT meeting_id FROM meetings)
 SELECT coalesce(array_agg(DISTINCT id) FILTER(WHERE id IS NOT NULL AND id<>''),ARRAY[]::text[]) FROM aliases
$$;
CREATE FUNCTION convay_private.retention_held(t uuid,k text,i text,p jsonb) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE cls text:=convay_private.retention_class(k); refs text[]; h record; scopes jsonb;
BEGIN
 IF cls IS NULL THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM convay_private.retention_records r
  JOIN convay_private.retention_versions v USING(scope_key,id,revision)
  WHERE r.scope_key=coalesce(t::text,'legacy') AND r.kind='hold'
   AND v.record->>'status' IN ('Active','Under Review')) THEN RETURN false; END IF;
 refs:=convay_private.retention_meetings(t,k,i,p);
 FOR h IN SELECT v.record FROM convay_private.retention_records r
  JOIN convay_private.retention_versions v USING(scope_key,id,revision)
  WHERE r.scope_key=coalesce(t::text,'legacy') AND r.kind='hold'
   AND v.record->>'status' IN ('Active','Under Review')
 LOOP
  IF convay_private.retention_date(h.record->>'start_date') IS NULL
    OR convay_private.retention_date(h.record->>'start_date')>current_date THEN CONTINUE; END IF;
  scopes:=h.record->'record_scope';
  IF scopes ? 'All Meeting Records' OR scopes ? cls THEN RETURN true; END IF;
  IF scopes ? 'Specific Meeting' THEN
   -- Missing links cannot prove a record is outside an active hold.
   IF cardinality(refs)=0 OR h.record->>'meeting_id'=ANY(refs) THEN RETURN true; END IF;
  END IF;
 END LOOP;
 RETURN false;
END $$;
CREATE FUNCTION convay_private.retention_delete_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF convay_private.retention_class(OLD.entity_key) IS NULL THEN RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END; END IF;
 IF TG_OP='UPDATE' THEN
  IF NEW.tenant_id IS NOT DISTINCT FROM OLD.tenant_id AND NEW.entity_key IS NOT DISTINCT FROM OLD.entity_key
   AND NEW.record_id IS NOT DISTINCT FROM OLD.record_id
   AND NEW.payload->'meeting_id' IS NOT DISTINCT FROM OLD.payload->'meeting_id'
   AND NEW.payload->'source_meeting' IS NOT DISTINCT FROM OLD.payload->'source_meeting'
   AND NEW.payload->'source_meeting_id' IS NOT DISTINCT FROM OLD.payload->'source_meeting_id'
   AND NEW.payload->'document_id' IS NOT DISTINCT FROM OLD.payload->'document_id'
   AND NEW.payload->'agenda_id' IS NOT DISTINCT FROM OLD.payload->'agenda_id'
  THEN RETURN NEW; END IF;
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('convay-retention:'||coalesce(OLD.tenant_id::text,'legacy'),0));
 IF convay_private.retention_held(OLD.tenant_id,OLD.entity_key,OLD.record_id,OLD.payload) THEN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Record is subject to a legal hold' USING errcode='42501'; END IF;
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.entity_key IS DISTINCT FROM OLD.entity_key
   OR NEW.record_id IS DISTINCT FROM OLD.record_id
   OR NEW.payload->'meeting_id' IS DISTINCT FROM OLD.payload->'meeting_id'
   OR NEW.payload->'source_meeting' IS DISTINCT FROM OLD.payload->'source_meeting'
   OR NEW.payload->'source_meeting_id' IS DISTINCT FROM OLD.payload->'source_meeting_id'
   OR NEW.payload->'document_id' IS DISTINCT FROM OLD.payload->'document_id'
   OR NEW.payload->'agenda_id' IS DISTINCT FROM OLD.payload->'agenda_id' THEN
    RAISE EXCEPTION 'Legal-hold references cannot be changed' USING errcode='42501';
  END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
CREATE TRIGGER convay_retention_hold_guard BEFORE UPDATE OR DELETE ON public.convay_entity_records
 FOR EACH ROW EXECUTE FUNCTION convay_private.retention_delete_guard();

CREATE FUNCTION convay_private.retention_validate(kind text,v jsonb) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE x jsonb; d date;
BEGIN
 IF jsonb_typeof(v) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid retention record' USING errcode='22023'; END IF;
 IF kind='policy' THEN
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(v) k WHERE k NOT IN
   ('policy_name','entity_type','retention_period','disposal_method','legal_basis','effective_date','status'))
   OR length(btrim(coalesce(v->>'policy_name',''))) NOT BETWEEN 1 AND 160
   OR coalesce(v->>'entity_type','') NOT IN ('Meeting Records','Minutes','Resolutions','Documents','Attendance Records','All Records')
   OR coalesce(v->>'status','') NOT IN ('Draft','Active','Archived')
   OR length(coalesce(v->>'legal_basis',''))>4000
   OR (v ? 'retention_period' AND coalesce(v->>'retention_period','') NOT IN ('1 Year','2 Years','3 Years','5 Years','7 Years','10 Years','Permanent'))
   OR (v ? 'disposal_method' AND coalesce(v->>'disposal_method','') NOT IN ('Secure Delete','Archive','Transfer to Records Management'))
   OR (v ? 'effective_date' AND convay_private.retention_date(v->>'effective_date') IS NULL)
   OR (v->>'status'='Active' AND (NOT v ? 'retention_period' OR NOT v ? 'disposal_method' OR NOT v ? 'effective_date'))
  THEN RAISE EXCEPTION 'Invalid retention policy' USING errcode='22023'; END IF;
 ELSIF kind='hold' THEN
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(v) k WHERE k NOT IN
   ('hold_title','reference','legal_matter','record_scope','meeting_id','reason','custodian','start_date',
    'review_date','release_date','recipients','attachments','status','release_reason'))
   OR length(btrim(coalesce(v->>'hold_title',''))) NOT BETWEEN 1 AND 160
   OR length(btrim(coalesce(v->>'reference',''))) NOT BETWEEN 1 AND 180
   OR length(btrim(coalesce(v->>'reason',''))) NOT BETWEEN 1 AND 4000
   OR length(btrim(coalesce(v->>'custodian',''))) NOT BETWEEN 1 AND 180
   OR coalesce(v->>'status','') NOT IN ('Active','Under Review','Released')
   OR convay_private.retention_date(v->>'start_date') IS NULL
   OR (v ? 'review_date' AND convay_private.retention_date(v->>'review_date') IS NULL)
   OR (v ? 'release_date' AND convay_private.retention_date(v->>'release_date') IS NULL)
   OR jsonb_typeof(v->'record_scope') IS DISTINCT FROM 'array'
  THEN RAISE EXCEPTION 'Invalid legal hold' USING errcode='22023'; END IF;
  IF jsonb_array_length(v->'record_scope') NOT BETWEEN 1 AND 6 THEN
   RAISE EXCEPTION 'Legal hold scope required' USING errcode='22023'; END IF;
  FOR x IN SELECT value FROM jsonb_array_elements(v->'record_scope') LOOP
   IF jsonb_typeof(x)<>'string' OR (x#>>'{}') NOT IN
    ('All Meeting Records','Specific Meeting','Resolutions','Documents','Minutes','Attendance Records')
   THEN RAISE EXCEPTION 'Invalid legal hold scope' USING errcode='22023'; END IF;
  END LOOP;
  IF (v->'record_scope' ? 'Specific Meeting' AND length(btrim(coalesce(v->>'meeting_id',''))) NOT BETWEEN 1 AND 180)
   OR (v->>'status'='Released' AND length(btrim(coalesce(v->>'release_reason','')))<5)
  THEN RAISE EXCEPTION 'Meeting identity or release reason required' USING errcode='22023'; END IF;
 ELSE RAISE EXCEPTION 'Unknown retention record kind' USING errcode='22023'; END IF;
END $$;
CREATE FUNCTION public.convay_retention_manage(p_tenant uuid,p_kind text,p_action text,p_id uuid,
 p_expected_revision bigint,p_request_id uuid,p_record jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid; s text:=coalesce(p_tenant::text,'legacy'); h convay_private.retention_records%ROWTYPE;
 oldv jsonb; v jsonb; intent jsonb; prior convay_private.retention_requests%ROWTYPE; result jsonb; n bigint;
BEGIN
 a:=convay_private.premeeting_actor(p_tenant,'admin_retention');
 IF p_id IS NULL OR p_request_id IS NULL OR p_expected_revision IS NULL OR p_expected_revision<0
  OR p_kind IS NULL OR p_kind NOT IN ('policy','hold') OR p_action IS NULL OR p_action NOT IN ('create','revise','release')
  OR jsonb_typeof(p_record) IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Invalid retention command' USING errcode='22023'; END IF;
 intent:=jsonb_build_object('kind',p_kind,'action',p_action,'id',p_id,'revision',p_expected_revision,'record',p_record);
 PERFORM pg_advisory_xact_lock(hashtextextended('convay-retention:'||s,0));
 SELECT * INTO prior FROM convay_private.retention_requests WHERE scope_key=s AND actor_id=a AND request_id=p_request_id;
 IF FOUND THEN
  IF prior.intent IS DISTINCT FROM intent THEN RAISE EXCEPTION 'Request identity reused' USING errcode='23505'; END IF;
  RETURN prior.result;
 END IF;
 SELECT * INTO h FROM convay_private.retention_records WHERE scope_key=s AND id=p_id FOR UPDATE;
 IF p_action='create' THEN
  IF FOUND OR p_expected_revision<>0 THEN RAISE EXCEPTION 'Retention record already exists' USING errcode='40001'; END IF;
  IF p_kind='hold' AND p_record->>'status'='Released' THEN RAISE EXCEPTION 'Cannot create a released hold' USING errcode='22023'; END IF;
  v:=p_record; n:=1;
  PERFORM convay_private.retention_validate(p_kind,v);
  INSERT INTO convay_private.retention_records(scope_key,tenant_id,id,kind,revision) VALUES(s,p_tenant,p_id,p_kind,n);
 ELSE
  IF NOT FOUND OR h.kind<>p_kind OR h.revision<>p_expected_revision THEN
   RAISE EXCEPTION 'Retention revision changed' USING errcode='40001'; END IF;
  SELECT record INTO STRICT oldv FROM convay_private.retention_versions WHERE scope_key=s AND id=p_id AND revision=h.revision;
  IF p_kind='hold' AND oldv->>'status'='Released' THEN RAISE EXCEPTION 'Released hold is immutable' USING errcode='23514'; END IF;
  IF p_action='release' THEN
   IF p_kind<>'hold' OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_record) k WHERE k<>'release_reason')
    OR length(btrim(coalesce(p_record->>'release_reason','')))<5
   THEN RAISE EXCEPTION 'Explicit hold release reason required' USING errcode='22023'; END IF;
   v:=oldv||jsonb_build_object('status','Released','release_reason',p_record->>'release_reason');
  ELSE
   v:=p_record;
   IF p_kind='hold' AND (v->'record_scope' IS DISTINCT FROM oldv->'record_scope'
     OR v->'meeting_id' IS DISTINCT FROM oldv->'meeting_id' OR v->'start_date' IS DISTINCT FROM oldv->'start_date'
     OR v->'reference' IS DISTINCT FROM oldv->'reference' OR v->>'status'='Released')
   THEN RAISE EXCEPTION 'Hold scope cannot be narrowed or released by revision' USING errcode='23514'; END IF;
  END IF;
  PERFORM convay_private.retention_validate(p_kind,v);
  n:=h.revision+1;
  UPDATE convay_private.retention_records SET revision=n WHERE scope_key=s AND id=p_id;
 END IF;
 IF p_kind='hold' AND v->'record_scope' ? 'Specific Meeting' AND
  (SELECT count(*) FROM public.convay_entity_records m WHERE m.tenant_id IS NOT DISTINCT FROM p_tenant
   AND m.entity_key='bms.meetings' AND
    (m.record_id=v->>'meeting_id' OR m.payload->>'meeting_id'=v->>'meeting_id'))<>1
 THEN RAISE EXCEPTION 'Specific meeting is unavailable or ambiguous' USING errcode='42501'; END IF;
 INSERT INTO convay_private.retention_versions(scope_key,id,revision,record,actor_id,action) VALUES(s,p_id,n,v,a,p_action);
 result:=jsonb_build_object('id',p_id,'kind',p_kind,'revision',n,'record',v);
 INSERT INTO convay_private.retention_requests VALUES(s,a,p_request_id,intent,result);
 RETURN result;
END $$;
CREATE FUNCTION public.convay_retention_read(p_tenant uuid,p_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE s text:=coalesce(p_tenant::text,'legacy'); result jsonb;
BEGIN
 PERFORM convay_private.premeeting_actor(p_tenant,'admin_retention');
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',r.id,'kind',r.kind,'revision',v.revision,
  'record',v.record,'recorded_at',v.recorded_at) ORDER BY v.recorded_at DESC),'[]'::jsonb) INTO result
 FROM convay_private.retention_records r JOIN convay_private.retention_versions v USING(scope_key,id,revision)
 WHERE r.scope_key=s AND (p_id IS NULL OR r.id=p_id);
 RETURN result;
END $$;
CREATE FUNCTION public.convay_retention_history(p_tenant uuid,p_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
 PERFORM convay_private.premeeting_actor(p_tenant,'admin_retention');
 SELECT coalesce(jsonb_agg(jsonb_build_object('revision',v.revision,'record',v.record,'action',v.action,
  'actor_id',v.actor_id,'recorded_at',v.recorded_at) ORDER BY v.revision),'[]'::jsonb) INTO result
 FROM convay_private.retention_versions v WHERE v.scope_key=coalesce(p_tenant::text,'legacy') AND v.id=p_id;
 RETURN result;
END $$;
-- This is an eligibility check for retention jobs. It never deletes data.
-- Missing, permanent, non-delete or conflicting policies retain the record.
CREATE FUNCTION public.convay_retention_purge_check(p_tenant uuid,p_key text,p_id text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE r public.convay_entity_records%ROWTYPE; cls text; p record; matched integer:=0; years integer; until_date date;
BEGIN
 PERFORM convay_private.premeeting_actor(p_tenant,'admin_retention');
 IF p_key IS NULL OR p_id IS NULL OR length(p_id) NOT BETWEEN 1 AND 180
  OR convay_private.retention_class(p_key) IS NULL THEN
  RAISE EXCEPTION 'Invalid retention target' USING errcode='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('convay-retention:'||coalesce(p_tenant::text,'legacy'),0));
 SELECT * INTO r FROM public.convay_entity_records WHERE tenant_id IS NOT DISTINCT FROM p_tenant
  AND entity_key=p_key AND record_id=p_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Retention target unavailable' USING errcode='42501'; END IF;
 IF convay_private.retention_held(p_tenant,p_key,p_id,r.payload) THEN
  RETURN jsonb_build_object('eligible',false,'reason','legal_hold'); END IF;
 cls:=convay_private.retention_class(p_key);
 FOR p IN SELECT v.record FROM convay_private.retention_records h
  JOIN convay_private.retention_versions v USING(scope_key,id,revision)
  WHERE h.scope_key=coalesce(p_tenant::text,'legacy') AND h.kind='policy'
   AND v.record->>'status'='Active' AND v.record->>'entity_type' IN (cls,'All Records')
   AND convay_private.retention_date(v.record->>'effective_date')<=current_date
 LOOP
  matched:=matched+1;
  IF p.record->>'disposal_method' IS DISTINCT FROM 'Secure Delete'
   OR p.record->>'retention_period'='Permanent' THEN
   RETURN jsonb_build_object('eligible',false,'reason','retain_or_transfer'); END IF;
  years:=CASE p.record->>'retention_period' WHEN '1 Year' THEN 1 WHEN '2 Years' THEN 2 WHEN '3 Years' THEN 3
   WHEN '5 Years' THEN 5 WHEN '7 Years' THEN 7 WHEN '10 Years' THEN 10 ELSE NULL END;
  IF years IS NULL OR r.created_at IS NULL THEN RETURN jsonb_build_object('eligible',false,'reason','policy_unverified'); END IF;
  until_date:=(r.created_at+make_interval(years=>years))::date;
  IF until_date>current_date THEN RETURN jsonb_build_object('eligible',false,'reason','retention_period'); END IF;
 END LOOP;
 IF matched=0 THEN RETURN jsonb_build_object('eligible',false,'reason','no_policy'); END IF;
 RETURN jsonb_build_object('eligible',true,'reason','policy_elapsed');
END $$;
-- Apply the same hold to original document files removed through Storage.
CREATE FUNCTION convay_private.retention_storage_allowed(path text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE d public.convay_entity_records%ROWTYPE;
BEGIN
 SELECT * INTO d FROM public.convay_entity_records WHERE entity_key='bms.documents' AND record_id=split_part(path,'/',1);
 IF NOT FOUND THEN RETURN true; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('convay-retention:'||coalesce(d.tenant_id::text,'legacy'),0));
 RETURN NOT convay_private.retention_held(d.tenant_id,d.entity_key,d.record_id,d.payload);
END $$;
CREATE POLICY convay_retention_storage_delete ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated
 USING(bucket_id<>'convay-documents' OR convay_private.retention_storage_allowed(name));
-- Service roles bypass RLS. The trigger also protects the Storage metadata
-- deletion used by trusted cleanup jobs while a document is held.
CREATE FUNCTION convay_private.retention_storage_delete_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF OLD.bucket_id='convay-documents' AND NOT convay_private.retention_storage_allowed(OLD.name)
 THEN RAISE EXCEPTION 'Document file is subject to a legal hold' USING errcode='42501'; END IF;
 RETURN OLD;
END $$;
CREATE TRIGGER convay_retention_storage_guard BEFORE DELETE ON storage.objects
 FOR EACH ROW EXECUTE FUNCTION convay_private.retention_storage_delete_guard();
REVOKE ALL ON FUNCTION convay_private.retention_date(text),convay_private.retention_class(text),
 convay_private.retention_meetings(uuid,text,text,jsonb),convay_private.retention_held(uuid,text,text,jsonb),
 convay_private.retention_delete_guard(),convay_private.retention_storage_delete_guard(),convay_private.retention_validate(text,jsonb),
 convay_private.retention_storage_allowed(text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION convay_private.retention_storage_allowed(text) TO authenticated;
REVOKE ALL ON FUNCTION public.convay_retention_manage(uuid,text,text,uuid,bigint,uuid,jsonb),
 public.convay_retention_read(uuid,uuid),public.convay_retention_history(uuid,uuid),
 public.convay_retention_purge_check(uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_retention_manage(uuid,text,text,uuid,bigint,uuid,jsonb),
 public.convay_retention_read(uuid,uuid),public.convay_retention_history(uuid,uuid),
 public.convay_retention_purge_check(uuid,text,text) TO authenticated;
