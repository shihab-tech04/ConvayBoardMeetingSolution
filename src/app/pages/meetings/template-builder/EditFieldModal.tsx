import React from "react";
import { useEffect, useMemo, useState } from "react";
import { AppModal } from "../../../components/modals/AppModal";
import { Button } from "../../../components/buttons/Button";
import { AppTextField } from "../../../components/forms/AppTextField";
import { AppSelectField } from "../../../components/forms/AppSelectField";
import { AppTextArea } from "../../../components/forms/AppTextArea";
import {
  collectStepFields,
  mapWidgetToSqlType,
  sanitizeSqlId,
  type TemplateBuilderField,
  type TemplateBuilderStep,
  type TemplateFieldCondition,
  type TemplateFieldWidget,
  type TemplateOptionsSource,
} from "../templateEngine/templateSchema";

export interface EditFieldModalProps {
  open: boolean;
  mode: "create" | "edit";
  steps: readonly TemplateBuilderStep[];
  sourceStepId: string;
  sourceSectionId: string;
  initialField?: TemplateBuilderField | null;
  onClose: () => void;
  onSave: (payload: {
    field: Omit<TemplateBuilderField, "id"> & { id?: string };
    targetStepId: string;
    targetSectionId: string;
  }) => void;
}

const WIDGET_OPTIONS: { value: TemplateFieldWidget; label: string }[] = [
  { value: "text", label: "Short Text" },
  { value: "textarea", label: "Multi-line Text Area" },
  { value: "number", label: "Number" },
  { value: "date", label: "Date" },
  { value: "time", label: "Time" },
  { value: "datetime", label: "Date & Time" },
  { value: "email", label: "Email Address" },
  { value: "phone", label: "Phone Number" },
  { value: "select", label: "Dropdown Select" },
  { value: "multiselect", label: "Multi-Select" },
  { value: "searchable-select", label: "Searchable Select" },
  { value: "radio", label: "Radio Choice" },
  { value: "checkbox", label: "Checkbox" },
  { value: "toggle", label: "Toggle Switch" },
  { value: "file", label: "File Attachment" },
];

