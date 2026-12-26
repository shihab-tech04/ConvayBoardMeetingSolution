"""Exact base-source replay, then Phase 2 catalog and real authenticated RPC tests.
No synthetic guard replacement, hosted connection, or production activation.
The local tenant and actors are the same disposable Phase 1 fixtures.
"""
from pathlib import Path
import json
import sys
import time

candidate = Path(__file__).resolve().parents[3]
phase1 = candidate / "supabase/tests/agenda_studio_phase1/full_source_auth_replay.py"
ns = {"__file__": str(phase1), "__name__": "__main__"}
exec(compile(phase1.read_text(), str(phase1), "exec"), ns)
sql, inventory, public_studio = (ns[x] for x in ("sql", "inventory", "public_studio"))
tenant, foreign, mt, ct, ot, rt, anon, rid, rootid, scoped = (ns[x] for x in ("tenant", "foreign", "mt", "ct", "ot", "rt", "anon", "rid", "rootid", "scoped"))

# The actual historical tracker must accept the narrowly scoped compatibility
# changes. The saved current audit tracker is then restored and checked exactly.
names = ["frozen_round", "comments_history", "history_inbox", "submit_vote", "lifecycle", "revision", "revision_legacy_compat", "ai", "public_boundary", "transfer_gateway"]
install = "\n".join((candidate / f"supabase/sql/agenda_studio_phase2_{name}.sql").read_text() for name in names) + "\n" + (candidate / "supabase/sql/agenda_studio_phase3_meeting_pin.sql").read_text() + "\n" + (candidate / "supabase/sql/agenda_studio_phase2_c05_wire.sql").read_text() + "\n" + (candidate / "supabase/sql/agenda_studio_phase2_verified_transfer.sql").read_text() + "\n" + (candidate / "supabase/sql/agenda_studio_phase2_c05_browser.sql").read_text() + "\n" + (candidate / "supabase/sql/agenda_studio_phase2_notification_delivery.sql").read_text() + "\n" + (candidate / "supabase/sql/agenda_studio_phase2_frozen_attachment.sql").read_text() + "\n" + (candidate / "supabase/sql/agenda_studio_phase3_meeting_binding_rpc.sql").read_text() + "\n" + (candidate / "supabase/sql/agenda_studio_phase2_draft_archive.sql").read_text() + "\n" + (candidate / "supabase/sql/agenda_studio_phase2_verified_submission.sql").read_text() + "\n" + (candidate / "supabase/sql/agenda_studio_phase2_publication.sql").read_text() + "\n" + (candidate / "supabase/sql/agenda_studio_phase3_temporary_promotion.sql").read_text() + "\n" + (candidate / "supabase/sql/agenda_studio_phase3_temporary_lifecycle.sql").read_text()
# Phase 1 already installed the setup migration. Phase 2's C05 wire replay
# replaces its dispatcher, so restore the exact later deployed dispatcher.
setup_files = list((candidate / "supabase/migrations").glob("*_convay_agenda_setup_details.sql"))
assert len(setup_files) == 1
setup_sql = setup_files[0].read_text()
dispatcher_marker = "CREATE OR REPLACE FUNCTION convay_private.studio_dispatch_phase1_internal("
assert setup_sql.count(dispatcher_marker) == 1
setup_dispatcher_sql = setup_sql[setup_sql.index(dispatcher_marker):]
classification_files = list((candidate / "supabase/migrations").glob("*_convay_agenda_classification_scoped_recipients.sql"))
assert len(classification_files) == 1
classification_sql = classification_files[0].read_text()
print_files = list((candidate / "supabase/migrations").glob("*_convay_agenda_render_print_v2.sql"))
assert len(print_files) == 1
print_sql = print_files[0].read_text()
staged_print_files = list((candidate / "supabase/migrations").glob("*_convay_agenda_render_staged_pin_v3.sql"))
assert len(staged_print_files) == 1
staged_print_sql = staged_print_files[0].read_text()
register_files = list((candidate / "supabase/migrations").glob("*_convay_agenda_scoped_register.sql"))
assert len(register_files) == 1
register_sql = register_files[0].read_text()
# These migrations depend on the Studio tables and must follow the foundation.
late_sql = []
for pattern in ("*_convay_agenda_direct_template.sql", "*_convay_agenda_frozen_history.sql", "*_convay_agenda_ai_stream_check.sql", "*_convay_agenda_library_version_projection.sql", "*_convay_agenda_frozen_library_version_label.sql", "*_convay_agenda_render_current_v4.sql"):
    files = list((candidate / "supabase/migrations").glob(pattern))
    assert len(files) == 1
    late_sql.append(files[0].read_text())
release_sql = "\n".join([install, setup_dispatcher_sql, classification_sql, print_sql, staged_print_sql, register_sql, *late_sql, "NOTIFY pgrst, 'reload schema';\n"])
replay_sql = release_sql + "\n" + ns["current_tracker"] + "\n;\n" + ns["tracker_gate"]
before = sql(inventory, tuples=True)
sql("BEGIN;\n" + replay_sql + "\nROLLBACK;")
assert sql(inventory, tuples=True) == before, "Phase 2 catalog rollback changed original schema"
sql("BEGIN;\n" + replay_sql + "\nCOMMIT;")
after = sql(inventory, tuples=True)
# Every runtime enable flag must be false on the exact installed release SQL.
assert sql("select count(*) from convay_private.studio_runtime_contract c cross join lateral jsonb_each(to_jsonb(c)) f where f.key like '%_enabled' and f.value is distinct from 'false'::jsonb;", tuples=True) == "0"
assert sql("select count(*) from convay_private.studio_tenant_activation where enabled;", tuples=True) == "0"
allowed_functions = {"studio_authenticated_entry", "studio_guard_registry_write", "studio_guard_registry_mutation", "studio_guard_attachment_pin", "studio_attachment_object", "studio_claim_transfer_ticket", "studio_read_draft", "studio_resolve_tenant_context", "deny_unactivated_tenant_claim", "studio_dispatch_phase1_internal", "guard_agenda_role_and_parent_approval", "guard_approved_agenda_content", "enforce_entity_state_transition", "track_entity_change"}
# The classification migration replaces only these reviewed Studio functions.
allowed_functions.update({"studio_recipient_eligible", "studio_validate_recipient_ids", "studio_search_recipients", "studio_frozen_capacity", "studio_prepare_render", "studio_submit_review", "studio_dispatch_revision", "studio_publication_claim", "studio_save_batch", "studio_setup_details", "studio_validate_progression"})
missing = [json.loads(x) for x in set(before.splitlines()) - set(after.splitlines())]
for row in missing:
    assert (row[0] == "function" and row[2] in allowed_functions) or (row[0] == "constraint" and row[2].startswith("studio_")), row
unexpected_function_grants = sql("select coalesce(jsonb_agg(jsonb_build_object('function',p.proname,'args',pg_get_function_identity_arguments(p.oid),'anon',has_function_privilege('anon',p.oid,'EXECUTE'),'authenticated',has_function_privilege('authenticated',p.oid,'EXECUTE')) order by p.proname),'[]'::jsonb) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='convay_private' and p.proname like 'studio_%' and (has_function_privilege('anon',p.oid,'EXECUTE') or (p.proname<>'studio_authenticated_entry' and has_function_privilege('authenticated',p.oid,'EXECUTE')));", tuples=True)
assert unexpected_function_grants == "[]", "Unexpected private function grants: " + unexpected_function_grants
assert sql("select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='convay_private' and c.relkind='r' and c.relname like 'studio_%' and (not c.relrowsecurity or has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE') or has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE'));", tuples=True) == "0"
sql("NOTIFY pgrst,'reload schema';")
time.sleep(2)
print("STUDIO_PHASE2_FULL_SOURCE_INSTALL_ROLLBACK_AND_ACL_PASS", flush=True)

