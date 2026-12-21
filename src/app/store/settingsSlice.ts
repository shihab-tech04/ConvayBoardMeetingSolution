import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import { THEMES, type ThemeId } from "../data/themes";
import { FONTS, type FontId, type FontSizeId } from "../data/fonts";

// ── Storage keys ────────────────────────────────────────────────────────────
const STORAGE_KEY = "gov_ui_settings";

// ── Types ────────────────────────────────────────────────────────────────────
export type UiLanguage = "en" | "bn";

export interface SettingsState {
  themeId: ThemeId;
  fontId: FontId;
  fontSizeId: FontSizeId;
  assessmentYear: string;
  language: UiLanguage;
}

// ── Defaults ─────────────────────────────────────────────────────────────────
const DEFAULT_SETTINGS: SettingsState = {
  themeId: "gov-blue",
  fontId: "inter",
  fontSizeId: "standard",
  assessmentYear: "2024-25",
  language: "en",
};

// ── Persistence helpers ───────────────────────────────────────────────────────

function loadSettings(): SettingsState {
  try {
    const raw = typeof window !== "undefined" ? localStorage.getItem(STORAGE_KEY) : null;
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<SettingsState>;
    const themeId = parsed.themeId && parsed.themeId in THEMES ? parsed.themeId : DEFAULT_SETTINGS.themeId;
    const fontId = parsed.fontId && parsed.fontId in FONTS ? parsed.fontId : DEFAULT_SETTINGS.fontId;
    const fontSizeId: FontSizeId =
      parsed.fontSizeId === "compact" || parsed.fontSizeId === "standard" || parsed.fontSizeId === "large"
        ? parsed.fontSizeId
        : DEFAULT_SETTINGS.fontSizeId;
    return {
      themeId,
      fontId,
      fontSizeId,
      assessmentYear: parsed.assessmentYear ?? DEFAULT_SETTINGS.assessmentYear,
      language: parsed.language === "bn" ? "bn" : DEFAULT_SETTINGS.language,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(state: SettingsState): void {
  try {
    if (typeof window !== "undefined") {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    }
  } catch {
    // Ignore write errors (private browsing mode, storage full, etc.)
  }
}

// ── Slice ─────────────────────────────────────────────────────────────────────

const settingsSlice = createSlice({
  name: "settings",
  initialState: loadSettings,
  reducers: {
    setTheme(state, action: PayloadAction<ThemeId>) {
      state.themeId = action.payload;
    },
    setFont(state, action: PayloadAction<FontId>) {
      state.fontId = action.payload;
    },
    setFontSize(state, action: PayloadAction<FontSizeId>) {
      state.fontSizeId = action.payload;
    },
    setAssessmentYear(state, action: PayloadAction<string>) {
      state.assessmentYear = action.payload;
    },
    setLanguage(state, action: PayloadAction<UiLanguage>) {
      state.language = action.payload;
    },
    resetSettings() {
      return DEFAULT_SETTINGS;
    },
  },
});

export const { setTheme, setFont, setFontSize, setAssessmentYear, setLanguage, resetSettings } = settingsSlice.actions;
export default settingsSlice.reducer;
