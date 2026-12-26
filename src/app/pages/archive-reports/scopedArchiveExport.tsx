import React from "react";
import { createPortal } from "react-dom";
import { convayAuth } from "../../services/supabase/convayAuth";

export type ArchivePurpose = "export" | "print";
type Scalar = string | number | boolean;
type Fields = Record<string, Scalar>;
type ArchiveRow = { id: string; revision: number; fields: Fields };
type ArchiveSection = { key: string; label: string; records: ArchiveRow[] };
type ArchiveEvent = { event_id: string; entity: string; id: string; revision: string | null; action: string; at: string };
export type ArchiveSnapshot = {
  id: string; tenant_id: string | null; revision: number; updated_at: string;
  meeting: Fields; sections: ArchiveSection[]; audit_events: ArchiveEvent[];
  audit_available: boolean; restricted_sections: string[]; unresolved_agenda_links: number; fingerprint: string;
};
const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const fields = (v: unknown): v is Fields => object(v) && Object.values(v).every(x =>
  typeof x === "string" || typeof x === "boolean" || typeof x === "number" && Number.isFinite(x));
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === "string");
const integer = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

export async function fetchArchiveSnapshot(id: string, purpose: ArchivePurpose): Promise<ArchiveSnapshot> {
  if (!id || id.length > 180) throw new Error("Invalid meeting record ID.");
  const response = await convayAuth.authenticatedRequest("/rest/v1/rpc/convay_archive_record_snapshot", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ p_record_id: id, p_purpose: purpose }),
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(object(data) && typeof data.message === "string" ? data.message : "Archive output unavailable.");
  if (!object(data) || data.id !== id || !(data.tenant_id === null || typeof data.tenant_id === "string") ||
    !integer(data.revision) || typeof data.updated_at !== "string" || !fields(data.meeting) ||
    typeof data.fingerprint !== "string" || !/^[0-9a-f]{32}$/.test(data.fingerprint) ||
    !Array.isArray(data.sections) || data.sections.some(s => !object(s) || typeof s.key !== "string" ||
      typeof s.label !== "string" || !Array.isArray(s.records) || s.records.some(r => !object(r) ||
        typeof r.id !== "string" || !integer(r.revision) || !fields(r.fields))) ||
    !Array.isArray(data.audit_events) || data.audit_events.some(e => !object(e) ||
      !["event_id", "entity", "id", "action", "at"].every(k => typeof e[k] === "string") ||
      !(e.revision === null || typeof e.revision === "string")) ||
    typeof data.audit_available !== "boolean" || !strings(data.restricted_sections) ||
    !integer(data.unresolved_agenda_links)) throw new Error("Invalid archive output.");
  return data as ArchiveSnapshot;
}

