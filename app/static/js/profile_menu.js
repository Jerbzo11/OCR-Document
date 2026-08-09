(function () {
  "use strict";

  const menus = Array.prototype.slice.call(
    document.querySelectorAll("[data-profile-menu]")
  );
  if (!menus.length) return;

  function getFileInput() {
    return document.getElementById("profile-avatar-input");
  }

  function closeAll(except) {
    menus.forEach(function (menu) {
      if (except && menu === except) return;
      const dropdown = menu.querySelector(".profile-dropdown");
      const btn = menu.querySelector(".profile-menu-btn");
      if (dropdown) dropdown.hidden = true;
      if (btn) btn.setAttribute("aria-expanded", "false");
      menu.classList.remove("is-open");
    });
  }

  function toggleMenu(menu) {
    const dropdown = menu.querySelector(".profile-dropdown");
    const btn = menu.querySelector(".profile-menu-btn");
    if (!dropdown || !btn) return;
    const willOpen = dropdown.hidden;
    closeAll();
    if (willOpen) {
      dropdown.hidden = false;
      btn.setAttribute("aria-expanded", "true");
      menu.classList.add("is-open");
    }
  }

  function setAvatars(url) {
    document.querySelectorAll(".profile-avatar").forEach(function (el) {
      el.classList.add("has-image");
      el.innerHTML = '<img src="' + url + '" alt="">';
    });
  }

  menus.forEach(function (menu) {
    const btn = menu.querySelector(".profile-menu-btn");
    if (btn) {
      btn.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        toggleMenu(menu);
      });
    }

    menu.querySelectorAll("[data-profile-upload]").forEach(function (uploadBtn) {
      uploadBtn.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        const input = getFileInput();
        closeAll();
        if (!input) {
          window.alert("Upload control is missing. Refresh the page and try again.");
          return;
        }
        // Keep this inside the click handler so the browser allows the file dialog.
        input.click();
      });
    });
  });

  document.addEventListener("click", function (event) {
    if (menus.some(function (menu) { return menu.contains(event.target); })) {
      return;
    }
    closeAll();
  });

  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape") closeAll();
  });

  const fileInput = getFileInput();
  if (fileInput) {
    fileInput.addEventListener("change", async function () {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = "";
      if (!file) return;

      const body = new FormData();
      body.append("file", file);

      try {
        const res = await fetch("/api/profile/avatar", {
          method: "POST",
          body: body,
          credentials: "same-origin",
          headers: { Accept: "application/json" },
        });
        const data = await res.json().catch(function () {
          return {};
        });
        if (!res.ok) {
          window.alert(data.detail || "Could not upload profile picture.");
          return;
        }
        if (data.avatar_url) setAvatars(data.avatar_url);
      } catch (_err) {
        window.alert("Could not upload profile picture.");
      }
    });
  }
})();
