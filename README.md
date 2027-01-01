# unbundler

**npm package weight, measured.** Paste any npm package (or upload a `package.json`) and unbundler
tells you what actually costs users milliseconds: the full minified bundle, the gzip delta, a module
treemap, and a tree-shaking simulator that ranks `import P from 'pkg'` vs `import { X } from 'pkg'`
vs `import * as P` vs every named export — each measured with a real esbuild bundle.

Never executes package code. Never runs npm install. Only ever talks to `registry.npmjs.org`.

## Why

"Bundlephobia shows react is 130KB" — but your app doesn't import all of react. Most size tools show
the *published* weight; unbundler simulates what *you* pay, per import pattern, per export, and ranks
the costs in milliseconds at a fixed reference connection.

## Quickstart (local)

```bash
npm install
cp .env.example .env        # DATABASE_URL=file:local.db (libsql, no token needed)
npm run db:push             # creates analyses / shares / waitlist tables
npm run dev                 # http://localhost:3000
```

Optional but recommended: `npm run prebuild` compiles the analyzer worker
(`worker-dist/analyzer.worker.mjs`). Without it the server falls back to running the same
parse-only analysis inline — both paths are covered by tests.

```bash
npm run type:check          # tsc --noEmit (strict)
npm test -- --run           # vitest: 7 suites, fully offline (registry is stubbed with fixture tarballs)
npm run build && npm start
```

## How analysis works (and how it cannot hurt you)

1. **Resolve & fetch** — `src/lib/npm-registry.ts`. URLs are *constructed* from a zod-validated
   package name; the client never accepts a URL as input. Allowlist is hardcoded to
   `https://registry.npmjs.org` (jsdelivr/unpkg/anything else rejected — including tarball URLs that
   a manifest tries to point elsewhere). 15s timeout, 20MB download cap enforced on content-length
   *and* mid-stream, streaming gzip inflation with an 80MB decompressed cap (gzip-bomb guard),
   2MB per-file and 25MB total extraction caps.
2. **Extract** — `src/lib/tar.ts`, a dependency-free tar parser that sanitizes every path (rejects
   `../`, absolute paths, Windows drives, NUL bytes), never follows symlinks/hardlinks, and caps
   entry counts and cumulative bytes. Zip-slip is impossible twice over: hostile entries are
   rejected *and* nothing is ever written to disk.
3. **Analyze** — `src/lib/bundle-core.ts` inside a `node:worker_threads` worker
   (`src/lib/analyzer-worker.ts`, compiled to `worker-dist/analyzer.worker.mjs` by
   `scripts/build-analyzer-worker.mjs` at build time). The package's JS is **text** that esbuild
   parses and bundles into an in-memory virtual file system. There is no `eval`, no `vm`, no
   `Function`, no child process of ours, no network code in the analyzer, and no `npm install` —
   so `preinstall`/`postinstall` lifecycle scripts are inert data, forever.
   *Honesty note:* `worker_threads` cannot technically revoke network access from a worker; the
   guarantee is structural (zero network code on that path) plus esbuild's own sandboxed bundling
   process. The inline fallback (used if the worker can't spawn) runs the identical parse-only code.
   The escape test in `tests/sandbox.test.ts` proves it: a fixture with a `preinstall` that writes a
   PWNED file plus a top-level `globalThis.PWNED = true; require('child_process')` produces a full
   size report, no file, and an untouched global — through both paths.
4. **Measure** — every number is a real esbuild bundle (`bundle:true, minify:true, treeShaking:true`,
   the package's own runtime deps kept `external`), gzipped at level 9 with `node:zlib`. Named
   exports are detected from the esbuild metafile of a re-exporting entry; each is bundled in
   isolation. CJS packages report honestly when named exports aren't statically detectable.
5. **Simulate** — `src/lib/simulator-math.ts` runs client-side with zero server round-trips: totals
   are the empty-bundle base plus the sum of each selected import's measured contribution.

## Deploy

[![Deploy with Vercel](https://vercel.com/new/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fwebdevshayan%2Funbundler&env=DATABASE_URL,DATABASE_AUTH_TOKEN&project-name=unbundler&repository-name=unbundler)

Set `DATABASE_URL` to a [Turso](https://turso.tech) database
(`libsql://your-db-yourorg.turso.io`) and `DATABASE_AUTH_TOKEN` to its token, then run
`npm run db:push` once against those values to create the tables. CI (`.github/workflows/ci.yml`)
runs type:check, tests, and build on every push; `.github/workflows/deploy.yml` does
`vercel pull → build --prod → deploy --prebuilt --prod` and skips honestly with a notice if the
`VERCEL_TOKEN` secret is not set.

## API

| Route | What |
| --- | --- |
| `POST /api/analyze` | JSON `{ "package_name": "lodash-es", "version": "^7.0.0" }` **or** multipart `package_json` file (+ optional `package` field to pick one dependency). Returns `{ slug, report }`. |
| `GET /api/report/[slug]` | The stored report JSON for a 12-hex share slug. |
| `POST /api/waitlist` | `{ "email": "..." }` → Pro waitlist (idempotent on duplicates). |

Rate limits on all three: **10 requests/min + 100 requests/day per IP** (token bucket keyed on the
first `x-forwarded-for` hop). See limitations below for what that means across multiple instances.

## Honest limitations

- **Measured vs estimated.** Every byte figure is a real esbuild bundle of an isolated import
  ("measured"). The simulator's total is *additive* — real bundles may share code between exports —
  so treat the sum as an upper bound and the largest single item as a floor. The report page and
  every report card say so.
- **Treemap weights** are pre-minification source bytes from the esbuild metafile: proportions, not
  exact minified shares.
- **Dependencies stay external.** The analyzed package's own runtime dependencies are not counted
  (they'd require installing them, which we never do). The report lists them explicitly.
- **Rate limits are per-instance.** The bucket lives in one process' memory; multiple serverless
  instances each keep their own counters. Swap in a shared store (e.g. Turso) if you need strict
  global limits.
- **Semver subset.** Range resolution supports exact / caret / tilde / x-ranges / comparison ops /
  hyphen / `||`. Prerelease versions only match exact strings. Dist-tags resolve via the registry.
- **Named exports.** For CJS packages, named exports often aren't statically detectable; the report
  says so instead of inventing numbers. Packages with many exports are measured up to a cap (40),
  with a note.
- **Pro is not wired.** The pricing page is honest UI: no Stripe, no billing code — the waitlist
  table is the only thing any button writes to.

## Stack

Next.js 15 (App Router) · React 19 · TypeScript ~5.9 (strict) · Tailwind v4 · drizzle-orm +
`@libsql/client` (file:local.db locally, Turso in prod) · esbuild (parse/bundle engine) ·
d3-hierarchy (treemap) · vitest · zod.

MIT — webdevshayan
