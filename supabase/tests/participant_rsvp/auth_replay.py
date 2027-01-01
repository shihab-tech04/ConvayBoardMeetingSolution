"""Exercise participants with a fresh disposable local Auth database."""
from pathlib import Path
import runpy

root = Path(__file__).resolve().parents[3]
scope = runpy.run_path(
    str(root / "supabase/tests/tenant_meeting_submission/auth_replay.py"),
    run_name="__main__",
)
exec(
    compile(
        (root / "supabase/tests/participant_rsvp/auth_assertions.py").read_text(),
        "participant_rsvp/auth_assertions.py",
        "exec",
    ),
    scope,
)

# Independently named regression, after the existing participant journey has
# completed, using the same isolated signed Auth/REST infrastructure.
exec(
    compile(
        (root / "supabase/tests/tenant_legacy_revocation/auth_assertions.py").read_text(),
        "tenant_legacy_revocation/auth_assertions.py",
        "exec",
    ),
    scope,
)
