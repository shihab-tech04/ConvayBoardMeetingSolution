import React from "react";
import { useMemo, useState, useEffect } from "react";
import { Plus, AlertCircle, CheckCircle2, Lock } from "lucide-react";
import { AppModal } from "../../../components/modals/AppModal";
import { Button } from "../../../components/buttons/Button";
import { AppTextField } from "../../../components/forms/AppTextField";
import { AppSearchField } from "../../../components/forms/AppSearchField";
import { AppSelectField } from "../../../components/forms/AppSelectField";
import { AppTextArea } from "../../../components/forms/AppTextArea";
import {
  MEETING_STEP_CATALOG,
  canAddCatalogStep,
  cloneStepFromCatalog,
} from "../templateEngine/meetingStepCatalog";
import {
  PHASE_LABELS,
  STEP_PHASES,
  type StepPhaseId,
  type TemplateBuilderStep,
  type TemplateCatalogOption,
} from "../templateEngine/templateSchema";
import { resolveTemplateIcon } from "./templateIcons";

export interface AddStepModalProps {
  open: boolean;
  existingSteps: readonly TemplateBuilderStep[];
  onClose: () => void;
  onAddStep: (step: TemplateBuilderStep, insertIndex: number) => void;
}

type PhaseFilter = "all" | StepPhaseId;

