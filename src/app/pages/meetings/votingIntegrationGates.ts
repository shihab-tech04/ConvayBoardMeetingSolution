/** Fail closed while the scoped meeting or its voting state is unresolved. */
export function requiresScopedVoting(enabled: boolean, mode: "legacy" | "company" | "pending"): boolean {
  return enabled && mode !== "legacy";
}

export interface ScopedVotingEndState {
  required: boolean;
  hasUnavailableStudioSnapshots: boolean;
  workspaceAvailable: boolean;
  busy: boolean;
  pending: boolean;
  hasOpenRound: boolean;
}

export function blocksMeetingEndForVoting(state: ScopedVotingEndState): boolean {
  return state.required && (
    state.hasUnavailableStudioSnapshots || !state.workspaceAvailable ||
    state.busy || state.pending || state.hasOpenRound
  );
}
