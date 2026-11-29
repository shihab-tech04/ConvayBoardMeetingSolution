import React from "react";
import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, GripVertical } from "lucide-react";
import { AppModal } from "../../../components/modals/AppModal";
import { Button } from "../../../components/buttons/Button";
import {
  PHASE_LABELS,
  reorderArrayItem,
  type TemplateBuilderStep,
} from "../templateEngine/templateSchema";
import { resolveTemplateIcon } from "./templateIcons";

export interface ReorderStepsModalProps {
  open: boolean;
  steps: readonly TemplateBuilderStep[];
  onClose: () => void;
  onApply: (reorderedSteps: TemplateBuilderStep[]) => void;
}

export function ReorderStepsModal({
  open,
  steps,
  onClose,
  onApply,
}: ReorderStepsModalProps) {
  const [draftSteps, setDraftSteps] = useState<TemplateBuilderStep[]>(() => [...steps]);
  const [dragIndex, setDragIndex] = useState<number | null>(null);

  useEffect(() => {
    if (open) {
      setDraftSteps([...steps]);
      setDragIndex(null);
    }
  }, [open, steps]);

  const moveStep = (fromIndex: number, toIndex: number) => {
    setDraftSteps((prev) => reorderArrayItem(prev, fromIndex, toIndex));
  };

  return (
    <AppModal
      open={open}
      title="Reorder Meeting Steps"
      subtitle="Arrange the step sequence using drag-and-drop or the move buttons. Changes apply only when you confirm."
      size="md"
      layer="top"
      onClose={onClose}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, width: "100%" }}>
          <Button variant="secondary" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              onApply(draftSteps);
              onClose();
            }}
          >
            Apply Sequence
          </Button>
        </div>
      }
    >
      <div style={{ display: "grid", gap: 8, padding: 4 }}>
        {draftSteps.length === 0 ? (
          <p style={{ fontSize: 13, color: "var(--muted-foreground)" }}>
            No steps to reorder yet.
          </p>
        ) : (
          draftSteps.map((step, idx) => {
            const Icon = resolveTemplateIcon(step.iconKey);
            return (
              <div
                key={step.id}
                draggable
                onDragStart={() => setDragIndex(idx)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (dragIndex !== null && dragIndex !== idx) {
                    moveStep(dragIndex, idx);
                  }
                  setDragIndex(null);
                }}
                onDragEnd={() => setDragIndex(null)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  padding: "10px 12px",
                  borderRadius: 10,
                  border: "1px solid var(--border)",
                  background: dragIndex === idx ? "var(--surface-raised)" : "var(--background)",
                  cursor: "grab",
                }}
              >
                <GripVertical size={16} aria-hidden="true" style={{ color: "var(--muted-foreground)", flexShrink: 0 }} />
                <span
                  aria-hidden="true"
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 7,
                    background: "color-mix(in srgb, var(--primary) 10%, transparent)",
                    color: "var(--primary)",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                  }}
                >
                  <Icon size={14} />
                </span>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 650, color: "var(--foreground)" }}>
                    Step {idx + 1}: {step.title}
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--muted-foreground)" }}>
                    {step.catalogId} · {PHASE_LABELS[step.phase]}
                  </div>
                </div>
                <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={idx === 0}
                    aria-label={`Move ${step.title} up`}
                    onClick={() => moveStep(idx, idx - 1)}
                  >
                    <ArrowUp size={13} aria-hidden="true" />
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={idx === draftSteps.length - 1}
                    aria-label={`Move ${step.title} down`}
                    onClick={() => moveStep(idx, idx + 1)}
                  >
                    <ArrowDown size={13} aria-hidden="true" />
                  </Button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </AppModal>
  );
}
