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
  let clientOfficeApp = null;
  let watchedFileHandle = null;
  let watchPollTimer = null;
  let watchDebounceTimer = null;
  let lastSyncedStamp = "";
  let syncingUpload = false;
  let visibilityHandler = null;
  let didSyncNewVersion = false;

  function isMobileDevice() {
    const ua = navigator.userAgent || "";
    if (/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua)) {
      return true;
    }
    return navigator.maxTouchPoints > 1 && window.matchMedia("(max-width: 768px)").matches;
  }

  function isClientOfficeMode() {
    return !!(officeMode && String(officeMode).endsWith("_client"));
  }

  function officeAppFromKind(kind) {
    if (kind === "xlsx") return "excel";
    if (kind === "pptx") return "ppt";
    return "word";
  }

  function officeMeta(app) {
    if (app === "excel") {
      return {
        scheme: "ms-excel",
        name: "Microsoft Excel",
        short: "Excel",
        accept: ".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      };
    }
    if (app === "ppt") {
      return {
        scheme: "ms-powerpoint",
        name: "Microsoft PowerPoint",
        short: "PowerPoint",
        accept:
          ".pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation",
      };
    }
    return {
      scheme: "ms-word",
      name: "Microsoft Word",
      short: "Word",
      accept: ".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    };
  }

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
      if (isClientOfficeMode()) {
        editSave.disabled = false;
        editSave.textContent = didSyncNewVersion ? "Done" : "Save version";
      } else if (officeMode) {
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

  function stopFileWatch() {
    if (watchPollTimer) {
      clearInterval(watchPollTimer);
      watchPollTimer = null;
    }
    if (watchDebounceTimer) {
      clearTimeout(watchDebounceTimer);
      watchDebounceTimer = null;
    }
    watchedFileHandle = null;
    lastSyncedStamp = "";
    syncingUpload = false;
    didSyncNewVersion = false;
    if (visibilityHandler) {
      document.removeEventListener("visibilitychange", visibilityHandler);
      visibilityHandler = null;
    }
  }

  function destroyEditor() {
    stopOfficeStatusPoll();
    stopFileWatch();
    officeMode = null;
    clientOfficeApp = null;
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

  function renderClientOfficeWorkspace(documentId, filename, app) {
    const meta = officeMeta(app);
    const mobile = isMobileDevice();
    editWorkspace.innerHTML =
      '<div class="word-edit-shell">' +
      '<div class="word-edit-banner">' +
      "<strong>" +
      (mobile ? "Editing on this phone" : "Editing on this computer") +
      "</strong>" +
      "<p>" +
      (mobile
        ? "Open the file in " +
          meta.short +
          ". Edit and save. Then tap <em>Save version</em> and choose that saved file so DocManager gets a new Editedv version."
        : "The file downloads so you can open it in " +
          meta.short +
          " on this computer. Edit, save in " +
          meta.short +
          ", then click <em>Save version</em> and choose the file from Downloads. That creates Editedv1, Editedv2, …") +
      "</p>" +
      '<p class="word-edit-status" id="office-edit-status">Preparing file…</p>' +
      '<div class="word-edit-actions">' +
      '<button type="button" class="btn btn-secondary btn-small" id="office-reopen-btn">' +
      (mobile ? "Open again in app" : "Open again in " + meta.short) +
      "</button>" +
      "</div>" +
      '<label class="office-upload-label" for="office-upload-input">' +
      "<strong>Choose the file you saved in " +
      meta.short +
      "</strong>" +
      '<input type="file" id="office-upload-input" accept="' +
      escapeHtml(meta.accept) +
      '" />' +
      '<span class="muted" id="office-upload-name">Required to create a new version</span>' +
      "</label>" +
      "</div>" +
      '<iframe class="word-edit-preview preview-frame" title="' +
      meta.short +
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
        openLocalOfficeApp(documentId, app, false);
      });
    }
    const uploadInput = document.getElementById("office-upload-input");
    if (uploadInput) {
      uploadInput.addEventListener("change", function () {
        const nameEl = document.getElementById("office-upload-name");
        const file = uploadInput.files && uploadInput.files[0];
        if (nameEl) {
          nameEl.textContent = file ? file.name : "Auto-upload when a file is selected";
        }
        if (file) {
          setDirty(true);
          uploadEditedFile(file, false);
        }
      });
    }
  }

  async function fetchLocalEditUrl(documentId) {
    const res = await fetch("/api/documents/" + documentId + "/local-edit-url", {
      method: "POST",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
    const data = await res.json().catch(function () {
      return {};
    });
    if (!res.ok) {
      throw new Error(
        (typeof data.detail === "string" && data.detail) ||
          "Could not prepare file for local editing."
      );
    }
    return data;
  }

  function officeMime(app) {
    if (app === "excel") {
      return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    }
    if (app === "ppt") {
      return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    }
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  }

  function downloadBlobFile(blob, filename) {
    const blobUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = blobUrl;
    link.download = filename || "document";
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(function () {
      URL.revokeObjectURL(blobUrl);
    }, 120000);
    return blobUrl;
  }

  async function tryShareOfficeFile(blob, filename, mime) {
    if (!navigator.share || !navigator.canShare) return false;
    try {
      const file = new File([blob], filename, { type: mime });
      if (!navigator.canShare({ files: [file] })) return false;
      await navigator.share({ files: [file], title: filename });
      return true;
    } catch (_err) {
      return false;
    }
  }

  function fileStamp(file) {
    return String(file.lastModified || 0) + ":" + String(file.size || 0);
  }

  function officeStatus(text) {
    const statusEl = document.getElementById("office-edit-status");
    if (statusEl) statusEl.textContent = text;
  }

  function refreshOfficePreview(documentId, history) {
    const iframe = document.querySelector("#edit-workspace .word-edit-preview");
    if (iframe && documentId) {
      iframe.src =
        "/documents/" + encodeURIComponent(documentId) + "/preview-pdf?t=" + Date.now();
    }
    if (history) {
      renderHistory(history);
      if (editNextName) editNextName.textContent = history.next_filename || "—";
    } else if (documentId) {
      loadHistory(documentId)
        .then(function (data) {
          renderHistory(data);
          if (editNextName) editNextName.textContent = data.next_filename || "—";
        })
        .catch(function () {});
    }
  }

  function officeExt(app) {
    if (app === "excel") return ".xlsx";
    if (app === "ppt") return ".pptx";
    return ".docx";
  }

  function namedOfficeFile(file, app) {
    const ext = officeExt(app);
    let name = (file && file.name) || "document" + ext;
    if (!name.toLowerCase().endsWith(ext)) {
      name = name.replace(/\.[^.]+$/, "") + ext;
    }
    return name;
  }

  async function pickEditedFileFromDevice() {
    const app = clientOfficeApp || officeAppFromKind(editKind);
    const meta = officeMeta(app);
    const mime = officeMime(app);
    const ext = officeExt(app).slice(1);
    if (typeof window.showOpenFilePicker === "function") {
      try {
        const handles = await window.showOpenFilePicker({
          multiple: false,
          types: [
            {
              description: meta.short + " file",
              accept: { [mime]: ["." + ext] },
            },
          ],
        });
        if (handles && handles[0]) {
          watchedFileHandle = handles[0];
          return await handles[0].getFile();
        }
      } catch (err) {
        if (err && err.name === "AbortError") return null;
      }
    }
    return new Promise(function (resolve) {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = meta.accept;
      let settled = false;
      function finish(value) {
        if (settled) return;
        settled = true;
        resolve(value);
      }
      input.addEventListener("change", function () {
        finish((input.files && input.files[0]) || null);
      });
      input.addEventListener("cancel", function () {
        finish(null);
      });
      input.click();
    });
  }

  async function uploadEditedFile(file, closeAfter) {
    if (!editDocId || !file) return false;
    if (syncingUpload) return false;
    const app = clientOfficeApp || officeAppFromKind(editKind);
    const buffer = await file.arrayBuffer();
    if (!isZipOfficeBuffer(buffer)) {
      showError(
        "That file is not a valid " +
          officeMeta(app).short +
          " document. Close the app, save again, then choose the file from Downloads."
      );
      officeStatus("Invalid file. Choose the document you saved.");
      return false;
    }
    const mime = officeMime(app);
    const filename = namedOfficeFile(file, app);
    const named = new File([buffer], filename, { type: mime });
    syncingUpload = true;
    officeStatus("Saving new version to DocManager…");
    if (editSave) {
      editSave.disabled = true;
      editSave.textContent = "Saving…";
    }
    showError("");
    try {
      const body = new FormData();
      body.append("file", named, named.name);
      const res = await fetch("/api/documents/" + editDocId + "/edit", {
        method: "POST",
        body: body,
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      const data = await res.json().catch(function () {
        return {};
      });
      if (!res.ok) {
        showError(
          (typeof data.detail === "string" && data.detail) ||
            "Could not save edited file."
        );
        officeStatus("Could not save version. Choose the saved file again.");
        return false;
      }
      lastSyncedStamp = fileStamp(file);
      if (data.unchanged) {
        showError(
          "No changes were found in that file. Choose the copy you edited and saved in " +
            officeMeta(app).short +
            " (usually in Downloads)."
        );
        officeStatus("Still the old file. Pick the saved document.");
        setDirty(true);
        return false;
      }
      didSyncNewVersion = true;
      if (window.DocPreview && window.DocPreview.onAutosaved) {
        window.DocPreview.onAutosaved(data);
      }
      refreshOfficePreview(editDocId, data.history);
      officeStatus(
        "Saved " +
          ((data.document && data.document.name) || named.name) +
          " as a new version."
      );
      setDirty(false);
      if (closeAfter) {
        officeMode = null;
        closeEditPanel();
        window.location.reload();
      }
      return true;
    } catch (err) {
      showError((err && err.message) || "Could not save edited file.");
      officeStatus("Could not save version. Try again.");
      return false;
    } finally {
      syncingUpload = false;
      if (editSave && editDocId && !closeAfter) {
        editSave.disabled = false;
        editSave.textContent = didSyncNewVersion ? "Done" : "Save version";
      }
    }
  }

  function startWatchingHandle(handle) {
    watchedFileHandle = handle;
    stopOfficeStatusPoll();
    if (watchPollTimer) {
      clearInterval(watchPollTimer);
    }
    watchPollTimer = setInterval(function () {
      pollWatchedFile();
    }, 2500);
    officeStatus("Watching for saves. Edit in the Office app, then Ctrl+S — changes appear here.");
  }

  async function pollWatchedFile() {
    if (!watchedFileHandle || syncingUpload || !editDocId) return;
    try {
      const file = await watchedFileHandle.getFile();
      const stamp = fileStamp(file);
      if (!stamp || stamp === lastSyncedStamp) return;
      if (watchDebounceTimer) clearTimeout(watchDebounceTimer);
      watchDebounceTimer = setTimeout(function () {
        watchedFileHandle
          .getFile()
          .then(function (latest) {
            if (fileStamp(latest) === lastSyncedStamp) return;
            return uploadEditedFile(latest, false);
          })
          .catch(function () {});
      }, 1600);
    } catch (_err) {}
  }

  function bindReturnToTabSync() {
    if (visibilityHandler) {
      document.removeEventListener("visibilitychange", visibilityHandler);
    }
    visibilityHandler = function () {
      if (document.hidden || !isClientOfficeMode()) return;
      if (watchedFileHandle) {
        pollWatchedFile();
        return;
      }
      officeStatus(
        isMobileDevice()
          ? "Welcome back. If you saved in Word/Excel/PPT, choose that file below to sync."
          : "Welcome back. If auto-sync missed a save, choose the file below."
      );
    };
    document.addEventListener("visibilitychange", visibilityHandler);
  }

  async function saveWorkingCopyWithPicker(typedBlob, safeName, mime, app) {
    if (typeof window.showSaveFilePicker !== "function") return null;
    const meta = officeMeta(app);
    const ext = (safeName.split(".").pop() || "docx").toLowerCase();
    const handle = await window.showSaveFilePicker({
      suggestedName: safeName,
      types: [
        {
          description: meta.short + " document",
          accept: { [mime]: ["." + ext] },
        },
      ],
    });
    const writable = await handle.createWritable();
    await writable.write(typedBlob);
    await writable.close();
    const written = await handle.getFile();
    lastSyncedStamp = fileStamp(written);
    return handle;
  }

  async function openOfficeBlobOnDevice(blob, filename, app, statusEl, preferPicker) {
    const meta = officeMeta(app);
    const mime = officeMime(app);
    const buffer = await blob.arrayBuffer();
    if (!isZipOfficeBuffer(buffer)) {
      throw new Error("File is not a valid Office document.");
    }
    const typedBlob = new Blob([buffer], { type: mime });
    const safeName = filename || "document";

    if (isMobileDevice() && (await tryShareOfficeFile(typedBlob, safeName, mime))) {
      if (statusEl) {
        statusEl.textContent =
          "Pick " +
          meta.short +
          " in the list. Edit and save, then tap Save version and choose that file.";
      }
      return null;
    }

    downloadBlobFile(typedBlob, safeName);
    if (statusEl) {
      statusEl.textContent =
        'Downloaded "' +
        safeName +
        '". Open it in ' +
        meta.short +
        ", save your edits, then click Save version and choose that file from Downloads.";
    }
    return null;
  }

  function isZipOfficeBuffer(buffer) {
    if (!buffer || buffer.byteLength < 4) return false;
    const bytes = new Uint8Array(buffer, 0, 4);
    return bytes[0] === 0x50 && bytes[1] === 0x4b;
  }

  async function fetchLocalEditBlob(documentId) {
    const metaRes = await fetch("/api/documents/" + documentId + "/versions", {
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
    const meta = await metaRes.json().catch(function () {
      return {};
    });
    if (!metaRes.ok) {
      throw new Error(
        (typeof meta.detail === "string" && meta.detail) ||
          "Could not load document details."
      );
    }
    const kind = meta.kind || "";
    const filename =
      (meta.current && meta.current.filename) ||
      (kind === "xlsx"
        ? "document.xlsx"
        : kind === "pptx"
          ? "document.pptx"
          : "document.docx");

    const fileRes = await fetch("/documents/" + documentId + "/download", {
      credentials: "same-origin",
    });
    if (!fileRes.ok) {
      throw new Error("Could not download file to this device.");
    }

    const contentType = (fileRes.headers.get("content-type") || "").toLowerCase();
    if (contentType.includes("text/html") || contentType.includes("application/json")) {
      throw new Error("Download failed. Refresh the page and sign in again.");
    }

    const buffer = await fileRes.arrayBuffer();
    if (!buffer.byteLength) {
      throw new Error("Downloaded file is empty.");
    }
    if (!isZipOfficeBuffer(buffer)) {
      throw new Error(
        "Downloaded file is not a valid Office document. Use Download in history or try again."
      );
    }

    const mime =
      contentType && contentType.indexOf("text/") === -1
        ? contentType.split(";")[0].trim()
        : officeMime(officeAppFromKind(kind || "docx"));
    const blob = new Blob([buffer], { type: mime });
    return { data: { filename: filename, kind: kind }, blob: blob };
  }

  async function openLocalOfficeApp(documentId, app, preferPicker) {
    const statusEl = document.getElementById("office-edit-status");
    if (statusEl) statusEl.textContent = "Preparing file…";
    const payload = await fetchLocalEditBlob(documentId);
    await openOfficeBlobOnDevice(
      payload.blob,
      payload.data.filename,
      app,
      statusEl,
      !!preferPicker
    );
    bindReturnToTabSync();
    return payload.data;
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

  async function openClientOfficeEditor(documentId, filename, app) {
    officeMode = app + "_client";
    clientOfficeApp = app;
    activeEditor = {
      mode: app + "_client",
      destroy: function () {},
    };
    if (editToolbar) {
      editToolbar.hidden = true;
      editToolbar.innerHTML = "";
    }
    renderClientOfficeWorkspace(documentId, filename, app);
    await openLocalOfficeApp(documentId, app, false);
    if (editSave) {
      editSave.disabled = false;
      editSave.textContent = "Save version";
    }
    setDirty(false);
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
        kind === "docx" || kind === "xlsx" || kind === "pptx"
          ? isMobileDevice()
            ? "Open in Word/Excel/PPT, save, then tap Save version and choose that file."
            : "Open the downloaded file in Word/Excel/PPT, save, then click Save version and choose that file from Downloads."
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
        await openClientOfficeEditor(
          documentId,
          (history.current && history.current.filename) || "",
          "word"
        );
      } else if (resolvedKind === "xlsx") {
        await openClientOfficeEditor(
          documentId,
          (history.current && history.current.filename) || "",
          "excel"
        );
      } else if (resolvedKind === "pptx") {
        await openClientOfficeEditor(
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
            ((err && err.message) || "Local app unavailable") +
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
    const wasServerOffice = wasOffice && !String(wasOffice).endsWith("_client");
    const docId = editDocId;
    destroyEditor();
    clientOfficeApp = null;
    if (wasServerOffice && docId) {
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

  async function saveClientOfficeEdit() {
    if (!editDocId || !isClientOfficeMode()) return;
    if (didSyncNewVersion) {
      officeMode = null;
      closeEditPanel();
      window.location.reload();
      return;
    }

    let file = null;
    const uploadInput = document.getElementById("office-upload-input");
    if (uploadInput && uploadInput.files && uploadInput.files[0]) {
      file = uploadInput.files[0];
    }
    if (!file && watchedFileHandle) {
      try {
        file = await watchedFileHandle.getFile();
      } catch (_err) {}
    }
    if (!file) {
      officeStatus("Choose the file you saved in Word/Excel/PPT…");
      file = await pickEditedFileFromDevice();
    }
    if (!file) {
      showError(
        "Hindi pa na-save ang bagong version. Piliin ang file na na-edit at na-save mo (Downloads), tapos Save version ulit."
      );
      officeStatus("Waiting for the saved file.");
      return;
    }
    const nameEl = document.getElementById("office-upload-name");
    if (nameEl) nameEl.textContent = file.name;
    const ok = await uploadEditedFile(file, true);
    if (!ok) {
      officeStatus("Choose the edited file from Downloads, then click Save version.");
    }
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
    if (isClientOfficeMode()) {
      await saveClientOfficeEdit();
      return;
    }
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

  async function launchClientOfficeEdit(documentId, kind) {
    const app = officeAppFromKind(kind);
    const meta = officeMeta(app);
    if (window.DocPreview && window.DocPreview.setAutosaveStatus) {
      window.DocPreview.setAutosaveStatus(
        isMobileDevice()
          ? "Opening on this phone…"
          : "Opening " + meta.short + " on this computer…"
      );
    }
    await openEditPanel(documentId, kind);
    if (window.DocPreview && window.DocPreview.setAutosaveStatus) {
      window.DocPreview.setAutosaveStatus(
        isMobileDevice()
          ? "Save in your app, then tap Save version and choose that file."
          : "Save in " + meta.short + ", then click Save version and choose the file from Downloads."
      );
    }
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
      const mobile = isMobileDevice();
      editBtn.textContent =
        kind === "image"
          ? "Edit image"
          : kind === "docx"
            ? mobile
              ? "Open in Word"
              : "Edit in Word"
            : kind === "xlsx"
              ? mobile
                ? "Open in Excel"
                : "Edit in Excel"
              : kind === "pptx"
                ? mobile
                  ? "Open in PowerPoint"
                  : "Edit in PowerPoint"
                : "Edit file";
      editBtn.setAttribute("data-edit-kind", kind);
    },
  };

  editBtn.addEventListener("click", function () {
    const preview = window.__currentPreview || {};
    if (!preview.id) return;
    const kind = preview.kind || editBtn.getAttribute("data-edit-kind") || "";
    if (kind === "docx" || kind === "xlsx" || kind === "pptx") {
      launchClientOfficeEdit(preview.id, kind);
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
