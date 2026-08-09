(function () {
  "use strict";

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

  let shareDocumentId = null;
  let selectedRecipients = [];
  let suggestTimer = null;
  let ignoreBackdropUntil = 0;

  function escapeHtml(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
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
          '" aria-label="Remove">&times;</button></span>'
        );
      })
      .join("");
  }

  function addRecipient(user) {
    if (!user || !user.id) return;
    if (
      selectedRecipients.some(function (u) {
        return Number(u.id) === Number(user.id);
      })
    ) {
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
    if (!id) return;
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

    // Avoid the same click "falling through" onto the newly shown backdrop.
    ignoreBackdropUntil = Date.now() + 400;
    if (shareBackdrop) {
      shareBackdrop.style.pointerEvents = "none";
      shareBackdrop.hidden = false;
      window.setTimeout(function () {
        if (shareBackdrop) shareBackdrop.style.pointerEvents = "";
      }, 400);
    }
    if (shareDialog) shareDialog.hidden = false;
    document.body.classList.add("share-open");
    if (shareUserInput) {
      window.setTimeout(function () {
        shareUserInput.focus();
      }, 20);
    }
  }

  function closeShareDialog() {
    shareDocumentId = null;
    selectedRecipients = [];
    if (shareBackdrop) {
      shareBackdrop.hidden = true;
      shareBackdrop.style.pointerEvents = "";
    }
    if (shareDialog) shareDialog.hidden = true;
    document.body.classList.remove("share-open");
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
          return Number(s.id) === Number(u.id);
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
        shareError.textContent =
          "Add at least one person from the account search.";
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
            return Number(u.id);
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
          shareError.textContent =
            typeof data.detail === "string"
              ? data.detail
              : "Could not share file.";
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

  function openFromButton(event, button) {
    if (event) {
      event.preventDefault();
      event.stopPropagation();
    }
    const btn = button || (event && event.currentTarget);
    if (!btn) return false;
    openShareDialog(
      btn.getAttribute("data-share-id"),
      btn.getAttribute("data-share-name")
    );
    return false;
  }

  // Document-level delegation — works even if table handlers are broken.
  document.addEventListener(
    "click",
    function (event) {
      const btn = event.target.closest(".share-doc-btn");
      if (!btn) return;
      openFromButton(event, btn);
    },
    true
  );

  if (shareCancel) shareCancel.addEventListener("click", closeShareDialog);
  if (shareBackdrop) {
    shareBackdrop.addEventListener("click", function () {
      if (Date.now() < ignoreBackdropUntil) return;
      closeShareDialog();
    });
  }
  if (shareSend) shareSend.addEventListener("click", sendShare);

  if (shareUserInput) {
    shareUserInput.addEventListener("input", function () {
      window.clearTimeout(suggestTimer);
      suggestTimer = window.setTimeout(function () {
        searchUsers(shareUserInput.value);
      }, 180);
    });
  }

  if (shareSuggestList) {
    shareSuggestList.addEventListener("click", function (event) {
      const item = event.target.closest(".share-suggest-item");
      if (!item) return;
      const users = shareSuggestList._users || [];
      const index = Number(item.getAttribute("data-index"));
      if (!Number.isNaN(index) && users[index]) {
        addRecipient(users[index]);
      }
    });
  }

  if (shareChips) {
    shareChips.addEventListener("click", function (event) {
      const removeBtn = event.target.closest("[data-remove-user]");
      if (!removeBtn) return;
      removeRecipient(removeBtn.getAttribute("data-remove-user"));
    });
  }

  if (shareCurrentList) {
    shareCurrentList.addEventListener("click", async function (event) {
      const btn = event.target.closest("[data-revoke-share]");
      if (!btn) return;
      const shareId = btn.getAttribute("data-revoke-share");
      try {
        const res = await fetch("/api/shares/" + shareId, {
          method: "DELETE",
          credentials: "same-origin",
          headers: { Accept: "application/json" },
        });
        if (res.ok && shareDocumentId) {
          loadExistingShares(shareDocumentId);
        }
      } catch (_err) {
        // ignore
      }
    });
  }

  document.addEventListener("keydown", function (event) {
    if (event.key !== "Escape") return;
    if (shareDialog && !shareDialog.hidden) {
      closeShareDialog();
    }
  });

  window.DocShare = {
    open: openShareDialog,
    openFromButton: openFromButton,
    close: closeShareDialog,
  };
})();
