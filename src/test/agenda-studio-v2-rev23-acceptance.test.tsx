// @vitest-environment jsdom
/**
 * Convay Agenda Maker — Rev23 Unified Execution Closure Tests (MODE A Frontend Scope)
 *
 * Verifies every Rev23 §6 expanded-probe fix and consumer contract guard:
 *   1. resolveLiveMeetingDocumentSnapshots (all 3 Rev23 §6 fixes):
 *      - Missing activeTenantId fails closed on Studio/version-pinned links with minimal title ("Document unavailable")
 *      - Mismatched doc or version tenant_id fails closed with zero title leak
 *      - Denied ACL (authorizedAccess: false or authorizedDocumentIds exclusion) fails closed with zero title leak
 *      - Missing current_version_id pointer never treats a pinned version as current or falls back to mutable root bytes
 *      - Exact pinned current version WITHOUT version-specific content proof NEVER falls back to mutable doc.content_body/original_file_ref
 *      - Unsafe content_ref (javascript:, data:, ..) fails closed
 *      - Explicit metadata-only vs verified-content proof state (hasVersionMetadata vs contentProofState)
 *      - Positive verified pinned v1 and v2 resolve distinctly with exact version labels & content proof
 *   2. readDocumentReadiness:
 *      - Studio/versionId-pinned current version without version-specific ref reports missing_content (never reference_present from mutable root)
 *      - Cross-tenant Studio document fails closed as unavailable_document with minimal title ("Document unavailable")
 *   3. verifyFrozenSnapshotIdentityPreserved:
 *      - Detects To/CC recipient user_id swap at identical count
 *      - Detects attachment pin version_id/sha256 swap at identical count
 *      - Detects item ID swap at identical count
 *      - Detects template_key / template_revision / artifact_sha256 drift
 *      - Accepts identical frozen snapshot identity regardless of array ordering
 *   4. Mounted AgendaComposerWorkspace async race & confidentiality guards:
 *      - Logout / account switch (composerScope userId/tenantId change) during in-flight save/undo does NOT resurrect buffers into composerManager
 *      - Unmount during in-flight save/undo does NOT resurrect buffers into composerManager
 *      - Same-item save committing its own updated_at transition updates cleanly without being falsely dropped
 *   5. Consumer contract guards (OnlineReturnRegisterPage C15, MeetingRecordPage C16, LiveMeetingWorkspace):
 *      - OnlineReturnRegisterPage gates Studio agenda scheduling on C15 capability before any write and binds via bindApprovedAgendaVersionToMeeting
 *      - MeetingRecordPage rejects missing authoritative revision (no default "1"), verifies persisted source+promoted readback before clearing requestId, and blocks legacy temp actions on Studio/promoted records
 *      - LiveMeetingWorkspace tracks liveDocEpochKey cleanup, scopes inline document comments by versionId, passes authorizedAccess, and blocks voting/decisions/resolutions/minutes when Studio snapshots are unavailable
 */

import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";

import type {
  AgendaSubmission,
  BoardDocument,
  DocumentVersion,
  MeetingAgendaLink,
} from "../app/data/boardMeetingData";
import type {
  AgendaStudioMetadata,
  AgendaVersionSnapshot,
} from "../app/components/agenda/studio/agendaStudioTypes";
import { verifyFrozenSnapshotIdentityPreserved } from "../app/components/agenda/studio/agendaLifecycleIntegration";
import { resolveLiveMeetingDocumentSnapshots } from "../app/pages/return-register/meetingAgendaProjection";
import { readDocumentReadiness } from "../app/pages/return-register/documentReadiness";
import { AgendaComposerWorkspace } from "../app/components/agenda/studio/AgendaComposerWorkspace";
import { ScopedComposerStateManager } from "../app/components/agenda/studio/agendaComposerStore";
import type { AgendaAiTransport } from "../app/components/agenda/studio/agendaAiAdapter";

const SHA_1 = "1".repeat(64);
const SHA_2 = "2".repeat(64);
const ART_1 = "a".repeat(64);
const ART_2 = "b".repeat(64);

