"use strict";

(function initMultiImageTheme(root) {
  const schema = root.MultiImagePersonalConfiguration;
  let current = false;
  let lastReadError = null;

  function syncControls() {
    const doc = root.document;
    if (!doc) return;
    const btn = doc.getElementById("dark-mode-toggle");
    if (btn) {
      btn.classList.toggle("on", current);
      btn.setAttribute("aria-pressed", String(current));
      btn.title = current
        ? "Switch back to light mode (stored in this browser)"
        : "Switch to dark mode (stored in this browser)";
    }
    const box = doc.getElementById("dark-mode-enabled");
    if (box) box.checked = current;
  }

  function apply(enabled) {
    current = enabled === true;
    const html = root.document?.documentElement;
    if (html) {
      if (current) html.setAttribute("data-theme", "dark");
      else html.removeAttribute("data-theme");
    }
    syncControls();
    return current;
  }

  function readStored() {
    lastReadError = null;
    if (!schema || !root.localStorage) return false;
    try {
      return schema.readDarkMode(root.localStorage);
    } catch (error) {
      lastReadError = error;
      return false;
    }
  }

  function set(enabled) {
    const next = enabled === true;
    if (schema && root.localStorage) {
      schema.saveDarkMode(root.localStorage, next);
    }
    return apply(next);
  }

  // Apply synchronously in <head> before body paints to avoid a white flash.
  apply(readStored());

  function bindStandaloneToggle() {
    syncControls();
    const doc = root.document;
    const btn = doc?.getElementById("dark-mode-toggle");
    // The composer (app.js) binds its own handler so it persists the full
    // canonical personal configuration snapshot alongside uiSettings.
    if (btn && !btn.dataset.themeBound && !doc.body?.classList.contains("composer-page")) {
      btn.dataset.themeBound = "1";
      btn.addEventListener("click", () => set(!current));
    }
  }

  if (root.document) {
    if (root.document.readyState === "loading") {
      root.document.addEventListener("DOMContentLoaded", bindStandaloneToggle);
    } else {
      bindStandaloneToggle();
    }
  }

  if (typeof root.addEventListener === "function") {
    root.addEventListener("storage", (event) => {
      if (!schema) return;
      if (event.key === null || event.key === schema.StorageKey ||
          String(event.key).endsWith(":" + schema.StorageKey)) {
        apply(readStored());
      }
    });
  }

  root.MultiImageTheme = Object.freeze({
    isDark: () => current,
    lastError: () => lastReadError,
    apply,
    set,
    syncControls,
    readStored,
  });
})(typeof globalThis === "object" ? globalThis : this);
