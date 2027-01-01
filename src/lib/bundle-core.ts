/**
 * bundle-core: the analysis engine.
 *
 * SECURITY MODEL — this module is the reason untrusted package code is safe:
 * - Package code is NEVER executed. No eval, no vm, no Function, no child
 *   processes, no npm install, no lifecycle scripts. The package's JS is fed
 *   to esbuild as TEXT to be parsed and bundled.
 * - esbuild itself parses/bundles in its own sandboxed worker process; it does
 *   not evaluate the input either.
 * - The only "file system" the bundle sees is an in-memory map of extracted
 *   tarball text (the VFS plugin below).
 * - Anything that is not a file inside the analyzed package (its runtime
 *   dependencies, node built-ins) is marked external: it stays as an import
 *   statement in the output and is never resolved or loaded.
 *
 * This module runs in two places with identical behavior:
 *   1. a worker thread (worker-dist/analyzer.worker.mjs, built from
 *      src/lib/analyzer-worker.ts by scripts/build-analyzer-worker.mjs)
 *   2. inline in the server process, as a fallback if the worker cannot spawn
 */
import { build, transform, version as esbuildVersion, type Plugin, type BuildOptions } from "esbuild";
import { gzipSync } from "node:zlib";
import path from "node:path";
import type { SizeInfo } from "./report-types";

export const VFS_NAMESPACE = "unbundler-vfs";

/** Upper bound on named exports individually measured (each is a real build). */
export const MAX_MEASURED_EXPORTS = 40;

export interface BundleCoreInput {
  pkgName: string;
  pkgJson: Record<string, unknown>;
  /** package-root-relative path -> text (from the extracted tarball) */
  files: Record<string, string>;
}

export interface ModuleWeight {
  path: string;
  bytes: number;
}

export interface ExportMeasurement {
  name: string;
  bytes: number;
  gzipBytes: number;
  status: "measured" | "unmeasurable";
  note?: string;
}

export interface BundleResult {
  entryPoint: string;
  packageFormat: "esm" | "cjs" | "unknown";
  full: SizeInfo;
  /** pre-minification source byte weights per module, from the metafile */
  modules: ModuleWeight[];
  namedExports: string[];
  exportsTruncated: boolean;
  patterns: {
    default: SizeInfo | null;
    namespace: SizeInfo | null;
    sideEffectOnly: SizeInfo | null;
  };
  exportBundles: ExportMeasurement[];
  base: SizeInfo;
  externalDependencies: string[];
  engineVersion: string;
}

// ---------------------------------------------------------------- resolution

function existsInVfs(files: Record<string, string>, p: string): boolean {
  return Object.prototype.hasOwnProperty.call(files, p);
}

function tryResolveFile(files: Record<string, string>, p: string): string | null {
  const candidates = [
    p,
    `${p}.js`, `${p}.mjs`, `${p}.cjs`, `${p}.jsx`, `${p}.ts`, `${p}.tsx`,
    `${p}.json`,
    `${p}/index.js`, `${p}/index.mjs`, `${p}/index.cjs`, `${p}/index.ts`,
  ];
  for (const candidate of candidates) {
    if (existsInVfs(files, candidate)) return candidate;
  }
  return null;
}

