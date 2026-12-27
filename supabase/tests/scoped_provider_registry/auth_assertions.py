path="/rest/v1/convay_provider_connections"
observation={"provider_id":"smtp-email","status":"Connected","verified_at":"2026-01-01T00:00:00Z"}
# Synthetic local service observations never reach a hosted project.
call(path,service,observation,method="POST",service_call=True)
rows=call(path+"?select=provider_id,status,verified_at",rt)
assert len(rows)==1 and rows[0]["provider_id"]=="smtp-email" and rows[0]["status"]=="Connected"
assert call(path+"?select=provider_id,status,verified_at",at)==[]
assert call(path+"?select=provider_id,status,verified_at",bt)==[]
call(path,rt,{"provider_id":"zoom","status":"Pending Setup","verified_at":None},method="POST",expected=(403,))
call(path,at,{"provider_id":"zoom","status":"Pending Setup","verified_at":None},method="POST",expected=(403,))
call(path,anon,method="GET",expected=(401,403))
call(path,service,{"provider_id":"zoom","status":"Connected","verified_at":None},
     method="POST",service_call=True,expected=(400,))
print("PROVIDER_REGISTRY_REAL_AUTH_PASS: root read, ordinary denial, service writes, verification constraints",flush=True)
