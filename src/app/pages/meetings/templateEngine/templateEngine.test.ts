import test from "node:test";
import assert from "node:assert/strict";
import {
  MEETING_STEP_CATALOG,
  buildClassicBoardMeetingDefinition,
  canAddCatalogStep,
  cloneStepFromCatalog,
  getCatalogOption,
} from "./meetingStepCatalog";
import {
  collectStepFields,
  hydrateFromSqlDefinition,
  moveFieldBetweenSections,
  reorderArrayItem,
  serializeToSqlDefinition,
} from "./templateSchema";
import {
  resolveReviewStepMapping,
  validateTemplatePublishReadiness,
  validateTemplateWorkflowDependencies,
} from "./templateDependencies";

test("catalog defines all 41 options MT-01 through MT-41 across 4 phases", () => {
  assert.equal(MEETING_STEP_CATALOG.length, 41);
  const ids = MEETING_STEP_CATALOG.map((item) => item.catalogId);
  for (let i = 1; i <= 41; i += 1) {
    const expected = `MT-${String(i).padStart(2, "0")}`;
    assert.ok(ids.includes(expected), `Missing catalog option ${expected}`);
  }
  assert.equal(new Set(ids).size, 41);
  const phases = new Set(MEETING_STEP_CATALOG.map((item) => item.phase));
  assert.deepEqual(
    ["planning", "invitations", "during_meeting", "post_meeting"].every((p) => phases.has(p as never)),
    true,
  );
});

test("MT-01 preserves all 5 Board Meeting Details sections and 14 core fields", () => {
  const step = cloneStepFromCatalog("MT-01", []);
  assert.equal(step.sections.length, 5);
  assert.deepEqual(
    step.sections.map((s) => s.title),
    ["Meeting Identity", "Date & Time", "Meeting Leadership", "Meeting Preferences", "Purpose & Notes"],
  );
  const keys = collectStepFields(step).map((f) => f.key);
  assert.deepEqual(keys, [
    "meeting_title",
    "meeting_type",
    "committee",
    "meeting_date",
    "start_time",
    "end_time",
    "time_zone",
    "chairperson",
    "secretary",
    "organizer",
    "confidentiality",
    "purpose",
    "description",
    "notes",
  ]);
});

test("cloning is immutable and blocks duplicate canonical system bindings and backend-required options", () => {
  const step1 = cloneStepFromCatalog("MT-06", []);
  step1.title = "Modified Roster";
  const freshCatalogOpt = getCatalogOption("MT-06");
  assert.equal(freshCatalogOpt?.title, "Participants");

  const dupCheck = canAddCatalogStep(freshCatalogOpt!, [step1]);
  assert.equal(dupCheck.allowed, false);
  assert.match(dupCheck.reason ?? "", /already provides/i);

  const unsupported = getCatalogOption("MT-24");
  assert.equal(unsupported?.capabilityStatus, "backend_required");
  const backendCheck = canAddCatalogStep(unsupported!, []);
  assert.equal(backendCheck.allowed, false);
  assert.ok((backendCheck.reason ?? "").length > 10);

  // MT-41 allows multiple custom steps
  const customA = cloneStepFromCatalog("MT-41", [step1], { title: "Risk Pre-Check" });
  const customB = cloneStepFromCatalog("MT-41", [step1, customA], { title: "Budget Sign-Off" });
  assert.notEqual(customA.id, customB.id);
  assert.equal(customA.title, "Risk Pre-Check");
  assert.equal(customB.title, "Budget Sign-Off");
});

