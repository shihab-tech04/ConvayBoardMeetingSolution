import React from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  FolderPlus,
  Layers,
  Pencil,
  Plus,
  Settings2,
  Trash2,
} from "lucide-react";
import { Button } from "../../../components/buttons/Button";
import { IconButton } from "../../../components/buttons/IconButton";
import { AppTextField } from "../../../components/forms/AppTextField";
import {
  PHASE_LABELS,
  type TemplateBuilderField,
  type TemplateFieldWidget,
  type TemplateBuilderSection,
  type TemplateBuilderStep,
} from "../templateEngine/templateSchema";
import { resolveTemplateIcon } from "./templateIcons";

export interface TemplateStepEditorProps {
  stepCount: number;
  activeStep: TemplateBuilderStep | undefined;
  activeStepIndex: number;
  editorMode: "create" | "edit" | "view";
  isReadOnly: boolean;
  stepOptionsOpen: boolean;
  componentDescriptions: Record<string, string>;
  widgetLabels: Record<TemplateFieldWidget, string>;
  onToggleStepOptions: () => void;
  onUpdateActiveStepMeta: (patch: Partial<TemplateBuilderStep>) => void;
  onRemoveActiveStep: () => void;
  onMoveSection: (secIdx: number, delta: -1 | 1) => void;
  onEditSection: (stepId: string, section: TemplateBuilderSection) => void;
  onCreateSection: (stepId: string) => void;
  onRemoveSection: (sectionId: string) => void;
  onMoveField: (sectionId: string, fieldIdx: number, delta: -1 | 1) => void;
  onEditField: (stepId: string, sectionId: string, field: TemplateBuilderField) => void;
  onCreateField: (stepId: string, sectionId: string) => void;
  onRemoveField: (sectionId: string, fieldId: string) => void;
}

