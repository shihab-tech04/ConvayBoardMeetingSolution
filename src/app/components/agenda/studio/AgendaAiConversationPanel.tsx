import React, { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Copy,
  CornerDownRight,
  RefreshCw,
  Settings,
  Sparkles,
  Trash2,
} from "lucide-react";
import { Button } from "../../buttons/Button";
import {
  AGENDA_AI_QUICK_ACTIONS,
  isAiPermittedConfidentiality,
  resolveEffectiveAiCapabilities,
  type AgendaAiAction,
  type AgendaAiCapabilityStatus,
  type AgendaAiContextScope,
} from "./agendaAiAdapter";
import {
  isLiveWebOrCurrentFactsQuestion,
  parseSafeAiMarkdownBlocks,
  type SafeAiInlineToken,
} from "./agendaAiMarkdown";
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
    modelKey?: string;
  };
}

export interface AgendaAiConversationPanelProps {
  agendaId: string;
  businessVersion: number;
  selectedItemId: string;
  composerScope?: { userId?: string; tenantId?: string };
  currentExpectedRevision?: string | null;
  editable: boolean;
  locale: AgendaUiLocale;
  mode?: "write" | "ai";
  itemConfidentiality?: string;
  fullAgendaAiEligible?: boolean;
  writeHtml: string;
  aiCap: AgendaAiCapabilityStatus;
  aiCapLoaded: boolean;
  selectedModel: string;
  contextScope: AgendaAiContextScope;
  contextDisclosureRequired?: boolean;
  contextDisclosureConfirmed?: boolean;
  contextPreviewSummary?: string;
  onConfirmContextDisclosure?: () => void;
  streaming: boolean;
  messages: readonly ChatTurn[];
  onChangeContextScope: (scope: AgendaAiContextScope) => void;
  onChangeModel: (modelKey: string) => void;
  onRunQuickAction: (action: AgendaAiAction, promptTemplate: string) => void;
  onApplySuggestion: (turn: ChatTurn, behavior: "replace" | "insert", opts?: { allowDrifted?: boolean }) => void;
  onDiscardSuggestion: (turnId: string) => void;
  onRetryRequest: (action: AgendaAiAction, message: string, contextScope?: AgendaAiContextScope, modelKey?: string) => void;
}

