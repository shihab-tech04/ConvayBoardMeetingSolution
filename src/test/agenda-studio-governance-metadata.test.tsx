import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AgendaItemContextPanel } from "../app/components/agenda/studio/AgendaItemContextPanel";
import type { AgendaSubmission } from "../app/data/boardMeetingData";

function renderPanel(presenterId: string) {
  const save = vi.fn().mockResolvedValue(true);
  const item = {
    id: "AGD-TEST", agenda_id: "AGD-TEST", agenda_title: "Test",
    agenda_reference: "AGD-TEST", committee: "Board", governance_body_id: "body-1",
    meeting_type: "Regular", agenda_category: "Governance",
    submitting_division: "Division", submitted_by: "Maker",
    owner_user_id: "owner", presenter_user_id: presenterId,
    purpose: "For Discussion", priority: "Normal", confidentiality: "Internal",
    voting_required: "No", estimated_duration: "",
  } as unknown as AgendaSubmission;
  render(
    <AgendaItemContextPanel
      agendaId="AGD-TEST" businessVersion={1} selectedItem={item} selectedSerial="1"
      isRootSelected editable locale="en"
      activeUsers={[
        { id: "owner", name: "Owner" }, { id: "presenter", name: "Presenter" },
      ] as never}
      governanceBodyOptions={["Board"]} governanceBodies={[{ id: "body-1", name: "Board" }]}
      itemLinks={[]} documents={[]} versions={[]} saving={false} docBusy={false}
      onSaveItemFields={save} onUploadDocument={vi.fn()} onToggleDocumentLink={vi.fn()}
      onUnlinkDocument={vi.fn()} onPreviewDocument={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Governance Fields" }));
  return save;
}

describe("governance metadata", () => {
  it("allows the same eligible person to own and present an agenda", async () => {
    const save = renderPanel("owner");
    fireEvent.click(screen.getByRole("button", { name: "Save Item Metadata" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith("AGD-TEST", expect.objectContaining({
      governance_body_id: "body-1", owner_user_id: "owner", presenter_user_id: "owner",
    })));
  });

  it("saves the selected body and distinct presenter", async () => {
    const save = renderPanel("presenter");
    fireEvent.click(screen.getByRole("button", { name: "Save Item Metadata" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith("AGD-TEST", expect.objectContaining({
      governance_body_id: "body-1", owner_user_id: "owner", presenter_user_id: "presenter",
    })));
  });
});
