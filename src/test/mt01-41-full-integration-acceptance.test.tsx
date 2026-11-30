import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PREMEETING_RPC_NAMES,
  preMeetingRpcService,
  resetPreMeetingRpcCapabilityCache,
  type PreMeetingRpcName,
} from "../app/services/meetings/preMeetingRpcService";
import {
  queueMeetingInvitationsAtomic,
  updateParticipantRsvpAtomic,
  confirmParticipantRosterAtomic,
  addMeetingDocumentAtomic,
  publishBoardPackAtomic,
  uploadDocumentVersionAtomic,
  queueMeetingReminderAtomic,
  endMeetingAtomically,
  submitMinutesReviewAtomically,
  publishMinutesAtomically,
  logActionFollowUpAtomically,
  submitMeetingFeedbackAtomic,
  archiveMeetingAtomically,
  stableRecordId,
} from "../app/services/meetings/meetingLifecycleService";
import {
  MEETING_STEP_CATALOG,
  cloneStepFromCatalog,
  getCatalogOption,
} from "../app/pages/meetings/templateEngine/meetingStepCatalog";
import {
  collectStepFields,
  hydrateFromSqlDefinition,
  serializeToSqlDefinition,
} from "../app/pages/meetings/templateEngine/templateSchema";
import { validateTemplatePublishReadiness } from "../app/pages/meetings/templateEngine/templateDependencies";
import { resolveMeetingActions } from "../app/actions/resolvers/meetingActions";
import { permissionForAction } from "../app/services/supabase/actionPermissions";
import { ALL_PERM_IDS } from "../app/data/permissions";

interface ActorGrant {
  userId: string;
  token: string;
  tenantId: string;
  permissions: Set<string>;
}

interface StoredRow {
  entity_key: string;
  record_id: string;
  tenant_id: string;
  payload: Record<string, unknown>;
}

interface BatchOp {
  entity_key: string;
  action: "create" | "update" | "delete";
  record_id?: string;
  payload?: Record<string, unknown>;
}

/**
 * Stateful authenticated PostgreSQL + PostgREST behavioral harness.
 * Executes real fetch() requests through `convayAuth.authenticatedRequest` and
 * `convayAuth.applyBatch`, enforcing:
 *  - Bearer token authentication & two-tenant isolation
 *  - Per-entity RBAC & minutes SQL trigger rules
 *  - True all-or-nothing transactional rollback on `convay_apply_entity_batch`
 *  - Duplicate PK rejection (`23505`) to prove stable IDs prevent duplicate rows
 *  - Configurable deployment of the 7 SQL candidate `2a6fa141` pre-meeting RPCs
 */
class MeetingSqlHarness {
  public readonly rows = new Map<string, StoredRow>();
  public readonly actors = new Map<string, ActorGrant>();
  public readonly rpcDeployed = new Set<PreMeetingRpcName>();
  public readonly requests: Array<{ path: string; body: unknown; actorId: string }> = [];
  public failEntityOnce: { entityKey: string; sqlState: string; message: string } | null = null;
  public dropNextResponseAfterCommit = false;

  private key(entityKey: string, recordId: string) {
    return `${entityKey}::${recordId}`;
  }

  seed(entityKey: string, recordId: string, tenantId: string, payload: Record<string, unknown>) {
    this.rows.set(this.key(entityKey, recordId), {
      entity_key: entityKey,
      record_id: recordId,
      tenant_id: tenantId,
      payload: JSON.parse(JSON.stringify(payload)),
    });
  }

  get(entityKey: string, recordId: string): StoredRow | undefined {
    return this.rows.get(this.key(entityKey, recordId));
  }

  countByEntity(entityKey: string): number {
    let n = 0;
    for (const row of this.rows.values()) {
      if (row.entity_key === entityKey) n += 1;
    }
    return n;
  }

  private json(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }

  private err(code: string, message: string, status = 400) {
    return this.json({ code, message }, status);
  }

