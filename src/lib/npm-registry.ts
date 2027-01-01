/**
 * SSRF-safe npm registry client.
 *
 * Security model:
 * - URLs are CONSTRUCTED from validated package names — the client never
 *   accepts a URL as input. The only allowed host is registry.npmjs.org
 *   (jsdelivr/unpkg and every other host are rejected, including when a
 *   registry manifest tries to redirect the tarball elsewhere).
 * - 15s timeout on every request, 20MB download cap, streaming gzip inflation
 *   with a decompressed-size cap (gzip-bomb protection), per-file and total
 *   extraction caps, and a path-sanitizing tar parser (see tar.ts).
 * - Nothing from the tarball is ever executed or written to disk. Lifecycle
 *   scripts (preinstall/postinstall) live in package.json text and are never
 *   run — npm install is never invoked at all.
 */
import { gunziplessInflate } from "./inflate";
import { parseTar, TarLimitError, type TarEntry } from "./tar";
import { pickVersion } from "./semver";

export const REGISTRY_HOST = "registry.npmjs.org";

export const DEFAULT_TIMEOUT_MS = 15_000;
export const MAX_TARBALL_BYTES = 20 * 1024 * 1024; // 20 MB compressed
export const MAX_DECOMPRESSED_BYTES = 80 * 1024 * 1024; // gzip-bomb guard
export const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024; // per-file extraction cap
export const MAX_EXTRACTED_TEXT_BYTES = 25 * 1024 * 1024; // total text cap

export class RegistryError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "RegistryError";
    if (status !== undefined) this.status = status;
  }
}

export interface RegistryFetchLike {
  (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }): Promise<Response>;
}

export interface RegistryClientOptions {
  /** Injectable fetch for tests (offline fixtures). */
  fetchImpl?: RegistryFetchLike;
  /** Injectable host override is NOT supported — the allowlist is hardcoded. */
  timeoutMs?: number;
  maxTarballBytes?: number;
  maxDecompressedBytes?: number;
}

export interface ResolvedPackage {
  name: string;
  requestedVersion?: string;
  resolvedVersion: string;
  tarballUrl: string;
}

export interface ExtractedPackage {
  /** package-root-relative path -> UTF-8 text, text files only, size-capped. */
  files: Record<string, string>;
  packageJson: Record<string, unknown>;
  /** Sizes of every file in the tarball (bytes), any type. */
  fileSizes: Record<string, number>;
  fileCount: number;
  unpackedBytes: number;
  resolvedVersion: string;
  /** Files skipped for being too large or non-text, with reasons. */
  skipped: { path: string; reason: string }[];
  /** Sanitized-away hostile entries (zip-slip attempts etc). */
  rejected: { path: string; reason: string }[];
  tarballBytes: number;
}

const IS_TEXT_EXT = new Set([
  ".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".mts", ".cts", ".json",
]);

function assertRegistryUrl(url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new RegistryError(`invalid registry URL constructed`);
  }
  if (parsed.protocol !== "https:") {
    throw new RegistryError(`registry URL must be https (got ${parsed.protocol})`);
  }
  if (parsed.hostname !== REGISTRY_HOST) {
    // This should be unreachable: we construct every URL ourselves. Kept as a
    // hard backstop against manifest-controlled tarball URLs.
    throw new RegistryError(
      `blocked non-allowlisted host '${parsed.hostname}' (only ${REGISTRY_HOST} is allowed)`,
    );
  }
  return parsed;
}

export class NpmRegistryClient {
  private readonly fetchImpl: RegistryFetchLike;
  private readonly timeoutMs: number;
  private readonly maxTarballBytes: number;
  private readonly maxDecompressedBytes: number;

  constructor(options: RegistryClientOptions = {}) {
    // Default: global fetch. Injectable ONLY for offline tests.
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxTarballBytes = options.maxTarballBytes ?? MAX_TARBALL_BYTES;
    this.maxDecompressedBytes = options.maxDecompressedBytes ?? MAX_DECOMPRESSED_BYTES;
  }

  private async fetchJson<T>(path: string): Promise<T> {
    const url = assertRegistryUrl(`https://${REGISTRY_HOST}${path}`).toString();
    const response = await this.fetchImpl(url, {
      signal: AbortSignal.timeout(this.timeoutMs),
      headers: { accept: "application/vnd.npm.install-v1+json" },
    });
    if (!response.ok) {
      throw new RegistryError(
        `registry request failed for ${path} (HTTP ${response.status})`,
        response.status,
      );
    }
    try {
      return (await response.json()) as T;
    } catch {
      throw new RegistryError(`registry returned malformed JSON for ${path}`);
    }
  }

