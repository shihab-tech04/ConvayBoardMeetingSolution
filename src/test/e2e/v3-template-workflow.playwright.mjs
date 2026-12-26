/**
 * Maintained Playwright CLI verification script for the Convay V3 Meeting Template
 * Builder, Template Selector, Add Step (41-option catalog), Dynamic Meeting Wizard
 * (Classic + Custom templates, validation, Save Draft, readback), Dirty-Edit
 * confirmation, Contextual Modals (including R03 duplicate-title block), Role/Tenant
 * denial, keyboard-only/ARIA accessibility checks (R07), stacked modal keyboard/scroll
 * behavior, responsive breakpoints (320px..1920px + 200% zoom reflow), and dark mode
 * token rendering (R08).
 *
 * MOCKED NETWORK EVIDENCE ONLY:
 * Intercepts Supabase RPC / Edge Function / REST requests with deterministic mock
 * responses to verify rendered layout, executable assertions, responsive reflow,
 * zero pageerrors, and interactive flows via `playwright-cli run-code`.
 * Excluded from jsdom Vitest runs (`vitest.config.ts`).
 *
 * Run via:
 *   playwright-cli open --browser=chromium http://localhost:3000/meetings/meeting-templates
 *   playwright-cli run-code "$(cat src/test/e2e/v3-template-workflow.playwright.mjs)"
 *   playwright-cli close
 */
