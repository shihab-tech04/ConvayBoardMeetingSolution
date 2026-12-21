import type { BmsUser } from "../../../data/bmsUsers";
import type { AgendaUiLocale } from "./agendaLocalization";
import type { AgendaGovernanceBodyOption } from "./agendaStudioTypes";

export interface GovernanceSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

/** Sentinel option value representing a legacy committee label with no stable governance_body_id. */
export const LEGACY_UNLINKED_BODY_VALUE = "__legacy_unlinked_body__";

function shortIdSuffix(id: string): string {
  const trimmed = id.trim();
  if (!trimmed) return "";
  return trimmed.length > 8 ? trimmed.slice(-6) : trimmed;
}

/**
 * Formats a non-PII organizational discriminator for people sharing the same display name.
 * Avoids exposing email/phone when org metadata (employee_id, designation/position, role) is available.
 */
function userDisambiguator(user: BmsUser): string {
  const parts: string[] = [];
  if (user.employee_id?.trim()) parts.push(user.employee_id.trim());
  const roleLabel = user.designation?.trim() || user.position?.trim() || user.role?.trim() || "";
  if (roleLabel) parts.push(roleLabel);
  if (parts.length === 0 && user.id?.trim()) parts.push(`#${shortIdSuffix(user.id)}`);
  return parts.join(" · ");
}

/**
 * Builds stable user-ID keyed options for Owner and Presenter dropdowns.
 * Disambiguates duplicate names using permitted org metadata and preserves unavailable/inactive IDs visibly.
 */
export function buildUserSelectOptions(
  activeUsers: readonly BmsUser[],
  currentUserId: string,
  placeholderLabel: string,
  locale: AgendaUiLocale,
): { options: GovernanceSelectOption[]; isCurrentUnavailable: boolean } {
  const nameCounts = new Map<string, number>();
  for (const user of activeUsers) {
    const key = (user.name ?? "").trim().toLowerCase();
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }

  const labelSeen = new Map<string, number>();
  const baseLabels = activeUsers.map((user) => {
    const name = (user.name ?? "").trim() || user.id;
    const isDupName = (nameCounts.get(name.toLowerCase()) ?? 0) > 1;
    const label = isDupName ? `${name} (${userDisambiguator(user)})` : name;
    labelSeen.set(label, (labelSeen.get(label) ?? 0) + 1);
    return { user, label };
  });

  const options: GovernanceSelectOption[] = [{ value: "", label: placeholderLabel }];
  for (const { user, label } of baseLabels) {
    const finalLabel =
      (labelSeen.get(label) ?? 0) > 1 ? `${label} [#${shortIdSuffix(user.id)}]` : label;
    options.push({ value: user.id, label: finalLabel });
  }

  const trimmedCurrent = (currentUserId ?? "").trim();
  const isCurrentUnavailable =
    trimmedCurrent.length > 0 && !activeUsers.some((u) => u.id === trimmedCurrent);
  if (isCurrentUnavailable) {
    options.push({
      value: trimmedCurrent,
      label:
        locale === "bn"
          ? `${trimmedCurrent} (অনুপলব্ধ / নিষ্ক্রিয় — পুনরায় নির্বাচন করুন)`
          : `${trimmedCurrent} (Unavailable / inactive — reselect)`,
      disabled: true,
    });
  }

  return { options, isCurrentUnavailable };
}

export type GovernanceBodySelectionStatus =
  | "empty"
  | "valid"
  | "stale_id"
  | "legacy_unlinked";

/**
 * Builds stable governance_body_id keyed options.
 * Preserves duplicate labels distinctly and surfaces stale IDs or legacy unlinked labels without silent replacement.
 */
export function buildGovernanceBodySelectOptions(
  bodyCatalog: readonly AgendaGovernanceBodyOption[],
  currentBodyId: string,
  currentCommitteeLabel: string,
  placeholderLabel: string,
  locale: AgendaUiLocale,
): {
  options: GovernanceSelectOption[];
  selectedValue: string;
  status: GovernanceBodySelectionStatus;
  hasStableIds: boolean;
} {
  const hasStableIds = bodyCatalog.some((b) => Boolean(b.id?.trim()));
  const options: GovernanceSelectOption[] = [{ value: "", label: placeholderLabel }];

  const nameCounts = new Map<string, number>();
  for (const body of bodyCatalog) {
    const key = (body.name ?? "").trim().toLowerCase();
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }

  if (hasStableIds) {
    for (const body of bodyCatalog) {
      const id = body.id?.trim() ?? "";
      const name = (body.name ?? "").trim() || id;
      const isDup = (nameCounts.get(name.toLowerCase()) ?? 0) > 1;
      options.push({
        value: id || name,
        label: isDup && id ? `${name} (#${shortIdSuffix(id)})` : name,
      });
    }

    const trimmedId = (currentBodyId ?? "").trim();
    const trimmedLabel = (currentCommitteeLabel ?? "").trim();
    if (trimmedId) {
      if (bodyCatalog.some((b) => b.id.trim() === trimmedId)) {
        return { options, selectedValue: trimmedId, status: "valid", hasStableIds };
      }
      options.push({
        value: trimmedId,
        label:
          locale === "bn"
            ? `${trimmedLabel || trimmedId} (অনুপলব্ধ / নিষ্ক্রিয় — পুনরায় নির্বাচন করুন)`
            : `${trimmedLabel || trimmedId} (Unavailable / inactive — reselect)`,
        disabled: true,
      });
      return { options, selectedValue: trimmedId, status: "stale_id", hasStableIds };
    }
    if (trimmedLabel) {
      options.push({
        value: LEGACY_UNLINKED_BODY_VALUE,
        label:
          locale === "bn"
            ? `${trimmedLabel} (লিগ্যাসি লেবেল — পুনরায় নির্বাচন করুন)`
            : `${trimmedLabel} (Legacy label — reselect)`,
        disabled: true,
      });
      return {
        options,
        selectedValue: LEGACY_UNLINKED_BODY_VALUE,
        status: "legacy_unlinked",
        hasStableIds,
      };
    }
    return { options, selectedValue: "", status: "empty", hasStableIds };
  }

  // Fallback when caller supplied only legacy name-only options (no stable IDs)
  const seenNames = new Set<string>();
  for (const body of bodyCatalog) {
    const name = (body.name ?? "").trim();
    if (!name || seenNames.has(name)) continue;
    seenNames.add(name);
    options.push({ value: name, label: name });
  }
  const trimmedLabel = (currentCommitteeLabel ?? "").trim();
  if (trimmedLabel && !seenNames.has(trimmedLabel)) {
    options.push({
      value: trimmedLabel,
      label:
        locale === "bn"
          ? `${trimmedLabel} (অনুপলব্ধ — পুনরায় নির্বাচন করুন)`
          : `${trimmedLabel} (Unavailable — reselect)`,
      disabled: true,
    });
    return { options, selectedValue: trimmedLabel, status: "stale_id", hasStableIds: false };
  }
  return {
    options,
    selectedValue: trimmedLabel,
    status: trimmedLabel ? "valid" : "empty",
    hasStableIds: false,
  };
}

/**
 * Current hosted SQL `studio_recipient_eligible` policy allows Public and Internal agendas only.
 * Confidential, Strictly Confidential, and legacy Restricted require policy/backend updates before progression.
 */
export function isHostedRecipientEligibleClassification(confidentiality?: string | null): boolean {
  const norm = (confidentiality ?? "").trim().toLowerCase();
  return norm === "" || norm === "public" || norm === "internal";
}
