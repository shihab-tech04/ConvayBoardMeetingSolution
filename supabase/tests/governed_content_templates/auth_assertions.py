# Runs only after the isolated full migration and tenant Auth replay.
def template(kind,action,tid=None,rev=None,req=None,payload=None,token=rt,tenant=ta,expected=(200,)):
    return rpc("convay_content_template_command",token,{"p_tenant":tenant,"p_kind":kind,"p_action":action,
        "p_template":tid,"p_revision":rev,"p_request":req,"p_payload":payload or {}},expected)
meeting="template-meeting-"+rid()
draft="template-minutes-"+rid()
sql(f"""
BEGIN;
SET LOCAL session_replication_role=replica;
INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload,created_by) VALUES
 ('bms.meetings','{meeting}','{ta}',jsonb_build_object('id','{meeting}','meeting_id','{meeting}',
 'meeting_title','Board meeting','meeting_date','2030-01-01','committee','Board'),'{root['id']}'),
 ('bms.minutes','{draft}','{ta}',jsonb_build_object('id','{draft}','meeting_id','{meeting}',
 'approval_status','Draft','discussion_summary','Minutes for Board meeting on 2030-01-01'),'{root['id']}');
COMMIT;
""")
cfg={"name":"Board minutes","category":"Minutes","language":"English","file_format":"Text",
     "body":"Minutes for {{meeting_title}} on {{meeting_date}}"}
req=rid()
created=template("minutes","create",rev=0,req=req,payload=cfg)
tid=created["templateId"]
assert template("minutes","create",rev=0,req=req,payload=cfg)["replayed"] is True
assert template("minutes","create",rev=0,req=req,payload={**cfg,"name":"Changed"},expected=(409,))["code"]=="23505"
assert template("minutes","create",rev=0,req=rid(),payload=cfg,token=at,expected=(403,))["code"]=="42501"
assert template("minutes","available",payload={"meeting_id":meeting},token=bt,expected=(403,))["code"]=="42501"
assert template("minutes","render",tid,1,payload={"meeting_id":meeting},expected=(400,409,500))["code"]=="40001"
template("minutes","activate",tid,1,rid())
assert len(template("minutes","available",payload={"meeting_id":meeting})["templates"])==1
render=template("minutes","render",tid,1,payload={"meeting_id":meeting})
assert render["body"]=="Minutes for Board meeting on 2030-01-01"
bind_req=rid()
binding=template("minutes","bind",tid,1,bind_req,{"meeting_id":meeting,"target_id":draft})
assert binding["targetId"]==draft
template("minutes","revise",tid,1,rid(),{**cfg,"body":"Updated {{meeting_title}}"})
assert template("minutes","render",tid,1,payload={"meeting_id":meeting})["body"]==render["body"]
template("minutes","activate",tid,2,rid())
assert template("minutes","render",tid,1,payload={"meeting_id":meeting},expected=(400,409,500))["code"]=="40001"
assert template("minutes","bind",tid,1,bind_req,{"meeting_id":meeting,"target_id":draft})["replayed"] is True
template("minutes","archive",tid,2,rid())
assert template("minutes","render",tid,2,payload={"meeting_id":meeting},expected=(400,409,500))["code"]=="40001"
print("GOVERNED_CONTENT_TEMPLATES_REAL_AUTH_PASS: scoped access, immutable versions, render, binding, retry and archive",flush=True)
