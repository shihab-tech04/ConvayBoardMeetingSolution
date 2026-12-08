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
    };
    templates: {
      heading: string;
      subheading: string;
      backToBuilder: string;
      continueToPreview: string;
      continueToSend: string;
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
      unanimousNotice: string;
      saveDraft: string;
      sendForApproval: string;
      sendAndApproveOwn: string;
      sendAndApprovePart: string;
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
    },
    templates: {
      heading: "Select Document Format",
      subheading: "Presentation formatting changes the layout only. All agenda items, metadata, and attachments remain intact.",
      backToBuilder: "Back",
      continueToPreview: "Continue",
      continueToSend: "Continue",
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
      unanimousNotice: "Sending freezes this version snapshot, all item content, hierarchy, attachment versions, template format, and recipient list.",
      saveDraft: "Save draft",
      sendForApproval: "Send for approval",
      sendAndApproveOwn: "Send & Approve Own Agenda",
      sendAndApprovePart: "Send & Approve My Part",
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
    },
    templates: {
      heading: "ডকুমেন্ট ফরম্যাট নির্বাচন করুন",
      subheading: "টেমপ্লেট শুধুমাত্র উপস্থাপনা পরিবর্তন করে; সব আইটেম, তথ্য ও নথি অপরিবর্তিত থাকে।",
      backToBuilder: "ফিরুন",
      continueToPreview: "এগিয়ে যান",
      continueToSend: "এগিয়ে যান",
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
      unanimousNotice: "প্রেরণ করলে এই সংস্করণের বিষয়বস্তু, ক্রম, সংযুক্তি সংস্করণ, টেমপ্লেট এবং প্রাপক তালিকা স্থায়ীভাবে ফ্রিজ হবে।",
      saveDraft: "খসড়া সংরক্ষণ",
      sendForApproval: "অনুমোদনের জন্য পাঠান",
      sendAndApproveOwn: "পাঠান ও নিজ এজেন্ডা অনুমোদন করুন",
      sendAndApprovePart: "পাঠান ও আমার অংশ অনুমোদন করুন",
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
    },
  },
};
