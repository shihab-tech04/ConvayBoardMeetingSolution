"""Full source replay, then real Auth acceptance on disposable scoped records."""
from pathlib import Path
import runpy
root_path=Path(__file__).resolve().parents[3]
scope=runpy.run_path(str(root_path/"supabase/tests/tenant_meeting_submission/auth_replay.py"),run_name="__main__")
scope["root_path"]=root_path
exec(compile((root_path/"supabase/tests/scoped_outcomes/auth_assertions.py").read_text(),
             "scoped_outcomes/auth_assertions.py","exec"),scope)
