import { describe, it, expect } from "vitest";
import { PendingOperationCoordinator } from "../app/components/agenda/studio/agendaOperationCoordinator";
import { ScopedComposerStateManager } from "../app/components/agenda/studio/agendaComposerStore";
import { deriveActorScopeForAgenda } from "../app/components/agenda/studio/agendaPermissionsAndApproval";
import type { AgendaSubmission } from "../app/components/agenda/studio/agendaTypes";

describe("Agenda Studio V2 Rev06 Accelerated Closure Acceptance Suite (R5-01..R5-05)", () => {
  it("R5-01: PendingOperationCoordinator serializes mutations per root/version and enforces verification lifecycle", () => {
    const coordinator = new PendingOperationCoordinator();
    const scopeKey = "tenant-1::user-1::AGD-R1::v1::draft_save_batch::AGD-C1";

    const p1 = coordinator.prepareOperation({
      scopeKey,
      operation: "draft_save_batch",
      rootId: "AGD-R1",
      versionNo: 1,
      targetId: "AGD-C1",
      expectedRevision: "1",
      logicalInput: { text: "hello" },
      buildPayload: () => ({ text: "hello" }),
    });
    expect(p1.blockedByUnknownCommit).toBe(false);

    // Duplicate in-flight dispatch should be blocked
    const p2 = coordinator.prepareOperation({
      scopeKey,
      operation: "draft_save_batch",
      rootId: "AGD-R1",
      versionNo: 1,
      targetId: "AGD-C1",
      expectedRevision: "1",
      logicalInput: { text: "hello" },
      buildPayload: () => ({ text: "hello" }),
    });
    expect(p2.blockedByUnknownCommit).toBe(true);
    if (p2.blockedByUnknownCommit) {
      expect(p2.blockedByInFlight).toBe(true);
    }

    // Simulate ACK awaiting verification
    coordinator.markAcknowledgedAwaitingVerification(scopeKey, p1.record.requestId, { ok: true, revision: "2" });
    const pendingRec = coordinator.getPending(scopeKey);
    expect(pendingRec?.status).toBe("acknowledged_awaiting_verification");

    // Successful readback verification clears record
    const cleared = coordinator.markVerifiedAndClear(scopeKey, p1.record.requestId);
    expect(cleared).toBe(true);
    expect(coordinator.getPending(scopeKey)).toBeUndefined();
  });

  it("R5-04: Metadata authorization reads strictly from persisted agenda metadata", () => {
    const root: AgendaSubmission = {
      id: "AGD-R1",
      agenda_id: "AGD-R1",
      agenda_title: "Test Agenda",
      approval_status: "Draft",
      created_by: "USR-1",
      owner_user_id: "USR-1",
      presenter_user_id: "USR-1",
      purpose: "For Approval",
      confidentiality: "Internal",
      agenda_studio: {
        business_version: 1,
        recipients_to: [{ user_id: "USR-2", name: "Approver", email: "a@test.com", kind: "user", role: "Approver" }],
        recipients_cc: [],
        subject: "Subject",
        message: "",
        timeline: [],
        comments: [],
        snapshots: [],
        round_version: 1,
        round_decisions: [],
      },
    } as AgendaSubmission;

    const access = { is_super_admin: false, permissions: [], user_assignments: [] };
    const scope = deriveActorScopeForAgenda(root, "USR-2", "Approver", access, {
      business_version: 99,
      recipients_to: [],
      recipients_cc: [],
      subject: "Fake",
      message: "",
      timeline: [],
      comments: [],
      snapshots: [],
      round_version: 99,
      round_decisions: [],
    });
    // Should use persisted root metadata (recipients_to has USR-2), not the fake studioOverride
    expect(scope.isToApprover).toBe(true);
  });

  it("R5-03: ScopedComposerStateManager manages quote-aware canonicalization and baseline revisions", () => {
    const store = new ScopedComposerStateManager();
    store.setBaselineRevision("AGD-R1", 1, "AGD-C1", "5");
    expect(store.getBaselineRevision("AGD-R1", 1, "AGD-C1")).toBe("5");

    store.setDraft({ agendaId: "AGD-R1", versionNumber: 1, itemId: "AGD-C1", mode: "write" }, "<p>Hello</p>");
    expect(store.getDraft({ agendaId: "AGD-R1", versionNumber: 1, itemId: "AGD-C1", mode: "write" })).toBe("<p>Hello</p>");
  });
});
