import React, { useState, type ReactNode } from "react";
import {
  CheckCircle, FileText, Minus, PhoneOff,
  ThumbsDown, ThumbsUp, AlertCircle,
} from "lucide-react";
import type { ActionItem, BoardDocument, Decision, Resolution } from "../../data/boardMeetingData";
import type { DocumentCommentThread } from "../../data/documentWorkspaceData";
import { AppModal } from "../../components/modals/AppModal";
import { EntryForm, type FormField, type EntryFormValue } from "../../components/forms/EntryForm";
import { PrimaryButton } from "../../components/buttons/PrimaryButton";
import { SecondaryButton } from "../../components/buttons/SecondaryButton";
import { Button } from "../../components/buttons/Button";
import { createActionRequestId, stableRecordId } from "../../services/meetings/durableActionRecovery";
import type { LiveResolvedDocumentEntry } from "../return-register/meetingAgendaProjection";

export interface LiveMotionItem {
  id: string;
  title: string;
  proposedBy: string;
  secondedBy: string;
  status: "Proposed" | "Seconded" | "Passed" | "Rejected" | "Withdrawn";
  linkedVoteId?: string;
  agendaKey?: string;
}

export interface MotionFormDraft {
  open: boolean;
  text: string;
  proposedBy: string;
  secondedBy: string;
}

export interface AgendaCommentEntry {
  id: string;
  author: string;
  at: string;
  body: string;
}

export interface AgendaDisplayItem {
  key: string;
  title: string;
  duration: number;
  purpose: string;
  level?: number;
}

type VoteChoice = "For" | "Against" | "Abstain";
const VOTE_OPTIONS: readonly VoteChoice[] = ["For", "Against", "Abstain"];
const voteColor = (opt: VoteChoice) => (opt === "For" ? "#22c55e" : opt === "Against" ? "#ef4444" : "#94a3b8");
const statusColor = (s: string) =>
  s === "Approved" || s === "Adopted" || s === "Completed" ? "#22c55e"
  : s === "Conditional" || s === "Pending Signature" ? "#f59e0b"
  : s === "Rejected" ? "#ef4444"
  : "#94a3b8";

function countVotes(votes: Record<string, VoteChoice>) {
  const vals = Object.values(votes);
  const vFor = vals.filter(v => v === "For").length;
  const vAgainst = vals.filter(v => v === "Against").length;
  const vAbstain = vals.filter(v => v === "Abstain").length;
  return { vFor, vAgainst, vAbstain, total: vFor + vAgainst + vAbstain };
}

function VoteProgressBar({ vFor, vAgainst, vAbstain, height = 4 }: { vFor: number; vAgainst: number; vAbstain: number; height?: number }) {
  return (
    <div style={{ height, borderRadius: 9999, background: "#0f172a", overflow: "hidden", display: "flex" }}>
      {vFor > 0 && <div style={{ flex: vFor, background: "#22c55e", transition: "flex 0.3s" }} />}
      {vAgainst > 0 && <div style={{ flex: vAgainst, background: "#ef4444", transition: "flex 0.3s" }} />}
      {vAbstain > 0 && <div style={{ flex: vAbstain, background: "#475569", transition: "flex 0.3s" }} />}
    </div>
  );
}

// ─── Shared Comments Panel ────────────────────────────────────────────────────

