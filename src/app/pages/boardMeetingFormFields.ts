/**
 * Board Meeting Solution — feature-specific form field configurations.
 *
 * Each function returns a FormField[] for a specific entity type.
 * Pages import and use these in their PageCfg.formFields.
 */

import type { FormField, SectionDef } from "../components/forms/EntryForm";
import {
  GOVERNANCE_BODIES,
  MEETING_TYPES,
  MEETING_MODES,
  PRIORITIES,
  CONFIDENTIALITY_LEVELS,
  MEETING_ROLES,
  DECISION_TYPES,
  ACTION_PRIORITIES,
  TIME_ZONES,
} from "../data/boardMeetingData";
import {
  CalendarDays,
  Landmark,
  Users,
  ClipboardCheck,
  FileText,
  CalendarClock,
  MapPin,
  Settings2,
  AlignLeft,
  Video,
  Laptop,
  Layers,
} from "lucide-react";

const TODAY = new Date().toISOString().slice(0, 10);

// ─── Meeting creation form — 5-step wizard ───────────────────────────────────
// step 0: Meeting Details  | step 1: Participants | step 2: Agendas & Documents
// step 3: Meeting Mode & Quorum | step 4: Review & Schedule

/** Full accessible step names (used as aria-labels). */
export const MEETING_FORM_STEPS = [
  "Meeting Details",
  "Participants",
  "Agendas and Documents",
  "Meeting Mode and Quorum",
  "Review and Schedule",
];

/** Short visible step labels shown in the stepper UI. */
export const MEETING_FORM_SHORT_STEPS = [
  "Details",
  "Participants",
  "Agendas",
  "Mode & Quorum",
  "Review",
];

export const MEETING_FORM_STEP_ICONS = [
  CalendarDays,
  Users,
  Layers,
  Settings2,
  ClipboardCheck,
];

