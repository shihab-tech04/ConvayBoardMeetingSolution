"""Isolated local Supabase Auth/REST regression. Never targets hosted data."""
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
ROOT = Path(__file__).resolve().parents[3]
# The older SQL-02 replay predates the C05 local prerequisite. Reuse the
# exact disposable fixture from the newer full-schema template replay so all
# checked-in migrations and their guards still run without changing either
# owner lane. Never use this local fixture against the hosted project.
fixture_path = ROOT / 'supabase/tests/v3_template_version_metadata/auth_replay.py'
newer_path = ROOT / 'supabase/tests/v3_template_definition_validation/auth_replay.py'
source = fixture_path.read_text()
newer = newer_path.read_text()
selector = 'migrations = sorted((ROOT / "supabase/migrations").glob("*.sql"))'
assert source.count(selector) == 1
# Replay the historical baseline first so this test can reproduce the defect;
# the exact registered release migration is applied below after that assertion.
source = source.replace(selector, 'migrations = [file for file in sorted((ROOT / "supabase/migrations").glob("*.sql")) if not file.name.endswith("_convay_meeting_template_copy_revision_pin.sql")]')
start = newer.index('    if file.name == "20261219153932_convay_agenda_c05_browser_activation.sql":')
end = newer.index('    if index == 0:', start)
anchor = '    source = file.read_text()\n    if index == 0:'
assert source.count(anchor) == 1
source = source.replace(anchor, '    source = file.read_text()\n' + newer[start:end] + '    if index == 0:')
fixture = {'__file__': str(fixture_path), '__name__': '__template_copy_fixture__'}
exec(compile(source, str(fixture_path), 'exec'), fixture)
sql, manage, write, read, rid = (fixture[x] for x in ('sql', 'manage', 'write', 'read', 'rid'))
root, admin, other, anon = (fixture[x] for x in ('rt', 'lt', 'ot', 'anon'))
tid, tenant_id, tenant2_id = (fixture[x] for x in ('tid', 'tenant_id', 'tenant2_id'))
definition = fixture['definition']
edited = {'steps': [
    {'id': 'details', 'title': 'Edited details', 'fields': [
        {'id': 'category', 'type': 'select', 'label': 'Category', 'options': ['Board', 'Committee'], 'required': True},
        {'id': 'title', 'type': 'text', 'label': 'Edited meeting title', 'required': False},
    ]},
    {'id': 'closing', 'title': 'Closing step', 'fields': [
        {'id': 'notes', 'type': 'textarea', 'label': 'Closing notes', 'required': False},
    ]},
]}
edited['approvals'] = {'v3_layout': {'version': 3, 'steps': [
    {'id': 'details', 'title': 'Edited details', 'sections': [{'fields': [
        {'id': 'category', 'key': 'category', 'uiType': 'select', 'label': 'Category', 'options': ['Board', 'Committee'], 'required': True},
        {'id': 'title', 'key': 'title', 'uiType': 'text', 'label': 'Edited meeting title', 'required': False,
         'condition': {'fieldKey': 'category', 'operator': 'equals', 'value': 'Board'}},
    ]}]},
    {'id': 'closing', 'title': 'Closing step', 'sections': [{'fields': [
        {'id': 'notes', 'key': 'notes', 'uiType': 'textarea', 'label': 'Closing notes', 'required': False},
    ]}]},
]}}
base = {'tenant_id': tenant_id, 'source_template_id': tid, 'source_template_revision': 2,
        'title': 'Edited copy', 'description': 'Edited description', 'definition': edited}

# Prove the bug against the unmodified baseline in an isolated tenant.
old = manage(admin, 'copy', {**base, 'request_id': rid(), 'template_key': 'copy-before-fix'})
assert read(old['template_id'], 1, admin)['definition'] == definition
assert read(old['template_id'], 1, admin)['definition'] != edited
print('BASELINE_COPY_DISCARDS_EDITS_REPRODUCED', flush=True)

