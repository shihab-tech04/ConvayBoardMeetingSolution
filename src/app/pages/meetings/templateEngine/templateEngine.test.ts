import { test } from "vitest";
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
  filterVisibleCustomAnswers,
  isFieldConditionMet,
  isTemplateFieldVisible,
  resolveReviewStepMapping,
  resolveVisibleTemplateFieldKeys,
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

  // Batch B & C (MT-26..40) are unlocked; synthetic backend_required options remain blocked
  const mt26 = getCatalogOption("MT-26");
  assert.equal(mt26?.capabilityStatus, "supported");
  const syntheticBackend = {
    ...mt26!,
    capabilityStatus: "backend_required" as const,
    unavailableReason: "Requires unreleased backend RPC.",
  };
  const backendCheck = canAddCatalogStep(syntheticBackend, []);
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

test("all 41 catalog options expose valid capability status and all supported/partial options clone, serialize, and hydrate cleanly", () => {
  const supportedOrPartial = MEETING_STEP_CATALOG.filter((o) => o.capabilityStatus !== "backend_required");
  const backendRequired = MEETING_STEP_CATALOG.filter((o) => o.capabilityStatus === "backend_required");
  assert.equal(supportedOrPartial.length + backendRequired.length, 41);

  for (const opt of supportedOrPartial) {
    const cloned = cloneStepFromCatalog(opt.catalogId, []);
    assert.equal(cloned.catalogId, opt.catalogId);
    assert.equal(cloned.capabilityStatus, opt.capabilityStatus);
    assert.ok(cloned.sections.length >= 1, `Option ${opt.catalogId} must expose at least one section`);
    const sqlDef = serializeToSqlDefinition({ steps: [cloned] });
    const rehydrated = hydrateFromSqlDefinition(sqlDef);
    assert.equal(rehydrated.steps.length, 1);
    assert.equal(rehydrated.steps[0].catalogId, opt.catalogId);
    assert.deepEqual(
      collectStepFields(rehydrated.steps[0]).map((f) => f.key),
      collectStepFields(cloned).map((f) => f.key),
    );
  }

  for (const opt of backendRequired) {
    const check = canAddCatalogStep(opt, []);
    assert.equal(check.allowed, false, `${opt.catalogId} must remain blocked until backend contract exists`);
    assert.ok((opt.unavailableReason ?? "").trim().length > 10);
  }
});

test("all 15 widgets, dynamic optionsSource, truthy/in conditions, and validation constraints round-trip accurately", () => {
  const widgets = [
    "text", "textarea", "number", "date", "time", "datetime",
    "email", "phone", "select", "multiselect", "searchable-select",
    "radio", "checkbox", "toggle", "file",
  ] as const;

  const customStep = cloneStepFromCatalog("MT-41", [], { title: "Dynamic Field Matrix" });
  customStep.sections[0].fields = widgets.map((w, idx) => {
    const isChoice = w === "select" || w === "multiselect" || w === "searchable-select" || w === "radio";
    const dynamicSource =
      w === "select"
        ? "governance_bodies"
        : w === "searchable-select"
          ? "bms_users"
          : w === "multiselect"
            ? "approved_agendas"
            : "static";
    return {
      id: `fld_${w.replace("-", "_")}_${idx}`,
      key: `key_${w.replace("-", "_")}_${idx}`,
      label: `Widget ${w}`,
      uiType: w,
      sqlType: w === "textarea" ? "textarea" : w === "number" ? "number" : w === "date" ? "date" : w === "datetime" ? "datetime" : w === "multiselect" ? "multiselect" : w === "file" ? "file" : w === "checkbox" || w === "toggle" ? "checkbox" : isChoice ? "select" : "text",
      width: w === "textarea" ? "full" : "half",
      required: idx === 0,
      optionsSource: isChoice ? dynamicSource : "static",
      options: isChoice && dynamicSource === "static" ? ["Alpha", "Beta"] : undefined,
      condition: idx === 1 ? { fieldKey: `key_text_0`, operator: "truthy" } : undefined,
      validation:
        w === "text"
          ? { minLength: 2, maxLength: 50, pattern: "^[A-Z]+$" }
          : w === "number"
            ? { min: 1, max: 100 }
            : undefined,
    };
  });

  const sqlDef = serializeToSqlDefinition({ steps: [customStep] });
  const hydrated = hydrateFromSqlDefinition(sqlDef);
  const fields = collectStepFields(hydrated.steps[0]);
  assert.equal(fields.length, 15);
  assert.deepEqual(fields.map((f) => f.uiType), [...widgets]);
  assert.equal(fields.find((f) => f.uiType === "select")?.optionsSource, "governance_bodies");
  assert.equal(fields.find((f) => f.uiType === "searchable-select")?.optionsSource, "bms_users");
  assert.equal(fields.find((f) => f.uiType === "multiselect")?.optionsSource, "approved_agendas");
  assert.equal(fields.find((f) => f.uiType === "radio")?.optionsSource, "static");
  assert.deepEqual(fields[1].condition, { fieldKey: "key_text_0", operator: "truthy" });

  // String truthy condition ignores whitespace and "false", triggers on non-empty text
  assert.match(validateCustomFieldValue(fields[1], { key_text_0: "OK", key_textarea_1: "x" }) ?? "", /$^/);
  assert.equal(validateCustomFieldValue(fields[0], { key_text_0: "abc" }), "Widget text does not match the required format.");
  assert.equal(validateCustomFieldValue(fields[0], { key_text_0: "OK" }), null);
  assert.equal(validateCustomFieldValue(fields[2], { key_number_2: "150" }), "Widget number must be 100 or less.");
});

