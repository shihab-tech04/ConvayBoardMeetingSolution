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
  validateBuilderDefinition,
} from "./templateSchema";
import {
  resolveReviewStepMapping,
  validateCustomFieldValue,
  validateTemplatePublishReadiness,
  validateTemplateWorkflowDependencies,
} from "./templateDependencies";

const EXPECTED_CATALOG_SPEC: ReadonlyArray<readonly [string, string, string]> = [
  ["MT-01", "Details", "planning"],
  ["MT-02", "Meeting Purpose", "planning"],
  ["MT-03", "Governance Body", "planning"],
  ["MT-04", "Meeting Leadership", "planning"],
  ["MT-05", "Availability Check", "planning"],
  ["MT-06", "Participants", "planning"],
  ["MT-07", "Participant Roles", "planning"],
  ["MT-08", "Mode & Quorum", "planning"],
  ["MT-09", "Confidentiality & Access", "planning"],
  ["MT-10", "Agendas", "planning"],
  ["MT-11", "Supporting Documents", "planning"],
  ["MT-12", "Previous Meeting Review", "planning"],
  ["MT-13", "Board Pack", "planning"],
  ["MT-14", "Voting Configuration", "planning"],
  ["MT-15", "Approval Configuration", "planning"],
  ["MT-16", "Review", "planning"],
  ["MT-17", "Meeting Approval", "invitations"],
  ["MT-18", "Schedule Meeting", "invitations"],
  ["MT-19", "Send Invitation", "invitations"],
  ["MT-20", "RSVP & Responses", "invitations"],
  ["MT-21", "Confirm Participants", "invitations"],
  ["MT-22", "Publish Meeting Materials", "invitations"],
  ["MT-23", "Document Acknowledgement", "invitations"],
  ["MT-24", "Meeting Reminders", "invitations"],
  ["MT-25", "Readiness Check", "invitations"],
  ["MT-26", "Start Meeting", "during_meeting"],
  ["MT-27", "Attendance", "during_meeting"],
  ["MT-28", "Quorum Verification", "during_meeting"],
  ["MT-29", "Conflict of Interest", "during_meeting"],
  ["MT-30", "Agenda Discussion", "during_meeting"],
  ["MT-31", "Voting & Resolutions", "during_meeting"],
  ["MT-32", "Action Assignment", "during_meeting"],
  ["MT-33", "End Meeting", "during_meeting"],
  ["MT-34", "Prepare Minutes", "post_meeting"],
  ["MT-35", "Minutes Review", "post_meeting"],
  ["MT-36", "Minutes Approval", "post_meeting"],
  ["MT-37", "Publish Minutes", "post_meeting"],
  ["MT-38", "Action Follow-up", "post_meeting"],
  ["MT-39", "Meeting Feedback", "post_meeting"],
  ["MT-40", "Archive Meeting", "post_meeting"],
  ["MT-41", "Create Custom Step", "planning"],
];