export function EditFieldModal({
  open,
  mode,
  steps,
  sourceStepId,
  sourceSectionId,
  initialField,
  onClose,
  onSave,
}: EditFieldModalProps) {
  const [label, setLabel] = useState("");
  const [key, setKey] = useState("");
  const [keyTouched, setKeyTouched] = useState(false);
  const [uiType, setUiType] = useState<TemplateFieldWidget>("text");
  const [width, setWidth] = useState<"full" | "half">("half");
  const [required, setRequired] = useState(false);
  const [placeholder, setPlaceholder] = useState("");
  const [helper, setHelper] = useState("");
  const [defaultValue, setDefaultValue] = useState("");
  const [optionsSource, setOptionsSource] = useState<TemplateOptionsSource>("static");
  const [optionsText, setOptionsText] = useState("");
  const [condFieldKey, setCondFieldKey] = useState("");
  const [condValue, setCondValue] = useState("");
  const [minLengthText, setMinLengthText] = useState("");
  const [maxLengthText, setMaxLengthText] = useState("");
  const [minNumText, setMinNumText] = useState("");
  const [maxNumText, setMaxNumText] = useState("");
  const [patternText, setPatternText] = useState("");
  const [targetStepId, setTargetStepId] = useState(sourceStepId);
  const [targetSectionId, setTargetSectionId] = useState(sourceSectionId);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setLabel(initialField?.label ?? "");
    setKey(initialField?.key ?? "");
    setKeyTouched(mode === "edit");
    setUiType(initialField?.uiType ?? "text");
    setWidth(initialField?.width ?? "half");
    setRequired(Boolean(initialField?.required));
    setPlaceholder(initialField?.placeholder ?? "");
    setHelper(initialField?.helper ?? "");
    setDefaultValue(
      typeof initialField?.defaultValue === "boolean"
        ? String(initialField.defaultValue)
        : Array.isArray(initialField?.defaultValue)
          ? initialField.defaultValue.join(", ")
          : String(initialField?.defaultValue ?? ""),
    );
    setOptionsSource(initialField?.optionsSource ?? "static");
    setOptionsText((initialField?.options ?? []).join("\n"));
    setCondFieldKey(initialField?.condition?.fieldKey ?? "");
    setCondValue(
      Array.isArray(initialField?.condition?.value)
        ? initialField.condition.value.join(", ")
        : String(initialField?.condition?.value ?? ""),
    );
    setMinLengthText(
      initialField?.validation?.minLength !== undefined
        ? String(initialField.validation.minLength)
        : "",
    );
    setMaxLengthText(
      initialField?.validation?.maxLength !== undefined
        ? String(initialField.validation.maxLength)
        : "",
    );
    setMinNumText(
      initialField?.validation?.min !== undefined
        ? String(initialField.validation.min)
        : "",
    );
    setMaxNumText(
      initialField?.validation?.max !== undefined
        ? String(initialField.validation.max)
        : "",
    );
    setPatternText(initialField?.validation?.pattern ?? "");
    setTargetStepId(sourceStepId);
    setTargetSectionId(sourceSectionId);
    setError("");
  }, [open, initialField, mode, sourceStepId, sourceSectionId]);

  const targetStep = steps.find((s) => s.id === targetStepId) ?? steps[0];
  const availableSections = targetStep?.sections ?? [];

  useEffect(() => {
    if (!targetStep) return;
    if (!targetStep.sections.some((sec) => sec.id === targetSectionId)) {
      setTargetSectionId(targetStep.sections[0]?.id ?? "");
    }
  }, [targetStep, targetSectionId]);

  const allOtherFields = useMemo(
    () =>
      steps
        .flatMap((s) => collectStepFields(s))
        .filter((f) => (initialField?.id ? f.id !== initialField.id : f.key !== key)),
    [steps, initialField?.id, key],
  );

  const isChoiceWidget = ["select", "multiselect", "searchable-select", "radio"].includes(uiType);
  const effectiveOptionsSource: TemplateOptionsSource = initialField?.locked
    ? (initialField.optionsSource ?? "static")
    : optionsSource;
  const isDynamicOptions = effectiveOptionsSource !== "static";

  const handleSave = () => {
    const cleanLabel = label.trim();
    if (cleanLabel.length < 2 || cleanLabel.length > 100) {
      setError("Field label must be 2–100 characters.");
      return;
    }
    const cleanKey = sanitizeSqlId(key.trim() || cleanLabel, "custom_field");
    if (!/^[a-z][a-z0-9_-]{1,63}$/.test(cleanKey)) {
      setError("Field key must start with a letter and use lowercase letters, digits, or underscores.");
      return;
    }
    const duplicate = steps
      .flatMap((s) => collectStepFields(s))
      .find((f) => f.key === cleanKey && f.id !== initialField?.id);
    if (duplicate) {
      setError(`Another field already uses key "${cleanKey}". Choose a unique key.`);
      return;
    }
    const rawParsedOptions = isChoiceWidget && !isDynamicOptions
      ? optionsText
          .split(/\r?\n|,/)
          .map((o) => o.trim())
          .filter(Boolean)
      : undefined;
    if (isChoiceWidget && !isDynamicOptions) {
      if (!rawParsedOptions || rawParsedOptions.length === 0) {
        setError("Provide at least one choice option for this field type.");
        return;
      }
      if (rawParsedOptions.length > 30) {
        setError(`Choice fields support at most 30 options (currently ${rawParsedOptions.length}).`);
        return;
      }
    }

    const destinationStep = steps.find((s) => s.id === targetStepId);
    if (!destinationStep || !destinationStep.sections.some((sec) => sec.id === targetSectionId)) {
      setError("Select a valid target step and section for this field.");
      return;
    }
    const isMovingIntoNewStep =
      mode === "create" || (mode === "edit" && targetStepId !== sourceStepId);
    if (isMovingIntoNewStep && collectStepFields(destinationStep).length >= 30) {
      setError(`Step "${destinationStep.title}" already has the maximum of 30 fields.`);
      return;
    }

    const isTextValidationType = ["text", "textarea", "email", "phone"].includes(uiType);
    const isNumericValidationType = uiType === "number";
    const validationRule: TemplateBuilderField["validation"] = {};
    if (isTextValidationType) {
      if (minLengthText.trim()) {
        const n = Number(minLengthText.trim());
        if (!Number.isInteger(n) || n < 0) {
          setError("Minimum length must be a non-negative whole number.");
          return;
        }
        validationRule.minLength = n;
      }
      if (maxLengthText.trim()) {
        const n = Number(maxLengthText.trim());
        if (!Number.isInteger(n) || n < 1) {
          setError("Maximum length must be a positive whole number.");
          return;
        }
        validationRule.maxLength = n;
      }
      if (
        validationRule.minLength !== undefined &&
        validationRule.maxLength !== undefined &&
        validationRule.minLength > validationRule.maxLength
      ) {
        setError("Minimum length cannot exceed maximum length.");
        return;
      }
      if (patternText.trim()) {
        try {
          new RegExp(patternText.trim());
        } catch {
          setError("Validation pattern must be a valid regular expression.");
          return;
        }
        validationRule.pattern = patternText.trim();
      }
    }
    if (isNumericValidationType) {
      if (minNumText.trim()) {
        const n = Number(minNumText.trim());
        if (!Number.isFinite(n)) {
          setError("Minimum value must be a valid number.");
          return;
        }
        validationRule.min = n;
      }
      if (maxNumText.trim()) {
        const n = Number(maxNumText.trim());
        if (!Number.isFinite(n)) {
          setError("Maximum value must be a valid number.");
          return;
        }
        validationRule.max = n;
      }
      if (
        validationRule.min !== undefined &&
        validationRule.max !== undefined &&
        validationRule.min > validationRule.max
      ) {
        setError("Minimum numeric value cannot exceed maximum value.");
        return;
      }
    }
    const hasValidation = Object.keys(validationRule).length > 0;

    const effectiveKey = initialField?.locked ? initialField.key : cleanKey;
    if (uiType === "file" && required && !initialField?.locked) {
      setError("File attachment fields cannot be marked required until authenticated file storage is connected.");
      return;
    }

    const condParentKey = condFieldKey.trim();
    if (condParentKey === effectiveKey) {
      setError("A field condition cannot reference the field itself.");
      return;
    }

    if (condParentKey) {
      const parentMap = new Map<string, string | undefined>();
      for (const s of steps) {
        for (const f of collectStepFields(s)) {
          parentMap.set(f.key, f.condition?.fieldKey);
        }
      }
      parentMap.set(effectiveKey, condParentKey);
      const visited = new Set<string>([effectiveKey]);
      let cursor: string | undefined = condParentKey;
      while (cursor) {
        if (visited.has(cursor)) {
          setError("This condition would create a circular dependency between fields.");
          return;
        }
        visited.add(cursor);
        cursor = parentMap.get(cursor);
      }
    }

    let parsedCondition: TemplateFieldCondition | undefined;
    if (condParentKey) {
      const parentField = allOtherFields.find((f) => f.key === condParentKey);
      const parts = condValue
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean);
      if (parts.length > 1) {
        parsedCondition = { fieldKey: condParentKey, operator: "in", value: parts };
      } else if (parts.length === 1) {
        let singleValue: string | number | boolean = parts[0];
        if (parentField?.uiType === "number") {
          const numVal = Number(parts[0]);
          if (!Number.isFinite(numVal)) {
            setError(`Condition value for numeric field "${parentField.label}" must be a valid number.`);
            return;
          }
          singleValue = numVal;
        } else if (parentField?.uiType === "checkbox" || parentField?.uiType === "toggle") {
          const norm = parts[0].toLowerCase();
          if (norm === "true" || norm === "yes") singleValue = true;
          else if (norm === "false" || norm === "no") singleValue = false;
          else {
            setError(`Condition value for "${parentField.label}" must be true or false (or leave blank for checked).`);
            return;
          }
        } else {
          singleValue = parts[0] === "true" ? true : parts[0] === "false" ? false : parts[0];
        }
        parsedCondition = {
          fieldKey: condParentKey,
          operator: "equals",
          value: singleValue,
        };
      } else {
        parsedCondition = { fieldKey: condParentKey, operator: "truthy" };
      }
    }

    let normalizedDefault: TemplateBuilderField["defaultValue"];
    if (uiType === "checkbox" || uiType === "toggle") {
      normalizedDefault = defaultValue === "true";
    } else if (uiType === "multiselect") {
      const items = defaultValue
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (items.length > 0) normalizedDefault = items;
    } else if (uiType === "number" && defaultValue.trim()) {
      const numDefault = Number(defaultValue.trim());
      if (!Number.isFinite(numDefault)) {
        setError("Default value for a number field must be a valid number.");
        return;
      }
      normalizedDefault = String(numDefault);
    } else if (defaultValue.trim()) {
      normalizedDefault = defaultValue.trim();
    }

    onSave({
      field: {
        ...(initialField ?? {}),
        id: initialField?.id,
        key: effectiveKey,
        label: cleanLabel,
        uiType,
        sqlType: mapWidgetToSqlType(uiType),
        width,
        required,
        placeholder: placeholder.trim() || undefined,
        helper: helper.trim() || undefined,
        defaultValue: normalizedDefault,
        options: isChoiceWidget
          ? isDynamicOptions
            ? undefined
            : (rawParsedOptions ?? initialField?.options)
          : undefined,
        optionsSource: isChoiceWidget ? effectiveOptionsSource : "static",
        condition: parsedCondition,
        validation: hasValidation ? validationRule : undefined,
      },
      targetStepId,
      targetSectionId,
    });
    onClose();
  };

  return (
    <AppModal
      open={open}
      title={mode === "create" ? "Add Field" : "Edit Field"}
      subtitle={
        initialField?.locked
          ? "Core workflow field — label, width, helper, and placement can be adjusted while preserving its system mapping key."
          : undefined
      }
      size="lg"
      layer="top"
      onClose={onClose}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, width: "100%" }}>
          <Button variant="secondary" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" size="sm" onClick={handleSave}>
            {mode === "create" ? "Add Field" : "Save Field"}
          </Button>
        </div>
      }
    >
      <div style={{ display: "grid", gap: 12, padding: 4 }}>
        {error && (
          <p role="alert" style={{ color: "#b91c1c", fontSize: 12.5, background: "#fef2f2", padding: "8px 10px", borderRadius: 8 }}>
            {error}
          </p>
        )}

        <div className="tpl-builder__modal-grid-2">
          <AppTextField
            id="edit-field-label"
            label="Field Label"
            required
            value={label}
            onChange={(val) => {
              setLabel(val);
              setError("");
              if (mode === "create" && !keyTouched && !initialField?.locked) {
                setKey(sanitizeSqlId(val, "field"));
              }
            }}
            placeholder="e.g. Regulatory Clearance Reference"
          />
          <AppTextField
            id="edit-field-key"
            label="Field Key"
            required
            disabled={Boolean(initialField?.locked)}
            helper={initialField?.locked ? "Locked workflow field key" : "Lowercase identifier used to store answers"}
            value={key}
            onChange={(val) => { setKeyTouched(true); setKey(val); setError(""); }}
          />
        </div>

        <div className="tpl-builder__modal-grid-3">
          <AppSelectField
            id="edit-field-widget"
            label="Field Type"
            disabled={Boolean(initialField?.locked)}
            value={uiType}
            onChange={(val) => {
              const nextType = val as TemplateFieldWidget;
              setUiType(nextType);
              if (nextType === "file" && !initialField?.locked) {
                setRequired(false);
              }
              setError("");
            }}
            options={WIDGET_OPTIONS}
          />
          <AppSelectField
            id="edit-field-width"
            label="Column Width"
            value={width}
            onChange={(val) => setWidth(val as "full" | "half")}
            options={[
              { value: "half", label: "Half width (2-column grid)" },
              { value: "full", label: "Full width" },
            ]}
          />
          <AppSelectField
            id="edit-field-required"
            label="Requirement"
            disabled={uiType === "file" && !initialField?.locked}
            value={required ? "required" : "optional"}
            onChange={(val) => setRequired(val === "required")}
            options={[
              { value: "required", label: "Required" },
              { value: "optional", label: "Optional" },
            ]}
          />
        </div>

        {uiType === "file" && !initialField?.locked && (
          <p
            role="status"
            style={{
              margin: 0,
              fontSize: 12,
              color: "var(--color-text-secondary)",
              background: "var(--color-background-subtle)",
              padding: "8px 10px",
              borderRadius: 8,
              border: "1px solid var(--color-border)",
            }}
          >
            Custom file attachment fields are currently read-only during meeting creation until authenticated template-field file storage is connected.
          </p>
        )}

        <div className="tpl-builder__modal-grid-2">
          <AppSelectField
            id="edit-field-target-step"
            label="Step Location"
            value={targetStepId}
            onChange={setTargetStepId}
            options={steps
              .filter((s) => s.sections.length > 0)
              .map((s, idx) => ({
                value: s.id,
                label: `Step ${idx + 1}: ${s.title}`,
              }))}
          />
          <AppSelectField
            id="edit-field-target-section"
            label="Section Location"
            value={targetSectionId}
            onChange={setTargetSectionId}
            options={availableSections.map((sec) => ({ value: sec.id, label: sec.title }))}
          />
        </div>

        <div className="tpl-builder__modal-grid-3">
          <AppTextField
            id="edit-field-placeholder"
            label="Placeholder"
            value={placeholder}
            onChange={setPlaceholder}
          />
          <AppTextField
            id="edit-field-helper"
            label="Helper Text"
            value={helper}
            onChange={setHelper}
          />
          <AppTextField
            id="edit-field-default"
            label="Default Value"
            value={defaultValue}
            onChange={setDefaultValue}
          />
        </div>

        {isChoiceWidget && !initialField?.locked && (
          <AppSelectField
            id="edit-field-options-source"
            label="Options Data Source"
            value={effectiveOptionsSource}
            onChange={(val) => {
              setOptionsSource(val as TemplateOptionsSource);
              setError("");
            }}
            options={[
              { value: "static", label: "Custom Static Options" },
              { value: "governance_bodies", label: "Active Boards / Committees" },
              { value: "bms_users", label: "Active Registered Users" },
              { value: "approved_agendas", label: "Approved Agendas" },
            ]}
          />
        )}

        {isChoiceWidget && !isDynamicOptions && (
          <AppTextArea
            id="edit-field-options"
            label="Choice Options (one per line or comma-separated)"
            required
            rows={3}
            value={optionsText}
            onChange={(val) => { setOptionsText(val); setError(""); }}
            placeholder={"Option 1\nOption 2\nOption 3"}
          />
        )}

        {isChoiceWidget && isDynamicOptions && (
          <p
            style={{
              margin: 0,
              fontSize: 12,
              color: "var(--muted-foreground)",
              background: "var(--surface)",
              padding: "8px 10px",
              borderRadius: 8,
              border: "1px solid var(--border)",
            }}
          >
            Choices are populated dynamically from{" "}
            <strong>
              {effectiveOptionsSource === "governance_bodies"
                ? "Active Boards / Committees"
                : effectiveOptionsSource === "bms_users"
                  ? "Active Registered Users"
                  : "Approved Agendas"}
            </strong>{" "}
            at runtime.
          </p>
        )}

        <div className="tpl-builder__modal-grid-2">
          <AppSelectField
            id="edit-field-cond-key"
            label="Show Only When Field (optional)"
            value={condFieldKey}
            onChange={(val) => {
              setCondFieldKey(val);
              if (!val) setCondValue("");
              setError("");
            }}
            options={[
              { value: "", label: "Always show this field" },
              ...allOtherFields.map((f) => ({ value: f.key, label: `${f.label} (${f.key})` })),
            ]}
          />
          <AppTextField
            id="edit-field-cond-val"
            label="Matches Value(s)"
            disabled={!condFieldKey}
            helper="Comma-separate multiple values, or leave blank for checked/truthy"
            value={condValue}
            onChange={(val) => { setCondValue(val); setError(""); }}
            placeholder="e.g. Physical, Hybrid"
          />
        </div>

        {(uiType === "text" || uiType === "textarea" || uiType === "email" || uiType === "phone") && (
          <div className="tpl-builder__modal-grid-3">
            <AppTextField
              id="edit-field-min-length"
              label="Min Length"
              placeholder="e.g. 3"
              value={minLengthText}
              onChange={(val) => { setMinLengthText(val); setError(""); }}
            />
            <AppTextField
              id="edit-field-max-length"
              label="Max Length"
              placeholder="e.g. 200"
              value={maxLengthText}
              onChange={(val) => { setMaxLengthText(val); setError(""); }}
            />
            <AppTextField
              id="edit-field-pattern"
              label="Regex Pattern (optional)"
              placeholder="e.g. ^[A-Z]{2,}-[0-9]+$"
              value={patternText}
              onChange={(val) => { setPatternText(val); setError(""); }}
            />
          </div>
        )}

        {uiType === "number" && (
          <div className="tpl-builder__modal-grid-2">
            <AppTextField
              id="edit-field-min-num"
              label="Minimum Number"
              placeholder="e.g. 0"
              value={minNumText}
              onChange={(val) => { setMinNumText(val); setError(""); }}
            />
            <AppTextField
              id="edit-field-max-num"
              label="Maximum Number"
              placeholder="e.g. 100"
              value={maxNumText}
              onChange={(val) => { setMaxNumText(val); setError(""); }}
            />
          </div>
        )}
      </div>
    </AppModal>
  );
}
