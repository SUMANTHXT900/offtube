import { AnimatePresence, motion } from "framer-motion";
import { Fragment, memo, useEffect, useMemo, useState } from "react";
import { fmtBytes, fmtCount, fmtDuration, shortCodec } from "../lib/format";
import {
  buildLadder,
  type Ladder,
  type LadderAudioRow,
  type LadderVideoRow,
} from "../lib/ladder";
import { api } from "../lib/tauri";
import { activeKey, useQueue, type QueueItem } from "../stores/useQueue";

function formatShortRes(f: {
  height?: number | null;
  fps?: number | null;
  resolution?: string | null;
  isAudio: boolean;
  formatId: string;
}): string {
  if (f.height != null) {
    return `${f.height}P${f.fps != null && f.fps >= 48 ? Math.round(f.fps) : ""}`;
  }
  return f.isAudio ? "AUDIO" : (f.resolution ?? f.formatId).toUpperCase();
}

function formatBrutalLabel(label: string): string {
  const bestUpTo = /^Best\s*·\s*up to\s*(\d+p)$/i.exec(label);
  if (bestUpTo) {
    return `BEST <=${bestUpTo[1].toUpperCase()}`;
  }
  return label.toUpperCase().replace(/\s*·\s*/g, " // ");
}

function getActivePickSummary(
  item: QueueItem,
  ladder: Ladder,
): { label: string; sizeText: string | null } {
  const key = activeKey(item);
  if (item.mode === "video") {
    const row = ladder.videoRows.find((r) => r.key === key);
    if (row) {
      return {
        label: formatBrutalLabel(row.label),
        sizeText: row.size != null ? fmtBytes(row.size, row.approx) : null,
      };
    }
    if (key.startsWith("custom:")) {
      const id = key.slice("custom:".length);
      const f = ladder.allSorted.find((x) => x.formatId === id);
      if (f) {
        return {
          label: `${formatShortRes(f)} // ${f.ext.toUpperCase()}`,
          sizeText:
            f.filesize != null ? fmtBytes(f.filesize, f.filesizeApprox) : null,
        };
      }
    }
    const fallback = ladder.videoRows[0];
    return {
      label: formatBrutalLabel(fallback?.label ?? "BEST"),
      sizeText:
        fallback?.size != null ? fmtBytes(fallback.size, fallback.approx) : null,
    };
  }

  const audioRow = ladder.audioRows.find((r) => r.key === key);
  if (audioRow) {
    return {
      label: formatBrutalLabel(audioRow.label),
      sizeText:
        audioRow.size != null
          ? fmtBytes(audioRow.size, audioRow.approx)
          : null,
    };
  }
  if (key.startsWith("custom:")) {
    const id = key.slice("custom:".length);
    const f = ladder.allSorted.find((x) => x.formatId === id);
    if (f) {
      const abr = f.abr ?? f.tbr;
      return {
        label: `${f.ext.toUpperCase()}${abr ? ` // ${Math.round(abr)}K` : ""}`,
        sizeText:
          f.filesize != null ? fmtBytes(f.filesize, f.filesizeApprox) : null,
      };
    }
  }
  const fallback = ladder.audioRows[0];
  return {
    label: formatBrutalLabel(fallback?.label ?? "ORIGINAL AUDIO"),
    sizeText:
      fallback?.size != null ? fmtBytes(fallback.size, fallback.approx) : null,
  };
}

function getStatusBadge(status: QueueItem["status"]): {
  label: string;
  className: string;
} {
  switch (status) {
    case "fetching":
      return {
        label: "[ FETCHING ]",
        className:
          "border-[var(--border-grid)] bg-[var(--bg-panel)] text-[var(--text-secondary)]",
      };
    case "downloading":
      return {
        label: "[ ACTIVE ]",
        className:
          "border-[var(--accent)] bg-[var(--accent-fill)] text-[var(--accent-ink)]",
      };
    case "merging":
      return {
        label: "[ MERGING ]",
        className:
          "border-[var(--status-warn)] bg-[var(--bg-panel)] text-[var(--status-warn)]",
      };
    case "completed":
      return {
        label: "[ DONE ]",
        className:
          "border-[var(--status-live)] bg-[var(--bg-panel)] text-[var(--status-live)]",
      };
    case "error":
      return {
        label: "[ ERR ]",
        className:
          "border-[var(--status-error)] bg-[var(--status-error-fill)] text-[var(--accent-ink)]",
      };
    case "cancelled":
      return {
        label: "[ HALT ]",
        className:
          "border-[var(--border-hairline)] bg-[var(--bg-panel)] text-[var(--text-muted)]",
      };
    default:
      return {
        label: "[ READY ]",
        className:
          "border-[var(--border-grid)] bg-[var(--bg-panel)] text-[var(--text-primary)]",
      };
  }
}

