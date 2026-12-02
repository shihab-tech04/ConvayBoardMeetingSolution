import React, { useEffect, useMemo, useRef, useState } from "react";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { AppModal } from "../../../components/modals/AppModal";
import { Button } from "../../../components/buttons/Button";
import { EntryForm, type EntryFormValue } from "../../../components/forms/EntryForm";
import { SafeText } from "../../../components/shared/SafeText";
import {
  PhaseSqlContractError,
  readPhaseAnswers,
  resolvePhaseScope,
  savePhaseAnswers,
  type PhaseIntent,
  type PhaseSnapshot,
} from "../../../services/meetings/phaseAnswerService";
import { convayAuth } from "../../../services/supabase/convayAuth";
import {
  downloadStagedTemplateFile,
  formatStagedFileDisplayName,
  isStagedFileReference,
  MAX_STAGED_TEMPLATE_FILES,
  resolveStagedFileMetadata,
  stageTemplateFieldFile,
  toCanonicalStagedFileReference,
  type StagedFileReference,
} from "../../../services/meetings/stagedFileService";
import { collectStepFields, type TemplateBuilderStep } from "./templateSchema";
import {
  buildPhaseLinkedOptions,
  isCustomLifecycleStep,
  normalizePhaseAnswersWithContext,
  resolvePhaseEditorFields,
  type PhaseLinkedOptions,
} from "./phaseAnswerFields";
import { savedTemplateValue, type SavedMeetingTemplateRecord } from "./savedMeetingTemplate";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CustomLifecycleAnswersProps {
  meeting: SavedMeetingTemplateRecord;
  step: TemplateBuilderStep;
  actorId: string;
  actorDisplayName?: string | null;
  tenantId?: string | null;
  allSteps?: readonly TemplateBuilderStep[];
  baseAnswers?: Readonly<Record<string, unknown>>;
  linkedOptions?: PhaseLinkedOptions;
  readOnly?: boolean;
  fallbackSections?: React.ReactNode;
}

