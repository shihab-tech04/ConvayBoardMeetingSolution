import React from "react";
import { ResponsiveOverlay } from "../../components/shared/ResponsiveOverlay";
import type { SubscriptionDirectory } from "../../services/saas/subscriptionQuotes";
import { useCompanyOnboarding } from "./hooks/useCompanyOnboarding";
import { CompaniesOnboardingTool } from "./components/CompaniesOnboardingTool";
import { PlatformUsageTool } from "./components/PlatformUsageTool";
import { MeetingTemplateMarketplace } from "./MeetingTemplateMarketplace";

export type PlatformToolMode = "companies" | "templates" | "usage" | null;

interface SubscriberPlatformToolsProps {
  mode: PlatformToolMode;
  directory: SubscriptionDirectory;
  onClose: () => void;
}

export function SubscriberPlatformTools({ mode, directory, onClose }: SubscriberPlatformToolsProps) {
  const onboarding = useCompanyOnboarding(mode === "companies");
  const drawerTitle =
    mode === "companies"
      ? "Companies & Onboarding"
      : mode === "templates"
        ? "Meeting Templates"
        : "Usage & Entitlements";

  return (
    <ResponsiveOverlay
      open={mode !== null}
      onClose={onClose}
      title={drawerTitle}
      desktopWidth="760px"
      closeLabel="Close panel"
      closeDisabled={mode === "companies" && onboarding.companyActionPending}
    >
      {mode === "companies" && (
        <CompaniesOnboardingTool onboarding={onboarding} directory={directory} />
      )}
      {mode === "templates" && <MeetingTemplateMarketplace />}
      {mode === "usage" && <PlatformUsageTool directory={directory} />}
    </ResponsiveOverlay>
  );
}
