import React from "react";
import { ArrowUpDown, ChevronRight, Plus } from "lucide-react";
import { Button } from "../../../components/buttons/Button";
import { type TemplateBuilderStep } from "../templateEngine/templateSchema";
import { resolveTemplateIcon } from "./templateIcons";

export interface TemplateBuilderStepperProps {
  steps: TemplateBuilderStep[];
  activeStepIndex: number;
  editorMode: "create" | "edit" | "view";
  busy: boolean;
  onSelectStep: (index: number) => void;
  onOpenReorder: () => void;
  onOpenAddStep: () => void;
}

export function TemplateBuilderStepper({
  steps,
  activeStepIndex,
  editorMode,
  busy,
  onSelectStep,
  onOpenReorder,
  onOpenAddStep,
}: TemplateBuilderStepperProps) {
  return (
    <nav
      className="wiz-stepper wiz-stepper--scrollable"
      aria-label="Template steps"
    >
      <div className="tpl-builder__stepper-row">
        <ol className="wiz-stepper__rail tpl-builder__rail">
          {steps.length === 0 ? (
            <li style={{ fontSize: 12.5, color: "var(--color-text-secondary)", padding: "6px 2px" }}>
              No steps added yet
            </li>
          ) : (
            steps.map((step, idx) => {
              const isActive = idx === activeStepIndex;
              const StepIcon = resolveTemplateIcon(step.iconKey);
              const stepperLabel = step.shortTitle.trim() || step.title;
              return (
                <li key={step.id} className="wiz-stepper__item">
                  {idx > 0 && (
                    <span className="wiz-stepper__conn" aria-hidden="true">
                      <span className="wiz-stepper__conn-line" />
                      <ChevronRight size={10} strokeWidth={2.5} />
                      <span className="wiz-stepper__conn-line" />
                    </span>
                  )}
                  <button
                    type="button"
                    className={`wiz-stepper__card${isActive ? " wiz-stepper__card--active" : ""}`}
                    onClick={() => onSelectStep(idx)}
                    aria-current={isActive ? "step" : undefined}
                    aria-label={`Step ${idx + 1}: ${step.title}`}
                    title={step.title}
                  >
                    <span className="wiz-stepper__icon" aria-hidden="true">
                      <StepIcon size={13} strokeWidth={2} />
                    </span>
                    <span className="wiz-stepper__body">
                      <span className="wiz-stepper__step-num">Step {idx + 1}</span>
                      <span className="wiz-stepper__title">{stepperLabel}</span>
                    </span>
                  </button>
                </li>
              );
            })
          )}
        </ol>

        {editorMode !== "view" && (
          <div className="tpl-builder__stepper-actions">
            <Button
              variant="secondary"
              size="sm"
              leadingIcon={ArrowUpDown}
              disabled={steps.length < 2 || busy}
              onClick={onOpenReorder}
            >
              Reorder Steps
            </Button>
            <Button
              variant="primary"
              size="sm"
              leadingIcon={Plus}
              disabled={steps.length >= 20 || busy}
              onClick={onOpenAddStep}
            >
              Add Step
            </Button>
          </div>
        )}
      </div>
    </nav>
  );
}
