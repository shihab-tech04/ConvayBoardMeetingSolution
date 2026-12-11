// @vitest-environment jsdom
/**
 * Convay Agenda Maker — Rev21 Final Consumer and Acceptance Closure Tests
 *
 * Covers every Rev21 §2 shared security/integrity fix and §3 consumer closure:
 *   1. §2(a) validateHistoricalSnapshotIntegrity: Rejected & Revision Requested require
 *      nonblank reason <= 4000 Unicode code points + coherent single terminal decision actor.
 *   2. §2(b) invokeAgendaAiStream: fails closed when capabilities.available === false,
 *      capabilities.models is empty, allowedActions is empty, or allowedContextScopes is empty.
 *   3. §2(c) Cross-cutting Studio/legacy fail-closed boundary in BOTH documentReadiness.ts
 *      and meetingAgendaProjection.ts:
 *      - Pinned link targeting root stripped of agenda_studio metadata fails closed (no legacy fallback)
 *      - Minimal unavailable labels leak zero mutable draft titles
 *      - Legacy related_meeting fallback never exposes blocked Studio draft documents
 *      - Unknown attachment anchor rejects entire inconsistent snapshot (no silent root fallback)
 *      - Cross-tenant mismatch fails closed
 *   4. §3 J06 LiveMeetingWorkspace actual document consumers:
 *      - resolveLiveMeetingDocumentSnapshots keeps multiple pinned versions of same doc distinct,
 *        never substitutes mutable current doc.content_body for an older pinned version lacking bytes,
 *        surfaces unpublished staged attachments as explicit unavailable rows, and enforces tenant boundary.
 *      - Mounted LiveDocumentsTabPanel renders distinct version rows and explicit Unavailable state.
 *   5. §3 J02 AgendaComposerWorkspace mounted async stale apply/undo race guard:
 *      - Switching item while onSaveDescription is in-flight prevents stale apply or undo from
 *        overwriting the newly active item's editor text or pushing to the wrong undo stack.
 *   6. §3 J06 Temporary agenda promotion (MeetingRecordPage / C16):
 *      - Source verification that MeetingRecordPage never mutates is_temporary: false,
 *        approval_status: "Approved" directly and routes Make Permanent through C16 consumer.
 *   7. §3 J03/J04 useAgendaStudioController readback integrity source & contract verification:
 *      - verifyDecisionAck validates pre-decision snapshot hash/counts and rejects ambiguous publication_status.
 *      - verifyVersionCreateAck verifies pre-revision snapshot hash/counts immutability and round_version.
 */

import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";

import type {
  AgendaSubmission,
  BoardDocument,
  DocumentVersion,
} from "../app/data/boardMeetingData";
import type {
  AgendaStudioMetadata,
  AgendaVersionSnapshot,
} from "../app/components/agenda/studio/agendaStudioTypes";
import { validateHistoricalSnapshotIntegrity } from "../app/components/agenda/studio/agendaLifecycleIntegration";
import {
  validateAgendaAiRequestLimits,
  AgendaAiTransportError,
  type AgendaAiRequest,
} from "../app/components/agenda/studio/agendaAiAdapter";
import { readDocumentReadiness } from "../app/pages/return-register/documentReadiness";
import {
  projectLiveMeetingAgendasAndDocs,
  resolveLiveMeetingDocumentSnapshots,
} from "../app/pages/return-register/meetingAgendaProjection";
import { LiveDocumentsTabPanel } from "../app/pages/meetings/LiveSidebarPanels";
import { AgendaComposerWorkspace } from "../app/components/agenda/studio/AgendaComposerWorkspace";
import { ScopedComposerStateManager } from "../app/components/agenda/studio/agendaComposerStore";
import type { AgendaAiTransport } from "../app/components/agenda/studio/agendaAiAdapter";

const SHA_A = "a".repeat(64);

function makeValidStudioRoot(overrides: Partial<AgendaSubmission> = {}, meta?: AgendaStudioMetadata): AgendaSubmission {
  return {
    id: "AGD-R21-ROOT",
    agenda_id: "AGD-R21-ROOT",
    agenda_title: "Mutable Draft Secret Title",
    description: "<p>Draft secret description</p>",
    purpose: "For approval",
    approval_status: "Draft",
    governance_body: "Board of Directors",
    confidentiality: "Confidential",
    display_order: 1,
    created_at: "2026-12-10T08:00:00Z",
    updated_at: "2026-12-10T08:00:00Z",
    ...overrides,
    ...(meta ? { metadata: { agenda_studio: meta } } : {}),
  } as unknown as AgendaSubmission;
}

