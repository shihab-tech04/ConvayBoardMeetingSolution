import React from "react";
import { useState, useEffect, useMemo, useRef, useContext, type CSSProperties, type ReactNode } from "react";
import { ReactReduxContext } from "react-redux";
import { UNSAFE_LocationContext } from "react-router";
import { toast } from "sonner";
import {
  Plus, Eye, CheckCircle, XCircle, RefreshCw, Edit2, Send,
  AlertTriangle, Clock, ChevronDown, ChevronUp, Trash2, Archive, FileText,
  CheckCircle2, Circle, Users, MoreVertical, LayoutPanelLeft,
} from "lucide-react";
import type { PageCfg, KpiDef, TableRow, ColDef, FilterDef } from "../modulePageUtils";
import { fc, BADGE } from "../modulePageUtils";
import type { RootState } from "../../store/store";
import {
  useAgendaRegistry,
  useAgendaDocumentLinkRegistry,
  useDocumentRegistry,
  useDocumentVersionRegistry,
  useMeetingRegistry,
  useLiveMeetingSessionRegistry,
  type Meeting,
  type LiveMeetingSession,
  type AgendaSubmission,
} from "../../data/boardMeetingData";
import { useBmsUserRegistry } from "../../data/bmsUsers";
import { useAccessSnapshot, hasAccess, reloadAccessSnapshot } from "../../services/supabase/convayAccess";
import { AgendaFormModal } from "../../components/agenda/AgendaFormModal";
import { AgendaDecisionContextDetails } from "../../components/agenda/AgendaDecisionContextDetails";
import { AgendaReviewDocuments } from "../../components/agenda/AgendaReviewDocuments";
import { UnifiedDocumentViewer } from "../../components/documents/UnifiedDocumentViewer";
import { AgendaStudioErrorBoundary } from "../../components/agenda/studio/AgendaStudioErrorBoundary";
import { AgendaSetupView } from "../../components/agenda/studio/AgendaSetupView";
import { AgendaGovernanceManager } from "../../components/agenda/studio/AgendaGovernanceManager";
import { useAgendaGovernanceCatalog } from "../../components/agenda/studio/useAgendaGovernanceCatalog";
import { AgendaThreeColumnBuilder } from "../../components/agenda/studio/AgendaThreeColumnBuilder";
import { AgendaTemplateGalleryView } from "../../components/agenda/studio/AgendaTemplateGalleryView";
import { AgendaFinalPreviewView } from "../../components/agenda/studio/AgendaFinalPreviewView";
import { AgendaSendReviewView } from "../../components/agenda/studio/AgendaSendReviewView";
import { AgendaReviewWorkspace } from "../../components/agenda/studio/AgendaReviewWorkspace";
import { AgendaArchiveDialog } from "../../components/agenda/studio/AgendaArchiveDialog";
import { AGENDA_STUDIO_COPY, type AgendaUiLocale } from "../../components/agenda/studio/agendaLocalization";
import {
  deriveActorScopeForAgenda,
  resolveAuthorizedAgendaProjection,
  summarizeApprovalProgress,
} from "../../components/agenda/studio/agendaPermissionsAndApproval";
import {
  readAgendaStudioMetadata,
  type AgendaGovernanceBodyOption,
} from "../../components/agenda/studio/agendaStudioTypes";
import { isStudioManagedAgendaTree } from "../../components/agenda/studio/agendaValidationAndReadiness";
import {
  fetchAuthoritativeDraftList,
  validateTemporaryAgendaForPromotion,
  type AuthoritativeDraftListRow,
  type TemporaryAgendaWithProvenance,
} from "../../components/agenda/studio/agendaLifecycleIntegration";
import type { AgendaAiTransport } from "../../components/agenda/studio/agendaAiAdapter";
import {
  toRevisionDecimalString,
  validateAgendaStagedUploadFile,
  type AgendaStudioRpcTransport,
} from "../../components/agenda/studio/agendaStudioApi";
import { useAgendaStudioController } from "../../components/agenda/studio/useAgendaStudioController";
import { openStagedAgendaPreview } from "../../components/agenda/studio/agendaStagedPreview";

import {
  fetchScopedAgendaRegister,
  type ScopedAgendaRegisterRow,
} from "../../components/agenda/studio/agendaScopedRegister";
import { Button } from "../../components/buttons/Button";
import { StatusBadge } from "../../components/badges/StatusBadge";
import { AppTextField } from "../../components/forms/AppTextField";
import { AppSelectField } from "../../components/forms/AppSelectField";
import { AppTextArea } from "../../components/forms/AppTextArea";
import { SConfirmModal } from "../../components/modals/SConfirmModal";
import { AppModal } from "../../components/modals/AppModal";
import { DynamicDetailsDrawer } from "../../components/drawers/DynamicDetailsDrawer";
import { UnifiedDataTable } from "../../components/tables/UnifiedDataTable";
import { KpiRow } from "../../components/cards/KpiRow";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { collectAgendaRegisterDescendants, collectAgendaRegisterAncestors } from "./agendaRegisterDescendants";
import { agendaBuilderPath } from "../../components/agenda/agendaBuilderHierarchy";
import { buildAgendaPreviewOutline } from "./agendaPreviewOutline";
 import { submitAgendaWithHistory } from "./submitAgendaWithHistory";
import { sanitizeAgendaHtml } from "../../utils/sanitizeAgendaHtml";
import { agendaPurposeMatches } from "./agendaPurposeFilter";
import { temporaryAgendaReviewContext } from "./temporaryAgendaReviewContext";
import { formatAgendaHistoryTimestamp, agendaHistoryComments } from "./agendaHistoryPresentation";
import { convayAuth } from "../../services/supabase/convayAuth";
import { finalizeOwnSuperAdminContent } from "../../services/supabase/convaySuperAdminAutoApproval";

// ── Duration helpers ──────────────────────────────────────────────────────────

function previewAgendaAttachment(
  resolve: () => Promise<{ ok: boolean; downloadUrl?: string }>,
  fileName: string,
) {
  void openStagedAgendaPreview(resolve, { fileName }).then((result) => {
    if (result === "blocked") toast.error("Allow pop-ups to preview this attachment.");
    if (result === "failed") toast.error("Could not open the attachment. Please try again.");
    if (result === "downloaded") toast.success("Attachment download started.");
  });
}

function parseDurationMin(s: string | undefined): number {
  if (!s) return 0;
  const m = /(\d+)\s*(?:min|m)/i.exec(s);
  if (m) return parseInt(m[1], 10);
  const h = /(\d+)\s*h/i.exec(s);
  return h ? parseInt(h[1], 10) * 60 : 0;
}

