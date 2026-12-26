# Convay frontend audit of ZIP 31

23 December 2026

## Decision

Use the latest GitHub Main as the base. Reconcile the useful UI changes in ZIP 31 selectively. The ZIP is a mixed snapshot and is not ready for a full repository replacement.

The audit covers the non-Agenda frontend. Agenda Maker and Nadia-owned work remain excluded. No repository, hosted database or production records were changed.

## Comparison

The uploaded file was `convayboardmeetingsolution (31).zip`. Its SHA-256 is `8fdda7142ec492cda10d36e063621ec293416d29f4923c0b6695ae949a0aa5e1`.

GitHub Main was `dcda874ce6e8c88e0f23bdc44ac3614e5f98a55f`. The GitHub recursive tree was complete and contained 1,445 tracked blobs. ZIP 31 contained 1,472 files. Comparing Git blob hashes at matching paths found 1,434 identical files, 7 different files, 4 missing tracked files and 31 extra files. The ZIP had no absolute or parent-traversal paths in the inspected file names. It contains no Git history that establishes its commit identity.

The last Gemini prompt in the ZIP is the exact Rev01 file supplied earlier. Main advanced by two commits since the prior checkpoint through PR #446. That change protects meeting-template mutation receipt identity and adds regression tests.

## Changes to retain or reconcile

| Path | ZIP finding | Action |
|---|---|---|
| src/app/pages/administration/CommunicationTemplateManager.tsx | Adds an application discard confirmation and form validation, plus workspace styling | Retain useful behavior after testing focus, nested dialogs and contract validation |
| src/app/pages/administration/communicationTemplates.ts | Adds client validation | Align with the existing SQL limits and exact variable grammar before accepting |
| src/app/pages/administration/NotificationRuleManager.tsx | Adds inline validation and styles workspace controls | Retain if it matches authorized states and server constraints |
| src/app/pages/administration/NotificationDeliveryPage.tsx | Adds date-range validation and styles filters and controls | Retain and verify query and retry behavior |
| src/app/pages/administration/ScopedWorkflowHistoryPage.tsx | Styles workspace and messages | Retain only compatible presentation changes |
| src/app/pages/governance/OrganizationStructurePage.tsx | Replaces browser confirmation with an application dialog | Retain if discard, keyboard and save-in-flight behavior remain correct |
| src/app/services/saas/meetingTemplateControl.ts | Removes Main’s request/receipt identity checks from PR #446 | Reject this regression and keep Main’s implementation and test |

The ZIP’s new communication validation accepts a two-character name. The current SQL requires 3–160 characters. SQL also limits a single-line subject to 180 characters and body to 4,000 characters and rejects malformed or unsupported variable syntax. The ZIP’s regular expression only checks complete variable pairs and trims the token. Align client feedback with the existing server contract while leaving server validation authoritative.

## Missing tracked files

The ZIP omits `pnpm-lock.yaml`, `services/agenda-renderer/Dockerfile`, `src/test/meeting-template-mutation-identity.test.ts` and `supabase/tests/agenda_studio_phase1/office-deno.lock`. Preserve these from Main. The renderer and Agenda lockfile are outside the frontend scope.

A clean offline frozen install check with the ZIP’s package manifest failed with `ERR_PNPM_NO_LOCKFILE`. The environment had pnpm 11 and no project dependencies or pnpm store. Full TypeScript, Vitest and browser execution for ZIP 31 were not performed. The authoritative repository’s CI uses a frozen lockfile. Do not generate a replacement lockfile from the ZIP.

## Added files and exposure

The 31 extras consist of 19 AI Studio workspace files, 9 files under `public/assets/aistudio/`, and 3 test files. The 9 public extras are internal documents and checksums, including two copies of the prior prompt, registers and the master document. Exclude these newly added files from the release candidate. Five screenshots in the same directory already match tracked Main files. Preserve the existing baseline and review any cleanup through the authorized release workflow. Keep working documents outside public build assets.

The three new tests need selective review.

- `frontend-closure-validation.test.tsx` covers useful validation and discard behavior with mocked components. Verify the mocks against the actual current services and exercise the real shared confirmation where appropriate. Its communication validation expectations must follow the SQL contract.
- `ni-01-notification-rule-read-evidence.test.tsx` mocks an older registry and expects write controls to be unavailable. Current routes render the scoped NotificationRuleManager. Rework tests around the current scoped manager and its authorized mutations.
- `ni-03-delivery-evidence.test.tsx` expects a blanket unavailable provider view. Current routes render the scoped in-app NotificationDeliveryPage with export and conditional retry. Separate in-app behavior from unconfigured external delivery and test the current component.

These are source-level findings. The three ZIP tests were not executed.

## Remaining UI scope

The ZIP changes do not complete the Meeting Template Builder, AD-10–AD-12 administration, AD-01–AD-03 workflow configuration, or AD-07 voting policy integration. Those source files match Main or remain guarded by existing unavailable states. AD-13 and NI-01–NI-03 already have scoped implementations that require regression and hosted acceptance. Review other applicable UI contracts against the canonical register. Keep server-dependent actions unavailable until their approved contracts work.

## Release evidence

[PR #446](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/pull/446) merged the receipt identity protection. Its candidate [Pages checks](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/actions/runs/51228042242), [runtime checks](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/actions/runs/51228042228), [renderer checks](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/actions/runs/51228042231) and [recovery checks](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/actions/runs/51228042316) reported success for candidate head `a58b35da23facc064ba9ebb0676f933a0e3cdacb`. Those checks do not certify ZIP 31. The current Main’s deployed manifest and hosted journeys were not independently verified during this audit.

## Next action

Give Gemini the revised Rev02 prompt and handoff documents. Have it reconcile the compatible UI changes on current Main, preserve #446 and rerun the relevant tests. Keep SQL, authorization, release and hosted acceptance with ChatGPT Work. No production deployment was performed.
