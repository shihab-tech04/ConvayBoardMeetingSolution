// ─── Shared Types and Utilities for Module Pages ────────────────────────────
import type React from "react";
import type { AttachmentItem } from "../components/attachments/attachmentTypes";
import type { SectionDef, EntryFormValue } from "../components/forms/EntryForm";

export type TableCellValue = string | number | boolean | null | undefined | AttachmentItem[];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type TableRow = Record<string, any>;
export type IconComponent = React.ComponentType<{ size?: number; strokeWidth?: number; className?: string; color?: string; style?: React.CSSProperties }>;

export type TC = {
  id: string; primary: string; primaryDark: string; primaryLight: string;
  secondary: string; accent: string; background: string; surface: string;
  border: string; textPrimary: string; textSecondary: string;
  success: string; warning: string; error: string;
};

export interface FlatCol { key: string; label: string; headerKey?: string; badge?: boolean; mono?: boolean; mobileCard?: boolean; sortable?: boolean; truncate?: "compact" | "normal" | "long" | "none"; renderCell?: (value: TableCellValue, row: TableRow) => React.ReactNode; }
export interface ColGroup { label: string; groupKey?: string; cols: FlatCol[]; }
export type ColDef = { type: "col"; col: FlatCol } | { type: "group"; group: ColGroup };

export interface RowAction { id: string; label: string; labelKey?: string; icon: IconComponent; color?: string; enabled?: boolean; disabledReason?: string; }
export interface FilterDef { key: string; label: string; labelKey?: string; type: "select" | "date" | "text"; options?: string[]; optionKeys?: Record<string, string>; }
export interface KpiDef { label: string; labelKey?: string; value: string; color?: string; tone?: "primary" | "success" | "warning" | "error" | "neutral"; icon?: IconComponent; }

export interface MobileCardMapping {
  primary?: string;
  identifier?: string;
  meta?: string[];
  status?: string;
  renderStatus?: (row: TableRow) => React.ReactNode;
  date?: string;
  amount?: string;
}

