import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { Building2, FileStack, Plus, RefreshCw, Settings2 } from "lucide-react";
import { Button } from "../../components/buttons/Button";
import { UnifiedDataTable } from "../../components/tables/UnifiedDataTable";
import { SConfirmModal } from "../../components/modals/SConfirmModal";
import {
  SUBSCRIPTION_TABS,
  computeSubscriptionTabCounts,
  filterAndSortSubscriptions,
  mapDirectoryToSubscriptions,
  type ExtendedSubscriptionDirectory,
  type SubscriptionListRow,
  type SubscriptionTabId,
} from "../../services/saas/subscriptionManagement";
import type { TableRow } from "../modulePageUtils";
import { SubscriberPlatformTools, type PlatformToolMode } from "./SubscriberPlatformTools";
import {
  ROW_ACTIONS,
  SUBSCRIPTIONS_PER_PAGE,
  SUBSCRIPTION_COLS,
  SUBSCRIPTION_FILTERS,
} from "./subscriptionColumns";
import { useQuoteAuditHistory, useSubscriptionDirectory } from "./hooks/useSubscriptionDirectory";
import { SubscriptionDetailsDrawer } from "./components/SubscriptionDetailsDrawer";

interface SubscribersPageProps {
  onAddNew?: () => void;
  initialDirectory?: ExtendedSubscriptionDirectory;
}