  /** Resolve a validated package name + optional range to a concrete version + tarball URL. */
  async resolvePackage(name: string, versionRange?: string): Promise<ResolvedPackage> {
    if (versionRange) {
      // The registry endpoint resolves exact versions and dist-tags
      // ("1.4.2", "latest") but not semver ranges ("^1.2.3") — those 404.
      const encodedRange = encodeURIComponent(versionRange);
      try {
        const manifest = await this.fetchJson<RegistryManifest>(
          `/${encodePackageName(name)}/${encodedRange}`,
        );
        return this.toResolved(name, versionRange, manifest);
      } catch (error) {
        if (error instanceof RegistryError && error.status === 404) {
          const doc = await this.fetchJson<Packument>(`/${encodePackageName(name)}`);
          const fromTag = doc["dist-tags"]?.[versionRange];
          const tagManifest = fromTag ? doc.versions?.[fromTag] : undefined;
          if (tagManifest) return this.toResolved(name, versionRange, tagManifest);
          // Local semver-range resolution (no npm install, so no arborist).
          const picked = pickVersion(Object.keys(doc.versions ?? {}), versionRange);
          const rangeManifest = picked ? doc.versions?.[picked] : undefined;
          if (rangeManifest) return this.toResolved(name, versionRange, rangeManifest);
          throw new RegistryError(
            `no version of '${name}' matches '${versionRange}'`,
            404,
          );
        }
        throw error;
      }
    }
    // No range: latest.
    const doc = await this.fetchJson<Packument>(`/${encodePackageName(name)}`);
    const latest = doc["dist-tags"]?.latest;
    const manifest = latest ? doc.versions?.[latest] : undefined;
    if (!manifest) {
      throw new RegistryError(`package '${name}' has no versions published`, 404);
    }
    return this.toResolved(name, undefined, manifest);
  }

  private toResolved(
    name: string,
    requestedVersion: string | undefined,
    manifest: RegistryManifest,
  ): ResolvedPackage {
    const tarballUrl = manifest.dist?.tarball;
    if (typeof tarballUrl !== "string" || tarballUrl === "") {
      throw new RegistryError(`manifest for ${name}@${manifest.version} has no tarball URL`);
    }
    // Hard allowlist check on the manifest-provided tarball URL.
    assertRegistryUrl(tarballUrl);
    return {
      name,
      requestedVersion,
      resolvedVersion: String(manifest.version ?? "unknown"),
      tarballUrl,
    };
  }

  /** Download a tarball from the allowlisted host with a hard byte cap. */
  async downloadTarball(tarballUrl: string): Promise<{ bytes: Uint8Array; byteLength: number }> {
    const url = assertRegistryUrl(tarballUrl).toString();
    const response = await this.fetchImpl(url, {
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!response.ok) {
      throw new RegistryError(`tarball download failed (HTTP ${response.status})`, response.status);
    }
    const declared = response.headers.get("content-length");
    if (declared && Number(declared) > this.maxTarballBytes) {
      throw new TarLimitError(
        `tarball larger than ${this.maxTarballBytes} byte cap (content-length ${declared})`,
      );
    }
    if (!response.body) {
      const buffer = new Uint8Array(await response.arrayBuffer());
      if (buffer.byteLength > this.maxTarballBytes) {
        throw new TarLimitError(`tarball larger than ${this.maxTarballBytes} byte cap`);
      }
      return { bytes: buffer, byteLength: buffer.byteLength };
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > this.maxTarballBytes) {
          await reader.cancel().catch(() => {});
          throw new TarLimitError(
            `tarball exceeded ${this.maxTarballBytes} byte cap mid-download`,
          );
        }
        chunks.push(value);
      }
    }
    const merged = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) {
      merged.set(chunk, at);
      at += chunk.byteLength;
    }
    return { bytes: merged, byteLength: total };
  }

  /**
   * resolvePackage + download + safe extraction. Returns text files keyed by
   * package-root-relative paths. Never executes anything.
   */
  async downloadAndExtract(name: string, versionRange?: string): Promise<ExtractedPackage> {
    const resolved = await this.resolvePackage(name, versionRange);
    const { bytes } = await this.downloadTarball(resolved.tarballUrl);
    const extracted = await extractTarball(bytes, {
      maxDecompressedBytes: this.maxDecompressedBytes,
    });
    return { ...extracted, resolvedVersion: resolved.resolvedVersion };
  }
}