export const MEETING_FORM_FIELDS: FormField[] = [
  // ── Step 0: Meeting Details ──────────────────────────────────────────────
  { key: "meeting_title",    label: "Meeting Title",      type: "text",     required: true, span: true,
    placeholder: "e.g. 344th Board of Directors Meeting", step: 0 },
  { key: "meeting_type",     label: "Meeting Type",       type: "select",   required: true, options: MEETING_TYPES, step: 0 },
  { key: "committee",        label: "Board / Committee",  type: "select",   required: true, options: GOVERNANCE_BODIES, step: 0,
    helper: "Select an active governance body. If none are available, use the setup guidance below." },
  { key: "meeting_date",     label: "Meeting Date",       type: "date",     required: true, defaultValue: TODAY, step: 0 },
  { key: "start_time",       label: "Start Time",         type: "time",     required: true, defaultValue: "10:00", step: 0 },
  { key: "end_time",         label: "End Time",           type: "time",     required: true, defaultValue: "13:00", step: 0 },
  { key: "time_zone",        label: "Time Zone",          type: "select",   options: TIME_ZONES, defaultValue: "Asia/Dhaka (GMT+6)", step: 0 },
  // User selectors — options are patched dynamically from bmsUserRegistry
  { key: "chairperson",      initialValueKey: "chairperson_user_id", label: "Chairperson",        type: "select",   required: true, options: [], step: 0,
    helper: "Select from registered users — shows name, designation, and organisational unit" },
  { key: "secretary",        initialValueKey: "secretary_user_id", label: "Meeting Secretary",  type: "select",   required: true, options: [], step: 0,
    helper: "Select from registered users" },
  { key: "organizer",        initialValueKey: "organizer_user_id", label: "Meeting Organizer",  type: "select",   required: true, options: [], step: 0,
    helper: "Select from registered users" },
  { key: "confidentiality",  label: "Confidentiality",    type: "select",   required: true, options: CONFIDENTIALITY_LEVELS, defaultValue: "Confidential", step: 0 },
  { key: "purpose",          label: "Meeting Purpose",    type: "textarea", span: true, rows: 2,
    placeholder: "State the primary purpose of this meeting", step: 0 },
  { key: "description",      label: "Description",        type: "textarea", span: true, rows: 3, step: 0 },
  { key: "notes",            label: "Supporting Notes",   type: "textarea", span: true, rows: 3,
    placeholder: "Add supporting notes for the meeting", step: 0 },

  // ── Step 1: Participants (rendered entirely by ParticipantSelectorStep custom renderer) ──
  // No standard form fields — all participant data written via participant_links_json.

  // ── Step 2: Agendas and Documents — rendered by AgendaDocumentStep (stepRenderers[2]) ──
  // No standard form fields here; all handled by the custom renderer.

  // ── Step 3: Meeting Mode and Quorum ───────────────────────────────────────
  { key: "mode",               label: "Meeting Mode",         type: "radio", variant: "segmented", required: true, options: MEETING_MODES, defaultValue: "Physical", span: true, step: 3,
    optionIcons: [MapPin, Video, Laptop] },
  { key: "venue",              label: "Venue",                type: "text",  placeholder: "e.g. Board Room A, Head Office", step: 3,
    condition: { field: "mode", value: ["Physical", "Hybrid"] } },

  // ── Step 4: Review & Schedule (rendered by MeetingReviewPanel; no standard fields needed) ──

  // ── Hidden state-carrier fields for draft restoration ─────────────────────
  // These are never rendered in the UI (condition never matches) but allow
  // buildInitialValuesFromRow to carry draft JSON blobs through to custom renderers.
  { key: "participant_links_json",      label: "", type: "readonly", step: 0, condition: { field: "__never__", value: "__never__" } },
  { key: "selected_agenda_ids_json",    label: "", type: "readonly", step: 0, condition: { field: "__never__", value: "__never__" } },
  { key: "additional_doc_ids_json",     label: "", type: "readonly", step: 0, condition: { field: "__never__", value: "__never__" } },
  { key: "draft_current_step",          label: "", type: "readonly", step: 0, condition: { field: "__never__", value: "__never__" } },
  // Canonical identity and revision are state carriers only, never editable controls.
  { key: "meeting_id", label: "", type: "readonly", step: 0, condition: { field: "__never__", value: "__never__" } },
  { key: "draft_revision", label: "", type: "readonly", step: 0, condition: { field: "__never__", value: "__never__" } },
  { key: "virtual_platform", label: "", type: "readonly", step: 0, condition: { field: "__never__", value: "__never__" } },
  { key: "virtual_link", label: "", type: "readonly", step: 0, condition: { field: "__never__", value: "__never__" } },
];

// ─── Meeting wizard section definitions ──────────────────────────────────────

export const MEETING_FORM_SECTIONS: SectionDef[] = [
  // Step 0: Meeting Details
  { id: "s0-identity",    step: 0, title: "Meeting Identity",     icon: FileText,      fieldKeys: ["meeting_title", "meeting_type", "committee"] },
  { id: "s0-datetime",    step: 0, title: "Date & Time",          icon: CalendarClock, fieldKeys: ["meeting_date", "start_time", "end_time", "time_zone"] },
  { id: "s0-leadership",  step: 0, title: "Meeting Leadership",   icon: Landmark,      fieldKeys: ["chairperson", "secretary", "organizer"] },
  { id: "s0-prefs",       step: 0, title: "Meeting Preferences",  icon: Settings2,     fieldKeys: ["confidentiality"] },
  { id: "s0-purpose",     step: 0, title: "Purpose & Notes",      icon: AlignLeft,     fieldKeys: ["purpose", "description", "notes"] },
  // Step 1: Participants — fully rendered by ParticipantSelectorStep (stepRenderers[1]); no standard sections.
  // Step 2: Agendas and Documents — rendered by AgendaDocumentStep (stepRenderers[2]); no standard sections.
  // Step 3: Meeting Mode and Quorum
  { id: "s3-mode",        step: 3, title: "Location & Access",    icon: MapPin,        fieldKeys: ["mode", "venue"] },
  // Step 4: Review & Schedule — rendered by MeetingReviewPanel (reviewRenderer); no standard sections.
];

