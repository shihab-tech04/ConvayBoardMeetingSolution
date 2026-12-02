import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));

// MUI needs a real-ish environment — stub just enough
vi.mock("@mui/material", async () => {
  const actual = await vi.importActual<typeof import("@mui/material")>("@mui/material");
  return { ...actual };
});

import { EntryForm } from "../app/components/forms/EntryForm";

const FIELDS = [
  { label: "Remarks", type: "textarea" as const, key: "remarks", span: true },
];

describe("EntryForm textarea", () => {
  it("renders the Remarks textarea", () => {
    render(<EntryForm fields={FIELDS} onClose={() => {}} />);
    expect(screen.getByLabelText("Remarks")).toBeInTheDocument();
  });

  it("accepts typed text in Remarks field", () => {
    render(<EntryForm fields={FIELDS} onClose={() => {}} />);
    const textarea = screen.getByLabelText("Remarks");
    fireEvent.change(textarea, { target: { value: "Test remark text" } });
    expect(textarea).toHaveValue("Test remark text");
  });

  it("includes remarks value in submitted data", () => {
    const onSubmit = vi.fn();
    render(<EntryForm fields={FIELDS} onClose={() => {}} onSubmit={onSubmit} />);
    const textarea = screen.getByLabelText("Remarks");
    fireEvent.change(textarea, { target: { value: "My remark" } });
    fireEvent.click(screen.getByText("Submit"));
    expect(onSubmit).toHaveBeenCalledOnce();
    const [submitted] = onSubmit.mock.calls[0];
    expect(submitted.remarks).toBe("My remark");
  });
});

describe("EntryForm read-only preview boundary", () => {
  it("routes submit only to explicit preview navigation, without value, draft or submit callbacks", () => {
    const onSubmit = vi.fn(), onNext = vi.fn(), onSaveDraft = vi.fn(), onValuesSync = vi.fn();
    const onClose = vi.fn(), onReadOnlyContinue = vi.fn();
    render(<EntryForm fields={[{ ...FIELDS[0], required: true }]} readOnly visibleStep={0} isFirstStep isLastStep={false}
      onClose={onClose} onNext={onNext} onSubmit={onSubmit} onSaveDraft={onSaveDraft}
      onValuesSync={onValuesSync} onReadOnlyContinue={onReadOnlyContinue} />);
    const previewField = screen.getByRole("textbox", { name: "Remarks" });
    expect(previewField).toBeDisabled();
    expect(previewField).toBeRequired();
    expect(screen.queryByRole("button", { name: "Save Draft" })).not.toBeInTheDocument();
    fireEvent.submit(previewField.closest("form")!);
    expect(onReadOnlyContinue).toHaveBeenCalledOnce();
    expect(onNext).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onSaveDraft).not.toHaveBeenCalled();
    expect(onValuesSync).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("never invokes write callbacks when a read-only form has no navigation handler", () => {
    const onSubmit = vi.fn(), onClose = vi.fn();
    render(<EntryForm fields={FIELDS} readOnly onSubmit={onSubmit} onClose={onClose} />);
    fireEvent.submit(screen.getByLabelText("Remarks").closest("form")!);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("shows authored conditions only in preview and never bypasses arbitrary gates or hidden carriers", () => {
    const fields = [
      ...FIELDS,
      { key: "authorCondition", label: "Authored condition", type: "text" as const,
        condition: { field: "remarks", value: "yes" }, visibleWhen: () => false, previewConditionOnly: true },
      { key: "roleGate", label: "Role restricted", type: "text" as const,
        condition: { field: "remarks", value: "yes" }, visibleWhen: () => false },
      { key: "carrier", label: "Hidden carrier", type: "text" as const,
        condition: { field: "__never__", value: "__never__" } },
    ];
    const onClose = vi.fn();
    const { rerender } = render(<EntryForm fields={fields} onClose={onClose} forceShowConditionalFields />);
    expect(screen.queryByLabelText("Authored condition")).not.toBeInTheDocument();
    rerender(<EntryForm fields={fields} onClose={onClose} readOnly forceShowConditionalFields />);
    expect(screen.getByLabelText("Authored condition")).toBeDisabled();
    expect(screen.queryByLabelText("Role restricted")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Hidden carrier")).not.toBeInTheDocument();
    rerender(<EntryForm fields={fields} onClose={onClose} readOnly />);
    expect(screen.queryByLabelText("Authored condition")).not.toBeInTheDocument();
  });
});
