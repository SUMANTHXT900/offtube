import { getVersion } from "@tauri-apps/api/app";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { create } from "zustand";

export type AppUpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "up-to-date"
  | "downloading"
  | "ready"
  | "error";

interface AppUpdateState {
  appVersion: string;
  status: AppUpdateStatus;
  availableVersion: string | null;
  releaseNotes: string | null;
  percent: number | null;
  error: string | null;
  init: () => Promise<void>;
  checkForUpdate: (silent?: boolean) => Promise<void>;
  updateAndRestart: () => Promise<void>;
}

const FALLBACK_VERSION = "0.2.0";

let initialized = false;
let pendingUpdate: Update | null = null;

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export const useAppUpdate = create<AppUpdateState>()((set, get) => ({
  appVersion: FALLBACK_VERSION,
  status: "idle",
  availableVersion: null,
  releaseNotes: null,
  percent: null,
  error: null,

  init: async () => {
    if (initialized) return;
    initialized = true;
    try {
      const v = await getVersion();
      if (v) set({ appVersion: v });
    } catch {
      // Keep fallback version when running outside Tauri or if getVersion fails.
    }
    await get().checkForUpdate(true);
  },

  checkForUpdate: async (silent = false) => {
    const cur = get().status;
    if (cur === "checking" || cur === "downloading") return;

    set({ status: "checking", error: null });
    try {
      const update = await check();
      if (pendingUpdate && pendingUpdate !== update) {
        await pendingUpdate.close().catch(() => {});
      }
      pendingUpdate = update;

      if (update) {
        set({
          status: "available",
          availableVersion: update.version,
          releaseNotes: update.body ?? null,
          percent: null,
          error: null,
        });
      } else {
        set({
          status: "up-to-date",
          availableVersion: null,
          releaseNotes: null,
          percent: null,
          error: null,
        });
      }
    } catch (e) {
      if (silent) {
        set({ status: "idle", error: null });
      } else {
        set({ status: "error", error: errMsg(e) });
      }
    }
  },

  updateAndRestart: async () => {
    const cur = get().status;
    if (cur === "downloading") return;

    let update = pendingUpdate;
    if (!update) {
      await get().checkForUpdate(false);
      update = pendingUpdate;
      if (!update) return;
    }

    set({ status: "downloading", percent: 0, error: null });
    let contentLength = 0;
    let downloaded = 0;

    try {
      await update.downloadAndInstall((ev) => {
        if (ev.event === "Started") {
          contentLength = ev.data.contentLength ?? 0;
          downloaded = 0;
          set({ percent: contentLength > 0 ? 0 : null });
        } else if (ev.event === "Progress") {
          downloaded += ev.data.chunkLength;
          if (contentLength > 0) {
            set({ percent: Math.min(100, Math.round((downloaded / contentLength) * 100)) });
          }
        } else if (ev.event === "Finished") {
          set({ percent: 100, status: "ready" });
        }
      });

      set({ status: "ready", percent: 100 });
      await relaunch();
    } catch (e) {
      set({ status: "error", percent: null, error: errMsg(e) });
    }
  },
}));
