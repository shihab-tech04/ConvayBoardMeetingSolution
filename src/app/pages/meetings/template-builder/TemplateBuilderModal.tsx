import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  CheckCircle2,
  Eye,
  FolderPlus,
  Layers,
  LayoutTemplate,
  Pencil,
  Plus,
  Send,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { AppModal } from "../../../components/modals/AppModal";
import { SConfirmModal } from "../../../components/modals/SConfirmModal";
import { Button } from "../../../components/buttons/Button";
import { AppTextField } from "../../../components/forms/AppTextField";
import { AppSelectField } from "../../../components/forms/AppSelectField";
import {
  readManagedTemplate,
  saveTemplateVersion,
  validateMeetingTemplateDefinition,
  type MeetingTemplateDirectoryEntry,
  type MeetingTemplateVersion,
} from "../../../services/saas/meetingTemplateControl";
import {
  buildClassicBoardMeetingDefinition,
} from "../templateEngine/meetingStepCatalog";
import {
  PHASE_LABELS,
  createUniqueId,
  hydrateFromSqlDefinition,
  insertArrayItemAt,
  moveFieldBetweenSections,
  reorderArrayItem,
  serializeToSqlDefinition,
  type TemplateBuilderDefinition,
  type TemplateBuilderField,
  type TemplateBuilderSection,
  type TemplateBuilderStep,
} from "../templateEngine/templateSchema";
import { validateTemplatePublishReadiness } from "../templateEngine/templateDependencies";
import { DynamicMeetingWizard } from "../../return-register/DynamicMeetingWizard";
import { AddStepModal } from "./AddStepModal";
import { ReorderStepsModal } from "./ReorderStepsModal";
import { EditSectionModal } from "./EditSectionModal";
import { EditFieldModal } from "./EditFieldModal";
import { resolveTemplateIcon } from "./templateIcons";

export interface CopyStarterConfig {
  sourceTemplateId: string;
  definition: TemplateBuilderDefinition;
  suggestedTitle: string;
  suggestedKey: string;
  description: string;
}

export interface TemplateBuilderModalProps {
  open: boolean;
  mode: "create" | "edit" | "view";
  initialTemplate: MeetingTemplateVersion | null;
  initialCopyStarter?: CopyStarterConfig | null;
  ownerScopeTenantId: string | null;
  scopeOptions: Array<{ value: string; label: string }>;
  availableTemplates: readonly MeetingTemplateDirectoryEntry[];
  returnToCreate?: boolean;
  onClose: () => void;
  onSaved: (saved: MeetingTemplateVersion, action: "create" | "revise" | "copy" | "publish") => void;
  onReturnToCreateMeeting?: () => void;
}

function buildSnapshot(data: {
  title: string;
  templateKey: string;
  description: string;
  scopeValue: string;
  definition: TemplateBuilderDefinition;
}): string {
  return JSON.stringify(data);
}

const COMPONENT_DESCRIPTIONS: Record<string, string> = {
  participant_selector:
    "Uses Convay's interactive Participant Selection Matrix (governance bodies, org units, groups, individuals, roles, voting & quorum eligibility).",
  agenda_document_selector:
    "Uses Convay's interactive Agendas & Documents selector (optional approved agendas, document packs, and role-based access check).",
  mode_quorum_panel:
    "Uses Convay's Meeting Mode & Quorum panel (Physical / Virtual / Hybrid, LiveKit invitation link, Board Pack distribution dates, and quorum forecast).",
  review_schedule:
    "Uses Convay's interactive Review & Schedule summary card grid with real-time blocker validation and one-click step jump links.",
};

