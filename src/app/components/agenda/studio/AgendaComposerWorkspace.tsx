import React, { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useEditor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Underline from "@tiptap/extension-underline";
import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import {
  Bold,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  CornerDownRight,
  Eye,
  FileText,
  Italic,
  Link2,
  List,
  ListOrdered,
  Paperclip,
  Redo2,
  RefreshCw,
  Send,
  Sparkles,
  Square as StopIcon,
  Trash2,
  Underline as UnderlineIcon,
  Undo2,
  Upload,
  X,
  AlertTriangle,
} from "lucide-react";
import type {
  AgendaDocumentLink,
  AgendaSubmission,
  BoardDocument,
  DocumentVersion,
} from "../../../data/boardMeetingData";
import { AGENDA_CATEGORIES, MEETING_TYPES, PRIORITIES } from "../../../data/boardMeetingData";
import type { BmsUser } from "../../../data/bmsUsers";
import { sanitizeAgendaHtml } from "../../../utils/sanitizeAgendaHtml";
import { resolvePinnedAgendaPreview } from "../agendaAttachmentVersions";
import { agendaDurationInput, agendaDurationPayload, validateAgendaDuration } from "../agendaSchedulingFields";
import { validatePreferredAgendaDate } from "../agendaDecisionContext";
import { Button } from "../../buttons/Button";
import {
  AGENDA_AI_QUICK_ACTIONS,
  AgendaAiTransportError,
  plainTextToSafeParagraphHtml,
  type AgendaAiAction,
  type AgendaAiCapabilityStatus,
  type AgendaAiContextScope,
  type AgendaAiTransport,
} from "./agendaAiAdapter";
import {
  appendHtmlParagraphs,
  isSuggestionContextCurrent,
  normalizeComparableHtml,
  ScopedComposerStateManager,
  type ComposerMode,
  type PendingAiSuggestionBinding,
} from "./agendaComposerStore";
import { AGENDA_STUDIO_COPY, type AgendaUiLocale } from "./agendaLocalization";

export interface ChatTurn {
  id: string;
  role: "user" | "assistant";
  text: string;
  suggestion?: PendingAiSuggestionBinding;
  streaming?: boolean;
  error?: string;
  requestPayload?: {
    action: AgendaAiAction;
    message: string;
    contextScope: AgendaAiContextScope;
  };
}

export interface AgendaComposerWorkspaceProps {
  agendaId: string;
  businessVersion: number;
  selectedItem: AgendaSubmission;
  selectedSerial: string;
  isRootSelected: boolean;
  editable: boolean;
  locale: AgendaUiLocale;
  allOutlineText: string;
  activeUsers: readonly BmsUser[];
  governanceBodyOptions: readonly string[];
  docLinks: readonly AgendaDocumentLink[];
  documents: readonly BoardDocument[];
  versions: readonly DocumentVersion[];
  saving: boolean;
  docBusy: boolean;
  composerManager: ScopedComposerStateManager;
  aiTransport: AgendaAiTransport;
  onDirtyChange: (hasUnsaved: boolean) => void;
  onSaveItemFields: (itemId: string, patch: Record<string, unknown>) => Promise<boolean>;
  onSaveDescription: (itemId: string, sanitizedHtml: string) => Promise<boolean>;
  onUploadDocument: (itemId: string) => void;
  onToggleDocumentLink: (itemId: string, docId: string) => void;
  onUnlinkDocument: (itemId: string, docId: string) => void;
  onPreviewDocument: (itemId: string, docId: string) => void;
}

const PURPOSES = ["For Information", "For Discussion", "For Review", "For Approval", "For Decision"];
const CONFIDENTIAL = ["Public", "Internal", "Confidential", "Restricted"];

export function AgendaComposerWorkspace({
  agendaId,
  businessVersion,
  selectedItem,
  selectedSerial,
  isRootSelected,
  editable,
  locale,
  allOutlineText,
  activeUsers,
  governanceBodyOptions,
  docLinks,
  documents,
  versions,
  saving,
  docBusy,
  composerManager,
  aiTransport,
  onDirtyChange,
  onSaveItemFields,
  onSaveDescription,
  onUploadDocument,
  onToggleDocumentLink,
  onUnlinkDocument,
  onPreviewDocument,
}: AgendaComposerWorkspaceProps) {
  const copy = AGENDA_STUDIO_COPY[locale].builder;

  // ── Mode & Composer Draft Scoped State ──────────────────────────────────────
  const [mode, setMode] = useState<ComposerMode>("write");
  const [writeHtml, setWriteHtml] = useState<string>(() =>
    composerManager.getDraft(
      { agendaId, versionNumber: businessVersion, itemId: selectedItem.id, mode: "write" },
      selectedItem.description ?? "",
    ),
  );
  const [aiPrompt, setAiPrompt] = useState<string>(() =>
    composerManager.getDraft(
      { agendaId, versionNumber: businessVersion, itemId: selectedItem.id, mode: "ai" },
      "",
    ),
  );
  const [, setUndoRevision] = useState(0);

  // Sync draft state whenever active item/version/agenda changes without losing unsent text
  useEffect(() => {
    const w = composerManager.getDraft(
      { agendaId, versionNumber: businessVersion, itemId: selectedItem.id, mode: "write" },
      selectedItem.description ?? "",
    );
    const a = composerManager.getDraft(
      { agendaId, versionNumber: businessVersion, itemId: selectedItem.id, mode: "ai" },
      "",
    );
    setWriteHtml(w);
    setAiPrompt(a);
  }, [agendaId, businessVersion, selectedItem.id, selectedItem.description, composerManager]);

  const hasUnsavedWrite =
    normalizeComparableHtml(writeHtml) !== normalizeComparableHtml(selectedItem.description ?? "");

  useEffect(() => {
    onDirtyChange(hasUnsavedWrite);
  }, [hasUnsavedWrite, onDirtyChange]);

  // ── TipTap Rich Editor for Write Mode ───────────────────────────────────────
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  const [linkUrlInput, setLinkUrlInput] = useState("");
  const lastLoadedItemRef = useRef<string>(`${agendaId}:${businessVersion}:${selectedItem.id}`);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ link: false, underline: false }),
      Underline,
      Link.configure({ openOnClick: false }),
      Placeholder.configure({ placeholder: copy.writePlaceholder }),
    ],
    editable,
    content: writeHtml || "",
    onUpdate: ({ editor: ed }) => {
      const nextHtml = ed.getHTML();
      setWriteHtml(nextHtml);
      composerManager.setDraft(
        { agendaId, versionNumber: businessVersion, itemId: selectedItem.id, mode: "write" },
        nextHtml,
      );
    },
  });

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(editable);
  }, [editor, editable]);

  useEffect(() => {
    if (!editor) return;
    const key = `${agendaId}:${businessVersion}:${selectedItem.id}`;
    if (lastLoadedItemRef.current !== key || editor.getHTML() !== writeHtml) {
      lastLoadedItemRef.current = key;
      editor.commands.setContent(writeHtml || "");
    }
  }, [editor, agendaId, businessVersion, selectedItem.id, writeHtml]);

  useEffect(() => () => { editor?.destroy(); }, [editor]);

  // ── Top Context Fields & Attachments ────────────────────────────────────────
  const [titleInput, setTitleInput] = useState(selectedItem.agenda_title ?? "");
  const [fieldsExpanded, setFieldsExpanded] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [docSearch, setDocSearch] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const itemRec = selectedItem as unknown as Record<string, string>;
  const [metaDraft, setMetaDraft] = useState({
    agenda_reference: selectedItem.agenda_reference ?? "",
    committee: selectedItem.committee ?? "",
    meeting_type: selectedItem.meeting_type ?? "",
    agenda_category: selectedItem.agenda_category ?? "Governance",
    submitting_division: selectedItem.submitting_division ?? "",
    submitted_by: selectedItem.submitted_by ?? "",
    owner_user_id: selectedItem.owner_user_id ?? "",
    presenter_user_id: itemRec.presenter_user_id ?? "",
    purpose: selectedItem.purpose ?? "For Information",
    priority: selectedItem.priority || "Normal",
    confidentiality: selectedItem.confidentiality ?? "Internal",
    voting_required: selectedItem.voting_required || "No",
    duration_mins: agendaDurationInput(selectedItem.estimated_duration),
    preferred_meeting_date: selectedItem.preferred_meeting_date ?? "",
    proposed_decision: selectedItem.proposed_decision ?? "",
    financial_impact: selectedItem.financial_impact ?? "",
  });

  useEffect(() => {
    const r = selectedItem as unknown as Record<string, string>;
    setTitleInput(selectedItem.agenda_title ?? "");
    setFieldErrors({});
    setMetaDraft({
      agenda_reference: selectedItem.agenda_reference ?? "",
      committee: selectedItem.committee ?? "",
      meeting_type: selectedItem.meeting_type ?? "",
      agenda_category: selectedItem.agenda_category ?? "Governance",
      submitting_division: selectedItem.submitting_division ?? "",
      submitted_by: selectedItem.submitted_by ?? "",
      owner_user_id: selectedItem.owner_user_id ?? "",
      presenter_user_id: r.presenter_user_id ?? "",
      purpose: selectedItem.purpose ?? "For Information",
      priority: selectedItem.priority || "Normal",
      confidentiality: selectedItem.confidentiality ?? "Internal",
      voting_required: selectedItem.voting_required || "No",
      duration_mins: agendaDurationInput(selectedItem.estimated_duration),
      preferred_meeting_date: selectedItem.preferred_meeting_date ?? "",
      proposed_decision: selectedItem.proposed_decision ?? "",
      financial_impact: selectedItem.financial_impact ?? "",
    });
  }, [selectedItem]);

  const itemLinks = useMemo(
    () => docLinks.filter((l) => l.agenda_id === selectedItem.id),
    [docLinks, selectedItem.id],
  );
  const linkedDocIds = useMemo(() => itemLinks.map((l) => l.document_id), [itemLinks]);

  const handleSaveTitle = async () => {
    if (!editable) return;
    const trimmed = titleInput.trim();
    if (!trimmed) {
      toast.error("Title is required.");
      setTitleInput(selectedItem.agenda_title ?? "");
      return;
    }
    if (trimmed !== (selectedItem.agenda_title ?? "")) {
      await onSaveItemFields(selectedItem.id, { agenda_title: trimmed });
    }
  };

  const handleSaveMetadata = async () => {
    if (!editable) return;
    const errs: Record<string, string> = {};
    const durErr = validateAgendaDuration(metaDraft.duration_mins, !isRootSelected);
    if (durErr) errs.duration_mins = durErr;
    const dateErr = validatePreferredAgendaDate(metaDraft.preferred_meeting_date);
    if (dateErr) errs.preferred_meeting_date = dateErr;
    if (!metaDraft.purpose) errs.purpose = "Purpose is required.";
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      return;
    }

    const patch: Record<string, unknown> = {
      purpose: metaDraft.purpose,
      presenter_user_id: metaDraft.presenter_user_id,
      priority: metaDraft.priority,
      voting_required: metaDraft.voting_required,
      estimated_duration: agendaDurationPayload(metaDraft.duration_mins),
      preferred_meeting_date: metaDraft.preferred_meeting_date,
      proposed_decision: metaDraft.proposed_decision.trim(),
      financial_impact: metaDraft.financial_impact.trim(),
    };
    if (isRootSelected) {
      Object.assign(patch, {
        agenda_reference: metaDraft.agenda_reference.trim() || selectedItem.agenda_id,
        committee: metaDraft.committee,
        meeting_type: metaDraft.meeting_type,
        agenda_category: metaDraft.agenda_category,
        submitting_division: metaDraft.submitting_division.trim(),
        owner_user_id: metaDraft.owner_user_id,
        confidentiality: metaDraft.confidentiality,
      });
    }
    const ok = await onSaveItemFields(selectedItem.id, patch);
    if (ok) {
      toast.success("Item metadata saved.");
      setFieldErrors({});
    }
  };

  const handleSaveWriteDescription = async () => {
    if (!editable) return;
    const sanitized = sanitizeAgendaHtml(writeHtml);
    const prevHtml = selectedItem.description ?? "";
    if (normalizeComparableHtml(prevHtml) !== normalizeComparableHtml(sanitized)) {
      composerManager.pushUndoSnapshot(agendaId, businessVersion, selectedItem.id, prevHtml);
      setUndoRevision((r) => r + 1);
    }
    const ok = await onSaveDescription(selectedItem.id, sanitized);
    if (ok) {
      composerManager.setDraft(
        { agendaId, versionNumber: businessVersion, itemId: selectedItem.id, mode: "write" },
        sanitized,
      );
      setWriteHtml(sanitized);
    }
  };

  const handleUndoDescription = async () => {
    if (!editable) return;
    const prev = composerManager.popUndoSnapshot(agendaId, businessVersion, selectedItem.id);
    if (prev === undefined) return;
    setUndoRevision((r) => r + 1);
    composerManager.setDraft(
      { agendaId, versionNumber: businessVersion, itemId: selectedItem.id, mode: "write" },
      prev,
    );
    setWriteHtml(prev);
    editor?.commands.setContent(prev || "");
    await onSaveDescription(selectedItem.id, prev);
    toast.info("Reverted previous description edit.");
  };

  // ── AI Chat State & Capabilities ────────────────────────────────────────────
  const [aiCap, setAiCap] = useState<AgendaAiCapabilityStatus>({
    available: false,
    models: [],
    attachmentAnalysisEnabled: false,
  });
  const [aiCapLoaded, setAiCapLoaded] = useState(false);
  const [selectedModel, setSelectedModel] = useState<string>("");
  const [contextScope, setContextScope] = useState<AgendaAiContextScope>("current_item");
  const [threadsByKey, setThreadsByKey] = useState<Record<string, ChatTurn[]>>({});
  const [streaming, setStreaming] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const chatBottomRef = useRef<HTMLDivElement>(null);

  const threadKey = `${agendaId}::v${businessVersion}::${selectedItem.id}`;
  const messages = threadsByKey[threadKey] ?? [];

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    void aiTransport.getCapabilities(controller.signal).then((cap) => {
      if (!active) return;
      setAiCap(cap);
      setAiCapLoaded(true);
      const def = cap.models.find((m) => m.isDefault) ?? cap.models[0];
      if (def) setSelectedModel(`${def.provider}:${def.model}`);
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [aiTransport]);

  useEffect(() => {
    if (chatBottomRef.current && typeof chatBottomRef.current.scrollIntoView === "function") {
      chatBottomRef.current.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  }, [messages.length, streaming]);

  const sendAiPrompt = async (action: AgendaAiAction, messageText: string) => {
    const cleanMsg = messageText.trim();
    if (!cleanMsg || streaming) return;
    if (!aiCap.available || aiCap.models.length === 0) {
      toast.error(aiCap.reason || "Live AI assistant backend is not configured.");
      return;
    }

    const [provRaw, modelRaw] = (selectedModel || "").split(":");
    const chosenModel =
      aiCap.models.find((m) => m.provider === provRaw && m.model === modelRaw) ?? aiCap.models[0];

    const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const targetKey = threadKey;
    const userTurn: ChatTurn = {
      id: `${requestId}-u`,
      role: "user",
      text: cleanMsg,
    };
    const assistantTurnId = `${requestId}-a`;
    const initialAssistantTurn: ChatTurn = {
      id: assistantTurnId,
      role: "assistant",
      text: "",
      streaming: true,
      requestPayload: { action, message: cleanMsg, contextScope },
    };

    setThreadsByKey((prev) => ({
      ...prev,
      [targetKey]: [...(prev[targetKey] ?? []), userTurn, initialAssistantTurn],
    }));
    setAiPrompt("");
    composerManager.setDraft(
      { agendaId, versionNumber: businessVersion, itemId: selectedItem.id, mode: "ai" },
      "",
    );

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setStreaming(true);

    try {
      const response = await aiTransport.generate(
        {
          requestId,
          agendaId,
          versionNumber: businessVersion,
          itemId: selectedItem.id,
          action,
          message: cleanMsg,
          contextScope,
          provider: chosenModel.provider,
          model: chosenModel.model,
          itemContext: {
            title: selectedItem.agenda_title ?? "",
            serial: selectedSerial,
            purpose: selectedItem.purpose,
            priority: selectedItem.priority,
            confidentiality: selectedItem.confidentiality,
            proposedDecision: selectedItem.proposed_decision,
            financialImpact: selectedItem.financial_impact,
            currentDescription: writeHtml,
            fullAgendaOutlineText: contextScope === "full_agenda" ? allOutlineText : undefined,
            authorizedAttachmentIds:
              contextScope === "attachments_authorized" && aiCap.attachmentAnalysisEnabled
                ? linkedDocIds
                : undefined,
          },
        },
        {
          signal: controller.signal,
          onChunk: (chunk) => {
            if (!chunk.deltaText) return;
            setThreadsByKey((prev) => ({
              ...prev,
              [targetKey]: (prev[targetKey] ?? []).map((t) =>
                t.id === assistantTurnId ? { ...t, text: t.text + chunk.deltaText } : t,
              ),
            }));
          },
        },
      );

      const safeHtml = sanitizeAgendaHtml(
        response.html || plainTextToSafeParagraphHtml(response.text),
      );
      const binding: PendingAiSuggestionBinding = {
        id: requestId,
        agendaId,
        versionNumber: businessVersion,
        itemId: selectedItem.id,
        action,
        modelId: `${response.provider}:${response.model}`,
        contentHtml: safeHtml,
        contentText: response.text,
        createdAt: new Date().toISOString(),
        status: "ready",
      };

      setThreadsByKey((prev) => ({
        ...prev,
        [targetKey]: (prev[targetKey] ?? []).map((t) =>
          t.id === assistantTurnId
            ? { ...t, text: response.text, streaming: false, suggestion: binding }
            : t,
        ),
      }));
    } catch (error) {
      const errMsg =
        error instanceof AgendaAiTransportError
          ? error.message
          : error instanceof Error
            ? error.message
            : "AI request failed.";
      // Preserve prompt on failure so user does not lose their query
      setAiPrompt(cleanMsg);
      composerManager.setDraft(
        { agendaId, versionNumber: businessVersion, itemId: selectedItem.id, mode: "ai" },
        cleanMsg,
      );
      setThreadsByKey((prev) => ({
        ...prev,
        [targetKey]: (prev[targetKey] ?? []).map((t) =>
          t.id === assistantTurnId ? { ...t, streaming: false, error: errMsg } : t,
        ),
      }));
    } finally {
      if (abortControllerRef.current === controller) abortControllerRef.current = null;
      setStreaming(false);
    }
  };

  const handleApplySuggestion = async (turn: ChatTurn, behavior: "replace" | "insert") => {
    const sug = turn.suggestion;
    if (!sug || !editable) return;
    if (
      !isSuggestionContextCurrent(sug, {
        agendaId,
        versionNumber: businessVersion,
        itemId: selectedItem.id,
      })
    ) {
      toast.error("Context changed — return to the original item & version before applying this suggestion.");
      return;
    }

    const prevHtml = selectedItem.description ?? "";
    const nextHtml =
      behavior === "replace"
        ? sug.contentHtml
        : appendHtmlParagraphs(writeHtml || prevHtml, sug.contentHtml);
    const sanitized = sanitizeAgendaHtml(nextHtml);

    composerManager.pushUndoSnapshot(agendaId, businessVersion, selectedItem.id, prevHtml);
    setUndoRevision((r) => r + 1);
    const ok = await onSaveDescription(selectedItem.id, sanitized);
    if (!ok) return;

    composerManager.setDraft(
      { agendaId, versionNumber: businessVersion, itemId: selectedItem.id, mode: "write" },
      sanitized,
    );
    setWriteHtml(sanitized);
    editor?.commands.setContent(sanitized || "");

    setThreadsByKey((prev) => ({
      ...prev,
      [threadKey]: (prev[threadKey] ?? []).map((t) =>
        t.id === turn.id && t.suggestion
          ? {
              ...t,
              suggestion: {
                ...t.suggestion,
                status: behavior === "replace" ? "applied" : "inserted",
              },
            }
          : t,
      ),
    }));
    toast.success(behavior === "replace" ? "Suggestion applied to description." : "Suggestion inserted.");
  };

  const handleDiscardSuggestion = (turnId: string) => {
    setThreadsByKey((prev) => ({
      ...prev,
      [threadKey]: (prev[threadKey] ?? []).map((t) =>
        t.id === turnId && t.suggestion
          ? { ...t, suggestion: { ...t.suggestion, status: "discarded" } }
          : t,
      ),
    }));
  };

  const uLabel = (id: string) => activeUsers.find((u) => u.id === id)?.name ?? "— Select User —";
  const uId = (name: string) =>
    !name || name.startsWith("—") ? "" : activeUsers.find((u) => u.name === name)?.id ?? "";
  const userNameOpts = ["— Select User —", ...activeUsers.map((u) => u.name)];
  const bodyOpts = [
    "— Select Governance Body —",
    ...new Set([...governanceBodyOptions, ...(metaDraft.committee ? [metaDraft.committee] : [])]),
  ];

  const availableDocs = documents.filter(
    (d) =>
      d.approval_status !== "Archived" &&
      (!docSearch.trim() ||
        (d.doc_name ?? d.file_name ?? "").toLowerCase().includes(docSearch.toLowerCase())),
  );

  const canUndo = composerManager.canUndo(agendaId, businessVersion, selectedItem.id);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0, background: "var(--color-surface)" }}>
      {/* ── Top Compact Context Header (NO separate description textarea!) ── */}
      <div
        style={{
          padding: "10px 14px",
          borderBottom: "1px solid var(--color-border)",
          background: "var(--color-surface)",
          flexShrink: 0,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
          <span
            style={{
              fontSize: "0.72rem",
              fontWeight: 700,
              fontVariantNumeric: "tabular-nums",
              color: "var(--color-primary)",
              padding: "2px 6px",
              borderRadius: 4,
              background: "var(--color-surface-selected)",
            }}
          >
            {isRootSelected ? "ROOT" : selectedSerial}
          </span>
          <input
            aria-label="Selected item title"
            value={titleInput}
            readOnly={!editable}
            onChange={(e) => setTitleInput(e.target.value)}
            onBlur={() => void handleSaveTitle()}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                (e.currentTarget as HTMLInputElement).blur();
              }
            }}
            style={{
              flex: 1,
              minWidth: 0,
              border: "1px solid transparent",
              borderRadius: 6,
              padding: "3px 6px",
              fontSize: "0.9rem",
              fontWeight: 700,
              background: "transparent",
              color: "var(--color-text-primary)",
            }}
          />
        </div>

        {/* Attachments Compact Bar */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", fontSize: "0.75rem", color: "var(--color-text-secondary)" }}>
            <Paperclip size={12} aria-hidden="true" />
            <span>
              Attachments ({itemLinks.length})
            </span>
            {editable && (
              <>
                <button
                  type="button"
                  onClick={() => onUploadDocument(selectedItem.id)}
                  disabled={saving || docBusy}
                  style={smallActionBtnStyle}
                >
                  <Upload size={11} /> Upload
                </button>
                <button
                  type="button"
                  onClick={() => setPickerOpen((o) => !o)}
                  disabled={saving || docBusy}
                  style={smallActionBtnStyle}
                >
                  <BookOpen size={11} /> Library
                </button>
              </>
            )}
          </div>

          <button
            type="button"
            onClick={() => setFieldsExpanded((f) => !f)}
            aria-expanded={fieldsExpanded}
            style={{
              border: "none",
              background: "transparent",
              color: "var(--color-primary)",
              fontSize: "0.75rem",
              fontWeight: 600,
              cursor: "pointer",
              display: "inline-flex",
              alignItems: "center",
              gap: 3,
              padding: "2px 4px",
            }}
          >
            {fieldsExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <span>Governance Fields</span>
          </button>
        </div>

        {itemLinks.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
            {itemLinks.map((link) => {
              const doc = documents.find((d) => d.id === link.document_id || d.doc_id === link.document_id);
              const pinned = doc && link.document_version_id ? resolvePinnedAgendaPreview(doc, link.document_version_id, versions) : undefined;
              return (
                <span
                  key={link.id}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                    padding: "2px 7px",
                    borderRadius: 5,
                    border: "1px solid var(--color-border)",
                    background: "var(--color-surface-secondary)",
                    fontSize: "0.72rem",
                    color: "var(--color-text-primary)",
                  }}
                >
                  <FileText size={11} />
                  <span>{doc?.doc_name ?? doc?.file_name ?? link.document_id}</span>
                  <span style={{ opacity: 0.7 }}>{pinned ? `v${pinned.version_number}` : "legacy"}</span>
                  <button
                    type="button"
                    aria-label="Preview document"
                    onClick={() => onPreviewDocument(selectedItem.id, link.document_id)}
                    style={{ border: "none", background: "transparent", cursor: "pointer", padding: 0, display: "flex", color: "var(--color-text-secondary)" }}
                  >
                    <Eye size={11} />
                  </button>
                  {editable && (
                    <button
                      type="button"
                      aria-label="Unlink document"
                      onClick={() => onUnlinkDocument(selectedItem.id, link.document_id)}
                      style={{ border: "none", background: "transparent", cursor: "pointer", padding: 0, display: "flex", color: "var(--color-text-secondary)" }}
                    >
                      <X size={11} />
                    </button>
                  )}
                </span>
              );
            })}
          </div>
        )}

        {pickerOpen && editable && (
          <div style={{ marginTop: 8, border: "1px solid var(--color-border)", borderRadius: 6, maxHeight: 150, overflowY: "auto", background: "var(--color-surface)" }}>
            <div style={{ padding: "4px 8px", borderBottom: "1px solid var(--color-border-subtle)", display: "flex", alignItems: "center", gap: 6 }}>
              <input
                value={docSearch}
                onChange={(e) => setDocSearch(e.target.value)}
                placeholder="Search document library…"
                style={{ flex: 1, border: "none", outline: "none", background: "transparent", fontSize: "0.76rem", color: "var(--color-text-primary)" }}
              />
            </div>
            {availableDocs.map((doc) => {
              const linked = linkedDocIds.includes(doc.id);
              return (
                <button
                  key={doc.id}
                  type="button"
                  onClick={() => onToggleDocumentLink(selectedItem.id, doc.id)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    width: "100%",
                    padding: "6px 10px",
                    border: "none",
                    borderBottom: "1px solid var(--color-border-subtle)",
                    background: linked ? "var(--color-surface-selected)" : "transparent",
                    cursor: "pointer",
                    fontSize: "0.75rem",
                    color: "var(--color-text-primary)",
                  }}
                >
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {doc.doc_name ?? doc.file_name ?? doc.id}
                  </span>
                  {linked && <Check size={12} style={{ color: "var(--color-primary)" }} />}
                </button>
              );
            })}
          </div>
        )}

        {/* Progressive-Disclosure Contextual Fields */}
        {fieldsExpanded && (
          <div
            style={{
              marginTop: 10,
              paddingTop: 10,
              borderTop: "1px solid var(--color-border-subtle)",
              maxHeight: 240,
              overflowY: "auto",
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: 8,
            }}
          >
            {isRootSelected && (
              <>
                <MiniField label="Reference" value={metaDraft.agenda_reference} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, agenda_reference: v }))} />
                <MiniSelect label="Governance Body" value={metaDraft.committee || "— Select Governance Body —"} options={bodyOpts} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, committee: v.startsWith("—") ? "" : v }))} />
                <MiniSelect label="Meeting Type" value={metaDraft.meeting_type || "— Select Meeting Type —"} options={["— Select Meeting Type —", ...MEETING_TYPES]} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, meeting_type: v.startsWith("—") ? "" : v }))} />
                <MiniSelect label="Category" value={metaDraft.agenda_category} options={AGENDA_CATEGORIES} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, agenda_category: v }))} />
                <MiniField label="Division" value={metaDraft.submitting_division} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, submitting_division: v }))} />
                <MiniField label="Submitted By" value={metaDraft.submitted_by} disabled onChange={() => undefined} />
                <MiniSelect label="Owner" value={uLabel(metaDraft.owner_user_id)} options={userNameOpts} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, owner_user_id: uId(v) }))} />
                <MiniSelect label="Confidentiality" value={metaDraft.confidentiality} options={CONFIDENTIAL} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, confidentiality: v }))} />
              </>
            )}
            <MiniSelect label="Purpose" value={metaDraft.purpose} options={PURPOSES} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, purpose: v }))} />
            <MiniSelect label="Presenter" value={uLabel(metaDraft.presenter_user_id)} options={userNameOpts} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, presenter_user_id: uId(v) }))} />
            <MiniSelect label="Priority" value={metaDraft.priority} options={[...PRIORITIES]} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, priority: v }))} />
            <MiniSelect label="Voting Required" value={metaDraft.voting_required} options={["Yes", "No"]} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, voting_required: v }))} />
            <MiniField label={`Duration (min)${!isRootSelected ? " *" : ""}`} value={metaDraft.duration_mins} error={fieldErrors.duration_mins} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, duration_mins: v }))} />
            <MiniField label="Preferred Date" type="date" value={metaDraft.preferred_meeting_date} error={fieldErrors.preferred_meeting_date} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, preferred_meeting_date: v }))} />
            <div style={{ gridColumn: "1 / -1", display: "grid", gap: 6 }}>
              <MiniField label="Proposed Decision" value={metaDraft.proposed_decision} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, proposed_decision: v }))} />
              <MiniField label="Financial Impact" value={metaDraft.financial_impact} disabled={!editable} onChange={(v) => setMetaDraft((d) => ({ ...d, financial_impact: v }))} />
            </div>
            {editable && (
              <div style={{ gridColumn: "1 / -1", display: "flex", justifyContent: "flex-end" }}>
                <Button variant="secondary" size="sm" onClick={() => void handleSaveMetadata()} disabled={saving}>
                  Save Item Metadata
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── Middle Conversation & Guidance Feed ───────────────────────────── */}
      <div style={{ flex: 1, overflowY: "auto", padding: "12px 14px", display: "flex", flexDirection: "column", gap: 10, minHeight: 0 }}>
        {/* AI Context & Capability Strip */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            flexWrap: "wrap",
            padding: "8px 10px",
            borderRadius: 8,
            background: "var(--color-surface-secondary)",
            border: "1px solid var(--color-border-subtle)",
            fontSize: "0.74rem",
          }}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontWeight: 600, color: "var(--color-text-primary)" }}>
            <Sparkles size={13} style={{ color: "var(--color-primary)" }} aria-hidden="true" />
            <span>Agenda Writing Assistant</span>
          </span>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <select
              aria-label="AI context scope"
              value={contextScope}
              onChange={(e) => setContextScope(e.target.value as AgendaAiContextScope)}
              style={{
                border: "1px solid var(--color-border)",
                borderRadius: 5,
                padding: "2px 6px",
                fontSize: "0.72rem",
                background: "var(--color-surface)",
                color: "var(--color-text-primary)",
              }}
            >
              <option value="current_item">Context: Current item</option>
              <option value="full_agenda">Context: Full agenda outline</option>
              {aiCap.attachmentAnalysisEnabled && (
                <option value="attachments_authorized">Context: Authorized attachments</option>
              )}
            </select>

            {aiCap.available && aiCap.models.length > 0 && (
              <select
                aria-label="AI model"
                value={selectedModel}
                onChange={(e) => setSelectedModel(e.target.value)}
                style={{
                  border: "1px solid var(--color-border)",
                  borderRadius: 5,
                  padding: "2px 6px",
                  fontSize: "0.72rem",
                  background: "var(--color-surface)",
                  color: "var(--color-text-primary)",
                }}
              >
                {aiCap.models.map((m) => (
                  <option key={`${m.provider}:${m.model}`} value={`${m.provider}:${m.model}`}>
                    {m.label}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        {aiCapLoaded && !aiCap.available && (
          <div
            role="status"
            style={{
              padding: "8px 10px",
              borderRadius: 6,
              border: "1px solid var(--color-border)",
              background: "var(--color-background-subtle)",
              fontSize: "0.76rem",
              color: "var(--color-text-secondary)",
            }}
          >
            {aiCap.reason || "Live AI drafting backend is not configured yet. Use Write mode below to author rich text manually."}
          </div>
        )}

        {/* Quick Actions Row */}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
          {AGENDA_AI_QUICK_ACTIONS.map((qa) => (
            <button
              key={qa.action}
              type="button"
              disabled={!aiCap.available || streaming || !editable}
              onClick={() => {
                setMode("ai");
                void sendAiPrompt(qa.action, qa.promptTemplate);
              }}
              style={{
                padding: "4px 8px",
                borderRadius: 6,
                border: "1px solid var(--color-border)",
                background: "var(--color-surface)",
                color: aiCap.available ? "var(--color-text-primary)" : "var(--color-text-muted)",
                fontSize: "0.72rem",
                cursor: aiCap.available && editable && !streaming ? "pointer" : "not-allowed",
              }}
            >
              {locale === "bn" ? qa.labelBn : qa.label}
            </button>
          ))}
        </div>

        {/* Empty State or Message List */}
        {messages.length === 0 ? (
          <div style={{ margin: "auto 0", textAlign: "center", padding: "18px 12px", color: "var(--color-text-secondary)", fontSize: "0.8rem", lineHeight: 1.55 }}>
            <p style={{ margin: "0 0 6px", fontWeight: 600, color: "var(--color-text-primary)" }}>
              Single Unified Description &amp; AI Workspace
            </p>
            <p style={{ margin: 0 }}>
              Use <strong>{copy.writeMode}</strong> below to write and format the description directly, or switch to <strong>{copy.askAiMode}</strong> when the AI assistant is enabled to generate reviewable suggestions.
            </p>
          </div>
        ) : (
          messages.map((turn) => {
            if (turn.role === "user") {
              return (
                <div key={turn.id} style={{ display: "flex", justifyContent: "flex-end" }}>
                  <div
                    style={{
                      maxWidth: "85%",
                      padding: "8px 12px",
                      borderRadius: 10,
                      background: "var(--color-primary)",
                      color: "var(--color-text-on-primary)",
                      fontSize: "0.82rem",
                      lineHeight: 1.5,
                    }}
                  >
                    {turn.text}
                  </div>
                </div>
              );
            }

            const sug = turn.suggestion;
            const stale =
              sug &&
              !isSuggestionContextCurrent(sug, {
                agendaId,
                versionNumber: businessVersion,
                itemId: selectedItem.id,
              });

            return (
              <div
                key={turn.id}
                style={{
                  padding: "10px 12px",
                  borderRadius: 10,
                  border: "1px solid var(--color-border)",
                  background: "var(--color-surface-secondary)",
                  fontSize: "0.82rem",
                  lineHeight: 1.58,
                  color: "var(--color-text-primary)",
                }}
              >
                {turn.error ? (
                  <div style={{ color: "var(--color-error)", display: "flex", flexDirection: "column", gap: 6 }}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontWeight: 600 }}>
                      <AlertTriangle size={13} /> {turn.error}
                    </span>
                    {turn.requestPayload && (
                      <div>
                        <Button
                          variant="secondary"
                          size="sm"
                          leadingIcon={RefreshCw}
                          onClick={() => void sendAiPrompt(turn.requestPayload!.action, turn.requestPayload!.message)}
                        >
                          Retry
                        </Button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                    {turn.text || (turn.streaming ? "Generating response…" : "")}
                  </div>
                )}

                {sug && sug.status !== "discarded" && !turn.streaming && (
                  <div style={{ marginTop: 8, paddingTop: 8, borderTop: "1px solid var(--color-border-subtle)", display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                    {stale && (
                      <span style={{ width: "100%", fontSize: "0.72rem", color: "var(--color-warning)" }}>
                        Generated for a different item/version. Return to that item to apply.
                      </span>
                    )}
                    <button
                      type="button"
                      disabled={!editable || stale}
                      onClick={() => void handleApplySuggestion(turn, "replace")}
                      style={smallPrimaryBtnStyle(Boolean(editable && !stale))}
                    >
                      <Check size={11} /> {copy.applySuggestion}
                    </button>
                    <button
                      type="button"
                      disabled={!editable || stale}
                      onClick={() => void handleApplySuggestion(turn, "insert")}
                      style={smallActionBtnStyle}
                    >
                      <CornerDownRight size={11} /> {copy.insertSuggestion}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDiscardSuggestion(turn.id)}
                      style={smallActionBtnStyle}
                    >
                      <Trash2 size={11} /> {copy.discardSuggestion}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(turn.text);
                        toast.success("Copied to clipboard.");
                      }}
                      style={smallActionBtnStyle}
                    >
                      <Copy size={11} /> {copy.copySuggestion}
                    </button>
                    {turn.requestPayload && aiCap.available && (
                      <button
                        type="button"
                        onClick={() => void sendAiPrompt(turn.requestPayload!.action, turn.requestPayload!.message)}
                        style={smallActionBtnStyle}
                      >
                        <RefreshCw size={11} /> {copy.regenerateSuggestion}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
        <div ref={chatBottomRef} />
      </div>

      {/* ── Fixed Bottom Unified Composer (Single Description Input) ───────── */}
      <div
        data-testid="unified-bottom-composer"
        style={{
          borderTop: "1px solid var(--color-border)",
          background: "var(--color-surface)",
          padding: "10px 12px 12px",
          flexShrink: 0,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
          <div role="tablist" aria-label="Composer mode" style={{ display: "inline-flex", borderRadius: 7, border: "1px solid var(--color-border)", overflow: "hidden" }}>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "write"}
              onClick={() => setMode("write")}
              style={{
                padding: "4px 12px",
                border: "none",
                cursor: "pointer",
                fontSize: "0.77rem",
                fontWeight: 600,
                backgroundColor: mode === "write" ? "var(--color-primary)" : "transparent",
                color: mode === "write" ? "var(--color-text-on-primary)" : "var(--color-text-secondary)",
              }}
            >
              {copy.writeMode}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "ai"}
              onClick={() => setMode("ai")}
              style={{
                padding: "4px 12px",
                border: "none",
                cursor: "pointer",
                fontSize: "0.77rem",
                fontWeight: 600,
                backgroundColor: mode === "ai" ? "var(--color-primary)" : "transparent",
                color: mode === "ai" ? "var(--color-text-on-primary)" : "var(--color-text-secondary)",
              }}
            >
              {copy.askAiMode}
            </button>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "0.73rem" }}>
            {hasUnsavedWrite && (
              <span style={{ color: "var(--color-warning)", fontWeight: 600 }}>● {copy.unsavedChanges}</span>
            )}
            {editable && canUndo && (
              <button type="button" onClick={() => void handleUndoDescription()} style={smallActionBtnStyle}>
                <Undo2 size={11} /> {copy.undoEdit}
              </button>
            )}
          </div>
        </div>

        {mode === "write" ? (
          <div style={{ border: "1.5px solid var(--color-border)", borderRadius: 8, overflow: "hidden", background: "var(--color-input-background)" }}>
            {editable && editor && (
              <div style={{ display: "flex", alignItems: "center", gap: 2, padding: "4px 6px", borderBottom: "1px solid var(--color-border-subtle)", background: "var(--color-surface-secondary)", flexWrap: "wrap" }}>
                <ToolbarBtn active={editor.isActive("bold")} title="Bold" onClick={() => editor.chain().focus().toggleBold().run()} icon={<Bold size={12} />} />
                <ToolbarBtn active={editor.isActive("italic")} title="Italic" onClick={() => editor.chain().focus().toggleItalic().run()} icon={<Italic size={12} />} />
                <ToolbarBtn active={editor.isActive("underline")} title="Underline" onClick={() => editor.chain().focus().toggleUnderline().run()} icon={<UnderlineIcon size={12} />} />
                <ToolbarBtn active={editor.isActive("bulletList")} title="Bullet list" onClick={() => editor.chain().focus().toggleBulletList().run()} icon={<List size={12} />} />
                <ToolbarBtn active={editor.isActive("orderedList")} title="Numbered list" onClick={() => editor.chain().focus().toggleOrderedList().run()} icon={<ListOrdered size={12} />} />
                <ToolbarBtn
                  active={editor.isActive("link")}
                  title="Link"
                  onClick={() => {
                    setLinkUrlInput((editor.getAttributes("link").href as string) ?? "");
                    setLinkDialogOpen((v) => !v);
                  }}
                  icon={<Link2 size={12} />}
                />
                <ToolbarBtn active={false} title="Editor undo" onClick={() => editor.chain().focus().undo().run()} icon={<Undo2 size={12} />} />
                <ToolbarBtn active={false} title="Editor redo" onClick={() => editor.chain().focus().redo().run()} icon={<Redo2 size={12} />} />
              </div>
            )}

            {linkDialogOpen && editable && editor && (
              <div style={{ display: "flex", gap: 6, padding: "5px 8px", borderBottom: "1px solid var(--color-border-subtle)", alignItems: "center" }}>
                <input
                  type="url"
                  value={linkUrlInput}
                  onChange={(e) => setLinkUrlInput(e.target.value)}
                  placeholder="https://example.com"
                  style={{ flex: 1, border: "1px solid var(--color-border)", borderRadius: 4, padding: "3px 6px", fontSize: "0.76rem", background: "var(--color-surface)", color: "var(--color-text-primary)" }}
                />
                <button
                  type="button"
                  onClick={() => {
                    const clean = linkUrlInput.trim();
                    if (clean) {
                      const href = /^https?:\/\//i.test(clean) ? clean : `https://${clean}`;
                      editor.chain().focus().setLink({ href }).run();
                    } else {
                      editor.chain().focus().unsetLink().run();
                    }
                    setLinkDialogOpen(false);
                  }}
                  style={smallPrimaryBtnStyle(true)}
                >
                  Apply
                </button>
              </div>
            )}

            <EditorContent
              editor={editor}
              style={{
                minHeight: 84,
                maxHeight: 160,
                overflowY: "auto",
                padding: "8px 10px",
                fontSize: "0.84rem",
                color: "var(--color-text-primary)",
              }}
            />

            {editable && (
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "6px 8px", borderTop: "1px solid var(--color-border-subtle)", background: "var(--color-surface-secondary)" }}>
                <button
                  type="button"
                  onClick={() => {
                    const current = selectedItem.description ?? "";
                    setWriteHtml(current);
                    composerManager.setDraft(
                      { agendaId, versionNumber: businessVersion, itemId: selectedItem.id, mode: "write" },
                      current,
                    );
                    editor?.commands.setContent(current || "");
                  }}
                  style={{ border: "none", background: "transparent", color: "var(--color-text-secondary)", fontSize: "0.73rem", cursor: "pointer" }}
                >
                  Edit saved description
                </button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => void handleSaveWriteDescription()}
                  disabled={saving}
                >
                  {copy.saveDescription}
                </Button>
              </div>
            )}
          </div>
        ) : (
          <div style={{ border: "1.5px solid var(--color-border)", borderRadius: 8, padding: 8, background: "var(--color-input-background)" }}>
            <textarea
              aria-label="Ask AI prompt"
              rows={3}
              value={aiPrompt}
              disabled={!editable}
              onChange={(e) => {
                const v = e.target.value;
                setAiPrompt(v);
                composerManager.setDraft(
                  { agendaId, versionNumber: businessVersion, itemId: selectedItem.id, mode: "ai" },
                  v,
                );
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void sendAiPrompt("ask", aiPrompt);
                }
              }}
              placeholder={copy.askPlaceholder}
              style={{
                width: "100%",
                border: "none",
                outline: "none",
                resize: "none",
                background: "transparent",
                fontSize: "0.83rem",
                color: "var(--color-text-primary)",
              }}
            />
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 6 }}>
              <span style={{ fontSize: "0.7rem", color: "var(--color-text-muted)" }}>
                Suggestions require confirmation before modifying agenda text.
              </span>
              {streaming ? (
                <Button
                  variant="secondary"
                  size="sm"
                  leadingIcon={StopIcon}
                  onClick={() => abortControllerRef.current?.abort()}
                >
                  Stop
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size="sm"
                  leadingIcon={Send}
                  disabled={!aiCap.available || !aiPrompt.trim() || !editable}
                  onClick={() => void sendAiPrompt("ask", aiPrompt)}
                >
                  Ask AI
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function ToolbarBtn({
  active,
  onClick,
  icon,
  title,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  title: string;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active}
      onMouseDown={(e) => {
        e.preventDefault();
        onClick();
      }}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: 26,
        height: 26,
        borderRadius: 4,
        border: "none",
        cursor: "pointer",
        backgroundColor: active ? "var(--color-primary)" : "transparent",
        color: active ? "var(--color-text-on-primary)" : "var(--color-text-secondary)",
      }}
    >
      {icon}
    </button>
  );
}

function MiniField({
  label,
  value,
  onChange,
  disabled,
  error,
  type = "text",
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  error?: string;
  type?: string;
}) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: "0.7rem", color: "var(--color-text-secondary)" }}>
      <span>{label}</span>
      <input
        type={type}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        style={{
          border: `1px solid ${error ? "var(--color-error)" : "var(--color-border)"}`,
          borderRadius: 5,
          padding: "4px 7px",
          fontSize: "0.76rem",
          background: disabled ? "var(--color-input-disabled)" : "var(--color-input-background)",
          color: "var(--color-text-primary)",
        }}
      />
      {error && <span style={{ color: "var(--color-error)" }}>{error}</span>}
    </label>
  );
}

function MiniSelect({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: string;
  options: readonly string[];
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: "0.7rem", color: "var(--color-text-secondary)" }}>
      <span>{label}</span>
      <select
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        style={{
          border: "1px solid var(--color-border)",
          borderRadius: 5,
          padding: "4px 6px",
          fontSize: "0.76rem",
          background: disabled ? "var(--color-input-disabled)" : "var(--color-input-background)",
          color: "var(--color-text-primary)",
        }}
      >
        {options.map((opt) => (
          <option key={opt} value={opt}>
            {opt}
          </option>
        ))}
      </select>
    </label>
  );
}

const smallActionBtnStyle: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
  padding: "3px 8px",
  borderRadius: 5,
  border: "1px solid var(--color-border)",
  backgroundColor: "var(--color-surface)",
  color: "var(--color-text-primary)",
  fontSize: "0.72rem",
  cursor: "pointer",
};

function smallPrimaryBtnStyle(enabled: boolean): React.CSSProperties {
  return {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    padding: "3px 9px",
    borderRadius: 5,
    border: "none",
    backgroundColor: enabled ? "var(--color-primary)" : "var(--color-border)",
    color: "var(--color-text-on-primary)",
    fontSize: "0.72rem",
    fontWeight: 600,
    cursor: enabled ? "pointer" : "not-allowed",
  };
}
