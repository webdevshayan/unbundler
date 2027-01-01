/**
 * Minimal, dependency-free tar parser with strict path sanitization.
 *
 * npm tarballs are .tgz (gzip + tar). The gzip layer is handled by the registry
 * client (streaming, size-capped); this module parses the tar archive itself.
 *
 * Security model: entries are read into memory only — nothing is ever written
 * to disk. Even so, every path is sanitized (absolute paths, `..` segments,
 * Windows drive prefixes and NUL bytes are rejected) and symlink/hardlink
 * entries are never treated as regular files. This is zip-slip protection in
 * depth: a hostile archive can at worst cause a clean rejection.
 */

export const TAR_BLOCK = 512;

export type TarEntryType = "file" | "dir" | "symlink" | "hardlink" | "other";

export interface TarEntry {
  path: string;
  type: TarEntryType;
  size: number;
  /** File contents (only for type "file"). */
  data: Uint8Array | null;
  /** Link target for symlink/hardlink entries (never followed). */
  linkname?: string;
}

export interface TarRejection {
  path: string;
  reason: string;
}

export interface TarParseOptions {
  /** Reject the whole archive past this many entries (default 20_000). */
  maxEntries?: number;
  /** Reject the whole archive past this many cumulative content bytes (default 80 MB). */
  maxTotalBytes?: number;
}

export class TarLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TarLimitError";
  }
}

function readString(block: Uint8Array, offset: number, length: number): string {
  let end = offset;
  const limit = offset + length;
  while (end < limit && block[end] !== 0) end++;
  return new TextDecoder("utf-8", { fatal: false }).decode(
    block.subarray(offset, end),
  );
}

function readOctal(block: Uint8Array, offset: number, length: number): number {
  const raw = readString(block, offset, length).trim();
  if (raw === "") return 0;
  if (!/^[0-7]+$/.test(raw)) {
    throw new TarLimitError(`malformed tar header (non-octal size field)`);
  }
  return parseInt(raw, 8);
}

/** GNU base-256 (binary) numeric field: high bit of first byte set. */
function readBase256(block: Uint8Array, offset: number, length: number): number {
  let value = 0;
  for (let i = 1; i < length; i++) {
    const byte = block[offset + i];
    if (byte === undefined) break;
    value = value * 256 + byte;
    if (value > Number.MAX_SAFE_INTEGER) {
      throw new TarLimitError("tar size field exceeds safe integer range");
    }
  }
  return value;
}

function isZeroBlock(block: Uint8Array): boolean {
  for (let i = 0; i < block.length; i++) {
    if (block[i] !== 0) return false;
  }
  return true;
}

/** Decode a pax extended-header payload ("len key=value\n" records). */
function parsePax(data: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  const text = new TextDecoder("utf-8", { fatal: false }).decode(data);
  let i = 0;
  while (i < text.length) {
    const space = text.indexOf(" ", i);
    if (space === -1) break;
    const len = parseInt(text.slice(i, space), 10);
    if (!Number.isFinite(len) || len <= 0 || i + len > text.length) break;
    const record = text.slice(space + 1, i + len);
    const eq = record.indexOf("=");
    if (eq !== -1) {
      out[record.slice(0, eq)] = record.slice(eq + 1).replace(/\n$/, "");
    }
    i += len;
  }
  return out;
}

/**
 * Sanitize a tar member path. Throws on traversal attempts.
 * Returns the path without a leading "./" and without a trailing "/".
 */
export function sanitizeTarPath(rawPath: string): string {
  let path = rawPath;
  // Strip exactly one leading "./" (tar sometimes stores "package/./file").
  while (path.startsWith("./")) path = path.slice(2);
  path = path.replace(/\/+$/, "");
  if (path === "") throw new Error("tar entry has an empty path");
  if (path.startsWith("/")) throw new Error(`absolute path rejected: ${rawPath}`);
  if (/^[A-Za-z]:/.test(path)) throw new Error(`windows absolute path rejected: ${rawPath}`);
  if (path.includes("\0")) throw new Error(`NUL byte in path rejected: ${rawPath}`);
  const segments = path.split("/");
  for (const segment of segments) {
    if (segment === "..") throw new Error(`parent traversal rejected: ${rawPath}`);
    if (segment === "." || segment === "") {
      throw new Error(`malformed path segment rejected: ${rawPath}`);
    }
  }
  return segments.join("/");
}

