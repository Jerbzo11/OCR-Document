/**
 * DocManager built-in editors (no Google Drive / MS Online dependency).
 * Simplified Word / Excel / PPT / PDF / TXT / Image style UIs.
 */
(function () {
  "use strict";

  function el(tag, className, html) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (html != null) node.innerHTML = html;
    return node;
  }

  function toolBtn(label, opts) {
    opts = opts || {};
    const btn = el("button", "oe-tool" + (opts.active ? " is-active" : ""));
    btn.type = "button";
    btn.textContent = label;
    if (opts.title) btn.title = opts.title;
    if (opts.html) btn.innerHTML = opts.html;
    return btn;
  }

  function makeHistory(limit) {
    const stack = [];
    let index = -1;
    return {
      push: function (value) {
        stack.splice(index + 1);
        stack.push(value);
        if (stack.length > (limit || 40)) stack.shift();
        index = stack.length - 1;
      },
      undo: function () {
        if (index <= 0) return null;
        index -= 1;
        return stack[index];
      },
      redo: function () {
        if (index >= stack.length - 1) return null;
        index += 1;
        return stack[index];
      },
    };
  }

  /** Snapshot undo/redo for HTML-based editors (body + overlays). */
  function createDomHistory(capture, restore, limit) {
    const stack = [];
    let index = -1;
    let quiet = false;
    let timer = null;
    const max = limit || 50;

    function push(force) {
      if (quiet) return;
      let snap;
      try {
        snap = capture();
      } catch (_e) {
        return;
      }
      const key = JSON.stringify(snap);
      if (!force && index >= 0 && stack[index] === key) return;
      stack.splice(index + 1);
      stack.push(key);
      if (stack.length > max) {
        stack.shift();
      }
      index = stack.length - 1;
    }

    function schedulePush() {
      if (quiet) return;
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(function () {
        timer = null;
        push(false);
      }, 400);
    }

    function undo() {
      if (timer) {
        window.clearTimeout(timer);
        timer = null;
        push(false);
      }
      if (index <= 0) return false;
      index -= 1;
      quiet = true;
      try {
        restore(JSON.parse(stack[index]));
      } finally {
        quiet = false;
      }
      return true;
    }

    function redo() {
      if (timer) {
        window.clearTimeout(timer);
        timer = null;
        push(false);
      }
      if (index < 0 || index >= stack.length - 1) return false;
      index += 1;
      quiet = true;
      try {
        restore(JSON.parse(stack[index]));
      } finally {
        quiet = false;
      }
      return true;
    }

    push(true);
    return {
      push: push,
      schedulePush: schedulePush,
      undo: undo,
      redo: redo,
      canUndo: function () {
        return index > 0;
      },
      canRedo: function () {
        return index >= 0 && index < stack.length - 1;
      },
    };
  }

  function shell(root, themeClass, title) {
    root.innerHTML = "";
    const wrap = el("div", "oe-shell " + (themeClass || ""));
    const top = el("div", "oe-topbar");
    top.appendChild(el("div", "oe-app-badge", title || "Editor"));
    const ribbon = el("div", "oe-ribbon");
    const stage = el("div", "oe-stage");
    wrap.appendChild(top);
    wrap.appendChild(ribbon);
    wrap.appendChild(stage);
    root.appendChild(wrap);
    return { wrap: wrap, top: top, ribbon: ribbon, stage: stage };
  }

  /* ===================== TXT (VS Code / Notepad++ style) ===================== */
  function mountTxt(root, toolbar, payload, onDirty) {
    toolbar.hidden = true;
    const ui = shell(root, "oe-txt", "Text Editor");
    const undoBtn = toolBtn("Undo", { title: "Undo (Ctrl+Z)" });
    const redoBtn = toolBtn("Redo", { title: "Redo (Ctrl+Y)" });
    ui.ribbon.appendChild(undoBtn);
    ui.ribbon.appendChild(redoBtn);
    ui.ribbon.appendChild(el("span", "oe-hint", "Ctrl+S · Ctrl+Z · Ctrl+Y · select with mouse or touch"));

    const body = el("div", "oe-txt-body");
    const gutter = el("div", "oe-txt-gutter");
    const area = el("textarea", "oe-txt-area");
    area.value = payload.text || "";
    area.spellcheck = true;
    body.appendChild(gutter);
    body.appendChild(area);
    ui.stage.appendChild(body);

    function syncGutter() {
      const lines = String(area.value || "").split("\n").length;
      let html = "";
      for (let i = 1; i <= Math.max(lines, 1); i += 1) html += "<div>" + i + "</div>";
      gutter.innerHTML = html;
      gutter.scrollTop = area.scrollTop;
    }
    syncGutter();

    const history = makeHistory(60);
    history.push(area.value);
    let last = area.value;
    let debounce = null;

    function pushIfChanged() {
      if (area.value === last) return;
      history.push(area.value);
      last = area.value;
    }

    area.addEventListener("input", function () {
      syncGutter();
      onDirty(true);
      if (debounce) window.clearTimeout(debounce);
      debounce = window.setTimeout(function () {
        debounce = null;
        pushIfChanged();
      }, 400);
    });
    area.addEventListener("scroll", function () {
      gutter.scrollTop = area.scrollTop;
    });

    function doUndo() {
      if (debounce) {
        window.clearTimeout(debounce);
        debounce = null;
        pushIfChanged();
      }
      const v = history.undo();
      if (v == null) return;
      area.value = v;
      last = v;
      syncGutter();
      onDirty(true);
    }
    function doRedo() {
      if (debounce) {
        window.clearTimeout(debounce);
        debounce = null;
      }
      const v = history.redo();
      if (v == null) return;
      area.value = v;
      last = v;
      syncGutter();
      onDirty(true);
    }
    undoBtn.addEventListener("click", doUndo);
    redoBtn.addEventListener("click", doRedo);

    return {
      destroy: function () {},
      getPayload: function () {
        return { kind: "txt", text: area.value };
      },
      undo: doUndo,
      redo: doRedo,
    };
  }

  /* Image select / resize / drag / delete for Word editor */
  function clearImgSelection(scope) {
    (scope || document)
      .querySelectorAll(".oe-img-box.is-selected")
      .forEach(function (box) {
        box.classList.remove("is-selected");
      });
  }

  function updateImgSizeBadge(box) {
    const img = box.querySelector("img");
    const badge = box.querySelector(".oe-img-size");
    if (!img || !badge) return;
    const w = Math.round(img.getBoundingClientRect().width || img.width || 0);
    badge.textContent = w ? w + "px" : "";
  }

  function setImgWidth(img, widthPx) {
    const w = Math.max(40, Math.min(1200, Math.round(widthPx)));
    img.style.width = w + "px";
    img.style.height = "auto";
    img.setAttribute("width", String(w));
    img.removeAttribute("height");
    const box = img.closest(".oe-img-box");
    if (box) {
      box.style.width = w + "px";
      updateImgSizeBadge(box);
    }
  }

  function ensureImgBox(img) {
    if (img.parentElement && img.parentElement.classList.contains("oe-img-box")) {
      return img.parentElement;
    }
    const box = el("span", "oe-img-box");
    box.contentEditable = "false";
    img.classList.add("oe-inline-img");
    if (img.parentNode) img.parentNode.insertBefore(box, img);
    box.appendChild(img);
    ["nw", "ne", "sw", "se"].forEach(function (dir) {
      const handle = el("span", "oe-img-handle oe-img-handle-" + dir);
      handle.dataset.dir = dir;
      box.appendChild(handle);
    });
    box.appendChild(el("span", "oe-img-size"));
    updateImgSizeBadge(box);
    return box;
  }

  function bindImageTools(body, layer, onDirty, onCommit) {
    let selected = null;
    let dragging = null;
    let resizing = null;
    let menuEl = null;
    const commit = typeof onCommit === "function" ? onCommit : onDirty;

    function hideMenu() {
      if (menuEl) {
        menuEl.remove();
        menuEl = null;
      }
    }

    function clearSelection() {
      clearImgSelection(body);
      clearImgSelection(layer);
      selected = null;
      hideMenu();
    }

    function selectBox(box) {
      clearSelection();
      if (!box) return;
      box.classList.add("is-selected");
      selected = box;
      updateImgSizeBadge(box);
    }

    function showMenu(x, y, box) {
      hideMenu();
      menuEl = el("div", "oe-shape-menu");
      [
        {
          label: "Delete image",
          action: function () {
            if (selected === box) selected = null;
            box.remove();
            commit();
          },
        },
        {
          label: "Smaller",
          action: function () {
            const img = box.querySelector("img");
            if (!img) return;
            setImgWidth(img, (img.getBoundingClientRect().width || 320) * 0.85);
            commit();
          },
        },
        {
          label: "Larger",
          action: function () {
            const img = box.querySelector("img");
            if (!img) return;
            setImgWidth(img, (img.getBoundingClientRect().width || 320) * 1.15);
            commit();
          },
        },
      ].forEach(function (item) {
        const btn = el("button", "oe-shape-menu-item");
        btn.type = "button";
        btn.textContent = item.label;
        btn.addEventListener("click", function (e) {
          e.preventDefault();
          e.stopPropagation();
          hideMenu();
          item.action();
        });
        menuEl.appendChild(btn);
      });
      document.body.appendChild(menuEl);
      const rect = menuEl.getBoundingClientRect();
      menuEl.style.left = Math.min(x, window.innerWidth - rect.width - 8) + "px";
      menuEl.style.top = Math.min(y, window.innerHeight - rect.height - 8) + "px";
    }

    function promoteToLayer(box) {
      if (!layer || box.parentElement === layer) return box;
      const layerRect = layer.getBoundingClientRect();
      const boxRect = box.getBoundingClientRect();
      const left = boxRect.left - layerRect.left;
      const top = boxRect.top - layerRect.top;
      const width = boxRect.width;
      box.classList.add("oe-img-float");
      box.style.position = "absolute";
      box.style.left = Math.max(0, left) + "px";
      box.style.top = Math.max(0, top) + "px";
      box.style.width = Math.max(40, width) + "px";
      box.style.margin = "0";
      box.style.zIndex = "32";
      layer.appendChild(box);
      const img = box.querySelector("img");
      if (img) setImgWidth(img, width);
      return box;
    }

    function onPointerMove(evt) {
      if (dragging) {
        evt.preventDefault();
        const bounds = layer.getBoundingClientRect();
        let left = evt.clientX - bounds.left - dragging.ox;
        let top = evt.clientY - bounds.top - dragging.oy;
        left = Math.max(0, Math.min(left, Math.max(0, layer.clientWidth - dragging.box.offsetWidth)));
        top = Math.max(0, Math.min(top, Math.max(0, layer.clientHeight - dragging.box.offsetHeight)));
        dragging.box.style.left = left + "px";
        dragging.box.style.top = top + "px";
        onDirty(true);
        return;
      }
      if (resizing) {
        evt.preventDefault();
        const dx = evt.clientX - resizing.startX;
        let next = resizing.startW;
        if (resizing.dir === "ne" || resizing.dir === "se") next = resizing.startW + dx;
        else next = resizing.startW - dx;
        setImgWidth(resizing.img, next);
        onDirty(true);
      }
    }

    function onPointerUp() {
      const did = !!(dragging || resizing);
      dragging = null;
      resizing = null;
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      if (did) commit();
    }

    function wireBox(box) {
      if (box.dataset.wired === "1") return;
      box.dataset.wired = "1";
      box.contentEditable = "false";

      box.addEventListener(
        "pointerdown",
        function (evt) {
          if (evt.button != null && evt.button !== 0) return;
          const handle = evt.target.closest(".oe-img-handle");
          const img = box.querySelector("img");
          if (!img) return;

          if (handle) {
            evt.preventDefault();
            evt.stopPropagation();
            selectBox(box);
            resizing = {
              img: img,
              dir: handle.dataset.dir || "se",
              startX: evt.clientX,
              startW: img.getBoundingClientRect().width || img.width || 200,
            };
            window.addEventListener("pointermove", onPointerMove);
            window.addEventListener("pointerup", onPointerUp);
            return;
          }

          evt.preventDefault();
          evt.stopPropagation();
          selectBox(promoteToLayer(box));
          const bounds = box.getBoundingClientRect();
          dragging = {
            box: box,
            ox: evt.clientX - bounds.left,
            oy: evt.clientY - bounds.top,
          };
          window.addEventListener("pointermove", onPointerMove);
          window.addEventListener("pointerup", onPointerUp);
        },
        true
      );

      box.addEventListener("contextmenu", function (evt) {
        evt.preventDefault();
        evt.stopPropagation();
        selectBox(promoteToLayer(box));
        showMenu(evt.clientX, evt.clientY, box);
      });

      box.addEventListener("click", function (evt) {
        evt.preventDefault();
        evt.stopPropagation();
        selectBox(box);
      });
    }

    function enhanceAll() {
      body.querySelectorAll("img").forEach(function (img) {
        if (img.closest(".oe-shape-box")) return;
        if (img.closest(".oe-shape-layer") && img.closest(".oe-img-box")) return;
        img.classList.add("oe-inline-img");
        const box = ensureImgBox(img);
        wireBox(box);
        if (img.getAttribute("data-abs") === "1" && layer) {
          const left = parseFloat(img.getAttribute("data-pos-left") || "0");
          const top = parseFloat(img.getAttribute("data-pos-top") || "0");
          box.classList.add("oe-img-float");
          box.style.position = "absolute";
          box.style.left = (isNaN(left) ? 0 : Math.max(0, left)) + "px";
          box.style.top = (isNaN(top) ? 0 : Math.max(0, top)) + "px";
          box.style.margin = "0";
          box.style.zIndex = "32";
          const wAttr = parseFloat(img.getAttribute("width") || "0");
          const wStyle = parseFloat((img.style.width || "").replace("px", ""));
          const width = wAttr || wStyle || box.getBoundingClientRect().width || 0;
          if (width > 0) {
            box.style.width = Math.round(width) + "px";
            setImgWidth(img, width);
          }
          if (box.parentElement !== layer) layer.appendChild(box);
        } else if (!img.style.width && img.naturalWidth) {
          const w = Math.min(img.naturalWidth, body.clientWidth || 640);
          if (w > 0) setImgWidth(img, Math.min(w, 520));
        }
      });
      layer.querySelectorAll(".oe-img-box").forEach(wireBox);
    }

    enhanceAll();
    const mo = new MutationObserver(function () {
      enhanceAll();
    });
    mo.observe(body, { childList: true, subtree: true });

    document.addEventListener("mousedown", function (evt) {
      if (menuEl && !menuEl.contains(evt.target)) hideMenu();
      if (
        !evt.target.closest(".oe-img-box") &&
        !evt.target.closest(".oe-shape-menu") &&
        !evt.target.closest(".oe-rib-btn")
      ) {
        // keep selection if clicking shape
        if (!evt.target.closest(".oe-shape-box")) clearSelection();
      }
    });

    return {
      enhance: enhanceAll,
      selected: function () {
        return selected;
      },
      deleteSelected: function () {
        if (!selected) return false;
        selected.remove();
        selected = null;
        hideMenu();
        commit();
        return true;
      },
      clearSelection: clearSelection,
      rewireAll: function () {
        layer.querySelectorAll(".oe-img-box").forEach(function (box) {
          box.dataset.wired = "0";
          wireBox(box);
        });
        body.querySelectorAll(".oe-img-box").forEach(function (box) {
          box.dataset.wired = "0";
          wireBox(box);
        });
        selected = null;
      },
      flattenForSave: function (docBody) {
        layer.querySelectorAll(".oe-img-box").forEach(function (box) {
          const img = box.querySelector("img");
          if (!img) return;
          const copy = img.cloneNode(true);
          const left = parseFloat(box.style.left);
          const top = parseFloat(box.style.top);
          const rect = box.getBoundingClientRect();
          const w = Math.round(rect.width || box.offsetWidth || 0);
          const h = Math.round(rect.height || box.offsetHeight || 0);
          if (w > 0) {
            copy.style.width = w + "px";
            copy.setAttribute("width", String(w));
          }
          if (h > 0) {
            copy.style.height = h + "px";
            copy.setAttribute("data-pos-height", String(h));
          }
          if (!isNaN(left) && !isNaN(top)) {
            copy.setAttribute("data-pos-left", String(Math.round(left)));
            copy.setAttribute("data-pos-top", String(Math.round(top)));
            copy.setAttribute("data-abs", "1");
          }
          const p = document.createElement("p");
          p.appendChild(copy);
          docBody.appendChild(p);
        });
      },
      wrapSelected: function (imgHtmlSrc) {
        return (
          '<span class="oe-img-box is-selected" contenteditable="false">' +
          '<img class="oe-inline-img" src="' +
          imgHtmlSrc +
          '" alt="image" style="width:320px;height:auto;">' +
          '<span class="oe-img-handle oe-img-handle-nw" data-dir="nw"></span>' +
          '<span class="oe-img-handle oe-img-handle-ne" data-dir="ne"></span>' +
          '<span class="oe-img-handle oe-img-handle-sw" data-dir="sw"></span>' +
          '<span class="oe-img-handle oe-img-handle-se" data-dir="se"></span>' +
          '<span class="oe-img-size">320px</span>' +
          "</span>"
        );
      },
      destroy: function () {
        mo.disconnect();
        hideMenu();
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
      },
    };
  }

  /* Draggable colored shapes for Word editor */
  function bindShapeTools(scope, onDirty, onCommit) {
    let selected = null;
    let dragging = null;
    let resizing = null;
    let menuEl = null;
    const commit = typeof onCommit === "function" ? onCommit : onDirty;

    const SHAPES = [
      { id: "rect", label: "Rectangle" },
      { id: "round", label: "Rounded" },
      { id: "circle", label: "Circle" },
      { id: "ellipse", label: "Ellipse" },
      { id: "triangle", label: "Triangle" },
      { id: "diamond", label: "Diamond" },
      { id: "arrow-right", label: "Arrow →" },
      { id: "arrow-left", label: "Arrow ←" },
      { id: "chevron", label: "Chevron" },
      { id: "star", label: "Star" },
      { id: "hexagon", label: "Hexagon" },
      { id: "callout", label: "Callout" },
    ];

    function ensureRelative() {
      const cs = window.getComputedStyle(scope);
      if (cs.position === "static") scope.style.position = "relative";
    }

    function clearSelection() {
      scope.querySelectorAll(".oe-shape-box.is-selected").forEach(function (n) {
        n.classList.remove("is-selected");
      });
      selected = null;
      hideMenu();
    }

    function selectBox(box) {
      clearSelection();
      if (!box) return;
      box.classList.add("is-selected");
      selected = box;
    }

    function hideMenu() {
      if (menuEl) {
        menuEl.remove();
        menuEl = null;
      }
    }

    function showMenu(x, y, box) {
      hideMenu();
      menuEl = el("div", "oe-shape-menu");
      const items = [
        {
          label: "Add / Edit text",
          action: function () {
            enableText(box, true);
          },
        },
        {
          label: "Fill color…",
          action: function () {
            pickColor(box, "fill");
          },
        },
        {
          label: "Border color…",
          action: function () {
            pickColor(box, "border");
          },
        },
        {
          label: "Delete shape",
          action: function () {
            if (selected === box) selected = null;
            box.remove();
            commit();
          },
        },
      ];
      items.forEach(function (item) {
        const btn = el("button", "oe-shape-menu-item");
        btn.type = "button";
        btn.textContent = item.label;
        btn.addEventListener("click", function (e) {
          e.preventDefault();
          hideMenu();
          item.action();
        });
        menuEl.appendChild(btn);
      });
      document.body.appendChild(menuEl);
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const rect = menuEl.getBoundingClientRect();
      menuEl.style.left = Math.min(x, vw - rect.width - 8) + "px";
      menuEl.style.top = Math.min(y, vh - rect.height - 8) + "px";
    }

    function shapeEl(box) {
      return box.querySelector(".oe-shape");
    }

    function textEl(box) {
      return box.querySelector(".oe-shape-text");
    }

    function enableText(box, focus) {
      const t = textEl(box);
      if (!t) return;
      t.hidden = false;
      t.contentEditable = "true";
      if (!t.textContent || t.dataset.empty === "1") {
        t.textContent = "";
        t.dataset.empty = "0";
        t.setAttribute("data-placeholder", "Type here");
      }
      if (focus) {
        t.focus();
        const range = document.createRange();
        range.selectNodeContents(t);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
      onDirty(true);
    }

    function pickColor(box, kind) {
      const input = document.createElement("input");
      input.type = "color";
      const shape = shapeEl(box);
      if (!shape) return;
      input.value =
        kind === "border"
          ? rgbToHex(shape.style.borderColor || "#1d4ed8")
          : rgbToHex(shape.style.backgroundColor || "#60a5fa");
      input.style.position = "fixed";
      input.style.left = "-9999px";
      document.body.appendChild(input);
      input.addEventListener("input", function () {
        if (kind === "border") {
          shape.style.borderColor = input.value;
          box.dataset.border = input.value;
        } else {
          shape.style.backgroundColor = input.value;
          box.dataset.fill = input.value;
        }
        onDirty(true);
      });
      input.addEventListener("change", function () {
        commit();
        input.remove();
      });
      input.click();
    }

    function rgbToHex(value) {
      if (!value) return "#60a5fa";
      if (value[0] === "#") return value.length === 4
        ? "#" + value[1] + value[1] + value[2] + value[2] + value[3] + value[3]
        : value;
      const m = String(value).match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
      if (!m) return "#60a5fa";
      return (
        "#" +
        [m[1], m[2], m[3]]
          .map(function (n) {
            const h = Number(n).toString(16);
            return h.length === 1 ? "0" + h : h;
          })
          .join("")
      );
    }

    function attachShapeBox(box) {
      if (box.dataset.shapeWired === "1") return;
      box.dataset.shapeWired = "1";
      box.contentEditable = "false";

      const text = textEl(box);
      if (text && text.dataset.inputWired !== "1") {
        text.dataset.inputWired = "1";
        text.addEventListener("input", function () {
          text.dataset.empty = text.textContent.trim() ? "0" : "1";
          onDirty(true);
        });
      }

      box.addEventListener(
        "pointerdown",
        function (evt) {
          if (evt.button != null && evt.button !== 0) return;
          const handle = evt.target.closest(".oe-shape-handle");
          if (handle) {
            evt.preventDefault();
            evt.stopPropagation();
            selectBox(box);
            resizing = {
              box: box,
              dir: handle.dataset.dir || "se",
              startX: evt.clientX,
              startY: evt.clientY,
              startW: box.offsetWidth,
              startH: box.offsetHeight,
              startL: box.offsetLeft,
              startT: box.offsetTop,
            };
            window.addEventListener("pointermove", onPointerMove);
            window.addEventListener("pointerup", onPointerUp);
            return;
          }
          if (evt.target.closest(".oe-shape-text")) {
            selectBox(box);
            evt.stopPropagation();
            return;
          }
          evt.preventDefault();
          evt.stopPropagation();
          selectBox(box);
          const bounds = box.getBoundingClientRect();
          dragging = {
            box: box,
            ox: evt.clientX - bounds.left,
            oy: evt.clientY - bounds.top,
          };
          window.addEventListener("pointermove", onPointerMove);
          window.addEventListener("pointerup", onPointerUp);
        },
        true
      );
      box.addEventListener("contextmenu", function (evt) {
        evt.preventDefault();
        evt.stopPropagation();
        selectBox(box);
        showMenu(evt.clientX, evt.clientY, box);
      });
      box.addEventListener("click", function (evt) {
        evt.preventDefault();
        evt.stopPropagation();
        selectBox(box);
      });
    }

    function insertShape(type, fill) {
      ensureRelative();
      const color = fill || "#60a5fa";
      const border = "#1d4ed8";
      const box = el("div", "oe-shape-box");
      box.dataset.shape = type;
      box.dataset.fill = color;
      box.dataset.border = border;
      const isRound = type === "circle";
      box.style.width = isRound ? "110px" : type === "ellipse" ? "150px" : "140px";
      box.style.height = isRound ? "110px" : type === "ellipse" ? "90px" : "90px";
      box.style.left = Math.max(16, (scope.clientWidth || 400) / 2 - 70) + "px";
      box.style.top = Math.max(16, (scope.scrollTop || 0) + 48) + "px";

      const shape = el("div", "oe-shape oe-shape-" + type);
      shape.style.backgroundColor = color;
      shape.style.borderColor = border;

      const text = el("div", "oe-shape-text");
      text.contentEditable = "true";
      text.hidden = true;
      text.dataset.empty = "1";
      shape.appendChild(text);
      box.appendChild(shape);

      ["nw", "ne", "sw", "se"].forEach(function (dir) {
        const h = el("span", "oe-shape-handle oe-shape-handle-" + dir);
        h.dataset.dir = dir;
        box.appendChild(h);
      });

      scope.appendChild(box);
      attachShapeBox(box);
      selectBox(box);
      commit();
      return box;
    }

    function onPointerMove(evt) {
      if (dragging) {
        evt.preventDefault();
        const bounds = scope.getBoundingClientRect();
        let left = evt.clientX - bounds.left - dragging.ox + scope.scrollLeft;
        let top = evt.clientY - bounds.top - dragging.oy + scope.scrollTop;
        left = Math.max(0, Math.min(left, scope.scrollWidth - dragging.box.offsetWidth));
        top = Math.max(0, Math.min(top, Math.max(scope.scrollHeight, scope.clientHeight) - dragging.box.offsetHeight));
        dragging.box.style.left = left + "px";
        dragging.box.style.top = top + "px";
        onDirty(true);
        return;
      }
      if (resizing) {
        evt.preventDefault();
        const dx = evt.clientX - resizing.startX;
        const dy = evt.clientY - resizing.startY;
        let w = resizing.startW;
        let h = resizing.startH;
        let left = resizing.startL;
        let top = resizing.startT;
        const dir = resizing.dir;
        if (dir.indexOf("e") >= 0) w = resizing.startW + dx;
        if (dir.indexOf("s") >= 0) h = resizing.startH + dy;
        if (dir.indexOf("w") >= 0) {
          w = resizing.startW - dx;
          left = resizing.startL + dx;
        }
        if (dir.indexOf("n") >= 0) {
          h = resizing.startH - dy;
          top = resizing.startT + dy;
        }
        w = Math.max(40, w);
        h = Math.max(40, h);
        resizing.box.style.width = w + "px";
        resizing.box.style.height = h + "px";
        resizing.box.style.left = Math.max(0, left) + "px";
        resizing.box.style.top = Math.max(0, top) + "px";
        onDirty(true);
      }
    }

    function onPointerUp() {
      const did = !!(dragging || resizing);
      dragging = null;
      resizing = null;
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      if (did) commit();
    }

    scope.addEventListener(
      "pointerdown",
      function (evt) {
        const box = evt.target.closest(".oe-shape-box");
        if (!box || !scope.contains(box)) return;
        // already handled by direct box listeners; keep as fallback with capture
      },
      true
    );
    function pathRoundRect(ctx, x, y, w, h, r) {
      const radius = Math.max(0, Math.min(r, w / 2, h / 2));
      if (typeof ctx.roundRect === "function") {
        ctx.roundRect(x, y, w, h, radius);
        return;
      }
      ctx.moveTo(x + radius, y);
      ctx.arcTo(x + w, y, x + w, y + h, radius);
      ctx.arcTo(x + w, y + h, x, y + h, radius);
      ctx.arcTo(x, y + h, x, y, radius);
      ctx.arcTo(x, y, x + w, y, radius);
      ctx.closePath();
    }

    function drawShapePath(ctx, type, w, h, fill, border) {
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = fill || "#60a5fa";
      ctx.strokeStyle = border || "#1d4ed8";
      ctx.lineWidth = 3;
      ctx.lineJoin = "round";
      const pad = 3;
      const x = pad;
      const y = pad;
      const rw = w - pad * 2;
      const rh = h - pad * 2;
      ctx.beginPath();
      if (type === "circle" || type === "ellipse") {
        ctx.ellipse(w / 2, h / 2, rw / 2, rh / 2, 0, 0, Math.PI * 2);
      } else if (type === "round") {
        pathRoundRect(ctx, x, y, rw, rh, Math.min(18, rw / 4, rh / 4));
      } else if (type === "triangle") {
        ctx.moveTo(w / 2, y);
        ctx.lineTo(x + rw, y + rh);
        ctx.lineTo(x, y + rh);
        ctx.closePath();
      } else if (type === "diamond") {
        ctx.moveTo(w / 2, y);
        ctx.lineTo(x + rw, h / 2);
        ctx.lineTo(w / 2, y + rh);
        ctx.lineTo(x, h / 2);
        ctx.closePath();
      } else if (type === "arrow-right") {
        ctx.moveTo(x, y + rh * 0.25);
        ctx.lineTo(x + rw * 0.55, y + rh * 0.25);
        ctx.lineTo(x + rw * 0.55, y);
        ctx.lineTo(x + rw, h / 2);
        ctx.lineTo(x + rw * 0.55, y + rh);
        ctx.lineTo(x + rw * 0.55, y + rh * 0.75);
        ctx.lineTo(x, y + rh * 0.75);
        ctx.closePath();
      } else if (type === "arrow-left") {
        ctx.moveTo(x + rw, y + rh * 0.25);
        ctx.lineTo(x + rw * 0.45, y + rh * 0.25);
        ctx.lineTo(x + rw * 0.45, y);
        ctx.lineTo(x, h / 2);
        ctx.lineTo(x + rw * 0.45, y + rh);
        ctx.lineTo(x + rw * 0.45, y + rh * 0.75);
        ctx.lineTo(x + rw, y + rh * 0.75);
        ctx.closePath();
      } else if (type === "chevron") {
        ctx.moveTo(x, y);
        ctx.lineTo(x + rw * 0.7, y);
        ctx.lineTo(x + rw, h / 2);
        ctx.lineTo(x + rw * 0.7, y + rh);
        ctx.lineTo(x, y + rh);
        ctx.lineTo(x + rw * 0.3, h / 2);
        ctx.closePath();
      } else if (type === "star") {
        const cx = w / 2;
        const cy = h / 2;
        const spikes = 5;
        const outer = Math.min(rw, rh) / 2;
        const inner = outer * 0.45;
        let rot = -Math.PI / 2;
        const step = Math.PI / spikes;
        ctx.moveTo(cx + Math.cos(rot) * outer, cy + Math.sin(rot) * outer);
        for (let i = 0; i < spikes; i += 1) {
          ctx.lineTo(cx + Math.cos(rot) * outer, cy + Math.sin(rot) * outer);
          rot += step;
          ctx.lineTo(cx + Math.cos(rot) * inner, cy + Math.sin(rot) * inner);
          rot += step;
        }
        ctx.closePath();
      } else if (type === "hexagon") {
        const cx = w / 2;
        const cy = h / 2;
        for (let i = 0; i < 6; i += 1) {
          const a = (Math.PI / 3) * i - Math.PI / 6;
          const px = cx + (rw / 2) * Math.cos(a);
          const py = cy + (rh / 2) * Math.sin(a);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
      } else if (type === "callout") {
        const bh = rh * 0.72;
        pathRoundRect(ctx, x, y, rw, bh, 12);
        ctx.moveTo(x + rw * 0.22, y + bh);
        ctx.lineTo(x + rw * 0.18, y + rh);
        ctx.lineTo(x + rw * 0.4, y + bh);
      } else {
        ctx.rect(x, y, rw, rh);
      }
      ctx.fill();
      ctx.stroke();
    }

    function rasterizeBox(box) {
      const w = Math.max(40, box.offsetWidth);
      const h = Math.max(40, box.offsetHeight);
      const canvas = document.createElement("canvas");
      canvas.width = w * 2;
      canvas.height = h * 2;
      const ctx = canvas.getContext("2d");
      ctx.scale(2, 2);
      drawShapePath(
        ctx,
        box.dataset.shape || "rect",
        w,
        h,
        box.dataset.fill || "#60a5fa",
        box.dataset.border || "#1d4ed8"
      );
      const t = textEl(box);
      const label = t && !t.hidden ? (t.textContent || "").trim() : "";
      if (label) {
        ctx.fillStyle = "#0f172a";
        ctx.font = "600 14px DM Sans, Segoe UI, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const lines = label.split(/\n/).slice(0, 4);
        const startY = h / 2 - ((lines.length - 1) * 16) / 2;
        lines.forEach(function (line, i) {
          ctx.fillText(line.slice(0, 40), w / 2, startY + i * 16, w - 16);
        });
      }
      return canvas.toDataURL("image/png");
    }

    return {
      shapes: SHAPES,
      insert: insertShape,
      selected: function () {
        return selected;
      },
      setFill: function (color) {
        if (!selected) return;
        const shape = shapeEl(selected);
        if (!shape) return;
        shape.style.backgroundColor = color;
        selected.dataset.fill = color;
        commit();
      },
      setBorder: function (color) {
        if (!selected) return;
        const shape = shapeEl(selected);
        if (!shape) return;
        shape.style.borderColor = color;
        selected.dataset.border = color;
        commit();
      },
      addTextToSelected: function () {
        if (!selected) return;
        enableText(selected, true);
        commit();
      },
      deleteSelected: function () {
        if (!selected) return false;
        selected.remove();
        selected = null;
        hideMenu();
        commit();
        return true;
      },
      clearSelection: clearSelection,
      rewireAll: function () {
        scope.querySelectorAll(".oe-shape-box").forEach(function (box) {
          attachShapeBox(box);
        });
        selected = null;
      },
      flattenForSave: function (docBody) {
        const liveBoxes = scope.querySelectorAll(".oe-shape-box");
        Array.prototype.slice.call(liveBoxes).forEach(function (live) {
          try {
            const dataUrl = rasterizeBox(live);
            const img = document.createElement("img");
            img.className = "oe-inline-img";
            img.alt = "shape";
            img.src = dataUrl;
            const w = Math.round(live.offsetWidth || 0);
            const h = Math.round(live.offsetHeight || 0);
            const left = parseFloat(live.style.left);
            const top = parseFloat(live.style.top);
            const leftPx = !isNaN(left) ? left : live.offsetLeft || 0;
            const topPx = !isNaN(top) ? top : live.offsetTop || 0;
            if (w > 0) {
              img.style.width = w + "px";
              img.setAttribute("width", String(w));
            }
            if (h > 0) {
              img.style.height = h + "px";
              img.setAttribute("data-pos-height", String(h));
            }
            img.setAttribute("data-pos-left", String(Math.round(leftPx)));
            img.setAttribute("data-pos-top", String(Math.round(topPx)));
            img.setAttribute("data-abs", "1");
            const p = document.createElement("p");
            p.appendChild(img);
            docBody.appendChild(p);
          } catch (_e) {
            const t = textEl(live);
            if (t && t.textContent) {
              const p = document.createElement("p");
              p.textContent = t.textContent;
              docBody.appendChild(p);
            }
          }
        });
      },
      destroy: function () {
        hideMenu();
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
      },
    };
  }

  /* ===================== Word table insert + context tools ===================== */
  function buildTableHtml(rows, cols) {
    const rCount = Math.max(1, Math.min(20, rows || 3));
    const cCount = Math.max(1, Math.min(20, cols || 3));
    let html = '<table class="oe-inline-table"><tbody>';
    for (let r = 0; r < rCount; r += 1) {
      html += "<tr>";
      for (let c = 0; c < cCount; c += 1) html += "<td><br></td>";
      html += "</tr>";
    }
    html += "</tbody></table><p><br></p>";
    return html;
  }

  function showTableSizePicker(anchorBtn, onPick) {
    document.querySelectorAll(".oe-table-picker").forEach(function (n) {
      n.remove();
    });
    const maxR = 8;
    const maxC = 10;
    const picker = el("div", "oe-table-picker");
    const label = el("div", "oe-table-picker-label", "Insert Table");
    const grid = el("div", "oe-table-picker-grid");
    grid.style.gridTemplateColumns = "repeat(" + maxC + ", 18px)";
    let hoverR = 0;
    let hoverC = 0;
    const cells = [];

    function paint() {
      label.textContent =
        hoverR && hoverC ? hoverR + " × " + hoverC + " Table" : "Insert Table";
      cells.forEach(function (cell) {
        const r = Number(cell.dataset.r);
        const c = Number(cell.dataset.c);
        cell.classList.toggle("is-on", r <= hoverR && c <= hoverC);
      });
    }

    for (let r = 1; r <= maxR; r += 1) {
      for (let c = 1; c <= maxC; c += 1) {
        const cell = el("button", "oe-table-picker-cell");
        cell.type = "button";
        cell.dataset.r = String(r);
        cell.dataset.c = String(c);
        cell.addEventListener("mouseenter", function () {
          hoverR = r;
          hoverC = c;
          paint();
        });
        cell.addEventListener("click", function (evt) {
          evt.preventDefault();
          evt.stopPropagation();
          picker.remove();
          onPick(r, c);
        });
        grid.appendChild(cell);
        cells.push(cell);
      }
    }

    const custom = el("button", "oe-table-picker-custom");
    custom.type = "button";
    custom.textContent = "Custom size…";
    custom.addEventListener("click", function (evt) {
      evt.preventDefault();
      evt.stopPropagation();
      const rows = window.prompt("Number of rows (1–20):", "3");
      if (rows == null) return;
      const cols = window.prompt("Number of columns (1–20):", "3");
      if (cols == null) return;
      const r = Math.max(1, Math.min(20, parseInt(rows, 10) || 3));
      const c = Math.max(1, Math.min(20, parseInt(cols, 10) || 3));
      picker.remove();
      onPick(r, c);
    });

    picker.appendChild(label);
    picker.appendChild(grid);
    picker.appendChild(custom);
    document.body.appendChild(picker);

    const rect = anchorBtn.getBoundingClientRect();
    const pw = picker.offsetWidth || 220;
    const ph = picker.offsetHeight || 220;
    let left = rect.left;
    let top = rect.bottom + 6;
    if (left + pw > window.innerWidth - 8) left = window.innerWidth - pw - 8;
    if (top + ph > window.innerHeight - 8) top = Math.max(8, rect.top - ph - 6);
    picker.style.left = Math.max(8, left) + "px";
    picker.style.top = Math.max(8, top) + "px";

    function onDocDown(evt) {
      if (picker.contains(evt.target) || (anchorBtn.contains && anchorBtn.contains(evt.target))) {
        return;
      }
      picker.remove();
      document.removeEventListener("mousedown", onDocDown, true);
    }
    window.setTimeout(function () {
      document.addEventListener("mousedown", onDocDown, true);
    }, 0);
    return picker;
  }

  function bindTableTools(scope, onDirty, onCommit) {
    let menuEl = null;
    let activeCell = null;
    const commit = typeof onCommit === "function" ? onCommit : onDirty;

    function hideMenu() {
      if (menuEl) {
        menuEl.remove();
        menuEl = null;
      }
    }

    function clearActive() {
      scope.querySelectorAll(".oe-inline-table td.is-cell-active").forEach(function (td) {
        td.classList.remove("is-cell-active");
      });
      activeCell = null;
    }

    function setActive(td) {
      clearActive();
      if (!td) return;
      td.classList.add("is-cell-active");
      activeCell = td;
    }

    function cellIndex(td) {
      if (!td || !td.parentElement) return -1;
      return Array.prototype.indexOf.call(td.parentElement.children, td);
    }

    function ensureCellContent(td) {
      if (!td.innerHTML || !String(td.innerHTML).trim()) td.innerHTML = "<br>";
    }

    function insertRow(table, refTr, where) {
      if (!table || !refTr) return;
      const cols = refTr.children.length || 1;
      const tr = document.createElement("tr");
      for (let i = 0; i < cols; i += 1) {
        const td = document.createElement("td");
        td.innerHTML = "<br>";
        tr.appendChild(td);
      }
      if (where === "above") refTr.parentNode.insertBefore(tr, refTr);
      else if (refTr.nextSibling) refTr.parentNode.insertBefore(tr, refTr.nextSibling);
      else refTr.parentNode.appendChild(tr);
      commit();
    }

    function deleteRow(table, tr) {
      if (!table || !tr) return;
      const body = tr.parentNode;
      if (!body || body.querySelectorAll("tr").length <= 1) {
        table.remove();
        clearActive();
        commit();
        return;
      }
      tr.remove();
      clearActive();
      commit();
    }

    function insertCol(table, index, where) {
      if (!table) return;
      const at = where === "left" ? index : index + 1;
      table.querySelectorAll("tr").forEach(function (tr) {
        const td = document.createElement("td");
        td.innerHTML = "<br>";
        const ref = tr.children[at];
        if (ref) tr.insertBefore(td, ref);
        else tr.appendChild(td);
      });
      commit();
    }

    function deleteCol(table, index) {
      if (!table) return;
      const first = table.querySelector("tr");
      if (!first) return;
      if (first.children.length <= 1) {
        table.remove();
        clearActive();
        commit();
        return;
      }
      table.querySelectorAll("tr").forEach(function (tr) {
        if (tr.children[index]) tr.children[index].remove();
      });
      clearActive();
      commit();
    }

    function pickColor(kind) {
      if (!activeCell) return;
      const input = document.createElement("input");
      input.type = "color";
      input.value = kind === "border" ? "#9ca3af" : "#fff2cc";
      input.style.position = "fixed";
      input.style.left = "-9999px";
      document.body.appendChild(input);
      input.addEventListener("change", function () {
        if (kind === "border") {
          activeCell.style.borderColor = input.value;
          const table = activeCell.closest("table");
          if (table) table.style.borderColor = input.value;
        } else if (kind === "table") {
          const table = activeCell.closest("table");
          if (table) {
            table.querySelectorAll("td").forEach(function (td) {
              td.style.backgroundColor = input.value;
            });
          }
        } else {
          activeCell.style.backgroundColor = input.value;
        }
        commit();
        input.remove();
      });
      input.click();
    }

    function insertPictureInCell() {
      if (!activeCell) return;
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "image/*";
      input.onchange = function () {
        const file = input.files && input.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = function () {
          const img = document.createElement("img");
          img.className = "oe-inline-img";
          img.alt = "image";
          img.src = reader.result;
          img.style.width = "160px";
          img.style.height = "auto";
          activeCell.appendChild(img);
          ensureCellContent(activeCell);
          commit();
        };
        reader.readAsDataURL(file);
      };
      input.click();
    }

    function showMenu(x, y, td) {
      hideMenu();
      setActive(td);
      const table = td.closest("table");
      const tr = td.parentElement;
      const idx = cellIndex(td);
      menuEl = el("div", "oe-shape-menu oe-table-menu");

      const items = [
        {
          label: "Insert row above",
          action: function () {
            insertRow(table, tr, "above");
          },
        },
        {
          label: "Insert row below",
          action: function () {
            insertRow(table, tr, "below");
          },
        },
        {
          label: "Delete row",
          action: function () {
            deleteRow(table, tr);
          },
        },
        { sep: true },
        {
          label: "Insert column left",
          action: function () {
            insertCol(table, idx, "left");
          },
        },
        {
          label: "Insert column right",
          action: function () {
            insertCol(table, idx, "right");
          },
        },
        {
          label: "Delete column",
          action: function () {
            deleteCol(table, idx);
          },
        },
        { sep: true },
        {
          label: "Cell fill color…",
          action: function () {
            pickColor("cell");
          },
        },
        {
          label: "Table fill color…",
          action: function () {
            pickColor("table");
          },
        },
        {
          label: "Border color…",
          action: function () {
            pickColor("border");
          },
        },
        { sep: true },
        {
          label: "Insert picture…",
          action: function () {
            insertPictureInCell();
          },
        },
        {
          label: "Clear cell",
          action: function () {
            td.innerHTML = "<br>";
            commit();
          },
        },
        {
          label: "Delete table",
          action: function () {
            if (window.confirm("Delete this entire table?")) {
              table.remove();
              clearActive();
              commit();
            }
          },
        },
      ];

      items.forEach(function (item) {
        if (item.sep) {
          menuEl.appendChild(el("div", "oe-menu-sep"));
          return;
        }
        const btn = el("button", "oe-shape-menu-item");
        btn.type = "button";
        btn.textContent = item.label;
        btn.addEventListener("click", function (e) {
          e.preventDefault();
          e.stopPropagation();
          hideMenu();
          item.action();
        });
        menuEl.appendChild(btn);
      });

      document.body.appendChild(menuEl);
      const rect = menuEl.getBoundingClientRect();
      menuEl.style.left = Math.min(x, window.innerWidth - rect.width - 8) + "px";
      menuEl.style.top = Math.min(y, window.innerHeight - rect.height - 8) + "px";
    }

    scope.addEventListener("contextmenu", function (evt) {
      const td = evt.target.closest && evt.target.closest(".oe-inline-table td");
      if (!td || !scope.contains(td)) return;
      evt.preventDefault();
      evt.stopPropagation();
      showMenu(evt.clientX, evt.clientY, td);
    });

    scope.addEventListener("click", function (evt) {
      const td = evt.target.closest && evt.target.closest(".oe-inline-table td");
      if (td && scope.contains(td)) setActive(td);
      else if (!evt.target.closest(".oe-table-menu")) clearActive();
    });

    document.addEventListener("mousedown", function (evt) {
      if (menuEl && !menuEl.contains(evt.target)) hideMenu();
    });

    return {
      destroy: function () {
        hideMenu();
        clearActive();
      },
      clearActive: clearActive,
    };
  }

  /* ===================== DOCX (Word-like full ribbon) ===================== */
  function mountDocx(root, toolbar, payload, onDirty) {
    toolbar.hidden = true;
    root.innerHTML = "";

    const wrap = el("div", "oe-shell oe-docx oe-word");
    const menubar = el("div", "oe-word-menubar");
    const ribbon = el("div", "oe-word-ribbon");
    const ruler = el("div", "oe-word-ruler");
    const workspace = el("div", "oe-word-workspace");
    const navPane = el("aside", "oe-word-nav");
    const stage = el("div", "oe-word-stage");
    const page = el("div", "oe-doc-page");
    const header = el("div", "oe-doc-header");
    const footer = el("div", "oe-doc-footer");
    const canvas = el("div", "oe-doc-canvas");
    const body = el("div", "oe-doc-body");
    const shapeLayer = el("div", "oe-shape-layer");

    header.contentEditable = "true";
    footer.contentEditable = "true";
    body.contentEditable = "true";
    shapeLayer.contentEditable = "false";
    header.setAttribute("data-placeholder", "Header");
    footer.setAttribute("data-placeholder", "Footer");
    header.innerHTML = "<span class='oe-ph'>Header</span>";
    footer.innerHTML = "<span class='oe-ph'>Footer</span>";
    body.innerHTML = payload.html || "<p><br></p>";
    body.spellcheck = true;

    canvas.appendChild(body);
    canvas.appendChild(shapeLayer);
    page.appendChild(header);
    page.appendChild(canvas);
    page.appendChild(footer);
    stage.appendChild(page);
    workspace.appendChild(navPane);
    workspace.appendChild(stage);
    wrap.appendChild(menubar);
    wrap.appendChild(ribbon);
    wrap.appendChild(ruler);
    wrap.appendChild(workspace);
    root.appendChild(wrap);

    let zoom = 100;
    let activeTab = "home";
    let imageTools = null;
    let shapeTools = null;
    let tableTools = null;
    let history = null;
    let formatPainter = null;
    let formatPainterSticky = false;
    let showMarks = false;
    const state = {
      paper: "a4",
      orientation: "portrait",
      margin: "normal",
      columns: 1,
      showNav: false,
      showRuler: true,
      view: "print",
    };

    function markDirty(opts) {
      onDirty(true);
      refreshNav();
      updateWordCount();
      if ((!opts || opts.history !== false) && history) history.schedulePush();
    }

    function commitSnap() {
      onDirty(true);
      refreshNav();
      updateWordCount();
      if (history) history.push(true);
    }

    function captureSnap() {
      return {
        body: body.innerHTML,
        layer: shapeLayer.innerHTML,
        header: header.innerHTML,
        footer: footer.innerHTML,
      };
    }

    function restoreSnap(snap) {
      body.innerHTML = (snap && snap.body) || "<p><br></p>";
      shapeLayer.innerHTML = (snap && snap.layer) || "";
      header.innerHTML = (snap && snap.header) || "";
      footer.innerHTML = (snap && snap.footer) || "";
      if (imageTools) {
        if (imageTools.clearSelection) imageTools.clearSelection();
        if (imageTools.rewireAll) imageTools.rewireAll();
        if (imageTools.enhance) imageTools.enhance();
      }
      if (shapeTools) {
        if (shapeTools.clearSelection) shapeTools.clearSelection();
        if (shapeTools.rewireAll) shapeTools.rewireAll();
      }
      refreshNav();
      updateWordCount();
    }

    let savedSelectionRange = null;

    function selectionInEditor(range) {
      if (!range) return false;
      let node = range.commonAncestorContainer;
      if (node.nodeType === 3) node = node.parentElement;
      return !!(node && (body === node || body.contains(node)));
    }

    function saveSelection() {
      const sel = window.getSelection();
      // Important: do NOT clear previous saved range when selection collapses
      // (clicking the color picker collapses selection before we apply).
      if (!sel || !sel.rangeCount || sel.isCollapsed) {
        return savedSelectionRange;
      }
      const range = sel.getRangeAt(0);
      if (!selectionInEditor(range)) {
        return savedSelectionRange;
      }
      try {
        savedSelectionRange = range.cloneRange();
      } catch (_e) {}
      return savedSelectionRange;
    }

    function restoreSelection() {
      if (!savedSelectionRange || savedSelectionRange.collapsed) return false;
      const sel = window.getSelection();
      if (!sel) return false;
      try {
        body.focus();
        sel.removeAllRanges();
        sel.addRange(savedSelectionRange.cloneRange());
        return !sel.isCollapsed;
      } catch (_e) {
        try {
          body.focus();
        } catch (_e2) {}
        return false;
      }
    }

    function wrapTextNodesInRange(range, createWrapper) {
      if (!range || range.collapsed) return false;
      const ancestor = range.commonAncestorContainer;
      const root =
        ancestor.nodeType === 3
          ? ancestor.parentNode
          : ancestor;
      if (!root) return false;

      const nodes = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: function (node) {
          if (!node || !node.nodeValue) return NodeFilter.FILTER_REJECT;
          // Skip empty / newlines-only that would create visual gaps when wrapped alone
          if (!/[^\s\u00a0]/.test(node.nodeValue) && node.nodeValue.indexOf("\n") >= 0) {
            return NodeFilter.FILTER_REJECT;
          }
          try {
            if (!range.intersectsNode(node)) return NodeFilter.FILTER_REJECT;
          } catch (_e) {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_ACCEPT;
        },
      });
      while (walker.nextNode()) nodes.push(walker.currentNode);
      if (!nodes.length) return false;

      nodes.forEach(function (textNode) {
        if (!textNode.parentNode) return;
        let start = 0;
        let end = textNode.nodeValue.length;
        if (textNode === range.startContainer) start = range.startOffset;
        if (textNode === range.endContainer) end = range.endOffset;
        if (start < 0) start = 0;
        if (end > textNode.nodeValue.length) end = textNode.nodeValue.length;
        if (start >= end) return;

        // Split so we only wrap the selected slice
        if (end < textNode.nodeValue.length) textNode.splitText(end);
        const mid = start > 0 ? textNode.splitText(start) : textNode;
        if (!mid || !mid.parentNode) return;
        // Avoid wrapping pure whitespace-only slices (causes empty "gaps")
        if (!/[^\s\u00a0]/.test(mid.nodeValue || "")) return;

        const wrap = createWrapper();
        wrap.style.display = "inline";
        wrap.style.margin = "0";
        wrap.style.padding = "0";
        wrap.style.border = "0";
        wrap.style.lineHeight = "inherit";
        mid.parentNode.insertBefore(wrap, mid);
        wrap.appendChild(mid);
      });
      return true;
    }

    function applyInlineStyleToSelection(styleMap, tagName, className) {
      saveSelection();
      if (!savedSelectionRange || savedSelectionRange.collapsed) {
        window.alert("Select text first, then pick a color.");
        return false;
      }
      body.focus();
      const sel = window.getSelection();
      if (!sel) return false;
      sel.removeAllRanges();
      let range;
      try {
        range = savedSelectionRange.cloneRange();
        sel.addRange(range);
      } catch (_e) {
        window.alert("Select the text again, then pick a color.");
        return false;
      }
      if (!range || range.collapsed) {
        window.alert("Select text first, then pick a color.");
        return false;
      }

      // Prefer safe text-node wrapping (no extractContents — that creates empty lines)
      const wrapped = wrapTextNodesInRange(range, function () {
        const tip = (tagName || "span").toLowerCase();
        const elWrap = document.createElement(tip === "mark" ? "span" : tip);
        if (className) elWrap.className = className;
        Object.keys(styleMap || {}).forEach(function (key) {
          try {
            elWrap.style[key] = styleMap[key];
          } catch (_e) {}
        });
        return elWrap;
      });

      if (!wrapped) {
        // Fallback for simple same-node selections
        try {
          document.execCommand("styleWithCSS", false, true);
        } catch (_e2) {}
        try {
          if (styleMap.color) document.execCommand("foreColor", false, styleMap.color);
          if (styleMap.backgroundColor) {
            document.execCommand("hiliteColor", false, styleMap.backgroundColor);
          }
        } catch (_e3) {
          return false;
        }
      }

      saveSelection();
      markDirty();
      return true;
    }

    function cmd(command, value) {
      restoreSelection();
      body.focus();
      try {
        document.execCommand(command, false, value);
      } catch (_e) {}
      markDirty();
      saveSelection();
    }

    function applyFontColor(color) {
      applyInlineStyleToSelection({ color: color }, "span", "oe-font-color");
    }

    function applyHighlightColor(color) {
      saveSelection();
      if (!savedSelectionRange || savedSelectionRange.collapsed) {
        window.alert("Select text first, then pick a highlight color.");
        return false;
      }
      // Inline text-node wrap only — no extractContents / mark / backColor
      return applyInlineStyleToSelection(
        { backgroundColor: color },
        "span",
        "oe-text-hl"
      );
    }

    function selectedText() {
      const sel = window.getSelection();
      return sel ? String(sel.toString()) : "";
    }

    function replaceSelection(text) {
      body.focus();
      document.execCommand("insertText", false, text);
      markDirty();
    }

    function changeCase(mode) {
      const text = selectedText();
      if (!text) return;
      let next = text;
      if (mode === "upper") next = text.toUpperCase();
      else if (mode === "lower") next = text.toLowerCase();
      else if (mode === "title") {
        next = text.replace(/\w\S*/g, function (w) {
          return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
        });
      } else if (mode === "sentence") {
        next = text.toLowerCase().replace(/(^\s*\w|[.!?]\s*\w)/g, function (c) {
          return c.toUpperCase();
        });
      }
      replaceSelection(next);
    }

    function applyBlockStyle(styleName) {
      body.focus();
      if (styleName === "p") document.execCommand("formatBlock", false, "p");
      else document.execCommand("formatBlock", false, styleName);
      markDirty();
    }

    function setLineSpacing(value) {
      const blocks = body.querySelectorAll("p,div,li,h1,h2,h3,h4");
      blocks.forEach(function (b) {
        b.style.lineHeight = value;
      });
      body.style.lineHeight = value;
      markDirty();
    }

    function setParagraphSpacing(before, after) {
      const sel = window.getSelection();
      let node = sel && sel.anchorNode ? sel.anchorNode : body;
      if (node.nodeType === 3) node = node.parentElement;
      while (node && node !== body && !/^(P|DIV|LI|H1|H2|H3)$/i.test(node.tagName)) {
        node = node.parentElement;
      }
      if (!node || node === body) {
        body.style.margin = "0";
        return;
      }
      node.style.marginTop = before;
      node.style.marginBottom = after;
      markDirty();
    }

    function setIndent(side, px) {
      body.focus();
      if (side === "left") document.execCommand(px >= 0 ? "indent" : "outdent");
      else if (side === "first") {
        const sel = window.getSelection();
        let node = sel && sel.anchorNode;
        if (node && node.nodeType === 3) node = node.parentElement;
        while (node && node !== body && !/^(P|DIV)$/i.test(node.tagName || "")) node = node.parentElement;
        if (node && node !== body) {
          node.style.textIndent = px + "px";
          markDirty();
        }
      }
      markDirty();
    }

    function currentBlock() {
      const sel = window.getSelection();
      let node = sel && sel.anchorNode ? sel.anchorNode : null;
      if (!node) return null;
      if (node.nodeType === 3) node = node.parentElement;
      while (
        node &&
        node !== body &&
        !/^(P|DIV|LI|H1|H2|H3|H4|TD|TH|BLOCKQUOTE)$/i.test(node.tagName || "")
      ) {
        node = node.parentElement;
      }
      return node && node !== body ? node : null;
    }

    function wrapSelectionSpan(mutator) {
      body.focus();
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
      const range = sel.getRangeAt(0);
      const span = document.createElement("span");
      try {
        range.surroundContents(span);
      } catch (_e) {
        span.appendChild(range.extractContents());
        range.insertNode(span);
      }
      if (typeof mutator === "function") mutator(span);
      markDirty();
      return span;
    }

    function applyFontSizePt(pt) {
      const size = Math.max(8, Math.min(96, Math.round(pt)));
      body.focus();
      try {
        document.execCommand("fontSize", false, "7");
      } catch (_e) {}
      body.querySelectorAll('font[size="7"]').forEach(function (f) {
        const span = document.createElement("span");
        span.style.fontSize = size + "pt";
        span.innerHTML = f.innerHTML;
        if (f.parentNode) f.parentNode.replaceChild(span, f);
      });
      markDirty();
      return size;
    }

    function bumpFontSize(delta) {
      const sel = window.getSelection();
      let node = sel && sel.anchorNode;
      if (node && node.nodeType === 3) node = node.parentElement;
      let current = 12;
      if (node && node.nodeType === 1) {
        const px = parseFloat(window.getComputedStyle(node).fontSize) || 16;
        current = Math.max(8, Math.round((px * 72) / 96));
      }
      return applyFontSizePt(current + delta);
    }

    function applyTextEffect(effect) {
      wrapSelectionSpan(function (span) {
        span.classList.add("oe-text-effect", "oe-fx-" + effect);
        if (effect === "shadow") span.style.textShadow = "1px 1px 2px rgba(0,0,0,0.45)";
        if (effect === "outline") {
          span.style.webkitTextStroke = "1px #2563eb";
          span.style.color = "transparent";
        }
        if (effect === "glow") span.style.textShadow = "0 0 6px #60a5fa, 0 0 2px #93c5fd";
        if (effect === "emboss") {
          span.style.textShadow = "1px 1px 0 #fff, -1px -1px 0 #9ca3af";
          span.style.color = "#6b7280";
        }
        if (effect === "none") {
          span.className = "";
          span.style.textShadow = "";
          span.style.webkitTextStroke = "";
          span.style.color = "";
        }
      });
    }

    function applyUnderlineStyle(kind) {
      body.focus();
      if (kind === "single") {
        cmd("underline");
        return;
      }
      wrapSelectionSpan(function (span) {
        if (kind === "double") span.style.textDecoration = "underline double";
        else if (kind === "dotted") span.style.textDecoration = "underline dotted";
        else if (kind === "dashed") span.style.textDecoration = "underline dashed";
        else if (kind === "wave") span.style.textDecoration = "underline wavy";
        else if (kind === "none") span.style.textDecoration = "none";
      });
    }

    function applyShading(color) {
      const block = currentBlock();
      if (block) {
        block.style.backgroundColor = color;
        markDirty();
        return;
      }
      try {
        document.execCommand("hiliteColor", false, color);
      } catch (_e) {
        document.execCommand("backColor", false, color);
      }
      markDirty();
    }

    function applyBorder(kind) {
      const block = currentBlock();
      if (!block) return;
      const table = block.closest("table");
      if (kind === "none") {
        if (table) {
          table.querySelectorAll("td,th").forEach(function (td) {
            td.style.border = "1px solid transparent";
          });
        } else {
          block.style.border = "none";
        }
      } else if (kind === "bottom") {
        block.style.borderBottom = "1.5px solid #111827";
      } else if (kind === "top") {
        block.style.borderTop = "1.5px solid #111827";
      } else if (kind === "box") {
        block.style.border = "1px solid #111827";
        block.style.padding = "0.25rem 0.35rem";
      } else if (kind === "all" && table) {
        table.querySelectorAll("td,th").forEach(function (td) {
          td.style.border = "1px solid #111827";
        });
      } else if (kind === "outside" && table) {
        table.style.border = "2px solid #111827";
      }
      markDirty();
    }

    function sortBlocks(dir) {
      const block = currentBlock();
      if (block && /^(TD|TH)$/i.test(block.tagName)) {
        const tr = block.parentElement;
        const table = block.closest("table");
        const tbody = table && (table.tBodies[0] || table.querySelector("tbody") || table);
        if (!tr || !tbody) return;
        const col = Array.prototype.indexOf.call(tr.children, block);
        const rows = Array.prototype.slice.call(tbody.rows || tbody.querySelectorAll("tr"));
        rows.sort(function (a, b) {
          const av = ((a.cells[col] && a.cells[col].innerText) || "").trim().toLocaleLowerCase();
          const bv = ((b.cells[col] && b.cells[col].innerText) || "").trim().toLocaleLowerCase();
          const cmp = av.localeCompare(bv, undefined, { numeric: true });
          return dir === "desc" ? -cmp : cmp;
        });
        rows.forEach(function (row) {
          tbody.appendChild(row);
        });
        markDirty();
        return;
      }

      const list = block && block.closest("ul,ol");
      if (list) {
        const items = Array.prototype.slice.call(list.children);
        items.sort(function (a, b) {
          const av = (a.innerText || "").trim().toLocaleLowerCase();
          const bv = (b.innerText || "").trim().toLocaleLowerCase();
          const cmp = av.localeCompare(bv, undefined, { numeric: true });
          return dir === "desc" ? -cmp : cmp;
        });
        items.forEach(function (item) {
          list.appendChild(item);
        });
        markDirty();
        return;
      }

      const paras = Array.prototype.slice.call(body.querySelectorAll(":scope > p, :scope > div"));
      if (paras.length < 2) {
        window.alert("Select text in a table/list, or add multiple paragraphs to sort.");
        return;
      }
      paras.sort(function (a, b) {
        const av = (a.innerText || "").trim().toLocaleLowerCase();
        const bv = (b.innerText || "").trim().toLocaleLowerCase();
        const cmp = av.localeCompare(bv, undefined, { numeric: true });
        return dir === "desc" ? -cmp : cmp;
      });
      paras.forEach(function (p) {
        body.appendChild(p);
      });
      markDirty();
    }

    function toggleShowMarks() {
      showMarks = !showMarks;
      body.classList.toggle("oe-show-marks", showMarks);
    }

    function sampleFormatFromSelection() {
      const sel = window.getSelection();
      let node = sel && sel.anchorNode;
      if (!node) return null;
      if (node.nodeType === 3) node = node.parentElement;
      if (!node || !body.contains(node)) return null;
      const cs = window.getComputedStyle(node);
      return {
        fontWeight: cs.fontWeight,
        fontStyle: cs.fontStyle,
        fontSize: cs.fontSize,
        fontFamily: cs.fontFamily,
        color: cs.color,
        backgroundColor: cs.backgroundColor,
        textDecoration: cs.textDecorationLine || cs.textDecoration,
        textShadow: cs.textShadow,
      };
    }

    function armFormatPainter(sticky) {
      const sample = sampleFormatFromSelection();
      if (!sample) {
        window.alert("Select formatted text first, then click Format Painter.");
        return;
      }
      formatPainter = sample;
      formatPainterSticky = !!sticky;
      body.classList.add("oe-format-painter-on");
      wrap.classList.add("oe-format-painter-cursor");
    }

    function disarmFormatPainter() {
      formatPainter = null;
      formatPainterSticky = false;
      body.classList.remove("oe-format-painter-on");
      wrap.classList.remove("oe-format-painter-cursor");
    }

    function applyFormatPainter() {
      if (!formatPainter) return;
      const paint = formatPainter;
      wrapSelectionSpan(function (span) {
        span.style.fontWeight = paint.fontWeight;
        span.style.fontStyle = paint.fontStyle;
        span.style.fontSize = paint.fontSize;
        span.style.fontFamily = paint.fontFamily;
        span.style.color = paint.color;
        if (paint.backgroundColor && paint.backgroundColor !== "rgba(0, 0, 0, 0)") {
          span.style.backgroundColor = paint.backgroundColor;
        }
        span.style.textDecoration = paint.textDecoration;
        if (paint.textShadow && paint.textShadow !== "none") span.style.textShadow = paint.textShadow;
      });
      if (!formatPainterSticky) disarmFormatPainter();
    }

    function clearFindHits() {
      body.querySelectorAll("mark.oe-find-hit").forEach(function (m) {
        const parent = m.parentNode;
        while (m.firstChild) parent.insertBefore(m.firstChild, m);
        parent.removeChild(m);
        parent.normalize();
      });
    }

    function findInDoc(query) {
      clearFindHits();
      const q = String(query || "").trim();
      if (!q) return 0;
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      const hits = [];
      let node;
      while ((node = walker.nextNode())) {
        const text = node.nodeValue || "";
        const lower = text.toLowerCase();
        const needle = q.toLowerCase();
        let idx = lower.indexOf(needle);
        while (idx >= 0) {
          hits.push({ node: node, start: idx, end: idx + q.length });
          idx = lower.indexOf(needle, idx + needle.length);
        }
      }
      // apply from end so offsets stay valid per node
      for (let i = hits.length - 1; i >= 0; i -= 1) {
        const h = hits[i];
        if (!h.node.parentNode) continue;
        const range = document.createRange();
        range.setStart(h.node, h.start);
        range.setEnd(h.node, h.end);
        const mark = document.createElement("mark");
        mark.className = "oe-find-hit";
        try {
          range.surroundContents(mark);
        } catch (_e) {}
      }
      const first = body.querySelector("mark.oe-find-hit");
      if (first) first.scrollIntoView({ block: "center", behavior: "smooth" });
      return body.querySelectorAll("mark.oe-find-hit").length;
    }

    function replaceInDoc(findText, replaceText, replaceAll) {
      const q = String(findText || "");
      if (!q) return 0;
      let count = 0;
      if (replaceAll) {
        const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
        const nodes = [];
        let n;
        while ((n = walker.nextNode())) nodes.push(n);
        nodes.forEach(function (textNode) {
          const src = textNode.nodeValue || "";
          if (src.indexOf(q) < 0) return;
          const parts = src.split(q);
          count += parts.length - 1;
          textNode.nodeValue = parts.join(replaceText == null ? "" : String(replaceText));
        });
        markDirty();
        return count;
      }
      // replace first selection or first find
      const selected = selectedText();
      if (selected === q) {
        replaceSelection(replaceText == null ? "" : String(replaceText));
        return 1;
      }
      const found = window.find ? window.find(q) : false;
      if (found) {
        replaceSelection(replaceText == null ? "" : String(replaceText));
        return 1;
      }
      return 0;
    }

    async function pasteFromClipboard(plain) {
      body.focus();
      try {
        if (plain) {
          const text = await navigator.clipboard.readText();
          document.execCommand("insertText", false, text);
        } else if (navigator.clipboard && navigator.clipboard.read) {
          const items = await navigator.clipboard.read();
          let handled = false;
          for (let i = 0; i < items.length; i += 1) {
            const item = items[i];
            if (item.types.indexOf("text/html") >= 0) {
              const blob = await item.getType("text/html");
              const html = await blob.text();
              document.execCommand("insertHTML", false, html);
              handled = true;
              break;
            }
          }
          if (!handled) {
            const text = await navigator.clipboard.readText();
            document.execCommand("insertText", false, text);
          }
        } else {
          const text = await navigator.clipboard.readText();
          document.execCommand("insertText", false, text);
        }
      } catch (_e) {
        try {
          document.execCommand("paste");
        } catch (_e2) {
          window.alert("Paste blocked by browser. Use Ctrl+V in the page.");
        }
      }
      markDirty();
      if (imageTools && imageTools.enhance) imageTools.enhance();
    }

    function applyStylePreset(name) {
      body.focus();
      if (name === "normal") {
        applyBlockStyle("p");
        const b = currentBlock();
        if (b) {
          b.style.marginTop = "";
          b.style.marginBottom = "0.65em";
          b.style.fontSize = "";
          b.style.fontWeight = "";
          b.style.lineHeight = "";
        }
      } else if (name === "nospacing") {
        applyBlockStyle("p");
        const b = currentBlock();
        if (b) {
          b.style.margin = "0";
          b.style.lineHeight = "1";
          b.style.fontSize = "";
          b.style.fontWeight = "";
        }
      } else if (name === "title") {
        applyBlockStyle("h1");
        const b = currentBlock();
        if (b) {
          b.style.fontSize = "28pt";
          b.style.fontWeight = "700";
          b.style.marginBottom = "0.4em";
        }
      } else if (name === "h1") {
        applyBlockStyle("h1");
      } else if (name === "h2") {
        applyBlockStyle("h2");
      } else if (name === "h3") {
        applyBlockStyle("h3");
      }
      markDirty();
    }

    function insertMultilevelList(kind) {
      body.focus();
      if (kind === "number") document.execCommand("insertOrderedList", false);
      else document.execCommand("insertUnorderedList", false);
      if (kind === "multi") {
        try {
          document.execCommand("indent", false);
        } catch (_e) {}
      }
      markDirty();
    }

    function closeAllDropMenus() {
      document.querySelectorAll(".oe-rib-drop-panel").forEach(function (p) {
        p.classList.remove("is-open");
        p.hidden = true;
      });
      document.querySelectorAll(".oe-rib-drop.is-open").forEach(function (d) {
        d.classList.remove("is-open");
      });
    }

    function dropMenu(label, title, items, className) {
      const wrapM = el("div", "oe-rib-drop" + (className ? " " + className : ""));
      const btn = el("button", "oe-rib-btn");
      btn.type = "button";
      btn.title = title || label;
      btn.innerHTML = label + ' <span class="oe-rib-caret">▾</span>';
      const panel = el("div", "oe-rib-drop-panel");
      panel.hidden = true;
      items.forEach(function (item) {
        if (item.sep) {
          panel.appendChild(el("div", "oe-menu-sep"));
          return;
        }
        const b = el("button", "oe-shape-menu-item");
        b.type = "button";
        b.textContent = item.label;
        b.addEventListener("mousedown", function (e) {
          e.preventDefault();
          e.stopPropagation();
          closeAllDropMenus();
          item.action();
        });
        panel.appendChild(b);
      });
      // Keep menus on body so ribbon overflow never clips/stacks them
      document.body.appendChild(panel);

      btn.addEventListener("mousedown", function (e) {
        e.preventDefault();
        e.stopPropagation();
        const wasOpen = panel.classList.contains("is-open");
        closeAllDropMenus();
        if (wasOpen) return;
        panel.hidden = false;
        panel.classList.add("is-open");
        wrapM.classList.add("is-open");
        const rect = btn.getBoundingClientRect();
        panel.style.left = Math.max(8, rect.left) + "px";
        panel.style.top = rect.bottom + 4 + "px";
        requestAnimationFrame(function () {
          const pr = panel.getBoundingClientRect();
          if (pr.right > window.innerWidth - 8) {
            panel.style.left = Math.max(8, window.innerWidth - pr.width - 8) + "px";
          }
          if (pr.bottom > window.innerHeight - 8) {
            panel.style.top = Math.max(8, rect.top - pr.height - 4) + "px";
          }
        });
      });
      wrapM.appendChild(btn);
      return wrapM;
    }

    function applyPageSetup() {
      page.classList.remove("is-letter", "is-a4", "is-legal", "is-landscape", "is-portrait");
      page.classList.add("is-" + state.paper, "is-" + state.orientation);
      page.classList.remove("margin-normal", "margin-narrow", "margin-wide");
      page.classList.add("margin-" + state.margin);
      body.style.columnCount = String(state.columns);
      body.style.columnGap = state.columns > 1 ? "1.5rem" : "normal";
      stage.style.zoom = String(zoom / 100);
      stage.classList.toggle("view-web", state.view === "web");
      ruler.hidden = !state.showRuler;
      navPane.hidden = !state.showNav;
      workspace.classList.toggle("has-nav", state.showNav);
      buildRuler();
      markDirty({ history: false });
    }

    function buildRuler() {
      ruler.innerHTML = "";
      const track = el("div", "oe-ruler-track");
      for (let i = 0; i <= 16; i += 1) {
        const tick = el("div", "oe-ruler-tick" + (i % 1 === 0 ? " is-major" : ""));
        tick.style.left = (i / 16) * 100 + "%";
        if (i > 0 && i < 16) tick.appendChild(el("span", "", String(i)));
        track.appendChild(tick);
      }
      const left = el("div", "oe-ruler-marker oe-ruler-left");
      const right = el("div", "oe-ruler-marker oe-ruler-right");
      track.appendChild(left);
      track.appendChild(right);
      ruler.appendChild(track);
    }

    function refreshNav() {
      if (!state.showNav) return;
      const heads = body.querySelectorAll("h1,h2,h3");
      navPane.innerHTML = "<strong>Navigation</strong>";
      if (!heads.length) {
        navPane.appendChild(el("p", "muted", "No headings yet. Apply Heading 1–3."));
        return;
      }
      heads.forEach(function (h, idx) {
        const btn = el("button", "oe-nav-item level-" + h.tagName.toLowerCase());
        btn.type = "button";
        btn.textContent = (h.textContent || "Heading").trim() || "Heading " + (idx + 1);
        btn.addEventListener("click", function () {
          h.scrollIntoView({ behavior: "smooth", block: "center" });
        });
        navPane.appendChild(btn);
      });
    }

    const countEl = el("div", "oe-word-status");
    workspace.appendChild(countEl);
    function updateWordCount() {
      const text = (body.innerText || "").trim();
      const words = text ? text.split(/\s+/).filter(Boolean).length : 0;
      const chars = text.length;
      countEl.textContent = "Words: " + words + " · Characters: " + chars + " · Zoom: " + zoom + "%";
    }

    function group(title, children) {
      const g = el("div", "oe-rib-group");
      const useRows = children.length > 0 && Array.isArray(children[0]);
      const tools = el("div", useRows ? "oe-rib-tools oe-rib-tools-rows" : "oe-rib-tools oe-rib-tools-flat");
      if (useRows) {
        children.forEach(function (rowItems) {
          const row = el("div", "oe-rib-row");
          (rowItems || []).forEach(function (c) {
            if (c) row.appendChild(c);
          });
          tools.appendChild(row);
        });
      } else {
        children.forEach(function (c) {
          if (c) tools.appendChild(c);
        });
      }
      g.appendChild(tools);
      g.appendChild(el("div", "oe-rib-label", title));
      return g;
    }

    function iconBtn(label, title, onClick, className) {
      const b = el("button", "oe-rib-btn" + (className ? " " + className : ""));
      b.type = "button";
      b.title = title || label;
      b.innerHTML = label;
      // mousedown keeps text selection for formatting commands
      b.addEventListener("mousedown", function (e) {
        e.preventDefault();
        e.stopPropagation();
        onClick.call(b, e);
      });
      return b;
    }

    function select(options, title, onChange, width) {
      const s = document.createElement("select");
      s.className = "oe-rib-select";
      s.title = title || "";
      if (width) s.style.width = width;
      options.forEach(function (opt) {
        const o = document.createElement("option");
        o.value = opt.value;
        o.textContent = opt.label;
        s.appendChild(o);
      });
      s.addEventListener("mousedown", function (e) {
        e.stopPropagation();
      });
      s.addEventListener("change", function () {
        onChange(s.value);
      });
      return s;
    }

    function colorInput(title, onPick, opts) {
      opts = opts || {};
      const wrapC = el("span", "oe-rib-color" + (opts.swatches ? " oe-rib-color-with-swatches" : ""));
      wrapC.title = title;
      const inp = document.createElement("input");
      inp.type = "color";
      const low = title.toLowerCase();
      inp.value =
        low.indexOf("highlight") >= 0
          ? "#ffff00"
          : low.indexOf("shading") >= 0
            ? "#fff2cc"
            : "#c00000";

      let pickerChanged = false;
      function rememberSelection(e) {
        if (e) e.stopPropagation();
        saveSelection();
      }
      wrapC.addEventListener("mousedown", rememberSelection);
      inp.addEventListener("mousedown", rememberSelection);
      inp.addEventListener("focus", rememberSelection);
      inp.addEventListener("click", function () {
        saveSelection();
        pickerChanged = false;
        function onFocusBack() {
          window.removeEventListener("focus", onFocusBack, true);
          // Apply even if user kept the default yellow (no input event)
          if (!pickerChanged) onPick(inp.value);
        }
        window.setTimeout(function () {
          window.addEventListener("focus", onFocusBack, true);
        }, 0);
      });
      inp.addEventListener("input", function () {
        pickerChanged = true;
        onPick(inp.value);
      });
      inp.addEventListener("change", function () {
        pickerChanged = true;
        onPick(inp.value);
      });

      const short =
        title.indexOf("Highlight") >= 0
          ? "Highlight"
          : title.indexOf("Shading") >= 0
            ? "Shading"
            : title.indexOf("Fill") >= 0
              ? "Fill"
              : title.indexOf("Line") >= 0 || title.indexOf("Border") >= 0
                ? "Line"
                : title.indexOf("Font Color") >= 0
                  ? "A"
                  : "A";

      if (opts.swatches && opts.swatches.length) {
        const row = el("div", "oe-hl-swatches");
        opts.swatches.forEach(function (hex) {
          const b = el("button", "oe-hl-swatch");
          b.type = "button";
          b.title = hex;
          b.style.background = hex;
          b.addEventListener("mousedown", function (e) {
            e.preventDefault();
            e.stopPropagation();
            saveSelection();
            onPick(hex);
            inp.value = hex;
          });
          row.appendChild(b);
        });
        wrapC.appendChild(row);
      }

      const chip = el("label", "oe-rib-color-chip");
      chip.appendChild(inp);
      chip.appendChild(el("span", "", short));
      wrapC.appendChild(chip);
      return wrapC;
    }

    function sep() {
      return el("div", "oe-rib-sep");
    }

    const tabDefs = [
      { id: "file", label: "File" },
      { id: "home", label: "Home" },
      { id: "insert", label: "Insert" },
      { id: "design", label: "Design" },
      { id: "layout", label: "Layout" },
      { id: "references", label: "References" },
      { id: "review", label: "Review" },
      { id: "view", label: "View" },
    ];

    tabDefs.forEach(function (t) {
      const b = el("button", "oe-word-tab" + (t.id === "home" ? " is-active" : ""));
      b.type = "button";
      b.textContent = t.label;
      b.dataset.tab = t.id;
      b.addEventListener("click", function () {
        activeTab = t.id;
        menubar.querySelectorAll(".oe-word-tab").forEach(function (n) {
          n.classList.toggle("is-active", n.dataset.tab === activeTab);
        });
        renderRibbon();
      });
      menubar.appendChild(b);
    });

    function renderRibbon() {
      closeAllDropMenus();
      ribbon.innerHTML = "";
      if (activeTab === "file") {
        ribbon.appendChild(
          group("File", [
            iconBtn("💾 Save", "Save uses top Save button / Ctrl+S", function () {
              document.getElementById("edit-save") && document.getElementById("edit-save").click();
            }),
            iconBtn("📄 New", "Clear document body", function () {
              if (window.confirm("Clear the document body?")) {
                body.innerHTML = "<p><br></p>";
                markDirty();
              }
            }),
            iconBtn("🖨 Print", "Print page", function () {
              window.print();
            }),
          ])
        );
        return;
      }

      if (activeTab === "home") {
        const pasteDrop = dropMenu(
          "Paste",
          "Paste options",
          [
            {
              label: "Paste",
              action: function () {
                pasteFromClipboard(false);
              },
            },
            {
              label: "Paste as plain text",
              action: function () {
                pasteFromClipboard(true);
              },
            },
          ],
          "oe-rib-drop-lg"
        );
        const clipStack = el("div", "oe-rib-stack");
        clipStack.appendChild(
          iconBtn("✂ Cut", "Cut (Ctrl+X)", function () {
            cmd("cut");
          })
        );
        clipStack.appendChild(
          iconBtn("Copy", "Copy (Ctrl+C)", function () {
            cmd("copy");
          })
        );
        clipStack.appendChild(
          dropMenu("🖌 Format", "Format Painter", [
            {
              label: "Format Painter (once)",
              action: function () {
                armFormatPainter(false);
              },
            },
            {
              label: "Format Painter (sticky)",
              action: function () {
                armFormatPainter(true);
              },
            },
            {
              label: "Cancel Format Painter",
              action: function () {
                disarmFormatPainter();
              },
            },
          ])
        );
        ribbon.appendChild(group("Clipboard", [[pasteDrop, clipStack]]));

        const fontFamily = select(
          [
            { value: "Calibri, sans-serif", label: "Calibri" },
            { value: "Cambria, serif", label: "Cambria" },
            { value: "Arial, sans-serif", label: "Arial" },
            { value: "Times New Roman, serif", label: "Times New Roman" },
            { value: "Georgia, serif", label: "Georgia" },
            { value: "Aptos, sans-serif", label: "Aptos" },
            { value: "Courier New, monospace", label: "Courier New" },
            { value: "Verdana, sans-serif", label: "Verdana" },
            { value: "Tahoma, sans-serif", label: "Tahoma" },
            { value: "Garamond, serif", label: "Garamond" },
          ],
          "Font",
          function (v) {
            cmd("fontName", v);
          },
          "128px"
        );
        const fontSize = select(
          [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72].map(function (n) {
            return { value: String(n), label: String(n) };
          }),
          "Font Size",
          function (v) {
            applyFontSizePt(Number(v) || 12);
          },
          "54px"
        );
        fontSize.value = "11";

        ribbon.appendChild(
          group("Font", [
            [
              fontFamily,
              fontSize,
              iconBtn("A+", "Increase font size", function () {
                const next = bumpFontSize(1);
                if (next) fontSize.value = String(next);
              }),
              iconBtn("A−", "Decrease font size", function () {
                const next = bumpFontSize(-1);
                if (next) fontSize.value = String(next);
              }),
              dropMenu("Aa", "Change case", [
                { label: "UPPERCASE", action: function () { changeCase("upper"); } },
                { label: "lowercase", action: function () { changeCase("lower"); } },
                { label: "Title Case", action: function () { changeCase("title"); } },
                { label: "Sentence case", action: function () { changeCase("sentence"); } },
              ]),
              iconBtn("A⌫", "Clear all formatting", function () {
                cmd("removeFormat");
                const b = currentBlock();
                if (b) b.removeAttribute("style");
                markDirty();
              }),
            ],
            [
              iconBtn("<b>B</b>", "Bold", function () { cmd("bold"); }),
              iconBtn("<i>I</i>", "Italic", function () { cmd("italic"); }),
              dropMenu("<u>U</u>", "Underline style", [
                { label: "Underline", action: function () { applyUnderlineStyle("single"); } },
                { label: "Double underline", action: function () { applyUnderlineStyle("double"); } },
                { label: "Dotted", action: function () { applyUnderlineStyle("dotted"); } },
                { label: "Dashed", action: function () { applyUnderlineStyle("dashed"); } },
                { label: "Wave", action: function () { applyUnderlineStyle("wave"); } },
                { label: "Remove underline", action: function () { applyUnderlineStyle("none"); } },
              ]),
              iconBtn("<s>ab</s>", "Strikethrough", function () { cmd("strikeThrough"); }),
              iconBtn("x<sub>2</sub>", "Subscript", function () { cmd("subscript"); }),
              iconBtn("x<sup>2</sup>", "Superscript", function () { cmd("superscript"); }),
              dropMenu("A✦", "Text effects", [
                { label: "Shadow", action: function () { applyTextEffect("shadow"); } },
                { label: "Outline", action: function () { applyTextEffect("outline"); } },
                { label: "Glow", action: function () { applyTextEffect("glow"); } },
                { label: "Emboss", action: function () { applyTextEffect("emboss"); } },
                { label: "Remove effect", action: function () { applyTextEffect("none"); } },
              ]),
              colorInput(
                "Highlight Color",
                function (c) {
                  applyHighlightColor(c);
                },
                {
                  swatches: ["#ffff00", "#00ff00", "#00ffff", "#ff00ff", "#ffa500", "#90ee90"],
                }
              ),
              colorInput("Font Color", function (c) {
                applyFontColor(c);
              }),
            ],
          ])
        );

        ribbon.appendChild(
          group("Paragraph", [
            [
              dropMenu("•≡", "Bullets / multilevel", [
                { label: "Bulleted list", action: function () { insertMultilevelList("bullet"); } },
                { label: "Numbered list", action: function () { insertMultilevelList("number"); } },
                { label: "Multilevel list", action: function () { insertMultilevelList("multi"); } },
              ]),
              iconBtn("⇤", "Decrease indent", function () { cmd("outdent"); }),
              iconBtn("⇥", "Increase indent", function () { cmd("indent"); }),
              dropMenu("A↓Z", "Sort", [
                { label: "Sort A → Z", action: function () { sortBlocks("asc"); } },
                { label: "Sort Z → A", action: function () { sortBlocks("desc"); } },
              ]),
              iconBtn("¶", "Show / Hide paragraph marks", function () {
                toggleShowMarks();
                this.classList.toggle("is-on", showMarks);
              }),
            ],
            [
              iconBtn("⫷", "Align left", function () { cmd("justifyLeft"); }),
              iconBtn("☰", "Center", function () { cmd("justifyCenter"); }),
              iconBtn("⫸", "Align right", function () { cmd("justifyRight"); }),
              iconBtn("≡", "Justify", function () { cmd("justifyFull"); }),
              select(
                [
                  { value: "1", label: "1.0" },
                  { value: "1.15", label: "1.15" },
                  { value: "1.5", label: "1.5" },
                  { value: "2", label: "2.0" },
                  { value: "2.5", label: "2.5" },
                  { value: "3", label: "3.0" },
                ],
                "Line spacing",
                function (v) { setLineSpacing(v); },
                "64px"
              ),
              colorInput("Shading", function (c) { applyShading(c); }),
              dropMenu("▦", "Borders", [
                { label: "Bottom border", action: function () { applyBorder("bottom"); } },
                { label: "Top border", action: function () { applyBorder("top"); } },
                { label: "Outside borders", action: function () { applyBorder("box"); } },
                { label: "All borders (table)", action: function () { applyBorder("all"); } },
                { label: "Table outside", action: function () { applyBorder("outside"); } },
                { label: "No border", action: function () { applyBorder("none"); } },
              ]),
            ],
          ])
        );

        ribbon.appendChild(
          group("Styles", [[
            iconBtn("Normal", "Normal", function () { applyStylePreset("normal"); }, "oe-style"),
            iconBtn("No Spacing", "No Spacing", function () { applyStylePreset("nospacing"); }, "oe-style"),
            iconBtn("Title", "Title", function () { applyStylePreset("title"); }, "oe-style oe-style-title"),
            iconBtn("Heading 1", "Heading 1", function () { applyStylePreset("h1"); }, "oe-style oe-style-h1"),
            iconBtn("Heading 2", "Heading 2", function () { applyStylePreset("h2"); }, "oe-style oe-style-h2"),
            iconBtn("Heading 3", "Heading 3", function () { applyStylePreset("h3"); }, "oe-style oe-style-h3"),
          ]])
        );

        ribbon.appendChild(
          group("Editing", [
            [
              iconBtn("Find", "Find", function () {
                const q = window.prompt("Find:");
                if (q == null || !String(q).trim()) return;
                const n = findInDoc(q);
                window.alert(n ? ("Found " + n + " match(es).") : "No matches.");
              }),
            ],
            [
              dropMenu("Replace", "Replace", [
                {
                  label: "Replace…",
                  action: function () {
                    const q = window.prompt("Find:");
                    if (q == null) return;
                    const r = window.prompt("Replace with:");
                    if (r == null) return;
                    const n = replaceInDoc(q, r, false);
                    window.alert(n ? "Replaced 1 match." : "No match to replace.");
                  },
                },
                {
                  label: "Replace all…",
                  action: function () {
                    const q = window.prompt("Find:");
                    if (q == null) return;
                    const r = window.prompt("Replace with:");
                    if (r == null) return;
                    const n = replaceInDoc(q, r, true);
                    window.alert("Replaced " + n + " match(es).");
                  },
                },
                {
                  label: "Clear find highlights",
                  action: function () { clearFindHits(); },
                },
              ]),
              dropMenu("Select", "Select", [
                {
                  label: "Select all",
                  action: function () { cmd("selectAll"); },
                },
                {
                  label: "Select objects (images)",
                  action: function () {
                    if (imageTools && imageTools.enhance) imageTools.enhance();
                    const first = body.querySelector(".oe-img-box") || body.querySelector("img");
                    if (first) {
                      first.scrollIntoView({ block: "center", behavior: "smooth" });
                      if (first.classList.contains("oe-img-box")) first.click();
                    } else window.alert("No images found.");
                  },
                },
                {
                  label: "Select objects (shapes)",
                  action: function () {
                    const first = shapeLayer.querySelector(".oe-shape-box");
                    if (first) {
                      first.scrollIntoView({ block: "center", behavior: "smooth" });
                      first.click();
                    } else window.alert("No shapes found.");
                  },
                },
              ]),
            ],
          ])
        );

        ribbon.appendChild(
          group("History", [
            [iconBtn("↶ Undo", "Undo (Ctrl+Z)", function () { if (history) history.undo(); })],
            [iconBtn("↷ Redo", "Redo (Ctrl+Y)", function () { if (history) history.redo(); })],
          ])
        );
        return;
      }

      if (activeTab === "insert") {
        ribbon.appendChild(
          group("Tables", [
            iconBtn("Table ▾", "Insert table — choose rows & columns", function (evt) {
              const btn = evt.currentTarget || this;
              showTableSizePicker(btn, function (rows, cols) {
                cmd("insertHTML", buildTableHtml(rows, cols));
              });
            }),
          ])
        );
        ribbon.appendChild(
          group("Illustrations", [
            iconBtn("Pictures", "Insert image from file", function () {
              const input = document.createElement("input");
              input.type = "file";
              input.accept = "image/*";
              input.onchange = function () {
                const file = input.files && input.files[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onload = function () {
                  const html =
                    (imageTools && imageTools.wrapSelected
                      ? imageTools.wrapSelected(reader.result)
                      : '<img class="oe-inline-img" src="' +
                        reader.result +
                        '" alt="image" style="width:320px;height:auto;">') +
                    "<p><br></p>";
                  cmd("insertHTML", html);
                  if (imageTools && imageTools.enhance) imageTools.enhance();
                };
                reader.readAsDataURL(file);
              };
              input.click();
            }),
            iconBtn("W−", "Smaller picture", function () {
              const img =
                body.querySelector(".oe-img-box.is-selected img") ||
                body.querySelector("img");
              if (!img) return;
              setImgWidth(img, (img.getBoundingClientRect().width || 320) * 0.85);
              markDirty();
            }),
            iconBtn("W+", "Larger picture", function () {
              const img =
                body.querySelector(".oe-img-box.is-selected img") ||
                body.querySelector("img");
              if (!img) return;
              setImgWidth(img, (img.getBoundingClientRect().width || 320) * 1.15);
              markDirty();
            }),
            select(
              [
                { value: "160", label: "Small" },
                { value: "320", label: "Medium" },
                { value: "480", label: "Large" },
                { value: "640", label: "Full" },
              ],
              "Picture size",
              function (v) {
                const img =
                  body.querySelector(".oe-img-box.is-selected img") ||
                  body.querySelector("img");
                if (!img) return;
                setImgWidth(img, Number(v));
                markDirty();
              },
              "100px"
            ),
            iconBtn("Shapes ▾", "Insert shape", function (evt) {
              if (evt && evt.stopPropagation) evt.stopPropagation();
              const existing = document.querySelector(".oe-shape-picker");
              if (existing) {
                existing.remove();
                return;
              }
              if (!shapeTools) {
                window.alert("Shape tools not ready. Re-open the editor.");
                return;
              }
              const picker = el("div", "oe-shape-picker");
              shapeTools.shapes.forEach(function (s) {
                const b = el("button", "oe-shape-pick oe-shape-pick-" + s.id);
                b.type = "button";
                b.title = s.label;
                b.setAttribute("aria-label", s.label);
                const swatch = el("span", "oe-shape-swatch oe-shape-" + s.id);
                b.appendChild(swatch);
                b.appendChild(el("small", "", s.label));
                b.addEventListener("mousedown", function (e) {
                  e.preventDefault();
                  e.stopPropagation();
                });
                b.addEventListener("click", function (e) {
                  e.preventDefault();
                  e.stopPropagation();
                  picker.remove();
                  document.removeEventListener("mousedown", closePicker, true);
                  shapeTools.insert(s.id);
                });
                picker.appendChild(b);
              });
              document.body.appendChild(picker);
              const anchor = document.querySelector(".oe-word-ribbon");
              const rect = anchor
                ? anchor.getBoundingClientRect()
                : { left: 24, bottom: 120 };
              picker.style.left = Math.max(8, rect.left + 12) + "px";
              picker.style.top = Math.min(window.innerHeight - 240, rect.bottom + 6) + "px";

              function closePicker(ev) {
                if (picker.contains(ev.target)) return;
                if (ev.target.closest && ev.target.closest('[title="Insert shape"]')) return;
                picker.remove();
                document.removeEventListener("mousedown", closePicker, true);
              }
              // Delay so the releasing click of the Shapes button doesn't instantly close it
              setTimeout(function () {
                document.addEventListener("mousedown", closePicker, true);
              }, 50);
            }),
            colorInput("Shape Fill", function (c) {
              if (shapeTools) shapeTools.setFill(c);
            }),
            colorInput("Shape Line", function (c) {
              if (shapeTools) shapeTools.setBorder(c);
            }),
            iconBtn("Text", "Add text to selected shape", function () {
              if (shapeTools) shapeTools.addTextToSelected();
            }),
            iconBtn("Delete", "Delete selected image/shape", function () {
              if (shapeTools && shapeTools.deleteSelected && shapeTools.deleteSelected()) return;
              if (imageTools && imageTools.deleteSelected) imageTools.deleteSelected();
            }),
            iconBtn("Chart", "Insert simple chart placeholder", function () {
              cmd(
                "insertHTML",
                '<div class="oe-chart" contenteditable="false"><strong>Chart</strong><div class="oe-chart-bars"><i></i><i></i><i></i><i></i></div></div><p><br></p>'
              );
            }),
          ])
        );
        ribbon.appendChild(
          group("Header & Footer", [
            iconBtn("Header", "Focus header", function () {
              header.focus();
              if (header.querySelector(".oe-ph")) header.innerHTML = "<p><br></p>";
            }),
            iconBtn("Footer", "Focus footer", function () {
              footer.focus();
              if (footer.querySelector(".oe-ph")) footer.innerHTML = "<p><br></p>";
            }),
            iconBtn("# Page", "Insert page number", function () {
              footer.focus();
              if (footer.querySelector(".oe-ph")) footer.innerHTML = "";
              footer.innerHTML += '<p class="oe-page-num">Page 1</p>';
              markDirty();
            }),
          ])
        );
        ribbon.appendChild(
          group("Links", [
            iconBtn("Link", "Insert hyperlink", function () {
              const url = window.prompt("URL:", "https://");
              if (!url) return;
              cmd("createLink", url);
            }),
            iconBtn("Bookmark", "Insert bookmark marker", function () {
              cmd("insertHTML", '<a id="bookmark-' + Date.now() + '"></a>');
            }),
          ])
        );
        ribbon.appendChild(
          group("Text", [
            iconBtn("Break", "Page break", function () {
              cmd("insertHTML", '<div class="oe-page-break" contenteditable="false">Page Break</div><p><br></p>');
            }),
            iconBtn("Section", "Section break", function () {
              cmd(
                "insertHTML",
                '<div class="oe-section-break" contenteditable="false">Section Break</div><p><br></p>'
              );
            }),
            iconBtn("Footnote", "Insert footnote marker", function () {
              cmd("insertHTML", "<sup class='oe-fn'>[1]</sup>");
              footer.innerHTML += "<p class='oe-fn-note'><sup>1</sup> Footnote text</p>";
              markDirty();
            }),
          ])
        );
        return;
      }

      if (activeTab === "design") {
        ribbon.appendChild(
          group("Document Formatting", [
            iconBtn("Clean", "White theme", function () {
              page.style.background = "#fff";
              body.style.color = "#111";
              markDirty();
            }),
            iconBtn("Soft", "Soft gray page", function () {
              page.style.background = "#f8fafc";
              markDirty();
            }),
            iconBtn("Contrast", "High contrast text", function () {
              body.style.color = "#000";
              body.style.fontWeight = "500";
              markDirty();
            }),
          ])
        );
        return;
      }

      if (activeTab === "layout") {
        ribbon.appendChild(
          group("Page Setup", [
            select(
              [
                { value: "normal", label: "Normal margins" },
                { value: "narrow", label: "Narrow" },
                { value: "wide", label: "Wide" },
              ],
              "Margins",
              function (v) {
                state.margin = v;
                applyPageSetup();
              },
              "130px"
            ),
            select(
              [
                { value: "portrait", label: "Portrait" },
                { value: "landscape", label: "Landscape" },
              ],
              "Orientation",
              function (v) {
                state.orientation = v;
                applyPageSetup();
              },
              "110px"
            ),
            select(
              [
                { value: "a4", label: "A4" },
                { value: "letter", label: "Letter" },
                { value: "legal", label: "Legal" },
              ],
              "Paper size",
              function (v) {
                state.paper = v;
                applyPageSetup();
              },
              "100px"
            ),
            select(
              [
                { value: "1", label: "One column" },
                { value: "2", label: "Two columns" },
                { value: "3", label: "Three columns" },
              ],
              "Columns",
              function (v) {
                state.columns = Number(v);
                applyPageSetup();
              },
              "120px"
            ),
            iconBtn("Page Break", "Insert page break", function () {
              cmd("insertHTML", '<div class="oe-page-break" contenteditable="false">Page Break</div><p><br></p>');
            }),
            iconBtn("Section Break", "Insert section break", function () {
              cmd(
                "insertHTML",
                '<div class="oe-section-break" contenteditable="false">Section Break</div><p><br></p>'
              );
            }),
          ])
        );
        ribbon.appendChild(
          group("Paragraph", [
            iconBtn("Left indent", "Increase left indent", function () {
              setIndent("left", 1);
            }),
            iconBtn("Outdent", "Decrease indent", function () {
              setIndent("left", -1);
            }),
            iconBtn("First line", "First line indent", function () {
              setIndent("first", 36);
            }),
          ])
        );
        return;
      }

      if (activeTab === "references") {
        ribbon.appendChild(
          group("Table of Contents", [
            iconBtn("TOC", "Insert table of contents from headings", function () {
              const heads = body.querySelectorAll("h1,h2,h3");
              let html = '<div class="oe-toc"><strong>Table of Contents</strong><ol>';
              if (!heads.length) html += "<li>(Add Heading 1–3 styles first)</li>";
              heads.forEach(function (h) {
                html += "<li class='toc-" + h.tagName.toLowerCase() + "'>" + (h.textContent || "").replace(/</g, "&lt;") + "</li>";
              });
              html += "</ol></div><p><br></p>";
              cmd("insertHTML", html);
            }),
          ])
        );
        ribbon.appendChild(
          group("Footnotes", [
            iconBtn("Insert Footnote", "Footnote", function () {
              cmd("insertHTML", "<sup class='oe-fn'>[1]</sup>");
              footer.innerHTML += "<p class='oe-fn-note'><sup>1</sup> Footnote text</p>";
              markDirty();
            }),
            iconBtn("Endnote", "Endnote at end", function () {
              cmd("insertHTML", "<sup class='oe-fn'>[i]</sup>");
              body.innerHTML += "<hr><p class='oe-fn-note'><sup>i</sup> Endnote text</p>";
              markDirty();
            }),
          ])
        );
        return;
      }

      if (activeTab === "review") {
        ribbon.appendChild(
          group("Proofing", [
            iconBtn("Spelling", "Toggle browser spellcheck", function () {
              body.spellcheck = !body.spellcheck;
              markDirty();
              window.alert("Spell check is " + (body.spellcheck ? "ON" : "OFF") + " (browser-based).");
            }),
            iconBtn("Word Count", "Show word count", function () {
              updateWordCount();
              window.alert(countEl.textContent);
            }),
          ])
        );
        ribbon.appendChild(
          group("Comments", [
            iconBtn("New Comment", "Insert comment marker", function () {
              const note = window.prompt("Comment:");
              if (!note) return;
              cmd(
                "insertHTML",
                '<span class="oe-comment" title="' +
                  note.replace(/"/g, "&quot;") +
                  '">[comment]</span>'
              );
            }),
          ])
        );
        ribbon.appendChild(
          group("Tracking", [
            iconBtn("Track Changes", "Highlight future edits (simplified)", function () {
              body.classList.toggle("oe-track-changes");
              window.alert(
                body.classList.contains("oe-track-changes")
                  ? "Track-changes style ON (simplified highlight on typed text)."
                  : "Track-changes style OFF."
              );
            }),
          ])
        );
        return;
      }

      if (activeTab === "view") {
        ribbon.appendChild(
          group("Zoom", [
            iconBtn("−", "Zoom out", function () {
              zoom = Math.max(50, zoom - 10);
              applyPageSetup();
              updateWordCount();
            }),
            iconBtn(zoom + "%", "Reset zoom 100%", function () {
              zoom = 100;
              applyPageSetup();
              updateWordCount();
            }),
            iconBtn("+", "Zoom in", function () {
              zoom = Math.min(200, zoom + 10);
              applyPageSetup();
              updateWordCount();
            }),
          ])
        );
        ribbon.appendChild(
          group("Views", [
            iconBtn("Print Layout", "Print layout", function () {
              state.view = "print";
              applyPageSetup();
            }),
            iconBtn("Web Layout", "Web layout", function () {
              state.view = "web";
              applyPageSetup();
            }),
          ])
        );
        ribbon.appendChild(
          group("Show", [
            iconBtn("Ruler", "Toggle ruler", function () {
              state.showRuler = !state.showRuler;
              applyPageSetup();
            }),
            iconBtn("Navigation", "Toggle navigation pane", function () {
              state.showNav = !state.showNav;
              applyPageSetup();
              refreshNav();
            }),
          ])
        );
      }
    }

    document.addEventListener("selectionchange", onDocSelectionChange);
    function onDocSelectionChange() {
      if (editPanelGone()) return;
      saveSelection();
    }
    function editPanelGone() {
      return !wrap.isConnected;
    }

    ["input", "keyup", "mouseup"].forEach(function (evt) {
      body.addEventListener(evt, function () {
        if (evt === "input") markDirty();
        else updateWordCount();
        if (evt === "mouseup" || evt === "keyup") saveSelection();
        if (evt === "mouseup" && formatPainter) {
          const sel = window.getSelection();
          if (sel && !sel.isCollapsed) applyFormatPainter();
        }
      });
    });
    document.addEventListener("mousedown", onHomeRibbonDocDown);
    header.addEventListener("input", markDirty);
    footer.addEventListener("input", markDirty);
    header.addEventListener("focus", function () {
      if (header.querySelector(".oe-ph")) header.innerHTML = "<p><br></p>";
    });
    footer.addEventListener("focus", function () {
      if (footer.querySelector(".oe-ph")) footer.innerHTML = "<p><br></p>";
    });

    function onHomeRibbonDocDown(evt) {
      if (!evt.target.closest(".oe-rib-drop") && !evt.target.closest(".oe-rib-drop-panel")) {
        closeAllDropMenus();
      }
    }

    imageTools = bindImageTools(
      body,
      shapeLayer,
      function () {
        onDirty(true);
        if (history) history.schedulePush();
      },
      commitSnap
    );
    shapeTools = bindShapeTools(
      shapeLayer,
      function () {
        onDirty(true);
        if (history) history.schedulePush();
      },
      commitSnap
    );
    tableTools = bindTableTools(
      body,
      function () {
        onDirty(true);
        if (history) history.schedulePush();
      },
      commitSnap
    );

    function onObjectKeydown(evt) {
      if (evt.key !== "Delete" && evt.key !== "Backspace") return;
      const t = evt.target;
      if (!t) return;
      if (t.closest && t.closest(".oe-shape-text")) return;
      if (t.tagName === "INPUT" || t.tagName === "TEXTAREA") return;

      const hasShape = !!(shapeTools && shapeTools.selected && shapeTools.selected());
      const hasImage = !!(imageTools && imageTools.selected && imageTools.selected());
      if (!hasShape && !hasImage) return;

      if (hasShape && shapeTools.deleteSelected()) {
        evt.preventDefault();
        return;
      }
      if (hasImage && imageTools.deleteSelected()) {
        evt.preventDefault();
      }
    }
    document.addEventListener("keydown", onObjectKeydown);

    renderRibbon();
    applyPageSetup();
    updateWordCount();
    refreshNav();
    imageTools.enhance();
    history = createDomHistory(captureSnap, restoreSnap, 50);

    return {
      destroy: function () {
        document.removeEventListener("keydown", onObjectKeydown);
        document.removeEventListener("mousedown", onHomeRibbonDocDown);
        document.removeEventListener("selectionchange", onDocSelectionChange);
        disarmFormatPainter();
        clearFindHits();
        if (imageTools && imageTools.destroy) imageTools.destroy();
        if (shapeTools && shapeTools.destroy) shapeTools.destroy();
        if (tableTools && tableTools.destroy) tableTools.destroy();
        document
          .querySelectorAll(".oe-shape-picker,.oe-shape-menu,.oe-table-picker,.oe-rib-drop-panel")
          .forEach(function (n) {
            n.remove();
          });
      },
      getPayload: function () {
        const clone = body.cloneNode(true);
        if (imageTools && imageTools.flattenForSave) {
          imageTools.flattenForSave(clone);
        }
        if (shapeTools && shapeTools.flattenForSave) {
          shapeTools.flattenForSave(clone);
        }
        clone.querySelectorAll(".oe-img-box").forEach(function (box) {
          const img = box.querySelector("img");
          if (img) box.replaceWith(img);
          else box.remove();
        });
        return {
          kind: "docx",
          html: clone.innerHTML,
          text: body.innerText,
          header: header.innerText,
          footer: footer.innerText,
          meta: {
            paper: state.paper,
            orientation: state.orientation,
            margin: state.margin,
            columns: state.columns,
          },
        };
      },
      undo: function () {
        if (history) history.undo();
      },
      redo: function () {
        if (history) history.redo();
      },
    };
  }

  /* ===================== XLSX (Excel-like) ===================== */
  function mountXlsx(root, toolbar, payload, onDirty) {
    toolbar.hidden = true;
    const sheets = payload.sheets || { Sheet1: [[""]] };
    const names = Object.keys(sheets);
    let active = payload.active_sheet && sheets[payload.active_sheet] ? payload.active_sheet : names[0];
    let selectedCell = null;
    let history = null;

    const ui = shell(root, "oe-xlsx", "Spreadsheet Editor");
    const undoBtn = toolBtn("Undo", { title: "Undo (Ctrl+Z)" });
    const redoBtn = toolBtn("Redo", { title: "Redo (Ctrl+Y)" });
    ui.ribbon.appendChild(undoBtn);
    ui.ribbon.appendChild(redoBtn);
    const formulaWrap = el("div", "oe-formula-bar");
    formulaWrap.appendChild(el("span", "oe-formula-label", "fx"));
    const formula = el("input", "oe-formula-input");
    formula.type = "text";
    formula.placeholder = "Cell value";
    formulaWrap.appendChild(formula);
    ui.ribbon.appendChild(formulaWrap);

    const tabs = el("div", "oe-sheet-tabs");
    const wrap = el("div", "oe-sheet-wrap");
    const table = el("table", "oe-sheet-table");
    wrap.appendChild(table);
    ui.stage.appendChild(wrap);
    ui.stage.appendChild(tabs);

    function ensureSize(rows, minR, minC) {
      while (rows.length < minR) rows.push([]);
      rows.forEach(function (row) {
        while (row.length < minC) row.push("");
      });
    }

    function colName(c) {
      let n = c;
      let s = "";
      do {
        s = String.fromCharCode(65 + (n % 26)) + s;
        n = Math.floor(n / 26) - 1;
      } while (n >= 0);
      return s;
    }

    function captureSnap() {
      return {
        sheets: JSON.parse(JSON.stringify(sheets)),
        active: active,
      };
    }

    function restoreSnap(snap) {
      Object.keys(sheets).forEach(function (k) {
        delete sheets[k];
      });
      const copy = (snap && snap.sheets) || { Sheet1: [[""]] };
      Object.keys(copy).forEach(function (k) {
        sheets[k] = copy[k];
      });
      active = snap && snap.active && sheets[snap.active] ? snap.active : Object.keys(sheets)[0];
      selectedCell = null;
      formula.value = "";
      renderTabs();
      renderSheet();
    }

    function noteChange(force) {
      onDirty(true);
      if (!history) return;
      if (force) history.push(true);
      else history.schedulePush();
    }

    function renderTabs() {
      tabs.innerHTML = "";
      Object.keys(sheets).forEach(function (name) {
        const b = toolBtn(name, { active: name === active });
        b.classList.add("oe-sheet-tab");
        b.addEventListener("click", function () {
          active = name;
          selectedCell = null;
          formula.value = "";
          renderTabs();
          renderSheet();
        });
        tabs.appendChild(b);
      });
    }

    function renderSheet() {
      const rows = sheets[active] || [[""]];
      ensureSize(rows, 15, 10);
      sheets[active] = rows;
      table.innerHTML = "";
      const head = el("thead");
      const hr = el("tr");
      hr.appendChild(el("th", "oe-corner", ""));
      for (let c = 0; c < rows[0].length; c += 1) {
        hr.appendChild(el("th", "", colName(c)));
      }
      head.appendChild(hr);
      table.appendChild(head);
      const body = el("tbody");
      rows.forEach(function (row, r) {
        const tr = el("tr");
        tr.appendChild(el("th", "", String(r + 1)));
        row.forEach(function (cell, c) {
          const td = el("td");
          td.contentEditable = "true";
          td.dataset.r = String(r);
          td.dataset.c = String(c);
          td.textContent = cell == null ? "" : String(cell);
          td.addEventListener("focus", function () {
            selectedCell = td;
            formula.value = td.textContent;
            table.querySelectorAll("td.is-selected").forEach(function (n) {
              n.classList.remove("is-selected");
            });
            td.classList.add("is-selected");
          });
          td.addEventListener("input", function () {
            sheets[active][r][c] = td.textContent;
            if (selectedCell === td) formula.value = td.textContent;
            noteChange(false);
          });
          td.addEventListener("keydown", function (e) {
            if (e.key === "Tab") {
              e.preventDefault();
              const next = e.shiftKey ? td.previousElementSibling : td.nextElementSibling;
              if (next && next.isContentEditable) next.focus();
            }
            if (e.key === "Enter") {
              e.preventDefault();
              const nextRow = body.children[r + 1];
              if (nextRow) {
                const target = nextRow.children[c + 1];
                if (target) target.focus();
              }
            }
          });
          tr.appendChild(td);
        });
        body.appendChild(tr);
      });
      table.appendChild(body);
    }

    function hideSheetMenu() {
      document.querySelectorAll(".oe-table-menu").forEach(function (n) {
        n.remove();
      });
    }

    function sheetMenu(x, y, r, c) {
      hideSheetMenu();
      const menu = el("div", "oe-shape-menu oe-table-menu");
      const items = [
        {
          label: "Insert row above",
          action: function () {
            const rows = sheets[active];
            const width = (rows[0] && rows[0].length) || 1;
            const blank = [];
            for (let i = 0; i < width; i += 1) blank.push("");
            rows.splice(r, 0, blank);
            noteChange(true);
            renderSheet();
          },
        },
        {
          label: "Insert row below",
          action: function () {
            const rows = sheets[active];
            const width = (rows[0] && rows[0].length) || 1;
            const blank = [];
            for (let i = 0; i < width; i += 1) blank.push("");
            rows.splice(r + 1, 0, blank);
            noteChange(true);
            renderSheet();
          },
        },
        {
          label: "Delete row",
          action: function () {
            const rows = sheets[active];
            if (rows.length <= 1) return;
            rows.splice(r, 1);
            selectedCell = null;
            formula.value = "";
            noteChange(true);
            renderSheet();
          },
        },
        { sep: true },
        {
          label: "Insert column left",
          action: function () {
            sheets[active].forEach(function (row) {
              row.splice(c, 0, "");
            });
            noteChange(true);
            renderSheet();
          },
        },
        {
          label: "Insert column right",
          action: function () {
            sheets[active].forEach(function (row) {
              row.splice(c + 1, 0, "");
            });
            noteChange(true);
            renderSheet();
          },
        },
        {
          label: "Delete column",
          action: function () {
            const rows = sheets[active];
            if (!rows[0] || rows[0].length <= 1) return;
            rows.forEach(function (row) {
              row.splice(c, 1);
            });
            selectedCell = null;
            formula.value = "";
            noteChange(true);
            renderSheet();
          },
        },
        { sep: true },
        {
          label: "Clear cell",
          action: function () {
            sheets[active][r][c] = "";
            noteChange(true);
            renderSheet();
          },
        },
      ];
      items.forEach(function (item) {
        if (item.sep) {
          menu.appendChild(el("div", "oe-menu-sep"));
          return;
        }
        const btn = el("button", "oe-shape-menu-item");
        btn.type = "button";
        btn.textContent = item.label;
        btn.addEventListener("click", function (e) {
          e.preventDefault();
          hideSheetMenu();
          item.action();
        });
        menu.appendChild(btn);
      });
      document.body.appendChild(menu);
      const rect = menu.getBoundingClientRect();
      menu.style.left = Math.min(x, window.innerWidth - rect.width - 8) + "px";
      menu.style.top = Math.min(y, window.innerHeight - rect.height - 8) + "px";
    }

    table.addEventListener("contextmenu", function (evt) {
      const td = evt.target.closest("td");
      if (!td || !table.contains(td)) return;
      evt.preventDefault();
      sheetMenu(evt.clientX, evt.clientY, Number(td.dataset.r), Number(td.dataset.c));
    });
    document.addEventListener("mousedown", function (evt) {
      if (!evt.target.closest(".oe-table-menu")) hideSheetMenu();
    });

    formula.addEventListener("input", function () {
      if (!selectedCell) return;
      selectedCell.textContent = formula.value;
      const r = Number(selectedCell.dataset.r);
      const c = Number(selectedCell.dataset.c);
      sheets[active][r][c] = formula.value;
      noteChange(false);
    });

    undoBtn.addEventListener("click", function () {
      if (history) history.undo();
    });
    redoBtn.addEventListener("click", function () {
      if (history) history.redo();
    });

    renderTabs();
    renderSheet();
    history = createDomHistory(captureSnap, restoreSnap, 50);
    onDirty(true);

    return {
      destroy: function () {},
      getPayload: function () {
        return { kind: "xlsx", sheets: sheets, active_sheet: active };
      },
      undo: function () {
        if (history) history.undo();
      },
      redo: function () {
        if (history) history.redo();
      },
    };
  }

  /* ===================== PPTX (PowerPoint-like) ===================== */
  function mountPptx(root, toolbar, payload, onDirty) {
    toolbar.hidden = true;
    const slides = (payload.slides && payload.slides.length
      ? payload.slides
      : [{ index: 1, text: "" }]
    ).map(function (s, i) {
      return { index: s.index || i + 1, text: s.text || "" };
    });
    let active = 0;
    let history = null;

    const ui = shell(root, "oe-pptx", "Presentation Editor");
    const undoBtn = toolBtn("Undo", { title: "Undo (Ctrl+Z)" });
    const redoBtn = toolBtn("Redo", { title: "Redo (Ctrl+Y)" });
    const addBtn = toolBtn("+ Slide", { title: "Add slide" });
    const delBtn = toolBtn("Delete", { title: "Delete slide" });
    ui.ribbon.appendChild(undoBtn);
    ui.ribbon.appendChild(redoBtn);
    ui.ribbon.appendChild(addBtn);
    ui.ribbon.appendChild(delBtn);
    ui.ribbon.appendChild(el("span", "oe-hint", "Edit slide text · Ctrl+Z / Ctrl+Y · Ctrl+S to save"));

    const layout = el("div", "oe-pptx-layout");
    const side = el("div", "oe-pptx-thumbs");
    const canvas = el("div", "oe-pptx-canvas");
    const slideCard = el("div", "oe-pptx-slide");
    const editor = el("div", "oe-pptx-editor");
    editor.contentEditable = "true";
    slideCard.appendChild(editor);
    canvas.appendChild(slideCard);
    layout.appendChild(side);
    layout.appendChild(canvas);
    ui.stage.appendChild(layout);

    function captureSnap() {
      return {
        slides: JSON.parse(JSON.stringify(slides)),
        active: active,
      };
    }

    function restoreSnap(snap) {
      slides.length = 0;
      ((snap && snap.slides) || [{ index: 1, text: "" }]).forEach(function (s) {
        slides.push({ index: s.index || 1, text: s.text || "" });
      });
      active = Math.max(0, Math.min((snap && snap.active) || 0, slides.length - 1));
      renderThumbs();
      syncEditor();
    }

    function noteChange(force) {
      onDirty(true);
      if (!history) return;
      if (force) history.push(true);
      else history.schedulePush();
    }

    function renderThumbs() {
      side.innerHTML = "";
      slides.forEach(function (slide, i) {
        const thumb = el("button", "oe-pptx-thumb" + (i === active ? " is-active" : ""));
        thumb.type = "button";
        thumb.innerHTML =
          "<span>" +
          (i + 1) +
          "</span><small>" +
          (slide.text || "Empty slide").slice(0, 40).replace(/</g, "&lt;") +
          "</small>";
        thumb.addEventListener("click", function () {
          active = i;
          renderThumbs();
          syncEditor();
        });
        side.appendChild(thumb);
      });
    }

    function syncEditor() {
      editor.innerText = slides[active] ? slides[active].text : "";
    }

    editor.addEventListener("input", function () {
      if (!slides[active]) return;
      slides[active].text = editor.innerText;
      noteChange(false);
      renderThumbs();
    });

    addBtn.addEventListener("click", function () {
      slides.push({ index: slides.length + 1, text: "" });
      active = slides.length - 1;
      renderThumbs();
      syncEditor();
      noteChange(true);
    });
    delBtn.addEventListener("click", function () {
      if (slides.length <= 1) return;
      slides.splice(active, 1);
      active = Math.max(0, active - 1);
      renderThumbs();
      syncEditor();
      noteChange(true);
    });
    undoBtn.addEventListener("click", function () {
      if (history) history.undo();
    });
    redoBtn.addEventListener("click", function () {
      if (history) history.redo();
    });

    renderThumbs();
    syncEditor();
    history = createDomHistory(captureSnap, restoreSnap, 50);

    return {
      destroy: function () {},
      getPayload: function () {
        return {
          kind: "pptx",
          slides: slides.map(function (s, i) {
            return { index: i + 1, text: s.text || "" };
          }),
        };
      },
      undo: function () {
        if (history) history.undo();
      },
      redo: function () {
        if (history) history.redo();
      },
    };
  }

  /* ===================== PDF ===================== */
  function mountPdf(root, toolbar, payload, onDirty) {
    toolbar.hidden = true;
    const pages = (payload.pages && payload.pages.length
      ? payload.pages
      : [{ index: 1, text: "" }]
    ).map(function (p, i) {
      return { index: p.index || i + 1, text: p.text || "" };
    });
    let history = null;

    const ui = shell(root, "oe-pdf", "PDF Editor");
    const undoBtn = toolBtn("Undo", { title: "Undo (Ctrl+Z)" });
    const redoBtn = toolBtn("Redo", { title: "Redo (Ctrl+Y)" });
    ui.ribbon.appendChild(undoBtn);
    ui.ribbon.appendChild(redoBtn);
    ui.ribbon.appendChild(el("span", "oe-hint", "Edit page text · Ctrl+Z / Ctrl+Y · layout simplifies on save"));

    const list = el("div", "oe-pdf-pages");

    function syncPagesFromDom() {
      const nodes = list.querySelectorAll(".oe-pdf-page");
      nodes.forEach(function (card, i) {
        const body = card.querySelector(".oe-pdf-body");
        if (!pages[i]) pages[i] = { index: i + 1, text: "" };
        pages[i].text = body ? body.innerText : "";
        pages[i].index = i + 1;
      });
      pages.length = nodes.length;
    }

    function captureSnap() {
      syncPagesFromDom();
      return {
        pages: pages.map(function (p, i) {
          return { index: i + 1, text: p.text || "" };
        }),
      };
    }

    function restoreSnap(snap) {
      const next = (snap && snap.pages) || [{ index: 1, text: "" }];
      pages.length = 0;
      next.forEach(function (p, i) {
        pages.push({ index: i + 1, text: p.text || "" });
      });
      renderPages();
    }

    function noteChange(force) {
      syncPagesFromDom();
      onDirty(true);
      if (!history) return;
      if (force) history.push(true);
      else history.schedulePush();
    }

    function renderPages() {
      list.innerHTML = "";
      pages.forEach(function (page) {
        const card = el("article", "oe-pdf-page");
        card.appendChild(el("header", "", "Page " + page.index));
        const body = el("div", "oe-pdf-body");
        body.contentEditable = "true";
        body.innerText = page.text || "";
        body.addEventListener("input", function () {
          page.text = body.innerText;
          noteChange(false);
        });
        card.appendChild(body);
        list.appendChild(card);
      });
    }

    ui.stage.appendChild(list);
    renderPages();
    history = createDomHistory(captureSnap, restoreSnap, 50);

    undoBtn.addEventListener("click", function () {
      if (history) history.undo();
    });
    redoBtn.addEventListener("click", function () {
      if (history) history.redo();
    });

    return {
      destroy: function () {},
      getPayload: function () {
        syncPagesFromDom();
        return {
          kind: "pdf",
          pages: pages.map(function (p, i) {
            return { index: i + 1, text: p.text || "" };
          }),
        };
      },
      undo: function () {
        if (history) history.undo();
      },
      redo: function () {
        if (history) history.redo();
      },
    };
  }

  /* ===================== IMAGE (Photoshop-lite) ===================== */
  function mountImage(root, toolbar, payload, onDirty) {
    toolbar.hidden = true;
    let tool = "brush";
    let color = "#111827";
    let size = 6;
    const history = makeHistory(35);

    const ui = shell(root, "oe-img", "Image Editor");
    const brushBtn = toolBtn("Brush", { active: true, title: "Brush" });
    const eraseBtn = toolBtn("Eraser", { title: "Eraser" });
    const textBtn = toolBtn("Text", { title: "Text" });
    const selectBtn = toolBtn("Select", { title: "Drag to select" });
    const colorInput = document.createElement("input");
    colorInput.type = "color";
    colorInput.value = color;
    colorInput.className = "oe-color";
    const sizeInput = document.createElement("input");
    sizeInput.type = "range";
    sizeInput.min = "1";
    sizeInput.max = "48";
    sizeInput.value = String(size);
    sizeInput.className = "oe-size";

    function setTool(name, btn) {
      tool = name;
      [brushBtn, eraseBtn, textBtn, selectBtn].forEach(function (b) {
        b.classList.remove("is-active");
      });
      btn.classList.add("is-active");
    }
    brushBtn.addEventListener("click", function () {
      setTool("brush", brushBtn);
    });
    eraseBtn.addEventListener("click", function () {
      setTool("eraser", eraseBtn);
    });
    textBtn.addEventListener("click", function () {
      setTool("text", textBtn);
    });
    selectBtn.addEventListener("click", function () {
      setTool("select", selectBtn);
    });
    colorInput.addEventListener("input", function () {
      color = colorInput.value;
    });
    sizeInput.addEventListener("input", function () {
      size = Number(sizeInput.value) || 6;
    });

    ui.ribbon.appendChild(brushBtn);
    ui.ribbon.appendChild(eraseBtn);
    ui.ribbon.appendChild(textBtn);
    ui.ribbon.appendChild(selectBtn);
    ui.ribbon.appendChild(colorInput);
    ui.ribbon.appendChild(sizeInput);
    const undoBtn = toolBtn("Undo", { title: "Undo (Ctrl+Z)" });
    const redoBtn = toolBtn("Redo", { title: "Redo (Ctrl+Y)" });
    ui.ribbon.appendChild(undoBtn);
    ui.ribbon.appendChild(redoBtn);
    ui.ribbon.appendChild(el("span", "oe-hint", "Mouse or touch drag · Ctrl+Z / Ctrl+Y"));

    undoBtn.addEventListener("click", function () {
      restore(history.undo());
    });
    redoBtn.addEventListener("click", function () {
      restore(history.redo());
    });

    const stage = el("div", "oe-img-stage");
    const canvas = document.createElement("canvas");
    canvas.className = "oe-img-canvas";
    const selBox = el("div", "oe-select-box");
    selBox.hidden = true;
    stage.appendChild(canvas);
    stage.appendChild(selBox);
    ui.stage.appendChild(stage);

    const ctx = canvas.getContext("2d");
    let drawing = false;
    let selectStart = null;
    let ready = false;
    const img = new Image();
    img.crossOrigin = "anonymous";

    function snapshot() {
      try {
        history.push(canvas.toDataURL("image/png"));
      } catch (_e) {}
    }
    function restore(dataUrl) {
      if (!dataUrl) return;
      const i = new Image();
      i.onload = function () {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(i, 0, 0);
        onDirty(true);
      };
      i.src = dataUrl;
    }

    img.onload = function () {
      const maxW = Math.min(1000, window.innerWidth - 100);
      const maxH = Math.min(520, window.innerHeight - 260);
      let w = img.naturalWidth || img.width;
      let h = img.naturalHeight || img.height;
      const scale = Math.min(1, maxW / w, maxH / h);
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      snapshot();
      ready = true;
      onDirty(true);
    };
    img.onerror = function () {
      ui.stage.innerHTML = '<p class="alert alert-error">Could not load image.</p>';
    };
    img.src =
      (payload.view_url || "") +
      (payload.view_url && payload.view_url.indexOf("?") >= 0 ? "&" : "?") +
      "t=" +
      Date.now();

    function pos(evt) {
      const rect = canvas.getBoundingClientRect();
      const src = evt.touches && evt.touches[0] ? evt.touches[0] : evt;
      return {
        x: ((src.clientX - rect.left) / rect.width) * canvas.width,
        y: ((src.clientY - rect.top) / rect.height) * canvas.height,
      };
    }

    function pointerDown(evt) {
      if (!ready) return;
      evt.preventDefault();
      const p = pos(evt);
      if (tool === "text") {
        const value = window.prompt("Text:");
        if (value) {
          snapshot();
          ctx.fillStyle = color;
          ctx.font = Math.max(14, size * 3) + "px DM Sans, sans-serif";
          ctx.fillText(value, p.x, p.y);
          onDirty(true);
        }
        return;
      }
      if (tool === "select") {
        selectStart = p;
        selBox.hidden = false;
        drawing = true;
        return;
      }
      drawing = true;
      snapshot();
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.lineWidth = size;
      if (tool === "eraser") {
        ctx.globalCompositeOperation = "destination-out";
        ctx.strokeStyle = "rgba(0,0,0,1)";
      } else {
        ctx.globalCompositeOperation = "source-over";
        ctx.strokeStyle = color;
      }
    }

    function pointerMove(evt) {
      if (!drawing || !ready) return;
      evt.preventDefault();
      const p = pos(evt);
      if (tool === "select" && selectStart) {
        const rect = canvas.getBoundingClientRect();
        const x1 = Math.min(selectStart.x, p.x);
        const y1 = Math.min(selectStart.y, p.y);
        const x2 = Math.max(selectStart.x, p.x);
        const y2 = Math.max(selectStart.y, p.y);
        selBox.style.left = (x1 / canvas.width) * rect.width + "px";
        selBox.style.top = (y1 / canvas.height) * rect.height + "px";
        selBox.style.width = ((x2 - x1) / canvas.width) * rect.width + "px";
        selBox.style.height = ((y2 - y1) / canvas.height) * rect.height + "px";
        return;
      }
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
      onDirty(true);
    }

    function pointerUp() {
      if (!drawing) return;
      drawing = false;
      ctx.globalCompositeOperation = "source-over";
      onDirty(true);
    }

    canvas.addEventListener("mousedown", pointerDown);
    canvas.addEventListener("mousemove", pointerMove);
    window.addEventListener("mouseup", pointerUp);
    canvas.addEventListener("touchstart", pointerDown, { passive: false });
    canvas.addEventListener("touchmove", pointerMove, { passive: false });
    window.addEventListener("touchend", pointerUp);

    return {
      destroy: function () {
        window.removeEventListener("mouseup", pointerUp);
        window.removeEventListener("touchend", pointerUp);
      },
      getFile: function () {
        return new Promise(function (resolve, reject) {
          const ext = (payload.extension || ".png").toLowerCase();
          const type = ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" : "image/png";
          canvas.toBlob(
            function (blob) {
              if (!blob) {
                reject(new Error("Could not export image."));
                return;
              }
              const name =
                (payload.filename || "image.png").replace(/\.[^.]+$/, "") + ext;
              resolve(new File([blob], name, { type: type }));
            },
            type,
            0.92
          );
        });
      },
      undo: function () {
        restore(history.undo());
      },
      redo: function () {
        restore(history.redo());
      },
    };
  }

  window.DocFileEditors = {
    mount: function (kind, root, toolbar, payload, onDirty) {
      if (kind === "txt") return mountTxt(root, toolbar, payload, onDirty);
      if (kind === "docx") return mountDocx(root, toolbar, payload, onDirty);
      if (kind === "xlsx") return mountXlsx(root, toolbar, payload, onDirty);
      if (kind === "pptx") return mountPptx(root, toolbar, payload, onDirty);
      if (kind === "pdf") return mountPdf(root, toolbar, payload, onDirty);
      if (kind === "image") return mountImage(root, toolbar, payload, onDirty);
      throw new Error("No editor for kind: " + kind);
    },
  };
})();
