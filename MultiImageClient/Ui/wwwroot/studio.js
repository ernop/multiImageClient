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
    openFeedbackCreations: new Set(),
    feedbackDraftByCreation: new Map(), // creationId -> { reviewerModels, authorModel, inputMode, focusInstruction, rerender, generator, shape, detail, splitWriter, running, feedbackJobId, statusText, statusKind, error, revisedCreationId }
    viewerRegenItemId: null,
    viewerFeedbackItemId: null,
    viewerOpenSections: new Set(),
    imageGenerators: [],
    assistantModels: [],
    feedbackDefaults: {
      defaultCritiquePrompt: "",
      defaultBlindImagesPrompt: "",
      defaultRevisionPrompt: "",
    },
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
  const activeFeedbackPollers = new Map();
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
            isSota: Array.isArray(g.standardGroupIds) && g.standardGroupIds.includes("only-sota"),
            imageCapable: Boolean(g.imageCapable),
            maxPromptChars: typeof g.maxPromptChars === "number" ? g.maxPromptChars : null,
            maxImagePromptChars: typeof g.maxImagePromptChars === "number" ? g.maxImagePromptChars : null,
          });
        }
      }
      state.imageGenerators = gens;
      const assistants = [];
      for (const m of cfg.promptAssistantModels || []) {
        if (!m || !m.key) continue;
        const label = String(m.label || m.key).trim();
        if (m.key) state.llmLabels.set(String(m.key), label);
        if (m.model) state.llmLabels.set(String(m.model), label);
        assistants.push({
          key: String(m.key),
          model: String(m.model || ""),
          label,
          provider: String(m.provider || ""),
          available: Boolean(m.available),
          availabilityProblem: String(m.availabilityProblem || ""),
        });
      }
      state.assistantModels = assistants;
      if (cfg.studioFeedback && typeof cfg.studioFeedback === "object") {
        state.feedbackDefaults = {
          defaultCritiquePrompt: String(cfg.studioFeedback.defaultCritiquePrompt || ""),
          defaultBlindImagesPrompt: String(cfg.studioFeedback.defaultBlindImagesPrompt || ""),
          defaultRevisionPrompt: String(cfg.studioFeedback.defaultRevisionPrompt || ""),
        };
      }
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

  const DEFAULT_DESCRIPTOR_STARTER_PROMPT =
    "Keep the artwork's exact composition, brushwork, lighting, and palette intact. "
    + "Integrate 3–5 concise, well-spaced explanatory annotations or callouts directly in the artwork's native medium "
    + "(or up to 5–7 if open visual room allows), pointing out distinct details without crowding focal subjects.";

  function isDescriptorPage(creation, page, idx) {
    const rj = findRenderJobForPage(creation, page, idx);
    if (rj?.role === "descriptor") return true;
    const t = String(page?.title || "").trim().toLowerCase();
    return t.startsWith("descriptor") || t.includes(" descriptor");
  }

  function isSinglePageRegenTake(creation, page, idx) {
    const rj = findRenderJobForPage(creation, page, idx);
    if (rj?.role === "regenerated" || rj?.role === "feedback-revised") return true;
    const t = String(page?.title || "").trim().toLowerCase();
    return t.startsWith("regen ·") || /^page\s+\d+\s+regen\b/i.test(t);
  }

  function getComicCorePages(creation) {
    const pages = Array.isArray(creation?.pages) ? creation.pages : [];
    const core = [];
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      if (!isDescriptorPage(creation, p, i) && !isSinglePageRegenTake(creation, p, i)) {
        core.push(p);
      }
    }
    return core.length > 0 ? core : pages;
  }

  function findSavedPromptStyleField(creation, labelMatch) {
    const details = getDetails(creation);
    const needle = String(labelMatch || "").toLowerCase();
    for (const sec of (Array.isArray(details.sections) ? details.sections : [])) {
      if (!sec || !Array.isArray(sec.blocks)) continue;
      for (const blk of sec.blocks) {
        if (!blk || (blk.type !== "text" && blk.type !== "code")) continue;
        const lbl = String(blk.label || "").toLowerCase();
        if (lbl.includes(needle) && String(blk.text || "").trim()) {
          return String(blk.text).trim();
        }
      }
    }
    return "";
  }

  function isFullComicMode(mode) {
    return mode === "comic_all_pages" || mode === "comic_resplit";
  }

  function getDoneGeneratorCounts(creation, mode) {
    const counts = new Map();
    const pages = Array.isArray(creation?.pages) ? creation.pages : [];
    if (isFullComicMode(mode)) {
      const corePages = getComicCorePages(creation);
      const origGens = new Set();
      for (const p of corePages) {
        const g = String(p?.generator || "").trim();
        if (g) origGens.add(g);
      }
      for (const g of origGens) {
        counts.set(g, (counts.get(g) || 0) + 1);
      }
      const details = getDetails(creation);
      const recordedIds = new Set();
      for (const rec of (Array.isArray(details.comicRegens) ? details.comicRegens : [])) {
        if (!rec || typeof rec !== "object") continue;
        const g = String(rec.generator || "").trim();
        const rid = String(rec.regeneratedCreationId || "").trim();
        if (rid) recordedIds.add(rid);
        if (g) counts.set(g, (counts.get(g) || 0) + 1);
      }
      for (const other of (state.creations || [])) {
        if (!other || other.id === creation?.id || recordedIds.has(other.id)) continue;
        const od = getDetails(other);
        if (od?.regeneratedFromId === creation?.id) {
          for (const g of (Array.isArray(other.imageModels) ? other.imageModels : [])) {
            const clean = String(g || "").trim();
            if (clean) counts.set(clean, (counts.get(clean) || 0) + 1);
          }
        }
      }
      return counts;
    }
    const wantDesc = mode === "descriptor";
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      const gen = String(p?.generator || "").trim();
      if (!gen) continue;
      const isDesc = isDescriptorPage(creation, p, i);
      if (isDesc !== wantDesc) continue;
      counts.set(gen, (counts.get(gen) || 0) + 1);
    }
    return counts;
  }

  function findSavedDescriptorPrompt(creation, activePageIdx) {
    const pages = Array.isArray(creation?.pages) ? creation.pages : [];
    const activePage = pages[activePageIdx] || null;
    if (activePage && isDescriptorPage(creation, activePage, activePageIdx) && String(activePage.prompt || "").trim()) {
      return String(activePage.prompt).trim();
    }
    for (let i = pages.length - 1; i >= 0; i--) {
      if (isDescriptorPage(creation, pages[i], i) && String(pages[i]?.prompt || "").trim()) {
        return String(pages[i].prompt).trim();
      }
    }
    const saved = findSavedPromptStyleField(creation, "descriptor");
    return saved || DEFAULT_DESCRIPTOR_STARTER_PROMPT;
  }

  function findDefaultSourceImagePageIndex(creation, activePageIdx) {
    const pages = Array.isArray(creation?.pages) ? creation.pages : [];
    if (pages.length === 0) return null;
    const activePage = pages[activePageIdx] || null;
    if (activePage && !isDescriptorPage(creation, activePage, activePageIdx)) {
      return activePageIdx;
    }
    const activeRj = activePage ? findRenderJobForPage(creation, activePage, activePageIdx) : null;
    if (typeof activeRj?.sourceImagePageIndex === "number"
      && activeRj.sourceImagePageIndex >= 0
      && activeRj.sourceImagePageIndex < pages.length) {
      return activeRj.sourceImagePageIndex;
    }
    const firstBase = pages.findIndex((p, i) => !isDescriptorPage(creation, p, i));
    return firstBase >= 0 ? firstBase : 0;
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

    const isComic = creation.kind === "comic";
    const corePages = isComic ? getComicCorePages(creation) : pages;
    const activePage = pages[idx] || null;
    const activeIsDesc = Boolean(activePage && isDescriptorPage(creation, activePage, idx));

    let initialMode = "base";
    if (activeIsDesc && pages.length > 0) {
      initialMode = "descriptor";
    } else if (isComic && corePages.length > 0) {
      initialMode = "comic_all_pages";
    } else if (isComic) {
      initialMode = "comic_resplit";
    }

    const available = state.imageGenerators || [];
    const modeGens = initialMode === "descriptor" ? available.filter((g) => g.imageCapable) : available;
    const defaultGen = activePage?.generator && modeGens.some((g) => g.key === activePage.generator)
      ? activePage.generator
      : "";
    const defaultBasePrompt = activePage && !activeIsDesc
      ? String(activePage.prompt || "")
      : String(creation.sourcePrompt || "");
    const defaultDescPrompt = findSavedDescriptorPrompt(creation, idx);
    const defaultPagePrompts = corePages.map((p, i) => ({
      title: String(p?.title || `Page ${i + 1}`).trim() || `Page ${i + 1}`,
      prompt: String(p?.prompt || ""),
    }));
    const defaultComicScript = String(creation.sourcePrompt || "");
    const defaultSplitInstruction = findSavedPromptStyleField(creation, "split instruction")
      || `${Math.max(2, corePages.length)} pages, consistent character designs and visual style across every page.`;
    const defaultStyleNote = findSavedPromptStyleField(creation, "style note") || String(creation.styleLabel || "");
    const availAssistants = (state.assistantModels || []).filter((m) => m.available);
    const defaultSplitWriter = findAvailableAssistantKey(creation.splitWriterModel)
      || findAvailableAssistantKey(creation.authorModel)
      || (availAssistants[0]?.key || "");

    const defaultPrompt = initialMode === "descriptor"
      ? defaultDescPrompt
      : (initialMode === "comic_resplit" ? defaultComicScript : defaultBasePrompt);
    const sourcePageNum = isComic && activePage ? (activePage.pageNum ?? (idx + 1)) : null;
    const sourceImagePageIndex = findDefaultSourceImagePageIndex(creation, idx);

    const draft = {
      mode: initialMode,
      comicSubMode: initialMode === "comic_resplit" ? "comic_resplit" : "comic_all_pages",
      generator: defaultGen,
      shape: "auto",
      detail: "high",
      prompt: defaultPrompt,
      defaultPrompt,
      basePrompt: defaultBasePrompt,
      defaultBasePrompt,
      descriptorPrompt: defaultDescPrompt,
      defaultDescriptorPrompt: defaultDescPrompt,
      comicScriptPrompt: defaultComicScript,
      defaultComicScriptPrompt: defaultComicScript,
      splitInstruction: defaultSplitInstruction,
      defaultSplitInstruction,
      styleNote: defaultStyleNote,
      defaultStyleNote,
      splitWriter: defaultSplitWriter,
      pagePrompts: defaultPagePrompts.map((p) => ({ ...p })),
      defaultPagePrompts: defaultPagePrompts.map((p) => ({ ...p })),
      sourcePageNum,
      sourceImagePageIndex,
      sourceItemId: itemId,
      running: false,
      statusText: "",
      statusKind: "",
      error: "",
      regeneratedCreationId: "",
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

  function extractThesisInfo(creation) {
    const details = getDetails(creation);
    const summary = details.summary && typeof details.summary === "object" ? details.summary : null;
    const explicitThesis = String(summary?.thesis || "").trim();
    const fallbackGoal = String(summary?.creativeIntent?.goal || "").trim();
    const text = explicitThesis || fallbackGoal;
    if (!text) return null;
    return {
      text,
      origin: String(summary?.thesisOrigin || (explicitThesis ? "thesis_driven" : "")).trim(),
    };
  }

  function renderThesisCallout(creation) {
    const info = extractThesisInfo(creation);
    if (!info) return null;
    const box = el("div", "studio-thesis-callout");
    const head = el("div", "studio-thesis-callout-head");
    head.append(el("span", "studio-thesis-callout-label", "Thesis"));
    if (info.origin === "visual_first") {
      head.append(el("span", "studio-pill", "Visual-first discovery"));
    }
    box.append(head, el("div", "studio-note-callout-text", info.text));
    return box;
  }

  function resolveStudioAssetUrl(raw) {
    const clean = String(raw || "").trim();
    if (!clean) return "";
    if (/^https?:\/\//i.test(clean)) return clean;
    if (/^\/?api\/jobs\//i.test(clean)) return apiUrl(clean);
    return "";
  }

  function splitTextForDiff(text) {
    const normalized = String(text || "").replace(/\r\n/g, "\n").trim();
    if (!normalized) return [];
    const lines = normalized.split("\n");
    if (lines.length > 1) return lines;
    // Single-paragraph prompts diff much more readably split by sentence.
    return normalized.split(/(?<=[.!?])\s+/).filter(Boolean);
  }

  function computeLineDiff(beforeText, afterText) {
    const a = splitTextForDiff(beforeText);
    const b = splitTextForDiff(afterText);
    const m = a.length;
    const n = b.length;
    if (m === 0 && n === 0) return [];
    // Guard against quadratic memory on huge multi-hundred-line inputs.
    if (m * n > 250000) {
      return [
        ...a.map((text) => ({ kind: "del", text })),
        ...b.map((text) => ({ kind: "add", text })),
      ];
    }
    const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const out = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (a[i] === b[j]) {
        out.push({ kind: "ctx", text: a[i] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        out.push({ kind: "del", text: a[i] });
        i++;
      } else {
        out.push({ kind: "add", text: b[j] });
        j++;
      }
    }
    while (i < m) out.push({ kind: "del", text: a[i++] });
    while (j < n) out.push({ kind: "add", text: b[j++] });
    return out;
  }

  function openDraftLightbox(src, title) {
    const existing = document.querySelector(".studio-draft-lightbox");
    if (existing) existing.remove();
    const overlay = el("div", "studio-draft-lightbox");
    const img = document.createElement("img");
    img.src = src;
    img.alt = title || "Draft image";
    img.referrerPolicy = "no-referrer";
    const bar = el("div", "studio-draft-lightbox-bar");
    bar.append(el("span", null, title || "Draft image"));
    const openLink = el("a", "studio-btn", "Open raw");
    openLink.href = src;
    openLink.target = "_blank";
    openLink.rel = "noopener noreferrer";
    const closeBtn = el("button", "studio-btn", "Close");
    closeBtn.type = "button";
    const close = () => {
      document.removeEventListener("keydown", onKey, true);
      overlay.remove();
    };
    const onKey = (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        close();
      }
    };
    closeBtn.addEventListener("click", close);
    overlay.addEventListener("click", (ev) => {
      if (ev.target === overlay) close();
    });
    document.addEventListener("keydown", onKey, true);
    bar.append(openLink, closeBtn);
    overlay.append(img, bar);
    document.body.append(overlay);
  }

  function parseContextItem(item) {
    if (typeof item === "string") {
      const m = /^\[([^\]]+)\]\s*([\s\S]*)$/.exec(item);
      return {
        meta: m ? m[1].trim() : "",
        text: m ? m[2].trim() : item.trim(),
        role: "",
        contribution: "",
        url: "",
        imageUrl: "",
        rawLabel: item,
      };
    }
    const rawLabel = String(item?.label || "");
    const hasStructured = typeof item?.text === "string" && (item.text.length > 0 || item.meta);
    let meta = String(item?.meta || "").trim();
    let text = String(item?.text || "").trim();
    if (!hasStructured) {
      const m = /^\[([^\]]+)\]\s*([\s\S]*)$/.exec(rawLabel);
      meta = m ? m[1].trim() : "";
      text = m ? m[2].trim() : rawLabel.trim();
    }
    return {
      meta,
      text,
      role: String(item?.role || "").trim(),
      contribution: String(item?.contribution || "").trim(),
      url: resolveStudioAssetUrl(item?.url),
      imageUrl: resolveStudioAssetUrl(item?.imageUrl),
      rawLabel,
    };
  }

  function makeDiffElement(beforeText, afterText, linesOverride) {
    const lines = Array.isArray(linesOverride) && linesOverride.length > 0
      ? linesOverride
      : computeLineDiff(beforeText, afterText);
    if (lines.length === 0) return null;
    const pre = el("div", "studio-diff");
    for (const ln of lines) {
      if (!ln || typeof ln !== "object") continue;
      const lkind = ln.kind === "add" ? "add" : (ln.kind === "del" ? "del" : "ctx");
      const prefix = lkind === "add" ? "+ " : (lkind === "del" ? "- " : "  ");
      pre.append(el("span", `studio-diff-line is-${lkind}`, prefix + String(ln.text ?? "")));
    }
    return pre;
  }

  function renderCreationSummaryCard(creation) {
    const details = getDetails(creation);
    const summary = details.summary;
    if (!summary || typeof summary !== "object") return null;

    const card = el("div", "studio-summary-card");
    const head = el("div", "studio-summary-head");
    const intent = summary.creativeIntent && typeof summary.creativeIntent === "object" ? summary.creativeIntent : null;
    const verdict = summary.blindVerdict && typeof summary.blindVerdict === "object" ? summary.blindVerdict : null;
    if (intent?.mode) {
      head.append(el("span", "studio-pill", intent.mode.replace(/_/g, " ")));
    }
    if (intent?.textDependency) {
      head.append(el("span", "studio-pill", `text: ${intent.textDependency}`));
    }
    if (verdict?.status && verdict.status !== "not_tested") {
      const vClass = verdict.status === "understood" ? "studio-pill is-ok" : "studio-pill is-warn";
      head.append(el("span", vClass, verdict.summary || verdict.status));
    }
    if (typeof summary.usedCount === "number" && typeof summary.sampledCount === "number" && summary.sampledCount > 0) {
      head.append(el("span", "studio-pill", `${summary.usedCount} / ${summary.sampledCount} inputs used`));
    }
    const salonSumm = summary.salon && typeof summary.salon === "object" ? summary.salon : null;
    if (salonSumm && salonSumm.candidateCount > 1) {
      head.append(el("span", "studio-pill is-ok", `Salon: #${salonSumm.winnerIndex} won ${salonSumm.winnerWins}–${salonSumm.winnerLosses} (${salonSumm.candidateCount} candidates)`));
    }
    if (Array.isArray(summary.imageNative)) {
      for (const tag of summary.imageNative) {
        const cleanTag = String(tag || "").trim();
        if (cleanTag) head.append(el("span", "studio-pill", cleanTag));
      }
    }
    if (head.childNodes.length > 0) card.append(head);

    const roles = summary.roles && typeof summary.roles === "object" ? summary.roles : null;
    if (roles) {
      const roleRow = el("div", "studio-summary-roles");
      const addRole = (label, val) => {
        if (!val) return;
        const span = el("span");
        span.append(el("strong", null, `${label}: `), document.createTextNode(val));
        roleRow.append(span);
      };
      addRole("Concept", String(roles.author || ""));
      if (roles.draftGenerator) addRole("Drafts", formatGeneratorLabel(roles.draftGenerator));
      if (Array.isArray(roles.reviewers) && roles.reviewers.length) {
        addRole("Blind viewers", roles.reviewers.join(", "));
      }
      if (Array.isArray(roles.finalGenerators) && roles.finalGenerators.length) {
        addRole("Final", roles.finalGenerators.map(formatGeneratorLabel).join(", "));
      }
      if (roles.splitWriter) addRole("Split", String(roles.splitWriter));
      if (roles.descriptorGenerator) addRole("Descriptor", formatGeneratorLabel(roles.descriptorGenerator));
      if (roleRow.childNodes.length > 0) card.append(roleRow);
    }

    if (intent?.goal) {
      const toggle = el("details", "studio-intent-toggle");
      toggle.append(el("summary", null, "Declared creative goal (click to reveal)"));
      const body = el("div", "studio-intent-body");
      const addLine = (k, v) => {
        if (!v) return;
        const row = el("div", "studio-round-kv-line");
        row.append(el("strong", null, `${k}: `), document.createTextNode(v));
        body.append(row);
      };
      addLine("Goal", intent.goal);
      addLine("Surface claim", intent.surfaceClaim);
      addLine("Actual target", intent.actualTarget);
      if (Array.isArray(intent.unwantedMisreadings) && intent.unwantedMisreadings.length) {
        addLine("Avoid misreading as", intent.unwantedMisreadings.join("; "));
      }
      toggle.append(body);
      card.append(toggle);
    }

    if (verdict?.finalCheckTarget && verdict?.finalCheckModel) {
      const fLine = el("div", "studio-round-kv-line");
      fLine.append(
        el("strong", null, "Final blind check: "),
        document.createTextNode(`${verdict.finalCheckModel} inspected ${verdict.finalCheckTarget} (see Draft & Critique Debate)`)
      );
      card.append(fLine);
    }

    return card.childNodes.length > 0 ? card : null;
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
      if (block.collapsible) {
        const det = el("details", "studio-nested-group");
        det.append(el("summary", null, block.label || "Prompt"));
        const body = el("div", "studio-nested-body");
        body.append(el("pre", "studio-prompt-pre", text));
        det.append(body);
        container.append(det);
        return;
      }
      const box = el("div", "studio-stage-step");
      if (block.label) box.append(el("div", "studio-stage-step-head", block.label));
      box.append(el("pre", "studio-prompt-pre", text));
      container.append(box);
      return;
    }
    if (kind === "diff") {
      const pre = makeDiffElement(block.before, block.after, block.lines);
      if (!pre) return;
      const box = el("div", "studio-stage-step");
      if (block.label) box.append(el("div", "studio-stage-step-head", block.label));
      box.append(pre);
      container.append(box);
      return;
    }
    if (kind === "salon" && Array.isArray(block.candidates) && block.candidates.length > 0) {
      const wrap = el("div", "studio-salon-wrap");
      const head = el("div", "studio-salon-head");
      head.append(
        el("span", null, `Salon Tournament (${block.candidates.length} candidates)`),
        el("span", "studio-salon-sub", String(block.summary || "Click any candidate to inspect details, thesis, and match scores"))
      );
      wrap.append(head);

      const grid = el("div", "studio-salon-grid");
      const detailSlot = el("div");
      detailSlot.hidden = true;
      let selectedIndex = null;
      const cardButtons = new Map();

      const renderDetail = (cand) => {
        if (!cand) {
          detailSlot.hidden = true;
          detailSlot.replaceChildren();
          return;
        }
        const box = el("div", "studio-salon-detail");
        const dHead = el("div", "studio-salon-detail-head");
        const leftTitle = el("div", "studio-round-head");
        leftTitle.append(el("span", null, `#${cand.index} · ${cand.title || "Candidate"}`));
        if (cand.winner) {
          leftTitle.append(el("span", "studio-pill is-ok", `★ Winner · ${cand.wins ?? 0}–${cand.losses ?? 0}`));
        } else {
          leftTitle.append(el("span", "studio-pill", `Rank #${cand.rank || "?"} · ${cand.wins ?? 0}–${cand.losses ?? 0}`));
        }
        leftTitle.append(el("span", "studio-pill", cand.mode === "visual_first" ? "Visual-first" : "Thesis-driven"));

        const dActions = el("div", "studio-salon-detail-actions");
        const fullUrl = resolveStudioAssetUrl(cand.imageUrl || cand.url);
        if (fullUrl) {
          const fullBtn = el("button", "studio-btn", "View full image");
          fullBtn.type = "button";
          fullBtn.addEventListener("click", () => openDraftLightbox(fullUrl, `Salon #${cand.index}: ${cand.title || "Candidate"}`));
          dActions.append(fullBtn);
        }
        const closeBtn = el("button", "studio-btn", "Close");
        closeBtn.type = "button";
        closeBtn.addEventListener("click", () => selectCandidate(null));
        dActions.append(closeBtn);
        dHead.append(leftTitle, dActions);
        box.append(dHead);

        const kv = el("div", "studio-round-kv");
        const addKv = (k, val) => {
          const s = String(val || "").trim();
          if (!s) return;
          const row = el("div", "studio-round-kv-line");
          row.append(el("strong", null, `${k}: `), document.createTextNode(s));
          kv.append(row);
        };
        const authorTxt = cand.stage1AuthorLabel && cand.stage1AuthorLabel !== cand.authorLabel
          ? `${cand.stage1AuthorLabel} → ${cand.authorLabel}`
          : (cand.authorLabel || "");
        addKv("Author", authorTxt);
        addKv("Medium family", cand.mediumFamily);
        addKv("Style", cand.styleLabel);
        addKv("Format", cand.kind === "comic" ? `comic (${cand.pageCount || 2}p)` : "single");
        if (cand.sparkImageUsed) addKv("Image-native", "Direct spark photo/image remix");
        if (cand.layoutScaffold && cand.layoutScaffold !== "none") addKv("Layout scaffold", cand.layoutScaffold);
        if (typeof cand.costUsd === "number") addKv("Candidate est. cost", `$${cand.costUsd.toFixed(4)}`);
        if (cand.teaser) addKv("Teaser", cand.teaser);
        if (cand.thesis) addKv(cand.mode === "visual_first" ? "Discovered thesis" : "Thesis", cand.thesis);
        if (cand.emergentDiscovery) addKv("Emergent visual discovery", cand.emergentDiscovery);
        if (cand.conceptPitch) addKv("Concept pitch", cand.conceptPitch);
        if (kv.childNodes.length > 0) box.append(kv);

        const matches = Array.isArray(cand.matchups) ? cand.matchups : [];
        if (matches.length > 0) {
          const mWrap = el("div", "studio-salon-match-list");
          mWrap.append(el("strong", null, `Tournament matchups (${cand.wins ?? 0}–${cand.losses ?? 0}):`));
          for (const m of matches) {
            const mRow = el("div", "studio-salon-match-row");
            const mHead = el("div", "studio-salon-match-head");
            const isWin = String(m.result || "").toLowerCase() === "win";
            mHead.append(
              el("span", `studio-pill${isWin ? " is-ok" : ""}`, isWin ? "WIN" : "LOSS"),
              el("span", null, `vs #${m.opponentIndex} ${m.opponentTitle || ""}`.trim()),
              el("span", "studio-pill", m.judgeModel || "Judge")
            );
            mRow.append(mHead);
            if (m.reason) mRow.append(el("div", "studio-round-kv-line", String(m.reason)));
            mWrap.append(mRow);
          }
          box.append(mWrap);
        }

        if (cand.prompt) {
          const pDet = el("details", "studio-nested-group");
          pDet.append(el("summary", null, "Candidate prompt"));
          const pBody = el("div", "studio-nested-body");
          pBody.append(el("pre", "studio-prompt-pre", String(cand.prompt)));
          pDet.append(pBody);
          box.append(pDet);
        }

        detailSlot.replaceChildren(box);
        detailSlot.hidden = false;
      };

      const selectCandidate = (idx) => {
        selectedIndex = selectedIndex === idx ? null : idx;
        for (const [cIdx, btn] of cardButtons.entries()) {
          const active = cIdx === selectedIndex;
          btn.classList.toggle("is-selected", active);
          btn.setAttribute("aria-pressed", String(active));
        }
        const found = selectedIndex === null
          ? null
          : block.candidates.find((c) => c && c.index === selectedIndex) || null;
        renderDetail(found);
      };

      for (const cand of block.candidates) {
        if (!cand || typeof cand !== "object") continue;
        const btn = el("button", `studio-salon-card${cand.winner ? " is-winner" : ""}`);
        btn.type = "button";
        btn.setAttribute("aria-pressed", "false");
        btn.title = "Click to inspect candidate details, thesis, prompt, and tournament scores";

        const top = el("div", "studio-salon-card-top");
        top.append(
          el("span", `studio-pill${cand.winner ? " is-ok" : ""}`, cand.winner ? `★ #${cand.index} Winner` : `#${cand.index} · Rank ${cand.rank || "?"}`),
          el("span", "studio-pill", `${cand.wins ?? 0}–${cand.losses ?? 0}`)
        );
        btn.append(top);

        const fullSrc = resolveStudioAssetUrl(cand.imageUrl || cand.url);
        if (fullSrc) {
          const img = el("img", "studio-salon-thumb");
          img.src = resolveStudioAssetUrl(cand.thumbUrl) || studioThumbUrl(fullSrc) || fullSrc;
          img.alt = `Salon #${cand.index}: ${cand.title || "Candidate"}`;
          img.loading = "lazy";
          img.referrerPolicy = "no-referrer";
          btn.append(img);
        }

        btn.append(el("div", "studio-salon-card-title", String(cand.title || `Candidate #${cand.index}`)));
        const metaRow = el("div", "studio-salon-card-meta");
        metaRow.append(el("span", "studio-pill", cand.mode === "visual_first" ? "Visual-first" : "Thesis"));
        if (cand.styleLabel) metaRow.append(el("span", "studio-pill", String(cand.styleLabel)));
        if (cand.authorLabel) metaRow.append(el("span", "studio-pill", String(cand.authorLabel)));
        btn.append(metaRow);

        btn.addEventListener("click", () => selectCandidate(cand.index));
        cardButtons.set(cand.index, btn);
        grid.append(btn);
      }

      wrap.append(grid, detailSlot);
      container.append(wrap);
      return;
    }
    if (kind === "round") {
      const card = el("div", "studio-round-card");
      const head = el("div", "studio-round-head");
      const rNum = block.visualRound || block.round || 1;
      head.append(el("span", null, `Round ${rNum}`));
      if (block.specTag) head.append(el("span", "studio-pill", block.specTag));
      if (block.understoodWell) {
        head.append(el("span", "studio-pill is-ok", "Understood"));
      } else {
        head.append(el("span", "studio-pill is-warn", "Needs revision"));
      }
      if (block.selectedForFinal) {
        head.append(el("span", "studio-pill is-ok", "Selected for final"));
      } else if (block.isFinalRound && !block.understoodWell) {
        head.append(el("span", "studio-pill", "Final evaluation · no further rewrite"));
      }
      if (block.revisionType && block.revisionApplied) {
        head.append(el("span", "studio-pill", block.revisionType.replace(/_/g, " ")));
      }
      if (block.usedCanvasEditRender) {
        head.append(el("span", "studio-pill", "canvas img2img"));
      }
      card.append(head);

      const imgs = Array.isArray(block.images) ? block.images : [];
      if (imgs.length > 0) {
        const grid = el("div", "studio-draft-gallery");
        for (const it of imgs) {
          const fullSrc = resolveStudioAssetUrl(it?.imageUrl || it?.url);
          if (!fullSrc) continue;
          const thumbSrc = resolveStudioAssetUrl(it?.thumbUrl) || studioThumbUrl(fullSrc) || fullSrc;
          const lbl = String(it?.label || `Draft Round ${rNum}`).trim();
          const icard = el("div", "studio-draft-card");
          icard.append(el("div", "studio-draft-card-head", lbl));
          const btn = el("button", "studio-draft-img-btn");
          btn.type = "button";
          btn.title = "View full-size draft";
          const img = el("img", "studio-draft-img");
          img.src = thumbSrc;
          img.alt = lbl;
          img.loading = "lazy";
          img.referrerPolicy = "no-referrer";
          btn.addEventListener("click", () => openDraftLightbox(fullSrc, lbl));
          btn.append(img);
          icard.append(btn);
          grid.append(icard);
        }
        if (grid.childNodes.length > 0) card.append(grid);
      }

      const viewers = Array.isArray(block.viewers) ? block.viewers : [];
      for (const v of viewers) {
        if (!v || !v.text) continue;
        const vbox = el("div", "studio-round-viewer");
        const prefix = v.stateless === false ? "Viewer" : "Fresh Stateless Viewer";
        vbox.append(
          el("div", "studio-round-viewer-head", `${prefix} · ${v.model || "Model"}`),
          el("div", "studio-round-viewer-body", String(v.text))
        );
        card.append(vbox);
      }

      const kv = el("div", "studio-round-kv");
      const addKv = (k, val) => {
        const s = String(val || "").trim();
        if (!s) return;
        const row = el("div", "studio-round-kv-line");
        row.append(el("strong", null, `${k}: `), document.createTextNode(s));
        kv.append(row);
      };
      addKv("What was wrong", block.problemDiagnosed);
      addKv(block.revisionApplied ? "Changed it TO" : "Decision", block.intendedChange || block.revisionSummary);
      if (block.editCanvasInstruction) {
        const pgBit = Array.isArray(block.editCanvasPages) && block.editCanvasPages.length
          ? ` (pages ${block.editCanvasPages.join(", ")})`
          : "";
        addKv(`Canvas img2img edit${pgBit}`, block.editCanvasInstruction);
      }
      if (Array.isArray(block.preserveElements) && block.preserveElements.length) {
        addKv("Preserved", block.preserveElements.join(" · "));
      }
      if (block.comparison && block.comparison !== block.problemDiagnosed) {
        const cmpDet = el("details", "studio-nested-group");
        cmpDet.append(el("summary", null, `Author comparison (${block.authorLabel || "Author"})`));
        const cmpBody = el("div", "studio-nested-body");
        cmpBody.append(el("div", "studio-round-kv-line", String(block.comparison)));
        cmpDet.append(cmpBody);
        kv.append(cmpDet);
      }
      if (kv.childNodes.length > 0) card.append(kv);

      const diffs = [
        ["Show prompt diff", block.promptDiff],
        ["Show split instruction diff", block.splitDiff],
        ["Show descriptor edit diff", block.descriptorDiff],
      ];
      for (const [dTitle, dObj] of diffs) {
        if (!dObj || (!dObj.before && !dObj.after)) continue;
        const pre = makeDiffElement(dObj.before, dObj.after);
        if (!pre) continue;
        const dDet = el("details", "studio-nested-group");
        dDet.append(el("summary", null, dTitle));
        const dBody = el("div", "studio-nested-body");
        dBody.append(pre);
        dDet.append(dBody);
        card.append(dDet);
      }

      container.append(card);
      return;
    }
    if (kind === "gallery" && Array.isArray(block.items) && block.items.length > 0) {
      const box = el("div", "studio-stage-step");
      if (block.label) box.append(el("div", "studio-stage-step-head", block.label));
      const grid = el("div", "studio-draft-gallery");
      for (const item of block.items) {
        if (!item || typeof item !== "object") continue;
        const fullSrc = resolveStudioAssetUrl(item.imageUrl || item.url);
        if (!fullSrc) continue;
        const thumbSrc = resolveStudioAssetUrl(item.thumbUrl) || studioThumbUrl(fullSrc) || fullSrc;
        const label = String(item.label || "Draft").trim();
        const caption = String(item.caption || "").trim();
        const card = el("div", "studio-draft-card");
        card.append(el("div", "studio-draft-card-head", label));
        const btn = el("button", "studio-draft-img-btn");
        btn.type = "button";
        btn.title = "View full-size draft";
        const img = el("img", "studio-draft-img");
        img.src = thumbSrc;
        img.alt = label;
        img.loading = "lazy";
        img.referrerPolicy = "no-referrer";
        btn.addEventListener("click", () => openDraftLightbox(fullSrc, label));
        btn.append(img);
        card.append(btn);
        if (caption) card.append(el("div", "studio-draft-caption", caption));
        grid.append(card);
      }
      if (grid.childNodes.length > 0) {
        box.append(grid);
        container.append(box);
      }
      return;
    }
    if (kind === "items" && Array.isArray(block.items) && block.items.length > 0) {
      const PREVIEW_CHARS = 240;
      const PREVIEW_LINES = 3;
      const ul = el("ul", "studio-context-list");
      for (const rawItem of block.items) {
        const li = el("li");
        const parsed = parseContextItem(rawItem);
        const head = el("div", "studio-context-item-head");
        if (parsed.role) head.append(el("span", "studio-pill is-ok", parsed.role.replace(/_/g, " ")));
        if (parsed.meta) head.append(el("span", null, parsed.meta));
        if (parsed.text.length > PREVIEW_CHARS) {
          head.append(el("span", "studio-pill", `${parsed.text.length.toLocaleString()} chars`));
        }
        if (parsed.url) {
          const a = el("a", "studio-source-link-pill", "Open source");
          a.href = parsed.url;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          head.append(a);
        }
        if (head.childNodes.length > 0) li.append(head);
        if (parsed.contribution) {
          li.append(el("div", "studio-context-item-contrib", `Used for: ${parsed.contribution}`));
        }
        if (parsed.text) {
          const lines = parsed.text.split("\n");
          const needsClip = parsed.text.length > PREVIEW_CHARS || lines.length > PREVIEW_LINES;
          if (!needsClip) {
            li.append(el("div", "studio-context-item-text", parsed.text));
          } else {
            const previewText = (lines.length > PREVIEW_LINES ? lines.slice(0, PREVIEW_LINES).join("\n") : parsed.text)
              .slice(0, PREVIEW_CHARS)
              .trimEnd() + "…";
            const textEl = el("div", "studio-context-item-text", previewText);
            const btn = el("button", "studio-context-toggle", `Show full text (${parsed.text.length.toLocaleString()} chars)`);
            btn.type = "button";
            let expanded = false;
            btn.addEventListener("click", () => {
              expanded = !expanded;
              textEl.textContent = expanded ? parsed.text : previewText;
              btn.textContent = expanded ? "Collapse" : `Show full text (${parsed.text.length.toLocaleString()} chars)`;
            });
            li.append(textEl, btn);
          }
        }
        if (parsed.imageUrl) {
          const img = el("img", "studio-detail-thumb");
          img.src = studioThumbUrl(parsed.imageUrl) || parsed.imageUrl;
          img.alt = parsed.meta || parsed.rawLabel;
          img.loading = "lazy";
          img.referrerPolicy = "no-referrer";
          img.style.cursor = "zoom-in";
          img.addEventListener("click", () => openDraftLightbox(parsed.imageUrl, parsed.meta || parsed.rawLabel));
          li.append(img);
        }
        ul.append(li);
      }
      if (block.collapsibleGroup) {
        const grp = el("details", "studio-nested-group");
        grp.append(el("summary", null, block.label || `Other items (${block.items.length})`));
        const gBody = el("div", "studio-nested-body");
        gBody.append(ul);
        grp.append(gBody);
        container.append(grp);
      } else {
        if (block.label) container.append(el("strong", null, block.label));
        container.append(ul);
      }
    }
  }

  function appendDetailsSections(container, creation, { idPrefix, openSet = state.openTraceIds, includeCopyChain = false } = {}) {
    const summaryCard = renderCreationSummaryCard(creation);
    if (summaryCard) container.append(summaryCard);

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

    const isComic = creation.kind === "comic";
    const pages = Array.isArray(creation.pages) ? creation.pages : [];
    const hasPages = pages.length > 0;
    const hasComicPages = Array.isArray(draft.pagePrompts) && draft.pagePrompts.length > 0;
    const available = state.imageGenerators || [];
    const availAssistants = (state.assistantModels || []).filter((m) => m.available);

    // 1. Prominent top segmented toggle
    //    - Singles: Base image | Descriptor image
    //    - Comics:  Entire comic (all N pages) | This page | Descriptor
    const modeBar = el("div", isComic ? "studio-regen-mode-bar is-three" : "studio-regen-mode-bar");
    modeBar.setAttribute("role", "group");
    modeBar.setAttribute("aria-label", "Regenerate output type");
    modeBar.dataset.regenModeGroup = creation.id;
    modeBar.dataset.activeMode = draft.mode;

    let btnComic = null;
    if (isComic) {
      btnComic = el("button", "studio-regen-mode-btn");
      btnComic.type = "button";
      btnComic.dataset.regenModeBtn = "comic";
      const countLbl = hasComicPages ? `All ${draft.pagePrompts.length} pages · new comic` : "Split & render comic";
      btnComic.append(el("span", "studio-regen-mode-title", "Entire comic"), el("span", "studio-regen-mode-sub", countLbl));
      modeBar.append(btnComic);
    }

    const btnBase = el("button", "studio-regen-mode-btn");
    btnBase.type = "button";
    btnBase.dataset.regenModeBtn = "base";
    btnBase.append(
      el("span", "studio-regen-mode-title", isComic ? "This page" : "Base image"),
      el("span", "studio-regen-mode-sub", isComic ? `Page ${draft.sourcePageNum || 1} · text-to-image` : "New artwork · text-to-image")
    );

    const btnDesc = el("button", "studio-regen-mode-btn");
    btnDesc.type = "button";
    btnDesc.dataset.regenModeBtn = "descriptor";
    btnDesc.append(
      el("span", "studio-regen-mode-title", isComic ? "Descriptor" : "Descriptor image"),
      el("span", "studio-regen-mode-sub", isComic ? "Annotate page · image-to-image" : "Annotate existing · image-to-image")
    );

    modeBar.append(btnBase, btnDesc);
    root.append(modeBar);

    // Sub-mode selector inside Entire comic: Keep existing N page prompts vs Re-split from source script
    const comicSubRow = el("div", "studio-regen-submode-row");
    comicSubRow.dataset.regenComicSubRow = creation.id;
    const btnSubExisting = el("button", "studio-btn");
    btnSubExisting.type = "button";
    btnSubExisting.dataset.regenComicSub = "comic_all_pages";
    btnSubExisting.textContent = hasComicPages ? `Keep existing ${draft.pagePrompts.length} page prompts` : "Keep existing page prompts";
    const btnSubResplit = el("button", "studio-btn");
    btnSubResplit.type = "button";
    btnSubResplit.dataset.regenComicSub = "comic_resplit";
    btnSubResplit.textContent = "Re-split from source script";
    comicSubRow.append(btnSubExisting, btnSubResplit);
    comicSubRow.hidden = !(isComic && isFullComicMode(draft.mode));
    root.append(comicSubRow);

    const modeNote = el("div", "studio-regen-mode-note");
    modeNote.dataset.regenModeNote = creation.id;
    root.append(modeNote);

    const controls = el("div", "studio-regen-controls");

    // 2. Source image selector when editing into a Descriptor and multiple pages/takes exist
    const srcImgWrap = el("label", "studio-regen-field");
    srcImgWrap.append(el("span", null, "Source image to annotate"));
    const srcImgSel = el("select", "studio-select");
    srcImgSel.dataset.regenSourceImage = creation.id;
    srcImgSel.disabled = Boolean(draft.running);
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      const lbl = `${i + 1}. ${formatTakeLabel(creation, p, i)}`;
      const opt = el("option", null, lbl);
      opt.value = String(i);
      if (i === draft.sourceImagePageIndex) opt.selected = true;
      srcImgSel.append(opt);
    }
    srcImgWrap.append(srcImgSel);
    srcImgWrap.hidden = draft.mode !== "descriptor" || pages.length <= 1;
    controls.append(srcImgWrap);

    // 2b. Comic split writer dropdown (shown only in comic_resplit mode)
    const splitWriterWrap = el("label", "studio-regen-field");
    splitWriterWrap.append(el("span", null, "Comic split writer"));
    const splitWriterSel = el("select", "studio-select");
    splitWriterSel.dataset.regenSplitWriter = creation.id;
    splitWriterSel.disabled = Boolean(draft.running) || availAssistants.length === 0;
    if (availAssistants.length > 0) {
      for (const m of availAssistants) {
        const opt = el("option", null, m.label);
        opt.value = m.key;
        if (m.key === draft.splitWriter) opt.selected = true;
        splitWriterSel.append(opt);
      }
    } else {
      const opt = el("option", null, "No split writer models loaded");
      opt.value = "";
      splitWriterSel.append(opt);
    }
    splitWriterWrap.append(splitWriterSel);
    splitWriterWrap.hidden = draft.mode !== "comic_resplit";
    controls.append(splitWriterWrap);

    // 3. Target image model dropdown: SOTA models at top, separator bar, Other models below, ✓ done markers
    const modelWrap = el("label", "studio-regen-field");
    modelWrap.append(el("span", null, "Target image model"));
    const modelSel = el("select", "studio-select");
    modelSel.dataset.regenModel = creation.id;
    modelSel.disabled = Boolean(draft.running);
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
    for (const tier of ["standard", "high", "max", "ultra"]) {
      const opt = el("option", null, tier === "ultra" ? "ultra (8K on Nano Banana 3)" : tier);
      opt.value = tier;
      if (tier === draft.detail) opt.selected = true;
      detailSel.append(opt);
    }
    detailSel.addEventListener("change", () => {
      draft.detail = detailSel.value;
    });
    detailWrap.append(detailSel);
    controls.append(detailWrap);

    const fromPagePill = isComic && draft.sourcePageNum
      ? el("span", "studio-pill", `from page ${draft.sourcePageNum}`)
      : null;
    if (fromPagePill) {
      fromPagePill.hidden = draft.mode !== "base";
      controls.append(fromPagePill);
    }
    root.append(controls);

    const doneSummaryRow = el("div", "studio-regen-done-row");
    root.append(doneSummaryRow);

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

    // Re-split extra fields (Split instruction + Style note) shown only in comic_resplit mode
    const resplitFields = el("div", "studio-regen-resplit-fields");
    resplitFields.dataset.regenResplitFields = creation.id;
    const splitInstWrap = el("label", "studio-regen-field");
    splitInstWrap.append(el("span", null, "Comic split instruction"));
    const splitInstTa = el("textarea", "studio-textarea");
    splitInstTa.rows = 2;
    splitInstTa.dataset.regenSplitInstruction = creation.id;
    splitInstTa.disabled = Boolean(draft.running);
    splitInstTa.value = draft.splitInstruction || "";
    splitInstTa.placeholder = "Page count, pacing, panel style, character consistency...";
    splitInstWrap.append(splitInstTa);

    const styleNoteWrap = el("label", "studio-regen-field");
    styleNoteWrap.append(el("span", null, "Style note (optional)"));
    const styleNoteInput = el("input", "studio-text-input");
    styleNoteInput.type = "text";
    styleNoteInput.dataset.regenStyleNote = creation.id;
    styleNoteInput.disabled = Boolean(draft.running);
    styleNoteInput.value = draft.styleNote || "";
    styleNoteInput.placeholder = "Visual medium, palette, lighting...";
    styleNoteWrap.append(styleNoteInput);
    resplitFields.append(splitInstWrap, styleNoteWrap);
    resplitFields.hidden = draft.mode !== "comic_resplit";
    root.append(resplitFields);

    // Multi-page per-page prompt editors (shown in comic_all_pages mode)
    const comicPagesWrap = el("div", "studio-comic-page-prompts");
    comicPagesWrap.dataset.regenComicPages = creation.id;
    const pageCharHints = [];
    const renderComicPageEditors = () => {
      comicPagesWrap.textContent = "";
      pageCharHints.length = 0;
      const list = Array.isArray(draft.pagePrompts) ? draft.pagePrompts : [];
      list.forEach((entry, pIdx) => {
        const block = el("div", "studio-comic-page-block");
        const head = el("div", "studio-comic-page-head");
        const lbl = el("span", "studio-comic-page-title", `Page ${pIdx + 1} · ${entry.title || `Page ${pIdx + 1}`}`);
        const hint = el("span", "studio-status-inline");
        head.append(lbl, hint);
        const pta = el("textarea", "studio-textarea studio-comic-page-ta");
        pta.rows = 5;
        pta.dataset.regenPagePrompt = String(pIdx);
        pta.disabled = Boolean(draft.running);
        pta.value = entry.prompt || "";
        pta.placeholder = `Prompt for page ${pIdx + 1}...`;
        pta.addEventListener("input", () => {
          entry.prompt = pta.value;
          draft.error = "";
          updateCharHint();
          renderFeedback();
        });
        block.append(head, pta);
        comicPagesWrap.append(block);
        pageCharHints.push({ entry, hint });
      });
    };
    renderComicPageEditors();
    comicPagesWrap.hidden = draft.mode !== "comic_all_pages";
    root.append(comicPagesWrap);

    // Single prompt textarea (used in base, descriptor, and comic_resplit modes)
    const ta = el("textarea", "studio-textarea studio-regen-prompt");
    ta.dataset.regenPrompt = creation.id;
    ta.rows = 11;
    ta.disabled = Boolean(draft.running);
    ta.value = draft.prompt || "";
    ta.hidden = draft.mode === "comic_all_pages";
    const updatePromptPlaceholder = () => {
      if (draft.mode === "descriptor") {
        ta.placeholder = "Descriptor edit instructions: specify 2–5 (or up to 5–7 with open visual room) in-medium notations/callouts to add onto the selected image...";
      } else if (draft.mode === "comic_resplit") {
        ta.placeholder = "Full comic script / story prompt to re-split into pages...";
      } else {
        ta.placeholder = "Artwork prompt (optional edits) for generating a new image take...";
      }
    };
    updatePromptPlaceholder();
    root.append(ta);

    const charHint = el("span", "studio-status-inline");
    const getEligibleModels = () => (draft.mode === "descriptor"
      ? available.filter((g) => g.imageCapable)
      : available);

    const updateModeBanner = () => {
      const m = draft.mode;
      const fullComic = isComic && isFullComicMode(m);
      const isDesc = m === "descriptor" && hasPages;
      modeBar.dataset.activeMode = m;
      if (btnComic) {
        btnComic.classList.toggle("is-active", fullComic);
        btnComic.setAttribute("aria-pressed", String(fullComic));
        btnComic.disabled = Boolean(draft.running);
      }
      btnBase.classList.toggle("is-active", m === "base");
      btnBase.setAttribute("aria-pressed", String(m === "base"));
      btnBase.disabled = Boolean(draft.running);
      btnDesc.classList.toggle("is-active", isDesc);
      btnDesc.setAttribute("aria-pressed", String(isDesc));
      btnDesc.disabled = Boolean(draft.running) || !hasPages;

      comicSubRow.hidden = !fullComic;
      btnSubExisting.classList.toggle("active", m === "comic_all_pages");
      btnSubExisting.disabled = Boolean(draft.running) || !hasComicPages;
      btnSubResplit.classList.toggle("active", m === "comic_resplit");
      btnSubResplit.disabled = Boolean(draft.running);

      srcImgWrap.hidden = !isDesc || pages.length <= 1;
      splitWriterWrap.hidden = m !== "comic_resplit";
      if (fromPagePill) fromPagePill.hidden = m !== "base";
      resplitFields.hidden = m !== "comic_resplit";
      comicPagesWrap.hidden = m !== "comic_all_pages";
      ta.hidden = m === "comic_all_pages";

      if (m === "comic_all_pages") {
        const n = draft.pagePrompts.length;
        modeNote.textContent = `Output: New ${n}-page comic rendering all ${n} page prompts below (published as a linked comic; original stays intact).`;
        modeNote.className = "studio-regen-mode-note is-descriptor";
      } else if (m === "comic_resplit") {
        const sw = availAssistants.find((a) => a.key === draft.splitWriter)?.label || draft.splitWriter || "split writer";
        modeNote.textContent = `Output: Re-split script via ${sw} and render every page into a new linked comic.`;
        modeNote.className = "studio-regen-mode-note is-descriptor";
      } else if (isDesc) {
        const sIdx = typeof draft.sourceImagePageIndex === "number" && draft.sourceImagePageIndex >= 0 && draft.sourceImagePageIndex < pages.length
          ? draft.sourceImagePageIndex
          : 0;
        const sLabel = formatTakeLabel(creation, pages[sIdx], sIdx);
        modeNote.textContent = `Output: Descriptor image — editing #${sIdx + 1} (${sLabel}) with in-medium annotations.`;
        modeNote.className = "studio-regen-mode-note is-descriptor";
      } else {
        modeNote.textContent = isComic
          ? `Output: Single-page take attached to this comic (from page ${draft.sourcePageNum || 1}).`
          : "Output: Standalone base image (text-to-image, no input image attached).";
        modeNote.className = "studio-regen-mode-note";
      }
    };

    const populateModelSelect = () => {
      modelSel.textContent = "";
      const eligible = getEligibleModels();
      const doneCounts = getDoneGeneratorCounts(creation, draft.mode);
      const modeShort = isFullComicMode(draft.mode) ? "full comic" : draft.mode;

      if (doneCounts.size > 0) {
        const names = [...doneCounts.entries()].map(([k, n]) => (
          n > 1 ? `${formatGeneratorLabel(k)} ×${n}` : formatGeneratorLabel(k)
        ));
        doneSummaryRow.textContent = `Already done (${modeShort}): ${names.join(", ")}`;
        doneSummaryRow.hidden = false;
      } else {
        doneSummaryRow.textContent = "";
        doneSummaryRow.hidden = true;
      }

      if (eligible.length === 0) {
        const opt = el("option", null, draft.mode === "descriptor"
          ? "No image-edit models available"
          : "No image models loaded");
        opt.value = "";
        modelSel.append(opt);
        draft.generator = "";
        return;
      }

      if (!eligible.some((g) => g.key === draft.generator)) {
        const placeholder = el("option", null, "Choose an image model…");
        placeholder.value = "";
        placeholder.selected = true;
        modelSel.append(placeholder);
        draft.generator = "";
      }

      const makeOption = (g) => {
        const cnt = doneCounts.get(g.key) || 0;
        const doneTag = cnt > 1 ? ` — ✓ done ×${cnt}` : (cnt === 1 ? " — ✓ done" : "");
        const opt = el("option", null, `${g.label} (${g.key})${doneTag}`);
        opt.value = g.key;
        if (cnt > 0) opt.dataset.alreadyDone = String(cnt);
        if (g.isSota) opt.dataset.sota = "1";
        if (g.key === draft.generator) opt.selected = true;
        return opt;
      };

      const sotaGens = eligible.filter((g) => g.isSota);
      const otherGens = eligible.filter((g) => !g.isSota);

      if (sotaGens.length > 0 && otherGens.length > 0) {
        const sotaGroup = document.createElement("optgroup");
        sotaGroup.label = "SOTA Models";
        for (const g of sotaGens) sotaGroup.append(makeOption(g));
        modelSel.append(sotaGroup);

        const barOpt = el("option", null, "────────────────────────");
        barOpt.disabled = true;
        barOpt.dataset.sotaSeparator = "1";
        modelSel.append(barOpt);

        const otherGroup = document.createElement("optgroup");
        otherGroup.label = "Other Models";
        for (const g of otherGens) otherGroup.append(makeOption(g));
        modelSel.append(otherGroup);
      } else {
        for (const g of eligible) modelSel.append(makeOption(g));
      }
    };

    const updateCharHint = () => {
      const selectedGen = available.find((g) => g.key === draft.generator) || null;
      const maxChars = draft.mode === "descriptor"
        ? (selectedGen?.maxImagePromptChars ?? selectedGen?.maxPromptChars ?? null)
        : (selectedGen?.maxPromptChars ?? null);

      if (draft.mode === "comic_all_pages") {
        let over = 0;
        for (const { entry, hint } of pageCharHints) {
          const len = [...String(entry.prompt || "")].length;
          if (maxChars) {
            hint.textContent = `${len.toLocaleString()} / ${maxChars.toLocaleString()}`;
            const bad = len > maxChars;
            hint.className = bad ? "studio-status-inline err" : "studio-status-inline";
            if (bad) over++;
          } else {
            hint.textContent = `${len.toLocaleString()} chars`;
            hint.className = "studio-status-inline";
          }
        }
        charHint.textContent = over > 0
          ? `${over} page(s) over model limit`
          : `${pageCharHints.length} page prompt(s)`;
        charHint.className = over > 0 ? "studio-status-inline err" : "studio-status-inline";
        return;
      }

      const len = [...String(draft.prompt || "")].length;
      if (maxChars && draft.mode !== "comic_resplit") {
        charHint.textContent = `${len.toLocaleString()} / ${maxChars.toLocaleString()} chars`;
        charHint.className = len > maxChars ? "studio-status-inline err" : "studio-status-inline";
      } else {
        charHint.textContent = `${len.toLocaleString()} chars`;
        charHint.className = "studio-status-inline";
      }
    };

    updateModeBanner();
    populateModelSelect();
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
      if (draft.regeneratedCreationId && !draft.running) {
        const openNewBtn = el("button", "studio-btn", "Open new comic");
        openNewBtn.type = "button";
        openNewBtn.addEventListener("click", () => {
          const cid = draft.regeneratedCreationId;
          if (studioViewer?.isOpen()) {
            studioViewer.open(studioItemId(cid, 0));
          } else {
            scrollToCreation(cid);
          }
        });
        feedbackRow.append(openNewBtn);
      }
      feedbackRow.hidden = feedbackRow.childNodes.length === 0;
    };
    renderFeedback();

    const actionRow = el("div", "studio-idea-actions");
    const genBtn = el("button", "studio-btn studio-btn-primary", "");
    genBtn.type = "button";
    const syncGenButtonLabel = () => {
      const eligible = getEligibleModels();
      if (draft.running) {
        genBtn.textContent = "Generating...";
      } else if (draft.mode === "comic_all_pages") {
        genBtn.textContent = `Generate ${draft.pagePrompts.length}-page comic`;
      } else if (draft.mode === "comic_resplit") {
        genBtn.textContent = "Split & generate comic";
      } else if (draft.mode === "descriptor") {
        genBtn.textContent = "Generate Descriptor";
      } else {
        genBtn.textContent = isComic ? "Generate page" : "Generate";
      }
      genBtn.disabled = Boolean(draft.running) || eligible.length === 0;
    };
    syncGenButtonLabel();
    genBtn.addEventListener("click", () => startRegenerate(creation));

    const saveActivePromptBuffer = () => {
      if (draft.mode === "descriptor") draft.descriptorPrompt = ta.value;
      else if (draft.mode === "comic_resplit") draft.comicScriptPrompt = ta.value;
      else if (draft.mode === "base") draft.basePrompt = ta.value;
    };

    const switchRegenMode = (nextMode) => {
      let target = nextMode;
      if (target === "comic") {
        target = (draft.comicSubMode === "comic_resplit" || !hasComicPages) ? "comic_resplit" : "comic_all_pages";
      }
      if (target === "descriptor" && !hasPages) target = "base";
      if (draft.mode === target) return;
      saveActivePromptBuffer();

      draft.mode = target;
      if (isFullComicMode(target)) draft.comicSubMode = target;
      if (target === "descriptor") {
        draft.prompt = draft.descriptorPrompt;
        draft.defaultPrompt = draft.defaultDescriptorPrompt;
      } else if (target === "comic_resplit") {
        draft.prompt = draft.comicScriptPrompt;
        draft.defaultPrompt = draft.defaultComicScriptPrompt;
      } else if (target === "base") {
        draft.prompt = draft.basePrompt;
        draft.defaultPrompt = draft.defaultBasePrompt;
      }
      draft.error = "";
      ta.value = draft.prompt || "";
      if (target === "descriptor" && draft.sourceImagePageIndex == null && pages.length > 0) {
        draft.sourceImagePageIndex = 0;
        srcImgSel.value = "0";
      }
      updateModeBanner();
      updatePromptPlaceholder();
      populateModelSelect();
      updateCharHint();
      syncGenButtonLabel();
      renderFeedback();
    };
    if (btnComic) btnComic.addEventListener("click", () => switchRegenMode("comic"));
    btnBase.addEventListener("click", () => switchRegenMode("base"));
    btnDesc.addEventListener("click", () => switchRegenMode("descriptor"));
    btnSubExisting.addEventListener("click", () => switchRegenMode("comic_all_pages"));
    btnSubResplit.addEventListener("click", () => switchRegenMode("comic_resplit"));

    srcImgSel.addEventListener("change", () => {
      draft.sourceImagePageIndex = Number(srcImgSel.value);
      draft.error = "";
      updateModeBanner();
    });
    splitWriterSel.addEventListener("change", () => {
      draft.splitWriter = splitWriterSel.value;
      draft.error = "";
      updateModeBanner();
    });
    splitInstTa.addEventListener("input", () => {
      draft.splitInstruction = splitInstTa.value;
      draft.error = "";
    });
    styleNoteInput.addEventListener("input", () => {
      draft.styleNote = styleNoteInput.value;
      draft.error = "";
    });
    modelSel.addEventListener("change", () => {
      draft.generator = modelSel.value;
      draft.error = "";
      updateCharHint();
      renderFeedback();
    });
    ta.addEventListener("input", () => {
      draft.prompt = ta.value;
      saveActivePromptBuffer();
      draft.error = "";
      updateCharHint();
      renderFeedback();
    });

    const resetBtn = el("button", "studio-btn", isComic ? "Reset prompts" : "Reset prompt");
    resetBtn.type = "button";
    resetBtn.disabled = Boolean(draft.running);
    resetBtn.addEventListener("click", () => {
      draft.error = "";
      if (draft.mode === "comic_all_pages") {
        draft.pagePrompts = draft.defaultPagePrompts.map((p) => ({ ...p }));
        renderComicPageEditors();
      } else if (draft.mode === "comic_resplit") {
        draft.prompt = draft.defaultComicScriptPrompt || "";
        draft.comicScriptPrompt = draft.prompt;
        draft.splitInstruction = draft.defaultSplitInstruction || "";
        draft.styleNote = draft.defaultStyleNote || "";
        ta.value = draft.prompt;
        splitInstTa.value = draft.splitInstruction;
        styleNoteInput.value = draft.styleNote;
      } else {
        draft.prompt = draft.defaultPrompt || "";
        saveActivePromptBuffer();
        ta.value = draft.prompt;
      }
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
    state.openFeedbackCreations.delete(creation.id);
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
    state.viewerFeedbackItemId = null;
    state.viewerRegenItemId = itemId;
    studioViewer?.refresh();
  }

  function findAvailableAssistantKey(rawIdOrKey) {
    const clean = String(rawIdOrKey || "").trim();
    if (!clean) return "";
    const avail = (state.assistantModels || []).filter((m) => m.available);
    const match = avail.find((m) => m.key === clean || m.model === clean);
    return match ? match.key : "";
  }

  function ensureFeedbackDraft(creation, { forceReset = false } = {}) {
    if (!creation) return null;
    const existing = state.feedbackDraftByCreation.get(creation.id);
    if (existing && existing.running) return existing;
    if (existing && !forceReset) return existing;

    const avail = (state.assistantModels || []).filter((m) => m.available);
    const authorMatch = findAvailableAssistantKey(creation.authorModel);
    const defaultAuthor = authorMatch || (avail[0]?.key || "");
    const otherModel = avail.find((m) => m.key !== defaultAuthor);
    const defaultReviewers = otherModel
      ? [otherModel.key]
      : (avail[0] ? [avail[0].key] : []);
    const splitMatch = findAvailableAssistantKey(creation.splitWriterModel);
    const defaultSplit = splitMatch || defaultAuthor;

    const pages = Array.isArray(creation.pages) ? creation.pages : [];
    const activePage = pages[state.pageIndexByCreation.get(creation.id) || 0] || pages[0] || null;
    const availGens = state.imageGenerators || [];
    const defaultGen = activePage?.generator && availGens.some((g) => g.key === activePage.generator)
      ? activePage.generator
      : (availGens[0]?.key || "");

    const initialMode = pages.length > 0 ? "images_and_prompt" : "prompt_only";
    const defaultCritique = initialMode === "images_only"
      ? (state.feedbackDefaults.defaultBlindImagesPrompt || "")
      : (state.feedbackDefaults.defaultCritiquePrompt || "");
    const defaultRevision = state.feedbackDefaults.defaultRevisionPrompt || "";

    const draft = {
      reviewerModels: defaultReviewers,
      authorModel: defaultAuthor,
      inputMode: initialMode,
      focusInstruction: "",
      critiquePrompt: defaultCritique,
      critiquePromptCustom: false,
      revisionPrompt: defaultRevision,
      rerender: false,
      generator: defaultGen,
      shape: "auto",
      detail: "high",
      splitWriter: defaultSplit,
      running: false,
      feedbackJobId: "",
      statusText: "",
      statusKind: "",
      error: "",
      revisedCreationId: "",
    };
    state.feedbackDraftByCreation.set(creation.id, draft);
    return draft;
  }

  function renderFeedbackForm(creation, { inViewer = false, onClose } = {}) {
    const root = el("div", inViewer ? "studio-regen-form is-compact" : "studio-drawer studio-regen-form");
    if (inViewer) root.dataset.viewerFeedback = creation.id;
    else root.dataset.feedbackDrawer = creation.id;

    const draft = ensureFeedbackDraft(creation, { forceReset: false });
    if (!draft) return root;

    const availModels = (state.assistantModels || []).filter((m) => m.available);
    const availGens = state.imageGenerators || [];
    const hasPages = Array.isArray(creation.pages) && creation.pages.length > 0;

    if (availModels.length === 0) {
      const reloadRow = el("div", "studio-idea-actions");
      reloadRow.append(el("span", "studio-status-inline err", state.configError || "No LLM models available for feedback."));
      const retryCfg = el("button", "studio-btn", "Reload models");
      retryCfg.type = "button";
      retryCfg.addEventListener("click", async () => {
        await loadStudioConfig();
        ensureFeedbackDraft(creation, { forceReset: true });
        if (studioViewer?.isOpen()) studioViewer.refresh();
        else renderCreations();
      });
      reloadRow.append(retryCfg);
      root.append(reloadRow);
    }

    // 1. Reviewer model checkboxes (multi-select)
    const revField = el("div", "studio-regen-field");
    revField.style.width = "100%";
    revField.append(el("span", null, "Ask reviewer model(s) for blind-read feedback"));
    const checksWrap = el("div", "studio-model-checks");
    checksWrap.dataset.feedbackReviewers = creation.id;
    for (const m of availModels) {
      const checked = draft.reviewerModels.includes(m.key);
      const chip = el("label", `studio-check-chip${checked ? " is-checked" : ""}`);
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.value = m.key;
      cb.checked = checked;
      cb.disabled = Boolean(draft.running);
      cb.addEventListener("change", () => {
        if (cb.checked) {
          if (!draft.reviewerModels.includes(m.key)) draft.reviewerModels.push(m.key);
        } else {
          draft.reviewerModels = draft.reviewerModels.filter((k) => k !== m.key);
        }
        chip.classList.toggle("is-checked", cb.checked);
        draft.error = "";
        renderStatusRow();
      });
      chip.append(cb, document.createTextNode(m.label));
      checksWrap.append(chip);
    }
    revField.append(checksWrap);
    root.append(revField);

    // 2. Author model + Input mode controls
    const controls = el("div", "studio-regen-controls");

    const authorWrap = el("label", "studio-regen-field");
    authorWrap.append(el("span", null, "Revision author model"));
    const authorSel = el("select", "studio-select");
    authorSel.dataset.feedbackAuthor = creation.id;
    authorSel.disabled = Boolean(draft.running) || availModels.length === 0;
    for (const m of availModels) {
      const opt = el("option", null, m.label);
      opt.value = m.key;
      if (m.key === draft.authorModel) opt.selected = true;
      authorSel.append(opt);
    }
    authorSel.addEventListener("change", () => {
      draft.authorModel = authorSel.value;
      draft.error = "";
    });
    authorWrap.append(authorSel);
    controls.append(authorWrap);

    const modeWrap = el("label", "studio-regen-field");
    modeWrap.append(el("span", null, "What reviewers see"));
    const modeSel = el("select", "studio-select");
    modeSel.dataset.feedbackMode = creation.id;
    modeSel.disabled = Boolean(draft.running);
    const modeOptions = hasPages
      ? [
          ["images_and_prompt", `Rendered images (${creation.pages.length}) + prompts`],
          ["images_only", `Rendered images only (${creation.pages.length}, blind visual test)`],
          ["prompt_only", "Prompts / script only (text test)"],
        ]
      : [["prompt_only", "Prompts / script only (no rendered images)"]];
    if (!modeOptions.some(([v]) => v === draft.inputMode)) {
      draft.inputMode = modeOptions[0][0];
    }
    for (const [val, lbl] of modeOptions) {
      const opt = el("option", null, lbl);
      opt.value = val;
      if (val === draft.inputMode) opt.selected = true;
      modeSel.append(opt);
    }
    modeSel.addEventListener("change", () => {
      draft.inputMode = modeSel.value;
      draft.error = "";
      if (!draft.critiquePromptCustom) {
        draft.critiquePrompt = draft.inputMode === "images_only"
          ? (state.feedbackDefaults.defaultBlindImagesPrompt || "")
          : (state.feedbackDefaults.defaultCritiquePrompt || "");
        if (critPromptTa) critPromptTa.value = draft.critiquePrompt;
      }
    });
    modeWrap.append(modeSel);
    controls.append(modeWrap);
    root.append(controls);

    // 3. Optional owner focus textarea
    const ta = el("textarea", "studio-textarea");
    ta.dataset.feedbackFocus = creation.id;
    ta.rows = inViewer ? 3 : 3;
    ta.disabled = Boolean(draft.running);
    ta.value = draft.focusInstruction || "";
    ta.placeholder = "Optional extra focus for reviewers and revision author...";
    ta.addEventListener("input", () => {
      draft.focusInstruction = ta.value;
      draft.error = "";
    });
    root.append(ta);

    // 3b. Editable reviewer & revision prompt templates (R2.4: visible, never hidden in C#)
    const promptsDetails = document.createElement("details");
    promptsDetails.className = "studio-feedback-prompts";
    const promptsSummary = el("summary", null, "Reviewer & revision prompts (editable)");
    const promptsBody = el("div", "studio-feedback-prompts-body");

    const critLabel = el("label", "studio-regen-field");
    critLabel.append(el("span", null, "Reviewer prompt (images-only mode sends only this + the image, no prompt or title)"));
    const critPromptTa = el("textarea", "studio-textarea");
    critPromptTa.dataset.feedbackCritiquePrompt = creation.id;
    critPromptTa.rows = 3;
    critPromptTa.disabled = Boolean(draft.running);
    if (!draft.critiquePrompt && !draft.critiquePromptCustom) {
      draft.critiquePrompt = draft.inputMode === "images_only"
        ? (state.feedbackDefaults.defaultBlindImagesPrompt || "")
        : (state.feedbackDefaults.defaultCritiquePrompt || "");
    }
    critPromptTa.value = draft.critiquePrompt || "";
    critPromptTa.addEventListener("input", () => {
      draft.critiquePrompt = critPromptTa.value;
      draft.critiquePromptCustom = true;
    });
    critLabel.append(critPromptTa);

    const revPromptLabel = el("label", "studio-regen-field");
    revPromptLabel.append(el("span", null, "Revision author prompt"));
    const revPromptTa = el("textarea", "studio-textarea");
    revPromptTa.dataset.feedbackRevisionPrompt = creation.id;
    revPromptTa.rows = 3;
    revPromptTa.disabled = Boolean(draft.running);
    if (!draft.revisionPrompt) {
      draft.revisionPrompt = state.feedbackDefaults.defaultRevisionPrompt || "";
    }
    revPromptTa.value = draft.revisionPrompt || "";
    revPromptTa.addEventListener("input", () => {
      draft.revisionPrompt = revPromptTa.value;
    });
    revPromptLabel.append(revPromptTa);

    const resetPromptsBtn = el("button", "studio-btn", "Reset prompts to defaults");
    resetPromptsBtn.type = "button";
    resetPromptsBtn.disabled = Boolean(draft.running);
    resetPromptsBtn.addEventListener("click", () => {
      draft.critiquePromptCustom = false;
      draft.critiquePrompt = draft.inputMode === "images_only"
        ? (state.feedbackDefaults.defaultBlindImagesPrompt || "")
        : (state.feedbackDefaults.defaultCritiquePrompt || "");
      draft.revisionPrompt = state.feedbackDefaults.defaultRevisionPrompt || "";
      critPromptTa.value = draft.critiquePrompt;
      revPromptTa.value = draft.revisionPrompt;
    });

    promptsBody.append(critLabel, revPromptLabel, resetPromptsBtn);
    promptsDetails.append(promptsSummary, promptsBody);
    root.append(promptsDetails);

    // 4. Optional re-render toggle + target render controls
    const rerenderLabel = el("label", "studio-check-row");
    const rerenderCb = document.createElement("input");
    rerenderCb.type = "checkbox";
    rerenderCb.dataset.feedbackRerender = creation.id;
    rerenderCb.checked = Boolean(draft.rerender);
    rerenderCb.disabled = Boolean(draft.running) || availGens.length === 0;
    rerenderLabel.append(
      rerenderCb,
      document.createTextNode(
        creation.kind === "comic"
          ? "Split & render a new revised comic after incorporating feedback"
          : "Re-render revised artwork after incorporating feedback"
      )
    );
    root.append(rerenderLabel);

    const rerenderBox = el("div", "studio-regen-controls");
    rerenderBox.hidden = !draft.rerender;

    const genWrap = el("label", "studio-regen-field");
    genWrap.append(el("span", null, "Target image model"));
    const genSel = el("select", "studio-select");
    genSel.dataset.feedbackGenerator = creation.id;
    genSel.disabled = Boolean(draft.running) || availGens.length === 0;
    for (const g of availGens) {
      const opt = el("option", null, `${g.label} (${g.key})`);
      opt.value = g.key;
      if (g.key === draft.generator) opt.selected = true;
      genSel.append(opt);
    }
    genSel.addEventListener("change", () => { draft.generator = genSel.value; });
    genWrap.append(genSel);
    rerenderBox.append(genWrap);

    const shapeWrap = el("label", "studio-regen-field");
    shapeWrap.append(el("span", null, "Aspect (W:H or auto)"));
    const shapeInput = el("input", "studio-text-input");
    shapeInput.type = "text";
    shapeInput.setAttribute("list", "studio-shape-presets");
    shapeInput.dataset.feedbackShape = creation.id;
    shapeInput.disabled = Boolean(draft.running);
    shapeInput.value = draft.shape || "auto";
    shapeInput.addEventListener("input", () => { draft.shape = shapeInput.value.trim(); });
    shapeWrap.append(shapeInput);
    rerenderBox.append(shapeWrap);

    const detWrap = el("label", "studio-regen-field");
    detWrap.append(el("span", null, "Detail"));
    const detSel = el("select", "studio-select");
    detSel.dataset.feedbackDetail = creation.id;
    detSel.disabled = Boolean(draft.running);
    for (const tier of ["standard", "high", "max", "ultra"]) {
      const opt = el("option", null, tier === "ultra" ? "ultra (8K on Nano Banana 3)" : tier);
      opt.value = tier;
      if (tier === draft.detail) opt.selected = true;
      detSel.append(opt);
    }
    detSel.addEventListener("change", () => { draft.detail = detSel.value; });
    detWrap.append(detSel);
    rerenderBox.append(detWrap);

    if (creation.kind === "comic") {
      const splitWrap = el("label", "studio-regen-field");
      splitWrap.append(el("span", null, "Comic split writer"));
      const splitSel = el("select", "studio-select");
      splitSel.dataset.feedbackSplitWriter = creation.id;
      splitSel.disabled = Boolean(draft.running) || availModels.length === 0;
      for (const m of availModels) {
        const opt = el("option", null, m.label);
        opt.value = m.key;
        if (m.key === draft.splitWriter) opt.selected = true;
        splitSel.append(opt);
      }
      splitSel.addEventListener("change", () => { draft.splitWriter = splitSel.value; });
      splitWrap.append(splitSel);
      rerenderBox.append(splitWrap);
    }

    rerenderCb.addEventListener("change", () => {
      draft.rerender = rerenderCb.checked;
      rerenderBox.hidden = !draft.rerender;
    });
    root.append(rerenderBox);

    // 5. Status & recovery row
    const statusRow = el("div", "studio-idea-actions");
    const renderStatusRow = () => {
      statusRow.textContent = "";
      if (draft.error) {
        statusRow.append(el("span", "studio-status-inline err", draft.error));
        if (!draft.running) {
          const retryBtn = el("button", "studio-btn", "Retry");
          retryBtn.type = "button";
          retryBtn.addEventListener("click", () => startFeedback(creation));
          statusRow.append(retryBtn);
        }
      } else if (draft.statusText) {
        statusRow.append(el("span", `studio-status-inline${draft.statusKind ? ` ${draft.statusKind}` : ""}`, draft.statusText));
        if (draft.revisedCreationId && !draft.running) {
          const viewRevBtn = el("button", "studio-btn studio-btn-primary", "View revised comic");
          viewRevBtn.type = "button";
          viewRevBtn.addEventListener("click", async () => {
            if (studioViewer?.isOpen()) studioViewer.close();
            await loadCreations({ append: false });
            await scrollToCreation(draft.revisedCreationId);
          });
          statusRow.append(viewRevBtn);
        }
      }
      statusRow.hidden = statusRow.childNodes.length === 0;
    };
    renderStatusRow();

    // 6. Action buttons
    const actionRow = el("div", "studio-idea-actions");
    const submitBtn = el("button", "studio-btn studio-btn-primary", draft.running ? "Running feedback..." : "Send for feedback");
    submitBtn.type = "button";
    submitBtn.dataset.feedbackSubmit = creation.id;
    submitBtn.disabled = Boolean(draft.running) || availModels.length === 0;
    submitBtn.addEventListener("click", () => startFeedback(creation));

    const closeBtn = el("button", "studio-btn", "Close");
    closeBtn.type = "button";
    closeBtn.addEventListener("click", () => { if (onClose) onClose(); });

    actionRow.append(submitBtn, closeBtn);
    root.append(actionRow, statusRow);
    return root;
  }

  function openFeedbackForCreation(creation) {
    if (!creation) return;
    ensureFeedbackDraft(creation, { forceReset: false });
    state.openRegenCreations.delete(creation.id);
    state.openFeedbackCreations.add(creation.id);
    renderCreations();
    scrollToCreation(creation.id);
  }

  function toggleViewerFeedback(creation, itemId) {
    if (!creation) return;
    if (state.viewerFeedbackItemId === itemId) {
      state.viewerFeedbackItemId = null;
      studioViewer?.refresh();
      return;
    }
    ensureFeedbackDraft(creation, { forceReset: false });
    state.viewerRegenItemId = null;
    state.viewerFeedbackItemId = itemId;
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
      const feedbackDraft = state.feedbackDraftByCreation.get(creation.id) || null;

      pages.forEach((page, pageIdx) => {
        if (!page || !page.imageUrl) return;
        const itemId = studioItemId(creation.id, pageIdx);
        const endpointInfo = describePageEndpoint(creation, page, pageIdx);
        const takeKindLabel = total > 1
          ? (multiTake
            ? (endpointInfo.role === "descriptor" ? "Descriptor" : endpointInfo.role === "regenerated" ? "Regenerated" : endpointInfo.role === "feedback-revised" ? "Feedback revised" : `Take ${pageIdx + 1} of ${total}`)
            : `Page ${pageIdx + 1} of ${total}`)
          : creation.kind;
        const subtitle = [
          creation.styleLabel,
          takeKindLabel,
          formatRelTime(creation.createdAtUtc),
        ].filter(Boolean).join(" · ");

        const regenRunningHere = Boolean(regenDraft?.running && regenDraft.sourceItemId === itemId);
        const regenOpenHere = state.viewerRegenItemId === itemId || regenRunningHere;
        const feedbackOpenHere = state.viewerFeedbackItemId === itemId || Boolean(feedbackDraft?.running && !regenOpenHere && state.viewerFeedbackItemId === itemId);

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
            label: feedbackDraft?.running ? "Reviewing..." : "Feedback & revise",
            title: "Send this creation to blind-reader model(s) for feedback and incorporate revisions",
            pressed: feedbackOpenHere,
            variant: feedbackOpenHere ? "primary" : "",
            run: () => { toggleViewerFeedback(creation, itemId); },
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
            if (feedbackOpenHere) {
              slotEl.append(renderFeedbackForm(creation, {
                inViewer: true,
                onClose: () => {
                  state.viewerFeedbackItemId = null;
                  studioViewer?.refresh();
                },
              }));
            }
            const teaser = String(details.teaser || "").trim();
            if (teaser) {
              slotEl.append(el("div", "studio-teaser", teaser));
            }
            const thesisCallout = renderThesisCallout(creation);
            if (thesisCallout) {
              slotEl.append(thesisCallout);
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
      state.viewerFeedbackItemId = null;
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
    if (state.viewerFeedbackItemId && state.viewerFeedbackItemId !== item.id) {
      state.viewerFeedbackItemId = null;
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
    const regenCount = pages.filter((p, idx) => {
      const r = findRenderJobForPage(creation, p, idx)?.role;
      return r === "regenerated" || r === "feedback-revised";
    }).length;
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
    const feedThesisCallout = renderThesisCallout(creation);
    if (feedThesisCallout) head.append(feedThesisCallout);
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

    const fbDraft = state.feedbackDraftByCreation.get(creation.id);
    const fbOpen = state.openFeedbackCreations.has(creation.id);
    const fbBtn = el("button", `studio-btn${fbOpen ? " active" : ""}`, fbDraft?.running ? "Reviewing..." : "Feedback & revise");
    fbBtn.type = "button";
    fbBtn.setAttribute("aria-expanded", String(fbOpen));
    fbBtn.addEventListener("click", () => {
      if (fbOpen) {
        state.openFeedbackCreations.delete(creation.id);
        renderCreations();
      } else {
        openFeedbackForCreation(creation);
      }
    });

    actions.append(regenBtn, fbBtn, replyBtn, noteBtn);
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
    if (fbOpen) {
      card.append(renderFeedbackForm(creation, {
        inViewer: false,
        onClose: () => {
          state.openFeedbackCreations.delete(creation.id);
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
    const mode = ["base", "descriptor", "comic_all_pages", "comic_resplit"].includes(draft.mode)
      ? draft.mode
      : "base";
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

    const genMeta = state.imageGenerators.find((g) => g.key === generator);
    if (mode === "descriptor" && genMeta && !genMeta.imageCapable) {
      updateRegenDraft(creation.id, {
        error: `${genMeta.label} does not support image-to-image editing required for Descriptor takes.`,
        statusText: "",
        statusKind: "",
      });
      return;
    }

    const payload = {
      mode,
      generator,
      shape,
      detail,
      sourcePageNum: draft.sourcePageNum || null,
    };

    if (mode === "comic_all_pages") {
      const pageList = Array.isArray(draft.pagePrompts) ? draft.pagePrompts : [];
      if (pageList.length === 0) {
        updateRegenDraft(creation.id, { error: "No comic pages available to regenerate.", statusText: "", statusKind: "" });
        return;
      }
      const maxChars = genMeta?.maxPromptChars ?? null;
      for (let i = 0; i < pageList.length; i++) {
        const pt = String(pageList[i]?.prompt || "").trim();
        if (!pt) {
          updateRegenDraft(creation.id, { error: `Page ${i + 1} prompt cannot be empty.`, statusText: "", statusKind: "" });
          return;
        }
        if (maxChars && [...pt].length > maxChars) {
          updateRegenDraft(creation.id, {
            error: `Page ${i + 1} prompt is ${[...pt].length.toLocaleString()} chars; ${genMeta.label} allows at most ${maxChars.toLocaleString()}.`,
            statusText: "",
            statusKind: "",
          });
          return;
        }
      }
      payload.pagePrompts = pageList.map((p, i) => ({
        title: String(p?.title || `Page ${i + 1}`).trim() || `Page ${i + 1}`,
        prompt: String(p?.prompt || "").trim(),
      }));
      payload.styleNote = String(draft.styleNote || "").trim();
      payload.splitInstruction = String(draft.splitInstruction || "").trim();
    } else if (mode === "comic_resplit") {
      const splitWriter = String(draft.splitWriter || "").trim();
      const splitInstruction = String(draft.splitInstruction || "").trim();
      if (!prompt) {
        updateRegenDraft(creation.id, { error: "Source comic script/prompt cannot be empty.", statusText: "", statusKind: "" });
        return;
      }
      if (!splitInstruction) {
        updateRegenDraft(creation.id, { error: "Comic split instruction cannot be empty.", statusText: "", statusKind: "" });
        return;
      }
      if (!splitWriter) {
        updateRegenDraft(creation.id, { error: "Choose a comic split writer model.", statusText: "", statusKind: "" });
        return;
      }
      payload.prompt = prompt;
      payload.splitWriter = splitWriter;
      payload.splitInstruction = splitInstruction;
      payload.styleNote = String(draft.styleNote || "").trim();
    } else {
      if (!prompt) {
        updateRegenDraft(creation.id, { error: "Prompt cannot be empty.", statusText: "", statusKind: "" });
        return;
      }
      const maxChars = mode === "descriptor"
        ? (genMeta?.maxImagePromptChars ?? genMeta?.maxPromptChars ?? null)
        : (genMeta?.maxPromptChars ?? null);
      if (maxChars && [...prompt].length > maxChars) {
        updateRegenDraft(creation.id, {
          error: `Prompt is ${[...prompt].length.toLocaleString()} chars; ${genMeta.label} allows at most ${maxChars.toLocaleString()}.`,
          statusText: "",
          statusKind: "",
        });
        return;
      }
      payload.prompt = prompt;
      if (mode === "descriptor" && typeof draft.sourceImagePageIndex === "number") {
        payload.sourceImagePageIndex = draft.sourceImagePageIndex;
      }
    }

    const startMsg = mode === "comic_all_pages"
      ? `Starting ${payload.pagePrompts.length}-page comic on ${formatGeneratorLabel(generator)}...`
      : (mode === "comic_resplit"
        ? "Splitting comic script into pages..."
        : (mode === "descriptor"
          ? `Starting Descriptor edit on ${formatGeneratorLabel(generator)}...`
          : `Starting ${formatGeneratorLabel(generator)}...`));

    clearRegenPoller(creation.id);
    updateRegenDraft(creation.id, {
      running: true,
      error: "",
      statusKind: "",
      regeneratedCreationId: "",
      statusText: startMsg,
    });

    try {
      const res = await apiPost(`api/admin/studio/creations/${encodeURIComponent(creation.id)}/regenerate`, payload);
      if (!res) {
        updateRegenDraft(creation.id, { running: false, statusText: "", statusKind: "" });
        return;
      }
      updateRegenDraft(creation.id, {
        running: true,
        jobId: res.jobId,
        error: "",
        statusKind: "",
        statusText: res.stageDetail || (mode === "descriptor"
          ? `Rendering Descriptor edit with ${res.generatorLabel || formatGeneratorLabel(generator)}...`
          : `Generating with ${res.generatorLabel || formatGeneratorLabel(generator)}...`),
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
        if (data.status === "succeeded" && data.regeneratedCreation) {
          const origIdx = state.creations.findIndex((d) => d.id === creationId);
          if (origIdx >= 0 && data.creation) state.creations[origIdx] = data.creation;
          const newComic = data.regeneratedCreation;
          const existingNewIdx = state.creations.findIndex((d) => d.id === newComic.id);
          if (existingNewIdx >= 0) {
            state.creations[existingNewIdx] = newComic;
          } else {
            state.creations.unshift(newComic);
            state.totalCount = Math.max(state.totalCount + 1, state.creations.length);
            if (!newComic.seenAtUtc) state.unreadCount += 1;
            updateFilterLabels();
          }
          state.pageIndexByCreation.set(newComic.id, 0);
          state.viewModeByCreation.set(newComic.id, "page");
          updateRegenDraft(creationId, {
            running: false,
            error: "",
            statusKind: "ok",
            regeneratedCreationId: newComic.id,
            statusText: data.stageDetail || `Published ${newComic.pages?.length || 0}-page comic on ${formatGeneratorLabel(draft.generator)}.`,
          }, { syncUi: false });
          if (studioViewer?.isOpen()) {
            state.viewerNeedsFeedSync = true;
            state.viewerRegenItemId = null;
            studioViewer.open(studioItemId(newComic.id, 0));
          } else {
            state.openRegenCreations.delete(creationId);
            renderCreations();
            scrollToCreation(newComic.id);
          }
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
        if (data.stageDetail && data.stageDetail !== draft.statusText) {
          updateRegenDraft(creationId, { statusText: data.stageDetail, statusKind: "" });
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

  function clearFeedbackPoller(creationId) {
    const existing = activeFeedbackPollers.get(creationId);
    if (existing) {
      clearTimeout(existing);
      activeFeedbackPollers.delete(creationId);
    }
  }

  function updateFeedbackDraft(creationId, patch, { syncUi = true } = {}) {
    const prev = state.feedbackDraftByCreation.get(creationId) || {};
    state.feedbackDraftByCreation.set(creationId, { ...prev, ...patch });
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

  async function startFeedback(creation) {
    const draft = state.feedbackDraftByCreation.get(creation.id);
    if (!draft || draft.running) return;
    const reviewers = Array.isArray(draft.reviewerModels) ? draft.reviewerModels.filter(Boolean) : [];
    const authorModel = String(draft.authorModel || "").trim();
    const inputMode = String(draft.inputMode || "").trim();
    if (reviewers.length === 0) {
      updateFeedbackDraft(creation.id, { error: "Select at least one reviewer model.", statusText: "", statusKind: "" });
      return;
    }
    if (!authorModel) {
      updateFeedbackDraft(creation.id, { error: "Choose a revision author model.", statusText: "", statusKind: "" });
      return;
    }
    if (draft.rerender) {
      if (!String(draft.generator || "").trim()) {
        updateFeedbackDraft(creation.id, { error: "Choose a target image model to re-render.", statusText: "", statusKind: "" });
        return;
      }
      if (!String(draft.shape || "").trim()) {
        updateFeedbackDraft(creation.id, { error: "Enter 'auto' or a W:H aspect ratio.", statusText: "", statusKind: "" });
        return;
      }
      if (creation.kind === "comic" && !String(draft.splitWriter || "").trim()) {
        updateFeedbackDraft(creation.id, { error: "Choose a comic split writer for re-rendering.", statusText: "", statusKind: "" });
        return;
      }
    }

    clearFeedbackPoller(creation.id);
    updateFeedbackDraft(creation.id, {
      running: true,
      error: "",
      revisedCreationId: "",
      statusKind: "",
      statusText: `Sending to ${reviewers.length} reviewer model${reviewers.length === 1 ? "" : "s"}...`,
    });

    try {
      const res = await apiPost(`api/admin/studio/creations/${encodeURIComponent(creation.id)}/feedback`, {
        reviewerModels: reviewers,
        authorModel,
        inputMode,
        focusInstruction: String(draft.focusInstruction || "").trim(),
        critiquePrompt: String(draft.critiquePrompt || "").trim() || null,
        revisionPrompt: String(draft.revisionPrompt || "").trim() || null,
        rerender: Boolean(draft.rerender),
        generator: draft.rerender ? String(draft.generator || "").trim() : null,
        shape: draft.rerender ? String(draft.shape || "").trim() : null,
        detail: draft.rerender ? String(draft.detail || "high").trim() : null,
        splitWriter: (draft.rerender && creation.kind === "comic") ? String(draft.splitWriter || "").trim() : null,
      });
      if (!res) {
        updateFeedbackDraft(creation.id, { running: false, statusText: "", statusKind: "" });
        return;
      }
      updateFeedbackDraft(creation.id, {
        running: true,
        feedbackJobId: res.feedbackJobId,
        error: "",
        statusKind: "",
        statusText: res.stageDetail || "Reviewing...",
      });
      pollFeedback(creation.id, res.feedbackJobId);
    } catch (err) {
      updateFeedbackDraft(creation.id, {
        running: false,
        error: err?.message || "Failed to start feedback request.",
        statusText: "",
        statusKind: "err",
      });
    }
  }

  function pollFeedback(creationId, feedbackJobId) {
    clearFeedbackPoller(creationId);
    const timer = setTimeout(async () => {
      activeFeedbackPollers.delete(creationId);
      const draft = state.feedbackDraftByCreation.get(creationId);
      if (!draft || !draft.running || draft.feedbackJobId !== feedbackJobId) return;
      try {
        const resp = await fetch(
          `api/admin/studio/creations/${encodeURIComponent(creationId)}/feedback/${encodeURIComponent(feedbackJobId)}`,
          { cache: "no-store" }
        );
        if (resp.status === 401) { location.reload(); return; }
        const parsed = await readApiResponse(resp);
        if (!parsed.json) {
          updateFeedbackDraft(creationId, {
            running: false,
            error: `Feedback status returned non-JSON response (HTTP ${resp.status}: ${parsed.error}).`,
            statusText: "",
            statusKind: "err",
          });
          return;
        }
        const data = parsed.data;
        if (!resp.ok && data.status !== "failed") {
          updateFeedbackDraft(creationId, {
            running: false,
            error: data.error || `Feedback status check failed (HTTP ${resp.status}).`,
            statusText: "",
            statusKind: "err",
          });
          return;
        }
        if (data.status === "succeeded") {
          const prevPagesLen = (state.creations.find((d) => d.id === creationId)?.pages || []).length;
          const nextPagesLen = (data.creation?.pages || []).length;
          const addedTake = nextPagesLen > prevPagesLen;
          const newPageIdx = Math.max(0, nextPagesLen - 1);
          if (data.creation) {
            const idx = state.creations.findIndex((d) => d.id === creationId);
            if (idx >= 0) state.creations[idx] = data.creation;
            const sections = Array.isArray(data.creation.details?.sections) ? data.creation.details.sections : [];
            const lastSecIdx = Math.max(0, sections.length - 1);
            state.openNoteCreations.add(creationId);
            state.openTraceIds.add(`creation-${creationId}::sec-${lastSecIdx}`);
            const targetItemId = addedTake
              ? studioItemId(creationId, newPageIdx)
              : String(studioViewer?.currentId() || "");
            if (studioViewer?.isOpen() && targetItemId.startsWith(`${creationId}::`)) {
              state.viewerOpenSections.add(`${targetItemId}::sec-${lastSecIdx}`);
            }
          }
          if (addedTake) {
            state.pageIndexByCreation.set(creationId, newPageIdx);
            state.viewModeByCreation.set(creationId, "page");
          }
          updateFeedbackDraft(creationId, {
            running: false,
            error: "",
            statusKind: "ok",
            statusText: data.stageDetail || "Feedback saved.",
            revisedCreationId: String(data.revisedCreationId || ""),
          }, { syncUi: false });
          if (studioViewer?.isOpen()) {
            state.viewerNeedsFeedSync = true;
            const curId = String(studioViewer.currentId() || "");
            if (addedTake && curId.startsWith(`${creationId}::`)) {
              state.viewerFeedbackItemId = null;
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
          if (data.creation) {
            const idx = state.creations.findIndex((d) => d.id === creationId);
            if (idx >= 0) state.creations[idx] = data.creation;
          }
          updateFeedbackDraft(creationId, {
            running: false,
            error: data.error || "Feedback & revision failed.",
            statusText: "",
            statusKind: "err",
          });
          return;
        }
        updateFeedbackDraft(creationId, {
          running: true,
          statusKind: "",
          statusText: data.stageDetail || "Reviewing...",
        });
        pollFeedback(creationId, feedbackJobId);
      } catch (err) {
        updateFeedbackDraft(creationId, {
          running: false,
          error: `Network error while checking feedback: ${err?.message || String(err)}`,
          statusText: "",
          statusKind: "err",
        });
      }
    }, 1500);
    activeFeedbackPollers.set(creationId, timer);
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
    const thesisInfo = extractThesisInfo(creation);
    if (thesisInfo) parts.push(`Thesis${thesisInfo.origin === "visual_first" ? " (Visual-first discovery)" : ""}: ${thesisInfo.text}`);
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
        } else if (blk.type === "diff") {
          if (blk.label) lines.push(`${blk.label}:`);
          const diffLines = Array.isArray(blk.lines) && blk.lines.length > 0
            ? blk.lines
            : computeLineDiff(blk.before, blk.after);
          for (const ln of diffLines) {
            const pfx = ln.kind === "add" ? "+ " : (ln.kind === "del" ? "- " : "  ");
            lines.push(pfx + String(ln.text ?? ""));
          }
        } else if (blk.type === "salon") {
          lines.push(`Salon Tournament: ${blk.summary || ""}`);
          for (const c of blk.candidates || []) {
            lines.push(`- #${c.index} ${c.title || "Candidate"} [${c.winner ? "WINNER" : `Rank ${c.rank || "?"}`}, ${c.wins ?? 0}-${c.losses ?? 0}, ${c.mode || "thesis_driven"}, ${c.styleLabel || ""}]`);
            if (c.thesis) lines.push(`  Thesis: ${c.thesis}`);
            for (const m of c.matchups || []) {
              lines.push(`  ${String(m.result || "").toUpperCase()} vs #${m.opponentIndex} (${m.judgeModel || "Judge"}): ${m.reason || ""}`);
            }
          }
        } else if (blk.type === "round") {
          lines.push(`Round ${blk.visualRound || blk.round || 1}${blk.specTag ? ` (${blk.specTag})` : ""}: ${blk.understoodWell ? "Understood" : "Needs revision"}${blk.selectedForFinal ? " [Selected for final]" : ""}`);
          for (const v of blk.viewers || []) {
            lines.push(`Fresh Stateless Viewer (${v.model || "Model"}):\n${v.text || ""}`);
          }
          if (blk.problemDiagnosed) lines.push(`What was wrong: ${blk.problemDiagnosed}`);
          if (blk.intendedChange) lines.push(`Changed it TO: ${blk.intendedChange}`);
          if (Array.isArray(blk.preserveElements) && blk.preserveElements.length) {
            lines.push(`Preserved: ${blk.preserveElements.join(" · ")}`);
          }
        } else if (blk.type === "gallery") {
          if (blk.label) lines.push(`${blk.label}:`);
          for (const it of blk.items || []) {
            lines.push(`- ${it.label || "Draft"}${it.caption ? `: ${it.caption}` : ""} (${it.imageUrl || it.url || ""})`);
          }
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
