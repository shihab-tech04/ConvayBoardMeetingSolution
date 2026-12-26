import React from "react";
import { render } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { MemoryRouter } from "react-router";
import type { PageCfg } from "../app/pages/modulePageUtils";

const capturedCfgs: PageCfg[] = [];

vi.mock("../app/components/pages/GeneratedTablePage", () => ({
  GenPage: ({ cfg }: { cfg: PageCfg }) => {
    capturedCfgs.push(cfg);
    return <div data-testid="captured-page">{cfg.title}</div>;
  },
}));

const mocks = vi.hoisted(() => ({
  decisionAdd: vi.fn(async () => true),
  decisionUpdate: vi.fn(async () => true),
  resolutionAdd: vi.fn(async () => true),
  resolutionUpdate: vi.fn(async () => true),
  actionAdd: vi.fn(async () => true),
  actionUpdate: vi.fn(async () => true),
  extensionAdd: vi.fn(async () => true),
  extensionUpdate: vi.fn(async () => true),
  progressAdd: vi.fn(async () => true),
  completionAdd: vi.fn(async () => true),
}));

vi.mock("../app/data/boardMeetingData", async (original) => {
  const actual = await original<typeof import("../app/data/boardMeetingData")>();
  return {
    ...actual,
    useMeetingRegistry: () => ({ items: [{ id: "MTG-1", meeting_id: "MTG-2026-0001", meeting_title: "Board Meeting" }] }),
    useGovernanceRegistry: () => ({ items: [{ id: "GB-1", body_name: "Board of Directors" }] }),
    useDecisionRegistry: () => ({
      items: [{ id: "DEC-1", decision_id: "DEC-1", decision_title: "D1", approval_status: "Pending Approval", implementation_status: "Not Started" }],
      loading: false,
      error: null,
      refresh: vi.fn(),
      add: mocks.decisionAdd,
      update: mocks.decisionUpdate,
    }),
    useResolutionRegistry: () => ({
      items: [{ id: "RES-1", resolution_id: "RES-1", resolution_title: "R1", approval_status: "Draft" }],
      loading: false,
      error: null,
      refresh: vi.fn(),
      add: mocks.resolutionAdd,
      update: mocks.resolutionUpdate,
    }),
    useActionItemRegistry: () => ({
      items: [{ id: "ACT-1", action_id: "ACT-1", action_title: "A1", due_date: "2026-12-31", implementation_status: "In Progress", approval_status: "Open" }],
      loading: false,
      error: null,
      refresh: vi.fn(),
      add: mocks.actionAdd,
      update: mocks.actionUpdate,
    }),
    useExtensionRequestRegistry: () => ({
      items: [{ id: "EXT-1", request_id: "EXT-1", action_id: "ACT-1", action_title: "A1", requested_due_date: "2027-01-15", extension_reason: "Audit wait", approved_by: "", approval_status: "Pending" }],
      loading: false,
      error: null,
      refresh: vi.fn(),
      add: mocks.extensionAdd,
      update: mocks.extensionUpdate,
    }),
    useProgressUpdateRegistry: () => ({
      items: [],
      add: mocks.progressAdd,
    }),
    useCompletionRegistry: () => ({
      items: [],
      add: mocks.completionAdd,
    }),
  };
});

import { PSRApprovalPage } from "../app/pages/psr-verification/PSRApprovalPage";
import { PSREditRequestPage } from "../app/pages/psr-verification/PSREditRequestPage";
import { DoubleEntryStatusPage } from "../app/pages/psr-verification/DoubleEntryStatusPage";
import { TimeExtensionPage } from "../app/pages/administration-requests/TimeExtensionPage";