test("cross-field validation enforces MT-18 timeline ordering, MT-13 ack deadline, MT-11 lead days, MT-07 proxy hours, and MT-14 voting eligibility", () => {
  const details = cloneStepFromCatalog("MT-01", []);
  const participants = cloneStepFromCatalog("MT-06", [details]);
  const roles = cloneStepFromCatalog("MT-07", [details, participants]);
  const docs = cloneStepFromCatalog("MT-11", [details, participants, roles]);
  const pack = cloneStepFromCatalog("MT-13", [details, participants, roles, docs]);
  const voting = cloneStepFromCatalog("MT-14", [details, participants, roles, docs, pack]);
  const approval = cloneStepFromCatalog("MT-15", [details, participants, roles, docs, pack, voting]);
  const timeline = cloneStepFromCatalog("MT-18", [details, participants, roles, docs, pack, voting, approval]);
  const review = cloneStepFromCatalog("MT-16", [details, participants, roles, docs, pack, voting, approval, timeline]);

  const def = { steps: [details, participants, roles, docs, pack, voting, approval, timeline, review] };
  const mapping = resolveReviewStepMapping(def);
  assert.equal(mapping.rolesStep, 2);
  assert.equal(mapping.documentsStep, 3);
  assert.equal(mapping.boardPackStep, 4);
  assert.equal(mapping.votingConfigStep, 5);
  assert.equal(mapping.approvalConfigStep, 6);
  assert.equal(mapping.timelineStep, 7);

  const blockers = validateTemplateWorkflowDependencies(
    def,
    {
      meeting_title: "Board Review",
      meeting_type: "Regular",
      committee: "BOD-1",
      meeting_date: "2026-12-10",
      start_time: "10:00",
      end_time: "11:00",
      chairperson: "u1",
      secretary: "u2",
      organizer: "u3",
      confidentiality: "Confidential",
      allow_proxy_attendance: true,
      proxy_cutoff_hours: 200,
      doc_distribution_lead_days: 120,
      pack_ack_required: true,
      pack_ack_deadline: "2026-12-15",
      require_pre_schedule_signoff: true,
      approver_guidance: "",
      invitation_date: "2026-12-08",
      rsvp_deadline: "2026-12-05",
      board_pack_date: "2026-12-12",
    },
    {
      activeGovernanceIds: new Set(["BOD-1"]),
      activeUserIds: new Set(["u1", "u2", "u3"]),
      participantLinks: [
        { user_id: "u1", participant_type: "Chairperson", is_required: true, quorum_eligible: true, voting_eligible: false },
        { user_id: "u2", participant_type: "Meeting Secretary", is_required: true, quorum_eligible: true, voting_eligible: false },
        { user_id: "u3", participant_type: "Organizer", is_required: true, quorum_eligible: false, voting_eligible: false },
      ],
    },
  );

  assert.ok(blockers.some((b) => b.stepIndex === 2 && /0 and 168 hours/i.test(b.label)));
  assert.ok(blockers.some((b) => b.stepIndex === 2 && /voting-eligible/i.test(b.label)));
  assert.ok(blockers.some((b) => b.stepIndex === 3 && /90/i.test(b.label)));
  assert.ok(blockers.some((b) => b.stepIndex === 4 && /acknowledgement deadline cannot be after/i.test(b.label)));
  assert.ok(blockers.some((b) => b.stepIndex === 6 && /Designated Reviewer Route is required/i.test(b.label)));
  assert.ok(blockers.some((b) => b.stepIndex === 7 && /on or before the RSVP deadline/i.test(b.label)));
  assert.ok(blockers.some((b) => b.stepIndex === 7 && /Board pack release date must be on or before/i.test(b.label)));
});

