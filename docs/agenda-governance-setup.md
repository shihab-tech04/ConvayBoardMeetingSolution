# Agenda preparation and governance

Create an agenda with a name and at least one authorized approver. CC recipients are optional. Add and edit the agenda items in the preparation view, then choose **Save and proceed to next** to open the document format gallery. There is no separate root governance step.

Item details remain available in the preparation view. Duration is optional. When supplied, it must be between 1 and 480 minutes. Items for a decision or approval, and items requiring a vote, still need a proposed decision. The document format is confirmed against the saved agenda content before final preview and submission.

Governance bodies remain available for existing scoped agendas and can be managed by authorized administrators. An explicitly selected body continues to scope its recipients. New agendas can proceed without selecting a body. Existing records and approval history are preserved.

## Verification

Run `npm run typecheck`, `npm run build` and `npm test` for the frontend. The SQL integration test in `supabase/tests/agenda_studio_phase2/direct_template_flow.sql` exercises creation, item saving, template confirmation, submission and review decisions. It uses synthetic identities and a simulated printable artifact in a transaction that rolls back. Run it against a test database with the latest migrations installed. It does not verify the external renderer or real sign-in sessions.
