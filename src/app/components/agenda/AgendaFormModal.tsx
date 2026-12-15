import React from "react";
import { useState, useEffect, useRef, useCallback } from "react";
import { toast } from "sonner";
import {
  FileText, Plus, X, Eye, Search, CheckSquare, Square,
  ChevronUp, ChevronDown, MoreVertical, ClipboardList,
  Bold, Italic, Underline as UnderlineIcon, List, ListOrdered, Link2, Undo2, Redo2,
  Clock, Upload, BookOpen,
} from "lucide-react";
import { useEditor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Underline from "@tiptap/extension-underline";
import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import {
  useAgendaRegistry,
  useGovernanceRegistry,
  MEETING_TYPES,
  AGENDA_CATEGORIES,
  PRIORITIES,
  useDocumentRegistry,
  useAgendaDocumentLinkRegistry,
  generateId,
  type AgendaSubmission,
  type AgendaDocumentLink,
  type BoardDocument,
  type DocumentVersion,
  useDocumentVersionRegistry,
} from "../../data/boardMeetingData";
import { useBmsUserRegistry } from "../../data/bmsUsers";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { AppModal } from "../modals/AppModal";
import { AppTextField } from "../forms/AppTextField";
import { AppSelectField } from "../forms/AppSelectField";
import { AppTextArea } from "../forms/AppTextArea";
import { AppDateField } from "../forms/AppDateField";
import { readAgendaDecisionContext, agendaDecisionContextPayload, validatePreferredAgendaDate, type AgendaDecisionContext } from "./agendaDecisionContext";
import { Button } from "../buttons/Button";
import { StatusBadge } from "../badges/StatusBadge";
import { UnifiedDocumentViewer } from "../documents/UnifiedDocumentViewer";
import { DocumentComposerModal } from "../documents/DocumentComposerModal";
import { agendaReference, validateCompleteAgenda } from "./agendaCreationFields";
import { agendaDurationInput, validateAgendaDuration, agendaDurationPayload } from "./agendaSchedulingFields";
import { saveAgendaChildWithAck } from "./agendaChildPersistence";
import { agendaBuilderPath, agendaBuilderOutline, agendaBuilderSiblings, agendaBuilderCanEdit, agendaBuilderHasChildren } from "./agendaBuilderHierarchy";
import { requireAgendaDocumentLinkAck } from "./agendaDocumentLinkConfirmation";
import { resolveAgendaAttachmentVersion, resolvePinnedAgendaPreview, legacyAgendaAttachmentAllowed } from "./agendaAttachmentVersions";
import { documentContentStore } from "../../services/repositories/documentContentStore";
import { convayAuth } from "../../services/supabase/convayAuth";
import { readAccessSnapshot } from "../../services/supabase/convayAccess";
import { finalizeOwnSuperAdminContent } from "../../services/supabase/convaySuperAdminAutoApproval";

// ── Constants ─────────────────────────────────────────────────────────────────

const PURPOSES    = ["For Information", "For Discussion", "For Review", "For Approval", "For Decision"];
const CONFIDENTIAL = ["Public", "Internal", "Confidential", "Restricted"];
const EDITABLE_STATUSES = new Set(["Draft", "Incomplete", "Reopened", "Revision Requested"]);

// ── Duration helpers ──────────────────────────────────────────────────────────

function parseDurMin(s: string | undefined): number {
  if (!s) return 0;
  // Accept "30 min", "30", "1h 30m"
  const mMin = /(\d+)\s*min/i.exec(s);
  if (mMin) return parseInt(mMin[1], 10);
  const mH = /(\d+)\s*h/i.exec(s);
  if (mH) return parseInt(mH[1], 10) * 60;
  const n = parseInt(s, 10);
  return isNaN(n) ? 0 : n;
}

function fmtMin(m: number): string {
  if (m <= 0) return "—";
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  return r > 0 ? `${h}h ${r}m` : `${h}h`;
}

// ── Rich-text toolbar ─────────────────────────────────────────────────────────

function RichToolbar({ editor }: { editor: ReturnType<typeof useEditor> }) {
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl,  setLinkUrl]  = useState("");
  const linkInputRef = useRef<HTMLInputElement>(null);

  if (!editor) return null;

  function openLinkDialog() {
    const existing = editor.getAttributes("link").href as string | undefined;
    setLinkUrl(existing ?? "");
    setLinkOpen(true);
    setTimeout(() => linkInputRef.current?.select(), 40);
  }

  function applyLink() {
    const trimmed = linkUrl.trim();
    if (trimmed) {
      const href = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
      editor.chain().focus().setLink({ href }).run();
    } else {
      editor.chain().focus().unsetLink().run();
    }
    setLinkUrl(""); setLinkOpen(false);
  }
  const btn = (active: boolean, onClick: () => void, icon: React.ReactNode, title: string) => (
    <button
      type="button" title={title}
      onMouseDown={e => { e.preventDefault(); onClick(); }}
      style={{
        display: "flex", alignItems: "center", justifyContent: "center",
        width: 28, height: 28, borderRadius: 4, border: "none", cursor: "pointer",
        background: active ? "var(--color-primary)" : "transparent",
        color: active ? "#fff" : "var(--color-text-secondary)",
      }}
    >
      {icon}
    </button>
  );
  const sep = <div style={{ width: 1, height: 16, background: "var(--color-border)", margin: "0 2px" }} />;
  return (<>
    <div style={{
      display: "flex", alignItems: "center", gap: 2, padding: "4px 8px",
      borderBottom: "1px solid var(--color-border)", flexWrap: "wrap", overflowX: "auto",
      background: "var(--color-muted)", flexShrink: 0,
    }}>
      {btn(editor.isActive("bold"),        () => editor.chain().focus().toggleBold().run(),        <Bold size={13} />,          "Bold")}
      {btn(editor.isActive("italic"),      () => editor.chain().focus().toggleItalic().run(),      <Italic size={13} />,        "Italic")}
      {btn(editor.isActive("underline"),   () => editor.chain().focus().toggleUnderline().run(),   <UnderlineIcon size={13} />, "Underline")}
      {sep}
      {btn(editor.isActive("bulletList"),  () => editor.chain().focus().toggleBulletList().run(),  <List size={13} />,          "Bullet list")}
      {btn(editor.isActive("orderedList"), () => editor.chain().focus().toggleOrderedList().run(), <ListOrdered size={13} />,   "Numbered list")}
      {sep}
      {btn(editor.isActive("link"), openLinkDialog, <Link2 size={13} />, "Link")}
      {sep}
      {btn(false, () => editor.chain().focus().undo().run(), <Undo2 size={13} />, "Undo")}
      {btn(false, () => editor.chain().focus().redo().run(), <Redo2 size={13} />, "Redo")}
    </div>

    {/* Inline link URL input — replaces window.prompt */}
    {linkOpen && (
      <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "6px 8px", borderBottom: "1px solid var(--color-border)", background: "var(--color-card)", flexWrap: "wrap" }}>
        <Link2 size={12} style={{ color: "var(--color-text-secondary)", flexShrink: 0 }} />
        <input
          ref={linkInputRef}
          type="url"
          value={linkUrl}
          onChange={e => setLinkUrl(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); applyLink(); } if (e.key === "Escape") { setLinkOpen(false); } }}
          placeholder="https://example.com"
          style={{ flex: 1, minWidth: 160, border: "1px solid var(--color-border)", borderRadius: 4, padding: "3px 8px", fontSize: "0.78rem", background: "var(--color-card)", color: "var(--color-foreground)", outline: "none" }}
        />
        <button type="button" onClick={applyLink} style={{ padding: "3px 10px", borderRadius: 4, border: "none", background: "var(--color-primary)", color: "var(--color-text-on-primary, #fff)", fontSize: "0.75rem", cursor: "pointer", fontWeight: 600 }}>
          {linkUrl.trim() ? "Apply" : "Remove"}
        </button>
        <button type="button" onClick={() => setLinkOpen(false)} style={{ padding: "3px 8px", borderRadius: 4, border: "1px solid var(--color-border)", background: "transparent", fontSize: "0.75rem", cursor: "pointer", color: "var(--color-text-secondary)" }}>
          Cancel
        </button>
      </div>
    )}
  </>);
}

// ── Rich-text editor (keyed per child so Tiptap instance is fresh) ────────────

function ChildRichEditor({ value, onChange, placeholder }: {
  value: string; onChange: (html: string) => void; placeholder?: string;
}) {
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ link: false, underline: false }),
      Underline,
      Link.configure({ openOnClick: false }),
      Placeholder.configure({ placeholder: placeholder ?? "Enter details…" }),
    ],
    content: value || "",
    onUpdate: ({ editor }) => onChange(editor.getHTML()),
  });
  const lastVal = useRef(value);
  useEffect(() => {
    if (editor && value !== lastVal.current && value !== editor.getHTML()) {
      editor.commands.setContent(value || "");
    }
    lastVal.current = value;
  }, [value, editor]);
  useEffect(() => () => { editor?.destroy(); }, [editor]);

  return (
    <div style={{
      border: "1px solid var(--color-border)", borderRadius: 6, overflow: "hidden",
      background: "var(--color-card)", minHeight: 180, display: "flex", flexDirection: "column",
    }}>
      <RichToolbar editor={editor} />
      <EditorContent
        editor={editor}
        style={{ flex: 1, padding: "10px 12px", fontSize: "0.85rem",
          color: "var(--color-foreground)", overflowY: "auto", cursor: "text" }}
      />
    </div>
  );
}

// ── Inline document picker panel ──────────────────────────────────────────────

