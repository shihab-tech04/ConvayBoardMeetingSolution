import {
  CONFIDENTIALITY_LEVELS,
  MEETING_MODES,
  MEETING_TYPES,
  TIME_ZONES,
} from "../../../data/boardMeetingData";
import {
  collectStepFields,
  createUniqueId,
  mapWidgetToSqlType,
  type CanonicalStepBinding,
  type StepCapabilityStatus,
  type StepPhaseId,
  type TemplateBuilderDefinition,
  type TemplateBuilderField,
  type TemplateBuilderSection,
  type TemplateBuilderStep,
  type TemplateCatalogOption,
} from "./templateSchema";

export const CATALOG_MEETING_TYPES = [...MEETING_TYPES];
export const CATALOG_MEETING_MODES = [...MEETING_MODES];
export const CATALOG_CONFIDENTIALITY_LEVELS = [...CONFIDENTIALITY_LEVELS];
export const CATALOG_TIME_ZONES = [...TIME_ZONES];

const ALL_PLANNING_ROLES = ["Chairperson", "Company Secretary", "Organizer", "Administrator"];
const GOVERNANCE_ROLES = ["Chairperson", "Company Secretary", "Board Member"];

export const MEETING_STEP_CATALOG: readonly TemplateCatalogOption[] = [
  // ── Planning (MT-01 to MT-16) ───────────────────────────────────────────────
  {
    catalogId: "MT-01",
    phase: "planning",
    title: "Details",
    shortTitle: "Details",
    description:
      "Core meeting identity, date & time window, leadership officers, confidentiality, and supporting purpose notes.",
    iconKey: "calendar",
    handler: "meeting_details_step",
    stepKind: "input",
    componentId: "standard_sections",
    canonicalBinding: "meeting_details",
    allowMultiple: false,
    capabilityStatus: "supported",
    prerequisites: [],
    completionCondition:
      "Title, type, active Board/Committee, schedule window, and active leadership users verified.",
    allowedRoles: ALL_PLANNING_ROLES,
    sections: [
      {
        idPrefix: "identity",
        title: "Meeting Identity",
        iconKey: "file_text",
        fields: [
          {
            key: "meeting_title",
            label: "Meeting Title",
            uiType: "text",
            sqlType: "text",
            width: "full",
            required: true,
            placeholder: "e.g. 344th Board of Directors Meeting",
            locked: true,
          },
          {
            key: "meeting_type",
            label: "Meeting Type",
            uiType: "select",
            sqlType: "select",
            width: "half",
            required: true,
            options: CATALOG_MEETING_TYPES,
            optionsSource: "static",
            locked: true,
          },
          {
            key: "committee",
            label: "Board / Committee",
            uiType: "select",
            sqlType: "select",
            width: "half",
            required: true,
            options: [],
            optionsSource: "governance_bodies",
            helper: "Select an active governance body.",
            locked: true,
          },
        ],
      },
      {
        idPrefix: "datetime",
        title: "Date & Time",
        iconKey: "calendar_clock",
        fields: [
          {
            key: "meeting_date",
            label: "Meeting Date",
            uiType: "date",
            sqlType: "date",
            width: "half",
            required: true,
            locked: true,
          },
          {
            key: "start_time",
            label: "Start Time",
            uiType: "time",
            sqlType: "text",
            width: "half",
            required: true,
            defaultValue: "10:00",
            locked: true,
          },
          {
            key: "end_time",
            label: "End Time",
            uiType: "time",
            sqlType: "text",
            width: "half",
            required: true,
            defaultValue: "13:00",
            locked: true,
          },
          {
            key: "time_zone",
            label: "Time Zone",
            uiType: "select",
            sqlType: "select",
            width: "half",
            required: false,
            options: CATALOG_TIME_ZONES,
            optionsSource: "static",
            defaultValue: "Asia/Dhaka (GMT+6)",
          },
        ],
      },
      {
        idPrefix: "leadership",
        title: "Meeting Leadership",
        iconKey: "landmark",
        fields: [
          {
            key: "chairperson",
            initialValueKey: "chairperson_user_id",
            label: "Chairperson",
            uiType: "select",
            sqlType: "select",
            width: "half",
            required: true,
            options: [],
            optionsSource: "bms_users",
            helper: "Select from active registered users",
            locked: true,
          },
          {
            key: "secretary",
            initialValueKey: "secretary_user_id",
            label: "Meeting Secretary",
            uiType: "select",
            sqlType: "select",
            width: "half",
            required: true,
            options: [],
            optionsSource: "bms_users",
            helper: "Select from active registered users",
            locked: true,
          },
          {
            key: "organizer",
            initialValueKey: "organizer_user_id",
            label: "Meeting Organizer",
            uiType: "select",
            sqlType: "select",
            width: "half",
            required: true,
            options: [],
            optionsSource: "bms_users",
            helper: "Select from active registered users",
            locked: true,
          },
        ],
      },
      {
        idPrefix: "prefs",
        title: "Meeting Preferences",
        iconKey: "settings",
        fields: [
          {
            key: "confidentiality",
            label: "Confidentiality",
            uiType: "select",
            sqlType: "select",
            width: "half",
            required: true,
            options: CATALOG_CONFIDENTIALITY_LEVELS,
            optionsSource: "static",
            defaultValue: "Confidential",
          },
        ],
      },
      {
        idPrefix: "purpose",
        title: "Purpose & Notes",
        iconKey: "align_left",
        fields: [
          {
            key: "purpose",
            label: "Meeting Purpose",
            uiType: "textarea",
            sqlType: "textarea",
            width: "full",
            required: false,
            rows: 2,
            placeholder: "State the primary purpose of this meeting",
          },
          {
            key: "description",
            label: "Description",
            uiType: "textarea",
            sqlType: "textarea",
            width: "full",
            required: false,
            rows: 3,
          },
          {
            key: "notes",
            label: "Supporting Notes",
            uiType: "textarea",
            sqlType: "textarea",
            width: "full",
            required: false,
            rows: 3,
            placeholder: "Add supporting notes for the meeting",
          },
        ],
      },
    ],
  },
  {
    catalogId: "MT-02",
    phase: "planning",
    title: "Meeting Purpose",
    shortTitle: "Purpose",
    description:
      "Capture formal meeting purpose, background summary, and internal supporting notes as a dedicated planning step.",
    iconKey: "align_left",
    handler: "meeting_purpose_step",
    stepKind: "input",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "supported",
    prerequisites: [],
    completionCondition: "Meeting purpose and supporting context recorded.",
    allowedRoles: ALL_PLANNING_ROLES,
    sections: [
      {
        idPrefix: "purpose_step",
        title: "Purpose & Notes",
        iconKey: "align_left",
        fields: [
          {
            key: "purpose",
            label: "Meeting Purpose",
            uiType: "textarea",
            sqlType: "textarea",
            width: "full",
            required: false,
            rows: 2,
            placeholder: "State the primary purpose of this meeting",
          },
          {
            key: "description",
            label: "Description",
            uiType: "textarea",
            sqlType: "textarea",
            width: "full",
            required: false,
            rows: 3,
          },
          {
            key: "notes",
            label: "Supporting Notes",
            uiType: "textarea",
            sqlType: "textarea",
            width: "full",
            required: false,
            rows: 3,
          },
        ],
      },
    ],
  },
  {
    catalogId: "MT-03",
    phase: "planning",
    title: "Governance Body",
    shortTitle: "Governance",
    description:
      "Assign meeting title, type, active Board or Committee, and schedule window as a granular step.",
    iconKey: "landmark",
    handler: "governance_body_step",
    stepKind: "input",
    componentId: "standard_sections",
    canonicalBinding: "meeting_details",
    allowMultiple: false,
    capabilityStatus: "supported",
    prerequisites: [],
    completionCondition: "Active governance body, meeting type, title, and valid schedule verified.",
    allowedRoles: ALL_PLANNING_ROLES,
    sections: [
      {
        idPrefix: "gov_identity",
        title: "Governance Classification",
        iconKey: "landmark",
        fields: [
          {
            key: "meeting_title",
            label: "Meeting Title",
            uiType: "text",
            sqlType: "text",
            width: "full",
            required: true,
            placeholder: "e.g. Q3 Risk Committee Session",
            locked: true,
          },
          {
            key: "meeting_type",
            label: "Meeting Type",
            uiType: "select",
            sqlType: "select",
            width: "half",
            required: true,
            options: CATALOG_MEETING_TYPES,
            optionsSource: "static",
            locked: true,
          },
          {
            key: "committee",
            label: "Board / Committee",
            uiType: "select",
            sqlType: "select",
            width: "half",
            required: true,
            options: [],
            optionsSource: "governance_bodies",
            helper: "Select an active governance body.",
            locked: true,
          },
        ],
      },
      {
        idPrefix: "gov_window",
        title: "Date & Time",
        iconKey: "calendar_clock",
        fields: [
          {
            key: "meeting_date",
            label: "Meeting Date",
            uiType: "date",
            sqlType: "date",
            width: "half",
            required: true,
            locked: true,
          },
          {
            key: "start_time",
            label: "Start Time",
            uiType: "time",
            sqlType: "text",
            width: "half",
            required: true,
            defaultValue: "10:00",
            locked: true,
          },
          {
            key: "end_time",
            label: "End Time",
            uiType: "time",
            sqlType: "text",
            width: "half",
            required: true,
            defaultValue: "13:00",
            locked: true,
          },
          {
            key: "time_zone",
            label: "Time Zone",
            uiType: "select",
            sqlType: "select",
            width: "half",
            required: false,
            options: CATALOG_TIME_ZONES,
            optionsSource: "static",
            defaultValue: "Asia/Dhaka (GMT+6)",
          },
        ],
      },
    ],
  },
  {
    catalogId: "MT-04",
    phase: "planning",
    title: "Meeting Leadership",
    shortTitle: "Leadership",
    description:
      "Designate Chairperson, Meeting Secretary, and Meeting Organizer from active registered users.",
    iconKey: "user_check",
    handler: "meeting_leadership_step",
    stepKind: "input",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "supported",
    prerequisites: [],
    completionCondition: "All three verified governance officer roles assigned.",
    allowedRoles: ALL_PLANNING_ROLES,
    sections: [
      {
        idPrefix: "officers",
        title: "Meeting Officers",
        iconKey: "user_check",
        fields: [
          {
            key: "chairperson",
            initialValueKey: "chairperson_user_id",
            label: "Chairperson",
            uiType: "select",
            sqlType: "select",
            width: "half",
            required: true,
            options: [],
            optionsSource: "bms_users",
            helper: "Select from active registered users",
            locked: true,
          },
          {
            key: "secretary",
            initialValueKey: "secretary_user_id",
            label: "Meeting Secretary",
            uiType: "select",
            sqlType: "select",
            width: "half",
            required: true,
            options: [],
            optionsSource: "bms_users",
            helper: "Select from active registered users",
            locked: true,
          },
          {
            key: "organizer",
            initialValueKey: "organizer_user_id",
            label: "Meeting Organizer",
            uiType: "select",
            sqlType: "select",
            width: "half",
            required: true,
            options: [],
            optionsSource: "bms_users",
            helper: "Select from active registered users",
            locked: true,
          },
        ],
      },
    ],
  },
  {
    catalogId: "MT-05",
    phase: "planning",
    title: "Availability Check",
    shortTitle: "Availability",
    description: "Collect participant availability across candidate dates and compute optimal slot.",
    iconKey: "calendar_days",
    handler: "availability_check_action",
    stepKind: "waiting",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "backend_required",
    unavailableReason:
      "Automated multi-participant availability poll & calendar conflict check requires backend availability poll RPC.",
    prerequisites: ["participants"],
    completionCondition: "Candidate time slot selected by participants.",
    allowedRoles: ALL_PLANNING_ROLES,
    sections: [],
  },
  {
    catalogId: "MT-06",
    phase: "planning",
    title: "Participants",
    shortTitle: "Participants",
    description:
      "Select individuals, governance members, org units, or groups and assign roles, voting, and quorum eligibility.",
    iconKey: "users",
    handler: "participant_selector_step",
    stepKind: "input",
    componentId: "participant_selector",
    canonicalBinding: "participants",
    allowMultiple: false,
    capabilityStatus: "supported",
    prerequisites: ["meeting_details"],
    completionCondition:
      "At least one required and quorum-eligible participant plus verified leadership roster.",
    allowedRoles: ALL_PLANNING_ROLES,
    sections: [
      {
        idPrefix: "roster",
        title: "Participant Roster",
        iconKey: "users",
        fields: [],
      },
    ],
  },
  {
    catalogId: "MT-07",
    phase: "planning",
    title: "Participant Roles",
    shortTitle: "Roles",
    description:
      "Configure proxy nomination rules and attendance role guidance for invited participants.",
    iconKey: "user_plus",
    handler: "participant_roles_step",
    stepKind: "input",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "partial",
    unavailableReason:
      "Role & proxy defaults save on meeting metadata; per-participant roles remain enforced in the Participants matrix.",
    prerequisites: ["participants"],
    completionCondition: "Participant role and proxy rules confirmed.",
    allowedRoles: GOVERNANCE_ROLES,
    sections: [
      {
        idPrefix: "role_rules",
        title: "Participant Role & Proxy Policy",
        iconKey: "user_plus",
        fields: [
          {
            key: "allow_proxy_attendance",
            label: "Allow Proxy Nominations",
            uiType: "toggle",
            sqlType: "checkbox",
            width: "half",
            required: false,
            defaultValue: false,
          },
          {
            key: "proxy_cutoff_hours",
            label: "Proxy Notice Lead (Hours)",
            uiType: "number",
            sqlType: "number",
            width: "half",
            required: false,
            placeholder: "e.g. 24",
          },
        ],
      },
    ],
  },
  {
    catalogId: "MT-08",
    phase: "planning",
    title: "Mode & Quorum",
    shortTitle: "Mode & Quorum",
    description:
      "Select Physical, Virtual (LiveKit), or Hybrid mode, configure venue access, and preview quorum rules.",
    iconKey: "settings",
    handler: "mode_quorum_step",
    stepKind: "input",
    componentId: "mode_quorum_panel",
    canonicalBinding: "mode_quorum",
    allowMultiple: false,
    capabilityStatus: "supported",
    prerequisites: ["meeting_details", "participants"],
    completionCondition: "Valid meeting mode and physical/hybrid venue configured.",
    allowedRoles: ALL_PLANNING_ROLES,
    sections: [
      {
        idPrefix: "mode",
        title: "Location & Access",
        iconKey: "map_pin",
        fields: [
          {
            key: "mode",
            label: "Meeting Mode",
            uiType: "radio",
            sqlType: "select",
            variant: "segmented",
            width: "full",
            required: true,
            options: CATALOG_MEETING_MODES,
            optionsSource: "static",
            defaultValue: "Physical",
            locked: true,
          },
          {
            key: "venue",
            label: "Venue",
            uiType: "text",
            sqlType: "text",
            width: "half",
            required: false,
            placeholder: "e.g. Board Room A, Head Office",
            condition: {
              fieldKey: "mode",
              operator: "in",
              value: ["Physical", "Hybrid"],
            },
            locked: true,
          },
        ],
      },
    ],
  },
  {
    catalogId: "MT-09",
    phase: "planning",
    title: "Confidentiality & Access",
    shortTitle: "Confidentiality",
    description:
      "Set meeting confidentiality classification and access guidance as a dedicated planning step.",
    iconKey: "lock",
    handler: "confidentiality_access_step",
    stepKind: "input",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "supported",
    prerequisites: [],
    completionCondition: "Confidentiality classification confirmed.",
    allowedRoles: ALL_PLANNING_ROLES,
    sections: [
      {
        idPrefix: "security_access",
        title: "Classification & Access",
        iconKey: "lock",
        fields: [
          {
            key: "confidentiality",
            label: "Confidentiality",
            uiType: "select",
            sqlType: "select",
            width: "half",
            required: true,
            options: CATALOG_CONFIDENTIALITY_LEVELS,
            optionsSource: "static",
            defaultValue: "Confidential",
          },
          {
            key: "watermark_documents",
            label: "Require Watermarked View",
            uiType: "toggle",
            sqlType: "checkbox",
            width: "half",
            required: false,
            defaultValue: true,
          },
        ],
      },
    ],
  },
  {
    catalogId: "MT-10",
    phase: "planning",
    title: "Agendas",
    shortTitle: "Agendas",
    description:
      "Attach approved agenda items, inspect linked papers, and manage supporting documents and access checks.",
    iconKey: "layers",
    handler: "agenda_document_step",
    stepKind: "input",
    componentId: "agenda_document_selector",
    canonicalBinding: "agendas_documents",
    allowMultiple: false,
    capabilityStatus: "supported",
    prerequisites: ["participants"],
    completionCondition:
      "Zero document access conflicts; any selected agendas are Approved and Meeting Ready.",
    allowedRoles: ALL_PLANNING_ROLES,
    sections: [
      {
        idPrefix: "agendas",
        title: "Agenda Items & Documents",
        iconKey: "layers",
        fields: [],
      },
    ],
  },
  {
    catalogId: "MT-11",
    phase: "planning",
    title: "Supporting Documents",
    shortTitle: "Documents",
    description:
      "Configure supporting paper distribution lead time, confidentiality watermark guidance, and secretariat access remarks.",
    iconKey: "file_text",
    handler: "supporting_documents_step",
    stepKind: "input",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "partial",
    unavailableReason:
      "Distribution guidance saves on meeting metadata; file attachments and library linking run in the Agendas step.",
    prerequisites: [],
    completionCondition: "Supporting paper distribution lead time and access notes recorded.",
    allowedRoles: ALL_PLANNING_ROLES,
    sections: [
      {
        idPrefix: "doc_guidance",
        title: "Document Handling Guidance",
        iconKey: "file_text",
        fields: [
          {
            key: "doc_distribution_lead_days",
            label: "Paper Distribution Lead (Days)",
            uiType: "number",
            sqlType: "number",
            width: "half",
            required: false,
            placeholder: "e.g. 7",
            helper: "Minimum calendar days before the meeting to circulate board papers (0–90).",
            validation: { min: 0, max: 90 },
          },
          {
            key: "doc_require_confidential_watermark",
            label: "Watermark Confidential Papers",
            uiType: "toggle",
            sqlType: "checkbox",
            width: "half",
            required: false,
            defaultValue: false,
          },
          {
            key: "doc_access_note",
            label: "Document Access Remarks",
            uiType: "textarea",
            sqlType: "textarea",
            width: "full",
            required: false,
            rows: 2,
          },
        ],
      },
    ],
  },
  {
    catalogId: "MT-12",
    phase: "planning",
    title: "Previous Meeting Review",
    shortTitle: "Prev. Review",
    description:
      "Link prior meeting minutes and unresolved matters arising from earlier sessions.",
    iconKey: "book_open",
    handler: "previous_meeting_review_step",
    stepKind: "input",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "backend_required",
    unavailableReason:
      "Automated linkage of prior minutes and matters arising requires backend cross-meeting history RPC.",
    prerequisites: ["meeting_details"],
    completionCondition: "Prior minutes linked or marked not applicable.",
    allowedRoles: GOVERNANCE_ROLES,
    sections: [],
  },
  {
    catalogId: "MT-13",
    phase: "planning",
    title: "Board Pack",
    shortTitle: "Board Pack",
    description:
      "Configure notice, previous minutes, change summary, and acknowledgement deadline options for compiled board packs.",
    iconKey: "package",
    handler: "board_pack_config_step",
    stepKind: "input",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "partial",
    unavailableReason:
      "Pack options save on meeting metadata; automated PDF binder assembly requires backend document assembly.",
    prerequisites: ["agendas_documents"],
    completionCondition: "Board pack compilation and acknowledgement options selected.",
    allowedRoles: ALL_PLANNING_ROLES,
    sections: [
      {
        idPrefix: "pack_opts",
        title: "Pack Inclusions & Draft Creation",
        iconKey: "package",
        fields: [
          {
            key: "pack_include_notice",
            label: "Include Meeting Notice",
            uiType: "checkbox",
            sqlType: "checkbox",
            width: "half",
            required: false,
            defaultValue: true,
          },
          {
            key: "pack_include_previous_minutes",
            label: "Include Previous Minutes",
            uiType: "checkbox",
            sqlType: "checkbox",
            width: "half",
            required: false,
            defaultValue: true,
          },
          {
            key: "pack_include_matters",
            label: "Include Matters Arising",
            uiType: "checkbox",
            sqlType: "checkbox",
            width: "half",
            required: false,
            defaultValue: true,
          },
          {
            key: "create_board_pack_draft",
            label: "Create Board Pack Draft on Save",
            uiType: "toggle",
            sqlType: "checkbox",
            width: "half",
            required: false,
            defaultValue: false,
            helper: "Creates a V1 draft board pack linked to this meeting after confirmed save.",
          },
          {
            key: "board_pack_title",
            label: "Board Pack Title",
            uiType: "text",
            sqlType: "text",
            width: "full",
            required: false,
            placeholder: "e.g. 344th Board Meeting Pack (defaults to meeting title + Board Pack)",
            validation: { maxLength: 240 },
            condition: {
              fieldKey: "create_board_pack_draft",
              operator: "equals",
              value: true,
            },
          },
          {
            key: "pack_ack_required",
            label: "Acknowledgement Required",
            uiType: "toggle",
            sqlType: "checkbox",
            width: "half",
            required: false,
            defaultValue: false,
          },
          {
            key: "pack_ack_deadline",
            label: "Acknowledgement Deadline",
            uiType: "date",
            sqlType: "date",
            width: "half",
            required: false,
            helper: "Due date for director acknowledgement (on or before meeting date).",
            condition: {
              fieldKey: "pack_ack_required",
              operator: "equals",
              value: true,
            },
          },
          {
            key: "pack_change_summary",
            label: "Board Pack Change Summary",
            uiType: "textarea",
            sqlType: "textarea",
            width: "full",
            required: false,
            rows: 2,
            placeholder: "Summarize key updates or newly added papers in this board pack.",
          },
        ],
      },
    ],
  },
  {
    catalogId: "MT-14",
    phase: "planning",
    title: "Voting Configuration",
    shortTitle: "Voting Config",
    description:
      "Define default voting method, approval threshold, abstention policy, and chair casting vote preferences for motions.",
    iconKey: "vote",
    handler: "voting_configuration_step",
    stepKind: "input",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "partial",
    unavailableReason:
      "Voting defaults save with meeting metadata; live vote tallying runs during active sessions.",
    prerequisites: ["participants"],
    completionCondition: "Voting policy preferences selected.",
    allowedRoles: GOVERNANCE_ROLES,
    sections: [
      {
        idPrefix: "voting_cfg",
        title: "Voting & Threshold Rules",
        iconKey: "vote",
        fields: [
          {
            key: "default_voting_method",
            label: "Default Voting Method",
            uiType: "select",
            sqlType: "select",
            width: "half",
            required: false,
            options: ["Show of Hands", "Voice Vote", "Electronic Vote", "Roll Call"],
            optionsSource: "static",
            defaultValue: "Electronic Vote",
          },
          {
            key: "default_approval_threshold",
            label: "Approval Threshold",
            uiType: "select",
            sqlType: "select",
            width: "half",
            required: false,
            options: ["Simple Majority (>50%)", "Two-Thirds Majority (>66%)", "Unanimous"],
            optionsSource: "static",
            defaultValue: "Simple Majority (>50%)",
          },
          {
            key: "allow_abstentions",
            label: "Allow Abstentions",
            uiType: "toggle",
            sqlType: "checkbox",
            width: "half",
            required: false,
            defaultValue: true,
          },
          {
            key: "casting_vote_chair",
            label: "Chair Casting Vote on Tie",
            uiType: "toggle",
            sqlType: "checkbox",
            width: "half",
            required: false,
            defaultValue: false,
            helper: "Chairperson may cast a deciding vote on tied motions.",
          },
        ],
      },
    ],
  },
  {
    catalogId: "MT-15",
    phase: "planning",
    title: "Approval Configuration",
    shortTitle: "Approval Config",
    description:
      "Record pre-schedule approval sign-off requirement, designated reviewer route, and submission remarks.",
    iconKey: "check_circle",
    handler: "approval_configuration_step",
    stepKind: "input",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "partial",
    unavailableReason:
      "Captures submission remarks; multi-stage pre-schedule approval routing requires backend state machine.",
    prerequisites: ["meeting_details"],
    completionCondition: "Approval configuration saved.",
    allowedRoles: ALL_PLANNING_ROLES,
    sections: [
      {
        idPrefix: "approval_cfg",
        title: "Approval Preferences",
        iconKey: "check_circle",
        fields: [
          {
            key: "require_pre_schedule_signoff",
            label: "Require Pre-Schedule Sign-off",
            uiType: "toggle",
            sqlType: "checkbox",
            width: "half",
            required: false,
            defaultValue: false,
          },
          {
            key: "approver_guidance",
            label: "Designated Reviewer Route",
            uiType: "select",
            sqlType: "select",
            width: "half",
            required: true,
            options: [
              "Chairperson & Secretary",
              "Chairperson Only",
              "Committee Chair",
              "Board Secretariat",
            ],
            optionsSource: "static",
            defaultValue: "Chairperson & Secretary",
            condition: {
              fieldKey: "require_pre_schedule_signoff",
              operator: "equals",
              value: true,
            },
          },
          {
            key: "approval_submission_note",
            label: "Submission Remarks",
            uiType: "textarea",
            sqlType: "textarea",
            width: "full",
            required: false,
            rows: 2,
          },
        ],
      },
    ],
  },
  {
    catalogId: "MT-16",
    phase: "planning",
    title: "Review",
    shortTitle: "Review",
    description:
      "Inspect full meeting summary, resolve cross-step scheduling blockers, and schedule the meeting.",
    iconKey: "clipboard_check",
    handler: "meeting_review_step",
    stepKind: "action",
    componentId: "review_schedule",
    canonicalBinding: "review_schedule",
    allowMultiple: false,
    capabilityStatus: "supported",
    prerequisites: ["meeting_details", "participants", "mode_quorum"],
    completionCondition: "Zero scheduling blockers across active template sections.",
    allowedRoles: ALL_PLANNING_ROLES,
    sections: [
      {
        idPrefix: "review",
        title: "Readiness & Summary",
        iconKey: "clipboard_check",
        fields: [],
      },
    ],
  },

  // ── Pre-meeting (MT-17 to MT-25) ────────────────────────────────────────────
  {
    catalogId: "MT-17",
    phase: "invitations",
    title: "Meeting Approval",
    shortTitle: "Approval",
    description: "Route planned meeting through designated internal approvers before dispatch.",
    iconKey: "shield_check",
    handler: "meeting_approval_action",
    stepKind: "waiting",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "backend_required",
    unavailableReason:
      "Requires backend multi-approver meeting workflow gate and audit state machine.",
    prerequisites: ["meeting_details"],
    completionCondition: "Meeting approved by designated authority.",
    allowedRoles: GOVERNANCE_ROLES,
    sections: [],
  },
  {
    catalogId: "MT-18",
    phase: "invitations",
    title: "Schedule Meeting",
    shortTitle: "Schedule",
    description: "Set invitation notice date, RSVP deadline, and board pack release dates.",
    iconKey: "calendar_plus",
    handler: "schedule_meeting_action",
    stepKind: "action",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "partial",
    unavailableReason:
      "Invitation and deadline dates save on bms.meetings; automated ICS dispatch requires backend worker.",
    prerequisites: ["meeting_details", "participants"],
    completionCondition: "Publication and RSVP timeline dates recorded.",
    allowedRoles: ALL_PLANNING_ROLES,
    sections: [
      {
        idPrefix: "invite_dates",
        title: "Notice & RSVP Timeline",
        iconKey: "calendar_plus",
        fields: [
          {
            key: "invitation_date",
            label: "Invitation Date",
            uiType: "date",
            sqlType: "date",
            width: "half",
            required: false,
          },
          {
            key: "rsvp_deadline",
            label: "RSVP Deadline",
            uiType: "date",
            sqlType: "date",
            width: "half",
            required: false,
          },
          {
            key: "board_pack_date",
            label: "Board Pack Release Date",
            uiType: "date",
            sqlType: "date",
            width: "half",
            required: false,
          },
        ],
      },
    ],
  },
  {
    catalogId: "MT-19",
    phase: "invitations",
    title: "Send Invitation",
    shortTitle: "Send Invite",
    description: "Dispatch formal meeting notices and calendar invites to confirmed participants.",
    iconKey: "send",
    handler: "send_invitation_action",
    stepKind: "action",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "backend_required",
    unavailableReason:
      "Requires server-side email & ICS calendar invitation delivery worker.",
    prerequisites: ["participants"],
    completionCondition: "Invitations dispatched and logged.",
    allowedRoles: ALL_PLANNING_ROLES,
    sections: [],
  },
  {
    catalogId: "MT-20",
    phase: "invitations",
    title: "RSVP & Responses",
    shortTitle: "RSVP",
    description: "Collect acceptances, declines, and proxy nominations from invited participants.",
    iconKey: "message_square",
    handler: "rsvp_tracking_wait",
    stepKind: "waiting",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "backend_required",
    unavailableReason:
      "Requires automated RSVP response portal and live aggregation RPC.",
    prerequisites: ["participants"],
    completionCondition: "RSVP cutoff reached or all responses recorded.",
    allowedRoles: ALL_PLANNING_ROLES,
    sections: [],
  },
  {
    catalogId: "MT-21",
    phase: "invitations",
    title: "Confirm Participants",
    shortTitle: "Confirm Roster",
    description: "Finalize confirmed attendees and proxy alternates prior to material release.",
    iconKey: "user_check",
    handler: "confirm_participants_action",
    stepKind: "action",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "backend_required",
    unavailableReason:
      "Requires backend finalized participant confirmation & proxy verification gate.",
    prerequisites: ["participants"],
    completionCondition: "Confirmed roster locked.",
    allowedRoles: GOVERNANCE_ROLES,
    sections: [],
  },
  {
    catalogId: "MT-22",
    phase: "invitations",
    title: "Publish Meeting Materials",
    shortTitle: "Publish Pack",
    description: "Distribute finalized agenda packet and board documents to confirmed participants.",
    iconKey: "package",
    handler: "publish_materials_action",
    stepKind: "action",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "backend_required",
    unavailableReason:
      "Requires backend board pack compilation, sealing, and distribution RPC.",
    prerequisites: ["agendas_documents"],
    completionCondition: "Meeting materials published to recipients.",
    allowedRoles: ALL_PLANNING_ROLES,
    sections: [],
  },
  {
    catalogId: "MT-23",
    phase: "invitations",
    title: "Document Acknowledgement",
    shortTitle: "Doc Ack",
    description: "Track director read-receipts and confidentiality acknowledgements for board papers.",
    iconKey: "file_check",
    handler: "document_ack_wait",
    stepKind: "waiting",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "backend_required",
    unavailableReason:
      "Requires backend director read-receipt & pre-meeting acknowledgement gate RPC.",
    prerequisites: ["agendas_documents"],
    completionCondition: "Required document acknowledgements recorded.",
    allowedRoles: GOVERNANCE_ROLES,
    sections: [],
  },
  {
    catalogId: "MT-24",
    phase: "invitations",
    title: "Meeting Reminders",
    shortTitle: "Reminders",
    description: "Schedule automated reminder notifications ahead of meeting start time.",
    iconKey: "bell",
    handler: "meeting_reminders_action",
    stepKind: "action",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "backend_required",
    unavailableReason:
      "Requires scheduled background reminder notification worker and delivery log RPC.",
    prerequisites: ["participants"],
    completionCondition: "Reminder schedule queued.",
    allowedRoles: ALL_PLANNING_ROLES,
    sections: [],
  },
  {
    catalogId: "MT-25",
    phase: "invitations",
    title: "Readiness Check",
    shortTitle: "Readiness",
    description: "Verify quorum forecast, papers, and virtual room health before opening session.",
    iconKey: "shield_alert",
    handler: "readiness_check_action",
    stepKind: "action",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "backend_required",
    unavailableReason:
      "Requires backend pre-call-to-order readiness verification & host unlock RPC.",
    prerequisites: ["mode_quorum"],
    completionCondition: "Pre-meeting readiness verified.",
    allowedRoles: GOVERNANCE_ROLES,
    sections: [],
  },

  // ── During meeting (MT-26 to MT-33) ─────────────────────────────────────────
  {
    catalogId: "MT-26",
    phase: "during_meeting",
    title: "Start Meeting",
    shortTitle: "Start",
    description: "Call the meeting to order and open the live audio/video meeting session.",
    iconKey: "video",
    handler: "start_meeting_action",
    stepKind: "action",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "backend_required",
    unavailableReason:
      "Live meeting session start & LiveKit room lifecycle control runs inside Live Meeting.",
    prerequisites: ["mode_quorum"],
    completionCondition: "Session started by Chairperson or host.",
    allowedRoles: GOVERNANCE_ROLES,
    sections: [],
  },
  {
    catalogId: "MT-27",
    phase: "during_meeting",
    title: "Attendance",
    shortTitle: "Attendance",
    description: "Record present, remote, late, proxy, and excused status for participants.",
    iconKey: "user_check",
    handler: "attendance_action",
    stepKind: "input",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "backend_required",
    unavailableReason:
      "Requires live session attendance roll-call & check-in ledger RPC.",
    prerequisites: ["participants"],
    completionCondition: "Attendance roll call recorded.",
    allowedRoles: GOVERNANCE_ROLES,
    sections: [],
  },
  {
    catalogId: "MT-28",
    phase: "during_meeting",
    title: "Quorum Verification",
    shortTitle: "Quorum Verify",
    description: "Verify and log live quorum checkpoints against active governance quorum rules.",
    iconKey: "shield_check",
    handler: "quorum_verification_action",
    stepKind: "action",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "backend_required",
    unavailableReason:
      "Requires real-time session quorum checkpoint attestation RPC.",
    prerequisites: ["mode_quorum"],
    completionCondition: "Quorum status verified and logged.",
    allowedRoles: GOVERNANCE_ROLES,
    sections: [],
  },
  {
    catalogId: "MT-29",
    phase: "during_meeting",
    title: "Conflict of Interest",
    shortTitle: "Conflicts",
    description: "Record participant conflict disclosures and agenda-item recusal status.",
    iconKey: "scale",
    handler: "conflict_of_interest_step",
    stepKind: "input",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "backend_required",
    unavailableReason:
      "Requires live conflict-of-interest register attestation & recusal lock RPC.",
    prerequisites: ["participants"],
    completionCondition: "Conflict declarations recorded.",
    allowedRoles: GOVERNANCE_ROLES,
    sections: [],
  },
  {
    catalogId: "MT-30",
    phase: "during_meeting",
    title: "Agenda Discussion",
    shortTitle: "Discussion",
    description: "Track live agenda item progression, presenter notes, and timed discussion.",
    iconKey: "list_checks",
    handler: "agenda_discussion_action",
    stepKind: "action",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "backend_required",
    unavailableReason:
      "Requires live agenda timer, speaker queue, and discussion log RPC.",
    prerequisites: ["agendas_documents"],
    completionCondition: "All active agenda items discussed or deferred.",
    allowedRoles: GOVERNANCE_ROLES,
    sections: [],
  },
  {
    catalogId: "MT-31",
    phase: "during_meeting",
    title: "Voting & Resolutions",
    shortTitle: "Voting",
    description: "Execute formal motions, collect votes, and record official resolution outcomes.",
    iconKey: "vote",
    handler: "voting_resolutions_action",
    stepKind: "action",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "backend_required",
    unavailableReason:
      "Requires live sealed ballot & resolution tally verification RPC.",
    prerequisites: ["participants", "agendas_documents"],
    completionCondition: "Motions tallied and resolutions recorded.",
    allowedRoles: GOVERNANCE_ROLES,
    sections: [],
  },
  {
    catalogId: "MT-32",
    phase: "during_meeting",
    title: "Action Assignment",
    shortTitle: "Actions",
    description: "Create and assign live meeting action items with owners and due dates.",
    iconKey: "clipboard_check",
    handler: "action_assignment_action",
    stepKind: "input",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "backend_required",
    unavailableReason:
      "Requires live meeting decision-to-action-item creation RPC.",
    prerequisites: ["participants"],
    completionCondition: "Assigned actions logged.",
    allowedRoles: ALL_PLANNING_ROLES,
    sections: [],
  },
  {
    catalogId: "MT-33",
    phase: "during_meeting",
    title: "End Meeting",
    shortTitle: "End Meeting",
    description: "Formally adjourn the session, close attendance, and seal live recordings.",
    iconKey: "door_closed",
    handler: "end_meeting_action",
    stepKind: "action",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "backend_required",
    unavailableReason:
      "Requires backend session adjournment, recording seal, and attendance close RPC.",
    prerequisites: [],
    completionCondition: "Meeting adjourned cleanly.",
    allowedRoles: GOVERNANCE_ROLES,
    sections: [],
  },

  // ── Post-meeting (MT-34 to MT-40) ───────────────────────────────────────────
  {
    catalogId: "MT-34",
    phase: "post_meeting",
    title: "Prepare Minutes",
    shortTitle: "Prep Minutes",
    description: "Draft official meeting minutes from agenda items, decisions, and transcript logs.",
    iconKey: "book_open",
    handler: "prepare_minutes_action",
    stepKind: "input",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "backend_required",
    unavailableReason:
      "Requires post-meeting minutes drafting & transcript assembly RPC.",
    prerequisites: [],
    completionCondition: "Draft minutes submitted for review.",
    allowedRoles: GOVERNANCE_ROLES,
    sections: [],
  },
  {
    catalogId: "MT-35",
    phase: "post_meeting",
    title: "Minutes Review",
    shortTitle: "Rev. Minutes",
    description: "Circulate draft minutes for Secretary and Board Member review comments.",
    iconKey: "pen_tool",
    handler: "minutes_review_wait",
    stepKind: "waiting",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "backend_required",
    unavailableReason:
      "Requires sequential minutes review & redline comment workflow RPC.",
    prerequisites: [],
    completionCondition: "Review cycle completed.",
    allowedRoles: GOVERNANCE_ROLES,
    sections: [],
  },
  {
    catalogId: "MT-36",
    phase: "post_meeting",
    title: "Minutes Approval",
    shortTitle: "Approve Min.",
    description: "Obtain formal sign-off on finalized minutes from the Chairperson and Secretary.",
    iconKey: "check_circle",
    handler: "minutes_approval_wait",
    stepKind: "waiting",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "backend_required",
    unavailableReason:
      "Requires Chairperson & Secretary minutes sign-off RPC.",
    prerequisites: [],
    completionCondition: "Minutes approved and signed.",
    allowedRoles: GOVERNANCE_ROLES,
    sections: [],
  },
  {
    catalogId: "MT-37",
    phase: "post_meeting",
    title: "Publish Minutes",
    shortTitle: "Pub. Minutes",
    description: "Publish approved minutes to authorized participants and the permanent register.",
    iconKey: "send",
    handler: "publish_minutes_action",
    stepKind: "action",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "backend_required",
    unavailableReason:
      "Requires minutes distribution & archive publication RPC.",
    prerequisites: [],
    completionCondition: "Approved minutes published.",
    allowedRoles: GOVERNANCE_ROLES,
    sections: [],
  },
  {
    catalogId: "MT-38",
    phase: "post_meeting",
    title: "Action Follow-up",
    shortTitle: "Follow-up",
    description: "Monitor completion updates and overdue escalations on post-meeting action items.",
    iconKey: "list_checks",
    handler: "action_followup_wait",
    stepKind: "waiting",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "backend_required",
    unavailableReason:
      "Requires automated action item tracking & overdue escalation worker.",
    prerequisites: [],
    completionCondition: "Action items tracked to closure.",
    allowedRoles: ALL_PLANNING_ROLES,
    sections: [],
  },
  {
    catalogId: "MT-39",
    phase: "post_meeting",
    title: "Meeting Feedback",
    shortTitle: "Feedback",
    description: "Collect post-meeting effectiveness feedback from directors and participants.",
    iconKey: "bar_chart",
    handler: "meeting_feedback_action",
    stepKind: "input",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "backend_required",
    unavailableReason:
      "Requires post-meeting director effectiveness survey collection & anonymity RPC.",
    prerequisites: [],
    completionCondition: "Feedback window closed.",
    allowedRoles: GOVERNANCE_ROLES,
    sections: [],
  },
  {
    catalogId: "MT-40",
    phase: "post_meeting",
    title: "Archive Meeting",
    shortTitle: "Archive",
    description: "Seal signed minutes, resolutions, attendance, and papers into immutable archive.",
    iconKey: "archive",
    handler: "archive_meeting_action",
    stepKind: "action",
    componentId: "standard_sections",
    allowMultiple: false,
    capabilityStatus: "backend_required",
    unavailableReason:
      "Requires immutable archival sealing & retention lock RPC.",
    prerequisites: [],
    completionCondition: "Meeting package archived.",
    allowedRoles: GOVERNANCE_ROLES,
    sections: [],
  },

  // ── Option 41: Create Custom Step (MT-41) ──────────────────────────────────
  {
    catalogId: "MT-41",
    phase: "planning",
    title: "Create Custom Step",
    shortTitle: "Custom Step",
    description:
      "Add a tailored workflow step with custom sections, fields, conditional rules, and half/full grid layout.",
    iconKey: "plus_square",
    handler: "custom_sections_step",
    stepKind: "input",
    componentId: "standard_sections",
    allowMultiple: true,
    capabilityStatus: "supported",
    prerequisites: [],
    completionCondition: "All required custom fields in this step completed.",
    allowedRoles: ALL_PLANNING_ROLES,
    sections: [
      {
        idPrefix: "custom_section",
        title: "General Information",
        iconKey: "layers",
        fields: [],
      },
    ],
  },
];