function makeFrozenSnapshot(overrides: Partial<AgendaVersionSnapshot> = {}): AgendaVersionSnapshot {
  return {
    version_number: 1,
    round_version: 1,
    frozen_at: "2026-12-10T08:05:00Z",
    frozen_by: "USR-MAKER",
    created_at: "2026-12-10T08:00:00Z",
    submitted_at: "2026-12-10T08:05:00Z",
    approval_status: "Approved",
    template_key: "classic_board",
    template_revision: 1,
    recipients_to: [
      { user_id: "USR-1", name: "Approver One", email: "a1@convay.test" },
      { user_id: "USR-2", name: "Approver Two", email: "a2@convay.test" },
    ],
    recipients_cc: [],
    subject: "Board Capital Plan",
    message: "Review pack",
    decisions: [
      { user_id: "USR-1", name: "Approver One", decision: "approved", round_version: 1 },
      { user_id: "USR-2", name: "Approver Two", decision: "approved", round_version: 1 },
    ],
    root: {
      id: "AGD-R21-ROOT",
      agenda_id: "AGD-R21-ROOT",
      agenda_title: "Frozen Approved Title V1",
      description: "<p>Frozen approved body</p>",
      purpose: "For approval",
      approval_status: "Approved",
      tenant_id: "TNT-1",
    },
    items: [
      {
        id: "AGD-R21-C1",
        agenda_id: "AGD-R21-C1",
        parent_agenda_id: "AGD-R21-ROOT",
        agenda_title: "Frozen Sub-Item C1",
        purpose: "For discussion",
        display_order: 1,
        tenant_id: "TNT-1",
      },
    ],
    attachment_links: [
      {
        origin: "library",
        agenda_id: "AGD-R21-C1",
        document_id: "DOC-1",
        document_version_id: "VER-1",
        display_order: 1,
        is_primary: true,
      },
    ],
    content_sha256: SHA_A,
    ...overrides,
  } as AgendaVersionSnapshot;
}

afterEach(() => {
  cleanup();
});

