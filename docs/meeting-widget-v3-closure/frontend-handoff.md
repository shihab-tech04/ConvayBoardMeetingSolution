# Convay Meeting Widget V3 — Backend & CI Integration Handoff (ChatGPT Work — Rev03)

- **From**: Frontend UX/UI Execution Stream (Gemini)
- **To**: Backend, SQL, API, Security & CI Integration Owner (ChatGPT Work — Controller `#67` / PR `#340`)
- **Pinned Frontend Baseline**: Main `3af46726289ed3437c43588c8c409a23e31e26f1`
- **Freeze Compliance**: Zero modifications to `supabase/`, SQL migrations, RPC signatures/payloads, Edge Functions, lifecycle status enums, auth/RBAC/RLS policies, `package.json`, lockfiles, `.github/workflows/*`, `vite.config.ts`, `QUICK_MEETINGS_RELEASED`, or Nadia-owned files.

---

## 1. Non-Force Reconciliation Instructions

1. Reconcile only the **20 frontend/test files** enumerated in `docs/meeting-widget-v3-closure/frontend-acceptance.md` Section 4 (plus non-public docs under `docs/meeting-widget-v3-closure/` if archiving acceptance evidence outside `public/` and `dist/`).
2. Use a standard 3-way merge / cherry-pick against latest Main or PR `#340`; **do not force-overwrite** backend or SQL commits.
3. Confirm **`R11` Hygiene**: Verify `public/assets/aistudio/*.txt` remain deleted and that CI/release checks block internal prompts, CSV registers, or screenshots from entering `public/` or `dist/`.
4. Confirm `QUICK_MEETINGS_RELEASED` remains `false`.

---

## 2. Backend Contract Extensions, CI & Release Gates Required by ChatGPT Work

| Ref | Surface / Contract | Current Frontend Behavior (Verified Locally) | Action Required by ChatGPT Work |
|---|---|---|---|
| **R03 / UX-G03** | `bms.conflicts` (`recordConflictDeclarationAtomic`) | `AddConflictDeclarationModal` keys selection by `agenda_id`, disambiguates duplicate titles, and blocks conflict submission against duplicate agenda titles (`role="alert"` + disabled submit when `!rosterUnavailable`) without modifying frozen RPC payloads. | Confirm SQL schema/RLS & constraint validation for explicit `agenda_id` persistence on `bms.conflicts` so duplicate agenda titles remain uniquely bound server-side. |
| **UX-G02 / UX-G04** | `bms.attendance`, `bms.rsvp`, `bms.actions` (`convay_entity_records`) | `RecordAttendanceModal`, `ManageRSVPModal`, `AssignAlternateModal`, and `AssignActionItemModal` key participants by `participant_id` and block unverified silent free-text fallback (`!rosterUnavailable`). | Confirm SQL schema & server-side RBAC/RLS validation for explicit `participant_id` persistence while supporting authorized `AddExternalInviteeModal` / opt-in external owners. |
| **R04 / UX-G08** | `POST /rest/v1/rpc/convay_meeting_template_manage` (`p_action = "list"`) | Displays truthful notice in `SelectMeetingTemplateModal` when `directoryCapReached = anyScopeHitCap \|\| allEntries.length >= 100` while preserving the frozen single-request contract. | Add backward-compatible optional pagination/search (`limit`, `offset`/`cursor`, `search`, `total_count`) to `list` RPC and verify `>100` tenant templates against hosted SQL. |
| **UX-G09 / R02 / R10** | `10` partial catalog options (`MT-05/07/11/13/14/15/18/19/22/24`) + `request_id` idempotency | Config fields, validation, single-flight locks, and UUID `request_id` retry reuse pass locally; downstream multi-user server/provider dispatch remains `UNVERIFIED`. | Verify hosted SQL idempotency ledger (`SQL-01`) and downstream provider/dispatch execution for the `10` partial capabilities and all `30` modal writes. |
| **MT-17 / MT-18..25** | Approval prerequisite, invitations, RSVP, acknowledgements, reminders, readiness | Frontend enforces approval prerequisite before scheduling and preserves queued vs delivered vs failed states. | Verify hosted Supabase RPCs, RLS policies, notification dispatch receipts, and live persistence across refresh. |
| **R05 / UX-G11** | Protected GitHub Actions CI workflow (`.github/workflows/*`) | Executable Playwright CLI Chromium suite (`src/test/e2e/v3-template-workflow.playwright.mjs`) passes locally with hard `assert()` gates (including custom `ESG-2026` wizard, reload readback, R03 conflict block, and Viewer denial). | Wire the verified Playwright CLI command below into the protected CI workflow alongside `tsc`, Vitest shards, and `vite build`. |
| **R06** | `ORIG-M01..M12` vs `F01–F12` & RFP `MT-17..MT-25` | `frontend-milestones.csv` keeps `F01–F12` classified as supplemental groups and `ORIG-M01..M12` explicitly `UNVERIFIED`. | Reconcile against the canonical Convay master ledger (`WHAT IS DONE / RESUME FROM HERE`) after hosted SQL & live integration pass. |
| **R07 / R08** | Manual AT (NVDA/VoiceOver) & external design pixel diff | Automated accessibility & 9-breakpoint Chromium screenshots PASS; manual AT (`R07`) and external Figma golden pixel diff (`R08`) remain `UNVERIFIED`. | Execute Section 6 manual AT checklist in `frontend-acceptance.md` and compare staging against golden Figma frames if pixel sign-off is required. |
| **R09** | `pnpm-lock.yaml` frozen install | Absent in workspace container; `package.json` & lockfiles frozen and untouched. | Run `pnpm install --frozen-lockfile` against authoritative repository `pnpm-lock.yaml` in CI/release environment. |

