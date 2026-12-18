"use strict";
// Shared full-resolution image viewer. A page hands it a source (a function
// returning the current ordered item list) and opens it on an item id; the
// viewer owns its overlay DOM, keyboard/wheel/mouse/touch navigation,
// uncluttered mobile fullscreen mode, Back-button exit, preview-first atomic
// painting, bounded preloading, and adaptive window fitting. It knows nothing
// about jobs, loops, image creations, or any page's layout.
//
//   const viewer = MultiImageViewer.create({
//     items: () => [{ id, groupId, url, thumbUrl, width, height, title,
//                     subtitle, prompt, meta: [{ label, value }],
//                     actions: [{ label, title, pressed, variant, run }],
//                     renderTopExtra: (el, item) => {},
//                     renderMidExtra: (el, item) => {},
//                     renderBottomExtra: (el, item) => {} }],
//     resolveUrl: (u) => u,          // page-relative URL resolver
//     onChange: (item, open) => {},  // optional
//   });
//   viewer.open(id); viewer.close(); viewer.isOpen(); viewer.refresh();
//
// Contract (see .cursor/rules/atomic-preloading-viewers.mdc): the visible
// pixels and every item-specific chrome field always describe the same item.
// On every selection the previous pixels are dropped first, the target's own
// card thumb (or a wordless pulsing fill) is painted together with its chrome
// and a "preview / not full resolution" badge, and the original swaps in only
// after it decoded and the selection is still current.

