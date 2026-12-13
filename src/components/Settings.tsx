import { motion } from "framer-motion";
import {
  AlertTriangle,
  Check,
  Loader2,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { timeAgo } from "../lib/format";
import { useAppUpdate } from "../stores/useAppUpdate";
import { FRAGMENT_OPTIONS, useSettings } from "../stores/useSettings";
import { useTheme, type ThemeAutoRule, type ThemeMode } from "../stores/useTheme";

export function EngineDot() {
  const engine = useSettings((s) => s.engine);
  const v = engine?.installedVersion;
  const dotColor = v ? "bg-[var(--status-live)]" : "bg-[var(--status-error-fill)]";

  return (
    <span
      className="inline-flex items-center gap-1.5 border border-[var(--border-grid)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-[11px] uppercase tracking-[0.06em] text-[var(--text-primary)]"
      title={engine?.enginePath ?? "yt-dlp engine"}
    >
      <span className="text-[var(--text-muted)]">[</span>
      <span className={`inline-block h-2 w-2 shrink-0 ${dotColor}`} aria-hidden="true" />
      <span className="tabular font-semibold">
        {v ? `YT-DLP ${v}` : "YT-DLP MISSING"}
      </span>
      {engine?.source && (
        <span className="text-[var(--text-muted)]">// {engine.source}</span>
      )}
      <span className="text-[var(--text-muted)]">]</span>
    </span>
  );
}

function MechanicalSwitch({
  on,
  onFlip,
  label,
}: {
  on: boolean;
  onFlip: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={onFlip}
      className={`shrink-0 border border-[var(--border-grid)] px-2.5 py-1 font-mono text-[11px] font-bold uppercase tracking-[0.06em] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
        on
          ? "bg-[var(--border-grid)] text-[var(--bg-canvas)]"
          : "bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
      }`}
    >
      {on ? "[ ON ]" : "[ OFF ]"}
    </button>
  );
}

function StructuralModule({
  code,
  title,
  tag,
  children,
}: {
  code: string;
  title: string;
  tag?: string;
  children: ReactNode;
}) {
  return (
    <section className="border border-[var(--border-grid)] bg-[var(--bg-surface)]">
      <div className="flex items-center justify-between border-b border-[var(--border-grid)] bg-[var(--bg-panel)] px-3 py-2">
        <h3 className="brutal-micro font-bold text-[var(--text-primary)]">
          {code} // {title}
        </h3>
        {tag && (
          <span className="brutal-micro text-[10px] text-[var(--text-muted)]">
            {tag}
          </span>
        )}
      </div>
      <div className="divide-y divide-[var(--border-hairline)]">{children}</div>
    </section>
  );
}

/** APG radio-group keyboard pattern: arrows move + activate. */
function onRadioGroupKeyDown(e: {
  key: string;
  currentTarget: HTMLElement;
  preventDefault: () => void;
}) {
  if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
  const radios = Array.from(
    e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]'),
  );
  const idx = radios.indexOf(document.activeElement as HTMLElement);
  if (idx < 0 || radios.length === 0) return;
  e.preventDefault();
  const dir = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : -1;
  const next = radios[(idx + dir + radios.length) % radios.length];
  next?.focus();
  next?.click();
}

const SELECTION_EXACT = new Set([
  "-f",
  "--format",
  "--match-filter",
  "--match-filter-range",
  "-I",
  "--playlist-items",
  "--min-filesize",
  "--max-filesize",
  "--min-views",
  "--max-views",
]);

/** Mirrors the backend extra-args denylist (sidecar.rs) — shown as a
 *  warning only; the backend hard-blocks at download/fetch time. */
