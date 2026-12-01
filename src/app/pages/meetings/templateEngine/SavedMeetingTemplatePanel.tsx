import React from "react";
import { SafeText } from "../../../components/shared/SafeText";
import { CustomLifecycleAnswers } from "./CustomLifecycleAnswers";
import { isCustomLifecycleStep } from "./phaseAnswerFields";
import { PHASE_LABELS, type StepPhaseId, type TemplateBuilderStep } from "./templateSchema";
import { projectSavedMeetingTemplate, selectSavedTemplateSteps, savedTemplateValue, type SavedMeetingTemplateRecord } from "./savedMeetingTemplate";

/** Saved readback is not a completion receipt. Optional actions enter existing native controls. */
export function SavedMeetingTemplatePanel({ meeting, phases, renderAction, actorId, readOnly }: { meeting: SavedMeetingTemplateRecord; phases: readonly StepPhaseId[]; renderAction?: (step: TemplateBuilderStep) => React.ReactNode; actorId?: string; readOnly?: boolean }) {
  const projection = projectSavedMeetingTemplate(meeting);
  if (projection.status === "legacy") return null;
  if (projection.status === "invalid") return (
    <div role="alert" className="detail-section">
      <h3 className="detail-section__head detail-section__head--static">Saved Meeting Template</h3>
      <p>Saved template data could not be verified. Refresh the meeting record before relying on this configuration.</p>
    </div>
  );
  const steps = selectSavedTemplateSteps(projection, phases);
  return (
    <section aria-label="Saved Meeting Template" className="detail-section">
      <h3 className="detail-section__head detail-section__head--static">Saved Meeting Template</h3>
      <p className="text-sm font-medium break-words"><SafeText value={projection.title} mode="break" /> · Version {projection.revision}</p>
      <p className="text-xs mb-3">Saved configuration and field values from the meeting record. These are not proof of completed live or post-meeting actions.</p>
      {steps.length === 0 ? <p>No steps configured for this phase.</p> : steps.map(({ step, position, sections }) => (
        <section key={step.id} className="detail-section">
          <h4 className="detail-section__head detail-section__head--static">
            {position}. <SafeText value={step.title} mode="break" />
          </h4>
          <p className="text-xs mb-2">{PHASE_LABELS[step.phase]}</p>
          {actorId && isCustomLifecycleStep(step) ? <CustomLifecycleAnswers key={JSON.stringify([actorId,meeting.id,meeting.meeting_id,meeting.template_id,meeting.template_revision,step.id])} meeting={meeting} step={step} actorId={actorId} readOnly={readOnly}/> : sections.map(section => (
            <div key={section.id} className="mb-3">
              <h5 className="text-sm font-medium mb-2"><SafeText value={section.title} mode="break" /></h5>
              <div className="drawer-field-grid">
                {section.fields.map(field => (
                  <div key={field.id} className={`drawer-field${field.width === "full" ? " drawer-field--wide" : ""}`}>
                    <span className="drawer-field__label"><SafeText value={field.label} mode="break" /></span>
                    <div className="drawer-field__value"><SafeText value={savedTemplateValue(projection.answers[field.key])} mode="break" /></div>
                  </div>
                ))}
              </div>
            </div>
          ))}
          {renderAction?.(step)}
        </section>
      ))}
    </section>
  );
}
