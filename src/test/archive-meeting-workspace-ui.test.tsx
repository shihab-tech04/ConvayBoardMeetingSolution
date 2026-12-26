// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { bindEntityWorkspace } from "../app/hooks/entityRecordScope";
const data = vi.hoisted(() => ({ meetings: [] as object[], participants: [] as object[], attendance: [] as object[] }));
vi.mock("../app/data/boardMeetingData", async original => {
  const mod = await original<typeof import("../app/data/boardMeetingData")>();
  const empty = () => ({ items: [], loading: false, error: null });
  return { ...mod,
    useMeetingRegistry: () => ({ ...empty(), items: data.meetings }),
    useParticipantRegistry: () => ({ ...empty(), items: data.participants }),
    useAttendanceRegistry: () => ({ ...empty(), items: data.attendance }),
    useQuorumEventRegistry: empty, useAgendaRegistry: empty, useMeetingAgendaLinkRegistry: empty,
    useAgendaDocumentLinkRegistry: empty, useDocumentRegistry: empty, useMotionRegistry: empty,
    useVoteRegistry: empty, useDecisionRegistry: empty, useResolutionRegistry: empty,
    useActionItemRegistry: empty, useMinutesRegistry: empty, useAuditEventRegistry: empty,
    useMeetingInteractionRegistry: empty, useLiveMeetingSessionRegistry: empty,
  };
});
vi.mock("../app/pages/archive-reports/ArchiveRecordActions", () => ({ ArchiveRecordActions: () => null }));
vi.mock("../app/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ id: "actor" }) }));
vi.mock("../app/services/supabase/convayAccess", async original => ({
  ...await original<typeof import("../app/services/supabase/convayAccess")>(),
  useAccessSnapshot: () => ({ loaded: true, is_super_admin: false, effective_permissions: [] }),
}));
import { MeetingRecordPage } from "../app/pages/archive-reports/MeetingRecordPage";
const a = "11111111-1111-4111-8111-111111111111", b = "22222222-2222-4222-8222-222222222222";
const page = (id: string) => render(<MemoryRouter initialEntries={[`/meetings/${id}/record`]}>
  <Routes><Route path="/meetings/:meetingId/record" element={<MeetingRecordPage />} /></Routes>
</MemoryRouter>);
beforeEach(() => {
  data.meetings = [
    bindEntityWorkspace({ id: "a", meeting_id: "shared", meeting_title: "Meeting A", approval_status: "Archived", participant_count: "0", mode: "Virtual", secretary: "Secretary A" }, a),
    bindEntityWorkspace({ id: "b", meeting_id: "shared", meeting_title: "Meeting B", approval_status: "Archived" }, b),
  ];
  data.participants = [
    bindEntityWorkspace({ id: "pa", meeting_id: "shared", name: "Alice A" }, a),
    bindEntityWorkspace({ id: "pb", meeting_id: "shared", name: "Private B" }, b),
    bindEntityWorkspace({ id: "pc", meeting_id: "shared", name: "Legacy C" }, null),
  ];
  data.attendance = [bindEntityWorkspace({ id: "ab", meeting_id: "shared", participant_name: "Attendance B" }, b)];
});
describe("meeting record workspace view", () => {
  it("shows only records from the selected canonical meeting workspace", () => {
    page("a"); fireEvent.click(screen.getByRole("button", { name: "Participants" }));
    expect(screen.getByText("Alice A")).toBeInTheDocument();
    expect(screen.queryByText("Private B")).toBeNull();
    expect(screen.queryByText("Legacy C")).toBeNull();
    expect(screen.queryByText("Attendance B")).toBeNull();
  });
  it("shows verified scoped counts and canonical meeting fields in the overview", () => {
    page("a");
    const count = screen.getByText("Participants", { selector: "span" }).parentElement!;
    expect(within(count).getByText("1")).toBeInTheDocument();
    expect(screen.getByText("Virtual")).toBeInTheDocument();
    expect(screen.getByText("Secretary A")).toBeInTheDocument();
  });
  it("rejects ambiguous references and unverified workspace metadata", () => {
    page("shared"); expect(screen.getByText("Meeting Not Found")).toBeInTheDocument();
  });
  it("fails closed when the SQL workspace is missing", () => {
    data.meetings = [{ id: "a", meeting_id: "shared", tenant_id: a }];
    page("a"); expect(screen.getByText("Meeting workspace unavailable")).toBeInTheDocument();
  });
});
