"use client";

import {
  AlertTriangle,
  CheckCircle2,
  Info,
  Loader2,
  RefreshCw,
} from "lucide-react";
import type { SpecCheckResult } from "@/lib/purchases/spec-verifier";

interface SpecCheckBannerProps {
  specCheck: SpecCheckResult | null | undefined;
  checking?: boolean;
  /** Light-mode styling for public supplier pages (overrides root .dark class) */
  forceLight?: boolean;
  /** Optional checkbox state for supplier submission acknowledgment */
  requireAcknowledge?: boolean;
  acknowledged?: boolean;
  onAcknowledgeChange?: (checked: boolean) => void;
  /** Optional Re-check trigger button */
  onRecheck?: () => void;
  compact?: boolean;
}

export function SpecCheckBanner({
  specCheck,
  checking = false,
  forceLight = false,
  requireAcknowledge = false,
  acknowledged = false,
  onAcknowledgeChange,
  onRecheck,
  compact = false,
}: SpecCheckBannerProps) {
  if (checking) {
    return (
      <div
        className={`rounded-lg border px-3.5 py-2.5 text-xs flex items-center gap-2 ${
          forceLight
            ? "border-blue-200 bg-blue-50 text-blue-800"
            : "border-blue-200 bg-blue-50/70 text-blue-800 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-300"
        }`}
      >
        <Loader2 className="size-3.5 animate-spin shrink-0" />
        <span>
          Checking attached PDF against requested specifications (sizes, openings, finishes, hinges, latches)…
        </span>
      </div>
    );
  }

  if (!specCheck) return null;

  if (specCheck.status === "error") {
    return (
      <div
        className={`rounded-lg border px-3.5 py-2.5 text-xs flex items-center justify-between gap-2 ${
          forceLight
            ? "border-gray-200 bg-gray-50 text-gray-600"
            : "border-border bg-muted/40 text-muted-foreground"
        }`}
      >
        <span className="flex items-center gap-2">
          <Info className="size-3.5 shrink-0" />
          <span>{specCheck.summary}</span>
        </span>
        {onRecheck && (
          <button
            type="button"
            onClick={onRecheck}
            className={`inline-flex items-center gap-1 font-medium shrink-0 hover:underline ${
              forceLight
                ? "text-emerald-700"
                : "text-emerald-700 dark:text-emerald-400"
            }`}
          >
            <RefreshCw className="size-3" />
            Retry
          </button>
        )}
      </div>
    );
  }

  if (specCheck.status === "passed") {
    return (
      <div
        className={`rounded-lg border px-3.5 py-2.5 text-xs space-y-2 ${
          forceLight
            ? "border-emerald-200 bg-emerald-50/80 text-emerald-900"
            : "border-emerald-200 bg-emerald-50/60 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200"
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-start gap-2">
            <CheckCircle2
              className={`size-4 shrink-0 mt-0.5 ${
                forceLight
                  ? "text-emerald-600"
                  : "text-emerald-600 dark:text-emerald-400"
              }`}
            />
            <div>
              <p className="font-semibold">Specification Check Passed</p>
              <p
                className={
                  forceLight
                    ? "text-emerald-800/90 mt-0.5"
                    : "text-emerald-800/90 dark:text-emerald-300/90 mt-0.5"
                }
              >
                {specCheck.summary}
              </p>
            </div>
          </div>
          {onRecheck && (
            <button
              type="button"
              onClick={onRecheck}
              className={`inline-flex items-center gap-1 text-[11px] font-medium shrink-0 hover:underline ${
                forceLight
                  ? "text-emerald-700"
                  : "text-emerald-700 dark:text-emerald-400"
              }`}
            >
              <RefreshCw className="size-3" />
              Re-check
            </button>
          )}
        </div>

        {!compact && specCheck.matchedHighlights.length > 0 && (
          <ul className="space-y-0.5 pl-6 list-disc text-[11px] opacity-90">
            {specCheck.matchedHighlights.map((h, i) => (
              <li key={i}>{h}</li>
            ))}
          </ul>
        )}

        {!compact && specCheck.missingFromPdf.length > 0 && (
          <div
            className={`rounded border px-2.5 py-2 text-[11px] ${
              forceLight
                ? "border-emerald-200/80 bg-white/80 text-gray-700"
                : "border-border bg-background/60 text-muted-foreground"
            }`}
          >
            <p className="font-medium mb-1">
              Not explicitly listed in PDF (please double-check):
            </p>
            <ul className="space-y-0.5 pl-4 list-disc">
              {specCheck.missingFromPdf.map((m, i) => (
                <li key={i}>
                  <span className="font-medium">{m.item}</span> — {m.field}:{" "}
                  {m.requested}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    );
  }

  // status === "warning"
  return (
    <div
      className={`rounded-lg border px-3.5 py-3 text-xs space-y-2.5 ${
        forceLight
          ? "border-amber-300 bg-amber-50 text-amber-950"
          : "border-amber-300 bg-amber-50/80 text-amber-950 dark:border-amber-800 dark:bg-amber-950/35 dark:text-amber-100"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2">
          <AlertTriangle
            className={`size-4 shrink-0 mt-0.5 ${
              forceLight
                ? "text-amber-600"
                : "text-amber-600 dark:text-amber-400"
            }`}
          />
          <div>
            <p className="font-semibold">
              Specification Warning — {specCheck.discrepancies.length}{" "}
              {specCheck.discrepancies.length === 1
                ? "Discrepancy"
                : "Discrepancies"}{" "}
              Detected
            </p>
            <p
              className={
                forceLight
                  ? "text-amber-900/90 mt-0.5"
                  : "text-amber-900/90 dark:text-amber-200/90 mt-0.5"
              }
            >
              {specCheck.summary}
            </p>
          </div>
        </div>
        {onRecheck && (
          <button
            type="button"
            onClick={onRecheck}
            className={`inline-flex items-center gap-1 text-[11px] font-medium shrink-0 hover:underline ${
              forceLight
                ? "text-amber-800"
                : "text-amber-800 dark:text-amber-300"
            }`}
          >
            <RefreshCw className="size-3" />
            Re-check
          </button>
        )}
      </div>

      <div className="space-y-1.5">
        {specCheck.discrepancies.map((d, i) => (
          <div
            key={i}
            className={`rounded-md border px-3 py-2 space-y-1 ${
              forceLight
                ? "border-amber-200 bg-white text-gray-900"
                : "border-amber-200/80 bg-background/90 text-foreground dark:border-amber-900"
            }`}
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold">{d.item}</span>
              <span
                className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                  d.severity === "high"
                    ? forceLight
                      ? "bg-red-100 text-red-700"
                      : "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300"
                    : forceLight
                    ? "bg-amber-100 text-amber-800"
                    : "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300"
                }`}
              >
                {d.field}
              </span>
            </div>
            <div className="grid gap-1 sm:grid-cols-2 text-[11px]">
              <div>
                <span
                  className={
                    forceLight ? "text-gray-500" : "text-muted-foreground"
                  }
                >
                  Requested:{" "}
                </span>
                <span className="font-medium">{d.requested}</span>
              </div>
              <div>
                <span
                  className={
                    forceLight ? "text-gray-500" : "text-muted-foreground"
                  }
                >
                  Found in PDF:{" "}
                </span>
                <span
                  className={
                    forceLight
                      ? "font-medium text-red-700"
                      : "font-medium text-red-700 dark:text-red-400"
                  }
                >
                  {d.foundInPdf}
                </span>
              </div>
            </div>
          </div>
        ))}
      </div>

      {!compact && specCheck.missingFromPdf.length > 0 && (
        <div
          className={`rounded border px-2.5 py-2 text-[11px] ${
            forceLight
              ? "border-amber-200/80 bg-white/70 text-gray-700"
              : "border-border bg-background/60 text-muted-foreground"
          }`}
        >
          <p className="font-medium mb-1">Also not mentioned in PDF:</p>
          <ul className="space-y-0.5 pl-4 list-disc">
            {specCheck.missingFromPdf.map((m, i) => (
              <li key={i}>
                <span className="font-medium">{m.item}</span> — {m.field}:{" "}
                {m.requested}
              </li>
            ))}
          </ul>
        </div>
      )}

      {specCheck.acknowledgedBySupplier && !requireAcknowledge && (
        <p
          className={`text-[11px] italic ${
            forceLight
              ? "text-amber-800"
              : "text-amber-800 dark:text-amber-300"
          }`}
        >
          Supplier acknowledged these warnings before submitting.
        </p>
      )}

      {requireAcknowledge && onAcknowledgeChange && (
        <label
          className={`flex items-start gap-2 pt-1.5 border-t cursor-pointer select-none ${
            forceLight
              ? "border-amber-200 text-amber-950"
              : "border-amber-200 dark:border-amber-800"
          }`}
        >
          <input
            type="checkbox"
            checked={acknowledged}
            onChange={(e) => onAcknowledgeChange(e.target.checked)}
            className="mt-0.5 size-4 rounded border-amber-400 text-emerald-600 focus:ring-emerald-500"
          />
          <span className="font-medium leading-snug">
            I have reviewed the specification discrepancies above and confirm my
            quotation is intentional (or I have explained any changes in Notes).
          </span>
        </label>
      )}
    </div>
  );
}
