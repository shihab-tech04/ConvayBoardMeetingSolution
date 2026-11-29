/**
 * Maintained Playwright CLI verification script for the Convay V3 Meeting Template
 * Builder, Template Selector, Add Step (41-option catalog), and Dynamic Meeting Wizard.
 *
 * MOCKED NETWORK EVIDENCE ONLY:
 * Intercepts Supabase RPC / Edge Function requests with deterministic mock responses
 * to verify rendered layout, responsive reflow (Desktop 1440x900, Tablet 768x1024,
 * Mobile 390x844), zero pageerrors, and DOM metrics via `playwright-cli run-code`.
 * Excluded from jsdom Vitest runs (`vitest.config.ts`).
 * Run via: playwright-cli run-code "$(cat src/test/e2e/v3-template-workflow.playwright.mjs)"
 */
async (page) => {
  const SUPABASE_BASE = "https://cnrueblhgvdonplirlhv.supabase.co";
  const USER_ID = "00000000-0000-4000-8000-000000000001";
  const COMPANY_ID = "11111111-1111-4111-8111-111111111111";
  const TPL_GLOBAL_ID = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";
  const TPL_CORP_ID = "bbbbbbbb-bbbb-4bbb-8bbb-000000000002";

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
                  fields: [{ id: "meeting_title", label: "Meeting Title", type: "text", required: true }],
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
  await page.screenshot({ path: ".aistudio/artifacts/computer_use/v3-desktop-directory.png" });

  // Open V3 Builder and load 5-step starter
  await page.getByRole("button", { name: "Create Meeting Template" }).click();
  await page.getByRole("heading", { name: "Create Meeting Template" }).waitFor({ state: "visible" });
  await page.getByRole("button", { name: "Templates" }).click();
  await page.getByRole("button", { name: "Board Meeting (5-Step Classic)" }).click();
  await page.getByRole("button", { name: "Step 1: Details" }).waitFor({ state: "visible" });
  await page.screenshot({ path: ".aistudio/artifacts/computer_use/v3-desktop-builder.png" });

  const desktopMetrics = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    fieldCards: document.querySelectorAll(".tpl-builder__field-card").length,
  }));

  // 2. Desktop Add Step modal (verify 41 options rendered)
  await page.getByRole("button", { name: "Add Step" }).click();
  await page.getByRole("heading", { name: "Add Meeting Step" }).waitFor({ state: "visible" });
  await page.waitForTimeout(300);
  const catalogCount = await page.locator('[data-testid^="catalog-option-"]').count();
  await page.screenshot({ path: ".aistudio/artifacts/computer_use/v3-desktop-add-step.png" });
  await page.locator('[aria-label="Close modal"]').last().click();

  // 3. Tablet (768x1024) — V3 Builder responsive check
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.waitForTimeout(250);
  await page.screenshot({ path: ".aistudio/artifacts/computer_use/v3-tablet-builder.png" });
  const tabletMetrics = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));

  // 4. Mobile (390x844) — V3 Builder responsive check
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(250);
  await page.screenshot({ path: ".aistudio/artifacts/computer_use/v3-mobile-builder.png" });
  const mobileMetrics = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));

  // 5. Desktop (1440x900) — Template Selector + Dynamic Meeting Wizard launch
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("http://localhost:3000/meetings/all-meetings", {
    waitUntil: "networkidle",
    timeout: 45000,
  });
  const createMtgBtn = page.getByRole("button", { name: /Create Meeting/i }).first();
  await createMtgBtn.waitFor({ state: "visible", timeout: 15000 });
  await createMtgBtn.click();
  await page.getByRole("heading", { name: "Select Meeting Template" }).waitFor({ state: "visible", timeout: 15000 });
  await page.getByText("Board Meeting Classic").first().waitFor({ state: "visible", timeout: 15000 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: ".aistudio/artifacts/computer_use/v3-desktop-template-selector.png" });

  await page.getByRole("button", { name: "Use template Board Meeting Classic" }).click();
  await page.getByRole("heading", { name: /Create Meeting — Board Meeting Classic/i }).waitFor({
    state: "visible",
    timeout: 15000,
  });
  await page.waitForTimeout(300);
  await page.screenshot({ path: ".aistudio/artifacts/computer_use/v3-desktop-dynamic-wizard.png" });

  return {
    desktopMetrics,
    tabletMetrics,
    mobileMetrics,
    catalogCount,
    pageErrors,
  };
}
