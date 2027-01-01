"""Exact hosted template migration replay adapter for disposable Auth lanes only.

The passed sql callable belongs to the existing loopback-only Docker fixtures.
Never import this adapter in a hosted migration runner.
"""
import hashlib
import json

MIGRATION = "20261209041330_convay_widget_sql02_sql03_template_metadata_definition_validation.sql"
MIGRATION_SHA256 = "86a3c282c95ab18e7d80db5ccab3570274f0fa516257e0cc6525d395febd19cf"
COPY_MIGRATION = "20261223075936_convay_meeting_template_copy_revision_pin.sql"
COPY_MIGRATION_SHA256 = "3c5d7e3856fdef3e4adddaeb15fb66e4fc792e7c9e1f88c3e3f0538e715b3dd9"
COPY_RPC_MD5 = "c37cc13d9b1488807817406513be466c"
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


BATCH_MIGRATION = "20261209104509_convay_widget_sql04_09_premeeting_pack_readiness_review.sql"
BATCH_GIT_BLOB = "459cae9e2ba14d3817ed1ed6dedc255dc20c4a09"
BATCH_EXPECTED = {
    "convay_private.active_roster_finalization(public.convay_entity_records)": [
        "3d58adb3c85fcb9df911a8cf19a91a53",
        "{postgres=X/postgres}",
        "postgres"
    ],
    "convay_private.check_scoped_scheduled_roster()": [
        "78e3f9633a5225c78fc0f1e9ffa13600",
        "{postgres=X/postgres}",
        "postgres"
    ],
    "convay_private.commit_minutes_review(uuid,text,text,uuid,bigint,text,text)": [
        "959b57f9396c78d94eb73eaaad04cb41",
        "{postgres=X/postgres,authenticated=X/postgres}",
        "postgres"
    ],
    "convay_private.confirm_premeeting_roster(uuid,text,uuid,bigint,text,boolean)": [
        "103ed7b8e8171e30a052ee41eb76885f",
        "{postgres=X/postgres,authenticated=X/postgres}",
        "postgres"
    ],
    "convay_private.finalize_premeeting_roster(text,uuid,text,uuid,bigint,uuid,text)": [
        "f5cb072f75ddab915fc2484d23fd7ba3",
        "{postgres=X/postgres,authenticated=X/postgres}",
        "postgres"
    ],
    "convay_private.guard_finalized_premeeting_roster()": [
        "9fc91c7d24e6525706f06461b4ebea89",
        "{postgres=X/postgres}",
        "postgres"
    ],
    "convay_private.guard_scoped_frozen_pack()": [
        "2497cd12cc2d92125a4ad0cb9438d6b0",
        "{postgres=X/postgres}",
        "postgres"
    ],
    "convay_private.guard_scoped_premeeting_schedule()": [
        "aca6fe19b842fefaf8b75d4ceed96441",
        "{postgres=X/postgres}",
        "postgres"
    ],
    "convay_private.guard_scoped_rsvp_response()": [
        "207166491225f83b2de249327b64f9ca",
        "{postgres=X/postgres}",
        "postgres"
    ],
    "convay_private.invitation_audit()": [
        "e1a2ae8138db93d3b70e6410b0b755a9",
        "{postgres=X/postgres}",
        "postgres"
    ],
    "convay_private.manage_meeting_pack(text,uuid,text,uuid,jsonb)": [
        "a57ef83a40bad63fe81766f50df6c5f9",
        "{postgres=X/postgres,authenticated=X/postgres}",
        "postgres"
    ],
    "convay_private.manage_meeting_reminders(text,uuid,text,uuid,jsonb)": [
        "81b7fb23e027d732533960e506e2e6e6",
        "{postgres=X/postgres,authenticated=X/postgres}",
        "postgres"
    ],
    "convay_private.pack_pins(public.convay_entity_records)": [
        "ec7d2675fe534d4286f6b2b7ef8545c4",
        "{postgres=X/postgres}",
        "postgres"
    ],
    "convay_private.premeeting_manage(text,uuid,text,uuid,jsonb)": [
        "011a85ed3c459ca3be24f5fb6dbba07b",
        "{postgres=X/postgres,authenticated=X/postgres}",
        "postgres"
    ],
    "convay_private.premeeting_quorum_forecast(public.convay_entity_records,jsonb)": [
        "3cd78480d9eeeebf31a29930dbb20798",
        "{postgres=X/postgres}",
        "postgres"
    ],
    "convay_private.read_meeting_readiness(uuid,text)": [
        "1f9e6d39e5391d27cc7482971564f8e8",
        "{postgres=X/postgres,authenticated=X/postgres}",
        "postgres"
    ],
    "convay_private.reminder_recipient_preview(public.convay_entity_records,jsonb,text,numeric)": [
        "4a9dc9792670aa107a9bd90e7bdd11fb",
        "{postgres=X/postgres}",
        "postgres"
    ],
    "convay_private.reminder_scope_still_eligible(public.convay_entity_records,convay_private.meeting_invitation_outbox,jsonb,jsonb)": [
        "af3de6831d70bfc2b48af4ea36d4b773",
        "{postgres=X/postgres}",
        "postgres"
    ],
    "convay_private.resolve_pack_file_reference(uuid,text,text)": [
        "1dc39c4f36036d0da30810a30ae9e89b",
        "{postgres=X/postgres}",
        "postgres"
    ],
    "public.convay_commit_minutes_review(uuid,text,text,uuid,bigint,text,text)": [
        "8d03f01f998becff1c3948e890104390",
        "{postgres=X/postgres,authenticated=X/postgres}",
        "postgres"
    ],
    "public.convay_confirm_premeeting_roster(uuid,text,uuid,bigint,text,boolean)": [
        "23083d836bd027b6295c25b023481540",
        "{postgres=X/postgres,authenticated=X/postgres}",
        "postgres"
    ],
    "public.convay_finalize_premeeting_roster(text,uuid,text,uuid,bigint,uuid,text)": [
        "1d4773f1411926295b7995a34387d2d4",
        "{postgres=X/postgres,authenticated=X/postgres}",
        "postgres"
    ],
    "public.convay_manage_meeting_pack(text,uuid,text,uuid,jsonb)": [
        "1b904e92847bdcfd8306df6915dd5e16",
        "{postgres=X/postgres,authenticated=X/postgres}",
        "postgres"
    ],
    "public.convay_manage_meeting_reminders(text,uuid,text,uuid,jsonb)": [
        "4bce1bd8827b2318d134f009780792a1",
        "{postgres=X/postgres,authenticated=X/postgres}",
        "postgres"
    ],
    "public.convay_premeeting_delivery_worker(text,text,jsonb)": [
        "5eb891626dfecb8f98b951e50153d257",
        "{postgres=X/postgres,service_role=X/postgres}",
        "postgres"
    ],
    "public.convay_premeeting_manage(text,uuid,text,uuid,jsonb)": [
        "9d7fee17c7299889effac7d14f7729dc",
        "{postgres=X/postgres,authenticated=X/postgres}",
        "postgres"
    ],
    "public.convay_read_meeting_readiness(uuid,text)": [
        "1c1836b7dd6681e009a56e89a785a73e",
        "{postgres=X/postgres,authenticated=X/postgres}",
        "postgres"
    ]
}
BATCH_TABLES = ["convay_private.meeting_invitation_outbox","convay_private.meeting_premeeting_requests","convay_private.meeting_invitation_events","convay_private.meeting_invitation_adapters","convay_private.meeting_roster_confirmations","convay_private.meeting_roster_finalization_events","convay_private.meeting_pack_freezes","convay_private.meeting_pack_grants","convay_private.meeting_pack_receipts","convay_private.meeting_pack_acknowledgements","convay_private.minutes_review_commands"]
BATCH_TRIGGERS = ["convay_invitation_audit","convay_a8_scoped_premeeting_schedule","convay_z9_scoped_scheduled_roster","convay_a8_scoped_rsvp_response","convay_a9_finalized_roster","convay_a9_frozen_pack"]


