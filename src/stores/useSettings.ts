import { create } from "zustand";
import { api, type BandwidthStatus, type EngineProgress, type EngineStatus, type UpdateCheck } from "../lib/tauri";
import { useTheme } from "./useTheme";

export const FRAGMENT_OPTIONS = [1, 2, 4, 8, 16] as const;
export const DEFAULT_FRAGMENTS = 4;

export type BusyOp = "load" | "check" | "update" | "pick" | "speed";

interface SettingsState {
  downloadDir: string;
  preferNightly: boolean;
  extraArgs: string;
  /** Explicit fragment count, or null = Auto (speed-probed). */
  fragments: number | null;
  autofetch: boolean;
  bandwidth: BandwidthStatus | null;
  engine: EngineStatus | null;
  engineProgress: EngineProgress | null;
  updateCheck: UpdateCheck | null;
  busy: Partial<Record<BusyOp, boolean>>;
  notice: string | null;
  noticeTone: "info" | "error";
  loaded: boolean;
  loadFailed: boolean;
  load: () => Promise<void>;
  setDownloadDir: (dir: string | null) => Promise<void>;
  pickDir: () => Promise<void>;
  setNightly: (v: boolean) => Promise<void>;
  setExtraArgs: (v: string) => void;
  flushExtraArgs: () => Promise<void>;
  setFragments: (v: number | null) => Promise<void>;
  setAutofetch: (v: boolean) => Promise<void>;
  checkUpdate: () => Promise<void>;
  runUpdate: () => Promise<void>;
  reprobe: () => Promise<void>;
  setBandwidth: (b: BandwidthStatus | null) => void;
  setEngine: (e: EngineStatus | null) => void;
  setEngineProgress: (p: EngineProgress | null) => void;
  dismissNotice: () => void;
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
let fragSeq = 0;

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export const useSettings = create<SettingsState>()((set, get) => ({
  downloadDir: "",
  preferNightly: false,
  extraArgs: "",
  fragments: null,
  autofetch: true,
  bandwidth: null,
  engine: null,
  engineProgress: null,
  updateCheck: null,
  busy: {},
  notice: null,
  noticeTone: "info",
  loaded: false,
  loadFailed: false,

  load: async () => {
    set((s) => ({ busy: { ...s.busy, load: true } }));
    try {
      const [s, dir, engine, bandwidth] = await Promise.all([
        api.getSettings(),
        api.getDownloadDir(),
        api.engineStatus(),
        api.bandwidthStatus().catch(() => null),
      ]);
      useTheme.getState().hydrateFromSettings(s.theme ?? null, s.theme_auto_rule ?? null);
      set((state) => ({
        downloadDir: s.download_dir ?? dir,
        preferNightly: s.prefer_nightly,
        // Don't overwrite unsaved user edits sitting in the debounce window.
        extraArgs: saveTimer ? state.extraArgs : (s.extra_args ?? ""),
        fragments: s.concurrent_fragments ?? null,
        autofetch: s.autofetch ?? true,
        bandwidth,
        engine,
        loaded: true,
        loadFailed: false,
      }));
    } catch (e) {
      // loaded=true with loadFailed so the footer shows an error state
      // instead of "LOADING OUTPUT DIR…" forever.
      set({ notice: errMsg(e), noticeTone: "error", loaded: true, loadFailed: true });
    } finally {
      set((s) => ({ busy: { ...s.busy, load: false } }));
    }
  },

  setDownloadDir: async (dir) => {
    try {
      const s = await api.saveSettings({ download_dir: dir });
      const effective = await api.getDownloadDir();
      set({ downloadDir: s.download_dir ?? effective });
    } catch (e) {
      set({ notice: `Could not update folder: ${errMsg(e)}`, noticeTone: "error" });
    }
  },

  pickDir: async () => {
    set((s) => ({ busy: { ...s.busy, pick: true } }));
    try {
      const picked = await api.pickDownloadDir();
      if (picked) await get().setDownloadDir(picked);
    } catch (e) {
      set({ notice: `Folder picker failed: ${errMsg(e)}`, noticeTone: "error" });
    } finally {
      set((s) => ({ busy: { ...s.busy, pick: false } }));
    }
  },

  setNightly: async (v) => {
    const prev = get().preferNightly;
    const prevCheck = get().updateCheck;
    set({ preferNightly: v, updateCheck: null });
    try {
      await api.saveSettings({ prefer_nightly: v });
      const engine = await api.engineStatus().catch(() => get().engine);
      set({ engine });
    } catch (e) {
      set({
        preferNightly: prev,
        updateCheck: prevCheck,
        notice: `Could not save channel setting: ${errMsg(e)}`,
        noticeTone: "error",
      });
    }
  },

  setExtraArgs: (v) => {
    set({ extraArgs: v });
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      api.saveSettings({ extra_args: get().extraArgs }).catch((e) => {
        set({ notice: `Could not save extra args: ${errMsg(e)}`, noticeTone: "error" });
      });
    }, 600);
  },

  flushExtraArgs: async () => {
    if (!saveTimer) return;
    clearTimeout(saveTimer);
    saveTimer = undefined;
    try {
      await api.saveSettings({ extra_args: get().extraArgs });
    } catch (e) {
      set({ notice: `Could not save extra args: ${errMsg(e)}`, noticeTone: "error" });
    }
  },

  setFragments: async (v) => {
    const seq = ++fragSeq;
    const prev = get().fragments;
    const clamped = v == null ? null : Math.min(16, Math.max(1, Math.round(v)));
    set({ fragments: clamped });
    try {
      const saved = await api.saveSettings({ concurrent_fragments: clamped });
      if (seq !== fragSeq) return;
      const persisted = saved.concurrent_fragments ?? null;
      const b = await api.bandwidthStatus().catch(() => null);
      if (seq !== fragSeq) return;
      set((s) => ({
        fragments: persisted,
        bandwidth: b ?? s.bandwidth,
      }));
    } catch (e) {
      if (seq === fragSeq) {
        set({
          fragments: prev,
          notice: `Could not update parallel fragments: ${errMsg(e)}`,
          noticeTone: "error",
        });
      }
    }
  },

  setAutofetch: async (v) => {
    const prev = get().autofetch;
    set({ autofetch: v });
    try {
      await api.saveSettings({ autofetch: v });
    } catch (e) {
      set({
        autofetch: prev,
        notice: `Could not save fetch-on-paste setting: ${errMsg(e)}`,
        noticeTone: "error",
      });
    }
  },

  checkUpdate: async () => {
    set((s) => ({ busy: { ...s.busy, check: true }, notice: null, noticeTone: "info", updateCheck: null }));
    try {
      const check = await api.checkEngineUpdate(get().preferNightly);
      set({
        updateCheck: check,
        noticeTone: "info",
        notice: check.updateAvailable
          ? `${check.repo} has ${check.latest} (installed: ${check.current ?? "none"})`
          : `Engine is current (${check.current ?? "unknown"}).`,
      });
    } catch (e) {
      set({ notice: `Update check failed: ${errMsg(e)}`, noticeTone: "error" });
    } finally {
      set((s) => ({ busy: { ...s.busy, check: false } }));
    }
  },

  runUpdate: async () => {
    set((s) => ({
      busy: { ...s.busy, update: true },
      notice: null,
      noticeTone: "info",
      engineProgress: null,
    }));
    try {
      const res = await api.updateEngine(get().preferNightly);
      const engine = await api.engineStatus();
      set({
        engine,
        updateCheck: null,
        noticeTone: "info",
        notice: res.updated
          ? `Engine updated ${res.previous ?? "?"} → ${res.current}`
          : `Engine already current (${res.current}).`,
      });
    } catch (e) {
      set({ notice: `Engine update failed: ${errMsg(e)}`, noticeTone: "error" });
    } finally {
      set((s) => ({ busy: { ...s.busy, update: false }, engineProgress: null }));
    }
  },

  setBandwidth: (b) => set({ bandwidth: b }),

  setEngine: (e) => set({ engine: e }),

  setEngineProgress: (p) => set({ engineProgress: p }),

  reprobe: async () => {
    set((s) => ({ busy: { ...s.busy, speed: true } }));
    try {
      const bandwidth = await api.reprobeBandwidth();
      set({ bandwidth });
    } catch (e) {
      set({ notice: `Speed check failed: ${errMsg(e)}`, noticeTone: "error" });
    } finally {
      set((s) => ({ busy: { ...s.busy, speed: false } }));
    }
  },

  dismissNotice: () => set({ notice: null }),
}));
