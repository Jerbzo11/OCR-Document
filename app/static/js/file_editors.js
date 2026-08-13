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

  /* ===================== XLSX (Excel-like Home ribbon) ===================== */
  function mountXlsx(root, toolbar, payload, onDirty) {
    toolbar.hidden = true;
    const sheets = payload.sheets || { Sheet1: [[""]] };
    Object.keys(sheets).forEach(function (name) {
      sheets[name] = (sheets[name] || [[""]]).map(function (row) {
        return (row || []).map(normalizeSheetCell);
      });
    });
    const sheetMeta = {};
    const rawMeta = payload.sheet_meta && typeof payload.sheet_meta === "object" ? payload.sheet_meta : {};
    Object.keys(sheets).forEach(function (name) {
      const src = rawMeta[name] && typeof rawMeta[name] === "object" ? rawMeta[name] : {};
      sheetMeta[name] = {
        colWidths: Object.assign({}, src.colWidths || {}),
        rowHeights: Object.assign({}, src.rowHeights || {}),
      };
    });
    const DEFAULT_COL_W = 84;
    const DEFAULT_ROW_H = 24;
    const names = Object.keys(sheets);
    let active =
      payload.active_sheet && sheets[payload.active_sheet]
        ? payload.active_sheet
        : names[0];
    let history = null;
    let clipboard = null;
    let selecting = false;
    let editing = false;
    let formulaEditActive = false;
    let formulaPointing = false;
    let pointToken = null;
    let editCell = { r: 0, c: 0 };
    let anchor = { r: 0, c: 0 };
    let sel = { r1: 0, c1: 0, r2: 0, c2: 0 };
    let findQuery = "";
    let zoomPct = 100;
    let resizeCleanup = null;
    let showFormulas = false;
    let calcMode = "auto"; // auto | manual
    let recentFns = [];
    try {
      recentFns = JSON.parse(localStorage.getItem("oe-xlsx-recent-fns") || "[]") || [];
    } catch (_e) {
      recentFns = [];
    }
    const namedRanges =
      payload.named_ranges && typeof payload.named_ranges === "object"
        ? Object.assign({}, payload.named_ranges)
        : {};
    const watchList = [];
    let activeRibbonTab = "Home";
    let openPopup = null;

    const ui = shell(root, "oe-xlsx oe-excel", "Spreadsheet Editor");
    const menubar = el("div", "oe-excel-menubar");
    const ribbonHost = ui.ribbon;
    ribbonHost.innerHTML = "";
    ribbonHost.classList.add("oe-excel-ribbon-host");

    const homeRibbon = el("div", "oe-excel-ribbon");
    const formulasRibbon = el("div", "oe-excel-ribbon is-hidden");
    formulasRibbon.hidden = true;
    const stubRibbon = el("div", "oe-excel-ribbon oe-excel-ribbon-stub is-hidden");
    stubRibbon.hidden = true;
    stubRibbon.appendChild(
      el(
        "div",
        "oe-excel-stub-msg",
        "This tab’s full tools are next — use Home and Formulas for now."
      )
    );
    ribbonHost.appendChild(homeRibbon);
    ribbonHost.appendChild(formulasRibbon);
    ribbonHost.appendChild(stubRibbon);

    const tabButtons = {};
    ["File", "Home", "Insert", "Page Layout", "Formulas", "Data", "Review", "View"].forEach(
      function (tab) {
        const b = el("button", "oe-excel-menuitem" + (tab === "Home" ? " is-active" : ""));
        b.type = "button";
        b.textContent = tab;
        b.addEventListener("click", function () {
          switchRibbonTab(tab);
        });
        tabButtons[tab] = b;
        menubar.appendChild(b);
      }
    );
    ui.wrap.insertBefore(menubar, ribbonHost);

    function switchRibbonTab(tab) {
      activeRibbonTab = tab;
      Object.keys(tabButtons).forEach(function (name) {
        tabButtons[name].classList.toggle("is-active", name === tab);
      });
      const showHome = tab === "Home";
      const showFormulas = tab === "Formulas";
      const showStub = !showHome && !showFormulas;
      homeRibbon.hidden = !showHome;
      formulasRibbon.hidden = !showFormulas;
      stubRibbon.hidden = !showStub;
      homeRibbon.classList.toggle("is-hidden", !showHome);
      formulasRibbon.classList.toggle("is-hidden", !showFormulas);
      stubRibbon.classList.toggle("is-hidden", !showStub);
      if (tab === "File") {
        stubRibbon.querySelector(".oe-excel-stub-msg").textContent =
          "File tab: use Save in the editor header to create Editedv1, Editedv2, …";
      } else if (showStub) {
        stubRibbon.querySelector(".oe-excel-stub-msg").textContent =
          tab + " tab tools are next. Use Home or Formulas for now.";
      }
      closeOpenPopup();
    }

    const nameFormula = el("div", "oe-excel-name-formula");
    const nameBox = el("input", "oe-excel-name-box");
    nameBox.type = "text";
    nameBox.readOnly = true;
    nameBox.value = "A1";
    const fxControls = el("div", "oe-excel-fx-controls");
    const fxCancel = toolBtn("✕", { title: "Cancel" });
    const fxEnter = toolBtn("✓", { title: "Enter" });
    const fxInsertBtn = toolBtn("fx", { title: "Insert Function" });
    fxInsertBtn.classList.add("oe-fx-insert-btn");
    const formula = el("input", "oe-formula-input");
    formula.type = "text";
    formula.placeholder = "Type =SUM( then drag cells · Enter to compute";
    fxControls.appendChild(fxCancel);
    fxControls.appendChild(fxEnter);
    fxControls.appendChild(fxInsertBtn);
    nameFormula.appendChild(nameBox);
    nameFormula.appendChild(fxControls);
    nameFormula.appendChild(formula);
    ribbonHost.appendChild(nameFormula);

    const statusBar = el("div", "oe-excel-statusbar");
    const tabs = el("div", "oe-sheet-tabs");
    const zoomBar = el("div", "oe-excel-zoombar");
    const zoomOutBtn = toolBtn("−", { title: "Zoom out" });
    const zoomLabel = el("button", "oe-excel-zoom-label", "100%");
    zoomLabel.type = "button";
    zoomLabel.title = "Reset zoom to 100%";
    const zoomInBtn = toolBtn("+", { title: "Zoom in" });
    zoomBar.appendChild(zoomOutBtn);
    zoomBar.appendChild(zoomLabel);
    zoomBar.appendChild(zoomInBtn);
    statusBar.appendChild(tabs);
    statusBar.appendChild(zoomBar);

    const wrap = el("div", "oe-sheet-wrap");
    const table = el("table", "oe-sheet-table");
    const cellEditor = el("input", "oe-cell-editor");
    cellEditor.type = "text";
    cellEditor.spellcheck = false;
    cellEditor.autocomplete = "off";
    cellEditor.hidden = true;
    cellEditor.setAttribute("aria-label", "Cell editor");
    const fillHandle = el("div", "oe-fill-handle");
    fillHandle.title = "Drag to fill cells";
    fillHandle.hidden = true;
    wrap.appendChild(table);
    wrap.appendChild(cellEditor);
    wrap.appendChild(fillHandle);
    ui.stage.appendChild(wrap);
    ui.stage.appendChild(statusBar);

    let fillDragging = false;
    let fillSource = null;
    let fillPreview = null;
    let editSnapshot = "";
    let cellEditorOpen = false;

    function ensureMeta(name) {
      const key = name || active;
      if (!sheetMeta[key]) {
        sheetMeta[key] = { colWidths: {}, rowHeights: {} };
      }
      if (!sheetMeta[key].colWidths) sheetMeta[key].colWidths = {};
      if (!sheetMeta[key].rowHeights) sheetMeta[key].rowHeights = {};
      return sheetMeta[key];
    }

    function colWidthPx(c) {
      const raw = ensureMeta(active).colWidths[String(c)];
      const n = Number(raw);
      return Number.isFinite(n) && n > 0 ? n : DEFAULT_COL_W;
    }

    function rowHeightPx(r) {
      const raw = ensureMeta(active).rowHeights[String(r)];
      const n = Number(raw);
      return Number.isFinite(n) && n > 0 ? n : DEFAULT_ROW_H;
    }

    function setColWidthPx(c, px) {
      ensureMeta(active).colWidths[String(c)] = Math.max(36, Math.min(900, Math.round(px)));
    }

    function setRowHeightPx(r, px) {
      ensureMeta(active).rowHeights[String(r)] = Math.max(14, Math.min(400, Math.round(px)));
    }

    function shiftIndexMap(map, at, delta) {
      const next = {};
      Object.keys(map || {}).forEach(function (k) {
        const i = Number(k);
        if (!Number.isFinite(i)) return;
        if (delta > 0) {
          if (i >= at) next[String(i + delta)] = map[k];
          else next[String(i)] = map[k];
        } else {
          const del = -delta;
          if (i >= at && i < at + del) return;
          if (i >= at + del) next[String(i - del)] = map[k];
          else next[String(i)] = map[k];
        }
      });
      return next;
    }

    function applyZoom() {
      const z = Math.max(50, Math.min(200, zoomPct)) / 100;
      zoomPct = Math.round(z * 100);
      table.style.fontSize = 0.88 * z + "rem";
      const padY = Math.max(2, Math.round(5.6 * z));
      const padX = Math.max(2, Math.round(7.2 * z));
      const pad =
        padY / 16 + "rem " + padX / 16 + "rem";
      const cornerW = Math.round(40 * z) + "px";
      table.querySelectorAll("th.oe-corner, tbody th.oe-row-header").forEach(function (cell) {
        cell.style.width = cornerW;
        cell.style.minWidth = cornerW;
        cell.style.maxWidth = cornerW;
        cell.style.padding = pad;
      });
      table.querySelectorAll("thead th.oe-col-header").forEach(function (th) {
        const c = Number(th.dataset.c);
        const w = Math.round(colWidthPx(c) * z) + "px";
        th.style.width = w;
        th.style.minWidth = w;
        th.style.maxWidth = w;
        th.style.padding = pad;
      });
      table.querySelectorAll("tbody tr[data-r]").forEach(function (tr) {
        const r = Number(tr.dataset.r);
        const h = Math.round(rowHeightPx(r) * z) + "px";
        tr.style.height = h;
        tr.querySelectorAll("th, td").forEach(function (cell) {
          cell.style.height = h;
          cell.style.padding = pad;
        });
      });
      table.querySelectorAll("td[data-c]").forEach(function (td) {
        const c = Number(td.dataset.c);
        const w = Math.round(colWidthPx(c) * z) + "px";
        td.style.width = w;
        td.style.minWidth = w;
        td.style.maxWidth = w;
      });
      zoomLabel.textContent = zoomPct + "%";
      wrap.classList.toggle("is-zoomed-out", zoomPct < 100);
    }

    function endResizeDrag() {
      if (typeof resizeCleanup === "function") {
        resizeCleanup();
        resizeCleanup = null;
      }
      document.body.classList.remove("oe-resizing-col", "oe-resizing-row");
    }

    function startColResize(c, startX) {
      endResizeDrag();
      const startW = colWidthPx(c);
      const z = Math.max(50, Math.min(200, zoomPct)) / 100;
      document.body.classList.add("oe-resizing-col");
      function onMove(e) {
        const dx = (e.clientX - startX) / z;
        setColWidthPx(c, startW + dx);
        applyZoom();
      }
      function onUp() {
        endResizeDrag();
        noteChange(true);
      }
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
      resizeCleanup = function () {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
      };
    }

    function startRowResize(r, startY) {
      endResizeDrag();
      const startH = rowHeightPx(r);
      const z = Math.max(50, Math.min(200, zoomPct)) / 100;
      document.body.classList.add("oe-resizing-row");
      function onMove(e) {
        const dy = (e.clientY - startY) / z;
        setRowHeightPx(r, startH + dy);
        applyZoom();
      }
      function onUp() {
        endResizeDrag();
        noteChange(true);
      }
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
      resizeCleanup = function () {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
      };
    }

    function setZoom(next) {
      zoomPct = next;
      applyZoom();
    }

    zoomOutBtn.addEventListener("click", function () {
      setZoom(zoomPct - 10);
    });
    zoomInBtn.addEventListener("click", function () {
      setZoom(zoomPct + 10);
    });
    zoomLabel.addEventListener("click", function () {
      setZoom(100);
    });
    wrap.addEventListener(
      "wheel",
      function (e) {
        if (!(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        setZoom(zoomPct + (e.deltaY < 0 ? 10 : -10));
      },
      { passive: false }
    );

    function normalizeSheetCell(raw) {
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        return {
          v: raw.v == null ? "" : String(raw.v),
          s: Object.assign({}, raw.s || {}),
        };
      }
      return { v: raw == null ? "" : String(raw), s: {} };
    }

    function cellAt(r, c) {
      const rows = sheets[active];
      ensureSize(rows, r + 1, c + 1);
      rows[r][c] = normalizeSheetCell(rows[r][c]);
      return rows[r][c];
    }

    function ensureSize(rows, minR, minC) {
      while (rows.length < minR) rows.push([]);
      rows.forEach(function (row) {
        while (row.length < minC) row.push(normalizeSheetCell(""));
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

    function addr(r, c) {
      return colName(c) + String(r + 1);
    }

    function parseAddr(token) {
      const m = /^([A-Za-z]+)(\d+)$/.exec(String(token || "").trim());
      if (!m) return null;
      let c = 0;
      const letters = m[1].toUpperCase();
      for (let i = 0; i < letters.length; i += 1) {
        c = c * 26 + (letters.charCodeAt(i) - 64);
      }
      return { r: Number(m[2]) - 1, c: c - 1 };
    }

    function rangeRef(range) {
      const n = normSel(range);
      if (n.r1 === n.r2 && n.c1 === n.c2) return addr(n.r1, n.c1);
      return addr(n.r1, n.c1) + ":" + addr(n.r2, n.c2);
    }

    function isFormulaMode() {
      const fv = String(
        (cellEditorOpen ? cellEditor.value : formula.value) || ""
      );
      if (formulaEditActive && /^\s*=/.test(fv)) return true;
      if (editing && /^\s*=/.test(fv)) return true;
      return false;
    }

    function armFormulaEdit() {
      editing = true;
      formulaEditActive = /^\s*=/.test(String(formula.value || ""));
    }

    function disarmFormulaEdit() {
      editing = false;
      formulaEditActive = false;
      formulaPointing = false;
      pointToken = null;
    }

    function findFormulaInsertSite(v) {
      const text = String(v || "");
      // Prefer replacing argument inside the last open function call: =SUM( … )
      const open = text.lastIndexOf("(");
      if (open >= 0) {
        const afterOpen = text.slice(open + 1);
        const closeRel = afterOpen.indexOf(")");
        const inside = (closeRel >= 0 ? afterOpen.slice(0, closeRel) : afterOpen).trim();
        if (
          inside === "" ||
          /^[A-Za-z]{1,3}\d{1,7}(?::[A-Za-z]{1,3}\d{1,7})?$/i.test(inside)
        ) {
          return {
            start: open + 1,
            end: closeRel >= 0 ? open + 1 + closeRel : text.length,
            needsClose: closeRel < 0,
          };
        }
      }
      // After = or operator at end (e.g. = / =A1+ )
      const m = /^(.*?)([A-Za-z]{1,3}\d{1,7}(?::[A-Za-z]{1,3}\d{1,7})?)?$/i.exec(text);
      if (m && /[=+\-*/,]$/.test(m[1] || "")) {
        const start = (m[1] || "").length;
        return {
          start: start,
          end: text.length,
          needsClose: false,
        };
      }
      return { start: text.length, end: text.length, needsClose: false };
    }

    function applyPointRange(range) {
      const ref = rangeRef(range);
      let v = String(formula.value || "");
      if (!/^\s*=/.test(v)) v = "=" + v;

      if (pointToken && pointToken.start >= 0 && pointToken.end >= pointToken.start) {
        const tail = v.slice(pointToken.end);
        v = v.slice(0, pointToken.start) + ref + tail;
        pointToken = {
          start: pointToken.start,
          end: pointToken.start + ref.length,
        };
      } else {
        const site = findFormulaInsertSite(v);
        let left = v.slice(0, site.start);
        let right = v.slice(site.end);
        if (site.needsClose && right.charAt(0) !== ")") right = ")" + right;
        v = left + ref + right;
        pointToken = { start: site.start, end: site.start + ref.length };
      }

      formula.value = v;
      if (cellEditorOpen) cellEditor.value = v;
      formulaEditActive = true;
      editing = true;
      mirrorFormulaToEditCell();
      window.setTimeout(function () {
        try {
          const target = cellEditorOpen ? cellEditor : formula;
          target.focus();
          target.setSelectionRange(pointToken.end, pointToken.end);
        } catch (_e) {}
      }, 0);
    }

    function cellNumeric(r, c, visiting) {
      const key = r + ":" + c;
      if (visiting[key]) return NaN;
      const raw = String(cellAt(r, c).v || "").trim();
      if (raw === "") return NaN;
      visiting[key] = true;
      const val = evalFormulaValue(raw, visiting);
      delete visiting[key];
      return val;
    }

    function collectNums(argText, visiting) {
      const nums = [];
      collectCellValues(argText, visiting).forEach(function (v) {
        if (typeof v === "number" && !isNaN(v)) nums.push(v);
      });
      return nums;
    }

    function collectCellValues(argText, visiting) {
      const out = [];
      String(argText || "")
        .split(",")
        .forEach(function (part) {
          part = part.trim();
          if (!part) return;
          const rm = /^([A-Za-z]+\d+)\s*:\s*([A-Za-z]+\d+)$/i.exec(part);
          if (rm) {
            const a = parseAddr(rm[1]);
            const b = parseAddr(rm[2]);
            if (!a || !b) return;
            const r1 = Math.min(a.r, b.r);
            const r2 = Math.max(a.r, b.r);
            const c1 = Math.min(a.c, b.c);
            const c2 = Math.max(a.c, b.c);
            for (let r = r1; r <= r2; r += 1) {
              for (let c = c1; c <= c2; c += 1) {
                const raw = String(cellAt(r, c).v || "").trim();
                if (raw === "") continue;
                if (/^\s*=/.test(raw)) {
                  const v = evalFormulaValue(raw, visiting);
                  if (v !== "" && v != null && !(typeof v === "number" && isNaN(v))) out.push(v);
                } else {
                  const n = Number(String(raw).replace(/,/g, ""));
                  out.push(isNaN(n) ? raw : n);
                }
              }
            }
            return;
          }
          const a = parseAddr(part);
          if (a) {
            const raw = String(cellAt(a.r, a.c).v || "").trim();
            if (raw === "") return;
            if (/^\s*=/.test(raw)) {
              const v = evalFormulaValue(raw, visiting);
              if (v !== "" && v != null && !(typeof v === "number" && isNaN(v))) out.push(v);
            } else {
              const n = Number(String(raw).replace(/,/g, ""));
              out.push(isNaN(n) ? raw : n);
            }
            return;
          }
          if (/^".*"$/.test(part)) {
            out.push(part.slice(1, -1));
            return;
          }
          const n = Number(part);
          if (!isNaN(n)) out.push(n);
        });
      return out;
    }

    function splitFnArgs(s) {
      const args = [];
      let cur = "";
      let depth = 0;
      let inQ = false;
      for (let i = 0; i < s.length; i += 1) {
        const ch = s.charAt(i);
        if (ch === '"') {
          inQ = !inQ;
          cur += ch;
          continue;
        }
        if (!inQ) {
          if (ch === "(") depth += 1;
          if (ch === ")") depth -= 1;
          if (ch === "," && depth === 0) {
            args.push(cur.trim());
            cur = "";
            continue;
          }
        }
        cur += ch;
      }
      if (cur.trim() !== "") args.push(cur.trim());
      return args;
    }

    function cellNumericOrText(r, c, visiting) {
      const key = r + ":" + c;
      if (visiting[key]) return NaN;
      const raw = String(cellAt(r, c).v || "").trim();
      if (raw === "") return "";
      visiting[key] = true;
      let val;
      if (/^\s*=/.test(raw)) val = evalFormulaValue(raw, visiting);
      else {
        const n = Number(String(raw).replace(/,/g, ""));
        val = isNaN(n) ? raw : n;
      }
      delete visiting[key];
      return val;
    }

    function evalAtom(token, visiting) {
      const t = String(token || "").trim();
      if (t === "") return "";
      if (/^#(NAME\?|VALUE!|N\/A|REF!|DIV\/0!)$/i.test(t)) return t.toUpperCase();
      if (/^".*"$/.test(t)) return t.slice(1, -1);
      if (/^TRUE$/i.test(t)) return true;
      if (/^FALSE$/i.test(t)) return false;
      if (/^-?\d+(?:\.\d+)?$/.test(t)) return Number(t);
      if (namedRanges[t]) return evalAtom(namedRanges[t], visiting);
      const namedKey = Object.keys(namedRanges).find(function (k) {
        return k.toUpperCase() === t.toUpperCase();
      });
      if (namedKey) return evalAtom(namedRanges[namedKey], visiting);
      const addrTok = parseAddr(t);
      if (addrTok) return cellNumericOrText(addrTok.r, addrTok.c, visiting);
      return evalFormulaValue("=" + t, visiting);
    }

    function toNum(v) {
      if (typeof v === "number") return v;
      if (typeof v === "boolean") return v ? 1 : 0;
      if (v == null || v === "") return NaN;
      return Number(String(v).replace(/,/g, ""));
    }

    function truthy(v) {
      if (typeof v === "boolean") return v;
      if (typeof v === "number") return v !== 0 && !isNaN(v);
      if (v == null) return false;
      const s = String(v).trim();
      if (s === "" || s.toUpperCase() === "FALSE") return false;
      if (s.toUpperCase() === "TRUE") return true;
      const n = Number(s);
      if (!isNaN(n)) return n !== 0;
      return s.length > 0;
    }

    function callSheetFn(name, argsStr, visiting) {
      const fn = String(name || "").toUpperCase();
      const args = splitFnArgs(argsStr);
      const nums = collectNums(argsStr, visiting);
      const vals = collectCellValues(argsStr, visiting);
      const a0 = function () { return evalAtom(args[0], visiting); };
      const a1 = function () { return evalAtom(args[1], visiting); };
      const a2 = function () { return evalAtom(args[2], visiting); };
      const n0 = function () { return toNum(a0()); };
      const n1 = function () { return toNum(a1()); };
      const n2 = function () { return toNum(a2()); };
      const s0 = function () {
        const v = a0();
        return v == null ? "" : String(v);
      };

      function excelSerialFromDate(d) {
        // Excel serial day (UTC), epoch 1899-12-30
        return (d.getTime() - Date.UTC(1899, 11, 30)) / 86400000;
      }
      function dateFromExcelSerial(n) {
        return new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86400000);
      }
      function parseDateLike(v) {
        if (typeof v === "number" && !isNaN(v)) return dateFromExcelSerial(v);
        const d = new Date(String(v));
        return isNaN(d.getTime()) ? null : d;
      }
      function matchCriteria(val, criteria) {
        const c = criteria == null ? "" : String(criteria);
        const m = /^(<=|>=|<>|<|>|=)?(.*)$/.exec(c);
        const op = m[1] || "=";
        const rhsRaw = m[2];
        const rhsNum = Number(String(rhsRaw).replace(/,/g, ""));
        const valNum = toNum(val);
        const bothNum = !isNaN(valNum) && !isNaN(rhsNum) && String(rhsRaw).trim() !== "";
        if (bothNum) {
          if (op === "=") return valNum === rhsNum;
          if (op === "<>") return valNum !== rhsNum;
          if (op === "<") return valNum < rhsNum;
          if (op === ">") return valNum > rhsNum;
          if (op === "<=") return valNum <= rhsNum;
          if (op === ">=") return valNum >= rhsNum;
        }
        const lhs = String(val == null ? "" : val).toLowerCase();
        const rhs = String(rhsRaw).toLowerCase();
        if (op === "<>") return lhs !== rhs;
        if (op === "=") return lhs === rhs;
        return lhs === rhs;
      }
      function expandRangeAddrs(token) {
        let part = String(token || "").trim();
        if (namedRanges[part]) part = String(namedRanges[part]);
        else {
          const up = part.toUpperCase();
          const hit = Object.keys(namedRanges).find(function (k) {
            return k.toUpperCase() === up;
          });
          if (hit) part = String(namedRanges[hit]);
        }
        part = part.replace(/\$/g, "");
        const rm = /^([A-Za-z]+\d+)\s*:\s*([A-Za-z]+\d+)$/i.exec(part);
        const cells = [];
        if (rm) {
          const a = parseAddr(rm[1]);
          const b = parseAddr(rm[2]);
          if (!a || !b) return cells;
          const r1 = Math.min(a.r, b.r);
          const r2 = Math.max(a.r, b.r);
          const c1 = Math.min(a.c, b.c);
          const c2 = Math.max(a.c, b.c);
          for (let r = r1; r <= r2; r += 1) {
            for (let c = c1; c <= c2; c += 1) cells.push({ r: r, c: c });
          }
          return cells;
        }
        const one = parseAddr(part);
        if (one) cells.push(one);
        return cells;
      }
      function stdev(sample) {
        if (!nums.length) return 0;
        const mean = nums.reduce(function (a, b) { return a + b; }, 0) / nums.length;
        const denom = sample ? nums.length - 1 : nums.length;
        if (denom <= 0) return 0;
        const sse = nums.reduce(function (a, b) { return a + (b - mean) * (b - mean); }, 0);
        return Math.sqrt(sse / denom);
      }

      // ---- Math / aggregate ----
      if (fn === "SUM") return nums.reduce(function (a, b) { return a + b; }, 0);
      if (fn === "SUMSQ") return nums.reduce(function (a, b) { return a + b * b; }, 0);
      if (fn === "PRODUCT") {
        return nums.length ? nums.reduce(function (a, b) { return a * b; }, 1) : 0;
      }
      if (fn === "AVERAGE" || fn === "AVG" || fn === "MEAN") {
        return nums.length ? nums.reduce(function (a, b) { return a + b; }, 0) / nums.length : 0;
      }
      if (fn === "COUNT") return nums.length;
      if (fn === "COUNTA") return vals.length;
      if (fn === "COUNTBLANK") {
        let blank = 0;
        args.forEach(function (tok) {
          expandRangeAddrs(tok).forEach(function (pos) {
            if (String(cellAt(pos.r, pos.c).v || "").trim() === "") blank += 1;
          });
        });
        return blank;
      }
      if (fn === "MIN") return nums.length ? Math.min.apply(null, nums) : 0;
      if (fn === "MAX") return nums.length ? Math.max.apply(null, nums) : 0;
      if (fn === "MEDIAN") {
        if (!nums.length) return 0;
        const s = nums.slice().sort(function (a, b) { return a - b; });
        const mid = Math.floor(s.length / 2);
        return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
      }
      if (fn === "MODE" || fn === "MODE.SNGL") {
        if (!nums.length) return 0;
        const freq = {};
        let best = nums[0];
        let bestN = 0;
        nums.forEach(function (n) {
          freq[n] = (freq[n] || 0) + 1;
          if (freq[n] > bestN) {
            bestN = freq[n];
            best = n;
          }
        });
        return best;
      }
      if (fn === "LARGE") {
        const s = nums.slice().sort(function (a, b) { return b - a; });
        const k = Math.max(1, Math.floor(n1() || 1)) - 1;
        return s[k] != null ? s[k] : 0;
      }
      if (fn === "SMALL") {
        const s = nums.slice().sort(function (a, b) { return a - b; });
        const k = Math.max(1, Math.floor(n1() || 1)) - 1;
        return s[k] != null ? s[k] : 0;
      }
      if (fn === "STDEV" || fn === "STDEV.S") return stdev(true);
      if (fn === "STDEVP" || fn === "STDEV.P") return stdev(false);
      if (fn === "VAR" || fn === "VAR.S") {
        const s = stdev(true);
        return s * s;
      }
      if (fn === "VARP" || fn === "VAR.P") {
        const s = stdev(false);
        return s * s;
      }
      if (fn === "SUMPRODUCT") {
        // Simple: product of paired nums from first two ranges, else product of all nums
        if (args.length >= 2) {
          const a = expandRangeAddrs(args[0]);
          const b = expandRangeAddrs(args[1]);
          const len = Math.min(a.length, b.length);
          let sum = 0;
          for (let i = 0; i < len; i += 1) {
            const va = toNum(cellNumericOrText(a[i].r, a[i].c, visiting));
            const vb = toNum(cellNumericOrText(b[i].r, b[i].c, visiting));
            if (!isNaN(va) && !isNaN(vb)) sum += va * vb;
          }
          return sum;
        }
        return nums.reduce(function (a, b) { return a + b; }, 0);
      }
      if (fn === "SUMIF") {
        const range = expandRangeAddrs(args[0]);
        const crit = args[1] != null ? evalAtom(args[1], visiting) : "";
        const sumRange = args[2] != null ? expandRangeAddrs(args[2]) : range;
        let sum = 0;
        for (let i = 0; i < range.length; i += 1) {
          const rv = cellNumericOrText(range[i].r, range[i].c, visiting);
          if (!matchCriteria(rv, crit)) continue;
          const pos = sumRange[i] || range[i];
          const sv = toNum(cellNumericOrText(pos.r, pos.c, visiting));
          if (!isNaN(sv)) sum += sv;
        }
        return sum;
      }
      if (fn === "COUNTIF") {
        const range = expandRangeAddrs(args[0]);
        const crit = args[1] != null ? evalAtom(args[1], visiting) : "";
        let count = 0;
        range.forEach(function (pos) {
          const rv = cellNumericOrText(pos.r, pos.c, visiting);
          if (matchCriteria(rv, crit)) count += 1;
        });
        return count;
      }
      if (fn === "AVERAGEIF") {
        const range = expandRangeAddrs(args[0]);
        const crit = args[1] != null ? evalAtom(args[1], visiting) : "";
        const avgRange = args[2] != null ? expandRangeAddrs(args[2]) : range;
        let sum = 0;
        let count = 0;
        for (let i = 0; i < range.length; i += 1) {
          const rv = cellNumericOrText(range[i].r, range[i].c, visiting);
          if (!matchCriteria(rv, crit)) continue;
          const pos = avgRange[i] || range[i];
          const sv = toNum(cellNumericOrText(pos.r, pos.c, visiting));
          if (!isNaN(sv)) {
            sum += sv;
            count += 1;
          }
        }
        return count ? sum / count : 0;
      }

      // ---- Math ----
      if (fn === "ABS") return Math.abs(n0());
      if (fn === "SIGN") {
        const n = n0();
        return n > 0 ? 1 : n < 0 ? -1 : 0;
      }
      if (fn === "INT") return Math.floor(n0());
      if (fn === "TRUNC") {
        const n = n0();
        const d = args[1] != null ? n1() : 0;
        const f = Math.pow(10, d || 0);
        return (n < 0 ? -1 : 1) * Math.floor(Math.abs(n) * f) / f;
      }
      if (fn === "CEILING" || fn === "CEILING.MATH") {
        const n = n0();
        const sig = args[1] != null ? Math.abs(n1()) || 1 : 1;
        return Math.ceil(n / sig) * sig;
      }
      if (fn === "FLOOR" || fn === "FLOOR.MATH") {
        const n = n0();
        const sig = args[1] != null ? Math.abs(n1()) || 1 : 1;
        return Math.floor(n / sig) * sig;
      }
      if (fn === "ROUND") {
        const n = n0();
        const d = args[1] != null ? n1() : 0;
        const f = Math.pow(10, d || 0);
        return Math.round(n * f) / f;
      }
      if (fn === "ROUNDUP") {
        const n = n0();
        const d = args[1] != null ? n1() : 0;
        const f = Math.pow(10, d || 0);
        return (n >= 0 ? Math.ceil(n * f) : Math.floor(n * f)) / f;
      }
      if (fn === "ROUNDDOWN") {
        const n = n0();
        const d = args[1] != null ? n1() : 0;
        const f = Math.pow(10, d || 0);
        return (n >= 0 ? Math.floor(n * f) : Math.ceil(n * f)) / f;
      }
      if (fn === "MOD") {
        const n = n0();
        const d = n1();
        return d ? ((n % d) + d) % d : NaN;
      }
      if (fn === "POWER" || fn === "POW") return Math.pow(n0(), n1());
      if (fn === "SQRT") return Math.sqrt(n0());
      if (fn === "EXP") return Math.exp(n0());
      if (fn === "LN") return Math.log(n0());
      if (fn === "LOG10") return Math.log(n0()) / Math.LN10;
      if (fn === "LOG") {
        const n = n0();
        const base = args[1] != null ? n1() : 10;
        return Math.log(n) / Math.log(base);
      }
      if (fn === "PI") return Math.PI;
      if (fn === "RAND") return Math.random();
      if (fn === "RANDBETWEEN") {
        const lo = Math.ceil(n0());
        const hi = Math.floor(n1());
        return Math.floor(Math.random() * (hi - lo + 1)) + lo;
      }
      if (fn === "EVEN") {
        const n = n0();
        const e = n >= 0 ? Math.ceil(n) : Math.floor(n);
        return e % 2 === 0 ? e : e + (n >= 0 ? 1 : -1);
      }
      if (fn === "ODD") {
        const n = n0();
        let e = n >= 0 ? Math.ceil(n) : Math.floor(n);
        if (e % 2 === 0) e += n >= 0 ? 1 : -1;
        return e;
      }
      if (fn === "FACT") {
        const n = Math.floor(n0());
        if (n < 0 || n > 170) return NaN;
        let f = 1;
        for (let i = 2; i <= n; i += 1) f *= i;
        return f;
      }
      if (fn === "SIN") return Math.sin(n0());
      if (fn === "COS") return Math.cos(n0());
      if (fn === "TAN") return Math.tan(n0());
      if (fn === "ASIN") return Math.asin(n0());
      if (fn === "ACOS") return Math.acos(n0());
      if (fn === "ATAN") return Math.atan(n0());
      if (fn === "ATAN2") return Math.atan2(n0(), n1());
      if (fn === "DEGREES") return (n0() * 180) / Math.PI;
      if (fn === "RADIANS") return (n0() * Math.PI) / 180;

      // ---- Logical ----
      if (fn === "IF") {
        return truthy(a0())
          ? evalAtom(args[1] != null ? args[1] : "TRUE", visiting)
          : evalAtom(args[2] != null ? args[2] : "FALSE", visiting);
      }
      if (fn === "IFS") {
        for (let i = 0; i + 1 < args.length; i += 2) {
          if (truthy(evalAtom(args[i], visiting))) return evalAtom(args[i + 1], visiting);
        }
        return "#N/A";
      }
      if (fn === "IFERROR") {
        const v = a0();
        if (
          v === "#VALUE!" ||
          v === "#NAME?" ||
          v === "#N/A" ||
          v === "#DIV/0!" ||
          (typeof v === "number" && isNaN(v))
        ) {
          return a1();
        }
        return v;
      }
      if (fn === "IFNA") {
        const v = a0();
        return v === "#N/A" ? a1() : v;
      }
      if (fn === "AND") {
        return args.every(function (a) { return truthy(evalAtom(a, visiting)); });
      }
      if (fn === "OR") {
        return args.some(function (a) { return truthy(evalAtom(a, visiting)); });
      }
      if (fn === "XOR") {
        let t = 0;
        args.forEach(function (a) {
          if (truthy(evalAtom(a, visiting))) t += 1;
        });
        return t % 2 === 1;
      }
      if (fn === "NOT") return !truthy(a0());
      if (fn === "TRUE") return true;
      if (fn === "FALSE") return false;

      // ---- Text ----
      if (fn === "LEN") return s0().length;
      if (fn === "UPPER") return s0().toUpperCase();
      if (fn === "LOWER") return s0().toLowerCase();
      if (fn === "PROPER") {
        return s0().replace(/\w\S*/g, function (w) {
          return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
        });
      }
      if (fn === "TRIM") return s0().replace(/\s+/g, " ").trim();
      if (fn === "CLEAN") return s0().replace(/[\x00-\x1F]/g, "");
      if (fn === "LEFT") {
        const n = args[1] != null ? n1() : 1;
        return s0().slice(0, Math.max(0, n || 0));
      }
      if (fn === "RIGHT") {
        const s = s0();
        const n = args[1] != null ? n1() : 1;
        return s.slice(Math.max(0, s.length - (n || 0)));
      }
      if (fn === "MID") {
        const s = s0();
        const start = Math.max(1, Math.floor(n1() || 1)) - 1;
        const len = Math.max(0, Math.floor(n2() || 0));
        return s.substr(start, len);
      }
      if (fn === "REPT") {
        const n = Math.max(0, Math.floor(n1() || 0));
        return n > 5000 ? "#VALUE!" : s0().repeat(n);
      }
      if (fn === "REPLACE") {
        const s = s0();
        const start = Math.max(1, Math.floor(n1() || 1)) - 1;
        const len = Math.max(0, Math.floor(n2() || 0));
        const rep = args[3] != null ? String(evalAtom(args[3], visiting) == null ? "" : evalAtom(args[3], visiting)) : "";
        return s.slice(0, start) + rep + s.slice(start + len);
      }
      if (fn === "SUBSTITUTE") {
        const s = s0();
        const oldS = String(a1() == null ? "" : a1());
        const newS = String(a2() == null ? "" : a2());
        const instance = args[3] != null ? Math.floor(toNum(evalAtom(args[3], visiting))) : 0;
        if (!instance) return s.split(oldS).join(newS);
        let seen = 0;
        let out = "";
        let i = 0;
        while (i < s.length) {
          if (s.substr(i, oldS.length) === oldS) {
            seen += 1;
            if (seen === instance) {
              out += newS;
              i += oldS.length;
              continue;
            }
          }
          out += s.charAt(i);
          i += 1;
        }
        return out;
      }
      if (fn === "FIND") {
        const findText = String(a0() == null ? "" : a0());
        const within = String(a1() == null ? "" : a1());
        const start = args[2] != null ? Math.max(1, Math.floor(n2())) : 1;
        const idx = within.indexOf(findText, start - 1);
        return idx < 0 ? "#VALUE!" : idx + 1;
      }
      if (fn === "SEARCH") {
        const findText = String(a0() == null ? "" : a0()).toLowerCase();
        const within = String(a1() == null ? "" : a1()).toLowerCase();
        const start = args[2] != null ? Math.max(1, Math.floor(n2())) : 1;
        const idx = within.indexOf(findText, start - 1);
        return idx < 0 ? "#VALUE!" : idx + 1;
      }
      if (fn === "EXACT") return s0() === String(a1() == null ? "" : a1());
      if (fn === "VALUE") {
        const n = Number(String(s0()).replace(/,/g, ""));
        return isNaN(n) ? "#VALUE!" : n;
      }
      if (fn === "T") {
        const v = a0();
        return typeof v === "string" ? v : "";
      }
      if (fn === "N") {
        const v = a0();
        if (typeof v === "number") return v;
        if (typeof v === "boolean") return v ? 1 : 0;
        return 0;
      }
      if (fn === "CHAR") return String.fromCharCode(Math.floor(n0()) || 0);
      if (fn === "CODE") return s0().charCodeAt(0) || 0;
      if (fn === "CONCAT" || fn === "CONCATENATE") {
        return args
          .map(function (a) {
            const v = evalAtom(a, visiting);
            return v == null ? "" : String(v);
          })
          .join("");
      }
      if (fn === "TEXTJOIN") {
        const delim = String(a0() == null ? "" : a0());
        const ignoreEmpty = truthy(a1());
        const parts = [];
        for (let i = 2; i < args.length; i += 1) {
          collectCellValues(args[i], visiting).forEach(function (v) {
            const s = v == null ? "" : String(v);
            if (ignoreEmpty && s === "") return;
            parts.push(s);
          });
          if (!expandRangeAddrs(args[i]).length && args[i]) {
            const v = evalAtom(args[i], visiting);
            const s = v == null ? "" : String(v);
            if (!(ignoreEmpty && s === "")) parts.push(s);
          }
        }
        return parts.join(delim);
      }
      if (fn === "TEXT") {
        const v = a0();
        const fmt = String(a1() == null ? "0" : a1());
        const n = toNum(v);
        if (!isNaN(n)) {
          if (/0\.00/.test(fmt)) return n.toFixed(2);
          if (/0%/.test(fmt)) return Math.round(n * 1000) / 10 + "%";
          if (/#,##0/.test(fmt)) {
            const parts = n.toFixed(fmt.indexOf(".") >= 0 ? 2 : 0).split(".");
            parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
            return parts.join(".");
          }
          return String(n);
        }
        return String(v == null ? "" : v);
      }

      // ---- Lookup / ref ----
      if (fn === "CHOOSE") {
        const idx = Math.floor(n0());
        if (idx < 1 || idx >= args.length) return "#VALUE!";
        return evalAtom(args[idx], visiting);
      }
      if (fn === "INDEX") {
        const cells = expandRangeAddrs(args[0]);
        const row = Math.max(1, Math.floor(n1() || 1));
        const col = args[2] != null ? Math.max(1, Math.floor(n2() || 1)) : 1;
        // Treat range as row-major rectangle
        if (!cells.length) return "#REF!";
        const r0 = Math.min.apply(null, cells.map(function (p) { return p.r; }));
        const c0 = Math.min.apply(null, cells.map(function (p) { return p.c; }));
        const target = cells.filter(function (p) {
          return p.r === r0 + row - 1 && p.c === c0 + col - 1;
        })[0];
        if (!target) return "#REF!";
        return cellNumericOrText(target.r, target.c, visiting);
      }
      if (fn === "MATCH") {
        const lookup = a0();
        const cells = expandRangeAddrs(args[1]);
        const type = args[2] != null ? n2() : 1;
        for (let i = 0; i < cells.length; i += 1) {
          const v = cellNumericOrText(cells[i].r, cells[i].c, visiting);
          if (type === 0) {
            if (String(v) === String(lookup) || toNum(v) === toNum(lookup)) return i + 1;
          } else if (String(v) === String(lookup)) return i + 1;
        }
        return "#N/A";
      }
      if (fn === "VLOOKUP") {
        const lookup = a0();
        const table = expandRangeAddrs(args[1]);
        const colIndex = Math.max(1, Math.floor(n2() || 1));
        if (!table.length) return "#N/A";
        const r1 = Math.min.apply(null, table.map(function (p) { return p.r; }));
        const r2 = Math.max.apply(null, table.map(function (p) { return p.r; }));
        const c1 = Math.min.apply(null, table.map(function (p) { return p.c; }));
        for (let r = r1; r <= r2; r += 1) {
          const key = cellNumericOrText(r, c1, visiting);
          if (String(key) === String(lookup) || toNum(key) === toNum(lookup)) {
            return cellNumericOrText(r, c1 + colIndex - 1, visiting);
          }
        }
        return "#N/A";
      }
      if (fn === "HLOOKUP") {
        const lookup = a0();
        const table = expandRangeAddrs(args[1]);
        const rowIndex = Math.max(1, Math.floor(n2() || 1));
        if (!table.length) return "#N/A";
        const c1 = Math.min.apply(null, table.map(function (p) { return p.c; }));
        const c2 = Math.max.apply(null, table.map(function (p) { return p.c; }));
        const r1 = Math.min.apply(null, table.map(function (p) { return p.r; }));
        for (let c = c1; c <= c2; c += 1) {
          const key = cellNumericOrText(r1, c, visiting);
          if (String(key) === String(lookup) || toNum(key) === toNum(lookup)) {
            return cellNumericOrText(r1 + rowIndex - 1, c, visiting);
          }
        }
        return "#N/A";
      }

      // ---- Date / time ----
      if (fn === "TODAY") {
        const d = new Date();
        d.setHours(0, 0, 0, 0);
        return excelSerialFromDate(d);
      }
      if (fn === "NOW") return excelSerialFromDate(new Date());
      if (fn === "DATE") {
        const d = new Date(Date.UTC(Math.floor(n0()), Math.floor(n1()) - 1, Math.floor(n2())));
        return excelSerialFromDate(d);
      }
      if (fn === "YEAR") {
        const d = parseDateLike(a0());
        return d ? d.getUTCFullYear() : "#VALUE!";
      }
      if (fn === "MONTH") {
        const d = parseDateLike(a0());
        return d ? d.getUTCMonth() + 1 : "#VALUE!";
      }
      if (fn === "DAY") {
        const d = parseDateLike(a0());
        return d ? d.getUTCDate() : "#VALUE!";
      }
      if (fn === "HOUR") {
        const d = parseDateLike(a0());
        return d ? d.getHours() : "#VALUE!";
      }
      if (fn === "MINUTE") {
        const d = parseDateLike(a0());
        return d ? d.getMinutes() : "#VALUE!";
      }
      if (fn === "SECOND") {
        const d = parseDateLike(a0());
        return d ? d.getSeconds() : "#VALUE!";
      }
      if (fn === "WEEKDAY") {
        const d = parseDateLike(a0());
        if (!d) return "#VALUE!";
        const js = d.getUTCDay(); // 0 Sun
        const returnType = args[1] != null ? Math.floor(n1()) : 1;
        if (returnType === 2) return js === 0 ? 7 : js; // Mon=1
        if (returnType === 3) return js === 0 ? 6 : js - 1; // Mon=0
        return js + 1; // Sun=1
      }
      if (fn === "EDATE") {
        const d = parseDateLike(a0());
        if (!d) return "#VALUE!";
        const nd = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + Math.floor(n1()), d.getUTCDate()));
        return excelSerialFromDate(nd);
      }
      if (fn === "EOMONTH") {
        const d = parseDateLike(a0());
        if (!d) return "#VALUE!";
        const nd = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + Math.floor(n1()) + 1, 0));
        return excelSerialFromDate(nd);
      }
      if (fn === "DAYS") {
        const d1 = parseDateLike(a0());
        const d2 = parseDateLike(a1());
        if (!d1 || !d2) return "#VALUE!";
        return Math.round((d1.getTime() - d2.getTime()) / 86400000);
      }

      // ---- Info ----
      if (fn === "ISBLANK") {
        if (/^[A-Za-z]+\d+$/i.test(String(args[0] || "").trim())) {
          const p = parseAddr(args[0]);
          return p ? String(cellAt(p.r, p.c).v || "").trim() === "" : true;
        }
        const v = a0();
        return v === "" || v == null;
      }
      if (fn === "ISNUMBER") {
        const v = a0();
        return typeof v === "number" && !isNaN(v);
      }
      if (fn === "ISTEXT") return typeof a0() === "string";
      if (fn === "ISLOGICAL") return typeof a0() === "boolean";
      if (fn === "ISERROR") {
        const v = a0();
        return (
          v === "#VALUE!" ||
          v === "#NAME?" ||
          v === "#N/A" ||
          v === "#REF!" ||
          v === "#DIV/0!" ||
          (typeof v === "number" && isNaN(v))
        );
      }
      if (fn === "ISEVEN") return Math.floor(n0()) % 2 === 0;
      if (fn === "ISODD") return Math.floor(n0()) % 2 !== 0;
      if (fn === "TYPE") {
        const v = a0();
        if (typeof v === "number") return 1;
        if (typeof v === "string") return 2;
        if (typeof v === "boolean") return 4;
        return 16;
      }
      if (fn === "ISERR") {
        const v = a0();
        return (
          v === "#VALUE!" ||
          v === "#NAME?" ||
          v === "#REF!" ||
          v === "#DIV/0!" ||
          (typeof v === "number" && isNaN(v))
        );
      }
      if (fn === "ISNA") return a0() === "#N/A";
      if (fn === "NA") return "#N/A";
      if (fn === "ERROR.TYPE" || fn === "ERRORTYPE") {
        const v = a0();
        if (v === "#NULL!") return 1;
        if (v === "#DIV/0!") return 2;
        if (v === "#VALUE!") return 3;
        if (v === "#REF!") return 4;
        if (v === "#NAME?") return 5;
        if (v === "#NUM!") return 6;
        if (v === "#N/A") return 7;
        return "#N/A";
      }

      // ---- Lookup extras ----
      if (fn === "ROW") {
        if (!args[0]) return editCell.r + 1;
        const cells = expandRangeAddrs(args[0]);
        if (cells.length) return cells[0].r + 1;
        const p = parseAddr(args[0]);
        return p ? p.r + 1 : "#REF!";
      }
      if (fn === "COLUMN") {
        if (!args[0]) return editCell.c + 1;
        const cells = expandRangeAddrs(args[0]);
        if (cells.length) return cells[0].c + 1;
        const p = parseAddr(args[0]);
        return p ? p.c + 1 : "#REF!";
      }
      if (fn === "ROWS") {
        const cells = expandRangeAddrs(args[0]);
        if (!cells.length) return 1;
        const r1 = Math.min.apply(null, cells.map(function (p) { return p.r; }));
        const r2 = Math.max.apply(null, cells.map(function (p) { return p.r; }));
        return r2 - r1 + 1;
      }
      if (fn === "COLUMNS") {
        const cells = expandRangeAddrs(args[0]);
        if (!cells.length) return 1;
        const c1 = Math.min.apply(null, cells.map(function (p) { return p.c; }));
        const c2 = Math.max.apply(null, cells.map(function (p) { return p.c; }));
        return c2 - c1 + 1;
      }
      if (fn === "INDIRECT") {
        const ref = String(a0() == null ? "" : a0()).trim();
        const cells = expandRangeAddrs(ref);
        if (cells.length === 1) return cellNumericOrText(cells[0].r, cells[0].c, visiting);
        if (cells.length > 1) return "#VALUE!";
        const p = parseAddr(ref);
        if (!p) return "#REF!";
        return cellNumericOrText(p.r, p.c, visiting);
      }
      if (fn === "ADDRESS") {
        const r = Math.floor(n0());
        const c = Math.floor(n1());
        if (r < 1 || c < 1) return "#VALUE!";
        return "$" + colName(c - 1) + "$" + r;
      }
      if (fn === "RANK") {
        const num = n0();
        const cells = expandRangeAddrs(args[1]);
        const order = args[2] != null ? n2() : 0;
        const nums = cells
          .map(function (p) {
            return toNum(cellNumericOrText(p.r, p.c, visiting));
          })
          .filter(function (n) {
            return !isNaN(n);
          });
        nums.sort(function (a, b) {
          return order === 1 ? a - b : b - a;
        });
        const idx = nums.indexOf(num);
        return idx < 0 ? "#N/A" : idx + 1;
      }

      // ---- Date extras ----
      if (fn === "TIME") {
        const h = n0();
        const m = n1();
        const s = n2();
        return (h * 3600 + m * 60 + s) / 86400;
      }
      if (fn === "YEARFRAC") {
        const d1 = parseDateLike(a0());
        const d2 = parseDateLike(a1());
        if (!d1 || !d2) return "#VALUE!";
        return Math.abs(d2.getTime() - d1.getTime()) / (86400000 * 365.25);
      }

      // ---- Financial ----
      if (fn === "PMT") {
        const rate = n0();
        const nper = n1();
        const pv = n2();
        const fv = args[3] != null ? toNum(evalAtom(args[3], visiting)) : 0;
        const type = args[4] != null ? toNum(evalAtom(args[4], visiting)) : 0;
        if (!nper) return "#NUM!";
        if (!rate) return -(pv + fv) / nper;
        const pvif = Math.pow(1 + rate, nper);
        return -(rate * (pv * pvif + fv)) / ((1 + rate * type) * (pvif - 1));
      }
      if (fn === "FV") {
        const rate = n0();
        const nper = n1();
        const pmt = n2();
        const pv = args[3] != null ? toNum(evalAtom(args[3], visiting)) : 0;
        const type = args[4] != null ? toNum(evalAtom(args[4], visiting)) : 0;
        if (!rate) return -(pv + pmt * nper);
        const pvif = Math.pow(1 + rate, nper);
        return -(pv * pvif + pmt * (1 + rate * type) * (pvif - 1) / rate);
      }
      if (fn === "PV") {
        const rate = n0();
        const nper = n1();
        const pmt = n2();
        const fv = args[3] != null ? toNum(evalAtom(args[3], visiting)) : 0;
        const type = args[4] != null ? toNum(evalAtom(args[4], visiting)) : 0;
        if (!rate) return -(fv + pmt * nper);
        const pvif = Math.pow(1 + rate, nper);
        return -(fv + pmt * (1 + rate * type) * (pvif - 1) / rate) / pvif;
      }
      if (fn === "NPER") {
        const rate = n0();
        const pmt = n1();
        const pv = n2();
        const fv = args[3] != null ? toNum(evalAtom(args[3], visiting)) : 0;
        const type = args[4] != null ? toNum(evalAtom(args[4], visiting)) : 0;
        if (!rate) {
          if (!pmt) return "#NUM!";
          return -(pv + fv) / pmt;
        }
        const num = pmt * (1 + rate * type) - fv * rate;
        const den = pv * rate + pmt * (1 + rate * type);
        if (!den || num / den <= 0) return "#NUM!";
        return Math.log(num / den) / Math.log(1 + rate);
      }
      if (fn === "RATE") {
        const nper = n0();
        const pmt = n1();
        const pv = n2();
        const fv = args[3] != null ? toNum(evalAtom(args[3], visiting)) : 0;
        const type = args[4] != null ? toNum(evalAtom(args[4], visiting)) : 0;
        let guess = args[5] != null ? toNum(evalAtom(args[5], visiting)) : 0.1;
        if (!nper) return "#NUM!";
        for (let i = 0; i < 40; i += 1) {
          const y =
            pv * Math.pow(1 + guess, nper) +
            pmt * (1 + guess * type) * (Math.pow(1 + guess, nper) - 1) / (guess || 1e-12) +
            fv;
          const dy =
            nper * pv * Math.pow(1 + guess, nper - 1) +
            pmt * (1 + guess * type) *
              ((nper * guess * Math.pow(1 + guess, nper - 1) - (Math.pow(1 + guess, nper) - 1)) /
                Math.pow(guess || 1e-12, 2)) +
            pmt * type * (Math.pow(1 + guess, nper) - 1) / (guess || 1e-12);
          if (!dy) break;
          const next = guess - y / dy;
          if (Math.abs(next - guess) < 1e-8) return next;
          guess = next;
        }
        return guess;
      }
      if (fn === "NPV") {
        const rate = n0();
        let npv = 0;
        let period = 1;
        for (let i = 1; i < args.length; i += 1) {
          const cells = expandRangeAddrs(args[i]);
          if (cells.length) {
            cells.forEach(function (p) {
              const v = toNum(cellNumericOrText(p.r, p.c, visiting));
              npv += v / Math.pow(1 + rate, period);
              period += 1;
            });
          } else {
            npv += toNum(evalAtom(args[i], visiting)) / Math.pow(1 + rate, period);
            period += 1;
          }
        }
        return npv;
      }
      if (fn === "IRR") {
        const vals = collectCellValues(args[0], visiting)
          .map(function (v) {
            return toNum(v);
          })
          .filter(function (n) {
            return !isNaN(n);
          });
        if (vals.length < 2) return "#NUM!";
        let guess = args[1] != null ? n1() : 0.1;
        for (let i = 0; i < 50; i += 1) {
          let npv = 0;
          let dnpv = 0;
          for (let t = 0; t < vals.length; t += 1) {
            npv += vals[t] / Math.pow(1 + guess, t);
            if (t > 0) dnpv -= (t * vals[t]) / Math.pow(1 + guess, t + 1);
          }
          if (!dnpv) break;
          const next = guess - npv / dnpv;
          if (Math.abs(next - guess) < 1e-8) return next;
          guess = next;
        }
        return guess;
      }
      if (fn === "IPMT") {
        const rate = n0();
        const per = n1();
        const nper = n2();
        const pv = toNum(evalAtom(args[3], visiting));
        const fv = args[4] != null ? toNum(evalAtom(args[4], visiting)) : 0;
        const type = args[5] != null ? toNum(evalAtom(args[5], visiting)) : 0;
        const pmt = callSheetFn("PMT", [rate, nper, pv, fv, type].join(","), visiting);
        let ip;
        if (per === 1 && type === 1) ip = 0;
        else {
          const pvNow = callSheetFn(
            "FV",
            [rate, per - 1 - type, pmt, pv, type].join(","),
            visiting
          );
          ip = toNum(pvNow) * rate;
        }
        return -ip;
      }
      if (fn === "PPMT") {
        const rate = n0();
        const per = n1();
        const nper = n2();
        const pv = toNum(evalAtom(args[3], visiting));
        const fv = args[4] != null ? toNum(evalAtom(args[4], visiting)) : 0;
        const type = args[5] != null ? toNum(evalAtom(args[5], visiting)) : 0;
        const pmt = toNum(callSheetFn("PMT", [rate, nper, pv, fv, type].join(","), visiting));
        const ipmt = toNum(
          callSheetFn("IPMT", [rate, per, nper, pv, fv, type].join(","), visiting)
        );
        return pmt - ipmt;
      }
      if (fn === "SLN") {
        const cost = n0();
        const salvage = n1();
        const life = n2();
        if (!life) return "#DIV/0!";
        return (cost - salvage) / life;
      }
      if (fn === "SYD") {
        const cost = n0();
        const salvage = n1();
        const life = n2();
        const per = toNum(evalAtom(args[3], visiting));
        if (!life) return "#DIV/0!";
        return ((cost - salvage) * (life - per + 1) * 2) / (life * (life + 1));
      }
      if (fn === "DB") {
        const cost = n0();
        const salvage = n1();
        const life = n2();
        const period = toNum(evalAtom(args[3], visiting));
        if (!life || cost <= 0) return "#NUM!";
        const rate = Math.round((1 - Math.pow(salvage / cost, 1 / life)) * 1000) / 1000;
        let dep = 0;
        let book = cost;
        for (let i = 1; i <= period; i += 1) {
          dep = book * rate;
          book -= dep;
        }
        return dep;
      }
      if (fn === "EFFECT") {
        const nom = n0();
        const npery = n1();
        if (!npery) return "#NUM!";
        return Math.pow(1 + nom / npery, npery) - 1;
      }
      if (fn === "NOMINAL") {
        const effect = n0();
        const npery = n1();
        if (!npery) return "#NUM!";
        return npery * (Math.pow(1 + effect, 1 / npery) - 1);
      }

      // ---- Engineering ----
      if (fn === "BIN2DEC") {
        const s = String(s0());
        if (!/^[01]+$/.test(s)) return "#NUM!";
        return parseInt(s, 2);
      }
      if (fn === "DEC2BIN") {
        let n = Math.floor(n0());
        const places = args[1] != null ? Math.floor(n1()) : 0;
        if (n < 0) return "#NUM!";
        let s = n.toString(2);
        if (places > s.length) s = Array(places - s.length + 1).join("0") + s;
        return s;
      }
      if (fn === "HEX2DEC") {
        const s = String(s0());
        if (!/^[0-9A-Fa-f]+$/.test(s)) return "#NUM!";
        return parseInt(s, 16);
      }
      if (fn === "DEC2HEX") {
        let n = Math.floor(n0());
        const places = args[1] != null ? Math.floor(n1()) : 0;
        if (n < 0) return "#NUM!";
        let s = n.toString(16).toUpperCase();
        if (places > s.length) s = Array(places - s.length + 1).join("0") + s;
        return s;
      }
      if (fn === "DELTA") {
        const a = n0();
        const b = args[1] != null ? n1() : 0;
        return a === b ? 1 : 0;
      }
      if (fn === "GESTEP") {
        const n = n0();
        const step = args[1] != null ? n1() : 0;
        return n >= step ? 1 : 0;
      }

      // Unknown function name
      return "#NAME?";
    }

    function evalFormulaValue(raw, visiting) {
      if (raw == null || raw === "") return 0;
      const text = String(raw).trim();
      if (!text) return 0;
      if (text.charAt(0) !== "=") {
        const n = Number(String(text).replace(/,/g, ""));
        return isNaN(n) ? text : n;
      }
      let expr = text.slice(1).trim();
      visiting = visiting || {};

      expr = expr.replace(
        /([A-Za-z]+\d+)\s*(<=|>=|<>|=|<|>)\s*(".*?"|[A-Za-z]+\d+|-?\d+(?:\.\d+)?)/g,
        function (_m, left, op, right) {
          const lv = evalAtom(left, visiting);
          const rv = evalAtom(right, visiting);
          let ok = false;
          if (op === "<>") ok = lv != rv;
          else if (op === "=") ok = lv == rv;
          else {
            const ln = toNum(lv);
            const rn = toNum(rv);
            if (op === "<") ok = ln < rn;
            if (op === ">") ok = ln > rn;
            if (op === "<=") ok = ln <= rn;
            if (op === ">=") ok = ln >= rn;
          }
          return ok ? "TRUE" : "FALSE";
        }
      );

      let guard = 0;
      while (guard < 30) {
        guard += 1;
        const m = /\b([A-Za-z]+)\s*\(([^()]*)\)/.exec(expr);
        if (!m) break;
        const result = callSheetFn(m[1], m[2], visiting);
        let repl;
        if (typeof result === "string") {
          if (
            result === "#NAME?" ||
            result === "#VALUE!" ||
            result === "#N/A" ||
            result === "#REF!" ||
            result === "#DIV/0!"
          ) {
            repl = result;
          } else repl = JSON.stringify(result);
        } else if (typeof result === "boolean") repl = result ? "TRUE" : "FALSE";
        else if (typeof result === "number" && !isNaN(result)) repl = String(result);
        else repl = "NaN";
        expr = expr.slice(0, m.index) + repl + expr.slice(m.index + m[0].length);
        if (
          repl === "#NAME?" ||
          repl === "#VALUE!" ||
          repl === "#N/A" ||
          repl === "#REF!" ||
          repl === "#DIV/0!"
        ) {
          // Keep going only if wrapped later; for lone errors return now
          if (!/[A-Za-z]+\s*\(/.test(expr.slice(0, m.index) + expr.slice(m.index + repl.length))) {
            return repl;
          }
        }
      }

      expr = expr.replace(/[A-Za-z]+\d+/g, function (ref) {
        if (/^(TRUE|FALSE)$/i.test(ref)) return ref.toUpperCase();
        const a = parseAddr(ref);
        if (!a) return "NaN";
        const v = cellNumericOrText(a.r, a.c, visiting);
        if (typeof v === "number") return isNaN(v) ? "NaN" : String(v);
        if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
        if (v === "" || v == null) return "0";
        return JSON.stringify(String(v));
      });

      if (/^TRUE$/i.test(expr.trim())) return true;
      if (/^FALSE$/i.test(expr.trim())) return false;
      if (/^".*"$/.test(expr.trim())) {
        try {
          return JSON.parse(expr.trim());
        } catch (_e2) {
          return expr.trim().slice(1, -1);
        }
      }
      const safe = expr
        .replace(/\bTRUE\b/gi, "true")
        .replace(/\bFALSE\b/gi, "false");
      if (!/^[\d.\s+\-*/()truefalse,"]+$/i.test(safe)) return "#VALUE!";
      try {
        const out = Function('"use strict"; return (' + safe + ");")();
        return out;
      } catch (_e3) {
        return "#VALUE!";
      }
    }

    function displayForCell(cell, r, c) {
      const raw = String(cell.v == null ? "" : cell.v);
      if ((editing || formulaEditActive) && editCell.r === r && editCell.c === c) return raw;
      if (!/^\s*=/.test(raw)) return raw;
      if (showFormulas) return raw;
      const v = evalFormulaValue(raw, {});
      if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
      if (typeof v === "string") {
        if (
          v === "#NAME?" ||
          v === "#VALUE!" ||
          v === "#N/A" ||
          v === "#REF!" ||
          v === "#DIV/0!"
        ) {
          return v;
        }
        return v;
      }
      if (typeof v === "number" && !isNaN(v)) {
        if (/^\s*=\s*(TODAY|NOW|DATE|EDATE|EOMONTH)\s*\(/i.test(raw)) {
          const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000);
          if (/^\s*=\s*NOW\s*\(/i.test(raw)) {
            return d.toLocaleString();
          }
          return d.toLocaleDateString();
        }
        const fmt = cell.s && cell.s.numFmt;
        if (fmt === "0%") return Math.round(v * 1000) / 10 + "%";
        if (fmt === "0") return String(Math.round(v));
        if (fmt === "0.00" || fmt === "#,##0.00" || fmt === "$#,##0.00") {
          const fixed = v.toFixed(2);
          if (fmt === "#,##0.00" || fmt === "$#,##0.00") {
            const parts = fixed.split(".");
            parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
            return (fmt.charAt(0) === "$" ? "$" : "") + parts.join(".");
          }
          return fixed;
        }
        if (Math.abs(v - Math.round(v)) < 1e-9) return String(Math.round(v));
        return String(Math.round(v * 1e6) / 1e6);
      }
      return "#VALUE!";
    }

    function mirrorFormulaToEditCell() {
      if (!editing && !formulaEditActive) return;
      const cell = cellAt(editCell.r, editCell.c);
      const val = cellEditorOpen ? cellEditor.value : formula.value;
      cell.v = val;
      formula.value = val;
      if (cellEditorOpen) cellEditor.value = val;
      const td = table.querySelector(
        'td[data-r="' + editCell.r + '"][data-c="' + editCell.c + '"]'
      );
      if (td && !cellEditorOpen) td.textContent = val;
    }

    function beginEdit(opts) {
      opts = opts || {};
      formulaPointing = false;
      pointToken = null;
      const r = opts.r != null ? opts.r : sel.r2;
      const c = opts.c != null ? opts.c : sel.c2;
      setSelection(r, c, r, c, { skipFormulaSync: true });
      editCell = { r: r, c: c };
      const cell = cellAt(r, c);
      editSnapshot = String(cell.v || "");
      const val =
        opts.replaceWith != null ? String(opts.replaceWith) : editSnapshot;
      editing = true;
      formulaEditActive = /^\s*=/.test(val);
      formula.value = val;
      cellEditor.value = val;
      // Ensure the active cell is rendered before measuring.
      const td = table.querySelector('td[data-r="' + r + '"][data-c="' + c + '"]');
      if (td) td.textContent = "";
      placeCellEditor();
      window.setTimeout(function () {
        try {
          cellEditor.focus();
          if (opts.caretEnd) {
            const len = cellEditor.value.length;
            cellEditor.setSelectionRange(len, len);
          } else {
            cellEditor.select();
          }
        } catch (_e) {}
      }, 0);
    }

    const ZERO_ARG_FUNCS = {
      NOW: 1,
      TODAY: 1,
      RAND: 1,
      PI: 1,
      TRUE: 1,
      FALSE: 1,
      NA: 1,
      SHEET: 1,
      SHEETS: 1,
    };

    function sanitizeFormulaValue(raw, forSave) {
      let text = String(raw == null ? "" : raw).replace(/\r/g, "");
      text = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
      const trimmed = text.trim();
      if (!/^\s*=/.test(trimmed)) return text;
      let formula = trimmed.replace(/\s+/g, " ");
      if (formula === "=" || formula === "==" || !formula.slice(1).trim()) {
        return "'" + trimmed;
      }
      let depth = 0;
      let inQ = false;
      for (let i = 1; i < formula.length; i += 1) {
        const ch = formula.charAt(i);
        if (ch === '"') {
          inQ = !inQ;
          continue;
        }
        if (inQ) continue;
        if (ch === "(") depth += 1;
        else if (ch === ")") {
          depth -= 1;
          if (depth < 0) depth = 0;
        }
      }
      // On save: never auto-close unfinished Insert Function (=HOUR( → text).
      // While editing: auto-close for convenience.
      if (depth > 0) {
        if (forSave) return "'" + trimmed;
        formula += new Array(depth + 1).join(")");
      }
      if (inQ) return "'" + trimmed;
      const body = formula.slice(1).trim();
      if (/^=/.test(body) || /[,+\-*/&^=<>]$/.test(body) || /<=$|>=$|<>$/.test(body)) {
        return "'" + trimmed;
      }
      if (!/^[A-Za-z_@(\-+0-9."]/.test(body)) {
        return "'" + trimmed;
      }
      if (forSave) {
        const emptyCall = /\b([A-Za-z_][A-Za-z0-9.]*)\s*\(\s*\)/g;
        let m;
        while ((m = emptyCall.exec(body))) {
          if (!ZERO_ARG_FUNCS[String(m[1]).toUpperCase()]) {
            return "'" + trimmed;
          }
        }
      }
      return formula;
    }

    function commitFormula() {
      const val = sanitizeFormulaValue(
        cellEditorOpen ? cellEditor.value : formula.value,
        false
      );
      formula.value = val;
      const cell = cellAt(editCell.r, editCell.c);
      cell.v = val;
      const keep = { r: editCell.r, c: editCell.c };
      hideCellEditor();
      disarmFormulaEdit();
      noteChange(true);
      renderSheet();
      setSelection(keep.r, keep.c);
    }

    function cancelEdit() {
      const cell = cellAt(editCell.r, editCell.c);
      cell.v = editSnapshot;
      hideCellEditor();
      disarmFormulaEdit();
      syncFormulaFromActive();
      renderSheet();
      setSelection(editCell.r, editCell.c);
    }

    function normSel(range) {
      return {
        r1: Math.min(range.r1, range.r2),
        c1: Math.min(range.c1, range.c2),
        r2: Math.max(range.r1, range.r2),
        c2: Math.max(range.c1, range.c2),
      };
    }

    function selectionList(range) {
      const n = normSel(range || sel);
      const out = [];
      for (let r = n.r1; r <= n.r2; r += 1) {
        for (let c = n.c1; c <= n.c2; c += 1) out.push({ r: r, c: c });
      }
      return out;
    }

    function setSelection(r1, c1, r2, c2, opts) {
      sel = { r1: r1, c1: c1, r2: r2 == null ? r1 : r2, c2: c2 == null ? c1 : c2 };
      paintSelection();
      if (opts && opts.skipFormulaSync) return;
      if (isFormulaMode() || formulaEditActive) return;
      syncFormulaFromActive();
    }

    function activeCorner() {
      return { r: sel.r2, c: sel.c2 };
    }

    function paintSelection() {
      const n = normSel(sel);
      nameBox.value =
        n.r1 === n.r2 && n.c1 === n.c2
          ? addr(n.r1, n.c1)
          : addr(n.r1, n.c1) + ":" + addr(n.r2, n.c2);
      table.querySelectorAll("td").forEach(function (td) {
        const r = Number(td.dataset.r);
        const c = Number(td.dataset.c);
        const inRange = r >= n.r1 && r <= n.r2 && c >= n.c1 && c <= n.c2;
        td.classList.toggle("is-selected", inRange);
        td.classList.toggle("is-active", r === sel.r2 && c === sel.c2);
        if (fillPreview) {
          const pf = normSel(fillPreview);
          const inFill =
            r >= pf.r1 &&
            r <= pf.r2 &&
            c >= pf.c1 &&
            c <= pf.c2 &&
            !(r >= n.r1 && r <= n.r2 && c >= n.c1 && c <= n.c2);
          td.classList.toggle("is-fill-preview", inFill);
        } else {
          td.classList.remove("is-fill-preview");
        }
      });
      placeFillHandle();
    }

    function placeFillHandle() {
      if (
        !fillHandle ||
        cellEditorOpen ||
        editing ||
        formulaEditActive ||
        fillDragging
      ) {
        fillHandle.hidden = true;
        return;
      }
      const n = normSel(sel);
      const td = table.querySelector(
        'td[data-r="' + n.r2 + '"][data-c="' + n.c2 + '"]'
      );
      if (!td) {
        fillHandle.hidden = true;
        return;
      }
      const wrapRect = wrap.getBoundingClientRect();
      const tdRect = td.getBoundingClientRect();
      fillHandle.hidden = false;
      fillHandle.style.left =
        tdRect.right - wrapRect.left + wrap.scrollLeft - 4 + "px";
      fillHandle.style.top =
        tdRect.bottom - wrapRect.top + wrap.scrollTop - 4 + "px";
    }

    function placeCellEditor() {
      const td = table.querySelector(
        'td[data-r="' + editCell.r + '"][data-c="' + editCell.c + '"]'
      );
      if (!td) {
        cellEditor.hidden = true;
        return;
      }
      const wrapRect = wrap.getBoundingClientRect();
      const tdRect = td.getBoundingClientRect();
      cellEditor.hidden = false;
      cellEditorOpen = true;
      cellEditor.style.left =
        tdRect.left - wrapRect.left + wrap.scrollLeft + "px";
      cellEditor.style.top =
        tdRect.top - wrapRect.top + wrap.scrollTop + "px";
      cellEditor.style.width = Math.max(40, tdRect.width) + "px";
      cellEditor.style.height = Math.max(22, tdRect.height) + "px";
      const cell = cellAt(editCell.r, editCell.c);
      const s = cell.s || {};
      cellEditor.style.fontWeight = s.bold ? "700" : "";
      cellEditor.style.fontStyle = s.italic ? "italic" : "";
      cellEditor.style.fontSize = s.size ? s.size + "pt" : "0.88rem";
      cellEditor.style.fontFamily = s.font || "inherit";
      cellEditor.style.color = s.color
        ? "#" + String(s.color).replace(/^#/, "")
        : "";
      cellEditor.style.textAlign = s.align || "left";
      fillHandle.hidden = true;
    }

    function hideCellEditor() {
      cellEditorOpen = false;
      cellEditor.hidden = true;
    }

    function parseLooseNumber(raw) {
      const t = String(raw == null ? "" : raw).trim();
      if (!t || /^\s*=/.test(t)) return null;
      if (!/^[+-]?(\d+(\.\d*)?|\.\d+)(%)?$/.test(t)) return null;
      const pct = /%$/.test(t);
      const n = Number(t.replace(/%$/, ""));
      if (!Number.isFinite(n)) return null;
      return pct ? n / 100 : n;
    }

    function parseTrailingNumber(raw) {
      const t = String(raw == null ? "" : raw);
      const m = /^(.*?)(\d+)(\D*)$/.exec(t);
      if (!m) return null;
      return { prefix: m[1], n: Number(m[2]), suffix: m[3] || "" };
    }

    function formatSeriesNumber(n, sample) {
      const sampleText = String(sample == null ? "" : sample).trim();
      if (/%$/.test(sampleText)) {
        return String(Math.round(n * 1000) / 10) + "%";
      }
      if (
        sampleText.indexOf(".") >= 0 &&
        Math.abs(n - Math.round(n)) > 1e-9
      ) {
        const decimals = (sampleText.split(".")[1] || "").replace(/\D/g, "")
          .length;
        return n.toFixed(Math.min(6, Math.max(1, decimals)));
      }
      if (Math.abs(n - Math.round(n)) < 1e-9) return String(Math.round(n));
      return String(Math.round(n * 1e6) / 1e6);
    }

    function adjustFormulaRefs(expr, dR, dC) {
      return String(expr || "").replace(
        /(\$?)([A-Za-z]+)(\$?)(\d+)/g,
        function (_m, absC, col, absR, row) {
          let c = 0;
          const letters = col.toUpperCase();
          for (let i = 0; i < letters.length; i += 1) {
            c = c * 26 + (letters.charCodeAt(i) - 64);
          }
          c -= 1;
          let r = Number(row) - 1;
          if (!absC) c += dC;
          if (!absR) r += dR;
          if (c < 0) c = 0;
          if (r < 0) r = 0;
          return (absC || "") + colName(c) + (absR || "") + String(r + 1);
        }
      );
    }

    function buildFillSeries(seeds) {
      const texts = seeds.map(function (s) {
        return String(s == null ? "" : s);
      });
      if (!texts.length) return { kind: "copy", seeds: [""] };

      if (texts.every(function (t) {
        return /^\s*=/.test(t);
      })) {
        return { kind: "formula", seeds: texts };
      }

      const nums = texts.map(parseLooseNumber);
      if (nums.every(function (n) {
        return n != null;
      })) {
        let step = 1;
        if (nums.length >= 2) {
          step = nums[nums.length - 1] - nums[nums.length - 2];
        }
        return {
          kind: "number",
          seeds: texts,
          nums: nums,
          step: step,
        };
      }

      const trailing = texts.map(parseTrailingNumber);
      if (
        trailing.every(function (t) {
          return t != null;
        }) &&
        trailing.every(function (t) {
          return (
            t.prefix === trailing[0].prefix && t.suffix === trailing[0].suffix
          );
        })
      ) {
        let step = 1;
        if (trailing.length >= 2) {
          step = trailing[trailing.length - 1].n - trailing[trailing.length - 2].n;
        }
        return {
          kind: "textnum",
          seeds: texts,
          parts: trailing,
          step: step,
        };
      }

      return { kind: "copy", seeds: texts };
    }

    function seriesValueAt(series, fillIndex, dR, dC) {
      if (series.kind === "number") {
        const last = series.nums[series.nums.length - 1];
        const n = last + series.step * (fillIndex + 1);
        return formatSeriesNumber(n, series.seeds[series.seeds.length - 1]);
      }
      if (series.kind === "textnum") {
        const last = series.parts[series.parts.length - 1];
        const n = last.n + series.step * (fillIndex + 1);
        const rawNum = String(last.n);
        let next = String(Math.max(0, Math.round(n)));
        if (rawNum.length > next.length && /^0\d/.test(rawNum)) {
          next = next.padStart(rawNum.length, "0");
        }
        return last.prefix + next + last.suffix;
      }
      if (series.kind === "formula") {
        const src = series.seeds[fillIndex % series.seeds.length];
        const block = series.seeds.length;
        const cycle = Math.floor(fillIndex / block) + 1;
        return adjustFormulaRefs(src, dR * cycle, dC * cycle);
      }
      return series.seeds[fillIndex % series.seeds.length];
    }

    function copyCellStyle(fromCell, toCell) {
      toCell.s = Object.assign({}, (fromCell && fromCell.s) || {});
    }

    function applyAutoFill(source, target) {
      const s = normSel(source);
      const t = normSel(target);
      const extDown = t.r2 - s.r2;
      const extUp = s.r1 - t.r1;
      const extRight = t.c2 - s.c2;
      const extLeft = s.c1 - t.c1;
      const maxExt = Math.max(extDown, extUp, extRight, extLeft);
      if (maxExt <= 0) return;

      if (extDown === maxExt) {
        for (let c = s.c1; c <= s.c2; c += 1) {
          const seeds = [];
          const seedCells = [];
          for (let r = s.r1; r <= s.r2; r += 1) {
            const cell = cellAt(r, c);
            seeds.push(cell.v);
            seedCells.push(cell);
          }
          const series = buildFillSeries(seeds);
          for (let i = 0; i < extDown; i += 1) {
            const rr = s.r2 + 1 + i;
            const targetCell = cellAt(rr, c);
            const srcCell = seedCells[i % seedCells.length];
            targetCell.v = seriesValueAt(series, i, 1, 0);
            copyCellStyle(srcCell, targetCell);
          }
        }
      } else if (extUp === maxExt) {
        for (let c = s.c1; c <= s.c2; c += 1) {
          const seeds = [];
          const seedCells = [];
          for (let r = s.r2; r >= s.r1; r -= 1) {
            const cell = cellAt(r, c);
            seeds.push(cell.v);
            seedCells.push(cell);
          }
          const series = buildFillSeries(seeds);
          for (let i = 0; i < extUp; i += 1) {
            const rr = s.r1 - 1 - i;
            const targetCell = cellAt(rr, c);
            const srcCell = seedCells[i % seedCells.length];
            targetCell.v = seriesValueAt(series, i, -1, 0);
            copyCellStyle(srcCell, targetCell);
          }
        }
      } else if (extRight === maxExt) {
        for (let r = s.r1; r <= s.r2; r += 1) {
          const seeds = [];
          const seedCells = [];
          for (let c = s.c1; c <= s.c2; c += 1) {
            const cell = cellAt(r, c);
            seeds.push(cell.v);
            seedCells.push(cell);
          }
          const series = buildFillSeries(seeds);
          for (let i = 0; i < extRight; i += 1) {
            const cc = s.c2 + 1 + i;
            const targetCell = cellAt(r, cc);
            const srcCell = seedCells[i % seedCells.length];
            targetCell.v = seriesValueAt(series, i, 0, 1);
            copyCellStyle(srcCell, targetCell);
          }
        }
      } else if (extLeft === maxExt) {
        for (let r = s.r1; r <= s.r2; r += 1) {
          const seeds = [];
          const seedCells = [];
          for (let c = s.c2; c >= s.c1; c -= 1) {
            const cell = cellAt(r, c);
            seeds.push(cell.v);
            seedCells.push(cell);
          }
          const series = buildFillSeries(seeds);
          for (let i = 0; i < extLeft; i += 1) {
            const cc = s.c1 - 1 - i;
            const targetCell = cellAt(r, cc);
            const srcCell = seedCells[i % seedCells.length];
            targetCell.v = seriesValueAt(series, i, 0, -1);
            copyCellStyle(srcCell, targetCell);
          }
        }
      }

      noteChange(true);
      fillPreview = null;
      renderSheet();
      setSelection(t.r1, t.c1, t.r2, t.c2);
    }

    function applyStyleToTd(td, cell) {
      const s = cell.s || {};
      td.style.fontWeight = s.bold ? "700" : "";
      td.style.fontStyle = s.italic ? "italic" : "";
      td.style.textDecoration = s.underline ? "underline" : "";
      td.style.fontSize = s.size ? s.size + "pt" : "";
      td.style.fontFamily = s.font || "";
      td.style.color = s.color ? "#" + String(s.color).replace(/^#/, "") : "";
      td.style.backgroundColor = s.fill ? "#" + String(s.fill).replace(/^#/, "") : "";
      td.style.textAlign = s.align || "";
      td.style.verticalAlign = s.valign || "";
      td.style.whiteSpace = s.wrap ? "pre-wrap" : "nowrap";
    }

    function captureSnap() {
      return {
        sheets: JSON.parse(JSON.stringify(sheets)),
        sheetMeta: JSON.parse(JSON.stringify(sheetMeta)),
        namedRanges: JSON.parse(JSON.stringify(namedRanges)),
        active: active,
        sel: JSON.parse(JSON.stringify(sel)),
      };
    }

    function restoreSnap(snap) {
      Object.keys(sheets).forEach(function (k) {
        delete sheets[k];
      });
      Object.keys(sheetMeta).forEach(function (k) {
        delete sheetMeta[k];
      });
      Object.keys(namedRanges).forEach(function (k) {
        delete namedRanges[k];
      });
      const copy = (snap && snap.sheets) || { Sheet1: [[normalizeSheetCell("")]] };
      Object.keys(copy).forEach(function (k) {
        sheets[k] = copy[k];
      });
      const metaCopy = (snap && snap.sheetMeta) || {};
      Object.keys(sheets).forEach(function (k) {
        const src = metaCopy[k] || {};
        sheetMeta[k] = {
          colWidths: Object.assign({}, src.colWidths || {}),
          rowHeights: Object.assign({}, src.rowHeights || {}),
        };
      });
      const namesCopy = (snap && snap.namedRanges) || {};
      Object.keys(namesCopy).forEach(function (k) {
        namedRanges[k] = namesCopy[k];
      });
      active =
        snap && snap.active && sheets[snap.active]
          ? snap.active
          : Object.keys(sheets)[0];
      sel = (snap && snap.sel) || { r1: 0, c1: 0, r2: 0, c2: 0 };
      editing = false;
      formulaEditActive = false;
      formulaPointing = false;
      pointToken = null;
      hideCellEditor();
      fillDragging = false;
      fillSource = null;
      fillPreview = null;
      renderTabs();
      renderSheet();
    }

    function noteChange(force) {
      onDirty(true);
      if (!history) return;
      if (force) history.push(true);
      else history.schedulePush();
    }

    function syncFormulaFromActive() {
      if (editing) return;
      const a = activeCorner();
      const cell = cellAt(a.r, a.c);
      formula.value = cell.v;
    }

    function renderTabs() {
      tabs.innerHTML = "";
      Object.keys(sheets).forEach(function (name) {
        const b = toolBtn(name, { active: name === active });
        b.classList.add("oe-sheet-tab");
        b.addEventListener("click", function () {
          active = name;
          setSelection(0, 0, 0, 0);
          renderTabs();
          renderSheet();
        });
        tabs.appendChild(b);
      });
      const add = toolBtn("+", { title: "New sheet" });
      add.classList.add("oe-sheet-tab", "oe-sheet-add");
      add.addEventListener("click", function () {
        let i = Object.keys(sheets).length + 1;
        let name = "Sheet" + i;
        while (sheets[name]) {
          i += 1;
          name = "Sheet" + i;
        }
        sheets[name] = [[normalizeSheetCell("")]];
        ensureMeta(name);
        active = name;
        noteChange(true);
        renderTabs();
        renderSheet();
        setSelection(0, 0, 0, 0);
      });
      tabs.appendChild(add);
    }

    function renderSheet() {
      const rows = sheets[active] || [[normalizeSheetCell("")]];
      ensureSize(rows, 20, 12);
      sheets[active] = rows;
      ensureMeta(active);
      table.innerHTML = "";
      table.style.tableLayout = "fixed";
      const head = el("thead");
      const hr = el("tr");
      hr.appendChild(el("th", "oe-corner", ""));
      for (let c = 0; c < rows[0].length; c += 1) {
        const th = el("th", "oe-col-header", colName(c));
        th.dataset.c = String(c);
        th.title = "Drag edge to resize column";
        const handle = el("div", "oe-col-resizer");
        handle.title = "Drag to resize column";
        handle.addEventListener("mousedown", function (e) {
          e.preventDefault();
          e.stopPropagation();
          startColResize(c, e.clientX);
        });
        th.appendChild(handle);
        hr.appendChild(th);
      }
      head.appendChild(hr);
      table.appendChild(head);
      const body = el("tbody");
      rows.forEach(function (row, r) {
        const tr = el("tr");
        tr.dataset.r = String(r);
        const rh = el("th", "oe-row-header", String(r + 1));
        rh.dataset.r = String(r);
        rh.title = "Drag edge to resize row";
        const rHandle = el("div", "oe-row-resizer");
        rHandle.title = "Drag to resize row";
        rHandle.addEventListener("mousedown", function (e) {
          e.preventDefault();
          e.stopPropagation();
          startRowResize(r, e.clientY);
        });
        rh.appendChild(rHandle);
        tr.appendChild(rh);
        row.forEach(function (raw, c) {
          const cell = normalizeSheetCell(raw);
          row[c] = cell;
          const td = el("td");
          td.dataset.r = String(r);
          td.dataset.c = String(c);
          td.textContent = displayForCell(cell, r, c);
          if (/^\s*=/.test(cell.v || "")) td.title = cell.v;
          td.tabIndex = 0;
          applyStyleToTd(td, cell);
          tr.appendChild(td);
        });
        body.appendChild(tr);
      });
      table.appendChild(body);
      paintSelection();
      applyZoom();
      if (cellEditorOpen) placeCellEditor();
    }

    function applyStylePatch(patch) {
      selectionList().forEach(function (pos) {
        const cell = cellAt(pos.r, pos.c);
        Object.keys(patch).forEach(function (k) {
          if (patch[k] == null || patch[k] === false) delete cell.s[k];
          else cell.s[k] = patch[k];
        });
      });
      noteChange(true);
      renderSheet();
    }

    function toggleStyleFlag(key) {
      const cells = selectionList().map(function (pos) {
        return cellAt(pos.r, pos.c);
      });
      const turnOn = !cells.every(function (c) {
        return !!c.s[key];
      });
      const patch = {};
      patch[key] = turnOn ? true : false;
      applyStylePatch(patch);
    }

    function clearContents() {
      selectionList().forEach(function (pos) {
        cellAt(pos.r, pos.c).v = "";
      });
      noteChange(true);
      renderSheet();
      syncFormulaFromActive();
    }

    function clearAll() {
      selectionList().forEach(function (pos) {
        const cell = cellAt(pos.r, pos.c);
        cell.v = "";
        cell.s = {};
      });
      noteChange(true);
      renderSheet();
      syncFormulaFromActive();
    }

    function copySelection(isCut) {
      const n = normSel(sel);
      const data = [];
      for (let r = n.r1; r <= n.r2; r += 1) {
        const row = [];
        for (let c = n.c1; c <= n.c2; c += 1) {
          row.push(JSON.parse(JSON.stringify(cellAt(r, c))));
        }
        data.push(row);
      }
      clipboard = { cells: data, cut: !!isCut, from: n };
      try {
        const text = data
          .map(function (row) {
            return row.map(function (c) {
              return c.v;
            }).join("\t");
          })
          .join("\n");
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text);
        }
      } catch (_e) {}
      if (isCut) {
        clearContents();
      }
    }

    function pasteClipboard() {
      if (!clipboard || !clipboard.cells || !clipboard.cells.length) return;
      const start = activeCorner();
      clipboard.cells.forEach(function (row, ri) {
        row.forEach(function (cell, ci) {
          const target = cellAt(start.r + ri, start.c + ci);
          target.v = cell.v;
          target.s = Object.assign({}, cell.s || {});
        });
      });
      const endR = start.r + clipboard.cells.length - 1;
      const endC = start.c + clipboard.cells[0].length - 1;
      setSelection(start.r, start.c, endR, endC);
      noteChange(true);
      renderSheet();
    }

    function insertRows(above) {
      const n = normSel(sel);
      const rows = sheets[active];
      const width = (rows[0] && rows[0].length) || 1;
      const count = n.r2 - n.r1 + 1;
      const at = above ? n.r1 : n.r2 + 1;
      for (let i = 0; i < count; i += 1) {
        const blank = [];
        for (let c = 0; c < width; c += 1) blank.push(normalizeSheetCell(""));
        rows.splice(at + i, 0, blank);
      }
      const meta = ensureMeta(active);
      meta.rowHeights = shiftIndexMap(meta.rowHeights, at, count);
      noteChange(true);
      renderSheet();
    }

    function insertCols(left) {
      const n = normSel(sel);
      const rows = sheets[active];
      const count = n.c2 - n.c1 + 1;
      const at = left ? n.c1 : n.c2 + 1;
      rows.forEach(function (row) {
        for (let i = 0; i < count; i += 1) row.splice(at + i, 0, normalizeSheetCell(""));
      });
      const meta = ensureMeta(active);
      meta.colWidths = shiftIndexMap(meta.colWidths, at, count);
      noteChange(true);
      renderSheet();
    }

    function deleteRows() {
      const n = normSel(sel);
      const rows = sheets[active];
      if (rows.length <= 1) return;
      const count = n.r2 - n.r1 + 1;
      rows.splice(n.r1, count);
      if (!rows.length) rows.push([normalizeSheetCell("")]);
      const meta = ensureMeta(active);
      meta.rowHeights = shiftIndexMap(meta.rowHeights, n.r1, -count);
      setSelection(Math.min(n.r1, rows.length - 1), n.c1);
      noteChange(true);
      renderSheet();
    }

    function deleteCols() {
      const n = normSel(sel);
      const rows = sheets[active];
      if (!rows[0] || rows[0].length <= 1) return;
      const count = n.c2 - n.c1 + 1;
      rows.forEach(function (row) {
        row.splice(n.c1, count);
      });
      const meta = ensureMeta(active);
      meta.colWidths = shiftIndexMap(meta.colWidths, n.c1, -count);
      setSelection(n.r1, Math.min(n.c1, rows[0].length - 1));
      noteChange(true);
      renderSheet();
    }

    function insertAggregateFn(fnName) {
      const fn = String(fnName || "SUM").toUpperCase();
      const n = normSel(sel);
      if (n.r1 === n.r2 && n.c1 === n.c2) {
        const r = n.r1;
        const c = n.c1;
        let top = r - 1;
        while (top >= 0) {
          const v = cellAt(top, c).v.trim();
          if (v === "" || (!/^[=]/.test(v) && isNaN(Number(v)))) break;
          top -= 1;
        }
        top += 1;
        if (top < r) {
          cellAt(r, c).v = "=" + fn + "(" + addr(top, c) + ":" + addr(r - 1, c) + ")";
          noteChange(true);
          renderSheet();
          syncFormulaFromActive();
          return;
        }
        // No contiguous block — start formula and let user drag a range
        startFormulaFn(fn);
        return;
      }
      const targetR = n.r2 + 1;
      const targetC = n.c2;
      cellAt(targetR, targetC).v =
        "=" + fn + "(" + addr(n.r1, n.c1) + ":" + addr(n.r2, n.c2) + ")";
      setSelection(targetR, targetC);
      noteChange(true);
      renderSheet();
      syncFormulaFromActive();
    }

    function startFormulaFn(fnName, suffix) {
      const a = activeCorner();
      editCell = { r: a.r, c: a.c };
      formula.value = "=" + String(fnName || "SUM").toUpperCase() + "(" + (suffix || "");
      editing = true;
      formulaEditActive = true;
      formulaPointing = false;
      pointToken = null;
      mirrorFormulaToEditCell();
      formula.focus();
      try {
        formula.setSelectionRange(formula.value.length, formula.value.length);
      } catch (_e) {}
    }

    function autoSum() {
      insertAggregateFn("SUM");
    }

    function mergeCenter() {
      const n = normSel(sel);
      const keep = cellAt(n.r1, n.c1);
      for (let r = n.r1; r <= n.r2; r += 1) {
        for (let c = n.c1; c <= n.c2; c += 1) {
          const cell = cellAt(r, c);
          if (r !== n.r1 || c !== n.c1) {
            if (!keep.v && cell.v) keep.v = cell.v;
            cell.v = "";
          }
          cell.s.align = "center";
          cell.s.valign = "center";
        }
      }
      noteChange(true);
      renderSheet();
    }

    function findInSheet() {
      const q = window.prompt("Find what:", findQuery || "");
      if (q == null || q === "") return;
      findQuery = q;
      const rows = sheets[active];
      const start = activeCorner();
      const totalR = rows.length;
      const totalC = rows[0].length;
      for (let step = 1; step <= totalR * totalC; step += 1) {
        const idx = (start.r * totalC + start.c + step) % (totalR * totalC);
        const r = Math.floor(idx / totalC);
        const c = idx % totalC;
        if (String(cellAt(r, c).v).toLowerCase().indexOf(q.toLowerCase()) >= 0) {
          setSelection(r, c);
          const td = table.querySelector(
            'td[data-r="' + r + '"][data-c="' + c + '"]'
          );
          if (td && td.scrollIntoView) td.scrollIntoView({ block: "nearest", inline: "nearest" });
          return;
        }
      }
      window.alert("Not found.");
    }

    function ribGroup(title, rows) {
      const g = el("div", "oe-excel-group");
      const tools = el("div", "oe-excel-tools");
      (rows || []).forEach(function (rowNodes) {
        const row = el("div", "oe-excel-row");
        (rowNodes || []).forEach(function (n) {
          if (n) row.appendChild(n);
        });
        tools.appendChild(row);
      });
      g.appendChild(tools);
      g.appendChild(el("div", "oe-excel-label", title));
      return g;
    }

    function ribBtn(label, title, onClick, className) {
      const b = el("button", "oe-excel-btn" + (className ? " " + className : ""));
      b.type = "button";
      if (label && label.indexOf("<") >= 0) b.innerHTML = label;
      else b.textContent = label;
      if (title) b.title = title;
      b.addEventListener("click", function (e) {
        e.preventDefault();
        onClick();
      });
      return b;
    }

    function ribSelect(options, onChange, value, className) {
      const s = el("select", "oe-excel-select" + (className ? " " + className : ""));
      options.forEach(function (opt) {
        const o = el("option");
        o.value = opt.value;
        o.textContent = opt.label;
        if (String(opt.value) === String(value)) o.selected = true;
        s.appendChild(o);
      });
      s.addEventListener("change", function () {
        onChange(s.value);
      });
      return s;
    }

    function ribColor(title, shortLabel, onPick, defaultHex) {
      const wrap = el("label", "oe-excel-color");
      wrap.title = title;
      const input = el("input");
      input.type = "color";
      input.value = defaultHex || "#000000";
      const swatch = el("span", "oe-excel-color-swatch");
      swatch.style.background = input.value;
      const text = el("span", "oe-excel-color-text", shortLabel || title);
      input.addEventListener("input", function () {
        swatch.style.background = input.value;
        onPick(input.value.replace(/^#/, "").toUpperCase());
      });
      wrap.appendChild(input);
      wrap.appendChild(swatch);
      wrap.appendChild(text);
      return wrap;
    }

    function ribStack(nodes) {
      const stack = el("div", "oe-excel-stack");
      nodes.forEach(function (n) {
        if (n) stack.appendChild(n);
      });
      return stack;
    }

    // Build Home ribbon — 2-row groups like Excel
    const pasteBtn = ribBtn(
      "Paste",
      "Paste (Ctrl+V)",
      function () {
        pasteClipboard();
      },
      "oe-excel-btn-lg"
    );
    const cutCopy = ribStack([
      ribBtn("Cut", "Cut (Ctrl+X)", function () {
        copySelection(true);
      }),
      ribBtn("Copy", "Copy (Ctrl+C)", function () {
        copySelection(false);
      }),
    ]);
    homeRibbon.appendChild(ribGroup("Clipboard", [[pasteBtn, cutCopy]]));
    homeRibbon.appendChild(el("div", "oe-excel-sep"));

    homeRibbon.appendChild(
      ribGroup("Font", [
        [
          ribSelect(
            [
              { value: "Calibri", label: "Calibri" },
              { value: "Arial", label: "Arial" },
              { value: "Times New Roman", label: "Times New Roman" },
              { value: "Consolas", label: "Consolas" },
              { value: "Georgia", label: "Georgia" },
            ],
            function (v) {
              applyStylePatch({ font: v });
            },
            "Calibri",
            "oe-excel-select-font"
          ),
          ribSelect(
            [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32].map(function (n) {
              return { value: String(n), label: String(n) };
            }),
            function (v) {
              applyStylePatch({ size: Number(v) });
            },
            "11",
            "oe-excel-select-size"
          ),
        ],
        [
          ribBtn("B", "Bold (Ctrl+B)", function () {
            toggleStyleFlag("bold");
          }, "oe-excel-bold oe-excel-btn-sq"),
          ribBtn("I", "Italic (Ctrl+I)", function () {
            toggleStyleFlag("italic");
          }, "oe-excel-italic oe-excel-btn-sq"),
          ribBtn("U", "Underline (Ctrl+U)", function () {
            toggleStyleFlag("underline");
          }, "oe-excel-underline oe-excel-btn-sq"),
          ribColor("Font Color", "A", function (hex) {
            applyStylePatch({ color: hex });
          }, "#000000"),
          ribColor("Fill Color", "◼", function (hex) {
            applyStylePatch({ fill: hex });
          }, "#ffff00"),
        ],
      ])
    );
    homeRibbon.appendChild(el("div", "oe-excel-sep"));

    homeRibbon.appendChild(
      ribGroup("Alignment", [
        [
          ribBtn("Top", "Top Align", function () {
            applyStylePatch({ valign: "top" });
          }),
          ribBtn("Mid", "Middle Align", function () {
            applyStylePatch({ valign: "center" });
          }),
          ribBtn("Bot", "Bottom Align", function () {
            applyStylePatch({ valign: "bottom" });
          }),
          el("div", "oe-excel-mini-sep"),
          ribBtn("L", "Align Left (Ctrl+L)", function () {
            applyStylePatch({ align: "left" });
          }, "oe-excel-btn-sq"),
          ribBtn("C", "Center (Ctrl+E)", function () {
            applyStylePatch({ align: "center" });
          }, "oe-excel-btn-sq"),
          ribBtn("R", "Align Right (Ctrl+R)", function () {
            applyStylePatch({ align: "right" });
          }, "oe-excel-btn-sq"),
        ],
        [
          ribBtn("Wrap Text", "Wrap Text", function () {
            toggleStyleFlag("wrap");
          }),
          ribBtn("Merge & Center", "Merge & Center", function () {
            mergeCenter();
          }),
        ],
      ])
    );
    homeRibbon.appendChild(el("div", "oe-excel-sep"));

    homeRibbon.appendChild(
      ribGroup("Number", [
        [
          ribSelect(
            [
              { value: "General", label: "General" },
              { value: "0", label: "Number" },
              { value: "0.00", label: "Number (2)" },
              { value: "#,##0.00", label: "Comma" },
              { value: "$#,##0.00", label: "Currency" },
              { value: "0%", label: "Percent" },
            ],
            function (v) {
              if (v === "General") applyStylePatch({ numFmt: false });
              else applyStylePatch({ numFmt: v });
            },
            "General",
            "oe-excel-select-num"
          ),
        ],
        [
          ribBtn("%", "Percent Style", function () {
            applyStylePatch({ numFmt: "0%" });
          }, "oe-excel-btn-sq"),
          ribBtn(",", "Comma Style", function () {
            applyStylePatch({ numFmt: "#,##0.00" });
          }, "oe-excel-btn-sq"),
          ribBtn(".0↑", "Increase Decimal", function () {
            applyStylePatch({ numFmt: "0.00" });
          }, "oe-excel-btn-sq"),
          ribBtn(".0↓", "Decrease Decimal", function () {
            applyStylePatch({ numFmt: "0" });
          }, "oe-excel-btn-sq"),
        ],
      ])
    );
    homeRibbon.appendChild(el("div", "oe-excel-sep"));

    homeRibbon.appendChild(
      ribGroup("Styles", [
        [
          ribBtn("Good", "Good", function () {
            applyStylePatch({ fill: "C6EFCE", color: "006100" });
          }, "oe-excel-style-good"),
          ribBtn("Bad", "Bad", function () {
            applyStylePatch({ fill: "FFC7CE", color: "9C0006" });
          }, "oe-excel-style-bad"),
          ribBtn("Neutral", "Neutral", function () {
            applyStylePatch({ fill: "FFEB9C", color: "9C5700" });
          }, "oe-excel-style-neutral"),
        ],
      ])
    );
    homeRibbon.appendChild(el("div", "oe-excel-sep"));

    homeRibbon.appendChild(
      ribGroup("Cells", [
        [
          ribBtn("+ Row", "Insert row above", function () {
            insertRows(true);
          }),
          ribBtn("+ Col", "Insert column left", function () {
            insertCols(true);
          }),
        ],
        [
          ribBtn("− Row", "Delete selected rows", function () {
            deleteRows();
          }),
          ribBtn("− Col", "Delete selected columns", function () {
            deleteCols();
          }),
        ],
      ])
    );
    homeRibbon.appendChild(el("div", "oe-excel-sep"));

    homeRibbon.appendChild(
      ribGroup("Editing", [
        [
          ribMenu(
            "∑ AutoSum",
            "AutoSum",
            ["SUM", "AVERAGE", "COUNT", "MAX", "MIN"].map(function (fn) {
              return {
                label: fn,
                onClick: function () {
                  rememberFn(fn);
                  insertAggregateFn(fn);
                },
              };
            }).concat([
              "-",
              {
                label: "More Functions…",
                onClick: function () {
                  switchRibbonTab("Formulas");
                  openInsertFunction("Statistical");
                },
              },
            ]),
            "oe-excel-btn-lg"
          ),
          ribStack([
            ribBtn("Find", "Find (Ctrl+F)", function () {
              findInSheet();
            }),
            ribBtn("Clear", "Clear contents", function () {
              clearContents();
            }),
          ]),
        ],
        [
          ribBtn("Undo", "Undo (Ctrl+Z)", function () {
            if (history) history.undo();
          }),
          ribBtn("Redo", "Redo (Ctrl+Y)", function () {
            if (history) history.redo();
          }),
          ribBtn("Clear All", "Clear formats + values", function () {
            clearAll();
          }),
          ribBtn("fx Formulas", "Open Formulas tab", function () {
            switchRibbonTab("Formulas");
          }),
        ],
      ])
    );

    /* ---------- Formulas tab helpers + ribbon ---------- */
    function closeOpenPopup() {
      if (openPopup) {
        openPopup.hidden = true;
        openPopup = null;
      }
    }

    function rememberFn(name) {
      const key = String(name || "").toUpperCase();
      if (!key) return;
      recentFns = [key].concat(
        recentFns.filter(function (n) {
          return n !== key;
        })
      ).slice(0, 12);
      try {
        localStorage.setItem("oe-xlsx-recent-fns", JSON.stringify(recentFns));
      } catch (_e) {}
    }

    function applyPickedFn(name) {
      const v = String(name || "").toUpperCase();
      if (!v) return;
      rememberFn(v);
      const aggregate = {
        SUM: 1,
        AVERAGE: 1,
        COUNT: 1,
        COUNTA: 1,
        COUNTBLANK: 1,
        MIN: 1,
        MAX: 1,
        MEDIAN: 1,
        MODE: 1,
        PRODUCT: 1,
        SUMSQ: 1,
        STDEV: 1,
        STDEVP: 1,
        VAR: 1,
        VARP: 1,
      };
      const noArg = {
        PI: 1,
        RAND: 1,
        TODAY: 1,
        NOW: 1,
        TRUE: 1,
        FALSE: 1,
        NA: 1,
      };
      if (aggregate[v]) insertAggregateFn(v);
      else if (noArg[v]) {
        const a = activeCorner();
        editCell = { r: a.r, c: a.c };
        cellAt(a.r, a.c).v = "=" + v + "()";
        disarmFormulaEdit();
        noteChange(true);
        renderSheet();
        syncFormulaFromActive();
      } else startFormulaFn(v, "");
    }

    function openInsertFunction(category) {
      if (!window.ExcelFormulasLib || !window.ExcelFormulasLib.openInsertDialog) {
        window.alert("Formula library failed to load. Refresh the page.");
        return;
      }
      window.ExcelFormulasLib.openInsertDialog({
        recent: recentFns,
        category: category || "Most Recently Used",
        onInsert: applyPickedFn,
      });
    }

    function ribMenu(label, title, items, className) {
      const wrap = el("div", "oe-excel-menuwrap");
      const hasHtml = label && String(label).indexOf("<") >= 0;
      const b = ribBtn(
        hasHtml ? label + '<span class="oe-dd-caret">▾</span>' : label + " ▾",
        title,
        function () {
          const willOpen = menu.hidden;
          closeOpenPopup();
          if (willOpen) {
            menu.hidden = false;
            openPopup = menu;
          }
        },
        className
      );
      const menu = el("div", "oe-excel-popup");
      menu.hidden = true;
      (items || []).forEach(function (item) {
        if (!item || item === "-") {
          menu.appendChild(el("div", "oe-excel-popup-sep"));
          return;
        }
        const it = el("button", "oe-excel-popup-item", item.label);
        it.type = "button";
        if (item.title) it.title = item.title;
        it.addEventListener("click", function (e) {
          e.preventDefault();
          closeOpenPopup();
          if (typeof item.onClick === "function") item.onClick();
        });
        menu.appendChild(it);
      });
      wrap.appendChild(b);
      wrap.appendChild(menu);
      return wrap;
    }

    function categoryMenu(label, category, iconClass) {
      const lib = window.ExcelFormulasLib;
      let list = [];
      if (category === "Most Recently Used") {
        const names =
          recentFns.length > 0
            ? recentFns
            : ["SUM", "AVERAGE", "IF", "VLOOKUP", "COUNT", "MAX", "MIN"];
        list = names
          .map(function (n) {
            return lib && lib.findFn ? lib.findFn(n) : { name: n, syntax: n + "(…)", description: n };
          })
          .filter(Boolean);
      } else {
        list = lib ? lib.byCategory(category) : [];
      }
      const items = list.slice(0, 40).map(function (f) {
        return {
          label: f.name,
          title: (f.syntax || f.name) + " — " + (f.description || ""),
          onClick: function () {
            applyPickedFn(f.name);
          },
        };
      });
      items.push("-");
      items.push({
        label: "Insert Function…",
        onClick: function () {
          openInsertFunction(category);
        },
      });
      return ribMenu(label, category + " functions", items, iconClass || "");
    }

    function expandRangeToken(token) {
      const part = String(token || "").trim().replace(/\$/g, "");
      const rm = /^([A-Za-z]+\d+)\s*:\s*([A-Za-z]+\d+)$/i.exec(part);
      const cells = [];
      if (rm) {
        const a = parseAddr(rm[1]);
        const b = parseAddr(rm[2]);
        if (!a || !b) return cells;
        const r1 = Math.min(a.r, b.r);
        const r2 = Math.max(a.r, b.r);
        const c1 = Math.min(a.c, b.c);
        const c2 = Math.max(a.c, b.c);
        for (let r = r1; r <= r2; r += 1) {
          for (let c = c1; c <= c2; c += 1) cells.push({ r: r, c: c });
        }
        return cells;
      }
      const one = parseAddr(part);
      if (one) cells.push(one);
      return cells;
    }

    function clearAuditMarks() {
      table.querySelectorAll(".is-precedent, .is-dependent, .is-error-cell").forEach(function (node) {
        node.classList.remove("is-precedent", "is-dependent", "is-error-cell");
      });
    }

    function refsInFormula(raw) {
      const text = String(raw || "");
      const out = [];
      const re = /\$?[A-Za-z]{1,3}\$?\d+(?:\s*:\s*\$?[A-Za-z]{1,3}\$?\d+)?/g;
      let m;
      while ((m = re.exec(text))) {
        expandRangeToken(m[0]).forEach(function (p) {
          out.push(p);
        });
      }
      return out;
    }

    function markCells(points, className) {
      (points || []).forEach(function (p) {
        const td = table.querySelector('td[data-r="' + p.r + '"][data-c="' + p.c + '"]');
        if (td) td.classList.add(className);
      });
    }

    function tracePrecedents() {
      clearAuditMarks();
      const a = activeCorner();
      const raw = cellAt(a.r, a.c).v;
      if (!/^\s*=/.test(raw || "")) {
        window.alert("Active cell does not contain a formula.");
        return;
      }
      markCells(refsInFormula(raw), "is-precedent");
    }

    function traceDependents() {
      clearAuditMarks();
      const a = activeCorner();
      const target = addr(a.r, a.c);
      const hits = [];
      const rows = sheets[active] || [];
      rows.forEach(function (row, r) {
        (row || []).forEach(function (raw, c) {
          const cell = normalizeSheetCell(raw);
          const v = String(cell.v || "");
          if (!/^\s*=/.test(v)) return;
          if (new RegExp("\\b" + target + "\\b", "i").test(v.replace(/\$/g, ""))) {
            hits.push({ r: r, c: c });
          }
        });
      });
      if (!hits.length) {
        window.alert("No formulas depend on " + target + ".");
        return;
      }
      markCells(hits, "is-dependent");
    }

    function errorCheckSheet() {
      clearAuditMarks();
      const errs = [];
      const rows = sheets[active] || [];
      rows.forEach(function (row, r) {
        (row || []).forEach(function (raw, c) {
          const cell = normalizeSheetCell(raw);
          const v = String(cell.v || "");
          if (!/^\s*=/.test(v)) return;
          const out = evalFormulaValue(v, {});
          if (
            out === "#NAME?" ||
            out === "#VALUE!" ||
            out === "#N/A" ||
            out === "#REF!" ||
            out === "#DIV/0!" ||
            (typeof out === "number" && isNaN(out))
          ) {
            errs.push({ r: r, c: c, err: out });
          }
        });
      });
      markCells(errs, "is-error-cell");
      if (!errs.length) window.alert("No formula errors found on this sheet.");
      else window.alert("Found " + errs.length + " formula error(s). Highlighted in red.");
    }

    function evaluateFormulaDialog() {
      const a = activeCorner();
      const raw = String(cellAt(a.r, a.c).v || "");
      if (!/^\s*=/.test(raw)) {
        window.alert("Select a cell with a formula.");
        return;
      }
      const result = evalFormulaValue(raw, {});
      window.alert(addr(a.r, a.c) + "\n" + raw + "\n\nResult: " + result);
    }

    function defineNameFromSelection() {
      const n = normSel(sel);
      const def = rangeRef(n);
      const suggested = "Name" + (Object.keys(namedRanges).length + 1);
      const name = window.prompt("Define Name for " + def + ":", suggested);
      if (!name) return;
      const key = String(name).trim().replace(/\s+/g, "_");
      if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(key)) {
        window.alert("Invalid name. Use letters, numbers, underscore.");
        return;
      }
      namedRanges[key] = def;
      noteChange(true);
      window.alert("Defined " + key + " = " + def);
    }

    function openNameManager() {
      const keys = Object.keys(namedRanges);
      if (!keys.length) {
        window.alert("No defined names yet. Use Define Name or Create from Selection.");
        return;
      }
      const lines = keys.map(function (k) {
        return k + " = " + namedRanges[k];
      });
      const action = window.prompt(
        "Named ranges:\n" + lines.join("\n") + "\n\nType a name to delete, or Cancel:",
        ""
      );
      if (action == null || action === "") return;
      if (namedRanges[action]) {
        delete namedRanges[action];
        noteChange(true);
      }
    }

    function useNameInFormula() {
      const keys = Object.keys(namedRanges);
      if (!keys.length) {
        window.alert("No defined names. Create one first.");
        return;
      }
      const name = window.prompt("Insert name into formula:\n" + keys.join(", "), keys[0]);
      if (!name || !namedRanges[name]) return;
      const a = activeCorner();
      editCell = { r: a.r, c: a.c };
      const cur = String(formula.value || cellAt(a.r, a.c).v || "");
      if (/^\s*=/.test(cur)) {
        formula.value = cur + namedRanges[name];
      } else {
        formula.value = "=" + namedRanges[name];
      }
      armFormulaEdit();
      mirrorFormulaToEditCell();
      formula.focus();
    }

    function toggleWatchWindow() {
      let pane = ui.wrap.querySelector(".oe-watch-window");
      if (pane) {
        pane.remove();
        return;
      }
      pane = el("div", "oe-watch-window");
      const head = el("header", "", "");
      head.appendChild(el("strong", "", "Watch Window"));
      const addBtn = ribBtn("+ Add", "Watch active cell", function () {
        const a = activeCorner();
        const key = addr(a.r, a.c);
        if (
          watchList.some(function (w) {
            return w.addr === key && w.sheet === active;
          })
        ) {
          return;
        }
        watchList.push({ sheet: active, addr: key, r: a.r, c: a.c });
        refreshWatch();
      });
      const closeBtn = ribBtn("×", "Close", function () {
        pane.remove();
      });
      head.appendChild(addBtn);
      head.appendChild(closeBtn);
      const list = el("div", "oe-watch-list");
      pane.appendChild(head);
      pane.appendChild(list);
      ui.wrap.appendChild(pane);

      function refreshWatch() {
        list.innerHTML = "";
        if (!watchList.length) {
          list.appendChild(el("p", "muted", "No cells watched. Select a cell and click + Add."));
          return;
        }
        watchList.forEach(function (w, idx) {
          const row = el("div", "oe-watch-row");
          const val =
            w.sheet === active
              ? displayForCell(cellAt(w.r, w.c), w.r, w.c)
              : "(other sheet)";
          row.appendChild(el("span", "", w.sheet + "!" + w.addr));
          row.appendChild(el("strong", "", String(val)));
          const rm = el("button", "oe-excel-btn", "×");
          rm.type = "button";
          rm.addEventListener("click", function () {
            watchList.splice(idx, 1);
            refreshWatch();
          });
          row.appendChild(rm);
          list.appendChild(row);
        });
      }
      pane._refresh = refreshWatch;
      refreshWatch();
    }

    function refreshWatchIfOpen() {
      const pane = ui.wrap.querySelector(".oe-watch-window");
      if (pane && typeof pane._refresh === "function") pane._refresh();
    }

    function calculateNow() {
      renderSheet();
      refreshWatchIfOpen();
    }

    function categoryChip(label, category, icon) {
      return categoryMenu(
        '<span class="oe-cat-ico">' +
          icon +
          '</span><span class="oe-cat-text">' +
          label +
          "</span>",
        category,
        "oe-excel-cat-btn"
      );
    }

    // Build Formulas ribbon — Excel-like groups
    const fxInsertLarge = ribBtn(
      '<span class="oe-fx-lg">fx</span><span>Insert<br>Function</span>',
      "Insert Function",
      function () {
        openInsertFunction("Most Recently Used");
      },
      "oe-excel-btn-lg oe-excel-insert-fx"
    );
    const autoSumMenu = ribMenu(
      '<span class="oe-autosum-ico">∑</span><span>AutoSum</span>',
      "AutoSum",
      (window.ExcelFormulasLib ? window.ExcelFormulasLib.AUTOSUM_FUNCS : ["SUM"]).map(
        function (fn) {
          return {
            label: fn,
            onClick: function () {
              rememberFn(fn);
              insertAggregateFn(fn);
            },
          };
        }
      ).concat([
        "-",
        {
          label: "More Functions…",
          onClick: function () {
            openInsertFunction("Statistical");
          },
        },
      ]),
      "oe-excel-btn-lg oe-excel-autosum-btn"
    );
    const libGrid = el("div", "oe-excel-lib-grid");
    [
      categoryChip("Recently Used", "Most Recently Used", "★"),
      categoryChip("Financial", "Financial", "$"),
      categoryChip("Logical", "Logical", "?"),
      categoryChip("Text", "Text", "A"),
      categoryChip("Date & Time", "Date & Time", "D/T"),
      categoryChip("Lookup & Reference", "Lookup & Reference", "↦"),
      categoryChip("Math & Trig", "Math & Trig", "θ"),
      ribMenu(
        '<span class="oe-cat-ico">⋯</span><span class="oe-cat-text">More Functions</span>',
        "More Functions",
        [
          {
            label: "Statistical",
            onClick: function () {
              openInsertFunction("Statistical");
            },
          },
          {
            label: "Information",
            onClick: function () {
              openInsertFunction("Information");
            },
          },
          {
            label: "Engineering",
            onClick: function () {
              openInsertFunction("Engineering");
            },
          },
          "-",
          {
            label: "Insert Function…",
            onClick: function () {
              openInsertFunction("All");
            },
          },
        ],
        "oe-excel-cat-btn"
      ),
    ].forEach(function (node) {
      libGrid.appendChild(node);
    });

    formulasRibbon.appendChild(
      ribGroup("Function Library", [[fxInsertLarge, autoSumMenu, libGrid]])
    );
    formulasRibbon.appendChild(el("div", "oe-excel-sep"));
    formulasRibbon.appendChild(
      ribGroup("Defined Names", [
        [
          ribBtn("Name<br>Manager", "Name Manager", openNameManager, "oe-excel-btn-lg"),
          ribStack([
            ribMenu("Define Name", "Define Name", [
              { label: "Define Name…", onClick: defineNameFromSelection },
            ]),
            ribMenu("Use in Formula", "Use in Formula", [
              { label: "Paste Names…", onClick: useNameInFormula },
            ]),
            ribBtn("Create from Selection", "Create from Selection", defineNameFromSelection),
          ]),
        ],
      ])
    );
    formulasRibbon.appendChild(el("div", "oe-excel-sep"));
    formulasRibbon.appendChild(
      ribGroup("Formula Auditing", [
        [
          ribStack([
            ribBtn("Trace Precedents", "Trace Precedents", tracePrecedents),
            ribBtn("Trace Dependents", "Trace Dependents", traceDependents),
            ribMenu("Remove Arrows", "Remove Arrows", [
              { label: "Remove Arrows", onClick: clearAuditMarks },
            ]),
          ]),
          ribStack([
            ribBtn("Show Formulas", "Show Formulas", function () {
              showFormulas = !showFormulas;
              renderSheet();
            }),
            ribMenu("Error Checking", "Error Checking", [
              { label: "Error Checking", onClick: errorCheckSheet },
            ]),
            ribBtn("Evaluate Formula", "Evaluate Formula", evaluateFormulaDialog),
          ]),
        ],
      ])
    );
    formulasRibbon.appendChild(el("div", "oe-excel-sep"));
    formulasRibbon.appendChild(
      ribGroup("Watch Window", [
        [ribBtn("Watch<br>Window", "Watch Window", toggleWatchWindow, "oe-excel-btn-lg")],
      ])
    );
    formulasRibbon.appendChild(el("div", "oe-excel-sep"));
    formulasRibbon.appendChild(
      ribGroup("Calculation", [
        [
          ribMenu(
            "Calculation<br>Options",
            "Calculation Options",
            [
              {
                label: "Automatic",
                onClick: function () {
                  calcMode = "auto";
                },
              },
              {
                label: "Manual",
                onClick: function () {
                  calcMode = "manual";
                },
              },
            ],
            "oe-excel-btn-lg oe-excel-calc-opts"
          ),
          ribStack([
            ribBtn("Calculate Now", "Calculate Now (F9)", calculateNow),
            ribBtn("Calculate Sheet", "Calculate Sheet", calculateNow),
          ]),
        ],
      ])
    );

    fxInsertBtn.addEventListener("click", function () {
      openInsertFunction("Most Recently Used");
    });
    function onPopupDocMouseDown(e) {
      if (!openPopup) return;
      if (openPopup.parentNode && openPopup.parentNode.contains(e.target)) return;
      closeOpenPopup();
    }
    document.addEventListener("mousedown", onPopupDocMouseDown);
    switchRibbonTab("Home");

    function cellFromEventTarget(target) {
      const td = target && target.closest ? target.closest("td") : null;
      if (!td || !table.contains(td)) return null;
      return { td: td, r: Number(td.dataset.r), c: Number(td.dataset.c) };
    }

    function onPointerDown(evt) {
      if (
        evt.target === fillHandle ||
        (evt.target && evt.target.closest && evt.target.closest(".oe-fill-handle"))
      ) {
        return;
      }
      if (evt.target === cellEditor) return;
      const hit = cellFromEventTarget(evt.target);
      if (!hit) return;
      if (evt.pointerType === "mouse" && evt.button != null && evt.button !== 0) return;

      // Formula pointing: type =SUM( then click/drag cells → insert live range
      const formulaText = String(
        (cellEditorOpen ? cellEditor.value : formula.value) || ""
      );
      const wantPoint =
        (formulaEditActive || editing || document.activeElement === formula || document.activeElement === cellEditor) &&
        /^\s*=/.test(formulaText);

      if (wantPoint) {
        editing = true;
        formulaEditActive = true;
        formulaPointing = true;
        selecting = true;
        pointToken = null;
        // Keep editCell locked to the formula cell
        if (editCell.r == null) editCell = { r: sel.r2, c: sel.c2 };
        anchor = { r: hit.r, c: hit.c };
        setSelection(hit.r, hit.c, hit.r, hit.c, { skipFormulaSync: true });
        applyPointRange(sel);
        try {
          wrap.setPointerCapture(evt.pointerId);
        } catch (_e) {}
        evt.preventDefault();
        evt.stopPropagation();
        return;
      }

      if (editing || formulaEditActive || cellEditorOpen) {
        commitFormula();
      }
      selecting = true;
      anchor = { r: hit.r, c: hit.c };
      if (evt.shiftKey) {
        setSelection(anchor.r, anchor.c, hit.r, hit.c);
      } else {
        setSelection(hit.r, hit.c, hit.r, hit.c);
      }
      try {
        wrap.setPointerCapture(evt.pointerId);
      } catch (_e) {}
      evt.preventDefault();
    }

    function onPointerMove(evt) {
      if (fillDragging) return;
      if (!selecting) return;
      let hit = cellFromEventTarget(evt.target);
      if (!hit) {
        const elAt = document.elementFromPoint(evt.clientX, evt.clientY);
        hit = cellFromEventTarget(elAt);
      }
      if (!hit) return;
      const pointing = formulaPointing || isFormulaMode();
      setSelection(anchor.r, anchor.c, hit.r, hit.c, {
        skipFormulaSync: pointing,
      });
      if (pointing) applyPointRange(sel);
    }

    function onPointerUp() {
      if (fillDragging) return;
      selecting = false;
      if (formulaPointing || formulaEditActive) {
        window.setTimeout(function () {
          try {
            formula.focus();
            if (pointToken) {
              formula.setSelectionRange(pointToken.end, pointToken.end);
            }
          } catch (_e) {}
        }, 0);
      }
    }

    wrap.addEventListener("pointerdown", onPointerDown, true);
    wrap.addEventListener("pointermove", onPointerMove);
    wrap.addEventListener("pointerup", onPointerUp);
    wrap.addEventListener("pointercancel", onPointerUp);
    wrap.addEventListener("scroll", function () {
      placeFillHandle();
      if (cellEditorOpen) placeCellEditor();
    });

    table.addEventListener("dblclick", function (evt) {
      const hit = cellFromEventTarget(evt.target);
      if (!hit) return;
      evt.preventDefault();
      evt.stopPropagation();
      beginEdit({ r: hit.r, c: hit.c });
    });

    fillHandle.addEventListener(
      "pointerdown",
      function (evt) {
        evt.preventDefault();
        evt.stopPropagation();
        if (typeof evt.stopImmediatePropagation === "function") {
          evt.stopImmediatePropagation();
        }
        if (evt.pointerType === "mouse" && evt.button != null && evt.button !== 0) {
          return;
        }
        if (editing || cellEditorOpen) commitFormula();
        fillDragging = true;
        selecting = false;
        fillSource = JSON.parse(JSON.stringify(normSel(sel)));
        fillPreview = null;
        fillHandle.classList.add("is-dragging");
        try {
          wrap.setPointerCapture(evt.pointerId);
        } catch (_e) {}
      },
      true
    );

    function onFillPointerMove(evt) {
      if (!fillDragging || !fillSource) return;
      let hit = cellFromEventTarget(evt.target);
      if (!hit) {
        const elAt = document.elementFromPoint(evt.clientX, evt.clientY);
        hit = cellFromEventTarget(elAt);
      }
      if (!hit) return;
      const s = fillSource;
      // Lock to one axis: prefer the larger delta from the selection corner.
      const dR = hit.r >= s.r1 && hit.r <= s.r2 ? 0 : hit.r < s.r1 ? hit.r - s.r1 : hit.r - s.r2;
      const dC = hit.c >= s.c1 && hit.c <= s.c2 ? 0 : hit.c < s.c1 ? hit.c - s.c1 : hit.c - s.c2;
      let preview;
      if (Math.abs(dR) >= Math.abs(dC)) {
        preview = {
          r1: Math.min(s.r1, hit.r),
          c1: s.c1,
          r2: Math.max(s.r2, hit.r),
          c2: s.c2,
        };
      } else {
        preview = {
          r1: s.r1,
          c1: Math.min(s.c1, hit.c),
          r2: s.r2,
          c2: Math.max(s.c2, hit.c),
        };
      }
      fillPreview = preview;
      // Keep original selection highlight; paint fill preview separately.
      sel = { r1: s.r1, c1: s.c1, r2: s.r2, c2: s.c2 };
      paintSelection();
    }

    function onFillPointerUp(evt) {
      if (!fillDragging) return;
      fillDragging = false;
      fillHandle.classList.remove("is-dragging");
      const source = fillSource;
      const target = fillPreview;
      fillSource = null;
      fillPreview = null;
      if (source && target) {
        applyAutoFill(source, target);
      } else {
        paintSelection();
      }
      try {
        if (evt && evt.pointerId != null) wrap.releasePointerCapture(evt.pointerId);
      } catch (_e) {}
    }

    wrap.addEventListener("pointermove", function (evt) {
      if (fillDragging) onFillPointerMove(evt);
    });
    wrap.addEventListener("pointerup", function (evt) {
      if (fillDragging) onFillPointerUp(evt);
    });
    wrap.addEventListener("pointercancel", function (evt) {
      if (fillDragging) onFillPointerUp(evt);
    });

    // Context menu retained / enhanced
    function hideSheetMenu() {
      document.querySelectorAll(".oe-table-menu").forEach(function (n) {
        n.remove();
      });
    }

    table.addEventListener("contextmenu", function (evt) {
      const hit = cellFromEventTarget(evt.target);
      if (!hit) return;
      evt.preventDefault();
      const n = normSel(sel);
      const inside =
        hit.r >= n.r1 && hit.r <= n.r2 && hit.c >= n.c1 && hit.c <= n.c2;
      if (!inside) setSelection(hit.r, hit.c);
      hideSheetMenu();
      const menu = el("div", "oe-shape-menu oe-table-menu");
      [
        { label: "Cut", action: function () { copySelection(true); } },
        { label: "Copy", action: function () { copySelection(false); } },
        { label: "Paste", action: function () { pasteClipboard(); } },
        { sep: true },
        { label: "Insert row above", action: function () { insertRows(true); } },
        { label: "Insert column left", action: function () { insertCols(true); } },
        { label: "Delete row", action: function () { deleteRows(); } },
        { label: "Delete column", action: function () { deleteCols(); } },
        { sep: true },
        { label: "Clear contents", action: function () { clearContents(); } },
        { label: "Clear all", action: function () { clearAll(); } },
      ].forEach(function (item) {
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
      menu.style.left = Math.min(evt.clientX, window.innerWidth - rect.width - 8) + "px";
      menu.style.top = Math.min(evt.clientY, window.innerHeight - rect.height - 8) + "px";
    });
    document.addEventListener("mousedown", function (evt) {
      if (!evt.target.closest(".oe-table-menu")) hideSheetMenu();
    });

    formula.addEventListener("focus", function () {
      editing = true;
      if (!formulaPointing) editCell = { r: sel.r2, c: sel.c2 };
      if (!cellEditorOpen) {
        editSnapshot = String(cellAt(editCell.r, editCell.c).v || "");
      }
      armFormulaEdit();
    });
    formula.addEventListener("input", function () {
      editing = true;
      formulaPointing = false;
      pointToken = null;
      formulaEditActive = /^\s*=/.test(String(formula.value || ""));
      if (editCell.r == null) editCell = { r: sel.r2, c: sel.c2 };
      if (cellEditorOpen) cellEditor.value = formula.value;
      mirrorFormulaToEditCell();
    });
    formula.addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        commitFormula();
        const rows = sheets[active];
        setSelection(Math.min(editCell.r + 1, (rows.length || 1) - 1), editCell.c);
      } else if (e.key === "Escape") {
        e.preventDefault();
        cancelEdit();
      } else if (
        e.key === "ArrowUp" ||
        e.key === "ArrowDown" ||
        e.key === "ArrowLeft" ||
        e.key === "ArrowRight"
      ) {
        if (!isFormulaMode()) return;
        const caret = formula.selectionStart;
        const atEnd = caret === formula.value.length;
        if (!atEnd) return;
        e.preventDefault();
        const a = formulaPointing ? activeCorner() : { r: editCell.r, c: editCell.c };
        const rows = sheets[active];
        const maxR = rows.length - 1;
        const maxC = rows[0].length - 1;
        const d = {
          ArrowUp: [-1, 0],
          ArrowDown: [1, 0],
          ArrowLeft: [0, -1],
          ArrowRight: [0, 1],
        }[e.key];
        const nr = Math.max(0, Math.min(maxR, a.r + d[0]));
        const nc = Math.max(0, Math.min(maxC, a.c + d[1]));
        if (!formulaPointing) {
          formulaPointing = true;
          pointToken = null;
          anchor = { r: nr, c: nc };
        }
        if (e.shiftKey) setSelection(anchor.r, anchor.c, nr, nc, { skipFormulaSync: true });
        else {
          anchor = { r: nr, c: nc };
          setSelection(nr, nc, nr, nc, { skipFormulaSync: true });
        }
        applyPointRange(sel);
      } else if (e.key.length === 1 || e.key === "Backspace" || e.key === "Delete") {
        // typing breaks the current pointed token so next click starts fresh
        window.setTimeout(function () {
          pointToken = null;
          formulaEditActive = /^\s*=/.test(String(formula.value || ""));
        }, 0);
      }
    });

    cellEditor.addEventListener("input", function () {
      editing = true;
      formulaPointing = false;
      pointToken = null;
      formula.value = cellEditor.value;
      formulaEditActive = /^\s*=/.test(String(cellEditor.value || ""));
      mirrorFormulaToEditCell();
    });
    cellEditor.addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        commitFormula();
        const rows = sheets[active];
        setSelection(Math.min(editCell.r + 1, (rows.length || 1) - 1), editCell.c);
      } else if (e.key === "Tab") {
        e.preventDefault();
        commitFormula();
        const rows = sheets[active];
        const maxC = rows[0].length - 1;
        const nextC = e.shiftKey
          ? Math.max(0, editCell.c - 1)
          : Math.min(maxC, editCell.c + 1);
        setSelection(editCell.r, nextC);
      } else if (e.key === "Escape") {
        e.preventDefault();
        cancelEdit();
      } else if (
        (e.key === "ArrowUp" ||
          e.key === "ArrowDown" ||
          e.key === "ArrowLeft" ||
          e.key === "ArrowRight") &&
        isFormulaMode()
      ) {
        // Allow formula pointing from in-cell editor via arrows at end
        const caret = cellEditor.selectionStart;
        const atEnd = caret === cellEditor.value.length;
        if (!atEnd) return;
        e.preventDefault();
        formula.value = cellEditor.value;
        const a = formulaPointing ? activeCorner() : { r: editCell.r, c: editCell.c };
        const rows = sheets[active];
        const maxR = rows.length - 1;
        const maxC = rows[0].length - 1;
        const d = {
          ArrowUp: [-1, 0],
          ArrowDown: [1, 0],
          ArrowLeft: [0, -1],
          ArrowRight: [0, 1],
        }[e.key];
        const nr = Math.max(0, Math.min(maxR, a.r + d[0]));
        const nc = Math.max(0, Math.min(maxC, a.c + d[1]));
        if (!formulaPointing) {
          formulaPointing = true;
          pointToken = null;
          anchor = { r: nr, c: nc };
        }
        if (e.shiftKey) setSelection(anchor.r, anchor.c, nr, nc, { skipFormulaSync: true });
        else {
          anchor = { r: nr, c: nc };
          setSelection(nr, nc, nr, nc, { skipFormulaSync: true });
        }
        applyPointRange(sel);
        cellEditor.value = formula.value;
      }
    });
    cellEditor.addEventListener("mousedown", function (e) {
      e.stopPropagation();
    });
    cellEditor.addEventListener("pointerdown", function (e) {
      e.stopPropagation();
    });
    fxEnter.addEventListener("click", function () {
      commitFormula();
    });
    fxCancel.addEventListener("click", function () {
      cancelEdit();
    });

    function onKeyDown(e) {
      if (!ui.wrap.isConnected) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = (e.key || "").toLowerCase();
      const tag = (e.target && e.target.tagName) || "";
      const inFormula =
        e.target === formula ||
        e.target === nameBox ||
        e.target === cellEditor;

      if (e.key === "F9") {
        e.preventDefault();
        calculateNow();
        return;
      }
      if (mod && key === "z" && !e.shiftKey) {
        e.preventDefault();
        if (history) history.undo();
        return;
      }
      if (mod && (key === "y" || (key === "z" && e.shiftKey))) {
        e.preventDefault();
        if (history) history.redo();
        return;
      }
      if (mod && key === "c") {
        e.preventDefault();
        copySelection(false);
        return;
      }
      if (mod && key === "x") {
        e.preventDefault();
        copySelection(true);
        return;
      }
      if (mod && key === "v") {
        e.preventDefault();
        pasteClipboard();
        return;
      }
      if (mod && key === "b") {
        e.preventDefault();
        toggleStyleFlag("bold");
        return;
      }
      if (mod && key === "i") {
        e.preventDefault();
        toggleStyleFlag("italic");
        return;
      }
      if (mod && key === "u") {
        e.preventDefault();
        toggleStyleFlag("underline");
        return;
      }
      if (mod && key === "l") {
        e.preventDefault();
        applyStylePatch({ align: "left" });
        return;
      }
      if (mod && key === "e") {
        e.preventDefault();
        applyStylePatch({ align: "center" });
        return;
      }
      if (mod && key === "r") {
        e.preventDefault();
        applyStylePatch({ align: "right" });
        return;
      }
      if (mod && key === "f") {
        e.preventDefault();
        findInSheet();
        return;
      }
      if (mod && key === "a") {
        e.preventDefault();
        const rows = sheets[active];
        setSelection(0, 0, rows.length - 1, rows[0].length - 1);
        return;
      }
      if ((mod && (key === "=" || key === "+")) || key === "=") {
        // allow = to start formula via key handler below
      }

      if (inFormula) return;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      const a = activeCorner();
      const rows = sheets[active];
      const maxR = rows.length - 1;
      const maxC = rows[0].length - 1;

      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        clearContents();
        return;
      }
      if (e.key === "F2") {
        e.preventDefault();
        beginEdit();
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        if (editing || cellEditorOpen) commitFormula();
        setSelection(
          e.shiftKey ? a.r : Math.min(a.r + 1, maxR),
          a.c,
          e.shiftKey ? sel.r1 : Math.min(a.r + 1, maxR),
          e.shiftKey ? sel.c1 : a.c
        );
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        const nextC = e.shiftKey ? Math.max(0, a.c - 1) : Math.min(maxC, a.c + 1);
        setSelection(a.r, nextC);
        return;
      }

      const arrows = {
        ArrowUp: [-1, 0],
        ArrowDown: [1, 0],
        ArrowLeft: [0, -1],
        ArrowRight: [0, 1],
      };
      if (arrows[e.key]) {
        e.preventDefault();
        const d = arrows[e.key];
        const nr = Math.max(0, Math.min(maxR, a.r + d[0]));
        const nc = Math.max(0, Math.min(maxC, a.c + d[1]));
        if (e.shiftKey) setSelection(anchor.r, anchor.c, nr, nc);
        else {
          anchor = { r: nr, c: nc };
          setSelection(nr, nc);
        }
        return;
      }

      // Type to overwrite active cell (including "=" to start a formula)
      if (!mod && e.key && e.key.length === 1) {
        e.preventDefault();
        beginEdit({ replaceWith: e.key, caretEnd: true });
      }
    }

    document.addEventListener("keydown", onKeyDown);

    renderTabs();
    renderSheet();
    setSelection(0, 0);
    history = createDomHistory(captureSnap, restoreSnap, 60);
    onDirty(true);

    return {
      destroy: function () {
        endResizeDrag();
        closeOpenPopup();
        document.removeEventListener("keydown", onKeyDown);
        document.removeEventListener("mousedown", onPopupDocMouseDown);
        const dlg = document.querySelector(".oe-fx-dialog-backdrop");
        if (dlg) dlg.remove();
        const watch = ui.wrap.querySelector(".oe-watch-window");
        if (watch) watch.remove();
        hideSheetMenu();
      },
      getPayload: function () {
        const cleaned = {};
        Object.keys(sheets).forEach(function (name) {
          cleaned[name] = (sheets[name] || []).map(function (row) {
            return (row || []).map(function (cell) {
              const item = normalizeSheetCell(cell);
              item.v = sanitizeFormulaValue(item.v, true);
              return item;
            });
          });
        });
        return {
          kind: "xlsx",
          sheets: cleaned,
          sheet_meta: sheetMeta,
          named_ranges: namedRanges,
          active_sheet: active,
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
