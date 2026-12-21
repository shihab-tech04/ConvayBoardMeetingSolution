import React, { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  ChevronDown,
  ChevronRight,
  FileText,
  FolderOpen,
  GripVertical,
  MoreHorizontal,
  PanelLeftClose,
  Plus,
} from "lucide-react";
import type { AgendaSubmission } from "../../../data/boardMeetingData";
import { eligibleTargetParents, type DropPlacement, type OutlineNode } from "./agendaHierarchyEngine";
import { AGENDA_STUDIO_COPY, type AgendaUiLocale } from "./agendaLocalization";

export interface AgendaOutlinePanelProps {
  rootId: string;
  nodes: readonly OutlineNode[];
  allItems: readonly AgendaSubmission[];
  selectedItemId: string;
  locale: AgendaUiLocale;
  busy: boolean;
  onCollapsePanel?: () => void;
  onSelectItem: (itemId: string) => void;
  onAddItem: (parentId: string) => Promise<boolean>;
  onRenameItem: (itemId: string, nextTitle: string) => void;
  onDuplicateItem: (itemId: string) => void;
  onMoveDrop: (sourceId: string, targetId: string, placement: DropPlacement) => void;
  onMoveDirection: (itemId: string, direction: "up" | "down") => void;
  onMoveToParent: (itemId: string, targetParentId: string) => void;
  onRequestRemoveItem: (itemId: string) => void;
}