export function getCatalogOption(catalogId: string): TemplateCatalogOption | undefined {
  return MEETING_STEP_CATALOG.find((item) => item.catalogId === catalogId);
}

export function getAddedCanonicalBindings(
  steps: readonly TemplateBuilderStep[],
): Set<CanonicalStepBinding> {
  const bindings = new Set<CanonicalStepBinding>();
  for (const step of steps) {
    if (step.canonicalBinding) bindings.add(step.canonicalBinding);
  }
  return bindings;
}

export function canAddCatalogStep(
  option: TemplateCatalogOption,
  existingSteps: readonly TemplateBuilderStep[],
): { allowed: boolean; reason?: string } {
  if (option.capabilityStatus === "backend_required") {
    return {
      allowed: false,
      reason:
        option.unavailableReason ??
        "Backend service support is required before enabling this step.",
    };
  }
  if (!option.allowMultiple && option.canonicalBinding) {
    const existing = existingSteps.find((s) => s.canonicalBinding === option.canonicalBinding);
    if (existing) {
      return {
        allowed: false,
        reason: `"${existing.title}" already provides this workflow step in the template.`,
      };
    }
  }
  if (!option.allowMultiple && option.catalogId !== "MT-41") {
    const existingByCatalog = existingSteps.find((s) => s.catalogId === option.catalogId);
    if (existingByCatalog) {
      return {
        allowed: false,
        reason: `"${existingByCatalog.title}" is already added to this template.`,
      };
    }
    const existingFieldKeys = new Set(
      existingSteps.flatMap((s) => collectStepFields(s).map((f) => f.key)),
    );
    for (const sec of option.sections) {
      for (const f of sec.fields) {
        if (existingFieldKeys.has(f.key)) {
          const owner = existingSteps.find((s) =>
            collectStepFields(s).some((ef) => ef.key === f.key),
          );
          return {
            allowed: false,
            reason: `Field "${f.label}" (${f.key}) is already included in "${owner?.title ?? "another step"}".`,
          };
        }
      }
    }
  }
  if (existingSteps.length >= 20) {
    return {
      allowed: false,
      reason: "A meeting template can include up to 20 steps.",
    };
  }
  return { allowed: true };
}

