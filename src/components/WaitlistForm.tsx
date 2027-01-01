"use client";

import { useState } from "react";

export default function WaitlistForm({ compact = false }: { compact?: boolean }) {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "done" | "already" | "error">("idle");
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setState("busy");
    setError(null);
    try {
      const response = await fetch("/api/waitlist", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = (await response.json()) as { ok?: boolean; already?: boolean; error?: string };
      if (!response.ok || !data.ok) {
        setError(data.error ?? `HTTP ${response.status}`);
        setState("error");
        return;
      }
      setState(data.already ? "already" : "done");
    } catch {
      setError("network error — try again");
      setState("error");
    }
  }

  if (state === "done" || state === "already") {
    return (
      <p className="rounded-xl border border-accent bg-accent/10 px-4 py-3 text-xs">
        {state === "already"
          ? "You're already on the list — we won't forget you."
          : "You're on the list. Pro launches soon."}
      </p>
    );
  }

  return (
    <form onSubmit={submit} className={compact ? "flex flex-col gap-2" : "flex flex-col gap-3"}>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          type="email"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="you@company.dev"
          className="w-full rounded-xl border border-line bg-transparent px-4 py-3 text-sm outline-none transition-colors focus:border-accent"
          aria-label="Email for the Pro waitlist"
        />
        <button
          type="submit"
          disabled={state === "busy"}
          className="micro shrink-0 rounded-xl bg-accent px-6 py-3 text-on-accent transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          {state === "busy" ? "Joining…" : "Join the waitlist"}
        </button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-rose">
          {error}
        </p>
      )}
    </form>
  );
}
