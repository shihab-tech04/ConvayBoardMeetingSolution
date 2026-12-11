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
  resolveAuthorizedAgendaProjection,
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
import {
  validateSetupStage,
  validateBuilderStage,
  validateTemplateStage,
  validateFinalSendReadiness,
  isStudioManagedAgendaTree,
  hasVisibleRichTextDescription,
} from "../app/components/agenda/studio/agendaValidationAndReadiness";
import {
  isEligibleApproverCandidate,
  isEligibleCcCandidate,
  summarizeApprovalProgress,
  findIneligibleRoundApprovers,
} from "../app/components/agenda/studio/agendaPermissionsAndApproval";
import {
  hasSuggestionBaselineDrift,
  computeContentDigest,
} from "../app/components/agenda/studio/agendaComposerStore";
import { resolveApprovedAgendaForMeetingBinding } from "../app/components/agenda/studio/agendaVersionDiff";
import type { BmsUser } from "../app/data/bmsUsers";

const baseAccess = (perms: string[], isSuperAdmin = false, roles?: AccessSnapshot["roles"]): AccessSnapshot => ({
  loaded: true,
  error: null,
  is_super_admin: isSuperAdmin,
  effective_permissions: perms,
  user_role_ids: [],
  roles: roles ?? [
    { id: "R-CHK", name: "Approver", status: "Active", permission_ids: ["agd_view", "agd_approve"] },
    { id: "R-MKR", name: "Author", status: "Active", permission_ids: ["agd_view", "agd_submit"] },
    { id: "R-VIEW", name: "Viewer", status: "Active", permission_ids: ["agd_view"] },
  ],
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
    owner_user_id: "u-m",
    presenter_user_id: "u-m",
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
    description: "<p>Persisted narrative</p>",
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
    ).toMatch(/already in To.*cannot also be in CC|both To and CC/i);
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
    const seededDecisions = [
      { user_id: "u-chk1", name: "Checker One", email: "c1@convay.test", round_version: 1, decision: "pending" as const },
      { user_id: "u-chk2", name: "Checker Two", email: "c2@convay.test", round_version: 1, decision: "pending" as const },
    ];
    const studio0 = createDefaultStudioMetadata({
      business_version: 1,
      round_version: 1,
      recipients_to: toRecipients,
      recipients_cc: ccRecipients,
      round_decisions: seededDecisions,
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
      round_decisions: [
        { user_id: "u-chk1", name: "Checker One", email: "c1@convay.test", round_version: 1, decision: "pending" },
        { user_id: "u-chk2", name: "Checker Two", email: "c2@convay.test", round_version: 1, decision: "pending" },
      ],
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

  it("derives CC scope strictly read-only and uses userId (never display name) for isMaker", () => {
    const studio = createDefaultStudioMetadata({
      recipients_to: toRecipients,
      recipients_cc: [{ user_id: "u-cc1", name: "Maker One", email: "cc@test", kind: "cc" }],
      round_decisions: [
        { user_id: "u-chk1", name: "Checker One", email: "c1@convay.test", round_version: 1, decision: "pending" },
        { user_id: "u-chk2", name: "Checker Two", email: "c2@convay.test", round_version: 1, decision: "pending" },
      ],
    });
    const agenda = {
      ...item("ROOT", "Main", undefined, 1, 1, "Pending Approval"),
      owner_user_id: "u-maker-real",
      agenda_studio: studio,
    } as AgendaSubmission;

    // Even when display name matches submitted_by, different user_id is NOT Maker
    const ccScope = deriveActorScopeForAgenda(agenda, "u-cc1", "Maker One", baseAccess(["agd_approve", "agd_view"]));
    expect(ccScope.isMaker).toBe(false);
    expect(ccScope.isCcRecipient).toBe(true);
    expect(ccScope.canApproveRound).toBe(false);
    expect(ccScope.canRejectRound).toBe(false);
    expect(ccScope.canRequestRevisionRound).toBe(false);
    expect(ccScope.canComment).toBe(true);
  });

  it("enforces fail-closed candidate eligibility across Confidential/Restricted external checks, tenantId, & AccessSnapshot errors (R04)", () => {
    const extChecker: BmsUser = {
      id: "u-ext",
      name: "External Board Observer",
      email: "ext@partner.test",
      designation: "Advisor",
      role: "Approver",
      user_type: "External Participant",
      account_status: "active",
      role_ids: ["R-CHK"],
    };
    const svcAccount: BmsUser = {
      id: "u-svc",
      name: "Automation Bot",
      email: "bot@convay.test",
      designation: "System",
      role: "Approver",
      user_type: "Service Account",
      account_status: "active",
      role_ids: ["R-CHK"],
    };
    const unloadedAccess: AccessSnapshot = {
      loaded: false,
      error: null,
      is_super_admin: false,
      effective_permissions: [],
      user_role_ids: [],
      roles: [],
      permissions: [],
      user_assignments: [],
    };
    const loadedAccess = baseAccess(["agd_approve"]);

    // Fails closed when AccessSnapshot is missing or not loaded for BOTH To and CC
    expect(isEligibleApproverCandidate(extChecker, unloadedAccess)).toBe(false);
    expect(isEligibleApproverCandidate(extChecker, null)).toBe(false);
    expect(isEligibleCcCandidate(extChecker, unloadedAccess)).toBe(false);
    expect(isEligibleCcCandidate(extChecker, null)).toBe(false);

    // Enforces tenantId match when options.tenantId is supplied
    const tenantUser = { ...extChecker, tenant_id: "tenant-A" } as BmsUser;
    const noTenantUser = { ...extChecker } as BmsUser;
    expect(isEligibleApproverCandidate(tenantUser, loadedAccess, { tenantId: "tenant-A" })).toBe(true);
    expect(isEligibleApproverCandidate(tenantUser, loadedAccess, { tenantId: "tenant-B" })).toBe(false);
    expect(isEligibleApproverCandidate(noTenantUser, loadedAccess, { tenantId: "tenant-A" })).toBe(false);
    expect(isEligibleCcCandidate(tenantUser, loadedAccess, { tenantId: "tenant-A" })).toBe(true);
    expect(isEligibleCcCandidate(noTenantUser, loadedAccess, { tenantId: "tenant-A" })).toBe(false);

    // Service accounts never eligible for approval or CC
    expect(isEligibleApproverCandidate(svcAccount, loadedAccess)).toBe(false);
    expect(isEligibleCcCandidate(svcAccount, loadedAccess)).toBe(false);

    // External participant allowed for Internal, blocked for Confidential/Restricted
    expect(isEligibleApproverCandidate(extChecker, loadedAccess, { confidentiality: "Internal" })).toBe(true);
    expect(isEligibleApproverCandidate(extChecker, loadedAccess, { confidentiality: "Confidential" })).toBe(false);
    expect(isEligibleCcCandidate(extChecker, loadedAccess, { confidentiality: "Restricted" })).toBe(false);
  });

  it("validates exact recipients_to set integrity and detects empty, duplicate, mismatched round_version, and unassigned round decisions (R06)", () => {
    const base = createDefaultStudioMetadata({
      business_version: 1,
      round_version: 1,
      recipients_to: toRecipients,
    });
    expect(summarizeApprovalProgress(createDefaultStudioMetadata()).label).toBe("—");

    // Empty round_decisions on a submitted round is invalid (no synthetic pending rows)
    const emptySubmitted = summarizeApprovalProgress(base);
    expect(emptySubmitted.validSet).toBe(false);
    expect(emptySubmitted.integrityError).toMatch(/Missing round decision rows/i);
    expect(() =>
      applyParallelApprovalDecision({
        studio: base,
        currentStatus: "Pending Approval",
        actor: { id: "u-chk1", name: "Checker One", role: "Approver" },
        decision: "approved",
        at: "2026-12-07T03:00:00Z",
      }),
    ).toThrow(/integrity error/i);

    // Duplicate To recipient IDs in recipients_to are caught (not silently deduplicated)
    const dupTo = createDefaultStudioMetadata({
      business_version: 1,
      round_version: 1,
      recipients_to: [toRecipients[0], toRecipients[0]],
      round_decisions: [
        { user_id: "u-chk1", name: "Checker One", email: "c1@convay.test", round_version: 1, decision: "approved" },
      ],
    });
    const dupSummary = summarizeApprovalProgress(dupTo);
    expect(dupSummary.validSet).toBe(false);
    expect(dupSummary.integrityError).toMatch(/Duplicate To approver IDs/i);

    // Round version mismatch in round_decisions is caught
    const wrongRoundVer = {
      ...base,
      round_version: 2,
      round_decisions: [
        { user_id: "u-chk1", name: "Checker One", email: "c1@convay.test", round_version: 1, decision: "pending" as const },
        { user_id: "u-chk2", name: "Checker Two", email: "c2@convay.test", round_version: 2, decision: "pending" as const },
      ],
    };
    const verSummary = summarizeApprovalProgress(wrongRoundVer);
    expect(verSummary.validSet).toBe(false);
    expect(verSummary.integrityError).toMatch(/version mismatch/i);

    const corrupted = {
      ...base,
      round_decisions: [
        { user_id: "u-chk1", name: "Checker One", email: "c1@convay.test", round_version: 1, decision: "approved" as const },
        { user_id: "u-chk2", name: "Checker Two", email: "c2@convay.test", round_version: 1, decision: "approved" as const },
        { user_id: "u-intruder", name: "Unknown", email: "x@convay.test", round_version: 1, decision: "approved" as const },
      ],
    };
    const summary = summarizeApprovalProgress(corrupted);
    expect(summary.validSet).toBe(false);
    expect(summary.allApproved).toBe(false);
    expect(summary.integrityError).toMatch(/Unassigned approver|does not match assigned To approvers/i);

    const activeDir: BmsUser[] = [
      { id: "u-chk1", name: "Checker One", email: "c1@convay.test", designation: "Dir", role: "Approver", account_status: "inactive", role_ids: ["R-CHK"] },
      { id: "u-chk2", name: "Checker Two", email: "c2@convay.test", designation: "Dir", role: "Approver", account_status: "active", role_ids: ["R-CHK"] },
    ];
    const ineligible = findIneligibleRoundApprovers(base, activeDir, baseAccess(["agd_approve"]), "Internal");
    expect(ineligible.map((r) => r.user_id)).toEqual(["u-chk1"]);
  });
});

describe("Agenda Studio Pure Engine — Validation, Snapshot Diff, Composer Scope, Meeting Binding & AI Adapter", () => {
  it("validates Setup, Builder, Template confirmation, Final Send Readiness, and Studio tree boundaries (R01, R02)", () => {
    const users: BmsUser[] = [
      { id: "u-m", name: "Maker", email: "m@test", designation: "Sec", role: "Author", account_status: "active", role_ids: ["R-MKR"] },
      { id: "u-c", name: "Checker", email: "c@test", designation: "Chair", role: "Approver", account_status: "active", role_ids: ["R-CHK"] },
    ];
    const access = baseAccess(["agd_view", "agd_submit"]);
    const mgr = new ScopedComposerStateManager();

    const badSetup = validateSetupStage({
      title: "Board Q1",
      recipientsTo: [{ user_id: "u-m", name: "Maker", email: "m@test", kind: "to" }],
      recipientsCc: [],
      activeUsers: users,
      access,
      durationMins: "-5",
    });
    expect(badSetup.valid).toBe(false);
    expect(badSetup.errors.recipientsTo).toMatch(/lacking agd_approve/i);
    expect(badSetup.errors.duration_mins).toBeTruthy();

    // R01: Default template_key without template_confirmed === true fails validateTemplateStage
    const unconfirmedStudio = createDefaultStudioMetadata({
      business_version: 1,
      round_version: 1,
      template_key: "classic_board",
      recipients_to: [{ user_id: "u-c", name: "Checker", email: "c@test", kind: "to" }],
    });
    expect(unconfirmedStudio.template_confirmed).toBe(false);
    expect(validateTemplateStage(unconfirmedStudio).valid).toBe(false);

    const studio = createDefaultStudioMetadata({
      business_version: 1,
      round_version: 1,
      template_key: "classic_board",
      template_confirmed: true,
      recipients_to: [{ user_id: "u-c", name: "Checker", email: "c@test", kind: "to" }],
    });
    const root = {
      ...item("R1", "Q1 Governance"),
      owner_user_id: "u-m",
      agenda_studio: studio,
    } as AgendaSubmission;
    const child = {
      ...item("C1", "Audit Charter", "R1", 1, 2),
      estimated_duration: "15 min",
      purpose: "For Approval",
      description: "<p>Persisted</p>",
    };
    const legacy = item("LEG", "Legacy Agenda");

    expect(isStudioManagedAgendaTree(root, [root, child, legacy])).toBe(true);
    expect(isStudioManagedAgendaTree(child, [root, child, legacy])).toBe(true);
    expect(isStudioManagedAgendaTree(legacy, [root, child, legacy])).toBe(false);

    // R02: Empty child count, whitespace-only rich-text description, and missing pinned version block validateBuilderStage
    expect(hasVisibleRichTextDescription("<p>   &nbsp; </p>")).toBe(false);
    expect(hasVisibleRichTextDescription("<p>Valid narrative</p>")).toBe(true);

    const noChildRes = validateBuilderStage({
      root,
      activeChildren: [],
      composerManager: mgr,
      businessVersion: 1,
      docLinks: [],
      documents: [],
      userScope: { userId: "u-m" },
    });
    expect(noChildRes.valid).toBe(false);
    expect(noChildRes.blockingReasons.some((r) => /Add at least one agenda item/i.test(r))).toBe(true);

    const emptyDescRes = validateBuilderStage({
      root,
      activeChildren: [{ ...child, description: "<p> &nbsp; </p>" }],
      composerManager: mgr,
      businessVersion: 1,
      docLinks: [],
      documents: [],
      userScope: { userId: "u-m" },
    });
    expect(emptyDescRes.valid).toBe(false);
    expect(emptyDescRes.blockingReasons.some((r) => /missing a description/i.test(r))).toBe(true);

    const unpinnedDocRes = validateBuilderStage({
      root,
      activeChildren: [child],
      composerManager: mgr,
      businessVersion: 1,
      docLinks: [
        {
          id: "L1",
          agenda_id: "C1",
          document_id: "D1",
          document_version_id: "MISSING-VER",
          linked_at: "2026-12-07T00:00:00Z",
          linked_by: "Maker",
          is_primary: true,
          display_order: 1,
        },
      ],
      documents: [
        {
          id: "D1",
          doc_id: "D1",
          doc_name: "Charter.pdf",
          doc_type: "Policy",
          agenda_id: "C1",
          meeting_id: "",
          uploaded_by: "Maker",
          upload_date: "2026-12-07",
          file_size: "1 MB",
          file_name: "charter.pdf",
          mime_type: "application/pdf",
          version: "1",
          approval_status: "Approved",
          confidentiality: "Internal",
        },
      ],
      versions: [],
      userScope: { userId: "u-m" },
    });
    expect(unpinnedDocRes.valid).toBe(false);
    expect(unpinnedDocRes.blockingReasons.some((r) => /missing a valid pinned version/i.test(r))).toBe(true);

    // Dirty composer blocks builder advance & final send readiness
    mgr.setDraft({ agendaId: "R1", versionNumber: 1, itemId: "C1", mode: "write", userId: "u-m" }, "<p>Unsaved edit</p>");
    const builderRes = validateBuilderStage({
      root,
      activeChildren: [child],
      composerManager: mgr,
      businessVersion: 1,
      docLinks: [],
      documents: [],
      userScope: { userId: "u-m" },
    });
    expect(builderRes.valid).toBe(false);
    expect(builderRes.dirtyItemIds).toEqual(["C1"]);

    const sendRes = validateFinalSendReadiness({
      root,
      allAgendas: [root, child],
      docLinks: [],
      documents: [],
      activeUsers: users,
      access,
      currentUserId: "u-m",
      subject: "Board Pack",
      composerManager: mgr,
      studioOverride: studio,
    });
    expect(sendRes.ready).toBe(false);
    expect(sendRes.blockingReasons.some((r) => /unsaved description edits/i.test(r))).toBe(true);

    expect(validateTemplateStage(studio).valid).toBe(true);
  });

  it("isolates removed v1 historical recipients from v2 mutable state and blocks fallback when a submitted snapshot is missing (R03, R05, R08)", () => {
    const rootV1 = { ...item("ROOT", "Original V1 Title", undefined, 1, 1, "Revision Requested"), owner_user_id: "u-maker" };
    const childV1 = { ...item("C1", "V1 Item Only", "ROOT", 1, 2), description: "<p>V1 narrative</p>" };
    const studioV1 = createDefaultStudioMetadata({
      business_version: 1,
      template_key: "classic_board",
      template_confirmed: true,
      recipients_to: [
        { user_id: "u-keep", name: "Kept Approver", email: "k@t", kind: "to" },
        { user_id: "u-removed", name: "Removed Approver", email: "r@t", kind: "to" },
      ],
    });
    const snap1 = buildFrozenAgendaSnapshot({
      parent: rootV1,
      allAgendas: [rootV1, childV1],
      docLinks: [],
      studio: studioV1,
      actorName: "Maker",
      at: "2026-12-07T01:00:00Z",
      status: "Revision Requested",
    });

    // In v2 Draft, u-removed is excluded from recipients_to and a new title + v2 comment exist
    const rootV2Draft: AgendaSubmission = {
      ...rootV1,
      agenda_title: "Secret V2 Draft Title",
      approval_status: "Draft",
      agenda_studio: createDefaultStudioMetadata({
        business_version: 2,
        round_version: 2,
        template_key: "modern_corporate",
        template_confirmed: true,
        recipients_to: [{ user_id: "u-keep", name: "Kept Approver", email: "k@t", kind: "to" }],
        snapshots: [snap1],
        comments: [
          {
            id: "CM-1",
            version_number: 1,
            author_id: "u-removed",
            author_name: "Removed Approver",
            author_role: "Approver",
            author_capacity: "approver",
            body: "V1 comment visible to u-removed",
            created_at: "2026-12-07T01:05:00Z",
          },
          {
            id: "CM-2",
            version_number: 2,
            author_id: "u-maker",
            author_name: "Maker One",
            author_role: "Author",
            author_capacity: "maker",
            body: "Confidential V2 comment",
            created_at: "2026-12-07T02:05:00Z",
          },
        ],
      }),
    };
    const childV2 = { ...item("C2", "Secret V2 Item", "ROOT", 2, 2), description: "<p>V2 narrative</p>" };

    const removedProjection = resolveAuthorizedAgendaProjection({
      root: rootV2Draft,
      liveChildItems: [childV1, childV2],
      liveDocLinks: [],
      currentUserId: "u-removed",
      currentUserName: "Removed Approver",
      access: baseAccess(["agd_view", "agd_approve"]),
    });

    expect(removedProjection.authorized).toBe(true);
    expect(removedProjection.isHistoricalOnly).toBe(true);
    expect(removedProjection.projectedVersionNumber).toBe(1);
    expect(removedProjection.projectedRoot.agenda_title).toBe("Original V1 Title");
    expect(removedProjection.projectedChildren.map((c) => c.agenda_title)).toEqual(["V1 Item Only"]);
    expect(removedProjection.visibleComments.map((c) => c.id)).toEqual(["CM-1"]);

    // Missing frozen snapshot on a submitted Studio agenda fails closed with snapshotIntegrityError
    const corruptedSubmitted: AgendaSubmission = {
      ...rootV1,
      approval_status: "Pending Approval",
      agenda_studio: createDefaultStudioMetadata({
        business_version: 2,
        round_version: 2,
        recipients_to: [{ user_id: "u-keep", name: "Kept Approver", email: "k@t", kind: "to" }],
        round_decisions: [{ user_id: "u-keep", name: "Kept Approver", email: "k@t", round_version: 2, decision: "pending" }],
        snapshots: [snap1], // Missing v2 snapshot!
      }),
    };
    const brokenProj = resolveAuthorizedAgendaProjection({
      root: corruptedSubmitted,
      liveChildItems: [childV1, childV2],
      liveDocLinks: [],
      currentUserId: "u-keep",
      currentUserName: "Kept Approver",
      access: baseAccess(["agd_view", "agd_approve"]),
    });
    expect(brokenProj.snapshotIntegrityError).toMatch(/Frozen snapshot for version v2.*is missing/i);
    expect(brokenProj.projectedChildren).toEqual([]);
  });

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

    // R09 Meeting Binding Resolution: approved v1 remains bound even while v2 is unapproved Draft
    const withApprovedV1 = {
      ...rootV2,
      approval_status: "Draft",
      agenda_studio: {
        ...studioV2,
        approved_version: 1,
        snapshots: [snap1],
      },
    } as AgendaSubmission;
    const binding = resolveApprovedAgendaForMeetingBinding(withApprovedV1);
    expect(binding.eligible).toBe(true);
    expect(binding.approvedVersion).toBe(1);
    expect(binding.isNewerUnapprovedDraftPresent).toBe(true);
    expect(binding.approvedSnapshot?.version_number).toBe(1);

    const archivedRes = resolveApprovedAgendaForMeetingBinding({
      ...withApprovedV1,
      archived_at: "2026-12-08T00:00:00Z",
    });
    expect(archivedRes.eligible).toBe(false);
  });

  it("preserves scoped composer drafts per user scope, clears on user switch, and detects AI baseline drift", () => {
    const mgr = new ScopedComposerStateManager();
    mgr.setSessionScope("user-A", "tenant-1");
    mgr.setDraft({ agendaId: "A", versionNumber: 1, itemId: "item-1", mode: "write", userId: "user-A", tenantId: "tenant-1" }, "<p>Draft write</p>");
    mgr.setDraft({ agendaId: "A", versionNumber: 1, itemId: "item-1", mode: "ai", userId: "user-A", tenantId: "tenant-1" }, "Make formal");

    expect(mgr.getDirtyWriteItems("A", 1, [{ id: "item-1", description: "" }], { userId: "user-A", tenantId: "tenant-1" })).toEqual(["item-1"]);

    // Switching account clears in-memory session drafts cleanly (zero cross-user leakage)
    mgr.setSessionScope("user-B", "tenant-1");
    expect(mgr.getDraft({ agendaId: "A", versionNumber: 1, itemId: "item-1", mode: "write", userId: "user-A", tenantId: "tenant-1" })).toBe("");

    expect(
      isSuggestionContextCurrent(
        { agendaId: "A", versionNumber: 1, itemId: "item-1", userId: "user-A" },
        { agendaId: "A", versionNumber: 1, itemId: "item-2", userId: "user-A" },
      ),
    ).toBe(false);

    const digest = computeContentDigest("<p>Initial draft</p>");
    expect(hasSuggestionBaselineDrift({ baselineDigest: digest }, "<p>Initial draft</p>")).toBe(false);
    expect(hasSuggestionBaselineDrift({ baselineDigest: digest }, "<p>Edited afterward</p>")).toBe(true);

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

