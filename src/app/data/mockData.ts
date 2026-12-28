
// ─────────────────────────────────────────────────────────────
// NOTIFICATION TYPES (duplicated to avoid circular dependency)
// ─────────────────────────────────────────────────────────────
export type NotificationType =
  | "approval" | "status" | "assignment" | "correction"
  | "payment" | "user-role" | "security" | "system";

export type NotificationPriority = "high" | "medium" | "low";

export interface Notification {
  id: string;
  type: NotificationType;
  priority: NotificationPriority;
  title: string;
  message: string;
  module: string;
  time: string;
  isRead: boolean;
  destination: {
    main: string;
    sub?: string;
    third?: string;
    agendaRoot?: string;
    version?: number;
    round?: number;
    item?: string;
    tenantId?: string;
  };
}

// ─────────────────────────────────────────────────────────────
// USER & ROLE TYPES
// ─────────────────────────────────────────────────────────────
export type UserStatus = "Active" | "Inactive" | "Pending";

export interface SystemUser {
  id: string;
  name: string;
  employeeId: string;
  email: string;
  phone: string;
  designation: string;
  circle: string;
  zone: string;
  level: string;
  role: string;
  status: UserStatus;
  lastActive: string;
  sendInvite: boolean;
  twoFA: boolean;
  accountActive: boolean;
}

export interface SystemRole {
  id: string;
  name: string;
  description: string;
  level: string;
  status: "Active" | "Inactive";
  usersCount: number;
  permissions: string[];
  updatedAt?: string;
}

export const MOCK_USERS: SystemUser[] = [
  { id: "u1", name: "Aminul Islam", employeeId: "EMP-001", email: "aminul@nccbank.com.bd", phone: "01711-000001", designation: "Board Chairman", circle: "Board Secretariat", zone: "Convay", level: "Admin", role: "Board Chairman", status: "Active", lastActive: "2026-05-24", sendInvite: true, twoFA: true, accountActive: true },
  { id: "u2", name: "Rashida Khanam", employeeId: "EMP-002", email: "rashida@nccbank.com.bd", phone: "01711-000002", designation: "Board Director", circle: "Audit Committee", zone: "Convay", level: "Board Director", role: "Board Director", status: "Active", lastActive: "2026-05-23", sendInvite: true, twoFA: true, accountActive: true },
  { id: "u3", name: "Mizanur Rahman", employeeId: "EMP-003", email: "mizanur@nccbank.com.bd", phone: "01711-000003", designation: "Meeting Secretary", circle: "Risk Management Committee", zone: "Convay", level: "Meeting Secretary", role: "Committee Chair", status: "Active", lastActive: "2026-05-22", sendInvite: false, twoFA: false, accountActive: true },
  { id: "u4", name: "Fatema Begum", employeeId: "EMP-004", email: "fatema@nccbank.com.bd", phone: "01711-000004", designation: "Meeting Secretary", circle: "Executive Committee", zone: "Convay", level: "Meeting Secretary", role: "Meeting Secretary", status: "Active", lastActive: "2026-05-21", sendInvite: false, twoFA: false, accountActive: true },
  { id: "u5", name: "Jahangir Alam", employeeId: "EMP-005", email: "jahangir@nccbank.com.bd", phone: "01711-000005", designation: "Meeting Coordinator", circle: "Board Secretariat", zone: "Convay", level: "Data Entry Operator", role: "Meeting Data Entry", status: "Inactive", lastActive: "2026-04-15", sendInvite: false, twoFA: false, accountActive: false },
  { id: "u6", name: "Sabrina Sultana", employeeId: "EMP-006", email: "sabrina@nccbank.com.bd", phone: "01711-000006", designation: "Data Entry Operator", circle: "Board Secretariat", zone: "Convay", level: "Data Entry Operator", role: "Stock Manager", status: "Active", lastActive: "2026-05-24", sendInvite: false, twoFA: false, accountActive: true },
  { id: "u7", name: "Kamal Hossain", employeeId: "EMP-007", email: "kamal@nccbank.com.bd", phone: "01711-000007", designation: "Committee Member", circle: "Nomination Committee", zone: "Convay", level: "Meeting Secretary", role: "Case Manager", status: "Active", lastActive: "2026-05-20", sendInvite: false, twoFA: true, accountActive: true },
  { id: "u8", name: "Nilufer Yasmin", employeeId: "EMP-008", email: "nilufer@nccbank.com.bd", phone: "01711-000008", designation: "Meeting Secretary", circle: "Audit Committee", zone: "Convay", level: "Meeting Secretary", role: "Meeting Secretary", status: "Pending", lastActive: "Never", sendInvite: false, twoFA: false, accountActive: false },
  { id: "u9", name: "Rafiqul Islam", employeeId: "EMP-009", email: "rafiqul.islam@nccbank.com.bd", phone: "01711-000009", designation: "Meeting Secretary", circle: "Board Secretariat", zone: "Convay", level: "Viewer", role: "Report Analyst", status: "Active", lastActive: "2026-05-18", sendInvite: false, twoFA: false, accountActive: true },
  { id: "u10", name: "Hasina Parvin", employeeId: "EMP-010", email: "hasina@nccbank.com.bd", phone: "01711-000010", designation: "Office Assistant", circle: "Board Secretariat", zone: "Convay", level: "Data Entry Operator", role: "Meeting Data Entry", status: "Inactive", lastActive: "2026-03-10", sendInvite: false, twoFA: false, accountActive: false },
  { id: "u11", name: "Shahidul Haque", employeeId: "EMP-011", email: "shahidul@nccbank.com.bd", phone: "01711-000011", designation: "Board Director", circle: "Risk Management Committee", zone: "Convay", level: "Board Director", role: "Board Director", status: "Active", lastActive: "2026-05-23", sendInvite: true, twoFA: true, accountActive: true },
  { id: "u12", name: "Monira Akter", employeeId: "EMP-012", email: "monira@nccbank.com.bd", phone: "01711-000012", designation: "Data Entry Operator", circle: "Executive Committee", zone: "Convay", level: "Data Entry Operator", role: "Stock Manager", status: "Active", lastActive: "2026-05-22", sendInvite: false, twoFA: false, accountActive: true },
];