function isBlockedFlag(token: string): boolean {
  if (token === "--") return true;
  const name = token.split("=")[0];
  if (name.startsWith("--exec") || name.startsWith("--write-")) return true;
  if (
    [
      "--config-location", "--config-locations", "--output", "--paths",
      "--batch-file", "--load-info-json", "--downloader", "--downloader-args",
      "--external-downloader", "--external-downloader-args", "--plugin-dirs",
      "--use-postprocessor", "--postprocessor-args", "--print-to-file",
      "--cookies-from-browser", "-o", "-P", "-a",
    ].includes(name)
  ) {
    return true;
  }
  return (
    !name.startsWith("--") &&
    name.length > 2 &&
    (name.startsWith("-o") || name.startsWith("-P") || name.startsWith("-a"))
  );
}

function isSelectionFlag(token: string): boolean {
  if (SELECTION_EXACT.has(token)) return true;
  if (token.startsWith("--") && token.includes("=")) {
    return SELECTION_EXACT.has(token.split("=", 1)[0]);
  }
  return (
    (token.startsWith("-f") && token.length > 2) ||
    (token.startsWith("-I") && token.length > 2)
  );
}

function fmtMbps(mbps: number): string {
  return mbps < 10 ? mbps.toFixed(1) : mbps.toFixed(0);
}

const THEME_MODES: Array<{ value: ThemeMode; label: string }> = [
  { value: "auto", label: "AUTO" },
  { value: "light", label: "LIGHT" },
  { value: "dark", label: "DARK" },
];

const AUTO_RULES: Array<{ value: ThemeAutoRule; label: string }> = [
  { value: "smart", label: "DEVICE+TIME" },
  { value: "system", label: "DEVICE" },
  { value: "time", label: "0700-1900" },
];

function autoRuleDescription(rule: ThemeAutoRule): string {
  if (rule === "smart") {
    return "DARK WHEN OS PREFERS DARK OR LOCAL HOUR IS 19:00-07:00.";
  }
  if (rule === "system") {
    return "FOLLOWS OPERATING SYSTEM LIGHT/DARK APPEARANCE.";
  }
  return "LIGHT FROM 07:00 TO 19:00; DARK OVERNIGHT.";
}

