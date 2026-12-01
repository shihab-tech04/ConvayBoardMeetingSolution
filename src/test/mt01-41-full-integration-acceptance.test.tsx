import React from "react";
import "@testing-library/jest-dom/vitest";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { store } from "../app/store/store";
import { setCurrentUser } from "../app/store/currentUserSlice";
import {
  ALL_MEETING_RPC_NAMES,
  AUTHORITATIVE_PREMEETING_ACTIONS,
  PREMEETING_RPC_NAMES,
  getPreMeetingRpcAvailability,
  preMeetingRpcService,
  resetPreMeetingRpcCapabilityCache,
  type MeetingRpcName,
} from "../app/services/meetings/preMeetingRpcService";
import {
  acquireDurableActionLease,
  beginDurableActionIntent,
  clearDurableActionIntent,
  markDurableActionFailed,
  readDurableActionIntent,
  releaseDurableActionLease,
  queueMeetingInvitationsAtomic,
  retryMeetingInvitations,
  readPreMeetingInvitations,
  readMyPreMeetingRsvp,
  updateParticipantRsvpAtomic,
  readPreMeetingRoster,
  confirmParticipantRosterAtomic,
  readRosterFinalization,
  reopenParticipantRoster,
  addMeetingDocumentAtomic,
  publishBoardPackAtomic,
  readBoardPackManifest,
  recordBoardPackReceipt,
  acknowledgeBoardPack,
  readBoardPackAcknowledgements,
  uploadDocumentVersionAtomic,
  queueMeetingReminderAtomic,
  readMeetingReminders,
  retryMeetingReminder,
  readMeetingReadiness,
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
import { useIdempotentModalAction } from "../app/pages/meetings/modals/modalShared";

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
  revision: number;
  payload: Record<string, unknown>;
}

interface BatchOp {
  entity_key: string;
  action: "create" | "update" | "delete";
  record_id?: string;
  payload?: Record<string, unknown>;
}

const EXACT_RPC_SIGNATURES: Record<MeetingRpcName, readonly string[]> = {
  convay_read_premeeting_roster: ["p_record_id", "p_tenant_id"],
  convay_premeeting_manage: ["p_action", "p_payload", "p_record_id", "p_request_id", "p_tenant_id"],
  convay_confirm_premeeting_roster: [
    "p_expected_revision",
    "p_expected_roster_hash",
    "p_record_id",
    "p_request_id",
    "p_tenant_id",
    "p_write",
  ],
  convay_finalize_premeeting_roster: [
    "p_action",
    "p_confirmation_id",
    "p_expected_revision",
    "p_reason",
    "p_record_id",
    "p_request_id",
    "p_tenant_id",
  ],
  convay_manage_meeting_pack: ["p_action", "p_pack_id", "p_payload", "p_request_id", "p_tenant_id"],
  convay_manage_meeting_reminders: [
    "p_action",
    "p_payload",
    "p_record_id",
    "p_request_id",
    "p_tenant_id",
  ],
  convay_read_meeting_readiness: ["p_record_id", "p_tenant_id"],
  convay_commit_minutes_review: [
    "p_comment",
    "p_decision",
    "p_expected_revision",
    "p_minutes_id",
    "p_record_id",
    "p_request_id",
    "p_tenant_id",
  ],
  convay_commit_lifecycle_action: [
    "p_action",
    "p_expected_revision",
    "p_payload",
    "p_record_id",
    "p_request_id",
    "p_tenant_id",
  ],
};

/**
 * Exact-Contract Authenticated PostgreSQL + PostgREST Behavioral Harness (SQL candidate 627d6d3d).
 *
 * Exercises unmocked `convayAuth.authenticatedRequest` and `convayAuth.applyBatch`
 * against real `fetch()` calls, enforcing:
 *  - Exact parameter names and payload schemas for all 9 SQL candidate `627d6d3d` RPCs
 *  - Authoritative `p_action` and `p_decision` whitelists
 *  - Bearer authentication, per-entity RBAC (`42501`), and two-tenant RLS isolation
 *  - Optimistic concurrency (`p_expected_revision`, `p_expected_roster_hash`, `meeting_revision`, `rsvp_revision`)
 *  - Direct client rejection (`42501`) on `bms.audit`, `bms.delivery`, and `bms.progress` in `convay_apply_entity_batch`
 *  - True all-or-nothing transactional rollback and committed command ledger receipts
 */
class MeetingSqlHarness {
  public readonly rows = new Map<string, StoredRow>();
  public readonly actors = new Map<string, ActorGrant>();
  public readonly rpcDeployed = new Set<MeetingRpcName>();
  public readonly requests: Array<{ path: string; body: Record<string, unknown>; actorId: string }> = [];
  public readonly seenRequestIds = new Map<string, Record<string, unknown>>();
  public failEntityOnce: { entityKey: string; sqlState: string; message: string } | null = null;
  public dropNextResponseAfterCommit = false;
  public simulateSignatureMismatchFor: MeetingRpcName | null = null;

  private key(entityKey: string, recordId: string) {
    return `${entityKey}::${recordId}`;
  }

