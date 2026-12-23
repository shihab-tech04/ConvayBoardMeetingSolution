import React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  CheckCircle2,
  ChevronRight,
  Eye,
  FolderPlus,
  Layers,
  LayoutTemplate,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  Settings2,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { AppModal } from "../../../components/modals/AppModal";
import { SConfirmModal } from "../../../components/modals/SConfirmModal";
import { Button } from "../../../components/buttons/Button";
import { IconButton } from "../../../components/buttons/IconButton";
import { AppTextField } from "../../../components/forms/AppTextField";
import { AppSelectField } from "../../../components/forms/AppSelectField";
import { AppSearchField } from "../../../components/forms/AppSearchField";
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
  sanitizeSqlId,
  serializeToSqlDefinition,
  type TemplateBuilderDefinition,
  type TemplateBuilderField,
  type TemplateBuilderSection,
  type TemplateBuilderStep,
  type TemplateFieldWidget,
} from "../templateEngine/templateSchema";
import { validateTemplatePublishReadiness } from "../templateEngine/templateDependencies";
import { DynamicMeetingWizard } from "../../return-register/DynamicMeetingWizard";
import { AddStepModal } from "./AddStepModal";
import { ReorderStepsModal } from "./ReorderStepsModal";
import { EditSectionModal } from "./EditSectionModal";
import { EditFieldModal } from "./EditFieldModal";
import { resolveTemplateIcon } from "./templateIcons";

export interface CopyStarterConfig {
  sourceTemplateId: string | null;
  sourceTemplateRevision?: number | null;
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
  templatesLoading?: boolean;
  templatesError?: string;
  onRetryTemplates?: () => void;
  templateScopeLabels?: Record<string, string>;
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

/** Deterministic key-sorted JSON serialization for comparing SQL readback definitions. */
function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
}