// ─── Meeting Template form ────────────────────────────────────────────────────

export const MEETING_TEMPLATE_FORM_FIELDS: FormField[] = [
  { key: "template_name",     label: "Template Name",          type: "text",     required: true, span: true },
  { key: "description",       label: "Description",            type: "textarea", span: true, rows: 3 },
  { key: "meeting_type",      label: "Meeting Type",           type: "select",   required: true, options: MEETING_TYPES },
  { key: "committee",         label: "Governance Body",        type: "select",   options: GOVERNANCE_BODIES },
  { key: "default_duration",  label: "Default Duration (hrs)", type: "number",   placeholder: "e.g. 2" },
  { key: "default_mode",      label: "Default Mode",           type: "select",   options: MEETING_MODES },
  { key: "default_venue",     label: "Default Venue",          type: "text",     placeholder: "e.g. Board Room A" },
  { key: "confidentiality",   label: "Default Confidentiality",type: "select",   options: CONFIDENTIALITY_LEVELS },
  { key: "status",            label: "Status",                 type: "select",   options: ["Active", "Draft", "Archived"], defaultValue: "Active" },
];

// ─── Board Pack form ──────────────────────────────────────────────────────────

export const BOARD_PACK_FORM_FIELDS: FormField[] = [
  { key: "pack_title",        label: "Board Pack Title",       type: "text",     required: true, span: true },
  { key: "meeting_id",        label: "Related Meeting",        type: "text",     required: true, placeholder: "e.g. MTG-2026-0344" },
  { key: "committee",         label: "Governance Body",        type: "select",   options: GOVERNANCE_BODIES },
  { key: "version",           label: "Version",                type: "text",     defaultValue: "V1", placeholder: "e.g. V1" },
  { key: "auto_version",      label: "Auto-number Version",    type: "toggle",   defaultValue: true },
  { key: "include_notice",    label: "Include Meeting Notice", type: "checkbox", defaultValue: true },
  { key: "include_minutes",   label: "Include Previous Minutes",type: "checkbox",defaultValue: true },
  { key: "include_matters",   label: "Include Matters Arising",type: "checkbox", defaultValue: true },
  { key: "confidentiality",   label: "Confidentiality",        type: "select",   options: CONFIDENTIALITY_LEVELS, defaultValue: "Confidential" },
  { key: "publication_date",  label: "Publication Date",       type: "date" },
  { key: "review_deadline",   label: "Review Deadline",        type: "date" },
  { key: "ack_required",      label: "Acknowledgement Required",type: "toggle",  defaultValue: false },
  { key: "change_summary",    label: "Change Summary",         type: "textarea", span: true, rows: 3 },
  { key: "attachments",       label: "Documents",              type: "file",     span: true, maxFiles: 20, maxSizeMB: 50, accept: [".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx"] },
];

// ─── Decision form ────────────────────────────────────────────────────────────

export const DECISION_FORM_FIELDS: FormField[] = [
  { key: "decision_title",    label: "Decision Title",         type: "text",     required: true, span: true },
  { key: "decision_type",     label: "Decision Type",          type: "select",   required: true, options: DECISION_TYPES },
  { key: "source_meeting",    label: "Source Meeting",         type: "text",     placeholder: "e.g. MTG-2026-0344" },
  { key: "agenda_item",       label: "Related Agenda Item",    type: "text",     placeholder: "e.g. AGD-2026-0344-01" },
  { key: "decision_owner",    label: "Decision Owner",         type: "text",     required: true },
  { key: "committee",         label: "Governance Body",        type: "select",   required: true, options: GOVERNANCE_BODIES },
  { key: "effective_date",    label: "Effective Date",         type: "date",     required: true, defaultValue: TODAY },
  { key: "implementation_deadline", label: "Implementation Deadline", type: "date" },
  { key: "financial_impact",  label: "Financial Impact (BDT)", type: "text",     placeholder: "e.g. ৳50,000,000" },
  { key: "priority",          label: "Priority",               type: "select",   options: PRIORITIES, defaultValue: "Normal" },
  { key: "confidentiality",   label: "Confidentiality",        type: "select",   options: CONFIDENTIALITY_LEVELS, defaultValue: "Internal" },
  { key: "decision_text",     label: "Decision Text",          type: "textarea", required: true, span: true, rows: 4, placeholder: "The board hereby decides that…" },
  { key: "implementation_notes", label: "Implementation Notes",type: "textarea", span: true, rows: 3 },
  { key: "attachments",       label: "Supporting Documents",   type: "file",     span: true, maxFiles: 5, maxSizeMB: 10, accept: [".pdf", ".doc", ".docx"] },
];