def batch_source_hash(file):
    data=file.read_bytes()
    return hashlib.sha1(b"blob "+str(len(data)).encode()+b"\0"+data).hexdigest()


def verify_batch(migrations,sql):
    matched=[file for file in migrations if file.name==BATCH_MIGRATION]
    if not matched:
        return False
    assert len(matched)==1
    assert batch_source_hash(matched[0])==BATCH_GIT_BLOB
    # The versioned communication migration wraps the premeeting worker.
    # Pin its source and verify both the public wrapper and private base,
    # including their exact ACL and owner, against the hosted catalog.
    communication = [file for file in migrations if file.name == "20261221200817_convay_versioned_communication_templates.sql"]
    if communication:
        assert len(communication) == 1
        assert batch_source_hash(communication[0]) == "766fc0cf330196456cc639a0e602716864d96272"
        base_sig = "convay_private.premeeting_delivery_worker_base(text,text,jsonb)"
        assert metadata(sql, base_sig) == ["b8d5554eb16276b3171e2d99604cfb7b", "{postgres=X/postgres}", "postgres"]
    for sig,expected in BATCH_EXPECTED.items():
        if communication and sig == "public.convay_premeeting_delivery_worker(text,text,jsonb)":
            expected = ["75fcc27ea3179509be943b9d90ff468e", "{postgres=X/postgres,service_role=X/postgres}", "postgres"]
        if sig == "convay_private.manage_meeting_pack(text,uuid,text,uuid,jsonb)" and sql(
            "select to_regprocedure('convay_private.guard_frozen_pack_history()') is not null;", tuples=True
        ) == "t":
            source = [f for f in migrations if f.name == "20261227050000_convay_frozen_pack_authority.sql"]
            assert len(source) == 1 and batch_source_hash(source[0]) == "93c0745d97fa10213cad8c8a7abf2104709d3354"
            expected = ["7ed9e2daa2bfc0fe52dbf888ba37a7d1", "{postgres=X/postgres,authenticated=X/postgres}", "postgres"]
        assert metadata(sql,sig)==expected,(sig,metadata(sql,sig))
    for tab in BATCH_TABLES:
        assert sql("select relrowsecurity from pg_class where oid='"+tab+"'::regclass;",tuples=True)=="t"
        for role in ("anon","authenticated","service_role"):
            assert sql("select not has_table_privilege('"+role+"','"+tab+"','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER');",tuples=True)=="t"
    triggers=",".join("'"+name+"'" for name in BATCH_TRIGGERS)
    assert sql("select count(*) from pg_trigger where not tgisinternal and tgenabled='O' and tgname in ("+triggers+");",tuples=True)==str(len(BATCH_TRIGGERS))
    print("HOSTED_SQL04_09_EXACT_SOURCE_REPLAY_SCHEMA_RLS_ACL_PASS",flush=True)
    return True


