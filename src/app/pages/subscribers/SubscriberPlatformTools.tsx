import { useEffect, useRef, useState } from "react";
import { Settings2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../../components/buttons/Button";
import { AppTextField } from "../../components/forms/AppTextField";
import { AppSelectField } from "../../components/forms/AppSelectField";
import { SConfirmModal } from "../../components/modals/SConfirmModal";
import { ResponsiveOverlay } from "../../components/shared/ResponsiveOverlay";
import {
  cancelPendingCompanyInvitation,
  createProvisioningCompany,
  enrollVerifiedCompanyMember,
  listCompanies,
  listPendingCompanyInvitations,
  queuePendingCompanyInvitation,
  readCompany,
  revokeCompanyMember,
  type CompanyDirectory,
  type CompanyMembershipRole,
  type CompanyProfile,
  type PendingCompanyInvitation,
} from "../../services/saas/companyDirectory";
import type { SubscriptionDirectory } from "../../services/saas/subscriptionQuotes";
import { MeetingTemplateMarketplace } from "./MeetingTemplateMarketplace";

export type PlatformToolMode = "companies" | "templates" | "usage" | null;

type PendingCompanyMembership =
  | { action: "enroll"; tenantId: string; email: string; role: CompanyMembershipRole; requestId: string }
  | { action: "revoke"; tenantId: string; userId: string; label: string; requestId: string };

interface SubscriberPlatformToolsProps {
  mode: PlatformToolMode;
  directory: SubscriptionDirectory;
  onClose: () => void;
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

export function SubscriberPlatformTools({ mode, directory, onClose }: SubscriberPlatformToolsProps) {
  const [companies, setCompanies] = useState<CompanyDirectory | null>(null);
  const [companyProfile, setCompanyProfile] = useState<CompanyProfile | null>(null);
  const [selectedCompanyId, setSelectedCompanyId] = useState<string | null>(null);
  const [companyName, setCompanyName] = useState("");
  const [companyRequestId, setCompanyRequestId] = useState(() => crypto.randomUUID());
  const [companyError, setCompanyError] = useState("");
  const [companyDirectoryLoading, setCompanyDirectoryLoading] = useState(false);
  const [companyProfileLoading, setCompanyProfileLoading] = useState(false);
  const [companyDirectoryError, setCompanyDirectoryError] = useState("");
  const [companyDirectoryRevision, setCompanyDirectoryRevision] = useState(0);
  const companyLoading = companyDirectoryLoading || companyProfileLoading;
  const companyMutationInFlight = useRef(false);
  const [companyWorking, setCompanyWorking] = useState(false);
  const [confirmProvision, setConfirmProvision] = useState<{ name: string; requestId: string } | null>(null);
  const [memberEmail, setMemberEmail] = useState("");
  const [memberRole, setMemberRole] = useState<CompanyMembershipRole>("member");
  const [memberRequestId, setMemberRequestId] = useState(() => crypto.randomUUID());
  const [pendingMembership, setPendingMembership] = useState<PendingCompanyMembership | null>(null);
  const [companyInviteReadback, setCompanyInviteReadback] = useState<{
    tenantId: string;
    invites: PendingCompanyInvitation[];
  } | null>(null);
  const companyInvites =
    companyInviteReadback && companyInviteReadback.tenantId === selectedCompanyId
      ? companyInviteReadback.invites
      : null;
  const [invitationEmail, setInvitationEmail] = useState("");
  const [invitationRole, setInvitationRole] = useState<CompanyMembershipRole>("member");
  const [invitationRequestId, setInvitationRequestId] = useState(() => crypto.randomUUID());
  const [invitationLoading, setInvitationLoading] = useState(false);
  const [invitationWorking, setInvitationWorking] = useState(false);
  const [invitationError, setInvitationError] = useState("");
  const [invitationConfirmation, setInvitationConfirmation] = useState<{
    action: "queue" | "cancel";
    tenantId: string;
    email: string;
    role: CompanyMembershipRole;
    requestId: string;
  } | null>(null);

  const companyActionPending =
    companyWorking || invitationWorking || !!pendingMembership || !!invitationConfirmation || !!confirmProvision;

  const reloadCompanyDirectory = () => {
    setCompanyDirectoryLoading(true);
    setCompanyDirectoryRevision((v) => v + 1);
  };

  const resetCompanyOnboardingDrafts = () => {
    setCompanyInviteReadback(null);
    setInvitationError("");
    setCompanyError("");
    setMemberEmail("");
    setMemberRole("member");
    setMemberRequestId(crypto.randomUUID());
    setInvitationEmail("");
    setInvitationRole("member");
    setInvitationRequestId(crypto.randomUUID());
    setPendingMembership(null);
    setInvitationConfirmation(null);
  };

  const selectCompany = (tenantId: string) => {
    if (companyActionPending || tenantId === selectedCompanyId) return;
    resetCompanyOnboardingDrafts();
    setCompanyProfile(null);
    setSelectedCompanyId(tenantId);
  };

  useEffect(() => {
    if (mode !== "companies") {
      setCompanyDirectoryLoading(false);
      return;
    }
    let active = true;
    setCompanyDirectoryLoading(true);
    setCompanyDirectoryError("");
    void listCompanies()
      .then((value) => {
        if (active) setCompanies(value);
      })
      .catch((reason) => {
        if (active) {
          setCompanyDirectoryError(
            reason instanceof Error ? reason.message : "Unable to load SQL companies",
          );
        }
      })
      .finally(() => {
        if (active) setCompanyDirectoryLoading(false);
      });
    return () => {
      active = false;
    };
  }, [mode, companyDirectoryRevision]);

  useEffect(() => {
    if (mode !== "companies" || !selectedCompanyId) {
      setCompanyProfile(null);
      setCompanyProfileLoading(false);
      return;
    }
    let active = true;
    setCompanyProfileLoading(true);
    setCompanyError("");
    void readCompany(selectedCompanyId)
      .then((value) => {
        if (active) setCompanyProfile(value);
      })
      .catch((reason) => {
        if (active) {
          setCompanyProfile(null);
          setCompanyError(
            reason instanceof Error ? reason.message : "Unable to verify company details",
          );
        }
      })
      .finally(() => {
        if (active) setCompanyProfileLoading(false);
      });
    return () => {
      active = false;
    };
  }, [mode, selectedCompanyId]);

  useEffect(() => {
    let active = true;
    setCompanyInviteReadback(null);
    setInvitationError("");
    if (mode !== "companies" || !selectedCompanyId) {
      setInvitationLoading(false);
      return () => {
        active = false;
      };
    }
    const tenantId = selectedCompanyId;
    setInvitationLoading(true);
    void listPendingCompanyInvitations(tenantId)
      .then((records) => {
        if (active) setCompanyInviteReadback({ tenantId, invites: records });
      })
      .catch((reason) => {
        if (active) {
          setInvitationError(
            reason instanceof Error ? reason.message : "Unable to load company invitation SQL",
          );
        }
      })
      .finally(() => {
        if (active) setInvitationLoading(false);
      });
    return () => {
      active = false;
    };
  }, [mode, selectedCompanyId]);

  const commitCompanyInvitation = async () => {
    const action = invitationConfirmation;
    if (
      !action ||
      companyMutationInFlight.current ||
      invitationWorking ||
      invitationLoading ||
      companyWorking ||
      companyLoading
    ) {
      return;
    }
    if (mode !== "companies" || action.tenantId !== selectedCompanyId) {
      setInvitationConfirmation(null);
      setInvitationError("Company selection changed. Reopen the invitation action.");
      return;
    }
    companyMutationInFlight.current = true;
    setInvitationWorking(true);
    setInvitationError("");
    try {
      const result =
        action.action === "queue"
          ? await queuePendingCompanyInvitation(
              action.tenantId,
              action.email,
              action.role,
              action.requestId,
            )
          : await cancelPendingCompanyInvitation(action.tenantId, action.email, action.requestId);
      setCompanyInviteReadback({ tenantId: action.tenantId, invites: result.invites });
      if (action.action === "queue") {
        setInvitationEmail("");
        setInvitationRole("member");
        setInvitationRequestId(crypto.randomUUID());
      }
      setInvitationConfirmation(null);
      toast.success(
        action.action === "queue"
          ? "Pending invitation linked to company in SQL"
          : "Pending company invitation cancelled in SQL",
      );
    } catch (reason) {
      setInvitationError(
        reason instanceof Error ? reason.message : "Company invitation was not verified",
      );
    } finally {
      companyMutationInFlight.current = false;
      setInvitationWorking(false);
    }
  };

  const saveCompanyMembership = async () => {
    const pending = pendingMembership;
    if (
      !pending ||
      companyMutationInFlight.current ||
      companyWorking ||
      companyLoading ||
      invitationWorking
    ) {
      return;
    }
    if (mode !== "companies" || pending.tenantId !== selectedCompanyId) {
      setPendingMembership(null);
      setCompanyError("Company selection changed. Reopen the membership action.");
      return;
    }
    companyMutationInFlight.current = true;
    setCompanyWorking(true);
    setCompanyError("");
    try {
      const result =
        pending.action === "enroll"
          ? await enrollVerifiedCompanyMember(
              pending.tenantId,
              pending.email,
              pending.role,
              pending.requestId,
            )
          : await revokeCompanyMember(pending.tenantId, pending.userId, pending.requestId);
      setCompanyProfile(result.profile);
      if (pending.action === "enroll") {
        setMemberEmail("");
        setMemberRole("member");
        setMemberRequestId(crypto.randomUUID());
      }
      toast.success(
        pending.action === "enroll"
          ? "Verified company membership saved in SQL"
          : "Membership revoked and verified in SQL",
      );
      setPendingMembership(null);
      reloadCompanyDirectory();
    } catch (reason) {
      setCompanyError(
        reason instanceof Error ? reason.message : "Unable to verify company membership",
      );
    } finally {
      companyMutationInFlight.current = false;
      setCompanyWorking(false);
    }
  };

  const provisionCompany = async () => {
    const action = confirmProvision;
    if (
      !action ||
      mode !== "companies" ||
      companyMutationInFlight.current ||
      companyWorking ||
      companyLoading ||
      invitationWorking
    ) {
      return;
    }
    companyMutationInFlight.current = true;
    setCompanyWorking(true);
    setCompanyError("");
    try {
      const verified = await createProvisioningCompany(action.name, action.requestId);
      resetCompanyOnboardingDrafts();
      setSelectedCompanyId(verified.company.id);
      setCompanyProfile(verified);
      setCompanyName("");
      setCompanyRequestId(crypto.randomUUID());
      toast.success("Company provisioning record verified in SQL");
      reloadCompanyDirectory();
    } catch (reason) {
      setCompanyError(
        reason instanceof Error ? reason.message : "Unable to verify company provisioning",
      );
    } finally {
      companyMutationInFlight.current = false;
      setCompanyWorking(false);
      setConfirmProvision(null);
    }
  };

  const drawerTitle =
    mode === "companies"
      ? "Companies & Onboarding"
      : mode === "templates"
        ? "Meeting Templates"
        : "Usage & Entitlements";

  return (
    <>
      <ResponsiveOverlay
        open={mode !== null}
        onClose={onClose}
        title={drawerTitle}
        desktopWidth="760px"
        closeLabel="Close panel"
      >
        {mode === "companies" && (
          <section aria-label="Verified company directory and 360 profile" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <p style={noteStyle}>
              Company records, verified memberships, template versions and administration history are loaded from Convay SQL. Creating a provisioning record does not activate a workspace or subscription.
            </p>
            <p role="status" style={noteStyle}>
              Tenant activation: {directory.tenant_isolation_certified ? "Verified" : "Not certified"} · Workspace access, subscription activation and LiveKit tenant isolation remain disabled until certified.
            </p>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 14 }}>
              <div style={sectionBoxStyle}>
                <h3 style={{ fontWeight: 650, marginBottom: 12 }}>Create provisioning company</h3>
                <AppTextField
                  id="company-provisioning-name"
                  label="Company name"
                  required
                  value={companyName}
                  disabled={companyActionPending || companyLoading}
                  onChange={(value) => {
                    setCompanyName(value);
                    setCompanyRequestId(crypto.randomUUID());
                    setCompanyError("");
                  }}
                  placeholder="Registered organization name"
                />
                <p style={{ ...noteStyle, marginTop: 8, marginBottom: 10 }}>
                  Register an organization for onboarding. No user invitation, payment or tenant meeting is activated by this step.
                </p>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={
                    companyActionPending ||
                    companyLoading ||
                    companyName.trim().length < 3 ||
                    companyName.trim().length > 160
                  }
                  onClick={() =>
                    setConfirmProvision({ name: companyName.trim(), requestId: companyRequestId })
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
                    disabled={companyLoading || companyActionPending}
                    onClick={reloadCompanyDirectory}
                  >
                    Refresh SQL
                  </Button>
                </div>
                {companyLoading && <p role="status" style={noteStyle}>Checking company SQL records…</p>}
                {companyError && <p role="alert" style={{ ...noteStyle, color: "var(--color-error)" }}>{companyError}</p>}
                {companyDirectoryError && (
                  <p role="alert" style={{ ...noteStyle, color: "var(--color-error)" }}>
                    Company directory refresh failed: {companyDirectoryError}. Refresh SQL to retry.
                  </p>
                )}
                {companies && companies.companies.length === 0 && (
                  <p style={noteStyle}>No registered companies yet.</p>
                )}
                {companies?.companies.map((company) => (
                  <div
                    key={company.id}
                    style={{
                      borderTop: "1px solid var(--color-border-subtle)",
                      padding: "10px 0",
                    }}
                  >
                    <Button
                      variant={company.id === selectedCompanyId ? "primary" : "secondary"}
                      size="sm"
                      disabled={companyActionPending}
                      onClick={() => selectCompany(company.id)}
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

            {selectedCompanyId && companyProfile && companyProfile.company.id === selectedCompanyId && (
              <section aria-label="Selected company 360 detail" style={{ ...sectionBoxStyle, display: "flex", flexDirection: "column", gap: 12 }}>
                <h3 style={{ fontSize: 17, fontWeight: 650 }}>
                  {companyProfile.company.display_name} · Company 360
                </h3>
                <p style={noteStyle}>
                  Tenant ID: {companyProfile.company.id} · Status: {companyProfile.company.lifecycle_state}
                </p>

                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 12 }}>
                  <div style={sectionBoxStyle}>
                    <h4 style={{ fontWeight: 650 }}>
                      Users and access ({companyProfile.members.length})
                    </h4>
                    <p style={{ ...noteStyle, marginTop: 6 }}>
                      Assign an existing email-verified Convay account with an active application role.
                    </p>
                    <div style={{ display: "grid", gap: 10, marginTop: 10 }}>
                      <AppTextField
                        id="company-member-email"
                        label="Verified user email"
                        required
                        value={memberEmail}
                        disabled={companyActionPending || companyLoading}
                        onChange={(value) => {
                          setMemberEmail(value);
                          setMemberRequestId(crypto.randomUUID());
                          setCompanyError("");
                        }}
                        placeholder="user@example.com"
                      />
                      <AppSelectField
                        id="company-member-role"
                        label="Company membership role"
                        required
                        value={memberRole}
                        disabled={companyActionPending || companyLoading}
                        onChange={(value) => {
                          setMemberRole(value as CompanyMembershipRole);
                          setMemberRequestId(crypto.randomUUID());
                        }}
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
                          !/^\S+@\S+\.\S+$/.test(memberEmail.trim())
                        }
                        onClick={() =>
                          setPendingMembership({
                            action: "enroll",
                            tenantId: companyProfile.company.id,
                            email: memberEmail.trim(),
                            role: memberRole,
                            requestId: memberRequestId,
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
                          value={invitationEmail}
                          disabled={companyActionPending || companyLoading || invitationLoading}
                          onChange={(v) => {
                            setInvitationEmail(v);
                            setInvitationRequestId(crypto.randomUUID());
                            setInvitationError("");
                          }}
                          placeholder="invited@example.com"
                        />
                        <AppSelectField
                          id="company-pending-invite-role"
                          label="Role after verification"
                          required
                          value={invitationRole}
                          disabled={companyActionPending || companyLoading || invitationLoading}
                          onChange={(v) => {
                            setInvitationRole(v as CompanyMembershipRole);
                            setInvitationRequestId(crypto.randomUUID());
                          }}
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
                            !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(invitationEmail.trim())
                          }
                          onClick={() =>
                            setInvitationConfirmation({
                              action: "queue",
                              tenantId: companyProfile.company.id,
                              email: invitationEmail.trim().toLowerCase(),
                              role: invitationRole,
                              requestId: invitationRequestId,
                            })
                          }
                        >
                          Link pending invitation
                        </Button>
                      </div>
                      {invitationLoading && <p role="status" style={noteStyle}>Checking pending company invitations…</p>}
                      {invitationError && <p role="alert" style={{ ...noteStyle, color: "var(--color-error)" }}>{invitationError}</p>}
                      {companyInvites?.length === 0 && (
                        <p style={{ ...noteStyle, marginTop: 8 }}>No company invitation assignments yet.</p>
                      )}
                      {companyInvites?.map((invite) => (
                        <div
                          key={invite.user_id}
                          style={{
                            borderTop: "1px solid var(--color-border-subtle)",
                            marginTop: 8,
                            paddingTop: 8,
                          }}
                        >
                          <p style={noteStyle}>
                            <strong>{invite.email}</strong> ·{" "}
                            {invite.membership_role === "tenant_admin" ? "Company Super Admin" : "Company member"} ·{" "}
                            {invite.status}
                          </p>
                          {invite.status === "pending" && (
                            <Button
                              variant="tertiary"
                              size="sm"
                              disabled={companyActionPending || companyLoading || invitationLoading}
                              onClick={() =>
                                setInvitationConfirmation({
                                  action: "cancel",
                                  tenantId: companyProfile.company.id,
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

                    {companyProfile.members.map((member) => (
                      <div
                        key={member.user_id}
                        style={{
                          borderTop: "1px solid var(--color-border-subtle)",
                          marginTop: 8,
                          paddingTop: 8,
                        }}
                      >
                        <p style={noteStyle}>
                          <strong>{member.display_name}</strong> ·{" "}
                          {member.membership_role === "tenant_admin" ? "Company Super Admin" : "Company member"} ·{" "}
                          {member.membership_state}
                          <span style={{ display: "block" }}>{member.email}</span>
                        </p>
                        {member.membership_state === "active" &&
                          !(
                            member.membership_role === "tenant_admin" &&
                            companyProfile.members.filter(
                              (m) => m.membership_role === "tenant_admin" && m.membership_state === "active",
                            ).length <= 1
                          ) && (
                            <Button
                              variant="tertiary"
                              size="sm"
                              disabled={companyActionPending || companyLoading}
                              onClick={() =>
                                setPendingMembership({
                                  action: "revoke",
                                  tenantId: companyProfile.company.id,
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
                      <h4 style={{ fontWeight: 650 }}>Meeting templates ({companyProfile.templates.length})</h4>
                      {companyProfile.templates.length === 0 && (
                        <p style={noteStyle}>No company templates published or drafted.</p>
                      )}
                      {companyProfile.templates.map((template) => (
                        <p key={template.id} style={{ ...noteStyle, marginTop: 8 }}>
                          <strong>{template.title}</strong> · Draft v{template.current_revision} · Published{" "}
                          {template.published_revision ?? "none"}
                        </p>
                      ))}
                    </div>

                    <div style={sectionBoxStyle}>
                      <h4 style={{ fontWeight: 650 }}>Immutable admin history ({companyProfile.events.length})</h4>
                      {companyProfile.events.length === 0 && (
                        <p style={noteStyle}>No administrative events recorded.</p>
                      )}
                      {companyProfile.events.map((event) => (
                        <p key={event.id} style={{ ...noteStyle, marginTop: 8 }}>
                          <strong>{event.action.replace(/_/g, " ")}</strong> ·{" "}
                          {new Date(event.occurred_at).toLocaleString()}
                        </p>
                      ))}
                    </div>
                  </div>
                </div>
              </section>
            )}
          </section>
        )}

        {mode === "templates" && <MeetingTemplateMarketplace />}

        {mode === "usage" && (
          <section style={sectionBoxStyle}>
            <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 12 }}>
              <Settings2 size={20} aria-hidden="true" />
              <h3 style={{ fontSize: 18, fontWeight: 650 }}>Usage, add-ons and approval policies</h3>
            </div>
            <p style={noteStyle}>
              Quoted seats, meeting time, recording, storage and LiveKit participant-minutes are contractual allowances. Hard/soft limits, trusted metering, approved meeting workflows, transcripts, AI summaries, document sign-off, renewals and refunds require separate secured event sources and policy checks.
            </p>
            <p role="status" style={{ ...noteStyle, marginTop: 14 }}>
              Trusted usage metering: {directory.usage_metering_activated ? "Active" : "Not activated"}.
            </p>
            <p style={{ ...noteStyle, marginTop: 12 }}>
              <ShieldCheck size={15} style={{ display: "inline", marginRight: 6 }} aria-hidden="true" />
              Audit rows are immutable in SQL. Existing meeting and template behavior is preserved.
            </p>
          </section>
        )}
      </ResponsiveOverlay>

      {pendingMembership && (
        <SConfirmModal
          title={pendingMembership.action === "enroll" ? "Assign company role?" : "Revoke company membership?"}
          message={
            pendingMembership.action === "enroll"
              ? `Assign ${pendingMembership.email} as ${pendingMembership.role === "tenant_admin" ? "Company Super Admin" : "Company member"}? The account must already be verified and globally role-assigned; no subscription or meeting access is activated.`
              : `Revoke ${pendingMembership.label}'s company membership? Their tenant administrative access will be removed; this action is audited in SQL.`
          }
          confirmLabel={pendingMembership.action === "enroll" ? "Assign account" : "Revoke membership"}
          danger={pendingMembership.action === "revoke"}
          onClose={() => {
            if (!companyWorking) setPendingMembership(null);
          }}
          onConfirm={() => void saveCompanyMembership()}
        />
      )}

      {invitationConfirmation && (
        <SConfirmModal
          title={
            invitationConfirmation.action === "queue"
              ? "Link pending invitation to company?"
              : "Cancel pending company invitation?"
          }
          message={
            invitationConfirmation.action === "queue"
              ? `After ${invitationConfirmation.email} verifies their invitation and activates their Convay account, SQL will grant the selected company membership. No paid workspace or meeting access will activate.`
              : `Cancel the pending company membership for ${invitationConfirmation.email}? This will not cancel their independent Convay user invitation.`
          }
          confirmLabel={invitationConfirmation.action === "queue" ? "Link invitation" : "Cancel assignment"}
          danger={invitationConfirmation.action === "cancel"}
          onClose={() => {
            if (!invitationWorking) setInvitationConfirmation(null);
          }}
          onConfirm={() => void commitCompanyInvitation()}
        />
      )}

      {confirmProvision && (
        <SConfirmModal
          title="Create a provisioning company?"
          message={`Register "${confirmProvision.name}" in the SQL company directory? This will not activate a subscription, meetings or workspace access.`}
          confirmLabel="Create provisioning record"
          onClose={() => {
            if (!companyWorking) setConfirmProvision(null);
          }}
          onConfirm={() => void provisionCompany()}
        />
      )}
    </>
  );
}
