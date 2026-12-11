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
  expectedRevision?: string | null;
  baselineDigest?: string;
  capturedSelection?: { from: number; to: number } | null;
  action: string;
  modelId: string;
  contentHtml: string;
  contentText: string;
  createdAt: string;
  status: "ready" | "applied" | "inserted" | "discarded";
}

const BLOCK_BOUNDARY_TAGS = new Set([
  "p",
  "div",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "blockquote",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "pre",
  "hr",
]);

const VOID_TAGS = new Set(["br", "hr", "img", "input", "meta", "link", "col", "area", "base", "embed", "param", "source", "track", "wbr"]);

function canonicalizeTagToken(rawTag: string): { tagName: string; isClosing: boolean; rendered: string } {
  const trimmed = rawTag.trim();
  const isClosing = /^<\s*\//.test(trimmed);
  if (isClosing) {
    const match = /^<\s*\/\s*([a-zA-Z0-9:-]+)/.exec(trimmed);
    const name = (match?.[1] ?? "").toLowerCase();
    return { tagName: name, isClosing: true, rendered: `</${name}>` };
  }
  const match = /^<\s*([a-zA-Z0-9:-]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)\s*>$/.exec(trimmed);
  const name = (match?.[1] ?? "").toLowerCase();
  const attrBody = (match?.[2] ?? "").trim();
  if (!attrBody) {
    return { tagName: name, isClosing: false, rendered: `<${name}>` };
  }
  const attrs: Array<[string, string]> = [];
  const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let attrMatch: RegExpExecArray | null;
  while ((attrMatch = attrRe.exec(attrBody)) !== null) {
    const attrName = attrMatch[1].toLowerCase();
    const attrVal = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? "";
    const hasExplicitVal = attrMatch[2] !== undefined || attrMatch[3] !== undefined || attrMatch[4] !== undefined;
    attrs.push([attrName, hasExplicitVal ? attrVal : ""]);
  }
  attrs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const serializedAttrs = attrs
    .map(([k, v]) => (v !== "" ? `${k}="${v.replace(/"/g, "&quot;")}"` : k))
    .join(" ");
  const selfClosing = VOID_TAGS.has(name) ? "" : "";
  return {
    tagName: name,
    isClosing: false,
    rendered: serializedAttrs ? `<${name} ${serializedAttrs}${selfClosing}>` : `<${name}>`,
  };
}

