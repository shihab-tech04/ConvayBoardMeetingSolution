import React from "react";
import { StatusBadge } from "../../../components/badges/StatusBadge";
import {
  formatSubscriptionMoney,
  type QuotationDocumentModel,
} from "../../../services/saas/quotationDocument";

export function QuotationDocumentSheet({ model }: { model: QuotationDocumentModel }) {
  const hasSessionOnlyPreview =
    (!model.companyLinkPersisted && Boolean(model.companyId)) ||
    (!model.subscriptionNamePersisted && Boolean(model.subscriptionName)) ||
    (!model.featuresPersistedItemized && model.featuresItemized);

  return (
    <article className="sub-card sub-quote-sheet" aria-label={`Quotation ${model.quotationNumber}`}>
      <header className="sub-quote-sheet__head">
        <div>
          <span className="sub-quote-brand">CONVAY ENTERPRISE SUBSCRIPTION</span>
          <h2 className="sub-quote-number">{model.quotationNumber}</h2>
          <p className="sub-card__subtitle">
            Revision {model.revision} ·{" "}
            {model.subscriptionNamePersisted && model.subscriptionName
              ? model.subscriptionName
              : model.billingCycleLabel}
          </p>
        </div>
        <div className="sub-quote-status-group">
          <div className="sub-quote-badge-row">
            <span className="sub-quote-meta-label">Quotation Status</span>
            <StatusBadge value={model.statusLabel} />
          </div>
          <div className="sub-quote-badge-row">
            <span className="sub-quote-meta-label">
              {model.invoiceNumber ? `Invoice (${model.invoiceNumber})` : "Invoice Status"}
            </span>
            {model.invoiceStatus ? (
              <StatusBadge value={model.invoiceStatus} />
            ) : (
              <span className="sub-quote-meta-label" style={{ fontWeight: 600 }}>Not generated</span>
            )}
          </div>
          <div className="sub-quote-badge-row">
            <span className="sub-quote-meta-label">Payment Status</span>
            <StatusBadge value={model.paymentStatusLabel} />
          </div>
          <div className="sub-quote-badge-row">
            <span className="sub-quote-meta-label">Subscription / Tenant</span>
            <StatusBadge value={model.subscriptionStatusLabel} />
            <span className="sub-quote-meta-label">
              ({model.tenantAccessLabel} · Isolation: {model.globalIsolationLabel})
            </span>
          </div>
        </div>
      </header>

      {!model.officialBillingRecord && (
        <div className="sub-info-note sub-quote-no-print" role="status">
          {model.statusLabel === "Issued"
            ? "Server verification is pending for this record. Refresh to confirm before printing or exporting."
            : "Proposal / non-official record — only issued, server-verified quotations may be printed or exported as official billing records."}
        </div>
      )}

      {hasSessionOnlyPreview && (
        <div className="sub-info-note sub-quote-no-print" role="status">
          Session preview data is excluded from official printed and PDF billing exports.
        </div>
      )}

      <section className="sub-quote-meta-grid" aria-label="Company and schedule metadata">
        <div className="sub-quote-meta-box">
          <span className="sub-summary-section__label">Company & Contact</span>
          <dl className="sub-quote-dl">
            <div>
              <dt>Company Name</dt>
              <dd>{model.companyName}</dd>
            </div>
            {model.companyId && (
              <div className={model.companyLinkPersisted ? undefined : "sub-quote-no-print"}>
                <dt>Company ID{model.companyLinkPersisted ? "" : " (Session preview)"}</dt>
                <dd>{model.companyId}</dd>
              </div>
            )}
            {model.subscriptionName && (
              <div className={model.subscriptionNamePersisted ? undefined : "sub-quote-no-print"}>
                <dt>Subscription Name{model.subscriptionNamePersisted ? "" : " (Session preview)"}</dt>
                <dd>{model.subscriptionName}</dd>
              </div>
            )}
            <div>
              <dt>Contact Email</dt>
              <dd>{model.contactEmail}</dd>
            </div>
            <div>
              <dt>Usage Policy</dt>
              <dd>{model.quotaPolicyLabel}</dd>
            </div>
          </dl>
        </div>

        <div className="sub-quote-meta-box">
          <span className="sub-summary-section__label">Quotation Schedule</span>
          <dl className="sub-quote-dl">
            <div>
              <dt>Billing Cycle</dt>
              <dd>{model.billingCycleLabel}</dd>
            </div>
            <div>
              <dt>Created Date</dt>
              <dd>{model.createdDateLabel}</dd>
            </div>
            <div>
              <dt>Issued Date</dt>
              <dd>{model.issuedDateLabel}</dd>
            </div>
          </dl>
        </div>
      </section>

      <section aria-label="Resource pricing breakdown">
        <h3 className="sub-summary-section__label" style={{ marginBottom: 10 }}>
          Resource Quantities & Pricing
        </h3>
        <div className="sub-quote-table-wrap">
          <table className="sub-quote-table">
            <thead>
              <tr>
                <th scope="col">Resource</th>
                <th scope="col">Quantity</th>
                <th scope="col">Unit Price</th>
                <th scope="col" className="sub-quote-table__num">Amount</th>
              </tr>
            </thead>
            <tbody>
              {model.resourceRows.map((row) => (
                <tr key={row.key}>
                  <td>{row.label}</td>
                  <td>
                    {row.quantity.toLocaleString()} {row.unitLabel}
                  </td>
                  <td>{formatSubscriptionMoney(row.unitPriceMinor, model.currency)}</td>
                  <td className="sub-quote-table__num">
                    {formatSubscriptionMoney(row.totalMinor, model.currency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-label="Configured additional features">
        <h3 className="sub-summary-section__label" style={{ marginBottom: 10 }}>
          Configured Additional Features
        </h3>
        {model.configuredFeatures.length === 0 ? (
          <p className="sub-card__subtitle">No optional additional features configured.</p>
        ) : model.featuresPersistedItemized || !model.featuresItemized ? (
          <div className="sub-quote-features">
            {model.configuredFeatures.map((feat) => (
              <div key={feat.label} className="sub-summary-line">
                <span>{feat.label}</span>
                <span className="sub-summary-line__value">
                  {formatSubscriptionMoney(feat.amountMinor, model.currency)}
                </span>
              </div>
            ))}
            {!model.featuresItemized && (
              <p className="sub-card__subtitle" style={{ marginTop: 6 }}>
                Aggregate additional feature charge recorded on server quotation.
              </p>
            )}
          </div>
        ) : (
          <>
            <div className="sub-quote-features sub-quote-no-print">
              {model.configuredFeatures.map((feat) => (
                <div key={feat.label} className="sub-summary-line">
                  <span>{feat.label}</span>
                  <span className="sub-summary-line__value">
                    {formatSubscriptionMoney(feat.amountMinor, model.currency)}
                  </span>
                </div>
              ))}
              <p className="sub-card__subtitle" style={{ marginTop: 6 }}>
                Per-feature labels are shown from this configuration session; the server record currently stores the aggregate feature fee.
              </p>
            </div>
            {model.additionalFeaturesMinor > 0 && (
              <div className="sub-quote-features sub-quote-print-only">
                <div className="sub-summary-line">
                  <span>Additional features bundle</span>
                  <span className="sub-summary-line__value">
                    {formatSubscriptionMoney(model.additionalFeaturesMinor, model.currency)}
                  </span>
                </div>
              </div>
            )}
          </>
        )}
      </section>

      <section className="sub-quote-totals" aria-label="Quotation totals">
        <div className="sub-quote-totals__card">
          <div className="sub-summary-line">
            <span>Subtotal</span>
            <span className="sub-summary-line__value">
              {formatSubscriptionMoney(model.subtotalMinor, model.currency)}
            </span>
          </div>
          <div className="sub-summary-line">
            <span>Discount ({model.discountPercentLabel})</span>
            <span className="sub-summary-line__value">
              -{formatSubscriptionMoney(model.discountMinor, model.currency)}
            </span>
          </div>
          <div className="sub-summary-line">
            <span>VAT ({model.vatPercentLabel})</span>
            <span className="sub-summary-line__value">
              {formatSubscriptionMoney(model.vatMinor, model.currency)}
            </span>
          </div>
          <div className="sub-summary-total-box" style={{ marginTop: 8 }}>
            <span className="sub-summary-total-box__label">Total Quotation Amount</span>
            <strong className="sub-summary-total-box__value">
              {formatSubscriptionMoney(model.totalMinor, model.currency)}
            </strong>
          </div>
        </div>
      </section>
    </article>
  );
}