// ─── Resolution form ──────────────────────────────────────────────────────────

export const RESOLUTION_FORM_FIELDS: FormField[] = [
  { key: "resolution_title",  label: "Resolution Title",       type: "text",     required: true, span: true },
  { key: "resolution_type",   label: "Resolution Type",        type: "select",   required: true, options: ["Ordinary", "Special", "Written", "Circular"] },
  { key: "source_meeting",    label: "Source Meeting",         type: "text",     placeholder: "e.g. MTG-2026-0344" },
  { key: "source_decision",   label: "Related Decision",       type: "text",     placeholder: "e.g. DEC-2026-0044" },
  { key: "committee",         label: "Governance Body",        type: "select",   required: true, options: GOVERNANCE_BODIES },
  { key: "proposed_by",       label: "Proposed By",            type: "text",     required: true },
  { key: "seconded_by",       label: "Seconded By",            type: "text" },
  { key: "voting_method",     label: "Voting Method",          type: "select",   options: ["Simple Majority", "Two-Third Majority", "Unanimous", "Consensus"] },
  { key: "votes_for",         label: "Votes For",              type: "number" },
  { key: "votes_against",     label: "Votes Against",          type: "number" },
  { key: "abstentions",       label: "Abstentions",            type: "number" },
  { key: "effective_date",    label: "Effective Date",         type: "date",     required: true, defaultValue: TODAY },
  { key: "confidentiality",   label: "Confidentiality",        type: "select",   options: CONFIDENTIALITY_LEVELS, defaultValue: "Internal" },
  // Written resolution extra fields
  { key: "circulation_date",  label: "Circulation Date",       type: "date",
    condition: { field: "resolution_type", value: "Written" } },
  { key: "signature_deadline",label: "Signature Deadline",     type: "date",
    condition: { field: "resolution_type", value: "Written" } },
  { key: "resolution_text",   label: "Resolution Text",        type: "textarea", required: true, span: true, rows: 5, placeholder: "The Board of Directors of Convay hereby resolves that…" },
  { key: "attachments",       label: "Supporting Documents",   type: "file",     span: true, maxFiles: 5, maxSizeMB: 10, accept: [".pdf", ".doc", ".docx"] },
];

// ─── Action Item form ─────────────────────────────────────────────────────────

export const ACTION_ITEM_FORM_FIELDS: FormField[] = [
  { key: "action_title",      label: "Action Title",           type: "text",     required: true, span: true },
  { key: "source_meeting",    label: "Source Meeting",         type: "text",     placeholder: "e.g. MTG-2026-0344" },
  { key: "source_decision",   label: "Related Decision",       type: "text",     placeholder: "e.g. DEC-2026-0044" },
  { key: "assigned_to",       label: "Assigned To",            type: "text",     required: true, placeholder: "Name or role" },
  { key: "committee",         label: "Governance Body",        type: "select",   options: GOVERNANCE_BODIES },
  { key: "priority",          label: "Priority",               type: "select",   options: ACTION_PRIORITIES, defaultValue: "Normal" },
  { key: "due_date",          label: "Due Date",               type: "date",     required: true },
  { key: "confidentiality",   label: "Confidentiality",        type: "select",   options: CONFIDENTIALITY_LEVELS, defaultValue: "Internal" },
  { key: "description",       label: "Action Description",     type: "textarea", required: true, span: true, rows: 4, placeholder: "Describe the required action clearly" },
  { key: "expected_outcome",  label: "Expected Outcome",       type: "textarea", span: true, rows: 3 },
  { key: "attachments",       label: "Reference Documents",    type: "file",     span: true, maxFiles: 5, maxSizeMB: 10, accept: [".pdf", ".doc", ".docx"] },
];

