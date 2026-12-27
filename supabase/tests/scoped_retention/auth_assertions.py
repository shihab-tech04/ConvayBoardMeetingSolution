# The full source replay supplies distinct authenticated local users and companies.
def retention(action,kind,ident,revision,request,record,token=rt,tenant=ta,expected=(200,)):
    return rpc("convay_retention_manage",token,{"p_tenant":tenant,"p_kind":kind,"p_action":action,
        "p_id":ident,"p_expected_revision":revision,"p_request_id":request,"p_record":record},expected)
def eligibility(key,ident,token=rt,tenant=ta,expected=(200,)):
    return rpc("convay_retention_purge_check",token,{"p_tenant":tenant,"p_key":key,"p_id":ident},expected)
meeting="hold-meeting-"+rid()
other_meeting="hold-other-"+rid()
doc="hold-doc-"+rid()
other_doc="hold-doc-other-"+rid()
version="hold-version-"+rid()
sql(f"""
BEGIN;
SET LOCAL session_replication_role=replica;
INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload,created_by,created_at) VALUES
 ('bms.meetings','{meeting}','{ta}',jsonb_build_object('id','{meeting}','meeting_id','{meeting}','meeting_title','Hold fixture'),'{root['id']}',now()-interval '4 years'),
 ('bms.meetings','{other_meeting}','{ta}',jsonb_build_object('id','{other_meeting}','meeting_id','{other_meeting}'),'{root['id']}',now()-interval '4 years'),
 ('bms.documents','{doc}','{ta}',jsonb_build_object('id','{doc}','meeting_id','{meeting}'),'{root['id']}',now()-interval '4 years'),
 ('bms.documents','{other_doc}','{ta}',jsonb_build_object('id','{other_doc}','meeting_id','{other_meeting}'),'{root['id']}',now()-interval '4 years'),
 ('bms.docversions','{version}','{ta}',jsonb_build_object('id','{version}','document_id','{doc}'),'{root['id']}',now()-interval '4 years');
COMMIT;
""")
assert eligibility("bms.documents",doc)["reason"]=="no_policy"
pid=rid()
policy={"policy_name":"Documents","entity_type":"Documents","retention_period":"2 Years",
        "disposal_method":"Secure Delete","effective_date":"2000-01-01","status":"Active"}
assert retention("create","policy",pid,0,rid(),policy)["revision"]==1
assert eligibility("bms.documents",doc)["eligible"] is True
hid,request=rid(),rid()
hold={"hold_title":"Legal case","reference":"REF-1","record_scope":["Specific Meeting"],"meeting_id":meeting,
      "reason":"Preserve evidence","custodian":"Legal","start_date":"2000-01-01","status":"Active"}
result=retention("create","hold",hid,0,request,hold)
assert retention("create","hold",hid,0,request,hold)==result
assert retention("create","hold",hid,0,request,{**hold,"reason":"Changed"},expected=(409,))["code"]=="23505"
assert retention("create","hold",rid(),0,rid(),hold,token=bt,expected=(403,))["code"]=="42501"
assert eligibility("bms.documents",doc)["reason"]=="legal_hold"
assert eligibility("bms.docversions",version)["reason"]=="legal_hold"
assert eligibility("bms.documents",other_doc)["eligible"] is True
sql(f"""
DO $test$ BEGIN
 BEGIN DELETE FROM public.convay_entity_records WHERE entity_key='bms.documents' AND record_id='{doc}';
  RAISE EXCEPTION 'Held document deleted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN DELETE FROM public.convay_entity_records WHERE entity_key='bms.docversions' AND record_id='{version}';
  RAISE EXCEPTION 'Held version deleted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF convay_private.retention_storage_allowed('{doc}/file') OR NOT convay_private.retention_storage_allowed('{other_doc}/file')
  THEN RAISE EXCEPTION 'Storage scope incorrect'; END IF;
END $test$;
""")
assert retention("revise","hold",hid,0,rid(),hold,expected=(400,409,500))["code"]=="40001"
assert retention("revise","hold",hid,1,rid(),{**hold,"meeting_id":other_meeting},expected=(400,409,500))["code"]=="23514"
released=retention("release","hold",hid,1,rid(),{"release_reason":"Approved legal release"})
assert released["record"]["status"]=="Released" and eligibility("bms.documents",doc)["eligible"] is True
hist=rpc("convay_retention_history",rt,{"p_tenant":ta,"p_id":hid})
assert len(hist)==2 and hist[-1]["action"]=="release"
rpc("convay_retention_read",bt,{"p_tenant":ta},expected=(403,))
print("SCOPED_RETENTION_REAL_AUTH_PASS: holds, version history, retry, scope and purge eligibility",flush=True)
