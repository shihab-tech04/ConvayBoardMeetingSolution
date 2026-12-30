export type VoteChoice = "For" | "Against" | "Abstain";

export interface Scope {
  tenantId: string;
  meetingId: string;
  sessionId: string;
}

export interface MotionCommand {
  action: "motion";
  agendaId: string;
  title: string;
  wording: string;
  seconderId: string | null;
  notes: string;
  amendments: string;
  votingRequired: boolean;
  requestId: string;
}

export interface OpenVoteCommand {
  action: "open";
  motionId: string;
  policyId: string;
  policyVersion: number;
  voteTitle: string;
  voteNotes: string;
  requestId: string;
}

export interface CastVoteCommand {
  action: "cast";
  roundId: string;
  choice: VoteChoice;
  requestId: string;
}

export interface CloseVoteCommand {
  action: "close";
  roundId: string;
  requestId: string;
}

export interface ReopenVoteCommand {
  action: "reopen";
  motionId: string;
  priorRoundId: string;
  policyId: string;
  policyVersion: number;
  reason: string;
  voteTitle?: string | null;
  voteNotes?: string | null;
  requestId: string;
}

export interface RecuseCommand {
  action: "recuse";
  agendaId: string;
  voterId: string;
  requestId: string;
}

export type VotingMutation =
  | MotionCommand
  | OpenVoteCommand
  | CastVoteCommand
  | CloseVoteCommand
  | ReopenVoteCommand
  | RecuseCommand;

export type Command =
  | VotingMutation
  | { action: "read"; roundId: string }
  | { action: "workspace" };

export interface ParsedRequest extends Scope {
  command: Command;
}

export interface PolicyView {
  policyId: string;
  version: number;
  method: "Open" | "Secret Ballot" | string;
  comparison: "gte" | "gt";
  numerator: number;
  denominator: number;
  basis: string;
}

export interface MotionView {
  motionId: string;
  agendaId: string;
  title: string;
  wording: string;
  proposerId: string;
  seconderId: string | null;
  amendments?: string | null;
  notes?: string | null;
  votingRequired: boolean;
}

export interface BallotEntryView {
  voter: string;
  choice: VoteChoice;
}

export interface RoundView {
  roundId: string;
  motionId: string;
  round: number;
  state: "Open" | "Closed";
  method: "Open" | "Secret Ballot" | string;
  policyId: string;
  policyVersion: number;
  voteTitle?: string | null;
  voteNotes?: string | null;
  for?: number;
  against?: number;
  abstain?: number;
  myRecorded: boolean;
  canCast?: boolean;
  ballots?: BallotEntryView[];
  outcome?: "Passed" | "Rejected" | string | null;
  reopenAllowed?: boolean;
  reopenReason?: string | null;
  priorRound?: string | null;
}

export interface RecusalView {
  agendaId: string;
  voterId: string;
}

