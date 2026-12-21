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
import { Button } from "../../buttons/Button";
import { IconButton } from "../../buttons/IconButton";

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
          gap: "0.375rem",
          padding: "0.5rem 0.625rem",
          borderBottom: "1px solid var(--color-border)",
          flexShrink: 0,
        }}
      >
        <h2 style={{ margin: 0, fontSize: "0.8125rem", fontWeight: 700, color: "var(--color-text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {copy.outlineTitle}
        </h2>
        <div style={{ display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
          {rootEditable && (
            <Button
              variant="secondary"
              size="xs"
              leadingIcon={Plus}
              aria-label={copy.addItem}
              onClick={() => {
                void Promise.resolve(onAddItem(rootId)).then((saved) => {
                  if (saved) setLiveAnnouncement("Added new agenda item");
                });
              }}
              disabled={busy}
            >
              {locale === "bn" ? "যোগ করুন" : "Add"}
            </Button>
          )}
          {onCollapsePanel && (
            <IconButton
              icon={PanelLeftClose}
              size="xs"
              variant="default"
              label={copy.collapseOutline}
              onClick={onCollapsePanel}
            />
          )}
        </div>
      </div>

      <nav ref={navRef} aria-label={copy.outlineTitle} style={{ flex: 1, overflowY: "auto", padding: "8px 6px" }}>
        {visibleNodes.map((node) => {
          const isRoot = node.level === 1;
          if (isRoot) {
            return (
              <div key={node.item.id} style={{ display: "flex", alignItems: "center", gap: "0.375rem", padding: "0.5rem 0.375rem", color: "var(--color-text-secondary)", fontSize: "0.78rem", fontWeight: 600 }}>
                <FolderOpen size={14} aria-hidden="true" />
                <p style={{ margin: 0 }}>{node.item.agenda_title || (locale === "bn" ? "এজেন্ডা" : "Agenda")}</p>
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
                  <IconButton
                    icon={isCollapsed ? ChevronRight : ChevronDown}
                    size="xs"
                    variant="ghost"
                    label={isCollapsed ? "Expand child items" : "Collapse child items"}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleCollapse(node.item.id, node.item.agenda_title || node.serial);
                    }}
                  />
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
                  <p
                    style={{
                      margin: 0,
                      fontSize: "0.75rem",
                      fontWeight: 700,
                      fontVariantNumeric: "tabular-nums",
                      color: isSelected ? "var(--color-primary)" : "var(--color-text-secondary)",
                      minWidth: node.level === 3 ? "1.75rem" : "1.125rem",
                      flexShrink: 0,
                    }}
                  >
                    {node.serial}
                  </p>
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
                    className="studio-input studio-input--compact"
                    style={{ flex: 1, minWidth: 0, height: "1.625rem", padding: "0.125rem 0.5rem" }}
                  />
                ) : (
                  <p
                    title={node.item.agenda_title || "Untitled"}
                    style={{
                      margin: 0,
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
                  </p>
                )}

                {node.editable && (
                  <button
                    ref={(el) => {
                      if (el) triggerRefs.current.set(node.item.id, el);
                      else triggerRefs.current.delete(node.item.id);
                    }}
                    type="button"
                    className="app-icon-btn app-icon-btn--xs app-icon-btn--ghost"
                    aria-label={`Options for ${node.item.agenda_title || node.serial}`}
                    aria-haspopup="menu"
                    aria-expanded={isMenuOpen}
                    onClick={(e) => {
                      e.stopPropagation();
                      setMoveSubmenuId(null);
                      setMenuOpenId(isMenuOpen ? null : node.item.id);
                    }}
                  >
                    <MoreHorizontal size={14} />
                  </button>
                )}
              </div>

              {isMenuOpen && (
                <div
                  role="menu"
                  className="studio-menu"
                  onClick={(e) => e.stopPropagation()}
                  style={{ position: "absolute", right: 6, top: "100%", zIndex: 50, minWidth: 184 }}
                >
                  <button
                    type="button"
                    role="menuitem"
                    className="studio-menu__item"
                    onClick={() => {
                      setRenameDraft(node.item.agenda_title ?? "");
                      setRenamingId(node.item.id);
                      setMenuOpenId(null);
                    }}
                  >
                    Rename
                  </button>

                  {node.level < 3 && (
                    <button
                      type="button"
                      role="menuitem"
                      className="studio-menu__item"
                      onClick={() => {
                        void Promise.resolve(onAddItem(node.item.id)).then((saved) => {
                          if (saved) setLiveAnnouncement(`Added item under ${node.item.agenda_title}`);
                        });
                        setMenuOpenId(null);
                      }}
                    >
                      {isRoot ? copy.addItem : copy.addChild}
                    </button>
                  )}

                  {!isRoot && (
                    <>
                      <button
                        type="button"
                        role="menuitem"
                        className="studio-menu__item"
                        onClick={() => {
                          onDuplicateItem(node.item.id);
                          setLiveAnnouncement(`Duplicated ${node.item.agenda_title}`);
                          setMenuOpenId(null);
                        }}
                      >
                        Duplicate
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="studio-menu__item"
                        disabled={!canUp}
                        onClick={() => {
                          onMoveDirection(node.item.id, "up");
                          setLiveAnnouncement(`Moved ${node.item.agenda_title} up`);
                          setMenuOpenId(null);
                        }}
                      >
                        Move up
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="studio-menu__item"
                        disabled={!canDown}
                        onClick={() => {
                          onMoveDirection(node.item.id, "down");
                          setLiveAnnouncement(`Moved ${node.item.agenda_title} down`);
                          setMenuOpenId(null);
                        }}
                      >
                        Move down
                      </button>
                      {node.level === 3 && (
                        <button
                          type="button"
                          role="menuitem"
                          className="studio-menu__item"
                          onClick={() => {
                            onMoveToParent(node.item.id, rootId);
                            setLiveAnnouncement(`Promoted ${node.item.agenda_title} to top-level item`);
                            setMenuOpenId(null);
                          }}
                        >
                          Promote to top item
                        </button>
                      )}
                      {eligibleParents.length > 0 && (
                        <>
                          <button
                            type="button"
                            role="menuitem"
                            className="studio-menu__item"
                            onClick={() => setMoveSubmenuId(moveSubmenuId === node.item.id ? null : node.item.id)}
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
                                    className="studio-menu__item"
                                    onClick={() => {
                                      onMoveToParent(node.item.id, p.id);
                                      setLiveAnnouncement(`Moved ${node.item.agenda_title} under ${p.label}`);
                                      setMenuOpenId(null);
                                      setMoveSubmenuId(null);
                                    }}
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
                        className="studio-menu__item studio-menu__item--danger"
                        disabled={node.hasChildren}
                        onClick={() => {
                          onRequestRemoveItem(node.item.id);
                          setMenuOpenId(null);
                        }}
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
