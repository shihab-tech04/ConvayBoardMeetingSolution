import { convayAuth } from "../../../services/supabase/convayAuth";

export interface ScopedAgendaRegisterRow {
  root_id: string;
  version_no: number;
  status: "Pending Approval" | "Partially Approved" | "Approved" | "Rejected" | "Revision Requested" | "Archived";
  title: string;
  reference: string;
  confidentiality: string;
  purpose: string;
  item_purposes: string[];
  owner_name: string;
  updated_at: string;
  historical: boolean;
  is_maker: boolean;
  is_cc: boolean;
  pending_mine: boolean;
  child_count: number;
  required_count: number;
  approved_count: number;
}

type RegisterRequest = (path: string, init: RequestInit) => Promise<Response>;
const statuses = new Set(["Pending Approval", "Partially Approved", "Approved", "Rejected", "Revision Requested", "Archived"]);

function validRow(value: unknown): value is ScopedAgendaRegisterRow {
  if (!value || typeof value !== "object") return false;
  const r = value as Record<string, unknown>;
  return typeof r.root_id === "string" && r.root_id.length > 0 && r.root_id.length <= 180 &&
    Number.isSafeInteger(r.version_no) && Number(r.version_no) > 0 &&
    typeof r.status === "string" && statuses.has(r.status) &&
    ["title", "reference", "confidentiality", "purpose", "owner_name", "updated_at"].every(k => typeof r[k] === "string") &&
    Array.isArray(r.item_purposes) && r.item_purposes.every(x => typeof x === "string") &&
    ["historical", "is_maker", "is_cc", "pending_mine"].every(k => typeof r[k] === "boolean") &&
    ["child_count", "required_count", "approved_count"].every(k => Number.isSafeInteger(r[k]) && Number(r[k]) >= 0);
}

// Read every authorized page before exposing a list. A changed or incomplete
// response is retried by the user, so an interrupted page never looks complete.
export async function fetchScopedAgendaRegister(
  actorId: string,
  tenantId: string | null,
  signal: AbortSignal,
  request: RegisterRequest = (path, init) => convayAuth.authenticatedRequest(path, init),
): Promise<ScopedAgendaRegisterRow[]> {
  const rows: ScopedAgendaRegisterRow[] = [];
  const ids = new Set<string>();
  let expectedTotal: number | null = null;
  let expectedTenant: string | null = tenantId;
  const limit = 100;
  do {
    const offset = rows.length;
    const response = await request("/rest/v1/rpc/convay_agenda_studio_register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ p_tenant: tenantId, p_limit: limit, p_offset: offset }),
      signal,
    });
    if (!response.ok) throw new Error("The agenda register could not be loaded.");
    const page = await response.json() as Record<string, unknown>;
    if (typeof page.actor_id !== "string" || page.actor_id !== actorId ||
        typeof page.tenant_id !== "string" || !page.tenant_id ||
        (expectedTenant !== null && page.tenant_id !== expectedTenant) ||
        page.offset !== offset || page.limit !== limit ||
        !Number.isSafeInteger(page.total) || Number(page.total) < 0 || Number(page.total) > 999999999 ||
        !Array.isArray(page.rows) || !page.rows.every(validRow)) {
      throw new Error("The agenda register response could not be verified.");
    }
    expectedTenant = page.tenant_id;
    const total = Number(page.total);
    if (expectedTotal !== null && expectedTotal !== total) throw new Error("The agenda register changed. Retry loading.");
    expectedTotal = total;
    if (page.rows.length !== Math.min(limit, total - offset)) throw new Error("The agenda register page is incomplete.");
    for (const row of page.rows as ScopedAgendaRegisterRow[]) {
      if (ids.has(row.root_id)) throw new Error("The agenda register changed. Retry loading.");
      ids.add(row.root_id);
      rows.push(row);
    }
  } while (rows.length < expectedTotal);
  return rows;
}
