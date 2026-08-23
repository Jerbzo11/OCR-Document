(function () {
  function debounce(fn, wait) {
    let timer = null;
    return function (...args) {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => fn.apply(this, args), wait);
    };
  }

  function ensureWrap(form) {
    if (!form) return null;
    if (form.parentElement && form.parentElement.classList.contains("search-suggest-wrap")) {
      return form.parentElement;
    }
    const wrap = document.createElement("div");
    wrap.className = "search-suggest-wrap";
    form.parentNode.insertBefore(wrap, form);
    wrap.appendChild(form);
    return wrap;
  }

  function bindSuggest(form) {
    if (!form) return;
    const input = form.querySelector('input[name="q"]');
    if (!input) return;

    const wrap = ensureWrap(form);
    if (!wrap) return;

    let list = wrap.querySelector(".search-suggest-list");
    if (!list) {
      list = document.createElement("div");
      list.className = "search-suggest-list";
      list.hidden = true;
      wrap.appendChild(list);
    }

    let activeIndex = -1;
    let currentItems = [];

    function hide() {
      list.hidden = true;
      list.innerHTML = "";
      activeIndex = -1;
      currentItems = [];
    }

    function highlight(index) {
      const buttons = list.querySelectorAll(".search-suggest-item");
      buttons.forEach((btn, i) => {
        btn.classList.toggle("is-active", i === index);
      });
      activeIndex = index;
    }

    function choose(item) {
      if (!item) return;
      input.value = item.value;
      hide();
      form.submit();
    }

    function render(items) {
      currentItems = items || [];
      if (!currentItems.length) {
        hide();
        return;
      }

      list.innerHTML = currentItems
        .map(function (item, index) {
          const kind =
            item.kind === "file"
              ? "Document"
              : item.kind === "folder"
                ? "Folder"
                : item.kind === "content"
                  ? "In file content"
                  : "Keyword";
          return (
            '<button type="button" class="search-suggest-item" data-index="' +
            index +
            '">' +
            '<span class="suggest-main">' +
            "<strong>" +
            escapeHtml(item.label) +
            "</strong>" +
            "<small>" +
            kind +
            "</small>" +
            "</span>" +
            '<span class="suggest-hint">Search</span>' +
            "</button>"
          );
        })
        .join("");
      list.hidden = false;
      activeIndex = -1;
    }

    function escapeHtml(value) {
      return String(value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }

    const fetchSuggestions = debounce(async function () {
      const q = input.value.trim();
      if (q.length < 1) {
        hide();
        return;
      }
      const scope = form.getAttribute("data-suggest-scope") || "all";
      const typeInput = form.querySelector('input[name="type"]');
      const type = (typeInput && typeInput.value) || "all";
      const folderInput = form.querySelector('input[name="folder"]');
      const folder = folderInput && folderInput.value ? folderInput.value : "";
      try {
        let url =
          "/api/search/suggest?q=" +
          encodeURIComponent(q) +
          "&scope=" +
          encodeURIComponent(scope) +
          "&type=" +
          encodeURIComponent(type);
        if (folder) {
          url += "&folder=" + encodeURIComponent(folder);
        }
        const res = await fetch(url, {
          headers: { Accept: "application/json" },
          credentials: "same-origin",
        });
        if (!res.ok) return;
        const data = await res.json();
        render(data.suggestions || []);
      } catch (_err) {
        hide();
      }
    }, 180);

    input.setAttribute("autocomplete", "off");
    input.addEventListener("input", fetchSuggestions);
    input.addEventListener("focus", fetchSuggestions);

    input.addEventListener("keydown", function (event) {
      if (list.hidden || !currentItems.length) return;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        highlight(Math.min(currentItems.length - 1, activeIndex + 1));
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        highlight(Math.max(0, activeIndex - 1));
      } else if (event.key === "Enter" && activeIndex >= 0) {
        event.preventDefault();
        choose(currentItems[activeIndex]);
      } else if (event.key === "Escape") {
        hide();
      }
    });

    list.addEventListener("mousedown", function (event) {
      const btn = event.target.closest(".search-suggest-item");
      if (!btn) return;
      event.preventDefault();
      const index = Number(btn.getAttribute("data-index"));
      choose(currentItems[index]);
    });

    document.addEventListener("click", function (event) {
      if (!wrap.contains(event.target)) hide();
    });
  }

  document.querySelectorAll("form.top-search, form.table-search").forEach(bindSuggest);
})();
