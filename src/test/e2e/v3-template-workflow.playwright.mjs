/**
 * Maintained Playwright CLI verification script for the Convay V3 Meeting Template
 * Builder, Template Selector, Add Step (41-option catalog), Dynamic Meeting Wizard,
 * stacked modal keyboard/scroll behavior, responsive breakpoints (320px..1920px + 200%
 * zoom reflow), and dark mode token rendering.
 *
 * MOCKED NETWORK EVIDENCE ONLY:
 * Intercepts Supabase RPC / Edge Function requests with deterministic mock responses
 * to verify rendered layout, executable assertions, responsive reflow, zero pageerrors,
 * and interactive flows via `playwright-cli run-code`.
 * Excluded from jsdom Vitest runs (`vitest.config.ts`).
 *
 * Run via:
 *   playwright-cli open http://localhost:3000/meetings/meeting-templates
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
          account_role: "super_admin",
          account_status: "active",
          employee_id: "EMP-001",
        },
      ]);
    }
    if (url.includes("/functions/v1/convay-access")) {
      return json({
        is_super_admin: true,
        effective_permissions: [
          "home_dashboard",
          "admin_templates",
          "mtg_view",
          "mtg_create",
          "mtg_update",
          "agd_view",
          "doc_view",
        ],
        user_role_ids: [],
        roles: [],
        permissions: [],
        user_assignments: [],
      });
    }
    if (url.includes("/rest/v1/rpc/convay_company_directory")) {
      return json({
        companies: [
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
              description: "Quarterly financial audit committee meeting template.",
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
        return json({
          template: {
            id: payload.template_id,
            tenant_id: payload.template_id === TPL_CORP_ID ? COMPANY_ID : null,
            template_key:
              payload.template_id === TPL_CORP_ID ? "ncc_audit_committee" : "board_classic",
            title:
              payload.template_id === TPL_CORP_ID
                ? "NCC Audit Committee Review"
                : "Board Meeting Classic",
            description: "Approved board meeting governance template.",
            source_template_id: null,
            revision: payload.revision || 2,
            current_revision: 2,
            published_revision: 2,
            published_at: "2026-11-29T09:00:00Z",
            state: "published",
            definition: {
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

  // 4. Real Dark Mode toggle via Topbar Appearance Settings + Builder & Add Step contrast check
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('[aria-label="Close modal"]').last().click();
  await page.getByRole("button", { name: /Discard/i }).click();
  await page.getByRole("heading", { name: "Create Meeting Template" }).waitFor({ state: "hidden", timeout: 5000 });
  const overflowAfterAllClosed = await page.evaluate(() => document.body.style.overflow);
  assert(
    overflowAfterAllClosed === "",
    `Expected body overflow to reset to '' after closing all modals, got '${overflowAfterAllClosed}'`,
  );

  await page.getByRole("button", { name: "Appearance settings" }).click();
  await page.getByRole("button", { name: /Dark Mode/i }).click();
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
  await page.getByRole("button", { name: /Discard/i }).click();
  await page.getByRole("heading", { name: "Create Meeting Template" }).waitFor({ state: "hidden" });

  // Restore Light theme (Indigo Blue) before All Meetings flow
  await page.getByRole("button", { name: "Appearance settings" }).click();
  await page.getByRole("button", { name: /Indigo Blue/i }).click();
  await page.waitForTimeout(150);

  // 5. All Meetings — Quick Meeting stays OFF, Error + Retry recovery in SelectMeetingTemplateModal, DynamicMeetingWizard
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

  await page.getByRole("button", { name: "Use template Board Meeting Classic" }).click();
  await page.getByRole("heading", { name: /Create Meeting — Board Meeting Classic/i }).waitFor({
    state: "visible",
    timeout: 15000,
  });
  await page.waitForTimeout(250);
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

  assert(pageErrors.length === 0, `Uncaught page errors detected: ${pageErrors.join(" | ")}`);

  return {
    passed: true,
    builderFieldCards,
    catalogCount,
    overflowAfterChildEscape,
    responsiveMetrics,
    darkTokens,
    quickMeetingCount,
    wizardMobile,
    pageErrors,
  };
}
