import React, { useState } from "react";
import "@testing-library/jest-dom/vitest";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { store } from "../app/store/store";
import { setCurrentUser } from "../app/store/currentUserSlice";
import { AppModal } from "../app/components/modals/AppModal";
import { EntryForm, type FormField } from "../app/components/forms/EntryForm";
import {
  AddConflictDeclarationModal,
  RecordAttendanceModal,
  ManageRSVPModal,
  AssignAlternateModal,
  AssignActionItemModal,
  CreateAvailabilityPollModal,
  MeetingFeedbackModal,
} from "../app/pages/meetings/MeetingContextualModals";
import { SelectMeetingTemplateModal } from "../app/pages/return-register/SelectMeetingTemplateModal";
import {
  formatParticipantOptionLabel,
  formatAgendaOptionLabel,
} from "../app/pages/meetings/modals/modalShared";

vi.mock("../app/services/supabase/convayAccess", () => {
  const snapshot = {
    loaded: true,
    is_super_admin: true,
    company_admin_tenant_ids: [] as string[],
  };
  return {
    readAccessSnapshot: () => snapshot,
    useAccessSnapshot: () => snapshot,
  };
});

vi.mock("../app/services/saas/companyDirectory", () => ({
  listCompanies: async () => ({
    companies: [], tenant_isolation_certified: false, workspace_activation_enabled: false,
  }),
}));

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));

const lifecycleMocks = vi.hoisted(() => ({
  recordConflictDeclarationAtomic: vi.fn(),
  updateParticipantRsvpAtomic: vi.fn(),
  assignAlternateAtomic: vi.fn(),
  readMyPreMeetingRsvp: vi.fn(),
}));

const templateControlMocks = vi.hoisted(() => ({
  listManagedTemplates: vi.fn(),
  readManagedTemplate: vi.fn(),
}));

const registryState = vi.hoisted(() => ({
  participants: [] as Array<Record<string, unknown>>,
  participantsLoading: false,
  participantsError: null as string | null,
  participantsRefresh: vi.fn(),
  agendas: [] as Array<Record<string, unknown>>,
  agendasLoading: false,
  agendasError: null as string | null,
  agendasRefresh: vi.fn(),
  attendance: [] as Array<Record<string, unknown>>,
  attendanceAdd: vi.fn(),
  attendanceUpdate: vi.fn(),
  attendanceRefresh: vi.fn(),
  rsvps: [] as Array<Record<string, unknown>>,
  rsvpRefresh: vi.fn(),
  links: [] as Array<Record<string, unknown>>,
  linksRefresh: vi.fn(),
  actionsAdd: vi.fn(),
  actionsRefresh: vi.fn(),
  conflictsRefresh: vi.fn(),
  pollsAdd: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: toastMock }));

vi.mock("../app/services/meetings/meetingLifecycleService", async () => {
  const actual = await vi.importActual<typeof import("../app/services/meetings/meetingLifecycleService")>(
    "../app/services/meetings/meetingLifecycleService",
  );
  return {
    ...actual,
    recordConflictDeclarationAtomic: lifecycleMocks.recordConflictDeclarationAtomic,
    updateParticipantRsvpAtomic: lifecycleMocks.updateParticipantRsvpAtomic,
    assignAlternateAtomic: lifecycleMocks.assignAlternateAtomic,
    readMyPreMeetingRsvp: lifecycleMocks.readMyPreMeetingRsvp,
  };
});

vi.mock("../app/services/saas/meetingTemplateControl", async () => {
  const actual = await vi.importActual<typeof import("../app/services/saas/meetingTemplateControl")>(
    "../app/services/saas/meetingTemplateControl",
  );
  return {
    ...actual,
    listManagedTemplates: templateControlMocks.listManagedTemplates,
    readManagedTemplate: templateControlMocks.readManagedTemplate,
  };
});