describe("Rev21 — §2(a) Historical Snapshot Integrity for Rejected & Revision Requested", () => {
  it("accepts Rejected snapshot with valid nonblank reason (<= 4000 code points) and exactly one terminal actor", () => {
    const base = makeFrozenSnapshot();
    const snap = makeFrozenSnapshot({
      approval_status: "Rejected",
      root: {
        ...base.root,
        approval_status: "Rejected",
      },
      decisions: [
        {
          user_id: "USR-1",
          name: "Approver One",
          decision: "rejected",
          reason: "Budget variance exceeds board mandate.",
          round_version: 1,
        },
        {
          user_id: "USR-2",
          name: "Approver Two",
          decision: "closed_unvoted",
          round_version: 1,
        },
      ],
    });
    const res = validateHistoricalSnapshotIntegrity(snap, 1, "AGD-R21-ROOT", {
      expectedTenantId: "TNT-1",
      requireHash: true,
    });
    expect(res.valid).toBe(true);
  });

  it("rejects Rejected and Revision Requested snapshots with missing, whitespace-only, or >4000-code-point reason", () => {
    const base = makeFrozenSnapshot();
    const missingReasonSnap = makeFrozenSnapshot({
      approval_status: "Rejected",
      root: { ...base.root, approval_status: "Rejected" },
      decisions: [
        { user_id: "USR-1", name: "Approver One", decision: "rejected", round_version: 1 },
        { user_id: "USR-2", name: "Approver Two", decision: "closed_unvoted", round_version: 1 },
      ],
    });
    const missingRes = validateHistoricalSnapshotIntegrity(missingReasonSnap, 1, "AGD-R21-ROOT", { requireHash: true });
    expect(missingRes.valid).toBe(false);
    expect(missingRes.error).toMatch(/without a valid trimmed reason/i);

    const blankReasonSnap = makeFrozenSnapshot({
      approval_status: "Revision Requested",
      root: { ...base.root, approval_status: "Revision Requested" },
      decisions: [
        {
          user_id: "USR-1",
          name: "Approver One",
          decision: "revision_requested",
          reason: "   \n\t  ",
          round_version: 1,
        },
        { user_id: "USR-2", name: "Approver Two", decision: "closed_unvoted", round_version: 1 },
      ],
    });
    const blankRes = validateHistoricalSnapshotIntegrity(blankReasonSnap, 1, "AGD-R21-ROOT", { requireHash: true });
    expect(blankRes.valid).toBe(false);
    expect(blankRes.error).toMatch(/without a valid trimmed reason/i);

    const overLimitSnap = makeFrozenSnapshot({
      approval_status: "Revision Requested",
      root: { ...base.root, approval_status: "Revision Requested" },
      decisions: [
        {
          user_id: "USR-1",
          name: "Approver One",
          decision: "revision_requested",
          reason: "x".repeat(4001),
          round_version: 1,
        },
        { user_id: "USR-2", name: "Approver Two", decision: "closed_unvoted", round_version: 1 },
      ],
    });
    const overRes = validateHistoricalSnapshotIntegrity(overLimitSnap, 1, "AGD-R21-ROOT", { requireHash: true });
    expect(overRes.valid).toBe(false);
    expect(overRes.error).toMatch(/without a valid trimmed reason/i);
  });

  it("rejects Rejected / Revision Requested snapshots with multiple conflicting terminal actors", () => {
    const base = makeFrozenSnapshot();
    const doubleRejected = makeFrozenSnapshot({
      approval_status: "Rejected",
      root: { ...base.root, approval_status: "Rejected" },
      decisions: [
        { user_id: "USR-1", name: "Approver One", decision: "rejected", reason: "Reason 1", round_version: 1 },
        { user_id: "USR-2", name: "Approver Two", decision: "rejected", reason: "Reason 2", round_version: 1 },
      ],
    });
    const rejRes = validateHistoricalSnapshotIntegrity(doubleRejected, 1, "AGD-R21-ROOT", { requireHash: true });
    expect(rejRes.valid).toBe(false);
    expect(rejRes.error).toMatch(/coherent single terminal rejection/i);

    const doubleRevision = makeFrozenSnapshot({
      approval_status: "Revision Requested",
      root: { ...base.root, approval_status: "Revision Requested" },
      decisions: [
        { user_id: "USR-1", name: "Approver One", decision: "revision_requested", reason: "Rev 1", round_version: 1 },
        { user_id: "USR-2", name: "Approver Two", decision: "revision_requested", reason: "Rev 2", round_version: 1 },
      ],
    });
    const revRes = validateHistoricalSnapshotIntegrity(doubleRevision, 1, "AGD-R21-ROOT", { requireHash: true });
    expect(revRes.valid).toBe(false);
    expect(revRes.error).toMatch(/coherent single terminal revision-request/i);
  });
});

describe("Rev21 — §2(b) AI Adapter Fail-Closed Capability Enforcement", () => {
  const baseRequest: AgendaAiRequest = {
    action: "ask",
    provider: "gemini",
    model: "gemini-2.5-flash",
    agendaId: "AGD-1",
    versionNumber: 1,
    itemId: "ITEM-1",
    contextScope: "current_item",
    message: "Summarize capital allocation risks.",
    itemContext: {
      title: "Capital Allocation",
      description: "<p>Capital allocation summary.</p>",
    },
  };

  it("fails closed when capabilities.available === false", () => {
    const err = validateAgendaAiRequestLimits(baseRequest, {
      available: false,
      models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini" }],
      attachmentAnalysisEnabled: false,
    });
    expect(err).toMatch(/unavailable/i);
  });

  it("fails closed when capabilities.models is empty []", () => {
    const err = validateAgendaAiRequestLimits(baseRequest, {
      available: true,
      models: [],
      attachmentAnalysisEnabled: false,
    });
    expect(err).toMatch(/no workspace models are advertised/i);
  });

  it("fails closed when allowedActions or allowedContextScopes is explicitly empty []", () => {
    const actionErr = validateAgendaAiRequestLimits(baseRequest, {
      available: true,
      models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini" }],
      attachmentAnalysisEnabled: false,
      allowedActions: [],
    });
    expect(actionErr).toMatch(/not permitted/i);

    const scopeErr = validateAgendaAiRequestLimits(baseRequest, {
      available: true,
      models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini" }],
      attachmentAnalysisEnabled: false,
      allowedContextScopes: [],
    });
    expect(scopeErr).toMatch(/not permitted/i);

    // Positive control passes when model, action, and scope are all permitted
    const validErr = validateAgendaAiRequestLimits(baseRequest, {
      available: true,
      models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini" }],
      attachmentAnalysisEnabled: false,
      allowedActions: ["ask"],
      allowedContextScopes: ["current_item"],
    });
    expect(validErr).toBeNull();
  });
});

