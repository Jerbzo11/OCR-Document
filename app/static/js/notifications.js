(function () {
  "use strict";

  const wrap = document.getElementById("notif-wrap");
  const btn = document.getElementById("notif-btn");
  const mobileBtn = document.getElementById("notif-btn-mobile");
  const dot = document.getElementById("notif-dot");
  const mobileDot = document.getElementById("notif-dot-mobile");
  const dropdown = document.getElementById("notif-dropdown");
  const list = document.getElementById("notif-list");

  if (!btn || !dropdown || !list) return;

  const POLL_MS = 4000;
  let open = false;
  let pollTimer = null;
  let lastUnread = null;

  function escapeHtml(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderAuthorAvatar(person, tone) {
    const author = person || {};
    if (author.avatar_path && author.id) {
      return (
        '<span class="avatar avatar-sm has-image">' +
        '<img src="/api/users/' +
        encodeURIComponent(author.id) +
        "/avatar?v=" +
        encodeURIComponent(author.avatar_path) +
        '" alt="">' +
        "</span>"
      );
    }
    return (
      '<div class="avatar avatar-sm avatar-tone-' +
      (Number(tone || 0) % 4) +
      '">' +
      escapeHtml(author.initials || "?") +
      "</div>"
    );
  }

  function setDot(count) {
    const show = Number(count) > 0;
    if (dot) {
      dot.hidden = !show;
      btn.classList.toggle("has-unread", show);
    }
    if (mobileDot) mobileDot.hidden = !show;
    if (mobileBtn) mobileBtn.classList.toggle("has-unread", show);
    lastUnread = Number(count) || 0;
  }

  function renderEmpty(message) {
    list.innerHTML =
      '<p class="notif-empty">' + escapeHtml(message || "No new shares yet.") + "</p>";
  }

  function renderNotifications(items) {
    if (!items || !items.length) {
      renderEmpty("No new shares yet.");
      return;
    }
    list.innerHTML = items
      .map(function (item) {
        const person = item.shared_by || {};
        const tone = Number(item.avatar_tone || 0) % 4;
        return (
          '<a class="notif-item" href="/shared" role="menuitem">' +
          renderAuthorAvatar(person, tone) +
          '<div class="notif-item-body">' +
          "<strong>" +
          escapeHtml(person.username || "Someone") +
          "</strong>" +
          "<span>shared &ldquo;" +
          escapeHtml(item.filename || "a file") +
          "&rdquo; with you</span>" +
          "<small>" +
          escapeHtml(item.time_label || "") +
          "</small>" +
          "</div></a>"
        );
      })
      .join("");
  }

  async function fetchNotifications(unreadOnly) {
    const res = await fetch(
      "/api/notifications?unread_only=" + (unreadOnly ? "true" : "false"),
      {
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      }
    );
    if (!res.ok) throw new Error("Failed to load notifications");
    return res.json();
  }

  async function refreshDot() {
    try {
      const data = await fetchNotifications(true);
      const count = data.unread_count || 0;
      setDot(count);

      // If dropdown is open and new unread arrives, refresh the list too.
      if (open && count > 0) {
        renderNotifications(data.notifications || []);
      }
    } catch (_err) {
      // keep silent
    }
  }

  async function markRead() {
    try {
      const res = await fetch("/api/notifications/read", {
        method: "POST",
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      if (!res.ok) return;
      setDot(0);
    } catch (_err) {
      // keep silent
    }
  }

  function closeDropdown() {
    open = false;
    dropdown.hidden = true;
    btn.setAttribute("aria-expanded", "false");
    if (mobileBtn) mobileBtn.setAttribute("aria-expanded", "false");
  }

  async function openDropdown(anchorBtn) {
    open = true;
    dropdown.hidden = false;
    btn.setAttribute("aria-expanded", "true");
    if (mobileBtn) mobileBtn.setAttribute("aria-expanded", "true");
    list.innerHTML = '<p class="notif-empty">Loading…</p>';

    try {
      const data = await fetchNotifications(true);
      renderNotifications(data.notifications || []);
      await markRead();
    } catch (_err) {
      renderEmpty("Could not load notifications.");
    }
  }

  function onBellClick(event) {
    event.preventDefault();
    event.stopPropagation();
    if (open) {
      closeDropdown();
      return;
    }
    openDropdown(event.currentTarget);
  }

  function startPolling() {
    if (pollTimer) return;
    pollTimer = window.setInterval(function () {
      if (document.hidden) return;
      refreshDot();
    }, POLL_MS);
  }

  function stopPolling() {
    if (!pollTimer) return;
    window.clearInterval(pollTimer);
    pollTimer = null;
  }

  btn.addEventListener("click", onBellClick);
  if (mobileBtn) mobileBtn.addEventListener("click", onBellClick);

  document.addEventListener("click", function (event) {
    if (!open) return;
    if (dropdown.contains(event.target)) return;
    if (btn.contains(event.target)) return;
    if (mobileBtn && mobileBtn.contains(event.target)) return;
    closeDropdown();
  });

  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape" && open) {
      closeDropdown();
    }
  });

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) {
      stopPolling();
      return;
    }
    refreshDot();
    startPolling();
  });

  window.addEventListener("focus", function () {
    refreshDot();
  });

  refreshDot();
  startPolling();
})();
