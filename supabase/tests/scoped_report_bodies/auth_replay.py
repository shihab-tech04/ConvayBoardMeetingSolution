"""Real Auth and PostgREST report scope tests on a disposable full-source stack."""
from pathlib import Path
import runpy
root = Path(__file__).resolve().parents[3]
scope = runpy.run_path(str(root / "supabase/tests/tenant_meeting_submission/auth_replay.py"),
                       run_name="__main__")
exec(compile((root / "supabase/tests/scoped_report_bodies/auth_assertions.py").read_text(),
             "scoped_report_bodies/auth_assertions.py", "exec"), scope)