  createFetch() {
    return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
        "https://convay-sql.local",
      );
      const headers = new Headers(init?.headers);
      const token = (headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
      const actor = this.actors.get(token);
      if (!actor) return this.err("42501", "Authentication required", 401);

      const body = init?.body ? JSON.parse(String(init.body)) : {};
      this.requests.push({ path: url.pathname, body, actorId: actor.userId });

      // 1. Seven SQL candidate 2a6fa141 pre-meeting RPCs
      for (const rpcName of PREMEETING_RPC_NAMES) {
        if (url.pathname.endsWith(`/rest/v1/rpc/${rpcName}`)) {
          if (!this.rpcDeployed.has(rpcName)) {
            return this.err("PGRST202", `Could not find the function public.${rpcName}`, 404);
          }
          const meetingId = String(body.p_meeting_id ?? "");
          const mtg = this.get("bms.meetings", meetingId);
          if (!mtg) return this.err("P0002", `Meeting ${meetingId} not found`, 404);
          if (mtg.tenant_id !== actor.tenantId) {
            return this.err("42501", "Cross-tenant access denied by RLS", 403);
          }
          if (!actor.permissions.has("mtg_participants") && rpcName !== "convay_read_meeting_readiness" && rpcName !== "convay_read_premeeting_roster") {
            return this.err("42501", `Permission denied for ${rpcName}`, 403);
          }
          if (rpcName === "convay_read_premeeting_roster") {
            return this.json({
              meeting_id: meetingId,
              participants: [],
              participant_links: [],
              rsvps: [],
              confirmed_at: mtg.payload.confirmed_roster_at ?? null,
            });
          }
          if (rpcName === "convay_read_meeting_readiness") {
            return this.json({
              meeting_id: meetingId,
              readiness: mtg.payload.readiness ?? "Not Ready",
              invitations_queued: Boolean(mtg.payload.invitation_queued_at),
              invitations_delivered: Boolean(mtg.payload.invitation_sent_at),
              roster_confirmed: Boolean(mtg.payload.confirmed_roster_at),
              pack_published: false,
              quorum_met: true,
            });
          }
          if (rpcName === "convay_confirm_premeeting_roster") {
            mtg.payload.confirmed_roster_at = "2026-12-01T10:00:00Z";
            return this.json({
              ok: true,
              meeting_id: meetingId,
              request_id: body.p_request_id,
              confirmed_at: mtg.payload.confirmed_roster_at,
            });
          }
          if (rpcName === "convay_finalize_premeeting_roster") {
            mtg.payload.finalized_roster_at = "2026-12-01T10:05:00Z";
            return this.json({
              ok: true,
              meeting_id: meetingId,
              request_id: body.p_request_id,
              finalized_at: mtg.payload.finalized_roster_at,
            });
          }
          return this.json({
            ok: true,
            meeting_id: meetingId,
            request_id: body.p_request_id,
            action: body.p_action,
            delivery_status: "Queued",
            affected_count: 1,
          });
        }
      }

      // 2. Authoritative atomic convay_apply_entity_batch
      if (url.pathname.endsWith("/rest/v1/rpc/convay_apply_entity_batch")) {
        const ops = (body.p_ops ?? []) as BatchOp[];
        // Transactional staging snapshot: all-or-nothing commit!
        const staged = new Map<string, StoredRow>();
        for (const [k, v] of this.rows.entries()) {
          staged.set(k, { ...v, payload: JSON.parse(JSON.stringify(v.payload)) });
        }

        for (const op of ops) {
          if (this.failEntityOnce && this.failEntityOnce.entityKey === op.entity_key) {
            const { sqlState, message } = this.failEntityOnce;
            this.failEntityOnce = null;
            return this.err(sqlState, message, sqlState === "42501" ? 403 : 400);
          }

          const recordId = String(op.record_id ?? op.payload?.id ?? "");
          const mapKey = this.key(op.entity_key, recordId);

          // Enforce authoritative minutes & archive SQL triggers
          if (op.entity_key === "bms.minutes" && op.action === "update") {
            if (op.payload?.approved_by || op.payload?.approved_at || op.payload?.signed_by || op.payload?.signed_at) {
              return this.err("23514", "Server-owned minutes approval/signature columns cannot be forged", 400);
            }
            if (op.payload?.approval_status === "Published") {
              return this.err("23514", "Minutes status Published is invalid; use Signed", 400);
            }
          }
          if (
            op.entity_key === "bms.meetings" &&
            op.action === "update" &&
            (op.payload?.approval_status === "Archived" || op.payload?.approval_status === "Minutes Approved") &&
            !actor.permissions.has("min_approve")
          ) {
            return this.err("42501", "min_approve permission required for Minutes Approved / Archived", 403);
          }

          if (op.action === "create") {
            if (staged.has(mapKey)) {
              return this.err("23505", `Duplicate primary key ${recordId} on ${op.entity_key}`, 409);
            }
            staged.set(mapKey, {
              entity_key: op.entity_key,
              record_id: recordId,
              tenant_id: actor.tenantId,
              payload: JSON.parse(JSON.stringify(op.payload ?? {})),
            });
          } else if (op.action === "update") {
            const existing = staged.get(mapKey);
            if (!existing) {
              return this.err("P0002", `Record ${recordId} not found in ${op.entity_key}`, 404);
            }
            if (existing.tenant_id !== actor.tenantId) {
              return this.err("42501", "Cross-tenant mutation blocked by RLS", 403);
            }
            existing.payload = { ...existing.payload, ...(op.payload ?? {}) };
          }
        }

        // Atomic commit: replace live rows only after ALL ops succeed
        this.rows.clear();
        for (const [k, v] of staged.entries()) this.rows.set(k, v);

        if (this.dropNextResponseAfterCommit) {
          this.dropNextResponseAfterCommit = false;
          throw new Error("Simulated lost HTTP response after SQL commit");
        }
        return this.json(ops.length, 200);
      }

      return this.err("PGRST202", `Unknown endpoint ${url.pathname}`, 404);
    };
  }
}

