(() => {
  try {
    const saved = localStorage.getItem("krikbuzz-theme");
    const mode = saved === "light" || saved === "dark" ? saved : "system";
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) {
      meta.setAttribute("content", mode === "system" ? "light dark" : mode);
    }
    document.documentElement.dataset.theme = mode;
    const isDark = mode === "dark" || (mode === "system" && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
    const themeColor = document.querySelector('meta[name="theme-color"]');
    if (themeColor) {
      themeColor.setAttribute("content", isDark ? "#08111b" : "#102338");
    }
  } catch {
    // Ignore storage or media-query failures and use browser defaults.
  }
})();