// ─── Governance Body form ─────────────────────────────────────────────────────

export const GOVERNANCE_BODY_FORM_FIELDS: FormField[] = [
  { key: "body_name",         label: "Body Name",              type: "text",     required: true, span: true, placeholder: "e.g. Board of Directors" },
  { key: "body_type",         label: "Body Type",              type: "select",   required: true, options: ["Board", "Committee", "Sub-Committee", "Advisory Panel", "Working Group"] },
  { key: "chairperson",       label: "Chairperson",            type: "text",     required: true },
  { key: "secretary",         label: "Secretary",              type: "text" },
  { key: "quorum_requirement",label: "Quorum Requirement",     type: "text",     placeholder: "e.g. 50%+1 or 3 members", helper: "Planning note only. After saving the body, configure its authoritative quorum policy in Administration → Meeting Configuration → Quorum Rules." },
  { key: "voting_method",     label: "Voting Method",          type: "select",   options: ["Simple Majority", "Two-Third Majority", "Unanimous", "Consensus"] },
  { key: "establishment_date",label: "Establishment Date",     type: "date" },
  { key: "status",            label: "Status",                 type: "select",   options: ["Active", "Inactive", "Suspended", "Dissolved"], defaultValue: "Active" },
  { key: "mandate",           label: "Mandate",                type: "textarea", span: true, rows: 4, placeholder: "Describe the purpose and mandate of this governance body" },
  { key: "charter",           label: "Charter / Terms of Reference",type: "file",span: true, maxFiles: 1, maxSizeMB: 10, accept: [".pdf", ".doc", ".docx"], disabled: true, helper: "Secure charter upload is not connected yet. Save the governance body without an attachment; this field remains unavailable until authorized storage integration is verified." },
];

// ─── Designation / Position form ──────────────────────────────────────────────

export const DESIGNATION_FORM_FIELDS: FormField[] = [
  { key: "designation_title", label: "Designation Title",      type: "text",     required: true, span: true },
  { key: "category",          label: "Category",               type: "select",   options: ["Executive", "Non-Executive", "Independent", "External", "Advisory"] },
  { key: "governance_body",   label: "Governance Body",        type: "select",   options: GOVERNANCE_BODIES },
  { key: "level",             label: "Level",                  type: "select",   options: ["Board Level", "Senior Management", "Management", "Staff"] },
  { key: "voting_rights",     label: "Has Voting Rights",      type: "toggle",   defaultValue: true },
  { key: "status",            label: "Status",                 type: "select",   options: ["Active", "Inactive"], defaultValue: "Active" },
  { key: "description",       label: "Role Description",       type: "textarea", span: true, rows: 3 },
];

// ─── Participant Group form ───────────────────────────────────────────────────

export const PARTICIPANT_GROUP_FORM_FIELDS: FormField[] = [
  { key: "group_name",        label: "Group Name",             type: "text",     required: true, span: true },
  { key: "group_type",        label: "Group Type",             type: "select",   required: true, options: ["Static", "Dynamic", "Role-Based"] },
  { key: "description",       label: "Description",            type: "textarea", span: true, rows: 3 },
  { key: "governance_body",   label: "Default Governance Body",type: "select",   options: GOVERNANCE_BODIES },
  { key: "meeting_role",      label: "Default Meeting Role",   type: "select",   options: MEETING_ROLES },
  { key: "voting_eligible",   label: "Voting Eligible",        type: "toggle",   defaultValue: true },
  { key: "status",            label: "Status",                 type: "select",   options: ["Active", "Inactive"], defaultValue: "Active" },
];

