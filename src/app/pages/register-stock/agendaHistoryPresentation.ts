/** Keep full audit-event precision; never invent a time for legacy date-only entries. */
export function formatAgendaHistoryTimestamp(value?:string):string {
  if(!value) return "—";
  if(/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  // No browser-local timezone guessing for historical records lacking an offset.
  if(!/T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) return value;
  const instant=new Date(value);
  if(!Number.isFinite(instant.getTime())) return value;
  return new Intl.DateTimeFormat(undefined,{year:"numeric",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit",timeZone:"Asia/Dhaka",timeZoneName:"short"}).format(instant);
}
export function agendaHistoryComments(entry:{note?:string;reason?:string}):string[] {
  return [...new Set([entry.note,entry.reason].filter((value):value is string=>typeof value==="string"&&!!value.trim()))];
}
