import React from "react";
import { useRegularMeetingVoting } from "./useRegularMeetingVoting";
import { ScopedVotingPanel } from "./ScopedVotingPanel";
import { requiresScopedVoting, blocksMeetingEndForVoting, unverifiedLocalRecusals } from "./votingIntegrationGates";
import { newVotingRequestId } from "../../services/supabase/regularMeetingVoting";
import { LIVE_MEETINGS_RELEASED } from "../../services/liveMeetingReleaseGate";
import "../../../styles/live-meeting-responsive.css";
import { useState, useEffect, useCallback, useMemo, useRef, type CSSProperties } from "react";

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
import { MeetingDockButton as DockButton } from "./MeetingDockButton";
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
import { LiveChatPanel } from "./LiveChatPanel";
import { UniversalLiveMeetingShell, type UniversalLiveTab } from "./UniversalLiveMeetingShell";
import {
  computeSafeInitials,
  countUnreadChatMessages,
  dedupeParticipantLinks,
  projectChatMessages,
  resolveEffectiveActiveSpeaker,
  resolveGovernanceContext,
  resolveUserDisplayName,
  shortDisplayName,
} from "./liveMeetingPanelHelpers";

// ─── Types ────────────────────────────────────────────────────────────────────

type MeetingCtrlStatus = "not-started" | "in-progress" | "paused" | "on-break" | "adjourned" | "ended";