  seed(
    entityKey: string,
    recordId: string,
    tenantId: string,
    payload: Record<string, unknown>,
    revision = 1,
  ) {
    this.rows.set(this.key(entityKey, recordId), {
      entity_key: entityKey,
      record_id: recordId,
      tenant_id: tenantId,
      revision,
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

  private err(code: string, message: string, status = 400, extra?: Record<string, unknown>) {
    return this.json({ code, message, ...(extra ?? {}) }, status);
  }

  private verifyExactSignature(rpcName: MeetingRpcName, body: Record<string, unknown>): Response | null {
    const expected = EXACT_RPC_SIGNATURES[rpcName];
    const actual = Object.keys(body).sort();
    if (
      this.simulateSignatureMismatchFor === rpcName ||
      actual.length !== expected.length ||
      actual.some((k, idx) => k !== expected[idx])
    ) {
      return this.err(
        "PGRST202",
        `Searched for the function public.${rpcName} with parameters ${actual.join(", ")} in the schema cache, but no matches were found in the schema cache.`,
        404,
        {
          hint: `Perhaps you meant to call the function public.${rpcName}(${expected.join(", ")})`,
        },
      );
    }
    return null;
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

      const method = (init?.method || "GET").toUpperCase();
      const body = (init?.body ? JSON.parse(String(init.body)) : {}) as Record<string, unknown>;
      this.requests.push({ path: url.pathname, body, actorId: actor.userId });

      // 0. PostgREST GET /rest/v1/convay_entity_records for authoritative revision & tenant metadata readback
      if (method === "GET" && url.pathname.endsWith("/rest/v1/convay_entity_records")) {
        const entityEq = (url.searchParams.get("entity_key") || "").replace(/^eq\./, "");
        const recordEq = (url.searchParams.get("record_id") || "").replace(/^eq\./, "");
        const tenantEq = (url.searchParams.get("tenant_id") || "").replace(/^eq\./, "");
        if (tenantEq && tenantEq !== actor.tenantId) {
          return this.json([]);
        }
        const row = this.get(entityEq, recordEq);
        if (!row || row.tenant_id !== actor.tenantId) {
          return this.json([]);
        }
        return this.json([
          {
            record_id: row.record_id,
            revision: row.revision,
            tenant_id: row.tenant_id,
            payload: row.payload,
          },
        ]);
      }

      // 1. Nine SQL candidate 627d6d3d RPCs with exact signature and payload contract validation
      for (const rpcName of ALL_MEETING_RPC_NAMES) {
        if (!url.pathname.endsWith(`/rest/v1/rpc/${rpcName}`)) continue;

        if (this.simulateSignatureMismatchFor === rpcName) {
          return this.verifyExactSignature(rpcName, body)!;
        }
        if (!this.rpcDeployed.has(rpcName)) {
          return this.err("PGRST202", `Could not find the function public.${rpcName} in the schema cache`, 404);
        }
        const sigErr = this.verifyExactSignature(rpcName, body);
        if (sigErr) return sigErr;

        const reqTenant = body.p_tenant_id === null ? null : String(body.p_tenant_id ?? "");
        if (reqTenant !== null && reqTenant !== actor.tenantId) {
          return this.err("42501", "Cross-tenant access denied by RLS", 403);
        }

        // Pack RPC uses p_pack_id
        if (rpcName === "convay_manage_meeting_pack") {
          const action = String(body.p_action ?? "");
          if (!(AUTHORITATIVE_PREMEETING_ACTIONS.meetingPack as readonly string[]).includes(action)) {
            return this.err("22023", `Unsupported action ${action} for convay_manage_meeting_pack`, 400);
          }
          const packId = String(body.p_pack_id ?? "");
          const pack = this.get("bms.boardpacks", packId);
          if (!pack) return this.err("P0002", `Board pack ${packId} not found`, 404);
          if (pack.tenant_id !== actor.tenantId) {
            return this.err("42501", "Cross-tenant board pack access denied by RLS", 403);
          }
          if (action === "freeze" && !actor.permissions.has("pack_publish")) {
            return this.err("42501", "Permission denied for pack freeze", 403);
          }
          if (action === "freeze") {
            const payload = (body.p_payload ?? {}) as Record<string, unknown>;
            for (const k of Object.keys(payload)) {
              if (k !== "expected_revision" && k !== "review_deadline") {
                return this.err("22023", `Unsupported freeze payload key ${k}`, 400);
              }
            }
            if (typeof payload.expected_revision !== "number") {
              return this.err("22023", "expected_revision is required for pack freeze", 400);
            }
            if (Number(payload.expected_revision) !== pack.revision) {
              return this.err("40001", "Stale board pack revision", 409);
            }
            pack.payload.approval_status = "Published";
            pack.payload.frozen = true;
            pack.revision += 1;
            return this.json({
              packId,
              freezeId: `FRZ-${packId}-${pack.revision}`,
              frozenRevision: pack.revision,
              approvalStatus: "Published",
            });
          }
          if (action === "manifest") {
            return this.json({
              ok: true,
              tenant_id: actor.tenantId,
              pack_id: packId,
              action,
              items: [{ document_id: "DOC-A-1", version: "1.0" }],
            });
          }
          if (action === "receipt") {
            return this.json({
              ok: true,
              tenant_id: actor.tenantId,
              pack_id: packId,
              request_id: body.p_request_id,
              action,
            });
          }
          if (action === "ack") {
            const acks = Array.isArray(pack.payload._acks) ? (pack.payload._acks as unknown[]) : [];
            acks.push({ actor: actor.userId, request_id: body.p_request_id });
            pack.payload._acks = acks;
            return this.json({
              ok: true,
              tenant_id: actor.tenantId,
              pack_id: packId,
              request_id: body.p_request_id,
              action,
            });
          }
          return this.json({
            ok: true,
            tenant_id: actor.tenantId,
            pack_id: packId,
            action,
            acknowledgements: Array.isArray(pack.payload._acks) ? pack.payload._acks : [],
          });
        }

        const recordId = String(body.p_record_id ?? "");
        const mtg = this.get("bms.meetings", recordId);
        if (!mtg) return this.err("P0002", `Meeting ${recordId} not found`, 404);
        if (mtg.tenant_id !== actor.tenantId) {
          return this.err("42501", "Cross-tenant access denied by RLS", 403);
        }

        if (rpcName === "convay_read_premeeting_roster") {
          return this.json({
            tenant_id: actor.tenantId,
            record_id: recordId,
            revision: mtg.revision,
            meeting_revision: mtg.revision,
            roster_hash: String(mtg.payload.roster_hash ?? "hash-v1"),
            confirmation_id: mtg.payload.confirmation_id ?? null,
            confirmed_at: mtg.payload.confirmed_roster_at ?? null,
            finalized_at: mtg.payload.finalized_roster_at ?? null,
            participants: [
              {
                user_id: "user-sec-a",
                participant_id: "P1",
                link_id: "L1",
                link_revision: 1,
                rsvp_id: "RSV-1",
                rsvp_revision: Number(mtg.payload._rsvp_revision ?? 1),
                response: mtg.payload._my_rsvp ?? "Pending",
              },
            ],
            participant_links: [],
            rsvps: [],
          });
        }

        if (rpcName === "convay_read_meeting_readiness") {
          return this.json({
            tenant_id: actor.tenantId,
            record_id: recordId,
            readiness: mtg.payload.readiness ?? "Not Ready",
            invitations_queued: Boolean(mtg.payload.invitation_queued_at),
            invitations_delivered: Boolean(mtg.payload.invitation_sent_at),
            roster_confirmed: Boolean(mtg.payload.confirmed_roster_at),
            roster_finalized: Boolean(mtg.payload.finalized_roster_at),
            pack_published: Boolean(mtg.payload.pack_published),
            pack_frozen: Boolean(mtg.payload.pack_frozen),
            quorum_met: true,
          });
        }

        if (rpcName === "convay_premeeting_manage") {
          const action = String(body.p_action ?? "");
          if (!(AUTHORITATIVE_PREMEETING_ACTIONS.premeetingManage as readonly string[]).includes(action)) {
            return this.err("22023", `Unsupported action ${action} for convay_premeeting_manage`, 400);
          }
          if ((action === "queue" || action === "retry") && !actor.permissions.has("mtg_participants")) {
            return this.err("42501", `Permission denied for ${action}`, 403);
          }
          if (action === "read_invitations") {
            return this.json({
              ok: true,
              tenant_id: actor.tenantId,
              record_id: recordId,
              meeting_revision: mtg.revision,
              action,
              items: Array.isArray(mtg.payload._invitations) ? mtg.payload._invitations : [],
              invitations: Array.isArray(mtg.payload._invitations) ? mtg.payload._invitations : [],
            });
          }
          if (action === "read_my_rsvp") {
            return this.json({
              ok: true,
              tenant_id: actor.tenantId,
              record_id: recordId,
              action,
              user_id: actor.userId,
              participant_id: "P1",
              rsvp_id: "RSV-1",
              rsvp_revision: Number(mtg.payload._rsvp_revision ?? 1),
              meeting_revision: mtg.revision,
              response: mtg.payload._my_rsvp ?? "Pending",
            });
          }
          if (action === "queue") {
            const payload = (body.p_payload ?? {}) as Record<string, unknown>;
            for (const k of Object.keys(payload)) {
              if (k !== "meeting_revision" && k !== "user_ids") {
                return this.err("22023", `Unsupported invitation queue payload key ${k}`, 400);
              }
            }
            if (typeof payload.meeting_revision !== "number") {
              return this.err("22023", "meeting_revision is required for invitation queue", 400);
            }
            if (Number(payload.meeting_revision) !== mtg.revision) {
              return this.err("40001", "Stale meeting_revision for invitation queue", 409);
            }
            if (!Array.isArray(payload.user_ids) || payload.user_ids.length === 0) {
              return this.err("22023", "user_ids non-empty array is required for invitation queue", 400);
            }
            const reqKey = `${rpcName}:${action}:${String(body.p_request_id)}`;
            if (this.seenRequestIds.has(reqKey)) {
              return this.json(this.seenRequestIds.get(reqKey));
            }
            mtg.payload.invitation_queued_at = new Date().toISOString();
            const outboxItem = {
              id: "00000000-0000-0000-0000-000000000011",
              user_id: String(payload.user_ids[0]),
              state: "queued",
              revision: 1,
            };
            mtg.payload._invitations = [outboxItem];
            const receipt = {
              meeting_revision: mtg.revision,
              provider_configured: false,
              items: [outboxItem],
            };
            this.seenRequestIds.set(reqKey, receipt);
            return this.json(receipt);
          }
          if (action === "retry") {
            const payload = (body.p_payload ?? {}) as Record<string, unknown>;
            if (typeof payload.meeting_revision !== "number" || !payload.outbox_id || typeof payload.revision !== "number") {
              return this.err("22023", "meeting_revision, outbox_id, and revision are required for retry", 400);
            }
            return this.json({
              id: String(payload.outbox_id),
              state: "queued",
              revision: Number(payload.revision) + 1,
              action: "retry",
            });
          }
          if (action === "respond") {
            const payload = (body.p_payload ?? {}) as Record<string, unknown>;
            if ("proxy_nominee" in payload) {
              return this.err("23514", "proxy_nominee is forbidden in RSVP respond payload", 400);
            }
            for (const k of Object.keys(payload)) {
              if (k !== "meeting_revision" && k !== "rsvp_revision" && k !== "response" && k !== "decline_reason") {
                return this.err("22023", `Unsupported RSVP payload key ${k}`, 400);
              }
            }
            if (typeof payload.meeting_revision !== "number" || typeof payload.rsvp_revision !== "number") {
              return this.err("22023", "meeting_revision and rsvp_revision are required for RSVP respond", 400);
            }
            if (Number(payload.meeting_revision) !== mtg.revision) {
              return this.err("40001", "Stale meeting_revision for RSVP respond", 409);
            }
            const nextRsvpRev = Number(mtg.payload._rsvp_revision ?? 1) + 1;
            mtg.payload._rsvp_revision = nextRsvpRev;
            mtg.payload._my_rsvp = payload.response ?? "Accepted";
            return this.json({
              rsvp_id: "RSV-1",
              rsvp_revision: nextRsvpRev,
              meeting_revision: mtg.revision,
              response: mtg.payload._my_rsvp,
            });
          }
        }

        if (rpcName === "convay_confirm_premeeting_roster") {
          if (!actor.permissions.has("mtg_participants")) {
            return this.err("42501", "Permission denied for roster confirmation", 403);
          }
          const expectedRev = body.p_expected_revision;
          const expectedHash = body.p_expected_roster_hash;
          if (expectedRev !== null && expectedRev !== undefined && Number(expectedRev) !== mtg.revision) {
            return this.err("40001", "Stale roster revision — refresh before confirming", 409);
          }
          const currentHash = String(mtg.payload.roster_hash ?? "hash-v1");
          if (expectedHash !== null && expectedHash !== undefined && String(expectedHash) !== currentHash) {
            return this.err("40001", "Roster hash mismatch — roster changed concurrently", 409);
          }
          const confirmationId = `CNF-${recordId}-${mtg.revision}`;
          if (body.p_write === true) {
            mtg.revision += 1;
            mtg.payload.confirmation_id = confirmationId;
            mtg.payload.confirmed_roster_at = new Date().toISOString();
          }
          return this.json({
            ok: true,
            tenant_id: actor.tenantId,
            record_id: recordId,
            request_id: body.p_request_id,
            revision: mtg.revision,
            meeting_revision: mtg.revision,
            roster_hash: currentHash,
            confirmation_id: confirmationId,
            confirmed_at: mtg.payload.confirmed_roster_at ?? null,
          });
        }

        if (rpcName === "convay_finalize_premeeting_roster") {
          const action = String(body.p_action ?? "");
          if (!(AUTHORITATIVE_PREMEETING_ACTIONS.rosterFinalize as readonly string[]).includes(action)) {
            return this.err("22023", `Unsupported action ${action} for convay_finalize_premeeting_roster`, 400);
          }
          if (action === "read") {
            return this.json({
              ok: true,
              tenant_id: actor.tenantId,
              record_id: recordId,
              action,
              revision: mtg.revision,
              meeting_revision: mtg.revision,
              confirmation_id: mtg.payload.confirmation_id ?? null,
              finalized_at: mtg.payload.finalized_roster_at ?? null,
            });
          }
          if (!actor.permissions.has("mtg_participants")) {
            return this.err("42501", `Permission denied for roster ${action}`, 403);
          }
          if (
            body.p_expected_revision !== null &&
            body.p_expected_revision !== undefined &&
            Number(body.p_expected_revision) !== mtg.revision
          ) {
            return this.err("40001", "Stale revision during roster finalization", 409);
          }
          if (action === "finalize") {
            if (!body.p_confirmation_id || body.p_confirmation_id !== mtg.payload.confirmation_id) {
              return this.err("23514", "Valid confirmation_id required to finalize roster", 400);
            }
            mtg.revision += 1;
            mtg.payload.finalized_roster_at = new Date().toISOString();
            return this.json({
              ok: true,
              tenant_id: actor.tenantId,
              record_id: recordId,
              request_id: body.p_request_id,
              action,
              revision: mtg.revision,
              meeting_revision: mtg.revision,
              confirmation_id: mtg.payload.confirmation_id,
              finalized_at: mtg.payload.finalized_roster_at,
            });
          }
          if (action === "reopen") {
            mtg.revision += 1;
            mtg.payload.finalized_roster_at = null;
            return this.json({
              ok: true,
              tenant_id: actor.tenantId,
              record_id: recordId,
              request_id: body.p_request_id,
              action,
              revision: mtg.revision,
              meeting_revision: mtg.revision,
              reopened_at: new Date().toISOString(),
            });
          }
        }

        if (rpcName === "convay_manage_meeting_reminders") {
          const action = String(body.p_action ?? "");
          if (!(AUTHORITATIVE_PREMEETING_ACTIONS.meetingReminders as readonly string[]).includes(action)) {
            return this.err("22023", `Unsupported action ${action} for convay_manage_meeting_reminders`, 400);
          }
          if (action === "read") {
            const intent = (body.p_payload ?? {}) as Record<string, unknown>;
            if (intent.target_scope) {
              if (intent.target_scope === "Unacknowledged Documents" && !Array.isArray(mtg.payload._verified_ack_missing)) {
                return this.err("23514", "Verified document acknowledgement recipients are unavailable", 400);
              }
              const ids = intent.target_scope === "Unacknowledged Documents" ? mtg.payload._verified_ack_missing :
                intent.target_scope === "Pending RSVPs" && (mtg.payload._my_rsvp ?? "Pending") !== "Pending" ? [] : ["user-sec-a"];
              return this.json({ tenant_id: actor.tenantId, record_id: recordId, meeting_revision: mtg.revision,
                target_scope: intent.target_scope, hours_before: intent.hours_before,
                user_ids: ids, scheduled_for: "2026-12-14T04:00:00Z" });
            }
            const list = Array.isArray(mtg.payload._reminders) ? mtg.payload._reminders : [];
            return this.json({
              ok: true,
              tenant_id: actor.tenantId,
              record_id: recordId,
              meeting_revision: mtg.revision,
              action,
              items: list,
              reminders: list,
            });
          }
          if (!actor.permissions.has("mtg_update")) {
            return this.err("42501", `Permission denied for reminder ${action}`, 403);
          }
          const payload = (body.p_payload ?? {}) as Record<string, unknown>;
          if (action === "queue") {
            for (const k of Object.keys(payload)) {
              if (!["meeting_revision", "user_ids", "scheduled_for", "target_scope", "hours_before"].includes(k)) {
                return this.err("22023", `Unsupported reminder queue payload key ${k}`, 400);
              }
            }
            if (typeof payload.meeting_revision !== "number") {
              return this.err("22023", "meeting_revision is required for reminder queue", 400);
            }
            if (!Array.isArray(payload.user_ids) || payload.user_ids.length === 0) {
              return this.err("22023", "user_ids non-empty array is required for reminder queue", 400);
            }
            const sched = String(payload.scheduled_for ?? "");
            if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(Z|[+-][0-9]{2}:[0-9]{2})$/.test(sched)) {
              return this.err("22023", `Invalid scheduled_for format ${sched}`, 400);
            }
            const reminders = Array.isArray(mtg.payload._reminders)
              ? (mtg.payload._reminders as Record<string, unknown>[])
              : [];
            const item = {
              id: `REM-${String(body.p_request_id)}`,
              user_id: String(payload.user_ids[0]),
              state: "queued",
              revision: 1,
              scheduled_for: sched,
            };
            reminders.push(item);
            mtg.payload._reminders = reminders;
            return this.json({
              meeting_revision: mtg.revision,
              provider_configured: false,
              items: [item],
            });
          }
          if (action === "retry") {
            if (typeof payload.meeting_revision !== "number" || !payload.outbox_id || typeof payload.revision !== "number") {
              return this.err("22023", "meeting_revision, outbox_id, and revision are required for reminder retry", 400);
            }
            return this.json({
              id: String(payload.outbox_id),
              state: "queued",
              revision: Number(payload.revision) + 1,
              action: "retry",
            });
          }
        }

        if (rpcName === "convay_commit_minutes_review") {
          const decision = String(body.p_decision ?? "");
          if (!(AUTHORITATIVE_PREMEETING_ACTIONS.minutesReviewDecision as readonly string[]).includes(decision)) {
            return this.err("22023", `Unsupported decision ${decision}`, 400);
          }
          const minutesId = String(body.p_minutes_id ?? "");
          const minRow = this.get("bms.minutes", minutesId);
          if (!minRow) return this.err("P0002", `Minutes ${minutesId} not found`, 404);
          if (minRow.tenant_id !== actor.tenantId) {
            return this.err("42501", "Cross-tenant minutes review denied by RLS", 403);
          }
          const reqKey = `convay_commit_minutes_review:${String(body.p_request_id)}`;
          if (this.seenRequestIds.has(reqKey)) {
            return this.json(this.seenRequestIds.get(reqKey));
          }
          if (Number(body.p_expected_revision) !== minRow.revision) {
            return this.err("40001", "Stale minutes revision", 409);
          }
          const currentStatus = String(minRow.payload.approval_status ?? "Draft");
          const nextStatus =
            decision === "revision"
              ? "Revision Requested"
              : currentStatus === "Draft"
                ? "Internal Review"
                : currentStatus === "Internal Review"
                  ? "Member Review"
                  : currentStatus === "Member Review"
                    ? "Approved"
                    : "Signed";
          minRow.revision += 1;
          minRow.payload.approval_status = nextStatus;
          if (nextStatus === "Approved") {
            minRow.payload.approved_by = actor.userId;
            minRow.payload.approved_at = new Date().toISOString();
          } else if (nextStatus === "Signed") {
            minRow.payload.signed_by = actor.userId;
            minRow.payload.signed_at = new Date().toISOString();
          }
          const reviewRecordId = stableRecordId("REV-MIN", minutesId, String(body.p_request_id));
          this.seed("bms.reviews", reviewRecordId, actor.tenantId, {
            id: reviewRecordId,
            review_id: reviewRecordId,
            meeting_id: recordId,
            target_id: minutesId,
            decision,
            comment: body.p_comment ?? "",
          });
          const receipt = {
            state: "committed",
            tenant_id: actor.tenantId,
            record_id: recordId,
            minutes_id: minutesId,
            request_id: body.p_request_id,
            review_id: reviewRecordId,
            approval_status: nextStatus,
            version: String(minRow.payload.version ?? "1.0"),
            minutes_revision: minRow.revision,
            replayed: false,
          };
          this.seenRequestIds.set(reqKey, { ...receipt, replayed: true });
          if (this.dropNextResponseAfterCommit) {
            this.dropNextResponseAfterCommit = false;
            throw new TypeError("Failed to fetch (simulated lost HTTP response after SQL commit)");
          }
          return this.json(receipt);
        }

        if (rpcName === "convay_commit_lifecycle_action") {
          const action = String(body.p_action ?? "");
          if (!(AUTHORITATIVE_PREMEETING_ACTIONS.lifecycleAction as readonly string[]).includes(action)) {
            return this.err("22023", `Unsupported lifecycle action ${action}`, 400);
          }
          const reqKey = `convay_commit_lifecycle_action:${action}:${String(body.p_request_id)}`;
          if (this.seenRequestIds.has(reqKey)) {
            return this.json(this.seenRequestIds.get(reqKey));
          }
          if (this.failEntityOnce && this.failEntityOnce.entityKey === "bms.meetings") {
            const fail = this.failEntityOnce;
            this.failEntityOnce = null;
            return this.err(fail.sqlState, fail.message, 400);
          }
          if (Number(body.p_expected_revision) !== mtg.revision) {
            return this.err("40001", `Stale meeting revision for ${action}`, 409);
          }
          const payload = (body.p_payload ?? {}) as Record<string, unknown>;

          if (action === "adjourn") {
            const sealAttendance = payload.seal_attendance !== false;
            let sealedCount = 0;
            if (sealAttendance) {
              for (const row of this.rows.values()) {
                if (row.entity_key === "bms.attendance" && row.tenant_id === actor.tenantId && row.payload.meeting_id === recordId) {
                  if (!row.payload.check_out_time) {
                    row.payload.check_out_time = new Date().toISOString();
                    row.revision += 1;
                    sealedCount += 1;
                  }
                }
              }
            }
            let endedSessions = 0;
            for (const row of this.rows.values()) {
              if (row.entity_key === "bms.liveSessions" && row.tenant_id === actor.tenantId && row.payload.meeting_id === recordId) {
                row.payload.session_status = "ended";
                row.revision += 1;
                endedSessions += 1;
              }
            }
            mtg.payload.approval_status = "Awaiting Minutes";
            mtg.revision += 1;
            const receipt = {
              state: "committed",
              action: "adjourn",
              tenant_id: actor.tenantId,
              record_id: recordId,
              request_id: body.p_request_id,
              meeting_revision: mtg.revision,
              approval_status: "Awaiting Minutes",
              attendance_sealed: sealedCount,
              sessions_ended: endedSessions,
              replayed: false,
            };
            this.seenRequestIds.set(reqKey, { ...receipt, replayed: true });
            return this.json(receipt);
          }

          if (action === "publish_minutes") {
            const minId = String(payload.minutes_record_id ?? "");
            const minRow = this.get("bms.minutes", minId);
            if (!minRow) return this.err("P0002", `Minutes ${minId} not found`, 404);
            if (Number(payload.minutes_revision) !== minRow.revision) {
              return this.err("40001", "Stale minutes_revision on publish_minutes", 409);
            }
            if (minRow.payload.approval_status === "Approved") {
              minRow.payload.approval_status = "Signed";
              minRow.payload.signed_by = actor.userId;
            }
            minRow.payload.published_at = new Date().toISOString();
            minRow.revision += 1;
            mtg.payload.approval_status = "Minutes Approved";
            mtg.revision += 1;
            const deliveryId = stableRecordId("DLV-MIN", recordId, String(body.p_request_id));
            this.seed("bms.delivery", deliveryId, actor.tenantId, {
              id: deliveryId,
              delivery_id: deliveryId,
              related_meeting: recordId,
            });
            const receipt = {
              state: "committed",
              action: "publish_minutes",
              tenant_id: actor.tenantId,
              record_id: recordId,
              request_id: body.p_request_id,
              minutes_id: minId,
              minutes_revision: minRow.revision,
              minutes_status: String(minRow.payload.approval_status),
              meeting_revision: mtg.revision,
              delivery_id: deliveryId,
              delivery_status: "Queued",
              replayed: false,
            };
            this.seenRequestIds.set(reqKey, { ...receipt, replayed: true });
            return this.json(receipt);
          }

          if (action === "progress") {
            const actId = String(payload.action_record_id ?? "");
            const actRow = this.get("bms.actionitems", actId);
            if (!actRow) return this.err("P0002", `Action item ${actId} not found`, 404);
            if (Number(payload.action_revision) !== actRow.revision) {
              return this.err("40001", "Stale action_revision on progress", 409);
            }
            const pct = Number(payload.progress_pct ?? 0);
            actRow.payload.approval_status = payload.status;
            actRow.payload.progress = `${pct}%`;
            actRow.revision += 1;
            const progId = stableRecordId("PRG", actId, String(body.p_request_id));
            this.seed("bms.progress", progId, actor.tenantId, {
              id: progId,
              progress_id: progId,
              action_id: actId,
              progress: `${pct}%`,
            });
            const receipt = {
              state: "committed",
              action: "progress",
              tenant_id: actor.tenantId,
              record_id: recordId,
              request_id: body.p_request_id,
              meeting_revision: mtg.revision,
              action_record_id: actId,
              action_revision: actRow.revision,
              action_status: String(payload.status ?? "Completed"),
              progress_pct: pct,
              progress_id: progId,
              replayed: false,
            };
            this.seenRequestIds.set(reqKey, { ...receipt, replayed: true });
            return this.json(receipt);
          }

          if (action === "archive") {
            const minRevs = (payload.minutes_revisions ?? {}) as Record<string, number>;
            for (const [mId, expectedRev] of Object.entries(minRevs)) {
              const mRow = this.get("bms.minutes", mId);
              if (!mRow) return this.err("P0002", `Minutes ${mId} not found`, 404);
              if (Number(expectedRev) !== mRow.revision) {
                return this.err("40001", `Stale minutes revision for ${mId} during archive`, 409);
              }
              mRow.payload.approval_status = "Archived";
              mRow.revision += 1;
            }
            mtg.payload.approval_status = "Archived";
            mtg.revision += 1;
            const auditId = stableRecordId("AUD-ARC", recordId, String(body.p_request_id));
            this.seed("bms.audit", auditId, actor.tenantId, {
              id: auditId,
              audit_id: auditId,
              target_record: recordId,
              action_type: "Archive Meeting",
            });
            const receipt = {
              state: "committed",
              action: "archive",
              tenant_id: actor.tenantId,
              record_id: recordId,
              request_id: body.p_request_id,
              meeting_revision: mtg.revision,
              approval_status: "Archived",
              replayed: false,
            };
            this.seenRequestIds.set(reqKey, { ...receipt, replayed: true });
            return this.json(receipt);
          }
        }
      }

      // 2. Authoritative single-transaction convay_apply_entity_batch RPC
      if (url.pathname.endsWith("/rest/v1/rpc/convay_apply_entity_batch")) {
        const ops = (body.p_ops ?? []) as BatchOp[];
        const staged = new Map<string, StoredRow>(
          Array.from(this.rows.entries()).map(([k, v]) => [
            k,
            { ...v, payload: JSON.parse(JSON.stringify(v.payload)) },
          ]),
        );

        for (const op of ops) {
          // SQL candidate 627d6d3d denies direct client writes to bms.audit, bms.delivery, and bms.progress
          if (op.entity_key === "bms.audit" || op.entity_key === "bms.delivery" || op.entity_key === "bms.progress") {
            return this.err("42501", `Direct client writes to ${op.entity_key} are forbidden by SQL candidate 627d6d3d`, 403);
          }
          if (this.failEntityOnce && this.failEntityOnce.entityKey === op.entity_key) {
            const fail = this.failEntityOnce;
            this.failEntityOnce = null;
            return this.err(fail.sqlState, fail.message, 400);
          }
          const recordId = String(op.record_id ?? op.payload?.id ?? "");
          const k = this.key(op.entity_key, recordId);

          if (op.action === "create") {
            if (!actor.permissions.has("mtg_update")) {
              return this.err("42501", `Permission denied creating ${op.entity_key}`, 403);
            }
            if (staged.has(k)) {
              return this.err("23505", `Duplicate primary key ${recordId} in ${op.entity_key}`, 409);
            }
            staged.set(k, {
              entity_key: op.entity_key,
              record_id: recordId,
              tenant_id: actor.tenantId,
              revision: 1,
              payload: JSON.parse(JSON.stringify(op.payload ?? {})),
            });
          } else if (op.action === "update") {
            const existing = staged.get(k);
            if (!existing) {
              return this.err("P0002", `Record ${recordId} not found in ${op.entity_key}`, 404);
            }
            if (existing.tenant_id !== actor.tenantId) {
              return this.err("42501", `RLS cross-tenant update denied on ${op.entity_key}`, 403);
            }
            if (op.entity_key === "bms.minutes") {
              const p = op.payload ?? {};
              if (
                "approved_by" in p ||
                "approved_at" in p ||
                "signed_by" in p ||
                "signed_at" in p
              ) {
                return this.err("23514", "Client must not forge server-owned minutes signature fields", 400);
              }
            }
            existing.revision += 1;
            existing.payload = { ...existing.payload, ...(op.payload ?? {}) };
          }
        }

        // Atomic commit
        this.rows.clear();
        for (const [k, v] of staged.entries()) this.rows.set(k, v);

        if (this.dropNextResponseAfterCommit) {
          this.dropNextResponseAfterCommit = false;
          throw new TypeError("Failed to fetch (simulated lost HTTP response after SQL commit)");
        }

        return this.json(ops.length);
      }

      return this.err("404", `Unhandled endpoint ${url.pathname}`, 404);
    };
  }
}

function setAuthSession(userId: string, token: string) {
  sessionStorage.setItem(
    "convay.supabase.session.v1",
    JSON.stringify({
      accessToken: token,
      refreshToken: `ref-${userId}`,
      userId,
      expiresAt: Date.now() + 3_600_000,
    }),
  );
}

describe("Full Acceptance: Exact 627d6d3d SQL Contracts, Durable Recovery, Atomic Rollback, Two-Tenant RLS & MT-01–41", () => {
  let harness: MeetingSqlHarness;
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    resetPreMeetingRpcCapabilityCache();
    sessionStorage.clear();
    localStorage.clear();
    harness = new MeetingSqlHarness();

    harness.actors.set("tok-sec-a", {
      userId: "user-sec-a",
      token: "tok-sec-a",
      tenantId: "tenant-a",
      permissions: new Set(["mtg_participants", "mtg_update", "pack_publish", "mtg_rsvp"]),
    });
    harness.actors.set("tok-viewer-a", {
      userId: "user-viewer-a",
      token: "tok-viewer-a",
      tenantId: "tenant-a",
      permissions: new Set(["mtg_view"]),
    });
    harness.actors.set("tok-sec-b", {
      userId: "user-sec-b",
      token: "tok-sec-b",
      tenantId: "tenant-b",
      permissions: new Set(["mtg_participants", "mtg_update", "pack_publish", "mtg_rsvp"]),
    });

    harness.seed("bms.meetings", "MTG-A-1", "tenant-a", {
      id: "MTG-A-1",
      meeting_id: "MTG-A-1",
      tenant_id: "tenant-a",
      meeting_title: "Tenant A Board Meeting",
      approval_status: "Scheduled",
      roster_hash: "hash-v1",
      meeting_date: "2026-12-15",
    });
    harness.seed("bms.boardpacks", "BPK-A-1", "tenant-a", {
      id: "BPK-A-1",
      pack_id: "BPK-A-1",
      related_meeting: "MTG-A-1",
      approval_status: "Draft",
    });
    harness.seed("bms.meetings", "MTG-B-1", "tenant-b", {
      id: "MTG-B-1",
      meeting_id: "MTG-B-1",
      tenant_id: "tenant-b",
      meeting_title: "Tenant B Board Meeting",
      approval_status: "Scheduled",
      roster_hash: "hash-b1",
    });

    originalFetch = globalThis.fetch;
    globalThis.fetch = harness.createFetch() as typeof globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    sessionStorage.clear();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("executes all 7 pre-meeting SQL candidate 627d6d3d RPCs with exact public signatures, revisions, and authoritative actions", async () => {
    for (const rpc of PREMEETING_RPC_NAMES) harness.rpcDeployed.add(rpc);
    setAuthSession("user-sec-a", "tok-sec-a");

    // 1. convay_read_premeeting_roster(p_tenant_id, p_record_id)
    const roster = await readPreMeetingRoster({ tenantId: "tenant-a", recordId: "MTG-A-1" });
    expect(roster?.record_id).toBe("MTG-A-1");
    expect(roster?.revision).toBe(1);
    expect(roster?.roster_hash).toBe("hash-v1");

    // 2. convay_premeeting_manage(p_action, p_tenant_id, p_record_id, p_request_id, p_payload)
    //    actions: queue, retry, read_invitations, read_my_rsvp, respond
    const queued = await queueMeetingInvitationsAtomic({
      tenantId: "tenant-a",
      recordId: "MTG-A-1",
      meetingId: "MTG-A-1",
      meetingTitle: "Tenant A Board Meeting",
      requestId: "req-q-1",
      channel: "In-App + Calendar Queue",
      note: "Board notice",
      actorName: "Secretary A",
      participants: [{ id: "P1", participant_id: "P1", name: "Chair A", user_id: "user-sec-a" }],
      participantLinks: [],
      existingRsvps: [],
      hasMeetingRecord: true,
    });
    expect(queued.viaRpc).toBe(true);
    expect(queued.deliveryStatus).toBe("Queued");

    // Reflect the actual SQL precondition: a definitively failed attempt.
    const invitationRows = harness.get("bms.meetings", "MTG-A-1")!.payload._invitations as Record<string, unknown>[];
    invitationRows[0].state = "failed";
    const retried = await retryMeetingInvitations({
      tenantId: "tenant-a",
      recordId: "MTG-A-1",
      requestId: "req-retry-1",
    });
    expect(retried.action).toBe("retry");

    const invList = await readPreMeetingInvitations({ tenantId: "tenant-a", recordId: "MTG-A-1" });
    expect(invList?.action).toBe("read_invitations");

    const rsvpResp = await updateParticipantRsvpAtomic({
      tenantId: "tenant-a",
      recordId: "MTG-A-1",
      meetingId: "MTG-A-1",
      requestId: "req-rsvp-1",
      rsvpId: "RSV-1",
      response: "Accepted",
      declineReason: "",
      proxyNominee: "",
    });
    expect(rsvpResp.viaRpc).toBe(true);

    const myRsvp = await readMyPreMeetingRsvp({ tenantId: "tenant-a", recordId: "MTG-A-1" });
    expect(myRsvp?.raw.response).toBe("Accepted");

    // 3. convay_confirm_premeeting_roster(p_tenant_id, p_record_id, p_request_id, p_expected_revision, p_expected_roster_hash, p_write)
    const dryRun = await confirmParticipantRosterAtomic({
      tenantId: "tenant-a",
      recordId: "MTG-A-1",
      meetingId: "MTG-A-1",
      requestId: "req-cnf-dry",
      actorName: "Secretary A",
      note: "",
      overrideQuorum: false,
      expectedRevision: 1,
      expectedRosterHash: "hash-v1",
      write: false,
    });
    expect(dryRun.viaRpc).toBe(true);
    expect(dryRun.revision).toBe(1);

    const confirmed = await confirmParticipantRosterAtomic({
      tenantId: "tenant-a",
      recordId: "MTG-A-1",
      meetingId: "MTG-A-1",
      requestId: "req-cnf-write",
      actorName: "Secretary A",
      note: "Quorum met",
      overrideQuorum: false,
      expectedRevision: 1,
      expectedRosterHash: "hash-v1",
      write: true,
    });
    expect(confirmed.viaRpc).toBe(true);
    expect(confirmed.confirmationId).toBe("CNF-MTG-A-1-1");
    expect(confirmed.revision).toBe(2);

    // Stale revision must fail closed and NEVER fall back to generic registry!
    await expect(
      confirmParticipantRosterAtomic({
        tenantId: "tenant-a",
        recordId: "MTG-A-1",
        meetingId: "MTG-A-1",
        requestId: "req-cnf-stale",
        actorName: "Secretary A",
        note: "Stale write",
        overrideQuorum: false,
        expectedRevision: 1,
        expectedRosterHash: "hash-v1",
        write: true,
      }),
    ).rejects.toThrow(/stale roster revision|40001/i);

    // 4. convay_finalize_premeeting_roster(p_action, p_tenant_id, p_record_id, p_request_id, p_expected_revision, p_confirmation_id, p_reason)
    //    actions: read, finalize, reopen
    const finRead = await readRosterFinalization({ tenantId: "tenant-a", recordId: "MTG-A-1" });
    expect(finRead?.revision).toBe(2);

    const finalized = await confirmParticipantRosterAtomic({
      tenantId: "tenant-a",
      recordId: "MTG-A-1",
      meetingId: "MTG-A-1",
      requestId: "req-fin-1",
      actorName: "Secretary A",
      note: "Ready for board call",
      overrideQuorum: false,
      expectedRevision: 2,
      confirmationId: confirmed.confirmationId,
      finalize: true,
    });
    expect(finalized.viaRpc).toBe(true);
    expect(finalized.revision).toBe(3);

    const reopened = await reopenParticipantRoster({
      tenantId: "tenant-a",
      recordId: "MTG-A-1",
      requestId: "req-reopen-1",
      expectedRevision: 3,
      confirmationId: confirmed.confirmationId,
      reason: "Late alternate proxy nominated by Chair",
    });
    expect(reopened.action).toBe("reopen");
    expect(reopened.revision).toBe(4);

    // 5. convay_manage_meeting_pack(p_action, p_tenant_id, p_pack_id, p_request_id, p_payload)
    //    actions: freeze, manifest, receipt, ack, read_ack (using actual packId BPK-A-1!)
    const frozen = await publishBoardPackAtomic({
      tenantId: "tenant-a",
      meetingId: "MTG-A-1",
      meetingTitle: "Tenant A Board Meeting",
      packId: "BPK-A-1",
      requestId: "req-pack-freeze",
      attachedCount: 2,
      accessPolicy: "Confirmed Participants Only",
      notifyRecipients: true,
      distributionNote: "Frozen for board",
      actorName: "Secretary A",
    });
    expect(frozen.viaRpc).toBe(true);
    expect(harness.get("bms.boardpacks", "BPK-A-1")?.revision).toBe(2);
    expect(harness.get("bms.boardpacks", "BPK-A-1")?.payload.approval_status).toBe("Published");

    const manifest = await readBoardPackManifest({ tenantId: "tenant-a", packId: "BPK-A-1" });
    expect(manifest.pack_id).toBe("BPK-A-1");
    expect(manifest.items?.length).toBe(1);

    const receipt = await recordBoardPackReceipt({
      tenantId: "tenant-a",
      packId: "BPK-A-1",
      requestId: "req-pack-rcpt",
    });
    expect(receipt.action).toBe("receipt");

    const acked = await acknowledgeBoardPack({
      tenantId: "tenant-a",
      packId: "BPK-A-1",
      requestId: "req-pack-ack",
      note: "Reviewed",
    });
    expect(acked.viaRpc).toBe(true);

    const readAck = await readBoardPackAcknowledgements({ tenantId: "tenant-a", packId: "BPK-A-1" });
    expect(readAck?.items?.length).toBe(1);

    // 6. convay_manage_meeting_reminders(p_action, p_tenant_id, p_record_id, p_request_id, p_payload)
    //    actions: queue, read, retry
    const remQueued = await queueMeetingReminderAtomic({
      tenantId: "tenant-a",
      recordId: "MTG-A-1",
      meetingId: "MTG-A-1",
      meetingTitle: "Tenant A Board Meeting",
      hoursBefore: 24,
      channel: "In-App + Email Queue",
      targetScope: "All Participants",
      targetCount: 1,
      message: "Please confirm RSVP",
      actorName: "Secretary A",
      requestId: "req-rem-1",
    });
    expect(remQueued.viaRpc).toBe(true);

    const remRead = await readMeetingReminders({ tenantId: "tenant-a", recordId: "MTG-A-1" });
    expect(remRead?.items?.length).toBe(1);

    const remRetry = await retryMeetingReminder({
      tenantId: "tenant-a",
      recordId: "MTG-A-1",
      requestId: "req-rem-retry-1",
      reminderId: "REM-req-rem-1",
    });
    expect(remRetry.action).toBe("retry");

    // Negative recipient scope probes (comments 7297065260 & 7297144924)
    await expect(
      queueMeetingInvitationsAtomic({
        tenantId: "tenant-a",
        recordId: "MTG-A-1",
        meetingId: "MTG-A-1",
        meetingTitle: "Tenant A Board Meeting",
        requestId: "req-inv-unknown",
        channel: "Email",
        note: "Invalid recipient",
        actorName: "Secretary A",
        participants: [{ id: "UNKNOWN-PARTICIPANT", participant_id: "UNKNOWN-PARTICIPANT", name: "Unknown" }],
        participantLinks: [],
        existingRsvps: [],
        hasMeetingRecord: true,
      }),
    ).rejects.toThrow(/Unknown or unmapped invitation recipient/i);

    await expect(
      queueMeetingReminderAtomic({
        tenantId: "tenant-a",
        recordId: "MTG-A-1",
        meetingId: "MTG-A-1",
        meetingTitle: "Tenant A Board Meeting",
        hoursBefore: 24,
        channel: "Email",
        targetScope: "Pending RSVPs",
        targetCount: 0,
        message: "No pending reminder",
        actorName: "Secretary A",
        requestId: "req-rem-empty",
      }),
    ).rejects.toThrow(/Empty target audience for reminder scope/i);

    // 7. convay_read_meeting_readiness(p_tenant_id, p_record_id)
    const readiness = await readMeetingReadiness({ tenantId: "tenant-a", recordId: "MTG-A-1" });
    expect(readiness?.record_id).toBe("MTG-A-1");
    expect(readiness?.invitations_queued).toBe(true);
    expect(readiness?.invitations_delivered).toBe(false);

    // Verify ALL 7 pre-meeting RPC endpoints were called and ZERO convay_apply_entity_batch calls were made
    const calledPaths = new Set(harness.requests.map((r) => r.path));
    for (const rpc of [
      "convay_read_premeeting_roster",
      "convay_premeeting_manage",
      "convay_confirm_premeeting_roster",
      "convay_finalize_premeeting_roster",
      "convay_manage_meeting_pack",
      "convay_manage_meeting_reminders",
      "convay_read_meeting_readiness",
    ] as const) {
      expect(calledPaths.has(`/rest/v1/rpc/${rpc}`)).toBe(true);
    }
    expect(calledPaths.has("/rest/v1/rpc/convay_apply_entity_batch")).toBe(false);
  });

  it("rejects mixed, unknown, empty and contradictory recipient intents before any queue mutation", async () => {
    for (const rpc of PREMEETING_RPC_NAMES) harness.rpcDeployed.add(rpc);
    setAuthSession("user-sec-a", "tok-sec-a");
    const invitation = {
      tenantId: "tenant-a", recordId: "MTG-A-1", meetingId: "MTG-A-1", meetingTitle: "Tenant A Board Meeting",
      requestId: "req-bad-recipient", channel: "In-App", note: "", actorName: "Secretary A",
      participants: [{ id: "P1", participant_id: "P1", name: "Chair A", user_id: "user-sec-a" }],
      participantLinks: [], existingRsvps: [], hasMeetingRecord: true,
    };
    await expect(queueMeetingInvitationsAtomic({
      ...invitation, participants: [...invitation.participants,
        { id: "unknown", participant_id: "unknown", name: "Unknown", user_id: "user-sec-b" }],
    })).rejects.toThrow(/unknown|unmapped/i);
    await expect(queueMeetingInvitationsAtomic({
      ...invitation, participants: [{ ...invitation.participants[0], user_id: "user-sec-b" }],
    })).rejects.toThrow(/unknown|unmapped/i);
    await expect(queueMeetingInvitationsAtomic({ ...invitation, userIds: ["user-sec-b"] })).rejects.toThrow(/unknown|ineligible/i);
    await expect(queueMeetingInvitationsAtomic({ ...invitation, participants: [] })).rejects.toThrow(/no eligible/i);
    await expect(queueMeetingInvitationsAtomic({ ...invitation, meetingRevision: 99 })).rejects.toThrow(/revision changed/i);
    const reminder = {
      tenantId: "tenant-a", recordId: "MTG-A-1", meetingId: "MTG-A-1", meetingTitle: "Tenant A Board Meeting",
      requestId: "req-bad-reminder", hoursBefore: 24, channel: "In-App", targetScope: "Pending RSVPs",
      targetCount: 0, message: "", actorName: "Secretary A", scheduledFor: "2026-12-14T04:00:00Z",
    };
    const mtg = harness.get("bms.meetings", "MTG-A-1")!;
    mtg.payload._my_rsvp = "Accepted";
    await expect(queueMeetingReminderAtomic(reminder)).rejects.toThrow(/no eligible/i);
    await expect(queueMeetingReminderAtomic({ ...reminder, userIds: ["user-sec-a"] })).rejects.toThrow(/no eligible|ineligible/i);
    await expect(queueMeetingReminderAtomic({ ...reminder, targetScope: "Unacknowledged Documents" })).rejects.toThrow(/acknowledgement recipients are unavailable/i);
    await expect(queueMeetingReminderAtomic({ ...reminder, targetScope: "Unknown scope" })).rejects.toThrow(/unsupported/i);
    expect(harness.requests.filter(r => r.body?.p_action === "queue")).toHaveLength(0);
    mtg.payload._my_rsvp = "Pending";
    const queued = await queueMeetingReminderAtomic({ ...reminder, requestId: "req-pending-valid", targetCount: 1 });
    expect(queued.viaRpc).toBe(true);
    const calls = harness.requests.filter(r => r.body?.p_action === "queue");
    expect(calls).toHaveLength(1);
    expect(calls[0].body?.p_payload).toMatchObject({ meeting_revision: mtg.revision, user_ids: ["user-sec-a"] });
    mtg.payload._my_rsvp = "Accepted";
    mtg.payload._verified_ack_missing = ["user-sec-a"];
    const doc = await queueMeetingReminderAtomic({ ...reminder, targetScope: "Unacknowledged Documents", requestId: "req-doc-valid", targetCount: 1 });
    expect(doc.queuedCount).toBe(1);
    expect(harness.requests.filter(r => r.body?.p_action === "queue").at(-1)?.body.p_payload).toMatchObject({ target_scope: "Unacknowledged Documents", user_ids: ["user-sec-a"], scheduled_for: "2026-12-14T04:00:00Z" });
  });

  it("never treats an RPC signature mismatch as backend unavailable and never falls back on locked workflows or 42501/cross-tenant denials", async () => {
    for (const rpc of PREMEETING_RPC_NAMES) harness.rpcDeployed.add(rpc);
    setAuthSession("user-sec-a", "tok-sec-a");

    // 1. Signature mismatch PGRST202 with "Perhaps you meant" hint must throw, NOT cache unavailable, and NOT fall back
    harness.simulateSignatureMismatchFor = "convay_premeeting_manage";
    await expect(
      queueMeetingInvitationsAtomic({
        tenantId: "tenant-a",
        recordId: "MTG-A-1",
        meetingId: "MTG-A-1",
        meetingTitle: "Tenant A Board Meeting",
        requestId: "req-sig-mismatch",
        channel: "In-App",
        note: "",
        actorName: "Secretary A",
        participants: [{ id: "P1", participant_id: "P1", name: "Chair A", user_id: "user-sec-a" }],
        participantLinks: [],
        existingRsvps: [],
        hasMeetingRecord: true,
      }),
    ).rejects.toThrow(/signature mismatch/i);
    expect(getPreMeetingRpcAvailability("convay_premeeting_manage")).not.toBe(false);
    expect(harness.requests.some((r) => r.path.endsWith("/convay_apply_entity_batch"))).toBe(false);
    harness.simulateSignatureMismatchFor = null;

    // 2. Unsupported action values are rejected immediately client-side before hitting SQL
    await expect(
      preMeetingRpcService.managePreMeeting({
        action: "invented_action" as never,
        tenantId: "tenant-a",
        recordId: "MTG-A-1",
        requestId: "req-bad-act",
        payload: {},
      }),
    ).rejects.toThrow(/Unsupported action/i);

    // 3. Unauthorized viewer (42501) fails closed with ZERO fallback
    setAuthSession("user-viewer-a", "tok-viewer-a");
    await expect(
      queueMeetingInvitationsAtomic({
        tenantId: "tenant-a",
        recordId: "MTG-A-1",
        meetingId: "MTG-A-1",
        meetingTitle: "Tenant A Board Meeting",
        requestId: "req-unauth-1",
        channel: "In-App",
        note: "",
        actorName: "Viewer",
        participants: [{ id: "P1", participant_id: "P1", name: "Chair A", user_id: "user-sec-a" }],
        participantLinks: [],
        existingRsvps: [],
        hasMeetingRecord: true,
      }),
    ).rejects.toThrow(/42501|Permission denied/i);

    // 4. Two-tenant isolation: Tenant B secretary cannot read or mutate Tenant A's meeting or pack
    setAuthSession("user-sec-b", "tok-sec-b");
    await expect(
      readMeetingReadiness({ tenantId: "tenant-a", recordId: "MTG-A-1" }),
    ).rejects.toThrow(/42501|Cross-tenant/i);
    await expect(
      readBoardPackManifest({ tenantId: "tenant-a", packId: "BPK-A-1" }),
    ).rejects.toThrow(/42501|Cross-tenant/i);

    // 5. All authoritative workflows fail closed when their RPC is undeployed (PGRST202)
    harness.rpcDeployed.clear();
    resetPreMeetingRpcCapabilityCache();
    setAuthSession("user-sec-a", "tok-sec-a");

    await expect(
      retryMeetingInvitations({
        tenantId: "tenant-a",
        recordId: "MTG-A-1",
        requestId: "req-r1",
        meetingRevision: 1,
        outboxId: "00000000-0000-0000-0000-000000000011",
        revision: 1,
      }),
    ).rejects.toThrow(/requires authoritative SQL RPC convay_premeeting_manage/i);

    await expect(
      confirmParticipantRosterAtomic({
        tenantId: "tenant-a",
        recordId: "MTG-A-1",
        meetingId: "MTG-A-1",
        requestId: "req-f1",
        actorName: "Secretary A",
        note: "",
        overrideQuorum: false,
        finalize: true,
      }),
    ).rejects.toThrow(/requires authoritative SQL RPC convay_finalize_premeeting_roster/i);

    await expect(
      reopenParticipantRoster({
        tenantId: "tenant-a",
        recordId: "MTG-A-1",
        requestId: "req-ro1",
        reason: "Need to adjust attendance roster",
      }),
    ).rejects.toThrow(/requires authoritative SQL RPC convay_finalize_premeeting_roster/i);

    await expect(
      readBoardPackManifest({ tenantId: "tenant-a", packId: "BPK-A-1" }),
    ).rejects.toThrow(/requires authoritative SQL RPC convay_manage_meeting_pack/i);

    await expect(
      retryMeetingReminder({
        tenantId: "tenant-a",
        recordId: "MTG-A-1",
        requestId: "req-rm1",
        meetingRevision: 1,
        reminderId: "00000000-0000-0000-0000-000000000022",
        revision: 1,
      }),
    ).rejects.toThrow(/requires authoritative SQL RPC convay_manage_meeting_reminders/i);
  });

  it("recovers durable actor/tenant/record-scoped requestId across modal close/reopen, simulated reload, interrupted request, and lost response without duplicates", async () => {
    setAuthSession("user-sec-a", "tok-sec-a");
    store.dispatch(
      setCurrentUser({
        id: "user-sec-a",
        name: "Secretary A",
        shortName: "SA",
        designation: "Company Secretary",
        email: "sec@tenant-a.org",
        circle: "HQ",
        zone: "HQ",
        employeeId: "EMP-A",
        role: "admin",
      }),
    );

    const seenIds: string[] = [];
    let shouldFail = true;

    function RecoveryProbeModal({ recordId, tenantId }: { recordId: string; tenantId: string }) {
      const action = useIdempotentModalAction({
        actionKey: "queue_invitations",
        recordId,
        tenantId,
        actorUserId: "user-sec-a",
      });
      return (
        <div>
          <span data-testid="req-id">{action.getRequestId()}</span>
          {action.recoveredIntent && <span data-testid="recovered-status">{action.recoveredIntent.status}</span>}
          <button
            type="button"
            onClick={() => {
              void action.run(async (reqId) => {
                seenIds.push(reqId);
                if (shouldFail) {
                  throw new TypeError("Failed to fetch (lost response)");
                }
                return "ok";
              }, "Failed");
            }}
          >
            Submit
          </button>
        </div>
      );
    }

    // 1. Mount modal, click Submit -> network drops (lost response)
    const firstRender = render(
      <Provider store={store}>
        <RecoveryProbeModal recordId="MTG-A-1" tenantId="tenant-a" />
      </Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(seenIds).toHaveLength(1));
    const frozenId = seenIds[0];

    // Verify persisted durably in both storages under actor+tenant+record scope
    const stored = readDurableActionIntent({
      tenantId: "tenant-a",
      actorUserId: "user-sec-a",
      recordId: "MTG-A-1",
      actionKey: "queue_invitations",
    });
    expect(stored?.requestId).toBe(frozenId);
    expect(stored?.status).toBe("ambiguous");

    // Scope isolation: another tenant, actor, or record NEVER sees this intent
    expect(
      readDurableActionIntent({
        tenantId: "tenant-b",
        actorUserId: "user-sec-a",
        recordId: "MTG-A-1",
        actionKey: "queue_invitations",
      }),
    ).toBeNull();
    expect(
      readDurableActionIntent({
        tenantId: "tenant-a",
        actorUserId: "user-sec-b",
        recordId: "MTG-A-1",
        actionKey: "queue_invitations",
      }),
    ).toBeNull();

    // 2. Unmount modal & clear sessionStorage (simulating full page reload / new tab reading localStorage)
    firstRender.unmount();
    sessionStorage.clear();
    setAuthSession("user-sec-a", "tok-sec-a");
    shouldFail = false;

    // 3. Remount modal -> must recover exact frozenId and reuse it on retry!
    const secondRender = render(
      <Provider store={store}>
        <RecoveryProbeModal recordId="MTG-A-1" tenantId="tenant-a" />
      </Provider>,
    );
    expect(screen.getByTestId("req-id")).toHaveTextContent(frozenId);
    expect(screen.getByTestId("recovered-status")).toHaveTextContent("ambiguous");

    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(seenIds).toHaveLength(2));
    expect(seenIds[1]).toBe(frozenId);

    // 4. After confirmed success, durable intent is cleared and requestId rotates
    await waitFor(() => {
      expect(
        readDurableActionIntent({
          tenantId: "tenant-a",
          actorUserId: "user-sec-a",
          recordId: "MTG-A-1",
          actionKey: "queue_invitations",
        }),
      ).toBeNull();
    });
    expect(screen.getByTestId("req-id").textContent).not.toBe(frozenId);
    secondRender.unmount();

    // 5. Verify definitive pre-commit rejection allows new requestId when payload changes, while interrupted "submitting" stays frozen
    const scope = {
      tenantId: "tenant-a",
      actorUserId: "user-sec-a",
      recordId: "MTG-A-1",
      actionKey: "confirm_roster",
    };
    const int1 = beginDurableActionIntent(scope, { payloadFingerprint: "fp-1" });
    markDurableActionFailed(scope, Object.assign(new Error("Validation error"), { httpStatus: 400, sqlState: "23514" }));
    const int2 = beginDurableActionIntent(scope, { payloadFingerprint: "fp-2" });
    expect(int2.requestId).not.toBe(int1.requestId);
    clearDurableActionIntent(scope);

    // 6. Cross-tab lease coordination prevents concurrent duplicate submission while another tab holds the lease
    const modalScope = {
      tenantId: "tenant-a",
      actorUserId: "user-sec-a",
      recordId: "MTG-A-1",
      actionKey: "queue_invitations",
    };
    expect(acquireDurableActionLease(modalScope, "tab-other-window")).toBe(true);
    const blockedRender = render(
      <Provider store={store}>
        <RecoveryProbeModal recordId="MTG-A-1" tenantId="tenant-a" />
      </Provider>,
    );
    const blockedCountBefore = seenIds.length;
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    // Must reject cleanly without invoking the remote executor
    await waitFor(() => expect(seenIds.length).toBe(blockedCountBefore));
    blockedRender.unmount();
    releaseDurableActionLease(modalScope, "tab-other-window");
  });

  it("enforces convay_commit_lifecycle_action and convay_commit_minutes_review transactional RPCs, atomic rollback, and command ledger idempotency with zero unauthorized generic writes", async () => {
    for (const rpc of ALL_MEETING_RPC_NAMES) harness.rpcDeployed.add(rpc);
    setAuthSession("user-sec-a", "tok-sec-a");

    harness.seed("bms.attendance", "ATT-1", "tenant-a", { id: "ATT-1", meeting_id: "MTG-A-1", check_out_time: "" });
    harness.seed("bms.liveSessions", "SES-1", "tenant-a", { id: "SES-1", meeting_id: "MTG-A-1", session_status: "active" });
    harness.seed("bms.meetings", "MTG-A-1", "tenant-a", { id: "MTG-A-1", meeting_id: "MTG-A-1", approval_status: "In Progress" });

    // Force failure inside convay_commit_lifecycle_action(adjourn) -> attendance and liveSessions must remain untouched
    harness.failEntityOnce = { entityKey: "bms.meetings", sqlState: "23514", message: "Simulated trigger failure" };
    await expect(
      endMeetingAtomically({
        tenantId: "tenant-a",
        recordId: "MTG-A-1",
        actorUserId: "user-sec-a",
        closingNote: "Adjourned",
        sealAttendance: true,
        openAttendanceIds: ["ATT-1"],
        activeSessionIds: ["SES-1"],
      }),
    ).rejects.toThrow(/Simulated trigger failure/i);

    expect(harness.get("bms.attendance", "ATT-1")!.payload.check_out_time).toBe("");
    expect(harness.get("bms.liveSessions", "SES-1")!.payload.session_status).toBe("active");
    expect(harness.get("bms.meetings", "MTG-A-1")!.payload.approval_status).toBe("In Progress");

    // Succeed cleanly via convay_commit_lifecycle_action(adjourn)
    const adjournRes = await endMeetingAtomically({
      tenantId: "tenant-a",
      recordId: "MTG-A-1",
      actorUserId: "user-sec-a",
      closingNote: "Motion carried",
      sealAttendance: true,
      openAttendanceIds: ["ATT-1"],
      activeSessionIds: ["SES-1"],
    });
    expect(adjournRes.state).toBe("committed");
    expect(harness.get("bms.attendance", "ATT-1")!.payload.check_out_time).toBeTruthy();
    expect(harness.get("bms.liveSessions", "SES-1")!.payload.session_status).toBe("ended");
    expect(harness.get("bms.meetings", "MTG-A-1")!.payload.approval_status).toBe("Awaiting Minutes");

    // Minutes Review: convay_commit_minutes_review + lost response idempotent command ledger replay
    harness.seed("bms.minutes", "MIN-A-1", "tenant-a", {
      id: "MIN-A-1",
      minutes_id: "MIN-A-1",
      meeting_id: "MTG-A-1",
      version: "1.0",
      approval_status: "Member Review",
    });
    harness.dropNextResponseAfterCommit = true;
    await expect(
      submitMinutesReviewAtomically({
        tenantId: "tenant-a",
        recordId: "MTG-A-1",
        meetingId: "MTG-A-1",
        minutesRecordId: "MIN-A-1",
        minutesId: "MIN-A-1",
        currentStatus: "Member Review",
        currentVersion: "1.0",
        decision: "advance",
        comment: "",
        attestation: "True record",
        actorName: "Chair A",
        requestId: "req-min-lost",
      }),
    ).rejects.toThrow(/lost HTTP response/i);

    // Retry with exact same requestId returns the committed command ledger receipt without creating duplicate review rows!
    const replayReview = await submitMinutesReviewAtomically({
      tenantId: "tenant-a",
      recordId: "MTG-A-1",
      meetingId: "MTG-A-1",
      minutesRecordId: "MIN-A-1",
      minutesId: "MIN-A-1",
      currentStatus: "Member Review",
      currentVersion: "1.0",
      decision: "advance",
      comment: "",
      attestation: "True record",
      actorName: "Chair A",
      requestId: "req-min-lost",
    });
    expect(replayReview.receipt.state).toBe("committed");
    expect(replayReview.receipt.replayed).toBe(true);
    expect(harness.countByEntity("bms.reviews")).toBe(1);
    expect(harness.get("bms.minutes", "MIN-A-1")!.payload.approval_status).toBe("Approved");

    // Publish Minutes + Archive Meeting atomic lifecycle RPC transitions
    const pubRes = await publishMinutesAtomically({
      tenantId: "tenant-a",
      recordId: "MTG-A-1",
      meetingId: "MTG-A-1",
      meetingTitle: "Tenant A Board Meeting",
      meetingApprovalStatus: "Awaiting Minutes",
      minutesRecordId: "MIN-A-1",
      minutesId: "MIN-A-1",
      minutesStatus: "Approved",
      audience: "All Meeting Participants",
      recipientCount: 3,
      note: "Final signed minutes",
      actorName: "Secretary A",
      requestId: "req-pub-min",
    });
    expect(pubRes.receipt.state).toBe("committed");
    expect(harness.get("bms.minutes", "MIN-A-1")!.payload.approval_status).toBe("Signed");
    expect(harness.get("bms.meetings", "MTG-A-1")!.payload.approval_status).toBe("Minutes Approved");

    const arcRes = await archiveMeetingAtomically({
      tenantId: "tenant-a",
      recordId: "MTG-A-1",
      meetingId: "MTG-A-1",
      signedMinutesIds: ["MIN-A-1"],
      retentionYears: 7,
      legalHoldNote: "Statutory compliance",
      actorName: "Secretary A",
      requestId: "req-arc-1",
    });
    expect(arcRes.receipt.state).toBe("committed");
    expect(harness.get("bms.minutes", "MIN-A-1")!.payload.approval_status).toBe("Archived");
    expect(harness.get("bms.meetings", "MTG-A-1")!.payload.approval_status).toBe("Archived");
    expect(harness.get("bms.audit", stableRecordId("AUD-ARC", "MTG-A-1", "req-arc-1"))).toBeDefined();

    // Document add, version upload, action follow-up (via convay_commit_lifecycle_action), and feedback persistence
    const docRes = await addMeetingDocumentAtomic({
      meetingId: "MTG-A-1",
      requestId: "req-doc-1",
      docName: "Board Risk Paper",
      docType: "Board Paper",
      owner: "CRO",
      confidentiality: "Confidential",
      displayOrder: 1,
    });
    expect(harness.get("bms.documents", docRes.docId)).toBeDefined();
    expect(harness.get("bms.meetingDocumentLinks", docRes.linkId)).toBeDefined();

    const verRes = await uploadDocumentVersionAtomic({
      meetingId: "MTG-A-1",
      documentRecordId: docRes.docId,
      documentId: docRes.docId,
      documentName: "Board Risk Paper",
      newVersion: "1.1",
      note: "Updated appendix",
      actorName: "Secretary A",
      requestId: "req-ver-1",
    });
    expect(harness.get("bms.documentVersions", verRes.versionId)).toBeDefined();
    expect(harness.get("bms.documents", docRes.docId)!.payload.version).toBe("1.1");

    harness.seed("bms.actionitems", "ACT-A-1", "tenant-a", { id: "ACT-A-1", action_id: "ACT-A-1", progress: "0%" });
    const progRes = await logActionFollowUpAtomically({
      tenantId: "tenant-a",
      recordId: "MTG-A-1",
      meetingId: "MTG-A-1",
      actionRecordId: "ACT-A-1",
      actionId: "ACT-A-1",
      nextStatus: "Completed",
      progressPct: 100,
      note: "Delivered",
      actorName: "Secretary A",
      requestId: "req-fup-1",
    });
    expect(progRes.receipt.state).toBe("committed");
    expect(harness.get("bms.actionitems", "ACT-A-1")!.payload.progress).toBe("100%");

    const fb = await submitMeetingFeedbackAtomic({
      meetingId: "MTG-A-1",
      meetingTitle: "Tenant A Board Meeting",
      rating: 5,
      anonymous: true,
      actorName: "Director A",
      comments: "Effective session",
      requestId: "req-fb-1",
    });
    expect(harness.get("bms.reviews", fb.feedbackId)!.payload.reviewer).toBe("Anonymous Director");
  });

  it("verifies full MT-01–41 functional acceptance matrix, canonical RBAC, modularization, and zero excluded names", () => {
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

    // Verify both MeetingContextualModals.tsx and meetingLifecycleService.ts remain slim modular barrels
    const modalBarrel = fs.readFileSync(
      path.resolve(process.cwd(), "src/app/pages/meetings/MeetingContextualModals.tsx"),
      "utf8",
    );
    const serviceBarrel = fs.readFileSync(
      path.resolve(process.cwd(), "src/app/services/meetings/meetingLifecycleService.ts"),
      "utf8",
    );
    expect(modalBarrel.split("\n").length).toBeLessThan(200);
    expect(serviceBarrel.split("\n").length).toBeLessThan(40);
    expect(modalBarrel).not.toMatch(/\bnadia\b/i);
    expect(serviceBarrel).not.toMatch(/\bnadia\b/i);

    const liveWorkspace = fs.readFileSync(
      path.resolve(process.cwd(), "src/app/pages/meetings/LiveMeetingWorkspace.tsx"),
      "utf8",
    );
    const liveSidebar = fs.readFileSync(
      path.resolve(process.cwd(), "src/app/pages/meetings/LiveSidebarPanels.tsx"),
      "utf8",
    );
    expect(liveWorkspace).not.toMatch(/`[a-z]+-\$\{Date\.now\(\)\}`/i);
    expect(liveSidebar).not.toMatch(/`[a-z]+-\$\{Date\.now\(\)\}`/i);
  });
});
