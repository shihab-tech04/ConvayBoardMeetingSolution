import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  aiMarkdownToSafeHtml,
  isLiveWebOrCurrentFactsQuestion,
  parseSafeAiMarkdownBlocks,
} from "../app/components/agenda/studio/agendaAiMarkdown";
import {
  isAiPermittedConfidentiality,
  type AgendaAiCapabilityStatus,
} from "../app/components/agenda/studio/agendaAiAdapter";
import { AgendaAiConversationPanel, type ChatTurn } from "../app/components/agenda/studio/AgendaAiConversationPanel";
import { AgendaGovernanceStageView } from "../app/components/agenda/studio/AgendaGovernanceStageView";
import { AgendaFinalPreviewView } from "../app/components/agenda/studio/AgendaFinalPreviewView";
import { AgendaItemContextPanel } from "../app/components/agenda/studio/AgendaItemContextPanel";
import { ScopedComposerStateManager } from "../app/components/agenda/studio/agendaComposerStore";
import { createDefaultStudioMetadata } from "../app/components/agenda/studio/agendaStudioTypes";
import {
  GOVERNANCE_STAGE_FIELD_KEYS,
  validateBuilderStage,
  validatePreparationStage,
} from "../app/components/agenda/studio/agendaValidationAndReadiness";
import type { AgendaDocumentLink, AgendaSubmission, BoardDocument } from "../app/data/boardMeetingData";
import type { BmsUser } from "../app/data/bmsUsers";

const AVAILABLE_AI_CAP: AgendaAiCapabilityStatus = {
  available: true,
  models: [{ provider: "gemini", model: "gemini-2.5-flash", label: "Gemini 2.5 Flash" }],
  defaultModel: { provider: "gemini", model: "gemini-2.5-flash" },
  maxInputChars: 12000,
  maxOutputTokens: 1024,
  attachmentAnalysisEnabled: false,
  allowedActions: [
    "draft_description",
    "improve_writing",
    "formalize",
    "summarize",
    "expand",
    "shorten",
    "fix_grammar",
    "translate_bn",
    "translate_en",
    "ask",
  ],
  allowedContextScopes: ["current_item", "full_agenda"],
};

const USERS = [
  { id: "u-owner", name: "Owner One", status: "Active" },
  { id: "u-presenter", name: "Presenter Two", status: "Active" },
] as unknown as BmsUser[];

function makeRoot(overrides: Partial<AgendaSubmission> = {}): AgendaSubmission {
  return {
    id: "root-1",
    agenda_id: "AGD-001",
    agenda_title: "Q4 Board Review",
    agenda_reference: "AGD-001",
    parent_agenda_id: null,
    sort_order: 1,
    description: "<p>Root agenda overview.</p>",
    committee: "",
    meeting_type: "",
    agenda_category: "Governance",
    submitting_division: "",
    submitted_by: "Owner One",
    owner_user_id: "",
    purpose: "For Discussion",
    priority: "Normal",
    confidentiality: "Internal",
    voting_required: "No",
    estimated_duration: "",
    approval_status: "Draft",
    ...overrides,
  } as unknown as AgendaSubmission;
}

function makeChild(overrides: Partial<AgendaSubmission> = {}): AgendaSubmission {
  return {
    id: "item-1",
    agenda_id: "AGD-001-1",
    agenda_title: "Budget Approval",
    parent_agenda_id: "root-1",
    sort_order: 1,
    description: "<p>Approve the FY2027 capital expenditure plan.</p>",
    purpose: "For Decision",
    priority: "High",
    confidentiality: "Internal",
    voting_required: "No",
    estimated_duration: "15 mins",
    proposed_decision: "",
    approval_status: "Draft",
    ...overrides,
  } as unknown as AgendaSubmission;
}