# Rehearse the exact print certification migration against disposable rows.
old_assets = {"bundle_sha256":"0b0fcce52245f7afbc5da18525a1ab25a45b2b8b4a4ad23bb211c4c3fae51744",
              "css_sha256":"20afb8ded5978335ec30282df19c25f82881bfba5e5035d8f88cea12c7b8b536",
              "font_css_sha256":"ed7be96c178a0a4db12dd35bea03c35f2092fb41dfc7631fed69609033477573",
              "chromium_version":"141.0.7390.37"}
old_json = json.dumps(old_assets)
sql(f"""
BEGIN;
INSERT INTO convay_private.studio_render_certifications
  (tenant_id,locale,renderer_revision,organization,assets,enabled)
SELECT '{tenant}', l, 'convay-agenda-print-v1', '{{"name":"Fixture"}}', '{old_json}'::jsonb, true
FROM unnest(ARRAY['en','bn']) l;
{print_sql}
{print_sql}
DO $test$ BEGIN
 IF (SELECT count(*) FROM convay_private.studio_render_certifications
     WHERE tenant_id='{tenant}' AND enabled AND renderer_revision='convay-agenda-print-v2'
       AND assets->>'css_sha256'='a8f43ce2ca37f3297bc92e8a47c98abb94fa5af284af2cbb946ba2c6822e0705'
       AND organization='{{"name":"Fixture"}}'::jsonb) <> 2
 THEN RAISE EXCEPTION 'Print certification replay failed'; END IF;
END $test$;
ROLLBACK;
""")
print("STUDIO_PRINT_CERTIFICATION_V2_REPLAY_PASS", flush=True)

# Rehearse the staged-pin renderer fingerprint migration and its repeatability.
v2_assets = {**old_assets, "css_sha256": "a8f43ce2ca37f3297bc92e8a47c98abb94fa5af284af2cbb946ba2c6822e0705"}
sql(f"""
BEGIN;
INSERT INTO convay_private.studio_render_certifications
  (tenant_id,locale,renderer_revision,organization,assets,enabled)
SELECT '{tenant}', l, 'convay-agenda-print-v2', '{{"name":"Fixture"}}', '{json.dumps(v2_assets)}'::jsonb, true
FROM unnest(ARRAY['en','bn']) l;
{staged_print_sql}
{staged_print_sql}
DO $test$ BEGIN
 IF (SELECT count(*) FROM convay_private.studio_render_certifications
     WHERE tenant_id='{tenant}' AND enabled AND renderer_revision='convay-agenda-print-v3'
       AND assets->>'bundle_sha256'='152a0cbbf6b9e929de85f8e85d3de01ac0552b7f431a55a78e441e772a4b604c'
       AND organization='{{"name":"Fixture"}}'::jsonb) <> 2
 THEN RAISE EXCEPTION 'Staged pin print certification replay failed'; END IF;
END $test$;
ROLLBACK;
""")
print("STUDIO_STAGED_PIN_PRINT_CERTIFICATION_V3_REPLAY_PASS", flush=True)

# Verify the exact measured current image pair and repeatability without changing other tenants.
v4_files = list((candidate / "supabase/migrations").glob("*_convay_agenda_render_current_v4.sql"))
assert len(v4_files) == 1
v4_sql = v4_files[0].read_text()
v3_assets = {**v2_assets, "bundle_sha256": staged_print_sql.split("new_bundle constant text := '", 1)[1].split("'", 1)[0]}
sql(f"""
BEGIN;
INSERT INTO convay_private.studio_render_certifications
 (tenant_id,locale,renderer_revision,organization,assets,enabled)
SELECT '{tenant}', l, 'convay-agenda-print-v3', '{{"name":"Fixture"}}', '{json.dumps(v3_assets)}'::jsonb, true
FROM unnest(ARRAY['en','bn']) l;
{v4_sql}
{v4_sql}
DO $test$ BEGIN
 IF (SELECT count(*) FROM convay_private.studio_render_certifications
     WHERE tenant_id='{tenant}' AND enabled AND renderer_revision='convay-agenda-print-v4'
       AND assets->>'bundle_sha256'='2f64dc872a84b38e0f5ef951215816ec99295ca65aeb8de7956ec3b7c7a5a8f2'
       AND assets->>'css_sha256'='80767f182bd45544fbf41266afeb4fe4ca577b582f26ead8300a0abe7c28b557'
       AND organization='{{"name":"Fixture"}}'::jsonb)<>2
 THEN RAISE EXCEPTION 'Current print certification replay failed'; END IF;
END $test$;
ROLLBACK;
""")
print("STUDIO_CURRENT_PRINT_CERTIFICATION_V4_REPLAY_PASS", flush=True)



# Rehearse the exact Library type policy against a disposable active tenant.
# The migration must be repeatable and leave all runtime activation flags alone.
policy_files = list((candidate / "supabase/migrations").glob("*_convay_agenda_supporting_document_policy.sql"))
assert len(policy_files) == 1
policy_sql = policy_files[0].read_text()
sql(f"""
BEGIN;
INSERT INTO storage.buckets(id,name,public,file_size_limit)
 VALUES('convay-documents','convay-documents',false,15728640)
 ON CONFLICT(id) DO UPDATE SET public=false;
UPDATE convay_private.studio_runtime_contract SET phase1_enabled=true WHERE singleton;
UPDATE convay_private.studio_tenant_activation SET enabled=true WHERE tenant_id='{tenant}';
{policy_sql}
{policy_sql}
DO $test$ BEGIN
 IF (SELECT count(*) FROM convay_private.studio_publication_policy
     WHERE tenant_id='{tenant}' AND enabled AND doc_type='Supporting Document')<>1
 OR EXISTS (SELECT 1 FROM convay_private.studio_runtime_contract
     WHERE phase2_workflow_enabled OR phase2_publication_enabled OR phase2_notification_delivery_enabled)
 THEN RAISE EXCEPTION 'Library policy changed runtime gates or type'; END IF;
END $test$;
ROLLBACK;
""")
assert sql("select count(*) from convay_private.studio_publication_policy;",tuples=True)=="0"
print("STUDIO_LIBRARY_POLICY_REPLAY_AND_ROLLBACK_PASS", flush=True)

# The selected model policy grants text generation only. No credentials or
# workflow/publication activation are implied by this migration.
gemini_files = list((candidate / "supabase/migrations").glob("*_convay_agenda_gemini_policy.sql"))
assert len(gemini_files) == 1
gemini_sql = gemini_files[0].read_text()
sql(f"""
BEGIN;
UPDATE convay_private.studio_runtime_contract SET phase1_enabled=true WHERE singleton;
UPDATE convay_private.studio_tenant_activation SET enabled=true WHERE tenant_id='{tenant}';
{gemini_sql}
{gemini_sql}
DO $test$ BEGIN
 IF (SELECT count(*) FROM convay_private.studio_ai_processing WHERE tenant_id='{tenant}'
  AND provider='gemini' AND model='gemini-3.8-flash' AND enabled AND NOT attachment_analysis_enabled)<>1
 OR EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE phase2_workflow_enabled OR phase2_publication_enabled)
 THEN RAISE EXCEPTION 'Gemini policy or workflow gates changed unexpectedly'; END IF;
END $test$;
ROLLBACK;
""")
assert sql("select count(*) from convay_private.studio_ai_processing;",tuples=True)=="0"
print("STUDIO_GEMINI_POLICY_REPLAY_AND_ROLLBACK_PASS", flush=True)

