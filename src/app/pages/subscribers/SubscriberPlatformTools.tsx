import { ResponsiveOverlay } from "../../components/shared/ResponsiveOverlay";
import type { SubscriptionDirectory } from "../../services/saas/subscriptionQuotes";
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
    >
      {mode === "companies" && (
        <CompaniesOnboardingTool active={mode === "companies"} directory={directory} />
      )}
      {mode === "templates" && <MeetingTemplateMarketplace />}
      {mode === "usage" && <PlatformUsageTool directory={directory} />}
    </ResponsiveOverlay>
  );
}
