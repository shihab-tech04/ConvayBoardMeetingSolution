import React from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";
import { Button } from "../../buttons/Button";

interface Props {
  onRecoverToRegister: () => void;
  children: React.ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class AgendaStudioErrorBoundary extends React.Component<Props, State> {
  state: State = { hasError: false, message: "" };

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error?.message || "An unexpected error occurred in Agenda Studio.",
    };
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        role="alert"
        style={{
          maxWidth: 620,
          margin: "3rem auto",
          padding: "1.5rem",
          borderRadius: "var(--radius-md)",
          border: "1px solid var(--color-error)",
          background: "var(--color-surface)",
          display: "flex",
          flexDirection: "column",
          gap: "0.75rem",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", color: "var(--color-error)" }}>
          <AlertTriangle size={18} aria-hidden="true" />
          <h3 style={{ margin: 0, fontWeight: 700, fontSize: "1rem" }}>Agenda Studio encountered an error</h3>
        </div>
        <p style={{ margin: 0, fontSize: "0.85rem", color: "var(--color-text-secondary)" }}>
          {this.state.message}
        </p>
        <div style={{ display: "flex", gap: "0.5rem" }}>
          <Button
            variant="primary"
            size="sm"
            leadingIcon={RotateCcw}
            onClick={() => {
              this.setState({ hasError: false, message: "" });
              this.props.onRecoverToRegister();
            }}
          >
            Return to Register
          </Button>
        </div>
      </div>
    );
  }
}
