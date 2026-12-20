export type AgendaUiLocale = "en" | "bn";

export const AGENDA_STUDIO_COPY: Record<
  AgendaUiLocale,
  {
    pageTitle: string;
    pageSubtitle: string;
    createAgenda: string;
    register: {
      colAgenda: string;
      colMaker: string;
      colVersion: string;
      colApprovals: string;
      colNextAction: string;
      colStatus: string;
      colUpdated: string;
      openAction: string;
      searchPlaceholder: string;
    };
    tabs: {
      all: string;
      mine: string;
      pendingMyApproval: string;
      ccShared: string;
      temp: string;
      archived: string;
    };
    setup: {
      heading: string;
      subheading: string;
      agendaName: string;
      approversTo: string;
      approversPlaceholder: string;
      ccOptional: string;
      ccPlaceholder: string;
      unanimousRule: string;
      governanceDetailsToggle: string;
      backToRegister: string;
      continueToBuilder: string;
      saveDraft: string;
      cancel: string;
    };
    builder: {
      outlineTitle: string;
      addItem: string;
      addChild: string;
      previewTitle: string;
      focusMode: string;
      exitFocusMode: string;
      saveDraft: string;
      saveAndProceed: string;
      saveAndProceedShort: string;
      templatesAndSend: string;
      writeMode: string;
      askAiMode: string;
      saveDescription: string;
      unsavedChanges: string;
      savedState: string;
      savingState: string;
      saveFailedState: string;
      sendAction: string;
      askPlaceholder: string;
      writePlaceholder: string;
      applySuggestion: string;
      insertSuggestion: string;
      discardSuggestion: string;
      copySuggestion: string;
      regenerateSuggestion: string;
      undoEdit: string;
      tabOutline: string;
      tabWritingAi: string;
      tabPreview: string;
      collapseOutline: string;
      expandOutline: string;
      collapsePreview: string;
      expandPreview: string;
      editRecipients: string;
      privateUploadUnavailableTitle: string;
      privateUploadUnavailableBody: string;
      purposeRequired: string;
      selectedItemTitleAria: string;
      resizeOutline: string;
      resizePreview: string;
      zoomOutAria: string;
      zoomInAria: string;
      zoomFitLabel: string;
      uploadingPct: string;
      filePrivacyNotice: string;
      selectFileAction: string;
      removeItemConfirmMessage: string;
      unlinkDocConfirmMessage: string;
    };
    governance: {
      badge: string;
      heading: string;
      subheading: string;
      rootSectionTitle: string;
      itemSectionTitle: string;
      itemSelectorLabel: string;
      backToPrepare: string;
      saveAndProceed: string;
      saveRootDetails: string;
      saveItemDetails: string;
      editInGovernanceStage: string;
      eligibilityNotice: string;
    };
    templates: {
      heading: string;
      subheading: string;
      backToBuilder: string;
      continueToPreview: string;
      continueToSend: string;
      items: Record<
        "classic_board" | "modern_corporate" | "formal_governance" | "compact_agenda",
        { title: string; summary: string }
      >;
    };
    finalPreview: {
      heading: string;
      subheading: string;
      backToTemplates: string;
      continueToSend: string;
      recipientsSummaryLabel: string;
    };
    send: {
      heading: string;
      backToFinalPreview: string;
      toLabel: string;
      ccLabel: string;
      subjectLabel: string;
      messageLabel: string;
      messagePlaceholder: string;
      unanimousNotice: string;
      approvalRecordingNotice: string;
      soleSelfApproveNotice: string;
      partialSelfApproveNotice: string;
      saveDraft: string;
      sendForApproval: string;
      sendAndApproveOwn: string;
      sendAndApprovePart: string;
      editRecipientsSetup: string;
      noApproversSelected: string;
      none: string;
      youSuffix: string;
      ineligibleApproversPrefix: string;
      ineligibleApproversSuffix: string;
      selfApprovalPartialFailure: string;
      retryRecordingApproval: string;
      versionSnapshotPreview: string;
    };
    dirtyClose: {
      title: string;
      message: string;
      saveAndClose: string;
      discardChanges: string;
      cancel: string;
    };
    review: {
      agendaTab: string;
      commentsTab: string;
      versionsTab: string;
      timelineTab: string;
      approve: string;
      requestRevision: string;
      reject: string;
      ccReadOnlyNotice: string;
      createNewVersion: string;
      reopenAgenda: string;
      archiveAgenda: string;
      restoreAgenda: string;
      loadingHistoricalSnapshot: string;
      historicalSnapshotReadFailed: string;
    };
    messages: {
      newDraft: string;
      draftSaved: string;
      draftSavedRemainsDraft: string;
      descriptionSaved: string;
      saveConflictOrStale: string;
      saveUnknownCommit: string;
      serverReadbackUnavailable: string;
      studioWriteUnavailable: string;
      createUnavailableNotice: string;
      templateConfirmUnavailableC06: string;
      templateConfirmDrift: string;
      phase1SubmitGuardedC07: string;
      phase1DecisionGuardedC08: string;
      privateUploadUnavailable: string;
      privateUploadSuccess: string;
      privateUploadCancelled: string;
      privateUploadNoPinConfirmed: string;
      libraryPinRequired: string;
      libraryVersionMissingForPreview: string;
      libraryDuplicatePin: string;
      libraryAttached: string;
      libraryUnlinked: string;
      libraryAmbiguousUnlink: string;
      stagedUnlinked: string;
      savePendingUnknownReconcile: string;
      signedUrlPolicyBlocked: string;
      unsavedChangesTitle: string;
      unsavedSetupMessage: string;
      unsavedBuilderMessage: string;
      unsavedCoverMessage: string;
      c10LifecycleUnavailable: string;
      c10ActiveRoundBlocked: string;
      c10BoundArchiveBlocked: string;
      c10AlreadyOpenDraft: string;
      c10UnauthorizedLifecycle: string;
      c10ReopenVerifyFailed: string;
      c10ArchiveVerifyFailed: string;
      c10RestoreVerifyFailed: string;
      c10ReopenedSuccess: string;
      c10ArchivedSuccess: string;
      c10RestoredSuccess: string;
      c14NotificationBlocked: string;
      c16PromoteToStudio: string;
      c16PromotedSuccess: string;
      c16AlreadyPromoted: string;
    };
  }
