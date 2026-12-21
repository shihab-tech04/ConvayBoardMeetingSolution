import React, { useState } from "react";
import { AppModal } from "../../modals/AppModal";
import { Button } from "../../buttons/Button";
import { AppTextArea } from "../../forms/AppTextArea";
import { AGENDA_STUDIO_COPY, type AgendaUiLocale } from "./agendaLocalization";

interface AgendaArchiveDialogProps {
  title: string;
  locale: AgendaUiLocale;
  busy?: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => Promise<boolean | void> | void;
}

export function AgendaArchiveDialog({ title, locale, busy = false, onClose, onConfirm }: AgendaArchiveDialogProps) {
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const working = busy || submitting;
  const bn = locale === "bn";
  const archiveLabel = AGENDA_STUDIO_COPY[locale].review.archiveAgenda;
  const valid = reason.trim().length > 0 && Array.from(reason.trim()).length <= 4000;

  const submit = async () => {
    if (!valid || working) return;
    setSubmitting(true);
    try {
      const ok = await onConfirm(reason.trim());
      if (ok !== false) onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AppModal
      open
      title={archiveLabel}
      size="sm"
      layer="top"
      onClose={() => { if (!working) onClose(); }}
      footer={<>
        <Button variant="secondary" onClick={onClose} disabled={working}>{bn ? "বাতিল" : "Cancel"}</Button>
        <Button variant="primary" onClick={() => void submit()} disabled={!valid || working}>{archiveLabel}</Button>
      </>}
    >
      <p>{bn
        ? `“${title}” আর্কাইভ করলে ইতিহাস সংরক্ষিত থাকবে।`
        : `Archive “${title}”? Approval and version history will be preserved.`}</p>
      <AppTextArea
        id="agenda-archive-reason"
        label={bn ? "আর্কাইভের কারণ" : "Archive reason"}
        value={reason}
        onChange={setReason}
        required
        disabled={working}
        error={Array.from(reason.trim()).length > 4000 ? (bn ? "সর্বোচ্চ ৪০০০ অক্ষর।" : "Use 4,000 characters or fewer.") : undefined}
      />
    </AppModal>
  );
}
