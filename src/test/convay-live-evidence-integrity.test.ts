import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { getAgendaDescription } from "../app/utils/agendaDescription";

const workspace = readFileSync("src/app/pages/meetings/LiveMeetingWorkspace.tsx", "utf8");

describe("Convay meeting evidence integrity", () => {
  it("prefers the actual submitted agenda description", () => {
    expect(getAgendaDescription({ title: "Budget approval", purpose: "For approval", description: "Actual board paper description" }))
      .toBe("Actual board paper description");
  });

  it("does not fabricate financial outcomes when an agenda has no description", () => {
    const result = getAgendaDescription({ title: "Capital Expenditure Approval — Q3", purpose: "For approval" });
    expect(result).toContain("supporting documents");
    expect(result).not.toContain("50,000,000");
    expect(result).not.toContain("Q3 IT capital");
    expect(result).not.toContain("The Board formally");
  });

  it("shows a useful missing-description message rather than inventing a meeting record", () => {
    expect(getAgendaDescription({ title: "Unspecified", description: " " }))
      .toContain("No description has been provided");
  });

  it("does not seed participants' comments, votes, motions or impersonated narratives on mount", () => {
    expect(workspace).not.toContain("SEED_COMMENTS");
    expect(workspace).not.toContain('id: "ac-001"');
    expect(workspace).not.toContain('id: "aim-001"');
    expect(workspace).not.toContain('Ms. Nasrin Sultana');
    expect(workspace).toContain("setAgendaItemMotions] = useState<LiveMotion[]>([])");
    expect(workspace).toContain('setAgendaMotionVotes] = useState<Record<string, Record<string, "For" | "Against" | "Abstain">>>({})');
    expect(workspace).not.toContain("SEED_MOTIONS");
    expect(workspace).not.toContain("AGENDA_DESC_FALLBACK");
    expect(workspace).not.toContain('label="More" onClick={() => {}}');
  });

  it("reads meeting chat and agenda comments from SQL registry events", () => {
    expect(workspace).toContain("items: unscopedInteractionItems, add: addInteraction, refresh: refreshInteractions } = useMeetingInteractionRegistry()");
    expect(workspace).toContain("const interactionItems = useMemo(() => liveWorkspaceRows(unscopedInteractionItems, meetingWorkspace)");
    expect(workspace).toContain('event.interaction_type !== "comment"');
    expect(workspace).toContain('event.metadata?.source !== "agenda_comment"');
    expect(workspace).toContain('event.interaction_type === "chat"');
    expect(workspace).not.toContain("setAgendaComments(");
    expect(workspace).not.toContain("setChatMessages(");
  });

  it("requires server acknowledgement before clearing chat or comments", () => {
    expect(workspace).toContain("const saved = await addInteraction({");
    expect(workspace).toContain('interaction_type: "comment"');
    expect(workspace).toContain('interaction_type: "chat"');
    expect(workspace).toContain("if (saved === true) setChatInput");
    expect(workspace).toContain("if (await postAgendaComment(aKey, inputVal))");
    expect(workspace).toContain("if (await postAgendaComment(detailItem.key, dCommentInput))");
  });

  it("ends the meeting only after one SQL transaction completes", () => {
    expect(workspace).toContain("const handleEnd = useCallback((): Promise<boolean> => {");
    expect(workspace).toContain('payload: { approval_status: "Awaiting Minutes" }');
    expect(workspace).toContain('payload: { session_status: "ended", ended_at: endedAt, ended_by: currentUser.id }');
    expect(workspace).toContain('toast.success("Meeting ended. Complete the draft minutes for review.")');
    expect(workspace).toContain('const saved = await addMinutes({');
    expect(workspace).toContain('if (saved !== true) return;');
    expect(workspace).not.toContain('structured draft minutes saved automatically');
  });

  it("opens the existing live right-hand panel when More is selected", () => {
    const shell = readFileSync("src/app/pages/meetings/UniversalLiveMeetingShell.tsx", "utf8");
    expect(workspace).toContain("<UniversalLiveMeetingShell");
    expect(shell).toContain("onPanelOpenChange(!panelOpen)");
    expect(shell).toContain('aria-expanded={panelOpen}');
    expect(shell).toContain('"Show workspace panel"');
  });
});
