(function () {
  const table = document.getElementById("doc-table");
  const panel = document.getElementById("preview-panel");
  const backdrop = document.getElementById("preview-backdrop");
  const titleEl = document.getElementById("preview-title");
  const metaEl = document.getElementById("preview-meta");
  const bodyEl = document.getElementById("preview-body");
  const downloadEl = document.getElementById("preview-download");
  const editBtn = document.getElementById("preview-edit");
  const closeBtn = document.getElementById("preview-close");

  const confirmBackdrop = document.getElementById("confirm-backdrop");
  const confirmDialog = document.getElementById("confirm-dialog");
  const confirmTitle = document.getElementById("confirm-title");
  const confirmMessage = document.getElementById("confirm-message");
  const confirmCancel = document.getElementById("confirm-cancel");
  const confirmOk = document.getElementById("confirm-ok");
  const deleteForm = document.getElementById("delete-form");

  const createFolderBtn = document.getElementById("create-folder-btn");
  const folderBackdrop = document.getElementById("folder-backdrop");
  const folderDialog = document.getElementById("folder-dialog");
  const folderCancel = document.getElementById("folder-cancel");
  const folderNameInput = document.getElementById("folder-name-input");

  const shareBackdrop = document.getElementById("share-backdrop");
  const shareDialog = document.getElementById("share-dialog");
  const shareCancel = document.getElementById("share-cancel");
  const shareSend = document.getElementById("share-send");
  const shareFileName = document.getElementById("share-file-name");
  const shareUserInput = document.getElementById("share-user-input");
  const shareSuggestList = document.getElementById("share-suggest-list");
  const shareChips = document.getElementById("share-chips");
  const shareMessage = document.getElementById("share-message");
  const shareError = document.getElementById("share-error");
  const shareCurrent = document.getElementById("share-current");
  const shareCurrentList = document.getElementById("share-current-list");

  const previewComments = document.getElementById("preview-comments");
  const commentsThread = document.getElementById("comments-thread");
  const commentsCount = document.getElementById("comments-count");
  const commentForm = document.getElementById("comment-form");
  const commentInput = document.getElementById("comment-input");
  const commentsAddBtn = document.getElementById("comments-add-btn");
  const panelPreview = document.getElementById("panel-preview");
  const panelComments = document.getElementById("panel-comments");
  const previewTabs = document.querySelectorAll(".preview-tab");

  const POLL_MS = 2000;
  const COMMENTS_POLL_MS = 3000;
  let pendingDeleteId = null;
  let pendingDeleteKind = "document";
  let shareDocumentId = null;
  let selectedRecipients = [];
  let suggestTimer = null;
  let commentsPollTimer = null;

  function activeRows() {
    if (!table) return [];
    return Array.from(
      table.querySelectorAll('tr[data-status="pending"], tr[data-status="processing"]')
    );
  }

  function renderProgressCell(row, status) {
    const cell = row.querySelector(".progress-cell");
    if (!cell) return;

    if (status === "pending" || status === "processing") {
      cell.innerHTML =
        '<div class="index-progress" title="OCR reading in background">' +
        '<div class="index-progress-bar"></div>' +
        '<span class="index-progress-label">Reading…</span>' +
        "</div>";
      return;
    }

    if (status === "failed") {
      const id = row.getAttribute("data-doc-id");
      cell.innerHTML =
        '<div class="failed-actions">' +
        '<span class="badge badge-failed">failed</span>' +
        '<form method="post" action="/documents/' +
        id +
        '/retry">' +
        '<button type="submit" class="btn btn-ghost btn-small">Retry</button>' +
        "</form></div>";
      return;
    }

    cell.innerHTML = '<span class="ready-dot" title="Ready for search"></span>';
  }

  async function pollStatuses() {
    const rows = activeRows();
    if (!rows.length) return;

    try {
      const response = await fetch("/api/documents/status", {
        headers: { Accept: "application/json" },
        credentials: "same-origin",
      });
      if (!response.ok) return;

      const payload = await response.json();
      const byId = {};
      for (const item of payload.documents || []) {
        byId[String(item.id)] = item.status;
      }

      for (const row of rows) {
        const id = row.getAttribute("data-doc-id");
        const next = byId[id];
        if (!next || next === row.getAttribute("data-status")) continue;
        row.setAttribute("data-status", next);
        renderProgressCell(row, next);
      }
    } catch (_err) {
      // Keep silent; next poll will retry.
    }

    if (activeRows().length) {
      window.setTimeout(pollStatuses, POLL_MS);
    }
  }

  const scanBtn = document.getElementById("preview-scan");
  const historyListEl = document.getElementById("preview-history-list");
  const autosaveStatusEl = document.getElementById("preview-autosave-status");
  let currentPreview = { id: null, name: null, kind: null };
  let viewingVersionId = null;

  function closePreview() {
    if (!panel || !backdrop) return;
    panel.hidden = true;
    backdrop.hidden = true;
    panel.setAttribute("aria-hidden", "true");
    document.body.classList.remove("preview-open");
    if (bodyEl) bodyEl.innerHTML = "";
    if (scanBtn) {
      scanBtn.hidden = true;
      scanBtn.disabled = false;
      scanBtn.textContent = "Scan";
    }
    if (autosaveStatusEl) {
      autosaveStatusEl.hidden = true;
      autosaveStatusEl.textContent = "";
    }
    if (historyListEl) historyListEl.innerHTML = "";
    viewingVersionId = null;
    if (commentsThread) commentsThread.innerHTML = "";
    if (commentInput) commentInput.value = "";
    if (commentsCount) commentsCount.textContent = "0";
    stopCommentsPoll();
    setPreviewTab("preview");
    currentPreview = { id: null, name: null, kind: null, sizeLabel: "", canEdit: false };
    window.__currentPreview = currentPreview;
  }

  function setPreviewTab(tabName) {
    previewTabs.forEach(function (tab) {
      const active = tab.getAttribute("data-preview-tab") === tabName;
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-selected", active ? "true" : "false");
    });
    if (panelPreview) {
      panelPreview.classList.toggle("is-active", tabName === "preview");
      panelPreview.hidden = tabName !== "preview";
    }
    if (panelComments) {
      panelComments.classList.toggle("is-active", tabName === "comments");
      panelComments.hidden = tabName !== "comments";
    }
    if (panel) {
      const enteringComments =
        tabName === "comments" && !panel.classList.contains("comments-open");
      panel.classList.toggle("comments-open", tabName === "comments");
      if (enteringComments && isMobileCommentsLayout()) {
        setComposeExpanded(false);
      } else if (tabName === "comments" && !isMobileCommentsLayout()) {
        setComposeExpanded(true);
      }
    }
  }

  function kindDisplayLabel(kind) {
    const map = {
      image: "Image",
      pdf: "PDF Document",
      docx: "Word Document",
      xlsx: "XLSX Spreadsheet",
      pptx: "Presentation",
      txt: "Text File",
      video: "Video",
    };
    return map[kind] || ((kind || "file").toUpperCase() + " file");
  }

  function closeConfirm() {
    pendingDeleteId = null;
    pendingDeleteKind = "document";
    if (confirmBackdrop) confirmBackdrop.hidden = true;
    if (confirmDialog) confirmDialog.hidden = true;
  }

  function restoreItem(id, kind) {
    if (!id || !deleteForm) return;
    if (kind === "folder") {
      deleteForm.action = "/folders/" + id + "/restore";
    } else {
      deleteForm.action = "/documents/" + id + "/restore";
    }
    deleteForm.method = "post";
    let nextInput = deleteForm.querySelector('input[name="next"]');
    if (!nextInput) {
      nextInput = document.createElement("input");
      nextInput.type = "hidden";
      nextInput.name = "next";
      deleteForm.appendChild(nextInput);
    }
    nextInput.value = "/trash";
    deleteForm.submit();
  }

  function isTrashPage() {
    const pageMode = table ? table.getAttribute("data-page-mode") : "";
    const path = window.location.pathname || "";
    return pageMode === "trash" || path === "/trash" || path.indexOf("/trash") === 0;
  }

  function openConfirm(id, name, kind) {
    pendingDeleteId = id;
    pendingDeleteKind = kind || "document";
    const permanent = isTrashPage();
    if (confirmTitle) {
      confirmTitle.textContent =
        pendingDeleteKind === "folder" ? "Delete folder?" : "Delete document?";
    }
    if (confirmMessage) {
      if (permanent) {
        if (pendingDeleteKind === "folder") {
          confirmMessage.textContent =
            'Are you sure you want to delete folder "' +
            (name || "this folder") +
            '" and everything inside it? This cannot be undone.';
        } else {
          confirmMessage.textContent =
            'Are you sure you want to delete "' +
            (name || "this document") +
            '"? This cannot be undone.';
        }
      } else if (pendingDeleteKind === "folder") {
        confirmMessage.textContent =
          'Move folder "' +
          (name || "this folder") +
          '" and everything inside it to Trash?';
      } else {
        confirmMessage.textContent =
          'Move "' + (name || "this document") + '" to Trash?';
      }
    }
    if (confirmOk) {
      confirmOk.textContent = permanent ? "Yes, delete" : "Move to Trash";
    }
    if (confirmBackdrop) confirmBackdrop.hidden = false;
    if (confirmDialog) confirmDialog.hidden = false;
  }

  function confirmDelete() {
    if (!pendingDeleteId || !deleteForm) return;
    const permanent = isTrashPage();
    if (pendingDeleteKind === "folder") {
      deleteForm.action =
        "/folders/" + pendingDeleteId + (permanent ? "/purge" : "/delete");
    } else {
      deleteForm.action =
        "/documents/" + pendingDeleteId + (permanent ? "/purge" : "/delete");
    }
    deleteForm.method = "post";
    // Stay on the same page/folder after delete (e.g. /dashboard?folder=12).
    let nextInput = deleteForm.querySelector('input[name="next"]');
    if (!nextInput) {
      nextInput = document.createElement("input");
      nextInput.type = "hidden";
      nextInput.name = "next";
      deleteForm.appendChild(nextInput);
    }
    nextInput.value = deleteReturnUrl();
    deleteForm.submit();
  }

  function deleteReturnUrl() {
    const pageMode = table ? table.getAttribute("data-page-mode") : "";
    const path = window.location.pathname || "/dashboard";
    if (pageMode === "trash" || path === "/trash") return "/trash";
    if (pageMode === "recent" || path === "/recent") return "/recent";
    if (path === "/favorites") return "/favorites";
    if (path === "/shared") return "/shared";

    const params = new URLSearchParams(window.location.search || "");
    const folder = params.get("folder");
    if (folder && /^\d+$/.test(folder)) {
      return "/dashboard?folder=" + encodeURIComponent(folder);
    }
    return path.indexOf("/dashboard") === 0 ? "/dashboard" : "/dashboard";
  }

  function openFolderDialog() {
    if (folderBackdrop) folderBackdrop.hidden = false;
    if (folderDialog) folderDialog.hidden = false;
    if (folderNameInput) {
      folderNameInput.value = "";
      window.setTimeout(function () {
        folderNameInput.focus();
      }, 0);
    }
  }

  function closeFolderDialog() {
    if (folderBackdrop) folderBackdrop.hidden = true;
    if (folderDialog) folderDialog.hidden = true;
  }

  function renderAuthorAvatar(author) {
    const person = author || {};
    const tone = Number(person.id || 0) % 4;
    if (person.avatar_path && person.id) {
      return (
        '<span class="avatar avatar-sm has-image" title="' +
        escapeHtml(person.username || "") +
        '">' +
        '<img src="/api/users/' +
        encodeURIComponent(person.id) +
        "/avatar?v=" +
        encodeURIComponent(person.avatar_path) +
        '" alt="">' +
        "</span>"
      );
    }
    return (
      '<span class="avatar avatar-sm avatar-tone-' +
      tone +
      '" title="' +
      escapeHtml(person.username || "") +
      '">' +
      escapeHtml(person.initials || "?") +
      "</span>"
    );
  }

  function isMobileCommentsLayout() {
    return window.matchMedia("(max-width: 900px)").matches;
  }

  function setComposeExpanded(expanded) {
    if (!commentForm) return;
    if (!isMobileCommentsLayout()) {
      commentForm.classList.remove("is-collapsed");
      if (commentsAddBtn) {
        commentsAddBtn.setAttribute("aria-expanded", "true");
        commentsAddBtn.innerHTML = '<span aria-hidden="true">+</span> Add Comment';
      }
      return;
    }
    commentForm.classList.toggle("is-collapsed", !expanded);
    if (commentsAddBtn) {
      commentsAddBtn.setAttribute("aria-expanded", expanded ? "true" : "false");
      commentsAddBtn.innerHTML = expanded
        ? "Hide composer"
        : '<span aria-hidden="true">+</span> Add Comment';
    }
  }

  function renderComment(comment) {
    const author = comment.author || {};
    return (
      '<article class="comment-card' +
      (comment.is_mine ? " is-mine" : "") +
      '" data-comment-id="' +
      escapeHtml(String(comment.id || "")) +
      '">' +
      renderAuthorAvatar(author) +
      '<div class="comment-card-main">' +
      '<div class="comment-card-top">' +
      "<strong>" +
      escapeHtml(author.username || "User") +
      "</strong>" +
      (comment.is_owner ? '<span class="owner-badge">Owner</span>' : "") +
      "</div>" +
      '<p class="comment-card-body">' +
      escapeHtml(comment.body || "") +
      "</p>" +
      '<span class="comment-card-time">' +
      escapeHtml(comment.created_label || "") +
      "</span>" +
      "</div>" +
      '<button type="button" class="comment-menu" aria-label="Comment options" tabindex="-1" disabled>' +
      '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><circle cx="12" cy="5" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="12" cy="19" r="1.6"/></svg>' +
      "</button>" +
      "</article>"
    );
  }

  function updateCommentsCount(n) {
    if (commentsCount) commentsCount.textContent = String(n);
    const tabComments = document.getElementById("tab-comments");
    if (tabComments) {
      tabComments.textContent = n > 0 ? "Comments (" + n + ")" : "Comments";
    }
  }

  function stopCommentsPoll() {
    if (commentsPollTimer) {
      window.clearInterval(commentsPollTimer);
      commentsPollTimer = null;
    }
  }

  function startCommentsPoll() {
    stopCommentsPoll();
    commentsPollTimer = window.setInterval(function () {
      if (!currentPreview.id || !panel || panel.hidden) {
        stopCommentsPoll();
        return;
      }
      refreshComments(currentPreview.id, { silent: true });
    }, COMMENTS_POLL_MS);
  }

  function isNearCommentsBottom() {
    if (!commentsThread) return true;
    const remaining =
      commentsThread.scrollHeight -
      commentsThread.scrollTop -
      commentsThread.clientHeight;
    return remaining < 96;
  }

  async function refreshComments(documentId, options) {
    if (!commentsThread || !documentId) return;
    const silent = !!(options && options.silent);

    if (!silent) {
      commentsThread.innerHTML = '<p class="comments-empty">Loading comments…</p>';
    }

    try {
      const res = await fetch("/api/documents/" + documentId + "/comments", {
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      if (!res.ok) {
        if (!silent) {
          commentsThread.innerHTML =
            '<p class="comments-empty">Comments unavailable for this file.</p>';
          updateCommentsCount(0);
        }
        return;
      }
      if (String(currentPreview.id) !== String(documentId)) return;

      const data = await res.json();
      const comments = data.comments || [];
      updateCommentsCount(comments.length);

      if (!silent) {
        if (!comments.length) {
          commentsThread.innerHTML =
            '<p class="comments-empty">No comments yet. Start the conversation.</p>';
          return;
        }
        commentsThread.innerHTML = comments.map(renderComment).join("");
        commentsThread.scrollTop = commentsThread.scrollHeight;
        return;
      }

      // Silent live update: append only new comments, keep scroll when reading older ones.
      if (!comments.length) {
        if (!commentsThread.querySelector(".comment-card")) {
          commentsThread.innerHTML =
            '<p class="comments-empty">No comments yet. Start the conversation.</p>';
        }
        return;
      }

      const existing = {};
      commentsThread.querySelectorAll(".comment-card[data-comment-id]").forEach(function (el) {
        existing[el.getAttribute("data-comment-id")] = true;
      });

      const stickToBottom = isNearCommentsBottom();
      let added = false;
      const empty = commentsThread.querySelector(".comments-empty");

      comments.forEach(function (comment) {
        const id = String(comment.id || "");
        if (!id || existing[id]) return;
        if (empty) commentsThread.innerHTML = "";
        commentsThread.insertAdjacentHTML("beforeend", renderComment(comment));
        existing[id] = true;
        added = true;
      });

      const renderedCount = commentsThread.querySelectorAll(".comment-card").length;
      if (renderedCount !== comments.length) {
        commentsThread.innerHTML = comments.map(renderComment).join("");
        added = true;
      }

      if (added && stickToBottom) {
        commentsThread.scrollTop = commentsThread.scrollHeight;
      }
    } catch (_err) {
      if (!silent) {
        commentsThread.innerHTML =
          '<p class="comments-empty">Could not load comments.</p>';
      }
    }
  }

  async function loadComments(documentId) {
    await refreshComments(documentId, { silent: false });
  }

  async function submitComment(event) {
    event.preventDefault();
    if (!currentPreview.id || !commentInput) return;
    const body = commentInput.value.trim();
    if (!body) return;
    const submitBtn = document.getElementById("comment-submit");
    if (submitBtn) submitBtn.disabled = true;
    try {
      const res = await fetch("/api/documents/" + currentPreview.id + "/comments", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ body: body }),
      });
      const data = await res.json().catch(function () {
        return {};
      });
      if (!res.ok) return;
      commentInput.value = "";
      if (commentsThread && data.comment) {
        const empty = commentsThread.querySelector(".comments-empty");
        if (empty) commentsThread.innerHTML = "";
        const already = data.comment.id
          ? commentsThread.querySelector(
              '.comment-card[data-comment-id="' + String(data.comment.id) + '"]'
            )
          : null;
        if (!already) {
          commentsThread.insertAdjacentHTML("beforeend", renderComment(data.comment));
        }
        commentsThread.scrollTop = commentsThread.scrollHeight;
      } else {
        await refreshComments(currentPreview.id, { silent: true });
      }
      const n = commentsThread
        ? commentsThread.querySelectorAll(".comment-card").length
        : 0;
      updateCommentsCount(n);
      if (isMobileCommentsLayout()) {
        setComposeExpanded(false);
      }
    } catch (_err) {
      // keep silent
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  function focusCommentComposer() {
    const alreadyComments = panel && panel.classList.contains("comments-open");
    const composerOpen =
      commentForm && !commentForm.classList.contains("is-collapsed");

    if (isMobileCommentsLayout() && alreadyComments && composerOpen) {
      setComposeExpanded(false);
      return;
    }

    if (!alreadyComments) {
      setPreviewTab("comments");
    }
    setComposeExpanded(true);
    if (commentInput) {
      window.setTimeout(function () {
        commentInput.focus();
      }, 0);
    }
  }

  function applyComposeFormat(btn) {
    if (!commentInput) return;
    const wrap = btn.getAttribute("data-wrap");
    const prefix = btn.getAttribute("data-prefix");
    const start = commentInput.selectionStart || 0;
    const end = commentInput.selectionEnd || 0;
    const value = commentInput.value;
    const selected = value.slice(start, end);

    let next = value;
    let caret = end;
    if (wrap) {
      const inserted = wrap + (selected || "text") + wrap;
      next = value.slice(0, start) + inserted + value.slice(end);
      caret = start + inserted.length;
    } else if (prefix) {
      const lineStart = value.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
      next = value.slice(0, lineStart) + prefix + value.slice(lineStart);
      caret = end + prefix.length;
    }
    commentInput.value = next;
    commentInput.focus();
    commentInput.setSelectionRange(caret, caret);
  }

  function hideShareSuggest() {
    if (!shareSuggestList) return;
    shareSuggestList.hidden = true;
    shareSuggestList.innerHTML = "";
  }

  function renderShareChips() {
    if (!shareChips) return;
    shareChips.innerHTML = selectedRecipients
      .map(function (user) {
        return (
          '<span class="share-chip" data-user-id="' +
          user.id +
          '">' +
          '<span class="avatar avatar-xs">' +
          escapeHtml(user.initials || "?") +
          "</span>" +
          escapeHtml(user.username) +
          '<button type="button" class="share-chip-remove" data-remove-user="' +
          user.id +
          '" aria-label="Remove">×</button></span>'
        );
      })
      .join("");
  }

  function addRecipient(user) {
    if (!user || !user.id) return;
    if (selectedRecipients.some(function (u) {
      return u.id === user.id;
    })) {
      return;
    }
    selectedRecipients.push(user);
    renderShareChips();
    if (shareUserInput) shareUserInput.value = "";
    hideShareSuggest();
  }

  function removeRecipient(userId) {
    selectedRecipients = selectedRecipients.filter(function (u) {
      return String(u.id) !== String(userId);
    });
    renderShareChips();
  }

  async function loadExistingShares(documentId) {
    if (!shareCurrent || !shareCurrentList) return;
    shareCurrent.hidden = true;
    shareCurrentList.innerHTML = "";
    try {
      const res = await fetch("/api/documents/" + documentId + "/shares", {
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      if (!res.ok) return;
      const data = await res.json();
      const shares = data.shares || [];
      if (!shares.length) return;
      shareCurrent.hidden = false;
      shareCurrentList.innerHTML = shares
        .map(function (share) {
          const r = share.recipient || {};
          return (
            "<li>" +
            '<span class="avatar avatar-xs">' +
            escapeHtml(r.initials || "?") +
            "</span>" +
            "<div><strong>" +
            escapeHtml(r.username || "") +
            "</strong><small>" +
            escapeHtml(r.email || "") +
            '</small></div><button type="button" class="btn btn-ghost btn-small revoke-share-btn" data-revoke-share="' +
            share.id +
            '">Remove</button></li>'
          );
        })
        .join("");
    } catch (_err) {
      // ignore
    }
  }

  function openShareDialog(id, name) {
    shareDocumentId = id;
    selectedRecipients = [];
    renderShareChips();
    if (shareFileName) {
      shareFileName.textContent =
        'Send "' + (name || "this file") + '" to people with accounts.';
    }
    if (shareMessage) shareMessage.value = "";
    if (shareError) {
      shareError.hidden = true;
      shareError.textContent = "";
    }
    if (shareUserInput) shareUserInput.value = "";
    hideShareSuggest();
    loadExistingShares(id);
    if (shareBackdrop) shareBackdrop.hidden = false;
    if (shareDialog) shareDialog.hidden = false;
    if (shareUserInput) {
      window.setTimeout(function () {
        shareUserInput.focus();
      }, 0);
    }
  }

  function closeShareDialog() {
    shareDocumentId = null;
    selectedRecipients = [];
    if (shareBackdrop) shareBackdrop.hidden = true;
    if (shareDialog) shareDialog.hidden = true;
    hideShareSuggest();
  }

  async function searchUsers(query) {
    if (!shareSuggestList) return;
    const q = (query || "").trim();
    if (q.length < 1) {
      hideShareSuggest();
      return;
    }
    try {
      const res = await fetch("/api/users/suggest?q=" + encodeURIComponent(q), {
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      if (!res.ok) {
        hideShareSuggest();
        return;
      }
      const data = await res.json();
      const users = (data.users || []).filter(function (u) {
        return !selectedRecipients.some(function (s) {
          return s.id === u.id;
        });
      });
      if (!users.length) {
        shareSuggestList.hidden = false;
        shareSuggestList.innerHTML =
          '<div class="share-suggest-empty">No matching accounts</div>';
        return;
      }
      shareSuggestList.hidden = false;
      shareSuggestList.innerHTML = users
        .map(function (u, index) {
          return (
            '<button type="button" class="share-suggest-item" data-index="' +
            index +
            '" data-user-id="' +
            u.id +
            '">' +
            '<span class="avatar avatar-sm">' +
            escapeHtml(u.initials || "?") +
            "</span>" +
            "<span><strong>" +
            escapeHtml(u.username) +
            "</strong><small>" +
            escapeHtml(u.email) +
            "</small></span></button>"
          );
        })
        .join("");
      shareSuggestList._users = users;
    } catch (_err) {
      hideShareSuggest();
    }
  }

  async function sendShare() {
    if (!shareDocumentId) return;
    if (!selectedRecipients.length) {
      if (shareError) {
        shareError.hidden = false;
        shareError.textContent = "Add at least one person from the account search.";
      }
      return;
    }
    if (shareSend) shareSend.disabled = true;
    if (shareError) shareError.hidden = true;
    try {
      const res = await fetch("/api/documents/" + shareDocumentId + "/share", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          user_ids: selectedRecipients.map(function (u) {
            return u.id;
          }),
          message: shareMessage ? shareMessage.value : "",
        }),
      });
      const data = await res.json().catch(function () {
        return {};
      });
      if (!res.ok) {
        if (shareError) {
          shareError.hidden = false;
          shareError.textContent = data.detail || "Could not share file.";
        }
        return;
      }
      closeShareDialog();
    } catch (_err) {
      if (shareError) {
        shareError.hidden = false;
        shareError.textContent = "Could not share file.";
      }
    } finally {
      if (shareSend) shareSend.disabled = false;
    }
  }

  async function openPreview(id, name, kind, sizeLabel, canEdit) {
    if (!panel || !backdrop || !bodyEl) return;

    currentPreview = {
      id: id,
      name: name,
      kind: kind,
      sizeLabel: sizeLabel || "",
      canEdit: !!canEdit,
    };
    window.__currentPreview = currentPreview;
    titleEl.textContent = name || "Preview";
    metaEl.textContent =
      kindDisplayLabel(kind) +
      (sizeLabel ? " · " + sizeLabel : "");
    downloadEl.href = "/documents/" + id + "/download";
    if (window.DocEdit) {
      window.DocEdit.updateButton({ canEdit: !!canEdit, kind: kind });
    }
    if (scanBtn) {
      scanBtn.hidden = kind === "video";
      scanBtn.disabled = kind === "video";
      scanBtn.textContent = "Scan";
    }
    setPreviewTab("preview");
    viewingVersionId = null;
    bodyEl.innerHTML = '<p class="muted">Loading preview…</p>';
    loadComments(id);
    startCommentsPoll();
    loadPreviewHistory(id);
    // Track owned-document opens for Recent tab.
    fetch("/api/documents/" + id + "/open", {
      method: "POST",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    }).catch(function () {});

    panel.hidden = false;
    backdrop.hidden = false;
    panel.setAttribute("aria-hidden", "false");
    document.body.classList.add("preview-open");

    await loadPreviewBody();
  }

  function previewFileQuery() {
    const parts = ["t=" + Date.now()];
    if (viewingVersionId) parts.push("version_id=" + encodeURIComponent(viewingVersionId));
    return "?" + parts.join("&");
  }

  async function loadPreviewBody() {
    if (!bodyEl || !currentPreview.id) return;
    const id = currentPreview.id;
    const kind = currentPreview.kind;
    const name = currentPreview.name;
    const q = previewFileQuery();

    if (kind === "image") {
      bodyEl.innerHTML =
        '<div class="preview-media" id="scan-stage">' +
        '<div class="scan-image-wrap">' +
        '<img id="scan-base-image" src="/documents/' +
        id +
        "/view" +
        q +
        '" alt="' +
        (name || "Image").replace(/"/g, "&quot;") +
        '">' +
        '<div class="scan-overlay" id="scan-overlay"></div>' +
        "</div></div>" +
        '<div class="scan-results" id="scan-results" hidden></div>';
      return;
    }

    if (kind === "pdf") {
      bodyEl.innerHTML =
        '<iframe class="preview-frame" id="pdf-frame" src="/documents/' +
        id +
        "/view" +
        q +
        '" title="PDF preview"></iframe>' +
        '<div class="scan-results" id="scan-results" hidden></div>';
      return;
    }

    if (kind === "video") {
      if (scanBtn) scanBtn.hidden = true;
      bodyEl.innerHTML =
        '<div class="preview-media preview-video-wrap">' +
        '<video class="preview-video" controls preload="metadata" src="/documents/' +
        id +
        "/view" +
        q +
        '">Your browser cannot play this video. Use Download.</video>' +
        "</div>";
      return;
    }

    if (kind === "docx" || kind === "xlsx" || kind === "pptx" || kind === "txt") {
      try {
        bodyEl.innerHTML =
          '<p class="muted">' +
          (kind === "docx"
            ? "Loading Word preview…"
            : kind === "xlsx"
              ? "Loading spreadsheet preview…"
              : kind === "pptx"
                ? "Loading PowerPoint preview…"
                : "Loading preview…") +
          "</p>";
        const ctrl = new AbortController();
        const waitMs = kind === "docx" || kind === "pptx" ? 25000 : 8000;
        const timer = setTimeout(function () {
          ctrl.abort();
        }, waitMs);
        const res = await fetch("/documents/" + id + "/preview-html" + q, {
          credentials: "same-origin",
          cache: "no-store",
          signal: ctrl.signal,
        });
        clearTimeout(timer);
        const html = await res.text();
        if (!res.ok) {
          bodyEl.innerHTML = "<p class='alert alert-error'>Could not preview this file.</p>";
          return;
        }
        bodyEl.innerHTML =
          '<div class="preview-docx" id="office-preview">' +
          html +
          "</div>" +
          '<div class="scan-results" id="scan-results" hidden></div>';
      } catch (_e) {
        bodyEl.innerHTML = "<p class='alert alert-error'>Could not preview this file.</p>";
      }
      return;
    }

    if (scanBtn) scanBtn.hidden = true;
    bodyEl.innerHTML =
      "<p class='muted'>No in-app preview for this file type. Use Download.</p>";
  }

  function renderPreviewHistory(data) {
    if (!historyListEl) return;
    const current = data.current || {};
    const versions = data.versions || [];
    const docId = data.document_id || (currentPreview && currentPreview.id);
    let html = "";
    const currentActive = !viewingVersionId;
    const currentHref = "/documents/" + encodeURIComponent(docId) + "/download";
    html +=
      '<article class="preview-history-item' +
      (currentActive ? " is-active" : "") +
      '" data-history-current="1">' +
      '<div class="preview-history-meta">' +
      "<strong>" +
      escapeHtml(current.filename || "Current file") +
      "</strong><small>" +
      escapeHtml(current.label || "Current") +
      " · " +
      escapeHtml(current.size_label || "") +
      "</small></div>" +
      '<a class="btn btn-ghost btn-small preview-history-download" href="' +
      currentHref +
      '" download="' +
      escapeHtml(current.filename || "document") +
      '">Download</a>' +
      "</article>";
    versions.forEach(function (v) {
      const active = String(viewingVersionId) === String(v.id);
      const href =
        "/api/documents/" +
        encodeURIComponent(docId) +
        "/versions/" +
        encodeURIComponent(v.id) +
        "/download";
      html +=
        '<article class="preview-history-item' +
        (active ? " is-active" : "") +
        '" data-version-id="' +
        encodeURIComponent(v.id) +
        '"><div class="preview-history-meta"><strong>' +
        escapeHtml(v.filename || v.label || "Version") +
        "</strong><small>" +
        escapeHtml(v.label || "") +
        " · " +
        escapeHtml(v.created_label || "") +
        " · " +
        escapeHtml(v.size_label || "") +
        "</small></div>" +
        '<a class="btn btn-ghost btn-small preview-history-download" href="' +
        href +
        '" download="' +
        escapeHtml(v.filename || "version") +
        '">Download</a></article>';
    });
    if (!versions.length) {
      html += '<p class="muted">No previous versions yet. Edit to create Editedv1.</p>';
    }
    historyListEl.innerHTML = html;
  }

  async function loadPreviewHistory(documentId) {
    if (!historyListEl || !documentId) return;
    historyListEl.innerHTML = '<p class="muted">Loading history…</p>';
    try {
      const res = await fetch("/api/documents/" + documentId + "/versions", {
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      if (!res.ok) throw new Error("history");
      const data = await res.json();
      renderPreviewHistory(data);
    } catch (_e) {
      historyListEl.innerHTML = '<p class="muted">Could not load history.</p>';
    }
  }

  if (historyListEl) {
    historyListEl.addEventListener("click", function (event) {
      if (event.target.closest(".preview-history-download")) return;
      const item = event.target.closest(".preview-history-item");
      if (!item || !currentPreview.id) return;
      const vid = item.getAttribute("data-version-id");
      viewingVersionId = vid || null;
      historyListEl.querySelectorAll(".preview-history-item").forEach(function (el) {
        el.classList.toggle("is-active", el === item);
      });
      if (downloadEl) {
        downloadEl.href = vid
          ? "/api/documents/" +
            currentPreview.id +
            "/versions/" +
            vid +
            "/download"
          : "/documents/" + currentPreview.id + "/download";
      }
      loadPreviewBody();
    });
  }

  window.DocPreview = {
    reloadHistory: function () {
      if (currentPreview.id) loadPreviewHistory(currentPreview.id);
    },
    reloadBody: function () {
      viewingVersionId = null;
      if (downloadEl && currentPreview.id) {
        downloadEl.href = "/documents/" + currentPreview.id + "/download";
      }
      loadPreviewBody();
      if (currentPreview.id) loadPreviewHistory(currentPreview.id);
    },
    onAutosaved: function (payload) {
      const doc = (payload && payload.document) || {};
      if (doc.name) {
        currentPreview.name = doc.name;
        if (titleEl) titleEl.textContent = doc.name;
      }
      if (doc.size_label) {
        currentPreview.sizeLabel = doc.size_label;
        if (metaEl) {
          metaEl.textContent =
            kindDisplayLabel(currentPreview.kind) + " · " + doc.size_label;
        }
      }
      if (autosaveStatusEl) {
        autosaveStatusEl.hidden = false;
        autosaveStatusEl.textContent =
          "Auto-saved " + (doc.name || "file") + " · history updated";
      }
      if (payload && payload.history) renderPreviewHistory(payload.history);
      if (!viewingVersionId) loadPreviewBody();
    },
    setAutosaveStatus: function (text) {
      if (!autosaveStatusEl) return;
      if (!text) {
        autosaveStatusEl.hidden = true;
        autosaveStatusEl.textContent = "";
        return;
      }
      autosaveStatusEl.hidden = false;
      autosaveStatusEl.textContent = text;
    },
  };

  function escapeHtml(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderFindingsList(findings, summary) {
    const box = document.getElementById("scan-results");
    if (!box) return;
    if (!findings.length) {
      box.hidden = false;
      box.innerHTML =
        '<div class="alert alert-success">Scan complete. No signature/expiration risks found by the rule checker.</div>';
      return;
    }

    const items = findings
      .map(function (f) {
        return (
          '<li class="scan-finding severity-' +
          escapeHtml(f.severity) +
          '">' +
          "<strong>" +
          escapeHtml(f.type.replace(/_/g, " ")) +
          "</strong>" +
          "<span>" +
          escapeHtml(f.message) +
          "</span>" +
          (f.page ? "<small>Page " + f.page + "</small>" : "") +
          "</li>"
        );
      })
      .join("");

    box.hidden = false;
    box.innerHTML =
      '<div class="scan-results-header">' +
      "<strong>Scan results</strong>" +
      "<span>" +
      summary.total +
      " finding(s) · " +
      summary.high +
      " high</span>" +
      "</div>" +
      '<ul class="scan-finding-list">' +
      items +
      "</ul>";
  }

  async function runScan() {
    if (!currentPreview.id || !scanBtn) return;
    scanBtn.disabled = true;
    scanBtn.textContent = "Scanning…";

    try {
      const res = await fetch("/documents/" + currentPreview.id + "/scan", {
        method: "POST",
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      const data = await res.json().catch(function () {
        return {};
      });
      if (!res.ok) {
        const err = data.detail || "Scan failed.";
        const box = document.getElementById("scan-results");
        if (box) {
          box.hidden = false;
          box.innerHTML = '<div class="alert alert-error">' + escapeHtml(err) + "</div>";
        }
        return;
      }

      const findings = data.findings || [];
      const summary = data.summary || { total: 0, high: 0, medium: 0, low: 0 };

      if (data.overlay_mode === "image" || data.overlay_mode === "pdf") {
        // Replace preview with scan-aligned page image(s) + red letter traces + findings.
        const pages = data.pages && data.pages.length ? data.pages : [{ page: 1, width: 1, height: 1 }];
        const htmlPages = pages
          .map(function (pageMeta) {
            const page = pageMeta.page || 1;
            return (
              '<div class="scan-page-block" data-page="' +
              page +
              '">' +
              "<h4>Page " +
              page +
              ' <span class="scan-trace-hint">· red = traced text</span></h4>' +
              '<div class="scan-image-wrap">' +
              '<img class="scan-base-image" src="/documents/' +
              currentPreview.id +
              "/scan-page/" +
              page +
              "?t=" +
              Date.now() +
              '" alt="Scan page ' +
              page +
              '" data-page="' +
              page +
              '" data-width="' +
              (pageMeta.width || 1) +
              '" data-height="' +
              (pageMeta.height || 1) +
              '">' +
              '<div class="scan-overlay"></div>' +
              "</div></div>"
            );
          })
          .join("");

        bodyEl.innerHTML =
          '<div class="preview-media" id="scan-stage">' +
          htmlPages +
          "</div>" +
          '<div class="scan-results" id="scan-results" hidden></div>';

        const pagesByNum = {};
        pages.forEach(function (p) {
          pagesByNum[String(p.page || 1)] = p;
        });

        bodyEl.querySelectorAll(".scan-base-image").forEach(function (img) {
          const wrap = img.parentElement;
          const overlay = wrap.querySelector(".scan-overlay");
          const pageNum = String(img.getAttribute("data-page") || "1");
          const pageMeta = pagesByNum[pageNum] || {};
          const width = Number(img.getAttribute("data-width") || pageMeta.width || 1);
          const height = Number(img.getAttribute("data-height") || pageMeta.height || 1);
          const pageFindings = findings.filter(function (f) {
            return Number(f.page || 1) === Number(pageNum);
          });
          const pageTraces = pageMeta.traces || pageMeta.blocks || [];

          function paint() {
            const rect = img.getBoundingClientRect();
            const scaleX = rect.width / width;
            const scaleY = rect.height / height;
            overlay.innerHTML = "";
            overlay.style.width = rect.width + "px";
            overlay.style.height = rect.height + "px";

            // 1) Trace detected text lines in red (fast)
            const frag = document.createDocumentFragment();
            pageTraces.forEach(function (t) {
              if (!t.bbox || t.bbox.length < 4) return;
              const x0 = t.bbox[0];
              const y0 = t.bbox[1];
              const x1 = t.bbox[2];
              const y1 = t.bbox[3];
              const box = document.createElement("div");
              const level = t.level || "line";
              box.className =
                "ocr-trace-box" + (level === "letter" ? " is-letter" : " is-line");
              box.style.left = x0 * scaleX + "px";
              box.style.top = y0 * scaleY + "px";
              box.style.width = Math.max(2, (x1 - x0) * scaleX) + "px";
              box.style.height = Math.max(4, (y1 - y0) * scaleY) + "px";
              if (t.text) box.title = String(t.text);
              frag.appendChild(box);
            });

            // 2) Findings on top (severity colors)
            pageFindings.forEach(function (f) {
              if (!f.bbox || f.bbox.length < 4) return;
              const x0 = f.bbox[0];
              const y0 = f.bbox[1];
              const x1 = f.bbox[2];
              const y1 = f.bbox[3];
              const box = document.createElement("div");
              box.className = "scan-box severity-" + (f.severity || "medium");
              box.style.left = x0 * scaleX + "px";
              box.style.top = y0 * scaleY + "px";
              box.style.width = Math.max(8, (x1 - x0) * scaleX) + "px";
              box.style.height = Math.max(8, (y1 - y0) * scaleY) + "px";
              box.title = f.message || f.type;
              const label = document.createElement("span");
              label.className = "scan-box-label";
              label.textContent = (f.type || "issue").replace(/_/g, " ");
              box.appendChild(label);
              frag.appendChild(box);
            });
            overlay.appendChild(frag);
          }

          if (img.complete) paint();
          else img.onload = paint;
          window.addEventListener("resize", paint);
        });
      } else if (data.overlay_mode === "text") {
        // Highlight matching text inside office HTML / Excel grid / TXT preview.
        const preview = document.getElementById("office-preview");
        if (preview) {
          preview.querySelectorAll("mark.scan-text-hit").forEach(function (el) {
            const parent = el.parentNode;
            if (!parent) return;
            parent.replaceChild(document.createTextNode(el.textContent || ""), el);
            parent.normalize();
          });
          preview.querySelectorAll(".scan-text-hit").forEach(function (el) {
            el.classList.remove("scan-text-hit", "scan-blank-signature");
          });

          const needles = [];
          findings.forEach(function (f) {
            const t = (f.text || "").trim();
            if (t && t.length <= 120) needles.push(t);
            const msg = f.message || "";
            const preferred = msg.match(/:\s*"([^"]{1,80})"|:\s*'([^']{1,80})'/);
            if (preferred) {
              const inner = (preferred[1] || preferred[2] || "").trim();
              if (inner) needles.push(inner);
            }
            const ft = String(f.type || "");
            if (ft.indexOf("signature") >= 0 || ft === "unsigned") {
              needles.push("signature", "sign here", "unsigned", "lacking", "printed signature");
            }
            if (ft.indexOf("logo") >= 0 || ft === "fake_logo") {
              needles.push("logo", "fake logo");
            }
            if (ft.indexOf("qr") >= 0) {
              needles.push("QR", "QR code");
            }
            if (ft === "unofficial_document" || ft === "photocopy_not_original" || ft === "forged_document") {
              needles.push("unofficial", "specimen", "void", "photocopy", "xerox", "not official", "sample");
            }
          });
          const uniqueNeedles = [];
          const seenN = {};
          needles.forEach(function (n) {
            const key = String(n).trim();
            if (key.length < 3) return;
            const lk = key.toLowerCase();
            if (seenN[lk]) return;
            seenN[lk] = true;
            uniqueNeedles.push(key);
          });
          uniqueNeedles.sort(function (a, b) {
            return b.length - a.length;
          });

          function escapeReg(s) {
            return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          }

          if (uniqueNeedles.length) {
            const pattern = new RegExp(
              uniqueNeedles.map(escapeReg).join("|"),
              "gi"
            );
            const walker = document.createTreeWalker(
              preview,
              NodeFilter.SHOW_TEXT,
              {
                acceptNode: function (node) {
                  const parent = node.parentElement;
                  if (!parent) return NodeFilter.FILTER_REJECT;
                  const tag = parent.tagName;
                  if (tag === "SCRIPT" || tag === "STYLE" || tag === "TEXTAREA") {
                    return NodeFilter.FILTER_REJECT;
                  }
                  if (parent.closest("iframe, .xlsx-colh, .xlsx-rowh, .xlsx-corner")) {
                    return NodeFilter.FILTER_REJECT;
                  }
                  if (!node.nodeValue || !node.nodeValue.trim()) {
                    return NodeFilter.FILTER_REJECT;
                  }
                  return NodeFilter.FILTER_ACCEPT;
                },
              }
            );
            const textNodes = [];
            while (walker.nextNode()) textNodes.push(walker.currentNode);

            let firstHit = null;
            textNodes.forEach(function (node) {
              const text = node.nodeValue || "";
              pattern.lastIndex = 0;
              if (!pattern.test(text)) return;
              pattern.lastIndex = 0;
              const frag = document.createDocumentFragment();
              let last = 0;
              let match;
              while ((match = pattern.exec(text))) {
                if (match.index > last) {
                  frag.appendChild(document.createTextNode(text.slice(last, match.index)));
                }
                const mark = document.createElement("mark");
                mark.className = "scan-text-hit";
                const hitText = match[0];
                const low = hitText.toLowerCase();
                const isBlankSig = findings.some(function (f) {
                  const ft = String(f.type || "");
                  return (
                    (ft === "missing_signature" || ft === "blank_signature_line") &&
                    (low.indexOf("sign") >= 0 || low.indexOf("lack") >= 0 || low === "unsigned")
                  );
                });
                if (isBlankSig) mark.classList.add("scan-blank-signature");
                mark.textContent = hitText;
                frag.appendChild(mark);
                if (!firstHit) firstHit = mark;
                last = match.index + hitText.length;
                if (match.index === pattern.lastIndex) pattern.lastIndex += 1;
              }
              if (last < text.length) {
                frag.appendChild(document.createTextNode(text.slice(last)));
              }
              if (node.parentNode) node.parentNode.replaceChild(frag, node);
            });

            if (firstHit && firstHit.scrollIntoView) {
              firstHit.scrollIntoView({ block: "center", behavior: "smooth" });
            }
          }
        }
      }

      renderFindingsList(findings, summary);
    } catch (_err) {
      const box = document.getElementById("scan-results");
      if (box) {
        box.hidden = false;
        box.innerHTML = '<div class="alert alert-error">Scan failed. Please try again.</div>';
      }
    } finally {
      scanBtn.disabled = false;
      scanBtn.textContent = "Scan again";
    }
  }

  function starSvg(filled) {
    return (
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="' +
      (filled ? "currentColor" : "none") +
      '" stroke="currentColor" stroke-width="2"><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.8 6.4 20.2l1.1-6.2L3 9.6l6.2-.9L12 3Z"/></svg>'
    );
  }

  function setStarButton(btn, isFavorite) {
    btn.classList.toggle("is-favorite", isFavorite);
    btn.innerHTML = starSvg(isFavorite);
    btn.title = isFavorite ? "Remove from favorites" : "Add to favorites";
    btn.setAttribute("aria-label", btn.title);
    const row = btn.closest("tr");
    if (row) row.setAttribute("data-favorite", isFavorite ? "1" : "0");
  }

  async function toggleFavorite(btn) {
    const id = btn.getAttribute("data-favorite-id");
    if (!id) return;
    btn.disabled = true;
    try {
      const res = await fetch("/documents/" + id + "/favorite", {
        method: "POST",
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      if (!res.ok) return;
      const data = await res.json();
      const isFavorite = !!data.is_favorite;

      document
        .querySelectorAll('.star-btn[data-favorite-id="' + id + '"]')
        .forEach(function (star) {
          setStarButton(star, isFavorite);
        });

      document
        .querySelectorAll(
          'tr[data-doc-id="' + id + '"], .file-card[data-doc-id="' + id + '"]'
        )
        .forEach(function (el) {
          el.setAttribute("data-favorite", isFavorite ? "1" : "0");
        });

      const filesView = document.querySelector(".files-view");
      const pageMode = table
        ? table.getAttribute("data-page-mode")
        : filesView
          ? filesView.getAttribute("data-page-mode")
          : "";
      if (pageMode === "favorites" && !isFavorite) {
        document
          .querySelectorAll(
            'tr[data-doc-id="' + id + '"], .file-card[data-doc-id="' + id + '"]'
          )
          .forEach(function (el) {
            el.remove();
          });
        const remaining = document.querySelectorAll(
          "#doc-table tbody tr, .files-grid .file-card"
        ).length;
        if (!remaining) {
          window.location.reload();
        }
      }
    } catch (_err) {
      // Keep silent; user can retry.
    } finally {
      btn.disabled = false;
    }
  }

  document.addEventListener("click", function (event) {
    const inFiles =
      event.target.closest(".files-view") ||
      event.target.closest(".doc-table") ||
      event.target.closest(".file-card");
    if (!inFiles) return;

    const starBtn = event.target.closest(".star-btn");
    if (starBtn && !starBtn.classList.contains("is-disabled")) {
      event.preventDefault();
      toggleFavorite(starBtn);
      return;
    }

    const shareBtn = event.target.closest(".share-doc-btn");
    if (shareBtn) {
      // Handled by share.js (capture + DocShare).
      return;
    }

    // Let download / plain links in the actions column work normally.
    if (event.target.closest(".row-actions a[href], .file-card-menu-panel a[href]")) {
      return;
    }

    const restoreBtn = event.target.closest(".restore-btn");
    if (restoreBtn && !restoreBtn.disabled) {
      event.preventDefault();
      const folderId = restoreBtn.getAttribute("data-restore-folder-id");
      const docId = restoreBtn.getAttribute("data-restore-id");
      if (folderId) {
        restoreItem(folderId, "folder");
      } else if (docId) {
        restoreItem(docId, "document");
      }
      return;
    }

    const deleteBtn = event.target.closest(".delete-doc-btn");
    if (deleteBtn && !deleteBtn.disabled) {
      event.preventDefault();
      openConfirm(
        deleteBtn.getAttribute("data-delete-id"),
        deleteBtn.getAttribute("data-delete-name"),
        "document"
      );
      return;
    }

    const deleteFolderBtn = event.target.closest(".delete-folder-btn");
    if (deleteFolderBtn) {
      event.preventDefault();
      openConfirm(
        deleteFolderBtn.getAttribute("data-delete-folder-id"),
        deleteFolderBtn.getAttribute("data-delete-folder-name"),
        "folder"
      );
      return;
    }

    if (event.target.closest(".file-card-menu-btn") || event.target.closest(".file-card-menu-panel")) {
      return;
    }

    const btn = event.target.closest("[data-preview-id]");
    if (!btn) return;
    event.preventDefault();
    const canEdit = btn.getAttribute("data-can-edit") !== "0";
    openPreview(
      btn.getAttribute("data-preview-id"),
      btn.getAttribute("data-preview-name"),
      btn.getAttribute("data-preview-kind"),
      btn.getAttribute("data-preview-size") || "",
      canEdit
    );
  });

  if (closeBtn) closeBtn.addEventListener("click", closePreview);
  if (backdrop) backdrop.addEventListener("click", closePreview);
  if (confirmCancel) confirmCancel.addEventListener("click", closeConfirm);
  if (confirmBackdrop) confirmBackdrop.addEventListener("click", closeConfirm);
  if (confirmOk) confirmOk.addEventListener("click", confirmDelete);
  if (scanBtn) scanBtn.addEventListener("click", runScan);
  if (createFolderBtn) createFolderBtn.addEventListener("click", openFolderDialog);
  if (folderCancel) folderCancel.addEventListener("click", closeFolderDialog);
  if (folderBackdrop) folderBackdrop.addEventListener("click", closeFolderDialog);
  if (commentForm) commentForm.addEventListener("submit", submitComment);
  if (commentsAddBtn) commentsAddBtn.addEventListener("click", focusCommentComposer);
  const commentComposeHide = document.getElementById("comment-compose-hide");
  if (commentComposeHide) {
    commentComposeHide.addEventListener("click", function () {
      setComposeExpanded(false);
    });
  }

  // Desktop keeps composer visible; mobile starts collapsed.
  setComposeExpanded(!isMobileCommentsLayout());

  previewTabs.forEach(function (tab) {
    tab.addEventListener("click", function () {
      setPreviewTab(tab.getAttribute("data-preview-tab"));
      if (tab.getAttribute("data-preview-tab") === "comments" && commentInput) {
        // keep composer ready without stealing focus every switch
      }
    });
  });

  document.querySelectorAll(".compose-tool").forEach(function (btn) {
    btn.addEventListener("click", function () {
      applyComposeFormat(btn);
    });
  });

  document.addEventListener("keydown", function (event) {
    if (event.key !== "Escape") return;
    if (folderDialog && !folderDialog.hidden) {
      closeFolderDialog();
      return;
    }
    if (confirmDialog && !confirmDialog.hidden) {
      closeConfirm();
      return;
    }
    if (shareDialog && !shareDialog.hidden) {
      return;
    }
    closePreview();
  });

  if (activeRows().length) {
    window.setTimeout(pollStatuses, POLL_MS);
  }
})();