function DocPickerPanel({ linkedIds, onToggle, onPreview, docReg }: {
  linkedIds: string[];
  onToggle: (docId: string) => void;
  onPreview: (docId: string) => void;
  docReg: ReturnType<typeof useDocumentRegistry>;
}) {
  const [search, setSearch] = useState("");
  const available = docReg.items.filter(d =>
    d.approval_status !== "Archived" &&
    (!search || (d.doc_name ?? d.file_name ?? "").toLowerCase().includes(search.toLowerCase()))
  );
  return (
    <div style={{ border: "1px solid var(--color-border)", borderRadius: 8, overflow: "hidden", marginTop: 8 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "6px 10px", background: "var(--color-muted)", borderBottom: "1px solid var(--color-border)" }}>
        <Search size={13} style={{ color: "var(--color-muted-foreground)", flexShrink: 0 }} />
        <input
          value={search} onChange={e => setSearch(e.target.value)} placeholder="Search documents…"
          style={{ flex: 1, background: "transparent", border: "none", outline: "none", fontSize: "0.82rem", color: "var(--color-foreground)" }}
        />
      </div>
      <div style={{ maxHeight: 220, overflowY: "auto" }}>
        {available.length === 0 ? (
          <div style={{ padding: "1.5rem", textAlign: "center", fontSize: "0.82rem", color: "var(--color-muted-foreground)" }}>No documents found.</div>
        ) : available.map(doc => {
          const checked = linkedIds.includes(doc.id);
          return (
            <div key={doc.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 10px", borderBottom: "1px solid var(--color-border)", background: checked ? "color-mix(in srgb, var(--color-primary) 6%, transparent)" : "transparent" }}>
              <div onClick={() => onToggle(doc.id)} style={{ display: "flex", alignItems: "center", gap: 8, flex: 1, minWidth: 0, cursor: "pointer" }}>
                {checked
                  ? <CheckSquare size={13} style={{ color: "var(--color-primary)", flexShrink: 0 }} />
                  : <Square size={13} style={{ color: "var(--color-muted-foreground)", flexShrink: 0 }} />}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: "0.82rem", fontWeight: 500, color: "var(--color-foreground)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {doc.doc_name ?? doc.file_name ?? doc.id}
                  </div>
                  <div style={{ fontSize: "0.7rem", color: "var(--color-muted-foreground)" }}>
                    {[doc.doc_type, doc.confidentiality, doc.version ? `v${doc.version}` : null, doc.approval_status].filter(Boolean).join(" · ")}
                  </div>
                </div>
              </div>
              <button type="button" onClick={() => onPreview(doc.id)}
                style={{ flexShrink: 0, background: "none", border: "none", cursor: "pointer", padding: "2px 4px", color: "var(--color-muted-foreground)", borderRadius: 4, display: "flex" }}>
                <Eye size={13} />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Form state types ──────────────────────────────────────────────────────────

interface ParentForm extends AgendaDecisionContext {
  title: string; purpose: string; summary: string;
  reference: string; committee: string; meeting_type: string;
  agenda_category: string; submitting_division: string;
  submitted_by: string; presenter_user_id: string;
  owner_user_id: string; confidentiality: string;
  priority: string; voting_required: string; duration_mins: string;
}

interface ChildForm extends AgendaDecisionContext {
  id: string | null;   // null = new child (not yet persisted)
  title: string; details: string; purpose: string;
  presenter_user_id: string; duration_mins: string;
  priority: string; voting_required: string;
}

const EMPTY_PARENT: ParentForm = {
  ...readAgendaDecisionContext(),
  title: "", purpose: "For Information", summary: "", owner_user_id: "", confidentiality: "Internal",
  reference: "", committee: "", meeting_type: "", agenda_category: "Governance",
  submitting_division: "", submitted_by: "", presenter_user_id: "",
  priority: "Normal", voting_required: "No", duration_mins: "",
};

const EMPTY_CHILD: ChildForm = {
  ...readAgendaDecisionContext(),
  id: null, title: "", details: "", purpose: "For Information", presenter_user_id: "", duration_mins: "",
  priority: "Normal", voting_required: "No",
};

// ── Props ─────────────────────────────────────────────────────────────────────

interface Props {
  open: boolean;
  onClose: () => void;
  agendaId: string | null;         // null = new; string = editing parent agenda ID
  initialChildId?: string | null;  // pre-select a child in the builder
  /** Called after Save Agenda succeeds with the resulting agenda ID and status. */
  onSaved?: (result: { agendaId: string; status: string }) => void;
  sourceModule?: string;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function AgendaFormModal({ open, onClose, agendaId, initialChildId, onSaved }: Props) {
  const agendaReg   = useAgendaRegistry();
  const govReg      = useGovernanceRegistry();
  const docReg      = useDocumentRegistry();
  const versionReg  = useDocumentVersionRegistry();
  const linkReg     = useAgendaDocumentLinkRegistry();
  const userReg     = useBmsUserRegistry();
  const currentUser = useCurrentUser();

  type Stage = "parent" | "builder";

  // Stage
  const [stage, setStage] = useState<Stage>("parent");

  // Saved parent agenda ID (set once parent is persisted)
  const [parentId, setParentId] = useState<string | null>(null);

  // Parent form
  const [pf,      setPf]      = useState<ParentForm>({ ...EMPTY_PARENT });
  const [pDirty,  setPDirty]  = useState(false);
  const [pErr,    setPErr]    = useState<Partial<Record<keyof ParentForm, string>>>({});

  // Child form state
  const [cf,         setCf]         = useState<ChildForm>({ ...EMPTY_CHILD });
  const [cDirty,     setCDirty]     = useState(false);
  const [cErr,       setCErr]       = useState<Partial<Record<string, string>>>({});
  const [childParentId, setChildParentId] = useState<string | null>(null);
  const [childMode,  setChildMode]  = useState(false); // true = child form visible
  const [saving,     setSaving]     = useState(false);
  // Locks the entire child save/auto-draft journey until the SQL registry ACK.
  const childWriteInFlight = useRef(false);
  const [documentLinkBusy, setDocumentLinkBusy] = useState(false);
  const documentLinkInFlight = useRef(false);

  // Document picker / uploader
  const [pickerOpen,   setPickerOpen]   = useState(false);
  const [uploaderOpen, setUploaderOpen] = useState(false);
  const [previewDocId, setPreviewDocId] = useState<string | null>(null);
  const [previewVersionId, setPreviewVersionId] = useState<string | undefined>();

  // Child context menu
  const [menuChildId, setMenuChildId] = useState<string | null>(null);
  useEffect(() => {
    if (!menuChildId) return;
    const h = (e: MouseEvent) => {
      if (!(e.target as Element).closest(`[data-cmenu="${menuChildId}"]`)) setMenuChildId(null);
    };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [menuChildId]);

  // Unsaved-child confirmation pending action
  const [pendingFn, setPendingFn] = useState<(() => void) | null>(null);

  // Close guard (parent or child dirty) — separate from child-switch guard
  const [showCloseGuard, setShowCloseGuard] = useState(false);

  // Child remove confirmation target
  const [removeTargetId, setRemoveTargetId] = useState<string | null>(null);

  // Ref used to pass the just-saved child ID into the uploader's onCreated callback
  // without relying on React state (which updates asynchronously)
  const pendingChildIdRef = useRef<string | null>(null);
  const uploadTargetRef = useRef<string | null>(null);

  // ── User helpers ──────────────────────────────────────────────────────────

  const activeUsers = userReg.items.filter(u =>
    !["inactive", "deactivated", "archived"].includes(u.account_status ?? "")
  );
  const userNameOpts = ["— Select User —", ...activeUsers.map(u => u.name)];
  const governanceNames = govReg.items
    .filter(b => !["archived", "inactive", "deactivated"].includes(b.status?.toLowerCase() ?? ""))
    .map(b => b.body_name);
  // Existing saved values must remain visible even if the directory changes later.
  const bodyOpts = ["— Select Governance Body —", ...new Set([
    ...governanceNames, ...(pf.committee ? [pf.committee] : []),
  ])];

  function uName(id: string) { return activeUsers.find(u => u.id === id)?.name ?? ""; }
  function uId(name: string) {
    if (!name || name.startsWith("—")) return "";
    return activeUsers.find(u => u.name === name)?.id ?? "";
  }
  function uLabel(id: string) {
    const u = activeUsers.find(x => x.id === id);
    return u ? u.name : "— Select User —";
  }

  // ── Reset on open ─────────────────────────────────────────────────────────

  useEffect(() => {
    if (!open) return;
    if (agendaId) {
      // Editing existing — load parent and jump to builder
      const existing = agendaReg.items.find(a => a.id === agendaId);
      const r = existing as unknown as Record<string, string> | undefined;
      setPf({
        ...readAgendaDecisionContext(existing),
        title:           existing?.agenda_title ?? "",
        reference:       existing?.agenda_reference ?? "",
        committee:       existing?.committee ?? "",
        meeting_type:    existing?.meeting_type ?? "",
        agenda_category: existing?.agenda_category ?? "Governance",
        submitting_division: existing?.submitting_division ?? "",
        submitted_by:    existing?.submitted_by ?? currentUser.name ?? "",
        presenter_user_id: r?.presenter_user_id ?? "",
        purpose:         existing?.purpose ?? "For Information",
        summary:         existing?.description ?? "",
        owner_user_id:   existing?.owner_user_id ?? r?.owner_user_id ?? "",
        confidentiality: existing?.confidentiality ?? "Internal",
        priority: existing?.priority || "Normal",
        voting_required: existing?.voting_required || "No",
        duration_mins: agendaDurationInput(existing?.estimated_duration),
      });
      setParentId(agendaId);
      setChildParentId(agendaId);
      setStage(existing?.is_temporary ? "parent" : "builder");
      if (initialChildId) {
        const child = agendaReg.items.find(a => a.id === initialChildId);
        if (child && agendaBuilderPath(child.id, agendaReg.items)?.[0]?.id === agendaId && child.id !== agendaId) {
          setChildParentId(child.parent_agenda_id ?? agendaId);
          const cr = child as unknown as Record<string, string>;
          setCf({
            ...readAgendaDecisionContext(child),
            id:                initialChildId,
            title:             child.agenda_title ?? "",
            details:           child.description ?? "",
            purpose:           child.purpose ?? "For Information",
            presenter_user_id: cr.presenter_user_id ?? "",
            duration_mins:     agendaDurationInput(child.estimated_duration),
            priority: child.priority || "Normal",
            voting_required: child.voting_required || "No",
          });
          setChildMode(true);
        } else {
          setCf({ ...EMPTY_CHILD });
          setChildMode(false);
        }
      } else {
        setCf({ ...EMPTY_CHILD });
        setChildMode(false);
      }
    } else {
      setPf({ ...EMPTY_PARENT, submitted_by: currentUser.name ?? "" });
      setParentId(null);
      setChildParentId(null);
      setStage("parent");
      setCf({ ...EMPTY_CHILD });
      setChildMode(false);
    }
    setPDirty(false); setPErr({});
    setCDirty(false); setCErr({});
    setPickerOpen(false); setSaving(false); pendingChildIdRef.current = null; uploadTargetRef.current = null;
    setPendingFn(null); setMenuChildId(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, agendaId]);

  // ── Derived values ────────────────────────────────────────────────────────

  const parentItems = agendaReg.items
    .filter(a => !a.parent_agenda_id)
    .sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0));

  const savedParent = parentId ? agendaReg.items.find(a => a.id === parentId) ?? null : null;
  const parentNum   = savedParent ? parentItems.indexOf(savedParent) + 1 : parentItems.length + 1;
  const parentTitle = pf.title.trim() || savedParent?.agenda_title || "New Agenda";

  const outlineRows = parentId ? agendaBuilderOutline(parentId, String(parentNum), agendaReg.items) : [];
  const children = outlineRows.map(row => row.item);
  const targetParent = childParentId ?? parentId;
  const targetPath = targetParent ? agendaBuilderPath(targetParent, agendaReg.items) : null;
  const isSubChild = targetPath?.length === 2;

  const attachmentAgendaId = stage === "parent" ? parentId : childMode ? cf.id : null;
  const linkedDocIds = attachmentAgendaId
    ? linkReg.items.filter(l => l.agenda_id === attachmentAgendaId).map(l => l.document_id)
    : [];

  // ── Validation ────────────────────────────────────────────────────────────

  function validateParentFull(): boolean {
    const errs: Partial<Record<keyof ParentForm, string>> = validateCompleteAgenda(pf);
    const durationError = validateAgendaDuration(pf.duration_mins, false);
    if (durationError) errs.duration_mins = durationError;
    const preferredDateError = validatePreferredAgendaDate(pf.preferred_meeting_date);
    if (preferredDateError) errs.preferred_meeting_date = preferredDateError;
    if (pf.presenter_user_id && !activeUsers.some(u => u.id === pf.presenter_user_id)) {
      errs.presenter_user_id = "Select an active presenter.";
    }
    if (pf.owner_user_id && !activeUsers.some(u => u.id === pf.owner_user_id)) {
      errs.owner_user_id = "Select an active owner.";
    }
    if (pf.committee && !governanceNames.includes(pf.committee)) {
      errs.committee = "Select an active governance body.";
    }
    setPErr(errs);
    return Object.keys(errs).length === 0;
  }

  function validateParentTitle(): boolean {
    const errors: Partial<Record<keyof ParentForm, string>> = {};
    if (!pf.title.trim()) errors.title = "Agenda title is required.";
    const durationError = validateAgendaDuration(pf.duration_mins, false);
    if (durationError) errors.duration_mins = durationError;
    const preferredDateError = validatePreferredAgendaDate(pf.preferred_meeting_date);
    if (preferredDateError) errors.preferred_meeting_date = preferredDateError;
    setPErr(errors);
    return Object.keys(errors).length === 0;
  }

  function validateChild(): boolean {
    const errs: Record<string, string> = {};
    if (!cf.title.trim()) errs.title = "Title is required.";
    const bare = cf.details.replace(/<[^>]*>/g, "").trim();
    if (!bare)            errs.details = "Discussion details are required.";
    const durationError = validateAgendaDuration(cf.duration_mins, true);
    if (durationError) errs.duration = durationError;
    const preferredDateError = validatePreferredAgendaDate(cf.preferred_meeting_date);
    if (preferredDateError) errs.preferred_meeting_date = preferredDateError;
    if (!cf.purpose)      errs.purpose = "Purpose is required.";
    setCErr(errs);
    return Object.keys(errs).length === 0;
  }

  // ── Persist parent ────────────────────────────────────────────────────────

  function parentMetadata(id: string) {
    return {
      agenda_title: pf.title.trim(),
      agenda_reference: agendaReference(pf.reference, id),
      committee: pf.committee,
      meeting_type: pf.meeting_type,
      agenda_category: pf.agenda_category,
      submitting_division: pf.submitting_division.trim(),
      submitted_by: pf.submitted_by.trim(),
      presenter_user_id: pf.presenter_user_id,
      description: pf.summary, purpose: pf.purpose,
      owner_user_id: pf.owner_user_id, confidentiality: pf.confidentiality,
      priority: pf.priority, voting_required: pf.voting_required,
      estimated_duration: agendaDurationPayload(pf.duration_mins),
      ...agendaDecisionContextPayload(pf),
    };
  }

  async function persistParent(status = "Draft"): Promise<string | null> {
    const now = new Date().toISOString();
    const existing = parentId ? agendaReg.items.find(a => a.id === parentId) : null;
    const id = existing?.id ?? generateId("AGD", agendaReg.items.map(a => a.agenda_id));
    const fullMetadata = parentMetadata(id);
    const metadata = existing?.is_temporary ? {
      agenda_title:fullMetadata.agenda_title,description:fullMetadata.description,purpose:fullMetadata.purpose,
      proposed_decision:fullMetadata.proposed_decision,financial_impact:fullMetadata.financial_impact,
      preferred_meeting_date:fullMetadata.preferred_meeting_date,priority:fullMetadata.priority,
      estimated_duration:fullMetadata.estimated_duration,voting_required:fullMetadata.voting_required,
    } : fullMetadata;
    if (existing && !EDITABLE_STATUSES.has(existing.approval_status)) {
      toast.error("Reopen this agenda before changing approved or submitted content.");
      return null;
    }
    const saved = existing
      ? await agendaReg.update(id, { ...metadata, approval_status: existing.approval_status, updated_at: now } as never)
      : await agendaReg.add({
          id, agenda_id: id, ...metadata,
          meeting_id: "", meeting_title: "",
          submission_date: now.slice(0, 10), approval_status: status,
          created_at: now, agenda_level: 1, display_order: parentItems.length + 1,
        } as never);
    // The production registry writes through SQL asynchronously. Never proceed as if
    // creation succeeded before server acknowledgement, or on permission/network denial.
    if (saved !== true) {
      toast.error("Agenda was not saved. Check permissions or connection and retry.");
      return null;
    }
    setParentId(id);
    return id;
  }

  // ── Persist child ─────────────────────────────────────────────────────────

  async function persistChild(pid: string): Promise<string | null> {
    if (saving || childWriteInFlight.current || savedParent?.is_temporary) return null;
    const destination = childParentId ?? pid;
    const parentPath = agendaBuilderPath(destination, agendaReg.items);
    if (!parentPath || parentPath[0]?.id !== pid || parentPath.length > 2 ||
        !agendaBuilderCanEdit(parentPath)) {
      toast.error("Select an editable parent within this agenda. Only three levels are supported.");
      return null;
    }
    if (cf.id) {
      const existingPath = agendaBuilderPath(cf.id, agendaReg.items);
      if (!existingPath || existingPath[0]?.id !== pid ||
          existingPath[existingPath.length - 2]?.id !== parentPath[parentPath.length - 1]?.id) {
        toast.error("Agenda hierarchy changed. Reopen this item before saving.");
        return null;
      }
    }
    if (savedParent && !EDITABLE_STATUSES.has(savedParent.approval_status)) {
      toast.error("Reopen the parent agenda before editing children."); return null;
    }
    if (cf.id && !EDITABLE_STATUSES.has(agendaReg.items.find(a => a.id === cf.id)?.approval_status ?? "")) {
      toast.error("Reopen this child agenda before editing its approved content."); return null;
    }
    childWriteInFlight.current = true;
    setSaving(true);
    try {
      const now = new Date().toISOString();
      const dur = agendaDurationPayload(cf.duration_mins);
      const decisionContext = agendaDecisionContextPayload(cf);
      if (cf.id) {
        // Never silently create a new child if an edit points at a stale/missing row.
        if (!agendaReg.items.some(a => a.id === cf.id)) {
          throw new Error("Agenda item no longer exists. Refresh and try again.");
        }
        return await saveAgendaChildWithAck(cf.id, () => agendaReg.update(cf.id!, {
          agenda_title: cf.title.trim(), description: cf.details, purpose: cf.purpose,
          presenter_user_id: cf.presenter_user_id, estimated_duration: dur,
          priority: cf.priority, voting_required: cf.voting_required, updated_at: now,
          ...decisionContext,
        } as never));
      }
      const parent = parentPath[parentPath.length - 1];
      const sibs = agendaBuilderSiblings(parent.id, agendaReg.items);
      const nextOrder = Math.max(0, ...sibs.map(a => a.display_order ?? 0)) + 1;
      const id = generateId("AGD", agendaReg.items.map(a => a.agenda_id));
      return await saveAgendaChildWithAck(id, () => agendaReg.add({
        id, agenda_id: id, agenda_title: cf.title.trim(), agenda_reference: id,
        description: cf.details,
        meeting_id: "", meeting_title: "", committee: "", meeting_type: "",
        agenda_category: "Governance", submitted_by: currentUser.name,
        owner_user_id: savedParent?.owner_user_id ?? "",
        presenter_user_id: cf.presenter_user_id,
        submitting_division: "", purpose: cf.purpose, priority: cf.priority,
        confidentiality: savedParent?.confidentiality ?? "Internal",
        estimated_duration: dur, voting_required: cf.voting_required,
        ...decisionContext,
        submission_date: now.slice(0, 10), approval_status: "Draft", created_at: now,
        parent_agenda_id: parent.id, agenda_level: parentPath.length + 1, display_order: nextOrder,
      } as never));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to save agenda item. Retry.");
      return null;
    } finally {
      childWriteInFlight.current = false;
      setSaving(false);
    }
  }

  // ── Document link helpers ─────────────────────────────────────────────────

  async function linkDoc(docId: string, childAgendaId: string, reportError = true): Promise<boolean> {
    if (linkReg.items.some(l => l.agenda_id === childAgendaId && l.document_id === docId)) return true;
    if (documentLinkInFlight.current) return false;
    const target = agendaBuilderPath(childAgendaId, agendaReg.items);
    if (!target || !agendaBuilderCanEdit(target)) {
      if (reportError) toast.error("Reopen the agenda before attaching documents.");
      return false;
    }
    documentLinkInFlight.current = true;
    const existing = linkReg.items.filter(l => l.agenda_id === childAgendaId);
    const lid = generateId("ADL", linkReg.items.map(l => l.id));
    setDocumentLinkBusy(true);
    try {
      // Read fresh version metadata from the same authorized registry used by the library.
      const [docs, versions] = await Promise.all([
        convayAuth.registry<BoardDocument>("bms.documents", "list"),
        convayAuth.registry<DocumentVersion>("bms.docversions", "list"),
      ]);
      const documents = docs.records.map(r => r.payload);
      const savedVersions = versions.records.map(r => r.payload);
      // Keep the previous library attachment workflow for pre-existing
      // unversioned content. Never represent it as an immutable version.
      // The new composer path must always prove the exact initial content.
      const requirePin = !reportError;
      let versionId: string | undefined;
      let pin: ReturnType<typeof resolveAgendaAttachmentVersion<BoardDocument, DocumentVersion>> | undefined;
      try {
        pin = resolveAgendaAttachmentVersion(docId, documents, savedVersions);
      } catch (error) {
        if (requirePin || !legacyAgendaAttachmentAllowed(docId, documents, savedVersions)) throw error;
      }
      if (pin) {
        const content = pin.document.content_type === "editor"
          ? await documentContentStore.getEditorContent(pin.document.id, pin.versionId)
          : await documentContentStore.getOriginalFile(pin.document.id, pin.versionId);
        if (content !== null) versionId = pin.versionId;
        else if (requirePin || !legacyAgendaAttachmentAllowed(docId, documents, savedVersions)) {
          throw new Error("This version has no saved immutable content. Save a document version in the library before attaching it.");
        }
      }
      const saved = await linkReg.add({
        id: lid, agenda_id: childAgendaId, document_id: docId,
        ...(versionId ? { document_version_id: versionId } : {}),
        linked_at: new Date().toISOString(), linked_by: currentUser.name,
        is_primary: existing.length === 0, display_order: existing.length + 1,
      } as AgendaDocumentLink);
      if (saved !== true) throw new Error("Document link was not saved in SQL.");
      await linkReg.refresh?.();
      await versionReg.refresh?.();
      await docReg.refresh?.();
      if (versionId) toast.success("Document linked.");
      else toast.info("Document linked without a version pin (legacy library content).");
      return true;
    } catch (error) {
      if (reportError) toast.error(error instanceof Error ? error.message : "Unable to link document.");
      await linkReg.refresh?.().catch(() => undefined);
      return false;
    } finally { documentLinkInFlight.current = false; setDocumentLinkBusy(false); }
  }

  async function unlinkDoc(docId: string, childAgendaId: string) {
    if (documentLinkInFlight.current) return;
    const target = agendaBuilderPath(childAgendaId, agendaReg.items);
    if (!target || !agendaBuilderCanEdit(target)) { toast.error("Reopen the agenda before unlinking documents."); return; }
    const link = linkReg.items.find(x => x.agenda_id === childAgendaId && x.document_id === docId);
    if (!link) return;
    documentLinkInFlight.current = true;
    setDocumentLinkBusy(true);
    try {
      const removed = await linkReg.remove(link.id);
      if (removed !== true) throw new Error("Document was not unlinked in SQL.");
      await linkReg.refresh?.();
      toast.success("Document unlinked.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to unlink document.");
      await linkReg.refresh?.().catch(() => undefined);
    } finally { documentLinkInFlight.current = false; setDocumentLinkBusy(false); }
  }

  function toggleDocLink(docId: string) {
    const cid = attachmentAgendaId;
    if (!cid || documentLinkInFlight.current) return;
    if (linkReg.items.some(l => l.agenda_id === cid && l.document_id === docId))
      void unlinkDoc(docId, cid);
    else
      void linkDoc(docId, cid);
  }

  // ── Child reorder / remove ────────────────────────────────────────────────

  async function moveChild(id: string, dir: "up" | "down") {
    if (saving) return;
    const path = agendaBuilderPath(id, agendaReg.items);
    if (!path || path[0]?.id !== parentId || path.length < 2 || !agendaBuilderCanEdit(path)) return;
    const sibs = agendaBuilderSiblings(path[path.length - 2].id, agendaReg.items);
    const idx = sibs.findIndex(c => c.id === id);
    const swi = dir === "up" ? idx - 1 : idx + 1;
    if (idx < 0 || swi < 0 || swi >= sibs.length || !agendaBuilderCanEdit([sibs[swi]])) return;
    setSaving(true);
    try {
      const firstRevision = agendaReg.getRevision?.(id);
      const secondRevision = agendaReg.getRevision?.(sibs[swi].id);
      if (!Number.isSafeInteger(firstRevision) || !Number.isSafeInteger(secondRevision)
        || (firstRevision ?? 0) < 1 || (secondRevision ?? 0) < 1) {
        throw new Error("Agenda order is stale. Refresh before reordering.");
      }
      await convayAuth.applyAgendaBatch([
        { entity_key: "bms.agenda", action: "update", record_id: id,
          expected_revision: firstRevision!, payload: { display_order: swi + 1 } },
        { entity_key: "bms.agenda", action: "update", record_id: sibs[swi].id,
          expected_revision: secondRevision!, payload: { display_order: idx + 1 } },
      ]);
      await agendaReg.refresh?.();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Reorder was not saved.");
      await agendaReg.refresh?.().catch(() => undefined);
    } finally { setSaving(false); }
  }

  async function removeChild(id: string) {
    if (saving) return;
    const child = agendaReg.items.find(a => a.id === id);
    const path = agendaBuilderPath(id, agendaReg.items);
    if (!child || !path || path[0]?.id !== parentId || path.length < 2 || !agendaBuilderCanEdit(path)
      || (savedParent && !EDITABLE_STATUSES.has(savedParent.approval_status))) {
      toast.error("Only editable draft/reopened child agendas may be removed.");
      return;
    }
    if (agendaBuilderHasChildren(id, agendaReg.items)) {
      toast.error("Remove nested descendants before removing this agenda."); return;
    }
    setSaving(true);
    try {
      const linked = linkReg.items.filter(link =>
        link.agenda_id === id || link.agenda_id === child.agenda_id);
      const childRevision = agendaReg.getRevision?.(id);
      const linkRevisions = linked.map(link => ({
        recordId: link.id, expectedRevision: linkReg.getRevision?.(link.id),
      }));
      if (!Number.isSafeInteger(childRevision) || (childRevision ?? 0) < 1 ||
        linkRevisions.some(link => !Number.isSafeInteger(link.expectedRevision) ||
          (link.expectedRevision ?? 0) < 1)) {
        throw new Error("Agenda child or links are stale. Refresh before removing.");
      }
      await convayAuth.deleteAgendaChild(id, childRevision!, linkRevisions.map(link => ({
        recordId: link.recordId, expectedRevision: link.expectedRevision!,
      })));
      await Promise.all([agendaReg.refresh?.(), linkReg.refresh?.()]);
      if (cf.id === id) { setCf({ ...EMPTY_CHILD }); setChildMode(false); setCDirty(false); }
      toast.success("Child agenda removed.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Child agenda was not removed.");
      await Promise.all([
        agendaReg.refresh?.().catch(() => undefined),
        linkReg.refresh?.().catch(() => undefined),
      ]);
    } finally { setSaving(false); }
  }

  // ── Guard child dirty ─────────────────────────────────────────────────────

  function withGuard(action: () => void) {
    if (saving || childWriteInFlight.current || documentLinkInFlight.current || uploaderOpen) return;
    if (cDirty) setPendingFn(() => action);
    else        action();
  }

  // ── Auto-draft: ensure child is persisted before attaching documents ──────
  // Returns the child ID (existing or newly created draft). Returns null when
  // validation fails so the caller can abort.

  async function ensureChildDraft(): Promise<string | null> {
    if (cf.id) {
      if (!agendaReg.items.some(a => a.id === cf.id)) {
        toast.error("Agenda item could not be found. Refresh before attaching documents.");
        return null;
      }
      return cf.id;
    }
    if (!parentId) return null;
    if (!cf.title.trim()) {
      setCErr(e => ({ ...e, title: "Enter a title before attaching documents." }));
      return null;
    }
    // Auto-draft is not real until the SQL-backed registry confirms persistence.
    const cid = await persistChild(parentId);
    if (!cid) return null;
    setCf(p => ({ ...p, id: cid }));
    setCDirty(false);
    pendingChildIdRef.current = cid;
    return cid;
  }

  // The parent and child panels share one acknowledged attachment journey.
  // Never use a child ID left behind by an earlier editor for a parent upload.
  async function ensureAttachmentDraft(): Promise<string | null> {
    if (saving || documentLinkInFlight.current || uploaderOpen) return null;
    if (stage !== "parent") return ensureChildDraft();
    if (parentId) {
      const row = agendaReg.getById(parentId);
      if (!row || !agendaBuilderCanEdit([row])) {
        toast.error("Reopen the parent agenda before attaching documents."); return null;
      }
      return parentId;
    }
    if (!validateParentTitle()) return null;
    setSaving(true);
    try {
      const id = await persistParent("Draft");
      if (id) setPDirty(false);
      return id;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Agenda draft could not be saved.");
      return null;
    } finally { setSaving(false); }
  }

  async function handleOpenUploader() {
    const cid = await ensureAttachmentDraft();
    if (!cid) return;
    uploadTargetRef.current = cid;
    setUploaderOpen(true);
  }

  async function handleOpenPicker() {
    if (pickerOpen) { setPickerOpen(false); return; }
    const cid = await ensureAttachmentDraft();
    if (!cid) return;
    setPickerOpen(true);
  }

  // ── Open child form ───────────────────────────────────────────────────────

  function openChildForm(child: AgendaSubmission | null, underId?: string) {
    const destination = child?.parent_agenda_id ?? underId ?? parentId;
    if (!destination || !parentId) return;
    const path = agendaBuilderPath(destination, agendaReg.items);
    if (!path || path[0]?.id !== parentId || path.length > 2 || !agendaBuilderCanEdit(path)) {
      toast.error("Reopen the parent agenda before changing its children."); return;
    }
    if (child && !agendaBuilderCanEdit([child])) {
      toast.error("Reopen this agenda before editing."); return;
    }
    setChildParentId(destination);
    pendingChildIdRef.current = null;
    if (!child) {
      setCf({ ...EMPTY_CHILD }); setCDirty(false); setCErr({});
    } else {
      const r = child as unknown as Record<string, string>;
      setCf({
        ...readAgendaDecisionContext(child),
        id:                child.id,
        title:             child.agenda_title ?? "",
        details:           child.description ?? "",
        purpose:           child.purpose ?? "For Information",
        presenter_user_id: r.presenter_user_id ?? "",
        duration_mins:     agendaDurationInput(child.estimated_duration),
            priority: child.priority || "Normal",
            voting_required: child.voting_required || "No",
      });
      setCDirty(false); setCErr({});
    }
    setChildMode(true);
    setPickerOpen(false);
  }

  // ── Stage 1 actions ───────────────────────────────────────────────────────

  async function handleSaveDraftParent() {
    if (saving || !validateParentTitle()) return;
    setSaving(true);
    try {
      if (await persistParent("Draft")) setPDirty(false);
    } finally { setSaving(false); }
  }

  async function handleContinue() {
    if (saving || !validateParentFull()) return;
    if (savedParent?.is_temporary) { toast.error("Temporary agenda remains a standalone item. Save Draft, then submit through Temporary Review."); return; }
    setSaving(true);
    try {
      if (await persistParent("Draft")) {
        setPDirty(false);
        setStage("builder"); setPickerOpen(false);
      }
    } finally { setSaving(false); }
  }

  // ── Child actions ─────────────────────────────────────────────────────────

  async function doSaveChild(pid: string): Promise<string | null> {
    if (saving || childWriteInFlight.current || !validateChild()) return null;
    const cid = await persistChild(pid);
    if (cid) { setCDirty(false); setCErr({}); }
    return cid;
  }

  async function handleSaveChild() {
    if (!parentId) return;
    const cid = await doSaveChild(parentId);
    if (cid) { setCf(p => ({ ...p, id: cid })); }
  }

  async function handleSaveAndAddAnother() {
    if (!parentId) return;
    const cid = await doSaveChild(parentId);
    if (!cid) return;
    // Preserve the current editor until the server acknowledges the child save.
    setCf({ ...EMPTY_CHILD }); setCDirty(false); setCErr({}); setPickerOpen(false);
  }

  function handleBackToBuilder() {
    setChildMode(false); setCf({ ...EMPTY_CHILD }); setCDirty(false); setCErr({});
    setPickerOpen(false);
  }

  // ── Builder actions ───────────────────────────────────────────────────────

  async function handleSaveDraftBuilder() {
    if (saving || !validateParentTitle()) return;
    setSaving(true);
    try {
      if (parentId) {
        const saved = await agendaReg.update(parentId, {
          ...parentMetadata(parentId), updated_at: new Date().toISOString(),
        } as never);
        if (saved !== true) {
          toast.error("Agenda draft was not saved. Retry after checking your connection.");
          return;
        }
      }
      setPDirty(false);
      onClose();
    } finally { setSaving(false); }
  }

  async function handleSaveAgenda() {
    if (saving) return;
    if (!parentId || !pf.title.trim()) { setPErr({ title: "Title is required." }); return; }
    if (savedParent && !EDITABLE_STATUSES.has(savedParent.approval_status)) {
      toast.error("Reopen this agenda before changing submitted or approved content."); return;
    }
    if (children.filter(c => !c.archived_at).length === 0) {
      toast.error("Add at least one child agenda before saving.");
      return;
    }
    const incomplete = children.filter(c => !c.archived_at).filter(c => {
      const bare = (c.description ?? "").replace(/<[^>]*>/g, "").trim();
      return !c.agenda_title?.trim() || !bare || !parseDurMin(c.estimated_duration);
    });
    if (incomplete.length > 0) {
      toast.error(
        `${incomplete.length} child agenda${incomplete.length > 1 ? "s are" : " is"} missing required fields (title, discussion details, or duration).`,
      );
      return;
    }
    if (!validateParentFull()) {
      toast.error("Complete all required agenda details before saving.");
      return;
    }
    setSaving(true);
    try {
      const access = readAccessSnapshot();
      if (!access.loaded || access.error) {
        throw new Error("Agenda permissions are not ready. Refresh and retry.");
      }
      const saved = await agendaReg.update(parentId, {
        ...parentMetadata(parentId), updated_at: new Date().toISOString(),
      } as never);
      if (saved !== true) throw new Error("Agenda was not saved. Check permissions or connection and retry.");
      let savedStatus = agendaReg.items.find(a => a.id === parentId)?.approval_status ?? "Draft";
      if (access.is_super_admin) {
        // The server independently verifies actual actor, creator, complete
        // hierarchy and explicit approval-history transitions.
        const confirmed = await finalizeOwnSuperAdminContent("agenda",parentId);
        savedStatus = confirmed.status;
        toast.success("Agenda and child items automatically approved by SQL.");
      }
      await agendaReg.refresh?.();
      setPDirty(false);
      onSaved?.({ agendaId: parentId, status: savedStatus });
      onClose();
    } catch(error) {
      toast.error(error instanceof Error ? error.message : "Agenda approval was not confirmed. Refresh and retry.");
      await agendaReg.refresh?.().catch(() => undefined);
    } finally {
      setSaving(false);
    }
  }

  // ── Close guard ───────────────────────────────────────────────────────────

  function handleClose() {
    if (saving || documentLinkInFlight.current || uploaderOpen) return; // Do not dismiss a pending server write as if it had completed.
    if (pDirty || cDirty) { setShowCloseGuard(true); return; }
    onClose();
  }

  // ── Footer content ────────────────────────────────────────────────────────

  // paddingRight: 52px keeps buttons clear of the floating help widget (bottom-right corner)
  const footerParent = (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", gap: 8 }}>
      <Button variant="ghost" size="sm" onClick={handleClose}>Cancel</Button>
      <div style={{ display: "flex", gap: 8, paddingRight: 52 }}>
        <Button variant="secondary" size="sm" onClick={handleSaveDraftParent} disabled={saving || !pf.title.trim()}>Save Draft</Button>
        {savedParent?.is_temporary ? <Button variant="primary" size="sm" onClick={async()=>{if(saving||!validateParentTitle())return;setSaving(true);try{if(await persistParent("Draft")){setPDirty(false);onClose();}}finally{setSaving(false);}}} disabled={saving}>Save Agenda</Button> : <Button variant="primary" size="sm" onClick={handleContinue} disabled={saving}>Continue to Builder</Button>}
      </div>
    </div>
  );

  const footerChild = (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", gap: 8 }}>
      <Button variant="ghost" size="sm" onClick={() => withGuard(handleBackToBuilder)} disabled={saving}>← Back</Button>
      <div style={{ display: "flex", gap: 8, paddingRight: 52 }}>
        <Button variant="secondary" size="sm" onClick={handleSaveChild} disabled={saving}>Save</Button>
        <Button variant="primary" size="sm" onClick={handleSaveAndAddAnother} disabled={saving}>Save & Add Another</Button>
      </div>
    </div>
  );

  const footerBuilder = (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", gap: 8 }}>
      <Button variant="ghost" size="sm" onClick={handleClose}>Close</Button>
      <div style={{ display: "flex", gap: 8, paddingRight: 52 }}>
        <Button variant="secondary" size="sm" onClick={handleSaveDraftBuilder} disabled={saving}>Save Draft</Button>
        <Button variant="primary" size="sm" onClick={handleSaveAgenda} disabled={saving}>Save Agenda</Button>
      </div>
    </div>
  );

  // ── Derived display ───────────────────────────────────────────────────────

  const previewDoc = previewDocId ? docReg.items.find(d => d.id === previewDocId || d.doc_id === previewDocId) : null;
  const previewVersion = previewDoc && previewVersionId
    ? resolvePinnedAgendaPreview(previewDoc, previewVersionId, versionReg.items) : undefined;
  function openAttachmentPreview(docId: string) {
    const link = linkReg.items.find(l => l.agenda_id === attachmentAgendaId && l.document_id === docId);
    const doc = docReg.items.find(d => d.id === docId || d.doc_id === docId);
    if (!doc) { toast.error("Document is unavailable. Refresh and retry."); return; }
    if (link?.document_version_id && !resolvePinnedAgendaPreview(doc, link.document_version_id, versionReg.items)) {
      toast.error("The attached version is unavailable. Refresh the document library before retrying."); return;
    }
    setPreviewVersionId(link?.document_version_id || undefined);
    setPreviewDocId(doc.id);
  }
  const isChildMode = childMode;

  function renderDocumentAttachments() {
    return (
    <div style={{ borderTop: "1px solid var(--color-border)", paddingTop: "1.25rem" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10, flexWrap: "wrap", gap: 8 }}>
        <span style={{ fontSize: "0.85rem", fontWeight: 700, color: "var(--color-text-primary)" }}>
          Documents {linkedDocIds.length > 0 && <span style={{ fontWeight: 400, color: "var(--color-text-secondary)" }}>({linkedDocIds.length})</span>}
        </span>
        <div style={{ display: "flex", gap: 6 }}>
          <button type="button" onClick={handleOpenUploader} disabled={saving || documentLinkBusy || uploaderOpen}
            style={{ display: "flex", alignItems: "center", gap: 5, padding: "6px 12px", borderRadius: 6, border: "1px solid var(--color-border)", background: "var(--color-card)", cursor: "pointer", fontSize: "0.78rem", fontWeight: 500, color: "var(--color-foreground)" }}>
            <Upload size={12} /> Upload
          </button>
          <button type="button" onClick={handleOpenPicker} disabled={saving || documentLinkBusy || uploaderOpen}
            style={{ display: "flex", alignItems: "center", gap: 5, padding: "6px 12px", borderRadius: 6, border: `1px solid ${pickerOpen ? "var(--color-primary)" : "var(--color-border)"}`, background: pickerOpen ? "color-mix(in srgb, var(--color-primary) 6%, var(--color-card))" : "var(--color-card)", cursor: "pointer", fontSize: "0.78rem", fontWeight: 500, color: pickerOpen ? "var(--color-primary)" : "var(--color-foreground)" }}>
            <BookOpen size={12} /> Library
          </button>
        </div>
      </div>
       {pickerOpen && (
        <DocPickerPanel
          linkedIds={linkedDocIds}
          onToggle={toggleDocLink}
          onPreview={openAttachmentPreview}
          docReg={docReg}
        />
      )}
       {linkedDocIds.length > 0 ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 5, marginTop: pickerOpen ? 10 : 0 }}>
          {linkedDocIds.map(docId => {
            const doc = docReg.items.find(d => d.id === docId || d.doc_id === docId);
            const link = linkReg.items.find(l => l.agenda_id === attachmentAgendaId && l.document_id === docId);
            const pinned = doc && link?.document_version_id ? resolvePinnedAgendaPreview(doc, link.document_version_id, versionReg.items) : undefined;
            return (
              <div key={docId} style={{ display: "flex", alignItems: "center", gap: 10, padding: "9px 12px", border: "1px solid var(--color-border)", borderRadius: 8, background: "var(--color-surface)" }}>
                <FileText size={14} style={{ color: "var(--color-text-secondary)", flexShrink: 0 }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: "0.83rem", fontWeight: 500, color: "var(--color-text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {doc?.doc_name ?? doc?.file_name ?? docId}
                  </div>
                  <div style={{ fontSize: "0.7rem", color: "var(--color-text-secondary)", marginTop: 1 }}>
                    {[doc?.doc_type, doc?.file_format, link?.document_version_id ? (pinned ? `v${pinned.version_number}` : "Attached version unavailable") : "Legacy unpinned attachment", doc?.approval_status].filter(Boolean).join(" · ")}
                  </div>
                </div>
                <button type="button" onClick={() => openAttachmentPreview(docId)} title="Preview"
                  style={{ background: "none", border: "none", cursor: "pointer", padding: "4px", color: "var(--color-text-secondary)", borderRadius: 4, display: "flex" }}>
                  <Eye size={13} />
                </button>
                <button type="button" onClick={() => { const cid = attachmentAgendaId; if (cid) void unlinkDoc(docId, cid); }} title="Unlink"
                  style={{ background: "none", border: "none", cursor: "pointer", padding: "4px", color: "var(--color-text-secondary)", borderRadius: 4, display: "flex" }}>
                  <X size={13} />
                </button>
              </div>
            );
          })}
        </div>
      ) : !pickerOpen && (
        <p style={{ fontSize: "0.78rem", color: "var(--color-text-secondary)", margin: 0, padding: "8px 0" }}>
          No documents attached yet.
        </p>
      )}
    </div>

    );
  }

  // ── Render ────────────────────────────────────────────────────────────────

  return (<>
    <AppModal
      open={open}
      onClose={handleClose}
      fullPage
      title={agendaId ? "Edit Agenda" : "Create Agenda"}
      subtitle={stage === "builder" ? `${parentNum}. ${parentTitle}` : undefined}
      icon={<ClipboardList size={16} />}
      hasUnsavedChanges={false}
      footer={
        stage === "parent" ? footerParent
        : isChildMode      ? footerChild
        : footerBuilder
      }
    >
      {/* ── STAGE 1: Parent details ──────────────────────────────────────── */}
      {stage === "parent" && (
        <div style={{ display: "flex", justifyContent: "center", padding: "2.5rem 1rem 2rem" }}>
          <div style={{ width: "100%", maxWidth: 560 }}>
            <div style={{ marginBottom: "1.75rem" }}>
              <h2 style={{ fontSize: "1.05rem", fontWeight: 700, color: "var(--color-text-primary)", margin: "0 0 5px" }}>Parent Agenda Details</h2>
              <p style={{ fontSize: "0.83rem", color: "var(--color-text-secondary)", margin: 0 }}>
                Add the main agenda details, then organize the discussion into child agenda items.
              </p>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
              {/* Title */}
              <div>
                <AppTextField
                  id="afm-title"
                  label="Agenda Title"
                  value={pf.title}
                  onChange={v => { setPf(p => ({ ...p, title: v })); setPDirty(true); setPErr(e => ({ ...e, title: undefined })); }}
                  required
                  helper="Enter the main subject that will contain the related discussion items."
                  autoComplete="off"
                />
                {pErr.title && <p style={{ color: "#ef4444", fontSize: "0.73rem", margin: "3px 0 0" }}>{pErr.title}</p>}
              </div>

              {/* Original AG-02 metadata, within the approved parent-details stage. */}
              <AppTextField id="afm-reference" label="Agenda Reference" value={pf.reference}
                helper="Optional — the generated agenda ID is used if left blank."
                onChange={v => { setPf(p => ({ ...p, reference: v })); setPDirty(true); }} />
              <div>
                <AppSelectField id="afm-governance-body" label="Governance Body" required
                  value={pf.committee || "— Select Governance Body —"} options={bodyOpts}
                  onChange={v => { setPf(p => ({ ...p, committee: v.startsWith("—") ? "" : v })); setPDirty(true); setPErr(e => ({ ...e, committee: undefined })); }}
                  error={pErr.committee} />
              </div>
              <AppSelectField id="afm-meeting-type" label="Meeting Type" required
                value={pf.meeting_type || "— Select Meeting Type —"}
                options={["— Select Meeting Type —", ...MEETING_TYPES]}
                onChange={v => { setPf(p => ({ ...p, meeting_type: v.startsWith("—") ? "" : v })); setPDirty(true); setPErr(e => ({ ...e, meeting_type: undefined })); }}
                error={pErr.meeting_type} />
              <AppSelectField id="afm-agenda-category" label="Category" required
                value={pf.agenda_category} options={AGENDA_CATEGORIES}
                onChange={v => { setPf(p => ({ ...p, agenda_category: v })); setPDirty(true); setPErr(e => ({ ...e, agenda_category: undefined })); }}
                error={pErr.agenda_category} />
              <AppTextField id="afm-submitting-division" label="Submitting Division" required
                value={pf.submitting_division} error={pErr.submitting_division}
                onChange={v => { setPf(p => ({ ...p, submitting_division: v })); setPDirty(true); setPErr(e => ({ ...e, submitting_division: undefined })); }} />
              <AppTextField id="afm-submitter" label="Submitted By" required readOnly
                value={pf.submitted_by} error={pErr.submitted_by}
                helper="Recorded from the authenticated account; not editable here."
                onChange={() => undefined} />
              <AppSelectField id="afm-presenter" label="Presenter" required
                value={uLabel(pf.presenter_user_id)} options={userNameOpts}
                onChange={v => { setPf(p => ({ ...p, presenter_user_id: uId(v) })); setPDirty(true); setPErr(e => ({ ...e, presenter_user_id: undefined })); }}
                error={pErr.presenter_user_id} />

              {/* Purpose */}
              <div>
                <AppSelectField
                  id="afm-purpose"
                  label="Purpose"
                  value={pf.purpose}
                  onChange={v => { setPf(p => ({ ...p, purpose: v })); setPDirty(true); setPErr(e => ({ ...e, purpose: undefined })); }}
                  options={PURPOSES}
                />
                {pErr.purpose && <p style={{ color: "#ef4444", fontSize: "0.73rem", margin: "3px 0 0" }}>{pErr.purpose}</p>}
              </div>

              <AppSelectField id="afm-priority" label="Priority"
                value={pf.priority} options={Array.from(new Set([...PRIORITIES, pf.priority]))}
                onChange={v => { setPf(p => ({ ...p, priority: v })); setPDirty(true); }} />
              <AppSelectField id="afm-voting" label="Voting Required"
                value={pf.voting_required} options={Array.from(new Set(["Yes", "No", pf.voting_required]))}
                onChange={v => { setPf(p => ({ ...p, voting_required: v })); setPDirty(true); }} />
              <AppTextField id="afm-parent-duration" label="Estimated Duration (minutes)"
                value={pf.duration_mins} inputMode="numeric"
                helper="Optional — time for this agenda itself, excluding child agendas."
                error={pErr.duration_mins}
                onChange={v => { setPf(p => ({ ...p, duration_mins: v })); setPDirty(true); setPErr(e => ({...e, duration_mins: undefined})); }} />

              <AppDateField id="afm-preferred-meeting-date" label="Preferred meeting date"
                value={pf.preferred_meeting_date} error={pErr.preferred_meeting_date}
                helper="Optional preference only — does not schedule a meeting."
                onChange={v => { setPf(p => ({ ...p, preferred_meeting_date: v })); setPDirty(true); setPErr(e => ({ ...e, preferred_meeting_date: undefined })); }} />
              <AppTextArea id="afm-proposed-decision" label="Proposed decision"
                value={pf.proposed_decision} rows={2}
                helper="Optional — the decision being requested from the board."
                onChange={v => { setPf(p => ({ ...p, proposed_decision: v })); setPDirty(true); }} />
              <AppTextArea id="afm-financial-impact" label="Financial impact"
                value={pf.financial_impact} rows={2}
                helper="Optional context only — no accounting transaction is created."
                onChange={v => { setPf(p => ({ ...p, financial_impact: v })); setPDirty(true); }} />

              {/* Background/Summary */}
              <AppTextArea
                id="afm-summary"
                label="Background or Summary"
                value={pf.summary}
                onChange={v => { setPf(p => ({ ...p, summary: v })); setPDirty(true); }}
                rows={3}
                placeholder="Optional — provide context or background for this agenda."
              />

              {/* Owner */}
              <div>
                <AppSelectField
                  id="afm-owner"
                  label="Agenda Owner"
                  value={uLabel(pf.owner_user_id)}
                  onChange={n => { setPf(p => ({ ...p, owner_user_id: uId(n) })); setPDirty(true); setPErr(e => ({ ...e, owner_user_id: undefined })); }}
                  options={userNameOpts}
                />
                {pErr.owner_user_id && <p style={{ color: "#ef4444", fontSize: "0.73rem", margin: "3px 0 0" }}>{pErr.owner_user_id}</p>}
              </div>

              {/* Confidentiality */}
              <div>
                <AppSelectField
                  id="afm-conf"
                  label="Confidentiality"
                  value={pf.confidentiality}
                  onChange={v => { setPf(p => ({ ...p, confidentiality: v })); setPDirty(true); setPErr(e => ({ ...e, confidentiality: undefined })); }}
                  options={CONFIDENTIAL}
                />
                {pErr.confidentiality && <p style={{ color: "#ef4444", fontSize: "0.73rem", margin: "3px 0 0" }}>{pErr.confidentiality}</p>}
              </div>
              {renderDocumentAttachments()}
            </div>
          </div>
        </div>
      )}

      {/* ── STAGE 2: Builder ─────────────────────────────────────────────── */}
      {stage === "builder" && (
        <div style={{ display: "flex", height: "100%", overflow: "hidden" }}>

          {/* ── LEFT: Child list panel ────────────────────────────────── */}
          <aside style={{
            width: 264, flexShrink: 0,
            borderRight: "1px solid var(--color-border)",
            display: "flex", flexDirection: "column", overflow: "hidden",
            background: "var(--color-surface)",
          }}>
            {/* Parent identity */}
            <div style={{ padding: "16px 16px 12px", borderBottom: "1px solid var(--color-border)", flexShrink: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
                <span style={{ fontSize: "0.75rem", fontWeight: 700, color: "var(--color-text-secondary)", letterSpacing: "0.04em", textTransform: "uppercase" }}>
                  {parentNum}.
                </span>
                <p style={{ fontSize: "0.88rem", fontWeight: 700, color: "var(--color-text-primary)", margin: 0, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {parentTitle}
                </p>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                {savedParent && <StatusBadge value={savedParent.approval_status} />}
                {pDirty && <span style={{ fontSize: "0.65rem", fontWeight: 700, color: "#f59e0b", display: "flex", alignItems: "center", gap: 3 }}>● unsaved</span>}
              </div>
              <Button variant="ghost" size="sm" onClick={() => withGuard(() => { setStage("parent"); setPickerOpen(false); })}>
                Edit Parent Details
              </Button>
              {children.length > 0 && (
                <p style={{ fontSize: "0.72rem", color: "var(--color-text-secondary)", margin: "6px 0 0" }}>
                  {children.length} {children.length === 1 ? "child agenda" : "child agendas"}
                  {" · "}{fmtMin(children.reduce((s, c) => s + parseDurMin(c.estimated_duration), 0))} total
                </p>
              )}
            </div>

            {/* Child list */}
            <div style={{ flex: 1, overflowY: "auto", padding: "8px 10px" }}>
              {children.length === 0 && (
                <p style={{ textAlign: "center", padding: "28px 12px", color: "var(--color-text-secondary)", fontSize: "0.8rem", margin: 0, lineHeight: 1.5 }}>
                  No child agendas yet.<br />
                  <span style={{ fontSize: "0.72rem" }}>Click the button below to add one.</span>
                </p>
              )}
              {outlineRows.map(({ item: child, outline, level }) => {
                const path = agendaBuilderPath(child.id, agendaReg.items);
                const sibs = path && path.length > 1 ? agendaBuilderSiblings(path[path.length - 2].id, agendaReg.items) : [];
                const i = sibs.findIndex(c => c.id === child.id);
                const editable = !!path && agendaBuilderCanEdit(path);
                const canMoveUp = editable && i > 0 && agendaBuilderCanEdit([sibs[i - 1]]);
                const canMoveDown = editable && i >= 0 && i < sibs.length - 1 && agendaBuilderCanEdit([sibs[i + 1]]);
                const isSelected = cf.id === child.id && isChildMode;
                const docCt      = linkReg.items.filter(l => l.agenda_id === child.id).length;
                const durMin     = parseDurMin(child.estimated_duration);
                const isMenuOpen = menuChildId === child.id;
                return (
                  <div key={child.id} data-cmenu={child.id} style={{ position: "relative", marginBottom: 4, marginInlineStart: level > 2 ? 12 : 0 }}>
                    <div
                      onClick={() => withGuard(() => openChildForm(child))}
                      style={{
                        border: `1.5px solid ${isSelected ? "var(--color-primary)" : "var(--color-border)"}`,
                        borderRadius: 8, padding: "10px 10px 8px", cursor: "pointer",
                        background: isSelected
                          ? "color-mix(in srgb, var(--color-primary) 8%, var(--color-card))"
                          : "var(--color-card)",
                        transition: "border-color 0.1s, background 0.1s",
                      }}
                    >
                      {/* Number + title row */}
                      <div style={{ display: "flex", alignItems: "flex-start", gap: 6, marginBottom: 5 }}>
                        <div style={{ display: "flex", flexDirection: "column", gap: 1, flexShrink: 0, marginTop: 1 }} onClick={e => e.stopPropagation()}>
                          <button disabled={!canMoveUp || saving} onClick={() => moveChild(child.id, "up")} aria-label="Move up"
                            style={{ background: "none", border: "none", cursor: i === 0 ? "default" : "pointer", padding: "1px", color: i === 0 ? "var(--color-border)" : "var(--color-text-secondary)", display: "flex", borderRadius: 3 }}>
                            <ChevronUp size={10} />
                          </button>
                          <button disabled={!canMoveDown || saving} onClick={() => moveChild(child.id, "down")} aria-label="Move down"
                            style={{ background: "none", border: "none", cursor: i === children.length - 1 ? "default" : "pointer", padding: "1px", color: i === children.length - 1 ? "var(--color-border)" : "var(--color-text-secondary)", display: "flex", borderRadius: 3 }}>
                            <ChevronDown size={10} />
                          </button>
                        </div>
                        <span style={{ fontSize: "0.68rem", fontWeight: 700, color: isSelected ? "var(--color-primary)" : "var(--color-text-secondary)", flexShrink: 0, paddingTop: 2, minWidth: 24 }}>
                          {outline}
                        </span>
                        <span style={{ flex: 1, fontSize: "0.82rem", fontWeight: 600, color: "var(--color-text-primary)", lineHeight: 1.3, wordBreak: "break-word", minWidth: 0 }}>
                          {child.agenda_title || <span style={{ color: "var(--color-text-secondary)", fontStyle: "italic", fontWeight: 400 }}>Untitled</span>}
                        </span>
                        <div onClick={e => e.stopPropagation()}>
                          <button onClick={() => setMenuChildId(isMenuOpen ? null : child.id)} aria-label="Options"
                            style={{ background: "none", border: "none", cursor: "pointer", padding: "2px 3px", color: "var(--color-text-secondary)", borderRadius: 4, display: "flex", opacity: 0.7 }}>
                            <MoreVertical size={12} />
                          </button>
                        </div>
                      </div>
                      {/* Meta row */}
                      <div style={{ display: "flex", alignItems: "center", gap: 8, paddingLeft: 30 }}>
                        <StatusBadge value={child.approval_status} />
                        {durMin > 0 && (
                          <span style={{ fontSize: "0.68rem", color: "var(--color-text-secondary)", display: "flex", alignItems: "center", gap: 2 }}>
                            <Clock size={9} />{fmtMin(durMin)}
                          </span>
                        )}
                        {docCt > 0 && (
                          <span style={{ fontSize: "0.68rem", color: "var(--color-text-secondary)", display: "flex", alignItems: "center", gap: 2 }}>
                            <FileText size={9} />{docCt}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Context menu */}
                    {isMenuOpen && (
                      <div style={{ position: "absolute", top: 4, right: 4, zIndex: 50, background: "var(--color-surface)", border: "1px solid var(--color-border)", borderRadius: 8, padding: "4px 0", boxShadow: "0 6px 20px rgba(0,0,0,0.14)", minWidth: 148 }}
                        onClick={e => e.stopPropagation()}
                      >
                        {[
                          { label: "Edit",      action: () => { withGuard(() => openChildForm(child)); setMenuChildId(null); }, disabled: !editable },
                          ...(level === 2 ? [{ label: "Add Sub-child Agenda", action: () => { withGuard(() => openChildForm(null, child.id)); setMenuChildId(null); }, disabled: !editable }] : []),
                          { label: "Move Up",   action: () => { moveChild(child.id, "up");   setMenuChildId(null); }, disabled: !canMoveUp },
                          { label: "Move Down", action: () => { moveChild(child.id, "down"); setMenuChildId(null); }, disabled: !canMoveDown },
                          { label: "Remove",    action: () => { setRemoveTargetId(child.id); setMenuChildId(null); }, danger: true, disabled: !editable || agendaBuilderHasChildren(child.id, agendaReg.items) },
                        ].map(item => (
                          <button key={item.label} onClick={item.action} disabled={item.disabled}
                            style={{ display: "block", width: "100%", textAlign: "left", background: "none", border: "none",
                              cursor: item.disabled ? "default" : "pointer", padding: "8px 14px",
                              fontSize: "0.82rem", color: (item as { danger?: boolean }).danger ? "#ef4444" : item.disabled ? "var(--color-muted-foreground)" : "var(--color-text-primary)" }}>
                            {item.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
              {/* Spacer so last card isn't flush against Add button */}
              <div style={{ height: 8 }} />
            </div>

            {/* Add Child Agenda — sticky at bottom */}
            <div style={{ padding: "10px 10px 12px", borderTop: "1px solid var(--color-border)", flexShrink: 0 }}>
              <button
                type="button"
                onClick={() => withGuard(() => openChildForm(null))}
                style={{
                  display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
                  width: "100%", padding: "9px 14px", borderRadius: 8,
                  border: `1.5px dashed ${isChildMode && !cf.id ? "var(--color-primary)" : "var(--color-border)"}`,
                  background: isChildMode && !cf.id ? "color-mix(in srgb, var(--color-primary) 5%, transparent)" : "transparent",
                  color: "var(--color-primary)", cursor: "pointer", fontSize: "0.83rem", fontWeight: 600,
                  transition: "all 0.1s",
                }}
              >
                <Plus size={14} />
                Add Child Agenda
              </button>
            </div>
          </aside>

          {/* ── RIGHT / MAIN area ─────────────────────────────────────── */}
          <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>

            {/* Empty state — shown when no child is being edited */}
            {!isChildMode && (
              <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: "3rem 2rem", gap: 14, textAlign: "center", overflowY: "auto" }}>
                <div style={{ width: 56, height: 56, borderRadius: "50%", background: "var(--color-muted)", display: "flex", alignItems: "center", justifyContent: "center" }}>
                  <ClipboardList size={26} strokeWidth={1.5} style={{ opacity: 0.4, color: "var(--color-text-secondary)" }} />
                </div>
                <div>
                  <h3 style={{ fontSize: "1rem", fontWeight: 700, color: "var(--color-text-primary)", margin: "0 0 6px" }}>
                    {children.length === 0 ? "No child agendas added" : "Select a child agenda to edit"}
                  </h3>
                  <p style={{ fontSize: "0.83rem", color: "var(--color-text-secondary)", maxWidth: 300, margin: "0 auto", lineHeight: 1.5 }}>
                    {children.length === 0
                      ? "Break the parent agenda into individual topics that will be discussed."
                      : "Click any item on the left to view and edit it."}
                  </p>
                </div>
                {children.length === 0 && (
                  <Button type="button" variant="primary" size="md" leadingIcon={Plus}
                    onClick={() => withGuard(() => openChildForm(null))}>
                    Add Child Agenda
                  </Button>
                )}
              </div>
            )}

            {/* Child form */}
            {isChildMode && (
              <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>

                {/* Sticky sub-header with breadcrumb */}
                <div style={{
                  padding: "11px 24px 10px", borderBottom: "1px solid var(--color-border)",
                  background: "var(--color-surface)", flexShrink: 0,
                  display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap",
                }}>
                  <span style={{ fontSize: "0.72rem", color: "var(--color-text-secondary)" }}>
                    {agendaId ? "Edit Agenda" : "Create Agenda"}
                  </span>
                  <span style={{ fontSize: "0.72rem", color: "var(--color-text-secondary)" }}>›</span>
                  <span style={{ fontSize: "0.72rem", color: "var(--color-text-secondary)", maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {parentTitle}
                  </span>
                  {isSubChild && <><span aria-hidden="true">›</span><span style={{ fontSize: "0.72rem", color: "var(--color-text-secondary)" }}>{targetPath?.[1]?.agenda_title}</span></>}
                  <span style={{ fontSize: "0.72rem", color: "var(--color-text-secondary)" }}>›</span>
                  <span style={{ fontSize: "0.72rem", fontWeight: 600, color: "var(--color-primary)" }}>
                    {!cf.id ? (isSubChild ? "New Sub-child Agenda" : "New Child Agenda") : (isSubChild ? "Edit Sub-child Agenda" : "Edit Child Agenda")}
                  </span>
                  {!cf.id && (
                    <span style={{ marginLeft: "auto", fontSize: "0.7rem", color: "var(--color-text-secondary)", background: "var(--color-muted)", padding: "2px 8px", borderRadius: 4 }}>
                      Save to attach documents
                    </span>
                  )}
                </div>

                {/* Scrollable form body */}
                <div style={{ flex: 1, overflowY: "auto" }}>
                  <div style={{ maxWidth: 720, margin: "0 auto", padding: "24px 32px 40px" }}>
                    <div style={{ display: "flex", flexDirection: "column", gap: "1.25rem" }}>

                      {/* Title */}
                      <div>
                        <label style={{ fontSize: "0.78rem", fontWeight: 600, color: "var(--color-foreground)", display: "block", marginBottom: 5 }}>
                          Agenda Title <span style={{ color: "#ef4444" }}>*</span>
                        </label>
                        <input
                          id="afm-child-title"
                          type="text"
                          value={cf.title}
                          onChange={e => { setCf(p => ({ ...p, title: e.target.value })); setCDirty(true); setCErr(er => ({ ...er, title: undefined })); }}
                          placeholder="Enter the specific topic that will be discussed."
                          autoComplete="off"
                          style={{
                            width: "100%", borderRadius: 8, padding: "10px 14px",
                            border: `1.5px solid ${cErr.title ? "#ef4444" : "var(--color-border)"}`,
                            background: "var(--color-card)", color: "var(--color-foreground)",
                            fontSize: "0.92rem", outline: "none", fontWeight: 500,
                            boxSizing: "border-box",
                          }}
                        />
                        {cErr.title && <p style={{ color: "#ef4444", fontSize: "0.73rem", margin: "4px 0 0" }}>{cErr.title}</p>}
                      </div>

                      {/* Discussion Details (Tiptap) */}
                      <div>
                        <label style={{ fontSize: "0.78rem", fontWeight: 600, color: "var(--color-foreground)", display: "block", marginBottom: 5 }}>
                          Discussion Details <span style={{ color: "#ef4444" }}>*</span>
                        </label>
                        <ChildRichEditor
                          key={cf.id ?? "new"}
                          value={cf.details}
                          onChange={v => { setCf(p => ({ ...p, details: v })); setCDirty(true); setCErr(e => ({ ...e, details: undefined })); }}
                          placeholder="Describe the background, key discussion points, proposal, or information the board should review."
                        />
                        {cErr.details && <p style={{ color: "#ef4444", fontSize: "0.73rem", margin: "4px 0 0" }}>{cErr.details}</p>}
                      </div>

                      {/* Purpose + Presenter in a 2-col grid */}
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "1rem" }}>
                        <div>
                          <AppSelectField
                            id="afm-child-purpose"
                            label="Purpose"
                            value={cf.purpose}
                            onChange={v => { setCf(p => ({ ...p, purpose: v })); setCDirty(true); setCErr(e => ({ ...e, purpose: undefined })); }}
                            options={PURPOSES}
                          />
                          {cErr.purpose && <p style={{ color: "#ef4444", fontSize: "0.73rem", margin: "4px 0 0" }}>{cErr.purpose}</p>}
                        </div>
                        <AppSelectField
                          id="afm-child-presenter"
                          label="Presenter"
                          value={uLabel(cf.presenter_user_id)}
                          onChange={n => { setCf(p => ({ ...p, presenter_user_id: uId(n) })); setCDirty(true); }}
                          options={userNameOpts}
                        />
                      </div>

                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "1rem" }}>
                        <AppSelectField id="afm-child-priority" label="Priority"
                          value={cf.priority} options={Array.from(new Set([...PRIORITIES, cf.priority]))}
                          onChange={v => { setCf(p => ({ ...p, priority: v })); setCDirty(true); }} />
                        <AppSelectField id="afm-child-voting" label="Voting Required"
                          value={cf.voting_required} options={Array.from(new Set(["Yes", "No", cf.voting_required]))}
                          onChange={v => { setCf(p => ({ ...p, voting_required: v })); setCDirty(true); }} />
                      </div>
                      <AppDateField id="afm-child-preferred-meeting-date" label="Preferred meeting date"
                        value={cf.preferred_meeting_date} error={cErr.preferred_meeting_date}
                        helper="Optional preference only — does not schedule a meeting."
                        onChange={v => { setCf(p => ({ ...p, preferred_meeting_date: v })); setCDirty(true); setCErr(e => ({ ...e, preferred_meeting_date: undefined })); }} />
                      <AppTextArea id="afm-child-proposed-decision" label="Proposed decision"
                        value={cf.proposed_decision} rows={2}
                        onChange={v => { setCf(p => ({ ...p, proposed_decision: v })); setCDirty(true); }} />
                      <AppTextArea id="afm-child-financial-impact" label="Financial impact"
                        value={cf.financial_impact} rows={2}
                        helper="Optional context only — no accounting transaction is created."
                        onChange={v => { setCf(p => ({ ...p, financial_impact: v })); setCDirty(true); }} />
                      {/* Duration */}
                      <div>
                        <label style={{ fontSize: "0.78rem", fontWeight: 600, color: "var(--color-foreground)", display: "block", marginBottom: 5 }}>
                          Estimated Duration <span style={{ color: "#ef4444" }}>*</span>
                        </label>
                        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                          <input
                            id="afm-child-duration"
                            type="number" min={1} max={480}
                            value={cf.duration_mins}
                            onChange={e => { setCf(p => ({ ...p, duration_mins: e.target.value })); setCDirty(true); setCErr(er => ({ ...er, duration: undefined })); }}
                            placeholder="30"
                            style={{
                              width: 100, borderRadius: 8, padding: "9px 12px",
                              border: `1.5px solid ${cErr.duration ? "#ef4444" : "var(--color-border)"}`,
                              background: "var(--color-card)", color: "var(--color-foreground)",
                              fontSize: "0.88rem", outline: "none", textAlign: "center",
                            }}
                          />
                          <span style={{ fontSize: "0.85rem", color: "var(--color-text-secondary)" }}>minutes</span>
                          {cf.duration_mins && parseInt(cf.duration_mins, 10) > 0 && (
                            <span style={{ fontSize: "0.78rem", color: "var(--color-text-secondary)", background: "var(--color-muted)", padding: "3px 8px", borderRadius: 4 }}>
                              = {fmtMin(parseInt(cf.duration_mins, 10))}
                            </span>
                          )}
                        </div>
                        {cErr.duration && <p style={{ color: "#ef4444", fontSize: "0.73rem", margin: "4px 0 0" }}>{cErr.duration}</p>}
                      </div>

                      {renderDocumentAttachments()}
                    </div>
                  </div>
                </div>

              </div>
            )}
          </div>
        </div>
      )}
    </AppModal>

    {/* Document preview */}
    {previewDocId && (!previewVersionId || previewVersion) && (
      <UnifiedDocumentViewer
        source={{ kind: "stored", documentId: previewDocId, versionId: previewVersionId }}
        title={previewDoc?.doc_name ?? previewDoc?.file_name ?? previewDocId}
        version={previewVersionId ? previewVersion?.version_number : previewDoc?.version}
        documentId={previewDocId}
        mimeType={previewDoc?.mime_type}
        fileName={previewDoc?.file_name}
        onClose={() => { setPreviewDocId(null); setPreviewVersionId(undefined); }}
      />
    )}

    {/* Upload new document */}
    <DocumentComposerModal
      open={uploaderOpen}
      onClose={() => { setUploaderOpen(false); uploadTargetRef.current = null; }}
      initialSource="upload"
      sourceModule="agenda"
      initialAgendaId={uploadTargetRef.current ?? attachmentAgendaId ?? null}
      onCreated={async docId => {
        try {
          const cid = uploadTargetRef.current;
          await requireAgendaDocumentLinkAck(docId, cid, (documentId, agendaId) =>
            linkDoc(documentId, agendaId, false));
        } finally {
          // A successfully saved document stays in the library even if linking
          // fails; closing the composer exposes the existing retry picker.
          setUploaderOpen(false); uploadTargetRef.current = null;
        }
      }}
    />

    {/* Close guard — unsaved parent or child changes */}
    {showCloseGuard && (
      <AppModal
        open
        title="Unsaved Changes"
        size="sm"
        onClose={() => setShowCloseGuard(false)}
        footer={
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flex: 1 }}>
            <Button variant="ghost" size="sm" onClick={() => setShowCloseGuard(false)}>Stay Here</Button>
            <Button variant="destructive-subtle" size="sm"
              onClick={() => { setShowCloseGuard(false); onClose(); }}>
              Discard &amp; Close
            </Button>
          </div>
        }
      >
        <p style={{ fontSize: "0.83rem", color: "var(--color-text-secondary)", margin: 0 }}>
          You have unsaved changes. Close now and they will be lost.
        </p>
      </AppModal>
    )}

    {/* Remove child agenda confirmation */}
    {removeTargetId && (
      <AppModal
        open
        title="Remove Child Agenda?"
        size="sm"
        onClose={() => setRemoveTargetId(null)}
        footer={
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flex: 1 }}>
            <Button variant="ghost" size="sm" onClick={() => setRemoveTargetId(null)}>Cancel</Button>
            <Button variant="destructive-subtle" size="sm"
              onClick={() => { removeChild(removeTargetId); setRemoveTargetId(null); }}>
              Remove
            </Button>
          </div>
        }
      >
        <p style={{ fontSize: "0.83rem", color: "var(--color-text-secondary)", margin: 0 }}>
          This child agenda and its document links will be removed. The documents themselves remain in the library.
        </p>
      </AppModal>
    )}

    {/* Unsaved child changes guard */}
    {pendingFn && (
      <AppModal
        open
        title="Unsaved Changes"
        size="sm"
        onClose={() => setPendingFn(null)}
        footer={
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flex: 1 }}>
            <Button variant="ghost" size="sm" onClick={() => setPendingFn(null)}>Stay Here</Button>
            <Button variant="secondary" size="sm"
              style={{ color: "#ef4444", borderColor: "#ef4444" }}
              onClick={() => { setCDirty(false); const fn = pendingFn; setPendingFn(null); fn(); }}>
              Discard Changes
            </Button>
            <Button variant="primary" size="sm"
              disabled={saving}
              onClick={async () => {
                if (!parentId) return;
                const cid = await doSaveChild(parentId);
                if (!cid) return; // Stay on this item and preserve unsaved edits.
                const fn = pendingFn;
                setPendingFn(null);
                fn?.();
              }}>
              Save and Continue
            </Button>
          </div>
        }
      >
        <p style={{ fontSize: "0.83rem", color: "var(--color-text-secondary)", margin: 0 }}>
          This child agenda has unsaved changes. Save them before continuing, or discard and proceed.
        </p>
      </AppModal>
    )}
  </>);
}