describe("Decisions, Resolutions, Action Items, and Extension Request CRUD/SQL wiring", () => {
  beforeEach(() => {
    capturedCfgs.length = 0;
    vi.clearAllMocks();
  });

  it("wires Decisions create, edit update, approve, and reject with dec_approve permission", async () => {
    render(<MemoryRouter><PSRApprovalPage /></MemoryRouter>);
    const cfg = capturedCfgs.at(-1)!;
    expect(cfg.approvalPermission).toBe("dec_approve");
    expect(cfg.rejectionPermission).toBe("dec_approve");
    expect(await cfg.onRowCreate?.({ decision_title: "Approve Budget", decision_owner: "CFO" })).toBe(true);
    expect(mocks.decisionAdd).toHaveBeenCalledWith(expect.objectContaining({
      decision_title: "Approve Budget",
      approval_status: "Pending Approval",
    }));
    expect(await cfg.onRowUpdate?.("DEC-1", { decision_title: "Updated Budget", decision_owner: "CEO" })).toBe(true);
    expect(mocks.decisionUpdate).toHaveBeenCalledWith("DEC-1", expect.objectContaining({
      decision_title: "Updated Budget",
      decision_owner: "CEO",
    }));
    expect(await cfg.onApproveRecord?.("DEC-1", { approval_status: "Approved", approval_remark: "LGTM" })).toBe(true);
    expect(await cfg.onRejectRecord?.("DEC-1", { approval_status: "Rejected", rejection_reason: "Incomplete" })).toBe(true);
  });

  it("wires Resolutions create, edit update, approve, and reject with res_approve permission", async () => {
    render(<MemoryRouter><PSREditRequestPage /></MemoryRouter>);
    const cfg = capturedCfgs.at(-1)!;
    expect(cfg.approvalPermission).toBe("res_approve");
    expect(cfg.rejectionPermission).toBe("res_approve");
    expect(await cfg.onRowCreate?.({ resolution_title: "Dividend", proposed_by: "Chair" })).toBe(true);
    expect(await cfg.onRowUpdate?.("RES-1", { resolution_title: "Dividend Updated", proposed_by: "Chair" })).toBe(true);
    expect(await cfg.onApproveRecord?.("RES-1", { approval_status: "Approved", approval_remark: "Carried" })).toBe(true);
    expect(await cfg.onRejectRecord?.("RES-1", { approval_status: "Rejected", rejection_reason: "Deferred" })).toBe(true);
  });

  it("wires Action Items create, edit, approve/reject, and all 3 extraBtns SQL handlers", async () => {
    render(<MemoryRouter><DoubleEntryStatusPage /></MemoryRouter>);
    const cfg = capturedCfgs.at(-1)!;
    expect(cfg.approvalPermission).toBe("act_close");
    expect(await cfg.onRowCreate?.({ action_title: "File Return", assigned_to: "Secretary" })).toBe(true);
    expect(await cfg.onRowUpdate?.("ACT-1", { action_title: "File Updated Return" })).toBe(true);
    const progBtn = cfg.extraBtns?.find(b => b.id === "progress-update");
    expect(await progBtn?.onSubmit?.({ action_item_id: "ACT-1", progress_pct: 60, status: "In Progress", update_summary: "Draft ready" })).toBe(true);
    expect(mocks.progressAdd).toHaveBeenCalledTimes(1);
    expect(mocks.actionUpdate).toHaveBeenCalledWith("ACT-1", expect.objectContaining({ progress: "60%" }));
    const extBtn = cfg.extraBtns?.find(b => b.id === "extension-request");
    expect(await extBtn?.onSubmit?.({ action_item_id: "ACT-1", requested_due_date: "2027-02-01", reason: "Board schedule" })).toBe(true);
    expect(mocks.extensionAdd).toHaveBeenCalledTimes(1);
    const compBtn = cfg.extraBtns?.find(b => b.id === "submit-completion");
    expect(await compBtn?.onSubmit?.({ action_item_id: "ACT-1", completion_date: "2026-12-20", outcome: "Fully Completed" })).toBe(true);
    expect(mocks.completionAdd).toHaveBeenCalledTimes(1);
  });

  it("wires TimeExtensionPage create/update return promises cleanly", async () => {
    render(<MemoryRouter><TimeExtensionPage /></MemoryRouter>);
    const cfg = capturedCfgs.at(-1)!;
    expect(await cfg.onRowCreate?.({ policy_name: "Extend Filing", legal_basis: "Regulatory review" })).toBe(true);
    expect(mocks.extensionAdd).toHaveBeenCalledTimes(1);
    expect(await cfg.onRowUpdate?.("EXT-1", { action_title: "Updated Extension" })).toBe(true);
    expect(mocks.extensionUpdate).toHaveBeenCalledWith("EXT-1", expect.objectContaining({ action_title: "Updated Extension" }));
  });
});