function StatusReadout({ item }: { item: QueueItem }) {
  switch (item.status) {
    case "fetching":
      return (
        <span className="brutal-micro inline-flex items-center gap-2 text-[var(--text-secondary)]">
          <span
            aria-hidden="true"
            className="inline-block h-2 w-2 animate-pulse bg-[var(--accent-fill)]"
          />
          <span>{item.stage ?? "FETCHING AVAILABLE FORMATS..."}</span>
        </span>
      );
    case "downloading":
      if (item.progress == null) {
        return (
          <data
            value={0}
            className="brutal-micro tabular text-[var(--text-secondary)]"
          >
            {item.detail ? item.detail.toUpperCase() : "CHECKING NETWORK SPEED..."}
          </data>
        );
      }
      return (
        <data
          value={item.progress}
          className="brutal-micro tabular block truncate text-[var(--text-secondary)]"
        >
          <span className="font-bold text-[var(--text-primary)]">
            {`${item.progress.toFixed(1)}%`}
          </span>
          {item.total ? ` // ${item.total}` : ""}
          {item.speed ? ` // ${item.speed}` : ""}
          {item.eta ? ` // ETA ${item.eta}` : ""}
          {item.detail ? ` // ${item.detail}` : ""}
        </data>
      );
    case "merging":
      return (
        <span className="brutal-micro inline-flex items-center gap-2 font-bold text-[var(--status-warn)]">
          <span
            aria-hidden="true"
            className="inline-block h-2 w-2 animate-pulse bg-[var(--status-warn)]"
          />
          <span>MERGING VIDEO &amp; AUDIO...</span>
        </span>
      );
    case "completed":
      return (
        <div className="flex min-w-0 items-center gap-2">
          <span className="sr-only" role="status">
            Download complete{item.title ? `: ${item.title}` : ""}
          </span>
          <span className="brutal-micro shrink-0 font-bold text-[var(--status-live)]">
            Saved
          </span>
          {item.outputPath && (
            <>
              <span
                aria-hidden="true"
                className="brutal-micro shrink-0 text-[var(--text-muted)]"
              >
                //
              </span>
              <button
                type="button"
                onClick={() => api.openPath(item.outputPath!).catch(() => {})}
                title={`Open ${item.outputPath}`}
                className="min-w-0 truncate text-left font-mono text-[11px] text-[var(--text-secondary)] underline-offset-2 transition-colors hover:text-[var(--accent)] hover:underline"
              >
                <samp>{item.outputPath}</samp>
              </button>
            </>
          )}
        </div>
      );
    case "error":
      return (
        <span
          className="brutal-micro inline-flex min-w-0 items-center gap-1.5 text-[var(--status-error)]"
          title={item.error ?? "Download failed"}
        >
          <span className="sr-only" role="alert">
            Download failed{item.title ? ` for ${item.title}` : ""}:{" "}
            {item.error ?? "unknown error"}
          </span>
          <span className="shrink-0 font-bold" aria-hidden="true">ERR //</span>
          <span className="truncate" aria-hidden="true">{item.error ?? "DOWNLOAD FAILED"}</span>
        </span>
      );
    case "cancelled":
      return (
        <span className="brutal-micro text-[var(--text-muted)]">
          <span className="sr-only" role="status">
            Download cancelled{item.title ? `: ${item.title}` : ""}
          </span>
          <span aria-hidden="true">HALTED // TRANSFER CANCELLED</span>
        </span>
      );
    default:
      return (
        <span className="brutal-micro text-[var(--text-secondary)]">
          {item.detail ? item.detail.toUpperCase() : "READY TO DOWNLOAD"}
        </span>
      );
  }
}

