import React from "react";
/**
 * Notification administration pages:
 *  - NotificationRulesPage
 *  - MessageTemplatesPage
 *  - DeliveryLogsPage
 */
import { CommunicationTemplateManager } from "./CommunicationTemplateManager";
import { NotificationRuleManager } from "./NotificationRuleManager";
import { NotificationDeliveryPage } from "./NotificationDeliveryPage";

export function NotificationRulesPage() {
  return <NotificationRuleManager />;
}

export function MessageTemplatesPage() {
  return <CommunicationTemplateManager surface="notifications" />;
}

export function DeliveryLogsPage() {
  return <NotificationDeliveryPage />;
}
