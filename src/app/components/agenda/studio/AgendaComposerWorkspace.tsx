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
  X,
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
  AGENDA_AI_MAX_OUTPUT_TOKENS,
  AgendaAiTransportError,
  countUnicodeCodePoints,
  createSessionScopedAiTransport,
  failClosedAiCapability,
  isAiPermittedConfidentiality,
  resolveEffectiveAiCapabilities,
  validateAgendaAiRequestLimits,
  type AgendaAiAction,
  type AgendaAiCapabilityStatus,
  type AgendaAiContextScope,
  type AgendaAiTransport,
} from "./agendaAiAdapter";
import { aiMarkdownToSafeHtml } from "./agendaAiMarkdown";
import {
  appendHtmlParagraphs,
  computeContentDigest,
  hasSuggestionBaselineDrift,
  isSuggestionContextCurrent,
  normalizeComparableHtml,
  ScopedComposerStateManager,
  type PendingAiSuggestionBinding,
} from "./agendaComposerStore";
import { AGENDA_STUDIO_COPY, type AgendaUiLocale } from "./agendaLocalization";
import type { AgendaStudioBackendCapabilities } from "./agendaStudioApi";
import type {
  AgendaGovernanceBodyOption,
  AgendaStagedAttachmentLink,
} from "./agendaStudioTypes";
import { AgendaItemContextPanel } from "./AgendaItemContextPanel";
import { AgendaAiConversationPanel, type ChatTurn } from "./AgendaAiConversationPanel";

export interface AgendaComposerWorkspaceProps {
  agendaId: string;
  businessVersion: number;
  selectedItem: AgendaSubmission;
  /** Lossless SQL revision for the selected item, obtained from the scoped readback. */
  authoritativeRevision?: string | null;
  selectedSerial: string;
  isRootSelected: boolean;
  editable: boolean;
  locale: AgendaUiLocale;
  allOutlineText: string;
  rootConfidentiality?: string;
  fullAgendaAiEligible?: boolean;
  agendaContextFingerprint?: string;
  activeUsers: readonly BmsUser[];
  governanceBodyOptions: readonly string[];
  governanceBodies?: readonly AgendaGovernanceBodyOption[];
  docLinks: readonly AgendaDocumentLink[];
  stagedAttachments?: readonly AgendaStagedAttachmentLink[];
  documents: readonly BoardDocument[];
  versions: readonly DocumentVersion[];
  saving: boolean;
  docBusy: boolean;
  backendCapabilities?: AgendaStudioBackendCapabilities;
  validationFocus?: { itemId: string; fieldKey?: string; message?: string; nonce: number } | null;
  composerScope?: { userId?: string; tenantId?: string };
  /** Optional explicit capability scope key (e.g. role/permission revision) to invalidate cached probes */
  capabilityScopeKey?: string;
  composerManager: ScopedComposerStateManager;
  aiTransport: AgendaAiTransport;
  governanceMode?: "inline" | "stage_link";
  onOpenGovernanceStage?: () => void;
  onEditRecipients?: () => void;
  onDirtyChange: (hasUnsaved: boolean) => void;
  onLiveDescriptionChange?: (itemId: string, html: string) => void;
  onMetaDirtyChange?: (itemId: string, patch: Record<string, unknown> | null) => void;
  onSaveItemFields: (itemId: string, patch: Record<string, unknown>) => Promise<boolean>;
  onSaveDescription: (itemId: string, sanitizedHtml: string) => Promise<boolean>;
  onUploadDocument: (itemId: string) => void;
  onToggleDocumentLink: (itemId: string, docId: string) => void;
  onUnlinkDocument: (itemId: string, docId: string, linkId?: string, versionId?: string) => void;
  onPreviewDocument: (itemId: string, docId: string, versionId?: string) => void;
  onUnlinkStagedAttachment?: (itemId: string, linkId: string, uploadId: string) => void;
  onPreviewStagedAttachment?: (uploadId: string, fileName: string) => void;
}

