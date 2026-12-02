import React from "react";
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { store } from "../app/store/store";
import { setCurrentUser } from "../app/store/currentUserSlice";
import { cloneStepFromCatalog } from "../app/pages/meetings/templateEngine/meetingStepCatalog";
import { DynamicMeetingWizard } from "../app/pages/return-register/DynamicMeetingWizard";
import { EditFieldModal } from "../app/pages/meetings/template-builder/EditFieldModal";
import { TemplateBuilderModal } from "../app/pages/meetings/template-builder/TemplateBuilderModal";
import { SavedMeetingTemplatePanel } from "../app/pages/meetings/templateEngine/SavedMeetingTemplatePanel";
import { EntryForm } from "../app/components/forms/EntryForm";
import { validateFile } from "../app/utils/documentFileValidation";
import * as templateControl from "../app/services/saas/meetingTemplateControl";
import {
  stageTemplateFieldFile,
  type StagedFileReference,
} from "../app/services/meetings/stagedFileService";
import { convayAuth } from "../app/services/supabase/convayAuth";
import { supabaseDocumentContentStore } from "../app/services/repositories/supabaseDocumentContentStore";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const ACTOR_ID = "22222222-2222-4222-8222-222222222222";

function makePdfFile(name = "board-brief.pdf", content = "%PDF-1.4\n1 0 obj\n<<>>\nendobj\n"): File {
  return new File([content], name, { type: "application/pdf", lastModified: 1700000000000 });
}

function renderWithStore(ui: React.ReactElement) {
  store.dispatch(
    setCurrentUser({
      id: ACTOR_ID,
      name: "Ayesha Rahman",
      email: "ayesha@convay.example",
      role: "admin",
      tenant_id: TENANT_ID,
    } as Parameters<typeof setCurrentUser>[0]),
  );
  return render(<Provider store={store}>{ui}</Provider>);
}

