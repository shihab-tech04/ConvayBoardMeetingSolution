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
    };
    builder: {
      outlineTitle: string;
      addItem: string;
      addChild: string;
      previewTitle: string;
      focusMode: string;
      exitFocusMode: string;
      templatesAndSend: string;
      writeMode: string;
      askAiMode: string;
      saveDescription: string;
      unsavedChanges: string;
      savedState: string;
      sendAction: string;
      askPlaceholder: string;
      writePlaceholder: string;
      applySuggestion: string;
      insertSuggestion: string;
      discardSuggestion: string;
      copySuggestion: string;
      regenerateSuggestion: string;
      undoEdit: string;
    };
    templates: {
      heading: string;
      subheading: string;
      backToBuilder: string;
      continueToSend: string;
    };
    send: {
      heading: string;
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
      subheading: "Set the agenda title, required To approvers, optional CC recipients, and governance context.",
      agendaName: "Agenda Name",
      approversTo: "Approvers (To)",
      approversPlaceholder: "Search active eligible approvers…",
      ccOptional: "CC Recipients (Optional — view & comment only)",
      ccPlaceholder: "Search active users to copy…",
      unanimousRule: "Unanimous approval rule: every selected To approver must approve this version individually. Any single rejection or revision request closes the round.",
      governanceDetailsToggle: "Governance & Classification Details",
      backToRegister: "Back to Register",
      continueToBuilder: "Continue to Builder",
      saveDraft: "Save Draft",
    },
    builder: {
      outlineTitle: "Agenda Outline",
      addItem: "Add Agenda Item",
      addChild: "Add Child Item",
      previewTitle: "Live Document Preview",
      focusMode: "Focus mode",
      exitFocusMode: "Exit focus",
      templatesAndSend: "Templates & Send",
      writeMode: "Write",
      askAiMode: "Ask AI",
      saveDescription: "Save Description",
      unsavedChanges: "Unsaved edit",
      savedState: "Saved",
      sendAction: "Send",
      askPlaceholder: "Ask AI to draft, refine, translate, or explain this agenda item…",
      writePlaceholder: "Write the description for this item directly in the unified composer…",
      applySuggestion: "Apply",
      insertSuggestion: "Insert",
      discardSuggestion: "Discard",
      copySuggestion: "Copy",
      regenerateSuggestion: "Regenerate",
      undoEdit: "Undo",
    },
    templates: {
      heading: "Select Document Format",
      subheading: "Presentation formatting changes the layout only. All agenda items, metadata, and attachments remain intact.",
      backToBuilder: "Back to Builder",
      continueToSend: "Continue to Final Send",
    },
    send: {
      heading: "Send Agenda for Approval",
      toLabel: "To (Required Approvers)",
      ccLabel: "CC (View & Comment Only)",
      subjectLabel: "Subject",
      messageLabel: "Cover Message",
      unanimousNotice: "Sending freezes this version snapshot, all item content, hierarchy, attachment versions, template format, and recipient list.",
      saveDraft: "Save Draft",
      sendForApproval: "Send for Approval",
      sendAndApproveOwn: "Send & Approve Own Agenda",
      sendAndApprovePart: "Send & Approve My Part",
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
      subheading: "এজেন্ডার নাম, অনুমোদনকারী (To), ঐচ্ছিক CC প্রাপক এবং গভর্ন্যান্স তথ্য নির্ধারণ করুন।",
      agendaName: "এজেন্ডার নাম",
      approversTo: "অনুমোদনকারী (To)",
      approversPlaceholder: "সক্রিয় অনুমোদনকারী খুঁজুন…",
      ccOptional: "সিসি প্রাপক (ঐচ্ছিক — শুধু দেখার ও মন্তব্যের অনুমতি)",
      ccPlaceholder: "সক্রিয় ব্যবহারকারী খুঁজুন…",
      unanimousRule: "সর্বসম্মত অনুমোদন নীতি: নির্বাচিত প্রত্যেক To অনুমোদনকারীকে পৃথকভাবে অনুমোদন দিতে হবে। একটি বাতিল বা সংশোধন অনুরোধে ধাপটি বন্ধ হবে।",
      governanceDetailsToggle: "গভর্ন্যান্স ও শ্রেণিবিন্যাস তথ্য",
      backToRegister: "তালিকায় ফিরুন",
      continueToBuilder: "বিল্ডারে যান",
      saveDraft: "খসড়া সংরক্ষণ",
    },
    builder: {
      outlineTitle: "এজেন্ডা কাঠামো",
      addItem: "নতুন আইটেম যোগ করুন",
      addChild: "উপ-আইটেম যোগ করুন",
      previewTitle: "লাইভ ডকুমেন্ট প্রিভিউ",
      focusMode: "ফোকাস মোড",
      exitFocusMode: "ফোকাস বন্ধ করুন",
      templatesAndSend: "টেমপ্লেট ও প্রেরণ",
      writeMode: "লিখুন",
      askAiMode: "AI জিজ্ঞাসা",
      saveDescription: "বিবরণ সংরক্ষণ করুন",
      unsavedChanges: "অসংরক্ষিত পরিবর্তন",
      savedState: "সংরক্ষিত",
      sendAction: "পাঠান",
      askPlaceholder: "এই আইটেমের বিবরণ লিখতে, অনুবাদ বা পরিমার্জন করতে AI-কে বলুন…",
      writePlaceholder: "এই ইউনিফাইড কম্পোজারে সরাসরি আইটেমের বিবরণ লিখুন…",
      applySuggestion: "প্রয়োগ করুন",
      insertSuggestion: "যুক্ত করুন",
      discardSuggestion: "বাতিল",
      copySuggestion: "কপি",
      regenerateSuggestion: "পুনরায় তৈরি",
      undoEdit: "পূর্বাবস্থায় ফিরুন",
    },
    templates: {
      heading: "ডকুমেন্ট ফরম্যাট নির্বাচন করুন",
      subheading: "টেমপ্লেট শুধুমাত্র উপস্থাপনা পরিবর্তন করে; সব আইটেম, তথ্য ও নথি অপরিবর্তিত থাকে।",
      backToBuilder: "বিল্ডারে ফিরুন",
      continueToSend: "চূড়ান্ত প্রেরণে যান",
    },
    send: {
      heading: "অনুমোদনের জন্য এজেন্ডা পাঠান",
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
