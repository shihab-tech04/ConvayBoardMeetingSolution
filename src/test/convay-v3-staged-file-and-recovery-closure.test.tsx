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
  clearStagedFileNameCache,
  computeDeterministicStagedIds,
  computeFileFingerprint,
  computeStagedReceiptStorageKey,
  downloadStagedTemplateFile,
  formatStagedFileDisplayName,
  removeUncommittedStagedFile,
  resolveStagedFileMetadata,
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

    const authSpy = vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(async (path) => {
      if (path.includes("/rest/v1/rpc/convay_read_staged_file_reference")) {
        return new Response(JSON.stringify(ref), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (path.includes("/rest/v1/convay_document_content")) {
        return new Response(
          JSON.stringify([{
            id: ref.content_id,
            document_id: ref.document_id,
            version_id: ref.version_id,
            storage_path: ref.storage_path,
            file_name: "audit-report.pdf",
          }]),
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
          tenant_id: TENANT_ID,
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
    expect(authSpy.mock.calls.some(([p]) => p.includes("/rest/v1/rpc/convay_read_staged_file_reference"))).toBe(true);
    expect(authSpy.mock.calls.some(([p]) => p.includes("/storage/v1/object/authenticated/convay-documents/"))).toBe(true);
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

  it("Batch B: indistinguishable-metadata files with different bytes produce distinct SHA-256 fingerprints and document IDs", async () => {
    const fileA = makePdfFile("same-name.pdf", "%PDF-1.4\n%%content-AAAA\n");
    const fileB = makePdfFile("same-name.pdf", "%PDF-1.4\n%%content-BBBB\n");
    expect(fileA.size).toBe(fileB.size);
    expect(fileA.lastModified).toBe(fileB.lastModified);

    const [fpA, fpB] = await Promise.all([
      computeFileFingerprint(fileA),
      computeFileFingerprint(fileB),
    ]);
    expect(fpA).not.toBe(fpB);

    vi.spyOn(convayAuth, "registry").mockResolvedValue({ records: [], revision: 1 });
    vi.spyOn(supabaseDocumentContentStore, "putOriginalFile").mockResolvedValue("file:ok:ok");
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

    const stagedA = await stageTemplateFieldFile({
      file: fileA,
      tenantId: TENANT_ID,
      actorUserId: ACTOR_ID,
      meetingKey: "MTG-FP",
      fieldKey: "brief_file",
    });
    const stagedB = await stageTemplateFieldFile({
      file: fileB,
      tenantId: TENANT_ID,
      actorUserId: ACTOR_ID,
      meetingKey: "MTG-FP",
      fieldKey: "brief_file",
    });
    expect(stagedA.document_id).not.toBe(stagedB.document_id);
    expect(stagedA.version_id).not.toBe(stagedB.version_id);
  });

  it("Batch B: downloadStagedTemplateFile fails closed without tenantId or on 5-key mismatch, and cache clears on scope/session change", async () => {
    const ref: StagedFileReference = {
      document_id: "DOC-PIN1",
      version_id: "DV-PIN1",
      content_id: "file:DOC-PIN1:DV-PIN1",
      storage_path: "DOC-PIN1/DV-PIN1/original/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      storage_version: "v1",
    };

    const storageSpy = vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(async (path) => {
      if (path.includes("/rest/v1/rpc/convay_read_staged_file_reference")) {
        return new Response(
          JSON.stringify({ ...ref, storage_version: "v2-drifted" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (path.includes("/rest/v1/convay_document_content")) {
        return new Response(
          JSON.stringify([{
            id: ref.content_id,
            document_id: ref.document_id,
            version_id: ref.version_id,
            storage_path: ref.storage_path,
            file_name: "scoped-secret.pdf",
          }]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Unexpected storage hit", { status: 500 });
    });

    await expect(downloadStagedTemplateFile(ref, { tenantId: null, actorUserId: ACTOR_ID })).rejects.toThrow(
      /active company workspace session/i,
    );
    await expect(downloadStagedTemplateFile(ref, { tenantId: TENANT_ID, actorUserId: ACTOR_ID })).rejects.toThrow(
      /no longer matches server storage state/i,
    );
    expect(storageSpy.mock.calls.some(([p]) => p.includes("/storage/v1/object/"))).toBe(false);

    // Filename cache isolates tenants/actors and clears cleanly
    const resolved = await resolveStagedFileMetadata([ref], { tenantId: TENANT_ID, actorUserId: ACTOR_ID });
    expect(resolved[ref.content_id]).toBe("scoped-secret.pdf");
    expect(formatStagedFileDisplayName(ref, undefined, { tenantId: TENANT_ID, actorUserId: ACTOR_ID })).toBe(
      "scoped-secret.pdf",
    );
    expect(
      formatStagedFileDisplayName(ref, undefined, {
        tenantId: "99999999-9999-4999-8999-999999999999",
        actorUserId: ACTOR_ID,
      }),
    ).toBe(`Attachment (${ref.document_id})`);
    clearStagedFileNameCache();
    expect(formatStagedFileDisplayName(ref, undefined, { tenantId: TENANT_ID, actorUserId: ACTOR_ID })).toBe(
      `Attachment (${ref.document_id})`,
    );
  });

  it("Batch B: stageTemplateFieldFile reconciles missing content on stale originalSaved checkpoint without recreating docs, and deduplicates concurrent uploads", async () => {
    const file = makePdfFile("reconcile.pdf", "%PDF-1.4\n%%reconcile\n");
    const regSpy = vi.spyOn(convayAuth, "registry").mockResolvedValue({ records: [], revision: 1 });
    const putSpy = vi
      .spyOn(supabaseDocumentContentStore, "putOriginalFile")
      .mockResolvedValue("file:ok:ok");

    let rpcAttempt = 0;
    vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(async (path, init) => {
      if (path.includes("/rest/v1/rpc/convay_read_staged_file_reference")) {
        rpcAttempt += 1;
        // Call 1 fails initial verification ("Document content unavailable"), triggering inline binary reconcile -> Call 2 succeeds.
        // Call 3 fails reverification of cached verifiedRef, triggering cross-attempt binary reconcile WITHOUT recreating metadata -> Call 4 succeeds.
        if (rpcAttempt === 1 || rpcAttempt === 3) {
          return new Response(JSON.stringify({ message: "Document content unavailable" }), {
            status: 400,
            headers: { "Content-Type": "application/json" },
          });
        }
        const body = JSON.parse(String(init?.body ?? "{}"));
        return new Response(
          JSON.stringify({
            document_id: body.p_document_id,
            version_id: body.p_version_id,
            content_id: `file:${body.p_document_id}:${body.p_version_id}`,
            storage_path: `${body.p_document_id}/${body.p_version_id}/original/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa`,
            storage_version: rpcAttempt >= 4 ? "etag-v2" : "etag-v1",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("[]", { status: 200 });
    });

    // Attempt 1 hits missing stored content on RPC verify, heals inline by re-uploading binary, and persists verified checkpoint
    const first = await stageTemplateFieldFile({
      file,
      tenantId: TENANT_ID,
      actorUserId: ACTOR_ID,
      meetingKey: "MTG-REC",
      fieldKey: "brief_file",
    });
    expect(first.storage_version).toBe("etag-v1");
    expect(regSpy).toHaveBeenCalledTimes(2);
    expect(putSpy).toHaveBeenCalledTimes(2);

    // Subsequent calls detect missing content on verifiedRef reverification, clear stale checkpoint & reconcile binary WITHOUT recreating docs, and dedupe concurrent calls
    const [resA, resB] = await Promise.all([
      stageTemplateFieldFile({
        file,
        tenantId: TENANT_ID,
        actorUserId: ACTOR_ID,
        meetingKey: "MTG-REC",
        fieldKey: "brief_file",
      }),
      stageTemplateFieldFile({
        file,
        tenantId: TENANT_ID,
        actorUserId: ACTOR_ID,
        meetingKey: "MTG-REC",
        fieldKey: "brief_file",
      }),
    ]);

    expect(regSpy).toHaveBeenCalledTimes(2);
    expect(putSpy).toHaveBeenCalledTimes(3);
    expect(resA.storage_version).toBe("etag-v2");
    expect(resA).toEqual(resB);
  });

  it("Batch B: DynamicMeetingWizard strips hidden conditional fields & refs on Save Draft, and suspends non-atomic client deletion", async () => {
    const step = cloneStepFromCatalog("MT-41", [], { title: "Draft Sanitization" });
    step.sections[0].fields = [
      {
        id: "show_extra",
        key: "show_extra",
        label: "Show Extra",
        uiType: "toggle",
        sqlType: "boolean",
        width: "half",
        defaultValue: false,
      },
      {
        id: "hidden_note",
        key: "hidden_note",
        label: "Hidden Note",
        uiType: "text",
        sqlType: "string",
        width: "full",
        condition: { fieldKey: "show_extra", operator: "equals", value: true },
      },
      {
        id: "hidden_file",
        key: "hidden_file",
        label: "Hidden Staged Ref",
        uiType: "file",
        sqlType: "file",
        width: "full",
        condition: { fieldKey: "show_extra", operator: "equals", value: true },
      },
    ];
    const hiddenRef: StagedFileReference = {
      document_id: "DOC-HID1",
      version_id: "DV-HID1",
      content_id: "file:DOC-HID1:DV-HID1",
      storage_path: "DOC-HID1/DV-HID1/original/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      storage_version: "v1",
    };
    const onSaveDraft = vi.fn().mockResolvedValue("MTG-DRAFT-1");

    renderWithStore(
      <DynamicMeetingWizard
        open
        mode="create"
        templateMeta={{
          templateId: "33333333-3333-4333-8333-333333333333",
          templateRevision: 1,
          templateTitle: "Sanitize Draft Template",
          tenantId: TENANT_ID,
        }}
        definition={{ steps: [step] }}
        initialValues={{
          show_extra: false,
          hidden_note: "stale conditional text",
          hidden_file: [hiddenRef],
        }}
        onClose={vi.fn()}
        onSaveDraft={onSaveDraft}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
    await waitFor(() => {
      expect(onSaveDraft).toHaveBeenCalledTimes(1);
    });
    const savedPayload = onSaveDraft.mock.calls[0][0] as Record<string, unknown>;
    expect(savedPayload.hidden_note).toBeUndefined();
    expect(savedPayload.hidden_file).toBeUndefined();

    // removeUncommittedStagedFile fails closed without calling deleteByDocument or destructive registry delete
    const deleteByDocSpy = vi.spyOn(supabaseDocumentContentStore, "deleteByDocument");
    const regDeleteSpy = vi.spyOn(convayAuth, "registry");
    const deleted = await removeUncommittedStagedFile({
      ref: hiddenRef,
      tenantId: TENANT_ID,
      actorUserId: ACTOR_ID,
    });
    expect(deleted).toBe(false);
    expect(deleteByDocSpy).not.toHaveBeenCalled();
    expect(regDeleteSpy).not.toHaveBeenCalled();
  });

  it("Section 3.B: registry recovery requires complete verified identity, defaults staged docs to Private, and blocks shared fallbacks", async () => {
    const pdf = makePdfFile("private-agenda.pdf", "%PDF-1.4\n%%private\n");

    await expect(
      stageTemplateFieldFile({
        file: pdf,
        tenantId: TENANT_ID,
        actorUserId: ACTOR_ID,
        meetingKey: "draft",
        fieldKey: "brief_file",
      }),
    ).rejects.toThrow(/scoped meeting identifier/i);

    await expect(
      stageTemplateFieldFile({
        file: pdf,
        tenantId: TENANT_ID,
        actorUserId: ACTOR_ID,
        meetingKey: "MTG-SEC-1",
        fieldKey: "attachment",
      }),
    ).rejects.toThrow(/valid template field key/i);

    const regSpy = vi
      .spyOn(convayAuth, "registry")
      .mockRejectedValueOnce(new Error("Ambiguous network failure after create"))
      .mockResolvedValueOnce({ records: [], revision: 1 });
    vi.spyOn(supabaseDocumentContentStore, "putOriginalFile").mockResolvedValue("file:ok:ok");

    // 1. Registry lookup returning incomplete row (missing created_by) must FAIL recovery cleanly
    vi.spyOn(convayAuth, "authenticatedRequest").mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            record_id: "DOC-WRONG",
            tenant_id: TENANT_ID,
            payload: { doc_name: "private-agenda.pdf", file_size: pdf.size },
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    await expect(
      stageTemplateFieldFile({
        file: pdf,
        tenantId: TENANT_ID,
        actorUserId: ACTOR_ID,
        meetingKey: "MTG-SEC-1",
        fieldKey: "brief_file",
      }),
    ).rejects.toThrow(/Ambiguous network failure after create/i);

    // Default confidentiality must preserve Private (never silently downgrade to Internal)
    const docCreatePayload = regSpy.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(docCreatePayload.confidentiality).toBe("Private");

    // 2. Retry succeeds when complete verified identity matches tenant_id, created_by, doc_id, doc_name, file_size
    regSpy.mockReset();
    regSpy
      .mockRejectedValueOnce(new Error("Duplicate after retry"))
      .mockResolvedValue({ records: [], revision: 1 });
    const recoveredDocId = String(docCreatePayload.doc_id);
    vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(async (path, init) => {
      if (path.includes("/rest/v1/convay_entity_records")) {
        return new Response(
          JSON.stringify([
            {
              record_id: recoveredDocId,
              tenant_id: TENANT_ID,
              created_by: ACTOR_ID,
              payload: {
                doc_id: recoveredDocId,
                doc_name: "private-agenda.pdf",
                file_size: pdf.size,
              },
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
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

    const staged = await stageTemplateFieldFile({
      file: pdf,
      tenantId: TENANT_ID,
      actorUserId: ACTOR_ID,
      meetingKey: "MTG-SEC-1",
      fieldKey: "brief_file",
    });
    expect(staged.document_id).toBe(recoveredDocId);
    expect(staged.document_id).toMatch(/^DOC-[0-9A-F]{32}$/);
    expect(staged.version_id).toMatch(/^DV-[0-9A-F]{32}$/);
  });

  it("Batch B: discards tampered localStorage receipt checkpoints whose metadata scope does not match", async () => {
    const pdf = makePdfFile("resumed.pdf", "%PDF-1.4\n%%tamper-check\n");
    const preIds = computeDeterministicStagedIds({
      tenantId: TENANT_ID,
      actorUserId: ACTOR_ID,
      meetingKey: "MTG-TAMPER",
      fieldKey: "brief_file",
      fileFingerprint: await computeFileFingerprint(pdf),
    });

    // Inject a forged receipt under ANY matching staged_file_receipt key with wrong fileSize & actorUserId
    const forgedRef: StagedFileReference = {
      document_id: preIds.documentId,
      version_id: preIds.versionId,
      content_id: `file:${preIds.documentId}:${preIds.versionId}`,
      storage_path: `${preIds.documentId}/${preIds.versionId}/original/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa`,
      storage_version: "forged-etag",
    };
    const fingerprint = await computeFileFingerprint(pdf);
    const seedPrefix = `convay:staged_file_receipt:${TENANT_ID}:${ACTOR_ID}:MTG-TAMPER:`;
    // Stage once via mocked SQL first to obtain exact storage key, then overwrite with mismatched fileSize
    const regSpy = vi.spyOn(convayAuth, "registry").mockResolvedValue({ records: [], revision: 1 });
    const putSpy = vi
      .spyOn(supabaseDocumentContentStore, "putOriginalFile")
      .mockResolvedValue("file:ok:ok");
    vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(async (path, init) => {
      if (String(path).includes("/rest/v1/rpc/convay_read_staged_file_reference")) {
        const body = JSON.parse(String(init?.body ?? "{}"));
        return new Response(
          JSON.stringify({
            document_id: body.p_document_id,
            version_id: body.p_version_id,
            content_id: `file:${body.p_document_id}:${body.p_version_id}`,
            storage_path: `${body.p_document_id}/${body.p_version_id}/original/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb`,
            storage_version: "etag-live",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("[]", { status: 200 });
    });

    await stageTemplateFieldFile({
      file: pdf,
      tenantId: TENANT_ID,
      actorUserId: ACTOR_ID,
      meetingKey: "MTG-TAMPER",
      fieldKey: "brief_file",
    });

    const receiptKeys: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith(seedPrefix)) receiptKeys.push(k);
    }
    expect(receiptKeys).toHaveLength(1);

    localStorage.setItem(
      receiptKeys[0],
      JSON.stringify({
        tenantId: TENANT_ID,
        actorUserId: "other-actor",
        meetingKey: "MTG-TAMPER",
        fieldKey: "brief_file",
        fileFingerprint: fingerprint,
        fileName: "resumed.pdf",
        fileSize: 999999,
        documentId: "DOC-FORGED",
        versionId: "DV-FORGED",
        metadataSaved: true,
        versionSaved: true,
        originalSaved: true,
        verifiedRef: forgedRef,
        updatedAt: new Date().toISOString(),
      }),
    );

    regSpy.mockClear();
    putSpy.mockClear();

    const cleanResult = await stageTemplateFieldFile({
      file: pdf,
      tenantId: TENANT_ID,
      actorUserId: ACTOR_ID,
      meetingKey: "MTG-TAMPER",
      fieldKey: "brief_file",
    });

    expect(cleanResult.document_id).toBe(preIds.documentId);
    expect(cleanResult.storage_version).toBe("etag-live");
    expect(regSpy).toHaveBeenCalledTimes(2);
    expect(putSpy).toHaveBeenCalledTimes(1);
  });

  it("Batch B: rejects receipt checkpoints with spoofed deterministic IDs, non-boolean flags, or mismatched pinned content_id, and heals stale server metadata flags", async () => {
    const pdf = makePdfFile("deterministic-check.pdf", "%PDF-1.4\n%%id-binding\n");
    const fingerprint = await computeFileFingerprint(pdf);
    const expectedIds = computeDeterministicStagedIds({
      tenantId: TENANT_ID,
      actorUserId: ACTOR_ID,
      meetingKey: "MTG-ID-BIND",
      fieldKey: "brief_file",
      fileFingerprint: fingerprint,
    });

    const regSpy = vi.spyOn(convayAuth, "registry").mockResolvedValue({ records: [], revision: 1 });
    const putSpy = vi
      .spyOn(supabaseDocumentContentStore, "putOriginalFile")
      .mockResolvedValue("file:ok:ok");
    vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(async (path, init) => {
      if (String(path).includes("/rest/v1/rpc/convay_read_staged_file_reference")) {
        const body = JSON.parse(String(init?.body ?? "{}"));
        return new Response(
          JSON.stringify({
            document_id: body.p_document_id,
            version_id: body.p_version_id,
            content_id: `file:${body.p_document_id}:${body.p_version_id}`,
            storage_path: `${body.p_document_id}/${body.p_version_id}/original/cccccccc-cccc-4ccc-8ccc-cccccccccccc`,
            storage_version: "etag-det",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("[]", { status: 200 });
    });

    await stageTemplateFieldFile({
      file: pdf,
      tenantId: TENANT_ID,
      actorUserId: ACTOR_ID,
      meetingKey: "MTG-ID-BIND",
      fieldKey: "brief_file",
    });

    const prefix = `convay:staged_file_receipt:${TENANT_ID}:${ACTOR_ID}:MTG-ID-BIND:`;
    let receiptKey = "";
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) receiptKey = k;
    }
    expect(receiptKey).toBeTruthy();

    // 1. Matching scope metadata, but spoofed documentId + mismatched verifiedRef.content_id
    localStorage.setItem(
      receiptKey,
      JSON.stringify({
        tenantId: TENANT_ID,
        actorUserId: ACTOR_ID,
        meetingKey: "MTG-ID-BIND",
        fieldKey: "brief_file",
        fileFingerprint: fingerprint,
        fileName: "deterministic-check.pdf",
        fileSize: pdf.size,
        documentId: "DOC-SPOOFED",
        versionId: expectedIds.versionId,
        metadataSaved: true,
        versionSaved: true,
        originalSaved: true,
        verifiedRef: {
          document_id: expectedIds.documentId,
          version_id: expectedIds.versionId,
          content_id: "file:DOC-SPOOFED:DV-SPOOFED",
          storage_path: `${expectedIds.documentId}/${expectedIds.versionId}/original/cccccccc-cccc-4ccc-8ccc-cccccccccccc`,
          storage_version: "etag-det",
        },
        updatedAt: new Date().toISOString(),
      }),
    );

    regSpy.mockClear();
    putSpy.mockClear();

    const recovered = await stageTemplateFieldFile({
      file: pdf,
      tenantId: TENANT_ID,
      actorUserId: ACTOR_ID,
      meetingKey: "MTG-ID-BIND",
      fieldKey: "brief_file",
    });
    expect(recovered.document_id).toBe(expectedIds.documentId);
    expect(recovered.content_id).toBe(`file:${expectedIds.documentId}:${expectedIds.versionId}`);
    expect(regSpy).toHaveBeenCalledTimes(2);
    expect(putSpy).toHaveBeenCalledTimes(1);

    // 1b. Non-boolean flag in checkpoint must also be rejected fail-closed
    localStorage.setItem(
      receiptKey,
      JSON.stringify({
        tenantId: TENANT_ID,
        actorUserId: ACTOR_ID,
        meetingKey: "MTG-ID-BIND",
        fieldKey: "brief_file",
        fileFingerprint: fingerprint,
        fileName: "deterministic-check.pdf",
        fileSize: pdf.size,
        documentId: expectedIds.documentId,
        versionId: expectedIds.versionId,
        metadataSaved: "true",
        versionSaved: true,
        originalSaved: false,
        updatedAt: new Date().toISOString(),
      }),
    );
    regSpy.mockClear();
    putSpy.mockClear();
    await stageTemplateFieldFile({
      file: pdf,
      tenantId: TENANT_ID,
      actorUserId: ACTOR_ID,
      meetingKey: "MTG-ID-BIND",
      fieldKey: "brief_file",
    });
    expect(regSpy).toHaveBeenCalledTimes(2);
    expect(putSpy).toHaveBeenCalledTimes(1);

    // 2. Stale metadataSaved=true/versionSaved=true checkpoint when server rows are missing
    localStorage.setItem(
      receiptKey,
      JSON.stringify({
        tenantId: TENANT_ID,
        actorUserId: ACTOR_ID,
        meetingKey: "MTG-ID-BIND",
        fieldKey: "brief_file",
        fileFingerprint: fingerprint,
        fileName: "deterministic-check.pdf",
        fileSize: pdf.size,
        documentId: expectedIds.documentId,
        versionId: expectedIds.versionId,
        metadataSaved: true,
        versionSaved: true,
        originalSaved: false,
        updatedAt: new Date().toISOString(),
      }),
    );
    regSpy.mockClear();
    putSpy.mockClear();
    putSpy
      .mockRejectedValueOnce(new Error("new row violates row-level security policy"))
      .mockResolvedValueOnce("file:ok:ok");

    const healed = await stageTemplateFieldFile({
      file: pdf,
      tenantId: TENANT_ID,
      actorUserId: ACTOR_ID,
      meetingKey: "MTG-ID-BIND",
      fieldKey: "brief_file",
    });
    expect(healed.document_id).toBe(expectedIds.documentId);
    expect(regSpy).toHaveBeenCalledTimes(2);
    expect(putSpy).toHaveBeenCalledTimes(2);
  });

  it("Batch B: DynamicMeetingWizard strips multi-level hidden descendants (A -> B -> C) even with no new files", async () => {
    const step = cloneStepFromCatalog("MT-41", [], { title: "Chain Sanitization" });
    step.sections[0].fields = [
      {
        id: "parent_flag",
        key: "parent_flag",
        label: "Parent Toggle",
        uiType: "toggle",
        sqlType: "boolean",
        width: "half",
        defaultValue: true,
      },
      {
        id: "child_select",
        key: "child_select",
        label: "Child Choice",
        uiType: "select",
        sqlType: "string",
        width: "half",
        options: ["Alpha", "Beta"],
        defaultValue: "Alpha",
        condition: { fieldKey: "parent_flag", operator: "equals", value: true },
      },
      {
        id: "grandchild_note",
        key: "grandchild_note",
        label: "Grandchild Note",
        uiType: "text",
        sqlType: "string",
        width: "full",
        defaultValue: "Stale grandchild text",
        condition: { fieldKey: "child_select", operator: "equals", value: "Alpha" },
      },
    ];
    const onSaveDraft = vi.fn().mockResolvedValue("MTG-CHAIN-1");
    const onSubmitMeeting = vi.fn().mockResolvedValue(true);

    renderWithStore(
      <DynamicMeetingWizard
        open
        mode="create"
        templateMeta={{
          templateId: "33333333-3333-4333-8333-333333333333",
          templateRevision: 1,
          templateTitle: "Chain Sanitization Template",
          tenantId: TENANT_ID,
        }}
        definition={{ steps: [step] }}
        initialValues={{
          parent_flag: false,
          child_select: "Alpha",
          grandchild_note: "Stale grandchild text",
        }}
        onClose={vi.fn()}
        onSaveDraft={onSaveDraft}
        onSubmitMeeting={onSubmitMeeting}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
    await waitFor(() => {
      expect(onSaveDraft).toHaveBeenCalledTimes(1);
    });
    const draftPayload = onSaveDraft.mock.calls[0][0] as Record<string, unknown>;
    expect(draftPayload.parent_flag).toBe(false);
    expect(draftPayload.child_select).toBeUndefined();
    expect(draftPayload.grandchild_note).toBeUndefined();
  });

  it("Batch B: stale metadata repair fails closed on 403 ACL lookup errors instead of treating them as confirmed absence", async () => {
    const pdf = makePdfFile("acl-failclosed.pdf", "%PDF-1.4\n%%acl-guard\n");
    const fingerprint = await computeFileFingerprint(pdf);
    const expectedIds = computeDeterministicStagedIds({
      tenantId: TENANT_ID,
      actorUserId: ACTOR_ID,
      meetingKey: "MTG-ACL-FAIL",
      fieldKey: "brief_file",
      fileFingerprint: fingerprint,
    });

    const receiptKey = computeStagedReceiptStorageKey({
      tenantId: TENANT_ID,
      actorUserId: ACTOR_ID,
      meetingKey: "MTG-ACL-FAIL",
      fieldKey: "brief_file",
      fileFingerprint: fingerprint,
    });
    localStorage.setItem(
      receiptKey,
      JSON.stringify({
        tenantId: TENANT_ID,
        actorUserId: ACTOR_ID,
        meetingKey: "MTG-ACL-FAIL",
        fieldKey: "brief_file",
        fileFingerprint: fingerprint,
        fileName: "acl-failclosed.pdf",
        fileSize: pdf.size,
        documentId: expectedIds.documentId,
        versionId: expectedIds.versionId,
        metadataSaved: true,
        versionSaved: true,
        originalSaved: false,
        updatedAt: new Date().toISOString(),
      }),
    );

    const regSpy = vi.spyOn(convayAuth, "registry").mockResolvedValue({ records: [], revision: 1 });
    const putSpy = vi
      .spyOn(supabaseDocumentContentStore, "putOriginalFile")
      .mockRejectedValueOnce(new Error("new row violates row-level security policy"));
    vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(async (path) => {
      if (String(path).includes("/rest/v1/convay_document_content")) {
        return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (String(path).includes("/rest/v1/convay_entity_records")) {
        return new Response(JSON.stringify({ message: "Forbidden by RLS" }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("[]", { status: 200 });
    });

    await expect(
      stageTemplateFieldFile({
        file: pdf,
        tenantId: TENANT_ID,
        actorUserId: ACTOR_ID,
        meetingKey: "MTG-ACL-FAIL",
        fieldKey: "brief_file",
      }),
    ).rejects.toThrow(/Forbidden by RLS/i);

    expect(regSpy).not.toHaveBeenCalled();
    expect(putSpy).toHaveBeenCalledTimes(1);
    const savedCheckpoint = JSON.parse(localStorage.getItem(receiptKey) ?? "{}") as {
      metadataSaved?: boolean;
      versionSaved?: boolean;
    };
    expect(savedCheckpoint.metadataSaved).toBe(true);
    expect(savedCheckpoint.versionSaved).toBe(true);
  });

  it("Batch B: resumed retry skips putOriginalFile when matching committed content exists and blocks mismatched pinned content", async () => {
    const pdf = makePdfFile("p0-committed.pdf", "%PDF-1.4\n%%committed\n");
    const fingerprint = await computeFileFingerprint(pdf);
    const expectedIds = computeDeterministicStagedIds({
      tenantId: TENANT_ID,
      actorUserId: ACTOR_ID,
      meetingKey: "MTG-P0-REC",
      fieldKey: "brief_file",
      fileFingerprint: fingerprint,
    });
    const receiptKey = computeStagedReceiptStorageKey({
      tenantId: TENANT_ID,
      actorUserId: ACTOR_ID,
      meetingKey: "MTG-P0-REC",
      fieldKey: "brief_file",
      fileFingerprint: fingerprint,
    });
    localStorage.setItem(
      receiptKey,
      JSON.stringify({
        tenantId: TENANT_ID,
        actorUserId: ACTOR_ID,
        meetingKey: "MTG-P0-REC",
        fieldKey: "brief_file",
        fileFingerprint: fingerprint,
        fileName: "p0-committed.pdf",
        fileSize: pdf.size,
        documentId: expectedIds.documentId,
        versionId: expectedIds.versionId,
        metadataSaved: true,
        versionSaved: true,
        originalSaved: false,
        updatedAt: new Date().toISOString(),
      }),
    );

    const putSpy = vi.spyOn(supabaseDocumentContentStore, "putOriginalFile");
    const regSpy = vi.spyOn(convayAuth, "registry");
    const expectedPath = `${expectedIds.documentId}/${expectedIds.versionId}/original/dddddddd-dddd-4ddd-8ddd-dddddddddddd`;

    // 1. Committed matching content row -> skip putOriginalFile & verify directly via RPC
    const authSpy = vi.spyOn(convayAuth, "authenticatedRequest").mockImplementation(async (path) => {
      if (String(path).includes("/rest/v1/convay_document_content")) {
        return new Response(
          JSON.stringify([
            {
              id: `file:${expectedIds.documentId}:${expectedIds.versionId}`,
              document_id: expectedIds.documentId,
              version_id: expectedIds.versionId,
              content_type: "original_file",
              storage_path: expectedPath,
              file_name: "p0-committed.pdf",
              size: pdf.size,
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (String(path).includes("/rest/v1/rpc/convay_read_staged_file_reference")) {
        return new Response(
          JSON.stringify({
            document_id: expectedIds.documentId,
            version_id: expectedIds.versionId,
            content_id: `file:${expectedIds.documentId}:${expectedIds.versionId}`,
            storage_path: expectedPath,
            storage_version: "etag-existing",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("[]", { status: 200 });
    });

    const recovered = await stageTemplateFieldFile({
      file: pdf,
      tenantId: TENANT_ID,
      actorUserId: ACTOR_ID,
      meetingKey: "MTG-P0-REC",
      fieldKey: "brief_file",
    });

    expect(putSpy).not.toHaveBeenCalled();
    expect(regSpy).not.toHaveBeenCalled();
    expect(recovered.storage_path).toBe(expectedPath);
    expect(recovered.storage_version).toBe("etag-existing");

    // 2. Mismatched existing pinned content row -> fail closed without calling putOriginalFile
    localStorage.setItem(
      receiptKey,
      JSON.stringify({
        tenantId: TENANT_ID,
        actorUserId: ACTOR_ID,
        meetingKey: "MTG-P0-REC",
        fieldKey: "brief_file",
        fileFingerprint: fingerprint,
        fileName: "p0-committed.pdf",
        fileSize: pdf.size,
        documentId: expectedIds.documentId,
        versionId: expectedIds.versionId,
        metadataSaved: true,
        versionSaved: true,
        originalSaved: false,
        updatedAt: new Date().toISOString(),
      }),
    );
    authSpy.mockImplementationOnce(async () =>
      new Response(
        JSON.stringify([
          {
            id: `file:${expectedIds.documentId}:${expectedIds.versionId}`,
            document_id: expectedIds.documentId,
            version_id: expectedIds.versionId,
            content_type: "original_file",
            storage_path: expectedPath,
            file_name: "other-pinned.pdf",
            size: pdf.size + 100,
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    await expect(
      stageTemplateFieldFile({
        file: pdf,
        tenantId: TENANT_ID,
        actorUserId: ACTOR_ID,
        meetingKey: "MTG-P0-REC",
        fieldKey: "brief_file",
      }),
    ).rejects.toThrow(/does not match/i);
    expect(putSpy).not.toHaveBeenCalled();

    // 3. Direct putOriginalFile also refuses overwriting mismatched pinned version and fails closed on 403 lookup
    authSpy.mockResolvedValueOnce(new Response("Forbidden", { status: 403 }));
    await expect(
      supabaseDocumentContentStore.putOriginalFile(expectedIds.documentId, pdf, expectedIds.versionId),
    ).rejects.toThrow(/lookup failed/i);
  });
});

