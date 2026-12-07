export type ComposerMode = "write" | "ai";

export interface ComposerDraftKeyParams {
  agendaId: string;
  versionNumber: number;
  itemId: string;
  mode: ComposerMode;
}

export interface PendingAiSuggestionBinding {
  id: string;
  agendaId: string;
  versionNumber: number;
  itemId: string;
  action: string;
  modelId: string;
  contentHtml: string;
  contentText: string;
  createdAt: string;
  status: "ready" | "applied" | "inserted" | "discarded";
}

export function composerDraftKey(params: ComposerDraftKeyParams): string {
  return `${params.agendaId}::v${params.versionNumber}::${params.itemId}::${params.mode}`;
}

export function isSuggestionContextCurrent(
  suggestion: Pick<PendingAiSuggestionBinding, "agendaId" | "versionNumber" | "itemId">,
  current: { agendaId: string; versionNumber: number; itemId: string },
): boolean {
  return (
    suggestion.agendaId === current.agendaId &&
    suggestion.versionNumber === current.versionNumber &&
    suggestion.itemId === current.itemId
  );
}

/**
 * Pure store helper managing per-item/mode unsent drafts and per-item HTML undo history.
 */
export class ScopedComposerStateManager {
  private drafts = new Map<string, string>();
  private undoStacks = new Map<string, string[]>();

  getDraft(params: ComposerDraftKeyParams, fallback = ""): string {
    const key = composerDraftKey(params);
    return this.drafts.has(key) ? this.drafts.get(key)! : fallback;
  }

  setDraft(params: ComposerDraftKeyParams, value: string): void {
    this.drafts.set(composerDraftKey(params), value);
  }

  hasUnsavedWriteDraft(
    agendaId: string,
    versionNumber: number,
    itemId: string,
    persistedHtml: string,
  ): boolean {
    const key = composerDraftKey({ agendaId, versionNumber, itemId, mode: "write" });
    if (!this.drafts.has(key)) return false;
    return normalizeComparableHtml(this.drafts.get(key)!) !== normalizeComparableHtml(persistedHtml);
  }

  pushUndoSnapshot(agendaId: string, versionNumber: number, itemId: string, previousHtml: string): void {
    const key = `${agendaId}::v${versionNumber}::${itemId}`;
    const stack = this.undoStacks.get(key) ?? [];
    if (stack[stack.length - 1] !== previousHtml) {
      stack.push(previousHtml);
      if (stack.length > 25) stack.shift();
      this.undoStacks.set(key, stack);
    }
  }

  canUndo(agendaId: string, versionNumber: number, itemId: string): boolean {
    const key = `${agendaId}::v${versionNumber}::${itemId}`;
    return (this.undoStacks.get(key)?.length ?? 0) > 0;
  }

  popUndoSnapshot(agendaId: string, versionNumber: number, itemId: string): string | undefined {
    const key = `${agendaId}::v${versionNumber}::${itemId}`;
    const stack = this.undoStacks.get(key);
    if (!stack || stack.length === 0) return undefined;
    return stack.pop();
  }
}

export function normalizeComparableHtml(html: string): string {
  const clean = (html ?? "").trim();
  if (clean === "<p></p>" || clean === "<p><br></p>") return "";
  return clean;
}

export function appendHtmlParagraphs(existingHtml: string, additionHtml: string): string {
  const base = normalizeComparableHtml(existingHtml);
  const add = normalizeComparableHtml(additionHtml);
  if (!base) return add;
  if (!add) return base;
  return `${base}\n${add}`;
}
