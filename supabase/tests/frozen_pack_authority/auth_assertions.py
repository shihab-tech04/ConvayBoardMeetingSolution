"""Additional disposable real-Auth checks after the existing two-member pack fixture."""
pack = doc_multi_packs[0]
manifest = doc_multi_pack(pack, "manifest", {}, rid(), roster_token)
assert manifest["approvalStatus"] == "Published"
assert doc_multi_pack(pack, "receipt", {"manifest_id": manifest["manifestId"]}, token=roster_token)["authorizationOnly"]
# A participant cannot obtain or redeem an export after download permission
# is revoked. The existing pin resolver also requires download permission for
# acknowledgement readback.
sql(f"DELETE FROM public.convay_role_permissions WHERE role_id='{roster_role}' AND permission_id='doc_download';")
try:
    assert doc_multi_pack(pack, "read_ack", token=roster_token, expected=(401,403))["code"] == "42501"
    assert doc_multi_pack(pack, "manifest", {}, rid(), roster_token, (401, 403))["code"] == "42501"
    assert doc_multi_pack(pack, "receipt", {"manifest_id": manifest["manifestId"]},
        token=roster_token, expected=(401, 403))["code"] == "42501"
    assert doc_multi_pack(pack, "ack", {"manifest_id": manifest["manifestId"]},
        token=roster_token, expected=(401, 403))["code"] == "42501"
finally:
    sql(f"INSERT INTO public.convay_role_permissions(role_id,permission_id) VALUES ('{roster_role}','doc_download') ON CONFLICT DO NOTHING;")
# Neither a status change nor deletion of a pinned link can erase history.
path = "/rest/v1/convay_entity_records?entity_key=eq.bms.boardpacks&record_id=eq." + pack
assert call(path, rt, {"payload": {"approval_status": "Draft"}},
    method="PATCH", expected=(400,))["code"] == "23514"
assert call(path, rt, method="DELETE", expected=(400,))["code"] == "23514"
link_path = "/rest/v1/convay_entity_records?entity_key=eq.bms.doc.pack_links&record_id=eq." + pack + "-link"
assert call(link_path, rt, method="DELETE", expected=(400,))["code"] == "23514"
assert doc_multi_pack(pack, "manifest", {}, rid(), roster_token)["approvalStatus"] == "Published"
print("FROZEN_PACK_EXPLICIT_DOWNLOAD_REVOCATION_AND_HISTORY_AUTH_PASS", flush=True)