function VideoOptionRow({
  row,
  selected,
  onPick,
}: {
  row: LadderVideoRow;
  selected: boolean;
  onPick: () => void;
}) {
  // Mutually-exclusive pick → radio semantics (rendered inside radiogroup).
  const detail = [
    row.vcodec ? shortCodec(row.vcodec).toUpperCase() : "AUTO",
    row.acodec
      ? shortCodec(row.acodec).toUpperCase()
      : row.key === "best"
        ? "BEST AUDIO"
        : null,
    row.key === "best" ? null : row.merged ? "MERGED" : "PROGRESSIVE",
    row.key === "best" ? "MERGED -> MP4" : "-> MP4",
  ]
    .filter(Boolean)
    .join(" // ");

  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onPick}
      className={`flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors ${
        selected
          ? "bg-[var(--accent-soft)] text-[var(--accent)]"
          : "bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
      }`}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <span
          aria-hidden="true"
          className={`w-2.5 shrink-0 font-mono text-[12px] font-bold leading-tight ${
            selected ? "text-[var(--accent)]" : "text-transparent"
          }`}
        >
          &gt;
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span
              className={`font-mono text-[12px] font-bold uppercase ${
                selected ? "text-[var(--accent)]" : "text-[var(--text-primary)]"
              }`}
            >
              {formatBrutalLabel(row.label)}
            </span>
            {row.hdr && (
              <span className="border border-[var(--accent)] bg-[var(--accent-fill)] px-1 py-px font-mono text-[9px] font-bold leading-none text-[var(--accent-ink)]">
                HDR
              </span>
            )}
          </div>
          <span className="brutal-micro mt-0.5 block truncate text-[10px] text-[var(--text-secondary)]">
            {detail}
          </span>
        </div>
      </div>
      <data
        value={row.size ?? undefined}
        className="brutal-micro tabular shrink-0 font-bold text-[var(--text-secondary)]"
      >
        {row.size != null ? fmtBytes(row.size, row.approx) : "—"}
      </data>
    </button>
  );
}

function AudioOptionRow({
  row,
  selected,
  onPick,
}: {
  row: LadderAudioRow;
  selected: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onPick}
      className={`flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors ${
        selected
          ? "bg-[var(--accent-soft)] text-[var(--accent)]"
          : "bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
      }`}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <span
          aria-hidden="true"
          className={`w-2.5 shrink-0 font-mono text-[12px] font-bold leading-tight ${
            selected ? "text-[var(--accent)]" : "text-transparent"
          }`}
        >
          &gt;
        </span>
        <div className="min-w-0 flex-1">
          <span
            className={`block font-mono text-[12px] font-bold uppercase ${
              selected ? "text-[var(--accent)]" : "text-[var(--text-primary)]"
            }`}
          >
            {formatBrutalLabel(row.label)}
          </span>
          <span className="brutal-micro mt-0.5 block truncate text-[10px] text-[var(--text-secondary)]">
            {row.detail.toUpperCase().replace(/\s*·\s*/g, " // ")}
          </span>
        </div>
      </div>
      <data
        value={row.size ?? undefined}
        className="brutal-micro tabular shrink-0 font-bold text-[var(--text-secondary)]"
      >
        {row.size != null ? fmtBytes(row.size, row.approx) : "—"}
      </data>
    </button>
  );
}