describe("Rev03: Safe AI Markdown parser & HTML serializer", () => {
  it("parses paragraphs, bullet lists, ordered lists, Bengali, and inline formatting", () => {
    const md = [
      "Executive **summary** with `FY27` and *notes*.",
      "",
      "* First key item",
      "- Second bullet item",
      "• তৃতীয় বাংলা পয়েন্ট",
      "",
      "1. Approve budget",
      "2. Notify stakeholders",
    ].join("\n");

    const blocks = parseSafeAiMarkdownBlocks(md);
    expect(blocks.map((b) => b.type)).toEqual(["paragraph", "bullet_list", "ordered_list"]);

    const html = aiMarkdownToSafeHtml(md);
    expect(html).toContain("<strong>summary</strong>");
    expect(html).toContain("<code>FY27</code>");
    expect(html).toContain("<em>notes</em>");
    expect(html).toContain("<ul><li><p>First key item</p></li><li><p>Second bullet item</p></li><li><p>তৃতীয় বাংলা পয়েন্ট</p></li></ul>");
    expect(html).toContain("<ol><li><p>Approve budget</p></li><li><p>Notify stakeholders</p></li></ol>");
  });

  it("escapes raw HTML tags and strips unsafe link schemes", () => {
    const malicious =
      '<script>alert(1)</script> <img src=x onerror=alert(2)> [bad](javascript:alert(3)) [data](data:text/html,hi) [ok](https://convay.example/doc)';
    const html = aiMarkdownToSafeHtml(malicious);

    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("data:text/html");
    expect(html).toContain('<a href="https://convay.example/doc" target="_blank" rel="noopener noreferrer">ok</a>');
  });

  it("detects live web / current external fact questions in EN and BN", () => {
    expect(isLiveWebOrCurrentFactsQuestion("What is today's USD exchange rate?")).toBe(true);
    expect(isLiveWebOrCurrentFactsQuestion("আজকের সর্বশেষ এক্সচেঞ্জ রেট কত?")).toBe(true);
    expect(isLiveWebOrCurrentFactsQuestion("Draft a formal summary for Q4 audit.")).toBe(false);
  });
});

describe("Rev03: Confidentiality policy helper", () => {
  it("allows only empty, Public, and Internal confidentiality levels", () => {
    expect(isAiPermittedConfidentiality("")).toBe(true);
    expect(isAiPermittedConfidentiality("Public")).toBe(true);
    expect(isAiPermittedConfidentiality("Internal")).toBe(true);
    expect(isAiPermittedConfidentiality("Confidential")).toBe(false);
    expect(isAiPermittedConfidentiality("Strictly Confidential")).toBe(false);
    expect(isAiPermittedConfidentiality("Restricted")).toBe(false);
  });
});

describe("Rev03: Split preparation vs governance validation", () => {
  it("allows advancing from Prepare Agenda without governance fields, while validateBuilderStage still enforces them", () => {
    const root = makeRoot();
    const child = makeChild({ proposed_decision: "", estimated_duration: "" });

    const prep = validatePreparationStage({
      root,
      activeChildren: [child],
      businessVersion: 1,
      docLinks: [],
      documents: [],
    });
    expect(prep.valid).toBe(true);

    const full = validateBuilderStage({
      root,
      activeChildren: [child],
      businessVersion: 1,
      docLinks: [],
      documents: [],
    });
    expect(full.valid).toBe(false);
    expect(full.issues.some((i) => i.fieldKey && GOVERNANCE_STAGE_FIELD_KEYS.has(i.fieldKey))).toBe(true);
  });

  it("blocks preparation stage when a non-root item lacks description, depth exceeds 3, or link target is missing", () => {
    const root = makeRoot();
    const missingDesc = makeChild({ description: "" });
    expect(
      validatePreparationStage({
        root,
        activeChildren: [missingDesc],
        businessVersion: 1,
        docLinks: [],
        documents: [],
      }).valid,
    ).toBe(false);

    const d2 = makeChild({ id: "i2", parent_agenda_id: "root-1" });
    const d3 = makeChild({ id: "i3", parent_agenda_id: "i2" });
    const d4 = makeChild({ id: "i4", parent_agenda_id: "i3" });
    expect(
      validatePreparationStage({
        root,
        activeChildren: [d2, d3, d4],
        businessVersion: 1,
        docLinks: [],
        documents: [],
      }).valid,
    ).toBe(false);

    const orphanLink = {
      id: "lnk-1",
      agenda_id: "item-1",
      document_id: "missing-doc",
    } as unknown as AgendaDocumentLink;
    expect(
      validatePreparationStage({
        root,
        activeChildren: [makeChild()],
        businessVersion: 1,
        docLinks: [orphanLink],
        documents: [] as BoardDocument[],
      }).valid,
    ).toBe(false);
  });
});