export function AddStepModal({
  open,
  existingSteps,
  onClose,
  onAddStep,
}: AddStepModalProps) {
  const [phaseFilter, setPhaseFilter] = useState<PhaseFilter>("all");
  const [search, setSearch] = useState("");
  const [insertAt, setInsertAt] = useState<string>(String(existingSteps.length));
  const [customConfigOpen, setCustomConfigOpen] = useState(false);
  const [customTitle, setCustomTitle] = useState("");
  const [customShortTitle, setCustomShortTitle] = useState("");
  const [customPhase, setCustomPhase] = useState<StepPhaseId>("planning");
  const [customDescription, setCustomDescription] = useState("");
  const [customSectionTitle, setCustomSectionTitle] = useState("General Information");
  const [customError, setCustomError] = useState("");

  useEffect(() => {
    if (!open) return;
    setPhaseFilter("all");
    setSearch("");
    setInsertAt(String(existingSteps.length));
    setCustomConfigOpen(false);
    setCustomTitle("");
    setCustomShortTitle("");
    setCustomPhase("planning");
    setCustomDescription("");
    setCustomSectionTitle("General Information");
    setCustomError("");
  }, [open, existingSteps.length]);

  const positionOptions = useMemo(() => {
    const opts = [
      { value: String(existingSteps.length), label: `At end (Step ${existingSteps.length + 1})` },
    ];
    existingSteps.forEach((step, idx) => {
      opts.push({
        value: String(idx),
        label: `Before Step ${idx + 1}: ${step.shortTitle || step.title}`,
      });
    });
    return opts;
  }, [existingSteps]);

  const filteredCatalog = useMemo(() => {
    const q = search.trim().toLowerCase();
    return MEETING_STEP_CATALOG.filter((opt) => {
      if (phaseFilter !== "all" && opt.phase !== phaseFilter) return false;
      if (!q) return true;
      return (
        opt.catalogId.toLowerCase().includes(q) ||
        opt.title.toLowerCase().includes(q) ||
        opt.shortTitle.toLowerCase().includes(q) ||
        opt.description.toLowerCase().includes(q) ||
        PHASE_LABELS[opt.phase].toLowerCase().includes(q)
      );
    });
  }, [phaseFilter, search]);

  const handleSelectOption = (option: TemplateCatalogOption) => {
    if (option.catalogId === "MT-41") {
      setCustomError("");
      setCustomConfigOpen(true);
      return;
    }
    const idx = Number(insertAt);
    const cloned = cloneStepFromCatalog(option.catalogId, existingSteps);
    onAddStep(cloned, Number.isFinite(idx) ? idx : existingSteps.length);
    onClose();
  };

  const handleConfirmCustomStep = () => {
    const cleanTitle = customTitle.trim();
    if (cleanTitle.length < 2 || cleanTitle.length > 100) {
      setCustomError("Step title must be between 2 and 100 characters.");
      return;
    }
    const cleanShort = (customShortTitle.trim() || cleanTitle).slice(0, 22);
    const cloned = cloneStepFromCatalog("MT-41", existingSteps, {
      title: cleanTitle,
      shortTitle: cleanShort,
      phase: customPhase,
      description:
        customDescription.trim() ||
        "Custom workflow step with configurable sections and fields.",
    });
    if (customSectionTitle.trim() && cloned.sections[0]) {
      cloned.sections[0] = {
        ...cloned.sections[0],
        title: customSectionTitle.trim(),
      };
    }
    const idx = Number(insertAt);
    onAddStep(cloned, Number.isFinite(idx) ? idx : existingSteps.length);
    onClose();
  };

  return (
    <AppModal
      open={open}
      title={customConfigOpen ? "Configure Custom Step (MT-41)" : "Add Meeting Step"}
      subtitle={
        customConfigOpen
          ? "Define the custom step title, phase, and initial section."
          : "Choose from 40 predefined lifecycle steps across 4 phases, or create a custom step (MT-41)."
      }
      size="lg"
      layer="top"
      onClose={onClose}
      footer={
        customConfigOpen ? (
          <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8, width: "100%" }}>
            <Button variant="secondary" size="sm" onClick={() => setCustomConfigOpen(false)}>
              Back to Step Library
            </Button>
            <div style={{ display: "flex", gap: 8 }}>
              <Button variant="secondary" size="sm" onClick={onClose}>
                Cancel
              </Button>
              <Button variant="primary" size="sm" leadingIcon={Plus} onClick={handleConfirmCustomStep}>
                Add Custom Step
              </Button>
            </div>
          </div>
        ) : (
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, width: "100%" }}>
            <span role="status" aria-live="polite" style={{ fontSize: 12, color: "var(--muted-foreground)" }}>
              Showing {filteredCatalog.length} of {MEETING_STEP_CATALOG.length} step options
            </span>
            <Button variant="secondary" size="sm" onClick={onClose}>
              Close
            </Button>
          </div>
        )
      }
    >
      {customConfigOpen ? (
        <div style={{ display: "grid", gap: 14, padding: 4 }}>
          {customError && (
            <p role="alert" style={{ color: "var(--color-error)", fontSize: 13, background: "var(--color-error-bg)", padding: "8px 12px", borderRadius: 8 }}>
              {customError}
            </p>
          )}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))", gap: 12 }}>
            <AppTextField
              id="custom-step-title"
              label="Step Title"
              required
              placeholder="e.g. Regulatory Compliance Sign-off"
              value={customTitle}
              onChange={(v) => { setCustomTitle(v); setCustomError(""); }}
            />
            <AppTextField
              id="custom-step-short"
              label="Short Stepper Label"
              helper="Displayed inside the horizontal step bar (max 22 chars)"
              placeholder="e.g. Compliance"
              value={customShortTitle}
              onChange={setCustomShortTitle}
            />
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))", gap: 12 }}>
            <AppSelectField
              id="custom-step-phase"
              label="Lifecycle Phase"
              value={customPhase}
              onChange={(v) => setCustomPhase(v as StepPhaseId)}
              options={STEP_PHASES.map((p) => ({ value: p, label: PHASE_LABELS[p] }))}
            />
            <AppTextField
              id="custom-step-section"
              label="Initial Section Title"
              value={customSectionTitle}
              onChange={setCustomSectionTitle}
            />
          </div>
          <AppTextArea
            id="custom-step-desc"
            label="Step Purpose / Description"
            rows={2}
            placeholder="Describe what organizers complete on this step."
            value={customDescription}
            onChange={setCustomDescription}
          />
        </div>
      ) : (
        <div style={{ display: "grid", gap: 14, padding: 4 }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))", gap: 12, alignItems: "end" }}>
            <div style={{ display: "grid", gap: 6 }}>
              <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--foreground)" }}>
                Search step library
              </span>
              <AppSearchField
                label="Search step library"
                placeholder="Search by code (MT-01), step name, or purpose..."
                value={search}
                onChange={setSearch}
                size="standard"
              />
            </div>
            <AppSelectField
              id="catalog-insert-pos"
              label="Insert Position"
              value={insertAt}
              onChange={setInsertAt}
              options={positionOptions}
            />
          </div>

          <div
            role="group"
            aria-label="Filter step catalog by meeting lifecycle phase"
            style={{ display: "flex", flexWrap: "wrap", gap: 6 }}
          >
            <Button
              variant={phaseFilter === "all" ? "primary" : "secondary"}
              aria-pressed={phaseFilter === "all"}
              size="sm"
              onClick={() => setPhaseFilter("all")}
            >
              All ({MEETING_STEP_CATALOG.length})
            </Button>
            {STEP_PHASES.map((phase) => {
              const count = MEETING_STEP_CATALOG.filter((o) => o.phase === phase).length;
              return (
                <Button
                  key={phase}
                  variant={phaseFilter === phase ? "primary" : "secondary"}
                  aria-pressed={phaseFilter === phase}
                  size="sm"
                  onClick={() => setPhaseFilter(phase)}
                >
                  {PHASE_LABELS[phase]} ({count})
                </Button>
              );
            })}
          </div>

          <div style={{ display: "grid", gap: 10, maxHeight: "54vh", overflowY: "auto", paddingRight: 4 }}>
            {filteredCatalog.length === 0 ? (
              <div style={{ padding: 24, textAlign: "center", color: "var(--muted-foreground)", border: "1px dashed var(--border)", borderRadius: 10 }}>
                No matching step options. Try clearing your search filter or select <strong>Create Custom Step (MT-41)</strong>.
              </div>
            ) : (
              filteredCatalog.map((option) => {
                const Icon = resolveTemplateIcon(option.iconKey);
                const availability = canAddCatalogStep(option, existingSteps);
                const alreadyAdded = existingSteps.some((s) => s.catalogId === option.catalogId);
                const isBackendRequired = option.capabilityStatus === "backend_required";
                const isPartial = option.capabilityStatus === "partial";
                return (
                  <div
                    key={option.catalogId}
                    data-testid={`catalog-option-${option.catalogId}`}
                    style={{
                      border: "1px solid var(--border)",
                      borderRadius: 10,
                      padding: "12px 14px",
                      background: isBackendRequired ? "var(--surface)" : "var(--background)",
                      opacity: availability.allowed ? 1 : 0.78,
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "flex-start",
                      flexWrap: "wrap",
                      gap: 14,
                    }}
                  >
                    <div style={{ display: "flex", gap: 12, minWidth: 0, flex: "1 1 200px" }}>
                      <span
                        aria-hidden="true"
                        style={{
                          width: 34,
                          height: 34,
                          borderRadius: 8,
                          background: "color-mix(in srgb, var(--primary) 10%, transparent)",
                          color: "var(--primary)",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          flexShrink: 0,
                          marginTop: 2,
                        }}
                      >
                        <Icon size={16} strokeWidth={2} />
                      </span>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, marginBottom: 4 }}>
                          <span style={{ fontSize: 11, fontWeight: 700, padding: "2px 6px", borderRadius: 4, background: "var(--surface-raised)", color: "var(--muted-foreground)" }}>
                            {option.catalogId}
                          </span>
                          <span style={{ fontSize: 14, fontWeight: 650, color: "var(--foreground)" }}>
                            {option.title}
                          </span>
                          <span style={{ fontSize: 11, color: "var(--muted-foreground)" }}>
                            · {PHASE_LABELS[option.phase]}
                          </span>
                          {alreadyAdded && option.catalogId !== "MT-41" && (
                            <span style={{ display: "inline-flex", alignItems: "center", gap: 3, fontSize: 11, fontWeight: 600, color: "var(--color-success)", background: "var(--color-success-bg)", padding: "2px 7px", borderRadius: 4 }}>
                              <CheckCircle2 size={11} /> Added
                            </span>
                          )}
                          {isPartial && (
                            <span style={{ fontSize: 11, fontWeight: 600, color: "var(--color-warning)", background: "var(--color-warning-bg)", padding: "2px 7px", borderRadius: 4 }}>
                              Planning config
                            </span>
                          )}
                          {isBackendRequired && (
                            <span style={{ display: "inline-flex", alignItems: "center", gap: 3, fontSize: 11, fontWeight: 600, color: "var(--color-error)", background: "var(--color-error-bg)", padding: "2px 7px", borderRadius: 4 }}>
                              <Lock size={11} /> Backend integration required
                            </span>
                          )}
                        </div>
                        <p style={{ margin: 0, fontSize: 12.5, color: "var(--muted-foreground)", lineHeight: 1.45 }}>
                          {option.description}
                        </p>
                        {!availability.allowed && availability.reason && (
                          <p style={{ margin: "6px 0 0", fontSize: 11.5, color: isBackendRequired ? "var(--color-error)" : "var(--muted-foreground)", display: "flex", alignItems: "center", gap: 4 }}>
                            <AlertCircle size={12} aria-hidden="true" />
                            <span>{availability.reason}</span>
                          </p>
                        )}
                      </div>
                    </div>
                    <div style={{ flexShrink: 0, alignSelf: "center" }}>
                      <Button
                        variant={availability.allowed ? "primary" : "secondary"}
                        size="sm"
                        disabled={!availability.allowed}
                        aria-label={`${option.catalogId === "MT-41" ? "Configure Custom" : alreadyAdded && !option.allowMultiple ? "Added" : isBackendRequired ? "Unavailable" : "Add Step"}: ${option.title}`}
                        title={availability.reason}
                        onClick={() => handleSelectOption(option)}
                      >
                        {option.catalogId === "MT-41"
                          ? "Configure Custom"
                          : alreadyAdded && !option.allowMultiple
                            ? "Added"
                            : isBackendRequired
                              ? "Unavailable"
                              : "Add Step"}
                      </Button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </AppModal>
  );
}
