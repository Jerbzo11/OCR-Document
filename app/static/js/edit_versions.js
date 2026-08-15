(function () {
  "use strict";

  const editBtn = document.getElementById("preview-edit");
  const editPanel = document.getElementById("edit-panel");
  const editBackdrop = document.getElementById("edit-backdrop");
  const editCancel = document.getElementById("edit-cancel");
  const editSave = document.getElementById("edit-save");
  const editTitle = document.getElementById("edit-panel-title");
  const editSubtitle = document.getElementById("edit-panel-subtitle");
  const editNextName = document.getElementById("edit-next-name");
  const editError = document.getElementById("edit-error");
  const editHistoryList = document.getElementById("edit-history-list");
  const editHistoryPane = document.querySelector(".edit-history-pane");
  const editWorkspace = document.getElementById("edit-workspace");
  const editToolbar = document.getElementById("edit-toolbar");

  if (!editBtn || !editPanel || !editWorkspace) return;

  function setEditHistoryVisible(visible) {
    editPanel.classList.toggle("edit-no-history", !visible);
    if (editHistoryPane) editHistoryPane.hidden = !visible;
  }

  let editDocId = null;
  let editKind = "";
  let activeEditor = null;
  let dirty = false;
  let officeMode = null;
  let officeStatusTimer = null;

  function escapeHtml(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function showError(message) {
    if (!editError) return;
    if (!message) {
      editError.hidden = true;
      editError.textContent = "";
      return;
    }
    editError.hidden = false;
    editError.textContent = message;
  }

  function setDirty(value) {
    dirty = !!value;
    if (editSave) {
      if (officeMode) {
        editSave.disabled = false;
        editSave.textContent = dirty ? "Save to DocManager *" : "Save to DocManager";
      } else {
        editSave.disabled = !activeEditor;
        editSave.textContent = "Save";
      }
    }
  }

  function stopOfficeStatusPoll() {
    if (officeStatusTimer) {
      clearInterval(officeStatusTimer);
      officeStatusTimer = null;
    }
  }

  function destroyEditor() {
    stopOfficeStatusPoll();
    officeMode = null;
    if (activeEditor && typeof activeEditor.destroy === "function") {
      try {
        activeEditor.destroy();
      } catch (_e) {}
    }
    activeEditor = null;
    dirty = false;
    if (editToolbar) {
      editToolbar.hidden = true;
      editToolbar.innerHTML = "";
    }
    editWorkspace.innerHTML = "";
    if (editSave) editSave.textContent = "Save";
  }

  function renderHistory(data) {
    if (!editHistoryList) return;
    const current = data.current || {};
    const versions = data.versions || [];
    let html = "";

    html +=
      '<article class="edit-history-item is-current">' +
      "<div><strong>" +
      escapeHtml(current.filename || "Current file") +
      '</strong><small>Current · ' +
      escapeHtml(current.label || "Latest") +
      " · " +
      escapeHtml(current.size_label || "") +
      "</small></div>" +
      '<a class="btn btn-ghost btn-small" href="/documents/' +
      encodeURIComponent(data.document_id) +
      '/download">Download</a>' +
      "</article>";

    if (!versions.length) {
      html +=
        '<p class="muted edit-history-empty">No previous versions yet. Save an edit to create Editedv1.</p>';
    } else {
      versions.forEach(function (v) {
        html +=
          '<article class="edit-history-item">' +
          "<div><strong>" +
          escapeHtml(v.filename || v.label) +
          "</strong><small>" +
          escapeHtml(v.label || "") +
          " · " +
          escapeHtml(v.created_label || "") +
          " · " +
          escapeHtml(v.size_label || "") +
          "</small></div>" +
          '<a class="btn btn-ghost btn-small" href="/api/documents/' +
          encodeURIComponent(data.document_id) +
          "/versions/" +
          encodeURIComponent(v.id) +
          '/download">Download</a>' +
          "</article>";
      });
    }
    editHistoryList.innerHTML = html;
  }

  async function loadHistory(documentId) {
    if (editHistoryList) {
      editHistoryList.innerHTML = '<p class="muted">Loading history…</p>';
    }
    const res = await fetch("/api/documents/" + documentId + "/versions", {
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) throw new Error("Could not load edit history.");
    return res.json();
  }

  async function loadPayload(documentId) {
    const res = await fetch("/api/documents/" + documentId + "/editor-payload", {
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
    const data = await res.json().catch(function () {
      return {};
    });
    if (!res.ok) throw new Error(data.detail || "Could not load file into editor.");
    return data;
  }

  function renderOfficeWorkspace(documentId, filename, app) {
    const isExcel = app === "excel";
    const isPpt = app === "ppt";
    const appName = isPpt
      ? "Microsoft PowerPoint"
      : isExcel
        ? "Microsoft Excel"
        : "Microsoft Word";
    const layoutNote = isPpt
      ? "Exact slides — layouts, images, and animations as in PowerPoint. "
      : isExcel
        ? "Exact spreadsheet — formulas, sheets, and formatting. "
        : "Exact layout (shapes, colors, highlights) — same as View. ";
    const shortName = isPpt ? "PowerPoint" : isExcel ? "Excel" : "Word";
    editWorkspace.innerHTML =
      '<div class="word-edit-shell">' +
      '<div class="word-edit-banner">' +
      "<strong>Editing in " +
      appName +
      "</strong>" +
      "<p>" +
      layoutNote +
      "Edit in the " +
      shortName +
      " window, save there (Ctrl+S), then click <em>Save to DocManager</em>.</p>" +
      '<p class="word-edit-status" id="office-edit-status">Opening ' +
      appName +
      "…</p>" +
      '<div class="word-edit-actions">' +
      '<button type="button" class="btn btn-secondary btn-small" id="office-reopen-btn">Re-open in ' +
      shortName +
      "</button>" +
      "</div></div>" +
      '<iframe class="word-edit-preview preview-frame" title="' +
      shortName +
      ' preview" ' +
      'src="/documents/' +
      encodeURIComponent(documentId) +
      "/preview-pdf?t=" +
      Date.now() +
      '"></iframe>' +
      "</div>";

    const reopen = document.getElementById("office-reopen-btn");
    if (reopen) {
      reopen.addEventListener("click", function () {
        startOfficeSession(documentId, filename, app, true);
      });
    }
  }

  function officeRoutes(app) {
    if (app === "excel") {
      return {
        start: "/edit-excel/start",
        status: "/edit-excel/status",
        autosave: "/edit-excel/autosave",
        name: "Microsoft Excel",
        short: "Excel",
      };
    }
    if (app === "ppt") {
      return {
        start: "/edit-ppt/start",
        status: "/edit-ppt/status",
        autosave: "/edit-ppt/autosave",
        name: "Microsoft PowerPoint",
        short: "PowerPoint",
      };
    }
    if (app === "pdf") {
      return {
        start: "/edit-pdf/start",
        status: "/edit-pdf/status",
        autosave: "/edit-pdf/autosave",
        name: "Microsoft Word",
        short: "Word",
      };
    }
    return {
      start: "/edit-word/start",
      status: "/edit-word/status",
      autosave: "/edit-word/autosave",
      name: "Microsoft Word",
      short: "Word",
    };
  }

  async function pollOfficeStatus(documentId, app) {
    try {
      const meta = officeRoutes(app);
      const res = await fetch("/api/documents/" + documentId + meta.status, {
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      const data = await res.json().catch(function () {
        return {};
      });
      const statusEl = document.getElementById("office-edit-status");
      if (!res.ok) return;
      if (data.dirty) {
        setDirty(true);
        if (statusEl) {
          statusEl.textContent =
            "Changes detected in " +
            meta.short +
            ". Click Save to DocManager when finished.";
        }
      } else if (statusEl) {
        statusEl.textContent =
          meta.name +
          ' is open with "' +
          (data.filename || "file") +
          '". Edit there, then Save to DocManager.';
      }
    } catch (_e) {}
  }

  async function startOfficeSession(documentId, filename, app, reopenOnly) {
    const statusEl = document.getElementById("office-edit-status");
    const meta = officeRoutes(app);
    if (statusEl) statusEl.textContent = "Opening " + meta.name + "…";
    const res = await fetch("/api/documents/" + documentId + meta.start, {
      method: "POST",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(12000),
    });
    const data = await res.json().catch(function () {
      return {};
    });
    if (!res.ok) {
      throw new Error(
        (typeof data.detail === "string" && data.detail) ||
          "Could not open " + meta.name + "."
      );
    }
    if (statusEl) {
      statusEl.textContent =
        meta.name +
        ' is open with "' +
        (filename || data.filename || "file") +
        '". Edit there, then Save to DocManager.';
    }
    if (!reopenOnly) {
      stopOfficeStatusPoll();
      officeStatusTimer = setInterval(function () {
        pollOfficeStatus(documentId, app);
      }, 2500);
    }
    setDirty(false);
    if (editSave) {
      editSave.disabled = false;
      editSave.textContent = "Save to DocManager";
    }
  }

  async function openOfficeDesktopEditor(documentId, filename, app) {
    officeMode = app;
    activeEditor = {
      mode: app + "_desktop",
      destroy: function () {},
    };
    if (editToolbar) {
      editToolbar.hidden = true;
      editToolbar.innerHTML = "";
    }
    renderOfficeWorkspace(documentId, filename, app);
    await startOfficeSession(documentId, filename, app, false);
  }

  async function openBrowserEditor(documentId, kind) {
    officeMode = null;
    const payload = await loadPayload(documentId);
    editKind = payload.kind || kind;
    if (!window.DocFileEditors) throw new Error("Editor scripts failed to load.");
    activeEditor = window.DocFileEditors.mount(
      editKind,
      editWorkspace,
      editToolbar,
      payload,
      setDirty
    );
    if (editSave) {
      editSave.disabled = false;
      editSave.textContent = "Save";
    }
  }

  async function openEditPanel(documentId, kind) {
    editDocId = documentId;
    editKind = kind || "";
    showError("");
    setDirty(false);
    destroyEditor();
    editPanel.hidden = false;
    if (editBackdrop) editBackdrop.hidden = false;
    document.body.classList.add("edit-open");
    setEditHistoryVisible(true);

    const titles = {
      docx: "Document Editor (Microsoft Word)",
      xlsx: "Spreadsheet Editor (Microsoft Excel)",
      pptx: "Presentation Editor",
      pdf: "PDF Editor",
      txt: "Text Editor",
      image: "Image Editor",
    };
    if (editTitle) {
      editTitle.textContent =
        titles[kind] || (kind === "image" ? "Edit image" : "Edit file");
    }
    if (editSubtitle) {
      editSubtitle.textContent =
        kind === "docx"
          ? "Exact Word layout — edit in Microsoft Word, then Save to DocManager → Editedv1, Editedv2, …"
          : kind === "xlsx"
            ? "Edit in Microsoft Excel, then Save to DocManager → Editedv1, Editedv2, …"
            : "Sariling editor (walang Google Drive). Save → Name(Editedv1), Editedv2, …";
    }
    editWorkspace.innerHTML = '<p class="muted">Loading editor…</p>';

    try {
      const history = await loadHistory(documentId);
      const resolvedKind = kind || history.kind || editKind || "";
      editKind = resolvedKind;
      setEditHistoryVisible(true);
      if (!history.editable && !history.can_edit) {
        showError("Only the owner can edit this file.");
        if (editSave) editSave.disabled = true;
        renderHistory(history);
        return;
      }
      if (editNextName) editNextName.textContent = history.next_filename || "—";
      renderHistory(history);

      if (resolvedKind === "docx") {
        await openOfficeDesktopEditor(
          documentId,
          (history.current && history.current.filename) || "",
          "word"
        );
      } else if (resolvedKind === "xlsx") {
        await openOfficeDesktopEditor(
          documentId,
          (history.current && history.current.filename) || "",
          "excel"
        );
      } else if (resolvedKind === "pptx") {
        await openOfficeDesktopEditor(
          documentId,
          (history.current && history.current.filename) || "",
          "ppt"
        );
      } else {
        await openBrowserEditor(documentId, resolvedKind);
      }
    } catch (err) {
      if (
        (kind || editKind) === "docx" ||
        (kind || editKind) === "xlsx" ||
        (kind || editKind) === "pptx"
      ) {
        const desktopKind = kind || editKind;
        try {
          showError(
            ((err && err.message) || "Desktop app unavailable") +
              " — using simple browser editor instead."
          );
          await openBrowserEditor(documentId, desktopKind);
          return;
        } catch (err2) {
          editWorkspace.innerHTML = "";
          showError(
            (err2 && err2.message) ||
              (err && err.message) ||
              "Could not open editor."
          );
          if (editSave) editSave.disabled = true;
          return;
        }
      }
      editWorkspace.innerHTML = "";
      showError((err && err.message) || "Could not open editor.");
      if (editSave) editSave.disabled = true;
    }
  }

  function closeEditPanel() {
    const wasOffice = officeMode;
    const docId = editDocId;
    destroyEditor();
    if (wasOffice && docId) {
      const cancelPath =
        wasOffice === "excel"
          ? "/api/documents/" + docId + "/edit-excel/cancel"
          : wasOffice === "ppt"
            ? "/api/documents/" + docId + "/edit-ppt/cancel"
            : wasOffice === "pdf"
              ? "/api/documents/" + docId + "/edit-pdf/cancel"
              : "/api/documents/" + docId + "/edit-word/cancel";
      fetch(cancelPath, {
        method: "POST",
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      }).catch(function () {});
    }
    editPanel.hidden = true;
    if (editBackdrop) editBackdrop.hidden = true;
    document.body.classList.remove("edit-open");
    setEditHistoryVisible(true);
    editDocId = null;
    editKind = "";
    showError("");
    setDirty(false);
  }

  async function saveOfficeEdit() {
    if (!editDocId || !officeMode) return;
    const app = officeMode;
    const appLabel = app === "excel" ? "Excel" : "Word";
    const finishPath =
      app === "excel"
        ? "/api/documents/" + editDocId + "/edit-excel/finish"
        : "/api/documents/" + editDocId + "/edit-word/finish";
    if (editSave) {
      editSave.disabled = true;
      editSave.textContent = "Saving…";
    }
    showError("");
    try {
      const res = await fetch(finishPath, {
        method: "POST",
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      const data = await res.json().catch(function () {
        return {};
      });
      if (!res.ok) {
        showError(
          (typeof data.detail === "string" && data.detail) ||
            "Could not save " +
              appLabel +
              " edits. Save & close the file in " +
              appLabel +
              ", then try again."
        );
        return;
      }
      officeMode = null;
      closeEditPanel();
      window.location.reload();
    } catch (err) {
      showError((err && err.message) || "Could not save " + appLabel + " edits.");
    } finally {
      if (editSave && editDocId) {
        editSave.disabled = false;
        editSave.textContent = dirty ? "Save to DocManager *" : "Save to DocManager";
      }
    }
  }

  async function saveEdit() {
    if (!editDocId) return;
    if (officeMode) {
      await saveOfficeEdit();
      return;
    }
    if (!activeEditor) return;
    if (editSave) {
      editSave.disabled = true;
      editSave.textContent = "Saving…";
    }
    showError("");
    try {
      let res;
      if (typeof activeEditor.getFile === "function") {
        const file = await activeEditor.getFile();
        const body = new FormData();
        body.append("file", file, file.name);
        res = await fetch("/api/documents/" + editDocId + "/edit", {
          method: "POST",
          body: body,
          credentials: "same-origin",
          headers: { Accept: "application/json" },
        });
      } else if (typeof activeEditor.getPayload === "function") {
        const payload = activeEditor.getPayload();
        res = await fetch("/api/documents/" + editDocId + "/edit", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
        });
      } else {
        throw new Error("Editor cannot export content.");
      }

      const data = await res.json().catch(function () {
        return {};
      });
      if (!res.ok) {
        const detail =
          typeof data.detail === "string"
            ? data.detail
            : Array.isArray(data.detail)
              ? data.detail
                  .map(function (d) {
                    return d.msg || JSON.stringify(d);
                  })
                  .join(" ")
              : "Could not save edited file.";
        showError(detail);
        return;
      }
      closeEditPanel();
      window.location.reload();
    } catch (err) {
      showError((err && err.message) || "Could not save edited file.");
    } finally {
      if (editSave) {
        editSave.textContent = "Save";
        editSave.disabled = !activeEditor;
      }
    }
  }

  async function launchDesktopDirect(documentId, kind) {
    const app =
      kind === "xlsx"
        ? "excel"
        : kind === "pptx"
          ? "ppt"
          : kind === "pdf"
            ? "pdf"
            : "word";
    const meta = officeRoutes(app);
    if (window.DocPreview && window.DocPreview.setAutosaveStatus) {
      window.DocPreview.setAutosaveStatus("Opening " + meta.name + "… auto-save is on");
    }
    try {
      await startOfficeSession(documentId, "", app, false);
      if (window.DocPreview && window.DocPreview.setAutosaveStatus) {
        window.DocPreview.setAutosaveStatus(
          meta.name + " is open. Changes auto-save to DocManager."
        );
      }
      stopOfficeStatusPoll();
      officeStatusTimer = setInterval(function () {
        autosaveDesktop(documentId, app);
      }, 5000);
    } catch (err) {
      if (window.DocPreview && window.DocPreview.setAutosaveStatus) {
        window.DocPreview.setAutosaveStatus("");
      }
      window.alert(
        ((err && err.message) || "Could not open " + meta.name) +
          "\nFalling back to in-app editor."
      );
      openEditPanel(documentId, kind);
    }
  }

  async function autosaveDesktop(documentId, app) {
    const meta = officeRoutes(app);
    try {
      const res = await fetch("/api/documents/" + documentId + meta.autosave, {
        method: "POST",
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      const data = await res.json().catch(function () {
        return {};
      });
      if (!res.ok || data.unchanged) return;
      if (window.DocPreview && window.DocPreview.onAutosaved) {
        window.DocPreview.onAutosaved(data);
      }
    } catch (_e) {}
  }

  window.DocEdit = {
    open: openEditPanel,
    close: closeEditPanel,
    updateButton: function (options) {
      options = options || {};
      const canEdit = !!options.canEdit;
      const kind = options.kind || "";
      const editableKinds = {
        image: true,
        pdf: true,
        docx: true,
        xlsx: true,
        pptx: true,
        txt: true,
      };
      if (!canEdit || !editableKinds[kind]) {
        editBtn.hidden = true;
        return;
      }
      editBtn.hidden = false;
      editBtn.textContent =
        kind === "image"
          ? "Edit image"
          : kind === "docx"
            ? "Edit in Word"
            : kind === "xlsx"
              ? "Edit in Excel"
              : kind === "pptx"
                ? "Edit in PowerPoint"
                : "Edit file";
      editBtn.setAttribute("data-edit-kind", kind);
    },
  };

  editBtn.addEventListener("click", function () {
    const preview = window.__currentPreview || {};
    if (!preview.id) return;
    const kind = preview.kind || editBtn.getAttribute("data-edit-kind") || "";
    if (kind === "docx" || kind === "xlsx" || kind === "pptx") {
      launchDesktopDirect(preview.id, kind);
      return;
    }
    openEditPanel(
      preview.id,
      kind
    );
  });

  if (editCancel) editCancel.addEventListener("click", closeEditPanel);
  if (editBackdrop) editBackdrop.addEventListener("click", closeEditPanel);
  if (editSave) editSave.addEventListener("click", saveEdit);

  document.addEventListener("keydown", function (event) {
    if (editPanel.hidden) return;
    const key = (event.key || "").toLowerCase();
    const mod = event.ctrlKey || event.metaKey;

    if (event.key === "Escape") {
      closeEditPanel();
      return;
    }
    if (!mod) return;

    if (key === "s") {
      event.preventDefault();
      saveEdit();
      return;
    }
    if (officeMode) return;
    if (key === "z" && !event.shiftKey) {
      event.preventDefault();
      if (activeEditor && activeEditor.undo) activeEditor.undo();
      return;
    }
    if (key === "y" || (key === "z" && event.shiftKey)) {
      event.preventDefault();
      if (activeEditor && activeEditor.redo) activeEditor.redo();
    }
  });
})();
