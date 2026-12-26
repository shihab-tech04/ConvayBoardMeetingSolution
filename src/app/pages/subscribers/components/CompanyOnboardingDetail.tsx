import React from "react";
import { Button } from "../../../components/buttons/Button";
import { AppSelectField } from "../../../components/forms/AppSelectField";
import { AppTextField } from "../../../components/forms/AppTextField";
import type {
  CompanyMembershipRole,
  CompanyProfile,
  PendingCompanyInvitation,
} from "../../../services/saas/companyDirectory";
import type { SubscriptionDirectory } from "../../../services/saas/subscriptionQuotes";
import { deriveTenantAuthorizationSummary } from "../../../services/saas/subscriptionDirectory";
import type { PendingCompanyInvitationAction, PendingCompanyMembership } from "../hooks/useCompanyOnboarding";

interface CompanyOnboardingDetailProps {
  profile: CompanyProfile;
  directory?: SubscriptionDirectory;
  companyActionPending: boolean;
  companyLoading: boolean;
  memberEmail: string;
  memberRole: CompanyMembershipRole;
  memberRequestId: string;
  onMemberEmailChange: (value: string) => void;
  onMemberRoleChange: (role: CompanyMembershipRole) => void;
  onRequestMembership: (pending: PendingCompanyMembership) => void;
  companyInvites: PendingCompanyInvitation[] | null;
  invitationEmail: string;
  invitationRole: CompanyMembershipRole;
  invitationRequestId: string;
  invitationLoading: boolean;
  invitationError: string;
  onInvitationEmailChange: (value: string) => void;
  onInvitationRoleChange: (role: CompanyMembershipRole) => void;
  onRequestInvitation: (action: PendingCompanyInvitationAction) => void;
}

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

