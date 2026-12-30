import React, { useEffect, useRef, useState } from "react";
import { MessageSquare, RefreshCw, Send, Layers } from "lucide-react";
import type { ProjectedChatMessage } from "./liveMeetingPanelHelpers";

export interface LiveChatPanelProps {
  messages: ProjectedChatMessage[];
  activeAgendaKey?: string;
  activeAgendaTitle?: string;
  chatInput: string;
  chatBusy: boolean;
  isEnded: boolean;
  onInputChange: (value: string) => void;
  onSend: () => void;
  onRefresh?: () => void;
}

export function LiveChatPanel({
  messages,
  activeAgendaKey,
  activeAgendaTitle,
  chatInput,
  chatBusy,
  isEnded,
  onInputChange,
  onSend,
  onRefresh,
}: LiveChatPanelProps) {
  const [scope, setScope] = useState<"all" | "agenda">("all");
  const [refreshing, setRefreshing] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const effectiveScope = activeAgendaKey ? scope : "all";
  const visibleMessages =
    effectiveScope === "agenda" && activeAgendaKey
      ? messages.filter((m) => m.agendaKey === activeAgendaKey)
      : messages;

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [visibleMessages.length]);

  const handleRefresh = () => {
    if (!onRefresh || refreshing) return;
    setRefreshing(true);
    Promise.resolve(onRefresh()).finally(() => {
      window.setTimeout(() => setRefreshing(false), 300);
    });
  };

  return (
    <div
      className="convay-live-chat-panel"
      role="region"
      aria-label="Meeting chat"
      style={{
        display: "flex",
        flexDirection: "column",
        flex: 1,
        minHeight: 0,
        margin: "-0.75rem",
      }}
    >
      {/* Header */}
      <div
        style={{
          padding: "0.65rem 0.85rem",
          borderBottom: "1px solid #263449",
          background: "#111a2b",
          display: "flex",
          flexDirection: "column",
          gap: "0.5rem",
          flexShrink: 0,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.5rem" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "0.4rem", minWidth: 0 }}>
            <MessageSquare size={14} style={{ color: "#93c5fd", flexShrink: 0 }} />
            <span style={{ fontSize: "0.8rem", fontWeight: 700, color: "#f1f5f9" }}>Meeting Chat</span>
            <span
              style={{
                fontSize: "0.68rem",
                color: "#94a3b8",
                fontVariantNumeric: "tabular-nums",
              }}
            >
              · {visibleMessages.length}
            </span>
          </div>
          {onRefresh && (
            <button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing}
              title="Refresh chat messages"
              aria-label="Refresh chat messages"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "0.3rem",
                padding: "0.25rem 0.5rem",
                borderRadius: "6px",
                background: "#1e293b",
                border: "1px solid #334155",
                color: "#cbd5e1",
                fontSize: "0.7rem",
                fontWeight: 600,
                cursor: refreshing ? "wait" : "pointer",
                whiteSpace: "nowrap",
              }}
            >
              <RefreshCw size={11} />
              Refresh
            </button>
          )}
        </div>

        {/* Scope filter when an agenda item is active */}
        {activeAgendaKey && (
          <div
            role="group"
            aria-label="Filter chat by scope"
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: "0.25rem",
              padding: "0.18rem",
              borderRadius: "8px",
              background: "#0b1322",
              border: "1px solid #263449",
            }}
          >
            {(
              [
                { id: "all", label: `All (${messages.length})` },
                {
                  id: "agenda",
                  label: `Current Agenda (${messages.filter((m) => m.agendaKey === activeAgendaKey).length})`,
                },
              ] as const
            ).map((opt) => {
              const active = effectiveScope === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setScope(opt.id)}
                  style={{
                    padding: "0.3rem 0.45rem",
                    borderRadius: "6px",
                    border: "none",
                    background: active ? "#1e293b" : "transparent",
                    color: active ? "#f8fafc" : "#94a3b8",
                    fontSize: "0.7rem",
                    fontWeight: active ? 600 : 500,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    fontVariantNumeric: "tabular-nums",
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Messages stream */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          padding: "0.85rem",
          display: "flex",
          flexDirection: "column",
          gap: "0.65rem",
        }}
      >
        {visibleMessages.length === 0 ? (
          <div
            style={{
              margin: "auto 0",
              padding: "1.5rem 1rem",
              textAlign: "center",
              borderRadius: "10px",
              background: "#131e31",
              border: "1px dashed #2d3e56",
            }}
          >
            <MessageSquare size={22} style={{ color: "#475569", margin: "0 auto 0.5rem" }} />
            <p style={{ margin: "0 0 0.25rem", fontSize: "0.8rem", fontWeight: 600, color: "#cbd5e1" }}>
              {effectiveScope === "agenda" ? "No messages for this agenda item" : "No messages yet"}
            </p>
            <p style={{ margin: 0, fontSize: "0.72rem", color: "#94a3b8", lineHeight: 1.5 }}>
              Messages are stored in the meeting audit record and visible to participating members.
            </p>
          </div>
        ) : (
          visibleMessages.map((m) => (
            <div
              key={m.id}
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: m.isSelf ? "flex-end" : "flex-start",
                gap: "0.2rem",
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "0.35rem",
                  flexDirection: m.isSelf ? "row-reverse" : "row",
                  padding: "0 0.15rem",
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: 20,
                    height: 20,
                    borderRadius: "50%",
                    background: m.isSelf ? "var(--color-primary)" : "#334155",
                    color: "#f8fafc",
                    fontSize: "0.6rem",
                    fontWeight: 700,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                  }}
                >
                  {m.senderInitials}
                </span>
                <span style={{ fontSize: "0.72rem", fontWeight: 600, color: m.isSelf ? "#93c5fd" : "#e2e8f0" }}>
                  {m.isSelf ? "You" : m.senderName}
                </span>
                {m.time && (
                  <span style={{ fontSize: "0.65rem", color: "#64748b", fontVariantNumeric: "tabular-nums" }}>
                    {m.time}
                  </span>
                )}
              </div>

              <div
                style={{
                  maxWidth: "90%",
                  padding: "0.55rem 0.7rem",
                  borderRadius: m.isSelf ? "10px 2px 10px 10px" : "2px 10px 10px 10px",
                  background: m.isSelf ? "rgba(37, 99, 235, 0.22)" : "#1e293b",
                  border: `1px solid ${m.isSelf ? "rgba(96, 165, 250, 0.35)" : "#334155"}`,
                  color: "#f1f5f9",
                }}
              >
                {m.agendaTitle && effectiveScope === "all" && (
                  <div
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "0.25rem",
                      marginBottom: "0.3rem",
                      fontSize: "0.64rem",
                      color: "#93c5fd",
                      fontWeight: 600,
                    }}
                  >
                    <Layers size={10} />
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 230 }}>
                      {m.agendaTitle}
                    </span>
                  </div>
                )}
                <p
                  style={{
                    margin: 0,
                    fontSize: "0.8rem",
                    color: "#f1f5f9",
                    lineHeight: 1.5,
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                  }}
                >
                  {m.text}
                </p>
              </div>
            </div>
          ))
        )}
        <div ref={bottomRef} />
      </div>

      {/* Composer */}
      <div
        style={{
          padding: "0.65rem 0.85rem",
          borderTop: "1px solid #263449",
          background: "#111a2b",
          display: "flex",
          flexDirection: "column",
          gap: "0.4rem",
          flexShrink: 0,
        }}
      >
        {activeAgendaTitle && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "0.3rem",
              fontSize: "0.66rem",
              color: "#94a3b8",
              minWidth: 0,
            }}
          >
            <Layers size={10} style={{ color: "#60a5fa", flexShrink: 0 }} />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              Linked to: <strong style={{ color: "#cbd5e1", fontWeight: 600 }}>{activeAgendaTitle}</strong>
            </span>
          </div>
        )}
        <div style={{ display: "flex", alignItems: "center", gap: "0.45rem" }}>
          <input
            aria-label="Chat message"
            value={chatInput}
            disabled={isEnded || chatBusy}
            onChange={(e) => onInputChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                onSend();
              }
            }}
            placeholder={isEnded ? "Meeting has ended" : "Write a message to the meeting…"}
            style={{
              flex: 1,
              minWidth: 0,
              height: 36,
              padding: "0 0.7rem",
              borderRadius: "8px",
              border: "1px solid #334155",
              background: "#0f172a",
              color: "#f1f5f9",
              fontSize: "0.8rem",
              boxSizing: "border-box",
            }}
          />
          <button
            type="button"
            onClick={onSend}
            disabled={isEnded || chatBusy || !chatInput.trim()}
            aria-label="Send chat message"
            style={{
              height: 36,
              padding: "0 0.8rem",
              borderRadius: "8px",
              border: "none",
              background: !isEnded && !chatBusy && chatInput.trim() ? "var(--color-primary)" : "#334155",
              color: !isEnded && !chatBusy && chatInput.trim() ? "var(--color-text-on-primary, #fff)" : "#94a3b8",
              fontSize: "0.76rem",
              fontWeight: 600,
              display: "inline-flex",
              alignItems: "center",
              gap: "0.35rem",
              cursor: !isEnded && !chatBusy && chatInput.trim() ? "pointer" : "not-allowed",
              flexShrink: 0,
              whiteSpace: "nowrap",
            }}
          >
            <Send size={13} />
            {chatBusy ? "Sending…" : "Send"}
          </button>
        </div>
      </div>
    </div>
  );
}