# Flash-Lite may be added only to the existing authorized Gemini tenant.
lite_files = list((candidate / "supabase/migrations").glob("*_convay_agenda_gemini_lite_policy.sql"))
assert len(lite_files) == 1
assert lite_files[0].name == "20261220031627_convay_agenda_gemini_lite_policy.sql"
lite_sql = lite_files[0].read_text()
sql(f"""
BEGIN;
UPDATE convay_private.studio_runtime_contract SET phase1_enabled=true WHERE singleton;
UPDATE convay_private.studio_tenant_activation SET enabled=true WHERE tenant_id='{tenant}';
{gemini_sql}
{lite_sql}
{lite_sql}
DO $test$ BEGIN
 IF (SELECT count(*) FROM convay_private.studio_ai_processing WHERE tenant_id='{tenant}'
  AND provider='gemini' AND model IN ('gemini-3.8-flash','gemini-3.5-flash-lite')
  AND enabled AND NOT attachment_analysis_enabled)<>2
 OR EXISTS(SELECT 1 FROM convay_private.studio_ai_processing WHERE tenant_id<>'{tenant}')
 OR EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE phase2_workflow_enabled OR phase2_publication_enabled)
 THEN RAISE EXCEPTION 'Flash-Lite policy changed an unrelated grant or workflow'; END IF;
END $test$;
ROLLBACK;
""")
assert sql("select count(*) from convay_private.studio_ai_processing;",tuples=True)=="0"
print("STUDIO_GEMINI_LITE_POLICY_REPLAY_AND_ROLLBACK_PASS",flush=True)