// ─── Security Policy form ─────────────────────────────────────────────────────

export const SECURITY_POLICY_FORM_FIELDS: FormField[] = [
  { key: "policy_name",       label: "Policy Name",            type: "text",     required: true, span: true },
  { key: "policy_type",       label: "Policy Type",            type: "select",   required: true, options: ["Access Control", "Data Retention", "Encryption", "Authentication", "Authorization", "Audit"] },
  { key: "applies_to",        label: "Applies To",             type: "multiselect", options: ["All Users", "Board Members", "Secretariat", "Observers", "Administrators"] },
  { key: "effective_date",    label: "Effective Date",         type: "date" },
  { key: "review_date",       label: "Next Review Date",       type: "date" },
  { key: "status",            label: "Status",                 type: "select",   options: ["Active", "Draft", "Under Review", "Archived"], defaultValue: "Draft" },
  { key: "description",       label: "Policy Description",     type: "textarea", required: true, span: true, rows: 5 },
  { key: "attachments",       label: "Policy Document",        type: "file",     span: true, maxFiles: 2, maxSizeMB: 10, accept: [".pdf", ".doc", ".docx"] },
];

// ─── Retention / Legal Hold form ──────────────────────────────────────────────

export const RETENTION_FORM_FIELDS: FormField[] = [
  { key: "policy_name",       label: "Policy Name",            type: "text",     required: true, span: true },
  { key: "entity_type",       label: "Entity Type",            type: "select",   required: true, options: ["Meeting Records", "Minutes", "Resolutions", "Documents", "Attendance Records", "All Records"] },
  { key: "retention_period",  label: "Retention Period",       type: "select",   options: ["1 Year", "2 Years", "3 Years", "5 Years", "7 Years", "10 Years", "Permanent"] },
  { key: "disposal_method",   label: "Disposal Method",        type: "select",   options: ["Secure Delete", "Archive", "Transfer to Records Management"] },
  { key: "legal_basis",       label: "Legal Basis",            type: "textarea", span: true, rows: 3 },
  { key: "effective_date",    label: "Effective Date",         type: "date" },
  { key: "status",            label: "Status",                 type: "select",   options: ["Active", "Draft", "Archived"], defaultValue: "Draft" },
];

// ─── Custom Report form ───────────────────────────────────────────────────────

export const CUSTOM_REPORT_FORM_FIELDS: FormField[] = [
  { key: "report_name",       label: "Report Name",            type: "text",     required: true, span: true },
  { key: "report_type",       label: "Report Type",            type: "select",   required: true, options: ["Meeting Activity", "Decision Tracking", "Action Item Status", "Attendance", "Governance Summary", "Custom"] },
  { key: "data_source",       label: "Data Source",            type: "multiselect", options: ["Meetings", "Decisions", "Resolutions", "Action Items", "Attendance", "Documents"] },
  { key: "from_date",         label: "From Date",              type: "date" },
  { key: "to_date",           label: "To Date",                type: "date" },
  { key: "governance_body",   label: "Governance Body",        type: "select",   options: ["All", ...GOVERNANCE_BODIES] },
  { key: "format",            label: "Export Format",          type: "select",   options: ["PDF", "Excel", "CSV"], defaultValue: "PDF" },
  { key: "description",       label: "Description",            type: "textarea", span: true, rows: 3 },
  { key: "schedule",          label: "Schedule (optional)",    type: "select",   options: ["One-time", "Daily", "Weekly", "Monthly", "Quarterly"] },
];

// ─── Legal Hold form ──────────────────────────────────────────────────────────

