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
    openTraceIds: new Set(),
    openReplyDrops: new Set(),
    openRegenDrops: new Set(),
    regenDraftByDrop: new Map(), // dropId -> { generator, shape, prompt, defaultPrompt, sourcePageNum, sourceItemId, running, statusText, statusKind, error }
    viewerRegenItemId: null,
    viewerOpenSections: new Set(),
    imageGenerators: [],
    generatorLabels: new Map(),
    llmLabels: new Map(),
    shapes: [
      { key: "auto", label: "auto" },
      { key: "square", label: "square 1:1" },
      { key: "landscape", label: "landscape 3:2" },
      { key: "portrait", label: "portrait 2:3" },
      { key: "wide", label: "wide 16:9" },
      { key: "tall", label: "tall 9:16" },
    ],
    showAllIdeas: false,
    viewerNeedsFeedSync: false,
  };
  const markingSeenDrops = new Set();
  const activeRegenPollers = new Map();
  let studioViewer = null;

  const LEGACY_LLM_LABELS = {
    "opus": "Claude Opus 5.5",
    "sonnet": "Claude Sonnet 5.5",
    "haiku": "Claude Haiku 5.5",
    "gemini-4-neon-xhigh": "Gemini 4 Neon",
    "gemini-4-neon-high": "Gemini 4 Neon",
    "gpt-6-astra": "GPT-6 Astra",
    "gpt-6.2-astra": "GPT-6.2 Astra",
    "gpt-6.3-astra": "GPT-6.3 Astra",
    "grok-4.7": "Grok 4.7",
  };

  function formatLlmLabel(idOrKey, explicitLabel = "") {
    const clean = String(idOrKey || "").trim();
    if (!clean) return String(explicitLabel || "").trim();
    const mapped = state.llmLabels.get(clean) || state.llmLabels.get(clean.toLowerCase());
    if (mapped) return mapped;
    const trimmed = String(explicitLabel || "").trim();
    if (trimmed) return trimmed;
    const legacy = LEGACY_LLM_LABELS[clean.toLowerCase()];
    if (legacy) return legacy;
    return clean;
  }

  function formatGeneratorLabel(genKey) {
    const clean = String(genKey || "").trim();
    if (!clean) return "";
    return state.generatorLabels.get(clean) || clean;
  }

  function isRegeneratedTake(page) {
    return /^(?:page\s+\d+\s+)?regen\b/i.test(String(page?.title || "").trim());
  }

  function extractStructuredSources(drop) {
    const trace = drop?.planningTrace && typeof drop.planningTrace === "object" ? drop.planningTrace : {};
    if (Array.isArray(trace.sources) && trace.sources.length > 0) {
      const normalized = [];
      for (const s of trace.sources) {
        if (!s || typeof s !== "object") continue;
        const category = String(s.category || s.sourceType || s.type || "").trim();
        const label = String(s.label || s.summary || "").trim();
        const year = s.year != null && String(s.year).trim() !== "" ? String(s.year).trim() : "";
        if (!category && !label) continue;
        normalized.push({ category, label, year });
      }
      if (normalized.length > 0) return normalized;
    }
    return (Array.isArray(drop?.sparks) ? drop.sparks : [])
      .map((s) => String(s || "").trim())
      .filter(Boolean)
      .map((label) => ({ category: "", label, year: "" }));
  }

  function formatSourceBadge(src) {
    const cat = src.category ? (src.year ? `${src.category} (${src.year})` : src.category) : (src.year || "");
    if (cat && src.label) return `${cat}: ${src.label}`;
    return src.label || cat;
  }

  function summarizeSourceCategories(drop) {
    const sources = extractStructuredSources(drop);
    const seen = new Set();
    const cats = [];
    for (const s of sources) {
      if (!s.category) continue;
      const key = s.year && /prompt|writing|tweet|email|chat|youtube|note|recording|manifold/i.test(s.category)
        ? `${s.category} (${s.year})`
        : s.category;
      if (!seen.has(key.toLowerCase())) {
        seen.add(key.toLowerCase());
        cats.push(key);
      }
    }
    return cats;
  }

  async function loadStudioConfig() {
    try {
      const cfg = await apiGet("api/config");
      if (!cfg || typeof cfg !== "object") return;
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
      for (const m of cfg.promptAssistantModels || []) {
        if (!m || !m.label) continue;
        if (m.model && !state.llmLabels.has(String(m.model))) state.llmLabels.set(String(m.model), String(m.label));
        if (m.key && !state.llmLabels.has(String(m.key))) state.llmLabels.set(String(m.key), String(m.label));
      }
      if (Array.isArray(cfg.shapes) && cfg.shapes.length > 0) {
        state.shapes = cfg.shapes
          .filter((s) => s && s.key)
          .map((s) => ({ key: String(s.key), label: String(s.label || s.key) }));
      }
    } catch {
      // Non-fatal on initial config load; regenerate UI surfaces a clear inline error if unavailable.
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

  async function markDropSeen(drop, { rerenderFeed = true } = {}) {
    if (!drop || drop.seenAtUtc || markingSeenDrops.has(drop.id)) return;
    markingSeenDrops.add(drop.id);
    try {
      const res = await apiPost(`api/admin/studio/drops/${encodeURIComponent(drop.id)}/seen`);
      if (!res) return;
      drop.seenAtUtc = res.seenAtUtc || new Date().toISOString();
      state.unreadCount = typeof res.unreadCount === "number" ? res.unreadCount : Math.max(0, state.unreadCount - 1);
      updateFilterLabels();
      if (rerenderFeed && !studioViewer?.isOpen()) {
        renderDrops();
      } else {
        state.viewerNeedsFeedSync = true;
      }
      if (studioViewer?.isOpen()) {
        studioViewer.refresh();
      }
    } finally {
      markingSeenDrops.delete(drop.id);
    }
  }

  function studioItemId(dropId, pageIndex) {
    return `${dropId}::${pageIndex}`;
  }

  function isSingleMultiTake(drop) {
    return Boolean(drop && drop.kind !== "comic" && Array.isArray(drop.pages) && drop.pages.length > 1);
  }

  function isExplainerTake(page) {
    return /^explainer\b/i.test(String(page?.title || "").trim());
  }

  function formatTakeLabel(page, idx) {
    const gen = String(page?.generator || "").trim();
    const genLabel = formatGeneratorLabel(gen);
    const title = String(page?.title || "").trim();
    if (isExplainerTake(page)) {
      return genLabel ? `Explainer (${genLabel})` : "Explainer";
    }
    if (isRegeneratedTake(page)) {
      return title || (genLabel ? `Regen · ${genLabel}` : `Regen ${idx + 1}`);
    }
    if (genLabel) return genLabel;
    if (title) return title;
    return `Take ${idx + 1}`;
  }

  function formatModelWithRaw(idOrKey, explicitLabel = "") {
    const label = formatLlmLabel(idOrKey, explicitLabel);
    const raw = String(idOrKey || "").trim();
    if (label && raw && label.toLowerCase() !== raw.toLowerCase()) {
      return `${label} (${raw})`;
    }
    return label || raw;
  }

  function findRenderJobForPage(drop, page, pageIdx) {
    const trace = drop?.planningTrace && typeof drop.planningTrace === "object" ? drop.planningTrace : {};
    const jobs = Array.isArray(trace.renderJobs) ? trace.renderJobs : [];
    const okJobs = jobs.filter((j) => j && j.ok !== false);
    if (okJobs.length === 0) return null;
    const pageNum = page?.pageNum ?? (pageIdx + 1);
    const gen = String(page?.generator || "").trim();
    const exact = okJobs.find((j) => Number(j.pageNum) === Number(pageNum) && (!gen || j.generator === gen));
    if (exact) return exact;
    if (isExplainerTake(page)) {
      const exp = okJobs.find((j) => j.role === "explainer");
      if (exp) return exp;
    }
    if (isRegeneratedTake(page)) {
      const reg = okJobs.find((j) => j.role === "regen" && (!gen || j.generator === gen));
      if (reg) return reg;
    }
    if ((drop.pages?.length || 0) === 1 && okJobs.length === 1) return okJobs[0];
    return okJobs.find((j) => gen && j.generator === gen) || okJobs.find((j) => Number(j.pageNum) === Number(pageNum)) || null;
  }

  function describePageEndpoint(drop, page, pageIdx) {
    const rj = findRenderJobForPage(drop, page, pageIdx);
    const genKey = String(page?.generator || rj?.generator || (drop.imageModels?.length === 1 ? drop.imageModels[0] : "") || "").trim();
    const genDisplay = genKey
      ? formatGeneratorLabel(genKey)
      : (drop.imageModels?.length ? drop.imageModels.map(formatGeneratorLabel).join(", ") : "");
    const role = (isExplainerTake(page) || rj?.role === "explainer")
      ? "explainer edit"
      : (isRegeneratedTake(page) || rj?.role === "regen")
        ? "regenerated"
        : "primary";
    const detail = rj?.detail ? String(rj.detail).trim() : "";
    const jobId = String(
      rj?.jobId || (drop.kind === "comic" ? drop.localJobIds?.[pageIdx] : (pageIdx === 0 ? drop.localJobIds?.[0] : "")) || ""
    ).trim();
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

  function ensureRegenDraft(drop, pageIdx = null, { forceReset = false } = {}) {
    if (!drop) return null;
    const pages = Array.isArray(drop.pages) ? drop.pages : [];
    const idx = pageIdx != null
      ? Math.max(0, Math.min(pageIdx, Math.max(0, pages.length - 1)))
      : (state.pageIndexByDrop.get(drop.id) || 0);
    const itemId = studioItemId(drop.id, idx);
    const existing = state.regenDraftByDrop.get(drop.id);
    if (existing && existing.running) {
      return existing;
    }
    if (existing && !forceReset && existing.sourceItemId === itemId) {
      return existing;
    }
    const activePage = pages[idx] || null;
    const trace = drop.planningTrace && typeof drop.planningTrace === "object" ? drop.planningTrace : {};
    const defaultGen = activePage?.generator && state.imageGenerators.some((g) => g.key === activePage.generator)
      ? activePage.generator
      : (state.imageGenerators[0]?.key || activePage?.generator || drop.imageModels?.[0] || "google3");
    const defaultPrompt = (activePage && !isExplainerTake(activePage) && activePage.prompt)
      ? activePage.prompt
      : (drop.sourcePrompt || activePage?.prompt || "");
    const defaultShape = trace.shape && state.shapes.some((s) => s.key === trace.shape)
      ? trace.shape
      : "auto";
    const sourcePageNum = drop.kind === "comic" && activePage ? (activePage.pageNum ?? (idx + 1)) : null;

    const draft = {
      generator: defaultGen,
      shape: defaultShape,
      prompt: defaultPrompt,
      defaultPrompt,
      sourcePageNum,
      sourceItemId: itemId,
      running: false,
      statusText: "",
      statusKind: "",
      error: "",
    };
    state.regenDraftByDrop.set(drop.id, draft);
    return draft;
  }

  function openRegenerateForDrop(drop, pageIdx = null) {
    if (!drop) return;
    ensureRegenDraft(drop, pageIdx, { forceReset: true });
    state.openRegenDrops.add(drop.id);
    renderDrops();
    scrollToDrop(drop.id);
  }

  function toggleViewerRegenerate(drop, pageIdx, itemId) {
    if (!drop) return;
    if (state.viewerRegenItemId === itemId) {
      state.viewerRegenItemId = null;
      studioViewer?.refresh();
      return;
    }
    ensureRegenDraft(drop, pageIdx, { forceReset: false });
    state.viewerRegenItemId = itemId;
    studioViewer?.refresh();
  }

  function renderViewerRegeneratePanel(drop, pageIdx, itemId) {
    const panel = el("div", "miv-regen-panel");
    panel.dataset.viewerRegen = drop.id;
    const draft = ensureRegenDraft(drop, pageIdx, { forceReset: false });
    if (!draft) return panel;

    const head = el("div", "miv-regen-head");
    head.append(el("span", null, "Remake image"));
    if (drop.kind === "comic" && draft.sourcePageNum) {
      head.append(el("span", "miv-pill", `from page ${draft.sourcePageNum}`));
    }
    panel.append(head);

    const grid = el("div", "miv-regen-grid");
    const available = state.imageGenerators || [];

    const modelWrap = el("label", "miv-regen-field");
    modelWrap.append(el("span", null, "Target image model"));
    const modelSel = el("select", "studio-select");
    modelSel.dataset.viewerRegenModel = drop.id;
    modelSel.disabled = Boolean(draft.running);
    if (available.length > 0) {
      for (const g of available) {
        const opt = el("option", null, `${g.label} (${g.key})`);
        opt.value = g.key;
        if (g.key === draft.generator) opt.selected = true;
        modelSel.append(opt);
      }
      if (!available.some((g) => g.key === draft.generator)) {
        draft.generator = available[0].key;
        modelSel.value = draft.generator;
      }
    } else {
      const opt = el("option", null, "No image models loaded");
      opt.value = "";
      modelSel.append(opt);
    }
    modelWrap.append(modelSel);
    grid.append(modelWrap);

    const shapeWrap = el("label", "miv-regen-field");
    shapeWrap.append(el("span", null, "Shape"));
    const shapeSel = el("select", "studio-select");
    shapeSel.dataset.viewerRegenShape = drop.id;
    shapeSel.disabled = Boolean(draft.running);
    for (const s of state.shapes || []) {
      const opt = el("option", null, s.label);
      opt.value = s.key;
      if (s.key === draft.shape) opt.selected = true;
      shapeSel.append(opt);
    }
    shapeSel.addEventListener("change", () => {
      draft.shape = shapeSel.value;
    });
    shapeWrap.append(shapeSel);
    grid.append(shapeWrap);
    panel.append(grid);

    if (available.length === 0) {
      const reloadRow = el("div", "miv-regen-actions");
      reloadRow.append(el("span", "miv-regen-meta err", "Could not load image models."));
      const retryCfg = el("button", "studio-btn", "Reload models");
      retryCfg.type = "button";
      retryCfg.addEventListener("click", async () => {
        await loadStudioConfig();
        if (studioViewer?.isOpen()) studioViewer.refresh();
        else renderDrops();
      });
      reloadRow.append(retryCfg);
      panel.append(reloadRow);
    }

    const promptWrap = el("label", "miv-regen-field");
    promptWrap.append(el("span", null, "Prompt (optional edit)"));
    const ta = el("textarea", "studio-textarea");
    ta.dataset.viewerRegenPrompt = drop.id;
    ta.rows = 5;
    ta.disabled = Boolean(draft.running);
    ta.value = draft.prompt || "";
    ta.placeholder = "Edit prompt (optional) and click Generate...";
    promptWrap.append(ta);
    panel.append(promptWrap);

    const charHint = el("span", "miv-regen-meta");
    const updateCharHint = () => {
      const selectedGen = available.find((g) => g.key === draft.generator) || null;
      const len = [...String(draft.prompt || "")].length;
      if (selectedGen?.maxPromptChars) {
        charHint.textContent = `${len.toLocaleString()} / ${selectedGen.maxPromptChars.toLocaleString()} chars`;
        charHint.className = len > selectedGen.maxPromptChars ? "miv-regen-meta err" : "miv-regen-meta";
      } else {
        charHint.textContent = `${len.toLocaleString()} chars`;
        charHint.className = "miv-regen-meta";
      }
    };
    updateCharHint();

    const feedbackRow = el("div", "miv-regen-actions");
    const renderFeedback = () => {
      feedbackRow.textContent = "";
      if (draft.error) {
        feedbackRow.append(el("span", "miv-regen-meta err", draft.error));
        if (!draft.running) {
          const retryBtn = el("button", "studio-btn", "Retry");
          retryBtn.type = "button";
          retryBtn.addEventListener("click", () => startRegenerate(drop));
          feedbackRow.append(retryBtn);
        }
      } else if (draft.statusText) {
        feedbackRow.append(el("span", `miv-regen-meta${draft.statusKind ? ` ${draft.statusKind}` : ""}`, draft.statusText));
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

    const actionRow = el("div", "miv-regen-actions");
    const genBtn = el("button", "studio-btn studio-btn-primary", draft.running ? "Generating..." : "Generate");
    genBtn.type = "button";
    genBtn.disabled = Boolean(draft.running) || available.length === 0;
    genBtn.addEventListener("click", () => startRegenerate(drop));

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
    closeBtn.addEventListener("click", () => {
      state.viewerRegenItemId = null;
      studioViewer?.refresh();
    });

    actionRow.append(genBtn, resetBtn, closeBtn, charHint);
    panel.append(actionRow, feedbackRow);
    return panel;
  }

  function buildViewerAccordion(title, badgeText, sectionKey, itemId) {
    const stateKey = `${itemId}::${sectionKey}`;
    const details = el("details", "miv-accordion");
    details.dataset.viewerSection = sectionKey;
    if (state.viewerOpenSections.has(stateKey)) details.open = true;
    details.addEventListener("toggle", () => {
      if (details.open) state.viewerOpenSections.add(stateKey);
      else state.viewerOpenSections.delete(stateKey);
    });
    const summary = el("summary");
    summary.append(el("span", "miv-accordion-title", title));
    if (badgeText) summary.append(el("span", "miv-accordion-badge", badgeText));
    const body = el("div", "miv-accordion-body");
    details.append(summary, body);
    return { details, body };
  }

  function countContextItems(ctx) {
    if (!ctx || typeof ctx !== "object") return 0;
    const arrayKeys = [
      "phoneIdeas", "dropReplies", "miicRecentSamples", "miicArchiveSamples",
      "miicFavorites", "miicExchanges", "miicGoalLoops", "ownTweets",
      "xBookmarks", "xLikes", "chats", "chatgptChats", "grokChats",
      "notes", "recordings", "youtube", "emails", "rephoto",
      "placesTravel", "strava", "mattersEvents", "manifoldMarkets", "gitCommits",
    ];
    let total = 0;
    for (const key of arrayKeys) {
      if (Array.isArray(ctx[key])) total += ctx[key].length;
    }
    return total;
  }

  function renderViewerDeepDive(container, drop, page, pageIdx, itemId, endpointInfo) {
    const trace = drop.planningTrace && typeof drop.planningTrace === "object" ? drop.planningTrace : {};
    const writerFull = formatModelWithRaw(drop.authorModel, trace.authorModelLabel);
    const splitPlan = trace.splitPlan && typeof trace.splitPlan === "object" ? trace.splitPlan : null;
    const reviserRaw = drop.splitWriterModel || splitPlan?.model || "";
    const reviserFull = reviserRaw ? formatModelWithRaw(reviserRaw, trace.splitWriterLabel) : "";
    const structuredSources = extractStructuredSources(drop);
    const ctx = trace.contextSummary && typeof trace.contextSummary === "object" ? trace.contextSummary : null;
    const pagePrompt = String(page.prompt || "").trim();
    const sourcePrompt = String(drop.sourcePrompt || "").trim();
    const styleNote = String(trace.styleNote || "").trim();

    // 1. Prompt transformation accordion
    let transformBadge = "";
    if (isRegeneratedTake(page)) {
      transformBadge = "regenerated";
    } else if (isExplainerTake(page)) {
      transformBadge = "explainer edit";
    } else if (splitPlan?.imageCount) {
      transformBadge = `split ${splitPlan.imageCount}p · ${splitPlan.suggestedShape || trace.shape || "auto"}`;
    } else if (drop.kind === "comic") {
      transformBadge = `comic · ${drop.pages?.length || 0}p`;
    } else if (trace.explainerPrompt || drop.pages?.some(isExplainerTake)) {
      transformBadge = `direct + explainer${trace.shape ? ` · ${trace.shape}` : ""}`;
    } else {
      transformBadge = `direct${trace.shape ? ` · ${trace.shape}` : ""}`;
    }
    const transformSec = buildViewerAccordion("Prompt transformation", transformBadge, "transform", itemId);
    const addStage = (stepTitle, desc, preText = "") => {
      const box = el("div", "miv-stage-step");
      box.append(el("div", "miv-stage-step-head", stepTitle));
      if (desc) box.append(el("div", "miv-stage-step-body", desc));
      if (preText) box.append(el("pre", "miv-mini-pre", preText));
      transformSec.body.append(box);
    };

    const stylePrepended = Boolean(styleNote && pagePrompt && sourcePrompt &&
      pagePrompt.startsWith(styleNote) && pagePrompt.includes(sourcePrompt));
    const promptIdentical = Boolean(pagePrompt && sourcePrompt && pagePrompt === sourcePrompt);

    if (drop.kind === "comic") {
      addStage(
        `1. Ideation premise${writerFull ? ` (${writerFull})` : ""}`,
        sourcePrompt ? "Source premise handed to PromptSplit:" : "No separate source premise recorded.",
        sourcePrompt
      );
    } else if (isExplainerTake(page)) {
      addStage(
        `1. Primary scene prompt${writerFull ? ` (${writerFull})` : ""}`,
        sourcePrompt ? "Original scene prompt before the explainer overlay edit:" : "No separate source prompt recorded.",
        sourcePrompt
      );
    } else if (isRegeneratedTake(page)) {
      addStage(
        `1. Original ideation prompt${writerFull ? ` (${writerFull})` : ""}`,
        sourcePrompt ? "Original drop prompt before manual regeneration:" : "No separate source prompt recorded.",
        sourcePrompt
      );
    } else if (promptIdentical) {
      addStage(
        `1. Ideation prompt${writerFull ? ` (${writerFull})` : ""}`,
        "Wrote the final image prompt below verbatim."
      );
    } else if (stylePrepended) {
      addStage(
        `1. Ideation prompt${writerFull ? ` (${writerFull})` : ""}`,
        "Wrote the scene prompt below; Overseer prepended the style note to form the final prompt."
      );
    } else if (sourcePrompt) {
      addStage(
        `1. Ideation prompt${writerFull ? ` (${writerFull})` : ""}`,
        "Original source prompt:",
        sourcePrompt
      );
    }

    if (styleNote) {
      addStage(
        stylePrepended ? "2. Style note (prepended)" : "2. Style note",
        styleNote
      );
    }

    const splitStepNum = styleNote ? 3 : 2;
    if (splitPlan || trace.splitInstruction || reviserFull) {
      const bits = [];
      if (reviserFull) bits.push(`Model: ${reviserFull}`);
      if (splitPlan?.imageCount) {
        bits.push(`Output: ${splitPlan.imageCount} page${splitPlan.imageCount === 1 ? "" : "s"} · shape ${splitPlan.suggestedShape || trace.shape || "auto"}`);
      }
      if (splitPlan?.reason) bits.push(`Decision: ${splitPlan.reason}`);
      addStage(
        `${splitStepNum}. Revision / PromptSplit`,
        bits.join("\n") || "Split into per-page image prompts.",
        trace.splitInstruction || ""
      );
    } else {
      const targetName = endpointInfo.genDisplay || endpointInfo.genKey || "image endpoint";
      addStage(
        `${splitStepNum}. Revision / PromptSplit`,
        `None — sent directly to ${targetName}${trace.shape ? ` (shape: ${trace.shape})` : ""}.`
      );
    }

    const finalStepNum = splitStepNum + 1;
    const renderLabel = endpointInfo.label || "image endpoint";
    if (isExplainerTake(page)) {
      addStage(
        `${finalStepNum}. Explainer edit pass`,
        `Image-to-image edit applied over the primary artwork via ${renderLabel}. Exact edit prompt shown below.`
      );
    } else if (isRegeneratedTake(page)) {
      addStage(
        `${finalStepNum}. Manual regeneration take`,
        `Remade via ${renderLabel}. Edited prompt sent for this take is shown below.`
      );
    } else if (drop.kind === "comic") {
      addStage(
        `${finalStepNum}. Page ${page.pageNum ?? pageIdx + 1} render`,
        `Rendered via ${renderLabel}. Final split page prompt shown below.`
      );
    } else {
      addStage(
        `${finalStepNum}. Single artwork render`,
        `Rendered via ${renderLabel}. Final prompt shown below.`
      );
    }

    const explainerTake = drop.pages?.find(isExplainerTake) || null;
    const explainerText = explainerTake?.prompt || trace.explainerPrompt || "";
    if (!isExplainerTake(page) && explainerText) {
      addStage("Follow-up Explainer edit prompt", "", explainerText);
    }
    container.append(transformSec.details);

    // 2. What made up the contents accordion
    const ctxCount = countContextItems(ctx);
    const familiesCount = Array.isArray(ctx?.sampledFamilies) ? ctx.sampledFamilies.length : 0;
    const contentBadgeBits = [];
    if (structuredSources.length) {
      contentBadgeBits.push(`${structuredSources.length} source${structuredSources.length === 1 ? "" : "s"}`);
    }
    if (familiesCount) contentBadgeBits.push(`${familiesCount} families`);
    if (ctxCount) contentBadgeBits.push(`${ctxCount} sampled`);
    const contentsSec = buildViewerAccordion(
      "What made up the contents",
      contentBadgeBits.join(" · ") || "sources",
      "contents",
      itemId
    );
    if (structuredSources.length) {
      contentsSec.body.append(el("strong", null, "Cited sparks / sources"));
      const srcRow = el("div", "miv-pill-row");
      for (const s of structuredSources) {
        const extraId = s.id ? ` [${s.id}]` : "";
        srcRow.append(el("span", s.category ? "miv-pill is-source" : "miv-pill", `${formatSourceBadge(s)}${extraId}`));
      }
      contentsSec.body.append(srcRow);
    }
    if (ctx) {
      appendAllContextGroups(contentsSec.body, drop, ctx);
    }
    if (!structuredSources.length && !ctx) {
      contentsSec.body.append(el("div", null, "No source or context trace recorded for this drop."));
    }
    container.append(contentsSec.details);

    // 3. Synthesis & process review accordion
    const procBadgeBits = [];
    if (trace.triggeredBy) procBadgeBits.push(trace.triggeredBy);
    if (trace.ideationClient) procBadgeBits.push(trace.ideationClient);
    if (typeof drop.estimatedCostUsd === "number") procBadgeBits.push(`$${drop.estimatedCostUsd.toFixed(3)}`);
    const processSec = buildViewerAccordion(
      "Synthesis & process",
      procBadgeBits.join(" · ") || "trace",
      "process",
      itemId
    );

    const kv = el("dl", "miv-kv");
    const addKv = (k, v) => {
      if (v === undefined || v === null || v === "") return;
      kv.append(el("dt", null, k), el("dd", null, String(v)));
    };
    addKv("Trigger", trace.triggeredBy || "");
    const engineBits = [trace.ideationClient, trace.authorProvider].filter(Boolean).join(" · ");
    addKv("Ideation engine", engineBits);
    addKv("Writer model", writerFull);
    if (reviserFull) addKv("Reviser / split", reviserFull);
    addKv("This image", endpointInfo.label);
    if (endpointInfo.jobId) addKv("Job ID", endpointInfo.jobId);
    if (trace.ideationTokens && typeof trace.ideationTokens === "object") {
      const tok = trace.ideationTokens;
      const tokBits = [];
      if (typeof tok.input === "number") tokBits.push(`${tok.input.toLocaleString()} in`);
      if (typeof tok.output === "number") tokBits.push(`${tok.output.toLocaleString()} out`);
      if (typeof tok.costUsd === "number") tokBits.push(`$${tok.costUsd.toFixed(4)}`);
      addKv("Ideation usage", tokBits.join(" / "));
    }
    if (typeof trace.boldPush === "boolean") {
      addKv("Bold visual push", trace.boldPush ? "yes" : "no");
    }
    if (splitPlan?.suggestedShape || trace.shape) {
      addKv("Shape", splitPlan?.suggestedShape || trace.shape);
    }
    if (typeof drop.estimatedCostUsd === "number") {
      addKv("Total est. cost", `$${drop.estimatedCostUsd.toFixed(3)}`);
    }
    if (trace.ideationConversationId) {
      addKv("Session ID", String(trace.ideationConversationId));
    }
    if (kv.childNodes.length > 0) processSec.body.append(kv);

    if (trace.planningNotes) {
      const box = el("div", "miv-stage-step");
      box.append(el("div", "miv-stage-step-head", "Planning reasoning"));
      box.append(el("div", "miv-stage-step-body", trace.planningNotes));
      processSec.body.append(box);
    }

    const steps = Array.isArray(trace.ideationSteps) ? trace.ideationSteps : [];
    if (steps.length > 0) {
      processSec.body.append(el("strong", null, `Model thinking & research (${steps.length} step${steps.length === 1 ? "" : "s"})`));
      steps.forEach((step, idx) => {
        const card = el("div", "studio-trace-step");
        const header = el("div", "miv-pill-row");
        header.append(el("strong", null, `Step ${step.stepIndex ?? idx}`));
        if (Array.isArray(step.toolCalls)) {
          for (const tc of step.toolCalls) {
            const label = tc.summary ? `${tc.name}: ${tc.summary}` : String(tc.name || "tool");
            header.append(el("span", "studio-tool-pill", label));
          }
        }
        card.append(header);
        if (step.thinking) {
          card.append(el("pre", "studio-thinking-pre", step.thinking));
        }
        processSec.body.append(card);
      });
    }

    const renderJobs = Array.isArray(trace.renderJobs) ? trace.renderJobs : [];
    if (renderJobs.length > 0) {
      processSec.body.append(el("strong", null, `Render jobs (${renderJobs.length})`));
      const jobList = el("div", "miv-pill-row");
      for (const rj of renderJobs) {
        if (!rj) continue;
        const gLabel = formatGeneratorLabel(rj.generator);
        const gRaw = rj.generator && gLabel !== rj.generator ? `${gLabel} (${rj.generator})` : (gLabel || rj.generator || "model");
        const roleTag = rj.role ? ` · ${rj.role}` : (rj.pageNum ? ` · p${rj.pageNum}` : "");
        const sizeTag = rj.size ? ` · ${rj.size}` : "";
        const detailTag = rj.detail ? ` · ${rj.detail}` : "";
        const costTag = typeof rj.costUsd === "number" ? ` · $${rj.costUsd.toFixed(3)}` : "";
        const idTag = rj.jobId ? ` · ${rj.jobId}` : "";
        if (rj.ok === false) {
          jobList.append(el("span", "miv-pill is-err", `${gRaw} failed: ${rj.error || "no output"}`));
        } else {
          jobList.append(el("span", "miv-pill", `${gRaw}${roleTag}${sizeTag}${detailTag}${costTag}${idTag}`));
        }
      }
      processSec.body.append(jobList);
    } else if (drop.localJobIds?.length) {
      processSec.body.append(el("strong", null, "Job IDs"));
      const jobList = el("div", "miv-pill-row");
      for (const jid of drop.localJobIds) {
        jobList.append(el("span", "miv-pill", jid));
      }
      processSec.body.append(jobList);
    }

    const copyRow = el("div", "miv-regen-actions");
    const copyChainBtn = el("button", "studio-btn", "Copy full chain");
    copyChainBtn.type = "button";
    const copyMsg = el("span", "miv-regen-meta");
    copyChainBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(formatFullChainText(drop));
        copyMsg.className = "miv-regen-meta ok";
        copyMsg.textContent = "Copied chain";
      } catch (err) {
        copyMsg.className = "miv-regen-meta err";
        copyMsg.textContent = `Copy failed: ${err?.message || "blocked"}`;
      }
    });
    copyRow.append(copyChainBtn, copyMsg);
    processSec.body.append(copyRow);
    container.append(processSec.details);

    if (pagePrompt || sourcePrompt) {
      const promptHeading = isExplainerTake(page)
        ? "Explainer edit prompt"
        : isRegeneratedTake(page)
          ? "Regenerated prompt"
          : drop.kind === "comic"
            ? `Page ${page.pageNum ?? pageIdx + 1} prompt`
            : "Final image prompt";
      container.append(el("div", "miv-prompt-label", promptHeading));
    }
  }

  function formatViewerTitle(drop, page, pageIdx, totalPages) {
    const dropTitle = String(drop.title || "").trim();
    const pageTitle = String(page.title || "").trim();
    const distinctPageTitle = pageTitle && pageTitle.toLowerCase() !== dropTitle.toLowerCase()
      ? pageTitle
      : "";
    if (totalPages > 1) {
      if (drop.kind !== "comic") {
        return `${dropTitle} — ${formatTakeLabel(page, pageIdx)}`;
      }
      return distinctPageTitle
        ? `${dropTitle} — Page ${pageIdx + 1}/${totalPages}: ${distinctPageTitle}`
        : `${dropTitle} — Page ${pageIdx + 1} of ${totalPages}`;
    }
    return distinctPageTitle ? `${dropTitle} — ${distinctPageTitle}` : dropTitle;
  }

  function buildStudioViewerItems() {
    const items = [];
    for (const drop of state.drops || []) {
      const pages = Array.isArray(drop.pages) ? drop.pages : [];
      if (pages.length === 0) continue;
      const total = pages.length;
      const multiTake = isSingleMultiTake(drop);
      const trace = drop.planningTrace && typeof drop.planningTrace === "object" ? drop.planningTrace : {};
      const statusBits = [drop.seenAtUtc ? "seen" : "unread"];
      if (drop.rating === "love") statusBits.push("loved");
      else if (drop.rating === "meh") statusBits.push("mehed");
      if (typeof drop.estimatedCostUsd === "number") {
        statusBits.push(`est. $${drop.estimatedCostUsd.toFixed(3)}`);
      }

      const writerFull = formatModelWithRaw(drop.authorModel, trace.authorModelLabel);
      const splitPlan = trace.splitPlan && typeof trace.splitPlan === "object" ? trace.splitPlan : null;
      const reviserRaw = drop.splitWriterModel || splitPlan?.model || "";
      const reviserFull = reviserRaw ? formatModelWithRaw(reviserRaw, trace.splitWriterLabel) : "";
      const structuredSources = extractStructuredSources(drop);
      const sourcesText = structuredSources.map(formatSourceBadge).filter(Boolean).join(" · ");
      const regenDraft = state.regenDraftByDrop.get(drop.id) || null;

      pages.forEach((page, pageIdx) => {
        if (!page || !page.imageUrl) return;
        const itemId = studioItemId(drop.id, pageIdx);
        const takeKindLabel = total > 1
          ? (multiTake
            ? (isExplainerTake(page) ? "Explainer" : isRegeneratedTake(page) ? "Regenerated" : `Take ${pageIdx + 1} of ${total}`)
            : `Page ${pageIdx + 1} of ${total}`)
          : drop.kind;
        const subtitle = [
          drop.styleLabel,
          takeKindLabel,
          drop.mode,
          formatRelTime(drop.createdAtUtc),
        ].filter(Boolean).join(" · ");

        const endpointInfo = describePageEndpoint(drop, page, pageIdx);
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
            label: drop.rating === "love" ? "Loved" : "Love",
            title: drop.rating === "love" ? "Remove love rating" : "Love this drop",
            pressed: drop.rating === "love",
            variant: drop.rating === "love" ? "loved" : "",
            run: () => { setRating(drop, drop.rating === "love" ? "" : "love"); },
          },
          {
            label: drop.rating === "meh" ? "Mehed" : "Meh",
            title: drop.rating === "meh" ? "Remove meh rating" : "Mark this drop meh",
            pressed: drop.rating === "meh",
            variant: drop.rating === "meh" ? "mehed" : "",
            run: () => { setRating(drop, drop.rating === "meh" ? "" : "meh"); },
          },
        ];
        if (!drop.seenAtUtc) {
          actions.push({
            label: "Mark seen",
            title: "Mark this drop as seen",
            run: () => { markDropSeen(drop, { rerenderFeed: false }).catch((err) => showError(err.message)); },
          });
        }
        actions.push(
          {
            label: regenDraft?.running ? "Regenerating..." : "Regenerate",
            title: "Pick a target image model, optionally edit the prompt, and generate a new image right here",
            pressed: regenOpenHere,
            variant: regenOpenHere ? "primary" : "",
            run: () => { toggleViewerRegenerate(drop, pageIdx, itemId); },
          },
          {
            label: "Open in composer",
            title: "Load this drop's prompt in the composer",
            run: () => { location.href = `./?studioDrop=${encodeURIComponent(drop.id)}`; },
          },
          {
            label: "Open original",
            title: "Open the exact full-resolution file in a new tab",
            run: () => { window.open(apiUrl(page.imageUrl), "_blank", "noopener"); },
          },
          {
            label: "Jump to card",
            title: "Close the viewer and scroll to this drop in the feed",
            run: () => {
              studioViewer?.close();
              scrollToDrop(drop.id);
            },
          },
        );
        items.push({
          id: itemId,
          groupId: drop.id,
          dropId: drop.id,
          pageIndex: pageIdx,
          url: page.imageUrl,
          thumbUrl: studioThumbUrl(page.imageUrl),
          width: Number(page.width) || 0,
          height: Number(page.height) || 0,
          title: formatViewerTitle(drop, page, pageIdx, total),
          subtitle,
          prompt: page.prompt || drop.sourcePrompt || "",
          meta,
          actions,
          renderTopExtra: (slotEl) => {
            if (regenOpenHere) {
              slotEl.append(renderViewerRegeneratePanel(drop, pageIdx, itemId));
            }
            if (drop.studioNote) {
              const noteBox = el("div", "miv-studio-note");
              noteBox.append(
                el("div", "miv-studio-note-label", "Artist note"),
                el("div", "miv-studio-note-text", drop.studioNote)
              );
              slotEl.append(noteBox);
            }
          },
          renderMidExtra: (slotEl) => {
            renderViewerDeepDive(slotEl, drop, page, pageIdx, itemId, endpointInfo);
          },
        });
      });
    }
    return items;
  }

  function handleViewerChange(item, isOpen) {
    if (!isOpen) {
      state.viewerRegenItemId = null;
      state.viewerOpenSections.clear();
      if (state.viewerNeedsFeedSync) {
        state.viewerNeedsFeedSync = false;
        renderDrops();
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
    if (state.pageIndexByDrop.get(item.dropId) !== item.pageIndex) {
      state.pageIndexByDrop.set(item.dropId, item.pageIndex);
      state.viewerNeedsFeedSync = true;
    }
    const drop = (state.drops || []).find((d) => d.id === item.dropId);
    if (drop && !drop.seenAtUtc && drop.pages?.length && item.pageIndex === drop.pages.length - 1) {
      markDropSeen(drop, { rerenderFeed: false }).catch((err) => showError(err.message));
    }
  }

  function openStudioViewer(dropId, pageIndex) {
    if (!studioViewer) return;
    const drop = state.drops.find((d) => d.id === dropId);
    if (!drop || !drop.pages?.length) return;
    const clamped = Math.max(0, Math.min(pageIndex, drop.pages.length - 1));
    studioViewer.open(studioItemId(drop.id, clamped));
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

  function renderDropCard(drop) {
    const isRejected = drop.status === "rejected" || drop.status === "failed";
    const card = el("article", `studio-drop${drop.seenAtUtc ? "" : " is-unread"}${isRejected ? " is-rejected" : ""}`);
    card.id = `drop-${drop.id}`;

    const head = el("div", "studio-drop-head");
    const titleRow = el("div", "studio-drop-title-row");
    const titleEl = el("h2", "studio-drop-title", drop.title);
    titleRow.append(titleEl);
    if (isRejected) {
      titleRow.append(el("span", "studio-pill rejected", drop.status === "rejected" ? "rejected" : "failed"));
    } else if (!drop.seenAtUtc) {
      titleRow.append(el("span", "studio-pill unread", "new"));
    }

    const pages = Array.isArray(drop.pages) ? drop.pages : [];
    const pagesCount = pages.length;
    const multiTake = isSingleMultiTake(drop);
    const explainerCount = multiTake ? pages.filter(isExplainerTake).length : 0;
    const regenCount = pages.filter(isRegeneratedTake).length;
    const baseTakeCount = Math.max(0, pagesCount - explainerCount - (multiTake ? regenCount : 0));
    const trace = drop.planningTrace && typeof drop.planningTrace === "object" ? drop.planningTrace : {};
    const writerLabel = formatLlmLabel(drop.authorModel, trace.authorModelLabel);
    const reviserLabel = drop.splitWriterModel
      ? formatLlmLabel(drop.splitWriterModel, trace.splitWriterLabel)
      : "";
    const imageToolLabels = (drop.imageModels || []).map(formatGeneratorLabel).filter(Boolean);
    const sourceCats = summarizeSourceCategories(drop);

    const meta = el("div", "studio-drop-meta");
    let kindLabel;
    if (drop.kind === "comic") {
      kindLabel = `comic · ${pagesCount}p`;
    } else if (multiTake) {
      const extras = [];
      if (explainerCount > 0) extras.push("explainer");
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
    if (drop.mode) meta.append(el("span", "studio-pill", drop.mode));
    if (drop.styleLabel) meta.append(el("span", "studio-pill", drop.styleLabel));
    if (writerLabel) meta.append(el("span", "studio-pill", `wrote: ${writerLabel}`));
    if (reviserLabel) meta.append(el("span", "studio-pill", `revised: ${reviserLabel}`));
    if (imageToolLabels.length > 0) {
      meta.append(el("span", "studio-pill", `img: ${imageToolLabels.join(", ")}`));
    }
    for (const srcCat of sourceCats.slice(0, 4)) {
      meta.append(el("span", "studio-pill source-tag", srcCat));
    }
    meta.append(el("span", null, formatRelTime(drop.createdAtUtc)));
    head.append(titleRow, meta);
    card.append(head);

    if (isRejected) {
      const box = el("div", "studio-rejection-box");
      box.append(el("strong", null, drop.status === "rejected" ? "Image generation rejected — prompt & reasoning preserved" : "Image generation failed — prompt & reasoning preserved"));
      box.append(el("pre", "studio-rejection-reason", drop.errorMessage || "Generator returned no output."));
      card.append(box);
    }

    const isMultiPage = pagesCount > 1;
    const viewMode = state.viewModeByDrop.get(drop.id) || "page";

    if (pagesCount === 0) {
      // Rejected or failed before producing any images
    } else if (!isMultiPage) {
      const p = pages[0];
      const img = el("img", "studio-media-img");
      img.src = apiUrl(p.imageUrl);
      img.alt = drop.title;
      img.loading = "lazy";
      img.addEventListener("click", () => openStudioViewer(drop.id, 0));
      attachViewerHoverPrefetch(img, p.imageUrl);
      card.append(img);
    } else if (multiTake) {
      const currentIdx = Math.max(0, Math.min(state.pageIndexByDrop.get(drop.id) || 0, pagesCount - 1));
      state.pageIndexByDrop.set(drop.id, currentIdx);
      const currentTake = pages[currentIdx];

      const variantBar = el("div", "studio-variant-bar");
      const tabs = el("div", "studio-variant-tabs");
      pages.forEach((take, idx) => {
        const label = formatTakeLabel(take, idx);
        const expClass = isExplainerTake(take) ? " is-explainer" : "";
        const tabBtn = el("button", `studio-btn studio-variant-tab${expClass}${viewMode !== "all" && idx === currentIdx ? " active" : ""}`, label);
        tabBtn.type = "button";
        tabBtn.setAttribute("aria-pressed", String(viewMode !== "all" && idx === currentIdx));
        tabBtn.addEventListener("click", () => {
          state.viewModeByDrop.set(drop.id, "page");
          state.pageIndexByDrop.set(drop.id, idx);
          renderDrops();
          if (!drop.seenAtUtc) markDropSeen(drop).catch((err) => showError(err.message));
        });
        tabs.append(tabBtn);
      });

      const compareBtn = el("button", `studio-btn studio-variant-tab${viewMode === "all" ? " active" : ""}`, viewMode === "all" ? "Single view" : `Compare all (${pagesCount})`);
      compareBtn.type = "button";
      compareBtn.setAttribute("aria-pressed", String(viewMode === "all"));
      compareBtn.addEventListener("click", () => {
        const nextMode = viewMode === "all" ? "page" : "all";
        state.viewModeByDrop.set(drop.id, nextMode);
        renderDrops();
        if (nextMode === "all" && !drop.seenAtUtc) {
          markDropSeen(drop).catch((err) => showError(err.message));
        }
      });
      variantBar.append(tabs, compareBtn);
      card.append(variantBar);

      if (viewMode === "all") {
        const grid = el("div", "studio-variants-grid");
        pages.forEach((take, idx) => {
          const frame = el("div", "studio-page-frame");
          const dims = take.width && take.height ? ` · ${take.width}×${take.height}` : "";
          frame.append(el("div", "studio-page-caption", `${idx + 1}/${pagesCount} · ${formatTakeLabel(take, idx)}${dims}`));
          const img = el("img", "studio-media-img");
          img.src = apiUrl(take.imageUrl);
          img.alt = `${drop.title} — ${formatTakeLabel(take, idx)}`;
          img.loading = "lazy";
          img.addEventListener("click", () => openStudioViewer(drop.id, idx));
          attachViewerHoverPrefetch(img, take.imageUrl);
          frame.append(img);
          grid.append(frame);
        });
        card.append(grid);
      } else {
        const stage = el("div", "studio-comic-stage");
        const img = el("img", "studio-media-img");
        img.src = apiUrl(currentTake.imageUrl);
        img.alt = `${drop.title} — ${formatTakeLabel(currentTake, currentIdx)}`;
        img.addEventListener("click", () => openStudioViewer(drop.id, currentIdx));
        attachViewerHoverPrefetch(img, currentTake.imageUrl);
        const stepTake = (delta) => {
          const next = (currentIdx + delta + pagesCount) % pagesCount;
          state.pageIndexByDrop.set(drop.id, next);
          renderDrops();
          if (!drop.seenAtUtc) markDropSeen(drop).catch((err) => showError(err.message));
        };
        bindSwipe(stage, () => stepTake(1), () => stepTake(-1));
        stage.append(img);
        card.append(stage);
        if (currentIdx + 1 < pagesCount) {
          const pre = new Image();
          pre.src = apiUrl(pages[currentIdx + 1].imageUrl);
        }
      }
    } else {
      const currentIdx = Math.max(0, Math.min(state.pageIndexByDrop.get(drop.id) || 0, pagesCount - 1));
      state.pageIndexByDrop.set(drop.id, currentIdx);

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
          const finalId = `drop-${drop.id}-final-prompts`;
          const pageId = `drop-${drop.id}-prompt-p${currentPage.pageNum ?? currentIdx + 1}`;
          state.openNoteDrops.add(drop.id);
          state.openTraceIds.add(finalId);
          state.openTraceIds.add(pageId);
          if (!drop.seenAtUtc) markDropSeen(drop).catch((err) => showError(err.message));
          renderDrops();
          const target = document.getElementById(pageId);
          if (target) {
            target.scrollIntoView({ behavior: "smooth", block: "nearest" });
          }
        });
        barActions.append(pagePromptBtn);
      }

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
      barActions.append(modeToggle);
      comicBar.append(barActions);
      card.append(comicBar);

      if (viewMode === "all") {
        const allWrap = el("div", "studio-all-pages");
        drop.pages.forEach((p, idx) => {
          const frame = el("div", "studio-page-frame");
          frame.append(el("div", "studio-page-caption", `Page ${idx + 1}${p.title ? ` · ${p.title}` : ""}`));
          const img = el("img", "studio-media-img");
          img.src = apiUrl(p.imageUrl);
          img.alt = p.title || `${drop.title} page ${idx + 1}`;
          img.loading = "lazy";
          img.addEventListener("click", () => openStudioViewer(drop.id, idx));
          attachViewerHoverPrefetch(img, p.imageUrl);
          frame.append(img);
          allWrap.append(frame);
        });
        card.append(allWrap);
      } else {
        const stage = el("div", "studio-comic-stage");
        const img = el("img", "studio-media-img");
        img.src = apiUrl(currentPage.imageUrl);
        img.alt = currentPage.title || `${drop.title} page ${currentIdx + 1}`;
        img.addEventListener("click", () => openStudioViewer(drop.id, currentIdx));
        attachViewerHoverPrefetch(img, currentPage.imageUrl);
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
          pre.src = apiUrl(drop.pages[currentIdx + 1].imageUrl);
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
    const noteBtn = el("button", `studio-btn${noteOpen ? " active" : ""}`, "Prompt & reasoning");
    noteBtn.type = "button";
    noteBtn.setAttribute("aria-expanded", String(noteOpen));
    noteBtn.addEventListener("click", () => {
      if (noteOpen) {
        state.openNoteDrops.delete(drop.id);
        const prefix = `drop-${drop.id}-`;
        for (const id of [...state.openTraceIds]) {
          if (id.startsWith(prefix)) state.openTraceIds.delete(id);
        }
      } else {
        state.openNoteDrops.add(drop.id);
        if (!drop.seenAtUtc) markDropSeen(drop).catch((err) => showError(err.message));
      }
      renderDrops();
    });

    const regenOpen = state.openRegenDrops.has(drop.id);
    const regenBtn = el("button", `studio-btn${regenOpen ? " active" : ""}`, "Regenerate");
    regenBtn.type = "button";
    regenBtn.setAttribute("aria-expanded", String(regenOpen));
    regenBtn.addEventListener("click", () => {
      if (regenOpen) {
        state.openRegenDrops.delete(drop.id);
        renderDrops();
      } else {
        openRegenerateForDrop(drop);
      }
    });

    actions.append(regenBtn, replyBtn, noteBtn);
    card.append(actions);

    if (regenOpen) {
      card.append(renderRegenerateDrawer(drop));
    }
    if (replyOpen) {
      card.append(renderReplyDrawer(drop));
    }
    if (noteOpen) {
      card.append(renderReasoningDrawer(drop));
    }

    return card;
  }

  function clearRegenPoller(dropId) {
    const existing = activeRegenPollers.get(dropId);
    if (existing) {
      clearTimeout(existing);
      activeRegenPollers.delete(dropId);
    }
  }

  function updateRegenDraft(dropId, patch, { syncUi = true } = {}) {
    const prev = state.regenDraftByDrop.get(dropId) || {};
    state.regenDraftByDrop.set(dropId, { ...prev, ...patch });
    if (!syncUi) return;
    if (studioViewer?.isOpen()) {
      state.viewerNeedsFeedSync = true;
      const curId = String(studioViewer.currentId() || "");
      if (curId.startsWith(`${dropId}::`)) {
        studioViewer.refresh();
      }
    } else {
      renderDrops();
    }
  }

  async function startRegenerate(drop) {
    const draft = state.regenDraftByDrop.get(drop.id);
    if (!draft || draft.running) return;
    const generator = String(draft.generator || "").trim();
    const prompt = String(draft.prompt || "").trim();
    const shape = String(draft.shape || "auto").trim() || "auto";
    if (!generator) {
      updateRegenDraft(drop.id, { error: "Choose an image model first.", statusText: "", statusKind: "" });
      return;
    }
    if (!prompt) {
      updateRegenDraft(drop.id, { error: "Prompt cannot be empty.", statusText: "", statusKind: "" });
      return;
    }
    const genMeta = state.imageGenerators.find((g) => g.key === generator);
    if (genMeta?.maxPromptChars && [...prompt].length > genMeta.maxPromptChars) {
      updateRegenDraft(drop.id, {
        error: `Prompt is ${[...prompt].length.toLocaleString()} chars; ${genMeta.label} allows at most ${genMeta.maxPromptChars.toLocaleString()}.`,
        statusText: "",
        statusKind: "",
      });
      return;
    }

    clearRegenPoller(drop.id);
    updateRegenDraft(drop.id, {
      running: true,
      error: "",
      statusKind: "",
      statusText: `Starting ${formatGeneratorLabel(generator)}...`,
    });

    try {
      const res = await apiPost(`api/admin/studio/drops/${encodeURIComponent(drop.id)}/regenerate`, {
        generator,
        prompt,
        shape,
        sourcePageNum: draft.sourcePageNum || null,
      });
      if (!res) {
        updateRegenDraft(drop.id, { running: false, statusText: "", statusKind: "" });
        return;
      }
      updateRegenDraft(drop.id, {
        running: true,
        jobId: res.jobId,
        error: "",
        statusKind: "",
        statusText: `Generating with ${res.generatorLabel || formatGeneratorLabel(generator)}...`,
      });
      pollRegenerate(drop.id, res.jobId, 0);
    } catch (err) {
      updateRegenDraft(drop.id, {
        running: false,
        error: err?.message || "Failed to start regeneration.",
        statusText: "",
        statusKind: "err",
      });
    }
  }

  function pollRegenerate(dropId, jobId, transientErrors) {
    clearRegenPoller(dropId);
    const timer = setTimeout(async () => {
      activeRegenPollers.delete(dropId);
      const draft = state.regenDraftByDrop.get(dropId);
      if (!draft || !draft.running || draft.jobId !== jobId) return;
      try {
        const resp = await fetch(
          `api/admin/studio/drops/${encodeURIComponent(dropId)}/regenerate/${encodeURIComponent(jobId)}`,
          { cache: "no-store" }
        );
        if (resp.status === 401) { location.reload(); return; }
        const parsed = await readApiResponse(resp);
        if (!parsed.json) {
          const nextErrs = transientErrors + 1;
          if (nextErrs >= 10) {
            updateRegenDraft(dropId, {
              running: false,
              error: `Lost connection while checking generation (${parsed.error}). Refresh to check if it finished.`,
              statusText: "",
              statusKind: "err",
            });
            return;
          }
          updateRegenDraft(dropId, {
            statusText: `Reconnecting (${nextErrs}/10)...`,
            statusKind: "",
          });
          pollRegenerate(dropId, jobId, nextErrs);
          return;
        }
        const data = parsed.data;
        if (!resp.ok && data.status !== "failed") {
          updateRegenDraft(dropId, {
            running: false,
            error: data.error || `Status check failed (HTTP ${resp.status}).`,
            statusText: "",
            statusKind: "err",
          });
          return;
        }
        if (data.status === "succeeded" && data.drop) {
          const idx = state.drops.findIndex((d) => d.id === dropId);
          if (idx >= 0) {
            state.drops[idx] = data.drop;
          }
          const newPageIdx = Math.max(0, (data.drop.pages?.length || 1) - 1);
          state.pageIndexByDrop.set(dropId, newPageIdx);
          state.viewModeByDrop.set(dropId, "page");
          updateRegenDraft(dropId, {
            running: false,
            error: "",
            statusKind: "ok",
            statusText: `Added ${formatGeneratorLabel(draft.generator)} take.`,
          }, { syncUi: false });
          if (studioViewer?.isOpen()) {
            state.viewerNeedsFeedSync = true;
            const curId = String(studioViewer.currentId() || "");
            if (curId.startsWith(`${dropId}::`)) {
              state.viewerRegenItemId = null;
              studioViewer.open(studioItemId(dropId, newPageIdx));
            } else {
              studioViewer.refresh();
            }
          } else {
            renderDrops();
          }
          return;
        }
        if (data.status === "failed") {
          updateRegenDraft(dropId, {
            running: false,
            error: data.error || "Image generation failed.",
            statusText: "",
            statusKind: "err",
          });
          return;
        }
        // Still running
        pollRegenerate(dropId, jobId, 0);
      } catch {
        const nextErrs = transientErrors + 1;
        if (nextErrs >= 10) {
          updateRegenDraft(dropId, {
            running: false,
            error: "Network error while checking generation. Refresh to check if it finished.",
            statusText: "",
            statusKind: "err",
          });
          return;
        }
        updateRegenDraft(dropId, {
          statusText: `Reconnecting (${nextErrs}/10)...`,
          statusKind: "",
        });
        pollRegenerate(dropId, jobId, nextErrs);
      }
    }, 1500);
    activeRegenPollers.set(dropId, timer);
  }

  function renderRegenerateDrawer(drop) {
    const drawer = el("div", "studio-drawer");
    drawer.dataset.regenDrawer = drop.id;
    let draft = state.regenDraftByDrop.get(drop.id);
    if (!draft) {
      openRegenerateForDrop(drop);
      draft = state.regenDraftByDrop.get(drop.id);
    }

    const controls = el("div", "studio-regen-controls");

    const modelWrap = el("label", "studio-regen-field");
    modelWrap.append(el("span", null, "Image model"));
    const modelSel = el("select", "studio-select");
    modelSel.disabled = Boolean(draft.running);
    const available = state.imageGenerators || [];
    if (available.length > 0) {
      for (const g of available) {
        const opt = el("option", null, g.label);
        opt.value = g.key;
        if (g.key === draft.generator) opt.selected = true;
        modelSel.append(opt);
      }
      if (!available.some((g) => g.key === draft.generator)) {
        draft.generator = available[0].key;
        modelSel.value = draft.generator;
      }
    } else {
      const opt = el("option", null, "No image models loaded");
      opt.value = "";
      modelSel.append(opt);
    }
    modelSel.addEventListener("change", () => {
      draft.generator = modelSel.value;
      draft.error = "";
      renderDrops();
    });
    modelWrap.append(modelSel);
    controls.append(modelWrap);

    const shapeWrap = el("label", "studio-regen-field");
    shapeWrap.append(el("span", null, "Shape"));
    const shapeSel = el("select", "studio-select");
    shapeSel.disabled = Boolean(draft.running);
    for (const s of state.shapes || []) {
      const opt = el("option", null, s.label);
      opt.value = s.key;
      if (s.key === draft.shape) opt.selected = true;
      shapeSel.append(opt);
    }
    shapeSel.addEventListener("change", () => {
      draft.shape = shapeSel.value;
    });
    shapeWrap.append(shapeSel);
    controls.append(shapeWrap);

    if (drop.kind === "comic" && draft.sourcePageNum) {
      controls.append(el("span", "studio-pill", `from page ${draft.sourcePageNum}`));
    }
    drawer.append(controls);

    if (available.length === 0) {
      const reloadRow = el("div", "studio-idea-actions");
      reloadRow.append(el("span", "studio-status-inline err", "Could not load available image models."));
      const retryCfg = el("button", "studio-btn", "Reload models");
      retryCfg.type = "button";
      retryCfg.addEventListener("click", async () => {
        await loadStudioConfig();
        renderDrops();
      });
      reloadRow.append(retryCfg);
      drawer.append(reloadRow);
    }

    const ta = el("textarea", "studio-textarea");
    ta.rows = 5;
    ta.disabled = Boolean(draft.running);
    ta.value = draft.prompt || "";
    ta.placeholder = "Edit the prompt (optional) and click Generate to attach a new image take...";
    const selectedGen = available.find((g) => g.key === draft.generator) || null;
    const charHint = el("span", "studio-status-inline");
    const updateCharHint = (val) => {
      const len = [...String(val || "")].length;
      if (selectedGen?.maxPromptChars) {
        charHint.textContent = `${len.toLocaleString()} / ${selectedGen.maxPromptChars.toLocaleString()} chars`;
        charHint.className = len > selectedGen.maxPromptChars ? "studio-status-inline err" : "studio-status-inline";
      } else {
        charHint.textContent = `${len.toLocaleString()} chars`;
        charHint.className = "studio-status-inline";
      }
    };
    updateCharHint(ta.value);
    ta.addEventListener("input", () => {
      draft.prompt = ta.value;
      draft.error = "";
      updateCharHint(ta.value);
    });
    drawer.append(ta);

    const actionRow = el("div", "studio-idea-actions");
    const genBtn = el("button", "studio-btn studio-btn-primary", draft.running ? "Generating..." : "Generate");
    genBtn.type = "button";
    genBtn.disabled = Boolean(draft.running) || available.length === 0;
    genBtn.addEventListener("click", () => startRegenerate(drop));

    const closeBtn = el("button", "studio-btn", "Close");
    closeBtn.type = "button";
    closeBtn.addEventListener("click", () => {
      state.openRegenDrops.delete(drop.id);
      renderDrops();
    });

    actionRow.append(genBtn, closeBtn, charHint);

    if (draft.error) {
      const errSpan = el("span", "studio-status-inline err", draft.error);
      actionRow.append(errSpan);
      if (!draft.running) {
        const retryBtn = el("button", "studio-btn", "Retry");
        retryBtn.type = "button";
        retryBtn.addEventListener("click", () => startRegenerate(drop));
        actionRow.append(retryBtn);
      }
    } else if (draft.statusText) {
      const stSpan = el("span", `studio-status-inline${draft.statusKind ? ` ${draft.statusKind}` : ""}`, draft.statusText);
      actionRow.append(stSpan);
    }

    drawer.append(actionRow);
    return drawer;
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

  function buildTraceSection(title, badgeText, openByDefault, id) {
    const details = el("details", "studio-trace-section");
    if (id) details.id = id;
    if (openByDefault || (id && state.openTraceIds.has(id))) details.open = true;
    if (id) {
      details.addEventListener("toggle", () => {
        if (details.open) state.openTraceIds.add(id);
        else state.openTraceIds.delete(id);
      });
    }
    const summary = el("summary");
    summary.append(el("span", "studio-trace-summary-title", title));
    if (badgeText) summary.append(el("span", "studio-pill", badgeText));
    const body = el("div", "studio-trace-body");
    details.append(summary, body);
    return { details, body };
  }

  function extractContextPrompt(groupKey, rawEntry) {
    const raw = String(rawEntry ?? "").trim();
    if (!raw) return { text: "", truncated: false };
    const truncated = raw.endsWith("... [truncated]");
    const body = raw.replace(/^\[[^\]]+\]\s*/, "").trim();
    if (groupKey === "miicExchanges") {
      const nl = body.indexOf("\n");
      const promptPart = nl >= 0 ? body.slice(nl + 1).trim() : body;
      return { text: promptPart, truncated };
    }
    return { text: body, truncated };
  }

  function buildArchiveSearchQuery(promptText) {
    const cleaned = String(promptText || "")
      .replace(/\.\.\.\s*\[truncated\]$/, "")
      .replace(/[^\p{L}\p{N}\s]+/gu, " ")
      .trim();
    const words = cleaned.split(/\s+/).filter(Boolean);
    if (words.length > 1) words.pop();
    return words.slice(0, 10).join(" ").trim();
  }

  function appendContextGroup(parent, heading, items, rerunOpts = null) {
    if (!Array.isArray(items) || items.length === 0) return;
    parent.append(el("strong", null, heading));
    const ul = el("ul", "studio-context-list");
    items.forEach((item, idx) => {
      const text = String(item);
      const li = el("li");
      if (!rerunOpts) {
        li.textContent = text;
        ul.append(li);
        return;
      }
      li.append(el("div", "studio-context-item-text", text));
      const { text: promptText, truncated } = extractContextPrompt(rerunOpts.groupKey, text);
      if (promptText) {
        const actions = el("div", "studio-context-item-actions");
        if (truncated) {
          const query = buildArchiveSearchQuery(promptText);
          if (query) {
            const archiveUrl = `prompt-archive.html?q=${encodeURIComponent(query)}`;
            const findLink = el("a", "studio-context-action studio-context-action-primary", "Find full prompt in archive");
            findLink.href = archiveUrl;
            const findTab = el("a", "studio-context-action", "New tab");
            findTab.href = archiveUrl;
            findTab.target = "_blank";
            findTab.rel = "noopener";
            actions.append(findLink, findTab);
          }
        } else {
          const rerunUrl = `./?studioDrop=${encodeURIComponent(rerunOpts.dropId)}&ctxGroup=${encodeURIComponent(rerunOpts.groupKey)}&ctxIndex=${idx}`;
          const rerunLink = el("a", "studio-context-action studio-context-action-primary", "Rerun in composer");
          rerunLink.href = rerunUrl;
          const tabLink = el("a", "studio-context-action", "New tab");
          tabLink.href = rerunUrl;
          tabLink.target = "_blank";
          tabLink.rel = "noopener";
          const copyBtn = el("button", "studio-context-action", "Copy");
          copyBtn.type = "button";
          copyBtn.addEventListener("click", async () => {
            try {
              await navigator.clipboard.writeText(promptText);
              copyBtn.textContent = "Copied";
              setTimeout(() => { copyBtn.textContent = "Copy"; }, 1600);
            } catch {
              copyBtn.textContent = "Copy failed";
              setTimeout(() => { copyBtn.textContent = "Copy"; }, 1600);
            }
          });
          actions.append(rerunLink, tabLink, copyBtn);
        }
        if (actions.childNodes.length > 0) {
          li.append(actions);
        }
      }
      ul.append(li);
    });
    parent.append(ul);
  }

  function appendAllContextGroups(parent, drop, ctx) {
    if (!ctx || typeof ctx !== "object") return;
    if (Array.isArray(ctx.sampledFamilies) && ctx.sampledFamilies.length) {
      const famRow = el("div", "miv-pill-row");
      famRow.append(el("strong", null, "Sampled families:"));
      for (const fam of ctx.sampledFamilies) {
        famRow.append(el("span", "miv-pill", String(fam)));
      }
      parent.append(famRow);
    }
    if (ctx.gmailQuery) {
      const gRow = el("div", "miv-pill-row");
      gRow.append(el("strong", null, "Live Gmail query:"), el("span", "miv-pill is-source", String(ctx.gmailQuery)));
      parent.append(gRow);
    }
    appendContextGroup(parent, "Phone ideas / explicit seeds", ctx.phoneIdeas);
    appendContextGroup(parent, "Recent drop replies", ctx.dropReplies);
    appendContextGroup(parent, "Recent MultiImageClient prompts", ctx.miicRecentSamples, { dropId: drop.id, groupKey: "miicRecentSamples" });
    appendContextGroup(parent, "Older prompt archive samples", ctx.miicArchiveSamples, { dropId: drop.id, groupKey: "miicArchiveSamples" });
    appendContextGroup(parent, "Favorited MultiImageClient prompts", ctx.miicFavorites, { dropId: drop.id, groupKey: "miicFavorites" });
    appendContextGroup(parent, "Recent MultiImageClient exchanges", ctx.miicExchanges, { dropId: drop.id, groupKey: "miicExchanges" });
    appendContextGroup(parent, "MultiImageClient goal loops", ctx.miicGoalLoops, { dropId: drop.id, groupKey: "miicGoalLoops" });
    appendContextGroup(parent, "Your own tweets", ctx.ownTweets);
    appendContextGroup(parent, "X bookmarks & likes", [...(ctx.xBookmarks || []), ...(ctx.xLikes || [])]);
    appendContextGroup(parent, "AI chats (Claude / ChatGPT / Grok)", [...(ctx.chats || []), ...(ctx.chatgptChats || []), ...(ctx.grokChats || [])]);
    appendContextGroup(parent, "Your writing, voice notes & recordings", [...(ctx.notes || []), ...(ctx.recordings || [])]);
    appendContextGroup(parent, "YouTube watch, search, playlists & archive", ctx.youtube);
    appendContextGroup(parent, "Emails", ctx.emails);
    appendContextGroup(parent, "Rephoto pairs & landmarks", ctx.rephoto);
    appendContextGroup(parent, "Places, travel & Strava", [...(ctx.placesTravel || []), ...(ctx.strava || [])]);
    appendContextGroup(parent, "Matters, life events & Q&A", ctx.mattersEvents);
    appendContextGroup(parent, "Manifold markets", ctx.manifoldMarkets);
    appendContextGroup(parent, "Local project commits", ctx.gitCommits);
  }

  function formatFullChainText(drop) {
    const trace = drop.planningTrace && typeof drop.planningTrace === "object" ? drop.planningTrace : {};
    const headerBits = [drop.kind, drop.mode, drop.styleLabel].filter(Boolean).join(" · ");
    const parts = [`${drop.title} (${headerBits})`];
    const writerLabel = formatLlmLabel(drop.authorModel, trace.authorModelLabel);
    const reviserLabel = drop.splitWriterModel
      ? formatLlmLabel(drop.splitWriterModel, trace.splitWriterLabel)
      : "";
    const imageTools = (drop.imageModels || []).map(formatGeneratorLabel).filter(Boolean);
    const metaBits = [
      writerLabel ? `written by: ${writerLabel}` : "",
      reviserLabel ? `revised / split by: ${reviserLabel}` : "",
      imageTools.length ? `image tool: ${imageTools.join(", ")}` : "",
      trace.triggeredBy ? `trigger: ${trace.triggeredBy}` : "",
      trace.ideationConversationId ? `session: ${trace.ideationConversationId}` : "",
    ].filter(Boolean);
    if (metaBits.length) parts.push(metaBits.join(" | "));
    if (drop.studioNote) parts.push(`Artist note:\n${drop.studioNote}`);
    const structuredSources = extractStructuredSources(drop);
    if (structuredSources.length) {
      parts.push(`Sources: ${structuredSources.map(formatSourceBadge).filter(Boolean).join(" · ")}`);
    }
    if (trace.planningNotes) parts.push(`Planning reasoning:\n${trace.planningNotes}`);
    if (Array.isArray(trace.ideationSteps) && trace.ideationSteps.length) {
      const stepLines = trace.ideationSteps.map((s, idx) => {
        const calls = Array.isArray(s.toolCalls) && s.toolCalls.length
          ? "Tools: " + s.toolCalls.map((c) => `${c.name}(${c.summary || ""})`).join("; ")
          : "";
        return [`[Step ${s.stepIndex ?? idx}]`, calls, s.thinking || ""].filter(Boolean).join("\n");
      });
      parts.push(`Model thinking & research trace:\n${stepLines.join("\n\n")}`);
    }
    if (drop.sourcePrompt) parts.push(`${drop.kind === "comic" ? "Source premise" : "Prompt"}:\n${drop.sourcePrompt}`);
    if (trace.splitInstruction) parts.push(`PromptSplit instruction:\n${trace.splitInstruction}`);
    if (trace.splitPlan?.reason) {
      const splitModelLabel = formatLlmLabel(trace.splitPlan.model || drop.splitWriterModel || "", trace.splitWriterLabel);
      parts.push(`PromptSplit reason (${splitModelLabel}):\n${trace.splitPlan.reason}`);
    }
    if (drop.pages?.length) {
      if (isSingleMultiTake(drop)) {
        const models = drop.pages.map((p, i) => formatTakeLabel(p, i)).join(", ");
        const mainTake = drop.pages.find((t) => !isExplainerTake(t) && !isRegeneratedTake(t)) || drop.pages[0];
        const explainerTake = drop.pages.find(isExplainerTake);
        parts.push(`Final image prompt (${drop.pages.length} takes: ${models}):\n${mainTake?.prompt || ""}`);
        if (explainerTake?.prompt || trace.explainerPrompt) {
          parts.push(`Explainer edit prompt:\n${explainerTake?.prompt || trace.explainerPrompt}`);
        }
      } else {
        const pageTexts = drop.pages.map((p, i) => `Page ${p.pageNum ?? i + 1}${p.title ? ` (${p.title})` : ""}:\n${p.prompt || ""}`);
        parts.push(`Final image prompts:\n${pageTexts.join("\n\n")}`);
      }
    }
    return parts.join("\n\n---\n\n");
  }

  function renderReasoningDrawer(drop) {
    const drawer = el("div", "studio-drawer");
    const trace = drop.planningTrace && typeof drop.planningTrace === "object" ? drop.planningTrace : {};

    if (drop.studioNote) {
      drawer.append(el("p", "studio-note-body", drop.studioNote));
    }
    const structuredSources = extractStructuredSources(drop);
    if (structuredSources.length) {
      const sparksRow = el("div", "studio-drop-meta");
      sparksRow.style.marginBottom = "10px";
      sparksRow.append(el("strong", null, "Sources:"));
      for (const s of structuredSources) {
        const pillClass = s.category ? "studio-pill source-tag" : "studio-pill";
        sparksRow.append(el("span", pillClass, formatSourceBadge(s)));
      }
      drawer.append(sparksRow);
    }

    const writerLabel = formatLlmLabel(drop.authorModel, trace.authorModelLabel);
    const reviserLabel = drop.splitWriterModel
      ? formatLlmLabel(drop.splitWriterModel, trace.splitWriterLabel)
      : "";
    const imageTools = (drop.imageModels || []).map(formatGeneratorLabel).filter(Boolean);

    const details = el("div", "studio-drop-meta");
    details.style.marginBottom = "10px";
    if (trace.triggeredBy) details.append(el("span", "studio-pill", `trigger: ${trace.triggeredBy}`));
    if (writerLabel) details.append(el("span", "studio-pill", `written by: ${writerLabel}`));
    if (reviserLabel) details.append(el("span", "studio-pill", `revised / split by: ${reviserLabel}`));
    if (imageTools.length) details.append(el("span", "studio-pill", `image tool: ${imageTools.join(", ")}`));
    if (typeof drop.estimatedCostUsd === "number") {
      details.append(el("span", "studio-pill", `est. $${drop.estimatedCostUsd.toFixed(3)}`));
    }
    if (trace.ideationConversationId) {
      details.append(el("span", "studio-pill", `session: ${String(trace.ideationConversationId).slice(0, 12)}`));
    }
    drawer.append(details);

    if (trace.planningNotes) {
      const planSec = buildTraceSection("Planning reasoning (Why this idea?)", "author rationale", false, `drop-${drop.id}-plan`);
      planSec.body.append(el("p", "studio-note-body", trace.planningNotes));
      drawer.append(planSec.details);
    }

    const steps = Array.isArray(trace.ideationSteps) ? trace.ideationSteps : [];
    if (steps.length > 0) {
      const totalChars = steps.reduce((acc, s) => acc + (s.thinking ? String(s.thinking).length : 0), 0);
      const badge = `${steps.length} step${steps.length === 1 ? "" : "s"} · ${Math.max(1, Math.round(totalChars / 1000))}k chars`;
      const thinkSec = buildTraceSection("Model thinking & research trace", badge, false, `drop-${drop.id}-thinking`);
      steps.forEach((step, idx) => {
        const card = el("div", "studio-trace-step");
        const header = el("div", "studio-drop-meta");
        header.append(el("strong", null, `Step ${step.stepIndex ?? idx}`));
        if (Array.isArray(step.toolCalls)) {
          for (const tc of step.toolCalls) {
            const label = tc.summary ? `${tc.name}: ${tc.summary}` : String(tc.name || "tool");
            header.append(el("span", "studio-tool-pill", label));
          }
        }
        card.append(header);
        if (step.thinking) {
          card.append(el("pre", "studio-thinking-pre", step.thinking));
        }
        thinkSec.body.append(card);
      });
      drawer.append(thinkSec.details);
    }

    const ctx = trace.contextSummary && typeof trace.contextSummary === "object" ? trace.contextSummary : null;
    if (ctx) {
      const counts = [];
      if (ctx.phoneIdeas?.length) counts.push(`${ctx.phoneIdeas.length} idea`);
      if (ctx.miicRecentCount) counts.push(`${ctx.miicRecentCount} miic`);
      if (ctx.miicFavoritesCount) counts.push(`${ctx.miicFavoritesCount} fav`);
      if (ctx.xBookmarksCount) counts.push(`${ctx.xBookmarksCount} bmk`);
      if (ctx.xLikesCount) counts.push(`${ctx.xLikesCount} likes`);
      if (ctx.ownTweetsCount) counts.push(`${ctx.ownTweetsCount} own tweets`);
      if (ctx.chatsCount) counts.push(`${ctx.chatsCount} chats`);
      if (ctx.youtubeCount) counts.push(`${ctx.youtubeCount} yt`);
      if (ctx.emailsCount) counts.push(`${ctx.emailsCount} email`);
      if (ctx.commitsCount) counts.push(`${ctx.commitsCount} commits`);
      if (Array.isArray(ctx.sampledFamilies) && ctx.sampledFamilies.length) {
        counts.push(`${ctx.sampledFamilies.length} families`);
      }
      const ctxSec = buildTraceSection("Context fed into ideation", counts.join(" · ") || "sources", false, `drop-${drop.id}-context`);
      appendAllContextGroups(ctxSec.body, drop, ctx);
      drawer.append(ctxSec.details);
    }

    const promptText = drop.sourcePrompt || drop.pages?.[0]?.prompt || "";
    const splitPlan = trace.splitPlan && typeof trace.splitPlan === "object" ? trace.splitPlan : null;
    if (drop.kind === "comic" || splitPlan || trace.splitInstruction || trace.styleNote) {
      const splitSec = buildTraceSection(
        drop.kind === "comic" ? "Source premise & PromptSplit decision" : "Source brief & style plan",
        splitPlan?.imageCount ? `${splitPlan.imageCount}p · ${splitPlan.suggestedShape || trace.shape || "auto"}` : (trace.shape || ""),
        false,
        `drop-${drop.id}-split`
      );
      if (trace.styleNote || trace.shape) {
        const metaLine = el("div", "studio-drop-meta");
        metaLine.style.marginBottom = "8px";
        if (trace.shape) metaLine.append(el("span", "studio-pill", `shape: ${trace.shape}`));
        if (trace.styleNote) metaLine.append(el("span", null, `Style note: ${trace.styleNote}`));
        splitSec.body.append(metaLine);
      }
      if (splitPlan?.reason) {
        const splitModelLabel = formatLlmLabel(splitPlan.model || drop.splitWriterModel || "splitter", trace.splitWriterLabel);
        splitSec.body.append(el("strong", null, `PromptSplit reason (${splitModelLabel}):`));
        splitSec.body.append(el("p", "studio-note-body", splitPlan.reason));
      }
      if (trace.splitInstruction) {
        splitSec.body.append(el("strong", null, "Split instruction"));
        splitSec.body.append(el("pre", "studio-prompt-pre", trace.splitInstruction));
      }
      if (promptText) {
        splitSec.body.append(el("strong", null, drop.kind === "comic" ? "Source premise passed to PromptSplit" : "Source prompt"));
        splitSec.body.append(el("pre", "studio-prompt-pre", promptText));
      }
      drawer.append(splitSec.details);
    }

    const pagesCount = drop.pages?.length || 0;
    const renderSec = buildTraceSection(
      drop.kind === "comic" ? `Final image prompts (${pagesCount} pages)` : "Final image prompt",
      imageTools.join(", ") || "",
      false,
      `drop-${drop.id}-final-prompts`
    );
    const renderJobs = Array.isArray(trace.renderJobs) ? trace.renderJobs : [];
    const jobsById = new Map(renderJobs.map((j) => [j.jobId, j]));
    if (drop.kind !== "comic" || pagesCount === 0) {
      const p = drop.pages?.[0];
      const jobId = drop.localJobIds?.[0];
      const jobMeta = jobId ? jobsById.get(jobId) : null;
      const pMeta = el("div", "studio-drop-meta");
      if (pagesCount > 1) {
        drop.pages.forEach((take, idx) => {
          const dims = take.width && take.height ? ` (${take.width}×${take.height})` : "";
          pMeta.append(el("span", "studio-pill", `${formatTakeLabel(take, idx)}${dims}`));
        });
      } else {
        if (p?.generator) pMeta.append(el("span", "studio-pill", formatGeneratorLabel(p.generator)));
        if (p?.width && p?.height) pMeta.append(el("span", "studio-pill", `${p.width}×${p.height}`));
      }
      if (jobMeta?.detail) pMeta.append(el("span", "studio-pill", `detail: ${jobMeta.detail}`));
      if (jobId) pMeta.append(el("span", "studio-pill", `job: ${jobId}`));
      if (pMeta.childNodes.length) renderSec.body.append(pMeta);
      const failedModels = renderJobs.filter((j) => j && j.ok === false);
      if (failedModels.length) {
        const failList = el("ul", "studio-context-list");
        for (const fm of failedModels) {
          failList.append(el("li", null, `${formatGeneratorLabel(fm.generator) || "model"} failed: ${fm.error || "no output"}`));
        }
        renderSec.body.append(el("strong", null, "Partial generator errors"), failList);
      }
      const mainTake = drop.pages?.find((t) => !isExplainerTake(t) && !isRegeneratedTake(t)) || drop.pages?.[0];
      const explainerTake = drop.pages?.find(isExplainerTake) || null;
      if (mainTake?.prompt || promptText) {
        renderSec.body.append(el("pre", "studio-prompt-pre", mainTake?.prompt || promptText));
      }
      const explainerText = explainerTake?.prompt || trace.explainerPrompt || "";
      if (explainerText) {
        renderSec.body.append(el("strong", null, "Explainer edit prompt"));
        renderSec.body.append(el("pre", "studio-prompt-pre", explainerText));
      }
    } else {
      drop.pages.forEach((p, idx) => {
        if (!p.prompt) return;
        const jobId = drop.localJobIds?.[idx];
        const sizeLabel = p.width && p.height ? `${p.width}×${p.height}` : "";
        const badge = [formatGeneratorLabel(p.generator), sizeLabel].filter(Boolean).join(" · ");
        const pageSec = buildTraceSection(
          `Page ${p.pageNum ?? idx + 1}${p.title ? ` · ${p.title}` : ""}`,
          badge,
          false,
          `drop-${drop.id}-prompt-p${p.pageNum ?? idx + 1}`
        );
        if (jobId) {
          const jMeta = el("div", "studio-drop-meta");
          jMeta.append(el("span", "studio-pill", `job: ${jobId}`));
          pageSec.body.append(jMeta);
        }
        pageSec.body.append(el("pre", "studio-prompt-pre", p.prompt));
        renderSec.body.append(pageSec.details);
      });
    }
    drawer.append(renderSec.details);

    const row = el("div", "studio-idea-actions");
    const copyBtn = el("button", "studio-btn", "Copy prompt");
    copyBtn.type = "button";
    const copyChainBtn = el("button", "studio-btn", "Copy full chain");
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
      const full = (drop.kind === "comic" && drop.pages?.length)
        ? drop.pages.map((p, i) => `Page ${i + 1}${p.title ? ` (${p.title})` : ""}:\n${p.prompt}`).join("\n\n")
        : (drop.pages?.[0]?.prompt || promptText);
      doCopy(full, "Copied prompt");
    });
    copyChainBtn.addEventListener("click", () => doCopy(formatFullChainText(drop), "Copied chain"));
    const openLink = el("a", "studio-nav-link", "Open in composer");
    openLink.href = `./?studioDrop=${encodeURIComponent(drop.id)}`;
    row.append(copyBtn, copyChainBtn, openLink, copyStatus);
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
      if (studioViewer?.isOpen()) {
        state.viewerNeedsFeedSync = true;
        studioViewer.refresh();
      } else {
        renderDrops();
      }
    } catch (err) {
      showError(err.message);
    }
  }

  function renderDrops() {
    const feed = $("studio-feed");
    const list = state.drops || [];
    if (list.length === 0) {
      const emptyMsg = state.filter === "unread"
        ? "All caught up — no unread AI Art Studio drops right now. Check All, or send a new idea above."
        : state.filter === "loved"
          ? "No loved drops yet."
          : "No AI Art Studio drops yet.";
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
    studioViewer = window.MultiImageViewer.create({
      items: buildStudioViewerItems,
      resolveUrl: apiUrl,
      onChange: handleViewerChange,
    });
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
    loadStudioConfig().then(() => {
      if (state.drops.length > 0) {
        if (studioViewer?.isOpen()) {
          state.viewerNeedsFeedSync = true;
          studioViewer.refresh();
        } else {
          renderDrops();
        }
      }
    });
    loadDrops();
  }

  init();
})();
