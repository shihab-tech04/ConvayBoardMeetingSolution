export interface FAQ {
  q: string;
  a: string;
}

export interface StatusDef {
  label: string;
  meaning: string;
}

export interface PageGuide {
  title: string;
  overview: string;
  workflow: string[];
  actions: string[];
  statuses?: StatusDef[];
  commonErrors?: string[];
  bestPractices?: string[];
  faqs: FAQ[];
  relatedPages?: string[];
}

export interface RoleGuide {
  role: string;
  icon: string;
  responsibilities: string[];
  actions: string[];
  modules: string[];
  approvalFlow: string;
  escalationFlow: string;
}

export interface ModuleDoc {
  module: string;
  purpose: string;
  workflow: string[];
  dataSources: string[];
  approvalLogic: string;
  statusMeanings: StatusDef[];
  actions: string[];
  commonErrors: string[];
  bestPractices: string[];
  relatedModules: string[];
}

export interface WhatsNewEntry {
  version: string;
  releaseDate: string;
  features: string[];
  fixes: string[];
  uiChanges: string[];
  systemUpdates: string[];
}

// ─── Page Guides ──────────────────────────────────────────────────────────────

export const PAGE_GUIDES: Record<string, PageGuide> = {
  "dashboard-main": {
    title: "Dashboard",
    overview:
      "Real-time overview of committee operations summarizing meetings, pending approvals, minutes status, and key metrics for the selected meeting year.",
    workflow: [
      "Review summary cards to identify pending items requiring attention.",
      "Click any card or chart element to drill down into its module.",
      "Use the Meeting Year selector in the topbar to switch reporting periods.",
    ],
    actions: ["View summary statistics", "Navigate via cards", "Switch meeting year"],
    statuses: [
      { label: "Pending", meaning: "Records awaiting action or approval." },
      { label: "Approved", meaning: "Records reviewed and approved." },
      { label: "Rejected", meaning: "Records declined at the approval stage." },
      { label: "Active", meaning: "Members or records currently active." },
    ],
    faqs: [
      { q: "How do I change the meeting year?", a: "Use the Meeting Year dropdown in the topbar. It updates all modules globally." },
      { q: "Why is my dashboard showing no data?", a: "Confirm the selected meeting year and committee assignment." },
    ],
    relatedPages: ["psr-dashboard", "combined-dashboard"],
  },

  "psr-dashboard": {
    title: "Minutes Dashboard",
    overview:
      "Displays a breakdown of minutes records across the committee—pending, approved, and flagged entries.",
    workflow: [
      "Review the minutes status summary at the top of the page.",
      "Use status filters to isolate Pending or Invalid entries.",
      "Click a record to open full details in the side drawer.",
    ],
    actions: ["View minutes statistics", "Filter by status", "Navigate to Minutes Approval"],
    statuses: [
      { label: "Pending", meaning: "Minutes submitted but not yet approved." },
      { label: "Approved", meaning: "Minutes reviewed and approved." },
      { label: "Invalid", meaning: "Entry contains data errors or fails validation." },
    ],
    faqs: [
      { q: "How do I approve a minutes entry?", a: "Go to Minutes Approval, select the record, and click Approve." },
      { q: "Can I see data for another committee?", a: "Only committees assigned to your account are visible." },
    ],
    relatedPages: ["psr-approval", "psr-edit-request", "invalid-list"],
  },

  "combined-dashboard": {
    title: "Voting Record Dashboard",
    overview:
      "Monitors the dual-entry verification pipeline so every submission is verified by two independent operators.",
    workflow: [
      "Review the verification status summary for records awaiting second entry.",
      "Filter by status to identify discrepancies or bottlenecks.",
    ],
    actions: ["View verification stats", "Monitor verification backlog"],
    statuses: [
      { label: "Pending First Entry", meaning: "Record received, awaiting first operator entry." },
      { label: "Pending Second Entry", meaning: "First entry complete, awaiting independent verification." },
      { label: "Verified", meaning: "Both entries match and record is confirmed." },
      { label: "Discrepancy", meaning: "Entries differ; requires supervisor review." },
    ],
    faqs: [
      { q: "What is double-entry verification?", a: "Two separate operators enter the same data independently so the system can verify accuracy." },
      { q: "Can the same person do both entries?", a: "No. The second entry must be performed by a different user account." },
    ],
    relatedPages: ["double-entry-status", "dashboard-main"],
  },

  "offline-return-report": {
    title: "Offline Meeting Report",
    overview:
      "Consolidated report of offline (paper-based) meeting records received by the committee for the selected meeting year.",
    workflow: [
      "Select the meeting year from the topbar and apply table filters.",
      "Review rows or open the record drawer for full details.",
      "Export the filtered report to Excel.",
    ],
    actions: ["Filter by committee and date", "View record details", "Export to Excel"],
    statuses: [
      { label: "Submitted", meaning: "Physical record received and entered." },
      { label: "Pending", meaning: "Received, awaiting full processing." },
      { label: "Verified", meaning: "Details confirmed and validated." },
    ],
    faqs: [
      { q: "What is an offline meeting record?", a: "A physical record submitted at the board secretariat rather than the online portal." },
      { q: "How do I export this report?", a: "Click Export in the top right of the table to download an Excel (.xlsx) file." },
    ],
    relatedPages: ["online-return-register", "return-view-approval"],
  },

  "tax-category-report": {
    title: "Meeting Category Report",
    overview:
      "Breakdown of meeting records and resolutions by category for the selected meeting year and committee.",
    workflow: [
      "Filter by meeting year, department, and committee.",
      "Review submission counts and totals by category, then export if needed.",
    ],
    actions: ["Filter by category and committee", "Export to Excel"],
    faqs: [
      { q: "Can I view historical data?", a: "Yes—select a previous meeting year from the topbar dropdown." },
      { q: "Who can access this report?", a: "Meeting Secretaries, Board Chairmen, and Auditors assigned to the committee." },
    ],
    relatedPages: ["offline-return-report", "dashboard-main"],
  },

  "express-cert-disposal": {
    title: "Express Certificate Disposal Report",
    overview:
      "Tracks governance clearance certificates from issuance to disposal for audit compliance.",
    workflow: [
      "Apply date range and status filters.",
      "Review the disposal timeline for each batch and export for audit.",
    ],
    actions: ["Filter by date and status", "View certificate details", "Export to Excel"],
    faqs: [
      { q: "Who authorizes disposals?", a: "Board Chairman or designated senior officer." },
      { q: "Can I reprint a disposal record?", a: "Yes, use the Print/Download action on the record row." },
    ],
    relatedPages: ["dashboard-main", "user-activity-report"],
  },

  "user-activity-report": {
    title: "User Activity Report",
    overview:
      "Immutable audit log of user logins, record updates, approvals, exports, and data entry actions.",
    workflow: [
      "Filter by user, date range, or action type.",
      "Inspect row details or export the log for compliance review.",
    ],
    actions: ["Filter by user, date, action", "View activity details", "Export to Excel"],
    faqs: [
      { q: "Who can view the User Activity Report?", a: "Only Board Chairmen and Admin Users." },
      { q: "Can activity logs be deleted?", a: "No—logs are immutable for audit compliance." },
    ],
    relatedPages: ["dashboard-main", "role-management"],
  },

  "return-view-approval": {
    title: "Return View & Approval",
    overview:
      "Primary review queue where authorized officers inspect submitted meeting records and approve or return them for correction.",
    workflow: [
      "Select a pending record to open the full details drawer.",
      "Verify member details and supporting attachments.",
      "Click Approve to authorize, or Return with a documented reason.",
    ],
    actions: ["View details", "Approve", "Return for correction", "Export list"],
    statuses: [
      { label: "Pending Approval", meaning: "Submitted and awaiting officer review." },
      { label: "Approved", meaning: "Reviewed and authorized." },
      { label: "Returned", meaning: "Sent back for correction." },
      { label: "Rejected", meaning: "Formally declined." },
    ],
    commonErrors: [
      "Approving without inspecting attached documents.",
      "Returning a submission without a clear reason note.",
    ],
    bestPractices: [
      "Open the full details drawer before approving.",
      "Record actionable notes when returning a submission.",
    ],
    faqs: [
      { q: "What is the difference between Returned and Rejected?", a: "'Returned' allows correction and resubmission; 'Rejected' is final." },
      { q: "Can I undo an approval?", a: "No. Contact the Board Chairman if an approved record requires correction." },
    ],
    relatedPages: ["online-return-register", "offline-return-register"],
  },

  "online-return-register": {
    title: "Online Meeting Register",
    overview:
      "Lists all meeting records submitted through the Convay portal for the active meeting year and committee.",
    workflow: [
      "Filter by meeting year, status, or date range.",
      "Search by Meeting ID or member name and open a row for drawer details.",
    ],
    actions: ["Filter records", "View details", "Export register"],
    statuses: [
      { label: "Submitted", meaning: "Submitted via portal." },
      { label: "Under Review", meaning: "Opened by reviewing officer." },
      { label: "Approved", meaning: "Formally approved." },
      { label: "Returned", meaning: "Sent back for correction." },
    ],
    faqs: [
      { q: "Can I see records from other committees?", a: "No. Only your assigned committees are displayed." },
      { q: "How do I export the register?", a: "Click Export in the top right to download the filtered Excel sheet." },
    ],
    relatedPages: ["return-view-approval", "offline-return-register"],
  },

  "offline-return-register": {
    title: "Offline Meeting Register",
    overview:
      "Records paper-based meeting records received physically and entered by data entry operators.",
    workflow: [
      "Operators enter scanned paper meeting details.",
      "Supervisors filter, verify, and export records as needed.",
    ],
    actions: ["View details", "Filter records", "Export register"],
    statuses: [
      { label: "Entered", meaning: "Entered by operator, awaiting verification." },
      { label: "Verified", meaning: "Verified against physical source." },
      { label: "Approved", meaning: "Approved by reviewing officer." },
    ],
    faqs: [
      { q: "Can offline entries be edited?", a: "Operators can edit until approved; post-approval changes require Board Chairman authorization." },
    ],
    relatedPages: ["return-view-approval", "online-return-register"],
  },

  "online-archive": {
    title: "Online Archive",
    overview:
      "Read-only repository of closed and archived meeting records from previous meeting years.",
    workflow: [
      "Select a historical meeting year from the topbar.",
      "Search by Meeting ID or member name, view details, or export.",
    ],
    actions: ["Search archive", "View historical records", "Export archive"],
    faqs: [
      { q: "Can I modify archived records?", a: "No. Archived records are read-only." },
      { q: "Who can access the archive?", a: "All authorized users can view; only Admin Users manage archival settings." },
    ],
    relatedPages: ["online-return-register"],
  },

  "register-4": {
    title: "Agenda Register List",
    overview:
      "Official register listing committee members, Meeting IDs, and submission statuses for the meeting year.",
    workflow: [
      "Filter by meeting year and committee.",
      "Search by Meeting ID or name and export the register when required.",
    ],
    actions: ["Filter by year/committee", "Search members", "Export Agenda Register"],
    statuses: [
      { label: "Active", meaning: "Member active and expected to submit." },
      { label: "Submitted", meaning: "Submission recorded for this year." },
      { label: "Dormant", meaning: "No recent submissions." },
      { label: "Inactive", meaning: "Formally deactivated." },
    ],
    faqs: [
      { q: "Why is a member missing?", a: "They may belong to another committee or be inactive in the Board Member Registry." },
    ],
    relatedPages: ["tax-registry"],
  },

  "tax-registry": {
    title: "Board Member Registry",
    overview:
      "Master directory of registered members in the committee with Meeting ID, category, contact details, and status.",
    workflow: [
      "Search by Meeting ID, name, or address.",
      "Review or update member profiles, or add new registrations if authorized.",
    ],
    actions: ["Search member", "View profile", "Add registration", "Export registry"],
    statuses: [
      { label: "Active", meaning: "Member in good standing." },
      { label: "Dormant", meaning: "Inactive across multiple years." },
      { label: "Deregistered", meaning: "Formally removed." },
      { label: "Special", meaning: "Subject to special category rules." },
    ],
    faqs: [
      { q: "Can I delete a member record?", a: "No—deactivation preserves audit history." },
      { q: "How do I transfer a member to another committee?", a: "Use Transfer History and Approval List workflows." },
    ],
    relatedPages: ["register-4", "special-registration"],
  },

  "psr-approval": {
    title: "Minutes Approval",
    overview:
      "Central workflow for reviewing, approving, or returning submitted minutes records.",
    workflow: [
      "Open a pending minutes entry in the side drawer.",
      "Verify member details, submission date, and supporting notes.",
      "Approve to lock the record, or Reject/Request Edit with a documented reason.",
    ],
    actions: ["View details", "Approve Minutes", "Reject Minutes", "Request edit"],
    statuses: [
      { label: "Pending", meaning: "Submitted, awaiting approval." },
      { label: "Approved", meaning: "Reviewed and locked." },
      { label: "Rejected", meaning: "Declined—must be resubmitted." },
      { label: "Edit Requested", meaning: "Correction requested by reviewing officer." },
    ],
    commonErrors: [
      "Approving without verifying the Meeting ID.",
      "Rejecting without documenting a clear reason.",
    ],
    bestPractices: [
      "Cross-reference Meeting IDs with the Board Member Registry before approval.",
    ],
    faqs: [
      { q: "Who can approve minutes entries?", a: "Meeting Secretaries, Board Directors (delegated), and Board Chairmen." },
      { q: "What happens after approval?", a: "The record locks and counts toward meeting year totals." },
    ],
    relatedPages: ["psr-edit-request", "psr-dashboard", "approval-list"],
  },

  "psr-edit-request": {
    title: "Minutes Entry Edit Request",
    overview:
      "Manages formal correction requests raised against approved or submitted minutes entries.",
    workflow: [
      "Open the target minutes entry and click Request Edit.",
      "Document the required change and justification.",
      "Submit for supervisor approval; once approved, the record unlocks for correction.",
    ],
    actions: ["View edit requests", "Submit edit request", "Approve/reject request"],
    statuses: [
      { label: "Pending", meaning: "Awaiting supervisor review." },
      { label: "Approved", meaning: "Unlocked for correction." },
      { label: "Rejected", meaning: "Denied; original record unchanged." },
      { label: "Completed", meaning: "Corrected and re-approved." },
    ],
    faqs: [
      { q: "Who approves edit requests?", a: "Only the Board Chairman or designated supervisor." },
      { q: "Can I withdraw a pending request?", a: "Yes, before it is reviewed." },
    ],
    relatedPages: ["psr-approval", "psr-dashboard"],
  },

  "double-entry-status": {
    title: "Voting Record Status",
    overview:
      "Shows dual-entry verification status across records so supervisors can spot pending second entries and discrepancies.",
    workflow: [
      "Filter the status table by Discrepancy or First Entry Done.",
      "Inspect mismatched entries side by side and assign resolution.",
    ],
    actions: ["View entry status", "Filter discrepancies", "Export status report"],
    statuses: [
      { label: "Awaiting Entry", meaning: "No entries recorded yet." },
      { label: "First Entry Done", meaning: "Awaiting second independent operator." },
      { label: "Verified", meaning: "Both entries match." },
      { label: "Discrepancy", meaning: "Entries conflict; supervisor review needed." },
    ],
    faqs: [
      { q: "Who can perform the second entry?", a: "Any authorized operator other than the one who submitted the first entry." },
    ],
    relatedPages: ["combined-dashboard"],
  },

  "invalid-list": {
    title: "Invalid List",
    overview:
      "Lists submissions flagged by validation rules (Meeting ID mismatch, duplicates, or missing fields).",
    workflow: [
      "Inspect the validation error on each flagged record.",
      "Correct data within your authority or escalate to the Board Chairman.",
    ],
    actions: ["View error details", "Correct entry", "Escalate", "Export list"],
    statuses: [
      { label: "Invalid", meaning: "Flagged by validation rules." },
      { label: "Under Review", meaning: "Being investigated." },
      { label: "Corrected", meaning: "Error resolved." },
      { label: "Escalated", meaning: "Referred to Board Chairman." },
    ],
    faqs: [
      { q: "Can I delete an invalid entry?", a: "No—entries must be corrected or escalated to maintain the audit trail." },
    ],
    relatedPages: ["approval-list", "psr-dashboard"],
  },

  "approval-list": {
    title: "Approval List (Misfiled)",
    overview:
      "Manages approval workflows for transferring submissions routed to the wrong committee or Meeting ID.",
    workflow: [
      "Verify the correct destination committee or Meeting ID.",
      "Approve transfer or reject with a reason, then track completion.",
    ],
    actions: ["View misfiled records", "Approve correction", "Reject correction"],
    statuses: [
      { label: "Pending", meaning: "Awaiting transfer approval." },
      { label: "Approved", meaning: "Transfer authorized." },
      { label: "Rejected", meaning: "Transfer denied." },
      { label: "Transferred", meaning: "Moved to correct committee." },
    ],
    faqs: [
      { q: "Who approves cross-committee transfers?", a: "Board Chairmen with jurisdiction over the source and destination committees." },
    ],
    relatedPages: ["invalid-list", "transfer-history"],
  },

  "transfer-history": {
    title: "Transfer History",
    overview:
      "Complete audit log of member and record transfers between committees.",
    workflow: [
      "Search by Meeting ID or transfer date.",
      "Review source, destination, approving officer, and export if needed.",
    ],
    actions: ["Search transfers", "View details", "Export history"],
    faqs: [
      { q: "Why is a transfer missing from history?", a: "Only finalized transfers appear here; pending ones are in Approval List." },
    ],
    relatedPages: ["approval-list", "tax-registry"],
  },

  "user-management": {
    title: "User Management",
    overview:
      "Manages user accounts—creating users, assigning roles and committees, updating profiles, and toggling account status.",
    workflow: [
      "Review the user directory or create a new user with designation, email, and committee.",
      "Assign RBAC roles to control module access.",
      "Deactivate accounts when access is no longer required.",
    ],
    actions: ["Create user", "Edit profile", "Assign role", "Activate/deactivate", "Export list"],
    statuses: [
      { label: "Active", meaning: "User can sign in." },
      { label: "Inactive", meaning: "Access disabled." },
      { label: "Pending", meaning: "Awaiting activation." },
    ],
    faqs: [
      { q: "Who can manage user accounts?", a: "Only Admin Users and Board Chairmen." },
      { q: "What happens to a deactivated user's records?", a: "Historical actions remain intact; only login access is removed." },
    ],
    relatedPages: ["role-management", "user-activity-report"],
  },

  "role-management": {
    title: "Role Management",
    overview:
      "Configures RBAC roles and module-level permissions across the governance platform.",
    workflow: [
      "Inspect existing roles and permission matrices.",
      "Create or edit a role to adjust module access and assign it to users.",
    ],
    actions: ["View roles", "Create role", "Edit permissions", "Export role list"],
    faqs: [
      { q: "Can roles be deleted?", a: "Only when no user accounts are currently assigned to that role." },
    ],
    relatedPages: ["user-management"],
  },

  "special-registration": {
    title: "Special Registration",
    overview:
      "Processes special-category member registrations (non-residents, SEZ entities, diplomatic missions, and exceptions).",
    workflow: [
      "Review application eligibility and supporting documents.",
      "Submit for Board Chairman approval and update the Board Member Registry.",
    ],
    actions: ["View applications", "Process registration", "Approve/reject", "Export list"],
    faqs: [
      { q: "Who approves special registrations?", a: "All special registrations require Board Chairman approval." },
    ],
    relatedPages: ["tax-registry", "user-management"],
  },

  "time-extension": {
    title: "Rescheduling Requests",
    overview:
      "Manages formal member requests to extend standard submission or meeting deadlines.",
    workflow: [
      "Review incoming extension applications and stated justifications.",
      "Approve or reject with reason; decisions update member status automatically.",
    ],
    actions: ["View applications", "Approve extension", "Reject with reason", "Export list"],
    statuses: [
      { label: "Submitted", meaning: "Application received." },
      { label: "Under Review", meaning: "Being evaluated." },
      { label: "Approved", meaning: "Extension granted." },
      { label: "Rejected", meaning: "Application denied." },
    ],
    faqs: [
      { q: "How many extensions are allowed per year?", a: "One standard extension per member per meeting year unless escalated to the Board Chairman." },
    ],
    relatedPages: ["user-management", "return-view-approval"],
  },

  "audit-selection": {
    title: "Governance Audit",
    overview:
      "Selects eligible members or entities for formal governance audit based on risk criteria or Board directives.",
    workflow: [
      "Review the selection pool and apply risk or random selection criteria.",
      "Confirm the batch and submit for Board Chairman approval.",
    ],
    actions: ["Review pool", "Apply criteria", "Confirm selection", "Submit for approval"],
    statuses: [
      { label: "Draft", meaning: "Selection in progress." },
      { label: "Pending Approval", meaning: "Awaiting Board Chairman review." },
      { label: "Approved", meaning: "Authorized for audit." },
      { label: "Notified", meaning: "Selected entities notified." },
      { label: "Audit In Progress", meaning: "Audit active." },
    ],
    faqs: [
      { q: "Who approves the final audit batch?", a: "Meeting Secretaries propose candidates; final authorization rests with the Board Chairman." },
    ],
    relatedPages: ["user-management"],
  },
};

