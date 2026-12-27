"""Runs after the guarded, disposable Auth source replay."""
role_id = sql("SELECT public.convay_save_role(NULL,'Impact fixture','Test','Custom','Active',ARRAY['mtg_view']);", tuples=True)
role_id = str(__import__("uuid").UUID(role_id))
for u in (a, b):
    sql(f"SELECT public.convay_assign_roles('{u['id']}',ARRAY['{role_id}'::uuid]);")
args = {"p_role_id":role_id,"p_limit":1}
for token in (at, bt, lt, anon):
    rpc("convay_role_impact_preview",token,args,expected=(401,403))
first = rpc("convay_role_impact_preview",rt,args)
assert first["assigned_user_count"]==2 and first["effective_user_count"]==2
assert first["permission_ids"]==["mtg_view"] and first["can_delete"] is False
assert len(first["users"])==1 and first["next_after"]==first["users"][0]["user_id"]
second = rpc("convay_role_impact_preview",rt,{**args,"p_after":first["next_after"]})
assert len(second["users"])==1 and second["next_after"] is None
assert {first["users"][0]["user_id"],second["users"][0]["user_id"]}=={a["id"],b["id"]}
assert all(x["role_effective"] for x in first["users"]+second["users"])
bad = rpc("convay_role_impact_preview",rt,{**args,"p_limit":101},expected=(400,500))
assert bad["code"]=="22023"
missing = rpc("convay_role_impact_preview",rt,{"p_role_id":rid()},expected=(404,400,500))
assert missing["code"]=="P0002"
sql(f"SELECT public.convay_save_role('{role_id}','Impact fixture','Test','Custom','Inactive',ARRAY['mtg_view']);")
inactive = rpc("convay_role_impact_preview",rt,{"p_role_id":role_id})
assert inactive["assigned_user_count"]==2 and inactive["effective_user_count"]==0
assert not any(x["role_effective"] for x in inactive["users"])
assert sql(f"SELECT count(*) FROM public.convay_user_roles WHERE role_id='{role_id}';",tuples=True)=="2"
assert sql("SELECT has_function_privilege('anon','public.convay_role_impact_preview(uuid,uuid,integer)','EXECUTE');",tuples=True)=="f"
assert sql("SELECT has_function_privilege('authenticated','public.convay_role_impact_preview(uuid,uuid,integer)','EXECUTE');",tuples=True)=="t"
print("ROLE_IMPACT_REAL_AUTH_PASS: root-only read, counts, pagination, inactive role, denial and no mutation",flush=True)