export interface PageCfg {
  title: string; titleKey?: string;
  /** Optional grammatical plural for counts, search and empty states. */
  entityPlural?: string;
  desc: string; descKey?: string;
  cols: ColDef[];
  /** Optional separate column definitions for the details drawer (supports groups). If absent, drawer auto-generates from cols. */
  drawerCols?: ColDef[];
  /** Optional read-only content for the selected authoritative row. */
  drawerBodyRenderer?: (row: TableRow, openCustomAction: (actionId: string) => void) => React.ReactNode;
  filters: FilterDef[];
  actions: RowAction[];
  drawerActions?: RowAction[];
  /** Per-row dynamic replacement for drawerActions — used only when provided. */
  drawerActionsResolver?: (row: TableRow) => RowAction[];
  rows: TableRow[];
  /** Opens a row after its authoritative registry data is available. */
  initialDrawerRowId?: string;
  /** Optional authoritative registry load state for pages backed by Supabase. */
  dataLoading?: boolean;
  /** Keep search and filters mounted while an opt-in remote table refreshes. */
  tableRefreshing?: boolean;
  hideStatusTabs?: boolean;
  dataError?: string | null;
  /** Optional page-specific copy for an unavailable authoritative registry. */
  dataErrorTitle?: string;
  dataErrorDescription?: string;
  onDataRetry?: () => void | Promise<void>;
  /** Opt in to server-side search and applied filters. */
  onRemoteQueryChange?: (search: string, filters: Record<string, string>) => void;
  /** Observe the selected status tab for permission-scoped output. */
  onStatusTabChange?: (tab: string) => void;
  remoteSearchMaxLength?: number;
  /** Optional report actions preserve the default behavior on other pages. */
  onExport?: () => void;
  onPrint?: () => void;
  showExport?: boolean;
  showPrint?: boolean;
  kpis?: KpiDef[];
  entryBtn?: string;
  /** Optional secondary action beside the existing page entry action. */
  secondaryHeaderAction?: { label: string; icon: IconComponent; onClick: () => void };
  extraBtns?: {
    id: string; label: string; icon: IconComponent; color?: string;
    tone?: "primary" | "neutral" | "warning";
    formKind?: "psr-entry" | "psr-bulk-entry" | "generic-upload";
    /** Generic form fields for this extra button's modal. Takes precedence over formKind. */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    formFields?: any[];
    formTitle?: string;
    submitLabel?: string;
    fullPageModal?: boolean;
    formSteps?: string[];
    onSubmit?: (values: Record<string, unknown>) => void | boolean | Promise<void | boolean>;
    successMessage?: string;
  }[];
  /** Optional explicit mobile card field mapping. If absent, uses smart fallback logic. */
  mobileCardMapping?: MobileCardMapping;
  /** Page-specific form fields for the Add/Create modal. If absent, uses board-meeting defaults. Typed as unknown[] to avoid circular dep; cast in GenPage. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  formFields?: any[];
  /** Open Add/Create/Edit modal in full-page mode. */
  fullPageModal?: boolean;
  /** Step labels for multi-step modal. When set, fields with a matching step index are shown per step. */
  formSteps?: string[];
  /** Optional Lucide-compatible icon component for each step card (same order as formSteps). */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  stepIcons?: React.ElementType<any>[];
  /** Short visible step labels for the stepper UI (e.g. "Details" instead of "Meeting Details"). Full names in formSteps serve as aria-labels. */
  formShortSteps?: string[];
  /** Section definitions for the opt-in meeting wizard section layout. */
  sections?: SectionDef[];
  /** Short subtitle shown in the full-page modal header (e.g. "Enter the meeting information..."). */
  wizardSubtitle?: string;
  /** When set, renders a custom review component at the top of the last step. Receives all form values and a step navigation callback. */
  reviewRenderer?: (values: Record<string, EntryFormValue>, onGoToStep: (step: number) => void) => React.ReactNode;
  /**
   * Custom renderers keyed by step index (0-based). When provided for the current step, the renderer
   * replaces field-level rendering for that step. Receives allValues + a stable onValuesChange setter.
   * The review step (last) continues to use reviewRenderer; stepRenderers takes precedence for other steps.
   */
  stepRenderers?: Record<number, (
    values: Record<string, EntryFormValue>,
    onValuesChange: (patch: Record<string, EntryFormValue>) => void,
  ) => React.ReactNode>;
  /** Optional create-wizard preflight. Return a visible error rather than advancing with invalid data. */
  validateCreateStep?: (step: number, values: Record<string, EntryFormValue>) => string | null;
  /** Called after a row is created. Use to sync with external registries. */
  onRowCreate?: (values: Record<string, unknown>) => void | boolean | Promise<void | boolean>;
  /** Hold the create wizard open until the authoritative save succeeds. */
  awaitCreateSave?: boolean;
  /** Called after a row is updated. Use to sync with external registries. */
  onRowUpdate?: (id: string, values: Record<string, unknown>) => void | boolean | Promise<void | boolean>;
  /**
   * Persists the shared Approve Record action. Return true only after the
   * authoritative store confirms the approval; ordinary edit callbacks must
   * not be reused because their field mapping may omit or overwrite status.
   */
  onApproveRecord?: (id: string, values: Record<string, unknown>) => boolean | "step_advanced" | Promise<boolean | "step_advanced">;
  /** Server-backed permission code required for the shared approval action. */
  approvalPermission?: string;
  /** Status field shown by this page after approval; defaults to approval_status. */
  approvalStatusField?: string;
  /** Persists the shared Reject Record action. Return true only after the authoritative store confirms rejection. */
  onRejectRecord?: (id: string, values: Record<string, unknown>) => boolean | Promise<boolean>;
  /** Server-backed permission code required for the shared rejection action. */
  rejectionPermission?: string;
  /** Status field shown by this page after rejection; defaults to approval_status. */
  rejectionStatusField?: string;
  /** Persists the shared Request Revision action and confirms the returned payload. */
  onRequestRevision?: (id: string, instructions: string) => boolean | Promise<boolean>;
  /** Server-backed permission code required for the shared revision action. */
  requestRevisionPermission?: string;
  /** Status field shown by this page after a revision request; defaults to approval_status. */
  requestRevisionStatusField?: string;
  /** Persist a validated cancellation reason before the UI reports success. */
  onCancelRecord?: (id: string, reason: string) => boolean | Promise<boolean>;
  /** SQL-backed permission required to cancel a record. */
  cancelPermission?: string;
  /** Override the primary submit button label on the last wizard step (default "Save"). */
  lastStepSubmitLabel?: string;
  /** When set, shows a "Save Draft" secondary button on every wizard step.
   *  Receives merged current+accumulated values and the existing draft ID (if any).
   *  Should return the saved meeting/draft ID (string) so subsequent saves can upsert instead of insert. */
  onSaveDraft?: (values: Record<string, unknown>, draftId?: string) => string | void | Promise<string | void>;
  /** Read the current authorized draft and its relationships before opening the wizard. */
  onResumeDraft?: (row: TableRow) => Promise<TableRow>;
  /** Optional custom handler to open a resumed draft (used by template-driven DynamicMeetingWizard). */
  onOpenDraft?: (freshRow: TableRow, stepIndex: number) => void | Promise<void>;
  /** Contextual search placeholder text (e.g. "Search meetings", "Search agenda items"). Falls back to "Search {entity}". */
  searchPlaceholder?: string;
  /** Explicit drawer title. If absent, GenPage auto-detects from row field names. */
  drawerTitle?: string;
  /** Called for any drawerAction ID that GenPage does not handle natively. Use to open contextual modals. */
  onCustomAction?: (actionId: string, row: TableRow) => void;
  /** Optional custom handler for Create Next Meeting (overrides generic modal). */
  onCreateNextMeeting?: (row: TableRow) => void | Promise<void>;
  /** When provided, clicking the entryBtn calls this instead of opening the built-in form modal. */
  onEntryBtnClick?: () => void;
  /** Open this modal ID on initial mount (e.g. "entry" to auto-open the Create form when ?create=1 is in the URL). */
  initialModal?: string;
  /** Row field key to use for status tab filtering. Auto-detected from badge columns if absent. */
  statusTabField?: string;
  /** Explicit ordered tab definitions. If absent, tabs are auto-generated from unique status values. */
  statusTabs?: StatusTabDef[];
}

