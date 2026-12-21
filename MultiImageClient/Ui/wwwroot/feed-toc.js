"use strict";

// Ultra-fast left-side Session Table of Contents for MultiImageClient.
// Steps chunk-by-chunk across image-making units (.job, .split-group,
// .rewrite-group, .describe-viz-group) in #jobs and expanded #archive-days
// without layout thrashing.
(() => {
  const OpenStorageKey = "multi-image-client.feed-toc-open.v1";
  const WidthStorageKey = "multi-image-client.feed-toc-width.v1";
  const DefaultWidthPx = 248;
  const MinWidthPx = 190;
  const MaxWidthPx = 420;
  const DesktopQuery = window.matchMedia("(min-width: 1180px)");

  const tocAside = document.getElementById("feed-toc");
  const tocBackdrop = document.getElementById("feed-toc-backdrop");
  const tocToggleBtn = document.getElementById("toc-toggle");
  const tocListEl = document.getElementById("feed-toc-list");
  const tocPosEl = document.getElementById("feed-toc-pos");
  const tocPrevBtn = document.getElementById("feed-toc-prev");
  const tocNextBtn = document.getElementById("feed-toc-next");
  const tocComposeBtn = document.getElementById("feed-toc-compose");
  const tocCloseBtn = document.getElementById("feed-toc-close");
  const tocResizeEl = document.getElementById("feed-toc-resize");

  const jobsEl = document.getElementById("jobs");
  const archiveDaysEl = document.getElementById("archive-days");
  const stage1ResultsEl = document.getElementById("stage1-results");
  const composerEl = document.getElementById("composer");
  const headerEl = document.querySelector("body > header");

  if (!tocAside || !tocListEl || !jobsEl) return;

  let chunks = []; // [{ key, el, kind, title, meta, thumbSrc, running, dayLabel, signature }]
  let activeIndex = -1;
  let lastRenderSignature = "";
  let refreshTimer = null;
  let refreshRaf = 0;
  let io = null;
  let observedElements = new Set();
  const visibleMap = new Map(); // el -> intersectionRatio
  let suppressIoUntil = 0;

  function isDesktop() {
    return DesktopQuery.matches;
  }

  function readStoredWidth() {
    try {
      const raw = Number.parseInt(localStorage.getItem(WidthStorageKey) || "", 10);
      if (Number.isFinite(raw) && raw >= MinWidthPx && raw <= MaxWidthPx) return raw;
    } catch {}
    return DefaultWidthPx;
  }

  function applyWidth(px, persist = false) {
    const clamped = Math.max(MinWidthPx, Math.min(MaxWidthPx, Math.round(px)));
    document.documentElement.style.setProperty("--toc-width", `${clamped}px`);
    if (persist) {
      try { localStorage.setItem(WidthStorageKey, String(clamped)); } catch {}
    }
  }

  function readInitialOpen() {
    try {
      const saved = localStorage.getItem(OpenStorageKey);
      if (saved === "1") return true;
      if (saved === "0") return false;
    } catch {}
    return isDesktop();
  }

  let tocOpen = readInitialOpen();

  function syncOpenState(persist = false) {
    const desktop = isDesktop();
    const actuallyOpen = tocOpen;
    tocAside.hidden = !actuallyOpen;
    document.body.classList.toggle("toc-open", actuallyOpen && desktop);
    if (tocBackdrop) {
      tocBackdrop.hidden = !(actuallyOpen && !desktop);
    }
    if (tocToggleBtn) {
      tocToggleBtn.setAttribute("aria-expanded", String(actuallyOpen));
      tocToggleBtn.classList.toggle("active", actuallyOpen);
    }
    if (persist) {
      try { localStorage.setItem(OpenStorageKey, actuallyOpen ? "1" : "0"); } catch {}
    }
    if (actuallyOpen) {
      scheduleRefresh(true);
    }
  }

  function setTocOpen(next, persist = true) {
    tocOpen = !!next;
    syncOpenState(persist);
  }

  function syncHeaderOffset() {
    if (!headerEl) return;
    const h = Math.round(headerEl.getBoundingClientRect().height);
    if (h > 20) {
      document.documentElement.style.setProperty("--header-height", `${h}px`);
    }
  }

  function isElementVisible(node) {
    if (!node || node.hidden) return false;
    if (node.classList.contains("night-hidden") || node.classList.contains("user-filter-hidden")) {
      return false;
    }
    return true;
  }

  function collapseWhitespace(text) {
    return String(text || "").replace(/\s+/g, " ").trim();
  }

  function truncate(text, maxChars) {
    const clean = collapseWhitespace(text);
    if (clean.length <= maxChars) return clean;
    return clean.slice(0, maxChars - 1).trimEnd() + "…";
  }

  function firstVisibleThumb(root) {
    const outputImg = root.querySelector(".cell-images img[src]");
    if (outputImg && outputImg.getAttribute("src")) return outputImg.getAttribute("src");
    const draftImg = root.querySelector(".stage1-visual-draft-img[src]");
    if (draftImg && draftImg.getAttribute("src")) return draftImg.getAttribute("src");
    const inputImg = root.querySelector(".job-input-thumb[src], .describe-viz-source-thumb[src]");
    if (inputImg && inputImg.getAttribute("src")) return inputImg.getAttribute("src");
    return "";
  }

  function describeChunk(el, dayLabel = "") {
    if (el === stage1ResultsEl) {
      const cards = [...el.querySelectorAll(".stage1-card")];
      const running = cards.some((c) => c.dataset.status === "running" || c.classList.contains("is-running"));
      const firstSrc = cards[0]?.querySelector(".stage1-card-source")?.textContent || "Text / visual draft tray";
      const thumbSrc = firstVisibleThumb(el);
      const title = truncate(firstSrc.replace(/^source:\s*/i, ""), 62) || "In-progress drafting";
      const meta = `${cards.length} draft card${cards.length === 1 ? "" : "s"}`;
      return {
        key: "stage1-tray",
        el,
        kind: "tray",
        badge: running ? "running" : "tray",
        title,
        meta,
        thumbSrc,
        running,
        dayLabel: "",
      };
    }

    if (el.classList.contains("split-group")) {
      const visibleParts = [...el.querySelectorAll(".job")].filter(isElementVisible);
      if (visibleParts.length === 0) return null;
      const groupId = el.dataset.splitGroup || el.id || `split-${visibleParts[0].dataset.jobId || ""}`;
      const srcText =
        el.querySelector(".split-group-source-text")?.textContent
        || el.querySelector(".job-prompt")?.textContent
        || "Split series";
      const mediaCount = el.querySelectorAll(".cell-images img, .cell-images video").length;
      const running = visibleParts.some((p) => p.dataset.state !== "done");
      const timeText = visibleParts[0].querySelector(".job-created")?.textContent || "";
      const metaParts = [`${visibleParts.length} parts`];
      if (mediaCount > 0) metaParts.push(`${mediaCount} img${mediaCount === 1 ? "" : "s"}`);
      if (timeText) metaParts.push(timeText);
      return {
        key: `split:${groupId}`,
        el,
        kind: "split",
        badge: `split ×${visibleParts.length}`,
        title: truncate(srcText, 64) || "Split series",
        meta: metaParts.join(" · "),
        thumbSrc: firstVisibleThumb(el),
        running,
        dayLabel,
      };
    }

    if (el.classList.contains("rewrite-group")) {
      const visibleJobs = [...el.querySelectorAll(".job")].filter(isElementVisible);
      if (visibleJobs.length === 0) return null;
      const groupId = el.dataset.rewriteGroup || `rw-${visibleJobs[0].dataset.jobId || ""}`;
      const srcText =
        el.querySelector(".rewrite-source-text")?.textContent
        || visibleJobs[0].querySelector(".job-prompt")?.textContent
        || "Rewrite comparison";
      const hasVisual = !!el.querySelector(".job-visual-wip-slot");
      const mediaCount = el.querySelectorAll(".cell-images img, .cell-images video").length;
      const running = visibleJobs.some((j) => j.dataset.state !== "done");
      const timeText = visibleJobs[0].querySelector(".job-created")?.textContent || "";
      const metaParts = [`${visibleJobs.length} writers`];
      if (mediaCount > 0) metaParts.push(`${mediaCount} img${mediaCount === 1 ? "" : "s"}`);
      if (timeText) metaParts.push(timeText);
      return {
        key: `rw:${groupId}`,
        el,
        kind: "rewrite-group",
        badge: hasVisual ? `visual ×${visibleJobs.length}` : `rewrite ×${visibleJobs.length}`,
        title: truncate(srcText, 64) || "Rewrite comparison",
        meta: metaParts.join(" · "),
        thumbSrc: firstVisibleThumb(el),
        running,
        dayLabel,
      };
    }

    if (el.classList.contains("describe-viz-group")) {
      const visibleJobs = [...el.querySelectorAll(".job")].filter(isElementVisible);
      if (visibleJobs.length === 0) return null;
      const groupId = el.dataset.describeVizGroup || `dv-${visibleJobs[0].dataset.jobId || ""}`;
      const mediaCount = el.querySelectorAll(".cell-images img, .cell-images video").length;
      const running = visibleJobs.some((j) => j.dataset.state !== "done");
      const timeText = visibleJobs[0].querySelector(".job-created")?.textContent || "";
      const metaParts = [`${visibleJobs.length} visualizers`];
      if (mediaCount > 0) metaParts.push(`${mediaCount} img${mediaCount === 1 ? "" : "s"}`);
      if (timeText) metaParts.push(timeText);
      return {
        key: `dv:${groupId}`,
        el,
        kind: "describe-viz",
        badge: "describe→viz",
        title: "Describe → Visualize",
        meta: metaParts.join(" · "),
        thumbSrc: firstVisibleThumb(el),
        running,
        dayLabel,
      };
    }

    if (el.classList.contains("job")) {
      if (!isElementVisible(el)) return null;
      const jobId = el.dataset.jobId || "";
      const sourceText = el.querySelector(".rewrite-source-text")?.textContent || "";
      const promptText = el.querySelector(".job-prompt")?.textContent || "";
      const rawTitle = sourceText || promptText || `Job ${jobId}`;
      const mediaCount = el.querySelectorAll(".cell-images img, .cell-images video").length;
      const hasVideo = !!el.querySelector(".cell-images video");
      const hasDescribe = !!el.querySelector(".cell-describe");
      const wipHead = el.querySelector(".job-visual-wip-head strong")?.textContent || "";
      const hasVisual = !!el.querySelector(".job-visual-wip-slot");
      const hasRewrite = !!el.querySelector(".job-rewrite-banner");
      const running = el.dataset.state !== "done";
      const timeText = el.querySelector(".job-created")?.textContent || "";

      let badge = "gen";
      if (hasVisual) {
        const m = wipHead.match(/\((\d+)\s+round/);
        badge = m ? `visual ${m[1]}r` : "visual";
      } else if (hasRewrite) {
        badge = "rewrite";
      } else if (hasVideo) {
        badge = "video";
      } else if (hasDescribe && mediaCount === 0) {
        badge = "describe";
      }

      const metaParts = [];
      if (mediaCount > 0) {
        metaParts.push(`${mediaCount} ${hasVideo && mediaCount === 1 ? "vid" : (mediaCount === 1 ? "img" : "imgs")}`);
      } else if (running) {
        metaParts.push("running…");
      }
      if (timeText) metaParts.push(timeText);
      return {
        key: `job:${jobId}`,
        el,
        kind: "job",
        badge,
        title: truncate(rawTitle, 64) || `Job ${jobId}`,
        meta: metaParts.join(" · "),
        thumbSrc: firstVisibleThumb(el),
        running,
        dayLabel,
      };
    }

    return null;
  }

  function collectVisibleChunks() {
    const out = [];
    if (stage1ResultsEl && !stage1ResultsEl.hidden && stage1ResultsEl.querySelector(".stage1-card")) {
      const trayItem = describeChunk(stage1ResultsEl, "");
      if (trayItem) out.push(trayItem);
    }

    const favoritesGallery = document.getElementById("favorites-gallery");
    if (favoritesGallery && !favoritesGallery.hidden) {
      return out;
    }

    for (const child of jobsEl.children) {
      if (!isElementVisible(child)) continue;
      const item = describeChunk(child, "");
      if (item) out.push(item);
    }

    if (archiveDaysEl && !document.getElementById("archive")?.hidden) {
      for (const dayWrap of archiveDaysEl.querySelectorAll(":scope > .archive-day")) {
        const dayContainer = dayWrap.querySelector(":scope > .archive-day-jobs");
        if (!dayContainer || dayContainer.hidden || dayContainer.childElementCount === 0) continue;
        const dayBtn = dayWrap.querySelector(":scope > .archive-day-toggle");
        const dayLabel = collapseWhitespace(dayBtn?.textContent || dayWrap.dataset.day || "Archive").replace(/\s*\(\d+.*\)$/, "");
        for (const child of dayContainer.children) {
          if (!isElementVisible(child)) continue;
          const item = describeChunk(child, dayLabel);
          if (item) out.push(item);
        }
      }
    }

    return out;
  }

  function computeHeaderBottom() {
    if (!headerEl) return 54;
    return Math.round(headerEl.getBoundingClientRect().bottom);
  }

  function findClosestChunkIndexToViewport() {
    if (chunks.length === 0) return -1;
    const anchorY = computeHeaderBottom() + 20;
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < chunks.length; i++) {
      const rect = chunks[i].el.getBoundingClientRect();
      // If viewport anchor line is inside this chunk, pick it immediately.
      if (rect.top <= anchorY && rect.bottom >= anchorY) {
        return i;
      }
      const dist = Math.abs(rect.top - anchorY);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  function updateActiveUi(nextIdx, scrollTocIntoView = false) {
    activeIndex = nextIdx;
    const buttons = tocListEl.querySelectorAll(".toc-item");
    for (let i = 0; i < buttons.length; i++) {
      const isCurrent = i === activeIndex;
      buttons[i].classList.toggle("is-active", isCurrent);
      if (isCurrent) {
        buttons[i].setAttribute("aria-current", "true");
        if (scrollTocIntoView) {
          buttons[i].scrollIntoView({ block: "nearest", behavior: "instant" });
        }
      } else {
        buttons[i].removeAttribute("aria-current");
      }
    }
    if (tocPosEl) {
      tocPosEl.textContent = chunks.length === 0
        ? "0"
        : `${Math.max(1, activeIndex + 1)} / ${chunks.length}`;
    }
    if (tocPrevBtn) tocPrevBtn.disabled = chunks.length === 0 || activeIndex <= 0;
    if (tocNextBtn) tocNextBtn.disabled = chunks.length === 0 || activeIndex >= chunks.length - 1;
  }

  function jumpToChunk(index) {
    if (chunks.length === 0) return;
    const clamped = Math.max(0, Math.min(chunks.length - 1, index));
    const target = chunks[clamped];
    if (!target || !target.el.isConnected) {
      refreshNow();
      return;
    }
    const headerBottom = computeHeaderBottom();
    const targetTop = Math.max(0, Math.round(target.el.getBoundingClientRect().top + window.scrollY - headerBottom - 10));
    suppressIoUntil = performance.now() + 260;
    window.scrollTo({ top: targetTop, behavior: "instant" });
    updateActiveUi(clamped, true);

    target.el.classList.remove("toc-jump-flash");
    void target.el.offsetWidth;
    target.el.classList.add("toc-jump-flash");
    window.setTimeout(() => target.el.classList.remove("toc-jump-flash"), 700);

    if (!isDesktop()) {
      setTocOpen(false, false);
    }
  }

  function stepChunk(delta) {
    if (chunks.length === 0) {
      refreshNow();
      if (chunks.length === 0) return;
    }
    const current = findClosestChunkIndexToViewport();
    const next = current + delta;
    if (next < 0) {
      if (composerEl) {
        suppressIoUntil = performance.now() + 260;
        window.scrollTo({ top: 0, behavior: "instant" });
        updateActiveUi(0, true);
      }
      return;
    }
    jumpToChunk(Math.min(chunks.length - 1, next));
  }

  function rebuildIntersectionObserver() {
    if (io) {
      io.disconnect();
      visibleMap.clear();
      observedElements.clear();
    }
    if (typeof IntersectionObserver !== "function" || chunks.length === 0) return;
    io = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) visibleMap.set(entry.target, entry.intersectionRatio);
        else visibleMap.delete(entry.target);
      }
      if (performance.now() < suppressIoUntil) return;
      const idx = findClosestChunkIndexToViewport();
      if (idx !== activeIndex) updateActiveUi(idx, tocOpen);
    }, {
      rootMargin: "-64px 0px -55% 0px",
      threshold: [0, 0.1, 0.4],
    });
    for (const c of chunks) {
      io.observe(c.el);
      observedElements.add(c.el);
    }
  }

  function renderTocList() {
    const nextSig = chunks
      .map((c) => `${c.key}|${c.badge}|${c.title}|${c.meta}|${c.thumbSrc}|${c.running ? 1 : 0}|${c.dayLabel}`)
      .join("\n");
    if (nextSig === lastRenderSignature) {
      const idx = findClosestChunkIndexToViewport();
      if (idx !== activeIndex) updateActiveUi(idx, false);
      return;
    }
    lastRenderSignature = nextSig;

    const frag = document.createDocumentFragment();
    if (chunks.length === 0) {
      const empty = document.createElement("div");
      empty.className = "toc-empty";
      empty.textContent = "No sessions in view yet.";
      frag.appendChild(empty);
    } else {
      let lastDay = "";
      chunks.forEach((c, idx) => {
        if (c.dayLabel && c.dayLabel !== lastDay) {
          lastDay = c.dayLabel;
          const divider = document.createElement("div");
          divider.className = "toc-day-divider";
          divider.textContent = c.dayLabel;
          frag.appendChild(divider);
        }
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "toc-item";
        btn.dataset.tocIndex = String(idx);
        btn.title = `${c.title}\n${c.meta}`;

        const thumbWrap = document.createElement("span");
        thumbWrap.className = "toc-thumb-wrap";
        if (c.thumbSrc) {
          const img = document.createElement("img");
          img.className = "toc-thumb";
          img.src = c.thumbSrc;
          img.alt = "";
          img.loading = "lazy";
          img.decoding = "async";
          thumbWrap.appendChild(img);
        } else {
          const dot = document.createElement("span");
          dot.className = c.running ? "toc-thumb-dot is-running" : "toc-thumb-dot";
          dot.textContent = String(idx + 1);
          thumbWrap.appendChild(dot);
        }

        const textCol = document.createElement("span");
        textCol.className = "toc-text";

        const titleEl = document.createElement("span");
        titleEl.className = "toc-title";
        titleEl.textContent = c.title;

        const metaRow = document.createElement("span");
        metaRow.className = "toc-meta";
        const badgeEl = document.createElement("span");
        badgeEl.className = c.running ? "toc-badge is-running" : "toc-badge";
        badgeEl.textContent = c.badge;
        const metaText = document.createElement("span");
        metaText.className = "toc-meta-text";
        metaText.textContent = c.meta;
        metaRow.append(badgeEl, metaText);

        textCol.append(titleEl, metaRow);
        btn.append(thumbWrap, textCol);
        btn.addEventListener("click", () => jumpToChunk(idx));
        frag.appendChild(btn);
      });
    }

    tocListEl.replaceChildren(frag);
    rebuildIntersectionObserver();
    updateActiveUi(findClosestChunkIndexToViewport(), false);
  }

  function refreshNow() {
    refreshTimer = null;
    refreshRaf = 0;
    chunks = collectVisibleChunks();
    renderTocList();
  }

  function scheduleRefresh(immediate = false) {
    if (immediate) {
      if (refreshTimer) { window.clearTimeout(refreshTimer); refreshTimer = null; }
      if (!refreshRaf) refreshRaf = window.requestAnimationFrame(refreshNow);
      return;
    }
    if (refreshTimer) return;
    refreshTimer = window.setTimeout(() => {
      refreshTimer = null;
      if (!refreshRaf) refreshRaf = window.requestAnimationFrame(refreshNow);
    }, 120);
  }

  // Controls
  if (tocToggleBtn) {
    tocToggleBtn.addEventListener("click", () => setTocOpen(!tocOpen, true));
  }
  if (tocCloseBtn) {
    tocCloseBtn.addEventListener("click", () => setTocOpen(false, true));
  }
  if (tocBackdrop) {
    tocBackdrop.addEventListener("click", () => setTocOpen(false, false));
  }
  if (tocPrevBtn) {
    tocPrevBtn.addEventListener("click", () => stepChunk(-1));
  }
  if (tocNextBtn) {
    tocNextBtn.addEventListener("click", () => stepChunk(1));
  }
  if (tocComposeBtn) {
    tocComposeBtn.addEventListener("click", () => {
      suppressIoUntil = performance.now() + 260;
      window.scrollTo({ top: 0, behavior: "instant" });
      if (!isDesktop()) setTocOpen(false, false);
    });
  }

  // Drag resize handle
  if (tocResizeEl) {
    let dragging = false;
    tocResizeEl.addEventListener("pointerdown", (e) => {
      if (!isDesktop()) return;
      dragging = true;
      tocResizeEl.setPointerCapture(e.pointerId);
      document.body.classList.add("toc-resizing");
      e.preventDefault();
    });
    tocResizeEl.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      applyWidth(e.clientX, false);
    });
    const endDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      document.body.classList.remove("toc-resizing");
      applyWidth(e.clientX, true);
    };
    tocResizeEl.addEventListener("pointerup", endDrag);
    tocResizeEl.addEventListener("pointercancel", () => {
      dragging = false;
      document.body.classList.remove("toc-resizing");
    });
    tocResizeEl.addEventListener("dblclick", () => applyWidth(DefaultWidthPx, true));
  }

  // Fast keyboard stepping: `[` previous chunk, `]` next chunk.
  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Escape" && tocOpen && !isDesktop()) {
      setTocOpen(false, false);
      return;
    }
    if (e.key !== "[" && e.key !== "]") return;
    const active = document.activeElement;
    if (active && (
      active.tagName === "INPUT"
      || active.tagName === "TEXTAREA"
      || active.tagName === "SELECT"
      || active.isContentEditable
    )) {
      return;
    }
    const viewer = document.getElementById("image-viewer");
    if (viewer && !viewer.hidden) return;
    if (document.querySelector("dialog[open]")) return;
    e.preventDefault();
    stepChunk(e.key === "]" ? 1 : -1);
  });

  // Watch DOM changes in feed containers
  const observer = new MutationObserver(() => scheduleRefresh(false));
  const observeOpts = {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["class", "hidden", "src", "data-state"],
  };
  observer.observe(jobsEl, observeOpts);
  if (archiveDaysEl) observer.observe(archiveDaysEl, observeOpts);
  if (stage1ResultsEl) observer.observe(stage1ResultsEl, observeOpts);
  const favGallery = document.getElementById("favorites-gallery");
  if (favGallery) observer.observe(favGallery, { attributes: true, attributeFilter: ["hidden"] });

  if (headerEl && typeof ResizeObserver === "function") {
    new ResizeObserver(syncHeaderOffset).observe(headerEl);
  }
  DesktopQuery.addEventListener("change", () => syncOpenState(false));

  applyWidth(readStoredWidth(), false);
  syncHeaderOffset();
  syncOpenState(false);
  scheduleRefresh(true);

  window.FeedToc = {
    refresh: () => scheduleRefresh(true),
    step: stepChunk,
    jumpTo: jumpToChunk,
    setOpen: setTocOpen,
  };
})();
