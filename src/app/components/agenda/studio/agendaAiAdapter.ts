import { convayAuth, resolveConvaySupabaseUrl } from "../../../services/supabase/convayAuth";

export type AgendaAiProvider = "gemini" | "openai";

export type AgendaAiAction =
  | "draft_description"
  | "improve_writing"
  | "formalize"
  | "summarize"
  | "expand"
  | "shorten"
  | "fix_grammar"
  | "translate_en"
  | "translate_bn"
  | "ask";

export type AgendaAiContextScope = "current_item" | "full_agenda" | "attachments_authorized";

export const AGENDA_AI_MAX_INSTRUCTION_CHARS = 8000;
export const AGENDA_AI_MAX_CONTEXT_CHARS = 24000;
export const AGENDA_AI_MAX_OUTPUT_TOKENS = 4096;
export const AGENDA_AI_RATE_LIMIT_PER_MIN = 10;
export const AGENDA_AI_TIMEOUT_MS = 60_000;

export const KNOWN_AGENDA_AI_PROVIDERS: ReadonlySet<AgendaAiProvider> = new Set([
  "gemini",
  "openai",
]);

export const KNOWN_AGENDA_AI_ACTIONS: ReadonlySet<AgendaAiAction> = new Set([
  "draft_description",
  "improve_writing",
  "formalize",
  "summarize",
  "expand",
  "shorten",
  "fix_grammar",
  "translate_en",
  "translate_bn",
  "ask",
]);

export const KNOWN_AGENDA_AI_CONTEXT_SCOPES: ReadonlySet<AgendaAiContextScope> = new Set([
  "current_item",
  "full_agenda",
  "attachments_authorized",
]);

export function countUnicodeCodePoints(value: string): number {
  let count = 0;
  for (const _cp of value) {
    count += 1;
  }
  return count;
}

/**
 * Detects unpaired UTF-16 high/low surrogates (invalid UTF-8 sequences) before dispatch.
 */
export function hasLoneUtf16Surrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
        continue;
      }
      return true;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export interface AgendaAiModelOption {
  provider: AgendaAiProvider;
  model: string;
  label: string;
  isDefault?: boolean;
}

export interface AgendaAiCapabilityStatus {
  available: boolean;
  reason?: string;
  models: AgendaAiModelOption[];
  attachmentAnalysisEnabled: boolean;
  /** Server-advertised allowed AI actions (when provided, UI & transport enforce strictly) */
  allowedActions?: AgendaAiAction[];
  /** Server-advertised allowed context scopes */
  allowedContextScopes?: AgendaAiContextScope[];
  maxInstructionChars?: number;
  maxContextChars?: number;
  maxOutputTokens?: number;
  rateLimitPerMin?: number;
  timeoutMs?: number;
}

export interface AgendaAiRequest {
  requestId: string;
  agendaId: string;
  versionNumber: number;
  itemId: string;
  action: AgendaAiAction;
  message: string;
  contextScope: AgendaAiContextScope;
  provider: AgendaAiProvider;
  model: string;
  expectedRevision?: string | null;
  contentFingerprint?: string;
  maxOutputTokens?: number;
  contextDisclosureConfirmed?: boolean;
  /** Explicit user consent when sending unsaved/dirty manual description text to AI */
  dirtyDescriptionConsented?: boolean;
  itemContext: {
    title: string;
    serial: string;
    purpose?: string;
    priority?: string;
    confidentiality?: string;
    proposedDecision?: string;
    financialImpact?: string;
    currentDescription?: string;
    fullAgendaOutlineText?: string;
    authorizedAttachmentIds?: string[];
  };
}

export interface AgendaAiStreamChunk {
  deltaText: string;
  done?: boolean;
}

export interface AgendaAiResponse {
  requestId: string;
  provider: AgendaAiProvider;
  model: string;
  text: string;
  html: string;
}

export type AgendaAiErrorCode =
  | "UNAVAILABLE"
  | "UNAUTHORIZED"
  | "QUOTA_EXCEEDED"
  | "ABORTED"
  | "NETWORK"
  | "BAD_REQUEST";

export class AgendaAiTransportError extends Error {
  readonly code: AgendaAiErrorCode;
  readonly retryable: boolean;
  constructor(code: AgendaAiErrorCode, message: string, retryable = true) {
    super(message);
    this.name = "AgendaAiTransportError";
    this.code = code;
    this.retryable = retryable;
  }
}

export interface AgendaAiTransport {
  getCapabilities: (signal?: AbortSignal) => Promise<AgendaAiCapabilityStatus>;
  generate: (
    request: AgendaAiRequest,
    options: {
      signal?: AbortSignal;
      onChunk?: (chunk: AgendaAiStreamChunk) => void;
    },
  ) => Promise<AgendaAiResponse>;
}

/**
 * Estimates total transmitted context character budget across all itemContext fields.
 */
