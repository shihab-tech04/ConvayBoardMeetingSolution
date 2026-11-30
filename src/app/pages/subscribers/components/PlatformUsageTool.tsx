import React from "react";
import { Settings2, ShieldCheck } from "lucide-react";
import type { SubscriptionDirectory } from "../../../services/saas/subscriptionQuotes";

const sectionBoxStyle: React.CSSProperties = {
  padding: 16,
  border: "1px solid var(--color-border)",
  borderRadius: "var(--radius-md)",
  background: "var(--color-surface)",
};

const noteStyle: React.CSSProperties = {
  color: "var(--color-text-secondary)",
  fontSize: 13,
  lineHeight: 1.5,
};

export function PlatformUsageTool({ directory }: { directory: SubscriptionDirectory }) {
  return (
    <section style={sectionBoxStyle}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 12 }}>
        <Settings2 size={20} aria-hidden="true" />
        <h3 style={{ fontSize: 18, fontWeight: 650 }}>Usage, add-ons and approval policies</h3>
      </div>
      <p style={noteStyle}>
        Quoted seats, meeting time, recording, storage, and participant-minutes are contractual allowances. Hard/soft limits, usage metering, approved meeting workflows, transcripts, AI summaries, document sign-off, renewals, and refunds are governed by platform billing and usage policies.
      </p>
      <p role="status" style={{ ...noteStyle, marginTop: 14 }}>
        Usage metering: {directory.usage_metering_activated ? "Active" : "Not activated"}.
      </p>
      <p style={{ ...noteStyle, marginTop: 12 }}>
        <ShieldCheck size={15} style={{ display: "inline", marginRight: 6 }} aria-hidden="true" />
        Billing and administrative audit logs are recorded immutably. Existing meeting and template behavior is preserved.
      </p>
    </section>
  );
}
