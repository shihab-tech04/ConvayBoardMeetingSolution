
-- Batch B SQL08: freeze existing approved, active-tenant board packs only.
-- Existing document ACLs, Storage RLS and tenant activation are never widened.
-- This is a metadata/receipt contract, not PDF assembly or distribution.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('convay-board-pack-batch'));

CREATE OR REPLACE FUNCTION convay_private.resolve_pack_file_reference(
 p_tenant_id uuid,p_document_id text,p_version_id text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $file$
DECLARE
 c public.convay_document_content%ROWTYPE;
 o storage.objects%ROWTYPE;
 v_actor uuid:=auth.uid();
BEGIN
 IF v_actor IS NULL OR p_tenant_id IS NULL OR p_document_id IS NULL OR p_version_id IS NULL
    OR length(p_document_id) NOT BETWEEN 1 AND 160 OR length(p_version_id) NOT BETWEEN 1 AND 160
    OR p_document_id !~ '^[a-zA-Z0-9_-]+$' OR p_version_id !~ '^[a-zA-Z0-9_-]+$'
    OR p_version_id='latest' THEN
   RAISE EXCEPTION 'Canonical document and version required' USING ERRCODE='23514';
 END IF;
 PERFORM 1 FROM convay_private.tenant_memberships m
 JOIN convay_private.tenants t ON t.id=m.tenant_id
 JOIN public.user_profiles p ON p.user_id=m.user_id
 WHERE m.tenant_id=p_tenant_id AND m.user_id=v_actor
   AND m.membership_state='active' AND m.revoked_at IS NULL AND m.revision>0
   AND t.lifecycle_state='active' AND p.account_status='active'
 FOR SHARE OF m,t,p NOWAIT;
 IF NOT FOUND OR NOT coalesce(convay_private.registry_authorized('bms.documents','read'),false)
    OR NOT coalesce(convay_private.registry_authorized('bms.docversions','read'),false)
    OR NOT coalesce(convay_private.document_scope_authorized(p_document_id,'view'),false) THEN
   RAISE EXCEPTION 'Document reference unavailable' USING ERRCODE='42501';
 END IF;
 PERFORM 1 FROM public.convay_entity_records d
 JOIN public.convay_entity_records v ON v.entity_key='bms.docversions'
    AND v.record_id=p_version_id AND v.tenant_id=d.tenant_id
    AND v.payload->>'document_id'=d.record_id AND v.payload->>'version_id'=v.record_id
 WHERE d.entity_key='bms.documents' AND d.record_id=p_document_id
   AND d.tenant_id=p_tenant_id AND d.payload->>'doc_id'=p_document_id
   AND d.payload->>'approval_status' IN ('Approved','Published')
 FOR SHARE OF d,v NOWAIT;
 IF NOT FOUND THEN RAISE EXCEPTION 'Document reference unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO c FROM public.convay_document_content
 WHERE id='file:'||p_document_id||':'||p_version_id
   AND document_id=p_document_id AND version_id=p_version_id AND content_type='original_file'
 FOR SHARE NOWAIT;
 IF NOT FOUND OR c.storage_path IS NULL
    OR split_part(c.storage_path,'/',1)<>p_document_id
    OR split_part(c.storage_path,'/',2)<>p_version_id
    OR split_part(c.storage_path,'/',3)<>'original'
    OR split_part(c.storage_path,'/',4) !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR array_length(string_to_array(c.storage_path,'/'),1)<>4
    OR NOT coalesce(convay_private.storage_tenant_member_active(c.storage_path),false) THEN
   RAISE EXCEPTION 'Document content unavailable' USING ERRCODE='42501';
 END IF;
 SELECT * INTO o FROM storage.objects
 WHERE bucket_id='convay-documents' AND name=c.storage_path
 FOR SHARE NOWAIT;
 IF NOT FOUND OR nullif(o.version,'') IS NULL OR o.metadata IS NULL
    OR coalesce(o.metadata->>'size','') !~ '^[0-9]{1,12}$'
    OR nullif(o.metadata->>'mimetype','') IS NULL
    OR NOT EXISTS (SELECT 1 FROM storage.buckets b WHERE b.id='convay-documents' AND NOT b.public)
 THEN RAISE EXCEPTION 'Private stored object unavailable' USING ERRCODE='42501'; END IF;
 -- EntryForm file default: max 5 files, 2 MB each. The authoritative
 -- object metadata (not user metadata or request fields) must match content.
 IF (o.metadata->>'size')::bigint NOT BETWEEN 1 AND 104857600
    OR c.size IS DISTINCT FROM (o.metadata->>'size')::bigint
    OR c.mime_type IS DISTINCT FROM o.metadata->>'mimetype' THEN
   RAISE EXCEPTION 'Stored file metadata or size invalid' USING ERRCODE='23514';
 END IF;
 RETURN pg_catalog.jsonb_build_object('document_id',p_document_id,'version_id',p_version_id,
   'content_id',c.id,'storage_path',c.storage_path,'storage_version',o.version,'fileName',c.file_name,'sizeBytes',c.size);
END $file$;
REVOKE ALL ON FUNCTION convay_private.resolve_pack_file_reference(uuid,text,text) FROM PUBLIC,anon,authenticated;

CREATE TABLE convay_private.meeting_pack_freezes (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
 pack_record_id text NOT NULL, pack_revision bigint NOT NULL CHECK(pack_revision>0),
 meeting_record_id text NOT NULL, meeting_revision bigint NOT NULL CHECK(meeting_revision>0),
 pins jsonb NOT NULL, ack_required boolean NOT NULL, review_deadline date,
 frozen_by uuid NOT NULL, request_id uuid NOT NULL, frozen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(pack_record_id,pack_revision), UNIQUE(frozen_by,request_id)
);
CREATE TABLE convay_private.meeting_pack_grants (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), freeze_id uuid NOT NULL REFERENCES convay_private.meeting_pack_freezes(id),
 actor_id uuid NOT NULL, request_id uuid NOT NULL, expires_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), UNIQUE(actor_id,request_id)
);
CREATE TABLE convay_private.meeting_pack_receipts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), grant_id uuid NOT NULL UNIQUE REFERENCES convay_private.meeting_pack_grants(id),
 actor_id uuid NOT NULL, authorized_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE convay_private.meeting_pack_acknowledgements (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), freeze_id uuid NOT NULL REFERENCES convay_private.meeting_pack_freezes(id),
 actor_id uuid NOT NULL, grant_id uuid NOT NULL REFERENCES convay_private.meeting_pack_grants(id),
 acknowledged_at timestamptz NOT NULL DEFAULT clock_timestamp(), UNIQUE(freeze_id,actor_id)
);
ALTER TABLE convay_private.meeting_pack_freezes ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.meeting_pack_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.meeting_pack_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.meeting_pack_acknowledgements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.meeting_pack_freezes,convay_private.meeting_pack_grants,
 convay_private.meeting_pack_receipts,convay_private.meeting_pack_acknowledgements FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.pack_pins(p public.convay_entity_records)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $pins$
