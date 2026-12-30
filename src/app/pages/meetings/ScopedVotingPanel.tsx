import { useState } from "react";
import {
  ThumbsUp,
  ThumbsDown,
  Minus,
  RotateCcw,
  RefreshCw,
  Gavel,
  ShieldCheck,
  AlertCircle,
  Lock,
  Plus,
  CheckCircle,
} from "lucide-react";
import { AppModal } from "../../components/modals/AppModal";
import { EntryForm, type EntryFormValue, type FormField } from "../../components/forms/EntryForm";
import { PrimaryButton } from "../../components/buttons/PrimaryButton";
import { SecondaryButton } from "../../components/buttons/SecondaryButton";
import { MOTION_FORM_FIELDS } from "../boardMeetingFormFields";
import { newVotingRequestId } from "../../services/supabase/regularMeetingVoting";
import type { RegularMeetingVoting } from "./useRegularMeetingVoting";
import type { PolicyView, RoundView } from "../../../../supabase/functions/convay-voting/contract";
import { isRawEntityId } from "./liveMeetingPanelHelpers";

const policyKey = (p: PolicyView) => `${p.policyId}@${p.version}`;
const policyLabel = (p: PolicyView) =>
  `${p.comparison === "gte" ? "At least" : "More than"} ${p.numerator}/${p.denominator} (${p.basis}) · ${p.policyId} v${p.version}`;

function TallyBar({ vFor, vAgainst, vAbstain }: { vFor: number; vAgainst: number; vAbstain: number }) {
  const total = vFor + vAgainst + vAbstain;
  if (total === 0) {
    return <div style={{ height: 6, borderRadius: 9999, background: "#0f172a" }} />;
  }
  return (
    <div style={{ height: 6, borderRadius: 9999, background: "#0f172a", overflow: "hidden", display: "flex" }}>
      {vFor > 0 && <div style={{ flex: vFor, background: "#22c55e" }} />}
      {vAgainst > 0 && <div style={{ flex: vAgainst, background: "#ef4444" }} />}
      {vAbstain > 0 && <div style={{ flex: vAbstain, background: "#64748b" }} />}
    </div>
  );
}

