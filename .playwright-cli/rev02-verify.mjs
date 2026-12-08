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
    if (msg.type() === "error") {
      const txt = msg.text();
      // Ignore expected 404 network error logs from intentional unprovisioned RPC/AI routes
      if (!txt.includes("404") && !txt.includes("Failed to load resource")) {
        consoleErrors.push(txt);
      }
    }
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
    {
      id: "role-dual",
      name: "Board Secretary (Dual)",
      status: "Active",
      permission_ids: ["home_dashboard", "agd_view", "agd_submit", "agd_review", "agd_approve", "doc_view"],
    },
    {
      id: "role-chk",
      name: "Board Approver",
      status: "Active",
      permission_ids: ["agd_view", "agd_review", "agd_approve", "doc_view"],
    },
    {
      id: "role-cc",
      name: "Legal Observer",
      status: "Active",
      permission_ids: ["agd_view", "doc_view"],
    },
  ];

  const studioDraftMeta = {
    business_version: 1,
    round_version: 1,
    approved_version: null,
    template_key: "classic_board",
    template_revision: 1,
    subject: "Q4 Strategic Governance & Treasury Agenda",
    message: "Please review ahead of Thursday board session.",
    recipients_to: [
      { user_id: USER_ID, name: "Shihab Admin", email: "shihab@convay.local", role: "Board Secretary (Dual)", kind: "to" },
      { user_id: APPROVER_2_ID, name: "Tariq Approver", email: "tariq@convay.local", role: "Board Approver", kind: "to" },
    ],
    recipients_cc: [
      { user_id: CC_ID, name: "Selim Observer", email: "selim@convay.local", role: "Legal Observer", kind: "cc" },
    ],
    round_decisions: [],
    comments: [],
    timeline: [],
    snapshots: [],
    staged_attachments: [],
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
        payload: {
          id: "DVER-1",
          document_id: "DOC-1",
          version_number: "1",
          created_at: "2026-12-07T07:00:00Z",
          created_by: "Shihab Admin",
          file_name: "treasury-reserve-fy26.pdf",
        },
      },
    ],
    "bms.agenda_doc_links": [],
    "bms.agenda": [
      {
        record_id: "AGD-S1",
        revision: 1,
        updated_at: "2026-12-07T08:15:00Z",
        payload: {
          id: "AGD-S1",
          agenda_id: "AGD-S1",
          agenda_reference: "STRAT-Q4-01",
          agenda_title: "Q4 Strategic Governance & Treasury Agenda",
          committee: "Board of Directors",
          meeting_type: "Board Meeting",
          agenda_category: "Governance",
          submitted_by: "Shihab Admin",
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
          submission_date: "2026-12-07",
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
        revision: 1,
        payload: {
          id: "AGD-S1-1",
          agenda_id: "AGD-S1-1",
          parent_agenda_id: "AGD-S1",
          agenda_title: "Opening Confirmation & Minutes of Last Meeting",
          committee: "Board of Directors",
          meeting_type: "Board Meeting",
          agenda_category: "Governance",
          submitted_by: "Shihab Admin",
          owner_user_id: USER_ID,
          purpose: "For Approval",
          priority: "Normal",
          confidentiality: "Internal",
          estimated_duration: "15 min",
          proposed_decision: "Approve minutes of the Q3 Board session",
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
        revision: 1,
        payload: {
          id: "AGD-S1-2",
          agenda_id: "AGD-S1-2",
          parent_agenda_id: "AGD-S1",
          agenda_title: "FY26 CapEx Reserve Reallocation",
          committee: "Board of Directors",
          meeting_type: "Board Meeting",
          agenda_category: "Finance",
          submitted_by: "Shihab Admin",
          owner_user_id: USER_ID,
          purpose: "For Decision",
          priority: "High",
          confidentiality: "Internal",
          estimated_duration: "30 min",
          proposed_decision: "Approve $1.5M CapEx reallocation to cloud core infrastructure",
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
      return json({ code: "PGRST202", message: "Could not find the function public.convay_agenda_studio" }, 404);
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
      return json(1);
    }
    return json([]);
  });

  const assert = (cond, msg) => {
    if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
  };

  // 1. Desktop 1440x900 Light Mode (EN) — Register & Setup Modal
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("http://localhost:3000/agenda-documents/agenda-management", { waitUntil: "networkidle", timeout: 45000 });
  await page.getByRole("heading", { name: "Agenda Management" }).waitFor({ state: "visible", timeout: 20000 });
  await page.getByText("Q4 Strategic Governance & Treasury Agenda").first().waitFor({ state: "visible", timeout: 15000 });

  const regOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert(regOverflow <= 1, `Register desktop overflow=${regOverflow}`);

  // Check Setup Modal minimal fields
  await page.getByRole("button", { name: /Create New Agenda/i }).click();
  const setupDialog = page.getByRole("dialog");
  await setupDialog.waitFor({ state: "visible", timeout: 10000 });
  const setupCheck = await setupDialog.evaluate((el) => {
    const text = el.textContent || "";
    const hasGovernance = /Governance\s*(&|and)\s*Metadata/i.test(text);
    const buttons = Array.from(el.querySelectorAll("button")).map((b) => (b.textContent || "").trim()).filter(Boolean);
    return { hasGovernance, buttons };
  });
  assert(!setupCheck.hasGovernance, "Setup modal must not include Governance & Metadata accordion");
  assert(setupCheck.buttons.includes("Cancel") && setupCheck.buttons.includes("Continue"), `Setup modal buttons=${JSON.stringify(setupCheck.buttons)}`);
  await setupDialog.getByRole("button", { name: "Cancel" }).click();
  await setupDialog.waitFor({ state: "hidden", timeout: 5000 });

  // 2. Open Draft 3-Column Builder (Desktop 1440x900)
  await page.getByRole("button", { name: "Open" }).first().click();
  await page.getByText("Agenda Outline", { exact: true }).waitFor({ state: "visible", timeout: 15000 });
  await page.waitForTimeout(300);

  const builderAudit = await page.evaluate(() => {
    const docOverflow = document.documentElement.scrollWidth - window.innerWidth;
    const titleEl = document.querySelector('[data-testid="builder-header-title"]');
    const titleTag = titleEl ? titleEl.tagName : null;
    const titleInButton = titleEl ? Boolean(titleEl.closest("button")) : null;
    const titleText = titleEl ? (titleEl.textContent || "").trim() : "";

    // Check 3 columns left-to-right geometry
    const outlineHeading = Array.from(document.querySelectorAll("h2, h3, span, div")).find((el) => el.textContent?.trim() === "Agenda Outline");
    const previewEl = document.querySelector('[data-preview-item-id="AGD-S1-1"]');
    const composerTab = document.querySelector('[role="tab"]');
    const outlineRect = outlineHeading ? outlineHeading.getBoundingClientRect() : null;
    const composerRect = composerTab ? composerTab.getBoundingClientRect() : null;
    const previewRect = previewEl ? previewEl.getBoundingClientRect() : null;

    return {
      docOverflow,
      titleTag,
      titleInButton,
      titleText,
      colOrderOk: Boolean(outlineRect && composerRect && previewRect && outlineRect.left < composerRect.left && composerRect.left < previewRect.left),
      colLefts: {
        outline: outlineRect ? Math.round(outlineRect.left) : -1,
        composer: composerRect ? Math.round(composerRect.left) : -1,
        preview: previewRect ? Math.round(previewRect.left) : -1,
      },
    };
  });

  assert(builderAudit.docOverflow <= 1, `Builder desktop overflow=${builderAudit.docOverflow}`);
  assert(builderAudit.titleTag === "H1", `R2-08: builder-header-title tag must be H1, got ${builderAudit.titleTag}`);
  assert(builderAudit.titleInButton === false, "R2-08: builder-header-title must not be inside a button");
  assert(builderAudit.colOrderOk, `3-column geometry broken: ${JSON.stringify(builderAudit.colLefts)}`);

  const hasSaveDraft = await page.getByRole("button", { name: "Save draft" }).isVisible();
  const hasSaveProceed = await page.getByRole("button", { name: "Save and proceed to next" }).isVisible();
  assert(hasSaveDraft && hasSaveProceed, `Missing builder CTAs: saveDraft=${hasSaveDraft}, saveProceed=${hasSaveProceed}`);

  // Screenshot 1: Desktop Builder Light EN
  await page.screenshot({ path: ".playwright-cli/rev02-r7-desktop-builder.png" });

  // Verify C05 Upload fail-closed (never opens DocumentComposerModal)
  await page.getByRole("button", { name: /^Attach$/i }).first().click();
  await page.getByTestId("attach-upload-new-document").click();
  await page.getByTestId("c05-staging-unavailable-notice").waitFor({ state: "visible", timeout: 10000 });
  const c05Text = await page.getByTestId("c05-staging-unavailable-notice").textContent();
  assert(Boolean(c05Text && c05Text.length > 20), "C05 fail-closed notice empty");
  const hasLegacyUploadModal = await page.evaluate(() => Boolean(document.querySelector('[data-testid="document-composer-modal"]')) || (document.body.textContent || "").includes("Document Library Upload"));
  assert(!hasLegacyUploadModal, "C05 unavailable must NOT open DocumentComposerModal");
  await page.getByRole("button", { name: "Dismiss staging notice" }).click();
  await page.waitForTimeout(150);

  // 3. Templates Gallery & C06 Fail-Closed Confirmation
  await page.getByRole("button", { name: "Save and proceed to next" }).click();
  await page.locator("[data-template-card]").first().waitFor({ state: "visible", timeout: 15000 });
  const templateCardCount = await page.locator("[data-template-card]").count();
  assert(templateCardCount === 4, `Expected 4 template cards, got ${templateCardCount}`);

  // Select second template locally, click Continue -> must fail closed via C06 error banner
  await page.locator('[data-template-card="modern_corporate"]').click();
  await page.getByRole("button", { name: /^Continue$/i }).click();
  await page.getByTestId("template-gallery-error").waitFor({ state: "visible", timeout: 10000 });
  const c06ErrorText = await page.getByTestId("template-gallery-error").textContent();
  assert(Boolean(c06ErrorText && /template|confirmation|backend|unavailable/i.test(c06ErrorText)), `Unexpected C06 error text: ${c06ErrorText}`);

  // Screenshot 2: Desktop Templates Gallery with C06 Fail-Closed Banner
  await page.screenshot({ path: ".playwright-cli/rev02-r7-desktop-templates-c06.png" });

  // Return to Builder
  await page.getByRole("button", { name: /^Back$/i }).click();
  await page.getByText("Agenda Outline", { exact: true }).waitFor({ state: "visible", timeout: 10000 });

  // 4. Switch to Dark Mode + Bangla (bn) via gov_ui_settings and reopen Builder
  await page.evaluate(() => {
    localStorage.setItem(
      "gov_ui_settings",
      JSON.stringify({
        themeId: "dark-mode",
        fontId: "inter",
        fontSizeId: "standard",
        assessmentYear: "2024-25",
        language: "bn",
      }),
    );
  });
  await page.goto("http://localhost:3000/agenda-documents/agenda-management", { waitUntil: "networkidle", timeout: 45000 });
  await page.locator(".card-table__action-btn").first().waitFor({ state: "visible", timeout: 20000 });
  await page.locator(".card-table__action-btn").first().click();
  await page.getByText("এজেন্ডা কাঠামো", { exact: true }).waitFor({ state: "visible", timeout: 15000 });
  await page.waitForTimeout(300);

  const bnAudit = await page.evaluate(() => {
    const docOverflow = document.documentElement.scrollWidth - window.innerWidth;
    const bodyText = document.body.textContent || "";
    return {
      docOverflow,
      hasBnOutline: bodyText.includes("এজেন্ডা কাঠামো"),
      hasBnSaved: bodyText.includes("সংরক্ষিত"),
    };
  });
  assert(bnAudit.docOverflow <= 1, `Dark BN desktop overflow=${bnAudit.docOverflow}`);
  assert(bnAudit.hasBnOutline, "Bangla outline title 'এজেন্ডা কাঠামো' missing");
  assert(bnAudit.hasBnSaved, "Bangla localized save status 'সংরক্ষিত' missing");

  // Screenshot 3: Dark Mode + Bangla Builder
  await page.screenshot({ path: ".playwright-cli/rev02-r7-dark-bn-builder.png" });

  // Restore EN + Light before responsive narrowing
  await page.evaluate(() => {
    localStorage.setItem(
      "gov_ui_settings",
      JSON.stringify({
        themeId: "gov-blue",
        fontId: "inter",
        fontSizeId: "standard",
        assessmentYear: "2024-25",
        language: "en",
      }),
    );
  });
  await page.goto("http://localhost:3000/agenda-documents/agenda-management", { waitUntil: "networkidle", timeout: 45000 });
  await page.locator(".card-table__action-btn").first().waitFor({ state: "visible", timeout: 20000 });
  await page.locator(".card-table__action-btn").first().click();
  await page.getByText("Agenda Outline", { exact: true }).waitFor({ state: "visible", timeout: 15000 });

  // 5. Sequential Responsive Narrowing: 1024 -> 768 -> 390 -> 320
  const responsive = {};
  for (const [w, h] of [
    [1024, 768],
    [768, 900],
    [390, 844],
    [320, 667],
  ]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(250);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    responsive[`${w}x${h}`] = { overflow };
    assert(overflow <= 1, `Responsive overflow at ${w}x${h}: ${overflow}`);

    if (w === 390) {
      const mobileChecks = await page.evaluate(() => {
        const text = document.body.textContent || "";
        return {
          hasOutlineTab: text.includes("Outline"),
          hasWritingTab: text.includes("Writing & AI"),
          hasPreviewTab: text.includes("Preview"),
          hasShortNext: Array.from(document.querySelectorAll("button")).some((b) => (b.textContent || "").trim() === "Next"),
        };
      });
      responsive["390x844"].mobileChecks = mobileChecks;
      assert(mobileChecks.hasOutlineTab && mobileChecks.hasWritingTab && mobileChecks.hasPreviewTab, `Missing mobile builder tabs: ${JSON.stringify(mobileChecks)}`);
      // Screenshot 4: Mobile 390x844 Builder
      await page.screenshot({ path: ".playwright-cli/rev02-r7-mobile-390.png" });
    }
  }

  assert(pageErrors.length === 0, `Page errors detected: ${JSON.stringify(pageErrors)}`);
  assert(consoleErrors.length === 0, `Unexpected console errors: ${JSON.stringify(consoleErrors)}`);

  return JSON.stringify({
    status: "ALL_LIVE_CHECKS_PASSED",
    pageErrors,
    consoleErrors,
    regOverflow,
    setupCheck,
    builderAudit,
    templateCardCount,
    c06ErrorText,
    bnAudit,
    responsive,
    screenshots: [
      ".playwright-cli/rev02-r7-desktop-builder.png",
      ".playwright-cli/rev02-r7-desktop-templates-c06.png",
      ".playwright-cli/rev02-r7-dark-bn-builder.png",
      ".playwright-cli/rev02-r7-mobile-390.png",
    ],
  });
}
