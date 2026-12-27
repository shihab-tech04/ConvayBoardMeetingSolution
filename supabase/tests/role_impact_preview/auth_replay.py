"""Verify the role impact preview against isolated Auth and SQL only."""
from pathlib import Path
import runpy
root = Path(__file__).resolve().parents[3]
scope = runpy.run_path(str(root / "supabase/tests/tenant_meeting_submission/auth_replay.py"),
                       run_name="__main__")
exec(compile((root / "supabase/tests/role_impact_preview/assertions.py").read_text(),
             "role_impact_preview/assertions.py", "exec"), scope)
