import React, { useCallback, useEffect, useRef, useState } from "react";
import { Archive, CheckCircle2, Copy, Eye, History, Plus, RefreshCw, Save } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../../components/buttons/Button";
import { listCompanies, type CompanySummary } from "../../services/saas/companyDirectory";
import { hasAccess, useAccessSnapshot } from "../../services/supabase/convayAccess";
import { createActionRequestId } from "../../services/meetings/durableActionRecovery";
import {
  CONTENT_TEMPLATE_FORMATS,
  CONTENT_TEMPLATE_LANGUAGES,
  CONTENT_TEMPLATE_VARIABLES,
  governedContentTemplateService,
  type ContentTemplateDetail,
  type ContentTemplateFormat,
  type ContentTemplateKind,
  type ContentTemplateLanguage,
  type ContentTemplateRenderResult,
  type ContentTemplateSummary,
  type ContentTemplateVersionSummary,
} from "../../services/administration/governedContentTemplateService";

const KIND_LABELS: Record<ContentTemplateKind, string> = {
  minutes: "Minutes",
  resolution: "Resolution",
  document: "Document",
};

interface GovernedContentTemplatePanelProps {
  kinds: ContentTemplateKind[];
}

export function GovernedContentTemplatePanel({ kinds }: GovernedContentTemplatePanelProps) {
  const access = useAccessSnapshot();
  const canManage = access.loaded && access.is_super_admin && hasAccess("admin_templates", access);
  const canViewAdmin = access.loaded && hasAccess("admin_templates", access);
  const firstCompanyTenantId = access.company_admin_tenant_ids?.[0] ?? "";

  const [companies, setCompanies] = useState<CompanySummary[]>([]);
  const [tenantId, setTenantId] = useState("");
  const [selectedKind, setSelectedKind] = useState<ContentTemplateKind>(kinds[0]);

  const [templates, setTemplates] = useState<ContentTemplateSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [activeDetail, setActiveDetail] = useState<ContentTemplateDetail | null>(null);
  const [versions, setVersions] = useState<ContentTemplateVersionSummary[]>([]);
  const [renderPreview, setRenderPreview] = useState<ContentTemplateRenderResult | null>(null);
  const [meetingId, setMeetingId] = useState("");
  const [targetId, setTargetId] = useState("");

  // Editor state
  const [editingNew, setEditingNew] = useState(false);
  const [name, setName] = useState("");
  const [category, setCategory] = useState("Governance");
  const [language, setLanguage] = useState<ContentTemplateLanguage>("English");
  const [fileFormat, setFileFormat] = useState<ContentTemplateFormat>("Text");
  const [description, setDescription] = useState("");
  const [body, setBody] = useState("");
  const [bodyRecordId, setBodyRecordId] = useState("");
  const [busy, setBusy] = useState(false);

  // Preserve request ID across retries of identical mutations
  const pendingReqRef = useRef<{ sig: string; id: string } | null>(null);
  const nextRequestId = useCallback((sig: string) => {
    if (pendingReqRef.current?.sig === sig) return pendingReqRef.current.id;
    const id = createActionRequestId();
    pendingReqRef.current = { sig, id };
    return id;
  }, []);
  const clearRequestId = useCallback(() => {
    pendingReqRef.current = null;
  }, []);

  useEffect(() => {
    if (!access.loaded) return;
    if (access.is_super_admin) {
      let active = true;
      void listCompanies()
        .then((dir) => {
          if (!active) return;
          const activeRows = dir.companies.filter((r) => r.lifecycle_state === "active");
          setCompanies(activeRows);
          if (activeRows.length === 1) setTenantId(activeRows[0].id);
        })
        .catch(() => {
          if (!active) return;
          setCompanies([]);
        });
      return () => {
        active = false;
      };
    }
    if (firstCompanyTenantId) setTenantId(firstCompanyTenantId);
  }, [access.loaded, access.is_super_admin, firstCompanyTenantId]);

  const loadTemplates = useCallback(async () => {
    if (!tenantId || !canViewAdmin) return;
    setLoading(true);
    setError(null);
    try {
      const list = await governedContentTemplateService.list(tenantId, selectedKind);
      setTemplates(list);
    } catch (err) {
      setTemplates([]);
      setError(err instanceof Error ? err.message : "Could not load governed templates.");
    } finally {
      setLoading(false);
    }
  }, [tenantId, selectedKind, canViewAdmin]);

  useEffect(() => {
    setActiveDetail(null);
    setVersions([]);
    setRenderPreview(null);
    setEditingNew(false);
    if (tenantId && canViewAdmin) {
      void loadTemplates();
    }
  }, [tenantId, selectedKind, canViewAdmin, loadTemplates]);

  const openTemplate = async (templateId: string) => {
    if (!tenantId) return;
    setBusy(true);
    setError(null);
    setRenderPreview(null);
    try {
      const [detail, hist] = await Promise.all([
        governedContentTemplateService.read(tenantId, selectedKind, templateId),
        governedContentTemplateService.history(tenantId, selectedKind, templateId),
      ]);
      setEditingNew(false);
      setActiveDetail(detail);
      setVersions(hist);
      setName(detail.name);
      setCategory(detail.category);
      setLanguage(detail.language);
      setFileFormat(detail.fileFormat);
      setDescription(detail.description);
      setBody(detail.body);
      setBodyRecordId(detail.bodyRecordId ?? "");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load template version.");
    } finally {
      setBusy(false);
    }
  };

  const startNewDraft = () => {
    setEditingNew(true);
    setActiveDetail(null);
    setVersions([]);
    setRenderPreview(null);
    setName("");
    setCategory("Governance");
    setLanguage("English");
    setFileFormat("Text");
    setDescription("");
    setBody("");
    setBodyRecordId("");
    setError(null);
    clearRequestId();
  };

  const handleSave = async () => {
    if (!tenantId || !canManage) return;
    setBusy(true);
    setError(null);
    try {
      const fields = {
        name,
        category,
        language,
        file_format: fileFormat,
        description,
        body,
        body_record_id: bodyRecordId.trim() || null,
      };
      if (editingNew) {
        const sig = JSON.stringify(["create", tenantId, selectedKind, fields]);
        const receipt = await governedContentTemplateService.create({
          tenantId,
          kind: selectedKind,
          fields,
          requestId: nextRequestId(sig),
        });
        clearRequestId();
        toast.success(`Created draft revision v${receipt.revision}.`);
        setEditingNew(false);
        await loadTemplates();
        await openTemplate(receipt.templateId);
      } else if (activeDetail) {
        const sig = JSON.stringify(["revise", tenantId, selectedKind, activeDetail.id, activeDetail.revision, fields]);
        const receipt = await governedContentTemplateService.revise({
          tenantId,
          kind: selectedKind,
          templateId: activeDetail.id,
          expectedRevision: activeDetail.revision,
          fields,
          requestId: nextRequestId(sig),
        });
        clearRequestId();
        toast.success(`Saved revision v${receipt.revision}.`);
        await loadTemplates();
        await openTemplate(receipt.templateId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save template revision.");
    } finally {
      setBusy(false);
    }
  };

  const handleActivate = async () => {
    if (!tenantId || !activeDetail || !canManage) return;
    setBusy(true);
    setError(null);
    try {
      const sig = JSON.stringify(["activate", tenantId, selectedKind, activeDetail.id, activeDetail.revision]);
      const receipt = await governedContentTemplateService.activate({
        tenantId,
        kind: selectedKind,
        templateId: activeDetail.id,
        expectedRevision: activeDetail.revision,
        requestId: nextRequestId(sig),
      });
      clearRequestId();
      toast.success(`Activated revision v${receipt.revision}.`);
      await loadTemplates();
      await openTemplate(receipt.templateId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not activate template.");
    } finally {
      setBusy(false);
    }
  };

  const handleArchive = async () => {
    if (!tenantId || !activeDetail || !canManage) return;
    setBusy(true);
    setError(null);
    try {
      const sig = JSON.stringify(["archive", tenantId, selectedKind, activeDetail.id, activeDetail.revision]);
      await governedContentTemplateService.archive({
        tenantId,
        kind: selectedKind,
        templateId: activeDetail.id,
        expectedRevision: activeDetail.revision,
        requestId: nextRequestId(sig),
      });
      clearRequestId();
      toast.success("Template archived.");
      await loadTemplates();
      await openTemplate(activeDetail.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not archive template.");
    } finally {
      setBusy(false);
    }
  };

  const handleDuplicate = async () => {
    if (!tenantId || !activeDetail || !canManage) return;
    setBusy(true);
    setError(null);
    try {
      const copyName = `${activeDetail.name} (Copy)`.slice(0, 160);
      const sig = JSON.stringify(["duplicate", tenantId, selectedKind, activeDetail.id, activeDetail.revision, copyName]);
      const receipt = await governedContentTemplateService.duplicate({
        tenantId,
        kind: selectedKind,
        templateId: activeDetail.id,
        expectedRevision: activeDetail.revision,
        name: copyName,
        requestId: nextRequestId(sig),
      });
      clearRequestId();
      toast.success(`Duplicated template as "${copyName}".`);
      await loadTemplates();
      await openTemplate(receipt.templateId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not duplicate template.");
    } finally {
      setBusy(false);
    }
  };

  const handleRenderPreview = async () => {
    if (!tenantId || !activeDetail || !activeDetail.activeRevision) return;
    setBusy(true);
    setError(null);
    try {
      const result = await governedContentTemplateService.render({
        tenantId,
        kind: selectedKind,
        templateId: activeDetail.id,
        activeRevision: activeDetail.activeRevision,
        meetingId: meetingId.trim() || null,
      });
      setRenderPreview(result);
    } catch (err) {
      setRenderPreview(null);
      setError(err instanceof Error ? err.message : "Could not render active template.");
    } finally {
      setBusy(false);
    }
  };

  const handleBindDraft = async () => {
    if (!tenantId || !activeDetail || !activeDetail.activeRevision) return;
    setBusy(true);
    setError(null);
    try {
      const sig = JSON.stringify([
        "bind",
        tenantId,
        selectedKind,
        activeDetail.id,
        activeDetail.activeRevision,
        targetId.trim(),
        meetingId.trim(),
      ]);
      const receipt = await governedContentTemplateService.bind({
        tenantId,
        kind: selectedKind,
        templateId: activeDetail.id,
        activeRevision: activeDetail.activeRevision,
        targetId: targetId.trim(),
        meetingId: meetingId.trim() || null,
        requestId: nextRequestId(sig),
      });
      clearRequestId();
      toast.success(`Bound template v${receipt.revision} to draft ${receipt.targetId}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not bind template to draft.");
    } finally {
      setBusy(false);
    }
  };

  if (!access.loaded || !canViewAdmin) return null;

  return (
    <section
      aria-label="Governed Content Templates"
      className="mx-4 mb-6 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-[var(--foreground)]">
            Governed Content Templates (SQL-Backed)
          </h3>
          <p className="text-xs text-[var(--muted-foreground)]">
            Company-scoped immutable versions, activation, archival, safe rendering ({CONTENT_TEMPLATE_VARIABLES.map((v) => `{{${v}}}`).join(", ")}), and verified draft binding.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {kinds.length > 1 && (
            <select
              aria-label="Template kind"
              className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-xs"
              value={selectedKind}
              onChange={(e) => setSelectedKind(e.target.value as ContentTemplateKind)}
            >
              {kinds.map((k) => (
                <option key={k} value={k}>
                  {KIND_LABELS[k]}
                </option>
              ))}
            </select>
          )}
          {companies.length > 0 ? (
            <select
              aria-label="Company workspace"
              className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-xs"
              value={tenantId}
              onChange={(e) => setTenantId(e.target.value)}
            >
              <option value="">Select company workspace</option>
              {companies.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.display_name}
                </option>
              ))}
            </select>
          ) : (
            <input
              aria-label="Company workspace UUID"
              className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-xs"
              placeholder="Company UUID"
              value={tenantId}
              onChange={(e) => setTenantId(e.target.value)}
            />
          )}
          <Button variant="secondary" size="sm" onClick={() => void loadTemplates()} disabled={!tenantId || loading}>
            <RefreshCw size={14} /> Refresh
          </Button>
          {canManage && (
            <Button variant="primary" size="sm" onClick={startNewDraft} disabled={!tenantId || busy}>
              <Plus size={14} /> New Draft
            </Button>
          )}
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          {error}
        </div>
      )}

      {!tenantId && (
        <p className="text-xs text-[var(--muted-foreground)]" role="status">
          Select an active company workspace to view or manage governed {KIND_LABELS[selectedKind].toLowerCase()} templates.
        </p>
      )}

      {tenantId && loading && (
        <p className="text-xs text-[var(--muted-foreground)]" role="status">
          Loading governed {KIND_LABELS[selectedKind].toLowerCase()} templates…
        </p>
      )}

      {tenantId && !loading && templates.length === 0 && !editingNew && (
        <p className="text-xs text-[var(--muted-foreground)]" role="status">
          No governed {KIND_LABELS[selectedKind].toLowerCase()} templates exist for this workspace yet.
        </p>
      )}

      {tenantId && templates.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
          <table className="w-full text-left text-xs">
            <thead className="bg-[var(--background)] text-[var(--muted-foreground)]">
              <tr>
                <th className="px-3 py-2 font-medium">Name</th>
                <th className="px-3 py-2 font-medium">Category</th>
                <th className="px-3 py-2 font-medium">Language</th>
                <th className="px-3 py-2 font-medium">Format</th>
                <th className="px-3 py-2 font-medium">Current / Active</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {templates.map((tpl) => (
                <tr key={tpl.id} className="border-t border-[var(--border)]">
                  <td className="px-3 py-2 font-medium text-[var(--foreground)]">{tpl.name}</td>
                  <td className="px-3 py-2">{tpl.category}</td>
                  <td className="px-3 py-2">{tpl.language}</td>
                  <td className="px-3 py-2">{tpl.fileFormat}</td>
                  <td className="px-3 py-2">
                    v{tpl.revision} / {tpl.activeRevision ? `v${tpl.activeRevision}` : "—"}
                  </td>
                  <td className="px-3 py-2">
                    {tpl.archived ? "Archived" : tpl.activeRevision ? "Active" : "Draft"}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <Button variant="secondary" size="sm" onClick={() => void openTemplate(tpl.id)} disabled={busy}>
                      Open
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(editingNew || activeDetail) && (
        <div className="rounded-lg border border-[var(--border)] bg-[var(--background)] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-semibold text-[var(--foreground)]">
              {editingNew
                ? `New ${KIND_LABELS[selectedKind]} Template Draft`
                : `${activeDetail?.name} (v${activeDetail?.revision}${activeDetail?.archived ? " · Archived" : activeDetail?.activeRevision ? ` · Active v${activeDetail.activeRevision}` : " · Draft"})`}
            </h4>
            {!editingNew && activeDetail && canManage && !activeDetail.archived && (
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" size="sm" onClick={() => void handleActivate()} disabled={busy}>
                  <CheckCircle2 size={14} /> Activate v{activeDetail.revision}
                </Button>
                <Button variant="secondary" size="sm" onClick={() => void handleDuplicate()} disabled={busy}>
                  <Copy size={14} /> Duplicate
                </Button>
                <Button variant="secondary" size="sm" onClick={() => void handleArchive()} disabled={busy}>
                  <Archive size={14} /> Archive
                </Button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label className="space-y-1 text-xs">
              <span>Template Name</span>
              <input
                aria-label="Template Name"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5"
                value={name}
                disabled={busy || !canManage || Boolean(activeDetail?.archived)}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="space-y-1 text-xs">
              <span>Category</span>
              <input
                aria-label="Category"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5"
                value={category}
                disabled={busy || !canManage || Boolean(activeDetail?.archived)}
                onChange={(e) => setCategory(e.target.value)}
              />
            </label>
            <label className="space-y-1 text-xs">
              <span>Language</span>
              <select
                aria-label="Language"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5"
                value={language}
                disabled={busy || !canManage || Boolean(activeDetail?.archived)}
                onChange={(e) => setLanguage(e.target.value as ContentTemplateLanguage)}
              >
                {CONTENT_TEMPLATE_LANGUAGES.map((l) => (
                  <option key={l} value={l}>{l}</option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-xs">
              <span>File Format</span>
              <select
                aria-label="File Format"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5"
                value={fileFormat}
                disabled={busy || !canManage || Boolean(activeDetail?.archived)}
                onChange={(e) => setFileFormat(e.target.value as ContentTemplateFormat)}
              >
                {CONTENT_TEMPLATE_FORMATS.map((f) => (
                  <option key={f} value={f}>{f}</option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-xs md:col-span-2">
              <span>Governance Body Record ID (optional, immutable after creation)</span>
              <input
                aria-label="Governance Body Record ID"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5"
                value={bodyRecordId}
                disabled={busy || !canManage || !editingNew}
                onChange={(e) => setBodyRecordId(e.target.value)}
              />
            </label>
            <label className="space-y-1 text-xs md:col-span-2">
              <span>Description</span>
              <input
                aria-label="Description"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5"
                value={description}
                disabled={busy || !canManage || Boolean(activeDetail?.archived)}
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
            <label className="space-y-1 text-xs md:col-span-2">
              <span>Template Body</span>
              <textarea
                aria-label="Template Body"
                rows={4}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 font-mono text-xs"
                value={body}
                disabled={busy || !canManage || Boolean(activeDetail?.archived)}
                onChange={(e) => setBody(e.target.value)}
                placeholder="Meeting: {{meeting_title}} on {{meeting_date}} ({{governance_body}})"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canManage && !activeDetail?.archived && (
              <Button variant="primary" size="sm" onClick={() => void handleSave()} disabled={busy}>
                <Save size={14} /> {editingNew ? "Create Draft" : "Save New Revision"}
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setEditingNew(false);
                setActiveDetail(null);
                setRenderPreview(null);
                clearRequestId();
              }}
              disabled={busy}
            >
              Close
            </Button>
          </div>

          {!editingNew && activeDetail && activeDetail.activeRevision && !activeDetail.archived && (
            <div className="border-t border-[var(--border)] pt-3 space-y-2">
              <div className="text-xs font-semibold text-[var(--foreground)]">
                Render &amp; Bind Active Version (v{activeDetail.activeRevision})
              </div>
              <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                <input
                  aria-label="Meeting Record ID"
                  className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs"
                  placeholder={selectedKind === "document" ? "Meeting Record ID (optional)" : "Meeting Record ID (required)"}
                  value={meetingId}
                  onChange={(e) => setMeetingId(e.target.value)}
                />
                <input
                  aria-label="Draft Target Record ID"
                  className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs"
                  placeholder="Owned draft target record ID"
                  value={targetId}
                  onChange={(e) => setTargetId(e.target.value)}
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" size="sm" onClick={() => void handleRenderPreview()} disabled={busy}>
                  <Eye size={14} /> Preview Render
                </Button>
                <Button variant="secondary" size="sm" onClick={() => void handleBindDraft()} disabled={busy || !targetId.trim()}>
                  Bind to Draft
                </Button>
              </div>
              {renderPreview && (
                <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 text-xs space-y-1">
                  <div className="text-[var(--muted-foreground)]">
                    Rendered SHA-256: <code className="break-all">{renderPreview.sha256}</code>
                  </div>
                  <pre className="whitespace-pre-wrap font-mono text-xs">{renderPreview.body}</pre>
                </div>
              )}
            </div>
          )}

          {versions.length > 0 && (
            <div className="border-t border-[var(--border)] pt-3 space-y-1.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--muted-foreground)]">
                <History size={13} /> Immutable Version History
              </div>
              <ul className="space-y-1 text-xs">
                {versions.map((v) => (
                  <li key={v.revision} className="flex flex-wrap items-center justify-between gap-2">
                    <span>v{v.revision} — {v.name}</span>
                    <span className="text-[var(--muted-foreground)]">{v.sha256.slice(0, 12)}…</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
