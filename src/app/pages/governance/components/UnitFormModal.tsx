import React, { useCallback, useMemo, useRef, useState } from "react";
import { Building2, CheckCircle, GitBranch, Users } from "lucide-react";
import type { OrgUnit } from "../../../data/boardMeetingData";
import type { BmsUser } from "../../../data/bmsUsers";
import {
  buildPathLabel, detectCycle, validateParentType,
  PHASE1_UNIT_TYPES, VALID_PARENT_TYPES,
} from "../../../utils/orgHierarchy";
import {
  validateOrgUnitFormStep, firstInvalidOrgUnitStep, type UnitFormValues,
} from "../orgUnitFormValidation";
import { AppTextField } from "../../../components/forms/AppTextField";
import { AppSelectField } from "../../../components/forms/AppSelectField";
import { AppTextArea } from "../../../components/forms/AppTextArea";
import { AppModal } from "../../../components/modals/AppModal";
import { SConfirmModal } from "../../../components/modals/SConfirmModal";
import { PrimaryButton } from "../../../components/buttons/PrimaryButton";
import { SecondaryButton } from "../../../components/buttons/SecondaryButton";

const PHASE1_TYPES = [...PHASE1_UNIT_TYPES];
const FORM_STEPS = ["Unit Type", "Basic Info", "Parent & Path", "Leadership", "Review"];

export interface UnitFormModalProps {
  editUnit?: OrgUnit;
  defaultParentId?: string;
  allUnits: OrgUnit[];
  users: BmsUser[];
  onConfirm: (values: UnitFormValues) => Promise<boolean>;
  onClose: () => void;
}