export const MOCK_NOTIFICATIONS: Notification[] = [
  {
    id: "n1",
    type: "approval",
    priority: "high",
    title: "Agenda submission pending approval",
    message: "3 agenda submissions require your approval for the 344th Board Meeting",
    module: "Agenda & Documents",
    time: "5 minutes ago",
    isRead: false,
    destination: { main: "agenda-documents", sub: "agenda-management" },
  },
  {
    id: "n2",
    type: "assignment",
    priority: "medium",
    title: "Action item assigned to you",
    message: "New action item ACT-2026-071 has been assigned to you",
    module: "Decisions & Follow-up",
    time: "2 hours ago",
    isRead: false,
    destination: { main: "decisions-followup", sub: "action-items" },
  },
  {
    id: "n3",
    type: "correction",
    priority: "medium",
    title: "Resolution revision requested",
    message: "Revision requested on RES-2026-044 before final approval",
    module: "Decisions & Follow-up",
    time: "3 hours ago",
    isRead: false,
    destination: { main: "decisions-followup", sub: "resolutions" },
  },
  {
    id: "n4",
    type: "approval",
    priority: "high",
    title: "Workflow approval required",
    message: "Approval Rules workflow step is pending your action",
    module: "Administration",
    time: "4 hours ago",
    isRead: false,
    destination: { main: "administration", sub: "workflows", third: "approval-rules" },
  },
  {
    id: "n5",
    type: "status",
    priority: "low",
    title: "Meeting published",
    message: "Meeting MTG-2026-0344 has been published and invitations sent",
    module: "Meetings",
    time: "Yesterday",
    isRead: true,
    destination: { main: "meetings", sub: "meeting-overview" },
  },
  {
    id: "n6",
    type: "status",
    priority: "medium",
    title: "Board pack ready for review",
    message: "BPK-2026-0344-V2 is ready for your review",
    module: "Agenda & Documents",
    time: "Yesterday",
    isRead: true,
    destination: { main: "agenda-documents", sub: "board-packs" },
  },
  {
    id: "n7",
    type: "security",
    priority: "high",
    title: "New login from unrecognized device",
    message: "A login was detected from a new device. Verify in Security & Retention.",
    module: "Administration",
    time: "2 days ago",
    isRead: true,
    destination: { main: "administration", sub: "security-retention", third: "security-policies" },
  },
];
