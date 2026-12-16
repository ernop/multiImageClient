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
    creations: [],
    ideas: [],
    unreadCount: 0,
    totalCount: 0,
    lovedCount: 0,
    pageIndexByCreation: new Map(),
    viewModeByCreation: new Map(), // "page" | "all"
    openNoteCreations: new Set(),
    openTraceIds: new Set(),
    openReplyCreations: new Set(),
    openRegenCreations: new Set(),
    regenDraftByCreation: new Map(), // creationId -> { generator, shape, prompt, defaultPrompt, sourcePageNum, sourceItemId, running, statusText, statusKind, error }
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
  const markingSeenCreations = new Set();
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

  function extractStructuredSources(creation) {
    const trace = creation?.planningTrace && typeof creation.planningTrace === "object" ? creation.planningTrace : {};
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
    return (Array.isArray(creation?.sparks) ? creation.sparks : [])
      .map((s) => String(s || "").trim())
      .filter(Boolean)
      .map((label) => ({ category: "", label, year: "" }));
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

  async function scrollToCreation(creationId) {
    let target = document.getElementById(`creation-${creationId}`);
    if (!target && state.filter !== "all") {
      state.filter = "all";
      await loadCreations();
      target = document.getElementById(`creation-${creationId}`);
    }
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  async function markCreationSeen(creation, { rerenderFeed = true } = {}) {
    if (!creation || creation.seenAtUtc || markingSeenCreations.has(creation.id)) return;
    markingSeenCreations.add(creation.id);
    try {
      const res = await apiPost(`api/admin/studio/creations/${encodeURIComponent(creation.id)}/seen`);
      if (!res) return;
      creation.seenAtUtc = res.seenAtUtc || new Date().toISOString();
      state.unreadCount = typeof res.unreadCount === "number" ? res.unreadCount : Math.max(0, state.unreadCount - 1);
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

  function isExplainerTake(page) {
    return /^(?:explainer|descriptor)\b/i.test(String(page?.title || "").trim());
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

  function findRenderJobForPage(creation, page, pageIdx) {
    const trace = creation?.planningTrace && typeof creation.planningTrace === "object" ? creation.planningTrace : {};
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
    if ((creation.pages?.length || 0) === 1 && okJobs.length === 1) return okJobs[0];
    return okJobs.find((j) => gen && j.generator === gen) || okJobs.find((j) => Number(j.pageNum) === Number(pageNum)) || null;
  }

  function describePageEndpoint(creation, page, pageIdx) {
    const rj = findRenderJobForPage(creation, page, pageIdx);
    const genKey = String(page?.generator || rj?.generator || (creation.imageModels?.length === 1 ? creation.imageModels[0] : "") || "").trim();
    const genDisplay = genKey
      ? formatGeneratorLabel(genKey)
      : (creation.imageModels?.length ? creation.imageModels.map(formatGeneratorLabel).join(", ") : "");
    const role = (isExplainerTake(page) || rj?.role === "explainer")
      ? "explainer edit"
      : (isRegeneratedTake(page) || rj?.role === "regen")
        ? "regenerated"
        : "primary";
    const detail = rj?.detail ? String(rj.detail).trim() : "";
    const jobId = String(
      rj?.jobId || (creation.kind === "comic" ? creation.localJobIds?.[pageIdx] : (pageIdx === 0 ? creation.localJobIds?.[0] : "")) || ""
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

  function ensureRegenDraft(creation, pageIdx = null, { forceReset = false } = {}) {
    if (!creation) return null;
    const pages = Array.isArray(creation.pages) ? creation.pages : [];
    const idx = pageIdx != null
      ? Math.max(0, Math.min(pageIdx, Math.max(0, pages.length - 1)))
      : (state.pageIndexByCreation.get(creation.id) || 0);
    const itemId = studioItemId(creation.id, idx);
    const existing = state.regenDraftByCreation.get(creation.id);
    if (existing && existing.running) {
      return existing;
    }
    if (existing && !forceReset && existing.sourceItemId === itemId) {
      return existing;
    }
    const activePage = pages[idx] || null;
    const trace = creation.planningTrace && typeof creation.planningTrace === "object" ? creation.planningTrace : {};
    const defaultGen = activePage?.generator && state.imageGenerators.some((g) => g.key === activePage.generator)
      ? activePage.generator
      : (state.imageGenerators[0]?.key || activePage?.generator || creation.imageModels?.[0] || "google3");
    const defaultPrompt = (activePage && !isExplainerTake(activePage) && activePage.prompt)
      ? activePage.prompt
      : (creation.sourcePrompt || activePage?.prompt || "");
    const defaultShape = trace.shape && state.shapes.some((s) => s.key === trace.shape)
      ? trace.shape
      : "auto";
    const sourcePageNum = creation.kind === "comic" && activePage ? (activePage.pageNum ?? (idx + 1)) : null;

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
    controls.append(modelWrap);

    const shapeWrap = el("label", "studio-regen-field");
    shapeWrap.append(el("span", null, "Shape"));
    const shapeSel = el("select", "studio-select");
    shapeSel.dataset.regenShape = creation.id;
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

    if (creation.kind === "comic" && draft.sourcePageNum) {
      controls.append(el("span", "studio-pill", `from page ${draft.sourcePageNum}`));
    }
    root.append(controls);

    if (available.length === 0) {
      const reloadRow = el("div", "studio-idea-actions");
      reloadRow.append(el("span", "studio-status-inline err", "Could not load available image models."));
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

  function countContextItems(ctx) {
    if (!ctx || typeof ctx !== "object") return 0;
    const arrayKeys = [
      "phoneIdeas", "creationReplies", "miicRecentSamples", "miicArchiveSamples",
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

  function appendPromptTransformationSection(container, creation, { page = null, pageIdx = 0, endpointInfo = null, id = "", openSet = state.openTraceIds, sectionKey = "" } = {}) {
    const trace = creation.planningTrace && typeof creation.planningTrace === "object" ? creation.planningTrace : {};
    const splitPlan = trace.splitPlan && typeof trace.splitPlan === "object" ? trace.splitPlan : null;
    const reviserRaw = creation.splitWriterModel || splitPlan?.model || "";
    const reviserFull = reviserRaw ? formatModelWithRaw(reviserRaw, trace.splitWriterLabel) : "";
    const activePage = page || creation.pages?.[pageIdx] || null;
    const pagePrompt = String(activePage?.prompt || "").trim();
    const sourcePrompt = String(creation.sourcePrompt || "").trim();
    const styleNote = String(trace.styleNote || "").trim();
    const explainerTake = creation.pages?.find(isExplainerTake) || null;
    const explainerText = explainerTake?.prompt || trace.explainerPrompt || "";

    let badge = "";
    if (page && isRegeneratedTake(page)) {
      badge = "regenerated";
    } else if (page && isExplainerTake(page)) {
      badge = "explainer edit";
    } else if (splitPlan?.imageCount) {
      badge = `split ${splitPlan.imageCount}p · ${splitPlan.suggestedShape || trace.shape || "auto"}`;
    } else if (creation.kind === "comic") {
      badge = `comic · ${creation.pages?.length || 0}p`;
    } else if (explainerText) {
      badge = `direct + explainer${trace.shape ? ` · ${trace.shape}` : ""}`;
    } else {
      badge = `direct${trace.shape ? ` · ${trace.shape}` : ""}`;
    }

    const sec = buildAccordion("Prompt transformation", badge, { id, openSet, sectionKey });
    const addStage = (head, desc, preText = "") => {
      const box = el("div", "studio-stage-step");
      box.append(el("div", "studio-stage-step-head", head));
      if (desc) box.append(el("div", "studio-stage-step-body", desc));
      if (preText) box.append(el("pre", "studio-prompt-pre", preText));
      sec.body.append(box);
    };

    const stylePrepended = Boolean(styleNote && pagePrompt && sourcePrompt &&
      pagePrompt.startsWith(styleNote) && pagePrompt.includes(sourcePrompt));
    const promptIdentical = Boolean(pagePrompt && sourcePrompt && pagePrompt === sourcePrompt);

    if (page && isExplainerTake(page)) {
      addStage("Explainer edit pass", "Image-to-image overlay edit applied over the primary artwork (edit prompt below).");
      if (sourcePrompt) addStage("Original scene prompt", "", sourcePrompt);
    } else if (page && isRegeneratedTake(page)) {
      const ep = endpointInfo?.label || formatGeneratorLabel(page.generator) || "image endpoint";
      addStage("Manual regeneration", `Remade via ${ep} with an edited prompt (shown below).`);
      if (sourcePrompt) addStage("Original ideation prompt", "", sourcePrompt);
    } else if (creation.kind === "comic" || splitPlan || trace.splitInstruction || reviserFull) {
      if (sourcePrompt) addStage("Source premise", "", sourcePrompt);
      if (styleNote) addStage("Style note", styleNote);
      const splitBits = [];
      if (reviserFull) splitBits.push(`Splitter: ${reviserFull}`);
      if (splitPlan?.imageCount) {
        splitBits.push(`${splitPlan.imageCount} page${splitPlan.imageCount === 1 ? "" : "s"} · shape ${splitPlan.suggestedShape || trace.shape || "auto"}`);
      }
      if (splitPlan?.reason) splitBits.push(splitPlan.reason);
      addStage("PromptSplit decision", splitBits.join("\n") || "Split into per-page prompts.", trace.splitInstruction || "");
    } else {
      const shapeBit = trace.shape ? ` (${trace.shape})` : "";
      const prependBit = stylePrepended ? "style note prepended to source prompt" : (promptIdentical ? "sent verbatim" : "no PromptSplit");
      addStage("Direct single render", `No PromptSplit ran${shapeBit} — ${prependBit}.`);
      if (styleNote) addStage(stylePrepended ? "Style note (prepended)" : "Style note", styleNote);
      if (sourcePrompt && !promptIdentical && !stylePrepended) {
        addStage("Original source prompt", "", sourcePrompt);
      }
    }

    if ((!page || !isExplainerTake(page)) && explainerText) {
      addStage("Follow-up Explainer edit prompt", "", explainerText);
    }
    container.append(sec.details);
  }

  function appendContentsSection(container, creation, { id = "", openSet = state.openTraceIds, sectionKey = "" } = {}) {
    const trace = creation.planningTrace && typeof creation.planningTrace === "object" ? creation.planningTrace : {};
    const ctx = trace.contextSummary && typeof trace.contextSummary === "object" ? trace.contextSummary : null;
    const familiesCount = Array.isArray(ctx?.sampledFamilies) ? ctx.sampledFamilies.length : 0;
    const ctxCount = countContextItems(ctx);
    const badgeBits = [];
    if (familiesCount) badgeBits.push(`${familiesCount} families`);
    if (ctxCount) badgeBits.push(`${ctxCount} sampled`);
    if (!badgeBits.length && ctx) {
      if (ctx.miicRecentCount) badgeBits.push(`${ctx.miicRecentCount} miic`);
      if (ctx.xBookmarksCount) badgeBits.push(`${ctx.xBookmarksCount} bmk`);
      if (ctx.chatsCount) badgeBits.push(`${ctx.chatsCount} chats`);
    }
    const sec = buildAccordion("What made up the contents", badgeBits.join(" · ") || "sources", { id, openSet, sectionKey });
    if (ctx) {
      appendAllContextGroups(sec.body, creation, ctx);
    }
    if (sec.body.childNodes.length === 0) {
      sec.body.append(el("div", null, "No sampled context recorded for this image creation."));
    }
    container.append(sec.details);
  }

  function appendSynthesisSection(container, creation, { endpointInfo = null, id = "", openSet = state.openTraceIds, sectionKey = "", omitMetaFields = false, includeCopyChain = false } = {}) {
    const trace = creation.planningTrace && typeof creation.planningTrace === "object" ? creation.planningTrace : {};
    const splitPlan = trace.splitPlan && typeof trace.splitPlan === "object" ? trace.splitPlan : null;
    const steps = Array.isArray(trace.ideationSteps) ? trace.ideationSteps : [];
    const badgeBits = [];
    if (trace.triggeredBy) badgeBits.push(trace.triggeredBy);
    if (trace.ideationClient) badgeBits.push(trace.ideationClient);
    if (steps.length > 0) badgeBits.push(`${steps.length} step${steps.length === 1 ? "" : "s"}`);
    if (!omitMetaFields && typeof creation.estimatedCostUsd === "number") {
      badgeBits.push(`$${creation.estimatedCostUsd.toFixed(3)}`);
    }
    const sec = buildAccordion("Synthesis & process", badgeBits.join(" · ") || "trace", { id, openSet, sectionKey });

    const kv = el("dl", "studio-kv");
    const addKv = (k, v) => {
      if (v === undefined || v === null || v === "") return;
      kv.append(el("dt", null, k), el("dd", null, String(v)));
    };
    addKv("Trigger", trace.triggeredBy || "");
    addKv("Engine", [trace.ideationClient, trace.authorProvider].filter(Boolean).join(" · "));
    if (!omitMetaFields) {
      addKv("Writer", formatModelWithRaw(creation.authorModel, trace.authorModelLabel));
      const rev = creation.splitWriterModel || splitPlan?.model || "";
      if (rev) addKv("Reviser", formatModelWithRaw(rev, trace.splitWriterLabel));
      if (typeof creation.estimatedCostUsd === "number") addKv("Total cost", `$${creation.estimatedCostUsd.toFixed(3)}`);
    }
    if (endpointInfo?.jobId) addKv("Job ID", endpointInfo.jobId);
    if (trace.ideationTokens && typeof trace.ideationTokens === "object") {
      const tok = trace.ideationTokens;
      const tokBits = [];
      if (typeof tok.input === "number") tokBits.push(`${tok.input.toLocaleString()} in`);
      if (typeof tok.output === "number") tokBits.push(`${tok.output.toLocaleString()} out`);
      if (typeof tok.costUsd === "number") tokBits.push(`$${tok.costUsd.toFixed(4)}`);
      addKv("Ideation", tokBits.join(" / "));
    }
    if (typeof trace.boldPush === "boolean") addKv("Bold push", trace.boldPush ? "yes" : "no");
    if (splitPlan?.suggestedShape || trace.shape) addKv("Shape", splitPlan?.suggestedShape || trace.shape);
    if (trace.ideationConversationId) addKv("Session", String(trace.ideationConversationId));
    if (kv.childNodes.length > 0) sec.body.append(kv);

    if (trace.planningNotes) {
      const box = el("div", "studio-stage-step");
      box.append(el("div", "studio-stage-step-head", "Planning reasoning"));
      box.append(el("div", "studio-stage-step-body", trace.planningNotes));
      sec.body.append(box);
    }

    if (steps.length > 0) {
      sec.body.append(el("strong", null, `Model thinking & research (${steps.length} step${steps.length === 1 ? "" : "s"})`));
      steps.forEach((step, idx) => {
        const card = el("div", "studio-trace-step");
        const header = el("div", "studio-creation-meta");
        header.append(el("strong", null, `Step ${step.stepIndex ?? idx}`));
        if (Array.isArray(step.toolCalls)) {
          for (const tc of step.toolCalls) {
            const label = tc.summary ? `${tc.name}: ${tc.summary}` : String(tc.name || "tool");
            header.append(el("span", "studio-tool-pill", label));
          }
        }
        card.append(header);
        if (step.thinking) card.append(el("pre", "studio-thinking-pre", step.thinking));
        sec.body.append(card);
      });
    }

    const renderJobs = Array.isArray(trace.renderJobs) ? trace.renderJobs : [];
    if (renderJobs.length > 0) {
      sec.body.append(el("strong", null, `Render jobs (${renderJobs.length})`));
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
    } else if (creation.localJobIds?.length) {
      sec.body.append(el("strong", null, "Job IDs"));
      const jobList = el("div", "studio-creation-meta");
      for (const jid of creation.localJobIds) jobList.append(el("span", "studio-pill", jid));
      sec.body.append(jobList);
    }

    if (includeCopyChain) {
      const copyRow = el("div", "studio-idea-actions");
      const copyChainBtn = el("button", "studio-btn", "Copy full chain");
      copyChainBtn.type = "button";
      const copyMsg = el("span", "studio-status-inline");
      copyChainBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(formatFullChainText(creation));
          copyMsg.className = "studio-status-inline ok";
          copyMsg.textContent = "Copied chain";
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
        return `${creationTitle} — ${formatTakeLabel(page, pageIdx)}`;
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
      const trace = creation.planningTrace && typeof creation.planningTrace === "object" ? creation.planningTrace : {};
      const statusBits = [creation.seenAtUtc ? "seen" : "unread"];
      if (creation.rating === "love") statusBits.push("loved");
      else if (creation.rating === "meh") statusBits.push("mehed");
      if (typeof creation.estimatedCostUsd === "number") {
        statusBits.push(`est. $${creation.estimatedCostUsd.toFixed(3)}`);
      }

      const writerFull = formatModelWithRaw(creation.authorModel, trace.authorModelLabel);
      const splitPlan = trace.splitPlan && typeof trace.splitPlan === "object" ? trace.splitPlan : null;
      const reviserRaw = creation.splitWriterModel || splitPlan?.model || "";
      const reviserFull = reviserRaw ? formatModelWithRaw(reviserRaw, trace.splitWriterLabel) : "";
      const structuredSources = extractStructuredSources(creation);
      const sourcesText = structuredSources.map(formatSourceBadge).filter(Boolean).join(" · ");
      const regenDraft = state.regenDraftByCreation.get(creation.id) || null;

      pages.forEach((page, pageIdx) => {
        if (!page || !page.imageUrl) return;
        const itemId = studioItemId(creation.id, pageIdx);
        const takeKindLabel = total > 1
          ? (multiTake
            ? (isExplainerTake(page) ? "Explainer" : isRegeneratedTake(page) ? "Regenerated" : `Take ${pageIdx + 1} of ${total}`)
            : `Page ${pageIdx + 1} of ${total}`)
          : creation.kind;
        const subtitle = [
          creation.styleLabel,
          takeKindLabel,
          creation.mode,
          formatRelTime(creation.createdAtUtc),
        ].filter(Boolean).join(" · ");

        const endpointInfo = describePageEndpoint(creation, page, pageIdx);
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
          {
            label: "Jump to card",
            title: "Close the viewer and scroll to this image creation in the feed",
            run: () => {
              studioViewer?.close();
              scrollToCreation(creation.id);
            },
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
          prompt: page.prompt || creation.sourcePrompt || "",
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
            const teaser = String(trace.teaser || "").trim();
            if (teaser) {
              slotEl.append(el("div", "studio-teaser", teaser));
            }
            if (creation.studioNote) {
              slotEl.append(renderNoteCallout(creation.studioNote));
            }
          },
          renderMidExtra: (slotEl) => {
            appendPromptTransformationSection(slotEl, creation, {
              page,
              pageIdx,
              endpointInfo,
              id: `${itemId}::transform`,
              openSet: state.viewerOpenSections,
              sectionKey: "transform",
            });
            appendContentsSection(slotEl, creation, {
              id: `${itemId}::contents`,
              openSet: state.viewerOpenSections,
              sectionKey: "contents",
            });
            appendSynthesisSection(slotEl, creation, {
              endpointInfo,
              id: `${itemId}::process`,
              openSet: state.viewerOpenSections,
              sectionKey: "process",
              omitMetaFields: true,
              includeCopyChain: true,
            });
            if (page.prompt || creation.sourcePrompt) {
              const promptHeading = isExplainerTake(page)
                ? "Explainer edit prompt"
                : isRegeneratedTake(page)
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
      state.viewerRegenItemId = null;
      state.viewerOpenSections.clear();
      if (state.viewerNeedsFeedSync) {
        state.viewerNeedsFeedSync = false;
        renderCreations();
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
    studioViewer.open(studioItemId(creation.id, clamped));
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

    const head = el("div", "studio-creation-head");
    const titleRow = el("div", "studio-creation-title-row");
    const titleEl = el("h2", "studio-creation-title", creation.title);
    titleRow.append(titleEl);
    if (isRejected) {
      titleRow.append(el("span", "studio-pill rejected", creation.status === "rejected" ? "rejected" : "failed"));
    } else if (!creation.seenAtUtc) {
      titleRow.append(el("span", "studio-pill unread", "new"));
    }

    const pages = Array.isArray(creation.pages) ? creation.pages : [];
    const pagesCount = pages.length;
    const multiTake = isSingleMultiTake(creation);
    const explainerCount = multiTake ? pages.filter(isExplainerTake).length : 0;
    const regenCount = pages.filter(isRegeneratedTake).length;
    const baseTakeCount = Math.max(0, pagesCount - explainerCount - (multiTake ? regenCount : 0));
    const trace = creation.planningTrace && typeof creation.planningTrace === "object" ? creation.planningTrace : {};
    const writerLabel = formatLlmLabel(creation.authorModel, trace.authorModelLabel);
    const reviserLabel = creation.splitWriterModel
      ? formatLlmLabel(creation.splitWriterModel, trace.splitWriterLabel)
      : "";
    const imageToolLabels = (creation.imageModels || []).map(formatGeneratorLabel).filter(Boolean);
    const sourceCats = summarizeSourceCategories(creation);

    const meta = el("div", "studio-creation-meta");
    let kindLabel;
    if (creation.kind === "comic") {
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
    if (creation.mode) meta.append(el("span", "studio-pill", creation.mode));
    if (creation.styleLabel) meta.append(el("span", "studio-pill", creation.styleLabel));
    if (writerLabel) meta.append(el("span", "studio-pill", `wrote: ${writerLabel}`));
    if (reviserLabel) meta.append(el("span", "studio-pill", `revised: ${reviserLabel}`));
    if (imageToolLabels.length > 0) {
      meta.append(el("span", "studio-pill", `img: ${imageToolLabels.join(", ")}`));
    }
    for (const srcCat of sourceCats.slice(0, 4)) {
      meta.append(el("span", "studio-pill source-tag", srcCat));
    }
    meta.append(el("span", null, formatRelTime(creation.createdAtUtc)));
    head.append(titleRow);
    const teaser = String(trace.teaser || "").trim();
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
        const label = formatTakeLabel(take, idx);
        const expClass = isExplainerTake(take) ? " is-explainer" : "";
        const tabBtn = el("button", `studio-btn studio-variant-tab${expClass}${viewMode !== "all" && idx === currentIdx ? " active" : ""}`, label);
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
          const dims = take.width && take.height ? ` · ${take.width}×${take.height}` : "";
          frame.append(el("div", "studio-page-caption", `${idx + 1}/${pagesCount} · ${formatTakeLabel(take, idx)}${dims}`));
          const img = el("img", "studio-media-img");
          img.src = apiUrl(take.imageUrl);
          img.alt = `${creation.title} — ${formatTakeLabel(take, idx)}`;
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
        img.src = apiUrl(currentTake.imageUrl);
        img.alt = `${creation.title} — ${formatTakeLabel(currentTake, currentIdx)}`;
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
        if (currentIdx + 1 < pagesCount) {
          const pre = new Image();
          pre.src = apiUrl(pages[currentIdx + 1].imageUrl);
        }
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
          frame.append(el("div", "studio-page-caption", `Page ${idx + 1}${p.title ? ` · ${p.title}` : ""}`));
          const img = el("img", "studio-media-img");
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

        if (currentIdx + 1 < pagesCount) {
          const pre = new Image();
          pre.src = apiUrl(creation.pages[currentIdx + 1].imageUrl);
        }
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
        const prefix = `creation-${creation.id}-`;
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
    const shape = String(draft.shape || "auto").trim() || "auto";
    if (!generator) {
      updateRegenDraft(creation.id, { error: "Choose an image model first.", statusText: "", statusKind: "" });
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
      pollRegenerate(creation.id, res.jobId, 0);
    } catch (err) {
      updateRegenDraft(creation.id, {
        running: false,
        error: err?.message || "Failed to start regeneration.",
        statusText: "",
        statusKind: "err",
      });
    }
  }

  function pollRegenerate(creationId, jobId, transientErrors) {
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
          const nextErrs = transientErrors + 1;
          if (nextErrs >= 10) {
            updateRegenDraft(creationId, {
              running: false,
              error: `Lost connection while checking generation (${parsed.error}). Refresh to check if it finished.`,
              statusText: "",
              statusKind: "err",
            });
            return;
          }
          updateRegenDraft(creationId, {
            statusText: `Reconnecting (${nextErrs}/10)...`,
            statusKind: "",
          });
          pollRegenerate(creationId, jobId, nextErrs);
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
          if (idx >= 0) {
            state.creations[idx] = data.creation;
          }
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
        // Still running
        pollRegenerate(creationId, jobId, 0);
      } catch {
        const nextErrs = transientErrors + 1;
        if (nextErrs >= 10) {
          updateRegenDraft(creationId, {
            running: false,
            error: "Network error while checking generation. Refresh to check if it finished.",
            statusText: "",
            statusKind: "err",
          });
          return;
        }
        updateRegenDraft(creationId, {
          statusText: `Reconnecting (${nextErrs}/10)...`,
          statusKind: "",
        });
        pollRegenerate(creationId, jobId, nextErrs);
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
    ta.maxLength = 4000;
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
          const rerunUrl = `./?studioCreation=${encodeURIComponent(rerunOpts.creationId)}&ctxGroup=${encodeURIComponent(rerunOpts.groupKey)}&ctxIndex=${idx}`;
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

  function appendAllContextGroups(parent, creation, ctx) {
    if (!ctx || typeof ctx !== "object") return;
    if (Array.isArray(ctx.sampledFamilies) && ctx.sampledFamilies.length) {
      const famRow = el("div", "studio-creation-meta");
      famRow.append(el("strong", null, "Sampled families:"));
      for (const fam of ctx.sampledFamilies) {
        famRow.append(el("span", "studio-pill", String(fam)));
      }
      parent.append(famRow);
    }
    if (ctx.gmailQuery) {
      const gRow = el("div", "studio-creation-meta");
      gRow.append(el("strong", null, "Live Gmail query:"), el("span", "studio-pill source-tag", String(ctx.gmailQuery)));
      parent.append(gRow);
    }
    appendContextGroup(parent, "Phone ideas / explicit seeds", ctx.phoneIdeas);
    appendContextGroup(parent, "Recent image creation replies", ctx.creationReplies);
    appendContextGroup(parent, "Recent MultiImageClient prompts", ctx.miicRecentSamples, { creationId: creation.id, groupKey: "miicRecentSamples" });
    appendContextGroup(parent, "Older prompt archive samples", ctx.miicArchiveSamples, { creationId: creation.id, groupKey: "miicArchiveSamples" });
    appendContextGroup(parent, "Favorited MultiImageClient prompts", ctx.miicFavorites, { creationId: creation.id, groupKey: "miicFavorites" });
    appendContextGroup(parent, "Recent MultiImageClient exchanges", ctx.miicExchanges, { creationId: creation.id, groupKey: "miicExchanges" });
    appendContextGroup(parent, "MultiImageClient goal loops", ctx.miicGoalLoops, { creationId: creation.id, groupKey: "miicGoalLoops" });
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

  function formatFullChainText(creation) {
    const trace = creation.planningTrace && typeof creation.planningTrace === "object" ? creation.planningTrace : {};
    const headerBits = [creation.kind, creation.mode, creation.styleLabel].filter(Boolean).join(" · ");
    const parts = [`${creation.title} (${headerBits})`];
    const writerLabel = formatLlmLabel(creation.authorModel, trace.authorModelLabel);
    const reviserLabel = creation.splitWriterModel
      ? formatLlmLabel(creation.splitWriterModel, trace.splitWriterLabel)
      : "";
    const imageTools = (creation.imageModels || []).map(formatGeneratorLabel).filter(Boolean);
    const metaBits = [
      writerLabel ? `written by: ${writerLabel}` : "",
      reviserLabel ? `revised / split by: ${reviserLabel}` : "",
      imageTools.length ? `image tool: ${imageTools.join(", ")}` : "",
      trace.triggeredBy ? `trigger: ${trace.triggeredBy}` : "",
      trace.ideationConversationId ? `session: ${trace.ideationConversationId}` : "",
    ].filter(Boolean);
    if (metaBits.length) parts.push(metaBits.join(" | "));
    if (trace.teaser) parts.push(`Teaser: ${trace.teaser}`);
    if (creation.studioNote) parts.push(`Artist note:\n${creation.studioNote}`);
    const structuredSources = extractStructuredSources(creation);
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
    if (creation.sourcePrompt) parts.push(`${creation.kind === "comic" ? "Source premise" : "Prompt"}:\n${creation.sourcePrompt}`);
    if (trace.splitInstruction) parts.push(`PromptSplit instruction:\n${trace.splitInstruction}`);
    if (trace.splitPlan?.reason) {
      const splitModelLabel = formatLlmLabel(trace.splitPlan.model || creation.splitWriterModel || "", trace.splitWriterLabel);
      parts.push(`PromptSplit reason (${splitModelLabel}):\n${trace.splitPlan.reason}`);
    }
    if (creation.pages?.length) {
      if (isSingleMultiTake(creation)) {
        const models = creation.pages.map((p, i) => formatTakeLabel(p, i)).join(", ");
        const mainTake = creation.pages.find((t) => !isExplainerTake(t) && !isRegeneratedTake(t)) || creation.pages[0];
        const explainerTake = creation.pages.find(isExplainerTake);
        parts.push(`Final image prompt (${creation.pages.length} takes: ${models}):\n${mainTake?.prompt || ""}`);
        if (explainerTake?.prompt || trace.explainerPrompt) {
          parts.push(`Explainer edit prompt:\n${explainerTake?.prompt || trace.explainerPrompt}`);
        }
      } else {
        const pageTexts = creation.pages.map((p, i) => `Page ${p.pageNum ?? i + 1}${p.title ? ` (${p.title})` : ""}:\n${p.prompt || ""}`);
        parts.push(`Final image prompts:\n${pageTexts.join("\n\n")}`);
      }
    }
    return parts.join("\n\n---\n\n");
  }

  function renderReasoningDrawer(creation) {
    const drawer = el("div", "studio-drawer");
    const trace = creation.planningTrace && typeof creation.planningTrace === "object" ? creation.planningTrace : {};

    if (creation.studioNote) {
      const noteCallout = renderNoteCallout(creation.studioNote);
      noteCallout.style.marginBottom = "10px";
      drawer.append(noteCallout);
    }
    const structuredSources = extractStructuredSources(creation);
    if (structuredSources.length) {
      const sparksRow = el("div", "studio-creation-meta");
      sparksRow.style.marginBottom = "10px";
      sparksRow.append(el("strong", null, "Sources:"));
      for (const s of structuredSources) {
        const pillClass = s.category ? "studio-pill source-tag" : "studio-pill";
        sparksRow.append(el("span", pillClass, formatSourceBadge(s)));
      }
      drawer.append(sparksRow);
    }

    appendPromptTransformationSection(drawer, creation, {
      id: `creation-${creation.id}-split`,
      openSet: state.openTraceIds,
    });
    if (trace.contextSummary && typeof trace.contextSummary === "object") {
      appendContentsSection(drawer, creation, {
        id: `creation-${creation.id}-context`,
        openSet: state.openTraceIds,
      });
    }
    appendSynthesisSection(drawer, creation, {
      id: `creation-${creation.id}-process`,
      openSet: state.openTraceIds,
      omitMetaFields: false,
      includeCopyChain: false,
    });

    const promptText = creation.sourcePrompt || creation.pages?.[0]?.prompt || "";
    const imageTools = (creation.imageModels || []).map(formatGeneratorLabel).filter(Boolean);
    const pagesCount = creation.pages?.length || 0;
    const renderSec = buildAccordion(
      creation.kind === "comic" ? `Final image prompts (${pagesCount} pages)` : "Final image prompt",
      imageTools.join(", ") || "",
      { id: `creation-${creation.id}-final-prompts`, openSet: state.openTraceIds }
    );
    const renderJobs = Array.isArray(trace.renderJobs) ? trace.renderJobs : [];
    if (creation.kind !== "comic" || pagesCount === 0) {
      const failedModels = renderJobs.filter((j) => j && j.ok === false);
      if (failedModels.length) {
        const failList = el("ul", "studio-context-list");
        for (const fm of failedModels) {
          failList.append(el("li", null, `${formatGeneratorLabel(fm.generator) || "model"} failed: ${fm.error || "no output"}`));
        }
        renderSec.body.append(el("strong", null, "Partial generator errors"), failList);
      }
      const mainTake = creation.pages?.find((t) => !isExplainerTake(t) && !isRegeneratedTake(t)) || creation.pages?.[0];
      const explainerTake = creation.pages?.find(isExplainerTake) || null;
      if (mainTake?.prompt || promptText) {
        renderSec.body.append(el("pre", "studio-prompt-pre", mainTake?.prompt || promptText));
      }
      const explainerText = explainerTake?.prompt || trace.explainerPrompt || "";
      if (explainerText) {
        renderSec.body.append(el("strong", null, "Explainer edit prompt"));
        renderSec.body.append(el("pre", "studio-prompt-pre", explainerText));
      }
    } else {
      creation.pages.forEach((p, idx) => {
        if (!p.prompt) return;
        const jobId = creation.localJobIds?.[idx];
        const sizeLabel = p.width && p.height ? `${p.width}×${p.height}` : "";
        const badge = [formatGeneratorLabel(p.generator), sizeLabel].filter(Boolean).join(" · ");
        const pageSec = buildAccordion(
          `Page ${p.pageNum ?? idx + 1}${p.title ? ` · ${p.title}` : ""}`,
          badge,
          { id: `creation-${creation.id}-prompt-p${p.pageNum ?? idx + 1}`, openSet: state.openTraceIds }
        );
        if (jobId) {
          const jMeta = el("div", "studio-creation-meta");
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
      const full = (creation.kind === "comic" && creation.pages?.length)
        ? creation.pages.map((p, i) => `Page ${i + 1}${p.title ? ` (${p.title})` : ""}:\n${p.prompt}`).join("\n\n")
        : (creation.pages?.[0]?.prompt || promptText);
      doCopy(full, "Copied prompt");
    });
    copyChainBtn.addEventListener("click", () => doCopy(formatFullChainText(creation), "Copied chain"));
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
      if (!creation.seenAtUtc) {
        creation.seenAtUtc = new Date().toISOString();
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
        renderCreations();
      }
    } catch (err) {
      showError(err.message);
    }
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
      return;
    }
    feed.replaceChildren(...list.map(renderCreationCard));
  }

  async function loadCreations() {
    clearError();
    const refreshBtn = $("studio-refresh");
    refreshBtn.disabled = true;
    try {
      const data = await apiGet(`api/admin/studio/creations?filter=${encodeURIComponent(state.filter)}&limit=30`);
      if (!data) return;
      state.creations = data.creations || [];
      state.ideas = data.ideas || [];
      state.unreadCount = data.unreadCount ?? 0;
      state.totalCount = data.totalCount ?? 0;
      state.lovedCount = data.lovedCount ?? 0;
      updateFilterLabels();
      renderIdeas();
      renderCreations();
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
        loadCreations();
      });
    }
    $("studio-refresh").addEventListener("click", loadCreations);
    $("studio-error-retry").addEventListener("click", loadCreations);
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
    loadCreations();
  }

  init();
})();