// ─── Role Guides ──────────────────────────────────────────────────────────────

export const ROLE_GUIDES: RoleGuide[] = [
  {
    role: "Board Chairman",
    icon: "Crown",
    responsibilities: [
      "Overall committee supervision and governance oversight",
      "Final authority on approvals, disputes, and escalations",
      "Authorizing governance audits, rescheduling requests, and user administration",
    ],
    actions: ["Approve all record types", "Override decisions with justification", "Access all reports", "Manage users & roles"],
    modules: ["All modules", "User Activity Report", "Governance Audit", "Role Management"],
    approvalFlow: "Final approver across all governance workflows.",
    escalationFlow: "Escalates national or inter-board matters to the Convay Board.",
  },
  {
    role: "Board Director",
    icon: "ShieldCheck",
    responsibilities: [
      "Assisting the Board Chairman in daily governance operations",
      "Reviewing and approving records within delegated authority",
      "Supervising Meeting Secretaries and committee workflows",
    ],
    actions: ["Approve minutes and returns within authority", "Review action items", "Access operational reports"],
    modules: ["Dashboard", "Reports", "Return Register", "Minutes & Resolutions", "Register & Stock"],
    approvalFlow: "Approves within delegated authority; higher-impact items escalate to Board Chairman.",
    escalationFlow: "Escalates out-of-scope items to Board Chairman.",
  },
  {
    role: "Meeting Secretary",
    icon: "UserCheck",
    responsibilities: [
      "Day-to-day management of committee meetings, agendas, and minutes",
      "Reviewing submissions, maintaining registers, and tracking action items",
    ],
    actions: ["Approve minutes and returns", "Process transfer requests", "Export registers"],
    modules: ["Dashboard", "Return Register", "Minutes & Resolutions", "Register & Stock", "Administration (limited)"],
    approvalFlow: "Approves routine operational records; escalates complex items to Board Director or Chairman.",
    escalationFlow: "Escalates disputed or high-value records to Board Director or Chairman.",
  },
  {
    role: "Auditor",
    icon: "Search",
    responsibilities: [
      "Reviewing governance records and audit trails for compliance",
      "Verifying governance audits and reporting discrepancies",
    ],
    actions: ["Read-only access to records", "Inspect audit trails", "Export audit data", "Flag issues"],
    modules: ["Dashboard (read-only)", "Reports", "Governance Audit"],
    approvalFlow: "Does not approve operational records; flags discrepancies for officers.",
    escalationFlow: "Reports findings directly to the Board Chairman or external audit authority.",
  },
  {
    role: "Data Entry Operator",
    icon: "Keyboard",
    responsibilities: [
      "Entering offline meeting records and certificate batch details",
      "Updating Agenda Register entries before supervisor verification",
    ],
    actions: ["Create and edit draft entries", "Submit for supervisor approval"],
    modules: ["Offline Meeting Register", "Register & Stock"],
    approvalFlow: "Submits draft entries for Meeting Secretary or supervisor approval.",
    escalationFlow: "Reports data discrepancies to the supervising Meeting Secretary.",
  },
  {
    role: "Stock Manager",
    icon: "Package",
    responsibilities: [
      "Managing official board paper and certificate inventory",
      "Reconciling issuances and disposal records",
    ],
    actions: ["Track inventory", "Approve certificate entries", "Export disposal logs"],
    modules: ["Register & Stock", "Certificate Management"],
    approvalFlow: "Approves batch entries under Meeting Secretary and Board Chairman oversight.",
    escalationFlow: "Escalates discrepancies immediately to the Board Chairman.",
  },
  {
    role: "Admin User",
    icon: "Settings",
    responsibilities: [
      "Managing system configuration, user accounts, and RBAC roles",
      "System troubleshooting and administrative reporting",
    ],
    actions: ["Create/deactivate users", "Configure role permissions", "Access administrative reports"],
    modules: ["Administration", "User Management", "Role Management", "User Activity Report"],
    approvalFlow: "Administers system access; does not participate in governance approvals.",
    escalationFlow: "Escalates platform issues to IT support or central administration.",
  },
];

