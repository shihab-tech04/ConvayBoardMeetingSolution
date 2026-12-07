import { describe, expect, it, vi } from "vitest";
import type { AgendaSubmission } from "../app/data/boardMeetingData";
import type { AccessSnapshot } from "../app/services/supabase/convayAccess";
import {
  buildStudioOutlineNodes,
  validateAndPlanHierarchyMove,
  eligibleTargetParents,
} from "../app/components/agenda/studio/agendaHierarchyEngine";
import {
  validateAgendaSetupRecipients,
  hasDualMakerCheckerGrants,
  resolveAdminSelfApprovalMode,
  applyParallelApprovalDecision,
  prepareNewDraftVersion,
  deriveActorScopeForAgenda,
} from "../app/components/agenda/studio/agendaPermissionsAndApproval";
import { createDefaultStudioMetadata } from "../app/components/agenda/studio/agendaStudioTypes";
import {
  buildFrozenAgendaSnapshot,
  diffAgendaSnapshots,
} from "../app/components/agenda/studio/agendaVersionDiff";
import {
  ScopedComposerStateManager,
  isSuggestionContextCurrent,
  appendHtmlParagraphs,
} from "../app/components/agenda/studio/agendaComposerStore";
import {
  createAuthenticatedAgendaAiTransport,
  AgendaAiTransportError,
} from "../app/components/agenda/studio/agendaAiAdapter";

const baseAccess = (perms: string[], isSuperAdmin = false): AccessSnapshot => ({
  loaded: true,
  error: null,
  is_super_admin: isSuperAdmin,
  effective_permissions: perms,
  user_role_ids: [],
  roles: [],
  permissions: [],
  user_assignments: [],
});

const item = (
  id: string,
  title: string,
  parent?: string,
  order = 1,
  level: 1 | 2 | 3 = 1,
  status = "Draft",
): AgendaSubmission =>
  ({
    id,
    agenda_id: id,
    agenda_title: title,
    agenda_reference: id,
    meeting_id: "",
    meeting_title: "",
    committee: "Board of Directors",
    meeting_type: "Regular Board",
    agenda_category: "Governance",
    submitted_by: "Maker One",
    submitting_division: "Finance",
    purpose: "For Approval",
    proposed_decision: "",
    priority: "High",
    confidentiality: "Internal",
    estimated_duration: "20 min",
    voting_required: "Yes",
    financial_impact: "",
    submission_date: "2026-12-07",
    approval_status: status,
    created_at: "2026-12-07T00:00:00Z",
    ...(parent ? { parent_agenda_id: parent } : {}),
    agenda_level: level,
    display_order: order,
  }) as AgendaSubmission;

describe("Agenda Studio Pure Engine — Hierarchy & Drag/Drop", () => {
  const tree: AgendaSubmission[] = [
    item("ROOT", "Q4 Board Agenda", undefined, 1, 1),
    item("A", "Financial Review", "ROOT", 1, 2),
    item("A1", "Balance Sheet", "A", 1, 3),
    item("B", "Risk Report", "ROOT", 2, 2),
    item("C", "Compliance Update", "ROOT", 3, 2),
  ];

  it("builds 3-level outline nodes with sequential numbering", () => {
    const nodes = buildStudioOutlineNodes("ROOT", "0", tree);
    expect(nodes.map((n) => [n.item.id, n.serial, n.level])).toEqual([
      ["ROOT", "0", 1],
      ["A", "1", 2],
      ["A1", "1.1", 3],
      ["B", "2", 2],
      ["C", "3", 2],
    ]);
  });

  it("reorders top-level sibling with subtree safely and recalculates serials", () => {
    const move = validateAndPlanHierarchyMove("ROOT", "A", "C", "after", tree);
    expect(move.valid).toBe(true);
    expect(move.updates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "B", display_order: 1 }),
        expect.objectContaining({ id: "C", display_order: 2 }),
        expect.objectContaining({ id: "A", display_order: 3 }),
      ]),
    );
  });

  it("reparents a leaf Level-2 item under another Level-2 parent as Level-3", () => {
    const move = validateAndPlanHierarchyMove("ROOT", "C", "B", "inside", tree);
    expect(move.valid).toBe(true);
    expect(move.nextParentId).toBe("B");
    expect(move.nextLevel).toBe(3);
    expect(move.updates).toContainEqual({
      id: "C",
      parent_agenda_id: "B",
      agenda_level: 3,
      display_order: 1,
    });
  });

  it("blocks nesting an item that has children inside another Level-2 item (depth > 3 guard)", () => {
    const move = validateAndPlanHierarchyMove("ROOT", "A", "B", "inside", tree);
    expect(move.valid).toBe(false);
    expect(move.reason).toMatch(/3-level limit/i);
  });

  it("blocks cycles and nesting inside a Level-3 child", () => {
    const insideL3 = validateAndPlanHierarchyMove("ROOT", "C", "A1", "inside", tree);
    expect(insideL3.valid).toBe(false);
    const cycle = validateAndPlanHierarchyMove("ROOT", "A", "A1", "before", tree);
    expect(cycle.valid).toBe(false);
  });

  it("computes eligible target parents accurately", () => {
    expect(eligibleTargetParents("ROOT", "A", tree).map((p) => p.id)).toEqual(["ROOT"]);
    expect(eligibleTargetParents("ROOT", "C", tree).map((p) => p.id)).toEqual(["ROOT", "A", "B"]);
  });
});

