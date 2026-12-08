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
  Sparkles,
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
  validationFocus?: { itemId: string; fieldKey?: string; message?: string; nonce: number } | null;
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
  validationFocus,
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

  // ── Single Persistent Unified Composer State ────────────────────────────────
  const [writeHtml, setWriteHtml] = useState<string>(() =>
    composerManager.getDraft(
      { agendaId, versionNumber: businessVersion, itemId: selectedItem.id, mode: "write", userId, tenantId },
      selectedItem.description ?? "",
    ),
  );
  const [editorText, setEditorText] = useState<string>(() =>
    htmlToPlainCommandText(writeHtml),
  );
  const [, setUndoRevision] = useState(0);

  useEffect(() => {
    const w = composerManager.getDraft(
      { agendaId, versionNumber: businessVersion, itemId: selectedItem.id, mode: "write", userId, tenantId },
      selectedItem.description ?? "",
    );
    setWriteHtml(w);
    setEditorText(htmlToPlainCommandText(w));
  }, [agendaId, businessVersion, selectedItem.id, selectedItem.description, composerManager, userId, tenantId]);

  const aiCommandMatch = useMemo(() => {
    const trimmed = editorText.trim();
    const match = trimmed.match(/^\/ai(?:\s+([\s\S]*))?$/i);
    if (!match) return null;
    return { prompt: (match[1] ?? "").trim() };
  }, [editorText]);
  const isAiCommand = aiCommandMatch !== null;
  const aiCommandPrompt = aiCommandMatch?.prompt ?? "";

  const hasUnsavedWrite =
    !isAiCommand &&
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
      const nextPlain = ed.getText();
      setWriteHtml(nextHtml);
      setEditorText(nextPlain);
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
    if (isAiCommand) {
      if (!aiCommandPrompt) {
        toast.info(locale === "bn" ? "/ai এর পরে একটি নির্দেশনা লিখুন।" : "Type a prompt after /ai to ask the assistant.");
        return;
      }
      await sendAiPrompt("ask", aiCommandPrompt, { clearAiCommandFromComposer: true });
      return;
    }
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
      setEditorText(htmlToPlainCommandText(sanitized));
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
    setEditorText(htmlToPlainCommandText(prev));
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

  const sendAiPrompt = async (
    action: AgendaAiAction,
    messageText: string,
    opts?: { clearAiCommandFromComposer?: boolean },
  ) => {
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
    const baselineHtmlSnapshot = isAiCommand ? (selectedItem.description ?? "") : writeHtml;
    const baselineDigest = computeContentDigest(baselineHtmlSnapshot);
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
            currentDescription: baselineHtmlSnapshot,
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

      // Restore the persisted saved item description in the unified composer after successful /ai prompt
      if (
        opts?.clearAiCommandFromComposer ||
        htmlToPlainCommandText(writeHtml).trim().toLowerCase().startsWith("/ai")
      ) {
        const savedHtml = selectedItem.description ?? "";
        composerManager.setDraft(
          { agendaId, versionNumber: targetVersion, itemId: targetItemId, mode: "write", userId, tenantId },
          savedHtml,
        );
        setWriteHtml(savedHtml);
        setEditorText(htmlToPlainCommandText(savedHtml));
        editor?.commands.setContent(savedHtml || "");
      }
    } catch (error) {
      const errMsg =
        error instanceof AgendaAiTransportError
          ? error.message
          : error instanceof Error
            ? error.message
            : "AI request failed.";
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
    const baseHtmlForInsert = isAiCommand ? prevHtml : writeHtml || prevHtml;
    const nextHtml =
      behavior === "replace"
        ? sug.contentHtml
        : appendHtmlParagraphs(baseHtmlForInsert, sug.contentHtml);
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
    setEditorText(htmlToPlainCommandText(sanitized));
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
        validationFocus={validationFocus}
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
        writeHtml={isAiCommand ? (selectedItem.description ?? "") : writeHtml}
        aiCap={aiCap}
        aiCapLoaded={aiCapLoaded}
        selectedModel={selectedModel}
        contextScope={contextScope}
        streaming={streaming}
        messages={messages}
        onChangeContextScope={setContextScope}
        onChangeModel={setSelectedModel}
        onRunQuickAction={(action, template) => {
          void sendAiPrompt(action, template);
        }}
        onApplySuggestion={(turn, behavior) => void handleApplySuggestion(turn, behavior)}
        onDiscardSuggestion={handleDiscardSuggestion}
        onRetryRequest={(action, msg) => void sendAiPrompt(action, msg, { clearAiCommandFromComposer: true })}
      />

      {/* ── Fixed Bottom Unified Composer (Single Persistent TipTap Input) ─── */}
      <div
        data-testid="unified-bottom-composer"
        data-unified-composer="true"
        style={{
          borderTop: "1px solid var(--color-border)",
          backgroundColor: "var(--color-surface)",
          padding: "10px 12px 12px",
          display: "flex",
          flexDirection: "column",
          flex: messages.length === 0 && !streaming ? "1 1 0%" : "0 0 auto",
          minHeight: messages.length === 0 && !streaming ? 190 : undefined,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 6, flexWrap: "wrap", flexShrink: 0 }}>
          <span style={{ fontSize: "0.73rem", color: "var(--color-text-secondary)", fontWeight: 600 }}>
            {isAiCommand
              ? (locale === "bn" ? "/ai কমান্ড সক্রিয় — AI-কে পাঠান" : "/ai command active — submit prompt to assistant")
              : (locale === "bn" ? "ইউনিফাইড কম্পোজার (/ai লিখে AI ডাকুন)" : "Unified Composer (type /ai <prompt> for AI)")}
          </span>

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

        <div
          style={{
            border: validationFocus?.itemId === selectedItem.id && validationFocus.fieldKey === "description"
              ? "1.5px solid var(--color-error)"
              : "1.5px solid var(--color-border)",
            borderRadius: 8,
            overflow: "hidden",
            backgroundColor: "var(--color-input-background)",
            display: "flex",
            flexDirection: "column",
            flex: messages.length === 0 && !streaming ? "1 1 0%" : "0 0 auto",
            minHeight: 0,
          }}
        >
          {editable && editor && (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4, padding: "4px 6px", borderBottom: "1px solid var(--color-border-subtle)", backgroundColor: "var(--color-surface-secondary)", flexWrap: "wrap" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 2, flexWrap: "wrap" }}>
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

              {aiCap.available && (
                <button
                  type="button"
                  onClick={() => {
                    const nextHtml = "<p>/ai </p>";
                    setWriteHtml(nextHtml);
                    setEditorText("/ai ");
                    isProgrammaticSyncRef.current = true;
                    editor.commands.setContent(nextHtml);
                    isProgrammaticSyncRef.current = false;
                    editor.chain().focus("end", { scrollIntoView: false }).run();
                  }}
                  style={smallActionBtnStyle}
                  title={locale === "bn" ? "/ai কমান্ড শুরু করুন" : "Start /ai prompt"}
                >
                  <Sparkles size={11} />
                  <span>/ai</span>
                </button>
              )}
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
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && isAiCommand && aiCommandPrompt && !streaming) {
                e.preventDefault();
                void sendAiPrompt("ask", aiCommandPrompt, { clearAiCommandFromComposer: true });
              }
            }}
            style={{
              flex: messages.length === 0 && !streaming ? "1 1 0%" : undefined,
              minHeight: 110,
              maxHeight: messages.length > 0 || streaming ? 160 : undefined,
              overflowY: "auto",
              padding: "10px 12px",
              fontSize: "0.84rem",
              color: "var(--color-text-primary)",
            }}
          />

          {editable && (
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "6px 8px", borderTop: "1px solid var(--color-border-subtle)", backgroundColor: "var(--color-surface-secondary)" }}>
              <div>
                {(hasUnsavedWrite || isAiCommand) && (
                  <button
                    type="button"
                    onClick={() => {
                      const current = selectedItem.description ?? "";
                      setWriteHtml(current);
                      setEditorText(htmlToPlainCommandText(current));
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

              {streaming ? (
                <Button
                  variant="secondary"
                  size="sm"
                  leadingIcon={StopIcon}
                  onClick={() => abortControllerRef.current?.abort()}
                >
                  {locale === "bn" ? "থামুন" : "Stop"}
                </Button>
              ) : isAiCommand ? (
                <Button
                  variant="primary"
                  size="sm"
                  leadingIcon={Send}
                  disabled={!aiCap.available || !aiCommandPrompt || !editable || saving}
                  onClick={() => void sendAiPrompt("ask", aiCommandPrompt, { clearAiCommandFromComposer: true })}
                >
                  {copy.askAiMode}
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => void handleSaveWriteDescription()}
                  disabled={saving}
                >
                  {copy.saveDescription}
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function htmlToPlainCommandText(html: string): string {
  return html
    .replace(/<\/(p|div|li|h[1-6]|br)\s*>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/gi, " ")
    .trim();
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
