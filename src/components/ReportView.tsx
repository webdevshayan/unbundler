"use client";

import { useMemo, useState } from "react";
import Treemap from "./Treemap";
import {
  computeTotals,
  defaultSelection,
} from "@/lib/simulator-math";
import { downloadReportPng } from "@/lib/report-card-canvas";
import { downloadTextFile, reportToCsv } from "@/lib/csv";
import { formatBytes, type ReportJson } from "@/lib/report-types";

interface Props {
  slug: string;
  report: ReportJson;
}

export default function ReportView({ slug, report }: Props) {
  const [selected, setSelected] = useState<Set<string>>(() => defaultSelection(report));
  const [copyState, setCopyState] = useState<"idle" | "copied" | "error">("idle");

  const totals = useMemo(() => computeTotals(report, selected), [report, selected]);

  const toggle = (id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const shareUrl = typeof window === "undefined" ? `/a/${slug}` : `${window.location.origin}/a/${slug}`;

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopyState("copied");
    } catch {
      // Clipboard API can be blocked; fall back to the share sheet or manual copy.
      try {
        if (navigator.share) {
          await navigator.share({ url: shareUrl, title: `${report.package.name} weight report` });
          setCopyState("copied");
          return;
        }
      } catch {
        /* user cancelled or unsupported */
      }
      setCopyState("error");
    }
    setTimeout(() => setCopyState("idle"), 2500);
  }

  const statRail = [
    { label: "Full bundle (min)", value: formatBytes(report.sizes.fullBundleBytes) },
    { label: "Gzipped", value: formatBytes(report.sizes.fullBundleGzipBytes) },
    { label: "Unpacked tarball", value: formatBytes(report.sizes.unpackedBytes) },
    { label: "Files", value: String(report.sizes.fileCount) },
    {
      label: "Download @1Mbps",
      value: `${Math.round((report.sizes.fullBundleGzipBytes / 125) * 10) / 10} ms`,
    },
  ];

  return (
    <div className="flex flex-col gap-10">
      {/* header */}
      <section>
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h1 className="display text-4xl font-bold sm:text-5xl">
            {report.package.name}
            <span className="text-rose"> @{report.package.resolvedVersion}</span>
          </h1>
          <span className="micro text-muted">
            {report.package.requestedVersion
              ? `requested ${report.package.requestedVersion} · `
              : ""}
            analyzed {report.meta.analyzedAt.slice(0, 10)} · {report.meta.engine}{" "}
            {report.meta.engineVersion}
          </span>
        </div>
        <p className="micro mt-2 text-muted">
          Entry: {report.sizes.entryPoint} · format: {report.sizes.packageFormat} · measured with real
          bundles, never executed
        </p>

        <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-5">
          {statRail.map((stat) => (
            <div key={stat.label} className="card-surface px-4 py-3">
              <p className="display text-xl font-bold">{stat.value}</p>
              <p className="micro mt-1 text-muted">{stat.label}</p>
            </div>
          ))}
        </div>
      </section>

      {/* actions */}
      <section className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => downloadReportPng(report)}
          className="micro rounded-full bg-accent px-5 py-2.5 text-on-accent transition-opacity hover:opacity-90"
        >
          Download report card (PNG)
        </button>
        <button
          type="button"
          onClick={() =>
            downloadTextFile(`${report.package.name}-weight-report.csv`, reportToCsv(report))
          }
          className="micro rounded-full border border-line px-5 py-2.5 text-ink transition-colors hover:border-accent"
        >
          Export CSV
        </button>
        <button
          type="button"
          onClick={copyLink}
          className="micro rounded-full border border-line px-5 py-2.5 text-ink transition-colors hover:border-accent"
        >
          {copyState === "copied" ? "Link copied" : copyState === "error" ? "Copy failed" : "Copy share link"}
        </button>
        {copyState === "error" && (
          <span className="micro self-center text-muted">{shareUrl}</span>
        )}
      </section>

      {/* treemap */}
      <section className="card-surface p-6">
        <p className="micro text-rose">Module weights — inside the main bundle</p>
        <p className="mt-1 text-xs text-muted">
          Rectangles scale with pre-minification source bytes from the esbuild metafile.
        </p>
        <div className="mt-4">
          <Treemap root={report.treemap} />
        </div>
      </section>

      {/* ranking */}
      <section className="card-surface p-6">
        <p className="micro text-rose">What costs you milliseconds</p>
        <p className="mt-1 text-xs text-muted">
          Each row is a real bundle of exactly that import, minified and gzipped. Δ shows what
          you avoid by importing less than everything.
        </p>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-left">
            <thead>
              <tr className="border-b border-line">
                <th className="micro pb-2 pr-4 text-muted">Import</th>
                <th className="micro pb-2 pr-4 text-muted">Min</th>
                <th className="micro pb-2 pr-4 text-muted">Gzip</th>
                <th className="micro pb-2 pr-4 text-muted">Δ vs full</th>
                <th className="micro pb-2 text-muted">Est @1Mbps</th>
              </tr>
            </thead>
            <tbody>
              {report.ranking.map((item) => (
                <tr key={item.id} className="border-b border-line/60 last:border-0">
                  <td className="py-2.5 pr-4 text-xs">
                    <span className="break-all">{item.label}</span>
                    {item.status === "unmeasurable" && (
                      <span className="micro ml-2 text-rose">unmeasurable</span>
                    )}
                    {item.note && <span className="block text-[10px] text-muted">{item.note}</span>}
                  </td>
                  <td className="py-2.5 pr-4 text-xs font-bold">{formatBytes(item.bytes)}</td>
                  <td className="py-2.5 pr-4 text-xs">{formatBytes(item.gzipBytes)}</td>
                  <td className="py-2.5 pr-4 text-xs text-rose">
                    {item.savingsBytes > 0 ? `−${formatBytes(item.savingsBytes)}` : "—"}
                  </td>
                  <td className="py-2.5 text-xs text-muted">
                    {item.status === "measured" ? `${item.estDownloadMs} ms` : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {report.sizes.externalDependencies.length > 0 && (
          <p className="mt-3 text-[11px] text-muted">
            Stays external (not counted): {report.sizes.externalDependencies.join(", ")}
          </p>
        )}
      </section>

      {/* simulator */}
      <section className="card-surface p-6">
        <p className="micro text-rose">Tree-shake simulator</p>
        <p className="mt-1 text-xs text-muted">
          Toggle the imports you actually use. Totals are computed client-side from measured
          per-import sizes — additive, so treat them as an upper bound.
        </p>

        <div className="mt-4 flex flex-col gap-2">
          {report.simulator.map((item) => (
            <label
              key={item.id}
              className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-line px-4 py-2.5 transition-colors hover:border-accent"
            >
              <span className="flex items-center gap-3">
                <input
                  type="checkbox"
                  checked={selected.has(item.id)}
                  onChange={() => toggle(item.id)}
                  className="h-4 w-4"
                />
                <span className="break-all text-xs">{item.label}</span>
              </span>
              <span className="micro shrink-0 text-muted">
                +{formatBytes(item.contributionBytes)} · {formatBytes(item.contributionGzipBytes)} gz
              </span>
            </label>
          ))}
        </div>

        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-accent px-4 py-3">
            <p className="display text-2xl font-bold text-accent">{formatBytes(totals.bytes)}</p>
            <p className="micro mt-1 text-muted">Your bundle (min)</p>
          </div>
          <div className="rounded-xl border border-accent px-4 py-3">
            <p className="display text-2xl font-bold text-accent">{formatBytes(totals.gzipBytes)}</p>
            <p className="micro mt-1 text-muted">Gzipped</p>
          </div>
          <div className="rounded-xl border border-line px-4 py-3">
            <p className="display text-2xl font-bold">−{formatBytes(totals.savedGzipBytes)}</p>
            <p className="micro mt-1 text-muted">Saved vs full (gz)</p>
          </div>
          <div className="rounded-xl border border-line px-4 py-3">
            <p className="display text-2xl font-bold">{totals.estDownloadMs} ms</p>
            <p className="micro mt-1 text-muted">Download @1Mbps</p>
          </div>
        </div>
        <p className="mt-3 text-[11px] text-muted">
          All off = {formatBytes(report.sizes.baseBytes)} — the empty-bundle floor. Selected{" "}
          {totals.selectedCount}/{report.simulator.length} imports.
        </p>
      </section>

      {/* honesty footer */}
      <section className="card-surface p-6">
        <p className="micro text-rose">Methodology & honesty notes</p>
        <ul className="mt-3 flex flex-col gap-2">
          {report.meta.notes.map((note) => (
            <li key={note} className="text-xs leading-5 text-muted">
              • {note}
            </li>
          ))}
        </ul>
        {report.meta.skippedFiles.length > 0 && (
          <p className="mt-3 text-[11px] text-muted">
            {report.meta.skippedFiles.length} file(s) skipped (size caps, non-text) — e.g.{" "}
            {report.meta.skippedFiles.slice(0, 5).map((f) => f.path).join(", ")}
          </p>
        )}
        {report.meta.rejectedEntries.length > 0 && (
          <p className="mt-3 text-[11px] text-rose">
            {report.meta.rejectedEntries.length} archive entry(ies) rejected by path sanitization.
          </p>
        )}
      </section>
    </div>
  );
}