# Install candidate in this disposable local stack only.
baseline_function = sql("select pg_get_functiondef('public.convay_meeting_template_manage(text,jsonb)'::regprocedure);", tuples=True)
baseline_fingerprint = sql("select md5(pg_get_functiondef('public.convay_meeting_template_manage(text,jsonb)'::regprocedure));", tuples=True)
baseline_acl = sql("select proacl::text from pg_proc where oid='public.convay_meeting_template_manage(text,jsonb)'::regprocedure;", tuples=True)
baseline_owner = sql("select pg_get_userbyid(proowner) from pg_proc where oid='public.convay_meeting_template_manage(text,jsonb)'::regprocedure;", tuples=True)
migration_files = list((ROOT / 'supabase/migrations').glob('*_convay_meeting_template_copy_revision_pin.sql'))
assert len(migration_files) == 1, 'The exact registered migration must be present'
assert migration_files[0].read_bytes() == (ROOT / 'supabase/tests/template_copy_closure/candidate.sql').read_bytes()
sql(migration_files[0].read_text())
request_id = rid()
payload = {**base, 'request_id': request_id, 'template_key': 'copy-after-fix'}
result = manage(admin, 'copy', payload)
assert result['action'] == 'copy' and result['request_id'] == request_id
assert result['tenant_id'] == tenant_id and result['revision'] == 1
copy_id = result['template_id']
assert copy_id != tid
saved = read(copy_id, 1, admin)
assert saved['definition'] == edited and saved['title'] == 'Edited copy'
assert saved['description'] == 'Edited description'
assert saved['source_template_id'] == tid and saved['source_template_revision'] == 2
assert read(tid, 2)['definition'] == definition
# Retrying a lost response yields the same ID and does not duplicate a copy.
assert manage(admin, 'copy', payload) == result
assert sql(f"select count(*) from convay_private.meeting_template_events where template_id='{copy_id}' and operation='copy';", tuples=True) == '1'
changed = manage(admin, 'copy', {**payload, 'title': 'Changed request'}, (400, 409))
assert changed.get('code') == '23505'
# Invalid edited definitions, wrong tenant, anonymous and missing pin fail.
invalid = {**base, 'request_id': rid(), 'template_key': 'copy-invalid', 'definition': {'steps': []}}
assert manage(admin, 'copy', invalid, (400, 409)).get('code') == '22023'
invalid_condition = deepcopy(edited)
invalid_condition['approvals']['v3_layout']['steps'][0]['sections'][0]['fields'][1]['condition']['fieldKey'] = 'missing-field'
assert manage(admin, 'copy', {**base, 'request_id': rid(), 'template_key': 'copy-invalid-condition', 'definition': invalid_condition}, (400, 409)).get('code') == '22023'
wrong_scope = {**base, 'request_id': rid(), 'template_key': 'copy-wrong-tenant', 'tenant_id': tenant2_id}
assert manage(admin, 'copy', wrong_scope, (401, 403)).get('code') == '42501'
manage(anon, 'copy', {**base, 'request_id': rid(), 'template_key': 'copy-anon'}, (401, 403))
no_pin = {k: v for k, v in base.items() if k != 'source_template_revision'}
assert manage(admin, 'copy', {**no_pin, 'request_id': rid(), 'template_key': 'copy-no-pin'}, (400, 409)).get('code') == '22023'
missing = {**base, 'source_template_id': rid(), 'request_id': rid(), 'template_key': 'copy-missing'}
assert manage(admin, 'copy', missing, (400, 404, 500)).get('code') == 'P0002'
# Legacy callers omitting both definition and revision retain their exact copy.
legacy = {k: v for k, v in no_pin.items() if k != 'definition'}
legacy_result = manage(admin, 'copy', {**legacy, 'request_id': rid(), 'template_key': 'copy-legacy'})
legacy_read = read(legacy_result['template_id'], 1, admin)
assert legacy_read['definition'] == definition and legacy_read['source_template_revision'] == 2
# A newer publication invalidates an uncommitted request pinned to v2; a prior
# successful request remains replayable even after the source changes.
write('publish', {'template_id': tid, 'expected_revision': 3}, token=root)
stale = manage(admin, 'copy', {**base, 'request_id': rid(), 'template_key': 'copy-stale'}, (400, 409, 500))
assert stale.get('code') == '40001'
assert manage(admin, 'copy', payload) == result
assert read(copy_id, 1, admin)['definition'] == edited
fresh = manage(admin, 'copy', {**base, 'source_template_revision': 3, 'request_id': rid(), 'template_key': 'copy-fresh'})
assert read(fresh['template_id'], 1, admin)['source_template_revision'] == 3
parallel = {**base, 'source_template_revision': 3, 'request_id': rid(), 'template_key': 'copy-parallel'}
with ThreadPoolExecutor(max_workers=2) as pool:
    parallel_results = list(pool.map(lambda _: manage(admin, 'copy', parallel), range(2)))
assert parallel_results[0] == parallel_results[1]
assert sql(f"select count(*) from convay_private.meeting_template_events where template_id='{parallel_results[0]['template_id']}' and operation='copy';", tuples=True) == '1'
assert sql("select has_function_privilege('anon','public.convay_meeting_template_manage(text,jsonb)','execute');", tuples=True) == 'f'
print('TEMPLATE_COPY_PINNED_EDITS_AUTH_REPLAY_PASS', flush=True)

