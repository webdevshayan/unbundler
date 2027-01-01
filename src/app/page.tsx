import Link from "next/link";
import AnalyzeForm from "@/components/AnalyzeForm";
import { getRecentAnalyses, type RecentAnalysis } from "@/lib/pipeline";
import { getDb } from "@/db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const STEPS = [
  {
    label: "01 — Fetch",
    text: "The published tarball is downloaded from registry.npmjs.org only. No install runs, so lifecycle scripts never execute.",
  },
  {
    label: "02 — Parse",
    text: "esbuild bundles the package in a worker as pure text. The package's code is never evaluated, spawned or required.",
  },
  {
    label: "03 — Simulate",
    text: "Common import patterns are bundled in isolation, so you see what default vs named vs namespace imports really cost.",
  },
];

export default async function HomePage() {
  let recent: RecentAnalysis[] = [];
  let dbError: string | null = null;
  try {
    recent = await getRecentAnalyses(getDb(), 8);
  } catch (error) {
    // Honest degradation: no DB (not pushed / not configured) hides the rail.
    dbError = error instanceof Error ? error.message : "database unavailable";
  }

  return (
    <div className="flex flex-col gap-12">
      <section className="pt-4">
        <p className="micro text-rose">Npm package weight, measured</p>
        <h1 className="display mt-4 text-5xl font-bold leading-[1.05] sm:text-6xl">
          Ship what you import.
          <br />
          <span className="text-accent">Nothing else.</span>
        </h1>
        <p className="mt-6 max-w-2xl text-sm leading-6 text-muted">
          Paste any npm package. Unbundler downloads its tarball, bundles it with esbuild
          in a sandbox that never executes code, and ranks what actually costs users
          milliseconds — full bundle, gzipped, per import pattern, per export.
        </p>
      </section>

      <section>
        <AnalyzeForm />
      </section>

      <section>
        <p className="micro mb-4 text-muted">How it works — no code runs, ever</p>
        <div className="grid gap-4 sm:grid-cols-3">
          {STEPS.map((step) => (
            <div key={step.label} className="card-surface p-5">
              <p className="micro text-rose">{step.label}</p>
              <p className="mt-3 text-xs leading-5 text-muted">{step.text}</p>
            </div>
          ))}
        </div>
      </section>

      {dbError ? (
        <section className="card-surface p-5">
          <p className="micro text-muted">Recent analyses</p>
          <p className="mt-2 text-xs text-muted">
            Not available right now — the database is reachable only after
            {" "}
            <code className="text-ink">npm run db:push</code> with a configured{" "}
            <code className="text-ink">DATABASE_URL</code>.
          </p>
        </section>
      ) : (
        <section>
          <p className="micro mb-4 text-muted">Recent analyses</p>
          {recent.length === 0 ? (
            <div className="card-surface p-5">
              <p className="text-xs text-muted">No analyses yet — weigh the first package above.</p>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {recent.map((item) => (
                <Link
                  key={item.slug}
                  href={`/a/${item.slug}`}
                  className="micro rounded-full border border-line px-3 py-1.5 text-muted transition-colors hover:border-accent hover:text-ink"
                >
                  {item.packageName}
                  <span className="text-rose"> @{item.version}</span>
                </Link>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