DECLARE l public.convay_entity_records%ROWTYPE; ref jsonb; pins jsonb:='[]'; total bigint:=0; n int:=0;
BEGIN
 PERFORM convay_private.premeeting_actor(p.tenant_id,'doc_download');
 FOR l IN SELECT * FROM public.convay_entity_records x
  WHERE x.entity_key='bms.doc.pack_links' AND x.tenant_id=p.tenant_id
  AND x.payload->>'board_pack_id' IN (p.record_id,p.payload->>'pack_id') AND x.payload->>'link_status'='active'
  ORDER BY CASE WHEN coalesce(x.payload->>'sort_order','') ~ '^[0-9]{1,8}$' THEN (x.payload->>'sort_order')::int ELSE 2147483647 END,
   x.record_id FOR SHARE NOWAIT LOOP
  n:=n+1;
  IF n>200 OR l.payload->>'link_id' IS DISTINCT FROM l.record_id OR
    EXISTS(SELECT 1 FROM pg_catalog.jsonb_array_elements(pins) a WHERE a.value->>'document_id'=l.payload->>'document_id')
  THEN RAISE EXCEPTION 'Invalid or duplicate pack document link' USING ERRCODE='23514'; END IF;
  ref:=convay_private.resolve_pack_file_reference(p.tenant_id,l.payload->>'document_id',l.payload->>'linked_version_id');
  IF nullif(ref->>'fileName','') IS NULL OR length(ref->>'fileName')>240
     OR (ref->>'fileName') ~ '[[:cntrl:]/]' THEN
    RAISE EXCEPTION 'Invalid stored filename' USING ERRCODE='23514'; END IF;
  total:=total+(ref->>'sizeBytes')::bigint;
  IF total>104857600 THEN RAISE EXCEPTION 'Board pack exceeds 100 MiB' USING ERRCODE='23514'; END IF;
  pins:=pins||pg_catalog.jsonb_build_array(ref||pg_catalog.jsonb_build_object('link_id',l.record_id,'link_revision',l.revision));
 END LOOP;
 IF n=0 THEN RAISE EXCEPTION 'No authorized pinned pack documents' USING ERRCODE='23514'; END IF;
 RETURN pins;
