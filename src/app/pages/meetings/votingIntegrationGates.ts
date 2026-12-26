/** Fail closed while the scoped meeting or its voting state is unresolved. */
export function requiresScopedVoting(enabled: boolean, mode: "legacy" | "company" | "pending"): boolean {
  return enabled && mode !== "legacy";
}

export interface ScopedVotingEndState {
  required: boolean;
  hasUnavailableStudioSnapshots: boolean;
  hasUnverifiedRecusals: boolean;
  workspaceAvailable: boolean;
  busy: boolean;
  pending: boolean;
  hasOpenRound: boolean;
}

export function blocksMeetingEndForVoting(state: ScopedVotingEndState): boolean {
  return state.required && (
    state.hasUnavailableStudioSnapshots || state.hasUnverifiedRecusals || !state.workspaceAvailable ||
    state.busy || state.pending || state.hasOpenRound
  );
}

/** Local recusal state is never evidence of an authoritative server write. */
export function unverifiedLocalRecusals(
  local: Record<string, string[]>, verified: ReadonlyArray<{agendaId:string;voterId:string}>,
): Record<string, string[]> {
  if (!local || typeof local !== "object" || Array.isArray(local)) return { "": [""] };
  const result: Record<string, string[]> = {};
  for (const [agendaId, voters] of Object.entries(local)) {
    if (!Array.isArray(voters)) { result[agendaId] = [""]; continue; }
    const pending = voters.filter(voterId => !verified.some(row => row.agendaId === agendaId && row.voterId === voterId));
    if (pending.length) result[agendaId] = pending;
  }
  return result;
}
