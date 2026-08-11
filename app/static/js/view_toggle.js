(function () {
  "use strict";

  var STORAGE_KEY = "docmanager-view-mode";
  var cards = document.querySelectorAll(".table-card, .shared-files-card");
  var toggles = document.querySelectorAll(".view-toggle");
  if (!toggles.length) return;

  function normalize(mode) {
    return mode === "grid" ? "grid" : "list";
  }

  function readStored() {
    try {
      return normalize(localStorage.getItem(STORAGE_KEY));
    } catch (_err) {
      return "list";
    }
  }

  function save(mode) {
    try {
      localStorage.setItem(STORAGE_KEY, mode);
    } catch (_err) {
      // ignore
    }
  }

  function applyMode(mode) {
    mode = normalize(mode);
    cards.forEach(function (card) {
      card.classList.toggle("view-mode-grid", mode === "grid");
      card.classList.toggle("view-mode-list", mode === "list");
    });
    document.querySelectorAll(".view-toggle-btn").forEach(function (btn) {
      var active = btn.getAttribute("data-view") === mode;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }

  function closeAllCardMenus(except) {
    document.querySelectorAll(".file-card-menu").forEach(function (menu) {
      if (except && menu === except) return;
      var panel = menu.querySelector(".file-card-menu-panel");
      var btn = menu.querySelector(".file-card-menu-btn");
      if (panel) panel.hidden = true;
      if (btn) btn.setAttribute("aria-expanded", "false");
      menu.classList.remove("is-open");
    });
  }

  toggles.forEach(function (toggle) {
    toggle.querySelectorAll(".view-toggle-btn").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var mode = normalize(btn.getAttribute("data-view"));
        save(mode);
        applyMode(mode);
        closeAllCardMenus();
      });
    });
  });

  document.addEventListener("click", function (event) {
    var menuBtn = event.target.closest(".file-card-menu-btn");
    if (menuBtn) {
      event.preventDefault();
      event.stopPropagation();
      var menu = menuBtn.closest(".file-card-menu");
      var panel = menu && menu.querySelector(".file-card-menu-panel");
      if (!menu || !panel) return;
      var willOpen = panel.hidden;
      closeAllCardMenus();
      if (willOpen) {
        panel.hidden = false;
        menuBtn.setAttribute("aria-expanded", "true");
        menu.classList.add("is-open");
      }
      return;
    }

    if (!event.target.closest(".file-card-menu")) {
      closeAllCardMenus();
    }
  });

  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape") closeAllCardMenus();
  });

  applyMode(readStored());
})();