export function ScopedVotingPanel({
  voting,
  agendaId,
  actorId,
  actorName,
  participants,
}: {
  voting: RegularMeetingVoting;
  agendaId: string;
  actorId: string;
  actorName: string;
  participants: { value: string; label: string }[];
}) {
  const [modal, setModal] = useState<"motion" | "vote" | "reopen" | null>(null);
  const [method, setMethod] = useState("");
  const [relatedMotion, setRelatedMotion] = useState("");
  const [reopen, setReopen] = useState<RoundView | null>(null);
  const [reason, setReason] = useState("");

  const ws = voting.workspace;
  const disabled = voting.busy || !!voting.pending;
  const open = ws?.rounds.find((r) => r.state === "Open");
  const closedRounds = ws?.rounds.filter((r) => r.state === "Closed") ?? [];
  const eligible = !!ws?.quorumMet && ws.eligibleAgendaIds.includes(agendaId);

  const resolveName = (id: string | null) => {
    if (!id) return "";
    const match = participants.find((p) => p.value === id)?.label;
    if (match) return match;
    if (id === actorId) return actorName;
    return isRawEntityId(id) ? "Board Member" : id;
  };

  const refresh = () => void voting.refresh();

  const motionSubmit = async (v: Record<string, EntryFormValue>) => {
    if (!eligible || disabled) return;
    if (
      await voting.execute({
        action: "motion",
        agendaId,
        title: String(v.motion_title ?? ""),
        wording: String(v.motion_text ?? ""),
        seconderId: String(v.seconded_by ?? "") || null,
        notes: String(v.notes ?? ""),
        amendments: String(v.amendments ?? ""),
        votingRequired: v.voting_required === true,
        requestId: newVotingRequestId(),
      })
    ) {
      setModal(null);
    }
  };

  const availableMotions =
    ws?.motions.filter((m) => m.votingRequired && !ws.rounds.some((r) => r.motionId === m.motionId)) ?? [];

  const voteSubmit = async (v: Record<string, EntryFormValue>) => {
    const p = ws?.policies.find((pol) => policyKey(pol) === v.threshold && pol.method === v.vote_type);
    const m = availableMotions.find((mot) => mot.motionId === v.related_motion);
    if (!p || !m || disabled || !ws?.canManage || !ws.quorumMet || open) return;
    if (
      await voting.execute({
        action: "open",
        motionId: m.motionId,
        policyId: p.policyId,
        policyVersion: p.version,
        voteTitle: String(v.vote_title ?? ""),
        voteNotes: String(v.notes ?? ""),
        requestId: newVotingRequestId(),
      })
    ) {
      setModal(null);
    }
  };

  const reopenSubmit = async () => {
    if (!reopen || !reason.trim() || disabled) return;
    if (
      await voting.execute({
        action: "reopen",
        motionId: reopen.motionId,
        priorRoundId: reopen.roundId,
        policyId: reopen.policyId,
        policyVersion: reopen.policyVersion,
        reason: reason.trim(),
        voteTitle: reopen.voteTitle,
        voteNotes: reopen.voteNotes,
        requestId: newVotingRequestId(),
      })
    ) {
      setModal(null);
    }
  };

  const motionFields: FormField[] = MOTION_FORM_FIELDS.map((f) =>
    f.key === "proposed_by"
      ? { ...f, type: "text", readOnly: true, defaultValue: actorName }
      : f.key === "seconded_by"
        ? { ...f, type: "select", options: participants.filter((p) => p.value !== actorId) }
        : f,
  );

  const voteFields: FormField[] = [
    { key: "vote_title", label: "Vote Title", type: "text", required: true, span: true },
    {
      key: "related_motion",
      label: "Related Motion",
      type: "select",
      required: true,
      span: true,
      options: availableMotions.map((m) => ({ value: m.motionId, label: m.title })),
      defaultValue: relatedMotion,
    },
    {
      key: "vote_type",
      label: "Voting Method",
      type: "select",
      required: true,
      options: [...new Set(ws?.policies.map((p) => p.method) ?? [])],
    },
    {
      key: "threshold",
      label: "Threshold",
      type: "select",
      required: true,
      options: (ws?.policies ?? [])
        .filter((p) => p.method === method)
        .map((p) => ({ value: policyKey(p), label: policyLabel(p) })),
    },
    { key: "notes", label: "Notes", type: "textarea", span: true, rows: 2 },
  ];

  const canOpenVote = !disabled && !!ws?.canManage && !!ws?.quorumMet && !open && availableMotions.length > 0 && (ws?.policies.length ?? 0) > 0;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.7rem", flexShrink: 0 }}>
      {/* Header & Controls */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "0.4rem" }}>
          <Gavel size={14} style={{ color: "#a78bfa" }} />
          <p style={{ fontSize: "0.8rem", fontWeight: 700, color: "#f1f5f9", margin: 0 }}>Motions &amp; Voting</p>
        </div>
        <button
          type="button"
          onClick={refresh}
          disabled={voting.busy}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "0.3rem",
            padding: "0.28rem 0.55rem",
            borderRadius: "6px",
            background: "#1e293b",
            color: "#cbd5e1",
            border: "1px solid #334155",
            fontSize: "0.7rem",
            fontWeight: 600,
            cursor: voting.busy ? "wait" : "pointer",
            whiteSpace: "nowrap",
          }}
        >
          <RefreshCw size={11} />
          Refresh
        </button>
      </div>

      {/* Error & Pending Retry */}
      {voting.error && (
        <div
          role="alert"
          style={{
            padding: "0.55rem 0.7rem",
            borderRadius: "8px",
            background: "rgba(127, 29, 29, 0.35)",
            border: "1px solid rgba(239, 68, 68, 0.4)",
            display: "flex",
            alignItems: "flex-start",
            gap: "0.45rem",
            color: "#fecaca",
            fontSize: "0.74rem",
            lineHeight: 1.45,
          }}
        >
          <AlertCircle size={14} style={{ color: "#f87171", flexShrink: 0, marginTop: 2 }} />
          <span>{voting.error}</span>
        </div>
      )}

      {voting.pending && (
        <button
          type="button"
          disabled={voting.busy || !ws}
          onClick={async () => {
            if (voting.pending && (await voting.execute(voting.pending))) setModal(null);
          }}
          style={{
            padding: "0.45rem 0.75rem",
            borderRadius: "8px",
            background: "rgba(245, 158, 11, 0.16)",
            border: "1px solid rgba(245, 158, 11, 0.4)",
            color: "#fde68a",
            fontSize: "0.74rem",
            fontWeight: 600,
            cursor: voting.busy || !ws ? "not-allowed" : "pointer",
          }}
        >
          Retry same request
        </button>
      )}

      {!ws ? (
        <div
          role="status"
          style={{
            padding: "1rem 0.85rem",
            borderRadius: "10px",
            background: "#131e31",
            border: "1px dashed #334155",
            fontSize: "0.76rem",
            color: "#94a3b8",
            lineHeight: 1.5,
          }}
        >
          Authoritative voting session unavailable. No local votes will be recorded.
        </div>
      ) : (
        <>
          {/* Governance readiness notices */}
          {!ws.quorumMet && (
            <div
              role="status"
              style={{
                padding: "0.55rem 0.7rem",
                borderRadius: "8px",
                background: "rgba(127, 29, 29, 0.25)",
                border: "1px solid rgba(239, 68, 68, 0.35)",
                fontSize: "0.74rem",
                color: "#fca5a5",
                lineHeight: 1.45,
              }}
            >
              Voting requires server-confirmed quorum and activation.
            </div>
          )}

          {ws.policies.length === 0 && (
            <div
              role="status"
              style={{
                padding: "0.5rem 0.7rem",
                borderRadius: "8px",
                background: "rgba(245, 158, 11, 0.12)",
                border: "1px solid rgba(245, 158, 11, 0.3)",
                fontSize: "0.74rem",
                color: "#fde68a",
              }}
            >
              No approved voting method is configured.
            </div>
          )}

          {/* Action bar */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.45rem" }}>
            <button
              type="button"
              disabled={disabled || !eligible}
              title={
                !ws.quorumMet
                  ? "Quorum must be confirmed before proposing a motion"
                  : !ws.eligibleAgendaIds.includes(agendaId)
                    ? "Select an eligible agenda item to record a motion"
                    : "Record a formal motion"
              }
              onClick={() => setModal("motion")}
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "0.35rem",
                padding: "0.48rem 0.65rem",
                borderRadius: "8px",
                background: !disabled && eligible ? "#1e293b" : "#151f30",
                color: !disabled && eligible ? "#f1f5f9" : "#64748b",
                border: `1px solid ${!disabled && eligible ? "#475569" : "#263449"}`,
                fontSize: "0.75rem",
                fontWeight: 600,
                cursor: !disabled && eligible ? "pointer" : "not-allowed",
                whiteSpace: "nowrap",
              }}
            >
              <Plus size={13} />
              Motion
            </button>

            <button
              type="button"
              disabled={!canOpenVote}
              title={
                !ws.canManage
                  ? "Voting management permission required"
                  : !ws.quorumMet
                    ? "Server-confirmed quorum required"
                    : open
                      ? "Close the active vote round first"
                      : availableMotions.length === 0
                        ? "Record a motion requiring a vote first"
                        : "Open a formal vote round"
              }
              onClick={() => {
                setRelatedMotion("");
                setMethod("");
                setModal("vote");
              }}
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "0.35rem",
                padding: "0.48rem 0.65rem",
                borderRadius: "8px",
                background: canOpenVote ? "var(--color-primary)" : "#151f30",
                color: canOpenVote ? "var(--color-text-on-primary, #fff)" : "#64748b",
                border: canOpenVote ? "none" : "1px solid #263449",
                fontSize: "0.75rem",
                fontWeight: 600,
                cursor: canOpenVote ? "pointer" : "not-allowed",
                whiteSpace: "nowrap",
              }}
            >
              <Gavel size={13} />
              Open Vote
            </button>
          </div>

          {/* Active Vote Spotlight */}
          {open && (
            <div
              style={{
                padding: "0.85rem",
                borderRadius: "10px",
                background: "linear-gradient(180deg, rgba(124, 58, 237, 0.14) 0%, #171d32 100%)",
                border: "1px solid rgba(167, 139, 250, 0.42)",
                display: "flex",
                flexDirection: "column",
                gap: "0.65rem",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "0.5rem" }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "0.35rem" }}>
                    <span
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: "50%",
                        background: "#a78bfa",
                        display: "inline-block",
                        flexShrink: 0,
                      }}
                    />
                    <p style={{ margin: 0, fontWeight: 700, fontSize: "0.76rem", color: "#c4b5fd" }}>
                      Vote in Progress
                    </p>
                  </div>
                  <p style={{ margin: "0.3rem 0 0", fontSize: "0.84rem", fontWeight: 700, color: "#f8fafc", lineHeight: 1.35 }}>
                    {open.voteTitle ?? ws.motions.find((m) => m.motionId === open.motionId)?.title}
                  </p>
                  <p style={{ margin: "0.2rem 0 0", fontSize: "0.7rem", color: "#94a3b8" }}>
                    {open.method} · {open.policyId} v{open.policyVersion}
                  </p>
                </div>

                {ws.canManage && (
                  <div style={{ display: "flex", gap: "0.35rem", flexShrink: 0 }}>
                    <button
                      type="button"
                      disabled={disabled || !ws.quorumMet}
                      onClick={() =>
                        void voting.execute({ action: "close", roundId: open.roundId, requestId: newVotingRequestId() })
                      }
                      style={{
                        padding: "0.35rem 0.65rem",
                        borderRadius: "6px",
                        background: "#15803d",
                        color: "#f0fdf4",
                        border: "none",
                        fontSize: "0.72rem",
                        fontWeight: 600,
                        cursor: disabled || !ws.quorumMet ? "not-allowed" : "pointer",
                        opacity: disabled || !ws.quorumMet ? 0.55 : 1,
                        whiteSpace: "nowrap",
                      }}
                    >
                      Close Vote
                    </button>
                    <button
                      type="button"
                      disabled
                      title="Cancellation policy is not approved"
                      style={{
                        padding: "0.35rem 0.5rem",
                        borderRadius: "6px",
                        background: "#1e293b",
                        color: "#64748b",
                        border: "1px solid #334155",
                        fontSize: "0.7rem",
                        fontWeight: 600,
                        cursor: "not-allowed",
                        whiteSpace: "nowrap",
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>

              {/* Tally */}
              {open.for !== undefined && (
                <div style={{ display: "flex", flexDirection: "column", gap: "0.45rem" }}>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "0.4rem" }}>
                    {(
                      [
                        ["For", open.for ?? 0, "#22c55e"],
                        ["Against", open.against ?? 0, "#ef4444"],
                        ["Abstain", open.abstain ?? 0, "#94a3b8"],
                      ] as const
                    ).map(([label, count, color]) => (
                      <div
                        key={label}
                        style={{
                          padding: "0.4rem 0.3rem",
                          textAlign: "center",
                          borderRadius: "8px",
                          background: "#0f172a",
                          border: `1px solid ${color}33`,
                        }}
                      >
                        <div style={{ fontSize: "1.05rem", fontWeight: 700, color, fontVariantNumeric: "tabular-nums" }}>
                          {count}
                        </div>
                        <div style={{ fontSize: "0.66rem", color: "#94a3b8" }}>{label}</div>
                      </div>
                    ))}
                  </div>
                  <TallyBar vFor={open.for ?? 0} vAgainst={open.against ?? 0} vAbstain={open.abstain ?? 0} />
                </div>
              )}

              {open.method === "Secret Ballot" && (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "0.4rem",
                    padding: "0.45rem 0.6rem",
                    borderRadius: "7px",
                    background: "#0f172a",
                    border: "1px solid #334155",
                    fontSize: "0.72rem",
                    color: "#cbd5e1",
                  }}
                >
                  <Lock size={12} style={{ color: "#a78bfa", flexShrink: 0 }} />
                  <span>Secret ballot — individual choices and live totals are sealed.</span>
                </div>
              )}

              {/* Cast ballot controls */}
              {open.myRecorded ? (
                <div
                  role="status"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "0.4rem",
                    padding: "0.48rem 0.65rem",
                    borderRadius: "8px",
                    background: "rgba(34, 197, 94, 0.14)",
                    border: "1px solid rgba(34, 197, 94, 0.35)",
                    color: "#86efac",
                    fontSize: "0.75rem",
                    fontWeight: 600,
                  }}
                >
                  <ShieldCheck size={14} />
                  <span>Your ballot is recorded.</span>
                </div>
              ) : (
                <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "0.4rem" }}>
                  {(["For", "Against", "Abstain"] as const).map((choice) => {
                    const accent = choice === "For" ? "#22c55e" : choice === "Against" ? "#ef4444" : "#94a3b8";
                    return (
                      <button
                        type="button"
                        key={choice}
                        disabled={disabled || !open.canCast}
                        onClick={() =>
                          void voting.execute({
                            action: "cast",
                            roundId: open.roundId,
                            choice,
                            requestId: newVotingRequestId(),
                          })
                        }
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          gap: "0.3rem",
                          padding: "0.52rem 0.4rem",
                          borderRadius: "8px",
                          background: disabled || !open.canCast ? "#1e293b" : `${accent}18`,
                          border: `1px solid ${disabled || !open.canCast ? "#334155" : `${accent}55`}`,
                          color: disabled || !open.canCast ? "#64748b" : accent,
                          fontSize: "0.75rem",
                          fontWeight: 700,
                          cursor: disabled || !open.canCast ? "not-allowed" : "pointer",
                        }}
                      >
                        {choice === "For" ? (
                          <ThumbsUp size={12} />
                        ) : choice === "Against" ? (
                          <ThumbsDown size={12} />
                        ) : (
                          <Minus size={12} />
                        )}
                        {choice}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Individual recorded ballots (Open method only) */}
              {open.method === "Open" && open.ballots && open.ballots.length > 0 && (
                <div
                  style={{
                    borderTop: "1px solid rgba(148, 163, 184, 0.16)",
                    paddingTop: "0.55rem",
                    display: "flex",
                    flexDirection: "column",
                    gap: "0.3rem",
                  }}
                >
                  <p style={{ margin: 0, fontSize: "0.68rem", fontWeight: 700, color: "#94a3b8" }}>
                    Individual votes ({open.ballots.length})
                  </p>
                  {open.ballots.map((b) => {
                    const col = b.choice === "For" ? "#22c55e" : b.choice === "Against" ? "#ef4444" : "#94a3b8";
                    return (
                      <div
                        key={b.voter}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          padding: "0.28rem 0.5rem",
                          borderRadius: "6px",
                          background: "#0f172a",
                          fontSize: "0.73rem",
                        }}
                      >
                        <span style={{ color: "#e2e8f0", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {resolveName(b.voter)}
                        </span>
                        <span style={{ color: col, fontWeight: 700, fontSize: "0.7rem", flexShrink: 0 }}>
                          {b.choice}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Tie notice */}
              {open.method === "Open" && open.for !== undefined && open.for > 0 && open.for === open.against && (
                <button
                  type="button"
                  disabled
                  title="No approved casting-vote policy"
                  style={{
                    padding: "0.4rem 0.6rem",
                    borderRadius: "7px",
                    background: "#1e293b",
                    color: "#94a3b8",
                    border: "1px solid #334155",
                    fontSize: "0.72rem",
                    fontWeight: 600,
                    cursor: "not-allowed",
                  }}
                >
                  Chairperson casting vote (policy not configured)
                </button>
              )}
            </div>
          )}

          {/* Closed Rounds */}
          {closedRounds.length > 0 && (
            <section style={{ display: "flex", flexDirection: "column", gap: "0.45rem" }}>
              <p style={{ margin: 0, fontSize: "0.7rem", fontWeight: 700, color: "#94a3b8" }}>
                Closed Vote Rounds ({closedRounds.length})
              </p>
              {closedRounds.map((r) => {
                const passed = r.outcome === "Passed";
                const accent = passed ? "#22c55e" : "#ef4444";
                const canReopen =
                  ws.canManage &&
                  !disabled &&
                  !open &&
                  r.reopenAllowed &&
                  ws.quorumMet &&
                  !ws.rounds.some((x) => x.priorRound === r.roundId);
                return (
                  <div
                    key={r.roundId}
                    style={{
                      padding: "0.7rem 0.75rem",
                      borderRadius: "9px",
                      background: "#1e293b",
                      border: `1px solid ${accent}40`,
                      display: "flex",
                      flexDirection: "column",
                      gap: "0.4rem",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "0.4rem" }}>
                      <div style={{ minWidth: 0 }}>
                        <p style={{ margin: 0, fontSize: "0.74rem", fontWeight: 700, color: accent }}>
                          Vote {r.outcome} · Round {r.round}
                        </p>
                        <p style={{ margin: "0.18rem 0 0", fontSize: "0.78rem", fontWeight: 600, color: "#f1f5f9" }}>
                          {r.voteTitle ?? ws.motions.find((m) => m.motionId === r.motionId)?.title}
                        </p>
                      </div>
                      {ws.canManage && (
                        <button
                          type="button"
                          disabled={!canReopen}
                          onClick={() => {
                            setReopen(r);
                            setReason("");
                            setModal("reopen");
                          }}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "0.25rem",
                            padding: "0.25rem 0.5rem",
                            borderRadius: "6px",
                            background: canReopen ? "#334155" : "#151f30",
                            color: canReopen ? "#e2e8f0" : "#475569",
                            border: "1px solid #334155",
                            fontSize: "0.68rem",
                            fontWeight: 600,
                            cursor: canReopen ? "pointer" : "not-allowed",
                            flexShrink: 0,
                          }}
                        >
                          <RotateCcw size={10} />
                          Reopen
                        </button>
                      )}
                    </div>
                    <p style={{ margin: 0, fontSize: "0.7rem", color: "#94a3b8", fontVariantNumeric: "tabular-nums" }}>
                      For: {r.for ?? 0} · Against: {r.against ?? 0} · Abstain: {r.abstain ?? 0}
                    </p>
                    <TallyBar vFor={r.for ?? 0} vAgainst={r.against ?? 0} vAbstain={r.abstain ?? 0} />
                    {r.reopenReason && (
                      <p style={{ margin: 0, fontSize: "0.68rem", color: "#cbd5e1" }}>Reopened: {r.reopenReason}</p>
                    )}
                  </div>
                );
              })}
            </section>
          )}

          {/* Motions List */}
          <section style={{ display: "flex", flexDirection: "column", gap: "0.45rem" }}>
            <p style={{ margin: 0, fontSize: "0.7rem", fontWeight: 700, color: "#94a3b8" }}>
              Motions ({ws.motions.length})
            </p>
            {ws.motions.length === 0 ? (
              <div
                style={{
                  padding: "1.1rem 0.85rem",
                  textAlign: "center",
                  borderRadius: "9px",
                  background: "#131e31",
                  border: "1px dashed #2d3e56",
                  fontSize: "0.75rem",
                  color: "#94a3b8",
                }}
              >
                No motions recorded yet.
              </div>
            ) : (
              ws.motions.map((m) => {
                const linkedRound = ws.rounds.find((r) => r.motionId === m.motionId);
                const canPutToVote = !disabled && m.votingRequired && !open && ws.quorumMet && ws.policies.length > 0;
                return (
                  <div
                    key={m.motionId}
                    style={{
                      padding: "0.7rem 0.75rem",
                      borderRadius: "9px",
                      background: "#1e293b",
                      border: "1px solid #334155",
                      display: "flex",
                      flexDirection: "column",
                      gap: "0.3rem",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "0.4rem" }}>
                      <p style={{ fontSize: "0.8rem", fontWeight: 700, margin: 0, color: "#f8fafc", lineHeight: 1.35 }}>
                        {m.title}
                      </p>
                      <span
                        style={{
                          fontSize: "0.66rem",
                          fontWeight: 600,
                          color: linkedRound
                            ? linkedRound.outcome === "Passed"
                              ? "#22c55e"
                              : linkedRound.state === "Open"
                                ? "#a78bfa"
                                : "#ef4444"
                            : m.votingRequired
                              ? "#93c5fd"
                              : "#94a3b8",
                          whiteSpace: "nowrap",
                          flexShrink: 0,
                        }}
                      >
                        {linkedRound
                          ? linkedRound.state === "Open"
                            ? "Voting Open"
                            : linkedRound.outcome ?? "Closed"
                          : m.votingRequired
                            ? "Voting required"
                            : "Voting not required"}
                      </span>
                    </div>

                    {m.wording && (
                      <p style={{ margin: 0, fontSize: "0.74rem", color: "#cbd5e1", lineHeight: 1.45 }}>{m.wording}</p>
                    )}

                    <p style={{ margin: 0, fontSize: "0.7rem", color: "#94a3b8" }}>
                      By {resolveName(m.proposerId)}
                      {m.seconderId ? ` · Seconded by ${resolveName(m.seconderId)}` : ""}
                    </p>

                    {m.amendments && (
                      <p style={{ margin: 0, fontSize: "0.7rem", color: "#cbd5e1" }}>Amendments: {m.amendments}</p>
                    )}
                    {m.notes && <p style={{ margin: 0, fontSize: "0.7rem", color: "#94a3b8" }}>{m.notes}</p>}

                    {ws.canManage && !linkedRound && (
                      <div style={{ display: "flex", gap: "0.4rem", marginTop: "0.25rem" }}>
                        <button
                          type="button"
                          disabled
                          title="Seconding is captured on the authoritative motion"
                          style={{
                            padding: "0.28rem 0.55rem",
                            borderRadius: "6px",
                            background: "#151f30",
                            color: "#64748b",
                            border: "1px solid #263449",
                            fontSize: "0.7rem",
                            fontWeight: 600,
                            cursor: "not-allowed",
                          }}
                        >
                          Second
                        </button>
                        <button
                          type="button"
                          disabled={!canPutToVote}
                          onClick={() => {
                            setRelatedMotion(m.motionId);
                            setMethod("");
                            setModal("vote");
                          }}
                          style={{
                            padding: "0.28rem 0.65rem",
                            borderRadius: "6px",
                            background: canPutToVote ? "var(--color-primary)" : "#151f30",
                            color: canPutToVote ? "var(--color-text-on-primary, #fff)" : "#64748b",
                            border: canPutToVote ? "none" : "1px solid #263449",
                            fontSize: "0.7rem",
                            fontWeight: 600,
                            cursor: canPutToVote ? "pointer" : "not-allowed",
                          }}
                        >
                          Put to Vote
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </section>
        </>
      )}

      {/* Modals */}
      {modal === "motion" && (
        <AppModal
          open
          title="Add Motion"
          size="lg"
          onClose={() => {
            if (!disabled) setModal(null);
          }}
          footer={
            <>
              {voting.pending && (
                <PrimaryButton
                  disabled={voting.busy || !ws}
                  onClick={async () => {
                    if (voting.pending && (await voting.execute(voting.pending))) setModal(null);
                  }}
                >
                  Retry same request
                </PrimaryButton>
              )}
              <SecondaryButton onClick={() => setModal(null)} disabled={disabled}>
                Cancel
              </SecondaryButton>
              <PrimaryButton type="submit" form="scoped-motion-form" disabled={disabled || !eligible}>
                Record Motion
              </PrimaryButton>
            </>
          }
        >
          <EntryForm
            formId="scoped-motion-form"
            fields={motionFields}
            closeOnSubmit={false}
            onClose={() => setModal(null)}
            onSubmit={motionSubmit}
          />
        </AppModal>
      )}

      {modal === "vote" && (
        <AppModal
          open
          title="Open Vote"
          size="lg"
          onClose={() => {
            if (!disabled) setModal(null);
          }}
          footer={
            <>
              {voting.pending && (
                <PrimaryButton
                  disabled={voting.busy || !ws}
                  onClick={async () => {
                    if (voting.pending && (await voting.execute(voting.pending))) setModal(null);
                  }}
                >
                  Retry same request
                </PrimaryButton>
              )}
              <SecondaryButton onClick={() => setModal(null)} disabled={disabled}>
                Cancel
              </SecondaryButton>
              <PrimaryButton type="submit" form="scoped-vote-form" disabled={disabled || !ws?.quorumMet}>
                Open Vote
              </PrimaryButton>
            </>
          }
        >
          <EntryForm
            formId="scoped-vote-form"
            fields={voteFields}
            closeOnSubmit={false}
            onClose={() => setModal(null)}
            onValuesSync={(v) => setMethod(String(v.vote_type ?? ""))}
            onSubmit={voteSubmit}
          />
        </AppModal>
      )}

      {modal === "reopen" && (
        <AppModal
          open
          title="Reopen Vote"
          size="sm"
          onClose={() => {
            if (!disabled) setModal(null);
          }}
          footer={
            <>
              {voting.pending && (
                <PrimaryButton
                  disabled={voting.busy || !ws}
                  onClick={async () => {
                    if (voting.pending && (await voting.execute(voting.pending))) setModal(null);
                  }}
                >
                  Retry same request
                </PrimaryButton>
              )}
              <SecondaryButton onClick={() => setModal(null)} disabled={disabled}>
                Cancel
              </SecondaryButton>
              <PrimaryButton disabled={disabled || !reason.trim()} onClick={() => void reopenSubmit()}>
                Reopen Vote
              </PrimaryButton>
            </>
          }
        >
          <label htmlFor="scoped-reopen-reason" style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, marginBottom: "0.35rem" }}>
            Reason
          </label>
          <textarea
            id="scoped-reopen-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Provide reason for reopening this vote round…"
            style={{
              width: "100%",
              minHeight: 84,
              padding: "0.5rem 0.65rem",
              background: "var(--background)",
              color: "var(--foreground)",
              border: "1px solid var(--border)",
              borderRadius: "var(--radius)",
              fontFamily: "inherit",
              fontSize: "0.85rem",
              boxSizing: "border-box",
            }}
          />
        </AppModal>
      )}
    </div>
  );
}
