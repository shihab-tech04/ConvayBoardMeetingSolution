"""Run rollback-only meeting lifecycle SQL contracts in disposable Supabase."""
from pathlib import Path
import runpy
root_path=Path(__file__).resolve().parents[3]
scope=runpy.run_path(str(root_path/"supabase/tests/tenant_meeting_submission/auth_replay.py"),run_name="__main__")
for name in ("mt18_request_meeting_revision.sql","mt19_reject_meeting.sql","mt20_schedule_publish.sql",
             "mt22_start_meeting.sql","mt24_reschedule_meeting.sql","mt25_cancel_meeting.sql","mt22_missing_schedule_guard.sql"):
    source=(root_path/"supabase/tests"/name).read_text()
    assert "begin;" in source.lower() and "rollback;" in source.lower()
    scope["sql"](source)
    print("LIFECYCLE_ROLLBACK_SQL_PASS",name,flush=True)
