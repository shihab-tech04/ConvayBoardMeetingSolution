import React, { useEffect, useRef } from "react";
import { Clock, FileText, ShieldCheck, Vote, Calendar, DollarSign, Users } from "lucide-react";
import type {
  AgendaDocumentLink,
  AgendaSubmission,
  BoardDocument,
  DocumentVersion,
} from "../../../data/boardMeetingData";
import { sanitizeAgendaHtml } from "../../../utils/sanitizeAgendaHtml";
import { resolveAgendaReviewDocument } from "../agendaReviewDocument";
import { buildStudioOutlineNodes } from "./agendaHierarchyEngine";
import {
  buildAgendaAttachmentProjections,
  getAgendaTemplateDefinition,
  type AgendaAttachmentProjection,
  type AgendaExtendedSubmission,
  type AgendaStagedAttachmentLink,
  type AgendaStudioMetadata,
  type AgendaTemplateKey,
} from "./agendaStudioTypes";
import type { AgendaUiLocale } from "./agendaLocalization";

export interface AgendaDocumentRendererProps {
  root: AgendaSubmission;
  items: readonly AgendaSubmission[];
  docLinks: readonly AgendaDocumentLink[];
  documents: readonly BoardDocument[];
  versions: readonly DocumentVersion[];
  templateKey: AgendaTemplateKey;
  studioMeta: AgendaStudioMetadata;
  locale?: AgendaUiLocale;
  selectedItemId?: string | null;
  onSelectItem?: (itemId: string) => void;
  resolveUserName: (userId: string) => string;
  zoom?: number;
  compactThumbnail?: boolean;
  emptyDescriptionNotice?: boolean;
  /** Live local working-draft overlay (unsaved descriptions/metadata) for Builder live preview sync */
  liveOverridesByItemId?: Record<string, Partial<AgendaExtendedSubmission>>;
  /** R2-03: Explicit private staged attachments (falls back to studioMeta.staged_attachments) */
  stagedAttachments?: readonly AgendaStagedAttachmentLink[];
  /** Trusted frozen print path only; ordinary maker/reviewer projections stay unchanged. */
  frozenAttachmentProjections?: readonly AgendaAttachmentProjection[];
  /** B08: Optional future margin anchor hook rendered outside print output */
  renderSectionAnchor?: (itemId: string, level: 1 | 2 | 3) => React.ReactNode;
}