export const LEGAL_HOLD_FORM_FIELDS: FormField[] = [
  { key: "hold_title",         label: "Hold Title",             type: "text",     required: true, span: true },
  { key: "reference",          label: "Reference Number",       type: "text",     required: true },
  { key: "legal_matter",       label: "Related Legal Matter",   type: "text",     span: true, placeholder: "Case name, court reference, etc." },
  { key: "record_scope",       label: "Record Scope",           type: "multiselect", options: ["All Meeting Records", "Specific Meeting", "Resolutions", "Documents", "Minutes", "Attendance Records"] },
  { key: "reason",             label: "Reason for Hold",        type: "textarea", required: true, span: true, rows: 4 },
  { key: "custodian",          label: "Custodian / Owner",      type: "text",     required: true },
  { key: "start_date",         label: "Hold Start Date",        type: "date",     required: true },
  { key: "review_date",        label: "Review Date",            type: "date" },
  { key: "release_date",       label: "Anticipated Release Date", type: "date" },
  { key: "recipients",         label: "Notification Recipients",type: "multiselect", options: ["Legal Team", "Compliance", "Records Manager", "CEO", "Board Secretary"] },
  { key: "attachments",        label: "Supporting Attachment",  type: "file",     span: true, maxFiles: 3, maxSizeMB: 10, accept: [".pdf", ".doc", ".docx"] },
  { key: "status",             label: "Status",                 type: "select",   options: ["Active", "Under Review", "Released"], defaultValue: "Active" },
];

// ─── Position form ────────────────────────────────────────────────────────────

export const POSITION_FORM_FIELDS: FormField[] = [
  { key: "position_title",     label: "Position Title",         type: "text",     required: true, span: true },
  { key: "position_code",      label: "Position Code",          type: "text",     required: true, placeholder: "e.g. MD, DMD, SEVP" },
  { key: "position_type",      label: "Position Type",          type: "select",   options: ["Board Position", "Executive Position", "Managerial", "Staff"], defaultValue: "Board Position" },
  { key: "organization_unit",  label: "Organization Unit",      type: "select",   options: ["Head Office", "Board Secretariat", "Executive Office", "Finance", "Operations", "Legal", "Compliance"] },
  { key: "org_level",          label: "Organization Level",     type: "select",   options: ["Board Level", "C-Suite", "Senior Management", "Middle Management", "Staff"] },
  { key: "reports_to",         label: "Reports To",             type: "searchable-select", options: ["Board of Directors", "Chairman", "Managing Director", "DMD", "SEVP", "EVP"] },
  { key: "vacancy_status",     label: "Vacancy Status",         type: "select",   options: ["Filled", "Vacant", "Acting"], defaultValue: "Filled" },
  { key: "description",        label: "Description",            type: "textarea", span: true, rows: 3 },
  { key: "status",             label: "Status",                 type: "select",   options: ["Active", "Inactive"], defaultValue: "Active" },
];

// ─── Motion form ──────────────────────────────────────────────────────────────

export const MOTION_FORM_FIELDS: FormField[] = [
  { key: "motion_title",       label: "Motion Title",           type: "text",     required: true, span: true },
  { key: "motion_text",        label: "Motion Text",            type: "textarea", required: true, span: true, rows: 4 },
  { key: "proposed_by",        label: "Proposed By",            type: "text",     required: true },
  { key: "seconded_by",        label: "Seconded By",            type: "text" },
  { key: "voting_required",    label: "Voting Required",        type: "toggle",   defaultValue: true },
  { key: "amendments",         label: "Amendments (if any)",    type: "textarea", span: true, rows: 2 },
  { key: "notes",              label: "Notes",                  type: "textarea", span: true, rows: 2 },
];

// ─── Minutes form ─────────────────────────────────────────────────────────────

export const MINUTES_FORM_FIELDS: FormField[] = [
  { key: "meeting_id",         label: "Meeting ID",             type: "text",     required: true, placeholder: "e.g. MTG-2026-0001" },
  { key: "meeting_title",      label: "Meeting Title",          type: "text",     required: true },
  { key: "minutes_template",   label: "Minutes Template",       type: "select",   options: ["Standard Board Minutes", "Committee Minutes", "AGM Minutes", "Blank Template"] },
  { key: "minute_taker",       label: "Minute Taker",           type: "text",     required: true },
  { key: "co_authors",         label: "Co-Authors",             type: "text" },
  { key: "quorum_statement",   label: "Quorum Statement",       type: "textarea", span: true, rows: 2, placeholder: "A quorum was present throughout the meeting..." },
  { key: "discussion_summary", label: "Discussion Summary",     type: "textarea", span: true, rows: 6 },
  { key: "notes",              label: "Additional Notes",       type: "textarea", span: true, rows: 3 },
  { key: "next_meeting_date",  label: "Date of Next Meeting",   type: "date" },
  { key: "closing_time",       label: "Meeting Closing Time",   type: "time" },
];

