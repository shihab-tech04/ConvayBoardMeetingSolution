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

# No fixture trigger substitutions. The actual legacy functions and tracker
# must accept the narrowly scoped compatibility changes or the test fails.
names = ["frozen_round", "comments_history", "history_inbox", "submit_vote", "lifecycle", "revision", "revision_legacy_compat", "ai", "public_boundary", "transfer_gateway"]
install = "\n".join((candidate / f"supabase/sql/agenda_studio_phase2_{name}.sql").read_text() for name in names) + "\n" + (candidate / "supabase/sql/agenda_studio_phase3_meeting_pin.sql").read_text() + "\n" + (candidate / "supabase/sql/agenda_studio_phase2_c05_wire.sql").read_text() + "\n" + (candidate / "supabase/sql/agenda_studio_phase2_verified_transfer.sql").read_text() + "\n" + (candidate / "supabase/sql/agenda_studio_phase2_c05_browser.sql").read_text() + "\n" + (candidate / "supabase/sql/agenda_studio_phase2_notification_delivery.sql").read_text() + "\n" + (candidate / "supabase/sql/agenda_studio_phase2_frozen_attachment.sql").read_text() + "\n" + (candidate / "supabase/sql/agenda_studio_phase3_meeting_binding_rpc.sql").read_text() + "\n" + (candidate / "supabase/sql/agenda_studio_phase2_draft_archive.sql").read_text() + "\n" + (candidate / "supabase/sql/agenda_studio_phase2_verified_submission.sql").read_text() + "\n" + (candidate / "supabase/sql/agenda_studio_phase2_publication.sql").read_text() + "\n" + (candidate / "supabase/sql/agenda_studio_phase3_temporary_promotion.sql").read_text() + "\n" + (candidate / "supabase/sql/agenda_studio_phase3_temporary_lifecycle.sql").read_text()
release_sql = install + "\nNOTIFY pgrst, 'reload schema';\n"
before = sql(inventory, tuples=True)
sql("BEGIN;\n" + release_sql + "\nROLLBACK;")
assert sql(inventory, tuples=True) == before, "Phase 2 catalog rollback changed original schema"
sql("BEGIN;\n" + release_sql + "\nCOMMIT;")
after = sql(inventory, tuples=True)
# Every runtime enable flag must be false on the exact installed release SQL.
assert sql("select count(*) from convay_private.studio_runtime_contract c cross join lateral jsonb_each(to_jsonb(c)) f where f.key like '%_enabled' and f.value is distinct from 'false'::jsonb;", tuples=True) == "0"
assert sql("select count(*) from convay_private.studio_tenant_activation where enabled;", tuples=True) == "0"
allowed_functions = {"studio_authenticated_entry", "studio_guard_registry_write", "studio_guard_registry_mutation", "studio_guard_attachment_pin", "studio_attachment_object", "studio_claim_transfer_ticket", "studio_read_draft", "studio_resolve_tenant_context", "deny_unactivated_tenant_claim", "studio_dispatch_phase1_internal", "guard_agenda_role_and_parent_approval", "guard_approved_agenda_content", "enforce_entity_state_transition", "track_entity_change"}
missing = [json.loads(x) for x in set(before.splitlines()) - set(after.splitlines())]
for row in missing:
    assert (row[0] == "function" and row[2] in allowed_functions) or (row[0] == "constraint" and row[2].startswith("studio_")), row
assert sql("select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='convay_private' and p.proname like 'studio_%' and (has_function_privilege('anon',p.oid,'EXECUTE') or (p.proname<>'studio_authenticated_entry' and has_function_privilege('authenticated',p.oid,'EXECUTE')));", tuples=True) == "0"
assert sql("select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='convay_private' and c.relkind='r' and c.relname like 'studio_%' and (not c.relrowsecurity or has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE') or has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE'));", tuples=True) == "0"
sql("NOTIFY pgrst,'reload schema';")
time.sleep(2)
print("STUDIO_PHASE2_FULL_SOURCE_INSTALL_ROLLBACK_AND_ACL_PASS", flush=True)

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


# B02: candidate-only adoption rehearsal against the actual installed trigger
# chain. All records, people, manifests and recovery digest are LOCAL fixtures.
# Do not include this operator candidate in the exported disabled SQL package.
adoption_sql = (candidate / "supabase/sql/agenda_studio_phase2_legacy_adoption.sql").read_text()
prior_adoption_catalog = sql(inventory, tuples=True)
sql("BEGIN;\n" + adoption_sql + "\nROLLBACK;")
assert sql(inventory, tuples=True) == prior_adoption_catalog
sql("BEGIN;\n" + adoption_sql + "\nCOMMIT;")
assert sql("""select not exists (
 select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='convay_private' and p.proname in ('studio_adopt_legacy_drafts','studio_legacy_adoption_allowed')
 and (has_function_privilege('anon',p.oid,'EXECUTE') or has_function_privilege('authenticated',p.oid,'EXECUTE') or has_function_privilege('service_role',p.oid,'EXECUTE'))
 ) and not has_table_privilege('authenticated','convay_private.studio_legacy_adoption_authority','SELECT,INSERT,UPDATE,DELETE');""", tuples=True) == "t"

