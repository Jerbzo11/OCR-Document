(function () {
  const dropZone = document.getElementById("file-drop");
  const fileInput = document.getElementById("file-input");
  const folderInput = document.getElementById("folder-input");
  const pickFilesBtn = document.getElementById("pick-files-btn");
  const pickFolderBtn = document.getElementById("pick-folder-btn");
  const titleEl = document.getElementById("file-drop-title");
  const hintEl = document.getElementById("file-drop-hint");
  const listEl = document.getElementById("file-drop-list");
  const errorEl = document.getElementById("file-drop-error");
  const pathFields = document.getElementById("path-fields");
  const submitBtn = document.getElementById("upload-submit");
  const form = document.getElementById("upload-form");

  if (!dropZone || !form) return;

  const allowed = new Set([
    ".png",
    ".jpg",
    ".jpeg",
    ".tiff",
    ".tif",
    ".pdf",
    ".docx",
    ".xlsx",
    ".pptx",
  ]);
  const maxBytes = 25 * 1024 * 1024;
  const maxFiles = 100;
  let dragDepth = 0;
  /** @type {{ file: File, relativePath: string }[]} */
  let pending = [];

  function extensionOf(name) {
    const i = (name || "").lastIndexOf(".");
    return i >= 0 ? name.slice(i).toLowerCase() : "";
  }

  function showError(message) {
    if (!errorEl) return;
    errorEl.hidden = !message;
    errorEl.textContent = message || "";
  }

  function normalizePath(path) {
    return String(path || "")
      .replace(/\\/g, "/")
      .replace(/^\/+/, "")
      .split("/")
      .filter(function (part) {
        return part && part !== "." && part !== "..";
      })
      .join("/");
  }

  function readEntryFile(fileEntry) {
    return new Promise(function (resolve, reject) {
      fileEntry.file(resolve, reject);
    });
  }

  function readEntries(reader) {
    return new Promise(function (resolve, reject) {
      const all = [];
      function next() {
        reader.readEntries(function (entries) {
          if (!entries.length) {
            resolve(all);
            return;
          }
          for (let i = 0; i < entries.length; i += 1) all.push(entries[i]);
          next();
        }, reject);
      }
      next();
    });
  }

  async function walkEntry(entry, prefix, out) {
    if (!entry) return;
    if (entry.isFile) {
      const file = await readEntryFile(entry);
      const relativePath = normalizePath((prefix ? prefix + "/" : "") + entry.name);
      out.push({ file: file, relativePath: relativePath || file.name });
      return;
    }
    if (entry.isDirectory) {
      const reader = entry.createReader();
      const children = await readEntries(reader);
      const nextPrefix = normalizePath((prefix ? prefix + "/" : "") + entry.name);
      for (let i = 0; i < children.length; i += 1) {
        await walkEntry(children[i], nextPrefix, out);
      }
    }
  }

  async function collectFromDataTransfer(dataTransfer) {
    const items = dataTransfer && dataTransfer.items;
    const collected = [];

    if (items && items.length) {
      const entries = [];
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (item.kind !== "file") continue;
        const entry =
          (item.webkitGetAsEntry && item.webkitGetAsEntry()) ||
          (item.getAsEntry && item.getAsEntry()) ||
          null;
        if (entry) entries.push(entry);
        else if (item.getAsFile) {
          const file = item.getAsFile();
          if (file) collected.push({ file: file, relativePath: file.name });
        }
      }
      for (let i = 0; i < entries.length; i += 1) {
        await walkEntry(entries[i], "", collected);
      }
      if (collected.length) return collected;
    }

    const files = dataTransfer && dataTransfer.files;
    if (!files) return collected;
    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      const path = normalizePath(file.webkitRelativePath || file.name);
      collected.push({ file: file, relativePath: path || file.name });
    }
    return collected;
  }

  function mergeItems(items) {
    const skippedUnsupported = [];
    const skippedLarge = [];
    const seen = new Set(pending.map(function (item) {
      return item.relativePath.toLowerCase();
    }));

    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const path = normalizePath(item.relativePath || item.file.name);
      const key = path.toLowerCase();
      if (seen.has(key)) continue;

      const ext = extensionOf(item.file.name);
      if (!allowed.has(ext)) {
        skippedUnsupported.push(item.file.name);
        continue;
      }
      if (item.file.size > maxBytes) {
        skippedLarge.push(item.file.name);
        continue;
      }

      if (pending.length >= maxFiles) break;
      pending.push({ file: item.file, relativePath: path });
      seen.add(key);
    }

    const notes = [];
    if (skippedUnsupported.length) {
      notes.push(
        skippedUnsupported.length +
          " unsupported file(s) skipped (app/program files like .app are not allowed)"
      );
    }
    if (skippedLarge.length) {
      notes.push(skippedLarge.length + " file(s) over 25 MB skipped");
    }
    if (items.length && !pending.length) {
      showError(
        notes.join(". ") ||
          "No supported pictures/documents found. Use PNG, JPG, TIFF, PDF, DOCX, XLSX, or PPTX."
      );
    } else {
      showError(notes.join(". "));
    }
    renderPending();
  }

  function syncFormFields() {
    if (!pathFields || !submitBtn || !titleEl || !hintEl || !listEl) return;

    pathFields.innerHTML = "";
    listEl.innerHTML = "";

    if (!pending.length) {
      titleEl.textContent = "Drag files or folders here";
      hintEl.hidden = false;
      listEl.hidden = true;
      dropZone.classList.remove("has-file");
      submitBtn.disabled = true;
      submitBtn.textContent = "Upload";
      return;
    }

    titleEl.textContent =
      pending.length === 1
        ? "1 file ready to upload"
        : pending.length + " files ready to upload";
    hintEl.hidden = true;
    listEl.hidden = false;
    dropZone.classList.add("has-file");
    submitBtn.disabled = false;
    submitBtn.textContent =
      pending.length === 1 ? "Upload 1 file" : "Upload " + pending.length + " files";

    const showCount = Math.min(pending.length, 12);
    for (let i = 0; i < showCount; i += 1) {
      const li = document.createElement("li");
      li.textContent = pending[i].relativePath;
      listEl.appendChild(li);
    }
    if (pending.length > showCount) {
      const more = document.createElement("li");
      more.className = "file-drop-more";
      more.textContent = "+" + (pending.length - showCount) + " more";
      listEl.appendChild(more);
    }
  }

  function renderPending() {
    syncFormFields();
  }

  function hasFiles(event) {
    const types = event.dataTransfer && event.dataTransfer.types;
    if (!types) return false;
    return Array.from(types).includes("Files");
  }

  ["dragenter", "dragover"].forEach(function (type) {
    dropZone.addEventListener(type, function (event) {
      if (!hasFiles(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      dropZone.classList.add("is-dragover");
    });
  });

  dropZone.addEventListener("dragenter", function (event) {
    if (!hasFiles(event)) return;
    dragDepth += 1;
  });

  dropZone.addEventListener("dragleave", function (event) {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropZone.classList.remove("is-dragover");
  });

  dropZone.addEventListener("drop", async function (event) {
    event.preventDefault();
    event.stopPropagation();
    dragDepth = 0;
    dropZone.classList.remove("is-dragover");
    showError("");
    try {
      const collected = await collectFromDataTransfer(event.dataTransfer);
      mergeItems(collected);
    } catch (_err) {
      showError("Could not read dropped files/folders.");
    }
  });

  ["dragover", "drop"].forEach(function (type) {
    document.addEventListener(type, function (event) {
      if (!hasFiles(event)) return;
      event.preventDefault();
    });
  });

  if (pickFilesBtn && fileInput) {
    pickFilesBtn.addEventListener("click", function (event) {
      event.preventDefault();
      event.stopPropagation();
      fileInput.click();
    });
    fileInput.addEventListener("change", function () {
      const files = Array.from(fileInput.files || []).map(function (file) {
        return { file: file, relativePath: file.name };
      });
      mergeItems(files);
      fileInput.value = "";
    });
  }

  if (pickFolderBtn && folderInput) {
    pickFolderBtn.addEventListener("click", function (event) {
      event.preventDefault();
      event.stopPropagation();
      folderInput.click();
    });
    folderInput.addEventListener("change", function () {
      const files = Array.from(folderInput.files || []).map(function (file) {
        return {
          file: file,
          relativePath: normalizePath(file.webkitRelativePath || file.name),
        };
      });
      mergeItems(files);
      folderInput.value = "";
    });
  }

  dropZone.addEventListener("keydown", function (event) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (fileInput) fileInput.click();
    }
  });

  form.addEventListener("submit", async function (event) {
    event.preventDefault();
    if (!pending.length) {
      showError("Choose or drop files/folders first.");
      return;
    }

    const data = new FormData();
    const folderField = form.querySelector('input[name="folder_id"]');
    if (folderField && folderField.value) {
      data.append("folder_id", folderField.value);
    }
    for (let i = 0; i < pending.length; i += 1) {
      data.append("files", pending[i].file, pending[i].file.name);
      data.append("relative_paths", pending[i].relativePath);
    }

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Uploading…";
    }
    showError("");

    try {
      const res = await fetch("/api/documents", {
        method: "POST",
        body: data,
        credentials: "same-origin",
        headers: { Accept: "application/json" },
        redirect: "follow",
      });

      const contentType = (res.headers.get("content-type") || "").toLowerCase();
      if (contentType.indexOf("application/json") !== -1) {
        const payload = await res.json();
        if (payload && payload.ok && payload.redirect) {
          window.location.href = payload.redirect;
          return;
        }
        showError(
          (payload && payload.error) || "Upload failed. Please try again."
        );
      } else if (res.redirected) {
        window.location.href = res.url;
        return;
      } else if (res.ok) {
        window.location.href = res.url || "/dashboard?uploaded=" + pending.length;
        return;
      } else {
        const html = await res.text();
        const match = html.match(/alert-error[^>]*>([^<]+)/);
        showError((match && match[1]) || "Upload failed. Please try again.");
      }

      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent =
          pending.length === 1 ? "Upload 1 file" : "Upload " + pending.length + " files";
      }
    } catch (_err) {
      showError("Upload failed. Check your connection and try again.");
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent =
          pending.length === 1 ? "Upload 1 file" : "Upload " + pending.length + " files";
      }
    }
  });
})();