// Spec-aligned attendance states (Section 6)
type AttendanceStatus  = "Not Joined" | "Present" | "Temporarily Away" | "Left" | "Excused" | "Recused";
const ACTIVE_STATES: AttendanceStatus[] = ["Present", "Temporarily Away"];
const EMPTY_ATTENDANCE: Record<string, AttendanceStatus> = Object.freeze({});
const EMPTY_LIVE_MOTIONS: LiveMotion[] = [];
const EMPTY_LOCAL_BALLOTS: Record<string, Record<string, "For" | "Against" | "Abstain">> = Object.freeze({});
type AgendaStatus      = "Not Started" | "In Discussion" | "Completed" | "Deferred" | "Skipped";
type ViewMode          = "speaker" | "grid" | "document";
type PanelTab          = "agenda" | "documents" | "participants" | "chat" | "motions" | "decisions" | "minutes" | "template";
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
        <select aria-label={`Attendance status for ${e.name}`} value={status} onChange={ev => onSetAttendance(e.id, ev.target.value)} disabled={isEnded || !canUpdate} style={{ fontSize: "0.66rem", padding: "0.15rem 0.25rem", borderRadius: "4px", border: "1px solid #334155", background: "#0f172a", color: "#94a3b8", cursor: "pointer" }}>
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
  const sz = size === "large" ? 84 : size === "small" ? 32 : 52;
  const nameSz = size === "large" ? "0.94rem" : size === "small" ? "0.66rem" : "0.78rem";
  const roleSz = size === "small" ? "0.6rem" : "0.7rem";
  const hue = [...(p.id || p.name || "b")].reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) % 360, 210);
  const label = size === "large" ? p.name : shortDisplayName(p.name);
  return (
    <div style={{ position: "relative", borderRadius: "12px", overflow: "hidden", background: "radial-gradient(circle at 50% 35%, #1a2740 0%, #0e172a 100%)", ...(size === "large" ? { flex: 1, minHeight: 220 } : { aspectRatio: "16/9" }), display: "flex", alignItems: "center", justifyContent: "center", border: isActive ? "2px solid var(--color-primary)" : "1px solid #26364d" }}>
      <div style={{ width: sz, height: sz, borderRadius: "50%", background: p.isCameraOff ? "var(--color-primary)" : `hsl(${hue},44%,34%)`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: `${Math.round(sz * 0.36)}px`, fontWeight: 700, color: "#fff", letterSpacing: "0.02em", boxShadow: "0 8px 24px rgba(2,6,23,0.45)" }}>
        {p.initials}
      </div>
      <div style={{ position: "absolute", bottom: 0, left: 0, right: 0, padding: size === "small" ? "0.28rem 0.45rem" : "0.55rem 0.75rem", background: "linear-gradient(transparent, rgba(2,6,23,0.85))", display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: "0.4rem" }}>
        <div style={{ minWidth: 0 }}>
          <p style={{ margin: 0, fontSize: nameSz, fontWeight: 600, color: "#f8fafc", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{label}</p>
          {size !== "small" && <p style={{ margin: "0.05rem 0 0", fontSize: roleSz, color: "#cbd5e1" }}>{p.role}</p>}
        </div>
        <div style={{ display: "flex", gap: "0.28rem", flexShrink: 0, alignItems: "center" }}>
          {p.isMuted    && <MicOff  size={size === "small" ? 10 : 13} style={{ color: "#ef4444" }} />}
          {p.isSpeaking && <Mic     size={size === "small" ? 10 : 13} style={{ color: "#22c55e" }} />}
          {p.handRaised && <Hand    size={size === "small" ? 10 : 13} style={{ color: "#f59e0b" }} />}
          {size !== "small" && <Signal size={12} style={{ color: CONNECTION_COLOR[p.connectionQuality] }} />}
        </div>
      </div>
      {p.isHost && size !== "small" && (
        <div style={{ position: "absolute", top: "0.5rem", left: "0.5rem", padding: "0.18rem 0.5rem", borderRadius: "6px", background: "rgba(124,58,237,0.88)", fontSize: "0.62rem", fontWeight: 700, color: "#fff", letterSpacing: "0.04em" }}>HOST</div>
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
          <button type="button" onClick={onResolve} title={isResolved ? "Reopen" : "Resolve"} style={{ background: "none", border: "none", cursor: "pointer", fontSize: "0.6rem", color: isResolved ? "#22c55e" : "#64748b", padding: "0 2px" }}>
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
            <button type="button" onClick={submit} style={{ padding: "0.25rem 0.5rem", borderRadius: "4px", background: "var(--color-primary)", color: "var(--color-text-on-primary, #fff)", border: "none", cursor: "pointer", fontSize: "0.65rem", fontWeight: 600 }}>Send</button>
            <button type="button" onClick={() => setReplyOpen(false)} style={{ padding: "0.25rem 0.4rem", borderRadius: "4px", background: "#334155", color: "#94a3b8", border: "none", cursor: "pointer", fontSize: "0.65rem" }}>✕</button>
          </div>
        ) : (
          <button type="button" onClick={() => setReplyOpen(true)} style={{ marginTop: "0.35rem", background: "none", border: "none", cursor: "pointer", color: "#60a5fa", fontSize: "0.65rem", padding: 0 }}>Reply</button>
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

  // Build participant list from registry — no synthetic defaults, UUID-safe and deduplicated
  const baseParticipants: VirtualParticipant[] = useMemo(() => {
    // Resolve signed-in voter IDs from the SQL-backed meeting participant links first.
    const linksForMeeting = allParticipantLinks.filter(l => l.meeting_id === meetingId);
    if (linksForMeeting.length > 0) {
      const uniqueLinks = dedupeParticipantLinks(linksForMeeting);
      return uniqueLinks.map(l => {
        const name = resolveUserDisplayName({
          userId: l.user_id,
          bmsUsers,
          currentUser,
          participants: allParticipants,
          fallbackRole: l.participant_type,
        });
        return {
          id: l.user_id, name, role: l.participant_type,
          initials: computeSafeInitials(name, l.participant_type),
          isMuted: false, isCameraOff: false, isSpeaking: false, handRaised: false,
          connectionQuality: "good" as ConnectionQuality, isHost: l.participant_type === "Chairperson",
        };
      });
    }
    // Legacy participant entries are display-only if canonical links are absent.
    // They must never grant ballot eligibility without a real linked user.
    const fromReg = allParticipants.filter(p => p.meeting_id === meetingId);
    if (fromReg.length > 0) {
      return fromReg.map(p => {
        const name = resolveUserDisplayName({
          userId: p.name || p.participant_id,
          bmsUsers,
          currentUser,
          participants: allParticipants,
          fallbackRole: p.role,
        });
        return {
          id: p.participant_id, name, role: p.role, initials: computeSafeInitials(name, p.role),
          isMuted: false, isCameraOff: false, isSpeaking: false, handRaised: false,
          connectionQuality: "good" as ConnectionQuality, isHost: p.role === "Chairperson",
        };
      });
    }
    return []; // no canonical data — empty state shown in UI
  }, [allParticipantLinks, allParticipants, bmsUsers, currentUser, meetingId]);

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

  // ── Governance quorum (resolves both body name and canonical GB-* ID) ──────
  const governanceCtx = useMemo(
    () =>
      resolveGovernanceContext({
        committeeRef: meeting?.committee,
        meetingId,
        govBodies,
        partGroups,
        quorumRules,
      }),
    [meeting?.committee, meetingId, govBodies, partGroups, quorumRules],
  );
  const govBody = governanceCtx.govBody;
  const partGroup = governanceCtx.partGroup;
  const govQuorumRule = governanceCtx.govQuorumRule;
  const govDisplayName = governanceCtx.displayName;
  const govBoardCommitteeId = governanceCtx.boardCommitteeId;
  const govBoardCommitteeName = governanceCtx.boardCommitteeName;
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
        const saved = await readLiveAttendance(meetingId, target, gate.sessionId);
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
  const [chatLastSeenAt, setChatLastSeenAt] = useState<string | null>(null);
  const [mobileOverflowOpen, setMobileOverflowOpen] = useState(false);
  const [selectedVoteMotionId, setSelectedVoteMotionId] = useState<string>("");
  const workspaceRootRef = useRef<HTMLDivElement | null>(null);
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

  const projectedChatMessages = useMemo(
    () =>
      projectChatMessages({
        interactions: interactionItems,
        meetingId,
        agendaItems,
        bmsUsers,
        currentUser,
        participants: allParticipants,
      }),
    [interactionItems, meetingId, agendaItems, bmsUsers, currentUser, allParticipants],
  );

  const unreadChatCount = useMemo(
    () => (panelOpen && panelTab === "chat" ? 0 : countUnreadChatMessages(projectedChatMessages, chatLastSeenAt, currentUser.id)),
    [panelOpen, panelTab, projectedChatMessages, chatLastSeenAt, currentUser.id],
  );

  useEffect(() => {
    if (!panelOpen || panelTab !== "chat") return;
    const latest = projectedChatMessages[projectedChatMessages.length - 1]?.createdAt ?? new Date().toISOString();
    setChatLastSeenAt(prev => (!prev || latest > prev ? latest : prev));
  }, [panelOpen, panelTab, projectedChatMessages]);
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
  useEffect(() => {
    setParticipants(prev => {
      const prevById = new Map(prev.map(p => [p.id, p]));
      return baseParticipants.map(bp => {
        const existing = prevById.get(bp.id);
        return existing
          ? { ...bp, handRaised: existing.handRaised, isMuted: existing.isMuted, isCameraOff: existing.isCameraOff, isSpeaking: existing.isSpeaking }
          : bp;
      });
    });
  }, [baseParticipants]);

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
  const presentIds  = Object.entries(attendanceMap).filter(([, s]) => ACTIVE_STATES.includes(s as AttendanceStatus)).map(([id]) => id);
  const recusedIds  = Object.entries(attendanceMap).filter(([, s]) => s === "Recused").map(([id]) => id);
  const presentCount = isOnlineMeeting ? (serverQuorum?.present ?? 0) : presentIds.length;

  // Filter canonical quorum links to those who are present and not recused
  const presentQuorumLinks = meetingLinks
    .filter(l => l.quorum_eligible && presentIds.includes(l.user_id) && !recusedIds.includes(l.user_id));
  const calculatedQuorum = calculateMeetingQuorum({
    meetingId: meetingId ?? undefined,
    boardCommitteeId: govBoardCommitteeId,
    boardCommitteeName: govBoardCommitteeName,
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
            const saved = await readLiveAttendance(meetingId, id, gate.sessionId);
            if (activeAttendanceGate.current !== gate) return;
            if (saved.attendanceRevision === 0) {
              applyVerifiedAttendance(saved, ticket);
              return;
            }
          }
          const saved = await commitLiveAttendance(meetingId, id, status, mode,
            () => activeAttendanceGate.current === gate, gate.sessionId);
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
            const saved = await readLiveAttendance(meetingId, id, gate.sessionId);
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
    const newPresentIds  = Object.entries(updatedMap).filter(([, s]) => ACTIVE_STATES.includes(s as AttendanceStatus)).map(([uid]) => uid);
    const newRecusedIds  = Object.entries(updatedMap).filter(([, s]) => s === "Recused").map(([uid]) => uid);
    const newPresentQuorum = meetingLinks.filter(l => l.quorum_eligible && newPresentIds.includes(l.user_id) && !newRecusedIds.includes(l.user_id));
    const newQuorumCalc = calculateMeetingQuorum({
      meetingId: meetingId ?? undefined,
      boardCommitteeId: govBoardCommitteeId,
      boardCommitteeName: govBoardCommitteeName,
      participantLinks: newPresentQuorum,
      governanceBodies: govBodies, quorumRules,
    });
    const wasQuorum  = quorumMet;
    const isNowQuorum = newQuorumCalc.status === "expected" || newQuorumCalc.status === "at_risk";
    if (wasQuorum !== isNowQuorum && meetingId) {
      const qId = mkId("QRM");
      addQuorumEvent({ id: qId, event_id: qId, meeting_id: meetingId, meeting_title: meeting?.meeting_title ?? "", event_type: isNowQuorum ? "Quorum Restored" : "Quorum Lost", quorum_required: String(newQuorumCalc.requiredCount), quorum_present: String(newPresentQuorum.length), quorum_met: isNowQuorum ? "Yes" : "No", recorded_at: nowISO(), recorded_by: "System", notes: quorumStatusLabel(newQuorumCalc), created_at: nowISO() } as never);
      if (!isNowQuorum) {
        toast.error("⚠ Quorum lost! Votes and restricted decisions are blocked.");
      } else {
        toast.success("✓ Quorum restored. Voting and decisions are unblocked.");
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [participants, meetingLinks, meetingId, attendanceMap, attendanceItems, meeting, quorumMet, govBodies, quorumRules, bmsUsers, isOnlineMeeting, updateAttendanceRec, addAttendanceRec, addQuorumEvent, currentUser.id, attendanceQueue, attendanceGate, applyVerifiedAttendance, invalidateVerifiedAttendance, refreshAttendanceRec, refreshQuorumEvents]);

  // ── Vote lifecycle ─────────────────────────────────────────────────────────

  const openVoteForMotion = (motion: LiveMotion, voteType: string, threshold: string) => {
    if (scopedVotingRequired) { redirectScopedVoting(); return; }
    if (hasUnavailableStudioSnapshots) {
      toast.error("Unavailable bound Studio agenda snapshot blocks opening a formal vote until verified.");
      return;
    }
    if (!canManageVotes) { toast.error("Voting management permission required."); return; }
    if (activeVote?.status === "Open") { toast.error("A vote is already open. Close it first."); return; }
    const thresholdPct = calcThresholdPct(threshold);
    const vId = mkId("VT");
    const vote: ActiveVote = {
      id: vId, motionId: motion.id, motionTitle: motion.title,
      agendaItem: agendaItems[activeIdx]?.title ?? "",
      voteType: voteType as ActiveVote["voteType"],
      threshold, thresholdPct,
      openedAt: nowISO(), openedBy: "Chairperson",
      castVotes: {}, status: "Open",
      votesFor: 0, votesAgainst: 0, abstentions: 0,
      reopenHistory: [],
    };
    setActiveVote(vote);
    setMotions(prev => prev.map(m => m.id === motion.id ? { ...m, status: "Seconded", linkedVoteId: vId } : m));
    setPanelTab("motions");
    toast.success(`Vote opened: "${motion.title}"`);
  };

  const castVote = useCallback((participantId: string, choice: "For" | "Against" | "Abstain") => {
    if (hasUnavailableStudioSnapshots) {
      toast.error("Unavailable bound Studio agenda snapshot blocks casting ballots until verified.");
      return;
    }
    if (!activeVote || activeVote.status !== "Open") return;
    // A ballot must identify a real eligible meeting participant and be
    // recorded only by that member or an authorized Chair/Secretary.
    if (!participantId || participantId === "self" || !isVotingEligible(participantId)) {
      toast.error("Only present, eligible, non-recused participants may vote.");
      return;
    }
    if (participantId === currentUser.id ? !canCastOwnBallot : !canManageVotes) {
      toast.error("You do not have permission to record this vote.");
      return;
    }
    setActiveVote(prev => {
      if (!prev || prev.status !== "Open") return prev;
      const updated = { ...prev, castVotes: { ...prev.castVotes, [participantId]: choice } };
      updated.votesFor      = Object.values(updated.castVotes).filter(v => v === "For").length;
      updated.votesAgainst  = Object.values(updated.castVotes).filter(v => v === "Against").length;
      updated.abstentions   = Object.values(updated.castVotes).filter(v => v === "Abstain").length;
      return updated;
    });
  }, [hasUnavailableStudioSnapshots, activeVote, isVotingEligible, currentUser.id, canCastOwnBallot, canManageVotes]);

  // A vote becomes official only when every ballot and summary record commit together.
  const closingVoteRequest = useRef(false);
  const [closingVoteBusy, setClosingVoteBusy] = useState(false);
  const closeVote = useCallback(async () => {
    if (hasUnavailableStudioSnapshots) {
      toast.error("Unavailable bound Studio agenda snapshot blocks finalizing votes until verified.");
      return;
    }
    if (!activeVote || activeVote.status !== "Open" || closingVoteRequest.current) return;
    if (!meetingId) { toast.error("Meeting unavailable. Refresh before closing this vote."); return; }
    if (!quorumMet) { toast.error("Quorum is not met. Voting cannot be finalized."); return; }
    if (!canManageVotes) { toast.error("Voting management permission required to close a vote."); return; }

    // A motion result must never diverge from the official SQL motions register.
    const storedMotion = activeVote.motionId
      ? motionItems.find(item => item.id === activeVote.motionId && item.meeting_id === meetingId)
      : undefined;
    if (activeVote.motionId && !storedMotion) {
      toast.error("The linked motion is not available in SQL. Refresh before closing the vote.");
      return;
    }
    // Re-check attendance and recusal immediately before the atomic SQL batch.
    const recusedVoters = agendaRecusals[agendaItems[activeIdx]?.key ?? ""] ?? [];
    const allBallotsEligible = Object.keys(activeVote.castVotes).every(participantId => {
      const link = meetingLinks.find(l => l.user_id === participantId);
      const status = attendanceMap[participantId] ?? "Not Joined";
      return Boolean(link?.voting_eligible) && participantId !== "self" &&
        ACTIVE_STATES.includes(status) && status !== "Recused" &&
        !recusedVoters.includes(participantId);
    });
    if (!allBallotsEligible) {
      toast.error("A ballot has no eligible participant. Correct attendance or recusal before closing.");
      return;
    }
    const count = activeVote.votesFor + activeVote.votesAgainst + activeVote.abstentions;
    if (count === 0) { toast.error("No votes have been cast. Record ballots before closing."); return; }
    const aggregateName = activeVote.voteType === "Secret Ballot" ? "Secret Ballot (anonymised)" : "Summary";
    if (voteItems.some(v => v.meeting_id === meetingId && v.vote_id === activeVote.id && v.voter_name === aggregateName)) {
      toast.error("This vote is already recorded in SQL. Refresh the meeting before continuing.");
      return;
    }

    const votesCast = activeVote.votesFor + activeVote.votesAgainst;
    const passed = activeVote.votesFor > votesCast * activeVote.thresholdPct;
    const result: "Passed" | "Failed" = passed ? "Passed" : "Failed";
    const now = nowISO();
    const auditNote = [
      activeVote.voteType,
      activeVote.threshold,
      "For: " + activeVote.votesFor,
      "Against: " + activeVote.votesAgainst,
      "Abstain: " + activeVote.abstentions,
      ...(activeVote.reopenHistory.length ? ["Reopened " + activeVote.reopenHistory.length + "×"] : []),
    ].join(" · ");
    type VoteBatchOperation = {
      entity_key: string;
      action: "create" | "update";
      record_id: string;
      payload: { id: string; [key: string]: unknown };
    };
    const operations: VoteBatchOperation[] = [];
    // Secret ballots never save named individual choices in the records registry.
    if (activeVote.voteType !== "Secret Ballot") {
      for (const [participantId, choice] of Object.entries(activeVote.castVotes)) {
        const voter = participants.find(p => p.id === participantId);
        const recordId = "VRC-" + activeVote.id + "-" + participantId;
        operations.push({
          entity_key: "bms.votes", action: "create", record_id: recordId,
          payload: {
            id: recordId, vote_id: activeVote.id + "-" + participantId, meeting_id: meetingId,
            voter_id: participantId, ballot_session_id: activeVote.id,
            motion_id: activeVote.motionId ?? "", motion_title: activeVote.motionTitle,
            voter_name: participantId === currentUser.id ? currentUser.name : voter?.name ?? participantId,
            vote: choice, vote_weight: "1", timestamp: now,
            notes: auditNote, created_at: now,
          },
        });
      }
    }
    const summaryId = "VRC-" + activeVote.id + "-summary";
    operations.push({
      entity_key: "bms.votes", action: "create", record_id: summaryId,
      payload: {
        id: summaryId, vote_id: activeVote.id, meeting_id: meetingId,
        motion_id: activeVote.motionId ?? "", motion_title: activeVote.motionTitle,
        voter_name: aggregateName, vote: result, vote_weight: String(count),
        timestamp: now, notes: auditNote, created_at: now,
      },
    });

    // Record the motion's outcome and count in the exact same SQL transaction
    // as its official vote records, so a failed ballot cannot mark it Passed.
    if (storedMotion) {
      operations.push({
        entity_key: "bms.motions", action: "update", record_id: storedMotion.id,
        payload: {
          id: storedMotion.id,
          status: result === "Passed" ? "Passed" : "Rejected",
          votes_for: String(activeVote.votesFor),
          votes_against: String(activeVote.votesAgainst),
          abstentions: String(activeVote.abstentions),
        },
      });
    }

    closingVoteRequest.current = true;
    setClosingVoteBusy(true);
    try {
      await convayAuth.applyBatch(operations);
      setActiveVote(previous => previous?.id === activeVote.id
        ? { ...previous, status: "Closed", result } : previous);
      setMotions(previous => previous.map(m => m.id === activeVote.motionId
        ? { ...m, status: result === "Passed" ? "Passed" : "Rejected" } : m));
      toast[result === "Passed" ? "success" : "info"](
        "Vote " + result + ": " + activeVote.votesFor + "–" + activeVote.votesAgainst +
        " (" + activeVote.abstentions + " abstain)"
      );
      try { await Promise.all([refreshVoteRecords?.(), refreshMotionRecords?.()]); }
      catch { toast.info("Vote and motion saved to SQL. Refresh to load the latest records."); }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Vote could not be saved. It remains open.");
    } finally {
      closingVoteRequest.current = false;
      setClosingVoteBusy(false);
    }
  }, [activeVote, meetingId, quorumMet, canManageVotes, voteItems, motionItems, participants, currentUser.id, currentUser.name, meetingLinks, attendanceMap, agendaRecusals, agendaItems, activeIdx, refreshVoteRecords, refreshMotionRecords]);

  const cancelVote = useCallback(() => {
    if (!activeVote) return;
    setActiveVote(prev => prev ? { ...prev, status: "Cancelled" } : prev);
    toast("Vote cancelled");
  }, [activeVote]);

  const reopenVote = useCallback((reason: string) => {
    if (!activeVote || !canManageVotes) { toast.error("Voting management permission required to reopen a vote."); return; }
    setActiveVote(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        status: "Open",
        result: undefined,
        reopenHistory: [...prev.reopenHistory, { at: nowISO(), by: myRole, reason }],
      };
    });
    toast.success("Vote reopened with reason recorded.");
  }, [activeVote, canManageVotes]);

  // ── Record creators ────────────────────────────────────────────────────────
  const handleMotionSubmit = async (values: Record<string, EntryFormValue>) => {
    if (scopedVotingRequired) { redirectScopedVoting(); return; }
    const motion: LiveMotion = {
      id: `MOT-${crypto.randomUUID()}`, title: String(values.motion_title ?? "Motion"),
      proposedBy: String(values.proposed_by ?? ""), secondedBy: String(values.seconded_by ?? ""),
      status: "Proposed",
    };
    if (!meetingId) { toast.error("Meeting unavailable. Refresh before recording the motion."); return; }
    const mId = motion.id;
    const saved = await addMotionRec({ id: mId, motion_id: mId, meeting_id: meetingId ?? "", agenda_item: agendaItems[activeIdx]?.title ?? "", motion_title: motion.title, motion_text: String(values.motion_text ?? ""), proposed_by: motion.proposedBy, seconded_by: motion.secondedBy, status: "Proposed", votes_for: "0", votes_against: "0", abstentions: "0", notes: "", created_at: nowISO() } as never);
    if (saved !== true) return;
    setMotions(prev => [...prev, motion]);
    setMotionOpen(false);
    toast.success("Motion recorded");
  };

  const handleVoteSubmit = (values: Record<string, EntryFormValue>) => {
    if (scopedVotingRequired) { redirectScopedVoting(); return; }
    if (!canManageVotes) { toast.error("Voting management permission required."); return; }
    const motionId = String(values.related_motion ?? "");
    const motion   = motions.find(m => m.id === motionId) ?? { id: "", title: String(values.vote_title ?? "Vote"), proposedBy: "", secondedBy: "", status: "Proposed" as const };
    const voteType = String(values.vote_type ?? "Open");
    const threshold = String(values.threshold ?? "Simple Majority");
    openVoteForMotion(motion, voteType, threshold);
    setVoteOpen(false);
  };

  const handleDecisionSubmit = async (values: Record<string, EntryFormValue>) => {
    if (!meetingId) { toast.error("Meeting unavailable. Refresh before recording the decision."); return; }
    const dId = `DEC-${crypto.randomUUID()}`;
    const saved = await addDecision({ id: dId, decision_id: dId, decision_title: String(values.decision_title ?? "Decision"), source_meeting: meetingId ?? "", agenda_item: agendaItems[activeIdx]?.title ?? "", decision_type: String(values.decision_type ?? "Resolution"), decision_owner: String(values.decision_owner ?? "Board"), effective_date: String(values.effective_date ?? ""), implementation_deadline: "", financial_impact: "", implementation_status: "Not Started", approval_status: "Approved", created_at: nowISO(), activity_history: [{ action: "Decision recorded during live meeting", by: myRole, at: nowISO() }] } as never);
    if (saved !== true) return;
    setDecisionOpen(false);
    toast.success("Decision saved to Decision Register");
  };

  const handleResolutionSubmit = async (values: Record<string, EntryFormValue>) => {
    if (!meetingId) { toast.error("Meeting unavailable. Refresh before recording the resolution."); return; }
    const rId = `RES-${crypto.randomUUID()}`;
    // Link to active vote's motion if available
    const linkedMotion  = activeVote ? motions.find(m => m.id === activeVote.motionId) : undefined;
    const linkedVoteId  = activeVote?.id ?? "";
    const saved = await addResolution({
      id: rId, resolution_id: rId, resolution_no: rId,
      meeting_id: meetingId ?? "", meeting_title: meeting?.meeting_title ?? "",
      resolution_title: String(values.resolution_title ?? "Resolution"),
      resolution_text:  String(values.resolution_text ?? ""),
      resolution_type:  String(values.resolution_type ?? "Ordinary"),
      passed_by: String(values.passed_by ?? (linkedMotion ? "Majority Vote" : "Unanimous Vote")),
      votes_for:     String(values.votes_for     ?? (activeVote?.votesFor ?? "")),
      votes_against: String(values.votes_against ?? (activeVote?.votesAgainst ?? "")),
      abstentions:   String(values.abstentions   ?? (activeVote?.abstentions ?? "")),
      effective_date: String(values.effective_date ?? ""),
      implementation_status: "Not Started",
      approval_status: "Passed",
      source_motion: linkedMotion?.title ?? "",
      source_vote:   linkedVoteId,
      agenda_item:   agendaItems[activeIdx]?.title ?? "",
      decision_owner: String(values.decision_owner ?? "Board"),
      created_at: nowISO(),
    } as never);
    if (saved !== true) return;
    setResolutionOpen(false);
    toast.success("Resolution recorded in Resolution Register");
  };

  const handleActionSubmit = async (values: Record<string, EntryFormValue>) => {
    if (!meetingId) { toast.error("Meeting unavailable. Refresh before recording the action."); return; }
    const aId = `ACT-${crypto.randomUUID()}`;
    const saved = await addAction({ id: aId, action_id: aId, action_title: String(values.action_title ?? "Action Item"), source_meeting: meetingId ?? "", source_decision: "", assigned_to: String(values.assigned_to ?? ""), priority: String(values.priority ?? "Normal"), due_date: String(values.due_date ?? ""), completion_date: "", progress: "0", implementation_status: "Not Started", approval_status: "Open", created_at: nowISO(), activity_history: [{ action: "Action item created during live meeting", by: myRole, at: nowISO() }] } as never);
    if (saved !== true) return;
    setActionOpen(false);
    toast.success("Action item saved to Action Register");
  };

  const handleMinutesSubmit = async (values: Record<string, EntryFormValue>) => {
    const minuteTaker = String(values.minute_taker ?? "").trim();
    if (!minuteTaker) {
      toast.error("A minute taker is required to save draft minutes.");
      return;
    }
    if (!meetingId) {
      toast.error("Meeting unavailable. Refresh before saving draft minutes.");
      return;
    }
    const createdAt = nowISO();
    const mId = `MIN-${crypto.randomUUID()}`;
    const saved = await addMinutes({
      id: mId, minutes_id: mId,
      meeting_id: meetingId,
      meeting_title: meeting?.meeting_title ?? "",
      minutes_template: String(values.minutes_template ?? "Standard"),
      minute_taker: minuteTaker,
      co_authors: String(values.co_authors ?? ""),
      quorum_statement: String(values.quorum_statement ?? ""),
      discussion_summary: String(values.discussion_summary ?? ""),
      next_meeting_date: String(values.next_meeting_date ?? ""),
      closing_time: String(values.closing_time ?? createdAt),
      version: "1.0",
      approval_status: "Draft",
      source_verification: "review_required",
      created_at: createdAt,
    } as never);
    if (saved !== true) return;
    setMinutesOpen(false);
    onClose();
    toast.success("Draft minutes saved. Review in Minutes Management.");
  };

  // ── Agenda helpers ─────────────────────────────────────────────────────────
  const completeItem = (idx: number) => {
    setAgendaStatuses(p => ({ ...p, [idx]: "Completed" }));
    const next = idx + 1;
    if (next < agendaItems.length) { setAgendaStatuses(p => ({ ...p, [next]: "In Discussion" })); setActiveIdx(next); }
  };

  const agendaColor = (s?: AgendaStatus) => {
    if (s === "In Discussion") return "var(--color-primary)";
    if (s === "Completed")     return "#22c55e";
    if (s === "Deferred")      return "#f59e0b";
    if (s === "Skipped")       return "#94a3b8";
    return "transparent";
  };

  // Commit to SQL before clearing the text or displaying the chat entry.
  const sendChat = async () => {
    const body = chatInput.trim();
    if (!body || !meetingId || sendingChat.current) return;
    sendingChat.current = true;
    setChatBusy(true);
    try {
      const createdAt = nowISO();
      const saved = await addInteraction({
        id: `MSG-${crypto.randomUUID()}`,
        meeting_id: meetingId,
        agenda_id: agendaItems[activeIdx]?.key,
        user_id: currentUser.id,
        interaction_type: "chat",
        content: body,
        metadata: { sender: currentUser.name, time: createdAt },
        created_at: createdAt,
      } as never);
      if (saved === true) setChatInput(previous => previous.trim() === body ? "" : previous);
    } finally {
      sendingChat.current = false;
      setChatBusy(false);
    }
  };

  const postAgendaComment = async (agendaKey: string, body: string): Promise<boolean> => {
    const content = body.trim();
    if (!content || !meetingId || !agendaKey || postingComment.current) return false;
    postingComment.current = true;
    try {
      const createdAt = nowISO();
      const saved = await addInteraction({
        id: `ACM-${crypto.randomUUID()}`,
        meeting_id: meetingId,
        agenda_id: agendaKey,
        user_id: currentUser.id,
        interaction_type: "comment",
        content,
        metadata: { source: "agenda_comment", author: currentUser.name },
        created_at: createdAt,
      } as never);
      return saved === true;
    } finally {
      postingComment.current = false;
    }
  };

  // LM-04/05: no recording or transcription provider has been activated.
  // A client-only toggle cannot create a media recording, transcript or audit proof.
  // Record/Captions controls below report the integration as unavailable instead.
  // Do not add session writes here without an authenticated provider operation,
  // durable server ACK and exact meeting/actor/tenant authorization.

  const toggleMinutesCapture = async () => {
    if (!meetingId || minutesRequestPending.current) return;
    if (hasUnavailableStudioSnapshots) {
      toast.error("Unavailable bound Studio agenda snapshot blocks formal minutes capture until verified.");
      return;
    }
    if (!canRecordMeeting || !canDraftMinutes || !hasGrant("mtg_join")) {
      toast.error("You do not have permission to change minutes capture.");
      return;
    }
    const session = liveSessions.find(item => item.meeting_id === meetingId);
    if (!session) {
      toast.error("Start the meeting and reload its live session before capturing minutes.");
      return;
    }
    if (session.minutes_capture_status === "completed") {
      toast.info("Minutes capture was already completed.");
      return;
    }
    const action = session.minutes_capture_status === "active" ? "complete" : "start";
    minutesRequestPending.current = true;
    setMinutesCaptureBusy(true);
    try {
      let confirmedSavedMinutes = false;
      if (action === "complete") {
        // A client-side note or unanswered save is not evidence of persisted minutes.
        const persisted = await convayAuth.registry<Minutes>("bms.minutes", "list");
        confirmedSavedMinutes = persisted.records.some(item =>
          item.payload.meeting_id === meetingId && !!item.payload.discussion_summary?.trim()
        );
      }
      await commitVerifiedMinutesCapture({
        meetingId,
        actorId: currentUser.id,
        session: {
          id: session.id,
          meeting_id: session.meeting_id,
          session_status: session.session_status,
          minutes_capture_status: session.minutes_capture_status,
        },
        action,
        confirmedSavedMinutes,
        at: nowISO(),
        applyBatch: operations => convayAuth.applyBatch(operations),
        readSessions: async () => (await convayAuth.registry<LiveMeetingSession>(
          "bms.liveSessions", "list"
        )).records.map(item => item.payload),
      });
      try { await refreshLiveSessions?.(); }
      catch { toast.info("Minutes state saved; refresh to display the latest status."); }
      setIsMinutesPaused(false);
      toast.success(action === "start" ? "Minutes capture started" : "Minutes capture completed");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Minutes capture was not saved.");
      void refreshLiveSessions?.()?.catch(() => undefined);
    } finally {
      minutesRequestPending.current = false;
      setMinutesCaptureBusy(false);
    }
  };

  // Pausing the note-taking interface is local only. The canonical LM-06
  // states are not_started / active / completed; do not write fake "paused".
  const pauseResumeMinutes = () => {
    if (!isMinutesCapture || minutesRequestPending.current) return;
    setIsMinutesPaused(previous => {
      const paused = !previous;
      toast.info(paused
        ? "Local note-taking paused. Server minutes capture remains active."
        : "Local note-taking resumed.");
      return paused;
    });
  };

  // ── Temporary agenda creation ─────────────────────────────────────────────
  const handleCreateTempAgenda = async () => {
    if (tempAgendaInFlight.current || !tempAgendaTitle.trim() || !meeting || !meetingId) return;
    if (!canCreateTemporaryAgenda || ctrlStatus !== "in-progress") {
      toast.error("An authorized meeting manager must be in an active meeting."); return;
    }
    tempAgendaInFlight.current = true;
    setTempAgendaBusy(true);
    try {
      await createTemporaryAgendaAtomic({
        meeting, meetingId, actor: currentUser, title: tempAgendaTitle,
        description: tempAgendaDesc, authorized: canCreateTemporaryAgenda,
      });
      toast.success("Temporary agenda created and pending post-meeting approval.");
      setTempAgendaTitle(""); setTempAgendaDesc(""); setTempAgendaOpen(false);
      try { await Promise.all([refreshAgendaItems?.(), refreshInteractions?.()]); }
      catch { toast.info("Agenda was saved. Refresh to load the confirmed item."); }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Temporary agenda was not confirmed. Retry the same details.");
    } finally { tempAgendaInFlight.current = false; setTempAgendaBusy(false); }
  };

  const scopedOutcomeRounds = useMemo(() => {
    const ws = scopedVoting.workspace;
    if (!ws) return [];
    const motionById = new Map(ws.motions.map(m => [m.motionId, m]));
    return ws.rounds.map(r => {
      const m = motionById.get(r.motionId);
      const forCount = r.for ?? 0;
      const againstCount = r.against ?? 0;
      const abstainCount = r.abstain ?? 0;
      const ballotCount = r.ballots ? r.ballots.length : (forCount + againstCount + abstainCount);
      return {
        id: r.roundId,
        motionTitle: m?.title ?? r.motionId,
        state: r.state,
        outcome: r.outcome ?? null,
        forCount,
        againstCount,
        abstainCount,
        ballotCount,
        agendaItemId: m?.agendaId ?? null,
      };
    });
  }, [scopedVoting.workspace]);

  // ── Not found ──────────────────────────────────────────────────────────────
  if (!meeting && meetings.length > 0) {
    return (
      <div style={{ minHeight: "100vh", background: "#0f172a", display: "flex", alignItems: "center", justifyContent: "center", flexDirection: "column", gap: "1rem", color: "#f1f5f9" }}>
        <AlertCircle size={40} style={{ color: "#f59e0b" }} />
        <p>Meeting <strong>{meetingId}</strong> not found.</p>
        <button type="button" onClick={() => onClose()} style={{ padding: "0.6rem 1.2rem", borderRadius: "8px", background: "#1e293b", color: "#94a3b8", border: "1px solid #334155", cursor: "pointer", display: "flex", alignItems: "center", gap: "0.4rem" }}>
          <ArrowLeft size={14} /> Back
        </button>
      </div>
    );
  }

  // ── Pre-Meeting Readiness (Section 5) ─────────────────────────────────────
  if (phase === "readiness") {
    return (
      <PreMeetingReadinessPanel
        meetingId={meetingId}
        onClose={() => onClose()}
        onStartMeeting={async (readinessAttendance) => {
          const started = await handleStart();
          if (!started) return false;
          // This form only governs physical attendance. Virtual presence is
          // confirmed by LiveKit and the SQL attendance gateway after joining.
          if (!isOnlineMeeting) setAttendanceMap(prev => {
            const merged = { ...prev };
            for (const [uid, st] of Object.entries(readinessAttendance)) {
              merged[uid] = st as AttendanceStatus;
            }
            return merged;
          });
          setPhase(isOnlineMeeting ? "prejoin" : "meeting");
          return true;
        }}
      />
    );
  }

  // ── Pre-join screen ────────────────────────────────────────────────────────
  if (phase === "prejoin") {
    // Block uninvited users only when canonical participant links exist for this meeting
    if (meetingLinks.length > 0 && !myLink && (!LIVE_MEETINGS_RELEASED || !access.is_super_admin)) {
      return (
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", height: "100%", gap: "1rem", padding: "2rem", textAlign: "center", background: "#0f172a", color: "#f1f5f9" }}>
          <AlertCircle size={48} style={{ color: "#ef4444" }} />
          <h2 style={{ margin: 0, fontSize: "1.2rem", fontWeight: 700 }}>Access Denied</h2>
          <p style={{ margin: 0, color: "#94a3b8", maxWidth: 400 }}>
            You are not listed as a participant in this meeting. Contact the meeting organizer to be added.
          </p>
          <button type="button" onClick={() => onClose()} style={{ marginTop: "0.5rem", padding: "0.5rem 1.25rem", borderRadius: "8px", background: "#1e293b", color: "#94a3b8", border: "1px solid #334155", cursor: "pointer", fontSize: "0.85rem" }}>
            Go Back
          </button>
        </div>
      );
    }
    return (
      <>
      <MeetingPreJoinPanel
        meeting={meeting}
        initialRole={myRole as PreJoinRole}
        publisherAllowed={canPublishMedia}
        joinBlockedReason={joinBlockedReason}
        forceStartBusy={startBusy || reopenBusy}
        onReopen={access.loaded && access.is_super_admin && hasGrant("mtg_start") &&
          String(meeting?.approval_status ?? "").trim().toLowerCase() === "awaiting minutes" &&
          activeJoinSessions.length === 0 &&
          liveSessions.some(item => item.meeting_id === meetingId && item.session_status === "ended")
          ? () => setReopenMeetingOpen(true) : undefined}
        onForceStart={access.loaded && canControlMeeting && canonicalRoomEntry.mayAttemptStart &&
          (access.is_super_admin || (
            ["published", "ready to start"].includes(String(meeting?.approval_status ?? "").trim().toLowerCase())
            && meetingStartWindowState(meeting as unknown as Record<string, unknown>, new Date()) === "available"
          ))
          ? () => { void handleStart(); } : undefined}
        startLabel={access.is_super_admin ? "Force Start Now" : "Start Meeting Now"}
        onJoin={opts => {
          if (joinBlockedReason) { toast.info(joinBlockedReason); return; }
          setMyMicOn(canPublishMedia && opts.micOn);
          setMyCamOn(canPublishMedia && opts.camOn);
          setPhase("meeting");
          // Online attendance only begins after a confirmed media connection.
          if (!isOnlineMeeting && myLink) setAttendance(currentUser.id, "Present");
        }}
        onBack={() => onClose()}
      />
      <AppModal open={reopenMeetingOpen} title="Reopen ended meeting" size="sm"
        onClose={() => { if (!reopenBusy) setReopenMeetingOpen(false); }}
        footer={<>
          <SecondaryButton disabled={reopenBusy} onClick={() => setReopenMeetingOpen(false)}>Cancel</SecondaryButton>
          <PrimaryButton disabled={reopenBusy || reopenMeetingReason.trim().length < 10 || reopenMeetingReason.trim().length > 500}
            onClick={() => { void handleReopen(reopenMeetingReason); }}>
            {reopenBusy ? "Reopening…" : "Reopen Meeting"}
          </PrimaryButton>
        </>}
      >
        <p style={{ marginBottom: 12 }}>Only Super Admin may reopen an ended online meeting before minutes are recorded. The previous session will remain in the audit history; a new session will be started.</p>
        <label htmlFor="meeting-reopen-reason" style={{ display: "block", marginBottom: 6, fontWeight: 600 }}>Reason for reopening (required)</label>
        <textarea id="meeting-reopen-reason" value={reopenMeetingReason} maxLength={500} rows={4}
          onChange={event => setReopenMeetingReason(event.target.value)}
          placeholder="Explain why this ended meeting needs to be reopened…"
          style={{ width: "100%", resize: "vertical", padding: 12, border: "1px solid var(--border, #64748b)", borderRadius: 8, background: "var(--background, #fff)", color: "var(--foreground, #111827)" }} />
        <p style={{ marginTop: 8, fontSize: 12 }}>{reopenMeetingReason.trim().length}/500 · Minimum 10 characters</p>
      </AppModal>
      </>
    );
  }

  // ── Meeting workspace ──────────────────────────────────────────────────────
  const { activeSpeaker, otherParticipants } = resolveEffectiveActiveSpeaker(participants, activeSpeakerId);
  const statusColor    = { "not-started": "#64748b", "in-progress": "#22c55e", "paused": "#f59e0b", "on-break": "#f59e0b", "adjourned": "#a78bfa", "ended": "#94a3b8" }[ctrlStatus];
  const statusLabel    = { "not-started": "Not Started", "in-progress": "In Progress", "paused": "Paused", "on-break": "On Break", "adjourned": "Adjourned", "ended": "Ended" }[ctrlStatus];

  const resolvePersonName = (raw: string) =>
    resolveUserDisplayName({
      userId: raw,
      bmsUsers,
      currentUser,
      participants: allParticipants,
    });

  const scopedOpenRound = scopedVotingRequired
    ? scopedVoting.workspace?.rounds.find(r => r.state === "Open")
    : undefined;
  const isAnyVoteOpen = activeVote?.status === "Open" || Boolean(scopedOpenRound);

  const activeAgendaItem = agendaItems[activeIdx];
  const activeAgendaKey = activeAgendaItem?.key ?? "";
  const activeAgendaTitle = activeAgendaItem?.title ?? "";

  const PANEL_TABS: UniversalLiveTab[] = [
    { id: "agenda",       label: "Agenda",    icon: <Layers        size={14} />, badge: agendaItems.length > 0 ? agendaItems.length : undefined },
    { id: "documents",    label: "Docs",      icon: <BookOpen      size={14} />, badge: meetingResolvedDocs.length > 0 ? meetingResolvedDocs.length : undefined },
    { id: "participants", label: "Members",   icon: <Users         size={14} />, badge: presentCount > 0 ? presentCount : undefined },
    { id: "chat",         label: "Chat",      icon: <MessageSquare size={14} />, badge: unreadChatCount > 0 ? unreadChatCount : undefined, highlight: unreadChatCount > 0 },
    { id: "motions",      label: "Motions",   icon: <Gavel         size={14} />, badge: isAnyVoteOpen ? 1 : (motions.length > 0 ? motions.length : undefined), highlight: isAnyVoteOpen },
    { id: "decisions",    label: "Decisions", icon: <CheckCircle   size={14} /> },
    { id: "minutes",      label: "Minutes",   icon: <FileText      size={14} /> },
    ...(canViewTemplate ? [{ id: "template", label: "Template", icon: <Layers size={14} /> }] : []),
  ];

  const agendaRecusedIds = new Set(scopedVotingRequired
    ? (scopedVoting.workspace?.recusals ?? []).filter(r => r.agendaId === activeAgendaKey).map(r => r.voterId)
    : agendaRecusals[activeAgendaKey] ?? []);
  const unverifiedAgendaRecusedIds = new Set(unverifiedRecusals[activeAgendaKey] ?? []);
  const confirmRecusal = async (command: {action:"recuse"; agendaId:string; voterId:string; requestId:string}) => {
    if (await scopedVoting.execute(command)) {
      setAgendaRecusals(previous => {
        if (!previous || typeof previous !== "object" || !Array.isArray(previous[command.agendaId])) return previous;
        return { ...previous, [command.agendaId]: previous[command.agendaId].filter(id => id !== command.voterId) };
      });
    }
  };

  // ── Canonical live-form option lists (fix-dropdowns spec §12) ────────────────
  // Present participants eligible to propose/second a motion
  const presentParticipantOptions = (() => {
    if (meetingLinks.length > 0) {
      return dedupeParticipantLinks(meetingLinks)
        .filter(l => ACTIVE_STATES.includes(attendanceMap[l.user_id] ?? "Not Joined" as AttendanceStatus))
        .map(l => {
          const user = bmsUsers.find(u => u.id === l.user_id);
          const name = resolveUserDisplayName({
            userId: l.user_id,
            bmsUsers,
            currentUser,
            participants: allParticipants,
            fallbackRole: l.participant_type,
          });
          const desig = user?.designation ?? l.participant_type;
          return { value: l.user_id, label: desig ? `${name} — ${desig}` : name };
        });
    }
    return participants
      .filter(p => ACTIVE_STATES.includes(attendanceMap[p.id] ?? "Not Joined" as AttendanceStatus))
      .map(p => ({ value: p.id, label: `${p.name} — ${p.role}` }));
  })();

  // All active users for Assigned To / Responsible Owner selectors
  const activeUserOptions = bmsUsers
    .filter(u => {
      const st = (u.account_status ?? u.status ?? "active").toLowerCase();
      return st === "active" || st === "activated";
    })
    .map(u => ({
      value: u.id,
      label: [u.name, u.designation].filter(Boolean).join(" — "),
    }));

  // Motion options for Related Motion dropdown (show readable title, store ID)
  const motionOptions = [
    { value: "", label: "(none)" },
    ...motions.map(m => ({ value: m.id, label: m.title.length > 60 ? `${m.title.slice(0, 60)}…` : m.title })),
  ];

  // Only canonical SQL-linked meeting participants count toward voting.
  const votingEligibleIds = new Set(
    meetingLinks.filter(link => isVotingEligible(link.user_id)).map(link => link.user_id)
  );

  // Never fall back to display-only participant roles: SQL links are authoritative.
  const pendingVotes = activeVote
    ? [...votingEligibleIds].filter(id => !activeVote.castVotes[id]).length
    : 0;

  const toggleFullscreen = () => {
    const next = !isFullscreen;
    setIsFullscreen(next);
    if (typeof document === "undefined") return;
    if (next) {
      void workspaceRootRef.current?.requestFullscreen?.().catch(() => undefined);
    } else if (document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => undefined);
    }
  };

  const quorumChipLabel =
    isOnlineMeeting && !serverQuorum ? "Quorum Pending"
    : quorumRequired === 0 ? "Quorum Not Configured"
    : quorumMet
      ? `Quorum (${quorumCalcResult.eligibleCount}/${quorumRequired})`
      : `No Quorum (${quorumCalcResult.eligibleCount}/${quorumRequired})`;

  const headerSubtitle = [
    meeting?.meeting_id ?? meeting?.id ?? "",
    govDisplayName || "",
    clockStr,
    myRole,
  ].filter(Boolean).join(" · ");

  const openVoteAlertLabel = scopedOpenRound
    ? (() => {
        const castCount = scopedOpenRound.ballots
          ? scopedOpenRound.ballots.length
          : ((scopedOpenRound.for ?? 0) + (scopedOpenRound.against ?? 0) + (scopedOpenRound.abstain ?? 0));
        return scopedOpenRound.method === "Secret Ballot"
          ? `Secret Vote Open · Round ${scopedOpenRound.round}`
          : `Vote Open · ${castCount} cast`;
      })()
    : `Vote Open · ${pendingVotes} pending`;

  const myHandRaised = isOnlineMeeting
    ? confirmedHandStates[currentUser.id] === true
    : (participants.find(p => p.id === currentUser.id)?.handRaised ?? false);

  const toggleHandRaise = () => {
    if (isOnlineMeeting) {
      void writeLiveSignal("hand_raise", !(confirmedHandStates[currentUser.id] ?? false));
    } else {
      setParticipants(prev => prev.map(p => p.id === currentUser.id ? { ...p, handRaised: !p.handRaised } : p));
    }
  };

  const toggleChatPanel = () => {
    if (panelOpen && panelTab === "chat") {
      setPanelOpen(false);
    } else {
      setPanelTab("chat");
      setPanelOpen(true);
    }
  };

  return (
    <UniversalLiveMeetingShell
      mode="regular"
      rootRef={workspaceRootRef}
      title={meeting?.meeting_title ?? "Board Meeting"}
      subtitle={headerSubtitle}
      statusLabel={statusLabel}
      statusColor={statusColor}
      timerText={fmtTime(elapsed)}
      quorumChip={{
        label: quorumChipLabel,
        met: quorumMet,
        configured: quorumRequired > 0,
        onClick: () => { setPanelTab("participants"); setPanelOpen(true); },
      }}
      activeVoteAlert={isAnyVoteOpen ? {
        label: openVoteAlertLabel,
        onClick: () => { setPanelTab("motions"); setPanelOpen(true); },
      } : undefined}
      onBack={() => onClose()}
      backAriaLabel="Back to meetings"
      topBarActions={
        <>
          <button type="button" aria-label={isLocked ? "Unlock meeting" : "Lock meeting"} onClick={() => setIsLocked(v => !v)} style={{ background: "none", border: "none", cursor: "pointer", color: isLocked ? "#f59e0b" : "#94a3b8", padding: "0.3rem", borderRadius: "6px" }}>
            {isLocked ? <Lock size={14} /> : <Unlock size={14} />}
          </button>
          <button type="button" aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"} onClick={toggleFullscreen} style={{ background: "none", border: "none", cursor: "pointer", color: "#94a3b8", padding: "0.3rem", borderRadius: "6px" }}>
            {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>

          {/* Meeting controls — gated by role */}
          <div style={{ display: "flex", gap: "0.4rem" }}>
            {ctrlStatus === "not-started" && canControlMeeting && (
              <button type="button" onClick={() => { void handleStart(); }} disabled={startBusy} style={{ padding: "0.35rem 0.75rem", borderRadius: "6px", background: "#22c55e", color: "#fff", border: "none", cursor: "pointer", fontSize: "0.75rem", fontWeight: 600, display: "flex", alignItems: "center", gap: "0.3rem" }}>
                <Play size={12} /> {startBusy ? "Starting…" : access.is_super_admin ? "Force Start Now" : "Start"}
              </button>
            )}
            {ctrlStatus === "in-progress" && canControlMeeting && (
              <>
                <button type="button" aria-label="Pause meeting" onClick={() => { void setCtrlStatus("paused"); }} disabled={statusBusy} style={{ padding: "0.35rem 0.6rem", borderRadius: "6px", background: "#162236", color: "#cbd5e1", border: "1px solid #334155", cursor: "pointer", fontSize: "0.72rem" }} title="Pause">
                  <Pause size={12} />
                </button>
                <button type="button" aria-label="Start break" onClick={() => { void setCtrlStatus("on-break"); }} disabled={statusBusy} style={{ padding: "0.35rem 0.6rem", borderRadius: "6px", background: "#162236", color: "#f59e0b", border: "1px solid #334155", cursor: "pointer", fontSize: "0.72rem" }} title="Break">
                  <Coffee size={12} />
                </button>
                <button type="button" onClick={() => { if (!quorumMet) void setCtrlStatus("adjourned"); }} disabled={quorumMet || statusBusy} title={quorumMet ? "Meeting is in quorum — use End to close" : "Adjourn (quorum lost)"} style={{ padding: "0.35rem 0.6rem", borderRadius: "6px", background: quorumMet ? "#162236" : "#7c3aed44", color: quorumMet ? "#64748b" : "#c4b5fd", border: "1px solid #334155", cursor: quorumMet ? "not-allowed" : "pointer", fontSize: "0.68rem", fontWeight: 600 }}>
                  Adjourn
                </button>
                <button type="button" onClick={() => setClosureOpen(true)} style={{ padding: "0.35rem 0.75rem", borderRadius: "6px", background: "#ef4444", color: "#fff", border: "none", cursor: "pointer", fontSize: "0.72rem", fontWeight: 600, display: "flex", alignItems: "center", gap: "0.3rem" }}>
                  <PhoneOff size={12} /> End
                </button>
              </>
            )}
            {(ctrlStatus === "paused" || ctrlStatus === "on-break" || ctrlStatus === "adjourned") && canControlMeeting && (
              <button type="button" onClick={() => { void setCtrlStatus("in-progress"); }} disabled={statusBusy} style={{ padding: "0.35rem 0.75rem", borderRadius: "6px", background: "#22c55e", color: "#fff", border: "none", cursor: "pointer", fontSize: "0.72rem", fontWeight: 600, display: "flex", alignItems: "center", gap: "0.3rem" }}>
                <Play size={12} /> Resume
              </button>
            )}
            {ctrlStatus === "not-started" && !canControlMeeting && (
              <span style={{ fontSize: "0.72rem", color: "#94a3b8", padding: "0.35rem 0.5rem" }}>Waiting for chair to start…</span>
            )}
          </div>
        </>
      }
      alertBanner={
        !quorumMet && ctrlStatus === "in-progress" ? (
          <div role="alert" style={{ padding: "0.42rem 0.9rem", background: "#7f1d1d", borderBottom: "1px solid #ef4444", display: "flex", alignItems: "center", gap: "0.5rem", flexShrink: 0 }}>
            <AlertCircle size={14} style={{ color: "#fca5a5", flexShrink: 0 }} />
            <span style={{ fontSize: "0.74rem", color: "#fecaca", fontWeight: 600, lineHeight: 1.35 }}>
              {isOnlineMeeting && !serverQuorum ? "Quorum confirmation pending."
                : quorumRequired === 0 ? "Quorum rule has not been configured."
                : `Quorum not met — ${quorumStatusLabel(quorumCalcResult)}. Present eligible: ${quorumCalcResult.eligibleCount} of ${quorumCalcResult.requiredCount} required.`}
              {" "}New votes and formal resolutions remain blocked until SQL confirms quorum.
            </span>
          </div>
        ) : undefined
      }
      viewOptions={[
        { id: "speaker", label: "Speaker" },
        { id: "grid", label: "Gallery" },
        { id: "document", label: "Present" },
      ]}
      activeView={viewMode}
      onViewChange={v => setViewMode(v as ViewMode)}
      viewBarIndicator={
        isSharing ? (
          <span style={{ fontSize: "0.72rem", color: "#4ade80", display: "inline-flex", alignItems: "center", gap: "0.3rem", fontWeight: 600 }}>
            <Monitor size={12} /> Sharing screen
          </span>
        ) : undefined
      }
      panelTitle="Board Controls"
      panelAriaLabel="Board workspace"
      panelOpen={panelOpen}
      onPanelOpenChange={setPanelOpen}
      panelTabs={PANEL_TABS}
      activeTab={panelTab}
      onTabChange={t => setPanelTab(t as PanelTab)}
      panelContextBar={
        activeAgendaItem && activeAgendaTitle.trim() && panelTab !== "agenda" ? (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.45rem" }}>
            <div style={{ minWidth: 0, display: "flex", alignItems: "center", gap: "0.35rem" }}>
              <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#3b82f6", flexShrink: 0 }} />
              <span style={{ fontSize: "0.68rem", color: "#93c5fd", fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                Active Agenda: {activeAgendaTitle}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setPanelTab("agenda")}
              style={{ flexShrink: 0, fontSize: "0.64rem", fontWeight: 700, color: "#cbd5e1", background: "#162236", border: "1px solid #26364d", borderRadius: 5, padding: "0.14rem 0.45rem", cursor: "pointer" }}
            >
              View
            </button>
          </div>
        ) : undefined
      }
      mobileOverflowTitle="Session & Controls"
      mobileOverflowOpen={mobileOverflowOpen}
      onMobileOverflowOpenChange={setMobileOverflowOpen}
      mobileOverflowContent={
        <>
          {/* Quorum & Session Status Card */}
          <div style={{ padding: "0.7rem 0.85rem", borderRadius: 12, background: "#131f33", border: "1px solid #26364d", display: "flex", flexDirection: "column", gap: "0.25rem" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
              <span style={{ fontSize: "0.74rem", fontWeight: 700, color: "#f1f5f9" }}>{quorumChipLabel}</span>
              <span style={{ fontSize: "0.7rem", fontWeight: 700, color: statusColor }}>{statusLabel} · {fmtTime(elapsed)}</span>
            </div>
            <p style={{ margin: 0, fontSize: "0.68rem", color: "#94a3b8" }}>
              {govDisplayName ? `${govDisplayName} · ` : ""}{myRole} · {presentCount} present
            </p>
          </div>

          {/* Host Lifecycle Controls */}
          {canControlMeeting && (
            <div style={{ display: "flex", flexDirection: "column", gap: "0.45rem" }}>
              <p className="clw-label" style={{ margin: 0 }}>Meeting Lifecycle</p>
              <div className="convay-mobile-action-grid">
                {ctrlStatus === "not-started" && (
                  <button type="button" className="convay-mobile-action-tile is-active" disabled={startBusy} onClick={() => { setMobileOverflowOpen(false); void handleStart(); }}>
                    <Play size={18} />
                    <span>{startBusy ? "Starting…" : access.is_super_admin ? "Force Start" : "Start"}</span>
                  </button>
                )}
                {ctrlStatus === "in-progress" && (
                  <>
                    <button type="button" className="convay-mobile-action-tile" disabled={statusBusy} onClick={() => { setMobileOverflowOpen(false); void setCtrlStatus("paused"); }}>
                      <Pause size={18} />
                      <span>Pause</span>
                    </button>
                    <button type="button" className="convay-mobile-action-tile" disabled={statusBusy} onClick={() => { setMobileOverflowOpen(false); void setCtrlStatus("on-break"); }}>
                      <Coffee size={18} style={{ color: "#f59e0b" }} />
                      <span>Break</span>
                    </button>
                    <button type="button" className="convay-mobile-action-tile" disabled={quorumMet || statusBusy} onClick={() => { if (!quorumMet) { setMobileOverflowOpen(false); void setCtrlStatus("adjourned"); } }}>
                      <Clock size={18} />
                      <span>Adjourn</span>
                    </button>
                    <button type="button" className="convay-mobile-action-tile is-danger" onClick={() => { setMobileOverflowOpen(false); setClosureOpen(true); }}>
                      <PhoneOff size={18} />
                      <span>End All</span>
                    </button>
                  </>
                )}
                {(ctrlStatus === "paused" || ctrlStatus === "on-break" || ctrlStatus === "adjourned") && (
                  <button type="button" className="convay-mobile-action-tile is-active" disabled={statusBusy} onClick={() => { setMobileOverflowOpen(false); void setCtrlStatus("in-progress"); }}>
                    <Play size={18} />
                    <span>Resume</span>
                  </button>
                )}
                <button type="button" className={`convay-mobile-action-tile${isLocked ? " is-active" : ""}`} onClick={() => setIsLocked(v => !v)}>
                  {isLocked ? <Lock size={18} /> : <Unlock size={18} />}
                  <span>{isLocked ? "Unlock" : "Lock Room"}</span>
                </button>
                <button type="button" className="convay-mobile-action-tile" onClick={() => { setMobileOverflowOpen(false); toggleFullscreen(); }}>
                  {isFullscreen ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
                  <span>{isFullscreen ? "Exit Full" : "Fullscreen"}</span>
                </button>
              </div>
            </div>
          )}

          {/* Secondary Meeting Tools */}
          <div style={{ display: "flex", flexDirection: "column", gap: "0.45rem" }}>
            <p className="clw-label" style={{ margin: 0 }}>Tools & Participation</p>
            <div className="convay-mobile-action-grid">
              {canOfferScreenShare && (
                <button
                  type="button"
                  className={`convay-mobile-action-tile${isSharing ? " is-active" : ""}`}
                  onClick={() => {
                    setMobileOverflowOpen(false);
                    if (isOnlineMeeting) setShareRequested(requested => !requested);
                    else { setIsSharing(v => !v); if (!isSharing) setViewMode("document"); }
                  }}
                >
                  {isSharing ? <MonitorOff size={18} /> : <Monitor size={18} />}
                  <span>{isSharing ? "Stop Share" : "Share"}</span>
                </button>
              )}
              <button type="button" className={`convay-mobile-action-tile${myHandRaised ? " is-active" : ""}`} onClick={() => { setMobileOverflowOpen(false); toggleHandRaise(); }}>
                <Hand size={18} />
                <span>{myHandRaised ? "Lower Hand" : "Raise Hand"}</span>
              </button>
              <button type="button" className={`convay-mobile-action-tile${reactionsOpen ? " is-active" : ""}`} onClick={() => { setMobileOverflowOpen(false); setReactionsOpen(v => !v); }}>
                <Smile size={18} />
                <span>Reactions</span>
              </button>
              <button type="button" className={`convay-mobile-action-tile${isMinutesCapture ? " is-active" : ""}`} onClick={() => { setMobileOverflowOpen(false); void toggleMinutesCapture(); }}>
                <FileText size={18} />
                <span>{isMinutesCapture ? "Finish Min" : "Minutes"}</span>
              </button>
              <button type="button" className="convay-mobile-action-tile" onClick={() => { setMobileOverflowOpen(false); setPanelTab("motions"); setPanelOpen(true); }}>
                <Gavel size={18} />
                <span>Votes</span>
              </button>
              <button type="button" className="convay-mobile-action-tile" onClick={() => { setMobileOverflowOpen(false); setPanelTab("decisions"); setPanelOpen(true); }}>
                <CheckCircle size={18} />
                <span>Decisions</span>
              </button>
            </div>
          </div>
        </>
      }
      stageContent={
        <>
            {isOnlineMeeting && canonicalRoomEntry.canJoin && (
              <div style={{ display: viewMode === "document" ? "none" : "flex", flex: 1, minHeight: 0 }}>
                <LiveMeetingMedia meetingId={meetingId} layout={viewMode === "grid" ? "gallery" : "speaker"}
                  micOn={canPublishMedia && myMicOn} camOn={canPublishMedia && myCamOn}
                  sharing={canPublishMedia && shareRequested}
                  onMicChange={setMyMicOn} onCamChange={setMyCamOn} onSharingChange={confirmed => {
                    setIsSharing(confirmed);
                    if (!confirmed) setShareRequested(false);
                  }}
                  onPresence={connected => {
                    if (!myLink) return;
                    const transition = onlinePresence.onPresence(connected);
                    if (transition) setAttendance(currentUser.id, transition);
                  }} />
              </div>
            )}
            {!isOnlineMeeting && viewMode === "speaker" && (
              <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: "0.55rem", minHeight: 0 }}>
                <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
                  {activeSpeaker ? (
                    <ParticipantTile p={activeSpeaker} isActive size="large" />
                  ) : (
                    <div style={{ flex: 1, borderRadius: 12, background: "#0e172a", border: "1px dashed #26364d", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "0.4rem", padding: "1.5rem", textAlign: "center" }}>
                      <Users size={28} style={{ color: "#475569" }} />
                      <p style={{ margin: 0, fontSize: "0.86rem", fontWeight: 600, color: "#cbd5e1" }}>No participants linked to this session yet</p>
                      <p style={{ margin: 0, fontSize: "0.72rem", color: "#64748b" }}>Linked attendees will appear on stage once assigned to this meeting.</p>
                    </div>
                  )}
                </div>
                {otherParticipants.length > 0 && (
                  <div style={{ display: "flex", gap: "0.45rem", height: 84, overflowX: "auto", flexShrink: 0, paddingBottom: 2 }}>
                    {otherParticipants.map(p => (
                      <div
                        key={p.id}
                        role="button"
                        tabIndex={0}
                        aria-label={`Spotlight ${p.name}`}
                        style={{ width: 124, flexShrink: 0, cursor: "pointer" }}
                        onClick={() => setActiveSpeakerId(p.id)}
                        onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setActiveSpeakerId(p.id); } }}
                      >
                        <ParticipantTile p={p} size="small" />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            {!isOnlineMeeting && viewMode === "grid" && (
              <div className="convay-live-gallery" style={{ flex: 1, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "0.5rem", alignContent: "start", overflowY: "auto" }}>
                {participants.map(p => (
                  <div
                    key={p.id}
                    role="button"
                    tabIndex={0}
                    aria-label={`Focus ${p.name} in speaker view`}
                    style={{ cursor: "pointer" }}
                    onClick={() => { setActiveSpeakerId(p.id); setViewMode("speaker"); }}
                    onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setActiveSpeakerId(p.id); setViewMode("speaker"); } }}
                  >
                    <ParticipantTile p={p} isActive={p.id === activeSpeakerId} />
                  </div>
                ))}
              </div>
            )}
            {viewMode === "document" && (() => {
              const presentedItem = presentingAgendaIdx !== null ? agendaItems[presentingAgendaIdx] : null;

              // ── Inline document view ──────────────────────────────────────
              if (presentingDoc) {
                const activeVersionState =
                  presentingDocEntry && presentingDocVersionState?.key === presentingDocEntry.key
                    ? presentingDocVersionState
                    : null;
                const displayVersionLabel = presentingDocEntry?.versionLabel ?? presentingDoc.version ?? "1.0";
                const displayDocName = presentingDocEntry?.title ?? presentingDoc.doc_name ?? presentingDoc.file_name ?? presentingDoc.id;
                const resolvedInlineBody = presentingDocEntry
                  ? activeVersionState?.body ?? (presentingDocEntry.inlineBody || null)
                  : (presentingDoc.content_body || null);
                return (
                  <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0, borderRadius: "10px", overflow: "hidden", background: "#0f172a", border: "1px solid #1e293b" }}>
                    {/* Doc header */}
                    <div style={{ height: 44, background: "#1e293b", borderBottom: "1px solid #334155", display: "flex", alignItems: "center", padding: "0 1rem", gap: "0.75rem", flexShrink: 0 }}>
                      <button
                        type="button"
                        onClick={clearPresentingDoc}
                        style={{ background: "none", border: "none", cursor: "pointer", color: "#94a3b8", display: "flex", alignItems: "center", gap: "0.35rem", fontSize: "0.75rem", padding: "0.25rem 0.5rem", borderRadius: "5px" }}
                      >
                        <ArrowLeft size={13} /> Back to Agenda
                      </button>
                      <div style={{ width: 1, height: 20, background: "#334155" }} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <p style={{ margin: 0, fontSize: "0.78rem", fontWeight: 600, color: "#f1f5f9", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {displayDocName}
                        </p>
                        <p style={{ margin: 0, fontSize: "0.62rem", color: "#64748b" }}>
                          v{displayVersionLabel} · {presentingDocEntry?.confidentiality ?? presentingDoc.confidentiality ?? "Confidential"} · {presentingDocEntry?.docType ?? presentingDoc.doc_type ?? "Document"}
                        </p>
                      </div>
                      <span style={{ fontSize: "0.62rem", padding: "0.15rem 0.45rem", borderRadius: 9999, background: "#1e3a5f", color: "#60a5fa", fontWeight: 600, flexShrink: 0 }}>Read-only · Live Meeting</span>
                    </div>
                    {/* Doc content + comments split */}
                    <div className="convay-live-document-split" style={{ flex: 1, display: "flex", minHeight: 0 }}>
                      {/* Body */}
                      <div className="convay-live-document-body" style={{ flex: 1, overflowY: "auto", padding: "1.5rem 2rem" }}>
                        {activeVersionState?.loading ? (
                          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", height: "100%", gap: "0.75rem", color: "#94a3b8" }}>
                            <p style={{ fontSize: "0.82rem", fontWeight: 600, margin: 0 }}>Loading pinned version v{displayVersionLabel}…</p>
                          </div>
                        ) : resolvedInlineBody ? (
                          <pre style={{ margin: 0, fontFamily: "inherit", fontSize: "0.82rem", color: "#cbd5e1", lineHeight: 1.8, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                            {resolvedInlineBody}
                          </pre>
                        ) : (
                          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", height: "100%", gap: "0.75rem", color: "#475569" }}>
                            <FileText size={36} style={{ color: "#334155" }} />
                            <p style={{ fontSize: "0.82rem", fontWeight: 600, margin: 0 }}>No preview available</p>
                            <p style={{ fontSize: "0.72rem", margin: 0, color: "#64748b" }}>
                              {activeVersionState?.unavailableReason ?? "This document type cannot be rendered inline."}
                            </p>
                          </div>
                        )}
                      </div>
                      {/* Comments sidebar */}
                      {(() => {
                        const activeDocVersionId = presentingDocEntry?.versionId;
                        const activeDocVersionKey = activeDocVersionId ?? presentingDocEntry?.versionLabel ?? presentingDoc.version ?? "1.0";
                        const docCommentInputKey = `doc-${presentingDoc.id}-${activeDocVersionKey}`;
                        const threads = docCommentThreads.filter(t => {
                          if (t.document_id !== presentingDoc.id) return false;
                          const threadVerId = (t as DocumentCommentThread & { document_version_id?: string }).document_version_id;
                          if (!activeDocVersionId) return true;
                          return !threadVerId || threadVerId === activeDocVersionId;
                        });
                        const [newBody, setNewBody] = [
                          agendaCommentInputs[docCommentInputKey] ?? "",
                          (v: string) => setAgendaCommentInputs(p => ({ ...p, [docCommentInputKey]: v })),
                        ];
                        const submitThread = () => {
                          if (!newBody.trim()) return;
                          const id = stableRecordId("DCT", `${presentingDoc.id}-${activeDocVersionKey}`, createActionRequestId());
                          addDocThread({
                            id,
                            thread_id: id,
                            document_id: presentingDoc.id,
                            ...(activeDocVersionId ? { document_version_id: activeDocVersionId } : {}),
                            body: newBody.trim(),
                            status: "open",
                            created_by: currentUser.name,
                            created_at: new Date().toISOString(),
                            mentions: [],
                            replies: [],
                          } as DocumentCommentThread);
                          setNewBody("");
                        };
                        const addReply = (threadId: string, replyBody: string) => {
                          const thread = docCommentThreads.find(t => t.id === threadId);
                          if (!thread) return;
                          const reply: CommentReply = { id: stableRecordId("RPL", threadId, createActionRequestId()), thread_id: threadId, author: currentUser.name, body: replyBody, created_at: new Date().toISOString(), mentions: [] };
                          updateDocThread(threadId, { replies: [...thread.replies, reply] } as Partial<DocumentCommentThread>);
                        };
                        const docAgendaItem = agendaItems[presentingAgendaIdx ?? activeIdx];
                        const docAKey = docAgendaItem?.key ?? "";
                        const docItemMotions = agendaItemMotions.filter(m => m.agendaKey === docAKey);
                        const docQvKey = `qv-${docAKey || "doc"}`;
                        const docQvVotes = agendaMotionVotes[docQvKey] ?? {};
                        const docQvTotal = Object.keys(docQvVotes).length;
                        const dmForm = agendaMotionForms[docAKey] ?? { open: false, text: "", proposedBy: "", secondedBy: "" };
                        return (
                          <div style={{ width: 288, borderLeft: "1px solid #1e293b", display: "flex", flexDirection: "column", flexShrink: 0 }}>
                            {/* Tab bar */}
                            <div style={{ display: "flex", borderBottom: "1px solid #1e293b", flexShrink: 0 }}>
                              {(["comments", "motions", "voting"] as const).map(tab => {
                                const isActive = docSidebarTab === tab;
                                const label = tab === "comments" ? "Comments" : tab === "motions" ? "Motions" : "Voting";
                                const badge = tab === "comments" ? threads.length : tab === "motions" ? docItemMotions.length : docQvTotal;
                                return (
                                  <button
                                    type="button"
                                    key={tab}
                                    onClick={() => setDocSidebarTab(tab)}
                                    style={{
                                      flex: 1, padding: "0.6rem 0.5rem", border: "none", background: "transparent",
                                      borderBottom: isActive ? "2px solid var(--color-primary)" : "2px solid transparent",
                                      color: isActive ? "#f1f5f9" : "#64748b", cursor: "pointer",
                                      fontSize: "0.7rem", fontWeight: isActive ? 700 : 500,
                                      display: "flex", alignItems: "center", justifyContent: "center", gap: "0.3rem",
                                      transition: "color 0.15s",
                                    }}
                                  >
                                    {label}
                                    {badge > 0 && (
                                      <span style={{ fontSize: "0.55rem", fontWeight: 700, background: isActive ? "var(--color-primary)" : "#334155", color: isActive ? "var(--color-text-on-primary, #fff)" : "#fff", borderRadius: 9999, padding: "0 5px", minWidth: 16, textAlign: "center" }}>{badge}</span>
                                    )}
                                  </button>
                                );
                              })}
                            </div>

                            {/* Comments tab */}
                            {docSidebarTab === "comments" && (
                              <>
                                <div style={{ flex: 1, overflowY: "auto", padding: "0.75rem", display: "flex", flexDirection: "column", gap: "0.6rem" }}>
                                  {threads.length === 0 && <p className="clw-empty-center">No comments yet.</p>}
                                  {threads.map(t => (
                                    <DocCommentCard key={t.id} thread={t} currentUser={currentUser.name} onReply={addReply} onResolve={() => updateDocThread(t.id, { status: t.status === "resolved" ? "open" : "resolved" } as Partial<DocumentCommentThread>)} />
                                  ))}
                                </div>
                                <div style={{ padding: "0.65rem 0.75rem", borderTop: "1px solid #1e293b", flexShrink: 0 }}>
                                  <textarea className="clw-textarea" value={newBody} onChange={e => setNewBody(e.target.value)} placeholder="Add a comment…" rows={2} />
                                  <button type="button" onClick={submitThread} disabled={!newBody.trim()} style={{ marginTop: "0.35rem", width: "100%", padding: "0.3rem", borderRadius: "5px", background: newBody.trim() ? "var(--color-primary)" : "#334155", color: newBody.trim() ? "var(--color-text-on-primary, #fff)" : "#94a3b8", border: "none", cursor: newBody.trim() ? "pointer" : "default", fontSize: "0.7rem", fontWeight: 600 }}>Post</button>
                                </div>
                              </>
                            )}

                            {/* Motions tab - doc view */}
                            {docSidebarTab === "motions" && (
                              <LiveAgendaMotionsSection
                                agendaKey={docAKey}
                                motions={docItemMotions}
                                form={dmForm}
                                currentUserName={currentUser.name}
                                motionVotes={agendaMotionVotes}
                                onFormPatch={patch => setAgendaMotionForms(p => ({ ...p, [docAKey]: { ...(p[docAKey] ?? { open: false, text: "", proposedBy: "", secondedBy: "" }), ...patch } }))}
                                onSubmitMotion={m => setGuardedAgendaItemMotions(p => [...p, m])}
                                onCastVote={(id, opt) => setGuardedAgendaMotionVotes(p => ({ ...p, [id]: { ...(p[id] ?? {}), [currentUser.name]: opt } }))}
                              />
                            )}

                            {/* Voting tab */}
                            {docSidebarTab === "voting" && (
                              <LiveQuickVotePanel
                                agendaItem={docAgendaItem}
                                votes={docQvVotes}
                                currentUserName={currentUser.name}
                                canVote={canCastOwnBallot}
                                notInProgress={ctrlStatus !== "in-progress"}
                                canRecordMeeting={canRecordMeeting}
                                showMeta
                                onCast={v => { if (canCastOwnBallot) setGuardedAgendaMotionVotes(p => ({ ...p, [docQvKey]: { ...(p[docQvKey] ?? {}), [currentUser.name]: v } })); }}
                              />
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  </div>
                );
              }

              // ── Empty state ───────────────────────────────────────────────
              if (!presentedItem) {
                return (
                  <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "1rem", borderRadius: "10px", border: "2px dashed #334155", color: "#475569" }}>
                    <Monitor size={48} style={{ color: "#334155" }} />
                    <p style={{ fontSize: "0.9rem", fontWeight: 600 }}>Document Presentation View</p>
                    <p style={{ fontSize: "0.8rem", color: "#64748b" }}>Select an agenda item from the Agenda panel to present</p>
                    <div style={{ display: "flex", gap: "0.5rem", height: 72, overflowX: "auto", padding: "0 0.5rem" }}>
                      {participants.map(p => <div key={p.id} style={{ width: 108, flexShrink: 0 }}><ParticipantTile p={p} size="small" /></div>)}
                    </div>
                  </div>
                );
              }

              // ── Full agenda presentation view ─────────────────────────────
              const pIdx = presentingAgendaIdx as number;
              const pSt = agendaStatuses[pIdx];
              const pResolvedDocs = resolveLiveMeetingDocumentSnapshots({
                docLinks: projectedAgendaDocLinks,
                allDocuments,
                allVersions: allDocVersions,
                activeTenantId,
                authorizedAccess: liveDocsAuthorized,
                filterAgendaKey: presentedItem.key,
              });
              const purposeColor: Record<string, string> = {
                "For approval": "#7c3aed", "For discussion": "#0284c7", "For information": "#047857",
                "For noting": "#64748b", "For review": "#0284c7",
              };
              const pColor = purposeColor[presentedItem.purpose] ?? "#334155";
              const statusColor: Record<string, string> = {
                "In Discussion": "#3b82f6", "Completed": "#22c55e", "Deferred": "#f59e0b",
                "Skipped": "#64748b", "Not Started": "#475569",
              };
              return (
                <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0, borderRadius: "10px", overflow: "hidden", background: "#0f172a", border: "1px solid #1e293b" }}>
                  {/* Header bar */}
                  <div style={{ padding: "0.75rem 1.25rem", background: "#1e293b", borderBottom: "1px solid #334155", display: "flex", alignItems: "center", gap: "0.75rem", flexShrink: 0 }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <p style={{ margin: 0, fontSize: "0.68rem", fontWeight: 700, color: "#64748b", letterSpacing: "0.02em" }}>
                        {meeting?.meeting_title ?? "Meeting"} · Agenda {pIdx + 1} of {agendaItems.length}
                      </p>
                    </div>
                    <div style={{ display: "flex", gap: "0.4rem", alignItems: "center" }}>
                      {pSt && (
                        <span style={{ fontSize: "0.62rem", fontWeight: 700, padding: "0.2rem 0.6rem", borderRadius: 9999, background: statusColor[pSt] ?? "#334155", color: "#fff" }}>
                          {pSt}
                        </span>
                      )}
                      <button
                        type="button"
                        aria-label="Previous presented agenda item"
                        onClick={() => { const prev = (pIdx - 1 + agendaItems.length) % agendaItems.length; setPresentingAgendaIdx(prev); setActiveIdx(prev); clearPresentingDoc(); }}
                        disabled={agendaItems.length <= 1}
                        style={{ padding: "0.2rem 0.5rem", borderRadius: "4px", background: "#334155", color: "#94a3b8", border: "none", cursor: "pointer", fontSize: "0.72rem" }}
                      >◀</button>
                      <button
                        type="button"
                        aria-label="Next presented agenda item"
                        onClick={() => { const next = (pIdx + 1) % agendaItems.length; setPresentingAgendaIdx(next); setActiveIdx(next); clearPresentingDoc(); }}
                        disabled={agendaItems.length <= 1}
                        style={{ padding: "0.2rem 0.5rem", borderRadius: "4px", background: "#334155", color: "#94a3b8", border: "none", cursor: "pointer", fontSize: "0.72rem" }}
                      >▶</button>
                    </div>
                  </div>

                  {/* Body split: left content + right sidebar */}
                  <div style={{ flex: 1, display: "flex", minHeight: 0 }}>
                  {/* Left column: scrollable content + action footer */}
                  <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0, borderRight: "1px solid #1e293b" }}>
                  <div style={{ flex: 1, overflowY: "auto", padding: "2rem 2.5rem" }}>
                    {/* Purpose badge */}
                    <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", marginBottom: "1.25rem", flexWrap: "wrap" }}>
                      <p style={{ margin: 0, fontSize: "0.7rem", fontWeight: 700, padding: "0.25rem 0.75rem", borderRadius: 9999, background: pColor, color: "#fff", letterSpacing: "0.02em" }}>
                        {presentedItem.purpose}
                      </p>
                      <span style={{ fontSize: "0.72rem", color: "#64748b", display: "flex", alignItems: "center", gap: "0.3rem" }}>
                        <Clock size={12} /> {presentedItem.duration} min
                      </span>
                      {presentedItem.presenter && (
                        <span style={{ fontSize: "0.72rem", color: "#64748b" }}>Presenter: {presentedItem.presenter}</span>
                      )}
                    </div>

                    {/* Title */}
                    <h2 style={{ margin: "0 0 1rem", fontSize: "1.5rem", fontWeight: 700, color: "#f1f5f9", lineHeight: 1.3 }}>
                      {presentedItem.title}
                    </h2>

                    {/* Description */}
                    {presentedItem.description && (
                      <p style={{ margin: "0 0 1.5rem", fontSize: "0.9rem", color: "#94a3b8", lineHeight: 1.7, maxWidth: "68ch" }}>
                        {presentedItem.description}
                      </p>
                    )}

                    {/* Documents */}
                    {pResolvedDocs.length > 0 && (
                      <div style={{ marginTop: "1.25rem" }}>
                        <p style={{ margin: "0 0 0.65rem", fontSize: "0.68rem", fontWeight: 700, color: "#64748b", letterSpacing: "0.02em", display: "flex", alignItems: "center", gap: "0.4rem" }}>
                          <FileText size={11} /> Supporting Documents ({pResolvedDocs.length})
                        </p>
                        <div style={{ display: "flex", flexDirection: "column", gap: "0.4rem" }}>
                          {pResolvedDocs.map(entry => (
                            <div key={entry.key} style={{ display: "flex", alignItems: "center", gap: "1rem", padding: "0.7rem 0.9rem 0.7rem 1rem", borderRadius: "8px", background: "#1e293b", borderLeft: `3px solid ${entry.available ? (entry.isPrimary ? "#3b82f6" : "#334155") : "#f59e0b"}` }}>
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <p style={{ margin: 0, fontSize: "0.88rem", fontWeight: 600, color: "#e2e8f0", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{entry.title}</p>
                                <p style={{ margin: "0.2rem 0 0", fontSize: "0.7rem", color: "#64748b" }}>
                                  {entry.docType} · v{entry.versionLabel}{entry.isPrimary ? <span style={{ color: "#3b82f6", fontWeight: 600 }}> · Primary</span> : null}
                                  {entry.confidentiality ? ` · ${entry.confidentiality}` : ""}
                                </p>
                                {!entry.available && entry.unavailableReason && (
                                  <p style={{ margin: "0.15rem 0 0", fontSize: "0.68rem", color: "#fbbf24" }}>{entry.unavailableReason}</p>
                                )}
                              </div>
                              {entry.available && entry.doc ? (
                                <button
                                  type="button"
                                  onClick={() => openResolvedDoc(entry)}
                                  style={{ padding: "0.3rem 0.8rem", borderRadius: "6px", background: "rgba(96,165,250,0.12)", color: "#60a5fa", border: "1px solid rgba(96,165,250,0.25)", cursor: "pointer", fontSize: "0.72rem", fontWeight: 600, flexShrink: 0 }}
                                >
                                  Open →
                                </button>
                              ) : (
                                <span style={{ fontSize: "0.65rem", padding: "0.2rem 0.55rem", borderRadius: "6px", background: "rgba(245,158,11,0.14)", color: "#fbbf24", fontWeight: 700, flexShrink: 0 }}>
                                  Unavailable
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Notes (if any) */}
                    {notes[pIdx] && (
                      <div style={{ marginTop: "1.5rem", padding: "0.75rem 1rem", borderRadius: "8px", background: "#1e293b", border: "1px solid #334155" }}>
                        <p style={{ margin: "0 0 0.4rem", fontSize: "0.68rem", fontWeight: 700, color: "#94a3b8", letterSpacing: "0.02em" }}>Discussion Notes</p>
                        <p style={{ margin: 0, fontSize: "0.82rem", color: "#cbd5e1", lineHeight: 1.6, whiteSpace: "pre-wrap" }}>{notes[pIdx]}</p>
                      </div>
                    )}
                  </div>{/* /scrollable */}

                  {/* ── Action footer ── */}
                  <div style={{ flexShrink: 0, background: "#080f1e", borderTop: "1px solid #1e293b", padding: "0.85rem 1.75rem", display: "flex", alignItems: "center", gap: "0.75rem" }}>
                    {/* Current status pill */}
                    <span style={{
                      fontSize: "0.65rem", fontWeight: 700, padding: "0.28rem 0.7rem", borderRadius: 9999, flexShrink: 0,
                      background: pSt === "Completed" ? "rgba(34,197,94,0.12)" : pSt === "In Discussion" ? "rgba(59,130,246,0.12)" : pSt === "Deferred" ? "rgba(245,158,11,0.12)" : "rgba(100,116,139,0.1)",
                      color:      pSt === "Completed" ? "#22c55e"             : pSt === "In Discussion" ? "#60a5fa"              : pSt === "Deferred" ? "#f59e0b"              : "#64748b",
                      border:     `1px solid ${pSt === "Completed" ? "rgba(34,197,94,0.25)" : pSt === "In Discussion" ? "rgba(59,130,246,0.25)" : pSt === "Deferred" ? "rgba(245,158,11,0.25)" : "rgba(100,116,139,0.18)"}`,
                    }}>
                      {pSt ?? "Not Started"}
                    </span>

                    <div style={{ flex: 1 }} />

                    {/* Secondary: Defer + Skip (chair/sec only, not when done) */}
                    {canRecordMeeting && pSt !== "Completed" && (
                      <>
                        <button type="button" onClick={() => setAgendaReasonModal({ action: "Defer", idx: pIdx })}
                          style={{ padding: "0.42rem 0.9rem", borderRadius: "7px", background: "rgba(245,158,11,0.07)", color: "#f59e0b", border: "1px solid rgba(245,158,11,0.22)", cursor: "pointer", fontSize: "0.72rem", fontWeight: 600 }}>
                          Defer
                        </button>
                        <button type="button" onClick={() => setAgendaReasonModal({ action: "Skip", idx: pIdx })}
                          style={{ padding: "0.42rem 0.9rem", borderRadius: "7px", background: "transparent", color: "#475569", border: "1px solid #334155", cursor: "pointer", fontSize: "0.72rem", fontWeight: 600 }}>
                          Skip
                        </button>
                      </>
                    )}

                    {/* Primary: Mark as Complete / Completed indicator */}
                    {pSt === "Completed" ? (
                      <div style={{ display: "flex", alignItems: "center", gap: "0.4rem", padding: "0.45rem 1rem", borderRadius: "8px", background: "rgba(34,197,94,0.08)", border: "1px solid rgba(34,197,94,0.2)" }}>
                        <CheckCircle size={14} style={{ color: "#22c55e" }} />
                        <span style={{ fontSize: "0.78rem", fontWeight: 700, color: "#22c55e" }}>Completed</span>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setAgendaStatuses(p => ({ ...p, [pIdx]: "Completed" }));
                          const next = pIdx + 1;
                          if (next < agendaItems.length) {
                            setAgendaStatuses(p => ({ ...p, [next]: "In Discussion" }));
                            setPresentingAgendaIdx(next);
                            setActiveIdx(next);
                          }
                        }}
                        style={{
                          display: "flex", alignItems: "center", gap: "0.45rem",
                          padding: "0.52rem 1.35rem", borderRadius: "8px",
                          background: "linear-gradient(135deg, #16a34a 0%, #22c55e 100%)",
                          color: "#fff", border: "none", cursor: "pointer",
                          fontSize: "0.8rem", fontWeight: 700,
                          boxShadow: "0 2px 10px rgba(34,197,94,0.28)",
                          letterSpacing: "0.01em",
                        }}
                      >
                        <CheckCircle size={15} />
                        Mark as Complete
                      </button>
                    )}
                  </div>
                  </div>{/* /left column */}

                  {/* Right sidebar */}
                  {(() => {
                    const aKey = presentedItem.key;
                    const aComments = agendaComments[aKey] ?? [];
                    const itemMotions = agendaItemMotions.filter(m => m.agendaKey === aKey);
                    const qvKey = `qv-${aKey}`;
                    const qvVotes = agendaMotionVotes[qvKey] ?? {};
                    const qvTotal = Object.keys(qvVotes).length;
                    const inputVal = agendaCommentInputs[aKey] ?? "";
                    const mForm = agendaMotionForms[aKey] ?? { open: false, text: "", proposedBy: "", secondedBy: "" };
                    return (
                      <div style={{ width: 300, borderLeft: "1px solid #1e293b", display: "flex", flexDirection: "column", flexShrink: 0 }}>
                        {/* Tab bar */}
                        <div style={{ display: "flex", borderBottom: "1px solid #1e293b", flexShrink: 0 }}>
                          {(["comments", "motions", "voting"] as const).map(tab => {
                            const isActive = agendaSidebarTab === tab;
                            const label = tab === "comments" ? "Comments" : tab === "motions" ? "Motions" : "Voting";
                            const badge = tab === "comments" ? aComments.length : tab === "motions" ? itemMotions.length : qvTotal;
                            return (
                              <button
                                type="button"
                                key={tab}
                                onClick={() => setAgendaSidebarTab(tab)}
                                style={{
                                  flex: 1, padding: "0.6rem 0.5rem", border: "none", background: "transparent",
                                  borderBottom: isActive ? "2px solid var(--color-primary)" : "2px solid transparent",
                                  color: isActive ? "#f1f5f9" : "#64748b", cursor: "pointer",
                                  fontSize: "0.7rem", fontWeight: isActive ? 700 : 500,
                                  display: "flex", alignItems: "center", justifyContent: "center", gap: "0.3rem",
                                }}
                              >
                                {label}
                                {badge > 0 && (
                                  <span style={{ fontSize: "0.55rem", fontWeight: 700, background: isActive ? "var(--color-primary)" : "#334155", color: isActive ? "var(--color-text-on-primary, #fff)" : "#fff", borderRadius: 9999, padding: "0 5px", minWidth: 16, textAlign: "center" }}>{badge}</span>
                                )}
                              </button>
                            );
                          })}
                        </div>

                        {agendaSidebarTab === "comments" && (
                          <LiveAgendaCommentsPanel
                            comments={aComments}
                            inputVal={inputVal}
                            onInputChange={v => setAgendaCommentInputs(p => ({ ...p, [aKey]: v }))}
                            onPost={() => {
                              void (async () => {
                                if (await postAgendaComment(aKey, inputVal)) setAgendaCommentInputs(previous => ({ ...previous, [aKey]: previous[aKey] === inputVal ? "" : previous[aKey] }));
                              })();
                            }}
                          />
                        )}

                        {agendaSidebarTab === "motions" && (
                          <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0, overflowY: "auto" }}>
                            <LiveAgendaMotionsSection
                              agendaKey={aKey}
                              motions={itemMotions}
                              form={mForm}
                              currentUserName={currentUser.name}
                              motionVotes={agendaMotionVotes}
                              onFormPatch={patch => setAgendaMotionForms(p => ({ ...p, [aKey]: { ...(p[aKey] ?? { open: false, text: "", proposedBy: "", secondedBy: "" }), ...patch } }))}
                              onSubmitMotion={m => setGuardedAgendaItemMotions(p => [...p, m])}
                              onCastVote={(id, opt) => setGuardedAgendaMotionVotes(p => ({ ...p, [id]: { ...(p[id] ?? {}), [currentUser.name]: opt } }))}
                            />
                            <div style={{ padding: "0 0.75rem 0.75rem" }}>
                              <LiveDecisionsOutcomes agendaKey={aKey} decisions={decisionItems} resolutions={resolutionItems} actions={actionItems} />
                            </div>
                          </div>
                        )}

                        {agendaSidebarTab === "voting" && (
                          <LiveQuickVotePanel
                            votes={qvVotes}
                            currentUserName={currentUser.name}
                            canVote={canCastOwnBallot}
                            notInProgress={ctrlStatus !== "in-progress"}
                            canRecordMeeting={canRecordMeeting}
                            onCast={v => { if (canCastOwnBallot) setGuardedAgendaMotionVotes(p => ({ ...p, [qvKey]: { ...(p[qvKey] ?? {}), [currentUser.name]: v } })); }}
                          />
                        )}
                      </div>
                    );
                  })()}
                  </div>

                  {/* Participants strip */}
                  <div style={{ borderTop: "1px solid #1e293b", padding: "0.4rem 0.75rem", display: "flex", gap: "0.4rem", overflowX: "auto", flexShrink: 0, background: "#0a1120" }}>
                    {participants.map(p => <div key={p.id} style={{ width: 100, flexShrink: 0 }}><ParticipantTile p={p} size="small" /></div>)}
                  </div>
                </div>
              );
            })()}
        </>
      }
      dockContent={
        <>
            {canPublishMedia && <DockButton active={myMicOn}  danger={!myMicOn}  label={myMicOn  ? "Mute"        : "Unmute"}      onClick={() => setMyMicOn(v => !v)}>
              {myMicOn ? <Mic size={18} /> : <MicOff size={18} />}
            </DockButton>}
            {canPublishMedia && <DockButton active={myCamOn} danger={!myCamOn} label={myCamOn  ? "Stop Video"  : "Start Video"}  onClick={() => setMyCamOn(v => !v)}>
              {myCamOn ? <Video size={18} /> : <VideoOff size={18} />}
            </DockButton>}
            {!canPublishMedia && <span role="status" style={{ color: "#cbd5e1", fontSize: "0.78rem" }}>View only</span>}
            {canOfferScreenShare && (
              <DockButton active={isSharing} label={isSharing ? "Stop Share" : shareRequested ? "Cancel Share" : "Share Screen"} onClick={() => {
                if (isOnlineMeeting) setShareRequested(requested => !requested);
                else { setIsSharing(v => !v); if (!isSharing) setViewMode("document"); }
              }}>
                {isSharing ? <MonitorOff size={18} /> : <Monitor size={18} />}
              </DockButton>
            )}

            <div style={{ width: 1, height: 32, background: "#26364d", margin: "0 0.2rem", flexShrink: 0 }} />

            <DockButton active={panelOpen && panelTab === "participants"} label="Members" onClick={() => { setPanelTab("participants"); setPanelOpen(p => panelTab === "participants" ? !p : true); }}>
              <Users size={18} />
            </DockButton>
            <DockButton active={panelOpen && panelTab === "chat"} label="Chat" onClick={toggleChatPanel}>
              <MessageSquare size={18} />
              {unreadChatCount > 0 && <span style={{ position: "absolute", top: -4, right: -4, background: "#ef4444", color: "#fff", fontSize: "0.6rem", borderRadius: "9999px", padding: "1px 5px", fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>{unreadChatCount > 99 ? "99+" : unreadChatCount}</span>}
            </DockButton>
            {isOnlineMeeting
              ? <DockButton active={confirmedHandStates[currentUser.id] === true} label={signalBusy ? "Saving hand…" : confirmedHandStates[currentUser.id] ? "Lower Hand" : "Raise Hand"} onClick={() => { void writeLiveSignal("hand_raise", !(confirmedHandStates[currentUser.id] ?? false)); }}>
                  <Hand size={18} />
                </DockButton>
              : <DockButton active={participants.find(p => p.id === currentUser.id)?.handRaised ?? false} label="Raise Hand" onClick={() => setParticipants(prev => prev.map(p => p.id === currentUser.id ? { ...p, handRaised: !p.handRaised } : p))}>
                  <Hand size={18} />
                </DockButton>}
            <DockButton active={reactionsOpen} label="Reactions" onClick={() => setReactionsOpen(v => !v)}>
              <Smile size={18} />
            </DockButton>

            <div style={{ width: 1, height: 32, background: "#26364d", margin: "0 0.2rem", flexShrink: 0 }} />

            {/* Recording and transcription require real integrations — not configured */}
            <span title="Integration not configured" style={{ opacity: 0.4, display: "contents" }}>
              <DockButton active={false} label="Record" onClick={() => toast("Recording integration is not configured.")}>
                <Radio size={18} />
              </DockButton>
            </span>
            <span title="Integration not configured" style={{ opacity: 0.4, display: "contents" }}>
              <DockButton active={false} label="Captions" onClick={() => toast("Transcription integration is not configured.")}>
                <MessageSquare size={18} />
              </DockButton>
            </span>
            <DockButton active={isMinutesCapture} label={minutesCaptureBusy ? "Saving..." : minutesCompleted ? "Min Done" : isMinutesCapture ? "Finish Min" : "Minutes"} onClick={() => { void toggleMinutesCapture(); }}>
              <FileText size={18} />
            </DockButton>
            {isMinutesCapture && (
              <DockButton active={!isMinutesPaused} label={isMinutesPaused ? "Resume Notes" : "Pause Notes"} onClick={pauseResumeMinutes}>
                {isMinutesPaused ? <Play size={18} /> : <Pause size={18} />}
              </DockButton>
            )}
            <DockButton active={panelOpen} label="More" onClick={() => setPanelOpen(open => !open)}>
              <MoreHorizontal size={18} />
            </DockButton>

            <div className="convay-live-dock-spacer" style={{ flex: 1 }} />
        </>
      }
      dockLeaveButton={
        <button className="convay-live-leave" type="button" aria-label="Leave meeting"
          onClick={() => setLeaveConfirmOpen(true)}
          style={{ padding: "0.52rem 1rem", borderRadius: "9px", background: "#ef4444", color: "#fff", border: "none", cursor: "pointer", fontSize: "0.8rem", fontWeight: 700, display: "flex", alignItems: "center", gap: "0.35rem" }}>
          <Phone size={14} /> Leave
        </button>
      }
      mobileDockContent={
        <>
          {canPublishMedia && (
            <button
              type="button"
              className={`convay-mobile-dock-btn${myMicOn ? " is-active" : " is-danger"}`}
              aria-label={myMicOn ? "Mute microphone" : "Unmute microphone"}
              onClick={() => setMyMicOn(v => !v)}
            >
              <span className="convay-mobile-dock-btn__circle">
                {myMicOn ? <Mic size={19} /> : <MicOff size={19} />}
              </span>
              <span>{myMicOn ? "Mute" : "Unmute"}</span>
            </button>
          )}
          {canPublishMedia && (
            <button
              type="button"
              className={`convay-mobile-dock-btn${myCamOn ? " is-active" : " is-danger"}`}
              aria-label={myCamOn ? "Turn camera off" : "Turn camera on"}
              onClick={() => setMyCamOn(v => !v)}
            >
              <span className="convay-mobile-dock-btn__circle">
                {myCamOn ? <Video size={19} /> : <VideoOff size={19} />}
              </span>
              <span>{myCamOn ? "Video" : "Cam Off"}</span>
            </button>
          )}
          <button
            type="button"
            className={`convay-mobile-dock-btn${panelOpen && panelTab === "chat" ? " is-active" : ""}`}
            aria-label="Open meeting chat"
            onClick={toggleChatPanel}
          >
            <span className="convay-mobile-dock-btn__circle">
              <MessageSquare size={19} />
              {unreadChatCount > 0 && (
                <span className="convay-mobile-dock-btn__badge">{unreadChatCount > 99 ? "99+" : unreadChatCount}</span>
              )}
            </span>
            <span>Chat</span>
          </button>
          <button
            type="button"
            className={`convay-mobile-dock-btn${panelOpen && panelTab !== "chat" ? " is-active" : ""}`}
            aria-label="Open board workspace"
            onClick={() => {
              if (panelOpen && panelTab !== "chat") setPanelOpen(false);
              else {
                if (panelTab === "chat") setPanelTab(isAnyVoteOpen ? "motions" : "agenda");
                setPanelOpen(true);
              }
            }}
          >
            <span className="convay-mobile-dock-btn__circle">
              <Layers size={19} />
              {isAnyVoteOpen && <span className="convay-mobile-dock-btn__badge">!</span>}
            </span>
            <span>Board</span>
          </button>
          <button
            type="button"
            className={`convay-mobile-dock-btn${mobileOverflowOpen ? " is-active" : ""}`}
            aria-label="More meeting controls"
            onClick={() => setMobileOverflowOpen(true)}
          >
            <span className="convay-mobile-dock-btn__circle">
              <MoreHorizontal size={19} />
            </span>
            <span>More</span>
          </button>
          <button
            type="button"
            className="convay-mobile-dock-btn is-leave"
            aria-label="Leave meeting"
            onClick={() => setLeaveConfirmOpen(true)}
          >
            <span className="convay-mobile-dock-btn__circle">
              <PhoneOff size={19} />
            </span>
            <span>Leave</span>
          </button>
        </>
      }
      panelContent={
        <>

              {panelTab === "template" && canViewTemplate && meeting && (
                <div className="rounded-lg bg-[var(--surface)] text-[var(--foreground)] p-3 min-w-0">
                  <SavedMeetingTemplatePanel
                    meeting={meeting}
                    actorId={currentUser.id}
                    actorDisplayName={currentUser.name || currentUser.email || currentUser.id}
                    linkedOptions={buildPhaseLinkedOptions({
                      governanceBodies: govBodies,
                      bmsUsers,
                      allAgendas: allAgendaItems,
                    })}
                    phases={["during_meeting"]}
                    renderAction={step => {
                    const route = liveTemplateRoute(step);
                    if (!route) return null;
                    const target = route.target;
                    const permitted = target === "start" ? ctrlStatus === "not-started" && canControlMeeting && !startBusy
                      : target === "end" ? ctrlStatus === "in-progress" && canControlMeeting
                      : hasGrant("mtg_view");
                    return <Button variant="secondary" size="sm" disabled={!permitted} onClick={() => {
                      if (!permitted) return;
                      if (target === "start") void handleStart();
                      else if (target === "end") setClosureOpen(true);
                      else { setPanelTab(target); setPanelOpen(true); }
                    }}>{route.label}</Button>;
                  }} />
                </div>
              )}
              {/* ── AGENDA TAB ───────────────────────────────────────────── */}
              {panelTab === "agenda" && (() => {
                const activeItem = agendaItems[activeIdx];

                // ── Detail view ───────────────────────────────────────────
                if (agendaDetailIdx !== null) {
                  const detailIdx = agendaDetailIdx;
                  const detailItem = agendaItems[detailIdx];
                  const st = agendaStatuses[detailIdx];
                  const isCurrentlyActive = detailIdx === activeIdx && st === "In Discussion";

                  const itemResolvedDocs = resolveLiveMeetingDocumentSnapshots({
                    docLinks: projectedAgendaDocLinks,
                    allDocuments,
                    allVersions: allDocVersions,
                    activeTenantId,
                    authorizedAccess: liveDocsAuthorized,
                    filterAgendaKey: detailItem.key,
                  });

                  const dItemDecisions = decisionItems.filter(d => (d as Decision & { agenda_item?: string }).agenda_item === detailItem.key);
                  const dItemResolutions = resolutionItems.filter(r => (r as Resolution & { source_decision?: string }).source_decision && dItemDecisions.some(d => d.id === (r as Resolution & { source_decision?: string }).source_decision));
                  const dItemActions = actionItems.filter(a => (a as ActionItem & { source_decision?: string }).source_decision && dItemDecisions.some(d => d.id === (a as ActionItem & { source_decision?: string }).source_decision));

                  const dItemMotions = agendaItemMotions.filter(m => m.agendaKey === detailItem.key);
                  const dMForm = agendaMotionForms[detailItem.key] ?? { open: false, text: "", proposedBy: "", secondedBy: "" };
                  const dSetForm = (patch: Partial<typeof dMForm>) =>
                    setAgendaMotionForms(p => ({ ...p, [detailItem.key]: { ...(p[detailItem.key] ?? { open: false, text: "", proposedBy: "", secondedBy: "" }), ...patch } }));

                  const dComments = agendaComments[detailItem.key] ?? [];
                  const dCommentInput = agendaCommentInputs[detailItem.key] ?? "";
                  const dSetCommentInput = (v: string) => setAgendaCommentInputs(p => ({ ...p, [detailItem.key]: v }));
                  const dPostComment = async () => {
                    if (await postAgendaComment(detailItem.key, dCommentInput)) setAgendaCommentInputs(previous => ({ ...previous, [detailItem.key]: previous[detailItem.key] === dCommentInput ? "" : previous[detailItem.key] }));
                  };

                  const purposeColors: Record<string, string> = {
                    "For approval": "#7c3aed", "For discussion": "#0284c7",
                    "For information": "#047857", "For noting": "#64748b", "For review": "#0284c7",
                  };
                  const dStatusColor = (s: string | undefined) =>
                    s === "In Discussion" ? "#3b82f6" : s === "Completed" ? "#22c55e" : s === "Deferred" ? "#f59e0b" : s === "Skipped" ? "#64748b" : "#475569";

                  // ── 5-tab detail layout ────────────────────────────────
                  const adQvKey     = `qv-${detailItem.key}`;
                  const adQvVotes   = agendaMotionVotes[adQvKey] ?? {};
                  const adQvFor     = Object.values(adQvVotes).filter(v => v === "For").length;
                  const adQvAgainst = Object.values(adQvVotes).filter(v => v === "Against").length;
                  const adQvAbstain = Object.values(adQvVotes).filter(v => v === "Abstain").length;
                  const adQvTotal   = adQvFor + adQvAgainst + adQvAbstain;
                  const activityCount = dItemDecisions.length + dItemResolutions.length + dItemActions.length + dItemMotions.length;

                  const DETAIL_TABS = [
                    { id: "info",       label: "Details",    badge: 0 },
                    { id: "activities", label: "Activity",   badge: activityCount },
                    { id: "docs",       label: "Docs",       badge: itemResolvedDocs.length },
                    { id: "comments",   label: "Comments",   badge: dComments.length },
                    { id: "voting",     label: "Voting",     badge: adQvTotal },
                  ] as const;

                  const parentItem = detailItem.parentKey ? agendaItems.find(a => a.key === detailItem.parentKey) : undefined;

                  return (
                    <div style={{ display: "flex", flexDirection: "column", flex: 1, margin: "-0.75rem", minHeight: 0 }}>

                      {/* ── Back header ── */}
                      <div style={{ padding: "0.6rem 0.75rem", borderBottom: "1px solid #334155", display: "flex", alignItems: "center", gap: "0.5rem", background: "#0d1726", flexShrink: 0 }}>
                        <button
                          type="button"
                          onClick={() => { setAgendaDetailIdx(null); setAgendaDetailTab("info"); }}
                          style={{ display: "flex", alignItems: "center", gap: "0.3rem", padding: "0.25rem 0.55rem", borderRadius: "6px", background: "rgba(148,163,184,0.1)", color: "#94a3b8", border: "1px solid #334155", cursor: "pointer", fontSize: "0.7rem", fontWeight: 600 }}
                        >
                          <ArrowLeft size={12} /> Back
                        </button>
                        <span style={{ flex: 1, fontSize: "0.62rem", color: "#475569", textAlign: "center" }}>
                          {detailIdx + 1} of {agendaItems.length}
                          {(detailItem.level ?? 1) > 1 && <span style={{ marginLeft: "0.3rem", color: "#7c3aed" }}>· Sub-item</span>}
                        </span>
                        <span style={{ fontSize: "0.6rem", padding: "0.15rem 0.45rem", borderRadius: "9999px", background: `${dStatusColor(st)}20`, color: dStatusColor(st), fontWeight: 700, border: `1px solid ${dStatusColor(st)}35`, whiteSpace: "nowrap" }}>
                          {st ?? "Not Started"}
                        </span>
                      </div>

                      {/* ── Title strip ── */}
                      <div style={{ padding: "0.7rem 0.85rem 0.6rem", background: "#111827", borderBottom: "1px solid #1e293b", flexShrink: 0 }}>
                        <h3 style={{ margin: "0 0 0.35rem", fontSize: "0.9rem", fontWeight: 700, color: "#f1f5f9", lineHeight: 1.35 }}>{detailItem.title}</h3>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.35rem", alignItems: "center" }}>
                          <span style={{ fontSize: "0.62rem", fontWeight: 700, padding: "0.15rem 0.5rem", borderRadius: "9999px", background: `${purposeColors[detailItem.purpose] ?? "#334155"}25`, color: purposeColors[detailItem.purpose] ?? "#94a3b8", border: `1px solid ${purposeColors[detailItem.purpose] ?? "#334155"}40` }}>
                            {detailItem.purpose}
                          </span>
                          <span style={{ display: "flex", alignItems: "center", gap: "0.2rem", fontSize: "0.62rem", color: "#64748b" }}>
                            <Clock size={9} /> {detailItem.duration}m
                          </span>
                          {detailItem.presenter && <span style={{ fontSize: "0.62rem", color: "#64748b" }}>· {detailItem.presenter}</span>}
                        </div>
                      </div>

                      {/* ── Tab bar ── */}
                      <div style={{ display: "flex", background: "#0d1726", borderBottom: "1px solid #1e293b", flexShrink: 0, overflowX: "auto" }}>
                        {DETAIL_TABS.map(tab => {
                          const isAct = agendaDetailTab === tab.id;
                          return (
                            <button
                              type="button"
                              key={tab.id}
                              onClick={() => setAgendaDetailTab(tab.id)}
                              style={{
                                flex: 1, minWidth: 0, padding: "0.5rem 0.3rem 0.45rem", border: "none", background: "transparent",
                                borderBottom: isAct ? "2px solid var(--color-primary)" : "2px solid transparent",
                                color: isAct ? "#f1f5f9" : "#64748b", cursor: "pointer",
                                fontSize: "0.62rem", fontWeight: isAct ? 700 : 500,
                                display: "flex", flexDirection: "column", alignItems: "center", gap: "0.15rem",
                                transition: "color 0.15s",
                              }}
                            >
                              <span>{tab.label}</span>
                              {tab.badge > 0 && (
                                <span style={{ fontSize: "0.52rem", fontWeight: 700, background: isAct ? "var(--color-primary)" : "#334155", color: isAct ? "var(--color-text-on-primary, #fff)" : "#fff", borderRadius: 9999, padding: "0 4px", minWidth: 14, textAlign: "center", lineHeight: "14px" }}>{tab.badge}</span>
                              )}
                            </button>
                          );
                        })}
                      </div>

                      {/* ── Scrollable tab content ── */}
                      <div style={{ flex: 1, overflowY: "auto", padding: "0.85rem", display: "flex", flexDirection: "column", gap: "0.85rem" }}>

                        {/* INFO TAB — full agenda details */}
                        {agendaDetailTab === "info" && (
                          <>
                            {/* Description */}
                            <div>
                              <p style={{ margin: "0 0 0.4rem", fontSize: "0.68rem", fontWeight: 700, color: "#64748b", letterSpacing: "0.02em" }}>Agenda Details</p>
                              <div style={{ padding: "0.7rem 0.85rem", borderRadius: "8px", background: "#1e293b", border: "1px solid #334155" }}>
                                <p style={{ margin: 0, fontSize: "0.77rem", color: "#94a3b8", lineHeight: 1.8 }}>{getAgendaDescription(detailItem)}</p>
                              </div>
                            </div>

                            {/* Action buttons */}
                            {ctrlStatus === "in-progress" && (
                              <div style={{ display: "flex", flexDirection: "column", gap: "0.4rem" }}>
                                <div style={{ display: "flex", gap: "0.4rem" }}>
                                  <button type="button" onClick={() => { setPresentingAgendaIdx(detailIdx); setViewMode("document"); }} style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", gap: "0.3rem", padding: "0.45rem 0.6rem", borderRadius: "7px", background: "var(--color-primary)", color: "var(--color-text-on-primary, #fff)", border: "none", cursor: "pointer", fontSize: "0.73rem", fontWeight: 600 }}>
                                    ▶ Present
                                  </button>
                                  {!isCurrentlyActive && canRecordMeeting && st !== "Completed" && (
                                    <button type="button" onClick={() => { setActiveIdx(detailIdx); setAgendaStatuses(p => ({ ...p, [detailIdx]: "In Discussion" })); }} style={{ padding: "0.45rem 0.6rem", borderRadius: "7px", background: "#1e293b", color: "#60a5fa", border: "1px solid #334155", cursor: "pointer", fontSize: "0.72rem", fontWeight: 600 }}>
                                      Make Active
                                    </button>
                                  )}
                                </div>
                                {canRecordMeeting && (
                                  <div style={{ display: "flex", gap: "0.4rem" }}>
                                    <button type="button" onClick={() => setAgendaReasonModal({ action: "Defer", idx: detailIdx })} style={{ flex: 1, padding: "0.38rem 0.5rem", borderRadius: "6px", background: "rgba(245,158,11,0.1)", color: "#f59e0b", border: "1px solid rgba(245,158,11,0.25)", cursor: "pointer", fontSize: "0.7rem", fontWeight: 600 }}>Defer</button>
                                    <button type="button" onClick={() => setAgendaReasonModal({ action: "Skip", idx: detailIdx })} style={{ flex: 1, padding: "0.38rem 0.5rem", borderRadius: "6px", background: "rgba(100,116,139,0.08)", color: "#94a3b8", border: "1px solid #334155", cursor: "pointer", fontSize: "0.7rem", fontWeight: 600 }}>Skip</button>
                                  </div>
                                )}
                              </div>
                            )}

                            {/* Discussion Notes (when item is currently active) */}
                            {isCurrentlyActive && (
                              <div>
                                <p style={{ margin: "0 0 0.4rem", fontSize: "0.68rem", fontWeight: 700, color: "#64748b", letterSpacing: "0.02em" }}>Discussion Notes</p>
                                <textarea value={notes[detailIdx] ?? ""} onChange={e => setNotes(p => ({ ...p, [detailIdx]: e.target.value }))} placeholder="Capture discussion notes…" rows={4} style={{ width: "100%", padding: "0.4rem 0.5rem", fontSize: "0.75rem", borderRadius: "6px", border: "1px solid #334155", background: "#0f172a", color: "#f1f5f9", resize: "vertical", fontFamily: "inherit", boxSizing: "border-box" }} />
                              </div>
                            )}
                          </>
                        )}

                        {/* ACTIVITIES TAB — Decisions, Resolutions, Actions, Motions */}
                        {agendaDetailTab === "activities" && (
                          <>
                            <LiveAgendaMotionsSection
                              agendaKey={detailItem.key}
                              motions={dItemMotions}
                              form={dMForm}
                              currentUserName={currentUser.name}
                              motionVotes={agendaMotionVotes}
                              onFormPatch={dSetForm}
                              onSubmitMotion={m => setGuardedAgendaItemMotions(p => [...p, m])}
                              onCastVote={(id, opt) => setGuardedAgendaMotionVotes(p => ({ ...p, [id]: { ...(p[id] ?? {}), [currentUser.name]: opt } }))}
                              headerTitle={
                                <p className="clw-label" style={{ margin: 0, color: "#f59e0b", display: "flex", alignItems: "center", gap: "0.3rem" }}>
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
                                      <button type="button" onClick={() => openResolvedDoc(entry)} style={{ padding: "0.22rem 0.55rem", borderRadius: "5px", background: "rgba(96,165,250,0.12)", color: "#60a5fa", border: "1px solid rgba(96,165,250,0.25)", cursor: "pointer", fontSize: "0.65rem", fontWeight: 600, flexShrink: 0 }}>Open →</button>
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
                            type="button"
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
                            type="button"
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
                          type="button"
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
                              role="button"
                              tabIndex={0}
                              onClick={() => { setAgendaDetailIdx(idx); setAgendaDetailTab("info"); }}
                              onKeyDown={e => {
                                if (e.target !== e.currentTarget) return;
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  setAgendaDetailIdx(idx);
                                  setAgendaDetailTab("info");
                                }
                              }}
                              style={{ padding: "0.6rem 0.65rem", borderRadius: "8px", background: isActive ? "#1e3a5f" : "#1e293b", border: `1px solid ${isActive ? "var(--color-primary)" : isCompleted ? "#22c55e30" : "#334155"}`, cursor: "pointer", display: "flex", alignItems: "center", gap: "0.5rem", transition: "background 0.12s" }}
                            >
                              {/* status dot */}
                              <div style={{ width: 10, height: 10, borderRadius: "50%", background: dotColor, flexShrink: 0, border: `2px solid ${dotColor}` }} aria-hidden="true" />

                              {/* text */}
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <p style={{ margin: 0, fontSize: "0.77rem", fontWeight: isActive ? 700 : 500, color: isCompleted ? "#64748b" : "#f1f5f9", lineHeight: 1.3, textDecoration: isCompleted ? "line-through" : "none", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.title}</p>
                                <p style={{ margin: "0.1rem 0 0", fontSize: "0.62rem", color: "#64748b" }}>{item.duration}m · {item.purpose}</p>
                              </div>

                              {/* Open button */}
                              <button
                                type="button"
                                onClick={e => { e.stopPropagation(); setPresentingAgendaIdx(idx); setViewMode("document"); }}
                                style={{ padding: "0.2rem 0.5rem", borderRadius: "5px", background: "rgba(96,165,250,0.12)", color: "#60a5fa", border: "1px solid rgba(96,165,250,0.25)", cursor: "pointer", fontSize: "0.65rem", fontWeight: 600, flexShrink: 0 }}
                              >
                                Open
                              </button>
                              <ChevronRight size={12} style={{ color: "#475569", flexShrink: 0 }} aria-hidden="true" />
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
                    {ctrlStatus === "in-progress" && canRecordMeeting && agendaItems.length > 0 && (
                      <div style={{ display: "flex", gap: "0.2rem", flexWrap: "wrap" }}>
                        <button type="button" onClick={() => { const prev = activeIdx - 1; if (prev >= 0) { setActiveIdx(prev); if (!agendaStatuses[prev] || agendaStatuses[prev] === "Not Started") setAgendaStatuses(p => ({ ...p, [prev]: "In Discussion" })); } }} disabled={activeIdx === 0} title="Previous item" aria-label="Previous agenda item" style={{ padding: "0.2rem 0.4rem", borderRadius: "4px", background: "#1e293b", color: activeIdx === 0 ? "#334155" : "#94a3b8", border: "1px solid #334155", cursor: activeIdx === 0 ? "not-allowed" : "pointer", fontSize: "0.68rem" }}>◀</button>
                        <button type="button" onClick={() => setAgendaReasonModal({ action: "Defer", idx: activeIdx })} style={{ padding: "0.2rem 0.4rem", borderRadius: "4px", background: "#1e293b", color: "#f59e0b", border: "1px solid #334155", cursor: "pointer", fontSize: "0.68rem" }}>Defer</button>
                        <button type="button" onClick={() => setAgendaReasonModal({ action: "Skip", idx: activeIdx })} style={{ padding: "0.2rem 0.4rem", borderRadius: "4px", background: "#1e293b", color: "#94a3b8", border: "1px solid #334155", cursor: "pointer", fontSize: "0.68rem" }}>Skip</button>
                        <button type="button" onClick={() => completeItem(activeIdx)} style={{ padding: "0.2rem 0.4rem", borderRadius: "4px", background: "var(--color-primary)", color: "var(--color-text-on-primary, #fff)", border: "none", cursor: "pointer", fontSize: "0.68rem", fontWeight: 600 }}>Complete</button>
                        <button type="button" onClick={() => { const next = activeIdx + 1; if (next < agendaItems.length) { if (agendaStatuses[activeIdx] === "In Discussion") setAgendaStatuses(p => ({ ...p, [activeIdx]: "Completed" })); setAgendaStatuses(p => ({ ...p, [next]: "In Discussion" })); setActiveIdx(next); } }} disabled={activeIdx >= agendaItems.length - 1} title="Next item" aria-label="Next agenda item" style={{ padding: "0.2rem 0.4rem", borderRadius: "4px", background: "#1e293b", color: activeIdx >= agendaItems.length - 1 ? "#334155" : "#94a3b8", border: "1px solid #334155", cursor: activeIdx >= agendaItems.length - 1 ? "not-allowed" : "pointer", fontSize: "0.68rem" }}>▶</button>
                      </div>
                    )}
                  </div>

                  {parentItems.length === 0 && (
                    <div style={{ padding: "1.35rem 1rem", textAlign: "center", color: "#94a3b8", fontSize: "0.78rem", background: "#131f33", borderRadius: "10px", border: "1px dashed #334155" }}>
                      <p style={{ margin: "0 0 0.25rem", fontWeight: 600, color: "#cbd5e1" }}>No agendas are linked to this meeting.</p>
                      <p style={{ margin: 0, fontSize: "0.7rem", color: "#64748b" }}>
                        {ctrlStatus === "in-progress" && canCreateTemporaryAgenda
                          ? "Add a temporary agenda below to structure live discussion, votes, and minutes."
                          : "Agenda items linked to this session will appear here automatically."}
                      </p>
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
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                          if (hasChildren) {
                            setAgendaChildListParentIdx(idx);
                          } else {
                            setAgendaDetailIdx(idx);
                            setAgendaDetailTab("info");
                          }
                        }}
                        onKeyDown={e => {
                          if (e.target !== e.currentTarget) return;
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            if (hasChildren) {
                              setAgendaChildListParentIdx(idx);
                            } else {
                              setAgendaDetailIdx(idx);
                              setAgendaDetailTab("info");
                            }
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
                    <button type="button" onClick={() => setTempAgendaOpen(true)} style={{ padding: "0.4rem 0.75rem", borderRadius: "6px", background: "#1e293b", color: "#f59e0b", border: "1px dashed #f59e0b", cursor: "pointer", fontSize: "0.72rem", fontWeight: 600, textAlign: "center" }}>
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
                  activeAgendaKey={activeAgendaKey || undefined}
                  activeAgendaTitle={activeAgendaTitle || undefined}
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

              {/* ── CHAT TAB (SQL-persisted meeting interactions) ─────────── */}
              {panelTab === "chat" && (
                <LiveChatPanel
                  messages={projectedChatMessages}
                  chatInput={chatInput}
                  onInputChange={setChatInput}
                  onSend={() => { void sendChat(); }}
                  chatBusy={chatBusy}
                  isEnded={ctrlStatus === "ended"}
                  activeAgendaKey={activeAgendaKey || undefined}
                  activeAgendaTitle={activeAgendaTitle || undefined}
                  onRefresh={refreshInteractions ? () => { void Promise.resolve(refreshInteractions()).catch(() => undefined); } : undefined}
                />
              )}

              {/* ── PARTICIPANTS TAB (Section 13) ─────────────────────────── */}
              {panelTab === "participants" && (() => {
                const canonicalEntries: PEntry[] = dedupeParticipantLinks(meetingLinks).map(l => {
                  const name = resolveUserDisplayName({
                    userId: l.user_id,
                    bmsUsers,
                    currentUser,
                    participants: allParticipants,
                    fallbackRole: l.participant_type,
                  });
                  return {
                    id: l.user_id,
                    name,
                    role: l.participant_type,
                    category: (l.member_category === "quorum" || l.quorum_eligible) ? "quorum" as const : "general" as const,
                    isRequired: l.is_required,
                    votingEligible: l.voting_eligible,
                    initials: computeSafeInitials(name, l.participant_type),
                  };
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
                        <button type="button" onClick={() => setMotionOpen(true)} style={{ padding: "0.2rem 0.5rem", borderRadius: "4px", background: "#334155", color: "#f1f5f9", border: "none", cursor: "pointer", fontSize: "0.68rem" }}>+ Motion</button>
                        <button
                          type="button"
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
                            <button type="button" onClick={() => { void closeVote(); }} disabled={closingVoteBusy} style={{ padding: "0.2rem 0.5rem", borderRadius: "4px", background: "#14532d", color: "#22c55e", border: "none", cursor: closingVoteBusy ? "wait" : "pointer", fontSize: "0.68rem", fontWeight: 600 }}>{closingVoteBusy ? "Saving vote…" : "Close Vote"}</button>
                            <button type="button" onClick={cancelVote} disabled={closingVoteBusy} style={{ padding: "0.2rem 0.4rem", borderRadius: "4px", background: "#7f1d1d", color: "#ef4444", border: "none", cursor: closingVoteBusy ? "wait" : "pointer", fontSize: "0.68rem" }}>Cancel</button>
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
                                type="button"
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
                                  type="button"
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
                            <button type="button" onClick={() => setActiveVote(v => v ? { ...v, chairmanCastingVote: "For",     votesFor:      v.votesFor + 1     } : v)} style={{ padding: "0.2rem 0.5rem", borderRadius: "4px", background: "#14532d", color: "#22c55e", border: "none", cursor: "pointer", fontSize: "0.68rem" }}>Cast For</button>
                            <button type="button" onClick={() => setActiveVote(v => v ? { ...v, chairmanCastingVote: "Against", votesAgainst:  v.votesAgainst + 1 } : v)} style={{ padding: "0.2rem 0.5rem", borderRadius: "4px", background: "#7f1d1d", color: "#ef4444", border: "none", cursor: "pointer", fontSize: "0.68rem" }}>Cast Against</button>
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
                          <button type="button" onClick={() => setReopenOpen(true)} style={{ padding: "0.2rem 0.4rem", borderRadius: "4px", background: "#334155", color: "#94a3b8", border: "none", cursor: "pointer", fontSize: "0.65rem", display: "flex", alignItems: "center", gap: "0.25rem" }}>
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
                      <p style={{ margin: "0.2rem 0 0", fontSize: "0.68rem", color: "#94a3b8" }}>By {resolvePersonName(m.proposedBy)}{m.secondedBy ? ` · Seconded by ${resolvePersonName(m.secondedBy)}` : ""}</p>
                      <div style={{ display: "flex", gap: "0.35rem", marginTop: "0.5rem", alignItems: "center" }}>
                        {canRecordMeeting && (m.status === "Proposed" || m.status === "Seconded") && !activeVote?.id && (
                          <>
                            {m.status === "Proposed" && (
                              <button type="button" onClick={() => setMotions(prev => prev.map(x => x.id === m.id ? { ...x, status: "Seconded" } : x))} style={{ padding: "0.22rem 0.5rem", borderRadius: "5px", background: "#1e3a5f", color: "#93c5fd", border: "none", cursor: "pointer", fontSize: "0.68rem", fontWeight: 600 }}>Second</button>
                            )}
                            <button type="button" onClick={() => { setSelectedVoteMotionId(m.id); setVoteOpen(true); }} disabled={!canManageVotes} style={{ padding: "0.22rem 0.55rem", borderRadius: "5px", background: "var(--color-primary)", color: "var(--color-text-on-primary, #fff)", border: "none", cursor: canManageVotes ? "pointer" : "not-allowed", fontSize: "0.68rem", fontWeight: 600 }}>Put to Vote</button>
                          </>
                        )}
                        
                        <span style={{ marginLeft: "auto", fontSize: "0.68rem", padding: "0.15rem 0.45rem", borderRadius: "9999px", background: m.status === "Passed" ? "#14532d" : m.status === "Rejected" ? "#7f1d1d" : m.status === "Seconded" ? "#1e3a5f" : "#1e293b", color: m.status === "Passed" ? "#22c55e" : m.status === "Rejected" ? "#ef4444" : m.status === "Seconded" ? "#60a5fa" : "#94a3b8", fontWeight: 700 }}>{m.status}</span>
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
                  activeAgendaKey={activeAgendaKey || undefined}
                  activeAgendaTitle={activeAgendaTitle || undefined}
                  resolveName={resolvePersonName}
                  scopedRounds={scopedOutcomeRounds}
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
                      <button type="button" onClick={() => setMinutesOpen(true)} style={{ padding: "0.2rem 0.5rem", borderRadius: "4px", background: "var(--color-primary)", color: "var(--color-text-on-primary, #fff)", border: "none", cursor: "pointer", fontSize: "0.68rem", fontWeight: 600 }}>Save Draft</button>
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
        </>
      }
      overlays={
        <>
      {/* Persisted participant reactions, refreshed from SQL across clients. */}
      {isOnlineMeeting && recentReactions.length > 0 && phase === "meeting" && (
        <div role="status" aria-live="polite" style={{ position: "fixed", bottom: 140, left: "50%", transform: "translateX(-50%)", zIndex: 100, background: "#1e293b", border: "1px solid #334155", padding: "0.4rem 0.7rem", borderRadius: 12, color: "#f1f5f9", fontSize: "0.8rem" }}>
          {recentReactions.map(e => <span key={e.id} style={{ marginRight: 12 }}>
            {resolvePersonName(String(e.metadata?.sender ?? e.user_id ?? "Participant"))} {e.content}
          </span>)}
        </div>
      )}
      {/* ── REACTIONS ────────────────────────────────────────────────────────── */}
      {reactionsOpen && (
        <div className="convay-live-reactions" role="group" aria-label="Meeting reactions" style={{ position: "fixed", bottom: 80, left: "50%", transform: "translateX(-50%)", display: "flex", gap: "0.5rem", padding: "0.5rem 0.75rem", background: "#1e293b", borderRadius: "9999px", border: "1px solid #334155", zIndex: 100 }}>
          {REACTIONS.map(r => (
            <button type="button" key={r} disabled={signalBusy} onClick={() => {
              if (isOnlineMeeting) void writeLiveSignal("reaction", r);
              else { toast(r); setReactionsOpen(false); }
            }} style={{ fontSize: "1.3rem", background: "none", border: "none", cursor: signalBusy ? "wait" : "pointer" }}>{r}</button>
          ))}
          <button type="button" onClick={() => setReactionsOpen(false)} style={{ background: "none", border: "none", cursor: "pointer", color: "#64748b" }}><X size={14} /></button>
        </div>
      )}

      {/* ── CLOSURE CHECKLIST ────────────────────────────────────────────────── */}
      {closureOpen && (
        <LiveClosureModal
          voteOpen={isAnyVoteOpen}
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
          initialValues={selectedVoteMotionId ? {
            related_motion: selectedVoteMotionId,
            vote_title: motions.find(m => m.id === selectedVoteMotionId)?.title ?? "",
          } : undefined}
          fields={[
            { key: "vote_title", label: "Vote Title", type: "text", required: true, span: true },
            { key: "related_motion", label: "Related Motion", type: "select", options: motionOptions, span: true },
            { key: "vote_type", label: "Voting Method", type: "select", options: ["Open", "Show of Hands", "Secret Ballot"], defaultValue: "Open" },
            { key: "threshold", label: "Threshold", type: "select", options: ["Simple Majority", "Two-Thirds", "Three-Quarters", "Unanimous"], defaultValue: "Simple Majority" },
            { key: "notes", label: "Notes", type: "textarea", span: true, rows: 2 },
          ]}
          onClose={() => { setVoteOpen(false); setSelectedVoteMotionId(""); }}
          onSubmit={values => { setSelectedVoteMotionId(""); handleVoteSubmit(values); }}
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
          const calc = calculateMeetingQuorum({ meetingId: meetingId ?? undefined, boardCommitteeId: govBoardCommitteeId, boardCommitteeName: govBoardCommitteeName, participantLinks: updatedPresQuorum, governanceBodies: govBodies, quorumRules });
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
            <button type="button" onClick={() => setViewerDoc(null)} style={{ background: "none", border: "none", cursor: "pointer", color: "#94a3b8", display: "flex", alignItems: "center", gap: "0.35rem", fontSize: "0.78rem", padding: "0.3rem 0.5rem", borderRadius: "6px" }}>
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
        </>
      }
    />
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
