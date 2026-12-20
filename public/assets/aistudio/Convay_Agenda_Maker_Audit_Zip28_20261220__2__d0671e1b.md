# Convay Agenda Maker audit

## Result

The uploaded ZIP contains no new Agenda Maker frontend code compared with the audited GitHub Main. The production Pages manifest reports the same commit as Main. The requested governance-stage and AI conversation improvements remain to be implemented. The backend is substantially enabled, but a complete live multi-role acceptance run has not been established. A 100% functional claim would be premature.

## Versions and evidence

| Source | Result |
| --- | --- |
| [GitHub Main](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/commit/3f11fd74d09ef30cd5c3224bdaea8d5ce7601532) | `3f11fd74d09ef30cd5c3224bdaea8d5ce7601532` |
| [Production application](https://shihab-tech04.github.io/ConvayBoardMeetingSolution/) and [release manifest](https://shihab-tech04.github.io/ConvayBoardMeetingSolution/release.json) | Same SHA, regular meeting enabled, Quick Meeting disabled |
| [Pages run](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/actions/runs/50656106067) | Build/test, trusted renderer and deployment passed |
| [Scoped runtime run](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/actions/runs/50656106091) | Runtime and disposable database jobs passed |
| [Renderer container run](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/actions/runs/50656106039) | Container job passed |
| Uploaded `convayboardmeetingsolution (28).zip` | SHA-256 `32187c725560f5b4134e65784c5c1770fdbb88e366edd15a521bb9664cf9b623` |

Main was reconstructed from a verified earlier Git bundle and the single subsequent GitHub commit change, with the changed Git blob verified. The ZIP was compared against the resulting tracked tree by file content. Main has 1,295 tracked files. The ZIP has 1,379 files. Of the tracked files, 1,290 match, two differ and three are missing. The ZIP has 87 additional local files. All 938 shared source files and six December 20 migrations match.

## GitHub reconciliation

| Difference | Action |
| --- | --- |
| Missing `pnpm-lock.yaml` | Keep Main's file. A frozen install of the ZIP failed with `ERR_PNPM_NO_LOCKFILE`. |
| Missing `services/agenda-renderer/Dockerfile` | Keep Main's file. The renderer container workflow uses it. |
| Missing `supabase/tests/agenda_studio_phase1/office-deno.lock` | Keep Main's file. The Office verification workflow uses it. |
| Changed closure document | The ZIP uses older migration timestamps in its narrative. Keep the current authoritative filenames. |
| Changed Phase 1 replay script | The ZIP removes a stray tuple from a set of filename strings. The tuple uses the old `20261220170000` name and does not itself verify a hash. The actual `20261220170011` migration is included by the script's glob. Consider an explicit checksum assertion without changing replay order. |
| 86 `.aistudio` files and `.env.example` | Review individually. Do not import internal prompts, credentials or tool exports wholesale. |

[PR #399](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/pull/399), [#380](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/pull/380) and [#383](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/pull/383) remain open. Main already includes corresponding migration, hierarchy and Add-feedback work. Compare their current diffs before reusing anything. [PR #373](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/pull/373) is a separate legacy-adoption candidate with unresolved authority mapping. Preserve records until ownership is established.

## Functional assessment

| Area | Evidence and remaining work |
| --- | --- |
| Register and create | Existing scoped table and standard creation modal are present. Live UI opened a draft. Full actor-scope acceptance remains unverified in this audit. |
| Preparation and governance | Full governance fields still expand inside the builder. `goToTemplates` calls `validateBuilderStage` before template selection. A separate governance stage after preparation is missing. |
| Outline | Hierarchy and verified Add logic are present in Main. The focused tests passed. Test add, move, reparent, duplicate, remove and reopen with real authorized data before release. |
| AI | The deployed Edge source matches Main. Tenant policy enables Gemini 3.8 Flash and Gemini 3.5 Flash Lite. Earlier live QA generated a custom answer and saved/reopened it. A new paid generation was not run in this audit. The current UI displays plain response text, so list markers can remain literal. Earlier QA also observed stale warnings after Apply. Attachment analysis is disabled by policy and the endpoint has no live web search. |
| Upload and Library | Private staging, linking and publication contracts are enabled. The matching Edge source and CI coverage are present. A complete live upload-to-approval-to-Library journey was not established here. |
| Four templates | Trusted Chromium CI produced all four templates in both EN and BN. Hosted certification rows are enabled for both locales. This does not verify all four production artifacts from the deployed renderer. |
| Submit and Checker review | Submission and workflow flags are enabled. A complete live run with separate Maker, assigned To and CC actors remains unverified. |
| Approval, revision and publication | Hosted workflow and publication flags are enabled. Verify unanimous approval, rejection/revision, immutable history and real Library registration with synthetic records. |
| Notifications | Delivery flag is enabled. Verify actual recipient inbox delivery, exact-version routing and deduplication. |
| Meeting integration | Binding, scheduling and temporary-promotion flags are enabled. Verify exact approved-version binding and that later drafts leave existing meetings unchanged. |
| Legacy recovery | Open adoption work requires verified authority mapping. Do not reassign or delete old records to force completion. |

## Backend verification

The hosted migration inventory includes the six December 20 Agenda Maker migrations present on Main. Read-only comparison of selected hosted function bodies matched the corresponding latest migration definitions for `studio_ai_context`, `studio_apply_hierarchy`, `studio_save_batch`, `studio_schedule_delivery_tick`, `studio_setup_details`, `studio_validate_progression` and `public.convay_agenda_studio`. This is a comparison of selected bodies, not a complete ACL or schema audit.

Deployed source matched Main for `convay-agenda-ai` v7, `convay-agenda-submit` v6, `convay-agenda-verify` v5, `convay-agenda-transfer` v5 and `convay-agenda-publication` v6. Runtime flags for Phase 1, private transfer, submission, workflow, publication, notification delivery, meeting binding, scheduling and temporary promotion are enabled. Enabled flags do not prove end-to-end delivery.

## Test results

| Check | Result |
| --- | --- |
| Local TypeScript release check | Passed |
| Local focused Agenda tests | 7 files, 26 tests passed |
| Local full Vitest suite | 397 files, 3,496 tests passed |
| Local production Vite build | Passed, with a large-chunk warning |
| GitHub Pages CI at audited SHA | 397 files, 3,496 tests passed, Pages basename test passed, build and deploy passed |
| Trusted renderer CI | Eight real Chromium PDF cases passed across four templates and two locales |
| ZIP frozen install | Failed because the lockfile is absent |

Local tests used the existing workspace dependency installation. The GitHub workflow separately passed a frozen install. Live browser inspection covered the existing workspace and governance placement. It did not execute a complete multi-role approval, publication or meeting journey.

## Next work

Use the accompanying Gemini Rev03 prompt for the frontend implementation and a clean pull request. Preserve Main's tracked release files and the existing SQL and Edge contracts. Move governance after preparation, simplify the single composer, fix safe list rendering and applied-card state, and verify the complete lifecycle against exact saved versions.

Before declaring completion, run the protected release gates, back up and restore source independently, deploy through the authorized workflow, verify the deployed SHA, and test real authorized synthetic accounts through AI generation, attachment handling, approval, publication, notification and meeting binding. Record any blocked check explicitly.

An earlier conversation contained a provider credential. If that credential remains valid, rotate it through the authorized provider and Supabase secret controls. No credential is included here.
