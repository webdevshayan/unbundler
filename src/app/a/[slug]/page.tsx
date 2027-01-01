import Link from "next/link";
import { notFound } from "next/navigation";
import ReportView from "@/components/ReportView";
import { getReportBySlug } from "@/lib/pipeline";
import { getDb } from "@/db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export default async function ReportPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  let stored = null;
  try {
    stored = await getReportBySlug(getDb(), slug);
  } catch {
    stored = null;
  }
  if (!stored) notFound();

  return (
    <div className="flex flex-col gap-8">
      <Link href="/" className="micro self-start text-muted transition-colors hover:text-ink">
        ← Weigh another package
      </Link>
      <ReportView slug={stored.slug} report={stored.report} />
    </div>
  );
}