vi.mock("../app/data/boardMeetingData", async () => {
  const actual = await vi.importActual<typeof import("../app/data/boardMeetingData")>(
    "../app/data/boardMeetingData",
  );
  return {
    ...actual,
    useParticipantRegistry: () => ({
      items: registryState.participants,
      loading: registryState.participantsLoading,
      error: registryState.participantsError,
      add: vi.fn().mockResolvedValue(true),
      update: vi.fn().mockResolvedValue(true),
      remove: vi.fn().mockResolvedValue(true),
      refresh: registryState.participantsRefresh,
    }),
    useAgendaRegistry: () => ({
      items: registryState.agendas,
      loading: registryState.agendasLoading,
      error: registryState.agendasError,
      refresh: registryState.agendasRefresh,
    }),
    useConflictRegistry: () => ({
      items: [],
      add: vi.fn().mockResolvedValue(true),
      refresh: registryState.conflictsRefresh,
    }),
    useAttendanceRegistry: () => ({
      items: registryState.attendance,
      add: registryState.attendanceAdd,
      update: registryState.attendanceUpdate,
      refresh: registryState.attendanceRefresh,
    }),
    useRSVPRegistry: () => ({
      items: registryState.rsvps,
      add: vi.fn().mockResolvedValue(true),
      update: vi.fn().mockResolvedValue(true),
      refresh: registryState.rsvpRefresh,
    }),
    useMeetingParticipantLinkRegistry: () => ({
      items: registryState.links,
      refresh: registryState.linksRefresh,
    }),
    useActionItemRegistry: () => ({
      items: [],
      add: registryState.actionsAdd,
      update: vi.fn().mockResolvedValue(true),
      refresh: registryState.actionsRefresh,
    }),
    useAvailabilityPollRegistry: () => ({
      items: [],
      add: registryState.pollsAdd,
      refresh: vi.fn().mockResolvedValue(undefined),
    }),
    useReviewRegistry: () => ({
      items: [],
      add: vi.fn().mockResolvedValue(true),
      refresh: vi.fn().mockResolvedValue(undefined),
    }),
  };
});

const SAMPLE_MEETING = {
  id: "MTG-UX-01",
  meeting_id: "MTG-UX-01",
  meeting_title: "Audit & Risk Committee Q4",
  committee: "Audit Committee",
  feedback_allow_anonymous: true,
};

