# Convay Meeting Widget V3 — Backend & CI Integration Handoff (ChatGPT Work)

- **From**: Frontend UX/UI Execution Stream (Gemini)
- **To**: Backend, SQL, API, Security & CI Integration Owner (ChatGPT Work — Controller `#67` / PR `#340`)
- **Pinned Frontend Baseline**: Main `3af46726289ed3437c43588c8c409a23e31e26f1`
- **Freeze Compliance**: Zero modifications to `supabase/`, SQL migrations, RPC signatures/payloads, Edge Functions, lifecycle status enums, auth/RBAC/RLS policies, `package.json`, lockfile, `.github/workflows/*`, `QUICK_MEETINGS_RELEASED`, or Nadia-owned files.

---

## 1. Non-Force Reconciliation Instructions

1. Reconcile only the **18 frontend/test files** enumerated in `docs/meeting-widget-v3-closure/frontend-acceptance.md` Section 4 (plus non-public docs under `docs/meeting-widget-v3-closure/` if archiving acceptance evidence outside `public/` and `dist/`).
2. Use a standard 3-way merge / cherry-pick against latest Main or PR `#340`; **do not force-overwrite** backend or SQL commits.
3. Confirm removal of the stale accidental duplicate directory `app/applet/src/test/mt-17-approval-prerequisite.test.ts` if present in the integration branch while preserving canonical `src/test/mt-17-approval-prerequisite.test.ts`.
4. Confirm `QUICK_MEETINGS_RELEASED` remains `false` and `dist/` / `public/assets/` remain free of internal prompts, CSV registers, and screenshots.

---

## 2. Backend Contract Extensions & Hosted Verification Items

None of these items block standalone frontend acceptance (which passes 100% against local contract fixtures), but each requires ChatGPT Work verification before declaring overall hosted Meeting Widget 100% / LIVE:

| Ref | Surface / Contract | Current Frontend Behavior (Verified Locally) | Action Required by ChatGPT Work |
|---|---|---|---|
| **UX-G08** | `POST /rest/v1/rpc/convay_meeting_template_manage` (`p_action = "list"`) | Displays truthful notice in `SelectMeetingTemplateModal` when `templates.length >= 100` while preserving existing single-request contract. | Add backward-compatible optional pagination/search (`limit`, `offset`/`cursor`, `search`, `total_count`) to `list` RPC and verify >100 tenant templates against hosted SQL. |
| **UX-G02 / UX-G03** | `bms.conflicts`, `bms.attendance`, `bms.actions` (`convay_entity_records`) | `AddConflictDeclarationModal`, `RecordAttendanceModal`, `ManageRSVPModal`, `AssignAlternateModal`, and `AssignActionItemModal` key selection strictly by `participant_id` and `agenda_id`, disambiguate duplicate names/titles, and block unverified silent free-text fallback on empty/loading/error rosters. | Confirm SQL schema/RLS & constraint validation for explicit `participant_id` and `agenda_id` persistence so same-named participants and duplicate agenda titles remain uniquely bound server-side. |
| **UX-G04** | Identity-bound writes vs external invitee / external action owner | UI distinguishes explicit external opt-in (`AssignActionItemModal` checkbox & `AddExternalInviteeModal`) from missing/failed roster lookups. | Enforce server-side RBAC/RLS validation rejecting arbitrary unverified participant IDs on identity-bound RPCs while allowing authorized external invitee flows. |
| **UX-G09** | Mutation idempotency (`request_id`) across template & contextual modals | Frontend enforces single-flight lock and exact UUID `request_id` reuse on retry. | Verify hosted SQL idempotency replay and conflict resolution across all 30 modal write paths and `convay_meeting_template_manage`. |
| **MT-17 / MT-18..25** | Approval prerequisite, invitations, RSVP, acknowledgements, reminders, readiness | Frontend enforces approval prerequisite before scheduling and preserves truthful queued vs delivered vs failed states. | Verify hosted Supabase RPCs, RLS policies, email/notification dispatch receipts, and live persistence across refresh. |
| **UX-G11** | Protected GitHub Actions CI workflow (`.github/workflows/*`) | Executable Playwright browser verification (`src/test/e2e/v3-template-workflow.playwright.mjs`) passes locally against live dev server with hard `assert()` gates. | Wire the runnable Playwright CLI command below into the protected workflow alongside `npm run typecheck`, Vitest, and `npm run build`. |
| **ORIG-M01..M12** | Original 12 Convay Meeting Widget Milestones crosswalk | `frontend-milestones.csv` reports standalone `F01–F12` as PASS and marks `ORIG-M01..M12` as `UNVERIFIED` because `docs/MASTER_PROMPT_VALIDATION.md` documents legacy Government Office UI. | Reconcile against the canonical Convay master ledger (`WHAT IS DONE / RESUME FROM HERE`) once hosted SQL & live integration checks pass. |

---

## 3. Verified Runnable Commands for CI Wiring

```bash
# 1. TypeScript check
npm run typecheck

# 2. Focused Meeting Widget V3 closure suites
npx vitest run \
  src/test/meeting-widget-v3-ux-closure.test.tsx \
  src/test/meeting-widget-v3-41-options-and-30-modals.test.tsx \
  src/test/mt-17-approval-prerequisite.test.ts \
  src/test/convay-v3-template-builder.test.tsx \
  src/test/convay-v3-dynamic-wizard-and-lifecycle.test.tsx \
  src/test/convay-v3-staged-file-and-recovery-closure.test.tsx \
  src/test/convay-v3-template-loading-permissions-and-fields.test.tsx

# 3. Full Vitest regression suite (sharded for predictable CI wall-clock time)
npx vitest run --shard=1/2 --reporter=dot
npx vitest run --shard=2/2 --reporter=dot

# 4. Production build (regular live = true, Quick Meeting = false)
npm run build

# 5. Real-browser Playwright CLI verification (requires dev/preview server on http://localhost:3000)
playwright-cli open http://localhost:3000
playwright-cli run-code "$(cat src/test/e2e/v3-template-workflow.playwright.mjs)"
playwright-cli close
```

---

## 4. Ledger Summary Snippet (Single Canonical Master Ledger Format)

- **WHAT IS DONE (Standalone Frontend — Local Contract Fixtures & Chromium Browser)**:
  - Completed Batches `B00–B07` covering `UI01–UI06`, all `41` catalog options (`MT-01..MT-41`), all `30` contextual modals (`MOD-01..MOD-30`), and all `14` audit findings (`UX-G01..UX-G14`).
  - `npm run typecheck`: PASS (`0` errors); Full Vitest suite: PASS (`357/357` files, `3,165/3,165` tests); `npm run build`: PASS (`dist/` and `public/assets/` verified clean); Playwright CLI browser suite: PASS (`9` breakpoints `320–1920px` including `200%` zoom reflow, authentic Topbar Dark Mode, stacked modal focus/scroll lock, 503 error/retry recovery, Quick Meeting OFF, `0` page errors).
  - Non-public acceptance pack written to `docs/meeting-widget-v3-closure/` (`10` deliverables).
- **RESUME FROM HERE (ChatGPT Work Integration)**:
  - Reconcile the 18 frontend/test files into PR `#340`, confirm `participant_id`/`agenda_id` persistence & optional `list` pagination in hosted SQL, wire the Playwright CLI suite into `.github/workflows/*`, execute hosted SQL/provider/RLS acceptance, and update canonical milestone crosswalk.
