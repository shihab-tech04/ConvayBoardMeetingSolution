Warning: truncated output (original token count: 66821)
Total output lines: 4128

import React from "react";
import { useRegularMeetingVoting } from "./useRegularMeetingVoting";
import { ScopedVotingPanel } from "./ScopedVotingPanel";
import { requiresScopedVoting, blocksMeetingEndForVoting, unverifiedLocalRecusals } from "./votingIntegrationGates";
import { newVotingRequestId } from "../../services/supabase/regularMeetingVoting";
import { LIVE_MEETINGS_RELEASED } from "../../services/liveMeetingReleaseGate";
import "../../../styles/live-meeting-responsive.css";
import { useState, useEffect, useCallback, useMemo, useRef, type CSSProperties, type ReactNode } from "react";

import { toast } from "sonner";
import {
  Mic, MicOff, Video, VideoOff, Monitor, MonitorOff, Phone, PhoneOff,
  Users, MessageSquare, Hand, Smile, MoreHorizontal,
  Lock, Unlock, Radio, Play, Pause,
  Clock, CheckCircle, FileText, ArrowLeft, AlertCircle,
  Coffee, X, Maximize2, Minimize2,
  Signal, ChevronRight, ChevronLeft,
  Layers, BookOpen, Gavel,
  ThumbsUp, ThumbsDown, Minus, RotateCcw, Eye,
} from "lucide-react";
import {
  useMeetingRegistry, useDecisionRegistry, useActionItemRegistry,
  useMotionRegistry, useMinutesRegistry, useParticipantRegistry, useAgendaRegistry,
  useAttendanceRegistry, useQuorumEventRegistry, useResolutionRegistry,
  useVoteRegistry, useGovernanceRegistry, useParticipantGroupRegistry,
  useQuorumRuleRegistry, useMeetingInteractionRegistry, useLiveMeetingSessionRegistry,
  useMeetingAgendaLinkRegistry, useAgendaDocumentLinkRegistry, useDocumentRegistry,
  useDocumentVersionRegistry, useMeetingParticipantLinkRegistry,
} from "../../data/boardMeetingData";
import { useBmsUserRegistry } from "../../data/bmsUsers";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useDocumentCommentRegistry } from "../../data/documentWorkspaceData";
import type { DocumentCommentThread, CommentReply } from "../../data/documentWorkspaceData";
import { calculateMeetingQuorum, quorumStatusLabel } from "../../utils/quorumCalculation";
import { MeetingPreJoinPanel, type PreJoinRole } from "../../components/meetings/MeetingPreJoinPanel";
import { PreMeetingReadinessPanel } from "../../components/meetings/PreMeetingReadinessPanel";
import { DocumentWorkspaceRouter } from "../../components/documents/DocumentWorkspaceRouter";
import { getEditorProvider } from "../../components/documents/editor/DocumentEditorProvider";
import type { BoardDocument, Decision, Resolution, ActionItem, Minutes, LiveMeetingSession } from "../../data/boardMeetingData";
import { AppModal } from "../../components/modals/AppModal";
import { SavedMeetingTemplatePanel } from "./templateEngine/SavedMeetingTemplatePanel";
import { buildPhaseLinkedOptions } from "./templateEngine/phaseAnswerFields";
import { liveTemplateRoute } from "./templateEngine/savedTemplateActions";
import { hasSavedTemplateMetadata, mayViewSavedTemplate } from "./templateEngine/savedMeetingTemplate";
import { PrimaryButton } from "../../components/buttons/PrimaryButton";
import { SecondaryButton } from "../../components/buttons/SecondaryButton";
import { Button } from "../../components/buttons/Button";
import { SConfirmModal } from "../../components/modals/SConfirmModal";
import { MOTION_FORM_FIELDS, MINUTES_FORM_FIELDS } from "../boardMeetingFormFields";
import type { EntryFormValue } from "../../components/forms/EntryForm";
import { getAgendaDescription } from "../../utils/agendaDescription";
import { createActionRequestId, stableRecordId } from "../../services/meetings/durableActionRecovery";
import {
  LiveAgendaCommentsPanel,
  LiveAgendaMotionsSection,
  LiveClosureModal,
  LiveDecisionsOutcomes,
  LiveDecisionsTabPanel,
  LiveDocumentsTabPanel,
  LiveEntryModal,
  LiveQuickVotePanel,
  type LiveMotionItem,
} from "./LiveSidebarPanels";
import { convayAuth } from "../../services/supabase/convayAuth";
import { commitVerifiedMinutesCapture } from "./regularMeetingMinutesCaptureState";
import { createTemporaryAgendaAtomic, isAssignedTemporaryAgendaLeader } from "./temporaryAgendaPersistence";
import { reloadAccessSnapshot, useAccessSnapshot } from "../../services/supabase/convayAccess";
import { buildMeetingStartBatch } from "../../utils/meetingStartCommand";
import { LiveMeetingMedia } from "./LiveMeetingMedia";
import { OnlinePresenceTransition } from "./onlinePresenceTransition";
import {
  projectLiveMeetingAgendasAndDocs,
  resolveLiveMeetingDocumentSnapshots,
  type LiveResolvedDocumentEntry,
} from "../return-register/meetingAgendaProjection";
import { documentContentStore } from "../../services/repositories/documentContentStore";
import { RegularAttendanceTransitionQueue, ScopedAttendanceReadbackGate, type AttendanceReadbackTicket } from "./regularMeetingAttendanceQueue";
import { commitLiveAttendance, readLiveAttendance, type LiveAttendanceSnapshot } from "./regularMeetingAttendanceTransport";
import { canOfferRegularMeetingPublishing, savedRegularMeetingRole, type RegularMeetingRole } from "./regularMeetingRoleProjection";
import { canonicalLiveControlStatus, canonicalLiveStatusKey, requestedLiveSessionStatus } from "./regularMeetingSessionState";
import { resolveCanonicalOnlineRoomEntry } from "./onlineMeetingEntryState";
import { meetingStartWindowState } from "../../utils/meetingStartWindow";

// ─── Types ────────────────────────────────────────────────────────────────────

type MeetingCtrlStatus = "not-started" | "in-progress" | "paused" | "on-break" | "adjourned" | "ended";

// Spec-aligned attendance states (Section 6)
type AttendanceStatus  = "Not Joined" | "Present" | "Temporarily Away" | "Left" | "Excused" | "Recused";
const EMPTY_ATTENDANCE: Record<string, AttendanceStatus> = Object.freeze({});
const EMPTY_LIVE_MOTIONS: LiveMotion[] = [];
const EMPTY_LOCAL_BALLOTS: Record<string, Record<string, "For" | "Against" | "Abstain">> = Object.freeze({});
type AgendaStatus      = "Not Started" | "In Discussion" | "Completed" | "Deferred" | "Skipped";
type ViewMode          = "speaker" | "grid" | "document";
type PanelTab          = "agenda" | "documents" | "participants" | "motions" | "decisions" | "minutes" | "template";
type ConnectionQuality = "excellent" | "good" | "poor" | "offline";
type MyRole            = RegularMeetingRole;

interface VirtualParticipant {
  id: string;
  name: string;
  role: string;
  initials: string;
  isMuted: boolean;
  isCameraOff: boolean;
  isSpeaking: boolean;
  handRaised: boolean;
  connectionQuality: ConnectionQuality;
  isHost: boolean;
}

interface LiveAgendaItem {
  key: string;
  title: string;
  duration: number;
  purpose: string;
  presenter?: string;
  level?: number;
  parentKey?: string;
  description?: string;
  owner?: string;
}

type LiveMotion = LiveMotionItem;

interface ActiveVote {
  id: string;
  motionId: string | null;
  motionTitle: string;
  agendaItem: string;
  voteType: "Open" | "Secret Ballot" | "Show of Hands";
  threshold: string;
  thresholdPct: number;
  openedAt: string;
  openedBy: string;
  castVotes: Record<string, "For" | "Against" | "Abstain">;
  chairmanCastingVote?: "For" | "Against";
  status: "Open" | "Closed" | "Cancelled";
  result?: "Passed" | "Failed";
  votesFor: number;
  votesAgainst: number;
  abstentions: number;
  reopenHistory: Array<{ at: string; by: string; reason: string }>;
}

interface ChatMessage {
  id: string;
  from: string;
  text: string;
  time: string;
}

// ─── Persisted session state ──────────────────────────────────────────────────

interface LiveSession {
  ctrlStatus: MeetingCtrlStatus;
  elapsed: number;
  activeIdx: number;
  agendaStatuses: Record<number, AgendaStatus>;
  notes: Record<number, string>;
  motions: LiveMotion[];
  attendance: Record<string, AttendanceStatus>;
  activeVote: ActiveVote | null;
  timeline: Record<string, string>;
  /** agenda-specific recusals: agendaKey → userId[] */
  agendaRecusals: Record<string, string[]>;
}

function loadSession(meetingId: string | undefined): LiveSession {
  const empty: LiveSession = {
    ctrlStatus: "not-started", elapsed: 0, activeIdx: 0,
    agendaStatuses: {}, notes: {}, motions: [],
    attendance: {}, activeVote: null, timeline: {},
    agendaRecusals: {},
  };
  if (!meetingId) return empty;
  try {
    const raw = localStorage.getItem(`bms.live.${meetingId}`);
    if (!raw) return empty;
    return { ...empty, ...JSON.parse(raw) };
  } catch { return empty; }
}

function saveSession(meetingId: string, session: LiveSession) {
  try { localStorage.setItem(`bms.live.${meetingId}`, JSON.stringify(session)); } catch { /* quota */ }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function mkId(prefix: string): string {
  return stableRecordId(prefix, "live", createActionRequestId());
}
function fmtTime(secs: number): string {
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
function nowISO(): string { return new Date().toISOString(); }
function fmtClock(): string {
  return new Date().toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: true });
}
const INITIALS = (name: string) => name.split(" ").map(w => w[0]).join("").slice(0, 2).toUpperCase();

// ─── ParticipantPanel — isolated so useState is never called inside an IIFE ──

const PFILTER = ["All", "Present", "Not Joined", "Temporarily Away", "Left", "Excused"] as const;
type PFilter = typeof PFILTER[number];
type PEntry = { id: string; name: string; role: string; category: "quorum" | "general"; isRequired: boolean; votingEligible: boolean; initials: string };

function ParticipantPanel({ entries, attendanceMap, activeStates, quorumMet, quorumLabel, eligibleCount, requiredCount, canUpdate, isEnded, onSetAttendance, agendaKey, agendaRecusedIds, onToggleAgendaRecusal, scopedRecusal, recusalBusy, retryDisabled, unverifiedAgendaRecusedIds, actorId, canRecuseSelf, retryRecusal }: {
  entries: PEntry[];
  attendanceMap: Record<string, string>;
  activeStates: string[];
  quorumMet: boolean;
  quorumLabel: string;
  eligibleCount: number;
  requiredCount: number;
  canUpdate: boolean;
  isEnded: boolean;
  onSetAttendance: (id: string, status: string) => void;
  agendaKey: string;
  agendaRecusedIds: Set<string>;
  onToggleAgendaRecusal: (userId: string) => void;
  scopedRecusal: boolean;
  recusalBusy: boolean;
  retryDisabled: boolean;
  unverifiedAgendaRecusedIds: Set<string>;
  actorId: string;
  canRecuseSelf: boolean;
  retryRecusal?: () => void;
}) {
  const [filter, setFilter] = useState<PFilter>("All");
  const filtered = entries.filter(e => filter === "All" || (attendanceMap[e.id] ?? "Not Joined") === filter);
  const qEntries = filtered.filter(e => e.category === "quorum");
  const gEntries = filtered.filter(e => e.category === "general");
  const renderRow = (e: PEntry) => {
    const status = attendanceMap[e.id] ?? "Not Joined";
    const active = activeStates.includes(status);
    const isAgendaRecused = agendaRecusedIds.has(e.id);
    const needsConfirmation = unverifiedAgendaRecusedIds.has(e.id) && !isAgendaRecused;
    return (
      <div key={e.id} style={{ padding: "0.45rem 0.5rem", borderRadius: "6px", background: "#1e293b", border: `1px solid ${isAgendaRecused ? "#7c3aed" : "#334155"}`, display: "flex", alignItems: "center", gap: "0.4rem" }}>
        <div style={{ width: 28, height: 28, borderRadius: "50%", background: active ? "#22c55e" : "#334155", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "0.65rem", fontWeight: 700, color: "#fff", flexShrink: 0 }}>{e.initials}</div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <p style={{ margin: 0, fontSize: "0.75rem", fontWeight: 600, color: "#f1f5f9", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{e.name}</p>
          <p style={{ margin: 0, fontSize: "0.62rem", color: "#64748b" }}>
            {e.role}{e.isRequired ? " · Required" : ""}{e.votingEligible ? " · Voting" : ""}
            {isAgendaRecused && <span style={{ marginLeft: "0.3rem", color: "#a78bfa", fontWeight: 700 }}>· Agenda-Recused</span>}
            {needsConfirmation && <span style={{ marginLeft: "0.3rem", color: "#fbbf24", fontWeight: 700 }}>· Recusal needs confirmation</span>}
          </p>
        </div>
        {agendaKey && (canUpdate || (scopedRecusal && canRecuseSelf && e.id === actorId)) && !isEnded && (
          <button
            type="button"
            disabled={scopedRecusal && (recusalBusy || isAgendaRecused)}
            title={isAgendaRecused && scopedRecusal ? "Restoration requires an approved review policy" : isAgendaRecused ? "Restore voting rights for this agenda item" : "Recuse from this agenda item only"}
            onClick={() => onToggleAgendaRecusal(e.id)}
            style={{ fontSize: "0.6rem", padding: "0.12rem 0.35rem", borderRadius: "4px", border: `1px solid ${isAgendaRecused ? "#7c3aed" : "#475569"}`, background: isAgendaRecused ? "#4c1d95" : "transparent", color: isAgendaRecused ? "#c4b5fd" : "#64748b", cursor: "pointer", flexShrink: 0, whiteSpace: "nowrap" }}
          >
            {isAgendaRecused ? "Restore" : needsConfirmation ? "Confirm recusal" : "Recuse"}
          </button>
        )}
        <select value={status} onChange={ev => onSetAttendance(e.id, ev.target.value)} disabled={isEnded || !canUpdate} style={{ fontSize: "0.66rem", padding: "0.15rem 0.25rem", borderRadius: "4px", border: "1px solid #334155", background: "#0f172a", color: "#94a3b8", cursor: "pointer" }}>
          {["Not Joined", "Present", "Temporarily Away", "Left", "Excused", "Recused"].map(o => <option key={o} value={o}>{o}</option>)}
        </select>
      </div>
    );
  };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem", flexShrink: 0 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <p style={{ fontSize: "0.75rem", fontWeight: 700, color: "#94a3b8", letterSpacing: "0.02em", margin: 0 }}>Participants ({entries.length})</p>
        <p style={{ margin: 0, fontSize: "0.68rem", padding: "0.12rem 0.4rem", borderRadius: 9999, background: quorumMet ? "#14532d" : "#7f1d1d", color: quorumMet ? "#22c55e" : "#ef4444", fontWeight: 600 }}>{quorumLabel}</p>
      </div>
      {retryRecusal && <button type="button" disabled={retryDisabled} onClick={retryRecusal}>Retry same recusal request</button>}
      <p style={{ fontSize: "0.65rem", color: "#64748b", margin: 0 }}>Present eligible: {eligibleCount} · Required: {requiredCount}</p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "0.25rem", margin: "0.2rem 0" }}>
        {PFILTER.map(f => <button key={f} type="button" onClick={() => setFilter(f)} style={{ padding: "0.15rem 0.4rem", borderRadius: 9999, fontSize: "0.65rem", fontWeight: filter === f ? 700 : 400, background: filter === f ? "var(--color-primary)" : "#334155", color: filter === f ? "var(--color-text-on-primary, #fff)" : "#94a3b8", border: "none", cursor: "pointer" }}>{f}</button>)}
      </div>
      {qEntries.length > 0 && <><p style={{ fontSize: "0.68rem", fontWeight: 700, color: "#94a3b8", margin: "0.2rem 0 0" }}>Quorum Members</p>{qEntries.map(renderRow)}</>}
      {gEntries.length > 0 && <><p style={{ fontSize: "0.68rem", fontWeight: 700, color: "#94a3b8", margin: "0.35rem 0 0" }}>General Members</p>{gEntries.map(renderRow)}</>}
      {entries.length === 0 && <p style={{ fontSize: "0.75rem", color: "#475569", textAlign: "center", padding: "1rem 0" }}>No meeting participants are configured.</p>}
      {entries.length > 0 && filtered.length === 0 && <p style={{ fontSize: "0.75rem", color: "#475569", textAlign: "center", padding: "1rem 0" }}>No participants match this filter.</p>}
    </div>
  );
}

function parseQuorumPct(raw: string | undefined, memberCount: number): number {
  if (!raw) return 0.6;
  const pctMatch = raw.match(/(\d+(?:\.\d+)?)%/);
  if (pctMatch) { const n = parseFloat(pctMatch[1]); return n > 1 ? n / 100 : n; }
  const memberMatch = raw.match(/^(\d+)\s*members?/i);
  if (memberMatch && memberCount > 0) return parseInt(memberMatch[1]) / memberCount;
  return 0.6;
}

function calcThresholdPct(threshold: string): number {
  switch (threshold) {
    case "Simple Majority": return 0.5;
    case "Two-Thirds":      return 2 / 3;
    case "Three-Quarters":  return 0.75;
    case "Unanimous":       return 1.0;
    default:                return 0.5;
  }
}

// Role permissions
const canControl  = (r: MyRole) => ["Chairperson", "Administrator"].includes(r);
const canRecord   = (r: MyRole) => ["Chairperson", "Company Secretary", "Administrator"].includes(r);
const canVote     = (r: MyRole) => ["Chairperson", "Board Member", "Independent Director", "Administrator"].includes(r);
const isObserver  = (r: MyRole) => ["Observer", "Guest", "Presenter"].includes(r);

const LIVE_ROLES: MyRole[] = ["Chairperson", "Company Secretary", "Board Member", "Independent Director", "Presenter", "Observer", "Guest", "Administrator"];

// ─── Defaults ─────────────────────────────────────────────────────────────────


const CLOSURE_CHECKLIST = [
  { key: "agenda_complete",   label: "All agenda items addressed (completed, deferred, or skipped)" },
  { key: "decisions_noted",   label: "All decisions have been recorded" },
  { key: "actions_assigned",  label: "Action items have been assigned with due dates" },
  { key: "quorum_maintained", label: "Quorum was maintained throughout the meeting" },
  { key: "minutes_assigned",  label: "Minute-taker confirmed for post-meeting minutes" },
  { key: "next_meeting",      label: "Date of next meeting noted or deferred" },
];

