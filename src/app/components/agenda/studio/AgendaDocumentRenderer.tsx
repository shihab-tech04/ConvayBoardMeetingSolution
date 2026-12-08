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
    const isBn = locale === "bn";
    const pairs: Array<[string, string | undefined]> = isRootItem
      ? [
          [isBn ? "সূত্র নং" : "Reference", item.agenda_reference],
          [isBn ? "গভর্ন্যান্স বডি" : "Governance Body", item.committee],
          [isBn ? "সভার ধরন" : "Meeting Type", item.meeting_type],
          [isBn ? "শ্রেণি" : "Category", item.agenda_category],
          [isBn ? "দাখিলকারী বিভাগ" : "Submitting Division", item.submitting_division],
          [isBn ? "দাখিলকারী" : "Submitted By", item.submitted_by],
          [isBn ? "স্বত্বাধিকারী" : "Owner", item.owner_user_id ? resolveUserName(item.owner_user_id) : undefined],
          [isBn ? "উপস্থাপক" : "Presenter", (item as unknown as Record<string, string>).presenter_user_id ? resolveUserName((item as unknown as Record<string, string>).presenter_user_id) : undefined],
          [isBn ? "উদ্দেশ্য" : "Purpose", item.purpose],
          [isBn ? "অগ্রাধিকার" : "Priority", item.priority],
          [isBn ? "গোপনীয়তা" : "Confidentiality", item.confidentiality],
          [isBn ? "সময়কাল" : "Duration", item.estimated_duration],
          [isBn ? "ভোট প্রয়োজন" : "Voting Required", item.voting_required],
          [isBn ? "পছন্দের তারিখ" : "Preferred Date", item.preferred_meeting_date],
        ]
      : [
          [isBn ? "উদ্দেশ্য" : "Purpose", item.purpose],
          [isBn ? "উপস্থাপক" : "Presenter", (item as unknown as Record<string, string>).presenter_user_id ? resolveUserName((item as unknown as Record<string, string>).presenter_user_id) : undefined],
          [isBn ? "সময়কাল" : "Duration", item.estimated_duration],
          [isBn ? "অগ্রাধিকার" : "Priority", item.priority],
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
            ? "repeat(auto-fit, minmax(110px, 1fr))"
            : "repeat(auto-fit, minmax(128px, 1fr))",
          gap: isCompact ? "3px 10px" : "4px 14px",
          margin: "6px 0 0",
          padding: "5px 0",
          borderTop: "1px solid var(--color-border-subtle)",
          borderBottom: isRootItem ? "1px solid var(--color-border-subtle)" : "none",
          fontSize: isCompact ? "0.71rem" : "0.74rem",
        }}
      >
        {populated.map(([label, value]) => (
          <div key={label} style={{ minWidth: 0, display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "2px 5px" }}>
            <dt style={{ color: "var(--color-text-muted)", fontWeight: 600, fontSize: "0.67rem", textTransform: "uppercase", letterSpacing: "0.03em" }}>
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
          marginTop: 8,
          paddingTop: 6,
          borderTop: "1px dashed var(--color-border-subtle)",
          display: "grid",
          gap: "4px 14px",
          gridTemplateColumns: item.proposed_decision?.trim() && item.financial_impact?.trim() ? "1fr 1fr" : "1fr",
          fontSize: "0.78rem",
        }}
      >
        {item.proposed_decision?.trim() && (
          <div style={{ minWidth: 0 }}>
            <span style={{ fontWeight: 700, fontSize: "0.7rem", textTransform: "uppercase", letterSpacing: "0.03em", color: "var(--color-text-secondary)", display: "inline-flex", alignItems: "center", gap: 4, marginRight: 6 }}>
              <Vote size={11} aria-hidden="true" /> {locale === "bn" ? "প্রস্তাবিত সিদ্ধান্ত:" : "Proposed Decision:"}
            </span>
            <span style={{ color: "var(--color-text-primary)", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              {item.proposed_decision}
            </span>
          </div>
        )}
        {item.financial_impact?.trim() && (
          <div style={{ minWidth: 0 }}>
            <span style={{ fontWeight: 700, fontSize: "0.7rem", textTransform: "uppercase", letterSpacing: "0.03em", color: "var(--color-text-secondary)", display: "inline-flex", alignItems: "center", gap: 4, marginRight: 6 }}>
              <DollarSign size={11} aria-hidden="true" /> {locale === "bn" ? "আর্থিক প্রভাব:" : "Financial Impact:"}
            </span>
            <span style={{ color: "var(--color-text-primary)", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              {item.financial_impact}
            </span>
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
        width: compactThumbnail ? "100%" : "min(920px, 100%)",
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
            {root.committee || (locale === "bn" ? "বোর্ড গভর্ন্যান্স এজেন্ডা" : "Board Governance Agenda")} · {locale === "bn" ? tpl.titleBn : tpl.title}
          </span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <span>{locale === "bn" ? `সংস্করণ v${studioMeta.business_version}` : `Version v${studioMeta.business_version}`}</span>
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
            {locale === "bn" ? "জমা দেওয়ার তারিখ:" : "Submission Date:"}{" "}
            {root.submission_date || (locale === "bn" ? "খসড়া (প্রেরণ করা হয়নি)" : "Draft (Not submitted)")}
          </span>
          <span>
            {locale === "bn"
              ? `টেমপ্লেট: ${tpl.titleBn} (rev ${studioMeta.template_revision}) · সংস্করণ v${studioMeta.business_version}`
              : `Template: ${tpl.title} (rev ${studioMeta.template_revision}) · Version v${studioMeta.business_version}`}
          </span>
        </footer>
      )}
    </article>
  );
}