(function publishViewer(root) {
  const PreloadRadius = 10;
  const FetchSlots = 6;
  const KeepDecoded = 24;
  const WheelThreshold = 60;
  const WheelResetMs = 280;
  const SwipeMinDistance = 48;
  const SwipeMaxMs = 700;
  const DesktopMargin = 16;
  const SideStatusWidth = 280;
  // Must match the phone media query in viewer.css and style.css.
  const PhoneLayoutQuery = window.matchMedia(
    "(max-width: 700px), (pointer: coarse) and (max-height: 560px), (hover: none) and (any-pointer: coarse) and (max-height: 560px)"
  );

  function viewportSize() {
    const vv = window.visualViewport;
    if (vv && vv.scale <= 1.01 && vv.width > 0 && vv.height > 0) {
      return { width: Math.round(vv.width), height: Math.round(vv.height) };
    }
    return {
      width: document.documentElement.clientWidth || window.innerWidth,
      height: document.documentElement.clientHeight || window.innerHeight,
    };
  }

  function create(options) {
    if (!options || typeof options.items !== "function") {
      throw new Error("MultiImageViewer.create requires an items() source");
    }
    const source = options.items;
    const resolveUrl = typeof options.resolveUrl === "function" ? options.resolveUrl : (u) => u;
    const onChange = typeof options.onChange === "function" ? options.onChange : () => {};

    // ---- DOM ----
    const overlay = document.createElement("div");
    overlay.className = "miv-overlay";
    overlay.hidden = true;
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", "Image viewer");
    overlay.innerHTML = `
      <div class="miv-window" tabindex="-1">
        <div class="miv-stage">
          <img class="miv-img" alt="">
          <div class="miv-pulse" hidden aria-hidden="true"></div>
          <div class="miv-badge" hidden aria-hidden="true">preview / not full resolution</div>
          <div class="miv-mobile-controls" aria-label="Fullscreen viewer controls">
            <button type="button" class="miv-mobile-details"
              title="Show image details and actions"
              aria-label="Show image details and actions">details</button>
            <button type="button" class="miv-mobile-close"
              title="Close image viewer"
              aria-label="Close image viewer">
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                <path d="M3.5 3.5L12.5 12.5M12.5 3.5L3.5 12.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
              </svg>
            </button>
          </div>
          <div class="miv-failed" hidden role="alert">
            <span class="miv-failed-text"></span>
            <div class="miv-failed-actions">
              <button type="button" class="miv-failed-retry" hidden>retry</button>
              <button type="button" class="miv-failed-details" hidden>details</button>
            </div>
          </div>
          <div class="miv-help" hidden></div>
        </div>
        <div class="miv-status">
          <div class="miv-mobile-status-bar">
            <button type="button" class="miv-enter-fullscreen"
              title="Return to uncluttered fullscreen view"
              aria-label="Return to uncluttered fullscreen view">fullscreen</button>
            <button type="button" class="miv-details-close"
              title="Close image viewer"
              aria-label="Close image viewer">close &times;</button>
          </div>
          <div class="miv-status-top">
            <div class="miv-title"></div>
            <div class="miv-status-top-controls">
              <span class="miv-place" aria-live="polite" title="Place in list: current item / total items"></span>
              <button type="button" class="miv-copy" title="copy this prompt">copy prompt</button>
              <button type="button" class="miv-help-toggle" title="Viewer navigation and controls (?)">?</button>
            </div>
          </div>
          <div class="miv-subtitle"></div>
          <div class="miv-actions"></div>
          <div class="miv-extra-top" hidden></div>
          <div class="miv-dims"></div>
          <dl class="miv-meta"></dl>
          <div class="miv-extra-mid" hidden></div>
          <pre class="miv-prompt"></pre>
          <div class="miv-extra-bottom" hidden></div>
          <div class="miv-help-line"><kbd>←</kbd> <kbd>→</kbd> step · <kbd>Ctrl+←/→</kbd> jump group · <kbd>Home</kbd> <kbd>End</kbd> · wheel · <kbd>f</kbd> fullscreen · <kbd>Esc</kbd> close · <kbd>?</kbd> help</div>
        </div>
      </div>
      <div class="miv-hud" hidden aria-hidden="true"></div>`;
    document.body.appendChild(overlay);
    const win = overlay.querySelector(".miv-window");
    const stage = overlay.querySelector(".miv-stage");
    const img = overlay.querySelector(".miv-img");
    const pulse = overlay.querySelector(".miv-pulse");
    const badge = overlay.querySelector(".miv-badge");
    const mobileControls = overlay.querySelector(".miv-mobile-controls");
    const mobileDetailsBtn = overlay.querySelector(".miv-mobile-details");
    const mobileCloseBtn = overlay.querySelector(".miv-mobile-close");
    const failed = overlay.querySelector(".miv-failed");
    const failedText = overlay.querySelector(".miv-failed-text");
    const failedRetryBtn = overlay.querySelector(".miv-failed-retry");
    const failedDetailsBtn = overlay.querySelector(".miv-failed-details");
    const place = overlay.querySelector(".miv-place");
    const hud = overlay.querySelector(".miv-hud");
    const statusEl = overlay.querySelector(".miv-status");
    const enterFullscreenBtn = overlay.querySelector(".miv-enter-fullscreen");
    const detailsCloseBtn = overlay.querySelector(".miv-details-close");
    const titleEl = overlay.querySelector(".miv-title");
    const subtitleEl = overlay.querySelector(".miv-subtitle");
    const actionsEl = overlay.querySelector(".miv-actions");
    const extraTopEl = overlay.querySelector(".miv-extra-top");
    const dimsEl = overlay.querySelector(".miv-dims");
    const metaEl = overlay.querySelector(".miv-meta");
    const extraMidEl = overlay.querySelector(".miv-extra-mid");
    const promptEl = overlay.querySelector(".miv-prompt");
    const extraBottomEl = overlay.querySelector(".miv-extra-bottom");
    const helpEl = overlay.querySelector(".miv-help");
    const copyBtn = overlay.querySelector(".miv-copy");
    const helpToggleBtn = overlay.querySelector(".miv-help-toggle");

    // ---- state ----
    let open = false;
    let currentId = null;
    let paintedId = null;
    let selection = 0;          // bumped on every selection; async completions check it
    let items = [];
    let wheelAccumulator = 0;
    let wheelGroupJump = false;
    let wheelResetTimer = null;
    let restoreFocus = null;
    let currentAspect = 1;
    let mobileFullscreen = false;
    let mobileChromeHidden = false;
    let suppressStageClickUntil = 0;
    let swipeState = null;
    let hudTimer = null;

    function hideHud() {
      if (hudTimer) {
        clearTimeout(hudTimer);
        hudTimer = null;
      }
      hud.textContent = "";
      hud.hidden = true;
    }

    // Phone/browser Back-button exit: push one same-URL history entry while open.
    // Release is deferred by a microtask so synchronous close()+open() reuses the entry.
    let historyEntry = false;
    let savedScrollRestoration = null;
    const historyTag = `miv-${Math.random().toString(36).slice(2, 10)}`;

    function addHistoryEntry() {
      if (historyEntry) return;
      try {
        if (savedScrollRestoration === null && "scrollRestoration" in history) {
          savedScrollRestoration = history.scrollRestoration;
          history.scrollRestoration = "manual";
        }
        history.pushState({ mivViewer: historyTag }, "");
        historyEntry = true;
      } catch {
        historyEntry = false;
      }
    }

    function releaseHistoryEntry() {
      if (!historyEntry) return;
      queueMicrotask(() => {
        if (open || !historyEntry) return;
        historyEntry = false;
        if (history.state?.mivViewer === historyTag) {
          history.back();
        } else if (savedScrollRestoration !== null) {
          history.scrollRestoration = savedScrollRestoration;
          savedScrollRestoration = null;
        }
      });
    }

    window.addEventListener("popstate", () => {
      if (savedScrollRestoration !== null && history.state?.mivViewer !== historyTag) {
        history.scrollRestoration = savedScrollRestoration;
        savedScrollRestoration = null;
      }
      if (!historyEntry) return;
      if (history.state?.mivViewer === historyTag) return;
      historyEntry = false;
      if (open) close();
    });

    // ---- preload cache: url -> entry ----
    // entry: { status: queued|fetching|decoding|decoded|failed, blobUrl, width, height,
    //          controller, promise, priority, lastUsed }
    const cache = new Map();
    const previews = new Map();
    let activeFetches = 0;
    const waiters = [];   // [{ priority, entry, resolve, reject }]

    function takeSlot(priority, entry) {
      if (activeFetches < FetchSlots) {
        activeFetches++;
        return Promise.resolve();
      }
      return new Promise((resolve, reject) => {
        waiters.push({ priority, entry, resolve, reject });
        waiters.sort((a, b) => a.priority - b.priority);
      });
    }

    function releaseSlot() {
      const next = waiters.shift();
      if (next) {
        next.resolve();
      } else {
        activeFetches = Math.max(0, activeFetches - 1);
      }
    }

    function discard(url) {
      const entry = cache.get(url);
      if (!entry) return;
      const queued = waiters.findIndex((waiter) => waiter.entry === entry);
      if (queued >= 0) waiters.splice(queued, 1)[0].reject(new Error("discarded"));
      if (entry.controller) entry.controller.abort();
      if (entry.blobUrl) URL.revokeObjectURL(entry.blobUrl);
      cache.delete(url);
    }

    function trimDecoded() {
      const decoded = [...cache.entries()].filter(([, e]) => e.status === "decoded");
      if (decoded.length <= KeepDecoded) return;
      decoded.sort((a, b) => a[1].lastUsed - b[1].lastUsed);
      for (const [url] of decoded.slice(0, decoded.length - KeepDecoded)) discard(url);
    }

    function load(url, priority) {
      const existing = cache.get(url);
      if (existing) {
        if (existing.status === "failed") {
          discard(url);
        } else {
          existing.priority = priority;
          const waiter = waiters.find((candidate) => candidate.entry === existing);
          if (waiter) {
            waiter.priority = priority;
            waiters.sort((a, b) => a.priority - b.priority);
          }
          return existing.promise;
        }
      }
      const entry = { status: "queued", blobUrl: null, width: 0, height: 0, controller: null, promise: null, priority, lastUsed: Date.now() };
      cache.set(url, entry);
      entry.promise = (async () => {
        await takeSlot(priority, entry);
        if (cache.get(url) !== entry) { releaseSlot(); throw new Error("discarded"); }
        entry.status = "fetching";
        entry.controller = new AbortController();
        scheduleHud();
        try {
          const resp = await fetch(resolveUrl(url), { signal: entry.controller.signal, cache: "force-cache" });
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const blob = await resp.blob();
          releaseSlot();
          entry.controller = null;
          entry.status = "decoding";
          const blobUrl = URL.createObjectURL(blob);
          entry.blobUrl = blobUrl;
          const probe = new Image();
          probe.src = blobUrl;
          await probe.decode();
          if (cache.get(url) !== entry) throw new Error("discarded");
          entry.blobUrl = blobUrl;
          entry.width = probe.naturalWidth;
          entry.height = probe.naturalHeight;
          entry.status = "decoded";
          entry.lastUsed = Date.now();
          trimDecoded();
          return entry;
        } catch (error) {
          if (entry.blobUrl) { URL.revokeObjectURL(entry.blobUrl); entry.blobUrl = null; }
          if (entry.controller) { releaseSlot(); entry.controller = null; }
          entry.status = "failed";
          entry.error = error;
          throw error;
        } finally {
          scheduleHud();
        }
      })();
      entry.promise.catch(() => {});
      return entry.promise;
    }

    function abortUnfinished() {
      for (const [url, entry] of [...cache.entries()]) {
        if (entry.status !== "decoded") discard(url);
      }
      for (const preview of previews.values()) preview.removeAttribute("src");
      previews.clear();
    }

    // ---- mobile fullscreen & error state ----
    function clearWindowGeometry() {
      win.style.width = "";
      win.style.height = "";
      win.style.removeProperty("--miv-status-height");
      win.style.removeProperty("--miv-side-width");
    }

    function setMobileChromeHidden(hidden) {
      const next = Boolean(hidden) && mobileFullscreen;
      mobileChromeHidden = next;
      if (next && mobileControls &&
          document.activeElement instanceof Node &&
          mobileControls.contains(document.activeElement)) {
        win.focus({ preventScroll: true });
      }
      overlay.classList.toggle("mobile-chrome-hidden", next);
      if (mobileControls) {
        mobileControls.inert = next;
        mobileControls.setAttribute("aria-hidden", next ? "true" : "false");
      }
    }

    function setStageError(message, { retryable = false } = {}) {
      const text = message ? String(message) : "";
      if (!text) {
        failed.hidden = true;
        failedText.textContent = "";
        failedRetryBtn.hidden = true;
        failedDetailsBtn.hidden = true;
        return;
      }
      failedText.textContent = text;
      failedRetryBtn.hidden = !retryable;
      failedDetailsBtn.hidden = !mobileFullscreen;
      failed.hidden = false;
      if (mobileFullscreen) setMobileChromeHidden(false);
    }

    function setMobileFullscreen(enabled, { focus = false } = {}) {
      const next = Boolean(enabled) && PhoneLayoutQuery.matches;
      mobileFullscreen = next;
      suppressStageClickUntil = 0;
      overlay.classList.toggle("mobile-fullscreen", next);
      if (!failed.hidden) {
        failedDetailsBtn.hidden = !next;
      }
      if (next) {
        helpEl.hidden = true;
        win.classList.remove("side-status");
        clearWindowGeometry();
        setMobileChromeHidden(false);
        hideHud();
        if (open && focus) win.focus({ preventScroll: true });
        return;
      }
      setMobileChromeHidden(false);
      if (open) {
        fitWindow();
        scheduleHud();
        if (focus) win.focus({ preventScroll: true });
      }
    }

    // ---- items ----
    function refreshItems() {
      const list = source() || [];
      items = list.filter((it) => it && typeof it.id === "string" && typeof it.url === "string");
      return items;
    }

    function currentIndex() {
      return items.findIndex((it) => it.id === currentId);
    }

    function preloadNeighbors(index) {
      const range = items.slice(Math.max(0, index - PreloadRadius), index + PreloadRadius + 1);
      const wanted = new Set(range.map((item) => item.url));
      for (const [url] of cache) {
        if (!wanted.has(url)) discard(url);
      }
      const thumbs = new Set(range.map((item) => item.thumbUrl).filter(Boolean));
      for (const [url, preview] of previews) {
        if (thumbs.has(url)) continue;
        preview.removeAttribute("src");
        previews.delete(url);
      }
      for (const url of thumbs) {
        if (previews.has(url)) continue;
        const preview = new Image();
        preview.src = resolveUrl(url);
        previews.set(url, preview);
      }
      const current = load(items[index].url, 0);
      // Admit a queued selection without restarting every in-range transfer.
      if (cache.get(items[index].url)?.status === "queued" && activeFetches >= FetchSlots) {
        const victim = [...cache.entries()]
          .filter(([url, entry]) => url !== items[index].url && entry.status === "fetching")
          .sort((a, b) => b[1].priority - a[1].priority)[0];
        if (victim) discard(victim[0]);
      }
      for (let d = 1; d <= PreloadRadius; d++) {
        for (const i of [index + d, index - d]) {
          if (i >= 0 && i < items.length) load(items[i].url, d);
        }
      }
      return current;
    }

    // ---- painting ----
    function clearExtraSlot(slotEl) {
      slotEl.textContent = "";
      slotEl.hidden = true;
    }

    function paintExtraSlot(slotEl, renderer, item) {
      slotEl.textContent = "";
      if (typeof renderer === "function") {
        renderer(slotEl, item);
      } else if (renderer instanceof Node) {
        slotEl.appendChild(renderer);
      }
      slotEl.hidden = slotEl.childNodes.length === 0;
    }

    function clearPresentation() {
      paintedId = null;
      img.removeAttribute("src");
      img.alt = "";
      pulse.hidden = true;
      badge.hidden = true;
      setStageError("");
      titleEl.textContent = "";
      subtitleEl.textContent = "";
      actionsEl.textContent = "";
      clearExtraSlot(extraTopEl);
      dimsEl.textContent = "";
      metaEl.textContent = "";
      metaEl.hidden = true;
      clearExtraSlot(extraMidEl);
      promptEl.textContent = "";
      promptEl.hidden = true;
      copyBtn.hidden = true;
      clearExtraSlot(extraBottomEl);
      place.textContent = "";
      hideHud();
    }

    function paintChrome(item) {
      if (paintedId !== item.id) {
        paintedId = item.id;
        statusEl.scrollTop = 0;
        promptEl.scrollTop = 0;
        metaEl.scrollTop = 0;
      }
      titleEl.textContent = item.title || "";
      subtitleEl.textContent = item.subtitle || "";
      subtitleEl.hidden = !item.subtitle;
      promptEl.textContent = item.prompt || "";
      promptEl.hidden = !item.prompt;
      copyBtn.hidden = !item.prompt;
      metaEl.textContent = "";
      for (const m of item.meta || []) {
        if (!m || m.value == null || m.value === "") continue;
        const dt = document.createElement("dt");
        dt.textContent = m.label;
        const dd = document.createElement("dd");
        dd.textContent = String(m.value);
        metaEl.append(dt, dd);
      }
      metaEl.hidden = metaEl.childNodes.length === 0;
      actionsEl.textContent = "";
      for (const a of item.actions || []) {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = a.label;
        if (a.title) b.title = a.title;
        if (a.variant) b.classList.add(`miv-action-${a.variant}`);
        if (typeof a.pressed === "boolean") b.setAttribute("aria-pressed", String(a.pressed));
        b.addEventListener("click", () => a.run(item));
        actionsEl.appendChild(b);
      }
      paintExtraSlot(extraTopEl, item.renderTopExtra, item);
      paintExtraSlot(extraMidEl, item.renderMidExtra, item);
      paintExtraSlot(extraBottomEl, item.renderBottomExtra, item);
      img.alt = item.title || "image";
    }

    function paintPlace() {
      const index = currentIndex();
      place.textContent = index < 0 ? "" : `${index + 1} / ${items.length}`;
    }

    function paintPreview(item) {
      img.removeAttribute("src");
      setStageError("");
      if (item.thumbUrl) {
        img.src = resolveUrl(item.thumbUrl);
        pulse.hidden = true;
        badge.hidden = false;
      } else {
        pulse.hidden = false;
        badge.hidden = true;
      }
      dimsEl.textContent = item.width && item.height
        ? `${item.width}×${item.height} — preview, loading full resolution…`
        : "loading full resolution…";
      if (item.width && item.height) currentAspect = item.width / item.height;
    }

    async function select(id) {
      refreshItems();
      const index = items.findIndex((it) => it.id === id);
      if (index < 0) return false;
      const item = items[index];
      const token = ++selection;
      currentId = id;
      clearPresentation();
      paintChrome(item);
      paintPreview(item);
      paintPlace();
      fitWindow();
      onChange(item, true);
      try {
        const pending = preloadNeighbors(index);
        renderHud();
        const entry = await pending;
        if (token !== selection || !open) return true;
        img.src = entry.blobUrl;
        pulse.hidden = true;
        badge.hidden = true;
        setStageError("");
        dimsEl.textContent = `${entry.width}×${entry.height}`;
        currentAspect = entry.width / entry.height;
        entry.lastUsed = Date.now();
        fitWindow();
      } catch (error) {
        if (token !== selection || !open) return true;
        if (error && error.message === "discarded") return true;
        pulse.hidden = true;
        const msg = error && error.message ? error.message : String(error);
        setStageError(`Image failed to load: ${msg}`, { retryable: true });
        dimsEl.textContent = item.width && item.height ? `${item.width}×${item.height} — preview only` : "";
      }
      return true;
    }

    // ---- preload runway HUD ----
    function scheduleHud() {
      if (!open || hudTimer) return;
      hudTimer = setTimeout(() => { hudTimer = null; renderHud(); }, 80);
    }

    function renderHud() {
      if (!open || mobileFullscreen || PhoneLayoutQuery.matches) {
        hideHud();
        return;
      }
      const index = currentIndex();
      if (index < 0 || items.length === 0) {
        hideHud();
        return;
      }
      hud.textContent = "";
      const start = Math.max(0, index - PreloadRadius);
      const end = Math.min(items.length - 1, index + PreloadRadius);
      const fragment = document.createDocumentFragment();
      for (let i = start; i <= end; i++) {
        const tick = document.createElement("span");
        tick.className = "miv-tick";
        const entry = cache.get(items[i].url);
        const status = entry?.status === "decoding" ? "fetching" : entry ? entry.status : "none";
        tick.classList.add(status);
        if (i === index) {
          tick.classList.add("current");
          tick.textContent = String(i + 1);
        }
        fragment.appendChild(tick);
      }
      hud.appendChild(fragment);
      hud.hidden = false;
    }

    // ---- window fitting ----
    function fitWindow() {
      if (!open) return;
      if (mobileFullscreen) {
        if (!PhoneLayoutQuery.matches) {
          setMobileFullscreen(false);
          return;
        }
        win.classList.remove("side-status");
        clearWindowGeometry();
        return;
      }
      const { width: vw, height: vh } = viewportSize();
      const isPhone = PhoneLayoutQuery.matches;
      const isCompactLandscape = isPhone && vh <= 560 && vw > vh;
      const margin = isCompactLandscape ? 8 : isPhone ? 10 : DesktopMargin;
      const maxW = Math.max(200, vw - margin * 2);
      const maxH = Math.max(160, vh - margin * 2);
      const ar = currentAspect > 0 ? currentAspect : 1;
      const sideW = isCompactLandscape
        ? Math.min(SideStatusWidth, Math.max(210, Math.round(maxW * 0.42)))
        : (!isPhone && vw >= 1200
          ? Math.min(340, Math.max(SideStatusWidth, Math.round(maxW * 0.28)))
          : SideStatusWidth);
      // Candidate A: status bar under the stage; B: side column.
      const statusH = isPhone
        ? Math.min(Math.round(maxH * 0.36), Math.max(96, Math.round(vh * 0.3)))
        : Math.min(220, Math.max(96, Math.round(vh * 0.22)));
      const aStageMaxH = Math.max(90, maxH - statusH);
      const aW = Math.min(maxW, aStageMaxH * ar);
      const aH = aW / ar;
      const canSide = maxW - sideW >= 160;
      const bW = canSide ? Math.min(maxW - sideW, maxH * ar) : 0;
      const bH = canSide ? bW / ar : 0;
      const side = canSide && bH > aH + 1;
      win.classList.toggle("side-status", side);
      const minStageW = Math.min(isPhone ? 180 : 240, side ? Math.max(120, maxW - sideW) : maxW);
      const minStageH = Math.min(isPhone ? 120 : 160, side ? maxH : aStageMaxH);
      const stageW = Math.max(minStageW, Math.round(side ? bW : aW));
      const stageH = Math.max(minStageH, Math.round(side ? bH : aH));
      const finalW = Math.min(maxW, side ? stageW + sideW : stageW);
      const finalH = Math.min(maxH, side ? stageH : stageH + statusH);
      win.style.width = `${finalW}px`;
      win.style.height = `${finalH}px`;
      win.style.setProperty("--miv-status-height", `${statusH}px`);
      win.style.setProperty("--miv-side-width", `${sideW}px`);
    }

    // ---- navigation ----
    function step(delta) {
      refreshItems();
      const index = currentIndex();
      if (index < 0) return;
      const next = Math.min(items.length - 1, Math.max(0, index + delta));
      if (next !== index) select(items[next].id);
    }

    function stepGroup(direction) {
      refreshItems();
      const index = currentIndex();
      if (index < 0) return;
      const dir = Math.sign(direction);
      if (dir === 0) return;
      const currentGroup = items[index].groupId;
      if (currentGroup == null || currentGroup === "") {
        step(dir);
        return;
      }
      // Build ordered group starts.
      const starts = [];
      let prevGroup = null;
      for (let i = 0; i < items.length; i++) {
        const g = items[i].groupId ?? items[i].id;
        if (i === 0 || g !== prevGroup) {
          starts.push({ groupId: g, index: i });
          prevGroup = g;
        }
      }
      const curGroupPos = starts.findIndex((entry, idx) => {
        const end = idx + 1 < starts.length ? starts[idx + 1].index : items.length;
        return index >= entry.index && index < end;
      });
      if (curGroupPos < 0) { step(dir); return; }
      const targetPos = Math.min(starts.length - 1, Math.max(0, curGroupPos + dir));
      const targetIndex = starts[targetPos].index;
      if (targetIndex !== index) select(items[targetIndex].id);
    }

    function stepHalfway(direction) {
      refreshItems();
      const index = currentIndex();
      if (index < 0 || items.length === 0) return;
      const last = items.length - 1;
      const target = direction < 0
        ? Math.floor(index / 2)
        : Math.ceil((index + last) / 2);
      if (target !== index) select(items[target].id);
    }

    function jumpTo(index) {
      refreshItems();
      if (!items.length) return;
      const clamped = Math.min(items.length - 1, Math.max(0, index));
      if (items[clamped].id !== currentId) select(items[clamped].id);
    }

    function getFocusables() {
      return [...win.querySelectorAll(
        'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
      )].filter((node) =>
        !node.closest("[hidden], [inert]") &&
        node.offsetParent !== null &&
        getComputedStyle(node).visibility !== "hidden");
    }

    function onKey(event) {
      if (!open) return;
      const formOwnsKey = event.target instanceof Element &&
        event.target.closest("input, textarea, select, [contenteditable]");
      if (document.querySelector("dialog[open]") || formOwnsKey) return;

      if (event.key === "Tab") {
        const focusables = getFocusables();
        if (focusables.length === 0) {
          event.preventDefault();
          return;
        }
        const active = document.activeElement;
        const idx = focusables.indexOf(active);
        event.preventDefault();
        const next = event.shiftKey
          ? (idx <= 0 ? focusables[focusables.length - 1] : focusables[idx - 1])
          : (idx < 0 || idx >= focusables.length - 1 ? focusables[0] : focusables[idx + 1]);
        next.focus({ preventScroll: true });
        return;
      }

      if (!helpEl.hidden && event.key !== "?" && event.key !== "/" && event.key !== "Escape") {
        helpEl.hidden = true;
      }
      const mod = event.ctrlKey || event.metaKey;
      switch (event.key) {
        case "ArrowRight":
          if (mod) stepGroup(1);
          else step(1);
          break;
        case "ArrowLeft":
          if (mod) stepGroup(-1);
          else step(-1);
          break;
        case "ArrowDown": case " ":
          if (mod) return;
          step(1);
          break;
        case "ArrowUp":
          if (mod) return;
          step(-1);
          break;
        case "PageDown":
          if (mod) stepHalfway(1);
          else step(5);
          break;
        case "PageUp":
          if (mod) stepHalfway(-1);
          else step(-5);
          break;
        case "Home":
          if (mod) return;
          jumpTo(0);
          break;
        case "End":
          if (mod) return;
          jumpTo(items.length - 1);
          break;
        case "Escape":
          if (!helpEl.hidden) { helpEl.hidden = true; }
          else if (document.fullscreenElement === overlay) { document.exitFullscreen(); }
          else close();
          break;
        case "f": case "F":
          if (mod || event.altKey) return;
          toggleFullscreen();
          break;
        case "?": case "/":
          if (mod || event.altKey) return;
          toggleHelp();
          break;
        default: return;
      }
      event.preventDefault();
      event.stopPropagation();
    }

    function elementHasVerticalScrollbar(node) {
      if (!(node instanceof HTMLElement)) return false;
      const overflowY = getComputedStyle(node).overflowY;
      if (overflowY !== "auto" && overflowY !== "scroll" && overflowY !== "overlay") return false;
      return node.scrollHeight > node.clientHeight + 1;
    }

    function wheelOwnedByInnerScroller(event) {
      let node = event.target instanceof Element
        ? event.target
        : event.target instanceof Node
          ? event.target.parentElement
          : null;
      while (node && node !== overlay) {
        if (elementHasVerticalScrollbar(node)) return true;
        node = node.parentElement;
      }
      return false;
    }

    function onWheel(event) {
      if (!open) return;
      if (event.deltaY === 0 || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      const groupJump = event.ctrlKey || event.metaKey;
      const formOwnsWheel = event.target instanceof Element &&
        event.target.closest("input, textarea, select, [contenteditable]");
      if (!groupJump && (formOwnsWheel || wheelOwnedByInnerScroller(event))) return;
      event.preventDefault();
      if (!helpEl.hidden) helpEl.hidden = true;
      if (wheelGroupJump !== groupJump) {
        wheelAccumulator = 0;
        wheelGroupJump = groupJump;
      }
      const unit = event.deltaMode === 1 ? 20 : event.deltaMode === 2 ? Math.max(1, stage.clientHeight || 120) : 1;
      wheelAccumulator += event.deltaY * unit;
      if (wheelResetTimer) clearTimeout(wheelResetTimer);
      wheelResetTimer = setTimeout(() => {
        wheelAccumulator = 0;
        wheelResetTimer = null;
      }, WheelResetMs);
      if (Math.abs(wheelAccumulator) >= WheelThreshold) {
        const dir = wheelAccumulator > 0 ? 1 : -1;
        wheelAccumulator = 0;
        if (groupJump) stepGroup(dir);
        else step(dir);
      }
    }

    function isSideButton(event) {
      return event.button === 3 || event.button === 4;
    }

    overlay.addEventListener("mousedown", (event) => {
      if (open && isSideButton(event)) event.preventDefault();
    });
    overlay.addEventListener("auxclick", (event) => {
      if (open && isSideButton(event)) event.preventDefault();
    });
    function onMouseUp(event) {
      if (!open || !isSideButton(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!helpEl.hidden) helpEl.hidden = true;
      step(event.button === 3 ? -1 : 1);
    }

    // Passive one-finger horizontal swipe stepping on touch screens.
    stage.addEventListener("touchstart", (event) => {
      swipeState = event.touches.length === 1
        ? { x: event.touches[0].clientX, y: event.touches[0].clientY, at: event.timeStamp }
        : null;
    }, { passive: true });
    stage.addEventListener("touchmove", (event) => {
      if (event.touches.length !== 1) swipeState = null;
    }, { passive: true });
    stage.addEventListener("touchcancel", () => {
      swipeState = null;
    }, { passive: true });
    stage.addEventListener("touchend", (event) => {
      const start = swipeState;
      swipeState = null;
      if (!start || !open || event.touches.length !== 0) return;
      if ((window.visualViewport?.scale ?? 1) > 1.01) return;
      if (event.timeStamp - start.at > SwipeMaxMs) return;
      const touch = event.changedTouches[0];
      const dx = touch.clientX - start.x;
      const dy = touch.clientY - start.y;
      if (Math.abs(dx) < SwipeMinDistance || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      suppressStageClickUntil = performance.now() + 350;
      if (!helpEl.hidden) helpEl.hidden = true;
      step(dx < 0 ? 1 : -1);
    }, { passive: true });

    async function toggleFullscreen() {
      if (PhoneLayoutQuery.matches) {
        if (document.fullscreenElement === overlay) {
          await document.exitFullscreen();
        }
        setMobileFullscreen(!mobileFullscreen, { focus: true });
        return;
      }
      if (document.fullscreenElement === overlay) await document.exitFullscreen();
      else if (overlay.requestFullscreen) await overlay.requestFullscreen();
    }

    function toggleHelp() {
      if (!helpEl.hidden) { helpEl.hidden = true; return; }
      helpEl.textContent = "";
      const rows = [
        ["Swipe left / right", "next / previous image on touch screens"],
        ["Tap image", "hide or show subtle controls in mobile fullscreen, or return to fullscreen from details"],
        ["← / ↑  or  → / ↓  or  wheel", "previous / next image"],
        ["Ctrl+← / Ctrl+→  or  Ctrl+wheel", "previous / next drop or group"],
        ["PageUp / PageDown", "five images back / forward"],
        ["Ctrl+PageUp / Ctrl+PageDown", "jump halfway to first / last image"],
        ["Home / End", "first / last image"],
        ["mouse back / forward buttons", "previous / next image"],
        ["f", "toggle fullscreen"],
        ["Back / Esc / × / click outside", "close viewer"],
        ["? / /", "this list"],
      ];
      const h = document.createElement("div");
      h.className = "miv-help-title";
      h.textContent = "Viewer controls";
      helpEl.appendChild(h);
      const dl = document.createElement("dl");
      for (const [k, v] of rows) {
        const dt = document.createElement("dt"); dt.textContent = k;
        const dd = document.createElement("dd"); dd.textContent = v;
        dl.append(dt, dd);
      }
      helpEl.appendChild(dl);
      helpEl.hidden = false;
    }

    let copyTimer = null;
    copyBtn.addEventListener("click", async () => {
      const text = promptEl.textContent || "";
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        copyBtn.textContent = "copied";
      } catch {
        copyBtn.textContent = "copy failed";
      }
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => { copyBtn.textContent = "copy prompt"; }, 1200);
    });
    helpToggleBtn.addEventListener("click", () => toggleHelp());
    mobileDetailsBtn.addEventListener("click", () => setMobileFullscreen(false, { focus: true }));
    mobileCloseBtn.addEventListener("click", () => close());
    enterFullscreenBtn.addEventListener("click", () => setMobileFullscreen(true, { focus: true }));
    detailsCloseBtn.addEventListener("click", () => close());
    failedRetryBtn.addEventListener("click", () => {
      const idx = currentIndex();
      if (idx >= 0) {
        discard(items[idx].url);
        select(items[idx].id);
      }
    });
    failedDetailsBtn.addEventListener("click", () => setMobileFullscreen(false, { focus: true }));

    stage.addEventListener("click", (event) => {
      if (!open || !PhoneLayoutQuery.matches || !helpEl.hidden) return;
      if (performance.now() < suppressStageClickUntil) return;
      if (event.target instanceof Element &&
          event.target.closest("button, a, .miv-mobile-controls, .miv-failed, .miv-help")) {
        return;
      }
      if (mobileFullscreen) {
        setMobileChromeHidden(!mobileChromeHidden);
        return;
      }
      if ((window.visualViewport?.scale ?? 1) <= 1.01) {
        setMobileFullscreen(true, { focus: true });
      }
    });

    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) close();
    });
    overlay.addEventListener("wheel", onWheel, { passive: false });
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("mouseup", onMouseUp, true);

    function handleViewportChange() {
      if (!open) return;
      if (mobileFullscreen && !PhoneLayoutQuery.matches) {
        setMobileFullscreen(false);
        return;
      }
      fitWindow();
      scheduleHud();
    }
    PhoneLayoutQuery.addEventListener("change", handleViewportChange);
    window.addEventListener("resize", handleViewportChange);
    window.addEventListener("orientationchange", handleViewportChange);
    window.visualViewport?.addEventListener("resize", handleViewportChange);
    document.addEventListener("fullscreenchange", handleViewportChange);

    // ---- public ----
    function openViewer(id) {
      refreshItems();
      if (!items.some((it) => it.id === id)) return false;
      if (!open) {
        restoreFocus = document.activeElement;
        clearPresentation();
        open = true;
        const startMobileFs = PhoneLayoutQuery.matches;
        mobileFullscreen = startMobileFs;
        overlay.classList.toggle("mobile-fullscreen", startMobileFs);
        setMobileChromeHidden(false);
        if (startMobileFs) {
          win.classList.remove("side-status");
          clearWindowGeometry();
        }
        overlay.hidden = false;
        document.body.classList.add("miv-open");
        addHistoryEntry();
        wheelAccumulator = 0;
      }
      select(id);
      win.focus({ preventScroll: true });
      return true;
    }

    function close() {
      if (!open) return;
      if (document.fullscreenElement === overlay) document.exitFullscreen();
      open = false;
      selection++;
      mobileFullscreen = false;
      overlay.classList.remove("mobile-fullscreen");
      setMobileChromeHidden(false);
      overlay.hidden = true;
      helpEl.hidden = true;
      document.body.classList.remove("miv-open");
      releaseHistoryEntry();
      clearPresentation();
      abortUnfinished();
      const wasId = currentId;
      currentId = null;
      onChange(items.find((it) => it.id === wasId) || null, false);
      const activeAfter = document.activeElement;
      const focusMovedByCaller = Boolean(
        activeAfter && activeAfter !== document.body && activeAfter !== overlay && !overlay.contains(activeAfter),
      );
      if (!focusMovedByCaller && restoreFocus && document.contains(restoreFocus) && typeof restoreFocus.focus === "function") {
        restoreFocus.focus({ preventScroll: true });
      }
      restoreFocus = null;
    }

    overlay.tabIndex = -1;

    return Object.freeze({
      open: openViewer,
      close,
      isOpen: () => open,
      currentId: () => currentId,
      refresh: () => {
        if (!open) return;
        refreshItems();
        const idx = currentIndex();
        if (idx >= 0) paintChrome(items[idx]);
        paintPlace();
        scheduleHud();
      },
      prefetch: (url) => { load(url, PreloadRadius + 1); },
    });
  }

  root.MultiImageViewer = Object.freeze({ create, PhoneLayoutQuery });
})(typeof globalThis === "object" ? globalThis : this);