# Exercise the exact governance setup with the actual tenant guard and existing
# grants. All fixture writes and the migration itself are rolled back.
governance_files = list((candidate / "supabase/migrations").glob("*_convay_agenda_governance_setup.sql"))
assert len(governance_files) == 1
governance_sql = governance_files[0].read_text()
# Phase 1 already installed this exact migration before replacing the function.
# Its CREATE FUNCTION is intentionally a one-time migration.
assert sql("select to_regprocedure('convay_private.studio_setup_details(uuid,text,integer,jsonb,text,jsonb,jsonb,jsonb,text)') is not null;", tuples=True) == "t"
owner_presenter_files = list((candidate / "supabase/migrations").glob("*_convay_agenda_owner_presenter.sql"))
assert len(owner_presenter_files) == 1
owner_presenter_sql = owner_presenter_files[0].read_text()
context_files = list((candidate / "supabase/migrations").glob("*_convay_agenda_ai_item_context.sql"))
assert len(context_files) == 1
context_sql = context_files[0].read_text()
hierarchy_owner_files = list((candidate / "supabase/migrations").glob("*_convay_agenda_hierarchy_owner_stamp.sql"))
assert len(hierarchy_owner_files) == 1
hierarchy_owner_sql = hierarchy_owner_files[0].read_text()
maker_id, checker_id, outsider_id = (ns[k]["id"] for k in ("maker", "checker", "outsider"))
maker_role, checker_role = ns["maker_role"], ns["checker_role"]
sql(f"""
BEGIN;
{governance_sql}
{owner_presenter_sql}
{hierarchy_owner_sql}
{context_sql}
UPDATE convay_private.tenant_memberships SET membership_role='tenant_admin'
 WHERE tenant_id='{tenant}' AND user_id='{maker_id}';
INSERT INTO public.convay_role_permissions(role_id,permission_id)
 VALUES ('{maker_role}','gov_body_view'),('{maker_role}','gov_body_manage'),('{maker_role}','agd_approve'),
        ('{checker_role}','gov_body_view') ON CONFLICT DO NOTHING;
UPDATE convay_private.studio_runtime_contract SET phase1_enabled=true WHERE singleton;
UPDATE convay_private.studio_tenant_activation SET enabled=true WHERE tenant_id='{tenant}';
{gemini_sql}
SELECT set_config('request.jwt.claim.sub','{maker_id}',true);
SET LOCAL ROLE authenticated;
DO $test$
DECLARE result jsonb; body_id text; second_body text; req jsonb; draft jsonb; draft_id text; rev text;
BEGIN
 result:=public.convay_agenda_governance('{tenant}','list');
 IF NOT (result->>'can_manage')::boolean OR jsonb_array_length(result->'bodies')<>0 THEN
  RAISE EXCEPTION 'Initial scoped catalog is invalid'; END IF;
 result:=public.convay_agenda_governance('{tenant}','create_body',NULL,'QA Board','Board');
 body_id:=result->>'changed_body_id';
 IF body_id IS NULL OR jsonb_array_length(result->'bodies')<>0 OR jsonb_array_length(result->'managed_bodies')<>1 THEN
  RAISE EXCEPTION 'Created body visibility is invalid'; END IF;
 result:=public.convay_agenda_governance('{tenant}','add_member',body_id,NULL,NULL,'{maker_id}','member');
 IF jsonb_array_length(result->'bodies')<>1 THEN RAISE EXCEPTION 'Maker body membership missing'; END IF;
 result:=public.convay_agenda_governance('{tenant}','add_member',body_id,NULL,NULL,'{checker_id}','member');
 -- Preparation must save before the governance step is completed.
 req:=jsonb_build_object('request_id',gen_random_uuid(),'tenant_id','{tenant}','root_id',NULL,
  'version_no',NULL,'expected_revision',NULL,'args',jsonb_build_object('title','Preparation without governance',
  'to_user_ids',jsonb_build_array('{checker_id}'),'cc_user_ids','[]'::jsonb,
  'reference','QA-PREP-1','fields','{{}}'::jsonb));
 draft:=public.convay_agenda_studio('setup_create',req);
 IF draft->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Incomplete draft creation failed: %',draft; END IF;
 draft_id:=draft->>'root_id'; rev:=draft->>'revision';
 req:=jsonb_build_object('request_id',gen_random_uuid(),'tenant_id','{tenant}','root_id',draft_id,
  'version_no',1,'expected_revision',rev,'args',jsonb_build_object('items',jsonb_build_array(
   jsonb_build_object('item_id',draft_id,'expected_revision',rev,'field_patch',
    jsonb_build_object('description','<p>Preparation text</p>')))));
 draft:=public.convay_agenda_studio('draft_save_batch',req);
 IF draft->>'ok' IS DISTINCT FROM 'true' OR COALESCE(draft->'data'->'root'->>'description','') NOT LIKE '%Preparation text%' THEN
  RAISE EXCEPTION 'Preparation save without governance failed: %',draft; END IF;
 -- Create and update setup fields and recipients as one authoritative operation.
 req:=jsonb_build_object('request_id',gen_random_uuid(),'tenant_id','{tenant}','root_id',NULL,
  'version_no',NULL,'expected_revision',NULL,'args',jsonb_build_object('title','Scoped setup test',
  'to_user_ids',jsonb_build_array('{checker_id}'),'cc_user_ids','[]'::jsonb,
  'reference','QA-SETUP-1','fields',jsonb_build_object('governance_body_id',body_id,
   'owner_user_id','{maker_id}','presenter_user_id','{maker_id}','meeting_type','Regular','purpose','For Review','confidentiality','Internal')));
 draft:=public.convay_agenda_studio('setup_create',req);
 IF draft->>'ok' IS DISTINCT FROM 'true' OR draft->'data'->'root'->>'governance_body_id' IS DISTINCT FROM body_id
  OR draft->'data'->'root'->>'committee' IS DISTINCT FROM 'QA Board'
  OR draft->'data'->'root'->>'agenda_reference' IS DISTINCT FROM 'QA-SETUP-1'
  OR draft->'data'->'root'->>'meeting_type' IS DISTINCT FROM 'Regular' THEN
  RAISE EXCEPTION 'Atomic setup create failed: %',draft; END IF;
 draft_id:=draft->>'root_id';rev:=draft->>'revision';
 req:=jsonb_build_object('request_id',gen_random_uuid(),'tenant_id','{tenant}','root_id',draft_id,
  'version_no',1,'expected_revision',rev,'args',jsonb_build_object('items',jsonb_build_array(
   jsonb_build_object('item_id',draft_id,'expected_revision',rev,'field_patch',
    jsonb_build_object('owner_user_id','{maker_id}','presenter_user_id','{maker_id}')))));
 draft:=public.convay_agenda_studio('draft_save_batch',req);
 IF draft->>'ok' IS DISTINCT FROM 'true' OR draft->'data'->'root'->>'presenter_user_id' IS DISTINCT FROM '{maker_id}' THEN
  RAISE EXCEPTION 'Same owner and presenter save failed: %',draft; END IF;
 rev:=draft->>'revision';
 result:=public.convay_agenda_governance('{tenant}','create_body',NULL,'Second QA Board','Board');
 second_body:=result->>'changed_body_id';
 PERFORM public.convay_agenda_governance('{tenant}','add_member',second_body,NULL,NULL,'{maker_id}','member');
 req:=jsonb_build_object('request_id',gen_random_uuid(),'tenant_id','{tenant}','root_id',draft_id,
  'version_no',1,'expected_revision',rev,'args',jsonb_build_object('title','Updated setup',
  'to_user_ids',jsonb_build_array('{maker_id}'),'cc_user_ids','[]'::jsonb,'reference','QA-SETUP-2',
  'fields',jsonb_build_object('governance_body_id',second_body,'owner_user_id','{maker_id}','presenter_user_id','{maker_id}',
    'submitting_division','Governance','meeting_type','Special','agenda_category','Financial',
    'background_summary','QA background','estimated_duration','12 min','voting_required','No')));
 draft:=public.convay_agenda_studio('setup_update',req);
 IF draft->>'ok' IS DISTINCT FROM 'true' OR draft->'data'->'root'->>'governance_body_id' IS DISTINCT FROM second_body
  OR draft->'data'->'root'->>'agenda_reference' IS DISTINCT FROM 'QA-SETUP-2'
  OR draft->'data'->'root'->'agenda_studio'->'recipients_to'->0->>'user_id' IS DISTINCT FROM '{maker_id}' THEN
  RAISE EXCEPTION 'Atomic setup update failed: %',draft; END IF;
 BEGIN
  PERFORM public.convay_agenda_governance('{tenant}','add_member',body_id,NULL,NULL,'{checker_id}','member');
  RAISE EXCEPTION 'Duplicate membership was accepted';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 BEGIN
  PERFORM public.convay_agenda_governance('{tenant}','add_member',body_id,NULL,NULL,'{outsider_id}','member');
  RAISE EXCEPTION 'Foreign member was accepted';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub','{checker_id}',true);
 result:=public.convay_agenda_governance('{tenant}','list');
 IF (result->>'can_manage')::boolean OR jsonb_array_length(result->'bodies')<>1
  OR jsonb_array_length(result->'members')<>0 THEN RAISE EXCEPTION 'Checker catalog scope invalid'; END IF;
 BEGIN
  PERFORM public.convay_agenda_governance('{tenant}','create_body',NULL,'Forbidden','Board');
  RAISE EXCEPTION 'Unprivileged management was accepted';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
  PERFORM public.convay_agenda_governance('{foreign}','list');
  RAISE EXCEPTION 'Foreign tenant was accepted';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $test$;
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','{maker_id}',true);
DO $test$
DECLARE body_id text; draft_id text; draft jsonb; ctx jsonb; item_rev bigint; child_id text; child_owner text; applied jsonb;
BEGIN
 SELECT record_id INTO STRICT draft_id FROM public.convay_entity_records
  WHERE entity_key='bms.agenda' AND tenant_id='{tenant}' AND payload->>'agenda_title'='Preparation without governance';
 draft:=convay_private.studio_read_draft('{tenant}',draft_id,1);
 BEGIN
  PERFORM convay_private.studio_validate_progression('{tenant}',draft);
  RAISE EXCEPTION 'Incomplete governance was accepted for final progression';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 SELECT record_id INTO STRICT draft_id FROM public.convay_entity_records
  WHERE entity_key='bms.agenda' AND tenant_id='{tenant}' AND payload->>'agenda_title'='Updated setup';
 draft:=convay_private.studio_read_draft('{tenant}',draft_id,1);
 SELECT revision INTO STRICT item_rev FROM public.convay_entity_records
  WHERE entity_key='bms.agenda' AND tenant_id='{tenant}' AND record_id=draft_id;
 ctx:=convay_private.studio_ai_context('{maker_id}',draft_id,1,draft_id,item_rev,'gemini','gemini-3.8-flash','current_item')->'context';
 IF ctx->>'backgroundSummary' IS DISTINCT FROM 'QA background' OR ctx->>'category' IS DISTINCT FROM 'Financial'
  OR ctx->>'meetingType' IS DISTINCT FROM 'Special' OR ctx->>'duration' IS DISTINCT FROM '12 min'
  OR ctx->>'votingRequired' IS DISTINCT FROM 'No' OR ctx ? 'recipients_to' OR ctx ? 'attachments' THEN
  RAISE EXCEPTION 'Authorized AI item context mismatch'; END IF;
 BEGIN
  PERFORM convay_private.studio_ai_context('{checker_id}',draft_id,1,draft_id,item_rev,'gemini','gemini-3.8-flash','current_item');
  RAISE EXCEPTION 'Unrelated actor was allowed AI context';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
  PERFORM convay_private.studio_ai_context('{maker_id}',draft_id,1,draft_id,item_rev+1,'gemini','gemini-3.8-flash','current_item');
  RAISE EXCEPTION 'Stale item revision was allowed AI context';
 EXCEPTION WHEN serialization_failure THEN NULL; END;
 -- Build and save a real child row, then verify AI receives the selected child
 -- fields rather than accidentally reusing root metadata.
 applied:=convay_private.studio_apply_hierarchy('{tenant}',draft_id,1,
  to_jsonb(draft->'revisions'->>draft_id),
  jsonb_build_object('action','add','title','QA child context','target_parent_id',draft_id,
   'revisions',draft->'revisions'));
 child_id:=applied->'created_ids'->>0;
 IF child_id IS NULL THEN RAISE EXCEPTION 'Child context fixture creation failed'; END IF;
 SELECT payload->>'owner_user_id' INTO STRICT child_owner FROM public.convay_entity_records
  WHERE entity_key='bms.agenda' AND tenant_id='{tenant}' AND record_id=child_id;
 IF child_owner IS DISTINCT FROM '{maker_id}' THEN RAISE EXCEPTION 'Versioned hierarchy migration did not stamp child owner'; END IF;
 applied:=convay_private.studio_save_batch('{tenant}',draft_id,1,
  to_jsonb(applied->'revisions'->>draft_id),
  jsonb_build_array(jsonb_build_object('item_id',child_id,'expected_revision',applied->'revisions'->child_id,
   'field_patch',jsonb_build_object('agenda_category','Operational','background_summary','Child-only background',
    'estimated_duration','15 min'))),NULL);
 SELECT revision INTO STRICT item_rev FROM public.convay_entity_records
  WHERE entity_key='bms.agenda' AND tenant_id='{tenant}' AND record_id=child_id;
 ctx:=convay_private.studio_ai_context('{maker_id}',draft_id,1,child_id,item_rev,'gemini','gemini-3.8-flash','current_item')->'context';
 IF ctx->>'title' IS DISTINCT FROM 'QA child context'
  OR ctx->>'backgroundSummary' IS DISTINCT FROM 'Child-only background'
  OR ctx->>'category' IS DISTINCT FROM 'Operational'
  OR ctx->>'duration' IS DISTINCT FROM '15 min' THEN
  RAISE EXCEPTION 'Selected child AI context mismatch: %',ctx; END IF;
 -- Recheck a real authorized lease without consuming it, then deny a revoked policy.
 PERFORM convay_private.studio_ai_begin('{maker_id}','88888888-8888-4888-8888-888888888888',
  draft_id,1,child_id,item_rev,'gemini','gemini-3.8-flash','current_item',false);
 IF NOT convay_private.studio_ai_check('{maker_id}','88888888-8888-4888-8888-888888888888')
  OR convay_private.studio_ai_check('{checker_id}','88888888-8888-4888-8888-888888888888') THEN
  RAISE EXCEPTION 'AI stream lease scope failed'; END IF;
 UPDATE convay_private.studio_ai_processing SET enabled=false WHERE tenant_id='{tenant}' AND provider='gemini' AND model='gemini-3.8-flash';
 IF convay_private.studio_ai_check('{maker_id}','88888888-8888-4888-8888-888888888888') THEN
  RAISE EXCEPTION 'Revoked AI stream policy was accepted'; END IF;
 UPDATE convay_private.studio_ai_processing SET enabled=true WHERE tenant_id='{tenant}' AND provider='gemini' AND model='gemini-3.8-flash';
 IF NOT convay_private.studio_ai_finish('{maker_id}','88888888-8888-4888-8888-888888888888',true)
  OR convay_private.studio_ai_check('{maker_id}','88888888-8888-4888-8888-888888888888') THEN
  RAISE EXCEPTION 'AI stream lease finalization failed'; END IF;
 IF has_function_privilege('authenticated','public.convay_agenda_ai_check(uuid,uuid)','EXECUTE')
  OR NOT has_function_privilege('service_role','public.convay_agenda_ai_check(uuid,uuid)','EXECUTE') THEN
  RAISE EXCEPTION 'AI stream check ACL failed'; END IF;
 ctx:=convay_private.studio_ai_context('{maker_id}',draft_id,1,child_id,item_rev,'gemini','gemini-3.8-flash','full_agenda')->'context';
 IF ctx->>'title' IS DISTINCT FROM 'QA child context'
  OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(ctx->'fullAgenda') x WHERE x->>'title'='QA child context')
  OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(ctx->'fullAgenda') x WHERE x->>'title'='Updated setup') THEN
  RAISE EXCEPTION 'Authorized full-agenda context mismatch: %',ctx; END IF;
 draft:=jsonb_set(draft,'{{items}}',jsonb_build_array(jsonb_build_object('id','qa-child',
  'agenda_title','QA topic','purpose','For Discussion','confidentiality','Internal',
  'voting_required','No','estimated_duration','10 min','description','QA description')));
 PERFORM convay_private.studio_validate_progression('{tenant}',draft);
 SELECT record_id INTO STRICT body_id FROM public.convay_entity_records
  WHERE entity_key='bms.govbodies' AND tenant_id='{tenant}' AND payload->>'body_name'='QA Board';
 IF NOT convay_private.studio_recipient_eligible('{tenant}','{maker_id}','{checker_id}',body_id,'Internal','to') THEN
  RAISE EXCEPTION 'Canonical checker eligibility failed'; END IF;
 BEGIN
  INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,created_by,payload)
   VALUES('bms.govbodies','GB-forged','{tenant}','{maker_id}','{{"id":"GB-forged"}}');
  RAISE EXCEPTION 'Direct scoped insert was accepted';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF has_function_privilege('authenticated','convay_private.studio_write_governance_record(uuid,uuid,text,text,jsonb)','EXECUTE')
  OR has_function_privilege('anon','public.convay_agenda_governance(uuid,text,text,text,text,uuid,text)','EXECUTE') THEN
  RAISE EXCEPTION 'Governance write ACL is too broad'; END IF;
END $test$;
ROLLBACK;
""")
assert sql("select count(*) from public.convay_entity_records where entity_key='bms.govbodies' and tenant_id='"+tenant+"';",tuples=True) == "0"
print("STUDIO_GOVERNANCE_SETUP_AUTH_AND_ROLLBACK_PASS", flush=True)