def batch_apply_or_verify(migrations,sql,root,script):
    assert script in ("convay_premeeting_batch","convay_board_pack_batch")
    if not verify_batch(migrations,sql):
        sql((root/"supabase/sql"/(script+".sql")).read_text())


PHASE_MIGRATION = "20261209115555_convay_widget_sql10_additive_phase_answers.sql"
PHASE_GIT_BLOB = "89f6393aecd86a414326872090a034f9dc8c68da"
PHASE_EXPECTED = {
    "convay_private.meeting_phase_field_visible(jsonb,jsonb)": ["190673ae36c8f4c8d3a4f7f211aa5d87", "{postgres=X/postgres}", "postgres"],
    "convay_private.meeting_phase_answer_command(text,uuid,text,uuid,integer,text,uuid,bigint,bigint,jsonb)": ["0e1abaef51f2f38d5ac1116a817841b6", HOSTED_ACL, "postgres"],
    "public.convay_meeting_phase_answers(text,uuid,text,uuid,integer,text,uuid,bigint,bigint,jsonb)": ["cf951690f10d8ada7807810bc298ab0e", HOSTED_ACL, "postgres"],
}


def verify_phase(migrations,sql):
    matched=[file for file in migrations if file.name==PHASE_MIGRATION]
    if not matched:
        return False
    assert len(matched)==1
    assert batch_source_hash(matched[0])==PHASE_GIT_BLOB
    for sig,expected in PHASE_EXPECTED.items():
        assert metadata(sql,sig)==expected,(sig,metadata(sql,sig))
    for tab in ("convay_private.meeting_phase_answers","convay_private.meeting_phase_answer_receipts"):
        assert sql("select relrowsecurity from pg_class where oid='"+tab+"'::regclass;",tuples=True)=="t"
        for role in ("anon","authenticated","service_role"):
            assert sql("select not has_table_privilege('"+role+"','"+tab+"','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER');",tuples=True)=="t"
    print("HOSTED_SQL10_PHASE_EXACT_SOURCE_REPLAY_RLS_ACL_PASS",flush=True)
    return True


