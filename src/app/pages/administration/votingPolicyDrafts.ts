import { convayAuth } from "../../services/supabase/convayAuth";

export type VotingPolicyMethod = "Open" | "Secret Ballot";
export type VotingPolicyBasis = "decisive" | "cast" | "electorate";
export type VotingPolicyComparison = "gt" | "gte";

export interface VotingPolicyParameters {
  method: VotingPolicyMethod;
  numerator: number;
  denominator: number;
  basis: VotingPolicyBasis;
  comparison: VotingPolicyComparison;
  min_cast: number;
  reopen_allowed: boolean;
  seconder_required: boolean;
  recheck_at_close: boolean;
  visible_live_tally: boolean;
  visible_named_ballots: boolean;
  applicable_to: string;
  eligible_voters: string;
}

export interface VotingPolicyProposalReceipt {
  tenantId: string;
  policyId: string;
  revision: number;
  status: "Draft";
  replayed: boolean;
}

export interface VotingPolicyProposalRecord {
  tenantId: string;
  policyId: string;
  revision: number;
  status: "Draft";
  parameters: VotingPolicyParameters;
  createdAt: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POLICY_ID = /^[A-Za-z0-9_-]{1,180}$/;
const REQUEST_ID = /^[A-Za-z0-9_-]{16,128}$/;

const REQUIRED_KEYS = [
  "method",
  "numerator",
  "denominator",
  "basis",
  "comparison",
  "min_cast",
  "reopen_allowed",
  "seconder_required",
  "recheck_at_close",
  "visible_live_tally",
  "visible_named_ballots",
  "applicable_to",
  "eligible_voters",
] as const;

const REJECTION_CODES = new Set(["22023", "22P02", "23505", "40001", "42501"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isValidBoundInt = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 10000;

export function createDefaultVotingPolicyParameters(): VotingPolicyParameters {
  return {
    method: "Open",
    numerator: 1,
    denominator: 2,
    basis: "decisive",
    comparison: "gt",
    min_cast: 1,
    reopen_allowed: false,
    seconder_required: true,
    recheck_at_close: true,
    visible_live_tally: false,
    visible_named_ballots: false,
    applicable_to: "",
    eligible_voters: "",
  };
}

export function normalizeVotingPolicyParameters(
  params: VotingPolicyParameters,
): VotingPolicyParameters {
  const isSecret = params.method === "Secret Ballot";
  return {
    method: params.method,
    numerator: params.numerator,
    denominator: params.denominator,
    basis: params.basis,
    comparison: params.comparison,
    min_cast: params.min_cast,
    reopen_allowed: Boolean(params.reopen_allowed),
    seconder_required: Boolean(params.seconder_required),
    recheck_at_close: Boolean(params.recheck_at_close),
    visible_live_tally: isSecret ? false : Boolean(params.visible_live_tally),
    visible_named_ballots: isSecret ? false : Boolean(params.visible_named_ballots),
    applicable_to: params.applicable_to.trim(),
    eligible_voters: params.eligible_voters.trim(),
  };
}

export function validateVotingPolicyParameters(raw: unknown): string | null {
  if (!isRecord(raw)) {
    return "Voting policy parameters must be an object.";
  }
  const keys = Object.keys(raw);
  if (keys.length !== REQUIRED_KEYS.length || REQUIRED_KEYS.some((key) => !(key in raw))) {
    return "Voting policy proposal must contain the exact 13 required fields.";
  }
  const method = raw.method;
  if (method !== "Open" && method !== "Secret Ballot") {
    return "Voting method must be Open or Secret Ballot.";
  }
  const basis = raw.basis;
  if (basis !== "decisive" && basis !== "cast" && basis !== "electorate") {
    return "Majority basis must be decisive, cast, or electorate.";
  }
  const comparison = raw.comparison;
  if (comparison !== "gt" && comparison !== "gte") {
    return "Majority comparison must be greater than (gt) or at least (gte).";
  }
  if (!isValidBoundInt(raw.numerator)) {
    return "Numerator must be a whole number between 1 and 10,000.";
  }
  if (!isValidBoundInt(raw.denominator)) {
    return "Denominator must be a whole number between 1 and 10,000.";
  }
  if (raw.numerator > raw.denominator) {
    return "Numerator cannot exceed denominator.";
  }
  if (!isValidBoundInt(raw.min_cast)) {
    return "Minimum ballots cast must be a whole number between 1 and 10,000.";
  }
  for (const flag of [
    "reopen_allowed",
    "seconder_required",
    "recheck_at_close",
    "visible_live_tally",
    "visible_named_ballots",
  ] as const) {
    if (typeof raw[flag] !== "boolean") {
      return `Flag "${flag}" must be a boolean.`;
    }
  }
  if (method === "Secret Ballot" && (raw.visible_live_tally || raw.visible_named_ballots)) {
    return "Secret Ballot proposals cannot show live tallies or named ballots.";
  }
  if (typeof raw.applicable_to !== "string") {
    return "Applicable To must be text.";
  }
  const applicableLength = raw.applicable_to.trim().length;
  if (applicableLength < 1 || applicableLength > 500) {
    return "Applicable To must be between 1 and 500 characters.";
  }
  if (typeof raw.eligible_voters !== "string") {
    return "Eligible Voters must be text.";
  }
  const eligibleLength = raw.eligible_voters.trim().length;
  if (eligibleLength < 1 || eligibleLength > 500) {
    return "Eligible Voters must be between 1 and 500 characters.";
  }
  return null;
}

export function validateVotingPolicyDraft(input: {
  tenantId: string;
  policyId: string;
  expectedRevision: number;
  requestId: string;
  parameters: VotingPolicyParameters;
}): string | null {
  if (!UUID.test(input.tenantId)) {
    return "Select an active company workspace.";
  }
  if (!POLICY_ID.test(input.policyId)) {
    return "Policy ID must be 1–180 characters using letters, numbers, underscores, or hyphens.";
  }
  if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) {
    return "Expected revision must be a non-negative whole number.";
  }
  if (!REQUEST_ID.test(input.requestId)) {
    return "A valid request identifier (16–128 characters) is required.";
  }
  return validateVotingPolicyParameters(input.parameters);
}

function canonicalParametersMatch(
  actual: VotingPolicyParameters,
  expected: VotingPolicyParameters,
): boolean {
  return REQUIRED_KEYS.every((key) => actual[key] === expected[key]);
}

function assertProposalRecord(
  raw: unknown,
  expected: { tenantId: string; policyId: string; revision?: number },
): VotingPolicyProposalRecord {
  if (!isRecord(raw)) {
    throw new Error("Voting policy SQL readback returned an invalid record.");
  }
  if (
    raw.tenantId !== expected.tenantId ||
    raw.policyId !== expected.policyId ||
    raw.status !== "Draft" ||
    typeof raw.revision !== "number" ||
    !Number.isSafeInteger(raw.revision) ||
    raw.revision < 1 ||
    (expected.revision !== undefined && raw.revision !== expected.revision) ||
    typeof raw.createdAt !== "string" ||
    raw.createdAt.trim().length === 0
  ) {
    throw new Error("Voting policy SQL readback identity did not match the request.");
  }
  const paramError = validateVotingPolicyParameters(raw.parameters);
  if (paramError) {
    throw new Error(`Voting policy SQL readback returned invalid parameters: ${paramError}`);
  }
  return {
    tenantId: raw.tenantId,
    policyId: raw.policyId,
    revision: raw.revision,
    status: "Draft",
    parameters: raw.parameters as unknown as VotingPolicyParameters,
    createdAt: raw.createdAt,
  };
}

export interface ApprovedVotingPolicyReceipt {
  tenantId: string;
  policyId: string;
  version: number;
  proposalRevision: number;
  bodyRecordId: string;
  status: "Approved";
  replayed: boolean;
}

export interface ApprovedVotingPolicyRecord {
  tenantId: string;
  policyId: string;
  version: number;
  proposalRevision: number;
  bodyRecordId: string;
  eligibilityRule: "present_eligible_nonrecused";
  status: "Approved";
  approvedBy: string;
  approvedAt: string;
  parameters: VotingPolicyParameters;
  parametersSha256: string;
}

type VotingPolicyRpcName =
  | "convay_prepare_voting_policy"
  | "convay_read_voting_policy_proposal"
  | "convay_issue_voting_policy"
  | "convay_read_approved_voting_policy";

async function rpcVotingPolicy<T>(
  rpcName: VotingPolicyRpcName,
  body: Record<string, unknown>,
): Promise<T> {
  const response = await convayAuth.authenticatedRequest(`/rest/v1/rpc/${rpcName}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const code =
      isRecord(payload) && typeof payload.code === "string" ? payload.code : undefined;
    const message =
      isRecord(payload) && typeof payload.message === "string"
        ? payload.message
        : "Voting policy draft request failed. Refresh and retry.";
    const err = new Error(message);
    if (
      (rpcName === "convay_prepare_voting_policy" || rpcName === "convay_issue_voting_policy") &&
      response.status >= 400 &&
      response.status < 500 &&
      code &&
      REJECTION_CODES.has(code)
    ) {
      err.name = "VotingPolicyProposalRejected";
    }
    throw err;
  }
  return payload as T;
}

export async function readVotingPolicyProposal(
  tenantId: string,
  policyId: string,
  revision?: number,
): Promise<VotingPolicyProposalRecord | null> {
  const cleanPolicy = policyId.trim();
  if (!UUID.test(tenantId)) {
    throw new Error("Select an active company workspace.");
  }
  if (!POLICY_ID.test(cleanPolicy)) {
    throw new Error("Policy ID must be 1–180 characters using letters, numbers, underscores, or hyphens.");
  }
  if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1)) {
    throw new Error("Revision must be a positive whole number.");
  }
  const raw = await rpcVotingPolicy<unknown>("convay_read_voting_policy_proposal", {
    p_tenant: tenantId,
    p_policy: cleanPolicy,
    p_revision: revision ?? null,
  });
  if (raw === null || raw === undefined) return null;
  return assertProposalRecord(raw, { tenantId, policyId: cleanPolicy, revision });
}

export async function prepareVotingPolicyProposal(input: {
  tenantId: string;
  policyId: string;
  expectedRevision: number;
  requestId: string;
  parameters: VotingPolicyParameters;
}): Promise<{ receipt: VotingPolicyProposalReceipt; record: VotingPolicyProposalRecord }> {
  const cleanPolicy = input.policyId.trim();
  const normalizedParams = normalizeVotingPolicyParameters(input.parameters);
  const validationError = validateVotingPolicyDraft({
    tenantId: input.tenantId,
    policyId: cleanPolicy,
    expectedRevision: input.expectedRevision,
    requestId: input.requestId,
    parameters: normalizedParams,
  });
  if (validationError) {
    throw new Error(validationError);
  }

  const rawReceipt = await rpcVotingPolicy<unknown>("convay_prepare_voting_policy", {
    p_tenant: input.tenantId,
    p_policy: cleanPolicy,
    p_expected_revision: input.expectedRevision,
    p_request: input.requestId,
    p_parameters: normalizedParams,
  });

  if (
    !isRecord(rawReceipt) ||
    rawReceipt.tenantId !== input.tenantId ||
    rawReceipt.policyId !== cleanPolicy ||
    rawReceipt.status !== "Draft" ||
    typeof rawReceipt.revision !== "number" ||
    !Number.isSafeInteger(rawReceipt.revision) ||
    rawReceipt.revision !== input.expectedRevision + 1 ||
    typeof rawReceipt.replayed !== "boolean"
  ) {
    throw new Error(
      "Voting policy proposal receipt did not match the requested draft revision. Load the latest revision before retrying.",
    );
  }

  const receipt: VotingPolicyProposalReceipt = {
    tenantId: rawReceipt.tenantId,
    policyId: rawReceipt.policyId,
    revision: rawReceipt.revision,
    status: "Draft",
    replayed: rawReceipt.replayed,
  };

  const record = await readVotingPolicyProposal(input.tenantId, cleanPolicy, receipt.revision);
  if (!record || !canonicalParametersMatch(record.parameters, normalizedParams)) {
    throw new Error(
      "Voting policy draft was acknowledged, but SQL readback did not confirm the saved parameters. Load the latest revision before retrying.",
    );
  }

  return { receipt, record };
}

function assertApprovedPolicyRecord(
  raw: unknown,
  expected: { tenantId: string; policyId: string; version?: number },
): ApprovedVotingPolicyRecord {
  if (!isRecord(raw)) {
    throw new Error("Approved voting policy SQL readback returned an invalid record.");
  }
  if (
    raw.tenantId !== expected.tenantId ||
    raw.policyId !== expected.policyId ||
    raw.status !== "Approved" ||
    raw.eligibilityRule !== "present_eligible_nonrecused" ||
    typeof raw.version !== "number" ||
    !Number.isSafeInteger(raw.version) ||
    raw.version < 1 ||
    (expected.version !== undefined && raw.version !== expected.version) ||
    typeof raw.proposalRevision !== "number" ||
    !Number.isSafeInteger(raw.proposalRevision) ||
    raw.proposalRevision < 1 ||
    typeof raw.bodyRecordId !== "string" ||
    raw.bodyRecordId.trim().length === 0 ||
    typeof raw.parametersSha256 !== "string" ||
    raw.parametersSha256.trim().length === 0
  ) {
    throw new Error("Approved voting policy SQL readback identity did not match the request.");
  }
  const paramError = validateVotingPolicyParameters(raw.parameters);
  if (paramError) {
    throw new Error(`Approved voting policy SQL readback returned invalid parameters: ${paramError}`);
  }
  return {
    tenantId: raw.tenantId,
    policyId: raw.policyId,
    version: raw.version,
    proposalRevision: raw.proposalRevision,
    bodyRecordId: raw.bodyRecordId,
    eligibilityRule: "present_eligible_nonrecused",
    status: "Approved",
    approvedBy: typeof raw.approvedBy === "string" ? raw.approvedBy : "",
    approvedAt: typeof raw.approvedAt === "string" ? raw.approvedAt : "",
    parameters: raw.parameters as unknown as VotingPolicyParameters,
    parametersSha256: raw.parametersSha256,
  };
}

export async function readApprovedVotingPolicy(
  tenantId: string,
  policyId: string,
  version?: number,
): Promise<ApprovedVotingPolicyRecord | null> {
  const cleanPolicy = policyId.trim();
  if (!UUID.test(tenantId)) {
    throw new Error("Select an active company workspace.");
  }
  if (!POLICY_ID.test(cleanPolicy)) {
    throw new Error("Policy ID must be 1–180 characters using letters, numbers, underscores, or hyphens.");
  }
  if (version !== undefined && (!Number.isSafeInteger(version) || version < 1)) {
    throw new Error("Policy version must be a positive whole number.");
  }
  const raw = await rpcVotingPolicy<unknown>("convay_read_approved_voting_policy", {
    p_tenant: tenantId,
    p_policy: cleanPolicy,
    p_version: version ?? null,
  });
  if (raw === null || raw === undefined) return null;
  return assertApprovedPolicyRecord(raw, { tenantId, policyId: cleanPolicy, version });
}

export async function issueVotingPolicy(input: {
  tenantId: string;
  policyId: string;
  proposalRevision: number;
  expectedVersion: number;
  requestId: string;
  bodyRecordId: string;
}): Promise<{ receipt: ApprovedVotingPolicyReceipt; record: ApprovedVotingPolicyRecord }> {
  const cleanPolicy = input.policyId.trim();
  const cleanBody = input.bodyRecordId.trim();
  if (!UUID.test(input.tenantId)) {
    throw new Error("Select an active company workspace.");
  }
  if (!POLICY_ID.test(cleanPolicy)) {
    throw new Error("Policy ID must be 1–180 characters using letters, numbers, underscores, or hyphens.");
  }
  if (!Number.isSafeInteger(input.proposalRevision) || input.proposalRevision < 1) {
    throw new Error("Load or save a verified draft proposal revision before issuing.");
  }
  if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0) {
    throw new Error("Expected approved version must be a non-negative integer.");
  }
  if (!REQUEST_ID.test(input.requestId)) {
    throw new Error("A valid request identifier (16–128 characters) is required.");
  }
  if (!cleanBody || cleanBody.length > 180) {
    throw new Error("Select an active governance body record to issue an approved voting policy.");
  }

  const rawReceipt = await rpcVotingPolicy<unknown>("convay_issue_voting_policy", {
    p_tenant: input.tenantId,
    p_policy: cleanPolicy,
    p_proposal_revision: input.proposalRevision,
    p_expected_version: input.expectedVersion,
    p_request: input.requestId,
    p_body_record: cleanBody,
    p_eligibility_rule: "present_eligible_nonrecused",
  });

  if (
    !isRecord(rawReceipt) ||
    rawReceipt.tenantId !== input.tenantId ||
    rawReceipt.policyId !== cleanPolicy ||
    rawReceipt.status !== "Approved" ||
    rawReceipt.bodyRecordId !== cleanBody ||
    rawReceipt.proposalRevision !== input.proposalRevision ||
    typeof rawReceipt.version !== "number" ||
    !Number.isSafeInteger(rawReceipt.version) ||
    rawReceipt.version !== input.expectedVersion + 1 ||
    typeof rawReceipt.replayed !== "boolean"
  ) {
    throw new Error("Approved voting policy receipt did not match the requested issuance version.");
  }

  const receipt: ApprovedVotingPolicyReceipt = {
    tenantId: rawReceipt.tenantId,
    policyId: rawReceipt.policyId,
    version: rawReceipt.version,
    proposalRevision: rawReceipt.proposalRevision,
    bodyRecordId: rawReceipt.bodyRecordId,
    status: "Approved",
    replayed: rawReceipt.replayed,
  };

  const record = await readApprovedVotingPolicy(input.tenantId, cleanPolicy, receipt.version);
  if (
    !record ||
    record.proposalRevision !== input.proposalRevision ||
    record.bodyRecordId !== cleanBody
  ) {
    throw new Error(
      "Voting policy issuance was acknowledged, but SQL readback did not confirm the approved version.",
    );
  }

  return { receipt, record };
}