export function SettingsPanel({ onClose }: { onClose: () => void }) {
  const s = useSettings();
  const appUpdate = useAppUpdate();
  const theme = useTheme();
  const [, setTick] = useState(0);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const panelRef = useRef<HTMLElement>(null);

  const updating = !!s.busy.update;
  const checking = !!s.busy.check;
  const appChecking = appUpdate.status === "checking";
  const appDownloading = appUpdate.status === "downloading";
  const appHasUpdate =
    appUpdate.status === "available" ||
    appUpdate.status === "downloading" ||
    appUpdate.status === "ready";
  const prog = s.engineProgress;
  const flags = s.extraArgs.split(/\s+/).filter(Boolean);
  const hasSelectionFlags = flags.some(isSelectionFlag);
  const blockedFlags = flags.filter(isBlockedFlag);
  const effectiveFragments = s.fragments ?? s.bandwidth?.fragments ?? 4;

  const handleClose = () => {
    void useSettings.getState().flushExtraArgs();
    onCloseRef.current();
  };

  // Focus management for the modal drawer: focus the first control on
  // open, trap Tab inside the panel, restore focus to the trigger on close.
  useEffect(() => {
    const panel = panelRef.current;
    const prevActive = document.activeElement as HTMLElement | null;
    panel
      ?.querySelector<HTMLElement>("button:not([disabled]), input:not([disabled])")
      ?.focus();
    const onTab = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || !panel) return;
      const focusables = Array.from(
        panel.querySelectorAll<HTMLElement>(
          "button:not([disabled]), input:not([disabled])",
        ),
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onTab);
    return () => {
      window.removeEventListener("keydown", onTab);
      prevActive?.focus?.();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") handleClose();
    };
    window.addEventListener("keydown", onKey);
    const timer = setInterval(() => setTick((t) => t + 1), 30_000);
    return () => {
      window.removeEventListener("keydown", onKey);
      clearInterval(timer);
      void useSettings.getState().flushExtraArgs();
    };
  }, []);

  const appStatusLabel =
    appUpdate.status === "checking"
      ? "CHECKING"
      : appUpdate.status === "available"
        ? `V${appUpdate.availableVersion} AVAIL`
        : appUpdate.status === "downloading"
          ? "DOWNLOADING"
          : appUpdate.status === "ready"
            ? "RESTART READY"
            : appUpdate.status === "up-to-date"
              ? "CURRENT"
              : appUpdate.status === "error"
                ? "ERROR"
                : "IDLE";

  const appStatusStyle =
    appUpdate.status === "available" || appUpdate.status === "ready"
      ? "border-[var(--status-live)] text-[var(--status-live)]"
      : appUpdate.status === "error"
        ? "border-[var(--status-error)] text-[var(--status-error)]"
        : appUpdate.status === "downloading" || appUpdate.status === "checking"
          ? "border-[var(--accent)] text-[var(--accent)]"
          : "border-[var(--border-hairline)] text-[var(--text-secondary)]";

  return (
    <>
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.14 }}
        onClick={handleClose}
        className="fixed inset-0 z-30 bg-black/45"
        aria-hidden="true"
      />
      <motion.aside
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Preferences"
        initial={{ x: 420 }}
        animate={{ x: 0 }}
        exit={{ x: 420 }}
        transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
        className="fixed right-0 top-0 z-[60] flex h-full w-[420px] max-w-full flex-col border-l-2 border-[var(--border-grid)] bg-[var(--bg-canvas)]"
      >
        {/* Header */}
        <header className="flex items-center justify-between border-b-2 border-[var(--border-grid)] bg-[var(--bg-panel)] px-4 py-3.5">
          <div>
            <h2 className="brutal-macro text-[20px] text-[var(--text-primary)]">
              PREFERENCES
            </h2>
            <p className="brutal-micro tabular mt-1 text-[var(--text-muted)]">
              REV v{appUpdate.appVersion} // TAURI+YTDLP
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close preferences"
            className="inline-flex items-center gap-1.5 border border-[var(--border-grid)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono text-[11px] font-bold uppercase tracking-[0.06em] text-[var(--text-primary)] transition-colors hover:bg-[var(--border-grid)] hover:text-[var(--bg-canvas)]"
          >
            <span>[ ESC /</span>
            <X size={12} strokeWidth={2.5} aria-hidden="true" />
            <span>]</span>
          </button>
        </header>

        {/* Scrollable structural modules */}
        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          {/* Notice — pinned to the top so failures are never off-screen */}
          {s.notice && (
            <div
              role={s.noticeTone === "error" ? "alert" : "status"}
              className={`border p-3 ${
                s.noticeTone === "error"
                  ? "border-[var(--status-error)] bg-[var(--accent-soft)] text-[var(--status-error)]"
                  : "border-[var(--border-grid)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
              }`}
            >
              <p className="font-mono text-[11.5px] leading-relaxed">{s.notice}</p>
              <button
                type="button"
                onClick={() => s.dismissNotice()}
                className="mt-2 border border-current px-2 py-0.5 font-mono text-[10.5px] font-bold uppercase tracking-[0.06em] transition-opacity hover:opacity-75"
              >
                [ DISMISS ]
              </button>
            </div>
          )}

          {/* 01 // APPEARANCE */}
          <StructuralModule code="01" title="APPEARANCE" tag={theme.resolved.toUpperCase()}>
            <div className="p-3">
              <div
                role="radiogroup"
                onKeyDown={onRadioGroupKeyDown}
                aria-label="Appearance mode"
                className="grid grid-cols-3 border border-[var(--border-grid)] divide-x divide-[var(--border-grid)]"
              >
                {THEME_MODES.map((opt) => {
                  const active = theme.mode === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => theme.setMode(opt.value)}
                      className={`px-2 py-2 font-mono text-[11px] font-bold uppercase tracking-[0.06em] transition-colors ${
                        active
                          ? "bg-[var(--border-grid)] text-[var(--bg-canvas)]"
                          : "bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <div className="mt-2.5 flex items-center gap-2">
                <span
                  className={`inline-block h-2 w-2 shrink-0 ${
                    theme.resolved === "dark" ? "bg-[var(--accent-fill)]" : "bg-[var(--text-primary)]"
                  }`}
                  aria-hidden="true"
                />
                <data
                  value={theme.resolved}
                  className="brutal-micro text-[var(--text-secondary)]"
                >
                  ACTIVE // {theme.reason.toUpperCase()}
                </data>
              </div>
            </div>

            {theme.mode === "auto" && (
              <div className="p-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="brutal-micro font-semibold text-[var(--text-primary)]">
                    AUTO RULE
                  </span>
                </div>
                <div
                  role="radiogroup"
                  onKeyDown={onRadioGroupKeyDown}
                  aria-label="Auto theme rule"
                  className="grid grid-cols-3 border border-[var(--border-grid)] divide-x divide-[var(--border-grid)]"
                >
                  {AUTO_RULES.map((rule) => {
                    const active = theme.autoRule === rule.value;
                    return (
                      <button
                        key={rule.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => theme.setAutoRule(rule.value)}
                        className={`px-1.5 py-1.5 font-mono text-[10.5px] font-bold uppercase tracking-[0.04em] transition-colors ${
                          active
                            ? "bg-[var(--border-grid)] text-[var(--bg-canvas)]"
                            : "bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {rule.label}
                      </button>
                    );
                  })}
                </div>
                <p className="mt-2 font-mono text-[10.5px] leading-relaxed text-[var(--text-muted)]">
                  {autoRuleDescription(theme.autoRule)}
                </p>
              </div>
            )}
          </StructuralModule>

          {/* 02 // TRANSPORT */}
          <StructuralModule code="02" title="TRANSPORT" tag={`${effectiveFragments}X`}>
            {/* Download directory */}
            <div className="p-3">
              <p className="brutal-micro mb-2 font-semibold text-[var(--text-primary)]">
                SAVE LOCATION
              </p>
              <div className="flex items-stretch gap-2">
                <samp
                  className="min-w-0 flex-1 truncate border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2.5 py-1.5 font-mono text-[11px] leading-5 text-[var(--text-primary)]"
                  title={s.downloadDir}
                >
                  {s.downloadDir || "—"}
                </samp>
                <button
                  type="button"
                  onClick={() => s.pickDir()}
                  disabled={!!s.busy.pick}
                  className="shrink-0 border border-[var(--border-grid)] bg-[var(--bg-panel)] px-2.5 py-1.5 font-mono text-[11px] font-bold uppercase tracking-[0.06em] text-[var(--text-primary)] transition-colors hover:bg-[var(--border-grid)] hover:text-[var(--bg-canvas)] disabled:opacity-50"
                >
                  {s.busy.pick ? "[ ... ]" : "[ CHOOSE ]"}
                </button>
              </div>
            </div>

            {/* Parallel fragments */}
            <div className="p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="brutal-micro font-semibold text-[var(--text-primary)]">
                  PARALLEL FRAGMENTS
                </span>
                <data
                  value={effectiveFragments}
                  className="brutal-micro tabular font-bold text-[var(--text-primary)]"
                >
                  {effectiveFragments}X
                  {s.bandwidth?.mbps != null ? ` // ${fmtMbps(s.bandwidth.mbps)} MBPS` : ""}
                </data>
              </div>

              <div
                role="radiogroup"
                onKeyDown={onRadioGroupKeyDown}
                aria-label="Parallel fragments"
                className="grid grid-cols-6 border border-[var(--border-grid)] divide-x divide-[var(--border-grid)]"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={s.fragments == null}
                  onClick={() => s.setFragments(null)}
                  title="Measure the line automatically and pick parallel connections"
                  className={`py-1.5 font-mono text-[11px] font-bold uppercase transition-colors ${
                    s.fragments == null
                      ? "bg-[var(--border-grid)] text-[var(--bg-canvas)]"
                      : "bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  AUTO
                </button>
                {FRAGMENT_OPTIONS.map((n) => {
                  const active = s.fragments === n;
                  return (
                    <button
                      key={n}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => s.setFragments(n)}
                      className={`tabular py-1.5 font-mono text-[11px] font-bold transition-colors ${
                        active
                          ? "bg-[var(--border-grid)] text-[var(--bg-canvas)]"
                          : "bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {n}
                    </button>
                  );
                })}
              </div>

              <div className="mt-2.5 flex items-center justify-between gap-2">
                <data
                  value={s.bandwidth?.mbps ?? effectiveFragments}
                  className="font-mono text-[10.5px] leading-snug text-[var(--text-muted)] tabular"
                >
                  {s.fragments == null
                    ? s.bandwidth?.mbps != null
                      ? `AUTO ${effectiveFragments}X // ${fmtMbps(s.bandwidth.mbps)} MBPS${
                          s.bandwidth.lastChecked ? ` // ${timeAgo(s.bandwidth.lastChecked).toUpperCase()}` : ""
                        }`
                      : `AUTO // PROBING LINE (${effectiveFragments}X STANDBY)`
                    : `LOCKED ${s.fragments}X${
                        s.bandwidth?.mbps != null
                          ? ` // LINE ${fmtMbps(s.bandwidth.mbps)} MBPS${
                              s.bandwidth.lastChecked ? ` (${timeAgo(s.bandwidth.lastChecked).toUpperCase()})` : ""
                            }`
                          : ""
                      }`}
                </data>
                <button
                  type="button"
                  onClick={() => s.reprobe()}
                  disabled={!!s.busy.speed}
                  className="inline-flex shrink-0 items-center gap-1.5 border border-[var(--border-grid)] bg-[var(--bg-panel)] px-2.5 py-1 font-mono text-[10.5px] font-bold uppercase tracking-[0.06em] text-[var(--text-primary)] transition-colors hover:bg-[var(--border-grid)] hover:text-[var(--bg-canvas)] disabled:opacity-50"
                >
                  {s.busy.speed && (
                    <Loader2 size={11} className="animate-spin text-[var(--accent)]" />
                  )}
                  {s.busy.speed ? "[ PROBING... ]" : "[ PROBE SPEED ]"}
                </button>
              </div>
            </div>

            {/* Fetch on paste */}
            <div className="flex items-center justify-between gap-3 p-3">
              <div>
                <p className="brutal-micro font-semibold text-[var(--text-primary)]">
                  FETCH ON PASTE
                </p>
                <p className="mt-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                  AUTO-RESOLVE CLIPBOARD URLS ON PASTE
                </p>
              </div>
              <MechanicalSwitch
                on={s.autofetch}
                onFlip={() => s.setAutofetch(!s.autofetch)}
                label="Fetch on paste"
              />
            </div>
          </StructuralModule>

          {/* 03 // SELF-UPDATE */}
          <StructuralModule code="03" title="SELF-UPDATE" tag={`v${appUpdate.appVersion}`}>
            <div className="p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="tabular font-mono text-[14px] font-bold text-[var(--text-primary)]">
                  v{appUpdate.appVersion}
                </span>
                <span
                  className={`border px-2 py-0.5 font-mono text-[10.5px] font-bold uppercase tracking-[0.06em] ${appStatusStyle}`}
                >
                  [ {appStatusLabel} ]
                </span>
              </div>

              {appUpdate.releaseNotes && appHasUpdate && (
                <pre className="mt-2.5 max-h-24 overflow-y-auto whitespace-pre-wrap border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
                  {appUpdate.releaseNotes}
                </pre>
              )}

              {appUpdate.status === "error" && appUpdate.error && (
                <p className="mt-2.5 border border-[var(--status-error)] bg-[var(--accent-soft)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--status-error)]">
                  {appUpdate.error}
                </p>
              )}

              {appDownloading && (
                <div className="mt-3">
                  <div className="flex items-center justify-between font-mono text-[11px] text-[var(--text-secondary)]">
                    <span>DOWNLOADING PACKAGE...</span>
                    <span className="tabular font-bold text-[var(--text-primary)]">
                      {appUpdate.percent != null ? `${appUpdate.percent}%` : ""}
                    </span>
                  </div>
                  <div
                    role="progressbar"
                    aria-label="App update download"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={appUpdate.percent ?? undefined}
                    className="mt-1.5 h-2 w-full border border-[var(--border-grid)] bg-[var(--bg-panel)]"
                  >
                    {appUpdate.percent == null ? (
                      <div className="h-full w-1/3 animate-pulse bg-[var(--accent-fill)]" />
                    ) : (
                      <div
                        className="h-full bg-[var(--accent-fill)] transition-[width] duration-150"
                        style={{ width: `${Math.min(100, Math.max(0, appUpdate.percent))}%` }}
                      />
                    )}
                  </div>
                </div>
              )}

              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  onClick={() => appUpdate.checkForUpdate(false)}
                  disabled={appChecking || appDownloading}
                  className="flex flex-1 items-center justify-center gap-1.5 border border-[var(--border-grid)] bg-[var(--bg-panel)] px-2.5 py-1.5 font-mono text-[11px] font-bold uppercase tracking-[0.05em] text-[var(--text-primary)] transition-colors hover:bg-[var(--border-grid)] hover:text-[var(--bg-canvas)] disabled:opacity-50"
                >
                  {appChecking && (
                    <Loader2 size={12} className="animate-spin text-[var(--accent)]" />
                  )}
                  {appChecking ? "[ CHECKING... ]" : "[ CHECK UPDATES ]"}
                </button>

                {appHasUpdate && (
                  <button
                    type="button"
                    onClick={() => appUpdate.updateAndRestart()}
                    disabled={appDownloading}
                    className="flex flex-[1.2] items-center justify-center gap-1.5 border border-[var(--border-grid)] bg-[var(--accent-fill)] px-2.5 py-1.5 font-mono text-[11px] font-bold uppercase tracking-[0.05em] text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-fill-hover)] disabled:opacity-50"
                  >
                    {appDownloading && <Loader2 size={12} className="animate-spin" />}
                    {appDownloading ? "[ INSTALLING... ]" : "[ UPDATE & RESTART ]"}
                  </button>
                )}
              </div>
            </div>
          </StructuralModule>

          {/* 04 // ENGINE */}
          <StructuralModule
            code="04"
            title="ENGINE"
            tag={s.engine?.source ? s.engine.source.toUpperCase() : "YT-DLP"}
          >
            <div className="p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="tabular font-mono text-[14px] font-bold text-[var(--text-primary)]">
                  {s.engine?.installedVersion ?? "NOT FOUND"}
                </span>
                <span className="border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2 py-0.5 font-mono text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[var(--text-secondary)]">
                  {s.engine?.source ? s.engine.source.toUpperCase() : "—"}
                </span>
              </div>

              <dl className="mt-2.5 divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)]">
                <div
                  className="flex items-center justify-between py-1.5"
                  title={s.engine?.ffmpegPath ?? "Needed to merge video + audio"}
                >
                  <dt className="brutal-micro text-[var(--text-secondary)]">FFMPEG</dt>
                  <dd className="flex items-center gap-1.5 font-mono text-[11px] font-bold uppercase">
                    <span
                      className={`h-1.5 w-1.5 ${
                        s.engine?.ffmpegOk
                          ? "bg-[var(--status-live)]"
                          : "bg-[var(--status-error-fill)]"
                      }`}
                    />
                    <span
                      className={
                        s.engine?.ffmpegOk
                          ? "text-[var(--text-primary)]"
                          : "text-[var(--status-error)]"
                      }
                    >
                      {s.engine?.ffmpegOk ? "OK" : "MISSING"}
                    </span>
                  </dd>
                </div>

                <div
                  className="flex items-center justify-between py-1.5"
                  title="JS runtime for YouTube signature challenges — some videos need it"
                >
                  <dt className="brutal-micro text-[var(--text-secondary)]">DENO</dt>
                  <dd className="flex items-center gap-1.5 font-mono text-[11px] font-bold uppercase">
                    <span
                      className={`h-1.5 w-1.5 ${
                        s.engine?.denoOk
                          ? "bg-[var(--status-live)]"
                          : "bg-[var(--status-warn)]"
                      }`}
                    />
                    <span
                      className={
                        s.engine?.denoOk
                          ? "text-[var(--text-primary)]"
                          : "text-[var(--status-warn)]"
                      }
                    >
                      {s.engine?.denoOk ? "OK" : "MISSING"}
                    </span>
                  </dd>
                </div>

                <div className="flex items-center justify-between py-1.5">
                  <dt className="brutal-micro text-[var(--text-secondary)]">LAST CHECK</dt>
                  <dd className="tabular font-mono text-[11px] uppercase text-[var(--text-secondary)]">
                    {timeAgo(s.engine?.lastChecked).toUpperCase()}
                  </dd>
                </div>
              </dl>

              {s.updateCheck?.updateAvailable && (
                <p className="mt-2.5 flex items-center gap-1.5 border border-[var(--status-live)] bg-[var(--bg-panel)] px-2.5 py-2 font-mono text-[11px] font-semibold text-[var(--status-live)]">
                  <Check size={12} className="shrink-0" />
                  <span>
                    {s.updateCheck.latest} AVAILABLE
                    {s.updateCheck.current ? ` (HAVE ${s.updateCheck.current})` : ""}
                  </span>
                </p>
              )}

              {updating && prog && (
                <div className="mt-3">
                  <div className="flex items-center justify-between font-mono text-[11px] text-[var(--text-secondary)]">
                    <span className="uppercase">{prog.stage}...</span>
                    <span className="tabular font-bold text-[var(--text-primary)]">
                      {prog.percent != null ? `${prog.percent.toFixed(0)}%` : ""}
                    </span>
                  </div>
                  <div
                    role="progressbar"
                    aria-label="Engine update"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={prog.percent ?? undefined}
                    className="mt-1.5 h-2 w-full border border-[var(--border-grid)] bg-[var(--bg-panel)]"
                  >
                    {prog.percent == null ? (
                      <div className="h-full w-1/3 animate-pulse bg-[var(--accent-fill)]" />
                    ) : (
                      <div
                        className="h-full bg-[var(--accent-fill)] transition-[width] duration-150"
                        style={{ width: `${Math.min(100, Math.max(0, prog.percent))}%` }}
                      />
                    )}
                  </div>
                  <p
                    className="mt-1 truncate font-mono text-[10.5px] text-[var(--text-muted)]"
                    title={prog.detail}
                  >
                    {prog.detail}
                  </p>
                </div>
              )}

              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  onClick={() => s.checkUpdate()}
                  disabled={checking || updating}
                  className="flex flex-1 items-center justify-center gap-1.5 border border-[var(--border-grid)] bg-[var(--bg-panel)] px-2.5 py-1.5 font-mono text-[11px] font-bold uppercase tracking-[0.05em] text-[var(--text-primary)] transition-colors hover:bg-[var(--border-grid)] hover:text-[var(--bg-canvas)] disabled:opacity-50"
                >
                  {checking && (
                    <Loader2 size={12} className="animate-spin text-[var(--accent)]" />
                  )}
                  {checking ? "[ CHECKING... ]" : "[ CHECK ]"}
                </button>
                <button
                  type="button"
                  onClick={() => s.runUpdate()}
                  disabled={
                    checking || updating || (s.updateCheck != null && !s.updateCheck.updateAvailable)
                  }
                  className="flex flex-[1.3] items-center justify-center gap-1.5 border border-[var(--border-grid)] bg-[var(--accent-fill)] px-2.5 py-1.5 font-mono text-[11px] font-bold uppercase tracking-[0.05em] text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-fill-hover)] disabled:opacity-40"
                >
                  {updating && <Loader2 size={12} className="animate-spin" />}
                  {updating
                    ? "[ UPDATING... ]"
                    : s.updateCheck?.updateAvailable
                      ? `[ UPDATE ${s.updateCheck.latest} ]`
                      : "[ UPDATE ENGINE ]"}
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 p-3">
              <div>
                <p className="brutal-micro font-semibold text-[var(--text-primary)]">
                  NIGHTLY BUILDS
                </p>
                <p className="mt-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                  FRESHER EXTRACTORS // HIGHER CHURN
                </p>
              </div>
              <MechanicalSwitch
                on={s.preferNightly}
                onFlip={() => s.setNightly(!s.preferNightly)}
                label="Prefer nightly builds"
              />
            </div>
          </StructuralModule>

          {/* 05 // FLAGS */}
          <StructuralModule code="05" title="FLAGS" tag={`${flags.length} TOKENS`}>
            <div className="p-3">
              <label
                htmlFor="extra-ytdlp-flags"
                className="brutal-micro mb-2 block font-semibold text-[var(--text-primary)]"
              >
                RAW CLI ARGUMENTS
              </label>
              <input
                id="extra-ytdlp-flags"
                value={s.extraArgs}
                onChange={(e) => s.setExtraArgs(e.target.value)}
                placeholder="--socket-timeout 30 --retries 10"
                spellCheck={false}
                className="w-full border border-[var(--border-grid)] bg-[var(--bg-panel)] px-3 py-2 font-mono text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
              {flags.length > 0 ? (
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {flags.map((f, i) => (
                    <samp
                      key={`${f}-${i}`}
                      className="border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-primary)]"
                    >
                      {f}
                    </samp>
                  ))}
                </div>
              ) : (
                <p className="mt-2 font-mono text-[10.5px] text-[var(--text-muted)]">
                  NO EXTRA FLAGS // USING YT-DLP DEFAULTS
                </p>
              )}

              {hasSelectionFlags && (
                <div className="mt-2.5 flex items-start gap-2 border border-[var(--status-warn)] bg-[var(--bg-panel)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--status-warn)]">
                  <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                  <span>
                    SELECTION FLAGS (-f, --match-filter) SHAPE DOWNLOADS; FORMAT MATRIX ALWAYS
                    FETCHES UNFILTERED.
                  </span>
                </div>
              )}

              {blockedFlags.length > 0 && (
                <div
                  role="alert"
                  className="mt-2.5 flex items-start gap-2 border border-[var(--status-error)] bg-[var(--accent-soft)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--status-error)]"
                >
                  <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                  <span>
                    BLOCKED BY OFFTUBE: {blockedFlags.join(", ")} — THESE RUN COMMANDS OR
                    WRITE OUTSIDE THE DOWNLOAD FOLDER AND ARE REJECTED AT FETCH/DOWNLOAD TIME.
                  </span>
                </div>
              )}
            </div>
          </StructuralModule>

          {/* Footer telemetry */}
          <div className="border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-3 py-2 font-mono text-[10.5px] leading-relaxed text-[var(--text-muted)]">
            TELEMETRY // {effectiveFragments}-WAY FRAGMENT CONCURRENCY // ENGINE SELF-CHECK MAX 1X/24H
          </div>
        </div>
      </motion.aside>
    </>
  );
}
