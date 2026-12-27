# Only the disposable local Supabase instance is used by the replay helper.
from urllib.request import Request, urlopen
from urllib.error import HTTPError

def gov(kind,action,ident=None,revision=None,request=None,definition=None,reason=None,token=rt,tenant=ta,expected=(200,)):
    return rpc("convay_governance_control",token,{"p_tenant":tenant,"p_kind":kind,"p_action":action,
        "p_id":ident,"p_revision":revision,"p_request":request,"p_definition":definition,"p_reason":reason},expected)

sql(f"""
INSERT INTO convay_private.tenant_memberships(tenant_id,user_id,membership_state)
 VALUES('{ta}','{root['id']}','active') ON CONFLICT DO NOTHING;
INSERT INTO public.convay_role_permissions(role_id,permission_id)
 VALUES('{role}','admin_config'),('{role}','admin_retention') ON CONFLICT DO NOTHING;
""")
sec={"policy_name":"Access","policy_type":"Access Control","applies_to":["All Users"],
     "description":"Access policy","impact":"Review access","effective_date":"2020-01-01"}
ret={"policy_name":"Documents","entity_type":"Documents","retention_period":"1 Year",
     "disposal_method":"Secure Delete","legal_basis":"Approved schedule","effective_date":"2020-01-01"}
hold={"hold_title":"Investigation","reference":"L-1","record_scope":["Specific Meeting"],
      "meeting_record_id":"governance-meeting","reason":"Review","custodian":"Secretary","start_date":"2020-01-01"}
assert gov("security","list",token=at,expected=(403,))["code"]=="42501"
assert gov("retention","list",token=bt,expected=(403,))["code"]=="42501"
assert gov("security","create",revision=0,request=rid(),definition={**sec,"disable_root":True},
           reason="unsafe",expected=(400,))["code"]=="22023"
req=rid()
created=gov("security","create",revision=0,request=req,definition=sec,reason="initial")
sid=created["id"]
assert gov("security","create",revision=0,request=req,definition=sec,reason="initial")["replayed"]
assert gov("security","create",revision=0,request=req,definition=sec,reason="changed",expected=(409,))["code"]=="23505"
assert gov("security","activate",sid,1,rid(),reason="approved")["status"]=="Active"
assert gov("security","revise",sid,1,rid(),sec,"stale",expected=(409,500,))["code"]=="40001"
assert gov("security","revise",sid,2,rid(),{**sec,"description":"Updated"},"impact reviewed")["revision"]==3
assert len(gov("security","history",sid)["versions"])==3
doc="governance-doc-"+rid()
sql(f"""
BEGIN;
SET LOCAL session_replication_role=replica;
INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload,created_by,updated_at) VALUES
 ('bms.meetings','governance-meeting','{ta}','{{"meeting_id":"governance-meeting","approval_status":"Approved"}}','{root['id']}','2010-01-01'),
 ('bms.documents','{doc}','{ta}',jsonb_build_object('doc_id','{doc}','approval_status','Approved'),'{root['id']}','2010-01-01'),
 ('bms.meetingDocumentLinks','governance-link','{ta}',jsonb_build_object('meeting_id','governance-meeting','document_id','{doc}'),'{root['id']}','2010-01-01');
COMMIT;
""")
path=doc+"/hold.txt"
def storage_upload():
    req=Request(base+"/storage/v1/object/convay-documents/"+path,b"retention fixture",
                {"apikey":anon,"Authorization":"Bearer "+rt,"Content-Type":"text/plain"},method="POST")
    try:
        with urlopen(req,timeout=30) as response:
            assert response.status in (200,201)
    except HTTPError as e:
        raise AssertionError(f"Local Storage upload failed: {e.code}") from e
def storage_delete():
    return call("/storage/v1/object/convay-documents",rt,{"prefixes":[path]},method="DELETE",expected=(200,400,403))
def object_count():
    return int(sql(f"SELECT count(*) FROM storage.objects WHERE bucket_id='convay-documents' AND name='{path}';",tuples=True))
storage_upload()
assert object_count()==1
r=gov("retention","create",revision=0,request=rid(),definition=ret,reason="schedule")
gov("retention","activate",r["id"],1,rid(),reason="approved")
h=gov("hold","create",revision=0,request=rid(),definition=hold,reason="legal hold")
assert gov("hold","review",h["id"],1,rid(),reason="review")["status"]=="Under Review"
storage_delete()
assert object_count()==1, "Held object was removed"
call("/storage/v1/object/convay-documents",service,{"prefixes":[path]},method="DELETE",
     expected=(200,400,403,500),service_call=True)
assert object_count()==1, "Privileged job removed a held object"
req=Request(base+"/storage/v1/object/authenticated/convay-documents/"+path,
            headers={"apikey":anon,"Authorization":"Bearer "+rt})
with urlopen(req,timeout=30) as response:
    assert response.read()==b"retention fixture", "Held object bytes changed"
gov("hold","release",h["id"],2,rid(),reason="release approved")
storage_delete()
assert object_count()==0, "Eligible object was not removed after release"
print("GOVERNANCE_CONTROLS_REAL_AUTH_STORAGE_PASS: root, tenant isolation, retry, history, hold and release",flush=True)