LIFECYCLE_MIGRATION = "20261209125205_convay_widget_sql10_additive_lifecycle_minutes_distribution.sql"
LIFECYCLE_GIT_BLOB = "b70f751f758794bcab8ba6238f8aa180ddbbc9f2"
LIFECYCLE_EXPECTED = {
    "convay_private.audit_minutes_distribution()": [
        "d93d2b93f6cae0db752b3d5b3559857a",
        "{postgres=X/postgres}",
        "postgres"
    ],
    "convay_private.commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb)": [
        "8efb14bd672f42b82722e4775e39f25e",
        "{postgres=X/postgres,authenticated=X/postgres}",
        "postgres"
    ],
    "convay_private.minutes_distribution_recipients(public.convay_entity_records,jsonb,text)": [
        "39d91bc4f771c2174a7b78e814f78cf8",
        "{postgres=X/postgres}",
        "postgres"
    ],
    "convay_private.read_minutes_distribution(uuid,text,text)": [
        "5683c9b1ed37d93a6ea21592fc93254f",
        "{postgres=X/postgres,authenticated=X/postgres}",
        "postgres"
    ],
    "convay_private.require_legacy_live_scope(text)": [
        "a8152e7db8ed70d897ab993c4e517b5e",
        "{postgres=X/postgres}",
        "postgres"
    ],
    "public.convay_commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb)": [
        "e43d1c45848706f545d66f74d49c21ac",
        "{postgres=X/postgres,authenticated=X/postgres}",
        "postgres"
    ],
    "public.convay_minutes_delivery_worker(text,text,jsonb)": [
        "5131dda8e19cfbc7f43ea59fb0dfc112",
        "{postgres=X/postgres,service_role=X/postgres}",
        "postgres"
    ],
    "public.convay_read_minutes_distribution(uuid,text,text)": [
        "289cd7fc06068a18dfd5c23b7302a148",
        "{postgres=X/postgres,authenticated=X/postgres}",
        "postgres"
    ]
}
LIFECYCLE_PRIOR_LIVE = {
    "convay_private.enforce_authoritative_live_meeting_writes()": [
        "3e2d3e6ac07657759d31ac0599142271",
        "{postgres=X/postgres}",
        "postgres"
    ],
    "convay_private.invalidate_live_quorum_on_scope_change()": [
        "c911ad4d5c633d67b324c50ca5e006fe",
        "{postgres=X/postgres}",
        "postgres"
    ],
    "public.convay_commit_live_attendance(uuid,text,text,text,bigint,text,boolean,text)": [
        "d4203f17bf20ac10775acce6fe5a5e0e",
        "{postgres=X/postgres,service_role=X/postgres}",
        "postgres"
    ],
    "public.convay_read_live_attendance(uuid,text,text)": [
        "db3dc24f2617257e35cbe4656bde8227",
        "{postgres=X/postgres,service_role=X/postgres}",
        "postgres"
    ]
}
SCOPED_ATTENDANCE_MIGRATION = "20261228021454_convay_scoped_attendance_release.sql"
SCOPED_ATTENDANCE_GIT_BLOB = "c8f7fcafdcf168399d860b361c0fc92835a2ea67"
SCOPED_ATTENDANCE_LIVE = {
    "convay_private.enforce_authoritative_live_meeting_writes()": ["c0942bfcbef1e5d4b5b406284a63f8a8", "{postgres=X/postgres}", "postgres"],
    "convay_private.invalidate_live_quorum_on_scope_change()": ["d5383b48b794cd2df462d411a464f4ea", "{postgres=X/postgres}", "postgres"],
    "public.convay_commit_live_attendance(uuid,text,text,text,bigint,text,boolean,text)": ["85f2a6c752b9ed3a74165615b161baf5", "{postgres=X/postgres,service_role=X/postgres}", "postgres"],
    "public.convay_read_live_attendance(uuid,text,text)": ["008b6e43dd2e68c8fc9a33891db08fde", "{postgres=X/postgres,service_role=X/postgres}", "postgres"],
    "public.convay_commit_live_attendance_scoped(uuid,text,text,text,bigint,text,boolean,text,uuid,text)": ["b6dd4773edb21ff2466161aa88559b6a", "{postgres=X/postgres,service_role=X/postgres}", "postgres"],
    "public.convay_read_live_attendance_scoped(uuid,text,text,uuid,text)": ["fd35ca2e9205bed79f7da8a72e623ce4", "{postgres=X/postgres,service_role=X/postgres}", "postgres"],
}


