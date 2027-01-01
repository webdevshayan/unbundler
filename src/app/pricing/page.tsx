import type { Metadata } from "next";
import WaitlistForm from "@/components/WaitlistForm";

export const metadata: Metadata = {
  title: "unbundler — Pro pricing",
  description:
    "Unbundler Pro: ad-free, CSV export, historical tracking. $4/mo — launching soon. No payments are wired yet; join the waitlist.",
};

const FEATURES = [
  { label: "Ad-free", detail: "The free product stays exactly as it is — Pro just removes future, clearly-labeled sponsor placements." },
  { label: "CSV export", detail: "Pull every measured number into a spreadsheet. (Already free on report cards while Pro is in the works.)" },
  { label: "Historical tracking", detail: "Watch a package's weight across versions and get pinged when your dependency tree balloons. Placeholder — in design." },
  { label: "Badge", detail: "A small Pro mark on your shared report cards. Purely cosmetic, like a passport stamp." },
];

export default function PricingPage() {
  return (
    <div className="flex flex-col gap-10 pt-4">
      <section>
        <p className="micro text-rose">Pro — launching soon</p>
        <h1 className="display mt-4 text-5xl font-bold leading-tight">
          $4<span className="text-accent">/mo</span>
          <span className="block text-2xl text-muted">for people who weigh dependencies for a living.</span>
        </h1>
        <p className="mt-5 max-w-2xl text-sm leading-6 text-muted">
          Everything that measures today is free and stays free. Pro is the comfort layer.
          <strong className="text-ink"> No payments are wired up yet</strong> — the button below is
          honest: it joins the waitlist, and that is all it does.
        </p>
      </section>

      <section className="grid gap-4 sm:grid-cols-2">
        {FEATURES.map((feature) => (
          <div key={feature.label} className="card-surface p-5">
            <p className="micro text-accent">{feature.label}</p>
            <p className="mt-3 text-xs leading-5 text-muted">{feature.detail}</p>
          </div>
        ))}
      </section>

      <section className="card-surface p-6 sm:p-8">
        <p className="micro text-rose">Join the waitlist</p>
        <p className="mt-2 text-xs text-muted">
          One email when Pro launches. Stored in this instance&apos;s own database, nothing else.
        </p>
        <div className="mt-4">
          <WaitlistForm />
        </div>
      </section>

      <section className="card-surface p-6">
        <p className="micro text-muted">The fine print, stated plainly</p>
        <ul className="mt-3 flex flex-col gap-2 text-xs leading-5 text-muted">
          <li>• No Stripe, no card fields, no billing code exists in this project yet.</li>
          <li>• The waitlist table is the only thing the button writes to.</li>
          <li>• Rate limits (10/min, 100/day per IP) apply to analysis endpoints, not the waitlist of your heart.</li>
        </ul>
      </section>
    </div>
  );
}