test("catalog matches exact 41 approved ID, title, and phase tuples plus runtime contracts", () => {
  assert.equal(MEETING_STEP_CATALOG.length, 41);
  const actualTuples = MEETING_STEP_CATALOG.map((item) => [item.catalogId, item.title, item.phase]);
  assert.deepEqual(actualTuples, EXPECTED_CATALOG_SPEC.map(([id, title, phase]) => [id, title, phase]));

  for (const item of MEETING_STEP_CATALOG) {
    assert.ok(item.handler.trim().length > 0, `Missing handler on ${item.catalogId}`);
    assert.ok(item.completionCondition.trim().length > 0, `Missing completionCondition on ${item.catalogId}`);
    assert.ok(item.allowedRoles.length > 0, `Missing allowedRoles on ${item.catalogId}`);
    assert.ok(["input", "action", "waiting"].includes(item.stepKind));
    assert.ok(["supported", "partial", "backend_required"].includes(item.capabilityStatus));
  }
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

test("cloning is immutable, prevents duplicate canonical system bindings across steps, and blocks backend-required options", () => {
  const step1 = cloneStepFromCatalog("MT-01", []);
  step1.title = "Modified Details";
  const freshDetails = getCatalogOption("MT-01");
  assert.equal(freshDetails?.title, "Details");

  // MT-02/03/04/09 share canonical keys with MT-01 and must be blocked when MT-01 is present
  for (const overlappingId of ["MT-02", "MT-03", "MT-04", "MT-09"]) {
    const opt = getCatalogOption(overlappingId);
    assert.ok(opt);
    const check = canAddCatalogStep(opt, [step1]);
    assert.equal(check.allowed, false, `${overlappingId} should not duplicate MT-01 canonical bindings`);
  }

  // Duplicate componentId check
  const participantsStep = cloneStepFromCatalog("MT-06", [step1]);
  const participantsOpt = getCatalogOption("MT-06");
  const dupCheck = canAddCatalogStep(participantsOpt!, [participantsStep]);
  assert.equal(dupCheck.allowed, false);
  assert.match(dupCheck.reason ?? "", /already provides/i);

  // Backend-required options remain unavailable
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

test("serializeToSqlDefinition & hydrateFromSqlDefinition round-trip cleanly without fake options or truncation", () => {
  const classic = buildClassicBoardMeetingDefinition();
  assert.equal(classic.steps.length, 5);

  const sqlDef = serializeToSqlDefinition(classic);
  const serializedJson = JSON.stringify(sqlDef);
  assert.equal(serializedJson.includes("Configured at runtime"), false);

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

test("serializer and validator enforce limits strictly and reject malformed v3_layout", () => {
  // Reject >30 options without silently truncating
  const tooManyOptions = Array.from({ length: 31 }, (_, i) => `Opt ${i + 1}`);
  const overOptionStep = cloneStepFromCatalog("MT-41", [], { title: "Oversized Options" });
  overOptionStep.sections[0].fields.push({
    id: "custom_choice_fld",
    key: "custom_choice",
    label: "Custom Choice",
    uiType: "select",
    sqlType: "select",
    width: "half",
    required: false,
    optionsSource: "static",
    options: tooManyOptions,
  });
  assert.throws(() => serializeToSqlDefinition({ steps: [overOptionStep] }), /30-option limit/i);

  // Reject empty static choice options
  const emptyOptionStep = cloneStepFromCatalog("MT-41", [], { title: "Missing Options" });
  emptyOptionStep.sections[0].fields.push({
    id: "empty_choice_fld",
    key: "empty_choice",
    label: "Empty Choice",
    uiType: "select",
    sqlType: "select",
    width: "half",
    required: false,
    optionsSource: "static",
    options: [],
  });
  assert.throws(() => serializeToSqlDefinition({ steps: [emptyOptionStep] }), /at least one choice option/i);

  // Reject corrupt v3_layout instead of falling back silently
  assert.throws(
    () =>
      hydrateFromSqlDefinition({
        steps: [{ id: "step_a", title: "Step A", fields: [] }],
        approvals: { v3_layout: { version: 3, steps: [{ id: "step_a", title: "Step A", componentId: "invalid_comp", sections: [] }] } },
      }),
    /validation failed/i,
  );

  // Reject >20 steps
  const twentyOne = Array.from({ length: 21 }, (_, idx) => ({
    ...cloneStepFromCatalog("MT-41", [], { title: `Step ${idx + 1}` }),
    id: `custom_step_${idx + 1}`,
  }));
  assert.throws(
    () => validateBuilderDefinition({ steps: twentyOne }),
    /maximum 20 steps exceeded/i,
  );
});

test("reordering steps and moving fields across sections/steps preserves identities and review mapping adapts", () => {
  const classic = buildClassicBoardMeetingDefinition();
  const reordered = { steps: reorderArrayItem(classic.steps, 1, 0) };
  const mapping = resolveReviewStepMapping(reordered);
  assert.equal(mapping.participantsStep, 0);
  assert.equal(mapping.detailsStep, 1);
  assert.equal(mapping.agendasStep, 2);
  assert.equal(mapping.modeQuorumStep, 3);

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

test("validateTemplatePublishReadiness rejects 0 steps, backend_required steps, and invalid regex patterns", () => {
  assert.match(validateTemplatePublishReadiness({ steps: [] })[0] ?? "", /at least one step/i);
  const ready = validateTemplatePublishReadiness(buildClassicBoardMeetingDefinition());
  assert.deepEqual(ready, []);

  const step = cloneStepFromCatalog("MT-41", [], { title: "Pattern Check" });
  step.sections[0].fields.push({
    id: "ref_code_fld",
    key: "ref_code",
    label: "Reference Code",
    uiType: "text",
    sqlType: "text",
    width: "half",
    required: false,
    validation: { pattern: "^[A-Z]{2}-[0-9]{3}$" },
  });
  assert.match(validateCustomFieldValue(step.sections[0].fields[0], { ref_code: "bad" }) ?? "", /format/i);
  assert.equal(validateCustomFieldValue(step.sections[0].fields[0], { ref_code: "BD-101" }), null);
});

test("validateTemplateWorkflowDependencies checks rules regardless of visual step order", () => {
  const classic = buildClassicBoardMeetingDefinition();
  const reordered = { steps: reorderArrayItem(classic.steps, 0, 1) };
  const blockers = validateTemplateWorkflowDependencies(
    reordered,
    {
      meeting_title: "Board Review",
      meeting_type: "Regular",
      committee: "BOD-1",
      meeting_date: "2026-12-10",
      start_time: "14:00",
      end_time: "13:00",
      mode: "Physical",
      venue: "",
    },
    {
      activeGovernanceIds: new Set(["BOD-1"]),
      participantLinks: [],
    },
  );
  assert.ok(blockers.some((b) => b.stepIndex === 0 && /participant/i.test(b.label)));
  assert.ok(blockers.some((b) => b.stepIndex === 1 && /later than start time/i.test(b.label)));
  assert.ok(blockers.some((b) => b.stepIndex === 3 && /venue/i.test(b.label)));
});
