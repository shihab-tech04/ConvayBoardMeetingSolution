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
  type PhaseScope,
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
import { parsePhaseLinkedRegistryRows } from "./phaseLinkedRegistry";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PHASE_RETRY_STORAGE_PREFIX = "convay:phase_retry:";

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function samePhaseScope(actual: PhaseScope, expected: PhaseScope): boolean {
  return actual.tenantId === expected.tenantId && actual.recordId === expected.recordId &&
    actual.meetingId === expected.meetingId && actual.templateId === expected.templateId &&
    actual.templateRevision === expected.templateRevision && actual.stepId === expected.stepId &&
    actual.phase === expected.phase && actual.actorId === expected.actorId;
}

function readStoredPendingIntent(
  scopeKey: string,
  expected: PhaseScope,
): PhaseIntent | null {
  try {
    const raw = window.sessionStorage.getItem(`${PHASE_RETRY_STORAGE_PREFIX}${scopeKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PhaseIntent>;
    if (
      !parsed ||
      typeof parsed.requestId !== "string" ||
      !parsed.requestId.trim() ||
      !isPlainRecord(parsed.answers) ||
      !isPlainRecord(parsed.snapshot) ||
      !isPlainRecord(parsed.snapshot.scope)
    ) {
      window.sessionStorage.removeItem(`${PHASE_RETRY_STORAGE_PREFIX}${scopeKey}`);
      return null;
    }
    const sc = parsed.snapshot.scope;
    if (
      !samePhaseScope(sc, expected) ||
      typeof parsed.snapshot.phaseRevision !== "number" ||
      typeof parsed.snapshot.stepRevision !== "number"
    ) {
      window.sessionStorage.removeItem(`${PHASE_RETRY_STORAGE_PREFIX}${scopeKey}`);
      return null;
    }
    return parsed as PhaseIntent;
  } catch {
    return null;
  }
}

function writeStoredPendingIntent(scopeKey: string, intent: PhaseIntent): void {
  try {
    window.sessionStorage.setItem(`${PHASE_RETRY_STORAGE_PREFIX}${scopeKey}`, JSON.stringify(intent));
  } catch {
    // Best-effort durable UI backup; in-memory scope map still preserves retry intent.
  }
}

function removeStoredPendingIntent(scopeKey: string): void {
  try {
    window.sessionStorage.removeItem(`${PHASE_RETRY_STORAGE_PREFIX}${scopeKey}`);
  } catch {
    // Ignore storage unavailability.
  }
}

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
  const recordId = String(meeting.id ?? "");
  const meetingId = String(meeting.meeting_id ?? "");
  const templateId = String(meeting.template_id ?? "");
  const templateRevision = Number(meeting.template_revision);
  const rowTenant = (meeting as { tenant_id?: unknown }).tenant_id;
  const tenantHint = typeof propTenantId === "string" && propTenantId.trim()
    ? propTenantId.trim()
    : typeof rowTenant === "string" && rowTenant.trim() ? rowTenant.trim() : null;
  const scopeKey = JSON.stringify([tenantHint, recordId, meetingId, templateId, templateRevision, step.phase, step.id, actorId]);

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
  const pendingByScope = useRef<Map<string, PhaseIntent>>(new Map());
  const pending = useRef<PhaseIntent | null>(null);
  const newlyStagedRefs = useRef<Map<string, StagedFileReference>>(new Map());
  // Multiple scopes can be in flight while a user navigates between records.
  const busyScopes = useRef<Set<string>>(new Set());
  const activeScopeKeyRef = useRef(scopeKey);
  const prevScopeKeyRef = useRef<string | null>(null);
  activeScopeKeyRef.current = scopeKey;
  const alive = useRef(true);

  const persistPendingIntent = (targetScope: string, intent: PhaseIntent) => {
    pendingByScope.current.set(targetScope, intent);
    writeStoredPendingIntent(targetScope, intent);
    if (activeScopeKeyRef.current === targetScope) {
      pending.current = intent;
    }
  };

  const clearPendingIntent = (targetScope: string) => {
    pendingByScope.current.delete(targetScope);
    removeStoredPendingIntent(targetScope);
    if (activeScopeKeyRef.current === targetScope) {
      pending.current = null;
    }
  };

  const restorePendingIntent = (targetScope: string, expected: PhaseScope) => {
    const cached =
      pendingByScope.current.get(targetScope) ??
      readStoredPendingIntent(targetScope, expected);
    if (cached && samePhaseScope(cached.snapshot.scope, expected)) {
      pendingByScope.current.set(targetScope, cached);
      return cached;
    }
    if (cached) clearPendingIntent(targetScope);
    return null;
  };

  const activeTenantId = useMemo(() => {
    const scopeTenant = snapshot?.scope.tenantId;
    if (typeof scopeTenant === "string" && scopeTenant.trim() && (!tenantHint || tenantHint === scopeTenant.trim())) return scopeTenant.trim();
    return tenantHint;
  }, [snapshot?.scope.tenantId, tenantHint]);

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
    const capturedScope = scopeKey;
    const scopeChanged = prevScopeKeyRef.current !== capturedScope;
    prevScopeKeyRef.current = capturedScope;
    let current = true;
    setLoading(true);
    setError("");
    setDownloadError("");
    setSnapshot(null);
    setSaved(false);
    setSaving(busyScopes.current.has(capturedScope));
    setEditing(false);
    setV1UnsupportedNonCustom(false);
    if (scopeChanged) {
      setResolvedFileNames({});
      newlyStagedRefs.current.clear();
    }
    // Preserve ambiguous retry intent across UI resets/refreshes for the same scope; isolate across actor/step switches.
    // Reconcile cached intent only after authoritative scope and answers are read.
    pending.current = null;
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
      .then((resolvedScope) => {
        if (tenantHint && resolvedScope.tenantId !== tenantHint) {
          throw new Error("Meeting workspace changed.");
        }
        return readPhaseAnswers(resolvedScope);
      })
      .then((result) => {
        if (!current || activeScopeKeyRef.current !== capturedScope) return;
        setSnapshot(result);
        const restored = restorePendingIntent(capturedScope, result.scope);
        if (restored) {
          pending.current = restored;
          setError(
            "Previous save was not yet verified. Open edit to retry the identical request or discard it and reload stored answers.",
          );
        }
      })
      .catch((err) => {
        if (!current || activeScopeKeyRef.current !== capturedScope) return;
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
        if (current && activeScopeKeyRef.current === capturedScope) {
          setLoading(false);
        }
      });
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    scopeKey,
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
    const capturedScope = scopeKey;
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
        const rows: unknown = await res.json().catch(() => {
          throw new Error("Unable to load linked field options for this workspace.");
        });
        return parsePhaseLinkedRegistryRows(rows) as unknown as T[];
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
      if (active && activeScopeKeyRef.current === capturedScope) {
        setLazyLinkedOptions(
          buildPhaseLinkedOptions({ governanceBodies, bmsUsers, allAgendas }),
        );
      }
    };
    void load().catch((err) => {
      if (active && activeScopeKeyRef.current === capturedScope) {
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
  }, [scopeKey, needsLinkedFetch, activeTenantId, actorId, step, linkedReload]);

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
    const capturedScope = scopeKey;
    if (snapshotStagedRefs.length === 0) return;
    let active = true;
    void resolveStagedFileMetadata(snapshotStagedRefs, stagedScope)
      .then((names) => {
        if (!active || activeScopeKeyRef.current !== capturedScope || Object.keys(names).length === 0) return;
        setResolvedFileNames((prev) => ({ ...prev, ...names }));
      })
      .catch(() => {
        // Retain safe document_id label if metadata lookup fails under RLS
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey, snapshotStagedSignature, activeTenantId, actorId]);

  const clearLocalStagedTracking = () => {
    if (pending.current || newlyStagedRefs.current.size === 0) return;
    newlyStagedRefs.current.clear();
  };

  async function handleDownloadRef(ref: StagedFileReference) {
    const capturedScope = scopeKey;
    setDownloadError("");
    try {
      await downloadStagedTemplateFile(ref, {
        tenantId: activeTenantId,
        actorUserId: actorId,
      });
    } catch (err) {
      if (!alive.current || activeScopeKeyRef.current !== capturedScope) return;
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
      const match = opts?.find((o) =>
        typeof o === "string"
          ? o === item
          : o.value === item || (field?.optionsSource === "approved_agendas" && o.value.startsWith(`${item} — `)),
      );
      if (match) return typeof match === "string" ? match : match.label;
      const readbackMap =
        field?.optionsSource === "governance_bodies"
          ? effectiveLinkedOptions?.readbackLabels?.governanceBodies
          : field?.optionsSource === "bms_users"
            ? effectiveLinkedOptions?.readbackLabels?.bmsUsers
            : field?.optionsSource === "approved_agendas"
              ? effectiveLinkedOptions?.readbackLabels?.approvedAgendas
              : undefined;
      return readbackMap?.[item] ?? item;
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
    const capturedScope = scopeKey;
    if (busyScopes.current.has(capturedScope) || !snapshot || readOnly) return;
    let intentToSubmit = pending.current;
    if (!intentToSubmit) {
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
        busyScopes.current.add(capturedScope);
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
              if (!alive.current || activeScopeKeyRef.current !== capturedScope) {
                busyScopes.current.delete(capturedScope);
                return;
              }
              newlyStagedRefs.current.set(staged.content_id, staged);
              if (!seenContent.has(staged.content_id)) {
                seenContent.add(staged.content_id);
                nextRefs.push(staged);
              }
            }
            workingValues[f.key] = nextRefs;
          }
        } catch (err) {
          busyScopes.current.delete(capturedScope);
          if (alive.current && activeScopeKeyRef.current === capturedScope) {
            setSaving(false);
            setError(err instanceof Error ? err.message : "Unable to upload file attachment.");
          }
          return;
        }
      }

      if (!alive.current || activeScopeKeyRef.current !== capturedScope) {
        busyScopes.current.delete(capturedScope);
        return;
      }

      try {
        intentToSubmit = {
          snapshot,
          requestId: crypto.randomUUID(),
          answers: normalizePhaseAnswersWithContext(step, workingValues, editorOptions),
        };
        pending.current = intentToSubmit;
      } catch (e) {
        busyScopes.current.delete(capturedScope);
        if (alive.current && activeScopeKeyRef.current === capturedScope) {
          setSaving(false);
          setError(e instanceof Error ? e.message : "Invalid answers.");
        }
        return;
      }
    }

    busyScopes.current.add(capturedScope);
    setSaving(true);
    setError("");
    try {
      const next = await savePhaseAnswers(intentToSubmit);
      clearPendingIntent(capturedScope);
      if (!alive.current || activeScopeKeyRef.current !== capturedScope) return;
      newlyStagedRefs.current.clear();
      setSnapshot(next);
      setEditing(false);
      setSaved(true);
    } catch (err) {
      if (err instanceof PhaseSqlContractError && err.definitiveRejection) {
        clearPendingIntent(capturedScope);
        if (alive.current && activeScopeKeyRef.current === capturedScope) {
          setError(err.message);
        }
      } else {
        // Persist unresolved ambiguous-commit intent strictly under the originating scope so retry survives UI reload/refresh.
        persistPendingIntent(capturedScope, intentToSubmit);
        if (alive.current && activeScopeKeyRef.current === capturedScope) {
          setError(
            "Save not yet verified. Retry the identical request, or reload and review the stored answers before editing again.",
          );
        }
      }
    } finally {
      busyScopes.current.delete(capturedScope);
      if (alive.current && activeScopeKeyRef.current === capturedScope) {
        setSaving(false);
      }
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
  const hasPendingIntent = Boolean(pending.current);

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
          disabled={saving}
          onClick={() => {
            if (busyScopes.current.has(scopeKey)) return;
            if (!pending.current) setError("");
            setEditing(true);
          }}
        >
          {hasPendingIntent ? "Resolve pending save" : "Edit recorded answers"}
        </Button>
      )}
      {snapshot && !fields && (
        <p className="text-xs">This custom step requires additional editor integration.</p>
      )}
      {!loading && !editing && (
        <Button
          variant="secondary"
          size="sm"
          disabled={saving}
          onClick={() => {
            if (!busyScopes.current.has(scopeKey)) setReload((n) => n + 1);
          }}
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
            if (!busyScopes.current.has(scopeKey)) {
              clearLocalStagedTracking();
              setEditing(false);
              if (!pending.current) setError("");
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
            <div className="flex flex-wrap gap-2">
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
                  clearPendingIntent(scopeKey);
                  setEditing(false);
                  setError("");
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
                if (!busyScopes.current.has(scopeKey)) {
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