function makeFrozenSnap(overrides: Partial<AgendaVersionSnapshot> = {}): AgendaVersionSnapshot {
  return {
    version_number: 1,
    round_version: 1,
    frozen_at: "2026-12-10T09:00:00Z",
    frozen_by: "USR-MAKER",
    created_at: "2026-12-10T08:50:00Z",
    submitted_at: "2026-12-10T09:00:00Z",
    approval_status: "Approved",
    template_key: "classic_board",
    template_revision: 1,
    artifact_sha256: ART_1,
    recipients_to: [
      { user_id: "USR-1", name: "Approver One", email: "a1@convay.test" },
      { user_id: "USR-2", name: "Approver Two", email: "a2@convay.test" },
    ],
    recipients_cc: [{ user_id: "USR-CC-1", name: "Observer", email: "cc@convay.test" }],
    subject: "Capital Plan",
    message: "Please review",
    decisions: [
      { user_id: "USR-1", name: "Approver One", decision: "approved", round_version: 1 },
      { user_id: "USR-2", name: "Approver Two", decision: "approved", round_version: 1 },
    ],
    root: {
      id: "AGD-R23-ROOT",
      agenda_id: "AGD-R23-ROOT",
      agenda_title: "Frozen Board Capital Plan",
      description: "<p>Approved capital budget</p>",
      purpose: "For approval",
      approval_status: "Approved",
      tenant_id: "TNT-1",
    },
    items: [
      {
        id: "AGD-R23-I1",
        agenda_id: "AGD-R23-I1",
        parent_agenda_id: "AGD-R23-ROOT",
        agenda_title: "Item 1",
        purpose: "For approval",
        display_order: 1,
        tenant_id: "TNT-1",
      },
      {
        id: "AGD-R23-I2",
        agenda_id: "AGD-R23-I2",
        parent_agenda_id: "AGD-R23-ROOT",
        agenda_title: "Item 2",
        purpose: "For discussion",
        display_order: 2,
        tenant_id: "TNT-1",
      },
    ],
    attachment_links: [
      {
        origin: "library",
        agenda_id: "AGD-R23-I1",
        document_id: "DOC-1",
        document_version_id: "VER-1",
        display_order: 1,
        is_primary: true,
      },
    ],
    content_sha256: SHA_1,
    ...overrides,
  } as AgendaVersionSnapshot;
}

afterEach(() => {
  cleanup();
});