function formatMinutes(mins: number): string {
  if (mins <= 0) return "—";
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function formatDate(iso: string | undefined): string {
  if (!iso) return "—";
  try { return new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" }); }
  catch { return iso; }
}

// ── Hierarchy helpers ─────────────────────────────────────────────────────────

function getDescendants(id: string, items: AgendaSubmission[]): AgendaSubmission[] {
  // Match the canonical register/preview projection; corrupt cycles and duplicate IDs cannot recurse forever.
  return collectAgendaRegisterDescendants(id, items);
}

function asRec(a: AgendaSubmission): Record<string, string> {
  return a as unknown as Record<string, string>;
}

// ── Approval cascade helpers ──────────────────────────────────────────────────

type ApprovalDialogAction = "submit" | "approve" | "reject" | "request_revision" | "reopen";

function computeCascadeStatus(
  parentId: string,
  allItems: AgendaSubmission[],
  overrides: Map<string, string>,
): string {
  const descendants = getDescendants(parentId, allItems);
  const active = descendants.filter(d => (overrides.get(d.id) ?? d.approval_status) !== "Archived");
  // A child review must never silently approve its parent. Parent approval
  // requires a separate, explicit approver action and audit event.
  const parentStatus = allItems.find(a => a.id === parentId)?.approval_status ?? "Draft";
  // Child activity cannot submit a Draft/Reopened/Revision Requested parent
  // on behalf of its author. The parent must be explicitly submitted first.
  if (["Draft", "Incomplete", "Reopened", "Revision Requested", "Rejected"].includes(parentStatus)) {
    return parentStatus;
  }
  const alreadyApproved = parentStatus === "Approved";
  if (active.length === 0) return alreadyApproved ? "Approved" : "Pending Approval";
  const allApproved = active.every(d => (overrides.get(d.id) ?? d.approval_status) === "Approved");
  if (allApproved) return alreadyApproved ? "Approved" : "Pending Approval";
  const anyApproved = active.some(d => (overrides.get(d.id) ?? d.approval_status) === "Approved");
  return anyApproved ? "Partially Approved" : "Pending Approval";
}

function cascadeStatusUp(
  changedId: string,
  changedStatus: string,
  allItems: AgendaSubmission[],
  updateFn: (id: string, newStatus: string, prevStatus: string) => void,
): void {
  const overrides = new Map<string, string>([[changedId, changedStatus]]);
  // Validate the entire parent chain before any cascade. A malformed cycle
  // must not write a partial set of misleading ancestor approval statuses.
  for (const parent of collectAgendaRegisterAncestors(changedId, allItems)) {
    const parentId = parent.id;
    const prevStatus = overrides.get(parentId) ?? parent.approval_status ?? "Draft";
    const newStatus = computeCascadeStatus(parentId, allItems, overrides);
    if (newStatus !== prevStatus) updateFn(parentId, newStatus, prevStatus);
    overrides.set(parentId, newStatus);
  }
}

// ── View / tab constants ──────────────────────────────────────────────────────

type View = "all" | "mine" | "pending_mine" | "cc" | "temp" | "archived";

const APPROVAL_QUEUE_STATUSES = new Set([
  "Pending Review", "Pending", "Pending Approval",
  "Ready for Review", "Revision Requested", "Partially Approved", "Rejected", "Reopened",
]);
const SUBMITTABLE_STATUSES    = new Set(["Draft", "Incomplete", "Reopened", "Revision Requested"]);
const REVIEW_DECISION_STATUSES = new Set(["Pending Approval", "Pending Review", "Ready for Review", "Partially Approved"]);
const REOPENABLE_STATUSES = new Set(["Approved", "Rejected"]);
const TEMP_REVIEW_STATUSES    = new Set([
  "Draft", "Incomplete", "Pending Approval", "Pending Review", "Pending", "Ready for Review",
  "Revision Requested", "Partially Approved", "Reopened", "Approved", "Rejected", "Archived",
]);

// ── Agenda-specific filter definitions ────────────────────────────────────────

const AGENDA_FILTERS: FilterDef[] = [
  {
    key: "approval_status",
    label: "Status",
    type: "select",
    options: ["Draft", "Pending Approval", "Partially Approved", "Approved", "Revision Requested", "Rejected", "Reopened", "Archived"],
  },
  { key: "owner_name",    label: "Owner",          type: "text" },
  { key: "purpose_filter", label: "Purpose",         type: "select",
    options: ["For Information", "For Discussion", "For Review", "For Approval", "For Decision", "For noting"] },
  { key: "confidentiality", label: "Confidentiality", type: "select",
    options: ["Public", "Internal", "Confidential", "Strictly Confidential", "Restricted"] },
  { key: "has_children",  label: "Has Child Agendas", type: "select", options: ["Yes", "No"] },
];

// ── Shared temp-view config (unchanged) ───────────────────────────────────────

const SHARED_COLS: ColDef[] = [
  fc("agenda_title_display", "Agenda Title"),
  BADGE("level_badge",       "Level"),
  fc("submitted_by",         "Submitted By"),
  fc("priority",             "Priority"),
  fc("submission_date",      "Submission Date"),
  BADGE("approval_status",   "Status"),
];

const SHARED_MOBILE: PageCfg["mobileCardMapping"] = {
  primary:    "agenda_title",
  identifier: "agenda_id",
  meta:       ["submitted_by", "priority"],
  status:     "approval_status",
  date:       "submission_date",
};

const LEVEL_PREFIX: Record<number, string> = { 1: "", 2: "  ↳ ", 3: "    ↳↳ " };

// ── Style constants ───────────────────────────────────────────────────────────

const PANEL_SECTION: CSSProperties = { padding: "12px 14px", borderBottom: "1px solid var(--color-border)" };

// ── Minimal drawer column schemas ─────────────────────────────────────────────

// Drawer column schemas use the DynamicDetailsDrawer local ColumnDef shape (key+label only)
const PARENT_DRAWER_COLS = [
  { key: "agenda_title",     label: "Title" },
  { key: "agenda_reference", label: "Reference" },
  { key: "confidentiality",  label: "Confidentiality" },
  { key: "approval_status",  label: "Status" },
  { key: "purpose",          label: "Purpose" },
  { key: "agenda_category",  label: "Category" },
  { key: "owner_name",       label: "Owner" },
  { key: "created_at",       label: "Created" },
  { key: "updated_at",       label: "Last Updated" },
];

const CHILD_DRAWER_COLS = [
  { key: "agenda_title",       label: "Title" },
  { key: "parent_title",       label: "Parent Agenda" },
  { key: "approval_status",    label: "Status" },
  { key: "purpose",            label: "Purpose" },
  { key: "presenter_name",     label: "Presenter" },
  { key: "estimated_duration", label: "Duration" },
  { key: "confidentiality",    label: "Confidentiality" },
  { key: "created_at",         label: "Created" },
  { key: "updated_at",         label: "Last Updated" },
];

// ── Component ─────────────────────────────────────────────────────────────────

export interface Register4ListPageProps {
  aiTransportOverride?: AgendaAiTransport;
  studioRpcClientOverride?: AgendaStudioRpcTransport;
}

export function Register4ListPage({
  aiTransportOverride,
  studioRpcClientOverride,
}: Register4ListPageProps = {}) {
  const registry    = useAgendaRegistry();
  const linkReg     = useAgendaDocumentLinkRegistry();
  const docReg      = useDocumentRegistry();
  const versionReg  = useDocumentVersionRegistry();
  const meetingReg  = useMeetingRegistry();
  const sessionReg  = useLiveMeetingSessionRegistry();
  const bmsUserReg  = useBmsUserRegistry();
  const access = useAccessSnapshot();
  const currentUser = useCurrentUser();
  const governance = useAgendaGovernanceCatalog(
    access.loaded && !access.error && hasAccess("gov_body_view", access) ? currentUser.id : "",
  );
  const [governanceManagerOpen, setGovernanceManagerOpen] = useState(false);
  const reduxCtx = useContext(ReactReduxContext);
  const initialStoreLang = (reduxCtx?.store?.getState() as RootState | undefined)?.settings?.language;
  const prefLang = (currentUser as { preferred_language?: string }).preferred_language;
  const userPrefBn =
    prefLang?.toLowerCase().startsWith("bn") ||
    prefLang?.toLowerCase() === "bengali";
  const initialStoreIsDesktop =
    (reduxCtx?.store?.getState() as RootState | undefined)?.ui?.isDesktop ?? true;
  const [storeLocale, setStoreLocale] = useState<AgendaUiLocale>(
    initialStoreLang === "bn" ? "bn" : initialStoreLang === "en" ? "en" : userPrefBn ? "bn" : "en",
  );
  const [isDesktop, setIsDesktop] = useState<boolean>(initialStoreIsDesktop);

  useEffect(() => {
    const store = reduxCtx?.store;
    if (!store) {
      setStoreLocale(userPrefBn ? "bn" : "en");
      setIsDesktop(true);
      return;
    }
    const sync = () => {
      const state = store.getState() as RootState;
      const lang = state.settings?.language;
      setStoreLocale(lang === "bn" ? "bn" : "en");
      setIsDesktop(state.ui?.isDesktop ?? true);
    };
    sync();
    return store.subscribe(sync);
  }, [reduxCtx, userPrefBn]);

  const locale: AgendaUiLocale = storeLocale;
  const locationCtx = useContext(UNSAFE_LocationContext);
  const [windowSearch, setWindowSearch] = useState<string>(() =>
    typeof window !== "undefined" ? window.location.search : "",
  );
  useEffect(() => {
    if (typeof window === "undefined") return;
    const syncSearch = () => setWindowSearch(window.location.search);
    window.addEventListener("popstate", syncSearch);
    return () => window.removeEventListener("popstate", syncSearch);
  }, []);
  const activeSearch = locationCtx?.location?.search ?? windowSearch;

  // ── View state ────────────────────────────────────────────────────────────
  const [activeView, setActiveView] = useState<View>("all");
  const [openRowMenuId, setOpenRowMenuId] = useState<string | null>(null);
  const [pendingPromotedAgendaId, setPendingPromotedAgendaId] = useState<string | null>(null);
  const handledDeepLinkKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!openRowMenuId) return;
    const close = () => setOpenRowMenuId(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenRowMenuId(null);
    };
    document.addEventListener("click", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [openRowMenuId]);

  // ── Modal state ───────────────────────────────────────────────────────────
  const [modalOpen,      setModalOpen]      = useState(false);
  const [editAgendaId,   setEditAgendaId]   = useState<string | null>(null);
  const [initialChildId, setInitialChildId] = useState<string | null>(null);

  // ── Expandable row state (persisted across drawer open/close) ────────────
  const [expandedParentIds, setExpandedParentIds] = useState<Set<string>>(new Set());

  // ── Drawer state ──────────────────────────────────────────────────────────
  const [drawerOpen,     setDrawerOpen]     = useState(false);
  const [drawerParentId, setDrawerParentId] = useState<string | null>(null);
  const [drawerChildId,  setDrawerChildId]  = useState<string | null>(null);

  // ── Search / filter / pagination for All view ────────────────────────────
  const [allSearch,    setAllSearch]    = useState("");
  const [allFilters,   setAllFilters]   = useState<Record<string, string>>({});
  const [allApplied,   setAllApplied]   = useState<Record<string, string>>({});
  const [allPage,      setAllPage]      = useState(1);
  const PER_PAGE = 10;

  // ── Approval queue search / pagination ───────────────────────────────────
  const [approvalSearch, setApprovalSearch] = useState("");
  const [approvalPage,   setApprovalPage]   = useState(1);

  // ── Navigation confirmation ───────────────────────────────────────────────
  const [confirmDialog, setConfirmDialog] = useState<{
    title: string; message: string; onConfirm: () => void;
    confirmLabel?: string; danger?: boolean;
  } | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<AgendaSubmission | null>(null);

  // ── Approval dialog ───────────────────────────────────────────────────────
  const [approvalDialog, setApprovalDialog] = useState<{
    action: ApprovalDialogAction; agendaId: string;
    note: string; reason: string; impact: string;
    errors: Record<string, string>;
  } | null>(null);

  // Prevent concurrent submit requests and premature close while the SQL write is pending.
  const submitInFlight = useRef(false);
  const [submitSaving, setSubmitSaving] = useState(false);

  // ── Full preview modal ────────────────────────────────────────────────────
  const [previewParentId, setPreviewParentId] = useState<string | null>(null);

  // ── User helpers ──────────────────────────────────────────────────────────
  const activeUsers = bmsUserReg.items.filter(u =>
    u.account_status !== "inactive" && u.account_status !== "deactivated" && u.account_status !== "archived",
  );

  // Ownership must use stable account identifiers, never a non-unique display name.
  const UUID_V4_LIKE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function resolveUserName(userId: string): string {
    if (!userId) return "";
    const fromRegistry = bmsUserReg.items.find(u => u.id === userId)?.name;
    if (fromRegistry) return fromRegistry;
    if (userId === currentUser.id && currentUser.name && !UUID_V4_LIKE_RE.test(currentUser.name)) {
      return currentUser.name;
    }
    const fromGovernance = governance.catalog?.members.find(m => m.id === userId)?.name;
    if (fromGovernance) return fromGovernance;
    return userId;
  }

  // ── Centralized permission check (replaces designation string-matching) ───
  // Read the authenticated server's own effective permission codes. Display
  // names and employee IDs are not identity or authorization evidence.
  // SQL/RLS still enforces every write independently of the UI.
  function hasPermission(action: string): boolean {
    const permMap: Record<string, string> = {
      submit:           "agd_submit",
      approve:          "agd_approve",
      reject:           "agd_approve",
      request_revision: "agd_review",
      reopen:           "agd_approve",
      archive:          "agd_approve",
      restore:          "agd_approve",
      view_history:     "agd_view",
      create:           "agd_submit",
      edit:             "agd_submit",
    };
    const permId = permMap[action];
    return !!permId && hasAccess(permId, access);
  }

  // ── Doc count helper ──────────────────────────────────────────────────────
  const docCount = (id: string) => linkReg.items.filter(l => l.agenda_id === id).length;

  // ── Actions ───────────────────────────────────────────────────────────────

  // Fail closed if a batch references a record without an authoritative SQL revision.
  function requireAgendaRevision(id: string): number {
    const revision = registry.getRevision?.(id);
    if (!Number.isSafeInteger(revision) || (revision ?? 0) < 1) {
      throw new Error("Agenda records have changed. Refresh before saving.");
    }
    return revision!;
  }

  // R5-02: Lossless decimal-string revision lookup for Studio C01-C06 big-integer revisions (> MAX_SAFE_INTEGER).
  function requireAgendaRevisionDecimal(id: string): string {
    const row = registry.items.find((a) => a.id === id) as
      | (AgendaSubmission & { revision?: string | number | bigint })
      | undefined;
    const rawRev = registry.getRevisionDecimal?.(id) ?? row?.revision ?? registry.getRevision?.(id);
    const dec = toRevisionDecimalString(rawRev);
    if (!dec) {
      throw new Error("Agenda records have changed. Refresh before saving.");
    }
    return dec;
  }

  const governanceBodies = useMemo<AgendaGovernanceBodyOption[]>(
    () => governance.catalog?.bodies ?? [],
    [governance.catalog],
  );
  const governanceBodyOptions = useMemo(
    () => governanceBodies.map((b) => b.name),
    [governanceBodies],
  );

  const registerScrollYRef = useRef<number>(0);
  const registerTriggerElRef = useRef<HTMLElement | null>(null);
  const prevStudioStageRef = useRef<string>("register");
  const [stagedUploadFile, setStagedUploadFile] = useState<File | null>(null);
  const [stagedUploadError, setStagedUploadError] = useState<string | null>(null);

  const studio = useAgendaStudioController({
    registry,
    linkReg,
    docReg,
    versionReg,
    activeUsers,
    governanceBodyOptions,
    governanceBodies,
    access,
    currentUser,
    locale,
    requireAgendaRevision,
    requireAgendaRevisionDecimal,
    hasPermission,
    aiTransportOverride,
    studioRpcClientOverride,
  });

  const studioRef = useRef(studio);
  studioRef.current = studio;

  const [authoritativeDraftState, setAuthoritativeDraftState] = useState<{
    status: "idle" | "loading" | "ready" | "unavailable" | "forbidden" | "error";
    rows: AuthoritativeDraftListRow[];
    total: number;
    limit: number;
    offset: number;
    error?: string;
    scopeKey: string;
    requestKey?: string;
  }>({
    status: "idle",
    rows: [],
    total: 0,
    limit: PER_PAGE,
    offset: 0,
    scopeKey: "",
  });
  const [draftListReloadTick, setDraftListReloadTick] = useState(0);
  const [scopedRegisterReload, setScopedRegisterReload] = useState(0);
  const [scopedRegister, setScopedRegister] = useState<{
    key: string; status: "idle" | "loading" | "ready" | "error"; rows: ScopedAgendaRegisterRow[];
  }>({ key: "", status: "idle", rows: [] });
  const scopedRegisterKey = `${currentUser.id}::${studio.explicitTenantId ?? "default"}`;
  const scopedRegisterEnabled = Boolean(
    studio.backendCapabilities.probed && studio.backendCapabilities.rpcAvailable &&
    studio.backendCapabilities.c11HistoryAvailable && access.loaded && !access.error && currentUser.id,
  );
  useEffect(() => {
    if (!scopedRegisterEnabled || studio.stage !== "register") return;
    const controller = new AbortController();
    setScopedRegister({ key: scopedRegisterKey, status: "loading", rows: [] });
    void fetchScopedAgendaRegister(currentUser.id, studio.explicitTenantId ?? null, controller.signal)
      .then(rows => {
        if (!controller.signal.aborted) setScopedRegister({ key: scopedRegisterKey, status: "ready", rows });
      })
      .catch(() => {
        if (!controller.signal.aborted) setScopedRegister({ key: scopedRegisterKey, status: "error", rows: [] });
      });
    return () => controller.abort();
  }, [scopedRegisterEnabled, scopedRegisterKey, scopedRegisterReload, studio.stage, currentUser.id, studio.explicitTenantId]);
  const scopedRegisterRows = useMemo(
    () => scopedRegisterEnabled && scopedRegister.key === scopedRegisterKey && scopedRegister.status === "ready"
      ? scopedRegister.rows : [],
    [scopedRegisterEnabled, scopedRegisterKey, scopedRegister],
  );
  const scopedRegisterById = useMemo(
    () => new Map(scopedRegisterRows.map(row => [row.root_id, row])),
    [scopedRegisterRows],
  );
  const draftListSeqRef = useRef(0);
  const draftListScopeKey = `${currentUser.id}::${studio.explicitTenantId ?? "default"}::${access.loaded ? "1" : "0"}::${access.error ?? ""}::${hasPermission("create") ? "1" : "0"}::${hasPermission("view_history") ? "1" : "0"}`;
  const draftListEnabled = Boolean(
    studio.backendCapabilities.probed &&
      studio.backendCapabilities.rpcAvailable &&
      studio.backendCapabilities.draftListAvailable &&
      access.loaded &&
      !access.error &&
      Boolean(currentUser.id),
  );
  const rawDraftListQuery = (activeView === "mine" ? approvalSearch : allSearch).trim().slice(0, 180);
  const activeDraftListPage = activeView === "mine" ? approvalPage : allPage;
  const draftRequestKey = JSON.stringify([draftListScopeKey, activeView, rawDraftListQuery, activeDraftListPage, draftListReloadTick]);
  // A new search/page/scope is unresolved even before its debounced request starts.
  const draftRequestCurrent = authoritativeDraftState.scopeKey === draftListScopeKey &&
    authoritativeDraftState.requestKey === draftRequestKey;

  useEffect(() => {
    draftListSeqRef.current += 1;
    setDrawerOpen(false);
    setDrawerParentId(null);
    setDrawerChildId(null);
    setAuthoritativeDraftState({
      status: "idle",
      rows: [],
      total: 0,
      limit: PER_PAGE,
      offset: 0,
      scopeKey: draftListScopeKey,
    });
  }, [draftListScopeKey]);

  useEffect(() => {
    if (!draftListEnabled) return;
    if (activeView !== "all" && activeView !== "mine") return;
    const seq = ++draftListSeqRef.current;
    const controller = new AbortController();
    const offset = Math.max(0, (activeDraftListPage - 1) * PER_PAGE);
    const runFetch = () => {
      setAuthoritativeDraftState((prev) =>
        prev.scopeKey === draftListScopeKey
          ? { ...prev, status: "loading", error: undefined, requestKey: draftRequestKey }
          : {
              status: "loading",
              rows: [],
              total: 0,
              limit: PER_PAGE,
              offset,
              scopeKey: draftListScopeKey,
              requestKey: draftRequestKey,
            },
      );
      void fetchAuthoritativeDraftList({
        rpcClient: studioRef.current.studioRpcClient,
        capabilities: studioRef.current.backendCapabilities,
        tenantId: studioRef.current.explicitTenantId ?? null,
        query: rawDraftListQuery,
        limit: PER_PAGE,
        offset,
        signal: controller.signal,
      }).then((result) => {
        if (controller.signal.aborted || draftListSeqRef.current !== seq) return;
        if (result.ok) {
          setAuthoritativeDraftState({
            status: "ready",
            rows: result.rows,
            total: result.total,
            limit: result.limit,
            offset: result.offset,
            scopeKey: draftListScopeKey,
            requestKey: draftRequestKey,
          });
        } else {
          setAuthoritativeDraftState({
            status: result.kind,
            rows: [],
            total: 0,
            limit: PER_PAGE,
            offset,
            error: result.error,
            scopeKey: draftListScopeKey,
            requestKey: draftRequestKey,
          });
        }
      });
    };
    const debounceMs = rawDraftListQuery.length > 0 ? 180 : 0;
    if (debounceMs === 0) {
      runFetch();
      return () => {
        controller.abort();
      };
    }
    const timer = window.setTimeout(runFetch, debounceMs);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    activeDraftListPage,
    activeView,
    draftListEnabled,
    draftListReloadTick,
    draftListScopeKey,
    draftRequestKey,
    rawDraftListQuery,
  ]);

  useEffect(() => {
    const prev = prevStudioStageRef.current;
    prevStudioStageRef.current = studio.stage;
    if (prev !== "register" && studio.stage === "register") {
      if (draftListEnabled) {
        setDraftListReloadTick((n) => n + 1);
      }
      if (typeof window !== "undefined") {
        window.scrollTo({ top: registerScrollYRef.current });
      }
      if (registerTriggerElRef.current && typeof registerTriggerElRef.current.focus === "function") {
        registerTriggerElRef.current.focus();
      }
    }
  }, [draftListEnabled, studio.stage]);

  useEffect(() => {
    if (!pendingPromotedAgendaId) return;
    const promoted = registry.items.find((a) => a.id === pendingPromotedAgendaId);
    if (!promoted) return;
    setPendingPromotedAgendaId(null);
    setActiveView("all");
    studioRef.current.openBuilder(promoted.id);
  }, [pendingPromotedAgendaId, registry.items]);

  useEffect(() => {
    const searchStr = activeSearch.trim();
    if (!searchStr) return;
    const params = new URLSearchParams(searchStr);
    if (!params.has("agendaRoot")) return;
    if (!access.loaded || registry.loading || !studio.backendCapabilities.probed) return;
    const deepLinkKey = `${currentUser.id}::${searchStr}`;
    if (handledDeepLinkKeyRef.current === deepLinkKey) return;
    handledDeepLinkKeyRef.current = deepLinkKey;

    if (access.error || registry.error) {
      toast.error(access.error || registry.error || AGENDA_STUDIO_COPY[locale].messages.c14NotificationBlocked);
      return;
    }

    const rootId = (params.get("agendaRoot") ?? "").trim();
    const rawVersion = (params.get("version") ?? "").trim();
    const rawRound = params.get("round")?.trim();
    const itemId = params.get("item")?.trim() || null;
    const tenantId = params.get("tenantId")?.trim() || null;
    const versionNo = /^\d+$/.test(rawVersion) ? Number.parseInt(rawVersion, 10) : 0;
    const roundNo =
      rawRound === undefined || rawRound === ""
        ? null
        : /^\d+$/.test(rawRound)
          ? Number.parseInt(rawRound, 10)
          : 0;

    let cancelled = false;
    let completed = false;
    void studioRef.current
      .resolveNotificationTarget({
        rootId,
        versionNo,
        roundNo,
        itemId,
        tenantId,
      })
      .then((res) => {
        completed = true;
        if (cancelled) return;
        if (!res.allowed || !res.rootId) {
          toast.error(res.error || AGENDA_STUDIO_COPY[locale].messages.c14NotificationBlocked);
          return;
        }
        if (res.stage === "builder") {
          studioRef.current.openBuilder(res.itemId || res.rootId);
        } else {
          studioRef.current.openReviewWorkspace(res.itemId || res.rootId, {
            versionNo: res.versionNo ?? null,
            roundNo: res.roundNo ?? null,
            itemId: res.itemId ?? res.rootId,
            isHistoricalOnly: Boolean(res.isHistoricalOnly),
          });
        }
      });
    return () => {
      cancelled = true;
      if (!completed && handledDeepLinkKeyRef.current === deepLinkKey) {
        handledDeepLinkKeyRef.current = null;
      }
    };
  }, [
    access.error,
    access.loaded,
    activeSearch,
    currentUser.id,
    locale,
    registry.error,
    registry.loading,
    studio.backendCapabilities.probed,
  ]);

  function captureRegisterContext() {
    if (typeof window !== "undefined") {
      registerScrollYRef.current = window.scrollY;
    }
    if (typeof document !== "undefined" && document.activeElement instanceof HTMLElement) {
      registerTriggerElRef.current = document.activeElement;
    }
  }

  const agendaStudioCreateReady =
    studio.backendCapabilities.probed &&
    studio.backendCapabilities.authoritativeWriteReadAvailable;

  function openAdd() {
    // Mirror the SQL registry's agd_submit capability. A read-only user must
    // never be sent into a form that can only fail on Save.
    if (!hasPermission("create")) {
      toast.error("You do not have permission to create agendas.");
      return;
    }
    if (registry.loading || registry.error) {
      toast.error("Agenda data is not ready. Refresh it before creating an agenda.");
      return;
    }
    if (!agendaStudioCreateReady) {
      toast.error(AGENDA_STUDIO_COPY[locale].messages.studioWriteUnavailable);
      return;
    }
    captureRegisterContext();
    studio.openCreateSetup();
  }
  function openLegacyModal(agendaId: string | null, childId?: string | null) {
    setEditAgendaId(agendaId); setInitialChildId(childId ?? null); setModalOpen(true);
  }
  function openEdit(agendaId: string, childId?: string | null) {
    const frozen = scopedRegisterById.get(agendaId);
    if (frozen) {
      captureRegisterContext();
      void studio.openAuthoritativeDraft(frozen.root_id, frozen.version_no, {
        readOnly: true, historical: frozen.historical,
      });
      return;
    }
    const authDraft = authoritativeDraftByRootId.get(agendaId);
    if (authDraft && !childId) {
      captureRegisterContext();
      void studio.openAuthoritativeDraft(authDraft.root_id, authDraft.version_no);
      return;
    }
    const item = registry.items.find(a => a.id === agendaId);
    if (!item) return;
    if (item.is_temporary) {
      if (!localReviewContext(item).ready) { toast.error(localReviewContext(item).reason); return; }
      openLegacyModal(agendaId, childId);
      return;
    }
    captureRegisterContext();
    const rootItem = item.parent_agenda_id ? (agendaBuilderPath(agendaId, registry.items)?.[0] ?? item) : item;
    const rootStatus = rootItem.approval_status ?? "Draft";
    if (["Draft", "Incomplete", "Reopened", "Revision Requested"].includes(rootStatus)) {
      if (draftListEnabled && !childId && isStudioManagedAgendaTree(rootItem, allItems)) {
        void studio.openAuthoritativeDraft(rootItem.id);
        return;
      }
      studio.openBuilder(childId ?? agendaId);
      return;
    }
    studio.openReviewWorkspace(rootItem.id);
  }
  function closeModal() {
    setModalOpen(false); setEditAgendaId(null); setInitialChildId(null);
  }

  // ── Drawer helpers ────────────────────────────────────────────────────────

  function openParentDrawer(parentId: string) {
    if (scopedRegisterById.has(parentId)) {
      openEdit(parentId);
      return;
    }
    const parent = registry.items.find((a) => a.id === parentId);
    if (parent) {
      const sc = deriveActorScopeForAgenda(parent, currentUser.id, currentUser.name, access);
      const proj = resolveAuthorizedAgendaProjection({
        root: parent,
        liveChildItems: collectAgendaRegisterDescendants(parent.id, registry.items),
        liveDocLinks: linkReg.items,
        scope: sc,
      });
      if (!proj.authorized) {
        toast.error("You do not have permission to view this agenda.");
        return;
      }
    }
    setDrawerParentId(parentId); setDrawerChildId(null); setDrawerOpen(true);
  }
  function openChildDrawer(childId: string, parentId: string) {
    const parent = registry.items.find((a) => a.id === parentId);
    if (parent) {
      const sc = deriveActorScopeForAgenda(parent, currentUser.id, currentUser.name, access);
      const proj = resolveAuthorizedAgendaProjection({
        root: parent,
        liveChildItems: collectAgendaRegisterDescendants(parent.id, registry.items),
        liveDocLinks: linkReg.items,
        scope: sc,
      });
      if (!proj.authorized) {
        toast.error("You do not have permission to view this agenda.");
        return;
      }
    }
    setDrawerParentId(parentId); setDrawerChildId(childId); setDrawerOpen(true);
  }
  function closeDrawer() {
    setDrawerOpen(false);
  }
  function backToParent() {
    setDrawerChildId(null);
  }

  // ── Toggle expand ─────────────────────────────────────────────────────────

  function toggleExpand(rowId: string) {
    setExpandedParentIds(prev => {
      const next = new Set(prev);
      if (next.has(rowId)) next.delete(rowId); else next.add(rowId);
      return next;
    });
  }

  // Clean up expand IDs when records disappear
  useEffect(() => {
    const existingIds = new Set(registry.items.map(a => a.id));
    setExpandedParentIds(prev => {
      const next = new Set([...prev].filter(id => existingIds.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [registry.items]);

  // ── Audit / history ───────────────────────────────────────────────────────

  // ── Approval dialog ───────────────────────────────────────────────────────

  function localReviewContext(item: AgendaSubmission) {
    if (!item.is_temporary) return { ready: true, reason: "" };
    if (meetingReg.loading || sessionReg.loading || meetingReg.error || sessionReg.error) {
      return { ready: false, reason: "Meeting closure is not available. Refresh before reviewing." };
    }
    return temporaryAgendaReviewContext(item, meetingReg.items, sessionReg.items);
  }

  function openApprovalDialog(agendaId: string, action: ApprovalDialogAction) {
    const item = registry.items.find(a => a.id === agendaId);
    if (!item) return;
    if (isStudioManagedAgendaTree(item, registry.items)) {
      toast.info("Open this agenda in Convay Agenda Studio to submit or review.");
      openEdit(item.parent_agenda_id || item.id, null);
      return;
    }
    // Retain the established owner-submit path, but resolve ownership by stable BMS ID.
    // All persisted updates remain subject to authoritative server/RLS permission checks.
    // SQL requires agd_submit even for the record owner; do not offer an
    // action the server will inevitably deny.
    const permitted = hasPermission(action);
    if (!permitted) {
      toast.error(`You don't have permission to ${action.replace(/_/g, " ")} agendas.`);
      return;
    }

    const review = localReviewContext(item);
    if (!review.ready) { toast.error(review.reason); return; }
    if (action === "submit" && !SUBMITTABLE_STATUSES.has(item.approval_status ?? "")) {
      toast.info(`Cannot submit from "${item.approval_status}" status.`); return;
    }
    if (action === "approve" && item.approval_status === "Approved") {
      toast.info("This agenda is already approved."); return;
    }
    if (action === "approve" && !REVIEW_DECISION_STATUSES.has(item.approval_status ?? "")) {
      toast.error("Submit the agenda for review before approving."); return;
    }
    if (action === "reopen" && !REOPENABLE_STATUSES.has(item.approval_status ?? "")) {
      toast.info("Only Approved or Rejected agendas can be reopened."); return;
    }
    if ((action === "reject" || action === "request_revision") && !REVIEW_DECISION_STATUSES.has(item.approval_status ?? "")) {
      toast.info("Submit the agenda for review before making a decision."); return;
    }

    setApprovalDialog({ action, agendaId, note: "", reason: "", impact: "", errors: {} });
  }

  async function executeApprovalAction() {
    if (!approvalDialog || submitSaving || submitInFlight.current) return;
    const { action, agendaId, note, reason, impact } = approvalDialog;
    const errs: Record<string, string> = {};
    if (action === "reject" && !reason.trim()) errs.reason = "Rejection reason is required.";
    if (action === "request_revision" && !note.trim()) errs.note = "Revision note is required.";
    if (Object.keys(errs).length) { setApprovalDialog(d => d ? { ...d, errors: errs } : null); return; }

    const item = registry.items.find(a => a.id === agendaId);
    if (!item) { toast.error("Agenda no longer exists. Refresh and retry."); return; }
    if (isStudioManagedAgendaTree(item, registry.items)) {
      toast.info("Studio-managed agendas must be submitted and reviewed inside Agenda Studio.");
      setApprovalDialog(null);
      return;
    }
    // Parent approval must never silently bypass child review.
    if (action === "approve" && getDescendants(agendaId, registry.items)
      .some(d => d.approval_status !== "Approved" && d.approval_status !== "Archived")) {
      toast.error("Approve every active child agenda before approving its parent.");
      return;
    }

    submitInFlight.current = true;
    setSubmitSaving(true);
    try {
      if (item.is_temporary) {
        const [meetings, sessions] = await Promise.all([
          convayAuth.registry<Meeting>("bms.meetings", "list"),
          convayAuth.registry<LiveMeetingSession>("bms.liveSessions", "list"),
        ]);
        const review = temporaryAgendaReviewContext(item, meetings.records.map(r=>r.payload), sessions.records.map(r=>r.payload));
        if (!review.ready) throw new Error(review.reason);
      }
      if (action === "submit") {
        const permitted = hasPermission("submit");
        if (!permitted) throw new Error("You do not have permission to submit agendas.");
        if (access.loaded && access.is_super_admin && !item.is_temporary) {
          // Reuse the exact verified root-author SQL path for existing Draft
          // agenda trees; the server confirms actor ownership of every child.
          await finalizeOwnSuperAdminContent("agenda",item.parent_agenda_id||item.id);
        } else {
          await submitAgendaWithHistory(
            item, registry, { name: currentUser.name, role: currentUser.designation },
            note, permitted,
          );
        }
      } else {
        if (!hasPermission(action)) throw new Error("You do not have permission to review this agenda.");
        const previous = item.approval_status ?? "Draft";
        const next = {
          approve: "Approved", reject: "Rejected",
          request_revision: "Revision Requested", reopen: "Reopened",
        }[action];
        if (!next) throw new Error("Invalid agenda transition");
        const at = new Date().toISOString();
        const actionReason = reason.trim() + (impact.trim() ? ` | Impact: ${impact.trim()}` : "");
        // Build ALL child + ancestor changes first. The existing SQL batch RPC
        // processes them in one transaction and rolls all back on any denial.
        const ops: Array<{
          entity_key: "bms.agenda"; action: "update"; record_id: string;
          expected_revision: number; payload: Record<string, unknown>;
        }> = [];
        const makePatch = (row: AgendaSubmission, newStatus: string, oldStatus: string, kind: string) => ({
          approval_status: newStatus,
          meeting_readiness: newStatus === "Approved" ? "Meeting Ready" : "In Review",
          approval_history: [...(row.approval_history ?? []), {
            status: newStatus, prev_status: oldStatus, action: kind,
            by: currentUser.name, actor_role: currentUser.designation, at,
            note: note.trim(), reason: actionReason,
          }],
          updated_at: at,
        });
        ops.push({ entity_key: "bms.agenda", action: "update", record_id: agendaId,
          expected_revision: requireAgendaRevision(agendaId),
          payload: makePatch(item, next, previous, action) });
        const snapshot = registry.items.map(a => a.id === agendaId ? { ...a, approval_status: next } : a);
        // A standalone reviewer may request revisions without gaining
        // approver authority to update parent status/history. Parent readiness
        // is still checked against every child in meeting selection and SQL.
        if (action !== "request_revision" || hasPermission("approve")) cascadeStatusUp(agendaId, next, snapshot, (parentId, newStatus, oldStatus) => {
          const parent = registry.items.find(a => a.id === parentId);
          if (!parent) throw new Error("The agenda hierarchy changed. Refresh before reviewing.");
          ops.push({ entity_key: "bms.agenda", action: "update", record_id: parentId,
            expected_revision: requireAgendaRevision(parentId),
            payload: makePatch(parent, newStatus, oldStatus, "auto_cascade") });
        });
        // No optimistic local state, no misleading success, no multiple partial writes.
        await convayAuth.applyAgendaBatch(ops);
      }
      await registry.refresh?.();
      toast.success({
        submit: access.loaded && access.is_super_admin && !item.is_temporary
          ? "Super Admin agenda and its children automatically approved."
          : "Submitted for approval.",
        approve: "Agenda approved.",
        reject: "Agenda rejected.",
        request_revision: "Revision requested.",
        reopen: "Agenda reopened.",
      }[action]);
      setApprovalDialog(null);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Agenda update was not confirmed by SQL.");
      await registry.refresh?.().catch(() => undefined);
    } finally {
      submitInFlight.current = false;
      setSubmitSaving(false);
    }
  }

  function archiveAgenda(id: string) {
    const item = registry.items.find(a => a.id === id);
    if (!item) {
      toast.error(copy.messages.c10UnauthorizedLifecycle);
      return;
    }
    if (isStudioManagedAgendaTree(item, registry.items)) {
      const rootItem = item.parent_agenda_id ? (agendaBuilderPath(item.id, registry.items)?.[0] ?? item) : item;
      const sc = deriveActorScopeForAgenda(rootItem, currentUser.id, currentUser.name, access);
      if (!studio.backendCapabilities.rpcAvailable || !studio.backendCapabilities.c10LifecycleAvailable) {
        toast.error(copy.messages.c10LifecycleUnavailable);
        return;
      }
      if (["Pending Approval", "Partially Approved"].includes(rootItem.approval_status || "")) {
        toast.error(copy.messages.c10ActiveRoundBlocked);
        return;
      }
      if (rootItem.meeting_id && rootItem.meeting_id.trim().length > 0) {
        toast.error(copy.messages.c10BoundArchiveBlocked);
        return;
      }
      if (!sc.isMaker && !hasPermission("archive")) {
        toast.error(copy.messages.c10UnauthorizedLifecycle);
        return;
      }
      if (!["Approved", "Rejected", "Revision Requested"].includes(rootItem.approval_status || "")) {
        toast.error("Only completed agenda versions can be archived.");
        return;
      }
      setArchiveTarget(rootItem);
      return;
    }
    if (!hasPermission("archive") || !localReviewContext(item).ready) {
      toast.error("You cannot archive this agenda.");
      return;
    }
    const descendants = getDescendants(id, registry.items);
    setConfirmDialog({
      title: "Archive Agenda",
      message: `This will archive "${item.agenda_title}" and ${descendants.length} descendant(s). Approval history is preserved.`,
      confirmLabel: "Archive",
      danger: false,
      onConfirm: () => {
        // Archive the complete hierarchy in one server transaction. If any
        // member fails RLS or a trigger, none of the records is archived.
        setConfirmDialog(null);
        void (async () => {
          const at = new Date().toISOString();
          const members = [item, ...descendants];
          try {
            await convayAuth.applyAgendaBatch(members.map(row => ({
              entity_key: "bms.agenda" as const, action: "update" as const,
              record_id: row.id, expected_revision: requireAgendaRevision(row.id),
              payload: {
                approval_status: "Archived", archived_at: at,
                archived_by: currentUser.name, meeting_readiness: "Archived",
                approval_history: [...(row.approval_history ?? []), {
                  status: "Archived", prev_status: row.approval_status ?? "Draft",
                  action: "archive", by: currentUser.name,
                  actor_role: currentUser.designation, at,
                  note: "Archived with hierarchy", reason: "",
                }],
              },
            })));
            await registry.refresh?.();
            closeDrawer();
            toast.success(`Archived ${members.length} agenda item(s).`);
          } catch (error) {
            toast.error(error instanceof Error ? error.message : "Archive was not saved.");
            await registry.refresh?.().catch(() => undefined);
          }
        })();
      },
    });
  }

  function restoreAgenda(id: string) {
    const item = registry.items.find(a => a.id === id);
    if (!item || (item.approval_status !== "Archived" && !item.archived_at)) {
      toast.error("Only an authorized approver may restore an archived agenda.");
      return;
    }
    if (isStudioManagedAgendaTree(item, registry.items)) {
      const rootItem = item.parent_agenda_id ? (agendaBuilderPath(item.id, registry.items)?.[0] ?? item) : item;
      const sc = deriveActorScopeForAgenda(rootItem, currentUser.id, currentUser.name, access);
      if (!studio.backendCapabilities.rpcAvailable || !studio.backendCapabilities.c10LifecycleAvailable) {
        toast.error(copy.messages.c10LifecycleUnavailable);
        return;
      }
      if (!sc.isMaker && !hasPermission("restore") && !hasPermission("archive")) {
        toast.error(copy.messages.c10UnauthorizedLifecycle);
        return;
      }
      setConfirmDialog({
        title: copy.review.restoreAgenda,
        message: `Restore "${rootItem.agenda_title}"? Restored agendas return to a non-archived workflow state with existing history preserved.`,
        confirmLabel: copy.review.restoreAgenda,
        danger: false,
        onConfirm: () => {
          setConfirmDialog(null);
          void studio.handleRestoreAgenda(rootItem).then((ok) => {
            if (ok) closeDrawer();
          });
        },
      });
      return;
    }
    if (!hasPermission("restore")) {
      toast.error("Only an authorized approver may restore an archived agenda.");
      return;
    }
    const members = [item, ...getDescendants(id, registry.items)]
      .filter(row => row.approval_status === "Archived");
    setConfirmDialog({
      title: "Restore Agenda",
      message: `Restore "${item.agenda_title}" and ${members.length - 1} archived descendant(s)? Restored agendas return to Draft and must be submitted and approved again. Existing approval history is preserved.`,
      confirmLabel: "Restore",
      danger: false,
      onConfirm: () => {
        setConfirmDialog(null);
        void (async () => {
          try {
            const at = new Date().toISOString();
            await convayAuth.applyAgendaBatch(members.map(row => ({
              entity_key: "bms.agenda" as const, action: "update" as const,
              record_id: row.id, expected_revision: requireAgendaRevision(row.id),
              payload: {
                approval_status: "Draft", archived_at: null, archived_by: null,
                meeting_readiness: "In Review",
                approval_history: [...(row.approval_history ?? []), {
                  status: "Draft", prev_status: "Archived", action: "restore",
                  by: currentUser.name, actor_role: currentUser.designation, at,
                  note: "Restored for fresh review", reason: "",
                }],
              },
            })));
            await registry.refresh?.();
            closeDrawer();
            toast.success(`Restored ${members.length} agenda item(s) as Draft.`);
          } catch (error) {
            toast.error(error instanceof Error ? error.message : "Restore was not saved.");
            await registry.refresh?.().catch(() => undefined);
          }
        })();
      },
    });
  }

  function handlePromoteTempAgenda(tempId: string) {
    const tempItem = allItems.find((a) => a.id === tempId) as TemporaryAgendaWithProvenance | undefined;
    if (!tempItem) {
      toast.error("Temporary agenda item could not be found.");
      return;
    }
    const check = validateTemporaryAgendaForPromotion(
      tempItem,
      allItems as TemporaryAgendaWithProvenance[],
    );
    if (!check.valid) {
      toast.error(check.reason);
      return;
    }
    if (!studio.backendCapabilities.rpcAvailable || !studio.backendCapabilities.c16TempPromoteAvailable) {
      toast.error("Temporary live agenda promotion (C16) is not enabled on this backend environment.");
      return;
    }
    captureRegisterContext();
    setConfirmDialog({
      title: copy.messages.c16PromoteToStudio,
      message:
        locale === "bn"
          ? `"${tempItem.agenda_title}"-কে মূল মিটিংয়ের উৎস তথ্যসহ এজেন্ডা স্টুডিও ড্রাফটে রূপান্তর করবেন? এটি সরাসরি অনুমোদিত হবে না।`
          : `Promote "${tempItem.agenda_title}" into a formal Agenda Studio Draft preserving source meeting provenance (${check.sourceMeetingId})?`,
      confirmLabel: copy.messages.c16PromoteToStudio,
      danger: false,
      onConfirm: () => {
        setConfirmDialog(null);
        void studio.promoteTemporaryAgenda(tempItem).then((res) => {
          if (res.ok && res.promotedAgendaId) {
            setPendingPromotedAgendaId(res.promotedAgendaId);
          }
        });
      },
    });
  }

  // ── Derived data ──────────────────────────────────────────────────────────

  const allItems = registry.items;

  // Parent-only non-temporary items, sorted by display_order
  const parentItems = useMemo(() =>
    allItems
      .filter(a => !a.parent_agenda_id && !(a.is_temporary))
      .sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0)),
    [allItems],
  );

  // Scoped projection list (strictly filters out unsent drafts & unauthorized agendas)
  const authorizedParentEntries = useMemo(() => {
    return parentItems
      .map((rawParent) => {
        const liveChildren = collectAgendaRegisterDescendants(rawParent.id, allItems);
        const rawStudioMeta = readAgendaStudioMetadata(rawParent);
        const scope = deriveActorScopeForAgenda(rawParent, currentUser.id, currentUser.name, access, rawStudioMeta);
        const proj = resolveAuthorizedAgendaProjection({
          root: rawParent,
          liveChildItems: liveChildren,
          liveDocLinks: linkReg.items,
          studioMeta: rawStudioMeta,
          scope,
        });
        return { rawParent, liveChildren, rawStudioMeta, scope, proj };
      })
      .filter((entry) => entry.proj.authorized);
  }, [parentItems, allItems, linkReg.items, currentUser.id, currentUser.name, access]);

  const authorizedEntryById = useMemo(
    () => new Map(authorizedParentEntries.map((entry) => [entry.rawParent.id, entry])),
    [authorizedParentEntries],
  );

  // Direct children of a parent (L2 only), isolated by authorized snapshot projection (zero live fallback on snapshot error)
  const directChildren = (parentId: string) => {
    const entry = authorizedEntryById.get(parentId);
    if (!entry) return [];
    const { rawParent, proj } = entry;
    if (proj.snapshotIntegrityError) return [];
    if (isStudioManagedAgendaTree(rawParent, allItems) || proj.isHistoricalOnly) {
      return proj.displayedItems
        .filter((a) => a.parent_agenda_id === parentId && (a.agenda_level ?? 2) === 2)
        .sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0));
    }
    return allItems
      .filter(a => a.parent_agenda_id === parentId && (a.agenda_level ?? 2) === 2)
      .sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0));
  };

  // Unique document count across parent and every nested agenda level (respects snapshot isolation)
  function uniqueDocCount(parentId: string): number {
    const entry = authorizedEntryById.get(parentId);
    if (!entry || entry.proj.snapshotIntegrityError) return 0;
    const { proj } = entry;
    if (proj.isHistoricalOnly || proj.activeSnapshot) {
      return new Set(proj.displayedDocLinks.map((l) => l.document_id)).size;
    }
    const ids = new Set([parentId, ...proj.displayedItems.map((a) => a.id)]);
    return new Set(linkReg.items.filter(l => ids.has(l.agenda_id)).map(l => l.document_id)).size;
  }

  function buildParentRowFromEntry(entry: (typeof authorizedParentEntries)[number]): TableRow {
    const { rawParent, liveChildren, scope, proj } = entry;
    const parent = proj.displayedRoot;
    const studioManaged = isStudioManagedAgendaTree(rawParent, allItems);
    const children =
      proj.snapshotIntegrityError
        ? []
        : studioManaged || proj.isHistoricalOnly
          ? proj.displayedItems
          : liveChildren;
    const studioMeta = proj.displayedStudioMeta;
    const effectiveStatus = proj.displayedStatus;
    const isEditableDraft = ["Draft", "Incomplete", "Reopened", "Revision Requested"].includes(effectiveStatus);
    const progress = summarizeApprovalProgress(studioMeta, {
      allowUnsentEmptyRound: isEditableDraft,
    });
    const totalMin = children.reduce((s, c) => s + parseDurationMin(c.estimated_duration), 0);
    const treeIds = new Set([rawParent.id, ...children.map((c) => c.id)]);
    const docs = proj.snapshotIntegrityError
      ? 0
      : proj.isHistoricalOnly || Boolean(proj.activeSnapshot)
        ? new Set(proj.displayedDocLinks.map((l) => l.document_id)).size
        : new Set(linkReg.items.filter((l) => treeIds.has(l.agenda_id)).map((l) => l.document_id)).size;
    const childSearchText = children.map(c =>
      [c.agenda_title, c.purpose, resolveUserName(asRec(c).presenter_user_id ?? ""), c.approval_status].join(" ")
    ).join(" ");
    const verDisplay = studioMeta.approved_version
      ? `v${studioMeta.business_version} (Approved v${studioMeta.approved_version})`
      : `v${studioMeta.business_version}`;
    const makerId = studioManaged
      ? ((parent as { created_by?: string }).created_by ?? "")
      : ((parent as { created_by?: string }).created_by || parent.owner_user_id || "");
    const resolvedMaker = resolveUserName(makerId);
    const makerDisplay =
      resolvedMaker && (!UUID_V4_LIKE_RE.test(resolvedMaker) || !parent.submitted_by)
        ? resolvedMaker
        : (parent.submitted_by ?? resolvedMaker);
    return {
      id: rawParent.id,
      agenda_title:   parent.agenda_title ?? "",
      agenda_reference: parent.agenda_reference ?? "",
      version_display: verDisplay,
      approval_progress_display: progress.required > 0 ? progress.label : "—",
      next_action_display: scope.nextActionText,
      child_count:    children.length,
      child_count_display: `${children.length} child${children.length !== 1 ? " agendas" : " agenda"}`,
      owner_name:     makerDisplay,
      total_duration: formatMinutes(totalMin),
      doc_count:      docs,
      doc_count_display: docs > 0 ? String(docs) : "—",
      approval_status: effectiveStatus,
      confidentiality: parent.confidentiality ?? "",
      purpose_filter:  parent.purpose ?? "",
      _purpose_values: [parent.purpose, ...children.map(child => child.purpose)],
      updated_at_display: formatDate(parent.updated_at ?? parent.created_at),
      has_children:   children.length > 0 ? "Yes" : "No",
      // Combined search text (searched client-side — strictly isolated to authorized projection)
      _search:        `${parent.agenda_title ?? ""} ${parent.agenda_reference ?? ""} ${makerDisplay} ${childSearchText}`.toLowerCase(),
    };
  }

  const authoritativeDraftByRootId = useMemo(
    () =>
      draftListEnabled &&
      authoritativeDraftState.status === "ready" &&
      authoritativeDraftState.scopeKey === draftListScopeKey
        ? new Map(authoritativeDraftState.rows.map((r) => [r.root_id, r]))
        : new Map<string, AuthoritativeDraftListRow>(),
    [authoritativeDraftState.rows, authoritativeDraftState.scopeKey, authoritativeDraftState.status, draftListEnabled, draftListScopeKey],
  );

  const authoritativeDraftTableRows = useMemo<TableRow[]>(() => {
    if (
      !draftListEnabled ||
      authoritativeDraftState.status !== "ready" ||
      authoritativeDraftState.scopeKey !== draftListScopeKey
    ) {
      return [];
    }
    const seenKeys = new Set<string>();
    const out: TableRow[] = [];
    for (const row of authoritativeDraftState.rows) {
      const dedupeKey = `${row.root_id}::v${row.version_no}`;
      if (seenKeys.has(dedupeKey) || seenKeys.has(row.root_id)) continue;
      seenKeys.add(dedupeKey);
      seenKeys.add(row.root_id);
      const makerName = resolveUserName(currentUser.id);
      const existingRegEntry = authorizedEntryById.get(row.root_id);
      const childCount = row.child_count;
      const confidentiality = existingRegEntry?.proj.displayedRoot.confidentiality ?? "";
      out.push({
        id: row.root_id,
        agenda_title: row.title,
        agenda_reference: row.reference,
        version_display: `v${row.version_no}`,
        approval_progress_display: "—",
        next_action_display: "Continue Draft",
        child_count: childCount,
        child_count_display: childCount === null ? "" : `${childCount} child${childCount !== 1 ? " agendas" : " agenda"}`,
        owner_name: makerName,
        total_duration: "—",
        doc_count: 0,
        doc_count_display: "—",
        approval_status: "Draft",
        confidentiality,
        purpose_filter: "",
        _purpose_values: [],
        updated_at_display: formatDate(row.updated_at),
        has_children: childCount === null ? "" : childCount > 0 ? "Yes" : "No",
        _search: `${row.title} ${row.reference} ${makerName}`.toLowerCase(),
        _authoritative_draft: true,
        _draft_version_no: row.version_no,
      });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    authoritativeDraftState.rows,
    authoritativeDraftState.scopeKey,
    authoritativeDraftState.status,
    bmsUserReg.items,
    currentUser.id,
    draftListEnabled,
    draftListScopeKey,
  ]);

  // When authoritative draft_list is active, Studio Drafts are sourced strictly from draft_list
  // (never silently falling back to generic registry rows on forbidden/error).
  const nonAuthoritativeRegistryParentEntries = useMemo(() => {
    if (!draftListEnabled) return authorizedParentEntries.filter(e => !scopedRegisterById.has(e.rawParent.id));
    return authorizedParentEntries.filter((entry) => {
      if (scopedRegisterById.has(entry.rawParent.id)) return false;
      if (
        entry.proj.displayedStatus === "Draft" &&
        isStudioManagedAgendaTree(entry.rawParent, allItems)
      ) {
        return false;
      }
      return !authoritativeDraftByRootId.has(entry.rawParent.id);
    });
  }, [allItems, authoritativeDraftByRootId, authorizedParentEntries, draftListEnabled, scopedRegisterById]);

  const scopedTableRows = useMemo<TableRow[]>(() => scopedRegisterRows.map(row => ({
    id: row.root_id,
    agenda_title: row.title,
    agenda_reference: row.reference,
    version_display: `v${row.version_no}`,
    approval_progress_display: row.required_count ? `${row.approved_count}/${row.required_count}` : "—",
    next_action_display: row.historical ? "View previous version" : row.pending_mine ? "Review agenda" : "View agenda",
    child_count: row.child_count,
    child_count_display: `${row.child_count} child${row.child_count !== 1 ? " agendas" : " agenda"}`,
    owner_name: row.owner_name,
    total_duration: "—",
    doc_count: 0,
    doc_count_display: "—",
    approval_status: row.status,
    confidentiality: row.confidentiality,
    purpose_filter: row.purpose,
    _purpose_values: [row.purpose, ...row.item_purposes],
    updated_at_display: formatDate(row.updated_at),
    has_children: row.child_count > 0 ? "Yes" : "No",
    _search: `${row.title} ${row.reference} ${row.owner_name} ${row.item_purposes.join(" ")}`.toLowerCase(),
    _scoped_review: true,
    _is_maker: row.is_maker,
    _is_cc: row.is_cc,
    _pending_mine: row.pending_mine,
  })), [scopedRegisterRows]);

  const parentRows = useMemo(
    () => [...nonAuthoritativeRegistryParentEntries.map(buildParentRowFromEntry), ...scopedTableRows],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [nonAuthoritativeRegistryParentEntries, scopedTableRows, linkReg.items, bmsUserReg.items, currentUser.id, access],
  );

  const myParentEntries = useMemo(
    () => nonAuthoritativeRegistryParentEntries.filter((entry) => entry.scope.isMaker),
    [nonAuthoritativeRegistryParentEntries],
  );

  const pendingMineParentEntries = useMemo(() =>
    authorizedParentEntries.filter((entry) => {
      if (entry.scope.isUndecidedToApprover) return true;
      if (isStudioManagedAgendaTree(entry.rawParent, allItems)) return false;
      return REVIEW_DECISION_STATUSES.has(entry.proj.displayedStatus) && hasPermission("approve") && entry.rawStudioMeta.recipients_to.length === 0;
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [authorizedParentEntries, allItems, access, scopedRegisterById],
  );

  const ccParentEntries = useMemo(() =>
    authorizedParentEntries.filter((entry) => {
      if (scopedRegisterById.has(entry.rawParent.id)) return false;
      if (entry.scope.isCcRecipient) return true;
      if (!entry.scope.canViewCurrentVersion && entry.scope.permittedSnapshotVersions.length > 0) {
        return Boolean(entry.proj.activeSnapshot?.recipients_cc.some((r) => r.user_id === currentUser.id));
      }
      return false;
    }),
    [authorizedParentEntries, currentUser.id, scopedRegisterById],
  );

  const archivedParentEntries = useMemo(() =>
    authorizedParentEntries.filter((entry) => !scopedRegisterById.has(entry.rawParent.id) && entry.proj.displayedStatus === "Archived"),
    [authorizedParentEntries, scopedRegisterById],
  );

  const myRows = useMemo(() => [...myParentEntries.map(buildParentRowFromEntry), ...scopedTableRows.filter(r => r._is_maker)],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [myParentEntries, scopedTableRows, linkReg.items, bmsUserReg.items, currentUser.id, access],
  );
  const pendingMineRows = useMemo(() => [...pendingMineParentEntries.map(buildParentRowFromEntry), ...scopedTableRows.filter(r => r._pending_mine)],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pendingMineParentEntries, scopedTableRows, linkReg.items, bmsUserReg.items, currentUser.id, access],
  );
  const ccRows = useMemo(() => [...ccParentEntries.map(buildParentRowFromEntry), ...scopedTableRows.filter(r => r._is_cc)],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ccParentEntries, scopedTableRows, linkReg.items, bmsUserReg.items, currentUser.id, access],
  );
  const archivedRows = useMemo(() => [...archivedParentEntries.map(buildParentRowFromEntry), ...scopedTableRows.filter(r => r.approval_status === "Archived")],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [archivedParentEntries, scopedTableRows, linkReg.items, bmsUserReg.items, currentUser.id, access],
  );

  const approvalRows = pendingMineRows;

  // Temp-review rows (flat, unchanged behavior)
  const tempRows: TableRow[] = allItems
    .filter(r => r.is_temporary && TEMP_REVIEW_STATUSES.has(r.approval_status ?? ""))
    .map(a => {
      const lv = (a.agenda_level ?? 1) as number;
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { approval_history: _ah, ...rest } = a;
      return { ...rest, id: a.id,
        agenda_title_display: (LEVEL_PREFIX[lv] ?? "") + (a.agenda_title ?? ""),
        level_badge: lv === 1 ? "L1" : lv === 2 ? "L2" : "L3",
        source_meeting_display: a.meeting_title || a.meeting_id || "Unavailable",
        review_availability: localReviewContext(a).ready ? "Post-meeting review available" : "Waiting for confirmed closure" };
    });

  // ── Client-side filter + search for All view ──────────────────────────────

  const filteredRegistryParentRows = useMemo(() => {
    let rows = parentRows;
    const q = allSearch.trim().toLowerCase();
    if (q) rows = rows.filter(r => String(r._search ?? "").includes(q) || String(r.agenda_title ?? "").toLowerCase().includes(q));
    if (allApplied.approval_status)  rows = rows.filter(r => r.approval_status === allApplied.approval_status);
    if (allApplied.owner_name)        rows = rows.filter(r => String(r.owner_name ?? "").toLowerCase().includes(allApplied.owner_name.toLowerCase()));
    if (allApplied.purpose_filter)    rows = rows.filter(r => agendaPurposeMatches(r._purpose_values ?? [], allApplied.purpose_filter));
    if (allApplied.confidentiality)   rows = rows.filter(r => r.confidentiality === allApplied.confidentiality);
    if (allApplied.has_children)      rows = rows.filter(r => r.has_children === allApplied.has_children);
    return rows;
  }, [parentRows, allSearch, allApplied]);

  const filteredAuthoritativeDraftRows = useMemo(() => {
    let rows = authoritativeDraftTableRows;
    if (allApplied.approval_status)  rows = rows.filter(r => r.approval_status === allApplied.approval_status);
    if (allApplied.owner_name)        rows = rows.filter(r => String(r.owner_name ?? "").toLowerCase().includes(allApplied.owner_name.toLowerCase()));
    if (allApplied.purpose_filter)    rows = rows.filter(r => agendaPurposeMatches(r._purpose_values ?? [], allApplied.purpose_filter));
    if (allApplied.confidentiality)   rows = rows.filter(r => r.confidentiality === allApplied.confidentiality);
    if (allApplied.has_children)      rows = rows.filter(r => r.has_children === allApplied.has_children);
    return rows;
  }, [authoritativeDraftTableRows, allApplied]);

  const hasClientFiltersOnAll = Boolean(
    allApplied.approval_status ||
      allApplied.owner_name ||
      allApplied.purpose_filter ||
      allApplied.confidentiality ||
      allApplied.has_children,
  );

  const allTableTotalCount = useMemo(() => {
    if (!draftListEnabled || authoritativeDraftState.status !== "ready") {
      return filteredRegistryParentRows.length;
    }
    const draftTotal = hasClientFiltersOnAll
      ? filteredAuthoritativeDraftRows.length
      : authoritativeDraftState.total;
    return draftTotal + filteredRegistryParentRows.length;
  }, [
    authoritativeDraftState.status,
    authoritativeDraftState.total,
    draftListEnabled,
    filteredAuthoritativeDraftRows.length,
    filteredRegistryParentRows.length,
    hasClientFiltersOnAll,
  ]);

  const paginatedAllRows = useMemo(() => {
    const start = (allPage - 1) * PER_PAGE;
    if (!draftListEnabled || authoritativeDraftState.status !== "ready") {
      return filteredRegistryParentRows.slice(start, start + PER_PAGE);
    }
    if (filteredRegistryParentRows.length === 0) {
      return filteredAuthoritativeDraftRows;
    }
    const seen = new Set<string>();
    const merged: TableRow[] = [];
    for (const r of filteredAuthoritativeDraftRows) {
      const id = String(r.id ?? "");
      if (seen.has(id)) continue;
      seen.add(id);
      merged.push(r);
    }
    if (authoritativeDraftState.offset === 0) {
      for (const r of filteredRegistryParentRows) {
        const id = String(r.id ?? "");
        if (seen.has(id)) continue;
        seen.add(id);
        merged.push(r);
      }
      return merged.slice(start, start + PER_PAGE);
    }
    const remainingSlots = Math.max(0, PER_PAGE - merged.length);
    if (remainingSlots > 0) {
      const regOffset = Math.max(0, start - authoritativeDraftState.total);
      for (const r of filteredRegistryParentRows.slice(regOffset, regOffset + remainingSlots)) {
        const id = String(r.id ?? "");
        if (seen.has(id)) continue;
        seen.add(id);
        merged.push(r);
      }
    }
    return merged;
  }, [
    allPage,
    authoritativeDraftState.offset,
    authoritativeDraftState.status,
    authoritativeDraftState.total,
    draftListEnabled,
    filteredAuthoritativeDraftRows,
    filteredRegistryParentRows,
  ]);

  // ── Client-side search for scoped secondary views ─────────────────────────

  const filterByApprovalSearch = (rows: TableRow[]) => {
    const q = approvalSearch.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(r => String(r._search ?? "").includes(q) || String(r.agenda_title ?? "").toLowerCase().includes(q));
  };

  const activeScopedRows = useMemo(() => {
    const base =
      activeView === "mine"
        ? myRows
        : activeView === "pending_mine"
          ? approvalRows
          : activeView === "cc"
            ? ccRows
            : activeView === "archived"
              ? archivedRows
              : [];
    return filterByApprovalSearch(base);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeView, myRows, approvalRows, ccRows, archivedRows, approvalSearch]);

  const activeScopedTotalCount = useMemo(() => {
    if (activeView === "mine" && draftListEnabled && authoritativeDraftState.status === "ready") {
      return authoritativeDraftState.total + activeScopedRows.length;
    }
    return activeScopedRows.length;
  }, [activeScopedRows.length, activeView, authoritativeDraftState.status, authoritativeDraftState.total, draftListEnabled]);

  const paginatedScopedRows = useMemo(() => {
    const start = (approvalPage - 1) * PER_PAGE;
    if (activeView !== "mine" || !draftListEnabled || authoritativeDraftState.status !== "ready") {
      return activeScopedRows.slice(start, start + PER_PAGE);
    }
    if (activeScopedRows.length === 0) {
      return authoritativeDraftTableRows;
    }
    const seen = new Set<string>();
    const merged: TableRow[] = [];
    for (const r of authoritativeDraftTableRows) {
      const id = String(r.id ?? "");
      if (seen.has(id)) continue;
      seen.add(id);
      merged.push(r);
    }
    if (authoritativeDraftState.offset === 0) {
      for (const r of activeScopedRows) {
        const id = String(r.id ?? "");
        if (seen.has(id)) continue;
        seen.add(id);
        merged.push(r);
      }
      return merged.slice(start, start + PER_PAGE);
    }
    const remainingSlots = Math.max(0, PER_PAGE - merged.length);
    if (remainingSlots > 0) {
      const regOffset = Math.max(0, start - authoritativeDraftState.total);
      for (const r of activeScopedRows.slice(regOffset, regOffset + remainingSlots)) {
        const id = String(r.id ?? "");
        if (seen.has(id)) continue;
        seen.add(id);
        merged.push(r);
      }
    }
    return merged;
  }, [
    activeScopedRows,
    activeView,
    approvalPage,
    authoritativeDraftState.offset,
    authoritativeDraftState.status,
    authoritativeDraftState.total,
    authoritativeDraftTableRows,
    draftListEnabled,
  ]);

  // Never present unknown or partially read results as an authoritative empty register.
  const registerSourceError = Boolean(access.error || registry.error);
  const registerSourceLoading = !access.loaded || Boolean(registry.loading);
  const scopedSourceError = scopedRegisterEnabled && scopedRegister.key === scopedRegisterKey &&
    scopedRegister.status === "error";
  const scopedSourceLoading = !studio.backendCapabilities.probed ||
    (scopedRegisterEnabled && (scopedRegister.key !== scopedRegisterKey ||
      scopedRegister.status === "idle" || scopedRegister.status === "loading"));
  const needsDraftList = draftListEnabled && (activeView === "all" || activeView === "mine");
  const draftSourceError = needsDraftList && draftRequestCurrent &&
    ["error", "forbidden", "unavailable"].includes(authoritativeDraftState.status);
  const draftSourceLoading = needsDraftList && (!draftRequestCurrent ||
    authoritativeDraftState.status === "idle" || authoritativeDraftState.status === "loading");
  const baseRegisterReady = !registerSourceError && !registerSourceLoading &&
    !scopedSourceError && !scopedSourceLoading;
  const registerError = registerSourceError || (activeView !== "temp" && (scopedSourceError || draftSourceError));
  const registerLoading = !registerError && (registerSourceLoading ||
    (activeView !== "temp" && (scopedSourceLoading || draftSourceLoading)));
  // If an additional RPC fails, already-authorized rows remain usable.
  // An empty table is only a valid result when every required source succeeds.
  const registerTableState = (visibleRows: readonly TableRow[]) => ({
    loading: registerLoading,
    error: registerError && (registerSourceError || visibleRows.length === 0) ? (locale === "bn" ? "এজেন্ডার তালিকা লোড করা যায়নি।" : "Agenda data could not be loaded.") : undefined,
    hideCount: registerLoading || registerError,
    loadingLabel: locale === "bn" ? "লোড হচ্ছে…" : "Loading…",
    onRetry: access.error ? () => { void reloadAccessSnapshot().catch(() => undefined); } : undefined,
  });
  // The draft RPC total is search-specific. Do not apply filtered or stale
  // totals to global KPI cards or other tabs.
  const globalDraftTotalKnown = !draftListEnabled ||
    (needsDraftList && draftRequestCurrent && authoritativeDraftState.status === "ready" && !rawDraftListQuery);
  const parentTotalsReady = baseRegisterReady && globalDraftTotalKnown;
  const globalDraftTotal = draftListEnabled && globalDraftTotalKnown ? authoritativeDraftState.total : 0;

  // ── KPIs (derived strictly from authorized rows) ──────────────────────────

  const totalChildCount = nonAuthoritativeRegistryParentEntries.reduce(
    (total, entry) => total + (entry.proj.snapshotIntegrityError ? 0 : entry.proj.displayedItems.length),
    0,
  ) + scopedRegisterRows.reduce((total, row) => total + row.child_count, 0);
  const pendingCount = parentRows.filter(row => APPROVAL_QUEUE_STATUSES.has(row.approval_status)).length;
  const approvedCount = parentRows.filter(row => row.approval_status === "Approved").length;

  const kpis: KpiDef[] = [
    { label: "Parent Agendas", value: parentTotalsReady ? String(parentRows.length + globalDraftTotal) : "—", tone: "primary" },
    { label: "Child Agendas",  value: parentTotalsReady ? String(totalChildCount) : "—",     tone: "neutral" },
    { label: "Pending Approval", value: baseRegisterReady ? String(pendingCount) : "—",      tone: "warning" },
    { label: "Approved",       value: baseRegisterReady ? String(approvedCount) : "—",       tone: "success" },
  ];

  // ── Parent table columns ──────────────────────────────────────────────────
  const copy = AGENDA_STUDIO_COPY[locale];

  const PARENT_COLS: ColDef[] = [
    fc("agenda_title", copy.register.colAgenda ?? "Parent Agenda", {
      truncate: "normal",
      renderCell: (_val, row) => (
        <div style={{ minWidth: "8.5rem", maxWidth: "13.5rem" }}>
          <p style={{ fontWeight: 600, fontSize: "0.86rem", color: "var(--color-text-primary)", lineHeight: 1.32, overflowWrap: "anywhere" }}>
            {String(row.agenda_title ?? "")}
          </p>
          <p style={{ fontSize: "0.71rem", color: "var(--color-text-secondary)", marginTop: "0.125rem", overflowWrap: "anywhere" }}>
            {[row.agenda_reference, row.child_count_display].filter(Boolean).join(" · ")}
          </p>
        </div>
      ),
    }),
    fc("owner_name", copy.register.colMaker ?? "Maker", {
      truncate: "compact",
      renderCell: (val) => (
        <p
          title={String(val ?? "")}
          style={{
            display: "block",
            maxWidth: "6.25rem",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            fontSize: "0.83rem",
          }}
        >
          {String(val ?? "—")}
        </p>
      ),
    }),
    fc("version_display", locale === "bn" ? "সংস্করণ · অনুমোদন" : "Ver · Appr", {
      truncate: "compact",
      renderCell: (_val, row) => (
        <p
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "0.3125rem",
            fontVariantNumeric: "tabular-nums",
            whiteSpace: "nowrap",
            fontSize: "0.82rem",
          }}
        >
          <strong style={{ fontWeight: 600, color: "var(--color-text-primary)" }}>
            {String(row.version_display ?? "v1")}
          </strong>
          {" · "}
          {String(row.approval_progress_display ?? "—")}
        </p>
      ),
    }),
    fc("next_action_display", copy.register.colNextAction ?? "Next Action", {
      truncate: "normal",
      renderCell: (val) => (
        <p
          title={String(val ?? "")}
          style={{
            display: "-webkit-box",
            WebkitLineClamp: 2,
            WebkitBoxOrient: "vertical",
            overflow: "hidden",
            maxWidth: "10rem",
            fontSize: "0.8rem",
            lineHeight: 1.32,
            color: "var(--color-text-primary)",
          }}
        >
          {String(val ?? "—")}
        </p>
      ),
    }),
    BADGE("approval_status", copy.register.colStatus ?? "Status"),
    fc("updated_at_display", copy.register.colUpdated ?? "Last Updated", {
      truncate: "compact",
      renderCell: (val) => (
        <p style={{ whiteSpace: "nowrap", fontSize: "0.81rem", fontVariantNumeric: "tabular-nums" }}>
          {String(val ?? "—")}
        </p>
      ),
    }),
    fc("_more_actions", "", {
      truncate: "compact",
      renderCell: (_val, row) => {
        const id = String(row.id ?? "");
        const status = String(row.approval_status ?? "Draft");
        const isOpen = openRowMenuId === id;
        return (
          <div style={{ position: "relative", display: "inline-flex", justifyContent: "flex-end" }}>
            <button
              type="button"
              aria-label={`More actions for ${String(row.agenda_title ?? id)}`}
              aria-haspopup="menu"
              aria-expanded={isOpen}
              onClick={(e) => {
                e.stopPropagation();
                setOpenRowMenuId((prev) => (prev === id ? null : id));
              }}
              style={{
                width: 30,
                height: 30,
                borderRadius: 6,
                border: "1px solid var(--color-border)",
                backgroundColor: "var(--color-surface)",
                color: "var(--color-text-secondary)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
            >
              <MoreVertical size={14} />
            </button>
            {isOpen && (
              <div
                role="menu"
                onClick={(e) => e.stopPropagation()}
                style={{
                  position: "absolute",
                  right: 0,
                  top: 34,
                  minWidth: 168,
                  zIndex: 40,
                  backgroundColor: "var(--color-surface)",
                  border: "1px solid var(--color-border)",
                  borderRadius: 8,
                  boxShadow: "0 10px 24px rgba(15, 23, 42, 0.14)",
                  padding: 4,
                  display: "flex",
                  flexDirection: "column",
                  gap: 2,
                }}
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpenRowMenuId(null);
                    openParentDrawer(id);
                  }}
                  style={{
                    width: "100%",
                    textAlign: "left",
                    padding: "0.4375rem 0.625rem",
                    borderRadius: "var(--radius-sm)",
                    border: "none",
                    backgroundColor: "transparent",
                    color: "var(--color-text-primary)",
                    fontSize: "0.78rem",
                    cursor: "pointer",
                  }}
                >
                  View Details
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpenRowMenuId(null);
                    if (scopedRegisterById.has(id)) openEdit(id);
                    else setPreviewParentId(id);
                  }}
                  style={{
                    width: "100%",
                    textAlign: "left",
                    padding: "0.4375rem 0.625rem",
                    borderRadius: "var(--radius-sm)",
                    border: "none",
                    backgroundColor: "transparent",
                    color: "var(--color-text-primary)",
                    fontSize: "0.78rem",
                    cursor: "pointer",
                  }}
                >
                  Full Preview
                </button>
                {!scopedRegisterById.has(id) && status === "Archived" && hasPermission("restore") && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpenRowMenuId(null);
                      restoreAgenda(id);
                    }}
                    style={{
                      width: "100%",
                      textAlign: "left",
                      padding: "0.4375rem 0.625rem",
                      borderRadius: "var(--radius-sm)",
                      border: "none",
                      backgroundColor: "transparent",
                      color: "var(--color-primary)",
                      fontSize: "0.78rem",
                      cursor: "pointer",
                    }}
                  >
                    Restore Agenda
                  </button>
                )}
                {!scopedRegisterById.has(id) && status !== "Archived" && hasPermission("archive") && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpenRowMenuId(null);
                      archiveAgenda(id);
                    }}
                    style={{
                      width: "100%",
                      textAlign: "left",
                      padding: "0.4375rem 0.625rem",
                      borderRadius: "var(--radius-sm)",
                      border: "none",
                      backgroundColor: "transparent",
                      color: "var(--color-error)",
                      fontSize: "0.78rem",
                      cursor: "pointer",
                    }}
                  >
                    Archive Agenda
                  </button>
                )}
              </div>
            )}
          </div>
        );
      },
    }),
  ];

  const PRIMARY_TABLE_ACTIONS = [
    { id: "open", label: copy.register.openAction ?? "Open", icon: LayoutPanelLeft, color: "var(--color-primary)" },
  ];

  const TABLE_ACTIONS = [
    { id: "open", label: copy.register.openAction ?? "Open", icon: LayoutPanelLeft, color: "var(--color-primary)" },
    { id: "view", label: "Details", icon: Eye, color: "#6b7280" },
  ];

  // ── Action click handler ──────────────────────────────────────────────────

  function handleTableAction(actionId: string, row: TableRow) {
    const id = String(row.id ?? "");
    if (actionId === "open") {
      openEdit(id, null);
      return;
    }
    if (actionId === "view") {
      openParentDrawer(id);
    }
  }

  // ── Inline child list for expanded row ────────────────────────────────────

  function renderExpandedRow(row: TableRow): ReactNode {
    const parentId = String(row.id ?? "");
    if (scopedRegisterById.has(parentId)) {
      return <Button type="button" variant="secondary" size="sm" onClick={() => openEdit(parentId)}>
        {locale === "bn" ? "এজেন্ডা দেখুন" : "Open agenda review"}
      </Button>;
    }
    const children = directChildren(parentId);
    const parentIdx = authorizedParentEntries.findIndex(e => e.rawParent.id === parentId);

    return (
      <div style={{ background: "var(--color-muted)", borderTop: "1px solid var(--color-border)", padding: "10px 16px 10px 40px" }}>
        {children.length === 0 ? (
          <div style={{ display: "flex", alignItems: "center", gap: "0.625rem", padding: "0.5rem 0" }}>
            <p style={{ fontSize: "0.82rem", color: "var(--color-text-secondary)" }}>No child agendas added yet.</p>
            {hasPermission("create") && (
              <button
                type="button"
                onClick={e => { e.stopPropagation(); openEdit(parentId, null); }}
                style={{ fontSize: "0.78rem", color: "var(--color-primary)", background: "none", border: "none", cursor: "pointer", fontWeight: 500 }}
              >
                + Add Child Agenda
              </button>
            )}
          </div>
        ) : (
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.82rem" }}>
            <thead>
              <tr style={{ color: "var(--color-text-secondary)" }}>
                <th style={{ textAlign: "left", padding: "4px 8px 6px 0", fontWeight: 600, width: 44 }}>#</th>
                <th style={{ textAlign: "left", padding: "4px 8px 6px 0", fontWeight: 600 }}>Child Agenda</th>
                <th style={{ textAlign: "left", padding: "4px 8px 6px 0", fontWeight: 600 }}>Purpose</th>
                <th style={{ textAlign: "left", padding: "4px 8px 6px 0", fontWeight: 600 }}>Presenter</th>
                <th style={{ textAlign: "left", padding: "4px 8px 6px 0", fontWeight: 600, width: 80 }}>Duration</th>
                <th style={{ textAlign: "center", padding: "4px 8px 6px 0", fontWeight: 600, width: 60 }}>Docs</th>
                <th style={{ textAlign: "left", padding: "4px 8px 6px 0", fontWeight: 600, width: 120 }}>Status</th>
              </tr>
            </thead>
            <tbody>
              {children.map((child, ci) => {
                const presenter = resolveUserName(asRec(child).presenter_user_id ?? "");
                const docs      = docCount(child.id);
                return (
                  <tr
                    key={child.id}
                    tabIndex={0}
                    role="button"
                    aria-label={`View ${child.agenda_title}`}
                    onClick={e => { e.stopPropagation(); openChildDrawer(child.id, parentId); }}
                    onKeyDown={e => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault(); e.stopPropagation();
                        openChildDrawer(child.id, parentId);
                      }
                    }}
                    style={{ cursor: "pointer", borderRadius: 4 }}
                    className="expanded-child-row"
                    onMouseEnter={e => (e.currentTarget.style.background = "var(--color-surface)")}
                    onMouseLeave={e => (e.currentTarget.style.background = "")}
                  >
                    <td style={{ padding: "5px 8px 5px 0", color: "var(--color-text-secondary)", fontWeight: 600 }}>
                      {parentIdx + 1}.{ci + 1}
                    </td>
                    <td style={{ padding: "0.3125rem 0.5rem 0.3125rem 0", fontWeight: 500, color: "var(--color-text-primary)", maxWidth: "13.75rem" }}>
                      <p style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {child.agenda_title}
                      </p>
                    </td>
                    <td style={{ padding: "0.3125rem 0.5rem 0.3125rem 0", color: "var(--color-text-secondary)" }}>{child.purpose ?? "—"}</td>
                    <td style={{ padding: "0.3125rem 0.5rem 0.3125rem 0", color: "var(--color-text-secondary)" }}>{presenter || "—"}</td>
                    <td style={{ padding: "0.3125rem 0.5rem 0.3125rem 0", color: "var(--color-text-secondary)" }}>
                      {child.estimated_duration ? (
                        <p style={{ display: "flex", alignItems: "center", gap: "0.1875rem" }}>
                          <Clock size={11} /> {child.estimated_duration}
                        </p>
                      ) : "—"}
                    </td>
                    <td style={{ padding: "5px 8px 5px 0", textAlign: "center", color: "var(--color-text-secondary)" }}>
                      {docs > 0 ? docs : "—"}
                    </td>
                    <td style={{ padding: "5px 0 5px 0" }}>
                      <StatusBadge value={child.approval_status ?? "Draft"} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    );
  }

  // Mobile expanded content
  function renderExpandedMobileContent(row: TableRow): ReactNode {
    const parentId = String(row.id ?? "");
    if (scopedRegisterById.has(parentId)) {
      return <Button type="button" variant="secondary" size="sm" onClick={() => openEdit(parentId)}>
        {locale === "bn" ? "এজেন্ডা দেখুন" : "Open agenda review"}
      </Button>;
    }
    const children = directChildren(parentId);
    const parentIdx = authorizedParentEntries.findIndex(e => e.rawParent.id === parentId);

    return (
      <div style={{ margin: "0 12px 12px", display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", padding: "6px 0 2px" }}>
          <Button
            type="button"
            variant="primary"
            size="sm"
            leadingIcon={LayoutPanelLeft}
            onClick={() => openEdit(parentId, null)}
          >
            {copy.register.openAction ?? "Open"}
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            leadingIcon={Eye}
            onClick={() => openParentDrawer(parentId)}
          >
            {locale === "bn" ? "বিস্তারিত দেখুন" : "View Details"}
          </Button>
        </div>
        {children.length === 0 ? (
          <p style={{ padding: "0.625rem 0.75rem", background: "var(--color-muted)", borderRadius: "var(--radius-md)", border: "1px solid var(--color-border)", fontSize: "0.8rem", color: "var(--color-text-secondary)" }}>
            No child agendas added yet.
          </p>
        ) : (
          children.map((child, ci) => {
            const presenter = resolveUserName(asRec(child).presenter_user_id ?? "");
            return (
              <button
                key={child.id}
                type="button"
                onClick={() => openChildDrawer(child.id, parentId)}
                style={{
                  display: "block", width: "100%", textAlign: "left",
                  background: "var(--color-surface)", border: "1px solid var(--color-border)",
                  borderRadius: "var(--radius-md)", padding: "0.625rem 0.75rem", cursor: "pointer",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "0.5rem", marginBottom: "0.25rem" }}>
                  <p style={{ fontSize: "0.82rem", fontWeight: 600, color: "var(--color-text-secondary)" }}>
                    {parentIdx + 1}.{ci + 1}
                  </p>
                  <StatusBadge value={child.approval_status ?? "Draft"} />
                </div>
                <p style={{ fontSize: "0.875rem", fontWeight: 500, color: "var(--color-text-primary)", margin: "0 0 0.25rem" }}>{child.agenda_title}</p>
                <div style={{ display: "flex", gap: "0.625rem", fontSize: "0.75rem", color: "var(--color-text-secondary)", flexWrap: "wrap" }}>
                  {child.purpose && <p>{child.purpose}</p>}
                  {presenter && <p>{presenter}</p>}
                  {child.estimated_duration && <p style={{ display: "flex", alignItems: "center", gap: "0.1875rem" }}><Clock size={10} /> {child.estimated_duration}</p>}
                </div>
              </button>
            );
          })
        )}
      </div>
    );
  }

  // ── Drawer content ────────────────────────────────────────────────────────

  const rawDrawerParent = drawerParentId ? allItems.find(a => a.id === drawerParentId) : null;
  const drawerProjection = useMemo(() => {
    if (!rawDrawerParent) return null;
    const sc = deriveActorScopeForAgenda(rawDrawerParent, currentUser.id, currentUser.name, access);
    const liveKids = collectAgendaRegisterDescendants(rawDrawerParent.id, allItems);
    return resolveAuthorizedAgendaProjection({
      root: rawDrawerParent,
      liveChildItems: liveKids,
      liveDocLinks: linkReg.items,
      scope: sc,
    });
  }, [access, allItems, currentUser.id, currentUser.name, linkReg.items, rawDrawerParent]);

  const drawerParent = drawerProjection?.isHistoricalOnly
    ? drawerProjection.displayedRoot
    : rawDrawerParent;

  const drawerItem = drawerChildId
    ? (drawerProjection?.isHistoricalOnly
        ? drawerProjection.displayedItems.find(a => a.id === drawerChildId)
        : allItems.find(a => a.id === drawerChildId)) ?? null
    : drawerParent;

  const drawerParentIdx = rawDrawerParent ? authorizedParentEntries.findIndex(e => e.rawParent.id === rawDrawerParent.id) : -1;

  const drawerRowData: TableRow | null = drawerItem ? (() => {
    const r = asRec(drawerItem);
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { approval_history: _ah, ...restItem } = drawerItem;
    return {
      ...restItem,
      id: drawerItem.id,
      agenda_title: drawerItem.agenda_title ?? "",
      agenda_reference: drawerItem.agenda_reference ?? "",
      approval_status: drawerItem.approval_status ?? "Draft",
      confidentiality: drawerItem.confidentiality ?? "",
      purpose: drawerItem.purpose ?? "",
      agenda_category: drawerItem.agenda_category ?? "",
      owner_name: resolveUserName(drawerItem.owner_user_id ?? ""),
      presenter_name: resolveUserName(r.presenter_user_id ?? ""),
      parent_title: drawerParent?.agenda_title ?? "",
      created_at: formatDate(asRec(drawerItem).created_at),
      updated_at: formatDate(drawerItem.updated_at),
    };
  })() : null;

  const drawerTitle = drawerChildId && drawerParent
    ? `${drawerParent.agenda_title} › ${drawerItem?.agenda_title ?? ""}`
    : (drawerItem?.agenda_title ?? "Agenda Details");

  // Build extra body content for the drawer
  const drawerExtraBody: ReactNode = (() => {
    if (!drawerItem) return null;

    if (drawerChildId) {
      // ── Child view extra content ────────────────────────────────────────
      const docLinks = linkReg.items.filter(l => l.agenda_id === drawerChildId);
      const history  = (drawerItem.approval_history ?? []) as unknown as Array<Record<string, string>>;

      return (
        <>
          {/* Discussion Details */}
          {drawerItem.description && (
            <div className="detail-section">
              <h3 className="detail-section__head detail-section__head--static">Discussion Details</h3>
              <div
                className="drawer-rich-html"
                style={{ fontSize: "0.875rem", color: "var(--color-text-primary)", lineHeight: 1.6 }}
                // Strictly sanitize untrusted stored rich text before displaying it.
                dangerouslySetInnerHTML={{ __html: sanitizeAgendaHtml(drawerItem.description) }}
              />
            </div>
          )}

          <AgendaDecisionContextDetails item={drawerItem} />
          {/* Linked Documents */}
          <div className="detail-section">
            <h3 className="detail-section__head detail-section__head--static">Documents ({docLinks.length})</h3>
            {docLinks.length === 0 ? (
              <p style={{ fontSize: "0.82rem", color: "var(--color-text-secondary)", margin: 0 }}>No documents linked to this child agenda.</p>
            ) : (
              <AgendaReviewDocuments key={`${currentUser.id}:${drawerItem.id}`} links={docLinks} canRead={drawerOpen && !!currentUser.id && !access.error && hasAccess("doc_view",access)} />
            )}
          </div>

          {/* Approval & History */}
          {history.length > 0 && (
            <div className="detail-section">
              <h3 className="detail-section__head detail-section__head--static">Approval History</h3>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {[...history].reverse().map((entry, i) => (
                  <div key={i} style={{ padding: "8px 10px", background: "var(--color-muted)", borderRadius: 6, border: "1px solid var(--color-border)" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem", marginBottom: "0.125rem" }}>
                      <StatusBadge value={entry.status ?? ""} />
                      <p style={{ fontSize: "0.72rem", color: "var(--color-text-secondary)" }}>{formatAgendaHistoryTimestamp(entry.at)}</p>
                    </div>
                    <p style={{ fontSize: "0.78rem", color: "var(--color-text-secondary)" }}>
                      {entry.action?.replace(/_/g, " ")} · {entry.by ?? ""}
                      {(entry.actor_role || entry.role) && ` (${entry.actor_role || entry.role})`}
                    </p>
                    {(entry.note || entry.reason) && (
                      <p style={{ fontSize: "0.78rem", color: "var(--color-text-secondary)", margin: "4px 0 0", fontStyle: "italic" }}>
                        {agendaHistoryComments(entry).join(" · ")}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      );
    }

    // ── Parent view extra content ──────────────────────────────────────────
    const parentId  = drawerItem.id;
    const children  = directChildren(parentId);
    const totalMin  = children.reduce((s, c) => s + parseDurationMin(c.estimated_duration), 0);
    const docs      = uniqueDocCount(parentId);
    const approved  = children.filter(c => c.approval_status === "Approved").length;
    const pending   = children.filter(c => APPROVAL_QUEUE_STATUSES.has(c.approval_status ?? "")).length;
    const docLinks  = linkReg.items.filter(l => l.agenda_id === parentId);
    const history   = (drawerItem.approval_history ?? []) as unknown as Array<Record<string, string>>;

    return (
      <>
        {/* Agenda Summary */}
        <div className="detail-section">
          <h3 className="detail-section__head detail-section__head--static">Agenda Summary</h3>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 140px), 1fr))", gap: "8px 16px" }}>
            {[
              ["Child Agendas", children.length],
              ["Total Duration", formatMinutes(totalMin)],
              ["Documents", docs],
              ["Approved Children", approved],
              ["Pending Children", pending],
            ].map(([label, value]) => (
              <div key={String(label)}>
                <p style={{ fontSize: "var(--text-caption-size)", fontWeight: 600, color: "var(--color-text-secondary)" }}>{label}</p>
                <p style={{ fontSize: "var(--text-body-md-size)", fontWeight: 600, color: "var(--color-text-primary)", marginTop: "0.125rem" }}>{value}</p>
              </div>
            ))}
          </div>
        </div>

        <AgendaDecisionContextDetails item={drawerItem} />
        {/* Child Agendas */}
        <div className="detail-section">
          <h3 className="detail-section__head detail-section__head--static">Child Agendas ({children.length})</h3>
          {children.length === 0 ? (
            <p style={{ fontSize: "0.82rem", color: "var(--color-text-secondary)", margin: 0 }}>No child agendas added yet.</p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {children.map((child, ci) => {
                const presenter = resolveUserName(asRec(child).presenter_user_id ?? "");
                return (
                  <button
                    key={child.id}
                    type="button"
                    onClick={() => openChildDrawer(child.id, parentId)}
                    style={{
                      display: "flex", alignItems: "flex-start", gap: 10, width: "100%", textAlign: "left",
                      background: "var(--color-muted)", border: "1px solid var(--color-border)",
                      borderRadius: 8, padding: "8px 10px", cursor: "pointer",
                    }}
                    onMouseEnter={e => (e.currentTarget.style.background = "var(--color-surface)")}
                    onMouseLeave={e => (e.currentTarget.style.background = "var(--color-muted)")}
                  >
                    <p style={{ fontSize: "0.78rem", fontWeight: 700, color: "var(--color-text-secondary)", flexShrink: 0, paddingTop: "0.125rem" }}>
                      {drawerParentIdx >= 0 ? `${drawerParentIdx + 1}.${ci + 1}` : ci + 1}
                    </p>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap", marginBottom: "0.125rem" }}>
                        <p style={{ fontSize: "0.875rem", fontWeight: 500, color: "var(--color-text-primary)" }}>{child.agenda_title}</p>
                        <StatusBadge value={child.approval_status ?? "Draft"} />
                      </div>
                      <div style={{ display: "flex", gap: "0.625rem", fontSize: "0.75rem", color: "var(--color-text-secondary)", flexWrap: "wrap" }}>
                        {child.purpose && <p>{child.purpose}</p>}
                        {presenter && <p>{presenter}</p>}
                        {child.estimated_duration && <p style={{ display: "flex", alignItems: "center", gap: "0.1875rem" }}><Clock size={10} /> {child.estimated_duration}</p>}
                        {docCount(child.id) > 0 && <p style={{ display: "flex", alignItems: "center", gap: "0.1875rem" }}><FileText size={10} /> {docCount(child.id)}</p>}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Documents linked to parent */}
        {docLinks.length > 0 && (
          <div className="detail-section">
            <h3 className="detail-section__head detail-section__head--static">Documents ({docLinks.length})</h3>
            <AgendaReviewDocuments key={`${currentUser.id}:${drawerItem.id}`} links={docLinks} canRead={drawerOpen && !!currentUser.id && !access.error && hasAccess("doc_view",access)} />
          </div>
        )}

        {/* Approval History */}
        {history.length > 0 && (
          <div className="detail-section">
            <h3 className="detail-section__head detail-section__head--static">Approval History</h3>
            <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
              {[...history].reverse().map((entry, i) => (
                <div key={i} style={{ padding: "0.5rem 0.625rem", background: "var(--color-muted)", borderRadius: "var(--radius-sm)", border: "1px solid var(--color-border)" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem", marginBottom: "0.125rem" }}>
                    <StatusBadge value={entry.status ?? ""} />
                    <p style={{ fontSize: "0.72rem", color: "var(--color-text-secondary)" }}>{formatAgendaHistoryTimestamp(entry.at)}</p>
                  </div>
                  <p style={{ fontSize: "0.78rem", color: "var(--color-text-secondary)" }}>
                    {entry.action?.replace(/_/g, " ")} · {entry.by ?? ""}
                    {(entry.actor_role || entry.role) && ` (${entry.actor_role || entry.role})`}
                  </p>
                  {(entry.note || entry.reason) && (
                    <p style={{ fontSize: "0.78rem", color: "var(--color-text-secondary)", margin: "4px 0 0", fontStyle: "italic" }}>
                      {agendaHistoryComments(entry).join(" · ")}
                    </p>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </>
    );
  })();

  // ── Drawer footer actions ─────────────────────────────────────────────────

  const drawerFooterActions: ReactNode = (() => {
    if (!drawerItem) return null;
    const status   = drawerItem.approval_status ?? "Draft";
    const review = localReviewContext(drawerItem);
    const studioManaged = isStudioManagedAgendaTree(drawerItem, allItems);
    const canEdit  = review.ready && hasPermission("edit") && ["Draft", "Revision Requested", "Reopened"].includes(status);
    const canSubmit = SUBMITTABLE_STATUSES.has(status) && hasPermission("submit");

    if (studioManaged) {
      return (
        <div style={{ display: "flex", gap: 8 }}>
          <Button
            variant="primary"
            size="sm"
            leadingIcon={LayoutPanelLeft}
            onClick={() => {
              closeDrawer();
              openEdit(drawerChildId ?? drawerItem.id, null);
            }}
          >
            {["Draft", "Incomplete", "Reopened", "Revision Requested"].includes(status)
              ? "Open in Studio Builder"
              : "Open in Studio Review"}
          </Button>
          {!drawerChildId && (
            <Button
              variant="secondary"
              size="sm"
              leadingIcon={Eye}
              onClick={() => {
                setPreviewParentId(drawerItem.id);
                closeDrawer();
              }}
            >
              Preview Full Agenda
            </Button>
          )}
        </div>
      );
    }

    if (drawerChildId) {
      return (
        <div style={{ display: "flex", gap: 8 }}>
          {canEdit && (
            <Button variant="primary" size="sm" leadingIcon={Edit2}
              onClick={() => openEdit(drawerChildId, null)}>
              Edit Child Agenda
            </Button>
          )}
          {review.ready && canSubmit && (
            <Button variant="secondary" size="sm" leadingIcon={Send}
              onClick={() => openApprovalDialog(drawerChildId, "submit")}>
              Submit
            </Button>
          )}
        </div>
      );
    }

    const tempItem = drawerItem.is_temporary
      ? (drawerItem as unknown as TemporaryAgendaWithProvenance)
      : undefined;
    const tempPromoCheck = tempItem
      ? validateTemporaryAgendaForPromotion(
          tempItem,
          allItems as TemporaryAgendaWithProvenance[],
        )
      : null;
    const c16Ready =
      studio.backendCapabilities.rpcAvailable &&
      studio.backendCapabilities.c16TempPromoteAvailable;

    return (
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {tempItem && !tempItem.promoted_agenda_id && (
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={studio.saving || !tempPromoCheck?.valid || !c16Ready}
            aria-label={`${copy.messages.c16PromoteToStudio} (Drawer): ${drawerItem.agenda_title || drawerItem.id}`}
            onClick={() => {
              closeDrawer();
              handlePromoteTempAgenda(drawerItem.id);
            }}
          >
            {copy.messages.c16PromoteToStudio}
          </Button>
        )}
        {canEdit && (
          <Button variant="primary" size="sm" leadingIcon={Edit2}
            onClick={() => { closeDrawer(); openEdit(drawerItem.id, null); }}>
            Edit Agenda
          </Button>
        )}
        {canEdit && !drawerItem.is_temporary && hasPermission("create") && (
          <Button variant="secondary" size="sm" leadingIcon={Plus}
            onClick={() => { closeDrawer(); openEdit(drawerItem.id, null); }}>
            Add Child
          </Button>
        )}
        <Button variant="secondary" size="sm" leadingIcon={Eye}
          onClick={() => { setPreviewParentId(drawerItem.id); closeDrawer(); }}>
          Preview Full Agenda
        </Button>
      </div>
    );
  })();

  const drawerOverflowActions = (() => {
    if (!drawerItem) return undefined;
    const status   = drawerItem.approval_status ?? "Draft";
    const items: Array<{ label: string; onClick: () => void; danger?: boolean }> = [];
    const id = drawerChildId ?? drawerItem.id;
    if (!localReviewContext(drawerItem).ready) return undefined;
    const studioManaged = isStudioManagedAgendaTree(drawerItem, allItems);

    if (!studioManaged) {
      if (SUBMITTABLE_STATUSES.has(status) && hasPermission("submit"))
        items.push({ label: "Submit for Approval", onClick: () => openApprovalDialog(id, "submit") });
      if (REVIEW_DECISION_STATUSES.has(status) && hasPermission("approve"))
        items.push({ label: "Approve", onClick: () => openApprovalDialog(id, "approve") });
      if (REVIEW_DECISION_STATUSES.has(status) && hasPermission("request_revision"))
        items.push({ label: "Request Revision", onClick: () => openApprovalDialog(id, "request_revision") });
      if (REVIEW_DECISION_STATUSES.has(status) && hasPermission("reject"))
        items.push({ label: "Reject", onClick: () => openApprovalDialog(id, "reject"), danger: true });
      if (REOPENABLE_STATUSES.has(status) && hasPermission("reopen"))
        items.push({ label: "Reopen", onClick: () => openApprovalDialog(id, "reopen") });
    }
    if (!drawerChildId) {
      if (status === "Archived" && hasPermission("restore"))
        items.push({ label: "Restore", onClick: () => restoreAgenda(drawerItem.id) });
      else if (hasPermission("archive"))
        items.push({ label: "Archive", onClick: () => archiveAgenda(drawerItem.id), danger: true });
    }

    return items.length > 0 ? items : undefined;
  })();

  const tabs = [
    { id: "all",          label: copy.tabs.all,               count: parentTotalsReady ? parentRows.length + globalDraftTotal : undefined },
    { id: "mine",         label: copy.tabs.mine,              count: parentTotalsReady ? myRows.length + globalDraftTotal : undefined },
    { id: "pending_mine", label: copy.tabs.pendingMyApproval, count: baseRegisterReady ? pendingMineRows.length : undefined },
    { id: "cc",           label: copy.tabs.ccShared,          count: baseRegisterReady ? ccRows.length : undefined },
    { id: "temp",         label: copy.tabs.temp,              count: !registerSourceError && !registerSourceLoading ? tempRows.length : undefined },
    { id: "archived",     label: copy.tabs.archived,          count: baseRegisterReady ? archivedRows.length : undefined },
  ];

  const previewDoc = studio.previewTarget
    ? docReg.items.find((d) => d.id === studio.previewTarget!.docId)
    : null;
  const previewVersion = studio.previewTarget?.versionId
    ? versionReg.items.find((v) => v.id === studio.previewTarget!.versionId)
    : undefined;

  const isFullPageStudio =
    studio.stage === "builder" ||
    studio.stage === "templates" ||
    studio.stage === "final_preview" ||
    studio.stage === "send" ||
    studio.stage === "review";

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <AgendaStudioErrorBoundary onRecoverToRegister={studio.returnToRegister}>
      {/* ── Always-mounted Register (preserves scroll, tabs, filters, expanded rows) ── */}
      <div>
        {/* ── Page header ───────────────────────────────────────────── */}
        <div style={{ padding: "20px 24px 0" }}>
          <div className="table-page__header">
            <div>
              <h1 className="table-page__title">{copy.pageTitle}</h1>
              {copy.pageSubtitle && <p className="table-page__desc">{copy.pageSubtitle}</p>}
            </div>
            <div className="table-page__actions" style={{ display: "flex", alignItems: "center", gap: 8 }}>
              {activeView === "all" && governance.catalog?.can_manage && (
                <Button type="button" variant="secondary" size="md"
                  onClick={() => setGovernanceManagerOpen(true)}>
                  {locale === "bn" ? "পর্ষদ পরিচালনা" : "Manage governance"}
                </Button>
              )}
              {activeView === "all" && hasPermission("create") && !registry.error && (
                <Button
                  type="button"
                  variant="primary"
                  size="md"
                  leadingIcon={Plus}
                  onClick={openAdd}
                  disabled={!agendaStudioCreateReady}
                  title={!agendaStudioCreateReady ? AGENDA_STUDIO_COPY[locale].messages.createUnavailableNotice : undefined}
                  aria-describedby={!agendaStudioCreateReady && studio.backendCapabilities.probed ? "agenda-create-unavailable" : undefined}
                >
                  {copy.createAgenda}
                </Button>
              )}
            </div>
          </div>
          {activeView === "all" && hasPermission("create") && !registry.error &&
            studio.backendCapabilities.probed && !agendaStudioCreateReady && (
              <p
                id="agenda-create-unavailable"
                role="status"
                aria-live="polite"
                style={{ margin: "8px 0 0", fontSize: 13, color: "var(--color-text-secondary)" }}
              >
                {copy.messages.createUnavailableNotice}
              </p>
            )}
        </div>

        {activeView === "all" && governance.error && hasPermission("create") && (
          <div role="alert" style={{ margin: "0.75rem 1.5rem 0", display: "flex", alignItems: "center", gap: "0.5rem" }}>
            <p>{locale === "bn" ? "পর্ষদের তথ্য লোড করা যায়নি।" : "Governance catalog could not be loaded."}</p>
            <Button type="button" variant="ghost" size="sm"
              onClick={() => void governance.request().catch(() => undefined)}>
              {locale === "bn" ? "আবার চেষ্টা" : "Retry"}
            </Button>
          </div>
        )}
        {governanceManagerOpen && (
          <AgendaGovernanceManager open onClose={() => setGovernanceManagerOpen(false)}
            catalog={governance.catalog} onRequest={governance.request} locale={locale} />
        )}
        {registry.error && (
          <div role="alert" style={{ margin: "0.75rem 1.5rem 0", padding: "0.75rem 0.875rem", border: "1px solid var(--color-border)", borderRadius: "var(--radius-md)", background: "var(--color-surface)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.75rem", flexWrap: "wrap" }}>
            <p style={{ color: "var(--color-text-primary)", fontSize: "0.8125rem" }}>
              Agenda data could not be loaded: {registry.error}
            </p>
            <Button type="button" variant="secondary" size="sm" onClick={() => { void registry.refresh?.().catch(() => undefined); }}>Retry loading</Button>
          </div>
        )}

        {scopedRegisterEnabled && scopedRegister.key === scopedRegisterKey && scopedRegister.status === "error" && (
          <div role="alert" style={{ margin: "0.75rem 1.5rem 0", padding: "0.75rem", border: "1px solid var(--color-border)", borderRadius: "var(--radius-md)", display: "flex", alignItems: "center", gap: "0.5rem" }}>
            <p>{locale === "bn" ? "অনুমোদিত এজেন্ডার তালিকা লোড করা যায়নি।" : "The authorized agenda register could not be loaded."}</p>
            <Button type="button" variant="secondary" size="sm" onClick={() => setScopedRegisterReload(n => n + 1)}>
              {locale === "bn" ? "আবার চেষ্টা" : "Retry loading"}
            </Button>
          </div>
        )}

        {draftListEnabled && draftRequestCurrent &&
          (activeView === "all" || activeView === "mine") &&
          (authoritativeDraftState.status === "forbidden" ||
            authoritativeDraftState.status === "error" ||
            authoritativeDraftState.status === "unavailable") && (
            <div
              role="alert"
              data-testid="studio-draft-list-status"
              data-status={authoritativeDraftState.status}
              style={{
                margin: "0.75rem 1.5rem 0",
                padding: "0.75rem 0.875rem",
                border: "1px solid var(--color-border)",
                borderRadius: "var(--radius-md)",
                background: "var(--color-surface)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "0.75rem",
                flexWrap: "wrap",
              }}
            >
              <p style={{ color: "var(--color-text-primary)", fontSize: "0.8125rem" }}>
                {authoritativeDraftState.error ||
                  (authoritativeDraftState.status === "forbidden"
                    ? "You are not authorized to load Studio drafts."
                    : authoritativeDraftState.status === "unavailable"
                      ? "Authoritative Studio draft register is unavailable on this backend."
                      : "Authoritative Studio drafts could not be loaded.")}
              </p>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setDraftListReloadTick((n) => n + 1)}
              >
                Retry loading drafts
              </Button>
            </div>
          )}

        {/* ── KPI row — always visible ───────────────────────────────── */}
        <div style={{ padding: "16px 24px 0" }}>
          <KpiRow kpis={kpis} />
        </div>

        {/* ── All Agendas ────────────────────────────────────────────── */}
        {activeView === "all" && (
          <div style={{ padding: "16px 24px 0" }}>
            <UnifiedDataTable
              {...registerTableState(paginatedAllRows)}
              title={copy.tabs.all}
              countLabel="parent agendas"
              totalCount={allTableTotalCount}
              cols={PARENT_COLS}
              rows={paginatedAllRows}
              actions={PRIMARY_TABLE_ACTIONS}
              onActionClick={handleTableAction}
              search={allSearch}
              searchPlaceholder={copy.register.searchPlaceholder ?? "Search agendas…"}
              onSearchChange={v => { setAllSearch(v); setAllPage(1); }}
              filterDefs={AGENDA_FILTERS}
              filterValues={allFilters}
              appliedFilters={allApplied}
              onFilterChange={(k, v) => setAllFilters(f => ({ ...f, [k]: v }))}
              onApplyFilters={() => { setAllApplied({ ...allFilters }); setAllPage(1); }}
              onResetFilters={() => { setAllFilters({}); setAllApplied({}); setAllPage(1); }}
              page={allPage}
              perPage={PER_PAGE}
              onPageChange={setAllPage}
              emptyLabel="No parent agendas found."
              filteredEmptyLabel="No agendas match your search or filters."
              mobileCardMapping={{ primary: "agenda_title", identifier: "agenda_reference", meta: ["version_display", "approval_progress_display"], status: "approval_status", date: "updated_at_display" }}
              expandedRowIds={expandedParentIds}
              onToggleRow={toggleExpand}
              renderExpandedRow={renderExpandedRow}
              renderExpandedMobileContent={renderExpandedMobileContent}
              tabs={tabs}
              activeTab={activeView}
              onTabChange={(id) => { setActiveView(id as View); setApprovalPage(1); }}
            />
          </div>
        )}

        {/* ── Scoped Register Views (My, Pending My Approval, CC / Shared, Archived) ─── */}
        {(activeView === "mine" || activeView === "pending_mine" || activeView === "cc" || activeView === "archived") && (
          <div style={{ padding: "16px 24px 0" }}>
            <UnifiedDataTable
              {...registerTableState(paginatedScopedRows)}
              title={
                activeView === "mine"
                  ? copy.tabs.mine
                  : activeView === "pending_mine"
                    ? copy.tabs.pendingMyApproval
                    : activeView === "cc"
                      ? copy.tabs.ccShared
                      : copy.tabs.archived
              }
              countLabel="agendas"
              totalCount={activeScopedTotalCount}
              cols={PARENT_COLS}
              rows={paginatedScopedRows}
              actions={PRIMARY_TABLE_ACTIONS}
              onActionClick={handleTableAction}
              search={approvalSearch}
              searchPlaceholder={copy.register.searchPlaceholder ?? "Search agendas…"}
              onSearchChange={v => { setApprovalSearch(v); setApprovalPage(1); }}
              page={approvalPage}
              perPage={PER_PAGE}
              onPageChange={setApprovalPage}
              emptyLabel="No agendas in this view."
              filteredEmptyLabel="No results match your search."
              mobileCardMapping={{ primary: "agenda_title", identifier: "agenda_reference", meta: ["version_display", "approval_progress_display"], status: "approval_status", date: "updated_at_display" }}
              expandedRowIds={expandedParentIds}
              onToggleRow={toggleExpand}
              renderExpandedRow={renderExpandedRow}
              renderExpandedMobileContent={renderExpandedMobileContent}
              tabs={tabs}
              activeTab={activeView}
              onTabChange={(id) => { setActiveView(id as View); setApprovalPage(1); }}
            />
          </div>
        )}

        {/* ── Temporary Review ───────────────────────────────────────── */}
        {activeView === "temp" && (
          <div style={{ padding: "16px 24px 0" }}>
            <UnifiedDataTable
              {...registerTableState(tempRows)}
              title={copy.tabs.temp}
              countLabel="agendas"
              totalCount={tempRows.length}
              cols={[
                ...SHARED_COLS,
                fc("source_meeting_display", "Source Meeting"),
                fc("review_availability", "Review Availability"),
                fc("_temp_promote", copy.messages.c16PromoteToStudio, {
                  truncate: "compact",
                  renderCell: (_val, row) => {
                    const rowId = String(row.id ?? "");
                    const tempItem = allItems.find((a) => a.id === rowId) as
                      | TemporaryAgendaWithProvenance
                      | undefined;
                    if (tempItem?.promoted_agenda_id) {
                      return (
                        <span
                          data-testid={`temp-promoted-badge-${rowId}`}
                          style={{ fontSize: "0.76rem", fontWeight: 600, color: "var(--color-text-secondary)" }}
                        >
                          {copy.messages.c16AlreadyPromoted}
                        </span>
                      );
                    }
                    const check = validateTemporaryAgendaForPromotion(
                      tempItem,
                      allItems as TemporaryAgendaWithProvenance[],
                    );
                    const c16Ready =
                      studio.backendCapabilities.rpcAvailable &&
                      studio.backendCapabilities.c16TempPromoteAvailable;
                    return (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={studio.saving || !check.valid || !c16Ready}
                        aria-label={`${copy.messages.c16PromoteToStudio}: ${String(row.agenda_title ?? rowId)}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handlePromoteTempAgenda(rowId);
                        }}
                      >
                        {copy.messages.c16PromoteToStudio}
                      </Button>
                    );
                  },
                }),
              ]}
              rows={tempRows}
              actions={TABLE_ACTIONS}
              onRowClick={(row) => openParentDrawer(String(row.id ?? ""))}
              onActionClick={handleTableAction}
              emptyLabel="No temporary review agendas."
              mobileCardMapping={SHARED_MOBILE}
              tabs={tabs}
              activeTab={activeView}
              onTabChange={(id) => setActiveView(id as View)}
            />
            {!registerError && !registerLoading && !isDesktop && tempRows.length > 0 && (
              <div
                data-testid="temp-mobile-promote-actions"
                style={{
                  marginTop: 12,
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                {tempRows.map((row) => {
                  const rowId = String(row.id ?? "");
                  const tempItem = allItems.find((a) => a.id === rowId) as
                    | TemporaryAgendaWithProvenance
                    | undefined;
                  const check = validateTemporaryAgendaForPromotion(
                    tempItem,
                    allItems as TemporaryAgendaWithProvenance[],
                  );
                  const c16Ready =
                    studio.backendCapabilities.rpcAvailable &&
                    studio.backendCapabilities.c16TempPromoteAvailable;
                  return (
                    <div
                      key={rowId}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 12,
                        padding: "12px 14px",
                        borderRadius: "var(--radius-md)",
                        border: "1px solid var(--color-border)",
                        background: "var(--color-surface)",
                        flexWrap: "wrap",
                      }}
                    >
                      <div style={{ minWidth: 0, flex: "1 1 11.25rem" }}>
                        <p style={{ fontSize: "0.86rem", fontWeight: 600, color: "var(--color-text-primary)" }}>
                          {String(row.agenda_title ?? rowId)}
                        </p>
                        <p style={{ fontSize: "0.75rem", color: "var(--color-text-secondary)", marginTop: "0.125rem" }}>
                          {String(row.source_meeting_display ?? "")}
                        </p>
                      </div>
                      {tempItem?.promoted_agenda_id ? (
                        <p
                          data-testid={`temp-mobile-promoted-badge-${rowId}`}
                          style={{ fontSize: "0.76rem", fontWeight: 600, color: "var(--color-text-secondary)" }}
                        >
                          {copy.messages.c16AlreadyPromoted}
                        </p>
                      ) : (
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          data-testid={`temp-mobile-promote-btn-${rowId}`}
                          disabled={studio.saving || !check.valid || !c16Ready}
                          aria-label={`${copy.messages.c16PromoteToStudio}: ${String(row.agenda_title ?? rowId)}`}
                          onClick={() => handlePromoteTempAgenda(rowId)}
                        >
                          {copy.messages.c16PromoteToStudio}
                        </Button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── Step 1 Setup Modal (V2.0 B01: 3 fields + ONLY Cancel & Continue footer) ── */}
      <AppModal
        open={studio.stage === "setup"}
        size="lg"
        title={
          studio.setupMode === "edit"
            ? (locale === "bn" ? "এজেন্ডা প্রাপক ও শিরোনাম সম্পাদনা" : "Edit Agenda Recipients & Title")
            : copy.setup.heading
        }
        subtitle={copy.setup.subheading || undefined}
        onClose={studio.returnToRegister}
        footer={
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, width: "100%", flexWrap: "wrap" }}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={studio.saving}
              onClick={studio.returnToRegister}
            >
              {copy.setup.cancel}
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={studio.saving}
              onClick={() => void studio.persistSetup("builder")}
            >
              {copy.setup.continueToBuilder}
            </Button>
          </div>
        }
      >
        <AgendaSetupView
          loadRecipientCandidates={studio.loadRecipientCandidates}
          inModal
          mode={studio.setupMode}
          locale={locale}
          values={studio.setupValues}
          recipientConfidentiality={studio.setupRecipientConfidentiality}
          recipientsTo={studio.setupTo}
          recipientsCc={studio.setupCc}
          activeUsers={activeUsers}
          governanceBodyOptions={governanceBodyOptions}
          access={access}
          currentUserId={currentUser.id}
          errors={studio.setupErrors}
          saving={studio.saving}
          onChangeValues={(patch) => {
            if ("committee" in patch) {
              const matches = governanceBodies.filter((body) => body.name === patch.committee);
              studio.setSetupValues({ ...patch, governance_body_id: matches.length === 1 ? matches[0].id : "" });
            } else {
              studio.setSetupValues(patch);
            }
          }}
          onChangeRecipientsTo={studio.setSetupTo}
          onChangeRecipientsCc={studio.setSetupCc}
          onBack={studio.returnToRegister}
          onSaveDraft={() => void studio.persistSetup("register")}
          onContinue={() => void studio.persistSetup("builder")}
        />
      </AppModal>

      {/* ── Persistent Full-Page Studio AppModal (Builder -> Governance -> Templates -> Final Preview -> Send -> Review) ── */}
      <AppModal
        open={isFullPageStudio && Boolean(studio.activeRoot)}
        fullPage
        flushBody
        hideHeader
        hasUnsavedChanges={false}
        title={studio.activeRoot?.agenda_title || "Convay Agenda Studio"}
        onClose={studio.returnToRegister}
      >
        {studio.stage === "builder" && studio.activeRoot && (
          <AgendaThreeColumnBuilder
            root={studio.activeRoot}
            childItems={studio.activeDescendants}
            studioMeta={studio.activeStudioMeta}
            docLinks={studio.activeDocLinks}
            documents={studio.activeDocuments}
            versions={studio.activeDocumentVersions}
            activeUsers={activeUsers}
            governanceBodyOptions={governanceBodyOptions}
            governanceBodies={governanceBodies}
            locale={locale}
            selectedItemId={studio.selectedItemId || studio.activeRoot.id}
            saving={studio.saving}
            docBusy={studio.docBusy}
            saveStatusText={
              studio.hasUnsavedBuilderChanges
                ? AGENDA_STUDIO_COPY[locale].builder.unsavedChanges
                : studio.saveStatusText
            }
            errorMessage={studio.actionError}
            validationFocus={studio.validationFocus}
            composerScope={studio.composerScope}
            composerManager={studio.composerManager}
            getItemRevision={studio.getDecimalRevision}
            aiTransport={studio.aiTransport}
            backendCapabilities={studio.backendCapabilities}
            resolveUserName={resolveUserName}
            onSelectItem={studio.setSelectedItemId}
            onBackToSetup={() => studio.openEditSetup(studio.activeRoot!.id)}
            onBackToRegister={studio.returnToRegister}
            onSaveDraft={() => void studio.handleHeaderSaveDraft()}
            onGoToTemplates={() => void studio.goToTemplates()}
            onAddItem={(pid) => studio.handleAddItem(pid)}
            onRenameItem={(id, title) => void studio.handleRenameItem(id, title)}
            onDuplicateItem={(id) => void studio.handleDuplicateItem(id)}
            onMoveDrop={studio.handleMoveDrop}
            onMoveDirection={studio.handleMoveDirection}
            onMoveToParent={studio.handleMoveToParent}
            onRequestRemoveItem={(id) => studio.setRemoveConfirmItemId(id)}
            onSaveItemFields={studio.handleSaveItemFields}
            onSaveDescription={studio.handleSaveDescription}
            onUploadDocument={(itemId) => {
              studio.uploadTargetRef.current = itemId;
              setStagedUploadFile(null);
              setStagedUploadError(null);
              studio.setUploaderOpen(true);
            }}
            onToggleDocumentLink={studio.handleToggleDocLink}
            onUnlinkDocument={(itemId, docId, linkId, versionId) => studio.requestUnlinkDoc(itemId, docId, linkId, versionId)}
            onPreviewDocument={(itemId, docId, versionId) => {
              if (!isStudioManagedAgendaTree(studio.activeRoot!, studio.activeDescendants)) {
                studio.handlePreviewDoc(docId, versionId);
                return;
              }
              const links = studio.activeDocLinks.filter((link) => link.agenda_id === itemId &&
                link.document_id === docId && (!versionId || link.document_version_id === versionId));
              if (links.length !== 1 || !links[0].document_version_id) {
                toast.error("The exact document attachment is unavailable.");
                return;
              }
              const document = studio.activeDocuments.find((d) => d.id === docId || d.doc_id === docId);
              const fileName = document?.file_name || document?.doc_name || docId;
              previewAgendaAttachment(() => studio.handlePreviewFrozenAttachment(
                studio.activeStudioMeta.business_version, itemId, links[0].id, fileName,
              ), fileName);
            }}
            onUnlinkStagedAttachment={(itemId, linkId, uploadId) =>
              void studio.handleUnlinkStagedAttachment(itemId, linkId, uploadId)
            }
            onPreviewStagedAttachment={(uploadId, fileName) => {
              previewAgendaAttachment(() => studio.handlePreviewStagedAttachment(uploadId, fileName), fileName);
            }}
            onDirtyChange={studio.setDirtyComposer}
            onMetaDirtyChange={studio.handleMetaDirtyChange}
          />
        )}

        {studio.stage === "templates" && studio.activeRoot && (
          <AgendaTemplateGalleryView
            root={studio.activeRoot}
            childItems={studio.activeDescendants}
            studioMeta={studio.activeStudioMeta}
            docLinks={studio.activeDocLinks}
            documents={studio.activeDocuments}
            versions={studio.activeDocumentVersions}
            locale={locale}
            saving={studio.saving}
            errorMessage={studio.actionError}
            resolveUserName={resolveUserName}
            onSelectTemplate={(key) => void studio.handleSelectTemplate(key)}
            onBackToBuilder={() => studio.setStage("builder")}
            onContinueToSend={() => void studio.goToFinalPreviewFromTemplates()}
            onCloseModal={studio.returnToRegister}
          />
        )}

        {studio.stage === "final_preview" && studio.activeRoot && (
          <AgendaFinalPreviewView
            root={studio.activeRoot}
            childItems={studio.activeDescendants}
            studioMeta={studio.activeStudioMeta}
            docLinks={studio.activeDocLinks}
            documents={studio.activeDocuments}
            versions={studio.activeDocumentVersions}
            locale={locale}
            saving={studio.saving}
            errorMessage={studio.actionError}
            resolveUserName={resolveUserName}
            onBackToTemplates={() => studio.setStage("templates")}
            onContinueToSend={() => void studio.goToSendFromFinalPreview()}
            onCloseModal={studio.returnToRegister}
          />
        )}

        {studio.stage === "send" && studio.activeRoot && (
          <AgendaSendReviewView
            root={studio.activeRoot}
            childItems={studio.activeDescendants}
            studioMeta={studio.effectiveStudioForSend}
            docLinks={studio.activeDocLinks}
            documents={studio.activeDocuments}
            versions={studio.activeDocumentVersions}
            activeUsers={activeUsers}
            directoryIsServerScoped={isStudioManagedAgendaTree(studio.activeRoot, studio.activeDescendants)}
            locale={locale}
            currentUserId={currentUser.id}
            access={access}
            busy={studio.saving}
            rendererPreparing={studio.rendererPreparing}
            errorMessage={studio.actionError}
            partialRecovery={studio.partialSelfApprovalRecovery}
            resolveUserName={resolveUserName}
            onChangeSubject={studio.setSendSubject}
            onChangeMessage={studio.setSendMessage}
            onBack={() => studio.setStage("final_preview")}
            onEditSetupRecipients={() => studio.openEditSetup(studio.activeRoot!.id)}
            onSaveDraft={() => void studio.handleSaveDraftFromSend()}
            onSendForApproval={() => void studio.handleSendForApproval()}
            onSendAndSelfApprove={(mode) => void studio.handleSendAndSelfApprove(mode)}
            onRetrySelfApproval={() => void studio.retryPartialSelfApproval()}
            onCloseModal={studio.returnToRegister}
          />
        )}

        {studio.stage === "review" && studio.activeRoot && (
          <AgendaReviewWorkspace
            root={studio.activeRoot}
            childItems={studio.activeDescendants}
            allAgendas={allItems}
            studioMeta={studio.activeStudioMeta}
            docLinks={studio.activeDocLinks}
            documents={studio.activeDocuments}
            versions={studio.activeDocumentVersions}
            activeUsers={activeUsers}
            directoryIsServerScoped={isStudioManagedAgendaTree(studio.activeRoot, studio.activeDescendants)}
            locale={locale}
            currentUserId={currentUser.id}
            currentUserName={currentUser.name}
            access={access}
            busy={studio.saving}
            errorMessage={studio.actionError}
            partialRecovery={studio.partialSelfApprovalRecovery}
            publicationStatus={studio.publicationStatus}
            canLifecycleManage={Boolean(
              studio.backendCapabilities.rpcAvailable &&
                studio.backendCapabilities.c10LifecycleAvailable,
            )}
            requestedVersionNumber={studio.reviewTargetContext?.versionNo ?? null}
            historicalOnly={studio.reviewTargetContext?.isHistoricalOnly ?? false}
            requestedRoundNumber={studio.reviewTargetContext?.roundNo ?? null}
            focusedItemId={studio.reviewTargetContext?.itemId ?? studio.selectedItemId ?? null}
            resolveUserName={resolveUserName}
            onBackToRegister={studio.returnToRegister}
            onEditDraft={() => studio.openBuilder(studio.activeRoot!.id)}
            onCreateNewVersion={() => void studio.handleCreateNewVersion()}
            onRetrySelfApproval={() => void studio.retryPartialSelfApproval()}
            onApprove={(note) => studio.handleReviewDecision("approved", "", note)}
            onRequestRevision={(reason) => studio.handleReviewDecision("revision_requested", reason)}
            onReject={(reason, impact) => studio.handleReviewDecision("rejected", reason, "", impact)}
            onPostComment={(input) => studio.handlePostComment(input)}
            onPreviewDocument={(docId, versionId) => studio.handlePreviewDoc(docId, versionId)}
            onPreviewFrozenAttachment={(version, itemId, linkId, fileName) => {
              previewAgendaAttachment(() => studio.handlePreviewFrozenAttachment(version, itemId, linkId, fileName), fileName);
            }}
            onPreviewStagedAttachment={(uploadId, fileName) => {
              previewAgendaAttachment(() => studio.handlePreviewStagedAttachment(uploadId, fileName), fileName);
            }}
            onReopenAgenda={() => studio.handleReopenAgenda()}
            onArchiveAgenda={(reason) => studio.handleArchiveAgenda(reason)}
            onRestoreAgenda={() => studio.handleRestoreAgenda()}
            onFetchExactHistoricalSnapshot={(vNo) =>
              studio.fetchHistoricalVersionSnapshot(studio.activeRoot!.id, vNo)
            }
            onCloseModal={studio.returnToRegister}
          />
        )}
      </AppModal>

      {/* ── Agenda Detail Drawer ────────────────────────────────────── */}
      <DynamicDetailsDrawer
        open={drawerOpen}
        onClose={closeDrawer}
        title={drawerTitle}
        columns={drawerChildId ? CHILD_DRAWER_COLS : PARENT_DRAWER_COLS}
        rowData={drawerRowData}
        excludeKeys={["id", "_search", "child_count", "doc_count", "has_children", "purpose_filter", "updated_at_display", "parent_agenda_id"]}
        backAction={drawerChildId ? { label: "Back to Parent Agenda", onClick: backToParent } : undefined}
        extraBodyContent={drawerExtraBody}
        extraFooterActions={drawerFooterActions}
        moreFooterActions={drawerOverflowActions}
      />

      {/* ── Agenda Form Modal ───────────────────────────────────────── */}
      <AgendaFormModal
        open={modalOpen}
        agendaId={editAgendaId}
        onClose={closeModal}
        initialChildId={initialChildId}
      />

      {/* ── Confirmation dialog ─────────────────────────────────────── */}
      {archiveTarget && (
        <AgendaArchiveDialog
          title={archiveTarget.agenda_title}
          locale={locale}
          busy={studio.saving}
          onClose={() => setArchiveTarget(null)}
          onConfirm={async (reason) => {
            const ok = await studio.handleArchiveAgenda(reason, archiveTarget);
            if (ok) closeDrawer();
            return ok;
          }}
        />
      )}
      {confirmDialog && (
        <SConfirmModal
          title={confirmDialog.title}
          message={confirmDialog.message}
          confirmLabel={confirmDialog.confirmLabel ?? "Confirm"}
          onConfirm={confirmDialog.onConfirm}
          onClose={() => setConfirmDialog(null)}
          danger={confirmDialog.danger ?? false}
        />
      )}

      {/* ── Full agenda preview modal ───────────────────────────────── */}
      {previewParentId && (() => {
        const entry = authorizedEntryById.get(previewParentId);
        if (!entry || entry.proj.snapshotIntegrityError) return null;
        const pvParent   = entry.proj.displayedRoot;
        const pvIdx      = authorizedParentEntries.findIndex(e => e.rawParent.id === entry.rawParent.id);
        const isSnapshotBoundPreview = entry.proj.isHistoricalOnly || Boolean(entry.proj.activeSnapshot);
        const pvRows     = isSnapshotBoundPreview
          ? buildAgendaPreviewOutline(pvParent.id, String(pvIdx + 1), [pvParent, ...entry.proj.displayedItems])
          : buildAgendaPreviewOutline(pvParent.id, String(pvIdx + 1), allItems);
        const pvAllHier  = [pvParent, ...pvRows.map(row => row.item)];
        const pvApproved = pvAllHier.filter(a => a.approval_status === "Approved").length;
        const pvTotalMin = pvAllHier.reduce((s, a) => s + parseDurationMin(a.estimated_duration), 0);
        const pvTotalDocs = isSnapshotBoundPreview
          ? entry.proj.displayedDocLinks.length
          : pvAllHier.reduce((s, a) => s + docCount(a.id), 0);

        return (
          <AppModal
            open
            title="Full Agenda Preview"
            subtitle={`${pvIdx + 1}. ${pvParent.agenda_title}`}
            onClose={() => setPreviewParentId(null)}
            size="xl"
          >
            <div style={{ display: "flex", gap: 16, padding: "10px 0 14px", borderBottom: "1px solid var(--color-border)", marginBottom: 16, flexWrap: "wrap", alignItems: "center" }}>
              <StatusBadge value={pvParent.approval_status ?? "Draft"} />
              <span style={{ fontSize: 12, color: "var(--color-text-secondary)" }}><strong>{pvAllHier.length}</strong> items</span>
              <span style={{ fontSize: 12, color: "var(--color-text-secondary)" }}><strong>{pvApproved}/{pvAllHier.length}</strong> approved</span>
              <span style={{ fontSize: 12, color: "var(--color-text-secondary)", display: "flex", alignItems: "center", gap: 4 }}>
                <Clock size={12} /> <strong>{formatMinutes(pvTotalMin)}</strong>
              </span>
              <span style={{ fontSize: 12, color: "var(--color-text-secondary)", display: "flex", alignItems: "center", gap: 4 }}>
                <FileText size={12} /> <strong>{pvTotalDocs}</strong> doc{pvTotalDocs !== 1 ? "s" : ""}
              </span>
            </div>

            <div style={{ marginBottom: 14, padding: "12px 14px", background: "var(--color-muted)", borderRadius: 10, border: "1px solid var(--color-border)" }}>
              <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: "var(--color-text-secondary)", flexShrink: 0, paddingTop: 2 }}>{pvIdx + 1}.</span>
                <div style={{ flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
                    <h3 style={{ fontSize: 14, fontWeight: 700, color: "var(--color-text-primary)", margin: 0 }}>{pvParent.agenda_title}</h3>
                    <StatusBadge value={pvParent.approval_status ?? "Draft"} />
                  </div>
                  <div style={{ display: "flex", gap: 12, fontSize: 11.5, color: "var(--color-text-secondary)", flexWrap: "wrap" }}>
                    {pvParent.owner_user_id && <span>Owner: <strong>{resolveUserName(pvParent.owner_user_id)}</strong></span>}
                    {pvParent.estimated_duration && <span style={{ display: "flex", alignItems: "center", gap: 3 }}><Clock size={11} /> {pvParent.estimated_duration}</span>}
                    {pvParent.purpose && <span>{pvParent.purpose}</span>}
                    {docCount(pvParent.id) > 0 && <span style={{ display: "flex", alignItems: "center", gap: 3 }}><FileText size={11} /> {docCount(pvParent.id)}</span>}
                  </div>
                  <AgendaDecisionContextDetails item={pvParent} compact />
                </div>
              </div>
            </div>

            {pvRows.map(({ item: child, outline, level }) => (
              <div key={child.id} aria-label={`Agenda ${outline}: ${child.agenda_title}`} style={{ display: "flex", alignItems: "flex-start", gap: 10, padding: "10px 14px", background: "var(--color-surface)", border: "1px solid var(--color-border)", borderRadius: 8, marginBottom: 8, marginLeft: level > 2 ? 20 : 0 }}>
                <span style={{ fontSize: 11.5, fontWeight: 700, color: "var(--color-text-secondary)", flexShrink: 0, paddingTop: 2 }}>{outline}</span>
                <div style={{ flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 3 }}>
                    <h4 style={{ fontSize: 13, fontWeight: 600, color: "var(--color-text-primary)", margin: 0 }}>{child.agenda_title}</h4>
                    <StatusBadge value={child.approval_status ?? "Draft"} />
                  </div>
                  <div style={{ display: "flex", gap: 10, fontSize: 11, color: "var(--color-text-secondary)", flexWrap: "wrap" }}>
                    {child.owner_user_id && <span>Owner: {resolveUserName(child.owner_user_id)}</span>}
                    {child.estimated_duration && <span style={{ display: "flex", alignItems: "center", gap: 2 }}><Clock size={10} /> {child.estimated_duration}</span>}
                    {docCount(child.id) > 0 && <span style={{ display: "flex", alignItems: "center", gap: 2 }}><FileText size={10} /> {docCount(child.id)}</span>}
                  </div>
                  <AgendaDecisionContextDetails item={child} compact />
                </div>
              </div>
            ))}

            {pvRows.length === 0 && (
              <p style={{ textAlign: "center", color: "var(--color-text-secondary)", fontSize: 13, padding: "16px 0" }}>No child items added yet.</p>
            )}
          </AppModal>
        );
      })()}

      {/* ── Approval dialog ─────────────────────────────────────────── */}
      {approvalDialog && (() => {
        const ad   = approvalDialog;
        const item = allItems.find(a => a.id === ad.agendaId);
        if (!item) return null;
        const titleMap: Record<ApprovalDialogAction, string> = {
          submit: "Submit for Approval", approve: "Approve Agenda",
          reject: "Reject Agenda", request_revision: "Request Revision", reopen: "Reopen Agenda",
        };
        return (
          <AppModal
            open
            title={titleMap[ad.action]}
            subtitle={item.agenda_title}
            onClose={() => { if (!submitSaving) setApprovalDialog(null); }}
            size="md"
            footer={
              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", alignItems: "center", flex: 1 }}>
                <span style={{ fontSize: 11.5, color: "var(--color-text-secondary)", marginRight: "auto" }}>
                  {currentUser.name} · {currentUser.designation}
                </span>
                <Button variant="secondary" size="sm" disabled={submitSaving} onClick={() => setApprovalDialog(null)}>Cancel</Button>
                <Button variant="primary" size="sm" disabled={submitSaving} onClick={executeApprovalAction}>{submitSaving && ad.action === "submit" ? "Submitting…" : titleMap[ad.action]}</Button>
              </div>
            }
          >
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {ad.action === "approve" && (() => {
                const desc = getDescendants(ad.agendaId, allItems).filter(d => d.approval_status !== "Archived");
                const notApproved = desc.filter(d => d.approval_status !== "Approved");
                return notApproved.length > 0 ? (
                  <div style={{ display: "flex", gap: 8, padding: "10px 12px", background: "var(--color-warning-alpha-12)", border: "1px solid var(--color-warning)", borderRadius: 8 }}>
                    <AlertTriangle size={16} style={{ color: "var(--color-warning)", flexShrink: 0 }} />
                    <span style={{ fontSize: 13, color: "var(--color-on-warning-container)" }}>{notApproved.length} descendant{notApproved.length !== 1 ? "s" : ""} not yet approved — approve every active descendant before approving the parent.</span>
                  </div>
                ) : (
                  <div style={{ display: "flex", gap: 8, padding: "10px 12px", background: "var(--color-success-alpha-12)", border: "1px solid var(--color-success)", borderRadius: 8 }}>
                    <CheckCircle2 size={16} style={{ color: "var(--color-success)", flexShrink: 0 }} />
                    <span style={{ fontSize: 13, color: "var(--color-success)" }}>All descendants are approved. Ready to approve.</span>
                  </div>
                );
              })()}

              {ad.action === "reopen" && (
                <div style={{ display: "flex", gap: 8, padding: "10px 12px", background: "var(--color-warning-alpha-12)", border: "1px solid var(--color-warning)", borderRadius: 8 }}>
                  <AlertTriangle size={16} style={{ color: "var(--color-warning)", flexShrink: 0 }} />
                  <span style={{ fontSize: 13, color: "var(--color-on-warning-container)" }}>Reopening removes the Approved status. Ancestor statuses will be recalculated.</span>
                </div>
              )}

              {(ad.action === "submit" || ad.action === "approve" || ad.action === "reopen") && (
                <AppTextArea
                  id="ad-note"
                  label={ad.action === "reopen" ? "Reason for Reopening (optional)" : "Note (optional)"}
                  value={ad.note}
                  onChange={v => setApprovalDialog(d => d ? { ...d, note: v } : null)}
                  rows={2}
                  placeholder={ad.action === "reopen" ? "Why is this being reopened?" : "Add a note…"}
                />
              )}

              {ad.action === "reject" && (
                <>
                  <AppTextField
                    id="ad-reject-reason"
                    label="Rejection Reason *"
                    value={ad.reason}
                    onChange={v => setApprovalDialog(d => d ? { ...d, reason: v, errors: { ...d.errors, reason: "" } } : null)}
                    placeholder="Provide a clear reason for rejection…"
                  />
                  {ad.errors.reason && <p style={{ fontSize: 12, color: "#ef4444", margin: 0 }}>{ad.errors.reason}</p>}
                  <AppTextArea
                    id="ad-reject-impact"
                    label="Impact (optional)"
                    value={ad.impact}
                    onChange={v => setApprovalDialog(d => d ? { ...d, impact: v } : null)}
                    rows={2}
                    placeholder="Describe the impact of this rejection…"
                  />
                </>
              )}

              {ad.action === "request_revision" && (
                <>
                  <AppTextArea
                    id="ad-revision-note"
                    label="Revision Note *"
                    value={ad.note}
                    onChange={v => setApprovalDialog(d => d ? { ...d, note: v, errors: { ...d.errors, note: "" } } : null)}
                    rows={3}
                    placeholder="Describe the required changes in detail…"
                  />
                  {ad.errors.note && <p style={{ fontSize: 12, color: "#ef4444", margin: 0 }}>{ad.errors.note}</p>}
                </>
              )}
            </div>
          </AppModal>
        );
      })()}

      {/* ── Studio Private Staged Upload Modal (V2.0 B04 / C05 — NEVER invokes legacy DocumentComposerModal) ── */}
      {studio.uploaderOpen && (
        <AppModal
          open
          size="md"
          layer={isFullPageStudio ? "top" : "default"}
          title={locale === "bn" ? "নতুন ডকুমেন্ট আপলোড" : "Upload new document"}
          onClose={() => {
            if (studio.docBusy) {
              studio.cancelActiveUpload();
            }
            studio.setUploaderOpen(false);
            studio.uploadTargetRef.current = null;
            setStagedUploadFile(null);
            setStagedUploadError(null);
          }}
          footer={
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, width: "100%" }}>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  if (studio.docBusy) {
                    studio.cancelActiveUpload();
                    return;
                  }
                  studio.setUploaderOpen(false);
                  studio.uploadTargetRef.current = null;
                  setStagedUploadFile(null);
                  setStagedUploadError(null);
                }}
              >
                {studio.docBusy
                  ? (locale === "bn" ? "আপলোড বাতিল করুন" : "Cancel upload")
                  : copy.setup.cancel}
              </Button>
              {studio.backendCapabilities.privateUploadStagingAvailable && (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={studio.docBusy || !stagedUploadFile || Boolean(stagedUploadError)}
                  onClick={() => {
                    const targetId =
                      studio.uploadTargetRef.current ?? studio.selectedItemId ?? studio.activeRoot?.id;
                    if (!targetId || !stagedUploadFile) return;
                    void studio.handleUploadStagedDocument(targetId, stagedUploadFile).then((res) => {
                      if (res.ok) {
                        studio.setUploaderOpen(false);
                        studio.uploadTargetRef.current = null;
                        setStagedUploadFile(null);
                        setStagedUploadError(null);
                      } else if (res.error) {
                        setStagedUploadError(res.error);
                      }
                    });
                  }}
                >
                  {studio.docBusy
                    ? (studio.uploadProgressPct !== null
                      ? `${copy.builder.uploadingPct} (${studio.uploadProgressPct}%)`
                      : copy.builder.uploadingPct)
                    : locale === "bn"
                      ? "নতুন ডকুমেন্ট আপলোড"
                      : "Upload new document"}
                </Button>
              )}
            </div>
          }
        >
          <div data-testid="agenda-c05-upload-modal" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {!studio.backendCapabilities.privateUploadStagingAvailable ? (
              <div
                role="alert"
                data-testid="c05-modal-staging-unavailable"
                style={{
                  padding: "12px 14px",
                  borderRadius: 8,
                  border: "1px solid var(--color-warning)",
                  background: "var(--color-warning-alpha-12)",
                  color: "var(--color-text-primary)",
                }}
              >
                <strong style={{ display: "block", marginBottom: 4, fontSize: "0.86rem" }}>
                  {copy.builder.privateUploadUnavailableTitle}
                </strong>
                <p style={{ margin: 0, fontSize: "0.82rem", lineHeight: 1.5, color: "var(--color-text-secondary)" }}>
                  {copy.builder.privateUploadUnavailableBody}
                </p>
              </div>
            ) : (
              <>
                <p style={{ margin: 0, fontSize: "0.82rem", color: "var(--color-text-secondary)", lineHeight: 1.5 }}>
                  {copy.builder.filePrivacyNotice}
                </p>
                <label htmlFor="agenda-c05-file-input" style={{ fontSize: "0.8rem", fontWeight: 600, color: "var(--color-text-primary)" }}>
                  {copy.builder.selectFileAction}
                </label>
                <input
                  id="agenda-c05-file-input"
                  data-testid="agenda-c05-file-input"
                  type="file"
                  accept=".pdf,.docx,.xlsx,.pptx,.txt,.csv,.png,.jpg,.jpeg"
                  disabled={studio.docBusy}
                  onChange={(e) => {
                    const file = e.target.files?.[0] ?? null;
                    setStagedUploadFile(file);
                    if (!file) {
                      setStagedUploadError(null);
                      return;
                    }
                    const check = validateAgendaStagedUploadFile(file);
                    setStagedUploadError(check.valid ? null : (check.error ?? "Invalid file."));
                  }}
                />
                {studio.uploadProgressPct !== null && (
                  <div
                    role="progressbar"
                    aria-valuenow={studio.uploadProgressPct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    data-testid="agenda-c05-upload-progress"
                    style={{
                      width: "100%",
                      height: 6,
                      borderRadius: 4,
                      backgroundColor: "var(--color-surface-secondary)",
                      overflow: "hidden",
                    }}
                  >
                    <div
                      style={{
                        width: `${studio.uploadProgressPct}%`,
                        height: "100%",
                        backgroundColor: "var(--color-primary)",
                        transition: "width 120ms ease",
                      }}
                    />
                  </div>
                )}
                {stagedUploadError && (
                  <p role="alert" style={{ margin: 0, fontSize: "0.78rem", color: "var(--color-error)" }}>
                    {stagedUploadError}
                  </p>
                )}
              </>
            )}
          </div>
        </AppModal>
      )}

      {/* ── Studio Document Preview ──────────────────────────────────── */}
      {previewDoc && (!studio.previewTarget?.versionId || previewVersion) && (
        <UnifiedDocumentViewer
          source={{
            kind: "stored",
            documentId: previewDoc.id,
            versionId: studio.previewTarget?.versionId,
          }}
          title={previewDoc.doc_name ?? previewDoc.file_name ?? previewDoc.id}
          version={studio.previewTarget?.versionId ? previewVersion?.version_number : previewDoc.version}
          documentId={previewDoc.id}
          mimeType={previewDoc.mime_type}
          fileName={previewDoc.file_name}
          onClose={() => studio.setPreviewTarget(null)}
        />
      )}

      {/* ── Studio Remove Outline Item Confirm ───────────────────────── */}
      {studio.removeConfirmItemId && (
        <SConfirmModal
          layer={isFullPageStudio ? "top" : "default"}
          title={locale === "bn" ? "এজেন্ডা আইটেম সরাবেন?" : "Remove Agenda Item?"}
          message={copy.builder.removeItemConfirmMessage}
          confirmLabel={locale === "bn" ? "সরান" : "Remove"}
          danger
          onConfirm={() => { void studio.executeRemoveConfirmedItem(); }}
          onClose={() => studio.setRemoveConfirmItemId(null)}
        />
      )}

      {/* ── Studio Unlink Document Confirm ───────────────────────────── */}
      {studio.unlinkConfirmTarget && (
        <SConfirmModal
          layer={isFullPageStudio ? "top" : "default"}
          title={locale === "bn" ? "সংযুক্ত ডকুমেন্ট বিচ্ছিন্ন করবেন?" : "Unlink Supporting Document?"}
          message={copy.builder.unlinkDocConfirmMessage}
          confirmLabel={locale === "bn" ? "বিচ্ছিন্ন করুন" : "Unlink"}
          danger
          onConfirm={() => { void studio.executeUnlinkConfirmed(); }}
          onClose={() => studio.setUnlinkConfirmTarget(null)}
        />
      )}

      {/* ── Studio Unsaved Edits Close Confirmation (V2.0 B06) ───────── */}
      {studio.pendingNavigationConfirm && (
        <AppModal
          open
          layer={isFullPageStudio ? "top" : "default"}
          title={copy.dirtyClose.title}
          onClose={() => studio.setPendingNavigationConfirm(null)}
          size="sm"
          footer={
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, width: "100%", flexWrap: "wrap" }}>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={studio.saving}
                onClick={() => studio.setPendingNavigationConfirm(null)}
              >
                {copy.dirtyClose.cancel}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={studio.saving}
                onClick={studio.confirmDiscardAndContinueNavigation}
              >
                {copy.dirtyClose.discardChanges}
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={studio.saving}
                onClick={() => { void studio.confirmSaveAndContinueNavigation(); }}
              >
                {copy.dirtyClose.saveAndClose}
              </Button>
            </div>
          }
        >
          <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.55, color: "var(--color-text-primary)" }}>
            {studio.pendingNavigationConfirm.message}
          </p>
        </AppModal>
      )}
    </AgendaStudioErrorBoundary>
  );
}
