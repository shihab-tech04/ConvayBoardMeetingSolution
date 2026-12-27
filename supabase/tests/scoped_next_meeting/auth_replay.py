"""Exercise MT-26 with real local Auth and the full source migration stack."""
from pathlib import Path
import runpy

root = Path(__file__).resolve().parents[3]
scope = runpy.run_path(str(root / "supabase/tests/tenant_meeting_submission/auth_replay.py"),
                       run_name="__main__")
exec(compile((root / "supabase/tests/scoped_next_meeting/auth_assertions.py").read_text(),
             "scoped_next_meeting/auth_assertions.py", "exec"), scope)