export function encodePackageName(name: string): string {
  // registry path convention: scoped names encode "/" as %2f, "@" stays.
  return name.replace("/", "%2f");
}

export interface ExtractOptions {
  maxDecompressedBytes?: number;
}

/** Inflate (size-capped) + tar-parse + collect text files from a .tgz payload. */
export async function extractTarball(
  tgzBytes: Uint8Array,
  options: ExtractOptions = {},
): Promise<Omit<ExtractedPackage, "resolvedVersion">> {
  const tar = await gunziplessInflate(
    tgzBytes,
    options.maxDecompressedBytes ?? MAX_DECOMPRESSED_BYTES,
  );
  const { entries, rejected } = parseTar(tar, {
    maxTotalBytes: options.maxDecompressedBytes ?? MAX_DECOMPRESSED_BYTES,
  });

  // npm tarballs wrap everything in a single root dir ("package/" or
  // "<name>-<version>/"). Strip it when uniform so paths are package-root relative.
  const rootDir = commonRootDir(entries);
  const strip = (p: string) => (rootDir ? p.slice(rootDir.length + 1) : p);

  const fileSizes: Record<string, number> = {};
  const files: Record<string, string> = {};
  const skipped: { path: string; reason: string }[] = [];
  let fileCount = 0;
  let unpackedBytes = 0;
  let textBudget = MAX_EXTRACTED_TEXT_BYTES;

  const decoder = new TextDecoder("utf-8", { fatal: false });
  for (const entry of entries) {
    if (entry.type === "dir") continue;
    const rel = strip(entry.path);
    if (rel === "") continue;
    if (entry.type !== "file") {
      // symlinks/hardlinks are recorded but never followed.
      skipped.push({ path: rel, reason: `${entry.type} entry skipped (never followed)` });
      continue;
    }
    fileCount++;
    unpackedBytes += entry.size;
    fileSizes[rel] = entry.size;

    if (!hasTextExtension(rel)) {
      skipped.push({ path: rel, reason: "non-text file (not needed for analysis)" });
      continue;
    }
    if (entry.size > MAX_TEXT_FILE_BYTES) {
      skipped.push({ path: rel, reason: `file larger than ${MAX_TEXT_FILE_BYTES} byte per-file cap` });
      continue;
    }
    if (entry.size > textBudget) {
      skipped.push({ path: rel, reason: "extraction text budget exhausted" });
      continue;
    }
    if (entry.data === null) {
      skipped.push({ path: rel, reason: "missing payload" });
      continue;
    }
    textBudget -= entry.size;
    files[rel] = decoder.decode(entry.data);
  }

  const packageJsonEntry = files["package.json"];
  if (!packageJsonEntry) {
    throw new RegistryError("tarball has no package.json at package root");
  }
  let packageJson: Record<string, unknown>;
  try {
    packageJson = JSON.parse(packageJsonEntry) as Record<string, unknown>;
  } catch {
    throw new RegistryError("package.json in tarball is not valid JSON");
  }

  return {
    files,
    packageJson,
    fileSizes,
    fileCount,
    unpackedBytes,
    skipped,
    rejected,
    tarballBytes: tgzBytes.byteLength,
  };
}

function hasTextExtension(path: string): boolean {
  const dot = path.lastIndexOf(".");
  if (dot === -1) return false;
  return IS_TEXT_EXT.has(path.slice(dot).toLowerCase());
}

function commonRootDir(entries: TarEntry[]): string | null {
  const roots = new Set<string>();
  let sawNestedEntry = false;
  for (const entry of entries) {
    const slash = entry.path.indexOf("/");
    if (slash !== -1) {
      sawNestedEntry = true;
      roots.add(entry.path.slice(0, slash));
      if (roots.size > 1) return null; // entries at multiple roots: no wrapper
      continue;
    }
    // Entries at the archive root are only compatible with a wrapper if they
    // ARE the wrapper directory itself (e.g. a "package/" dir entry).
    if (entry.type !== "dir") return null;
    roots.add(entry.path);
    if (roots.size > 1) return null;
  }
  if (!sawNestedEntry || roots.size !== 1) return null;
  return roots.values().next().value ?? null;
}

// --- registry wire types (subset) ---

export interface RegistryManifest {
  name?: string;
  version?: string;
  dist?: { tarball?: string; shasum?: string };
  dependencies?: Record<string, string>;
}

export interface Packument {
  "dist-tags"?: Record<string, string>;
  versions?: Record<string, RegistryManifest>;
}