export interface WorkspaceView extends Scope {
  quorumMet: boolean;
  canManage: boolean;
  eligibleAgendaIds: string[];
  policies: PolicyView[];
  motions: MotionView[];
  rounds: RoundView[];
  recusals: RecusalView[];
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const VALID_CHOICES = new Set<VoteChoice>(["For", "Against", "Abstain"]);

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function uuid(value: unknown): value is string {
  return typeof value === "string" && UUID_REGEX.test(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function optionalString(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return value;
  return typeof value === "string" ? value : undefined;
}

function nonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function positiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function normalizeId(value: string): string {
  return UUID_REGEX.test(value) ? value.toLowerCase() : value;
}

function sameId(a: unknown, b: unknown): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  return normalizeId(a) === normalizeId(b);
}

function isVoteChoice(value: unknown): value is VoteChoice {
  return typeof value === "string" && VALID_CHOICES.has(value as VoteChoice);
}

function parseScope(input: Record<string, unknown>): Scope | null {
  if (
    !uuid(input.tenantId) ||
    !nonEmptyString(input.meetingId) ||
    !nonEmptyString(input.sessionId)
  ) {
    return null;
  }
  return {
    tenantId: input.tenantId,
    meetingId: input.meetingId,
    sessionId: input.sessionId,
  };
}

function parseCommand(input: unknown): Command | null {
  if (!record(input) || typeof input.action !== "string") return null;

  switch (input.action) {
    case "workspace":
      return { action: "workspace" };

    case "read":
      if (!nonEmptyString(input.roundId)) return null;
      return { action: "read", roundId: input.roundId };

    case "motion": {
      const seconderId =
        input.seconderId === null
          ? null
          : nonEmptyString(input.seconderId)
            ? input.seconderId
            : undefined;
      if (
        !nonEmptyString(input.agendaId) ||
        !nonEmptyString(input.title) ||
        typeof input.wording !== "string" ||
        seconderId === undefined ||
        typeof input.notes !== "string" ||
        typeof input.amendments !== "string" ||
        typeof input.votingRequired !== "boolean" ||
        !nonEmptyString(input.requestId)
      ) {
        return null;
      }
      return {
        action: "motion",
        agendaId: input.agendaId,
        title: input.title,
        wording: input.wording,
        seconderId,
        notes: input.notes,
        amendments: input.amendments,
        votingRequired: input.votingRequired,
        requestId: input.requestId,
      };
    }

    case "open":
      if (
        !nonEmptyString(input.motionId) ||
        !nonEmptyString(input.policyId) ||
        !positiveInt(input.policyVersion) ||
        typeof input.voteTitle !== "string" ||
        typeof input.voteNotes !== "string" ||
        !nonEmptyString(input.requestId)
      ) {
        return null;
      }
      return {
        action: "open",
        motionId: input.motionId,
        policyId: input.policyId,
        policyVersion: input.policyVersion,
        voteTitle: input.voteTitle,
        voteNotes: input.voteNotes,
        requestId: input.requestId,
      };

    case "cast":
      if (
        !nonEmptyString(input.roundId) ||
        !isVoteChoice(input.choice) ||
        !nonEmptyString(input.requestId)
      ) {
        return null;
      }
      return {
        action: "cast",
        roundId: input.roundId,
        choice: input.choice,
        requestId: input.requestId,
      };

    case "close":
      if (!nonEmptyString(input.roundId) || !nonEmptyString(input.requestId)) {
        return null;
      }
      return {
        action: "close",
        roundId: input.roundId,
        requestId: input.requestId,
      };

    case "reopen":
      if (
        !nonEmptyString(input.motionId) ||
        !nonEmptyString(input.priorRoundId) ||
        !nonEmptyString(input.policyId) ||
        !positiveInt(input.policyVersion) ||
        !nonEmptyString(input.reason) ||
        !nonEmptyString(input.requestId)
      ) {
        return null;
      }
      if (
        input.voteTitle !== undefined &&
        input.voteTitle !== null &&
        typeof input.voteTitle !== "string"
      ) {
        return null;
      }
      if (
        input.voteNotes !== undefined &&
        input.voteNotes !== null &&
        typeof input.voteNotes !== "string"
      ) {
        return null;
      }
      return {
        action: "reopen",
        motionId: input.motionId,
        priorRoundId: input.priorRoundId,
        policyId: input.policyId,
        policyVersion: input.policyVersion,
        reason: input.reason,
        voteTitle: optionalString(input.voteTitle),
        voteNotes: optionalString(input.voteNotes),
        requestId: input.requestId,
      };

    case "recuse":
      if (
        !nonEmptyString(input.agendaId) ||
        !nonEmptyString(input.voterId) ||
        !nonEmptyString(input.requestId)
      ) {
        return null;
      }
      return {
        action: "recuse",
        agendaId: input.agendaId,
        voterId: input.voterId,
        requestId: input.requestId,
      };

    default:
      return null;
  }
}

export function parseRequest(input: unknown): ParsedRequest | null {
  if (!record(input)) return null;
  const scope = parseScope(input);
  if (!scope) return null;
  const command = parseCommand(input.command);
  if (!command) return null;
  return { ...scope, command };
}

function projectPolicies(raw: unknown): PolicyView[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>();
  const policies: PolicyView[] = [];
  for (const item of raw) {
    if (!record(item)) return null;
    if (
      !nonEmptyString(item.policyId) ||
      !positiveInt(item.version) ||
      !nonEmptyString(item.method) ||
      (item.comparison !== "gte" && item.comparison !== "gt") ||
      !positiveInt(item.numerator) ||
      !positiveInt(item.denominator) ||
      !nonEmptyString(item.basis)
    ) {
      return null;
    }
    const key = `${normalizeId(item.policyId)}@${item.version}`;
    if (seen.has(key)) return null;
    seen.add(key);
    policies.push({
      policyId: item.policyId,
      version: item.version,
      method: item.method,
      comparison: item.comparison,
      numerator: item.numerator,
      denominator: item.denominator,
      basis: item.basis,
    });
  }
  return policies;
}

function projectMotions(raw: unknown): MotionView[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>();
  const motions: MotionView[] = [];
  for (const item of raw) {
    if (!record(item)) return null;
    const seconderId =
      item.seconderId === null
        ? null
        : nonEmptyString(item.seconderId)
          ? item.seconderId
          : undefined;
    if (
      !nonEmptyString(item.motionId) ||
      !nonEmptyString(item.agendaId) ||
      !nonEmptyString(item.title) ||
      typeof item.wording !== "string" ||
      !nonEmptyString(item.proposerId) ||
      seconderId === undefined ||
      typeof item.votingRequired !== "boolean"
    ) {
      return null;
    }
    const idKey = normalizeId(item.motionId);
    if (seen.has(idKey)) return null;
    seen.add(idKey);
    motions.push({
      motionId: item.motionId,
      agendaId: item.agendaId,
      title: item.title,
      wording: item.wording,
      proposerId: item.proposerId,
      seconderId,
      amendments: optionalString(item.amendments),
      notes: optionalString(item.notes),
      votingRequired: item.votingRequired,
    });
  }
  return motions;
}

function projectRound(raw: unknown): RoundView | null {
  if (!record(raw)) return null;
  if (
    !nonEmptyString(raw.roundId) ||
    !nonEmptyString(raw.motionId) ||
    !positiveInt(raw.round) ||
    (raw.state !== "Open" && raw.state !== "Closed") ||
    !nonEmptyString(raw.method) ||
    !nonEmptyString(raw.policyId) ||
    !positiveInt(raw.policyVersion) ||
    typeof raw.myRecorded !== "boolean"
  ) {
    return null;
  }

  const isSecret = raw.method === "Secret Ballot";
  const isOpen = raw.state === "Open";

  // Secret ballots must never expose named ballots or live tallies while open.
  if (isSecret && raw.ballots !== undefined && raw.ballots !== null) {
    return null;
  }
  if (
    isSecret &&
    isOpen &&
    (raw.for !== undefined || raw.against !== undefined || raw.abstain !== undefined)
  ) {
    return null;
  }

  const hasAnyTally =
    raw.for !== undefined || raw.against !== undefined || raw.abstain !== undefined;
  let tallyFor: number | undefined;
  let tallyAgainst: number | undefined;
  let tallyAbstain: number | undefined;

  if (hasAnyTally) {
    if (
      !nonNegativeInt(raw.for) ||
      !nonNegativeInt(raw.against) ||
      !nonNegativeInt(raw.abstain)
    ) {
      return null;
    }
    tallyFor = raw.for;
    tallyAgainst = raw.against;
    tallyAbstain = raw.abstain;
  }

  let ballots: BallotEntryView[] | undefined;
  if (raw.ballots !== undefined && raw.ballots !== null) {
    if (!Array.isArray(raw.ballots)) return null;
    const seenVoters = new Set<string>();
    const list: BallotEntryView[] = [];
    let countFor = 0;
    let countAgainst = 0;
    let countAbstain = 0;
    for (const entry of raw.ballots) {
      if (!record(entry) || !nonEmptyString(entry.voter) || !isVoteChoice(entry.choice)) {
        return null;
      }
      const voterKey = normalizeId(entry.voter);
      if (seenVoters.has(voterKey)) return null;
      seenVoters.add(voterKey);
      if (entry.choice === "For") countFor += 1;
      else if (entry.choice === "Against") countAgainst += 1;
      else countAbstain += 1;
      list.push({ voter: entry.voter, choice: entry.choice });
    }
    if (
      hasAnyTally &&
      (countFor !== tallyFor || countAgainst !== tallyAgainst || countAbstain !== tallyAbstain)
    ) {
      return null;
    }
    ballots = list;
  }

  const outcome: string | null | undefined =
    raw.outcome === undefined
      ? undefined
      : typeof raw.outcome === "string" || raw.outcome === null
        ? raw.outcome
        : null;

  return {
    roundId: raw.roundId,
    motionId: raw.motionId,
    round: raw.round,
    state: raw.state,
    method: raw.method,
    policyId: raw.policyId,
    policyVersion: raw.policyVersion,
    voteTitle: optionalString(raw.voteTitle),
    voteNotes: optionalString(raw.voteNotes),
    ...(hasAnyTally
      ? { for: tallyFor, against: tallyAgainst, abstain: tallyAbstain }
      : {}),
    myRecorded: raw.myRecorded,
    ...(typeof raw.canCast === "boolean" ? { canCast: raw.canCast } : {}),
    ...(ballots !== undefined ? { ballots } : {}),
    ...(outcome !== undefined ? { outcome } : {}),
    ...(typeof raw.reopenAllowed === "boolean" ? { reopenAllowed: raw.reopenAllowed } : {}),
    ...(raw.reopenReason !== undefined
      ? { reopenReason: optionalString(raw.reopenReason) }
      : {}),
    ...(raw.priorRound !== undefined ? { priorRound: optionalString(raw.priorRound) } : {}),
  };
}

function projectRounds(raw: unknown): RoundView[] | null {
  if (!Array.isArray(raw)) return null;
  const seenRoundIds = new Set<string>();
  const seenMotionRounds = new Set<string>();
  const rounds: RoundView[] = [];
  for (const item of raw) {
    const projected = projectRound(item);
    if (!projected) return null;
    const roundKey = normalizeId(projected.roundId);
    const motionRoundKey = `${normalizeId(projected.motionId)}#${projected.round}`;
    if (seenRoundIds.has(roundKey) || seenMotionRounds.has(motionRoundKey)) {
      return null;
    }
    seenRoundIds.add(roundKey);
    seenMotionRounds.add(motionRoundKey);
    rounds.push(projected);
  }
  return rounds;
}

function projectRecusals(raw: unknown): RecusalView[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>();
  const recusals: RecusalView[] = [];
  for (const item of raw) {
    if (!record(item) || !nonEmptyString(item.agendaId) || !nonEmptyString(item.voterId)) {
      return null;
    }
    const key = `${normalizeId(item.agendaId)}::${normalizeId(item.voterId)}`;
    if (seen.has(key)) return null;
    seen.add(key);
    recusals.push({ agendaId: item.agendaId, voterId: item.voterId });
  }
  return recusals;
}

function matchesScope(raw: Record<string, unknown>, scope: Scope): boolean {
  return (
    sameId(raw.tenantId, scope.tenantId) &&
    sameId(raw.meetingId, scope.meetingId) &&
    sameId(raw.sessionId, scope.sessionId)
  );
}

function projectWorkspace(raw: Record<string, unknown>, scope: Scope): WorkspaceView | null {
  if (!matchesScope(raw, scope)) return null;
  if (typeof raw.quorumMet !== "boolean" || typeof raw.canManage !== "boolean") {
    return null;
  }
  if (
    !Array.isArray(raw.eligibleAgendaIds) ||
    !raw.eligibleAgendaIds.every(nonEmptyString)
  ) {
    return null;
  }

  const policies = projectPolicies(raw.policies);
  const motions = projectMotions(raw.motions);
  const rounds = projectRounds(raw.rounds);
  const recusals = projectRecusals(raw.recusals);
  if (!policies || !motions || !rounds || !recusals) return null;

  return {
    tenantId: scope.tenantId,
    meetingId: scope.meetingId,
    sessionId: scope.sessionId,
    quorumMet: raw.quorumMet,
    canManage: raw.canManage,
    eligibleAgendaIds: [...raw.eligibleAgendaIds],
    policies,
    motions,
    rounds,
    recusals,
  };
}

export function projectReceipt(
  raw: unknown,
  scope: Scope,
  command: Command,
): Record<string, unknown> | null {
  if (!record(raw) || !matchesScope(raw, scope)) return null;

  if (command.action === "workspace") {
    const workspace = projectWorkspace(raw, scope);
    return workspace ? { ...workspace } : null;
  }

  if (command.action === "read") {
    if (raw.roundId !== undefined && !sameId(raw.roundId, command.roundId)) {
      return null;
    }
    if (typeof raw.myRecorded !== "boolean") return null;
    if (raw.method === "Secret Ballot" && raw.ballots !== undefined && raw.ballots !== null) {
      return null;
    }
    return {
      tenantId: scope.tenantId,
      meetingId: scope.meetingId,
      sessionId: scope.sessionId,
      roundId: command.roundId,
      myRecorded: raw.myRecorded,
      ...(typeof raw.state === "string" ? { state: raw.state } : {}),
    };
  }

  if (
    raw.action !== undefined &&
    raw.action !== command.action
  ) {
    return null;
  }

  if (
    raw.requestId !== undefined &&
    raw.requestId !== command.requestId
  ) {
    return null;
  }

  switch (command.action) {
    case "motion":
      if (!nonEmptyString(raw.motionId)) return null;
      return {
        tenantId: scope.tenantId,
        meetingId: scope.meetingId,
        sessionId: scope.sessionId,
        action: "motion",
        requestId: command.requestId,
        motionId: raw.motionId,
      };

    case "open":
    case "reopen":
      if (!nonEmptyString(raw.roundId)) return null;
      return {
        tenantId: scope.tenantId,
        meetingId: scope.meetingId,
        sessionId: scope.sessionId,
        action: command.action,
        requestId: command.requestId,
        roundId: raw.roundId,
        motionId: command.motionId,
      };

    case "cast":
      if (raw.roundId !== undefined && !sameId(raw.roundId, command.roundId)) {
        return null;
      }
      if (raw.recorded !== undefined && raw.recorded !== true) {
        return null;
      }
      return {
        tenantId: scope.tenantId,
        meetingId: scope.meetingId,
        sessionId: scope.sessionId,
        action: "cast",
        requestId: command.requestId,
        roundId: command.roundId,
        recorded: true,
      };

    case "close":
      if (raw.roundId !== undefined && !sameId(raw.roundId, command.roundId)) {
        return null;
      }
      return {
        tenantId: scope.tenantId,
        meetingId: scope.meetingId,
        sessionId: scope.sessionId,
        action: "close",
        requestId: command.requestId,
        roundId: command.roundId,
      };

    case "recuse":
      if (
        (raw.agendaId !== undefined && !sameId(raw.agendaId, command.agendaId)) ||
        (raw.voterId !== undefined && !sameId(raw.voterId, command.voterId))
      ) {
        return null;
      }
      return {
        tenantId: scope.tenantId,
        meetingId: scope.meetingId,
        sessionId: scope.sessionId,
        action: "recuse",
        requestId: command.requestId,
        agendaId: command.agendaId,
        voterId: command.voterId,
      };
  }
}

export function confirmsVotingMutation(
  scope: Scope,
  actorId: string,
  command: VotingMutation,
  receipt: Record<string, unknown>,
  workspace: WorkspaceView,
): boolean {
  if (!matchesScope(workspace as unknown as Record<string, unknown>, scope)) {
    return false;
  }
  if (!matchesScope(receipt, scope)) {
    return false;
  }

  switch (command.action) {
    case "motion": {
      const motionId = receipt.motionId;
      if (!nonEmptyString(motionId)) return false;
      return workspace.motions.some(
        (m) =>
          sameId(m.motionId, motionId) &&
          sameId(m.agendaId, command.agendaId) &&
          m.title === command.title &&
          m.wording === command.wording &&
          sameId(m.proposerId, actorId) &&
          (command.seconderId === null
            ? m.seconderId === null
            : sameId(m.seconderId, command.seconderId)) &&
          m.votingRequired === command.votingRequired,
      );
    }

    case "open": {
      const roundId = receipt.roundId;
      if (!nonEmptyString(roundId)) return false;
      return workspace.rounds.some(
        (r) =>
          sameId(r.roundId, roundId) &&
          sameId(r.motionId, command.motionId) &&
          sameId(r.policyId, command.policyId) &&
          r.policyVersion === command.policyVersion,
      );
    }

    case "cast": {
      return workspace.rounds.some(
        (r) => sameId(r.roundId, command.roundId) && r.myRecorded === true,
      );
    }

    case "close": {
      return workspace.rounds.some(
        (r) => sameId(r.roundId, command.roundId) && r.state === "Closed",
      );
    }

    case "reopen": {
      const roundId = receipt.roundId;
      if (!nonEmptyString(roundId)) return false;
      return workspace.rounds.some(
        (r) =>
          sameId(r.roundId, roundId) &&
          sameId(r.motionId, command.motionId) &&
          sameId(r.priorRound, command.priorRoundId) &&
          sameId(r.policyId, command.policyId) &&
          r.policyVersion === command.policyVersion,
      );
    }

    case "recuse": {
      return workspace.recusals.some(
        (rec) =>
          sameId(rec.agendaId, command.agendaId) &&
          sameId(rec.voterId, command.voterId),
      );
    }
  }
}