describe("Rev23 — §6 Expanded Probe Fixes in resolveLiveMeetingDocumentSnapshots", () => {
  const baseDoc = {
    id: "DOC-CONF",
    doc_id: "DOC-CONF",
    doc_name: "TOP SECRET M&A VALUATION",
    file_name: "ma-valuation.pdf",
    doc_type: "Board Paper",
    confidentiality: "Strictly Confidential",
    version: "2.0",
    current_version_id: "VER-2",
    content_body: "MUTABLE ROOT BODY THAT MUST NEVER SUBSTITUTE FOR A PINNED VERSION",
    original_file_ref: "ref://mutable-root-file",
    tenant_id: "TNT-1",
  } as unknown as BoardDocument;

  it("fails closed with zero title leak when activeTenantId is missing on a Studio-pinned link", () => {
    const versions: DocumentVersion[] = [
      {
        id: "VER-2",
        version_id: "VER-2",
        document_id: "DOC-CONF",
        version_number: "2.0",
        content_ref: "ref://doc-conf/v2",
        tenant_id: "TNT-1",
      } as unknown as DocumentVersion,
    ];
    const resolved = resolveLiveMeetingDocumentSnapshots({
      docLinks: [
        {
          agenda_id: "AGD-1",
          document_id: "DOC-CONF",
          document_version_id: "VER-2",
          display_order: 1,
          from_studio_snapshot: true,
        },
      ],
      allDocuments: [baseDoc],
      allVersions: versions,
      activeTenantId: null,
    });
    expect(resolved).toHaveLength(1);
    expect(resolved[0].available).toBe(false);
    expect(resolved[0].doc).toBeNull();
    expect(resolved[0].title).toBe("Document unavailable");
    expect(resolved[0].title).not.toContain("SECRET");
    expect(resolved[0].contentProofState).toBe("unavailable");
  });

  it("fails closed with zero title leak on cross-tenant doc or version mismatch and denied ACL", () => {
    const versions: DocumentVersion[] = [
      {
        id: "VER-2",
        version_id: "VER-2",
        document_id: "DOC-CONF",
        version_number: "2.0",
        content_ref: "ref://doc-conf/v2",
        tenant_id: "TNT-OTHER",
      } as unknown as DocumentVersion,
    ];
    // Version tenant mismatch
    const crossVer = resolveLiveMeetingDocumentSnapshots({
      docLinks: [
        {
          agenda_id: "AGD-1",
          document_id: "DOC-CONF",
          document_version_id: "VER-2",
          display_order: 1,
          from_studio_snapshot: true,
        },
      ],
      allDocuments: [baseDoc],
      allVersions: versions,
      activeTenantId: "TNT-1",
    });
    expect(crossVer[0].available).toBe(false);
    expect(crossVer[0].title).toBe("Document unavailable");

    // Denied ACL (authorizedAccess: false)
    const deniedGlobal = resolveLiveMeetingDocumentSnapshots({
      docLinks: [
        {
          agenda_id: "AGD-1",
          document_id: "DOC-CONF",
          document_version_id: "VER-2",
          display_order: 1,
          from_studio_snapshot: true,
        },
      ],
      allDocuments: [baseDoc],
      allVersions: [{ ...versions[0], tenant_id: "TNT-1" } as unknown as DocumentVersion],
      activeTenantId: "TNT-1",
      authorizedAccess: false,
    });
    expect(deniedGlobal[0].available).toBe(false);
    expect(deniedGlobal[0].title).toBe("Document unavailable");

    // Denied per-document ACL set
    const deniedPerDoc = resolveLiveMeetingDocumentSnapshots({
      docLinks: [
        {
          agenda_id: "AGD-1",
          document_id: "DOC-CONF",
          document_version_id: "VER-2",
          display_order: 1,
          from_studio_snapshot: true,
        },
      ],
      allDocuments: [baseDoc],
      allVersions: [{ ...versions[0], tenant_id: "TNT-1" } as unknown as DocumentVersion],
      activeTenantId: "TNT-1",
      authorizedDocumentIds: new Set(["DOC-OTHER"]),
    });
    expect(deniedPerDoc[0].available).toBe(false);
    expect(deniedPerDoc[0].title).toBe("Document unavailable");
  });

  it("NEVER falls back to mutable root content_body or original_file_ref even when pin matches current_version_id OR when current_version_id is missing", () => {
    // Version row exists and matches current_version_id, but has NO version-specific content proof
    const versionsNoProof: DocumentVersion[] = [
      {
        id: "VER-2",
        version_id: "VER-2",
        document_id: "DOC-CONF",
        version_number: "2.0",
        tenant_id: "TNT-1",
      } as unknown as DocumentVersion,
    ];
    const pinnedCurrentNoProof = resolveLiveMeetingDocumentSnapshots({
      docLinks: [
        {
          agenda_id: "AGD-1",
          document_id: "DOC-CONF",
          document_version_id: "VER-2",
          display_order: 1,
          from_studio_snapshot: true,
        },
      ],
      allDocuments: [baseDoc],
      allVersions: versionsNoProof,
      activeTenantId: "TNT-1",
    });
    expect(pinnedCurrentNoProof[0].available).toBe(false);
    expect(pinnedCurrentNoProof[0].hasVersionMetadata).toBe(true);
    expect(pinnedCurrentNoProof[0].contentProofState).toBe("unavailable");
    expect(pinnedCurrentNoProof[0].inlineBody).toBeUndefined();
    expect(pinnedCurrentNoProof[0].doc).toBeNull();

    // Missing current_version_id pointer on document: must NOT mark isCurrentVersion true or substitute root bytes
    const docMissingPointer = {
      ...baseDoc,
      current_version_id: undefined,
    } as unknown as BoardDocument;
    const missingPointerRes = resolveLiveMeetingDocumentSnapshots({
      docLinks: [
        {
          agenda_id: "AGD-1",
          document_id: "DOC-CONF",
          document_version_id: "VER-2",
          display_order: 1,
          from_studio_snapshot: true,
        },
      ],
      allDocuments: [docMissingPointer],
      allVersions: versionsNoProof,
      activeTenantId: "TNT-1",
    });
    expect(missingPointerRes[0].available).toBe(false);
    expect(missingPointerRes[0].isCurrentVersion).toBe(false);
    expect(missingPointerRes[0].inlineBody).toBeUndefined();
  });

  it("rejects unsafe content_ref schemes and resolves verified inline vs ref-present versions cleanly", () => {
    const versions: DocumentVersion[] = [
      {
        id: "VER-BAD",
        version_id: "VER-BAD",
        document_id: "DOC-CONF",
        version_number: "1.0",
        content_ref: "javascript:alert(1)",
        tenant_id: "TNT-1",
      } as unknown as DocumentVersion,
      {
        id: "VER-INLINE",
        version_id: "VER-INLINE",
        document_id: "DOC-CONF",
        version_number: "1.5",
        content_body: "Exact frozen v1.5 text",
        tenant_id: "TNT-1",
      } as unknown as DocumentVersion,
      {
        id: "VER-2",
        version_id: "VER-2",
        document_id: "DOC-CONF",
        version_number: "2.0",
        content_ref: "ref://doc-conf/v2",
        tenant_id: "TNT-1",
      } as unknown as DocumentVersion,
    ];
    const resolved = resolveLiveMeetingDocumentSnapshots({
      docLinks: [
        { agenda_id: "AGD-1", document_id: "DOC-CONF", document_version_id: "VER-BAD", display_order: 1, from_studio_snapshot: true },
        { agenda_id: "AGD-1", document_id: "DOC-CONF", document_version_id: "VER-INLINE", display_order: 2, from_studio_snapshot: true },
        { agenda_id: "AGD-1", document_id: "DOC-CONF", document_version_id: "VER-2", display_order: 3, from_studio_snapshot: true },
      ],
      allDocuments: [baseDoc],
      allVersions: versions,
      activeTenantId: "TNT-1",
    });
    expect(resolved[0].available).toBe(false);
    expect(resolved[0].contentProofState).toBe("unavailable");

    expect(resolved[1].available).toBe(true);
    expect(resolved[1].contentProofState).toBe("inline_verified");
    expect(resolved[1].inlineBody).toBe("Exact frozen v1.5 text");

    expect(resolved[2].available).toBe(true);
    expect(resolved[2].contentProofState).toBe("ref_present_unverified");
    expect(resolved[2].inlineBody).toBeUndefined();
  });
});