export function measureAgendaAiContextChars(itemContext: AgendaAiRequest["itemContext"]): number {
  const parts: string[] = [
    itemContext.title ?? "",
    itemContext.serial ?? "",
    itemContext.purpose ?? "",
    itemContext.priority ?? "",
    itemContext.confidentiality ?? "",
    itemContext.proposedDecision ?? "",
    itemContext.financialImpact ?? "",
    itemContext.currentDescription ?? "",
    itemContext.fullAgendaOutlineText ?? "",
    ...(itemContext.authorizedAttachmentIds ?? []),
  ];
  return parts.reduce((acc, s) => acc + countUnicodeCodePoints(s), 0);
}

export interface EffectiveAgendaAiCapabilities {
  available: boolean;
  reason?: string;
  models: AgendaAiModelOption[];
  permittedActions: AgendaAiAction[];
  permittedContextScopes: AgendaAiContextScope[];
  attachmentAnalysisEnabled: boolean;
  canAsk: boolean;
  canInvokeAny: boolean;
  explicitlyEmptyActions: boolean;
  explicitlyEmptyContextScopes: boolean;
  maxInstructionChars?: number;
  maxContextChars?: number;
  maxOutputTokens?: number;
  rateLimitPerMin?: number;
  timeoutMs?: number;
}

