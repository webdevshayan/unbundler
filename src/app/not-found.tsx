import Link from "next/link";

export default function NotFound() {
  return (
    <div className="pt-10">
      <p className="micro text-rose">404 — not found</p>
      <h1 className="display mt-4 text-4xl font-bold">This report doesn&apos;t exist (or expired).</h1>
      <p className="mt-4 text-sm text-muted">
        Share slugs are 12 hex characters. If someone sent you this link, ask them to re-run the
        analysis.
      </p>
      <Link
        href="/"
        className="micro mt-8 inline-block rounded-full bg-accent px-5 py-2.5 text-on-accent"
      >
        Weigh a package
      </Link>
    </div>
  );
}