// ─── Action Item: Progress Update form ───────────────────────────────────────

export const PROGRESS_UPDATE_FORM_FIELDS: FormField[] = [
  { key: "progress_pct",       label: "Progress (%)",           type: "number",   required: true, placeholder: "0 – 100" },
  { key: "status",             label: "Current Status",         type: "select",   required: true, options: ["In Progress", "Blocked", "Pending Review", "Overdue"] },
  { key: "update_summary",     label: "Update Summary",         type: "textarea", required: true, span: true, rows: 3 },
  { key: "blocker",            label: "Blocker (if any)",       type: "textarea", span: true, rows: 2 },
  { key: "forecast_date",      label: "Forecast Completion",    type: "date" },
  { key: "evidence",           label: "Evidence / Attachment",  type: "file",     span: true, maxFiles: 3, maxSizeMB: 10, accept: [".pdf", ".doc", ".docx", ".jpg", ".png"] },
];

// ─── Action Item: Extension Request form ─────────────────────────────────────

export const EXTENSION_REQUEST_FORM_FIELDS: FormField[] = [
  { key: "current_due_date",   label: "Current Due Date",       type: "date",     required: true },
  { key: "requested_due_date", label: "Requested New Due Date", type: "date",     required: true },
  { key: "reason",             label: "Reason for Extension",   type: "textarea", required: true, span: true, rows: 3 },
  { key: "delay_impact",       label: "Impact of Delay",        type: "textarea", span: true, rows: 2 },
  { key: "supporting_doc",     label: "Supporting Document",    type: "file",     span: true, maxFiles: 2, maxSizeMB: 10, accept: [".pdf", ".doc", ".docx"] },
  { key: "approver",           label: "Requested Approver",     type: "text" },
];

// ─── Action Item: Completion Submission form ──────────────────────────────────

export const COMPLETION_FORM_FIELDS: FormField[] = [
  { key: "completion_date",    label: "Completion Date",        type: "date",     required: true },
  { key: "outcome",            label: "Outcome",                type: "select",   required: true, options: ["Fully Completed", "Partially Completed", "Completed with Changes", "Superseded"] },
  { key: "completion_summary", label: "Completion Summary",     type: "textarea", required: true, span: true, rows: 3 },
  { key: "evidence",           label: "Completion Evidence",    type: "file",     required: true, span: true, maxFiles: 5, maxSizeMB: 20, accept: [".pdf", ".doc", ".docx", ".jpg", ".png", ".zip"] },
  { key: "final_remarks",      label: "Final Remarks",          type: "textarea", span: true, rows: 2 },
];

// ─── RSVP Record form ─────────────────────────────────────────────────────────

export const RSVP_FORM_FIELDS: FormField[] = [
  { key: "meeting_id",       label: "Meeting ID",               type: "text",     required: true },
  { key: "participant_name", label: "Participant Name",         type: "text",     required: true },
  { key: "response",         label: "RSVP Response",            type: "select",   required: true, options: ["Accepted", "Declined", "Tentative", "Pending"] },
  { key: "response_date",    label: "Response Date",            type: "date",     required: true, defaultValue: TODAY },
  { key: "decline_reason",   label: "Reason for Declining",    type: "textarea", span: true, rows: 2 },
  { key: "proxy_nominee",    label: "Proxy Nominee",            type: "text" },
  { key: "notes",            label: "Additional Notes",         type: "textarea", span: true, rows: 2 },
];


