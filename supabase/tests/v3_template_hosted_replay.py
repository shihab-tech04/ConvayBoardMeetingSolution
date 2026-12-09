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


SUBMISSION_MIGRATION = "20261209095436_convay_widget_sql01_meeting_submission_receipts.sql"
SUBMISSION_SHA256 = "2af90c5bfc5d2ecce4e716a642469b3ab7c2a70c2b909bc84b8d932a93faf41f"
BATCH_RPC = "public.convay_apply_entity_batch(jsonb)"
BATCH_MD5 = "9fc423aad57882b0ca902d41e69a4034"
SUBMISSION_EXPECTED = {
    "convay_private.record_meeting_submission_child()": ["a26b0b7bdea8df9f6d38476c78335ec1", "{postgres=X/postgres}", "postgres"],
    "convay_private.record_meeting_submission_request()": ["6be3771d6733ddaa22e52c84ce0f88a6", "{postgres=X/postgres}", "postgres"],
    "convay_private.require_complete_meeting_submission()": ["6bff0c53e46ce67df56c8fa8861d7af5", "{postgres=X/postgres}", "postgres"],
    "public.convay_apply_meeting_submission(uuid,uuid,jsonb)": ["aef281498324025c750898b1ec963ccf", HOSTED_ACL, "postgres"],
    "public.convay_read_meeting_submission(uuid)": ["a352f6df8a264e8f463240d204679bc2", HOSTED_ACL, "postgres"],
    "public.convay_read_meeting_submission_batch(uuid)": ["1303b71b09455661bb0ddc78d3c0cde7", HOSTED_ACL, "postgres"],
}


def submission_apply_or_verify(migrations, sql, root):
    matched = [file for file in migrations if file.name == SUBMISSION_MIGRATION]
    if not matched:
        sql((root / "supabase/sql/convay_meeting_submission_recovery.sql").read_text())
        return
    assert len(matched)==1
    assert hashlib.sha256(matched[0].read_bytes()).hexdigest()==SUBMISSION_SHA256
    for sig, expected in SUBMISSION_EXPECTED.items():
        assert metadata(sql,sig)==expected,(sig,metadata(sql,sig))
    assert sql("select relrowsecurity from pg_class where oid='convay_private.meeting_submission_receipts'::regclass;",tuples=True)=="t"
    assert sql("select count(*) from pg_trigger where not tgisinternal and tgname in ('convay_z9_meeting_submission_receipt','convay_z9_meeting_submission_child','convay_complete_meeting_submission') and tgenabled='O';",tuples=True)=="3"
    assert sql("select count(*) from pg_policies where schemaname='convay_private' and tablename='meeting_submission_receipts' and policyname='meeting_submission_receipt_actor_read' and cmd='SELECT';",tuples=True)=="1"
    assert sql("select has_table_privilege('authenticated','convay_private.meeting_submission_receipts','SELECT') and not has_table_privilege('authenticated','convay_private.meeting_submission_receipts','INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') and not has_table_privilege('anon','convay_private.meeting_submission_receipts','SELECT,INSERT,UPDATE,DELETE') and not has_table_privilege('service_role','convay_private.meeting_submission_receipts','SELECT,INSERT,UPDATE,DELETE');",tuples=True)=="t"
    print("HOSTED_SQL01_EXACT_SOURCE_REPLAY_RECEIPTS_RLS_ACL_PASS",flush=True)


def metadata(sql, signature):
    return json.loads(sql(
        "select jsonb_build_array(md5(pg_get_functiondef(p.oid)),p.proacl::text,"
        "pg_get_userbyid(p.proowner)) from pg_proc p where p.oid='" + signature + "'::regprocedure;",
        tuples=True,
    ))


def prepare(file, sql):
    if file.name == SUBMISSION_MIGRATION:
        assert hashlib.sha256(file.read_bytes()).hexdigest()==SUBMISSION_SHA256
        actual=metadata(sql,BATCH_RPC)
        if actual in ([BATCH_MD5,LOCAL_PLATFORM_ACL,"postgres"],[BATCH_MD5,"{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}","postgres"]):
            sql("REVOKE EXECUTE ON FUNCTION "+BATCH_RPC+" FROM service_role;")
            print("ISOLATED_SUBMISSION_BATCH_ACL_ALIGNED_TO_HOSTED",flush=True)
        assert metadata(sql,BATCH_RPC)==[BATCH_MD5,HOSTED_ACL,"postgres"]
        return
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
