async (page) => {
  const SUPABASE_BASE = "https://cnrueblhgvdonplirlhv.supabase.co";
  const USER_ID = "00000000-0000-4000-8000-000000000001";
  const APPROVER_2_ID = "00000000-0000-4000-8000-000000000002";
  const CC_ID = "00000000-0000-4000-8000-000000000003";
  const COMPANY_ID = "11111111-1111-4111-8111-111111111111";

  const pageErrors = [];
  const consoleErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  await page.addInitScript((uid) => {
    localStorage.setItem(
      "convay.supabase.session.v1",
      JSON.stringify({
        accessToken: "mock-access-token",
        refreshToken: "mock-refresh-token",
        userId: uid,
        expiresAt: Date.now() + 3600 * 1000,
      }),
    );
  }, USER_ID);

  const roles = [
    { id: "role-dual", name: "Board Secretary (Dual)", status: "Active", permission_ids: ["home_dashboard", "agd_view", "agd_submit", "agd_review", "agd_approve", "doc_view"] },
    { id: "role-chk", name: "Board Approver", status: "Active", permission_ids: ["agd_view", "agd_review", "agd_approve", "doc_view"] },
    { id: "role-cc", name: "Legal Observer", status: "Active", permission_ids: ["agd_view", "doc_view"] },
  ];

  const studioDraftMeta = {
    business_version: 1,
    round_version: 1,
    approved_version: null,
    template_key: "modern_corporate",
    template_revision: 1,
    template_confirmed: false,
    subject: "",
    message: "",
    recipients_to: [
      { user_id: APPROVER_2_ID, name: "Tariq Approver", email: "tariq@convay.local", role: "Board Approver", kind: "to" },
    ],
    recipients_cc: [
      { user_id: CC_ID, name: "Selim Observer", email: "selim@convay.local", role: "Legal Observer", kind: "cc" },
    ],
    round_decisions: [],
    comments: [],
    timeline: [],
    snapshots: [],
  };

  const entityStore = {
    "bms.govbodies": [
      { record_id: "GB-1", revision: 1, payload: { id: "GB-1", body_id: "GB-1", body_name: "Audit Committee", name: "Audit Committee", status: "Active" } },
      { record_id: "GB-2", revision: 1, payload: { id: "GB-2", body_id: "GB-2", body_name: "Board of Directors", name: "Board of Directors", status: "Active" } },
    ],
    "bms.documents": [
      {
        record_id: "DOC-1",
        revision: 1,
        payload: {
          id: "DOC-1",
          doc_id: "DOC-1",
          doc_name: "FY26 Treasury Reserve Pack.pdf",
          doc_type: "Board Paper",
          file_name: "treasury-reserve-fy26.pdf",
          file_size: "1.4 MB",
          mime_type: "application/pdf",
          approval_status: "Approved",
          confidentiality: "Confidential",
          uploaded_by: "Shihab Admin",
          upload_date: "2026-12-07",
        },
      },
    ],
    "bms.docversions": [
      {
        record_id: "DVER-1",
        revision: 1,
        payload: { id: "DVER-1", document_id: "DOC-1", version_number: "1", created_at: "2026-12-07T07:00:00Z", created_by: "Shihab Admin", file_name: "treasury-reserve-fy26.pdf" },
      },
    ],
    "bms.agenda_doc_links": [
      {
        record_id: "ADL-1",
        revision: 1,
        payload: { id: "ADL-1", agenda_id: "AGD-S1-1", document_id: "DOC-1", document_version_id: "DVER-1", linked_at: "2026-12-07T07:45:00Z", linked_by: "Shihab Admin", is_primary: true, display_order: 1 },
      },
    ],
    "bms.agenda": [
      {
        record_id: "AGD-S1",
        revision: 2,
        updated_at: "2026-12-07T08:15:00Z",
        payload: {
          id: "AGD-S1",
          agenda_id: "AGD-S1",
          agenda_reference: "STRAT-Q4-01",
          agenda_title: "Q4 Strategic Governance & Treasury Agenda",
          committee: "Board of Directors",
          governance_body_id: "GB-2",
          meeting_type: "Board Meeting",
          agenda_category: "Governance",
          submitted_by: "Shihab Admin",
          created_by: USER_ID,
          owner_user_id: USER_ID,
          presenter_user_id: USER_ID,
          submitting_division: "Finance & Secretariat",
          purpose: "For Approval",
          priority: "High",
          confidentiality: "Internal",
          estimated_duration: "45 min",
          voting_required: "Yes",
          proposed_decision: "Adopt updated Q4 treasury risk thresholds",
          financial_impact: "$2.0M",
          preferred_meeting_date: "2026-12-20",
          background_summary: "Executive overview for directors ahead of Q4 capital allocation vote.",
          submission_date: "",
          approval_status: "Draft",
          agenda_level: 1,
          display_order: 1,
          description: "<p>Executive opening briefing outlining Q4 board governance priorities and committee updates.</p>",
          created_at: "2026-12-07T08:10:00Z",
          updated_at: "2026-12-07T08:15:00Z",
          agenda_studio: studioDraftMeta,
        },
      },
      {
        record_id: "AGD-S1-1",
        revision: 2,
        payload: {
          id: "AGD-S1-1",
          agenda_id: "AGD-S1-1",
          parent_agenda_id: "AGD-S1",
          agenda_title: "Opening Confirmation & Minutes of Last Meeting",
          committee: "Board of Directors",
          governance_body_id: "GB-2",
          meeting_type: "Board Meeting",
          agenda_category: "Governance",
          submitted_by: "Shihab Admin",
          created_by: USER_ID,
          owner_user_id: USER_ID,
          presenter_user_id: USER_ID,
          purpose: "For Discussion",
          priority: "Normal",
          confidentiality: "Internal",
          estimated_duration: "15 min",
          voting_required: "No",
          approval_status: "Draft",
          agenda_level: 2,
          display_order: 1,
          description: "<p>Confirm accurate record of Q3 board deliberations and matters arising.</p>",
          created_at: "2026-12-07T08:11:00Z",
          updated_at: "2026-12-07T08:15:00Z",
        },
      },
      {
        record_id: "AGD-S1-2",
        revision: 2,
        payload: {
          id: "AGD-S1-2",
          agenda_id: "AGD-S1-2",
          parent_agenda_id: "AGD-S1",
          agenda_title: "FY26 CapEx Reserve Reallocation",
          committee: "Board of Directors",
          governance_body_id: "GB-2",
          meeting_type: "Board Meeting",
          agenda_category: "Finance",
          submitted_by: "Shihab Admin",
          created_by: USER_ID,
          owner_user_id: USER_ID,
          presenter_user_id: USER_ID,
          purpose: "For Decision",
          priority: "High",
          confidentiality: "Internal",
          estimated_duration: "30 min",
          voting_required: "Yes",
          proposed_decision: "Approve $1.5M reallocation to cloud core infrastructure.",
          approval_status: "Draft",
          agenda_level: 2,
          display_order: 2,
          description: "<p>Review reallocation of $1.5M from operational contingency into cloud core infrastructure.</p>",
          created_at: "2026-12-07T08:12:00Z",
          updated_at: "2026-12-07T08:15:00Z",
        },
      },
    ],
  };

  await page.route(`${SUPABASE_BASE}/**`, async (route) => {
    const url = route.request().url();
    const method = route.request().method();
    const json = (data, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });

    if (url.includes("/functions/v1/convay-agenda-ai")) {
      return json({ message: "Not deployed" }, 404);
    }
    if (url.includes("/rest/v1/rpc/convay_agenda_studio")) {
      return json({ message: "Could not find the function public.convay_agenda_studio" }, 404);
    }
    if (url.includes("/rest/v1/user_profiles")) {
      return json([
        {
          user_id: USER_ID,
          username: "shihab",
          display_name: "Shihab Admin",
          email: "shihab@convay.local",
          account_role: "user",
          account_status: "active",
          employee_id: "EMP-001",
        },
      ]);
    }
    if (url.includes("/functions/v1/convay-access")) {
      return json({
        is_super_admin: false,
        company_admin_tenant_ids: [COMPANY_ID],
        effective_permissions: ["home_dashboard", "agd_view", "agd_submit", "agd_review", "agd_approve", "doc_view"],
        user_role_ids: ["role-dual"],
        roles,
        permissions: [],
        user_assignments: [
          { user_id: USER_ID, role_id: "role-dual", status: "Active" },
          { user_id: APPROVER_2_ID, role_id: "role-chk", status: "Active" },
          { user_id: CC_ID, role_id: "role-cc", status: "Active" },
        ],
      });
    }
    if (url.includes("/rest/v1/rpc/convay_member_directory")) {
      return json([
        { user_id: USER_ID, display_name: "Shihab Admin", email: "shihab@convay.local", user_type: "Internal Employee", role_ids: ["role-dual"], role_names: ["Board Secretary (Dual)"], account_status: "active" },
        { user_id: APPROVER_2_ID, display_name: "Tariq Approver", email: "tariq@convay.local", user_type: "Internal Employee", role_ids: ["role-chk"], role_names: ["Board Approver"], account_status: "active" },
        { user_id: CC_ID, display_name: "Selim Observer", email: "selim@convay.local", user_type: "Internal Employee", role_ids: ["role-cc"], role_names: ["Legal Observer"], account_status: "active" },
      ]);
    }
    if (url.includes("/rest/v1/rpc/convay_company_directory")) {
      return json({ companies: [{ id: COMPANY_ID, display_name: "Convay Financial Group", lifecycle_state: "active" }] });
    }
    if (url.includes("/rest/v1/convay_entity_records")) {
      const parsed = new URL(url);
      const eqEntity = parsed.searchParams.get("entity_key") || "";
      const entityKey = eqEntity.replace(/^eq\./, "");
      if (method === "GET") return json(entityStore[entityKey] || []);
      return json([]);
    }
    if (url.includes("/rest/v1/rpc/convay_apply_entity_batch") || url.includes("/rest/v1/rpc/convay_apply_agenda_batch")) {
      const body = route.request().postDataJSON?.() || {};
      const ops = Array.isArray(body.p_ops) ? body.p_ops : Array.isArray(body.p_operations) ? body.p_operations : Array.isArray(body.operations) ? body.operations : [];
      for (const op of ops) {
        if (op.entity_key === "bms.agenda" && op.action === "update" && op.record_id) {
          const row = entityStore["bms.agenda"].find((r) => r.record_id === op.record_id);
          if (row && op.payload) {
            row.payload = { ...row.payload, ...op.payload };
            row.revision = (row.revision || 1) + 1;
          }
        }
      }
      return json(1);
    }
    return json([]);
  });

  // 1. Desktop 1440x900 — Register & B01 Setup Modal
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("http://localhost:3000/agenda-documents/agenda-management", { waitUntil: "networkidle", timeout: 45000 });
  await page.getByRole("heading", { name: "Agenda Management" }).waitFor({ state: "visible", timeout: 20000 });
  await page.getByText("Q4 Strategic Governance & Treasury Agenda").first().waitFor({ state: "visible", timeout: 15000 });

  await page.getByRole("button", { name: /Create New Agenda/i }).click();
  await page.getByLabel(/Agenda Name/i).waitFor({ state: "visible", timeout: 10000 });
  await page.waitForTimeout(350);
  const setupCheck = await page.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]');
    const style = dialog ? getComputedStyle(dialog) : null;
    const footerButtons = dialog ? Array.from(dialog.querySelectorAll('.app-modal-footer button')).map((b) => b.textContent?.trim()) : [];
    const hasGovernanceAccordion = Boolean(dialog && dialog.textContent?.includes("Governance & Classification Details"));
    const overflow = document.documentElement.scrollWidth - window.innerWidth;
    return { footerButtons, hasGovernanceAccordion, overflow, opacity: style?.opacity, zIndex: style?.zIndex };
  });
  await page.screenshot({ path: ".playwright-cli/r2-setup-modal.png" });
  await page.getByRole("button", { name: "Cancel" }).click();

  // 2. Desktop 1440x900 — Open Draft into B02/B03/B04 3-Column Builder
  await page.getByRole("button", { name: "Open" }).first().click();
  await page.getByTestId("agenda-builder-header").waitFor({ state: "visible", timeout: 15000 });
  await page.waitForTimeout(400);

  const builderCheck = await page.evaluate(() => {
    const outline = document.querySelector('[data-testid="builder-column-outline"]')?.getBoundingClientRect();
    const composer = document.querySelector('[data-testid="builder-column-composer"]')?.getBoundingClientRect();
    const preview = document.querySelector('[data-testid="builder-column-preview"]')?.getBoundingClientRect();
    const header = document.querySelector('[data-testid="agenda-builder-header"]');
    const headerRect = header?.getBoundingClientRect();
    const headerButtons = header ? Array.from(header.querySelectorAll("button")).map((b) => b.textContent?.trim() || b.getAttribute("aria-label")) : [];
    const c05NoticeVisible = Boolean(document.querySelector('[data-testid="c05-staging-unavailable-notice"]'));
    const overflow = document.documentElement.scrollWidth - window.innerWidth;
    return {
      orderLeftToRight: Boolean(outline && composer && preview && outline.left < composer.left && composer.left < preview.left),
      outlineW: outline ? Math.round(outline.width) : 0,
      composerW: composer ? Math.round(composer.width) : 0,
      previewW: preview ? Math.round(preview.width) : 0,
      headerH: headerRect ? Math.round(headerRect.height) : 0,
      headerButtons,
      c05NoticeVisible,
      overflow,
    };
  });

  // 3. Click "Save and proceed to next" -> Templates Gallery -> Final Preview -> Send Prep
  await page.getByRole("button", { name: "Save and proceed to next" }).click();
  await page.getByTestId("agenda-template-gallery").waitFor({ state: "visible", timeout: 15000 });
  await page.waitForTimeout(300);

  // Continue from Template Gallery to Final Preview
  const templateHeaderPrimary = page.locator('[data-testid="agenda-template-gallery"] header button.app-btn--primary').first();
  await templateHeaderPrimary.click();
  await page.getByTestId("agenda-final-preview").waitFor({ state: "visible", timeout: 15000 });
  await page.waitForTimeout(350);
  const finalPreviewCheck = await page.evaluate(() => ({
    hasRootAnchor: Boolean(document.getElementById("agenda-section-AGD-S1")),
    hasChildAnchor: Boolean(document.getElementById("agenda-section-AGD-S1-1")),
    hasComposer: Boolean(document.querySelector('[data-testid="unified-bottom-composer"]')),
    overflow: document.documentElement.scrollWidth - window.innerWidth,
  }));
  await page.screenshot({ path: ".playwright-cli/r2-final-preview.png" });

  // Continue to Send Prep
  await page.getByRole("button", { name: "Continue to Send" }).click();
  await page.getByLabel(/Subject/i).waitFor({ state: "visible", timeout: 15000 });
  await page.waitForTimeout(350);
  const sendSubjectVal = await page.getByLabel(/Subject/i).inputValue();
  await page.screenshot({ path: ".playwright-cli/r2-send-prep.png" });

  // Navigate back to Builder & inspect Mobile 390x844
  await page.getByRole("button", { name: /Back/i }).first().click();
  await page.getByTestId("agenda-final-preview").waitFor({ state: "visible", timeout: 10000 });
  await page.getByRole("button", { name: /Back/i }).first().click();
  await page.getByTestId("agenda-template-gallery").waitFor({ state: "visible", timeout: 10000 });
  await page.getByRole("button", { name: /Back/i }).first().click();
  await page.getByTestId("agenda-builder-header").waitFor({ state: "visible", timeout: 10000 });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(350);
  const mobileCheck = await page.evaluate(() => {
    const header = document.querySelector('[data-testid="agenda-builder-header"]');
    const headerButtons = header ? Array.from(header.querySelectorAll("button")).map((b) => b.textContent?.trim() || b.getAttribute("aria-label")) : [];
    const tabs = Array.from(document.querySelectorAll('[role="tab"]')).map((t) => t.textContent?.trim());
    return {
      headerH: header ? Math.round(header.getBoundingClientRect().height) : 0,
      headerButtons,
      tabs,
      overflow390: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
  await page.screenshot({ path: ".playwright-cli/r2-builder-mobile.png" });

  await page.setViewportSize({ width: 320, height: 568 });
  await page.waitForTimeout(200);
  const overflow320 = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

  return JSON.stringify({
    pageErrors,
    consoleErrors,
    setupCheck,
    builderCheck,
    finalPreviewCheck,
    sendSubjectVal,
    mobileCheck,
    overflow320,
  }, null, 2);
}