export function AgendaAiConversationPanel({
  agendaId,
  businessVersion,
  selectedItemId,
  composerScope,
  currentExpectedRevision,
  editable,
  locale,
  mode = "write",
  itemConfidentiality,
  fullAgendaAiEligible = true,
  writeHtml,
  aiCap,
  aiCapLoaded,
  selectedModel,
  contextScope,
  contextDisclosureRequired = false,
  contextDisclosureConfirmed = true,
  contextPreviewSummary,
  onConfirmContextDisclosure,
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
  const settingsRef = useRef<HTMLDivElement>(null);
  const [moreActionsOpen, setMoreActionsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [unlockedDriftByTurnId, setUnlockedDriftByTurnId] = useState<Record<string, string>>({});

  useEffect(() => {
    setUnlockedDriftByTurnId({});
  }, [agendaId, businessVersion, selectedItemId, composerScope?.userId, composerScope?.tenantId]);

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

  useEffect(() => {
    if (!settingsOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (settingsRef.current && !settingsRef.current.contains(e.target as Node)) {
        setSettingsOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSettingsOpen(false);
    };
    document.addEventListener("mousedown", onOutside);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onOutside);
      document.removeEventListener("keydown", onKey);
    };
  }, [settingsOpen]);

  const effectiveCap = resolveEffectiveAiCapabilities(aiCap);
  const confidentialityAllowed = isAiPermittedConfidentiality(itemConfidentiality);
  const permittedActions = AGENDA_AI_QUICK_ACTIONS.filter((qa) =>
    effectiveCap.permittedActions.includes(qa.action),
  );
  const PRIMARY_ORDER: AgendaAiAction[] = ["draft_description", "improve_writing", "summarize"];
  const primaryActions = PRIMARY_ORDER
    .map((act) => permittedActions.find((qa) => qa.action === act))
    .filter((qa): qa is (typeof permittedActions)[number] => Boolean(qa));
  const primarySet = new Set(primaryActions.map((qa) => qa.action));
  const overflowActions = permittedActions.filter((qa) => !primarySet.has(qa.action));
  const canUseCurrentItem = effectiveCap.permittedContextScopes.includes("current_item");
  const canUseFullAgenda = effectiveCap.permittedContextScopes.includes("full_agenda") && fullAgendaAiEligible;
  const canUseAttachments =
    effectiveCap.attachmentAnalysisEnabled &&
    effectiveCap.permittedContextScopes.includes("attachments_authorized");
  const canInvokeQuickActions =
    effectiveCap.canInvokeAny && permittedActions.length > 0 && confidentialityAllowed;
  const selectedScopeRevokedByPolicy =
    aiCapLoaded &&
    effectiveCap.available &&
    effectiveCap.canInvokeAny &&
    !effectiveCap.permittedContextScopes.includes(contextScope);
  const fullAgendaBlockedByConfidentiality =
    aiCapLoaded &&
    effectiveCap.available &&
    effectiveCap.canInvokeAny &&
    contextScope === "full_agenda" &&
    !fullAgendaAiEligible &&
    effectiveCap.permittedContextScopes.includes("full_agenda");
  const isSelectedContextPermitted =
    effectiveCap.permittedContextScopes.includes(contextScope) && (contextScope !== "full_agenda" || fullAgendaAiEligible);
  const activeContextScopeValue = isSelectedContextPermitted ? contextScope : undefined;
  const selectedModelKnown =
    !selectedModel || effectiveCap.models.some((m) => `${m.provider}:${m.model}` === selectedModel);
  const selectedModelUnavailable =
    aiCapLoaded && effectiveCap.available && effectiveCap.models.length > 0 && !selectedModelKnown;
  const hasLiveWebQuestion = messages.some(
    (m) => m.role === "user" && isLiveWebOrCurrentFactsQuestion(m.text),
  );

  return (
    <div
      style={{
        flex: "1 1 0%",
        overflowY: "auto",
        padding: "10px 14px",
        display: "flex",
        flexDirection: "column",
        gap: 8,
        minHeight: 0,
      }}
    >
      {/* Compact 1-Line AI Header Strip with collapsible Settings popover */}
      {(effectiveCap.available || mode === "ai") && (
        <div ref={settingsRef} style={{ position: "relative" }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "0.5rem",
              flexWrap: "wrap",
              padding: "0.375rem 0.625rem",
              borderRadius: "var(--radius-md)",
              backgroundColor: "var(--color-surface-secondary)",
              border: "1px solid var(--color-border-subtle)",
              fontSize: "0.78rem",
            }}
          >
            <h3 style={{ margin: 0, display: "inline-flex", alignItems: "center", gap: "0.375rem", fontSize: "0.8rem", fontWeight: 600, color: "var(--color-text-primary)" }}>
              <Sparkles size={13} style={{ color: "var(--color-primary)" }} aria-hidden="true" />
              {locale === "bn" ? "এজেন্ডা রচনা সহায়ক" : "Agenda Assistant"}
            </h3>

            {effectiveCap.available && (
              <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                <p style={{ margin: 0, fontSize: "0.75rem", color: "var(--color-text-secondary)" }}>
                  {!isSelectedContextPermitted
                    ? (locale === "bn" ? "পরিসর অনুপলব্ধ" : "Scope unavailable")
                    : activeContextScopeValue === "full_agenda"
                      ? (locale === "bn" ? "সম্পূর্ণ এজেন্ডা" : "Full agenda")
                      : activeContextScopeValue === "attachments_authorized"
                        ? (locale === "bn" ? "সংযুক্তি" : "Attachments")
                        : (locale === "bn" ? "বর্তমান আইটেম" : "Current item")}
                </p>
                <Button
                  variant="secondary"
                  size="xs"
                  leadingIcon={Settings}
                  data-testid="ai-settings-toggle"
                  aria-expanded={settingsOpen}
                  aria-controls="ai-settings-panel"
                  onClick={() => setSettingsOpen((o) => !o)}
                >
                  {locale === "bn" ? "সেটিংস" : "Settings"}
                </Button>
              </div>
            )}
          </div>

          {effectiveCap.available && settingsOpen && (
            <div
              id="ai-settings-panel"
              data-testid="ai-settings-panel"
              role="region"
              aria-label={locale === "bn" ? "AI সেটিংস" : "AI settings"}
              style={{
                marginTop: 6,
                padding: "10px 12px",
                borderRadius: "var(--radius-md)",
                border: "1px solid var(--color-border)",
                backgroundColor: "var(--color-surface)",
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                {effectiveCap.permittedContextScopes.length > 0 ? (
                  <label className="studio-field" style={{ minWidth: "11.25rem", flex: "1 1 11.25rem" }}>
                    <p className="studio-field__label" style={{ margin: 0 }}>{locale === "bn" ? "প্রেক্ষাপটের পরিসর" : "Context scope"}</p>
                    <select
                      aria-label="AI context scope"
                      value={selectedScopeRevokedByPolicy || fullAgendaBlockedByConfidentiality ? contextScope : (activeContextScopeValue ?? "")}
                      onChange={(e) => onChangeContextScope(e.target.value as AgendaAiContextScope)}
                      className="studio-select studio-select--compact"
                    >
                      {!activeContextScopeValue && !selectedScopeRevokedByPolicy && !fullAgendaBlockedByConfidentiality && (
                        <option value="" disabled>{locale === "bn" ? "পরিসর নির্বাচন করুন" : "Select a permitted scope"}</option>
                      )}
                      {selectedScopeRevokedByPolicy && (
                        <option value={contextScope} disabled>
                          {contextScope === "full_agenda"
                            ? (locale === "bn" ? "সম্পূর্ণ এজেন্ডা (অনুমোদিত নয়)" : "Full agenda outline (Unavailable)")
                            : contextScope === "attachments_authorized"
                              ? (locale === "bn" ? "অনুমোদিত সংযুক্তি (অনুমোদিত নয়)" : "Authorized attachments (Unavailable)")
                              : (locale === "bn" ? "বর্তমান আইটেম (অনুমোদিত নয়)" : "Current item (Unavailable)")}
                        </option>
                      )}
                      {canUseCurrentItem && (
                        <option value="current_item">
                          {locale === "bn" ? "বর্তমান আইটেম" : "Current item"}
                        </option>
                      )}
                      {canUseFullAgenda && (
                        <option value="full_agenda">
                          {locale === "bn" ? "সম্পূর্ণ এজেন্ডা" : "Full agenda outline"}
                        </option>
                      )}
                      {effectiveCap.permittedContextScopes.includes("full_agenda") && !fullAgendaAiEligible && (
                        <option value="full_agenda" disabled>
                          {locale === "bn"
                            ? "সম্পূর্ণ এজেন্ডা (গোপনীয় আইটেমের কারণে অনুপলব্ধ)"
                            : "Full agenda outline (Blocked — confidential item)"}
                        </option>
                      )}
                      {canUseAttachments && (
                        <option value="attachments_authorized">
                          {locale === "bn" ? "অনুমোদিত সংযুক্তি" : "Authorized attachments"}
                        </option>
                      )}
                    </select>
                  </label>
                ) : null}

                {effectiveCap.models.length > 0 && (
                  <label className="studio-field" style={{ minWidth: "11.25rem", flex: "1 1 11.25rem" }}>
                    <p className="studio-field__label" style={{ margin: 0 }}>{locale === "bn" ? "মডেল" : "Model"}</p>
                    <select
                      aria-label="AI model"
                      value={selectedModel}
                      onChange={(e) => onChangeModel(e.target.value)}
                      className="studio-select studio-select--compact"
                    >
                      {selectedModelUnavailable && (
                        <option value={selectedModel} disabled>
                          {selectedModel} ({locale === "bn" ? "অনুপলব্ধ" : "Unavailable"})
                        </option>
                      )}
                      {effectiveCap.models.map((m) => (
                        <option key={`${m.provider}:${m.model}`} value={`${m.provider}:${m.model}`}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>

              <div
                style={{
                  borderTop: "1px solid var(--color-border-subtle)",
                  paddingTop: "0.375rem",
                  display: "flex",
                  flexDirection: "column",
                  gap: "0.1875rem",
                }}
              >
                <p
                  style={{
                    margin: 0,
                    fontSize: "0.75rem",
                    color: "var(--color-text-muted)",
                    lineHeight: 1.45,
                  }}
                >
                  {locale === "bn"
                    ? "নীতি: শুধুমাত্র Public/Internal আইটেমের জন্য AI খসড়া অনুমোদিত। লাইভ ওয়েব সার্চ সক্রিয় নয়।"
                    : "Policy: AI drafting is limited to Public and Internal items only. Live web search is not enabled."}
                </p>
                {!canUseAttachments && (
                  <p
                    data-testid="ai-attachments-disabled-note"
                    style={{
                      margin: 0,
                      fontSize: "0.75rem",
                      color: "var(--color-text-muted)",
                      lineHeight: 1.45,
                    }}
                  >
                    {locale === "bn"
                      ? "সংযুক্তি বিশ্লেষণ বর্তমানে এই ওয়ার্কস্পেসে নিষ্ক্রিয়।"
                      : "Attachment analysis is currently disabled for this workspace."}
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Explicit expanded context disclosure preview & consent before transmitting full_agenda / attachments */}
      {effectiveCap.canInvokeAny && isSelectedContextPermitted && contextDisclosureRequired && !contextDisclosureConfirmed && (
        <div
          role="region"
          data-testid="ai-context-consent-banner"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "0.5rem",
            flexWrap: "wrap",
            padding: "0.4375rem 0.625rem",
            borderRadius: "var(--radius-sm)",
            border: "1px solid var(--color-warning)",
            backgroundColor: "var(--color-warning-alpha-8)",
            color: "var(--color-on-warning-container)",
            fontSize: "0.75rem",
          }}
        >
          <p style={{ margin: 0 }}>
            {contextPreviewSummary ||
              (locale === "bn"
                ? "বিস্তৃত এজেন্ডা/সংযুক্তি তথ্য AI ব্যাকএন্ডে পাঠানোর আগে নিশ্চিত করুন।"
                : "Review & confirm sharing expanded agenda/attachment context with the AI service before sending.")}
          </p>
          {onConfirmContextDisclosure && (
            <Button
              variant="primary"
              size="xs"
              leadingIcon={Check}
              data-testid="ai-context-consent-confirm"
              onClick={onConfirmContextDisclosure}
            >
              {locale === "bn" ? "প্রেক্ষাপট নিশ্চিত করুন" : "Confirm context sharing"}
            </Button>
          )}
        </div>
      )}

      {/* When AI backend is unconfigured or permission policy denies all AI invocations */}
      {aiCapLoaded && !effectiveCap.available ? (
        <p
          role="status"
          data-testid="ai-unavailable-notice"
          style={{
            margin: 0,
            padding: "0.4375rem 0.625rem",
            borderRadius: "var(--radius-sm)",
            border: "1px solid var(--color-border)",
            backgroundColor: "var(--color-background-subtle)",
            fontSize: "0.78rem",
            color: "var(--color-text-secondary)",
          }}
        >
          {locale === "bn" && (!effectiveCap.reason || effectiveCap.reason.startsWith("Live AI"))
            ? "লাইভ AI ব্যাকএন্ড সংযুক্ত নয়।"
            : effectiveCap.reason || "Live AI backend is not configured."}
        </p>
      ) : aiCapLoaded && !effectiveCap.canInvokeAny ? (
        <p
          role="status"
          data-testid="ai-permissions-denied-notice"
          style={{
            margin: 0,
            padding: "0.4375rem 0.625rem",
            borderRadius: "var(--radius-sm)",
            border: "1px solid var(--color-border)",
            backgroundColor: "var(--color-background-subtle)",
            fontSize: "0.75rem",
            color: "var(--color-text-secondary)",
          }}
        >
          {locale === "bn"
            ? "আপনার ওয়ার্কস্পেস অনুমতি অনুসারে AI খসড়া বা প্রেক্ষাপট ব্যবহারের অধিকার সীমিত। নিচের কম্পোজারে ম্যানুয়ালি লিখুন।"
            : effectiveCap.reason || "AI drafting actions or context scopes are disabled by your workspace permissions. Author rich text directly below."}
        </p>
      ) : !confidentialityAllowed ? (
        <p
          role="status"
          data-testid="ai-confidentiality-blocked-notice"
          style={{
            margin: 0,
            padding: "0.4375rem 0.625rem",
            borderRadius: "var(--radius-sm)",
            border: "1px solid var(--color-warning)",
            backgroundColor: "var(--color-warning-alpha-8)",
            fontSize: "0.75rem",
            color: "var(--color-on-warning-container)",
          }}
        >
          {locale === "bn"
            ? `এই আইটেমের গোপনীয়তা স্তর (${itemConfidentiality}) AI খসড়ার জন্য অনুমোদিত নয়। শুধুমাত্র Public বা Internal আইটেমে AI ব্যবহার করুন।`
            : `AI drafting is disabled for ${itemConfidentiality} items by workspace confidentiality policy. Author rich text directly below.`}
        </p>
      ) : (
        <>
          {selectedScopeRevokedByPolicy && (
            <div
              role="status"
              data-testid="ai-scope-unavailable-notice"
              style={{
                padding: "7px 10px",
                borderRadius: 6,
                border: "1px solid var(--color-warning)",
                backgroundColor: "var(--color-warning-alpha-8)",
                fontSize: "0.74rem",
                color: "var(--color-on-warning-container)",
              }}
            >
              {locale === "bn"
                ? "নির্বাচিত AI প্রেক্ষাপটের পরিসর এখন অনুমোদিত নয়। সেটিংস থেকে অনুমোদিত পরিসর নির্বাচন করুন।"
                : "The selected AI context scope is no longer permitted by your workspace policy. Choose an available scope in Settings."}
            </div>
          )}

          {effectiveCap.permittedContextScopes.includes("full_agenda") && !fullAgendaAiEligible && (contextScope === "full_agenda" || settingsOpen) && (
            <div
              role="status"
              data-testid="ai-full-agenda-blocked-notice"
              style={{
                padding: "7px 10px",
                borderRadius: 6,
                border: "1px solid var(--color-warning)",
                backgroundColor: "var(--color-warning-alpha-8)",
                fontSize: "0.74rem",
                color: "var(--color-on-warning-container)",
              }}
            >
              {locale === "bn"
                ? "এজেন্ডার এক বা একাধিক আইটেম গোপনীয় হওয়ায় সম্পূর্ণ এজেন্ডা প্রেক্ষাপট AI-এর জন্য বন্ধ রয়েছে। বর্তমান আইটেম পরিসর ব্যবহার করুন।"
                : "Full agenda context is disabled because this agenda contains Confidential or Restricted items. Use Current item instead."}
            </div>
          )}

          {selectedModelUnavailable && (
            <div
              role="status"
              data-testid="ai-model-unavailable-notice"
              style={{
                padding: "7px 10px",
                borderRadius: 6,
                border: "1px solid var(--color-warning)",
                backgroundColor: "var(--color-warning-alpha-8)",
                fontSize: "0.74rem",
                color: "var(--color-on-warning-container)",
              }}
            >
              {locale === "bn"
                ? "নির্বাচিত AI মডেলটি আর উপলব্ধ নেই। সেটিংস থেকে অনুমোদিত একটি মডেল নির্বাচন করুন।"
                : "The selected AI model is no longer available. Select a currently permitted model in Settings."}
            </div>
          )}

          {canInvokeQuickActions ? (
        <div ref={moreMenuRef} style={{ position: "relative", display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
          {primaryActions.map((qa) => (
            <Button
              key={qa.action}
              variant="secondary"
              size="xs"
              disabled={streaming || !editable}
              onClick={() => onRunQuickAction(qa.action, qa.promptTemplate)}
            >
              {locale === "bn" ? qa.labelBn : qa.label}
            </Button>
          ))}
          {overflowActions.length > 0 && (
            <Button
              variant="secondary"
              size="xs"
              trailingIcon={ChevronDown}
              aria-haspopup="menu"
              aria-expanded={moreActionsOpen}
              disabled={streaming || !editable}
              onClick={() => setMoreActionsOpen((o) => !o)}
            >
              {locale === "bn" ? "আরও AI বিকল্প" : "More AI actions"}
            </Button>
          )}

          {moreActionsOpen && editable && (
            <div
              role="menu"
              className="studio-menu"
              style={{
                position: "absolute",
                top: "100%",
                left: 0,
                marginTop: 4,
                minWidth: 190,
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
                  className="studio-menu__item"
                >
                  {locale === "bn" ? qa.labelBn : qa.label}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : null}
        </>
      )}

      {/* Live web search limitation hint when user prompt asks for current external facts */}
      {hasLiveWebQuestion && (
        <p
          role="note"
          data-testid="ai-no-web-search-hint"
          style={{
            margin: 0,
            padding: "0.375rem 0.625rem",
            borderRadius: "var(--radius-sm)",
            border: "1px solid var(--color-border-subtle)",
            backgroundColor: "var(--color-surface-secondary)",
            fontSize: "0.75rem",
            color: "var(--color-text-secondary)",
          }}
        >
          {locale === "bn"
            ? "এই সহায়কটিতে লাইভ ওয়েব সার্চ সক্রিয় নয়।"
            : "Live web search is not enabled for this assistant."}
        </p>
      )}

      {/* Conversation History & Pending Reviewable Suggestions */}
      <div
        role="log"
        aria-live="polite"
        aria-relevant="additions text"
        style={{ display: "flex", flexDirection: "column", gap: "0.5rem", flex: messages.length === 0 ? "1 1 auto" : "0 0 auto" }}
      >
      {messages.length === 0 ? null : (
        messages.map((turn) => {
          if (turn.role === "user") {
            return (
              <div key={turn.id} style={{ display: "flex", justifyContent: "flex-end" }}>
                <p
                  style={{
                    margin: 0,
                    maxWidth: "85%",
                    padding: "0.5rem 0.75rem",
                    borderRadius: "var(--radius-lg)",
                    backgroundColor: "var(--color-primary)",
                    color: "var(--color-text-on-primary)",
                    fontSize: "0.82rem",
                    lineHeight: 1.5,
                  }}
                >
                  {turn.text}
                </p>
              </div>
            );
          }

          const sug = turn.suggestion;
          const isApplied = sug?.status === "applied" || sug?.status === "inserted";
          const staleContext =
            !isApplied &&
            sug &&
            !isSuggestionContextCurrent(sug, {
              agendaId,
              versionNumber: businessVersion,
              itemId: selectedItemId,
              userId: composerScope?.userId,
              tenantId: composerScope?.tenantId,
              expectedRevision: currentExpectedRevision,
            });
          const drifted = !isApplied && sug ? hasSuggestionBaselineDrift(sug, writeHtml) : false;
          const driftUnlocked = Boolean(drifted && unlockedDriftByTurnId[turn.id] === writeHtml);
          const applyBlockedByDrift = Boolean(drifted && !driftUnlocked);
          const applyDisabled = Boolean(!editable || staleContext || applyBlockedByDrift);

          return (
            <div
              key={turn.id}
              data-testid={isApplied ? "ai-suggestion-card-applied" : "ai-suggestion-card"}
              style={{
                padding: "0.625rem 0.75rem",
                borderRadius: "var(--radius-lg)",
                border: "1px solid var(--color-border)",
                backgroundColor: "var(--color-surface-secondary)",
                fontSize: "0.82rem",
                lineHeight: 1.58,
                color: "var(--color-text-primary)",
              }}
            >
              {turn.error ? (
                <div style={{ color: "var(--color-error)", display: "flex", flexDirection: "column", gap: "0.375rem" }}>
                  <p style={{ margin: 0, display: "inline-flex", alignItems: "center", gap: "0.3125rem", fontWeight: 600 }}>
                    <AlertTriangle size={13} /> {turn.error}
                  </p>
                  {turn.requestPayload &&
                    editable &&
                    confidentialityAllowed &&
                    effectiveCap.canInvokeAny &&
                    effectiveCap.permittedActions.includes(turn.requestPayload.action) &&
                    effectiveCap.permittedContextScopes.includes(turn.requestPayload.contextScope) && (
                    <div>
                      <Button
                        variant="secondary"
                        size="sm"
                        leadingIcon={RefreshCw}
                        onClick={() =>
                          onRetryRequest(
                            turn.requestPayload!.action,
                            turn.requestPayload!.message,
                            turn.requestPayload!.contextScope,
                            ...(turn.requestPayload!.modelKey ? [turn.requestPayload!.modelKey] as const : [] as const),
                          )
                        }
                      >
                        {locale === "bn" ? "পুনরায় চেষ্টা" : "Retry"}
                      </Button>
                    </div>
                  )}
                </div>
              ) : turn.text ? (
                <SafeAiMarkdownContent text={turn.text} />
              ) : turn.streaming ? (
                <p style={{ margin: 0, color: "var(--color-text-secondary)" }}>
                  {locale === "bn" ? "উত্তর তৈরি হচ্ছে…" : "Generating response…"}
                </p>
              ) : null}

              {sug && sug.status !== "discarded" && !turn.streaming && (
                <div style={{ marginTop: "0.5rem", paddingTop: "0.5rem", borderTop: "1px solid var(--color-border-subtle)", display: "flex", flexWrap: "wrap", gap: "0.375rem", alignItems: "center" }}>
                  {isApplied && (
                    <p
                      data-testid="ai-suggestion-applied-badge"
                      style={{
                        margin: 0,
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "0.25rem",
                        padding: "0.1875rem 0.5rem",
                        borderRadius: "var(--radius-xs)",
                        backgroundColor: "var(--color-surface-selected)",
                        color: "var(--color-primary)",
                        fontSize: "0.75rem",
                        fontWeight: 600,
                      }}
                    >
                      <Check size={11} aria-hidden="true" />
                      {sug.status === "inserted"
                        ? (locale === "bn" ? "সন্নিবেশিত" : "Inserted")
                        : (locale === "bn" ? "প্রয়োগকৃত" : "Applied")}
                    </p>
                  )}
                  {!isApplied && staleContext && (
                    <p data-testid="ai-stale-context-warning" style={{ margin: 0, width: "100%", fontSize: "0.75rem", color: "var(--color-warning)" }}>
                      {locale === "bn"
                        ? "আইটেম, সংস্করণ, ব্যবহারকারী বা রিভিশন পরিবর্তিত হয়েছে। প্রয়োগ করতে পুনরায় তৈরি করুন।"
                        : "Item, version, actor, or revision changed since generation. Apply is disabled until regenerated for the current state."}
                    </p>
                  )}
                  {!isApplied && !staleContext && drifted && (
                    <div
                      data-testid="ai-drift-warning"
                      style={{
                        width: "100%",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "0.375rem",
                        flexWrap: "wrap",
                        fontSize: "0.75rem",
                        color: "var(--color-warning)",
                      }}
                    >
                      <p style={{ margin: 0 }}>
                        {driftUnlocked
                          ? (locale === "bn"
                              ? "পুনর্বিবেচনা নিশ্চিত হয়েছে। এখন প্রয়োগ বা সন্নিবেশ করতে পারবেন।"
                              : "Drift reviewed — Apply/Insert unlocked for the current draft.")
                          : (locale === "bn"
                              ? "খসড়া তৈরির পর বিবরণ পরিবর্তিত হয়েছে। প্রয়োগ করতে পুনর্বিবেচনা বা পুনরায় তৈরি করুন।"
                              : "Description changed since this suggestion was generated. Apply/Insert is disabled until re-reviewed or regenerated.")}
                      </p>
                      {!driftUnlocked && editable && (
                        <Button
                          variant="secondary"
                          size="xs"
                          data-testid="ai-drift-acknowledge-btn"
                          onClick={() =>
                            setUnlockedDriftByTurnId((prev) => ({ ...prev, [turn.id]: writeHtml }))
                          }
                        >
                          {locale === "bn" ? "পুনর্বিবেচনা ও আনলক" : "Review & unlock apply"}
                        </Button>
                      )}
                    </div>
                  )}
                  {!isApplied && (
                    <>
                      <Button
                        variant="primary"
                        size="xs"
                        leadingIcon={Check}
                        disabled={applyDisabled}
                        title={locale === "bn" ? "খসড়ায় প্রতিস্থাপন করে এবং সাথে সাথে সংরক্ষণ করে" : "Replaces description and saves immediately"}
                        onClick={() => onApplySuggestion(turn, "replace", { allowDrifted: driftUnlocked })}
                      >
                        {copy.applySuggestion}
                      </Button>
                      <Button
                        variant="secondary"
                        size="xs"
                        leadingIcon={CornerDownRight}
                        disabled={applyDisabled}
                        title={locale === "bn" ? "খসড়ায় যোগ করে এবং সাথে সাথে সংরক্ষণ করে" : "Inserts into description and saves immediately"}
                        onClick={() => onApplySuggestion(turn, "insert", { allowDrifted: driftUnlocked })}
                      >
                        {copy.insertSuggestion}
                      </Button>
                    </>
                  )}
                  <Button
                    variant="secondary"
                    size="xs"
                    leadingIcon={Trash2}
                    onClick={() => onDiscardSuggestion(turn.id)}
                  >
                    {copy.discardSuggestion}
                  </Button>
                  <Button
                    variant="secondary"
                    size="xs"
                    leadingIcon={Copy}
                    onClick={() => {
                      const clipboard = navigator.clipboard;
                      if (!clipboard || typeof clipboard.writeText !== "function") {
                        toast.error(locale === "bn" ? "এই ব্রাউজারে ক্লিপবোর্ড কপি সমর্থিত নয়।" : "Clipboard copy is unavailable in this browser.");
                        return;
                      }
                      void clipboard.writeText(turn.text).then(
                        () => {
                          toast.success(locale === "bn" ? "ক্লিপবোর্ডে কপি হয়েছে।" : "Copied to clipboard.");
                        },
                        () => {
                          toast.error(locale === "bn" ? "ক্লিপবোর্ডে কপি করা যায়নি।" : "Could not copy to clipboard.");
                        },
                      );
                    }}
                  >
                    {copy.copySuggestion}
                  </Button>
                  {turn.requestPayload &&
                    editable &&
                    confidentialityAllowed &&
                    effectiveCap.canInvokeAny &&
                    effectiveCap.permittedActions.includes(turn.requestPayload.action) &&
                    effectiveCap.permittedContextScopes.includes(turn.requestPayload.contextScope) && (
                    <Button
                      variant="secondary"
                      size="xs"
                      leadingIcon={RefreshCw}
                      onClick={() =>
                        onRetryRequest(
                          turn.requestPayload!.action,
                          turn.requestPayload!.message,
                          turn.requestPayload!.contextScope,
                          ...(turn.requestPayload!.modelKey ? [turn.requestPayload!.modelKey] as const : [] as const),
                        )
                      }
                    >
                      {copy.regenerateSuggestion}
                    </Button>
                  )}
                </div>
              )}
            </div>
          );
        })
      )}
      </div>
      <div ref={chatBottomRef} />
    </div>
  );
}

function renderSafeInlineTokens(tokens: readonly SafeAiInlineToken[], keyPrefix: string): React.ReactNode {
  return tokens.map((tok, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (tok.type) {
      case "text":
        return <React.Fragment key={key}>{tok.text}</React.Fragment>;
      case "strong":
        return <strong key={key}>{renderSafeInlineTokens(tok.children, key)}</strong>;
      case "em":
        return <em key={key}>{renderSafeInlineTokens(tok.children, key)}</em>;
      case "code":
        return (
          <code
            key={key}
            style={{
              padding: "1px 4px",
              borderRadius: 4,
              backgroundColor: "var(--color-surface)",
              border: "1px solid var(--color-border-subtle)",
              fontSize: "0.9em",
            }}
          >
            {tok.text}
          </code>
        );
      case "link":
        return (
          <a
            key={key}
            href={tok.href}
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: "var(--color-primary)", textDecoration: "underline" }}
          >
            {tok.label}
          </a>
        );
      case "br":
        return <br key={key} />;
    }
  });
}

function SafeAiMarkdownContent({ text }: { text: string }) {
  const blocks = parseSafeAiMarkdownBlocks(text);
  return (
    <div data-testid="ai-markdown-content" style={{ overflowWrap: "anywhere", display: "flex", flexDirection: "column", gap: 6 }}>
      {blocks.map((block, bIdx) => {
        if (block.type === "paragraph") {
          return (
            <p key={`p-${bIdx}`} style={{ margin: 0 }}>
              {block.lines.map((line, lIdx) => (
                <React.Fragment key={`l-${lIdx}`}>
                  {lIdx > 0 && <br />}
                  {renderSafeInlineTokens(line, `p-${bIdx}-${lIdx}`)}
                </React.Fragment>
              ))}
            </p>
          );
        }
        if (block.type === "bullet_list") {
          return (
            <ul key={`ul-${bIdx}`} style={{ margin: 0, paddingLeft: 20, listStyleType: "disc" }}>
              {block.items.map((item, iIdx) => (
                <li key={`li-${iIdx}`} style={{ marginBottom: 2 }}>
                  {renderSafeInlineTokens(item, `ul-${bIdx}-${iIdx}`)}
                </li>
              ))}
            </ul>
          );
        }
        return (
          <ol key={`ol-${bIdx}`} start={block.start} style={{ margin: 0, paddingLeft: 20, listStyleType: "decimal" }}>
            {block.items.map((item, iIdx) => (
              <li key={`oli-${iIdx}`} style={{ marginBottom: 2 }}>
                {renderSafeInlineTokens(item, `ol-${bIdx}-${iIdx}`)}
              </li>
            ))}
          </ol>
        );
      })}
    </div>
  );
}
