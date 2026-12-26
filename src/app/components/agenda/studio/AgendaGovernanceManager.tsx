import React, { useState } from "react";
import { AppModal } from "../../modals/AppModal";
import { AppTextField } from "../../forms/AppTextField";
import { AppSelectField } from "../../forms/AppSelectField";
import { Button } from "../../buttons/Button";
import type { AgendaGovernanceAction, AgendaGovernanceCatalog } from "./agendaGovernanceApi";
import type { AgendaUiLocale } from "./agendaLocalization";

const BODY_TYPES = ["Board", "Committee", "Sub-Committee", "Advisory Panel", "Working Group"];
const ROLES = [
  { value: "member", en: "Member", bn: "সদস্য" },
  { value: "chair", en: "Chair", bn: "সভাপতি" },
  { value: "vice_chair", en: "Vice chair", bn: "সহসভাপতি" },
  { value: "secretary", en: "Secretary", bn: "সচিব" },
  { value: "observer", en: "Observer", bn: "পর্যবেক্ষক" },
  { value: "alternate", en: "Alternate", bn: "বিকল্প" },
];

export function AgendaGovernanceManager({ open, onClose, catalog, onRequest, locale }: {
  open: boolean;
  onClose: () => void;
  catalog: AgendaGovernanceCatalog | null;
  onRequest: (request: AgendaGovernanceAction) => Promise<AgendaGovernanceCatalog>;
  locale: AgendaUiLocale;
}) {
  const tr = (en: string, bn: string) => locale === "bn" ? bn : en;
  const [mode, setMode] = useState<"create" | "member">("create");
  const [name, setName] = useState("");
  const [type, setType] = useState("Board");
  const [body, setBody] = useState("");
  const [user, setUser] = useState("");
  const [role, setRole] = useState("member");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);

  async function save() {
    setBusy(true);
    setMessage("");
    try {
      const result = await onRequest(mode === "create"
        ? { action: "create_body", name: name.trim(), type }
        : { action: "add_member", body, user, role });
      setFailed(false);
      if (mode === "create") {
        setName("");
        setBody(result.changed_body_id ?? "");
        setMode("member");
        setMessage(tr("Body created. Add its members below.", "পর্ষদ তৈরি হয়েছে। নিচে সদস্য যোগ করুন।"));
      } else {
        setUser("");
        setMessage(tr("Member added.", "সদস্য যোগ করা হয়েছে।"));
      }
    } catch (e) {
      setFailed(true);
      setMessage(e instanceof Error ? e.message : tr("Could not save.", "সংরক্ষণ করা যায়নি।"));
    } finally { setBusy(false); }
  }
  return (
    <AppModal open={open} onClose={onClose} size="md"
      title={tr("Manage agenda governance", "এজেন্ডার পর্ষদ পরিচালনা")}
      footer={<div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
        <Button variant="ghost" onClick={onClose}>{tr("Close", "বন্ধ")}</Button>
        <Button loading={busy} disabled={!catalog?.can_manage || (mode === "create" ? !name.trim() : !body || !user)}
          onClick={() => void save()}>{mode === "create" ? tr("Create body", "পর্ষদ তৈরি") : tr("Add member", "সদস্য যোগ")}</Button>
      </div>}>
      <div style={{ display: "grid", gap: 16 }}>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant={mode === "create" ? "primary" : "secondary"} size="sm"
            onClick={() => { setMode("create"); setMessage(""); }}>{tr("Create body", "পর্ষদ তৈরি")}</Button>
          <Button variant={mode === "member" ? "primary" : "secondary"} size="sm"
            onClick={() => { setMode("member"); setMessage(""); }}>{tr("Add member", "সদস্য যোগ")}</Button>
        </div>
        {mode === "create" ? <>
          <AppTextField id="agenda-governance-name" label={tr("Body name", "পর্ষদের নাম")}
            value={name} onChange={setName} maxLength={180} required />
          <AppSelectField id="agenda-governance-type" label={tr("Body type", "পর্ষদের ধরন")}
            value={type} onChange={setType} options={BODY_TYPES} required />
        </> : <>
          <AppSelectField id="agenda-governance-body" label={tr("Governance body", "পর্ষদ")}
            value={body} onChange={setBody}
            options={(catalog?.managed_bodies ?? []).map(b => ({ value: b.id, label: b.name }))}
            emptyMessage={tr("Create a body first", "আগে একটি পর্ষদ তৈরি করুন")} required />
          <AppSelectField id="agenda-governance-member" label={tr("Company member", "প্রতিষ্ঠানের সদস্য")}
            value={user} onChange={setUser}
            options={(catalog?.members ?? []).map(u => ({ value: u.id, label: u.name }))}
            emptyMessage={tr("No active company members", "কোনো সক্রিয় সদস্য নেই")} required />
          <AppSelectField id="agenda-governance-role" label={tr("Body role", "পর্ষদের ভূমিকা")}
            value={role} onChange={setRole}
            options={ROLES.map(r => ({ value: r.value, label: r[locale] }))} required />
        </>}
        {message && <p role={failed ? "alert" : "status"}>{message}</p>}
      </div>
    </AppModal>
  );
}
