import type { TableRow } from "../modulePageUtils";

/**
 * AU-01 / AD-07: Tenant-wide system audit log retrieval remains unverified until
 * an authoritative, read-only SQL/RPC endpoint is connected for `bms.audit`.
 * Currently only scoped org-unit and subscription audit feeds exist.
 */
export function unverifiedAuditTrailView(): {
  rows: TableRow[];
  unavailableReason: string;
} {
  return {
    rows: [],
    unavailableReason:
      "Authoritative tenant-wide audit trail querying from immutable SQL logs is not yet connected. Unit-level history remains available within Organization Structure; no fabricated users, IP addresses, or activity counts are shown.",
  };
}
