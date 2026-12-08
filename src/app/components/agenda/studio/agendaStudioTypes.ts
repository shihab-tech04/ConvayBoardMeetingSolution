import type { AgendaSubmission } from "../../../data/boardMeetingData";

export type AgendaTemplateKey =
  | "classic_board"
  | "modern_corporate"
  | "formal_governance"
  | "compact_agenda";

export interface AgendaTemplateDefinition {
  key: AgendaTemplateKey;
  title: string;
  titleBn: string;
  revision: number;
  summary: string;
  density: "comfortable" | "compact" | "formal";
  accentStyle: "serif-rule" | "modern-bar" | "crest-header" | "dense-grid";
}

export const AGENDA_TEMPLATES: readonly AgendaTemplateDefinition[] = [
  {
    key: "classic_board",
    title: "Classic board agenda",
    titleBn: "ক্লাসিক বোর্ড এজেন্ডা",
    revision: 1,
    summary: "Balanced governance layout with numbered sections, presenter metadata, and clean decision callouts.",
    density: "comfortable",
    accentStyle: "serif-rule",
  },
  {
    key: "modern_corporate",
    title: "Modern corporate",
    titleBn: "আধুনিক কর্পোরেট",
    revision: 1,
    summary: "Clean executive document styling with high-contrast section headers and tabular time budgets.",
    density: "comfortable",
    accentStyle: "modern-bar",
  },
  {
    key: "formal_governance",
    title: "Formal governance",
    titleBn: "আনুষ্ঠানিক গভর্ন্যান্স",
    revision: 1,
    summary: "Structured board secretarial register format highlighting voting, confidentiality, and sign-off blocks.",
    density: "formal",
    accentStyle: "crest-header",
  },
  {
    key: "compact_agenda",
    title: "Compact agenda",
    titleBn: "সংক্ষিপ্ত এজেন্ডা",
    revision: 1,
    summary: "Space-efficient multi-item briefing sheet that preserves every governance field without omission.",
    density: "compact",
    accentStyle: "dense-grid",
  },
] as const;

export function getAgendaTemplateDefinition(key?: string | null): AgendaTemplateDefinition {
  return AGENDA_TEMPLATES.find((t) => t.key === key) ?? AGENDA_TEMPLATES[0];
}

export interface AgendaRecipient {
  user_id: string;
  name: string;
  email: string;
  designation?: string;
  role?: string;
  kind: "to" | "cc";
}

export type RecipientDecisionStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "revision_requested"
  | "closed_unvoted";

export interface AgendaRecipientDecision {
  user_id: string;
  name: string;
  email: string;
  role?: string;
  round_version: number;
  decision: RecipientDecisionStatus;
  reason?: string;
  note?: string;
  decided_at?: string;
  capacity?: "approver" | "admin_self_approval";
}

export interface AgendaCommentEntry {
  id: string;
  round_version: number;
  version_label: string;
  item_id?: string | null;
  item_title?: string | null;
  author_id: string;
  author_name: string;
  author_role: string;
  author_capacity: "maker" | "approver" | "cc";
  body: string;
  parent_comment_id?: string | null;
  created_at: string;
}

export interface AgendaTimelineEvent {
  id: string;
  version_number: number;
  actor_id: string;
  actor_name: string;
  actor_role: string;
  actor_capacity: "maker" | "approver" | "cc" | "admin_dual" | "system";
  action: string;
  status_from: string;
  status_to: string;
  reason?: string;
  note?: string;
  progress_label?: string;
  server_time: string;
}

export interface AgendaVersionSnapshot {
  version_number: number;
  version_label: string;
  template_key: AgendaTemplateKey;
  template_revision: number;
  frozen_at: string;
  frozen_by: string;
  approval_status: string;
  subject?: string;
  message?: string;
  recipients_to: AgendaRecipient[];
  recipients_cc: AgendaRecipient[];
  decisions: AgendaRecipientDecision[];
  root: Record<string, unknown>;
  items: Array<Record<string, unknown>>;
  attachment_links: Array<Record<string, unknown>>;
}

export interface AgendaGovernanceBodyOption {
  id: string;
  name: string;
}

export interface AgendaStagedAttachmentLink {
  id: string;
  agenda_id: string;
  staged_attachment_id: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  uploaded_at: string;
  uploaded_by: string;
  visibility: "private_agenda_draft";
}

export interface AgendaStudioMetadata {
  business_version: number;
  approved_version?: number | null;
  template_key: AgendaTemplateKey;
  template_revision: number;
  template_confirmed?: boolean;
  template_confirmed_sha256?: string | null;
  recipients_to: AgendaRecipient[];
  recipients_cc: AgendaRecipient[];
  subject: string;
  message: string;
  round_version: number;
  round_decisions: AgendaRecipientDecision[];
  comments: AgendaCommentEntry[];
  timeline: AgendaTimelineEvent[];
  snapshots: AgendaVersionSnapshot[];
}

export type AgendaExtendedSubmission = AgendaSubmission & {
  agenda_studio?: AgendaStudioMetadata;
  background_summary?: string;
  governance_body_id?: string;
  presenter_user_id?: string;
  created_by?: string;
};

export function createDefaultStudioMetadata(seed?: Partial<AgendaStudioMetadata>): AgendaStudioMetadata {
  const businessVersion = typeof seed?.business_version === "number" && seed.business_version >= 1
    ? seed.business_version
    : 1;
  const templateKey = getAgendaTemplateDefinition(seed?.template_key).key;
  return {
    business_version: businessVersion,
    approved_version: seed?.approved_version ?? null,
    template_key: templateKey,
    template_revision: seed?.template_revision ?? getAgendaTemplateDefinition(templateKey).revision,
    template_confirmed: typeof seed?.template_confirmed === "boolean" ? seed.template_confirmed : false,
    template_confirmed_sha256:
      typeof seed?.template_confirmed_sha256 === "string" ? seed.template_confirmed_sha256 : null,
    recipients_to: Array.isArray(seed?.recipients_to) ? seed!.recipients_to : [],
    recipients_cc: Array.isArray(seed?.recipients_cc) ? seed!.recipients_cc : [],
    subject: typeof seed?.subject === "string" ? seed.subject : "",
    message: typeof seed?.message === "string" ? seed.message : "",
    round_version: typeof seed?.round_version === "number" && seed.round_version >= 1 ? seed.round_version : businessVersion,
    round_decisions: Array.isArray(seed?.round_decisions) ? seed!.round_decisions : [],
    comments: Array.isArray(seed?.comments) ? seed!.comments : [],
    timeline: Array.isArray(seed?.timeline) ? seed!.timeline : [],
    snapshots: Array.isArray(seed?.snapshots) ? seed!.snapshots : [],
  };
}

export function readAgendaStudioMetadata(agenda?: AgendaSubmission | null): AgendaStudioMetadata {
  const raw = (agenda as AgendaExtendedSubmission | null | undefined)?.agenda_studio;
  if (!raw || typeof raw !== "object") {
    const inferredApproved = agenda?.approval_status === "Approved" ? 1 : null;
    return createDefaultStudioMetadata({ approved_version: inferredApproved });
  }
  return createDefaultStudioMetadata(raw);
}
