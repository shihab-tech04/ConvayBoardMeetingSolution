import React, { useEffect, useMemo, useState } from "react";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { SafeText } from "../../../components/shared/SafeText";
import { Button } from "../../../components/buttons/Button";
import { CustomLifecycleAnswers } from "./CustomLifecycleAnswers";
import { isCustomLifecycleStep } from "./phaseAnswerFields";
import { PHASE_LABELS, type StepPhaseId, type TemplateBuilderStep } from "./templateSchema";
import { projectSavedMeetingTemplate, selectSavedTemplateSteps, savedTemplateValue, type SavedMeetingTemplateRecord } from "./savedMeetingTemplate";
import {
  downloadStagedTemplateFile,
  formatStagedFileDisplayName,
  isStagedFileReference,
  resolveStagedFileMetadata,
  type StagedFileReference,
} from "../../../services/meetings/stagedFileService";

/** Saved readback is not a completion receipt. Optional actions enter existing native controls. */
export function SavedMeetingTemplatePanel({ meeting, phases, renderAction, actorId, readOnly }: { meeting: SavedMeetingTemplateRecord; phases: readonly StepPhaseId[]; renderAction?: (step: TemplateBuilderStep) => React.ReactNode; actorId?: string; readOnly?: boolean }) {
  const projection = useMemo(() => projectSavedMeetingTemplate(meeting), [meeting]);
  const [resolvedFileNames, setResolvedFileNames] = useState<Record<string, string>>({});
  const [downloadError, setDownloadError] = useState<string>("");

  const stagedRefs = useMemo(() => {
    if (projection.status !== "ready") return [] as StagedFileReference[];
    const refs: StagedFileReference[] = [];
    for (const val of Object.values(projection.answers)) {
      if (Array.isArray(val)) {
        for (const item of val) {
          if (isStagedFileReference(item)) refs.push(item);
        }
      }
    }
    return refs;
  }, [projection]);

  const stagedRefsSignature = useMemo(
    () => stagedRefs.map((r) => `${r.content_id}:${r.document_id}`).sort().join("|"),
    [stagedRefs],
  );

  useEffect(() => {
    if (stagedRefs.length === 0) return;
    let active = true;
    void resolveStagedFileMetadata(stagedRefs)
      .then((names) => {
        if (!active || Object.keys(names).length === 0) return;
        setResolvedFileNames((prev) => {
          let changed = false;
          for (const [k, v] of Object.entries(names)) {
            if (prev[k] !== v) { changed = true; break; }
          }
          return changed ? { ...prev, ...names } : prev;
        });
      })
      .catch(() => {
        // Retain safe document_id label if metadata lookup fails under RLS
      });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stagedRefsSignature]);

  if (projection.status === "legacy") return null;
  if (projection.status === "invalid") return (
    <div role="alert" className="detail-section">
      <h3 className="detail-section__head detail-section__head--static">Saved Meeting Template</h3>
      <p>Saved template data could not be verified. Refresh the meeting record before relying on this configuration.</p>
    </div>
  );
  const steps = selectSavedTemplateSteps(projection, phases);
  const recordTenantId = typeof (meeting as { tenant_id?: unknown }).tenant_id === "string"
    ? String((meeting as { tenant_id?: unknown }).tenant_id)
    : null;

  const handleDownloadRef = async (ref: StagedFileReference) => {
    setDownloadError("");
    try {
      await downloadStagedTemplateFile(ref, {
        tenantId: recordTenantId,
        expectedFileName: resolvedFileNames[ref.content_id] ?? resolvedFileNames[ref.document_id],
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not download the stored attachment.";
      setDownloadError(msg);
      toast.error(msg);
    }
  };

  return (
    <section aria-label="Saved Meeting Template" className="detail-section">
      <h3 className="detail-section__head detail-section__head--static">Saved Meeting Template</h3>
      <p className="text-sm font-medium break-words"><SafeText value={projection.title} mode="break" /> · Version {projection.revision}</p>
      <p className="text-xs mb-3">Saved configuration and field values from the meeting record. These are not proof of completed live or post-meeting actions.</p>
      {downloadError && <p role="alert" className="text-xs text-[var(--color-error)] mb-2">{downloadError}</p>}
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
                {section.fields.map(field => {
                  const rawAnswer = projection.answers[field.key];
                  const stagedList = Array.isArray(rawAnswer) ? rawAnswer.filter(isStagedFileReference) : [];
                  return (
                    <div key={field.id} className={`drawer-field${field.width === "full" ? " drawer-field--wide" : ""}`}>
                      <span className="drawer-field__label"><SafeText value={field.label} mode="break" /></span>
                      <div className="drawer-field__value">
                        {stagedList.length > 0 ? (
                          <ul className="space-y-1.5">
                            {stagedList.map(ref => {
                              const fileLabel = formatStagedFileDisplayName(ref, resolvedFileNames);
                              return (
                                <li key={ref.content_id} className="flex flex-wrap items-center gap-2">
                                  <SafeText value={fileLabel} mode="break" />
                                  <Button
                                    variant="secondary"
                                    size="sm"
                                    leadingIcon={Download}
                                    aria-label={`Download ${fileLabel}`}
                                    onClick={() => void handleDownloadRef(ref)}
                                  >
                                    Download
                                  </Button>
                                </li>
                              );
                            })}
                          </ul>
                        ) : (
                          <SafeText value={savedTemplateValue(rawAnswer, resolvedFileNames)} mode="break" />
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
          {renderAction?.(step)}
        </section>
      ))}
    </section>
  );
}
