"""Disposable real-Auth/Storage board-pack lifecycle using the existing meeting fixture."""
def pack_life(action, pack=None, request=None, payload=None, token=rt, tenant=file_tenant, expected=(200,)):
    return rpc("convay_board_pack_lifecycle", token, {
        "p_action": action, "p_tenant_id": tenant, "p_pack_id": pack,
        "p_request_id": request, "p_payload": payload or {},
    }, expected)

intent = {"meeting_id": doc_multi_mid, "pack_title": "Lifecycle fixture",
          "ack_required": True, "review_deadline": future_day}
create_request = rid()
first = pack_life("create", request=create_request, payload=intent)
pack_id = first["recordId"]
assert first["status"] == "Draft" and first["version"] == "V1" and first["revision"] == 1
assert pack_life("create", request=create_request, payload=intent)["replayed"] is True
assert pack_life("create", request=create_request, payload={**intent, "pack_title": "Changed"},
                 expected=(400,))["code"] == "22023"
assert pack_life("read", pack_id, token=roster_token, expected=(401,403))["code"] == "42501"
assert pack_life("read", pack_id, tenant=second_id, expected=(401,403))["code"] == "42501"
assert pack_life("create", request=rid(), payload=intent, token=roster_token,
                 expected=(401,403))["code"] == "42501"

def change(action, pack, rev, **fields):
    return pack_life(action, pack, rid(), {"expected_revision": rev, **fields})
linked = change("add_document", pack_id, 1, document_id=doc_id, version_id=doc_version, sort_order=1)
assert linked["revision"] == 2 and linked["linkId"]
assert pack_life("add_document", pack_id, rid(), {"expected_revision": 1, "document_id": doc_id,
                 "version_id": doc_version, "sort_order": 2}, expected=(400,409))["code"] == "40001"
assert pack_life("submit", pack_id, rid(), {"expected_revision": 2},
                 token=roster_token, expected=(401,403))["code"] == "42501"
submitted = change("submit", pack_id, 2)
assert submitted["status"] == "Pending Approval" and submitted["revision"] == 3
assert pack_life("approve", pack_id, rid(), {"expected_revision": 3},
                 token=roster_token, expected=(401,403))["code"] == "42501"
returned = change("return", pack_id, 3, reason="Review the document order")
assert returned["status"] == "Draft" and returned["revision"] == 4
submitted = change("submit", pack_id, 4)
approved = change("approve", pack_id, submitted["revision"])
assert approved["status"] == "Approved"
publish_request = rid()
pub_intent = {"expected_revision": approved["revision"]}
published = pack_life("publish", pack_id, publish_request, pub_intent)
assert published["status"] == "Published" and published["frozenRevision"] == published["revision"]
assert pack_life("publish", pack_id, publish_request, pub_intent)["replayed"] is True
assert pack_life("read", pack_id, token=roster_token)["status"] == "Published"
foreign_read = call("/rest/v1/convay_entity_records?entity_key=eq.bms.boardpacks&record_id=eq." + pack_id,
                    lt)
assert foreign_read == []
assert pack_life("revise", pack_id, rid(), {"expected_revision": published["revision"]},
                 expected=(400,))["code"] == "22023"
v2 = change("revise", pack_id, published["revision"], change_summary="Updated board materials")
v2_id = v2["recordId"]
assert v2_id != pack_id and v2["version"] == "V2" and v2["familyId"] == pack_id
assert pack_life("read", v2_id, token=roster_token, expected=(401,403))["code"] == "42501"
assert pack_life("revise", pack_id, rid(), {"expected_revision": published["revision"],
                 "change_summary": "Second fork"}, expected=(400,))["code"] == "23514"
v2_submit = change("submit", v2_id, v2["revision"])
v2_approve = change("approve", v2_id, v2_submit["revision"])
v2_pub = change("publish", v2_id, v2_approve["revision"])
history = pack_life("history", v2_id)
assert history["currentRecordId"] == v2_id and len(history["versions"]) == 2
assert pack_life("read", pack_id)["revision"] == published["revision"]
archived = change("archive", v2_id, v2_pub["revision"])
assert archived["status"] == "Archived"
assert pack_life("read", v2_id, token=roster_token, expected=(401,403))["code"] == "42501"
assert pack_life("history", v2_id)["currentRecordId"] == v2_id
assert call("/rest/v1/convay_entity_records?entity_key=eq.bms.boardpacks&record_id=eq."+v2_id,
    rt, {"payload": {"approval_status": "Draft"}}, method="PATCH", expected=(400,))["code"] == "23514"
assert sql("select count(*) from convay_private.pack_write_authority;", tuples=True) == "0"
print("BOARD_PACK_LIFECYCLE_AUTH_STORAGE_VERSION_HISTORY_PASS", flush=True)
