/**
 * Offline registry stub: an injectable fetch that answers with fixture
 * packuments/manifests and fixture tarballs. Records every URL it is asked
 * for so tests can assert allowlisted URL construction.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { RegistryFetchLike } from "@/lib/npm-registry";

export interface RegistryFixture {
  /** package.json wire manifest per version */
  versions: Record<string, { version: string; dist: { tarball: string } }>;
  "dist-tags"?: Record<string, string>;
  /** tarball URL -> bytes */
  tarballs: Record<string, Uint8Array>;
}

export const TINY_PKG_TARBALL_URL =
  "https://registry.npmjs.org/tiny-example-pkg/-/tiny-example-pkg-1.4.2.tgz";

export function tinyPkgTgzBytes(): Uint8Array {
  const p = path.join(process.cwd(), "tests", "fixtures", "tiny-pkg.tgz");
  return new Uint8Array(readFileSync(p));
}

export function tinyPkgFixture(): RegistryFixture {
  return {
    versions: {
      "1.4.2": { version: "1.4.2", dist: { tarball: TINY_PKG_TARBALL_URL } },
    },
    "dist-tags": { latest: "1.4.2" },
    tarballs: { [TINY_PKG_TARBALL_URL]: tinyPkgTgzBytes() },
  };
}

export function stubRegistryFetch(fixtures: Record<string, RegistryFixture>): {
  fetchImpl: RegistryFetchLike;
  requestedUrls: string[];
} {
  const requestedUrls: string[] = [];
  const fetchImpl: RegistryFetchLike = async (url) => {
    requestedUrls.push(url);
    const parsed = new URL(url);
    if (parsed.hostname !== "registry.npmjs.org") {
      throw new Error(`stub fetch called with non-allowlisted host: ${url}`);
    }
    // Tarball URLs look like /<name>/-/<file>.tgz — serve exact fixture bytes.
    for (const fixture of Object.values(fixtures)) {
      const tarballBytes = fixture.tarballs[url];
      if (tarballBytes) {
        return new Response(tarballBytes as unknown as BodyInit, {
          status: 200,
          headers: { "content-type": "application/x-gzip" },
        });
      }
    }
    const segments = parsed.pathname.slice(1).split("/").filter(Boolean);
    // /<name>/<version-or-range> where name may be @scope%2fname
    const decoded = decodeURIComponent(segments.join("/"));
    const name = decoded.split("/")[0] ?? "";
    const range = decoded.split("/").slice(1).join("/") || undefined;
    const fixture = fixtures[name];
    if (!fixture) {
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    }
    if (range) {
      const manifest = fixture.versions[range];
      if (!manifest) {
        return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
      }
      return new Response(JSON.stringify(manifest), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify(fixture), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetchImpl, requestedUrls };
}

/** Tarball responses (bytes) keyed by exact URL, for download tests. */
export function stubTarballFetch(
  tarballs: Record<string, Uint8Array>,
  options: { headers?: Record<string, string> } = {},
): RegistryFetchLike {
  return async (url) => {
    const bytes = tarballs[url];
    if (!bytes) return new Response("no fixture", { status: 404 });
    return new Response(bytes as unknown as BodyInit, {
      status: 200,
      headers: { "content-type": "application/x-gzip", ...options.headers },
    });
  };
}
