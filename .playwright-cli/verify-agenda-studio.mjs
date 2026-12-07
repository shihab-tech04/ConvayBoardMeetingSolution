async (page) => {
  const SUPABASE_BASE = "https://cnrueblhgvdonplirlhv.supabase.co";
  const USER_ID = "00000000-0000-4000-8000-000000000001";
  const APPROVER_2_ID = "00000000-0000-4000-8000-000000000002";
  const CC_ID = "00000000-0000-4000-8000-000000000003";
  const COMPANY_ID = "11111111-1111-4111-8111-111111111111";

  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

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
  };

  const studioPendingMeta = {
    business_version: 1,
    round_version: 1,
    approved_version: null,
    template_key: "classic_board",
    template_revision: 1,
    subject: "FY26 Capital Reserve & Audit Charter (v1)",
    message: "Submitted for parallel unanimous sign-off.",
    recipients_to: [
      { user_id: APPROVER_2_ID, name: "Tariq Approver", email: "tariq@convay.local", role: "Board Approver", kind: "to" },
      { user_id: USER_ID, name: "Shihab Admin", email: "shihab@convay.local", role: "Board Secretary (Dual)", kind: "to" },
    ],
    recipients_cc: [
      { user_id: CC_ID, name: "Selim Observer", email: "selim@convay.local", role: "Legal Observer", kind: "cc" },
    ],
    round_decisions: [
      { user_id: APPROVER_2_ID, name: "Tariq Approver", email: "tariq@convay.local", role: "Board Approver", round_version: 1, decision: "approved", decided_at: "2026-12-07T08:00:00Z", note: "Approved FY26 numbers" },
      { user_id: USER_ID, name: "Shihab Admin", email: "shihab@convay.local", role: "Board Secretary (Dual)", round_version: 1, decision: "pending" },
    ],
    comments: [
      {
        id: "CMT-1",
        version_number: 1,
        round_version: 1,
        item_id: "AGD-S2-1",
        item_title: "Liquidity Covenant Schedule",
        author_id: CC_ID,
        author_name: "Selim Observer",
        author_role: "Legal Observer",
        body: "Legal wording verified in Annex B.",
        created_at: "2026-12-07T08:05:00Z",
      },
    ],
    timeline: [
      {
        id: "TL-1",
        version_number: 1,
        actor_id: APPROVER_2_ID,
        actor_name: "Tariq Approver",
        actor_role: "Board Approver",
        actor_capacity: "approver",
        action: "approved",
        status_from: "Pending Approval",
        status_to: "Partially Approved",
        progress_label: "1/2",
        note: "Approved FY26 numbers",
        server_time: "2026-12-07T08:00:00Z",
      },
    ],
    snapshots: [
      {
        version_number: 1,
        version_label: "v1",
        template_key: "classic_board",
        template_revision: 1,
        frozen_at: "2026-12-07T07:50:00Z",
        frozen_by: "Tariq Approver",
        approval_status: "Partially Approved",
        subject: "FY26 Capital Reserve & Audit Charter (v1)",
        message: "Submitted for parallel unanimous sign-off.",
        recipients_to: [
          { user_id: APPROVER_2_ID, name: "Tariq Approver", email: "tariq@convay.local", role: "Board Approver", kind: "to" },
          { user_id: USER_ID, name: "Shihab Admin", email: "shihab@convay.local", role: "Board Secretary (Dual)", kind: "to" },
        ],
        recipients_cc: [
          { user_id: CC_ID, name: "Selim Observer", email: "selim@convay.local", role: "Legal Observer", kind: "cc" },
        ],
        decisions: [],
        root: {
          id: "AGD-S2",
          agenda_id: "AGD-S2",
          agenda_title: "FY26 Capital Reserve & Audit Charter",
          agenda_reference: "CAP-FY26",
          committee: "Audit Committee",
          meeting_type: "Board Meeting",
          agenda_category: "Finance",
          submitted_by: "Tariq Approver",
          owner_user_id: APPROVER_2_ID,
          submitting_division: "Treasury",
          purpose: "For Approval",
          priority: "High",
          confidentiality: "Confidential",
          estimated_duration: "45 min",
          voting_required: "Yes",
          proposed_decision: "Approve reserve buffer increase to 12.5%",
          financial_impact: "$3.2M",
          approval_status: "Partially Approved",
          description: "<p>Frozen v1 board governance paper ready for parallel unanimous review.</p>",
          created_at: "2026-12-07T07:30:00Z",
          updated_at: "2026-12-07T08:00:00Z",
        },
        items: [
          {
            id: "AGD-S2-1",
            agenda_id: "AGD-S2-1",
            parent_agenda_id: "AGD-S2",
            agenda_title: "Liquidity Covenant Schedule",
            agenda_level: 2,
            display_order: 1,
            purpose: "For Review",
            estimated_duration: "20 min",
            description: "<p>Covenant coverage ratios remain above regulatory threshold across all quarters.</p>",
          },
        ],
        attachment_links: [
          {
            id: "ADL-1",
            agenda_id: "AGD-S2-1",
            document_id: "DOC-1",
            document_version_id: "DVER-1",
            linked_at: "2026-12-07T07:45:00Z",
            linked_by: "Tariq Approver",
            is_primary: true,
            display_order: 1,
          },
        ],
      },
    ],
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
        payload: { id: "ADL-1", agenda_id: "AGD-S2-1", document_id: "DOC-1", document_version_id: "DVER-1", linked_at: "2026-12-07T07:45:00Z", linked_by: "Tariq Approver", is_primary: true, display_order: 1 },
      },
    ],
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
          approval_status: "Draft",
          agenda_level: 2,
          display_order: 2,
          description: "<p>Review reallocation of $1.5M from operational contingency into cloud core infrastructure.</p>",
          created_at: "2026-12-07T08:12:00Z",
          updated_at: "2026-12-07T08:15:00Z",
        },
      },
      {
        record_id: "AGD-S2",
        revision: 2,
        updated_at: "2026-12-07T08:00:00Z",
        payload: {
          id: "AGD-S2",
          agenda_id: "AGD-S2",
          agenda_reference: "CAP-FY26",
          agenda_title: "FY26 Capital Reserve & Audit Charter",
          committee: "Audit Committee",
          meeting_type: "Board Meeting",
          agenda_category: "Finance",
          submitted_by: "Tariq Approver",
          owner_user_id: APPROVER_2_ID,
          submitting_division: "Treasury",
          purpose: "For Approval",
          priority: "High",
          confidentiality: "Confidential",
          estimated_duration: "45 min",
          voting_required: "Yes",
          proposed_decision: "Approve reserve buffer increase to 12.5%",
          financial_impact: "$3.2M",
          submission_date: "2026-12-07",
          approval_status: "Partially Approved",
          agenda_level: 1,
          display_order: 2,
          description: "<p>Frozen v1 board governance paper ready for parallel unanimous review.</p>",
          created_at: "2026-12-07T07:30:00Z",
          updated_at: "2026-12-07T08:00:00Z",
          agenda_studio: studioPendingMeta,
        },
      },
      {
        record_id: "AGD-S2-1",
        revision: 2,
        payload: {
          id: "AGD-S2-1",
          agenda_id: "AGD-S2-1",
          parent_agenda_id: "AGD-S2",
          agenda_title: "Liquidity Covenant Schedule",
          purpose: "For Review",
          estimated_duration: "20 min",
          approval_status: "Partially Approved",
          agenda_level: 2,
          display_order: 1,
          description: "<p>Covenant coverage ratios remain above regulatory threshold across all quarters.</p>",
          created_at: "2026-12-07T07:35:00Z",
          updated_at: "2026-12-07T08:00:00Z",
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
    if (url.includes("/rest/v1/rpc/convay_apply_entity_batch")) {
      return json(1);
    }
    return json([]);
  });

  // 1. Desktop 1440x900 Light Mode — Register
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("http://localhost:3000/agenda-documents/agenda-management", { waitUntil: "networkidle", timeout: 45000 });
  await page.getByRole("heading", { name: "Agenda Management" }).waitFor({ state: "visible", timeout: 20000 });
  await page.getByText("Q4 Strategic Governance & Treasury Agenda").first().waitFor({ state: "visible", timeout: 15000 });
  const regMetrics = await page.evaluate(() => {
    const docOverflow = document.documentElement.scrollWidth - window.innerWidth;
    const wrapper = document.querySelector(".card-table__wrapper");
    const wrapperOverflow = wrapper ? wrapper.scrollWidth - wrapper.clientWidth : -1;
    const openBtn = document.querySelector(".card-table__action-btn");
    const openRect = openBtn ? openBtn.getBoundingClientRect() : null;
    const moreBtn = document.querySelector('button[aria-label^="More actions for"]');
    const moreRect = moreBtn ? moreBtn.getBoundingClientRect() : null;
    return {
      docOverflow,
      wrapperOverflow,
      openVisibleInViewport: Boolean(openRect && openRect.right <= window.innerWidth && openRect.width > 0),
      moreVisibleInViewport: Boolean(moreRect && moreRect.right <= window.innerWidth && moreRect.width > 0),
    };
  });
  await page.screenshot({ path: ".playwright-cli/r2-register-desktop.png" });

  // 2. Desktop 1440x900 Light Mode — Open Draft 3-Column Builder
  const openBtns = page.getByRole("button", { name: "Open" });
  await openBtns.first().click();
  await page.getByText("Agenda Outline", { exact: true }).waitFor({ state: "visible", timeout: 15000 });
  await page.getByRole("tab", { name: "Ask AI" }).click();
  await page.waitForTimeout(300);
  const builderMetrics = await page.evaluate(() => {
    const docOverflow = document.documentElement.scrollWidth - window.innerWidth;
    const firstItem = document.querySelector('[data-preview-item-id="AGD-S1-1"]');
    const rect = firstItem ? firstItem.getBoundingClientRect() : null;
    return {
      docOverflow,
      firstItemTop: rect ? Math.round(rect.top) : -1,
      firstItemAboveFold: Boolean(rect && rect.top < window.innerHeight),
    };
  });
  const templatesAndSendVisible = await page.getByRole("button", { name: "Templates & Send" }).isVisible();
  const standaloneSendCount = await page.getByRole("button", { name: /^Send$/ }).count();
  await page.screenshot({ path: ".playwright-cli/r2-builder-desktop.png" });

  // 3. Toggle Dark Mode + Switch to বাংলা inside Builder (and close Appearance popover cleanly)
  await page.getByRole("button", { name: "Switch language to Bengali" }).click();
  await page.getByRole("button", { name: "Appearance settings" }).click();
  await page.getByRole("button", { name: /Dark Mode/i }).first().click();
  const closeAppearnce = page.getByRole("button", { name: "Close appearance panel" });
  if (await closeAppearnce.isVisible()) await closeAppearnce.click();
  await page.waitForTimeout(250);
  const bnOutlineVisible = await page.getByText("এজেন্ডা কাঠামো", { exact: true }).isVisible().catch(() => false);
  const bnHintVisible = await page.getByText("এজেন্ডার লেখায় যুক্ত করার আগে অনুমোদন প্রয়োজন।").isVisible().catch(() => false);
  await page.screenshot({ path: ".playwright-cli/r2-dark-bn-desktop.png" });

  // Switch back to EN & Light ("Convay Blue"), then check 1024x768 tablet + 390x844 Mobile Review
  await page.getByRole("button", { name: "Switch language to English" }).click();
  await page.getByRole("button", { name: "Appearance settings" }).click();
  await page.getByRole("button", { name: /Convay Blue/i }).first().click();
  if (await closeAppearnce.isVisible()) await closeAppearnce.click();
  await page.getByRole("button", { name: "Register" }).click();
  await page.getByRole("heading", { name: "Agenda Management" }).waitFor({ state: "visible", timeout: 10000 });

  await page.setViewportSize({ width: 1024, height: 768 });
  await page.waitForTimeout(200);
  const tabletOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("tab", { name: /Pending my approval/i }).click();
  const mobileCard = page.locator("text=FY26 Capital Reserve & Audit Charter >> visible=true").first();
  await mobileCard.waitFor({ state: "visible", timeout: 10000 });
  await mobileCard.click();
  await page.locator('button:has-text("Open"):visible').first().click();
  await page.getByTestId("agenda-review-workspace").waitFor({ state: "visible", timeout: 15000 });
  const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  await page.screenshot({ path: ".playwright-cli/r2-review-mobile.png" });

  return JSON.stringify({
    pageErrors,
    regMetrics,
    builderMetrics,
    tabletOverflow,
    mobileOverflow,
    templatesAndSendVisible,
    standaloneSendCount,
    bnOutlineVisible,
    bnHintVisible,
  });
}
