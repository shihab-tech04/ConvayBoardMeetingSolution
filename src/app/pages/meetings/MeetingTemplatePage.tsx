import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { Plus, Eye, Pencil } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../../components/buttons/Button";
import { UnifiedDataTable } from "../../components/tables/UnifiedDataTable";
import { AppModal } from "../../components/modals/AppModal";
import { SConfirmModal } from "../../components/modals/SConfirmModal";
import { AppTextField } from "../../components/forms/AppTextField";
import { AppSelectField } from "../../components/forms/AppSelectField";
import {
  listManagedTemplates,
  readManagedTemplate,
  saveTemplateVersion,
  validateMeetingTemplateDefinition,
  type MeetingTemplateDirectoryEntry,
  type MeetingTemplateVersion,
  type MeetingTemplateDefinition,
  type MeetingFieldType,
} from "../../services/saas/meetingTemplateControl";
import type { TableRow } from "../../pages/modulePageUtils";
import { BADGE, fc } from "../../pages/modulePageUtils";

const fieldTypes: MeetingFieldType[] = [
  "text", "textarea", "date", "datetime", "number", "select", "multiselect", "checkbox",
  "file", "participants", "agenda", "resolution", "quorum", "meeting_room", "duration",
];

interface DraftForm {
  key: string;
  title: string;
  description: string;
  definition: MeetingTemplateDefinition;
}

const freshDraft = (): DraftForm => ({
  key: "",
  title: "",
  description: "",
  definition: {
    steps: [{
      id: "step_" + crypto.randomUUID().slice(0, 8),
      title: "Meeting information",
      fields: [{ id: "field_" + crypto.randomUUID().slice(0, 8), label: "Meeting title", type: "text" as MeetingFieldType, required: true }],
    }],
  },
});

