import { describe, expect, it } from "vitest";
import { pickVersion, satisfiesRange } from "@/lib/semver";
import { NpmRegistryClient } from "@/lib/npm-registry";
import { stubRegistryFetch } from "./helpers/stub-registry";

describe("semver range matching (subset used by the resolver)", () => {
  const cases: Array<[version: string, range: string, expected: boolean]> = [
    ["1.4.2", "^1.0.0", true],
    ["2.0.0", "^1.0.0", false],
    ["1.4.2", "~1.4.0", true],
    ["1.5.0", "~1.4.0", false],
    ["1.4.2", "1.4.2", true],
    ["1.4.3", "1.4.2", false],
    ["1.9.9", "1.x", true],
    ["2.0.0", "1.x", false],
    ["1.2.9", "1.2.x", true],
    ["1.3.0", "1.2.x", false],
    ["3.2.1", "*", true],
    ["3.2.1", "", true],
    ["2.5.0", ">=2.0.0 <3.0.0", true],
    ["3.0.0", ">=2.0.0 <3.0.0", false],
    ["1.9.0", "^1 || ^2", true],
    ["2.1.0", "^1 || ^2", true],
    ["3.0.0", "^1 || ^2", false],
    ["2.0.0", "1.2.3 - 2.5.0", true],
    ["2.6.0", "1.2.3 - 2.5.0", false],
    ["1.0.0", ">=0.12.0", true],
    ["0.11.0", ">=0.12.0", false],
    ["1.0.0-beta.1", "^1.0.0", false], // prereleases never satisfy ranges
    ["1.0.0-beta.1", "1.0.0-beta.1", true], // exact string match does
    ["1.2.3", "^1.2", true],
    ["1.3.0", "^1.2", true],
    ["2.0.0", "^1.2", false],
  ];
  for (const [version, range, expected] of cases) {
    it(`${version} vs "${range}" → ${expected}`, () => {
      expect(satisfiesRange(version, range)).toBe(expected);
    });
  }

  it("picks the highest satisfying version", () => {
    const versions = ["1.0.0", "1.4.2", "1.9.9", "2.0.0-rc.1", "2.0.0"];
    expect(pickVersion(versions, "^1.0.0")).toBe("1.9.9");
    expect(pickVersion(versions, ">=2.0.0")).toBe("2.0.0");
    expect(pickVersion(versions, "^3.0.0")).toBeNull();
  });
});

describe("registry range resolution (offline stub)", () => {
  function clientWith(versions: string[], tags: Record<string, string> = {}) {
    const map = Object.fromEntries(
      versions.map((v) => [v, { version: v, dist: { tarball: `https://registry.npmjs.org/range-pkg/-/range-pkg-${v}.tgz` } }]),
    );
    const { fetchImpl, requestedUrls } = stubRegistryFetch({
      "range-pkg": { versions: map, "dist-tags": { latest: tags.latest ?? versions[versions.length - 1]!, ...tags }, tarballs: {} },
    });
    return { client: new NpmRegistryClient({ fetchImpl }), requestedUrls };
  }

  it("resolves a caret range locally when the registry endpoint 404s", async () => {
    const { client } = clientWith(["1.0.0", "1.4.2", "2.0.0"]);
    const resolved = await client.resolvePackage("range-pkg", "^1.0.0");
    expect(resolved.resolvedVersion).toBe("1.4.2");
  });

  it("resolves exact versions and dist-tags via the manifest endpoint", async () => {
    const { client } = clientWith(["1.0.0", "1.4.2", "2.0.0"], { beta: "2.0.0" });
    expect((await client.resolvePackage("range-pkg", "1.4.2")).resolvedVersion).toBe("1.4.2");
    expect((await client.resolvePackage("range-pkg", "latest")).resolvedVersion).toBe("2.0.0");
    expect((await client.resolvePackage("range-pkg", "beta")).resolvedVersion).toBe("2.0.0");
  });

  it("rejects unsatisfiable ranges with a clean 404", async () => {
    const { client } = clientWith(["1.0.0"]);
    await expect(client.resolvePackage("range-pkg", "^9.0.0")).rejects.toThrow(/no version of 'range-pkg' matches '\^9.0.0'/);
  });
});