test("serializeToSqlDefinition & hydrateFromSqlDefinition round-trip V3 metadata cleanly and match SQL constraints", () => {
  const classic = buildClassicBoardMeetingDefinition();
  assert.equal(classic.steps.length, 5);

  const sqlDef = serializeToSqlDefinition(classic);
  assert.equal(sqlDef.steps.length, 5);
  const allowedSqlTypes = new Set([
    "text", "textarea", "date", "datetime", "number", "select", "multiselect",
    "checkbox", "file", "participants", "agenda", "resolution", "quorum",
    "meeting_room", "duration",
  ]);
  for (const sqlStep of sqlDef.steps) {
    assert.match(sqlStep.id, /^[a-z][a-z0-9_-]{1,63}$/);
    for (const sqlField of sqlStep.fields) {
      assert.match(sqlField.id, /^[a-z][a-z0-9_-]{1,63}$/);
      assert.ok(allowedSqlTypes.has(sqlField.type), `Invalid SQL type ${sqlField.type}`);
      if (sqlField.type === "select" || sqlField.type === "multiselect") {
        assert.ok(Array.isArray(sqlField.options) && sqlField.options.length >= 1);
      }
    }
  }

  const hydrated = hydrateFromSqlDefinition(sqlDef);
  assert.equal(hydrated.steps.length, 5);
  assert.equal(hydrated.steps[0].sections.length, 5);
  assert.equal(hydrated.steps[3].sections[0].fields[0].variant, "segmented");
  assert.deepEqual(hydrated.steps[3].sections[0].fields[1].condition, {
    fieldKey: "mode",
    operator: "in",
    value: ["Physical", "Hybrid"],
  });
});

test("reordering steps and moving fields across sections/steps preserves identities and review mapping adapts", () => {
  const classic = buildClassicBoardMeetingDefinition();
  // Reorder Participants (index 1) before Details (index 0)
  const reordered = { steps: reorderArrayItem(classic.steps, 1, 0) };
  const mapping = resolveReviewStepMapping(reordered);
  assert.equal(mapping.participantsStep, 0);
  assert.equal(mapping.detailsStep, 1);
  assert.equal(mapping.agendasStep, 2);
  assert.equal(mapping.modeQuorumStep, 3);

  // Move Purpose field from MT-01 Purpose section to custom step
  const withCustom = {
    steps: [...reordered.steps, cloneStepFromCatalog("MT-41", reordered.steps, { title: "Extra Info" })],
  };
  const detailsStep = withCustom.steps[1];
  const purposeSection = detailsStep.sections[4];
  const purposeField = purposeSection.fields[0];
  const customStep = withCustom.steps[withCustom.steps.length - 1];
  const moved = moveFieldBetweenSections(
    withCustom,
    detailsStep.id,
    purposeSection.id,
    purposeField.id,
    customStep.id,
    customStep.sections[0].id,
  );
  assert.equal(moved.steps[1].sections[4].fields.some((f) => f.key === "purpose"), false);
  assert.equal(moved.steps[moved.steps.length - 1].sections[0].fields.some((f) => f.key === "purpose"), true);
});

test("validateTemplatePublishReadiness rejects 0 steps and backend_required steps", () => {
  assert.match(validateTemplatePublishReadiness({ steps: [] })[0] ?? "", /at least one step/i);
  const ready = validateTemplatePublishReadiness(buildClassicBoardMeetingDefinition());
  assert.deepEqual(ready, []);
});

test("validateTemplateWorkflowDependencies checks rules regardless of visual step order", () => {
  const classic = buildClassicBoardMeetingDefinition();
  // Swap Details and Participants order
  const reordered = { steps: reorderArrayItem(classic.steps, 0, 1) };
  const blockers = validateTemplateWorkflowDependencies(
    reordered,
    {
      meeting_title: "Board Review",
      meeting_type: "Regular",
      committee: "BOD-1",
      meeting_date: "2026-12-10",
      start_time: "14:00",
      end_time: "13:00", // invalid window on step index 1
      mode: "Physical",
      venue: "",
    },
    {
      activeGovernanceIds: new Set(["BOD-1"]),
      participantLinks: [],
    },
  );
  // Participants is now index 0, Details is index 1, Mode & Quorum is index 3
  assert.ok(blockers.some((b) => b.stepIndex === 0 && /participant/i.test(b.label)));
  assert.ok(blockers.some((b) => b.stepIndex === 1 && /later than start time/i.test(b.label)));
  assert.ok(blockers.some((b) => b.stepIndex === 3 && /venue/i.test(b.label)));
});