export function MeetingTemplatePage() {
  const [templates, setTemplates] = useState<MeetingTemplateDirectoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | undefined>(undefined);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

  // Modal / Editor state
  const [modalOpen, setModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<"create" | "edit" | "view">("create");
  const [activeTemplate, setActiveTemplate] = useState<MeetingTemplateVersion | null>(null);
  const [draft, setDraft] = useState<DraftForm>(freshDraft);
  const [initialDraftSnapshot, setInitialDraftSnapshot] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const mutationLock = useRef(false);

  const loadTemplates = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const items = await listManagedTemplates(null);
      setTemplates(items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load meeting templates");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTemplates();
  }, [loadTemplates]);

  const hasUnsavedChanges = useMemo(() => {
    if (modalMode === "view") return false;
    const currentSnapshot = JSON.stringify({
      title: draft.title,
      description: draft.description,
      definition: draft.definition,
    });
    return currentSnapshot !== initialDraftSnapshot;
  }, [modalMode, draft, initialDraftSnapshot]);

  const handleOpenCreate = () => {
    const fresh = freshDraft();
    setDraft(fresh);
    setInitialDraftSnapshot(JSON.stringify({
      title: fresh.title,
      description: fresh.description,
      definition: fresh.definition,
    }));
    setActiveTemplate(null);
    setModalMode("create");
    setFormError("");
    setRequestId(crypto.randomUUID());
    setModalOpen(true);
  };

  const handleOpenEdit = async (row: TableRow, viewOnly = false) => {
    const id = String(row.id ?? row.template_id ?? "");
    const rev = Number(row.revision ?? 1);
    if (!id) return;
    setBusy(true);
    setFormError("");
    try {
      const detail = await readManagedTemplate(id, rev);
      setActiveTemplate(detail);
      const d: DraftForm = {
        key: detail.template_key,
        title: detail.title,
        description: detail.description,
        definition: detail.definition,
      };
      setDraft(d);
      setInitialDraftSnapshot(JSON.stringify({
        title: d.title,
        description: d.description,
        definition: d.definition,
      }));
      setModalMode(viewOnly ? "view" : "edit");
      setRequestId(crypto.randomUUID());
      setModalOpen(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Unable to load template details");
    } finally {
      setBusy(false);
    }
  };

  const handleSave = async () => {
    if (busy || mutationLock.current || modalMode === "view") return;
    setFormError("");
    try {
      if (draft.title.trim().length < 3 || draft.title.trim().length > 160) {
        throw new Error("Template title must be 3–160 characters");
      }
      if (modalMode === "create" && !/^[a-z][a-z0-9_-]{2,63}$/.test(draft.key)) {
        throw new Error("Template key must be 3–64 lowercase letters, digits, dashes or underscores");
      }
      validateMeetingTemplateDefinition(draft.definition);

      const action = modalMode === "create" ? "create" : "revise";
      const payload = modalMode === "create"
        ? {
            request_id: requestId,
            tenant_id: null,
            template_key: draft.key,
            title: draft.title.trim(),
            description: draft.description,
            definition: draft.definition,
          }
        : {
            request_id: requestId,
            tenant_id: null,
            template_id: activeTemplate!.id,
            expected_revision: activeTemplate!.current_revision,
            title: draft.title.trim(),
            description: draft.description,
            definition: draft.definition,
          };

      mutationLock.current = true;
      setBusy(true);
      await saveTemplateVersion(action, payload);
      toast.success(modalMode === "create" ? "Meeting template created" : "Meeting template revision saved");
      setModalOpen(false);
      setRequestId(crypto.randomUUID());
      void loadTemplates();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unable to save meeting template";
      setFormError(msg);
      toast.error(msg);
    } finally {
      mutationLock.current = false;
      setBusy(false);
    }
  };

  const handlePublish = async () => {
    if (!activeTemplate || busy || mutationLock.current) return;
    try {
      mutationLock.current = true;
      setBusy(true);
      await saveTemplateVersion("publish", {
        request_id: requestId,
        tenant_id: null,
        template_id: activeTemplate.id,
        expected_revision: activeTemplate.current_revision,
      });
      toast.success("Meeting template published");
      setModalOpen(false);
      setRequestId(crypto.randomUUID());
      void loadTemplates();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Publishing failed");
    } finally {
      mutationLock.current = false;
      setBusy(false);
    }
  };

  // Table rows mapping
  const tableRows = useMemo(() => templates.map(t => ({
    ...t,
    id: t.id,
    template_name: t.title,
    template_key: t.template_key,
    revision: `v${t.revision}`,
    status: t.published_revision !== null ? "Published" : "Draft",
    updated_at: t.updated_at ? t.updated_at.slice(0, 10) : "—",
  })), [templates]);

  const filteredRows = useMemo(() => {
    if (!search.trim()) return tableRows;
    const q = search.toLowerCase();
    return tableRows.filter(r =>
      String(r.template_name ?? "").toLowerCase().includes(q) ||
      String(r.template_key ?? "").toLowerCase().includes(q) ||
      String(r.description ?? "").toLowerCase().includes(q)
    );
  }, [tableRows, search]);

  const cols = [
    fc("template_name", "Template Name"),
    fc("template_key", "Template Key"),
    fc("revision", "Revision"),
    BADGE("status", "Status"),
    fc("updated_at", "Last Updated"),
  ];

  const actions = [
    { id: "view", label: "View Details", icon: Eye },
    { id: "edit", label: "Edit Template", icon: Pencil },
  ];

  return (
    <main className="table-page sub-page">
      <nav aria-label="Breadcrumb" style={{ marginBottom: 12, fontSize: 13, color: "var(--text-secondary)" }}>
        Home &gt; Meetings &gt; Meeting Template
      </nav>

      <div className="table-page__header">
        <div>
          <h1 className="table-page__title">Meeting Template</h1>
          <p className="table-page__desc">
            Create and manage reusable meeting templates.
          </p>
        </div>

        <div className="table-page__actions">
          <Button
            variant="primary"
            size="md"
            leadingIcon={Plus}
            onClick={handleOpenCreate}
          >
            Create Meeting Template
          </Button>
        </div>
      </div>

      <UnifiedDataTable
        title="Meeting Templates"
        countLabel="templates"
        singularLabel="template"
        totalCount={filteredRows.length}
        cols={cols}
        rows={filteredRows}
        actions={actions}
        onViewRow={(row: TableRow) => void handleOpenEdit(row, true)}
        onActionClick={(actionId: string, row: TableRow) => {
          if (actionId === "edit") void handleOpenEdit(row, false);
          else void handleOpenEdit(row, true);
        }}
        search={search}
        searchPlaceholder="Search meeting templates…"
        onSearchChange={(v) => { setSearch(v); setPage(1); }}
        page={page}
        perPage={10}
        onPageChange={setPage}
        loading={loading}
        error={error}
        onRetry={() => void loadTemplates()}
        emptyLabel="No meeting templates found."
        filteredEmptyLabel="No templates match the current search."
        sortKey={sortKey}
        sortDir={sortDir}
        onSort={(key) => {
          if (sortKey === key) setSortDir(p => p === "asc" ? "desc" : "asc");
          else { setSortKey(key); setSortDir("asc"); }
        }}
        mobileCardMapping={{
          primary: "template_name",
          identifier: "template_key",
          meta: ["revision"],
          status: "status",
          date: "updated_at",
        }}
      />

      {modalOpen && (
        <AppModal
          open={modalOpen}
          title={modalMode === "create" ? "Create Meeting Template" : modalMode === "edit" ? "Edit Meeting Template" : "Meeting Template Details"}
          onClose={() => {
            if (hasUnsavedChanges) setConfirmDiscard(true);
            else setModalOpen(false);
          }}
          size="lg"
          footer={
            <div style={{ display: "flex", justifyContent: "space-between", width: "100%", alignItems: "center" }}>
              <div>
                {activeTemplate && activeTemplate.state === "draft" && modalMode === "edit" && (
                  <Button variant="secondary" size="sm" disabled={busy || hasUnsavedChanges} onClick={() => void handlePublish()}>
                    Publish Revision
                  </Button>
                )}
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <Button variant="secondary" size="sm" onClick={() => {
                  if (hasUnsavedChanges) setConfirmDiscard(true);
                  else setModalOpen(false);
                }}>
                  {modalMode === "view" ? "Close" : "Cancel"}
                </Button>
                {modalMode !== "view" && (
                  <Button variant="primary" size="sm" disabled={busy} loading={busy} onClick={() => void handleSave()}>
                    {modalMode === "create" ? "Create Template" : "Save Revision"}
                  </Button>
                )}
              </div>
            </div>
          }
        >
          <div style={{ display: "grid", gap: 16, padding: 4 }}>
            {formError && (
              <p role="alert" style={{ color: "#b91c1c", fontSize: 13, background: "#fef2f2", padding: "8px 12px", borderRadius: 8 }}>
                {formError}
              </p>
            )}

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <AppTextField
                id="template-title"
                label="Meeting type name"
                required
                value={draft.title}
                disabled={modalMode === "view" || busy}
                onChange={(title) => setDraft(prev => ({ ...prev, title }))}
              />
              <AppTextField
                id="template-key"
                label="Template key"
                required
                helper="Lowercase unique key, e.g. board_meeting"
                value={draft.key}
                disabled={modalMode !== "create" || busy}
                onChange={(key) => setDraft(prev => ({ ...prev, key }))}
              />
            </div>

            <AppTextField
              id="template-desc"
              label="Description"
              value={draft.description}
              disabled={modalMode === "view" || busy}
              onChange={(description) => setDraft(prev => ({ ...prev, description }))}
            />

            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 8 }}>
              <h3 style={{ fontWeight: 650, fontSize: 16 }}>Meeting creation steps ({draft.definition.steps.length})</h3>
              {modalMode !== "view" && draft.definition.steps.length < 20 && (
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => {
                  setDraft(prev => ({
                    ...prev,
                    definition: {
                      ...prev.definition,
                      steps: [
                        ...prev.definition.steps,
                        { id: "step_" + crypto.randomUUID().slice(0, 8), title: "New step", fields: [] },
                      ],
                    },
                  }));
                }}>
                  Add step
                </Button>
              )}
            </div>

            {draft.definition.steps.map((step, i) => (
              <div key={step.id} style={{ border: "1px solid var(--border-color,#dce1e8)", borderRadius: 10, padding: 12, background: "var(--surface)" }}>
                <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 10 }}>
                  <div style={{ flex: 1 }}>
                    <AppTextField
                      id={`step-title-${step.id}`}
                      label={`Step ${i + 1} title`}
                      required
                      value={step.title}
                      disabled={modalMode === "view" || busy}
                      onChange={(title) => {
                        const steps = [...draft.definition.steps];
                        steps[i] = { ...step, title };
                        setDraft(prev => ({ ...prev, definition: { ...prev.definition, steps } }));
                      }}
                    />
                  </div>
                  {modalMode !== "view" && draft.definition.steps.length > 1 && (
                    <Button variant="tertiary" size="sm" disabled={busy} onClick={() => {
                      const steps = draft.definition.steps.filter((_, idx) => idx !== i);
                      setDraft(prev => ({ ...prev, definition: { ...prev.definition, steps } }));
                    }}>
                      Remove step
                    </Button>
                  )}
                </div>

                <div style={{ display: "grid", gap: 8, paddingLeft: 12, borderLeft: "2px solid var(--border-color,#dce1e8)" }}>
                  {step.fields.map((field, j) => (
                    <div key={field.id} style={{ display: "grid", gridTemplateColumns: "1fr 140px 120px auto", gap: 8, alignItems: "center" }}>
                      <AppTextField
                        id={`field-label-${field.id}`}
                        label="Field label"
                        value={field.label}
                        disabled={modalMode === "view" || busy}
                        onChange={(label) => {
                          const steps = [...draft.definition.steps];
                          const fields = [...step.fields];
                          fields[j] = { ...field, label };
                          steps[i] = { ...step, fields };
                          setDraft(prev => ({ ...prev, definition: { ...prev.definition, steps } }));
                        }}
                      />
                      <AppSelectField
                        id={`field-type-${field.id}`}
                        label="Field type"
                        value={field.type}
                        disabled={modalMode === "view" || busy}
                        onChange={(type) => {
                          const steps = [...draft.definition.steps];
                          const fields = [...step.fields];
                          fields[j] = { ...field, type: type as MeetingFieldType };
                          steps[i] = { ...step, fields };
                          setDraft(prev => ({ ...prev, definition: { ...prev.definition, steps } }));
                        }}
                        options={fieldTypes.map(t => ({ value: t, label: t.replace(/_/g, " ") }))}
                      />
                      <AppSelectField
                        id={`field-req-${field.id}`}
                        label="Required"
                        value={field.required ? "yes" : "no"}
                        disabled={modalMode === "view" || busy}
                        onChange={(v) => {
                          const steps = [...draft.definition.steps];
                          const fields = [...step.fields];
                          fields[j] = { ...field, required: v === "yes" };
                          steps[i] = { ...step, fields };
                          setDraft(prev => ({ ...prev, definition: { ...prev.definition, steps } }));
                        }}
                        options={[{ value: "yes", label: "Required" }, { value: "no", label: "Optional" }]}
                      />
                      {modalMode !== "view" && (
                        <Button variant="tertiary" size="sm" disabled={busy} onClick={() => {
                          const steps = [...draft.definition.steps];
                          const fields = step.fields.filter((_, idx) => idx !== j);
                          steps[i] = { ...step, fields };
                          setDraft(prev => ({ ...prev, definition: { ...prev.definition, steps } }));
                        }}>
                          Remove
                        </Button>
                      )}
                    </div>
                  ))}
                  {modalMode !== "view" && step.fields.length < 30 && (
                    <Button variant="secondary" size="sm" disabled={busy} onClick={() => {
                      const steps = [...draft.definition.steps];
                      const fields = [
                        ...step.fields,
                        { id: "field_" + crypto.randomUUID().slice(0, 8), label: "New field", type: "text" as MeetingFieldType, required: false },
                      ];
                      steps[i] = { ...step, fields };
                      setDraft(prev => ({ ...prev, definition: { ...prev.definition, steps } }));
                    }}>
                      Add field
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </AppModal>
      )}

      {confirmDiscard && (
        <SConfirmModal
          title="Discard changes?"
          message="Are you sure you want to close without saving your template changes?"
          confirmLabel="Discard changes"
          danger
          onClose={() => setConfirmDiscard(false)}
          onConfirm={() => {
            setConfirmDiscard(false);
            setModalOpen(false);
          }}
        />
      )}
    </main>
  );
}
