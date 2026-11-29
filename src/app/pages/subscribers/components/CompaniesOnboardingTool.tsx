import React from "react";
import { Button } from "../../../components/buttons/Button";
import { AppTextField } from "../../../components/forms/AppTextField";
import { SConfirmModal } from "../../../components/modals/SConfirmModal";
import type { SubscriptionDirectory } from "../../../services/saas/subscriptionQuotes";
import { deriveTenantAuthorizationSummary } from "../../../services/saas/subscriptionDirectory";
import { useCompanyOnboarding } from "../hooks/useCompanyOnboarding";
import { CompanyOnboardingDetail } from "./CompanyOnboardingDetail";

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

export function CompaniesOnboardingTool({
  onboarding,
  directory,
}: {
  onboarding: ReturnType<typeof useCompanyOnboarding>;
  directory: SubscriptionDirectory;
}) {
  const globalStatus = deriveTenantAuthorizationSummary({ directory });

  return (
    <>
      <section aria-label="Company directory and 360 profile" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <p style={noteStyle}>
          Manage company onboarding records, memberships, template versions, and administration history. Creating a provisioning record does not activate a workspace or subscription.
        </p>
        <p role="status" style={noteStyle}>
          Global isolation: {globalStatus.globalIsolationCertified ? "Certified" : "Not certified"} · Payment gateway:{" "}
          {directory.payment_provider_connected ? "Connected" : "Not connected"} · Individual company authorization, subscription activation, and live meeting access remain disabled until authorized per tenant.
        </p>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 14 }}>
          <div style={sectionBoxStyle}>
            <h3 style={{ fontWeight: 650, marginBottom: 12 }}>Create provisioning company</h3>
            <AppTextField
              id="company-provisioning-name"
              label="Company name"
              required
              value={onboarding.companyName}
              disabled={onboarding.companyActionPending || onboarding.companyLoading}
              onChange={(value) => {
                onboarding.setCompanyName(value);
                onboarding.setCompanyRequestId(crypto.randomUUID());
                onboarding.setCompanyError("");
              }}
              placeholder="Registered organization name"
            />
            <p style={{ ...noteStyle, marginTop: 8, marginBottom: 10 }}>
              Register an organization for onboarding. No user invitation, payment, or meeting access is activated by this step.
            </p>
            <Button
              variant="primary"
              size="sm"
              disabled={
                onboarding.companyActionPending ||
                onboarding.companyLoading ||
                onboarding.companyName.trim().length < 3 ||
                onboarding.companyName.trim().length > 160
              }
              onClick={() =>
                onboarding.setConfirmProvision({
                  name: onboarding.companyName.trim(),
                  requestId: onboarding.companyRequestId,
                })
              }
            >
              Create provisioning record
            </Button>
          </div>

          <div style={sectionBoxStyle}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center", marginBottom: 10 }}>
              <h3 style={{ fontWeight: 650 }}>Company directory</h3>
              <Button
                variant="secondary"
                size="sm"
                disabled={onboarding.companyLoading || onboarding.companyActionPending}
                onClick={onboarding.reloadCompanyDirectory}
              >
                Refresh
              </Button>
            </div>
            {onboarding.companyLoading && <p role="status" style={noteStyle}>Loading company records…</p>}
            {onboarding.companyError && (
              <p role="alert" style={{ ...noteStyle, color: "var(--color-error)" }}>{onboarding.companyError}</p>
            )}
            {onboarding.companyDirectoryError && (
              <p role="alert" style={{ ...noteStyle, color: "var(--color-error)" }}>
                Company directory refresh failed: {onboarding.companyDirectoryError}. Refresh to retry.
              </p>
            )}
            {onboarding.companies && onboarding.companies.companies.length === 0 && (
              <p style={noteStyle}>No registered companies yet.</p>
            )}
            {onboarding.companies?.companies.map((company) => (
              <div key={company.id} style={{ borderTop: "1px solid var(--color-border-subtle)", padding: "10px 0" }}>
                <Button
                  variant={company.id === onboarding.selectedCompanyId ? "primary" : "secondary"}
                  size="sm"
                  disabled={onboarding.companyActionPending}
                  onClick={() => onboarding.selectCompany(company.id)}
                >
                  {company.display_name}
                </Button>
                <p style={{ ...noteStyle, marginTop: 4 }}>
                  {company.lifecycle_state} · {company.active_member_count} active members ·{" "}
                  {company.published_template_count} published templates
                </p>
              </div>
            ))}
          </div>
        </div>

        {onboarding.selectedCompanyId &&
          onboarding.companyProfile &&
          onboarding.companyProfile.company.id === onboarding.selectedCompanyId && (
            <CompanyOnboardingDetail
              profile={onboarding.companyProfile}
              directory={directory}
              companyActionPending={onboarding.companyActionPending}
              companyLoading={onboarding.companyLoading}
              memberEmail={onboarding.memberEmail}
              memberRole={onboarding.memberRole}
              memberRequestId={onboarding.memberRequestId}
              onMemberEmailChange={(value) => {
                onboarding.setMemberEmail(value);
                onboarding.setMemberRequestId(crypto.randomUUID());
                onboarding.setCompanyError("");
              }}
              onMemberRoleChange={(role) => {
                onboarding.setMemberRole(role);
                onboarding.setMemberRequestId(crypto.randomUUID());
              }}
              onRequestMembership={onboarding.setPendingMembership}
              companyInvites={onboarding.companyInvites}
              invitationEmail={onboarding.invitationEmail}
              invitationRole={onboarding.invitationRole}
              invitationRequestId={onboarding.invitationRequestId}
              invitationLoading={onboarding.invitationLoading}
              invitationError={onboarding.invitationError}
              onInvitationEmailChange={(value) => {
                onboarding.setInvitationEmail(value);
                onboarding.setInvitationRequestId(crypto.randomUUID());
                onboarding.setInvitationError("");
              }}
              onInvitationRoleChange={(role) => {
                onboarding.setInvitationRole(role);
                onboarding.setInvitationRequestId(crypto.randomUUID());
              }}
              onRequestInvitation={onboarding.setInvitationConfirmation}
            />
          )}
      </section>

      {onboarding.pendingMembership && (
        <SConfirmModal
          title={onboarding.pendingMembership.action === "enroll" ? "Assign company role?" : "Revoke company membership?"}
          message={
            onboarding.pendingMembership.action === "enroll"
              ? `Assign ${onboarding.pendingMembership.email} as ${onboarding.pendingMembership.role === "tenant_admin" ? "Company Super Admin" : "Company member"}? The account must already be verified and active; no subscription or meeting access is activated.`
              : `Revoke ${onboarding.pendingMembership.label}'s company membership? Their organization administrative access will be removed.`
          }
          confirmLabel={onboarding.pendingMembership.action === "enroll" ? "Assign account" : "Revoke membership"}
          danger={onboarding.pendingMembership.action === "revoke"}
          onClose={() => {
            if (!onboarding.companyWorking) onboarding.setPendingMembership(null);
          }}
          onConfirm={() => void onboarding.saveCompanyMembership()}
        />
      )}

      {onboarding.invitationConfirmation && (
        <SConfirmModal
          title={
            onboarding.invitationConfirmation.action === "queue"
              ? "Link pending invitation to company?"
              : "Cancel pending company invitation?"
          }
          message={
            onboarding.invitationConfirmation.action === "queue"
              ? `After ${onboarding.invitationConfirmation.email} verifies their invitation and activates their Convay account, they will be granted the selected company membership. No paid workspace or meeting access will activate.`
              : `Cancel the pending company membership for ${onboarding.invitationConfirmation.email}? This will not cancel their Convay user invitation.`
          }
          confirmLabel={onboarding.invitationConfirmation.action === "queue" ? "Link invitation" : "Cancel assignment"}
          danger={onboarding.invitationConfirmation.action === "cancel"}
          onClose={() => {
            if (!onboarding.invitationWorking) onboarding.setInvitationConfirmation(null);
          }}
          onConfirm={() => void onboarding.commitCompanyInvitation()}
        />
      )}

      {onboarding.confirmProvision && (
        <SConfirmModal
          title="Create a provisioning company?"
          message={`Register "${onboarding.confirmProvision.name}" in the company directory? This will not activate a subscription, meetings, or workspace access.`}
          confirmLabel="Create provisioning record"
          onClose={() => {
            if (!onboarding.companyWorking) onboarding.setConfirmProvision(null);
          }}
          onConfirm={() => void onboarding.provisionCompany()}
        />
      )}
    </>
  );
}
