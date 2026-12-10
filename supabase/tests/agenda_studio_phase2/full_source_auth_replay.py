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
install = "\n".join((candidate / f"supabase/sql/agenda_studio_phase2_{name}.sql").read_text() for name in names) + "\n" + (candidate / "supabase/sql/agenda_studio_phase3_meeting_pin.sql").read_text() + "\n" + (candidate / "supabase/sql/agenda_studio_phase2_c05_wire.sql").read_text()
before = sql(inventory, tuples=True)
sql("BEGIN;\n" + install + "\nROLLBACK;")
assert sql(inventory, tuples=True) == before, "Phase 2 catalog rollback changed original schema"
sql("BEGIN;\n" + install + "\nCOMMIT;")
after = sql(inventory, tuples=True)
allowed_functions = {"studio_authenticated_entry", "studio_guard_registry_write", "studio_guard_registry_mutation", "studio_guard_attachment_pin", "studio_attachment_object", "studio_claim_transfer_ticket", "studio_read_draft", "studio_resolve_tenant_context", "studio_dispatch_phase1_internal", "guard_agenda_role_and_parent_approval", "guard_approved_agenda_content", "enforce_entity_state_transition", "track_entity_change"}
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