export interface CloneStepOverrides {
  title?: string;
  shortTitle?: string;
  description?: string;
  phase?: StepPhaseId;
}

export function cloneStepFromCatalog(
  catalogId: string,
  existingSteps: readonly TemplateBuilderStep[],
  overrides?: CloneStepOverrides,
): TemplateBuilderStep {
  const option = getCatalogOption(catalogId);
  if (!option) {
    throw new Error(`Unknown template step option: ${catalogId}`);
  }
  const check = canAddCatalogStep(option, existingSteps);
  if (!check.allowed) {
    throw new Error(check.reason ?? "This step cannot be added.");
  }

  const usedStepIds = new Set(existingSteps.map((s) => s.id));
  const stepPrefix = option.catalogId === "MT-41" ? "custom_step" : option.catalogId.toLowerCase();
  const stepId = createUniqueId(stepPrefix, usedStepIds);

  const usedSectionIds = new Set(
    existingSteps.flatMap((s) => s.sections.map((sec) => sec.id)),
  );
  const usedFieldIds = new Set(
    existingSteps.flatMap((s) => s.sections.flatMap((sec) => sec.fields.map((f) => f.id))),
  );
  const usedFieldKeys = new Set(
    existingSteps.flatMap((s) => s.sections.flatMap((sec) => sec.fields.map((f) => f.key))),
  );

  const sections: TemplateBuilderSection[] = option.sections.map((secTemplate) => {
    const sectionId = createUniqueId(`${stepId}_${secTemplate.idPrefix}`, usedSectionIds);
    usedSectionIds.add(sectionId);
    const fields: TemplateBuilderField[] = secTemplate.fields.map((fieldTemplate) => {
      if (usedFieldKeys.has(fieldTemplate.key)) {
        throw new Error(
          `Cannot clone step "${option.title}" because canonical field "${fieldTemplate.key}" already exists.`,
        );
      }
      usedFieldKeys.add(fieldTemplate.key);
      const fieldId = createUniqueId(fieldTemplate.key || "field", usedFieldIds);
      usedFieldIds.add(fieldId);
      return {
        ...fieldTemplate,
        id: fieldId,
        key: fieldTemplate.key,
        sqlType: mapWidgetToSqlType(fieldTemplate.uiType),
        options: fieldTemplate.options ? [...fieldTemplate.options] : undefined,
        condition: fieldTemplate.condition ? { ...fieldTemplate.condition } : undefined,
        validation: fieldTemplate.validation ? { ...fieldTemplate.validation } : undefined,
      };
    });
    return {
      id: sectionId,
      title: secTemplate.title,
      description: secTemplate.description,
      iconKey: secTemplate.iconKey,
      fields,
    };
  });

  const cleanTitle = overrides?.title?.trim() || option.title;
  const cleanShort =
    overrides?.shortTitle?.trim() ||
    (overrides?.title?.trim() ? overrides.title.trim().slice(0, 22) : option.shortTitle);

  return {
    id: stepId,
    catalogId: option.catalogId,
    phase: overrides?.phase ?? option.phase,
    title: cleanTitle,
    shortTitle: cleanShort,
    description: overrides?.description?.trim() || option.description,
    iconKey: option.iconKey,
    handler: option.handler,
    stepKind: option.stepKind,
    componentId: option.componentId,
    canonicalBinding: option.canonicalBinding,
    capabilityStatus: option.capabilityStatus as StepCapabilityStatus,
    unavailableReason: option.unavailableReason,
    prerequisites: [...option.prerequisites],
    completionCondition: option.completionCondition,
    allowedRoles: [...option.allowedRoles],
    sections,
  };
}

/**
 * Clones the exact classic 5-step Board Meeting preset workflow cleanly
 * (MT-01 -> MT-06 -> MT-10 -> MT-08 -> MT-16). Used only when copying
 * a starter preset—brand-new blank templates start with 0 steps.
 */
export function buildClassicBoardMeetingDefinition(): TemplateBuilderDefinition {
  const steps: TemplateBuilderStep[] = [];
  for (const id of ["MT-01", "MT-06", "MT-10", "MT-08", "MT-16"]) {
    steps.push(cloneStepFromCatalog(id, steps));
  }
  return { steps };
}
