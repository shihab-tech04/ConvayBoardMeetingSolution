/** AG-03: existing agenda duration payload is an integer minute count plus " min". */
export function agendaDurationInput(value?: string): string {
  const raw = (value ?? "").trim();
  if (!raw) return "";
  if (/^\d+$/.test(raw)) return raw;
  const match = /^(?:(\d+)\s*h(?:ours?)?\s*)?(?:(\d+)\s*m(?:in(?:utes?)?)?)?$/i.exec(raw);
  if (!match || (!match[1] && !match[2])) return raw;
  return String(Number(match[1] ?? 0)*60 + Number(match[2] ?? 0));
}
export function validateAgendaDuration(value: string, required: boolean): string | undefined {
  const raw = value.trim();
  if (!raw && !required) return undefined;
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) < 1 || Number(raw) > 480) {
    return "Enter a whole number from 1 to 480 minutes.";
  }
  return undefined;
}
export function agendaDurationPayload(value: string): string {
  const raw = value.trim();
  if (!raw) return "";
  if (validateAgendaDuration(raw, true)) return "";
  return `${Number(raw)} min`;
}