export function CompanyOnboardingDetail(props: CompanyOnboardingDetailProps) {
  const { profile, directory, companyActionPending, companyLoading, invitationLoading } = props;
  const activeAdmins = profile.members.filter(
    (m) => m.membership_role === "tenant_admin" && m.membership_state === "active",
  ).length;
  const authSummary = deriveTenantAuthorizationSummary({
    directory: directory ?? null,
    company: {
      lifecycle_state: profile.company.lifecycle_state,
      workspace_activation_enabled: profile.workspace_activation_enabled,
      subscription_activated: profile.subscription_activated,
      tenant_isolation_certified: profile.tenant_isolation_certified,
    },
  });

  return (
    <section
      aria-label="Selected company 360 detail"
      style={{ ...sectionBoxStyle, display: "flex", flexDirection: "column", gap: 12 }}
    >
      <h3 style={{ fontSize: 17, fontWeight: 650 }}>
        {profile.company.display_name} · Company 360
      </h3>
      <p style={noteStyle}>
        Tenant ID: {profile.company.id} · Status: {profile.company.lifecycle_state}
      </p>
      <p style={noteStyle} role="status">
        Global isolation: {authSummary.globalIsolationCertified ? "Certified" : "Not certified"} · Company authorization:{" "}
        {authSummary.companyAuthorized ? "Authorized" : "Not authorized"} · Subscription:{" "}
        {authSummary.subscriptionActivated ? "Active" : "Not activated"} · Active tenant access:{" "}
        {authSummary.activeTenantAccess ? "Enabled" : "Disabled"}
      </p>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))", gap: 12 }}>
        <div style={sectionBoxStyle}>
          <h4 style={{ fontWeight: 650 }}>Users and access ({profile.members.length})</h4>
          <p style={{ ...noteStyle, marginTop: 6 }}>
            Assign an existing email-verified Convay account with an active application role.
          </p>
          <div style={{ display: "grid", gap: 10, marginTop: 10 }}>
            <AppTextField
              id="company-member-email"
              label="Verified user email"
              required
              value={props.memberEmail}
              disabled={companyActionPending || companyLoading}
              onChange={props.onMemberEmailChange}
              placeholder="user@example.com"
            />
            <AppSelectField
              id="company-member-role"
              label="Company membership role"
              required
              value={props.memberRole}
              disabled={companyActionPending || companyLoading}
              onChange={(v) => props.onMemberRoleChange(v as CompanyMembershipRole)}
              options={[
                { value: "member", label: "Company member" },
                { value: "tenant_admin", label: "Company Super Admin" },
              ]}
            />
            <Button
              variant="secondary"
              size="sm"
              disabled={companyActionPending || companyLoading || !/^\S+@\S+\.\S+$/.test(props.memberEmail.trim())}
              onClick={() =>
                props.onRequestMembership({
                  action: "enroll",
                  tenantId: profile.company.id,
                  email: props.memberEmail.trim(),
                  role: props.memberRole,
                  requestId: props.memberRequestId,
                })
              }
            >
              Assign verified account
            </Button>
          </div>

          <div style={{ borderTop: "1px solid var(--color-border-subtle)", marginTop: 14, paddingTop: 12 }}>
            <h4 style={{ fontWeight: 650 }}>Link a pending user invitation</h4>
            <div style={{ display: "grid", gap: 10, marginTop: 10 }}>
              <AppTextField
                id="company-pending-invite-email"
                label="Pending invitation email"
                required
                value={props.invitationEmail}
                disabled={companyActionPending || companyLoading || invitationLoading}
                onChange={props.onInvitationEmailChange}
                placeholder="invited@example.com"
              />
              <AppSelectField
                id="company-pending-invite-role"
                label="Role after verification"
                required
                value={props.invitationRole}
                disabled={companyActionPending || companyLoading || invitationLoading}
                onChange={(v) => props.onInvitationRoleChange(v as CompanyMembershipRole)}
                options={[
                  { value: "member", label: "Company member" },
                  { value: "tenant_admin", label: "Company Super Admin" },
                ]}
              />
              <Button
                variant="secondary"
                size="sm"
                disabled={
                  companyActionPending ||
                  companyLoading ||
                  invitationLoading ||
                  !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(props.invitationEmail.trim())
                }
                onClick={() =>
                  props.onRequestInvitation({
                    action: "queue",
                    tenantId: profile.company.id,
                    email: props.invitationEmail.trim().toLowerCase(),
                    role: props.invitationRole,
                    requestId: props.invitationRequestId,
                  })
                }
              >
                Link pending invitation
              </Button>
            </div>
            {invitationLoading && <p role="status" style={noteStyle}>Checking pending company invitations…</p>}
            {props.invitationError && (
              <p role="alert" style={{ ...noteStyle, color: "var(--color-error)" }}>
                {props.invitationError}
              </p>
            )}
            {props.companyInvites?.length === 0 && (
              <p style={{ ...noteStyle, marginTop: 8 }}>No company invitation assignments yet.</p>
            )}
            {props.companyInvites?.map((invite) => (
              <div
                key={invite.user_id}
                style={{ borderTop: "1px solid var(--color-border-subtle)", marginTop: 8, paddingTop: 8 }}
              >
                <p style={noteStyle}>
                  <strong>{invite.email}</strong> ·{" "}
                  {invite.membership_role === "tenant_admin" ? "Company Super Admin" : "Company member"} · {invite.status}
                </p>
                {invite.status === "pending" && (
                  <Button
                    variant="tertiary"
                    size="sm"
                    disabled={companyActionPending || companyLoading || invitationLoading}
                    onClick={() =>
                      props.onRequestInvitation({
                        action: "cancel",
                        tenantId: profile.company.id,
                        email: invite.email,
                        role: invite.membership_role,
                        requestId: crypto.randomUUID(),
                      })
                    }
                  >
                    Cancel pending assignment
                  </Button>
                )}
              </div>
            ))}
          </div>

          {profile.members.map((member) => (
            <div
              key={member.user_id}
              style={{ borderTop: "1px solid var(--color-border-subtle)", marginTop: 8, paddingTop: 8 }}
            >
              <p style={noteStyle}>
                <strong>{member.display_name}</strong> ·{" "}
                {member.membership_role === "tenant_admin" ? "Company Super Admin" : "Company member"} ·{" "}
                {member.membership_state}
                <span style={{ display: "block" }}>{member.email}</span>
              </p>
              {member.membership_state === "active" &&
                !(member.membership_role === "tenant_admin" && activeAdmins <= 1) && (
                  <Button
                    variant="tertiary"
                    size="sm"
                    disabled={companyActionPending || companyLoading}
                    onClick={() =>
                      props.onRequestMembership({
                        action: "revoke",
                        tenantId: profile.company.id,
                        userId: member.user_id,
                        label: member.display_name,
                        requestId: crypto.randomUUID(),
                      })
                    }
                  >
                    Revoke membership
                  </Button>
                )}
            </div>
          ))}
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={sectionBoxStyle}>
            <h4 style={{ fontWeight: 650 }}>Meeting templates ({profile.templates.length})</h4>
            {profile.templates.length === 0 && (
              <p style={noteStyle}>No company templates published or drafted.</p>
            )}
            {profile.templates.map((template) => (
              <p key={template.id} style={{ ...noteStyle, marginTop: 8 }}>
                <strong>{template.title}</strong> · Draft v{template.current_revision} · Published{" "}
                {template.published_revision ?? "none"}
              </p>
            ))}
          </div>

          <div style={sectionBoxStyle}>
            <h4 style={{ fontWeight: 650 }}>Administration activity ({profile.events.length})</h4>
            {profile.events.length === 0 && (
              <p style={noteStyle}>No administrative events recorded.</p>
            )}
            {profile.events.map((event) => (
              <p key={event.id} style={{ ...noteStyle, marginTop: 8 }}>
                <strong>{event.action.replace(/_/g, " ")}</strong> · {new Date(event.occurred_at).toLocaleString()}
              </p>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
