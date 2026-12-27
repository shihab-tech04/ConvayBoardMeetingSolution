"""Run the existing disposable full-source tenant fixture before policy acceptance."""
from pathlib import Path
import runpy
root = Path(__file__).resolve().parents[3]
scope = runpy.run_path(str(root/"supabase/tests/tenant_meeting_submission/auth_replay.py"),run_name="__main__")
exec(compile((root/"supabase/tests/approved_voting_policies/auth_assertions.py").read_text(),
             "approved_voting_policies/auth_assertions.py","exec"),scope)
