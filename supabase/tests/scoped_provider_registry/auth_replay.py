"""Verify provider status against the disposable full-source Supabase Auth stack."""
from pathlib import Path
import runpy
root_path=Path(__file__).resolve().parents[3]
scope=runpy.run_path(str(root_path/"supabase/tests/tenant_meeting_submission/auth_replay.py"),run_name="__main__")
exec(compile((root_path/"supabase/tests/scoped_provider_registry/auth_assertions.py").read_text(),
             "scoped_provider_registry/auth_assertions.py","exec"),scope)
