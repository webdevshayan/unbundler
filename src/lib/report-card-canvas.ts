/**
 * PNG report-card export via manual Canvas2D drawing (no html-to-canvas
 * dependency). Renders a designed 1200x630 card: package name, size stat
 * rail, top costs, timestamp, unbundler branding.
 */
import type { ReportJson } from "./report-types";

const PAPER = "#FAF7F2";
const INK = "#1C1917";
const MUTED = "#6B6259";
const ACCENT = "#F59E0B";
const ROSE = "#9F4A5E";
const LINE = "#E4DDD2";

const SERIF = "Georgia, 'Times New Roman', serif";
const MONO = "'SFMono-Regular', ui-monospace, Menlo, Consolas, monospace";

function fmt(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function drawReportCard(report: ReportJson): HTMLCanvasElement {
  const width = 1200;
  const height = 630;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas 2d context unavailable");
  ctx.textBaseline = "alphabetic";

  // paper
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, width, height);

  // amber accent spine
  ctx.fillStyle = ACCENT;
  ctx.fillRect(0, 0, 14, height);

  // micro label
  ctx.fillStyle = ROSE;
  ctx.font = `600 15px ${MONO}`;
  ctx.fillText("UNBUNDLER — NPM PACKAGE WEIGHT, MEASURED", 64, 72);

  // package name (poster serif)
  ctx.fillStyle = INK;
  ctx.font = `700 74px ${SERIF}`;
  const name = `${report.package.name}@${report.package.resolvedVersion}`;
  ctx.fillText(ctx.measureText(name).width > width - 128 ? report.package.name : name, 60, 156);

  // stat rail
  const stats = [
    { label: "FULL BUNDLE (MIN)", value: fmt(report.sizes.fullBundleBytes) },
    { label: "GZIPPED", value: fmt(report.sizes.fullBundleGzipBytes) },
    { label: "UNPACKED", value: fmt(report.sizes.unpackedBytes) },
    { label: "FILES", value: String(report.sizes.fileCount) },
  ];
  const railY = 210;
  const railWidth = (width - 128 - 3 * 24) / 4;
  stats.forEach((stat, index) => {
    const x = 64 + index * (railWidth + 24);
    ctx.strokeStyle = LINE;
    ctx.lineWidth = 1.5;
    roundRect(ctx, x, railY, railWidth, 118, 16);
    ctx.stroke();
    ctx.fillStyle = INK;
    ctx.font = `700 40px ${SERIF}`;
    ctx.fillText(stat.value, x + 22, railY + 62);
    ctx.fillStyle = MUTED;
    ctx.font = `600 12px ${MONO}`;
    ctx.fillText(stat.label, x + 22, railY + 92);
  });

  // top costs
  const costs = report.ranking.filter((item) => item.status === "measured").slice(0, 4);
  ctx.fillStyle = ROSE;
  ctx.font = `600 14px ${MONO}`;
  ctx.fillText("WHAT COSTS YOU MILLISECONDS (IMPORT → GZIPPED)", 64, 396);
  ctx.font = `400 19px ${MONO}`;
  costs.forEach((item, index) => {
    const y = 432 + index * 34;
    ctx.fillStyle = INK;
    const label = item.label.length > 58 ? `${item.label.slice(0, 55)}…` : item.label;
    ctx.fillText(label, 64, y);
    ctx.fillStyle = ROSE;
    const value = `${fmt(item.gzipBytes)} gz · ~${item.estDownloadMs} ms @1Mbps`;
    ctx.fillText(value, 820, y);
  });

  // footer
  ctx.strokeStyle = LINE;
  ctx.beginPath();
  ctx.moveTo(64, 584);
  ctx.lineTo(width - 64, 584);
  ctx.stroke();
  ctx.fillStyle = MUTED;
  ctx.font = `400 14px ${MONO}`;
  ctx.fillText(new Date(report.meta.analyzedAt).toISOString(), 64, 606);
  ctx.fillStyle = INK;
  ctx.font = `700 18px ${MONO}`;
  ctx.textAlign = "right";
  ctx.fillText("unbundler ●", width - 64, 606);
  ctx.textAlign = "left";

  return canvas;
}

export function downloadReportPng(report: ReportJson): void {
  const canvas = drawReportCard(report);
  canvas.toBlob((blob) => {
    if (!blob) throw new Error("PNG encoding failed");
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${report.package.name}-weight-report.png`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  }, "image/png");
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
