import { useCallback, useEffect, useRef, useState } from "react";
import { agendaGovernanceRequest, type AgendaGovernanceAction, type AgendaGovernanceCatalog } from "./agendaGovernanceApi";

export function useAgendaGovernanceCatalog(userId: string) {
  const [catalog, setCatalog] = useState<AgendaGovernanceCatalog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const tenant = useRef<string | null>(null);
  const request = useCallback(async (action: AgendaGovernanceAction = { action: "list" }) => {
    const current = ++generation.current;
    try {
      if (action.action !== "list" && !tenant.current) throw new Error("Reload the governance catalog before saving.");
      const result = await agendaGovernanceRequest(action, action.action === "list" ? null : tenant.current);
      if (current === generation.current) {
        tenant.current = result.tenant_id;
        setCatalog(result);
        setError(null);
      }
      return result;
    } catch (e) {
      if (current === generation.current) {
        if (action.action === "list") { tenant.current = null; setCatalog(null); }
        setError(e instanceof Error ? e.message : "Governance catalog is unavailable.");
      }
      throw e;
    }
  }, []);
  useEffect(() => {
    tenant.current = null;
    setCatalog(null);
    setError(null);
    if (userId) void request().catch(() => undefined);
    return () => { generation.current += 1; };
  }, [userId, request]);
  return { catalog, error, request };
}
