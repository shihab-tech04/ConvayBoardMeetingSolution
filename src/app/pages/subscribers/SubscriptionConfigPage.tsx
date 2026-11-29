import React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { ArrowLeft, FileText, Save } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../../components/buttons/Button";
import { SConfirmModal } from "../../components/modals/SConfirmModal";
import {
  calculateSubscriptionSummary,
  createEmptySubscriptionConfigForm,
  prepareSubscriptionQuotePayload,
  serializeVerifiedQuoteInput,
  type AdditionalFeatureKey,
  type ConfigResourceKey,
  type SubscriptionConfigForm,
} from "../../services/saas/subscriptionManagement";
import {
  assertQuoteTransitionAckAndReadback,
  assertSavedQuote,
  inspectTransitionRecovery,
  isDeterministicRejectionError,
  isStaleRevisionError,
  recoverSavedQuoteFromDirectory,
  subscriptionAction,
  type SavedQuote,
  type SubscriptionDirectory,
} from "../../services/saas/subscriptionQuotes";
import { listCompanies, type CompanySummary } from "../../services/saas/companyDirectory";
import { SubscriptionInfoCard } from "./components/SubscriptionInfoCard";
import { SubscriptionResourceCard } from "./components/SubscriptionResourceCard";
import { SubscriptionFeaturesCard } from "./components/SubscriptionFeaturesCard";
import { SubscriptionSummaryCard } from "./components/SubscriptionSummaryCard";

interface SubscriptionConfigPageProps {
  onCancel?: () => void;
  onSaved?: (quote: SavedQuote) => void;
}

interface PendingCreateRecovery {
  requestId: string;
  inputKey: string;
  ackQuote: SavedQuote | null;
  message: string;
}

