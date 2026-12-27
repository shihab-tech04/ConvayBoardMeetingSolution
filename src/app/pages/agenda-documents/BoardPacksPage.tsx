import React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  Package,
  Upload,
  Download,
  Pencil,
  Archive,
  CheckCircle2,
  RotateCcw,
  FilePlus2,
  History,
  FolderPlus,
  Trash2,
} from "lucide-react";
import { GenPage } from "../../components/pages/GeneratedTablePage";
import type { PageCfg, KpiDef, RowAction, TableRow } from "../modulePageUtils";
import { fc, BADGE, BASE_FILTERS, dg } from "../modulePageUtils";
import {
  useBoardPackRegistry,
  useMeetingRegistry,
  useDocumentRegistry,
  useDocumentVersionRegistry,
  type BoardPack,
} from "../../data/boardMeetingData";
import { BOARD_PACK_FORM_FIELDS } from "../boardMeetingFormFields";
import { readAccessSnapshot, useAccessSnapshot } from "../../services/supabase/convayAccess";
import { convayAuth } from "../../services/supabase/convayAuth";
import {
  assembleBoardPackDraft,
  assembleBoardPackDraftUpdate,
  assertSameBoardPackDraftIntent,
  persistBoardPackDraft,
} from "./boardPackDraftPersistence";
import { useBoardPackDocumentLinkRegistry } from "../../data/documentWorkspaceData";
import { activeBoardPackDocumentCount } from "./boardPackActiveDocumentCount";
import { ROW_VIEW } from "../../data/modulePageConfigs";
import { bindEntityWorkspace, entityWorkspace } from "../../hooks/entityRecordScope";
import {
  boardPackLifecycleService,
  createScopedBoardPackDownloadGateway,
  type BoardPackLifecycleHistory,
} from "../../services/meetings/boardPackLifecycleService";
import { prepareAuthorizedBoardPackDownload } from "./boardPackDownloadGateway";
import { resolveBoardPackVersion } from "../../components/documents/boardPackLinkPersistence";
import { AppModal } from "../../components/modals/AppModal";
import { SConfirmModal } from "../../components/modals/SConfirmModal";
import { Button } from "../../components/buttons/Button";
import { PrimaryButton } from "../../components/buttons/PrimaryButton";
import { SecondaryButton } from "../../components/buttons/SecondaryButton";
import { Field, Input, Textarea } from "../meetings/modals/modalShared";

const DRAWER_COLS = [
  dg("Pack Details", [
    { key: "pack_id",      label: "Pack ID" },
    { key: "pack_title",   label: "Title" },
    { key: "committee",    label: "Governance Body" },
    { key: "version",      label: "Version" },
    { key: "approval_status", label: "Status", badge: true },
  ]),
  dg("Meeting", [
    { key: "related_meeting", label: "Meeting ID" },
    { key: "meeting_title",   label: "Meeting Title" },
    { key: "meeting_date",    label: "Meeting Date" },
    { key: "publication_date", label: "Publication Date" },
  ]),
  dg("Content", [
    { key: "document_count",   label: "Documents" },
    { key: "review_completion", label: "Review Completion" },
    { key: "access_policy",    label: "Access Policy" },
    { key: "change_summary",   label: "Change Summary" },
    { key: "review_reason",    label: "Review Feedback" },
  ]),
  dg("Authorship", [
    { key: "created_by", label: "Created By" },
    { key: "created_at", label: "Created At" },
  ]),
];

type ConfirmLifecycleAction =
  | { kind: "submit_pack" | "approve_pack" | "publish_pack" | "archive_pack"; pack: BoardPack; tenantId: string; requestId: string };

type ReasonLifecycleAction =
  | { kind: "return_pack" | "revise_pack"; pack: BoardPack; tenantId: string; requestId: string; text: string; error: string; saving: boolean };

function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  try {
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
  } finally {
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 15_000);
  }
}

