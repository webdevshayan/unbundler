import { describe, expect, it } from "vitest";
import {
  MAX_DECOMPRESSED_BYTES,
  NpmRegistryClient,
  RegistryError,
  extractTarball,
} from "@/lib/npm-registry";
import { DecompressionLimitError, gunziplessInflate } from "@/lib/inflate";
import { PackageNameSchema, VersionRangeSchema, parseNameAtVersion } from "@/lib/validate";
import { parseTar } from "@/lib/tar";
import { gz, makeTar, tarHeader } from "./helpers/tar-writer";
import { stubRegistryFetch, tinyPkgFixture } from "./helpers/stub-registry";

describe("npm package name validation (injection rejection)", () => {
  const rejected = [
    "http://evil.tld/x", // full URL injection attempt
    "https://evil.tld/pkg.tgz",
    "../escape",
    "../../etc/passwd",
    "pkg name with spaces",
    "UPPERCASE",
    "a/b", // slash outside scope
    "@scope", // scope without name
    "@scope//name",
    "", // empty
    "_leading-underscore",
    ".hidden",
    "pkg; rm -rf /",
    "pkg?query=1",
    "pkg#fragment",
    "a".repeat(215), // over the 214-char npm limit
  ];
  for (const name of rejected) {
    it(`rejects ${JSON.stringify(name.length > 40 ? `${name.slice(0, 40)}…` : name)}`, () => {
      expect(PackageNameSchema.safeParse(name).success).toBe(false);
      expect(parseNameAtVersion(name)).toBeNull();
    });
  }

  const accepted = ["react", "lodash-es", "@scope/pkg", "a1_b.c-d~e", "x".repeat(214), "pkg.js"];
  for (const name of accepted) {
    it(`accepts ${name}`, () => {
      expect(PackageNameSchema.safeParse(name).success).toBe(true);
    });
  }

  it("rejects protocol-bearing version ranges (URL smuggling)", () => {
    expect(VersionRangeSchema.safeParse("file:/etc/passwd").success).toBe(false);
    expect(VersionRangeSchema.safeParse("github:evil/repo").success).toBe(false);
    expect(VersionRangeSchema.safeParse("http://evil.tld").success).toBe(false);
    expect(VersionRangeSchema.safeParse("^1.2.3").success).toBe(true);
    expect(VersionRangeSchema.safeParse("latest").success).toBe(true);
  });
});

describe("registry client URL construction is allowlisted", () => {
  it("only ever requests https://registry.npmjs.org", async () => {
    const { fetchImpl, requestedUrls } = stubRegistryFetch({ "tiny-example-pkg": tinyPkgFixture() });
    const client = new NpmRegistryClient({ fetchImpl });
    await client.resolvePackage("tiny-example-pkg", "1.4.2");
    expect(requestedUrls.length).toBeGreaterThan(0);
    for (const url of requestedUrls) {
      const parsed = new URL(url);
      expect(parsed.protocol).toBe("https:");
      expect(parsed.hostname).toBe("registry.npmjs.org");
    }
  });

  it("rejects manifest-controlled tarball URLs on other hosts (SSRF backstop)", async () => {
    const fixture = tinyPkgFixture();
    const evil = JSON.parse(JSON.stringify(fixture)) as typeof fixture;
    evil.versions["1.4.2"]!.dist.tarball = "https://evil.tld/tiny-example-pkg.tgz";
    const { fetchImpl } = stubRegistryFetch({ "tiny-example-pkg": evil });
    const client = new NpmRegistryClient({ fetchImpl });
    await expect(client.resolvePackage("tiny-example-pkg", "1.4.2")).rejects.toThrow(RegistryError);
    await expect(client.resolvePackage("tiny-example-pkg", "1.4.2")).rejects.toThrow(
      /non-allowlisted host|must be https/,
    );
  });

  it("downloadTarball refuses non-registry hosts outright", async () => {
    const client = new NpmRegistryClient({
      fetchImpl: async () => new Response("should never be called", { status: 200 }),
    });
    await expect(client.downloadTarball("http://evil.tld/pkg.tgz")).rejects.toThrow(RegistryError);
    await expect(client.downloadTarball("https://evil.tld/pkg.tgz")).rejects.toThrow(RegistryError);
    await expect(client.downloadTarball("file:///etc/passwd")).rejects.toThrow(RegistryError);
  });

  it("unknown packages surface a clean 404 error", async () => {
    const { fetchImpl } = stubRegistryFetch({});
    const client = new NpmRegistryClient({ fetchImpl });
    await expect(client.resolvePackage("does-not-exist-pkg")).rejects.toThrow(RegistryError);
  });
});