describe("Rev21 — §2(c) Cross-Cutting Studio/Legacy Fail-Closed Boundary", () => {
  it("fails closed in BOTH documentReadiness and projectLiveMeetingAgendasAndDocs when a pinned link targets an existing root stripped of agenda_studio metadata", () => {
    const strippedRoot = makeValidStudioRoot({
      id: "AGD-STRIPPED",
      agenda_id: "AGD-STRIPPED",
      agenda_title: "SECRET MUTABLE DRAFT TITLE",
      approval_status: "Draft",
    });
    const draftDoc = {
      id: "DOC-DRAFT-SECRET",
      doc_id: "DOC-DRAFT-SECRET",
      doc_name: "Secret Draft Pack",
      related_meeting: "MTG-STRIPPED",
      related_agenda: "AGD-STRIPPED",
      version: "1.0",
    } as unknown as BoardDocument;

    const readiness = readDocumentReadiness(
      "MTG-STRIPPED",
      [strippedRoot],
      [
        {
          meeting_id: "MTG-STRIPPED",
          agenda_id: "AGD-STRIPPED",
          approved_version_no: 1,
          approved_content_sha256: SHA_A,
        },
      ],
      [],
      [
        { agenda_id: "AGD-STRIPPED", document_id: "DOC-DRAFT-SECRET" },
      ],
      [draftDoc],
      [],
    );

    expect(readiness.length).toBeGreaterThanOrEqual(1);
    expect(readiness.some((m) => m.documentId === "DOC-DRAFT-SECRET")).toBe(false);
    expect(readiness.some((m) => m.title.includes("SECRET MUTABLE DRAFT TITLE"))).toBe(false);
    expect(readiness.every((m) => m.status === "unavailable_document")).toBe(true);

    const projection = projectLiveMeetingAgendasAndDocs({
      meetingId: "MTG-STRIPPED",
      meetingAgendaLinks: [
        {
          meeting_id: "MTG-STRIPPED",
          agenda_id: "AGD-STRIPPED",
          display_order: 1,
          approved_version_no: 1,
          approved_content_sha256: SHA_A,
        },
      ],
      allAgendaItems: [strippedRoot],
      agendaDocLinks: [
        { agenda_id: "AGD-STRIPPED", document_id: "DOC-DRAFT-SECRET", display_order: 1 },
      ],
    });

    expect(projection.agendaItems).toEqual([]);
    expect(projection.docLinks).toEqual([]);
    expect(projection.unavailableStudioAgendaIds).toEqual(["AGD-STRIPPED"]);
  });

  it("rejects inconsistent Studio snapshot with unknown attachment anchor instead of falling back to root", () => {
    const badSnap = makeFrozenSnapshot({
      attachment_links: [
        {
          origin: "library",
          agenda_id: "AGD-NONEXISTENT-ANCHOR",
          document_id: "DOC-1",
          document_version_id: "VER-1",
          display_order: 1,
        },
      ],
    });
    const studioRoot = makeValidStudioRoot(
      { tenant_id: "TNT-1" } as Partial<AgendaSubmission>,
      {
        studio_managed: true,
        business_version: 1,
        round_version: 1,
        approved_version: 1,
        template_key: "classic_board",
        template_revision: 1,
        template_confirmed: true,
        recipients_to: [],
        recipients_cc: [],
        round_decisions: [],
        snapshots: [badSnap],
      } as unknown as AgendaStudioMetadata,
    );

    const projection = projectLiveMeetingAgendasAndDocs({
      meetingId: "MTG-BAD-ANCHOR",
      meetingAgendaLinks: [
        {
          meeting_id: "MTG-BAD-ANCHOR",
          agenda_id: studioRoot.id,
          display_order: 1,
          approved_version_no: 1,
          approved_content_sha256: SHA_A,
        },
      ],
      allAgendaItems: [studioRoot],
      agendaDocLinks: [],
      activeTenantId: "TNT-1",
    });

    expect(projection.agendaItems).toEqual([]);
    expect(projection.docLinks).toEqual([]);
    expect(projection.unavailableStudioAgendaIds).toEqual([studioRoot.id]);
  });

  it("blocks cross-tenant Studio snapshot projection while preserving positive legacy non-Studio flow", () => {
    const goodSnap = makeFrozenSnapshot();
    const tenant1Root = makeValidStudioRoot(
      { tenant_id: "TNT-1" } as Partial<AgendaSubmission>,
      {
        studio_managed: true,
        business_version: 1,
        round_version: 1,
        approved_version: 1,
        template_key: "classic_board",
        template_revision: 1,
        template_confirmed: true,
        recipients_to: [],
        recipients_cc: [],
        round_decisions: [],
        snapshots: [goodSnap],
      } as unknown as AgendaStudioMetadata,
    );

    const crossTenant = projectLiveMeetingAgendasAndDocs({
      meetingId: "MTG-XT",
      meetingAgendaLinks: [
        {
          meeting_id: "MTG-XT",
          agenda_id: tenant1Root.id,
          display_order: 1,
          approved_version_no: 1,
          approved_content_sha256: SHA_A,
        },
      ],
      allAgendaItems: [tenant1Root],
      agendaDocLinks: [],
      activeTenantId: "TNT-OTHER",
    });
    expect(crossTenant.agendaItems).toEqual([]);
    expect(crossTenant.unavailableStudioAgendaIds).toEqual([tenant1Root.id]);

    // Positive legacy non-Studio agenda without any pins still renders normally
    const legacyAgenda = {
      id: "AGD-LEG-1",
      agenda_id: "AGD-LEG-1",
      agenda_title: "Legacy Approved Item",
      purpose: "For information",
      approval_status: "Approved",
      display_order: 1,
    } as unknown as AgendaSubmission;

    const legacyProj = projectLiveMeetingAgendasAndDocs({
      meetingId: "MTG-LEG",
      meetingAgendaLinks: [
        { meeting_id: "MTG-LEG", agenda_id: "AGD-LEG-1", display_order: 1 },
      ],
      allAgendaItems: [legacyAgenda],
      agendaDocLinks: [
        { agenda_id: "AGD-LEG-1", document_id: "DOC-LEG", display_order: 1 },
      ],
    });
    expect(legacyProj.unavailableStudioAgendaIds).toEqual([]);
    expect(legacyProj.agendaItems).toHaveLength(1);
    expect(legacyProj.agendaItems[0].title).toBe("Legacy Approved Item");
  });
});