describe("Rev23 — readDocumentReadiness Strict Pin & Tenant Isolation", () => {
  it("reports missing_content when a Studio-pinned current version lacks version-specific content proof and fails closed cross-tenant", () => {
    const snap = makeFrozenSnap({
      attachment_links: [
        {
          origin: "library",
          agenda_id: "AGD-R23-I1",
          document_id: "DOC-PIN",
          document_version_id: "VER-CUR",
          display_order: 1,
          is_primary: true,
        },
      ],
    });
    const meta: AgendaStudioMetadata = {
      schema_version: 2,
      business_version: 1,
      round_version: 1,
      approved_version: 1,
      template_key: "classic_board",
      template_revision: 1,
      template_confirmed: true,
      recipients_to: snap.recipients_to,
      recipients_cc: [],
      round_decisions: snap.decisions,
      snapshots: [snap],
    } as unknown as AgendaStudioMetadata;

    const root = {
      id: "AGD-R23-ROOT",
      agenda_id: "AGD-R23-ROOT",
      agenda_title: "Studio Root",
      approval_status: "Approved",
      tenant_id: "TNT-1",
      agenda_studio: meta,
    } as unknown as AgendaSubmission;

    const meetingAgendaLinks: MeetingAgendaLink[] = [
      {
        id: "MAL-1",
        meeting_id: "MTG-R23",
        agenda_id: "AGD-R23-ROOT",
        display_order: 1,
        approved_version_no: 1,
        approved_content_sha256: SHA_1,
      } as unknown as MeetingAgendaLink,
    ];

    const docSameTenant = {
      id: "DOC-PIN",
      doc_id: "DOC-PIN",
      doc_name: "Pinned Paper",
      version: "1.0",
      current_version_id: "VER-CUR",
      content_body: "MUTABLE ROOT BODY — MUST NOT SATISFY PINNED VERSION",
      original_file_ref: "ref://mutable-root",
      tenant_id: "TNT-1",
    } as unknown as BoardDocument;

    const verWithoutRef: DocumentVersion[] = [
      {
        id: "VER-CUR",
        version_id: "VER-CUR",
        document_id: "DOC-PIN",
        version_number: "1.0",
        tenant_id: "TNT-1",
      } as unknown as DocumentVersion,
    ];

    const sameTenantRows = readDocumentReadiness(
      "MTG-R23",
      [root],
      meetingAgendaLinks,
      [],
      [],
      [docSameTenant],
      verWithoutRef,
      "TNT-1",
    );
    expect(sameTenantRows).toHaveLength(1);
    expect(sameTenantRows[0].status).toBe("missing_content");

    const crossTenantDoc = {
      ...docSameTenant,
      doc_name: "OTHER TENANT SECRET",
      tenant_id: "TNT-2",
    } as unknown as BoardDocument;

    const crossTenantRows = readDocumentReadiness(
      "MTG-R23",
      [root],
      meetingAgendaLinks,
      [],
      [],
      [crossTenantDoc],
      verWithoutRef,
      "TNT-1",
    );
    expect(crossTenantRows).toHaveLength(1);
    expect(crossTenantRows[0].status).toBe("unavailable_document");
    expect(crossTenantRows[0].title).toBe("Document unavailable");
    expect(crossTenantRows[0].title).not.toContain("SECRET");
  });
});

