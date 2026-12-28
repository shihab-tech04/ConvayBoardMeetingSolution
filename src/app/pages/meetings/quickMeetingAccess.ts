import { hasAccess, type AccessSnapshot } from "../../services/supabase/convayAccess";

export function canShowQuickMeetingLaunch(released: boolean, access: AccessSnapshot): boolean {
  return released && access.loaded && !access.error && hasAccess("mtg_create", access);
}
