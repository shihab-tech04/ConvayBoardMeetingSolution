#!/usr/bin/env bash
# Only disposable PostgreSQL container created by the isolated contract workflow.
set -euo pipefail
db="$1"
run() { docker exec "$db" psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres "$@"; }
# Load the same tested fixtures into this disposable DB; do not connect to hosted.
docker exec "$db" sh -c "sed 's/^ROLLBACK;$/COMMIT;/' /repo/supabase/tests/agenda_studio_phase1/core_unit.psql > /tmp/studio-core.psql"
# Relative includes remain rooted in the real repository fixture directory.
docker exec "$db" sh -c "sed -i 's|\\\\ir ../../sql/|\\\\i /repo/supabase/sql/|' /tmp/studio-core.psql"
run -f /tmp/studio-core.psql
actor='11111111-1111-4111-8111-111111111111'
tenant='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
checker='22222222-2222-4222-8222-222222222222'
req='10000000-0000-4000-8000-000000000001'
arg="jsonb_build_object('request_id','$req','root_id',NULL,'version_no',NULL,'expected_revision',NULL,'args',jsonb_build_object('title','Concurrent create','to_user_ids',jsonb_build_array('$checker'),'cc_user_ids','[]'::jsonb))"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
call_create() { run -qAt -c "BEGIN; SET LOCAL test.actor='$actor'; SELECT convay_private.studio_dispatch_phase1('$tenant','setup_create',$arg); COMMIT;" > "$1"; }
call_create "$tmp/a" & p1=$!
call_create "$tmp/b" & p2=$!
wait "$p1"; wait "$p2"
cmp "$tmp/a" "$tmp/b"
root="$(run -qAt -c "SELECT root_id FROM convay_private.studio_requests WHERE request_id='$req';")"
[[ -n "$root" ]]
[[ "$(run -qAt -c "SELECT count(*) FROM convay_private.studio_requests WHERE request_id='$req';")" == 1 ]]
[[ "$(run -qAt -c "SELECT count(*) FROM convay_private.studio_events WHERE data->>'request_id'='$req';")" == 1 ]]
echo 'CONCURRENT_IDENTICAL_CREATE_PASS'
edit() { local id="$1" title="$2" out="$3"; run -qAt -c "BEGIN; SET LOCAL test.actor='$actor'; SELECT convay_private.studio_dispatch_phase1('$tenant','setup_update',jsonb_build_object('request_id','$id','root_id','$root','version_no',1,'expected_revision','1','args',jsonb_build_object('title','$title','to_user_ids',jsonb_build_array('$checker'),'cc_user_ids','[]'::jsonb)))->>'outcome'; COMMIT;" > "$out"; }
edit '10000000-0000-4000-8000-000000000002' 'Edit A' "$tmp/edit-a" & p1=$!
edit '10000000-0000-4000-8000-000000000003' 'Edit B' "$tmp/edit-b" & p2=$!
wait "$p1"; wait "$p2"
[[ "$(cat "$tmp/edit-a" "$tmp/edit-b" | sort)" == "$(printf 'committed\ndefinitive_noncommit')" ]]
[[ "$(run -qAt -c "SELECT revision FROM convay_private.studio_versions WHERE tenant_id='$tenant' AND root_id='$root' AND version_no=1;")" == 2 ]]
[[ "$(run -qAt -c "SELECT count(*) FROM convay_private.studio_requests WHERE root_id='$root' AND operation='setup_update';")" == 2 ]]
echo 'CONCURRENT_STALE_EDIT_PASS'