describe("Rev03: Governance stage & stage_link mode", () => {
  it("renders Governance stage link in stage_link mode instead of inline drawer", () => {
    const onOpenGovernanceStage = vi.fn();
    render(
      <AgendaItemContextPanel
        agendaId="root-1"
        businessVersion={1}
        selectedItem={makeRoot()}
        selectedSerial="0"
        isRootSelected
        editable
        locale="en"
        governanceMode="stage_link"
        onOpenGovernanceStage={onOpenGovernanceStage}
        activeUsers={USERS}
        governanceBodyOptions={["Board"]}
        itemLinks={[]}
        documents={[]}
        versions={[]}
        saving={false}
        docBusy={false}
        onSaveItemFields={vi.fn().mockResolvedValue(true)}
        onUploadDocument={vi.fn()}
        onToggleDocumentLink={vi.fn()}
        onUnlinkDocument={vi.fn()}
        onPreviewDocument={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: "Governance Fields" })).toBeNull();
    fireEvent.click(screen.getByTestId("open-governance-stage-link"));
    expect(onOpenGovernanceStage).toHaveBeenCalledTimes(1);
  });

  it("validates duration range and conditional Proposed Decision in AgendaGovernanceStageView (EN & BN)", async () => {
    const root = makeRoot({
      committee: "Board",
      meeting_type: "Regular",
      submitting_division: "Finance",
      owner_user_id: "u-owner",
      presenter_user_id: "u-presenter",
    } as Partial<AgendaSubmission>);
    const child = makeChild({
      purpose: "For Decision",
      voting_required: "Yes",
      estimated_duration: "15 min",
      proposed_decision: "",
    });
    const manager = new ScopedComposerStateManager();
    const saveItem = vi.fn().mockResolvedValue(true);

    const { rerender } = render(
      <AgendaGovernanceStageView
        root={root}
        childItems={[child]}
        studioMeta={createDefaultStudioMetadata()}
        activeUsers={USERS}
        governanceBodyOptions={["Board"]}
        governanceBodies={[{ id: "body-1", name: "Board" }]}
        locale="en"
        selectedItemId="item-1"
        saving={false}
        saveStatusText="Saved"
        composerManager={manager}
        onSelectItem={vi.fn()}
        onBackToBuilder={vi.fn()}
        onBackToRegister={vi.fn()}
        onSaveDraft={vi.fn()}
        onSaveAndProceedToTemplates={vi.fn()}
        onSaveItemFields={saveItem}
      />,
    );

    expect(screen.getByTestId("agenda-governance-stage")).toBeTruthy();
    expect(screen.getByText(/Proposed Decision \*/)).toBeTruthy();

    fireEvent.change(screen.getByDisplayValue("15"), { target: { value: "481" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Item Details" }));
    await waitFor(() => expect(saveItem).not.toHaveBeenCalled());
    expect(screen.getAllByText(/1.*480|between 1 and 480/i).length).toBeGreaterThan(0);

    rerender(
      <AgendaGovernanceStageView
        root={root}
        childItems={[child]}
        studioMeta={createDefaultStudioMetadata()}
        activeUsers={USERS}
        governanceBodyOptions={["Board"]}
        governanceBodies={[{ id: "body-1", name: "Board" }]}
        locale="bn"
        selectedItemId="root-1"
        saving={false}
        saveStatusText="সংরক্ষিত"
        composerManager={manager}
        onSelectItem={vi.fn()}
        onBackToBuilder={vi.fn()}
        onBackToRegister={vi.fn()}
        onSaveDraft={vi.fn()}
        onSaveAndProceedToTemplates={vi.fn()}
        onSaveItemFields={saveItem}
      />,
    );
    expect(screen.getByText("মূল এজেন্ডার গভর্ন্যান্স তথ্য")).toBeTruthy();
  });
});

describe("Rev03: ChatGPT-like AI conversation panel", () => {
  it("renders semantic lists, 3 primary actions, collapsible Settings with disabled attachments, and no-web-search hint", () => {
    const messages: ChatTurn[] = [
      { id: "u1", role: "user", text: "What is today's exchange rate?" },
      {
        id: "a1",
        role: "assistant",
        text: "Key points:\n\n* First point\n* Second point\n\n1. Action one\n2. Action two",
      },
    ];

    render(
      <AgendaAiConversationPanel
        agendaId="root-1"
        businessVersion={1}
        selectedItemId="item-1"
        currentExpectedRevision="1"
        editable
        locale="en"
        itemConfidentiality="Internal"
        writeHtml="<p>Initial</p>"
        aiCap={AVAILABLE_AI_CAP}
        aiCapLoaded
        selectedModel="gemini:gemini-2.5-flash"
        contextScope="current_item"
        streaming={false}
        messages={messages}
        onChangeContextScope={vi.fn()}
        onChangeModel={vi.fn()}
        onRunQuickAction={vi.fn()}
        onApplySuggestion={vi.fn()}
        onDiscardSuggestion={vi.fn()}
        onRetryRequest={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "Draft description" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Improve writing" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Summarize" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "More AI actions" })).toBeTruthy();

    const md = screen.getByTestId("ai-markdown-content");
    expect(md.querySelector("ul li")?.textContent).toBe("First point");
    expect(md.querySelector("ol li")?.textContent).toBe("Action one");
    expect(md.textContent).not.toContain("* First point");

    expect(screen.getByTestId("ai-no-web-search-hint")).toBeTruthy();

    fireEvent.click(screen.getByTestId("ai-settings-toggle"));
    const panel = screen.getByTestId("ai-settings-panel");
    expect(panel).toBeTruthy();
    expect(panel.querySelector('option[value="attachments_authorized"]')).toBeNull();
    expect(screen.getByTestId("ai-attachments-disabled-note")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("ai-settings-panel")).toBeNull();
  });

  it("hides stale drift warnings and removes repeat Apply/Insert on applied cards, while keeping them on unapplied drifted cards", () => {
    const appliedTurn: ChatTurn = {
      id: "t-applied",
      role: "assistant",
      text: "Applied draft",
      suggestion: {
        id: "s-1",
        agendaId: "root-1",
        versionNumber: 1,
        itemId: "item-1",
        expectedRevision: "1",
        baselineDigest: "old-digest",
        capturedSelection: null,
        action: "draft_description",
        modelId: "gemini:gemini-2.5-flash",
        contentHtml: "<p>Applied draft</p>",
        contentText: "Applied draft",
        createdAt: "2026-12-20T00:00:00Z",
        status: "applied",
      },
    };
    const readyTurn: ChatTurn = {
      id: "t-ready",
      role: "assistant",
      text: "Ready drifted draft",
      suggestion: {
        id: "s-2",
        agendaId: "root-1",
        versionNumber: 1,
        itemId: "item-1",
        expectedRevision: "1",
        baselineDigest: "old-digest",
        capturedSelection: null,
        action: "improve_writing",
        modelId: "gemini:gemini-2.5-flash",
        contentHtml: "<p>Ready drifted draft</p>",
        contentText: "Ready drifted draft",
        createdAt: "2026-12-20T00:00:00Z",
        status: "ready",
      },
    };

    render(
      <AgendaAiConversationPanel
        agendaId="root-1"
        businessVersion={1}
        selectedItemId="item-1"
        currentExpectedRevision="1"
        editable
        locale="en"
        itemConfidentiality="Internal"
        writeHtml="<p>Changed current text</p>"
        aiCap={AVAILABLE_AI_CAP}
        aiCapLoaded
        selectedModel="gemini:gemini-2.5-flash"
        contextScope="current_item"
        streaming={false}
        messages={[appliedTurn, readyTurn]}
        onChangeContextScope={vi.fn()}
        onChangeModel={vi.fn()}
        onRunQuickAction={vi.fn()}
        onApplySuggestion={vi.fn()}
        onDiscardSuggestion={vi.fn()}
        onRetryRequest={vi.fn()}
      />,
    );

    const appliedCard = screen.getByTestId("ai-suggestion-card-applied");
    expect(appliedCard.textContent).toContain("Applied");
    expect(appliedCard.querySelector('[data-testid="ai-drift-warning"]')).toBeNull();
    expect(appliedCard.querySelector("button")?.textContent).not.toBe("Apply");

    const readyCard = screen.getByTestId("ai-suggestion-card");
    expect(readyCard.querySelector('[data-testid="ai-drift-warning"]')).toBeTruthy();
    expect(readyCard.querySelector('[data-testid="ai-drift-acknowledge-btn"]')).toBeTruthy();
  });

  it("blocks quick actions and shows confidentiality notice for Confidential items", () => {
    render(
      <AgendaAiConversationPanel
        agendaId="root-1"
        businessVersion={1}
        selectedItemId="item-1"
        currentExpectedRevision="1"
        editable
        locale="en"
        itemConfidentiality="Confidential"
        writeHtml="<p>Secret</p>"
        aiCap={AVAILABLE_AI_CAP}
        aiCapLoaded
        selectedModel="gemini:gemini-2.5-flash"
        contextScope="current_item"
        streaming={false}
        messages={[]}
        onChangeContextScope={vi.fn()}
        onChangeModel={vi.fn()}
        onRunQuickAction={vi.fn()}
        onApplySuggestion={vi.fn()}
        onDiscardSuggestion={vi.fn()}
        onRetryRequest={vi.fn()}
      />,
    );

    expect(screen.getByTestId("ai-confidentiality-blocked-notice")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Draft description" })).toBeNull();
  });
});

describe("Rev03: Final Preview zoom/fit controls", () => {
  it("updates zoom percentage on zoom in, zoom out, and Fit", () => {
    render(
      <AgendaFinalPreviewView
        root={makeRoot({ agenda_title: "Annual Strategy" })}
        childItems={[makeChild()]}
        studioMeta={createDefaultStudioMetadata()}
        docLinks={[]}
        documents={[]}
        versions={[]}
        locale="en"
        saving={false}
        resolveUserName={() => "Owner One"}
        onBackToTemplates={vi.fn()}
        onContinueToSend={vi.fn()}
      />,
    );

    expect(screen.getByTestId("final-preview-zoom-pct").textContent).toBe("100%");
    fireEvent.click(screen.getByRole("button", { name: /zoom in/i }));
    expect(screen.getByTestId("final-preview-zoom-pct").textContent).toBe("110%");
    fireEvent.click(screen.getByRole("button", { name: /zoom out/i }));
    fireEvent.click(screen.getByRole("button", { name: /zoom out/i }));
    expect(screen.getByTestId("final-preview-zoom-pct").textContent).toBe("90%");
    fireEvent.click(screen.getByRole("button", { name: /fit/i }));
    expect(screen.getByTestId("final-preview-zoom-pct").textContent).toBe("100%");
  });
});

describe("Rev03: AI retry scope, empty-state gating, clipboard safety, and Governance indicators", () => {
  it("forwards original contextScope on Retry and Regenerate and shows immediate-save titles on Apply/Insert", () => {
    const onRetryRequest = vi.fn();
    const errorTurn: ChatTurn = {
      id: "t-err",
      role: "assistant",
      text: "",
      error: "Temporary error",
      requestPayload: {
        action: "summarize",
        message: "Summarize full agenda",
        contextScope: "full_agenda",
      },
    };
    const readyTurn: ChatTurn = {
      id: "t-ready-scope",
      role: "assistant",
      text: "Summary text",
      requestPayload: {
        action: "summarize",
        message: "Summarize full agenda",
        contextScope: "full_agenda",
      },
      suggestion: {
        id: "s-scope",
        agendaId: "root-1",
        versionNumber: 1,
        itemId: "item-1",
        expectedRevision: "1",
        baselineDigest: undefined,
        capturedSelection: null,
        action: "summarize",
        modelId: "gemini:gemini-2.5-flash",
        contentHtml: "<p>Summary text</p>",
        contentText: "Summary text",
        createdAt: "2026-12-20T00:00:00Z",
        status: "ready",
      },
    };

    render(
      <AgendaAiConversationPanel
        agendaId="root-1"
        businessVersion={1}
        selectedItemId="item-1"
        currentExpectedRevision="1"
        editable
        locale="en"
        itemConfidentiality="Internal"
        writeHtml="<p>Initial</p>"
        aiCap={AVAILABLE_AI_CAP}
        aiCapLoaded
        selectedModel="gemini:gemini-2.5-flash"
        contextScope="current_item"
        streaming={false}
        messages={[errorTurn, readyTurn]}
        onChangeContextScope={vi.fn()}
        onChangeModel={vi.fn()}
        onRunQuickAction={vi.fn()}
        onApplySuggestion={vi.fn()}
        onDiscardSuggestion={vi.fn()}
        onRetryRequest={onRetryRequest}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetryRequest).toHaveBeenCalledWith("summarize", "Summarize full agenda", "full_agenda");

    fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));
    expect(onRetryRequest).toHaveBeenCalledWith("summarize", "Summarize full agenda", "full_agenda");

    expect(screen.getByRole("button", { name: "Apply" }).getAttribute("title")).toMatch(/saves immediately/i);
    expect(screen.getByRole("button", { name: "Insert" }).getAttribute("title")).toMatch(/saves immediately/i);
  });

  it("hides the empty-state AI prompt when allowedActions is empty", () => {
    render(
      <AgendaAiConversationPanel
        agendaId="root-1"
        businessVersion={1}
        selectedItemId="item-1"
        currentExpectedRevision="1"
        editable
        locale="en"
        itemConfidentiality="Internal"
        writeHtml="<p>Initial</p>"
        aiCap={{ ...AVAILABLE_AI_CAP, allowedActions: [] }}
        aiCapLoaded
        selectedModel="gemini:gemini-2.5-flash"
        contextScope="current_item"
        streaming={false}
        messages={[]}
        onChangeContextScope={vi.fn()}
        onChangeModel={vi.fn()}
        onRunQuickAction={vi.fn()}
        onApplySuggestion={vi.fn()}
        onDiscardSuggestion={vi.fn()}
        onRetryRequest={vi.fn()}
      />,
    );

    expect(screen.getByTestId("ai-permissions-denied-notice")).toBeTruthy();
    expect(screen.queryByText(/Use the quick actions above/i)).toBeNull();
  });

  it("handles missing or failing clipboard gracefully on Copy", async () => {
    const origClipboard = navigator.clipboard;
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    try {
      const readyTurn: ChatTurn = {
        id: "t-copy",
        role: "assistant",
        text: "Draft content",
        suggestion: {
          id: "s-copy",
          agendaId: "root-1",
          versionNumber: 1,
          itemId: "item-1",
          expectedRevision: "1",
          capturedSelection: null,
          action: "draft_description",
          modelId: "gemini:gemini-2.5-flash",
          contentHtml: "<p>Draft content</p>",
          contentText: "Draft content",
          createdAt: "2026-12-20T00:00:00Z",
          status: "ready",
        },
      };

      render(
        <AgendaAiConversationPanel
          agendaId="root-1"
          businessVersion={1}
          selectedItemId="item-1"
          currentExpectedRevision="1"
          editable
          locale="en"
          itemConfidentiality="Internal"
          writeHtml="<p>Initial</p>"
          aiCap={AVAILABLE_AI_CAP}
          aiCapLoaded
          selectedModel="gemini:gemini-2.5-flash"
          contextScope="current_item"
          streaming={false}
          messages={[readyTurn]}
          onChangeContextScope={vi.fn()}
          onChangeModel={vi.fn()}
          onRunQuickAction={vi.fn()}
          onApplySuggestion={vi.fn()}
          onDiscardSuggestion={vi.fn()}
          onRetryRequest={vi.fn()}
        />,
      );

      fireEvent.click(screen.getByRole("button", { name: "Copy" }));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith("Draft content"));
    } finally {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: origClipboard });
    }
  });

  it("renders numeric inputMode on duration and code-point counters on Governance textareas", () => {
    const root = makeRoot({
      committee: "Board",
      meeting_type: "Regular",
      submitting_division: "Finance",
      owner_user_id: "u-owner",
      presenter_user_id: "u-presenter",
      confidentiality: "Confidential",
    } as Partial<AgendaSubmission>);
    const child = makeChild({
      purpose: "For Discussion",
      estimated_duration: "20 mins",
      confidentiality: "Internal",
    });

    const { container } = render(
      <AgendaGovernanceStageView
        root={root}
        childItems={[child]}
        studioMeta={createDefaultStudioMetadata()}
        activeUsers={USERS}
        governanceBodyOptions={["Board"]}
        governanceBodies={[{ id: "body-1", name: "Board" }]}
        locale="en"
        selectedItemId="item-1"
        saving={false}
        saveStatusText="Saved"
        composerManager={new ScopedComposerStateManager()}
        onSelectItem={vi.fn()}
        onBackToBuilder={vi.fn()}
        onBackToRegister={vi.fn()}
        onSaveDraft={vi.fn()}
        onSaveAndProceedToTemplates={vi.fn()}
        onSaveItemFields={vi.fn().mockResolvedValue(true)}
      />,
    );

    const durInput = container.querySelector('input[data-field-key="duration_mins"]');
    expect(durInput?.getAttribute("inputmode")).toBe("numeric");
    expect(screen.getAllByText(/^\d+\/\d+$/).length).toBeGreaterThanOrEqual(2);
    // Child tab has lower confidentiality than Confidential root -> warning icon shown instead of check circle
    const childTab = screen.getByTestId("governance-item-tab-item-1");
    expect(childTab.querySelector("svg.lucide-circle-alert")).toBeTruthy();
  });
});
