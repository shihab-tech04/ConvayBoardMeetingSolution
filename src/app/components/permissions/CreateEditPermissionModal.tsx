import React from "react";
import { useState, useEffect, useMemo, useRef } from "react";
import { KeyRound } from "lucide-react";
import { AppModal } from "../modals/AppModal";
import { Button } from "../buttons/Button";
import { AppTextField } from "../forms/AppTextField";
import { AppTextArea } from "../forms/AppTextArea";
import { AppSelectField } from "../forms/AppSelectField";
import { SToggle } from "../forms/SToggle";
import { usePermissionRegistry, type CustomPermission } from "../../hooks/usePermissionRegistry";
import { mayDismissPermissionDraft, shouldHydratePermissionDraft } from "./permissionDraftLifecycle";

interface Props {
  open: boolean;
  editing: CustomPermission | null;
  isBasePermission?: boolean;
  /** All flat permission IDs for duplicate validation */
  existingIds: string[];
  onClose: () => void;
  onSave: (perm: Omit<CustomPermission, "isCustom" | "createdAt" | "updatedAt">) => Promise<void> | void;
}

function genId(groupId: string, label: string): string {
  return `${groupId}_${label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "")}`;
}

export function CreateEditPermissionModal({ open, editing, isBasePermission = false, existingIds, onClose, onSave }: Props) {
  const isEdit = !!editing;
  const { permissionGroups, flatPermissions = [] } = usePermissionRegistry();
  const permissionRecords = useMemo(() => flatPermissions.length > 0 ? flatPermissions : permissionGroups.flatMap(g =>
    g.permissions.map(p => ({ ...p, groupId: g.id, groupLabel: g.label }))), [flatPermissions, permissionGroups]);
  const securedOperations = permissionRecords.filter(p => !p.isCustom && p.endpoint && p.method);

  const groupOpts   = permissionGroups.map((g) => g.label);
  const toGroupId   = (label: string) => permissionGroups.find((g) => g.label === label)?.id ?? "";
  const toGroupLabel = (id: string)   => permissionGroups.find((g) => g.id === id)?.label ?? "";

  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const hydratedIdentity = useRef<string | null>(null);
  const requestClose = () => { if (mayDismissPermissionDraft(inFlight.current)) onClose(); };
  const [saveError, setSaveError] = useState("");
  const [name, setName]           = useState("");
  const [description, setDescription] = useState("");
  const [groupLabel, setGroupLabel] = useState(groupOpts[0] ?? "");
  const [parentPermissionId, setParentPermissionId] = useState("");
  const [service, setService]     = useState("");
  const [active, setActive]       = useState(true);

  const [nameErr, setNameErr]         = useState("");
  const [operationErr, setOperationErr] = useState("");
  const selectedOperation = securedOperations.find(p => p.id === parentPermissionId);
  const endpoint = selectedOperation?.endpoint ?? "";
  const method = selectedOperation?.method ?? "";
  const access = selectedOperation?.accessLabel ?? "";

  useEffect(() => {
    if (!open) { hydratedIdentity.current = null; return; }
    const identity = editing ? `edit:${editing.id}` : "create";
    if (!shouldHydratePermissionDraft({
      open, identity, hydratedIdentity: hydratedIdentity.current,
      groupsReady: permissionGroups.length > 0, saving: inFlight.current,
    })) return;
    hydratedIdentity.current = identity;
    setSaveError("");
    if (editing) {
      setName(editing.label);
      setDescription(editing.description ?? "");
      setGroupLabel(toGroupLabel(editing.groupId));
      setParentPermissionId(isBasePermission ? editing.id : editing.parentPermissionId ?? "");
      setService(editing.serviceName);
      setActive(editing.status === "Active");
    } else {
      setName(""); setDescription(""); setGroupLabel(groupOpts[0] ?? ""); setParentPermissionId("");
      setService(""); setActive(true);
    }
    setNameErr(""); setOperationErr("");
  }, [open, editing, isBasePermission, permissionGroups, permissionRecords]);

  const validate = (): boolean => {
    let ok = true;
    const groupId = toGroupId(groupLabel);
    const id = isEdit ? editing!.id : genId(groupId, name.trim());

    if (!groupId) { setSaveError("Select a valid permission group."); ok = false; }
    if (!name.trim()) { setNameErr("Permission Name is required."); ok = false; }
    else if (!isEdit && existingIds.includes(id)) {
      setNameErr("A permission with this name already exists in the selected group."); ok = false;
    } else { setNameErr(""); }

    if (description.length > 1000) { setSaveError("Description must be 1000 characters or fewer."); ok = false; }
    if (!selectedOperation) { setOperationErr("Select a known secured backend operation."); ok = false; }
    else if (!isBasePermission && permissionRecords.some(p =>
      p.isCustom && p.id !== editing?.id && p.parentPermissionId === parentPermissionId
    )) { setOperationErr("This secured operation already has a custom permission mapping."); ok = false; }
    else { setOperationErr(""); }
    return ok;
  };

  const handleSave = async () => {
    if (inFlight.current || !validate()) return;
    inFlight.current = true;
    setSaving(true);
    setSaveError("");
    try {
    const groupId = toGroupId(groupLabel);
    const id = isEdit ? editing!.id : genId(groupId, name.trim());
    await onSave({
      id,
      label: name.trim(),
      description: description.trim(),
      parentPermissionId: selectedOperation!.id,
      groupId,
      endpoint,
      method: method as CustomPermission["method"],
      serviceName: service.trim(),
      accessLabel: access as CustomPermission["accessLabel"],
      status: active ? "Active" : "Inactive",
    });
    onClose();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Unable to save permission");
    } finally { inFlight.current = false; setSaving(false); }
  };

  const canSave = Boolean(name.trim() && selectedOperation && service.trim() && toGroupId(groupLabel));

  const footer = (
    <div className="crm-footer">
      <Button variant="ghost" size="lg" onClick={requestClose} disabled={saving}>Cancel</Button>
      <Button variant="primary" size="lg" onClick={() => void handleSave()} loading={saving} disabled={!canSave || saving}>
        {isEdit ? "Save Changes" : "Add Permission"}
      </Button>
    </div>
  );

  return (
    <AppModal
      open={open}
      onClose={requestClose}
      title={isEdit ? "Edit Permission" : "Add New Permission"}
      icon={<KeyRound size={15} strokeWidth={2} />}
      size="md"
      footer={footer}
    >
      <div className="perm-form">
        <div className="perm-form__field">
          <AppTextField
            id="perm-name"
            label="Permission Name"
            value={name}
            onChange={(v) => { setName(v); setNameErr(""); }}
            placeholder="e.g. Audit Dashboard"
            required
            error={nameErr}
          />
        </div>

        <div className="perm-form__field">
          <AppTextArea
            id="perm-description"
            label="Description"
            value={description}
            onChange={setDescription}
            placeholder="Describe what this permission allows"
            rows={3}
            maxLength={1000}
          />
        </div>

        <div className="perm-form__field">
          <AppSelectField
            id="perm-group"
            label="Permission Group"
            value={groupLabel}
            onChange={setGroupLabel}
            options={groupOpts}
          />
        </div>

        <div className="perm-form__field">
          <AppSelectField
            id="perm-operation"
            label="Secured Backend Operation"
            value={parentPermissionId}
            onChange={(value) => { setParentPermissionId(value); setOperationErr(""); }}
            options={securedOperations.map(p => ({
              value: p.id,
              label: `${p.label} — ${p.method} ${p.endpoint}`,
            }))}
            disabled={isBasePermission}
            required
            error={operationErr}
            helper="Custom permissions can bind only to an existing guarded operation."
          />
        </div>

        <div className="perm-form__field">
          <AppTextField
            id="perm-endpoint"
            label="API Endpoint"
            value={endpoint}
            onChange={() => undefined}
            disabled
            placeholder="Select a secured backend operation"
          />
        </div>

        <div className="perm-form__row">
          <div className="perm-form__field perm-form__field--half">
            <AppTextField
              id="perm-method"
              label="Method"
              value={method}
              onChange={() => undefined}
              disabled
            />
          </div>
          <div className="perm-form__field perm-form__field--half">
            <AppTextField
              id="perm-access"
              label="API Access Label"
              value={access}
              onChange={() => undefined}
              disabled
            />
          </div>
        </div>

        <div className="perm-form__field">
          <AppTextField
            id="perm-service"
            label="Service Name"
            value={service}
            onChange={setService}
            placeholder="e.g. Audit Service"
            required
          />
        </div>

        <div className="perm-form__field">
          <p className="crm-field-label">Status</p>
          {isBasePermission ? (
            <span className="crm-field-value">{active ? "Active" : "Inactive"}</span>
          ) : (
            <SToggle
              id="perm-status"
              checked={active}
              onChange={setActive}
              label={active ? "Active" : "Inactive"}
            />
          )}
        </div>
      </div>
      {saveError && <p role="alert" className="text-red-600 text-sm">{saveError}</p>}
    </AppModal>
  );
}
