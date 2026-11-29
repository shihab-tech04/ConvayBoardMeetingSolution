import { Eye } from "lucide-react";
import type { ColDef, FilterDef, RowAction } from "../modulePageUtils";

export const SUBSCRIPTION_COLS: ColDef[] = [
  { type: "col", col: { key: "subscription_id", label: "Subscription ID", mono: true, sortable: true } },
  { type: "col", col: { key: "company_name", label: "Company Name", sortable: true } },
  { type: "col", col: { key: "number_of_users", label: "Number of Users", sortable: true } },
  { type: "col", col: { key: "subscription_amount", label: "Subscription Amount", mono: true, sortable: true } },
  { type: "col", col: { key: "start_date", label: "Start Date", sortable: true } },
  { type: "col", col: { key: "expiry_date", label: "Expiry Date", sortable: true } },
  { type: "col", col: { key: "payment_status", label: "Payment Status", badge: true, sortable: true } },
  { type: "col", col: { key: "subscription_status", label: "Subscription Status", badge: true, sortable: true } },
];

export const SUBSCRIPTION_FILTERS: FilterDef[] = [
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

export const DRAWER_COLUMNS = [
  { key: "subscription_id", label: "Subscription ID" },
  { key: "company_name", label: "Company Name", groupLabel: "Subscription Information" },
  { key: "subscription_name", label: "Subscription Name", groupLabel: "Subscription Information" },
  { key: "contact_email", label: "Contact Email", groupLabel: "Subscription Information" },
  { key: "billing_cycle", label: "Billing Cycle", groupLabel: "Subscription Information" },
  { key: "quota_policy_label", label: "Usage Policy", groupLabel: "Subscription Information" },
  { key: "number_of_users", label: "Number of Users", groupLabel: "Resource & Billing" },
  { key: "subscription_amount", label: "Subscription Amount", groupLabel: "Resource & Billing" },
  { key: "payment_status", label: "Payment Status", groupLabel: "Resource & Billing" },
  { key: "subscription_status", label: "Subscription Status", groupLabel: "Resource & Billing" },
  { key: "quote_status_label", label: "Quotation Status", groupLabel: "Dates & Lifecycle" },
  { key: "invoice_status_label", label: "Invoice Status", groupLabel: "Dates & Lifecycle" },
  { key: "invoice_number", label: "Invoice ID", groupLabel: "Dates & Lifecycle" },
  { key: "start_date", label: "Start Date", groupLabel: "Dates & Lifecycle" },
  { key: "expiry_date", label: "Expiry Date", groupLabel: "Dates & Lifecycle" },
  { key: "created_at", label: "Created At", groupLabel: "Dates & Lifecycle" },
];

export const ROW_ACTIONS: RowAction[] = [{ id: "details", label: "Details", icon: Eye }];

export const SUBSCRIPTIONS_PER_PAGE = 10;
