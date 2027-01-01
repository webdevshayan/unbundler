"use client";

import { useEffect, useState } from "react";

export default function ThemeToggle() {
  const [dark, setDark] = useState<boolean | null>(null);

  useEffect(() => {
    setDark(document.documentElement.classList.contains("dark"));
  }, []);

  const toggle = () => {
    const next = !(dark ?? false);
    setDark(next);
    document.documentElement.classList.toggle("dark", next);
    try {
      localStorage.setItem("unbundler-theme", next ? "dark" : "light");
    } catch {
      // storage unavailable (private mode) — toggle still works for this view
    }
  };

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}
      className="micro rounded-full border border-line px-3 py-1.5 text-muted transition-colors hover:border-ink hover:text-ink"
    >
      {dark ? "Light" : "Dark"}
    </button>
  );
}