> = {
  en: {
    pageTitle: "Agenda Management",
    pageSubtitle: "Build, review, approve, and manage versioned board agendas and supporting papers.",
    createAgenda: "Create New Agenda",
    register: {
      colAgenda: "Parent Agenda",
      colMaker: "Maker",
      colVersion: "Version",
      colApprovals: "Approvals",
      colNextAction: "Next Action",
      colStatus: "Status",
      colUpdated: "Last Updated",
      openAction: "Open",
      searchPlaceholder: "Search agendas…",
    },
    tabs: {
      all: "All agendas",
      mine: "My agendas",
      pendingMyApproval: "Pending my approval",
      ccShared: "CC / shared",
      temp: "Temporary agendas",
      archived: "Archived",
    },
    setup: {
      heading: "New Agenda Setup",
      subheading: "Set the agenda name, required To approvers, and optional CC recipients.",
      agendaName: "Agenda Name",
      approversTo: "Approvers (To)",
      approversPlaceholder: "Search active eligible approvers…",
      ccOptional: "CC Recipients (Optional — view & comment only)",
      ccPlaceholder: "Search active users to copy…",
      unanimousRule: "Unanimous approval rule: every selected To approver must approve this version individually. Any single rejection or revision request closes the round.",
      governanceDetailsToggle: "Governance & Classification Details",
      backToRegister: "Back to Register",
      continueToBuilder: "Continue",
      saveDraft: "Save draft",
      cancel: "Cancel",
    },
    builder: {
      outlineTitle: "Agenda Outline",
      addItem: "Add Agenda Item",
      addChild: "Add Child Item",
      previewTitle: "Live Document Preview",
      focusMode: "Focus mode",
      exitFocusMode: "Exit focus",
      saveDraft: "Save draft",
      saveAndProceed: "Save and proceed to next",
      saveAndProceedShort: "Next",
      templatesAndSend: "Save and proceed to next",
      writeMode: "Write",
      askAiMode: "Ask AI",
      saveDescription: "Save Description",
      unsavedChanges: "Unsaved",
      savedState: "Saved",
      savingState: "Saving…",
      saveFailedState: "Save failed",
      sendAction: "Send",
      askPlaceholder: "Ask AI to draft, refine, translate, or explain this agenda item…",
      writePlaceholder: "Write the description for this item directly in the unified composer…",
      applySuggestion: "Apply",
      insertSuggestion: "Insert",
      discardSuggestion: "Discard",
      copySuggestion: "Copy",
      regenerateSuggestion: "Regenerate",
      undoEdit: "Undo",
      tabOutline: "Outline",
      tabWritingAi: "Writing & AI",
      tabPreview: "Preview",
      collapseOutline: "Collapse outline panel",
      expandOutline: "Expand outline panel",
      collapsePreview: "Collapse preview panel",
      expandPreview: "Expand preview panel",
      editRecipients: "Edit Recipients",
      privateUploadUnavailableTitle: "Private agenda upload staging unavailable",
      privateUploadUnavailableBody:
        "Fresh agenda attachments stay private until final approval and require backend staging service (C05), which is not deployed on this environment yet. You can still link an authorized Document Library version.",
      purposeRequired: "Purpose is required.",
      selectedItemTitleAria: "Selected item title",
      resizeOutline: "Resize outline panel",
      resizePreview: "Resize preview panel",
      zoomOutAria: "Zoom out preview",
      zoomInAria: "Zoom in preview",
      zoomFitLabel: "Fit",
      uploadingPct: "Uploading to private draft storage…",
      filePrivacyNotice: "Files remain private to the maker until this agenda reaches final approval.",
      selectFileAction: "Select File to Upload",
      removeItemConfirmMessage: "Remove this agenda item and any child items under it?",
      unlinkDocConfirmMessage: "Remove this document link from the agenda item?",
    },
    governance: {
      badge: "Governance Details",
      heading: "Complete Governance & Classification Details",
      subheading: "Review root agenda details first, then complete required governance metadata for each active item and sub-item before selecting a template.",
      rootSectionTitle: "Root Agenda Governance Details",
      itemSectionTitle: "Item Governance Details",
      itemSelectorLabel: "Select agenda item to edit governance details",
      backToPrepare: "Back",
      saveAndProceed: "Save and proceed to next",
      saveRootDetails: "Save Root Details",
      saveItemDetails: "Save Item Details",
      editInGovernanceStage: "Governance details (next step)",
      eligibilityNotice: "Recipients are revalidated against the selected governance body and classification before sending.",
    },
    templates: {
      heading: "Select Document Format",
      subheading: "Presentation formatting changes the layout only. All agenda items, metadata, and attachments remain intact.",
      backToBuilder: "Back",
      continueToPreview: "Continue",
      continueToSend: "Continue",
      items: {
        classic_board: {
          title: "Classic board agenda",
          summary: "Formal top header, governance summary table, and numbered sections.",
        },
        modern_corporate: {
          title: "Modern corporate",
          summary: "Clean typography, calm borderless sections, and spacious breathing room.",
        },
        formal_governance: {
          title: "Formal governance",
          summary: "Full executive dossier cover block, accountability table, and structured decisions.",
        },
        compact_agenda: {
          title: "Compact agenda",
          summary: "Space-efficient multi-item layout keeping full content and attachments.",
        },
      },
    },
    finalPreview: {
      heading: "Final Preview",
      subheading: "Review the complete formatted agenda document and recipient summary before proceeding to Send.",
      backToTemplates: "Back",
      continueToSend: "Continue to Send",
      recipientsSummaryLabel: "Recipient Summary",
    },
    send: {
      heading: "Send Agenda for Approval",
      backToFinalPreview: "Back",
      toLabel: "To (Required Approvers)",
      ccLabel: "CC (View & Comment Only)",
      subjectLabel: "Subject",
      messageLabel: "Cover Message",
      messagePlaceholder: "Optional context or summary note for approvers and CC recipients…",
      unanimousNotice: "Sending freezes this version snapshot, all item content, hierarchy, attachment versions, template format, and recipient list.",
      approvalRecordingNotice: "Submission records this version and recipient assignments in Convay SQL; outbound email notification delivery requires backend notification webhook configuration.",
      soleSelfApproveNotice: "You are the sole selected To approver with dual Maker + Checker permissions. Choosing Save draft keeps it as Draft without approving; choosing Send & Approve Own Agenda explicitly records submission and your sole approval.",
      partialSelfApproveNotice: "You are one of {count} To approvers. Choosing Send & Approve My Part records your approval immediately while remaining approvers stay Pending until unanimous approval.",
      saveDraft: "Save draft",
      sendForApproval: "Send for approval",
      sendAndApproveOwn: "Send & Approve Own Agenda",
      sendAndApprovePart: "Send & Approve My Part",
      editRecipientsSetup: "Edit Recipients & Setup",
      noApproversSelected: "No approvers selected — edit recipients before sending.",
      none: "None",
      youSuffix: " (You)",
      ineligibleApproversPrefix: "Ineligible approver(s) selected (",
      ineligibleApproversSuffix: "). Update recipients in Setup before sending.",
      selfApprovalPartialFailure: "Version v{version} submission succeeded, but your self-approval did not complete: ",
      retryRecordingApproval: "Retry Recording My Approval",
      versionSnapshotPreview: "Exact Version v{version} Snapshot Preview",
    },
    dirtyClose: {
      title: "Unsaved Changes",
      message: "You have unsaved changes in this agenda draft. Save your draft before closing, or discard unsaved local edits.",
      saveAndClose: "Save draft and close",
      discardChanges: "Discard unsaved changes",
      cancel: "Cancel",
    },
    review: {
      agendaTab: "Agenda",
      commentsTab: "Comments",
      versionsTab: "Versions",
      timelineTab: "Timeline",
      approve: "Approve",
      requestRevision: "Request Revision",
      reject: "Reject",
      ccReadOnlyNotice: "Copied as CC — View and comment access only. Approval actions are disabled.",
      createNewVersion: "Create New Draft Version",
      reopenAgenda: "Reopen Agenda",
      archiveAgenda: "Archive Agenda",
      restoreAgenda: "Restore Agenda",
      loadingHistoricalSnapshot: "Loading immutable snapshot from server…",
      historicalSnapshotReadFailed: "Unable to load immutable historical snapshot.",
    },
    messages: {
      newDraft: "New draft",
      draftSaved: "Draft saved.",
      draftSavedRemainsDraft: "Draft saved cleanly. Status remains Draft.",
      descriptionSaved: "Description saved.",
      saveConflictOrStale: "Server readback did not confirm your latest edits (stale revision or conflict). Your local edits were preserved; refresh and retry.",
      saveUnknownCommit: "Save outcome is uncertain due to a transport or envelope error. Your local edits were preserved; verify before retrying.",
      serverReadbackUnavailable: "Could not verify the latest saved agenda from the server. Retry after refreshing.",
      studioWriteUnavailable: "Agenda Studio authoritative save contract (C01/C02) is unavailable or denied. Studio-managed drafts cannot fall back to legacy writes.",
      createUnavailableNotice: "Agenda creation is unavailable for this account right now. Workspace activation or access is required; contact your system administrator.",
      templateConfirmUnavailableC06: "Server template confirmation (C06) is not available on this backend yet. Template selection stays local and cannot be confirmed until backend contract C06 is deployed.",
      templateConfirmDrift: "Agenda content changed after template confirmation. Re-confirm the template in the Template Gallery before continuing.",
      phase1SubmitGuardedC07: "Agenda Studio submission (C07) is gated behind Phase 2 backend deployment. Drafts remain safely in Draft status until C07 is active.",
      phase1DecisionGuardedC08: "Agenda Studio review decisions and self-approval (C08) are gated behind Phase 2 backend deployment.",
      privateUploadUnavailable: "Fresh upload from Agenda Studio requires the private staged upload service (C05), which is not enabled in this environment yet. Choose an authorized Document Library version instead.",
      privateUploadSuccess: "Document uploaded privately to draft.",
      privateUploadCancelled: "Private upload cancelled.",
      privateUploadNoPinConfirmed: "Upload did not appear in authoritative draft readback; no attachment pin was added.",
      libraryPinRequired: "An active, finalized Document Library version pin is required before attaching.",
      libraryVersionMissingForPreview: "The pinned Document Library version is missing or archived and cannot be substituted with a different version.",
      libraryDuplicatePin: "This exact document version is already pinned to this agenda item.",
      libraryAttached: "Document version pinned.",
      libraryUnlinked: "Document unlinked.",
      libraryAmbiguousUnlink: "Multiple pinned versions of this document exist on this item. Select the exact version pin to unlink.",
      stagedUnlinked: "Private draft attachment removed.",
      savePendingUnknownReconcile: "Previous save outcome is uncertain. Verify server state before submitting a new edit.",
      signedUrlPolicyBlocked: "Signed storage URL failed origin, redirect, or expiry policy check. Upload/download aborted safely.",
      unsavedChangesTitle: "Unsaved Changes",
      unsavedSetupMessage: "You have unsaved changes to this agenda's setup. Save or discard them before leaving.",
      unsavedBuilderMessage: "You have unsaved draft changes. Save your draft or discard unsaved changes before leaving.",
      unsavedCoverMessage: "You have unsaved cover note edits. Save your draft or discard unsaved changes before leaving.",
      c10LifecycleUnavailable: "Agenda lifecycle reopen, archive, and restore (C10/C12) require Phase 3 backend verification.",
      c10ActiveRoundBlocked: "Cannot reopen or archive an agenda while an approval round is actively pending.",
      c10BoundArchiveBlocked: "Cannot archive an agenda currently bound to a meeting. Unbind from the meeting first.",
      c10AlreadyOpenDraft: "This agenda already has an open working draft.",
      c10UnauthorizedLifecycle: "You are not authorized to perform this lifecycle action on this agenda.",
      c10ReopenVerifyFailed: "Reopen could not be verified on authoritative readback.",
      c10ArchiveVerifyFailed: "Archive could not be verified on authoritative readback.",
      c10RestoreVerifyFailed: "Restore could not be verified on authoritative readback.",
      c10ReopenedSuccess: "Agenda reopened as a new working draft.",
      c10ArchivedSuccess: "Agenda archived cleanly (preserved for audit history).",
      c10RestoredSuccess: "Agenda restored.",
      c14NotificationBlocked: "This agenda notification link cannot be opened for the requested version or round.",
      c16PromoteToStudio: "Promote to Studio",
      c16PromotedSuccess: "Temporary agenda item promoted to Agenda Studio.",
      c16AlreadyPromoted: "Already promoted",
    },
  },
  bn: {
    pageTitle: "এজেন্ডা ব্যবস্থাপনা",
    pageSubtitle: "বোর্ড এজেন্ডা ও সংযুক্ত নথিপত্র তৈরি, পর্যালোচনা, অনুমোদন ও সংস্করণ সংরক্ষণ করুন।",
    createAgenda: "নতুন এজেন্ডা তৈরি করুন",
    register: {
      colAgenda: "মূল এজেন্ডা",
      colMaker: "প্রস্তুতকারক",
      colVersion: "সংস্করণ",
      colApprovals: "অনুমোদন",
      colNextAction: "পরবর্তী পদক্ষেপ",
      colStatus: "অবস্থা",
      colUpdated: "হালনাগাদ",
      openAction: "খুলুন",
      searchPlaceholder: "এজেন্ডা খুঁজুন…",
    },
    tabs: {
      all: "সকল এজেন্ডা",
      mine: "আমার এজেন্ডা",
      pendingMyApproval: "আমার অনুমোদনের অপেক্ষায়",
      ccShared: "সিসি / শেয়ারকৃত",
      temp: "অস্থায়ী এজেন্ডা",
      archived: "আর্কাইভকৃত",
    },
    setup: {
      heading: "নতুন এজেন্ডা সেটআপ",
      subheading: "এজেন্ডার নাম, অনুমোদনকারী (To) এবং ঐচ্ছিক CC প্রাপক নির্ধারণ করুন।",
      agendaName: "এজেন্ডার নাম",
      approversTo: "অনুমোদনকারী (To)",
      approversPlaceholder: "সক্রিয় অনুমোদনকারী খুঁজুন…",
      ccOptional: "সিসি প্রাপক (ঐচ্ছিক — শুধু দেখার ও মন্তব্যের অনুমতি)",
      ccPlaceholder: "সক্রিয় ব্যবহারকারী খুঁজুন…",
      unanimousRule: "সর্বসম্মত অনুমোদন নীতি: নির্বাচিত প্রত্যেক To অনুমোদনকারীকে পৃথকভাবে অনুমোদন দিতে হবে। একটি বাতিল বা সংশোধন অনুরোধে ধাপটি বন্ধ হবে।",
      governanceDetailsToggle: "গভর্ন্যান্স ও শ্রেণিবিন্যাস তথ্য",
      backToRegister: "তালিকায় ফিরুন",
      continueToBuilder: "এগিয়ে যান",
      saveDraft: "খসড়া সংরক্ষণ",
      cancel: "বাতিল",
    },
    builder: {
      outlineTitle: "এজেন্ডা কাঠামো",
      addItem: "নতুন আইটেম যোগ করুন",
      addChild: "উপ-আইটেম যোগ করুন",
      previewTitle: "লাইভ ডকুমেন্ট প্রিভিউ",
      focusMode: "ফোকাস মোড",
      exitFocusMode: "ফোকাস বন্ধ করুন",
      saveDraft: "খসড়া সংরক্ষণ",
      saveAndProceed: "সংরক্ষণ করে পরবর্তী ধাপে যান",
      saveAndProceedShort: "পরবর্তী",
      templatesAndSend: "সংরক্ষণ করে পরবর্তী ধাপে যান",
      writeMode: "লিখুন",
      askAiMode: "AI জিজ্ঞাসা",
      saveDescription: "বিবরণ সংরক্ষণ করুন",
      unsavedChanges: "অসংরক্ষিত",
      savedState: "সংরক্ষিত",
      savingState: "সংরক্ষণ হচ্ছে…",
      saveFailedState: "সংরক্ষণ ব্যর্থ",
      sendAction: "পাঠান",
      askPlaceholder: "এই আইটেমের বিবরণ লিখতে, অনুবাদ বা পরিমার্জন করতে AI-কে বলুন…",
      writePlaceholder: "এই ইউনিফাইড কম্পোজারে সরাসরি আইটেমের বিবরণ লিখুন…",
      applySuggestion: "প্রয়োগ করুন",
      insertSuggestion: "যুক্ত করুন",
      discardSuggestion: "বাতিল",
      copySuggestion: "কপি",
      regenerateSuggestion: "পুনরায় তৈরি",
      undoEdit: "পূর্বাবস্থায় ফিরুন",
      tabOutline: "কাঠামো",
      tabWritingAi: "লেখা ও AI",
      tabPreview: "প্রিভিউ",
      collapseOutline: "কাঠামো প্যানেল সংকুচিত করুন",
      expandOutline: "কাঠামো প্যানেল প্রসারিত করুন",
      collapsePreview: "প্রিভিউ প্যানেল সংকুচিত করুন",
      expandPreview: "প্রিভিউ প্যানেল প্রসারিত করুন",
      editRecipients: "প্রাপক সম্পাদনা",
      privateUploadUnavailableTitle: "ব্যক্তিগত এজেন্ডা আপলোড স্টেজিং উপলব্ধ নয়",
      privateUploadUnavailableBody:
        "নতুন এজেন্ডা সংযুক্তি চূড়ান্ত অনুমোদনের আগে ব্যক্তিগত থাকে এবং ব্যাকএন্ড স্টেজিং সার্ভিস (C05) প্রয়োজন, যা এখনো এই পরিবেশে চালু নয়। আপনি অনুমোদিত ডকুমেন্ট লাইব্রেরি সংস্করণ যুক্ত করতে পারবেন।",
      purposeRequired: "উদ্দেশ্য নির্বাচন করা আবশ্যক।",
      selectedItemTitleAria: "নির্বাচিত আইটেমের শিরোনাম",
      resizeOutline: "কাঠামো প্যানেলের প্রস্থ পরিবর্তন করুন",
      resizePreview: "প্রিভিউ প্যানেলের প্রস্থ পরিবর্তন করুন",
      zoomOutAria: "প্রিভিউ ছোট করুন",
      zoomInAria: "প্রিভিউ বড় করুন",
      zoomFitLabel: "ফিট",
      uploadingPct: "ব্যক্তিগত খসড়া স্টোরেজে আপলোড হচ্ছে…",
      filePrivacyNotice: "চূড়ান্ত অনুমোদন না হওয়া পর্যন্ত ফাইলগুলো কেবল প্রস্তুতকারকের জন্য ব্যক্তিগত থাকবে।",
      selectFileAction: "আপলোডের জন্য ফাইল নির্বাচন করুন",
      removeItemConfirmMessage: "এই এজেন্ডা আইটেম এবং এর অধীনস্থ উপ-আইটেমগুলো সরিয়ে ফেলতে চান?",
      unlinkDocConfirmMessage: "এজেন্ডা আইটেম থেকে এই নথির সংযোগ বিচ্ছিন্ন করতে চান?",
    },
    governance: {
      badge: "গভর্ন্যান্স তথ্য",
      heading: "গভর্ন্যান্স ও শ্রেণিবিন্যাস তথ্য সম্পন্ন করুন",
      subheading: "প্রথমে মূল এজেন্ডার তথ্য যাচাই করুন, এরপর টেমপ্লেট নির্বাচনের আগে প্রতিটি সক্রিয় আইটেম ও উপ-আইটেমের আবশ্যক তথ্য পূরণ করুন।",
      rootSectionTitle: "মূল এজেন্ডার গভর্ন্যান্স তথ্য",
      itemSectionTitle: "আইটেমের গভর্ন্যান্স তথ্য",
      itemSelectorLabel: "গভর্ন্যান্স তথ্য সম্পাদনার জন্য আইটেম নির্বাচন করুন",
      backToPrepare: "ফিরুন",
      saveAndProceed: "সংরক্ষণ করে পরবর্তী ধাপে যান",
      saveRootDetails: "মূল তথ্য সংরক্ষণ করুন",
      saveItemDetails: "আইটেমের তথ্য সংরক্ষণ করুন",
      editInGovernanceStage: "গভর্ন্যান্স তথ্য (পরবর্তী ধাপ)",
      eligibilityNotice: "প্রেরণের আগে নির্বাচিত গভর্ন্যান্স বডি ও গোপনীয়তার বিপরীতে প্রাপকের যোগ্যতা পুনরায় যাচাই করা হবে।",
    },
    templates: {
      heading: "ডকুমেন্ট ফরম্যাট নির্বাচন করুন",
      subheading: "টেমপ্লেট শুধুমাত্র উপস্থাপনা পরিবর্তন করে; সব আইটেম, তথ্য ও নথি অপরিবর্তিত থাকে।",
      backToBuilder: "ফিরুন",
      continueToPreview: "এগিয়ে যান",
      continueToSend: "এগিয়ে যান",
      items: {
        classic_board: {
          title: "ক্লাসিক বোর্ড এজেন্ডা",
          summary: "প্রচলিত শীর্ষ শিরোনাম, গভর্ন্যান্স সারসংক্ষেপ ছক এবং ক্রমিক অনুচ্ছেদ।",
        },
        modern_corporate: {
          title: "মডার্ন কর্পোরেট",
          summary: "পরিচ্ছন্ন টাইপোগ্রাফি, সীমানাবিহীন অনুচ্ছেদ এবং সুবিন্যস্ত পরিসর।",
        },
        formal_governance: {
          title: "ফরমাল গভর্ন্যান্স",
          summary: "পূর্ণাঙ্গ নির্বাহী কভার ব্লক, দায়বদ্ধতা সারণি এবং সুসংগঠিত সিদ্ধান্ত।",
        },
        compact_agenda: {
          title: "কম্প্যাক্ট এজেন্ডা",
          summary: "সকল বিষয়বস্তু ও সংযুক্তি অক্ষুণ্ণ রেখে স্থান-সাশ্রয়ী বিন্যাস।",
        },
      },
    },
    finalPreview: {
      heading: "চূড়ান্ত প্রিভিউ",
      subheading: "প্রেরণ করার আগে সম্পূর্ণ ফরম্যাট করা এজেন্ডা ডকুমেন্ট এবং প্রাপক তালিকা যাচাই করুন।",
      backToTemplates: "ফিরুন",
      continueToSend: "প্রেরণে এগিয়ে যান",
      recipientsSummaryLabel: "প্রাপক সারসংক্ষেপ",
    },
    send: {
      heading: "অনুমোদনের জন্য এজেন্ডা পাঠান",
      backToFinalPreview: "ফিরুন",
      toLabel: "প্রাপক অনুমোদনকারী (To)",
      ccLabel: "সিসি (শুধু দেখা ও মন্তব্য)",
      subjectLabel: "বিষয়",
      messageLabel: "বার্তা",
      messagePlaceholder: "অনুমোদনকারী ও সিসি প্রাপকদের জন্য ঐচ্ছিক নোট লিখুন…",
      unanimousNotice: "প্রেরণ করলে এই সংস্করণের বিষয়বস্তু, ক্রম, সংযুক্তি সংস্করণ, টেমপ্লেট এবং প্রাপক তালিকা স্থায়ীভাবে ফ্রিজ হবে।",
      approvalRecordingNotice: "প্রেরণের মাধ্যমে এই সংস্করণ ও প্রাপক তালিকা কনভে SQL-এ সংরক্ষিত হয়; ইমেইল বিজ্ঞপ্তি পাঠাতে ব্যাকএন্ড ওয়েবহুক কনফিগারেশন প্রয়োজন।",
      soleSelfApproveNotice: "আপনি একমাত্র To অনুমোদনকারী (প্রস্তুতকারক + অনুমোদনকারী)। খসড়া সংরক্ষণ করলে অবস্থা খসড়া থাকবে; পাঠান ও নিজ এজেন্ডা অনুমোদন করুন বেছে নিলে প্রেরণ ও অনুমোদন সংরক্ষিত হবে।",
      partialSelfApproveNotice: "আপনি {count} জন To অনুমোদনকারীর একজন। পাঠান ও আমার অংশ অনুমোদন করুন বেছে নিলে আপনার অংশ অনুমোদিত হবে এবং বাকিরা বাকি থাকবেন।",
      saveDraft: "খসড়া সংরক্ষণ",
      sendForApproval: "অনুমোদনের জন্য পাঠান",
      sendAndApproveOwn: "পাঠান ও নিজ এজেন্ডা অনুমোদন করুন",
      sendAndApprovePart: "পাঠান ও আমার অংশ অনুমোদন করুন",
      editRecipientsSetup: "প্রাপক ও সেটআপ সম্পাদনা",
      noApproversSelected: "কোনো অনুমোদনকারী নির্বাচিত হয়নি — পাঠানোর আগে প্রাপক নির্বাচন করুন।",
      none: "নেই",
      youSuffix: " (আপনি)",
      ineligibleApproversPrefix: "অনুপযুক্ত অনুমোদনকারী নির্বাচিত হয়েছে (",
      ineligibleApproversSuffix: ")। পাঠানোর আগে সেটআপে প্রাপক হালনাগাদ করুন।",
      selfApprovalPartialFailure: "সংস্করণ v{version} প্রেরণ সফল হয়েছে, কিন্তু আপনার স্ব-অনুমোদন সম্পন্ন হয়নি: ",
      retryRecordingApproval: "পুনরায় অনুমোদন সংরক্ষণ করুন",
      versionSnapshotPreview: "সংস্করণ v{version}-এর হুবহু প্রিভিউ",
    },
    dirtyClose: {
      title: "অসংরক্ষিত পরিবর্তন",
      message: "এই খসড়া এজেন্ডায় অসংরক্ষিত পরিবর্তন রয়েছে। বন্ধ করার আগে খসড়া সংরক্ষণ করুন অথবা স্থানীয় পরিবর্তন বাতিল করুন।",
      saveAndClose: "খসড়া সংরক্ষণ ও বন্ধ",
      discardChanges: "অসংরক্ষিত পরিবর্তন বাতিল",
      cancel: "বাতিল",
    },
    review: {
      agendaTab: "এজেন্ডা",
      commentsTab: "মন্তব্য",
      versionsTab: "সংস্করণ",
      timelineTab: "টাইমলাইন",
      approve: "অনুমোদন",
      requestRevision: "সংশোধন অনুরোধ",
      reject: "প্রত্যাখ্যান",
      ccReadOnlyNotice: "সিসি প্রাপক — শুধু দেখা ও মন্তব্য করার অনুমতি আছে।",
      createNewVersion: "নতুন খসড়া সংস্করণ তৈরি করুন",
      reopenAgenda: "পুনরায় খুলুন",
      archiveAgenda: "আর্কাইভ করুন",
      restoreAgenda: "পুনরুদ্ধার করুন",
      loadingHistoricalSnapshot: "সার্ভার থেকে অপরিবর্তনীয় স্ন্যাপশট লোড হচ্ছে…",
      historicalSnapshotReadFailed: "অপরিবর্তনীয় ঐতিহাসিক স্ন্যাপশট লোড করা যায়নি।",
    },
    messages: {
      newDraft: "নতুন খসড়া",
      draftSaved: "খসড়া সংরক্ষিত হয়েছে।",
      draftSavedRemainsDraft: "খসড়া সংরক্ষিত হয়েছে। অবস্থা এখনো খসড়া রয়েছে।",
      descriptionSaved: "বিবরণ সংরক্ষিত হয়েছে।",
      saveConflictOrStale: "সার্ভার রিডব্যাক আপনার সর্বশেষ পরিবর্তন নিশ্চিত করেনি (পুরনো রিভিশন বা দ্বন্দ্ব)। আপনার স্থানীয় লেখা সুরক্ষিত আছে; রিফ্রেশ করে আবার চেষ্টা করুন।",
      saveUnknownCommit: "নেটওয়ার্ক বা রেসপন্স ত্রুটির কারণে সংরক্ষণ নিশ্চিত হয়নি। আপনার স্থানীয় পরিবর্তন সুরক্ষিত আছে।",
      serverReadbackUnavailable: "সার্ভার থেকে সর্বশেষ সংরক্ষিত এজেন্ডা যাচাই করা যায়নি। রিফ্রেশ করে আবার চেষ্টা করুন।",
      studioWriteUnavailable: "এজেন্ডা স্টুডিওর অনুমোদিত সংরক্ষণ চুক্তি (C01/C02) উপলব্ধ নয় বা অনুমোদিত নয়। স্টুডিও খসড়া লিগ্যাসি রাইটে স্থানান্তর করা যাবে না।",
      createUnavailableNotice: "এই অ্যাকাউন্ট থেকে এখন এজেন্ডা তৈরি করা যাচ্ছে না। ওয়ার্কস্পেস সক্রিয়করণ বা অনুমোদিত প্রবেশাধিকার প্রয়োজন। সিস্টেম অ্যাডমিনিস্ট্রেটরের সঙ্গে যোগাযোগ করুন।",
      templateConfirmUnavailableC06: "সার্ভার টেমপ্লেট নিশ্চিতকরণ (C06) এই ব্যাকএন্ডে এখনো চালু হয়নি। C06 চালু না হওয়া পর্যন্ত টেমপ্লেট নিশ্চিত করা যাবে না।",
      templateConfirmDrift: "টেমপ্লেট নিশ্চিতকরণের পর এজেন্ডার বিষয়বস্তু পরিবর্তিত হয়েছে। এগিয়ে যাওয়ার আগে পুনরায় টেমপ্লেট নিশ্চিত করুন।",
      phase1SubmitGuardedC07: "এজেন্ডা স্টুডিও প্রেরণ (C07) ফেজ-২ ব্যাকএন্ড স্থাপনের জন্য সংরক্ষিত। C07 চালু না হওয়া পর্যন্ত খসড়া নিরাপদে সংরক্ষিত থাকবে।",
      phase1DecisionGuardedC08: "এজেন্ডা স্টুডিও অনুমোদন ও স্ব-অনুমোদন (C08) ফেজ-২ ব্যাকএন্ড স্থাপনের জন্য সংরক্ষিত।",
      privateUploadUnavailable: "এজেন্ডা স্টুডিও থেকে নতুন আপলোডের জন্য ব্যক্তিগত স্টেজিং সার্ভিস (C05) প্রয়োজন, যা এখনো চালু নয়। অনুমোদিত ডকুমেন্ট লাইব্রেরি সংস্করণ বেছে নিন।",
      privateUploadSuccess: "নথি ব্যক্তিগতভাবে খসড়ায় আপলোড হয়েছে।",
      privateUploadCancelled: "ব্যক্তিগত আপলোড বাতিল করা হয়েছে।",
      privateUploadNoPinConfirmed: "সার্ভার রিডব্যাকে আপলোড করা নথি নিশ্চিত হয়নি; কোনো সংযুক্তি যোগ করা হয়নি।",
      libraryPinRequired: "সংযুক্ত করার জন্য সক্রিয় ও চূড়ান্ত ডকুমেন্ট লাইব্রেরি সংস্করণ প্রয়োজন।",
      libraryVersionMissingForPreview: "পিন করা ডকুমেন্ট সংস্করণ অনুপস্থিত বা আর্কাইভকৃত; অন্য সংস্করণ দিয়ে প্রতিস্থাপন করা যাবে না।",
      libraryDuplicatePin: "এই একই ডকুমেন্ট সংস্করণ ইতিমধ্যে এই আইটেমে পিন করা আছে।",
      libraryAttached: "ডকুমেন্ট সংস্করণ সংযুক্ত হয়েছে।",
      libraryUnlinked: "ডকুমেন্ট সংযোগ বিচ্ছিন্ন হয়েছে।",
      libraryAmbiguousUnlink: "এই আইটেমে একই নথির একাধিক পিন করা সংস্করণ রয়েছে। নির্দিষ্ট সংস্করণ বেছে সংযোগ বিচ্ছিন্ন করুন।",
      stagedUnlinked: "ব্যক্তিগত খসড়া সংযুক্তি সরানো হয়েছে।",
      savePendingUnknownReconcile: "আগের সংরক্ষণের ফলাফল অনিশ্চিত। নতুন পরিবর্তনের আগে সার্ভারের অবস্থা যাচাই করুন।",
      signedUrlPolicyBlocked: "স্বাক্ষরিত স্টোরেজ URL-এর উৎস, রিডাইরেক্ট বা মেয়াদ যাচাইকরণ ব্যর্থ হয়েছে। প্রক্রিয়া নিরাপদে বাতিল হয়েছে।",
      unsavedChangesTitle: "অসংরক্ষিত পরিবর্তন",
      unsavedSetupMessage: "এই এজেন্ডার সেটআপে অসংরক্ষিত পরিবর্তন আছে। বের হওয়ার আগে সংরক্ষণ বা বাতিল করুন।",
      unsavedBuilderMessage: "খসড়ায় অসংরক্ষিত পরিবর্তন আছে। বের হওয়ার আগে সংরক্ষণ বা বাতিল করুন।",
      unsavedCoverMessage: "কভার বার্তায় অসংরক্ষিত পরিবর্তন আছে। বের হওয়ার আগে সংরক্ষণ বা বাতিল করুন।",
      c10LifecycleUnavailable: "এজেন্ডা পুনরায় খোলা, আর্কাইভ এবং পুনরুদ্ধার (C10/C12) ফেজ-৩ ব্যাকএন্ড যাচাইয়ের জন্য সংরক্ষিত।",
      c10ActiveRoundBlocked: "অনুমোদন ধাপ চলমান অবস্থায় এজেন্ডা পুনরায় খোলা বা আর্কাইভ করা যাবে না।",
      c10BoundArchiveBlocked: "মিটিংয়ে যুক্ত থাকা এজেন্ডা আর্কাইভ করা যাবে না। আগে মিটিং থেকে বিচ্ছিন্ন করুন।",
      c10AlreadyOpenDraft: "এই এজেন্ডায় ইতিমধ্যে একটি সক্রিয় খসড়া রয়েছে।",
      c10UnauthorizedLifecycle: "এই এজেন্ডায় এই জীবনচক্র কার্যক্রম চালানোর অনুমতি আপনার নেই।",
      c10ReopenVerifyFailed: "সার্ভার রিডব্যাকে পুনরায় খোলা যাচাই করা যায়নি।",
      c10ArchiveVerifyFailed: "সার্ভার রিডব্যাকে আর্কাইভ যাচাই করা যায়নি।",
      c10RestoreVerifyFailed: "সার্ভার রিডব্যাকে পুনরুদ্ধার যাচাই করা যায়নি।",
      c10ReopenedSuccess: "এজেন্ডা নতুন খসড়া হিসেবে পুনরায় খোলা হয়েছে।",
      c10ArchivedSuccess: "এজেন্ডা নিরাপদে আর্কাইভ করা হয়েছে (অডিট ইতিহাস সংরক্ষিত)।",
      c10RestoredSuccess: "এজেন্ডা পুনরুদ্ধার করা হয়েছে।",
      c14NotificationBlocked: "অনুরোধকৃত সংস্করণ বা অনুমোদন ধাপের জন্য এই বিজ্ঞপ্তি লিঙ্ক খোলা যাবে না।",
      c16PromoteToStudio: "স্টুডিওতে রূপান্তর",
      c16PromotedSuccess: "অস্থায়ী এজেন্ডা আইটেম সফলভাবে এজেন্ডা স্টুডিওতে রূপান্তরিত হয়েছে।",
      c16AlreadyPromoted: "ইতিমধ্যে রূপান্তরিত",
    },
  },
};
