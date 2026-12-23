import React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { Copy, Eye, Info, Pencil, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../../components/buttons/Button";
import { AppSelectField } from "../../components/forms/AppSelectField";
import { UnifiedDataTable } from "../../components/tables/UnifiedDataTable";
import type { TabDef } from "../../components/tables";
import {
  listCompanies,
  readCompany,
  type CompanySummary,
} from "../../services/saas/companyDirectory";
import {
  listManagedTemplates,
  readManagedTemplate,
  type MeetingTemplateDirectoryEntry,
  type MeetingTemplateVersion,
} from "../../services/saas/meetingTemplateControl";
import {
  readAccessSnapshot,
  useAccessSnapshot,
} from "../../services/supabase/convayAccess";
import { BADGE, fc, type TableRow } from "../modulePageUtils";
import { hydrateFromSqlDefinition, sanitizeSqlId } from "./templateEngine/templateSchema";
import {
  TemplateBuilderModal,
  type CopyStarterConfig,
} from "./template-builder/TemplateBuilderModal";

function deriveTemplateStatus(entry: MeetingTemplateDirectoryEntry): "Published" | "Draft" | "Newer Draft" {
  if (entry.published_revision === null) return "Draft";
  if (entry.revision > entry.published_revision) return "Newer Draft";
  return "Published";
}

function formatRevisionDisplay(entry: MeetingTemplateDirectoryEntry): string {
  if (entry.published_revision !== null && entry.revision > entry.published_revision) {
    return `v${entry.revision} (Live v${entry.published_revision})`;
  }
  return `v${entry.revision}`;
}

export function MeetingTemplatePage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const access = useAccessSnapshot();

  const isSuperAdmin = access.is_super_admin;
  const companyAdminIds = useMemo(
    () => access.company_admin_tenant_ids ?? [],
    [access.company_admin_tenant_ids],
  );
  const isCompanyAdminOnly = !isSuperAdmin && companyAdminIds.length > 0;
  const canManageTemplates = access.loaded && (isSuperAdmin || companyAdminIds.length > 0);

  const [companies, setCompanies] = useState<Array<Pick<CompanySummary, "id" | "display_name" | "lifecycle_state">>>([]);
  const [scopeValue, setScopeValue] = useState<string>(() =>
    (access.company_admin_tenant_ids ?? [])[0] ?? "__global__",
  );

  const accessScopeKey = useMemo(
    () =>
      `${access.loaded}:${access.is_super_admin}:${companyAdminIds.join(",")}`,
    [access.loaded, access.is_super_admin, companyAdminIds],
  );

  const activeTenantId = scopeValue === "__global__" ? null : scopeValue;

  const [templates, setTemplates] = useState<MeetingTemplateDirectoryEntry[]>([]);
  const [authorizedTemplates, setAuthorizedTemplates] = useState<MeetingTemplateDirectoryEntry[]>([]);
  const [authorizedTemplatesLoading, setAuthorizedTemplatesLoading] = useState(false);
  const [authorizedTemplatesError, setAuthorizedTemplatesError] = useState<string | undefined>(undefined);
  const [authorizedTemplatesLoaded, setAuthorizedTemplatesLoaded] = useState(false);
  const [stepCountsByKey, setStepCountsByKey] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | undefined>(undefined);
  const [search, setSearch] = useState("");
  const [statusTab, setStatusTab] = useState("all");
  const [page, setPage] = useState(1);
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

  // Modal state
  const [builderOpen, setBuilderOpen] = useState(false);
  const [builderMode, setBuilderMode] = useState<"create" | "edit" | "view">("create");
  const [selectedTemplate, setSelectedTemplate] = useState<MeetingTemplateVersion | null>(null);
  const [copyStarter, setCopyStarter] = useState<CopyStarterConfig | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const directoryEpoch = useRef(0);
  const authorizedEpoch = useRef(0);
  const autoOpenedCreate = useRef(false);
  const returnToCreate = searchParams.get("returnToCreate") === "1";

  // Sync default scope and clear unauthorized state whenever permissions change
  useEffect(() => {
    if (!access.loaded) return;
    if (!canManageTemplates) {
      setBuilderOpen(false);
      setSelectedTemplate(null);
      setCopyStarter(null);
      setTemplates([]);
      setAuthorizedTemplates([]);
      setAuthorizedTemplatesError(undefined);
      setAuthorizedTemplatesLoaded(false);
      setStepCountsByKey({});
      setCompanies([]);
      setScopeValue("__global__");
      return;
    }
    if (isCompanyAdminOnly) {
      if (!companyAdminIds.includes(scopeValue) && companyAdminIds[0]) {
        setScopeValue(companyAdminIds[0]);
        setPage(1);
      }
      if (
        builderOpen &&
        selectedTemplate &&
        selectedTemplate.tenant_id !== null &&
        !companyAdminIds.includes(selectedTemplate.tenant_id)
      ) {
        setBuilderOpen(false);
        setSelectedTemplate(null);
        setCopyStarter(null);
        toast.error("Template workspace access changed. Reloaded your authorized workspaces.");
      }
    }
  }, [
    access.loaded,
    canManageTemplates,
    isCompanyAdminOnly,
    companyAdminIds,
    scopeValue,
    builderOpen,
    selectedTemplate,
  ]);

  // Load authorized company directory for owner scoping
  useEffect(() => {
    if (!access.loaded || !canManageTemplates) {
      setCompanies([]);
      return;
    }
    let cancelled = false;
    const accessAtStart = readAccessSnapshot();
    const loadScope = isSuperAdmin
      ? listCompanies().then((dir) => dir.companies)
      : companyAdminIds.length > 0
        ? Promise.all(companyAdminIds.map((cid) => readCompany(cid).then((r) => r.company)))
        : Promise.resolve([]);

    void loadScope
      .then((list) => {
        if (cancelled) return;
        if (accessAtStart.loaded && readAccessSnapshot() !== accessAtStart) return;
        setCompanies(list);
      })
      .catch(() => {
        if (cancelled) return;
        if (accessAtStart.loaded && readAccessSnapshot() !== accessAtStart) return;
        setCompanies([]);
      });
    return () => {
      cancelled = true;
    };
  }, [access.loaded, canManageTemplates, accessScopeKey, isSuperAdmin, companyAdminIds]);

  const scopeOptions = useMemo(() => {
    const opts: Array<{ value: string; label: string }> = [];
    if (isSuperAdmin || companyAdminIds.length > 0 || companies.length === 0) {
      opts.push({ value: "__global__", label: "Global Starter Templates" });
    }
    for (const company of companies) {
      opts.push({ value: company.id, label: company.display_name });
    }
    // Ensure pinned company ID appears even before company metadata finishes loading
    for (const cid of companyAdminIds) {
      if (!opts.some((o) => o.value === cid)) {
        opts.push({ value: cid, label: "Company Workspace" });
      }
    }
    return opts;
  }, [isSuperAdmin, companyAdminIds, companies]);

  const writableScopeOptions = useMemo(() => {
    if (isSuperAdmin) return scopeOptions;
    if (companyAdminIds.length > 0) {
      return scopeOptions.filter((o) => o.value !== "__global__");
    }
    return scopeOptions;
  }, [isSuperAdmin, companyAdminIds.length, scopeOptions]);

  const defaultWriteTenantId = useMemo(() => {
    if (activeTenantId) return activeTenantId;
    if (isCompanyAdminOnly) return companyAdminIds[0] ?? null;
    return null;
  }, [activeTenantId, isCompanyAdminOnly, companyAdminIds]);

  const loadTemplates = useCallback(async () => {
    if (!access.loaded || !canManageTemplates) {
      setTemplates([]);
      setStepCountsByKey({});
      setError(undefined);
      setLoading(!access.loaded);
      return;
    }
    const epoch = ++directoryEpoch.current;
    const accessAtStart = readAccessSnapshot();
    setLoading(true);
    setError(undefined);
    try {
      const items = await listManagedTemplates(activeTenantId);
      if (directoryEpoch.current !== epoch) return;
      if (accessAtStart.loaded && readAccessSnapshot() !== accessAtStart) return;
      setTemplates(items);

      const inlineCounts: Record<string, number> = {};
      const missingCountItems: MeetingTemplateDirectoryEntry[] = [];
      for (const item of items) {
        const key = `${item.id}:${item.revision}`;
        if (typeof item.step_count === "number" && Number.isFinite(item.step_count) && item.step_count >= 0) {
          inlineCounts[key] = item.step_count;
        } else {
          missingCountItems.push(item);
        }
      }
      setStepCountsByKey(inlineCounts);

      if (missingCountItems.length > 0) {
        const hydratedEntries = await Promise.all(
          missingCountItems.slice(0, 20).map(async (item) => {
            try {
              const detail = await readManagedTemplate(item.id, item.revision);
              const count = hydrateFromSqlDefinition(detail.definition).steps.length;
              return [`${item.id}:${item.revision}`, count] as const;
            } catch {
              return null;
            }
          }),
        );
        if (directoryEpoch.current !== epoch) return;
        if (accessAtStart.loaded && readAccessSnapshot() !== accessAtStart) return;
        const resolved: Record<string, number> = { ...inlineCounts };
        for (const pair of hydratedEntries) {
          if (pair) resolved[pair[0]] = pair[1];
        }
        setStepCountsByKey(resolved);
      }
    } catch (err) {
      if (directoryEpoch.current !== epoch) return;
      if (accessAtStart.loaded && readAccessSnapshot() !== accessAtStart) return;
      setError(err instanceof Error ? err.message : "Unable to load meeting templates.");
    } finally {
      if (directoryEpoch.current === epoch) {
        setLoading(false);
      }
    }
  }, [access.loaded, canManageTemplates, activeTenantId, accessScopeKey]);

  useEffect(() => {
    void loadTemplates();
  }, [loadTemplates]);

  const templateScopeLabels = useMemo(() => {
    const map: Record<string, string> = { __global__: "Global Starter" };
    for (const opt of scopeOptions) {
      map[opt.value] = opt.value === "__global__" ? "Global Starter" : opt.label;
    }
    return map;
  }, [scopeOptions]);

  // Ensure the Templates selector inside TemplateBuilderModal can access ALL authorized templates
  // (both the active workspace, all authorized company scopes, and published global starters).
  const loadAllAuthorizedTemplates = useCallback(async () => {
    if (!access.loaded || !canManageTemplates) {
      setAuthorizedTemplates([]);
      setAuthorizedTemplatesError(undefined);
      setAuthorizedTemplatesLoaded(false);
      setAuthorizedTemplatesLoading(false);
      return;
    }
    const epoch = ++authorizedEpoch.current;
    const accessAtStart = readAccessSnapshot();
    setAuthorizedTemplatesLoading(true);
    setAuthorizedTemplatesError(undefined);
    try {
      const targetScopes: Array<string | null> = [];
      if (activeTenantId !== null) targetScopes.push(activeTenantId);
      if (isSuperAdmin) {
        if (!targetScopes.includes(null)) targetScopes.push(null);
        for (const company of companies) {
          if (company.id && !targetScopes.includes(company.id)) targetScopes.push(company.id);
        }
      } else {
        for (const cid of companyAdminIds) {
          if (cid && !targetScopes.includes(cid)) targetScopes.push(cid);
        }
        if (!targetScopes.includes(null)) targetScopes.push(null);
      }

      const settled = await Promise.allSettled(
        targetScopes.map((tid) => listManagedTemplates(tid)),
      );
      if (authorizedEpoch.current !== epoch) return;
      if (accessAtStart.loaded && readAccessSnapshot() !== accessAtStart) return;

      const merged: MeetingTemplateDirectoryEntry[] = [];
      const seenIds = new Set<string>();
      let rejectedCount = 0;
      let firstErrorMsg = "";

      for (const res of settled) {
        if (res.status !== "fulfilled") {
          rejectedCount += 1;
          if (!firstErrorMsg) {
            firstErrorMsg =
              res.reason instanceof Error
                ? res.reason.message
                : "Unable to load authorized templates.";
          }
          continue;
        }
        for (const entry of res.value) {
          if (isCompanyAdminOnly && entry.tenant_id === null && entry.published_revision === null) {
            continue;
          }
          if (!seenIds.has(entry.id)) {
            seenIds.add(entry.id);
            merged.push(entry);
          }
        }
      }

      setAuthorizedTemplates(merged);
      setAuthorizedTemplatesLoaded(true);
      if (rejectedCount > 0) {
        if (rejectedCount === targetScopes.length) {
          setAuthorizedTemplatesError(
            firstErrorMsg || "Unable to load authorized templates. Retry to try again.",
          );
        } else {
          setAuthorizedTemplatesError(
            `Some template workspaces could not be loaded (${firstErrorMsg || "request failed"}). Retry to load all authorized templates.`,
          );
        }
      } else {
        setAuthorizedTemplatesError(undefined);
      }
    } catch (err) {
      if (authorizedEpoch.current !== epoch) return;
      if (accessAtStart.loaded && readAccessSnapshot() !== accessAtStart) return;
      setAuthorizedTemplates([]);
      setAuthorizedTemplatesLoaded(true);
      setAuthorizedTemplatesError(
        err instanceof Error ? err.message : "Unable to load authorized templates.",
      );
    } finally {
      if (authorizedEpoch.current === epoch) {
        setAuthorizedTemplatesLoading(false);
      }
    }
  }, [
    access.loaded,
    canManageTemplates,
    accessScopeKey,
    activeTenantId,
    isSuperAdmin,
    isCompanyAdminOnly,
    companies,
    companyAdminIds,
  ]);

  useEffect(() => {
    if (!builderOpen) return;
    void loadAllAuthorizedTemplates();
  }, [builderOpen, loadAllAuthorizedTemplates]);

  const handleOpenCreate = useCallback(() => {
    setSelectedTemplate(null);
    setCopyStarter(null);
    setBuilderMode("create");
    setBuilderOpen(true);
  }, []);

  // Honor ?create=1 entry from "No published templates" CTA on All Meetings
  useEffect(() => {
    if (!autoOpenedCreate.current && searchParams.get("create") === "1" && canManageTemplates) {
      autoOpenedCreate.current = true;
      handleOpenCreate();
      const next = new URLSearchParams(searchParams);
      next.delete("create");
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams, canManageTemplates, handleOpenCreate]);

  const handleOpenTemplate = async (row: TableRow, mode: "view" | "edit" | "copy") => {
    const id = String(row.id ?? row.template_id ?? "");
    const rawRev = Number(row.raw_revision ?? 1);
    if (!id || loadingDetail) return;

    if (mode === "copy") {
      const publishedRev =
        row.published_revision === null || row.published_revision === undefined
          ? null
          : Number(row.published_revision);
      const isGlobalStarter = row.tenant_id === null || row.tenant_id === undefined;
      if (!isGlobalStarter || publishedRev === null || !Number.isSafeInteger(publishedRev) || publishedRev < 1) {
        toast.error(
          "Only published global starter templates can be copied. Publish a starter revision first.",
        );
        return;
      }
      setLoadingDetail(true);
      try {
        const detail = await readManagedTemplate(id, publishedRev);
        if (
          detail.id !== id ||
          detail.tenant_id !== null ||
          detail.state !== "published" ||
          detail.revision !== publishedRev ||
          detail.published_revision !== publishedRev
        ) {
          void loadTemplates();
          throw new Error(
            "Selected starter revision is no longer published or changed. The list has been refreshed—please retry.",
          );
        }
        const baseKey = sanitizeSqlId(`${detail.template_key}_copy`, "custom_meeting");
        setSelectedTemplate(null);
        setCopyStarter({
          sourceTemplateId: detail.id,
          sourceTemplateRevision: detail.revision,
          definition: hydrateFromSqlDefinition(detail.definition),
          suggestedTitle: `${detail.title} (Company Copy)`,
          suggestedKey: baseKey,
          description: detail.description ?? "",
        });
        setBuilderMode("create");
        setBuilderOpen(true);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Unable to load published starter revision.");
      } finally {
        setLoadingDetail(false);
      }
      return;
    }

    setLoadingDetail(true);
    try {
      const detail = await readManagedTemplate(id, Number.isFinite(rawRev) ? rawRev : 1);
      setCopyStarter(null);
      setSelectedTemplate(detail);
      setBuilderMode(mode);
      setBuilderOpen(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Unable to load template details.");
    } finally {
      setLoadingDetail(false);
    }
  };

  const tableRows = useMemo(
    () =>
      templates.map((t) => {
        const count =
          typeof t.step_count === "number" && Number.isFinite(t.step_count)
            ? t.step_count
            : stepCountsByKey[`${t.id}:${t.revision}`];
        return {
          ...t,
          id: t.id,
          raw_revision: t.revision,
          template_name: t.title,
          template_key: t.template_key,
          revision_label: formatRevisionDisplay(t),
          step_count_label:
            typeof count === "number" && Number.isFinite(count)
              ? `${count} step${count === 1 ? "" : "s"}`
              : "—",
          status: deriveTemplateStatus(t),
          updated_at: t.updated_at ? t.updated_at.slice(0, 10) : "—",
        };
      }),
    [templates, stepCountsByKey],
  );

  const searchFilteredRows = useMemo(() => {
    if (!search.trim()) return tableRows;
    const q = search.toLowerCase();
    return tableRows.filter(
      (r) =>
        String(r.template_name ?? "").toLowerCase().includes(q) ||
        String(r.template_key ?? "").toLowerCase().includes(q) ||
        String(r.description ?? "").toLowerCase().includes(q),
    );
  }, [tableRows, search]);

  const statusTabs = useMemo((): TabDef[] => {
    const countOf = (st: string) => searchFilteredRows.filter((r) => r.status === st).length;
    return [
      { id: "all", label: "All", count: searchFilteredRows.length },
      { id: "Published", label: "Published", count: countOf("Published") },
      { id: "Draft", label: "Draft", count: countOf("Draft") },
      { id: "Newer Draft", label: "Newer Draft", count: countOf("Newer Draft") },
    ];
  }, [searchFilteredRows]);

  const visibleRows = useMemo(() => {
    const tabbed =
      statusTab === "all"
        ? searchFilteredRows
        : searchFilteredRows.filter((r) => r.status === statusTab);

    if (!sortKey) return tabbed;
    return [...tabbed].sort((a, b) => {
      const av = String((a as Record<string, unknown>)[sortKey] ?? "").toLowerCase();
      const bv = String((b as Record<string, unknown>)[sortKey] ?? "").toLowerCase();
      return sortDir === "asc" ? av.localeCompare(bv) : bv.localeCompare(av);
    });
  }, [searchFilteredRows, statusTab, sortKey, sortDir]);

  const viewingGlobalAsCompanyAdmin = isCompanyAdminOnly && activeTenantId === null;
  const canEditCurrentScope =
    canManageTemplates && (isSuperAdmin || activeTenantId !== null);

  const cols = [
    fc("template_name", "Template Name"),
    fc("template_key", "Template Key"),
    fc("revision_label", "Revision"),
    fc("step_count_label", "Steps"),
    BADGE("status", "Status"),
    fc("updated_at", "Last Updated"),
  ];

  const actions = useMemo(() => {
    const out = [{ id: "view", label: "View Details", icon: Eye }];
    if (canEditCurrentScope) {
      out.push({ id: "edit", label: "Edit Template", icon: Pencil });
    }
    if (viewingGlobalAsCompanyAdmin || (canManageTemplates && activeTenantId === null && writableScopeOptions.length > 0)) {
      out.push({ id: "copy", label: "Copy Starter", icon: Copy });
    }
    return out;
  }, [canEditCurrentScope, viewingGlobalAsCompanyAdmin, canManageTemplates, activeTenantId, writableScopeOptions.length]);

  return (
    <main className="table-page sub-page">
      <nav aria-label="Breadcrumb" style={{ marginBottom: 12, fontSize: 13, color: "var(--text-secondary)" }}>
        Home &gt; Meetings &gt; Meeting Template
      </nav>

      <div className="table-page__header">
        <div>
          <h1 className="table-page__title">Meeting Template</h1>
          <p className="table-page__desc">
            Create, customize, and publish reusable meeting workflow templates.
          </p>
        </div>

        <div className="table-page__actions" style={{ display: "flex", alignItems: "center", gap: 10 }}>
          {scopeOptions.length > 1 && (
            <div style={{ minWidth: 230 }}>
              <AppSelectField
                id="template-directory-scope"
                label="Template Workspace"
                value={scopeValue}
                onChange={(val) => {
                  setScopeValue(val);
                  setPage(1);
                }}
                options={scopeOptions}
              />
            </div>
          )}
          {canManageTemplates && (
            <Button
              variant="primary"
              size="lg"
              leadingIcon={Plus}
              onClick={handleOpenCreate}
            >
              Create Meeting Template
            </Button>
          )}
        </div>
      </div>

      {templates.length >= 100 && (
        <div
          role="status"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            marginBottom: 12,
            padding: "10px 14px",
            borderRadius: 10,
            border: "1px solid var(--border)",
            background: "var(--surface)",
            fontSize: 12.5,
            color: "var(--muted-foreground)",
          }}
        >
          <Info size={15} style={{ color: "var(--primary)", flexShrink: 0 }} aria-hidden="true" />
          <span>
            Showing the latest 100 templates in this workspace. Narrow results using search or status filters.
          </span>
        </div>
      )}

      {access.loaded && !canManageTemplates ? (
        <div
          role="alert"
          style={{
            padding: 28,
            borderRadius: 12,
            border: "1px solid var(--border)",
            background: "var(--surface)",
            textAlign: "center",
            display: "grid",
            gap: 8,
            justifyItems: "center",
          }}
        >
          <div style={{ fontSize: 15, fontWeight: 650, color: "var(--foreground)" }}>
            Template Administration Required
          </div>
          <p style={{ margin: 0, maxWidth: 480, fontSize: 13, color: "var(--muted-foreground)" }}>
            Meeting template management is restricted to platform Super Admins and authorized Company Admins.
          </p>
        </div>
      ) : (
        <UnifiedDataTable
          title="Meeting Templates"
          countLabel="templates"
          singularLabel="template"
          totalCount={visibleRows.length}
          cols={cols}
          rows={visibleRows.slice((page - 1) * 10, page * 10)}
          actions={actions}
          onRowClick={(row: TableRow) => void handleOpenTemplate(row, "view")}
          onActionClick={(actionId: string, row: TableRow) => {
            if (actionId === "edit") void handleOpenTemplate(row, "edit");
            else if (actionId === "copy") void handleOpenTemplate(row, "copy");
            else void handleOpenTemplate(row, "view");
          }}
          search={search}
          searchPlaceholder="Search meeting templates…"
          onSearchChange={(v) => { setSearch(v); setPage(1); }}
          tabs={statusTabs}
          activeTab={statusTab}
          onTabChange={(id) => { setStatusTab(id); setPage(1); }}
          page={page}
          perPage={10}
          onPageChange={setPage}
          loading={loading}
          error={error}
          onRetry={() => void loadTemplates()}
          emptyLabel="No meeting templates found in this workspace."
          filteredEmptyLabel="No templates match the current search or status filter."
          sortKey={sortKey}
          sortDir={sortDir}
          onSort={(key) => {
            if (sortKey === key) setSortDir((p) => (p === "asc" ? "desc" : "asc"));
            else { setSortKey(key); setSortDir("asc"); }
          }}
          mobileCardMapping={{
            primary: "template_name",
            identifier: "template_key",
            meta: ["revision_label", "step_count_label"],
            status: "status",
            date: "updated_at",
          }}
        />
      )}

      <TemplateBuilderModal
        open={builderOpen}
        mode={builderMode}
        initialTemplate={selectedTemplate}
        initialCopyStarter={copyStarter}
        ownerScopeTenantId={defaultWriteTenantId}
        scopeOptions={writableScopeOptions}
        availableTemplates={
          authorizedTemplatesLoaded
            ? authorizedTemplates
            : authorizedTemplatesError
              ? []
              : templates
        }
        templatesLoading={authorizedTemplatesLoading}
        templatesError={authorizedTemplatesError}
        onRetryTemplates={() => void loadAllAuthorizedTemplates()}
        templateScopeLabels={templateScopeLabels}
        returnToCreate={returnToCreate}
        onClose={() => {
          setBuilderOpen(false);
          setSelectedTemplate(null);
          setCopyStarter(null);
        }}
        onSaved={(saved) => {
          setSelectedTemplate(saved);
          void loadTemplates();
        }}
        onReturnToCreateMeeting={() => {
          setBuilderOpen(false);
          navigate("/meetings/all-meetings?resumeTemplateSelect=1");
        }}
      />
    </main>
  );
}
