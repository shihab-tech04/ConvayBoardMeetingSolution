import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { Building2, Eye, FileStack, Plus, RefreshCw, Settings2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../../components/buttons/Button";
import { UnifiedDataTable } from "../../components/tables/UnifiedDataTable";
import { DynamicDetailsDrawer } from "../../components/drawers/DynamicDetailsDrawer";
import { SConfirmModal } from "../../components/modals/SConfirmModal";
import { StatusBadge } from "../../components/badges/StatusBadge";
import {
  PRICE_METRICS,
  displayMoney,
  subscriptionAction,
  subscriptionAuditRead,
  assertSubscriptionAuditReadback,
  type SavedInvoice,
  type SavedQuote,
  type SubscriptionAuditEvent,
  type SubscriptionDirectory,
} from "../../services/saas/subscriptionQuotes";
import {
  SUBSCRIPTION_TABS,
  computeSubscriptionTabCounts,
  filterAndSortSubscriptions,
  formatSubscriptionMoney,
  mapDirectoryToSubscriptions,
  type ExtendedSubscriptionDirectory,
  type SubscriptionListRow,
  type SubscriptionTabId,
} from "../../services/saas/subscriptionManagement";
import type { ColDef, FilterDef, RowAction, TableRow } from "../modulePageUtils";
import { SubscriberPlatformTools, type PlatformToolMode } from "./SubscriberPlatformTools";

type PendingBillingAction = {
  action: "issue_quote" | "void_quote" | "create_invoice" | "issue_invoice";
  quote: SavedQuote;
  invoice?: SavedInvoice;
};

const emptyDirectory: ExtendedSubscriptionDirectory = {
  quotes: [],
  invoices: [],
  subscriptions: [],
  payment_provider_connected: false,
  usage_metering_activated: false,
  tenant_isolation_certified: false,
};

const SUBSCRIPTION_COLS: ColDef[] = [
  { type: "col", col: { key: "subscription_id", label: "Subscription ID", mono: true, sortable: true } },
  { type: "col", col: { key: "company_name", label: "Company Name", sortable: true } },
  { type: "col", col: { key: "number_of_users", label: "Number of Users", sortable: true } },
  { type: "col", col: { key: "subscription_amount", label: "Subscription Amount", mono: true, sortable: true } },
  { type: "col", col: { key: "start_date", label: "Start Date", sortable: true } },
  { type: "col", col: { key: "expiry_date", label: "Expiry Date", sortable: true } },
  { type: "col", col: { key: "payment_status", label: "Payment Status", badge: true, sortable: true } },
  { type: "col", col: { key: "subscription_status", label: "Subscription Status", badge: true, sortable: true } },
];

const SUBSCRIPTION_FILTERS: FilterDef[] = [
  {
    key: "subscription_status",
    label: "Subscription Status",
    type: "select",
    options: ["All", "Active", "Inactive", "Pending Activation", "Expired"],
  },
  {
    key: "payment_status",
    label: "Payment Status",
    type: "select",
    options: ["All", "Paid", "Payment Due", "Unpaid", "Partially Paid", "Draft"],
  },
  {
    key: "billing_cycle",
    label: "Billing Cycle",
    type: "select",
    options: ["All", "Monthly", "Quarterly", "Yearly", "Custom"],
  },
  { key: "from", label: "Start Date From", type: "date" },
  { key: "to", label: "Start Date To", type: "date" },
];

const DRAWER_COLUMNS = [
  { key: "subscription_id", label: "Subscription ID" },
  { key: "company_name", label: "Company Name", groupLabel: "Subscription Information" },
  { key: "subscription_name", label: "Subscription Name", groupLabel: "Subscription Information" },
  { key: "contact_email", label: "Contact Email", groupLabel: "Subscription Information" },
  { key: "billing_cycle", label: "Billing Cycle", groupLabel: "Subscription Information" },
  { key: "number_of_users", label: "Number of Users", groupLabel: "Resource & Billing" },
  { key: "subscription_amount", label: "Subscription Amount", groupLabel: "Resource & Billing" },
  { key: "payment_status", label: "Payment Status", groupLabel: "Resource & Billing" },
  { key: "subscription_status", label: "Subscription Status", groupLabel: "Resource & Billing" },
  { key: "start_date", label: "Start Date", groupLabel: "Dates & Lifecycle" },
  { key: "expiry_date", label: "Expiry Date", groupLabel: "Dates & Lifecycle" },
  { key: "created_at", label: "Created At", groupLabel: "Dates & Lifecycle" },
];

const ROW_ACTIONS: RowAction[] = [{ id: "details", label: "Details", icon: Eye }];

const PER_PAGE = 10;

interface SubscribersPageProps {
  onAddNew?: () => void;
  initialDirectory?: ExtendedSubscriptionDirectory;
}

export function SubscribersPage({ onAddNew, initialDirectory }: SubscribersPageProps = {}) {
  const navigate = useNavigate();

  const [directory, setDirectory] = useState<ExtendedSubscriptionDirectory>(
    initialDirectory ?? emptyDirectory,
  );
  const [loading, setLoading] = useState(!initialDirectory);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);

  const [activeTab, setActiveTab] = useState<SubscriptionTabId>("all");
  const [search, setSearch] = useState("");
  const [filterDraft, setFilterDraft] = useState<Record<string, string>>({});
  const [appliedFilters, setAppliedFilters] = useState<Record<string, string>>({});
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [page, setPage] = useState(1);

  const [selectedRowId, setSelectedRowId] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<PendingBillingAction | null>(null);
  const [auditEvents, setAuditEvents] = useState<SubscriptionAuditEvent[] | null>(null);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState("");

  const [toolMode, setToolMode] = useState<PlatformToolMode>(null);

  const refresh = useCallback(async () => {
    const result = await subscriptionAction<ExtendedSubscriptionDirectory>("list");
    if (!Array.isArray(result.quotes) || !Array.isArray(result.invoices)) {
      throw new Error("SQL returned an invalid subscription directory");
    }
    setDirectory(result);
    setError("");
    return result;
  }, []);

  const loadDirectory = useCallback(() => {
    setLoading(true);
    setError("");
    void refresh()
      .catch((reason) => {
        setError(reason instanceof Error ? reason.message : "Unable to read subscriptions from SQL");
      })
      .finally(() => {
        setLoading(false);
      });
  }, [refresh]);

  useEffect(() => {
    if (initialDirectory) return;
    let active = true;
    setLoading(true);
    void subscriptionAction<ExtendedSubscriptionDirectory>("list")
      .then((result) => {
        if (!active) return;
        if (!Array.isArray(result.quotes) || !Array.isArray(result.invoices)) {
          throw new Error("Invalid subscription directory");
        }
        setDirectory(result);
        setError("");
      })
      .catch((reason) => {
        if (active) {
          setError(reason instanceof Error ? reason.message : "Unable to read subscriptions");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [initialDirectory]);

  const allRows = useMemo(() => mapDirectoryToSubscriptions(directory), [directory]);

  const tabCounts = useMemo(() => computeSubscriptionTabCounts(allRows), [allRows]);

  const tabsWithCounts = useMemo(
    () =>
      SUBSCRIPTION_TABS.map((t) => ({
        id: t.id,
        label: t.label,
        count: tabCounts[t.id],
      })),
    [tabCounts],
  );

  const processedRows = useMemo(
    () =>
      filterAndSortSubscriptions(allRows, {
        tab: activeTab,
        search,
        filters: appliedFilters,
        sortKey,
        sortDir,
      }),
    [allRows, activeTab, search, appliedFilters, sortKey, sortDir],
  );

  const totalPages = Math.max(1, Math.ceil(processedRows.length / PER_PAGE));
  const safePage = Math.min(page, totalPages);

  const pagedRows = useMemo(() => {
    const start = (safePage - 1) * PER_PAGE;
    return processedRows.slice(start, start + PER_PAGE);
  }, [processedRows, safePage]);

  const selectedRow: SubscriptionListRow | null = useMemo(
    () => (selectedRowId ? allRows.find((r) => r.id === selectedRowId) ?? null : null),
    [allRows, selectedRowId],
  );

  const selectedQuote: SavedQuote | null = useMemo(
    () =>
      selectedRow?.quote_id
        ? directory.quotes.find((q) => q.id === selectedRow.quote_id) ?? null
        : null,
    [directory.quotes, selectedRow],
  );

  const selectedInvoice: SavedInvoice | null = useMemo(
    () =>
      selectedQuote
        ? directory.invoices.find((inv) => inv.quote_id === selectedQuote.id) ?? null
        : null,
    [directory.invoices, selectedQuote],
  );

  useEffect(() => {
    let active = true;
    setAuditEvents(null);
    setAuditError("");
    if (!selectedQuote) {
      setAuditLoading(false);
      return () => {
        active = false;
      };
    }
    setAuditLoading(true);
    void subscriptionAuditRead(selectedQuote.id)
      .then((result) => {
        const events = assertSubscriptionAuditReadback(
          result,
          selectedQuote.id,
          selectedQuote.revision,
        );
        if (active) setAuditEvents(events);
      })
      .catch((reason) => {
        if (active) {
          setAuditError(
            reason instanceof Error ? reason.message : "Unable to load SQL billing history",
          );
        }
      })
      .finally(() => {
        if (active) setAuditLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selectedQuote?.id, selectedQuote?.revision, selectedInvoice?.status]);

  const handleSort = (key: string) => {
    setPage(1);
    if (sortKey === key) {
      setSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("asc");
    }
  };

  const handleTabChange = (nextTab: string) => {
    setActiveTab(nextTab as SubscriptionTabId);
    setPage(1);
  };

  const handleSearchChange = (value: string) => {
    setSearch(value);
    setPage(1);
  };

  const handleFilterChange = (key: string, value: string) => {
    setFilterDraft((prev) => ({ ...prev, [key]: value }));
  };

  const handleApplyFilters = () => {
    setAppliedFilters({ ...filterDraft });
    setPage(1);
  };

  const handleResetFilters = () => {
    setFilterDraft({});
    setAppliedFilters({});
    setPage(1);
  };

  const handleAddSubscription = () => {
    if (onAddNew) {
      onAddNew();
      return;
    }
    navigate("/subscribers/overview/new");
  };

  const handleViewRow = (row: TableRow) => {
    setSelectedRowId(String(row.id));
  };

  const confirmBillingTransition = async () => {
    if (!pendingAction || working) return;
    setWorking(true);
    const { quote, action } = pendingAction;
    try {
      const payload =
        action === "issue_quote" || action === "void_quote"
          ? { quote_id: quote.id, expected_revision: quote.revision }
          : { quote_id: quote.id };
      await subscriptionAction(action, payload);
      const after = await refresh();
      const q = after.quotes.find((x) => x.id === quote.id);
      const inv = after.invoices.find((x) => x.quote_id === quote.id);
      if (
        (action === "issue_quote" && q?.status !== "issued") ||
        (action === "void_quote" && q?.status !== "void") ||
        (action === "create_invoice" && inv?.status !== "draft") ||
        (action === "issue_invoice" && inv?.status !== "issued")
      ) {
        throw new Error("SQL did not confirm the status transition");
      }
      setPendingAction(null);
      toast.success("Server status and audit record verified");
    } catch (reason) {
      toast.error(
        reason instanceof Error ? reason.message : "Unable to confirm billing transition",
      );
    } finally {
      setWorking(false);
    }
  };

  return (
    <main className="table-page sub-page">
      {/* Page Header */}
      <div className="table-page__header">
        <div>
          <h1 className="table-page__title">Subscriptions</h1>
          <p className="table-page__desc">
            Manage subscriber plans, billing status, and platform subscription configurations.
          </p>
        </div>

        <div className="table-page__actions">
          <Button
            variant="ghost"
            size="sm"
            leadingIcon={Building2}
            onClick={() => setToolMode("companies")}
          >
            Companies
          </Button>
          <Button
            variant="ghost"
            size="sm"
            leadingIcon={FileStack}
            onClick={() => setToolMode("templates")}
          >
            Meeting Templates
          </Button>
          <Button
            variant="ghost"
            size="sm"
            leadingIcon={Settings2}
            onClick={() => setToolMode("usage")}
          >
            Usage
          </Button>
          <Button
            variant="secondary"
            size="md"
            leadingIcon={RefreshCw}
            disabled={loading || working}
            onClick={loadDirectory}
          >
            Refresh
          </Button>
          <Button
            variant="primary"
            size="md"
            leadingIcon={Plus}
            onClick={handleAddSubscription}
          >
            Add New Subscription
          </Button>
        </div>
      </div>

      {/* Main Subscriptions Table */}
      <UnifiedDataTable
        title="Subscriptions"
        countLabel="subscriptions"
        singularLabel="subscription"
        totalCount={processedRows.length}
        cols={SUBSCRIPTION_COLS}
        rows={pagedRows}
        actions={ROW_ACTIONS}
        onViewRow={handleViewRow}
        tabs={tabsWithCounts}
        activeTab={activeTab}
        onTabChange={handleTabChange}
        search={search}
        searchPlaceholder="Search by Subscription ID or Company Name…"
        onSearchChange={handleSearchChange}
        filterDefs={SUBSCRIPTION_FILTERS}
        filterValues={filterDraft}
        appliedFilters={appliedFilters}
        onFilterChange={handleFilterChange}
        onApplyFilters={handleApplyFilters}
        onResetFilters={handleResetFilters}
        sortKey={sortKey}
        sortDir={sortDir}
        onSort={handleSort}
        page={safePage}
        perPage={PER_PAGE}
        onPageChange={setPage}
        loading={loading}
        error={error}
        onRetry={loadDirectory}
        emptyLabel="No subscription records found in SQL."
        filteredEmptyLabel="No subscriptions match the current tab, search, or filters."
        mobileCardMapping={{
          primary: "company_name",
          identifier: "subscription_id",
          meta: ["number_of_users", "subscription_amount", "payment_status"],
          status: "subscription_status",
          date: "expiry_date",
        }}
      />

      {/* Subscription Details Drawer */}
      <DynamicDetailsDrawer
        open={selectedRow !== null}
        onClose={() => setSelectedRowId(null)}
        title={selectedRow ? `${selectedRow.company_name} · ${selectedRow.subscription_id}` : "Subscription Details"}
        columns={DRAWER_COLUMNS}
        rowData={selectedRow}
        extraFooterActions={
          selectedQuote ? (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              {selectedQuote.status === "draft" && (
                <Button
                  size="sm"
                  onClick={() => setPendingAction({ action: "issue_quote", quote: selectedQuote })}
                >
                  Issue quote
                </Button>
              )}
              {selectedQuote.status !== "void" && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setPendingAction({ action: "void_quote", quote: selectedQuote })}
                >
                  Void quote
                </Button>
              )}
              {selectedQuote.status === "issued" && !selectedInvoice && (
                <Button
                  size="sm"
                  onClick={() => setPendingAction({ action: "create_invoice", quote: selectedQuote })}
                >
                  Create invoice draft
                </Button>
              )}
              {selectedInvoice?.status === "draft" && (
                <Button
                  size="sm"
                  onClick={() =>
                    setPendingAction({
                      action: "issue_invoice",
                      quote: selectedQuote,
                      invoice: selectedInvoice,
                    })
                  }
                >
                  Issue invoice
                </Button>
              )}
            </div>
          ) : undefined
        }
        extraBodyContent={
          selectedRow ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              {selectedRow.is_payment_due && (
                <div className="detail-section">
                  <h3 className="detail-section__head detail-section__head--static">
                    Billing Condition
                  </h3>
                  <div className="detail-section__body">
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                      <span style={{ fontSize: 13, color: "var(--color-text-secondary)" }}>
                        Independent payment condition
                      </span>
                      <StatusBadge value={selectedRow.payment_status} />
                    </div>
                  </div>
                </div>
              )}

              {selectedQuote && (
                <div className="detail-section">
                  <h3 className="detail-section__head detail-section__head--static">
                    Quotation & Breakdown (Revision {selectedQuote.revision})
                  </h3>
                  <div className="detail-section__body">
                    {selectedQuote.quote_breakdown?.lines?.map((line) => {
                      const metricLabel =
                        PRICE_METRICS.find((m) => m.key === line.key)?.label ??
                        line.key.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
                      return (
                        <div
                          key={line.key}
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            fontSize: 13,
                            color: "var(--color-text-secondary)",
                          }}
                        >
                          <span>
                            {metricLabel} ({line.quantity})
                          </span>
                          <strong style={{ color: "var(--color-text-primary)" }}>
                            {formatSubscriptionMoney(line.total_minor, selectedQuote.currency)}
                          </strong>
                        </div>
                      );
                    })}
                    {selectedQuote.quote_breakdown && (
                      <>
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
                          <span>Feature / Base Fee</span>
                          <strong>
                            {formatSubscriptionMoney(
                              selectedQuote.quote_breakdown.base_minor,
                              selectedQuote.currency,
                            )}
                          </strong>
                        </div>
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
                          <span>Subtotal</span>
                          <strong>
                            {formatSubscriptionMoney(
                              selectedQuote.subtotal_minor,
                              selectedQuote.currency,
                            )}
                          </strong>
                        </div>
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
                          <span>Discount</span>
                          <strong>
                            -{formatSubscriptionMoney(
                              selectedQuote.discount_minor,
                              selectedQuote.currency,
                            )}
                          </strong>
                        </div>
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
                          <span>VAT / Tax</span>
                          <strong>
                            {formatSubscriptionMoney(
                              selectedQuote.tax_minor,
                              selectedQuote.currency,
                            )}
                          </strong>
                        </div>
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            fontSize: 14,
                            paddingTop: 8,
                            borderTop: "1px solid var(--color-border-subtle)",
                          }}
                        >
                          <strong>Total Amount</strong>
                          <strong>
                            {selectedQuote.currency === "BDT"
                              ? formatSubscriptionMoney(selectedQuote.total_minor, "BDT")
                              : displayMoney(selectedQuote.total_minor, selectedQuote.currency)}
                          </strong>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              )}

              {selectedQuote && (
                <div className="detail-section">
                  <h3 className="detail-section__head detail-section__head--static">
                    Billing History · SQL Audit
                  </h3>
                  <div className="detail-section__body">
                    {auditLoading && (
                      <p role="status" style={{ fontSize: 13, color: "var(--color-text-secondary)" }}>
                        Loading immutable audit events…
                      </p>
                    )}
                    {auditError && (
                      <p role="alert" style={{ fontSize: 13, color: "var(--color-error)" }}>
                        {auditError}
                      </p>
                    )}
                    {auditEvents && auditEvents.length === 0 && (
                      <p style={{ fontSize: 13, color: "var(--color-text-secondary)" }}>
                        No recorded billing events for this quote.
                      </p>
                    )}
                    {auditEvents?.map((event) => (
                      <div
                        key={event.id}
                        style={{
                          padding: "8px 0",
                          borderTop: "1px solid var(--color-border-subtle)",
                          fontSize: 13,
                        }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                          <strong>{event.operation.replace(/_/g, " ")}</strong>
                          <time dateTime={event.created_at} style={{ color: "var(--color-text-muted)" }}>
                            {new Date(event.created_at).toLocaleString()}
                          </time>
                        </div>
                        <span style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
                          Event #{event.id} · recorded in Supabase
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : undefined
        }
      />

      {/* Platform Admin Overlays (Companies, Templates, Usage) */}
      <SubscriberPlatformTools
        mode={toolMode}
        directory={directory}
        onClose={() => setToolMode(null)}
      />

      {/* Billing Transition Confirmation */}
      {pendingAction && (
        <SConfirmModal
          title={pendingAction.action === "void_quote" ? "Void this quote?" : "Confirm billing transition"}
          message={
            pendingAction.action === "issue_quote"
              ? "Issue this quote using the saved SQL-calculated amount? The issued version cannot be edited."
              : pendingAction.action === "void_quote"
                ? "Void this quote? Its audit history will be retained."
                : pendingAction.action === "create_invoice"
                  ? "Create a draft invoice from the issued quote? No payment will be collected."
                  : "Issue this invoice? Payment remains uncollected until provider reconciliation is implemented."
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
