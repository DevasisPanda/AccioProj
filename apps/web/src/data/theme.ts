import { useEffect, useState } from "react";

export type ThemeMode = "system" | "light" | "dark";

const storageKey = "krikbuzz-theme";
const order: ThemeMode[] = ["system", "light", "dark"];

function isThemeMode(value: string | null): value is ThemeMode {
  return value === "light" || value === "dark" || value === "system";
}

export function readTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem(storageKey);
    return isThemeMode(saved) ? saved : "system";
  } catch {
    return "system";
  }
}

export function resolveTheme(mode: ThemeMode): "light" | "dark" {
  if (mode === "light" || mode === "dark") return mode;
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch {
    return "light";
  }
}

export function applyTheme(mode: ThemeMode, persist = true): void {
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) {
    meta.setAttribute("content", mode === "system" ? "light dark" : mode);
  }
  document.documentElement.dataset.theme = mode;
  const resolved = resolveTheme(mode);
  const themeColor = document.querySelector('meta[name="theme-color"]');
  if (themeColor) {
    themeColor.setAttribute("content", resolved === "dark" ? "#08111b" : "#102338");
  }
  if (persist) {
    try {
      if (mode === "system") localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, mode);
    } catch {
      // Keep the selected theme for this session if storage is blocked.
    }
  }
}

export function nextThemeMode(mode: ThemeMode): ThemeMode {
  const idx = order.indexOf(mode);
  return order[(idx + 1) % order.length];
}

export function useTheme() {
  const [mode, setMode] = useState<ThemeMode>(readTheme);
  const [resolved, setResolved] = useState<"light" | "dark">(() => resolveTheme(readTheme()));

  useEffect(() => {
    applyTheme(mode, false);
    setResolved(resolveTheme(mode));
  }, [mode]);

  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const onSystemChange = () => {
      if (mode === "system") {
        applyTheme("system", false);
        setResolved(resolveTheme("system"));
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== storageKey && event.key !== null) return;
      const next = isThemeMode(event.newValue) ? event.newValue : "system";
      setMode(next);
      applyTheme(next, false);
      setResolved(resolveTheme(next));
    };
    query.addEventListener("change", onSystemChange);
    window.addEventListener("storage", onStorage);
    return () => {
      query.removeEventListener("change", onSystemChange);
      window.removeEventListener("storage", onStorage);
    };
  }, [mode]);

  function setTheme(next: ThemeMode) {
    setMode(next);
    applyTheme(next, true);
    setResolved(resolveTheme(next));
  }

  function cycleTheme() {
    setTheme(nextThemeMode(mode));
  }

  return { mode, resolved, setTheme, cycleTheme };
}
