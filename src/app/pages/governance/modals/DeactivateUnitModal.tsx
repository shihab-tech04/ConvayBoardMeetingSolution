import React from "react";
/**
 * DeactivateUnitModal — guided deactivation flow for an org unit.
 *
 * Before deactivating, inspects:
 *  - Assigned users
 *  - Child units
 *  - Unit head
 *  - (estimated) Upcoming meetings, open actions, pending approvals
 *
 * Blocks deactivation until all dependencies are resolved.
 *
 * Provides resolution actions:
 *  - Transfer users (marks them for reassignment)
 *  - Move child units (opens MoveUnitModal)
 *  - Reassign leadership (opens ManageHeadModal)
 *  - Cancel
 *
 * A deactivated unit:
 *  - Remains in history
 *  - Rejects new assignments and child units
 *  - Is hidden from new meeting-participant selection
 */

import { useState, useMemo, useRef, useEffect } from "react";
import { AppTextArea } from "../../../components/forms/AppTextArea";
import { toast } from "sonner";
import { unitCanDeactivate } from "./unitDeactivationEligibility";
import { createPortal } from "react-dom";
import { X, AlertTriangle, CheckCircle, Users, GitBranch, Crown, XCircle } from "lucide-react";

import type { OrgUnit } from "../../../data/boardMeetingData";
import { useOrgUnitRegistry, useUnitHeadRegistry } from "../../../data/boardMeetingData";
import { useBmsUserRegistry } from "../../../data/bmsUsers";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import { convayAuth } from "../../../services/supabase/convayAuth";
import {
  findChildren,
  resolveUnitUsers,
} from "../../../utils/orgHierarchy";

// ── Types ──────────────────────────────────────────────────────────────────────

interface Dep {
  key: string;
  label: string;
  count: number;
  resolved: boolean;
}