# Create an unscoped legacy tree as the original local Super Admin via Auth/REST;
# the restrictive tenant RLS explicitly denies unscoped writes by ordinary makers.
legacy_owner = ns["root"]["id"]
# no triggers disabled and no fake auth claims. Clone only the local draft shape.
legacy_root, legacy_child = "legacy-local-" + rid(), "legacy-local-" + rid()
legacy_payload = json.loads(sql(f"select payload::text from public.convay_entity_records where entity_key='bms.agenda' and record_id='{rootid}';", tuples=True))
for field in ("studio_root_id", "studio_version_no"):
    legacy_payload.pop(field, None)
legacy_payload.update(id=legacy_root, agenda_id=legacy_root, agenda_reference=legacy_root,
                      agenda_title="Local recovery fixture", parent_agenda_id=None, agenda_level=1,
                      display_order=1, approval_status="Draft", owner_user_id=legacy_owner)
child_payload = {**legacy_payload, "id":legacy_child,"agenda_id":legacy_child,
                 "agenda_reference":legacy_child,"agenda_title":"Local recovery child",
                 "parent_agenda_id":legacy_root,"agenda_level":2,"display_order":1}
child_payload.pop("agenda_studio", None)
for rec, payload in ((legacy_root,legacy_payload),(legacy_child,child_payload)):
    ns["rpc"]("convay_apply_entity_batch",rt,{"p_ops":[{"entity_key":"bms.agenda","action":"create","record_id":rec,"payload":payload}]})
sql(f"insert into convay_private.tenant_memberships(tenant_id,user_id,membership_role,membership_state) values('{tenant}','{legacy_owner}','tenant_admin','active');")
manifest=json.loads(sql(f"""select jsonb_agg(jsonb_build_object('record_id',record_id,'root_id','{legacy_root}','revision',revision::text,'payload_sha256',encode(sha256(convert_to(payload::text,'UTF8')),'hex')) order by record_id)::text
from public.convay_entity_records where entity_key='bms.agenda' and record_id in ('{legacy_root}','{legacy_child}') and tenant_id is null and created_by='{legacy_owner}';""",tuples=True))
assert len(manifest)==2, manifest
req_id=rid()
recovery_hash=hashlib.sha256(b"disposable local fixture only").hexdigest()
def adopt_call(entries, request_id=req_id, owner=legacy_owner, company=tenant):
    encoded=json.dumps(entries).replace("'","''")
    return f"select convay_private.studio_adopt_legacy_drafts('{company}','{owner}','{encoded}'::jsonb,'{request_id}','{recovery_hash}')::text;"
def expect_adoption_denied(statement):
    try:
        sql(statement)
    except RuntimeError:
        return
    raise AssertionError("Invalid legacy adoption unexpectedly succeeded")
def legacy_state():
    return sql(f"select jsonb_agg(to_jsonb(r) order by record_id)::text from public.convay_entity_records r where entity_key='bms.agenda' and record_id in ('{legacy_root}','{legacy_child}');",tuples=True)
original_state=legacy_state()
expect_adoption_denied(adopt_call([row for row in manifest if row["record_id"]==legacy_root],rid()))
expect_adoption_denied(adopt_call([{**manifest[0],"payload_sha256":"0"*64},manifest[1]],rid()))
expect_adoption_denied(adopt_call(manifest,rid(),checker_id))
expect_adoption_denied(adopt_call(manifest,rid(),company=foreign))
assert legacy_state()==original_state
assert sql(f"select count(*) from convay_private.studio_versions where root_id='{legacy_root}';",tuples=True)=="0"
sql("BEGIN;\n"+adopt_call(manifest)+"\nROLLBACK;")
assert legacy_state()==original_state
assert sql(f"select count(*) from convay_private.studio_versions where root_id='{legacy_root}';",tuples=True)=="0"
adopted=json.loads(sql(adopt_call(manifest),tuples=True))
assert adopted["rows"]==2 and adopted["roots"]==1 and adopted["replayed"] is False, adopted
assert json.loads(sql(adopt_call(manifest),tuples=True))["replayed"] is True
expect_adoption_denied(adopt_call(list(reversed(manifest))))
assert sql("select count(*) from convay_private.studio_legacy_adoption_authority;",tuples=True)=="0"
before_rows={row["record_id"]:row for row in json.loads(original_state)}
after_rows={row["record_id"]:row for row in json.loads(legacy_state())}
for record_id,before_row in before_rows.items():
    after_row=after_rows[record_id]
    assert after_row["tenant_id"]==tenant and after_row["created_by"]==before_row["created_by"]
    assert after_row["created_at"]==before_row["created_at"] and after_row["revision"]==before_row["revision"]+1
    for field,value in before_row["payload"].items():
        if field!="agenda_studio":
            assert after_row["payload"][field]==value, (record_id,field)
    assert after_row["payload"]["studio_root_id"]==legacy_root and after_row["payload"]["studio_version_no"]==1
adopted_scope={"request_id":rid(),"root_id":legacy_root,"version_no":1,"expected_revision":None,"tenant_id":tenant,"args":{}}
adopted_read=public_studio(ns["login"](ns["root"]),"draft_read",adopted_scope)
assert adopted_read["data"]["root"]["id"]==legacy_root
assert any(item["id"]==legacy_child for item in adopted_read["data"]["items"])
for token in (ct,ot,mt,anon):
    public_studio(token,"draft_read",adopted_scope,(401,403))
print("B02_LEGACY_ADOPTION_REAL_AUTH_ROLLBACK_REPLAY_AND_OWNER_PRESERVATION_PASS",flush=True)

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