/**
 * Parse a (already gunzipped) tar archive into entries.
 * Unknown/unsupported entry types are skipped, never executed or written.
 */
export function parseTar(
  archive: Uint8Array,
  options: TarParseOptions = {},
): { entries: TarEntry[]; rejected: TarRejection[] } {
  const maxEntries = options.maxEntries ?? 20_000;
  const maxTotalBytes = options.maxTotalBytes ?? 80 * 1024 * 1024;

  const entries: TarEntry[] = [];
  const rejected: TarRejection[] = [];
  let offset = 0;
  let totalBytes = 0;
  let consecutiveZeroBlocks = 0;
  // pax "path" or GNU long-name override for the NEXT real entry.
  let pendingPathOverride: string | null = null;
  let entryCount = 0;

  while (offset + TAR_BLOCK <= archive.length) {
    const header = archive.subarray(offset, offset + TAR_BLOCK);
    offset += TAR_BLOCK;

    if (isZeroBlock(header)) {
      consecutiveZeroBlocks++;
      if (consecutiveZeroBlocks >= 2) break;
      continue;
    }
    consecutiveZeroBlocks = 0;

    let size = 0;
    let typeflag = String.fromCharCode(header[156] ?? 0);
    try {
      const rawSize = readString(header, 124, 12).trim();
      if ((header[124] ?? 0) & 0x80) {
        size = readBase256(header, 124, 12);
      } else if (rawSize === "") {
        size = 0;
      } else {
        size = readOctal(header, 124, 12);
      }
    } catch (error) {
      rejected.push({
        path: readString(header, 0, 100) || "(unnamed)",
        reason: error instanceof Error ? error.message : "bad header",
      });
      continue;
    }

    // Length of the payload including tar block padding.
    const paddedSize = Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;
    if (offset + paddedSize > archive.length) {
      rejected.push({
        path: readString(header, 0, 100) || "(unnamed)",
        reason: "truncated archive (payload runs past end)",
      });
      break;
    }
    const payload = archive.subarray(offset, offset + size);
    offset += paddedSize;

    // Metadata entries that only affect the next entry's name.
    if (typeflag === "x" || typeflag === "X") {
      const pax = parsePax(payload);
      if (typeof pax.path === "string") pendingPathOverride = pax.path;
      continue;
    }
    if (typeflag === "g") continue; // global pax header: ignore
    if (typeflag === "L") {
      // GNU long name (GNU tar multi-volume style)
      pendingPathOverride = new TextDecoder("utf-8", { fatal: false })
        .decode(payload)
        .replace(/\0+$/, "");
      continue;
    }
    if (typeflag === "K") continue; // GNU long linkname: not needed, ignore

    let name = readString(header, 0, 100);
    const magic = readString(header, 257, 6);
    if (magic.startsWith("ustar")) {
      const prefix = readString(header, 345, 155);
      if (prefix !== "") name = `${prefix}/${name}`;
    }
    if (pendingPathOverride !== null) {
      name = pendingPathOverride;
      pendingPathOverride = null;
    }

    entryCount++;
    if (entryCount > maxEntries) {
      throw new TarLimitError(`tar archive exceeds ${maxEntries} entries`);
    }

    let path: string;
    try {
      path = sanitizeTarPath(name);
    } catch (error) {
      rejected.push({
        path: name || "(unnamed)",
        reason: error instanceof Error ? error.message : "invalid path",
      });
      continue;
    }

    let type: TarEntryType;
    switch (typeflag) {
      case "0":
      case "\0":
      case "":
        type = "file";
        break;
      case "5":
        type = "dir";
        break;
      case "1":
        type = "hardlink";
        break;
      case "2":
        type = "symlink";
        break;
      default:
        type = "other";
    }

    if (type === "dir") {
      entries.push({ path, type, size: 0, data: null });
      continue;
    }
    if (type === "symlink" || type === "hardlink") {
      // Links are recorded but never followed and never read as content.
      entries.push({
        path,
        type,
        size: 0,
        data: null,
        linkname: readString(header, 157, 100),
      });
      continue;
    }
    if (type !== "file") continue; // other types: skip payload entirely

    totalBytes += size;
    if (totalBytes > maxTotalBytes) {
      throw new TarLimitError(
        `tar archive exceeds ${maxTotalBytes} bytes of file content`,
      );
    }
    entries.push({ path, type, size, data: payload });
  }

  return { entries, rejected };
}