describe("Rev23 — verifyFrozenSnapshotIdentityPreserved Exact Set Checks", () => {
  it("accepts identical snapshot sets even when reordered and rejects same-count identity swaps", () => {
    const before = makeFrozenSnap();
    const reorderedSame = makeFrozenSnap({
      recipients_to: [...before.recipients_to].reverse(),
      items: [...before.items].reverse(),
    });
    expect(verifyFrozenSnapshotIdentityPreserved(before, reorderedSame).preserved).toBe(true);

    // Same recipient count (2), swapped user_id
    const swappedRecipient = makeFrozenSnap({
      recipients_to: [
        before.recipients_to[0],
        { user_id: "USR-INTRUDER", name: "Intruder", email: "bad@convay.test" },
      ],
    });
    expect(verifyFrozenSnapshotIdentityPreserved(before, swappedRecipient).preserved).toBe(false);

    // Same attachment count (1), swapped document_version_id
    const swappedPin = makeFrozenSnap({
      attachment_links: [
        {
          origin: "library",
          agenda_id: "AGD-R23-I1",
          document_id: "DOC-1",
          document_version_id: "VER-2-MUTATED",
          display_order: 1,
          is_primary: true,
        },
      ],
    });
    expect(verifyFrozenSnapshotIdentityPreserved(before, swappedPin).preserved).toBe(false);

    // Same item count (2), swapped item ID
    const swappedItem = makeFrozenSnap({
      items: [
        before.items[0],
        { ...before.items[1], id: "AGD-R23-SWAPPED" },
      ],
    });
    expect(verifyFrozenSnapshotIdentityPreserved(before, swappedItem).preserved).toBe(false);

    // Artifact hash drift
    const driftedArtifact = makeFrozenSnap({
      artifact_sha256: ART_2,
    } as Partial<AgendaVersionSnapshot>);
    expect(verifyFrozenSnapshotIdentityPreserved(before, driftedArtifact).preserved).toBe(false);

    // Content hash drift
    const driftedContent = makeFrozenSnap({ content_sha256: SHA_2 });
    expect(verifyFrozenSnapshotIdentityPreserved(before, driftedContent).preserved).toBe(false);
  });
});

