import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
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
} from "../../../services/saas/companyDirectory";

export type PendingCompanyMembership =
  | { action: "enroll"; tenantId: string; email: string; role: CompanyMembershipRole; requestId: string }
  | { action: "revoke"; tenantId: string; userId: string; label: string; requestId: string };

export type PendingCompanyInvitationAction = {
  action: "queue" | "cancel";
  tenantId: string;
  email: string;
  role: CompanyMembershipRole;
  requestId: string;
};

export function useCompanyOnboarding(active: boolean) {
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
  const [invitationEmail, setInvitationEmail] = useState("");
  const [invitationRole, setInvitationRole] = useState<CompanyMembershipRole>("member");
  const [invitationRequestId, setInvitationRequestId] = useState(() => crypto.randomUUID());
  const [invitationLoading, setInvitationLoading] = useState(false);
  const [invitationWorking, setInvitationWorking] = useState(false);
  const [invitationError, setInvitationError] = useState("");
  const [invitationConfirmation, setInvitationConfirmation] = useState<PendingCompanyInvitationAction | null>(null);

  const companyLoading = companyDirectoryLoading || companyProfileLoading;
  const companyActionPending =
    companyWorking || invitationWorking || !!pendingMembership || !!invitationConfirmation || !!confirmProvision;
  const companyInvites =
    companyInviteReadback && companyInviteReadback.tenantId === selectedCompanyId
      ? companyInviteReadback.invites
      : null;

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
    if (!active) {
      setCompanyDirectoryLoading(false);
      return;
    }
    let mounted = true;
    setCompanyDirectoryLoading(true);
    setCompanyDirectoryError("");
    void listCompanies()
      .then((value) => {
        if (mounted) setCompanies(value);
      })
      .catch((reason) => {
        if (mounted) {
          setCompanyDirectoryError(reason instanceof Error ? reason.message : "Unable to load companies");
        }
      })
      .finally(() => {
        if (mounted) setCompanyDirectoryLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [active, companyDirectoryRevision]);

  useEffect(() => {
    if (!active || !selectedCompanyId) {
      setCompanyProfile(null);
      setCompanyProfileLoading(false);
      return;
    }
    let mounted = true;
    setCompanyProfileLoading(true);
    setCompanyError("");
    void readCompany(selectedCompanyId)
      .then((value) => {
        if (mounted) setCompanyProfile(value);
      })
      .catch((reason) => {
        if (mounted) {
          setCompanyProfile(null);
          setCompanyError(reason instanceof Error ? reason.message : "Unable to verify company details");
        }
      })
      .finally(() => {
        if (mounted) setCompanyProfileLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [active, selectedCompanyId]);

  useEffect(() => {
    let mounted = true;
    setCompanyInviteReadback(null);
    setInvitationError("");
    if (!active || !selectedCompanyId) {
      setInvitationLoading(false);
      return () => {
        mounted = false;
      };
    }
    const tenantId = selectedCompanyId;
    setInvitationLoading(true);
    void listPendingCompanyInvitations(tenantId)
      .then((records) => {
        if (mounted) setCompanyInviteReadback({ tenantId, invites: records });
      })
      .catch((reason) => {
        if (mounted) {
          setInvitationError(reason instanceof Error ? reason.message : "Unable to load pending company invitations");
        }
      })
      .finally(() => {
        if (mounted) setInvitationLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [active, selectedCompanyId]);

  const commitCompanyInvitation = async () => {
    const action = invitationConfirmation;
    if (!action || companyMutationInFlight.current || invitationWorking || invitationLoading || companyWorking || companyLoading) {
      return;
    }
    if (!active || action.tenantId !== selectedCompanyId) {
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
          ? await queuePendingCompanyInvitation(action.tenantId, action.email, action.role, action.requestId)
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
          ? "Pending invitation linked to company"
          : "Pending company invitation cancelled",
      );
    } catch (reason) {
      setInvitationError(reason instanceof Error ? reason.message : "Company invitation could not be confirmed");
    } finally {
      companyMutationInFlight.current = false;
      setInvitationWorking(false);
    }
  };

  const saveCompanyMembership = async () => {
    const pending = pendingMembership;
    if (!pending || companyMutationInFlight.current || companyWorking || companyLoading || invitationWorking) {
      return;
    }
    if (!active || pending.tenantId !== selectedCompanyId) {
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
          ? await enrollVerifiedCompanyMember(pending.tenantId, pending.email, pending.role, pending.requestId)
          : await revokeCompanyMember(pending.tenantId, pending.userId, pending.requestId);
      setCompanyProfile(result.profile);
      if (pending.action === "enroll") {
        setMemberEmail("");
        setMemberRole("member");
        setMemberRequestId(crypto.randomUUID());
      }
      toast.success(pending.action === "enroll" ? "Company membership assigned" : "Company membership revoked");
      setPendingMembership(null);
      reloadCompanyDirectory();
    } catch (reason) {
      setCompanyError(reason instanceof Error ? reason.message : "Unable to update company membership");
    } finally {
      companyMutationInFlight.current = false;
      setCompanyWorking(false);
    }
  };

  const provisionCompany = async () => {
    const action = confirmProvision;
    if (!action || !active || companyMutationInFlight.current || companyWorking || companyLoading || invitationWorking) {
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
      toast.success("Company provisioning record created");
      reloadCompanyDirectory();
    } catch (reason) {
      setCompanyError(reason instanceof Error ? reason.message : "Unable to create provisioning company");
    } finally {
      companyMutationInFlight.current = false;
      setCompanyWorking(false);
      setConfirmProvision(null);
    }
  };

  return {
    companies, companyProfile, selectedCompanyId, companyName, setCompanyName,
    companyRequestId, setCompanyRequestId, companyError, setCompanyError,
    companyLoading, companyDirectoryError, companyWorking, companyActionPending,
    confirmProvision, setConfirmProvision,
    memberEmail, setMemberEmail, memberRole, setMemberRole, memberRequestId, setMemberRequestId,
    pendingMembership, setPendingMembership,
    companyInvites, invitationEmail, setInvitationEmail, invitationRole, setInvitationRole,
    invitationRequestId, setInvitationRequestId, invitationLoading, invitationWorking,
    invitationError, setInvitationError, invitationConfirmation, setInvitationConfirmation,
    reloadCompanyDirectory, selectCompany, commitCompanyInvitation, saveCompanyMembership, provisionCompany,
  };
}