export function TemplateBuilderModal({
  open,
  mode,
  initialTemplate,
  initialCopyStarter,
  ownerScopeTenantId,
  scopeOptions,
  availableTemplates,
  returnToCreate = false,
  onClose,
  onSaved,
  onReturnToCreateMeeting,
}: TemplateBuilderModalProps) {
  const [editorMode, setEditorMode] = useState<"create" | "edit" | "view">(mode);
  const [activeVersion, setActiveVersion] = useState<MeetingTemplateVersion | null>(initialTemplate);
  const [sourceTemplateId, setSourceTemplateId] = useState<string | null>(
    initialCopyStarter?.sourceTemplateId ?? initialTemplate?.source_template_id ?? null,
  );
  const [title, setTitle] = useState("");
  const [templateKey, setTemplateKey] = useState("");
  const [description, setDescription] = useState("");
  const [scopeValue, setScopeValue] = useState<string>(ownerScopeTenantId ?? "__global__");
  const [builderDef, setBuilderDef] = useState<TemplateBuilderDefinition>({ steps: [] });
  const [activeStepIndex, setActiveStepIndex] = useState(0);
  const [initialSnapshot, setInitialSnapshot] = useState("");

  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const mutationLock = useRef(false);

  // Sub-modals & UI states
  const [addStepOpen, setAddStepOpen] = useState(false);
  const [reorderOpen, setReorderOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [templatesTrayOpen, setTemplatesTrayOpen] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [confirmPublishOpen, setConfirmPublishOpen] = useState(false);
  const [sectionModalState, setSectionModalState] = useState<{
    open: boolean;
    mode: "create" | "edit";
    stepId: string;
    section: TemplateBuilderSection | null;
  }>({ open: false, mode: "create", stepId: "", section: null });
  const [fieldModalState, setFieldModalState] = useState<{
    open: boolean;
    mode: "create" | "edit";
    stepId: string;
    sectionId: string;
    field: TemplateBuilderField | null;
  }>({ open: false, mode: "create", stepId: "", sectionId: "", field: null });

  useEffect(() => {
    if (!open) return;
    setEditorMode(mode);
    setActiveVersion(initialTemplate);
    setFormError("");
    setTemplatesTrayOpen(false);
    setPreviewOpen(false);
    setConfirmDiscardOpen(false);
    setConfirmPublishOpen(false);
    setRequestId(crypto.randomUUID());
    mutationLock.current = false;

    if (initialTemplate) {
      const hydrated = hydrateFromSqlDefinition(initialTemplate.definition);
      const nextScope = initialTemplate.tenant_id ?? "__global__";
      setTitle(initialTemplate.title);
      setTemplateKey(initialTemplate.template_key);
      setDescription(initialTemplate.description ?? "");
      setScopeValue(nextScope);
      setBuilderDef(hydrated);
      setSourceTemplateId(initialTemplate.source_template_id ?? null);
      setActiveStepIndex(0);
      setInitialSnapshot(
        buildSnapshot({
          title: initialTemplate.title,
          templateKey: initialTemplate.template_key,
          description: initialTemplate.description ?? "",
          scopeValue: nextScope,
          definition: hydrated,
        }),
      );
    } else if (initialCopyStarter) {
      const nextScope = ownerScopeTenantId ?? "__global__";
      setTitle(initialCopyStarter.suggestedTitle);
      setTemplateKey(initialCopyStarter.suggestedKey);
      setDescription(initialCopyStarter.description);
      setScopeValue(nextScope);
      setBuilderDef(initialCopyStarter.definition);
      setSourceTemplateId(initialCopyStarter.sourceTemplateId);
      setActiveStepIndex(0);
      setInitialSnapshot(
        buildSnapshot({
          title: initialCopyStarter.suggestedTitle,
          templateKey: initialCopyStarter.suggestedKey,
          description: initialCopyStarter.description,
          scopeValue: nextScope,
          definition: initialCopyStarter.definition,
        }),
      );
    } else {
      // Brand-new blank template starts with 0 steps (design requirement)
      const nextScope = ownerScopeTenantId ?? "__global__";
      const blank: TemplateBuilderDefinition = { steps: [] };
      setTitle("");
      setTemplateKey("");
      setDescription("");
      setScopeValue(nextScope);
      setBuilderDef(blank);
      setSourceTemplateId(null);
      setActiveStepIndex(0);
      setInitialSnapshot(
        buildSnapshot({
          title: "",
          templateKey: "",
          description: "",
          scopeValue: nextScope,
          definition: blank,
        }),
      );
    }
  }, [open, mode, initialTemplate, initialCopyStarter, ownerScopeTenantId]);

  const currentSnapshot = useMemo(
    () =>
      buildSnapshot({
        title,
        templateKey,
        description,
        scopeValue,
        definition: builderDef,
      }),
    [title, templateKey, description, scopeValue, builderDef],
  );

  const hasUnsavedChanges = useMemo(() => {
    if (editorMode === "view") return false;
    return currentSnapshot !== initialSnapshot;
  }, [editorMode, currentSnapshot, initialSnapshot]);

  const isReadOnly = editorMode === "view" || busy;
  const activeStep: TemplateBuilderStep | undefined = builderDef.steps[activeStepIndex];

  const resolvedTenantId = useMemo(
    () => (scopeValue === "__global__" ? null : scopeValue),
    [scopeValue],
  );

  const readinessErrors = useMemo(
    () => validateTemplatePublishReadiness(builderDef),
    [builderDef],
  );

  const requestClose = useCallback(() => {
    if (hasUnsavedChanges) {
      setConfirmDiscardOpen(true);
    } else {
      onClose();
    }
  }, [hasUnsavedChanges, onClose]);

  // ── Builder step/section/field mutators ─────────────────────────────────────

  const handleAddStep = (newStep: TemplateBuilderStep, insertIndex: number) => {
    setBuilderDef((prev) => ({
      ...prev,
      steps: insertArrayItemAt(prev.steps, newStep, insertIndex),
    }));
    const clampedIdx = Math.min(Math.max(0, insertIndex), builderDef.steps.length);
    setActiveStepIndex(clampedIdx);
    setFormError("");
  };

  const handleApplyClassicStarter = () => {
    const starter = buildClassicBoardMeetingDefinition();
    setBuilderDef(starter);
    if (!title.trim()) setTitle("Board Meeting");
    if (!templateKey.trim() && !activeVersion) setTemplateKey("board_meeting");
    if (!description.trim()) {
      setDescription("Standard 5-step board meeting creation workflow.");
    }
    setActiveStepIndex(0);
    setTemplatesTrayOpen(false);
    toast.success("Loaded 5-step Board Meeting starter.");
  };

  const handleApplyExistingStarter = async (entry: MeetingTemplateDirectoryEntry) => {
    if (busy) return;
    setBusy(true);
    try {
      const detail = await readManagedTemplate(entry.id, entry.published_revision ?? entry.revision);
      const hydrated = hydrateFromSqlDefinition(detail.definition);
      setBuilderDef(hydrated);
      setSourceTemplateId(entry.id);
      if (editorMode === "create" && !title.trim()) {
        setTitle(`${entry.title} Copy`);
      }
      setActiveStepIndex(0);
      setTemplatesTrayOpen(false);
      toast.success(`Loaded layout from "${entry.title}".`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load starter template.");
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateActiveStepMeta = (patch: Partial<TemplateBuilderStep>) => {
    if (!activeStep || isReadOnly) return;
    setBuilderDef((prev) => ({
      ...prev,
      steps: prev.steps.map((step, i) => (i === activeStepIndex ? { ...step, ...patch } : step)),
    }));
  };

  const handleRemoveActiveStep = () => {
    if (!activeStep || isReadOnly) return;
    setBuilderDef((prev) => ({
      ...prev,
      steps: prev.steps.filter((_, i) => i !== activeStepIndex),
    }));
    setActiveStepIndex((prevIdx) => Math.max(0, prevIdx - 1));
  };

  const handleSaveSection = (values: { title: string; description: string; iconKey: string }) => {
    if (!activeStep || isReadOnly) return;
    setBuilderDef((prev) => ({
      ...prev,
      steps: prev.steps.map((step) => {
        if (step.id !== sectionModalState.stepId) return step;
        if (sectionModalState.mode === "create") {
          const existingIds = new Set(step.sections.map((s) => s.id));
          const secId = createUniqueId(`${step.id}_sec`, existingIds);
          const created: TemplateBuilderSection = {
            id: secId,
            title: values.title,
            description: values.description || undefined,
            iconKey: values.iconKey,
            fields: [],
          };
          return { ...step, sections: [...step.sections, created] };
        }
        return {
          ...step,
          sections: step.sections.map((sec) =>
            sec.id === sectionModalState.section?.id
              ? {
                  ...sec,
                  title: values.title,
                  description: values.description || undefined,
                  iconKey: values.iconKey,
                }
              : sec,
          ),
        };
      }),
    }));
  };

  const handleMoveSection = (sectionIndex: number, direction: -1 | 1) => {
    if (!activeStep || isReadOnly) return;
    setBuilderDef((prev) => ({
      ...prev,
      steps: prev.steps.map((step, idx) =>
        idx === activeStepIndex
          ? { ...step, sections: reorderArrayItem(step.sections, sectionIndex, sectionIndex + direction) }
          : step,
      ),
    }));
  };

  const handleRemoveSection = (sectionId: string) => {
    if (!activeStep || isReadOnly) return;
    const sec = activeStep.sections.find((s) => s.id === sectionId);
    if (sec?.fields.some((f) => f.locked)) {
      toast.error("Sections containing mandatory workflow bindings cannot be deleted.");
      return;
    }
    setBuilderDef((prev) => ({
      ...prev,
      steps: prev.steps.map((step, idx) =>
        idx === activeStepIndex
          ? { ...step, sections: step.sections.filter((secItem) => secItem.id !== sectionId) }
          : step,
      ),
    }));
  };

  const handleSaveField = ({
    field,
    targetStepId,
    targetSectionId,
  }: {
    field: Omit<TemplateBuilderField, "id"> & { id?: string };
    targetStepId: string;
    targetSectionId: string;
  }) => {
    if (isReadOnly) return;
    setBuilderDef((prev) => {
      if (fieldModalState.mode === "create") {
        const allFieldIds = new Set(
          prev.steps.flatMap((s) => s.sections.flatMap((sec) => sec.fields.map((f) => f.id))),
        );
        const newField: TemplateBuilderField = {
          ...field,
          id: createUniqueId(field.key || "field", allFieldIds),
        };
        return {
          ...prev,
          steps: prev.steps.map((step) => {
            if (step.id !== targetStepId) return step;
            return {
              ...step,
              sections: step.sections.map((sec) =>
                sec.id === targetSectionId
                  ? { ...sec, fields: [...sec.fields, newField] }
                  : sec,
              ),
            };
          }),
        };
      }

      const existingId = field.id ?? fieldModalState.field?.id;
      if (!existingId) return prev;
      const updatedSteps = {
        ...prev,
        steps: prev.steps.map((step) => ({
          ...step,
          sections: step.sections.map((sec) => ({
            ...sec,
            fields: sec.fields.map((f) => (f.id === existingId ? { ...f, ...field, id: existingId } : f)),
          })),
        })),
      };
      if (
        targetStepId !== fieldModalState.stepId ||
        targetSectionId !== fieldModalState.sectionId
      ) {
        return moveFieldBetweenSections(
          updatedSteps,
          fieldModalState.stepId,
          fieldModalState.sectionId,
          existingId,
          targetStepId,
          targetSectionId,
        );
      }
      return updatedSteps;
    });
  };

  const handleMoveFieldInSection = (sectionId: string, fieldIdx: number, direction: -1 | 1) => {
    if (!activeStep || isReadOnly) return;
    setBuilderDef((prev) => ({
      ...prev,
      steps: prev.steps.map((step, sIdx) => {
        if (sIdx !== activeStepIndex) return step;
        return {
          ...step,
          sections: step.sections.map((sec) =>
            sec.id === sectionId
              ? { ...sec, fields: reorderArrayItem(sec.fields, fieldIdx, fieldIdx + direction) }
              : sec,
          ),
        };
      }),
    }));
  };

  const handleRemoveField = (sectionId: string, fieldId: string) => {
    if (!activeStep || isReadOnly) return;
    const sec = activeStep.sections.find((s) => s.id === sectionId);
    const targetField = sec?.fields.find((f) => f.id === fieldId);
    if (targetField?.locked) {
      toast.error("Mandatory workflow bindings cannot be removed.");
      return;
    }
    setBuilderDef((prev) => ({
      ...prev,
      steps: prev.steps.map((step, sIdx) => {
        if (sIdx !== activeStepIndex) return step;
        return {
          ...step,
          sections: step.sections.map((sectionItem) =>
            sectionItem.id === sectionId
              ? { ...sectionItem, fields: sectionItem.fields.filter((f) => f.id !== fieldId) }
              : sectionItem,
          ),
        };
      }),
    }));
  };

  // ── Save & Publish mutations ────────────────────────────────────────────────

  const handleSaveDraft = async () => {
    if (busy || mutationLock.current || editorMode === "view") return;
    setFormError("");
    try {
      const cleanTitle = title.trim();
      if (cleanTitle.length < 3 || cleanTitle.length > 160) {
        throw new Error("Template name must be between 3 and 160 characters.");
      }
      if (!activeVersion && !/^[a-z][a-z0-9_-]{2,63}$/.test(templateKey.trim())) {
        throw new Error(
          "Template key must be 3–64 characters starting with a lowercase letter (letters, digits, dashes, underscores).",
        );
      }
      if (readinessErrors.length > 0) {
        throw new Error(readinessErrors[0]);
      }

      const sqlDef = serializeToSqlDefinition(
        builderDef,
        activeVersion?.definition.approvals,
      );
      validateMeetingTemplateDefinition(sqlDef);

      const action: "create" | "copy" | "revise" = activeVersion
        ? "revise"
        : sourceTemplateId
          ? "copy"
          : "create";

      const payload: Record<string, unknown> & {
        request_id: string;
        tenant_id?: string | null;
        definition: typeof sqlDef;
      } = activeVersion
        ? {
            request_id: requestId,
            tenant_id: activeVersion.tenant_id,
            template_id: activeVersion.id,
            expected_revision: activeVersion.current_revision,
            title: cleanTitle,
            description: description.trim(),
            definition: sqlDef,
          }
        : action === "copy"
          ? {
              request_id: requestId,
              tenant_id: resolvedTenantId,
              source_template_id: sourceTemplateId,
              template_key: templateKey.trim(),
              title: cleanTitle,
              description: description.trim(),
              definition: sqlDef,
            }
          : {
              request_id: requestId,
              tenant_id: resolvedTenantId,
              template_key: templateKey.trim(),
              title: cleanTitle,
              description: description.trim(),
              definition: sqlDef,
            };

      mutationLock.current = true;
      setBusy(true);
      const saved = await saveTemplateVersion(action, payload);
      const hydratedSaved = hydrateFromSqlDefinition(saved.definition);
      setActiveVersion(saved);
      setEditorMode("edit");
      setBuilderDef(hydratedSaved);
      setInitialSnapshot(
        buildSnapshot({
          title: saved.title,
          templateKey: saved.template_key,
          description: saved.description ?? "",
          scopeValue: saved.tenant_id ?? "__global__",
          definition: hydratedSaved,
        }),
      );
      setRequestId(crypto.randomUUID());
      onSaved(saved, action);
      toast.success(`Template draft v${saved.revision} saved.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unable to save meeting template.";
      setFormError(msg);
      toast.error(msg);
      // Preserve requestId intentionally so immediate retry reuses the same idempotency key!
    } finally {
      mutationLock.current = false;
      setBusy(false);
    }
  };

  const handleConfirmPublish = async () => {
    if (!activeVersion || busy || mutationLock.current || hasUnsavedChanges) return;
    setFormError("");
    try {
      if (readinessErrors.length > 0) {
        throw new Error(readinessErrors[0]);
      }
      mutationLock.current = true;
      setBusy(true);
      const published = await saveTemplateVersion("publish", {
        request_id: requestId,
        tenant_id: activeVersion.tenant_id,
        template_id: activeVersion.id,
        expected_revision: activeVersion.current_revision,
      });
      setConfirmPublishOpen(false);
      setRequestId(crypto.randomUUID());
      onSaved(published, "publish");
      toast.success(`Template "${published.title}" published (v${published.published_revision}).`);
      if (returnToCreate && onReturnToCreateMeeting) {
        onReturnToCreateMeeting();
      } else {
        onClose();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Publishing failed. Retry.";
      setFormError(msg);
      toast.error(msg);
      setConfirmPublishOpen(false);
    } finally {
      mutationLock.current = false;
      setBusy(false);
    }
  };

  const canPublish =
    editorMode === "edit" &&
    Boolean(activeVersion) &&
    activeVersion?.state === "draft" &&
    !hasUnsavedChanges &&
    readinessErrors.length === 0 &&
    !busy;

  const statusPill = useMemo(() => {
    if (!activeVersion) return { label: "New Blank Draft", bg: "#eef2ff", color: "#3730a3" };
    if (activeVersion.state === "published") {
      return { label: `Published v${activeVersion.published_revision ?? activeVersion.revision}`, bg: "#ecfdf5", color: "#047857" };
    }
    if (activeVersion.published_revision !== null) {
      return {
        label: `Draft v${activeVersion.current_revision} (Published v${activeVersion.published_revision})`,
        bg: "#fffbeb",
        color: "#b45309",
      };
    }
    return { label: `Draft v${activeVersion.current_revision}`, bg: "#f1f5f9", color: "#334155" };
  }, [activeVersion]);

  const modalTitle =
    editorMode === "create"
      ? "Create Meeting Template"
      : editorMode === "edit"
        ? `Edit Meeting Template${title ? ` — ${title}` : ""}`
        : `View Meeting Template${title ? ` — ${title}` : ""}`;

  return (
    <>
      <AppModal
        open={open}
        title={modalTitle}
        subtitle="Configure the steps, sections, and fields used when organizers schedule meetings from this template."
        fullPage
        onClose={requestClose}
        footer={
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", gap: 12 }}>
            <Button variant="secondary" size="md" disabled={busy} onClick={requestClose}>
              {editorMode === "view" ? "Close" : "Cancel"}
            </Button>

            {editorMode !== "view" && (
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <Button
                  variant="secondary"
                  size="md"
                  disabled={busy}
                  loading={busy}
                  onClick={() => void handleSaveDraft()}
                >
                  {activeVersion ? "Save Revision" : "Save Draft"}
                </Button>
                <Button
                  variant="primary"
                  size="md"
                  leadingIcon={Send}
                  disabled={!canPublish}
                  title={
                    hasUnsavedChanges
                      ? "Save your draft changes before publishing"
                      : readinessErrors[0] ??
                        (activeVersion?.state === "published"
                          ? "Latest revision is already published"
                          : "Publish this template revision for meeting creation")
                  }
                  onClick={() => setConfirmPublishOpen(true)}
                >
                  Publish Template
                </Button>
              </div>
            )}
          </div>
        }
      >
        <div style={{ display: "grid", gap: 16 }}>
          {formError && (
            <p
              role="alert"
              style={{
                margin: 0,
                padding: "10px 14px",
                borderRadius: 8,
                background: "#fef2f2",
                color: "#b91c1c",
                fontSize: 13,
                border: "1px solid #fecaca",
              }}
            >
              {formError}
            </p>
          )}

          {/* Top Metadata Bar */}
          <div
            style={{
              border: "1px solid var(--border)",
              borderRadius: 12,
              padding: 14,
              background: "var(--surface)",
              display: "grid",
              gap: 12,
            }}
          >
            <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span
                  style={{
                    fontSize: 11.5,
                    fontWeight: 700,
                    padding: "3px 9px",
                    borderRadius: 6,
                    background: statusPill.bg,
                    color: statusPill.color,
                  }}
                >
                  {statusPill.label}
                </span>
                <span style={{ fontSize: 12, color: "var(--muted-foreground)" }}>
                  {builderDef.steps.length} step{builderDef.steps.length === 1 ? "" : "s"} configured
                </span>
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                {editorMode !== "view" && (
                  <Button
                    variant="secondary"
                    size="sm"
                    leadingIcon={LayoutTemplate}
                    disabled={busy}
                    onClick={() => setTemplatesTrayOpen((o) => !o)}
                  >
                    Templates
                  </Button>
                )}
                <Button
                  variant="secondary"
                  size="sm"
                  leadingIcon={Eye}
                  disabled={builderDef.steps.length === 0}
                  onClick={() => setPreviewOpen(true)}
                >
                  Preview
                </Button>
              </div>
            </div>

            {templatesTrayOpen && editorMode !== "view" && (
              <div
                style={{
                  border: "1px solid var(--border)",
                  borderRadius: 10,
                  padding: 12,
                  background: "var(--background)",
                  display: "grid",
                  gap: 10,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span style={{ fontSize: 13, fontWeight: 650 }}>Apply a Starter Template Layout</span>
                  <Button variant="secondary" size="sm" onClick={() => setTemplatesTrayOpen(false)}>
                    Close
                  </Button>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  <Button variant="primary" size="sm" onClick={handleApplyClassicStarter}>
                    Board Meeting (5-Step Classic)
                  </Button>
                  {availableTemplates.slice(0, 6).map((tpl) => (
                    <Button
                      key={tpl.id}
                      variant="secondary"
                      size="sm"
                      onClick={() => void handleApplyExistingStarter(tpl)}
                    >
                      {tpl.title} (v{tpl.published_revision ?? tpl.revision})
                    </Button>
                  ))}
                </div>
              </div>
            )}

            <div
              style={{
                display: "grid",
                gridTemplateColumns: scopeOptions.length > 1 ? "1.3fr 1fr 1fr" : "1.3fr 1fr",
                gap: 12,
              }}
            >
              <AppTextField
                id="v3-template-name"
                label="Template Name"
                required
                placeholder="e.g. Board of Directors Meeting"
                value={title}
                disabled={isReadOnly}
                onChange={(v) => { setTitle(v); setFormError(""); }}
              />
              <AppTextField
                id="v3-template-key"
                label="Template Key"
                required
                placeholder="e.g. board_meeting"
                helper={activeVersion ? "Template key cannot be changed after creation" : "Lowercase key (e.g. board_meeting)"}
                value={templateKey}
                disabled={isReadOnly || Boolean(activeVersion)}
                onChange={(v) => { setTemplateKey(v); setFormError(""); }}
              />
              {scopeOptions.length > 1 && (
                <AppSelectField
                  id="v3-template-scope"
                  label="Owner Scope"
                  value={scopeValue}
                  disabled={isReadOnly || Boolean(activeVersion)}
                  onChange={setScopeValue}
                  options={scopeOptions}
                />
              )}
            </div>

            <AppTextField
              id="v3-template-description"
              label="Description"
              placeholder="Summarize when organizers should select this template"
              value={description}
              disabled={isReadOnly}
              onChange={setDescription}
            />
          </div>

          {/* Horizontal V3 Stepper + Step Management Row */}
          <nav
            className="wiz-stepper wiz-stepper--scrollable"
            aria-label="Template steps"
            style={{ borderRadius: 12, border: "1px solid var(--border)" }}
          >
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
              <ol className="wiz-stepper__rail" style={{ flex: "1 1 320px", minWidth: 0, width: "100%" }}>
                {builderDef.steps.length === 0 ? (
                  <li style={{ fontSize: 12.5, color: "var(--muted-foreground)", padding: "6px 4px" }}>
                    Meeting Steps (0 configured)
                  </li>
                ) : (
                  builderDef.steps.map((step, idx) => {
                    const isActive = idx === activeStepIndex;
                    const StepIcon = resolveTemplateIcon(step.iconKey);
                    return (
                      <li key={step.id} className="wiz-stepper__item">
                        {idx > 0 && (
                          <span className="wiz-stepper__conn" aria-hidden="true">
                            <span className="wiz-stepper__conn-line" />
                          </span>
                        )}
                        <button
                          type="button"
                          className={`wiz-stepper__card ${isActive ? "wiz-stepper__card--active" : "wiz-stepper__card--completed"}`}
                          style={{ flexShrink: 0 }}
                          onClick={() => setActiveStepIndex(idx)}
                          aria-current={isActive ? "step" : undefined}
                          aria-label={`Step ${idx + 1}: ${step.title}`}
                          title={step.title}
                        >
                          <span className="wiz-stepper__icon" aria-hidden="true">
                            <StepIcon size={13} strokeWidth={2} />
                          </span>
                          <span className="wiz-stepper__body">
                            <span className="wiz-stepper__step-num">Step {idx + 1}</span>
                            <span className="wiz-stepper__title">{step.shortTitle || step.title}</span>
                          </span>
                        </button>
                      </li>
                    );
                  })
                )}
              </ol>

              {editorMode !== "view" && (
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                  <Button
                    variant="secondary"
                    size="sm"
                    leadingIcon={ArrowUpDown}
                    disabled={builderDef.steps.length < 2 || busy}
                    onClick={() => setReorderOpen(true)}
                  >
                    Reorder Steps
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    leadingIcon={Plus}
                    disabled={builderDef.steps.length >= 20 || busy}
                    onClick={() => setAddStepOpen(true)}
                  >
                    Add Step
                  </Button>
                </div>
              )}
            </div>
          </nav>

          {/* Active Step Full-Width Workspace */}
          {builderDef.steps.length === 0 ? (
            <div
              style={{
                border: "1px dashed var(--border)",
                borderRadius: 12,
                padding: "36px 24px",
                background: "var(--surface)",
                textAlign: "center",
                display: "grid",
                gap: 12,
                justifyItems: "center",
              }}
            >
              <Layers size={30} style={{ color: "var(--primary)" }} aria-hidden="true" />
              <div style={{ fontSize: 16, fontWeight: 650, color: "var(--foreground)" }}>
                Start Building Your Meeting Template
              </div>
              <p style={{ margin: 0, maxWidth: 520, fontSize: 13.5, color: "var(--muted-foreground)", lineHeight: 1.55 }}>
                This blank template starts with zero steps. Add individual workflow steps from the 41-option library, create a custom step, or load a starter layout.
              </p>
              {editorMode !== "view" && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 4 }}>
                  <Button variant="primary" size="md" leadingIcon={Plus} onClick={() => setAddStepOpen(true)}>
                    Add Step
                  </Button>
                  <Button variant="secondary" size="md" leadingIcon={LayoutTemplate} onClick={handleApplyClassicStarter}>
                    Load 5-Step Board Starter
                  </Button>
                </div>
              )}
            </div>
          ) : activeStep ? (
            <div className="wiz-form-body" style={{ display: "grid", gap: 16 }}>
              {/* Active Step Metadata Controls */}
              <div
                style={{
                  border: "1px solid var(--border)",
                  borderRadius: 12,
                  padding: "12px 14px",
                  background: "var(--surface)",
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "flex-end",
                  justifyContent: "space-between",
                  gap: 12,
                }}
              >
                <div style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr", gap: 12, flex: 1, minWidth: 280 }}>
                  <AppTextField
                    id={`builder-step-title-${activeStep.id}`}
                    label={`Step ${activeStepIndex + 1} Title`}
                    required
                    value={activeStep.title}
                    disabled={isReadOnly}
                    onChange={(v) => handleUpdateActiveStepMeta({ title: v })}
                  />
                  <AppTextField
                    id={`builder-step-short-${activeStep.id}`}
                    label="Short Stepper Label"
                    value={activeStep.shortTitle}
                    disabled={isReadOnly}
                    onChange={(v) => handleUpdateActiveStepMeta({ shortTitle: v })}
                  />
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ fontSize: 11.5, padding: "4px 8px", borderRadius: 6, background: "var(--surface-raised)", color: "var(--muted-foreground)" }}>
                    {activeStep.catalogId} · {PHASE_LABELS[activeStep.phase]}
                  </span>
                  {activeStep.capabilityStatus === "partial" && (
                    <span style={{ fontSize: 11.5, fontWeight: 600, padding: "4px 8px", borderRadius: 6, background: "#fffbeb", color: "#b45309" }}>
                      Planning metadata
                    </span>
                  )}
                  {editorMode !== "view" && (
                    <Button
                      variant="tertiary"
                      size="sm"
                      leadingIcon={Trash2}
                      onClick={handleRemoveActiveStep}
                    >
                      Remove Step
                    </Button>
                  )}
                </div>
              </div>

              {/* Integrated interactive component notice */}
              {COMPONENT_DESCRIPTIONS[activeStep.componentId] && (
                <div
                  style={{
                    border: "1px solid color-mix(in srgb, var(--primary) 28%, transparent)",
                    borderRadius: 10,
                    padding: "12px 14px",
                    background: "color-mix(in srgb, var(--primary) 6%, transparent)",
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    fontSize: 13,
                    color: "var(--foreground)",
                  }}
                >
                  <CheckCircle2 size={16} style={{ color: "var(--primary)", flexShrink: 0 }} aria-hidden="true" />
                  <span>{COMPONENT_DESCRIPTIONS[activeStep.componentId]}</span>
                </div>
              )}

              {/* Active Step Sections (.wiz-section matching Create Meeting UI) */}
              {activeStep.sections.map((section, secIdx) => {
                const SectionIcon = resolveTemplateIcon(section.iconKey);
                return (
                  <div key={section.id} className="wiz-section">
                    <div className="wiz-section__header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <span className="wiz-section__icon" aria-hidden="true">
                          <SectionIcon size={14} strokeWidth={2} />
                        </span>
                        <div>
                          <div className="wiz-section__title">{section.title}</div>
                          {section.description && <div className="wiz-section__desc">{section.description}</div>}
                        </div>
                      </div>
                      {editorMode !== "view" && (
                        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                          <Button
                            variant="secondary"
                            size="sm"
                            aria-label={`Move section ${section.title} up`}
                            disabled={secIdx === 0}
                            onClick={() => handleMoveSection(secIdx, -1)}
                          >
                            <ArrowUp size={13} aria-hidden="true" />
                          </Button>
                          <Button
                            variant="secondary"
                            size="sm"
                            aria-label={`Move section ${section.title} down`}
                            disabled={secIdx === activeStep.sections.length - 1}
                            onClick={() => handleMoveSection(secIdx, 1)}
                          >
                            <ArrowDown size={13} aria-hidden="true" />
                          </Button>
                          <Button
                            variant="secondary"
                            size="sm"
                            leadingIcon={Pencil}
                            onClick={() =>
                              setSectionModalState({
                                open: true,
                                mode: "edit",
                                stepId: activeStep.id,
                                section,
                              })
                            }
                          >
                            Edit Section
                          </Button>
                          {activeStep.sections.length > 0 && (
                            <Button
                              variant="tertiary"
                              size="sm"
                              aria-label={`Remove section ${section.title}`}
                              disabled={section.fields.some((f) => f.locked)}
                              title={
                                section.fields.some((f) => f.locked)
                                  ? "Contains mandatory workflow bindings"
                                  : `Remove section ${section.title}`
                              }
                              onClick={() => handleRemoveSection(section.id)}
                            >
                              <Trash2 size={13} aria-hidden="true" />
                            </Button>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="wiz-section__body">
                      {section.fields.length === 0 ? (
                        <div style={{ padding: "14px 12px", borderRadius: 8, border: "1px dashed var(--border)", color: "var(--muted-foreground)", fontSize: 12.5 }}>
                          No custom form fields in this section yet.
                        </div>
                      ) : (
                        <div className="entry-form__grid">
                          {section.fields.map((field, fIdx) => (
                            <div
                              key={field.id}
                              className={field.width === "full" ? "entry-form__field entry-form__field--span" : "entry-form__field"}
                              style={{
                                border: "1px solid var(--border)",
                                borderRadius: 10,
                                padding: "10px 12px",
                                background: "var(--background)",
                                display: "flex",
                                justifyContent: "space-between",
                                alignItems: "flex-start",
                                gap: 10,
                              }}
                            >
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, marginBottom: 4 }}>
                                  <span style={{ fontSize: 13.5, fontWeight: 650, color: "var(--foreground)" }}>
                                    {field.label}
                                    {field.required && <span style={{ color: "#dc2626" }}> *</span>}
                                  </span>
                                  <span style={{ fontSize: 11, padding: "1px 6px", borderRadius: 4, background: "var(--surface-raised)", color: "var(--muted-foreground)" }}>
                                    {field.uiType}
                                  </span>
                                  <span style={{ fontSize: 11, padding: "1px 6px", borderRadius: 4, background: "var(--surface-raised)", color: "var(--muted-foreground)" }}>
                                    {field.width === "full" ? "Full width" : "Half width"}
                                  </span>
                                  {field.condition && (
                                    <span style={{ fontSize: 11, padding: "1px 6px", borderRadius: 4, background: "#eef2ff", color: "#3730a3" }}>
                                      Conditional
                                    </span>
                                  )}
                                </div>
                                <div style={{ fontSize: 11.5, color: "var(--muted-foreground)" }}>
                                  Key: <code>{field.key}</code>
                                  {field.helper ? ` · ${field.helper}` : ""}
                                </div>
                              </div>

                              {editorMode !== "view" && (
                                <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                                  <Button
                                    variant="secondary"
                                    size="sm"
                                    aria-label={`Move ${field.label} earlier`}
                                    disabled={fIdx === 0}
                                    onClick={() => handleMoveFieldInSection(section.id, fIdx, -1)}
                                  >
                                    <ArrowLeft size={12} aria-hidden="true" />
                                  </Button>
                                  <Button
                                    variant="secondary"
                                    size="sm"
                                    aria-label={`Move ${field.label} later`}
                                    disabled={fIdx === section.fields.length - 1}
                                    onClick={() => handleMoveFieldInSection(section.id, fIdx, 1)}
                                  >
                                    <ArrowRight size={12} aria-hidden="true" />
                                  </Button>
                                  <Button
                                    variant="secondary"
                                    size="sm"
                                    aria-label={`Edit field ${field.label}`}
                                    onClick={() =>
                                      setFieldModalState({
                                        open: true,
                                        mode: "edit",
                                        stepId: activeStep.id,
                                        sectionId: section.id,
                                        field,
                                      })
                                    }
                                  >
                                    <Pencil size={12} aria-hidden="true" />
                                  </Button>
                                  <Button
                                    variant="tertiary"
                                    size="sm"
                                    aria-label={`Remove field ${field.label}`}
                                    disabled={Boolean(field.locked)}
                                    title={
                                      field.locked
                                        ? "Mandatory workflow binding cannot be removed"
                                        : `Remove field ${field.label}`
                                    }
                                    onClick={() => handleRemoveField(section.id, field.id)}
                                  >
                                    <Trash2 size={12} aria-hidden="true" />
                                  </Button>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}

                      {editorMode !== "view" && (
                        <div style={{ marginTop: 12 }}>
                          <Button
                            variant="secondary"
                            size="sm"
                            leadingIcon={Plus}
                            onClick={() =>
                              setFieldModalState({
                                open: true,
                                mode: "create",
                                stepId: activeStep.id,
                                sectionId: section.id,
                                field: null,
                              })
                            }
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
                    onClick={() =>
                      setSectionModalState({
                        open: true,
                        mode: "create",
                        stepId: activeStep.id,
                        section: null,
                      })
                    }
                  >
                    Add Section
                  </Button>
                </div>
              )}
            </div>
          ) : null}
        </div>
      </AppModal>

      {/* Sub-modals */}
      <AddStepModal
        open={addStepOpen}
        existingSteps={builderDef.steps}
        onClose={() => setAddStepOpen(false)}
        onAddStep={handleAddStep}
      />

      <ReorderStepsModal
        open={reorderOpen}
        steps={builderDef.steps}
        onClose={() => setReorderOpen(false)}
        onApply={(reordered) => {
          const activeId = activeStep?.id;
          setBuilderDef((prev) => ({ ...prev, steps: reordered }));
          const nextIdx = activeId ? reordered.findIndex((s) => s.id === activeId) : 0;
          setActiveStepIndex(nextIdx >= 0 ? nextIdx : 0);
        }}
      />

      <EditSectionModal
        open={sectionModalState.open}
        mode={sectionModalState.mode}
        initialSection={sectionModalState.section}
        onClose={() => setSectionModalState((prev) => ({ ...prev, open: false }))}
        onSave={handleSaveSection}
      />

      <EditFieldModal
        open={fieldModalState.open}
        mode={fieldModalState.mode}
        steps={builderDef.steps}
        sourceStepId={fieldModalState.stepId}
        sourceSectionId={fieldModalState.sectionId}
        initialField={fieldModalState.field}
        onClose={() => setFieldModalState((prev) => ({ ...prev, open: false }))}
        onSave={handleSaveField}
      />

      {previewOpen && (
        <DynamicMeetingWizard
          open={previewOpen}
          mode="preview"
          templateMeta={{
            templateId: activeVersion?.id,
            templateKey: templateKey || "preview_template",
            templateTitle: title || "Untitled Template Preview",
            templateRevision: activeVersion?.revision ?? 1,
          }}
          definition={builderDef}
          onClose={() => setPreviewOpen(false)}
        />
      )}

      {confirmDiscardOpen && (
        <SConfirmModal
          title="Discard unsaved changes?"
          message="Are you sure you want to close without saving your meeting template changes?"
          confirmLabel="Discard Changes"
          danger
          onClose={() => setConfirmDiscardOpen(false)}
          onConfirm={() => {
            setConfirmDiscardOpen(false);
            onClose();
          }}
        />
      )}

      {confirmPublishOpen && activeVersion && (
        <SConfirmModal
          title="Publish Meeting Template"
          message={`Publish "${activeVersion.title}" draft revision v${activeVersion.current_revision}? Published templates become available when creating new meetings.`}
          confirmLabel="Publish Template"
          onClose={() => setConfirmPublishOpen(false)}
          onConfirm={() => void handleConfirmPublish()}
        />
      )}
    </>
  );
}