export function BoardPacksPage() {
  const reg = useBoardPackRegistry();
  const meetings = useMeetingRegistry();
  const documents = useDocumentRegistry();
  const docVersions = useDocumentVersionRegistry();
  const access = useAccessSnapshot();
  const packLinks = useBoardPackDocumentLinkRegistry();

  const canCreate = access.loaded && (access.is_super_admin || access.effective_permissions.includes("pack_create"));
  const canPublish = access.loaded && (access.is_super_admin || access.effective_permissions.includes("pack_publish"));
  const canDownload = access.loaded && (access.is_super_admin || access.effective_permissions.includes("doc_download"));

  const pending = useRef<{ actorId: string; draft: BoardPack; dispatched: boolean } | null>(null);
  const scopeEpoch = useRef(0);
  useEffect(() => {
    const invalidate = () => { scopeEpoch.current += 1; pending.current = null; };
    window.addEventListener("convay:entity-cache-cleared", invalidate);
    return () => { window.removeEventListener("convay:entity-cache-cleared", invalidate); invalidate(); };
  }, []);

  const [confirmAction, setConfirmAction] = useState<ConfirmLifecycleAction | null>(null);
  const [confirmSaving, setConfirmSaving] = useState(false);
  const [reasonAction, setReasonAction] = useState<ReasonLifecycleAction | null>(null);
  const [docsModalPack, setDocsModalPack] = useState<{ pack: BoardPack; tenantId: string } | null>(null);
  const [selectedDocId, setSelectedDocId] = useState("");
  const [selectedSection, setSelectedSection] = useState("");
  const [docMutating, setDocMutating] = useState(false);
  const [historyModal, setHistoryModal] = useState<{ pack: BoardPack; loading: boolean; error: string; history: BoardPackLifecycleHistory | null } | null>(null);
  const downloadingPackId = useRef<string | null>(null);

  const refreshPackWorkspace = useCallback(async () => {
    await Promise.all([reg.refresh?.(), packLinks.refresh?.()]);
  }, [reg, packLinks]);

  const readPackRevision = useCallback(async (pack: BoardPack): Promise<number> => {
    const localRev = reg.getRevision?.(pack.id);
    if (typeof localRev === "number" && Number.isSafeInteger(localRev) && localRev >= 1) {
      return localRev;
    }
    const tenantId = entityWorkspace(pack);
    if (!tenantId) {
      throw new Error("Board pack revision is missing. Refresh and try again.");
    }
    const fresh = await boardPackLifecycleService.readPack({ tenantId, packId: pack.id });
    return fresh.revision;
  }, [reg]);

  const createDraft = async (values: Record<string, unknown>): Promise<boolean> => {
    if (!canCreate) throw new Error("Board-pack creation permission could not be verified.");
    if (meetings.loading || meetings.error || ((reg.loading || reg.error) && !pending.current)) {
      throw new Error("Board-pack and meeting records must load successfully before saving.");
    }
    const requestedMeetingId = String(values.meeting_id ?? "").trim();
    const matchedMeeting = meetings.items.find(
      (item) => item.meeting_id === requestedMeetingId || item.id === requestedMeetingId,
    );
    const meetingTenant = entityWorkspace(matchedMeeting);
    if (matchedMeeting && meetingTenant) {
      await boardPackLifecycleService.createPack({
        tenantId: meetingTenant,
        meetingId: matchedMeeting.meeting_id ?? matchedMeeting.id,
        packTitle: String(values.pack_title ?? ""),
        changeSummary: String(values.change_summary ?? ""),
        publicationDate: String(values.publication_date ?? ""),
        ackRequired: values.ack_required === true || values.ack_required === "true",
        reviewDeadline: String(values.review_deadline ?? ""),
        confidentiality: String(values.confidentiality ?? "Confidential"),
      });
      await refreshPackWorkspace();
      return true;
    }

    const epoch = scopeEpoch.current;
    const assertCurrent = () => {
      const current = readAccessSnapshot();
      if (scopeEpoch.current !== epoch || !current.loaded || current.error ||
          !(current.is_super_admin || current.effective_permissions.includes("pack_create"))) {
        throw new Error("Board-pack authority changed. Reopen the page before saving.");
      }
    };
    assertCurrent();
    const actor = await convayAuth.restore();
    assertCurrent();
    if (!actor) throw new Error("Session expired. Sign in again.");
    const list = async () => {
      assertCurrent();
      const result = await convayAuth.registry<BoardPack>("bms.boardpacks", "list");
      assertCurrent();
      return result.records.map(row => row.payload);
    };
    let attempt = pending.current;
    if (attempt) {
      if (attempt.actorId !== actor.user_id) throw new Error("Board-pack save belongs to a different account. Reopen the page.");
      assertSameBoardPackDraftIntent(values, attempt.draft, meetings.items);
    } else {
      const existing = await list();
      attempt = {
        actorId: actor.user_id,
        draft: assembleBoardPackDraft(values, meetings.items, existing, globalThis.crypto.randomUUID(),
          actor.display_name || actor.username || actor.user_id, new Date()),
        dispatched: false,
      };
    }
    const currentAttempt = attempt;
    await persistBoardPackDraft(currentAttempt.draft, {
      list, assertCurrent, create: async draft => (await reg.add(draft)) === true,
    }, currentAttempt.dispatched, () => {
      currentAttempt.dispatched = true;
      pending.current = currentAttempt;
    });
    assertCurrent();
    pending.current = null;
    try { await reg.refresh?.(); }
    catch { toast.warning("Board-pack draft saved. Refresh the list to see the latest records."); }
    assertCurrent();
    return true;
  };

  const updateDraft = async (id: string, values: Record<string, unknown>): Promise<boolean> => {
    if (!canCreate) throw new Error("Board-pack editing permission could not be verified.");
    const existing = reg.getById(id);
    if (!existing) throw new Error("Board pack was not found. Refresh and retry.");
    const rawPatch = assembleBoardPackDraftUpdate(values, existing, meetings.items);
    const patch = entityWorkspace(existing)
      ? (() => {
          const {
            meeting_id: _mid,
            related_meeting: _rel,
            version: _ver,
            meeting_title: _mt,
            committee: _com,
            meeting_date: _md,
            ...editable
          } = rawPatch as Record<string, unknown>;
          return editable as Partial<BoardPack>;
        })()
      : rawPatch;
    const ack = await reg.update(id, patch);
    if (ack !== true) throw new Error("Board-pack changes were not confirmed by SQL.");
    return true;
  };

  const handleConfirmLifecycle = useCallback(async () => {
    if (!confirmAction || confirmSaving) return;
    setConfirmSaving(true);
    try {
      const { kind, pack, tenantId, requestId } = confirmAction;
      const expectedRevision = await readPackRevision(pack);
      if (kind === "submit_pack") {
        await boardPackLifecycleService.submitPack({ tenantId, packId: pack.id, expectedRevision, requestId });
        toast.success("Board pack submitted for approval.");
      } else if (kind === "approve_pack") {
        await boardPackLifecycleService.approvePack({ tenantId, packId: pack.id, expectedRevision, requestId });
        toast.success("Board pack approved.");
      } else if (kind === "publish_pack") {
        await boardPackLifecycleService.publishPack({ tenantId, packId: pack.id, expectedRevision, requestId });
        toast.success("Board pack published and frozen.");
      } else {
        await boardPackLifecycleService.archivePack({ tenantId, packId: pack.id, expectedRevision, requestId });
        toast.success("Board pack archived.");
      }
      setConfirmAction(null);
      await refreshPackWorkspace();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Board pack action failed.");
    } finally {
      setConfirmSaving(false);
    }
  }, [confirmAction, confirmSaving, readPackRevision, refreshPackWorkspace]);

  const handleSubmitReasonLifecycle = useCallback(async () => {
    if (!reasonAction || reasonAction.saving) return;
    const trimmed = reasonAction.text.trim();
    if (!trimmed) {
      setReasonAction((prev) => prev ? { ...prev, error: "Please enter a required reason or summary." } : prev);
      return;
    }
    setReasonAction((prev) => prev ? { ...prev, saving: true, error: "" } : prev);
    try {
      const expectedRevision = await readPackRevision(reasonAction.pack);
      if (reasonAction.kind === "return_pack") {
        await boardPackLifecycleService.returnPack({
          tenantId: reasonAction.tenantId,
          packId: reasonAction.pack.id,
          expectedRevision,
          reason: trimmed,
          requestId: reasonAction.requestId,
        });
        toast.success("Board pack returned to Draft.");
      } else {
        const created = await boardPackLifecycleService.revisePack({
          tenantId: reasonAction.tenantId,
          packId: reasonAction.pack.id,
          expectedRevision,
          changeSummary: trimmed,
          requestId: reasonAction.requestId,
        });
        toast.success(`New draft revision ${created.version} created.`);
      }
      setReasonAction(null);
      await refreshPackWorkspace();
    } catch (error) {
      setReasonAction((prev) =>
        prev ? { ...prev, saving: false, error: error instanceof Error ? error.message : "Operation failed." } : prev,
      );
    }
  }, [reasonAction, readPackRevision, refreshPackWorkspace]);

  const handleDownloadPack = useCallback(async (pack: BoardPack, tenantId: string) => {
    if (downloadingPackId.current) return;
    if (!canDownload) {
      toast.error("You do not have permission (doc_download) to download board packs.");
      return;
    }
    downloadingPackId.current = pack.id;
    try {
      const download = await prepareAuthorizedBoardPackDownload(
        pack.id,
        createScopedBoardPackDownloadGateway(tenantId),
      );
      triggerBlobDownload(download.archive, download.fileName);
      toast.success(`Board pack downloaded (audit receipt ${download.receiptId.slice(0, 8)}…).`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to download board pack.");
    } finally {
      downloadingPackId.current = null;
    }
  }, [canDownload]);

  const handleOpenHistory = useCallback(async (pack: BoardPack, tenantId: string) => {
    setHistoryModal({ pack, loading: true, error: "", history: null });
    try {
      const history = await boardPackLifecycleService.readHistory({ tenantId, packId: pack.id });
      setHistoryModal({ pack, loading: false, error: "", history });
    } catch (error) {
      setHistoryModal({
        pack,
        loading: false,
        error: error instanceof Error ? error.message : "Unable to load pack version history.",
        history: null,
      });
    }
  }, []);

  const handleCustomAction = useCallback(async (actionId: string, row: TableRow) => {
    const pack = reg.getById(String(row.id ?? "")) ?? (row as BoardPack);
    const tenantId = entityWorkspace(pack);
    if (!tenantId) {
      toast.error("Scoped server lifecycle actions are only available on company-scoped board packs.");
      return;
    }

    if (actionId === "submit_pack" || actionId === "approve_pack" || actionId === "publish_pack" || actionId === "archive_pack") {
      setConfirmAction({ kind: actionId, pack, tenantId, requestId: crypto.randomUUID() });
      return;
    }
    if (actionId === "return_pack" || actionId === "revise_pack") {
      setReasonAction({
        kind: actionId,
        pack,
        tenantId,
        requestId: crypto.randomUUID(),
        text: "",
        error: "",
        saving: false,
      });
      return;
    }
    if (actionId === "manage_pack_docs") {
      setSelectedDocId("");
      setSelectedSection("");
      setDocsModalPack({ pack, tenantId });
      return;
    }
    if (actionId === "pack_history") {
      await handleOpenHistory(pack, tenantId);
      return;
    }
    if (actionId === "download") {
      await handleDownloadPack(pack, tenantId);
    }
  }, [reg, handleOpenHistory, handleDownloadPack]);

  const rows = useMemo(() => reg.items.map(pack => {
    const enriched = {
      ...pack,
      document_count: activeBoardPackDocumentCount(pack, packLinks.items),
    };
    const ws = entityWorkspace(pack);
    return ws !== undefined ? bindEntityWorkspace(enriched, ws) : enriched;
  }), [reg.items, packLinks.items]);

  const kpis: KpiDef[] = [
    { label: "Total Packs",      value: String(rows.length),                                              tone: "primary"  },
    { label: "Published",        value: String(rows.filter(r => r.approval_status === "Published").length),   tone: "success"  },
    { label: "Pending Approval", value: String(rows.filter(r => r.approval_status === "Pending Approval").length), tone: "warning" },
    { label: "Draft",            value: String(rows.filter(r => r.approval_status === "Draft").length),       tone: "neutral"  },
  ];

  const cfg: PageCfg = {
    title:   "Board Packs",
    desc:    "Manage board packs — compile, review, approve and publish document bundles for governance meetings.",
    cols: [
      fc("pack_id",          "Pack ID"),
      fc("pack_title",       "Title"),
      fc("committee",        "Governance Body"),
      fc("version",          "Version"),
      fc("document_count",   "Documents"),
      fc("review_completion","Review"),
      fc("publication_date", "Published"),
      BADGE("approval_status", "Status"),
    ],
    mobileCardMapping: {
      primary:    "pack_title",
      identifier: "pack_id",
      meta:       ["committee", "version", "document_count"],
      status:     "approval_status",
      date:       "publication_date",
    },
    filters:    BASE_FILTERS,
    actions:    ROW_VIEW,
    drawerTitle: "Board Pack Details",
    drawerCols:  DRAWER_COLS,
    drawerActions: [
      { id: "edit",    label: "Edit Pack",      icon: Pencil,  color: "#3b82f6" },
      // DC-25: retain approved actions, but never offer an unimplemented
      // publication/download/archive as if SQL and audit had confirmed it.
      // Re-enable only with authenticated server handlers and actor tests.
      { id: "publish", label: "Publish",         icon: Upload,  color: "#22c55e",
        enabled: false, disabledReason: "Publishing requires server approval, an immutable frozen manifest and an audit trail." },
      { id: "download",label: "Download Pack",   icon: Download,color: "#6b7280",
        enabled: false, disabledReason: "An authorized published manifest, original versions and server audit receipt are not connected yet." },
      { id: "archive", label: "Archive",         icon: Archive, color: "#ef4444",
        enabled: false, disabledReason: "Archiving requires a server-confirmed lifecycle transition and audit record." },
    ],
    rows,
    // Read-only pack listing must not depend on separate meeting permissions.
    dataLoading: Boolean(reg.loading),
    dataError: reg.error,
    onDataRetry: async () => { await Promise.all([reg.refresh?.(), meetings.refresh?.()]); },
    onCustomAction: handleCustomAction,
    kpis,
    formFields: BOARD_PACK_FORM_FIELDS,
    onRowCreate: createDraft,
    onRowUpdate: updateDraft,
    drawerBodyRenderer: (row, openCustomAction) => {
      const pack = reg.getById(String(row.id ?? "")) ?? (row as BoardPack);
      const tenantId = entityWorkspace(pack);
      const activeLinks = packLinks.items.filter(
        (link) => (link.board_pack_id === pack.id || link.board_pack_id === pack.pack_id) && link.link_status === "active",
      );
      return (
        <div className="space-y-3 mt-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-semibold text-[var(--foreground)]">Pack Documents ({activeLinks.length})</h4>
              <p className="text-xs text-[var(--muted-foreground)]">
                {tenantId ? "Company-scoped immutable version pins" : "Legacy board-pack links"}
              </p>
            </div>
            {tenantId && pack.approval_status === "Draft" && canCreate && (
              <Button variant="secondary" size="sm" leadingIcon={FolderPlus} onClick={() => openCustomAction("manage_pack_docs")}>
                Manage Documents
              </Button>
            )}
          </div>
          {activeLinks.length === 0 ? (
            <p className="text-xs text-[var(--muted-foreground)]">No active documents linked to this board pack yet.</p>
          ) : (
            <ul className="space-y-1.5 text-xs">
              {activeLinks.map((link, index) => (
                <li key={link.id} className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2">
                  <span className="font-medium text-[var(--foreground)]">
                    {index + 1}. {link.document_name || link.document_id}
                  </span>
                  <span className="text-[var(--muted-foreground)] font-mono">
                    {link.section ? `${link.section} · ` : ""}v{link.linked_version_id}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      );
    },
    drawerActionsResolver: row => {
      const pack = reg.getById(String(row.id ?? "")) ?? (row as BoardPack);
      const isScoped = Boolean(entityWorkspace(pack));
      const status = String(row.approval_status ?? "").trim();
      const docCount = Number(row.document_count ?? 0);

      if (!isScoped) {
        return [
          { id: "edit", label: "Edit Pack", icon: Pencil, color: "#3b82f6",
            enabled: status === "Draft",
            disabledReason: status === "Draft" ? undefined : "Only server-confirmed draft packs may be edited." },
          { id: "publish", label: "Publish", icon: Upload, color: "#22c55e", enabled: false,
            disabledReason: "Publishing requires server approval, an immutable frozen manifest and an audit trail." },
          { id: "download", label: "Download Pack", icon: Download, color: "#6b7280", enabled: false,
            disabledReason: "An authorized published manifest, original versions and server audit receipt are not connected yet." },
          { id: "archive", label: "Archive", icon: Archive, color: "#ef4444", enabled: false,
            disabledReason: "Archiving requires a server-confirmed lifecycle transition and audit record." },
        ];
      }

      const actions: RowAction[] = [
        {
          id: "edit",
          label: "Edit Pack",
          icon: Pencil,
          color: "#3b82f6",
          enabled: status === "Draft" && canCreate,
          disabledReason: status !== "Draft" ? "Only Draft packs can be edited." : !canCreate ? "Requires pack_create permission." : undefined,
        },
        {
          id: "manage_pack_docs",
          label: "Manage Documents",
          icon: FolderPlus,
          color: "#6366f1",
          enabled: status === "Draft" && canCreate,
          disabledReason: status !== "Draft" ? "Only Draft pack documents can change." : !canCreate ? "Requires pack_create permission." : undefined,
        },
        {
          id: "submit_pack",
          label: "Submit for Approval",
          icon: Upload,
          color: "#2563eb",
          enabled: status === "Draft" && canCreate && docCount > 0,
          disabledReason: status !== "Draft"
            ? "Only Draft packs can be submitted."
            : docCount <= 0
              ? "Add at least one document before submitting."
              : !canCreate
                ? "Requires pack_create permission."
                : undefined,
        },
        {
          id: "approve_pack",
          label: "Approve Pack",
          icon: CheckCircle2,
          color: "#16a34a",
          enabled: status === "Pending Approval" && canPublish,
          disabledReason: status !== "Pending Approval"
            ? "Pack must be Pending Approval."
            : !canPublish
              ? "Requires pack_publish permission."
              : undefined,
        },
        {
          id: "return_pack",
          label: "Return to Draft",
          icon: RotateCcw,
          color: "#d97706",
          enabled: status === "Pending Approval" && canPublish,
          disabledReason: status !== "Pending Approval"
            ? "Pack must be Pending Approval."
            : !canPublish
              ? "Requires pack_publish permission."
              : undefined,
        },
        {
          id: "publish_pack",
          label: "Publish",
          icon: Upload,
          color: "#22c55e",
          enabled: status === "Approved" && canPublish,
          disabledReason: status !== "Approved"
            ? "Pack must be Approved before publishing."
            : !canPublish
              ? "Requires pack_publish permission."
              : undefined,
        },
        {
          id: "revise_pack",
          label: "Create Revision",
          icon: FilePlus2,
          color: "#7c3aed",
          enabled: (status === "Published" || status === "Archived") && canCreate,
          disabledReason: status !== "Published" && status !== "Archived"
            ? "Only Published or Archived packs can be revised."
            : !canCreate
              ? "Requires pack_create permission."
              : undefined,
        },
        {
          id: "download",
          label: "Download Pack",
          icon: Download,
          color: "#0284c7",
          enabled: status === "Published" && canDownload,
          disabledReason: status !== "Published"
            ? "Only Published board packs can be downloaded."
            : !canDownload
              ? "Requires doc_download permission."
              : undefined,
        },
        {
          id: "pack_history",
          label: "Version History",
          icon: History,
          color: "#6b7280",
          enabled: true,
        },
        {
          id: "archive_pack",
          label: "Archive",
          icon: Archive,
          color: "#ef4444",
          enabled: status === "Published" && canPublish,
          disabledReason: status !== "Published"
            ? "Only Published packs can be archived."
            : !canPublish
              ? "Requires pack_publish permission."
              : undefined,
        },
      ];
      return actions;
    },
    entryBtn: "Create Board Pack",
    searchPlaceholder: "Search board packs",
  };

  const modalDocs = docsModalPack
    ? packLinks.items.filter(
        (l) =>
          (l.board_pack_id === docsModalPack.pack.id || l.board_pack_id === docsModalPack.pack.pack_id) &&
          l.link_status === "active",
      )
    : [];
  const availableDocs = useMemo(() => {
    const linkedDocIds = new Set(modalDocs.map((l) => l.document_id));
    return documents.items
      .filter((doc) => !linkedDocIds.has(doc.doc_id ?? doc.id))
      .map((doc) => {
        const pin = resolveBoardPackVersion(doc, docVersions.items);
        return { doc, pin };
      })
      .filter((entry): entry is { doc: typeof documents.items[number]; pin: NonNullable<ReturnType<typeof resolveBoardPackVersion>> } => Boolean(entry.pin));
  }, [documents.items, docVersions.items, modalDocs]);

  const handleAddDocumentToPack = async () => {
    if (!docsModalPack || docMutating || !selectedDocId) return;
    const match = availableDocs.find((item) => (item.doc.doc_id ?? item.doc.id) === selectedDocId);
    if (!match) {
      toast.error("Select a document with an immutable saved version.");
      return;
    }
    setDocMutating(true);
    try {
      const expectedRevision = await readPackRevision(docsModalPack.pack);
      await boardPackLifecycleService.addDocument({
        tenantId: docsModalPack.tenantId,
        packId: docsModalPack.pack.id,
        expectedRevision,
        documentId: match.doc.doc_id ?? match.doc.id,
        versionId: match.pin.version_id,
        sortOrder: modalDocs.length + 1,
        section: selectedSection,
      });
      await refreshPackWorkspace();
      setSelectedDocId("");
      setSelectedSection("");
      toast.success(`Linked "${match.doc.doc_name}" (v${match.pin.version_number}).`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not link document to board pack.");
    } finally {
      setDocMutating(false);
    }
  };

  const handleRemoveDocumentFromPack = async (linkId: string) => {
    if (!docsModalPack || docMutating) return;
    setDocMutating(true);
    try {
      const expectedRevision = await readPackRevision(docsModalPack.pack);
      await boardPackLifecycleService.removeDocument({
        tenantId: docsModalPack.tenantId,
        packId: docsModalPack.pack.id,
        expectedRevision,
        linkId,
      });
      await refreshPackWorkspace();
      toast.success("Document removed from board pack.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not remove document.");
    } finally {
      setDocMutating(false);
    }
  };

  return (
    <>
      <GenPage cfg={cfg} />
      {confirmAction && (
        <SConfirmModal
          danger={confirmAction.kind === "archive_pack"}
          title={
            confirmAction.kind === "submit_pack"
              ? "Submit Board Pack for Approval"
              : confirmAction.kind === "approve_pack"
                ? "Approve Board Pack"
                : confirmAction.kind === "publish_pack"
                  ? "Publish & Freeze Board Pack"
                  : "Archive Board Pack"
          }
          message={
            confirmAction.kind === "submit_pack"
              ? `Submit "${confirmAction.pack.pack_title}" (${confirmAction.pack.version}) for publication review?`
              : confirmAction.kind === "approve_pack"
                ? `Approve "${confirmAction.pack.pack_title}" (${confirmAction.pack.version}) so it can be published and frozen?`
                : confirmAction.kind === "publish_pack"
                  ? `Publish and freeze "${confirmAction.pack.pack_title}" (${confirmAction.pack.version})? Linked document versions become immutable.`
                  : `Archive published board pack "${confirmAction.pack.pack_title}" (${confirmAction.pack.version})?`
          }
          confirmLabel={
            confirmAction.kind === "submit_pack"
              ? "Submit Pack"
              : confirmAction.kind === "approve_pack"
                ? "Approve Pack"
                : confirmAction.kind === "publish_pack"
                  ? "Publish Pack"
                  : "Archive Pack"
          }
          onConfirm={() => { void handleConfirmLifecycle(); }}
          onClose={() => { if (!confirmSaving) setConfirmAction(null); }}
        />
      )}
      {reasonAction && (
        <AppModal
          open
          size="sm"
          title={reasonAction.kind === "return_pack" ? "Return Board Pack to Draft" : "Create Board Pack Revision"}
          onClose={() => { if (!reasonAction.saving) setReasonAction(null); }}
          footer={
            <>
              <SecondaryButton disabled={reasonAction.saving} onClick={() => setReasonAction(null)}>Cancel</SecondaryButton>
              <PrimaryButton loading={reasonAction.saving} disabled={reasonAction.saving} onClick={() => { void handleSubmitReasonLifecycle(); }}>
                {reasonAction.kind === "return_pack" ? "Return to Draft" : "Create Draft Revision"}
              </PrimaryButton>
            </>
          }
        >
          <div className="space-y-3">
            <Field label={reasonAction.kind === "return_pack" ? "Return Reason *" : "Revision Change Summary *"}>
              <Textarea
                rows={3}
                disabled={reasonAction.saving}
                value={reasonAction.text}
                placeholder={reasonAction.kind === "return_pack" ? "Explain what changes are needed before approval..." : "Summarize what changed in this new version..."}
                onChange={(e) => setReasonAction((prev) => prev ? { ...prev, text: e.target.value, error: "" } : prev)}
              />
            </Field>
            {reasonAction.error && <p role="alert" className="text-xs font-medium text-red-600">{reasonAction.error}</p>}
          </div>
        </AppModal>
      )}
      {docsModalPack && (
        <AppModal
          open
          size="md"
          title={`Manage Documents — ${docsModalPack.pack.pack_title}`}
          icon={<Package size={16} />}
          onClose={() => { if (!docMutating) setDocsModalPack(null); }}
          footer={
            <SecondaryButton disabled={docMutating} onClick={() => setDocsModalPack(null)}>Done</SecondaryButton>
          }
        >
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <Field label="Add Document">
                  <select
                    aria-label="Add Document"
                    className="entry-form__select"
                    disabled={docMutating}
                    value={selectedDocId}
                    onChange={(e) => setSelectedDocId(e.target.value)}
                  >
                    <option value="">Select a document…</option>
                    {availableDocs.map(({ doc, pin }) => (
                      <option key={doc.doc_id ?? doc.id} value={doc.doc_id ?? doc.id}>
                        {doc.doc_name} (v{pin.version_number})
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <Field label="Section">
                <Input
                  disabled={docMutating}
                  value={selectedSection}
                  placeholder="Optional section"
                  onChange={(e) => setSelectedSection(e.target.value)}
                />
              </Field>
            </div>
            <div>
              <PrimaryButton size="sm" loading={docMutating} disabled={docMutating || !selectedDocId} onClick={() => { void handleAddDocumentToPack(); }}>
                Link Document Version
              </PrimaryButton>
            </div>
            <div className="space-y-2 border-t border-[var(--border)] pt-3">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-[var(--muted-foreground)]">
                Linked Documents ({modalDocs.length})
              </h4>
              {modalDocs.length === 0 ? (
                <p className="text-xs text-[var(--muted-foreground)]">No documents linked yet.</p>
              ) : (
                <ul className="space-y-1.5">
                  {modalDocs.map((link) => (
                    <li key={link.id} className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] px-3 py-2 text-xs">
                      <div>
                        <span className="font-medium text-[var(--foreground)]">{link.document_name || link.document_id}</span>
                        <span className="ml-2 text-[var(--muted-foreground)] font-mono">v{link.linked_version_id}</span>
                      </div>
                      <button
                        type="button"
                        disabled={docMutating}
                        aria-label={`Remove ${link.document_name || link.document_id}`}
                        onClick={() => { void handleRemoveDocumentFromPack(link.id); }}
                        className="p-1 text-red-600 hover:bg-red-50 rounded disabled:opacity-50"
                      >
                        <Trash2 size={13} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </AppModal>
      )}
      {historyModal && (
        <AppModal
          open
          size="md"
          title={`Version History — ${historyModal.pack.pack_title}`}
          icon={<History size={16} />}
          onClose={() => setHistoryModal(null)}
          footer={<SecondaryButton onClick={() => setHistoryModal(null)}>Close</SecondaryButton>}
        >
          {historyModal.loading ? (
            <p className="text-sm text-[var(--muted-foreground)]">Loading immutable pack history…</p>
          ) : historyModal.error ? (
            <p role="alert" className="text-sm text-red-600">{historyModal.error}</p>
          ) : !historyModal.history || historyModal.history.versions.length === 0 ? (
            <p className="text-sm text-[var(--muted-foreground)]">No version history recorded.</p>
          ) : (
            <ul className="space-y-2">
              {historyModal.history.versions.map((ver) => {
                const isCurrent = historyModal.history?.currentRecordId === ver.recordId;
                return (
                  <li key={ver.recordId} className="rounded-lg border border-[var(--border)] p-3 text-xs space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[var(--foreground)]">
                        {ver.packId} ({ver.version}) {isCurrent ? "· Current" : ""}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-[var(--surface-raised)] font-medium">{ver.status}</span>
                    </div>
                    {ver.changeSummary && <p className="text-[var(--muted-foreground)]">{ver.changeSummary}</p>}
                  </li>
                );
              })}
            </ul>
          )}
        </AppModal>
      )}
    </>
  );
}