export function SubscriptionConfigPage({ onCancel, onSaved }: SubscriptionConfigPageProps) {
  const navigate = useNavigate();
  const [form, setForm] = useState<SubscriptionConfigForm>(createEmptySubscriptionConfigForm);
  const [touched, setTouched] = useState(false);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [companies, setCompanies] = useState<CompanySummary[]>([]);
  const [savingMode, setSavingMode] = useState<"draft" | "quotation" | null>(null);
  const [submitError, setSubmitError] = useState("");
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);
  const [persistedDraftQuote, setPersistedDraftQuote] = useState<SavedQuote | null>(null);
  const [persistedDraftKey, setPersistedDraftKey] = useState<string | null>(null);
  const [pendingCreateRecovery, setPendingCreateRecovery] = useState<PendingCreateRecovery | null>(null);
  const submitInFlightRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    let active = true;
    void listCompanies()
      .then((directory) => {
        if (active && mountedRef.current && Array.isArray(directory.companies)) {
          setCompanies(directory.companies);
        }
      })
      .catch(() => {
        // Free-text company name entry stays available if the directory cannot load.
      });
    return () => {
      active = false;
      mountedRef.current = false;
    };
  }, []);

  const summary = useMemo(() => calculateSubscriptionSummary(form), [form]);

  const updateForm = (updater: (prev: SubscriptionConfigForm) => SubscriptionConfigForm) => {
    if (savingMode || submitInFlightRef.current) return;
    setForm(updater);
    setTouched(true);
    setRequestId(crypto.randomUUID());
    setSubmitError("");
    if (persistedDraftQuote) {
      setPersistedDraftQuote(null);
      setPersistedDraftKey(null);
    }
    if (pendingCreateRecovery) {
      setPendingCreateRecovery(null);
    }
  };

  const setResourceField = (
    key: ConfigResourceKey,
    field: "quantity" | "unitPrice",
    value: string,
  ) => {
    updateForm((prev) => ({
      ...prev,
      resources: {
        ...prev.resources,
        [key]: { ...prev.resources[key], [field]: value },
      },
    }));
  };

  const toggleFeature = (key: AdditionalFeatureKey, enabled: boolean) => {
    updateForm((prev) => ({
      ...prev,
      features: {
        ...prev.features,
        [key]: { ...prev.features[key], enabled },
      },
    }));
  };

  const setFeaturePrice = (key: AdditionalFeatureKey, price: string) => {
    updateForm((prev) => ({
      ...prev,
      features: {
        ...prev.features,
        [key]: { ...prev.features[key], price },
      },
    }));
  };

  const goBackToListing = () => {
    if (onCancel) {
      onCancel();
      return;
    }
    navigate("/subscribers/overview");
  };

  const handleCancelClick = () => {
    if (savingMode || submitInFlightRef.current) return;
    if (touched) {
      setConfirmCancelOpen(true);
      return;
    }
    goBackToListing();
  };

  const finishWithIssuedQuote = (issuedQuote: SavedQuote) => {
    if (!mountedRef.current) return;
    toast.success("Quotation generated and issued");
    setPersistedDraftQuote(null);
    setPersistedDraftKey(null);
    setPendingCreateRecovery(null);
    if (onSaved) {
      onSaved(issuedQuote);
    } else {
      navigate(`/subscribers/overview/quotations/${issuedQuote.id}`, {
        state: {
          quote: issuedQuote,
          invoice: null,
          configuredFeatures: summary.configuredFeatures,
          subscriptionName: form.subscriptionName.trim(),
          companyId: form.companyId,
        },
      });
    }
  };

  const handlePersist = async (mode: "draft" | "quotation") => {
    if (savingMode || submitInFlightRef.current) return;
    setTouched(true);
    setSubmitError("");

    const activeRequestId =
      pendingCreateRecovery?.requestId &&
      pendingCreateRecovery.inputKey ===
        (() => {
          const checkPrep = prepareSubscriptionQuotePayload(form, pendingCreateRecovery.requestId);
          return checkPrep.ok ? serializeVerifiedQuoteInput(checkPrep.payload) : "";
        })()
        ? pendingCreateRecovery.requestId
        : requestId;

    const prep = prepareSubscriptionQuotePayload(form, activeRequestId);
    if (!prep.ok) {
      setSubmitError(prep.error);
      return;
    }

    const inputKey = serializeVerifiedQuoteInput(prep.payload);
    submitInFlightRef.current = true;
    setSavingMode(mode);
    try {
      let draftToPersist: SavedQuote | null =
        persistedDraftQuote && persistedDraftKey === inputKey ? persistedDraftQuote : null;

      if (!draftToPersist) {
        let ackQuote: SavedQuote | null =
          pendingCreateRecovery && pendingCreateRecovery.inputKey === inputKey
            ? pendingCreateRecovery.ackQuote
            : null;

        // If a previous create attempt either returned an ack with failed readback
        // OR timed out with an unknown server outcome, check authoritative readback
        // before risking another create_quote RPC.
        if (pendingCreateRecovery && pendingCreateRecovery.inputKey === inputKey) {
          const recoveryDirectory = await subscriptionAction<SubscriptionDirectory>("list");
          if (!mountedRef.current) return;
          const recovered = recoverSavedQuoteFromDirectory(ackQuote, prep.payload, recoveryDirectory);
          if (recovered) {
            if (recovered.status === "issued" && recovered.issued_at) {
              if (mode === "quotation") {
                finishWithIssuedQuote(recovered);
                return;
              }
              throw new Error(
                `Quotation QTE-${recovered.id.slice(0, 8).toUpperCase()} is already issued on the server.`,
              );
            }
            if (recovered.status === "draft") {
              draftToPersist = recovered;
              setPersistedDraftQuote(recovered);
              setPersistedDraftKey(inputKey);
              setPendingCreateRecovery(null);
            }
          } else if (ackQuote) {
            throw new Error(
              "Draft quote was acknowledged earlier, but still cannot be verified in server readback. Retry verification or refresh Subscriptions.",
            );
          }
        }

        if (!draftToPersist) {
          let created: { quote?: SavedQuote };
          try {
            created = await subscriptionAction<{ quote?: SavedQuote }>(
              "create_quote",
              prep.payload as unknown as Record<string, unknown>,
            );
          } catch (createErr) {
            if (!mountedRef.current) return;
            if (isDeterministicRejectionError(createErr)) {
              setPendingCreateRecovery(null);
              setRequestId(crypto.randomUUID());
            } else {
              setPendingCreateRecovery({
                requestId: activeRequestId,
                inputKey,
                ackQuote: null,
                message:
                  "Interrupted draft creation — request identity preserved. Retry to verify or complete without creating duplicates.",
              });
            }
            throw createErr;
          }

          if (!mountedRef.current) return;
          ackQuote = created.quote ?? null;
          let afterCreate: SubscriptionDirectory;
          try {
            afterCreate = await subscriptionAction<SubscriptionDirectory>("list");
          } catch (readErr) {
            if (!mountedRef.current) return;
            setPendingCreateRecovery({
              requestId: activeRequestId,
              inputKey,
              ackQuote,
              message:
                "Draft quote acknowledged by server — readback verification pending. Click Save as Draft or Generate Quotation to verify without creating a duplicate.",
            });
            throw new Error(
              readErr instanceof Error
                ? `Draft quote acknowledged by server, but verification readback failed: ${readErr.message}`
                : "Draft quote acknowledged by server, but verification readback failed.",
            );
          }

          if (!mountedRef.current) return;
          draftToPersist = assertSavedQuote(created, prep.payload, afterCreate);
          setPersistedDraftQuote(draftToPersist);
          setPersistedDraftKey(inputKey);
          setPendingCreateRecovery(null);
        }
      } else if (mode === "draft") {
        const check = await subscriptionAction<SubscriptionDirectory>("list");
        if (!mountedRef.current) return;
        const matched = check.quotes?.find((q) => q.id === draftToPersist!.id && q.status === "draft");
        if (!matched) {
          throw new Error("Retained subscription draft could not be verified on the server. Refresh and try again.");
        }
        toast.success("Subscription draft already saved");
        if (onSaved) {
          onSaved(matched);
        } else {
          navigate("/subscribers/overview");
        }
        return;
      }

      if (mode === "quotation") {
        let issueAck: { quote?: SavedQuote } | null = null;
        let issueAckReceived = false;
        try {
          issueAck = await subscriptionAction<{ quote?: SavedQuote }>("issue_quote", {
            quote_id: draftToPersist.id,
            expected_revision: draftToPersist.revision,
          });
          issueAckReceived = true;
        } catch (issueErr) {
          if (!mountedRef.current) return;
          const fallbackRead = await subscriptionAction<SubscriptionDirectory>("list").catch(() => null);
          if (!mountedRef.current) return;
          if (fallbackRead) {
            const recovery = inspectTransitionRecovery(
              "issue_quote",
              draftToPersist,
              null,
              false,
              fallbackRead,
            );
            if (recovery.quote) {
              if (recovery.quote.status === "draft") {
                setPersistedDraftQuote(recovery.quote);
                setPersistedDraftKey(inputKey);
              } else {
                setPersistedDraftQuote(null);
                setPersistedDraftKey(null);
              }
            }
            if (recovery.outcome === "stale_revision") {
              if (isStaleRevisionError(issueErr) || recovery.quote?.status !== "draft") {
                throw new Error(recovery.message);
              }
            }
          }
          throw issueErr;
        }

        if (!mountedRef.current) return;
        let afterIssue: SubscriptionDirectory;
        try {
          afterIssue = await subscriptionAction<SubscriptionDirectory>("list");
        } catch (readAfterIssueErr) {
          if (!mountedRef.current) return;
          throw new Error(
            readAfterIssueErr instanceof Error
              ? `Quotation issue was acknowledged, but readback failed: ${readAfterIssueErr.message}`
              : "Quotation issue was acknowledged, but readback verification failed. Refresh before retrying.",
          );
        }

        if (!mountedRef.current) return;
        const { quote: issuedQuote } = assertQuoteTransitionAckAndReadback(
          "issue_quote",
          issueAck,
          afterIssue,
          draftToPersist,
        );
        if (!issueAckReceived || issuedQuote.status !== "issued") {
          throw new Error("Quotation issuance could not be confirmed.");
        }
        finishWithIssuedQuote(issuedQuote);
        return;
      }

      if (!mountedRef.current) return;
      toast.success("Subscription draft saved");
      setPersistedDraftQuote(null);
      setPersistedDraftKey(null);
      setPendingCreateRecovery(null);
      if (onSaved) {
        onSaved(draftToPersist);
      } else {
        navigate("/subscribers/overview");
      }
    } catch (reason) {
      if (!mountedRef.current) return;
      setSubmitError(
        reason instanceof Error
          ? reason.message
          : mode === "quotation"
            ? "Unable to generate quotation"
            : "Unable to save subscription draft",
      );
    } finally {
      submitInFlightRef.current = false;
      if (mountedRef.current) {
        setSavingMode(null);
      }
    }
  };

  const fieldError = (key: string): string | undefined =>
    touched || form.companyName || form.subscriptionName ? summary.fieldErrors[key] : undefined;

  const retainedDraftNumber = persistedDraftQuote
    ? `QTE-${persistedDraftQuote.id.slice(0, 8).toUpperCase()}`
    : null;

  return (
    <main className="sub-config-page">
      <div className="sub-config-header">
        <div className="sub-config-header__left">
          <button
            type="button"
            className="sub-config-back"
            onClick={handleCancelClick}
            disabled={savingMode !== null}
          >
            <ArrowLeft size={15} aria-hidden="true" />
            <span>Back to Subscriptions</span>
          </button>
          <h1 className="table-page__title">Subscription Configuration</h1>
          <p className="table-page__desc">
            Configure company subscription allowances, optional features, and pricing summary in BDT (৳).
          </p>
        </div>
      </div>

      <div className="sub-config-layout">
        <div className="sub-config-left">
          <SubscriptionInfoCard
            form={form}
            summary={summary}
            companies={companies}
            touched={touched}
            disabled={savingMode !== null}
            onUpdate={updateForm}
          />
          <SubscriptionResourceCard
            form={form}
            summary={summary}
            disabled={savingMode !== null}
            fieldError={fieldError}
            onChangeResource={setResourceField}
          />
          <SubscriptionFeaturesCard
            form={form}
            disabled={savingMode !== null}
            fieldError={fieldError}
            onToggleFeature={toggleFeature}
            onChangeFeaturePrice={setFeaturePrice}
          />
        </div>

        <SubscriptionSummaryCard
          form={form}
          summary={summary}
          disabled={savingMode !== null}
          submitError={submitError}
          retainedDraftNumber={retainedDraftNumber}
          recoveryStatusMessage={pendingCreateRecovery?.message}
          fieldError={fieldError}
          onUpdate={updateForm}
        />
      </div>

      <footer className="sub-config-footer" aria-label="Subscription configuration actions">
        <span className="table-page__desc" style={{ marginTop: 0 }}>
          {summary.hasValidationErrors && touched
            ? "Resolve the highlighted validation fields before saving."
            : "Review subscription details and pricing before saving or generating a quotation."}
        </span>
        <div className="sub-config-footer__actions">
          <Button
            variant="secondary"
            size="md"
            onClick={handleCancelClick}
            disabled={savingMode !== null}
          >
            Cancel
          </Button>
          <Button
            variant="secondary"
            size="md"
            leadingIcon={Save}
            loading={savingMode === "draft"}
            disabled={savingMode !== null}
            onClick={() => void handlePersist("draft")}
          >
            Save as Draft
          </Button>
          <Button
            variant="primary"
            size="md"
            leadingIcon={FileText}
            loading={savingMode === "quotation"}
            disabled={savingMode !== null}
            onClick={() => void handlePersist("quotation")}
          >
            Generate Quotation
          </Button>
        </div>
      </footer>

      {confirmCancelOpen && (
        <SConfirmModal
          title="Discard subscription configuration?"
          message="Your unsaved subscription configuration changes will be lost."
          confirmLabel="Discard changes"
          danger
          onClose={() => setConfirmCancelOpen(false)}
          onConfirm={() => {
            setConfirmCancelOpen(false);
            goBackToListing();
          }}
        />
      )}
    </main>
  );
}