function normalizeTarget(target: string): string {
  return target.replace(/^\.\//, "");
}

function pickExportTarget(obj: unknown): string | null {
  if (typeof obj === "string") return normalizeTarget(obj);
  if (obj && typeof obj === "object" && !Array.isArray(obj)) {
    const record = obj as Record<string, unknown>;
    for (const key of ["import", "module", "browser", "default", "require"]) {
      const hit = pickExportTarget(record[key]);
      if (hit) return hit;
    }
  }
  return null;
}

/** Resolve a subpath ("", "./foo", "foo/bar") inside the package via pkg.json + VFS. */
export function resolvePackageSubpath(
  pkgJson: Record<string, unknown>,
  files: Record<string, string>,
  subpath: string,
): string | null {
  const clean = subpath.replace(/^\.\//, "").replace(/\/+$/, "");
  if (clean === "") {
    const candidates: string[] = [];
    const exportsField = pkgJson["exports"];
    if (typeof exportsField === "string") {
      candidates.push(normalizeTarget(exportsField));
    } else if (exportsField && typeof exportsField === "object") {
      const dot = (exportsField as Record<string, unknown>)["."] ?? exportsField;
      const target = pickExportTarget(dot);
      if (target) candidates.push(target);
    }
    for (const key of ["module", "main"]) {
      const value = pkgJson[key];
      if (typeof value === "string" && value !== "") candidates.push(normalizeTarget(value));
    }
    candidates.push("index.js", "index.mjs", "index.cjs", "index.ts");
    for (const candidate of candidates) {
      const resolved = tryResolveFile(files, candidate);
      if (resolved) return resolved;
    }
    return null;
  }
  // Explicit subpath: honor exports map keys when they match, else plain VFS.
  const exportsField = pkgJson["exports"];
  if (exportsField && typeof exportsField === "object" && !Array.isArray(exportsField)) {
    const map = exportsField as Record<string, unknown>;
    const key = `./${clean}`;
    if (Object.prototype.hasOwnProperty.call(map, key)) {
      const target = pickExportTarget(map[key]);
      if (target) {
        const resolved = tryResolveFile(files, target);
        if (resolved) return resolved;
      }
    }
  }
  return tryResolveFile(files, clean);
}

function resolveRelative(
  importer: string,
  spec: string,
  files: Record<string, string>,
): string | null {
  const base = importer ? path.posix.dirname(importer) : ".";
  const joined = path.posix.normalize(path.posix.join(base, spec));
  return tryResolveFile(files, joined);
}

function loaderFor(p: string): "js" | "jsx" | "ts" | "tsx" | "json" {
  const ext = path.extname(p).toLowerCase();
  switch (ext) {
    case ".ts": case ".mts": case ".cts": return "ts";
    case ".tsx": return "tsx";
    case ".jsx": return "jsx";
    case ".json": return "json";
    default: return "js";
  }
}

// ------------------------------------------------------------------- plugin

function unbundlerVfsPlugin(
  pkgName: string,
  pkgJson: Record<string, unknown>,
  files: Record<string, string>,
  externals: Set<string>,
): Plugin {
  return {
    name: "unbundler-vfs",
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => {
        if (args.path === pkgName || args.path.startsWith(`${pkgName}/`)) {
          const sub = args.path === pkgName ? "" : args.path.slice(pkgName.length + 1);
          const resolved = resolvePackageSubpath(pkgJson, files, sub);
          if (!resolved) {
            return {
              errors: [{ text: `unbundler: cannot resolve '${args.path}' inside the extracted package` }],
            };
          }
          return { path: resolved, namespace: VFS_NAMESPACE };
        }
        if (args.path.startsWith("./") || args.path.startsWith("../")) {
          const resolved = resolveRelative(args.importer, args.path, files);
          if (resolved) return { path: resolved, namespace: VFS_NAMESPACE };
          // Not present in the tarball: keep the build honest by leaving the
          // import external rather than silently pretending it is empty.
          externals.add(args.path);
          return { external: true };
        }
        // Bare specifier that is not the analyzed package: its runtime
        // dependency. External — never resolved, never bundled, never run.
        externals.add(args.path);
        return { external: true, path: args.path };
      });
      build.onLoad({ filter: /.*/, namespace: VFS_NAMESPACE }, (args) => {
        const contents = files[args.path];
        if (contents === undefined) {
          return { errors: [{ text: `unbundler: missing VFS file '${args.path}'` }] };
        }
        return { contents, loader: loaderFor(args.path), resolveDir: "." };
      });
    },
  };
}