describe("Rev21 — §3 J06 Live Meeting Exact-Version Document Snapshots & Mounted UI", () => {
  it("keeps two pinned versions of the same document distinct, never substitutes current content_body for missing older version bytes, and surfaces staged unpublished attachments as unavailable", () => {
    const doc = {
      id: "DOC-CAP",
      doc_id: "DOC-CAP",
      doc_name: "Capital Allocation Plan",
      doc_type: "Board Paper",
      confidentiality: "Confidential",
      version: "2.0",
      current_version_id: "VER-CAP-2",
      content_body: "MUTABLE CURRENT V2 BODY — MUST NOT SUBSTITUTE FOR V1",
      tenant_id: "TNT-1",
    } as unknown as BoardDocument;

    const versions: DocumentVersion[] = [
      {
        id: "VER-CAP-1",
        version_id: "VER-CAP-1",
        document_id: "DOC-CAP",
        version_number: "1.0",
        // No content_body and no content_ref/original_file_ref -> unavailable older pin
      } as unknown as DocumentVersion,
      {
        id: "VER-CAP-2",
        version_id: "VER-CAP-2",
        document_id: "DOC-CAP",
        version_number: "2.0",
        content_ref: "ref://doc-cap/v2",
      } as unknown as DocumentVersion,
    ];

    const resolved = resolveLiveMeetingDocumentSnapshots({
      docLinks: [
        {
          agenda_id: "AGD-1",
          document_id: "DOC-CAP",
          document_version_id: "VER-CAP-1",
          display_order: 1,
          from_studio_snapshot: true,
        },
        {
          agenda_id: "AGD-1",
          document_id: "DOC-CAP",
          document_version_id: "VER-CAP-2",
          display_order: 2,
          from_studio_snapshot: true,
        },
        {
          agenda_id: "AGD-1",
          document_id: "UP-STAGE-1",
          display_order: 3,
          from_studio_snapshot: true,
          unpublished_staged: true,
          staged_upload_id: "UP-STAGE-1",
        },
      ],
      allDocuments: [doc],
      allVersions: versions,
      activeTenantId: "TNT-1",
    });

    expect(resolved).toHaveLength(3);
    // v1.0 MUST be marked unavailable and MUST NOT substitute v2.0 content_body
    expect(resolved[0].versionLabel).toBe("1.0");
    expect(resolved[0].available).toBe(false);
    expect(resolved[0].inlineBody).toBeUndefined();
    expect(resolved[0].doc).toBeNull();
    // v2.0 is available and retains exact v2.0 identity
    expect(resolved[1].versionLabel).toBe("2.0");
    expect(resolved[1].available).toBe(true);
    expect(resolved[1].doc?.version).toBe("2.0");
    // Staged unpublished attachment surfaced explicitly as unavailable
    expect(resolved[2].available).toBe(false);
    expect(resolved[2].title).toBe("Staged attachment unavailable");

    // Mount actual LiveDocumentsTabPanel and verify rendered rows & controls
    const onOpenResolved = vi.fn();
    render(
      <LiveDocumentsTabPanel
        docs={[doc]}
        resolvedEntries={resolved}
        onOpenDoc={() => undefined}
        onOpenResolvedDoc={onOpenResolved}
      />,
    );

    expect(screen.getAllByTestId("live-doc-row-available")).toHaveLength(1);
    expect(screen.getAllByTestId("live-doc-row-unavailable")).toHaveLength(2);
    expect(screen.getByText(/v1\.0/)).toBeTruthy();
    expect(screen.getByText(/v2\.0/)).toBeTruthy();
    expect(screen.getByText("Staged attachment unavailable")).toBeTruthy();

    // Only the available v2.0 row has an Open button
    const openButtons = screen.getAllByRole("button", { name: "Open" });
    expect(openButtons).toHaveLength(1);
    fireEvent.click(openButtons[0]);
    expect(onOpenResolved).toHaveBeenCalledTimes(1);
    expect(onOpenResolved.mock.calls[0][0].versionId).toBe("VER-CAP-2");
  });
});

