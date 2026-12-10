"use strict";

(() => {
  const $ = (id) => document.getElementById(id);

  const state = {
    filter: "unread",
    drops: [],
    ideas: [],
    unreadCount: 0,
    totalCount: 0,
    lovedCount: 0,
    pageIndexByDrop: new Map(),
    viewModeByDrop: new Map(), // "page" | "all"
    openNoteDrops: new Set(),
    openReplyDrops: new Set(),
    showAllIdeas: false,
    lightbox: {
      open: false,
      dropId: null,
      pageIndex: 0,
      generation: 0,
    },
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  async function readApiResponse(resp) {
    let rawText = "";
    try {
      rawText = await resp.text();
    } catch {
      rawText = "";
    }
    const trimmed = rawText.trim();
    if (trimmed.length > 0) {
      try {
        const parsed = JSON.parse(trimmed);
        return {
          ok: resp.ok,
          status: resp.status,
          json: parsed,
          error: typeof parsed?.error === "string" ? parsed.error : "",
          code: typeof parsed?.code === "string" ? parsed.code : "",
        };
      } catch {
        // Non-JSON proxy or HTML error page
      }
    }
    return {
      ok: resp.ok,
      status: resp.status,
      json: null,
      error: resp.ok ? "" : (trimmed.slice(0, 180) || `HTTP ${resp.status}`),
      code: "",
    };
  }

  async function apiGet(path) {
    const resp = await fetch(path, { cache: "no-store" });
    if (resp.status === 401) { location.reload(); return null; }
    const parsed = await readApiResponse(resp);
    if (!parsed.ok) {
      throw new Error(parsed.error || `Request failed (${parsed.status}).`);
    }
    return parsed.json;
  }

  async function apiPost(path, payload) {
    const resp = await fetch(path, {
      method: "POST",
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        "X-Mic-Manage": "1",
      },
      body: payload ? JSON.stringify(payload) : "{}",
    });
    if (resp.status === 401) { location.reload(); return null; }
    const parsed = await readApiResponse(resp);
    if (!parsed.ok) {
      throw new Error(parsed.error || `Request failed (${parsed.status}).`);
    }
    return parsed.json;
  }

  function showError(msg) {
    const box = $("studio-error");
    $("studio-error-text").textContent = msg || "Failed to load studio.";
    box.hidden = false;
  }

  function clearError() {
    $("studio-error").hidden = true;
    $("studio-error-text").textContent = "";
  }

  function formatRelTime(isoUtc) {
    if (!isoUtc) return "";
    const ms = Date.parse(isoUtc);
    if (!Number.isFinite(ms)) return isoUtc;
    const diffSec = Math.round((Date.now() - ms) / 1000);
    if (diffSec < 90) return "just now";
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
    return `${Math.floor(diffSec / 86400)}d ago`;
  }

  function updateFilterLabels() {
    $("filter-unread").textContent = `Unread (${state.unreadCount})`;
    $("filter-all").textContent = `All (${state.totalCount})`;
    $("filter-loved").textContent = `Loved (${state.lovedCount})`;
    for (const btn of document.querySelectorAll(".studio-filter-bar [data-filter]")) {
      btn.classList.toggle("active", btn.dataset.filter === state.filter);
    }
  }

  function renderIdeas() {
    const listEl = $("studio-ideas-list");
    const toggleBtn = $("studio-ideas-toggle");
    const ideas = state.ideas || [];
    if (ideas.length === 0) {
      listEl.hidden = true;
      toggleBtn.hidden = true;
      return;
    }
    const queuedCount = ideas.filter((i) => i.status === "queued").length;
    toggleBtn.hidden = false;
    toggleBtn.textContent = queuedCount > 0 ? `${queuedCount} queued · ${ideas.length} total` : `${ideas.length} recent ideas`;
    toggleBtn.setAttribute("aria-expanded", String(state.showAllIdeas));

    const visible = state.showAllIdeas ? ideas : ideas.filter((i) => i.status === "queued");
    if (visible.length === 0) {
      listEl.hidden = true;
      return;
    }
    listEl.hidden = false;
    const rows = visible.map((idea) => {
      const row = el("div", "studio-idea-row");
      const badge = el("span", `studio-pill ${idea.status === "queued" ? "queued" : "consumed"}`, idea.status === "queued" ? "queued" : "made");
      const body = el("div");
      body.style.flex = "1";
      body.textContent = idea.body;
      row.append(badge, body);
      if (idea.consumedByDropId) {
        const jump = el("button", "studio-btn", "view");
        jump.type = "button";
        jump.style.minHeight = "28px";
        jump.style.padding = "2px 8px";
        jump.addEventListener("click", () => scrollToDrop(idea.consumedByDropId));
        row.append(jump);
      }
      return row;
    });
    listEl.replaceChildren(...rows);
  }

  async function scrollToDrop(dropId) {
    let target = document.getElementById(`drop-${dropId}`);
    if (!target && state.filter !== "all") {
      state.filter = "all";
      await loadDrops();
      target = document.getElementById(`drop-${dropId}`);
    }
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  async function markDropSeen(drop) {
    if (drop.seenAtUtc) return;
    const res = await apiPost(`api/admin/studio/drops/${encodeURIComponent(drop.id)}/seen`);
    if (!res) return;
    drop.seenAtUtc = res.seenAtUtc || new Date().toISOString();
    state.unreadCount = typeof res.unreadCount === "number" ? res.unreadCount : Math.max(0, state.unreadCount - 1);
    updateFilterLabels();
    renderDrops();
  }

  function openLightbox(dropId, pageIndex) {
    const drop = state.drops.find((d) => d.id === dropId);
    if (!drop || !drop.pages?.length) return;
    const clamped = Math.max(0, Math.min(pageIndex, drop.pages.length - 1));
    state.lightbox.open = true;
    state.lightbox.dropId = dropId;
    state.lightbox.pageIndex = clamped;
    $("studio-lightbox").hidden = false;
    renderLightboxFrame();
    if (clamped === drop.pages.length - 1 && !drop.seenAtUtc) {
      markDropSeen(drop).catch((err) => showError(err.message));
    }
  }

  function closeLightbox() {
    state.lightbox.generation += 1;
    state.lightbox.open = false;
    state.lightbox.dropId = null;
    const img = $("studio-lightbox-img");
    img.onload = null;
    img.onerror = null;
    img.removeAttribute("src");
    img.alt = "";
    $("studio-lightbox-meta").textContent = "";
    $("studio-lightbox-counter").textContent = "";
    $("studio-lightbox").hidden = true;
  }

  function renderLightboxFrame() {
    const lb = state.lightbox;
    if (!lb.open) return;
    const drop = state.drops.find((d) => d.id === lb.dropId);
    if (!drop || !drop.pages?.length) { closeLightbox(); return; }
    const total = drop.pages.length;
    const idx = Math.max(0, Math.min(lb.pageIndex, total - 1));
    lb.pageIndex = idx;
    const page = drop.pages[idx];

    // Atomic clear before loading new target (atomic-preloading-viewers rule)
    const gen = ++lb.generation;
    const img = $("studio-lightbox-img");
    img.onload = null;
    img.onerror = null;
    img.removeAttribute("src");
    img.alt = "";
    $("studio-lightbox-meta").textContent = page.title ? `${drop.title} — ${page.title}` : drop.title;
    $("studio-lightbox-counter").textContent = total > 1 ? `Page ${idx + 1} / ${total}` : drop.styleLabel;
    $("studio-lightbox-prev").disabled = idx <= 0;
    $("studio-lightbox-next").disabled = idx >= total - 1;

    const loader = new Image();
    loader.onload = () => {
      if (lb.generation !== gen || !lb.open) return;
      img.src = loader.src;
      img.alt = page.title || drop.title;
    };
    loader.onerror = () => {
      if (lb.generation !== gen || !lb.open) return;
      img.alt = "Failed to load image.";
      showError(`Could not load image for ${drop.title}.`);
    };
    loader.src = page.imageUrl;

    // Preload adjacent pages quietly
    for (const adj of [idx + 1, idx - 1]) {
      if (adj >= 0 && adj < total) {
        const pre = new Image();
        pre.src = drop.pages[adj].imageUrl;
      }
    }
  }

  function stepLightbox(delta) {
    const drop = state.drops.find((d) => d.id === state.lightbox.dropId);
    if (!drop) return;
    const nextIdx = state.lightbox.pageIndex + delta;
    if (nextIdx < 0 || nextIdx >= drop.pages.length) return;
    state.lightbox.pageIndex = nextIdx;
    renderLightboxFrame();
    if (nextIdx === drop.pages.length - 1 && !drop.seenAtUtc) {
      markDropSeen(drop).catch((err) => showError(err.message));
    }
  }

  function bindSwipe(element, onLeft, onRight) {
    let startX = 0;
    let startY = 0;
    element.addEventListener("touchstart", (e) => {
      if (e.touches.length !== 1) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
    }, { passive: true });
    element.addEventListener("touchend", (e) => {
      if (e.changedTouches.length !== 1) return;
      const dx = e.changedTouches[0].clientX - startX;
      const dy = e.changedTouches[0].clientY - startY;
      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        if (dx < 0) onLeft();
        else onRight();
      }
    }, { passive: true });
  }

  function renderDropCard(drop) {
    const card = el("article", `studio-drop${drop.seenAtUtc ? "" : " is-unread"}`);
    card.id = `drop-${drop.id}`;

    const head = el("div", "studio-drop-head");
    const titleRow = el("div", "studio-drop-title-row");
    const titleEl = el("h2", "studio-drop-title", drop.title);
    titleRow.append(titleEl);
    if (!drop.seenAtUtc) {
      titleRow.append(el("span", "studio-pill unread", "new"));
    }

    const meta = el("div", "studio-drop-meta");
    const pagesCount = drop.pages?.length || 1;
    meta.append(el("span", "studio-pill", drop.kind === "comic" ? `comic · ${pagesCount}p` : "single"));
    meta.append(el("span", "studio-pill", drop.mode));
    meta.append(el("span", "studio-pill", drop.styleLabel));
    meta.append(el("span", "studio-pill", drop.authorModel));
    if (drop.imageModels?.length) {
      meta.append(el("span", "studio-pill", drop.imageModels.join(", ")));
    }
    meta.append(el("span", null, formatRelTime(drop.createdAtUtc)));
    head.append(titleRow, meta);
    card.append(head);

    const isMultiPage = pagesCount > 1;
    const viewMode = state.viewModeByDrop.get(drop.id) || "page";

    if (!isMultiPage) {
      const p = drop.pages[0];
      const img = el("img", "studio-media-img");
      img.src = p.imageUrl;
      img.alt = drop.title;
      img.loading = "lazy";
      img.addEventListener("click", () => openLightbox(drop.id, 0));
      card.append(img);
    } else {
      const currentIdx = Math.max(0, Math.min(state.pageIndexByDrop.get(drop.id) || 0, pagesCount - 1));
      state.pageIndexByDrop.set(drop.id, currentIdx);

      const comicBar = el("div", "studio-comic-bar");
      const currentPage = drop.pages[currentIdx];
      const pageLabel = viewMode === "all"
        ? `All ${pagesCount} pages`
        : `Page ${currentIdx + 1} of ${pagesCount}${currentPage.title ? ` · ${currentPage.title}` : ""}`;
      comicBar.append(el("strong", null, pageLabel));

      const modeToggle = el("button", "studio-btn", viewMode === "all" ? "Page view" : "All pages");
      modeToggle.type = "button";
      modeToggle.style.minHeight = "32px";
      modeToggle.style.padding = "4px 10px";
      modeToggle.addEventListener("click", () => {
        const nextMode = viewMode === "all" ? "page" : "all";
        state.viewModeByDrop.set(drop.id, nextMode);
        renderDrops();
        if (nextMode === "all" && !drop.seenAtUtc) {
          markDropSeen(drop).catch((err) => showError(err.message));
        }
      });
      comicBar.append(modeToggle);
      card.append(comicBar);

      if (viewMode === "all") {
        const allWrap = el("div", "studio-all-pages");
        drop.pages.forEach((p, idx) => {
          const frame = el("div", "studio-page-frame");
          frame.append(el("div", "studio-page-caption", `Page ${idx + 1}${p.title ? ` · ${p.title}` : ""}`));
          const img = el("img", "studio-media-img");
          img.src = p.imageUrl;
          img.alt = p.title || `${drop.title} page ${idx + 1}`;
          img.loading = "lazy";
          img.addEventListener("click", () => openLightbox(drop.id, idx));
          frame.append(img);
          allWrap.append(frame);
        });
        card.append(allWrap);
      } else {
        const stage = el("div", "studio-comic-stage");
        const img = el("img", "studio-media-img");
        img.src = currentPage.imageUrl;
        img.alt = currentPage.title || `${drop.title} page ${currentIdx + 1}`;
        img.addEventListener("click", () => openLightbox(drop.id, currentIdx));
        const stepPage = (delta) => {
          const next = currentIdx + delta;
          if (next < 0 || next >= pagesCount) return;
          state.pageIndexByDrop.set(drop.id, next);
          renderDrops();
          if (next === pagesCount - 1 && !drop.seenAtUtc) {
            markDropSeen(drop).catch((err) => showError(err.message));
          }
        };
        bindSwipe(stage, () => stepPage(1), () => stepPage(-1));
        stage.append(img);
        card.append(stage);

        const nav = el("div", "studio-comic-nav");
        const prevBtn = el("button", "studio-btn", "Prev page");
        prevBtn.type = "button";
        prevBtn.disabled = currentIdx <= 0;
        prevBtn.addEventListener("click", () => stepPage(-1));

        const nextBtn = el("button", "studio-btn studio-btn-primary", currentIdx >= pagesCount - 1 ? "End" : "Next page");
        nextBtn.type = "button";
        nextBtn.disabled = currentIdx >= pagesCount - 1;
        nextBtn.addEventListener("click", () => stepPage(1));

        nav.append(prevBtn, el("span", null, `${currentIdx + 1} / ${pagesCount}`), nextBtn);
        card.append(nav);

        if (currentIdx + 1 < pagesCount) {
          const pre = new Image();
          pre.src = drop.pages[currentIdx + 1].imageUrl;
        }
      }
    }

    const actions = el("div", "studio-actions");
    const loveBtn = el("button", `studio-btn${drop.rating === "love" ? " loved" : ""}`, drop.rating === "love" ? "Loved" : "Love");
    loveBtn.type = "button";
    loveBtn.setAttribute("aria-pressed", String(drop.rating === "love"));
    loveBtn.addEventListener("click", () => setRating(drop, drop.rating === "love" ? "" : "love"));

    const mehBtn = el("button", `studio-btn${drop.rating === "meh" ? " mehed" : ""}`, drop.rating === "meh" ? "Mehed" : "Meh");
    mehBtn.type = "button";
    mehBtn.setAttribute("aria-pressed", String(drop.rating === "meh"));
    mehBtn.addEventListener("click", () => setRating(drop, drop.rating === "meh" ? "" : "meh"));

    actions.append(loveBtn, mehBtn);

    if (!drop.seenAtUtc) {
      const seenBtn = el("button", "studio-btn", "Mark seen");
      seenBtn.type = "button";
      seenBtn.addEventListener("click", () => markDropSeen(drop).catch((err) => showError(err.message)));
      actions.append(seenBtn);
    }

    const replyCount = drop.replies?.length || 0;
    const replyOpen = state.openReplyDrops.has(drop.id);
    const replyBtn = el("button", `studio-btn${replyOpen ? " active" : ""}`, replyCount > 0 ? `Reply (${replyCount})` : "Reply");
    replyBtn.type = "button";
    replyBtn.setAttribute("aria-expanded", String(replyOpen));
    replyBtn.addEventListener("click", () => {
      if (replyOpen) state.openReplyDrops.delete(drop.id);
      else state.openReplyDrops.add(drop.id);
      renderDrops();
    });

    const noteOpen = state.openNoteDrops.has(drop.id);
    const noteBtn = el("button", `studio-btn${noteOpen ? " active" : ""}`, "Studio note");
    noteBtn.type = "button";
    noteBtn.setAttribute("aria-expanded", String(noteOpen));
    noteBtn.addEventListener("click", () => {
      if (noteOpen) state.openNoteDrops.delete(drop.id);
      else {
        state.openNoteDrops.add(drop.id);
        if (!drop.seenAtUtc) markDropSeen(drop).catch((err) => showError(err.message));
      }
      renderDrops();
    });

    actions.append(replyBtn, noteBtn);
    card.append(actions);

    if (replyOpen) {
      card.append(renderReplyDrawer(drop));
    }
    if (noteOpen) {
      card.append(renderNoteDrawer(drop));
    }

    return card;
  }

  function renderReplyDrawer(drop) {
    const drawer = el("div", "studio-drawer");
    if (drop.replies?.length) {
      for (const r of drop.replies) {
        const item = el("div", "studio-reply-item");
        const meta = el("div", "studio-drop-meta");
        meta.style.marginBottom = "4px";
        meta.append(el("span", "studio-pill", formatRelTime(r.createdAtUtc)));
        if (r.consumedAtUtc) meta.append(el("span", "studio-pill consumed", "seen by overseer"));
        item.append(meta, el("div", null, r.body));
        drawer.append(item);
      }
    }
    const ta = el("textarea", "studio-textarea");
    ta.maxLength = 4000;
    ta.placeholder = "Reply or riff on this drop (Overseer picks this up for future pieces)...";
    const row = el("div", "studio-idea-actions");
    const sendBtn = el("button", "studio-btn studio-btn-primary", "Send reply");
    sendBtn.type = "button";
    const status = el("span", "studio-status-inline");
    sendBtn.addEventListener("click", async () => {
      const text = ta.value.trim();
      if (!text) { status.className = "studio-status-inline err"; status.textContent = "Enter a reply first."; return; }
      sendBtn.disabled = true;
      status.textContent = "Sending...";
      try {
        const res = await apiPost(`api/admin/studio/drops/${encodeURIComponent(drop.id)}/reply`, { body: text });
        if (!res) return;
        drop.replies = [...(drop.replies || []), res.reply];
        if (!drop.seenAtUtc) drop.seenAtUtc = new Date().toISOString();
        if (typeof res.unreadCount === "number") state.unreadCount = res.unreadCount;
        updateFilterLabels();
        renderDrops();
      } catch (err) {
        status.className = "studio-status-inline err";
        status.textContent = err.message;
      } finally {
        sendBtn.disabled = false;
      }
    });
    row.append(sendBtn, status);
    drawer.append(ta, row);
    return drawer;
  }

  function renderNoteDrawer(drop) {
    const drawer = el("div", "studio-drawer");
    if (drop.studioNote) {
      drawer.append(el("p", "studio-note-body", drop.studioNote));
    }
    if (drop.sparks?.length) {
      const sparksRow = el("div", "studio-drop-meta");
      sparksRow.style.marginBottom = "10px";
      sparksRow.append(el("strong", null, "Sparks:"));
      for (const s of drop.sparks) {
        sparksRow.append(el("span", "studio-pill", s));
      }
      drawer.append(sparksRow);
    }
    const details = el("div", "studio-drop-meta");
    details.style.marginBottom = "10px";
    if (drop.splitWriterModel) details.append(el("span", "studio-pill", `split: ${drop.splitWriterModel}`));
    if (typeof drop.estimatedCostUsd === "number") {
      details.append(el("span", "studio-pill", `est. $${drop.estimatedCostUsd.toFixed(3)}`));
    }
    drawer.append(details);

    const promptText = drop.sourcePrompt || drop.pages?.[0]?.prompt || "";
    if (promptText) {
      drawer.append(el("strong", null, drop.kind === "comic" ? "Source premise" : "Prompt"));
      drawer.append(el("pre", "studio-prompt-pre", promptText));
    }
    if (drop.kind === "comic" && drop.pages?.length) {
      drop.pages.forEach((p, idx) => {
        if (!p.prompt) return;
        drawer.append(el("strong", null, `Page ${idx + 1}${p.title ? ` · ${p.title}` : ""}`));
        drawer.append(el("pre", "studio-prompt-pre", p.prompt));
      });
    }

    const row = el("div", "studio-idea-actions");
    const copyBtn = el("button", "studio-btn", "Copy prompt");
    copyBtn.type = "button";
    const copyStatus = el("span", "studio-status-inline");
    copyBtn.addEventListener("click", async () => {
      const full = drop.kind === "comic"
        ? drop.pages.map((p, i) => `Page ${i + 1}${p.title ? ` (${p.title})` : ""}:\n${p.prompt}`).join("\n\n")
        : promptText;
      try {
        await navigator.clipboard.writeText(full);
        copyStatus.className = "studio-status-inline ok";
        copyStatus.textContent = "Copied";
      } catch (err) {
        copyStatus.className = "studio-status-inline err";
        copyStatus.textContent = `Copy failed: ${err.message}`;
      }
    });
    const openLink = el("a", "studio-nav-link", "Open in composer");
    openLink.href = `./?studioDrop=${encodeURIComponent(drop.id)}`;
    row.append(copyBtn, openLink, copyStatus);
    drawer.append(row);
    return drawer;
  }

  async function setRating(drop, nextRating) {
    try {
      const res = await apiPost(`api/admin/studio/drops/${encodeURIComponent(drop.id)}/rating`, { rating: nextRating });
      if (!res) return;
      const wasLoved = drop.rating === "love";
      const isLoved = res.rating === "love";
      drop.rating = res.rating;
      if (!drop.seenAtUtc) {
        drop.seenAtUtc = new Date().toISOString();
      }
      if (wasLoved !== isLoved) {
        state.lovedCount = Math.max(0, state.lovedCount + (isLoved ? 1 : -1));
      }
      if (typeof res.unreadCount === "number") state.unreadCount = res.unreadCount;
      updateFilterLabels();
      renderDrops();
    } catch (err) {
      showError(err.message);
    }
  }

  function renderDrops() {
    const feed = $("studio-feed");
    const list = state.drops || [];
    if (list.length === 0) {
      const emptyMsg = state.filter === "unread"
        ? "All caught up — no unread studio drops right now. Check All, or send a new idea above."
        : state.filter === "loved"
          ? "No loved drops yet."
          : "No studio drops yet.";
      feed.replaceChildren(el("div", "studio-empty", emptyMsg));
      return;
    }
    feed.replaceChildren(...list.map(renderDropCard));
  }

  async function loadDrops() {
    clearError();
    const refreshBtn = $("studio-refresh");
    refreshBtn.disabled = true;
    try {
      const data = await apiGet(`api/admin/studio/drops?filter=${encodeURIComponent(state.filter)}&limit=30`);
      if (!data) return;
      state.drops = data.drops || [];
      state.ideas = data.ideas || [];
      state.unreadCount = data.unreadCount ?? 0;
      state.totalCount = data.totalCount ?? 0;
      state.lovedCount = data.lovedCount ?? 0;
      updateFilterLabels();
      renderIdeas();
      renderDrops();
    } catch (err) {
      showError(err.message);
    } finally {
      refreshBtn.disabled = false;
    }
  }

  async function submitIdea() {
    const input = $("studio-idea-input");
    const status = $("studio-idea-status");
    const sendBtn = $("studio-idea-send");
    const text = input.value.trim();
    if (!text) {
      status.className = "studio-status-inline err";
      status.textContent = "Write an idea first.";
      return;
    }
    sendBtn.disabled = true;
    status.className = "studio-status-inline";
    status.textContent = "Sending...";
    try {
      const res = await apiPost("api/admin/studio/ideas", { body: text });
      if (!res) return;
      input.value = "";
      state.ideas = [res.idea, ...(state.ideas || [])];
      renderIdeas();
      status.className = "studio-status-inline ok";
      status.textContent = "Queued — Overseer picks this up automatically within ~2 minutes.";
    } catch (err) {
      status.className = "studio-status-inline err";
      status.textContent = err.message;
    } finally {
      sendBtn.disabled = false;
    }
  }

  function init() {
    for (const btn of document.querySelectorAll(".studio-filter-bar [data-filter]")) {
      btn.addEventListener("click", () => {
        state.filter = btn.dataset.filter;
        updateFilterLabels();
        loadDrops();
      });
    }
    $("studio-refresh").addEventListener("click", loadDrops);
    $("studio-error-retry").addEventListener("click", loadDrops);
    $("studio-idea-send").addEventListener("click", submitIdea);
    $("studio-ideas-toggle").addEventListener("click", () => {
      state.showAllIdeas = !state.showAllIdeas;
      renderIdeas();
    });
    $("studio-lightbox-close").addEventListener("click", closeLightbox);
    $("studio-lightbox-prev").addEventListener("click", () => stepLightbox(-1));
    $("studio-lightbox-next").addEventListener("click", () => stepLightbox(1));
    $("studio-lightbox").addEventListener("click", (e) => {
      if (e.target === $("studio-lightbox") || e.target === $("studio-lightbox-stage")) closeLightbox();
    });
    bindSwipe($("studio-lightbox-stage"), () => stepLightbox(1), () => stepLightbox(-1));
    document.addEventListener("keydown", (e) => {
      if (!state.lightbox.open) return;
      if (e.key === "Escape") closeLightbox();
      else if (e.key === "ArrowLeft") stepLightbox(-1);
      else if (e.key === "ArrowRight") stepLightbox(1);
    });
    loadDrops();
  }

  init();
})();