def verify_scoped_attendance(file, sql):
    assert batch_source_hash(file)==SCOPED_ATTENDANCE_GIT_BLOB
    assert file.read_bytes()==(file.parent.parent/"sql"/"convay_scoped_attendance_release.sql").read_bytes()
    for sig, expected in SCOPED_ATTENDANCE_LIVE.items():
        assert metadata(sql,sig)==expected,(sig,metadata(sql,sig))
    for table in ("live_attendance_company_gate","live_attendance_session_history"):
        assert sql("select relrowsecurity from pg_class where oid='convay_private."+table+"'::regclass;",tuples=True)=="t"
        for role in ("anon","authenticated","service_role"):
            assert sql("select not has_table_privilege('"+role+"','convay_private."+table+"','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER');",tuples=True)=="t"
    assert sql("select enabled from convay_private.live_attendance_company_gate where singleton=true;",tuples=True)=="f"
    print("HOSTED_SCOPED_ATTENDANCE_MIGRATION_EXACT_SOURCE_CATALOG_ACL_PASS",flush=True)


LIFECYCLE_TABLES = ["convay_private.lifecycle_commands","convay_private.minutes_distribution_jobs","convay_private.minutes_distribution_adapters","convay_private.minutes_distribution_events"]


def verify_lifecycle(migrations,sql):
    matched=[file for file in migrations if file.name==LIFECYCLE_MIGRATION]
    if not matched:
        return False
    assert len(matched)==1
    assert batch_source_hash(matched[0])==LIFECYCLE_GIT_BLOB
    scoped = [file for file in migrations if file.name==SCOPED_ATTENDANCE_MIGRATION]
    assert len(scoped)<=1
    if scoped:
        verify_scoped_attendance(scoped[0],sql)
    for sig,expected in {**LIFECYCLE_EXPECTED,**(SCOPED_ATTENDANCE_LIVE if scoped else LIFECYCLE_PRIOR_LIVE)}.items():
        assert metadata(sql,sig)==expected,(sig,metadata(sql,sig))
    for tab in LIFECYCLE_TABLES:
        assert sql("select relrowsecurity from pg_class where oid='"+tab+"'::regclass;",tuples=True)=="t"
        for role in ("anon","authenticated","service_role"):
            assert sql("select not has_table_privilege('"+role+"','"+tab+"','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER');",tuples=True)=="t"
    assert sql("select count(*) from pg_trigger where not tgisinternal and tgenabled='O' and tgrelid='convay_private.minutes_distribution_jobs'::regclass and tgname='convay_minutes_distribution_audit';",tuples=True)=="1"
    print("HOSTED_SQL10_ADDITIVE_LIFECYCLE_EXACT_SOURCE_REPLAY_RLS_ACL_LIVE_PRESERVED_PASS",flush=True)
    return True