# Frozen register rows use the existing participant and classification checks.
# The governance catalog migration was rehearsed and rolled back above.
# Seed only disposable transaction-local data and roll it all back.
sql(f"""
BEGIN;
{governance_sql}
UPDATE convay_private.studio_runtime_contract SET phase1_enabled=true,phase2_workflow_enabled=true WHERE singleton;
UPDATE convay_private.studio_tenant_activation SET enabled=true WHERE tenant_id='{tenant}';
UPDATE convay_private.tenant_memberships SET membership_role='tenant_admin' WHERE tenant_id='{tenant}' AND user_id='{maker_id}';
INSERT INTO public.convay_role_permissions(role_id,permission_id)
 VALUES ('{maker_role}','gov_body_view'),('{maker_role}','gov_body_manage'),('{maker_role}','agd_approve'),
        ('{checker_role}','gov_body_view'),('{checker_role}','agd_approve') ON CONFLICT DO NOTHING;
DO $test$
DECLARE body_id text; result jsonb; content jsonb; r text:='QA-SCOPED-REGISTER'; cc_root text:='QA-SCOPED-REGISTER-CC';
BEGIN
 PERFORM set_config('request.jwt.claim.sub','{maker_id}',true);
 result:=public.convay_agenda_governance('{tenant}','create_body',NULL,'Register QA Board','Board',NULL,NULL);
 body_id:=result->>'changed_body_id';
 PERFORM public.convay_agenda_governance('{tenant}','add_member',body_id,NULL,NULL,'{maker_id}','member');
 PERFORM public.convay_agenda_governance('{tenant}','add_member',body_id,NULL,NULL,'{checker_id}','member');
 INSERT INTO convay_private.studio_versions(tenant_id,root_id,version_no,state,created_by)
 VALUES('{tenant}',r,1,'Draft','{maker_id}');
 content:=jsonb_build_object('tenant_id','{tenant}','version_no',1,
  'root',jsonb_build_object('id',r,'agenda_title','Register QA','agenda_reference',r,
    'governance_body_id',body_id,'confidentiality','Internal','purpose','For Discussion'),
  'items','[]'::jsonb,'links','[]'::jsonb,'staged_attachments','[]'::jsonb);
 INSERT INTO convay_private.studio_snapshots(tenant_id,root_id,version_no,frozen_by,content,template_key,template_revision,presentation,artifact_path,artifact_sha256,content_sha256)
 VALUES('{tenant}',r,1,'{maker_id}',content,'classic_board',1,jsonb_build_object(),'fixture.pdf',repeat('a',64),repeat('b',64));
 INSERT INTO convay_private.studio_recipients(tenant_id,root_id,version_no,user_id,kind,metadata)
 VALUES('{tenant}',r,1,'{checker_id}','to',jsonb_build_object());
 UPDATE convay_private.studio_versions SET state='Pending Approval' WHERE tenant_id='{tenant}' AND root_id=r AND version_no=1;
 INSERT INTO convay_private.studio_versions(tenant_id,root_id,version_no,state,created_by)
 VALUES('{tenant}',cc_root,1,'Draft','{maker_id}');
 INSERT INTO convay_private.studio_snapshots(tenant_id,root_id,version_no,frozen_by,content,template_key,template_revision,presentation,artifact_path,artifact_sha256,content_sha256)
 VALUES('{tenant}',cc_root,1,'{maker_id}',jsonb_set(content,ARRAY['root','id'],to_jsonb(cc_root)),'classic_board',1,jsonb_build_object(),'fixture-cc.pdf',repeat('a',64),repeat('b',64));
 INSERT INTO convay_private.studio_recipients(tenant_id,root_id,version_no,user_id,kind,metadata)
 VALUES('{tenant}',cc_root,1,'{checker_id}','cc',jsonb_build_object());
 UPDATE convay_private.studio_versions SET state='Pending Approval' WHERE tenant_id='{tenant}' AND root_id=cc_root AND version_no=1;
 result:=public.convay_agenda_studio_register('{tenant}',100,0);
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(result->'rows') x WHERE x->>'root_id'=r AND x->>'is_maker'='true')
 THEN RAISE EXCEPTION 'Maker frozen register missing: %',result; END IF;
 PERFORM set_config('request.jwt.claim.sub','{checker_id}',true);
 result:=public.convay_agenda_studio_register('{tenant}',100,0);
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(result->'rows') x WHERE x->>'root_id'=r AND x->>'pending_mine'='true')
 THEN RAISE EXCEPTION 'Checker queue missing: %',result; END IF;
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(result->'rows') x WHERE x->>'root_id'=cc_root AND x->>'is_cc'='true' AND x->>'pending_mine'='false')
 THEN RAISE EXCEPTION 'CC scope incorrect'; END IF;
 UPDATE convay_private.studio_versions SET state='Rejected' WHERE tenant_id='{tenant}' AND root_id=r AND version_no=1;
 INSERT INTO convay_private.studio_versions(tenant_id,root_id,version_no,base_version,state,created_by)
 VALUES('{tenant}',r,2,1,'Draft','{maker_id}');
 result:=public.convay_agenda_studio_register('{tenant}',100,0);
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(result->'rows') x WHERE x->>'root_id'=r AND x->>'historical'='true')
 THEN RAISE EXCEPTION 'Prior participant version missing'; END IF;
 PERFORM set_config('request.jwt.claim.sub','{maker_id}',true);
 result:=public.convay_agenda_studio_register('{tenant}',100,0);
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(result->'rows') x WHERE x->>'root_id'=r)
 THEN RAISE EXCEPTION 'Frozen version duplicated active maker draft'; END IF;
 BEGIN PERFORM public.convay_agenda_studio_register('{foreign}',100,0);
  RAISE EXCEPTION 'Foreign company accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.convay_agenda_studio_register('{tenant}',101,0);
  RAISE EXCEPTION 'Invalid page accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 IF has_function_privilege('anon','public.convay_agenda_studio_register(uuid,integer,integer)','EXECUTE')
 OR has_function_privilege('service_role','public.convay_agenda_studio_register(uuid,integer,integer)','EXECUTE')
 OR NOT has_function_privilege('authenticated','public.convay_agenda_studio_register(uuid,integer,integer)','EXECUTE')
 THEN RAISE EXCEPTION 'Register ACL incorrect'; END IF;
END $test$;
ROLLBACK;
""")
print("STUDIO_SCOPED_FROZEN_REGISTER_AUTH_AND_ROLLBACK_PASS", flush=True)