const labels: Record<string, [string, string]> = {
  title: ["Meeting record", "সভা রেকর্ড"], export: ["Export record", "রেকর্ড রপ্তানি"], print: ["Print record", "রেকর্ড মুদ্রণ"],
  preparing: ["Preparing authorized record…", "অনুমোদিত রেকর্ড প্রস্তুত হচ্ছে…"],
  overview: ["Meeting overview", "সভার সংক্ষিপ্ত বিবরণ"], audit: ["Recorded audit events", "নথিভুক্ত নিরীক্ষা ঘটনা"],
  restricted: ["Some sections are unavailable with your permissions", "আপনার অনুমতিতে কিছু বিভাগ পাওয়া যাচ্ছে না"],
  unresolved: ["Some linked agendas could not be verified or accessed", "কিছু সংযুক্ত আলোচ্যসূচি যাচাই বা দেখা যায়নি"],
  snapshot: ["Source record revision", "মূল রেকর্ডের সংশোধন"], updated: ["Last updated", "সর্বশেষ হালনাগাদ"],
  Participants: ["Participants", "অংশগ্রহণকারী"], Attendance: ["Attendance", "উপস্থিতি"],
  "Quorum history": ["Quorum history", "কোরামের ইতিহাস"], Motions: ["Motions", "প্রস্তাব"],
  Decisions: ["Decisions", "সিদ্ধান্ত"], Resolutions: ["Resolutions", "অনুমোদিত সিদ্ধান্ত"],
  Actions: ["Actions", "করণীয়"], Minutes: ["Minutes", "কার্যবিবরণী"],
  "Agenda links": ["Agenda links", "আলোচ্যসূচির সংযোগ"], Documents: ["Documents", "নথি"], Agendas: ["Agendas", "আলোচ্যসূচি"],
  meeting_id: ["Meeting ID", "সভার আইডি"], meeting_title: ["Meeting title", "সভার শিরোনাম"],
  committee: ["Committee", "কমিটি"], governance_body: ["Governance body", "পরিচালনা পর্ষদ"],
  meeting_type: ["Meeting type", "সভার ধরন"], meeting_date: ["Meeting date", "সভার তারিখ"],
  start_time: ["Start time", "শুরুর সময়"], end_time: ["End time", "শেষের সময়"], time_zone: ["Time zone", "সময় অঞ্চল"],
  mode: ["Mode", "ধরন"], meeting_mode: ["Meeting mode", "সভার ধরন"], venue: ["Venue", "স্থান"],
  chairperson: ["Chairperson", "সভাপতি"], secretary: ["Secretary", "সচিব"],
  company_secretary: ["Company secretary", "কোম্পানি সচিব"], purpose: ["Purpose", "উদ্দেশ্য"],
  description: ["Description", "বিবরণ"], confidentiality: ["Confidentiality", "গোপনীয়তা"],
  approval_status: ["Approval status", "অনুমোদনের অবস্থা"], participant_id: ["Participant ID", "অংশগ্রহণকারী আইডি"],
  name: ["Name", "নাম"], participant_name: ["Participant name", "অংশগ্রহণকারীর নাম"], designation: ["Designation", "পদবি"],
  organization: ["Organization", "প্রতিষ্ঠান"], role: ["Role", "ভূমিকা"], rsvp_status: ["RSVP status", "সাড়া প্রদানের অবস্থা"],
  attendance_status: ["Attendance status", "উপস্থিতির অবস্থা"], attendance_id: ["Attendance ID", "উপস্থিতি আইডি"],
  check_in_time: ["Check-in", "প্রবেশের সময়"], check_out_time: ["Check-out", "প্রস্থানের সময়"],
  attendance_mode: ["Attendance mode", "উপস্থিতির ধরন"], quorum_eligible: ["Quorum eligible", "কোরামে গণনাযোগ্য"],
  signed: ["Signed", "স্বাক্ষরিত"], event_id: ["Event ID", "ঘটনার আইডি"], event_type: ["Event type", "ঘটনার ধরন"],
  quorum_required: ["Quorum required", "প্রয়োজনীয় কোরাম"], quorum_present: ["Quorum present", "উপস্থিত কোরাম"],
  quorum_met: ["Quorum met", "কোরাম পূরণ"], recorded_at: ["Recorded at", "নথিভুক্ত সময়"], recorded_by: ["Recorded by", "নথিভুক্তকারী"],
  agenda_id: ["Agenda ID", "আলোচ্যসূচি আইডি"], agenda_title: ["Agenda title", "আলোচ্যসূচির শিরোনাম"],
  agenda_item: ["Agenda item", "আলোচ্য বিষয়"], agenda_reference: ["Agenda reference", "আলোচ্যসূচির রেফারেন্স"],
  agenda_category: ["Agenda category", "আলোচ্যসূচির বিভাগ"], display_order: ["Display order", "প্রদর্শনের ক্রম"],
  proposed_decision: ["Proposed decision", "প্রস্তাবিত সিদ্ধান্ত"], approved_version_no: ["Approved version", "অনুমোদিত সংস্করণ"],
  approved_content_sha256: ["Approved content hash", "অনুমোদিত বিষয়বস্তুর হ্যাশ"], parent_agenda_id: ["Parent agenda", "মূল আলোচ্যসূচি"],
  root_id: ["Root ID", "মূল আইডি"], motion_id: ["Motion ID", "প্রস্তাব আইডি"], motion_title: ["Motion title", "প্রস্তাবের শিরোনাম"],
  motion_text: ["Motion text", "প্রস্তাবের বিবরণ"], proposed_by: ["Proposed by", "প্রস্তাবক"], seconded_by: ["Seconded by", "সমর্থনকারী"],
  status: ["Status", "অবস্থা"], votes_for: ["Votes for", "পক্ষে ভোট"], votes_against: ["Votes against", "বিপক্ষে ভোট"],
  abstentions: ["Abstentions", "বিরত ভোট"], created_at: ["Created at", "তৈরির সময়"],
  decision_id: ["Decision ID", "সিদ্ধান্ত আইডি"], decision_title: ["Decision title", "সিদ্ধান্তের শিরোনাম"],
  decision_reference: ["Decision reference", "সিদ্ধান্তের রেফারেন্স"], source_meeting: ["Source meeting", "মূল সভা"],
  decision_type: ["Decision type", "সিদ্ধান্তের ধরন"], decision_owner: ["Decision owner", "সিদ্ধান্তের দায়িত্বপ্রাপ্ত"],
  effective_date: ["Effective date", "কার্যকর তারিখ"], implementation_deadline: ["Implementation deadline", "বাস্তবায়নের শেষ তারিখ"],
  financial_impact: ["Financial impact", "আর্থিক প্রভাব"], implementation_status: ["Implementation status", "বাস্তবায়নের অবস্থা"],
  resolution_id: ["Resolution ID", "অনুমোদিত সিদ্ধান্ত আইডি"], resolution_title: ["Resolution title", "অনুমোদিত সিদ্ধান্তের শিরোনাম"],
  resolution_reference: ["Resolution reference", "অনুমোদিত সিদ্ধান্তের রেফারেন্স"], resolution_text: ["Resolution text", "অনুমোদিত সিদ্ধান্তের বিবরণ"],
  resolution_type: ["Resolution type", "অনুমোদিত সিদ্ধান্তের ধরন"], source_decision: ["Source decision", "মূল সিদ্ধান্ত"],
  source_motion: ["Source motion", "মূল প্রস্তাব"], source_vote: ["Source vote", "মূল ভোট"], vote_result: ["Vote result", "ভোটের ফল"],
  action_id: ["Action ID", "করণীয় আইডি"], action_title: ["Action title", "করণীয় শিরোনাম"],
  assigned_to: ["Assigned to", "দায়িত্বপ্রাপ্ত"], action_owner: ["Action owner", "করণীয় মালিক"], priority: ["Priority", "অগ্রাধিকার"],
  due_date: ["Due date", "শেষ তারিখ"], completion_date: ["Completion date", "সমাপ্তির তারিখ"], progress: ["Progress", "অগ্রগতি"],
  completion_status: ["Completion status", "সমাপ্তির অবস্থা"], action_status: ["Action status", "করণীয় অবস্থা"],
  minutes_id: ["Minutes ID", "কার্যবিবরণী আইডি"], version: ["Version", "সংস্করণ"], minutes_template: ["Minutes template", "কার্যবিবরণীর টেমপ্লেট"],
  minute_taker: ["Minute taker", "কার্যবিবরণী লেখক"], co_authors: ["Co-authors", "সহলেখক"],
  quorum_statement: ["Quorum statement", "কোরাম বিবৃতি"], discussion_summary: ["Discussion summary", "আলোচনার সারাংশ"],
  notes: ["Notes", "নোট"], next_meeting_date: ["Next meeting date", "পরবর্তী সভার তারিখ"], closing_time: ["Closing time", "সমাপ্তির সময়"],
  doc_id: ["Document ID", "নথির আইডি"], doc_name: ["Document name", "নথির নাম"], document_title: ["Document title", "নথির শিরোনাম"],
  doc_number: ["Document number", "নথির নম্বর"], doc_type: ["Document type", "নথির ধরন"], current_version_id: ["Current version ID", "বর্তমান সংস্করণ আইডি"],
  event: ["Event", "ঘটনা"], entity: ["Entity", "রেকর্ডের ধরন"], action: ["Action", "কার্যক্রম"], at: ["Time", "সময়"],
};
export function archiveLabel(key: string, language: "en" | "bn"): string {
  return labels[key]?.[language === "bn" ? 1 : 0] ?? key.replace(/_/g, " ").replace(/^./, c => c.toUpperCase());
}
const escape = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, c => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[c] ?? c));
function entries(fields: Fields, lang: "en" | "bn") {
  return Object.entries(fields).filter(([, value]) => value !== "").map(([key, value]) => [archiveLabel(key, lang), String(value)] as const);
}
function fieldHtml(fields: Fields, lang: "en" | "bn") {
  return "<dl>" + entries(fields, lang).map(([k, v]) => "<dt>" + escape(k) + "</dt><dd>" + escape(v) + "</dd>").join("") + "</dl>";
}
function notes(s: ArchiveSnapshot, lang: "en" | "bn") {
  return [
    ...(s.restricted_sections.length ? [archiveLabel("restricted", lang) + ": " + s.restricted_sections.map(k => archiveLabel(k, lang)).join(", ")] : []),
    ...(s.unresolved_agenda_links ? [archiveLabel("unresolved", lang) + " (" + s.unresolved_agenda_links + ")"] : []),
  ];
}
export function buildArchiveRecordHtml(s: ArchiveSnapshot, lang: "en" | "bn"): string {
  const label = (k: string) => escape(archiveLabel(k, lang));
  const sections = s.sections.map(section => "<section><h2>" + label(section.label) + "</h2>" +
    section.records.map(r => "<article><h3>" + escape(r.id) + "</h3>" + fieldHtml(r.fields, lang) + "</article>").join("") + "</section>").join("");
  const audit = s.audit_available ? "<section><h2>" + label("audit") + "</h2>" +
    s.audit_events.map(e => fieldHtml({ event: e.event_id, entity: e.entity, action: e.action, at: e.at,
      ...(e.revision ? { version: e.revision } : {}) }, lang)).join("") + "</section>" : "";
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>${label("title")}</title>
<style>body{font:15px/1.5 system-ui,"Noto Sans Bengali",sans-serif;color:#202938;max-width:900px;margin:24px auto;padding:0 20px}h1{font-size:24px}h2{font-size:19px;margin-top:25px}h3{font-size:16px}dl{display:grid;grid-template-columns:minmax(120px,1fr) 3fr;gap:6px 12px}dt{font-weight:600}dd{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}article{border-top:1px solid #ccc;break-inside:avoid}@media print{body{max-width:none;margin:0}}</style></head><body>
<h1>${label("title")}</h1><p>${label("snapshot")} ${escape(s.revision)} · ${label("updated")} ${escape(s.updated_at)}</p>
<h2>${label("overview")}</h2>${fieldHtml(s.meeting, lang)}${sections}${audit}
${notes(s, lang).map(n => "<p>" + escape(n) + "</p>").join("")}</body></html>`;
}
export function downloadArchiveRecord(s: ArchiveSnapshot, lang: "en" | "bn") {
  const url = URL.createObjectURL(new Blob([buildArchiveRecordHtml(s, lang)], { type: "text/html;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url; link.download = "convay-record-" + (s.id.replace(/[^\p{L}\p{N}_.-]+/gu, "-") || "meeting") + ".html";
  document.body.appendChild(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function ArchiveRecordPrint({ snapshot: s, language: lang }: { snapshot: ArchiveSnapshot; language: "en" | "bn" }) {
  const label = (k: string) => archiveLabel(k, lang);
  const table = (f: Fields) => <dl>{entries(f, lang).map(([k, v], i) => <React.Fragment key={i}><dt>{k}</dt><dd>{v}</dd></React.Fragment>)}</dl>;
  return createPortal(<section id="convay-archive-print" lang={lang}>
    <style>{`#convay-archive-print{display:none}@media print{
      body > *:not(#convay-archive-print){display:none!important}
      #convay-archive-print{display:block!important;color:#202938;background:white;font:12pt/1.5 system-ui,"Noto Sans Bengali",sans-serif}
      #convay-archive-print dl{display:grid;grid-template-columns:minmax(120px,1fr) 3fr;gap:4pt 10pt}
      #convay-archive-print dt{font-weight:600}#convay-archive-print dd{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
      #convay-archive-print article{border-top:1px solid #ccc;break-inside:avoid}
    }`}</style>
    <h1>{label("title")}</h1><p>{label("snapshot")} {s.revision} · {label("updated")} {s.updated_at}</p>
    <h2>{label("overview")}</h2>{table(s.meeting)}
    {s.sections.map(section => <section key={section.key}><h2>{label(section.label)}</h2>
      {section.records.map(r => <article key={r.id}><h3>{r.id}</h3>{table(r.fields)}</article>)}</section>)}
    {s.audit_available && <section><h2>{label("audit")}</h2>{s.audit_events.map(e =>
      <article key={e.event_id}>{table({ event: e.event_id, entity: e.entity, action: e.action, at: e.at,
        ...(e.revision ? { version: e.revision } : {}) })}</article>)}</section>}
    {notes(s, lang).map(n => <p key={n}>{n}</p>)}
  </section>, document.body);
}
