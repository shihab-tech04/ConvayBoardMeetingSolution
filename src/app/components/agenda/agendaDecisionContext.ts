/** AG-04/05: advisory agenda metadata only; no meeting or financial mutation. */
export interface AgendaDecisionContext {
  proposed_decision: string;
  financial_impact: string;
  preferred_meeting_date: string;
}
export function readAgendaDecisionContext(row?: Partial<AgendaDecisionContext> | null): AgendaDecisionContext {
  return {
    proposed_decision: row?.proposed_decision ?? "",
    financial_impact: row?.financial_impact ?? "",
    preferred_meeting_date: row?.preferred_meeting_date ?? "",
  };
}
export function validatePreferredAgendaDate(value: string): string | undefined {
  if (!value) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return "Enter a valid calendar date.";
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10) === value ? undefined : "Enter a valid calendar date.";
}
export function agendaDecisionContextPayload(input: AgendaDecisionContext): AgendaDecisionContext {
  const error = validatePreferredAgendaDate(input.preferred_meeting_date);
  if (error) throw new Error(error);
  return {
    proposed_decision: input.proposed_decision.trim(),
    financial_impact: input.financial_impact.trim(),
    preferred_meeting_date: input.preferred_meeting_date,
  };
}