describe("Rev21 — §3 J02 Mounted AgendaComposerWorkspace Stale Async Undo Guard", () => {
  it("prevents stale in-flight undo save from overwriting a newly selected item's state", async () => {
    const manager = new ScopedComposerStateManager();
    const itemA = {
      id: "ITEM-A",
      agenda_id: "ITEM-A",
      agenda_title: "Item A",
      description: "<p>Item A Current</p>",
      purpose: "For approval",
      updated_at: "2026-12-10T08:00:00Z",
    } as unknown as AgendaSubmission;
    const itemB = {
      id: "ITEM-B",
      agenda_id: "ITEM-B",
      agenda_title: "Item B",
      description: "<p>Item B Untouched</p>",
      purpose: "For discussion",
      updated_at: "2026-12-10T08:01:00Z",
    } as unknown as AgendaSubmission;

    const scope = { userId: "USR-1", tenantId: "TNT-1" };
    manager.pushUndoSnapshot("AGD-1", 1, "ITEM-A", "<p>Item A Previous</p>", scope);

    let resolveSave!: (ok: boolean) => void;
    const onSaveDescription = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveSave = resolve;
        }),
    );
    const onLiveDescriptionChange = vi.fn();
    const mockAiTransport: AgendaAiTransport = {
      getCapabilities: async () => ({
        available: true,
        models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini 2.5 Flash" }],
        attachmentAnalysisEnabled: false,
      }),
      stream: async () => ({
        text: "Draft suggestion",
        provider: "gemini",
        model: "gemini-2.5-flash",
      }),
    };

    const commonProps = {
      agendaId: "AGD-1",
      businessVersion: 1,
      selectedSerial: "1",
      isRootSelected: false,
      editable: true,
      locale: "en" as const,
      allOutlineText: "1. Item A\n2. Item B",
      activeUsers: [],
      governanceBodyOptions: [],
      governanceBodies: [],
      docLinks: [],
      documents: [],
      versions: [],
      saving: false,
      docBusy: false,
      composerScope: scope,
      composerManager: manager,
      aiTransport: mockAiTransport,
      onDirtyChange: vi.fn(),
      onSaveItemFields: vi.fn(async () => true),
      onSaveDescription,
      onLiveDescriptionChange,
      onUploadDocument: vi.fn(),
      onToggleDocumentLink: vi.fn(),
      onUnlinkDocument: vi.fn(),
      onPreviewDocument: vi.fn(),
    };

    const { rerender } = render(
      <AgendaComposerWorkspace {...commonProps} selectedItem={itemA} />,
    );

    const undoBtn = screen
      .getAllByRole("button", { name: /undo/i })
      .find((btn) => btn.textContent?.trim() === "Undo");
    expect(undoBtn).toBeTruthy();
    fireEvent.click(undoBtn!);
    expect(onSaveDescription).toHaveBeenCalledWith("ITEM-A", "<p>Item A Previous</p>");

    // Switch to Item B BEFORE Item A's async undo save resolves
    rerender(<AgendaComposerWorkspace {...commonProps} selectedItem={itemB} />);

    // Resolve Item A's slow save
    resolveSave(true);
    await waitFor(() => {
      expect(
        manager.getDraft({
          agendaId: "AGD-1",
          versionNumber: 1,
          itemId: "ITEM-A",
          mode: "write",
          userId: "USR-1",
          tenantId: "TNT-1",
        }),
      ).toBe("<p>Item A Previous</p>");
    });

    // Item B's draft and live description MUST NOT be overwritten by Item A's stale undo completion
    expect(
      manager.getDraft({
        agendaId: "AGD-1",
        versionNumber: 1,
        itemId: "ITEM-B",
        mode: "write",
        userId: "USR-1",
        tenantId: "TNT-1",
      }),
    ).not.toBe("<p>Item A Previous</p>");
    expect(onLiveDescriptionChange).not.toHaveBeenCalledWith("ITEM-B", "<p>Item A Previous</p>");
  });
});