export function CustomLifecycleAnswers({
  meeting,
  step,
  actorId,
  actorDisplayName,
  tenantId: propTenantId,
  allSteps,
  baseAnswers,
  linkedOptions: propLinkedOptions,
  readOnly = false,
  fallbackSections,
}: CustomLifecycleAnswersProps) {
  const [snapshot, setSnapshot] = useState<PhaseSnapshot | null>(null);
  const [error, setError] = useState("");
  const [downloadError, setDownloadError] = useState("");
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  const [saved, setSaved] = useState(false);
  const [v1UnsupportedNonCustom, setV1UnsupportedNonCustom] = useState(false);
  const [resolvedFileNames, setResolvedFileNames] = useState<Record<string, string>>({});
  const [lazyLinkedOptions, setLazyLinkedOptions] = useState<PhaseLinkedOptions | undefined>(
    undefined,
  );
  const [linkedFetchError, setLinkedFetchError] = useState("");
  const [linkedReload, setLinkedReload] = useState(0);
  const pending = useRef<PhaseIntent | null>(null);
  const newlyStagedRefs = useRef<Map<string, StagedFileReference>>(new Map());
  const busy = useRef(false);
  const alive = useRef(true);

  const recordId = String(meeting.id ?? "");
  const meetingId = String(meeting.meeting_id ?? "");
  const templateId = String(meeting.template_id ?? "");
  const templateRevision = Number(meeting.template_revision);
  const activeTenantId = useMemo(() => {
    const scopeTenant = snapshot?.scope.tenantId;
    if (typeof scopeTenant === "string" && scopeTenant.trim()) return scopeTenant.trim();
    if (typeof propTenantId === "string" && propTenantId.trim()) return propTenantId.trim();
    const rowTenant = (meeting as { tenant_id?: unknown }).tenant_id;
    return typeof rowTenant === "string" && rowTenant.trim() ? rowTenant.trim() : null;
  }, [snapshot?.scope.tenantId, propTenantId, meeting]);

  const effectiveLinkedOptions = propLinkedOptions ?? lazyLinkedOptions;

  const editorOptions = useMemo(
    () => ({
      allSteps,
      baseAnswers,
      linkedOptions: effectiveLinkedOptions,
    }),
    [allSteps, baseAnswers, effectiveLinkedOptions],
  );

  const fields = useMemo(
    () => resolvePhaseEditorFields(step, editorOptions),
    [step, editorOptions],
  );

  const needsLinkedFetch = useMemo(() => {
    if (propLinkedOptions) return false;
    return collectStepFields(step).some(
      (f) => f.optionsSource && f.optionsSource !== "static",
    );
  }, [propLinkedOptions, step]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    let current = true;
    setLoading(true);
    setError("");
    setSnapshot(null);
    setSaved(false);
    setEditing(false);
    setV1UnsupportedNonCustom(false);
    pending.current = null;
    newlyStagedRefs.current.clear();
    if (step.phase !== "during_meeting" && step.phase !== "post_meeting") {
      setLoading(false);
      return;
    }
    void resolvePhaseScope({
      recordId,
      meetingId,
      templateId,
      templateRevision,
      stepId: step.id,
      phase: step.phase,
      actorId,
    })
      .then(readPhaseAnswers)
      .then((result) => {
        if (current) setSnapshot(result);
      })
      .catch((err) => {
        if (!current) return;
        const isV1ContractRejection =
          err instanceof PhaseSqlContractError && err.definitiveRejection;
        if (!isCustomLifecycleStep(step) && fallbackSections && isV1ContractRejection) {
          setV1UnsupportedNonCustom(true);
          return;
        }
        setError(
          err instanceof PhaseSqlContractError
            ? err.message
            : "Recorded lifecycle answers could not be verified. The approved SQL contract must be available.",
        );
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [
    recordId,
    meetingId,
    templateId,
    templateRevision,
    step,
    actorId,
    reload,
    fallbackSections,
  ]);

  // Lazily fetch tenant-scoped linked options only when a linked widget exists and parent didn't pass registries
  useEffect(() => {
    setLazyLinkedOptions(undefined);
    setLinkedFetchError("");
    if (!needsLinkedFetch || !activeTenantId || !UUID_PATTERN.test(activeTenantId)) return;
    let active = true;
    const neededSources = new Set(
      collectStepFields(step)
        .map((f) => f.optionsSource)
        .filter((s): s is "governance_bodies" | "bms_users" | "approved_agendas" =>
          Boolean(s && s !== "static"),
        ),
    );
    const load = async () => {
      const fetchEntity = async <T,>(entityKey: string): Promise<T[]> => {
        const params = new URLSearchParams({
          entity_key: `eq.${entityKey}`,
          tenant_id: `eq.${activeTenantId}`,
          select: "record_id,payload",
          limit: "250",
        });
        const res = await convayAuth.authenticatedRequest(
          `/rest/v1/convay_entity_records?${params.toString()}`,
          { method: "GET" },
        );
        if (!res.ok) {
          throw new Error("Unable to load linked field options for this workspace.");
        }
        const rows = (await res.json().catch(() => [])) as Array<{
          record_id?: string;
          payload?: Record<string, unknown>;
        }>;
        return rows.map(
          (r) =>
            ({
              ...(r.payload ?? {}),
              id:
                (typeof r.record_id === "string" && r.record_id.trim()) ||
                (r.payload as { id?: string } | undefined)?.id,
            }) as T,
        );
      };
      const [governanceBodies, bmsUsers, allAgendas] = await Promise.all([
        neededSources.has("governance_bodies")
          ? fetchEntity<{ id?: string; body_id?: string; body_name?: string; status?: string }>("bms.govbodies")
          : Promise.resolve([]),
        neededSources.has("bms_users")
          ? fetchEntity<{ id: string; name?: string; designation?: string; circle?: string; status?: string }>("bms.users")
          : Promise.resolve([]),
        neededSources.has("approved_agendas")
          ? fetchEntity<{ id: string; agenda_id?: string; agenda_title?: string; approval_status?: string }>("bms.agenda")
          : Promise.resolve([]),
      ]);
      if (active) {
        setLazyLinkedOptions(
          buildPhaseLinkedOptions({ governanceBodies, bmsUsers, allAgendas }),
        );
      }
    };
    void load().catch((err) => {
      if (active) {
        setLinkedFetchError(
          err instanceof Error && err.message
            ? err.message
            : "Unable to load linked field options for this workspace.",
        );
      }
    });
    return () => {
      active = false;
    };
  }, [needsLinkedFetch, activeTenantId, actorId, step, linkedReload]);

  const snapshotStagedRefs = useMemo(() => {
    if (!snapshot) return [] as StagedFileReference[];
    const refs: StagedFileReference[] = [];
    for (const val of Object.values(snapshot.answers)) {
      if (Array.isArray(val)) {
        for (const item of val) {
          if (isStagedFileReference(item)) refs.push(item);
        }
      }
    }
    return refs;
  }, [snapshot]);

  const stagedScope = useMemo(
    () => ({ tenantId: activeTenantId, actorUserId: actorId }),
    [activeTenantId, actorId],
  );

  const snapshotStagedSignature = useMemo(
    () =>
      snapshotStagedRefs
        .map((r) => `${r.content_id}:${r.document_id}:${r.version_id}`)
        .sort()
        .join("|"),
    [snapshotStagedRefs],
  );

  useEffect(() => {
    if (snapshotStagedRefs.length === 0) return;
    let active = true;
    void resolveStagedFileMetadata(snapshotStagedRefs, stagedScope)
      .then((names) => {
        if (!active || Object.keys(names).length === 0) return;
        setResolvedFileNames((prev) => ({ ...prev, ...names }));
      })
      .catch(() => {
        // Retain safe document_id label if metadata lookup fails under RLS
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshotStagedSignature, activeTenantId, actorId]);

  const clearLocalStagedTracking = () => {
    if (pending.current || newlyStagedRefs.current.size === 0) return;
    newlyStagedRefs.current.clear();
  };

  async function handleDownloadRef(ref: StagedFileReference) {
    setDownloadError("");
    try {
      await downloadStagedTemplateFile(ref, {
        tenantId: activeTenantId,
        actorUserId: actorId,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Could not download the stored attachment.";
      setDownloadError(msg);
      toast.error(msg);
    }
  }

  function formatReadbackValue(fieldKey: string, val: unknown): string {
    const field = collectStepFields(step).find((f) => f.key === fieldKey);
    const resolveLinkedLabel = (item: string): string => {
      const opts =
        field?.optionsSource === "governance_bodies"
          ? effectiveLinkedOptions?.governanceBodies
          : field?.optionsSource === "bms_users"
            ? effectiveLinkedOptions?.bmsUsers
            : field?.optionsSource === "approved_agendas"
              ? effectiveLinkedOptions?.approvedAgendas
              : undefined;
      if (!opts) return item;
      const match = opts.find((o) =>
        typeof o === "string"
          ? o === item
          : o.value === item || (field?.optionsSource === "approved_agendas" && o.value.startsWith(`${item} — `)),
      );
      return match ? (typeof match === "string" ? match : match.label) : item;
    };
    if (field?.optionsSource && field.optionsSource !== "static") {
      if (typeof val === "string") return resolveLinkedLabel(val);
      if (Array.isArray(val) && val.every((x) => typeof x === "string")) {
        return val.length > 0 ? val.map(resolveLinkedLabel).join(", ") : "—";
      }
    }
    return savedTemplateValue(val, resolvedFileNames);
  }

  async function submit(values?: Record<string, EntryFormValue>) {
    if (busy.current || !snapshot || readOnly) return;
    if (!pending.current) {
      if (!snapshot.canWrite || !values || !fields) return;
      const workingValues: Record<string, EntryFormValue> = { ...values };
      const stepFields = collectStepFields(step);
      const isFieldCurrentlyVisible = (fieldKey: string) => {
        const formField = fields.find((entry) => entry.key === fieldKey);
        if (!formField) return false;
        return formField.visibleWhen ? formField.visibleWhen(workingValues) : true;
      };

      // Stage any pending raw File objects strictly for currently visible fields before normalizing commit intent
      const hasPendingFiles = stepFields.some(
        (f) =>
          f.uiType === "file" &&
          isFieldCurrentlyVisible(f.key) &&
          Array.isArray(workingValues[f.key]) &&
          (workingValues[f.key] as unknown[]).some(
            (item) => typeof File !== "undefined" && item instanceof File,
          ),
      );

      if (hasPendingFiles) {
        if (!activeTenantId || !UUID_PATTERN.test(activeTenantId)) {
          setError("An active company workspace session is required to upload file attachments.");
          return;
        }
        busy.current = true;
        setSaving(true);
        setError("");
        try {
          for (const f of stepFields) {
            if (f.uiType !== "file" || !isFieldCurrentlyVisible(f.key)) continue;
            const rawList = workingValues[f.key];
            if (!Array.isArray(rawList) || rawList.length === 0) continue;
            const stagedRefs = rawList
              .filter((item): item is StagedFileReference => isStagedFileReference(item))
              .map((item) => toCanonicalStagedFileReference(item));
            const rawFiles = rawList.filter(
              (item): item is File => typeof File !== "undefined" && item instanceof File,
            );
            if (rawFiles.length === 0) continue;
            if (stagedRefs.length + rawFiles.length > MAX_STAGED_TEMPLATE_FILES) {
              throw new Error(
                `${f.label} supports at most ${MAX_STAGED_TEMPLATE_FILES} attachments.`,
              );
            }
            const nextRefs = [...stagedRefs];
            const seenContent = new Set(nextRefs.map((r) => r.content_id));
            const meetingConfidentiality = (meeting as { confidentiality?: unknown }).confidentiality;
            const confidentialityValue =
              typeof meetingConfidentiality === "string" && meetingConfidentiality.trim()
                ? meetingConfidentiality.trim()
                : undefined;
            for (const rawFile of rawFiles) {
              const staged = await stageTemplateFieldFile({
                file: rawFile,
                tenantId: activeTenantId,
                actorUserId: actorId,
                actorDisplayName: actorDisplayName || actorId,
                meetingKey: meetingId || recordId,
                fieldKey: f.key,
                confidentiality: confidentialityValue,
              });
              newlyStagedRefs.current.set(staged.content_id, staged);
              if (!seenContent.has(staged.content_id)) {
                seenContent.add(staged.content_id);
                nextRefs.push(staged);
              }
            }
            workingValues[f.key] = nextRefs;
          }
        } catch (err) {
          busy.current = false;
          if (alive.current) {
            setSaving(false);
            setError(err instanceof Error ? err.message : "Unable to upload file attachment.");
          }
          return;
        }
      }

      try {
        pending.current = {
          snapshot,
          requestId: crypto.randomUUID(),
          answers: normalizePhaseAnswersWithContext(step, workingValues, editorOptions),
        };
      } catch (e) {
        busy.current = false;
        if (alive.current) {
          setSaving(false);
          setError(e instanceof Error ? e.message : "Invalid answers.");
        }
        return;
      }
    }

    busy.current = true;
    setSaving(true);
    setError("");
    try {
      const next = await savePhaseAnswers(pending.current);
      if (!alive.current) return;
      pending.current = null;
      newlyStagedRefs.current.clear();
      setSnapshot(next);
      setEditing(false);
      setSaved(true);
    } catch (err) {
      if (!alive.current) return;
      if (err instanceof PhaseSqlContractError && err.definitiveRejection) {
        pending.current = null;
        setError(err.message);
      } else {
        setError(
          "Save not yet verified. Retry the identical request, or reload and review the stored answers before editing again.",
        );
      }
    } finally {
      busy.current = false;
      if (alive.current) setSaving(false);
    }
  }

  if (v1UnsupportedNonCustom && fallbackSections) {
    return (
      <div className="mb-3">
        {fallbackSections}
        <p role="status" className="text-xs text-[var(--muted-foreground)] mt-1">
          Saved planning values shown. Extended phase-answer SQL support is required to edit this step after scheduling; native actions remain available below.
        </p>
      </div>
    );
  }

  const stepFields = collectStepFields(step);

  return (
    <div className="mb-3">
      <p className="text-sm font-medium">Recorded lifecycle answers</p>
      {loading && <p role="status">Loading recorded answers…</p>}
      {!editing && error && <div role="alert">{error}</div>}
      {downloadError && (
        <p role="alert" className="text-xs text-[var(--color-error)] mb-2">
          {downloadError}
        </p>
      )}
      {snapshot && (
        <div className="drawer-field-grid">
          {stepFields
            .filter((f) => Object.prototype.hasOwnProperty.call(snapshot.answers, f.key))
            .map((f) => {
              const rawVal = snapshot.answers[f.key];
              const stagedList = Array.isArray(rawVal)
                ? rawVal.filter(isStagedFileReference)
                : [];
              return (
                <div key={f.id} className="drawer-field">
                  <span className="drawer-field__label">
                    <SafeText value={f.label} mode="break" />
                  </span>
                  <div className="drawer-field__value">
                    {stagedList.length > 0 ? (
                      <ul className="space-y-1.5">
                        {stagedList.map((ref) => {
                          const fileLabel = formatStagedFileDisplayName(
                            ref,
                            resolvedFileNames,
                            stagedScope,
                          );
                          return (
                            <li
                              key={ref.content_id}
                              className="flex flex-wrap items-center gap-2"
                            >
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
                      <SafeText
                        value={formatReadbackValue(f.key, rawVal)}
                        mode="break"
                      />
                    )}
                  </div>
                </div>
              );
            })}
        </div>
      )}
      {snapshot && snapshot.stepRevision === 0 && (
        <p className="text-xs">Initial planning values; no lifecycle save recorded yet.</p>
      )}
      {saved && <p role="status">Answers saved and verified.</p>}
      {snapshot && snapshot.canWrite && !readOnly && fields && (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            setError("");
            setEditing(true);
          }}
        >
          Edit recorded answers
        </Button>
      )}
      {snapshot && !fields && (
        <p className="text-xs">This custom step requires additional editor integration.</p>
      )}
      {!loading && !editing && (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => setReload((n) => n + 1)}
        >
          Refresh answers
        </Button>
      )}
      {editing && snapshot && fields && (
        <AppModal
          open
          title={step.title}
          layer="top"
          size="lg"
          onClose={() => {
            if (!busy.current && !pending.current) {
              clearLocalStagedTracking();
              setEditing(false);
              setError("");
            }
          }}
        >
          {linkedFetchError && (
            <div role="alert" className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span>{linkedFetchError}</span>
              <Button variant="secondary" size="sm" onClick={() => setLinkedReload((n) => n + 1)}>
                Retry options
              </Button>
            </div>
          )}
          {error && (
            <p role="alert" className="mb-3">
              {error}
            </p>
          )}
          {pending.current ? (
            <div>
              <Button
                variant="primary"
                disabled={saving}
                onClick={() => void submit()}
              >
                Retry identical save
              </Button>
              <Button
                variant="secondary"
                disabled={saving}
                onClick={() => {
                  pending.current = null;
                  setEditing(false);
                  setReload((n) => n + 1);
                }}
              >
                Reload stored answers
              </Button>
            </div>
          ) : (
            <EntryForm
              fields={fields}
              initialValues={snapshot.answers as Record<string, EntryFormValue>}
              tenantId={activeTenantId}
              actorUserId={actorId}
              onRemoveStagedFile={(removedRef) => {
                newlyStagedRefs.current.delete(removedRef.content_id);
              }}
              submitLabel="Save answers"
              closeOnSubmit={false}
              isLoading={saving}
              onClose={() => {
                if (!busy.current) {
                  clearLocalStagedTracking();
                  setEditing(false);
                  setError("");
                }
              }}
              onSubmit={submit}
            />
          )}
        </AppModal>
      )}
    </div>
  );
}
