import React, { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw, Save, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../../components/buttons/Button";
import { AppCheckbox } from "../../components/forms/AppCheckbox";
import { AppSelectField } from "../../components/forms/AppSelectField";
import { AppTextArea } from "../../components/forms/AppTextArea";
import { AppTextField } from "../../components/forms/AppTextField";
import { listCompanies, type CompanySummary } from "../../services/saas/companyDirectory";
import { useAccessSnapshot } from "../../services/supabase/convayAccess";
import {
  createDefaultVotingPolicyParameters,
  prepareVotingPolicyProposal,
  readVotingPolicyProposal,
  validateVotingPolicyDraft,
  type VotingPolicyBasis,
  type VotingPolicyComparison,
  type VotingPolicyMethod,
  type VotingPolicyParameters,
  type VotingPolicyProposalRecord,
} from "./votingPolicyDrafts";

function parsePositiveIntInput(value: string): number {
  const trimmed = value.trim();
  if (!/^[0-9]{1,5}$/.test(trimmed)) return Number.NaN;
  return Number.parseInt(trimmed, 10);
}

/**
 * AD-07 draft-only immutable voting policy proposal panel.
 * Restricted strictly to the sole active platform super_admin by SQL
 * (`20261222052550_convay_voting_policy_drafts.sql`). Never activates a policy
 * or enables live ballot execution.
 */
export function VotingPolicyDraftPanel() {
  const access = useAccessSnapshot();
  const allowed = access.loaded && access.is_super_admin;

  const [companies, setCompanies] = useState<CompanySummary[]>([]);
  const [companiesLoading, setCompaniesLoading] = useState(false);
  const [companiesError, setCompaniesError] = useState<string | null>(null);

  const [tenantId, setTenantId] = useState("");
  const [policyId, setPolicyId] = useState("");
  const [revisionQuery, setRevisionQuery] = useState("");
  const [loadedRecord, setLoadedRecord] = useState<VotingPolicyProposalRecord | null>(null);

  const [method, setMethod] = useState<VotingPolicyMethod>("Open");
  const [numeratorText, setNumeratorText] = useState("1");
  const [denominatorText, setDenominatorText] = useState("2");
  const [basis, setBasis] = useState<VotingPolicyBasis>("decisive");
  const [comparison, setComparison] = useState<VotingPolicyComparison>("gt");
  const [minCastText, setMinCastText] = useState("1");
  const [reopenAllowed, setReopenAllowed] = useState(false);
  const [seconderRequired, setSeconderRequired] = useState(true);
  const [recheckAtClose, setRecheckAtClose] = useState(true);
  const [visibleLiveTally, setVisibleLiveTally] = useState(false);
  const [visibleNamedBallots, setVisibleNamedBallots] = useState(false);
  const [applicableTo, setApplicableTo] = useState("");
  const [eligibleVoters, setEligibleVoters] = useState("");

  const [loadingDraft, setLoadingDraft] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const pendingRequestRef = useRef<{ signature: string; id: string } | null>(null);
  const busy = loadingDraft || savingDraft;
  const isSecretBallot = method === "Secret Ballot";

  const applyParameters = useCallback((params: VotingPolicyParameters) => {
    setMethod(params.method);
    setNumeratorText(String(params.numerator));
    setDenominatorText(String(params.denominator));
    setBasis(params.basis);
    setComparison(params.comparison);
    setMinCastText(String(params.min_cast));
    setReopenAllowed(params.reopen_allowed);
    setSeconderRequired(params.seconder_required);
    setRecheckAtClose(params.recheck_at_close);
    setVisibleLiveTally(params.method === "Secret Ballot" ? false : params.visible_live_tally);
    setVisibleNamedBallots(params.method === "Secret Ballot" ? false : params.visible_named_ballots);
    setApplicableTo(params.applicable_to);
    setEligibleVoters(params.eligible_voters);
  }, []);

  const loadCompanies = useCallback(async () => {
    setCompaniesLoading(true);
    setCompaniesError(null);
    try {
      const directory = await listCompanies();
      const active = directory.companies.filter((c) => c.lifecycle_state === "active");
      setCompanies(active);
      setTenantId((prev) =>
        prev && active.some((c) => c.id === prev) ? prev : (active[0]?.id ?? ""),
      );
    } catch (err) {
      setCompaniesError(
        err instanceof Error ? err.message : "Could not load active companies.",
      );
    } finally {
      setCompaniesLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!allowed) return;
    void loadCompanies();
  }, [allowed, loadCompanies]);

  if (!allowed) {
    return null;
  }

  const clearFeedback = () => {
    setFormError(null);
    setStatusMessage(null);
  };

  const handleMethodChange = (next: string) => {
    const validMethod: VotingPolicyMethod = next === "Secret Ballot" ? "Secret Ballot" : "Open";
    setMethod(validMethod);
    if (validMethod === "Secret Ballot") {
      setVisibleLiveTally(false);
      setVisibleNamedBallots(false);
    }
    clearFeedback();
  };

  const handleResetNewDraft = () => {
    if (busy) return;
    setLoadedRecord(null);
    setRevisionQuery("");
    applyParameters(createDefaultVotingPolicyParameters());
    pendingRequestRef.current = null;
    clearFeedback();
  };

  const handleLoadDraft = async () => {
    if (busy) return;
    clearFeedback();
    const cleanPolicy = policyId.trim();
    const trimmedRev = revisionQuery.trim();
    let parsedRev: number | undefined;
    if (trimmedRev.length > 0) {
      const num = parsePositiveIntInput(trimmedRev);
      if (!Number.isSafeInteger(num) || num < 1) {
        setFormError("Revision lookup must be a positive whole number or left blank for latest.");
        return;
      }
      parsedRev = num;
    }

    setLoadingDraft(true);
    try {
      const record = await readVotingPolicyProposal(tenantId, cleanPolicy, parsedRev);
      if (!record) {
        setLoadedRecord(null);
        setStatusMessage(
          parsedRev
            ? `No draft revision v${parsedRev} found for "${cleanPolicy}".`
            : `No saved draft revisions found for "${cleanPolicy}". Saving will create Draft v1.`,
        );
        return;
      }
      setLoadedRecord(record);
      applyParameters(record.parameters);
      pendingRequestRef.current = null;
      setStatusMessage(
        `Loaded immutable Draft v${record.revision} (${record.createdAt}). Saving creates a new revision.`,
      );
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : "Could not load voting policy draft proposal.",
      );
    } finally {
      setLoadingDraft(false);
    }
  };

  const handleSaveDraft = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    clearFeedback();

    const parameters: VotingPolicyParameters = {
      method,
      numerator: parsePositiveIntInput(numeratorText),
      denominator: parsePositiveIntInput(denominatorText),
      basis,
      comparison,
      min_cast: parsePositiveIntInput(minCastText),
      reopen_allowed: reopenAllowed,
      seconder_required: seconderRequired,
      recheck_at_close: recheckAtClose,
      visible_live_tally: isSecretBallot ? false : visibleLiveTally,
      visible_named_ballots: isSecretBallot ? false : visibleNamedBallots,
      applicable_to: applicableTo.trim(),
      eligible_voters: eligibleVoters.trim(),
    };

    const cleanPolicy = policyId.trim();
    const expectedRevision =
      loadedRecord && loadedRecord.tenantId === tenantId && loadedRecord.policyId === cleanPolicy
        ? loadedRecord.revision
        : 0;

    const signature = JSON.stringify({
      tenantId,
      policyId: cleanPolicy,
      expectedRevision,
      parameters,
    });
    const requestId =
      pendingRequestRef.current && pendingRequestRef.current.signature === signature
        ? pendingRequestRef.current.id
        : crypto.randomUUID();

    const validationError = validateVotingPolicyDraft({
      tenantId,
      policyId: cleanPolicy,
      expectedRevision,
      requestId,
      parameters,
    });
    if (validationError) {
      setFormError(validationError);
      return;
    }

    pendingRequestRef.current = { signature, id: requestId };
    setSavingDraft(true);
    try {
      const { receipt, record } = await prepareVotingPolicyProposal({
        tenantId,
        policyId: cleanPolicy,
        expectedRevision,
        requestId,
        parameters,
      });
      pendingRequestRef.current = null;
      setLoadedRecord(record);
      applyParameters(record.parameters);
      const replayNote = receipt.replayed ? " (replayed idempotent request)" : "";
      const msg = `Draft v${record.revision} saved for "${record.policyId}"${replayNote}. Not active or approved.`;
      setStatusMessage(msg);
      toast.success(msg);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Could not save voting policy draft proposal.";
      setFormError(msg);
      toast.error(msg);
      if (err instanceof Error && err.name === "VotingPolicyProposalRejected") {
        pendingRequestRef.current = null;
      }
    } finally {
      setSavingDraft(false);
    }
  };

  const companyOptions = companies.map((c) => ({
    value: c.id,
    label: c.display_name,
  }));

  const expectedRevision =
    loadedRecord &&
    loadedRecord.tenantId === tenantId &&
    loadedRecord.policyId === policyId.trim()
      ? loadedRecord.revision
      : 0;

  return (
    <section
      aria-label="Draft voting policy proposals"
      className="mx-6 mb-8 mt-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5"
    >
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          <div className="flex items-center gap-2">
            <ShieldAlert size={18} className="text-[var(--warning)]" aria-hidden="true" />
            <h2 className="text-base font-semibold text-[var(--foreground)]">
              Draft Voting Policy Proposals (Review Only)
            </h2>
          </div>
          <p className="mt-1 text-sm text-[var(--muted-foreground)]">
            Prepare immutable draft proposals for platform review. Proposals are never activated,
            are not copied into live voting policies, and do not enable ballot execution.
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          disabled={busy || companiesLoading}
          onClick={handleResetNewDraft}
        >
          Clear / New Draft
        </Button>
      </div>

      {companiesError && (
        <div
          role="alert"
          className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--destructive)] bg-[var(--color-error-bg)] px-3 py-2 text-sm text-[var(--destructive)]"
        >
          <span>{companiesError}</span>
          <Button
            variant="secondary"
            size="sm"
            leadingIcon={RefreshCw}
            disabled={companiesLoading}
            onClick={() => void loadCompanies()}
          >
            Retry
          </Button>
        </div>
      )}

      {!companiesLoading && !companiesError && companies.length === 0 ? (
        <p className="text-sm text-[var(--muted-foreground)]">
          No active company workspaces are available for draft voting policy proposals.
        </p>
      ) : (
        <form onSubmit={(e) => void handleSaveDraft(e)} noValidate className="grid gap-4">
          <div className="grid gap-3 md:grid-cols-4 md:items-end">
            <AppSelectField
              id="vp-tenant-id"
              label="Active Company"
              required
              value={tenantId}
              disabled={busy || companiesLoading}
              onChange={(val) => {
                setTenantId(val);
                setLoadedRecord(null);
                pendingRequestRef.current = null;
                clearFeedback();
              }}
              options={companyOptions}
            />
            <AppTextField
              id="vp-policy-id"
              label="Policy ID"
              required
              placeholder="e.g. board_ordinary_resolution"
              value={policyId}
              disabled={busy}
              onChange={(val) => {
                setPolicyId(val);
                if (loadedRecord && loadedRecord.policyId !== val.trim()) {
                  setLoadedRecord(null);
                }
                clearFeedback();
              }}
            />
            <AppTextField
              id="vp-revision-query"
              label="Revision (optional)"
              placeholder="Latest"
              value={revisionQuery}
              disabled={busy}
              onChange={(val) => {
                setRevisionQuery(val);
                clearFeedback();
              }}
            />
            <Button
              variant="secondary"
              size="md"
              disabled={busy || !tenantId || !policyId.trim()}
              loading={loadingDraft}
              onClick={() => void handleLoadDraft()}
            >
              Load Draft
            </Button>
          </div>

          <div className="grid gap-3 md:grid-cols-3">
            <AppSelectField
              id="vp-method"
              label="Voting Method"
              required
              value={method}
              disabled={busy}
              onChange={handleMethodChange}
              options={[
                { value: "Open", label: "Open" },
                { value: "Secret Ballot", label: "Secret Ballot" },
              ]}
            />
            <AppSelectField
              id="vp-basis"
              label="Majority Basis"
              required
              value={basis}
              disabled={busy}
              onChange={(val) => {
                setBasis(val as VotingPolicyBasis);
                clearFeedback();
              }}
              options={[
                { value: "decisive", label: "Decisive votes" },
                { value: "cast", label: "All cast votes" },
                { value: "electorate", label: "Total electorate" },
              ]}
            />
            <AppSelectField
              id="vp-comparison"
              label="Majority Comparison"
              required
              value={comparison}
              disabled={busy}
              onChange={(val) => {
                setComparison(val as VotingPolicyComparison);
                clearFeedback();
              }}
              options={[
                { value: "gt", label: "Strictly greater than (>)" },
                { value: "gte", label: "Greater than or equal (>=)" },
              ]}
            />
          </div>

          <div className="grid gap-3 md:grid-cols-3">
            <AppTextField
              id="vp-numerator"
              label="Numerator (1–10,000)"
              required
              value={numeratorText}
              disabled={busy}
              onChange={(val) => {
                setNumeratorText(val);
                clearFeedback();
              }}
            />
            <AppTextField
              id="vp-denominator"
              label="Denominator (1–10,000)"
              required
              value={denominatorText}
              disabled={busy}
              onChange={(val) => {
                setDenominatorText(val);
                clearFeedback();
              }}
            />
            <AppTextField
              id="vp-min-cast"
              label="Minimum Ballots Cast (1–10,000)"
              required
              value={minCastText}
              disabled={busy}
              onChange={(val) => {
                setMinCastText(val);
                clearFeedback();
              }}
            />
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <AppTextArea
              id="vp-applicable-to"
              label="Applicable To (review note only)"
              required
              maxLength={500}
              placeholder="Describe which resolutions or motions this draft applies to"
              value={applicableTo}
              disabled={busy}
              onChange={(val) => {
                setApplicableTo(val);
                clearFeedback();
              }}
            />
            <AppTextArea
              id="vp-eligible-voters"
              label="Eligible Voters (review note only)"
              required
              maxLength={500}
              placeholder="Describe which governance roles would be eligible to vote"
              value={eligibleVoters}
              disabled={busy}
              onChange={(val) => {
                setEligibleVoters(val);
                clearFeedback();
              }}
            />
          </div>

          <div className="grid gap-2 rounded-lg border border-[var(--border)] p-3 sm:grid-cols-2 lg:grid-cols-3">
            <AppCheckbox
              id="vp-reopen-allowed"
              label="Allow reopening vote"
              checked={reopenAllowed}
              disabled={busy}
              onChange={(checked) => {
                setReopenAllowed(checked);
                clearFeedback();
              }}
            />
            <AppCheckbox
              id="vp-seconder-required"
              label="Require seconder"
              checked={seconderRequired}
              disabled={busy}
              onChange={(checked) => {
                setSeconderRequired(checked);
                clearFeedback();
              }}
            />
            <AppCheckbox
              id="vp-recheck-at-close"
              label="Recheck eligibility at close"
              checked={recheckAtClose}
              disabled={busy}
              onChange={(checked) => {
                setRecheckAtClose(checked);
                clearFeedback();
              }}
            />
            <AppCheckbox
              id="vp-visible-live-tally"
              label="Show live tally (Open only)"
              checked={isSecretBallot ? false : visibleLiveTally}
              disabled={busy || isSecretBallot}
              onChange={(checked) => {
                setVisibleLiveTally(checked);
                clearFeedback();
              }}
            />
            <AppCheckbox
              id="vp-visible-named-ballots"
              label="Show named ballots (Open only)"
              checked={isSecretBallot ? false : visibleNamedBallots}
              disabled={busy || isSecretBallot}
              onChange={(checked) => {
                setVisibleNamedBallots(checked);
                clearFeedback();
              }}
            />
          </div>

          {formError && (
            <div
              role="alert"
              className="rounded-lg border border-[var(--destructive)] bg-[var(--color-error-bg)] px-3 py-2 text-sm text-[var(--destructive)]"
            >
              {formError}
            </div>
          )}

          {statusMessage && (
            <div
              role="status"
              className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm text-[var(--foreground)]"
            >
              {statusMessage}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-[var(--muted-foreground)]">
              {expectedRevision > 0
                ? `Next save writes immutable Draft v${expectedRevision + 1} (from v${expectedRevision}).`
                : "Next save creates immutable Draft v1."}
            </span>
            <Button
              type="submit"
              variant="primary"
              size="md"
              leadingIcon={Save}
              disabled={busy || companiesLoading || !tenantId}
              loading={savingDraft}
            >
              Save Draft Revision
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
