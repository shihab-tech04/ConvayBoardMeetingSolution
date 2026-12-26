# Convay Board Meeting Solution — Non-Agenda deep audit

**Date** 22 December 2026, Bangladesh time  
**Scope** All 314 primary IDs outside Agenda Maker, plus overlapping controls and journeys. Agenda Maker and Nadia-owned work are excluded.  
**Decision** Production application is live. Full non-Agenda acceptance remains **NO-GO**.  
**Main and public release** `af8c8355c07d5c98003574971fc8f551afd237ab`

## 1. Executive findings

The public release matches Main, the exact-head Pages build succeeded, and regular live meetings are enabled. Quick Meeting is disabled. The application test run passed 3,649 of 3,649 tests across 425 files. The test pass rate is 100% for that run. No current fully accepted primary-ID numerator has been established, so the product completion percentage remains unverified.

A separate, reproducible source-trace measure found literal ID references for **137 of 314 IDs (43.6%)** in the filenames or contents of 515 test source files scanned under `src/test` and `supabase/tests`. This is reference coverage only. A match can be a comment, a negative case or a shared test. An absent match does not establish absence of implementation or tests.

The source includes substantial deployed work. Recent changes improved scoped audit, reporting, archive, communication templates, workflow history and in-app notification configuration. The latest voting changes add scoped recusal behavior and immutable draft-policy persistence. The real voting policy is not approved or issued by that draft migration.

## 2. Release and evidence

