import React, { useMemo, useState } from "react";
import { ArrowRight, Clock, GitCompare, History, Lock } from "lucide-react";
import type {
  AgendaDocumentLink,
  AgendaSubmission,
  BoardDocument,
  DocumentVersion,
} from "../../../data/boardMeetingData";
import { formatAgendaHistoryTimestamp } from "../../../pages/register-stock/agendaHistoryPresentation";
import { StatusBadge } from "../../badges/StatusBadge";
import { AgendaDocumentRenderer } from "./AgendaDocumentRenderer";
import { validateHistoricalSnapshotIntegrity } from "./agendaLifecycleIntegration";
import { buildFrozenAgendaSnapshot, diffAgendaSnapshots } from "./agendaVersionDiff";
import {
  createDefaultStudioMetadata,
  type AgendaRecipient,
  type AgendaStudioMetadata,
  type AgendaVersionSnapshot,
} from "./agendaStudioTypes";
import { AGENDA_STUDIO_COPY, type AgendaUiLocale } from "./agendaLocalization";
import { frozenAgendaSubmissionDate, projectAgendaReviewAttachments, reviewAttachmentProjections } from "./agendaReviewPresentation";
import "./agendaReviewPresentation.css";

export interface AgendaVersionsViewProps {
  root: AgendaSubmission;
  allAgendas: readonly AgendaSubmission[];
  docLinks: readonly AgendaDocumentLink[];
  documents: readonly BoardDocument[];
  versions: readonly DocumentVersion[];
  studioMeta: AgendaStudioMetadata;
  locale?: AgendaUiLocale;
  canViewSnapshotVersion?: (versionNumber: number) => boolean;
  onFetchExactHistoricalSnapshot?: (
    versionNumber: number,
  ) => Promise<
    | { ok: true; snapshot: AgendaVersionSnapshot; readOnly: true }
    | { ok: false; error: string }
  >;
  resolveUserName: (id: string) => string;
}

function hydrateSnapshotSubmission(raw: Record<string, unknown>): AgendaSubmission {
  return raw as unknown as AgendaSubmission;
}

