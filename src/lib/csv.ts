/** Client-side CSV export from a report (no server round-trip). */
import type { ReportJson } from "./report-types";

function csvCell(value: string | number): string {
  const text = String(value);
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function reportToCsv(report: ReportJson): string {
  const lines: string[] = [];
  lines.push(`# unbundler report for ${report.package.name}@${report.package.resolvedVersion}`);
  lines.push(`# analyzed ${report.meta.analyzedAt} — engine esbuild ${report.meta.engineVersion}`);
  lines.push(
    [
      "kind",
      "label",
      "status",
      "bytes",
      "gzip_bytes",
      "savings_bytes",
      "savings_gzip_bytes",
      "est_download_ms_1mbps",
      "measured",
    ].join(","),
  );
  lines.push(
    [
      "full-bundle",
      csvCell(`import everything from '${report.package.name}'`),
      "measured",
      report.sizes.fullBundleBytes,
      report.sizes.fullBundleGzipBytes,
      0,
      0,
      0,
      "true",
    ].join(","),
  );
  for (const item of report.ranking) {
    lines.push(
      [
        item.kind,
        csvCell(item.label),
        item.status,
        item.bytes,
        item.gzipBytes,
        item.savingsBytes,
        item.savingsGzipBytes,
        item.estDownloadMs,
        String(item.measured),
      ].join(","),
    );
  }
  lines.push("");
  lines.push("# simulator items (additive contributions over the empty base)");
  lines.push(["id", "label", "kind", "contribution_bytes", "contribution_gzip_bytes", "measured"].join(","));
  for (const item of report.simulator) {
    lines.push(
      [
        item.id,
        csvCell(item.label),
        item.kind,
        item.contributionBytes,
        item.contributionGzipBytes,
        String(item.measured),
      ].join(","),
    );
  }
  return lines.join("\n") + "\n";
}

export function downloadTextFile(filename: string, text: string, mime = "text/csv"): void {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