END $pins$;

CREATE OR REPLACE FUNCTION convay_private.manage_meeting_pack(
 p_action text,p_tenant_id uuid,p_pack_id text,p_request_id uuid,p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $pack$
DECLARE p public.convay_entity_records%ROWTYPE; m public.convay_entity_records%ROWTYPE;
 f convay_private.meeting_pack_freezes%ROWTYPE; g convay_private.meeting_pack_grants%ROWTYPE;
 r convay_private.meeting_pack_receipts%ROWTYPE; a convay_private.meeting_pack_acknowledgements%ROWTYPE;
 actor uuid:=auth.uid(); mid text; files jsonb; pins jsonb; v_roster jsonb; deadline date; grant_id uuid; zone text;
BEGIN
 IF p_tenant_id IS NULL OR p_action NOT IN ('freeze','manifest','receipt','ack','read_ack') OR
   p_pack_id IS NULL OR length(p_pack_id) NOT BETWEEN 1 AND 180 OR p_payload IS NULL
   OR pg_catalog.jsonb_typeof(p_payload) IS DISTINCT FROM 'object' OR octet_length(p_payload::text)>8192
 THEN RAISE EXCEPTION 'Invalid tenant pack operation' USING ERRCODE='22023'; END IF;
 PERFORM convay_private.premeeting_actor(p_tenant_id,'pack_view');
 IF p_action='freeze' THEN PERFORM convay_private.premeeting_actor(p_tenant_id,'pack_publish'); END IF;
 SELECT * INTO p FROM public.convay_entity_records x WHERE x.entity_key='bms.boardpacks'
  AND x.record_id=p_pack_id AND x.tenant_id=p_tenant_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Pack unavailable' USING ERRCODE='42501'; END IF;
 mid:=p.payload->>'meeting_id';
 IF mid IS NULL OR (p.payload ? 'related_meeting' AND p.payload->>'related_meeting' IS DISTINCT FROM mid)
 THEN RAISE EXCEPTION 'Canonical pack meeting identity required' USING ERRCODE='23514'; END IF;
 SELECT * INTO m FROM public.convay_entity_records x WHERE x.entity_key='bms.meetings' AND x.tenant_id=p_tenant_id
  AND x.payload->>'meeting_id'=mid FOR UPDATE NOWAIT;
 IF NOT FOUND OR m.payload->>'approval_status' NOT IN ('Scheduled','Published') THEN
  RAISE EXCEPTION 'Scheduled meeting required' USING ERRCODE='23514'; END IF;
 SELECT * INTO p FROM public.convay_entity_records x WHERE x.entity_key='bms.boardpacks' AND x.record_id=p_pack_id
  AND x.tenant_id=p_tenant_id AND x.payload->>'meeting_id'=mid FOR UPDATE NOWAIT;
 IF NOT FOUND THEN RAISE EXCEPTION 'Pack changed concurrently' USING ERRCODE='40001'; END IF;
 v_roster:=convay_private.premeeting_roster(m);
 IF (convay_private.active_roster_finalization(m)).action IS DISTINCT FROM 'finalize'
   OR NOT EXISTS(SELECT 1 FROM convay_private.meeting_roster_confirmations c
     WHERE c.id=(convay_private.active_roster_finalization(m)).confirmation_id
      AND c.tenant_id=p_tenant_id AND c.meeting_record_id=m.record_id AND c.meeting_revision=m.revision
      AND c.roster_hash=encode(sha256(convert_to(v_roster::text,'UTF8')),'hex')
      AND c.policy_hash=encode(sha256(convert_to(convay_private.premeeting_quorum_forecast(m,v_roster)::text,'UTF8')),'hex'))
 THEN RAISE EXCEPTION 'Current finalized participant confirmation required' USING ERRCODE='23514'; END IF;
 IF p_action='freeze' THEN
   PERFORM convay_private.premeeting_manager(m);
 ELSE
   IF NOT EXISTS(SELECT 1 FROM pg_catalog.jsonb_array_elements(v_roster) x WHERE x.value->>'user_id'=actor::text AND x.value->>'response'='Accepted') THEN
    RAISE EXCEPTION 'Only current assigned participants may access pack' USING ERRCODE='42501'; END IF;
 END IF;
 pins:=convay_private.pack_pins(p);
 IF p_action='freeze' THEN
  IF p_request_id IS NULL OR coalesce(p_payload->>'expected_revision','') !~ '^[1-9][0-9]{0,17}$' THEN
    RAISE EXCEPTION 'Pack request and revision required' USING ERRCODE='22023'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(actor::text||':pack:'||p_request_id::text,0));
  SELECT * INTO f FROM convay_private.meeting_pack_freezes WHERE frozen_by=actor AND request_id=p_request_id;
  IF FOUND THEN
   IF f.pack_record_id<>p.record_id OR f.pack_revision<>(p_payload->>'expected_revision')::bigint+1
    OR f.pack_revision<>p.revision OR f.meeting_revision<>m.revision OR f.pins IS DISTINCT FROM pins
    OR p.payload->>'approval_status'<>'Published' THEN RAISE EXCEPTION 'Frozen pack intent changed' USING ERRCODE='40001'; END IF;
  ELSE
   IF p.payload->>'approval_status' IS DISTINCT FROM 'Approved' OR p.revision<>(p_payload->>'expected_revision')::bigint
    OR pg_catalog.jsonb_typeof(p.payload->'ack_required') IS DISTINCT FROM 'boolean' THEN
     RAISE EXCEPTION 'Approved pack with exact revision required' USING ERRCODE='23514'; END IF;
   IF p.payload->'ack_required'='true'::jsonb THEN
    IF coalesce(p.payload->>'review_deadline','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
     RAISE EXCEPTION 'Acknowledgement deadline required' USING ERRCODE='23514'; END IF;
    deadline:=(p.payload->>'review_deadline')::date;
    IF deadline<current_date OR deadline>(m.payload->>'meeting_date')::date THEN
     RAISE EXCEPTION 'Invalid acknowledgement deadline' USING ERRCODE='23514'; END IF;
   END IF;
   INSERT INTO convay_private.meeting_pack_freezes(tenant_id,pack_record_id,pack_revision,meeting_record_id,meeting_revision,pins,
    ack_required,review_deadline,frozen_by,request_id) VALUES(p_tenant_id,p.record_id,p.revision+1,m.record_id,m.revision,pins,
    (p.payload->>'ack_required')::boolean,deadline,actor,p_request_id) RETURNING * INTO f;
   UPDATE public.convay_entity_records SET payload=payload||pg_catalog.jsonb_build_object('approval_status','Published',
      'published_at',clock_timestamp(),'frozen_revision',f.pack_revision,'frozen_pack_id',f.id)
     WHERE entity_key='bms.boardpacks' AND record_id=p.record_id AND tenant_id=p_tenant_id AND revision=p.revision
     RETURNING * INTO p;
   IF NOT FOUND OR p.revision<>f.pack_revision THEN RAISE EXCEPTION 'Pack publication revision mismatch' USING ERRCODE='40001'; END IF;
  END IF;
  RETURN pg_catalog.jsonb_build_object('packId',p.record_id,'freezeId',f.id,'frozenRevision',f.pack_revision,'approvalStatus','Published');
 END IF;
 IF p.payload->>'approval_status' IS DISTINCT FROM 'Published' THEN RAISE EXCEPTION 'Published pack required' USING ERRCODE='23514'; END IF;
 SELECT * INTO f FROM convay_private.meeting_pack_freezes x WHERE x.pack_record_id=p.record_id AND x.tenant_id=p_tenant_id
   AND x.pack_revision=p.revision AND x.meeting_record_id=m.record_id AND x.meeting_revision=m.revision;
 IF NOT FOUND OR f.pins IS DISTINCT FROM pins THEN RAISE EXCEPTION 'Frozen material versions changed or unavailable' USING ERRCODE='40001'; END IF;
 IF p_action='read_ack' THEN
  SELECT * INTO a FROM convay_private.meeting_pack_acknowledgements x WHERE x.freeze_id=f.id AND x.actor_id=actor;
  RETURN pg_catalog.jsonb_build_object('packId',p.record_id,'frozenRevision',f.pack_revision,'ackRequired',f.ack_required,
    'acknowledged',a.id IS NOT NULL,'acknowledgementId',a.id,'acknowledgedAt',a.acknowledged_at);
 END IF;
 IF p_action='manifest' THEN
  IF p_request_id IS NULL THEN RAISE EXCEPTION 'Manifest request required' USING ERRCODE='22023'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(actor::text||':manifest:'||p_request_id::text,0));
  SELECT * INTO g FROM convay_private.meeting_pack_grants WHERE actor_id=actor AND request_id=p_request_id;
  IF FOUND THEN
   IF g.freeze_id<>f.id OR g.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'Manifest request expired or changed' USING ERRCODE='40001'; END IF;
  ELSE
   INSERT INTO convay_private.meeting_pack_grants(freeze_id,actor_id,request_id,expires_at)
    VALUES(f.id,actor,p_request_id,clock_timestamp()+interval '10 minutes') RETURNING * INTO g;
  END IF;
  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('documentId',v->>'document_id','versionId',v->>'version_id',
   'fileName',v->>'fileName','sizeBytes',v->'sizeBytes') ORDER BY n) INTO files
   FROM pg_catalog.jsonb_array_elements(f.pins) WITH ORDINALITY x(v,n);
  RETURN pg_catalog.jsonb_build_object('packId',p.record_id,'manifestId',g.id,'approvalStatus','Published',
    'frozenRevision',f.pack_revision,'expiresAt',g.expires_at,'files',files);
 END IF;
 IF coalesce(p_payload->>'manifest_id','') !~ '^[0-9a-f-]{36}$' THEN RAISE EXCEPTION 'Manifest identity required' USING ERRCODE='22023'; END IF;
 grant_id:=(p_payload->>'manifest_id')::uuid;
 SELECT * INTO g FROM convay_private.meeting_pack_grants x WHERE x.id=grant_id AND x.freeze_id=f.id AND x.actor_id=actor FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Manifest unavailable' USING ERRCODE='42501'; END IF;
 IF g.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'Manifest expired' USING ERRCODE='23514'; END IF;
 IF p_action='receipt' THEN
  INSERT INTO convay_private.meeting_pack_receipts(grant_id,actor_id) VALUES(g.id,actor) ON CONFLICT DO NOTHING;
  SELECT * INTO STRICT r FROM convay_private.meeting_pack_receipts x WHERE x.grant_id=g.id AND x.actor_id=actor;
  RETURN pg_catalog.jsonb_build_object('receiptId',r.id,'packId',p.record_id,'manifestId',g.id,'authorizationOnly',true);
 END IF;
 IF NOT f.ack_required OR f.review_deadline IS NULL THEN RAISE EXCEPTION 'Acknowledgement not applicable' USING ERRCODE='23514'; END IF;
 SELECT * INTO a FROM convay_private.meeting_pack_acknowledgements x WHERE x.freeze_id=f.id AND x.actor_id=actor;
 IF NOT FOUND THEN
  zone:=split_part(coalesce(m.payload->>'time_zone',''),' (',1);
  IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=zone) THEN RAISE EXCEPTION 'Invalid meeting timezone' USING ERRCODE='23514'; END IF;
  IF (clock_timestamp() AT TIME ZONE zone)::date>f.review_deadline OR
   NOT EXISTS(SELECT 1 FROM convay_private.meeting_pack_receipts x WHERE x.grant_id=g.id AND x.actor_id=actor)
  THEN RAISE EXCEPTION 'Acknowledgement requires current material authorization before deadline' USING ERRCODE='23514'; END IF;
  INSERT INTO convay_private.meeting_pack_acknowledgements(freeze_id,actor_id,grant_id) VALUES(f.id,actor,g.id) RETURNING * INTO a;
 END IF;
 RETURN pg_catalog.jsonb_build_object('packId',p.record_id,'frozenRevision',f.pack_revision,'acknowledged',true,
   'acknowledgementId',a.id,'acknowledgedAt',a.acknowledged_at);