export function SubscribersPage({ onAddNew, initialDirectory }: SubscribersPageProps = {}) {
  const navigate = useNavigate();

  const [activeTab, setActiveTab] = useState<SubscriptionTabId>("all");
  const [search, setSearch] = useState("");
  const [filterDraft, setFilterDraft] = useState<Record<string, string>>({});
  const [appliedFilters, setAppliedFilters] = useState<Record<string, string>>({});
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [page, setPage] = useState(1);
  const [selectedRowId, setSelectedRowId] = useState<string | null>(null);
  const [toolMode, setToolMode] = useState<PlatformToolMode>(null);

  const {
    directory,
    loading,
    error,
    working,
    pendingAction,
    setPendingAction,
    loadDirectory,
    confirmBillingTransition,
    isDirectoryWindowFull,
  } = useSubscriptionDirectory(initialDirectory);

  const allRows = useMemo(() => mapDirectoryToSubscriptions(directory), [directory]);
  const tabCounts = useMemo(() => computeSubscriptionTabCounts(allRows), [allRows]);
  const tabsWithCounts = useMemo(
    () => SUBSCRIPTION_TABS.map((t) => ({ id: t.id, label: t.label, count: tabCounts[t.id] })),
    [tabCounts],
  );

  const processedRows = useMemo(
    () => filterAndSortSubscriptions(allRows, { tab: activeTab, search, filters: appliedFilters, sortKey, sortDir }),
    [allRows, activeTab, search, appliedFilters, sortKey, sortDir],
  );

  const totalPages = Math.max(1, Math.ceil(processedRows.length / SUBSCRIPTIONS_PER_PAGE));
  const safePage = Math.min(page, totalPages);
  const pagedRows = useMemo(
    () => processedRows.slice((safePage - 1) * SUBSCRIPTIONS_PER_PAGE, safePage * SUBSCRIPTIONS_PER_PAGE),
    [processedRows, safePage],
  );

  const selectedRow: SubscriptionListRow | null = useMemo(
    () => (selectedRowId ? allRows.find((r) => r.id === selectedRowId) ?? null : null),
    [allRows, selectedRowId],
  );
  const selectedQuote = useMemo(
    () => (selectedRow?.quote_id ? directory.quotes.find((q) => q.id === selectedRow.quote_id) ?? null : null),
    [directory.quotes, selectedRow],
  );
  const selectedInvoice = useMemo(
    () => (selectedQuote ? directory.invoices.find((inv) => inv.quote_id === selectedQuote.id) ?? null : null),
    [directory.invoices, selectedQuote],
  );

  const { auditEvents, auditLoading, auditError } = useQuoteAuditHistory(selectedQuote, selectedInvoice?.status);

  const handleSort = (key: string) => {
    setPage(1);
    if (sortKey === key) setSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
    else {
      setSortKey(key);
      setSortDir("asc");
    }
  };

  return (
    <main className="table-page sub-page">
      <div className="table-page__header">
        <div>
          <h1 className="table-page__title">Subscriptions</h1>
          <p className="table-page__desc">
            Manage subscriber plans, billing status, and platform subscription configurations.
          </p>
        </div>

        <div className="table-page__actions">
          <Button variant="ghost" size="sm" leadingIcon={Building2} onClick={() => setToolMode("companies")}>
            Companies
          </Button>
          <Button variant="ghost" size="sm" leadingIcon={FileStack} onClick={() => setToolMode("templates")}>
            Meeting Templates
          </Button>
          <Button variant="ghost" size="sm" leadingIcon={Settings2} onClick={() => setToolMode("usage")}>
            Usage
          </Button>
          <Button variant="secondary" size="md" leadingIcon={RefreshCw} disabled={loading || working} onClick={loadDirectory}>
            Refresh
          </Button>
          <Button
            variant="primary"
            size="md"
            leadingIcon={Plus}
            onClick={() => (onAddNew ? onAddNew() : navigate("/subscribers/overview/new"))}
          >
            Add New Subscription
          </Button>
        </div>
      </div>

      {isDirectoryWindowFull && (
        <p className="sub-info-note" role="status">
          Showing the latest 100 quotation records returned by the billing directory. Older records outside this window require server-side pagination support.
        </p>
      )}

      <UnifiedDataTable
        title="Subscriptions"
        countLabel="subscriptions"
        singularLabel="subscription"
        totalCount={processedRows.length}
        cols={SUBSCRIPTION_COLS}
        rows={pagedRows}
        actions={ROW_ACTIONS}
        onViewRow={(row: TableRow) => setSelectedRowId(String(row.id))}
        tabs={tabsWithCounts}
        activeTab={activeTab}
        onTabChange={(next) => {
          setActiveTab(next as SubscriptionTabId);
          setPage(1);
        }}
        search={search}
        searchPlaceholder="Search by Subscription ID or Company Name…"
        onSearchChange={(val) => {
          setSearch(val);
          setPage(1);
        }}
        filterDefs={SUBSCRIPTION_FILTERS}
        filterValues={filterDraft}
        appliedFilters={appliedFilters}
        onFilterChange={(key, value) => setFilterDraft((prev) => ({ ...prev, [key]: value }))}
        onApplyFilters={() => {
          setAppliedFilters({ ...filterDraft });
          setPage(1);
        }}
        onResetFilters={() => {
          setFilterDraft({});
          setAppliedFilters({});
          setPage(1);
        }}
        sortKey={sortKey}
        sortDir={sortDir}
        onSort={handleSort}
        page={safePage}
        perPage={SUBSCRIPTIONS_PER_PAGE}
        onPageChange={setPage}
        loading={loading}
        error={error}
        onRetry={loadDirectory}
        emptyLabel="No subscription records found."
        filteredEmptyLabel="No subscriptions match the current tab, search, or filters."
        mobileCardMapping={{
          primary: "company_name",
          identifier: "subscription_id",
          meta: ["number_of_users", "subscription_amount", "payment_status"],
          status: "subscription_status",
          date: "expiry_date",
        }}
      />

      <SubscriptionDetailsDrawer
        selectedRow={selectedRow}
        selectedQuote={selectedQuote}
        selectedInvoice={selectedInvoice}
        tenantIsolationCertified={Boolean(directory.tenant_isolation_certified)}
        auditEvents={auditEvents}
        auditLoading={auditLoading}
        auditError={auditError}
        onClose={() => setSelectedRowId(null)}
        onPendingAction={setPendingAction}
        onViewQuotation={(quoteId) => {
          setSelectedRowId(null);
          navigate(`/subscribers/overview/quotations/${quoteId}`, {
            state: { quote: selectedQuote, invoice: selectedInvoice },
          });
        }}
      />

      <SubscriberPlatformTools mode={toolMode} directory={directory} onClose={() => setToolMode(null)} />

      {pendingAction && (
        <SConfirmModal
          title={pendingAction.action === "void_quote" ? "Void this quotation?" : "Confirm billing action"}
          message={
            pendingAction.action === "issue_quote"
              ? "Issue this quotation? Once issued, the pricing terms cannot be edited."
              : pendingAction.action === "void_quote"
                ? "Void this quotation? Its billing history will be retained."
                : pendingAction.action === "create_invoice"
                  ? "Generate a draft invoice from this issued quotation?"
                  : "Issue this invoice to finalize the billing document?"
          }
          confirmLabel={pendingAction.action.replace(/_/g, " ")}
          danger={pendingAction.action === "void_quote"}
          onClose={() => {
            if (!working) setPendingAction(null);
          }}
          onConfirm={() => void confirmBillingTransition()}
        />
      )}
    </main>
  );
}
