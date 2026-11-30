/** Direct wizard scheduling is not an approval transition. Keep configured
 * sign-off meetings in the draft/approval workflow until the server approves them. */
export function meetingApprovalSchedulingBlocker(values: Record<string, unknown>): string | undefined {
  const required = values.require_pre_schedule_signoff;
  if (required === true || required === "true") {
    return "Pre-schedule approval is required. Save the meeting as a draft, then submit it for approval from Meeting Details.";
  }
  return undefined;
}