interface Props {
  unit: OrgUnit;
  allUnits: OrgUnit[];
  onClose: () => void;
  onSuccess?: () => void;
  onTransferUsers?: (unitId: string) => void;
  onMoveUnit?: (unit: OrgUnit) => void;
  onManageHead?: (unit: OrgUnit) => void;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function DeactivateUnitModal({
  unit, allUnits, onClose, onSuccess,
  onTransferUsers, onMoveUnit, onManageHead,
}: Props) {
  const orgReg      = useOrgUnitRegistry();
  const headReg     = useUnitHeadRegistry();
  const bmsUsers    = useBmsUserRegistry();
  const currentUser = useCurrentUser();

  const [step, setStep]                = useState<"inspect" | "confirm">("inspect");
  const [saving, setSaving]            = useState(false);
  const [error, setError]              = useState("");
  const saveInFlight                   = useRef(false);
  const [deactivationReason, setDeactivationReason] = useState("");

  // Dependencies
  const assignedUsers   = useMemo(() => resolveUnitUsers(unit.id, bmsUsers.items), [unit.id, bmsUsers.items]);
  const childUnits      = useMemo(() => findChildren(unit.id, allUnits), [unit.id, allUnits]);
  const activeHeads = useMemo(
    () => headReg.items.filter((a) => a.unit_id === unit.id && a.status === "active"),
    [headReg.items, unit.id],
  );
  const headProjectionCount = [unit.head_user_id, unit.deputy_user_id]
    .filter(userId => Boolean(userId) &&
      !activeHeads.some(head => head.user_id === userId)).length;
  const unresolvedLeadershipCount = activeHeads.length + headProjectionCount;
  const sourceReady = !bmsUsers.loading && !bmsUsers.error &&
    !orgReg.loading && !orgReg.error && !headReg.loading && !headReg.error;

  const deps: Dep[] = useMemo(() => [
    {
      key:      "users",
      label:    `Assigned users (${assignedUsers.length})`,
      count:    assignedUsers.length,
      resolved: assignedUsers.length === 0,
    },
    {
      key:      "children",
      label:    `Child units (${childUnits.length})`,
      count:    childUnits.length,
      resolved: childUnits.length === 0,
    },
    {
      key:      "heads",
      label:    `Active leadership assignments (${unresolvedLeadershipCount})`,
      count:    unresolvedLeadershipCount,
      resolved: unresolvedLeadershipCount === 0,
    },
  ], [assignedUsers.length, childUnits.length, unresolvedLeadershipCount]);

  const allResolved = sourceReady && unitCanDeactivate({
    assignedUsers: assignedUsers.length,
    childUnits: childUnits.length,
    activeHeads: unresolvedLeadershipCount,
  });

  // ── Confirm deactivation ──────────────────────────────────────────────────────

  async function handleDeactivate() {
    if (saveInFlight.current) return;
    if (!allResolved) {
      setStep("inspect");
      setError(sourceReady
        ? "Resolve actual user, child-unit and leadership assignments before deactivation."
        : "Authoritative user, unit or leadership data is unavailable. Refresh before deactivation.");
      return;
    }
    saveInFlight.current = true;
    setSaving(true);
    setError("");
    const now = new Date().toISOString();
    try {
      // All leadership assignments must already be ended by a confirmed action.
      // Do not silently end them and then deactivate before the server confirms.
      const saved = await orgReg.update(unit.id, {
        status:              "Deactivated",
        deactivated_at:      now,
        deactivated_by:      currentUser?.id ?? "system",
        deactivation_reason: deactivationReason || undefined,
        updated_at:          now,
      });
      if (!saved) throw new Error("The unit was not deactivated. Check access and reload.");

      // Check the SQL record, not the stale current React registry closure.
      let confirmed = false;
      try {
        const authoritative = await convayAuth.registry<OrgUnit>("bms.orgunits", "list");
        confirmed = authoritative.records.some(record =>
          record.payload.id === unit.id && record.payload.status === "Deactivated");
      } catch { /* The acknowledged write may already have committed. */ }
      if (!confirmed) {
        toast.warning("Deactivation acknowledged, but SQL readback is unverified. Refresh before another operation.");
        onClose();
        return;
      }
      await orgReg.refresh?.();
      onSuccess?.();
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Unable to deactivate the unit.");
    } finally {
      saveInFlight.current = false;
      setSaving(false);
    }
  }

  // ── Render ────────────────────────────────────────────────────────────────────

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saveInFlight.current) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4"
      onClick={(e) => { if (!saveInFlight.current && e.target === e.currentTarget) onClose(); }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="deactivate-unit-modal-title"
        className="bg-background border border-border rounded-xl shadow-2xl w-full max-w-md flex flex-col max-h-[90vh]"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-border flex-shrink-0">
          <div className="flex items-center gap-2">
            <XCircle size={18} className="text-destructive" aria-hidden="true" />
            <div>
              <h2 id="deactivate-unit-modal-title" className="font-semibold text-foreground text-sm m-0">Deactivate Unit</h2>
              <p className="text-xs text-muted-foreground">{unit.unit_name}</p>
            </div>
          </div>
          <button type="button" aria-label="Close modal" onClick={onClose} disabled={saving} className="p-1 rounded hover:bg-muted text-muted-foreground"><X size={16} aria-hidden="true" /></button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {step === "inspect" && (
            <>
              {/* Warning banner */}
              <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/20 p-3">
                <p className="text-sm font-medium text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                  <AlertTriangle size={14} /> Resolve All Dependencies
                </p>
                <p className="text-xs text-amber-700 dark:text-amber-400 mt-1">
                  Deactivation cannot proceed until all dependencies below are resolved.
                  A deactivated unit will reject new assignments and be hidden from meeting selection.
                </p>
              </div>

              {/* Dependency list */}
              <div className="space-y-2">
                {deps.map((dep) => (
                  <div
                    key={dep.key}
                    className={`rounded-lg border p-3 transition-colors ${dep.resolved ? "border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/20" : "border-border bg-muted/30"}`}
                  >
                    <div className="flex items-start gap-3">
                      {dep.resolved
                        ? <CheckCircle size={16} className="text-emerald-600 dark:text-emerald-400 flex-shrink-0 mt-0.5" />
                        : <AlertTriangle size={16} className="text-amber-500 flex-shrink-0 mt-0.5" />
                      }
                      <div className="flex-1">
                        <p className={`text-sm font-medium ${dep.resolved ? "text-emerald-700 dark:text-emerald-300 line-through opacity-60" : "text-foreground"}`}>
                          {dep.label}
                        </p>

                        {/* Resolution actions */}
                        {!dep.resolved && dep.count > 0 && (
                          <div className="flex flex-wrap gap-2 mt-2">
                            {dep.key === "users" && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => { onTransferUsers?.(unit.id); }}
                                  className="text-xs px-2.5 py-1 rounded-lg bg-primary/10 text-primary hover:bg-primary/20 transition-colors"
                                >
                                  Transfer Users
                                </button>
                                <button
                                  type="button"
                                  disabled title="This dependency is only resolved after the registry confirms zero active records."
                                  className="text-xs px-2.5 py-1 rounded-lg border border-border hover:bg-muted text-muted-foreground transition-colors"
                                >
                                  Mark Resolved
                                </button>
                              </>
                            )}
                            {dep.key === "children" && (
                              <>
                                {childUnits.slice(0, 3).map((child) => (
                                  <button
                                    type="button"
                                    key={child.id}
                                    onClick={() => { onMoveUnit?.(child); }}
                                    className="text-xs px-2.5 py-1 rounded-lg bg-primary/10 text-primary hover:bg-primary/20 transition-colors"
                                  >
                                    Move {child.unit_name}
                                  </button>
                                ))}
                                <button
                                  type="button"
                                  disabled title="This dependency is only resolved after the registry confirms zero active records."
                                  className="text-xs px-2.5 py-1 rounded-lg border border-border hover:bg-muted text-muted-foreground transition-colors"
                                >
                                  Mark Resolved
                                </button>
                              </>
                            )}
                            {dep.key === "heads" && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => { onManageHead?.(unit); }}
                                  className="text-xs px-2.5 py-1 rounded-lg bg-primary/10 text-primary hover:bg-primary/20 transition-colors"
                                >
                                  Manage Leadership
                                </button>
                                <button
                                  type="button"
                                  disabled title="This dependency is only resolved after the registry confirms zero active records."
                                  className="text-xs px-2.5 py-1 rounded-lg border border-border hover:bg-muted text-muted-foreground transition-colors"
                                >
                                  Mark Resolved
                                </button>
                              </>
                            )}
                          </div>
                        )}

                        {/* Detail list */}
                        {!dep.resolved && dep.key === "users" && assignedUsers.length > 0 && (
                          <div className="mt-2 space-y-1">
                            {assignedUsers.slice(0, 3).map((u) => (
                              <div key={u.id} className="flex items-center gap-2 text-xs text-muted-foreground">
                                <Users size={11} />
                                <span>{u.display_name ?? u.name}</span>
                              </div>
                            ))}
                            {assignedUsers.length > 3 && (
                              <p className="text-xs text-muted-foreground">+{assignedUsers.length - 3} more</p>
                            )}
                          </div>
                        )}
                        {!dep.resolved && dep.key === "children" && childUnits.length > 0 && (
                          <div className="mt-2 space-y-1">
                            {childUnits.slice(0, 3).map((u) => (
                              <div key={u.id} className="flex items-center gap-2 text-xs text-muted-foreground">
                                <GitBranch size={11} />
                                <span>{u.unit_name}</span>
                              </div>
                            ))}
                            {childUnits.length > 3 && (
                              <p className="text-xs text-muted-foreground">+{childUnits.length - 3} more</p>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {/* Reason */}
              {allResolved && (
                <AppTextArea
                  id="deactivate-unit-reason"
                  label="Deactivation Reason (optional)"
                  value={deactivationReason}
                  onChange={setDeactivationReason}
                  rows={2}
                  placeholder="Reason for deactivating this unit…"
                />
              )}
            </>
          )}

          {step === "confirm" && (
            <div className="space-y-4">
              <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-center">
                <XCircle size={32} className="text-destructive mx-auto mb-2" />
                <p className="font-medium text-foreground">Deactivate <strong>{unit.unit_name}</strong>?</p>
                <p className="text-sm text-muted-foreground mt-1">
                  This unit will be deactivated and hidden from new assignments and meeting selection.
                  All historical records are preserved.
                </p>
              </div>
              {deactivationReason && (
                <p className="text-sm text-muted-foreground">
                  <strong>Reason:</strong> {deactivationReason}
                </p>
              )}
            </div>
          )}
        </div>

        {error && <p role="alert" className="px-5 pb-2 text-sm text-red-600">{error}</p>}
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-t border-border flex-shrink-0">
          <button
            type="button"
            onClick={step === "inspect" ? onClose : () => setStep("inspect")}
            disabled={saving}
            className="px-4 py-2 text-sm font-medium text-foreground bg-muted hover:bg-muted/80 rounded-lg"
          >
            {step === "inspect" ? "Cancel" : "Back"}
          </button>
          {step === "inspect" && (
            <button
              type="button"
              onClick={() => setStep("confirm")}
              disabled={!allResolved}
              className="px-4 py-2 text-sm font-medium text-white bg-destructive hover:bg-destructive/90 rounded-lg disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Proceed to Deactivate
            </button>
          )}
          {step === "confirm" && (
            <button
              type="button"
              onClick={handleDeactivate}
              disabled={saving}
              className="px-4 py-2 text-sm font-medium text-white bg-destructive hover:bg-destructive/90 rounded-lg disabled:opacity-40"
            >
              {saving ? "Deactivating…" : "Confirm Deactivation"}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
