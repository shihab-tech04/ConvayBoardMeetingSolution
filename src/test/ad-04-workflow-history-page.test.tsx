import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  access: { loaded: true, allowed: true }, scopes: vi.fn(), page: vi.fn(),
}));
vi.mock("../app/services/supabase/convayAccess", () => ({
  useAccessSnapshot: () => mock.access, readAccessSnapshot: () => mock.access,
  hasAccess: (_: string, access: typeof mock.access) => access.loaded && access.allowed,
}));
vi.mock("../app/pages/administration/workflowHistoryEvidence", async importOriginal => ({
  ...await importOriginal<typeof import("../app/pages/administration/workflowHistoryEvidence")>(),
  workflowHistoryScopes: mock.scopes, workflowHistoryPage: mock.page,
}));
vi.mock("../app/components/pages/GeneratedTablePage", () => ({
  GenPage: ({ cfg }: { cfg: { rows: { workflow_name: string }[]; dataError?: string; entityPlural?: string } }) =>
    <section><span data-testid="event-count-label">{cfg.entityPlural}</span>{cfg.dataError && <p role="alert">{cfg.dataError}</p>}
      {cfg.rows.map((r, i) => <p key={i}>{r.workflow_name}</p>)}</section>,
}));
import { ScopedWorkflowHistoryPage } from "../app/pages/administration/ScopedWorkflowHistoryPage";

const a = "00000000-0000-0000-0000-000000000101", b = "00000000-0000-0000-0000-000000000102";
const event = (name: string) => ({ event_id: "studio:1", occurred_at: "2026-12-21T10:00:00Z",
  actor_name: "Reviewer", workflow_name: name, entity_type: "Agenda", entity_id: "A-1", revision: "1",
  action: "Rejected", step: "checker", reason: "Reason", status: "rejected" });
beforeEach(() => {
  mock.access = { loaded: true, allowed: true }; mock.scopes.mockReset(); mock.page.mockReset();
});
describe("AD-04 workflow history page", () => {
  it("uses the workflow event count label", async () => {
    mock.scopes.mockResolvedValue([{ tenant_id: a, label: "A" }]);
    mock.page.mockResolvedValue({ tenant_id: a, events: [], next_cursor: null });
    render(<ScopedWorkflowHistoryPage />);
    expect(await screen.findByTestId("event-count-label")).toHaveTextContent("workflow events");
  });
  it("does not request data when permission is absent", () => {
    mock.access = { loaded: true, allowed: false };
    render(<ScopedWorkflowHistoryPage />);
    expect(screen.getByRole("alert").textContent).toContain("denied");
    expect(mock.scopes).not.toHaveBeenCalled(); expect(mock.page).not.toHaveBeenCalled();
  });
  it("clears old records on workspace change and ignores a late response", async () => {
    let resolveOld: (v: unknown) => void = () => {};
    const delayed = new Promise(resolve => { resolveOld = resolve; });
    mock.scopes.mockResolvedValue([{ tenant_id: a, label: "A" }, { tenant_id: b, label: "B" }]);
    mock.page.mockImplementation((scope: string) => scope === a ? delayed :
      Promise.resolve({ tenant_id: b, events: [event("Workspace B")], next_cursor: null }));
    render(<ScopedWorkflowHistoryPage />);
    const select = await screen.findByLabelText("Workflow workspace");
    fireEvent.change(select, { target: { value: a } });
    await waitFor(() => expect(mock.page).toHaveBeenCalledWith(a, expect.anything()));
    fireEvent.change(select, { target: { value: b } });
    await screen.findByText("Workspace B");
    await act(async () => resolveOld({ tenant_id: a, events: [event("Workspace A")], next_cursor: null }));
    expect(screen.queryByText("Workspace A")).toBeNull(); expect(screen.getByText("Workspace B")).toBeTruthy();
  });
  it("loads older pages and retains existing events on a failed read", async () => {
    mock.scopes.mockResolvedValue([{ tenant_id: a, label: "A" }]);
    const cursor = { event_id: "studio:1", occurred_at: "2026-12-21T10:00:00Z" };
    mock.page.mockResolvedValueOnce({ tenant_id: a, events: [event("First")], next_cursor: cursor })
      .mockRejectedValueOnce(new Error("Read failed"))
      .mockResolvedValueOnce({ tenant_id: a, events: [{ ...event("Older"), event_id: "studio:2" }], next_cursor: null });
    render(<ScopedWorkflowHistoryPage />);
    await screen.findByText("First");
    fireEvent.click(screen.getByRole("button", { name: "Load older events" }));
    await screen.findByText("Read failed");
    expect(screen.getByText("First")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Load older events" }));
    await screen.findByText("Older");
    expect(screen.getByText("First")).toBeTruthy();
  });
});