def pending_live_scope_sql(root):
    frozen = root / "supabase/sql/convay_lifecycle_transactions.sql"
    assert batch_source_hash(frozen) == "0d99c8096cf92775ca5470c6a8ead602163d8ba2"
    marker = "create or replace function public.convay_commit_live_attendance("
    source = frozen.read_text()
    candidate = (root / "supabase/sql/convay_widget_live_scope_replacement_candidate.sql").read_text()
    assert source.count(marker) == 1 and candidate.count(marker) == 1
    assert candidate.split(marker, 1)[1].split("DO $postflight$", 1)[0].rstrip() == source.split(marker, 1)[1].rsplit("COMMIT;", 1)[0].rstrip()
    return candidate


def assert_pending_live_scope_refuses_active(migrations, sql, root):
    if not verify_lifecycle(migrations, sql):
        return
    try:
        sql(pending_live_scope_sql(root))
    except RuntimeError as exc:
        assert "Active meeting sessions; lifecycle replacement must not proceed" in str(exc), str(exc)
    else:
        raise AssertionError("Pending live scope replacement accepted an active meeting")
    assert verify_lifecycle(migrations, sql)
    print("PENDING_LIVE_SCOPE_ACTIVE_INSTALL_REFUSED_PRIOR_FUNCTIONS_PRESERVED", flush=True)


def verify_pending_live_scope_installation(migrations, sql, root):
    # Run the exact guarded candidate before the disposable company fixtures
    # exist. Restore the original four definitions for all legacy journeys.
    assert verify_lifecycle(migrations, sql)
    candidate = pending_live_scope_sql(root)
    old = [sql("select pg_get_functiondef('" + sig + "'::regprocedure);", tuples=True).rstrip() + ";" for sig in LIFECYCLE_PRIOR_LIVE]
    rollback = "BEGIN;\n" + "\n".join(old) + "\nCOMMIT;"
    sql(candidate)
    upgraded = {sig: metadata(sql, sig) for sig in LIFECYCLE_PRIOR_LIVE}
    for sig, baseline in LIFECYCLE_PRIOR_LIVE.items():
        assert upgraded[sig][0] != baseline[0] and upgraded[sig][1:] == baseline[1:], (sig, upgraded[sig])
    for sig, baseline in LIFECYCLE_EXPECTED.items():
        assert metadata(sql, sig) == baseline
    sql(rollback)
    assert verify_lifecycle(migrations, sql)
    sql(candidate)
    assert {sig: metadata(sql, sig) for sig in LIFECYCLE_PRIOR_LIVE} == upgraded
    sql(rollback)
    assert verify_lifecycle(migrations, sql)
    print("PENDING_ONLY_LIVE_SCOPE_INSTALL_EXACT_ROLLBACK_REAPPLY_PASS", flush=True)
    return upgraded