export function AgendaVersionsView({
  root,
  allAgendas,
  docLinks,
  documents,
  versions,
  studioMeta,
  locale = "en",
  canViewSnapshotVersion,
  onFetchExactHistoricalSnapshot,
  resolveUserName,
}: AgendaVersionsViewProps) {
  const reviewCopy = AGENDA_STUDIO_COPY[locale].review;
  const [serverSnapshotsByVersion, setServerSnapshotsByVersion] = useState<
    Record<number, AgendaVersionSnapshot>
  >({});
  const [loadingVersionNo, setLoadingVersionNo] = useState<number | null>(null);
  const [serverReadError, setServerReadError] = useState<string | null>(null);
  const fetchEpochRef = React.useRef(0);

  React.useEffect(() => {
    fetchEpochRef.current += 1;
    setServerSnapshotsByVersion({});
    setLoadingVersionNo(null);
    setServerReadError(null);
  }, [root.id]);

  const workingSnapshot = useMemo<AgendaVersionSnapshot>(
    () =>
      buildFrozenAgendaSnapshot({
        parent: root,
        allAgendas,
        docLinks,
        studio: studioMeta,
        actorName: root.submitted_by || "Maker",
        at: root.updated_at || root.created_at || new Date().toISOString(),
        status: root.approval_status || "Draft",
      }),
    [root, allAgendas, docLinks, studioMeta],
  );

  const versionChoices = useMemo(() => {
    const visibleSnaps = [...studioMeta.snapshots]
      .sort((a, b) => a.version_number - b.version_number)
      .filter((s) =>
        canViewSnapshotVersion ? canViewSnapshotVersion(s.version_number) : true,
      );

    const hasCurrentSnap = studioMeta.snapshots.some(
      (s) => s.version_number === studioMeta.business_version,
    );
    const isEditableDraft = ["Draft", "Incomplete", "Reopened", "Revision Requested"].includes(
      root.approval_status || "Draft",
    );

    const list: Array<{ id: string; label: string; badge?: string; snapshot: AgendaVersionSnapshot }> = visibleSnaps.map((s) => {
      const serverSnap = serverSnapshotsByVersion[s.version_number] ?? s;
      return {
        id: `v${s.version_number}`,
        label: `v${s.version_number}${studioMeta.approved_version === s.version_number ? " (Approved)" : ""}`,
        badge: serverSnap.approval_status,
        snapshot: serverSnap,
      };
    });

    if (
      isEditableDraft &&
      !hasCurrentSnap &&
      (!canViewSnapshotVersion || canViewSnapshotVersion(studioMeta.business_version))
    ) {
      list.push({
        id: `draft-v${studioMeta.business_version}`,
        label: `v${studioMeta.business_version} (Working Draft)`,
        badge: root.approval_status || "Draft",
        snapshot: workingSnapshot,
      });
    }
    return list;
  }, [studioMeta, root.approval_status, workingSnapshot, canViewSnapshotVersion, serverSnapshotsByVersion]);

  const [selectedId, setSelectedId] = useState<string>(
    versionChoices[versionChoices.length - 1]?.id ?? "",
  );
  const [compareFromId, setCompareFromId] = useState<string>(
    versionChoices.length >= 2 ? versionChoices[0].id : "",
  );
  const [compareToId, setCompareToId] = useState<string>(
    versionChoices.length >= 2 ? versionChoices[versionChoices.length - 1].id : (versionChoices[0]?.id ?? ""),
  );

  const handleSelectVersionChoice = (choice: { id: string; snapshot: AgendaVersionSnapshot }) => {
    setSelectedId(choice.id);
    setServerReadError(null);
    if (choice.id.startsWith("draft-") || !onFetchExactHistoricalSnapshot) {
      return;
    }
    const targetVersion = choice.snapshot.version_number;
    if (serverSnapshotsByVersion[targetVersion]) {
      return;
    }
    const epoch = ++fetchEpochRef.current;
    setLoadingVersionNo(targetVersion);
    void onFetchExactHistoricalSnapshot(targetVersion)
      .then((res) => {
        if (fetchEpochRef.current !== epoch) return;
        setLoadingVersionNo(null);
        if (res.ok) {
          setServerSnapshotsByVersion((prev) => ({
            ...prev,
            [targetVersion]: res.snapshot,
          }));
        } else {
          setServerReadError(res.error || reviewCopy.historicalSnapshotReadFailed);
        }
      })
      .catch((err) => {
        if (fetchEpochRef.current !== epoch) return;
        setLoadingVersionNo(null);
        setServerReadError(
          err instanceof Error && err.message ? err.message : reviewCopy.historicalSnapshotReadFailed,
        );
      });
  };

  const activeEntry =
    versionChoices.find((c) => c.id === selectedId) ?? versionChoices[versionChoices.length - 1];
  const fromSnap = versionChoices.find((c) => c.id === compareFromId)?.snapshot;
  const toSnap = versionChoices.find((c) => c.id === compareToId)?.snapshot;

  const diffs = useMemo(() => {
    if (!fromSnap || !toSnap || fromSnap === toSnap) return [];
    return diffAgendaSnapshots(fromSnap, toSnap, resolveUserName);
  }, [fromSnap, toSnap, resolveUserName]);

  const activeSnap = activeEntry?.snapshot;
  const activeMeta = activeSnap
    ? createDefaultStudioMetadata({
        ...studioMeta,
        business_version: activeSnap.version_number,
        template_key: activeSnap.template_key,
        template_revision: activeSnap.template_revision,
        recipients_to: activeSnap.recipients_to,
        recipients_cc: activeSnap.recipients_cc,
        subject: activeSnap.subject ?? "",
        message: activeSnap.message ?? "",
      })
    : studioMeta;

  if (versionChoices.length === 0) {
    return (
      <div
        data-testid="agenda-versions-view"
        style={{
          backgroundColor: "var(--color-surface)",
          border: "1px solid var(--color-border)",
          borderRadius: 10,
          padding: "20px",
          color: "var(--color-text-secondary)",
          fontSize: "0.84rem",
        }}
      >
        No version snapshots are accessible for your account on this agenda.
      </div>
    );
  }

  return (
    <div data-testid="agenda-versions-view" style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      {/* Business Version Selector */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 8,
          alignItems: "center",
          padding: "12px 14px",
          backgroundColor: "var(--color-surface)",
          border: "1px solid var(--color-border)",
          borderRadius: 10,
        }}
      >
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: "0.8rem", fontWeight: 700, color: "var(--color-text-secondary)", marginRight: 6 }}>
          <History size={14} aria-hidden="true" /> Versions:
        </span>
        {versionChoices.map((choice) => {
          const active = choice.id === activeEntry?.id;
          return (
            <button
              key={choice.id}
              type="button"
              onClick={() => handleSelectVersionChoice(choice)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                padding: "5px 10px",
                borderRadius: 6,
                border: `1px solid ${active ? "var(--color-primary)" : "var(--color-border)"}`,
                backgroundColor: active ? "var(--color-surface-selected)" : "var(--color-surface)",
                color: active ? "var(--color-primary)" : "var(--color-text-primary)",
                fontSize: "0.78rem",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              <span>{choice.label}</span>
              {choice.badge && <StatusBadge value={choice.badge} />}
            </button>
          );
        })}
      </div>

      {loadingVersionNo !== null && (
        <div
          role="status"
          data-testid="historical-snapshot-loading-banner"
          style={{
            padding: "10px 14px",
            borderRadius: 8,
            border: "1px solid var(--color-border)",
            backgroundColor: "var(--color-surface)",
            color: "var(--color-text-secondary)",
            fontSize: "0.82rem",
          }}
        >
          {reviewCopy.loadingHistoricalSnapshot}
        </div>
      )}

      {serverReadError && (
        <div
          role="alert"
          data-testid="historical-snapshot-server-error-banner"
          style={{
            padding: "12px 14px",
            borderRadius: 8,
            border: "1px solid var(--color-error)",
            backgroundColor: "var(--color-error-alpha-8)",
            color: "var(--color-error)",
            fontSize: "0.82rem",
          }}
        >
          {serverReadError}
        </div>
      )}

      {/* Version Diff Comparison */}
      {versionChoices.length >= 2 && (
        <section
          style={{
            backgroundColor: "var(--color-surface)",
            border: "1px solid var(--color-border)",
            borderRadius: 10,
            padding: "14px 16px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", marginBottom: 12 }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: "0.88rem", fontWeight: 700, color: "var(--color-text-primary)" }}>
              <GitCompare size={15} style={{ color: "var(--color-primary)" }} aria-hidden="true" />
              Compare Agenda Versions
            </span>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: "0.78rem" }}>
              <select
                aria-label="Compare older version"
                value={compareFromId}
                onChange={(e) => setCompareFromId(e.target.value)}
                style={selectStyle}
              >
                {versionChoices.map((c) => (
                  <option key={c.id} value={c.id}>{c.label}</option>
                ))}
              </select>
              <ArrowRight size={13} aria-hidden="true" />
              <select
                aria-label="Compare newer version"
                value={compareToId}
                onChange={(e) => setCompareToId(e.target.value)}
                style={selectStyle}
              >
                {versionChoices.map((c) => (
                  <option key={c.id} value={c.id}>{c.label}</option>
                ))}
              </select>
            </div>
          </div>

          {diffs.length === 0 ? (
            <p style={{ margin: 0, fontSize: "0.8rem", color: "var(--color-text-secondary)" }}>
              No structural, field, attachment, template, or recipient differences detected between these selections.
            </p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {diffs.map((d, i) => (
                <div
                  key={i}
                  style={{
                    padding: "8px 10px",
                    borderRadius: 6,
                    border: "1px solid var(--color-border-subtle)",
                    backgroundColor: "var(--color-background-subtle)",
                    fontSize: "0.78rem",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                    <span style={{ fontSize: "0.68rem", textTransform: "uppercase", fontWeight: 700, color: "var(--color-primary)", padding: "1px 5px", borderRadius: 4, backgroundColor: "var(--color-surface-selected)" }}>
                      {d.section}
                    </span>
                    <strong style={{ color: "var(--color-text-primary)" }}>{d.label}</strong>
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                    <div style={{ color: "var(--color-text-secondary)", overflowWrap: "anywhere" }}>
                      <span style={{ fontWeight: 600 }}>Before:</span> {d.before}
                    </div>
                    <div style={{ color: "var(--color-text-primary)", overflowWrap: "anywhere" }}>
                      <span style={{ fontWeight: 600 }}>After:</span> {d.after}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Selected Snapshot Read-Only Document */}
      {!serverReadError && activeSnap && (() => {
        const isWorkingChoice = Boolean(activeEntry?.id.startsWith("draft-"));
        const integrity = isWorkingChoice
          ? { valid: true as const }
          : validateHistoricalSnapshotIntegrity(activeSnap, activeSnap.version_number, root.id);
        if (!integrity.valid) {
          return (
            <div
              role="alert"
              data-testid="historical-snapshot-corrupt-banner"
              style={{
                padding: "16px 18px",
                borderRadius: 10,
                border: "1px dashed var(--color-error)",
                backgroundColor: "var(--color-error-alpha-8)",
                color: "var(--color-error)",
                fontSize: "0.84rem",
              }}
            >
              {integrity.error}
            </div>
          );
        }
        const snapshotRoot = hydrateSnapshotSubmission(activeSnap.root);
        const itemIds = new Set([snapshotRoot.id, ...activeSnap.items.map((item) => String(item.id ?? ""))]);
        const attachments = projectAgendaReviewAttachments(
          activeSnap.attachment_links,
          isWorkingChoice ? (activeMeta.staged_attachments ?? []) : [],
          itemIds,
          documents,
        );
        return (
          <div data-frozen-agenda-view={isWorkingChoice ? undefined : "true"}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                marginBottom: 8,
                fontSize: "0.76rem",
                color: "var(--color-text-secondary)",
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontWeight: 600 }}>
                <Lock size={12} aria-hidden="true" />
                {isWorkingChoice
                  ? `Working Draft v${activeSnap.version_number}`
                  : `Immutable Snapshot v${activeSnap.version_number} · Frozen ${formatAgendaHistoryTimestamp(activeSnap.frozen_at)} by ${activeSnap.frozen_by}`}
              </span>
            </div>
            <AgendaDocumentRenderer
              root={isWorkingChoice ? snapshotRoot : {
                ...snapshotRoot,
                submission_date: frozenAgendaSubmissionDate(snapshotRoot.submission_date, activeSnap.frozen_at),
              }}
              items={activeSnap.items.map(hydrateSnapshotSubmission)}
              docLinks={attachments.flatMap((attachment) => attachment.kind === "library" ? [attachment.link] : [])}
              stagedAttachments={attachments.flatMap((attachment) => attachment.kind === "staged" ? [attachment.staged] : [])}
              frozenAttachmentProjections={isWorkingChoice ? undefined : reviewAttachmentProjections(attachments)}
              documents={documents}
              versions={versions}
              templateKey={activeSnap.template_key}
              studioMeta={activeMeta}
              locale={locale}
              resolveUserName={resolveUserName}
            />
          </div>
        );
      })()}
    </div>
  );
}

export interface AgendaTimelineViewProps {
  root: AgendaSubmission;
  studioMeta: AgendaStudioMetadata;
}

export function AgendaTimelineView({ root, studioMeta }: AgendaTimelineViewProps) {
  const events = useMemo(() => {
    if (studioMeta.timeline.length > 0) {
      return [...studioMeta.timeline].reverse();
    }
    const legacy = (root.approval_history ?? []) as unknown as Array<Record<string, string>>;
    return [...legacy].reverse().map((entry, idx) => ({
      id: `LEG-${idx}`,
      version_number: studioMeta.business_version,
      actor_id: "",
      actor_name: entry.by ?? "System",
      actor_role: entry.actor_role || entry.role || "",
      actor_capacity: "system" as const,
      action: entry.action ?? "updated",
      status_from: entry.prev_status ?? "",
      status_to: entry.status ?? "",
      reason: entry.reason,
      note: entry.note,
      progress_label: undefined,
      server_time: entry.at ?? "",
    }));
  }, [studioMeta.timeline, studioMeta.business_version, root.approval_history]);

  return (
    <div
      data-testid="agenda-timeline-view"
      style={{
        backgroundColor: "var(--color-surface)",
        border: "1px solid var(--color-border)",
        borderRadius: 10,
        padding: "16px 18px",
      }}
    >
      <h2 style={{ margin: "0 0 14px", fontSize: "0.95rem", fontWeight: 700, color: "var(--color-text-primary)" }}>
        Audit &amp; Approval Timeline
      </h2>

      {events.length === 0 ? (
        <p style={{ margin: 0, fontSize: "0.82rem", color: "var(--color-text-secondary)" }}>
          No timeline events recorded yet.
        </p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {events.map((ev) => (
            <div
              key={ev.id}
              style={{
                padding: "10px 12px",
                borderRadius: 8,
                border: "1px solid var(--color-border-subtle)",
                backgroundColor: "var(--color-background-subtle)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
                <div style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <span style={{ fontSize: "0.72rem", fontWeight: 700, padding: "1px 6px", borderRadius: 4, backgroundColor: "var(--color-surface-selected)", color: "var(--color-primary)" }}>
                    v{ev.version_number}
                  </span>
                  <strong style={{ fontSize: "0.83rem", color: "var(--color-text-primary)" }}>
                    {ev.action.replace(/_/g, " ")}
                  </strong>
                  {ev.status_to && <StatusBadge value={ev.status_to} />}
                  {ev.progress_label && (
                    <span style={{ fontSize: "0.73rem", fontWeight: 600, color: "var(--color-text-secondary)", fontVariantNumeric: "tabular-nums" }}>
                      ({ev.progress_label} approved)
                    </span>
                  )}
                </div>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: "0.73rem", color: "var(--color-text-muted)", fontVariantNumeric: "tabular-nums" }}>
                  <Clock size={11} aria-hidden="true" />
                  {formatAgendaHistoryTimestamp(ev.server_time)}
                </span>
              </div>

              <div style={{ fontSize: "0.78rem", color: "var(--color-text-secondary)" }}>
                Actor: <strong>{ev.actor_name}</strong>
                {ev.actor_role ? ` (${ev.actor_role})` : ""} · Capacity:{" "}
                <span style={{ textTransform: "capitalize" }}>{ev.actor_capacity.replace(/_/g, " ")}</span>
                {ev.status_from && ev.status_to ? ` · ${ev.status_from} → ${ev.status_to}` : ""}
              </div>

              {(ev.reason || ev.note) && (
                <div style={{ marginTop: 6, fontSize: "0.79rem", color: "var(--color-text-primary)", fontStyle: "italic" }}>
                  {ev.reason ? `Reason: ${ev.reason}` : ""}
                  {ev.reason && ev.note ? " · " : ""}
                  {ev.note ? ev.note : ""}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const selectStyle: React.CSSProperties = {
  border: "1px solid var(--color-border)",
  borderRadius: 6,
  padding: "4px 8px",
  backgroundColor: "var(--color-input-background)",
  color: "var(--color-text-primary)",
  fontSize: "0.78rem",
};
