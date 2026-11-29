import React from "react";
import { FileText } from "lucide-react";
import { Button } from "../../../components/buttons/Button";
import { DynamicDetailsDrawer } from "../../../components/drawers/DynamicDetailsDrawer";
import { StatusBadge } from "../../../components/badges/StatusBadge";
import {
  PRICE_METRICS,
  displayMoney,
  type SavedInvoice,
  type SavedQuote,
  type SubscriptionAuditEvent,
} from "../../../services/saas/subscriptionQuotes";
import {
  formatSubscriptionMoney,
  type SubscriptionListRow,
} from "../../../services/saas/subscriptionManagement";
import { DRAWER_COLUMNS } from "../subscriptionColumns";
import type { PendingBillingAction } from "../hooks/useSubscriptionDirectory";

interface SubscriptionDetailsDrawerProps {
  selectedRow: SubscriptionListRow | null;
  selectedQuote: SavedQuote | null;
  selectedInvoice: SavedInvoice | null;
  tenantIsolationCertified?: boolean;
  auditEvents: SubscriptionAuditEvent[] | null;
  auditLoading: boolean;
  auditError: string;
  onClose: () => void;
  onPendingAction: (action: PendingBillingAction) => void;
  onViewQuotation: (quoteId: string) => void;
}

export function SubscriptionDetailsDrawer({
  selectedRow,
  selectedQuote,
  selectedInvoice,
  tenantIsolationCertified = false,
  auditEvents,
  auditLoading,
  auditError,
  onClose,
  onPendingAction,
  onViewQuotation,
}: SubscriptionDetailsDrawerProps) {
  return (
    <DynamicDetailsDrawer
      open={selectedRow !== null}
      onClose={onClose}
      title={selectedRow ? `${selectedRow.company_name} · ${selectedRow.subscription_id}` : "Subscription Details"}
      columns={DRAWER_COLUMNS}
      rowData={selectedRow}
      extraFooterActions={
        selectedQuote ? (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <Button
              size="sm"
              variant="secondary"
              leadingIcon={FileText}
              onClick={() => onViewQuotation(selectedQuote.id)}
            >
              Quotation Details
            </Button>
            {selectedQuote.status === "draft" && (
              <Button size="sm" onClick={() => onPendingAction({ action: "issue_quote", quote: selectedQuote })}>
                Issue quote
              </Button>
            )}
            {selectedQuote.status !== "void" && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => onPendingAction({ action: "void_quote", quote: selectedQuote })}
              >
                Void quote
              </Button>
            )}
            {selectedQuote.status === "issued" && !selectedInvoice && (
              <Button size="sm" onClick={() => onPendingAction({ action: "create_invoice", quote: selectedQuote })}>
                Generate Invoice
              </Button>
            )}
            {selectedInvoice?.status === "draft" && (
              <Button
                size="sm"
                onClick={() =>
                  onPendingAction({ action: "issue_invoice", quote: selectedQuote, invoice: selectedInvoice })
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
            <div className="detail-section">
              <h3 className="detail-section__head detail-section__head--static">
                Quotation, Invoice &amp; Tenant Lifecycle
              </h3>
              <div className="detail-section__body" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {selectedQuote && (
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                    <span style={{ fontSize: 13, color: "var(--color-text-secondary)" }}>Quotation Status</span>
                    <StatusBadge value={selectedRow.quote_status_label} />
                  </div>
                )}
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                  <span style={{ fontSize: 13, color: "var(--color-text-secondary)" }}>
                    {selectedRow.invoice_number ? `Invoice (${selectedRow.invoice_number})` : "Invoice Status"}
                  </span>
                  {selectedInvoice ? (
                    <StatusBadge value={selectedInvoice.status} />
                  ) : (
                    <span style={{ fontSize: 13, fontWeight: 600 }}>Not generated</span>
                  )}
                </div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                  <span style={{ fontSize: 13, color: "var(--color-text-secondary)" }}>Payment Status</span>
                  <StatusBadge value={selectedRow.payment_status} />
                </div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                  <span style={{ fontSize: 13, color: "var(--color-text-secondary)" }}>Subscription Status</span>
                  <StatusBadge value={selectedRow.subscription_status} />
                </div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                  <span style={{ fontSize: 13, color: "var(--color-text-secondary)" }}>Global Isolation</span>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>
                    {tenantIsolationCertified ? "Certified" : "Not certified"}
                  </span>
                </div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                  <span style={{ fontSize: 13, color: "var(--color-text-secondary)" }}>Tenant Access</span>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>
                    {selectedRow.subscription_status === "Active" ? "Authorized" : "Not activated"}
                  </span>
                </div>
              </div>
            </div>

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
                        style={{ display: "flex", justifyContent: "space-between", fontSize: 13, color: "var(--color-text-secondary)" }}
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
                        <strong>{formatSubscriptionMoney(selectedQuote.quote_breakdown.base_minor, selectedQuote.currency)}</strong>
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
                        <span>Subtotal</span>
                        <strong>{formatSubscriptionMoney(selectedQuote.subtotal_minor, selectedQuote.currency)}</strong>
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
                        <span>Discount</span>
                        <strong>-{formatSubscriptionMoney(selectedQuote.discount_minor, selectedQuote.currency)}</strong>
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
                        <span>VAT / Tax</span>
                        <strong>{formatSubscriptionMoney(selectedQuote.tax_minor, selectedQuote.currency)}</strong>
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
                <h3 className="detail-section__head detail-section__head--static">Billing History</h3>
                <div className="detail-section__body">
                  {auditLoading && (
                    <p role="status" style={{ fontSize: 13, color: "var(--color-text-secondary)" }}>
                      Loading billing history…
                    </p>
                  )}
                  {auditError && (
                    <p role="alert" style={{ fontSize: 13, color: "var(--color-error)" }}>
                      {auditError}
                    </p>
                  )}
                  {auditEvents && auditEvents.length === 0 && (
                    <p style={{ fontSize: 13, color: "var(--color-text-secondary)" }}>
                      No recorded billing events for this quotation.
                    </p>
                  )}
                  {auditEvents?.map((event) => (
                    <div
                      key={event.id}
                      style={{ padding: "8px 0", borderTop: "1px solid var(--color-border-subtle)", fontSize: 13 }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                        <strong>{event.operation.replace(/_/g, " ")}</strong>
                        <time dateTime={event.created_at} style={{ color: "var(--color-text-muted)" }}>
                          {new Date(event.created_at).toLocaleString()}
                        </time>
                      </div>
                      <span style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
                        Event #{event.id}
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
  );
}