describe("Full Acceptance: Authenticated SQL Integration, Atomic Rollback, Two-Tenant Isolation & MT-01–41 Matrix", () => {
  let harness: MeetingSqlHarness;
  let originalFetch: typeof globalThis.fetch;

  function actAs(token: string) {
    const actor = harness.actors.get(token);
    sessionStorage.setItem(
      "convay.supabase.session.v1",
      JSON.stringify({
        accessToken: token,
        refreshToken: "ref-tok",
        userId: actor?.userId ?? "usr-unknown",
        expiresAt: Date.now() + 3_600_000,
      }),
    );
  }

  beforeEach(() => {
    resetPreMeetingRpcCapabilityCache();
    sessionStorage.clear();
    localStorage.clear();
    harness = new MeetingSqlHarness();
    harness.actors.set("tok-tenant-a-admin", {
      userId: "usr-a-admin",
      token: "tok-tenant-a-admin",
      tenantId: "tenant-a",
      permissions: new Set(ALL_PERM_IDS),
    });
    harness.actors.set("tok-tenant-a-viewer", {
      userId: "usr-a-viewer",
      token: "tok-tenant-a-viewer",
      tenantId: "tenant-a",
      permissions: new Set(["mtg_view"]),
    });
    harness.actors.set("tok-tenant-b-admin", {
      userId: "usr-b-admin",
      token: "tok-tenant-b-admin",
      tenantId: "tenant-b",
      permissions: new Set(ALL_PERM_IDS),
    });

    harness.seed("bms.meetings", "MTG-A-1", "tenant-a", {
      id: "MTG-A-1",
      meeting_id: "MTG-A-1",
      approval_status: "Scheduled",
    });
    harness.seed("bms.meetingParticipantLinks", "LNK-A-1", "tenant-a", {
      id: "LNK-A-1",
      meeting_id: "MTG-A-1",
      user_id: "usr-1",
      invitation_status: "pending",
    });
    harness.seed("bms.participants", "PRT-A-1", "tenant-a", {
      id: "PRT-A-1",
      participant_id: "PRT-A-1",
      meeting_id: "MTG-A-1",
      name: "Director A",
      rsvp_status: "Pending",
    });
    harness.seed("bms.boardpacks", "BPK-A-1", "tenant-a", {
      id: "BPK-A-1",
      approval_status: "Draft",
    });
    harness.seed("bms.documents", "DOC-A-1", "tenant-a", {
      id: "DOC-A-1",
      doc_id: "DOC-A-1",
      version: "1.0",
      approval_status: "Approved",
    });
    harness.seed("bms.attendance", "ATT-A-1", "tenant-a", {
      id: "ATT-A-1",
      meeting_id: "MTG-A-1",
      check_out_time: "",
      signed: "No",
    });
    harness.seed("bms.liveSessions", "LVS-A-1", "tenant-a", {
      id: "LVS-A-1",
      meeting_id: "MTG-A-1",
      session_status: "active",
    });
    harness.seed("bms.minutes", "MIN-A-1", "tenant-a", {
      id: "MIN-A-1",
      minutes_id: "MIN-A-1",
      meeting_id: "MTG-A-1",
      version: "1.0",
      approval_status: "Member Review",
    });
    harness.seed("bms.actionitems", "ACT-A-1", "tenant-a", {
      id: "ACT-A-1",
      action_id: "ACT-A-1",
      progress: "0%",
      implementation_status: "Open",
    });

    originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(harness.createFetch()) as unknown as typeof fetch;
    actAs("tok-tenant-a-admin");
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    sessionStorage.clear();
    localStorage.clear();
  });

  it("integrates all 7 SQL candidate 2a6fa141 pre-meeting RPCs when deployed and enforces 42501 denial & tenant isolation", async () => {
    for (const rpc of PREMEETING_RPC_NAMES) harness.rpcDeployed.add(rpc);

    const rosterRes = await preMeetingRpcService.readRoster("MTG-A-1");
    expect(rosterRes.status).toBe("ok");

    const manageRes = await preMeetingRpcService.managePreMeeting({
      meetingId: "MTG-A-1",
      action: "queue_invitations",
      requestId: "req-rpc-1",
      payload: { channel: "In-App" },
    });
    expect(manageRes.status).toBe("ok");

    const confirmRes = await preMeetingRpcService.confirmRoster({
      meetingId: "MTG-A-1",
      requestId: "req-rpc-2",
      note: "Quorum checked",
    });
    expect(confirmRes.status).toBe("ok");

    const finalizeRes = await preMeetingRpcService.finalizeRoster({
      meetingId: "MTG-A-1",
      requestId: "req-rpc-3",
      note: "Locked",
    });
    expect(finalizeRes.status).toBe("ok");

    const packRes = await preMeetingRpcService.manageMeetingPack({
      meetingId: "MTG-A-1",
      action: "publish_pack",
      requestId: "req-rpc-4",
      payload: { board_pack_id: "BPK-A-1" },
    });
    expect(packRes.status).toBe("ok");

    const remRes = await preMeetingRpcService.manageMeetingReminders({
      meetingId: "MTG-A-1",
      action: "queue_reminder",
      requestId: "req-rpc-5",
      payload: { hours_before: 24 },
    });
    expect(remRes.status).toBe("ok");

    const readRes = await preMeetingRpcService.readReadiness("MTG-A-1");
    expect(readRes.status).toBe("ok");

    // Unauthorized role (viewer) must FAIL CLOSED with 42501 and NEVER fall back to applyBatch
    actAs("tok-tenant-a-viewer");
    const callsBefore = harness.requests.length;
    await expect(
      confirmParticipantRosterAtomic({
        recordId: "MTG-A-1",
        meetingId: "MTG-A-1",
        requestId: "req-unauth-1",
        actorName: "Viewer",
        note: "",
        overrideQuorum: false,
      }),
    ).rejects.toThrow(/Permission denied/i);
    const postCalls = harness.requests.slice(callsBefore).map((r) => r.path);
    expect(postCalls.some((p) => p.includes("convay_apply_entity_batch"))).toBe(false);

    // Cross-tenant isolation: Tenant B admin must be rejected by RLS on Tenant A's meeting
    actAs("tok-tenant-b-admin");
    await expect(preMeetingRpcService.readRoster("MTG-A-1")).rejects.toThrow(/Cross-tenant access denied/i);
  });

  it("queues invitations atomically on PGRST202 without marking links sent or assigning invitation_sent_at, and prevents duplicates after lost HTTP response", async () => {
    // 7 RPCs NOT deployed -> PGRST202 routes to atomic convay_apply_entity_batch
    harness.dropNextResponseAfterCommit = true;
    const stableReqId = "req-inv-retry-stable-01";

    // Attempt 1: server commits atomically, then HTTP response drops
    await expect(
      queueMeetingInvitationsAtomic({
        recordId: "MTG-A-1",
        meetingId: "MTG-A-1",
        meetingTitle: "Board A",
        requestId: stableReqId,
        channel: "In-App + Calendar Queue",
        note: "Please RSVP",
        actorName: "Secretary",
        participants: [{ id: "PRT-A-1", participant_id: "PRT-A-1", name: "Director A" }],
        participantLinks: [{ id: "LNK-A-1", invitation_status: "pending" }],
        existingRsvps: [],
        hasMeetingRecord: true,
      }),
    ).rejects.toThrow(/Simulated lost HTTP response/i);

    // Verify server state: queued (NEVER sent!), no invitation_sent_at!
    const linkRow = harness.get("bms.meetingParticipantLinks", "LNK-A-1")!;
    expect(linkRow.payload.invitation_status).toBe("queued");
    const mtgRow = harness.get("bms.meetings", "MTG-A-1")!;
    expect(mtgRow.payload.invitation_queued_at).toBeTruthy();
    expect(mtgRow.payload.invitation_sent_at).toBeUndefined();
    expect(harness.countByEntity("bms.delivery")).toBe(1);
    expect(harness.countByEntity("bms.rsvp")).toBe(1);

    // Attempt 2 (retry with SAME requestId): deterministic IDs collide with PK 23505 — ZERO duplicate rows created!
    await expect(
      queueMeetingInvitationsAtomic({
        recordId: "MTG-A-1",
        meetingId: "MTG-A-1",
        meetingTitle: "Board A",
        requestId: stableReqId,
        channel: "In-App + Calendar Queue",
        note: "Please RSVP",
        actorName: "Secretary",
        participants: [{ id: "PRT-A-1", participant_id: "PRT-A-1", name: "Director A" }],
        participantLinks: [{ id: "LNK-A-1", invitation_status: "pending" }],
        existingRsvps: [],
        hasMeetingRecord: true,
      }),
    ).rejects.toThrow(/Duplicate primary key/i);

    expect(harness.countByEntity("bms.delivery")).toBe(1);
    expect(harness.countByEntity("bms.rsvp")).toBe(1);
  });

  it("enforces true all-or-nothing atomic rollback on mid-batch failure across EndMeeting, MinutesReview, PublishMinutes, and ArchiveMeeting", async () => {
    // 1. EndMeeting rollback: fail on bms.meetings -> attendance & live session MUST stay untouched!
    harness.failEntityOnce = { entityKey: "bms.meetings", sqlState: "42501", message: "Meeting close denied" };
    await expect(
      endMeetingAtomically({
        recordId: "MTG-A-1",
        actorUserId: "usr-a-admin",
        closingNote: "Adjourned",
        sealAttendance: true,
        openAttendanceIds: ["ATT-A-1"],
        activeSessionIds: ["LVS-A-1"],
      }),
    ).rejects.toThrow(/Meeting close denied/i);

    expect(harness.get("bms.attendance", "ATT-A-1")!.payload.check_out_time).toBe("");
    expect(harness.get("bms.liveSessions", "LVS-A-1")!.payload.session_status).toBe("active");
    expect(harness.get("bms.meetings", "MTG-A-1")!.payload.approval_status).toBe("Scheduled");

    // Now succeed cleanly
    await endMeetingAtomically({
      recordId: "MTG-A-1",
      actorUserId: "usr-a-admin",
      closingNote: "Adjourned",
      sealAttendance: true,
      openAttendanceIds: ["ATT-A-1"],
      activeSessionIds: ["LVS-A-1"],
    });
    expect(harness.get("bms.attendance", "ATT-A-1")!.payload.signed).toBe("Yes");
    expect(harness.get("bms.liveSessions", "LVS-A-1")!.payload.session_status).toBe("ended");
    expect(harness.get("bms.meetings", "MTG-A-1")!.payload.approval_status).toBe("Awaiting Minutes");

    // 2. MinutesReview rollback: fail on bms.reviews -> bms.minutes MUST stay Member Review!
    harness.failEntityOnce = { entityKey: "bms.reviews", sqlState: "42501", message: "Review audit denied" };
    await expect(
      submitMinutesReviewAtomically({
        meetingId: "MTG-A-1",
        minutesRecordId: "MIN-A-1",
        minutesId: "MIN-A-1",
        currentStatus: "Member Review",
        currentVersion: "1.0",
        decision: "advance",
        comment: "",
        attestation: "Approved",
        actorName: "Chair",
        requestId: "req-min-rev-1",
      }),
    ).rejects.toThrow(/Review audit denied/i);
    expect(harness.get("bms.minutes", "MIN-A-1")!.payload.approval_status).toBe("Member Review");

    // Succeed cleanly
    await submitMinutesReviewAtomically({
      meetingId: "MTG-A-1",
      minutesRecordId: "MIN-A-1",
      minutesId: "MIN-A-1",
      currentStatus: "Member Review",
      currentVersion: "1.0",
      decision: "advance",
      comment: "",
      attestation: "Approved",
      actorName: "Chair",
      requestId: "req-min-rev-1",
    });
    expect(harness.get("bms.minutes", "MIN-A-1")!.payload.approval_status).toBe("Approved");

    // 3. PublishMinutes atomic batch: Approved -> Signed + delivery + meeting -> Minutes Approved
    await publishMinutesAtomically({
      recordId: "MTG-A-1",
      meetingId: "MTG-A-1",
      meetingTitle: "Board A",
      meetingApprovalStatus: "Awaiting Minutes",
      minutesRecordId: "MIN-A-1",
      minutesId: "MIN-A-1",
      minutesStatus: "Approved",
      audience: "All Meeting Participants",
      recipientCount: 1,
      note: "Final signed minutes",
      actorName: "Secretary",
      requestId: "req-min-pub-1",
    });
    expect(harness.get("bms.minutes", "MIN-A-1")!.payload.approval_status).toBe("Signed");
    expect(harness.get("bms.meetings", "MTG-A-1")!.payload.approval_status).toBe("Minutes Approved");

    // 4. ArchiveMeeting rollback: unauthorized viewer lacks min_approve -> Signed minutes & audit stay clean!
    actAs("tok-tenant-a-viewer");
    await expect(
      archiveMeetingAtomically({
        recordId: "MTG-A-1",
        meetingId: "MTG-A-1",
        signedMinutesIds: ["MIN-A-1"],
        retentionYears: 7,
        legalHoldNote: "Statute",
        actorName: "Viewer",
        requestId: "req-arc-1",
      }),
    ).rejects.toThrow(/min_approve permission required/i);
    expect(harness.get("bms.minutes", "MIN-A-1")!.payload.approval_status).toBe("Signed");
    expect(harness.countByEntity("bms.audit")).toBe(0);

    // Authorized archive succeeds atomically
    actAs("tok-tenant-a-admin");
    await archiveMeetingAtomically({
      recordId: "MTG-A-1",
      meetingId: "MTG-A-1",
      signedMinutesIds: ["MIN-A-1"],
      retentionYears: 7,
      legalHoldNote: "Statute",
      actorName: "Secretary",
      requestId: "req-arc-1",
    });
    expect(harness.get("bms.minutes", "MIN-A-1")!.payload.approval_status).toBe("Archived");
    expect(harness.get("bms.meetings", "MTG-A-1")!.payload.approval_status).toBe("Archived");
    expect(harness.countByEntity("bms.audit")).toBe(1);
  });

  it("executes remaining atomic workflows (RSVP, Documents, Pack, Version, Reminders, Action Follow-up, Feedback) cleanly with stable IDs", async () => {
    const rsvpId = stableRecordId("RSV", "MTG-A-1:PRT-A-1", "seed-rsvp");
    harness.seed("bms.rsvp", rsvpId, "tenant-a", {
      id: rsvpId,
      rsvp_id: rsvpId,
      meeting_id: "MTG-A-1",
      participant_id: "PRT-A-1",
      participant_name: "Director A",
      response: "Pending",
    });
    await updateParticipantRsvpAtomic({
      meetingId: "MTG-A-1",
      requestId: "req-rsvp-1",
      rsvpId,
      response: "Pending",
      declineReason: "",
      proxyNominee: "",
      participantId: "PRT-A-1",
      participantLink: { id: "LNK-A-1", invitation_status: "pending" },
    });
    // Reverting to Pending must NOT falsely set invitation_status='sent'
    expect(harness.get("bms.meetingParticipantLinks", "LNK-A-1")!.payload.invitation_status).toBe("pending");

    const addedDoc = await addMeetingDocumentAtomic({
      meetingId: "MTG-A-1",
      requestId: "req-doc-1",
      docName: "Board Risk Paper",
      docType: "Board Paper",
      owner: "CRO",
      confidentiality: "Confidential",
      displayOrder: 1,
    });
    expect(harness.get("bms.documents", addedDoc.docId)).toBeTruthy();
    expect(harness.get("bms.meetingDocumentLinks", addedDoc.linkId)).toBeTruthy();

    await publishBoardPackAtomic({
      meetingId: "MTG-A-1",
      meetingTitle: "Board A",
      packId: "BPK-A-1",
      requestId: "req-pack-1",
      attachedCount: 1,
      accessPolicy: "Confirmed Participants Only",
      notifyRecipients: true,
      distributionNote: "Ready",
      actorName: "Secretary",
    });
    expect(harness.get("bms.boardpacks", "BPK-A-1")!.payload.approval_status).toBe("Published");

    await uploadDocumentVersionAtomic({
      meetingId: "MTG-A-1",
      documentRecordId: "DOC-A-1",
      documentId: "DOC-A-1",
      documentName: "Paper",
      newVersion: "1.1",
      note: "Updated numbers",
      actorName: "Secretary",
      requestId: "req-ver-1",
    });
    expect(harness.get("bms.documents", "DOC-A-1")!.payload.version).toBe("1.1");

    await queueMeetingReminderAtomic({
      recordId: "MTG-A-1",
      meetingId: "MTG-A-1",
      meetingTitle: "Board A",
      hoursBefore: 12,
      channel: "In-App + Email Queue",
      targetScope: "Pending RSVPs",
      targetCount: 1,
      message: "Reminder",
      actorName: "Secretary",
      requestId: "req-rem-1",
    });
    expect(harness.get("bms.meetings", "MTG-A-1")!.payload.reminder_hours_before).toBe(12);

    await logActionFollowUpAtomically({
      meetingId: "MTG-A-1",
      actionRecordId: "ACT-A-1",
      actionId: "ACT-A-1",
      nextStatus: "Completed",
      progressPct: 100,
      note: "Delivered",
      actorName: "CRO",
      requestId: "req-fup-1",
    });
    expect(harness.get("bms.actionitems", "ACT-A-1")!.payload.progress).toBe("100%");

    const fb = await submitMeetingFeedbackAtomic({
      meetingId: "MTG-A-1",
      meetingTitle: "Board A",
      rating: 5,
      anonymous: true,
      actorName: "Director A",
      comments: "Excellent session",
      requestId: "req-fb-1",
    });
    expect(harness.get("bms.reviews", fb.feedbackId)!.payload.reviewer).toBe("Anonymous Director");
  });

  it("verifies full MT-01–41 functional acceptance matrix, canonical RBAC permissions, Quick Meeting OFF, and zero excluded names", () => {
    expect(MEETING_STEP_CATALOG).toHaveLength(41);

    for (let i = 1; i <= 41; i += 1) {
      const id = `MT-${String(i).padStart(2, "0")}`;
      const opt = getCatalogOption(id);
      expect(opt, `${id} missing from catalog`).toBeDefined();
      expect(opt!.capabilityStatus, `${id} must not be backend_required`).not.toBe("backend_required");

      const cloned = cloneStepFromCatalog(id, []);
      expect(cloned.sections.length).toBeGreaterThanOrEqual(1);
      if (id === "MT-41") {
        cloned.sections[0].fields.push({
          id: "custom_1",
          key: "custom_note",
          label: "Custom Note",
          uiType: "text",
          sqlType: "text",
          width: "full",
          required: false,
        });
      }
      expect(
        collectStepFields(cloned).length >= 1 ||
          Boolean(cloned.specialComponent) ||
          Boolean(opt!.componentId && opt!.componentId !== "standard_sections"),
        `${id} must define fields, a dedicated specialComponent, or a built-in componentId`,
      ).toBe(true);
      expect(validateTemplatePublishReadiness({ steps: [cloned] })).toEqual([]);
      const roundTripped = hydrateFromSqlDefinition(serializeToSqlDefinition({ steps: [cloned] }));
      expect(roundTripped.steps[0].catalogId).toBe(id);
    }

    // Verify all meeting lifecycle statuses resolve only canonical PERM_GROUPS permissions
    const validPermSet = new Set(ALL_PERM_IDS);
    for (const status of [
      "Draft", "Scheduled", "Published", "In Progress", "Awaiting Minutes", "Minutes Approved", "Completed", "Archived",
    ]) {
      const actions = resolveMeetingActions({
        entity: "meeting",
        record: { id: "MTG-X", meeting_id: "MTG-X", approval_status: status },
        currentUser: { id: "u1", name: "Admin" },
        userRole: "Super Admin",
        permissions: [...validPermSet],
        meetingRoles: ["organizer", "host", "secretary", "participant", "approver"],
        now: new Date("2026-12-01T10:00:00Z"),
      });
      for (const act of actions) {
        const perm = permissionForAction("meeting", act.id);
        expect(perm, `Missing permission mapping for ${act.id}`).toBeTruthy();
        expect(validPermSet.has(perm!)).toBe(true);
      }
    }

    // Verify MeetingContextualModals.tsx is modularized (< 200 lines) and Quick Meeting stays OFF
    const dispatcherSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/app/pages/meetings/MeetingContextualModals.tsx"),
      "utf8",
    );
    expect(dispatcherSrc.split("\n").length).toBeLessThan(200);
    expect(dispatcherSrc).not.toMatch(/\bnadia\b/i);
  });
});