const CONNECTION_COLOR: Record<ConnectionQuality, string> = {
  excellent: "#22c55e", good: "#f59e0b", poor: "#ef4444", offline: "#94a3b8",
};

const REACTIONS = ["👍", "👏", "❤️", "😄", "🤔", "🙋"];


// ─── Participant Tile ─────────────────────────────────────────────────────────

function ParticipantTile({ p, isActive, size = "normal" }: { p: VirtualParticipant; isActive?: boolean; size?: "normal" | "large" | "small" }) {
  const sz = size === "large" ? 80 : size === "small" ? 32 : 52;
  const nameSz = size === "large" ? "0.9rem" : size === "small" ? "0.65rem" : "0.75rem";
  const roleSz = size === "small" ? "0.6rem" : "0.68rem";
  return (
    <div style={{ position: "relative", borderRadius: "10px", overflow: "hidden", background: "#1e293b", ...(size === "large" ? { flex: 1 } : { aspectRatio: "16/9" }), display: "flex", alignItems: "center", justifyContent: "center", border: isActive ? "2px solid var(--color-primary)" : "2px solid transparent" }}>
      <div style={{ width: sz, height: sz, borderRadius: "50%", background: p.isCameraOff ? "var(--color-primary)" : `hsl(${p.id.charCodeAt(1) * 30},40%,30%)`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: `${sz * 0.35}px`, fontWeight: 700, color: p.isCameraOff ? "var(--color-text-on-primary, #fff)" : "#fff" }}>
        {p.initials}
      </div>
      <div style={{ position: "absolute", bottom: 0, left: 0, right: 0, padding: "0.3rem 0.5rem", background: "linear-gradient(transparent, rgba(0,0,0,0.7))", display: "flex", alignItems: "flex-end", justifyContent: "space-between" }}>
        <div style={{ minWidth: 0 }}>
          <p style={{ margin: 0, fontSize: nameSz, fontWeight: 600, color: "#fff", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{size === "small" ? p.initials : p.name.split(" ").slice(-2).join(" ")}</p>
          {size !== "small" && <p style={{ margin: 0, fontSize: roleSz, color: "#94a3b8" }}>{p.role}</p>}
        </div>
        <div style={{ display: "flex", gap: "0.25rem", flexShrink: 0 }}>
          {p.isMuted    && <MicOff  size={size === "small" ? 10 : 12} style={{ color: "#ef4444" }} />}
          {p.isSpeaking && <Mic     size={size === "small" ? 10 : 12} style={{ color: "#22c55e" }} />}
          {p.handRaised && <Hand    size={size === "small" ? 10 : 12} style={{ color: "#f59e0b" }} />}
          {size !== "small" && <Signal size={12} style={{ color: CONNECTION_COLOR[p.connectionQuality] }} />}
        </div>
      </div>
      {p.isHost && size !== "small" && (
        <div style={{ position: "absolute", top: "0.3rem", left: "0.3rem", padding: "0.15rem 0.4rem", borderRadius: "4px", background: "rgba(139,92,246,0.9)", fontSize: "0.62rem", fontWeight: 700, color: "#fff" }}>HOST</div>
      )}
    </div>
  );
}

// ─── DocCommentCard ───────────────────────────────────────────────────────────

function DocCommentCard({ thread, currentUser, onReply, onResolve }: {
  thread: DocumentCommentThread;
  currentUser: string;
  onReply: (threadId: string, body: string) => void;
  onResolve: () => void;
}) {
  const [replyOpen, setReplyOpen] = useState(false);
  const [replyBody, setReplyBody] = useState("");
  const isResolved = thread.status === "resolved";
  const submit = () => {
    if (!replyBody.trim()) return;
    onReply(thread.id, replyBody.trim());
    setReplyBody("");
    setReplyOpen(false);
  };
  return (
    <div style={{ padding: "0.6rem 0.7rem", borderRadius: "7px", background: isResolved ? "#0f172a" : "#1e293b", border: `1px solid ${isResolved ? "#1e293b" : "#334155"}`, opacity: isResolved ? 0.6 : 1 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "0.4rem", marginBottom: "0.3rem" }}>
        <span style={{ fontSize: "0.68rem", fontWeight: 700, color: "#e2e8f0" }}>{thread.created_by}</span>
        <div style={{ display: "flex", gap: "0.3rem", flexShrink: 0 }}>
          <button onClick={onResolve} title={isResolved ? "Reopen" : "Resolve"} style={{ background: "none", border: "none", cursor: "pointer", fontSize: "0.6rem", color: isResolved ? "#22c55e" : "#64748b", padding: "0 2px" }}>
            {isResolved ? "✓ Resolved" : "Resolve"}
          </button>
        </div>
      </div>
      <p style={{ margin: "0 0 0.4rem", fontSize: "0.73rem", color: "#94a3b8", lineHeight: 1.5 }}>{thread.body}</p>
      {thread.replies.map(r => (
        <div key={r.id} style={{ marginLeft: "0.6rem", paddingLeft: "0.6rem", borderLeft: "2px solid #334155", marginTop: "0.35rem" }}>
          <span style={{ fontSize: "0.62rem", fontWeight: 700, color: "#cbd5e1" }}>{r.author}</span>
          <p style={{ margin: "0.1rem 0 0", fontSize: "0.7rem", color: "#94a3b8" }}>{r.body}</p>
        </div>
      ))}
      {!isResolved && (
        replyOpen ? (
          <div style={{ marginTop: "0.4rem", display: "flex", gap: "0.35rem" }}>
            <input value={replyBody} onChange={e => setReplyBody(e.target.value)} onKeyDown={e => e.key === "Enter" && submit()} placeholder="Reply…" style={{ flex: 1, padding: "0.25rem 0.4rem", fontSize: "0.68rem", borderRadius: "4px", border: "1px solid #334155", background: "#0f172a", color: "#f1f5f9" }} />
            <button onClick={submit} style={{ padding: "0.25rem 0.5rem", borderRadius: "4px", background: "var(--color-primary)", color: "var(--color-text-on-primary, #fff)", border: "none", cursor: "pointer", fontSize: "0.65rem", fontWeight: 600 }}>Send</button>
            <button onClick={() => setReplyOpen(false)} style={{ padding: "0.25rem 0.4rem", borderRadius: "4px", background: "#334155", color: "#94a3b8", border: "none", cursor: "pointer", fontSize: "0.65rem" }}>✕</button>
          </div>
        ) : (
          <button onClick={() => setReplyOpen(true)} style={{ marginTop: "0.35rem", background: "none", border: "none", cursor: "pointer", color: "#60a5fa", fontSize: "0.65rem", padding: 0 }}>Reply</button>
        )
      )}
    </div>
  );
}

// ─── Main Component ───────────────────────────────────────────────────────────

export type LiveMeetingEntryAction =
  | "start_meeting"
  | "join_meeting"
  | "rejoin_meeting"
  | "continue_meeting"
  | "resume_meeting"
  | "resume_after_break";

interface LiveMeetingWorkspaceProps {
  meetingId: string;
  entryAction?: LiveMeetingEntryAction;
  onClose: () => void;
  openedFrom?: string;
}

export function LiveMeetingWorkspace({ meetingId, entryAction, onClose, openedFrom: _openedFrom }: LiveMeetingWorkspaceProps) {

  // ── Registries ────────────────────────────────────────────────────────────
  const { items: meetings, refresh: refreshMeetings } = useMeetingRegistry();
  const { items: decisionItems,    add: addDecision }                    = useDecisionRegistry();
  const { items: actionItems,      add: addAction }                      = useActionItemRegistry();
  const { items: motionItems, add: addMotionRec, refresh: refreshMotionRecords } = useMotionRegistry();
  const {                          add: addMinutes }                      = useMinutesRegistry();
  const { items: resolutionItems,  add: addResolution }                  = useResolutionRegistry();
  const { items: voteItems, refresh: refreshVoteRecords } = useVoteRegistry();
  const { items: allParticipants }                                       = useParticipantRegistry();
  const { items: allAgendaItems, refresh: refreshAgendaItems }           = useAgendaRegistry();
  const { items: meetingAgendaLinks }                                    = useMeetingAgendaLinkRegistry();
  const { items: agendaDocLinks }                                        = useAgendaDocumentLinkRegistry();
  const { items: allDocuments }                                          = useDocumentRegistry();
  const { items: allDocVersions }                                        = useDocumentVersionRegistry();
  const { items: docCommentThreads, add: addDocThread, update: updateDocThread } = useDocumentCommentRegistry();
  const { items: interactionItems, add: addInteraction, refresh: refreshInteractions } = useMeetingInteractionRegistry();
  const { items: liveSessions, refresh: refreshLiveSessions } = useLiveMeetingSessionRegistry();
  const { items: attendanceItems, add: addAttendanceRec, update: updateAttendanceRec, refresh: refreshAttendanceRec } = useAttendanceRegistry();
  const { add: addQuorumEvent, refresh: refreshQuorumEvents }              = useQuorumEventRegistry();
  const { items: govBodies }                                             = useGovernanceRegistry();
  const { items: partGroups }                                            = useParticipantGroupRegistry();
  const { items: quorumRules }                                           = useQuorumRuleRegistry();
  const { items: allParticipantLinks }                                   = useMeetingParticipantLinkRegistry();
  const { items: bmsUsers }                                              = useBmsUserRegistry();
  const currentUser                                                      = useCurrentUser();
  const access = useAccessSnapshot();
  useEffect(() => {
    if (!access.loaded && !access.error) void reloadAccessSnapshot().catch(() => undefined);
  }, [access.loaded, access.error]);

  // Deduplicate provider callbacks per authenticated meeting workspace.
  // Server-backed attendance/quorum authority remains a separate integration gate.
  const onlinePresence = useMemo(() => new OnlinePresenceTransition(), [meetingId, currentUser.id]);
  const meeting = meetings.find(m => m.meeting_id === meetingId);
  const isOnlineMeeting = LIVE_MEETINGS_RELEASED && (meeting?.mode === "Virtual" || meeting?.mode === "Hybrid");
  // Never request a live-attendance readback until SQL confirms an active room.
  // The attendance gateway correctly rejects meetings that have not started.
  const canonicalRoomEntry = resolveCanonicalOnlineRoomEntry(
    meeting?.approval_status,
    liveSessions.filter(session => session.meeting_id === meetingId),
  );
  const hasCanonicalOnlineSession = isOnlineMeeting && canonicalRoomEntry.canJoin;

  // Build participant list from registry — no synthetic defaults
  const baseParticipants: VirtualParticipant[] = (() => {
    // Resolve signed-in voter IDs from the SQL-backed meeting participant links first.
    const linksForMeeting = allParticipantLinks.filter(l => l.meeting_id === meetingId);
    if (linksForMeeting.length > 0) {
      return linksForMeeting.map(l => {
        const user = bmsUsers.find(u => u.id === l.user_id);
        const name = user?.name ?? l.user_id;
        return {
          id: l.user_id, name, role: l.participant_type,
          initials: INITIALS(name),
          isMuted: false, isCameraOff: false, isSpeaking: false, handRaised: false,
          connectionQuality: "good" as ConnectionQuality, isHost: l.participant_type === "Chairperson",
        };
      });
    }
    // Legacy participant entries are display-only if canonical links are absent.
    // They must never grant ballot eligibility without a real linked user.
    const fromReg = allParticipants.filter(p => p.meeting_id === meetingId);
    if (fromReg.length > 0) {
      return fromReg.map(p => ({
        id: p.participant_id, name: p.name, role: p.role, initials: INITIALS(p.name),
        isMuted: false, isCameraOff: false, isSpeaking: false, handRaised: false,
        connectionQuality: "good" as ConnectionQuality, isHost: p.role === "Chairperson",
      }));
    }
    return []; // no canonical data — empty state shown in UI
  })();

  const activeTenantId =
    ((meeting as { tenant_id?: string | null } | undefined)?.tenant_id ??
      (currentUser as { tenant_id?: string | null }).tenant_id ??
      null) || null;
  const liveAgendaProjection = useMemo(
    () =>
      projectLiveMeetingAgendasAndDocs({
        meetingId: meetingId ?? "",
        meetingAgendaLinks,
        allAgendaItems,
        agendaDocLinks,
        activeTenantId,
      }),
    [meetingId, meetingAgendaLinks, allAgendaItems, agendaDocLinks, activeTenantId],
  );
  const hasUnavailableStudioSnapshots = liveAgendaProjection.unavailableStudioAgendaIds.length > 0;
  const agendaItems: LiveAgendaItem[] = liveAgendaProjection.agendaItems;
  const projectedAgendaDocLinks = liveAgendaProjection.docLinks;
  const liveDocsAuthorized = !access.error;
  const meetingResolvedDocs = useMemo(
    () =>
      resolveLiveMeetingDocumentSnapshots({
        docLinks: projectedAgendaDocLinks,
        allDocuments,
        allVersions: allDocVersions,
        activeTenantId,
        authorizedAccess: liveDocsAuthorized,
      }),
    [projectedAgendaDocLinks, allDocuments, allDocVersions, activeTenantId, liveDocsAuthorized],
  );

  // ── Governance quorum ──────────────────────────────────────────────────────
  const govBody    = govBodies.find(g => g.body_name === meeting?.committee);
  const partGroup  = partGroups.find(g => g.governance_body === meeting?.committee && g.group_type === "Voting Members");
  const govQuorumRule = quorumRules.find(r => r.body_name === meeting?.committee && r.status === "Active");
  const memberCount = parseInt(partGroup?.member_count ?? govBody?.member_count ?? "0") || baseParticipants.length;
  // Priority: QuorumRule registry → participant group rule → governance body requirement → default 60%
  const quorumPct   = parseQuorumPct(govQuorumRule?.quorum_percent ?? partGroup?.quorum_rule ?? govBody?.quorum_requirement, memberCount);

  // ── Canonical participant links ────────────────────────────────────────────
  const meetingLinks = allParticipantLinks.filter(l => l.meeting_id === meetingId);

  // ── Resolve the canonical current-user participant relationship ───────────
  const myLinks = meetingLinks.filter(l => l.user_id === currentUser.id);
  const myLink = myLinks[0];
  const leaderById = [meeting?.created_by, meeting?.chairperson,
    meeting?.secretary, meeting?.organizer].some(id => !!id && id === currentUser.id);
  // Unknown and conflicting saved roles must never be promoted to Board Member.
  // Online leaders are derived from authenticated IDs, not display names.
  const myRole: MyRole = (() => {
    if (myLink) {
      if (myLinks.length > 1 && !myLinks.every(link =>
        canOfferRegularMeetingPublishing([link], true, false, false))) return "Observer";
      return savedRegularMeetingRole(myLink.participant_type);
    }
    if (meeting?.chairperson === currentUser.id ||
      (!isOnlineMeeting && meeting?.chairperson === currentUser.name)) return "Chairperson";
    if (meeting?.secretary === currentUser.id ||
      (!isOnlineMeeting && meeting?.secretary === currentUser.name)) return "Company Secretary";
    if (meeting?.organizer === currentUser.id || meeting?.created_by === currentUser.id ||
      (!isOnlineMeeting && meeting?.organizer === currentUser.name)) return "Administrator";
    return "Observer";
  })();

  // The single Super Admin has full Maker/Checker authority even when the
  // optional meeting-participant role is not Chairperson or Secretary.
  // Restricted users still depend on their actual meeting roles; the API/SQL
  // performs the authoritative per-action permission check.
  const hasGrant = (code: string) => access.loaded &&
    (access.is_super_admin || access.effective_permissions.includes(code));
  const hasLeadership = access.is_super_admin || canRecord(myRole);
  // Match user-facing controls to the actual SQL permission catalogue.
  const canRecordMeeting = hasLeadership && hasGrant("mtg_start");
  const canManageVotes = canRecordMeeting && hasGrant("mtg_join");
  const canControlMeeting = (access.is_super_admin || canControl(myRole)) &&
    hasGrant("mtg_start") && hasGrant("mtg_update");
  const canManageAgenda = hasLeadership && hasGrant("mtg_update");
  const canCreateTemporaryAgenda = canManageAgenda && hasGrant("agd_submit") && hasGrant("mtg_join") && hasGrant("mtg_view") &&
    isAssignedTemporaryAgendaLeader(meeting,currentUser.id);
  const canEditAttendance = hasLeadership && hasGrant("mtg_attendance");
  const canDraftMinutes = hasLeadership && hasGrant("min_create");
  // The trusted token issuer independently enforces real media permissions.
  const canPublishMedia = !isOnlineMeeting
    || (access.loaded && canOfferRegularMeetingPublishing(
      myLinks, hasGrant("mtg_join"), access.is_super_admin, leaderById,
    ));
  const canOfferScreenShare = canPublishMedia;
  // Full system administration does not grant ballot eligibility; real
  // membership, attendance and recusal checks still apply.

  // ── Load persisted session ─────────────────────────────────────────────────
  const initSession = loadSession(meetingId);
  const [ctrlStatus,     setCtrlStatusRaw]    = useState<MeetingCtrlStatus>(initSession.ctrlStatus);
  const [elapsed,        setElapsed]          = useState(initSession.elapsed);
  const [activeIdx,      setActiveIdx]        = useState(initSession.activeIdx);
  const [agendaStatuses, setAgendaStatuses]   = useState<Record<number, AgendaStatus>>(initSession.agendaStatuses);
  const [notes,          setNotes]            = useState<Record<number, string>>(initSession.notes);
  const votingRelease = import.meta.env.VITE_CONVAY_TRANSACTIONAL_VOTING_ENABLED === "true";
  const votingSessions = liveSessions.filter(session => session.meeting_id === meetingId && ["active", "paused"].includes(session.session_status));
  const votingSessionId = votingSessions.length === 1 && access.loaded && !access.error ? votingSessions[0].id : "";
  const votingAccessKey = JSON.stringify([access.loaded, !!access.error, access.is_super_admin, [...access.effective_permissions].sort(), [...access.user_role_ids].sort(), [...(access.company_admin_tenant_ids ?? [])].sort()]);
  const scopedVoting = useRegularMeetingVoting(votingRelease, meetingId ?? "", votingSessionId, currentUser.id, votingAccessKey);
  const scopedVotingRequired = requiresScopedVoting(votingRelease, scopedVoting.mode);
  const [legacyMotions, setMotions] = useState<LiveMotion[]>(initSession.motions);
  const motions = scopedVotingRequired ? EMPTY_LIVE_MOTIONS : legacyMotions;
  // Online attendance is never restored from browser-local session cache.
  const [physicalAttendance, setAttendanceMap] = useState<Record<string, AttendanceStatus>>(isOnlineMeeting ? {} : initSession.attendance);
  const onlineRosterKey = meetingLinks.map(link => link.user_id).join("|");
  const onlineAttendanceTarget = meetingLinks.find(link => link.user_id === currentUser.id)?.user_id
    ?? (canEditAttendance ? meetingLinks[0]?.user_id : "");
  const onlineSessionId = hasCanonicalOnlineSession
    ? liveSessions.find(session => session.meeting_id === meetingId
      && ["active", "paused"].includes(session.session_status))?.id ?? ""
    : "";
  // Reuse an epoch only while the same authenticated actor, room, roster and
  // effective access remain current. Returning to a previous room creates a
  // NEW epoch; an old async result cannot become current again.
  const attendanceAccessKey = JSON.stringify([access.is_super_admin,
    [...access.effective_permissions].sort(), [...access.user_role_ids].sort(),
    [...(access.company_admin_tenant_ids ?? [])].sort(), canEditAttendance]);
  const canReadOnlineAttendance = access.loaded && !access.error && hasGrant("mtg_view")
    && (canEditAttendance || hasGrant("mtg_join"));
  const attendanceGate = useMemo(() => isOnlineMeeting && canReadOnlineAttendance
    && onlineSessionId && onlineAttendanceTarget && currentUser.id && meetingId
    ? new ScopedAttendanceReadbackGate(meetingId, onlineSessionId, currentUser.id) : null,
    [isOnlineMeeting, canReadOnlineAttendance, onlineSessionId, onlineAttendanceTarget,
      currentUser.id, meetingId, onlineRosterKey, attendanceAccessKey]);
  const activeAttendanceGate = useRef(attendanceGate);
  activeAttendanceGate.current = attendanceGate;
  useEffect(() => {
    activeAttendanceGate.current = attendanceGate;
    return () => {
      if (activeAttendanceGate.current === attendanceGate) activeAttendanceGate.current = null;
    };
  }, [attendanceGate]);
  const [onlineAttendance, setOnlineAttendance] = useState<{
    gate: ScopedAttendanceReadbackGate; snapshot: LiveAttendanceSnapshot;
  } | null>(null);
  // Mask retired state during render, not merely after the next effect.
  const verifiedOnlineAttendance = attendanceGate && onlineAttendance?.gate === attendanceGate
    ? onlineAttendance.snapshot : null;
  const attendanceMap = isOnlineMeeting
    ? (verifiedOnlineAttendance?.attendanceMap as Record<string, AttendanceStatus> | undefined) ?? EMPTY_ATTENDANCE
    : physicalAttendance;
  const serverQuorum = isOnlineMeeting ? verifiedOnlineAttendance?.quorum ?? null : null;
  // Confirmed LiveKit transitions can arrive before the preceding SQL ACK.
  // Never discard a later Left/rejoin while Present is still pending.
  const attendanceQueue = useMemo(() => new RegularAttendanceTransitionQueue(), [attendanceGate, meetingId, currentUser.id]);
  const [legacyActiveVote, setActiveVote] = useState<ActiveVote | null>(initSession.activeVote);
  const activeVote = scopedVotingRequired ? null : legacyActiveVote;
  const [timeline,       setTimeline]         = useState<Record<string, string>>(initSession.timeline);
  const [agendaRecusals, setAgendaRecusals]   = useState<Record<string, string[]>>(initSession.agendaRecusals);
  const unverifiedRecusals = useMemo(
    () => scopedVotingRequired ? unverifiedLocalRecusals(agendaRecusals, scopedVoting.workspace?.recusals ?? []) : {},
    [agendaRecusals, scopedVoting.workspace, scopedVotingRequired],
  );
  const hasUnverifiedRecusals = Object.keys(unverifiedRecusals).length > 0;
  const applyVerifiedAttendance = useCallback((snapshot: LiveAttendanceSnapshot, ticket: AttendanceReadbackTicket) => {
    const gate = activeAttendanceGate.current;
    if (!gate || !gate.accept(ticket, snapshot.meetingId, snapshot.quorum.revision)) return;
    setOnlineAttendance({ gate, snapshot });
  }, []);
  const invalidateVerifiedAttendance = useCallback((ticket: AttendanceReadbackTicket) => {
    const gate = activeAttendanceGate.current;
    if (!gate || !gate.reject(ticket)) return false;
    setOnlineAttendance(null);
    return true;
  }, []);

  // The online workspace reads SQL authority on entry and after other actors'
  // changes. Visibility and polling are read-only; no cache may re-enable quorum.
  useEffect(() => {
    if (!isOnlineMeeting || !access.loaded || !meetingId) return;
    if (!hasCanonicalOnlineSession) {
      setOnlineAttendance(null);
      return;
    }
    const gate = attendanceGate;
    const target = onlineAttendanceTarget;
    if (!gate || !target) {
      setOnlineAttendance(null);
      return;
    }
    let cancelled = false;
    const refresh = async () => {
      if (document.visibilityState === "hidden" || activeAttendanceGate.current !== gate) return;
      const ticket = gate.begin();
      try {
        const saved = await readLiveAttendance(meetingId, target);
        if (!cancelled) applyVerifiedAttendance(saved, ticket);
      } catch (error) {
        if (!cancelled && invalidateVerifiedAttendance(ticket)) {
          toast.error(error instanceof Error ? error.message : "Authoritative attendance unavailable.");
        }
      }
    };
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 12000);
    const onVisible = () => { if (!cancelled) void refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [isOnlineMeeting, access.loaded, meetingId, attendanceGate, onlineAttendanceTarget,
    applyVerifiedAttendance, invalidateVerifiedAttendance, hasCanonicalOnlineSession]);

  const isVotingEligible = useCallback((participantId: string) => {
    if (!participantId || !meetingLinks.some(link => link.user_id === participantId && link.voting_eligible)) return false;
    const status = attendanceMap[participantId] ?? "Not Joined";
    if (!ACTIVE_STATES.includes(status) || status === "Recused") return false;
    const agendaKey = agendaItems[activeIdx]?.key ?? "";
    return !(agendaRecusals[agendaKey] ?? []).includes(participantId);
  }, [meetingLinks, attendanceMap, agendaItems, activeIdx, agendaRecusals]);
  const canCastOwnBallot = hasGrant("mtg_join") && canVote(myRole) &&
    isVotingEligible(currentUser.id);
  // Transient UI — not persisted
  const [viewerDoc,      setViewerDoc]        = useState<BoardDocument | null>(null);

  // Status map for meeting registry (approval_status field)
  const CTRL_TO_APPROVAL: Record<MeetingCtrlStatus, string> = {
    "not-started": "Scheduled",
    "in-progress": "In Progress",
    "paused":      "Paused",
    "on-break":    "On Break",
    "adjourned":   "Adjourned",
    "ended":       "Awaiting Minutes",
  };

  // The meeting and its canonical live-session status must commit together.
  // Never move the UI to a new control state before the atomic SQL write succeeds.
  const statusRequestPending = useRef(false);
  const [statusBusy, setStatusBusy] = useState(false);
  const setCtrlStatus = useCallback(async (nextStatus: MeetingCtrlStatus): Promise<boolean> => {
    if (statusRequestPending.current || !meeting || !meetingId || !canControlMeeting) return false;
    if (nextStatus === "not-started" || nextStatus === "ended") return false;
    const session = liveSessions.find(item => item.meeting_id === meetingId && item.session_status !== "ended");
    if (!session) {
      toast.error("The live session has not loaded. Refresh before changing meeting status.");
      return false;
    }
    // Verify the server-backed session is in a state that permits this exact
    // transition. A stale or repeated command must never manufacture an event.
    let sessionStatus: "active" | "paused";
    try {
      sessionStatus = requestedLiveSessionStatus(session.session_status, nextStatus);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Refresh the session before continuing.");
      return false;
    }
    statusRequestPending.current = true;
    setStatusBusy(true);
    try {
      await convayAuth.applyBatch([
        { entity_key: "bms.meetings", action: "update", record_id: meeting.id,
          payload: { approval_status: CTRL_TO_APPROVAL[nextStatus] } },
        { entity_key: "bms.liveSessions", action: "update", record_id: session.id,
          payload: { session_status: sessionStatus } },
      ]);
      setCtrlStatusRaw(nextStatus);
      setTimeline(previous => ({ ...previous, [nextStatus + "_at"]: nowISO() }));
      try { await Promise.all([refreshMeetings?.(), refreshLiveSessions?.()]); }
      catch { toast.info("Meeting state saved. Refresh to load the latest status."); }
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Meeting status was not saved. No changes were made.");
      return false;
    } finally {
      statusRequestPending.current = false;
      setStatusBusy(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meeting, meetingId, canControlMeeting, liveSessions, refreshMeetings, refreshLiveSessions]);

  // ── Reconcile canonical live-session state after EACH server change ────────
  // An open second client must observe pause/resume/end when registry data
  // refreshes. Do not freeze the projection after the first snapshot, and do
  // not allow browser-local cache to resurrect a server-ended meeting.
  // No governance records are created by this read-only projection.
  const lastCanonicalStatusKey = useRef("");
  useEffect(() => {
    if (!meetingId || !meeting) return;
    const canonical = liveSessions.find(item => item.meeting_id === meetingId && (item.session_status === "active" || item.session_status === "paused"))
      ?? liveSessions.find(item => item.meeting_id === meetingId);
    if (!canonical) return;
    const next = canonicalLiveControlStatus(canonical.session_status, meeting.approval_status);
    if (!next) return;
    const key = canonicalLiveStatusKey(meetingId, canonical.id, canonical.session_status, meeting.approval_status);
    if (key === lastCanonicalStatusKey.current) return;
    lastCanonicalStatusKey.current = key;
    setCtrlStatusRaw(next);
  }, [meetingId, meeting, liveSessions]);

  // ── Persist to localStorage on every state change ─────────────────────────
  useEffect(() => {
    if (!meetingId) return;
    // Preserve legacy session data while scoped ballots remain server-only.
    saveSession(meetingId, { ctrlStatus, elapsed, activeIdx, agendaStatuses, notes, motions: legacyMotions, attendance: isOnlineMeeting ? EMPTY_ATTENDANCE : attendanceMap, activeVote: legacyActiveVote, timeline, agendaRecusals });
  }, [meetingId, ctrlStatus, elapsed, activeIdx, agendaStatuses, notes, legacyMotions, attendanceMap, legacyActiveVote, timeline, agendaRecusals, isOnlineMeeting]);

  // ── UI state (not persisted — transient display only) ─────────────────────
  // "readiness" → only for start_meeting with not-started status
  // "prejoin"   → for join actions or after readiness completes
  // "meeting"   → the live workspace
  const determineInitialPhase = (): "readiness" | "prejoin" | "meeting" => {
    // Online hosts start from the same verified LiveKit lobby as invitees.
    // Manual, in-person attendance is not a prerequisite for a virtual room.
    if (isOnlineMeeting) return "prejoin";
    if (ctrlStatus !== "not-started") return "meeting";
    if (entryAction === "start_meeting") return "readiness";
    if (entryAction === "join_meeting")  return "prejoin";
    return "meeting";
  };
  const [phase, setPhase]             = useState<"readiness" | "prejoin" | "meeting">(determineInitialPhase);
  // Registries may hydrate after the first paint. Correct the entry phase
  // when the saved meeting is confirmed as Virtual/Hybrid.
  useEffect(() => {
    if (isOnlineMeeting && phase === "readiness") setPhase("prejoin");
  }, [isOnlineMeeting, phase]);
  // The token gateway requires exactly one active or paused SQL live session.
  // Do not enter the media workspace while the host has not started the meeting.
  const activeJoinSessions = isOnlineMeeting
    ? liveSessions.filter(s => s.meeting_id === meetingId && (s.session_status === "active" || s.session_status === "paused"))
    : [];
  const joinBlockedReason = !isOnlineMeeting ? undefined : canonicalRoomEntry.reason;
  useEffect(() => {
    if (!isOnlineMeeting || phase !== "prejoin") return;
    // Another host can change BOTH the meeting approval state and session in
    // the same SQL transaction. Polling only sessions traps invitees waiting
    // with a stale Scheduled meeting even after the room has started.
    const refresh = () => {
      void Promise.all([refreshMeetings?.(), refreshLiveSessions?.()])
        .catch(() => undefined);
    };
    refresh();
    const timer = window.setInterval(refresh, 12000);
    return () => window.clearInterval(timer);
  }, [isOnlineMeeting, phase, refreshMeetings, refreshLiveSessions]);
  // Every entry path must wait for confirmed SQL session state, not just
  // join_meeting. A browser-restored control state is not room authority.
  useEffect(() => {
    if (isOnlineMeeting && phase === "meeting" && !canonicalRoomEntry.canJoin) {
      setPhase("prejoin");
    }
  }, [isOnlineMeeting, phase, canonicalRoomEntry.canJoin]);
  const [myMicOn, setMyMicOn]         = useState(true);
  const [myCamOn, setMyCamOn]         = useState(true);
  // Separate user request from provider-confirmed sharing.
  const [shareRequested, setShareRequested] = useState(false);
  const [isSharing, setIsSharing]     = useState(false);
  // LM-06: only server-confirmed capture may appear active or complete.
  const confirmedMinutesSession = liveSessions.find(item => item.meeting_id === meetingId);
  const isMinutesCapture = confirmedMinutesSession?.minutes_capture_status === "active";
  const minutesCompleted = confirmedMinutesSession?.minutes_capture_status === "completed";
  const [isMinutesPaused, setIsMinutesPaused] = useState(false); // local note-taking preference only
  const [minutesCaptureBusy, setMinutesCaptureBusy] = useState(false);
  const minutesRequestPending = useRef(false);
  const [isLocked, setIsLocked]       = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [viewMode, setViewMode]       = useState<ViewMode>("speaker");
  const [presentingAgendaIdx, setPresentingAgendaIdx] = useState<number | null>(null);
  const [presentingDoc, setPresentingDoc] = useState<BoardDocument | null>(null);
  const [presentingDocEntry, setPresentingDocEntry] = useState<LiveResolvedDocumentEntry | null>(null);
  const [presentingDocVersionState, setPresentingDocVersionState] = useState<{
    key: string;
    body: string | null;
    loading: boolean;
    unavailableReason?: string;
  } | null>(null);
  const presentingDocLoadSeqRef = useRef(0);
  const liveDocsAuthorizedRef = useRef(liveDocsAuthorized);
  liveDocsAuthorizedRef.current = liveDocsAuthorized;
  const liveDocEpochKey = `${activeTenantId ?? ""}::${currentUser.id ?? ""}::${meetingId ?? ""}::${confirmedMinutesSession?.id ?? ""}::${liveDocsAuthorized ? "auth1" : "auth0"}`;
  const liveDocEpochRef = useRef(liveDocEpochKey);
  liveDocEpochRef.current = liveDocEpochKey;

  const clearPresentingDoc = useCallback(() => {
    presentingDocLoadSeqRef.current += 1;
    setPresentingDoc(null);
    setPresentingDocEntry(null);
    setPresentingDocVersionState(null);
  }, []);

  useEffect(() => {
    clearPresentingDoc();
  }, [liveDocEpochKey, clearPresentingDoc]);

  const openResolvedDoc = useCallback(
    (entry: LiveResolvedDocumentEntry, recordInteraction = false) => {
      if (!liveDocsAuthorizedRef.current || !entry.available || !entry.doc) {
        toast.error(entry.unavailableReason ?? "Selected document version is unavailable.");
        return;
      }
      const seq = ++presentingDocLoadSeqRef.current;
      const capturedEpoch = liveDocEpochRef.current;
      const emitAuthorizedDocView = () => {
        if (!recordInteraction || !meetingId) return;
        if (
          presentingDocLoadSeqRef.current !== seq ||
          liveDocEpochRef.current !== capturedEpoch ||
          !liveDocsAuthorizedRef.current
        ) {
          return;
        }
        addInteraction({
          id: mkId("DOC"),
          meeting_id: meetingId,
          agenda_id: agendaItems[activeIdx]?.key,
          user_id: currentUser.id,
          interaction_type: "document_view",
          content: `Viewed: ${entry.title} (v${entry.versionLabel})`,
          metadata: {
            document_id: entry.documentId,
            document_version_id: entry.versionId,
            document_version_label: entry.versionLabel,
            document_name: entry.title,
            time: nowISO(),
          },
          created_at: nowISO(),
        } as never);
      };
      setPresentingDoc(entry.doc);
      setPresentingDocEntry(entry);
      setViewMode("document");
      if (
        entry.inlineBody &&
        entry.inlineBody.trim().length > 0 &&
        entry.contentProofState === "inline_verified"
      ) {
        setPresentingDocVersionState({ key: entry.key, body: entry.inlineBody, loading: false });
        emitAuthorizedDocView();
        return;
      }
      if (entry.versionId) {
        setPresentingDocVersionState({ key: entry.key, body: null, loading: true });
        void documentContentStore
          .getEditorContent(entry.documentId, entry.versionId)
          .then((stored) => {
            if (
              presentingDocLoadSeqRef.current !== seq ||
              liveDocEpochRef.current !== capturedEpoch ||
              !liveDocsAuthorizedRef.current
            ) {
              return;
            }
            if (typeof stored === "string" && stored.trim().length > 0) {
              setPresentingDocVersionState({ key: entry.key, body: stored, loading: false });
              emitAuthorizedDocView();
            } else {
              setPresentingDocVersionState({
                key: entry.key,
                body: null,
                loading: false,
                unavailableReason:
                  "Pinned version content could not be rendered inline; mutable document body is not substituted.",
              });
            }
          })
          .catch(() => {
            if (
              presentingDocLoadSeqRef.current !== seq ||
              liveDocEpochRef.current !== capturedEpoch ||
              !liveDocsAuthorizedRef.current
            ) {
              return;
            }
            setPresentingDocVersionState({
              key: entry.key,
              body: null,
              loading: false,
              unavailableReason: "Pinned document version bytes could not be retrieved.",
            });
          });
        return;
      }
      const verifiedInlineFallback =
        entry.isCurrentVersion &&
        entry.contentProofState === "inline_verified" &&
        typeof entry.doc.content_body === "string" &&
        entry.doc.content_body.trim().length > 0
          ? entry.doc.content_body
          : null;
      setPresentingDocVersionState({
        key: entry.key,
        body: verifiedInlineFallback,
        loading: false,
        unavailableReason: verifiedInlineFallback
          ? undefined
          : "Pinned version content is unavailable; mutable document body is not substituted.",
      });
      if (verifiedInlineFallback) {
        emitAuthorizedDocView();
      }
    },
    [activeIdx, addInteraction, agendaItems, currentUser.id, meetingId],
  );
  // No fabricated participant statements, motions or votes may appear as governance evidence.
  // New activity must originate from a real participant action, not mount-time defaults.

  // All agenda comments are reconstructed from persisted, permission-scoped SQL records.
  const agendaComments = useMemo(() => {
    const byAgenda: Record<string, Array<{id:string;author:string;body:string;at:string}>> = {};
    for (const event of interactionItems) {
      if (event.meeting_id !== meetingId || event.interaction_type !== "comment" ||
          event.metadata?.source !== "agenda_comment" || !event.agenda_id) continue;
      const key = event.agenda_id;
      (byAgenda[key] ??= []).push({
        id: event.id,
        author: typeof event.metadata?.author === "string" ? event.metadata.author : event.user_id,
        body: event.content ?? "",
        at: typeof event.created_at === "string" ? event.created_at : "",
      });
    }
    Object.values(byAgenda).forEach(comments => comments.sort((a, b) => a.at.localeCompare(b.at)));
    return byAgenda;
  }, [interactionItems, meetingId]);
  const [agendaCommentInputs, setAgendaCommentInputs] = useState<Record<string, string>>({});
  const [localAgendaItemMotions, setAgendaItemMotions] = useState<LiveMotion[]>([]);
  const agendaItemMotions = scopedVotingRequired ? EMPTY_LIVE_MOTIONS : localAgendaItemMotions;
  const [agendaMotionForms, setAgendaMotionForms] = useState<Record<string, { open: boolean; text: string; proposedBy: string; secondedBy: string }>>({});
  const [localAgendaMotionVotes, setAgendaMotionVotes] = useState<Record<string, Record<string, "For" | "Against" | "Abstain">>>({});
  const agendaMotionVotes = scopedVotingRequired ? EMPTY_LOCAL_BALLOTS : localAgendaMotionVotes;
  const [activeSpeakerId, setActiveSpeakerId] = useState<string>("");
  const [docSidebarTab,  setDocSidebarTab]  = useState<"comments" | "motions" | "voting">("comments");
  const [agendaSidebarTab, setAgendaSidebarTab] = useState<"comments" | "motions" | "voting">("comments");
  const [agendaDetailTab, setAgendaDetailTab] = useState<"info" | "activities" | "docs" | "comments" | "voting">("info");
  const [panelOpen, setPanelOpen] = useState(() =>
    typeof window === "undefined" || typeof window.matchMedia !== "function" || !window.matchMedia("(max-width: 767px)").matches
  );
  // Preserve the user's manual panel choice until the viewport crosses the mobile boundary.
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(max-width: 767px)");
    const onViewportChange = (event: MediaQueryListEvent) => setPanelOpen(!event.matches);
    query.addEventListener("change", onViewportChange);
    return () => query.removeEventListener("change", onViewportChange);
  }, []);
  useEffect(() => {
    if (!panelOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && typeof window.matchMedia === "function" && window.matchMedia("(max-width: 767px)").matches) {
        event.preventDefault();
        event.stopImmediatePropagation(); // Do not also close the full-screen meeting shell.
        setPanelOpen(false);
      }
    };
    window.addEventListener("keydown", closeOnEscape, { capture: true });
    return () => window.removeEventListener("keydown", closeOnEscape, { capture: true });
  }, [panelOpen]);
  const [panelTab, setPanelTab]       = useState<PanelTab>("agenda");
  const redirectScopedVoting = () => { setPanelTab("motions"); setPanelOpen(true); };
  const setGuardedAgendaItemMotions: typeof setAgendaItemMotions = value => { if (scopedVotingRequired) redirectScopedVoting(); else setAgendaItemMotions(value); };
  const setGuardedAgendaMotionVotes: typeof setAgendaMotionVotes = value => { if (scopedVotingRequired) redirectScopedVoting(); else setAgendaMotionVotes(value); };
  const canViewTemplate = hasSavedTemplateMetadata(meeting) && mayViewSavedTemplate(meeting, currentUser.id, access);
  useEffect(() => { if (!canViewTemplate && panelTab === "template") setPanelTab("agenda"); }, [canViewTemplate, panelTab]);
  const [chatOpen, setChatOpen]       = useState(false);
  const [reactionsOpen, setReactionsOpen] = useState(false);
  const [speakingQueue, setSpeakingQueue] = useState<string[]>([]);

  // Chat is also displayed from confirmed SQL interactions, never optimistic local messages.
  const chatMessages = useMemo<ChatMessage[]>(() => interactionItems
    .filter(event => event.meeting_id === meetingId && event.interaction_type === "chat")
    .sort((a, b) => String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")))
    .map(event => ({
      id: event.id,
      from: typeof event.metadata?.sender === "string" ? event.metadata.sender : event.user_id,
      text: event.content ?? "",
      time: typeof event.created_at === "string"
        ? new Date(event.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
        : "",
    })), [interactionItems, meetingId]);
  // Server-confirmed signals are shared between all meeting participants.
  // Poll when the workspace is open; unlike toasts these persist and reconcile.
  useEffect(() => {
    if (!isOnlineMeeting || phase !== "meeting" || activeJoinSessions.length !== 1) return;
    const refresh = () => { void Promise.resolve(refreshInteractions?.()).catch(() => undefined); };
    refresh();
    const interval = window.setInterval(refresh, 6000);
    return () => window.clearInterval(interval);
  }, [isOnlineMeeting, phase, activeJoinSessions.length, refreshInteractions]);

  const confirmedHandStates = useMemo(() => {
    const byUser: Record<string, boolean> = {};
    for (const e of [...interactionItems].filter(e => e.meeting_id === meetingId && e.interaction_type === "hand_raise")
      .sort((a, b) => String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")))) {
      if (typeof e.metadata?.raised === "boolean") byUser[e.user_id] = e.metadata.raised;
    }
    return byUser;
  }, [interactionItems, meetingId]);
  const [signalBusy, setSignalBusy] = useState(false);
  const recentReactions = useMemo(() => interactionItems
    .filter(e => e.meeting_id === meetingId && e.interaction_type === "reaction"
      && REACTIONS.includes(String(e.content ?? ""))
      && Date.now() - new Date(String(e.created_at ?? "")).getTime() < 15000)
    .sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")))
    .slice(0, 3), [interactionItems, meetingId]);
  const writeLiveSignal = async (kind: "hand_raise" | "reaction", value: boolean | string) => {
    if (signalBusy || !isOnlineMeeting || activeJoinSessions.length !== 1) {
      toast.error("Join the active LiveKit meeting before sending participant signals.");
      return;
    }
    setSignalBusy(true);
    try {
      const saved = await addInteraction({
        id: `SIG-${crypto.randomUUID()}`,
        meeting_id: meetingId,
        user_id: currentUser.id,
        interaction_type: kind,
        content: kind === "reaction" ? String(value) : (value ? "Raised hand" : "Lowered hand"),
        metadata: kind === "hand_raise" ? { raised: value } : {},
        created_at: nowISO(),
      });
      if (saved === true) {
        await Promise.resolve(refreshInteractions?.()).catch(() => undefined);
        if (kind === "reaction") setReactionsOpen(false);
      }
    } finally {
      setSignalBusy(false);
    }
  };
  useEffect(() => {
    setParticipants(previous => {
      let changed = false;
      const next = previous.map(p => {
        const raised = confirmedHandStates[p.id] ?? false;
        if (p.handRaised === raised) return p;
        changed = true;
        return { ...p, handRaised: raised };
      });
      return changed ? next : previous;
    });
  }, [confirmedHandStates]);

  const sendingChat = useRef(false);
  const postingComment = useRef(false);
  const [chatBusy, setChatBusy] = useState(false);
  const [chatInput, setChatInput]         = useState("");
  const [closureOpen, setClosureOpen]     = useState(false);
  const [closureChecked, setClosureChecked] = useState<Record<string, boolean>>({});
  const [endConfirmOpen, setEndConfirmOpen] = useState(false);
  const [leaveConfirmOpen, setLeaveConfirmOpen] = useState(false);
  const [participants, setParticipants]   = useState<VirtualParticipant[]>(baseParticipants);

  // Modal flags
  const [motionOpen,     setMotionOpen]     = useState(false);
  const [motionProposer, setMotionProposer] = useState<string>("");
  const [voteOpen,       setVoteOpen]       = useState(false);
  const [decisionOpen,   setDecisionOpen]   = useState(false);
  const [resolutionOpen, setResolutionOpen] = useState(false);
  const [actionOpen,     setActionOpen]     = useState(false);
  const [minutesOpen,    setMinutesOpen]    = useState(false);
  const [reopenOpen,     setReopenOpen]     = useState(false);
  const [reopenReason,   setReopenReason]   = useState("");
  const [agendaReasonModal, setAgendaReasonModal] = useState<{ action: "Defer" | "Skip" | "Reopen"; idx: number } | null>(null);
  const [agendaReasonText,  setAgendaReasonText]  = useState("");
  const [tempAgendaOpen, setTempAgendaOpen] = useState(false);
  const [tempAgendaBusy, setTempAgendaBusy] = useState(false);
  const tempAgendaInFlight = useRef(false);
  const [tempAgendaTitle, setTempAgendaTitle] = useState("");
  const [tempAgendaDesc,  setTempAgendaDesc]  = useState("");
  const [agendaDetailIdx, setAgendaDetailIdx] = useState<number | null>(null);
  const [agendaChildListParentIdx, setAgendaChildListParentIdx] = useState<number | null>(null);

  const [clockStr, setClockStr] = useState(fmtClock());
  useEffect(() => { const t = setInterval(() => setClockStr(fmtClock()), 1000); return () => clearInterval(t); }, []);

  useEffect(() => {
    if (ctrlStatus !== "in-progress") return;
    const t = setInterval(() => setElapsed(e => e + 1), 1000);
    return () => clearInterval(t);
  }, [ctrlStatus]);

  // Active speaker is driven by actual audio detection (not simulated).
  // activeSpeakerId defaults to the current user's participant ID when joining.

  // ── Quorum calculation using shared engine (Section 7) ────────────────────
  const ACTIVE_STATES: AttendanceStatus[] = ["Present", "Temporarily Away"];
  const presentIds  = Object.entries(attendanceMap).filter(([, s]) => ACTIVE_STATES.includes(s as AttendanceStatus)).map(([id]) => id);
  const recusedIds  = Object.entries(attendanceMap).filter(([, s]) => s === "Recused").map(([id]) => id);
  const presentCount = isOnlineMeeting ? (serverQuorum?.present ?? 0) : presentIds.length;

  // Filter canonical quorum links to those who are present and not recused
  const presentQuorumLinks = meetingLinks
    .filter(l => l.quorum_eligible && presentIds.includes(l.user_id) && !recusedIds.includes(l.user_id));
  const calculatedQuorum = calculateMeetingQuorum({
    boardCommitteeId: meeting?.committee ?? "",
    boardCommitteeName: meeting?.committee ?? "",
    participantLinks: presentQuorumLinks,
    governanceBodies: govBodies,
    quorumRules,
  });
  // Never unlock online voting from locally computed or cached attendance.
  const quorumCalcResult = isOnlineMeeting ? {
    ...calculatedQuorum,
    status: serverQuorum
      ? (serverQuorum.met ? "expected" as const : "not_expected" as const)
      : "not_configured" as const,
    eligibleCount: serverQuorum?.present ?? 0,
    requiredCount: serverQuorum?.required ?? 0,
    reasons: serverQuorum ? [] : ["Awaiting authoritative SQL attendance and quorum readback"],
  } : calculatedQuorum;
  const quorumMet = isOnlineMeeting
    ? serverQuorum?.met === true
    : quorumCalcResult.status === "expected" || quorumCalcResult.status === "at_risk";
  const quorumRequired = quorumCalcResult.requiredCount;
  const eligibleCount  = meetingLinks.filter(l => l.quorum_eligible && !recusedIds.includes(l.user_id)).length;

  // Legacy display string (kept for Minutes autosave)
  const quorumRuleDisplay = govQuorumRule
    ? `${govQuorumRule.quorum_percent} (min ${govQuorumRule.minimum_members} members)`
    : (partGroup?.quorum_rule ?? govBody?.quorum_requirement ?? "Not Configured");

  // ── Meeting controls ───────────────────────────────────────────────────────
  // Persist meeting and live session in one SQL transaction before changing the UI.
  const startRequest = useRef<Promise<boolean> | null>(null);
  const [startBusy, setStartBusy] = useState(false);
  const [reopenBusy, setReopenBusy] = useState(false);
  const [reopenMeetingOpen, setReopenMeetingOpen] = useState(false);
  const [reopenMeetingReason, setReopenMeetingReason] = useState("");
  const reopeningInFlight = useRef(false);
  const handleReopen = useCallback(async (reason: string): Promise<boolean> => {
    if (reopeningInFlight.current || !access.loaded || !access.is_super_admin || !meetingId) return false;
    reopeningInFlight.current = true;
    setReopenBusy(true);
    try {
      await convayAuth.reopenMeeting(meetingId, reason);
      setCtrlStatusRaw("in-progress");
      setReopenMeetingOpen(false);
      setReopenMeetingReason("");
      try { await Promise.all([refreshMeetings?.(), refreshLiveSessions?.()]); }
      catch { toast.info("Meeting reopened. Refresh to load the latest session."); }
      toast.success("Meeting reopened with an audit record. You can now join.");
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to reopen the meeting.");
      return false;
    } finally {
      reopeningInFlight.current = false;
      setReopenBusy(false);
    }
  }, [meetingId, access.loaded, access.is_super_admin, refreshMeetings, refreshLiveSessions]);
  const handleStart = useCallback((): Promise<boolean> => {
    if (startRequest.current) return startRequest.current;
    const request = (async () => {
      if (!meeting || !meetingId) {
        toast.error("Meeting unavailable. Refresh and try again.");
        return false;
      }
      setStartBusy(true);
      try {
        let startedAt = nowISO();
        if (access.loaded && access.is_super_admin) {
          // Super Admin override is verified, stamped and committed by SQL.
          const receipt = await convayAuth.forceStartMeeting(meetingId);
          if (receipt.startedAt) startedAt = receipt.startedAt;
        } else {
          // Ordinary hosts retain existing published/time-window restrictions.
          const session = liveSessions.find(s => s.meeting_id === meetingId);
          const operations = buildMeetingStartBatch({
            meetingRecordId: meeting.id,
            meetingId,
            actorId: currentUser.id,
            startedAt,
            existingSession: session,
          });
          await convayAuth.applyBatch(operations);
        }
        setCtrlStatusRaw("in-progress");
        setTimeline(prev => ({ ...prev, in_progress_at: startedAt }));
        setAgendaStatuses(prev => ({ ...prev, 0: "In Discussion" }));
        toast.success("Meeting started");
        try {
          await Promise.all([refreshMeetings?.(), refreshLiveSessions?.()]);
        } catch {
          toast.info("Meeting started. Refresh to load the latest session details.");
        }
        if (isOnlineMeeting) setPhase("prejoin");
        return true;
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Unable to start meeting; no changes were saved.");
        return false;
      } finally {
        setStartBusy(false);
      }
    })();
    startRequest.current = request;
    void request.finally(() => { startRequest.current = null; });
    return request;
  }, [meeting, meetingId, liveSessions, currentUser.id, refreshMeetings, refreshLiveSessions, access.loaded, access.is_super_admin, isOnlineMeeting]);

  // End the meeting and its canonical live session together before changing UI.
  // Draft minutes are entered and saved by the secretary in the following modal;
  // unreviewed browser notes/votes must not be promoted to official evidence.
  const endRequest = useRef<Promise<boolean> | null>(null);
  const handleEnd = useCallback((): Promise<boolean> => {
    if (blocksMeetingEndForVoting({
      required: scopedVotingRequired,
      hasUnavailableStudioSnapshots,
      hasUnverifiedRecusals,
      workspaceAvailable: !!scopedVoting.workspace,
      busy: scopedVoting.busy,
      pending: !!scopedVoting.pending,
      hasOpenRound: scopedVoting.workspace?.rounds.some(round => round.state === "Open") ?? false,
    })) {
      toast.error("Confirm voting status and close all open rounds before ending the meeting.");
      return Promise.resolve(false);
    }
    if (endRequest.current) return endRequest.current;
    const request = (async () => {
      const session = liveSessions.find(item => item.meeting_id === meetingId && (item.session_status === "active" || item.session_status === "paused"));
      if (!meeting || !session) {
        toast.error("Meeting session has not loaded. Refresh before ending the meeting.");
        return false;
      }
      try {
        const endedAt = nowISO();
        await convayAuth.applyBatch([
          {
            entity_key: "bms.meetings",
            action: "update",
            record_id: meeting.id,
            payload: { approval_status: "Awaiting Minutes" },
          },
          {
            entity_key: "bms.liveSessions",
            action: "update",
            record_id: session.id,
            payload: { session_status: "ended", ended_at: endedAt, ended_by: currentUser.id },
          },
        ]);
        setCtrlStatusRaw("ended");
        setTimeline(previous => ({ ...previous, ended_at: endedAt }));
        toast.success("Meeting ended. Complete the draft minutes for review.");
        setMinutesOpen(true);
        try {
          await Promise.all([refreshMeetings?.(), refreshLiveSessions?.()]);
        } catch {
          toast.info("Meeting closure saved. Refresh to see the latest record.");
        }
        return true;
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Meeting could not be closed. Nothing was changed.");
        return false;
      }
    })();
    endRequest.current = request;
    void request.finally(() => { endRequest.current = null; });
    return request;
  }, [meeting, meetingId, liveSessions, currentUser.id, refreshMeetings, refreshLiveSessions, scopedVotingRequired, scopedVoting.workspace, scopedVoting.busy, scopedVoting.pending, hasUnavailableStudioSnapshots, hasUnverifiedRecusals]);

  const closureAllChecked = CLOSURE_CHECKLIST.every(i => closureChecked[i.key]);

  // ── Attendance (uses canonical participant links) ──────────────────────────
  const setAttendance = useCallback((id: string, status: AttendanceStatus) => {
    if (isOnlineMeeting) {
      // The online path must never optimistically change quorum or attendee
      // state; it uses the verified Edge + SQL + durable readback contract.
      const gate = attendanceGate;
      if (!meetingId || !gate || activeAttendanceGate.current !== gate) return;
      void attendanceQueue.enqueue(id, async () => {
        // Queued work must never start under a replacement login or session.
        if (activeAttendanceGate.current !== gate) return;
        const ticket = gate.begin();
        try {
          const mode = id === currentUser.id ? "Online"
            : meeting?.mode === "Hybrid" ? "In-Person" : "Online";
          if (status === "Not Joined") {
            const saved = await readLiveAttendance(meetingId, id);
            if (activeAttendanceGate.current !== gate) return;
            if (saved.attendanceRevision === 0) {
              applyVerifiedAttendance(saved, ticket);
              return;
            }
          }
          const saved = await commitLiveAttendance(meetingId, id, status, mode,
            () => activeAttendanceGate.current === gate);
          if (activeAttendanceGate.current !== gate) return;
          applyVerifiedAttendance(saved, ticket);
          void refreshAttendanceRec?.().catch(() => undefined);
          void refreshQuorumEvents?.().catch(() => undefined);
        } catch (error) {
          if (activeAttendanceGate.current !== gate) return;
          invalidateVerifiedAttendance(ticket);
          toast.error(error instanceof Error ? error.message : "Attendance was not confirmed by the server.");
          // On failure reconcile from SQL using a NEW request ticket.
          const recovery = gate.begin();
          try {
            const saved = await readLiveAttendance(meetingId, id);
            applyVerifiedAttendance(saved, recovery);
          } catch {
            invalidateVerifiedAttendance(recovery);
          }
        }
      });
      return;
    }
    // Preserve existing in-person/offline attendance behaviour unchanged.
    setAttendanceMap(prev => ({ ...prev, [id]: status }));
    const participant = participants.find(p => p.id === id);
    const link        = meetingLinks.find(l => l.user_id === id);
    const user        = bmsUsers.find(u => u.id === id);
    if (!meetingId) return;

    const checkInTime  = ACTIVE_STATES.includes(status) ? nowISO() : "";
    const checkOutTime = status === "Left" ? nowISO() : "";
    const existingRec  = attendanceItems.find(a => a.meeting_id === meetingId && a.participant_id === id);
    const pName        = participant?.name ?? user?.name ?? id;
    const pRole        = participant?.role ?? link?.participant_type ?? "Member";
    if (existingRec) {
      updateAttendanceRec(existingRec.id, {
        check_in_time:  checkInTime  || existingRec.check_in_time,
        check_out_time: checkOutTime || existingRec.check_out_time,
        quorum_eligible: status !== "Recused" && (link?.quorum_eligible ?? true) ? "Yes" : "No",
      } as never);
    } else if (ACTIVE_STATES.includes(status)) {
      const aid = mkId("ATT");
      addAttendanceRec({
        id: aid, attendance_id: aid,
        meeting_id: meetingId, meeting_title: meeting?.meeting_title ?? "",
        participant_id: id, participant_name: pName, designation: "", role: pRole,
        check_in_time: checkInTime, check_out_time: checkOutTime,
        attendance_mode: isOnlineMeeting ? "Online" : "In-Person",
        quorum_eligible: (link?.quorum_eligible ?? false) ? "Yes" : "No",
        signed: "No", notes: "", created_at: nowISO(),
      } as never);
    }

    // Track quorum threshold change — calculate with updated map
    const updatedMap = { ...attendanceMap, [id]: status };
    const newPresentIds  = Object.entries(updatedMap).filter(([, s]) => ACTIVE_STATES.includes(s as AttendanceStatus)).map(([uid]…26821 tokens truncated… alignItems: "center", gap: "0.3rem" }}>
                                  <Gavel size={9} /> Motions{dItemMotions.length > 0 ? ` (${dItemMotions.length})` : ""}
                                </p>
                              }
                            />
                            <LiveDecisionsOutcomes
                              agendaKey={detailItem.key}
                              decisions={decisionItems}
                              resolutions={resolutionItems}
                              actions={actionItems}
                              withTopDivider={dItemMotions.length > 0 || dMForm.open}
                            />
                            {activityCount === 0 && !dMForm.open && <p className="clw-empty-italic">No activities recorded for this item yet.</p>}
                          </>
                        )}

                        {/* DOCS TAB */}
                        {agendaDetailTab === "docs" && (
                          <>
                            {itemResolvedDocs.length === 0 ? (
                              <p className="clw-empty-italic">No documents linked to this agenda item.</p>
                            ) : (
                              <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}>
                                {itemResolvedDocs.map(entry => (
                                  <div key={entry.key} style={{ display: "flex", alignItems: "center", gap: "0.5rem", padding: "0.5rem 0.65rem 0.5rem 0.75rem", borderRadius: "8px", background: "#1e293b", borderLeft: `3px solid ${entry.available ? (entry.isPrimary ? "#3b82f6" : "#334155") : "#f59e0b"}` }}>
                                    <div style={{ flex: 1, minWidth: 0 }}>
                                      <p style={{ margin: 0, fontSize: "0.75rem", fontWeight: 600, color: "#e2e8f0", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{entry.title}</p>
                                      <p style={{ margin: "0.1rem 0 0", fontSize: "0.62rem", color: "#475569" }}>
                                        {entry.docType} · v{entry.versionLabel}{entry.isPrimary ? " · Primary" : ""}
                                      </p>
                                      {!entry.available && entry.unavailableReason && (
                                        <p style={{ margin: "0.1rem 0 0", fontSize: "0.62rem", color: "#fbbf24" }}>{entry.unavailableReason}</p>
                                      )}
                                    </div>
                                    {entry.available && entry.doc ? (
                                      <button onClick={() => openResolvedDoc(entry)} style={{ padding: "0.22rem 0.55rem", borderRadius: "5px", background: "rgba(96,165,250,0.12)", color: "#60a5fa", border: "1px solid rgba(96,165,250,0.25)", cursor: "pointer", fontSize: "0.65rem", fontWeight: 600, flexShrink: 0 }}>Open →</button>
                                    ) : (
                                      <span style={{ fontSize: "0.6rem", padding: "0.15rem 0.4rem", borderRadius: "5px", background: "rgba(245,158,11,0.14)", color: "#fbbf24", fontWeight: 700, flexShrink: 0 }}>Unavailable</span>
                                    )}
                                  </div>
                                ))}
                              </div>
                            )}
                          </>
                        )}

                        {/* COMMENTS TAB */}
                        {agendaDetailTab === "comments" && (
                          <LiveAgendaCommentsPanel
                            compact
                            comments={dComments}
                            inputVal={dCommentInput}
                            onInputChange={dSetCommentInput}
                            onPost={() => {
                              void (async () => {
                                if (await postAgendaComment(detailItem.key, dCommentInput)) setAgendaCommentInputs(previous => ({ ...previous, [detailItem.key]: previous[detailItem.key] === dCommentInput ? "" : previous[detailItem.key] }));
                              })();
                            }}
                          />
                        )}

                        {/* VOTING TAB */}
                        {agendaDetailTab === "voting" && (
                          <LiveQuickVotePanel
                            agendaItem={detailItem}
                            votes={adQvVotes}
                            currentUserName={currentUser.name}
                            canVote={canCastOwnBallot}
                            notInProgress={ctrlStatus !== "in-progress"}
                            canRecordMeeting={canRecordMeeting}
                            showCastButtons={false}
                            wrapped={false}
                            onCast={() => undefined}
                          />
                        )}

                      </div>

                      {/* ── Fixed-bottom "Mark Complete" footer ── */}
                      <div style={{ flexShrink: 0, background: "#0d1726", borderTop: "1px solid #1e293b", padding: "0.7rem 0.85rem" }}>
                        {st !== "Completed" ? (
                          <button
                            onClick={() => completeItem(detailIdx)}
                            style={{
                              width: "100%", padding: "0.65rem", borderRadius: "8px",
                              background: "#22c55e", color: "#fff",
                              border: "none", cursor: "pointer",
                              fontSize: "0.82rem", fontWeight: 700,
                              display: "flex", alignItems: "center", justifyContent: "center", gap: "0.45rem",
                              transition: "background 0.15s",
                            }}
                          >
                            <svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M2.5 7l3.5 3.5 5.5-6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/></svg>
                            Mark as Complete
                          </button>
                        ) : (
                          <button
                            onClick={() => setAgendaStatuses(p => ({ ...p, [detailIdx]: "Not Started" }))}
                            style={{ width: "100%", padding: "0.65rem", borderRadius: "8px", background: "#1e293b", color: "#94a3b8", border: "1px solid #334155", cursor: "pointer", fontSize: "0.82rem", fontWeight: 600, display: "flex", alignItems: "center", justifyContent: "center", gap: "0.45rem" }}
                          >
                            <RotateCcw size={14} /> Reopen Item
                          </button>
                        )}
                      </div>
                    </div>
                  );
                }

                // ── Child list view ───────────────────────────────────────
                if (agendaChildListParentIdx !== null) {
                  const parentItem  = agendaItems[agendaChildListParentIdx];
                  const parentSt    = agendaStatuses[agendaChildListParentIdx];
                  const stColor = (s: string | undefined) => s === "Completed" ? "#22c55e" : s === "In Discussion" ? "#3b82f6" : s === "Deferred" ? "#f59e0b" : s === "Skipped" ? "#64748b" : "#475569";
                  const childItems  = agendaItems
                    .map((item, idx) => ({ item, idx }))
                    .filter(({ item }) => item.parentKey === parentItem.key);

                  return (
                    <div style={{ display: "flex", flexDirection: "column", flex: 1, margin: "-0.75rem", minHeight: 0 }}>
                      {/* Back header */}
                      <div style={{ padding: "0.6rem 0.75rem", borderBottom: "1px solid #334155", display: "flex", alignItems: "center", gap: "0.5rem", background: "#0d1726", flexShrink: 0 }}>
                        <button
                          onClick={() => setAgendaChildListParentIdx(null)}
                          style={{ display: "flex", alignItems: "center", gap: "0.3rem", padding: "0.25rem 0.55rem", borderRadius: "6px", background: "rgba(148,163,184,0.1)", color: "#94a3b8", border: "1px solid #334155", cursor: "pointer", fontSize: "0.7rem", fontWeight: 600 }}
                        >
                          <ArrowLeft size={12} /> Back
                        </button>
                        <span style={{ flex: 1, fontSize: "0.62rem", color: "#475569", textAlign: "center" }}>Sub-items</span>
                        <span style={{ fontSize: "0.6rem", padding: "0.15rem 0.45rem", borderRadius: "9999px", background: `${stColor(parentSt)}20`, color: stColor(parentSt), fontWeight: 700, border: `1px solid ${stColor(parentSt)}35`, whiteSpace: "nowrap" }}>
                          {parentSt ?? "Not Started"}
                        </span>
                      </div>

                      {/* Parent title strip */}
                      <div style={{ padding: "0.65rem 0.85rem 0.55rem", background: "#111827", borderBottom: "1px solid #1e293b", flexShrink: 0 }}>
                        <p style={{ margin: "0 0 0.1rem", fontSize: "0.68rem", fontWeight: 700, color: "#475569", letterSpacing: "0.02em" }}>Parent Agenda</p>
                        <h3 style={{ margin: 0, fontSize: "0.88rem", fontWeight: 700, color: "#f1f5f9", lineHeight: 1.35 }}>{parentItem.title}</h3>
                        <p style={{ margin: "0.25rem 0 0", fontSize: "0.62rem", color: "#64748b" }}>
                          {childItems.length} sub-item{childItems.length !== 1 ? "s" : ""} · {childItems.filter(({ idx }) => agendaStatuses[idx] === "Completed").length} completed
                        </p>
                      </div>

                      {/* Child list */}
                      <div style={{ flex: 1, overflowY: "auto", padding: "0.75rem", display: "flex", flexDirection: "column", gap: "0.4rem" }}>
                        {childItems.length === 0 && (
                          <p style={{ fontSize: "0.73rem", color: "#475569", fontStyle: "italic" }}>No sub-items for this agenda.</p>
                        )}
                        {childItems.map(({ item, idx }) => {
                          const cSt = agendaStatuses[idx];
                          const isCompleted = cSt === "Completed";
                          const isActive    = idx === activeIdx && cSt === "In Discussion";
                          const dotColor    = isActive ? "#3b82f6" : isCompleted ? "#22c55e" : cSt === "Deferred" ? "#f59e0b" : cSt === "Skipped" ? "#475569" : "#334155";
                          return (
                            <div
                              key={item.key}
                              onClick={() => { setAgendaDetailIdx(idx); setAgendaDetailTab("info"); }}
                              style={{ padding: "0.6rem 0.65rem", borderRadius: "8px", background: isActive ? "#1e3a5f" : "#1e293b", border: `1px solid ${isActive ? "var(--color-primary)" : isCompleted ? "#22c55e30" : "#334155"}`, cursor: "pointer", display: "flex", alignItems: "center", gap: "0.5rem", transition: "background 0.12s" }}
                            >
                              {/* status dot */}
                              <div style={{ width: 10, height: 10, borderRadius: "50%", background: dotColor, flexShrink: 0, border: `2px solid ${dotColor}` }} />

                              {/* text */}
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <p style={{ margin: 0, fontSize: "0.77rem", fontWeight: isActive ? 700 : 500, color: isCompleted ? "#64748b" : "#f1f5f9", lineHeight: 1.3, textDecoration: isCompleted ? "line-through" : "none", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.title}</p>
                                <p style={{ margin: "0.1rem 0 0", fontSize: "0.62rem", color: "#64748b" }}>{item.duration}m · {item.purpose}</p>
                              </div>

                              {/* Open button */}
                              <button
                                onClick={e => { e.stopPropagation(); setPresentingAgendaIdx(idx); setViewMode("document"); }}
                                style={{ padding: "0.2rem 0.5rem", borderRadius: "5px", background: "rgba(96,165,250,0.12)", color: "#60a5fa", border: "1px solid rgba(96,165,250,0.25)", cursor: "pointer", fontSize: "0.65rem", fontWeight: 600, flexShrink: 0 }}
                              >
                                Open
                              </button>
                              <ChevronRight size={12} style={{ color: "#475569", flexShrink: 0 }} />
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                }

                // ── Parent list view ──────────────────────────────────────
                const parentItems = agendaItems
                  .map((item, idx) => ({ item, idx }))
                  .filter(({ item }) => (item.level ?? 1) === 1);

                const completedCount = parentItems.filter(({ idx }) => agendaStatuses[idx] === "Completed").length;
                const inDiscussionCount = parentItems.filter(({ idx }) => agendaStatuses[idx] === "In Discussion").length;
                const deferredCount  = parentItems.filter(({ idx }) => agendaStatuses[idx] === "Deferred").length;
                const skippedCount   = parentItems.filter(({ idx }) => agendaStatuses[idx] === "Skipped").length;
                const remainingCount = parentItems.filter(({ idx }) => !agendaStatuses[idx] || agendaStatuses[idx] === "Not Started").length;
                const totalItems     = parentItems.length;
                const pct = totalItems > 0 ? Math.round((completedCount / totalItems) * 100) : 0;
                const totalDuration  = agendaItems.reduce((s, a) => s + a.duration, 0);
                const doneDuration   = agendaItems.filter((_, i) => agendaStatuses[i] === "Completed").reduce((s, a) => s + a.duration, 0);

                return (
                  <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem", flexShrink: 0 }}>

                    {liveAgendaProjection.unavailableStudioAgendaIds.length > 0 && (
                      <div
                        data-testid="live-unavailable-studio-agendas-banner"
                        role="alert"
                        style={{
                          padding: "0.55rem 0.75rem",
                          borderRadius: "8px",
                          background: "rgba(245,158,11,0.12)",
                          border: "1px solid rgba(245,158,11,0.35)",
                          color: "#fde68a",
                          fontSize: "0.7rem",
                          lineHeight: 1.45,
                        }}
                      >
                        <strong style={{ color: "#fbbf24" }}>
                          {liveAgendaProjection.unavailableStudioAgendaIds.length} bound Studio agenda{" "}
                          {liveAgendaProjection.unavailableStudioAgendaIds.length === 1 ? "snapshot" : "snapshots"} unavailable.
                        </strong>{" "}
                        Unverified or unapproved agenda material is withheld from this live meeting view.
                      </div>
                    )}

                    {/* ── Meeting Progress Tracker ── */}
                    {totalItems > 0 && (
                      <div style={{ borderRadius: "10px", background: "#1e293b", border: "1px solid #334155", overflow: "hidden" }}>
                        {/* Header row */}
                        <div style={{ padding: "0.65rem 0.85rem 0.4rem", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                          <div style={{ display: "flex", alignItems: "center", gap: "0.45rem" }}>
                            <CheckCircle size={13} style={{ color: pct === 100 ? "#22c55e" : "#60a5fa" }} />
                            <span style={{ fontSize: "0.72rem", fontWeight: 700, color: "#f1f5f9" }}>Meeting Progress</span>
                          </div>
                          <span style={{ fontSize: "0.72rem", fontWeight: 800, color: pct === 100 ? "#22c55e" : "#60a5fa" }}>{pct}%</span>
                        </div>

                        {/* Segmented bar */}
                        <div style={{ margin: "0 0.85rem 0.55rem", height: 9, borderRadius: 9999, background: "#0f172a", overflow: "hidden", display: "flex" }}>
                          {completedCount   > 0 && <div style={{ flex: completedCount,   background: "#22c55e", transition: "flex 0.4s" }} />}
                          {inDiscussionCount > 0 && <div style={{ flex: inDiscussionCount, background: "#3b82f6", transition: "flex 0.4s" }} />}
                          {deferredCount    > 0 && <div style={{ flex: deferredCount,    background: "#f59e0b", transition: "flex 0.4s" }} />}
                          {skippedCount     > 0 && <div style={{ flex: skippedCount,     background: "#475569", transition: "flex 0.4s" }} />}
                          {remainingCount   > 0 && <div style={{ flex: remainingCount,   background: "#1e3a5f", transition: "flex 0.4s" }} />}
                        </div>

                        {/* Stat pills row */}
                        <div style={{ padding: "0 0.85rem 0.65rem", display: "flex", flexWrap: "wrap", gap: "0.3rem" }}>
                          {([
                            ["Done",    completedCount,    "#22c55e", "✓"],
                            ["Active",  inDiscussionCount, "#3b82f6", "▶"],
                            ["Left",    remainingCount,    "#94a3b8", "○"],
                            ["Deferred",deferredCount,     "#f59e0b", "⏸"],
                            ["Skipped", skippedCount,      "#64748b", "—"],
                          ] as const).filter(([,count]) => count > 0).map(([label, count, color, icon]) => (
                            <span key={label} style={{ display: "inline-flex", alignItems: "center", gap: "0.2rem", fontSize: "0.63rem", fontWeight: 600, color, background: `${color}15`, border: `1px solid ${color}30`, padding: "0.12rem 0.4rem", borderRadius: 9999 }}>
                              <span style={{ fontSize: "0.6rem" }}>{icon}</span> {count} {label}
                            </span>
                          ))}
                        </div>

                        {/* Duration row */}
                        <div style={{ padding: "0.45rem 0.85rem", borderTop: "1px solid #0f172a", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                          <span style={{ fontSize: "0.62rem", color: "#475569" }}>
                            <Clock size={9} style={{ display: "inline", marginRight: 3 }} />{doneDuration}m covered of {totalDuration}m total
                          </span>
                          {activeItem && (
                            <span style={{ fontSize: "0.62rem", color: "#60a5fa", maxWidth: "55%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              ▶ {activeItem.title}
                            </span>
                          )}
                        </div>
                      </div>
                    )}

                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <p style={{ fontSize: "0.75rem", fontWeight: 700, color: "#94a3b8", letterSpacing: "0.02em", margin: 0 }}>Agenda</p>
                    {ctrlStatus === "in-progress" && canRecordMeeting && (
                      <div style={{ display: "flex", gap: "0.2rem", flexWrap: "wrap" }}>
                        <button onClick={() => { const prev = activeIdx - 1; if (prev >= 0) { setActiveIdx(prev); if (!agendaStatuses[prev] || agendaStatuses[prev] === "Not Started") setAgendaStatuses(p => ({ ...p, [prev]: "In Discussion" })); } }} disabled={activeIdx === 0} title="Previous item" style={{ padding: "0.2rem 0.4rem", borderRadius: "4px", background: "#1e293b", color: activeIdx === 0 ? "#334155" : "#94a3b8", border: "1px solid #334155", cursor: activeIdx === 0 ? "not-allowed" : "pointer", fontSize: "0.68rem" }}>◀</button>
                        <button onClick={() => setAgendaReasonModal({ action: "Defer", idx: activeIdx })} style={{ padding: "0.2rem 0.4rem", borderRadius: "4px", background: "#1e293b", color: "#f59e0b", border: "1px solid #334155", cursor: "pointer", fontSize: "0.68rem" }}>Defer</button>
                        <button onClick={() => setAgendaReasonModal({ action: "Skip", idx: activeIdx })} style={{ padding: "0.2rem 0.4rem", borderRadius: "4px", background: "#1e293b", color: "#94a3b8", border: "1px solid #334155", cursor: "pointer", fontSize: "0.68rem" }}>Skip</button>
                        <button onClick={() => completeItem(activeIdx)} style={{ padding: "0.2rem 0.4rem", borderRadius: "4px", background: "var(--color-primary)", color: "var(--color-text-on-primary, #fff)", border: "none", cursor: "pointer", fontSize: "0.68rem", fontWeight: 600 }}>Complete</button>
                        <button onClick={() => { const next = activeIdx + 1; if (next < agendaItems.length) { if (agendaStatuses[activeIdx] === "In Discussion") setAgendaStatuses(p => ({ ...p, [activeIdx]: "Completed" })); setAgendaStatuses(p => ({ ...p, [next]: "In Discussion" })); setActiveIdx(next); } }} disabled={activeIdx >= agendaItems.length - 1} title="Next item" style={{ padding: "0.2rem 0.4rem", borderRadius: "4px", background: "#1e293b", color: activeIdx >= agendaItems.length - 1 ? "#334155" : "#94a3b8", border: "1px solid #334155", cursor: activeIdx >= agendaItems.length - 1 ? "not-allowed" : "pointer", fontSize: "0.68rem" }}>▶</button>
                      </div>
                    )}
                  </div>

                  {parentItems.length === 0 && (
                    <div style={{ padding: "1.5rem", textAlign: "center", color: "#64748b", fontSize: "0.78rem", background: "#1e293b", borderRadius: "8px", border: "1px dashed #334155" }}>
                      No agendas are linked to this meeting.
                    </div>
                  )}

                  {parentItems.map(({ item, idx }) => {
                    const st = agendaStatuses[idx];
                    const isCompleted       = st === "Completed";
                    const isCurrentlyActive = idx === activeIdx && st === "In Discussion";
                    const children = agendaItems
                      .map((a, i) => ({ a, i }))
                      .filter(({ a }) => a.parentKey === item.key);
                    const childCount     = children.length;
                    const childCompleted = children.filter(({ i }) => agendaStatuses[i] === "Completed").length;
                    const hasChildren    = childCount > 0;
                    const sDotColor      = st === "In Discussion" ? "#3b82f6" : st === "Completed" ? "#22c55e" : st === "Deferred" ? "#f59e0b" : st === "Skipped" ? "#64748b" : "#334155";
                    return (
                      <div
                        key={item.key}
                        onClick={() => {
                          if (hasChildren) {
                            setAgendaChildListParentIdx(idx);
                          } else {
                            setAgendaDetailIdx(idx);
                            setAgendaDetailTab("info");
                          }
                        }}
                        style={{ padding: "0.55rem 0.65rem 0.55rem 0.5rem", borderRadius: "8px", background: isCurrentlyActive ? "#1e3a5f" : "#1e293b", border: `1px solid ${isCurrentlyActive ? "var(--color-primary)" : isCompleted ? "#22c55e30" : "#334155"}`, cursor: "pointer", transition: "background 0.15s, border-color 0.15s", display: "flex", alignItems: "center", gap: "0.45rem" }}
                      >
                        {/* Completion circle */}
                        <button
                          type="button"
                          title={isCompleted ? "Reopen" : "Mark complete"}
                          onClick={e => {
                            e.stopPropagation();
                            if (isCompleted) setAgendaStatuses(p => ({ ...p, [idx]: "Not Started" }));
                            else completeItem(idx);
                          }}
                          style={{ width: 20, height: 20, borderRadius: "50%", flexShrink: 0, border: `2px solid ${isCompleted ? "#22c55e" : "#475569"}`, background: isCompleted ? "#22c55e" : "transparent", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", transition: "all 0.15s", padding: 0 }}
                        >
                          {isCompleted && <svg width="10" height="10" viewBox="0 0 10 10" fill="none"><path d="M2 5l2.5 2.5L8 3" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>}
                        </button>

                        <div style={{ flex: 1, minWidth: 0 }}>
                          <p style={{ margin: 0, fontSize: "0.78rem", fontWeight: isCurrentlyActive ? 700 : 500, color: isCompleted ? "#64748b" : "#f1f5f9", textDecoration: isCompleted ? "line-through" : "none", lineHeight: 1.3 }}>{item.title}</p>
                          <p style={{ margin: "0.1rem 0 0", fontSize: "0.63rem", color: "#64748b" }}>{item.duration}m · {item.purpose}</p>
                        </div>

                        <div style={{ display: "flex", alignItems: "center", gap: "0.3rem", flexShrink: 0 }}>
                          {/* Child count badge */}
                          {hasChildren && (
                            <span style={{ display: "flex", alignItems: "center", gap: "0.18rem", fontSize: "0.6rem", fontWeight: 700, color: childCompleted === childCount ? "#22c55e" : "#94a3b8", padding: "0.1rem 0.35rem", borderRadius: "9999px", background: childCompleted === childCount ? "rgba(34,197,94,0.12)" : "#0f172a", border: `1px solid ${childCompleted === childCount ? "rgba(34,197,94,0.3)" : "#334155"}`, whiteSpace: "nowrap" }}>
                              {childCompleted}/{childCount}
                            </span>
                          )}
                          {st && st !== "Not Started" && (
                            <span style={{ fontSize: "0.58rem", padding: "0.08rem 0.28rem", borderRadius: "4px", background: "#0f172a", color: sDotColor, whiteSpace: "nowrap" }}>{st === "In Discussion" ? "Live" : st}</span>
                          )}
                          <ChevronRight size={13} style={{ color: "#475569" }} />
                        </div>
                      </div>
                    );
                  })}

                  {/* Temporary agenda button */}
                  {ctrlStatus === "in-progress" && canCreateTemporaryAgenda && (
                    <button onClick={() => setTempAgendaOpen(true)} style={{ padding: "0.4rem 0.75rem", borderRadius: "6px", background: "#1e293b", color: "#f59e0b", border: "1px dashed #f59e0b", cursor: "pointer", fontSize: "0.72rem", fontWeight: 600, textAlign: "center" }}>
                      + Create Temporary Agenda
                    </button>
                  )}
                </div>
              );
            })()}

              {/* ── DOCUMENTS TAB ────────────────────────────────────────── */}
              {panelTab === "documents" && (
                <LiveDocumentsTabPanel
                  docs={meetingResolvedDocs.map(e => e.doc).filter((d): d is BoardDocument => !!d)}
                  resolvedEntries={meetingResolvedDocs}
                  onOpenDoc={doc => {
                    if (meetingId) {
                      const docName = doc.doc_name ?? doc.file_name ?? doc.id;
                      addInteraction({ id: mkId("DOC"), meeting_id: meetingId, agenda_id: agendaItems[activeIdx]?.key, user_id: currentUser.id, interaction_type: "document_view", content: `Viewed: ${docName}`, metadata: { document_id: doc.id, document_name: docName, time: nowISO() }, created_at: nowISO() } as never);
                    }
                    setPresentingDoc(doc);
                    setPresentingDocEntry(null);
                    setPresentingDocVersionState(null);
                    setViewMode("document");
                  }}
                  onOpenResolvedDoc={entry => openResolvedDoc(entry, true)}
                />
              )}

              {/* ── PARTICIPANTS TAB (Section 13) ─────────────────────────── */}
              {panelTab === "participants" && (() => {
                const canonicalEntries: PEntry[] = meetingLinks.map(l => {
                  const user = bmsUsers.find(u => u.id === l.user_id) ?? participants.find(p => p.id === l.user_id);
                  const name = (user && "name" in user ? user.name : null) ?? l.user_id;
                  return { id: l.user_id, name, role: l.participant_type, category: (l.member_category === "quorum" || l.quorum_eligible) ? "quorum" as const : "general" as const, isRequired: l.is_required, votingEligible: l.voting_eligible, initials: name.split(" ").map((w: string) => w[0]).join("").slice(0, 2).toUpperCase() };
                });
                const entries: PEntry[] = canonicalEntries.length > 0
                  ? canonicalEntries
                  : participants.map(p => ({ id: p.id, name: p.name, role: p.role, category: (canVote(p.role as MyRole) ? "quorum" : "general") as "quorum" | "general", isRequired: p.isHost, votingEligible: canVote(p.role as MyRole), initials: p.initials }));
                return (
                  <ParticipantPanel
                    entries={entries}
                    attendanceMap={attendanceMap}
                    activeStates={ACTIVE_STATES}
                    quorumMet={quorumMet}
                    quorumLabel={quorumStatusLabel(quorumCalcResult)}
                    eligibleCount={quorumCalcResult.eligibleCount}
                    requiredCount={quorumCalcResult.requiredCount}
                    canUpdate={canEditAttendance}
                    isEnded={ctrlStatus === "ended"}
                    onSetAttendance={(id, st) => setAttendance(id, st as AttendanceStatus)}
                    agendaKey={activeAgendaKey}
                    agendaRecusedIds={agendaRecusedIds}
                    unverifiedAgendaRecusedIds={unverifiedAgendaRecusedIds}
                    scopedRecusal={scopedVotingRequired}
                    recusalBusy={!scopedVoting.workspace || scopedVoting.busy || !!scopedVoting.pending || hasUnavailableStudioSnapshots}
                    retryDisabled={!scopedVoting.workspace || scopedVoting.busy || hasUnavailableStudioSnapshots}
                    actorId={currentUser.id}
                    canRecuseSelf={hasGrant("mtg_join")}
                    retryRecusal={scopedVoting.pending?.action === "recuse" ? () => { if (scopedVoting.pending?.action === "recuse") void confirmRecusal(scopedVoting.pending); } : undefined}
                    onToggleAgendaRecusal={(userId) => {
                      if (scopedVotingRequired) {
                        if (agendaRecusedIds.has(userId)) { toast.error("Restoration requires an approved review policy."); return; }
                        if (!scopedVoting.workspace || scopedVoting.busy || scopedVoting.pending || hasUnavailableStudioSnapshots) return;
                        void confirmRecusal({ action: "recuse", agendaId: activeAgendaKey, voterId: userId, requestId: newVotingRequestId() });
                        return;
                      }
                      setAgendaRecusals(prev => {
                        const existing = prev[activeAgendaKey] ?? [];
                        const updated = existing.includes(userId)
                          ? existing.filter(id => id !== userId)
                          : [...existing, userId];
                        return { ...prev, [activeAgendaKey]: updated };
                      });
                    }}
                  />
                );
              })()}

              {/* ── MOTIONS & VOTING TAB ─────────────────────────────────── */}
              {panelTab === "motions" && scopedVotingRequired && (
                hasUnavailableStudioSnapshots
                  ? <p role="alert">Unavailable bound Studio agenda snapshot blocks voting until verified.</p>
                  : hasUnverifiedRecusals
                  ? <p role="alert">Confirm previous local recusals in Participants before voting.</p>
                  : <ScopedVotingPanel key={JSON.stringify([meetingId, votingSessionId, currentUser.id, votingAccessKey])} voting={scopedVoting} agendaId={agendaItems[activeIdx]?.key ?? ""} actorId={currentUser.id} actorName={currentUser.name} participants={baseParticipants.map(p => ({ value: p.id, label: p.name }))} />
              )}
              {panelTab === "motions" && !scopedVotingRequired && (
                <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem", flexShrink: 0 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.25rem" }}>
                    <p style={{ fontSize: "0.75rem", fontWeight: 700, color: "#94a3b8", letterSpacing: "0.02em", margin: 0 }}>Motions & Voting</p>

                  {/* Summary pills */}
                  </div>
                  {motions.length > 0 && (() => {
                    const passed   = motions.filter(m => m.status === "Passed").length;
                    const rejected = motions.filter(m => m.status === "Rejected").length;
                    const pending  = motions.filter(m => !["Passed","Rejected"].includes(m.status)).length;
                    const pill = (label: string, color: string) => (
                      <span style={{ fontSize: "0.65rem", padding: "0.15rem 0.45rem", borderRadius: 9999, background: `${color}22`, color, fontWeight: 700, border: `1px solid ${color}44` }}>{label}</span>
                    );
                    return (
                      <div style={{ display: "flex", gap: "0.3rem", flexWrap: "wrap", marginBottom: "0.1rem" }}>
                        {pill(`${motions.length} Motion${motions.length !== 1 ? "s" : ""}`, "#94a3b8")}
                        {passed   > 0 && pill(`${passed} Passed`,   "#22c55e")}
                        {rejected > 0 && pill(`${rejected} Rejected`, "#ef4444")}
                        {pending  > 0 && pill(`${pending} Pending`,  "#f59e0b")}
                        {activeVote?.status === "Open" && pill("Vote Open", "#a78bfa")}
                      </div>
                    );
                  })()}
                  <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center" }}>
                    {ctrlStatus === "in-progress" && canRecordMeeting && (
                      <div style={{ display: "flex", gap: "0.3rem" }}>
                        <button onClick={() => setMotionOpen(true)} style={{ padding: "0.2rem 0.5rem", borderRadius: "4px", background: "#334155", color: "#f1f5f9", border: "none", cursor: "pointer", fontSize: "0.68rem" }}>+ Motion</button>
                        <button
                          onClick={() => setVoteOpen(true)}
                          disabled={!canManageVotes || !quorumMet || activeVote?.status === "Open"}
                          title={!canManageVotes ? "Voting permission required" : !quorumMet ? "No quorum" : activeVote?.status === "Open" ? "A vote is already open" : "Open vote"}
                          style={{ padding: "0.2rem 0.5rem", borderRadius: "4px", background: quorumMet && activeVote?.status !== "Open" ? "var(--color-primary)" : "#334155", color: quorumMet && activeVote?.status !== "Open" ? "var(--color-text-on-primary, #fff)" : "#64748b", border: "none", cursor: quorumMet && activeVote?.status !== "Open" ? "pointer" : "not-allowed", fontSize: "0.68rem", fontWeight: 600 }}>
                          + Vote
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Active vote panel */}
                  {activeVote && activeVote.status === "Open" && (
                    <div style={{ padding: "0.75rem", borderRadius: "8px", background: "#1e1a3f", border: "1px solid #7c3aed44" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "0.5rem" }}>
                        <div>
                          <p style={{ margin: 0, fontSize: "0.78rem", fontWeight: 700, color: "#a78bfa" }}>🗳 Vote in Progress</p>
                          <p style={{ margin: "0.2rem 0 0", fontSize: "0.72rem", color: "#64748b" }}>{activeVote.motionTitle}</p>
                          <p style={{ margin: "0.1rem 0 0", fontSize: "0.66rem", color: "#475569" }}>{activeVote.voteType} · {activeVote.threshold} · {pendingVotes} pending</p>
                        </div>
                        {canRecordMeeting && (
                          <div style={{ display: "flex", gap: "0.3rem" }}>
                            <button onClick={() => { void closeVote(); }} disabled={closingVoteBusy} style={{ padding: "0.2rem 0.5rem", borderRadius: "4px", background: "#14532d", color: "#22c55e", border: "none", cursor: closingVoteBusy ? "wait" : "pointer", fontSize: "0.68rem", fontWeight: 600 }}>{closingVoteBusy ? "Saving vote…" : "Close Vote"}</button>
                            <button onClick={cancelVote} disabled={closingVoteBusy} style={{ padding: "0.2rem 0.4rem", borderRadius: "4px", background: "#7f1d1d", color: "#ef4444", border: "none", cursor: closingVoteBusy ? "wait" : "pointer", fontSize: "0.68rem" }}>Cancel</button>
                          </div>
                        )}
                      </div>

                      {/* Tally */}
                      <div style={{ display: "flex", gap: "0.4rem", marginBottom: "0.5rem" }}>
                        <TallyBadge label="For"     count={activeVote.votesFor}     color="#22c55e" />
                        <TallyBadge label="Against" count={activeVote.votesAgainst} color="#ef4444" />
                        <TallyBadge label="Abstain" count={activeVote.abstentions}  color="#94a3b8" />
                      </div>

                      {/* Cast vote — only for eligible voters */}
                      {canCastOwnBallot && activeVote.voteType !== "Secret Ballot" && (
                        <div>
                          <p style={{ fontSize: "0.68rem", color: "#64748b", margin: "0 0 0.3rem" }}>Cast your vote:</p>
                          <div style={{ display: "flex", gap: "0.3rem" }}>
                            {(["For","Against","Abstain"] as const).map(choice => (
                              <button
                                key={choice}
                                onClick={() => castVote(currentUser.id, choice)}
                                style={{ flex: 1, padding: "0.35rem 0.3rem", borderRadius: "6px", border: `1px solid ${activeVote.castVotes[currentUser.id] === choice ? (choice === "For" ? "#22c55e" : choice === "Against" ? "#ef4444" : "#64748b") : "#334155"}`, background: activeVote.castVotes[currentUser.id] === choice ? (choice === "For" ? "#14532d" : choice === "Against" ? "#7f1d1d" : "#1e293b") : "#1e293b", color: activeVote.castVotes[currentUser.id] === choice ? (choice === "For" ? "#22c55e" : choice === "Against" ? "#ef4444" : "#94a3b8") : "#64748b", cursor: "pointer", fontSize: "0.68rem", fontWeight: 600, display: "flex", alignItems: "center", justifyContent: "center", gap: "0.25rem" }}
                              >
                                {choice === "For" ? <ThumbsUp size={11} /> : choice === "Against" ? <ThumbsDown size={11} /> : <Minus size={11} />} {choice}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Individual vote tracking */}
                      {activeVote.voteType !== "Secret Ballot" && (
                        <div style={{ marginTop: "0.5rem" }}>
                          <p style={{ fontSize: "0.68rem", color: "#64748b", margin: "0 0 0.3rem" }}>Individual votes (Chair/Secretary can record):</p>
                          {participants.filter(p => ["Board Member","Independent Director","Chairperson"].includes(p.role) && votingEligibleIds.has(p.id)).map(p => (
                            <div key={p.id} style={{ display: "flex", alignItems: "center", gap: "0.4rem", padding: "0.2rem 0", borderBottom: "1px solid #1e293b" }}>
                              <span style={{ flex: 1, fontSize: "0.72rem", color: "#94a3b8" }}>{p.name.split(" ").slice(-1)[0]}</span>
                              {(["For","Against","Abstain"] as const).map(choice => (
                                <button
                                  key={choice}
                                  onClick={() => canRecordMeeting && votingEligibleIds.has(p.id) ? castVote(p.id, choice) : undefined}
                                  disabled={!canRecordMeeting || !votingEligibleIds.has(p.id)}
                                  style={{ padding: "0.1rem 0.3rem", borderRadius: "3px", border: "none", background: activeVote.castVotes[p.id] === choice ? (choice === "For" ? "#14532d" : choice === "Against" ? "#7f1d1d" : "#334155") : "transparent", color: activeVote.castVotes[p.id] === choice ? (choice === "For" ? "#22c55e" : choice === "Against" ? "#ef4444" : "#94a3b8") : "#475569", cursor: canRecordMeeting ? "pointer" : "default", fontSize: "0.65rem" }}
                                >
                                  {choice[0]}
                                </button>
                              ))}
                              {!activeVote.castVotes[p.id] && <span style={{ fontSize: "0.62rem", color: "#475569" }}>—</span>}
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Chairman casting vote (tie-breaking) */}
                      {canControlMeeting && activeVote.votesFor === activeVote.votesAgainst && activeVote.votesFor > 0 && (
                        <div style={{ marginTop: "0.5rem", padding: "0.4rem 0.5rem", borderRadius: "6px", background: "#1e293b", border: "1px solid #f59e0b44" }}>
                          <p style={{ fontSize: "0.68rem", color: "#f59e0b", margin: "0 0 0.3rem" }}>⚖ Tied — Chairperson casting vote</p>
                          <div style={{ display: "flex", gap: "0.3rem" }}>
                            <button onClick={() => setActiveVote(v => v ? { ...v, chairmanCastingVote: "For",     votesFor:      v.votesFor + 1     } : v)} style={{ padding: "0.2rem 0.5rem", borderRadius: "4px", background: "#14532d", color: "#22c55e", border: "none", cursor: "pointer", fontSize: "0.68rem" }}>Cast For</button>
                            <button onClick={() => setActiveVote(v => v ? { ...v, chairmanCastingVote: "Against", votesAgainst:  v.votesAgainst + 1 } : v)} style={{ padding: "0.2rem 0.5rem", borderRadius: "4px", background: "#7f1d1d", color: "#ef4444", border: "none", cursor: "pointer", fontSize: "0.68rem" }}>Cast Against</button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Closed/cancelled vote result */}
                  {activeVote && activeVote.status !== "Open" && (
                    <div style={{ padding: "0.6rem 0.75rem", borderRadius: "8px", background: "#1e293b", border: `1px solid ${activeVote.result === "Passed" ? "#22c55e44" : "#ef444444"}` }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <div>
                          <p style={{ margin: 0, fontSize: "0.78rem", fontWeight: 700, color: activeVote.status === "Cancelled" ? "#94a3b8" : activeVote.result === "Passed" ? "#22c55e" : "#ef4444" }}>
                            {activeVote.status === "Cancelled" ? "Vote Cancelled" : `Vote ${activeVote.result}`}
                          </p>
                          <p style={{ margin: "0.2rem 0 0", fontSize: "0.68rem", color: "#64748b" }}>{activeVote.motionTitle}</p>
                          {activeVote.status === "Closed" && (
                            <p style={{ margin: "0.1rem 0 0", fontSize: "0.66rem", color: "#475569" }}>
                              For: {activeVote.votesFor} · Against: {activeVote.votesAgainst} · Abstain: {activeVote.abstentions}
                            </p>
                          )}
                          {activeVote.reopenHistory.length > 0 && (
                            <p style={{ margin: "0.1rem 0 0", fontSize: "0.63rem", color: "#64748b" }}>Reopened {activeVote.reopenHistory.length}×</p>
                          )}
                        </div>
                        {canRecordMeeting && (
                          <button onClick={() => setReopenOpen(true)} style={{ padding: "0.2rem 0.4rem", borderRadius: "4px", background: "#334155", color: "#94a3b8", border: "none", cursor: "pointer", fontSize: "0.65rem", display: "flex", alignItems: "center", gap: "0.25rem" }}>
                            <RotateCcw size={10} /> Reopen
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Motion list */}
                  {motions.length === 0 && !activeVote && (
                    <p style={{ fontSize: "0.78rem", color: "#475569", textAlign: "center", padding: "1.5rem 0" }}>No motions recorded yet.</p>
                  )}
                  {motions.map(m => (
                    <div key={m.id} style={{ padding: "0.6rem 0.75rem", borderRadius: "8px", background: "#1e293b", border: "1px solid #334155" }}>
                      <p style={{ margin: 0, fontSize: "0.78rem", fontWeight: 700, color: "#f1f5f9" }}>{m.title}</p>
                      <p style={{ margin: "0.2rem 0 0", fontSize: "0.68rem", color: "#64748b" }}>By {m.proposedBy}{m.secondedBy ? ` · Seconded by ${m.secondedBy}` : ""}</p>
                      <div style={{ display: "flex", gap: "0.35rem", marginTop: "0.5rem", alignItems: "center" }}>
                        {canRecordMeeting && m.status === "Proposed" && !activeVote?.id && (
                          <>
                            <button onClick={() => setMotions(prev => prev.map(x => x.id === m.id ? { ...x, status: "Seconded" } : x))} style={{ padding: "0.2rem 0.4rem", borderRadius: "4px", background: "#1e3a5f", color: "#60a5fa", border: "none", cursor: "pointer", fontSize: "0.65rem" }}>Second</button>
                            <button onClick={() => setVoteOpen(true)} disabled={!canManageVotes} style={{ padding: "0.2rem 0.4rem", borderRadius: "4px", background: "var(--color-primary)", color: "var(--color-text-on-primary, #fff)", border: "none", cursor: canManageVotes ? "pointer" : "not-allowed", fontSize: "0.65rem" }}>Put to Vote</button>
                          </>
                        )}
                        
                        <span style={{ marginLeft: "auto", fontSize: "0.68rem", padding: "0.15rem 0.4rem", borderRadius: "4px", background: m.status === "Passed" ? "#14532d" : m.status === "Rejected" ? "#7f1d1d" : m.status === "Seconded" ? "#1e3a5f" : "#1e293b", color: m.status === "Passed" ? "#22c55e" : m.status === "Rejected" ? "#ef4444" : m.status === "Seconded" ? "#60a5fa" : "#94a3b8" }}>{m.status}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* ── DECISIONS & ACTIONS TAB ──────────────────────────────── */}
              {panelTab === "decisions" && (
                <LiveDecisionsTabPanel
                  meetingId={meetingId ?? ""}
                  quorumMet={quorumMet}
                  canCreate={ctrlStatus === "in-progress" && !isObserver(myRole)}
                  motions={motions}
                  agendaItemMotions={agendaItemMotions}
                  agendaMotionVotes={agendaMotionVotes}
                  agendaItems={agendaItems}
                  voteItems={voteItems}
                  decisionItems={decisionItems}
                  resolutionItems={resolutionItems}
                  actionItems={actionItems}
                  onOpenDecision={() => {
                    if (hasUnavailableStudioSnapshots) {
                      toast.error("Unavailable bound Studio agenda snapshot blocks recording formal decisions until verified.");
                      return;
                    }
                    setDecisionOpen(true);
                  }}
                  onOpenResolution={() => {
                    if (hasUnavailableStudioSnapshots) {
                      toast.error("Unavailable bound Studio agenda snapshot blocks recording formal resolutions until verified.");
                      return;
                    }
                    setResolutionOpen(true);
                  }}
                  onOpenAction={() => setActionOpen(true)}
                />
              )}

              {/* ── MINUTES TAB ──────────────────────────────────────────── */}
              {panelTab === "minutes" && (
                <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem", flexShrink: 0 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.25rem" }}>
                    <p style={{ fontSize: "0.75rem", fontWeight: 700, color: "#94a3b8", letterSpacing: "0.02em", margin: 0 }}>Live Minutes</p>
                    {ctrlStatus !== "not-started" && canDraftMinutes && (
                      <button onClick={() => setMinutesOpen(true)} style={{ padding: "0.2rem 0.5rem", borderRadius: "4px", background: "var(--color-primary)", color: "var(--color-text-on-primary, #fff)", border: "none", cursor: "pointer", fontSize: "0.68rem", fontWeight: 600 }}>Save Draft</button>
                    )}
                  </div>

                  {/* Captured summary — shows what's been recorded this session */}
                  {(() => {
                    const completedCount = Object.values(agendaStatuses).filter(s => s === "Completed").length;
                    const mid = meetingId ?? "";
                    const matchesMeeting = (item: unknown) => {
                      const r = item as { meeting_id?: string; source_meeting?: string };
                      return r.meeting_id === mid || r.source_meeting === mid;
                    };
                    const capturedDecisions   = decisionItems.filter(matchesMeeting).length;
                    const capturedResolutions = resolutionItems.filter(matchesMeeting).length;
                    const capturedActions     = actionItems.filter(matchesMeeting).length;
                    const totalMotions        = motions.length;
                    const hasNotes = Object.values(notes).some(n => n && n.trim().length > 0);
                    const statPill = (label: string, val: number, color: string) => (
                      <div style={{ flex: 1, textAlign: "center", padding: "0.4rem 0.25rem", borderRadius: "6px", background: "#0f172a" }}>
                        <p style={{ margin: 0, fontSize: "0.88rem", fontWeight: 700, color }}>{val}</p>
                        <p style={{ margin: 0, fontSize: "0.6rem", color: "#64748b", whiteSpace: "nowrap" }}>{label}</p>
                      </div>
                    );
                    return (
                      <div style={{ padding: "0.6rem", borderRadius: "8px", background: "#1e293b", border: "1px solid #334155", marginBottom: "0.25rem" }}>
                        <p style={{ margin: "0 0 0.5rem", fontSize: "0.68rem", fontWeight: 700, color: "#64748b", letterSpacing: "0.02em" }}>Captured This Meeting</p>
                        <div style={{ display: "flex", gap: "0.3rem", marginBottom: "0.45rem" }}>
                          {statPill("Agenda Done", completedCount, "#60a5fa")}
                          {statPill("Motions", totalMotions, "#a78bfa")}
                          {statPill("Decisions", capturedDecisions, "#22c55e")}
                          {statPill("Actions", capturedActions, "#f59e0b")}
                        </div>
                        {capturedResolutions > 0 && (
                          <p style={{ margin: 0, fontSize: "0.68rem", color: "#64748b" }}>
                            + {capturedResolutions} resolution{capturedResolutions !== 1 ? "s" : ""} recorded
                          </p>
                        )}
                        <div style={{ marginTop: "0.4rem", display: "flex", gap: "0.3rem", alignItems: "center" }}>
                          <span style={{ fontSize: "0.65rem", color: hasNotes ? "#22c55e" : "#475569" }}>
                            {hasNotes ? "✓ Discussion notes captured" : "No discussion notes yet"}
                          </span>
                          <span style={{ fontSize: "0.65rem", color: "#334155" }}>·</span>
                          <span style={{ fontSize: "0.65rem", color: quorumMet ? "#22c55e" : "#ef4444" }}>
                            {quorumMet ? "✓ Quorum met" : "✗ Quorum lost"}
                          </span>
                        </div>
                      </div>
                    );
                  })()}

                  <p style={{ margin: "0.25rem 0 0", fontSize: "0.68rem", fontWeight: 700, color: "#64748b", letterSpacing: "0.02em" }}>Discussion Notes</p>

                  {agendaItems.map((item, idx) => (
                    <div key={item.key} style={{ borderRadius: "8px", border: "1px solid #334155", overflow: "hidden" }}>
                      <div style={{ padding: "0.45rem 0.6rem", background: agendaStatuses[idx] === "In Discussion" ? "#1e3a5f" : "#1e293b", fontSize: "0.75rem", fontWeight: 600, color: "#f1f5f9" }}>
                        {idx + 1}. {item.title}
                      </div>
                      <textarea value={notes[idx] ?? ""} onChange={e => setNotes(p => ({ ...p, [idx]: e.target.value }))} placeholder="Notes…" disabled={ctrlStatus === "ended" || isObserver(myRole)} style={{ width: "100%", minHeight: 50, padding: "0.4rem 0.6rem", fontSize: "0.75rem", border: "none", borderTop: "1px solid #334155", background: "#0f172a", color: "#f1f5f9", resize: "vertical", fontFamily: "inherit", boxSizing: "border-box" }} />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* ── CHAT OVERLAY ─────────────────────────────────────────────────────── */}
      {chatOpen && (
        <div className="convay-live-chat" role="region" aria-label="Meeting chat" style={{ position: "fixed", bottom: 80, right: panelOpen ? 376 : 16, width: 300, height: 360, background: "#1e293b", border: "1px solid #334155", borderRadius: "12px", display: "flex", flexDirection: "column", zIndex: 100 }}>
          <div style={{ padding: "0.6rem 0.75rem", borderBottom: "1px solid #334155", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontSize: "0.78rem", fontWeight: 700 }}>Chat</span>
            <button onClick={() => setChatOpen(false)} style={{ background: "none", border: "none", cursor: "pointer", color: "#64748b" }}><X size={14} /></button>
          </div>
          <div style={{ flex: 1, overflowY: "auto", padding: "0.5rem 0.75rem", display: "flex", flexDirection: "column", gap: "0.4rem" }}>
            {chatMessages.length === 0 && <p style={{ fontSize: "0.75rem", color: "#475569", textAlign: "center", padding: "1rem 0" }}>No messages yet.</p>}
            {chatMessages.map(m => (
              <div key={m.id} style={{ padding: "0.3rem 0.5rem", borderRadius: "6px", background: "#0f172a" }}>
                <p style={{ margin: 0, fontSize: "0.72rem", fontWeight: 700, color: "var(--color-primary)" }}>{m.from} <span style={{ fontWeight: 400, color: "#475569" }}>{m.time}</span></p>
                <p style={{ margin: 0, fontSize: "0.78rem", color: "#f1f5f9" }}>{m.text}</p>
              </div>
            ))}
          </div>
          <div style={{ padding: "0.4rem 0.5rem", borderTop: "1px solid #334155", display: "flex", gap: "0.4rem" }}>
            <input value={chatInput} onChange={e => setChatInput(e.target.value)} onKeyDown={e => { if (e.key === "Enter") void sendChat(); }} placeholder="Type a message…" style={{ flex: 1, padding: "0.35rem 0.5rem", borderRadius: "6px", border: "1px solid #334155", background: "#0f172a", color: "#f1f5f9", fontSize: "0.78rem" }} />
            <Button type="button" variant="primary" size="lg" onClick={() => { void sendChat(); }} disabled={chatBusy || !chatInput.trim()}>Send</Button>
          </div>
        </div>
      )}

      {/* Persisted participant reactions, refreshed from SQL across clients. */}
      {isOnlineMeeting && recentReactions.length > 0 && phase === "meeting" && (
        <div role="status" aria-live="polite" style={{ position: "fixed", bottom: 140, left: "50%", transform: "translateX(-50%)", zIndex: 100, background: "#1e293b", border: "1px solid #334155", padding: "0.4rem 0.7rem", borderRadius: 12, color: "#f1f5f9", fontSize: "0.8rem" }}>
          {recentReactions.map(e => <span key={e.id} style={{ marginRight: 12 }}>
            {String(e.metadata?.sender ?? "Participant")} {e.content}
          </span>)}
        </div>
      )}
      {/* ── REACTIONS ────────────────────────────────────────────────────────── */}
      {reactionsOpen && (
        <div className="convay-live-reactions" role="group" aria-label="Meeting reactions" style={{ position: "fixed", bottom: 80, left: "50%", transform: "translateX(-50%)", display: "flex", gap: "0.5rem", padding: "0.5rem 0.75rem", background: "#1e293b", borderRadius: "9999px", border: "1px solid #334155", zIndex: 100 }}>
          {REACTIONS.map(r => (
            <button key={r} disabled={signalBusy} onClick={() => {
              if (isOnlineMeeting) void writeLiveSignal("reaction", r);
              else { toast(r); setReactionsOpen(false); }
            }} style={{ fontSize: "1.3rem", background: "none", border: "none", cursor: signalBusy ? "wait" : "pointer" }}>{r}</button>
          ))}
          <button onClick={() => setReactionsOpen(false)} style={{ background: "none", border: "none", cursor: "pointer", color: "#64748b" }}><X size={14} /></button>
        </div>
      )}

      {/* ── CLOSURE CHECKLIST ────────────────────────────────────────────────── */}
      {closureOpen && (
        <LiveClosureModal
          voteOpen={activeVote?.status === "Open"}
          closureChecklist={CLOSURE_CHECKLIST}
          closureChecked={closureChecked}
          closureAllChecked={closureAllChecked}
          summaryRows={[
            { label: "Duration", value: fmtTime(elapsed) },
            { label: "Completed", value: `${Object.values(agendaStatuses).filter(s => s === "Completed").length}/${agendaItems.length}` },
            { label: "Deferred", value: String(Object.values(agendaStatuses).filter(s => s === "Deferred").length) },
            { label: "Skipped", value: String(Object.values(agendaStatuses).filter(s => s === "Skipped").length) },
            { label: "Motions", value: String(motions.length) },
            { label: "Actions", value: "Recorded in register" },
            { label: "Present", value: `${presentCount} participants` },
            { label: "Quorum", value: quorumStatusLabel(quorumCalcResult) },
          ]}
          onToggleCheck={(key, checked) => setClosureChecked(p => ({ ...p, [key]: checked }))}
          onContinue={() => setClosureOpen(false)}
          onConfirmEnd={() => { setClosureOpen(false); setEndConfirmOpen(true); }}
        />
      )}

      {/* ── MODALS ───────────────────────────────────────────────────────────── */}
      {motionOpen && !scopedVotingRequired && (
        <LiveEntryModal
          title="Add Motion"
          formId="live-motion-form"
          submitLabel="Record Motion"
          fields={MOTION_FORM_FIELDS.map(f =>
            f.key === "proposed_by" ? { ...f, type: "select" as const, options: presentParticipantOptions }
            : f.key === "seconded_by" ? { ...f, type: "select" as const, options: presentParticipantOptions.filter(o => (typeof o === "object" ? o.value : o) !== motionProposer) }
            : f
          )}
          onClose={() => { setMotionOpen(false); setMotionProposer(""); }}
          onSubmit={handleMotionSubmit}
          onValuesSync={vals => { const p = String(vals.proposed_by ?? ""); if (p !== motionProposer) setMotionProposer(p); }}
        />
      )}

      {voteOpen && !scopedVotingRequired && (
        <LiveEntryModal
          title="Open Vote"
          formId="live-vote-form"
          submitLabel="Open Vote"
          fields={[
            { key: "vote_title", label: "Vote Title", type: "text", required: true, span: true },
            { key: "related_motion", label: "Related Motion", type: "select", options: motionOptions, span: true },
            { key: "vote_type", label: "Voting Method", type: "select", options: ["Open", "Show of Hands", "Secret Ballot"], defaultValue: "Open" },
            { key: "threshold", label: "Threshold", type: "select", options: ["Simple Majority", "Two-Thirds", "Three-Quarters", "Unanimous"], defaultValue: "Simple Majority" },
            { key: "notes", label: "Notes", type: "textarea", span: true, rows: 2 },
          ]}
          onClose={() => setVoteOpen(false)}
          onSubmit={handleVoteSubmit}
        />
      )}

      {decisionOpen && (
        <LiveEntryModal
          title="Record Decision"
          formId="live-decision-form"
          submitLabel="Record Decision"
          fields={[
            { key: "decision_title", label: "Decision Title", type: "text", required: true, span: true },
            { key: "decision_type", label: "Decision Type", type: "select", required: true, options: ["Resolution", "Directive", "Policy Approval", "Budget Approval", "Appointment", "Deferral", "Rejection"] },
            { key: "decision_owner", label: "Responsible Owner", type: "select", options: activeUserOptions },
            { key: "effective_date", label: "Effective Date", type: "date" },
            { key: "summary", label: "Summary", type: "textarea", span: true, rows: 3 },
          ]}
          onClose={() => setDecisionOpen(false)}
          onSubmit={handleDecisionSubmit}
        />
      )}

      {resolutionOpen && (
        <LiveEntryModal
          title="Create Resolution"
          formId="live-resolution-form"
          submitLabel="Create Resolution"
          fields={[
            { key: "resolution_title", label: "Resolution Title", type: "text", required: true, span: true },
            { key: "resolution_type", label: "Resolution Type", type: "select", required: true, options: ["Ordinary", "Special", "Extraordinary", "Written"] },
            { key: "resolution_text", label: "Resolution Text", type: "textarea", required: true, span: true, rows: 4 },
            { key: "decision_owner", label: "Resolution Owner", type: "select", options: activeUserOptions },
            { key: "passed_by", label: "Passed By", type: "select", options: ["Unanimous Vote", "Majority Vote", "Show of Hands", "Poll"] },
            { key: "votes_for", label: "Votes For", type: "text", defaultValue: String(activeVote?.votesFor ?? "") },
            { key: "votes_against", label: "Votes Against", type: "text", defaultValue: String(activeVote?.votesAgainst ?? "") },
            { key: "abstentions", label: "Abstentions", type: "text", defaultValue: String(activeVote?.abstentions ?? "") },
            { key: "effective_date", label: "Effective Date", type: "date" },
          ]}
          onClose={() => setResolutionOpen(false)}
          onSubmit={handleResolutionSubmit}
        />
      )}

      {actionOpen && (
        <LiveEntryModal
          title="Create Action Item"
          formId="live-action-form"
          submitLabel="Create Action Item"
          fields={[
            { key: "action_title", label: "Action Title", type: "text", required: true, span: true },
            { key: "assigned_to", label: "Assigned To", type: "select", required: true, options: activeUserOptions },
            { key: "due_date", label: "Due Date", type: "date", required: true },
            { key: "priority", label: "Priority", type: "select", options: ["Critical", "High", "Normal", "Low"], defaultValue: "Normal" },
            { key: "description", label: "Description", type: "textarea", span: true, rows: 3 },
          ]}
          onClose={() => setActionOpen(false)}
          onSubmit={handleActionSubmit}
        />
      )}

      {minutesOpen && (
        <LiveEntryModal
          title={ctrlStatus === "ended" ? "Review Auto-Generated Draft Minutes" : "Save Draft Minutes"}
          formId="live-minutes-form"
          submitLabel="Save Draft Minutes"
          cancelLabel={ctrlStatus === "ended" ? "Close & Review Later" : "Cancel"}
          fields={MINUTES_FORM_FIELDS.map(f =>
            f.key === "minute_taker"
              ? { ...f, type: "select" as const, options: presentParticipantOptions.length > 0 ? presentParticipantOptions : activeUserOptions }
              : f
          )}
          initialValues={{
            meeting_id: meetingId ?? "",
            meeting_title: meeting?.meeting_title ?? "",
            quorum_statement: `Quorum: ${presentCount}/${quorumRequired} present. Rule: ${quorumRuleDisplay}.`,
            discussion_summary: agendaItems.map((item, idx) => {
              const st = agendaStatuses[idx] ?? "Not Started";
              const note = notes[idx] ? `\n${notes[idx]}` : "";
              return `${idx + 1}. ${item.title} [${st}]${note}`;
            }).join("\n\n"),
            closing_time: timeline["ended_at"] ?? nowISO(),
          }}
          onClose={() => { setMinutesOpen(false); if (ctrlStatus === "ended") onClose(); }}
          onSubmit={handleMinutesSubmit}
          banner={ctrlStatus === "ended" ? (
            <div style={{ padding: "0.5rem 0.75rem", borderRadius: "6px", background: "var(--color-primary-50,#eff6ff)", border: "1px solid var(--color-primary)", marginBottom: "1rem", fontSize: "0.8rem", color: "var(--color-primary)" }}>
              ✓ Structured draft minutes were auto-generated from meeting data. Fill in the minute-taker and review. Or close and edit in Minutes Management.
            </div>
          ) : undefined}
        />
      )}

      {endConfirmOpen && (
        <SConfirmModal title="End Meeting for All" message="This will end the meeting for all participants. You will be prompted to save draft minutes." confirmLabel="End Meeting" onConfirm={() => { setEndConfirmOpen(false); void handleEnd(); }} onClose={() => setEndConfirmOpen(false)} danger />
      )}

      {leaveConfirmOpen && (() => {
        const myParticipantId = currentUser.id;
        const wasPresent = ctrlStatus === "in-progress" && ACTIVE_STATES.includes(attendanceMap[myParticipantId] ?? "Not Joined" as AttendanceStatus);
        const willLoseQuorum = wasPresent && quorumMet && (() => {
          const updatedMap = { ...attendanceMap, [myParticipantId]: "Left" as AttendanceStatus };
          const updatedPresentIds = Object.entries(updatedMap).filter(([, s]) => ACTIVE_STATES.includes(s as AttendanceStatus)).map(([id]) => id);
          const updatedPresQuorum = meetingLinks.filter(l => l.quorum_eligible && updatedPresentIds.includes(l.user_id));
          const calc = calculateMeetingQuorum({ boardCommitteeId: meeting?.committee ?? "", boardCommitteeName: meeting?.committee ?? "", participantLinks: updatedPresQuorum, governanceBodies: govBodies, quorumRules });
          return calc.status === "not_expected";
        })();
        const message = willLoseQuorum
          ? "Warning: your departure will cause quorum loss and may suspend the meeting. Are you sure you want to leave?"
          : "You will be marked as Left and disconnected from the meeting.";
        return (
          <SConfirmModal
            title="Leave Meeting"
            message={message}
            confirmLabel="Leave"
            onConfirm={() => {
              setLeaveConfirmOpen(false);
              if (isOnlineMeeting) {
                // One confirmed online Leave wins over later disconnect/unmount callbacks.
                const transition = onlinePresence.onLeaveConfirmed(wasPresent);
                if (transition) setAttendance(myParticipantId, transition);
              } else if (wasPresent) {
                // Preserve approved physical-meeting Leave behavior.
                setAttendance(myParticipantId, "Left");
              }
              onClose();
            }}
            onClose={() => setLeaveConfirmOpen(false)}
            danger
          />
        );
      })()}

      {/* Reopen vote modal */}
      {reopenOpen && !scopedVotingRequired && (
        <AppModal open title="Reopen Vote" onClose={() => setReopenOpen(false)} footer={
          <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.5rem" }}>
            <Button type="button" variant="ghost" size="lg" onClick={() => setReopenOpen(false)}>Cancel</Button>
            <Button type="button" variant="primary" size="lg" onClick={() => { reopenVote(reopenReason); setReopenOpen(false); setReopenReason(""); }} disabled={!reopenReason.trim()}>Reopen Vote</Button>
          </div>
        }>
          <div style={{ padding: "1rem 0" }}>
            <p style={{ fontSize: "0.82rem", color: "var(--color-text-secondary)", marginBottom: "0.75rem" }}>
              Provide a reason for reopening this vote. This will be recorded in the vote history.
            </p>
            <textarea
              value={reopenReason}
              onChange={e => setReopenReason(e.target.value)}
              placeholder="Reason for reopening…"
              style={{ width: "100%", minHeight: 80, padding: "0.5rem 0.75rem", borderRadius: "var(--radius)", border: "1px solid var(--border)", background: "var(--background)", color: "var(--foreground)", fontSize: "0.85rem", resize: "vertical", fontFamily: "inherit", boxSizing: "border-box" }}
            />
          </div>
        </AppModal>
      )}

      {/* ── DOCUMENT VIEWER OVERLAY (Spec §12) — renders above live workspace, preserves session ── */}
      {viewerDoc && (
        <div style={{ position: "fixed", inset: 0, zIndex: 200, background: "#0f172a", display: "flex", flexDirection: "column" }}>
          <div style={{ height: 48, background: "#1e293b", borderBottom: "1px solid #334155", display: "flex", alignItems: "center", padding: "0 1rem", gap: "0.75rem", flexShrink: 0 }}>
            <button onClick={() => setViewerDoc(null)} style={{ background: "none", border: "none", cursor: "pointer", color: "#94a3b8", display: "flex", alignItems: "center", gap: "0.35rem", fontSize: "0.78rem", padding: "0.3rem 0.5rem", borderRadius: "6px" }}>
              <ArrowLeft size={14} /> Back to Meeting
            </button>
            <div style={{ flex: 1, minWidth: 0 }}>
              <p style={{ margin: 0, fontSize: "0.82rem", fontWeight: 600, color: "#f1f5f9", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{viewerDoc.doc_name ?? viewerDoc.title}</p>
              <p style={{ margin: 0, fontSize: "0.68rem", color: "#64748b" }}>v{viewerDoc.version ?? "1.0"} · {viewerDoc.confidentiality ?? "Confidential"} · {viewerDoc.doc_type ?? "Document"}</p>
            </div>
            <span style={{ fontSize: "0.68rem", padding: "0.15rem 0.45rem", borderRadius: 9999, background: "#1e3a5f", color: "#60a5fa", fontWeight: 600 }}>Read-only · Live Meeting</span>
          </div>
          <div style={{ flex: 1, overflow: "auto" }}>
            <DocumentWorkspaceRouter
              document={viewerDoc}
              provider={getEditorProvider()}
              canEdit={false}
              onClose={() => setViewerDoc(null)}
              onRichText={() => {/* read-only rich text: handled by router fallback */}}
            />
          </div>
        </div>
      )}

      {/* Agenda reason modal — Defer / Skip / Reopen */}
      {agendaReasonModal && (
        <AppModal open title={`${agendaReasonModal.action} Agenda Item`} size="sm"
          onClose={() => { setAgendaReasonModal(null); setAgendaReasonText(""); }}
          footer={
            <>
              <SecondaryButton onClick={() => { setAgendaReasonModal(null); setAgendaReasonText(""); }}>Cancel</SecondaryButton>
              <PrimaryButton disabled={!agendaReasonText.trim()} onClick={() => {
                const { action, idx } = agendaReasonModal;
                if (action === "Defer") {
                  setAgendaStatuses(p => ({ ...p, [idx]: "Deferred" }));
                } else if (action === "Skip") {
                  setAgendaStatuses(p => ({ ...p, [idx]: "Skipped" }));
                  const next = idx + 1;
                  if (next < agendaItems.length) { setAgendaStatuses(p => ({ ...p, [next]: "In Discussion" })); setActiveIdx(next); }
                } else {
                  setAgendaStatuses(p => {
                    const n: Record<number, AgendaStatus> = {};
                    Object.entries(p).forEach(([k, v]) => { n[Number(k)] = v === "In Discussion" ? "Not Started" : v; });
                    n[idx] = "In Discussion";
                    return n;
                  });
                  setActiveIdx(idx);
                }
                setAgendaReasonModal(null); setAgendaReasonText("");
              }}>{agendaReasonModal.action}</PrimaryButton>
            </>
          }>
          <div style={{ padding: "0.5rem 0" }}>
            <p style={{ margin: "0 0 0.75rem", fontSize: "0.82rem", color: "var(--color-text-secondary)" }}>
              Item: <strong>{agendaItems[agendaReasonModal.idx]?.title ?? "—"}</strong>
            </p>
            <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, marginBottom: "0.35rem" }}>
              Reason <span style={{ color: "#ef4444" }}>*</span>
            </label>
            <textarea
              value={agendaReasonText}
              onChange={e => setAgendaReasonText(e.target.value)}
              placeholder={`Reason for ${agendaReasonModal.action.toLowerCase()}…`}
              rows={3}
              style={{ width: "100%", padding: "0.45rem 0.65rem", borderRadius: "var(--radius)", border: "1px solid var(--border)", background: "var(--background)", color: "var(--foreground)", fontSize: "0.85rem", resize: "vertical", fontFamily: "inherit", boxSizing: "border-box" }}
            />
          </div>
        </AppModal>
      )}

      {/* Temporary Agenda modal */}
      {tempAgendaOpen && (
        <AppModal open title="Create Temporary Agenda" size="md" onClose={() => { if (!tempAgendaBusy) setTempAgendaOpen(false); }}
          footer={<><SecondaryButton disabled={tempAgendaBusy} onClick={() => setTempAgendaOpen(false)}>Cancel</SecondaryButton><PrimaryButton onClick={handleCreateTempAgenda} disabled={tempAgendaBusy || !tempAgendaTitle.trim()}>{tempAgendaBusy ? "Creating…" : "Create"}</PrimaryButton></>}>
          <div style={{ display: "flex", flexDirection: "column", gap: "1rem", padding: "0.5rem 0" }}>
            <p style={{ margin: 0, fontSize: "0.82rem", color: "var(--color-text-secondary)" }}>
              This agenda will be marked as <strong>Pending Approval</strong> and must be reviewed after the meeting before becoming permanent.
            </p>
            <div>
              <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, marginBottom: "0.35rem" }}>Agenda Title <span style={{ color: "#ef4444" }}>*</span></label>
              <input disabled={tempAgendaBusy} value={tempAgendaTitle} onChange={e => setTempAgendaTitle(e.target.value)} placeholder="Enter agenda title…" style={{ width: "100%", padding: "0.45rem 0.65rem", borderRadius: "var(--radius)", border: "1px solid var(--border)", background: "var(--background)", color: "var(--foreground)", fontSize: "0.85rem", boxSizing: "border-box" }} />
            </div>
            <div>
              <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, marginBottom: "0.35rem" }}>Description</label>
              <textarea disabled={tempAgendaBusy} value={tempAgendaDesc} onChange={e => setTempAgendaDesc(e.target.value)} placeholder="Optional description or context…" rows={3} style={{ width: "100%", padding: "0.45rem 0.65rem", borderRadius: "var(--radius)", border: "1px solid var(--border)", background: "var(--background)", color: "var(--foreground)", fontSize: "0.85rem", resize: "vertical", fontFamily: "inherit", boxSizing: "border-box" }} />
            </div>
          </div>
        </AppModal>
      )}
    </div>
  );
}

// ─── Small helpers ────────────────────────────────────────────────────────────

function TallyBadge({ label, count, color }: { label: string; count: number; color: string }) {
  return (
    <div style={{ flex: 1, padding: "0.3rem", borderRadius: "6px", background: `${color}11`, border: `1px solid ${color}33`, textAlign: "center" }}>
      <p style={{ margin: 0, fontSize: "1rem", fontWeight: 700, color }}>{count}</p>
      <p style={{ margin: 0, fontSize: "0.62rem", color: "#64748b" }}>{label}</p>
    </div>
  );
}


function DockButton({ children, label, active, danger, onClick }: { children: ReactNode; label: string; active?: boolean; danger?: boolean; onClick: () => void }) {
  const bg    = danger ? "rgba(239,68,68,0.18)"    : active ? "rgba(96,165,250,0.14)"  : "#1e293b";
  const color = danger ? "#f87171"                 : active ? "#93c5fd"                : "#64748b";
  const border = danger ? "1px solid rgba(239,68,68,0.38)" : active ? "1px solid rgba(96,165,250,0.32)" : "1px solid transparent";
  return (
    <button onClick={onClick} title={label} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "0.25rem", padding: "0.45rem 0.65rem", borderRadius: "10px", background: bg, color, border, cursor: "pointer", position: "relative", minWidth: 48, transition: "background 0.15s, color 0.15s, border-color 0.15s" }}>
      {children}
      <span style={{ fontSize: "0.6rem", lineHeight: 1, fontWeight: 500 }}>{label}</span>
    </button>
  );
}
