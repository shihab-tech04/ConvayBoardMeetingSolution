# Convay Meeting Template closure guide

23 December 2026

## Scope

This guide supports the non-Agenda execution master prompt. Agenda Maker AG-01–AG-19 and its C/J acceptance stream remain with their existing owner. Preserve approved references used by other modules. The template administration requirements below are in scope. Coordinate any shared dependency with its owner before changing it.

## Current evidence

At Main and public release `af8c8355c07d5c98003574971fc8f551afd237ab`, the signed-in Super Admin opened [Meetings → Meeting Template](https://shihab-tech04.github.io/ConvayBoardMeetingSolution/meetings/meeting-templates). Global Starter Templates showed two drafts, Board Meeting with five steps and test 2 with four steps. The selected global workspace showed zero published templates. Create Meeting Template opened a blank builder. Save Draft was visible and Publish Template was initially disabled. This observation covers that workspace and session only. No production record was created or published for the audit.

The [Meeting Template source](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/blob/main/src/app/pages/meetings/MeetingTemplatePage.tsx) uses the scoped template directory. The [client contract](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/blob/main/src/app/services/saas/meetingTemplateControl.ts) calls `convay_meeting_template_manage`, validates definitions and checks mutation receipts through SQL readback. It keeps meeting activation disabled in the receipt. Verify the deployed SQL and actual downstream behavior before claiming a published template can launch or configure a meeting.

The separate [Administration → Meeting & Agenda Templates](https://shihab-tech04.github.io/ConvayBoardMeetingSolution/administration/templates/meeting-agenda-templates) showed an unavailable warning and a disabled Create Agenda Template button. The [admin page source](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/blob/main/src/app/pages/administration/TemplatePages.tsx) also disables unsupported minutes/resolution and document template work. Communication templates use a separate versioned registry.

## Meeting Template Builder

Inspect the current implementation, hosted RPC, permissions, revision history and consuming meeting wizard. Preserve the approved interface and the existing starter data. Verify the following with authorized isolated actors and records.

- Select a permitted workspace and list its real templates. Check search, empty/error/loading, pagination or directory caps and the warning when the cap is reached. Prevent stale data after a workspace or access change.
- Create a blank template and load or copy an allowed starter. Edit names, supported steps, field types, options, required fields, ordering and conditional visibility. Validate duplicate identifiers, missing required information and invalid dependencies. Preserve the 41-option catalog and 30 contextual modal contracts where applicable.
- Save a draft, read the server-assigned ID and revision, reopen it after refresh, and make a new revision with an expected revision. Verify interrupted save, repeated request and stale revision recovery. Show success only after authoritative readback. A copy receives its own identity and does not alter its source.
- Preview and publish only a valid saved revision with the authorized confirmation. Verify the published revision and history. Creating a newer draft must preserve the previous published version. Check denied writes from unauthorized or wrong-workspace actors.
- Trace selection and instantiation in the meeting creation flow. Confirm the selected approved version is pinned or copied according to the approved contract. Editing a template must leave existing meetings and approved agendas unchanged. Verify missing or unavailable published versions are handled safely. Template publication does not itself grant authority to approve, schedule or start a meeting.

## Administration templates

Use the canonical AD-10, AD-11 and AD-12 contracts and inspect whether existing services can safely satisfy them. Decide from the source whether a shared registry or an explicit mapping is appropriate. Preserve the two entry points and their authorized behaviors.

| Requirement | Positive result | Denial and recovery |
|---|---|---|
| AD-10 Meeting/agenda templates | Authorized configuration creates a versioned template. A new draft receives the approved values and version reference without shared mutable linkage. | Edits cannot rewrite existing approved agendas. Wrong-tenant and unprivileged requests fail. Retry or reopen an interrupted save by stable ID and verify audit. |
| AD-11 Minutes/resolution templates | An authorized user creates a reusable template and generates a document from its approved version. The new draft can be edited independently. | Signed snapshots remain immutable. Deny wrong-tenant and unprivileged actions. Verify retry, readback and audit. |
| AD-12 Document templates | Authorized configuration creates metadata and content revisions. Only eligible users can instantiate the approved version. | Restricted content cannot be emitted unrestricted. Check wrong-tenant and unprivileged denial, stable-ID retry and audit readback. |
| AD-13 Communication templates | Preserve the deployed versioned registry. Verify approved variable substitution for invitations and scoped message use. | Reject missing required variables and unintended confidential data. Exercise scoped preview and authorized test delivery in the approved test environment. |

Keep approved template version references, content visibility and audit history consistent across UI, API/RPC, SQL/RLS and any relevant storage. Preserve existing approved documents and signed records. Follow existing authorization and policy decisions. A configurable role cannot grant itself platform-root powers.

## Acceptance evidence

Record the exact release SHA, actor, tenant, template ID and revision, consuming record ID, request and readback evidence, denial and recovery results, and links to tests. Use synthetic or explicitly authorized test data. Check EN/BN, responsive layouts, light/dark themes and keyboard behavior where applicable. Record hosted and live evidence separately from mocked component tests.

The Widget V3 [frontend acceptance report](https://github.com/shihab-tech04/ConvayBoardMeetingSolution/blob/main/docs/meeting-widget-v3-closure/frontend-acceptance.md) records historical local and Chromium results. Reconcile the current source and actual hosted integration. Its 41 catalog options and 30 modals are separate from the original RFP meeting requirement numbering. Keep the separate Quick Meeting gate off until its acceptance passes.

## Completion

Update the requirement register with actual evidence and remaining actions. Do not mark the template batch complete solely because a page opens, a test source mentions an ID or a draft exists. Verify the approved version through the consumer and confirm the applicable denial and recovery paths. Keep working through the other non-Agenda batches under the master prompt.