req = {"request_id":rid(), "root_id":None,"version_no":None,"expected_revision":None,"tenant_id":tenant,"args":{}}
for token in (mt,ct):
    cap=public_studio(token,"capabilities",req)["data"]
    assert cap["enabled"] is False and cap["operations"] == [] and cap["phase2_workflow_enabled"] is False
for token in (ot,rt,anon):
    public_studio(token,"capabilities",req,(401,403))
sql("update convay_private.studio_runtime_contract set phase1_enabled=true,phase2_workflow_enabled=true where singleton;")
sql(f"update convay_private.studio_tenant_activation set enabled=true where tenant_id='{tenant}';")
for token in (mt,ct):
    cap=public_studio(token,"capabilities",req)["data"]
    assert cap["enabled"] is True and "review_decision" in cap["operations"]
    assert cap["phase2_workflow_enabled"] is False and "send_submit" not in cap["operations"]
read=public_studio(mt,"draft_read",scoped({}))
assert read["data"]["root"]["id"]==rootid and read["data"]["root"]["approval_status"]=="Draft"
for token in (ct,ot,rt,anon):
    public_studio(token,"draft_read",scoped({}),(401,403))
    public_studio(token,"version_read_exact",scoped({"version_no":1}),(401,403))
# No frozen receipt, artifact or role can be manufactured from an editable draft.
public_studio(mt,"version_read_exact",scoped({"version_no":1}),(401,403))
public_studio(mt,"send_submit",scoped({},read["revision"]),(409,))
assert sql("select count(*) from convay_private.studio_snapshots;",tuples=True)=="0"
assert sql("select count(*) from convay_private.studio_revision_write_authority;",tuples=True)=="0"
save=public_studio(mt,"draft_save_batch",scoped({"items":[{"item_id":rootid,"expected_revision":read["revision"],"field_patch":{"agenda_title":"Phase 2 real Auth draft regression"}}]},read["revision"]))
assert save["ok"] is True and save["data"]["root"]["agenda_title"]=="Phase 2 real Auth draft regression",save
assert public_studio(mt,"draft_read",scoped({}))["data"]==save["data"]
sql("update convay_private.studio_runtime_contract set phase1_enabled=false,phase2_workflow_enabled=false where singleton;")
sql(f"update convay_private.studio_tenant_activation set enabled=false where tenant_id='{tenant}';")
print("STUDIO_PHASE2_REAL_AUTH_DISABLED_CAPS_DRAFT_REGRESSION_AND_FROZEN_DENIAL_PASS",flush=True)

# Real Auth / service-only C05 evidence boundary. No actual provider or hosted
# credentials: use local Storage API bytes and actual provider object version.
import hashlib
import base64
from urllib.request import Request, urlopen
service = ns["ns"]["service"]
api_base = ns["ns"]["base"]
maker_id=ns["maker"]["id"]
checker_id=ns["checker"]["id"]
sql("insert into storage.buckets(id,name,public,file_size_limit) values('agenda-staging','agenda-staging',false,15728640) on conflict (id) do update set public=false,file_size_limit=15728640;")
sql("update convay_private.studio_runtime_contract set phase1_enabled=true,private_transfer_enabled=true,c05_browser_enabled=true,private_transfer_origin='https://fixture.supabase.co' where singleton;")
sql(f"update convay_private.studio_tenant_activation set enabled=true where tenant_id='{tenant}';")
read=public_studio(mt,"draft_read",scoped({}))
raw=b"Verified transfer from real disposable Storage"
h=hashlib.sha256(raw).hexdigest()
reserve=scoped({"item_id":rootid,"file_name":"proof.txt","mime_type":"text/plain","bytes":len(raw),"sha256":h},read["revision"])
reserved=public_studio(mt,"attachment_reserve",reserve)
assert reserved["data"]["upload_url"].startswith("https://fixture.supabase.co/functions/v1/convay-agenda-transfer?ticket=")
assert reserved["status"]=="committed"
assert reserved["ok"] is True,reserved
uid=reserved["data"]["upload_id"]
path=sql(f"select storage_path from convay_private.studio_uploads where tenant_id='{tenant}' and upload_id='{uid}';",tuples=True)
def ticket_claim(url,method,expected=(200,)):
    return ns["ns"]["call"]("/rest/v1/rpc/convay_agenda_transfer_claim",service,{"p_token":url.split("ticket=")[1],"p_method":method},expected=expected,service_call=True)
