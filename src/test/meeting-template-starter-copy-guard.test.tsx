import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import * as templateControl from "../app/services/saas/meetingTemplateControl";
import { TemplateBuilderModal } from "../app/pages/meetings/template-builder/TemplateBuilderModal";
import { buildClassicBoardMeetingDefinition } from "../app/pages/meetings/templateEngine/meetingStepCatalog";
import { serializeToSqlDefinition } from "../app/pages/meetings/templateEngine/templateSchema";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const STARTER_ID = "22222222-2222-4222-8222-222222222222";
const CREATED_ID = "33333333-3333-4333-8333-333333333333";

function makeStarterCopyConfig() {
  const starterDef = buildClassicBoardMeetingDefinition();
  const editedDef = {
    ...starterDef,
    steps: starterDef.steps.map((step, idx) =>
      idx === 0 ? { ...step, title: "Edited Board Details" } : step,
    ),
  };
  return { starterDef, editedDef };
}

describe("TemplateBuilderModal starter-copy, provenance, stale recovery, and busy-close guards", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(toast, "success").mockImplementation(() => "");
    vi.spyOn(toast, "error").mockImplementation(() => "");
  });

  it("pins source_template_revision, preserves user edits, keeps Publish disabled, and saves v2 when SQL copy returns unedited starter", async () => {
    const { starterDef, editedDef } = makeStarterCopyConfig();
    const originalSqlDef = serializeToSqlDefinition(starterDef);
    const editedSqlDef = serializeToSqlDefinition(editedDef);

    const onSaved = vi.fn();
    const saveSpy = vi
      .spyOn(templateControl, "saveTemplateVersion")
      .mockResolvedValueOnce({
        id: CREATED_ID,
        tenant_id: TENANT_ID,
        template_key: "board_copy",
        title: "Board Meeting (Company Copy)",
        description: "Company customized copy",
        source_template_id: STARTER_ID,
        revision: 1,
        current_revision: 1,
        published_revision: null,
        state: "draft",
        published_at: null,
        definition: originalSqlDef,
      })
      .mockResolvedValueOnce({
        id: CREATED_ID,
        tenant_id: TENANT_ID,
        template_key: "board_copy",
        title: "Board Meeting (Company Copy)",
        description: "Company customized copy",
        source_template_id: STARTER_ID,
        revision: 2,
        current_revision: 2,
        published_revision: null,
        state: "draft",
        published_at: null,
        definition: editedSqlDef,
      });

    render(
      <TemplateBuilderModal
        open
        mode="create"
        initialTemplate={null}
        initialCopyStarter={{
          sourceTemplateId: STARTER_ID,
          sourceTemplateRevision: 2,
          definition: editedDef,
          suggestedTitle: "Board Meeting (Company Copy)",
          suggestedKey: "board_copy",
          description: "Company customized copy",
        }}
        ownerScopeTenantId={TENANT_ID}
        scopeOptions={[{ value: TENANT_ID, label: "Acme Corp" }]}
        availableTemplates={[]}
        onClose={vi.fn()}
        onSaved={onSaved}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));

    await waitFor(() => {
      expect(saveSpy).toHaveBeenCalledTimes(1);
    });

    expect(saveSpy.mock.calls[0][0]).toBe("copy");
    expect(saveSpy.mock.calls[0][1].source_template_id).toBe(STARTER_ID);
    expect(saveSpy.mock.calls[0][1].source_template_revision).toBe(2);

    // Must surface explicit mismatch error and emit NO false success toast.
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        /returned the original starter layout without your edits/i,
      );
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledTimes(1);

    // Edits remain in the editor and Publish stays disabled until v2 is saved.
    expect(screen.getByRole("button", { name: /Step 1: Edited Board Details/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Publish Template" })).toBeDisabled();
    expect(onSaved).toHaveBeenCalledTimes(1);

    const firstRequestId = saveSpy.mock.calls[0][1].request_id;

    // Clicking Save Draft again submits action="revise" for v2 with a fresh request_id and preserved edits.
    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
    await waitFor(() => {
      expect(saveSpy).toHaveBeenCalledTimes(2);
    });

    expect(saveSpy.mock.calls[1][0]).toBe("revise");
    expect(saveSpy.mock.calls[1][1].template_id).toBe(CREATED_ID);
    expect(saveSpy.mock.calls[1][1].expected_revision).toBe(1);
    expect(saveSpy.mock.calls[1][1].request_id).not.toBe(firstRequestId);
    expect(saveSpy.mock.calls[1][1].definition?.steps[0].title).toBe("Edited Board Details");

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith("Template draft v2 saved.");
    });
    expect(screen.getByRole("button", { name: "Publish Template" })).not.toBeDisabled();
  });

  it("completes copy normally with v1 success toast when SQL readback matches submitted edits and source revision", async () => {
    const { editedDef } = makeStarterCopyConfig();
    const editedSqlDef = serializeToSqlDefinition(editedDef);

    const saveSpy = vi.spyOn(templateControl, "saveTemplateVersion").mockResolvedValueOnce({
      id: CREATED_ID,
      tenant_id: TENANT_ID,
      template_key: "board_copy_fixed",
      title: "Board Copy Fixed",
      description: "Desc",
      source_template_id: STARTER_ID,
      source_template_revision: 2,
      revision: 1,
      current_revision: 1,
      published_revision: null,
      state: "draft",
      published_at: null,
      definition: editedSqlDef,
    } as templateControl.MeetingTemplateVersion);

    render(
      <TemplateBuilderModal
        open
        mode="create"
        initialTemplate={null}
        initialCopyStarter={{
          sourceTemplateId: STARTER_ID,
          sourceTemplateRevision: 2,
          definition: editedDef,
          suggestedTitle: "Board Copy Fixed",
          suggestedKey: "board_copy_fixed",
          description: "Desc",
        }}
        ownerScopeTenantId={TENANT_ID}
        scopeOptions={[{ value: TENANT_ID, label: "Acme Corp" }]}
        availableTemplates={[]}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
    await waitFor(() => {
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(toast.success).toHaveBeenCalledWith("Template draft v1 saved.");
    });
    expect(saveSpy.mock.calls[0][1].source_template_revision).toBe(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Publish Template" })).not.toBeDisabled();
  });

  it("flags provenance mismatch when SQL readback reports a different starter revision", async () => {
    const { editedDef } = makeStarterCopyConfig();
    const editedSqlDef = serializeToSqlDefinition(editedDef);

    vi.spyOn(templateControl, "saveTemplateVersion").mockResolvedValueOnce({
      id: CREATED_ID,
      tenant_id: TENANT_ID,
      template_key: "board_copy_drift",
      title: "Board Copy Drift",
      description: "",
      source_template_id: STARTER_ID,
      source_template_revision: 3,
      revision: 1,
      current_revision: 1,
      published_revision: null,
      state: "draft",
      published_at: null,
      definition: editedSqlDef,
    } as templateControl.MeetingTemplateVersion);

    render(
      <TemplateBuilderModal
        open
        mode="create"
        initialTemplate={null}
        initialCopyStarter={{
          sourceTemplateId: STARTER_ID,
          sourceTemplateRevision: 2,
          definition: editedDef,
          suggestedTitle: "Board Copy Drift",
          suggestedKey: "board_copy_drift",
          description: "",
        }}
        ownerScopeTenantId={TENANT_ID}
        scopeOptions={[{ value: TENANT_ID, label: "Acme Corp" }]}
        availableTemplates={[]}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        /reported starter revision v3 instead of v2/i,
      );
    });
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("offers Reload Starter recovery on stale-source rejection while preserving edits and rotating request_id", async () => {
    const { editedDef } = makeStarterCopyConfig();
    const editedSqlDef = serializeToSqlDefinition(editedDef);

    const staleErr = new Error("Starter changed; reload before copying");
    staleErr.name = "TemplateMutationRejected";

    const readSpy = vi.spyOn(templateControl, "readManagedTemplate").mockResolvedValueOnce({
      id: STARTER_ID,
      tenant_id: null,
      template_key: "global_board",
      title: "Global Board",
      description: "",
      source_template_id: null,
      revision: 3,
      current_revision: 3,
      published_revision: 3,
      state: "published",
      published_at: "2026-12-23T00:00:00Z",
      definition: editedSqlDef,
    });

    const saveSpy = vi
      .spyOn(templateControl, "saveTemplateVersion")
      .mockRejectedValueOnce(staleErr)
      .mockResolvedValueOnce({
        id: CREATED_ID,
        tenant_id: TENANT_ID,
        template_key: "board_copy_reloaded",
        title: "Board Copy Reloaded",
        description: "",
        source_template_id: STARTER_ID,
        source_template_revision: 3,
        revision: 1,
        current_revision: 1,
        published_revision: null,
        state: "draft",
        published_at: null,
        definition: editedSqlDef,
      } as templateControl.MeetingTemplateVersion);

    render(
      <TemplateBuilderModal
        open
        mode="create"
        initialTemplate={null}
        initialCopyStarter={{
          sourceTemplateId: STARTER_ID,
          sourceTemplateRevision: 2,
          definition: editedDef,
          suggestedTitle: "Board Copy Reloaded",
          suggestedKey: "board_copy_reloaded",
          description: "",
        }}
        ownerScopeTenantId={TENANT_ID}
        scopeOptions={[{ value: TENANT_ID, label: "Acme Corp" }]}
        availableTemplates={[]}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/Starter changed; reload before copying/i);
    });
    expect(screen.getByRole("button", { name: "Reload Starter" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Choose Different Template" })).toBeInTheDocument();

    const firstRequestId = saveSpy.mock.calls[0][1].request_id;

    // Reload Starter updates pinned revision to v3 while keeping edited step title intact.
    fireEvent.click(screen.getByRole("button", { name: "Reload Starter" }));
    await waitFor(() => {
      expect(readSpy).toHaveBeenCalledWith(STARTER_ID);
      expect(toast.success).toHaveBeenCalledWith(
        expect.stringContaining("Starter updated to published v3"),
      );
    });
    expect(screen.getByRole("button", { name: /Step 1: Edited Board Details/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
    await waitFor(() => {
      expect(saveSpy).toHaveBeenCalledTimes(2);
    });
    expect(saveSpy.mock.calls[1][0]).toBe("copy");
    expect(saveSpy.mock.calls[1][1].source_template_revision).toBe(3);
    expect(saveSpy.mock.calls[1][1].request_id).not.toBe(firstRequestId);
  });

  it("clears both source_template_id and source_template_revision when switching to the built-in classic starter or a company template", async () => {
    const { starterDef, editedDef } = makeStarterCopyConfig();
    const starterSqlDef = serializeToSqlDefinition(starterDef);
    const companyEntry: templateControl.MeetingTemplateDirectoryEntry = {
      id: "55555555-5555-4555-8555-555555555555",
      tenant_id: TENANT_ID,
      template_key: "company_tpl",
      title: "Company Custom Template",
      description: "Tenant owned",
      source_template_id: null,
      revision: 1,
      published_revision: 1,
      step_count: starterDef.steps.length,
      updated_at: "2026-12-22T00:00:00Z",
    };

    vi.spyOn(templateControl, "readManagedTemplate").mockResolvedValueOnce({
      id: companyEntry.id,
      tenant_id: TENANT_ID,
      template_key: companyEntry.template_key,
      title: companyEntry.title,
      description: companyEntry.description,
      source_template_id: null,
      revision: 1,
      current_revision: 1,
      published_revision: 1,
      state: "published",
      published_at: "2026-12-22T00:00:00Z",
      definition: starterSqlDef,
    });

    const saveSpy = vi.spyOn(templateControl, "saveTemplateVersion").mockResolvedValueOnce({
      id: CREATED_ID,
      tenant_id: TENANT_ID,
      template_key: "switched_tpl",
      title: "Switched Template",
      description: "",
      source_template_id: null,
      revision: 1,
      current_revision: 1,
      published_revision: null,
      state: "draft",
      published_at: null,
      definition: starterSqlDef,
    });

    render(
      <TemplateBuilderModal
        open
        mode="create"
        initialTemplate={null}
        initialCopyStarter={{
          sourceTemplateId: STARTER_ID,
          sourceTemplateRevision: 2,
          definition: editedDef,
          suggestedTitle: "Switched Template",
          suggestedKey: "switched_tpl",
          description: "",
        }}
        ownerScopeTenantId={TENANT_ID}
        scopeOptions={[{ value: TENANT_ID, label: "Acme Corp" }]}
        availableTemplates={[companyEntry]}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Templates" }));
    fireEvent.click(screen.getByRole("button", { name: "Use template Company Custom Template" }));

    await waitFor(() => {
      expect(screen.getByLabelText(/Template Name/i)).toHaveValue("Switched Template");
    });

    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
    await waitFor(() => {
      expect(saveSpy).toHaveBeenCalledTimes(1);
    });
    expect(saveSpy.mock.calls[0][0]).toBe("create");
    expect("source_template_id" in saveSpy.mock.calls[0][1]).toBe(false);
    expect("source_template_revision" in saveSpy.mock.calls[0][1]).toBe(false);
  });

  it("ignores Escape close while save is in flight and rotates request_id after TemplateMutationRejected", async () => {
    const { starterDef } = makeStarterCopyConfig();
    const onClose = vi.fn();
    let rejectFirst!: (err: Error) => void;

    const saveSpy = vi
      .spyOn(templateControl, "saveTemplateVersion")
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectFirst = reject;
          }),
      )
      .mockRejectedValueOnce(new Error("network timeout"))
      .mockRejectedValueOnce(new Error("network timeout again"));

    render(
      <TemplateBuilderModal
        open
        mode="create"
        initialTemplate={null}
        initialCopyStarter={{
          sourceTemplateId: null,
          definition: starterDef,
          suggestedTitle: "Idempotency Test Template",
          suggestedKey: "idempotency_test_tpl",
          description: "",
        }}
        ownerScopeTenantId={TENANT_ID}
        scopeOptions={[{ value: TENANT_ID, label: "Acme Corp" }]}
        availableTemplates={[]}
        onClose={onClose}
        onSaved={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
    await waitFor(() => {
      expect(saveSpy).toHaveBeenCalledTimes(1);
    });

    // Escape during in-flight mutation must not close or show discard confirmation.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByText(/Discard unsaved changes\?/i)).not.toBeInTheDocument();

    const rejected = new Error("Conflict");
    rejected.name = "TemplateMutationRejected";
    rejectFirst(rejected);

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("Conflict");
    });

    const firstId = saveSpy.mock.calls[0][1].request_id;

    // Retry after definitive SQL rejection must use a fresh request_id.
    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
    await waitFor(() => {
      expect(saveSpy).toHaveBeenCalledTimes(2);
    });
    const secondId = saveSpy.mock.calls[1][1].request_id;
    expect(secondId).not.toBe(firstId);

    // Retry after uncertain network error must REUSE the exact same request_id.
    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
    await waitFor(() => {
      expect(saveSpy).toHaveBeenCalledTimes(3);
    });
    expect(saveSpy.mock.calls[2][1].request_id).toBe(secondId);
  });
});