export function failClosedAiCapability(reason: string): AgendaAiCapabilityStatus {
  return {
    available: false,
    reason,
    models: [],
    attachmentAnalysisEnabled: false,
    allowedActions: [],
    allowedContextScopes: [],
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseOptionalPositiveLimit(
  rawValue: unknown,
  fieldName: string,
): { ok: true; value?: number } | { ok: false; reason: string } {
  if (rawValue === undefined) {
    return { ok: true, value: undefined };
  }
  if (typeof rawValue !== "number" || !Number.isFinite(rawValue) || rawValue <= 0) {
    return {
      ok: false,
      reason: `AI capabilities contain an invalid "${fieldName}" limit. AI assistance has been disabled.`,
    };
  }
  return { ok: true, value: rawValue };
}

/**
 * Rev26 P0 §5.1: Parses and validates an AI capability status payload fail-closed.
 * Distinguishes:
 * - Omitted optional permission arrays under genuinely supported legacy contracts (`undefined`)
 * - Explicitly empty permission arrays (`[]`) -> preserves `[]` so those operations are denied
 * - Malformed fields/arrays or unknown/unsupported actions, contexts, or providers -> fails closed (`available: false`)
 */
export function parseAgendaAiCapabilitiesResponse(raw: unknown): AgendaAiCapabilityStatus {
  if (!isPlainRecord(raw)) {
    return failClosedAiCapability(
      "Malformed AI capabilities payload received. AI assistance has been disabled.",
    );
  }
  if (typeof raw.available !== "boolean") {
    return failClosedAiCapability(
      "Malformed AI availability status received. AI assistance has been disabled.",
    );
  }
  if (raw.reason !== undefined && typeof raw.reason !== "string") {
    return failClosedAiCapability(
      "Malformed AI capability reason field received. AI assistance has been disabled.",
    );
  }
  const cleanReason =
    typeof raw.reason === "string" && raw.reason.trim().length > 0 ? raw.reason.trim() : undefined;

  if (raw.attachmentAnalysisEnabled !== undefined && typeof raw.attachmentAnalysisEnabled !== "boolean") {
    return failClosedAiCapability(
      "Malformed AI attachment capability flag received. AI assistance has been disabled.",
    );
  }

  const maxInstr = parseOptionalPositiveLimit(raw.maxInstructionChars, "maxInstructionChars");
  if (!maxInstr.ok) return failClosedAiCapability(maxInstr.reason);
  const maxCtx = parseOptionalPositiveLimit(raw.maxContextChars, "maxContextChars");
  if (!maxCtx.ok) return failClosedAiCapability(maxCtx.reason);
  const maxOut = parseOptionalPositiveLimit(raw.maxOutputTokens, "maxOutputTokens");
  if (!maxOut.ok) return failClosedAiCapability(maxOut.reason);
  const rateLimit = parseOptionalPositiveLimit(raw.rateLimitPerMin, "rateLimitPerMin");
  if (!rateLimit.ok) return failClosedAiCapability(rateLimit.reason);
  const timeoutLimit = parseOptionalPositiveLimit(raw.timeoutMs, "timeoutMs");
  if (!timeoutLimit.ok) return failClosedAiCapability(timeoutLimit.reason);

  if (!raw.available) {
    return failClosedAiCapability(
      cleanReason || "AI assistant is unavailable for this workspace. Continue editing manually.",
    );
  }

  if (!Array.isArray(raw.models)) {
    return failClosedAiCapability(
      "Malformed AI model capabilities list received. AI assistance has been disabled.",
    );
  }
  const parsedModels: AgendaAiModelOption[] = [];
  for (const entry of raw.models) {
    if (!isPlainRecord(entry)) {
      return failClosedAiCapability(
        "Malformed AI model option received. AI assistance has been disabled.",
      );
    }
    if (
      typeof entry.provider !== "string" ||
      !KNOWN_AGENDA_AI_PROVIDERS.has(entry.provider as AgendaAiProvider)
    ) {
      return failClosedAiCapability(
        "AI capabilities advertised an unsupported or unknown provider. AI assistance has been disabled.",
      );
    }
    if (typeof entry.model !== "string" || entry.model.trim().length === 0) {
      return failClosedAiCapability(
        "AI capabilities advertised an invalid model identifier. AI assistance has been disabled.",
      );
    }
    if (entry.label !== undefined && (typeof entry.label !== "string" || entry.label.trim().length === 0)) {
      return failClosedAiCapability(
        "AI capabilities advertised an invalid model label. AI assistance has been disabled.",
      );
    }
    if (entry.isDefault !== undefined && typeof entry.isDefault !== "boolean") {
      return failClosedAiCapability(
        "Malformed AI model default flag received. AI assistance has been disabled.",
      );
    }
    const cleanModel = entry.model.trim();
    const cleanLabel = typeof entry.label === "string" ? entry.label.trim() : cleanModel;
    parsedModels.push({
      provider: entry.provider as AgendaAiProvider,
      model: cleanModel,
      label: cleanLabel,
      ...(entry.isDefault !== undefined ? { isDefault: entry.isDefault } : {}),
    });
  }

  let parsedAllowedActions: AgendaAiAction[] | undefined;
  if (raw.allowedActions !== undefined) {
    if (!Array.isArray(raw.allowedActions)) {
      return failClosedAiCapability(
        "Malformed AI allowedActions capability list received. AI assistance has been disabled.",
      );
    }
    const dedupedActions: AgendaAiAction[] = [];
    for (const entry of raw.allowedActions) {
      if (typeof entry !== "string" || !KNOWN_AGENDA_AI_ACTIONS.has(entry as AgendaAiAction)) {
        return failClosedAiCapability(
          "AI capabilities included an unknown or malformed action permission. AI assistance has been disabled.",
        );
      }
      const typed = entry as AgendaAiAction;
      if (!dedupedActions.includes(typed)) {
        dedupedActions.push(typed);
      }
    }
    parsedAllowedActions = dedupedActions;
  }

  let parsedAllowedScopes: AgendaAiContextScope[] | undefined;
  if (raw.allowedContextScopes !== undefined) {
    if (!Array.isArray(raw.allowedContextScopes)) {
      return failClosedAiCapability(
        "Malformed AI allowedContextScopes capability list received. AI assistance has been disabled.",
      );
    }
    const dedupedScopes: AgendaAiContextScope[] = [];
    for (const entry of raw.allowedContextScopes) {
      if (
        typeof entry !== "string" ||
        !KNOWN_AGENDA_AI_CONTEXT_SCOPES.has(entry as AgendaAiContextScope)
      ) {
        return failClosedAiCapability(
          "AI capabilities included an unknown or malformed context scope permission. AI assistance has been disabled.",
        );
      }
      const typed = entry as AgendaAiContextScope;
      if (!dedupedScopes.includes(typed)) {
        dedupedScopes.push(typed);
      }
    }
    parsedAllowedScopes = dedupedScopes;
  }

  if (parsedModels.length === 0) {
    return {
      available: false,
      reason:
        cleanReason ||
        "AI assistant is unavailable because no workspace models are advertised. Continue editing manually.",
      models: [],
      attachmentAnalysisEnabled: false,
      ...(parsedAllowedActions !== undefined ? { allowedActions: parsedAllowedActions } : {}),
      ...(parsedAllowedScopes !== undefined ? { allowedContextScopes: parsedAllowedScopes } : {}),
    };
  }

  const effectiveAttachmentAnalysis =
    raw.attachmentAnalysisEnabled === true &&
    (parsedAllowedScopes === undefined || parsedAllowedScopes.includes("attachments_authorized"));

  return {
    available: true,
    ...(cleanReason ? { reason: cleanReason } : {}),
    models: parsedModels,
    attachmentAnalysisEnabled: effectiveAttachmentAnalysis,
    ...(parsedAllowedActions !== undefined ? { allowedActions: parsedAllowedActions } : {}),
    ...(parsedAllowedScopes !== undefined ? { allowedContextScopes: parsedAllowedScopes } : {}),
    ...(maxInstr.value !== undefined ? { maxInstructionChars: maxInstr.value } : {}),
    ...(maxCtx.value !== undefined ? { maxContextChars: maxCtx.value } : {}),
    ...(maxOut.value !== undefined ? { maxOutputTokens: maxOut.value } : {}),
    ...(rateLimit.value !== undefined ? { rateLimitPerMin: rateLimit.value } : {}),
    ...(timeoutLimit.value !== undefined ? { timeoutMs: timeoutLimit.value } : {}),
  };
}

/**
 * Computes effective runtime permissions for UI controls, request validation, model selection,
 * context scopes, and attachment analysis under identical fail-closed rules.
 */
export function resolveEffectiveAiCapabilities(
  capabilities?: AgendaAiCapabilityStatus | null,
): EffectiveAgendaAiCapabilities {
  const normalized = parseAgendaAiCapabilitiesResponse(capabilities);
  const allLegacyActions: AgendaAiAction[] = [
    ...AGENDA_AI_QUICK_ACTIONS.map((qa) => qa.action),
    "ask",
  ];
  const allLegacyScopes: AgendaAiContextScope[] = normalized.attachmentAnalysisEnabled
    ? ["current_item", "full_agenda", "attachments_authorized"]
    : ["current_item", "full_agenda"];

  if (!normalized.available || normalized.models.length === 0) {
    return {
      available: false,
      reason: normalized.reason,
      models: [],
      permittedActions: [],
      permittedContextScopes: [],
      attachmentAnalysisEnabled: false,
      canAsk: false,
      canInvokeAny: false,
      explicitlyEmptyActions:
        Array.isArray(normalized.allowedActions) && normalized.allowedActions.length === 0,
      explicitlyEmptyContextScopes:
        Array.isArray(normalized.allowedContextScopes) &&
        normalized.allowedContextScopes.length === 0,
    };
  }

  const explicitlyEmptyActions =
    normalized.allowedActions !== undefined && normalized.allowedActions.length === 0;
  const explicitlyEmptyContextScopes =
    normalized.allowedContextScopes !== undefined && normalized.allowedContextScopes.length === 0;

  const permittedActions =
    normalized.allowedActions !== undefined ? [...normalized.allowedActions] : allLegacyActions;

  const rawScopes =
    normalized.allowedContextScopes !== undefined
      ? normalized.allowedContextScopes
      : allLegacyScopes;

  const permittedContextScopes = rawScopes.filter(
    (scope) => scope !== "attachments_authorized" || normalized.attachmentAnalysisEnabled,
  );
  const attachmentAnalysisEnabled =
    normalized.attachmentAnalysisEnabled &&
    permittedContextScopes.includes("attachments_authorized");

  const canInvokeAny =
    permittedActions.length > 0 &&
    permittedContextScopes.length > 0 &&
    normalized.models.length > 0;
  const canAsk = canInvokeAny && permittedActions.includes("ask");

  let reason = normalized.reason;
  if (!reason && (explicitlyEmptyActions || explicitlyEmptyContextScopes || !canInvokeAny)) {
    reason =
      "AI drafting actions or context scopes are disabled by your workspace permissions. Continue editing manually.";
  }

  return {
    available: true,
    reason,
    models: normalized.models,
    permittedActions,
    permittedContextScopes,
    attachmentAnalysisEnabled,
    canAsk,
    canInvokeAny,
    explicitlyEmptyActions,
    explicitlyEmptyContextScopes,
    maxInstructionChars: normalized.maxInstructionChars,
    maxContextChars: normalized.maxContextChars,
    maxOutputTokens: normalized.maxOutputTokens,
    rateLimitPerMin: normalized.rateLimitPerMin,
    timeoutMs: normalized.timeoutMs,
  };
}

/**
 * Pre-flight validation enforcing frozen §47/A10 limits and fail-closed server-advertised policy.
 */
export function validateAgendaAiRequestLimits(
  request: AgendaAiRequest,
  capabilities?: AgendaAiCapabilityStatus | null,
): string | null {
  const normalizedCap =
    capabilities !== undefined && capabilities !== null
      ? parseAgendaAiCapabilitiesResponse(capabilities)
      : null;

  const maxInstr = Math.min(
    AGENDA_AI_MAX_INSTRUCTION_CHARS,
    normalizedCap?.maxInstructionChars && normalizedCap.maxInstructionChars > 0
      ? normalizedCap.maxInstructionChars
      : AGENDA_AI_MAX_INSTRUCTION_CHARS,
  );
  const maxCtx = Math.min(
    AGENDA_AI_MAX_CONTEXT_CHARS,
    normalizedCap?.maxContextChars && normalizedCap.maxContextChars > 0
      ? normalizedCap.maxContextChars
      : AGENDA_AI_MAX_CONTEXT_CHARS,
  );
  const maxTokens = Math.min(
    AGENDA_AI_MAX_OUTPUT_TOKENS,
    normalizedCap?.maxOutputTokens && normalizedCap.maxOutputTokens > 0
      ? normalizedCap.maxOutputTokens
      : AGENDA_AI_MAX_OUTPUT_TOKENS,
  );

  const trimmed = (request.message ?? "").trim();
  if (!trimmed) {
    return "Enter an AI instruction before sending.";
  }
  const fieldsToCheck: Array<string | undefined> = [
    request.message,
    request.itemContext?.title,
    request.itemContext?.serial,
    request.itemContext?.purpose,
    request.itemContext?.priority,
    request.itemContext?.confidentiality,
    request.itemContext?.proposedDecision,
    request.itemContext?.financialImpact,
    request.itemContext?.currentDescription,
    request.itemContext?.fullAgendaOutlineText,
    ...(request.itemContext?.authorizedAttachmentIds ?? []),
  ];
  if (fieldsToCheck.some((f) => typeof f === "string" && hasLoneUtf16Surrogate(f))) {
    return "AI request contains invalid Unicode characters (unpaired UTF-16 surrogate) and cannot be sent.";
  }
  const instrLen = countUnicodeCodePoints(trimmed);
  if (instrLen > maxInstr) {
    return `AI instruction exceeds the ${maxInstr.toLocaleString()} character limit (${instrLen.toLocaleString()} characters).`;
  }

  const ctxLen = measureAgendaAiContextChars(request.itemContext);
  if (ctxLen > maxCtx) {
    return `Selected AI context exceeds the ${maxCtx.toLocaleString()} character limit (${ctxLen.toLocaleString()} characters). Reduce context scope or description size.`;
  }

  if (
    request.maxOutputTokens !== undefined &&
    (!Number.isInteger(request.maxOutputTokens) || request.maxOutputTokens < 1 || request.maxOutputTokens > maxTokens)
  ) {
    return `Requested output tokens must be between 1 and ${maxTokens}.`;
  }

  if (normalizedCap) {
    if (!normalizedCap.available) {
      return (
        normalizedCap.reason ||
        "AI assistant is unavailable for this workspace. Continue editing manually."
      );
    }
    if (!Array.isArray(normalizedCap.models) || normalizedCap.models.length === 0) {
      return (
        normalizedCap.reason ||
        "AI assistant is unavailable because no workspace models are advertised. Continue editing manually."
      );
    }
    if (
      !normalizedCap.models.some(
        (m) => m.provider === request.provider && m.model === request.model,
      )
    ) {
      return `Selected AI model "${request.provider}/${request.model}" is not advertised by this workspace's server capabilities.`;
    }
    if (
      normalizedCap.allowedActions !== undefined &&
      !normalizedCap.allowedActions.includes(request.action)
    ) {
      return `AI action "${request.action}" is not permitted by this workspace's server policy.`;
    }
    if (
      normalizedCap.allowedContextScopes !== undefined &&
      !normalizedCap.allowedContextScopes.includes(request.contextScope)
    ) {
      return `AI context scope "${request.contextScope}" is not permitted by this workspace's server policy.`;
    }
  } else {
    // Even without a capabilities object, reject unknown actions/contexts/providers
    if (!KNOWN_AGENDA_AI_PROVIDERS.has(request.provider)) {
      return `AI provider "${String(request.provider)}" is not supported.`;
    }
    if (!KNOWN_AGENDA_AI_ACTIONS.has(request.action)) {
      return `AI action "${String(request.action)}" is not supported.`;
    }
    if (!KNOWN_AGENDA_AI_CONTEXT_SCOPES.has(request.contextScope)) {
      return `AI context scope "${String(request.contextScope)}" is not supported.`;
    }
  }

  if (
    request.contextScope === "attachments_authorized" &&
    normalizedCap &&
    !normalizedCap.attachmentAnalysisEnabled
  ) {
    return "Authorized attachment analysis is not enabled by the server.";
  }

  if (
    request.contextScope === "attachments_authorized" &&
    (!Array.isArray(request.itemContext.authorizedAttachmentIds) ||
      request.itemContext.authorizedAttachmentIds.filter((id) => typeof id === "string" && id.trim().length > 0).length === 0)
  ) {
    return "Link at least one authorized document before using attachment AI context.";
  }

  if (
    (request.contextScope === "full_agenda" || request.contextScope === "attachments_authorized") &&
    request.contextDisclosureConfirmed !== true
  ) {
    return "Confirm expanded context disclosure before sending this AI request.";
  }

  return null;
}

/**
 * In-memory per-user AI concurrency & rate-limit tracker (1 active generation, 10/min rolling window).
 * Never persisted to localStorage.
 */
export class AgendaAiRateLimiter {
  private readonly timestampsByScope = new Map<string, number[]>();
  private readonly activeByScope = new Map<string, string>();

  acquire(
    scopeKey: string,
    requestId: string,
    maxPerMin = AGENDA_AI_RATE_LIMIT_PER_MIN,
    nowMs = Date.now(),
  ): { ok: true } | { ok: false; reason: string } {
    const active = this.activeByScope.get(scopeKey);
    if (active && active !== requestId) {
      return {
        ok: false,
        reason: "An AI generation is already in progress. Stop or wait for it to finish before starting another.",
      };
    }
    const cutoff = nowMs - 60_000;
    const prev = (this.timestampsByScope.get(scopeKey) ?? []).filter((ts) => ts > cutoff);
    const limit = Math.max(1, Math.min(AGENDA_AI_RATE_LIMIT_PER_MIN, maxPerMin));
    if (prev.length >= limit) {
      this.timestampsByScope.set(scopeKey, prev);
      return {
        ok: false,
        reason: `AI rate limit reached (${limit} requests per minute). Please wait a moment and try again.`,
      };
    }
    prev.push(nowMs);
    this.timestampsByScope.set(scopeKey, prev);
    this.activeByScope.set(scopeKey, requestId);
    return { ok: true };
  }

  release(scopeKey: string, requestId: string): void {
    if (this.activeByScope.get(scopeKey) === requestId) {
      this.activeByScope.delete(scopeKey);
    }
  }

  clearScope(scopeKey?: string): void {
    if (scopeKey) {
      this.timestampsByScope.delete(scopeKey);
      this.activeByScope.delete(scopeKey);
    } else {
      this.timestampsByScope.clear();
      this.activeByScope.clear();
    }
  }
}

/**
 * Wraps an AgendaAiTransport with per-user capability caching, strict limit enforcement,
 * and per-user concurrency/rate limiting (1 active, 10/min) cleared cleanly on scope change.
 */
export function createSessionScopedAiTransport(
  inner: AgendaAiTransport,
  scopeKey: string,
): AgendaAiTransport {
  let cachedScope = scopeKey;
  let cachedPromise: Promise<AgendaAiCapabilityStatus> | null = null;
  let cachedResult: AgendaAiCapabilityStatus | null = null;
  const limiter = new AgendaAiRateLimiter();

  return {
    async getCapabilities(signal?: AbortSignal): Promise<AgendaAiCapabilityStatus> {
      if (cachedScope !== scopeKey) {
        cachedScope = scopeKey;
        cachedPromise = null;
        cachedResult = null;
        limiter.clearScope();
      }
      if (cachedResult) {
        return cachedResult;
      }
      if (!cachedPromise) {
        cachedPromise = inner
          .getCapabilities(signal)
          .then((res) => {
            const normalized = parseAgendaAiCapabilitiesResponse(res);
            cachedResult = normalized;
            return normalized;
          })
          .catch((err) => {
            cachedPromise = null;
            throw err;
          });
      }
      return cachedPromise;
    },
    async generate(request, options): Promise<AgendaAiResponse> {
      if (cachedScope !== scopeKey) {
        cachedScope = scopeKey;
        cachedPromise = null;
        cachedResult = null;
        limiter.clearScope();
      }
      const cap = cachedResult ?? (await this.getCapabilities(options.signal));
      const limitErr = validateAgendaAiRequestLimits(request, cap);
      if (limitErr) {
        throw new AgendaAiTransportError("BAD_REQUEST", limitErr, false);
      }
      const gate = limiter.acquire(
        cachedScope,
        request.requestId,
        cap.rateLimitPerMin ?? AGENDA_AI_RATE_LIMIT_PER_MIN,
      );
      if (!gate.ok) {
        throw new AgendaAiTransportError("QUOTA_EXCEEDED", gate.reason, true);
      }
      const clampedRequest: AgendaAiRequest = {
        ...request,
        maxOutputTokens: Math.min(
          request.maxOutputTokens ?? AGENDA_AI_MAX_OUTPUT_TOKENS,
          cap.maxOutputTokens ?? AGENDA_AI_MAX_OUTPUT_TOKENS,
          AGENDA_AI_MAX_OUTPUT_TOKENS,
        ),
      };
      try {
        return await inner.generate(clampedRequest, options);
      } finally {
        limiter.release(cachedScope, request.requestId);
      }
    },
  };
}

/**
 * Default runtime frontend adapter for Convay Agenda AI.
 * - Never stores API keys or hits Gemini/OpenAI browser endpoints directly.
 * - Reads advertised capabilities from the authenticated backend Edge Function if configured.
 * - Fails closed on missing capability, malformed/unknown permissions, truncated streams without [DONE],
 *   malformed SSE chunks, mismatched requestId chunks, or 60s request deadline expiry.
 */
export function createAuthenticatedAgendaAiTransport(
  endpointPath = "/functions/v1/convay-agenda-ai",
  options?: { timeoutMs?: number },
): AgendaAiTransport {
  const defaultTimeoutMs = Math.min(
    AGENDA_AI_TIMEOUT_MS,
    options?.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : AGENDA_AI_TIMEOUT_MS,
  );
  let lastCapabilities: AgendaAiCapabilityStatus | null = null;

  return {
    async getCapabilities(signal?: AbortSignal): Promise<AgendaAiCapabilityStatus> {
      try {
        const res = await convayAuth.authenticatedRequest(`${endpointPath}?action=capabilities`, {
          method: "GET",
          signal,
        });
        if (res.status === 404 || res.status === 501) {
          lastCapabilities = failClosedAiCapability(
            "Live AI assistant backend is not configured yet. Manual rich-text writing works normally.",
          );
          return lastCapabilities;
        }
        if (res.status === 401 || res.status === 403) {
          lastCapabilities = failClosedAiCapability(
            "Your account is not authorized to use AI drafting for this workspace.",
          );
          return lastCapabilities;
        }
        if (!res.ok) {
          lastCapabilities = failClosedAiCapability(
            "AI assistant service is temporarily unavailable. Manual writing remains available.",
          );
          return lastCapabilities;
        }
        let rawJson: unknown;
        try {
          rawJson = await res.json();
        } catch {
          lastCapabilities = failClosedAiCapability(
            "Malformed JSON in AI capabilities response.",
          );
          return lastCapabilities;
        }
        lastCapabilities = parseAgendaAiCapabilitiesResponse(rawJson);
        return lastCapabilities;
      } catch (error) {
        if (signal?.aborted) {
          throw new AgendaAiTransportError("ABORTED", "Request cancelled.", true);
        }
        void resolveConvaySupabaseUrl();
        lastCapabilities = failClosedAiCapability(
          error instanceof Error && /session has expired/i.test(error.message)
            ? error.message
            : "Live AI assistant backend is not yet connected. Continue writing manually or retry once configured.",
        );
        return lastCapabilities;
      }
    },

    async generate(
      request: AgendaAiRequest,
      { signal, onChunk },
    ): Promise<AgendaAiResponse> {
      const limitErr = validateAgendaAiRequestLimits(request, lastCapabilities);
      if (limitErr) {
        throw new AgendaAiTransportError("BAD_REQUEST", limitErr, false);
      }
      if (signal?.aborted) {
        throw new AgendaAiTransportError("ABORTED", "Generation stopped.", true);
      }

      const deadlineController = new AbortController();
      let timedOut = false;
      const onExternalAbort = () => deadlineController.abort();
      signal?.addEventListener("abort", onExternalAbort, { once: true });
      const timer = setTimeout(() => {
        timedOut = true;
        deadlineController.abort();
      }, defaultTimeoutMs);

      try {
        let res: Response;
        try {
          res = await convayAuth.authenticatedRequest(endpointPath, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ...request,
              stream: true,
              maxOutputTokens: Math.min(request.maxOutputTokens ?? AGENDA_AI_MAX_OUTPUT_TOKENS, AGENDA_AI_MAX_OUTPUT_TOKENS),
            }),
            signal: deadlineController.signal,
          });
        } catch (err) {
          if (timedOut) {
            throw new AgendaAiTransportError(
              "UNAVAILABLE",
              "AI request exceeded the 60-second deadline. Your draft is unchanged; please retry.",
              true,
            );
          }
          if (signal?.aborted || (err instanceof Error && err.name === "AbortError")) {
            throw new AgendaAiTransportError("ABORTED", "AI response generation stopped.", true);
          }
          throw new AgendaAiTransportError(
            "NETWORK",
            err instanceof Error ? err.message : "Network error reaching AI backend.",
            true,
          );
        }

        if (res.status === 401 || res.status === 403) {
          throw new AgendaAiTransportError("UNAUTHORIZED", "You do not have permission to use AI drafting here.", false);
        }
        if (res.status === 429) {
          throw new AgendaAiTransportError("QUOTA_EXCEEDED", "AI usage quota exceeded. Please try again later.", true);
        }
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
          throw new AgendaAiTransportError(
            res.status >= 500 ? "UNAVAILABLE" : "BAD_REQUEST",
            body.message || body.error || "AI service could not complete this request.",
            res.status >= 500,
          );
        }

        const ct = res.headers.get("Content-Type") ?? "";
        if (ct.includes("text/event-stream") && res.body) {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          let assembled = "";
          let sawDone = false;

          const processSseLine = (rawLine: string) => {
            const trimmed = rawLine.trim();
            if (!trimmed || trimmed.startsWith(":") || trimmed.startsWith("event:") || trimmed.startsWith("id:") || trimmed.startsWith("retry:")) {
              return;
            }
            if (!trimmed.startsWith("data:")) {
              throw new AgendaAiTransportError(
                "BAD_REQUEST",
                "Malformed AI SSE frame received. Response discarded.",
                true,
              );
            }
            const payload = trimmed.slice(5).trim();
            if (!payload) return;
            if (payload === "[DONE]") {
              sawDone = true;
              return;
            }
            let parsed: {
              requestId?: string;
              deltaText?: string;
              text?: string;
              error?: string;
              done?: boolean;
            };
            try {
              parsed = JSON.parse(payload) as typeof parsed;
            } catch {
              throw new AgendaAiTransportError(
                "BAD_REQUEST",
                "Malformed JSON in AI SSE stream chunk. Partial response discarded.",
                true,
              );
            }
            if (!parsed || typeof parsed !== "object") {
              throw new AgendaAiTransportError(
                "BAD_REQUEST",
                "Invalid AI SSE chunk payload. Partial response discarded.",
                true,
              );
            }
            if (typeof parsed.error === "string" && parsed.error.trim()) {
              throw new AgendaAiTransportError("UNAVAILABLE", parsed.error.trim(), true);
            }
            if (parsed.requestId !== undefined && parsed.requestId !== request.requestId) {
              throw new AgendaAiTransportError(
                "BAD_REQUEST",
                "Mismatched requestId in AI SSE chunk. Response discarded.",
                true,
              );
            }
            const chunkText = parsed.deltaText ?? parsed.text ?? "";
            if (chunkText) {
              assembled += chunkText;
              onChunk?.({ deltaText: chunkText, done: false });
            }
          };

          try {
            while (true) {
              if (deadlineController.signal.aborted) {
                await reader.cancel().catch(() => undefined);
                if (timedOut) {
                  throw new AgendaAiTransportError(
                    "UNAVAILABLE",
                    "AI stream exceeded the 60-second deadline. Partial output discarded.",
                    true,
                  );
                }
                throw new AgendaAiTransportError("ABORTED", "AI response generation stopped.", true);
              }
              const { value, done } = await reader.read();
              if (done) break;
              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split(/\r?\n/);
              buffer = lines.pop() ?? "";
              for (const line of lines) {
                processSseLine(line);
                if (sawDone) break;
              }
              if (sawDone) break;
            }
            if (!sawDone && buffer.trim()) {
              processSseLine(buffer);
            }
          } catch (streamErr) {
            await reader.cancel().catch(() => undefined);
            if (streamErr instanceof AgendaAiTransportError) throw streamErr;
            if (timedOut) {
              throw new AgendaAiTransportError(
                "UNAVAILABLE",
                "AI stream exceeded the 60-second deadline. Partial output discarded.",
                true,
              );
            }
            if (signal?.aborted) {
              throw new AgendaAiTransportError("ABORTED", "AI response generation stopped.", true);
            }
            throw new AgendaAiTransportError(
              "NETWORK",
              streamErr instanceof Error ? streamErr.message : "AI stream interrupted.",
              true,
            );
          }

          if (!sawDone) {
            throw new AgendaAiTransportError(
              "NETWORK",
              "AI stream ended before completion marker ([DONE]). Truncated output was discarded.",
              true,
            );
          }
          if (!assembled.trim()) {
            throw new AgendaAiTransportError(
              "BAD_REQUEST",
              "AI backend returned an empty response.",
              true,
            );
          }
          onChunk?.({ deltaText: "", done: true });
          return {
            requestId: request.requestId,
            provider: request.provider,
            model: request.model,
            text: assembled,
            html: plainTextToSafeParagraphHtml(assembled),
          };
        }

        const json = (await res.json()) as Partial<AgendaAiResponse>;
        if (!json || typeof json !== "object") {
          throw new AgendaAiTransportError("BAD_REQUEST", "Invalid AI response envelope.", true);
        }
        if (json.requestId !== undefined && json.requestId !== request.requestId) {
          throw new AgendaAiTransportError(
            "BAD_REQUEST",
            "Stale or mismatched AI response discarded. Please retry.",
            true,
          );
        }
        if (typeof json.text !== "string" || !json.text.trim()) {
          throw new AgendaAiTransportError(
            "BAD_REQUEST",
            "Invalid or empty AI response payload returned from backend.",
            true,
          );
        }
        const text = json.text;
        const html = typeof json.html === "string" ? json.html : plainTextToSafeParagraphHtml(text);
        onChunk?.({ deltaText: text, done: true });
        return {
          requestId: json.requestId ?? request.requestId,
          provider: json.provider ?? request.provider,
          model: json.model ?? request.model,
          text,
          html,
        };
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onExternalAbort);
      }
    },
  };
}