export function TemplateStepEditor({
  stepCount,
  activeStep,
  activeStepIndex,
  editorMode,
  isReadOnly,
  stepOptionsOpen,
  componentDescriptions,
  widgetLabels,
  onToggleStepOptions,
  onUpdateActiveStepMeta,
  onRemoveActiveStep,
  onMoveSection,
  onEditSection,
  onCreateSection,
  onRemoveSection,
  onMoveField,
  onEditField,
  onCreateField,
  onRemoveField,
}: TemplateStepEditorProps) {
  if (stepCount === 0) {
    return (
      <div className="tpl-builder__empty">
        <Layers size={28} style={{ color: "var(--color-primary)" }} aria-hidden="true" />
        <div style={{ fontSize: 15.5, fontWeight: 600, color: "var(--color-text-primary)" }}>
          Start Building Your Meeting Template
        </div>
        <p style={{ margin: 0, maxWidth: 480, fontSize: 13, color: "var(--color-text-secondary)", lineHeight: 1.55 }}>
          Use <strong>Add Step</strong> above or pick a starter from <strong>Templates</strong>.
        </p>
      </div>
    );
  }

  if (!activeStep) return null;

  return (
    <div className="wiz-form-body">
      <div className="tpl-builder__step-bar">
        <div className="tpl-builder__step-title-wrap">
          <AppTextField
            id={`builder-step-title-${activeStep.id}`}
            label={`Step ${activeStepIndex + 1} Title`}
            required
            value={activeStep.title}
            disabled={isReadOnly}
            onChange={(v) =>
              onUpdateActiveStepMeta({
                title: v,
                ...(activeStep.shortTitle === activeStep.title || !activeStep.shortTitle
                  ? { shortTitle: v }
                  : {}),
              })
            }
          />
        </div>

        <div className="tpl-builder__step-actions">
          <Button
            variant={stepOptionsOpen ? "secondary" : "ghost"}
            size="sm"
            leadingIcon={Settings2}
            aria-expanded={stepOptionsOpen}
            onClick={onToggleStepOptions}
          >
            Step Options
          </Button>
          {editorMode !== "view" && (
            <Button
              variant="ghost"
              size="sm"
              leadingIcon={Trash2}
              onClick={onRemoveActiveStep}
            >
              Remove Step
            </Button>
          )}
        </div>
      </div>

      {stepOptionsOpen && (
        <div className="tpl-builder__step-options" role="region" aria-label="Step advanced options">
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <span className="tpl-builder__panel-title">Step Metadata</span>
            <span className="tpl-builder__panel-meta">
              {activeStep.catalogId} · {PHASE_LABELS[activeStep.phase]}
              {activeStep.capabilityStatus === "partial" ? " · Planning metadata" : ""}
            </span>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))", gap: 12 }}>
            <AppTextField
              id={`builder-step-short-${activeStep.id}`}
              label="Short Stepper Label"
              helper="Shown in the step bar"
              value={activeStep.shortTitle}
              disabled={isReadOnly}
              onChange={(v) => onUpdateActiveStepMeta({ shortTitle: v })}
            />
            <AppTextField
              id={`builder-step-desc-${activeStep.id}`}
              label="Step Description"
              value={activeStep.description}
              disabled={isReadOnly}
              onChange={(v) => onUpdateActiveStepMeta({ description: v })}
            />
          </div>
        </div>
      )}

      {componentDescriptions[activeStep.componentId] && (
        <div
          style={{
            border: "1px solid var(--color-border)",
            borderRadius: "var(--radius-sm)",
            padding: "10px 14px",
            background: "var(--color-primary-alpha-6)",
            display: "flex",
            alignItems: "center",
            gap: 10,
            fontSize: 13,
            color: "var(--color-text-primary)",
          }}
        >
          <CheckCircle2 size={16} style={{ color: "var(--color-primary)", flexShrink: 0 }} aria-hidden="true" />
          <span>{componentDescriptions[activeStep.componentId]}</span>
        </div>
      )}

      {activeStep.sections.map((section, secIdx) => {
        const SectionIcon = resolveTemplateIcon(section.iconKey);
        return (
          <div key={section.id} className="wiz-section">
            <div className="wiz-section__header" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flex: "1 1 180px" }}>
                <span className="wiz-section__icon" aria-hidden="true">
                  <SectionIcon size={14} strokeWidth={2} />
                </span>
                <div style={{ minWidth: 0 }}>
                  <div className="wiz-section__title">{section.title}</div>
                  {section.description && <div className="wiz-section__desc">{section.description}</div>}
                </div>
              </div>
              {editorMode !== "view" && (
                <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                  <IconButton
                    icon={ArrowUp}
                    variant="ghost"
                    size="xs"
                    label={`Move section ${section.title} up`}
                    disabled={secIdx === 0}
                    onClick={() => onMoveSection(secIdx, -1)}
                  />
                  <IconButton
                    icon={ArrowDown}
                    variant="ghost"
                    size="xs"
                    label={`Move section ${section.title} down`}
                    disabled={secIdx === activeStep.sections.length - 1}
                    onClick={() => onMoveSection(secIdx, 1)}
                  />
                  <Button
                    variant="ghost"
                    size="xs"
                    leadingIcon={Pencil}
                    onClick={() => onEditSection(activeStep.id, section)}
                  >
                    Edit
                  </Button>
                  {activeStep.sections.length > 0 && (
                    <IconButton
                      icon={Trash2}
                      variant="ghost"
                      size="xs"
                      label={`Remove section ${section.title}`}
                      disabled={section.fields.some((f) => f.locked)}
                      onClick={() => onRemoveSection(section.id)}
                    />
                  )}
                </div>
              )}
            </div>

            <div className="wiz-section__body">
              {section.fields.length === 0 ? (
                <div style={{ padding: "12px", borderRadius: "var(--radius-sm)", border: "1px dashed var(--color-border)", color: "var(--color-text-secondary)", fontSize: 12.5 }}>
                  No form fields in this section yet.
                </div>
              ) : (
                <div className="entry-form__grid">
                  {section.fields.map((field, fIdx) => (
                    <div
                      key={field.id}
                      className={`tpl-builder__field-card ${field.width === "full" ? "entry-form__field--span" : "entry-form__field"}`}
                    >
                      <div className="tpl-builder__field-info">
                        <div className="tpl-builder__field-label">
                          {field.label}
                          {field.required && <span style={{ color: "var(--color-error)" }}> *</span>}
                        </div>
                        <div className="tpl-builder__field-meta">
                          {widgetLabels[field.uiType] ?? field.uiType}
                          {field.helper ? ` · ${field.helper}` : ""}
                        </div>
                      </div>

                      {editorMode !== "view" && (
                        <div className="tpl-builder__field-actions">
                          <IconButton
                            icon={ArrowLeft}
                            variant="ghost"
                            size="xs"
                            label={`Move ${field.label} earlier`}
                            disabled={fIdx === 0}
                            onClick={() => onMoveField(section.id, fIdx, -1)}
                          />
                          <IconButton
                            icon={ArrowRight}
                            variant="ghost"
                            size="xs"
                            label={`Move ${field.label} later`}
                            disabled={fIdx === section.fields.length - 1}
                            onClick={() => onMoveField(section.id, fIdx, 1)}
                          />
                          <IconButton
                            icon={Pencil}
                            variant="ghost"
                            size="xs"
                            label={`Edit field ${field.label}`}
                            onClick={() => onEditField(activeStep.id, section.id, field)}
                          />
                          <IconButton
                            icon={Trash2}
                            variant="ghost"
                            size="xs"
                            label={`Remove field ${field.label}`}
                            disabled={Boolean(field.locked)}
                            onClick={() => onRemoveField(section.id, field.id)}
                          />
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {editorMode !== "view" && (
                <div>
                  <Button
                    variant="secondary"
                    size="sm"
                    leadingIcon={Plus}
                    onClick={() => onCreateField(activeStep.id, section.id)}
                  >
                    Add Field
                  </Button>
                </div>
              )}
            </div>
          </div>
        );
      })}

      {editorMode !== "view" && (
        <div>
          <Button
            variant="secondary"
            size="sm"
            leadingIcon={FolderPlus}
            onClick={() => onCreateSection(activeStep.id)}
          >
            Add Section
          </Button>
        </div>
      )}
    </div>
  );
}
