import { useState, useMemo, useCallback } from "react";
import { Plus, FileStack } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../../components/buttons/Button";
import { UnifiedDataTable } from "../../components/tables/UnifiedDataTable";
import { AppModal } from "../../components/modals/AppModal";
import { SConfirmModal } from "../../components/modals/SConfirmModal";
import { useMeetingTemplateRegistry } from "../../data/boardMeetingData";
import { MeetingTemplateMarketplace } from "../subscribers/MeetingTemplateMarketplace";
import type { TableRow } from "../modulePageUtils";
import { BADGE, fc } from "../modulePageUtils";

export function MeetingTemplatePage() {
  const registry = useMeetingTemplateRegistry();
  const [modalOpen, setModalOpen] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);

  const rows = useMemo(() => registry.items.map(t => ({
    ...t,
    id: t.id,
    template_name: t.template_name,
    meeting_type: t.meeting_type,
    updated_at: t.created_at ? t.created_at.slice(0, 10) : "—",
    status: t.status || "Active",
  })), [registry.items]);

  const cols = [
    fc("template_name", "Template Name"),
    fc("meeting_type", "Meeting Type"),
    fc("updated_at", "Last Updated"),
    BADGE("status", "Status"),
  ];

  const handleView = useCallback((row: TableRow) => {
    setSelectedTemplateId(String(row.id));
    setModalOpen(true);
  }, []);

  const handleEdit = useCallback((row: TableRow) => {
    setSelectedTemplateId(String(row.id));
    setModalOpen(true);
  }, []);

  const handleDelete = useCallback(async (row: TableRow) => {
    const id = String(row.id);
    try {
      registry.remove?.(id);
      toast.success("Meeting template deleted.");
    } catch {
      toast.error("Could not delete meeting template.");
    }
  }, [registry]);

  const actions = [
    { id: "view", label: "View Details" },
    { id: "edit", label: "Edit Template" },
    { id: "delete", label: "Delete", tone: "danger" as const },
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
            onClick={() => {
              setSelectedTemplateId(null);
              setModalOpen(true);
            }}
          >
            Create Meeting Template
          </Button>
        </div>
      </div>

      <UnifiedDataTable
        title="Meeting Templates"
        countLabel="templates"
        singularLabel="template"
        totalCount={rows.length}
        cols={cols}
        rows={rows}
        actions={actions}
        onViewRow={handleView}
        onCustomAction={(actionId, row) => {
          if (actionId === "edit") handleEdit(row);
          else if (actionId === "delete") void handleDelete(row);
          else handleView(row);
        }}
        loading={registry.loading}
        error={registry.error}
        onRetry={() => { void registry.refresh?.(); }}
        emptyLabel="No meeting templates found."
        filteredEmptyLabel="No templates match the current filter or search."
        mobileCardMapping={{
          primary: "template_name",
          identifier: "template_id",
          meta: ["meeting_type"],
          status: "status",
          date: "updated_at",
        }}
      />

      {modalOpen && (
        <AppModal
          title={selectedTemplateId ? "Edit Meeting Template" : "Create Meeting Template"}
          onClose={() => {
            setConfirmDiscard(true);
          }}
        >
          <div style={{ padding: 4, maxHeight: "80vh", overflowY: "auto" }}>
            <MeetingTemplateMarketplace />
          </div>
        </AppModal>
      )}

      {confirmDiscard && (
        <SConfirmModal
          title="Discard changes?"
          message="Are you sure you want to close without saving your template changes?"
          confirmLabel="Discard"
          danger
          onClose={() => setConfirmDiscard(false)}
          onConfirm={() => {
            setConfirmDiscard(false);
            setModalOpen(false);
            setSelectedTemplateId(null);
          }}
        />
      )}
    </main>
  );
}