describe("Convay Meeting Widget V3 — UX-G01..G13 Closure Verification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    document.body.style.overflow = "";
    document.body.style.paddingRight = "";

    registryState.participants = [
      {
        id: "ROW-PRT-1",
        participant_id: "PRT-101",
        meeting_id: "MTG-UX-01",
        name: "Md. Rahman",
        role: "Chairperson",
        designation: "Board Chair",
        email: "chair.rahman@convay.com",
        user_id: "usr-rahman-1",
      },
      {
        id: "ROW-PRT-2",
        participant_id: "PRT-202",
        meeting_id: "MTG-UX-01",
        name: "Md. Rahman",
        role: "Committee Member",
        designation: "Independent Director",
        email: "ind.rahman@convay.com",
        user_id: "usr-rahman-2",
      },
    ];
    registryState.participantsLoading = false;
    registryState.participantsError = null;
    registryState.participantsRefresh.mockResolvedValue(undefined);

    registryState.agendas = [
      { id: "AG-1", agenda_id: "AG-1", meeting_id: "MTG-UX-01", agenda_title: "Capital Review", item_number: "1" },
      { id: "AG-2", agenda_id: "AG-2", meeting_id: "MTG-UX-01", agenda_title: "Capital Review", item_number: "2" },
    ];
    registryState.agendasLoading = false;
    registryState.agendasError = null;
    registryState.agendasRefresh.mockResolvedValue(undefined);

    registryState.attendance = [];
    registryState.attendanceAdd.mockResolvedValue(true);
    registryState.attendanceUpdate.mockResolvedValue(true);
    registryState.attendanceRefresh.mockResolvedValue(undefined);

    registryState.rsvps = [
      { id: "RSVP-1", meeting_id: "MTG-UX-01", participant_id: "PRT-101", participant_name: "Md. Rahman", response: "Pending" },
      { id: "RSVP-2", meeting_id: "MTG-UX-01", participant_id: "PRT-202", participant_name: "Md. Rahman", response: "Pending" },
    ];
    registryState.links = [
      { id: "LNK-1", meeting_id: "MTG-UX-01", user_id: "usr-rahman-1", invitation_status: "Sent" },
      { id: "LNK-2", meeting_id: "MTG-UX-01", user_id: "usr-rahman-2", invitation_status: "Sent" },
    ];
    registryState.rsvpRefresh.mockResolvedValue(undefined);
    registryState.linksRefresh.mockResolvedValue(undefined);
    registryState.actionsAdd.mockResolvedValue(true);
    registryState.actionsRefresh.mockResolvedValue(undefined);
    registryState.conflictsRefresh.mockResolvedValue(undefined);
    registryState.pollsAdd.mockResolvedValue(true);

    lifecycleMocks.recordConflictDeclarationAtomic.mockResolvedValue({ conflictId: "CNF-1" });
    lifecycleMocks.updateParticipantRsvpAtomic.mockResolvedValue(undefined);
    lifecycleMocks.assignAlternateAtomic.mockResolvedValue(undefined);
    lifecycleMocks.readMyPreMeetingRsvp.mockResolvedValue(null);

    store.dispatch(
      setCurrentUser({
        id: "usr-sec-01",
        name: "Company Secretary",
        shortName: "CS",
        designation: "Company Secretary",
        email: "sec@convay.com",
        circle: "HQ",
        zone: "HQ",
        employeeId: "EMP-1",
        role: "admin",
      }),
    );
  });

  it("UX-G01: programmatically associates labels with controls in modalShared Field, Proposed Dates fieldset, and avoids nested Privacy labels", () => {
    const { unmount } = render(
      <Provider store={store}>
        <CreateAvailabilityPollModal meeting={SAMPLE_MEETING} onClose={vi.fn()} />
      </Provider>,
    );
    expect(screen.getByLabelText("Poll Title *")).toHaveAttribute("id");
    expect(screen.getByLabelText("Response Deadline")).toHaveAttribute("id");
    expect(screen.getByLabelText("Proposed Date 1")).toBeInTheDocument();
    expect(screen.getByLabelText("Proposed Date 2")).toBeInTheDocument();
    expect(screen.getByLabelText("Proposed Date 3")).toBeInTheDocument();
    // Every <label> inside the dialog must have a valid htmlFor or nested control
    const dialog = screen.getByRole("dialog");
    dialog.querySelectorAll("label").forEach((lbl) => {
      const hasFor = Boolean(lbl.getAttribute("for"));
      const hasNestedControl = Boolean(lbl.querySelector("input, select, textarea"));
      expect(hasFor || hasNestedControl).toBe(true);
    });
    unmount();

    render(
      <Provider store={store}>
        <MeetingFeedbackModal meeting={SAMPLE_MEETING} onClose={vi.fn()} />
      </Provider>,
    );
    expect(screen.getByLabelText("Overall Effectiveness Rating (1–5)")).toBeInTheDocument();
    expect(screen.getByLabelText("Submit anonymously")).toBeInTheDocument();
    // Ensure zero nested <label> inside <label>
    const feedbackDialog = screen.getByRole("dialog");
    expect(feedbackDialog.querySelectorAll("label label")).toHaveLength(0);
  });

  it("UX-G02, UX-G03 & R03: disambiguates duplicate participant names/agenda titles, truthfully blocks ambiguous duplicate-title conflict writes, and submits unique agenda with exact participant_id", async () => {
    registryState.agendas = [
      ...registryState.agendas,
      { id: "AG-3", agenda_id: "AG-3", meeting_id: "MTG-UX-01", agenda_title: "Audit Sign-Off", item_order: 3 },
    ];
    expect(formatParticipantOptionLabel(registryState.participants[1] as never, registryState.participants as never)).toContain("PRT-202");
    expect(formatAgendaOptionLabel(registryState.agendas[1] as never, registryState.agendas as never)).toContain("Item 2");

    const onClose = vi.fn();
    render(
      <Provider store={store}>
        <AddConflictDeclarationModal meeting={SAMPLE_MEETING} onClose={onClose} />
      </Provider>,
    );

    const declaredBySelect = screen.getByLabelText("Declared By *") as HTMLSelectElement;
    expect(declaredBySelect.options).toHaveLength(2);
    expect(declaredBySelect.options[0].value).toBe("PRT-101");
    expect(declaredBySelect.options[1].value).toBe("PRT-202");
    expect(declaredBySelect.options[1].textContent).toContain("Independent Director");
    expect(declaredBySelect.options[1].textContent).toContain("PRT-202");

    const agendaSelect = screen.getByLabelText("Agenda Item") as HTMLSelectElement;
    expect(agendaSelect.options[1].value).toBe("AG-1");
    expect(agendaSelect.options[2].value).toBe("AG-2");
    expect(agendaSelect.options[2].textContent).toContain("Item 2");
    expect(agendaSelect.options[3].value).toBe("AG-3");

    // Select the SECOND "Md. Rahman" (PRT-202) and SECOND duplicate-titled "Capital Review" (AG-2)
    fireEvent.change(declaredBySelect, { target: { value: "PRT-202" } });
    fireEvent.change(agendaSelect, { target: { value: "AG-2" } });
    expect(agendaSelect.value).toBe("AG-2");

    // R03: because backend conflict service serializes agenda_title only, duplicate agenda title must be truthfully blocked
    expect(screen.getByRole("alert")).toHaveTextContent(/Multiple agenda items share the title "Capital Review"/i);
    expect(screen.getByRole("button", { name: /Record Declaration/i })).toBeDisabled();
    expect(lifecycleMocks.recordConflictDeclarationAtomic).not.toHaveBeenCalled();

    // Selecting a unique agenda item (AG-3) unblocks and submits exact matchingParticipantId + unique title
    fireEvent.change(agendaSelect, { target: { value: "AG-3" } });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    const saveBtn = screen.getByRole("button", { name: /Record Declaration/i });
    expect(saveBtn).toBeEnabled();
    fireEvent.click(saveBtn);

    await waitFor(() => expect(lifecycleMocks.recordConflictDeclarationAtomic).toHaveBeenCalledTimes(1));
    expect(lifecycleMocks.recordConflictDeclarationAtomic).toHaveBeenCalledWith(
      expect.objectContaining({
        declaredBy: "Md. Rahman",
        matchingParticipantId: "ROW-PRT-2",
        agendaItem: "Audit Sign-Off",
      }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("UX-G02: ManageRSVPModal, AssignAlternateModal, and RecordAttendanceModal match strictly by participant_id when names collide", async () => {
    // 1. ManageRSVPModal updates RSVP-2 -> must link ROW-PRT-2 and LNK-2, NOT ROW-PRT-1
    const { unmount: unmountRsvp } = render(
      <Provider store={store}>
        <ManageRSVPModal meeting={SAMPLE_MEETING} onClose={vi.fn()} />
      </Provider>,
    );
    const selects = screen.getAllByLabelText(/RSVP response for Md\. Rahman/i);
    expect(selects).toHaveLength(2);
    fireEvent.change(selects[1], { target: { value: "Accepted" } });
    await waitFor(() => expect(lifecycleMocks.updateParticipantRsvpAtomic).toHaveBeenCalledTimes(1));
    expect(lifecycleMocks.updateParticipantRsvpAtomic).toHaveBeenCalledWith(
      expect.objectContaining({
        rsvpId: "RSVP-2",
        participantId: "ROW-PRT-2",
        participantLink: expect.objectContaining({ id: "LNK-2" }),
      }),
    );
    unmountRsvp();

    // 2. AssignAlternateModal for PRT-202 -> must match RSVP-2, NOT RSVP-1
    const { unmount: unmountAlt } = render(
      <Provider store={store}>
        <AssignAlternateModal meeting={SAMPLE_MEETING} onClose={vi.fn()} />
      </Provider>,
    );
    fireEvent.change(screen.getByLabelText("Assign Alternate For"), { target: { value: "PRT-202" } });
    fireEvent.change(screen.getByLabelText("Active Company Member Name or Email *"), { target: { value: "Advocate Selim" } });
    fireEvent.click(screen.getByRole("button", { name: /^Assign$/i }));
    await waitFor(() => expect(lifecycleMocks.assignAlternateAtomic).toHaveBeenCalledTimes(1));
    expect(lifecycleMocks.assignAlternateAtomic).toHaveBeenCalledWith(
      expect.objectContaining({
        matchingRsvpId: "RSVP-2",
        originalParticipant: expect.objectContaining({ participant_id: "PRT-202" }),
      }),
    );
    unmountAlt();

    // 3. RecordAttendanceModal updates PRT-202 without overwriting PRT-101's attendance row
    registryState.attendance = [
      { id: "ATT-101", meeting_id: "MTG-UX-01", participant_id: "PRT-101", participant_name: "Md. Rahman", role: "Chairperson", attendance_mode: "Present" },
    ];
    render(
      <Provider store={store}>
        <RecordAttendanceModal meeting={SAMPLE_MEETING} onClose={vi.fn()} />
      </Provider>,
    );
    fireEvent.change(screen.getByLabelText("Participant *"), { target: { value: "PRT-202" } });
    fireEvent.click(screen.getByRole("button", { name: /Save Attendance Entry/i }));
    await waitFor(() => expect(registryState.attendanceAdd).toHaveBeenCalledTimes(1));
    expect(registryState.attendanceUpdate).not.toHaveBeenCalled();
    expect(registryState.attendanceAdd).toHaveBeenCalledWith(
      expect.objectContaining({ participant_id: "PRT-202", participant_name: "Md. Rahman" }),
    );
  });

  it("UX-G04: distinguishes loading, error+retry, and empty roster states without silent free-text fallback", async () => {
    // Loading state
    registryState.participants = [];
    registryState.participantsLoading = true;
    const { rerender, unmount } = render(
      <Provider store={store}>
        <AddConflictDeclarationModal meeting={SAMPLE_MEETING} onClose={vi.fn()} />
      </Provider>,
    );
    expect(screen.getByText(/Loading meeting roster/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Record Declaration/i })).toBeDisabled();

    // Error state with retry
    registryState.participantsLoading = false;
    registryState.participantsError = "Permission denied by RLS";
    rerender(
      <Provider store={store}>
        <AddConflictDeclarationModal meeting={SAMPLE_MEETING} onClose={vi.fn()} />
      </Provider>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(/Permission denied by RLS/i);
    fireEvent.click(screen.getByRole("button", { name: /^Retry$/i }));
    expect(registryState.participantsRefresh).toHaveBeenCalledTimes(1);

    // Empty state
    registryState.participantsError = null;
    rerender(
      <Provider store={store}>
        <AddConflictDeclarationModal meeting={SAMPLE_MEETING} onClose={vi.fn()} />
      </Provider>,
    );
    expect(screen.getByText(/No participants are linked to this meeting yet/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Record Declaration/i })).toBeDisabled();
    unmount();

    // AssignActionItemModal allows explicit opt-in for external responsible officer
    render(
      <Provider store={store}>
        <AssignActionItemModal meeting={SAMPLE_MEETING} onClose={vi.fn()} />
      </Provider>,
    );
    expect(screen.getByText(/No meeting participants loaded/i)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/Assign to external or unlisted responsible officer/i));
    fireEvent.change(screen.getByLabelText("Action Title"), { target: { value: "External Legal Review" } });
    fireEvent.change(screen.getByLabelText("Assigned Owner"), { target: { value: "External Counsel LLP" } });
    fireEvent.click(screen.getByRole("button", { name: /Assign Action/i }));
    await waitFor(() => expect(registryState.actionsAdd).toHaveBeenCalledWith(
      expect.objectContaining({ assigned_to: "External Counsel LLP", action_owner: "External Counsel LLP" }),
    ));
  });

  it("UX-G05 & UX-G12: EntryForm segmented radio supports roving tabIndex + arrow/Home/End keys, and validates minLength/maxLength/pattern/email inline", () => {
    const onSubmit = vi.fn();
    const fields: FormField[] = [
      {
        key: "mode",
        label: "Meeting Mode",
        type: "radio",
        variant: "segmented",
        required: true,
        defaultValue: "Physical",
        options: ["Physical", "Virtual", "Hybrid"],
      },
      {
        key: "ref_code",
        label: "Reference Code",
        type: "text",
        required: true,
        minLength: 4,
        maxLength: 8,
        pattern: "^[A-Z]{2}-[0-9]+$",
      },
      {
        key: "contact_email",
        label: "Contact Email",
        type: "email",
        required: true,
      },
    ];

    render(
      <EntryForm
        fields={fields}
        onSubmit={onSubmit}
        onClose={vi.fn()}
        submitLabel="Save"
      />,
    );

    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(3);
    expect(radios[0]).toHaveAttribute("aria-checked", "true");
    expect(radios[0]).toHaveAttribute("tabindex", "0");
    expect(radios[1]).toHaveAttribute("tabindex", "-1");
    expect(radios[2]).toHaveAttribute("tabindex", "-1");

    // ArrowRight -> Virtual
    radios[0].focus();
    fireEvent.keyDown(radios[0], { key: "ArrowRight" });
    expect(radios[1]).toHaveAttribute("aria-checked", "true");
    expect(radios[1]).toHaveAttribute("tabindex", "0");
    expect(document.activeElement).toBe(radios[1]);

    // End -> Hybrid
    fireEvent.keyDown(radios[1], { key: "End" });
    expect(radios[2]).toHaveAttribute("aria-checked", "true");
    expect(document.activeElement).toBe(radios[2]);

    // ArrowRight wraps around -> Physical
    fireEvent.keyDown(radios[2], { key: "ArrowRight" });
    expect(radios[0]).toHaveAttribute("aria-checked", "true");

    // Home -> Physical, ArrowLeft wraps -> Hybrid
    fireEvent.keyDown(radios[0], { key: "ArrowLeft" });
    expect(radios[2]).toHaveAttribute("aria-checked", "true");

    // UX-G12 inline validation: too short + bad email
    const refInput = screen.getByLabelText(/Reference Code/i);
    const emailInput = screen.getByLabelText(/Contact Email/i);
    fireEvent.change(refInput, { target: { value: "A1" } });
    fireEvent.change(emailInput, { target: { value: "not-an-email" } });
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));
    expect(screen.getByText(/Enter at least 4 characters/i)).toBeInTheDocument();
    expect(screen.getByText(/Enter a valid email address/i)).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();

    // Pattern mismatch
    fireEvent.change(refInput, { target: { value: "abcd12" } });
    fireEvent.change(emailInput, { target: { value: "board@convay.com" } });
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));
    expect(screen.getByText(/Value does not match the required format/i)).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();

    // Max length exceeded
    fireEvent.change(refInput, { target: { value: "AB-123456789" } });
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));
    expect(screen.getByText(/Enter 8 characters or fewer/i)).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();

    // Valid values pass
    fireEvent.change(refInput, { target: { value: "BD-42" } });
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "Hybrid",
        ref_code: "BD-42",
        contact_email: "board@convay.com",
      }),
    );
  });

  it("UX-G06 & UX-G07: stacked AppModals keep ref-counted body scroll lock across out-of-order close, trap focus ignoring hidden controls, and return focus safely", async () => {
    function StackedHarness() {
      const [parentOpen, setParentOpen] = useState(false);
      const [childOpen, setChildOpen] = useState(false);
      const [hideTrigger, setHideTrigger] = useState(false);

      return (
        <main>
          {!hideTrigger && (
            <button type="button" onClick={() => setParentOpen(true)}>
              Open Parent
            </button>
          )}
          <button type="button" onClick={() => setHideTrigger(true)}>
            Remove Trigger
          </button>
          <AppModal open={parentOpen} title="Parent Dialog" onClose={() => setParentOpen(false)}>
            <button type="button" onClick={() => setChildOpen(true)}>
              Open Child
            </button>
          </AppModal>
          <AppModal open={childOpen} title="Child Dialog" layer="top" onClose={() => setChildOpen(false)}>
            <input type="hidden" value="secret" />
            <button type="button" hidden>
              Hidden Action
            </button>
            <button type="button" onClick={() => setParentOpen(false)}>
              Close Parent First
            </button>
            <button type="button" onClick={() => setChildOpen(false)}>
              Done Child
            </button>
          </AppModal>
        </main>
      );
    }

    render(<StackedHarness />);
    expect(document.body.style.overflow).toBe("");

    const openParentBtn = screen.getByRole("button", { name: "Open Parent" });
    openParentBtn.focus();
    fireEvent.click(openParentBtn);
    expect(document.body.style.overflow).toBe("hidden");

    // Open stacked child modal
    fireEvent.click(screen.getByRole("button", { name: "Open Child" }));
    expect(document.body.style.overflow).toBe("hidden");

    // Verify focus trap ignores hidden input and [hidden] button inside child dialog
    const childDialog = screen.getByRole("dialog", { name: "Child Dialog" });
    const doneBtn = screen.getByRole("button", { name: "Done Child" });
    doneBtn.focus();
    fireEvent.keyDown(childDialog, { key: "Tab" });
    // Should cycle to the first visible focusable element (Close modal button inside Child Dialog)
    expect(document.activeElement).toBe(childDialog.querySelector(".app-modal-close"));

    // Out-of-order close: close Parent FIRST while Child stays open -> overflow MUST remain hidden!
    fireEvent.click(screen.getByRole("button", { name: "Close Parent First" }));
    expect(screen.queryByRole("dialog", { name: "Parent Dialog" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Child Dialog" })).toBeInTheDocument();
    expect(document.body.style.overflow).toBe("hidden");

    // Unmount original trigger before closing last modal -> fallback focus must land safely without throwing
    fireEvent.click(screen.getByRole("button", { name: "Remove Trigger" }));
    fireEvent.click(doneBtn);
    expect(screen.queryByRole("dialog", { name: "Child Dialog" })).not.toBeInTheDocument();
    expect(document.body.style.overflow).toBe("");

    await waitFor(() => {
      expect(document.activeElement?.tagName).toBe("MAIN");
    });
  });

  it("UX-G08: SelectMeetingTemplateModal renders truthful status notice when >= 100 published templates are returned", async () => {
    const hundredTemplates = Array.from({ length: 100 }, (_, i) => ({
      id: `tpl-${i + 1}`,
      tenant_id: null,
      template_key: `tpl_key_${i + 1}`,
      title: `Board Template ${i + 1}`,
      description: `Description ${i + 1}`,
      published_revision: 1,
      latest_revision: 1,
      updated_at: "2026-12-01T00:00:00Z",
    }));
    templateControlMocks.listManagedTemplates.mockResolvedValue(hundredTemplates);
    templateControlMocks.readManagedTemplate.mockResolvedValue({
      id: "tpl-1",
      revision: 1,
      definition: { steps: [] },
    });

    render(
      <SelectMeetingTemplateModal
        open
        onClose={vi.fn()}
        onSelectTemplate={vi.fn()}
        onNavigateToTemplateBuilder={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent(
        /100-template directory limit reached.*100 published templates shown/i,
      );
    });
  });

  it("UX-G13: template builder, selector, and modalShared use Convay semantic theme tokens with zero hardcoded light-only hex colors", () => {
    const files = [
      "src/app/pages/meetings/template-builder/AddStepModal.tsx",
      "src/app/pages/meetings/template-builder/EditFieldModal.tsx",
      "src/app/pages/meetings/template-builder/EditSectionModal.tsx",
      "src/app/pages/return-register/SelectMeetingTemplateModal.tsx",
      "src/app/pages/meetings/modals/modalShared.tsx",
    ];
    for (const rel of files) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
      expect(src).not.toMatch(/#[0-9a-fA-F]{3,6}/);
    }
  });
});
