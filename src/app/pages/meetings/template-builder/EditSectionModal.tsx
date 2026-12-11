import React from "react";
import { useEffect, useState } from "react";
import { AppModal } from "../../../components/modals/AppModal";
import { Button } from "../../../components/buttons/Button";
import { AppTextField } from "../../../components/forms/AppTextField";
import { AppSelectField } from "../../../components/forms/AppSelectField";
import { AppTextArea } from "../../../components/forms/AppTextArea";
import { SECTION_ICON_OPTIONS } from "./templateIcons";
import type { TemplateBuilderSection } from "../templateEngine/templateSchema";

export interface EditSectionModalProps {
  open: boolean;
  mode: "create" | "edit";
  initialSection?: TemplateBuilderSection | null;
  onClose: () => void;
  onSave: (values: { title: string; description: string; iconKey: string }) => void;
}

export function EditSectionModal({
  open,
  mode,
  initialSection,
  onClose,
  onSave,
}: EditSectionModalProps) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [iconKey, setIconKey] = useState("layers");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setTitle(initialSection?.title ?? "");
    setDescription(initialSection?.description ?? "");
    setIconKey(initialSection?.iconKey ?? "layers");
    setError("");
  }, [open, initialSection]);

  const handleSave = () => {
    const clean = title.trim();
    if (clean.length < 2 || clean.length > 80) {
      setError("Section title must be 2–80 characters.");
      return;
    }
    onSave({ title: clean, description: description.trim(), iconKey });
    onClose();
  };

  return (
    <AppModal
      open={open}
      title={mode === "create" ? "Add Section" : "Edit Section"}
      size="sm"
      layer="top"
      onClose={onClose}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, width: "100%" }}>
          <Button variant="secondary" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" size="sm" onClick={handleSave}>
            {mode === "create" ? "Add Section" : "Save Section"}
          </Button>
        </div>
      }
    >
      <div style={{ display: "grid", gap: 12, padding: 4 }}>
        {error && (
          <p role="alert" style={{ color: "var(--color-error)", fontSize: 12.5, background: "var(--color-error-bg)", padding: "8px 10px", borderRadius: 8 }}>
            {error}
          </p>
        )}
        <AppTextField
          id="edit-section-title"
          label="Section Title"
          required
          value={title}
          onChange={(v) => { setTitle(v); setError(""); }}
          placeholder="e.g. Financial Governance Checks"
        />
        <AppSelectField
          id="edit-section-icon"
          label="Section Icon"
          value={iconKey}
          onChange={setIconKey}
          options={SECTION_ICON_OPTIONS}
        />
        <AppTextArea
          id="edit-section-desc"
          label="Helper Description (optional)"
          rows={2}
          value={description}
          onChange={setDescription}
          placeholder="Short guidance shown at the top of this section card"
        />
      </div>
    </AppModal>
  );
}