export function AgendaDocumentRenderer({
  root,
  items,
  docLinks,
  documents,
  versions,
  templateKey,
  studioMeta,
  locale = "en",
  selectedItemId,
  onSelectItem,
  resolveUserName,
  zoom = 1,
  compactThumbnail = false,
  liveOverridesByItemId,
  stagedAttachments,
  frozenAttachmentProjections,
  renderSectionAnchor,
}: AgendaDocumentRendererProps) {
  const sectionRefs = useRef<Map<string, HTMLElement>>(new Map());
  const tpl = getAgendaTemplateDefinition(templateKey);

  const applyOverlay = (item: AgendaSubmission): AgendaExtendedSubmission => {
    const ov = liveOverridesByItemId?.[item.id];
    if (!ov) return item as AgendaExtendedSubmission;
    return { ...(item as AgendaExtendedSubmission), ...ov };
  };

  const effectiveRoot = applyOverlay(root);
  const allRows = [
    effectiveRoot,
    ...items.filter((i) => i.id !== root.id).map(applyOverlay),
  ];
  const outlineNodes = buildStudioOutlineNodes(effectiveRoot.id, "0", allRows);
  const childNodes = outlineNodes.filter((n) => n.level > 1);

  useEffect(() => {
    if (!selectedItemId || compactThumbnail) return;
    const el = sectionRefs.current.get(selectedItemId);
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [selectedItemId, compactThumbnail]);

  const registerRef = (id: string) => (el: HTMLElement | null) => {
    if (el) sectionRefs.current.set(id, el);
    else sectionRefs.current.delete(id);
  };

  const effectiveStaged = stagedAttachments ?? studioMeta.staged_attachments ?? [];
  const allProjectedAttachments = frozenAttachmentProjections ?? buildAgendaAttachmentProjections({
    docLinks,
    stagedAttachments: effectiveStaged,
    documents,
    versions,
  });

  const attachmentsFor = (agendaId: string) =>
    allProjectedAttachments.filter((a) => a.agenda_id === agendaId);

  const isFormal = tpl.key === "formal_governance";
  const isModern = tpl.key === "modern_corporate";
  const isCompact = tpl.key === "compact_agenda";
  const isInteractive = Boolean(onSelectItem) && !compactThumbnail;

  const rootSelected = isInteractive && selectedItemId === effectiveRoot.id;
  const pagePadding = compactThumbnail ? "1rem 1.125rem" : isCompact ? "1.375rem 1.625rem" : "2.25rem 2.75rem";

  const renderLinks = (agendaId: string) => {
    const projected = attachmentsFor(agendaId);
    if (projected.length === 0) return null;
    return (
      <div
        style={{
          marginTop: "0.5rem",
          display: "flex",
          flexWrap: "wrap",
          gap: "0.375rem",
          alignItems: "center",
        }}
      >
        {projected.map((att) => {
          if (att.origin === "staged") {
            return (
              <div
                key={`staged-${att.link_id}`}
                data-attachment-origin="staged"
                data-upload-id={att.upload_id}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "0.25rem",
                  fontSize: "0.75rem",
                  padding: "0.125rem 0.5rem",
                  borderRadius: "var(--radius-xs)",
                  border: "1px dashed var(--color-primary)",
                  background: "var(--color-surface-selected)",
                  color: "var(--color-text-primary)",
                }}
              >
                <FileText size={11} aria-hidden="true" />
                <p style={{ margin: 0 }}>{att.file_name}</p>
                <p style={{ margin: 0, fontVariantNumeric: "tabular-nums", opacity: 0.85 }}>
                  ({locale === "bn" ? "ব্যক্তিগত খসড়া" : "Private draft"})
                </p>
              </div>
            );
          }
          return (
            <div
              key={`library-${att.link_id}`}
              data-attachment-origin="library"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "0.25rem",
                fontSize: "0.75rem",
                padding: "0.125rem 0.5rem",
                borderRadius: "var(--radius-xs)",
                border: "1px solid var(--color-border)",
                background: "var(--color-surface-secondary)",
                color: "var(--color-text-secondary)",
              }}
            >
              <FileText size={11} aria-hidden="true" />
              <p style={{ margin: 0 }}>{att.file_name}</p>
              <p style={{ margin: 0, fontVariantNumeric: "tabular-nums", opacity: 0.8 }}>
                {att.version_label ? `(${att.version_label})` : locale === "bn" ? "সংস্করণ পাওয়া যাচ্ছে না" : "Version unavailable"}
              </p>
            </div>
          );
        })}
      </div>
    );
  };

  const renderGovernanceGrid = (item: AgendaExtendedSubmission, isRootItem: boolean) => {
    const isBn = locale === "bn";
    const presenterId = item.presenter_user_id;
    const pairs: Array<[string, string | undefined]> = isRootItem
      ? [
          [isBn ? "সূত্র নং" : "Reference", item.agenda_reference],
          [isBn ? "গভর্ন্যান্স বডি" : "Governance Body", item.committee],
          [isBn ? "সভার ধরন" : "Meeting Type", item.meeting_type],
          [isBn ? "শ্রেণি" : "Category", item.agenda_category],
          [isBn ? "দাখিলকারী বিভাগ" : "Submitting Division", item.submitting_division],
          [isBn ? "দাখিলকারী" : "Submitted By", item.submitted_by],
          [isBn ? "স্বত্বাধিকারী" : "Owner", item.owner_user_id ? resolveUserName(item.owner_user_id) : undefined],
          [isBn ? "উপস্থাপক" : "Presenter", presenterId ? resolveUserName(presenterId) : undefined],
          [isBn ? "উদ্দেশ্য" : "Purpose", item.purpose],
          [isBn ? "অগ্রাধিকার" : "Priority", item.priority],
          [isBn ? "গোপনীয়তা" : "Confidentiality", item.confidentiality],
          [isBn ? "সময়কাল" : "Duration", item.estimated_duration],
          [isBn ? "ভোট প্রয়োজন" : "Voting Required", item.voting_required],
          [isBn ? "পছন্দের তারিখ" : "Preferred Date", item.preferred_meeting_date],
        ]
      : [
          [isBn ? "উদ্দেশ্য" : "Purpose", item.purpose],
          [isBn ? "উপস্থাপক" : "Presenter", presenterId ? resolveUserName(presenterId) : undefined],
          [isBn ? "সময়কাল" : "Duration", item.estimated_duration],
          [isBn ? "অগ্রাধিকার" : "Priority", item.priority],
          [isBn ? "গোপনীয়তা" : "Confidentiality", item.confidentiality],
          [isBn ? "ভোট প্রয়োজন" : "Voting Required", item.voting_required],
          [isBn ? "পছন্দের তারিখ" : "Preferred Date", item.preferred_meeting_date],
        ];

    const populated = pairs.filter(([, val]) => typeof val === "string" && val.trim().length > 0);
    if (populated.length === 0) return null;

    return (
      <dl
        style={{
          display: "grid",
          gridTemplateColumns: isCompact
            ? "repeat(auto-fit, minmax(7rem, 1fr))"
            : "repeat(auto-fit, minmax(8rem, 1fr))",
          gap: isCompact ? "0.2rem 0.625rem" : "0.25rem 0.875rem",
          margin: "0.375rem 0 0",
          padding: "0.3125rem 0",
          borderTop: "1px solid var(--color-border-subtle)",
          borderBottom: isRootItem ? "1px solid var(--color-border-subtle)" : "none",
          fontSize: isCompact ? "0.75rem" : "0.78rem",
        }}
      >
        {populated.map(([label, value]) => (
          <div key={label} style={{ minWidth: 0, display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "0.125rem 0.3125rem" }}>
            <dt style={{ color: "var(--color-text-muted)", fontWeight: 600, fontSize: "0.72rem" }}>
              {label}:
            </dt>
            <dd style={{ margin: 0, color: "var(--color-text-primary)", fontWeight: 500, fontVariantNumeric: "tabular-nums", overflowWrap: "anywhere" }}>
              {value}
            </dd>
          </div>
        ))}
      </dl>
    );
  };

  const renderDecisionBlock = (item: AgendaSubmission) => {
    if (!item.proposed_decision?.trim() && !item.financial_impact?.trim()) return null;
    return (
      <div
        style={{
          marginTop: "0.5rem",
          paddingTop: "0.375rem",
          borderTop: "1px dashed var(--color-border-subtle)",
          display: "grid",
          gap: "0.25rem 0.875rem",
          gridTemplateColumns: item.proposed_decision?.trim() && item.financial_impact?.trim() ? "1fr 1fr" : "1fr",
          fontSize: "0.8rem",
        }}
      >
        {item.proposed_decision?.trim() && (
          <div style={{ minWidth: 0 }}>
            <p style={{ margin: "0 0 0.125rem", fontWeight: 700, fontSize: "0.75rem", color: "var(--color-text-secondary)", display: "inline-flex", alignItems: "center", gap: "0.25rem", marginRight: "0.375rem" }}>
              <Vote size={11} aria-hidden="true" /> {locale === "bn" ? "প্রস্তাবিত সিদ্ধান্ত:" : "Proposed Decision:"}
            </p>
            <p style={{ margin: 0, display: "inline", color: "var(--color-text-primary)", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              {item.proposed_decision}
            </p>
          </div>
        )}
        {item.financial_impact?.trim() && (
          <div style={{ minWidth: 0 }}>
            <p style={{ margin: "0 0 0.125rem", fontWeight: 700, fontSize: "0.75rem", color: "var(--color-text-secondary)", display: "inline-flex", alignItems: "center", gap: "0.25rem", marginRight: "0.375rem" }}>
              <DollarSign size={11} aria-hidden="true" /> {locale === "bn" ? "আর্থিক প্রভাব:" : "Financial Impact:"}
            </p>
            <p style={{ margin: 0, display: "inline", color: "var(--color-text-primary)", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              {item.financial_impact}
            </p>
          </div>
        )}
      </div>
    );
  };

  return (
    <article
      data-testid="agenda-document-renderer"
      data-template={tpl.key}
      data-template-revision={studioMeta.template_revision}
      style={{
        boxSizing: "border-box",
        width: compactThumbnail ? "100%" : "min(57.5rem, 100%)",
        margin: "0 auto",
        background: "var(--color-surface)",
        color: "var(--color-text-primary)",
        border: isFormal
          ? "2px solid var(--color-border-strong)"
          : "1px solid var(--color-border)",
        borderTop: isModern ? "4px solid var(--color-primary)" : undefined,
        borderRadius: compactThumbnail ? "var(--radius-md)" : isFormal ? "var(--radius-xs)" : "var(--radius-lg)",
        boxShadow: "var(--shadow-sm)",
        padding: pagePadding,
        transform: zoom !== 1 ? `scale(${zoom})` : undefined,
        transformOrigin: "top center",
        fontFamily: "var(--font-family-base)",
        lineHeight: isCompact ? 1.45 : 1.62,
      }}
    >
      {/* Print safety: ensure margin anchor hooks are hidden when printing */}
      <style>{`@media print { .agenda-no-print { display: none !important; } }`}</style>

      {/* Template Masthead (Root Section Anchor) */}
      <header
        id={compactThumbnail ? undefined : `agenda-section-${effectiveRoot.id}`}
        data-agenda-anchor-id={effectiveRoot.id}
        data-agenda-anchor-level={1}
        ref={registerRef(effectiveRoot.id)}
        onClick={() => onSelectItem?.(effectiveRoot.id)}
        style={{
          position: "relative",
          cursor: isInteractive ? "pointer" : "default",
          padding: rootSelected ? "0.5rem 0.625rem" : "0.125rem 0.125rem 0.625rem",
          margin: rootSelected ? "-0.25rem -0.5rem 0.75rem" : "0 0 0.75rem",
          borderRadius: rootSelected ? "var(--radius-sm)" : 0,
          borderLeft: rootSelected ? "3px solid var(--color-primary)" : undefined,
          background: rootSelected ? "var(--color-surface-selected)" : "transparent",
          borderBottom: isModern
            ? "3px solid var(--color-primary)"
            : isFormal
              ? "3px double var(--color-border-strong)"
              : "1px solid var(--color-border)",
          transition: "background 140ms ease",
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "0.5rem",
            flexWrap: "wrap",
            marginBottom: "0.375rem",
            fontSize: "0.75rem",
            color: "var(--color-text-secondary)",
            fontVariantNumeric: "tabular-nums",
          }}
        >
          <p style={{ margin: 0, fontWeight: 700, color: "var(--color-primary)", overflowWrap: "anywhere" }}>
            {effectiveRoot.committee || (locale === "bn" ? "বোর্ড গভর্ন্যান্স এজেন্ডা" : "Board Governance Agenda")} · {locale === "bn" ? tpl.titleBn : tpl.title}
          </p>
          <div style={{ display: "inline-flex", alignItems: "center", gap: "0.375rem", flexWrap: "wrap" }}>
            <p style={{ margin: 0 }}>{locale === "bn" ? `সংস্করণ v${studioMeta.business_version}` : `Version v${studioMeta.business_version}`}</p>
            <p style={{ margin: 0 }}>·</p>
            <p style={{ margin: 0 }}>{effectiveRoot.approval_status || "Draft"}</p>
            {effectiveRoot.confidentiality && (
              <>
                <p style={{ margin: 0 }}>·</p>
                <p style={{ margin: 0, display: "inline-flex", alignItems: "center", gap: "0.2rem" }}>
                  <ShieldCheck size={11} aria-hidden="true" /> {effectiveRoot.confidentiality}
                </p>
              </>
            )}
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "0.5rem" }}>
          <h1
            style={{
              margin: "0 0 0.375rem",
              flex: 1,
              fontSize: compactThumbnail ? "0.95rem" : isFormal ? "1.35rem" : "1.45rem",
              fontWeight: 700,
              color: "var(--color-text-primary)",
              lineHeight: 1.28,
              overflowWrap: "anywhere",
            }}
          >
            {effectiveRoot.agenda_title || "Untitled Agenda"}
          </h1>
          {!compactThumbnail && renderSectionAnchor && (
            <div className="agenda-no-print" data-agenda-margin-anchor={effectiveRoot.id} onClick={(e) => e.stopPropagation()}>
              {renderSectionAnchor(effectiveRoot.id, 1)}
            </div>
          )}
        </div>

        {studioMeta.recipients_to.length > 0 && !compactThumbnail && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "0.625rem",
              flexWrap: "wrap",
              fontSize: "0.75rem",
              color: "var(--color-text-secondary)",
              marginBottom: "0.375rem",
            }}
          >
            <p style={{ margin: 0, display: "inline-flex", alignItems: "center", gap: "0.25rem" }}>
              <Users size={12} aria-hidden="true" />
              <strong>{locale === "bn" ? "অনুমোদনকারী:" : "Approvers:"}</strong> {studioMeta.recipients_to.map((r) => r.name).join(", ")}
            </p>
            {studioMeta.recipients_cc.length > 0 && (
              <p style={{ margin: 0 }}>
                <strong>CC:</strong> {studioMeta.recipients_cc.map((r) => r.name).join(", ")}
              </p>
            )}
          </div>
        )}

        {renderGovernanceGrid(effectiveRoot, true)}

        {/* Distinct Background / Summary (A03) separate from rich-text Description */}
        {effectiveRoot.background_summary?.trim() && (
          <div
            data-testid="agenda-root-background-summary"
            style={{
              marginTop: "0.625rem",
              padding: "0.5rem 0.625rem",
              borderRadius: "var(--radius-sm)",
              backgroundColor: "var(--color-surface-secondary)",
              borderLeft: "2px solid var(--color-primary)",
              fontSize: compactThumbnail ? "0.75rem" : "0.84rem",
              color: "var(--color-text-primary)",
              whiteSpace: "pre-wrap",
              overflowWrap: "anywhere",
            }}
          >
            <h4 style={{ margin: "0 0 0.2rem", fontSize: "0.75rem", fontWeight: 700, color: "var(--color-text-muted)" }}>
              {locale === "bn" ? "প্রেক্ষাপট ও সারসংক্ষেপ" : "Background & Summary"}
            </h4>
            <p style={{ margin: 0 }}>{effectiveRoot.background_summary}</p>
          </div>
        )}

        {effectiveRoot.description?.trim() && (
          <div
            className="drawer-rich-html"
            style={{
              marginTop: "0.625rem",
              fontSize: compactThumbnail ? "0.75rem" : "0.88rem",
              color: "var(--color-text-primary)",
              overflowWrap: "anywhere",
            }}
            dangerouslySetInnerHTML={{ __html: sanitizeAgendaHtml(effectiveRoot.description) }}
          />
        )}

        {renderDecisionBlock(effectiveRoot)}
        {renderLinks(effectiveRoot.id)}
      </header>

      {/* Agenda Items & Child Agendas — crisp typographic document flow with stable section anchors */}
      {childNodes.length === 0 ? (
        <div
          style={{
            padding: "1.75rem 1rem",
            textAlign: "center",
            border: "1px dashed var(--color-border)",
            borderRadius: "var(--radius-md)",
            color: "var(--color-text-secondary)",
            fontSize: "0.84rem",
          }}
        >
          {locale === "bn" ? (
            <p style={{ margin: 0 }}>এখনো কোনো এজেন্ডা আইটেম যোগ করা হয়নি।</p>
          ) : (
            <p style={{ margin: 0 }}>
              No agenda items added yet. Use <strong>Add</strong> in the outline panel to structure topics.
            </p>
          )}
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: isCompact ? "0.625rem" : "0.875rem" }}>
          {childNodes.map(({ item: child, serial, level }, idx) => {
            const extChild = child as AgendaExtendedSubmission;
            const isSelected = isInteractive && selectedItemId === child.id;
            const indent = level === 3 ? (compactThumbnail ? "1rem" : "1.625rem") : 0;
            const bareDesc = (child.description ?? "").replace(/<[^>]*>/g, "").trim();
            return (
              <section
                key={child.id}
                id={compactThumbnail ? undefined : `agenda-section-${child.id}`}
                ref={registerRef(child.id)}
                data-preview-item-id={child.id}
                data-agenda-anchor-id={child.id}
                data-agenda-anchor-level={level}
                onClick={() => onSelectItem?.(child.id)}
                style={{
                  position: "relative",
                  marginLeft: indent,
                  padding: isSelected
                    ? (isCompact ? "0.5rem 0.75rem" : "0.625rem 0.875rem")
                    : (isCompact ? "0.5rem 0.25rem" : "0.75rem 0.25rem"),
                  borderTop: idx > 0 && level === 2 ? "1px solid var(--color-border-subtle)" : "none",
                  borderLeft: isSelected ? "3px solid var(--color-primary)" : "3px solid transparent",
                  borderRadius: isSelected ? "var(--radius-sm)" : 0,
                  background: isSelected
                    ? "var(--color-surface-selected)"
                    : "transparent",
                  cursor: isInteractive ? "pointer" : "default",
                  breakInside: "avoid",
                  transition: "border-color 140ms ease, background 140ms ease",
                }}
              >
                <div style={{ display: "flex", alignItems: "baseline", gap: "0.5rem", flexWrap: "wrap" }}>
                  <p
                    style={{
                      margin: 0,
                      fontVariantNumeric: "tabular-nums",
                      fontWeight: 700,
                      fontSize: level === 2 ? "0.95rem" : "0.85rem",
                      color: "var(--color-primary)",
                      minWidth: "1.75rem",
                    }}
                  >
                    {serial}
                  </p>
                  <h2
                    style={{
                      margin: 0,
                      flex: 1,
                      fontSize: level === 2 ? (compactThumbnail ? "0.85rem" : "1.02rem") : "0.92rem",
                      fontWeight: level === 2 ? 700 : 600,
                      color: "var(--color-text-primary)",
                      overflowWrap: "anywhere",
                    }}
                  >
                    {child.agenda_title || "Untitled Item"}
                  </h2>
                  {child.estimated_duration && (
                    <p
                      style={{
                        margin: 0,
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "0.25rem",
                        fontSize: "0.75rem",
                        color: "var(--color-text-secondary)",
                        fontVariantNumeric: "tabular-nums",
                      }}
                    >
                      <Clock size={11} aria-hidden="true" /> {child.estimated_duration}
                    </p>
                  )}
                  {!compactThumbnail && renderSectionAnchor && (
                    <div className="agenda-no-print" data-agenda-margin-anchor={child.id} onClick={(e) => e.stopPropagation()}>
                      {renderSectionAnchor(child.id, level as 2 | 3)}
                    </div>
                  )}
                </div>

                {renderGovernanceGrid(extChild, false)}

                {bareDesc ? (
                  <div
                    className="drawer-rich-html"
                    style={{
                      marginTop: "0.5rem",
                      fontSize: compactThumbnail ? "0.75rem" : "0.87rem",
                      color: "var(--color-text-primary)",
                      overflowWrap: "anywhere",
                    }}
                    dangerouslySetInnerHTML={{ __html: sanitizeAgendaHtml(child.description ?? "") }}
                  />
                ) : (
                  <p style={{ margin: "0.5rem 0 0", fontSize: "0.78rem", color: "var(--color-text-muted)", fontStyle: "italic" }}>
                    {locale === "bn" ? "এখনো বিবরণ লেখা হয়নি।" : "No description written yet."}
                  </p>
                )}

                {renderDecisionBlock(child)}
                {renderLinks(child.id)}
              </section>
            );
          })}
        </div>
      )}

      {/* Formal / Document Footer */}
      {!compactThumbnail && (
        <footer
          style={{
            marginTop: "1.5rem",
            paddingTop: "0.75rem",
            borderTop: "1px solid var(--color-border)",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: "0.5rem",
            fontSize: "0.75rem",
            color: "var(--color-text-muted)",
            fontVariantNumeric: "tabular-nums",
          }}
        >
          <p style={{ margin: 0, display: "inline-flex", alignItems: "center", gap: "0.25rem" }}>
            <Calendar size={11} aria-hidden="true" />
            {locale === "bn" ? "জমা দেওয়ার তারিখ:" : "Submission Date:"}{" "}
            {effectiveRoot.submission_date || (locale === "bn" ? "খসড়া (প্রেরণ করা হয়নি)" : "Draft (Not submitted)")}
          </p>
          <p style={{ margin: 0 }}>
            {locale === "bn"
              ? `টেমপ্লেট: ${tpl.titleBn} (rev ${studioMeta.template_revision}) · সংস্করণ v${studioMeta.business_version}`
              : `Template: ${tpl.title} (rev ${studioMeta.template_revision}) · Version v${studioMeta.business_version}`}
          </p>
        </footer>
      )}
    </article>
  );
}