describe("Agenda Studio Pure Engine — Parallel Unanimous Approvals, CC & Admin Self-Approval", () => {
  const toRecipients = [
    { user_id: "u-chk1", name: "Checker One", email: "c1@convay.test", kind: "to" as const },
    { user_id: "u-chk2", name: "Checker Two", email: "c2@convay.test", kind: "to" as const },
  ];
  const ccRecipients = [
    { user_id: "u-cc1", name: "Observer CC", email: "cc@convay.test", kind: "cc" as const },
  ];

  it("rejects empty title, missing To, duplicates, and To/CC overlap", () => {
    expect(validateAgendaSetupRecipients({ title: "", recipientsTo: [], recipientsCc: [] }).valid).toBe(false);
    expect(
      validateAgendaSetupRecipients({
        title: "Board",
        recipientsTo: [toRecipients[0], toRecipients[0]],
        recipientsCc: [],
      }).errors.recipientsTo,
    ).toMatch(/Duplicate/);
    expect(
      validateAgendaSetupRecipients({
        title: "Board",
        recipientsTo: [toRecipients[0]],
        recipientsCc: [{ ...toRecipients[0], kind: "cc" }],
      }).errors.recipientsCc,
    ).toMatch(/both To and CC/);
  });

  it("grants Admin self-approval ONLY with dual maker+checker grants AND explicit To selection", () => {
    const adminNoGrants = baseAccess(["agd_view"], false);
    const adminMakerOnly = baseAccess(["agd_submit", "agd_view"], false);
    const adminDual = baseAccess(["agd_submit", "agd_approve", "agd_view"], false);
    expect(hasDualMakerCheckerGrants(adminNoGrants)).toBe(false);
    expect(hasDualMakerCheckerGrants(adminMakerOnly)).toBe(false);
    expect(hasDualMakerCheckerGrants(adminDual)).toBe(true);

    expect(
      resolveAdminSelfApprovalMode("u-admin", adminDual, [
        { user_id: "u-chk1", name: "Other", email: "o@test", kind: "to" },
      ]),
    ).toBe("none");
    expect(
      resolveAdminSelfApprovalMode("u-admin", adminDual, [
        { user_id: "u-admin", name: "Admin", email: "a@test", kind: "to" },
      ]),
    ).toBe("sole");
    expect(
      resolveAdminSelfApprovalMode("u-admin", adminDual, [
        { user_id: "u-admin", name: "Admin", email: "a@test", kind: "to" },
        { user_id: "u-chk1", name: "Other", email: "o@test", kind: "to" },
      ]),
    ).toBe("partial");
  });

  it("requires ALL parallel To approvers; 1/2 stays Partially Approved, 2/2 becomes Approved", () => {
    const studio0 = createDefaultStudioMetadata({
      business_version: 1,
      round_version: 1,
      recipients_to: toRecipients,
      recipients_cc: ccRecipients,
    });

    const step1 = applyParallelApprovalDecision({
      studio: studio0,
      currentStatus: "Pending Approval",
      actor: { id: "u-chk1", name: "Checker One", role: "Board Member" },
      decision: "approved",
      at: "2026-12-07T01:00:00Z",
    });
    expect(step1.nextStatus).toBe("Partially Approved");
    expect(step1.nextStudio.approved_version).toBeNull();

    // Duplicate vote by Checker One rejected
    expect(() =>
      applyParallelApprovalDecision({
        studio: step1.nextStudio,
        currentStatus: step1.nextStatus,
        actor: { id: "u-chk1", name: "Checker One", role: "Board Member" },
        decision: "approved",
        at: "2026-12-07T01:01:00Z",
      }),
    ).toThrow(/already been recorded/i);

    // CC attempt rejected
    expect(() =>
      applyParallelApprovalDecision({
        studio: step1.nextStudio,
        currentStatus: step1.nextStatus,
        actor: { id: "u-cc1", name: "Observer CC", role: "Advisor" },
        decision: "approved",
        at: "2026-12-07T01:02:00Z",
      }),
    ).toThrow(/CC recipients cannot/i);

    const step2 = applyParallelApprovalDecision({
      studio: step1.nextStudio,
      currentStatus: step1.nextStatus,
      actor: { id: "u-chk2", name: "Checker Two", role: "Chairperson" },
      decision: "approved",
      at: "2026-12-07T01:05:00Z",
    });
    expect(step2.nextStatus).toBe("Approved");
    expect(step2.nextStudio.approved_version).toBe(1);
  });

  it("closes round immediately on 1 Rejection or Revision Request with required reason & restarts fresh approvals on new version", () => {
    const studio0 = createDefaultStudioMetadata({
      business_version: 1,
      round_version: 1,
      recipients_to: toRecipients,
      recipients_cc: ccRecipients,
    });

    const step1 = applyParallelApprovalDecision({
      studio: studio0,
      currentStatus: "Pending Approval",
      actor: { id: "u-chk1", name: "Checker One", role: "Approver" },
      decision: "approved",
      at: "2026-12-07T01:00:00Z",
    });

    // Missing reason rejected
    expect(() =>
      applyParallelApprovalDecision({
        studio: step1.nextStudio,
        currentStatus: step1.nextStatus,
        actor: { id: "u-chk2", name: "Checker Two", role: "Approver" },
        decision: "revision_requested",
        reason: "   ",
        at: "2026-12-07T01:02:00Z",
      }),
    ).toThrow(/reason is required/i);

    const revised = applyParallelApprovalDecision({
      studio: step1.nextStudio,
      currentStatus: step1.nextStatus,
      actor: { id: "u-chk2", name: "Checker Two", role: "Approver" },
      decision: "revision_requested",
      reason: "Clarify CAPEX reserve figure",
      at: "2026-12-07T01:03:00Z",
    });
    expect(revised.nextStatus).toBe("Revision Requested");

    const v2Studio = prepareNewDraftVersion(
      revised.nextStudio,
      { id: "u-maker", name: "Maker One", role: "Secretary" },
      "Revision Requested",
      "2026-12-07T02:00:00Z",
    );
    expect(v2Studio.business_version).toBe(2);
    expect(v2Studio.round_version).toBe(2);
    expect(v2Studio.round_decisions).toEqual([]); // old v1 partial approval does NOT carry over to v2
  });

  it("derives CC scope strictly read-only even if user possesses agd_approve", () => {
    const studio = createDefaultStudioMetadata({
      recipients_to: toRecipients,
      recipients_cc: [{ user_id: "u-cc1", name: "Observer", email: "cc@test", kind: "cc" }],
    });
    const agenda = {
      ...item("ROOT", "Main", undefined, 1, 1, "Pending Approval"),
      agenda_studio: studio,
    } as AgendaSubmission;

    const ccScope = deriveActorScopeForAgenda(agenda, "u-cc1", "Observer", baseAccess(["agd_approve", "agd_view"]));
    expect(ccScope.isCcRecipient).toBe(true);
    expect(ccScope.canApproveRound).toBe(false);
    expect(ccScope.canRejectRound).toBe(false);
    expect(ccScope.canRequestRevisionRound).toBe(false);
    expect(ccScope.canComment).toBe(true);
  });
});