export function LiveAgendaCommentsPanel({
  comments, inputVal, onInputChange, onPost, compact = false,
}: {
  comments: AgendaCommentEntry[];
  inputVal: string;
  onInputChange: (v: string) => void;
  onPost: () => void;
  compact?: boolean;
}) {
  if (compact) {
    return (
      <>
        {comments.length === 0 && <p className="clw-empty-italic">No comments yet.</p>}
        {comments.map(c => (
          <div key={c.id} className="clw-card" style={{ padding: "0.5rem 0.65rem" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.2rem" }}>
              <span style={{ fontSize: "0.7rem", fontWeight: 700, color: "#cbd5e1" }}>{c.author}</span>
              <span style={{ fontSize: "0.6rem", color: "#475569" }}>{new Date(c.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
            </div>
            <p style={{ margin: 0, fontSize: "0.73rem", color: "#94a3b8", lineHeight: 1.55 }}>{c.body}</p>
          </div>
        ))}
        <div style={{ display: "flex", gap: "0.35rem" }}>
          <input
            className="clw-input"
            value={inputVal}
            onChange={e => onInputChange(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") onPost(); }}
            placeholder="Add a comment… (Enter to post)"
            style={{ flex: 1 }}
          />
          <button
            type="button"
            onClick={onPost}
            style={{ padding: "0.35rem 0.6rem", borderRadius: 6, background: "var(--color-primary)", color: "var(--color-text-on-primary, #fff)", border: "none", cursor: "pointer", fontSize: "0.7rem", fontWeight: 600 }}
          >Post</button>
        </div>
      </>
    );
  }

  return (
    <>
      <div style={{ flex: 1, overflowY: "auto", padding: "0.75rem", display: "flex", flexDirection: "column", gap: "0.6rem" }}>
        {comments.length === 0 && <p className="clw-empty-center">No comments yet.</p>}
        {comments.map(c => (
          <div key={c.id} className="clw-card" style={{ padding: "0.6rem 0.75rem" }}>
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "0.25rem" }}>
              <span style={{ fontSize: "0.72rem", fontWeight: 700, color: "#e2e8f0" }}>{c.author}</span>
              <span style={{ fontSize: "0.6rem", color: "#475569" }}>{new Date(c.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
            </div>
            <p style={{ margin: 0, fontSize: "0.75rem", color: "#94a3b8", lineHeight: 1.6 }}>{c.body}</p>
          </div>
        ))}
      </div>
      <div style={{ padding: "0.65rem 0.75rem", borderTop: "1px solid #1e293b", flexShrink: 0 }}>
        <textarea
          className="clw-textarea"
          value={inputVal}
          onChange={e => onInputChange(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); onPost(); } }}
          placeholder="Add a comment…"
          rows={2}
        />
        <button
          type="button"
          onClick={onPost}
          disabled={!inputVal.trim()}
          style={{ marginTop: "0.35rem", width: "100%", padding: "0.3rem", borderRadius: 5, background: inputVal.trim() ? "var(--color-primary)" : "#334155", color: inputVal.trim() ? "var(--color-text-on-primary, #fff)" : "#94a3b8", border: "none", cursor: inputVal.trim() ? "pointer" : "default", fontSize: "0.7rem", fontWeight: 600 }}
        >Post</button>
      </div>
    </>
  );
}

// ─── Shared Motions Panel (Doc Sidebar, Stage Sidebar, Detail Activities) ─────

export function LiveAgendaMotionsSection({
  agendaKey, motions, form, currentUserName, motionVotes, onFormPatch, onSubmitMotion, onCastVote, headerTitle,
}: {
  agendaKey: string;
  motions: LiveMotionItem[];
  form: MotionFormDraft;
  currentUserName: string;
  motionVotes: Record<string, Record<string, VoteChoice>>;
  onFormPatch: (patch: Partial<MotionFormDraft>) => void;
  onSubmitMotion: (m: LiveMotionItem) => void;
  onCastVote: (motionId: string, opt: VoteChoice) => void;
  headerTitle?: ReactNode;
}) {
  const toggleBtn = (
    <button
      type="button"
      onClick={() => onFormPatch({ open: !form.open })}
      style={{ padding: "0.32rem 0.8rem", borderRadius: 6, background: form.open ? "#334155" : "#f59e0b", color: form.open ? "#94a3b8" : "#0f172a", border: form.open ? "1px solid #475569" : "none", cursor: "pointer", fontSize: "0.72rem", fontWeight: 700 }}
    >
      {form.open ? "✕ Cancel" : "+ Raise Motion"}
    </button>
  );

  const formEl = form.open && (
    <div style={{ padding: "0.75rem", borderRadius: 8, background: "#0f172a", border: "1px solid rgba(245,158,11,0.2)", display: "flex", flexDirection: "column", gap: "0.4rem" }}>
      <textarea
        className="clw-textarea"
        value={form.text}
        onChange={e => onFormPatch({ text: e.target.value })}
        placeholder="Motion text: That the Board resolves to…"
        rows={3}
        style={{ background: "#1e293b", resize: "vertical" }}
      />
      <input className="clw-input" value={form.proposedBy} onChange={e => onFormPatch({ proposedBy: e.target.value })} placeholder="Moved by…" style={{ background: "#1e293b" }} />
      <input className="clw-input" value={form.secondedBy} onChange={e => onFormPatch({ secondedBy: e.target.value })} placeholder="Seconded by… (optional)" style={{ background: "#1e293b" }} />
      <button
        type="button"
        onClick={() => {
          if (!form.text.trim()) return;
          onSubmitMotion({
            id: stableRecordId("AIM", agendaKey || "general", createActionRequestId()),
            agendaKey,
            title: form.text.trim(),
            proposedBy: form.proposedBy || currentUserName,
            secondedBy: form.secondedBy,
            status: "Proposed",
          });
          onFormPatch({ open: false, text: "", proposedBy: "", secondedBy: "" });
        }}
        style={{ alignSelf: "flex-end", padding: "0.35rem 1rem", borderRadius: 6, background: "#f59e0b", color: "#0f172a", border: "none", cursor: "pointer", fontSize: "0.75rem", fontWeight: 700 }}
      >Submit Motion</button>
    </div>
  );

  const listEl = (
    <>
      {motions.length === 0 && !form.open && !headerTitle && (
        <p className="clw-empty-center">No motions raised yet.</p>
      )}
      {motions.length === 0 && !form.open && headerTitle && (
        <p className="clw-empty-italic">No motions raised yet.</p>
      )}
      {motions.map(m => {
        const votes = motionVotes[m.id] ?? {};
        const { vFor, vAgainst, vAbstain, total } = countVotes(votes);
        const myV = votes[currentUserName];
        const mOk = m.status === "Proposed" || m.status === "Seconded";
        const sc = m.status === "Passed" ? "#22c55e" : m.status === "Rejected" ? "#ef4444" : m.status === "Withdrawn" ? "#64748b" : "#f59e0b";
        return (
          <div key={m.id} style={{ padding: "0.65rem 0.75rem", borderRadius: 8, background: "#1e293b", border: `1px solid ${sc}28` }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "0.3rem", marginBottom: "0.2rem" }}>
              <p style={{ margin: 0, fontSize: "0.76rem", fontWeight: 600, color: "#e2e8f0", lineHeight: 1.4, flex: 1 }}>{m.title}</p>
              <span style={{ fontSize: "0.58rem", padding: "0.1rem 0.35rem", borderRadius: 9999, background: `${sc}20`, color: sc, fontWeight: 700, flexShrink: 0 }}>{m.status}</span>
            </div>
            <p style={{ margin: "0 0 0.5rem", fontSize: "0.64rem", color: "#64748b" }}>Moved: {m.proposedBy}{m.secondedBy ? ` · Seconded: ${m.secondedBy}` : ""}</p>
            {total > 0 && (
              <div style={{ marginBottom: "0.4rem" }}>
                <div style={{ display: "flex", gap: "0.4rem", marginBottom: "0.15rem" }}>
                  <span style={{ fontSize: "0.6rem", color: "#22c55e", fontWeight: 600 }}>For: {vFor}</span>
                  <span style={{ fontSize: "0.6rem", color: "#ef4444", fontWeight: 600 }}>Against: {vAgainst}</span>
                  <span style={{ fontSize: "0.6rem", color: "#64748b", fontWeight: 600 }}>Abstain: {vAbstain}</span>
                  <span style={{ marginLeft: "auto", fontSize: "0.6rem", color: "#475569" }}>{total} cast</span>
                </div>
                <VoteProgressBar vFor={vFor} vAgainst={vAgainst} vAbstain={vAbstain} />
              </div>
            )}
            <div style={{ display: "flex", gap: "0.3rem", flexWrap: "wrap" }}>
              {VOTE_OPTIONS.map(opt => {
                const col = voteColor(opt);
                const Icon = opt === "For" ? ThumbsUp : opt === "Against" ? ThumbsDown : Minus;
                return (
                  <button
                    type="button"
                    key={opt}
                    disabled={!mOk}
                    onClick={() => onCastVote(m.id, opt)}
                    style={{ display: "flex", alignItems: "center", gap: "0.2rem", padding: "0.25rem 0.55rem", borderRadius: 5, background: myV === opt ? col : `${col}18`, color: myV === opt ? "#fff" : col, border: `1px solid ${myV === opt ? col : `${col}40`}`, cursor: mOk ? "pointer" : "default", fontSize: "0.65rem", fontWeight: 600, opacity: mOk ? 1 : 0.5 }}
                  >
                    <Icon size={10} /> {opt}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </>
  );

  if (headerTitle) {
    return (
      <div>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "0.5rem" }}>
          {headerTitle}
          {toggleBtn}
        </div>
        {formEl && <div style={{ marginBottom: "0.5rem" }}>{formEl}</div>}
        <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}>{listEl}</div>
      </div>
    );
  }

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
      <div style={{ padding: "0.65rem 0.75rem", borderBottom: "1px solid #1e293b", flexShrink: 0, display: "flex", justifyContent: "flex-end" }}>
        {toggleBtn}
      </div>
      <div style={{ flex: 1, overflowY: "auto", padding: "0.75rem", display: "flex", flexDirection: "column", gap: "0.5rem" }}>
        {formEl}
        {listEl}
      </div>
    </div>
  );
}

// ─── Shared Quick Vote Panel (Doc Sidebar, Stage Sidebar, Detail Voting) ──────

export function LiveQuickVotePanel({
  agendaItem, votes, currentUserName, canVote, notInProgress, canRecordMeeting, onCast, showCastButtons = true, showMeta = false, wrapped = true,
}: {
  agendaItem?: AgendaDisplayItem;
  votes: Record<string, VoteChoice>;
  currentUserName: string;
  canVote: boolean;
  notInProgress: boolean;
  canRecordMeeting: boolean;
  onCast: (v: VoteChoice) => void;
  showCastButtons?: boolean;
  showMeta?: boolean;
  wrapped?: boolean;
}) {
  const { vFor, vAgainst, vAbstain, total } = countVotes(votes);
  const myVote = votes[currentUserName];

  const inner = (
    <>
      {agendaItem && (
        <div style={{ padding: "0.5rem 0.65rem", borderRadius: 7, background: showMeta ? "#1e293b" : "#0f172a", border: "1px solid #334155" }}>
          <p className="clw-label" style={{ margin: 0 }}>{(agendaItem.level ?? 1) > 1 ? "Sub-item" : "Agenda Item"}{showCastButtons ? "" : " vote"}</p>
          <p style={{ margin: "0.15rem 0 0", fontSize: "0.76rem", fontWeight: 600, color: "#e2e8f0", lineHeight: 1.4 }}>{agendaItem.title}</p>
          {showMeta && <p style={{ margin: "0.15rem 0 0", fontSize: "0.63rem", color: "#64748b" }}>{agendaItem.purpose} · {agendaItem.duration}m</p>}
        </div>
      )}

      {total > 0 && (
        <div style={{ padding: "0.65rem 0.75rem", borderRadius: 8, background: "#0f172a", border: "1px solid #1e293b" }}>
          <p className="clw-label" style={{ margin: "0 0 0.4rem", color: "#94a3b8" }}>Tally — {total} vote{total !== 1 ? "s" : ""}</p>
          <div style={{ display: "flex", gap: "0.5rem", marginBottom: "0.4rem" }}>
            <span style={{ fontSize: "0.72rem", color: "#22c55e", fontWeight: 700 }}>For: {vFor}</span>
            <span style={{ fontSize: "0.72rem", color: "#ef4444", fontWeight: 700 }}>Against: {vAgainst}</span>
            <span style={{ fontSize: "0.72rem", color: "#94a3b8", fontWeight: 700 }}>Abstain: {vAbstain}</span>
          </div>
          <VoteProgressBar vFor={vFor} vAgainst={vAgainst} vAbstain={vAbstain} height={8} />
        </div>
      )}

      {showCastButtons && (
        <div>
          <p className="clw-label" style={{ margin: "0 0 0.5rem", color: "#94a3b8" }}>Cast Your Vote</p>
          <div style={{ display: "flex", flexDirection: "column", gap: "0.4rem" }}>
            {VOTE_OPTIONS.map(opt => {
              const col = voteColor(opt);
              const Icon = opt === "For" ? ThumbsUp : opt === "Against" ? ThumbsDown : Minus;
              const active = myVote === opt;
              return (
                <button
                  type="button"
                  key={opt}
                  disabled={!canVote}
                  onClick={() => onCast(opt)}
                  style={{
                    display: "flex", alignItems: "center", gap: "0.5rem", padding: "0.6rem 0.85rem", borderRadius: 8,
                    background: active ? col : `${col}12`, color: active ? "#fff" : col,
                    border: `1.5px solid ${active ? col : `${col}35`}`, cursor: canVote ? "pointer" : "not-allowed",
                    fontSize: "0.82rem", fontWeight: 700, opacity: canVote ? 1 : 0.45, transition: "all 0.15s", width: "100%",
                  }}
                >
                  <Icon size={15} />
                  <span style={{ flex: 1, textAlign: "left" }}>{opt}</span>
                  {active && <span style={{ fontSize: "0.65rem", opacity: 0.8 }}>✓ Your vote</span>}
                </button>
              );
            })}
          </div>
          {!canVote && (
            <p style={{ margin: "0.6rem 0 0", fontSize: "0.62rem", color: "#475569", textAlign: "center" }}>
              {notInProgress ? "Meeting not in progress" : "Your role does not permit voting"}
            </p>
          )}
        </div>
      )}

      {canRecordMeeting && total > 0 && (
        <div>
          <p className="clw-label" style={{ margin: "0 0 0.4rem" }}>Individual Votes</p>
          <div style={{ display: "flex", flexDirection: "column", gap: "0.2rem" }}>
            {Object.entries(votes).map(([voter, choice]) => {
              const col = voteColor(choice);
              return (
                <div key={voter} style={{ display: "flex", alignItems: "center", gap: "0.4rem", padding: "0.25rem 0.5rem", borderRadius: 5, background: "#0f172a" }}>
                  <span style={{ flex: 1, fontSize: "0.7rem", color: "#94a3b8", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{voter}</span>
                  <span style={{ fontSize: "0.65rem", fontWeight: 700, color: col, padding: "0.1rem 0.35rem", borderRadius: 4, background: `${col}18` }}>{choice}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </>
  );

  if (!wrapped) return inner;
  return (
    <div style={{ flex: 1, overflowY: "auto", padding: "0.9rem 0.85rem", display: "flex", flexDirection: "column", gap: "0.9rem" }}>
      {inner}
    </div>
  );
}

// ─── Shared Agenda Decisions & Outcomes ───────────────────────────────────────

export function LiveDecisionsOutcomes({
  agendaKey, decisions, resolutions, actions, withTopDivider = true, resolveName,
}: {
  agendaKey: string;
  decisions: Decision[];
  resolutions: Resolution[];
  actions: ActionItem[];
  withTopDivider?: boolean;
  resolveName?: (raw: string) => string;
}) {
  const formatPerson = (raw?: string | null) => {
    if (!raw) return "";
    return resolveName ? resolveName(raw) : raw;
  };
  const pDecisions = decisions.filter(d => (d as Decision & { agenda_item?: string }).agenda_item === agendaKey);
  const pResolutions = resolutions.filter(r => {
    const src = (r as Resolution & { source_decision?: string }).source_decision;
    return src && pDecisions.some(d => d.id === src);
  });
  const pActions = actions.filter(a => {
    const src = (a as ActionItem & { source_decision?: string }).source_decision;
    return src && pDecisions.some(d => d.id === src);
  });
  if (pDecisions.length === 0 && pResolutions.length === 0 && pActions.length === 0) return null;

  return (
    <div style={{ borderTop: withTopDivider ? "1px solid #1e293b" : "none", paddingTop: withTopDivider ? "0.75rem" : 0, display: "flex", flexDirection: "column", gap: "0.4rem" }}>
      <p className="clw-label" style={{ margin: 0, color: "#60a5fa", display: "flex", alignItems: "center", gap: "0.3rem" }}>
        <CheckCircle size={9} /> Decisions & Outcomes
      </p>
      {pDecisions.map(d => {
        const sc = statusColor(d.approval_status);
        return (
          <div key={d.id} style={{ padding: "0.5rem 0.65rem", borderRadius: 7, background: "#1e293b", border: `1px solid ${sc}22` }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: "0.3rem", alignItems: "flex-start" }}>
              <span style={{ fontSize: "0.73rem", color: "#e2e8f0", flex: 1, lineHeight: 1.4 }}>{d.decision_title}</span>
              <span style={{ fontSize: "0.58rem", padding: "0.1rem 0.35rem", borderRadius: 9999, background: `${sc}20`, color: sc, fontWeight: 700, flexShrink: 0 }}>{d.approval_status}</span>
            </div>
            <p style={{ margin: "0.1rem 0 0", fontSize: "0.62rem", color: "#64748b" }}>{d.decision_type}{d.decision_owner ? ` · ${formatPerson(d.decision_owner)}` : ""}</p>
          </div>
        );
      })}
      {pResolutions.map(r => {
        const sc = statusColor(r.approval_status);
        return (
          <div key={r.id} style={{ padding: "0.5rem 0.65rem", borderRadius: 7, background: "#1e293b", border: `1px solid ${sc}22` }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: "0.3rem", alignItems: "flex-start" }}>
              <span style={{ fontSize: "0.73rem", color: "#e2e8f0", flex: 1, lineHeight: 1.4 }}>{r.resolution_title}</span>
              <span style={{ fontSize: "0.58rem", padding: "0.1rem 0.35rem", borderRadius: 9999, background: `${sc}20`, color: sc, fontWeight: 700, flexShrink: 0 }}>{r.approval_status}</span>
            </div>
          </div>
        );
      })}
      {pActions.length > 0 && (
        <div style={{ padding: "0.5rem 0.65rem", borderRadius: 7, background: "#1e293b", border: "1px solid rgba(245,158,11,0.18)" }}>
          <p className="clw-label" style={{ margin: "0 0 0.3rem", color: "#f59e0b" }}>Action Items</p>
          {pActions.map(a => (
            <div key={a.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "0.3rem", marginBottom: "0.2rem" }}>
              <div>
                <p style={{ margin: 0, fontSize: "0.72rem", color: "#e2e8f0" }}>{a.action_title}</p>
                <p style={{ margin: "0.05rem 0 0", fontSize: "0.62rem", color: "#64748b" }}>
                  {[a.assigned_to && `→ ${formatPerson(a.assigned_to)}`, a.due_date && `Due ${a.due_date}`].filter(Boolean).join(" · ")}
                </p>
              </div>
              <span style={{ fontSize: "0.58rem", padding: "0.1rem 0.3rem", borderRadius: 4, background: "rgba(245,158,11,0.15)", color: "#f59e0b", fontWeight: 700, flexShrink: 0 }}>{a.action_status ?? a.implementation_status}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Meeting Documents Tab ────────────────────────────────────────────────────

export function LiveDocumentsTabPanel({
  docs,
  resolvedEntries,
  onOpenDoc,
  onOpenResolvedDoc,
  activeAgendaKey,
  activeAgendaTitle,
}: {
  docs: BoardDocument[];
  resolvedEntries?: LiveResolvedDocumentEntry[];
  onOpenDoc: (doc: BoardDocument) => void;
  onOpenResolvedDoc?: (entry: LiveResolvedDocumentEntry) => void;
  activeAgendaKey?: string;
  activeAgendaTitle?: string;
}) {
  const [scope, setScope] = useState<"all" | "agenda">("all");
  const usingResolved = resolvedEntries !== undefined;
  const effectiveScope = activeAgendaKey ? scope : "all";

  const filteredResolved = usingResolved
    ? (effectiveScope === "agenda" && activeAgendaKey
      ? resolvedEntries.filter(entry => {
          const e = entry as LiveResolvedDocumentEntry & { agendaKey?: string; agendaId?: string; agendaKeys?: string[] };
          return e.agendaKey === activeAgendaKey || e.agendaId === activeAgendaKey || Boolean(e.agendaKeys?.includes(activeAgendaKey));
        })
      : resolvedEntries)
    : [];

  const filteredDocs = !usingResolved
    ? (effectiveScope === "agenda" && activeAgendaKey
      ? docs.filter(doc => {
          const d = doc as BoardDocument & { agenda_item?: string; agenda_id?: string };
          return d.agenda_item === activeAgendaKey || d.agenda_id === activeAgendaKey;
        })
      : docs)
    : [];

  const totalCount = usingResolved ? resolvedEntries.length : docs.length;
  const shownCount = usingResolved ? filteredResolved.length : filteredDocs.length;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.55rem", flexShrink: 0 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.5rem" }}>
        <p className="clw-section-title" style={{ margin: 0 }}>
          Meeting Documents {totalCount > 0 ? `(${totalCount})` : ""}
        </p>
        {activeAgendaKey && totalCount > 0 && (
          <div style={{ display: "inline-flex", background: "#0b1220", border: "1px solid #1e293b", borderRadius: 7, padding: 2 }}>
            {(["all", "agenda"] as const).map(nextScope => (
              <button
                key={nextScope}
                type="button"
                onClick={() => setScope(nextScope)}
                style={{
                  padding: "0.2rem 0.48rem",
                  borderRadius: 5,
                  border: "none",
                  cursor: "pointer",
                  fontSize: "0.66rem",
                  fontWeight: 600,
                  background: effectiveScope === nextScope ? "var(--color-primary)" : "transparent",
                  color: effectiveScope === nextScope ? "var(--color-text-on-primary, #fff)" : "#94a3b8",
                }}
              >
                {nextScope === "all" ? "All" : "Current Agenda"}
              </button>
            ))}
          </div>
        )}
      </div>

      {effectiveScope === "agenda" && activeAgendaTitle && (
        <p style={{ margin: 0, fontSize: "0.68rem", color: "#93c5fd", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          Linked to: {activeAgendaTitle}
        </p>
      )}

      {shownCount === 0 && (
        <div style={{ padding: "1.1rem 0.75rem", textAlign: "center", background: "#111b2e", borderRadius: 8, border: "1px dashed #334155" }}>
          <p style={{ margin: "0 0 0.2rem", fontSize: "0.75rem", fontWeight: 600, color: "#cbd5e1" }}>
            {effectiveScope === "agenda" ? "No documents linked to this agenda item" : "No documents linked yet"}
          </p>
          <p style={{ margin: 0, fontSize: "0.68rem", color: "#64748b" }}>
            {effectiveScope === "agenda"
              ? "Switch to All to inspect documents attached to other agenda items."
              : "Documents attached to this meeting's agendas or board pack will appear here."}
          </p>
        </div>
      )}

      {usingResolved
        ? filteredResolved.map(entry => (
            <div
              key={entry.key}
              className="clw-card"
              data-testid={entry.available ? "live-doc-row-available" : "live-doc-row-unavailable"}
              style={{
                padding: "0.65rem 0.75rem",
                display: "flex",
                alignItems: "center",
                gap: "0.55rem",
                opacity: entry.available ? 1 : 0.85,
              }}
            >
              <div style={{ width: 30, height: 30, borderRadius: 7, background: entry.available ? "rgba(59,130,246,0.12)" : "rgba(245,158,11,0.12)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                <FileText size={14} style={{ color: entry.available ? "#60a5fa" : "#fbbf24" }} />
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <p style={{ margin: 0, fontSize: "0.78rem", fontWeight: 600, color: "#f1f5f9", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {entry.title}
                </p>
                <p style={{ margin: "0.1rem 0 0", fontSize: "0.67rem", color: "#94a3b8" }}>
                  {entry.docType} · v{entry.versionLabel} · {entry.confidentiality}
                </p>
                {!entry.available && entry.unavailableReason && (
                  <p style={{ margin: "0.2rem 0 0", fontSize: "0.65rem", color: "#fbbf24" }}>
                    {entry.unavailableReason}
                  </p>
                )}
              </div>
              {entry.available && entry.doc ? (
                <button
                  type="button"
                  onClick={() => (onOpenResolvedDoc ? onOpenResolvedDoc(entry) : onOpenDoc(entry.doc!))}
                  style={{ minHeight: 32, padding: "0.25rem 0.65rem", borderRadius: 6, background: "var(--color-primary)", color: "var(--color-text-on-primary, #fff)", border: "none", cursor: "pointer", fontSize: "0.7rem", fontWeight: 600, flexShrink: 0 }}
                >
                  Open
                </button>
              ) : (
                <span style={{ fontSize: "0.64rem", padding: "0.2rem 0.5rem", borderRadius: 5, background: "rgba(245,158,11,0.16)", color: "#fbbf24", fontWeight: 700, flexShrink: 0 }}>
                  Unavailable
                </span>
              )}
            </div>
          ))
        : filteredDocs.map(doc => {
            const docName = doc.doc_name ?? doc.file_name ?? doc.id;
            return (
              <div key={doc.id} className="clw-card" style={{ padding: "0.65rem 0.75rem", display: "flex", alignItems: "center", gap: "0.55rem" }}>
                <div style={{ width: 30, height: 30, borderRadius: 7, background: "rgba(59,130,246,0.12)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                  <FileText size={14} style={{ color: "#60a5fa" }} />
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <p style={{ margin: 0, fontSize: "0.78rem", fontWeight: 600, color: "#f1f5f9", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{docName}</p>
                  <p style={{ margin: "0.1rem 0 0", fontSize: "0.67rem", color: "#94a3b8" }}>{doc.doc_type ?? "Document"} · v{doc.version ?? "1.0"} · {doc.confidentiality ?? "Confidential"}</p>
                </div>
                <button type="button" onClick={() => onOpenDoc(doc)} style={{ minHeight: 32, padding: "0.25rem 0.65rem", borderRadius: 6, background: "var(--color-primary)", color: "var(--color-text-on-primary, #fff)", border: "none", cursor: "pointer", fontSize: "0.7rem", fontWeight: 600, flexShrink: 0 }}>Open</button>
              </div>
            );
          })}
    </div>
  );
}

// ─── Meeting Decisions & Actions Tab ──────────────────────────────────────────

export interface ScopedOutcomeVoteRound {
  id: string;
  motionTitle: string;
  state: string;
  outcome?: string | null;
  forCount: number;
  againstCount: number;
  abstainCount: number;
  ballotCount: number;
  agendaItemId?: string | null;
}

type OutcomeCategory = "all" | "decisions" | "resolutions" | "actions" | "votes";

export function LiveDecisionsTabPanel({
  meetingId, quorumMet, canCreate, motions, agendaItemMotions, agendaMotionVotes, agendaItems, voteItems, decisionItems, resolutionItems, actionItems,
  onOpenDecision, onOpenResolution, onOpenAction,
  activeAgendaKey, activeAgendaTitle, resolveName, scopedRounds,
}: {
  meetingId: string;
  quorumMet: boolean;
  canCreate: boolean;
  motions: LiveMotionItem[];
  agendaItemMotions: LiveMotionItem[];
  agendaMotionVotes: Record<string, Record<string, VoteChoice>>;
  agendaItems: AgendaDisplayItem[];
  voteItems: unknown[];
  decisionItems: unknown[];
  resolutionItems: unknown[];
  actionItems: unknown[];
  onOpenDecision: () => void;
  onOpenResolution: () => void;
  onOpenAction: () => void;
  activeAgendaKey?: string;
  activeAgendaTitle?: string;
  resolveName?: (raw: string) => string;
  scopedRounds?: ReadonlyArray<ScopedOutcomeVoteRound>;
}) {
  const [category, setCategory] = useState<OutcomeCategory>("all");
  const [agendaScope, setAgendaScope] = useState<"all" | "agenda">("all");
  const formatPerson = (raw?: string | null) => {
    if (!raw) return "";
    return resolveName ? resolveName(raw) : raw;
  };
  const effectiveScope = activeAgendaKey ? agendaScope : "all";

  const matchesMeeting = (item: unknown) => {
    const r = item as { meeting_id?: string; source_meeting?: string };
    return r.meeting_id === meetingId || r.source_meeting === meetingId;
  };
  const matchesAgenda = (item: unknown) => {
    if (effectiveScope !== "agenda" || !activeAgendaKey) return true;
    const r = item as { agenda_item?: string; agenda_id?: string; agendaKey?: string; agendaItemId?: string | null };
    const key = r.agenda_item ?? r.agenda_id ?? r.agendaKey ?? r.agendaItemId ?? "";
    return key === activeAgendaKey;
  };

  const allMotions = [...agendaItemMotions, ...motions].filter(matchesAgenda);
  const mtgVotes = voteItems.filter(matchesMeeting).filter(matchesAgenda);
  const closedScopedRounds = (scopedRounds ?? [])
    .filter(r => r.state !== "Open")
    .filter(matchesAgenda);
  const mtgDecisions = decisionItems.filter(matchesMeeting).filter(matchesAgenda);
  const mtgResolutions = resolutionItems.filter(matchesMeeting).filter(matchesAgenda);
  const mtgActions = actionItems.filter(matchesMeeting).filter(matchesAgenda);

  const voteAndMotionCount = allMotions.length + mtgVotes.length + closedScopedRounds.length;
  const totalOutcomes = mtgDecisions.length + mtgResolutions.length + mtgActions.length + voteAndMotionCount;

  const badge = (label: string, col: string) => (
    <span style={{ fontSize: "0.62rem", padding: "0.14rem 0.45rem", borderRadius: 9999, background: `${col}22`, color: col, fontWeight: 700, flexShrink: 0 }}>{label}</span>
  );

  const showDecisions = category === "all" || category === "decisions";
  const showResolutions = category === "all" || category === "resolutions";
  const showActions = category === "all" || category === "actions";
  const showVotes = category === "all" || category === "votes";

  const categoryTabs: Array<{ id: OutcomeCategory; label: string; count: number }> = [
    { id: "all", label: "All", count: totalOutcomes },
    { id: "decisions", label: "Decisions", count: mtgDecisions.length },
    { id: "resolutions", label: "Resolutions", count: mtgResolutions.length },
    { id: "actions", label: "Actions", count: mtgActions.length },
    { id: "votes", label: "Motions & Votes", count: voteAndMotionCount },
  ];

  const visibleCount =
    (showDecisions ? mtgDecisions.length : 0) +
    (showResolutions ? mtgResolutions.length : 0) +
    (showActions ? mtgActions.length : 0) +
    (showVotes ? voteAndMotionCount : 0);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.7rem", flexShrink: 0 }}>
      {!quorumMet && (
        <div style={{ padding: "0.55rem 0.75rem", borderRadius: 8, background: "rgba(127,29,29,0.28)", border: "1px solid rgba(239,68,68,0.4)", fontSize: "0.74rem", color: "#fca5a5", lineHeight: 1.45 }}>
          Quorum is not confirmed — formal decisions and resolutions remain blocked until SQL confirms quorum. Action items can still be logged.
        </div>
      )}

      {canCreate && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "0.35rem" }}>
          <button
            type="button"
            onClick={onOpenDecision}
            disabled={!quorumMet}
            style={{
              minHeight: 34, padding: "0.35rem 0.5rem", borderRadius: 7,
              background: quorumMet ? "var(--color-primary)" : "#1e293b",
              color: quorumMet ? "var(--color-text-on-primary, #fff)" : "#64748b",
              border: quorumMet ? "none" : "1px solid #334155",
              cursor: quorumMet ? "pointer" : "not-allowed", fontSize: "0.7rem", fontWeight: 700,
            }}
          >
            + Decision
          </button>
          <button
            type="button"
            onClick={onOpenResolution}
            disabled={!quorumMet}
            style={{
              minHeight: 34, padding: "0.35rem 0.5rem", borderRadius: 7,
              background: quorumMet ? "#1e3a5f" : "#1e293b",
              color: quorumMet ? "#93c5fd" : "#64748b",
              border: `1px solid ${quorumMet ? "rgba(96,165,250,0.35)" : "#334155"}`,
              cursor: quorumMet ? "pointer" : "not-allowed", fontSize: "0.7rem", fontWeight: 700,
            }}
          >
            + Resolution
          </button>
          <button
            type="button"
            onClick={onOpenAction}
            style={{
              minHeight: 34, padding: "0.35rem 0.5rem", borderRadius: 7,
              background: "#1e293b", color: "#e2e8f0",
              border: "1px solid #334155", cursor: "pointer", fontSize: "0.7rem", fontWeight: 700,
            }}
          >
            + Action
          </button>
        </div>
      )}

      {/* Segmented Category Filter + Optional Agenda Scope */}
      <div style={{ display: "flex", flexDirection: "column", gap: "0.4rem" }}>
        <div style={{ display: "flex", gap: "0.25rem", overflowX: "auto", scrollbarWidth: "none", paddingBottom: 2 }}>
          {categoryTabs.map(tab => {
            const active = category === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setCategory(tab.id)}
                style={{
                  flexShrink: 0,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "0.3rem",
                  minHeight: 30,
                  padding: "0.25rem 0.55rem",
                  borderRadius: 7,
                  border: `1px solid ${active ? "var(--color-primary)" : "#26364d"}`,
                  background: active ? "rgba(59,130,246,0.16)" : "#0f172a",
                  color: active ? "#f8fafc" : "#94a3b8",
                  cursor: "pointer",
                  fontSize: "0.68rem",
                  fontWeight: active ? 700 : 600,
                }}
              >
                <span>{tab.label}</span>
                {tab.count > 0 && (
                  <span style={{ fontSize: "0.6rem", fontVariantNumeric: "tabular-nums", padding: "0.05rem 0.3rem", borderRadius: 9999, background: active ? "var(--color-primary)" : "#1e293b", color: active ? "#fff" : "#cbd5e1" }}>
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {activeAgendaKey && (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.4rem" }}>
            <span style={{ fontSize: "0.66rem", color: "#64748b", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {effectiveScope === "agenda" && activeAgendaTitle ? `Scoped: ${activeAgendaTitle}` : "Showing all meeting outcomes"}
            </span>
            <div style={{ display: "inline-flex", background: "#0b1220", border: "1px solid #1e293b", borderRadius: 6, padding: 2, flexShrink: 0 }}>
              {(["all", "agenda"] as const).map(s => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setAgendaScope(s)}
                  style={{
                    padding: "0.14rem 0.42rem", borderRadius: 4, border: "none", cursor: "pointer",
                    fontSize: "0.62rem", fontWeight: 600,
                    background: effectiveScope === s ? "#334155" : "transparent",
                    color: effectiveScope === s ? "#f8fafc" : "#64748b",
                  }}
                >
                  {s === "all" ? "Meeting" : "Agenda"}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {showDecisions && mtgDecisions.length > 0 && (
        <section>
          <p className="clw-label" style={{ margin: "0 0 0.35rem", color: "#94a3b8", fontSize: "0.68rem" }}>Decisions ({mtgDecisions.length})</p>
          <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}>
            {mtgDecisions.map(d => {
              const dd = d as { id: string; decision_text?: string; decision_title?: string; approval_status?: string; decision_type?: string; decision_owner?: string };
              const status = dd.approval_status ?? "Draft";
              const col = statusColor(status === "Confirmed" ? "Approved" : status);
              return (
                <div key={dd.id} className="clw-mini-card" style={{ padding: "0.55rem 0.65rem", marginBottom: 0 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: "0.35rem", alignItems: "flex-start" }}>
                    <span style={{ fontSize: "0.76rem", flex: 1, color: "#f1f5f9", lineHeight: 1.4 }}>{dd.decision_text ?? dd.decision_title ?? "Decision"}</span>
                    {badge(status, col)}
                  </div>
                  {(dd.decision_type || dd.decision_owner) && (
                    <p style={{ margin: "0.2rem 0 0", fontSize: "0.64rem", color: "#64748b" }}>
                      {[dd.decision_type, dd.decision_owner && formatPerson(dd.decision_owner)].filter(Boolean).join(" · ")}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {showResolutions && mtgResolutions.length > 0 && (
        <section>
          <p className="clw-label" style={{ margin: "0 0 0.35rem", color: "#94a3b8", fontSize: "0.68rem" }}>Resolutions ({mtgResolutions.length})</p>
          <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}>
            {mtgResolutions.map(r => {
              const rr = r as { id: string; resolution_text?: string; resolution_title?: string; approval_status?: string };
              const status = rr.approval_status ?? "Draft";
              const col = statusColor(status === "Confirmed" ? "Adopted" : status);
              return (
                <div key={rr.id} className="clw-mini-card" style={{ padding: "0.55rem 0.65rem", marginBottom: 0 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: "0.35rem", alignItems: "flex-start" }}>
                    <span style={{ fontSize: "0.76rem", flex: 1, color: "#f1f5f9", lineHeight: 1.4 }}>{rr.resolution_text ?? rr.resolution_title ?? "Resolution"}</span>
                    {badge(status, col)}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {showActions && mtgActions.length > 0 && (
        <section>
          <p className="clw-label" style={{ margin: "0 0 0.35rem", color: "#94a3b8", fontSize: "0.68rem" }}>Action Items ({mtgActions.length})</p>
          <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}>
            {mtgActions.map(a => {
              const aa = a as { id: string; action_title?: string; action_text?: string; assigned_to?: string; due_date?: string; status?: string; action_status?: string };
              const status = aa.status ?? aa.action_status ?? "Open";
              return (
                <div key={aa.id} className="clw-mini-card" style={{ padding: "0.55rem 0.65rem", marginBottom: 0 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: "0.35rem", alignItems: "flex-start" }}>
                    <span style={{ fontSize: "0.76rem", flex: 1, color: "#f1f5f9", lineHeight: 1.4 }}>{aa.action_title ?? aa.action_text ?? "Action"}</span>
                    {badge(status, status === "Completed" ? "#22c55e" : "#f59e0b")}
                  </div>
                  <p style={{ margin: "0.2rem 0 0", fontSize: "0.64rem", color: "#64748b" }}>
                    {[aa.assigned_to && `→ ${formatPerson(aa.assigned_to)}`, aa.due_date && `Due ${aa.due_date}`].filter(Boolean).join(" · ")}
                  </p>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {showVotes && closedScopedRounds.length > 0 && (
        <section>
          <p className="clw-label" style={{ margin: "0 0 0.35rem", color: "#94a3b8", fontSize: "0.68rem" }}>Authoritative Vote Outcomes ({closedScopedRounds.length})</p>
          <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}>
            {closedScopedRounds.map(round => {
              const outcome = round.outcome || round.state;
              const col = outcome === "Passed" ? "#22c55e" : outcome === "Failed" ? "#ef4444" : outcome === "Tied" ? "#f59e0b" : "#94a3b8";
              return (
                <div key={round.id} className="clw-mini-card" style={{ padding: "0.55rem 0.65rem", marginBottom: 0 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: "0.35rem", alignItems: "flex-start" }}>
                    <span style={{ fontSize: "0.76rem", flex: 1, color: "#f1f5f9", lineHeight: 1.4 }}>{round.motionTitle}</span>
                    {badge(outcome, col)}
                  </div>
                  <div style={{ marginTop: "0.3rem", display: "flex", alignItems: "center", gap: "0.45rem" }}>
                    <div style={{ flex: 1 }}>
                      <VoteProgressBar vFor={round.forCount} vAgainst={round.againstCount} vAbstain={round.abstainCount} />
                    </div>
                    <span style={{ fontSize: "0.63rem", color: "#94a3b8", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
                      {round.forCount}–{round.againstCount}–{round.abstainCount} ({round.ballotCount})
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {showVotes && mtgVotes.length > 0 && (
        <section>
          <p className="clw-label" style={{ margin: "0 0 0.35rem", color: "#94a3b8", fontSize: "0.68rem" }}>Vote Results ({mtgVotes.length})</p>
          <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}>
            {mtgVotes.map(v => {
              const vv = v as { id: string; motion_text?: string; result?: string; votes_for?: number; votes_against?: number; abstentions?: number };
              return (
                <div key={vv.id} className="clw-mini-card" style={{ padding: "0.55rem 0.65rem", marginBottom: 0 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: "0.35rem", alignItems: "flex-start" }}>
                    <span style={{ fontSize: "0.75rem", flex: 1, color: "#f1f5f9" }}>{vv.motion_text ?? "Vote"}</span>
                    {badge(vv.result ?? "Closed", vv.result === "Passed" ? "#22c55e" : vv.result === "Failed" ? "#ef4444" : "#94a3b8")}
                  </div>
                  <p style={{ margin: "0.2rem 0 0", fontSize: "0.64rem", color: "#94a3b8", fontVariantNumeric: "tabular-nums" }}>
                    For {vv.votes_for ?? 0} · Against {vv.votes_against ?? 0} · Abstain {vv.abstentions ?? 0}
                  </p>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {showVotes && allMotions.length > 0 && (
        <section>
          <p className="clw-label" style={{ margin: "0 0 0.35rem", color: "#94a3b8", fontSize: "0.68rem" }}>Motions ({allMotions.length})</p>
          <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}>
            {allMotions.map(m => {
              const { vFor, vAgainst, vAbstain, total } = countVotes(agendaMotionVotes[m.id] ?? {});
              const sc = m.status === "Passed" ? "#22c55e" : m.status === "Rejected" ? "#ef4444" : m.status === "Withdrawn" ? "#64748b" : "#f59e0b";
              const agLabel = m.agendaKey ? agendaItems.find(a => a.key === m.agendaKey)?.title : undefined;
              return (
                <div key={m.id} style={{ padding: "0.55rem 0.65rem", borderRadius: 7, background: "#1e293b", border: `1px solid ${sc}30` }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: "0.35rem", alignItems: "flex-start", marginBottom: "0.18rem" }}>
                    <span style={{ fontSize: "0.75rem", flex: 1, color: "#f1f5f9", lineHeight: 1.4 }}>{m.title}</span>
                    {badge(m.status, sc)}
                  </div>
                  {agLabel && <p style={{ margin: "0 0 0.15rem", fontSize: "0.62rem", color: "#93c5fd" }}>Re: {agLabel}</p>}
                  <p style={{ margin: 0, fontSize: "0.63rem", color: "#94a3b8" }}>
                    Moved: {formatPerson(m.proposedBy)}{m.secondedBy ? ` · Sec: ${formatPerson(m.secondedBy)}` : ""}
                  </p>
                  {total > 0 && (
                    <div style={{ marginTop: "0.3rem", display: "flex", gap: "0.4rem", alignItems: "center" }}>
                      <div style={{ flex: 1 }}><VoteProgressBar vFor={vFor} vAgainst={vAgainst} vAbstain={vAbstain} /></div>
                      <span style={{ fontSize: "0.62rem", color: "#94a3b8", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>{vFor}–{vAgainst}–{vAbstain}</span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {visibleCount === 0 && (
        <div style={{ padding: "1.25rem 0.85rem", textAlign: "center", background: "#111b2e", borderRadius: 8, border: "1px dashed #334155" }}>
          <p style={{ fontSize: "0.78rem", color: "#cbd5e1", margin: "0 0 0.25rem", fontWeight: 600 }}>
            {totalOutcomes === 0 ? "No outcomes recorded yet" : "No matching outcomes in this view"}
          </p>
          <p style={{ fontSize: "0.7rem", color: "#64748b", margin: 0 }}>
            {totalOutcomes === 0
              ? "Decisions, resolutions, motions, and action items created during this meeting will appear here."
              : "Try switching the filter tab or toggling between Meeting and Agenda scope."}
          </p>
        </div>
      )}
    </div>
  );
}

// ─── Closure Checklist Modal ──────────────────────────────────────────────────

export function LiveClosureModal({
  voteOpen, closureChecklist, closureChecked, closureAllChecked, summaryRows,
  onToggleCheck, onContinue, onConfirmEnd,
}: {
  voteOpen: boolean;
  closureChecklist: ReadonlyArray<{ key: string; label: string }>;
  closureChecked: Record<string, boolean>;
  closureAllChecked: boolean;
  summaryRows: Array<{ label: string; value: string }>;
  onToggleCheck: (key: string, checked: boolean) => void;
  onContinue: () => void;
  onConfirmEnd: () => void;
}) {
  return (
    <AppModal open title="End Meeting" onClose={onContinue} footer={
      <div style={{ display: "flex", justifyContent: "space-between", gap: "0.5rem" }}>
        <Button type="button" variant="ghost" size="lg" onClick={onContinue}>Continue Meeting</Button>
        <Button type="button" variant="destructive" size="sm" leadingIcon={PhoneOff}
          disabled={voteOpen || !closureAllChecked}
          title={voteOpen ? "A vote is still open — close it before ending" : !closureAllChecked ? "Complete the checklist" : undefined}
          onClick={onConfirmEnd}>
          End Meeting
        </Button>
      </div>
    }>
      <div style={{ padding: "0.5rem 0" }}>
        {voteOpen && (
          <div style={{ padding: "0.6rem 0.75rem", borderRadius: 6, background: "#7f1d1d22", border: "1px solid #ef444444", marginBottom: "0.75rem", fontSize: "0.78rem", color: "#fca5a5", display: "flex", alignItems: "center", gap: "0.4rem" }}>
            <AlertCircle size={14} /> A vote is still open. Close it before ending the meeting.
          </div>
        )}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.5rem", marginBottom: "0.75rem" }}>
          {summaryRows.map(({ label, value }) => (
            <div key={label} style={{ padding: "0.4rem 0.6rem", borderRadius: 6, background: "var(--muted)", fontSize: "0.75rem" }}>
              <span style={{ color: "var(--muted-foreground)" }}>{label}: </span>
              <span style={{ fontWeight: 600 }}>{value}</span>
            </div>
          ))}
        </div>
        <p style={{ fontSize: "0.82rem", color: "var(--color-text-secondary)", marginBottom: "0.75rem" }}>Confirm all items before ending the meeting.</p>
        <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
          {closureChecklist.map(item => (
            <label key={item.key} style={{ display: "flex", alignItems: "flex-start", gap: "0.75rem", cursor: "pointer", padding: "0.5rem 0.75rem", borderRadius: "var(--radius)", border: `1px solid ${closureChecked[item.key] ? "var(--color-primary)" : "var(--border)"}`, background: closureChecked[item.key] ? "var(--color-primary-50,#eff6ff)" : "var(--background)" }}>
              <input type="checkbox" checked={!!closureChecked[item.key]} onChange={e => onToggleCheck(item.key, e.target.checked)} style={{ marginTop: 2, accentColor: "var(--color-primary)", width: 15, height: 15, flexShrink: 0 }} />
              <span style={{ fontSize: "0.78rem" }}>{item.label}</span>
              {closureChecked[item.key] && <CheckCircle size={13} style={{ color: "var(--color-primary)", marginLeft: "auto", flexShrink: 0 }} />}
            </label>
          ))}
        </div>
        {!closureAllChecked && (
          <p style={{ fontSize: "0.75rem", color: "#b91c1c", marginTop: "0.5rem", display: "flex", alignItems: "center", gap: "0.3rem" }}>
            <AlertCircle size={13} /> {closureChecklist.filter(i => !closureChecked[i.key]).length} item(s) remaining.
          </p>
        )}
      </div>
    </AppModal>
  );
}

// ─── Reusable EntryForm Modal Wrapper ─────────────────────────────────────────

export function LiveEntryModal({
  title, formId, submitLabel, cancelLabel = "Cancel", fields, initialValues, onClose, onSubmit, onValuesSync, banner,
}: {
  title: string;
  formId: string;
  submitLabel: string;
  cancelLabel?: string;
  fields: FormField[];
  initialValues?: Record<string, EntryFormValue>;
  onClose: () => void;
  onSubmit: (values: Record<string, EntryFormValue>) => void | Promise<void>;
  onValuesSync?: (values: Record<string, EntryFormValue>) => void;
  banner?: ReactNode;
}) {
  return (
    <AppModal open title={title} size="lg" onClose={onClose} footer={<><SecondaryButton style={{ marginRight: "auto" }} onClick={onClose}>{cancelLabel}</SecondaryButton><PrimaryButton type="submit" form={formId}>{submitLabel}</PrimaryButton></>}>
      {banner}
      <EntryForm formId={formId} fields={fields} initialValues={initialValues} onClose={onClose} onSubmit={onSubmit} onValuesSync={onValuesSync} submitLabel={submitLabel} />
    </AppModal>
  );
}