export function UnitFormModal({
  editUnit,
  defaultParentId,
  allUnits,
  users,
  onConfirm,
  onClose,
}: UnitFormModalProps) {
  const [step, setStep] = useState(0);
  const [vals, setVals] = useState<UnitFormValues>({
    unit_type:          editUnit?.unit_type ?? "",
    unit_name:          editUnit?.unit_name ?? "",
    code:               editUnit?.code ?? "",
    description:        editUnit?.description ?? "",
    phone:              editUnit?.phone ?? "",
    email:              editUnit?.email ?? "",
    address:            editUnit?.address ?? "",
    parent_unit_id:     editUnit?.parent_unit_id ?? defaultParentId ?? "",
    effective_start_at: editUnit?.effective_start_at ?? "",
    head_user_id:       editUnit?.head_user_id ?? "",
    deputy_user_id:     editUnit?.deputy_user_id ?? "",
    status:             (editUnit?.status === "Active" ? "Active" : "Draft") as "Draft" | "Active",
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const saveInFlight = useRef(false);
  const originalValues = useRef(vals);

  const set = useCallback(<K extends keyof UnitFormValues>(k: K, v: UnitFormValues[K]) => {
    setVals(prev => ({ ...prev, [k]: v }));
    setErrors(prev => { const n = { ...prev }; delete n[k]; return n; });
  }, []);

  const parentOptions = useMemo(() => {
    if (!vals.unit_type) return [];
    const validParentTypes = VALID_PARENT_TYPES[vals.unit_type] ?? [];
    if (validParentTypes.length === 0) return [];
    const excludeId = editUnit?.id ?? "";
    return allUnits.filter(u =>
      validParentTypes.includes(u.unit_type) &&
      (u.status === "Active" || u.status === "Draft") &&
      u.id !== excludeId &&
      !detectCycle(excludeId, u.id, allUnits),
    );
  }, [vals.unit_type, allUnits, editUnit?.id]);

  const selectedParent = allUnits.find(u => u.id === vals.parent_unit_id);
  const futurePath = useMemo(() => {
    if (!vals.parent_unit_id) return vals.unit_name || "New Unit";
    const parentPath = buildPathLabel(vals.parent_unit_id, allUnits);
    return `${parentPath} › ${vals.unit_name || "New Unit"}`;
  }, [vals.parent_unit_id, vals.unit_name, allUnits]);

  const activeUsers = users.filter(u => u.account_status === "active");

  function validateStep(s: number): boolean {
    const found = validateOrgUnitFormStep(s, vals, allUnits, users, editUnit);
    setErrors(found);
    return Object.keys(found).length === 0;
  }
  function nextStep() { if (step < FORM_STEPS.length - 1 && validateStep(step)) setStep(s => s + 1); }
  function prevStep() { setErrors({}); setStep(s => Math.max(0, s - 1)); }
  async function handleSubmit(saveStatus: "Draft" | "Active") {
    if (saveInFlight.current) return;
    const invalid = firstInvalidOrgUnitStep(vals, allUnits, users, editUnit, saveStatus);
    if (invalid) { setStep(invalid.step); setErrors(invalid.errors); return; }
    saveInFlight.current = true;
    setSaving(true);
    setErrors(prev => { const next = { ...prev }; delete next.save; return next; });
    try {
      const saved = await onConfirm({
        ...vals, unit_name: vals.unit_name.trim(), code: vals.code.trim().toUpperCase(),
        phone: vals.phone.trim(), email: vals.email.trim(), address: vals.address.trim(),
        status: saveStatus,
      });
      if (!saved) setErrors(prev => ({ ...prev, save: "The organization record was not saved. Review access or reload and retry." }));
    } catch (error) {
      setErrors(prev => ({
        ...prev,
        save: error instanceof Error ? error.message : "Unable to save this organization record.",
      }));
    } finally {
      saveInFlight.current = false;
      setSaving(false);
    }
  }

  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const isEdit = !!editUnit;
  const isDirty = JSON.stringify(vals) !== JSON.stringify(originalValues.current);
  const requestClose = () => {
    if (saveInFlight.current) return;
    if (isDirty) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };

  return (
    <>
      <AppModal
        open
        title={isEdit ? "Edit Unit" : "Create Unit"}
        onClose={requestClose}
        fullPage
        icon={<Building2 size={18} />}
        steps={FORM_STEPS}
        currentStep={step}
        onStepClick={target => { if (target < step && !saving) { setStep(target); setErrors({}); } }}
        footer={
          <>
            <SecondaryButton type="button" disabled={saving}
              style={{ marginRight: "auto" }}
              onClick={step === 0 ? requestClose : prevStep}>
              {step === 0 ? "Cancel" : "Back"}
            </SecondaryButton>
            {step < FORM_STEPS.length - 1 ? (
              <PrimaryButton type="button" disabled={saving} onClick={nextStep}>Continue</PrimaryButton>
            ) : (
              <>
                <SecondaryButton type="button" disabled={saving} onClick={() => { void handleSubmit("Draft"); }}>
                  Save as Draft
                </SecondaryButton>
                <PrimaryButton type="button" disabled={saving} onClick={() => { void handleSubmit("Active"); }}>
                  {saving ? "Saving…" : isEdit ? "Save Changes" : "Save & Activate"}
                </PrimaryButton>
              </>
            )}
          </>
        }
      >
        <div className="wiz-form-body">
          {step === 0 && (
            <section className="form-section" aria-label="Unit Type">
              <div className="form-section__header">
                <span className="form-section__icon" aria-hidden="true"><Building2 size={16} /></span>
                <div className="form-section__title">Unit Type</div>
              </div>
              <div className="form-section__body--stack">
                <div className="grid grid-cols-1 gap-2">
                  {PHASE1_TYPES.map(type => (
                    <button
                      type="button"
                      key={type}
                      onClick={() => {
                        set("unit_type", type);
                        const preferredId = vals.parent_unit_id || defaultParentId || "";
                        const preferred = allUnits.find(u => u.id === preferredId);
                        set("parent_unit_id", preferred && validateParentType(type, preferred.unit_type) ? preferredId : "");
                      }}
                      className={`flex items-center gap-3 p-3 rounded-lg border transition-colors text-left ${
                        vals.unit_type === type
                          ? "border-primary bg-primary/5 text-foreground"
                          : "border-border hover:border-border/80 hover:bg-muted/40 text-foreground"
                      }`}
                    >
                      <Building2 size={16} className={vals.unit_type === type ? "text-primary" : "text-muted-foreground"} />
                      <div>
                        <p className="text-sm font-medium">{type}</p>
                        <p className="text-xs text-muted-foreground">
                          {VALID_PARENT_TYPES[type]?.length ? `Parent: ${VALID_PARENT_TYPES[type].join(", ")}` : "Root level"}
                        </p>
                      </div>
                      {vals.unit_type === type && <CheckCircle size={16} className="text-primary ml-auto" />}
                    </button>
                  ))}
                </div>
                {errors.unit_type && <p role="alert" className="text-xs text-destructive">{errors.unit_type}</p>}
              </div>
            </section>
          )}

          {step === 1 && (
            <section className="form-section" aria-label="Basic Information">
              <div className="form-section__header">
                <span className="form-section__icon" aria-hidden="true"><Building2 size={16} /></span>
                <div className="form-section__title">Basic Information</div>
              </div>
              <div className="form-section__body--grid">
                <AppTextField
                  id="unit_name" label="Unit Name" required
                  value={vals.unit_name} onChange={v => set("unit_name", v)}
                  placeholder="e.g. Finance Division"
                  error={errors.unit_name}
                />
                <AppTextField
                  id="code" label="Short Code"
                  value={vals.code} onChange={v => set("code", v.toUpperCase())}
                  placeholder="e.g. FIN"
                  error={errors.code}
                />
                <div className="field-group--full">
                  <AppTextArea
                    id="desc" label="Description"
                    value={vals.description} onChange={v => set("description", v)}
                    rows={3} placeholder="Unit responsibilities"
                  />
                </div>
                <AppTextField id="phone" label="Phone" value={vals.phone} onChange={v => set("phone", v)}
                  error={errors.phone} placeholder="+880 2..." />
                <AppTextField id="email" label="Email" value={vals.email} onChange={v => set("email", v)}
                  error={errors.email} placeholder="unit@example.com" />
                <div className="field-group--full">
                  <AppTextField id="address" label="Address" value={vals.address} onChange={v => set("address", v)} placeholder="Street address" />
                </div>
              </div>
            </section>
          )}

          {step === 2 && (
            <section className="form-section" aria-label="Parent & Path">
              <div className="form-section__header">
                <span className="form-section__icon" aria-hidden="true"><GitBranch size={16} /></span>
                <div className="form-section__title">Parent & Path</div>
              </div>
              <div className="form-section__body--stack">
                {(VALID_PARENT_TYPES[vals.unit_type] ?? []).length === 0 ? (
                  <div className="rounded-lg bg-muted/40 border border-border p-4 text-sm text-muted-foreground">
                    <strong>{vals.unit_type}</strong> is a root-level unit.
                  </div>
                ) : (
                  <>
                    <AppSelectField
                      id="parent" label="Parent Unit" required
                      value={vals.parent_unit_id}
                      onChange={v => set("parent_unit_id", v)}
                      options={[
                        { value: "", label: "— Select Parent —" },
                        ...parentOptions.map(u => ({ value: u.id, label: `${u.unit_name}${u.code ? ` (${u.code})` : ""} — ${u.unit_type}` })),
                      ]}
                      error={errors.parent_unit_id}
                    />
                    {parentOptions.length === 0 && (
                      <p role="status" className="text-xs text-amber-700 dark:text-amber-300">
                        No eligible parent units yet.
                      </p>
                    )}
                    {vals.parent_unit_id && (
                      <div className="rounded-lg bg-muted/40 border border-border p-3">
                        <p className="text-xs text-muted-foreground mb-1">Full path</p>
                        <p className="text-sm font-medium text-foreground break-words">{futurePath}</p>
                      </div>
                    )}
                  </>
                )}
                <div>
                  <label htmlFor="effective_start" className="block text-xs font-medium text-muted-foreground mb-1.5">Effective Date</label>
                  <input
                    id="effective_start"
                    type="date"
                    value={vals.effective_start_at}
                    onChange={e => set("effective_start_at", e.target.value)}
                    aria-invalid={!!errors.effective_start_at}
                    aria-describedby={errors.effective_start_at ? "effective-start-error" : undefined}
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
                  />
                  {errors.effective_start_at && (
                    <p id="effective-start-error" role="alert" className="text-xs text-destructive mt-1">
                      {errors.effective_start_at}
                    </p>
                  )}
                </div>
              </div>
            </section>
          )}

          {step === 3 && (
            <section className="form-section" aria-label="Leadership">
              <div className="form-section__header">
                <span className="form-section__icon" aria-hidden="true"><Users size={16} /></span>
                <div className="form-section__title">Leadership</div>
              </div>
              <div className="form-section__body--stack">
                <AppSelectField
                  id="head" label="Unit Head"
                  error={errors.head_user_id}
                  value={vals.head_user_id}
                  onChange={v => set("head_user_id", v)}
                  options={[
                    { value: "", label: "— Assign Later —" },
                    ...activeUsers.map(u => ({ value: u.id, label: `${u.display_name ?? u.name} — ${u.employee_id ?? ""}` })),
                  ]}
                />
                <AppSelectField
                  id="deputy" label="Deputy Head"
                  error={errors.deputy_user_id}
                  value={vals.deputy_user_id}
                  onChange={v => set("deputy_user_id", v)}
                  options={[
                    { value: "", label: "— None —" },
                    ...activeUsers.filter(u => u.id !== vals.head_user_id).map(u => ({ value: u.id, label: `${u.display_name ?? u.name} — ${u.employee_id ?? ""}` })),
                  ]}
                />
              </div>
            </section>
          )}

          {step === 4 && (
            <section className="form-section" aria-label="Review Unit">
              <div className="form-section__header">
                <span className="form-section__icon" aria-hidden="true"><CheckCircle size={16} /></span>
                <div className="form-section__title">Review Unit</div>
              </div>
              <div className="form-section__body--stack">
                <div className="rounded-lg border border-border divide-y divide-border">
                  {[
                    ["Unit Type",   vals.unit_type],
                    ["Unit Name",   vals.unit_name],
                    ["Code",        vals.code || "—"],
                    ["Parent",      selectedParent?.unit_name || (VALID_PARENT_TYPES[vals.unit_type]?.length === 0 ? "Root unit" : "—")],
                    ["Full Path",   futurePath],
                    ["Head User",   activeUsers.find(u => u.id === vals.head_user_id)?.name ?? "— Assign Later —"],
                    ["Deputy",      activeUsers.find(u => u.id === vals.deputy_user_id)?.name ?? "— None —"],
                    ["Description", vals.description || "—"],
                    ["Phone",       vals.phone || "—"],
                    ["Email",       vals.email || "—"],
                    ["Address",     vals.address || "—"],
                    ["Eff. Date",   vals.effective_start_at || "—"],
                  ].map(([l, v]) => (
                    <div key={l} className="flex items-center justify-between gap-4 px-3 py-2 text-sm">
                      <span className="text-muted-foreground flex-shrink-0">{l}</span>
                      <span className="font-medium text-foreground text-right min-w-0 truncate">{v}</span>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          )}

          {errors.save && <p role="alert" className="text-sm text-red-600">{errors.save}</p>}
        </div>
      </AppModal>
      {confirmDiscard && (
        <SConfirmModal
          title="Discard unsaved changes?"
          message="Discard your unsaved unit changes?"
          confirmLabel="Discard Changes"
          danger
          layer="top"
          onClose={() => setConfirmDiscard(false)}
          onConfirm={() => {
            setConfirmDiscard(false);
            onClose();
          }}
        />
      )}
    </>
  );
}
