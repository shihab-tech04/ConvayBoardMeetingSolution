"""Exact hosted template migration replay adapter for disposable Auth lanes only.

The passed sql callable belongs to the existing loopback-only Docker fixtures.
Never import this adapter in a hosted migration runner.
"""
import hashlib
import json

MIGRATION = "20261209041330_convay_widget_sql02_sql03_template_metadata_definition_validation.sql"
MIGRATION_SHA256 = "86a3c282c95ab18e7d80db5ccab3570274f0fa516257e0cc6525d395febd19cf"
RPC = "public.convay_meeting_template_manage(text,jsonb)"
OLD_RPC_MD5 = "64f3a7194f8faa8187197729f68c0f7f"
HOSTED_ACL = "{postgres=X/postgres,authenticated=X/postgres}"
LOCAL_PLATFORM_ACL = "{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}"
EXPECTED = {
    "convay_private.validate_meeting_template_definition(jsonb)": ["5fa1dfff1478296640a55f403e3e128a", "{postgres=X/postgres}", "postgres"],
    "convay_private.prevent_template_version_mutation()": ["a71c677690dade268b0c3dc0068c0e0d", "{postgres=X/postgres}", "postgres"],
    "convay_private.snapshot_template_version_metadata()": ["4397ae2bec7dad8ff1f75b5ae144cafd", "{postgres=X/postgres}", "postgres"],
    RPC: ["5db2e3d4dfe538629cdbf0f687133e59", HOSTED_ACL, "postgres"],
}


def metadata(sql, signature):
    return json.loads(sql(
        "select jsonb_build_array(md5(pg_get_functiondef(p.oid)),p.proacl::text,"
        "pg_get_userbyid(p.proowner)) from pg_proc p where p.oid='" + signature + "'::regprocedure;",
        tuples=True,
    ))


def prepare(file, sql):
    if file.name != MIGRATION:
        return
    assert hashlib.sha256(file.read_bytes()).hexdigest() == MIGRATION_SHA256, "Hosted SQL source changed"
    actual = metadata(sql, RPC)
    if actual == [OLD_RPC_MD5, LOCAL_PLATFORM_ACL, "postgres"]:
        # The disposable platform grants service_role by default. The actual
        # pre-release hosted ACL does not. Reproduce that baseline precisely;
        # do not change the migration, hosted grants, or its exact preconditions.
        sql("REVOKE EXECUTE ON FUNCTION " + RPC + " FROM service_role;")
        print("ISOLATED_FIXTURE_PUBLIC_RPC_ACL_ALIGNED_TO_HOSTED", flush=True)
    assert metadata(sql, RPC) == [OLD_RPC_MD5, HOSTED_ACL, "postgres"], "Unexpected pre-release RPC ACL or body"


def apply_or_verify(migrations, sql, root):
    matched = [file for file in migrations if file.name == MIGRATION]
    if not matched:
        # Historical source refs still exercise the original candidate install.
        sql((root / "supabase/sql/convay_template_version_metadata.sql").read_text())
        return
    assert len(matched) == 1
    assert hashlib.sha256(matched[0].read_bytes()).hexdigest() == MIGRATION_SHA256
    # The non-idempotent candidate is already installed through exact source
    # replay. Assert its actual state instead of reinstalling and defeating its
    # partial-install guard. All subsequent Auth/REST assertions remain intact.
    for sig, expected in EXPECTED.items():
        assert metadata(sql, sig) == expected, (sig, metadata(sql, sig))
    assert sql("select count(*) from information_schema.columns where table_schema='convay_private' and table_name='meeting_template_versions' and column_name in ('version_title','version_description') and data_type='text' and is_nullable='NO';", tuples=True) == "2"
    assert sql("select count(*) from pg_trigger where tgrelid='convay_private.meeting_template_versions'::regclass and not tgisinternal and tgname in ('convay_template_version_metadata','convay_template_version_immutable') and tgenabled='O';", tuples=True) == "2"
    print("HOSTED_SQL02_EXACT_SOURCE_REPLAY_SCHEMA_AND_ACL_PASS", flush=True)