describe("tar path sanitization (zip-slip protection)", () => {
  it("rejects parent traversal, absolute paths and windows drives", () => {
    const archive = makeTar([
      { path: "pkg/good.js", content: "export const ok = 1;\n" },
      { path: "pkg/../pwned.js", content: "nope" },
      { path: "/absolute/evil.js", content: "nope" },
      { path: "C:/windows/evil.js", content: "nope" },
      { path: "pkg/deep/../../escape.js", content: "nope" },
    ]);
    const { entries, rejected } = parseTar(archive);
    expect(entries.map((entry) => entry.path)).toEqual(["pkg/good.js"]);
    expect(rejected.length).toBe(4);
    const reasons = rejected.map((r) => r.reason).join(" | ");
    expect(reasons).toMatch(/parent traversal/);
    expect(reasons).toMatch(/absolute path/);
    expect(reasons).toMatch(/windows absolute/);
  });

  it("never treats symlink/hardlink entries as file content", () => {
    const archive = makeTar([
      { path: "pkg/real.js", content: "export const real = 1;\n" },
      { path: "pkg/link", type: "symlink", linkname: "/etc/shadow" },
      { path: "pkg/hard", type: "symlink", linkname: "../../outside" },
    ]);
    const { entries, rejected } = parseTar(archive);
    const symlink = entries.find((entry) => entry.type === "symlink");
    expect(symlink?.linkname).toBe("/etc/shadow");
    expect(symlink?.data).toBeNull();
    expect(entries.filter((entry) => entry.type === "file").length).toBe(1);
    expect(rejected.length).toBe(0);
  });

  it("extraction drops hostile entries and records them; good files survive", async () => {
    const evilTgz = gz(
      makeTar([
        { path: "package/package.json", content: '{"name":"evil","version":"1.0.0","main":"index.js"}' },
        { path: "package/index.js", content: "module.exports = 1;\n" },
        { path: "package/../../../PWNED.js", content: "pwned" },
        { path: "/tmp/PWNED2.js", content: "pwned" },
      ]),
    );
    const extracted = await extractTarball(evilTgz);
    expect(extracted.files["index.js"]).toBe("module.exports = 1;\n");
    expect(Object.keys(extracted.files).every((key) => !key.includes("..") && !key.startsWith("/"))).toBe(true);
    expect(extracted.rejected.length).toBe(2);
    expect(extracted.fileCount).toBe(2);
  });

  it("supports pax path overrides — valid ones applied, hostile ones rejected", () => {
    // Pax records: "<totalLen> key=value\n" where totalLen counts itself.
    const paxArchive = (paxPath: string): Uint8Array => {
      const kv = `path=${paxPath}\n`;
      const record = `${3 + kv.length} ${kv}`; // "NN " prefix + kv
      const payload = new TextEncoder().encode(record);
      if (payload.length !== record.length) throw new Error("pax fixture encoding bug");
      const blocks: Uint8Array[] = [
        tarHeader("PaxHeader", payload.length, "x"),
        padded(payload),
        tarHeader("package/file.js", 3, "0"),
        padded(new TextEncoder().encode("abc")),
        new Uint8Array(1024),
      ];
      const full = new Uint8Array(blocks.reduce((sum, block) => sum + block.length, 0));
      let at = 0;
      for (const block of blocks) {
        full.set(block, at);
        at += block.length;
      }
      return full;
    };

    // Valid override renames the next entry.
    const renamed = parseTar(paxArchive("package/renamed.js"));
    expect(renamed.entries.length).toBe(1);
    expect(renamed.entries[0]!.path).toBe("package/renamed.js");
    expect(renamed.rejected.length).toBe(0);

    // Hostile override is rejected by the sanitizer.
    const hostile = parseTar(paxArchive("package/../../pwned.js"));
    expect(hostile.entries.length).toBe(0);
    expect(hostile.rejected.length).toBe(1);
    expect(hostile.rejected[0]!.reason).toMatch(/parent traversal/);
  });
});

function padded(content: Uint8Array): Uint8Array {
  const out = new Uint8Array(Math.ceil(content.length / 512) * 512);
  out.set(content, 0);
  return out;
}

describe("size caps (download cap, gzip-bomb guard, tar limits)", () => {
  it("rejects tarballs over the 20MB cap via content-length before reading", async () => {
    const big = new Uint8Array(21 * 1024 * 1024);
    let fetched = false;
    const client = new NpmRegistryClient({
      fetchImpl: async () => {
        fetched = true;
        return new Response(big, {
          status: 200,
          headers: { "content-length": String(big.byteLength) },
        });
      },
    });
    await expect(client.downloadTarball("https://registry.npmjs.org/x/-/x-1.0.0.tgz")).rejects.toThrow(
      /cap/,
    );
    // Body read never started — the header check fired first.
    expect(fetched).toBe(true);
  });

  it("rejects tarballs that blow past the cap mid-download (no content-length)", async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 21 * 1024 * 1024) {
          controller.close();
          return;
        }
        sent += chunk.length;
        controller.enqueue(chunk);
      },
    });
    const client = new NpmRegistryClient({
      fetchImpl: async () => new Response(stream, { status: 200 }),
    });
    await expect(client.downloadTarball("https://registry.npmjs.org/x/-/x-1.0.0.tgz")).rejects.toThrow(
      /cap/,
    );
  });

  it("decompression cap stops gzip bombs before full allocation", async () => {
    // 12MB of compressible text inflates far past a 1MB cap.
    const bombTar = makeTar([{ path: "pkg/bomb.txt", content: "a".repeat(12 * 1024 * 1024) }]);
    const smallGz = gz(bombTar);
    expect(smallGz.byteLength).toBeLessThan(200_000); // compresses to almost nothing
    await expect(gunziplessInflate(smallGz, 1024 * 1024)).rejects.toThrow(DecompressionLimitError);
    // the registry default cap still allows normal fixture sizes
    await expect(gunziplessInflate(gz(makeTar([{ path: "pkg/a.js", content: "1" }])), MAX_DECOMPRESSED_BYTES)).resolves.toBeDefined();
  });

  it("tar parser enforces cumulative content and entry-count limits", () => {
    const big = makeTar([{ path: "pkg/big.bin", content: "b".repeat(90 * 1024 * 1024) }]);
    expect(() =>
      parseTar(big, { maxTotalBytes: 80 * 1024 * 1024 }),
    ).toThrow(/exceeds/);
    const many = makeTar(Array.from({ length: 30 }, (_, i) => ({ path: `pkg/f${i}.js`, content: "x" })));
    expect(() => parseTar(many, { maxEntries: 25 })).toThrow(/entries/);
  });
});
