export type ComposerMode = "write" | "ai";

export interface ComposerDraftKeyParams {
  agendaId: string;
  versionNumber: number;
  itemId: string;
  mode: ComposerMode;
  userId?: string;
  tenantId?: string;
}

export interface ProtectedWriteSnapshot {
  html: string;
  selection?: { from: number; to: number } | null;
}

export interface PendingAiSuggestionBinding {
  id: string;
  agendaId: string;
  versionNumber: number;
  itemId: string;
  userId?: string;
  tenantId?: string;
  baselineDigest?: string;
  capturedSelection?: { from: number; to: number } | null;
  action: string;
  modelId: string;
  contentHtml: string;
  contentText: string;
  createdAt: string;
  status: "ready" | "applied" | "inserted" | "discarded";
}

export function normalizeComparableHtml(html: string): string {
  const clean = (html ?? "").trim();
  if (clean === "<p></p>" || clean === "<p><br></p>") return "";
  return clean;
}

export function computeContentDigest(html: string): string {
  const normalized = normalizeComparableHtml(html);
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${normalized.length}:${(hash >>> 0).toString(16)}`;
}

export function composerDraftKey(params: ComposerDraftKeyParams): string {
  const scopePrefix =
    params.userId || params.tenantId
      ? `${params.tenantId ?? "default"}::${params.userId ?? "anon"}::`
      : "";
  return `${scopePrefix}${params.agendaId}::v${params.versionNumber}::${params.itemId}::${params.mode}`;
}

export function isSuggestionContextCurrent(
  suggestion: Pick<PendingAiSuggestionBinding, "agendaId" | "versionNumber" | "itemId" | "userId" | "tenantId">,
  current: { agendaId: string; versionNumber: number; itemId: string; userId?: string; tenantId?: string },
): boolean {
  if (suggestion.agendaId !== current.agendaId) return false;
  if (suggestion.versionNumber !== current.versionNumber) return false;
  if (suggestion.itemId !== current.itemId) return false;
  if (suggestion.userId && current.userId && suggestion.userId !== current.userId) return false;
  if (suggestion.tenantId && current.tenantId && suggestion.tenantId !== current.tenantId) return false;
  return true;
}

export function hasSuggestionBaselineDrift(
  suggestion: Pick<PendingAiSuggestionBinding, "baselineDigest">,
  currentHtml: string,
): boolean {
  if (!suggestion.baselineDigest) return false;
  return suggestion.baselineDigest !== computeContentDigest(currentHtml);
}

/**
 * Pure store helper managing user/tenant-scoped per-item unsaved write buffers,
 * protected AI-instruction buffers/selections, unsaved metadata patches, and per-item undo history.
 * Strictly in-memory (never persisted to localStorage).
 */
export class ScopedComposerStateManager {
  private drafts = new Map<string, string>();
  private protectedSnapshots = new Map<string, ProtectedWriteSnapshot>();
  private pendingMetaPatches = new Map<string, Record<string, unknown>>();
  private undoStacks = new Map<string, string[]>();
  private activeScopeKey = "";

  setSessionScope(userId?: string, tenantId?: string): void {
    const nextKey = `${tenantId ?? "default"}::${userId ?? "anon"}`;
    if (this.activeScopeKey && this.activeScopeKey !== nextKey) {
      this.clearAll();
    }
    this.activeScopeKey = nextKey;
  }

  clearAll(): void {
    this.drafts.clear();
    this.protectedSnapshots.clear();
    this.pendingMetaPatches.clear();
    this.undoStacks.clear();
  }

  clearAgendaDrafts(agendaId: string): void {
    for (const map of [this.drafts, this.protectedSnapshots, this.pendingMetaPatches, this.undoStacks]) {
      for (const key of Array.from(map.keys())) {
        if (key.includes(`${agendaId}::`)) {
          map.delete(key);
        }
      }
    }
  }

  private itemScopedKey(
    agendaId: string,
    versionNumber: number,
    itemId: string,
    scope?: { userId?: string; tenantId?: string },
  ): string {
    const prefix =
      scope?.userId || scope?.tenantId
        ? `${scope?.tenantId ?? "default"}::${scope?.userId ?? "anon"}::`
        : "";
    return `${prefix}${agendaId}::v${versionNumber}::${itemId}`;
  }

  getDraft(params: ComposerDraftKeyParams, fallback = ""): string {
    const key = composerDraftKey(params);
    return this.drafts.has(key) ? this.drafts.get(key)! : fallback;
  }

  setDraft(params: ComposerDraftKeyParams, value: string): void {
    this.drafts.set(composerDraftKey(params), value);
  }

  // ── Protected Dirty Buffer for AI Instruction Mode (B03) ───────────────────

  setProtectedWriteSnapshot(
    agendaId: string,
    versionNumber: number,
    itemId: string,
    snapshot: ProtectedWriteSnapshot,
    scope?: { userId?: string; tenantId?: string },
  ): void {
    const key = this.itemScopedKey(agendaId, versionNumber, itemId, scope);
    this.protectedSnapshots.set(key, snapshot);
    // Keep canonical "write" draft synced to protected manual HTML so header Save Draft always saves manual HTML
    this.setDraft(
      {
        agendaId,
        versionNumber,
        itemId,
        mode: "write",
        userId: scope?.userId,
        tenantId: scope?.tenantId,
      },
      snapshot.html,
    );
  }

  getProtectedWriteSnapshot(
    agendaId: string,
    versionNumber: number,
    itemId: string,
    scope?: { userId?: string; tenantId?: string },
  ): ProtectedWriteSnapshot | undefined {
    return this.protectedSnapshots.get(this.itemScopedKey(agendaId, versionNumber, itemId, scope));
  }

  clearProtectedWriteSnapshot(
    agendaId: string,
    versionNumber: number,
    itemId: string,
    scope?: { userId?: string; tenantId?: string },
  ): void {
    this.protectedSnapshots.delete(this.itemScopedKey(agendaId, versionNumber, itemId, scope));
  }

  // ── Pending Contextual Metadata Edits (B06) ────────────────────────────────

  setPendingMetaPatch(
    agendaId: string,
    versionNumber: number,
    itemId: string,
    patch: Record<string, unknown> | null,
    scope?: { userId?: string; tenantId?: string },
  ): void {
    const key = this.itemScopedKey(agendaId, versionNumber, itemId, scope);
    if (!patch || Object.keys(patch).length === 0) {
      this.pendingMetaPatches.delete(key);
      return;
    }
    this.pendingMetaPatches.set(key, patch);
  }

  getPendingMetaPatch(
    agendaId: string,
    versionNumber: number,
    itemId: string,
    scope?: { userId?: string; tenantId?: string },
  ): Record<string, unknown> | undefined {
    return this.pendingMetaPatches.get(this.itemScopedKey(agendaId, versionNumber, itemId, scope));
  }

  getAllPendingMetaPatches(
    agendaId: string,
    versionNumber: number,
    itemIds: readonly string[],
    scope?: { userId?: string; tenantId?: string },
  ): Map<string, Record<string, unknown>> {
    const out = new Map<string, Record<string, unknown>>();
    for (const itemId of itemIds) {
      const patch = this.pendingMetaPatches.get(
        this.itemScopedKey(agendaId, versionNumber, itemId, scope),
      );
      if (patch && Object.keys(patch).length > 0) {
        out.set(itemId, patch);
      }
    }
    return out;
  }

  discardAllPendingMetaPatches(
    agendaId: string,
    versionNumber: number,
    itemIds: readonly string[],
    scope?: { userId?: string; tenantId?: string },
  ): void {
    for (const itemId of itemIds) {
      this.pendingMetaPatches.delete(this.itemScopedKey(agendaId, versionNumber, itemId, scope));
    }
  }

  hasUnsavedWriteDraft(
    agendaId: string,
    versionNumber: number,
    itemId: string,
    persistedHtml: string,
    scope?: { userId?: string; tenantId?: string },
  ): boolean {
    const key = composerDraftKey({
      agendaId,
      versionNumber,
      itemId,
      mode: "write",
      userId: scope?.userId,
      tenantId: scope?.tenantId,
    });
    if (!this.drafts.has(key)) return false;
    return normalizeComparableHtml(this.drafts.get(key)!) !== normalizeComparableHtml(persistedHtml);
  }

  /**
   * Returns IDs of all active items in the agenda version whose cached Write draft differs from persisted HTML.
   */
  getDirtyWriteItems(
    agendaId: string,
    versionNumber: number,
    items: readonly { id: string; description?: string | null }[],
    scope?: { userId?: string; tenantId?: string },
  ): string[] {
    const dirty: string[] = [];
    for (const item of items) {
      if (this.hasUnsavedWriteDraft(agendaId, versionNumber, item.id, item.description ?? "", scope)) {
        dirty.push(item.id);
      }
    }
    return dirty;
  }

  discardAllWriteDrafts(
    agendaId: string,
    versionNumber: number,
    itemIds: readonly string[],
    scope?: { userId?: string; tenantId?: string },
  ): void {
    for (const itemId of itemIds) {
      const key = composerDraftKey({
        agendaId,
        versionNumber,
        itemId,
        mode: "write",
        userId: scope?.userId,
        tenantId: scope?.tenantId,
      });
      this.drafts.delete(key);
      this.protectedSnapshots.delete(this.itemScopedKey(agendaId, versionNumber, itemId, scope));
    }
  }

  pushUndoSnapshot(
    agendaId: string,
    versionNumber: number,
    itemId: string,
    previousHtml: string,
    scope?: { userId?: string; tenantId?: string },
  ): void {
    const key = this.itemScopedKey(agendaId, versionNumber, itemId, scope);
    const stack = this.undoStacks.get(key) ?? [];
    if (stack[stack.length - 1] !== previousHtml) {
      stack.push(previousHtml);
      if (stack.length > 25) stack.shift();
      this.undoStacks.set(key, stack);
    }
  }

  canUndo(
    agendaId: string,
    versionNumber: number,
    itemId: string,
    scope?: { userId?: string; tenantId?: string },
  ): boolean {
    const key = this.itemScopedKey(agendaId, versionNumber, itemId, scope);
    return (this.undoStacks.get(key)?.length ?? 0) > 0;
  }

  popUndoSnapshot(
    agendaId: string,
    versionNumber: number,
    itemId: string,
    scope?: { userId?: string; tenantId?: string },
  ): string | undefined {
    const key = this.itemScopedKey(agendaId, versionNumber, itemId, scope);
    const stack = this.undoStacks.get(key);
    if (!stack || stack.length === 0) return undefined;
    return stack.pop();
  }
}

export function appendHtmlParagraphs(existingHtml: string, additionHtml: string): string {
  const base = normalizeComparableHtml(existingHtml);
  const add = normalizeComparableHtml(additionHtml);
  if (!base) return add;
  if (!add) return base;
  return `${base}\n${add}`;
}
