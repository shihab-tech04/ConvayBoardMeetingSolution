import React from "react";
import { Button } from "../../../components/buttons/Button";
import { AppSelectField } from "../../../components/forms/AppSelectField";
import { AppTextField } from "../../../components/forms/AppTextField";
import type { MeetingTemplateVersion } from "../../../services/saas/meetingTemplateControl";

export interface TemplateBuilderAdvancedPanelProps {
  statusSummary: string;
  sourceTemplateId: string | null;
  sourceTemplateRevision: number | null;
  stepCount: number;
  templateKey: string;
  description: string;
  scopeValue: string;
  scopeOptions: Array<{ value: string; label: string }>;
  activeVersion: MeetingTemplateVersion | null;
  isReadOnly: boolean;
  busy: boolean;
  selectedRevision: string;
  loadingRevision: boolean;
  onTemplateKeyChange: (value: string) => void;
  onDescriptionChange: (value: string) => void;
  onScopeChange: (value: string) => void;
  onSelectedRevisionChange: (value: string) => void;
  onLoadRevision: () => void;
}

export function TemplateBuilderAdvancedPanel({
  statusSummary,
  sourceTemplateId,
  sourceTemplateRevision,
  stepCount,
  templateKey,
  description,
  scopeValue,
  scopeOptions,
  activeVersion,
  isReadOnly,
  busy,
  selectedRevision,
  loadingRevision,
  onTemplateKeyChange,
  onDescriptionChange,
  onScopeChange,
  onSelectedRevisionChange,
  onLoadRevision,
}: TemplateBuilderAdvancedPanelProps) {
  return (
    <div className="tpl-builder__panel" role="region" aria-label="Advanced template configuration">
      <div className="tpl-builder__panel-head">
        <span className="tpl-builder__panel-title">Advanced Configuration</span>
        <span className="tpl-builder__panel-meta">
          {statusSummary}
          {sourceTemplateId && sourceTemplateRevision !== null
            ? ` · Source starter v${sourceTemplateRevision}`
            : ""}
          {` · ${stepCount} step${stepCount === 1 ? "" : "s"}`}
        </span>
      </div>
      <div className="tpl-builder__advanced-grid">
        <AppTextField
          id="v3-template-key"
          label="Template Key"
          required
          placeholder="e.g. board_meeting"
          helper={activeVersion ? "Immutable after creation" : "Lowercase SQL identifier"}
          value={templateKey}
          disabled={isReadOnly || Boolean(activeVersion)}
          onChange={onTemplateKeyChange}
        />
        {scopeOptions.length > 1 && (
          <AppSelectField
            id="v3-template-scope"
            label="Owner Scope"
            value={scopeValue}
            disabled={isReadOnly || Boolean(activeVersion)}
            onChange={onScopeChange}
            options={scopeOptions}
          />
        )}
        <AppTextField
          id="v3-template-description"
          label="Description"
          placeholder="When to use this template"
          value={description}
          disabled={isReadOnly}
          onChange={onDescriptionChange}
        />
      </div>
      {activeVersion && activeVersion.current_revision >= 1 && (
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", gap: 10 }}>
          <div style={{ minWidth: 200, flex: "0 1 280px" }}>
            <AppSelectField
              id="v3-template-revision-history"
              label="Revision History"
              value={selectedRevision || String(activeVersion.revision)}
              disabled={busy || loadingRevision}
              onChange={onSelectedRevisionChange}
              options={Array.from({ length: activeVersion.current_revision }, (_, i) => {
                const revNum = activeVersion.current_revision - i;
                const tags: string[] = [];
                if (revNum === activeVersion.published_revision) tags.push("Live");
                if (revNum === activeVersion.current_revision) tags.push("Latest");
                return {
                  value: String(revNum),
                  label: tags.length > 0 ? `v${revNum} (${tags.join(", ")})` : `v${revNum}`,
                };
              })}
            />
          </div>
          <Button
            variant="secondary"
            size="sm"
            disabled={busy || loadingRevision}
            loading={loadingRevision}
            onClick={onLoadRevision}
          >
            Load Revision
          </Button>
        </div>
      )}
    </div>
  );
}