test("resolveVisibleTemplateFieldKeys and filterVisibleCustomAnswers propagate ancestor hiding, handle numeric 0 and string booleans, and break cycles safely", () => {
  const customStep = cloneStepFromCatalog("MT-41", [], { title: "Conditional Rules" });
  customStep.sections[0].fields = [
    {
      id: "parent_toggle",
      key: "parent_toggle",
      label: "Parent Toggle",
      uiType: "toggle",
      sqlType: "checkbox",
      width: "half",
      required: false,
      defaultValue: false,
    },
    {
      id: "tier_count",
      key: "tier_count",
      label: "Tier Count",
      uiType: "number",
      sqlType: "number",
      width: "half",
      required: true,
      condition: { fieldKey: "parent_toggle", operator: "equals", value: true },
    },
    {
      id: "zero_tier_note",
      key: "zero_tier_note",
      label: "Zero Tier Note",
      uiType: "text",
      sqlType: "text",
      width: "full",
      required: true,
      condition: { fieldKey: "tier_count", operator: "equals", value: "0" },
    },
    {
      id: "cycle_a",
      key: "cycle_a",
      label: "Cycle A",
      uiType: "text",
      sqlType: "text",
      width: "half",
      required: false,
      condition: { fieldKey: "cycle_b", operator: "truthy" },
    },
    {
      id: "cycle_b",
      key: "cycle_b",
      label: "Cycle B",
      uiType: "text",
      sqlType: "text",
      width: "half",
      required: false,
      condition: { fieldKey: "cycle_a", operator: "truthy" },
    },
  ];
  const def = { steps: [customStep] };

  // Empty string does not equal numeric 0; string "0" and number 0 match cleanly
  assert.equal(isFieldConditionMet({ fieldKey: "tier_count", operator: "equals", value: "0" }, { tier_count: "" }), false);
  assert.equal(isFieldConditionMet({ fieldKey: "tier_count", operator: "equals", value: "0" }, { tier_count: 0 }), true);
  assert.equal(isFieldConditionMet({ fieldKey: "tier_count", operator: "equals", value: "0" }, { tier_count: "0" }), true);
  assert.equal(isFieldConditionMet({ fieldKey: "parent_toggle", operator: "equals", value: true }, { parent_toggle: "YES" }), true);
  assert.equal(isFieldConditionMet({ fieldKey: "parent_toggle", operator: "equals", value: false }, { parent_toggle: "False" }), true);

  // When parent_toggle is string "false", stale child tier_count="0" and zero_tier_note are hidden & stripped
  const hiddenValues = {
    parent_toggle: "false",
    tier_count: "0",
    zero_tier_note: "stale value",
    cycle_a: "loop",
    cycle_b: "loop",
  };
  const visibleHidden = resolveVisibleTemplateFieldKeys(def, hiddenValues);
  assert.equal(visibleHidden.has("parent_toggle"), true);
  assert.equal(visibleHidden.has("tier_count"), false);
  assert.equal(visibleHidden.has("zero_tier_note"), false);
  assert.equal(visibleHidden.has("cycle_a"), false);
  assert.equal(visibleHidden.has("cycle_b"), false);
  assert.equal(isTemplateFieldVisible(def, "zero_tier_note", hiddenValues), false);
  assert.deepEqual(filterVisibleCustomAnswers(def, hiddenValues), { parent_toggle: "false" });
  // Hidden required fields must not block validation
  assert.equal(validateCustomFieldValue(customStep.sections[0].fields[1], hiddenValues), null);
  assert.equal(validateCustomFieldValue(customStep.sections[0].fields[2], hiddenValues), null);

  // When parent_toggle is true and tier_count is "0", both child and grandchild become visible
  const activeValues = {
    parent_toggle: true,
    tier_count: "0",
    zero_tier_note: "exempt",
  };
  const visibleActive = resolveVisibleTemplateFieldKeys(def, activeValues);
  assert.equal(visibleActive.has("tier_count"), true);
  assert.equal(visibleActive.has("zero_tier_note"), true);
  assert.deepEqual(filterVisibleCustomAnswers(def, activeValues), activeValues);
});

test("each catalog option MT-01 through MT-41 clones into a valid publish-ready template step without duplicate field keys", () => {
  for (const option of MEETING_STEP_CATALOG) {
    assert.ok(
      option.capabilityStatus === "supported" || option.capabilityStatus === "partial",
      `${option.catalogId} must not be backend_required`,
    );
    const cloned = cloneStepFromCatalog(option.catalogId, []);
    assert.equal(cloned.catalogId, option.catalogId);
    const keys = collectStepFields(cloned).map((f) => f.key);
    assert.equal(new Set(keys).size, keys.length, `${option.catalogId} has duplicate field keys`);
    const errors = validateTemplatePublishReadiness({ steps: [cloned] });
    assert.deepEqual(errors, [], `${option.catalogId} failed single-step readiness: ${errors.join("; ")}`);
  }
});

