-- Rehearse the existing draft-only migration using its hosted history version.
-- The rename aligns migration tracking; it does not reapply production DDL.
\ir ../../migrations/20261222053901_convay_voting_policy_drafts.sql