// ------------------------------------------------------------------ measure

function measureOutput(text: string, metafileOutput: MetafileOutput | null): {
  bytes: number;
  gzipBytes: number;
  modules: ModuleWeight[];
  exports: string[];
} {
  const encoded = new TextEncoder().encode(text);
  const gzipBytes = gzipSync(encoded, { level: 9 }).length;
  const modules: ModuleWeight[] = [];
  if (metafileOutput) {
    for (const [rawPath, input] of Object.entries(metafileOutput.inputs ?? {})) {
      // metafile input keys are namespaced: "unbundler-vfs:heavy.js"
      const inputPath = rawPath.startsWith(`${VFS_NAMESPACE}:`)
        ? rawPath.slice(VFS_NAMESPACE.length + 1)
        : rawPath;
      modules.push({ path: inputPath, bytes: input.bytesInOutput });
    }
  }
  modules.sort((a, b) => b.bytes - a.bytes);
  return { bytes: encoded.byteLength, gzipBytes, modules, exports: metafileOutput?.exports ?? [] };
}

interface MetafileOutput {
  inputs?: Record<string, { bytesInOutput: number }>;
  exports?: string[];
  entryPoint?: string;
}

async function esbuildBundle(
  entryCode: string,
  plugin: Plugin,
): Promise<{ text: string; metafileOutput: MetafileOutput | null }> {
  const options: BuildOptions = {
    stdin: { contents: entryCode, resolveDir: ".", sourcefile: "unbundler-entry.js", loader: "js" },
    bundle: true,
    minify: true,
    treeShaking: true,
    format: "esm",
    platform: "browser",
    target: "es2020",
    write: false,
    metafile: true,
    sourcemap: false,
    logLevel: "silent",
    legalComments: "none",
    plugins: [plugin],
  };
  const result = await build(options);
  const jsOutput = result.outputFiles?.find((f) => f.path.endsWith(".js")) ?? result.outputFiles?.[0];
  const metaOutput = result.metafile ? pickEntryOutput(result.metafile.outputs) : null;
  return { text: jsOutput?.text ?? "", metafileOutput: metaOutput };
}

function pickEntryOutput(outputs: Record<string, unknown>): MetafileOutput | null {
  for (const value of Object.values(outputs)) {
    const output = value as MetafileOutput;
    if (typeof output.entryPoint === "string") return output;
  }
  const first = Object.values(outputs)[0];
  return (first as MetafileOutput | undefined) ?? null;
}

// --------------------------------------------------------------- detection