// ─── Module Documentation ─────────────────────────────────────────────────────

export const MODULE_DOCS: ModuleDoc[] = [
  {
    module: "Dashboard",
    purpose: "Real-time overview of committee meetings, pending approvals, minutes status, and KPIs.",
    workflow: ["Open dashboard on login", "Review pending KPI cards", "Switch meeting year in topbar as needed"],
    dataSources: ["Meetings Registry", "Minutes Registry", "User Activity Logs"],
    approvalLogic: "View-only; approvals occur in module queues.",
    statusMeanings: [
      { label: "Pending", meaning: "Awaiting action" },
      { label: "Approved", meaning: "Processed and authorized" },
    ],
    actions: ["View metrics", "Drill down into modules", "Switch meeting year"],
    commonErrors: ["Forgetting to select the intended meeting year before reviewing totals"],
    bestPractices: ["Review pending approvals at the start of every session"],
    relatedModules: ["Report", "Minutes & Resolutions"],
  },
  {
    module: "Report",
    purpose: "Generates governance reports across meetings, categories, certificates, and user activity.",
    workflow: ["Choose a report", "Apply year, committee, and date filters", "Export to Excel"],
    dataSources: ["Meeting Register", "Minutes System", "User Activity Logs"],
    approvalLogic: "Reports are read-only.",
    statusMeanings: [],
    actions: ["Filter data", "Inspect records", "Export to Excel"],
    commonErrors: ["Exporting without confirming active year and committee filters"],
    bestPractices: ["Confirm active filters before generating compliance exports"],
    relatedModules: ["Dashboard", "Return Register"],
  },
  {
    module: "Return Register",
    purpose: "Manages online and offline meeting submissions from receipt through approval and archival.",
    workflow: ["Receive or enter record", "Review in Return View & Approval", "Approve or return for correction", "Archive closed years"],
    dataSources: ["Convay e-filing portal", "Offline physical submissions"],
    approvalLogic: "Approved by Meeting Secretary or Board Director; high-impact items require Board Chairman sign-off.",
    statusMeanings: [
      { label: "Submitted", meaning: "Received by system" },
      { label: "Under Review", meaning: "Officer reviewing" },
      { label: "Approved", meaning: "Authorized and locked" },
      { label: "Returned", meaning: "Sent back for correction" },
    ],
    actions: ["View register", "Approve", "Return for correction", "Export register"],
    commonErrors: ["Approving without verifying Meeting ID against the Board Member Registry"],
    bestPractices: ["Cross-check online and offline registers monthly"],
    relatedModules: ["Minutes & Resolutions", "Register & Stock"],
  },
  {
    module: "Register & Stock",
    purpose: "Maintains the Agenda Register and master Board Member Registry for active committees.",
    workflow: ["Register members in Board Member Registry", "Track annual Agenda Register status", "Export official registers"],
    dataSources: ["Board Member Registry", "Secretariat records"],
    approvalLogic: "Registry updates follow Meeting Secretary verification and Board Chairman oversight.",
    statusMeanings: [
      { label: "Active", meaning: "Member active in registry" },
      { label: "Submitted", meaning: "Record submitted for active year" },
    ],
    actions: ["Manage registry", "Search members", "Export registers"],
    commonErrors: ["Adding duplicate Meeting IDs across committees"],
    bestPractices: ["Reconcile member status changes prior to board cycle close"],
    relatedModules: ["Return Register", "Administration & Requests"],
  },
  {
    module: "Minutes & Resolutions",
    purpose: "Manages meeting minutes, edit requests, and dual-entry verification.",
    workflow: ["Record minutes entry", "Review in Minutes Approval", "Resolve any edit requests or verification discrepancies"],
    dataSources: ["Live Meeting Workspace", "Minutes Registry"],
    approvalLogic: "Approved by Meeting Secretaries; edit requests require Board Chairman authorization.",
    statusMeanings: [
      { label: "Pending", meaning: "Awaiting approval" },
      { label: "Approved", meaning: "Authorized and locked" },
      { label: "Invalid", meaning: "Failed validation" },
    ],
    actions: ["Approve minutes", "Review edit requests", "Verify dual entries"],
    commonErrors: ["Having the same operator perform both verification entries"],
    bestPractices: ["Resolve verification discrepancies within 2 working days"],
    relatedModules: ["Return Register", "Register & Stock"],
  },
  {
    module: "Administration & Requests",
    purpose: "System user management, RBAC roles, special registrations, rescheduling requests, and governance audits.",
    workflow: ["Manage users and roles", "Process special registrations and extensions", "Conduct governance audits"],
    dataSources: ["User database", "Governance directory"],
    approvalLogic: "User/role changes by Admin/Chairman; governance requests approved by Board Chairman.",
    statusMeanings: [
      { label: "Active", meaning: "Enabled and active" },
      { label: "Pending", meaning: "Awaiting review" },
    ],
    actions: ["Manage users", "Manage roles", "Process requests", "Run governance audits"],
    commonErrors: ["Granting overly broad permissions without role review"],
    bestPractices: ["Review user roles quarterly following least-privilege principles"],
    relatedModules: ["Dashboard", "Register & Stock"],
  },
];