# Continue the copied template into an actual company meeting draft. The
# fixture and all principals are disposable; this must never use hosted data.
rpc = fixture['rpc']
write('publish', {'template_id': copy_id, 'expected_revision': 1}, token=admin)
draft_request = rid()
draft_values = {'category': 'Board', 'title': 'Quarterly review', 'notes': 'First draft'}
draft_payload = {'request_id': draft_request, 'template_id': copy_id,
                 'template_revision': 1, 'meeting_title': 'Quarterly meeting',
                 'values': draft_values}
draft_args = {'p_action': 'create', 'p_tenant_id': tenant_id, 'p_payload': draft_payload}
draft = rpc('convay_company_meeting_drafts', admin, draft_args)
assert draft['template_id'] == copy_id and draft['template_revision'] == 1
assert draft['meeting_activation_enabled'] is False
assert rpc('convay_company_meeting_drafts', admin, draft_args) == draft
draft_id = draft['draft_id']
read_args = {'p_action': 'read', 'p_tenant_id': tenant_id, 'p_payload': {'draft_id': draft_id}}
snapshot = rpc('convay_company_draft_lifecycle', admin, read_args)['draft']
assert snapshot['template_id'] == copy_id and snapshot['template_revision'] == 1
assert snapshot['definition'] == edited and snapshot['values'] == draft_values
denied = rpc('convay_company_draft_lifecycle', other, read_args, (401, 403))
assert denied.get('code') == '42501'
changed_values = {**draft_values, 'notes': 'Updated and reopened'}
update_payload = {'request_id': rid(), 'draft_id': draft_id, 'expected_revision': snapshot['edit_revision'],
                  'meeting_title': 'Quarterly meeting', 'values': changed_values}
update_args = {'p_action': 'update', 'p_tenant_id': tenant_id, 'p_payload': update_payload}
updated = rpc('convay_company_draft_lifecycle', admin, update_args)
assert rpc('convay_company_draft_lifecycle', admin, update_args) == updated
reopened = rpc('convay_company_draft_lifecycle', admin, read_args)['draft']
assert reopened['definition'] == edited and reopened['values'] == changed_values
assert reopened['template_id'] == copy_id and reopened['template_revision'] == 1
assert reopened['edit_revision'] == snapshot['edit_revision'] + 1
# Later template changes must not mutate an existing draft's snapshot.
later = deepcopy(edited)
later['steps'][0]['title'] = 'Later template revision'
later['approvals']['v3_layout']['steps'][0]['title'] = 'Later template revision'
write('revise', {'template_id': copy_id, 'expected_revision': 1,
                 'title': 'Edited copy', 'definition': later}, token=admin)
write('publish', {'template_id': copy_id, 'expected_revision': 2}, token=admin)
assert rpc('convay_company_draft_lifecycle', admin, read_args)['draft']['definition'] == edited
print('TEMPLATE_COPY_TO_MEETING_DRAFT_AUTH_REPLAY_PASS', flush=True)

# Rehearse the narrow function rollback without deleting the added provenance
# column or any records written after the change. This is not a native backup
# restore and must not be treated as one or applied to a hosted database.
sql(baseline_function)
assert sql("select md5(pg_get_functiondef('public.convay_meeting_template_manage(text,jsonb)'::regprocedure));", tuples=True) == baseline_fingerprint
assert sql("select proacl::text from pg_proc where oid='public.convay_meeting_template_manage(text,jsonb)'::regprocedure;", tuples=True) == baseline_acl
assert sql("select pg_get_userbyid(proowner) from pg_proc where oid='public.convay_meeting_template_manage(text,jsonb)'::regprocedure;", tuples=True) == baseline_owner
assert sql("select has_function_privilege('anon','public.convay_meeting_template_manage(text,jsonb)','execute');", tuples=True) == 'f'
assert sql("select has_function_privilege('authenticated','public.convay_meeting_template_manage(text,jsonb)','execute');", tuples=True) == 't'
assert read(copy_id, 1, admin)['definition'] == edited
assert rpc('convay_company_draft_lifecycle', admin, read_args)['draft']['values'] == changed_values
assert sql("select count(*) from information_schema.columns where table_schema='convay_private' and table_name='meeting_template_catalog' and column_name='source_template_revision';", tuples=True) == '1'
print('TEMPLATE_COPY_FUNCTION_ROLLBACK_REHEARSAL_PASS', flush=True)