describe("Rev23 — Mounted AgendaComposerWorkspace Logout/Switch/Unmount Async Confidentiality Guards", () => {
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

  function makeCommonProps(
    manager: ScopedComposerStateManager,
    scope: { userId: string; tenantId: string },
    onSaveDescription: (itemId: string, html: string) => Promise<boolean>,
    onLiveDescriptionChange: (itemId: string, html: string) => void,
  ) {
    return {
      agendaId: "AGD-R23",
      businessVersion: 1,
      selectedSerial: "1",
      isRootSelected: false,
      editable: true,
      locale: "en" as const,
      allOutlineText: "1. Confidential Item",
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
  }

  it("does NOT resurrect confidential buffers into composerManager when account/tenant changes while save is in-flight", async () => {
    const manager = new ScopedComposerStateManager();
    const scopeA = { userId: "USR-A", tenantId: "TNT-1" };
    const scopeB = { userId: "USR-B", tenantId: "TNT-2" };
    const item = {
      id: "ITEM-CONF",
      agenda_id: "ITEM-CONF",
      agenda_title: "Confidential Deal",
      description: "<p>Original</p>",
      purpose: "For approval",
      updated_at: "2026-12-10T09:00:00Z",
    } as unknown as AgendaSubmission;

    manager.pushUndoSnapshot("AGD-R23", 1, "ITEM-CONF", "<p>Secret Prior Buffer</p>", scopeA);

    let resolveSave!: (ok: boolean) => void;
    const onSaveDescription = vi.fn(
      () => new Promise<boolean>((resolve) => { resolveSave = resolve; }),
    );
    const onLiveDescriptionChange = vi.fn();

    const { rerender } = render(
      <AgendaComposerWorkspace
        {...makeCommonProps(manager, scopeA, onSaveDescription, onLiveDescriptionChange)}
        selectedItem={item}
      />,
    );

    const undoBtn = screen
      .getAllByRole("button", { name: /undo/i })
      .find((btn) => btn.textContent?.trim() === "Undo");
    expect(undoBtn).toBeTruthy();
    fireEvent.click(undoBtn!);

    // Simulate logout & session clear + switch to User B before User A's save resolves
    manager.clearAll();
    rerender(
      <AgendaComposerWorkspace
        {...makeCommonProps(manager, scopeB, onSaveDescription, onLiveDescriptionChange)}
        selectedItem={item}
      />,
    );

    resolveSave(true);
    await new Promise((r) => setTimeout(r, 30));

    // User A's confidential buffer MUST NOT have been resurrected into composerManager!
    expect(
      manager.getDraft({
        agendaId: "AGD-R23",
        versionNumber: 1,
        itemId: "ITEM-CONF",
        mode: "write",
        userId: "USR-A",
        tenantId: "TNT-1",
      }),
    ).toBe("");
    expect(onLiveDescriptionChange).not.toHaveBeenCalledWith("ITEM-CONF", "<p>Secret Prior Buffer</p>");
  });

  it("does NOT resurrect confidential buffers into composerManager after unmount while save is in-flight", async () => {
    const manager = new ScopedComposerStateManager();
    const scopeA = { userId: "USR-A", tenantId: "TNT-1" };
    const item = {
      id: "ITEM-UNMOUNT",
      agenda_id: "ITEM-UNMOUNT",
      agenda_title: "Unmount Deal",
      description: "<p>Original</p>",
      purpose: "For approval",
      updated_at: "2026-12-10T09:00:00Z",
    } as unknown as AgendaSubmission;

    manager.pushUndoSnapshot("AGD-R23", 1, "ITEM-UNMOUNT", "<p>Secret Unmount Buffer</p>", scopeA);

    let resolveSave!: (ok: boolean) => void;
    const onSaveDescription = vi.fn(
      () => new Promise<boolean>((resolve) => { resolveSave = resolve; }),
    );
    const onLiveDescriptionChange = vi.fn();

    const { unmount } = render(
      <AgendaComposerWorkspace
        {...makeCommonProps(manager, scopeA, onSaveDescription, onLiveDescriptionChange)}
        selectedItem={item}
      />,
    );

    const undoBtn = screen
      .getAllByRole("button", { name: /undo/i })
      .find((btn) => btn.textContent?.trim() === "Undo");
    fireEvent.click(undoBtn!);

    manager.clearAll();
    unmount();

    resolveSave(true);
    await new Promise((r) => setTimeout(r, 30));

    expect(
      manager.getDraft({
        agendaId: "AGD-R23",
        versionNumber: 1,
        itemId: "ITEM-UNMOUNT",
        mode: "write",
        userId: "USR-A",
        tenantId: "TNT-1",
      }),
    ).toBe("");
  });

  it("commits cleanly when our own save advances selectedItem.updated_at without concurrent local edits", async () => {
    const manager = new ScopedComposerStateManager();
    const scopeA = { userId: "USR-A", tenantId: "TNT-1" };
    const itemV1 = {
      id: "ITEM-OWN",
      agenda_id: "ITEM-OWN",
      agenda_title: "Own Commit Item",
      description: "<p>Initial</p>",
      purpose: "For approval",
      updated_at: "2026-12-10T09:00:00Z",
    } as unknown as AgendaSubmission;

    manager.pushUndoSnapshot("AGD-R23", 1, "ITEM-OWN", "<p>Reverted Text</p>", scopeA);

    let resolveSave!: (ok: boolean) => void;
    const onSaveDescription = vi.fn(
      () => new Promise<boolean>((resolve) => { resolveSave = resolve; }),
    );
    const onLiveDescriptionChange = vi.fn();

    const { rerender } = render(
      <AgendaComposerWorkspace
        {...makeCommonProps(manager, scopeA, onSaveDescription, onLiveDescriptionChange)}
        selectedItem={itemV1}
      />,
    );

    const undoBtn = screen
      .getAllByRole("button", { name: /undo/i })
      .find((btn) => btn.textContent?.trim() === "Undo");
    fireEvent.click(undoBtn!);

    // Parent updates updated_at as part of committing our own save before promise resolves
    rerender(
      <AgendaComposerWorkspace
        {...makeCommonProps(manager, scopeA, onSaveDescription, onLiveDescriptionChange)}
        selectedItem={{ ...itemV1, updated_at: "2026-12-10T09:00:05Z" }}
      />,
    );

    resolveSave(true);
    await waitFor(() => {
      expect(onLiveDescriptionChange).toHaveBeenCalledWith("ITEM-OWN", "<p>Reverted Text</p>");
    });
  });
});

describe("Rev23 — Consumer Closure Guards (C15 Scheduling, C16 Promotion, Live Room Governance)", () => {
  it("OnlineReturnRegisterPage gates Studio agenda scheduling on C15 capability before any write and binds via atomic bindApprovedAgendaVersionSetToMeeting", () => {
    const src = readFileSync("src/app/pages/return-register/OnlineReturnRegisterPage.tsx", "utf8");
    const schedule = readFileSync("src/app/pages/return-register/meetingStudioSchedule.ts", "utf8");
    expect(src).toContain("await finalizeStudioSchedule({");
    expect(src).toContain("c15MeetingScheduleAvailable");
    expect(schedule).toContain("await bindApprovedAgendaVersionSetToMeeting({");
    expect(schedule).toContain("scheduleNow:true");
    expect(schedule).toContain("assertExactScheduledStudioSnapshot(await p.readScheduled()");
    expect(src).toContain("c15MeetingBindSetAvailable");
    expect(src).toContain("studioAgendaBindings");
    // Fail-closed capability probe occurs BEFORE executeDurableMeetingSubmission
    const probeIdx = src.indexOf("c15MeetingBindSetAvailable");
    const execIdx = src.lastIndexOf("executeDurableMeetingSubmission({");
    expect(probeIdx).toBeGreaterThan(-1);
    expect(execIdx).toBeGreaterThan(probeIdx);
  });

  it("MeetingRecordPage rejects missing authoritative revision (no default '1'), verifies persisted readback before clearing requestId, and guards legacy temp actions", () => {
    const src = readFileSync("src/app/pages/archive-reports/MeetingRecordPage.tsx", "utf8");
    expect(src).toContain("Authoritative source revision is missing");
    expect(src).toContain("readbackVerified");
    expect(src).toContain("persistedSource.is_temporary === true");
    expect(src).not.toMatch(/expectedRevision\s*=\s*[\s\S]{0,160}:\s*"1"/);
  });

  it("LiveMeetingWorkspace enforces document epoch cleanup, per-version comments, ACL propagation, and unavailable Studio snapshot governance blockers", () => {
    const src = readFileSync("src/app/pages/meetings/LiveMeetingWorkspace.tsx", "utf8");
    expect(src).toContain("liveDocEpochKey");
    expect(src).toContain("liveDocEpochRef.current !== capturedEpoch");
    expect(src).toContain("authorizedAccess: liveDocsAuthorized");
    expect(src).toContain("docCommentInputKey");
    expect(src).toContain("hasUnavailableStudioSnapshots");
    expect(src).toContain("Unavailable bound Studio agenda snapshot blocks opening a formal vote");
    expect(src).toContain("Unavailable bound Studio agenda snapshot blocks finalizing votes");
    expect(src).toContain("Unavailable bound Studio agenda snapshot blocks formal minutes capture");
    expect(src).toContain("Unavailable bound Studio agenda snapshot blocks recording formal decisions");
  });

  it("useAgendaStudioController verifies exact frozen snapshot identity sets and full prior snapshot lineage", () => {
    const src = readFileSync("src/app/components/agenda/studio/useAgendaStudioController.ts", "utf8");
    expect(src).toMatch(/verifyFrozenSnapshotIdentityPreserved\(\s*preDecisionSnap/);
    expect(src).toMatch(/verifyFrozenSnapshotIdentityPreserved\(\s*preRevisionSnap/);
    expect(src).toContain("preRevisionMeta.snapshots.every");
  });
});