export function AgendaComposerWorkspace({
  agendaId,
  businessVersion,
  selectedItem,
  authoritativeRevision,
  selectedSerial,
  isRootSelected,
  editable,
  locale,
  allOutlineText,
  rootConfidentiality,
  fullAgendaAiEligible = true,
  agendaContextFingerprint,
  activeUsers,
  governanceBodyOptions,
  governanceBodies,
  docLinks,
  stagedAttachments,
  documents,
  versions,
  saving,
  docBusy,
  backendCapabilities,
  validationFocus,
  composerScope,
  capabilityScopeKey,
  composerManager,
  aiTransport,
  governanceMode,
  onOpenGovernanceStage,
  onEditRecipients,
  onDirtyChange,
  onLiveDescriptionChange,
  onMetaDirtyChange,
  onSaveItemFields,
  onSaveDescription,
  onUploadDocument,
  onToggleDocumentLink,
  onUnlinkDocument,
  onPreviewDocument,
  onUnlinkStagedAttachment,
  onPreviewStagedAttachment,
}: AgendaComposerWorkspaceProps) {
  const copy = AGENDA_STUDIO_COPY[locale].builder;
  const userId = composerScope?.userId;
  const tenantId = composerScope?.tenantId;

  const effectiveTransportScopeKey =
    capabilityScopeKey ?? `${tenantId ?? "default"}::${userId ?? "anon"}`;

  const scopedTransport = useMemo(
    () => createSessionScopedAiTransport(aiTransport, effectiveTransportScopeKey),
    [aiTransport, effectiveTransportScopeKey],
  );

  // ── Single Persistent Unified Composer State (B03 Protected Buffer) ────────
  const [writeHtml, setWriteHtml] = useState<string>(() =>
    composerManager.getDraft(
      { agendaId, versionNumber: businessVersion, itemId: selectedItem.id, mode: "write", userId, tenantId },
      selectedItem.description ?? "",
    ),
  );
  const [editorText, setEditorText] = useState<string>(() =>
    htmlToPlainCommandText(writeHtml),
  );
  const [instructionMode, setInstructionMode] = useState(false);
  const [instructionText, setInstructionText] = useState("");
  const lastManualHtmlRef = useRef<string>(writeHtml);
  const capturedSelectionRef = useRef<{ from: number; to: number } | null>(null);
  const [, setUndoRevision] = useState(0);

  // Sync editor when switching item, version, or after a confirmed save
  useEffect(() => {
    // Abort any running stream when switching items or session scope
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    const protectedSnap = composerManager.getProtectedWriteSnapshot(
      agendaId,
      businessVersion,
      selectedItem.id,
      composerScope,
    );
    const w =
      protectedSnap?.html ??
      composerManager.getDraft(
        { agendaId, versionNumber: businessVersion, itemId: selectedItem.id, mode: "write", userId, tenantId },
        selectedItem.description ?? "",
      );
    composerManager.clearProtectedWriteSnapshot(agendaId, businessVersion, selectedItem.id, composerScope);
    setInstructionMode(false);
    setInstructionText("");
    lastManualHtmlRef.current = w;
    capturedSelectionRef.current = null;
    setWriteHtml(w);
    setEditorText(htmlToPlainCommandText(w));
  }, [agendaId, businessVersion, selectedItem.id, selectedItem.description, composerManager, composerScope, userId, tenantId]);

  const slashAiMatch = useMemo(() => {
    const trimmed = editorText.trim();
    const match = trimmed.match(/^\/ai(?:\s+([\s\S]*))?$/i);
    if (!match) return null;
    return { prompt: (match[1] ?? "").trim() };
  }, [editorText]);

  const isAiCommand = instructionMode || slashAiMatch !== null;
  const aiCommandPrompt = instructionMode
    ? instructionText.trim().replace(/^\/ai\s*/i, "").trim()
    : (slashAiMatch?.prompt ?? "");

  // The true manual description HTML — NEVER overwritten by AI instruction text
  const effectiveManualHtml = isAiCommand
    ? (composerManager.getProtectedWriteSnapshot(
        agendaId,
        businessVersion,
        selectedItem.id,
        composerScope,
      )?.html ?? lastManualHtmlRef.current)
    : writeHtml;

  const hasUnsavedWrite =
    normalizeComparableHtml(effectiveManualHtml) !==
    normalizeComparableHtml(selectedItem.description ?? "");

  useEffect(() => {
    onDirtyChange(hasUnsavedWrite);
  }, [hasUnsavedWrite, onDirtyChange]);

  // ── TipTap Rich Editor (Single Unified Editor) ─────────────────────────────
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
  const instructionModeRef = useRef(instructionMode);
  instructionModeRef.current = instructionMode;
  const lastLoadedItemRef = useRef<string>(`${agendaId}:${businessVersion}:${selectedItem.id}`);
  const lastSyncedWriteHtmlRef = useRef<string>(writeHtml || "");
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
    onUpdate: ({ editor: ed, transaction }) => {
      if (isProgrammaticSyncRef.current) return;
      if (transaction && !transaction.docChanged) return;
      const binding = currentItemBindingRef.current;
      const activeKey = `${binding.agendaId}:${binding.businessVersion}:${binding.itemId}`;
      if (lastLoadedItemRef.current !== activeKey) return;

      const nextHtml = ed.getHTML();
      const nextPlain = ed.getText();
      setEditorText(nextPlain);

      // If in explicit AI instruction mode OR typing `/ai ...`, protect the manual description buffer
      const typedSlashAi = /^\/ai(?:\s|$)/i.test(nextPlain.trim());
      if (instructionModeRef.current || typedSlashAi) {
        if (!instructionModeRef.current && typedSlashAi) {
          // Capture previous manual HTML before `/ai` took over so dirty edits are never lost
          const prevProtected = composerManager.getProtectedWriteSnapshot(
            binding.agendaId,
            binding.businessVersion,
            binding.itemId,
            { userId: binding.userId, tenantId: binding.tenantId },
          );
          if (!prevProtected) {
            composerManager.setProtectedWriteSnapshot(
              binding.agendaId,
              binding.businessVersion,
              binding.itemId,
              {
                html: lastManualHtmlRef.current,
                selection: capturedSelectionRef.current,
              },
              { userId: binding.userId, tenantId: binding.tenantId },
            );
          }
          setInstructionMode(true);
        }
        setInstructionText(nextPlain);
        // DO NOT write `/ai ...` into `mode: "write"` draft!
        return;
      }

      // Normal manual rich-text edit: update manual buffer, scoped write draft, and live preview
      localEditSeqRef.current += 1;
      lastManualHtmlRef.current = nextHtml;
      lastSyncedWriteHtmlRef.current = nextHtml;
      capturedSelectionRef.current = {
        from: ed.state.selection.from,
        to: ed.state.selection.to,
      };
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
      onLiveDescriptionChange?.(binding.itemId, nextHtml);
    },
  });

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(editable, false);
  }, [editor, editable]);

  useEffect(() => {
    if (!editor) return;
    if (instructionMode) return;
    const key = `${agendaId}:${businessVersion}:${selectedItem.id}`;
    const nextTarget = writeHtml || "";
    if (lastLoadedItemRef.current !== key || lastSyncedWriteHtmlRef.current !== nextTarget) {
      lastLoadedItemRef.current = key;
      lastSyncedWriteHtmlRef.current = nextTarget;
      isProgrammaticSyncRef.current = true;
      editor.commands.setContent(nextTarget, { emitUpdate: false });
      isProgrammaticSyncRef.current = false;
    }
  }, [editor, agendaId, businessVersion, selectedItem.id, writeHtml, instructionMode]);

  useEffect(() => () => { editor?.destroy(); }, [editor]);

  const itemLinks = useMemo(
    () => docLinks.filter((l) => l.agenda_id === selectedItem.id),
    [docLinks, selectedItem.id],
  );
  const linkedDocIds = useMemo(() => itemLinks.map((l) => l.document_id), [itemLinks]);

  /**
   * Enters AI instruction mode inside the single TipTap editor while safeguarding
   * the exact current dirty manual HTML and editor selection in scoped memory.
   */
  const enterAiInstructionMode = () => {
    if (!editable || !editor) return;
    if (!effectiveCap.canAsk) {
      toast.info(
        effectiveCap.reason ||
          "Ask AI is not permitted by this workspace's current AI policy. Manual rich-text writing remains available.",
      );
      return;
    }
    const currentManualHtml = instructionMode ? effectiveManualHtml : editor.getHTML();
    const sel = { from: editor.state.selection.from, to: editor.state.selection.to };
    lastManualHtmlRef.current = currentManualHtml;
    capturedSelectionRef.current = sel;
    composerManager.setProtectedWriteSnapshot(
      agendaId,
      businessVersion,
      selectedItem.id,
      { html: currentManualHtml, selection: sel },
      composerScope,
    );
    setInstructionMode(true);
    setInstructionText("/ai ");
    setEditorText("/ai ");
    isProgrammaticSyncRef.current = true;
    editor.commands.setContent("<p>/ai </p>", { emitUpdate: false });
    isProgrammaticSyncRef.current = false;
    editor.chain().focus("end", { scrollIntoView: false }).run();
  };

  /**
   * Restores the exact protected dirty manual HTML and selection back into the TipTap editor.
   */
  const exitAiInstructionModeAndRestore = () => {
    const snap = composerManager.getProtectedWriteSnapshot(
      agendaId,
      businessVersion,
      selectedItem.id,
      composerScope,
    );
    const restoredHtml = snap?.html ?? lastManualHtmlRef.current;
    const restoredSel = snap?.selection ?? capturedSelectionRef.current;
    composerManager.clearProtectedWriteSnapshot(
      agendaId,
      businessVersion,
      selectedItem.id,
      composerScope,
    );
    setInstructionMode(false);
    setInstructionText("");
    setWriteHtml(restoredHtml);
    setEditorText(htmlToPlainCommandText(restoredHtml));
    composerManager.setDraft(
      { agendaId, versionNumber: businessVersion, itemId: selectedItem.id, mode: "write", userId, tenantId },
      restoredHtml,
    );
    onLiveDescriptionChange?.(selectedItem.id, restoredHtml);
    if (editor) {
      lastSyncedWriteHtmlRef.current = restoredHtml || "";
      isProgrammaticSyncRef.current = true;
      editor.commands.setContent(restoredHtml || "", { emitUpdate: false });
      isProgrammaticSyncRef.current = false;
      if (restoredSel) {
        const docSize = editor.state.doc.content.size;
        const from = Math.max(0, Math.min(restoredSel.from, docSize));
        const to = Math.max(from, Math.min(restoredSel.to, docSize));
        try {
          editor.commands.setTextSelection({ from, to });
        } catch {
          // ignore out-of-range selection restore
        }
      }
    }
  };

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const sessionMountEpochRef = useRef<string>(
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `mount-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  const localEditSeqRef = useRef(0);
  const activeActorScopeKey = `${tenantId ?? "default"}::${userId ?? "anon"}`;
  const activeActorScopeRef = useRef(activeActorScopeKey);
  activeActorScopeRef.current = activeActorScopeKey;
  const activeItemSlotKey = `${agendaId}::v${businessVersion}::${selectedItem.id}`;
  const activeItemSlotRef = useRef(activeItemSlotKey);
  activeItemSlotRef.current = activeItemSlotKey;
  const slotVisitGenMapRef = useRef<Map<string, number>>(new Map([[activeItemSlotKey, 1]]));
  const prevSlotKeyForGenRef = useRef(activeItemSlotKey);
  if (prevSlotKeyForGenRef.current !== activeItemSlotKey) {
    prevSlotKeyForGenRef.current = activeItemSlotKey;
    const nextGen = (slotVisitGenMapRef.current.get(activeItemSlotKey) ?? 0) + 1;
    slotVisitGenMapRef.current.set(activeItemSlotKey, nextGen);
  }

  // updated_at is a display timestamp and cannot bind an AI request to a SQL revision.
  const currentExpectedRevision =
    typeof authoritativeRevision === "string" && /^[1-9][0-9]{0,18}$/.test(authoritativeRevision)
      ? authoritativeRevision
      : null;

  const handleSaveWriteDescription = async () => {
    if (!editable) return;
    if (isAiCommand) {
      if (!aiCommandPrompt) {
        toast.info(locale === "bn" ? "/ai এর পরে একটি নির্দেশনা লিখুন।" : "Type a prompt after /ai to ask the assistant.");
        return;
      }
      await sendAiPrompt("ask", aiCommandPrompt, { restoreProtectedOnDone: true });
      return;
    }
    const capturedActorScope = activeActorScopeRef.current;
    const capturedMountEpoch = sessionMountEpochRef.current;
    const capturedItemSlot = activeItemSlotRef.current;
    const capturedVisitGen = slotVisitGenMapRef.current.get(capturedItemSlot) ?? 1;
    const capturedEditSeq = localEditSeqRef.current;
    const capturedItemId = selectedItem.id;
    const capturedAgendaId = agendaId;
    const capturedVersion = businessVersion;
    const capturedScope = composerScope;
    const capturedUserId = userId;
    const capturedTenantId = tenantId;
    const sanitized = sanitizeAgendaHtml(writeHtml);
    const prevHtml = selectedItem.description ?? "";
    const ok = await onSaveDescription(capturedItemId, sanitized);
    if (!ok) return;
    // Never resurrect confidential buffers into composerManager or state after unmount, logout, same-user remount, or account switch.
    if (
      !mountedRef.current ||
      activeActorScopeRef.current !== capturedActorScope ||
      sessionMountEpochRef.current !== capturedMountEpoch
    ) {
      return;
    }
    const sameItemStillActive = activeItemSlotRef.current === capturedItemSlot;
    const slotWasRevisited =
      (slotVisitGenMapRef.current.get(capturedItemSlot) ?? 1) !== capturedVisitGen;
    const userMadeNewerLocalEdit = localEditSeqRef.current !== capturedEditSeq;
    if (normalizeComparableHtml(prevHtml) !== normalizeComparableHtml(sanitized)) {
      composerManager.pushUndoSnapshot(capturedAgendaId, capturedVersion, capturedItemId, prevHtml, capturedScope);
    }
    // If user left and returned (A->B->A) or typed newer edits on this item while save was in-flight, never clobber visit #2 or newer buffer.
    if (slotWasRevisited || (sameItemStillActive && userMadeNewerLocalEdit)) return;
    composerManager.setDraft(
      { agendaId: capturedAgendaId, versionNumber: capturedVersion, itemId: capturedItemId, mode: "write", userId: capturedUserId, tenantId: capturedTenantId },
      sanitized,
    );
    if (!sameItemStillActive) return;
    setUndoRevision((r) => r + 1);
    lastManualHtmlRef.current = sanitized;
    setWriteHtml(sanitized);
    setEditorText(htmlToPlainCommandText(sanitized));
    onLiveDescriptionChange?.(capturedItemId, sanitized);
  };

  const handleUndoDescription = async () => {
    if (!editable) return;
    const capturedActorScope = activeActorScopeRef.current;
    const capturedMountEpoch = sessionMountEpochRef.current;
    const capturedItemSlot = activeItemSlotRef.current;
    const capturedVisitGen = slotVisitGenMapRef.current.get(capturedItemSlot) ?? 1;
    const capturedEditSeq = localEditSeqRef.current;
    const capturedItemId = selectedItem.id;
    const capturedAgendaId = agendaId;
    const capturedVersion = businessVersion;
    const capturedScope = composerScope;
    const capturedUserId = userId;
    const capturedTenantId = tenantId;
    const prev = composerManager.popUndoSnapshot(capturedAgendaId, capturedVersion, capturedItemId, capturedScope);
    if (prev === undefined) return;
    const currentBeforeUndo = lastManualHtmlRef.current;
    const ok = await onSaveDescription(capturedItemId, prev);
    if (
      !mountedRef.current ||
      activeActorScopeRef.current !== capturedActorScope ||
      sessionMountEpochRef.current !== capturedMountEpoch
    ) {
      return;
    }
    const sameItemStillActive = activeItemSlotRef.current === capturedItemSlot;
    const slotWasRevisited =
      (slotVisitGenMapRef.current.get(capturedItemSlot) ?? 1) !== capturedVisitGen;
    const userMadeNewerLocalEdit = localEditSeqRef.current !== capturedEditSeq;
    if (!ok) {
      composerManager.pushUndoSnapshot(capturedAgendaId, capturedVersion, capturedItemId, prev, capturedScope);
      if (sameItemStillActive && !slotWasRevisited && !userMadeNewerLocalEdit) {
        setUndoRevision((r) => r + 1);
        lastManualHtmlRef.current = currentBeforeUndo;
      }
      return;
    }
    if (slotWasRevisited || (sameItemStillActive && userMadeNewerLocalEdit)) return;
    composerManager.setDraft(
      { agendaId: capturedAgendaId, versionNumber: capturedVersion, itemId: capturedItemId, mode: "write", userId: capturedUserId, tenantId: capturedTenantId },
      prev,
    );
    if (!sameItemStillActive) return;
    setUndoRevision((r) => r + 1);
    lastManualHtmlRef.current = prev;
    setInstructionMode(false);
    setInstructionText("");
    setWriteHtml(prev);
    setEditorText(htmlToPlainCommandText(prev));
    if (editor) {
      lastSyncedWriteHtmlRef.current = prev || "";
      isProgrammaticSyncRef.current = true;
      editor.commands.setContent(prev || "", { emitUpdate: false });
      isProgrammaticSyncRef.current = false;
    }
    onLiveDescriptionChange?.(capturedItemId, prev);
    toast.info("Reverted previous description edit.");
  };

  // ── AI Chat State & Capabilities ────────────────────────────────────────────
  const [aiCap, setAiCap] = useState<AgendaAiCapabilityStatus>(() =>
    failClosedAiCapability("Loading AI capabilities..."),
  );
  const [aiCapLoaded, setAiCapLoaded] = useState(false);
  const [selectedModel, setSelectedModel] = useState<string>("");
  const [contextScope, setContextScope] = useState<AgendaAiContextScope>("current_item");
  const [consentedScopeKey, setConsentedScopeKey] = useState<string | null>(null);
  const [pendingConsentPrompt, setPendingConsentPrompt] = useState<{
    action: AgendaAiAction;
    messageText: string;
    opts?: { restoreProtectedOnDone?: boolean };
  } | null>(null);
  const [threadsByKey, setThreadsByKey] = useState<Record<string, ChatTurn[]>>({});
  const [streaming, setStreaming] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeRequestIdRef = useRef<string | null>(null);

  const effectiveCap = useMemo(() => resolveEffectiveAiCapabilities(aiCap), [aiCap]);

  const threadKey = `${tenantId ?? "default"}::${userId ?? "anon"}::${agendaId}::v${businessVersion}::${selectedItem.id}`;
  const messages = threadsByKey[threadKey] ?? [];

  const contextDisclosureRequired =
    contextScope === "full_agenda" || contextScope === "attachments_authorized";
  const scopeContentFingerprint = useMemo(() => {
    if (contextScope === "full_agenda") {
      return `outline:${computeContentDigest(agendaContextFingerprint ?? allOutlineText)}`;
    }
    if (contextScope === "attachments_authorized") {
      const sortedIds = [...linkedDocIds].map((id) => id.trim()).filter(Boolean).sort();
      return `docs:${computeContentDigest(sortedIds.join(","))}`;
    }
    return "item";
  }, [allOutlineText, agendaContextFingerprint, contextScope, linkedDocIds]);
  const currentConsentKey = `${threadKey}::${contextScope}::${scopeContentFingerprint}`;
  const contextDisclosureConfirmed =
    !contextDisclosureRequired || consentedScopeKey === currentConsentKey;

  const contextPreviewSummary = useMemo(() => {
    if (contextScope === "full_agenda") {
      const chars = countUnicodeCodePoints(allOutlineText);
      return locale === "bn"
        ? `সম্পূর্ণ এজেন্ডা রূপরেখা (${chars} অক্ষর) AI সেবায় পাঠানোর আগে নিশ্চিত করুন।`
        : `Expanded context preview: Full agenda outline (${chars.toLocaleString()} chars) will be shared with the AI backend upon confirmation.`;
    }
    if (contextScope === "attachments_authorized") {
      return locale === "bn"
        ? `অনুমোদিত সংযুক্তি (${linkedDocIds.length}টি) AI সেবায় পাঠানোর আগে নিশ্চিত করুন।`
        : `Expanded context preview: ${linkedDocIds.length} authorized attachment reference(s) for this item will be shared with the AI backend upon confirmation.`;
    }
    return "";
  }, [allOutlineText, contextScope, linkedDocIds.length, locale]);

  // Clear AI threads, consent, and abort any active generation on session/user/tenant change
  useEffect(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    activeRequestIdRef.current = null;
    setStreaming(false);
    setThreadsByKey({});
    setConsentedScopeKey(null);
    setPendingConsentPrompt(null);
  }, [userId, tenantId]);

  useEffect(() => {
    setPendingConsentPrompt(null);
  }, [currentConsentKey]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setAiCap(failClosedAiCapability("Loading AI capabilities..."));
    setAiCapLoaded(false);
    setSelectedModel("");
    void scopedTransport
      .getCapabilities(controller.signal)
      .then((cap) => {
        if (!active) return;
        const resolved = resolveEffectiveAiCapabilities(cap);
        setAiCap(cap);
        setAiCapLoaded(true);
        const def = resolved.models.find((m) => m.isDefault) ?? resolved.models[0];
        setSelectedModel(def ? `${def.provider}:${def.model}` : "");
        if (resolved.permittedContextScopes.length > 0) {
          setContextScope((prev) =>
            resolved.permittedContextScopes.includes(prev)
              ? prev
              : resolved.permittedContextScopes[0],
          );
        }
      })
      .catch(() => {
        if (!active || controller.signal.aborted) return;
        setAiCap(failClosedAiCapability("AI capabilities unavailable."));
        setAiCapLoaded(true);
        setSelectedModel("");
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [scopedTransport]);

  const handleStopStreaming = () => {
    const activeId = activeRequestIdRef.current;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    activeRequestIdRef.current = null;
    setStreaming(false);
    if (activeId) {
      setThreadsByKey((prev) => ({
        ...prev,
        [threadKey]: (prev[threadKey] ?? []).map((t) =>
          t.id === `${activeId}-a`
            ? {
                ...t,
                streaming: false,
                suggestion: undefined,
                error: locale === "bn" ? "AI উত্তর তৈরি বাতিল করা হয়েছে।" : "AI generation stopped. Partial output was not applied.",
              }
            : t,
        ),
      }));
    }
    if (instructionModeRef.current) {
      exitAiInstructionModeAndRestore();
    }
  };

  const sendAiPrompt = async (
    action: AgendaAiAction,
    messageText: string,
    opts?: {
      restoreProtectedOnDone?: boolean;
      consentConfirmedOverride?: boolean;
      contextScopeOverride?: AgendaAiContextScope;
      expectedModelKey?: string;
    },
  ) => {
    const cleanMsg = messageText.trim();
    if (!cleanMsg || streaming) return;
    if (!isAiPermittedConfidentiality(rootConfidentiality) || !isAiPermittedConfidentiality(selectedItem.confidentiality)) {
      toast.error(
        locale === "bn"
          ? `এই আইটেমের গোপনীয়তা স্তর (${selectedItem.confidentiality}) AI খসড়ার জন্য অনুমোদিত নয়। শুধুমাত্র Public বা Internal আইটেমে AI ব্যবহার করুন।`
          : `AI drafting is disabled for ${selectedItem.confidentiality} items by workspace confidentiality policy.`,
      );
      if (opts?.restoreProtectedOnDone || instructionMode) exitAiInstructionModeAndRestore();
      return;
    }
    if (!currentExpectedRevision) {
      toast.error("The saved item revision is unavailable. Save or reopen the draft before using AI.");
      if (opts?.restoreProtectedOnDone || instructionMode) exitAiInstructionModeAndRestore();
      return;
    }
    if (!effectiveCap.available || effectiveCap.models.length === 0) {
      toast.error(effectiveCap.reason || "Live AI assistant backend is not configured.");
      if (opts?.restoreProtectedOnDone || instructionMode) {
        exitAiInstructionModeAndRestore();
      }
      return;
    }
    if (!effectiveCap.canInvokeAny) {
      toast.error(
        effectiveCap.reason ||
          "AI actions or context scopes are not permitted by this workspace's server policy.",
      );
      if (opts?.restoreProtectedOnDone || instructionMode) {
        exitAiInstructionModeAndRestore();
      }
      return;
    }
    if (!effectiveCap.permittedActions.includes(action)) {
      toast.error(`AI action "${action}" is not permitted by this workspace's server policy.`);
      if (opts?.restoreProtectedOnDone || instructionMode) {
        exitAiInstructionModeAndRestore();
      }
      return;
    }

    const requestedScope = opts?.contextScopeOverride ?? contextScope;
    const activeScope = requestedScope;
    if (activeScope === "full_agenda" && !fullAgendaAiEligible) {
      toast.error(locale === "bn" ? "সম্পূর্ণ এজেন্ডার কিছু আইটেম AI-এর জন্য অনুমোদিত নয়।" : "Some agenda items cannot be shared with AI. Select the current item.");
      if (opts?.restoreProtectedOnDone || instructionMode) exitAiInstructionModeAndRestore();
      return;
    }
    if (!effectiveCap.permittedContextScopes.includes(activeScope)) {
      toast.error(locale === "bn" ? "এই প্রেক্ষাপট আর অনুমোদিত নয়। নতুন পরিসর নির্বাচন করুন।" : "This context is no longer permitted. Select an available scope.");
      if (opts?.restoreProtectedOnDone || instructionMode) {
        exitAiInstructionModeAndRestore();
      }
      return;
    }
    if (activeScope !== contextScope) {
      setContextScope(activeScope);
    }

    const scopeRequiresConsent =
      activeScope === "full_agenda" || activeScope === "attachments_authorized";
    const activeConsentKey = `${threadKey}::${activeScope}::${
      activeScope === "full_agenda"
        ? `outline:${computeContentDigest(agendaContextFingerprint ?? allOutlineText)}`
        : `docs:${computeContentDigest([...linkedDocIds].map((id) => id.trim()).filter(Boolean).sort().join(","))}`
    }`;
    const isScopeConsented = !scopeRequiresConsent || consentedScopeKey === activeConsentKey;

    if (scopeRequiresConsent && !isScopeConsented && !opts?.consentConfirmedOverride) {
      setPendingConsentPrompt({ action, messageText: cleanMsg, opts });
      toast.info(
        locale === "bn"
          ? "বিস্তৃত প্রেক্ষাপট শেয়ার করার আগে উপরের নিশ্চিতকরণ বোতামে ক্লিক করুন।"
          : "Confirm expanded context sharing above before sending this AI request.",
      );
      return;
    }

    if (opts?.expectedModelKey && opts.expectedModelKey !== selectedModel) {
      toast.error(locale === "bn" ? "আবার চেষ্টা করতে মূল AI মডেল নির্বাচন করুন।" : "Select the original AI model before retrying.");
      if (opts?.restoreProtectedOnDone || instructionMode) exitAiInstructionModeAndRestore();
      return;
    }
    const chosenModel = effectiveCap.models.find((m) => `${m.provider}:${m.model}` === selectedModel);
    if (!chosenModel) {
      toast.error(locale === "bn" ? "অনুমোদিত একটি AI মডেল নির্বাচন করুন।" : "Select a currently permitted AI model.");
      if (opts?.restoreProtectedOnDone || instructionMode) {
        exitAiInstructionModeAndRestore();
      }
      return;
    }

    const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    // Baseline is ALWAYS the protected manual dirty HTML (never persisted fallback that discards edits!)
    const protectedSnap = composerManager.getProtectedWriteSnapshot(
      agendaId,
      businessVersion,
      selectedItem.id,
      composerScope,
    );
    const baselineHtmlSnapshot = protectedSnap?.html ?? effectiveManualHtml;
    const capturedSel = protectedSnap?.selection ?? capturedSelectionRef.current;
    const baselineDigest = computeContentDigest(baselineHtmlSnapshot);
    const targetKey = threadKey;
    const targetItemId = selectedItem.id;
    const targetVersion = businessVersion;
    const targetExpectedRevision = currentExpectedRevision;

    const requestPayloadObj = {
      requestId,
      agendaId,
      versionNumber: targetVersion,
      itemId: targetItemId,
      action,
      message: cleanMsg,
      contextScope: activeScope,
      provider: chosenModel.provider,
      model: chosenModel.model,
      expectedRevision: targetExpectedRevision,
      contentFingerprint: baselineDigest,
      maxOutputTokens: Math.min(effectiveCap.maxOutputTokens ?? AGENDA_AI_MAX_OUTPUT_TOKENS, AGENDA_AI_MAX_OUTPUT_TOKENS),
      contextDisclosureConfirmed: !scopeRequiresConsent || isScopeConsented || Boolean(opts?.consentConfirmedOverride),
      ...(hasUnsavedWrite ? { dirtyDescriptionConsented: true } : {}),
      itemContext: {
        title: selectedItem.agenda_title ?? "",
        serial: selectedSerial,
        purpose: selectedItem.purpose,
        priority: selectedItem.priority,
        confidentiality: selectedItem.confidentiality,
        proposedDecision: selectedItem.proposed_decision,
        financialImpact: selectedItem.financial_impact,
        currentDescription: baselineHtmlSnapshot,
        fullAgendaOutlineText: activeScope === "full_agenda" ? allOutlineText : undefined,
        authorizedAttachmentIds:
          activeScope === "attachments_authorized" &&
          effectiveCap.attachmentAnalysisEnabled &&
          effectiveCap.permittedContextScopes.includes("attachments_authorized")
            ? linkedDocIds
            : undefined,
      },
    };

    const preflightErr = validateAgendaAiRequestLimits(requestPayloadObj, aiCap);
    if (preflightErr) {
      toast.error(preflightErr);
      setThreadsByKey((prev) => ({
        ...prev,
        [targetKey]: [
          ...(prev[targetKey] ?? []),
          { id: `${requestId}-u`, role: "user", text: cleanMsg },
          {
            id: `${requestId}-a`,
            role: "assistant",
            text: "",
            streaming: false,
            error: preflightErr,
            requestPayload: { action, message: cleanMsg, contextScope: activeScope, modelKey: selectedModel },
          },
        ],
      }));
      if (opts?.restoreProtectedOnDone || instructionModeRef.current) {
        exitAiInstructionModeAndRestore();
      }
      return;
    }

    activeRequestIdRef.current = requestId;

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
      requestPayload: { action, message: cleanMsg, contextScope: activeScope, modelKey: selectedModel },
    };

    setThreadsByKey((prev) => ({
      ...prev,
      [targetKey]: [...(prev[targetKey] ?? []), userTurn, initialAssistantTurn],
    }));

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setStreaming(true);

    try {
      const response = await scopedTransport.generate(requestPayloadObj, {
        signal: controller.signal,
        onChunk: (chunk) => {
          if (!chunk.deltaText || activeRequestIdRef.current !== requestId) return;
          setThreadsByKey((prev) => ({
            ...prev,
            [targetKey]: (prev[targetKey] ?? []).map((t) =>
              t.id === assistantTurnId ? { ...t, text: t.text + chunk.deltaText } : t,
            ),
          }));
        },
      });

      // Ignore stale/out-of-context responses after item switch or cancel
      if (
        controller.signal.aborted ||
        activeRequestIdRef.current !== requestId ||
        currentItemBindingRef.current.itemId !== targetItemId ||
        currentItemBindingRef.current.businessVersion !== targetVersion
      ) {
        return;
      }

      if (response.requestId && response.requestId !== requestId) {
        throw new AgendaAiTransportError(
          "BAD_REQUEST",
          "Mismatched AI response discarded. Please retry.",
          true,
        );
      }

      const safeHtml = sanitizeAgendaHtml(aiMarkdownToSafeHtml(response.text));
      const binding: PendingAiSuggestionBinding = {
        id: requestId,
        agendaId,
        versionNumber: targetVersion,
        itemId: targetItemId,
        userId,
        tenantId,
        expectedRevision: targetExpectedRevision,
        baselineDigest,
        capturedSelection: capturedSel,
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

      // Restore EXACT protected dirty manual description back into the unified editor
      if (opts?.restoreProtectedOnDone || instructionModeRef.current) {
        exitAiInstructionModeAndRestore();
      }
    } catch (error) {
      if (activeRequestIdRef.current === requestId) {
        const errMsg =
          error instanceof AgendaAiTransportError
            ? error.message
            : error instanceof Error
              ? error.message
              : "AI request failed.";
        setThreadsByKey((prev) => ({
          ...prev,
          [targetKey]: (prev[targetKey] ?? []).map((t) =>
            t.id === assistantTurnId ? { ...t, streaming: false, suggestion: undefined, error: errMsg } : t,
          ),
        }));
        // Always restore protected dirty manual description on abort/error
        if (opts?.restoreProtectedOnDone || instructionModeRef.current) {
          exitAiInstructionModeAndRestore();
        }
      }
    } finally {
      if (abortControllerRef.current === controller) abortControllerRef.current = null;
      if (activeRequestIdRef.current === requestId) {
        setStreaming(false);
      }
    }
  };

  const handleApplySuggestion = async (
    turn: ChatTurn,
    behavior: "replace" | "insert",
    opts?: { allowDrifted?: boolean },
  ) => {
    const sug = turn.suggestion;
    if (!sug || !editable) return;
    if (
      !isSuggestionContextCurrent(sug, {
        agendaId,
        versionNumber: businessVersion,
        itemId: selectedItem.id,
        userId,
        tenantId,
        expectedRevision: currentExpectedRevision,
      })
    ) {
      toast.error("Context or revision changed — regenerate or return to the original item & version before applying.");
      return;
    }

    const currentManual = effectiveManualHtml;
    if (hasSuggestionBaselineDrift(sug, currentManual) && !opts?.allowDrifted) {
      toast.error("Description changed since generation. Re-review & unlock apply or regenerate first.");
      return;
    }
    if (instructionMode) {
      exitAiInstructionModeAndRestore();
    }

    let nextHtml: string;
    if (behavior === "replace") {
      nextHtml = sug.contentHtml;
    } else if (
      editor &&
      sug.capturedSelection &&
      sug.capturedSelection.from >= 0 &&
      sug.capturedSelection.to >= sug.capturedSelection.from &&
      sug.capturedSelection.to <= editor.state.doc.content.size &&
      normalizeComparableHtml(currentManual).length > 0
    ) {
      // Selection-aware insertion inside the TipTap document at the captured range
      isProgrammaticSyncRef.current = true;
      editor.commands.setContent(currentManual, { emitUpdate: false });
      const docSize = editor.state.doc.content.size;
      const from = Math.max(0, Math.min(sug.capturedSelection.from, docSize));
      const to = Math.max(from, Math.min(sug.capturedSelection.to, docSize));
      editor.chain().setTextSelection({ from, to }).insertContent(sug.contentHtml).run();
      nextHtml = editor.getHTML();
      isProgrammaticSyncRef.current = false;
    } else {
      nextHtml = appendHtmlParagraphs(currentManual, sug.contentHtml);
    }

    const capturedActorScope = activeActorScopeRef.current;
    const capturedMountEpoch = sessionMountEpochRef.current;
    const capturedItemSlot = activeItemSlotRef.current;
    const capturedVisitGen = slotVisitGenMapRef.current.get(capturedItemSlot) ?? 1;
    const capturedEditSeq = localEditSeqRef.current;
    const capturedItemId = selectedItem.id;
    const capturedAgendaId = agendaId;
    const capturedVersion = businessVersion;
    const capturedScope = composerScope;
    const capturedThreadKey = threadKey;
    const capturedUserId = userId;
    const capturedTenantId = tenantId;
    const capturedManualFingerprint = normalizeComparableHtml(lastManualHtmlRef.current);

    const sanitized = sanitizeAgendaHtml(nextHtml);
    const prevHtml = selectedItem.description ?? "";

    const ok = await onSaveDescription(capturedItemId, sanitized);
    if (!ok) return;
    // Never resurrect confidential drafts, undo entries, or chat turn statuses after unmount, logout, same-user remount, or account switch.
    if (
      !mountedRef.current ||
      activeActorScopeRef.current !== capturedActorScope ||
      sessionMountEpochRef.current !== capturedMountEpoch
    ) {
      return;
    }

    const sameItemStillActive = activeItemSlotRef.current === capturedItemSlot;
    const slotWasRevisited =
      (slotVisitGenMapRef.current.get(capturedItemSlot) ?? 1) !== capturedVisitGen;
    const userMadeNewerLocalEdit =
      localEditSeqRef.current !== capturedEditSeq ||
      (sameItemStillActive &&
        !slotWasRevisited &&
        normalizeComparableHtml(lastManualHtmlRef.current) !== capturedManualFingerprint);

    composerManager.pushUndoSnapshot(capturedAgendaId, capturedVersion, capturedItemId, prevHtml, capturedScope);
    setThreadsByKey((prev) => ({
      ...prev,
      [capturedThreadKey]: (prev[capturedThreadKey] ?? []).map((t) =>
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

    // If user switched away & returned (A->B->A) or edited text while save was in-flight, never overwrite visit #2's buffer or editor.
    if (slotWasRevisited || (sameItemStillActive && userMadeNewerLocalEdit)) {
      return;
    }

    composerManager.setDraft(
      { agendaId: capturedAgendaId, versionNumber: capturedVersion, itemId: capturedItemId, mode: "write", userId: capturedUserId, tenantId: capturedTenantId },
      sanitized,
    );
    if (!sameItemStillActive) return;

    setUndoRevision((r) => r + 1);
    lastManualHtmlRef.current = sanitized;
    setWriteHtml(sanitized);
    setEditorText(htmlToPlainCommandText(sanitized));
    onLiveDescriptionChange?.(capturedItemId, sanitized);
    if (editor) {
      lastSyncedWriteHtmlRef.current = sanitized || "";
      isProgrammaticSyncRef.current = true;
      editor.commands.setContent(sanitized || "", { emitUpdate: false });
      isProgrammaticSyncRef.current = false;
    }
    toast.success(
      behavior === "replace"
        ? (locale === "bn" ? "পরামর্শ বিবরণে প্রয়োগ ও সংরক্ষিত হয়েছে।" : "Suggestion applied and saved to draft.")
        : (locale === "bn" ? "পরামর্শ বিবরণে যুক্ত ও সংরক্ষিত হয়েছে।" : "Suggestion inserted and saved to draft."),
    );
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
        agendaId={agendaId}
        businessVersion={businessVersion}
        selectedItem={selectedItem}
        selectedSerial={selectedSerial}
        isRootSelected={isRootSelected}
        editable={editable}
        locale={locale}
        activeUsers={activeUsers}
        governanceBodyOptions={governanceBodyOptions}
        governanceBodies={governanceBodies}
        itemLinks={itemLinks}
        itemStagedAttachments={(stagedAttachments ?? []).filter((s) => s.agenda_id === selectedItem.id)}
        documents={documents}
        versions={versions}
        saving={saving}
        docBusy={docBusy}
        backendCapabilities={backendCapabilities}
        composerManager={composerManager}
        composerScope={composerScope}
        validationFocus={validationFocus}
        governanceMode={governanceMode}
        onOpenGovernanceStage={onOpenGovernanceStage}
        onEditRecipients={onEditRecipients}
        onMetaDirtyChange={onMetaDirtyChange}
        onSaveItemFields={onSaveItemFields}
        onUploadDocument={onUploadDocument}
        onToggleDocumentLink={onToggleDocumentLink}
        onUnlinkDocument={onUnlinkDocument}
        onPreviewDocument={onPreviewDocument}
        onUnlinkStagedAttachment={onUnlinkStagedAttachment}
        onPreviewStagedAttachment={onPreviewStagedAttachment}
      />

      <AgendaAiConversationPanel
        agendaId={agendaId}
        businessVersion={businessVersion}
        selectedItemId={selectedItem.id}
        composerScope={composerScope}
        currentExpectedRevision={currentExpectedRevision}
        editable={editable}
        locale={locale}
        itemConfidentiality={!isAiPermittedConfidentiality(rootConfidentiality) ? rootConfidentiality : selectedItem.confidentiality}
        fullAgendaAiEligible={fullAgendaAiEligible}
        writeHtml={effectiveManualHtml}
        aiCap={aiCap}
        aiCapLoaded={aiCapLoaded}
        selectedModel={selectedModel}
        contextScope={contextScope}
        contextDisclosureRequired={contextDisclosureRequired}
        contextDisclosureConfirmed={contextDisclosureConfirmed}
        contextPreviewSummary={contextPreviewSummary}
        onConfirmContextDisclosure={() => {
          setConsentedScopeKey(currentConsentKey);
          const pending = pendingConsentPrompt;
          setPendingConsentPrompt(null);
          if (pending) {
            void sendAiPrompt(pending.action, pending.messageText, {
              ...pending.opts,
              consentConfirmedOverride: true,
            });
          }
        }}
        streaming={streaming}
        messages={messages}
        onChangeContextScope={setContextScope}
        onChangeModel={setSelectedModel}
        onRunQuickAction={(action, template) => {
          void sendAiPrompt(action, template);
        }}
        onApplySuggestion={(turn, behavior, opts) => void handleApplySuggestion(turn, behavior, opts)}
        onDiscardSuggestion={handleDiscardSuggestion}
        onRetryRequest={(action, msg, scope, modelKey) =>
          void sendAiPrompt(action, msg, { restoreProtectedOnDone: true, contextScopeOverride: scope, expectedModelKey: modelKey })
        }
      />

      {/* ── Single Persistent Unified Rich-Text & Ask AI Composer ──────────── */}
      <div
        data-testid="unified-bottom-composer"
        data-unified-composer="true"
        data-ai-instruction-mode={isAiCommand ? "true" : "false"}
        style={{
          borderTop: "1px solid var(--color-border)",
          backgroundColor: "var(--color-surface)",
          padding: "10px 12px 12px",
          display: "flex",
          flexDirection: "column",
          flex: "0 0 auto",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 6, flexWrap: "wrap", flexShrink: 0 }}>
          <span style={{ fontSize: "0.73rem", color: isAiCommand ? "var(--color-primary)" : "var(--color-text-secondary)", fontWeight: 600 }}>
            {isAiCommand
              ? (locale === "bn"
                  ? "AI নির্দেশনা মোড (Esc চেপে আপনার লেখা ফিরিয়ে আনুন)"
                  : "AI instruction mode — your draft text is protected (Esc to return)")
              : (locale === "bn"
                  ? "ইউনিফাইড কম্পোজার (Ask AI বা /ai ব্যবহার করুন)"
                  : "Unified Composer (click Ask AI or type /ai)")}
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
            border:
              validationFocus?.itemId === selectedItem.id && validationFocus.fieldKey === "description"
                ? "1.5px solid var(--color-error)"
                : isAiCommand
                  ? "1.5px solid var(--color-primary)"
                  : "1.5px solid var(--color-border)",
            borderRadius: 8,
            overflow: "hidden",
            backgroundColor: "var(--color-input-background)",
            display: "flex",
            flexDirection: "column",
            flex: "0 0 auto",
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

              {isAiCommand ? (
                <button
                  type="button"
                  onClick={exitAiInstructionModeAndRestore}
                  style={smallActionBtnStyle}
                  title={locale === "bn" ? "নির্দেশনা বাতিল করে লেখায় ফিরুন" : "Cancel AI instruction and restore draft"}
                >
                  <X size={11} />
                  <span>{locale === "bn" ? "বাতিল" : "Cancel"}</span>
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="composer-ask-ai-trigger"
                  disabled={!effectiveCap.canAsk}
                  onClick={() => {
                    if (!effectiveCap.available) {
                      toast.info(effectiveCap.reason || "Live AI assistant backend is not configured yet. Manual rich-text writing works normally.");
                      return;
                    }
                    if (!effectiveCap.canAsk) {
                      toast.info(effectiveCap.reason || "Ask AI is not permitted by this workspace's AI policy.");
                      return;
                    }
                    enterAiInstructionMode();
                  }}
                  style={{
                    ...smallActionBtnStyle,
                    opacity: effectiveCap.canAsk ? 1 : 0.5,
                    cursor: effectiveCap.canAsk ? "pointer" : "not-allowed",
                  }}
                  title={copy.askAiMode}
                >
                  <Sparkles size={11} />
                  <span>{copy.askAiMode}</span>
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
              if (e.key === "Escape" && isAiCommand) {
                e.preventDefault();
                if (streaming) {
                  abortControllerRef.current?.abort();
                }
                exitAiInstructionModeAndRestore();
                return;
              }
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && isAiCommand && aiCommandPrompt && !streaming) {
                e.preventDefault();
                void sendAiPrompt("ask", aiCommandPrompt, { restoreProtectedOnDone: true });
              }
            }}
            style={{
              minHeight: 88,
              maxHeight: 180,
              overflowY: "auto",
              padding: "10px 12px",
              fontSize: "0.84rem",
              color: "var(--color-text-primary)",
            }}
          />

          {editable && (
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "6px 8px", borderTop: "1px solid var(--color-border-subtle)", backgroundColor: "var(--color-surface-secondary)" }}>
              <div>
                {isAiCommand ? (
                  <button
                    type="button"
                    onClick={exitAiInstructionModeAndRestore}
                    style={{ border: "none", backgroundColor: "transparent", color: "var(--color-text-secondary)", fontSize: "0.73rem", cursor: "pointer" }}
                  >
                    {locale === "bn" ? "লেখায় ফিরে যান" : "Return to draft"}
                  </button>
                ) : hasUnsavedWrite ? (
                  <button
                    type="button"
                    onClick={() => {
                      const current = selectedItem.description ?? "";
                      lastManualHtmlRef.current = current;
                      setWriteHtml(current);
                      setEditorText(htmlToPlainCommandText(current));
                      composerManager.setDraft(
                        { agendaId, versionNumber: businessVersion, itemId: selectedItem.id, mode: "write", userId, tenantId },
                        current,
                      );
                      onLiveDescriptionChange?.(selectedItem.id, current);
                      if (editor) {
                        lastSyncedWriteHtmlRef.current = current || "";
                        isProgrammaticSyncRef.current = true;
                        editor.commands.setContent(current || "", { emitUpdate: false });
                        isProgrammaticSyncRef.current = false;
                      }
                    }}
                    style={{ border: "none", backgroundColor: "transparent", color: "var(--color-text-secondary)", fontSize: "0.73rem", cursor: "pointer" }}
                  >
                    {locale === "bn" ? "পরিবর্তন বাতিল" : "Discard edit"}
                  </button>
                ) : null}
              </div>

              {streaming ? (
                <Button
                  variant="secondary"
                  size="sm"
                  leadingIcon={StopIcon}
                  onClick={handleStopStreaming}
                >
                  {locale === "bn" ? "থামুন" : "Stop"}
                </Button>
              ) : isAiCommand ? (
                <Button
                  data-testid="composer-send-ai-btn"
                  variant="primary"
                  size="sm"
                  leadingIcon={Send}
                  aria-label={copy.sendAction}
                  disabled={!effectiveCap.canAsk || !aiCommandPrompt || !editable || saving}
                  onClick={() => void sendAiPrompt("ask", aiCommandPrompt, { restoreProtectedOnDone: true })}
                >
                  {copy.sendAction}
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
