import { useEffect, useRef, useState } from "react";
import { useQueue } from "../stores/useQueue";
import { useSettings } from "../stores/useSettings";

const URL_HINT = /^https?:\/\/\S+/i;

/** Mirror of the backend boundary check: http(s) scheme + a real host. */
function validateUrlInput(text: string): string | null {
  try {
    const u = new URL(text);
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      return "ONLY http:// AND https:// LINKS WORK.";
    }
    if (!u.hostname) return "LINK HAS NO HOST.";
    if (u.username || u.password) return "LINKS WITH EMBEDDED CREDENTIALS ARE NOT SUPPORTED.";
    return null;
  } catch {
    return "NOT A VALID URL — EXPECTED https://…";
  }
}

function isEditableElement(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable;
}

export function UrlBar() {
  const [url, setUrl] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const fetchUrl = useQueue((s) => s.fetchUrl);
  const fetchingCount = useQueue((s) =>
    s.items.reduce((acc, item) => acc + (item.status === "fetching" ? 1 : 0), 0),
  );
  const autofetch = useSettings((s) => s.autofetch);

  const submit = async (raw?: string) => {
    const trimmed = (raw ?? url).trim();
    if (!trimmed) return;
    const problem = validateUrlInput(trimmed);
    if (problem) {
      setInputError(problem);
      return;
    }
    setInputError(null);
    const manageInput = raw === undefined || trimmed === url.trim();
    if (manageInput) {
      setUrl(trimmed);
    }
    // Only clear the input on success — a failed fetch keeps the URL so
    // the user can fix/retry without going back to the clipboard.
    const ok = await fetchUrl(trimmed);
    if (ok && manageInput) {
      setUrl((cur) => (cur.trim() === trimmed ? "" : cur));
    }
  };

  useEffect(() => {
    const onWindowPaste = (e: ClipboardEvent) => {
      if (isEditableElement(document.activeElement) || isEditableElement(e.target)) {
        return;
      }
      const text = e.clipboardData?.getData("text")?.trim();
      if (!text || !URL_HINT.test(text)) return;

      e.preventDefault();
      setUrl(text);
      inputRef.current?.focus();

      if (useSettings.getState().autofetch) {
        void (async () => {
          const ok = await useQueue.getState().fetchUrl(text);
          if (ok) setUrl((cur) => (cur.trim() === text ? "" : cur));
        })();
      }
    };

    window.addEventListener("paste", onWindowPaste);
    return () => window.removeEventListener("paste", onWindowPaste);
  }, []);

  const onInputPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    if (!autofetch) return;
    const text = e.clipboardData.getData("text").trim();
    // Only autofetch when the paste looks like a web link — plain text
    // stays editable so a stray paste never fires a fetch.
    if (text && URL_HINT.test(text)) {
      e.preventDefault();
      setUrl(text);
      void (async () => {
        const ok = await fetchUrl(text);
        if (ok) setUrl((cur) => (cur.trim() === text ? "" : cur));
      })();
    }
  };

  return (
    <section aria-label="URL Ingest">
      <div className="rounded-none border border-[var(--border-grid)] bg-[var(--bg-surface)]">
        {/* Top 1px telemetry bar */}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-[var(--border-hairline)] bg-[var(--bg-panel)] px-3 py-1.5">
          <div className="flex items-center gap-2.5">
            <span className="brutal-micro font-bold text-[var(--text-primary)]">
              01 // INGEST
            </span>
            {fetchingCount > 0 && (
              <span
                role="status"
                aria-live="polite"
                className="brutal-micro tabular inline-flex items-center gap-1.5 rounded-none border border-[var(--accent)] bg-[var(--accent-soft)] px-1.5 py-0.5 font-semibold text-[var(--accent)]"
              >
                <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-none bg-[var(--accent-fill)]" />
                [ FETCHING{fetchingCount > 1 ? ` ×${fetchingCount}` : ""} ]
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5 text-[var(--text-secondary)]">
            <span className="brutal-micro inline-flex items-center gap-1.5">
              <kbd className="rounded-none border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] font-semibold tracking-wider text-[var(--text-primary)]">
                CTRL+V
              </kbd>
              <span className="text-[var(--text-muted)]">PASTE</span>
            </span>

            <span aria-hidden="true" className="text-[var(--text-muted)]">
              ·
            </span>

            <data
              value={autofetch ? "on" : "off"}
              className="brutal-micro tabular inline-flex items-center gap-1.5"
            >
              <span
                className={`inline-block h-1.5 w-1.5 rounded-none ${
                  autofetch ? "bg-[var(--status-live)]" : "bg-[var(--text-muted)]"
                }`}
              />
              <span className="text-[var(--text-muted)]">AUTO-FETCH:</span>
              <span
                className={
                  autofetch
                    ? "font-semibold text-[var(--text-primary)]"
                    : "text-[var(--text-secondary)]"
                }
              >
                {autofetch ? "ON" : "OFF"}
              </span>
            </data>
          </div>
        </div>

        {/* Input & action row */}
        <div className="flex flex-col sm:flex-row">
          <div className="group flex min-w-0 flex-1 items-center rounded-none border border-transparent bg-[var(--bg-surface)] transition-colors focus-within:border-[var(--accent)]">
            <span
              aria-hidden="true"
              className="brutal-micro shrink-0 select-none border-r border-[var(--border-hairline)] px-3 py-3 font-semibold text-[var(--text-muted)] group-focus-within:border-[var(--accent)] group-focus-within:text-[var(--accent)]"
            >
              URL://
            </span>

            <input
              ref={inputRef}
              type="text"
              inputMode="url"
              value={url}
              aria-invalid={inputError ? true : undefined}
              aria-describedby={inputError ? "url-input-error" : undefined}
              onChange={(e) => {
                setUrl(e.target.value);
                if (inputError) setInputError(null);
              }}
              onPaste={onInputPaste}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void submit();
                } else if (e.key === "Escape" && url) {
                  e.preventDefault();
                  setUrl("");
                }
              }}
              placeholder="https://youtube.com/watch?v=..."
              aria-label="Video URL"
              spellCheck={false}
              autoComplete="off"
              className="h-11 min-w-0 flex-1 rounded-none bg-transparent px-3 font-mono text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
            />

            {url.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setUrl("");
                  inputRef.current?.focus();
                }}
                aria-label="Clear link"
                title="Clear (Esc)"
                className="brutal-micro mr-2 shrink-0 cursor-pointer rounded-none border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2 py-1 font-semibold text-[var(--text-secondary)] transition-colors hover:border-[var(--border-grid)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                [ CLR ]
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => void submit()}
            disabled={!url.trim()}
            className="brutal-micro h-11 shrink-0 cursor-pointer rounded-none border-t border-[var(--border-grid)] bg-[var(--accent-fill)] px-5 font-bold tracking-[0.08em] text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-fill-hover)] disabled:cursor-not-allowed disabled:bg-[var(--bg-panel)] disabled:text-[var(--text-muted)] sm:border-t-0 sm:border-l"
          >
            [ FETCH &gt;&gt;&gt; ]
          </button>
        </div>
      </div>

      {inputError && (
        <p
          id="url-input-error"
          role="alert"
          className="brutal-micro mt-2 border border-[var(--status-error)] bg-[var(--accent-soft)] px-2 py-1 font-bold text-[var(--status-error)]"
        >
          {"// "}
          {inputError}
        </p>
      )}

      <p className="brutal-micro mt-2 px-0.5 text-[var(--text-muted)]">
        {autofetch
          ? "PASTE VIDEO URL — FORMATS INGEST AUTOMATICALLY."
          : "PASTE VIDEO URL AND PRESS ENTER OR [ FETCH >>> ]."}
      </p>
    </section>
  );
}