def apply_pending_live_scope_fixture(migrations, sql, root, upgraded):
    # A populated company scope must reject the exact production candidate.
    # Only after proving refusal, install the exact previously verified function
    # bodies in the disposable fixture database to test tenant/collision denial.
    # This is not a production installation or a relaxation of its guard.
    assert upgraded and verify_lifecycle(migrations, sql)
    candidate = pending_live_scope_sql(root)
    try:
        sql(candidate)
    except RuntimeError as exc:
        assert "Existing company scope requires separate recovery reconciliation" in str(exc), str(exc)
    else:
        raise AssertionError("Pending live scope replacement accepted populated company scope")
    assert verify_lifecycle(migrations, sql)
    print("PENDING_LIVE_SCOPE_COMPANY_INSTALL_REFUSED_PRIOR_FUNCTIONS_PRESERVED", flush=True)
    marker = "create or replace function public.convay_commit_live_attendance("
    functions = marker + candidate.split(marker, 1)[1].split("DO $postflight$", 1)[0]
    sql("BEGIN;\n" + functions + "\nCOMMIT;")
    assert {sig: metadata(sql, sig) for sig in LIFECYCLE_PRIOR_LIVE} == upgraded
    for sig, baseline in LIFECYCLE_EXPECTED.items():
        assert metadata(sql, sig) == baseline
    print("ISOLATED_LIVE_SCOPE_BEHAVIOR_EXACT_VERIFIED_BODIES_INSTALLED", flush=True)


def metadata(sql, signature):
    return json.loads(sql(
        "select jsonb_build_array(md5(pg_get_functiondef(p.oid)),p.proacl::text,"
        "pg_get_userbyid(p.proowner)) from pg_proc p where p.oid='" + signature + "'::regprocedure;",
        tuples=True,
    ))


def prepare(file, sql):
    if file.name == SCOPED_ATTENDANCE_MIGRATION:
        assert batch_source_hash(file)==SCOPED_ATTENDANCE_GIT_BLOB
        # Reproduce the real, already-approved legacy activation in a disposable
        # database. Never change the release's actual fingerprint or gate checks.
        for sig, expected in LIFECYCLE_PRIOR_LIVE.items():
            assert metadata(sql,sig)==expected,(sig,metadata(sql,sig))
        sql("update convay_private.live_attendance_release_gate set enabled=true where singleton=true;")
        return
    if file.name == LIFECYCLE_MIGRATION:
        assert batch_source_hash(file)==LIFECYCLE_GIT_BLOB
        return
    if file.name == PHASE_MIGRATION:
        assert batch_source_hash(file)==PHASE_GIT_BLOB
        return
    if file.name == BATCH_MIGRATION:
        assert batch_source_hash(file)==BATCH_GIT_BLOB, "Hosted premeeting batch source changed"
        return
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
    copy_matched = [file for file in migrations if file.name == COPY_MIGRATION]
    if copy_matched:
        assert len(copy_matched) == 1
        assert hashlib.sha256(copy_matched[0].read_bytes()).hexdigest() == COPY_MIGRATION_SHA256
        assert sql("select count(*) from information_schema.columns where table_schema='convay_private' and table_name='meeting_template_catalog' and column_name='source_template_revision' and data_type='integer';", tuples=True) == "1"
        assert sql("select count(*) from pg_constraint where conrelid='convay_private.meeting_template_catalog'::regclass and conname in ('meeting_template_source_version_fk','meeting_template_source_version_identity') and convalidated;", tuples=True) == "2"
    for sig, expected in EXPECTED.items():
        wanted = [COPY_RPC_MD5, HOSTED_ACL, "postgres"] if sig == RPC and copy_matched else expected
        assert metadata(sql, sig) == wanted, (sig, metadata(sql, sig))
    assert sql("select count(*) from information_schema.columns where table_schema='convay_private' and table_name='meeting_template_versions' and column_name in ('version_title','version_description') and data_type='text' and is_nullable='NO';", tuples=True) == "2"
    assert sql("select count(*) from pg_trigger where tgrelid='convay_private.meeting_template_versions'::regclass and not tgisinternal and tgname in ('convay_template_version_metadata','convay_template_version_immutable') and tgenabled='O';", tuples=True) == "2"
    print("HOSTED_SQL02_EXACT_SOURCE_REPLAY_SCHEMA_AND_ACL_PASS", flush=True)
