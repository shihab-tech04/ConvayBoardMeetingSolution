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

/**
 * Rev11 Batch 2A: Pre-flight validation enforcing frozen §47/A10 limits and server-advertised policy.
 */
export function validateAgendaAiRequestLimits(
  request: AgendaAiRequest,
  capabilities?: AgendaAiCapabilityStatus | null,
): string | null {
  const maxInstr = Math.min(
    AGENDA_AI_MAX_INSTRUCTION_CHARS,
    capabilities?.maxInstructionChars && capabilities.maxInstructionChars > 0
      ? capabilities.maxInstructionChars
      : AGENDA_AI_MAX_INSTRUCTION_CHARS,
  );
  const maxCtx = Math.min(
    AGENDA_AI_MAX_CONTEXT_CHARS,
    capabilities?.maxContextChars && capabilities.maxContextChars > 0
      ? capabilities.maxContextChars
      : AGENDA_AI_MAX_CONTEXT_CHARS,
  );
  const maxTokens = Math.min(
    AGENDA_AI_MAX_OUTPUT_TOKENS,
    capabilities?.maxOutputTokens && capabilities.maxOutputTokens > 0
      ? capabilities.maxOutputTokens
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

  if (capabilities) {
    if (capabilities.available === false) {
      return capabilities.reason || "AI assistant is unavailable for this workspace. Continue editing manually.";
    }
    if (!Array.isArray(capabilities.models) || capabilities.models.length === 0) {
      return capabilities.reason || "AI assistant is unavailable because no workspace models are advertised. Continue editing manually.";
    }
    if (
      !capabilities.models.some(
        (m) => m.provider === request.provider && m.model === request.model,
      )
    ) {
      return `Selected AI model "${request.provider}/${request.model}" is not advertised by this workspace's server capabilities.`;
    }
    if (
      capabilities.allowedActions !== undefined &&
      (!Array.isArray(capabilities.allowedActions) ||
        capabilities.allowedActions.length === 0 ||
        !capabilities.allowedActions.includes(request.action))
    ) {
      return `AI action "${request.action}" is not permitted by this workspace's server policy.`;
    }
    if (
      capabilities.allowedContextScopes !== undefined &&
      (!Array.isArray(capabilities.allowedContextScopes) ||
        capabilities.allowedContextScopes.length === 0 ||
        !capabilities.allowedContextScopes.includes(request.contextScope))
    ) {
      return `AI context scope "${request.contextScope}" is not permitted by this workspace's server policy.`;
    }
  }

  if (
    request.contextScope === "attachments_authorized" &&
    capabilities &&
    !capabilities.attachmentAnalysisEnabled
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
    getCapabilities(signal?: AbortSignal): Promise<AgendaAiCapabilityStatus> {
      if (cachedScope !== scopeKey) {
        cachedScope = scopeKey;
        cachedPromise = null;
        cachedResult = null;
        limiter.clearScope();
      }
      if (cachedResult) {
        return Promise.resolve(cachedResult);
      }
      if (!cachedPromise) {
        cachedPromise = inner
          .getCapabilities(signal)
          .then((res) => {
            cachedResult = res;
            return res;
          })
          .catch((err) => {
            cachedPromise = null;
            throw err;
          });
      }
      return cachedPromise;
    },
    async generate(request, options): Promise<AgendaAiResponse> {
      const limitErr = validateAgendaAiRequestLimits(request, cachedResult);
      if (limitErr) {
        throw new AgendaAiTransportError("BAD_REQUEST", limitErr, false);
      }
      const gate = limiter.acquire(
        cachedScope,
        request.requestId,
        cachedResult?.rateLimitPerMin ?? AGENDA_AI_RATE_LIMIT_PER_MIN,
      );
      if (!gate.ok) {
        throw new AgendaAiTransportError("QUOTA_EXCEEDED", gate.reason, true);
      }
      const clampedRequest: AgendaAiRequest = {
        ...request,
        maxOutputTokens: Math.min(
          request.maxOutputTokens ?? AGENDA_AI_MAX_OUTPUT_TOKENS,
          cachedResult?.maxOutputTokens ?? AGENDA_AI_MAX_OUTPUT_TOKENS,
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
 * - Fails closed on missing capability, truncated streams without [DONE], malformed SSE chunks,
 *   mismatched requestId chunks, or 60s request deadline expiry.
 */
export function createAuthenticatedAgendaAiTransport(
  endpointPath = "/functions/v1/convay-agenda-ai",
  options?: { timeoutMs?: number },
): AgendaAiTransport {
  const defaultTimeoutMs = Math.min(
    AGENDA_AI_TIMEOUT_MS,
    options?.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : AGENDA_AI_TIMEOUT_MS,
  );

  return {
    async getCapabilities(signal?: AbortSignal): Promise<AgendaAiCapabilityStatus> {
      try {
        const res = await convayAuth.authenticatedRequest(`${endpointPath}?action=capabilities`, {
          method: "GET",
          signal,
        });
        if (res.status === 404 || res.status === 501) {
          return {
            available: false,
            reason: "Live AI assistant backend is not configured yet. Manual rich-text writing works normally.",
            models: [],
            attachmentAnalysisEnabled: false,
          };
        }
        if (res.status === 401 || res.status === 403) {
          return {
            available: false,
            reason: "Your account is not authorized to use AI drafting for this workspace.",
            models: [],
            attachmentAnalysisEnabled: false,
          };
        }
        if (!res.ok) {
          return {
            available: false,
            reason: "AI assistant service is temporarily unavailable. Manual writing remains available.",
            models: [],
            attachmentAnalysisEnabled: false,
          };
        }
        const data = (await res.json()) as Partial<AgendaAiCapabilityStatus>;
        const models = Array.isArray(data.models)
          ? data.models.filter(
              (m): m is AgendaAiModelOption =>
                Boolean(m) &&
                (m.provider === "gemini" || m.provider === "openai") &&
                typeof m.model === "string" &&
                m.model.trim().length > 0 &&
                typeof m.label === "string",
            )
          : [];
        const allowedActions = Array.isArray(data.allowedActions)
          ? data.allowedActions.filter((a): a is AgendaAiAction => typeof a === "string")
          : undefined;
        const allowedContextScopes = Array.isArray(data.allowedContextScopes)
          ? data.allowedContextScopes.filter((s): s is AgendaAiContextScope => typeof s === "string")
          : undefined;
        return {
          available: Boolean(data.available) && models.length > 0,
          reason: data.reason,
          models,
          attachmentAnalysisEnabled: Boolean(data.attachmentAnalysisEnabled),
          ...(allowedActions && allowedActions.length > 0 ? { allowedActions } : {}),
          ...(allowedContextScopes && allowedContextScopes.length > 0 ? { allowedContextScopes } : {}),
          maxInstructionChars:
            typeof data.maxInstructionChars === "number" && data.maxInstructionChars > 0
              ? Math.min(data.maxInstructionChars, AGENDA_AI_MAX_INSTRUCTION_CHARS)
              : AGENDA_AI_MAX_INSTRUCTION_CHARS,
          maxContextChars:
            typeof data.maxContextChars === "number" && data.maxContextChars > 0
              ? Math.min(data.maxContextChars, AGENDA_AI_MAX_CONTEXT_CHARS)
              : AGENDA_AI_MAX_CONTEXT_CHARS,
          maxOutputTokens:
            typeof data.maxOutputTokens === "number" && data.maxOutputTokens > 0
              ? Math.min(data.maxOutputTokens, AGENDA_AI_MAX_OUTPUT_TOKENS)
              : AGENDA_AI_MAX_OUTPUT_TOKENS,
          rateLimitPerMin:
            typeof data.rateLimitPerMin === "number" && data.rateLimitPerMin > 0
              ? Math.min(data.rateLimitPerMin, AGENDA_AI_RATE_LIMIT_PER_MIN)
              : AGENDA_AI_RATE_LIMIT_PER_MIN,
          timeoutMs:
            typeof data.timeoutMs === "number" && data.timeoutMs > 0
              ? Math.min(data.timeoutMs, AGENDA_AI_TIMEOUT_MS)
              : AGENDA_AI_TIMEOUT_MS,
        };
      } catch (error) {
        if (signal?.aborted) {
          throw new AgendaAiTransportError("ABORTED", "Request cancelled.", true);
        }
        void resolveConvaySupabaseUrl();
        return {
          available: false,
          reason:
            error instanceof Error && /session has expired/i.test(error.message)
              ? error.message
              : "Live AI assistant backend is not yet connected. Continue writing manually or retry once configured.",
          models: [],
          attachmentAnalysisEnabled: false,
        };
      }
    },

    async generate(
      request: AgendaAiRequest,
      { signal, onChunk },
    ): Promise<AgendaAiResponse> {
      const limitErr = validateAgendaAiRequestLimits(request);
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