describe("Convay D02-D08 Functional & Security Closure", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("D03: validateFile rejects zero-byte files cleanly before upload", async () => {
    const emptyPdf = new File([], "empty.pdf", { type: "application/pdf" });
    const res = await validateFile(emptyPdf, [".pdf"], 2);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toMatch(/empty|at least 1 byte/i);
    }
  });

  it("D04/D05: stageTemplateFieldFile rejects spoofed actors/tenants, returns exact 5 canonical keys, and resumes from checkpoint without duplicating metadata on retry", async () => {
    const pdf = makePdfFile("resolution-pack.pdf");

    await expect(
      stageTemplateFieldFile({
        file: pdf,
        tenantId: TENANT_ID,
        actorUserId: "current_user",
        meetingKey: "MTG-501",
        fieldKey: "brief_file",
      }),
    ).rejects.toThrow(/Authenticated actor user ID is required/i);

    await expect(
      stageTemplateFieldFile({
        file: pdf,
        tenantId: "default_tenant",
        actorUserId: ACTOR_ID,
        meetingKey: "MTG-501",
        fieldKey: "brief_file",
      }),
    ).rejects.toThrow(/active company workspace session/i);

    const regSpy = vi.spyOn(convayAuth, "registry").mockResolvedValue({ records: [], revision: 1 });
    const putSpy = vi
      .spyOn(supabaseDocumentContentStore, "putOriginalFile")
      .mockRejectedValueOnce(new Error("Temporary storage outage"))
      .mockResolvedValueOnce("file:DOC-1:DV-1");

    let capturedIds: { docId?: string; verId?: string } = {};
    const authSpy = vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(async (path, init) => {
      if (path.includes("/rest/v1/rpc/convay_read_staged_file_reference")) {
        const body = JSON.parse(String(init?.body ?? "{}"));
        capturedIds = { docId: body.p_document_id, verId: body.p_version_id };
        return new Response(
          JSON.stringify({
            document_id: body.p_document_id,
            version_id: body.p_version_id,
            content_id: `file:${body.p_document_id}:${body.p_version_id}`,
            storage_path: `${body.p_document_id}/${body.p_version_id}/original/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa`,
            storage_version: "etag-v1",
            extra_ignored_key: "must-strip",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("[]", { status: 200 });
    });

    // Attempt 1 fails on binary storage upload after bms.documents + bms.docversions succeeded
    await expect(
      stageTemplateFieldFile({
        file: pdf,
        tenantId: TENANT_ID,
        actorUserId: ACTOR_ID,
        actorDisplayName: "Ayesha Rahman",
        meetingKey: "MTG-501",
        fieldKey: "brief_file",
      }),
    ).rejects.toThrow("Temporary storage outage");

    expect(regSpy).toHaveBeenCalledTimes(2);
    // Ensure real actor name/ID used, never "Current User"
    expect(JSON.stringify(regSpy.mock.calls)).not.toContain("Current User");

    // Attempt 2 resumes without recreating bms.documents or bms.docversions!
    const staged = await stageTemplateFieldFile({
      file: pdf,
      tenantId: TENANT_ID,
      actorUserId: ACTOR_ID,
      actorDisplayName: "Ayesha Rahman",
      meetingKey: "MTG-501",
      fieldKey: "brief_file",
    });

    expect(regSpy).toHaveBeenCalledTimes(2);
    expect(putSpy).toHaveBeenCalledTimes(2);
    expect(authSpy).toHaveBeenCalled();
    expect(Object.keys(staged).sort()).toEqual([
      "content_id",
      "document_id",
      "storage_path",
      "storage_version",
      "version_id",
    ]);
    expect(staged.document_id).toBe(capturedIds.docId);
    expect(staged.version_id).toBe(capturedIds.verId);
  });

  it("D04: EntryForm restores existing staged references alongside new files, enforces required + maxFiles, and allows removal", async () => {
    const existingRef: StagedFileReference = {
      document_id: "DOC-EXISTING1",
      version_id: "DV-EXISTING1",
      content_id: "file:DOC-EXISTING1:DV-EXISTING1",
      storage_path: "DOC-EXISTING1/DV-EXISTING1/original/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      storage_version: "v1",
    };

    vi.spyOn(convayAuth, "authenticatedRequest").mockResolvedValue(
      new Response(
        JSON.stringify([
          {
            id: existingRef.content_id,
            document_id: existingRef.document_id,
            file_name: "signed-mandate.pdf",
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const onSubmit = vi.fn();
    render(
      <EntryForm
        fields={[
          {
            key: "brief_file",
            label: "Supplemental Brief",
            type: "file",
            required: true,
            maxFiles: 2,
          },
        ]}
        initialValues={{
          tenant_id: TENANT_ID,
          brief_file: [existingRef],
        }}
        closeOnSubmit={false}
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("signed-mandate.pdf")).toBeInTheDocument();
    });
    expect(screen.getByText("1 of 2 files selected")).toBeInTheDocument();

    // Submit succeeds cleanly when existing staged ref satisfies required
    fireEvent.submit(document.querySelector("form")!);
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          brief_file: [existingRef],
        }),
      );
    });

    // Removing staged file re-triggers required blocker on submit
    fireEvent.click(screen.getByRole("button", { name: "Remove signed-mandate.pdf" }));
    expect(screen.queryByText("signed-mandate.pdf")).not.toBeInTheDocument();
    fireEvent.submit(document.querySelector("form")!);
    expect(await screen.findByRole("alert")).toHaveTextContent("This field is required");
  });

  it("D02/D06: DynamicMeetingWizard blocks concurrent double-clicks during async file upload and never uploads hidden conditional files", async () => {
    const step = cloneStepFromCatalog("MT-41", [], { title: "Attachments" });
    step.sections[0].fields = [
      {
        id: "mode_choice",
        key: "mode_choice",
        label: "Mode Choice",
        uiType: "text",
        sqlType: "string",
        width: "half",
        defaultValue: "NoFile",
      },
      {
        id: "visible_file",
        key: "visible_file",
        label: "Visible Attachment",
        uiType: "file",
        sqlType: "file",
        width: "full",
      },
      {
        id: "hidden_file",
        key: "hidden_file",
        label: "Hidden Attachment",
        uiType: "file",
        sqlType: "file",
        width: "full",
        condition: { fieldKey: "mode_choice", operator: "equals", value: "Attach" },
      },
    ];

    let releaseStage!: (ref: StagedFileReference) => void;
    const stageDeferred = new Promise<StagedFileReference>((resolve) => {
      releaseStage = resolve;
    });

    const visiblePdf = makePdfFile("visible.pdf");
    const hiddenPdf = makePdfFile("hidden.pdf");

    vi.spyOn(convayAuth, "registry").mockResolvedValue({ records: [], revision: 1 });
    const putSpy = vi
      .spyOn(supabaseDocumentContentStore, "putOriginalFile")
      .mockImplementation(() => stageDeferred.then((r) => r.content_id));
    vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(async (path, init) => {
      if (path.includes("/rest/v1/rpc/convay_read_staged_file_reference")) {
        const body = JSON.parse(String(init?.body ?? "{}"));
        return new Response(
          JSON.stringify({
            document_id: body.p_document_id,
            version_id: body.p_version_id,
            content_id: `file:${body.p_document_id}:${body.p_version_id}`,
            storage_path: `${body.p_document_id}/${body.p_version_id}/original/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa`,
            storage_version: "etag-v1",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("[]", { status: 200 });
    });

    const onSubmitMeeting = vi.fn().mockResolvedValue(true);

    renderWithStore(
      <DynamicMeetingWizard
        open
        mode="create"
        templateMeta={{
          templateId: "33333333-3333-4333-8333-333333333333",
          templateRevision: 1,
          templateTitle: "Custom Upload Template",
          tenantId: TENANT_ID,
        }}
        definition={{ steps: [step] }}
        initialValues={{
          mode_choice: "NoFile",
          visible_file: [visiblePdf],
          hidden_file: [hiddenPdf],
        }}
        onClose={vi.fn()}
        onSubmitMeeting={onSubmitMeeting}
      />,
    );

    const submitBtn = screen.getByRole("button", { name: "Schedule Meeting" });
    fireEvent.click(submitBtn);
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(putSpy).toHaveBeenCalledTimes(1);
    });

    releaseStage({
      document_id: "DOC-VIS1",
      version_id: "DV-VIS1",
      content_id: "file:DOC-VIS1:DV-VIS1",
      storage_path: "DOC-VIS1/DV-VIS1/original/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      storage_version: "etag-v1",
    });

    await waitFor(() => {
      expect(onSubmitMeeting).toHaveBeenCalledTimes(1);
    });

    const submittedValues = onSubmitMeeting.mock.calls[0][0] as Record<string, unknown>;
    expect(Array.isArray(submittedValues.visible_file)).toBe(true);
    expect(submittedValues.hidden_file).toBeUndefined();
  });

  it("D06: EditFieldModal preserves string condition values ('true'/'false') for text/select parents", () => {
    const step = cloneStepFromCatalog("MT-41", [], { title: "Rules Step" });
    step.sections[0].fields = [
      {
        id: "flag_text",
        key: "flag_text",
        label: "Flag Text",
        uiType: "text",
        sqlType: "string",
        width: "half",
      },
      {
        id: "dependent_note",
        key: "dependent_note",
        label: "Dependent Note",
        uiType: "text",
        sqlType: "string",
        width: "half",
      },
    ];
    const onSave = vi.fn();
    render(
      <EditFieldModal
        open
        mode="edit"
        steps={[step]}
        sourceStepId={step.id}
        sourceSectionId={step.sections[0].id}
        initialField={step.sections[0].fields[1]}
        onClose={vi.fn()}
        onSave={onSave}
      />,
    );

    fireEvent.mouseDown(screen.getByLabelText(/Show Only When Field/i));
    fireEvent.click(screen.getByRole("option", { name: /Flag Text \(flag_text\)/i }));
    fireEvent.change(screen.getByLabelText(/Matches Value/i), { target: { value: "true" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Field" }));

    expect(onSave).toHaveBeenCalledOnce();
    expect(onSave.mock.calls[0][0].field.condition).toEqual({
      fieldKey: "flag_text",
      operator: "equals",
      value: "true",
    });
  });

  it("D05: SavedMeetingTemplatePanel renders Download button with authorized filename and surfaces ACL errors", async () => {
    const step = cloneStepFromCatalog("MT-41", [], { title: "Supporting Papers" });
    step.sections[0].fields = [
      {
        id: "brief_file",
        key: "brief_file",
        label: "Supplemental Brief",
        uiType: "file",
        sqlType: "file",
        width: "full",
        required: false,
      },
    ];
    const ref: StagedFileReference = {
      document_id: "DOC-READ1",
      version_id: "DV-READ1",
      content_id: "file:DOC-READ1:DV-READ1",
      storage_path: "DOC-READ1/DV-READ1/original/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      storage_version: "v1",
    };

    vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(async (path) => {
      if (path.includes("/rest/v1/convay_document_content")) {
        return new Response(
          JSON.stringify([{ id: ref.content_id, document_id: ref.document_id, file_name: "audit-report.pdf" }]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (path.includes("/storage/v1/object/authenticated/convay-documents/")) {
        return new Response("Forbidden", { status: 403 });
      }
      return new Response("null", { status: 403 });
    });

    render(
      <SavedMeetingTemplatePanel
        phases={["planning"]}
        meeting={{
          id: "MTG-900",
          meeting_id: "MTG-900",
          template_id: "33333333-3333-4333-8333-333333333333",
          template_title: "Board Pack Flow",
          template_revision: 1,
          template_snapshot_json: JSON.stringify({ steps: [step] }),
          custom_fields_json: JSON.stringify({ brief_file: [ref] }),
        }}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("audit-report.pdf")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: "Download audit-report.pdf" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/not authorized|unavailable/i);
  });

  it("D08: TemplateBuilderModal confirms before overwriting dirty edits on Load Revision and ignores stale responses after close", async () => {
    const step = cloneStepFromCatalog("MT-41", [], { title: "Custom Step" });
    step.sections[0].fields = [];

    const initialVersion: templateControl.MeetingTemplateVersion = {
      id: "44444444-4444-4444-8444-444444444444",
      tenant_id: TENANT_ID,
      template_key: "board_custom",
      title: "Current Draft Title",
      description: "Desc",
      revision: 2,
      current_revision: 2,
      published_revision: null,
      state: "draft",
      source_template_id: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      definition: {
        schema_version: 3,
        steps: [
          {
            id: step.id,
            title: step.title,
            short_title: step.shortTitle,
            phase: step.phase,
            catalog_id: step.catalogId,
            handler: step.handler,
            component_id: step.componentId,
            capability_status: step.capabilityStatus,
            icon_key: step.iconKey,
            sections: [],
          },
        ],
      },
    };

    let resolveRev!: (val: templateControl.MeetingTemplateVersion) => void;
    const readSpy = vi.spyOn(templateControl, "readManagedTemplate").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRev = resolve;
        }),
    );

    const { rerender } = render(
      <TemplateBuilderModal
        open
        mode="edit"
        initialTemplate={initialVersion}
        ownerScopeTenantId={TENANT_ID}
        scopeOptions={[{ value: TENANT_ID, label: "Workspace" }]}
        availableTemplates={[]}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    // Dirty the title
    fireEvent.change(screen.getByLabelText(/Template Name/i), {
      target: { value: "Unsaved Edited Title" },
    });

    // Open Advanced & trigger Load Revision -> must prompt dirty confirmation first
    fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
    fireEvent.click(screen.getByRole("button", { name: "Load Revision" }));
    expect(readSpy).not.toHaveBeenCalled();
    expect(screen.getByText(/Replace unsaved changes with revision\?/i)).toBeInTheDocument();

    // Confirm Load Revision
    fireEvent.click(screen.getAllByRole("button", { name: "Load Revision" }).at(-1)!);
    await waitFor(() => {
      expect(readSpy).toHaveBeenCalledTimes(1);
    });

    // Close modal before response resolves -> late response must be ignored cleanly
    rerender(
      <TemplateBuilderModal
        open={false}
        mode="edit"
        initialTemplate={initialVersion}
        ownerScopeTenantId={TENANT_ID}
        scopeOptions={[{ value: TENANT_ID, label: "Workspace" }]}
        availableTemplates={[]}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    resolveRev({
      ...initialVersion,
      revision: 1,
      title: "Stale Late Revision Title",
    });

    await Promise.resolve();
    expect(screen.queryByDisplayValue("Stale Late Revision Title")).not.toBeInTheDocument();
  });
});