export function canonicalizeStructuredHtml(rawHtml: string): string {
  const input = (rawHtml ?? "").replace(/\r\n?/g, "\n").trim();
  if (!input) return "";

  const tokens: Array<{ type: "tag" | "text"; raw: string; tagName?: string; isClosing?: boolean }> = [];
  // R5-04: Quote-aware HTML tag tokenizer so '>' inside double- or single-quoted attributes is never split prematurely.
  const tagOrTextRe = /(<(?:[^>"']|"[^"]*"|'[^']*')+>|[^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = tagOrTextRe.exec(input)) !== null) {
    const part = m[1];
    if (part.startsWith("<") && part.endsWith(">")) {
      const parsed = canonicalizeTagToken(part);
      tokens.push({ type: "tag", raw: parsed.rendered, tagName: parsed.tagName, isClosing: parsed.isClosing });
    } else {
      tokens.push({ type: "text", raw: part });
    }
  }

  let preDepth = 0;
  let codeDepth = 0;
  const out: string[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.type === "tag") {
      if (tok.tagName === "pre") {
        preDepth = tok.isClosing ? Math.max(0, preDepth - 1) : preDepth + 1;
      } else if (tok.tagName === "code") {
        codeDepth = tok.isClosing ? Math.max(0, codeDepth - 1) : codeDepth + 1;
      }
      out.push(tok.raw);
      continue;
    }

    // Preserve pre/code whitespace verbatim (newlines + spaces + NBSP).
    if (preDepth > 0 || codeDepth > 0) {
      out.push(tok.raw.replace(/\u00a0/g, "&nbsp;"));
      continue;
    }

    // Outside pre/code: decode NBSP explicitly to &nbsp; sentinel so it never collapses to space.
    const normalizedNbsp = tok.raw.replace(/\u00a0/g, "&nbsp;");

    // Check if this text node is formatting whitespace purely between block boundaries or at document edges.
    const prevTok = i > 0 ? tokens[i - 1] : null;
    const nextTok = i + 1 < tokens.length ? tokens[i + 1] : null;
    const touchesBlockPrev = !prevTok || (prevTok.type === "tag" && BLOCK_BOUNDARY_TAGS.has(prevTok.tagName ?? ""));
    const touchesBlockNext = !nextTok || (nextTok.type === "tag" && BLOCK_BOUNDARY_TAGS.has(nextTok.tagName ?? ""));

    if (/^[ \t\n\f]+$/.test(normalizedNbsp)) {
      if (touchesBlockPrev || touchesBlockNext) {
        // Pure indentation / formatting whitespace adjacent to a block tag boundary
        continue;
      }
      // Meaningful single space separating adjacent inline elements (e.g. <span>a</span> <span>b</span>)
      out.push(" ");
      continue;
    }

    // Preserve NBSP verbatim; collapse only ordinary ASCII whitespace runs [ \t\n\f]+ to a single space.
    let collapsed = normalizedNbsp.replace(/[ \t\n\f]+/g, " ");
    if (touchesBlockPrev) collapsed = collapsed.replace(/^ +/, "");
    if (touchesBlockNext) collapsed = collapsed.replace(/ +$/, "");
    out.push(collapsed);
  }

  const joined = out.join("").trim();
  if (!joined || joined === "<p></p>" || joined === "<p><br></p>") return "";
  return joined;
}

export function normalizeComparableHtml(html: string): string {
  return canonicalizeStructuredHtml(html);
}

/**
 * Compares meaningful sanitized HTML structure deterministically so tag-nesting, pre/code
 * indentation, NBSP, inline element separating spaces, and attribute values are NEVER masked,
 * while tolerating block indentation whitespace and attribute ordering normalized by SQL/TipTap.
 */
export function areCanonicalHtmlEquivalent(expectedHtml: string, actualHtml: string): boolean {
  return canonicalizeStructuredHtml(expectedHtml) === canonicalizeStructuredHtml(actualHtml);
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
  suggestion: Pick<PendingAiSuggestionBinding, "agendaId" | "versionNumber" | "itemId" | "userId" | "tenantId" | "expectedRevision">,
  current: {
    agendaId: string;
    versionNumber: number;
    itemId: string;
    userId?: string;
    tenantId?: string;
    expectedRevision?: string | null;
  },
): boolean {
  if (suggestion.agendaId !== current.agendaId) return false;
  if (suggestion.versionNumber !== current.versionNumber) return false;
  if (suggestion.itemId !== current.itemId) return false;
  if (suggestion.userId && current.userId && suggestion.userId !== current.userId) return false;
  if (suggestion.tenantId && current.tenantId && suggestion.tenantId !== current.tenantId) return false;
  if (
    suggestion.expectedRevision &&
    current.expectedRevision &&
    suggestion.expectedRevision !== current.expectedRevision
  ) {
    return false;
  }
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
 * protected AI-instruction buffers/selections, unsaved metadata patches, per-item baseline revisions,
 * and per-item undo history.
 * Strictly in-memory (never persisted to localStorage).
 */
export class ScopedComposerStateManager {
  private drafts = new Map<string, string>();
  private protectedSnapshots = new Map<string, ProtectedWriteSnapshot>();
  private pendingMetaPatches = new Map<string, Record<string, unknown>>();
  private baselineRevisions = new Map<string, string>();
  private undoStacks = new Map<string, string[]>();
  private writeGenerations = new Map<string, number>();
  private metaGenerations = new Map<string, number>();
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
    this.baselineRevisions.clear();
    this.undoStacks.clear();
    this.writeGenerations.clear();
    this.metaGenerations.clear();
  }

  clearAgendaDrafts(agendaId: string): void {
    for (const map of [
      this.drafts,
      this.protectedSnapshots,
      this.pendingMetaPatches,
      this.baselineRevisions,
      this.undoStacks,
      this.writeGenerations,
      this.metaGenerations,
    ]) {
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

  private bumpGeneration(map: Map<string, number>, scopedItemKey: string): number {
    const next = (map.get(scopedItemKey) ?? 0) + 1;
    map.set(scopedItemKey, next);
    return next;
  }

  setBaselineRevision(
    agendaId: string,
    versionNumber: number,
    itemId: string,
    revision: string | null | undefined,
    scope?: { userId?: string; tenantId?: string },
    options?: { overwrite?: boolean },
  ): void {
    if (!revision) return;
    const key = this.itemScopedKey(agendaId, versionNumber, itemId, scope);
    if (options?.overwrite || !this.baselineRevisions.has(key)) {
      this.baselineRevisions.set(key, revision);
    }
  }

  getBaselineRevision(
    agendaId: string,
    versionNumber: number,
    itemId: string,
    scope?: { userId?: string; tenantId?: string },
  ): string | undefined {
    return this.baselineRevisions.get(this.itemScopedKey(agendaId, versionNumber, itemId, scope));
  }

  clearBaselineRevision(
    agendaId: string,
    versionNumber: number,
    itemId: string,
    scope?: { userId?: string; tenantId?: string },
  ): void {
    this.baselineRevisions.delete(this.itemScopedKey(agendaId, versionNumber, itemId, scope));
  }

  getWriteGeneration(
    agendaId: string,
    versionNumber: number,
    itemId: string,
    scope?: { userId?: string; tenantId?: string },
  ): number {
    return this.writeGenerations.get(this.itemScopedKey(agendaId, versionNumber, itemId, scope)) ?? 0;
  }

  getMetaGeneration(
    agendaId: string,
    versionNumber: number,
    itemId: string,
    scope?: { userId?: string; tenantId?: string },
  ): number {
    return this.metaGenerations.get(this.itemScopedKey(agendaId, versionNumber, itemId, scope)) ?? 0;
  }

  getDraft(params: ComposerDraftKeyParams, fallback = ""): string {
    const key = composerDraftKey(params);
    return this.drafts.has(key) ? this.drafts.get(key)! : fallback;
  }

  setDraft(params: ComposerDraftKeyParams, value: string, baselineRevision?: string | null): void {
    this.drafts.set(composerDraftKey(params), value);
    if (params.mode === "write") {
      const scope = {
        userId: params.userId,
        tenantId: params.tenantId,
      };
      this.bumpGeneration(
        this.writeGenerations,
        this.itemScopedKey(params.agendaId, params.versionNumber, params.itemId, scope),
      );
      if (baselineRevision) {
        this.setBaselineRevision(params.agendaId, params.versionNumber, params.itemId, baselineRevision, scope);
      }
    }
  }

  clearWriteDraftForItem(
    agendaId: string,
    versionNumber: number,
    itemId: string,
    scope?: { userId?: string; tenantId?: string },
  ): void {
    const key = composerDraftKey({
      agendaId,
      versionNumber,
      itemId,
      mode: "write",
      userId: scope?.userId,
      tenantId: scope?.tenantId,
    });
    this.drafts.delete(key);
    const itemKey = this.itemScopedKey(agendaId, versionNumber, itemId, scope);
    this.protectedSnapshots.delete(itemKey);
    if (!this.pendingMetaPatches.has(itemKey)) {
      this.baselineRevisions.delete(itemKey);
    }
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
    baselineRevision?: string | null,
  ): void {
    const key = this.itemScopedKey(agendaId, versionNumber, itemId, scope);
    this.bumpGeneration(this.metaGenerations, key);
    if (!patch || Object.keys(patch).length === 0) {
      this.pendingMetaPatches.delete(key);
      return;
    }
    this.pendingMetaPatches.set(key, patch);
    if (baselineRevision) {
      this.setBaselineRevision(agendaId, versionNumber, itemId, baselineRevision, scope);
    }
  }

  getPendingMetaPatch(
    agendaId: string,
    versionNumber: number,
    itemId: string,
    scope?: { userId?: string; tenantId?: string },
  ): Record<string, unknown> | undefined {
    return this.pendingMetaPatches.get(this.itemScopedKey(agendaId, versionNumber, itemId, scope));
  }

  clearPendingMetaPatchForItem(
    agendaId: string,
    versionNumber: number,
    itemId: string,
    scope?: { userId?: string; tenantId?: string },
  ): void {
    const itemKey = this.itemScopedKey(agendaId, versionNumber, itemId, scope);
    this.pendingMetaPatches.delete(itemKey);
    const writeKey = composerDraftKey({
      agendaId,
      versionNumber,
      itemId,
      mode: "write",
      userId: scope?.userId,
      tenantId: scope?.tenantId,
    });
    if (!this.drafts.has(writeKey)) {
      this.baselineRevisions.delete(itemKey);
    }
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
      const key = this.itemScopedKey(agendaId, versionNumber, itemId, scope);
      this.bumpGeneration(this.metaGenerations, key);
      this.pendingMetaPatches.delete(key);
      const writeKey = composerDraftKey({
        agendaId,
        versionNumber,
        itemId,
        mode: "write",
        userId: scope?.userId,
        tenantId: scope?.tenantId,
      });
      if (!this.drafts.has(writeKey)) {
        this.baselineRevisions.delete(key);
      }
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
      const itemKey = this.itemScopedKey(agendaId, versionNumber, itemId, scope);
      this.bumpGeneration(this.writeGenerations, itemKey);
      const key = composerDraftKey({
        agendaId,
        versionNumber,
        itemId,
        mode: "write",
        userId: scope?.userId,
        tenantId: scope?.tenantId,
      });
      this.drafts.delete(key);
      this.protectedSnapshots.delete(itemKey);
      if (!this.pendingMetaPatches.has(itemKey)) {
        this.baselineRevisions.delete(itemKey);
      }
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