export function plainTextToSafeParagraphHtml(text: string): string {
  const escaped = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return escaped
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${p.replace(/\n/g, "<br>")}</p>`)
    .join("");
}

/**
 * Mirrors server-side agenda_studio_ai_gateway confidentiality policy:
 * only empty/default, Public, or Internal items may be sent to AI drafting.
 * Confidential, Strictly Confidential, and legacy Restricted items fail closed.
 */
export function isAiPermittedConfidentiality(level?: string | null): boolean {
  const normalized = (level ?? "").trim().toLowerCase();
  if (!normalized) return true;
  return normalized === "public" || normalized === "internal";
}

export const AGENDA_AI_QUICK_ACTIONS: ReadonlyArray<{
  action: AgendaAiAction;
  label: string;
  labelBn: string;
  promptTemplate: string;
}> = [
  {
    action: "draft_description",
    label: "Draft description",
    labelBn: "খসড়া লিখুন",
    promptTemplate: "Draft a concise, formal board agenda description for this item.",
  },
  {
    action: "improve_writing",
    label: "Improve writing",
    labelBn: "লেখা উন্নত করুন",
    promptTemplate: "Improve clarity, flow, and executive precision of the current description.",
  },
  {
    action: "formalize",
    label: "Formalize",
    labelBn: "আনুষ্ঠানিক করুন",
    promptTemplate: "Rewrite the current description in formal corporate board governance tone.",
  },
  {
    action: "summarize",
    label: "Summarize",
    labelBn: "সংক্ষেপ করুন",
    promptTemplate: "Summarize the key points and proposed decision concisely.",
  },
  {
    action: "expand",
    label: "Expand",
    labelBn: "বিস্তারিত করুন",
    promptTemplate: "Expand the current points with structured rationale and board review considerations.",
  },
  {
    action: "shorten",
    label: "Shorten",
    labelBn: "ছোট করুন",
    promptTemplate: "Condense this description to essential board-ready highlights.",
  },
  {
    action: "fix_grammar",
    label: "Fix grammar",
    labelBn: "ব্যাকরণ ঠিক করুন",
    promptTemplate: "Correct grammar, punctuation, and spelling without changing meaning.",
  },
  {
    action: "translate_bn",
    label: "Translate EN → BN",
    labelBn: "বাংলায় অনুবাদ",
    promptTemplate: "Translate this agenda description into formal standard Bengali.",
  },
  {
    action: "translate_en",
    label: "Translate BN → EN",
    labelBn: "ইংরেজিতে অনুবাদ",
    promptTemplate: "Translate this agenda description into formal corporate English.",
  },
];
