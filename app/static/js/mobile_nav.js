(function () {
  "use strict";

  const shell = document.getElementById("app-shell");
  const sidebar = document.getElementById("app-sidebar");
  const backdrop = document.getElementById("sidebar-backdrop");
  const openBtn = document.getElementById("menu-toggle");
  const closeBtn = document.getElementById("sidebar-close");
  const searchToggle = document.getElementById("mobile-search-toggle");
  const searchPanel = document.getElementById("mobile-search-panel");

  if (!shell || !sidebar) return;

  function openSidebar() {
    shell.classList.add("sidebar-open");
    if (backdrop) backdrop.hidden = false;
    if (openBtn) openBtn.setAttribute("aria-expanded", "true");
    document.body.classList.add("drawer-open");
  }

  function closeSidebar() {
    shell.classList.remove("sidebar-open");
    if (backdrop) backdrop.hidden = true;
    if (openBtn) openBtn.setAttribute("aria-expanded", "false");
    document.body.classList.remove("drawer-open");
  }

  function toggleSearch() {
    if (!searchPanel || !searchToggle) return;
    const willOpen = searchPanel.hidden;
    searchPanel.hidden = !willOpen;
    searchToggle.setAttribute("aria-expanded", willOpen ? "true" : "false");
    if (willOpen) {
      const input = searchPanel.querySelector('input[name="q"]');
      if (input) {
        window.setTimeout(function () {
          input.focus();
        }, 0);
      }
    }
  }

  if (openBtn) openBtn.addEventListener("click", openSidebar);
  if (closeBtn) closeBtn.addEventListener("click", closeSidebar);
  if (backdrop) backdrop.addEventListener("click", closeSidebar);
  if (searchToggle) searchToggle.addEventListener("click", toggleSearch);

  document.addEventListener("keydown", function (event) {
    if (event.key !== "Escape") return;
    closeSidebar();
    if (searchPanel && !searchPanel.hidden) {
      searchPanel.hidden = true;
      if (searchToggle) searchToggle.setAttribute("aria-expanded", "false");
    }
  });

  sidebar.querySelectorAll("a.nav-item").forEach(function (link) {
    link.addEventListener("click", closeSidebar);
  });
})();