function detectFormat(pkgJson: Record<string, unknown>, entryPoint: string, entrySource: string): "esm" | "cjs" | "unknown" {
  const ext = path.extname(entryPoint).toLowerCase();
  if (ext === ".mjs") return "esm";
  if (ext === ".cjs") return "cjs";
  if (pkgJson["type"] === "module") return "esm";
  if (pkgJson["type"] === "commonjs") return "cjs";
  const cjsSignals = /\bmodule\.exports\b|\bexports\[\s*['"]|\bexports\.[A-Za-z_$]/.test(entrySource);
  if (cjsSignals) return "cjs";
  if (/\bimport\b|\bexport\b/.test(entrySource)) return "esm";
  return "unknown";
}

// ---------------------------------------------------------------- analysis

export async function analyzeBundle(input: BundleCoreInput): Promise<BundleResult> {
  const { pkgName, pkgJson, files } = input;
  const entryPoint = resolvePackageSubpath(pkgJson, files, "");
  if (!entryPoint) {
    throw new Error("could not find a package entry point (main/module/exports) in the tarball");
  }
  const externals = new Set<string>();
  const plugin = unbundlerVfsPlugin(pkgName, pkgJson, files, externals);

  // 1. FULL bundle: reference the entire namespace so nothing is tree-shaken.
  const full = await esbuildBundle(
    `import * as P from ${JSON.stringify(pkgName)};\nconst __u = P;\nexport { __u as __unbundlerFull };\n`,
    plugin,
  );
  const fullMeasured = measureOutput(full.text, full.metafileOutput);

  // 2. Named exports via a re-exporting entry (metafile lists output exports).
  let namedExports: string[] = [];
  {
    const withDefault = await esbuildBundle(
      `export * from ${JSON.stringify(pkgName)};\nexport { default as default } from ${JSON.stringify(pkgName)};\n`,
      plugin,
    );
    namedExports = withDefault.metafileOutput?.exports ?? [];
    if (!namedExports.includes("default")) {
      const noDefault = await esbuildBundle(
        `export * from ${JSON.stringify(pkgName)};\n`,
        plugin,
      );
      namedExports = noDefault.metafileOutput?.exports ?? [];
    }
  }
  namedExports = [...new Set(namedExports)].filter((n) => n !== "default").sort();

  // 3. Pattern bundles.
  const defaultPattern = await safeBuild(
    () => esbuildBundle(`import P from ${JSON.stringify(pkgName)};\nexport default P;\n`, plugin),
  );
  const namespacePattern = await safeBuild(
    () => esbuildBundle(`import * as P from ${JSON.stringify(pkgName)};\nexport default P;\n`, plugin),
  );
  const sideEffectPattern = await safeBuild(
    () => esbuildBundle(`import ${JSON.stringify(pkgName)};\n`, plugin),
  );
  const sizeOf = (built: { text: string; metafileOutput: MetafileOutput | null }): SizeInfo => {
    const m = measureOutput(built.text, built.metafileOutput);
    return { bytes: m.bytes, gzipBytes: m.gzipBytes };
  };

  // 4. Per named export: one real bundle each (measured, not estimated).
  const capped = namedExports.slice(0, MAX_MEASURED_EXPORTS);
  const exportBundles: ExportMeasurement[] = [];
  for (const name of capped) {
    const built = await safeBuild(() =>
      esbuildBundle(
        `import { ${JSON.stringify(name).slice(1, -1)} as X } from ${JSON.stringify(pkgName)};\nexport default X;\n`,
        plugin,
      ),
    );
    if (!built) {
      exportBundles.push({ name, bytes: 0, gzipBytes: 0, status: "unmeasurable", note: "esbuild could not bundle this export in isolation" });
      continue;
    }
    const m = measureOutput(built.text, built.metafileOutput);
    exportBundles.push({ name, bytes: m.bytes, gzipBytes: m.gzipBytes, status: "measured" });
  }

  // 5. Base: an empty entry — the simulator's additive floor.
  const baseBuild = await esbuildBundle(`export {};\n`, plugin);
  const baseMeasured = measureOutput(baseBuild.text, baseBuild.metafileOutput);

  return {
    entryPoint,
    packageFormat: detectFormat(pkgJson, entryPoint, files[entryPoint] ?? ""),
    full: { bytes: fullMeasured.bytes, gzipBytes: fullMeasured.gzipBytes },
    modules: fullMeasured.modules,
    namedExports,
    exportsTruncated: namedExports.length > capped.length,
    patterns: {
      default: defaultPattern ? sizeOf(defaultPattern) : null,
      namespace: namespacePattern ? sizeOf(namespacePattern) : null,
      sideEffectOnly: sideEffectPattern ? sizeOf(sideEffectPattern) : null,
    },
    exportBundles,
    base: { bytes: baseMeasured.bytes, gzipBytes: baseMeasured.gzipBytes },
    externalDependencies: [...externals].sort(),
    engineVersion: esbuildVersion,
  };
}

async function safeBuild<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch {
    return null;
  }
}

/** transform helper kept for tests / CLI diagnostics (parse-only, no execution) */
export async function parseOnly(source: string, loader: "js" | "ts" = "js"): Promise<string> {
  const result = await transform(source, { loader, minify: true });
  return result.code;
}
