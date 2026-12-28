import React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, FilePlus2, Layers, RefreshCw } from "lucide-react";
import { AppModal } from "../../components/modals/AppModal";
import { Button } from "../../components/buttons/Button";
import { AppSearchField } from "../../components/forms/AppSearchField";
import {
  listManagedTemplates,
  readManagedTemplate,
  type MeetingTemplateDirectoryEntry,
  type MeetingTemplateVersion,
} from "../../services/saas/meetingTemplateControl";
import { listCompanies } from "../../services/saas/companyDirectory";
import { readAccessSnapshot, reloadAccessSnapshot, useAccessSnapshot } from "../../services/supabase/convayAccess";
import { hydrateFromSqlDefinition } from "../meetings/templateEngine/templateSchema";

export interface SelectedMeetingTemplate {
  directoryEntry: MeetingTemplateDirectoryEntry;
  version: MeetingTemplateVersion;
}

export interface SelectMeetingTemplateModalProps {
  open: boolean;
  onClose: () => void;
  onSelectTemplate: (selected: SelectedMeetingTemplate) => void;
  onNavigateToTemplateBuilder: () => void;
}

export function SelectMeetingTemplateModal({
  open,
  onClose,
  onSelectTemplate,
  onNavigateToTemplateBuilder,
}: SelectMeetingTemplateModalProps) {
  const access = useAccessSnapshot();
  const [templates, setTemplates] = useState<MeetingTemplateDirectoryEntry[]>([]);
  const [directoryCapReached, setDirectoryCapReached] = useState(false);
  const [hydratedSteps, setHydratedSteps] = useState<Record<string, string[]>>({});
  const [loading, setLoading] = useState(false);
  const [selectingId, setSelectingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const loadEpoch = useRef(0);

  const canManageTemplates = useMemo(() => {
    if (!access.loaded) return false;
    return access.is_super_admin || (access.company_admin_tenant_ids?.length ?? 0) > 0;
  }, [access]);


  const loadPublishedTemplates = useCallback(async () => {
    const epoch = ++loadEpoch.current;
    const accessAtStart = readAccessSnapshot();
    setLoading(true);
    setError("");
    // Access hydration is not proof that the authorized directory is empty.
    // The exact snapshot dependency below also restarts a cancelled read when
    // a same-scope permission refresh publishes a new snapshot object.
    if (!accessAtStart.loaded) {
      setTemplates([]);
      setHydratedSteps({});
      setDirectoryCapReached(false);
      if (accessAtStart.error) {
        setError(accessAtStart.error);
        setLoading(false);
      }
      return;
    }
    try {
      const companyAdminIds = accessAtStart.company_admin_tenant_ids ?? [];
      const tenantIds: Array<string | null> = [];
      let directoryError = "";
      // Super Admin's directory authority is independent of explicit company-admin
      // assignments. Use the same SQL-backed directory as the template builder.
      if (accessAtStart.loaded && accessAtStart.is_super_admin) {
        try {
          const directory = await listCompanies();
          for (const company of directory.companies) {
            if (company.lifecycle_state === "active" && !tenantIds.includes(company.id)) {
              tenantIds.push(company.id);
            }
          }
        } catch (err) {
          directoryError = err instanceof Error ? err.message : "Unable to load company workspaces.";
        }
      }
      if (loadEpoch.current !== epoch || (accessAtStart.loaded && readAccessSnapshot() !== accessAtStart)) return;
      for (const tid of companyAdminIds) {
        if (tid && !tenantIds.includes(tid)) tenantIds.push(tid);
      }
      if (!tenantIds.includes(null)) {
        tenantIds.push(null);
      }

      const settled = await Promise.allSettled(
        tenantIds.map((tid) => listManagedTemplates(tid)),
      );
      if (loadEpoch.current !== epoch) return;
      if (accessAtStart.loaded && readAccessSnapshot() !== accessAtStart) return;

      const allEntries: MeetingTemplateDirectoryEntry[] = [];
      const seenIds = new Set<string>();
      let rejectedCount = directoryError ? 1 : 0;
      let firstError = directoryError;
      let anyScopeHitCap = false;

      for (const res of settled) {
        if (res.status === "fulfilled") {
          if (res.value.length >= 100) {
            anyScopeHitCap = true;
          }
          for (const entry of res.value) {
            if (entry.published_revision !== null && !seenIds.has(entry.id)) {
              seenIds.add(entry.id);
              allEntries.push(entry);
            }
          }
        } else {
          rejectedCount += 1;
          if (!firstError) {
            firstError =
              res.reason instanceof Error
                ? res.reason.message
                : "Unable to load published meeting templates.";
          }
        }
      }

      if (rejectedCount > 0 && allEntries.length === 0) {
        setTemplates([]);
        setDirectoryCapReached(false);
        setHydratedSteps({});
        throw new Error(firstError || "Unable to load meeting templates.");
      }

      setTemplates(allEntries);
      setDirectoryCapReached(anyScopeHitCap || allEntries.length >= 100);
      if (rejectedCount > 0) {
        setError(
          firstError
            ? `Some template workspaces could not be loaded: ${firstError}`
            : "Some template workspaces could not be loaded.",
        );
      }

      // Prefetch published definitions so the step sequence shows accurately on cards
      const stepMap: Record<string, string[]> = {};
      await Promise.all(
        allEntries.slice(0, 20).map(async (entry) => {
          if (entry.published_revision === null) return;
          try {
            const ver = await readManagedTemplate(entry.id, entry.published_revision);
            const builderDef = hydrateFromSqlDefinition(ver.definition);
            stepMap[entry.id] = builderDef.steps.map((s) => s.shortTitle || s.title);
          } catch {
            // Leave preview empty if readback for one template fails
          }
        }),
      );
      if (loadEpoch.current !== epoch) return;
      if (accessAtStart.loaded && readAccessSnapshot() !== accessAtStart) return;
      setHydratedSteps(stepMap);
    } catch (err) {
      if (loadEpoch.current !== epoch) return;
      if (accessAtStart.loaded && readAccessSnapshot() !== accessAtStart) return;
      setError(
        err instanceof Error ? err.message : "Unable to load published meeting templates.",
      );
    } finally {
      if (loadEpoch.current === epoch) {
        setLoading(false);
      }
    }
  }, [access]);

  useEffect(() => {
    if (!open) {
      loadEpoch.current += 1;
      setTemplates([]);
      setDirectoryCapReached(false);
      setHydratedSteps({});
      setError("");
      setSelectingId(null);
      return;
    }
    setSearch("");
    setSelectingId(null);
    void loadPublishedTemplates();
  }, [open, loadPublishedTemplates]);

  const filteredTemplates = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return templates;
    return templates.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.template_key.toLowerCase().includes(q),
    );
  }, [templates, search]);

  const handleChoose = async (entry: MeetingTemplateDirectoryEntry) => {
    const rev = entry.published_revision;
    if (rev === null || !Number.isSafeInteger(rev) || rev < 1 || selectingId) return;
    setSelectingId(entry.id);
    const epoch = loadEpoch.current;
    const accessAtStart = readAccessSnapshot();
    setError("");
    try {
      const version = await readManagedTemplate(entry.id, rev);
      if (loadEpoch.current !== epoch || (accessAtStart.loaded && readAccessSnapshot() !== accessAtStart)) return;
      if (
        version.id !== entry.id ||
        version.tenant_id !== entry.tenant_id ||
        version.state !== "published" ||
        version.revision !== rev ||
        version.published_revision !== rev
      ) {
        throw new Error(
          "Template revision readback did not match the selected published version. Retry to refresh.",
        );
      }
      onSelectTemplate({ directoryEntry: entry, version });
    } catch (err) {
      if (loadEpoch.current !== epoch || (accessAtStart.loaded && readAccessSnapshot() !== accessAtStart)) return;
      setError(
        err instanceof Error
          ? err.message
          : "Could not load the published template revision. Try again.",
      );
    } finally {
      if (loadEpoch.current === epoch) setSelectingId(null);
    }
  };

  return (
    <AppModal
      open={open}
      title="Select Meeting Template"
      subtitle="Choose a published template to configure and schedule this meeting."
      size="lg"
      onClose={onClose}
      footer={
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%" }}>
          {canManageTemplates ? (
            <Button variant="secondary" size="sm" onClick={onNavigateToTemplateBuilder}>
              Manage Meeting Templates
            </Button>
          ) : (
            <span />
          )}
          <Button variant="secondary" size="sm" onClick={onClose}>
            Cancel
          </Button>
        </div>
      }
    >
      <div style={{ display: "grid", gap: 14, padding: 4 }}>
        {error && (
          <div
            role="alert"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              padding: "10px 12px",
              borderRadius: 8,
              background: "var(--color-error-bg)",
              color: "var(--color-error)",
              fontSize: 13,
            }}
          >
            <span>{error}</span>
            <Button
              variant="secondary"
              size="sm"
              leadingIcon={RefreshCw}
              disabled={loading || Boolean(selectingId)}
              onClick={() => {
                if (!readAccessSnapshot().loaded) {
                  void reloadAccessSnapshot().catch(() => undefined);
                } else {
                  void loadPublishedTemplates();
                }
              }}
            >
              Retry
            </Button>
          </div>
        )}

        {loading ? (
          <div style={{ padding: 28, textAlign: "center", color: "var(--muted-foreground)", fontSize: 13.5 }}>
            Loading published meeting templates…
          </div>
        ) : templates.length === 0 ? (
          error ? null : (
          <div
            style={{
              padding: 28,
              borderRadius: 12,
              border: "1px dashed var(--border)",
              background: "var(--surface)",
              textAlign: "center",
              display: "grid",
              gap: 10,
              justifyItems: "center",
            }}
          >
            <FilePlus2 size={28} style={{ color: "var(--primary)" }} aria-hidden="true" />
            <div style={{ fontSize: 15, fontWeight: 650, color: "var(--foreground)" }}>
              No published meeting templates available
            </div>
            <p style={{ margin: 0, maxWidth: 460, fontSize: 13, color: "var(--muted-foreground)", lineHeight: 1.5 }}>
              {canManageTemplates
                ? "Create and publish at least one meeting template to define the steps and workflow for new meetings."
                : "Ask a meeting administrator to create and publish a meeting template before scheduling a new meeting."}
            </p>
            {canManageTemplates && (
              <Button
                variant="primary"
                size="md"
                onClick={onNavigateToTemplateBuilder}
              >
                Create Meeting Template
              </Button>
            )}
          </div>
          )
        ) : (
          <>
            {templates.length > 3 && (
              <AppSearchField
                label="Filter templates"
                placeholder="Search by template name or key..."
                value={search}
                onChange={setSearch}
                size="standard"
              />
            )}
            {directoryCapReached && (
              <div
                role="status"
                aria-live="polite"
                style={{
                  padding: "8px 12px",
                  borderRadius: 8,
                  border: "1px solid var(--border)",
                  background: "var(--surface)",
                  color: "var(--muted-foreground)",
                  fontSize: 12,
                }}
              >
                100-template directory limit reached; {templates.length} published templates shown.
              </div>
            )}
            <div style={{ display: "grid", gap: 10, maxHeight: "55vh", overflowY: "auto", paddingRight: 2 }}>
              {filteredTemplates.map((entry) => {
                const steps = hydratedSteps[entry.id] ?? [];
                const isChoosing = selectingId === entry.id;
                return (
                  <div
                    key={entry.id}
                    data-testid={`select-template-card-${entry.template_key}`}
                    style={{
                      border: "1px solid var(--border)",
                      borderRadius: 12,
                      padding: 14,
                      background: "var(--background)",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 16,
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginBottom: 4 }}>
                        <span style={{ fontSize: 15, fontWeight: 650, color: "var(--foreground)" }}>
                          {entry.title}
                        </span>
                        <span style={{ fontSize: 11, fontWeight: 600, padding: "2px 7px", borderRadius: 5, background: "var(--surface-raised)", color: "var(--muted-foreground)" }}>
                          v{entry.published_revision}
                        </span>
                        <span style={{ fontSize: 11, color: "var(--muted-foreground)" }}>
                          {entry.template_key}
                        </span>
                        <span style={{ fontSize: 11, color: "var(--muted-foreground)" }}>
                          {entry.tenant_id ? "Company Template" : "Global Starter"}
                        </span>
                      </div>
                      {entry.description && (
                        <p style={{ margin: "0 0 8px", fontSize: 12.5, color: "var(--muted-foreground)" }}>
                          {entry.description}
                        </p>
                      )}
                      {steps.length > 0 && (
                        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 5, fontSize: 11.5, color: "var(--muted-foreground)" }}>
                          <Layers size={12} aria-hidden="true" style={{ color: "var(--primary)" }} />
                          <span>{steps.length} steps:</span>
                          <span style={{ color: "var(--foreground)", fontWeight: 500 }}>
                            {steps.join(" → ")}
                          </span>
                        </div>
                      )}
                    </div>
                    <Button
                      variant="primary"
                      size="sm"
                      trailingIcon={ArrowRight}
                      aria-label={`Use template ${entry.title}`}
                      disabled={Boolean(selectingId)}
                      loading={isChoosing}
                      onClick={() => void handleChoose(entry)}
                    >
                      Use Template
                    </Button>
                  </div>
                );
              })}
              {filteredTemplates.length === 0 && (
                <p style={{ textAlign: "center", fontSize: 13, color: "var(--muted-foreground)", padding: 16 }}>
                  No published templates match your search.
                </p>
              )}
            </div>
          </>
        )}
      </div>
    </AppModal>
  );
}
