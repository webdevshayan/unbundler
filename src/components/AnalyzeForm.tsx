"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

interface UploadState {
  fileName: string;
  dependencies: string[];
  dependencySpecs: Record<string, string>;
  selected?: string;
}

const NAME_AT_VERSION_HINT = "e.g. lodash-es@^7.0.0, react, @scope/pkg@1.2.3";

export default function AnalyzeForm() {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [packageName, setPackageName] = useState("");
  const [upload, setUpload] = useState<UploadState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    setError(null);
    const file = event.target.files?.[0];
    if (!file) {
      setUpload(null);
      return;
    }
    try {
      const parsed = JSON.parse(await file.text()) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const specs = { ...(parsed.devDependencies ?? {}), ...(parsed.dependencies ?? {}) };
      const dependencies = Object.keys(specs).sort();
      if (dependencies.length === 0) {
        setError("that package.json declares no dependencies");
        setUpload(null);
        return;
      }
      setUpload({ fileName: file.name, dependencies, dependencySpecs: specs, selected: dependencies[0] });
    } catch {
      setError("not a valid JSON file");
      setUpload(null);
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      let response: Response;
      if (upload) {
        const file = fileInputRef.current?.files?.[0];
        if (!file) {
          setError("pick a package.json file first");
          setBusy(false);
          return;
        }
        const form = new FormData();
        form.set("package_json", file);
        if (upload.selected) form.set("package", upload.selected);
        response = await fetch("/api/analyze", { method: "POST", body: form });
      } else {
        const input = packageName.trim();
        // Accept both "name" / "name@range" and a raw name + explicit expectations.
        let body: { package_name: string; version?: string };
        const atMatch = /^(.+?)@([^@]+)$/.exec(input);
        if (atMatch && !input.startsWith("@")) {
          body = { package_name: atMatch[1] ?? "", version: atMatch[2] };
        } else if (input.startsWith("@")) {
          const scoped = /^(@[^/]+\/[^@]+)(?:@([^@]+))?$/.exec(input);
          if (scoped) {
            body = { package_name: scoped[1] ?? "", ...(scoped[2] ? { version: scoped[2] } : {}) };
          } else {
            body = { package_name: input };
          }
        } else {
          body = { package_name: input };
        }
        response = await fetch("/api/analyze", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
      }
      const data = (await response.json()) as { slug?: string; error?: string };
      if (!response.ok || !data.slug) {
        setError(data.error ?? `analysis failed (HTTP ${response.status})`);
        setBusy(false);
        return;
      }
      router.push(`/a/${data.slug}`);
    } catch {
      setError("network error — try again");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="card-surface p-6 sm:p-8">
      <p className="micro text-rose">Analyze a package</p>
      <div className="mt-4 flex flex-col gap-3 sm:flex-row">
        <input
          type="text"
          value={upload ? "" : packageName}
          onChange={(event) => setPackageName(event.target.value)}
          disabled={!!upload}
          placeholder={upload ? "using uploaded package.json" : NAME_AT_VERSION_HINT}
          className="w-full rounded-xl border border-line bg-transparent px-4 py-3 text-sm outline-none transition-colors focus:border-accent disabled:opacity-50"
          aria-label="npm package name and optional version"
        />
        <button
          type="submit"
          disabled={busy || (!upload && packageName.trim() === "")}
          className="micro shrink-0 rounded-xl bg-accent px-6 py-3 text-on-accent transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {busy ? "Weighing…" : "Weigh it"}
        </button>
      </div>

      <div className="mt-5 flex items-center gap-3">
        <span className="h-px flex-1 bg-line" />
        <span className="micro text-muted">or upload package.json</span>
        <span className="h-px flex-1 bg-line" />
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        onChange={handleFileChange}
        disabled={busy}
        className="mt-4 block w-full text-xs text-muted file:mr-3 file:rounded-full file:border-0 file:bg-paper file:px-4 file:py-2 file:text-xs file:font-semibold file:text-ink hover:file:opacity-80 dark:file:bg-ink dark:file:text-paper"
        aria-label="Upload package.json"
      />

      {upload && (
        <div className="mt-4">
          <p className="micro text-muted">
            {upload.dependencies.length} dependencies in {upload.fileName} — pick one:
          </p>
          <div className="mt-2 flex max-h-40 flex-wrap gap-2 overflow-y-auto">
            {upload.dependencies.slice(0, 100).map((name) => (
              <button
                key={name}
                type="button"
                onClick={() => setUpload({ ...upload, selected: name })}
                className={`micro rounded-full border px-3 py-1.5 transition-colors ${
                  upload.selected === name
                    ? "border-accent bg-accent text-on-accent"
                    : "border-line text-muted hover:border-ink hover:text-ink"
                }`}
              >
                {name}
                {upload.dependencySpecs[name] ? ` @ ${upload.dependencySpecs[name]}` : ""}
              </button>
            ))}
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="mt-4 rounded-xl border border-rose/40 bg-rose/10 px-4 py-3 text-xs text-rose">
          {error}
        </p>
      )}
    </form>
  );
}
