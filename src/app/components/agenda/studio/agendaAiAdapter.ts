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
 * Wraps an AgendaAiTransport with per-user capability caching so item navigation
 * inside the Builder does not re-poll capability discovery repeatedly.
 */
export function createSessionScopedAiTransport(
  inner: AgendaAiTransport,
  scopeKey: string,
): AgendaAiTransport {
  let cachedScope = scopeKey;
  let cachedPromise: Promise<AgendaAiCapabilityStatus> | null = null;
  let cachedResult: AgendaAiCapabilityStatus | null = null;

  return {
    getCapabilities(signal?: AbortSignal): Promise<AgendaAiCapabilityStatus> {
      if (cachedScope !== scopeKey) {
        cachedScope = scopeKey;
        cachedPromise = null;
        cachedResult = null;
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
    generate: inner.generate.bind(inner),
  };
}

/**
 * Default runtime frontend adapter for Convay Agenda AI.
 * - Never stores API keys or hits Gemini/OpenAI browser endpoints directly.
 * - Reads advertised capabilities from the authenticated backend Edge Function if configured.
 * - Fails closed when backend capability is absent so manual rich-text writing remains 100% functional.
 */
export function createAuthenticatedAgendaAiTransport(
  endpointPath = "/functions/v1/convay-agenda-ai",
): AgendaAiTransport {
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
        const models = Array.isArray(data.models) ? data.models : [];
        return {
          available: Boolean(data.available) && models.length > 0,
          reason: data.reason,
          models,
          attachmentAnalysisEnabled: Boolean(data.attachmentAnalysisEnabled),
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
      if (signal?.aborted) {
        throw new AgendaAiTransportError("ABORTED", "Generation stopped.", true);
      }
      let res: Response;
      try {
        res = await convayAuth.authenticatedRequest(endpointPath, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(request),
          signal,
        });
      } catch (err) {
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
        while (true) {
          if (signal?.aborted) {
            try {
              await reader.cancel();
            } catch {
              // ignore reader cancel error
            }
            throw new AgendaAiTransportError("ABORTED", "AI response generation stopped.", true);
          }
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith("data:")) continue;
            const payload = trimmed.slice(5).trim();
            if (payload === "[DONE]") continue;
            try {
              const parsed = JSON.parse(payload) as {
                requestId?: string;
                deltaText?: string;
                text?: string;
              };
              if (parsed.requestId && parsed.requestId !== request.requestId) {
                continue;
              }
              const chunkText = parsed.deltaText ?? parsed.text ?? "";
              if (chunkText) {
                assembled += chunkText;
                onChunk?.({ deltaText: chunkText, done: false });
              }
            } catch {
              // ignore malformed SSE keepalives
            }
          }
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
      if (json.requestId && json.requestId !== request.requestId) {
        throw new AgendaAiTransportError(
          "BAD_REQUEST",
          "Stale or mismatched AI response discarded. Please retry.",
          true,
        );
      }
      if (typeof json.text !== "string") {
        throw new AgendaAiTransportError(
          "BAD_REQUEST",
          "Invalid AI response payload returned from backend.",
          true,
        );
      }
      const text = json.text;
      const html = typeof json.html === "string" ? json.html : plainTextToSafeParagraphHtml(text);
      if (text) onChunk?.({ deltaText: text, done: true });
      return {
        requestId: json.requestId ?? request.requestId,
        provider: json.provider ?? request.provider,
        model: json.model ?? request.model,
        text,
        html,
      };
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
