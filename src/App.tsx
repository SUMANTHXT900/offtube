import { listen } from "@tauri-apps/api/event";
import { AnimatePresence, MotionConfig } from "framer-motion";
import { useEffect, useState } from "react";
import { Queue } from "./components/Queue";
import { EngineDot, SettingsPanel } from "./components/Settings";
import { UrlBar } from "./components/UrlBar";
import type {
  BandwidthStatus,
  DoneEvent,
  EngineProgress,
  EngineStatus,
  FailEvent,
  FetchProgress,
  ProgressEvent,
} from "./lib/tauri";
import { useAppUpdate } from "./stores/useAppUpdate";
import { useQueue } from "./stores/useQueue";
import { useSettings } from "./stores/useSettings";
import { type ThemeMode, useTheme } from "./stores/useTheme";

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

const APPEARANCE_OPTIONS: ReadonlyArray<{
  mode: ThemeMode;
  label: string;
}> = [
  { mode: "auto", label: "AUTO" },
  { mode: "light", label: "LIGHT" },
  { mode: "dark", label: "DARK" },
];

export default function App() {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const loadSettings = useSettings((s) => s.load);
  const loaded = useSettings((s) => s.loaded);
  const loadFailed = useSettings((s) => s.loadFailed);
  const downloadDir = useSettings((s) => s.downloadDir);
  const engine = useSettings((s) => s.engine);
  const appVersion = useAppUpdate((s) => s.appVersion);
  const updateStatus = useAppUpdate((s) => s.status);
  const availableVersion = useAppUpdate((s) => s.availableVersion);
  const themeMode = useTheme((s) => s.mode);
  const themeReason = useTheme((s) => s.reason);
  const setThemeMode = useTheme((s) => s.setMode);

  const inTauri = isTauriRuntime();
  const showUpdatePill =
    updateStatus === "available" || updateStatus === "downloading" || updateStatus === "ready";

  useEffect(() => {
    return useTheme.getState().initTheme();
  }, []);

  useEffect(() => {
    if (!inTauri) return;
    void loadSettings();
    void useAppUpdate.getState().init();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inTauri]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key === "," || e.code === "Comma")) {
        e.preventDefault();
        setSettingsOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (!inTauri) return;

    const qs = useQueue.getState();
    const unlisteners: Array<() => void> = [];
    let alive = true;

    (async () => {
      // Each listener fails independently: one rejected registration must
      // not silently deafen the whole UI.
      const guard = <T,>(p: Promise<T>): Promise<T | (() => void)> =>
        p.catch((err) => {
          console.error("offtube: event listener registration failed", err);
          return () => {};
        });
      const regs = (
        await Promise.all([
          guard(listen<ProgressEvent>("download-progress", (e) =>
            qs.applyProgress(e.payload.id, e.payload),
          )),
          guard(listen<DoneEvent>("download-complete", (e) =>
            qs.markDone(e.payload.id, e.payload.path),
          )),
          guard(listen<FailEvent>("download-error", (e) =>
            qs.markFailed(e.payload.id, e.payload.error),
          )),
          guard(listen<DoneEvent>("download-cancelled", (e) =>
            qs.markCancelled(e.payload.id),
          )),
          guard(listen<EngineStatus>("engine-status", (e) =>
            useSettings.getState().setEngine(e.payload),
          )),
          guard(listen<BandwidthStatus>("bandwidth-status", (e) =>
            useSettings.getState().setBandwidth(e.payload),
          )),
          guard(listen<FetchProgress>("fetch-progress", (e) =>
            qs.applyFetchStage(e.payload.id, e.payload.stage),
          )),
          guard(listen<EngineProgress>("engine-progress", (e) =>
            useSettings.getState().setEngineProgress(e.payload),
          )),
        ])
      ).filter((r): r is () => void => typeof r === "function");
      if (!alive) {
        regs.forEach((u) => u());
        return;
      }
      unlisteners.push(...regs);
    })();

    return () => {
      alive = false;
      unlisteners.forEach((u) => u());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inTauri]);

  const engineStatusLabel = engine?.installedVersion
    ? `yt-dlp ${engine.installedVersion}`
    : !inTauri
      ? "Preview mode"
      : loaded
        ? "Engine missing"
        : "Checking engine…";

  const updateButtonLabel =
    updateStatus === "downloading"
      ? "[ DOWNLOADING ]"
      : updateStatus === "ready"
        ? "[ RESTART ]"
        : `[ UPDATE // v${availableVersion} ]`;

  return (
    <MotionConfig reducedMotion="user">
    <div className="relative flex min-h-full flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Physical paper/CRT texture overlays */}
      <div aria-hidden="true" className="brutal-grain pointer-events-none fixed inset-0 z-50" />
      <div aria-hidden="true" className="brutal-scanlines pointer-events-none fixed inset-0 z-50" />

      {/* Rigid Blueprint Header */}
      <header className="sticky top-0 z-30 rounded-none border-b border-[var(--border-grid)] bg-[var(--bg-panel)]">
        <div className="mx-auto flex max-w-5xl flex-wrap items-stretch justify-between divide-x divide-[var(--border-hairline)] sm:flex-nowrap sm:border-x sm:border-[var(--border-hairline)]">
          {/* Left cell: crosshair + macro wordmark + revision samp + engine telemetry */}
          <div className="flex min-w-0 flex-1 items-center gap-3 px-4 py-2.5 sm:px-5">
            <span
              aria-hidden="true"
              className="brutal-micro select-none font-bold text-[var(--accent)]"
            >
              +
            </span>
            <h1 className="brutal-macro shrink-0 text-[20px] text-[var(--text-primary)]">
              OFFTUBE®
            </h1>
            <samp className="brutal-micro tabular shrink-0 rounded-none border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-0.5 text-[var(--text-secondary)]">
              REV v{appVersion}
            </samp>
            <span className="hidden md:inline-flex items-center">
              <EngineDot />
            </span>
          </div>

          {/* Right cell: update action + mechanical theme rocker + preferences trigger */}
          <div className="flex shrink-0 items-stretch divide-x divide-[var(--border-hairline)]">
            {showUpdatePill && (
              <div className="flex items-center px-3 py-2">
                <button
                  type="button"
                  onClick={() => setSettingsOpen(true)}
                  title={
                    updateStatus === "ready"
                      ? "Restart to apply update"
                      : `Update available: v${availableVersion}`
                  }
                  className="brutal-micro tabular flex cursor-pointer items-center gap-1.5 rounded-none border border-[var(--accent)] bg-[var(--accent-fill)] px-2.5 py-1.5 font-semibold text-[var(--accent-ink)] transition-colors hover:border-[var(--accent-fill-hover)] hover:bg-[var(--accent-fill-hover)]"
                >
                  {updateStatus === "downloading" && (
                    <span
                      aria-hidden="true"
                      className="inline-block h-1.5 w-1.5 animate-pulse bg-[var(--accent-ink)]"
                    />
                  )}
                  <span>{updateButtonLabel}</span>
                </button>
              </div>
            )}

            <div className="flex items-center px-3 py-2">
              <div
                role="radiogroup"
                aria-label="Appearance mode"
                title={themeReason}
                className="inline-flex items-stretch divide-x divide-[var(--border-hairline)] rounded-none border border-[var(--border-grid)] bg-[var(--bg-surface)]"
              >
                {APPEARANCE_OPTIONS.map(({ mode, label }) => {
                  const active = themeMode === mode;
                  return (
                    <button
                      key={mode}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => setThemeMode(mode)}
                      title={active ? themeReason : `Theme: ${label}`}
                      className={`brutal-micro flex cursor-pointer items-center gap-1.5 rounded-none px-2.5 py-1 font-medium transition-colors ${
                        active
                          ? "bg-[var(--border-grid)] text-[var(--bg-canvas)]"
                          : "bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {active && (
                        <span
                          aria-hidden="true"
                          className="inline-block h-1.5 w-1.5 bg-[var(--accent-fill)]"
                        />
                      )}
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center px-3 py-2">
              <button
                type="button"
                onClick={() => setSettingsOpen((v) => !v)}
                aria-expanded={settingsOpen}
                title="Preferences (Ctrl+, / Cmd+,)"
                className={`brutal-micro cursor-pointer rounded-none border px-2.5 py-1 font-semibold transition-colors ${
                  settingsOpen
                    ? "border-[var(--accent)] bg-[var(--accent-fill)] text-[var(--accent-ink)]"
                    : "border-[var(--border-grid)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                [ PREFS ⌘, ]
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Main Workspace */}
      <main className="mx-auto w-full max-w-5xl flex-1 space-y-6 px-4 py-6 sm:px-6">
        <UrlBar />
        <Queue />
      </main>

      {/* Telemetry Footer */}
      <footer className="rounded-none border-t border-[var(--border-grid)] bg-[var(--bg-panel)]">
        <div className="mx-auto flex min-h-10 max-w-5xl flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2 sm:border-x sm:border-[var(--border-hairline)] sm:px-5">
          <data
            value={inTauri && loaded && !loadFailed ? downloadDir : ""}
            title={inTauri && loaded && !loadFailed ? downloadDir : undefined}
            className="brutal-micro min-w-0 truncate text-[var(--text-secondary)]"
          >
            {!inTauri
              ? "PREVIEW MODE // NO DESKTOP FS"
              : loadFailed
                ? "OUTPUT DIR UNAVAILABLE // BACKEND UNREACHABLE"
                : loaded
                  ? downloadDir
                  : "LOADING OUTPUT DIR…"}
          </data>
          <span className="flex shrink-0 items-center gap-2">
            {inTauri && loaded && !engine?.installedVersion && (
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                className="brutal-micro cursor-pointer border border-[var(--status-error)] bg-[var(--bg-surface)] px-2 py-0.5 font-bold text-[var(--status-error)] transition-colors hover:bg-[var(--status-error-fill)] hover:text-[var(--accent-ink)]"
              >
                [ FIX IN PREFS ]
              </button>
            )}
            <samp className="brutal-micro tabular shrink-0 text-[var(--text-secondary)]">
              {themeReason} // {engineStatusLabel}
            </samp>
          </span>
        </div>
      </footer>

      <AnimatePresence>
        {settingsOpen && <SettingsPanel onClose={() => setSettingsOpen(false)} />}
      </AnimatePresence>
    </div>
    </MotionConfig>
  );
}
