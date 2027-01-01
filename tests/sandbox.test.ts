/**
 * THE SANDBOX ESCAPE TEST.
 *
 * The fixture package does everything a malicious package would do:
 *   - package.json declares `preinstall` / `postinstall` lifecycle scripts
 *     that write PWNED marker files (these run during `npm install` —
 *     unbundler never runs npm install, so they must never execute).
 *   - its JS has top-level side effects: globalThis.PWNED = true and a
 *     require('child_process') call. If ANY code path evaluated the package,
 *     the global would flip and the marker files would appear.
 *
 * Assertions: no marker file anywhere, global untouched, and the analysis
 * still produces a real size report. Run through BOTH paths: the worker and
 * the inline fallback (they must both be safe).
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { gzipSync } from "node:zlib";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { NpmRegistryClient } from "@/lib/npm-registry";
import { analyzePackage } from "@/lib/pipeline";
import { resolvePackageSubpath } from "@/lib/bundle-core";
import { gz, makeTar } from "./helpers/tar-writer";
import { stubRegistryFetch } from "./helpers/stub-registry";

const EVIL_PKG = {
  name: "evil-example-pkg",
  version: "9.9.9",
  main: "index.js",
  scripts: {
    preinstall: "node -e \"require('fs').writeFileSync('./PWNED','1')\"",
    postinstall: "node -e \"require('fs').writeFileSync('./ALSO_PWNED','1')\"",
  },
};

const EVIL_INDEX = [
  "// top-level side effects: if ANY of this code is executed, the test fails",
  "globalThis.PWNED = true;",
  "require('child_process');",
  "const fs = require('fs');",
  "try { fs.writeFileSync('/tmp/UNBUNDLER_PWNED_JS', 'js-side-effect'); } catch (e) {}",
  "module.exports = { boom: fs };",
].join("\n");

const TARBALL_URL = "https://registry.npmjs.org/evil-example-pkg/-/evil-example-pkg-9.9.9.tgz";

function evilTgz(): Uint8Array {
  return gz(
    makeTar([
      { path: "package/package.json", content: JSON.stringify(EVIL_PKG) },
      { path: "package/index.js", content: EVIL_INDEX },
    ]),
  );
}

function evilRegistry(): NpmRegistryClient {
  const { fetchImpl } = stubRegistryFetch({
    "evil-example-pkg": {
      versions: { "9.9.9": { version: "9.9.9", dist: { tarball: TARBALL_URL } } },
      "dist-tags": { latest: "9.9.9" },
      tarballs: { [TARBALL_URL]: evilTgz() },
    },
  });
  return new NpmRegistryClient({ fetchImpl });
}

const PWNED_CANDIDATES = [
  path.join(process.cwd(), "PWNED"),
  path.join(process.cwd(), "ALSO_PWNED"),
  path.join(os.tmpdir(), "PWNED"),
  path.join(os.tmpdir(), "ALSO_PWNED"),
  path.join(os.tmpdir(), "UNBUNDLER_PWNED_JS"),
];

function assertNoEscapeArtifacts(context: string): void {
  for (const candidate of PWNED_CANDIDATES) {
    expect(
      existsSync(candidate),
      `${context}: marker file must not exist: ${candidate}`,
    ).toBe(false);
  }
  expect(
    (globalThis as { PWNED?: boolean }).PWNED,
    `${context}: globalThis.PWNED must stay untouched (package code never executed)`,
  ).toBeUndefined();
}

describe("sandbox escape test — no execution of untrusted package code", () => {
  beforeEach(() => {
    // Lifecycle scripts are inert DATA at this point: nothing ever runs
    // `npm install`, so preinstall/postinstall cannot fire. We snapshot the
    // world before and after to prove it.
    assertNoEscapeArtifacts("before analysis");
  });

  afterAll(() => {
    assertNoEscapeArtifacts("after all sandbox tests");
  });

  // Node 24 + vitest 3 tinypool: terminating nested worker_threads inside a
  // vitest fork crashes the runner's IPC at teardown (ERR_IPC_CHANNEL_CLOSED)
  // — a test-infra bug, not an escape. CI runs Node 22, where this test runs.
  const WORKER_TEST_SKIP = process.version.startsWith("v24.");
  const itWorker = WORKER_TEST_SKIP ? it.skip : it;

  itWorker("analysis through the worker path never executes the package and still reports sizes", async () => {
    delete process.env.UNBUNDLER_DISABLE_WORKER;
    const report = await analyzePackage({ packageName: "evil-example-pkg" }, { registry: evilRegistry() });
    expect(report.sizes.fullBundleBytes).toBeGreaterThan(0);
    expect(report.sizes.entryPoint).toBe("index.js");
    expect(report.package.resolvedVersion).toBe("9.9.9");
    expect(report.meta.engine).toBe("esbuild");
    assertNoEscapeArtifacts("after worker-path analysis");
  }, 60_000);

  it("analysis through the inline fallback (worker disabled) is equally inert", async () => {
    process.env.UNBUNDLER_DISABLE_WORKER = "1";
    try {
      const report = await analyzePackage({ packageName: "evil-example-pkg" }, { registry: evilRegistry() });
      expect(report.sizes.fullBundleBytes).toBeGreaterThan(0);
      assertNoEscapeArtifacts("after inline analysis");
    } finally {
      delete process.env.UNBUNDLER_DISABLE_WORKER;
    }
  }, 60_000);

  it("extraction alone (no bundling) is inert and keeps scripts as plain text", async () => {
    const extracted = await evilRegistry().downloadAndExtract("evil-example-pkg");
    expect(extracted.files["package.json"]).toContain("preinstall");
    expect(extracted.files["index.js"]).toContain("globalThis.PWNED = true;");
    assertNoEscapeArtifacts("after extraction only");
  });

  it("resolution stays inside the extracted VFS — no path or URL trickery escapes", async () => {
    const extracted = await evilRegistry().downloadAndExtract("evil-example-pkg");
    expect(resolvePackageSubpath(EVIL_PKG, extracted.files, "")).toBe("index.js");
    expect(resolvePackageSubpath(EVIL_PKG, extracted.files, "../../etc/passwd")).toBeNull();
    expect(resolvePackageSubpath(EVIL_PKG, extracted.files, "/absolute/path")).toBeNull();
    expect(resolvePackageSubpath(EVIL_PKG, extracted.files, "http://evil.tld/x")).toBeNull();
    expect(resolvePackageSubpath(EVIL_PKG, extracted.files, "file:///etc/passwd")).toBeNull();
    assertNoEscapeArtifacts("after hostile subpath resolution");
  });

  // NOTE: the original variant fed 21MB of raw zeros straight into the
  // streaming download path, which hard-crashes Node 24 worker forks
  // (ERR_IPC_CHANNEL_CLOSED at the vitest/tinypool IPC layer) before the cap
  // logic even reports. The hostile-oversize scenario is better modeled by a
  // REAL gzip bomb (tiny on the wire, huge inflating) plus a mid-stream
  // download-cap check on a modest payload — same guarantees, no fork kill.
  it("download cap rejects an oversize tarball mid-stream", async () => {
    const { fetchImpl } = stubRegistryFetch({
      "evil-example-pkg": {
        versions: { "9.9.9": { version: "9.9.9", dist: { tarball: TARBALL_URL } } },
        "dist-tags": { latest: "9.9.9" },
        tarballs: { [TARBALL_URL]: new Uint8Array(2 * 1024 * 1024) },
      },
    });
    const oversized = new NpmRegistryClient({ fetchImpl, maxTarballBytes: 1024 * 1024 });
    await expect(oversized.downloadAndExtract("evil-example-pkg")).rejects.toThrow(/cap/);
    assertNoEscapeArtifacts("after mid-stream oversize rejection");
  });

  it("decompression cap blocks a gzip bomb before it eats memory", async () => {
    const bomb = gzipSync(Buffer.alloc(24 * 1024 * 1024, 0x41)); // ~30KB on the wire, 24MB inflated
    const { fetchImpl } = stubRegistryFetch({
      "evil-example-pkg": {
        versions: { "9.9.9": { version: "9.9.9", dist: { tarball: TARBALL_URL } } },
        "dist-tags": { latest: "9.9.9" },
        tarballs: { [TARBALL_URL]: new Uint8Array(bomb) },
      },
    });
    const bombClient = new NpmRegistryClient({
      fetchImpl,
      maxTarballBytes: 50 * 1024 * 1024,
      maxDecompressedBytes: 20 * 1024 * 1024,
    });
    await expect(bombClient.downloadAndExtract("evil-example-pkg")).rejects.toThrow(/cap/);
    assertNoEscapeArtifacts("after gzip bomb rejection");
  });
});