END $pack$;
CREATE OR REPLACE FUNCTION public.convay_manage_meeting_pack(p_action text,p_tenant_id uuid,p_pack_id text,p_request_id uuid,p_payload jsonb)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path='' AS $api$
 SELECT convay_private.manage_meeting_pack(p_action,p_tenant_id,p_pack_id,p_request_id,p_payload)
$api$;
REVOKE ALL ON FUNCTION convay_private.pack_pins(public.convay_entity_records) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION convay_private.manage_meeting_pack(text,uuid,text,uuid,jsonb),public.convay_manage_meeting_pack(text,uuid,text,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION convay_private.manage_meeting_pack(text,uuid,text,uuid,jsonb),public.convay_manage_meeting_pack(text,uuid,text,uuid,jsonb) TO authenticated;

-- Scoped publication cannot bypass the transactionally persisted frozen pins.
CREATE OR REPLACE FUNCTION convay_private.guard_scoped_frozen_pack()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $guard$
DECLARE row_data public.convay_entity_records%ROWTYPE;
BEGIN
 IF TG_OP='INSERT' THEN row_data:=new; ELSE row_data:=old; END IF;
 IF row_data.tenant_id IS NULL THEN IF TG_OP='DELETE' THEN RETURN old; ELSE RETURN new; END IF; END IF;
 IF row_data.entity_key='bms.boardpacks' AND TG_OP<>'DELETE' AND new.payload->>'approval_status'='Published' THEN
   IF TG_OP='UPDATE' AND old.payload->>'approval_status'='Published' THEN
     IF EXISTS(SELECT 1 FROM convay_private.meeting_pack_freezes f WHERE f.pack_record_id=old.record_id AND f.tenant_id=old.tenant_id)
       AND new.payload IS DISTINCT FROM old.payload THEN RAISE EXCEPTION 'Published frozen pack requires a new controlled version' USING ERRCODE='23514'; END IF;
   ELSE
     IF TG_OP<>'UPDATE' OR old.payload->>'approval_status' IS DISTINCT FROM 'Approved'
       OR NOT EXISTS(SELECT 1 FROM convay_private.meeting_pack_freezes f WHERE f.pack_record_id=old.record_id AND f.tenant_id=old.tenant_id
         AND f.pack_revision=old.revision+1 AND f.frozen_by=auth.uid() AND f.id::text=new.payload->>'frozen_pack_id'
         AND f.pack_revision::text=new.payload->>'frozen_revision')
     THEN RAISE EXCEPTION 'Use the authorized frozen board pack publication RPC' USING ERRCODE='23514'; END IF;
   END IF;
 ELSIF row_data.entity_key='bms.doc.pack_links' THEN
   IF EXISTS(SELECT 1 FROM public.convay_entity_records p JOIN convay_private.meeting_pack_freezes f
     ON f.pack_record_id=p.record_id AND f.tenant_id=p.tenant_id AND f.pack_revision=p.revision
     WHERE p.entity_key='bms.boardpacks' AND p.tenant_id=row_data.tenant_id AND p.payload->>'approval_status'='Published'
       AND row_data.payload->>'board_pack_id' IN (p.record_id,p.payload->>'pack_id'))
   THEN RAISE EXCEPTION 'Frozen board pack links require a new controlled version' USING ERRCODE='23514'; END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN old; ELSE RETURN new; END IF;
END $guard$;
CREATE TRIGGER convay_a9_frozen_pack BEFORE INSERT OR UPDATE OR DELETE ON public.convay_entity_records
 FOR EACH ROW EXECUTE FUNCTION convay_private.guard_scoped_frozen_pack();
REVOKE ALL ON FUNCTION convay_private.guard_scoped_frozen_pack() FROM PUBLIC,anon,authenticated,service_role;

COMMIT;