export interface StatusTabDef {
  id: string;
  label: string;
  /**
   * Row field values that map to this tab. When provided, a row matches if its
   * status field equals any of these values (case-insensitive). When absent,
   * the row's field value is compared directly against `id`.
   */
  values?: string[];
  /**
   * Custom row matcher. Takes precedence over both `id` and `values`.
   * Use only when value-based matching is insufficient.
   */
  match?: (row: TableRow) => boolean;
}

/** Drawer group helper — creates a grouped ColDef section for the details drawer. */
export function dg(label: string, cols: FlatCol[]): ColDef {
  return { type: "group", group: { label, cols } };
}
/** Drawer flat field helper — creates a single flat ColDef row for the drawer. */
export function df(key: string, label: string, headerKey?: string): ColDef {
  return { type: "col", col: { key, label, headerKey } };
}

// ─── Data Constants ──────────────────────────────────────────────────────────
export const ZONES = ["All Types", "Executive", "Governance", "Advisory", "Technical"];
export const CIRCLES = ["All Committees", "Board of Directors", "Executive Committee", "Audit Committee", "Risk Management Committee"];
export const AY_OPTS = ["All Years", "2024", "2023", "2022", "2021"];
export const CIRCLES_DATA = ["Board of Directors", "Executive Committee", "Audit Committee", "Risk Management Committee", "Shariah Supervisory Committee", "Nomination & Remuneration Committee", "HR Committee", "IT Steering Committee"];
export const NAMES = ["344th Board Meeting", "128th Executive Committee Meeting", "56th Audit Committee Meeting", "42nd Risk Committee Meeting", "38th Shariah Committee Meeting", "29th NRC Meeting", "Board Strategy Session", "15th IT Steering Meeting", "Audit Review Meeting", "Annual General Meeting"];

// ─── Helper Functions ────────────────────────────────────────────────────────
export function gen(n: number, extra: (i: number) => TableRow = () => ({})): TableRow[] {
  return Array.from({ length: n }, (_, i) => ({
    id: String(i + 1),
    meeting_id: `MTG-2026-${String(i + 1).padStart(3, "0")}`,
    committee: CIRCLES_DATA[i % 8],
    meeting_title: NAMES[i % 10],
    meeting_year: AY_OPTS[i % 4 + 1],
    ...extra(i),
  }));
}

export function rgba(hex: string, a: number): string {
  const h = hex.replace("#", "");
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${a})`;
}

// ─── Column Helpers ──────────────────────────────────────────────────────────
export const fc = (key: string, label: string, opts: Partial<FlatCol> = {}): ColDef => ({ type: "col", col: { key, label, ...opts } });

export const BADGE = (key: string, label: string): ColDef => ({ type: "col", col: { key, label, badge: true, headerKey: "headers.status" } });

// ─── Filter Constants ────────────────────────────────────────────────────────
export const BASE_FILTERS: FilterDef[] = [
  { key: "meeting_type", label: "Meeting Type", labelKey: "labels.meetingType", type: "select", options: ZONES, optionKeys: { "All Types": "options.allTypes" } },
  { key: "committee", label: "Committee", labelKey: "labels.committee", type: "select", options: CIRCLES, optionKeys: { "All Committees": "options.allCommittees" } },
  { key: "meeting_year", label: "Meeting Year", labelKey: "labels.meetingYear", type: "select", options: AY_OPTS, optionKeys: { "All Years": "options.allYears" } },
  { key: "from", label: "From Date", labelKey: "labels.fromDate", type: "date" },
  { key: "to", label: "To Date", labelKey: "labels.toDate", type: "date" },
];

// ─── Action Sets (Import icons where needed) ─────────────────────────────────
// Note: Icons must be imported from lucide-react in consuming modules
// ROW_VIEW is the standard row action - only "View Details" appears in table rows
// All other actions (Edit, Approve, Reject, etc.) should be passed via drawerActions
