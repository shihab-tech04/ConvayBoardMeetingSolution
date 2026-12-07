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
  getAgendaTemplateDefinition,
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
}: AgendaDocumentRendererProps) {
  const sectionRefs = useRef<Map<string, HTMLElement>>(new Map());
  const tpl = getAgendaTemplateDefinition(templateKey);
  const allRows = [root, ...items.filter((i) => i.id !== root.id)];
  const outlineNodes = buildStudioOutlineNodes(root.id, "0", allRows);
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

  const linksFor = (agendaId: string) =>
    docLinks.filter((l) => l.agenda_id === agendaId);

  const isFormal = tpl.key === "formal_governance";
  const isModern = tpl.key === "modern_corporate";
  const isCompact = tpl.key === "compact_agenda";
  const isInteractive = Boolean(onSelectItem) && !compactThumbnail;

  const rootSelected = isInteractive && selectedItemId === root.id;
  const pagePadding = compactThumbnail ? "16px 18px" : isCompact ? "22px 26px" : "36px 44px";

  const renderLinks = (agendaId: string) => {
    const links = linksFor(agendaId);
    if (links.length === 0) return null;
    return (
      <div
        style={{
          marginTop: 8,
          display: "flex",
          flexWrap: "wrap",
          gap: 6,
          alignItems: "center",
        }}
      >
        {links.map((link) => {
          const resolved = resolveAgendaReviewDocument(link, documents, versions);
          const name = resolved?.document.doc_name ?? resolved?.document.file_name ?? link.document_id;
          const ver = resolved?.pinned ? `v${resolved.versionLabel}` : "Unpinned";
          return (
            <span
              key={link.id}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                fontSize: "0.73rem",
                padding: "2px 8px",
                borderRadius: 4,
                border: "1px solid var(--color-border)",
                background: "var(--color-surface-secondary)",
                color: "var(--color-text-secondary)",
              }}
            >
              <FileText size={11} aria-hidden="true" />
              <span>{name}</span>
              <span style={{ fontVariantNumeric: "tabular-nums", opacity: 0.8 }}>({ver})</span>
            </span>
          );
        })}
      </div>
    );
  };

  const renderGovernanceGrid = (item: AgendaSubmission, isRootItem: boolean) => {
    const pairs: Array<[string, string | undefined]> = isRootItem
      ? [
          ["Reference", item.agenda_reference],
          ["Governance Body", item.committee],
          ["Meeting Type", item.meeting_type],
          ["Category", item.agenda_category],
          ["Submitting Division", item.submitting_division],
          ["Submitted By", item.submitted_by],
          ["Owner", item.owner_user_id ? resolveUserName(item.owner_user_id) : undefined],
          ["Presenter", (item as unknown as Record<string, string>).presenter_user_id ? resolveUserName((item as unknown as Record<string, string>).presenter_user_id) : undefined],
          ["Purpose", item.purpose],
          ["Priority", item.priority],
          ["Confidentiality", item.confidentiality],
          ["Duration", item.estimated_duration],
          ["Voting Required", item.voting_required],
          ["Preferred Date", item.preferred_meeting_date],
        ]
      : [
          ["Purpose", item.purpose],
          ["Presenter", (item as unknown as Record<string, string>).presenter_user_id ? resolveUserName((item as unknown as Record<string, string>).presenter_user_id) : undefined],
          ["Duration", item.estimated_duration],
          ["Priority", item.priority],
          ["Voting Required", item.voting_required],
          ["Preferred Date", item.preferred_meeting_date],
        ];

    const populated = pairs.filter(([, val]) => typeof val === "string" && val.trim().length > 0);
    if (populated.length === 0) return null;

    return (
      <dl
        style={{
          display: "grid",
          gridTemplateColumns: isCompact ? "repeat(3, minmax(0, 1fr))" : "repeat(auto-fit, minmax(108px, 1fr))",
          gap: isCompact ? "4px 10px" : "5px 12px",
          margin: "6px 0 0",
          padding: isCompact ? "6px 8px" : "7px 10px",
          borderRadius: 6,
          background: isFormal ? "var(--color-background-subtle)" : "var(--color-surface-secondary)",
          borderTop: "1px solid var(--color-border-subtle)",
          borderBottom: "1px solid var(--color-border-subtle)",
          fontSize: isCompact ? "0.71rem" : "0.74rem",
        }}
      >
        {populated.map(([label, value]) => (
          <div key={label} style={{ minWidth: 0 }}>
            <dt style={{ color: "var(--color-text-muted)", fontWeight: 600, fontSize: "0.68rem", textTransform: "uppercase", letterSpacing: "0.03em" }}>
              {label}
            </dt>
            <dd style={{ margin: "1px 0 0", color: "var(--color-text-primary)", fontWeight: 500, fontVariantNumeric: "tabular-nums", overflowWrap: "anywhere" }}>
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
          marginTop: 8,
          display: "grid",
          gap: 6,
          gridTemplateColumns: item.proposed_decision?.trim() && item.financial_impact?.trim() ? "1fr 1fr" : "1fr",
        }}
      >
        {item.proposed_decision?.trim() && (
          <div
            style={{
              padding: "6px 10px",
              borderRadius: 6,
              borderLeft: "3px solid var(--color-primary)",
              background: "var(--color-primary-alpha-3)",
              fontSize: "0.78rem",
            }}
          >
            <div style={{ fontWeight: 600, fontSize: "0.7rem", color: "var(--color-primary)", display: "flex", alignItems: "center", gap: 4 }}>
              <Vote size={11} aria-hidden="true" /> {locale === "bn" ? "প্রস্তাবিত সিদ্ধান্ত" : "Proposed Decision"}
            </div>
            <div style={{ marginTop: 2, color: "var(--color-text-primary)", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              {item.proposed_decision}
            </div>
          </div>
        )}
        {item.financial_impact?.trim() && (
          <div
            style={{
              padding: "6px 10px",
              borderRadius: 6,
              borderLeft: "3px solid var(--color-warning)",
              background: "var(--color-warning-alpha-8)",
              fontSize: "0.78rem",
            }}
          >
            <div style={{ fontWeight: 600, fontSize: "0.7rem", color: "var(--color-on-warning-container)", display: "flex", alignItems: "center", gap: 4 }}>
              <DollarSign size={11} aria-hidden="true" /> {locale === "bn" ? "আর্থিক প্রভাব" : "Financial Impact"}
            </div>
            <div style={{ marginTop: 2, color: "var(--color-text-primary)", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              {item.financial_impact}
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <article
      data-testid="agenda-document-renderer"
      data-template={tpl.key}
      style={{
        boxSizing: "border-box",
        width: compactThumbnail ? "100%" : "min(820px, 100%)",
        margin: "0 auto",
        background: "var(--color-surface)",
        color: "var(--color-text-primary)",
        border: isFormal
          ? "2px solid var(--color-border-strong)"
          : "1px solid var(--color-border)",
        borderTop: isModern ? "4px solid var(--color-primary)" : undefined,
        borderRadius: compactThumbnail ? 8 : isFormal ? 4 : 10,
        boxShadow: "var(--shadow-sm)",
        padding: pagePadding,
        transform: zoom !== 1 ? `scale(${zoom})` : undefined,
        transformOrigin: "top center",
        fontFamily: "var(--font-family-base)",
        lineHeight: isCompact ? 1.45 : 1.62,
      }}
    >
      {/* Template Masthead */}
      <header
        ref={registerRef(root.id)}
        onClick={() => onSelectItem?.(root.id)}
        style={{
          cursor: isInteractive ? "pointer" : "default",
          padding: rootSelected ? "8px 10px" : "2px 2px 10px",
          margin: rootSelected ? "-4px -8px 12px" : "0 0 12px",
          borderRadius: rootSelected ? 6 : 0,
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
            gap: 8,
            flexWrap: "wrap",
            marginBottom: 6,
            fontSize: "0.72rem",
            color: "var(--color-text-secondary)",
            fontVariantNumeric: "tabular-nums",
          }}
        >
          <span style={{ fontWeight: 700, letterSpacing: "0.04em", textTransform: "uppercase", color: "var(--color-primary)", overflowWrap: "anywhere" }}>
            {root.committee || "Board Governance Agenda"} · {tpl.title}
          </span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <span>Version v{studioMeta.business_version}</span>
            <span>·</span>
            <span>{root.approval_status || "Draft"}</span>
            {root.confidentiality && (
              <>
                <span>·</span>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                  <ShieldCheck size={11} aria-hidden="true" /> {root.confidentiality}
                </span>
              </>
            )}
          </span>
        </div>

        <h1
          style={{
            margin: "0 0 6px",
            fontSize: compactThumbnail ? "0.95rem" : isFormal ? "1.35rem" : "1.45rem",
            fontWeight: 700,
            color: "var(--color-text-primary)",
            lineHeight: 1.28,
            overflowWrap: "anywhere",
          }}
        >
          {root.agenda_title || "Untitled Agenda"}
        </h1>

        {studioMeta.recipients_to.length > 0 && !compactThumbnail && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              flexWrap: "wrap",
              fontSize: "0.75rem",
              color: "var(--color-text-secondary)",
              marginBottom: 6,
            }}
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              <Users size={12} aria-hidden="true" />
              <strong>{locale === "bn" ? "অনুমোদনকারী:" : "Approvers:"}</strong> {studioMeta.recipients_to.map((r) => r.name).join(", ")}
            </span>
            {studioMeta.recipients_cc.length > 0 && (
              <span>
                <strong>CC:</strong> {studioMeta.recipients_cc.map((r) => r.name).join(", ")}
              </span>
            )}
          </div>
        )}

        {renderGovernanceGrid(root, true)}

        {root.description?.trim() && (
          <div
            className="drawer-rich-html"
            style={{
              marginTop: 10,
              fontSize: compactThumbnail ? "0.74rem" : "0.88rem",
              color: "var(--color-text-primary)",
              overflowWrap: "anywhere",
            }}
            dangerouslySetInnerHTML={{ __html: sanitizeAgendaHtml(root.description) }}
          />
        )}

        {renderDecisionBlock(root)}
        {renderLinks(root.id)}
      </header>

      {/* Agenda Items & Child Agendas — crisp typographic document flow without boxed cards */}
      {childNodes.length === 0 ? (
        <div
          style={{
            padding: "28px 16px",
            textAlign: "center",
            border: "1px dashed var(--color-border)",
            borderRadius: 8,
            color: "var(--color-text-secondary)",
            fontSize: "0.84rem",
          }}
        >
          {locale === "bn" ? (
            <>এখনো কোনো এজেন্ডা আইটেম যোগ করা হয়নি।</>
          ) : (
            <>
              No agenda items added yet. Use <strong>Add Agenda Item</strong> in the outline panel to structure topics.
            </>
          )}
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: isCompact ? 10 : 14 }}>
          {childNodes.map(({ item: child, serial, level }, idx) => {
            const isSelected = isInteractive && selectedItemId === child.id;
            const indent = level === 3 ? (compactThumbnail ? 16 : 26) : 0;
            const bareDesc = (child.description ?? "").replace(/<[^>]*>/g, "").trim();
            return (
              <section
                key={child.id}
                ref={registerRef(child.id)}
                data-preview-item-id={child.id}
                onClick={() => onSelectItem?.(child.id)}
                style={{
                  marginLeft: indent,
                  padding: isSelected
                    ? (isCompact ? "8px 12px" : "10px 14px")
                    : (isCompact ? "8px 4px" : "12px 4px"),
                  borderTop: idx > 0 && level === 2 ? "1px solid var(--color-border-subtle)" : "none",
                  borderLeft: isSelected ? "3px solid var(--color-primary)" : "3px solid transparent",
                  borderRadius: isSelected ? 6 : 0,
                  background: isSelected
                    ? "var(--color-surface-selected)"
                    : "transparent",
                  cursor: isInteractive ? "pointer" : "default",
                  breakInside: "avoid",
                  transition: "border-color 140ms ease, background 140ms ease",
                }}
              >
                <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
                  <span
                    style={{
                      fontVariantNumeric: "tabular-nums",
                      fontWeight: 700,
                      fontSize: level === 2 ? "0.95rem" : "0.85rem",
                      color: "var(--color-primary)",
                      minWidth: 28,
                    }}
                  >
                    {serial}
                  </span>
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
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        fontSize: "0.74rem",
                        color: "var(--color-text-secondary)",
                        fontVariantNumeric: "tabular-nums",
                      }}
                    >
                      <Clock size={11} aria-hidden="true" /> {child.estimated_duration}
                    </span>
                  )}
                </div>

                {renderGovernanceGrid(child, false)}

                {bareDesc ? (
                  <div
                    className="drawer-rich-html"
                    style={{
                      marginTop: 8,
                      fontSize: compactThumbnail ? "0.73rem" : "0.87rem",
                      color: "var(--color-text-primary)",
                      overflowWrap: "anywhere",
                    }}
                    dangerouslySetInnerHTML={{ __html: sanitizeAgendaHtml(child.description ?? "") }}
                  />
                ) : (
                  <p style={{ margin: "8px 0 0", fontSize: "0.78rem", color: "var(--color-text-muted)", fontStyle: "italic" }}>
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
            marginTop: 24,
            paddingTop: 12,
            borderTop: "1px solid var(--color-border)",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 8,
            fontSize: "0.72rem",
            color: "var(--color-text-muted)",
            fontVariantNumeric: "tabular-nums",
          }}
        >
          <span>
            <Calendar size={11} style={{ verticalAlign: "-1px", marginRight: 4 }} aria-hidden="true" />
            {locale === "bn" ? "জমা দেওয়ার তারিখ:" : "Submission Date:"} {root.submission_date || "Draft"}
          </span>
          <span>
            Template: {tpl.title} (rev {studioMeta.template_revision}) · Version v{studioMeta.business_version}
          </span>
        </footer>
      )}
    </article>
  );
}
