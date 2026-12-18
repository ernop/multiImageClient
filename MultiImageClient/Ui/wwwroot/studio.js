"use strict";

(() => {
  const $ = (id) => document.getElementById(id);
  const appBase = location.pathname.replace(/[^/]*$/, "");
  const apiUrl = (path) => {
    const value = String(path || "");
    if (/^https?:\/\//i.test(value)) return value;
    return appBase + value.replace(/^\//, "");
  };

  function studioThumbUrl(imageUrl) {
    if (!imageUrl) return "";
    const resolved = apiUrl(imageUrl);
    try {
      if (new URL(resolved, location.href).origin !== location.origin) return "";
    } catch {
      return "";
    }
    return resolved.includes("?") ? `${resolved}&thumb=1` : `${resolved}?thumb=1`;
  }

  const PAGE_SIZE = 30;

  const state = {
    filter: "unread",
    creations: [],
    ideas: [],
    unreadCount: 0,
    totalCount: 0,
    lovedCount: 0,
    hasMore: false,
    loadingMore: false,
    pageIndexByCreation: new Map(),
    viewModeByCreation: new Map(), // "page" | "all"
    openNoteCreations: new Set(),
    openTraceIds: new Set(),
    openReplyCreations: new Set(),
    openRegenCreations: new Set(),
    regenDraftByCreation: new Map(), // creationId -> { generator, shape, detail, prompt, defaultPrompt, sourcePageNum, sourceItemId, running, statusText, statusKind, error }
    viewerRegenItemId: null,
    viewerOpenSections: new Set(),
    imageGenerators: [],
    generatorLabels: new Map(),
    llmLabels: new Map(),
    configError: "",
    showAllIdeas: false,
    viewerNeedsFeedSync: false,
    viewerStartItemId: null,
    viewerNavigated: false,
  };
  const markingSeenCreations = new Set();
  const activeRegenPollers = new Map();
  let studioViewer = null;

  function formatLlmLabel(idOrKey) {
    const clean = String(idOrKey || "").trim();
    if (!clean) return "";
    return state.llmLabels.get(clean) || clean;
  }

  function formatModelWithRaw(idOrKey) {
    const raw = String(idOrKey || "").trim();
    if (!raw) return "";
    const label = formatLlmLabel(raw);
    if (label && label.toLowerCase() !== raw.toLowerCase()) {
      return `${label} (${raw})`;
    }
    return raw;
  }

  function formatGeneratorLabel(genKey) {
    const clean = String(genKey || "").trim();
    if (!clean) return "";
    return state.generatorLabels.get(clean) || clean;
  }

  function getDetails(creation) {
    return creation?.details && typeof creation.details === "object" ? creation.details : {};
  }

  function extractStructuredSources(creation) {
    const details = getDetails(creation);
    if (!Array.isArray(details.sources)) return [];
    const normalized = [];
    for (const s of details.sources) {
      if (!s || typeof s !== "object") continue;
      const category = String(s.category || "").trim();
      const label = String(s.label || "").trim();
      const year = s.year != null && String(s.year).trim() !== "" ? String(s.year).trim() : "";
      const url = String(s.url || "").trim();
      const imageUrl = String(s.imageUrl || "").trim();
      if (!category && !label) continue;
      normalized.push({ category, label, year, url, imageUrl });
    }
    return normalized;
  }

  function formatSourceBadge(src) {
    const cat = src.category ? (src.year ? `${src.category} (${src.year})` : src.category) : (src.year || "");
    if (cat && src.label) return `${cat}: ${src.label}`;
    return src.label || cat;
  }

  function summarizeSourceCategories(creation) {
    const sources = extractStructuredSources(creation);
    const seen = new Set();
    const cats = [];
    for (const s of sources) {
      if (!s.category) continue;
      const key = s.year ? `${s.category} (${s.year})` : s.category;
      if (!seen.has(key.toLowerCase())) {
        seen.add(key.toLowerCase());
        cats.push(key);
      }
    }
    return cats;
  }

  async function loadStudioConfig() {
    state.configError = "";
    try {
      const cfg = await apiGet("api/config");
      if (!cfg || typeof cfg !== "object") {
        throw new Error("Empty /api/config response.");
      }
      const gens = [];
      for (const g of cfg.generators || []) {
        if (!g || !g.key) continue;
        const label = String(g.label || g.key).trim();
        state.generatorLabels.set(g.key, label);
        if (g.kind === "image" && g.available) {
          gens.push({
            key: g.key,
            label,
            maxPromptChars: typeof g.maxPromptChars === "number" ? g.maxPromptChars : null,
          });
        }
      }
      state.imageGenerators = gens;
      for (const m of cfg.llmModels || []) {
        if (!m || !m.label) continue;
        if (m.id) state.llmLabels.set(String(m.id), String(m.label));
        if (m.miicKey) state.llmLabels.set(String(m.miicKey), String(m.label));
      }
    } catch (err) {
      state.configError = err?.message || "Failed to load model config.";
      showError(`Model config load failed: ${state.configError}`);
    }
  }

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
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return {
            ok: resp.ok,
            status: resp.status,
            json: true,
            data: parsed,
            error: typeof parsed.error === "string" ? parsed.error : "",
            code: typeof parsed.code === "string" ? parsed.code : "",
          };
        }
      } catch {
        // Non-JSON proxy or HTML error page
      }
    }
    return {
      ok: false,
      status: resp.status,
      json: false,
      data: null,
      error: resp.ok
        ? `Unexpected non-JSON response (HTTP ${resp.status}).`
        : (trimmed.slice(0, 180) || `HTTP ${resp.status}`),
      code: "non_json_response",
    };
  }

  async function apiGet(path) {
    const resp = await fetch(path, { cache: "no-store" });
    if (resp.status === 401) { location.reload(); return null; }
    const parsed = await readApiResponse(resp);
    if (!parsed.ok) {
      throw new Error(parsed.error || `Request failed (${parsed.status}).`);
    }
    return parsed.data;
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
    return parsed.data;
  }

  function showError(msg) {
    const box = $("studio-error");
    $("studio-error-text").textContent = msg || "Failed to load AI Art Studio.";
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
    const summaryBadge = $("studio-ideas-summary-badge");
    const ideas = state.ideas || [];
    if (ideas.length === 0) {
      listEl.hidden = true;
      toggleBtn.hidden = true;
      if (summaryBadge) {
        summaryBadge.hidden = true;
        summaryBadge.textContent = "";
      }
      return;
    }
    const queuedCount = ideas.filter((i) => i.status === "queued").length;
    if (summaryBadge) {
      summaryBadge.hidden = false;
      summaryBadge.className = `studio-pill${queuedCount > 0 ? " queued" : ""}`;
      summaryBadge.textContent = queuedCount > 0 ? `${queuedCount} queued` : `${ideas.length} recent`;
    }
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
      if (idea.consumedByCreationId) {
        const jump = el("button", "studio-btn", "view");
        jump.type = "button";
        jump.style.minHeight = "28px";
        jump.style.padding = "2px 8px";
        jump.addEventListener("click", () => scrollToCreation(idea.consumedByCreationId));
        row.append(jump);
      }
      return row;
    });
    listEl.replaceChildren(...rows);
  }

  function stickyHeaderOffset() {
    const header = document.querySelector("body.studio-page header");
    return header ? Math.ceil(header.getBoundingClientRect().height) + 12 : 12;
  }

  function resolveStudioScrollTarget(creationId, pageIndex = null) {
    if (!creationId) return null;
    if (pageIndex !== null && state.viewModeByCreation.get(creationId) === "all") {
      const pageEl = document.getElementById(`creation-${creationId}-page-${pageIndex}`);
      if (pageEl) return pageEl;
    }
    return document.getElementById(`creation-${creationId}`);
  }

  function scrollElementBelowHeader(target, { smooth = false } = {}) {
    if (!target) return false;
    const rect = target.getBoundingClientRect();
    const top = Math.max(0, Math.round(window.scrollY + rect.top - stickyHeaderOffset()));
    window.scrollTo({ top, behavior: smooth ? "smooth" : "instant" });
    return true;
  }

  function syncBackgroundToViewerItem(item, { focusTarget = false } = {}) {
    if (!item?.creationId) return false;
    const target = resolveStudioScrollTarget(item.creationId, item.pageIndex);
    if (!target) return false;
    scrollElementBelowHeader(target, { smooth: false });
    if (focusTarget && typeof target.focus === "function") {
      target.focus({ preventScroll: true });
    }
    return true;
  }

  function applyImageDimensions(img, page) {
    const w = Number(page?.width) || 0;
    const h = Number(page?.height) || 0;
    if (w > 0 && h > 0) {
      img.width = w;
      img.height = h;
    }
  }

  async function scrollToCreation(creationId) {
    let target = document.getElementById(`creation-${creationId}`);
    if (!target && state.filter !== "all") {
      state.filter = "all";
      await loadCreations();
      target = document.getElementById(`creation-${creationId}`);
    }
    if (target) {
      scrollElementBelowHeader(target, { smooth: true });
    }
  }

  async function markCreationSeen(creation, { rerenderFeed = true } = {}) {
    if (!creation || creation.seenAtUtc || markingSeenCreations.has(creation.id)) return;
    markingSeenCreations.add(creation.id);
    try {
      const res = await apiPost(`api/admin/studio/creations/${encodeURIComponent(creation.id)}/seen`);
      if (!res) return;
      if (typeof res.seenAtUtc !== "string" || !res.seenAtUtc || typeof res.unreadCount !== "number") {
        throw new Error("Server returned an incomplete mark-seen response.");
      }
      creation.seenAtUtc = res.seenAtUtc;
      state.unreadCount = res.unreadCount;
      updateFilterLabels();
      if (rerenderFeed && !studioViewer?.isOpen()) {
        renderCreations();
      } else {
        state.viewerNeedsFeedSync = true;
      }
      if (studioViewer?.isOpen()) {
        studioViewer.refresh();
      }
    } finally {
      markingSeenCreations.delete(creation.id);
    }
  }

  function studioItemId(creationId, pageIndex) {
    return `${creationId}::${pageIndex}`;
  }

  function isSingleMultiTake(creation) {
    return Boolean(creation && creation.kind !== "comic" && Array.isArray(creation.pages) && creation.pages.length > 1);
  }

  function formatTakeLabel(creation, page, idx) {
    const rj = findRenderJobForPage(creation, page, idx);
    const gen = String(page?.generator || "").trim();
    const genLabel = formatGeneratorLabel(gen);
    const title = String(page?.title || "").trim();
    if (rj?.role === "descriptor") {
      return genLabel ? `Descriptor (${genLabel})` : "Descriptor";
    }
    if (title) return title;
    if (genLabel) return genLabel;
    return `Take ${idx + 1}`;
  }

  function findRenderJobForPage(creation, page, pageIdx) {
    const details = getDetails(creation);
    const jobs = Array.isArray(details.renderJobs) ? details.renderJobs : [];
    const pageNum = page?.pageNum ?? (pageIdx + 1);
    return jobs.find((j) => j && j.ok !== false && Number(j.pageNum) === Number(pageNum)) || null;
  }

  function describePageEndpoint(creation, page, pageIdx) {
    const rj = findRenderJobForPage(creation, page, pageIdx);
    const genKey = String(page?.generator || "").trim();
    const genDisplay = formatGeneratorLabel(genKey);
    const role = String(rj?.role || "").trim();
    const detail = String(rj?.detail || "").trim();
    const jobId = String(rj?.jobId || "").trim();
    const qualifiers = [role, detail].filter(Boolean).join(", ");
    let label = "";
    if (genDisplay) {
      if (genKey && genDisplay.toLowerCase() !== genKey.toLowerCase()) {
        label = `${genDisplay} · endpoint: ${genKey}${qualifiers ? ` (${qualifiers})` : ""}`;
      } else {
        label = `${genDisplay}${qualifiers ? ` (${qualifiers})` : ""}`;
      }
    }
    return { genKey, genDisplay, role, detail, jobId, rj, label };
  }

  function ensureRegenDraft(creation, pageIdx = null, { forceReset = false } = {}) {
    if (!creation) return null;
    const pages = Array.isArray(creation.pages) ? creation.pages : [];
    const idx = pageIdx != null
      ? Math.max(0, Math.min(pageIdx, Math.max(0, pages.length - 1)))
      : (state.pageIndexByCreation.get(creation.id) || 0);
    const itemId = studioItemId(creation.id, idx);
    const existing = state.regenDraftByCreation.get(creation.id);
    if (existing && existing.running) return existing;
    if (existing && !forceReset && existing.sourceItemId === itemId) return existing;

    const activePage = pages[idx] || null;
    const activeRj = activePage ? findRenderJobForPage(creation, activePage, idx) : null;
    const available = state.imageGenerators || [];
    const defaultGen = activePage?.generator && available.some((g) => g.key === activePage.generator)
      ? activePage.generator
      : "";
    const defaultPrompt = activePage && activeRj?.role !== "descriptor"
      ? String(activePage.prompt || "")
      : String(creation.sourcePrompt || "");
    const sourcePageNum = creation.kind === "comic" && activePage ? (activePage.pageNum ?? (idx + 1)) : null;

    const draft = {
      generator: defaultGen,
      shape: "auto",
      detail: "high",
      prompt: defaultPrompt,
      defaultPrompt,
      sourcePageNum,
      sourceItemId: itemId,
      running: false,
      statusText: "",
      statusKind: "",
      error: "",
    };
    state.regenDraftByCreation.set(creation.id, draft);
    return draft;
  }

  function buildAccordion(title, badgeText, { id = "", openSet = state.openTraceIds, openByDefault = false, sectionKey = "" } = {}) {
    const details = el("details", "studio-trace-section");
    if (id && openSet === state.openTraceIds) details.id = id;
    if (sectionKey) details.dataset.viewerSection = sectionKey;
    if (openByDefault || (id && openSet && openSet.has(id))) details.open = true;
    if (id && openSet) {
      details.addEventListener("toggle", () => {
        if (details.open) openSet.add(id);
        else openSet.delete(id);
      });
    }
    const summary = el("summary");
    summary.append(el("span", "studio-trace-summary-title", title));
    if (badgeText) summary.append(el("span", "studio-pill", badgeText));
    const body = el("div", "studio-trace-body");
    details.append(summary, body);
    return { details, body };
  }

  function renderNoteCallout(noteText) {
    const noteBox = el("div", "studio-note-callout");
    noteBox.append(
      el("div", "studio-note-callout-label", "Artist note"),
      el("div", "studio-note-callout-text", noteText)
    );
    return noteBox;
  }

  function renderBlock(container, block) {
    if (!block || typeof block !== "object") return;
    const kind = String(block.type || "");
    if (kind === "kv" && Array.isArray(block.items)) {
      const dl = el("dl", "studio-kv");
      for (const pair of block.items) {
        if (!Array.isArray(pair) || pair.length < 2) continue;
        const k = String(pair[0] ?? "").trim();
        const v = String(pair[1] ?? "").trim();
        if (!k || !v) continue;
        dl.append(el("dt", null, k), el("dd", null, v));
      }
      if (dl.childNodes.length > 0) container.append(dl);
      return;
    }
    if (kind === "text") {
      const text = String(block.text || "").trim();
      if (!text) return;
      const box = el("div", "studio-stage-step");
      if (block.label) box.append(el("div", "studio-stage-step-head", block.label));
      box.append(el("div", "studio-stage-step-body", text));
      container.append(box);
      return;
    }
    if (kind === "code") {
      const text = String(block.text || "").trim();
      if (!text) return;
      const box = el("div", "studio-stage-step");
      if (block.label) box.append(el("div", "studio-stage-step-head", block.label));
      box.append(el("pre", "studio-prompt-pre", text));
      container.append(box);
      return;
    }
    if (kind === "items" && Array.isArray(block.items) && block.items.length > 0) {
      if (block.label) container.append(el("strong", null, block.label));
      const ul = el("ul", "studio-context-list");
      for (const item of block.items) {
        const li = el("li");
        const label = typeof item === "string" ? item : String(item?.label || "");
        const url = typeof item === "object" && item ? String(item.url || "").trim() : "";
        const imgUrl = typeof item === "object" && item ? String(item.imageUrl || "").trim() : "";
        if (url && /^https?:\/\//i.test(url)) {
          const a = el("a", null, label || url);
          a.href = url;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          li.append(a);
        } else {
          li.append(el("div", "studio-context-item-text", label));
        }
        if (imgUrl && /^https?:\/\//i.test(imgUrl)) {
          const img = el("img", "studio-detail-thumb");
          img.src = imgUrl;
          img.alt = label;
          img.loading = "lazy";
          img.referrerPolicy = "no-referrer";
          li.append(img);
        }
        ul.append(li);
      }
      container.append(ul);
    }
  }

  function appendDetailsSections(container, creation, { idPrefix, openSet = state.openTraceIds, includeCopyChain = false } = {}) {
    const details = getDetails(creation);
    const sections = Array.isArray(details.sections) ? details.sections : [];
    sections.forEach((secData, idx) => {
      if (!secData || typeof secData !== "object") return;
      const title = String(secData.title || `Section ${idx + 1}`).trim();
      const badge = String(secData.badge || "").trim();
      const secKey = `sec-${idx}`;
      const sec = buildAccordion(title, badge, {
        id: `${idPrefix}::${secKey}`,
        openSet,
        sectionKey: secKey,
      });
      for (const blk of secData.blocks || []) {
        renderBlock(sec.body, blk);
      }
      if (sec.body.childNodes.length > 0) {
        container.append(sec.details);
      }
    });

    const renderJobs = Array.isArray(details.renderJobs) ? details.renderJobs : [];
    if (renderJobs.length > 0 || includeCopyChain) {
      const sec = buildAccordion("Render Jobs", `${renderJobs.length}`, {
        id: `${idPrefix}::render-jobs`,
        openSet,
        sectionKey: "render-jobs",
      });
      if (renderJobs.length > 0) {
        const jobList = el("div", "studio-creation-meta");
        for (const rj of renderJobs) {
          if (!rj) continue;
          const gLabel = formatGeneratorLabel(rj.generator);
          const gRaw = rj.generator && gLabel !== rj.generator ? `${gLabel} (${rj.generator})` : (gLabel || rj.generator || "model");
          if (rj.ok === false) {
            jobList.append(el("span", "studio-pill is-err", `${gRaw} failed: ${rj.error || "no output"}`));
          } else {
            const bits = [
              gRaw,
              rj.role || (rj.pageNum ? `p${rj.pageNum}` : ""),
              rj.size || "",
              rj.detail || "",
              typeof rj.costUsd === "number" ? `$${rj.costUsd.toFixed(3)}` : "",
              rj.jobId || "",
            ].filter(Boolean).join(" · ");
            jobList.append(el("span", "studio-pill", bits));
          }
        }
        sec.body.append(jobList);
      }
      if (includeCopyChain) {
        const copyRow = el("div", "studio-idea-actions");
        const copyChainBtn = el("button", "studio-btn", "Copy full details");
        copyChainBtn.type = "button";
        const copyMsg = el("span", "studio-status-inline");
        copyChainBtn.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(formatFullChainText(creation));
            copyMsg.className = "studio-status-inline ok";
            copyMsg.textContent = "Copied details";
          } catch (err) {
            copyMsg.className = "studio-status-inline err";
            copyMsg.textContent = `Copy failed: ${err?.message || "blocked"}`;
          }
        });
        copyRow.append(copyChainBtn, copyMsg);
        sec.body.append(copyRow);
      }
      container.append(sec.details);
    }
  }

  function renderRegenerateForm(creation, { pageIdx = null, inViewer = false, onClose } = {}) {
    const root = el("div", inViewer ? "studio-regen-form is-compact" : "studio-drawer studio-regen-form");
    if (inViewer) root.dataset.viewerRegen = creation.id;
    else root.dataset.regenDrawer = creation.id;

    const draft = ensureRegenDraft(creation, pageIdx, { forceReset: false });
    if (!draft) return root;

    const controls = el("div", "studio-regen-controls");
    const available = state.imageGenerators || [];

    const modelWrap = el("label", "studio-regen-field");
    modelWrap.append(el("span", null, "Target image model"));
    const modelSel = el("select", "studio-select");
    modelSel.dataset.regenModel = creation.id;
    modelSel.disabled = Boolean(draft.running);
    if (available.length > 0) {
      if (!available.some((g) => g.key === draft.generator)) {
        const placeholder = el("option", null, "Choose an image model…");
        placeholder.value = "";
        placeholder.selected = true;
        modelSel.append(placeholder);
      }
      for (const g of available) {
        const opt = el("option", null, `${g.label} (${g.key})`);
        opt.value = g.key;
        if (g.key === draft.generator) opt.selected = true;
        modelSel.append(opt);
      }
    } else {
      const opt = el("option", null, "No image models loaded");
      opt.value = "";
      modelSel.append(opt);
    }
    modelWrap.append(modelSel);
    controls.append(modelWrap);

    const shapeWrap = el("label", "studio-regen-field");
    shapeWrap.append(el("span", null, "Aspect (W:H or auto)"));
    const shapeInput = el("input", "studio-text-input");
    shapeInput.type = "text";
    shapeInput.setAttribute("list", "studio-shape-presets");
    shapeInput.dataset.regenShape = creation.id;
    shapeInput.disabled = Boolean(draft.running);
    shapeInput.value = draft.shape;
    shapeInput.placeholder = "auto or W:H";
    shapeInput.addEventListener("input", () => {
      draft.shape = shapeInput.value.trim();
      draft.error = "";
    });
    shapeWrap.append(shapeInput);
    controls.append(shapeWrap);

    const detailWrap = el("label", "studio-regen-field");
    detailWrap.append(el("span", null, "Detail"));
    const detailSel = el("select", "studio-select");
    detailSel.dataset.regenDetail = creation.id;
    detailSel.disabled = Boolean(draft.running);
    for (const tier of ["standard", "high", "max"]) {
      const opt = el("option", null, tier);
      opt.value = tier;
      if (tier === draft.detail) opt.selected = true;
      detailSel.append(opt);
    }
    detailSel.addEventListener("change", () => {
      draft.detail = detailSel.value;
    });
    detailWrap.append(detailSel);
    controls.append(detailWrap);

    if (creation.kind === "comic" && draft.sourcePageNum) {
      controls.append(el("span", "studio-pill", `from page ${draft.sourcePageNum}`));
    }
    root.append(controls);

    if (available.length === 0) {
      const reloadRow = el("div", "studio-idea-actions");
      reloadRow.append(el("span", "studio-status-inline err", state.configError || "Could not load available image models."));
      const retryCfg = el("button", "studio-btn", "Reload models");
      retryCfg.type = "button";
      retryCfg.addEventListener("click", async () => {
        await loadStudioConfig();
        if (studioViewer?.isOpen()) studioViewer.refresh();
        else renderCreations();
      });
      reloadRow.append(retryCfg);
      root.append(reloadRow);
    }

    const ta = el("textarea", "studio-textarea");
    ta.dataset.regenPrompt = creation.id;
    ta.rows = 5;
    ta.disabled = Boolean(draft.running);
    ta.value = draft.prompt || "";
    ta.placeholder = "Edit the prompt (optional) and click Generate to attach a new image take...";
    root.append(ta);

    const charHint = el("span", "studio-status-inline");
    const updateCharHint = () => {
      const selectedGen = available.find((g) => g.key === draft.generator) || null;
      const len = [...String(draft.prompt || "")].length;
      if (selectedGen?.maxPromptChars) {
        charHint.textContent = `${len.toLocaleString()} / ${selectedGen.maxPromptChars.toLocaleString()} chars`;
        charHint.className = len > selectedGen.maxPromptChars ? "studio-status-inline err" : "studio-status-inline";
      } else {
        charHint.textContent = `${len.toLocaleString()} chars`;
        charHint.className = "studio-status-inline";
      }
    };
    updateCharHint();

    const feedbackRow = el("div", "studio-idea-actions");
    const renderFeedback = () => {
      feedbackRow.textContent = "";
      if (draft.error) {
        feedbackRow.append(el("span", "studio-status-inline err", draft.error));
        if (!draft.running) {
          const retryBtn = el("button", "studio-btn", "Retry");
          retryBtn.type = "button";
          retryBtn.addEventListener("click", () => startRegenerate(creation));
          feedbackRow.append(retryBtn);
        }
      } else if (draft.statusText) {
        feedbackRow.append(el("span", `studio-status-inline${draft.statusKind ? ` ${draft.statusKind}` : ""}`, draft.statusText));
      }
      feedbackRow.hidden = feedbackRow.childNodes.length === 0;
    };
    renderFeedback();

    modelSel.addEventListener("change", () => {
      draft.generator = modelSel.value;
      draft.error = "";
      updateCharHint();
      renderFeedback();
    });
    ta.addEventListener("input", () => {
      draft.prompt = ta.value;
      draft.error = "";
      updateCharHint();
      renderFeedback();
    });

    const actionRow = el("div", "studio-idea-actions");
    const genBtn = el("button", "studio-btn studio-btn-primary", draft.running ? "Generating..." : "Generate");
    genBtn.type = "button";
    genBtn.disabled = Boolean(draft.running) || available.length === 0;
    genBtn.addEventListener("click", () => startRegenerate(creation));

    const resetBtn = el("button", "studio-btn", "Reset prompt");
    resetBtn.type = "button";
    resetBtn.disabled = Boolean(draft.running);
    resetBtn.addEventListener("click", () => {
      draft.prompt = draft.defaultPrompt || "";
      draft.error = "";
      ta.value = draft.prompt;
      updateCharHint();
      renderFeedback();
    });

    const closeBtn = el("button", "studio-btn", "Close");
    closeBtn.type = "button";
    closeBtn.addEventListener("click", () => { if (onClose) onClose(); });

    actionRow.append(genBtn, resetBtn, closeBtn, charHint);
    root.append(actionRow, feedbackRow);
    return root;
  }

  function openRegenerateForCreation(creation, pageIdx = null) {
    if (!creation) return;
    ensureRegenDraft(creation, pageIdx, { forceReset: true });
    state.openRegenCreations.add(creation.id);
    renderCreations();
    scrollToCreation(creation.id);
  }

  function toggleViewerRegenerate(creation, pageIdx, itemId) {
    if (!creation) return;
    if (state.viewerRegenItemId === itemId) {
      state.viewerRegenItemId = null;
      studioViewer?.refresh();
      return;
    }
    ensureRegenDraft(creation, pageIdx, { forceReset: false });
    state.viewerRegenItemId = itemId;
    studioViewer?.refresh();
  }

  function formatViewerTitle(creation, page, pageIdx, totalPages) {
    const creationTitle = String(creation.title || "").trim();
    const pageTitle = String(page.title || "").trim();
    const distinctPageTitle = pageTitle && pageTitle.toLowerCase() !== creationTitle.toLowerCase()
      ? pageTitle
      : "";
    if (totalPages > 1) {
      if (creation.kind !== "comic") {
        return `${creationTitle} — ${formatTakeLabel(creation, page, pageIdx)}`;
      }
      return distinctPageTitle
        ? `${creationTitle} — Page ${pageIdx + 1}/${totalPages}: ${distinctPageTitle}`
        : `${creationTitle} — Page ${pageIdx + 1} of ${totalPages}`;
    }
    return distinctPageTitle ? `${creationTitle} — ${distinctPageTitle}` : creationTitle;
  }

  function buildStudioViewerItems() {
    const items = [];
    for (const creation of state.creations || []) {
      const pages = Array.isArray(creation.pages) ? creation.pages : [];
      if (pages.length === 0) continue;
      const total = pages.length;
      const multiTake = isSingleMultiTake(creation);
      const details = getDetails(creation);
      const statusBits = [creation.seenAtUtc ? "seen" : "unread"];
      if (creation.rating === "love") statusBits.push("loved");
      else if (creation.rating === "meh") statusBits.push("mehed");
      if (typeof creation.estimatedCostUsd === "number") {
        statusBits.push(`est. $${creation.estimatedCostUsd.toFixed(3)}`);
      }

      const writerFull = formatModelWithRaw(creation.authorModel);
      const reviserFull = creation.splitWriterModel ? formatModelWithRaw(creation.splitWriterModel) : "";
      const structuredSources = extractStructuredSources(creation);
      const sourcesText = structuredSources.map(formatSourceBadge).filter(Boolean).join(" · ");
      const regenDraft = state.regenDraftByCreation.get(creation.id) || null;

      pages.forEach((page, pageIdx) => {
        if (!page || !page.imageUrl) return;
        const itemId = studioItemId(creation.id, pageIdx);
        const endpointInfo = describePageEndpoint(creation, page, pageIdx);
        const takeKindLabel = total > 1
          ? (multiTake
            ? (endpointInfo.role === "descriptor" ? "Descriptor" : endpointInfo.role === "regenerated" ? "Regenerated" : `Take ${pageIdx + 1} of ${total}`)
            : `Page ${pageIdx + 1} of ${total}`)
          : creation.kind;
        const subtitle = [
          creation.styleLabel,
          takeKindLabel,
          formatRelTime(creation.createdAtUtc),
        ].filter(Boolean).join(" · ");

        const regenRunningHere = Boolean(regenDraft?.running && regenDraft.sourceItemId === itemId);
        const regenOpenHere = state.viewerRegenItemId === itemId || regenRunningHere;

        const meta = [
          { label: "Written by", value: writerFull },
          { label: "Revised / split by", value: reviserFull },
          { label: "Image tool", value: endpointInfo.label },
          { label: "Sources", value: sourcesText },
          { label: "Status", value: statusBits.join(" · ") },
        ];
        const actions = [
          {
            label: creation.rating === "love" ? "Loved" : "Love",
            title: creation.rating === "love" ? "Remove love rating" : "Love this image creation",
            pressed: creation.rating === "love",
            variant: creation.rating === "love" ? "loved" : "",
            run: () => { setRating(creation, creation.rating === "love" ? "" : "love"); },
          },
          {
            label: creation.rating === "meh" ? "Mehed" : "Meh",
            title: creation.rating === "meh" ? "Remove meh rating" : "Mark this image creation meh",
            pressed: creation.rating === "meh",
            variant: creation.rating === "meh" ? "mehed" : "",
            run: () => { setRating(creation, creation.rating === "meh" ? "" : "meh"); },
          },
        ];
        if (!creation.seenAtUtc) {
          actions.push({
            label: "Mark seen",
            title: "Mark this image creation as seen",
            run: () => { markCreationSeen(creation, { rerenderFeed: false }).catch((err) => showError(err.message)); },
          });
        }
        actions.push(
          {
            label: regenDraft?.running ? "Regenerating..." : "Regenerate",
            title: "Pick a target image model, optionally edit the prompt, and generate a new image right here",
            pressed: regenOpenHere,
            variant: regenOpenHere ? "primary" : "",
            run: () => { toggleViewerRegenerate(creation, pageIdx, itemId); },
          },
          {
            label: "Open in composer",
            title: "Load this image creation's prompt in the composer",
            run: () => { location.href = `./?studioCreation=${encodeURIComponent(creation.id)}`; },
          },
          {
            label: "Open original",
            title: "Open the exact full-resolution file in a new tab",
            run: () => { window.open(apiUrl(page.imageUrl), "_blank", "noopener"); },
          },
        );
        items.push({
          id: itemId,
          groupId: creation.id,
          creationId: creation.id,
          pageIndex: pageIdx,
          url: page.imageUrl,
          thumbUrl: studioThumbUrl(page.imageUrl),
          width: Number(page.width) || 0,
          height: Number(page.height) || 0,
          title: formatViewerTitle(creation, page, pageIdx, total),
          subtitle,
          prompt: String(page.prompt || ""),
          meta,
          actions,
          renderTopExtra: (slotEl) => {
            if (regenOpenHere) {
              slotEl.append(renderRegenerateForm(creation, {
                pageIdx,
                inViewer: true,
                onClose: () => {
                  state.viewerRegenItemId = null;
                  studioViewer?.refresh();
                },
              }));
            }
            const teaser = String(details.teaser || "").trim();
            if (teaser) {
              slotEl.append(el("div", "studio-teaser", teaser));
            }
            if (creation.studioNote) {
              slotEl.append(renderNoteCallout(creation.studioNote));
            }
          },
          renderMidExtra: (slotEl) => {
            appendDetailsSections(slotEl, creation, {
              idPrefix: itemId,
              openSet: state.viewerOpenSections,
              includeCopyChain: true,
            });
            if (page.prompt) {
              const promptHeading = endpointInfo.role === "descriptor"
                ? "Descriptor edit prompt"
                : endpointInfo.role === "regenerated"
                  ? "Regenerated prompt"
                  : creation.kind === "comic"
                    ? `Page ${page.pageNum ?? pageIdx + 1} prompt`
                    : "Final image prompt";
              slotEl.append(el("div", "studio-prompt-label", promptHeading));
            }
          },
        });
      });
    }
    return items;
  }

  function handleViewerChange(item, isOpen) {
    if (!isOpen) {
      const didNavigate = state.viewerNavigated;
      const prevScrollY = window.scrollY;
      state.viewerStartItemId = null;
      state.viewerNavigated = false;
      state.viewerRegenItemId = null;
      state.viewerOpenSections.clear();
      const didRerender = state.viewerNeedsFeedSync;
      if (didRerender) {
        state.viewerNeedsFeedSync = false;
        renderCreations();
      }
      if (item && didNavigate) {
        syncBackgroundToViewerItem(item, { focusTarget: true });
      } else if (didRerender) {
        window.scrollTo({ top: prevScrollY, behavior: "instant" });
      }
      return;
    }
    if (!item) return;
    if (state.viewerRegenItemId && state.viewerRegenItemId !== item.id) {
      state.viewerRegenItemId = null;
    }
    const keepPrefix = `${item.id}::`;
    for (const key of [...state.viewerOpenSections]) {
      if (!key.startsWith(keepPrefix)) state.viewerOpenSections.delete(key);
    }
    if (state.pageIndexByCreation.get(item.creationId) !== item.pageIndex) {
      state.pageIndexByCreation.set(item.creationId, item.pageIndex);
      state.viewerNeedsFeedSync = true;
    }
    if (state.viewerStartItemId && item.id !== state.viewerStartItemId) {
      state.viewerNavigated = true;
    }
    if (state.viewerNavigated) {
      syncBackgroundToViewerItem(item);
    }
    const creation = (state.creations || []).find((d) => d.id === item.creationId);
    if (creation && !creation.seenAtUtc && creation.pages?.length && item.pageIndex === creation.pages.length - 1) {
      markCreationSeen(creation, { rerenderFeed: false }).catch((err) => showError(err.message));
    }
  }

  function openStudioViewer(creationId, pageIndex) {
    if (!studioViewer) return;
    const creation = state.creations.find((d) => d.id === creationId);
    if (!creation || !creation.pages?.length) return;
    const clamped = Math.max(0, Math.min(pageIndex, creation.pages.length - 1));
    const itemId = studioItemId(creation.id, clamped);
    state.viewerStartItemId = itemId;
    state.viewerNavigated = false;
    studioViewer.open(itemId);
  }

  function attachViewerHoverPrefetch(imgEl, imageUrl) {
    if (!studioViewer || !imageUrl) return;
    let timer = null;
    imgEl.addEventListener("pointerenter", () => {
      timer = setTimeout(() => { studioViewer?.prefetch(imageUrl); }, 150);
    });
    imgEl.addEventListener("pointerleave", () => {
      if (timer) { clearTimeout(timer); timer = null; }
    });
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

  function renderCreationCard(creation) {
    const isRejected = creation.status === "rejected" || creation.status === "failed";
    const card = el("article", `studio-creation${creation.seenAtUtc ? "" : " is-unread"}${isRejected ? " is-rejected" : ""}`);
    card.id = `creation-${creation.id}`;
    card.tabIndex = -1;

    const head = el("div", "studio-creation-head");
    const titleRow = el("div", "studio-creation-title-row");
    titleRow.append(el("h2", "studio-creation-title", creation.title));
    if (isRejected) {
      titleRow.append(el("span", "studio-pill rejected", creation.status === "rejected" ? "rejected" : "failed"));
    } else if (!creation.seenAtUtc) {
      titleRow.append(el("span", "studio-pill unread", "new"));
    }

    const pages = Array.isArray(creation.pages) ? creation.pages : [];
    const pagesCount = pages.length;
    const multiTake = isSingleMultiTake(creation);
    const descriptorCount = multiTake
      ? pages.filter((p, idx) => findRenderJobForPage(creation, p, idx)?.role === "descriptor").length
      : 0;
    const regenCount = pages.filter((p, idx) => findRenderJobForPage(creation, p, idx)?.role === "regenerated").length;
    const baseTakeCount = Math.max(0, pagesCount - descriptorCount - (multiTake ? regenCount : 0));
    const details = getDetails(creation);
    const writerLabel = formatLlmLabel(creation.authorModel);
    const reviserLabel = creation.splitWriterModel ? formatLlmLabel(creation.splitWriterModel) : "";
    const imageToolLabels = (creation.imageModels || []).map(formatGeneratorLabel).filter(Boolean);
    const sourceCats = summarizeSourceCategories(creation);

    const meta = el("div", "studio-creation-meta");
    let kindLabel;
    if (creation.kind === "comic") {
      kindLabel = `comic · ${pagesCount}p`;
    } else if (multiTake) {
      const extras = [];
      if (descriptorCount > 0) extras.push("descriptor");
      if (regenCount > 0) extras.push(`${regenCount} regen`);
      const countBase = Math.max(1, baseTakeCount);
      const baseLabel = `${countBase} take${countBase === 1 ? "" : "s"}`;
      kindLabel = extras.length > 0
        ? `single · ${baseLabel} + ${extras.join(" + ")}`
        : `single · ${pagesCount} takes`;
    } else {
      kindLabel = "single";
    }
    meta.append(el("span", "studio-pill", kindLabel));
    if (creation.styleLabel) meta.append(el("span", "studio-pill", creation.styleLabel));
    if (writerLabel) meta.append(el("span", "studio-pill", `wrote: ${writerLabel}`));
    if (reviserLabel) meta.append(el("span", "studio-pill", `revised: ${reviserLabel}`));
    if (imageToolLabels.length > 0) {
      meta.append(el("span", "studio-pill", `img: ${imageToolLabels.join(", ")}`));
    }
    for (const srcCat of sourceCats) {
      meta.append(el("span", "studio-pill source-tag", srcCat));
    }
    meta.append(el("span", null, formatRelTime(creation.createdAtUtc)));
    head.append(titleRow);
    const teaser = String(details.teaser || "").trim();
    if (teaser) head.append(el("div", "studio-teaser", teaser));
    head.append(meta);
    card.append(head);

    if (isRejected) {
      const box = el("div", "studio-rejection-box");
      box.append(el("strong", null, creation.status === "rejected" ? "Image generation rejected — prompt & reasoning preserved" : "Image generation failed — prompt & reasoning preserved"));
      box.append(el("pre", "studio-rejection-reason", creation.errorMessage || "Generator returned no output."));
      card.append(box);
    }

    const isMultiPage = pagesCount > 1;
    const viewMode = state.viewModeByCreation.get(creation.id) || "page";

    if (pagesCount === 0) {
      // Rejected or failed before producing any images
    } else if (!isMultiPage) {
      const p = pages[0];
      const img = el("img", "studio-media-img");
      applyImageDimensions(img, p);
      img.src = apiUrl(p.imageUrl);
      img.alt = creation.title;
      img.loading = "lazy";
      img.addEventListener("click", () => openStudioViewer(creation.id, 0));
      attachViewerHoverPrefetch(img, p.imageUrl);
      card.append(img);
    } else if (multiTake) {
      const currentIdx = Math.max(0, Math.min(state.pageIndexByCreation.get(creation.id) || 0, pagesCount - 1));
      state.pageIndexByCreation.set(creation.id, currentIdx);
      const currentTake = pages[currentIdx];

      const variantBar = el("div", "studio-variant-bar");
      const tabs = el("div", "studio-variant-tabs");
      pages.forEach((take, idx) => {
        const label = formatTakeLabel(creation, take, idx);
        const takeRj = findRenderJobForPage(creation, take, idx);
        const descClass = takeRj?.role === "descriptor" ? " is-descriptor" : "";
        const tabBtn = el("button", `studio-btn studio-variant-tab${descClass}${viewMode !== "all" && idx === currentIdx ? " active" : ""}`, label);
        tabBtn.type = "button";
        tabBtn.setAttribute("aria-pressed", String(viewMode !== "all" && idx === currentIdx));
        tabBtn.addEventListener("click", () => {
          state.viewModeByCreation.set(creation.id, "page");
          state.pageIndexByCreation.set(creation.id, idx);
          renderCreations();
          if (!creation.seenAtUtc) markCreationSeen(creation).catch((err) => showError(err.message));
        });
        tabs.append(tabBtn);
      });

      const compareBtn = el("button", `studio-btn studio-variant-tab${viewMode === "all" ? " active" : ""}`, viewMode === "all" ? "Single view" : `Compare all (${pagesCount})`);
      compareBtn.type = "button";
      compareBtn.setAttribute("aria-pressed", String(viewMode === "all"));
      compareBtn.addEventListener("click", () => {
        const nextMode = viewMode === "all" ? "page" : "all";
        state.viewModeByCreation.set(creation.id, nextMode);
        renderCreations();
        if (nextMode === "all" && !creation.seenAtUtc) {
          markCreationSeen(creation).catch((err) => showError(err.message));
        }
      });
      variantBar.append(tabs, compareBtn);
      card.append(variantBar);

      if (viewMode === "all") {
        const grid = el("div", "studio-variants-grid");
        pages.forEach((take, idx) => {
          const frame = el("div", "studio-page-frame");
          frame.id = `creation-${creation.id}-page-${idx}`;
          frame.tabIndex = -1;
          const dims = take.width && take.height ? ` · ${take.width}×${take.height}` : "";
          frame.append(el("div", "studio-page-caption", `${idx + 1}/${pagesCount} · ${formatTakeLabel(creation, take, idx)}${dims}`));
          const img = el("img", "studio-media-img");
          applyImageDimensions(img, take);
          img.src = apiUrl(take.imageUrl);
          img.alt = `${creation.title} — ${formatTakeLabel(creation, take, idx)}`;
          img.loading = "lazy";
          img.addEventListener("click", () => openStudioViewer(creation.id, idx));
          attachViewerHoverPrefetch(img, take.imageUrl);
          frame.append(img);
          grid.append(frame);
        });
        card.append(grid);
      } else {
        const stage = el("div", "studio-comic-stage");
        const img = el("img", "studio-media-img");
        applyImageDimensions(img, currentTake);
        img.src = apiUrl(currentTake.imageUrl);
        img.alt = `${creation.title} — ${formatTakeLabel(creation, currentTake, currentIdx)}`;
        img.addEventListener("click", () => openStudioViewer(creation.id, currentIdx));
        attachViewerHoverPrefetch(img, currentTake.imageUrl);
        const stepTake = (delta) => {
          const next = (currentIdx + delta + pagesCount) % pagesCount;
          state.pageIndexByCreation.set(creation.id, next);
          renderCreations();
          if (!creation.seenAtUtc) markCreationSeen(creation).catch((err) => showError(err.message));
        };
        bindSwipe(stage, () => stepTake(1), () => stepTake(-1));
        stage.append(img);
        card.append(stage);
      }
    } else {
      const currentIdx = Math.max(0, Math.min(state.pageIndexByCreation.get(creation.id) || 0, pagesCount - 1));
      state.pageIndexByCreation.set(creation.id, currentIdx);

      const comicBar = el("div", "studio-comic-bar");
      const currentPage = pages[currentIdx];
      const pageLabel = viewMode === "all"
        ? `All ${pagesCount} pages`
        : `Page ${currentIdx + 1} of ${pagesCount}${currentPage.title ? ` · ${currentPage.title}` : ""}`;
      comicBar.append(el("strong", null, pageLabel));

      const barActions = el("div");
      barActions.style.display = "flex";
      barActions.style.gap = "6px";
      barActions.style.alignItems = "center";

      if (viewMode !== "all") {
        const pagePromptBtn = el("button", "studio-btn", "Page prompt");
        pagePromptBtn.type = "button";
        pagePromptBtn.style.minHeight = "32px";
        pagePromptBtn.style.padding = "4px 10px";
        pagePromptBtn.addEventListener("click", () => {
          const finalId = `creation-${creation.id}-final-prompts`;
          const pageId = `creation-${creation.id}-prompt-p${currentPage.pageNum ?? currentIdx + 1}`;
          state.openNoteCreations.add(creation.id);
          state.openTraceIds.add(finalId);
          state.openTraceIds.add(pageId);
          if (!creation.seenAtUtc) markCreationSeen(creation).catch((err) => showError(err.message));
          renderCreations();
          const target = document.getElementById(pageId);
          if (target) target.scrollIntoView({ behavior: "smooth", block: "nearest" });
        });
        barActions.append(pagePromptBtn);
      }

      const modeToggle = el("button", "studio-btn", viewMode === "all" ? "Page view" : "All pages");
      modeToggle.type = "button";
      modeToggle.style.minHeight = "32px";
      modeToggle.style.padding = "4px 10px";
      modeToggle.addEventListener("click", () => {
        const nextMode = viewMode === "all" ? "page" : "all";
        state.viewModeByCreation.set(creation.id, nextMode);
        renderCreations();
        if (nextMode === "all" && !creation.seenAtUtc) {
          markCreationSeen(creation).catch((err) => showError(err.message));
        }
      });
      barActions.append(modeToggle);
      comicBar.append(barActions);
      card.append(comicBar);

      if (viewMode === "all") {
        const allWrap = el("div", "studio-all-pages");
        creation.pages.forEach((p, idx) => {
          const frame = el("div", "studio-page-frame");
          frame.id = `creation-${creation.id}-page-${idx}`;
          frame.tabIndex = -1;
          frame.append(el("div", "studio-page-caption", `Page ${idx + 1}${p.title ? ` · ${p.title}` : ""}`));
          const img = el("img", "studio-media-img");
          applyImageDimensions(img, p);
          img.src = apiUrl(p.imageUrl);
          img.alt = p.title || `${creation.title} page ${idx + 1}`;
          img.loading = "lazy";
          img.addEventListener("click", () => openStudioViewer(creation.id, idx));
          attachViewerHoverPrefetch(img, p.imageUrl);
          frame.append(img);
          allWrap.append(frame);
        });
        card.append(allWrap);
      } else {
        const stage = el("div", "studio-comic-stage");
        const img = el("img", "studio-media-img");
        applyImageDimensions(img, currentPage);
        img.src = apiUrl(currentPage.imageUrl);
        img.alt = currentPage.title || `${creation.title} page ${currentIdx + 1}`;
        img.addEventListener("click", () => openStudioViewer(creation.id, currentIdx));
        attachViewerHoverPrefetch(img, currentPage.imageUrl);
        const stepPage = (delta) => {
          const next = currentIdx + delta;
          if (next < 0 || next >= pagesCount) return;
          state.pageIndexByCreation.set(creation.id, next);
          renderCreations();
          if (next === pagesCount - 1 && !creation.seenAtUtc) {
            markCreationSeen(creation).catch((err) => showError(err.message));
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
      }
    }

    const actions = el("div", "studio-actions");
    const loveBtn = el("button", `studio-btn${creation.rating === "love" ? " loved" : ""}`, creation.rating === "love" ? "Loved" : "Love");
    loveBtn.type = "button";
    loveBtn.setAttribute("aria-pressed", String(creation.rating === "love"));
    loveBtn.addEventListener("click", () => setRating(creation, creation.rating === "love" ? "" : "love"));

    const mehBtn = el("button", `studio-btn${creation.rating === "meh" ? " mehed" : ""}`, creation.rating === "meh" ? "Mehed" : "Meh");
    mehBtn.type = "button";
    mehBtn.setAttribute("aria-pressed", String(creation.rating === "meh"));
    mehBtn.addEventListener("click", () => setRating(creation, creation.rating === "meh" ? "" : "meh"));

    actions.append(loveBtn, mehBtn);

    if (!creation.seenAtUtc) {
      const seenBtn = el("button", "studio-btn", "Mark seen");
      seenBtn.type = "button";
      seenBtn.addEventListener("click", () => markCreationSeen(creation).catch((err) => showError(err.message)));
      actions.append(seenBtn);
    }

    const replyCount = creation.replies?.length || 0;
    const replyOpen = state.openReplyCreations.has(creation.id);
    const replyBtn = el("button", `studio-btn${replyOpen ? " active" : ""}`, replyCount > 0 ? `Reply (${replyCount})` : "Reply");
    replyBtn.type = "button";
    replyBtn.setAttribute("aria-expanded", String(replyOpen));
    replyBtn.addEventListener("click", () => {
      if (replyOpen) state.openReplyCreations.delete(creation.id);
      else state.openReplyCreations.add(creation.id);
      renderCreations();
    });

    const noteOpen = state.openNoteCreations.has(creation.id);
    const noteBtn = el("button", `studio-btn${noteOpen ? " active" : ""}`, "Prompt & reasoning");
    noteBtn.type = "button";
    noteBtn.setAttribute("aria-expanded", String(noteOpen));
    noteBtn.addEventListener("click", () => {
      if (noteOpen) {
        state.openNoteCreations.delete(creation.id);
        const prefix = `creation-${creation.id}`;
        for (const id of [...state.openTraceIds]) {
          if (id.startsWith(prefix)) state.openTraceIds.delete(id);
        }
      } else {
        state.openNoteCreations.add(creation.id);
        if (!creation.seenAtUtc) markCreationSeen(creation).catch((err) => showError(err.message));
      }
      renderCreations();
    });

    const regenOpen = state.openRegenCreations.has(creation.id);
    const regenBtn = el("button", `studio-btn${regenOpen ? " active" : ""}`, "Regenerate");
    regenBtn.type = "button";
    regenBtn.setAttribute("aria-expanded", String(regenOpen));
    regenBtn.addEventListener("click", () => {
      if (regenOpen) {
        state.openRegenCreations.delete(creation.id);
        renderCreations();
      } else {
        openRegenerateForCreation(creation);
      }
    });

    actions.append(regenBtn, replyBtn, noteBtn);
    card.append(actions);

    if (regenOpen) {
      card.append(renderRegenerateForm(creation, {
        inViewer: false,
        onClose: () => {
          state.openRegenCreations.delete(creation.id);
          renderCreations();
        },
      }));
    }
    if (replyOpen) {
      card.append(renderReplyDrawer(creation));
    }
    if (noteOpen) {
      card.append(renderReasoningDrawer(creation));
    }

    return card;
  }

  function clearRegenPoller(creationId) {
    const existing = activeRegenPollers.get(creationId);
    if (existing) {
      clearTimeout(existing);
      activeRegenPollers.delete(creationId);
    }
  }

  function updateRegenDraft(creationId, patch, { syncUi = true } = {}) {
    const prev = state.regenDraftByCreation.get(creationId) || {};
    state.regenDraftByCreation.set(creationId, { ...prev, ...patch });
    if (!syncUi) return;
    if (studioViewer?.isOpen()) {
      state.viewerNeedsFeedSync = true;
      const curId = String(studioViewer.currentId() || "");
      if (curId.startsWith(`${creationId}::`)) {
        studioViewer.refresh();
      }
    } else {
      renderCreations();
    }
  }

  async function startRegenerate(creation) {
    const draft = state.regenDraftByCreation.get(creation.id);
    if (!draft || draft.running) return;
    const generator = String(draft.generator || "").trim();
    const prompt = String(draft.prompt || "").trim();
    const shape = String(draft.shape || "").trim();
    const detail = String(draft.detail || "").trim();
    if (!generator) {
      updateRegenDraft(creation.id, { error: "Choose an image model first.", statusText: "", statusKind: "" });
      return;
    }
    if (!shape) {
      updateRegenDraft(creation.id, { error: "Enter 'auto' or a W:H aspect ratio (e.g. 16:9).", statusText: "", statusKind: "" });
      return;
    }
    if (!prompt) {
      updateRegenDraft(creation.id, { error: "Prompt cannot be empty.", statusText: "", statusKind: "" });
      return;
    }
    const genMeta = state.imageGenerators.find((g) => g.key === generator);
    if (genMeta?.maxPromptChars && [...prompt].length > genMeta.maxPromptChars) {
      updateRegenDraft(creation.id, {
        error: `Prompt is ${[...prompt].length.toLocaleString()} chars; ${genMeta.label} allows at most ${genMeta.maxPromptChars.toLocaleString()}.`,
        statusText: "",
        statusKind: "",
      });
      return;
    }

    clearRegenPoller(creation.id);
    updateRegenDraft(creation.id, {
      running: true,
      error: "",
      statusKind: "",
      statusText: `Starting ${formatGeneratorLabel(generator)}...`,
    });

    try {
      const res = await apiPost(`api/admin/studio/creations/${encodeURIComponent(creation.id)}/regenerate`, {
        generator,
        prompt,
        shape,
        detail,
        sourcePageNum: draft.sourcePageNum || null,
      });
      if (!res) {
        updateRegenDraft(creation.id, { running: false, statusText: "", statusKind: "" });
        return;
      }
      updateRegenDraft(creation.id, {
        running: true,
        jobId: res.jobId,
        error: "",
        statusKind: "",
        statusText: `Generating with ${res.generatorLabel || formatGeneratorLabel(generator)}...`,
      });
      pollRegenerate(creation.id, res.jobId);
    } catch (err) {
      updateRegenDraft(creation.id, {
        running: false,
        error: err?.message || "Failed to start regeneration.",
        statusText: "",
        statusKind: "err",
      });
    }
  }

  function pollRegenerate(creationId, jobId) {
    clearRegenPoller(creationId);
    const timer = setTimeout(async () => {
      activeRegenPollers.delete(creationId);
      const draft = state.regenDraftByCreation.get(creationId);
      if (!draft || !draft.running || draft.jobId !== jobId) return;
      try {
        const resp = await fetch(
          `api/admin/studio/creations/${encodeURIComponent(creationId)}/regenerate/${encodeURIComponent(jobId)}`,
          { cache: "no-store" }
        );
        if (resp.status === 401) { location.reload(); return; }
        const parsed = await readApiResponse(resp);
        if (!parsed.json) {
          updateRegenDraft(creationId, {
            running: false,
            error: `Status check returned non-JSON response (HTTP ${resp.status}: ${parsed.error}).`,
            statusText: "",
            statusKind: "err",
          });
          return;
        }
        const data = parsed.data;
        if (!resp.ok && data.status !== "failed") {
          updateRegenDraft(creationId, {
            running: false,
            error: data.error || `Status check failed (HTTP ${resp.status}).`,
            statusText: "",
            statusKind: "err",
          });
          return;
        }
        if (data.status === "succeeded" && data.creation) {
          const idx = state.creations.findIndex((d) => d.id === creationId);
          if (idx >= 0) state.creations[idx] = data.creation;
          const newPageIdx = Math.max(0, (data.creation.pages?.length || 1) - 1);
          state.pageIndexByCreation.set(creationId, newPageIdx);
          state.viewModeByCreation.set(creationId, "page");
          updateRegenDraft(creationId, {
            running: false,
            error: "",
            statusKind: "ok",
            statusText: `Added ${formatGeneratorLabel(draft.generator)} take.`,
          }, { syncUi: false });
          if (studioViewer?.isOpen()) {
            state.viewerNeedsFeedSync = true;
            const curId = String(studioViewer.currentId() || "");
            if (curId.startsWith(`${creationId}::`)) {
              state.viewerRegenItemId = null;
              studioViewer.open(studioItemId(creationId, newPageIdx));
            } else {
              studioViewer.refresh();
            }
          } else {
            renderCreations();
          }
          return;
        }
        if (data.status === "failed") {
          updateRegenDraft(creationId, {
            running: false,
            error: data.error || "Image generation failed.",
            statusText: "",
            statusKind: "err",
          });
          return;
        }
        pollRegenerate(creationId, jobId);
      } catch (err) {
        updateRegenDraft(creationId, {
          running: false,
          error: `Network error while checking regeneration: ${err?.message || String(err)}`,
          statusText: "",
          statusKind: "err",
        });
      }
    }, 1500);
    activeRegenPollers.set(creationId, timer);
  }

  function renderReplyDrawer(creation) {
    const drawer = el("div", "studio-drawer");
    if (creation.replies?.length) {
      for (const r of creation.replies) {
        const item = el("div", "studio-reply-item");
        const meta = el("div", "studio-creation-meta");
        meta.style.marginBottom = "4px";
        meta.append(el("span", "studio-pill", formatRelTime(r.createdAtUtc)));
        if (r.consumedAtUtc) meta.append(el("span", "studio-pill consumed", "seen by overseer"));
        item.append(meta, el("div", null, r.body));
        drawer.append(item);
      }
    }
    const ta = el("textarea", "studio-textarea");
    ta.placeholder = "Reply or riff on this image creation (Overseer picks this up for future images)...";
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
        const res = await apiPost(`api/admin/studio/creations/${encodeURIComponent(creation.id)}/reply`, { body: text });
        if (!res) return;
        creation.replies = [...(creation.replies || []), res.reply];
        if (!creation.seenAtUtc) creation.seenAtUtc = new Date().toISOString();
        if (typeof res.unreadCount === "number") state.unreadCount = res.unreadCount;
        updateFilterLabels();
        renderCreations();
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

  function formatFullChainText(creation) {
    const details = getDetails(creation);
    const headerBits = [creation.kind, creation.styleLabel].filter(Boolean).join(" · ");
    const parts = [`${creation.title} (${headerBits})`];
    const writerLabel = formatLlmLabel(creation.authorModel);
    const reviserLabel = creation.splitWriterModel ? formatLlmLabel(creation.splitWriterModel) : "";
    const imageTools = (creation.imageModels || []).map(formatGeneratorLabel).filter(Boolean);
    const metaBits = [
      writerLabel ? `written by: ${writerLabel}` : "",
      reviserLabel ? `revised / split by: ${reviserLabel}` : "",
      imageTools.length ? `image tool: ${imageTools.join(", ")}` : "",
    ].filter(Boolean);
    if (metaBits.length) parts.push(metaBits.join(" | "));
    if (details.teaser) parts.push(`Teaser: ${details.teaser}`);
    if (creation.studioNote) parts.push(`Artist note:\n${creation.studioNote}`);
    const structuredSources = extractStructuredSources(creation);
    if (structuredSources.length) {
      parts.push(`Sources: ${structuredSources.map(formatSourceBadge).filter(Boolean).join(" · ")}`);
    }
    for (const sec of details.sections || []) {
      const lines = [sec.title || ""];
      for (const blk of sec.blocks || []) {
        if (blk.type === "kv") {
          for (const [k, v] of blk.items || []) lines.push(`${k}: ${v}`);
        } else if (blk.type === "text" || blk.type === "code") {
          if (blk.label) lines.push(`${blk.label}:`);
          if (blk.text) lines.push(blk.text);
        } else if (blk.type === "items") {
          for (const it of blk.items || []) {
            lines.push(`- ${typeof it === "string" ? it : (it.label || "")}`);
          }
        }
      }
      parts.push(lines.filter(Boolean).join("\n"));
    }
    if (creation.pages?.length) {
      const pageTexts = creation.pages.map((p, i) => `Page ${p.pageNum ?? i + 1}${p.title ? ` (${p.title})` : ""}:\n${p.prompt || ""}`);
      parts.push(`Final image prompts:\n${pageTexts.join("\n\n")}`);
    }
    return parts.join("\n\n---\n\n");
  }

  function renderReasoningDrawer(creation) {
    const drawer = el("div", "studio-drawer");
    if (creation.studioNote) {
      const noteCallout = renderNoteCallout(creation.studioNote);
      noteCallout.style.marginBottom = "10px";
      drawer.append(noteCallout);
    }
    const structuredSources = extractStructuredSources(creation);
    if (structuredSources.length) {
      const sourcesRow = el("div", "studio-creation-meta");
      sourcesRow.style.marginBottom = "10px";
      sourcesRow.append(el("strong", null, "Sources:"));
      for (const s of structuredSources) {
        const pillClass = s.category ? "studio-pill source-tag" : "studio-pill";
        const badgeText = formatSourceBadge(s);
        if (s.url && /^https?:\/\//i.test(s.url)) {
          const a = el("a", pillClass, badgeText);
          a.href = s.url;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          sourcesRow.append(a);
        } else {
          sourcesRow.append(el("span", pillClass, badgeText));
        }
      }
      drawer.append(sourcesRow);
    }

    appendDetailsSections(drawer, creation, {
      idPrefix: `creation-${creation.id}`,
      openSet: state.openTraceIds,
      includeCopyChain: false,
    });

    const sourcePrompt = String(creation.sourcePrompt || "");
    const imageTools = (creation.imageModels || []).map(formatGeneratorLabel).filter(Boolean);
    const pagesCount = creation.pages?.length || 0;
    const renderSec = buildAccordion(
      creation.kind === "comic" ? `Final image prompts (${pagesCount} pages)` : "Final image prompt",
      imageTools.join(", ") || "",
      { id: `creation-${creation.id}-final-prompts`, openSet: state.openTraceIds }
    );
    if (creation.kind !== "comic" || pagesCount === 0) {
      if (pagesCount === 0) {
        if (sourcePrompt) renderSec.body.append(el("pre", "studio-prompt-pre", sourcePrompt));
      } else {
        creation.pages.forEach((take, idx) => {
          if (!take.prompt) return;
          const lbl = formatTakeLabel(creation, take, idx);
          if (pagesCount > 1) renderSec.body.append(el("strong", null, lbl));
          renderSec.body.append(el("pre", "studio-prompt-pre", take.prompt));
        });
      }
    } else {
      creation.pages.forEach((p, idx) => {
        if (!p.prompt) return;
        const sizeLabel = p.width && p.height ? `${p.width}×${p.height}` : "";
        const badge = [formatGeneratorLabel(p.generator), sizeLabel].filter(Boolean).join(" · ");
        const pageSec = buildAccordion(
          `Page ${p.pageNum ?? idx + 1}${p.title ? ` · ${p.title}` : ""}`,
          badge,
          { id: `creation-${creation.id}-prompt-p${p.pageNum ?? idx + 1}`, openSet: state.openTraceIds }
        );
        pageSec.body.append(el("pre", "studio-prompt-pre", p.prompt));
        renderSec.body.append(pageSec.details);
      });
    }
    drawer.append(renderSec.details);

    const row = el("div", "studio-idea-actions");
    const copyBtn = el("button", "studio-btn", "Copy prompt");
    copyBtn.type = "button";
    const copyChainBtn = el("button", "studio-btn", "Copy full details");
    copyChainBtn.type = "button";
    const copyStatus = el("span", "studio-status-inline");
    const doCopy = async (text, label) => {
      try {
        await navigator.clipboard.writeText(text);
        copyStatus.className = "studio-status-inline ok";
        copyStatus.textContent = label;
      } catch (err) {
        copyStatus.className = "studio-status-inline err";
        copyStatus.textContent = `Copy failed: ${err.message}`;
      }
    };
    copyBtn.addEventListener("click", () => {
      const full = (creation.kind === "comic" && creation.pages?.length)
        ? creation.pages.map((p, i) => `Page ${i + 1}${p.title ? ` (${p.title})` : ""}:\n${p.prompt}`).join("\n\n")
        : sourcePrompt;
      doCopy(full, "Copied prompt");
    });
    copyChainBtn.addEventListener("click", () => doCopy(formatFullChainText(creation), "Copied details"));
    const openLink = el("a", "studio-nav-link", "Open in composer");
    openLink.href = `./?studioCreation=${encodeURIComponent(creation.id)}`;
    row.append(copyBtn, copyChainBtn, openLink, copyStatus);
    drawer.append(row);
    return drawer;
  }

  async function setRating(creation, nextRating) {
    try {
      const res = await apiPost(`api/admin/studio/creations/${encodeURIComponent(creation.id)}/rating`, { rating: nextRating });
      if (!res) return;
      const wasLoved = creation.rating === "love";
      const isLoved = res.rating === "love";
      creation.rating = res.rating;
      if (!creation.seenAtUtc) creation.seenAtUtc = new Date().toISOString();
      if (wasLoved !== isLoved) {
        state.lovedCount = Math.max(0, state.lovedCount + (isLoved ? 1 : -1));
      }
      if (typeof res.unreadCount === "number") state.unreadCount = res.unreadCount;
      updateFilterLabels();
      if (studioViewer?.isOpen()) {
        state.viewerNeedsFeedSync = true;
        studioViewer.refresh();
      } else {
        renderCreations();
      }
    } catch (err) {
      showError(err.message);
    }
  }

  function updateLoadMoreButton() {
    const wrap = $("studio-load-more-wrap");
    const btn = $("studio-load-more");
    if (!wrap || !btn) return;
    wrap.hidden = !state.hasMore;
    btn.disabled = state.loadingMore;
    btn.textContent = state.loadingMore ? "Loading..." : "Load more";
  }

  function renderCreations() {
    const feed = $("studio-feed");
    const list = state.creations || [];
    if (list.length === 0) {
      const emptyMsg = state.filter === "unread"
        ? "All caught up — no unread AI Art Studio images right now. Check All, or send a new idea above."
        : state.filter === "loved"
          ? "No loved image creations yet."
          : "No AI Art Studio image creations yet.";
      feed.replaceChildren(el("div", "studio-empty", emptyMsg));
      updateLoadMoreButton();
      return;
    }
    feed.replaceChildren(...list.map(renderCreationCard));
    updateLoadMoreButton();
  }

  async function loadCreations({ append = false } = {}) {
    clearError();
    const refreshBtn = $("studio-refresh");
    if (append) {
      if (state.loadingMore || !state.hasMore) return;
      state.loadingMore = true;
      updateLoadMoreButton();
    } else {
      refreshBtn.disabled = true;
    }
    try {
      const last = append && state.creations.length > 0 ? state.creations[state.creations.length - 1] : null;
      const beforeParam = last?.createdAtUtc ? `&before=${encodeURIComponent(last.createdAtUtc)}` : "";
      const data = await apiGet(`api/admin/studio/creations?filter=${encodeURIComponent(state.filter)}&limit=${PAGE_SIZE}${beforeParam}`);
      if (!data) return;
      if (!Array.isArray(data.creations) || !Array.isArray(data.ideas)
          || typeof data.unreadCount !== "number"
          || typeof data.totalCount !== "number"
          || typeof data.lovedCount !== "number") {
        throw new Error("Server returned an incomplete Studio creations payload.");
      }
      const incoming = data.creations;
      if (append) {
        const seenIds = new Set(state.creations.map((c) => c.id));
        for (const item of incoming) {
          if (!seenIds.has(item.id)) state.creations.push(item);
        }
      } else {
        state.creations = incoming;
      }
      state.ideas = data.ideas;
      state.unreadCount = data.unreadCount;
      state.totalCount = data.totalCount;
      state.lovedCount = data.lovedCount;
      const filterTotal = state.filter === "unread" ? state.unreadCount : (state.filter === "loved" ? state.lovedCount : state.totalCount);
      state.hasMore = incoming.length >= PAGE_SIZE && state.creations.length < filterTotal;
      updateFilterLabels();
      renderIdeas();
      renderCreations();
    } catch (err) {
      showError(err.message);
    } finally {
      if (append) {
        state.loadingMore = false;
        updateLoadMoreButton();
      } else {
        refreshBtn.disabled = false;
      }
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
    studioViewer = window.MultiImageViewer.create({
      items: buildStudioViewerItems,
      resolveUrl: apiUrl,
      onChange: handleViewerChange,
    });
    for (const btn of document.querySelectorAll(".studio-filter-bar [data-filter]")) {
      btn.addEventListener("click", () => {
        state.filter = btn.dataset.filter;
        updateFilterLabels();
        loadCreations({ append: false });
      });
    }
    $("studio-refresh").addEventListener("click", () => loadCreations({ append: false }));
    $("studio-error-retry").addEventListener("click", () => loadCreations({ append: false }));
    $("studio-load-more").addEventListener("click", () => loadCreations({ append: true }));
    $("studio-idea-send").addEventListener("click", submitIdea);
    $("studio-ideas-toggle").addEventListener("click", () => {
      state.showAllIdeas = !state.showAllIdeas;
      renderIdeas();
    });
    loadStudioConfig().then(() => {
      if (state.creations.length > 0) {
        if (studioViewer?.isOpen()) {
          state.viewerNeedsFeedSync = true;
          studioViewer.refresh();
        } else {
          renderCreations();
        }
      }
    });
    loadCreations({ append: false });
  }

  init();
})();
