/**
 * Public origin of this deployment, used by robots.txt and sitemap.xml.
 * Order: explicit NEXT_PUBLIC_APP_URL (self-hosting/custom domain) →
 * Vercel-injected production domain → Vercel-injected per-deployment host →
 * the known live URL. Never falls back to localhost so a self-hosted or
 * misconfigured deployment can't publish a robots/sitemap that points at a
 * dead origin.
 */
export const SITE_URL =
  process.env.NEXT_PUBLIC_APP_URL ??
  process.env.NEXTAUTH_URL ??
  (process.env.VERCEL_PROJECT_PRODUCTION_URL
    ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
    : undefined) ??
  (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : undefined) ??
  "https://unbundler.vercel.app";