---

## 3. Verified Runnable Commands for CI Wiring

```bash
# 1. Clean reproducible install (ChatGPT Work CI environment with pnpm-lock.yaml)
pnpm install --frozen-lockfile

# 2. TypeScript check
npm run typecheck

# 3. Focused Meeting Widget V3 closure suites
npx vitest run \
  src/test/meeting-widget-v3-ux-closure.test.tsx \
  src/test/meeting-widget-v3-41-options-and-30-modals.test.tsx \
  src/test/meeting-widget-v3-r01-41-options-functional.test.tsx \
  src/test/meeting-widget-v3-r02-30-modals-journeys.test.tsx \
  src/test/mt-17-approval-prerequisite.test.ts \
  src/test/convay-v3-template-builder.test.tsx \
  src/test/convay-v3-dynamic-wizard-and-lifecycle.test.tsx \
  src/test/convay-v3-staged-file-and-recovery-closure.test.tsx \
  src/test/convay-v3-template-loading-permissions-and-fields.test.tsx

# 4. Full Vitest regression suite (2 sequential shards)
npx vitest run --shard=1/2 --reporter=dot
npx vitest run --shard=2/2 --reporter=dot

# 5. Production build + asset hygiene gate (R11)
npm run build
test ! -d public/assets/aistudio

# 6. Real-browser Playwright CLI verification (dev/preview server on http://localhost:3000)
playwright-cli open http://localhost:3000
playwright-cli run-code "$(cat src/test/e2e/v3-template-workflow.playwright.mjs)"
playwright-cli close
```

---

## 4. Ledger Summary Snippet (Single Canonical Master Ledger Format)

- **WHAT IS DONE (Standalone Frontend — Local Contract Fixtures & Chromium Browser, Rev03)**:
  - Completed Batches `B00–B07` (`R01–R11`, `UI01–UI06`, `MT-01..MT-41`, `MOD-01..MOD-30`, `UX-G01..UX-G14`), adding `42` `R01` option/cap tests and `31` `R02` modal/reachability tests alongside live `R03` duplicate agenda-title conflict blocking (`!rosterUnavailable`) and `R04` cross-scope `100`-template directory cap notice.
  - `npm run typecheck`: PASS (`0` errors); Full Vitest suite: PASS (`180/180` Shard 1/2 + `180/180` Shard 2/2 = **`360/360` files, `3,256/3,256` tests**); `npm run build`: PASS (`public/` and `dist/` verified clean per `R11`); Playwright CLI Chromium suite: PASS (exit `0`, `0` page errors, `13` PNGs inspected).
  - Explicitly `UNVERIFIED`: Hosted SQL/RLS/LiveKit/Providers, CI workflows (`.github/workflows/*`), `ORIG-M01..M12` (`R06`), manual AT (`R07`), external reference pixel diff (`R08`), and frozen lockfile install (`R09`).
- **RESUME FROM HERE (ChatGPT Work Integration)**:
  - Reconcile the `20` frontend/test files into PR `#340`, confirm `participant_id`/`agenda_id` persistence & optional `list` pagination in hosted SQL, run `pnpm install --frozen-lockfile`, wire the Playwright CLI suite into `.github/workflows/*`, execute hosted SQL/provider/RLS + manual AT checks, and update canonical milestone crosswalk.