/** Read PR #447's optional source_template_revision without editing meetingTemplateControl.ts. */
function readSourceTemplateRevision(version: MeetingTemplateVersion | null | undefined): number | null {
  if (!version || !version.source_template_id) return null;
  const raw = (version as { source_template_revision?: unknown }).source_template_revision;
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 1 ? raw : null;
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

const WIDGET_LABELS: Record<TemplateFieldWidget, string> = {
  text: "Short Text",
  textarea: "Multi-line Text",
  number: "Number",
  date: "Date",
  time: "Time",
  datetime: "Date & Time",
  email: "Email Address",
  phone: "Phone Number",
  select: "Dropdown Select",
  multiselect: "Multi-Select",
  "searchable-select": "Searchable Select",
  radio: "Radio Choice",
  checkbox: "Checkbox",
  toggle: "Toggle Switch",
  file: "File Attachment",
};

export function TemplateBuilderModal({
  open,
  mode,
  initialTemplate,
  initialCopyStarter,
  ownerScopeTenantId,
  scopeOptions,
  availableTemplates,
  templatesLoading = false,
  templatesError,
  onRetryTemplates,
  templateScopeLabels,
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
  const [sourceTemplateRevision, setSourceTemplateRevision] = useState<number | null>(
    initialCopyStarter?.sourceTemplateId
      ? (initialCopyStarter.sourceTemplateRevision ?? null)
      : readSourceTemplateRevision(initialTemplate),
  );
  const [title, setTitle] = useState("");
  const [templateKey, setTemplateKey] = useState("");
  const [description, setDescription] = useState("");
  const [scopeValue, setScopeValue] = useState<string>(ownerScopeTenantId ?? "__global__");
  const [builderDef, setBuilderDef] = useState<TemplateBuilderDefinition>({ steps: [] });
  const [activeStepIndex, setActiveStepIndex] = useState(0);
  const [initialSnapshot, setInitialSnapshot] = useState("");

  const [requestId, setRequestId] = useState<string>(() => crypto.randomUUID());
  const pendingRequestRef = useRef<{ signature: string; id: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const [staleSourceError, setStaleSourceError] = useState(false);
  const [reloadingSource, setReloadingSource] = useState(false);
  const mutationLock = useRef(false);

  // Sub-modals & UI states
  const [addStepOpen, setAddStepOpen] = useState(false);
  const [reorderOpen, setReorderOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [templatesTrayOpen, setTemplatesTrayOpen] = useState(false);
  const [templateSearch, setTemplateSearch] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [selectedRevision, setSelectedRevision] = useState<string>("");
  const [loadingRevision, setLoadingRevision] = useState(false);
  const [stepOptionsOpen, setStepOptionsOpen] = useState(false);
  const [keyTouched, setKeyTouched] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [confirmPublishOpen, setConfirmPublishOpen] = useState(false);
  const [confirmLoadRevision, setConfirmLoadRevision] = useState<number | null>(null);
  const loadSeqRef = useRef(0);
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
    if (!open) {
      loadSeqRef.current += 1;
      setLoadingRevision(false);
      setConfirmLoadRevision(null);
      return;
    }
    loadSeqRef.current += 1;
    setEditorMode(mode);
    setActiveVersion(initialTemplate);
    setFormError("");
    setStaleSourceError(false);
    setReloadingSource(false);
    setTemplatesTrayOpen(false);
    setTemplateSearch("");
    setAdvancedOpen(false);
    setStepOptionsOpen(false);
    setPreviewOpen(false);
    setConfirmDiscardOpen(false);
    setConfirmPublishOpen(false);
    setConfirmLoadRevision(null);
    setRequestId(crypto.randomUUID());
    pendingRequestRef.current = null;
    mutationLock.current = false;

    if (initialTemplate) {
      const hydrated = hydrateFromSqlDefinition(initialTemplate.definition);
      const nextScope = initialTemplate.tenant_id ?? "__global__";
      const validSourceId = initialTemplate.source_template_id ?? null;
      const validSourceRev = readSourceTemplateRevision(initialTemplate);
      setTitle(initialTemplate.title);
      setTemplateKey(initialTemplate.template_key);
      setKeyTouched(true);
      setDescription(initialTemplate.description ?? "");
      setScopeValue(nextScope);
      setBuilderDef(hydrated);
      setSourceTemplateId(validSourceId);
      setSourceTemplateRevision(validSourceRev);
      setSelectedRevision(String(initialTemplate.revision));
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
      const hasPinnedSource =
        Boolean(initialCopyStarter.sourceTemplateId) &&
        typeof initialCopyStarter.sourceTemplateRevision === "number" &&
        Number.isSafeInteger(initialCopyStarter.sourceTemplateRevision) &&
        initialCopyStarter.sourceTemplateRevision >= 1;
      setTitle(initialCopyStarter.suggestedTitle);
      setTemplateKey(initialCopyStarter.suggestedKey);
      setKeyTouched(true);
      setDescription(initialCopyStarter.description);
      setScopeValue(nextScope);
      setBuilderDef(initialCopyStarter.definition);
      setSourceTemplateId(hasPinnedSource ? initialCopyStarter.sourceTemplateId : null);
      setSourceTemplateRevision(
        hasPinnedSource ? (initialCopyStarter.sourceTemplateRevision ?? null) : null,
      );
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
      setKeyTouched(false);
      setDescription("");
      setScopeValue(nextScope);
      setBuilderDef(blank);
      setSourceTemplateId(null);
      setSourceTemplateRevision(null);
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

  useEffect(() => {
    if (!open || activeVersion) return;
    if (scopeOptions.length > 0 && !scopeOptions.some((o) => o.value === scopeValue)) {
      setScopeValue(ownerScopeTenantId ?? scopeOptions[0].value);
    }
  }, [open, activeVersion, scopeOptions, scopeValue, ownerScopeTenantId]);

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

  const filteredStarterTemplates = useMemo(() => {
    const q = templateSearch.trim().toLowerCase();
    if (!q) return availableTemplates;
    return availableTemplates.filter((tpl) => {
      const scopeKey = tpl.tenant_id ?? "__global__";
      const scopeName = (templateScopeLabels?.[scopeKey] ?? (tpl.tenant_id ? "Company Workspace" : "Global Starter")).toLowerCase();
      return (
        tpl.title.toLowerCase().includes(q) ||
        tpl.template_key.toLowerCase().includes(q) ||
        (tpl.description ?? "").toLowerCase().includes(q) ||
        scopeName.includes(q)
      );
    });
  }, [availableTemplates, templateSearch, templateScopeLabels]);

  const requestClose = useCallback(() => {
    if (busy) return;
    if (hasUnsavedChanges) {
      setConfirmDiscardOpen(true);
    } else {
      onClose();
    }
  }, [busy, hasUnsavedChanges, onClose]);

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
    setSourceTemplateId(null);
    setSourceTemplateRevision(null);
    setStaleSourceError(false);
    setFormError("");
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
    if (busy || loadingRevision) return;
    const seq = ++loadSeqRef.current;
    setBusy(true);
    try {
      const isGlobalStarter = entry.tenant_id === null;
      const publishedRev =
        isGlobalStarter &&
        typeof entry.published_revision === "number" &&
        Number.isSafeInteger(entry.published_revision) &&
        entry.published_revision >= 1
          ? entry.published_revision
          : null;
      const targetRev = publishedRev ?? entry.published_revision ?? entry.revision;
      const detail = await readManagedTemplate(entry.id, targetRev);
      if (seq !== loadSeqRef.current) return;
      const hydrated = hydrateFromSqlDefinition(detail.definition);
      setBuilderDef(hydrated);
      // Pin both source ID and exact published revision together ONLY for published global starters.
      const isValidPinnedStarter =
        detail.id === entry.id &&
        detail.tenant_id === null &&
        detail.state === "published" &&
        publishedRev !== null &&
        detail.revision === publishedRev &&
        detail.published_revision === publishedRev;
      setSourceTemplateId(isValidPinnedStarter ? detail.id : null);
      setSourceTemplateRevision(isValidPinnedStarter ? detail.revision : null);
      setStaleSourceError(false);
      setFormError("");
      pendingRequestRef.current = null;
      setRequestId(crypto.randomUUID());
      if (editorMode === "create" && !title.trim()) {
        const nextTitle = `${entry.title} Copy`;
        setTitle(nextTitle);
        if (!keyTouched && !activeVersion) {
          setTemplateKey(sanitizeSqlId(nextTitle, "meeting_template"));
        }
      }
      setActiveStepIndex(0);
      setTemplatesTrayOpen(false);
      toast.success(`Loaded layout from "${entry.title}".`);
    } catch (err) {
      if (seq === loadSeqRef.current) {
        toast.error(err instanceof Error ? err.message : "Could not load starter template.");
      }
    } finally {
      if (seq === loadSeqRef.current) setBusy(false);
    }
  };

  const handleReloadPinnedStarter = async () => {
    if (!sourceTemplateId || busy || reloadingSource) return;
    setReloadingSource(true);
    try {
      const latest = await readManagedTemplate(sourceTemplateId);
      if (
        latest.id !== sourceTemplateId ||
        latest.tenant_id !== null ||
        latest.state !== "published" ||
        latest.published_revision === null ||
        latest.revision !== latest.published_revision
      ) {
        setSourceTemplateId(null);
        setSourceTemplateRevision(null);
        setStaleSourceError(false);
        setFormError(
          "The original starter is no longer published. Your edits are still in the editor—save as a new template or choose a different starter.",
        );
        return;
      }
      setSourceTemplateId(latest.id);
      setSourceTemplateRevision(latest.revision);
      setStaleSourceError(false);
      setFormError("");
      pendingRequestRef.current = null;
      setRequestId(crypto.randomUUID());
      toast.success(
        `Starter updated to published v${latest.revision}. Your edits remain in the editor—click Save Draft to continue.`,
      );
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Could not refresh starter revision. Choose a different template or retry.";
      setFormError(msg);
      toast.error(msg);
    } finally {
      setReloadingSource(false);
    }
  };

  const executeLoadRevision = async (rev: number) => {
    if (!activeVersion || busy || loadingRevision) return;
    const seq = ++loadSeqRef.current;
    setLoadingRevision(true);
    setFormError("");
    try {
      const detail = await readManagedTemplate(activeVersion.id, rev);
      if (seq !== loadSeqRef.current) return;
      const hydrated = hydrateFromSqlDefinition(detail.definition);
      setTitle(detail.title);
      setDescription(detail.description ?? "");
      setBuilderDef(hydrated);
      setActiveStepIndex(0);
      toast.success(
        editorMode === "view"
          ? `Loaded template revision v${rev}.`
          : `Loaded revision v${rev} into the editor. Save Draft to create a new revision.`,
      );
    } catch (err) {
      if (seq === loadSeqRef.current) {
        const msg = err instanceof Error ? err.message : `Unable to load revision v${rev}.`;
        setFormError(msg);
        toast.error(msg);
      }
    } finally {
      if (seq === loadSeqRef.current) setLoadingRevision(false);
    }
  };

  const handleLoadRevision = async () => {
    if (!activeVersion || busy || loadingRevision) return;
    const rev = Number(selectedRevision);
    if (!Number.isSafeInteger(rev) || rev < 1 || rev > activeVersion.current_revision) return;
    if (editorMode === "edit" && hasUnsavedChanges) {
      setConfirmLoadRevision(rev);
      return;
    }
    await executeLoadRevision(rev);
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
        setAdvancedOpen(true);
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

      const hasPinnedSource =
        Boolean(sourceTemplateId) &&
        typeof sourceTemplateRevision === "number" &&
        Number.isSafeInteger(sourceTemplateRevision) &&
        sourceTemplateRevision >= 1;
      const action: "create" | "copy" | "revise" = activeVersion
        ? "revise"
        : hasPinnedSource && resolvedTenantId !== null
          ? "copy"
          : "create";

      const payloadWithoutRequestId: Record<string, unknown> & {
        tenant_id?: string | null;
        definition: typeof sqlDef;
      } = activeVersion
        ? {
            tenant_id: activeVersion.tenant_id,
            template_id: activeVersion.id,
            expected_revision: activeVersion.current_revision,
            title: cleanTitle,
            description: description.trim(),
            definition: sqlDef,
          }
        : action === "copy"
          ? {
              tenant_id: resolvedTenantId,
              source_template_id: sourceTemplateId,
              source_template_revision: sourceTemplateRevision,
              template_key: templateKey.trim(),
              title: cleanTitle,
              description: description.trim(),
              definition: sqlDef,
            }
          : {
              tenant_id: resolvedTenantId,
              template_key: templateKey.trim(),
              title: cleanTitle,
              description: description.trim(),
              definition: sqlDef,
            };

      const signature = canonicalJson({ action, payload: payloadWithoutRequestId });
      const effectiveRequestId =
        pendingRequestRef.current && pendingRequestRef.current.signature === signature
          ? pendingRequestRef.current.id
          : requestId && !pendingRequestRef.current
            ? requestId
            : crypto.randomUUID();
      pendingRequestRef.current = { signature, id: effectiveRequestId };
      if (effectiveRequestId !== requestId) {
        setRequestId(effectiveRequestId);
      }

      const payload = {
        request_id: effectiveRequestId,
        ...payloadWithoutRequestId,
      };

      mutationLock.current = true;
      setBusy(true);
      setStaleSourceError(false);
      const saved = await saveTemplateVersion(action, payload);
      const hydratedSaved = hydrateFromSqlDefinition(saved.definition);
      const savedSnapshot = buildSnapshot({
        title: saved.title,
        templateKey: saved.template_key,
        description: saved.description ?? "",
        scopeValue: saved.tenant_id ?? "__global__",
        definition: hydratedSaved,
      });

      const nextRequestId = crypto.randomUUID();
      pendingRequestRef.current = null;
      setRequestId(nextRequestId);
      const savedSourceRev = readSourceTemplateRevision(saved);
      setActiveVersion(saved);
      setSourceTemplateId(saved.source_template_id ?? null);
      setSourceTemplateRevision(
        saved.source_template_id ? (savedSourceRev ?? sourceTemplateRevision ?? null) : null,
      );
      setSelectedRevision(String(saved.revision));
      setEditorMode("edit");
      setInitialSnapshot(savedSnapshot);
      onSaved(saved, action);

      const provenanceMismatch =
        action === "copy" &&
        savedSourceRev !== null &&
        savedSourceRev !== sourceTemplateRevision;
      if (
        action === "copy" &&
        (canonicalJson(saved.definition) !== canonicalJson(sqlDef) || provenanceMismatch)
      ) {
        // SQL copy either returned the original starter layout without edits or a different source revision.
        // Keep the user's edited draft in the editor and keep Publish disabled until saved as v2.
        const msg = provenanceMismatch
          ? `Template draft v${saved.revision} was created, but the server reported starter revision v${savedSourceRev} instead of v${sourceTemplateRevision}. Your edits are still in the editor—review before publishing.`
          : `Template draft v${saved.revision} was created from the starter, but the server returned the original starter layout without your edits. Your edits are still in the editor—click Save Draft again to save them as revision v${saved.revision + 1}.`;
        setFormError(msg);
        toast.error(msg);
        return;
      }

      setBuilderDef(hydratedSaved);
      toast.success(`Template draft v${saved.revision} saved.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unable to save meeting template.";
      setFormError(msg);
      const isStaleSource =
        !activeVersion &&
        Boolean(sourceTemplateId) &&
        /starter changed|starter revision required|published starter revision not found|published convay starter template not found/i.test(
          msg,
        );
      setStaleSourceError(isStaleSource);
      toast.error(msg);
      if (err instanceof Error && err.name === "TemplateMutationRejected") {
        // SQL definitively rejected this request; rotate the idempotency key for the next attempt.
        pendingRequestRef.current = null;
        setRequestId(crypto.randomUUID());
      }
      // Otherwise preserve pendingRequestRef/requestId so an immediate identical retry replays safely.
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
      const publishBody = {
        tenant_id: activeVersion.tenant_id,
        template_id: activeVersion.id,
        expected_revision: activeVersion.current_revision,
      };
      const signature = canonicalJson({ action: "publish", payload: publishBody });
      const effectiveRequestId =
        pendingRequestRef.current && pendingRequestRef.current.signature === signature
          ? pendingRequestRef.current.id
          : requestId && !pendingRequestRef.current
            ? requestId
            : crypto.randomUUID();
      pendingRequestRef.current = { signature, id: effectiveRequestId };
      if (effectiveRequestId !== requestId) {
        setRequestId(effectiveRequestId);
      }
      mutationLock.current = true;
      setBusy(true);
      const published = await saveTemplateVersion("publish", {
        request_id: effectiveRequestId,
        ...publishBody,
      });
      setConfirmPublishOpen(false);
      pendingRequestRef.current = null;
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
      if (err instanceof Error && err.name === "TemplateMutationRejected") {
        pendingRequestRef.current = null;
        setRequestId(crypto.randomUUID());
      }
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

  const statusSummary = useMemo(() => {
    if (!activeVersion) return "New Blank Draft";
    if (activeVersion.state === "published") {
      return `Published v${activeVersion.published_revision ?? activeVersion.revision}`;
    }
    if (activeVersion.published_revision !== null) {
      return `Draft v${activeVersion.current_revision} (Live v${activeVersion.published_revision})`;
    }
    return `Draft v${activeVersion.current_revision}`;
  }, [activeVersion]);

  const modalTitle =
    editorMode === "create"
      ? "Create Meeting Template"
      : editorMode === "edit"
        ? "Edit Meeting Template"
        : "View Meeting Template";

  return (
    <>
      <AppModal
        open={open}
        title={modalTitle}
        fullPage
        onClose={requestClose}
        footer={
          <div className="tpl-builder__footer">
            <Button variant="secondary" size="md" disabled={busy} onClick={requestClose}>
              {editorMode === "view" ? "Close" : "Cancel"}
            </Button>

            {editorMode !== "view" && (
              <div className="tpl-builder__footer-actions">
                <Button
                  variant="secondary"
                  size="md"
                  disabled={busy}
                  loading={busy}
                  onClick={() => void handleSaveDraft()}
                >
                  Save Draft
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
        <div className="tpl-builder__top">
          {/* Simplified Header: Template Name, Templates, Preview & Advanced toggle */}
          <div className="tpl-builder__header">
            <div className="tpl-builder__name-field">
              <AppTextField
                id="v3-template-name"
                label="Template Name"
                required
                placeholder="e.g. Board of Directors Meeting"
                value={title}
                disabled={isReadOnly}
                onChange={(v) => {
                  setTitle(v);
                  setFormError("");
                  if (!activeVersion && !keyTouched) {
                    setTemplateKey(v.trim() ? sanitizeSqlId(v, "meeting_template") : "");
                  }
                }}
              />
            </div>

            <div className="tpl-builder__header-actions">
              {editorMode !== "view" && (
                <Button
                  variant={templatesTrayOpen ? "primary" : "secondary"}
                  size="md"
                  leadingIcon={LayoutTemplate}
                  aria-haspopup="dialog"
                  aria-expanded={templatesTrayOpen}
                  disabled={busy}
                  onClick={() => {
                    setTemplateSearch("");
                    setTemplatesTrayOpen(true);
                  }}
                >
                  Templates
                </Button>
              )}
              <Button
                variant="secondary"
                size="md"
                leadingIcon={Eye}
                disabled={builderDef.steps.length === 0}
                onClick={() => setPreviewOpen(true)}
              >
                Preview
              </Button>
              <Button
                variant={advancedOpen ? "primary" : "tertiary"}
                size="md"
                leadingIcon={Settings2}
                aria-expanded={advancedOpen}
                onClick={() => setAdvancedOpen((o) => !o)}
              >
                Advanced
              </Button>
            </div>
          </div>

          {/* Collapsible Advanced Configuration (technical metadata preserved cleanly) */}
          {advancedOpen && (
            <div className="tpl-builder__panel" role="region" aria-label="Advanced template configuration">
              <div className="tpl-builder__panel-head">
                <span className="tpl-builder__panel-title">Advanced Configuration</span>
                <span className="tpl-builder__panel-meta">
                  {statusSummary}
                  {sourceTemplateId && sourceTemplateRevision !== null
                    ? ` · Source starter v${sourceTemplateRevision}`
                    : ""}
                  {` · ${builderDef.steps.length} step${builderDef.steps.length === 1 ? "" : "s"}`}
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
                  onChange={(v) => {
                    setKeyTouched(true);
                    setTemplateKey(v);
                    setFormError("");
                  }}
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
                <AppTextField
                  id="v3-template-description"
                  label="Description"
                  placeholder="Summarize when organizers should select this template"
                  value={description}
                  disabled={isReadOnly}
                  onChange={setDescription}
                />
              </div>
              {activeVersion && activeVersion.current_revision >= 1 && (
                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", gap: 10 }}>
                  <div style={{ minWidth: 220, flex: "0 1 280px" }}>
                    <AppSelectField
                      id="v3-template-revision-history"
                      label="Revision History"
                      value={selectedRevision || String(activeVersion.revision)}
                      disabled={busy || loadingRevision}
                      onChange={setSelectedRevision}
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
                    onClick={() => void handleLoadRevision()}
                  >
                    Load Revision
                  </Button>
                </div>
              )}
            </div>
          )}

          {/* Approved Horizontal Stepper + Step Controls */}
          <nav
            className="wiz-stepper wiz-stepper--scrollable"
            aria-label="Template steps"
          >
            <div className="tpl-builder__stepper-row">
              <ol className="wiz-stepper__rail tpl-builder__rail">
                {builderDef.steps.length === 0 ? (
                  <li style={{ fontSize: 12.5, color: "var(--color-text-secondary)", padding: "6px 2px" }}>
                    No steps added yet
                  </li>
                ) : (
                  builderDef.steps.map((step, idx) => {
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
                          onClick={() => {
                            setActiveStepIndex(idx);
                            setStepOptionsOpen(false);
                          }}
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
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 16, minWidth: 0 }}>
          {formError && (
            <div
              role="alert"
              style={{
                margin: 0,
                padding: "10px 14px",
                borderRadius: 8,
                background: "var(--color-error-bg)",
                color: "var(--color-error)",
                fontSize: 13,
                border: "1px solid var(--color-error)",
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
              }}
            >
              <span style={{ flex: "1 1 280px" }}>{formError}</span>
              {staleSourceError && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {sourceTemplateId && (
                    <Button
                      variant="secondary"
                      size="sm"
                      leadingIcon={RefreshCw}
                      disabled={busy || reloadingSource}
                      loading={reloadingSource}
                      onClick={() => void handleReloadPinnedStarter()}
                    >
                      Reload Starter
                    </Button>
                  )}
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy || reloadingSource}
                    onClick={() => {
                      setTemplateSearch("");
                      setTemplatesTrayOpen(true);
                    }}
                  >
                    Choose Different Template
                  </Button>
                </div>
              )}
            </div>
          )}

          {/* Active Step Full-Width Workspace (selected step only) */}
          {builderDef.steps.length === 0 ? (
            <div className="tpl-builder__empty">
              <Layers size={28} style={{ color: "var(--color-primary)" }} aria-hidden="true" />
              <div style={{ fontSize: 15.5, fontWeight: 600, color: "var(--color-text-primary)" }}>
                Start Building Your Meeting Template
              </div>
              <p style={{ margin: 0, maxWidth: 480, fontSize: 13, color: "var(--color-text-secondary)", lineHeight: 1.55 }}>
                This blank template starts with zero steps. Use <strong>Add Step</strong> in the step bar above to pick from the 41-option library, or load a starter layout from <strong>Templates</strong>.
              </p>
            </div>
          ) : activeStep ? (
            <div className="wiz-form-body">
              {/* Clean Active Step Header */}
              <div className="tpl-builder__step-bar">
                <div className="tpl-builder__step-title-wrap">
                  <AppTextField
                    id={`builder-step-title-${activeStep.id}`}
                    label={`Step ${activeStepIndex + 1} Title`}
                    required
                    value={activeStep.title}
                    disabled={isReadOnly}
                    onChange={(v) =>
                      handleUpdateActiveStepMeta({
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
                    onClick={() => setStepOptionsOpen((o) => !o)}
                  >
                    Step Options
                  </Button>
                  {editorMode !== "view" && (
                    <Button
                      variant="ghost"
                      size="sm"
                      leadingIcon={Trash2}
                      onClick={handleRemoveActiveStep}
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
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
                    <AppTextField
                      id={`builder-step-short-${activeStep.id}`}
                      label="Short Stepper Label"
                      helper="Shown inside the horizontal step bar (defaults to step title if blank)"
                      value={activeStep.shortTitle}
                      disabled={isReadOnly}
                      onChange={(v) => handleUpdateActiveStepMeta({ shortTitle: v })}
                    />
                    <AppTextField
                      id={`builder-step-desc-${activeStep.id}`}
                      label="Step Description"
                      value={activeStep.description}
                      disabled={isReadOnly}
                      onChange={(v) => handleUpdateActiveStepMeta({ description: v })}
                    />
                  </div>
                </div>
              )}

              {/* Integrated interactive component notice */}
              {COMPONENT_DESCRIPTIONS[activeStep.componentId] && (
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
                  <span>{COMPONENT_DESCRIPTIONS[activeStep.componentId]}</span>
                </div>
              )}

              {/* Active Step Sections (.wiz-section matching Create Meeting UI) */}
              {activeStep.sections.map((section, secIdx) => {
                const SectionIcon = resolveTemplateIcon(section.iconKey);
                return (
                  <div key={section.id} className="wiz-section">
                    <div className="wiz-section__header" style={{ justifyContent: "space-between" }}>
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
                            onClick={() => handleMoveSection(secIdx, -1)}
                          />
                          <IconButton
                            icon={ArrowDown}
                            variant="ghost"
                            size="xs"
                            label={`Move section ${section.title} down`}
                            disabled={secIdx === activeStep.sections.length - 1}
                            onClick={() => handleMoveSection(secIdx, 1)}
                          />
                          <Button
                            variant="ghost"
                            size="xs"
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
                            Edit
                          </Button>
                          {activeStep.sections.length > 0 && (
                            <IconButton
                              icon={Trash2}
                              variant="ghost"
                              size="xs"
                              label={`Remove section ${section.title}`}
                              disabled={section.fields.some((f) => f.locked)}
                              onClick={() => handleRemoveSection(section.id)}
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
                                  {WIDGET_LABELS[field.uiType] ?? field.uiType}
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
                                    onClick={() => handleMoveFieldInSection(section.id, fIdx, -1)}
                                  />
                                  <IconButton
                                    icon={ArrowRight}
                                    variant="ghost"
                                    size="xs"
                                    label={`Move ${field.label} later`}
                                    disabled={fIdx === section.fields.length - 1}
                                    onClick={() => handleMoveFieldInSection(section.id, fIdx, 1)}
                                  />
                                  <IconButton
                                    icon={Pencil}
                                    variant="ghost"
                                    size="xs"
                                    label={`Edit field ${field.label}`}
                                    onClick={() =>
                                      setFieldModalState({
                                        open: true,
                                        mode: "edit",
                                        stepId: activeStep.id,
                                        sectionId: section.id,
                                        field,
                                      })
                                    }
                                  />
                                  <IconButton
                                    icon={Trash2}
                                    variant="ghost"
                                    size="xs"
                                    label={`Remove field ${field.label}`}
                                    disabled={Boolean(field.locked)}
                                    onClick={() => handleRemoveField(section.id, field.id)}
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

      <AppModal
        open={templatesTrayOpen && editorMode !== "view"}
        title="Starter Templates"
        size="md"
        layer="top"
        onClose={() => setTemplatesTrayOpen(false)}
        footer={
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%" }}>
            <span style={{ fontSize: 12, color: "var(--color-text-secondary)" }}>
              {templatesLoading
                ? "Loading authorized templates…"
                : templatesError && availableTemplates.length === 0
                  ? "Unable to load authorized templates"
                  : `${availableTemplates.length} authorized template${availableTemplates.length === 1 ? "" : "s"}`}
            </span>
            <Button variant="secondary" size="sm" onClick={() => setTemplatesTrayOpen(false)}>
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
            <Button variant="primary" size="sm" disabled={busy} onClick={handleApplyClassicStarter}>
              Board Meeting (5-Step Classic)
            </Button>
          </div>

          <AppSearchField
            label="Search authorized templates"
            placeholder="Search by template name, key, or workspace…"
            value={templateSearch}
            onChange={setTemplateSearch}
            size="standard"
          />

          {templatesError && (
            <div
              role="alert"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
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
            ) : filteredStarterTemplates.length === 0 ? (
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
              filteredStarterTemplates.map((tpl) => {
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
                      onClick={() => void handleApplyExistingStarter(tpl)}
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

      {previewOpen && (
        <DynamicMeetingWizard
          open={previewOpen}
          mode="preview"
          templateMeta={{
            templateId: activeVersion?.id,
            templateKey: templateKey || "preview_template",
            templateTitle: title || "Untitled Template Preview",
            templateRevision: activeVersion?.revision ?? 1,
            tenantId: resolvedTenantId,
          }}
          definition={builderDef}
          onClose={() => setPreviewOpen(false)}
        />
      )}

      {confirmDiscardOpen && (
        <SConfirmModal
          layer="top"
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
          layer="top"
          title="Publish Meeting Template"
          message={`Publish "${activeVersion.title}" draft revision v${activeVersion.current_revision}? Published templates become available when creating new meetings.`}
          confirmLabel="Publish Template"
          onClose={() => setConfirmPublishOpen(false)}
          onConfirm={() => void handleConfirmPublish()}
        />
      )}

      {confirmLoadRevision !== null && activeVersion && (
        <SConfirmModal
          layer="top"
          title="Replace unsaved changes with revision?"
          message={`Loading revision v${confirmLoadRevision} will replace your unsaved edits to "${activeVersion.title}".`}
          confirmLabel="Load Revision"
          danger
          onClose={() => setConfirmLoadRevision(null)}
          onConfirm={() => {
            const revToLoad = confirmLoadRevision;
            setConfirmLoadRevision(null);
            void executeLoadRevision(revToLoad);
          }}
        />
      )}
    </>
  );
}
