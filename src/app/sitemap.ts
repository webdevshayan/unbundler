import type { MetadataRoute } from "next";
import { desc } from "drizzle-orm";
import { SITE_URL } from "@/lib/site-url";
import { getDb } from "@/db";
import { shares } from "@/db/schema";

/**
 * sitemap.xml: the two static pages plus the most recent public shared
 * reports (every share is public — a 12-hex slug is the only handle).
 * Report slugs are validated before inclusion so the sitemap can never list
 * a URL that 404s. If the DB is unavailable, the static pages are still
 * emitted.
 */
export const dynamic = "force-dynamic";

const SITEMAP_SHARE_LIMIT = 100;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const entries: MetadataRoute.Sitemap = [
    { url: `${SITE_URL}/`, changeFrequency: "weekly", priority: 1 },
    { url: `${SITE_URL}/pricing`, changeFrequency: "monthly", priority: 0.7 },
  ];
  try {
    const rows = await getDb()
      .select({ slug: shares.slug, createdAt: shares.createdAt })
      .from(shares)
      .orderBy(desc(shares.id))
      .limit(SITEMAP_SHARE_LIMIT);
    for (const row of rows) {
      if (!/^[0-9a-f]{12}$/.test(row.slug)) continue;
      entries.push({
        url: `${SITE_URL}/a/${row.slug}`,
        lastModified: row.createdAt ? new Date(row.createdAt) : undefined,
        changeFrequency: "monthly",
        priority: 0.5,
      });
    }
  } catch {
    // DB unavailable: emit the static pages only.
  }
  return entries;
}
