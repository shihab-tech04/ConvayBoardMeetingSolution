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


RUNTIME_MIGRATION = "20261209053454_convay_widget_sql03_runtime_validation_draft_resume.sql"
RUNTIME_SHA256 = "307eb2dacf64ab6ad808bf60c91bed12eb3047b462de1b4d016cd18beaac84cc"
RUNTIME_PRIOR_PUBLIC = {
    "public.convay_company_draft_lifecycle(text,uuid,jsonb)": "45f57491a5635ea1bb1bce66b441828a",
    "public.convay_company_meeting_drafts(text,uuid,jsonb)": "0f0fb1f16dd3bb3bdb72c829976be316",
    "public.convay_read_participant_availability(uuid,uuid[],text,text,text,text,text)": "f0fd38ae267d82aa2b8e94d74904ed72",
    "public.convay_read_staged_file_reference(uuid,text,text)": "69a8742ff1bb3b1d39b80a93ee68804c",
}
RUNTIME_EXPECTED = {
    "public.convay_company_draft_lifecycle(text,uuid,jsonb)": ["e70e9c1093cd312a3c279ac5ea4455c6", HOSTED_ACL, "postgres"],
    "public.convay_company_meeting_drafts(text,uuid,jsonb)": ["dbe0c9060de6902e60a75dd882dcfedb", HOSTED_ACL, "postgres"],
    "convay_private.validate_meeting_template_linked_option(text,text,uuid)": ["d821ee876946993133fc0416bfd39bac", "{postgres=X/postgres}", "postgres"],
    "convay_private.validate_meeting_template_values(jsonb,jsonb,boolean,uuid)": ["d2d2d87aebb5098c048d1c01fa074ef8", "{postgres=X/postgres}", "postgres"],
    "convay_private.validate_staged_file_references(jsonb,uuid)": ["64bd92739bd684be633dfbfa05051ad9", "{postgres=X/postgres}", "postgres"],
}


def verify_runtime(migrations, sql):
    matched = [file for file in migrations if file.name == RUNTIME_MIGRATION]
    if not matched:
        return False
    assert len(matched)==1
    assert hashlib.sha256(matched[0].read_bytes()).hexdigest()==RUNTIME_SHA256
    for sig, expected in RUNTIME_EXPECTED.items():
        assert metadata(sql,sig)==expected,(sig,metadata(sql,sig))
    assert sql("select count(*) from pg_constraint where conrelid='convay_private.company_meeting_draft_staging'::regclass and conname='company_meeting_draft_staging_wizard_step_id_format_ck' and convalidated;",tuples=True)=="1"
    assert sql("select count(*) from convay_private.registry_types where entity_key='bms.governance_memberships' and read_permission='gov_body_view' and create_permission='gov_body_manage' and update_permission='gov_body_manage' and delete_permission='gov_body_manage';",tuples=True)=="1"
    print("HOSTED_SQL03_EXACT_SOURCE_REPLAY_RUNTIME_ACL_PASS",flush=True)
    return True


def metadata(sql, signature):
    return json.loads(sql(
        "select jsonb_build_array(md5(pg_get_functiondef(p.oid)),p.proacl::text,"
        "pg_get_userbyid(p.proowner)) from pg_proc p where p.oid='" + signature + "'::regprocedure;",
        tuples=True,
    ))


def prepare(file, sql):
    if file.name == RUNTIME_MIGRATION:
        assert hashlib.sha256(file.read_bytes()).hexdigest()==RUNTIME_SHA256
        for sig, old_md5 in RUNTIME_PRIOR_PUBLIC.items():
            actual=metadata(sql,sig)
            if actual==[old_md5,LOCAL_PLATFORM_ACL,"postgres"]:
                sql("REVOKE EXECUTE ON FUNCTION "+sig+" FROM service_role;")
                print("ISOLATED_RUNTIME_RPC_ACL_ALIGNED_TO_HOSTED",flush=True)
            assert metadata(sql,sig)==[old_md5,HOSTED_ACL,"postgres"]
        return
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
