import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";
import ThemeToggle from "@/components/ThemeToggle";

export const metadata: Metadata = {
  title: "unbundler — npm package weight, measured",
  description:
    "Paste an npm package, see what actually costs users milliseconds: bundle sizes, gzip deltas, a module treemap and a tree-shaking simulator. Analysis is parse-only — package code is never executed.",
};

const jsonLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebSite",
      name: "unbundler",
      url: "https://unbundler.vercel.app",
      description:
        "Paste an npm package and see what actually costs users milliseconds: bundle sizes, gzip deltas, a module treemap and a tree-shaking simulator.",
    },
    {
      "@type": "SoftwareApplication",
      name: "unbundler",
      url: "https://unbundler.vercel.app",
      description:
        "npm package weight, measured: real esbuild bundles per import pattern, parse-only, package code never executed.",
    },
  ],
};

const themeScript = `
(function () {
  try {
    var stored = localStorage.getItem('unbundler-theme');
    var dark = stored ? stored === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
    if (dark) document.documentElement.classList.add('dark');
  } catch (e) {}
})();
`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
        />
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="min-h-screen">
        <header className="border-b border-line">
          <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-6 py-4">
            <Link href="/" className="flex items-baseline gap-2">
              <span className="display text-xl font-bold">unbundler</span>
              <span aria-hidden className="h-2 w-2 rounded-full bg-accent" />
            </Link>
            <nav className="flex items-center gap-2">
              <Link
                href="/"
                className="micro rounded-full border border-line px-3 py-1.5 text-muted transition-colors hover:border-ink hover:text-ink"
              >
                Analyze
              </Link>
              <Link
                href="/pricing"
                className="micro rounded-full border border-line px-3 py-1.5 text-muted transition-colors hover:border-ink hover:text-ink"
              >
                Pricing
              </Link>
              <ThemeToggle />
            </nav>
          </div>
        </header>
        <main className="mx-auto max-w-5xl px-6 py-10">{children}</main>
        <footer className="border-t border-line">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-2 px-6 py-6">
            <span className="micro text-muted">Unbundler — measure, don&apos;t guess</span>
            <span className="micro text-muted">
              Parse-only analysis · registry.npmjs.org only · never executes package code
            </span>
          </div>
        </footer>
      </body>
    </html>
  );
}