describe("Rev21 — §3 J03/J04/J06 Consumer Contract & Source Integrity Guards", () => {
  it("MeetingRecordPage routes Make Permanent through C16 consumer and removes direct is_temporary: false, approval_status: Approved bypass", () => {
    const src = readFileSync("src/app/pages/archive-reports/MeetingRecordPage.tsx", "utf8");
    expect(src).toContain("validateTemporaryAgendaForPromotion");
    expect(src).toContain("promoteTemporaryAgendaToStudio");
    expect(src).toContain("c16TempPromoteAvailable");
    expect(src).not.toMatch(/is_temporary:\s*false[\s\S]{0,120}approval_status:\s*"Approved"/);
  });

  it("useAgendaStudioController verifies pre-decision & pre-revision snapshot hash/counts immutability and rejects ambiguous publication_status", () => {
    const src = readFileSync("src/app/components/agenda/studio/useAgendaStudioController.ts", "utf8");
    expect(src).toContain("preDecisionSnapHash");
    expect(src).toContain("rawAckPub !== \"published\" && rawAckPub !== \"queued\" && rawAckPub !== \"failed\"");
    expect(src).toContain("preRevisionSnapHash");
    expect(src).toContain("priorHashPreserved");
    expect(src).toContain("priorCountsPreserved");
    expect(src).toContain("ackVersionMatches");
  });

  it("LiveMeetingWorkspace wires resolveLiveMeetingDocumentSnapshots and unavailable Studio agenda banner", () => {
    const src = readFileSync("src/app/pages/meetings/LiveMeetingWorkspace.tsx", "utf8");
    expect(src).toContain("useDocumentVersionRegistry");
    expect(src).toContain("resolveLiveMeetingDocumentSnapshots");
    expect(src).toContain("live-unavailable-studio-agendas-banner");
    expect(src).toContain("openResolvedDoc");
  });
});
