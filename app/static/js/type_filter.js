(function () {
  function closestForm(el) {
    const toolbar = el.closest(".table-toolbar");
    if (!toolbar) return null;
    return toolbar.querySelector("form.table-search");
  }

  function syncHiddenType(form, value) {
    if (!form) return;
    let input = form.querySelector('input[name="type"]');
    if (!input) {
      input = document.createElement("input");
      input.type = "hidden";
      input.name = "type";
      form.appendChild(input);
    }
    input.value = value || "all";
  }

  function navigateWithType(form, value) {
    if (!form) {
      const url = new URL(window.location.href);
      if (!value || value === "all") url.searchParams.delete("type");
      else url.searchParams.set("type", value);
      window.location.href = url.pathname + url.search;
      return;
    }
    syncHiddenType(form, value);
    form.submit();
  }

  function closeAll(except) {
    document.querySelectorAll("[data-type-filter]").forEach(function (root) {
      if (except && root === except) return;
      const menu = root.querySelector(".type-filter-menu");
      const btn = root.querySelector(".type-filter-trigger");
      if (menu) menu.hidden = true;
      if (btn) btn.setAttribute("aria-expanded", "false");
      root.classList.remove("is-open");
    });
  }

  document.querySelectorAll("[data-type-filter]").forEach(function (root) {
    const btn = root.querySelector(".type-filter-trigger");
    const menu = root.querySelector(".type-filter-menu");
    const form = closestForm(root);
    const current =
      (form &&
        form.querySelector('input[name="type"]') &&
        form.querySelector('input[name="type"]').value) ||
      "all";
    syncHiddenType(form, current);

    if (!btn || !menu) return;

    btn.addEventListener("click", function (event) {
      event.preventDefault();
      event.stopPropagation();
      const willOpen = menu.hidden;
      closeAll();
      if (willOpen) {
        menu.hidden = false;
        btn.setAttribute("aria-expanded", "true");
        root.classList.add("is-open");
      }
    });

    menu.addEventListener("click", function (event) {
      const option = event.target.closest(".type-filter-option");
      if (!option) return;
      event.preventDefault();
      event.stopPropagation();
      const value = option.getAttribute("data-type") || "all";
      const label = (option.textContent || "").trim();
      const labelEl = btn.querySelector(".type-filter-label");
      if (labelEl && label) labelEl.textContent = label;
      closeAll();
      navigateWithType(form, value);
    });
  });

  document.addEventListener("click", function () {
    closeAll();
  });

  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape") closeAll();
  });
})();