export function AgendaOutlinePanel({
  rootId,
  nodes,
  allItems,
  selectedItemId,
  locale,
  busy,
  onCollapsePanel,
  onSelectItem,
  onAddItem,
  onRenameItem,
  onDuplicateItem,
  onMoveDrop,
  onMoveDirection,
  onMoveToParent,
  onRequestRemoveItem,
}: AgendaOutlinePanelProps) {
  const copy = AGENDA_STUDIO_COPY[locale].builder;
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set());
  const [menuOpenId, setMenuOpenId] = useState<string | null>(null);
  const [moveSubmenuId, setMoveSubmenuId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropHint, setDropHint] = useState<{ targetId: string; placement: DropPlacement } | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const triggerRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const navRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!menuOpenId) return;
    const closeAndFocusTrigger = () => {
      const prevId = menuOpenId;
      setMenuOpenId(null);
      setMoveSubmenuId(null);
      window.setTimeout(() => {
        triggerRefs.current.get(prevId)?.focus();
      }, 0);
    };
    const handler = (e: MouseEvent) => {
      if (!(e.target as Element).closest(`[data-outline-menu="${menuOpenId}"]`)) {
        setMenuOpenId(null);
        setMoveSubmenuId(null);
      }
    };
    const keyHandler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeAndFocusTrigger();
      }
    };
    document.addEventListener("mousedown", handler);
    document.addEventListener("keydown", keyHandler);
    return () => {
      document.removeEventListener("mousedown", handler);
      document.removeEventListener("keydown", keyHandler);
    };
  }, [menuOpenId]);

  const toggleCollapse = (id: string, title: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      const willCollapse = !next.has(id);
      if (willCollapse) next.add(id);
      else next.delete(id);
      setLiveAnnouncement(`${willCollapse ? "Collapsed" : "Expanded"} child items under ${title}`);
      return next;
    });
  };

  const rootEditable = nodes[0]?.editable ?? false;

  const visibleNodes = nodes.filter((node) => {
    if (node.level === 3 && node.parentId && collapsedIds.has(node.parentId)) {
      return false;
    }
    return true;
  });

  const commitRename = (id: string) => {
    const clean = renameDraft.trim();
    setRenamingId(null);
    if (!clean) {
      toast.error(locale === "bn" ? "আইটেমের শিরোনাম খালি রাখা যাবে না।" : "Item title cannot be blank.");
      return;
    }
    onRenameItem(id, clean);
    setLiveAnnouncement(`Renamed item to ${clean}`);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      <div
        aria-live="polite"
        style={{
          position: "absolute",
          width: 1,
          height: 1,
          overflow: "hidden",
          clip: "rect(0 0 0 0)",
          whiteSpace: "nowrap",
        }}
      >
        {liveAnnouncement}
      </div>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 6,
          padding: "8px 10px",
          borderBottom: "1px solid var(--color-border)",
          flexShrink: 0,
        }}
      >
        <span style={{ fontSize: "0.75rem", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.04em", color: "var(--color-text-secondary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {copy.outlineTitle}
        </span>
        <div style={{ display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
          {rootEditable && (
            <button
              type="button"
              aria-label={copy.addItem}
              onClick={() => {
                void Promise.resolve(onAddItem(rootId)).then((saved) => {
                  if (saved) setLiveAnnouncement("Added new agenda item");
                });
              }}
              disabled={busy}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                padding: "4px 8px",
                minHeight: 28,
                borderRadius: 6,
                border: "1px solid var(--color-border)",
                backgroundColor: "var(--color-surface)",
                color: "var(--color-primary)",
                fontSize: "0.74rem",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              <Plus size={12} aria-hidden="true" />
              <span>{locale === "bn" ? "যোগ করুন" : "Add"}</span>
            </button>
          )}
          {onCollapsePanel && (
            <button
              type="button"
              aria-label={copy.collapseOutline}
              title={copy.collapseOutline}
              onClick={onCollapsePanel}
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                width: 28,
                height: 28,
                borderRadius: 6,
                border: "1px solid var(--color-border)",
                backgroundColor: "var(--color-surface)",
                color: "var(--color-text-secondary)",
                cursor: "pointer",
              }}
            >
              <PanelLeftClose size={13} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      <nav ref={navRef} aria-label={copy.outlineTitle} style={{ flex: 1, overflowY: "auto", padding: "8px 6px" }}>
        {visibleNodes.map((node) => {
          const isRoot = node.level === 1;
          if (isRoot) {
            return (
              <div key={node.item.id} style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px 6px", color: "var(--color-text-secondary)", fontSize: "0.78rem", fontWeight: 600 }}>
                <FolderOpen size={14} aria-hidden="true" />
                <span>{node.item.agenda_title || (locale === "bn" ? "এজেন্ডা" : "Agenda")}</span>
              </div>
            );
          }
          const isSelected = selectedItemId === node.item.id;
          const isCollapsed = collapsedIds.has(node.item.id);
          const isMenuOpen = menuOpenId === node.item.id;
          const indentPx = node.level === 1 ? 4 : node.level === 2 ? 12 : 28;
          const siblingsSameParent = nodes.filter(
            (n) => n.parentId === node.parentId && n.level === node.level,
          );
          const siblingIndex = siblingsSameParent.findIndex((n) => n.item.id === node.item.id);
          const canUp = node.editable && !isRoot && siblingIndex > 0;
          const canDown = node.editable && !isRoot && siblingIndex >= 0 && siblingIndex < siblingsSameParent.length - 1;
          const eligibleParents = isRoot ? [] : eligibleTargetParents(rootId, node.item.id, allItems);
          const dropBefore = dropHint?.targetId === node.item.id && dropHint.placement === "before";
          const dropInside = dropHint?.targetId === node.item.id && dropHint.placement === "inside";
          const dropAfter = dropHint?.targetId === node.item.id && dropHint.placement === "after";

          return (
            <div
              key={node.item.id}
              data-outline-menu={node.item.id}
              style={{
                position: "relative",
                marginBottom: 2,
                borderTop: dropBefore ? "2px solid var(--color-primary)" : "2px solid transparent",
                borderBottom: dropAfter ? "2px solid var(--color-primary)" : "2px solid transparent",
              }}
              draggable={!isRoot && node.editable && !busy}
              onDragStart={(e) => {
                if (isRoot || !node.editable) return;
                setDraggingId(node.item.id);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", node.item.id);
              }}
              onDragEnd={() => {
                setDraggingId(null);
                setDropHint(null);
              }}
              onDragOver={(e) => {
                if (!draggingId || draggingId === node.item.id) return;
                e.preventDefault();
                const nav = navRef.current;
                if (nav) {
                  const navRect = nav.getBoundingClientRect();
                  const edge = 36;
                  if (e.clientY < navRect.top + edge) {
                    nav.scrollTop = Math.max(0, nav.scrollTop - 16);
                  } else if (e.clientY > navRect.bottom - edge) {
                    nav.scrollTop += 16;
                  }
                }
                const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
                const relY = e.clientY - rect.top;
                let placement: DropPlacement = "inside";
                if (!isRoot) {
                  if (relY < rect.height * 0.28) placement = "before";
                  else if (relY > rect.height * 0.72) placement = "after";
                  else placement = node.level === 2 ? "inside" : "after";
                }
                setDropHint({ targetId: node.item.id, placement });
              }}
              onDrop={(e) => {
                e.preventDefault();
                const sourceId = draggingId || e.dataTransfer.getData("text/plain");
                const placement = dropHint?.targetId === node.item.id ? dropHint.placement : isRoot ? "inside" : "after";
                setDraggingId(null);
                setDropHint(null);
                if (sourceId && sourceId !== node.item.id) {
                  onMoveDrop(sourceId, node.item.id, placement);
                  setLiveAnnouncement(`Reordered item ${placement} ${node.item.agenda_title}`);
                }
              }}
            >
              <div
                role="button"
                tabIndex={0}
                aria-current={isSelected ? "true" : undefined}
                onClick={() => onSelectItem(node.item.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectItem(node.item.id);
                  } else if (e.altKey && e.key === "ArrowUp" && canUp) {
                    e.preventDefault();
                    onMoveDirection(node.item.id, "up");
                    setLiveAnnouncement(`Moved ${node.item.agenda_title} up`);
                  } else if (e.altKey && e.key === "ArrowDown" && canDown) {
                    e.preventDefault();
                    onMoveDirection(node.item.id, "down");
                    setLiveAnnouncement(`Moved ${node.item.agenda_title} down`);
                  }
                }}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 5,
                  minHeight: 36,
                  padding: `6px 6px 6px ${indentPx}px`,
                  borderRadius: 6,
                  cursor: "pointer",
                  backgroundColor: dropInside
                    ? "var(--color-primary-alpha-12)"
                    : isSelected
                      ? "var(--color-surface-selected)"
                      : "transparent",
                  color: isSelected ? "var(--color-primary)" : "var(--color-text-primary)",
                  outline: "none",
                }}
              >
                {node.level === 2 && node.hasChildren ? (
                  <button
                    type="button"
                    aria-label={isCollapsed ? "Expand child items" : "Collapse child items"}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleCollapse(node.item.id, node.item.agenda_title || node.serial);
                    }}
                    style={{ border: "none", backgroundColor: "transparent", padding: 4, cursor: "pointer", color: "var(--color-text-secondary)", display: "flex" }}
                  >
                    {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                  </button>
                ) : (
                  <span style={{ width: 17, display: "inline-flex", justifyContent: "center", flexShrink: 0, color: "var(--color-text-muted)" }}>
                    {!isRoot && node.editable ? (
                      <GripVertical size={12} aria-hidden="true" />
                    ) : isRoot ? (
                      <FolderOpen size={13} aria-hidden="true" />
                    ) : (
                      <FileText size={12} aria-hidden="true" />
                    )}
                  </span>
                )}

                {!isRoot && (
                  <span
                    style={{
                      fontSize: "0.74rem",
                      fontWeight: 700,
                      fontVariantNumeric: "tabular-nums",
                      color: isSelected ? "var(--color-primary)" : "var(--color-text-secondary)",
                      minWidth: node.level === 3 ? 28 : 18,
                      flexShrink: 0,
                    }}
                  >
                    {node.serial}
                  </span>
                )}

                {renamingId === node.item.id ? (
                  <input
                    autoFocus
                    aria-label="Rename outline item"
                    value={renameDraft}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onBlur={() => commitRename(node.item.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitRename(node.item.id);
                      if (e.key === "Escape") setRenamingId(null);
                    }}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      border: "1px solid var(--color-primary)",
                      borderRadius: 4,
                      padding: "2px 6px",
                      fontSize: "0.8rem",
                      backgroundColor: "var(--color-input-background)",
                      color: "var(--color-text-primary)",
                    }}
                  />
                ) : (
                  <span
                    title={node.item.agenda_title || "Untitled"}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      fontSize: isRoot ? "0.83rem" : "0.81rem",
                      fontWeight: isRoot || isSelected ? 600 : 500,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {node.item.agenda_title || "Untitled"}
                  </span>
                )}

                {node.editable && (
                  <button
                    ref={(el) => {
                      if (el) triggerRefs.current.set(node.item.id, el);
                      else triggerRefs.current.delete(node.item.id);
                    }}
                    type="button"
                    aria-label={`Options for ${node.item.agenda_title || node.serial}`}
                    aria-haspopup="menu"
                    aria-expanded={isMenuOpen}
                    onClick={(e) => {
                      e.stopPropagation();
                      setMoveSubmenuId(null);
                      setMenuOpenId(isMenuOpen ? null : node.item.id);
                    }}
                    style={{
                      border: "none",
                      backgroundColor: "transparent",
                      width: 28,
                      height: 28,
                      borderRadius: 4,
                      cursor: "pointer",
                      color: "var(--color-text-secondary)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    <MoreHorizontal size={14} />
                  </button>
                )}
              </div>

              {isMenuOpen && (
                <div
                  role="menu"
                  onClick={(e) => e.stopPropagation()}
                  style={{
                    position: "absolute",
                    right: 6,
                    top: "100%",
                    zIndex: 50,
                    minWidth: 184,
                    backgroundColor: "var(--color-surface)",
                    border: "1px solid var(--color-border)",
                    borderRadius: 8,
                    boxShadow: "var(--shadow-md)",
                    padding: "4px",
                  }}
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setRenameDraft(node.item.agenda_title ?? "");
                      setRenamingId(node.item.id);
                      setMenuOpenId(null);
                    }}
                    style={menuBtnStyle()}
                  >
                    Rename
                  </button>

                  {node.level < 3 && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        void Promise.resolve(onAddItem(node.item.id)).then((saved) => {
                          if (saved) setLiveAnnouncement(`Added item under ${node.item.agenda_title}`);
                        });
                        setMenuOpenId(null);
                      }}
                      style={menuBtnStyle()}
                    >
                      {isRoot ? copy.addItem : copy.addChild}
                    </button>
                  )}

                  {!isRoot && (
                    <>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          onDuplicateItem(node.item.id);
                          setLiveAnnouncement(`Duplicated ${node.item.agenda_title}`);
                          setMenuOpenId(null);
                        }}
                        style={menuBtnStyle()}
                      >
                        Duplicate
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={!canUp}
                        onClick={() => {
                          onMoveDirection(node.item.id, "up");
                          setLiveAnnouncement(`Moved ${node.item.agenda_title} up`);
                          setMenuOpenId(null);
                        }}
                        style={menuBtnStyle(canUp)}
                      >
                        Move up
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={!canDown}
                        onClick={() => {
                          onMoveDirection(node.item.id, "down");
                          setLiveAnnouncement(`Moved ${node.item.agenda_title} down`);
                          setMenuOpenId(null);
                        }}
                        style={menuBtnStyle(canDown)}
                      >
                        Move down
                      </button>
                      {node.level === 3 && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            onMoveToParent(node.item.id, rootId);
                            setLiveAnnouncement(`Promoted ${node.item.agenda_title} to top-level item`);
                            setMenuOpenId(null);
                          }}
                          style={menuBtnStyle()}
                        >
                          Promote to top item
                        </button>
                      )}
                      {eligibleParents.length > 0 && (
                        <>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => setMoveSubmenuId(moveSubmenuId === node.item.id ? null : node.item.id)}
                            style={menuBtnStyle()}
                          >
                            Move to parent…
                          </button>
                          {moveSubmenuId === node.item.id && (
                            <div style={{ paddingLeft: 10, borderTop: "1px solid var(--color-border-subtle)", marginTop: 2, paddingTop: 2 }}>
                              {eligibleParents
                                .filter((p) => p.id !== (node.parentId ?? rootId))
                                .map((p) => (
                                  <button
                                    key={p.id}
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      onMoveToParent(node.item.id, p.id);
                                      setLiveAnnouncement(`Moved ${node.item.agenda_title} under ${p.label}`);
                                      setMenuOpenId(null);
                                      setMoveSubmenuId(null);
                                    }}
                                    style={menuBtnStyle()}
                                  >
                                    ↳ {p.label}
                                  </button>
                                ))}
                            </div>
                          )}
                        </>
                      )}
                      <button
                        type="button"
                        role="menuitem"
                        disabled={node.hasChildren}
                        onClick={() => {
                          onRequestRemoveItem(node.item.id);
                          setMenuOpenId(null);
                        }}
                        style={menuBtnStyle(!node.hasChildren, true)}
                      >
                        {node.hasChildren ? "Remove (empty children first)" : "Remove"}
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </nav>
    </div>
  );
}

function menuBtnStyle(enabled = true, danger = false): React.CSSProperties {
  return {
    display: "block",
    width: "100%",
    textAlign: "left",
    padding: "6px 10px",
    borderRadius: 5,
    border: "none",
    backgroundColor: "transparent",
    cursor: enabled ? "pointer" : "not-allowed",
    fontSize: "0.78rem",
    color: !enabled
      ? "var(--color-text-muted)"
      : danger
        ? "var(--color-error)"
        : "var(--color-text-primary)",
  };
}