| Check | Result |
|---|---|
| [Main](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/commit/af8c8355c07d5c98003574971fc8f551afd237ab) and [public manifest](https://shihab-tech04.github.io/ConvayBoardMeetingSolution/release.json) | Matched at audit time |
| [Pages run 50982814183](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/actions/runs/50982814183) | Passed build, tests, deployment |
| [Scoped runtime](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/actions/runs/50982814222) | Passed |
| [Renderer CI](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/actions/runs/50982814214) | Passed |
| [PR 445](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/pull/445) | Open draft. Renames the migration to hosted version and adjusts its test reference. No migration body change |
| [PR 445 candidate checks](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/actions/runs/50983256875) | Disposable voting rehearsal passed; candidate is unmerged |
| [PR 445 Auth boundary](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/actions/runs/50983256802) | Local exact-schema Auth check passed |
| [Main Pages job log](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/actions/runs/50982814183/job/157394718642) | 3,649 tests passed, 425 files; separate router check passed |
| Public manifest flags | regular_live true, quick_meeting false |
| Signed-in browser | Super Admin dashboard loaded. Voting Methods showed unavailable and Create Voting Method disabled |

The public browser check was read-only. The dashboard showed seven tasks and no upcoming meetings in the observed session. These counts are not a full role or data-integrity test. A single Super Admin view cannot certify independent actors. No business records, roles, switches or deployments were changed.

## 3. Changes since the prior master checkpoint

- [PR 442](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/pull/442) merged as `7d360b10`. Scoped recusal UI and gateway contract changes use authoritative readback and block voting or ending when prior local recusals are unconfirmed. Restoration requires an approved review policy. SQL voting rehearsal remains isolated.
- [PR 443](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/pull/443) merged as `db435900`. Proposal authorization checks the active server-side Auth session, including revoked, expired and mismatched sessions in local tests.
- [PR 444](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/pull/444) merged as `af8c8355`. Adds immutable draft-only policy proposals and authorized readback. Public RPC wrappers are invokers and private implementations check the actual session, sole active platform administrator and active tenant. Local 18-case policy and Auth replays passed according to the PR.
- Hosted migration history records `20261222053901` for the policy draft. Main names the identical migration `20261222052550`. The pending PR 445 addresses this timestamp mismatch. Verify the exact head and hosted history before applying future migrations. Do not replay the already-installed DDL or rewrite hosted history.
- Fresh read-only catalog comparison matched all five policy function bodies to Main by MD5 of `pg_proc.prosrc`. Public wrappers are invokers, anonymous execution is denied, the table has RLS enabled and authenticated users have no direct SELECT/INSERT/UPDATE/DELETE grants. The draft table contains zero rows. Catalog parity does not establish a hosted authenticated write or an approved policy.
- The source has no references to the new public policy RPCs in `src` or Edge functions. The live Voting Methods page still presents its unverified configuration state. Complete approved policy issuance, client integration, real hosted Auth, attendance and voting activation remain open.

## 4. Scoped SQL findings

Connected Supabase project `cnrueblhgvdonplirlhv` was read using aggregate and catalog queries.

| Object | Current observation | Meaning |
|---|---|---|
| vote_policy_proposals | 0 rows, RLS enabled | Draft storage installed; no hosted proposal proof |
| Notification rule catalog | 0 rows | No rules currently recorded in this catalog |
| Notification rule versions | 0 rows | Versioned rule creation and activation need scoped acceptance |
| Notification rule deliveries | 0 rows | No delivery proof in this table |
| Notification delivery exports | 0 rows | Export and retry need acceptance |
| entity_changes | 523 rows | Total changes across types, not a count of workflow history |
| Policy public/private function bodies | 5 of 5 match source | Structural parity only |

Earlier master evidence records scoped workflow-history reads and notification rule and delivery pages. Those reads do not prove creation, actual delivery, export or retry. External notification providers were not enabled by the recent changes. Existing notification rows outside these tables are a separate matter.

## 5. Module assessment and next proof

| Scope | Current position | Next acceptance work |
|---|---|---|
| HM home | Live dashboard renders with tasks in the observed session | Compare counts and links to authorized records across users; empty/error/revoked access |
| MT meetings | Lifecycle code and prior MT-05/07 release evidence exist | Verify create, draft resume, independent approval, schedule, start, reschedule, cancel and completion with durable readback and idempotent retries |
| PT participants | Roster/RSVP implementation exists | Verify invitations, recipient-only RSVP, expiry, conflicts, recusal and delivery |
| DC documents/packs | Scoped document and version work exists | Verify private upload/download, exact pinned revisions, revocation, pack freeze and acknowledgement; reconcile DC-21/22 owner drafts |
| QR readiness | Rule and attendance test sources exist | Verify approved thresholds, eligible attendance, recusal and frozen policy snapshots with actual sessions |
| LM live meetings | Regular live flag is on; scoped recusal client improved | Verify provider admission, reconnect, attendance, pause/resume, end and real recording/caption delivery under approved consent |
| VT voting | New scoped recusal checks and draft-only policy storage | Approved policy issuance, authoritative attendance, production voting gateway and live ballot/close acceptance remain open. Do not activate early |
| DF follow-up | Decision, resolution and action wiring exists | Verify linked records, owners, deadlines, transitions, retry and immutable history |
| MN minutes | Source-integrity and distribution code/tests exist | Verify draft, review, revision, approval, locked version, distribution and failed delivery retry |
| AR archive | Scoped archive, register and export releases recorded | Verify cross-role denied access, confidentiality, scoped export/print and historic integrity |
| RP reports | Five scoped report queries recorded; audit query exists | Verify filters, output, data truth and denied access with real tenant records |
| GV governance | Organization, membership and hierarchy work exists | Verify scoped changes, cycle prevention, effective dates and historic grants |
| AC access | Role-aware UI and authorization controls exist | Verify direct API/SQL/Storage/media denial, revocation and sole-root protection |
| AD administration | AD-04 scoped history read live; AD-13 versioned templates; AD-07 still unavailable in UI | AD-01/02/03 need versioned policy consumers. Verify approved voting policy issuance, template writes and lifecycle |
| NI notifications | NI-01/03 scoped in-app rule and delivery surfaces implemented; catalog counts zero | Verify create/activate, eligible recipient, delivery/read/dismiss, export and retry; external channels require approved configured adapters |
| TEN/UAM/RAM/PAM SaaS and access | SQL/control-plane tests and administrative UI exist | Verify tenant onboarding/offboarding, scoped assignments, session revocation, permission propagation and root safeguards with distinct actors |
| OPS/COM | Release and historical source recovery evidence exist | Verify native recovery as applicable, approved operational targets, support and commercial policy. No invented prices, limits or legal effects |
| QM-01 | Public release flag false | Separate guest/host invitation, expiry, access, attendance and revocation acceptance before enabling |

The module assessments are triage. The current audit did not independently execute all 314 signed-in production journeys. The user previously confirmed separate test Checker/CC sessions and a scoped test meeting were unavailable. Do not fabricate actors or use customer meetings as test fixtures. The approved AI configuration is Gemini text only. No extra provider or attachment-processing activation is implied.

## 6. Open work and ordering

1. Reconcile PR 445's exact source rename to the already-installed migration. Keep its owner lane and normal checks intact. Recheck Main and hosted history before merging.
2. Complete approved versioned workflow and voting policy issuance, integration and acceptance. The voting draft must remain separate from approved policy. Verify policy changes cannot retroactively alter frozen ballots.
3. Verify tenant isolation, scoped permissions, revocation and single-root safety using authorized isolated actors. Resolve legacy ownership from authoritative mappings. Never guess tenant IDs.
4. Exercise regular meeting lifecycle, attendance/quorum, motions, ballots, decisions, minutes, archive and report output with approved test data. Include concurrency, failure, retry and denial.
5. Verify scoped notification delivery and template actions. Reconcile outstanding document/board-pack and live-attendance owner work against Main. Test approved provider workflows in their authorized environment.
6. Complete Quick Meeting separately if its approved gates pass. Check EN/BN, responsive layouts, themes and keyboard access for affected journeys.
7. Reconcile all 314 IDs to valid evidence and overlapping controls. Preserve historical passes where dependencies have not changed. After implementation and pre-release acceptance, use the authorized Drive source-recovery process per the user's release order. Verify checksum, restore and exact tree. Obtain native DB/Auth/Storage recovery proof before changes that require it. Release compatible slices through authorized workflows and verify actual live behavior.

No branch-protection settings were changed. No new backup, production write or provider activation was performed for this audit.

## 7. Measurement method

The master contains 271 original features, 61 SaaS requirements and QM-01. Excluding AG-01–AG-19 leaves 314. The 82 cross-cutting controls and 38 historical Super Admin journeys overlap primary IDs. Widget supplements also overlap. Calculate accepted applicable IDs divided by applicable IDs only after reconciling exact-release positive, denial, recovery and role/tenant evidence. Document any justified N/A. Track controls and journey gates separately. Current full acceptance is unverified.

The source-reference scan below is reproducible from the listed Main SHA. It examines filenames and text in `src/test` and `supabase/tests` for case-insensitive exact IDs with non-alphanumeric boundaries. It does not execute tests or prove business behavior. The exact-head CI result is reported separately.

### Traceability by group

| Group | IDs with literal source reference | IDs in scope |
|---|---:|---:|
| HM | 8 | 8 |
| MT | 27 | 27 |
| PT | 4 | 19 |
| DC | 16 | 25 |
| QR | 3 | 15 |
| LM | 8 | 27 |
| VT | 3 | 15 |
| DF | 0 | 18 |
| MN | 8 | 16 |
| AR | 10 | 17 |
| RP | 6 | 9 |
| GV | 10 | 15 |
| AC | 3 | 11 |
| AD | 14 | 15 |
| NI | 5 | 15 |
| TEN | 4 | 8 |
| UAM | 4 | 15 |
| RAM | 3 | 10 |
| PAM | 0 | 12 |
| OPS | 0 | 11 |
| COM | 0 | 5 |
| QM | 1 | 1 |

## Appendix — Non-Agenda requirement worksheet

The titles come from the master ledger. A source reference is a search lead only. Full acceptance remains to be reconciled per ID against current role, scope, durable outcome, denial, recovery and release evidence. A dash means the literal scan found no reference. It does not mean the feature is absent.

| ID | Requirement | First matching test source |
|---|---|---|
| HM-01 | Executive overview | `src/test/hm-01-dashboard-task-parity.test.ts` |
| HM-02 | Role-aware workspace | `src/test/hm-02-dashboard-role.test.ts` |
| HM-03 | My Tasks | `src/test/hm-03-my-tasks-ui.test.tsx` |
| HM-04 | My Calendar | `src/test/hm-04-calendar-ui.test.tsx` |
| HM-05 | Upcoming and live meetings | `src/test/hm-05-meeting-schedule-time.test.ts` |
| HM-06 | Lifecycle indicators | `src/test/hm-06-meeting-lifecycle-status.test.ts` |
| HM-07 | Notification access | `src/test/hm-07-notification-supabase.test.ts` |
| HM-08 | Contextual primary actions | `src/test/hm-08-dashboard-context-actions.test.ts` |
| MT-01 | All Meetings register | `src/test/mt-01-meeting-register-source-state.test.ts` |
| MT-02 | Meeting calendar | `src/test/mt-02-governance-meeting-calendar.test.tsx` |
| MT-03 | Create meeting | `src/test/mt-03-creation-modal-recovery.test.tsx` |
| MT-04 | Five-step creation wizard | `src/test/mt-04-optional-agenda.test.tsx` |
| MT-05 | Meeting identity | `src/test/mt-05-meeting-identity.test.ts` |
| MT-06 | Date, time and time zone | `src/test/mt-06-meeting-schedule.test.ts` |
| MT-07 | Meeting leadership | `src/test/mt-07-meeting-leadership.test.ts` |
| MT-08 | Confidentiality and notes | `src/test/mt-08-meeting-context.test.ts` |
| MT-09 | Meeting mode | `src/test/mt-10-meeting-access.test.ts` |
| MT-10 | Venue and access details | `src/test/mt-10-meeting-access.test.ts` |
| MT-11 | Draft meeting | `src/test/mt-11-meeting-draft-target.test.ts` |
| MT-12 | Draft step restoration | `src/test/batch-a-mt01-25.test.tsx` |
| MT-13 | Draft relationship restoration | `src/test/ws1-mt12-draft-resume.test.ts` |
| MT-14 | Single meeting identity | `src/test/mt-11-meeting-draft-target.test.ts` |
| MT-15 | Review before submission | `src/test/ws1-mt15-review-parity.test.tsx` |
| MT-16 | Submit for approval | `src/test/mt-16-submit-meeting-approval.test.ts` |
| MT-17 | Approve meeting | `src/test/mt-17-approve-meeting.test.ts` |
| MT-18 | Request revision | `src/test/mt-18-request-meeting-revision.test.ts` |
| MT-19 | Reject meeting | `src/test/mt-19-reject-meeting.test.ts` |
| MT-20 | Schedule and publish | `src/test/mt-20-schedule-publish.test.ts` |
| MT-21 | Status-based actions | `src/test/mt-21-status-based-meeting-actions.test.ts` |
| MT-22 | Start meeting | `src/test/mt-22-meeting-start-window.test.ts` |
| MT-23 | Join meeting | `src/test/mt-23-join-meeting-eligibility.test.ts` |
| MT-24 | Postpone/reschedule | `src/test/mt-24-postpone-reschedule.test.tsx` |
| MT-25 | Cancel meeting | `src/test/mt-25-cancel-meeting.test.tsx` |
| MT-26 | Create next meeting | `src/test/mt-26-next-meeting.test.ts` |
| MT-27 | Draft deletion | `src/test/mt-27-draft-deletion.test.ts` |
| PT-01 | Participant management | `src/test/ws1-participant-source-selection.test.ts` |
| PT-02 | Multi-source participant selection | — |
| PT-03 | Source relationship tracking | — |
| PT-04 | Governance membership selection | — |
| PT-05 | Participant classification | — |
| PT-06 | Quorum eligibility | — |
| PT-07 | Voting eligibility | `src/test/convay-sql-ballot-authorization.test.ts` |
| PT-08 | Required participant flag | — |
| PT-09 | Leadership protection | `src/test/ws1-leadership-roster.test.ts` |
| PT-10 | Attendance requirement | `src/test/ws1-readiness-attendance.test.ts` |
| PT-11 | Invitation management | — |
| PT-12 | RSVP responses | — |
| PT-13 | RSVP details | — |
| PT-14 | Alternate participant | — |
| PT-15 | External participant registration | — |
| PT-16 | Availability poll | — |
| PT-17 | Conflict declaration | — |
| PT-18 | Conflict review | — |
| PT-19 | Recusal/abstention action | — |
| DC-01 | Central document library | `src/test/dc-01-document-library-page-number.test.ts` |
| DC-02 | Document upload | `src/test/dc-02-blank-template-sql-order.test.ts` |
| DC-03 | Document metadata | — |
| DC-04 | Format-aware metadata | — |
| DC-05 | Document classification | — |
| DC-06 | Search and filtering | `src/test/dc-06-document-workflow-filter.test.ts` |
| DC-07 | Document detail drawer | `src/test/dc-07-document-detail-formatting.test.ts` |
| DC-08 | Meeting-document linking | — |
| DC-09 | Agenda-document linking | — |
| DC-10 | Additional meeting documents | — |
| DC-11 | Document workflow state | — |
| DC-12 | Document versioning | `src/test/dc-12-historical-original-download.test.ts` |
| DC-13 | Version lock support | `src/test/dc-13-document-version-lock.test.ts` |
| DC-14 | Comments and suggestions | `src/test/dc-14-comment-sql-ack.test.ts` |
| DC-15 | Unified document workspace | `src/test/dc-15-format-routing.test.ts` |
| DC-16 | PDF viewing | `src/test/dc-16-pdf-page-request.test.ts` |
| DC-17 | PDF search and annotations | `src/test/dc-17-pdf-text-search.test.ts` |
| DC-18 | Document editor | `src/test/dc-18-document-editor-loading.test.ts` |
| DC-19 | Spreadsheet workspace | `src/test/dc-19-worksheet-tab-keyboard.test.ts` |
| DC-20 | Office document import | `src/test/dc-20-original-document-download.test.ts` |
| DC-21 | Board pack creation | `src/test/dc-21-board-pack-draft-sql-ack.test.ts` |
| DC-22 | Board pack metadata | `src/test/dc-22-board-pack-document-count.test.ts` |
| DC-23 | Board pack publication | — |
| DC-24 | Board pack versioning | — |
| DC-25 | Board pack download | `src/test/dc-25-board-pack-archive.test.ts` |
| QR-01 | Readiness review | — |
| QR-02 | Meeting setup validation | — |
| QR-03 | Participant readiness | `src/test/ws1-readiness-attendance.test.ts` |
| QR-04 | Agenda readiness | — |
| QR-05 | Document readiness | `src/test/ws1-document-readiness.test.ts` |
| QR-06 | Canonical quorum calculation | `src/test/ws1-qr-governed-forecast.test.ts` |
| QR-07 | Fixed-member threshold | — |
| QR-08 | Percentage threshold | — |
| QR-09 | Role-based quorum | — |
| QR-10 | Quorum forecast | — |
| QR-11 | Readiness blockers | — |
| QR-12 | Readiness warnings | — |
| QR-13 | Live attendance quorum | — |
| QR-14 | Lost-quorum action model | — |
| QR-15 | Readiness override | — |
| LM-01 | Dedicated live workspace | `src/test/lm-01-readiness-attendance-ack.test.tsx` |
| LM-02 | Pre-join experience | `src/test/lm-02-prejoin-camera-cleanup.test.tsx` |
| LM-03 | Live session state | `src/test/lm-03-live-session-state.test.ts` |
| LM-04 | Recording state | `src/test/lm-04-real-egress-provider.test.ts` |
| LM-05 | Transcription state | — |
| LM-06 | Minutes capture state | `src/test/lm-06-minutes-capture-server-confirmed.test.ts` |
| LM-07 | Attendance management | `src/test/lm-07-09-10-attendance-ack.test.ts` |
| LM-08 | Temporary away status | — |
| LM-09 | Live quorum monitoring | — |
| LM-10 | Quorum lost/restored events | — |
| LM-11 | Quorum restrictions | — |
| LM-12 | Agenda navigation | — |
| LM-13 | Agenda discussion status | — |
| LM-14 | Discussion notes | — |
| LM-15 | Agenda-specific recusal | — |
| LM-16 | Document presentation | — |
| LM-17 | Document comments | — |
| LM-18 | Meeting chat | — |
| LM-19 | Screen-share state | `src/test/lm-19-provider-screen-share-state.test.ts` |
| LM-20 | Host actions | — |
| LM-21 | Pause meeting | — |
| LM-22 | Meeting break | — |
| LM-23 | Adjourn meeting | — |
| LM-24 | Resume meeting | — |
| LM-25 | Controlled closure | — |
| LM-26 | Participant leave | `src/test/lm-26-online-leave-once.test.ts` |
| LM-27 | Interaction history | — |
| VT-01 | Motion creation | — |
| VT-02 | Agenda-linked motion | — |
| VT-03 | Motion content | — |
| VT-04 | Open vote | — |
| VT-05 | Voting method configuration | — |
| VT-06 | Voting threshold | — |
| VT-07 | Eligible voters | `src/test/convay-sql-ballot-authorization.test.ts` |
| VT-08 | Cast vote | — |
| VT-09 | Live tally | — |
| VT-10 | Individual vote record | — |
| VT-11 | Secret ballot | — |
| VT-12 | Close vote | `src/test/convay-vote-motion-outcome-sql.test.ts` |
| VT-13 | Vote outcome | `src/test/convay-vote-motion-outcome-sql.test.ts` |
| VT-14 | Reopen vote | — |
| VT-15 | Voting history | — |
| DF-01 | Decision register | — |
| DF-02 | Record decision | — |
| DF-03 | Decision fields | — |
| DF-04 | Decision approval | — |
| DF-05 | Resolution register | — |
| DF-06 | Resolution fields | — |
| DF-07 | Create resolution | — |
| DF-08 | Action item register | — |
| DF-09 | Create action | — |
| DF-10 | Action ownership | — |
| DF-11 | Action priority | — |
| DF-12 | Action due date | — |
| DF-13 | Progress tracking | — |
| DF-14 | Progress update | — |
| DF-15 | Extension request | — |
| DF-16 | Completion review | — |
| DF-17 | Close action | — |
| DF-18 | Cross-record traceability | — |
| MN-01 | Draft minutes generation | `src/test/mn-01-server-guard-contract.test.ts` |
| MN-02 | Meeting context carry-over | `supabase/tests/mn01_minutes_source_integrity.sql` |
| MN-03 | Minute taker and co-authors | `supabase/tests/mn01_minutes_source_integrity.sql` |
| MN-04 | Minutes template | — |
| MN-05 | Discussion summary | — |
| MN-06 | Quorum statement | — |
| MN-07 | Next meeting date | — |
| MN-08 | Closing time | — |
| MN-09 | Minutes version | — |
| MN-10 | Minutes editing | `src/test/mn-10-12-13-15-meeting-record-actions.test.ts` |
| MN-11 | Submit minutes | — |
| MN-12 | Approve/sign minutes | `src/test/mn-10-12-13-15-meeting-record-actions.test.ts` |
| MN-13 | Request minutes revision | `src/test/mn-10-12-13-15-meeting-record-actions.test.ts` |
| MN-14 | Minutes amendments | — |
| MN-15 | Archive minutes | `src/test/mn-10-12-13-15-meeting-record-actions.test.ts` |
| MN-16 | Export minutes | `src/test/mn-16-minutes-export.test.ts` |
| AR-01 | Meeting archive | `src/test/ar-01-archive-kpi-sql-truth.test.ts` |
| AR-02 | Complete meeting record | `src/test/ar01-02-archive-routing.test.ts` |
| AR-03 | Overview tab | — |
| AR-04 | Attendance tab | `src/test/ar-04-attendance-history.test.ts` |
| AR-05 | Quorum history | `src/test/ar-05-quorum-history-truthfulness.test.ts` |
| AR-06 | Agenda and documents | — |
| AR-07 | Motion/voting history | `src/test/ar-07-legacy-archive-vote-view.test.ts` |
| AR-08 | Decisions and actions | — |
| AR-09 | Temporary agenda review | — |
| AR-10 | Minutes record | — |
| AR-11 | Audit history | — |
| AR-12 | Resolution register | `src/test/ar-12-resolution-register.test.ts` |
| AR-13 | Decision register | `src/test/ar-13-register.test.ts` |
| AR-14 | Action register | `src/test/ar-14-register.test.ts` |
| AR-15 | Attendance register | `src/test/ar-15-register.test.ts` |
| AR-16 | Conflict register | `src/test/ar-16-register.test.ts` |
| AR-17 | Record export/print | — |
| RP-01 | Meeting performance analytics | `src/test/rp-01-recorded-quorum.test.ts` |
| RP-02 | Participation analytics | `src/test/rp-02-participation-sql-state.test.ts` |
| RP-03 | Governance analytics | `src/test/rp-03-governance-report-sql-truth.test.ts` |
| RP-04 | Decisions and actions analytics | `src/test/rp-04-decision-action-analytics.test.ts` |
| RP-05 | Financial/resource impact analytics | `src/test/rp-05-financial-resource-report-sql-truth.test.ts` |
| RP-06 | Report filters | — |
| RP-07 | Report export | — |
| RP-08 | Report print | — |
| RP-09 | Audit trail view | `supabase/tests/au01_scoped_audit/query_assertions.sql` |
| GV-01 | Organization structure | `src/test/gv-01-org-unit-save-ack.test.ts` |
| GV-02 | Hierarchical units | `src/test/gv-02-hierarchy-cycle-safety.test.ts` |
| GV-03 | Unit status | `src/test/gv-03-deactivation-eligibility.test.ts` |
| GV-04 | Assign user to unit | `src/test/gv-04-user-assignment-ack.test.tsx` |
| GV-05 | Transfer user | `src/test/gv-05-user-transfer-ack.test.tsx` |
| GV-06 | Move organizational unit | `src/test/gv-06-atomic-move.test.ts` |
| GV-07 | Hierarchy validation | — |
| GV-08 | Manage unit head | `src/test/gv-08-unit-head-transaction.test.ts` |
| GV-09 | Deactivate unit | — |
| GV-10 | Governance bodies | `src/test/gv-10-governance-body-persistence.test.ts` |
| GV-11 | Governance body metadata | — |
| GV-12 | Governance membership | — |
| GV-13 | Participant groups | `src/test/gv-13-participant-group-persistence.test.ts` |
| GV-14 | Designations and positions | `src/test/gv-14-designation-persistence.test.ts` |
| GV-15 | User management | — |
| AC-01 | Role management | `src/test/ac01-role-draft-hydration.test.ts` |
| AC-02 | Role scope | — |
| AC-03 | Role status | — |
| AC-04 | Sensitive/system role flags | — |
| AC-05 | Permission catalogue | `src/test/ac05-permission-method-filter.test.ts` |
| AC-06 | Role-permission assignment | — |
| AC-07 | Action-level authorization model | `src/test/uam-user-register-scope.test.tsx` |
| AC-08 | Role-aware navigation | — |
| AC-09 | Meeting-specific role behaviour | — |
| AC-10 | Disabled-action explanation | — |
| AC-11 | Controlled destructive actions | — |
| AD-01 | Workflow definitions | `src/test/ad-01-workflow-definitions-evidence.test.ts` |
| AD-02 | Approval rules | `src/test/ad-02-approval-rules-evidence.test.ts` |
| AD-03 | Review and revision rules | `src/test/ad-03-revision-rules-evidence.test.ts` |
| AD-04 | Workflow history | `src/test/ad-04-workflow-history-page.test.tsx` |
| AD-05 | Meeting type configuration | `src/test/ad-05-meeting-types-evidence.test.ts` |
| AD-06 | Quorum rule administration | `src/test/ad-06-quorum-rules-evidence.test.ts` |
| AD-07 | Voting method administration | `src/test/ad-07-voting-methods-evidence.test.ts` |
| AD-08 | Status configuration | `src/test/ad-08-status-configuration-evidence.test.ts` |
| AD-09 | Numbering configuration | `src/test/ad-09-numbering-configuration-evidence.test.ts` |
| AD-10 | Meeting/agenda templates | `src/test/ad-10-meeting-agenda-templates-evidence.test.ts` |
| AD-11 | Minutes/resolution templates | `src/test/ad-11-minutes-resolution-templates-evidence.test.ts` |
| AD-12 | Document templates | `src/test/ad-12-document-templates-evidence.test.ts` |
| AD-13 | Communication templates | — |
| AD-14 | Security policies | `src/test/ad-14-security-policies-evidence.test.ts` |
| AD-15 | Retention/legal holds | `src/test/ad-15-retention-legal-holds-evidence.test.ts` |
| NI-01 | Notification rules | `src/test/ni-01-notification-rules.test.ts` |
| NI-02 | Message templates | `src/test/ni-02-message-template-evidence.test.tsx` |
| NI-03 | Delivery logs | `src/test/ni-03-notification-delivery.test.ts` |
| NI-04 | SMTP integration catalogue | — |
| NI-05 | Microsoft Teams catalogue | — |
| NI-06 | Outlook Calendar catalogue | — |
| NI-07 | Google Workspace catalogue | — |
| NI-08 | Zoom catalogue | — |
| NI-09 | Directory integration catalogue | — |
| NI-10 | Document storage catalogue | — |
| NI-11 | SMS gateway catalogue | — |
| NI-12 | SIEM/audit export catalogue | — |
| NI-13 | ERP/core banking catalogue | — |
| NI-14 | Integration search/filter | `src/test/ni-14-15-actions.test.tsx` |
| NI-15 | Integration KPI overview | `src/test/ni-15-integration-kpi-view.test.tsx` |
| TEN-01 | Organization creation | `src/test/ten-01-02-06-07-08-control-plane-contract.test.ts` |
| TEN-02 | Tenant membership | `src/test/convay-company-onboarding-scope.test.tsx` |
| TEN-03 | Tenant SQL isolation | `src/test/ten-03-tenant-scope-contract.test.ts` |
| TEN-04 | Tenant Storage isolation | `supabase/tests/wsf_ten_storage/storage_fixture.sql` |
| TEN-05 | Tenant media isolation | — |
| TEN-06 | Tenant lifecycle | — |
| TEN-07 | Tenant-scoped export/audit | — |
| TEN-08 | Tenant offboarding | — |
| UAM-01 | User register | `src/test/uam-01-user-directory-recovery.test.ts` |
| UAM-02 | Single-owner account invitation | — |
| UAM-03 | Create with initial roles and scope | — |
| UAM-04 | Editable user details | `src/test/convay-wsd-admin-form-fields.test.ts` |
| UAM-05 | Verified email change | — |
| UAM-06 | Status transitions | — |
| UAM-07 | Invitation management | — |
| UAM-08 | Credential recovery | — |
| UAM-09 | User role edit | — |
| UAM-10 | User scope edit | — |
| UAM-11 | Session revocation | — |
| UAM-12 | Self profile limits | — |
| UAM-13 | Administrative audit | — |
| UAM-14 | Conflict and retry recovery | `src/test/uam-14-user-mutation-ack.test.ts` |
| UAM-15 | User form parity | `src/test/convay-wsd-admin-form-fields.test.ts` |
| RAM-01 | Create configurable role | `src/test/convay-wsd-admin-form-fields.test.ts` |
| RAM-02 | Edit configurable role | `src/test/convay-wsd-admin-form-fields.test.ts` |
| RAM-03 | Duplicate role safely | — |
| RAM-04 | Activate/inactivate role | — |
| RAM-05 | Retire/delete role | `src/test/wsf-ram-role-deletion-impact.test.ts` |
| RAM-06 | Role scope | — |
| RAM-07 | Role permission matrix | — |
| RAM-08 | Role-user impact preview | — |
| RAM-09 | Root account/role safeguard | — |
| RAM-10 | Role audit/revision | — |
| PAM-01 | Permission register | — |
| PAM-02 | Create custom permission | — |
| PAM-03 | Edit business metadata | — |
| PAM-04 | Controlled endpoint mapping | — |
| PAM-05 | Permission lifecycle | — |
| PAM-06 | Role grant assignment | — |
| PAM-07 | Base permission control | — |
| PAM-08 | Per-user permission exceptions | — |
| PAM-09 | Permission propagation | — |
| PAM-10 | Action coverage | — |
| PAM-11 | Permission audit | — |
| PAM-12 | Permission conflict validation | — |
| OPS-01 | Independent source backup | — |
| OPS-02 | Database backup and restore | — |
| OPS-03 | Production version check | — |
| OPS-04 | Security checks | — |
| OPS-05 | Observability | — |
| OPS-06 | Performance/load | — |
| OPS-07 | Disaster recovery | — |
| OPS-08 | Data privacy/retention | — |
| OPS-09 | Accessibility/localization | — |
| OPS-10 | End-to-end certification | — |
| OPS-11 | Operational support and change control | — |
| COM-01 | Seat or license plan | — |
| COM-02 | Billing/invoicing integration | — |
| COM-03 | Trial and renewal policy | — |
| COM-04 | Domain/SSO choices | — |
| COM-05 | Support/SLA contract | — |
| QM-01 | Quick Meeting | `src/test/qm01-guest-link-navigation.test.ts` |