// ─── What's New ───────────────────────────────────────────────────────────────

export const WHATS_NEW: WhatsNewEntry[] = [
  {
    version: "2.4.0",
    releaseDate: "June 2026",
    features: [
      "Contextual Help & User Guide available across all pages",
      "Excel export (.xlsx) for all table reports",
    ],
    fixes: [
      "Filter label localization and login slideshow crossfade fixes",
    ],
    uiChanges: [
      "Unified button, form, and responsive bottom-sheet modal system",
    ],
    systemUpdates: [
      "Global Meeting Year selector and improved ARIA dialog keyboard navigation",
    ],
  },
  {
    version: "2.3.0",
    releaseDate: "May 2026",
    features: [
      "Voting Record Verification dashboard and Transfer History audit log",
    ],
    fixes: [
      "Minutes approval status synchronization and mobile drawer stability",
    ],
    uiChanges: [
      "Consistent breadcrumb navigation and mobile bottom-sheet modals",
    ],
    systemUpdates: [
      "Enhanced unread notification badges and faster table filtering",
    ],
  },
];

// ─── Quick Actions ────────────────────────────────────────────────────────────

export const QUICK_ACTIONS = [
  {
    title: "Getting Started",
    description: "First login, navigation overview, and initial setup.",
    icon: "PlayCircle",
    content: [
      "Sign in with credentials from your Admin User and update your password in the profile menu.",
      "Select the active Meeting Year in the topbar dropdown.",
      "Open the sidebar to navigate modules or check the Dashboard for pending items.",
    ],
  },
  {
    title: "System Navigation",
    description: "Moving between modules, searching records, and viewing alerts.",
    icon: "Map",
    content: [
      "Use the left sidebar to switch modules and submodules.",
      "Use topbar search to locate reports, meetings, and members quickly.",
      "Use the bell icon for notifications and the profile menu for appearance and sign-out.",
    ],
  },
  {
    title: "Meeting Year Selection",
    description: "How the global Meeting Year selector scopes all views.",
    icon: "Calendar",
    content: [
      "Changing the topbar Meeting Year updates dashboards, registers, and exports globally.",
      "Select past years anytime to inspect historical records.",
    ],
  },
  {
    title: "Downloading & Exporting",
    description: "Exporting filtered table views to Excel.",
    icon: "Download",
    content: [
      "Apply table filters first, then click Export in the top-right to download an .xlsx file.",
      "Use Print actions where available for formatted report copies.",
    ],
  },
];

