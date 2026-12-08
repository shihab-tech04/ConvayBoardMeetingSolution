import React, { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Copy,
  CornerDownRight,
  RefreshCw,
  Sparkles,
  Trash2,
} from "lucide-react";
import { Button } from "../../buttons/Button";
import {
  AGENDA_AI_QUICK_ACTIONS,
  type AgendaAiAction,
  type AgendaAiCapabilityStatus,
  type AgendaAiContextScope,
} from "./agendaAiAdapter";
import {
  hasSuggestionBaselineDrift,
  isSuggestionContextCurrent,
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

export interface AgendaAiConversationPanelProps {
  agendaId: string;
  businessVersion: number;
  selectedItemId: string;
  composerScope?: { userId?: string; tenantId?: string };
  editable: boolean;
  locale: AgendaUiLocale;
  mode?: "write" | "ai";
  writeHtml: string;
  aiCap: AgendaAiCapabilityStatus;
  aiCapLoaded: boolean;
  selectedModel: string;
  contextScope: AgendaAiContextScope;
  streaming: boolean;
  messages: readonly ChatTurn[];
  onChangeContextScope: (scope: AgendaAiContextScope) => void;
  onChangeModel: (modelKey: string) => void;
  onRunQuickAction: (action: AgendaAiAction, promptTemplate: string) => void;
  onApplySuggestion: (turn: ChatTurn, behavior: "replace" | "insert") => void;
  onDiscardSuggestion: (turnId: string) => void;
  onRetryRequest: (action: AgendaAiAction, message: string) => void;
}

export function AgendaAiConversationPanel({
  agendaId,
  businessVersion,
  selectedItemId,
  composerScope,
  editable,
  locale,
  mode = "write",
  writeHtml,
  aiCap,
  aiCapLoaded,
  selectedModel,
  contextScope,
  streaming,
  messages,
  onChangeContextScope,
  onChangeModel,
  onRunQuickAction,
  onApplySuggestion,
  onDiscardSuggestion,
  onRetryRequest,
}: AgendaAiConversationPanelProps) {
  const copy = AGENDA_STUDIO_COPY[locale].builder;
  const chatBottomRef = useRef<HTMLDivElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const [moreActionsOpen, setMoreActionsOpen] = useState(false);

  useEffect(() => {
    if (chatBottomRef.current && typeof chatBottomRef.current.scrollIntoView === "function") {
      chatBottomRef.current.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  }, [messages.length, streaming]);

  useEffect(() => {
    if (!moreActionsOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreActionsOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMoreActionsOpen(false);
    };
    document.addEventListener("mousedown", onOutside);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onOutside);
      document.removeEventListener("keydown", onKey);
    };
  }, [moreActionsOpen]);

  const primaryActions = AGENDA_AI_QUICK_ACTIONS.slice(0, 2);
  const overflowActions = AGENDA_AI_QUICK_ACTIONS.slice(2);

  const shouldExpandConversation = messages.length > 0 || streaming;
  return (
    <div
      style={{
        flex: shouldExpandConversation ? "1 1 0%" : "0 0 auto",
        overflowY: shouldExpandConversation ? "auto" : "visible",
        padding: "10px 14px",
        display: "flex",
        flexDirection: "column",
        gap: 8,
        minHeight: 0,
      }}
    >
      {/* Compact 1-Line AI Context & Capability Strip — only shown when AI is available or user is inspecting AI mode */}
      {(aiCap.available || mode === "ai") && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            flexWrap: "wrap",
            padding: "7px 10px",
            borderRadius: 8,
            backgroundColor: "var(--color-surface-secondary)",
            border: "1px solid var(--color-border-subtle)",
            fontSize: "0.73rem",
          }}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontWeight: 600, color: "var(--color-text-primary)" }}>
            <Sparkles size={13} style={{ color: "var(--color-primary)" }} aria-hidden="true" />
            <span>{locale === "bn" ? "এজেন্ডা রচনা সহায়ক" : "Agenda Writing Assistant"}</span>
          </span>
          {aiCap.available && (
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <select
                aria-label="AI context scope"
                value={contextScope}
                onChange={(e) => onChangeContextScope(e.target.value as AgendaAiContextScope)}
                style={{
                  border: "1px solid var(--color-border)",
                  borderRadius: 5,
                  padding: "2px 6px",
                  fontSize: "0.72rem",
                  backgroundColor: "var(--color-surface)",
                  color: "var(--color-text-primary)",
                }}
              >
                <option value="current_item">
                  {locale === "bn" ? "প্রেক্ষাপট: বর্তমান আইটেম" : "Context: Current item"}
                </option>
                <option value="full_agenda">
                  {locale === "bn" ? "প্রেক্ষাপট: সম্পূর্ণ এজেন্ডা" : "Context: Full agenda outline"}
                </option>
                {aiCap.attachmentAnalysisEnabled && (
                  <option value="attachments_authorized">
                    {locale === "bn" ? "প্রেক্ষাপট: অনুমোদিত সংযুক্তি" : "Context: Authorized attachments"}
                  </option>
                )}
              </select>

              {aiCap.models.length > 0 && (
                <select
                  aria-label="AI model"
                  value={selectedModel}
                  onChange={(e) => onChangeModel(e.target.value)}
                  style={{
                    border: "1px solid var(--color-border)",
                    borderRadius: 5,
                    padding: "2px 6px",
                    fontSize: "0.72rem",
                    backgroundColor: "var(--color-surface)",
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
          )}
        </div>
      )}

      {/* When AI backend is unconfigured: single compact status notice without redundant instructional box */}
      {aiCapLoaded && !aiCap.available ? (
        <div
          role="status"
          style={{
            padding: "7px 10px",
            borderRadius: 6,
            border: "1px solid var(--color-border)",
            backgroundColor: "var(--color-background-subtle)",
            fontSize: "0.74rem",
            color: "var(--color-text-secondary)",
          }}
        >
          {locale === "bn" && (!aiCap.reason || aiCap.reason.startsWith("Live AI"))
            ? "লাইভ AI সহকারী ব্যাকএন্ড এখনো সংযুক্ত নয়। নিচের ইউনিফাইড কম্পোজারে সরাসরি বিবরণ লিখুন।"
            : aiCap.reason || "Live AI drafting backend is not configured yet. Author rich text directly in the unified composer below (or type /ai <prompt> once AI is enabled)."}
        </div>
      ) : aiCap.available ? (
        /* Economical AI quick actions: 2 visible + More AI actions menu (§2B) */
        <div ref={moreMenuRef} style={{ position: "relative", display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
          {primaryActions.map((qa) => (
            <button
              key={qa.action}
              type="button"
              disabled={streaming || !editable}
              onClick={() => onRunQuickAction(qa.action, qa.promptTemplate)}
              style={quickBtnStyle(editable && !streaming)}
            >
              {locale === "bn" ? qa.labelBn : qa.label}
            </button>
          ))}
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={moreActionsOpen}
            disabled={streaming || !editable}
            onClick={() => setMoreActionsOpen((o) => !o)}
            style={quickBtnStyle(editable && !streaming)}
          >
            <span>{locale === "bn" ? "আরও AI বিকল্প" : "More AI actions"}</span>
            <ChevronDown size={11} />
          </button>

          {moreActionsOpen && editable && (
            <div
              role="menu"
              style={{
                position: "absolute",
                top: "100%",
                left: 0,
                marginTop: 4,
                minWidth: 190,
                backgroundColor: "var(--color-surface)",
                border: "1px solid var(--color-border)",
                borderRadius: 8,
                boxShadow: "var(--shadow-md)",
                padding: 4,
                zIndex: 45,
              }}
            >
              {overflowActions.map((qa) => (
                <button
                  key={qa.action}
                  type="button"
                  role="menuitem"
                  disabled={streaming}
                  onClick={() => {
                    setMoreActionsOpen(false);
                    onRunQuickAction(qa.action, qa.promptTemplate);
                  }}
                  style={overflowMenuItemStyle}
                >
                  {locale === "bn" ? qa.labelBn : qa.label}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : null}

      {/* Conversation History & Pending Reviewable Suggestions */}
      {messages.length === 0 ? (
        aiCap.available ? (
          <div style={{ margin: "auto 0", textAlign: "center", padding: "12px 10px", color: "var(--color-text-secondary)", fontSize: "0.78rem", lineHeight: 1.5 }}>
            {locale === "bn"
              ? "এই আইটেমের জন্য পর্যালোচনাযোগ্য AI খসড়া তৈরি করতে উপরের দ্রুত বিকল্প বা নিচের প্রম্পট ব্যবহার করুন।"
              : "Use the quick actions above or prompt below to generate reviewable suggestions for this item."}
          </div>
        ) : null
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
                    backgroundColor: "var(--color-primary)",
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
          const staleContext =
            sug &&
            !isSuggestionContextCurrent(sug, {
              agendaId,
              versionNumber: businessVersion,
              itemId: selectedItemId,
              userId: composerScope?.userId,
              tenantId: composerScope?.tenantId,
            });
          const drifted = sug ? hasSuggestionBaselineDrift(sug, writeHtml) : false;

          return (
            <div
              key={turn.id}
              style={{
                padding: "10px 12px",
                borderRadius: 10,
                border: "1px solid var(--color-border)",
                backgroundColor: "var(--color-surface-secondary)",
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
                        onClick={() => onRetryRequest(turn.requestPayload!.action, turn.requestPayload!.message)}
                      >
                        {locale === "bn" ? "পুনরায় চেষ্টা" : "Retry"}
                      </Button>
                    </div>
                  )}
                </div>
              ) : (
                <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                  {turn.text || (turn.streaming ? (locale === "bn" ? "উত্তর তৈরি হচ্ছে…" : "Generating response…") : "")}
                </div>
              )}

              {sug && sug.status !== "discarded" && !turn.streaming && (
                <div style={{ marginTop: 8, paddingTop: 8, borderTop: "1px solid var(--color-border-subtle)", display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                  {staleContext && (
                    <span style={{ width: "100%", fontSize: "0.72rem", color: "var(--color-warning)" }}>
                      {locale === "bn"
                        ? "অন্য আইটেম বা সংস্করণের জন্য তৈরি। প্রয়োগ করতে সেই আইটেমে ফিরে যান।"
                        : "Generated for a different item/version. Return to that item to apply."}
                    </span>
                  )}
                  {!staleContext && drifted && (
                    <span style={{ width: "100%", fontSize: "0.72rem", color: "var(--color-warning)" }}>
                      {locale === "bn"
                        ? "খসড়া তৈরির পর বিবরণ পরিবর্তিত হয়েছে। প্রয়োগ করলে বর্তমান লেখা প্রতিস্থাপিত হবে।"
                        : "Description changed since this suggestion was generated. Applying replaces your current text."}
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={!editable || staleContext}
                    onClick={() => onApplySuggestion(turn, "replace")}
                    style={smallPrimaryBtnStyle(Boolean(editable && !staleContext))}
                  >
                    <Check size={11} /> {copy.applySuggestion}
                  </button>
                  <button
                    type="button"
                    disabled={!editable || staleContext}
                    onClick={() => onApplySuggestion(turn, "insert")}
                    style={quickBtnStyle(Boolean(editable && !staleContext))}
                  >
                    <CornerDownRight size={11} /> {copy.insertSuggestion}
                  </button>
                  <button
                    type="button"
                    onClick={() => onDiscardSuggestion(turn.id)}
                    style={quickBtnStyle(true)}
                  >
                    <Trash2 size={11} /> {copy.discardSuggestion}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(turn.text);
                      toast.success("Copied to clipboard.");
                    }}
                    style={quickBtnStyle(true)}
                  >
                    <Copy size={11} /> {copy.copySuggestion}
                  </button>
                  {turn.requestPayload && aiCap.available && (
                    <button
                      type="button"
                      onClick={() => onRetryRequest(turn.requestPayload!.action, turn.requestPayload!.message)}
                      style={quickBtnStyle(true)}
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
  );
}

function quickBtnStyle(enabled: boolean): React.CSSProperties {
  return {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    padding: "4px 9px",
    borderRadius: 6,
    border: "1px solid var(--color-border)",
    backgroundColor: "var(--color-surface)",
    color: enabled ? "var(--color-text-primary)" : "var(--color-text-muted)",
    fontSize: "0.72rem",
    fontWeight: 500,
    cursor: enabled ? "pointer" : "not-allowed",
  };
}

const overflowMenuItemStyle: React.CSSProperties = {
  display: "block",
  width: "100%",
  textAlign: "left",
  padding: "6px 10px",
  borderRadius: 5,
  border: "none",
  backgroundColor: "transparent",
  fontSize: "0.75rem",
  color: "var(--color-text-primary)",
  cursor: "pointer",
};

function smallPrimaryBtnStyle(enabled: boolean): React.CSSProperties {
  return {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    padding: "4px 9px",
    borderRadius: 5,
    border: "none",
    backgroundColor: enabled ? "var(--color-primary)" : "var(--color-border)",
    color: "var(--color-text-on-primary)",
    fontSize: "0.72rem",
    fontWeight: 600,
    cursor: enabled ? "pointer" : "not-allowed",
  };
}
