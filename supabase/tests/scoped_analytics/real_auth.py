"""RP-02 against a disposable full-source Supabase replay; never a hosted project."""
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlparse
from urllib.request import Request, urlopen
import json
import re
import secrets
import shlex
import subprocess
import sys
import uuid

env = {}
for line in Path(sys.argv[1]).read_text().splitlines():
    if re.fullmatch(r'[A-Z_][A-Z0-9_]*=.*', line):
        key, value = line.split('=', 1)
        parsed_value = shlex.split(value)
        if len(parsed_value) == 1:
            env[key] = parsed_value[0]
base = env.get('API_URL', '').rstrip('/')
parsed = urlparse(base)
assert parsed.scheme == 'http' and parsed.hostname in ('127.0.0.1', 'localhost')
assert parsed.port == 54321 and not parsed.username and not parsed.path
anon = env.get('ANON_KEY') or env.get('PUBLISHABLE_KEY')
service = env.get('SERVICE_ROLE_KEY') or env.get('SECRET_KEY')
assert anon and service
container = 'supabase_db_convay-voting-auth'
subprocess.run(['docker', 'inspect', container], check=True,
               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def sql(query):
    process = subprocess.run(
        ['docker', 'exec', '-i', container, 'psql', '-X', '-qAt',
         '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres'],
        input=query, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )
    if process.returncode:
        raise RuntimeError('Disposable SQL failed: ' + process.stderr[-1200:])
    return process.stdout.strip()


def call(path, token, data=None, method='GET', expected=(200,), service_call=False):
    assert path.startswith('/') and not path.startswith('//')
    headers = {'apikey': service if service_call else anon,
               'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'}
    request = Request(base + path, json.dumps(data).encode() if data is not None else None,
                      headers, method=method)
    try:
        with urlopen(request, timeout=30) as response:
            status, raw = response.status, response.read()
    except HTTPError as error:
        status, raw = error.code, error.read()
    if status not in expected:
        code = ''
        try:
            code = str(json.loads(raw).get('code', ''))
        except Exception:
            pass
        raise AssertionError(f'{method} {path.split("?")[0]}: HTTP {status} / {code}')
    return json.loads(raw) if raw else None


root = str(uuid.UUID(sql("select user_id from public.user_profiles where account_role='super_admin' and account_status='active';")))
email = sql(f"select email from auth.users where id='{root}';")
assert email == 'convay-local-root@example.com'
password = secrets.token_urlsafe(24) + 'aA1!'
call('/auth/v1/admin/users/' + root, service, {'password': password},
     method='PUT', expected=(200,), service_call=True)
session = call('/auth/v1/token?grant_type=password', anon,
               {'email': email, 'password': password}, method='POST')
token = session['access_token']
assert call('/auth/v1/user', token)['id'] == root
meeting = 'MTG-RP02-LOCAL'
sql(f"""
begin;
select set_config('request.jwt.claim.sub','{root}',true);
insert into public.convay_entity_records(entity_key,record_id,payload) values
 ('bms.meetings','{meeting}', '{{"id":"{meeting}","meeting_id":"{meeting}","meeting_title":"RP02 Local Board","participant_count":"99","approval_status":"Completed","mode":"Physical"}}'),
 ('bms.participants','RP02-P1', '{{"id":"RP02-P1","participant_id":"RP02-P1","meeting_id":"{meeting}","user_id":"{root}"}}'),
 ('bms.participants','RP02-P2', '{{"id":"RP02-P2","participant_id":"RP02-P2","meeting_id":"{meeting}","user_id":"{root}"}}'),
 ('bms.attendance','RP02-A1', '{{"id":"RP02-A1","meeting_id":"{meeting}","participant_id":"{root}","attendance_status":"Present"}}');
insert into convay_private.live_attendance_commands(request_id,actor_id,meeting_id,participant_id,next_status,expected_revision,receipt) values
 ('rp02-local-000001','{root}','{meeting}','{root}','Present',0,'{{"attendanceId":"RP02-A1"}}'),
 ('rp02-local-000002','{root}','{meeting}','{root}','Temporarily Away',1,'{{"attendanceId":"RP02-A1"}}');
commit;
notify pgrst,'reload schema';
""")
args = {'p_report': 'participation', 'p_tenant_id': None, 'p_search': 'RP02 Local Board'}
result = call('/rest/v1/rpc/convay_report_query', token, args, method='POST')
assert result['total'] == 1
row = result['rows'][0]
assert row['participant_count'] == '1'
assert row['attendance_status'] == 'Recorded' and row['current_present_count'] == 1
assert row['attendance_history_status'] == 'Recorded'
assert row['recorded_present_people'] == 1 and row['recorded_away_people'] == 1
assert root not in json.dumps(result)
denied = call('/rest/v1/rpc/convay_report_query', anon, args,
              method='POST', expected=(401, 403, 404))
assert denied is not None
foreign = str(uuid.UUID(sql("select id from convay_private.tenants where display_name='Local policy fixture';")))
denied = call('/rest/v1/rpc/convay_report_query', token,
              {**args, 'p_tenant_id': foreign}, method='POST', expected=(403,))
assert denied.get('code') == '42501'
assert sql("select has_function_privilege('authenticated','convay_private.report_attendance_projection(uuid,text)','EXECUTE');") == 'f'
print('RP02_REAL_AUTH_FULL_SCHEMA_PASS: scoped report, deduplicated people, recorded attendance, anonymous and foreign denial', flush=True)