assert ticket_claim(reserved["data"]["upload_url"],"PUT")["storage_path"]==path
ticket_claim(reserved["data"]["upload_url"],"PUT",(403,))
request=Request(api_base+"/storage/v1/object/agenda-staging/"+path,raw,{"apikey":service,"Authorization":"Bearer "+service,"Content-Type":"text/plain","x-upsert":"false"},method="POST")
with urlopen(request,timeout=30) as response:
    assert response.status in (200,201)
reserve_lookup=reserve|{"expected_revision":None,"args":{"lookup_request_id":reserve["request_id"],"expected_operation":"attachment_reserve","expected_version_no":1}}
recovered=public_studio(mt,"result",reserve_lookup)
assert recovered["data"]["upload_id"]==uid and recovered["revision"]==reserved["revision"]
recovery=ticket_claim(recovered["data"]["upload_url"],"PUT")
assert recovery["kind"]=="verify" and recovery["sha256"]==h and recovery["storage_path"]==path
assert ticket_claim(recovered["data"]["upload_url"],"PUT")==recovery
ticket_claim(recovered["data"]["upload_url"],"GET",(403,))
complete=scoped({"item_id":rootid,"upload_id":uid,"file_name":"proof.txt","mime_type":"text/plain","bytes":len(raw),"sha256":h,"storage_path":""},reserved["revision"])
op={"p_actor":maker_id,"p_operation":"attachment_complete","p_request":complete,"p_stage":"resolve"}
for token in (mt,ct,ot,rt,anon):
    ns["rpc"]("convay_agenda_transfer_verified_operation",token,op,(401,403,404))
def service_rpc(data,expected=(200,)):
    return ns["ns"]["call"]("/rest/v1/rpc/convay_agenda_transfer_verified_operation",service,data,expected=expected,service_call=True)
service_rpc({**op,"p_actor":checker_id},(403,))
claim=service_rpc(op)["claim"]
assert claim["actor_id"]==maker_id and claim["storage_path"]==path and claim["sha256"]==h
with urlopen(Request(api_base+"/storage/v1/object/authenticated/agenda-staging/"+path,headers={"apikey":service,"Authorization":"Bearer "+service}),timeout=30) as response:
    stored=response.read()
assert stored==raw
commit={**op,"p_stage":"commit","p_storage_version":claim["storage_version"],"p_bytes_b64":base64.b64encode(stored).decode()}
out=service_rpc(commit)["receipt"]
assert out["ok"] and out["status"]=="committed" and out["actor_id"]==maker_id and out["data"]["state"]=="verified",out
assert service_rpc(op)["receipt"]==out
assert service_rpc(commit)["receipt"]==out
lookup=complete|{"expected_revision":None,"args":{"lookup_request_id":complete["request_id"],"expected_operation":"attachment_complete","expected_version_no":1}}
assert public_studio(mt,"result",lookup)==out
assert sql(f"select count(*) from convay_private.studio_uploads where tenant_id='{tenant}' and upload_id='{uid}' and state='verified';",tuples=True)=="1"
linked=public_studio(mt,"attachment_link",scoped({"item_id":rootid,"upload_id":uid,"invalidate_template_confirmed":True},out["revision"]))
assert linked["ok"] and linked["data"]["link_id"]
preview=public_studio(mt,"attachment_read",scoped({"upload_id":uid}))
download=ticket_claim(preview["data"]["download_url"],"GET")
assert download["storage_path"]==path and download["storage_version"]==claim["storage_version"] and download["sha256"]==h
unlinked=public_studio(mt,"attachment_unlink",scoped({"item_id":rootid,"upload_id":uid,"link_id":linked["data"]["link_id"],"invalidate_template_confirmed":True},linked["revision"]))
assert unlinked["ok"]
ticket_claim(preview["data"]["download_url"],"GET",(403,))
assert sql(f"select count(*) from storage.objects where bucket_id='agenda-staging' and name='{path}';",tuples=True)=="1"
sql("update convay_private.studio_runtime_contract set phase1_enabled=false,private_transfer_enabled=false where singleton;")
assert service_rpc(op)["receipt"]==out
print("C05_REAL_STORAGE_SERVICE_VERIFICATION_AND_REPLAY_PASS",flush=True)

# Retry boundary is disabled by default and never available to browser users.
for token in (mt,ct,ot,rt,anon):
    ns["rpc"]("convay_agenda_notification_retry",token,{"p_limit":1},(401,403,404))
ns["ns"]["call"]("/rest/v1/rpc/convay_agenda_notification_retry",service,{"p_limit":1},expected=(403,),service_call=True)
print("C14_SERVICE_RETRY_DISABLED_AND_AUTH_DENIAL_PASS",flush=True)

# An ordinary authenticated draft is not an approved meeting binding source.
for token in (mt,ct,ot,rt,anon):
    public_studio(token,"meeting_bind_approved",scoped({"meeting_id":"unavailable","expected_meeting_revision":"1","agenda_root_id":rootid,"approved_version_no":1,"approved_content_sha256":"0"*64},"1"),(401,403))
print("C15_FULL_SOURCE_UNAUTHORIZED_BINDING_DENIAL_PASS",flush=True)

# Actual current legacy archive permission remains mandatory; no maker-only bypass.
sql("update convay_private.studio_runtime_contract set phase1_enabled=true,phase2_workflow_enabled=true where singleton;")
read=public_studio(mt,"draft_read",scoped({}))
archive=scoped({"soft_archive":True,"reason":"Retain abandoned draft"},read["revision"])
public_studio(mt,"version_archive",archive,(403,))
sql(f"insert into public.convay_role_permissions(role_id,permission_id) values('{ns['maker_role']}','agd_approve') on conflict do nothing;")
arch=public_studio(mt,"version_archive",archive)
assert arch["data"]["approval_status"]=="Draft" and arch["data"]["archived_at"]
assert public_studio(mt,"version_archive",archive)==arch
assert public_studio(mt,"result",archive|{"expected_revision":None,"args":{"lookup_request_id":archive["request_id"],"expected_operation":"version_archive","expected_version_no":1}})==arch
archived=public_studio(mt,"draft_read",scoped({})|{"version_no":None})
assert archived["data"]["read_only"] is True and archived["revision"]==arch["revision"] and archived["data"]["root"]["archived_at"]
for token in (ct,ot,rt,anon):
    public_studio(token,"draft_read",scoped({})|{"version_no":None},(401,403))
restore=public_studio(mt,"version_restore",scoped({"restore":True},arch["revision"]))
assert restore["data"]["archived_at"] is None and restore["data"]["approval_status"]=="Draft"
readback=public_studio(mt,"draft_read",scoped({}))
assert readback["data"]["root"]["archived_at"] is None and readback["revision"]==restore["revision"]
assert readback["data"]["root"]["agenda_title"]==read["data"]["root"]["agenda_title"]
print("C12_REAL_AUTH_DRAFT_ARCHIVE_RESTORE_PASS",flush=True)

