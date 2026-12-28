import React, { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw, Save, ShieldAlert, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../../components/buttons/Button";
import { AppCheckbox } from "../../components/forms/AppCheckbox";
import { AppSelectField } from "../../components/forms/AppSelectField";
import { AppTextArea } from "../../components/forms/AppTextArea";
import { AppTextField } from "../../components/forms/AppTextField";
import { SConfirmModal } from "../../components/modals/SConfirmModal";
import { convayAuth } from "../../services/supabase/convayAuth";
import { listCompanies, type CompanySummary } from "../../services/saas/companyDirectory";
import { useAccessSnapshot } from "../../services/supabase/convayAccess";
import {
  createDefaultVotingPolicyParameters,
  issueVotingPolicy,
  prepareVotingPolicyProposal,
  readApprovedVotingPolicy,
  readVotingPolicyProposal,
  validateVotingPolicyDraft,
  type ApprovedVotingPolicyRecord,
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
 * AD-07 immutable draft and explicit approved-policy issuance.
 * SQL retains the sole active platform super_admin and active company checks.
 * Issuing a policy is separate from enabling live ballot execution.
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

  const [approvedRecord, setApprovedRecord] = useState<ApprovedVotingPolicyRecord | null>(null);
  const [checkedScope, setCheckedScope] = useState<string | null>(null);
  const [govBodies, setGovBodies] = useState<Array<{ id: string; label: string }>>([]);
  const [bodyRecordId, setBodyRecordId] = useState("");
  const [loadingApproved, setLoadingApproved] = useState(false);
  const [issuingApproved, setIssuingApproved] = useState(false);
  const [issueError, setIssueError] = useState<string | null>(null);
  const [issueNotice, setIssueNotice] = useState<string | null>(null);
  const [confirmIssueOpen, setConfirmIssueOpen] = useState(false);

  const pendingRequestRef = useRef<{ signature: string; id: string } | null>(null);
  const pendingIssueRef = useRef<{ signature: string; id: string } | null>(null);
  const busy = loadingDraft || savingDraft || loadingApproved || issuingApproved;
  const isSecretBallot = method === "Secret Ballot";
  const currentScope = JSON.stringify([tenantId, policyId.trim()]);
  const approvedChecked = checkedScope === currentScope;
  const canIssue = approvedChecked && !!loadedRecord &&
    loadedRecord.tenantId === tenantId && loadedRecord.policyId === policyId.trim() &&
    govBodies.some(body => body.id === bodyRecordId);

  const clearIssueContext = useCallback(() => {
    setApprovedRecord(null);
    setCheckedScope(null);
    setGovBodies([]);
    setBodyRecordId("");
    setIssueError(null);
    setIssueNotice(null);
    setConfirmIssueOpen(false);
    pendingIssueRef.current = null;
  }, []);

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

  useEffect(() => {
    clearIssueContext();
  }, [currentScope, clearIssueContext]);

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
    clearIssueContext();
    setRevisionQuery("");
    applyParameters(createDefaultVotingPolicyParameters());
    pendingRequestRef.current = null;
    pendingIssueRef.current = null;
    clearFeedback();
  };

  const handleLoadApproved = async () => {
    if (busy || !tenantId || !policyId.trim()) return;
    setLoadingApproved(true);
    // A failed refresh must never retain a prior scope/version or display it as current.
    const priorSelection = approvedChecked ? bodyRecordId : "";
    clearIssueContext();
    try {
      const [approved, bodyRes] = await Promise.all([
        readApprovedVotingPolicy(tenantId, policyId.trim()),
        convayAuth
          .registry<{ id: string; body_id?: string; body_name?: string; status?: string }>("bms.govbodies", "list"),
      ]);
      // The raw registry returns authoritative tenant_id/record_id on the SQL
      // row, not on the payload. NULL or missing workspace must not match.
      const scopedActiveBodies = bodyRes.records
        .flatMap(row => {
          const payload = row.payload;
          const recId = row.record_id;
          if (row.tenant_id !== tenantId || payload?.status !== "Active" ||
              typeof recId !== "string" || !recId.trim() || recId !== payload.id) return [];
          const title = String(payload.body_name ?? payload.body_id ?? recId).trim();
          return [{ id: recId, label: `${title} (${recId})` }];
        });
      setGovBodies(scopedActiveBodies);
      setApprovedRecord(approved);
      setCheckedScope(currentScope);
      const selected = [priorSelection, approved?.bodyRecordId ?? "", scopedActiveBodies[0]?.id ?? ""]
        .find(id => scopedActiveBodies.some(body => body.id === id)) ?? "";
      setBodyRecordId(selected);
      if (approved) {
        setIssueNotice(`Approved policy v${approved.version} verified (proposal rev ${approved.proposalRevision}).`);
      } else {
        setIssueNotice(`No approved voting policy version issued yet for "${policyId.trim()}".`);
      }
    } catch (err) {
      setIssueError(err instanceof Error ? err.message : "Could not check approved voting policy.");
    } finally {
      setLoadingApproved(false);
    }
  };

  const handleConfirmIssuePolicy = async () => {
    if (!canIssue || !loadedRecord || issuingApproved) return;
    setIssueError(null);
    setIssueNotice(null);
    const cleanPolicy = loadedRecord.policyId;
    const expectedVersion =
      approvedRecord && approvedRecord.tenantId === tenantId && approvedRecord.policyId === cleanPolicy
        ? approvedRecord.version
        : 0;
    const sig = JSON.stringify({
      tenantId,
      policyId: cleanPolicy,
      proposalRevision: loadedRecord.revision,
      expectedVersion,
      bodyRecordId: bodyRecordId.trim(),
    });
    const requestId =
      pendingIssueRef.current && pendingIssueRef.current.signature === sig
        ? pendingIssueRef.current.id
        : crypto.randomUUID();
    pendingIssueRef.current = { signature: sig, id: requestId };
    setIssuingApproved(true);
    try {
      const { receipt, record } = await issueVotingPolicy({
        tenantId,
        policyId: cleanPolicy,
        proposalRevision: loadedRecord.revision,
        expectedVersion,
        requestId,
        bodyRecordId: bodyRecordId.trim(),
      });
      pendingIssueRef.current = null;
      setConfirmIssueOpen(false);
      setApprovedRecord(record);
      setCheckedScope(currentScope);
      const replayNote = receipt.replayed ? " (replayed)" : "";
      const msg = `Issued Approved Voting Policy v${record.version}${replayNote} from Draft v${record.proposalRevision}.`;
      setIssueNotice(msg);
      toast.success(msg);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not issue approved voting policy.";
      setIssueError(msg);
      toast.error(msg);
      if (err instanceof Error && err.name === "VotingPolicyProposalRejected") {
        pendingIssueRef.current = null;
      }
      setConfirmIssueOpen(false);
    } finally {
      setIssuingApproved(false);
    }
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
            Prepare immutable draft proposals for platform review. Drafts do not enable ballot execution.
            Use the approved policy issuance controls below to issue a separate immutable policy version.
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

      {companies.length > 0 && (
        <div className="mt-6 border-t border-[var(--border)] pt-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[var(--foreground)] flex items-center gap-1.5">
                <CheckCircle2 size={15} className="text-[var(--success)]" aria-hidden="true" />
                Approved Voting Policy Issuance (Canonical &amp; Immutable)
              </h3>
              <p className="text-xs text-[var(--muted-foreground)]">
                Issue an immutable approved policy version linked to an Active governance body. Eligibility rule is fixed to{" "}
                <code>present_eligible_nonrecused</code>.
              </p>
            </div>
            <Button
              variant="secondary"
              size="sm"
              disabled={busy || !tenantId || !policyId.trim()}
              loading={loadingApproved}
              onClick={() => void handleLoadApproved()}
            >
              Check Approved Policy
            </Button>
          </div>

          <div className="grid gap-3 md:grid-cols-3 md:items-end">
            {govBodies.length > 0 ? (
              <AppSelectField
                key="vp-body-select"
                id="vp-body-record"
                label="Active Governance Body"
                value={bodyRecordId}
                disabled={busy}
                onChange={(val) => {
                  setBodyRecordId(val);
                  setIssueError(null);
                }}
                options={[
                  { value: "", label: "Select an Active governance body..." },
                  ...govBodies.map((b) => ({ value: b.id, label: b.label })),
                ]}
              />
            ) : (
              <AppTextField
                key="vp-body-text"
                id="vp-body-record"
                label="Active Governance Body Record ID"
                placeholder="Check Approved Policy to load active bodies"
                value={bodyRecordId}
                disabled
                onChange={(val) => {
                  setBodyRecordId(val);
                  setIssueError(null);
                }}
              />
            )}
            <AppTextField
              id="vp-eligibility-rule"
              label="Eligibility Rule"
              value="present_eligible_nonrecused"
              disabled
              onChange={() => undefined}
            />
            <Button
              variant="primary"
              size="md"
              disabled={busy || !canIssue}
              loading={issuingApproved}
              onClick={() => setConfirmIssueOpen(true)}
            >
              Issue Approved Version
            </Button>
          </div>

          {approvedChecked && approvedRecord && (
            <div className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs text-[var(--foreground)]">
              <strong>Approved v{approvedRecord.version}</strong> · Draft rev {approvedRecord.proposalRevision} · Body{" "}
              <code>{approvedRecord.bodyRecordId}</code> · Rule <code>{approvedRecord.eligibilityRule}</code> · SHA{" "}
              <code>{approvedRecord.parametersSha256.slice(0, 12)}…</code>
            </div>
          )}
          {issueError && (
            <div role="alert" className="rounded-lg border border-[var(--destructive)] bg-[var(--color-error-bg)] px-3 py-2 text-sm text-[var(--destructive)]">
              {issueError}
            </div>
          )}
          {issueNotice && (
            <div role="status" className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs text-[var(--foreground)]">
              {issueNotice}
            </div>
          )}
        </div>
      )}

      {confirmIssueOpen && loadedRecord && canIssue && (
        <SConfirmModal
          title="Issue Approved Voting Policy Version"
          message={`Issue "${loadedRecord.policyId}" from immutable Draft v${loadedRecord.revision} for governance body "${bodyRecordId.trim()}" under rule present_eligible_nonrecused? Approved versions are immutable.`}
          confirmLabel="Issue Approved Version"
          onConfirm={() => { void handleConfirmIssuePolicy(); }}
          onClose={() => { if (!issuingApproved) setConfirmIssueOpen(false); }}
        />
      )}
    </section>
  );
}
