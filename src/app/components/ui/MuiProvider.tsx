import React from "react";
import { useMemo, type ReactNode } from "react";
import { createTheme, ThemeProvider } from "@mui/material/styles";
import { useSettings } from "../../hooks/useSettings";

const _origError = console.error.bind(console);
console.error = (...args: unknown[]) => {
  if (args.some(a => typeof a === "string" && (a.includes("data-fg") || a.includes("data-fgid")))) return;
  _origError(...args);
};

function buildMuiTheme(isDark: boolean) {
  return createTheme({
    palette: {
      mode: isDark ? "dark" : "light",
    },
    typography: {
      fontFamily: "var(--font-family-base)",
    },
    components: {
      MuiPaper: {
        styleOverrides: {
          root: {
            border: "1px solid var(--color-border)",
            boxShadow: "var(--shadow-md, 0 4px 16px rgba(0,0,0,0.08))",
            borderRadius: "var(--radius-md, 0.5rem)",
            backgroundColor: isDark ? "var(--color-surface-raised, #272B36)" : "var(--color-surface)",
            backgroundImage: "none",
            color: "var(--color-text-primary)",
            fontFamily: "var(--font-family-base)",
          },
        },
      },
      MuiMenu: {
        styleOverrides: {
          paper: { marginTop: "0.25rem" },
          list: { padding: "0.25rem" },
        },
      },
      MuiMenuItem: {
        styleOverrides: {
          root: {
            fontFamily: "var(--font-family-base)",
            fontSize: "0.8125rem",
            color: "var(--color-text-primary)",
            borderRadius: "var(--radius-sm, 0.375rem)",
            minHeight: "2.25rem",
            "&:hover": {
              backgroundColor: "var(--color-primary-alpha-6)",
              color: "var(--color-primary)",
            },
            "&.Mui-selected": {
              backgroundColor: "var(--color-primary-alpha-10)",
              color: "var(--color-primary)",
              fontWeight: 600,
              "&:hover": { backgroundColor: "var(--color-primary-alpha-12)" },
            },
            "&.Mui-focused": { backgroundColor: "var(--color-primary-alpha-6)" },
          },
        },
      },
      MuiOutlinedInput: {
        styleOverrides: {
          root: {
            fontFamily: "var(--font-family-base)",
            borderRadius: "var(--radius-md, 0.5rem)",
            backgroundColor: isDark ? "var(--color-input-background, #20232D)" : "var(--color-surface)",
            color: "var(--color-text-primary)",
            fontSize: "0.875rem",
            "&:hover .MuiOutlinedInput-notchedOutline": {
              borderColor: isDark ? "var(--color-border-strong, #4A5060)" : "var(--color-primary)",
            },
            "&.Mui-focused .MuiOutlinedInput-notchedOutline": {
              borderColor: "var(--color-input-focus, var(--color-primary))",
            },
          },
          notchedOutline: {
            borderColor: isDark ? "var(--color-input-border, #414756)" : "var(--color-border)",
          },
        },
      },
      MuiInputLabel: {
        styleOverrides: {
          root: {
            fontFamily: "var(--font-family-base)",
            color: "var(--color-text-secondary)",
            fontSize: "0.875rem",
            "&.Mui-focused": { color: "var(--color-primary)" },
            "&.Mui-error": { color: "var(--color-error)" },
          },
        },
      },
      MuiFormHelperText: {
        styleOverrides: {
          root: {
            fontFamily: "var(--font-family-base)",
            fontSize: "0.75rem",
            marginLeft: 0,
            color: "var(--color-text-secondary)",
            "&.Mui-error": { color: "var(--color-error)" },
          },
        },
      },
      MuiSelect: {
        styleOverrides: {
          icon: { color: "var(--color-text-secondary)" },
        },
      },
      MuiPopover: {
        styleOverrides: {
          paper: {
            border: "1px solid var(--color-border)",
            boxShadow: "var(--shadow-md, 0 4px 16px rgba(0,0,0,0.08))",
            backgroundColor: isDark ? "var(--color-surface-overlay, #2D323F)" : "var(--color-surface)",
            backgroundImage: "none",
          },
        },
      },
      MuiCssBaseline: { styleOverrides: "" },
    },
    shadows: [
      "none",
      "0 1px 3px rgba(0,0,0,0.04)",
      "0 2px 6px rgba(0,0,0,0.06)",
      "0 4px 12px rgba(0,0,0,0.08)",
      "0 4px 16px rgba(0,0,0,0.08)",
      ...Array(20).fill("0 4px 20px rgba(0,0,0,0.10)"),
    ] as any,
  });
}

export function MuiProvider({ children, ...rest }: { children: ReactNode; [key: string]: unknown }) {
  void rest;
  const { themeId } = useSettings();
  const isDark = themeId === "dark-mode";
  const muiTheme = useMemo(() => buildMuiTheme(isDark), [isDark]);
  return <ThemeProvider theme={muiTheme}>{children}</ThemeProvider>;
}
