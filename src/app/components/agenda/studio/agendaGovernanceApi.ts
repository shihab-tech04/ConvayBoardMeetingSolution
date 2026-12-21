import { convayAuth } from "../../../services/supabase/convayAuth";
import type { AgendaGovernanceBodyOption } from "./agendaStudioTypes";

export interface AgendaGovernanceCatalog {
  tenant_id: string;
  can_manage: boolean;
  bodies: AgendaGovernanceBodyOption[];
  managed_bodies: AgendaGovernanceBodyOption[];
  members: Array<{ id: string; name: string }>;
  changed_body_id: string | null;
}

export type AgendaGovernanceAction =
  | { action: "list" }
  | { action: "create_body"; name: string; type: string }
  | { action: "add_member"; body: string; user: string; role: string };

export async function agendaGovernanceRequest(
  request: AgendaGovernanceAction, tenant: string | null = null,
): Promise<AgendaGovernanceCatalog> {
  const res = await convayAuth.authenticatedRequest("/rest/v1/rpc/convay_agenda_governance", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      p_tenant: tenant, p_action: request.action,
      p_body: request.action === "add_member" ? request.body : null,
      p_name: request.action === "create_body" ? request.name : null,
      p_type: request.action === "create_body" ? request.type : null,
      p_user: request.action === "add_member" ? request.user : null,
      p_role: request.action === "add_member" ? request.role : "member",
    }),
  });
  const data: AgendaGovernanceCatalog = await res.json();
  if (!data || !data.tenant_id || !Array.isArray(data.bodies) ||
      !Array.isArray(data.managed_bodies) || !Array.isArray(data.members)) {
    throw new Error("Governance catalog is unavailable.");
  }
  return data;
}