function FormatMatrixBar({
  item,
  ladder,
  expanded,
  onToggleExpand,
}: {
  item: QueueItem;
  ladder: Ladder;
  expanded: boolean;
  onToggleExpand: () => void;
}) {
  const setMode = useQueue((s) => s.setMode);
  const hasVideo = ladder.videoRows.length > 0;
  const hasAudio = ladder.audioRows.length > 0;

  if (!hasVideo && !hasAudio) {
    return (
      <p className="brutal-micro mt-2 border border-[var(--status-warn)] bg-[var(--bg-panel)] px-2 py-1 text-[var(--status-warn)]">
        NO DOWNLOADABLE FORMATS // DRM OR MEMBERS-ONLY
      </p>
    );
  }

  const summary = getActivePickSummary(item, ladder);

  return (
    <div className="mt-2.5 flex flex-wrap items-center gap-2">
      <div
        role="radiogroup"
        aria-label="Media format"
        className="inline-flex divide-x divide-[var(--border-grid)] border border-[var(--border-grid)] bg-[var(--bg-panel)]"
      >
        {(
          [
            { m: "video" as const, label: "VIDEO", enabled: hasVideo },
            { m: "audio" as const, label: "AUDIO", enabled: hasAudio },
          ]
        ).map((t) => {
          const activeSeg = item.mode === t.m;
          return (
            <button
              key={t.m}
              type="button"
              disabled={!t.enabled}
              role="radio"
              aria-checked={activeSeg}
              onClick={() => setMode(item.id, t.m)}
              className={`brutal-micro px-2.5 py-1 font-bold transition-colors ${
                activeSeg
                  ? "bg-[var(--text-primary)] text-[var(--bg-surface)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              } disabled:cursor-not-allowed disabled:opacity-35`}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggleExpand}
        className={`brutal-micro tabular inline-flex max-w-full items-center gap-1.5 border px-2.5 py-1 font-bold transition-colors ${
          expanded
            ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
            : "border-[var(--border-grid)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
        }`}
      >
        <span className="truncate">
          [{" "}
          {summary.label}
          {summary.sizeText ? ` // ${summary.sizeText}` : ""}{" "}
          {expanded ? "▴" : "▾"} ]
        </span>
      </button>
    </div>
  );
}

function FormatMatrixDrawer({
  item,
  ladder,
  showAll,
  onToggleShowAll,
}: {
  item: QueueItem;
  ladder: Ladder;
  showAll: boolean;
  onToggleShowAll: () => void;
}) {
  const setSelKey = useQueue((s) => s.setSelKey);
  const key = activeKey(item);
  const video = item.mode === "video";

  const allList = useMemo(
    () =>
      video
        ? ladder.allSorted.filter((f) => f.isVideo)
        : ladder.allSorted.filter((f) => !f.isVideo && f.isAudio),
    [ladder, video],
  );

  return (
    <motion.div
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: "auto" }}
      exit={{ opacity: 0, height: 0 }}
      transition={{ duration: 0.14, ease: "linear" }}
      className="overflow-hidden border-t border-[var(--border-grid)] bg-[var(--bg-panel)]"
    >
      <div className="p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="brutal-micro text-[var(--text-muted)]">
            {video
              ? "FORMAT MATRIX // VIDEO + BEST AUDIO"
              : "FORMAT MATRIX // AUDIO STREAM ONLY"}
          </span>
          <span className="brutal-micro tabular text-[var(--text-muted)]">
            {video ? ladder.videoRows.length : ladder.audioRows.length} PRESETS
          </span>
        </div>

        <div
          role="radiogroup"
          aria-label={video ? "Video quality" : "Audio quality"}
          className="grid gap-px border border-[var(--border-grid)] bg-[var(--border-hairline)]"
        >
          {video
            ? ladder.videoRows.map((row) => (
                <VideoOptionRow
                  key={row.key}
                  row={row}
                  selected={key === row.key}
                  onPick={() => setSelKey(item.id, row.key)}
                />
              ))
            : ladder.audioRows.map((row) => (
                <AudioOptionRow
                  key={row.key}
                  row={row}
                  selected={key === row.key}
                  onPick={() => setSelKey(item.id, row.key)}
                />
              ))}
        </div>

        <div className="mt-2 flex items-center justify-between">
          <button
            type="button"
            aria-expanded={showAll}
            onClick={onToggleShowAll}
            className={`brutal-micro border px-2.5 py-1 font-bold transition-colors ${
              showAll
                ? "border-[var(--border-grid)] bg-[var(--text-primary)] text-[var(--bg-surface)]"
                : "border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-grid)] hover:text-[var(--text-primary)]"
            }`}
          >
            [ ALL {allList.length} FORMATS {showAll ? "▴" : "▾"} ]
          </button>
        </div>

        {showAll && (
          <div className="mt-2 max-h-56 overflow-auto border border-[var(--border-grid)] bg-[var(--bg-surface)]">
            <table className="w-full border-collapse font-mono text-[11px]">
              <thead className="sticky top-0 border-b border-[var(--border-grid)] bg-[var(--bg-panel)] text-left text-[var(--text-secondary)]">
                <tr>
                  <th scope="col" className="brutal-micro border-r border-[var(--border-hairline)] px-2.5 py-1.5 font-bold">
                    ID
                  </th>
                  <th scope="col" className="brutal-micro border-r border-[var(--border-hairline)] px-2 py-1.5 font-bold">
                    FMT
                  </th>
                  <th scope="col" className="brutal-micro border-r border-[var(--border-hairline)] px-2 py-1.5 font-bold">
                    QUALITY
                  </th>
                  <th scope="col" className="brutal-micro border-r border-[var(--border-hairline)] px-2 py-1.5 font-bold">
                    FPS
                  </th>
                  <th scope="col" className="brutal-micro border-r border-[var(--border-hairline)] px-2 py-1.5 text-right font-bold">
                    SIZE
                  </th>
                  <th scope="col" className="brutal-micro border-r border-[var(--border-hairline)] px-2 py-1.5 text-right font-bold">
                    BITRATE
                  </th>
                  <th scope="col" className="brutal-micro px-2.5 py-1.5 font-bold">
                    CODECS
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {allList.map((f) => {
                  const ckey = `custom:${f.formatId}`;
                  const selected = key === ckey;
                  const res = formatShortRes(f);
                  const codecs =
                    [
                      shortCodec(f.vcodec === "none" ? null : f.vcodec),
                      shortCodec(f.acodec === "none" ? null : f.acodec),
                    ]
                      .filter((c) => c !== "—")
                      .join("+")
                      .toUpperCase() || "—";

                  return (
                    <tr
                      key={f.formatId}
                      onClick={() => setSelKey(item.id, ckey)}
                      className={`cursor-pointer transition-colors ${
                        selected
                          ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <td className="border-r border-[var(--border-hairline)] px-2.5 py-1.5 font-bold">
                        <button
                          type="button"
                          aria-pressed={selected}
                          aria-label={`Select format ${f.formatId} (${res})`}
                          onClick={() => setSelKey(item.id, ckey)}
                          className="cursor-pointer text-left hover:text-[var(--accent)]"
                        >
                          <samp>{selected ? `> ${f.formatId}` : f.formatId}</samp>
                        </button>
                      </td>
                      <td className="border-r border-[var(--border-hairline)] px-2 py-1.5 uppercase">
                        {f.ext}
                      </td>
                      <td
                        className={`tabular border-r border-[var(--border-hairline)] px-2 py-1.5 font-bold ${
                          selected
                            ? "text-[var(--accent)]"
                            : "text-[var(--text-primary)]"
                        }`}
                      >
                        {res}
                      </td>
                      <td className="tabular border-r border-[var(--border-hairline)] px-2 py-1.5">
                        {f.fps != null ? Math.round(f.fps) : "—"}
                      </td>
                      <td className="tabular border-r border-[var(--border-hairline)] px-2 py-1.5 text-right">
                        <data value={f.filesize ?? undefined}>
                          {f.filesize != null
                            ? fmtBytes(f.filesize, f.filesizeApprox)
                            : "—"}
                        </data>
                      </td>
                      <td className="tabular border-r border-[var(--border-hairline)] px-2 py-1.5 text-right">
                        {f.tbr != null ? `${Math.round(f.tbr)}K` : "—"}
                      </td>
                      <td className="px-2.5 py-1.5">
                        <samp>{codecs}</samp>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </motion.div>
  );
}

const QueueRow = memo(function QueueRow({ item }: { item: QueueItem }) {
  const enqueue = useQueue((s) => s.enqueue);
  const cancel = useQueue((s) => s.cancel);
  const remove = useQueue((s) => s.remove);
  const fetchUrl = useQueue((s) => s.fetchUrl);

  const [expanded, setExpanded] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const active = item.status === "downloading" || item.status === "merging";
  const ladder = useMemo(
    () => buildLadder(item.formats, item.duration),
    [item.formats, item.duration],
  );
  const hasDownloadable =
    ladder.videoRows.length > 0 || ladder.audioRows.length > 0;
  const pickable =
    (item.status === "ready" ||
      item.status === "error" ||
      item.status === "cancelled") &&
    item.formats.length > 0;

  // Auto-collapse format matrix whenever download starts or item leaves pickable state.
  useEffect(() => {
    if (!pickable) {
      setExpanded(false);
      setShowAll(false);
    }
  }, [pickable]);

  const pct =
    item.status === "completed"
      ? 100
      : item.status === "merging"
        ? (item.progress ?? 100)
        : item.status === "error"
          ? item.progress && item.progress > 0
            ? item.progress
            : 100
          : (item.progress ?? 0);

  const showProgressBar =
    active ||
    item.status === "completed" ||
    item.status === "error" ||
    (item.status === "cancelled" && pct > 0);

  const indeterminate = item.status === "downloading" && item.progress == null;

  const progressFillClass =
    item.status === "error"
      ? "bg-[var(--status-error-fill)]"
      : item.status === "merging"
        ? "bg-[var(--status-warn)]"
        : item.status === "completed"
          ? "bg-[var(--status-live)]"
          : item.status === "cancelled"
            ? "bg-[var(--text-muted)]"
            : "bg-[var(--accent-fill)]";

  const statusBadge = getStatusBadge(item.status);

  const metaItems: Array<{ label: string; value: string; raw?: number }> = [];
  if (item.uploader) {
    metaItems.push({ label: "Uploader", value: item.uploader.toUpperCase() });
  }
  if (item.duration != null) {
    metaItems.push({
      label: "Duration",
      value: fmtDuration(item.duration),
      raw: item.duration,
    });
  }
  if (item.viewCount != null) {
    metaItems.push({
      label: "Views",
      value: `${fmtCount(item.viewCount)} VIEWS`,
      raw: item.viewCount,
    });
  }

  return (
    <motion.article
      layout
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.14, ease: "linear" }}
      className="border border-[var(--border-grid)] bg-[var(--bg-surface)]"
    >
      {/* Top cell row: Thumbnail + Telemetry & Format Trigger */}
      <div className="flex flex-col min-[560px]:flex-row min-[560px]:items-stretch">
        {/* Left Thumbnail Cell: 160x90 frame wide, full-width 16:9 narrow */}
        <div className="relative aspect-video w-full shrink-0 self-start border-b border-[var(--border-grid)] bg-[var(--bg-panel)] min-[560px]:aspect-auto min-[560px]:h-[90px] min-[560px]:w-40 min-[560px]:border-r min-[560px]:border-b-0">
          {item.status === "fetching" && !item.thumbnail ? (
            <div className="h-full w-full animate-pulse bg-[var(--bg-hover)]" />
          ) : item.thumbnail ? (
            <img
              src={item.thumbnail}
              alt=""
              className="h-full w-full object-cover"
              loading="lazy"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center px-2 text-center">
              <span className="brutal-micro text-[var(--text-muted)]">
                {item.mode === "audio" ? "[ AUDIO ]" : "[ NO IMG ]"}
              </span>
            </div>
          )}

          {item.duration != null && (
            <data
              value={item.duration}
              className="tabular absolute right-0 bottom-0 border-t border-l border-[var(--border-grid)] bg-[var(--text-primary)] px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-[var(--bg-surface)]"
            >
              {fmtDuration(item.duration)}
            </data>
          )}
        </div>

        {/* Center Telemetry & Selection Cell */}
        <div className="min-w-0 flex-1 px-3 py-2.5">
          {item.status === "fetching" ? (
            <div aria-live="polite">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="h-4 w-3/4 animate-pulse bg-[var(--bg-hover)]" />
                  <div className="mt-2 h-3 w-1/2 animate-pulse bg-[var(--bg-hover)]" />
                </div>
                <span
                  className={`brutal-micro shrink-0 border px-1.5 py-0.5 font-bold ${statusBadge.className}`}
                >
                  {statusBadge.label}
                </span>
              </div>
              <div className="mt-2.5 flex items-center gap-2">
                <div className="h-6 w-28 animate-pulse bg-[var(--bg-hover)]" />
                <div className="h-6 w-40 animate-pulse bg-[var(--bg-hover)]" />
              </div>
            </div>
          ) : (
            <div>
              <div className="flex items-start justify-between gap-2">
                <h3
                  className="line-clamp-2 text-[14px] font-bold uppercase leading-snug tracking-tight text-[var(--text-primary)]"
                  title={item.title ?? item.url}
                >
                  {item.title ?? item.url}
                </h3>
                <span
                  className={`brutal-micro shrink-0 border px-1.5 py-0.5 font-bold ${statusBadge.className}`}
                >
                  {statusBadge.label}
                </span>
              </div>

              {metaItems.length > 0 ? (
                <dl className="brutal-micro tabular mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[var(--text-secondary)]">
                  {metaItems.map((m, idx) => (
                    <Fragment key={m.label}>
                      {idx > 0 && (
                        <span
                          aria-hidden="true"
                          className="text-[var(--text-muted)]"
                        >
                          //
                        </span>
                      )}
                      <dt className="sr-only">{m.label}</dt>
                      <dd className="max-w-full truncate">
                        <data value={m.raw ?? m.value}>{m.value}</data>
                      </dd>
                    </Fragment>
                  ))}
                </dl>
              ) : (
                <p
                  className="brutal-micro mt-1 truncate text-[var(--text-secondary)]"
                  title={item.url}
                >
                  <samp>{item.url}</samp>
                </p>
              )}

              {pickable && (
                <FormatMatrixBar
                  item={item}
                  ladder={ladder}
                  expanded={expanded}
                  onToggleExpand={() => setExpanded((v) => !v)}
                />
              )}
            </div>
          )}
        </div>
      </div>

      {/* Expanded Format Matrix Drawer */}
      <AnimatePresence initial={false}>
        {pickable && expanded && (
          <FormatMatrixDrawer
            item={item}
            ladder={ladder}
            showAll={showAll}
            onToggleShowAll={() => setShowAll((v) => !v)}
          />
        )}
      </AnimatePresence>

      {/* Hard-Edged Progress Track */}
      {showProgressBar && (
        <div
          role="progressbar"
          aria-label={`${item.title ?? "Download"} progress`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={indeterminate ? undefined : Math.round(pct)}
          className="h-2 w-full border-t border-[var(--border-grid)] bg-[var(--bg-panel)]"
        >
          {indeterminate ? (
            <div className="h-full w-1/3 animate-pulse bg-[var(--accent-fill)]" />
          ) : (
            <div
              className={`h-full transition-[width] duration-150 ${progressFillClass}`}
              style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
            />
          )}
        </div>
      )}

      {/* Telemetry Readout & Sharp Action Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] bg-[var(--bg-panel)] px-3 py-2">
        <div className="min-w-0 flex-1">
          <StatusReadout item={item} />
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {item.status === "completed" && item.outputPath && (
            <button
              type="button"
              onClick={() => api.openPath(item.outputPath!).catch(() => {})}
              className="brutal-micro border border-[var(--border-grid)] bg-[var(--bg-surface)] px-2.5 py-1 font-bold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
            >
              [ OPEN ]
            </button>
          )}

          {(item.status === "error" || item.status === "cancelled") &&
            (item.title ? (
              <button
                type="button"
                onClick={() => enqueue(item.id)}
                disabled={!hasDownloadable}
                title="Resume from where it stopped"
                className="brutal-micro border border-[var(--border-grid)] bg-[var(--status-live)] px-2.5 py-1 font-bold text-[var(--accent-ink)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
              >
                [ RESUME ]
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  const url = item.url;
                  remove(item.id);
                  void fetchUrl(url);
                }}
                className="brutal-micro border border-[var(--border-grid)] bg-[var(--bg-surface)] px-2.5 py-1 font-bold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                [ RETRY ]
              </button>
            ))}

          {active ? (
            <button
              type="button"
              onClick={() => cancel(item.id)}
              className="brutal-micro border border-[var(--status-error)] bg-[var(--bg-surface)] px-2.5 py-1 font-bold text-[var(--status-error)] transition-colors hover:bg-[var(--status-error-fill)] hover:text-[var(--accent-ink)]"
            >
              [ STOP ]
            </button>
          ) : (
            item.status === "ready" && (
              <button
                type="button"
                onClick={() => enqueue(item.id)}
                disabled={!hasDownloadable}
                className="brutal-micro border border-[var(--border-grid)] bg-[var(--accent-fill)] px-2.5 py-1 font-bold text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-fill-hover)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                [ GET ]
              </button>
            )
          )}

          <button
            type="button"
            onClick={() => remove(item.id)}
            title="Remove from queue"
            aria-label="Remove from queue"
            className="brutal-micro border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 font-bold text-[var(--text-secondary)] transition-colors hover:border-[var(--border-grid)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            [ × ]
          </button>
        </div>
      </div>
    </motion.article>
  );
});

export function Queue() {
  const items = useQueue((s) => s.items);
  const enqueue = useQueue((s) => s.enqueue);
  const clearFinished = useQueue((s) => s.clearFinished);

  const active = items.filter(
    (i) => i.status === "downloading" || i.status === "merging",
  ).length;
  const finished = items.filter(
    (i) =>
      i.status === "completed" ||
      i.status === "error" ||
      i.status === "cancelled",
  ).length;
  const readyDownloadable = useMemo(
    () =>
      items.filter((i) => {
        if (i.status !== "ready") return false;
        const l = buildLadder(i.formats, i.duration);
        return l.videoRows.length > 0 || l.audioRows.length > 0;
      }),
    [items],
  );

  return (
    <section aria-label="Download queue">
      {/* Section Header: 02 // QUEUE */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-grid)] pb-2.5">
        <div className="flex items-baseline gap-3">
          <div className="flex items-baseline gap-2">
            <span className="brutal-micro text-[var(--text-muted)]">02 //</span>
            <h2 className="brutal-macro text-[22px] text-[var(--text-primary)]">
              QUEUE
            </h2>
          </div>

          <data
            value={active}
            className={`brutal-micro tabular inline-flex items-center gap-1.5 border px-2 py-0.5 font-bold ${
              active > 0
                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                : "border-[var(--border-hairline)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
            }`}
          >
            {active > 0 && (
              <span
                aria-hidden="true"
                className="inline-block h-1.5 w-1.5 animate-pulse bg-[var(--accent-fill)]"
              />
            )}
            [ ACTIVE: {active} ]
          </data>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {readyDownloadable.length >= 2 && (
            <button
              type="button"
              onClick={() => {
                readyDownloadable.forEach((i) => void enqueue(i.id));
              }}
              className="brutal-micro border border-[var(--border-grid)] bg-[var(--accent-fill)] px-3 py-1 font-bold text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-fill-hover)]"
            >
              [ DOWNLOAD ALL ]
            </button>
          )}
          <button
            type="button"
            onClick={clearFinished}
            disabled={finished === 0}
            className="brutal-micro border border-[var(--border-grid)] bg-[var(--bg-surface)] px-3 py-1 font-bold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--border-hairline)] disabled:text-[var(--text-muted)] disabled:hover:bg-[var(--bg-surface)]"
          >
            [ PURGE FINISHED ]
          </button>
        </div>
      </div>

      {/* Empty Blueprint State vs Queue Stack */}
      {items.length === 0 ? (
        <div className="relative border border-[var(--border-grid)] bg-[var(--bg-surface)] px-6 py-14 text-center">
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-1.5 left-2 select-none font-mono text-[13px] leading-none text-[var(--text-muted)]"
          >
            +
          </span>
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-1.5 right-2 select-none font-mono text-[13px] leading-none text-[var(--text-muted)]"
          >
            +
          </span>
          <span
            aria-hidden="true"
            className="pointer-events-none absolute bottom-1.5 left-2 select-none font-mono text-[13px] leading-none text-[var(--text-muted)]"
          >
            +
          </span>
          <span
            aria-hidden="true"
            className="pointer-events-none absolute right-2 bottom-1.5 select-none font-mono text-[13px] leading-none text-[var(--text-muted)]"
          >
            +
          </span>

          <div className="mx-auto max-w-md">
            <p className="brutal-macro text-[36px] text-[var(--text-primary)] sm:text-[44px]">
              00 // IDLE
            </p>
            <p className="brutal-micro mt-3 text-[var(--text-secondary)]">
              [ READY FOR INPUT ] // PASTE LINK ABOVE OR PRESS{" "}
              <kbd className="border border-[var(--border-grid)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-[11px] font-bold text-[var(--text-primary)]">
                CTRL+V
              </kbd>
            </p>
          </div>
        </div>
      ) : (
        <motion.div layout className="flex flex-col gap-3">
          <AnimatePresence initial={false}>
            {items.map((item) => (
              <QueueRow key={item.id} item={item} />
            ))}
          </AnimatePresence>
        </motion.div>
      )}
    </section>
  );
}
