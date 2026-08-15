(function () {
  "use strict";

  var STORAGE_KEY = "docmanager-theme";

  function currentTheme() {
    var attr = document.documentElement.getAttribute("data-theme");
    if (attr === "dark" || attr === "light") return attr;
    try {
      var saved = localStorage.getItem(STORAGE_KEY);
      if (saved === "dark" || saved === "light") return saved;
    } catch (_e) {}
    return "light";
  }

  function applyTheme(theme) {
    var next = theme === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch (_e) {}
    document.querySelectorAll("[data-theme-toggle]").forEach(function (btn) {
      var dark = next === "dark";
      btn.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
      btn.setAttribute("title", dark ? "Light mode" : "Dark mode");
      btn.setAttribute("aria-pressed", dark ? "true" : "false");
    });
  }

  applyTheme(currentTheme());

  document.addEventListener("click", function (e) {
    var btn = e.target.closest("[data-theme-toggle]");
    if (!btn) return;
    e.preventDefault();
    applyTheme(currentTheme() === "dark" ? "light" : "dark");
  });
})();