# No browser can attest a render; local service cannot activate a disabled renderer.
submit={"p_actor":maker_id,"p_request":scoped({},readback["revision"]),"p_locale":"en","p_stage":"resolve"}
for token in (mt,ct,ot,rt,anon):
    ns["rpc"]("convay_agenda_submit_verified",token,submit,(401,403,404))
ns["ns"]["call"]("/rest/v1/rpc/convay_agenda_submit_verified",service,submit,expected=(403,),service_call=True)
print("C07_FULL_SOURCE_TRUSTED_RENDER_DISABLED_AND_AUTH_DENIAL_PASS",flush=True)

publication={"p_tenant":tenant,"p_upload":rid(),"p_stage":"resolve"}
for token in (mt,ct,ot,rt,anon):
    ns["rpc"]("convay_agenda_publication_verified",token,publication,(401,403,404))
ns["ns"]["call"]("/rest/v1/rpc/convay_agenda_publication_verified",service,publication,expected=(403,),service_call=True)
print("C07_C08_FULL_SOURCE_PUBLICATION_DISABLED_AND_AUTH_DENIAL_PASS",flush=True)

# Real authenticated HTTP callers cannot create a temporary agenda without an
# actual authorized tenant meeting and enabled C16; never trust browser scope.
temp_create={"p_meeting_id":"missing-source","p_session_id":"missing-session","p_agenda_id":"TAGD-invalid","p_interaction_id":"IA-invalid","p_title":"Temporary candidate","p_description":""}
for token in (mt,ct,ot,rt,anon):
    ns["rpc"]("convay_create_temporary_agenda",token,temp_create,(400,401,403,404))
print("C16_FULL_SOURCE_TEMPORARY_CREATE_AUTH_DENIAL_PASS",flush=True)

# Classification uses the existing editor's role and participant rules.
assert sql("""select convay_private.studio_effective_classification(
 '{"root":{"confidentiality":"Internal"},"items":[{"confidentiality":"Restricted"}]}'::jsonb
 )='Strictly Confidential';""",tuples=True)=="t"
assert sql("""select convay_private.studio_effective_classification(
 '{"root":{"confidentiality":"Internal"},"items":[{"confidentiality":"Unknown"}]}'::jsonb
 ) is null;""",tuples=True)=="t"
assert sql("select has_function_privilege('authenticated','convay_private.studio_effective_classification(jsonb)','EXECUTE');",tuples=True)=="f"
def classified_directory(conf,kind):
    request={"request_id":rid(),"root_id":None,"version_no":None,"expected_revision":None,
             "args":{"body_id":None,"confidentiality":conf,"kind":kind,"query":"","cursor":None}}
    return {x["user_id"] for x in public_studio(mt,"recipients_search",request)["data"]["recipients"]}
assert checker_id in classified_directory("Confidential","to")
assert checker_id in classified_directory("Strictly Confidential","cc")
old_type=sql(f"select user_type from public.user_profiles where user_id='{checker_id}';",tuples=True)
assert old_type in ("Internal Employee","Governance Member","External Participant","Service Account")
sql(f"update public.user_profiles set user_type='External Participant' where user_id='{checker_id}';")
try:
    assert checker_id in classified_directory("Internal","to")
    assert checker_id not in classified_directory("Confidential","to")
    assert checker_id not in classified_directory("Strictly Confidential","cc")
    assert checker_id in classified_directory("Confidential","cc")
finally:
    sql(f"update public.user_profiles set user_type='{old_type}' where user_id='{checker_id}';")
sql(f"update public.user_profiles set user_type='Service Account' where user_id='{checker_id}';")
try:
    for kind in ("to", "cc", "governance"):
        assert checker_id not in classified_directory("Internal", kind)
finally:
    sql(f"update public.user_profiles set user_type='{old_type}' where user_id='{checker_id}';")
sql(f"delete from public.convay_role_permissions where role_id='{checker_role}' and permission_id='agd_approve';")
try:
    assert checker_id not in classified_directory("Strictly Confidential","cc")
    assert checker_id in classified_directory("Strictly Confidential","governance")
    sql(f"insert into public.convay_role_permissions(role_id,permission_id) values('{checker_role}','agd_review');")
    assert checker_id in classified_directory("Strictly Confidential","cc")
finally:
    sql(f"delete from public.convay_role_permissions where role_id='{checker_role}' and permission_id='agd_review'; "
        f"insert into public.convay_role_permissions(role_id,permission_id) values('{checker_role}','agd_approve') on conflict do nothing;")
print("CLASSIFICATION_EXISTING_ROLE_AND_RECIPIENT_RULES_PASS",flush=True)

# Only the exact rehearsed, disabled SQL is exported. No fixture IDs, auth secrets
# or local data are part of the release artifacts.
if len(sys.argv) > 4:
    import subprocess
    artifact_dir = Path(sys.argv[4])
    artifact_dir.mkdir(parents=True, exist_ok=False)
    migration = artifact_dir / "agenda_studio_phase2_3_disabled.sql"
    migration.write_bytes(release_sql.encode("utf-8"))
    digest = hashlib.sha256(migration.read_bytes()).hexdigest()
    (artifact_dir / "SHA256SUMS").write_text(f"{digest}  {migration.name}\n", encoding="utf-8")
    provenance = {label: subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=checkout, text=True).strip() for label, checkout in (("baseline", Path(sys.argv[2]).resolve()), ("candidate", candidate))}
    (artifact_dir / "source.json").write_text(json.dumps(provenance, indent=2) + "\n", encoding="utf-8")

# Rehearse the bounded delivery scheduler against the disposable schema.
# No service credential is present and no external request may be issued.
scheduler_files = list((candidate / "supabase/migrations").glob("*_convay_agenda_delivery_schedule.sql"))
assert len(scheduler_files) == 1
scheduler_sql = scheduler_files[0].read_text()
sql(f"""
BEGIN;
{scheduler_sql}
{scheduler_sql}
DO $test$ DECLARE result jsonb; BEGIN
 IF (SELECT count(*) FROM cron.job WHERE jobname='convay-agenda-delivery-tick')<>1
 THEN RAISE EXCEPTION 'Delivery schedule is not idempotent'; END IF;
 IF has_function_privilege('anon','convay_private.studio_schedule_delivery_tick()','EXECUTE')
 OR has_function_privilege('authenticated','convay_private.studio_schedule_delivery_tick()','EXECUTE')
 OR has_function_privilege('service_role','convay_private.studio_schedule_delivery_tick()','EXECUTE')
 THEN RAISE EXCEPTION 'Delivery scheduler is exposed'; END IF;
 UPDATE convay_private.studio_runtime_contract
 SET phase2_workflow_enabled=false,phase2_publication_enabled=false,phase2_notification_delivery_enabled=false WHERE singleton;
 result:=convay_private.studio_schedule_delivery_tick();
 IF result->>'state'<>'disabled' OR result->>'submitted'<>'0'
 THEN RAISE EXCEPTION 'Disabled scheduler sent a request'; END IF;
 IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name='convay_agenda_worker_service_role') THEN
  UPDATE convay_private.studio_runtime_contract
  SET phase2_workflow_enabled=true,phase2_publication_enabled=true,
      private_transfer_origin='https://abcdefghijklmnopqrst.supabase.co' WHERE singleton;
  result:=convay_private.studio_schedule_delivery_tick();
  IF result->>'state'<>'secret_unavailable' OR result->>'submitted'<>'0'
  THEN RAISE EXCEPTION 'Missing credential did not prevent dispatch'; END IF;
 END IF;
END $test$;
ROLLBACK;
""")
print("C14_DELIVERY_SCHEDULE_IDEMPOTENCE_ACL_AND_DISABLED_PASS", flush=True)
