import React from "react";
import { RefreshCw } from "lucide-react";
import { AppModal } from "../../../components/modals/AppModal";
import { Button } from "../../../components/buttons/Button";
import { AppSearchField } from "../../../components/forms/AppSearchField";
import type { MeetingTemplateDirectoryEntry } from "../../../services/saas/meetingTemplateControl";

export interface StarterTemplatesModalProps {
  open: boolean;
  busy: boolean;
  templateSearch: string;
  onTemplateSearchChange: (value: string) => void;
  availableTemplates: readonly MeetingTemplateDirectoryEntry[];
  filteredTemplates: readonly MeetingTemplateDirectoryEntry[];
  templateScopeLabels?: Record<string, string>;
  templatesLoading: boolean;
  templatesError?: string;
  onRetryTemplates?: () => void;
  onClose: () => void;
  onApplyClassicStarter: () => void;
  onApplyExistingStarter: (tpl: MeetingTemplateDirectoryEntry) => void;
}

export function StarterTemplatesModal({
  open,
  busy,
  templateSearch,
  onTemplateSearchChange,
  availableTemplates,
  filteredTemplates,
  templateScopeLabels,
  templatesLoading,
  templatesError = "",
  onRetryTemplates,
  onClose,
  onApplyClassicStarter,
  onApplyExistingStarter,
}: StarterTemplatesModalProps) {
  return (
    <AppModal
      open={open}
      title="Starter Templates"
      size="md"
      layer="top"
      onClose={onClose}
      footer={
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", flexWrap: "wrap", gap: 8 }}>
          <span style={{ fontSize: 12, color: "var(--color-text-secondary)" }}>
            {templatesLoading
              ? "Loading authorized templates…"
              : templatesError && availableTemplates.length === 0
                ? "Unable to load authorized templates"
                : `${availableTemplates.length} authorized template${availableTemplates.length === 1 ? "" : "s"}`}
          </span>
          <Button variant="secondary" size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
      }
    >
      <div style={{ display: "grid", gap: 12, padding: 2 }}>
        <div className="tpl-builder__starter-item tpl-builder__starter-item--featured">
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 13.5, fontWeight: 600, color: "var(--color-text-primary)" }}>
              Standard 5-Step Board Workflow
            </div>
            <div style={{ fontSize: 12, color: "var(--color-text-secondary)", marginTop: 2 }}>
              Details, Participants, Agendas, Mode &amp; Quorum, and Review.
            </div>
          </div>
          <Button variant="primary" size="sm" disabled={busy} onClick={onApplyClassicStarter}>
            Board Meeting (5-Step Classic)
          </Button>
        </div>

        <AppSearchField
          label="Search authorized templates"
          placeholder="Search by template name, key, or workspace…"
          value={templateSearch}
          onChange={onTemplateSearchChange}
          size="standard"
        />

        {templatesError && (
          <div
            role="alert"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 10,
              padding: "10px 12px",
              borderRadius: "var(--radius-sm)",
              background: "var(--color-error-bg)",
              color: "var(--color-error)",
              border: "1px solid var(--color-error)",
              fontSize: 12.5,
            }}
          >
            <span>{templatesError}</span>
            {onRetryTemplates && (
              <Button
                variant="secondary"
                size="sm"
                leadingIcon={RefreshCw}
                disabled={templatesLoading}
                onClick={onRetryTemplates}
              >
                Retry
              </Button>
            )}
          </div>
        )}

        <div className="tpl-builder__starter-list">
          {templatesLoading && availableTemplates.length === 0 ? (
            <div style={{ padding: 20, textAlign: "center", fontSize: 13, color: "var(--color-text-secondary)" }}>
              Loading authorized templates…
            </div>
          ) : filteredTemplates.length === 0 ? (
            templatesError && availableTemplates.length === 0 ? null : (
              <div
                style={{
                  padding: 20,
                  textAlign: "center",
                  fontSize: 13,
                  color: "var(--color-text-secondary)",
                  border: "1px dashed var(--color-border)",
                  borderRadius: "var(--radius-sm)",
                }}
              >
                {availableTemplates.length === 0
                  ? "No saved templates available in your authorized scopes yet."
                  : "No authorized templates match your search."}
              </div>
            )
          ) : (
            filteredTemplates.map((tpl) => {
              const scopeKey = tpl.tenant_id ?? "__global__";
              const scopeLabel =
                templateScopeLabels?.[scopeKey] ??
                (tpl.tenant_id ? "Company Workspace" : "Global Starter");
              const verNum = tpl.published_revision ?? tpl.revision;
              const statusLabel = tpl.published_revision !== null ? `Published v${verNum}` : `Draft v${verNum}`;
              return (
                <div key={tpl.id} className="tpl-builder__starter-item">
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 600, color: "var(--color-text-primary)" }}>
                      {tpl.title}
                    </div>
                    <div style={{ fontSize: 12, color: "var(--color-text-secondary)", marginTop: 2 }}>
                      {scopeLabel} · {statusLabel}
                      {typeof tpl.step_count === "number" ? ` · ${tpl.step_count} step${tpl.step_count === 1 ? "" : "s"}` : ""}
                    </div>
                    {tpl.description && (
                      <div style={{ fontSize: 12, color: "var(--color-text-muted)", marginTop: 3 }}>
                        {tpl.description}
                      </div>
                    )}
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    aria-label={`Use template ${tpl.title}`}
                    onClick={() => onApplyExistingStarter(tpl)}
                  >
                    Use Template
                  </Button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </AppModal>
  );
}
