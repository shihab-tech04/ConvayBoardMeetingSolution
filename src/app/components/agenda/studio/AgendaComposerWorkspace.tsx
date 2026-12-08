import React, { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useEditor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Underline from "@tiptap/extension-underline";
import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import {
  Bold,
  Italic,
  Link2,
  List,
  ListOrdered,
  Redo2,
  Send,
  Square as StopIcon,
  Underline as UnderlineIcon,
  Undo2,
} from "lucide-react";
import type {
  AgendaDocumentLink,
  AgendaSubmission,
  BoardDocument,
  DocumentVersion,
} from "../../../data/boardMeetingData";
import type { BmsUser } from "../../../data/bmsUsers";
import { sanitizeAgendaHtml } from "../../../utils/sanitizeAgendaHtml";
import { Button } from "../../buttons/Button";
import {
  AgendaAiTransportError,
  createSessionScopedAiTransport,
  plainTextToSafeParagraphHtml,
  type AgendaAiAction,
  type AgendaAiCapabilityStatus,
  type AgendaAiContextScope,
  type AgendaAiTransport,
} from "./agendaAiAdapter";
import {
  appendHtmlParagraphs,
  computeContentDigest,
  isSuggestionContextCurrent,
  normalizeComparableHtml,
  ScopedComposerStateManager,
  type ComposerMode,
  type PendingAiSuggestionBinding,
} from "./agendaComposerStore";
import { AGENDA_STUDIO_COPY, type AgendaUiLocale } from "./agendaLocalization";
import { AgendaItemContextPanel } from "./AgendaItemContextPanel";
import { AgendaAiConversationPanel, type ChatTurn } from "./AgendaAiConversationPanel";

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
  composerScope?: { userId?: string; tenantId?: string };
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
  composerScope,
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
  const userId = composerScope?.userId;
  const tenantId = composerScope?.tenantId;

  const scopedTransport = useMemo(
    () => createSessionScopedAiTransport(aiTransport, `${tenantId ?? "default"}::${userId ?? "anon"}`),
    [aiTransport, userId, tenantId],
  );

  // ── Mode & Composer Draft Scoped State ──────────────────────────────────────
  const [mode, setMode] = useState<ComposerMode>("write");
  const [writeHtml, setWriteHtml] = useState<string>(() =>
    composerManager.getDraft(
      { agendaId, versionNumber: businessVersion, itemId: selectedItem.id, mode: "write", userId, tenantId },
      selectedItem.description ?? "",
    ),
  );
  const [aiPrompt, setAiPrompt] = useState<string>(() =>
    composerManager.getDraft(
      { agendaId, versionNumber: businessVersion, itemId: selectedItem.id, mode: "ai", userId, tenantId },
      "",
    ),
  );
  const [, setUndoRevision] = useState(0);

  useEffect(() => {
    const w = composerManager.getDraft(
      { agendaId, versionNumber: businessVersion, itemId: selectedItem.id, mode: "write", userId, tenantId },
      selectedItem.description ?? "",
    );
    const a = composerManager.getDraft(
      { agendaId, versionNumber: businessVersion, itemId: selectedItem.id, mode: "ai", userId, tenantId },
      "",
    );
    setWriteHtml(w);
    setAiPrompt(a);
  }, [agendaId, businessVersion, selectedItem.id, selectedItem.description, composerManager, userId, tenantId]);

  const hasUnsavedWrite =
    normalizeComparableHtml(writeHtml) !== normalizeComparableHtml(selectedItem.description ?? "");

  useEffect(() => {
    onDirtyChange(hasUnsavedWrite);
  }, [hasUnsavedWrite, onDirtyChange]);

  // ── TipTap Rich Editor for Write Mode ───────────────────────────────────────
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  const [linkUrlInput, setLinkUrlInput] = useState("");
  const currentItemBindingRef = useRef({
    agendaId,
    businessVersion,
    itemId: selectedItem.id,
    userId,
    tenantId,
  });
  currentItemBindingRef.current = {
    agendaId,
    businessVersion,
    itemId: selectedItem.id,
    userId,
    tenantId,
  };
  const lastLoadedItemRef = useRef<string>(`${agendaId}:${businessVersion}:${selectedItem.id}`);
  const isProgrammaticSyncRef = useRef(false);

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
      if (isProgrammaticSyncRef.current) return;
      const binding = currentItemBindingRef.current;
      const activeKey = `${binding.agendaId}:${binding.businessVersion}:${binding.itemId}`;
      if (lastLoadedItemRef.current !== activeKey) return;
      const nextHtml = ed.getHTML();
      setWriteHtml(nextHtml);
      composerManager.setDraft(
        {
          agendaId: binding.agendaId,
          versionNumber: binding.businessVersion,
          itemId: binding.itemId,
          mode: "write",
          userId: binding.userId,
          tenantId: binding.tenantId,
        },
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
      isProgrammaticSyncRef.current = true;
      editor.commands.setContent(writeHtml || "");
      isProgrammaticSyncRef.current = false;
    }
  }, [editor, agendaId, businessVersion, selectedItem.id, writeHtml]);

  useEffect(() => () => { editor?.destroy(); }, [editor]);

  const itemLinks = useMemo(
    () => docLinks.filter((l) => l.agenda_id === selectedItem.id),
    [docLinks, selectedItem.id],
  );
  const linkedDocIds = useMemo(() => itemLinks.map((l) => l.document_id), [itemLinks]);

  const handleSaveWriteDescription = async () => {
    if (!editable) return;
    const sanitized = sanitizeAgendaHtml(writeHtml);
    const prevHtml = selectedItem.description ?? "";
    if (normalizeComparableHtml(prevHtml) !== normalizeComparableHtml(sanitized)) {
      composerManager.pushUndoSnapshot(agendaId, businessVersion, selectedItem.id, prevHtml, composerScope);
      setUndoRevision((r) => r + 1);
    }
    const ok = await onSaveDescription(selectedItem.id, sanitized);
    if (ok) {
      composerManager.setDraft(
        { agendaId, versionNumber: businessVersion, itemId: selectedItem.id, mode: "write", userId, tenantId },
        sanitized,
      );
      setWriteHtml(sanitized);
    }
  };

  const handleUndoDescription = async () => {
    if (!editable) return;
    const prev = composerManager.popUndoSnapshot(agendaId, businessVersion, selectedItem.id, composerScope);
    if (prev === undefined) return;
    setUndoRevision((r) => r + 1);
    composerManager.setDraft(
      { agendaId, versionNumber: businessVersion, itemId: selectedItem.id, mode: "write", userId, tenantId },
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

  const threadKey = `${tenantId ?? "default"}::${userId ?? "anon"}::${agendaId}::v${businessVersion}::${selectedItem.id}`;
  const messages = threadsByKey[threadKey] ?? [];

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    void scopedTransport.getCapabilities(controller.signal).then((cap) => {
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
  }, [scopedTransport]);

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
    const baselineDigest = computeContentDigest(writeHtml);
    const targetKey = threadKey;
    const targetItemId = selectedItem.id;
    const targetVersion = businessVersion;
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
      { agendaId, versionNumber: targetVersion, itemId: targetItemId, mode: "ai", userId, tenantId },
      "",
    );

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setStreaming(true);

    try {
      const response = await scopedTransport.generate(
        {
          requestId,
          agendaId,
          versionNumber: targetVersion,
          itemId: targetItemId,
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

      if (response.requestId && response.requestId !== requestId) {
        throw new AgendaAiTransportError(
          "BAD_REQUEST",
          "Mismatched AI response discarded. Please retry.",
          true,
        );
      }

      const safeHtml = sanitizeAgendaHtml(
        response.html || plainTextToSafeParagraphHtml(response.text),
      );
      const binding: PendingAiSuggestionBinding = {
        id: requestId,
        agendaId,
        versionNumber: targetVersion,
        itemId: targetItemId,
        userId,
        tenantId,
        baselineDigest,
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
      setAiPrompt(cleanMsg);
      composerManager.setDraft(
        { agendaId, versionNumber: targetVersion, itemId: targetItemId, mode: "ai", userId, tenantId },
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
        userId,
        tenantId,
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

    composerManager.pushUndoSnapshot(agendaId, businessVersion, selectedItem.id, prevHtml, composerScope);
    setUndoRevision((r) => r + 1);
    const ok = await onSaveDescription(selectedItem.id, sanitized);
    if (!ok) return;

    composerManager.setDraft(
      { agendaId, versionNumber: businessVersion, itemId: selectedItem.id, mode: "write", userId, tenantId },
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

  const canUndo = composerManager.canUndo(agendaId, businessVersion, selectedItem.id, composerScope);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0, backgroundColor: "var(--color-surface)" }}>
      <AgendaItemContextPanel
        selectedItem={selectedItem}
        selectedSerial={selectedSerial}
        isRootSelected={isRootSelected}
        editable={editable}
        locale={locale}
        activeUsers={activeUsers}
        governanceBodyOptions={governanceBodyOptions}
        itemLinks={itemLinks}
        documents={documents}
        versions={versions}
        saving={saving}
        docBusy={docBusy}
        onSaveItemFields={onSaveItemFields}
        onUploadDocument={onUploadDocument}
        onToggleDocumentLink={onToggleDocumentLink}
        onUnlinkDocument={onUnlinkDocument}
        onPreviewDocument={onPreviewDocument}
      />

      <AgendaAiConversationPanel
        agendaId={agendaId}
        businessVersion={businessVersion}
        selectedItemId={selectedItem.id}
        composerScope={composerScope}
        editable={editable}
        locale={locale}
        mode={mode}
        writeHtml={writeHtml}
        aiCap={aiCap}
        aiCapLoaded={aiCapLoaded}
        selectedModel={selectedModel}
        contextScope={contextScope}
        streaming={streaming}
        messages={messages}
        onChangeContextScope={setContextScope}
        onChangeModel={setSelectedModel}
        onRunQuickAction={(action, template) => {
          setMode("ai");
          void sendAiPrompt(action, template);
        }}
        onApplySuggestion={(turn, behavior) => void handleApplySuggestion(turn, behavior)}
        onDiscardSuggestion={handleDiscardSuggestion}
        onRetryRequest={(action, msg) => void sendAiPrompt(action, msg)}
      />

      {/* ── Fixed Bottom Unified Composer (Single Description Input) ───────── */}
      <div
        data-testid="unified-bottom-composer"
        style={{
          borderTop: "1px solid var(--color-border)",
          backgroundColor: "var(--color-surface)",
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
          <div style={{ border: "1.5px solid var(--color-border)", borderRadius: 8, overflow: "hidden", backgroundColor: "var(--color-input-background)" }}>
            {editable && editor && (
              <div style={{ display: "flex", alignItems: "center", gap: 2, padding: "4px 6px", borderBottom: "1px solid var(--color-border-subtle)", backgroundColor: "var(--color-surface-secondary)", flexWrap: "wrap" }}>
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
                  style={{ flex: 1, border: "1px solid var(--color-border)", borderRadius: 4, padding: "3px 6px", fontSize: "0.76rem", backgroundColor: "var(--color-surface)", color: "var(--color-text-primary)" }}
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
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "6px 8px", borderTop: "1px solid var(--color-border-subtle)", backgroundColor: "var(--color-surface-secondary)" }}>
                <div>
                  {hasUnsavedWrite && (
                    <button
                      type="button"
                      onClick={() => {
                        const current = selectedItem.description ?? "";
                        setWriteHtml(current);
                        composerManager.setDraft(
                          { agendaId, versionNumber: businessVersion, itemId: selectedItem.id, mode: "write", userId, tenantId },
                          current,
                        );
                        editor?.commands.setContent(current || "");
                      }}
                      style={{ border: "none", backgroundColor: "transparent", color: "var(--color-text-secondary)", fontSize: "0.73rem", cursor: "pointer" }}
                    >
                      {locale === "bn" ? "পরিবর্তন বাতিল" : "Discard edit"}
                    </button>
                  )}
                </div>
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
          <div style={{ border: "1.5px solid var(--color-border)", borderRadius: 8, padding: 8, backgroundColor: "var(--color-input-background)" }}>
            <textarea
              aria-label="Ask AI prompt"
              rows={3}
              value={aiPrompt}
              disabled={!editable}
              onChange={(e) => {
                const v = e.target.value;
                setAiPrompt(v);
                composerManager.setDraft(
                  { agendaId, versionNumber: businessVersion, itemId: selectedItem.id, mode: "ai", userId, tenantId },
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
                backgroundColor: "transparent",
                fontSize: "0.83rem",
                color: "var(--color-text-primary)",
              }}
            />
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 6 }}>
              <span style={{ fontSize: "0.7rem", color: "var(--color-text-muted)" }}>
                {locale === "bn"
                  ? "এজেন্ডার লেখায় যুক্ত করার আগে অনুমোদন প্রয়োজন।"
                  : "Suggestions require confirmation before modifying agenda text."}
              </span>
              {streaming ? (
                <Button
                  variant="secondary"
                  size="sm"
                  leadingIcon={StopIcon}
                  onClick={() => abortControllerRef.current?.abort()}
                >
                  {locale === "bn" ? "থামুন" : "Stop"}
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size="sm"
                  leadingIcon={Send}
                  disabled={!aiCap.available || !aiPrompt.trim() || !editable}
                  onClick={() => void sendAiPrompt("ask", aiPrompt)}
                >
                  {copy.askAiMode}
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