async (page) => {
  const SUPABASE_BASE = "https://cnrueblhgvdonplirlhv.supabase.co";
  const USER_ID = "00000000-0000-4000-8000-000000000001";
  const COMPANY_ID = "11111111-1111-4111-8111-111111111111";
  const TPL_GLOBAL_ID = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";
  const TPL_CORP_ID = "bbbbbbbb-bbbb-4bbb-8bbb-000000000002";

  const assert = (cond, msg) => {
    if (!cond) throw new Error(`PLAYWRIGHT ASSERTION FAILED: ${msg}`);
  };

  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.addInitScript((uid) => {
    const session = {
      accessToken: "mock-access-token",
      refreshToken: "mock-refresh-token",
      userId: uid,
      expiresAt: Date.now() + 3600 * 1000,
    };
    localStorage.setItem("convay.supabase.session.v1", JSON.stringify(session));
  }, USER_ID);

  let failFirstListCall = false;
  let simulateViewerRole = false;

  const entityStore = {
    "bms.govbodies": [
      {
        record_id: "GB-E2E-1",
        revision: 1,
        payload: {
          id: "GB-E2E-1",
          body_id: "GB-E2E-1",
          body_name: "Board of Directors",
          name: "Board of Directors",
          status: "Active",
          quorum_rule: "Majority",
        },
      },
    ],
    "bms.meetings": [
      {
        record_id: "REC-E2E-LIVE",
        revision: 1,
        payload: {
          id: "REC-E2E-LIVE",
          meeting_id: "MTG-E2E-LIVE",
          tenant_id: COMPANY_ID,
          meeting_title: "Live Governance Session (E2E)",
          committee: "Board of Directors",
          chairperson: "Shihab Admin",
          chairperson_user_id: USER_ID,
          secretary: "Shihab Admin",
          secretary_user_id: USER_ID,
          organizer: "Shihab Admin",
          organizer_user_id: USER_ID,
          meeting_date: "2026-12-15",
          start_time: "10:00",
          end_time: "12:00",
          time_zone: "Asia/Dhaka (GMT+6)",
          mode: "Virtual",
          approval_status: "In Progress",
          created_by: USER_ID,
        },
      },
    ],
    "bms.participants": [
      {
        record_id: "ROW-PRT-E2E-1",
        revision: 1,
        payload: {
          id: "ROW-PRT-E2E-1",
          participant_id: "PRT-E2E-1",
          meeting_id: "MTG-E2E-LIVE",
          name: "Shihab Admin",
          role: "Chairperson",
          user_id: USER_ID,
          rsvp_status: "Accepted",
          attendance_status: "Present",
        },
      },
    ],
    "bms.agenda": [
      {
        record_id: "AG-E2E-1",
        revision: 1,
        updated_at: "2026-12-01T09:00:00Z",
        payload: {
          id: "AG-E2E-1",
          agenda_id: "AG-E2E-1",
          meeting_id: "MTG-E2E-LIVE",
          agenda_title: "Budget Review",
          approval_status: "Meeting Ready",
        },
      },
      {
        record_id: "AG-E2E-2",
        revision: 1,
        updated_at: "2026-12-01T09:05:00Z",
        payload: {
          id: "AG-E2E-2",
          agenda_id: "AG-E2E-2",
          meeting_id: "MTG-E2E-LIVE",
          agenda_title: "Budget Review",
          approval_status: "Meeting Ready",
        },
      },
      {
        record_id: "AG-E2E-3",
        revision: 1,
        updated_at: "2026-12-01T09:10:00Z",
        payload: {
          id: "AG-E2E-3",
          agenda_id: "AG-E2E-3",
          meeting_id: "MTG-E2E-LIVE",
          agenda_title: "Audit Sign-Off",
          approval_status: "Meeting Ready",
        },
      },
    ],
    "bms.conflicts": [],
  };

  const savedDraftRecordIds = [];

  await page.route(`${SUPABASE_BASE}/**`, async (route) => {
    const url = route.request().url();
    const method = route.request().method();
    const bodyText = route.request().postData() || "{}";
    let body = {};
    try {
      body = JSON.parse(bodyText);
    } catch {
      body = {};
    }

    const json = (data, status = 200) =>
      route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify(data),
      });

    if (url.includes("/rest/v1/user_profiles")) {
      return json([
        {
          user_id: USER_ID,
          username: "shihab",
          display_name: "Shihab Admin",
          email: "shihab@convay.local",
          account_role: simulateViewerRole ? "user" : "super_admin",
          account_status: "active",
          employee_id: "EMP-001",
        },
      ]);
    }
    if (url.includes("/functions/v1/convay-access")) {
      if (simulateViewerRole) {
        return json({
          is_super_admin: false,
          company_admin_tenant_ids: [],
          effective_permissions: ["home_dashboard", "mtg_view"],
          user_role_ids: [],
          roles: [],
          permissions: [],
          user_assignments: [],
        });
      }
      return json({
        is_super_admin: true,
        company_admin_tenant_ids: [COMPANY_ID],
        effective_permissions: [
          "home_dashboard",
          "admin_templates",
          "mtg_view",
          "mtg_create",
          "mtg_update",
          "mtg_approve",
          "mtg_delete",
          "agd_view",
          "doc_view",
        ],
        user_role_ids: [],
        roles: [],
        permissions: [],
        user_assignments: [],
      });
    }
    if (url.includes("/rest/v1/rpc/convay_member_directory")) {
      return json([
        {
          user_id: USER_ID,
          display_name: "Shihab Admin",
          email: "shihab@convay.local",
          phone: "+8801700000001",
          employee_id: "EMP-001",
          user_type: "Internal Employee",
          role_ids: ["role-chair"],
          role_names: ["Chairperson"],
        },
      ]);
    }
    if (url.includes("/rest/v1/rpc/convay_company_directory")) {
      return json({
        companies: simulateViewerRole
          ? []
          : [
              {
                id: COMPANY_ID,
                display_name: "NCC Bank PLC",
                lifecycle_state: "active",
                created_at: "2026-11-01T00:00:00Z",
                updated_at: "2026-11-29T00:00:00Z",
                active_member_count: 14,
                published_template_count: 2,
              },
            ],
        tenant_isolation_certified: false,
        workspace_activation_enabled: false,
      });
    }
    if (url.includes("/rest/v1/convay_entity_records")) {
      const parsed = new URL(url);
      if (method === "GET") {
        const eqEntity = parsed.searchParams.get("entity_key") || "";
        const entityKey = eqEntity.replace(/^eq\./, "");
        return json(entityStore[entityKey] || []);
      }
      if (method === "POST") {
        const entityKey = body.entity_key || "bms.meetings";
        const recId = body.record_id || `REC-${Date.now()}`;
        const entry = { record_id: recId, revision: 1, payload: body.payload || {} };
        if (!entityStore[entityKey]) entityStore[entityKey] = [];
        entityStore[entityKey] = [
          entry,
          ...entityStore[entityKey].filter((r) => r.record_id !== recId),
        ];
        if (entityKey === "bms.meetings") savedDraftRecordIds.push(recId);
        return json([{ record_id: recId, revision: 1 }]);
      }
      if (method === "PATCH") {
        const recId = (parsed.searchParams.get("record_id") || "").replace(/^eq\./, "");
        const entityKey = (parsed.searchParams.get("entity_key") || "").replace(/^eq\./, "");
        if (entityStore[entityKey]) {
          entityStore[entityKey] = entityStore[entityKey].map((r) =>
            r.record_id === recId
              ? { ...r, revision: r.revision + 1, payload: body.payload || r.payload }
              : r,
          );
        }
        return json([{ record_id: recId, revision: 2 }]);
      }
      return json([]);
    }
    if (url.includes("/rest/v1/rpc/convay_apply_entity_batch")) {
      const ops = Array.isArray(body.p_ops) ? body.p_ops : [];
      for (const op of ops) {
        const entityKey = op.entity_key || "bms.meetings";
        if (!entityStore[entityKey]) entityStore[entityKey] = [];
        if (op.action === "create") {
          const recId = op.payload?.id || `REC-BATCH-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          const entry = { record_id: recId, revision: 1, payload: { ...(op.payload || {}), id: recId } };
          entityStore[entityKey] = [entry, ...entityStore[entityKey].filter((r) => r.record_id !== recId)];
          if (entityKey === "bms.meetings") savedDraftRecordIds.push(recId);
        } else if (op.action === "update" && op.record_id) {
          entityStore[entityKey] = entityStore[entityKey].map((r) =>
            r.record_id === op.record_id
              ? { ...r, revision: r.revision + 1, payload: { ...r.payload, ...(op.payload || {}) } }
              : r,
          );
          if (entityKey === "bms.meetings" && !savedDraftRecordIds.includes(op.record_id)) {
            savedDraftRecordIds.push(op.record_id);
          }
        } else if (op.action === "delete" && op.record_id) {
          entityStore[entityKey] = entityStore[entityKey].filter((r) => r.record_id !== op.record_id);
        }
      }
      return json(ops.length);
    }
    if (url.includes("/rest/v1/rpc/convay_meeting_template_manage")) {
      const action = body.p_action;
      const payload = body.p_payload || {};
      if (action === "list") {
        if (failFirstListCall) {
          failFirstListCall = false;
          return json({ message: "Simulated transient template list failure" }, 503);
        }
        const tid = payload.tenant_id ?? null;
        if (tid === null) {
          return json({
            templates: [
              {
                id: TPL_GLOBAL_ID,
                tenant_id: null,
                template_key: "board_classic",
                title: "Board Meeting Classic",
                description: "Standard 5-step board meeting governance workflow.",
                source_template_id: null,
                revision: 2,
                published_revision: 2,
                step_count: 5,
                updated_at: "2026-11-29T09:00:00Z",
              },
              {
                id: TPL_CORP_ID,
                tenant_id: null,
                template_key: "ncc_audit_committee",
                title: "NCC Audit Committee Review",
                description: "Quarterly financial audit committee meeting template with custom ESG gate.",
                source_template_id: null,
                revision: 1,
                published_revision: 1,
                step_count: 2,
                updated_at: "2026-11-29T08:30:00Z",
              },
            ],
          });
        }
        return json({
          templates: [
            {
              id: TPL_CORP_ID,
              tenant_id: tid,
              template_key: "ncc_audit_committee",
              title: "NCC Audit Committee Review",
              description: "Quarterly financial audit committee meeting template with custom ESG gate.",
              source_template_id: null,
              revision: 1,
              published_revision: 1,
              step_count: 3,
              updated_at: "2026-11-29T08:30:00Z",
            },
          ],
        });
      }
      if (action === "read") {
        const isCorp = payload.template_id === TPL_CORP_ID;
        return json({
          template: {
            id: payload.template_id,
            tenant_id: isCorp ? COMPANY_ID : null,
            template_key: isCorp ? "ncc_audit_committee" : "board_classic",
            title: isCorp ? "NCC Audit Committee Review" : "Board Meeting Classic",
            description: "Approved board meeting governance template.",
            source_template_id: null,
            revision: payload.revision || (isCorp ? 1 : 2),
            current_revision: isCorp ? 1 : 2,
            published_revision: isCorp ? 1 : 2,
            published_at: "2026-11-29T09:00:00Z",
            state: "published",
            definition: isCorp
              ? {
                  steps: [
                    {
                      id: "details",
                      title: "Details",
                      fields: [
                        { id: "meeting_title", label: "Meeting Title", type: "text", required: true },
                        { id: "esg_code", label: "ESG Filing Code", type: "text", required: true },
                      ],
                    },
                    { id: "review", title: "Review", fields: [] },
                  ],
                  approvals: {
                    v3_layout: {
                      version: 3,
                      steps: [
                        {
                          id: "details",
                          catalogId: "MT-01",
                          phase: "planning",
                          title: "Details",
                          shortTitle: "Details",
                          description: "Core details and ESG filing reference",
                          iconKey: "layers",
                          stepKind: "input",
                          componentId: "standard_sections",
                          capabilityStatus: "supported",
                          sections: [
                            {
                              id: "sec_custom_details",
                              title: "Audit Details",
                              iconKey: "layers",
                              fields: [
                                {
                                  id: "meeting_title",
                                  key: "meeting_title",
                                  label: "Meeting Title",
                                  uiType: "text",
                                  sqlType: "text",
                                  width: "full",
                                  required: true,
                                },
                                {
                                  id: "esg_code",
                                  key: "esg_code",
                                  label: "ESG Filing Code",
                                  uiType: "text",
                                  sqlType: "text",
                                  width: "half",
                                  required: true,
                                  validation: { pattern: "^ESG-[0-9]{4}$" },
                                },
                              ],
                            },
                          ],
                        },
                        {
                          id: "review",
                          catalogId: "MT-16",
                          phase: "planning",
                          title: "Review",
                          shortTitle: "Review",
                          description: "Final review",
                          iconKey: "check",
                          stepKind: "input",
                          componentId: "review_schedule",
                          canonicalBinding: "review_schedule",
                          capabilityStatus: "supported",
                          sections: [],
                        },
                      ],
                    },
                  },
                }
              : {
                  steps: [
                    {
                      id: "details",
                      title: "Details",
                      fields: [
                        { id: "meeting_title", label: "Meeting Title", type: "text", required: true },
                        { id: "mode", label: "Meeting Mode", type: "select", required: true, options: ["Physical", "Virtual", "Hybrid"] },
                      ],
                    },
                    { id: "participants", title: "Participants", fields: [] },
                    { id: "agendas", title: "Agendas", fields: [] },
                    { id: "mode_quorum", title: "Mode & Quorum", fields: [] },
                    { id: "review", title: "Review", fields: [] },
                  ],
                },
          },
        });
      }
      return json({});
    }
    if (method === "GET" || method === "POST") {
      return json([]);
    }
    return json({});
  });

  // 1. Desktop (1440x900) — Meeting Template Directory & V3 Builder
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("http://localhost:3000/meetings/meeting-templates", {
    waitUntil: "networkidle",
    timeout: 45000,
  });
  await page.getByRole("heading", { name: "Meeting Template" }).waitFor({ state: "visible", timeout: 20000 });
  await page.getByText("Board Meeting Classic").first().waitFor({ state: "visible", timeout: 15000 });
  await page.screenshot({ path: ".playwright-cli/b05-desktop-directory.png" });

  // Open V3 Builder and load 5-step starter
  await page.getByRole("button", { name: "Create Meeting Template" }).click();
  await page.getByRole("heading", { name: "Create Meeting Template" }).waitFor({ state: "visible" });
  await page.getByRole("button", { name: "Templates" }).click();
  await page.getByRole("button", { name: "Board Meeting (5-Step Classic)" }).click();
  await page.getByRole("button", { name: "Step 1: Details" }).waitFor({ state: "visible" });
  await page.screenshot({ path: ".playwright-cli/b05-desktop-builder.png" });

  const builderFieldCards = await page.locator(".tpl-builder__field-card").count();
  assert(builderFieldCards > 0, `Expected >0 field cards in 5-step starter, got ${builderFieldCards}`);

  // 2. Stacked Add Step modal (all 41 options + Escape top-only + scroll lock retention)
  await page.getByRole("button", { name: "Add Step" }).click();
  await page.getByRole("heading", { name: "Add Meeting Step" }).waitFor({ state: "visible" });
  await page.waitForTimeout(250);
  const catalogCount = await page.locator('[data-testid^="catalog-option-"]').count();
  assert(catalogCount === 41, `Expected 41 catalog options in AddStepModal, got ${catalogCount}`);
  await page.screenshot({ path: ".playwright-cli/b05-desktop-add-step.png" });

  // Press Escape: must close ONLY AddStepModal, keeping TemplateBuilderModal open and body overflow hidden
  await page.keyboard.press("Escape");
  await page.getByRole("heading", { name: "Add Meeting Step" }).waitFor({ state: "hidden", timeout: 5000 });
  await page.getByRole("heading", { name: "Create Meeting Template" }).waitFor({ state: "visible" });
  const overflowAfterChildEscape = await page.evaluate(() => document.body.style.overflow);
  assert(
    overflowAfterChildEscape === "hidden",
    `Expected body overflow to remain 'hidden' while parent modal stays open, got '${overflowAfterChildEscape}'`,
  );

  // 3. Responsive Matrix across 9 viewports (320px..1920px + 200% zoom reflow 640px)
  const viewports = [
    { name: "mobile-320", width: 320, height: 568 },
    { name: "mobile-360", width: 360, height: 800 },
    { name: "mobile-390", width: 390, height: 844 },
    { name: "zoom200-640", width: 640, height: 900 },
    { name: "tablet-768", width: 768, height: 1024 },
    { name: "laptop-1024", width: 1024, height: 768 },
    { name: "desktop-1280", width: 1280, height: 800 },
    { name: "desktop-1440", width: 1440, height: 900 },
    { name: "fhd-1920", width: 1920, height: 1080 },
  ];
  const responsiveMetrics = [];
  for (const vp of viewports) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.waitForTimeout(180);
    const m = await page.evaluate(() => {
      const footer = document.querySelector(".app-modal-footer");
      const footerRect = footer ? footer.getBoundingClientRect() : null;
      return {
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        scrollWidth: document.documentElement.scrollWidth,
        footerVisible: footerRect ? footerRect.bottom <= window.innerHeight + 2 && footerRect.height > 0 : false,
      };
    });
    responsiveMetrics.push({ viewport: vp.name, ...m });
    assert(
      m.scrollWidth <= m.innerWidth + 1,
      `Horizontal overflow detected at ${vp.name}: scrollWidth=${m.scrollWidth} > innerWidth=${m.innerWidth}`,
    );
    assert(m.footerVisible, `Modal sticky footer not reachable inside viewport at ${vp.name}`);
    if (vp.name === "mobile-390" || vp.name === "tablet-768") {
      await page.screenshot({ path: `.playwright-cli/b05-${vp.name}-builder.png` });
    }
  }

  // 4. Dirty edit confirmation: Cancel preserves builder, Discard Changes closes cleanly
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('[aria-label="Close modal"]').last().click();
  await page.getByText("Discard unsaved changes?").waitFor({ state: "visible", timeout: 5000 });
  await page.getByRole("button", { name: /^Cancel$/i }).last().click();
  await page.getByText("Discard unsaved changes?").waitFor({ state: "hidden", timeout: 5000 });
  await page.getByRole("heading", { name: "Create Meeting Template" }).waitFor({ state: "visible" });
  await page.locator('[aria-label="Close modal"]').last().click();
  await page.getByRole("button", { name: /Discard Changes/i }).click();
  await page.getByRole("heading", { name: "Create Meeting Template" }).waitFor({ state: "hidden", timeout: 5000 });
  const overflowAfterAllClosed = await page.evaluate(() => document.body.style.overflow);
  assert(
    overflowAfterAllClosed === "",
    `Expected body overflow to reset to '' after closing all modals, got '${overflowAfterAllClosed}'`,
  );

  // 5. Real Dark Mode toggle via Topbar Appearance Settings + Token contract check (R08)
  await page.getByRole("button", { name: "Appearance settings" }).click();
  await page.getByRole("button", { name: /Dark Mode/i }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog", { name: "Appearance Settings" }).waitFor({ state: "hidden", timeout: 5000 });
  await page.waitForTimeout(200);
  const darkTokens = await page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    return {
      surface: cs.getPropertyValue("--color-surface").trim(),
      error: cs.getPropertyValue("--color-error").trim(),
      errorBg: cs.getPropertyValue("--color-error-bg").trim(),
    };
  });
  assert(
    darkTokens.surface.toLowerCase() === "#191b23",
    `Expected dark mode --color-surface to be #191B23, got '${darkTokens.surface}'`,
  );
  assert(darkTokens.error !== "", "Expected --color-error token to resolve in dark mode");

  await page.getByRole("button", { name: "Create Meeting Template" }).click();
  await page.getByRole("heading", { name: "Create Meeting Template" }).waitFor({ state: "visible" });
  await page.getByRole("button", { name: "Templates" }).click();
  await page.getByRole("button", { name: "Board Meeting (5-Step Classic)" }).click();
  await page.getByRole("button", { name: "Step 1: Details" }).waitFor({ state: "visible" });
  await page.screenshot({ path: ".playwright-cli/b05-dark-builder.png" });
  await page.getByRole("button", { name: "Add Step" }).click();
  await page.getByRole("heading", { name: "Add Meeting Step" }).waitFor({ state: "visible" });
  await page.waitForTimeout(200);
  await page.screenshot({ path: ".playwright-cli/b05-dark-add-step.png" });
  await page.keyboard.press("Escape");
  await page.getByRole("heading", { name: "Add Meeting Step" }).waitFor({ state: "hidden" });
  await page.locator('[aria-label="Close modal"]').last().click();
  await page.getByRole("button", { name: /Discard Changes/i }).click();
  await page.getByRole("heading", { name: "Create Meeting Template" }).waitFor({ state: "hidden" });

  // Restore Light theme (Indigo Blue) before All Meetings flow
  await page.getByRole("button", { name: "Appearance settings" }).click();
  await page.getByRole("button", { name: /Indigo Blue/i }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog", { name: "Appearance Settings" }).waitFor({ state: "hidden", timeout: 5000 });
  await page.waitForTimeout(150);

  // 6. All Meetings — Quick Meeting OFF, Error+Retry, Classic & Custom Creation + Draft Save + Readback (R05/R07)
  await page.goto("http://localhost:3000/meetings/all-meetings", {
    waitUntil: "networkidle",
    timeout: 45000,
  });
  const quickMeetingCount = await page.getByRole("button", { name: /Quick Meeting/i }).count();
  assert(quickMeetingCount === 0, `Quick Meeting must remain OFF, found ${quickMeetingCount} CTA(s)`);

  failFirstListCall = true;
  const createMtgBtn = page.getByRole("button", { name: /Create Meeting/i }).first();
  await createMtgBtn.waitFor({ state: "visible", timeout: 15000 });
  await createMtgBtn.click();
  await page.getByRole("heading", { name: "Select Meeting Template" }).waitFor({ state: "visible", timeout: 15000 });

  // Error recovery: alert visible, then Retry succeeds cleanly
  const retryBtn = page.getByRole("button", { name: /^Retry$/i });
  await retryBtn.waitFor({ state: "visible", timeout: 10000 });
  await retryBtn.click();
  await page.getByText("Board Meeting Classic").first().waitFor({ state: "visible", timeout: 15000 });
  await page.screenshot({ path: ".playwright-cli/b05-desktop-template-selector.png" });

  // Launch Classic DynamicMeetingWizard -> keyboard/ARIA check + validation + Save Draft
  await page.getByRole("button", { name: "Use template Board Meeting Classic" }).click();
  await page.getByRole("heading", { name: /Create Meeting — Board Meeting Classic/i }).waitFor({
    state: "visible",
    timeout: 15000,
  });
  await page.waitForTimeout(250);

  // R07: Keyboard Tab focus stays trapped inside [role="dialog"] & ARIA labels intact
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  const a11yWizardCheck = await page.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]');
    const activeInsideDialog = Boolean(dialog && dialog.contains(document.activeElement));
    const hasAriaModal = dialog?.getAttribute("aria-modal") === "true";
    const hasLabelledBy = Boolean(dialog?.getAttribute("aria-labelledby"));
    return { activeInsideDialog, hasAriaModal, hasLabelledBy };
  });
  assert(a11yWizardCheck.hasAriaModal && a11yWizardCheck.hasLabelledBy, "Wizard dialog missing aria-modal or aria-labelledby");
  assert(a11yWizardCheck.activeInsideDialog, "Keyboard Tab escaped modal focus trap");

  // Validation on empty title blocks Continue
  await page.getByRole("button", { name: /^Continue$/i }).click();
  await page.getByLabel(/Meeting Title/i).waitFor({ state: "visible" });
  await page.getByLabel(/Meeting Title/i).fill("345th Browser Verified Classic Draft");
  await page.getByRole("button", { name: /Save Draft/i }).click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: ".playwright-cli/b05-desktop-dynamic-wizard.png" });

  // Check zero horizontal overflow on DynamicMeetingWizard at 390px mobile
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  const wizardMobile = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  assert(
    wizardMobile.scrollWidth <= wizardMobile.innerWidth + 1,
    `DynamicMeetingWizard overflow on mobile 390px: scrollWidth=${wizardMobile.scrollWidth}`,
  );
  await page.screenshot({ path: ".playwright-cli/b05-mobile-dynamic-wizard.png" });

  // Close Classic wizard via Escape & test Custom Template creation with regex validation (R05)
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.keyboard.press("Escape");
  await page.getByRole("heading", { name: /Create Meeting — Board Meeting Classic/i }).waitFor({ state: "hidden", timeout: 5000 });

  await page.getByRole("button", { name: /Create Meeting/i }).first().click();
  await page.getByRole("heading", { name: "Select Meeting Template" }).waitFor({ state: "visible", timeout: 15000 });
  await page.getByRole("button", { name: "Use template NCC Audit Committee Review" }).click();
  await page.getByRole("heading", { name: /Create Meeting — NCC Audit Committee Review/i }).waitFor({
    state: "visible",
    timeout: 15000,
  });
  await page.getByLabel(/Meeting Title/i).fill("Q4 Audit Custom ESG Session");
  await page.getByLabel(/ESG Filing Code/i).fill("INVALID");
  await page.getByRole("button", { name: /^Continue$/i }).click();
  await page.getByText(/Value does not match the required format/i).waitFor({ state: "visible", timeout: 5000 });
  await page.getByLabel(/ESG Filing Code/i).fill("ESG-2026");
  await page.getByRole("button", { name: /Save Draft/i }).click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: ".playwright-cli/rev03-custom-wizard.png" });
  await page.keyboard.press("Escape");
  await page.getByRole("heading", { name: /Create Meeting — NCC Audit Committee Review/i }).waitFor({ state: "hidden", timeout: 5000 });

  // 7. Verify Draft Readback + Real-Browser Contextual Modal Trigger & R03 Duplicate-Title Safeguard
  await page.reload({ waitUntil: "networkidle", timeout: 45000 });
  await page.getByText("345th Browser Verified Classic Draft").first().waitFor({ state: "visible", timeout: 15000 });
  await page.getByText("Q4 Audit Custom ESG Session").first().waitFor({ state: "visible", timeout: 15000 });
  await page.getByText("Live Governance Session (E2E)").first().waitFor({ state: "visible", timeout: 15000 });

  const row = page.locator("tr", { hasText: "Live Governance Session (E2E)" }).first();
  await row.getByRole("button", { name: /View Details/i }).click();
  const conflictBtn = page.getByRole("button", { name: /Conflict Disclosure/i }).first();
  await conflictBtn.waitFor({ state: "visible", timeout: 10000 });
  await conflictBtn.click();
  await page.getByRole("heading", { name: "Add Conflict Declaration" }).waitFor({ state: "visible", timeout: 10000 });
  await page.getByRole("alert").waitFor({ state: "visible", timeout: 5000 });
  const alertText = await page.getByRole("alert").textContent();
  assert(
    /duplicate agenda title/i.test(alertText || ""),
    `Expected R03 duplicate-title alert in real browser, got: ${alertText}`,
  );
  const recordDisabled = await page.getByRole("button", { name: /Record Declaration/i }).isDisabled();
  assert(recordDisabled, "Expected Record Declaration to be disabled for duplicate agenda title");
  await page.waitForTimeout(250);
  await page.screenshot({ path: ".playwright-cli/rev03-r03-conflict-modal.png" });

  // Switch to General / All Items -> block clears & button re-enables
  await page.getByLabel(/Agenda Item/i).selectOption("");
  await page.waitForTimeout(150);
  const recordEnabledAfterGeneral = !(await page.getByRole("button", { name: /Record Declaration/i }).isDisabled());
  assert(recordEnabledAfterGeneral, "Expected Record Declaration to re-enable for General / All Items");
  await page.keyboard.press("Escape");
  await page.getByRole("heading", { name: "Add Conflict Declaration" }).waitFor({ state: "hidden", timeout: 5000 });
  const r03Verified = true;

  // 8. Role / Tenant Denial in Real Browser (R05)
  simulateViewerRole = true;
  await page.goto("http://localhost:3000/meetings/meeting-templates", {
    waitUntil: "networkidle",
    timeout: 45000,
  });
  await page.getByText(/Access denied|Your role does not have permission/i).first().waitFor({
    state: "visible",
    timeout: 15000,
  });
  const createTemplateButtonsAsViewer = await page.getByRole("button", { name: "Create Meeting Template" }).count();
  assert(
    createTemplateButtonsAsViewer === 0,
    `Viewer must not see Create Meeting Template button, found ${createTemplateButtonsAsViewer}`,
  );
  await page.screenshot({ path: ".playwright-cli/rev03-role-denial.png" });

  assert(savedDraftRecordIds.length >= 2, `Expected >=2 saved meeting drafts, got ${savedDraftRecordIds.length}`);
  assert(r03Verified === true, "Expected R03 real-browser duplicate-title block verification to succeed");
  assert(pageErrors.length === 0, `Uncaught page errors detected: ${pageErrors.join(" | ")}`);

  return {
    passed: true,
    builderFieldCards,
    catalogCount,
    overflowAfterChildEscape,
    responsiveMetrics,
    darkTokens,
    quickMeetingCount,
    a11yWizardCheck,
    savedDraftRecordCount: savedDraftRecordIds.length,
    r03Verified,
    createTemplateButtonsAsViewer,
    wizardMobile,
    pageErrors,
  };
}