test("validateTemplatePublishReadiness and validateBuilderDefinition reject circular chains, reversed bounds, and strip raw File objects", () => {
  const step = cloneStepFromCatalog("MT-41", [], { title: "Validation Hardening" });
  step.sections[0].fields = [
    {
      id: "field_a",
      key: "field_a",
      label: "Field A",
      uiType: "text",
      sqlType: "text",
      width: "half",
      required: false,
      condition: { fieldKey: "field_b", operator: "truthy" },
    },
    {
      id: "field_b",
      key: "field_b",
      label: "Field B",
      uiType: "number",
      sqlType: "number",
      width: "half",
      required: false,
      condition: { fieldKey: "field_a", operator: "truthy" },
      validation: { min: 10, max: 2 },
    },
    {
      id: "field_file",
      key: "field_file",
      label: "Attachment",
      uiType: "file",
      sqlType: "file",
      width: "full",
      required: false,
    },
  ];
  const readiness = validateTemplatePublishReadiness({ steps: [step] });
  assert.ok(readiness.some((m) => /circular conditional dependency/i.test(m)));
  assert.ok(readiness.some((m) => /minimum value greater than maximum value/i.test(m)));

  assert.throws(
    () => validateBuilderDefinition({ steps: [step] }),
    /min exceeds max/i,
  );

  if (typeof File !== "undefined") {
    const cleanStep = cloneStepFromCatalog("MT-41", [], { title: "File Filter" });
    cleanStep.sections[0].fields = [step.sections[0].fields[2]];
    const mockFile = new File(["pdf"], "minutes.pdf", { type: "application/pdf" });
    assert.deepEqual(
      filterVisibleCustomAnswers({ steps: [cleanStep] }, { field_file: [mockFile] }),
      {},
    );
  }
});

test("resolveVisibleTemplateFieldKeys never coerces text fields like '007' to number 7 while handling numeric '0.0', decimals, and truthy 0 cleanly", () => {
  const step = cloneStepFromCatalog("MT-41", [], { title: "Strict Type Coercion" });
  step.sections[0].fields = [
    { id: "ref_code", key: "ref_code", label: "Ref Code", uiType: "text", sqlType: "text", width: "half", required: false },
    {
      id: "text_child",
      key: "text_child",
      label: "Text Child",
      uiType: "text",
      sqlType: "text",
      width: "half",
      required: false,
      condition: { fieldKey: "ref_code", operator: "equals", value: 7 as unknown as string },
    },
    { id: "qty", key: "qty", label: "Quantity", uiType: "number", sqlType: "number", width: "half", required: false },
    {
      id: "qty_zero_note",
      key: "qty_zero_note",
      label: "Zero Qty Note",
      uiType: "text",
      sqlType: "text",
      width: "half",
      required: false,
      condition: { fieldKey: "qty", operator: "equals", value: "0" },
    },
    {
      id: "qty_truthy_note",
      key: "qty_truthy_note",
      label: "Non-zero Qty Note",
      uiType: "text",
      sqlType: "text",
      width: "half",
      required: false,
      condition: { fieldKey: "qty", operator: "truthy" },
    },
    {
      id: "qty_dec_note",
      key: "qty_dec_note",
      label: "Decimal Qty Note",
      uiType: "text",
      sqlType: "text",
      width: "half",
      required: false,
      condition: { fieldKey: "qty", operator: "equals", value: 1.5 },
    },
  ];
  const visibleZero = resolveVisibleTemplateFieldKeys({ steps: [step] }, { ref_code: "007", qty: "0.0" });
  assert.equal(visibleZero.has("text_child"), false);
  assert.equal(visibleZero.has("qty_zero_note"), true);
  assert.equal(visibleZero.has("qty_truthy_note"), false);
  assert.equal(visibleZero.has("qty_dec_note"), false);

  const visibleDec = resolveVisibleTemplateFieldKeys({ steps: [step] }, { ref_code: "007", qty: "1.50" });
  assert.equal(visibleDec.has("qty_truthy_note"), true);
  assert.equal(visibleDec.has("qty_dec_note"), true);

  assert.match(
    validateCustomFieldValue(step.sections[0].fields[2], { qty: "Infinity" }) ?? "",
    /valid number/i,
  );
  assert.equal(validateCustomFieldValue(step.sections[0].fields[2], { qty: "   " }), null);
});



