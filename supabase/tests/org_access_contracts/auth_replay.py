"""Run organization and access SQL contracts with disposable local Auth."""
from pathlib import Path
import runpy
root_path=Path(__file__).resolve().parents[3]
scope=runpy.run_path(str(root_path/"supabase/tests/tenant_meeting_submission/auth_replay.py"),run_name="__main__")
exec(compile((root_path/"supabase/tests/org_access_contracts/auth_assertions.py").read_text(),
             "org_access_contracts/auth_assertions.py","exec"),scope)