// ─── Search Index ─────────────────────────────────────────────────────────────

export interface SearchResult {
  type: "page" | "role" | "module" | "faq" | "action";
  title: string;
  excerpt: string;
  pageKey?: string;
  sectionIndex?: number;
}

export function searchHelpContent(query: string): SearchResult[] {
  if (!query || query.trim().length < 2) return [];
  const q = query.toLowerCase();
  const results: SearchResult[] = [];

  for (const [key, guide] of Object.entries(PAGE_GUIDES)) {
    const haystack = [
      guide.title,
      guide.overview,
      ...guide.workflow,
      ...guide.actions,
      ...(guide.statuses?.map((s) => `${s.label} ${s.meaning}`) ?? []),
      ...(guide.commonErrors ?? []),
      ...(guide.bestPractices ?? []),
      ...guide.faqs.flatMap((f) => [f.q, f.a]),
    ]
      .join(" ")
      .toLowerCase();

    if (haystack.includes(q)) {
      const faqMatch = guide.faqs.find(
        (f) => f.q.toLowerCase().includes(q) || f.a.toLowerCase().includes(q),
      );
      if (faqMatch) {
        results.push({ type: "faq", title: faqMatch.q, excerpt: faqMatch.a, pageKey: key });
      } else {
        results.push({
          type: "page",
          title: guide.title,
          excerpt: guide.overview.slice(0, 120) + "…",
          pageKey: key,
        });
      }
    }
  }

  for (const role of ROLE_GUIDES) {
    const haystack = [
      role.role,
      ...role.responsibilities,
      ...role.actions,
      ...role.modules,
      role.approvalFlow,
      role.escalationFlow,
    ]
      .join(" ")
      .toLowerCase();
    if (haystack.includes(q)) {
      results.push({ type: "role", title: role.role, excerpt: role.responsibilities[0] });
    }
  }

  for (const mod of MODULE_DOCS) {
    const haystack = [
      mod.module,
      mod.purpose,
      ...mod.workflow,
      ...mod.actions,
      ...mod.commonErrors,
      ...mod.bestPractices,
    ]
      .join(" ")
      .toLowerCase();
    if (haystack.includes(q)) {
      results.push({ type: "module", title: mod.module, excerpt: mod.purpose.slice(0, 120) + "…" });
    }
  }

  return results.slice(0, 12);
}
