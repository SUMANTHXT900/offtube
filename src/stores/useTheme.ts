import { create } from "zustand";
import { api } from "../lib/tauri";

export type ThemeMode = "auto" | "light" | "dark";
export type ThemeAutoRule = "smart" | "system" | "time";
export type ResolvedTheme = "light" | "dark";

const STORAGE_MODE_KEY = "offtube-theme-mode";
const STORAGE_RULE_KEY = "offtube-theme-auto-rule";
const NIGHT_START_HOUR = 19;
const NIGHT_END_HOUR = 7;

function parseMode(value: unknown): ThemeMode | null {
  return value === "auto" || value === "light" || value === "dark" ? value : null;
}

function parseAutoRule(value: unknown): ThemeAutoRule | null {
  return value === "smart" || value === "system" || value === "time" ? value : null;
}

function readStorage(key: string): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage quota or sandbox errors.
  }
}

function isOsDark(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  );
}

function isNightHour(date = new Date()): boolean {
  const hour = date.getHours();
  return hour >= NIGHT_START_HOUR || hour < NIGHT_END_HOUR;
}

function resolveTheme(
  mode: ThemeMode,
  autoRule: ThemeAutoRule,
  osDark = isOsDark(),
  night = isNightHour(),
): { resolved: ResolvedTheme; reason: string } {
  if (mode === "dark") {
    return { resolved: "dark", reason: "Pinned Dark" };
  }
  if (mode === "light") {
    return { resolved: "light", reason: "Pinned Light" };
  }
  if (autoRule === "system") {
    return osDark
      ? { resolved: "dark", reason: "Dark · Device" }
      : { resolved: "light", reason: "Light · Device" };
  }
  if (autoRule === "time") {
    return night
      ? { resolved: "dark", reason: "Dark · Night schedule" }
      : { resolved: "light", reason: "Light · Daytime" };
  }
  // "smart": Device & Time (dark if OS prefers dark OR local hour is night).
  if (osDark && night) {
    return { resolved: "dark", reason: "Dark · Device & Night" };
  }
  if (osDark) {
    return { resolved: "dark", reason: "Dark · Device" };
  }
  if (night) {
    return { resolved: "dark", reason: "Dark · Night schedule" };
  }
  return { resolved: "light", reason: "Light · Daytime" };
}

function applyThemeToDom(resolved: ResolvedTheme): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.classList.toggle("dark", resolved === "dark");
  root.dataset.theme = resolved;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (meta) {
    meta.content = resolved;
  }
}

interface ThemeState {
  mode: ThemeMode;
  autoRule: ThemeAutoRule;
  resolved: ResolvedTheme;
  reason: string;
  setMode: (mode: ThemeMode, persist?: boolean) => void;
  setAutoRule: (rule: ThemeAutoRule, persist?: boolean) => void;
  hydrateFromSettings: (mode?: string | null, rule?: string | null) => void;
  initTheme: () => () => void;
}

const initialMode: ThemeMode = parseMode(readStorage(STORAGE_MODE_KEY)) ?? "auto";
const initialAutoRule: ThemeAutoRule = parseAutoRule(readStorage(STORAGE_RULE_KEY)) ?? "smart";
const initialEval = resolveTheme(initialMode, initialAutoRule);

let activeCleanup: (() => void) | null = null;

export const useTheme = create<ThemeState>()((set, get) => {
  const recompute = (nextMode = get().mode, nextRule = get().autoRule) => {
    const { resolved, reason } = resolveTheme(nextMode, nextRule);
    const cur = get();
    if (
      cur.mode !== nextMode ||
      cur.autoRule !== nextRule ||
      cur.resolved !== resolved ||
      cur.reason !== reason
    ) {
      set({ mode: nextMode, autoRule: nextRule, resolved, reason });
    }
    applyThemeToDom(resolved);
  };

  return {
    mode: initialMode,
    autoRule: initialAutoRule,
    resolved: initialEval.resolved,
    reason: initialEval.reason,

    setMode: (mode, persist = true) => {
      recompute(mode, get().autoRule);
      if (persist) {
        writeStorage(STORAGE_MODE_KEY, mode);
        void api.saveSettings({ theme: mode }).catch(() => {});
      }
    },

    setAutoRule: (rule, persist = true) => {
      recompute(get().mode, rule);
      if (persist) {
        writeStorage(STORAGE_RULE_KEY, rule);
        void api.saveSettings({ theme_auto_rule: rule }).catch(() => {});
      }
    },

    hydrateFromSettings: (mode, rule) => {
      const parsedMode = parseMode(mode);
      const parsedRule = parseAutoRule(rule);
      if (parsedMode) writeStorage(STORAGE_MODE_KEY, parsedMode);
      if (parsedRule) writeStorage(STORAGE_RULE_KEY, parsedRule);
      recompute(parsedMode ?? get().mode, parsedRule ?? get().autoRule);
    },

    initTheme: () => {
      recompute();
      if (activeCleanup) return activeCleanup;
      if (typeof window === "undefined") return () => {};

      const onTick = () => recompute();
      const onVisibility = () => {
        if (document.visibilityState === "visible") {
          recompute();
        }
      };
      const onStorage = (e: StorageEvent) => {
        if (e.key === STORAGE_MODE_KEY || e.key === STORAGE_RULE_KEY || e.key === null) {
          const nextMode = parseMode(readStorage(STORAGE_MODE_KEY)) ?? "auto";
          const nextRule = parseAutoRule(readStorage(STORAGE_RULE_KEY)) ?? "smart";
          recompute(nextMode, nextRule);
        }
      };

      const mq =
        typeof window.matchMedia === "function"
          ? window.matchMedia("(prefers-color-scheme: dark)")
          : null;
      mq?.addEventListener?.("change", onTick);

      const intervalId = window.setInterval(onTick, 60_000);
      document.addEventListener("visibilitychange", onVisibility);
      window.addEventListener("storage", onStorage);

      activeCleanup = () => {
        mq?.removeEventListener?.("change", onTick);
        window.clearInterval(intervalId);
        document.removeEventListener("visibilitychange", onVisibility);
        window.removeEventListener("storage", onStorage);
        activeCleanup = null;
      };

      return activeCleanup;
    },
  };
});
