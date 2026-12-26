"""MT-26 against a disposable full-source Supabase replay; never a hosted project."""
from concurrent.futures import ThreadPoolExecutor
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
        k, v = line.split('=', 1)
        values = shlex.split(v)
        if len(values) == 1:
            env[k] = values[0]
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
    headers = {
        'apikey': service if service_call else anon,
        'Authorization': 'Bearer ' + token,
        'Content-Type': 'application/json',
        'Prefer': 'return=representation',
    }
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

source = 'MTG-MT26-LOCAL'
sql(f"""
begin;
select set_config('request.jwt.claim.sub','{root}',true);
insert into public.convay_entity_records(entity_key,record_id,payload)
values('bms.meetings','{source}',
 '{{"id":"{source}","meeting_id":"{source}","approval_status":"Completed","secret_note":"fixture only"}}'::jsonb);
commit;
""")
before = json.loads(sql(f"select jsonb_build_object('payload',payload,'revision',revision)::text from public.convay_entity_records where entity_key='bms.meetings' and record_id='{source}';"))
revision = before['revision']
values = {
    'meeting_title': 'Next local board meeting', 'committee': 'Board',
    'meeting_type': 'Regular', 'meeting_date': '2027-01-20',
    'start_time': '10:00', 'end_time': '12:00', 'time_zone': 'UTC', 'mode': 'Physical',
}
def command(request_id):
    return {'p_source_meeting_id': source, 'p_expected_source_revision': revision,
            'p_request_id': request_id, 'p_next_values': values}
def create(request_id):
    return call('/rest/v1/rpc/convay_create_next_meeting', token,
                command(request_id), method='POST')

created = create('mt26-real-auth-first')
assert created['outcome'] == 'created' and created['source_meeting_id'] == source
new_id = created['new_meeting_id']
assert new_id != source and new_id.startswith('MTG-')
rows = call('/rest/v1/convay_entity_records?entity_key=eq.bms.meetings&record_id=eq.' + new_id +
            '&select=record_id,payload,revision,tenant_id', token)
assert len(rows) == 1 and rows[0]['record_id'] == new_id and rows[0]['tenant_id'] is None
payload = rows[0]['payload']
assert payload['id'] == new_id and payload['meeting_id'] == new_id
assert payload['source_meeting_id'] == source and payload['approval_status'] == 'Draft'
assert 'secret_note' not in payload
retry = create('mt26-real-auth-first')
assert retry['outcome'] == 'already_created' and retry['new_meeting_id'] == new_id

with ThreadPoolExecutor(max_workers=2) as pool:
    concurrent = list(pool.map(lambda _: create('mt26-real-auth-concurrent'), range(2)))
assert len({item['new_meeting_id'] for item in concurrent}) == 1
assert {item['outcome'] for item in concurrent} == {'created', 'already_created'}
assert sql("select count(*) from convay_private.next_meeting_receipts where request_id='mt26-real-auth-concurrent';") == '1'

changed = {**command('mt26-real-auth-first'), 'p_next_values': {**values, 'meeting_title': 'Changed'}}
denied = call('/rest/v1/rpc/convay_create_next_meeting', token, changed,
              method='POST', expected=(409,))
assert denied.get('code') == '23505'
denied = call('/rest/v1/rpc/convay_create_next_meeting', anon, command('mt26-anon'),
              method='POST', expected=(401, 403, 404))
assert denied is not None
denied = call('/rest/v1/convay_entity_records?entity_key=eq.bms.meetings&record_id=eq.' + new_id,
              token, {'payload': {**payload, 'source_meeting_id': 'FORGED'}},
              method='PATCH', expected=(403,))
assert denied.get('code') == '42501'
after = json.loads(sql(f"select jsonb_build_object('payload',payload,'revision',revision)::text from public.convay_entity_records where entity_key='bms.meetings' and record_id='{source}';"))
assert before == after
assert sql("select has_table_privilege('authenticated','convay_private.next_meeting_receipts','SELECT,INSERT,UPDATE,DELETE');") == 'f'
print('MT26_REAL_AUTH_FULL_SCHEMA_PASS: create, readback, retry, concurrent retry, denial and immutable provenance', flush=True)
