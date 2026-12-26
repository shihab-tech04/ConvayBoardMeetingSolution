import React from "react";
import { SecondaryButton } from "../../../components/buttons/SecondaryButton";
import {
  EntryForm,
  type EntryFormValue,
  type FormField,
  type SectionDef,
} from "../../../components/forms/EntryForm";
import {
  PHASE_LABELS,
  collectStepFields,
  type TemplateBuilderStep,
} from "../../meetings/templateEngine/templateSchema";
import { resolveTemplateIcon } from "../../meetings/template-builder/templateIcons";

export interface WizardAllStepsPreviewProps {
  steps: TemplateBuilderStep[];
  templateId?: string;
  stepValues: Record<string, EntryFormValue>;
  formFields: FormField[];
  formSections: SectionDef[];
  showConditionalInPreview: boolean;
  currentTenant: string | null;
  currentActorId: string;
  onClose: () => void;
  onInspectStep: (stepIdx: number) => void;
  renderCustomContentForStep: (
    step: TemplateBuilderStep,
  ) =>
    | ((
        values: Record<string, EntryFormValue>,
        onValuesChange: (patch: Record<string, EntryFormValue>) => void,
      ) => React.ReactNode)
    | undefined;
}

export function WizardAllStepsPreview({
  steps,
  templateId,
  stepValues,
  formFields,
  formSections,
  showConditionalInPreview,
  currentTenant,
  currentActorId,
  onClose,
  onInspectStep,
  renderCustomContentForStep,
}: WizardAllStepsPreviewProps) {
  return (
    <div
      aria-label="Template full structure preview"
      style={{ display: "grid", gap: 18 }}
    >
      {steps.map((step, stepIdx) => {
        const StepIcon = resolveTemplateIcon(step.iconKey);
        const stepFieldTotal = collectStepFields(step).length;
        return (
          <section
            key={step.id}
            aria-label={`Preview Step ${stepIdx + 1}: ${step.title}`}
            style={{
              border: "1px solid var(--border)",
              borderRadius: 12,
              background: "var(--surface)",
              overflow: "hidden",
            }}
          >
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                padding: "12px 16px",
                borderBottom: "1px solid var(--border)",
                background: "var(--background)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flex: "1 1 200px" }}>
                <span className="wiz-stepper__icon" aria-hidden="true">
                  <StepIcon size={14} strokeWidth={2} />
                </span>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 600, color: "var(--foreground)" }}>
                    Step {stepIdx + 1} of {steps.length}: {step.title}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>
                    {PHASE_LABELS[step.phase]} · {step.sections.length} section{step.sections.length === 1 ? "" : "s"} · {stepFieldTotal} field{stepFieldTotal === 1 ? "" : "s"}
                    {step.description ? ` · ${step.description}` : ""}
                  </div>
                </div>
              </div>
              <SecondaryButton
                type="button"
                onClick={() => onInspectStep(stepIdx)}
              >
                Inspect Step {stepIdx + 1}
              </SecondaryButton>
            </div>
            <div style={{ padding: "clamp(12px, 2.5vw, 16px)" }}>
              <EntryForm
                key={`preview-all-${templateId ?? "draft"}-${step.id}`}
                formId={`preview-all-step-${stepIdx}`}
                onClose={onClose}
                closeOnSubmit={false}
                readOnly
                forceShowConditionalFields={showConditionalInPreview}
                initialValues={stepValues}
                fields={formFields}
                sections={formSections}
                visibleStep={stepIdx}
                isFirstStep={stepIdx === 0}
                isLastStep={stepIdx >= steps.length - 1}
                tenantId={currentTenant}
                actorUserId={currentActorId || null}
                customStepRenderer={renderCustomContentForStep(step)}
              />
            </div>
          </section>
        );
      })}
    </div>
  );
}