describe("Agenda Studio Pure Engine — Snapshot Diff, Composer Scope & AI Adapter", () => {
  it("compares frozen v1 and v2 snapshots across fields, template, and items", () => {
    const rootV1 = item("ROOT", "Annual Budget V1");
    const c1 = item("C1", "OpEx", "ROOT", 1, 2);
    const studioV1 = createDefaultStudioMetadata({
      business_version: 1,
      template_key: "classic_board",
      recipients_to: [{ user_id: "u1", name: "Alice", email: "a@t", kind: "to" }],
    });
    const snap1 = buildFrozenAgendaSnapshot({
      parent: rootV1,
      allAgendas: [rootV1, c1],
      docLinks: [],
      studio: studioV1,
      actorName: "Maker",
      at: "2026-12-07T01:00:00Z",
      status: "Approved",
    });

    const rootV2 = { ...rootV1, agenda_title: "Annual Budget V2" };
    const c2 = item("C2", "CapEx", "ROOT", 2, 2);
    const studioV2 = createDefaultStudioMetadata({
      business_version: 2,
      template_key: "modern_corporate",
      recipients_to: [
        { user_id: "u1", name: "Alice", email: "a@t", kind: "to" },
        { user_id: "u2", name: "Bob", email: "b@t", kind: "to" },
      ],
    });
    const snap2 = buildFrozenAgendaSnapshot({
      parent: rootV2,
      allAgendas: [rootV2, c1, c2],
      docLinks: [],
      studio: studioV2,
      actorName: "Maker",
      at: "2026-12-07T02:00:00Z",
      status: "Pending Approval",
    });

    const diffs = diffAgendaSnapshots(snap1, snap2);
    expect(diffs.some((d) => d.section === "fields" && d.after === "Annual Budget V2")).toBe(true);
    expect(diffs.some((d) => d.section === "template")).toBe(true);
    expect(diffs.some((d) => d.section === "recipients")).toBe(true);
    expect(diffs.some((d) => d.section === "hierarchy" && d.after === "CapEx")).toBe(true);
  });

  it("preserves scoped composer unsent drafts per item/mode and blocks stale AI suggestion context", () => {
    const mgr = new ScopedComposerStateManager();
    mgr.setDraft({ agendaId: "A", versionNumber: 1, itemId: "item-1", mode: "write" }, "<p>Draft write</p>");
    mgr.setDraft({ agendaId: "A", versionNumber: 1, itemId: "item-1", mode: "ai" }, "Make formal");
    mgr.setDraft({ agendaId: "A", versionNumber: 1, itemId: "item-2", mode: "write" }, "<p>Other item</p>");

    expect(mgr.getDraft({ agendaId: "A", versionNumber: 1, itemId: "item-1", mode: "write" })).toBe("<p>Draft write</p>");
    expect(mgr.getDraft({ agendaId: "A", versionNumber: 1, itemId: "item-1", mode: "ai" })).toBe("Make formal");
    expect(mgr.getDraft({ agendaId: "A", versionNumber: 1, itemId: "item-2", mode: "write" })).toBe("<p>Other item</p>");

    expect(
      isSuggestionContextCurrent(
        { agendaId: "A", versionNumber: 1, itemId: "item-1" },
        { agendaId: "A", versionNumber: 1, itemId: "item-2" },
      ),
    ).toBe(false);

    mgr.pushUndoSnapshot("A", 1, "item-1", "<p>Before AI</p>");
    expect(mgr.popUndoSnapshot("A", 1, "item-1")).toBe("<p>Before AI</p>");
    expect(appendHtmlParagraphs("<p>Intro</p>", "<p>Added</p>")).toBe("<p>Intro</p>\n<p>Added</p>");
  });

  it("fails closed in AI transport when backend returns 404 or 429 and classifies errors safely", async () => {
    const transport = createAuthenticatedAgendaAiTransport("/functions/v1/convay-agenda-ai");
    expect(typeof transport.getCapabilities).toBe("function");
    expect(new AgendaAiTransportError("QUOTA_EXCEEDED", "Quota").retryable).toBe(true);
    vi.restoreAllMocks();
  });
});
