// Stage-1 prompt pipeline bar (Direct / Rewrite / Split multi-page / Describe),
// intermediate Stage-1 results tray with per-model review & child-model
// selection, and feed split/rewrite/describe-viz round-trip controls.
// Loaded as a classic script after app.js; shares composer globals and helpers.

const Stage1TrayStorageKey = "mic_stage1_tray_v1";
const Stage1DefaultDescribeVisualizer = "gpt26-flare";
const Stage1DefaultDescribePriority = [
  "describe-openai",
  "describe-claude",
  "describe-gemini-neon",
  "describe-grok",
  "describe-ideogram",
];
const Stage1LayoutPalette = [
  { name: "red", hex: "#e53935" },
  { name: "blue", hex: "#1e88e5" },
  { name: "green", hex: "#43a047" },
  { name: "orange", hex: "#fb8c00" },
  { name: "purple", hex: "#8e24aa" },
  { name: "cyan", hex: "#00acc1" },
  { name: "yellow", hex: "#fdd835" },
  { name: "brown", hex: "#6d4c41" },
];

const promptSplitBtn = el("prompt-split");
const stage1Bar = el("stage1-bar");
const stage1Summary = el("stage1-summary");
const stage1Body = el("stage1-body");
const stage1WritersRow = el("stage1-writers-row");
const stage1WriterChips = el("stage1-writer-chips");
const stage1AddWriterBtn = el("stage1-add-writer");
const stage1MakeDefaultBtn = el("stage1-make-default");
const stage1DescribeFields = el("stage1-describe-fields");
const stage1DescribeImageNotice = el("stage1-describe-image-notice");
const stage1DescribeModelsDefaultBtn = el("stage1-describe-models-default");
const stage1DescribeModelsAllBtn = el("stage1-describe-models-all");
const stage1DescribeModelsNoneBtn = el("stage1-describe-models-none");
const stage1DescribeModelList = el("stage1-describe-model-list");
const stage1DescribeInstruction = el("stage1-describe-instruction");
const stage1DescribeDefaultBtn = el("stage1-describe-default");
const stage1DescribePresetSelect = el("stage1-describe-preset");
const stage1DescribePresetSaveBtn = el("stage1-describe-preset-save");
const stage1DescribePresetDeleteBtn = el("stage1-describe-preset-delete");
const stage1DescribePresetBar = el("stage1-describe-preset-bar");
const stage1DescribePresetName = el("stage1-describe-preset-name");
const stage1DescribePresetConfirmBtn = el("stage1-describe-preset-confirm");
const stage1DescribePresetCancelBtn = el("stage1-describe-preset-cancel");
const stage1DescribeContractText = el("stage1-describe-contract-text");
const stage1RewriteFields = el("stage1-rewrite-fields");
const stage1RewriteInstruction = el("stage1-rewrite-instruction");
const stage1RewriteClearBtn = el("stage1-rewrite-clear");
const stage1RewritePresetSelect = el("stage1-rewrite-preset");
const stage1RewritePresetSaveBtn = el("stage1-rewrite-preset-save");
const stage1RewritePresetDeleteBtn = el("stage1-rewrite-preset-delete");
const stage1RewritePresetBar = el("stage1-rewrite-preset-bar");
const stage1RewritePresetName = el("stage1-rewrite-preset-name");
const stage1RewritePresetConfirmBtn = el("stage1-rewrite-preset-confirm");
const stage1RewritePresetCancelBtn = el("stage1-rewrite-preset-cancel");
const stage1VisualDevSection = el("stage1-visual-dev-section");
const stage1VisualDirectNote = el("stage1-visual-direct-note");
const stage1VisualAutoRetro = el("stage1-visual-auto-retro");
const stage1RewriteVisualToggle = el("stage1-rewrite-visual-toggle");
const stage1RewriteVisualOptions = el("stage1-rewrite-visual-options");
const stage1RewriteVisualRounds = el("stage1-rewrite-visual-rounds");
const stage1RewriteVisualGenerator = el("stage1-rewrite-visual-generator");
const stage1RewriteVisualReviewers = el("stage1-rewrite-visual-reviewers");
const stage1RewriteVisualPrompt = el("stage1-rewrite-visual-prompt");
const stage1RewriteVisualPromptResetBtn = el("stage1-rewrite-visual-prompt-reset");
const stage1SplitFields = el("stage1-split-fields");
const stage1SplitInstructionLabel = el("stage1-split-instruction-label");
const stage1SplitInstruction = el("stage1-split-instruction");
const stage1SplitDefaultBtn = el("stage1-split-default");
const stage1SplitPresetSelect = el("stage1-split-preset");
const stage1SplitPresetSaveBtn = el("stage1-split-preset-save");
const stage1SplitPresetDeleteBtn = el("stage1-split-preset-delete");
const stage1SplitPresetBar = el("stage1-split-preset-bar");
const stage1SplitPresetName = el("stage1-split-preset-name");
const stage1SplitPresetConfirmBtn = el("stage1-split-preset-confirm");
const stage1SplitPresetCancelBtn = el("stage1-split-preset-cancel");
const stage1SplitStyle = el("stage1-split-style");
const stage1RunBtn = el("stage1-run");
const stage1RunDevelopOnlyBtn = el("stage1-run-develop-only");
const stage1DescribeLayoutLabel = el("stage1-describe-layout-label");
const stage1DescribeLayoutToggle = el("stage1-describe-layout-toggle");
const stage1DescribeSketchBtn = el("stage1-describe-sketch-btn");
const stage1DescribeSketchPill = el("stage1-describe-sketch-pill");
const stage1AutoRenderLabel = el("stage1-auto-render-label");
const stage1AutoRenderInput = el("stage1-auto-render");
const stage1RunNote = el("stage1-run-note");
const stage1Error = el("stage1-error");
const stage1ResultsSection = el("stage1-results");
const stage1ResultsCount = el("stage1-results-count");
const stage1ResultsCancelRunningBtn = el("stage1-results-cancel-running");
const stage1ResultsClearBtn = el("stage1-results-clear");
const stage1ResultsList = el("stage1-results-list");

let stage1Mode = "direct"; // "direct" | "rewrite" | "split" | "describe"
const stage1WritersByMode = {
  rewrite: [],
  split: [],
};
const stage1WritersCustomized = {
  rewrite: false,
  split: false,
};
let stage1SplitInputsHydrated = false;
let stage1SyncingSplitInputs = false;
let stage1DescribeInputsHydrated = false;
let stage1SyncingDescribeInputs = false;
let stage1DescribeExplicitEmpty = false;
let directModeImageSelection = null;
let stage1SuppressImageChangeSync = false;
let stage1PendingDescribeSketch = null;
let stage1CardSeq = 0;
const stage1Cards = [];
const splitGroupExchangeCache = new Map();
const stage1VisualReviewerSelection = new Set();
let stage1VisualReviewersInitialized = false;
let stage1VisualPromptCustomized = false;

function defaultRewriteVisualNaivePrompt() {
  return String(window.rewriteVisualConfig?.defaultNaiveViewerPrompt || "").trim()
    || "Look closely at this image. In plain, concrete terms, what do you see happening here, and what do you take away from it?";
}

function applyRewriteVisualConfig() {
  const cfg = window.rewriteVisualConfig || {};
  if (stage1RewriteVisualRounds && !stage1RewriteVisualRounds.dataset.userEdited) {
    stage1RewriteVisualRounds.value = String(cfg.defaultRounds || 2);
  }
  if (stage1RewriteVisualPrompt && !stage1VisualPromptCustomized) {
    stage1RewriteVisualPrompt.value = defaultRewriteVisualNaivePrompt();
  }
  if (stage1RewriteVisualGenerator) {
    const prev = stage1RewriteVisualGenerator.value;
    const availGens = (Array.isArray(generators) ? generators : [])
      .filter((g) => g && g.available && g.kind === "image" && !isDescribeGenKey(g.key));
    stage1RewriteVisualGenerator.replaceChildren();
    for (const g of availGens) {
      const opt = document.createElement("option");
      opt.value = g.key;
      opt.textContent = g.label || g.key;
      stage1RewriteVisualGenerator.appendChild(opt);
    }
    const preferred = [prev, cfg.defaultDraftGenerator, "gpt26-sunburst", "gpt26-flare"]
      .find((k) => k && availGens.some((g) => g.key === k));
    if (preferred) {
      stage1RewriteVisualGenerator.value = preferred;
    } else if (availGens.length > 0) {
      stage1RewriteVisualGenerator.value = availGens[0].key;
    }
  }
  if (stage1RewriteVisualReviewers) {
    const availModels = (Array.isArray(promptAssistantModels) ? promptAssistantModels : [])
      .filter((m) => m && m.available);
    if (!stage1VisualReviewersInitialized && availModels.length > 0) {
      stage1VisualReviewerSelection.clear();
      const primaryWriter = stage1WritersByMode.rewrite?.[0] || "";
      const others = availModels.filter((m) => m.key !== primaryWriter && m.model !== primaryWriter);
      const picks = (others.length > 0 ? others : availModels).slice(0, Math.min(2, availModels.length));
      for (const p of picks) stage1VisualReviewerSelection.add(p.key);
      stage1VisualReviewersInitialized = true;
    }
    stage1RewriteVisualReviewers.replaceChildren();
    for (const m of availModels) {
      const checked = stage1VisualReviewerSelection.has(m.key);
      const chip = document.createElement("label");
      chip.className = `stage1-visual-reviewer-chip${checked ? " is-checked" : ""}`;
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.value = m.key;
      cb.checked = checked;
      cb.addEventListener("change", () => {
        if (cb.checked) stage1VisualReviewerSelection.add(m.key);
        else stage1VisualReviewerSelection.delete(m.key);
        chip.classList.toggle("is-checked", cb.checked);
      });
      chip.append(cb, document.createTextNode(m.label || m.key));
      stage1RewriteVisualReviewers.appendChild(chip);
    }
  }
}

function isStage1VisualDevActive() {
  return (stage1Mode === "direct" || stage1Mode === "rewrite") && !!stage1RewriteVisualToggle?.checked;
}
window.isStage1VisualDevActive = isStage1VisualDevActive;

function syncStage1VisualDevChrome() {
  const showSection = stage1Mode === "direct" || stage1Mode === "rewrite";
  if (stage1VisualDevSection) {
    stage1VisualDevSection.hidden = !showSection;
  }
  const active = isStage1VisualDevActive();
  if (stage1RewriteVisualOptions) {
    stage1RewriteVisualOptions.hidden = !active;
  }
  if (stage1VisualDirectNote) {
    stage1VisualDirectNote.hidden = !(stage1Mode === "direct" && active);
  }
  const open = stage1Mode !== "direct" || active;
  if (stage1Body) {
    stage1Body.hidden = !open;
  }
  if (stage1WritersRow) {
    stage1WritersRow.hidden = stage1Mode === "describe";
  }
  if (active) {
    applyRewriteVisualConfig();
    renderStage1Writers();
  }
  if (promptBox) {
    promptBox.placeholder = stage1Mode === "split"
      ? "Prompt… (Ctrl+Enter to split)"
      : active
        ? "Prompt… (Ctrl+Enter to draft & render)"
        : stage1Mode === "rewrite"
          ? "Prompt… (Ctrl+Enter to rewrite)"
          : stage1Mode === "describe"
            ? "Prompt box unused in Describe mode — edit the describe instruction below (Ctrl+Enter to describe)"
            : "Prompt… (Ctrl+Enter to send)";
  }
  renderStage1ActionRow();
}

if (stage1RewriteVisualToggle) {
  stage1RewriteVisualToggle.addEventListener("change", () => {
    syncStage1VisualDevChrome();
  });
}
if (stage1VisualAutoRetro) {
  stage1VisualAutoRetro.addEventListener("change", () => {
    renderStage1ActionRow();
  });
}
if (stage1RewriteVisualRounds) {
  stage1RewriteVisualRounds.addEventListener("input", () => {
    stage1RewriteVisualRounds.dataset.userEdited = "1";
    renderStage1ActionRow();
  });
}
if (stage1RewriteVisualPrompt) {
  stage1RewriteVisualPrompt.addEventListener("input", () => {
    stage1VisualPromptCustomized = true;
  });
}
if (stage1RewriteVisualPromptResetBtn) {
  stage1RewriteVisualPromptResetBtn.addEventListener("click", () => {
    stage1VisualPromptCustomized = false;
    if (stage1RewriteVisualPrompt) stage1RewriteVisualPrompt.value = defaultRewriteVisualNaivePrompt();
  });
}

function stage1SplitForDiff(text) {
  const norm = String(text || "").replace(/\r\n/g, "\n").trim();
  if (!norm) return [];
  const lines = norm.split("\n");
  if (lines.length > 1) return lines;
  return norm.split(/(?<=[.!?])\s+/).filter(Boolean);
}

function stage1ComputeDiff(beforeText, afterText) {
  const a = stage1SplitForDiff(beforeText);
  const b = stage1SplitForDiff(afterText);
  const m = a.length;
  const n = b.length;
  if (m === 0 && n === 0) return [];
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

function openStage1DraftZoom(fullUrl, title) {
  const existing = document.querySelector(".stage1-draft-zoom-overlay");
  if (existing) existing.remove();
  const overlay = document.createElement("div");
  overlay.className = "stage1-draft-zoom-overlay";
  overlay.style.cssText = "position:fixed;inset:0;z-index:12000;background:rgba(15,18,22,0.88);display:flex;flex-direction:column;align-items:center;justify-content:center;padding:16px;gap:10px;";
  const img = document.createElement("img");
  img.src = fullUrl;
  img.alt = title || "Draft image";
  img.style.cssText = "max-width:94vw;max-height:82vh;object-fit:contain;border-radius:6px;background:#111;";
  const bar = document.createElement("div");
  bar.style.cssText = "display:flex;align-items:center;gap:10px;color:#fff;font-size:13px;";
  const lbl = document.createElement("span");
  lbl.textContent = title || "Draft image";
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.textContent = "Close";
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
  overlay.addEventListener("click", (ev) => { if (ev.target === overlay) close(); });
  document.addEventListener("keydown", onKey, true);
  bar.append(lbl, closeBtn);
  overlay.append(img, bar);
  document.body.appendChild(overlay);
}

const visualRewriteRecordCache = new Map();

function fetchVisualRewriteRecord(exchangeId, jobId = "") {
  const cleanId = String(exchangeId || "").trim();
  if (!cleanId) return Promise.resolve(null);
  const existing = visualRewriteRecordCache.get(cleanId);
  if (existing) return existing;
  const qs = jobId ? `?jobId=${encodeURIComponent(jobId)}` : "";
  const promise = fetch(apiUrl(`api/prompt/rewrite-visual/${encodeURIComponent(cleanId)}${qs}`))
    .then(async (resp) => {
      if (!resp.ok) return null;
      const parsed = await readApiResponse(resp);
      if (!parsed.ok || !parsed.data || typeof parsed.data !== "object") return null;
      if (parsed.data.status === "pending") {
        visualRewriteRecordCache.delete(cleanId);
      }
      return parsed.data;
    })
    .catch(() => {
      visualRewriteRecordCache.delete(cleanId);
      return null;
    });
  visualRewriteRecordCache.set(cleanId, promise);
  return promise;
}
window.fetchVisualRewriteRecord = fetchVisualRewriteRecord;

async function fetchJobRetrospective(jobId) {
  const cleanId = String(jobId || "").trim();
  if (!cleanId) return null;
  try {
    const resp = await fetch(apiUrl(`api/jobs/${encodeURIComponent(cleanId)}/retrospective`));
    if (!resp.ok) return null;
    const parsed = await readApiResponse(resp);
    return parsed.ok && parsed.data && typeof parsed.data === "object" ? parsed.data : null;
  } catch {
    return null;
  }
}
window.fetchJobRetrospective = fetchJobRetrospective;

async function triggerJobRetrospective(jobId, { force = false } = {}) {
  const cleanId = String(jobId || "").trim();
  if (!cleanId) throw new Error("Missing job id.");
  const qs = force ? "?force=1" : "";
  const resp = await fetch(apiUrl(`api/jobs/${encodeURIComponent(cleanId)}/retrospective${qs}`), {
    method: "POST",
  });
  if (resp.status === 401) { location.reload(); return null; }
  const parsed = await readApiResponse(resp);
  if (!parsed.ok) {
    throw new Error(parsed.error || `HTTP ${parsed.status}`);
  }
  return parsed.data;
}
window.triggerJobRetrospective = triggerJobRetrospective;

async function loadAlternativePromptIntoCompose(jobId, promptText, { openVisualDev = false } = {}) {
  const text = String(promptText || "").trim();
  if (!text) return;
  try {
    if (jobId && typeof fetchPrimaryJobInputBlobs === "function") {
      const blobs = await fetchPrimaryJobInputBlobs(jobId);
      if (blobs.length > 0 && typeof setImagesFromBlobs === "function") {
        setImagesFromBlobs(blobs);
      } else if (typeof clearImage === "function") {
        clearImage();
      }
    }
  } catch {}
  if (typeof MultiImageTextEntry !== "undefined" && MultiImageTextEntry.replace) {
    MultiImageTextEntry.replace(promptBox, text);
  } else if (promptBox) {
    promptBox.value = text;
  }
  if (typeof clearPromptAdviceLink === "function") clearPromptAdviceLink();
  if (typeof mcpheeCtl !== "undefined" && mcpheeCtl) mcpheeCtl.refresh();
  if (typeof refreshMcpheePanelIfOpen === "function") refreshMcpheePanelIfOpen();
  if (openVisualDev && stage1RewriteVisualToggle) {
    setStage1Mode("direct");
    stage1RewriteVisualToggle.checked = true;
    syncStage1VisualDevChrome();
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
  promptBox?.focus({ preventScroll: true });
}
window.loadAlternativePromptIntoCompose = loadAlternativePromptIntoCompose;

function buildVisualDraftWipElement({
  rounds = [],
  converged = false,
  selectedRound = 0,
  communicationOutcome = "",
  stopReason = "",
  suggestedUntestedPrompt = "",
  totalCostUsd = 0,
  inputCount = 0,
  draftGeneratorLabel = "",
  statusText = "",
  onUseUntestedPrompt = null,
} = {}) {
  if (!Array.isArray(rounds) || rounds.length === 0) return null;
  const wrap = document.createElement("div");
  wrap.className = "stage1-visual-rounds";

  const lastPref = rounds[rounds.length - 1]?.preferredRound || rounds.length;
  const effectiveSelected = Number(selectedRound) > 0
    ? Number(selectedRound)
    : Number(lastPref) || rounds.length;

  const gallery = document.createElement("div");
  gallery.className = "stage1-visual-gallery";
  for (const r of rounds) {
    if (!r.draftImageUrl) continue;
    const isSelected = rounds.length > 0 && Number(r.round) === effectiveSelected;
    const dCard = document.createElement("div");
    dCard.className = `stage1-visual-draft-card${isSelected ? " is-selected" : ""}`;
    const dHead = document.createElement("div");
    dHead.className = "stage1-visual-draft-head";
    const dTitle = document.createElement("span");
    const wc = Number(r.promptWordsBefore) > 0 ? ` · ${r.promptWordsBefore}w` : "";
    dTitle.textContent = `R${r.round}${wc}`;
    const dBadges = document.createElement("span");
    dBadges.className = "stage1-visual-draft-badges";
    if (isSelected) {
      const sel = document.createElement("span");
      sel.className = "stage1-visual-badge-selected";
      sel.textContent = "★ Selected";
      sel.title = "Tested draft prompt chosen for the final render";
      dBadges.appendChild(sel);
    }
    const dStatus = document.createElement("span");
    const outcome = String(r.communicationOutcome || "").toLowerCase();
    dStatus.className = (r.converged || outcome === "strong" || outcome === "substantial")
      ? "stage1-visual-badge-ok"
      : "stage1-visual-badge-iter";
    dStatus.textContent = outcome
      ? outcome
      : (r.converged ? "Got it" : "Revised");
    dBadges.appendChild(dStatus);
    dHead.append(dTitle, dBadges);
    const img = document.createElement("img");
    img.className = "stage1-visual-draft-img";
    img.src = apiUrl(r.draftThumbUrl || r.draftImageUrl);
    img.alt = `Draft round ${r.round}`;
    img.loading = "lazy";
    img.addEventListener("click", () =>
      openStage1DraftZoom(
        apiUrl(r.draftImageUrl),
        `Round ${r.round} draft (${r.draftGeneratorLabel || r.draftGenerator || draftGeneratorLabel || ""})`));
    dCard.append(dHead, img);
    gallery.appendChild(dCard);
  }
  if (gallery.childNodes.length > 0) wrap.appendChild(gallery);

  const wordCounts = rounds
    .map((r) => ({ round: r.round, words: Number(r.promptWordsBefore) || 0 }))
    .filter((w) => w.words > 0);

  const details = document.createElement("details");
  details.className = "stage1-visual-details";
  const summary = document.createElement("summary");
  summary.className = "stage1-visual-details-summary";
  const summaryParts = [
    `${rounds.length} round${rounds.length === 1 ? "" : "s"}`,
    `selected R${effectiveSelected}`,
  ];
  if (communicationOutcome) {
    summaryParts.push(communicationOutcome);
  } else {
    summaryParts.push(converged ? "converged" : (statusText || "completed"));
  }
  if (wordCounts.length >= 2) {
    summaryParts.push(wordCounts.map((w) => `R${w.round} ${w.words}w`).join(" → "));
  } else if (wordCounts.length === 1) {
    summaryParts.push(`${wordCounts[0].words}w`);
  }
  if (inputCount > 0) {
    summaryParts.push(`${inputCount} input image${inputCount === 1 ? "" : "s"}`);
  }
  const summaryMain = document.createElement("span");
  summaryMain.textContent = `WIP blind reviews & prompt diffs (${summaryParts.join(" · ")})`;
  summary.appendChild(summaryMain);
  if (Number.isFinite(Number(totalCostUsd)) && Number(totalCostUsd) > 0) {
    const costSpan = document.createElement("span");
    costSpan.className = "job-cost stage1-visual-cost";
    costSpan.textContent = `~$${Number(totalCostUsd).toFixed(2)}`;
    summary.appendChild(costSpan);
  }
  details.appendChild(summary);

  const roundsBody = document.createElement("div");
  roundsBody.className = "stage1-visual-details-body";
  for (const r of rounds) {
    const rDetails = document.createElement("details");
    rDetails.className = "stage1-visual-round-box";

    const rSummary = document.createElement("summary");
    rSummary.className = "stage1-visual-round-head";
    const rTitle = document.createElement("span");
    const readerCount = Array.isArray(r.naiveReadings) ? r.naiveReadings.length : 0;
    const hasDiff = !!(r.promptBefore && r.promptAfter && r.promptBefore.trim() !== r.promptAfter.trim());
    const wcText = Number(r.promptWordsBefore) > 0 ? ` · ${r.promptWordsBefore}w` : "";
    const revText = r.revisionType && r.revisionType !== "keep_best" ? ` · ${r.revisionType.replace(/_/g, " ")}` : "";
    const selTag = Number(r.round) === effectiveSelected ? " ★" : "";
    rTitle.textContent = `Round ${r.round}${selTag} · ${r.draftGeneratorLabel || r.draftGenerator || "draft"}${r.draftSize ? ` (${r.draftSize})` : ""}${wcText} · ${readerCount} blind read${readerCount === 1 ? "" : "s"}${revText}${hasDiff ? " · diff" : ""}`;
    const rBadge = document.createElement("span");
    const rOut = String(r.communicationOutcome || "").toLowerCase();
    rBadge.className = (r.converged || rOut === "strong" || rOut === "substantial")
      ? "stage1-visual-badge-ok"
      : "stage1-visual-badge-iter";
    rBadge.textContent = rOut || (r.converged ? "Goal met" : "Iterated");
    rSummary.append(rTitle, rBadge);
    rDetails.appendChild(rSummary);

    const rInner = document.createElement("div");
    rInner.className = "stage1-visual-round-inner";
    for (const nr of r.naiveReadings || []) {
      const nv = document.createElement("div");
      nv.className = "stage1-visual-text-block";
      const strong = document.createElement("strong");
      strong.textContent = `Naive viewer (${nr.reviewerLabel || nr.reviewerModel}): `;
      nv.append(strong, document.createTextNode(nr.takeaway || ""));
      rInner.appendChild(nv);
    }

    if (Array.isArray(r.beatAssessments) && r.beatAssessments.length > 0) {
      const beatsWrap = document.createElement("div");
      beatsWrap.className = "stage1-visual-beats";
      for (const b of r.beatAssessments) {
        const chip = document.createElement("span");
        chip.className = `stage1-visual-beat-chip is-${String(b.status || "partial").toLowerCase()}`;
        chip.textContent = `${b.beat}: ${b.status}`;
        if (b.evidence) chip.title = b.evidence;
        beatsWrap.appendChild(chip);
      }
      rInner.appendChild(beatsWrap);
    }

    if (r.comparison) {
      const cmp = document.createElement("div");
      cmp.className = "stage1-visual-text-block";
      const strong = document.createElement("strong");
      strong.textContent = "Comparison: ";
      cmp.append(strong, document.createTextNode(r.comparison));
      rInner.appendChild(cmp);
    }
    if (r.landed) {
      const landedEl = document.createElement("div");
      landedEl.className = "stage1-visual-text-block";
      const strong = document.createElement("strong");
      strong.textContent = "Landed: ";
      landedEl.append(strong, document.createTextNode(r.landed));
      rInner.appendChild(landedEl);
    }
    if (r.gaps && r.gaps.toLowerCase() !== "none") {
      const gapsEl = document.createElement("div");
      gapsEl.className = "stage1-visual-text-block";
      const strong = document.createElement("strong");
      strong.textContent = "Gaps: ";
      gapsEl.append(strong, document.createTextNode(r.gaps));
      rInner.appendChild(gapsEl);
    }
    if (r.hypothesis) {
      const hypEl = document.createElement("div");
      hypEl.className = "stage1-visual-text-block";
      const strong = document.createElement("strong");
      strong.textContent = `Revision plan (${(r.revisionType || "revise").replace(/_/g, " ")}): `;
      hypEl.append(strong, document.createTextNode(r.hypothesis));
      rInner.appendChild(hypEl);
    }

    if (hasDiff) {
      const diffLines = stage1ComputeDiff(r.promptBefore, r.promptAfter);
      if (diffLines.length > 0) {
        const diffEl = document.createElement("div");
        diffEl.className = "stage1-visual-diff";
        for (const ln of diffLines) {
          const span = document.createElement("span");
          span.className = `stage1-visual-diff-line is-${ln.kind}`;
          const pfx = ln.kind === "add" ? "+ " : (ln.kind === "del" ? "- " : "  ");
          span.textContent = pfx + ln.text;
          diffEl.appendChild(span);
        }
        rInner.appendChild(diffEl);
      }
    }
    rDetails.appendChild(rInner);
    roundsBody.appendChild(rDetails);
  }
  details.appendChild(roundsBody);
  wrap.appendChild(details);

  const untested = String(suggestedUntestedPrompt || "").trim();
  if (untested) {
    const uDetails = document.createElement("details");
    uDetails.className = "stage1-visual-untested";
    const uSum = document.createElement("summary");
    uSum.textContent = "Untested next-round suggestion (not used for final render — kept best tested round)";
    const uBody = document.createElement("div");
    uBody.className = "stage1-visual-untested-body";
    const uPre = document.createElement("pre");
    uPre.textContent = untested;
    uBody.appendChild(uPre);
    if (typeof onUseUntestedPrompt === "function") {
      const useBtn = document.createElement("button");
      useBtn.type = "button";
      useBtn.textContent = "Use untested suggestion";
      useBtn.addEventListener("click", () => onUseUntestedPrompt(untested));
      uBody.appendChild(useBtn);
    }
    uDetails.append(uSum, uBody);
    wrap.appendChild(uDetails);
  }

  return wrap;
}
window.buildVisualDraftWipElement = buildVisualDraftWipElement;

function buildStage1VisualTestSection(cardState) {
  return buildVisualDraftWipElement({
    rounds: Array.isArray(cardState.visualRounds) ? cardState.visualRounds : [],
    converged: !!cardState.visualConverged,
    selectedRound: cardState.visualSelectedRound || 0,
    communicationOutcome: cardState.visualCommunicationOutcome || "",
    stopReason: cardState.visualStopReason || "",
    suggestedUntestedPrompt: cardState.visualSuggestedUntestedPrompt || "",
    totalCostUsd: cardState.visualTotalCostUsd || 0,
    inputCount: Array.isArray(cardState.images) ? cardState.images.length : 0,
    draftGeneratorLabel: cardState.visualConfig?.draftGenerator || "",
    statusText: cardState.status === "running" ? "in progress" : "completed",
    onUseUntestedPrompt: (text) => {
      cardState.rewriteText = text;
      if (cardState.el?.isConnected) paintStage1Card(cardState);
    },
  });
}

function sanitizeLayoutMeaning(raw) {
  const cleaned = String(raw || "").replace(/[\u0000-\u001f]/g, "").trim();
  return cleaned.length > 80 ? cleaned.slice(0, 80).trimEnd() : cleaned;
}

function buildLayoutLegendFallbackFromRegions(regions, summary = "") {
  const parts = [];
  for (let i = 0; i < (regions || []).length && i < Stage1LayoutPalette.length; i++) {
    const label = sanitizeLayoutMeaning(regions[i]?.label);
    if (label) parts.push(`${Stage1LayoutPalette[i].name} = ${label}`);
  }
  const colorSentence = parts.length > 0 ? ` In the sketch: ${parts.join("; ")}.` : "";
  const summarySentence = String(summary || "").trim() ? ` Spatial summary: ${String(summary).trim()}` : "";
  return "Composition sketch legend: one attached image is a spatial map for the final image. Place each named subject where"
    + " its mapped color, outline, scribble, or group of strokes appears, using roughly that share"
    + " of the frame. Interpret sparse lines and repeated strokes as the approximate extent of one"
    + " mapped region. The sketch colors identify subjects; choose the final palette, materials,"
    + " lighting, and rendering style from the rest of this prompt and from each subject's natural"
    + " appearance. White or unmarked areas are flexible background and negative space that may be"
    + " used as needed to make the complete composition."
    + colorSentence
    + summarySentence
    + " Create a complete new image from this map and use the legend words as instructions.";
}

function buildSketchStateFromLayoutMap(layoutMap) {
  const regions = Array.isArray(layoutMap?.regions) ? layoutMap.regions : [];
  const meanings = Stage1LayoutPalette.map((_, i) => sanitizeLayoutMeaning(regions[i]?.label || ""));
  const w = Number(layoutMap?.sourceWidth) || 0;
  const h = Number(layoutMap?.sourceHeight) || 0;
  const aspect = w > 0 && h > 0 && typeof sketchNearestPublishedAspect === "function"
    ? sketchNearestPublishedAspect(w, h)
    : "square";
  return {
    version: 2,
    aspect,
    palette: Stage1LayoutPalette.map((p) => ({ name: p.name, hex: p.hex })),
    meanings,
  };
}

function applyComposerImageSelection(keys) {
  const wanted = new Set(Array.isArray(keys) ? keys : []);
  stage1SuppressImageChangeSync = true;
  try {
    for (const cb of gensRow.querySelectorAll("input")) {
      const next = cb.dataset.available === "true" && wanted.has(cb.value);
      cb.checked = next;
      cb.closest(".gen-toggle")?.classList.toggle("checked", next);
    }
    updateGeneratorCompatibility();
  } finally {
    stage1SuppressImageChangeSync = false;
  }
}

function savedDescribeVisualizersList() {
  return Array.isArray(promptSplitSettings.describeVisualizers)
    ? promptSplitSettings.describeVisualizers
    : [Stage1DefaultDescribeVisualizer];
}

window.onComposerImageSelectionChanged = function onComposerImageSelectionChanged() {
  if (stage1SuppressImageChangeSync || stage1Mode !== "describe") return;
  promptSplitSettings.describeVisualizers = [...gensRow.querySelectorAll("input:checked")].map((cb) => cb.value);
  try {
    persistPersonalConfigurationSnapshot();
  } catch {}
  renderStage1ActionRow();
};

window.resetDescribeVisualizerDefaults = function resetDescribeVisualizerDefaults() {
  promptSplitSettings.describeVisualizers = [Stage1DefaultDescribeVisualizer];
  try {
    persistPersonalConfigurationSnapshot();
  } catch {}
  if (stage1Mode === "describe") {
    applyComposerImageSelection([Stage1DefaultDescribeVisualizer]);
  }
  renderStage1ActionRow();
};

function renderPendingDescribeSketchPill() {
  if (!stage1DescribeSketchPill || !stage1DescribeSketchBtn) return;
  const inDescribe = stage1Mode === "describe";
  stage1DescribeSketchBtn.hidden = !inDescribe;
  if (!inDescribe || !stage1PendingDescribeSketch) {
    stage1DescribeSketchPill.hidden = true;
    stage1DescribeSketchPill.replaceChildren();
    stage1DescribeSketchBtn.textContent = "Sketch layout";
    return;
  }
  stage1DescribeSketchBtn.textContent = "Edit sketch layout";
  stage1DescribeSketchPill.hidden = false;
  stage1DescribeSketchPill.replaceChildren();
  const img = document.createElement("img");
  img.src = stage1PendingDescribeSketch.previewUrl;
  img.alt = "Custom layout sketch";
  const label = document.createElement("span");
  label.textContent = "custom sketch ready";
  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "stage1-describe-sketch-clear";
  clearBtn.textContent = "×";
  clearBtn.title = "Remove custom layout sketch";
  clearBtn.setAttribute("aria-label", "Remove custom layout sketch");
  clearBtn.addEventListener("click", () => setPendingDescribeSketch(null));
  stage1DescribeSketchPill.append(img, label, clearBtn);
}

function setPendingDescribeSketch(next) {
  if (stage1PendingDescribeSketch?.previewUrl) {
    URL.revokeObjectURL(stage1PendingDescribeSketch.previewUrl);
  }
  if (!next || !next.file) {
    stage1PendingDescribeSketch = null;
  } else {
    stage1PendingDescribeSketch = {
      file: next.file,
      state: next.state,
      legendParagraph: next.legendParagraph || "",
      previewUrl: URL.createObjectURL(next.file),
    };
  }
  renderPendingDescribeSketchPill();
  renderStage1ActionRow();
}

function clonePendingDescribeSketchForCard() {
  if (!stage1PendingDescribeSketch?.file) return null;
  return {
    file: stage1PendingDescribeSketch.file,
    state: stage1PendingDescribeSketch.state,
    legendParagraph: stage1PendingDescribeSketch.legendParagraph,
    previewUrl: URL.createObjectURL(stage1PendingDescribeSketch.file),
  };
}

function formatSplitPagesCopyBlock(pages) {
  return pages
    .map((page, idx) => {
      const num = Number.isFinite(page.index) && page.index > 0 ? page.index : idx + 1;
      const title = (page.title || "").trim();
      const header = title ? `Page ${num} (${title}):` : `Page ${num}:`;
      return `${header}\n${page.prompt || ""}`;
    })
    .join("\n\n");
}

function promptSplitErrorNodes(error) {
  const nodes = [error instanceof Error ? error.message : String(error)];
  if (error?.providerHint) {
    nodes.push(` ${error.providerHint} `);
    if (error.providerHintUrl) {
      try {
        const a = document.createElement("a");
        a.href = error.providerHintUrl;
        a.target = "_blank";
        a.rel = "noopener";
        a.textContent = new URL(error.providerHintUrl).hostname.replace(/^www\./, "");
        nodes.push(a);
      } catch {
        // Ignore malformed URLs from untrusted error text.
      }
    }
  }
  return nodes;
}

function stage1SlotForMode(mode) {
  return mode === "split" ? "split" : "advice";
}

function stage1DefaultModelEntry(mode) {
  const slot = stage1SlotForMode(mode);
  if (promptAssistantModels.length) {
    return resolvePromptAssistantModel(slot);
  }
  if (mode === "split" && promptSplitConfig) {
    return {
      key: promptSplitConfig.key || promptSplitConfig.model || "",
      model: promptSplitConfig.model || "",
      label: promptSplitConfig.label || "Gemini 4 Neon",
      available: !!promptSplitConfig.available,
      availabilityProblem: promptSplitConfig.availabilityProblem || null,
    };
  }
  return {
    key: claudeAdvice.key || claudeAdvice.model || "",
    model: claudeAdvice.model || "",
    label: claudeAdvice.label || "Gemini 4 Neon",
    available: !!claudeAdvice.available,
    availabilityProblem: claudeAdvice.availabilityProblem || null,
  };
}

function stage1AllWriterOptions(mode) {
  if (promptAssistantModels.length) {
    return promptAssistantModels;
  }
  const fallback = stage1DefaultModelEntry(mode);
  return fallback.key ? [fallback] : [];
}

function stage1AvailableWriterOptions(mode) {
  return stage1AllWriterOptions(mode).filter((entry) => entry.available);
}

function stage1FindWriter(mode, key) {
  const all = stage1AllWriterOptions(mode);
  return all.find((entry) => entry.key === key || entry.model === key) || null;
}

function ensureStage1WritersForMode(mode) {
  if (mode !== "rewrite" && mode !== "split") return [];
  const all = stage1AllWriterOptions(mode);
  const available = all.filter((entry) => entry.available);
  let list = stage1WritersByMode[mode].filter((key) => {
    const found = stage1FindWriter(mode, key);
    return found && found.available;
  });
  // Preserve order while removing duplicates (all available models may run in parallel).
  list = [...new Set(list)];
  if (!list.length) {
    const def = stage1DefaultModelEntry(mode);
    if (def.key && def.available) {
      list = [def.key];
    } else if (available.length) {
      list = [available[0].key];
    } else if (def.key) {
      list = [def.key];
    }
  }
  stage1WritersByMode[mode] = list;
  return list;
}

function stage1BuiltinPresetsFor(mode) {
  if (mode === "split") {
    if (Array.isArray(promptSplitConfig?.presets) && promptSplitConfig.presets.length) {
      return promptSplitConfig.presets;
    }
    const def = promptSplitConfig?.defaultInstruction || "";
    return def ? [{ id: "default", name: "Faithful split (default)", text: def }] : [];
  }
  if (mode === "describe") {
    if (Array.isArray(describeConfig?.presets) && describeConfig.presets.length) {
      return describeConfig.presets;
    }
    const def = describeConfig?.defaultInstruction || "";
    return def ? [{ id: "default", name: "Standard detailed description (default)", text: def }] : [];
  }
  if (Array.isArray(claudeAdvice?.rewritePresets) && claudeAdvice.rewritePresets.length) {
    return claudeAdvice.rewritePresets;
  }
  return [{ id: "default", name: "Standard flesh-out (default)", text: "" }];
}

function stage1PersonalPresetKey(mode) {
  if (mode === "split") return "splitPresets";
  if (mode === "describe") return "describePresets";
  return "rewritePresets";
}

function stage1PersonalPresetsFor(mode) {
  const key = stage1PersonalPresetKey(mode);
  if (!Array.isArray(promptSplitSettings[key])) promptSplitSettings[key] = [];
  return promptSplitSettings[key];
}

function stage1PresetDom(mode) {
  if (mode === "split") {
    return {
      textarea: stage1SplitInstruction,
      select: stage1SplitPresetSelect,
      saveBtn: stage1SplitPresetSaveBtn,
      deleteBtn: stage1SplitPresetDeleteBtn,
      bar: stage1SplitPresetBar,
      nameInput: stage1SplitPresetName,
      confirmBtn: stage1SplitPresetConfirmBtn,
      cancelBtn: stage1SplitPresetCancelBtn,
    };
  }
  if (mode === "describe") {
    return {
      textarea: stage1DescribeInstruction,
      select: stage1DescribePresetSelect,
      saveBtn: stage1DescribePresetSaveBtn,
      deleteBtn: stage1DescribePresetDeleteBtn,
      bar: stage1DescribePresetBar,
      nameInput: stage1DescribePresetName,
      confirmBtn: stage1DescribePresetConfirmBtn,
      cancelBtn: stage1DescribePresetCancelBtn,
    };
  }
  return {
    textarea: stage1RewriteInstruction,
    select: stage1RewritePresetSelect,
    saveBtn: stage1RewritePresetSaveBtn,
    deleteBtn: stage1RewritePresetDeleteBtn,
    bar: stage1RewritePresetBar,
    nameInput: stage1RewritePresetName,
    confirmBtn: stage1RewritePresetConfirmBtn,
    cancelBtn: stage1RewritePresetCancelBtn,
  };
}

function renderStage1PresetSelector(mode) {
  const dom = stage1PresetDom(mode);
  if (!dom.select || !dom.textarea) return;
  const builtins = stage1BuiltinPresetsFor(mode);
  const personal = stage1PersonalPresetsFor(mode);
  const currentText = dom.textarea.value;

  dom.select.replaceChildren();

  let matchedValue = "__custom__";
  const builtGroup = document.createElement("optgroup");
  builtGroup.label = "Built-in presets";
  for (const preset of builtins) {
    const opt = document.createElement("option");
    opt.value = `builtin:${preset.id}`;
    opt.textContent = preset.name;
    builtGroup.appendChild(opt);
    if (matchedValue === "__custom__" && currentText.trim() === String(preset.text || "").trim()) {
      matchedValue = opt.value;
    }
  }
  dom.select.appendChild(builtGroup);

  if (personal.length) {
    const personalGroup = document.createElement("optgroup");
    personalGroup.label = "My saved presets";
    personal.forEach((preset, idx) => {
      const opt = document.createElement("option");
      opt.value = `personal:${idx}`;
      opt.textContent = preset.name;
      personalGroup.appendChild(opt);
      if (matchedValue === "__custom__" && currentText === preset.text) {
        matchedValue = opt.value;
      }
    });
    dom.select.appendChild(personalGroup);
  }

  const customOpt = document.createElement("option");
  customOpt.value = "__custom__";
  customOpt.textContent = "Custom instruction";
  dom.select.appendChild(customOpt);

  dom.select.value = matchedValue;
  if (dom.deleteBtn) {
    dom.deleteBtn.hidden = !matchedValue.startsWith("personal:");
  }
}

function refreshStage1PresetSelectors() {
  renderStage1PresetSelector("split");
  renderStage1PresetSelector("rewrite");
  renderStage1PresetSelector("describe");
}

function applyStage1PresetSelection(mode) {
  const dom = stage1PresetDom(mode);
  if (!dom.select || !dom.textarea) return;
  const val = dom.select.value;
  if (val === "__custom__") return;
  trackTelemetry("stage1.preset", { mode, kind: val.startsWith("builtin:") ? "builtin" : "personal" });
  let nextText = null;
  if (val.startsWith("builtin:")) {
    const id = val.slice("builtin:".length);
    const found = stage1BuiltinPresetsFor(mode).find((p) => p.id === id);
    if (found) nextText = found.text || "";
  } else if (val.startsWith("personal:")) {
    const idx = Number(val.slice("personal:".length));
    const found = stage1PersonalPresetsFor(mode)[idx];
    if (found) nextText = found.text;
  }
  if (nextText === null) return;
  MultiImageTextEntry.replace(dom.textarea, nextText);
  if (mode === "split") {
    saveStage1SplitSettings();
  } else if (mode === "describe") {
    saveStage1DescribeSettings();
  } else {
    stage1RewriteClearBtn.hidden = dom.textarea.value.length === 0;
  }
  renderStage1PresetSelector(mode);
  dom.textarea.focus();
}

function openStage1PresetSaveBar(mode) {
  const dom = stage1PresetDom(mode);
  if (!dom.bar || !dom.nameInput || !dom.textarea) return;
  if (!dom.textarea.value.trim()) {
    stage1Error.textContent = "Write an instruction first before saving a preset.";
    dom.textarea.focus();
    return;
  }
  stage1Error.textContent = "";
  const val = dom.select?.value || "";
  if (val.startsWith("personal:")) {
    const idx = Number(val.slice("personal:".length));
    dom.nameInput.value = stage1PersonalPresetsFor(mode)[idx]?.name || "";
  } else {
    dom.nameInput.value = "";
  }
  dom.bar.hidden = false;
  dom.nameInput.focus();
  dom.nameInput.select();
}

function saveStage1PersonalPreset(mode) {
  const dom = stage1PresetDom(mode);
  if (!dom.bar || !dom.nameInput || !dom.textarea) return;
  const name = dom.nameInput.value.trim().replace(/\s+/g, " ");
  const text = dom.textarea.value;
  if (!name) {
    stage1Error.textContent = "Enter a preset name.";
    dom.nameInput.focus();
    return;
  }
  if (name.length > 60) {
    stage1Error.textContent = "Preset name must be at most 60 characters.";
    dom.nameInput.focus();
    return;
  }
  if (!text.trim()) {
    stage1Error.textContent = "Instruction text must not be blank.";
    dom.textarea.focus();
    return;
  }
  const list = stage1PersonalPresetsFor(mode);
  const lower = name.toLowerCase();
  const existingIdx = list.findIndex((p) => p.name.toLowerCase() === lower);
  const backup = list.map((p) => ({ name: p.name, text: p.text }));
  if (existingIdx >= 0) {
    list[existingIdx] = { name, text };
  } else {
    list.push({ name, text });
  }
  try {
    persistPersonalConfigurationSnapshot();
    dom.bar.hidden = true;
    dom.nameInput.value = "";
    stage1Error.textContent = "";
    stage1RunNote.textContent = `Saved preset "${name}".`;
    renderStage1PresetSelector(mode);
  } catch (error) {
    promptSplitSettings[stage1PersonalPresetKey(mode)] = backup;
    stage1Error.textContent = `Could not save preset: ${error.message || error}`;
  }
}

function deleteSelectedStage1PersonalPreset(mode) {
  const dom = stage1PresetDom(mode);
  if (!dom.select) return;
  const val = dom.select.value;
  if (!val.startsWith("personal:")) return;
  const idx = Number(val.slice("personal:".length));
  const list = stage1PersonalPresetsFor(mode);
  if (!Number.isInteger(idx) || idx < 0 || idx >= list.length) return;
  const removed = list[idx];
  const backup = list.map((p) => ({ name: p.name, text: p.text }));
  list.splice(idx, 1);
  try {
    persistPersonalConfigurationSnapshot();
    stage1Error.textContent = "";
    stage1RunNote.textContent = `Deleted preset "${removed.name}".`;
    renderStage1PresetSelector(mode);
  } catch (error) {
    promptSplitSettings[stage1PersonalPresetKey(mode)] = backup;
    stage1Error.textContent = `Could not delete preset: ${error.message || error}`;
  }
}

function syncStage1SplitInputsFromSettings({ force = false } = {}) {
  if (stage1AutoRenderInput) {
    stage1AutoRenderInput.checked = !!promptSplitSettings.stage1AutoRender;
  }
  if (!stage1SplitInstruction || !stage1SplitStyle) return;
  const def = promptSplitConfig?.defaultInstruction || "";
  if (!stage1SplitInputsHydrated || force) {
    stage1SyncingSplitInputs = true;
    try {
      const nextInstruction = promptSplitSettings.instruction || def;
      if (stage1SplitInstruction.value !== nextInstruction) {
        MultiImageTextEntry.replace(stage1SplitInstruction, nextInstruction);
      }
      if (stage1SplitStyle.value !== promptSplitSettings.styleNote) {
        MultiImageTextEntry.replace(stage1SplitStyle, promptSplitSettings.styleNote);
      }
      if (def) stage1SplitInputsHydrated = true;
    } finally {
      stage1SyncingSplitInputs = false;
    }
  }
  refreshStage1PresetSelectors();
}

function saveStage1AutoRenderSetting() {
  if (!stage1AutoRenderInput) return;
  promptSplitSettings.stage1AutoRender = !!stage1AutoRenderInput.checked;
  trackTelemetry("stage1.auto_render", { enabled: promptSplitSettings.stage1AutoRender });
  try {
    persistPersonalConfigurationSnapshot();
    stage1Error.textContent = "";
  } catch (error) {
    stage1Error.textContent = `Could not save auto-render setting: ${error.message || error}`;
  }
  renderStage1ActionRow();
}

function saveStage1SplitSettings() {
  if (stage1SyncingSplitInputs) return;
  const instruction = stage1SplitInstruction.value;
  const def = promptSplitConfig?.defaultInstruction || "";
  promptSplitSettings.instruction =
    def && instruction.trim() === def ? "" : instruction;
  promptSplitSettings.styleNote = stage1SplitStyle.value;
  try {
    persistPersonalConfigurationSnapshot();
    stage1Error.textContent = "";
  } catch (error) {
    stage1Error.textContent = `Could not save split text: ${error.message || error}`;
  }
}

function stage1AllDescribeOptions() {
  return generators.filter((g) => g.kind === "describe" && g.key !== "layout-map");
}

function stage1AvailableDescribeOptions() {
  return stage1AllDescribeOptions().filter((g) => g.available);
}

function stage1DefaultDescribeSelection() {
  const available = stage1AvailableDescribeOptions();
  const availKeys = new Set(available.map((g) => g.key));
  const preferred = Stage1DefaultDescribePriority.filter((key) => availKeys.has(key));
  if (preferred.length > 0) return preferred;
  return available.map((g) => g.key);
}

function selectedAvailableDescribeKeys() {
  const available = stage1AvailableDescribeOptions();
  const availKeys = new Set(available.map((g) => g.key));
  if (stage1DescribeExplicitEmpty) return [];
  const saved = Array.isArray(promptSplitSettings.describeModels)
    ? promptSplitSettings.describeModels.filter((key) => availKeys.has(key))
    : [];
  if (saved.length > 0) return [...new Set(saved)];
  return stage1DefaultDescribeSelection();
}

function setStage1DescribeModels(nextKeys, { explicitEmpty = false } = {}) {
  const available = new Set(stage1AvailableDescribeOptions().map((g) => g.key));
  const cleaned = [...new Set((nextKeys || []).filter((k) => available.has(k)))];
  stage1DescribeExplicitEmpty = explicitEmpty && cleaned.length === 0;
  promptSplitSettings.describeModels = cleaned;
  try {
    persistPersonalConfigurationSnapshot();
    stage1Error.textContent = "";
  } catch (error) {
    stage1Error.textContent = `Could not save describe endpoints: ${error.message || error}`;
  }
  renderStage1DescribeModels();
  renderStage1ActionRow();
}

function renderStage1DescribeModels() {
  if (!stage1DescribeModelList) return;
  const all = stage1AllDescribeOptions();
  const selected = new Set(selectedAvailableDescribeKeys());
  stage1DescribeModelList.replaceChildren();
  for (const gen of all) {
    const pill = document.createElement("label");
    pill.className = "stage1-describe-pill";
    const isChecked = gen.available && selected.has(gen.key);
    pill.classList.toggle("checked", isChecked);
    pill.classList.toggle("unavailable", !gen.available);
    if (!gen.available) {
      pill.title = gen.availabilityProblem || "Not configured";
    } else if (gen.key === "describe-ideogram") {
      pill.title = "Ideogram /describe uses a fixed built-in captioner and ignores your instruction text.";
    }
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.value = gen.key;
    cb.checked = isChecked;
    cb.disabled = !gen.available;
    cb.addEventListener("change", () => {
      const next = new Set(selectedAvailableDescribeKeys());
      if (cb.checked) next.add(gen.key);
      else next.delete(gen.key);
      setStage1DescribeModels([...next], { explicitEmpty: next.size === 0 });
    });
    const span = document.createElement("span");
    span.textContent = genLabel(gen.key);
    pill.append(cb, span);
    stage1DescribeModelList.appendChild(pill);
  }
}

function saveStage1DescribeSettings() {
  if (stage1SyncingDescribeInputs || !stage1DescribeInstruction) return;
  const instruction = stage1DescribeInstruction.value;
  const def = describeConfig?.defaultInstruction || "";
  promptSplitSettings.describeInstruction =
    def && instruction.trim() === def ? "" : instruction;
  try {
    persistPersonalConfigurationSnapshot();
    stage1Error.textContent = "";
  } catch (error) {
    stage1Error.textContent = `Could not save describe instruction: ${error.message || error}`;
  }
}

function refreshStage1DescribeImageNotice() {
  if (!stage1DescribeImageNotice) return;
  const count = Array.isArray(inputImageItems) ? inputImageItems.length : 0;
  if (count === 1) {
    stage1DescribeImageNotice.hidden = true;
    stage1DescribeImageNotice.replaceChildren();
    return;
  }
  stage1DescribeImageNotice.replaceChildren();
  const msg = document.createElement("span");
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "stage1-describe-image-action";
  if (count === 0) {
    msg.textContent = "Attach 1 image above to describe and visualize it.";
    btn.textContent = "choose image";
    btn.addEventListener("click", () => el("file-input")?.click());
  } else {
    msg.textContent = `Stage-1 Describe \u2192 Visualize takes 1 image at a time (${count} attached). Clear or remove extras above, or use Direct describe.`;
    btn.textContent = "clear images";
    btn.addEventListener("click", () => clearImage());
  }
  stage1DescribeImageNotice.append(msg, btn);
  stage1DescribeImageNotice.hidden = false;
}
window.refreshStage1DescribeImageNotice = refreshStage1DescribeImageNotice;

function syncStage1DescribeInputsFromSettings({ force = false } = {}) {
  if (stage1DescribeContractText) {
    stage1DescribeContractText.textContent =
      describeConfig?.replyContract || "(JSON reply contract loads from server config)";
  }
  if (stage1DescribeInstruction) {
    const def = describeConfig?.defaultInstruction || "";
    if (!stage1DescribeInputsHydrated || force) {
      stage1SyncingDescribeInputs = true;
      try {
        const nextInstruction = promptSplitSettings.describeInstruction || def;
        if (stage1DescribeInstruction.value !== nextInstruction) {
          MultiImageTextEntry.replace(stage1DescribeInstruction, nextInstruction);
        }
        if (def) stage1DescribeInputsHydrated = true;
      } finally {
        stage1SyncingDescribeInputs = false;
      }
    }
  }
  if (stage1DescribeLayoutToggle) {
    stage1DescribeLayoutToggle.checked = !!promptSplitSettings.describeUseLayoutMap;
  }
  renderStage1DescribeModels();
  renderStage1PresetSelector("describe");
  refreshStage1DescribeImageNotice();
  renderPendingDescribeSketchPill();
}

window.applyDescribeStage1Config = function applyDescribeStage1Config() {
  syncStage1DescribeInputsFromSettings();
  if (stage1Mode === "describe") {
    renderStage1ActionRow();
  }
  refreshAllStage1CardPickers();
};

function activeStage1WriterMode() {
  if (stage1Mode === "split") return "split";
  if (stage1Mode === "rewrite" || isStage1VisualDevActive()) return "rewrite";
  return "";
}

function renderStage1Writers() {
  const wMode = activeStage1WriterMode();
  if (!wMode) return;
  const writers = ensureStage1WritersForMode(wMode);
  const available = stage1AvailableWriterOptions(wMode);
  const all = stage1AllWriterOptions(wMode);
  stage1WriterChips.replaceChildren();

  writers.forEach((selectedKey, index) => {
    const chip = document.createElement("span");
    chip.className = "stage1-writer-chip";

    const select = document.createElement("select");
    select.className = "stage1-writer-select";
    select.setAttribute("aria-label", `Text model ${index + 1}`);
    const optionsSource = available.length ? available : all;
    for (const entry of optionsSource) {
      const option = document.createElement("option");
      option.value = entry.key;
      option.textContent = entry.available
        ? entry.label
        : `${entry.label} (unavailable)`;
      option.disabled = !entry.available || (entry.key !== selectedKey && writers.includes(entry.key));
      select.appendChild(option);
    }
    if (selectedKey && !optionsSource.some((entry) => entry.key === selectedKey)) {
      const fallback = stage1FindWriter(wMode, selectedKey);
      const option = document.createElement("option");
      option.value = selectedKey;
      option.textContent = fallback ? fallback.label : selectedKey;
      select.appendChild(option);
    }
    select.value = selectedKey;
    select.addEventListener("change", () => {
      stage1WritersByMode[wMode][index] = select.value;
      stage1WritersCustomized[wMode] = true;
      renderStage1Writers();
      renderStage1ActionRow();
    });
    chip.appendChild(select);

    if (writers.length > 1) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "stage1-writer-remove";
      remove.textContent = "×";
      remove.title = "Remove this text model";
      remove.setAttribute("aria-label", "Remove this text model");
      remove.addEventListener("click", () => {
        stage1WritersByMode[wMode].splice(index, 1);
        stage1WritersCustomized[wMode] = true;
        renderStage1Writers();
        renderStage1ActionRow();
      });
      chip.appendChild(remove);
    }
    stage1WriterChips.appendChild(chip);
  });

  const canAddMore = available.some((entry) => !writers.includes(entry.key));
  stage1AddWriterBtn.disabled = !canAddMore;
  stage1AddWriterBtn.title = canAddMore
    ? "Run another text model in parallel and compare all results"
    : "Every configured text model is already selected";

  const slot = stage1SlotForMode(wMode);
  const currentDefault = resolvePromptAssistantModel(slot);
  const firstKey = writers[0] || "";
  const firstEntry = stage1FindWriter(wMode, firstKey);
  const differsFromDefault =
    !!firstEntry?.available &&
    !!firstKey &&
    firstKey !== currentDefault.key &&
    promptAssistantModels.length > 0;
  stage1MakeDefaultBtn.hidden = !differsFromDefault;
  if (differsFromDefault) {
    stage1MakeDefaultBtn.textContent = `make ${firstEntry.label} default`;
  }
}

function renderStage1ActionRow() {
  const mode = stage1Mode;
  const visualActive = isStage1VisualDevActive();
  if (stage1AutoRenderInput) {
    stage1AutoRenderInput.checked = !!promptSplitSettings.stage1AutoRender;
  }
  if (stage1RunDevelopOnlyBtn) {
    stage1RunDevelopOnlyBtn.hidden = !visualActive;
  }
  if (stage1AutoRenderLabel) {
    stage1AutoRenderLabel.hidden = visualActive;
  }
  const inDescribe = mode === "describe";
  if (stage1DescribeLayoutLabel) {
    stage1DescribeLayoutLabel.hidden = !inDescribe;
    const layoutGen = generators.find((g) => g.key === "layout-map");
    if (stage1DescribeLayoutToggle) {
      stage1DescribeLayoutToggle.disabled = !!layoutGen && !layoutGen.available;
      stage1DescribeLayoutToggle.checked = !!promptSplitSettings.describeUseLayoutMap;
    }
    stage1DescribeLayoutLabel.title = layoutGen && !layoutGen.available
      ? `Gemini 3.8 Flash layout map unavailable: ${layoutGen.availabilityProblem || "not configured"}`
      : "Also run Gemini 3.8 Flash layout map so you can attach a clean spatial sketch to sketch-capable visualizers";
  }
  renderPendingDescribeSketchPill();
  if (mode === "direct" && !visualActive) {
    stage1Summary.textContent = "";
    return;
  }
  const autoRender = !!promptSplitSettings.stage1AutoRender;
  const selectedImageGens = checkedGeneratorKeys().filter((key) => !isDescribeGenKey(key));
  if (inDescribe) {
    const selectedDescribers = selectedAvailableDescribeKeys();
    const layoutGen = generators.find((g) => g.key === "layout-map");
    const wantGeminiLayout = !!promptSplitSettings.describeUseLayoutMap && (!layoutGen || layoutGen.available);
    const hasPendingSketch = !!stage1PendingDescribeSketch;
    const layoutActive = hasPendingSketch || wantGeminiLayout;
    const nonSketchSelected = layoutActive
      ? selectedImageGens.filter((key) => {
        const g = generators.find((item) => item.key === key);
        return g && !g.sketchCapable;
      })
      : [];
    if (selectedDescribers.length === 0) {
      stage1RunBtn.disabled = true;
      stage1RunBtn.textContent = stage1AvailableDescribeOptions().length === 0
        ? "Describe unavailable"
        : "Pick describe endpoints";
      const problem = stage1AvailableDescribeOptions().length === 0
        ? "No describe endpoints are configured."
        : "Select at least one describe endpoint above.";
      stage1RunNote.textContent = problem;
      stage1Summary.textContent = problem;
      return;
    }
    if (autoRender && nonSketchSelected.length > 0) {
      stage1RunBtn.disabled = true;
      stage1RunBtn.textContent = "Layout requires sketch visualizers";
      stage1RunNote.textContent = `Cannot auto-visualize with layout map: ${nonSketchSelected.map(genLabel).join(", ")} cannot follow sketches. Uncheck them below or uncheck auto-render.`;
      stage1Summary.textContent = "layout requires sketch-capable visualizers";
      return;
    }
    stage1RunBtn.disabled = false;
    const baseLabel = selectedDescribers.length === 1
      ? `Describe with ${genLabel(selectedDescribers[0])}`
      : `Describe with ${selectedDescribers.length} models`;
    const layoutTag = hasPendingSketch
      ? " + custom sketch"
      : wantGeminiLayout
        ? " + Gemini 3.8 layout map"
        : "";
    if (autoRender) {
      stage1RunBtn.textContent = selectedImageGens.length > 0
        ? `${baseLabel} & visualize (${selectedImageGens.length})`
        : `${baseLabel} & visualize`;
      stage1RunNote.textContent = selectedImageGens.length > 0
        ? `Auto-visualizes each description${layoutTag ? ` (${layoutTag.slice(3)})` : " (text-only)"} to ${selectedImageGens.map(genLabel).join(", ")}.`
        : "Select at least one visualizer image model below to auto-visualize.";
    } else {
      stage1RunBtn.textContent = wantGeminiLayout ? `${baseLabel} + layout map` : baseLabel;
      stage1RunNote.textContent = layoutActive
        ? "Runs descriptions + spatial layout map below, then lets you review or edit the sketch before visualizing."
        : "Review or edit each description below, then visualize all to your chosen image model(s).";
    }
    const describeNames = selectedDescribers.length <= 2
      ? selectedDescribers.map(genLabel).join(" · ")
      : `${selectedDescribers.length} describe endpoints`;
    stage1Summary.textContent = `${describeNames}${layoutTag}${autoRender ? " · auto-visualize" : ""}`;
    return;
  }
  const wMode = activeStage1WriterMode() || "rewrite";
  const writers = ensureStage1WritersForMode(wMode);
  const entries = writers
    .map((key) => stage1FindWriter(wMode, key))
    .filter((entry) => entry && entry.available);
  const verb = mode === "split" ? "Split" : "Rewrite";
  if (entries.length === 0) {
    stage1RunBtn.disabled = true;
    stage1RunBtn.textContent = `${verb} unavailable`;
    if (stage1RunDevelopOnlyBtn) stage1RunDevelopOnlyBtn.disabled = true;
    const problem = mode === "split"
      ? (promptSplitConfig?.availabilityProblem || "No text model is configured.")
      : (claudeAdvice?.availabilityProblem || "No text model is configured.");
    stage1RunNote.textContent = problem;
    stage1Summary.textContent = problem;
    return;
  }
  stage1RunBtn.disabled = false;
  if (stage1RunDevelopOnlyBtn) stage1RunDevelopOnlyBtn.disabled = false;
  const writerNames = entries.map((entry) => entry.label).join(" · ");
  if (visualActive) {
    const visualRoundsNum = Math.max(1, Number.parseInt(stage1RewriteVisualRounds?.value || "2", 10) || 2);
    const autoRetro = !stage1VisualAutoRetro || stage1VisualAutoRetro.checked;
    const directTag = mode === "direct" ? "direct prompt first" : writerNames;
    stage1RunBtn.textContent = selectedImageGens.length > 0
      ? `Draft (${visualRoundsNum}r) & render (${selectedImageGens.length})`
      : `Draft (${visualRoundsNum}r) & render`;
    if (stage1RunDevelopOnlyBtn) {
      stage1RunDevelopOnlyBtn.textContent = `Develop prompt only (${visualRoundsNum}r)`;
    }
    stage1RunNote.textContent = selectedImageGens.length > 0
      ? `Tests drafts with blind viewers, keeps the best tested prompt, renders to ${selectedImageGens.map(genLabel).join(", ")}${autoRetro ? ", then runs designer review." : "."}`
      : "Select at least one final image model below for Draft & render, or use Develop prompt only.";
    stage1Summary.textContent = `${directTag} · visual dev (${visualRoundsNum}r)${autoRetro ? " + review" : ""}`;
    return;
  }
  const baseLabel = entries.length === 1
    ? `${verb} with ${entries[0].label}`
    : `${verb} with ${entries.length} models`;
  if (autoRender) {
    stage1RunBtn.textContent = selectedImageGens.length > 0
      ? `${baseLabel} & render (${selectedImageGens.length})`
      : `${baseLabel} & render`;
    stage1RunNote.textContent = selectedImageGens.length > 0
      ? `Auto-renders directly to ${selectedImageGens.map(genLabel).join(", ")}.`
      : "Select at least one image model below to auto-render.";
  } else {
    stage1RunBtn.textContent = baseLabel;
    stage1RunNote.textContent = "Review results below before rendering.";
  }
  stage1Summary.textContent = autoRender ? `${writerNames} · auto-render` : writerNames;
  if (stage1SplitInstructionLabel && mode === "split") {
    stage1SplitInstructionLabel.textContent = entries.length === 1
      ? `Tell ${entries[0].label} how to split`
      : "Tell the selected text models how to split";
  }
}

function setStage1Mode(nextMode, { focus = false } = {}) {
  if (!["direct", "rewrite", "split", "describe"].includes(nextMode)) return;
  const prevMode = stage1Mode;
  if (prevMode !== nextMode) {
    trackTelemetry("stage1.mode", { mode: nextMode });
  }
  stage1Mode = nextMode;
  if (prevMode !== "describe" && nextMode === "describe") {
    directModeImageSelection = [...gensRow.querySelectorAll("input:checked")].map((cb) => cb.value);
    applyComposerImageSelection(savedDescribeVisualizersList());
  } else if (prevMode === "describe" && nextMode !== "describe") {
    if (Array.isArray(directModeImageSelection)) {
      applyComposerImageSelection(directModeImageSelection);
      directModeImageSelection = null;
    } else if (typeof updateGeneratorCompatibility === "function") {
      updateGeneratorCompatibility();
    }
  } else if (prevMode !== nextMode && typeof updateGeneratorCompatibility === "function") {
    updateGeneratorCompatibility();
  }
  stage1Error.textContent = "";
  for (const tab of stage1Bar.querySelectorAll("[data-stage1-mode]")) {
    const active = tab.dataset.stage1Mode === stage1Mode;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
  }
  if (stage1DescribeFields) stage1DescribeFields.hidden = stage1Mode !== "describe";
  stage1RewriteFields.hidden = stage1Mode !== "rewrite";
  stage1SplitFields.hidden = stage1Mode !== "split";
  if (stage1Mode === "split") {
    syncStage1SplitInputsFromSettings();
  } else if (stage1Mode === "rewrite") {
    renderStage1PresetSelector("rewrite");
    applyRewriteVisualConfig();
  } else if (stage1Mode === "describe") {
    syncStage1DescribeInputsFromSettings();
  }
  syncStage1VisualDevChrome();
  if (activeStage1WriterMode()) {
    renderStage1Writers();
  }
  if (focus) {
    stage1Bar.scrollIntoView({ behavior: "smooth", block: "nearest" });
    if (stage1Mode === "split") stage1SplitInstruction.focus();
    else if (stage1Mode === "rewrite") stage1RewriteInstruction.focus();
    else if (stage1Mode === "describe" && stage1DescribeInstruction) stage1DescribeInstruction.focus();
  }
}

// Called by app.js whenever config or prompt assistant models change.
function applyPromptSplitAvailability() {
  const available = !!promptSplitConfig?.available || stage1AvailableWriterOptions("split").length > 0;
  const label = promptSplitConfig?.label || "Gemini 4 Neon";
  if (promptSplitBtn) {
    promptSplitBtn.disabled = !available;
    promptSplitBtn.title = available
      ? `Open the inline multi-page split step (default: ${label})`
      : `Splitting is unavailable: ${promptSplitConfig?.availabilityProblem || "not configured"}`;
  }
  // Follow the saved default automatically until the user customizes the
  // Stage-1 writer list for that mode.
  for (const mode of ["split", "rewrite"]) {
    const def = stage1DefaultModelEntry(mode);
    if (!stage1WritersCustomized[mode] && def.key) {
      stage1WritersByMode[mode] = [def.key];
    }
  }
  syncStage1SplitInputsFromSettings();
  syncStage1DescribeInputsFromSettings();
  if (stage1Mode !== "direct") {
    renderStage1Writers();
  }
  renderStage1ActionRow();
  refreshAllStage1CardPickers();
}

// ---------- Stage-1 Results Tray ----------

function updateStage1TrayHeader() {
  const total = stage1Cards.length;
  stage1ResultsSection.hidden = total === 0;
  if (!total) return;
  const running = stage1Cards.filter((card) => card.status === "running").length;
  stage1ResultsCount.textContent = running > 0
    ? `${total} result${total === 1 ? "" : "s"} (${running} running)`
    : `${total} result${total === 1 ? "" : "s"}`;
  if (stage1ResultsCancelRunningBtn) {
    stage1ResultsCancelRunningBtn.hidden = running === 0;
  }
  const hasDismissible = stage1Cards.some((card) => card.status !== "running");
  stage1ResultsClearBtn.disabled = !hasDismissible;
}

function cancelPromptExchangeOnServer(exchangeId) {
  if (!exchangeId) return;
  fetch(apiUrl(`api/prompt/exchange/${encodeURIComponent(exchangeId)}/cancel`), {
    method: "POST",
  }).catch(() => {});
}

function cancelStage1Card(cardState) {
  if (!cardState) return;
  const exchangeId = cardState.status === "running" ? cardState.exchangeId : "";
  if (cardState.controller) {
    try { cardState.controller.abort(); } catch {}
    cardState.controller = null;
  }
  if (exchangeId) {
    cancelPromptExchangeOnServer(exchangeId);
  }
}

function removeStage1Card(cardState) {
  cancelStage1Card(cardState);
  if (cardState.timer) {
    clearInterval(cardState.timer);
    cardState.timer = 0;
  }
  if (cardState.customSketch?.previewUrl) {
    URL.revokeObjectURL(cardState.customSketch.previewUrl);
  }
  cardState.el?.remove();
  const idx = stage1Cards.indexOf(cardState);
  if (idx >= 0) stage1Cards.splice(idx, 1);
  updateStage1TrayHeader();
  saveStage1TraySnapshot();
}

function splitCardHasPartEdits(cardState) {
  if (!isMultiPartSplitCard(cardState) || !Array.isArray(cardState.originalPartPrompts)) {
    return false;
  }
  return cardState.plan.images.some(
    (part, idx) => part.prompt !== (cardState.originalPartPrompts[idx] ?? part.prompt));
}

function generateRewriteBatchId() {
  if (window.crypto?.getRandomValues) {
    const bytes = new Uint8Array(6);
    window.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return `${Date.now().toString(16)}${Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, "0")}`.slice(0, 12);
}

function saveStage1TraySnapshot() {
  try {
    const items = [];
    for (const card of stage1Cards) {
      if (card.kind === "describe") {
        if (!card.describeJobId) continue;
        const hasReady = card.entries.some((e) => e.status === "ready");
        if (!hasReady && card.status !== "ready") continue;
        const editedTextsByKey = {};
        const excludedKeys = [];
        for (const entry of card.entries) {
          if (entry.status === "ready" && entry.text !== entry.originalText) {
            editedTextsByKey[entry.key] = entry.text;
          }
          if (!entry.included) excludedKeys.push(entry.key);
        }
        items.push({
          kind: "describe",
          describeJobId: card.describeJobId,
          sourceInputIndex: card.sourceInputIndex || 0,
          selectedGens: [...card.selectedGens],
          selectedShape: card.selectedShape || "auto",
          layoutEnabled: !!card.layoutEnabled,
          editedTextsByKey,
          excludedKeys,
        });
        continue;
      }
      if ((card.status !== "ready" && card.status !== "running") || !card.exchangeId) continue;
      if (card.status === "ready" && card.images.length > 0 && !card.sourceJobId) continue;
      const editedPartPrompts = card.status === "ready" && splitCardHasPartEdits(card)
        ? card.plan.images.map((part) => part.prompt)
        : null;
      items.push({
        kind: card.kind,
        status: card.status,
        exchangeId: card.exchangeId,
        sourceJobId: card.sourceJobId || "",
        modelKey: card.modelKey || "",
        modelLabel: card.modelLabel || "",
        selectedGens: [...card.selectedGens],
        requestedShape: card.requestedShape || "auto",
        selectedShape: card.selectedShape || null,
        shapeCustomized: !!card.shapeCustomized,
        editedPartPrompts,
        rewriteText: card.kind === "rewrite" && card.status === "ready" ? card.rewriteText : null,
        isVisualTest: card.kind === "rewrite" && !!card.isVisualTest,
        batchId: card.kind === "rewrite" ? (card.batchId || "") : "",
        batchIndex: card.kind === "rewrite" ? (card.batchIndex || 0) : 0,
        batchCount: card.kind === "rewrite" ? (card.batchCount || 0) : 0,
        startedAt: card.startedAt || Date.now(),
      });
    }
    if (!items.length) {
      sessionStorage.removeItem(Stage1TrayStorageKey);
    } else {
      sessionStorage.setItem(Stage1TrayStorageKey, JSON.stringify(items));
    }
  } catch {
    // Ignore storage quota errors.
  }
}

function createReadySplitCardState(record, {
  blobs = [],
  initialGens = null,
  sourceJobId = "",
  requestedShape = null,
  selectedShape = null,
  shapeCustomized = false,
  editedPartPrompts = null,
  fallbackModelLabel = "",
} = {}) {
  const composerShape = requestedShape || el("opt-shape")?.value || "auto";
  const resolvedGens = Array.isArray(initialGens)
    ? initialGens
    : checkedGeneratorKeys().filter((key) => !isDescribeGenKey(key));
  const originalPartPrompts = record.images.map((part) => part.prompt);
  const clonedImages = record.images.map((part, idx) => ({
    ...part,
    prompt: Array.isArray(editedPartPrompts)
      && editedPartPrompts.length === record.images.length
      && typeof editedPartPrompts[idx] === "string"
      ? editedPartPrompts[idx]
      : part.prompt,
  }));
  const resolvedSelectedShape = selectedShape && isKnownShapeKey(selectedShape)
    ? selectedShape
    : resolveInitialSeriesShape(composerShape, blobs.length > 0, record.suggestedShape);
  return {
    id: `s1-${++stage1CardSeq}`,
    kind: "split",
    modelKey: record.modelKey || record.model || "",
    modelLabel: record.modelLabel || fallbackModelLabel || record.model || "Split",
    user: currentUsername(),
    sourcePrompt: record.sourcePrompt || "",
    revision: null,
    instruction: record.instruction || "",
    styleNote: record.styleNote || "",
    images: blobs.map((blob, idx) => ({ file: blob, name: `input${idx}.png` })),
    selectedGens: new Set(resolvedGens),
    requestedShape: composerShape,
    selectedShape: resolvedSelectedShape,
    shapeCustomized: !!shapeCustomized,
    status: "ready",
    plan: {
      exchangeId: record.exchangeId,
      model: record.model,
      modelLabel: record.modelLabel || fallbackModelLabel || record.model || "Split",
      imageCount: record.imageCount,
      reason: record.reason || "",
      suggestedShape: record.suggestedShape || null,
      images: clonedImages,
    },
    originalPartPrompts,
    rewriteText: "",
    exchangeId: record.exchangeId,
    sourceJobId: sourceJobId || "",
    error: null,
    rendering: false,
    renderHistory: [],
    canRetry: false,
    startedAt: Date.now(),
    controller: null,
    timer: 0,
    el: null,
    pickerHost: null,
  };
}

let stage1TrayHydrated = false;
async function hydrateSavedStage1Tray() {
  if (stage1TrayHydrated) return;
  stage1TrayHydrated = true;
  let saved;
  try {
    const raw = sessionStorage.getItem(Stage1TrayStorageKey);
    if (!raw) return;
    saved = JSON.parse(raw);
  } catch {
    return;
  }
  if (!Array.isArray(saved) || !saved.length) return;
  const availableGenKeys = new Set(
    generators.filter((g) => g.kind !== "describe" && g.available).map((g) => g.key));
  const fallbackGens = checkedGeneratorKeys().filter((key) => !isDescribeGenKey(key));
  for (let i = saved.length - 1; i >= 0; i--) {
    const entry = saved[i];
    if (!entry || typeof entry !== "object") continue;
    if (entry.kind === "describe") {
      if (typeof entry.describeJobId !== "string" || !entry.describeJobId) continue;
      const inputIdx = Number.isInteger(entry.sourceInputIndex) ? entry.sourceInputIndex : 0;
      if (stage1Cards.some((card) =>
        card.kind === "describe"
        && card.describeJobId === entry.describeJobId
        && card.sourceInputIndex === inputIdx)) {
        continue;
      }
      const restoredGens = Array.isArray(entry.selectedGens)
        ? entry.selectedGens.filter((key) => availableGenKeys.has(key))
        : [];
      const chosenGens = restoredGens.length ? restoredGens : fallbackGens;
      try {
        const resp = await fetch(apiUrl(`api/jobs/${encodeURIComponent(entry.describeJobId)}/describe-results`));
        const parsed = await readApiResponse(resp);
        if (!parsed.ok) continue;
        const cardState = createDescribeCardStateFromApi(parsed.data, {
          inputIndex: inputIdx,
          initialGens: chosenGens,
          selectedShape: entry.selectedShape || "auto",
          editedTextsByKey: entry.editedTextsByKey,
          excludedKeys: entry.excludedKeys,
          layoutEnabled: typeof entry.layoutEnabled === "boolean" ? entry.layoutEnabled : undefined,
        });
        addStage1Card(cardState);
      } catch {
        // Drop entries whose describe job is no longer reachable.
      }
      continue;
    }
    if (typeof entry.exchangeId !== "string" || !entry.exchangeId) continue;
    if (stage1Cards.some((card) => card.kind === entry.kind && card.exchangeId === entry.exchangeId)) {
      continue;
    }
    const restoredGens = Array.isArray(entry.selectedGens)
      ? entry.selectedGens.filter((key) => availableGenKeys.has(key))
      : [];
    const chosenGens = restoredGens.length ? restoredGens : fallbackGens;
    try {
      if (entry.kind === "split") {
        const wasRunning = entry.status === "running";
        const [record, blobs] = await Promise.all([
          fetchSplitExchangeRecord(entry.exchangeId, entry.sourceJobId || "", { bypassCache: wasRunning }),
          entry.sourceJobId ? fetchPrimaryJobInputBlobs(entry.sourceJobId).catch(() => []) : Promise.resolve([]),
        ]);
        if (record.status === "succeeded"
            && ((Array.isArray(record.images) && record.images.length > 0) || (wasRunning && record.imageCount === 1))) {
          const cardState = createReadySplitCardState(record, {
            blobs,
            initialGens: chosenGens,
            sourceJobId: entry.sourceJobId || "",
            requestedShape: entry.requestedShape || "auto",
            selectedShape: entry.selectedShape || null,
            shapeCustomized: !!entry.shapeCustomized,
            editedPartPrompts: entry.editedPartPrompts,
            fallbackModelLabel: entry.modelLabel || "",
          });
          addStage1Card(cardState);
        } else if (record.status === "pending") {
          const cardState = {
            id: `s1-${++stage1CardSeq}`,
            kind: "split",
            modelKey: record.modelKey || record.model || entry.modelKey || "",
            modelLabel: record.modelLabel || entry.modelLabel || record.model || "Split",
            user: currentUsername(),
            sourcePrompt: record.sourcePrompt || "",
            revision: null,
            instruction: record.instruction || "",
            styleNote: record.styleNote || "",
            images: blobs.map((blob, idx) => ({ file: blob, name: `input${idx}.png` })),
            selectedGens: new Set(chosenGens),
            autoRender: false,
            capturedOptions: currentOutputOptions(true),
            requestedShape: entry.requestedShape || "auto",
            selectedShape: entry.selectedShape || null,
            shapeCustomized: !!entry.shapeCustomized,
            status: "running",
            reconnecting: false,
            plan: null,
            originalPartPrompts: null,
            rewriteText: "",
            originalRewriteText: "",
            exchangeId: record.exchangeId,
            sourceJobId: entry.sourceJobId || "",
            error: null,
            rendering: false,
            renderHistory: [],
            canRetry: true,
            startedAt: record.createdAtUnixMs || entry.startedAt || Date.now(),
            controller: null,
            timer: 0,
            el: null,
            pickerHost: null,
          };
          addStage1Card(cardState);
          resumeStage1CardPoll(cardState);
        } else if (record.status === "failed" && wasRunning) {
          const failure = new Error(record.error || "Split failed.");
          failure.providerHint = record.errorHint || "";
          failure.providerHintUrl = record.errorHintUrl || "";
          const cardState = {
            id: `s1-${++stage1CardSeq}`,
            kind: "split",
            modelKey: record.modelKey || record.model || entry.modelKey || "",
            modelLabel: record.modelLabel || entry.modelLabel || record.model || "Split",
            user: currentUsername(),
            sourcePrompt: record.sourcePrompt || "",
            revision: null,
            instruction: record.instruction || "",
            styleNote: record.styleNote || "",
            images: blobs.map((blob, idx) => ({ file: blob, name: `input${idx}.png` })),
            selectedGens: new Set(chosenGens),
            autoRender: false,
            capturedOptions: currentOutputOptions(true),
            requestedShape: entry.requestedShape || "auto",
            selectedShape: entry.selectedShape || null,
            shapeCustomized: !!entry.shapeCustomized,
            status: record.cancelled ? "cancelled" : "error",
            reconnecting: false,
            plan: null,
            originalPartPrompts: null,
            rewriteText: "",
            originalRewriteText: "",
            exchangeId: record.exchangeId,
            sourceJobId: entry.sourceJobId || "",
            error: record.cancelled ? null : failure,
            rendering: false,
            renderHistory: [],
            canRetry: true,
            startedAt: record.createdAtUnixMs || entry.startedAt || Date.now(),
            controller: null,
            timer: 0,
            el: null,
            pickerHost: null,
          };
          addStage1Card(cardState);
        }
      } else if (entry.kind === "rewrite") {
        const wasRunning = entry.status === "running";
        const isVisual = !!entry.isVisualTest;
        const pollPath = isVisual
          ? `api/prompt/rewrite-visual/${encodeURIComponent(entry.exchangeId)}`
          : `api/prompt/exchange/${encodeURIComponent(entry.exchangeId)}`;
        const resp = await fetch(apiUrl(pollPath));
        const parsed = await readApiResponse(resp);
        if (!parsed.ok) continue;
        const record = parsed.data;
        if (record.status !== "succeeded" && record.status !== "pending" && !(record.status === "failed" && wasRunning)) {
          continue;
        }
        const failure = record.status === "failed" && !record.cancelled
          ? Object.assign(new Error(record.error || "Rewrite failed."), {
            providerHint: record.errorHint || "",
            providerHintUrl: record.errorHintUrl || "",
          })
          : null;
        const cardState = {
          id: `s1-${++stage1CardSeq}`,
          kind: "rewrite",
          isVisualTest: isVisual || record.purpose === "rewrite-visual",
          visualRounds: Array.isArray(record.rounds) ? record.rounds : [],
          visualStageDetail: record.stageDetail || "",
          visualConverged: !!record.converged,
          visualSelectedRound: Number(record.selectedRound) || 0,
          visualCommunicationOutcome: record.communicationOutcome || "",
          visualStopReason: record.stopReason || "",
          visualSuggestedUntestedPrompt: record.suggestedUntestedPrompt || "",
          visualTotalCostUsd: typeof record.totalCostUsd === "number" ? record.totalCostUsd : 0,
          modelKey: record.modelKey || record.model || entry.modelKey || "",
          modelLabel: record.modelLabel || entry.modelLabel || record.model || "Rewrite",
          user: currentUsername(),
          sourcePrompt: record.sourcePrompt || "",
          revision: null,
          instruction: record.instruction || "",
          styleNote: "",
          images: [],
          selectedGens: new Set(chosenGens),
          autoRender: false,
          capturedOptions: currentOutputOptions(true),
          requestedShape: "auto",
          selectedShape: null,
          shapeCustomized: false,
          status: record.status === "succeeded"
            ? "ready"
            : record.status === "pending"
              ? "running"
              : (record.cancelled ? "cancelled" : "error"),
          reconnecting: false,
          plan: null,
          originalPartPrompts: null,
          rewriteText: record.status === "succeeded"
            ? (typeof entry.rewriteText === "string" ? entry.rewriteText : (record.resultPrompt || ""))
            : "",
          originalRewriteText: record.status === "succeeded" ? (record.resultPrompt || "") : "",
          batchId: typeof entry.batchId === "string" ? entry.batchId : "",
          batchIndex: Number.isInteger(entry.batchIndex) ? entry.batchIndex : 0,
          batchCount: Number.isInteger(entry.batchCount) ? entry.batchCount : 0,
          exchangeId: record.exchangeId,
          sourceJobId: "",
          error: failure,
          rendering: false,
          renderHistory: [],
          canRetry: record.status !== "succeeded",
          startedAt: record.createdAtUnixMs || entry.startedAt || Date.now(),
          controller: null,
          timer: 0,
          el: null,
          pickerHost: null,
        };
        addStage1Card(cardState);
        if (cardState.status === "running") {
          resumeStage1CardPoll(cardState);
        }
      }
    } catch {
      // Drop entries whose server exchange is no longer reachable.
    }
  }
  saveStage1TraySnapshot();
}

window.openSavedSplitInStage1 = async function openSavedSplitInStage1(exchangeId) {
  if (!exchangeId) throw new Error("Saved split has no exchange id.");
  const existing = stage1Cards.find((card) => card.kind === "split" && card.exchangeId === exchangeId);
  if (existing?.el) {
    existing.el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    return;
  }
  const record = await fetchSplitExchangeRecord(exchangeId, "");
  if (record.status !== "succeeded" || !Array.isArray(record.images) || record.images.length < 2) {
    throw new Error("This saved split has no multi-part plan to open.");
  }
  const cardState = createReadySplitCardState(record);
  addStage1Card(cardState);
  saveStage1TraySnapshot();
  trackTelemetry("stage1.card_action", {
    mode: "split",
    action: "open_from_history",
    parts: record.imageCount,
  });
  stage1ResultsSection.scrollIntoView({ behavior: "smooth", block: "nearest" });
};

function stage1AvailableShapes() {
  if (Array.isArray(shapeOptions) && shapeOptions.length > 0) {
    return shapeOptions;
  }
  const select = el("opt-shape");
  if (!select) return [];
  return [...select.options].map((opt) => ({
    key: opt.value,
    label: opt.dataset.defaultLabel || opt.textContent || opt.value,
    inputLabel: opt.dataset.inputLabel || opt.textContent || opt.value,
  }));
}

function isKnownShapeKey(key) {
  return typeof key === "string" && stage1AvailableShapes().some((s) => s.key === key);
}

function stage1ShapeLabel(key, hasImage) {
  const entry = stage1AvailableShapes().find((s) => s.key === key);
  if (!entry) return key || "auto";
  if (key === "auto") {
    return hasImage ? (entry.inputLabel || "match input image") : "auto (vary per page)";
  }
  return entry.label || key;
}

function isMultiPartSplitCard(cardState) {
  return cardState?.kind === "split" && (cardState.plan?.imageCount ?? 0) >= 2;
}

function resolveInitialSeriesShape(requestedShape, hasImage, suggestedShape) {
  if (requestedShape && requestedShape !== "auto" && isKnownShapeKey(requestedShape)) {
    return requestedShape;
  }
  if (hasImage) {
    return "auto";
  }
  if (suggestedShape && isKnownShapeKey(suggestedShape)) {
    return suggestedShape;
  }
  return "auto";
}

function effectiveShapeForCard(cardState) {
  if ((isMultiPartSplitCard(cardState) || cardState?.kind === "describe") && isKnownShapeKey(cardState.selectedShape)) {
    return cardState.selectedShape;
  }
  return el("opt-shape")?.value || "auto";
}

function seriesShapeNoteText(cardState) {
  const selected = effectiveShapeForCard(cardState);
  const hasImage = cardState.images.length > 0;
  const requested = cardState.requestedShape || "auto";
  const suggested = isKnownShapeKey(cardState.plan?.suggestedShape)
    ? cardState.plan.suggestedShape
    : null;
  if (cardState.shapeCustomized) {
    if (selected === "auto") {
      return hasImage ? "matches attached image" : "each image model picks per page";
    }
    return "applies to every page";
  }
  if (requested !== "auto" && selected === requested) {
    if (suggested && suggested !== "auto" && suggested !== requested) {
      return `from composer (model suggested ${stage1ShapeLabel(suggested, false)})`;
    }
    return "from composer output AR";
  }
  if (hasImage && selected === "auto") {
    return "matches attached image";
  }
  if (suggested && suggested !== "auto" && selected === suggested) {
    return "applies to all pages";
  }
  if (selected === "auto") {
    return "each image model picks per page";
  }
  return "applies to every page";
}

function cardUsesDescribeLayoutSketch(cardState) {
  return cardState.kind === "describe"
    && !!cardState.layoutEnabled
    && (Boolean(cardState.customSketch) || Boolean(cardState.layoutMap?.ok));
}

function effectiveDescribeEntryPrompt(cardState, entry) {
  const baseText = String(entry?.text || "");
  if (!cardUsesDescribeLayoutSketch(cardState)) return baseText;
  if (baseText.includes("Composition sketch legend:")) return baseText;
  const legend = cardState.customSketch?.legendParagraph || cardState.layoutMap?.sketchLegend || "";
  if (!legend) return baseText;
  return `${baseText.trimEnd()}\n\n${legend}`;
}

function visibleAvailableImageGeneratorsForCard(cardState) {
  const usesLayout = cardUsesDescribeLayoutSketch(cardState);
  const hasImage = cardState.kind === "describe" ? usesLayout : cardState.images.length > 0;
  const explicitAr = effectiveShapeForCard(cardState) !== "auto";
  const listed = new Set(
    [...allGeneratorInputs()]
      .filter((input) => input.dataset.kind !== "describe")
      .map((input) => input.value));
  // Show every available listed image generator plus any already selected on this card.
  return generators.filter((g) => {
    if (g.kind === "describe") return false;
    if (!g.available) return false;
    if (g.requiresImage && !hasImage) return false;
    return listed.has(g.key) || cardState.selectedGens.has(g.key);
  }).map((g) => {
    const aspectIncompatible =
      hasImage &&
      g.imageCapable &&
      explicitAr &&
      !g.imageAspectOverride;
    const sketchIncompatible = usesLayout && !g.sketchCapable;
    return { gen: g, aspectIncompatible, sketchIncompatible };
  });
}

function checkStage1CardPromptLimits(cardState) {
  const chosen = [...cardState.selectedGens];
  if (!chosen.length) return [];
  const hasImage = cardState.kind === "describe"
    ? cardUsesDescribeLayoutSketch(cardState)
    : cardState.images.length > 0;
  const promptsToCheck = [];
  if (cardState.kind === "describe") {
    for (const entry of cardState.entries) {
      if (entry.status === "ready" && entry.included && String(entry.text || "").trim()) {
        promptsToCheck.push({ label: entry.label, text: effectiveDescribeEntryPrompt(cardState, entry) });
      }
    }
  } else if (cardState.kind === "split" && cardState.plan?.imageCount >= 2) {
    cardState.plan.images.forEach((part, idx) => {
      promptsToCheck.push({ label: `Part ${idx + 1}`, text: part.prompt });
    });
  } else if (cardState.kind === "split" && cardState.plan?.imageCount === 1) {
    promptsToCheck.push({ label: "Prompt", text: cardState.sourcePrompt });
  } else if (cardState.kind === "rewrite") {
    promptsToCheck.push({ label: "Rewrite", text: cardState.rewriteText });
  }
  const issues = [];
  for (const key of chosen) {
    const gen = generators.find((g) => g.key === key);
    if (!gen) continue;
    const extraText = combinedEndpointExtraText(key);
    const imageSent = hasImage && gen.imageCapable;
    for (const item of promptsToCheck) {
      const check = MultiImagePromptLimits.check(gen, item.text, extraText, imageSent);
      if (!check) continue;
      issues.push({
        action: check.action,
        partLabel: item.label,
        genLabel: genLabel(key),
        excess: check.count - check.max,
        unit: check.unit,
        max: check.max,
      });
    }
  }
  return issues;
}

function refreshStage1CardPicker(cardState) {
  if (!cardState.pickerHost) return;
  const items = visibleAvailableImageGeneratorsForCard(cardState);
  for (const { gen, aspectIncompatible } of items) {
    if (aspectIncompatible) cardState.selectedGens.delete(gen.key);
  }
  // Remove keys that are no longer available at all.
  const availableKeys = new Set(items.filter((x) => !x.aspectIncompatible).map((x) => x.gen.key));
  for (const key of [...cardState.selectedGens]) {
    if (!availableKeys.has(key)) cardState.selectedGens.delete(key);
  }

  const headCount = cardState.pickerHost.querySelector(".stage1-child-count");
  if (headCount) {
    const prefix = cardState.kind === "rewrite"
      ? "3. Image models"
      : cardState.kind === "describe"
        ? "3. Visualizer image models"
        : "Image models";
    headCount.textContent = `${prefix} (${cardState.selectedGens.size} selected)`;
  }

  const grid = cardState.pickerHost.querySelector(".stage1-gen-list");
  if (grid) {
    grid.replaceChildren();
    for (const { gen, aspectIncompatible, sketchIncompatible } of items) {
      const pill = document.createElement("label");
      pill.className = "stage1-gen-pill";
      const checked = !aspectIncompatible && cardState.selectedGens.has(gen.key);
      pill.classList.toggle("checked", checked);
      pill.classList.toggle("unavailable", aspectIncompatible);
      pill.classList.toggle("sketch-incompatible", sketchIncompatible);
      if (aspectIncompatible) {
        pill.title = `${genLabel(gen.key)} cannot override output AR with an input image; choose match input image to enable it`;
      } else if (sketchIncompatible) {
        pill.title = `${genLabel(gen.key)} cannot follow a spatial layout sketch; uncheck it or disable the layout map`;
      }
      const input = document.createElement("input");
      input.type = "checkbox";
      input.value = gen.key;
      input.checked = checked;
      input.disabled = aspectIncompatible;
      input.addEventListener("change", () => {
        if (input.checked) cardState.selectedGens.add(gen.key);
        else cardState.selectedGens.delete(gen.key);
        pill.classList.toggle("checked", input.checked);
        refreshStage1CardPicker(cardState);
        saveStage1TraySnapshot();
      });
      const text = document.createElement("span");
      text.textContent = sketchIncompatible ? `${genLabel(gen.key)} (no sketch)` : genLabel(gen.key);
      pill.append(input, text);
      grid.appendChild(pill);
    }
  }

  let sketchNotice = cardState.pickerHost.querySelector(".stage1-sketch-notice");
  const blockedBySketch = items
    .filter((x) => x.sketchIncompatible && cardState.selectedGens.has(x.gen.key))
    .map((x) => x.gen.key);
  if (blockedBySketch.length > 0) {
    if (!sketchNotice) {
      sketchNotice = document.createElement("div");
      sketchNotice.className = "stage1-sketch-notice";
      sketchNotice.setAttribute("role", "status");
      if (grid && grid.nextSibling) {
        cardState.pickerHost.insertBefore(sketchNotice, grid.nextSibling);
      } else {
        cardState.pickerHost.appendChild(sketchNotice);
      }
    }
    const msg = document.createElement("span");
    msg.textContent = `Layout map requires sketch-capable endpoints; ${blockedBySketch.map(genLabel).join(", ")} cannot follow sketches.`;
    const fixBtn = document.createElement("button");
    fixBtn.type = "button";
    fixBtn.className = "sketch-compat-fix";
    fixBtn.textContent = "Deselect non-sketch endpoints";
    fixBtn.addEventListener("click", () => {
      for (const key of blockedBySketch) cardState.selectedGens.delete(key);
      refreshStage1CardPicker(cardState);
      saveStage1TraySnapshot();
    });
    sketchNotice.replaceChildren(msg, fixBtn);
    sketchNotice.hidden = false;
  } else if (sketchNotice) {
    sketchNotice.hidden = true;
    sketchNotice.replaceChildren();
  }

  let aspectNotice = cardState.pickerHost.querySelector(".stage1-aspect-notice");
  const blockedByAspect = items.filter((x) => x.aspectIncompatible).map((x) => x.gen.key);
  if (blockedByAspect.length > 0) {
    if (!aspectNotice) {
      aspectNotice = document.createElement("div");
      aspectNotice.className = "stage1-aspect-notice";
      aspectNotice.setAttribute("role", "status");
      if (grid && grid.nextSibling) {
        cardState.pickerHost.insertBefore(aspectNotice, grid.nextSibling);
      } else {
        cardState.pickerHost.appendChild(aspectNotice);
      }
    }
    const shapeKey = effectiveShapeForCard(cardState);
    const usesLayout = cardUsesDescribeLayoutSketch(cardState);
    const shapeLabel = stage1ShapeLabel(shapeKey, usesLayout || cardState.images.length > 0);
    const msg = document.createElement("span");
    const listText = typeof formatAspectDisabledModelList === "function"
      ? formatAspectDisabledModelList(blockedByAspect)
      : blockedByAspect.map(genLabel).join(", ");
    msg.textContent = usesLayout
      ? `Output AR (${shapeLabel}) disables ${listText} while sending a layout sketch.`
      : `Output AR (${shapeLabel}) disables ${listText} while an image is attached.`;
    const fixBtn = document.createElement("button");
    fixBtn.type = "button";
    fixBtn.className = "aspect-compat-fix";
    fixBtn.textContent = "Use match input image";
    fixBtn.addEventListener("click", () => {
      if (isMultiPartSplitCard(cardState)) {
        cardState.selectedShape = "auto";
        cardState.shapeCustomized = true;
        const shapeSelect = cardState.pickerHost?.querySelector(".stage1-shape-select");
        if (shapeSelect) shapeSelect.value = "auto";
        const shapeNote = cardState.pickerHost?.querySelector(".stage1-shape-note");
        if (shapeNote) shapeNote.textContent = seriesShapeNoteText(cardState);
        for (const key of blockedByAspect) cardState.selectedGens.add(key);
        refreshStage1CardPicker(cardState);
        saveStage1TraySnapshot();
      } else if (typeof fixAspectConflictToMatchInput === "function") {
        fixAspectConflictToMatchInput();
        for (const key of blockedByAspect) cardState.selectedGens.add(key);
        refreshStage1CardPicker(cardState);
        saveStage1TraySnapshot();
      }
    });
    aspectNotice.replaceChildren(msg, fixBtn);
    aspectNotice.hidden = false;
  } else if (aspectNotice) {
    aspectNotice.hidden = true;
    aspectNotice.replaceChildren();
  }

  refreshStage1CardRenderState(cardState);
}

function refreshStage1CardRenderState(cardState) {
  if (!cardState.pickerHost) return;
  const headCount = cardState.pickerHost.querySelector(".stage1-child-count");
  if (headCount) {
    const prefix = cardState.kind === "rewrite"
      ? "3. Image models"
      : cardState.kind === "describe"
        ? "3. Visualizer image models"
        : "Image models";
    headCount.textContent = `${prefix} (${cardState.selectedGens.size} selected)`;
  }
  const limitsEl = cardState.el.querySelector(".stage1-card-limits");
  if (limitsEl) {
    const issues = checkStage1CardPromptLimits(cardState);
    limitsEl.replaceChildren();
    limitsEl.hidden = issues.length === 0;
    for (const issue of issues) {
      const line = document.createElement("p");
      line.className = issue.action === "fail" ? "stage1-limit-fail" : "stage1-limit-warn";
      line.textContent = issue.action === "fail"
        ? `${issue.partLabel} exceeds ${issue.genLabel}'s ${issue.max.toLocaleString()}-${issue.unit} limit by ${issue.excess.toLocaleString()}.`
        : `${issue.partLabel} exceeds ${issue.genLabel}'s ${issue.max.toLocaleString()}-${issue.unit} limit by ${issue.excess.toLocaleString()} and will truncate at send.`;
      limitsEl.appendChild(line);
    }
  }
  const renderBtn = cardState.el.querySelector(".stage1-card-render");
  if (renderBtn) {
    const count = cardState.selectedGens.size;
    const busy = cardState.rendering;
    if (cardState.kind === "describe") {
      const hasPending = cardState.entries.some((entry) => entry.status === "running");
      const layoutPending = !!cardState.layoutRequested && !cardState.layoutMap && !cardState.customSketch;
      const usesLayout = cardUsesDescribeLayoutSketch(cardState);
      const nonSketchSelected = usesLayout
        ? [...cardState.selectedGens].filter((key) => {
          const g = generators.find((item) => item.key === key);
          return g && !g.sketchCapable;
        })
        : [];
      const readyIncluded = cardState.entries.filter(
        (entry) => entry.included && entry.status === "ready" && String(entry.text || "").trim());
      const hasEmptyIncluded = cardState.entries.some(
        (entry) => entry.included && entry.status === "ready" && !String(entry.text || "").trim());
      renderBtn.disabled =
        busy || hasPending || layoutPending || count === 0 || hasEmptyIncluded
        || readyIncluded.length === 0 || nonSketchSelected.length > 0;
      const layoutTag = usesLayout ? " + layout map" : "";
      if (busy) {
        renderBtn.textContent = `Starting ${readyIncluded.length} visualization job${readyIncluded.length === 1 ? "" : "s"}…`;
      } else if (hasPending) {
        renderBtn.textContent = "Waiting for describers…";
      } else if (layoutPending) {
        renderBtn.textContent = "Waiting for Gemini 3.8 layout map…";
      } else if (nonSketchSelected.length > 0) {
        renderBtn.textContent = "Deselect non-sketch visualizers";
      } else if (hasEmptyIncluded) {
        renderBtn.textContent = "Included description is empty";
      } else if (readyIncluded.length === 0) {
        renderBtn.textContent = "Check at least 1 description to visualize";
      } else if (count === 0) {
        renderBtn.textContent = "Pick visualizer models to run";
      } else {
        renderBtn.textContent =
          `Visualize ${readyIncluded.length} description${readyIncluded.length === 1 ? "" : "s"} × ${count} model${count === 1 ? "" : "s"}${layoutTag}`;
      }
      for (const entry of cardState.entries) {
        const entryBtn = cardState.el.querySelector(
          `.stage1-describe-entry[data-entry-key="${CSS.escape(entry.key)}"] .stage1-describe-entry-viz`);
        if (entryBtn) {
          entryBtn.disabled =
            busy || entry.rendering || layoutPending || count === 0
            || entry.status !== "ready" || !String(entry.text || "").trim()
            || nonSketchSelected.length > 0;
        }
      }
      return;
    }
    const hasEmptyPart = isMultiPartSplitCard(cardState)
      && cardState.plan.images.some((part) => !String(part.prompt || "").trim());
    const hasEmptyRewrite = cardState.kind === "rewrite" && !String(cardState.rewriteText || "").trim();
    renderBtn.disabled = busy || count === 0 || hasEmptyPart || hasEmptyRewrite;
    if (busy) {
      renderBtn.textContent = cardState.kind === "split" && cardState.plan?.imageCount >= 2
        ? `Starting ${cardState.plan.imageCount} jobs…`
        : "Starting job…";
    } else if (hasEmptyPart) {
      renderBtn.textContent = "Fill every part prompt to render";
    } else if (hasEmptyRewrite) {
      renderBtn.textContent = "Rewrite prompt is empty";
    } else if (cardState.kind === "split" && cardState.plan?.imageCount >= 2) {
      renderBtn.textContent = count > 0
        ? `Render ${cardState.plan.imageCount} parts × ${count} model${count === 1 ? "" : "s"}`
        : "Pick image models to render";
    } else if (cardState.kind === "split" && cardState.plan?.imageCount === 1) {
      renderBtn.textContent = count > 0
        ? `Render unsplit × ${count} model${count === 1 ? "" : "s"}`
        : "Pick image models to render";
    } else {
      renderBtn.textContent = count > 0
        ? `Render × ${count} model${count === 1 ? "" : "s"}`
        : "Pick image models to render";
    }
  }
}

function refreshAllStage1CardPickers() {
  for (const cardState of stage1Cards) {
    if (cardState.status === "ready") {
      refreshStage1CardPicker(cardState);
    }
  }
}

function buildStage1SeriesArRow(cardState) {
  const row = document.createElement("div");
  row.className = "stage1-series-ar";

  const label = document.createElement("label");
  label.className = "stage1-series-ar-label";

  const heading = document.createElement("strong");
  heading.textContent = "Series AR";

  const select = document.createElement("select");
  select.className = "stage1-series-ar-select";
  select.setAttribute("aria-label", `Series aspect ratio for ${cardState.modelLabel}`);

  const hasImage = cardState.images.length > 0;
  const suggested = isKnownShapeKey(cardState.plan?.suggestedShape)
    ? cardState.plan.suggestedShape
    : null;
  for (const entry of stage1AvailableShapes()) {
    const opt = document.createElement("option");
    opt.value = entry.key;
    const baseLabel = stage1ShapeLabel(entry.key, hasImage);
    opt.textContent = !hasImage && suggested && suggested !== "auto" && entry.key === suggested
      ? `${baseLabel} (suggested)`
      : baseLabel;
    select.appendChild(opt);
  }
  select.value = effectiveShapeForCard(cardState);

  const note = document.createElement("span");
  note.className = "stage1-series-ar-note";
  note.textContent = seriesShapeNoteText(cardState);

  select.addEventListener("change", () => {
    cardState.selectedShape = select.value;
    cardState.shapeCustomized = true;
    note.textContent = seriesShapeNoteText(cardState);
    refreshStage1CardPicker(cardState);
    saveStage1TraySnapshot();
  });

  label.append(heading, select);
  row.append(label, note);
  return row;
}

function buildStage1DescribeArRow(cardState) {
  const row = document.createElement("div");
  row.className = "stage1-series-ar stage1-describe-ar";

  const label = document.createElement("label");
  label.className = "stage1-series-ar-label";

  const heading = document.createElement("strong");
  heading.textContent = "Visualizer AR";

  const select = document.createElement("select");
  select.className = "stage1-series-ar-select";
  select.setAttribute("aria-label", `Visualizer aspect ratio for describe job ${cardState.describeJobId || ""}`);

  for (const entry of stage1AvailableShapes()) {
    const opt = document.createElement("option");
    opt.value = entry.key;
    opt.textContent = stage1ShapeLabel(entry.key, false);
    select.appendChild(opt);
  }
  select.value = effectiveShapeForCard(cardState);

  const note = document.createElement("span");
  note.className = "stage1-series-ar-note";
  note.textContent = "Text-only visualization (input image stays on describe step only)";

  select.addEventListener("change", () => {
    cardState.selectedShape = select.value;
    cardState.shapeCustomized = true;
    refreshStage1CardPicker(cardState);
    saveStage1TraySnapshot();
  });

  label.append(heading, select);
  row.append(label, note);
  return row;
}

function buildStage1ChildPicker(cardState) {
  const picker = document.createElement("div");
  picker.className = "stage1-child-picker";

  if (isMultiPartSplitCard(cardState)) {
    picker.appendChild(buildStage1SeriesArRow(cardState));
  } else if (cardState.kind === "describe") {
    picker.appendChild(buildStage1DescribeArRow(cardState));
  }

  const head = document.createElement("div");
  head.className = "stage1-child-head";

  const countLabel = document.createElement("strong");
  countLabel.className = "stage1-child-count";
  head.appendChild(countLabel);

  const quick = document.createElement("div");
  quick.className = "stage1-child-quick";

  const syncBtn = document.createElement("button");
  syncBtn.type = "button";
  syncBtn.textContent = "sync from composer";
  syncBtn.addEventListener("click", () => {
    cardState.selectedGens = new Set(
      checkedGeneratorKeys().filter((key) => !isDescribeGenKey(key)));
    refreshStage1CardPicker(cardState);
    saveStage1TraySnapshot();
  });

  const sotaBtn = document.createElement("button");
  sotaBtn.type = "button";
  sotaBtn.textContent = "SOTA";
  sotaBtn.addEventListener("click", () => {
    const sotaKeys = generators
      .filter((g) => g.kind !== "describe" && g.available && g.sota)
      .map((g) => g.key);
    cardState.selectedGens = new Set(sotaKeys);
    refreshStage1CardPicker(cardState);
    saveStage1TraySnapshot();
  });

  const noneBtn = document.createElement("button");
  noneBtn.type = "button";
  noneBtn.textContent = "none";
  noneBtn.addEventListener("click", () => {
    cardState.selectedGens.clear();
    refreshStage1CardPicker(cardState);
    saveStage1TraySnapshot();
  });

  quick.append(syncBtn, sotaBtn, noneBtn);
  head.appendChild(quick);

  const list = document.createElement("div");
  list.className = "stage1-gen-list";

  const limits = document.createElement("div");
  limits.className = "stage1-card-limits";
  limits.hidden = true;

  picker.append(head, list, limits);
  cardState.pickerHost = picker;
  return picker;
}

function currentOutputOptions(includeN) {
  const names = includeN
    ? ["shape", "detail", "quality", "moderation", "n"]
    : ["shape", "detail", "quality", "moderation"];
  return Object.fromEntries(names.map((name) => [name, el(`opt-${name}`).value]));
}

async function renderStage1Card(cardState, { auto = false } = {}) {
  if (cardState.kind === "describe") {
    await renderStage1DescribeCard(cardState, { auto });
    return;
  }
  if (cardState.rendering || cardState.status !== "ready") return;
  const gens = [...cardState.selectedGens];
  if (!gens.length) return;
  const user = currentUsername();
  if (!user) {
    setStage1CardActionStatus(cardState, "Choose a username first, at the top of the page.", "error");
    return;
  }
  cardState.rendering = true;
  setStage1CardActionStatus(
    cardState,
    auto ? `Auto-rendering to ${gens.map(genLabel).join(", ")}…` : "",
    auto ? "done" : "");
  refreshStage1CardRenderState(cardState);

  const optsFor = (includeN) => {
    if (auto && cardState.capturedOptions) {
      const names = includeN
        ? ["shape", "detail", "quality", "moderation", "n"]
        : ["shape", "detail", "quality", "moderation"];
      return Object.fromEntries(names.map((name) => [name, cardState.capturedOptions[name]]));
    }
    return currentOutputOptions(includeN);
  };

  try {
    if (cardState.kind === "split" && cardState.plan?.imageCount >= 2) {
      const splitOpts = { ...optsFor(false), shape: effectiveShapeForCard(cardState) };
      const form = new FormData();
      form.append("prompt", cardState.sourcePrompt);
      form.append("user", user);
      form.append("generators", gens.join(","));
      for (const [name, value] of Object.entries(splitOpts)) {
        form.append(name, value);
      }
      form.append("n", "1");
      form.append("generatorExtraTexts", JSON.stringify(generatorExtraTextsFor(gens)));
      form.append("splitExchangeId", cardState.plan.exchangeId);
      const editedParts = splitCardHasPartEdits(cardState);
      if (editedParts) {
        form.append("splitEditedPrompts", JSON.stringify(cardState.plan.images.map((part) => part.prompt)));
      }
      if (cardState.sourceJobId) {
        form.append("splitSourceJobId", cardState.sourceJobId);
      }
      appendInputImages(form, cardState.images);
      const response = await fetch(apiUrl("api/jobs"), { method: "POST", body: form });
      if (response.status === 401) { location.reload(); return; }
      const parsed = await readApiResponse(response);
      if (!parsed.ok) {
        trackSubmitError({
          stage: "stage1_split",
          status: parsed.status,
          reason: parsed.code || "http_error",
          json: parsed.json,
          hasImage: cardState.images.length > 0,
          shape: splitOpts.shape || "auto",
          genCount: gens.length,
        });
        const err = new Error(parsed.error || `HTTP ${parsed.status}`);
        err._submitTelemetryTracked = true;
        throw err;
      }
      const body = parsed.data;
      if (user === currentUsername() && cardState.revision !== null) {
        promptRewrites.submitted(cardState.rawPrompt || cardState.sourcePrompt, cardState.revision);
      }
      for (const job of body.jobs) {
        ownedJobIds.add(job.id);
        addJobCard(
          job.id,
          cardState.plan.images[job.split.index - 1].prompt,
          gens,
          cardState.images.length > 0,
          Date.now(),
          cardState.images.length,
          {
            user: body.user || user,
            originalUser: body.originalUser || body.user || user,
            ownerId: body.ownerId || "",
            canHide: authInfo.localVisibilityManagement === true || !!authInfo.user,
            split: job.split,
          });
      }
      const shapeTag = splitOpts.shape && splitOpts.shape !== "auto"
        ? ` · ${stage1ShapeLabel(splitOpts.shape, cardState.images.length > 0)}`
        : "";
      trackTelemetry("stage1.card_action", {
        mode: "split",
        action: auto ? "auto_render" : "render",
        genCount: gens.length,
        parts: body.jobs.length,
        shape: splitOpts.shape || "auto",
        edited: editedParts,
      });
      cardState.renderHistory.push(
        `${body.jobs.length} parts${shapeTag} × ${gens.map(genLabel).join(", ")}`);
      setStage1CardActionStatus(
        cardState,
        auto
          ? `Auto-started ${body.jobs.length} jobs${shapeTag} (${gens.map(genLabel).join(", ")}).`
          : `Started ${body.jobs.length} jobs${shapeTag} (${gens.map(genLabel).join(", ")}). Pick other image models to render again, or Bail.`,
        "done");
    } else {
      const promptText = cardState.kind === "rewrite"
        ? cardState.rewriteText.trim()
        : cardState.sourcePrompt.trim();
      if (!promptText) {
        throw new Error("Prompt is empty.");
      }
      const form = new FormData();
      form.append("prompt", promptText);
      form.append("user", user);
      form.append("generators", gens.join(","));
      for (const [name, value] of Object.entries(optsFor(true))) {
        form.append(name, value);
      }
      form.append("generatorExtraTexts", JSON.stringify(generatorExtraTextsFor(gens)));
      if (cardState.kind === "rewrite" && cardState.exchangeId) {
        form.append("rewriteExchangeId", cardState.exchangeId);
        if (cardState.isVisualTest) {
          form.append("autoRetrospective", cardState.visualConfig?.autoRetrospective === false ? "false" : "true");
        }
        if (cardState.batchId && cardState.batchCount >= 2 && cardState.batchIndex >= 1) {
          form.append("rewriteGroupId", cardState.batchId);
          form.append("rewriteGroupIndex", String(cardState.batchIndex));
          form.append("rewriteGroupCount", String(cardState.batchCount));
        }
      }
      appendInputImages(form, cardState.images);
      const response = await fetch(apiUrl("api/jobs"), { method: "POST", body: form });
      if (response.status === 401) { location.reload(); return; }
      const parsed = await readApiResponse(response);
      if (!parsed.ok) {
        trackSubmitError({
          stage: cardState.kind === "rewrite" ? "stage1_rewrite" : "stage1_split",
          status: parsed.status,
          reason: parsed.code || "http_error",
          json: parsed.json,
          hasImage: cardState.images.length > 0,
          shape: effectiveShapeForCard(cardState),
          genCount: gens.length,
        });
        const err = new Error(parsed.error || `HTTP ${parsed.status}`);
        err._submitTelemetryTracked = true;
        throw err;
      }
      const body = parsed.data;
      ownedJobIds.add(body.id);
      addJobCard(
        body.id,
        promptText,
        gens,
        cardState.images.length > 0,
        Date.now(),
        cardState.images.length,
        {
          user: body.user || user,
          originalUser: body.originalUser || body.user || user,
          ownerId: body.ownerId || "",
          canHide: authInfo.localVisibilityManagement === true || !!authInfo.user,
          rewrite: body.rewrite || null,
        });
      trackTelemetry("stage1.card_action", {
        mode: cardState.kind,
        action: auto ? "auto_render" : "render",
        genCount: gens.length,
        parts: 1,
      });
      cardState.lastJobId = body.id;
      cardState.renderHistory.push(`1 job × ${gens.map(genLabel).join(", ")}`);
      const unsplitNote = cardState.kind === "split" ? "Model recommended 1 image; auto-started unsplit job" : "Auto-started job";
      setStage1CardActionStatus(
        cardState,
        auto
          ? `${unsplitNote} (${gens.map(genLabel).join(", ")}).`
          : `Started job for ${gens.map(genLabel).join(", ")}. Pick other image models to render again, or Bail.`,
        "done",
        body.id);
    }
  } catch (error) {
    if (!error?._submitTelemetryTracked) {
      trackSubmitError({
        stage: cardState.kind === "rewrite" ? "stage1_rewrite" : "stage1_split",
        status: 0,
        reason: "network_error",
        json: false,
        hasImage: cardState.images.length > 0,
        shape: effectiveShapeForCard(cardState),
        genCount: gens.length,
      });
    }
    setStage1CardActionStatus(
      cardState,
      `Could not start jobs: ${error.message || error}`,
      "error");
  } finally {
    cardState.rendering = false;
    refreshStage1CardRenderState(cardState);
  }
}

function setStage1CardActionStatus(cardState, text, mode, jobId = "") {
  cardState.actionStatus = text ? { text, mode: mode || "", jobId: jobId || "" } : null;
  const statusEl = cardState.el?.querySelector(".stage1-card-action-status");
  if (!statusEl) return;
  statusEl.replaceChildren();
  if (text) statusEl.append(document.createTextNode(text));
  if (jobId) {
    const jumpBtn = document.createElement("button");
    jumpBtn.type = "button";
    jumpBtn.className = "stage1-card-jump-job";
    jumpBtn.textContent = "view in feed";
    jumpBtn.addEventListener("click", () => {
      const target = el(`job-${jobId}`);
      if (target) {
        (target.closest(".rewrite-group") || target.closest(".describe-viz-group") || target)
          .scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    });
    statusEl.append(document.createTextNode(" "), jumpBtn);
  }
  statusEl.dataset.mode = mode || "";
  statusEl.hidden = !text;
}

function updateStage1DescribeCardBadge(cardState) {
  const badge = cardState.el?.querySelector(":scope > .stage1-card-head > .stage1-card-badge");
  if (!badge) return;
  const entries = cardState.entries || [];
  const total = entries.length;
  const done = entries.filter((entry) => entry.status !== "running").length;
  const ready = entries.filter((entry) => entry.status === "ready").length;
  const edited = entries.filter((entry) => entry.status === "ready" && entry.text !== entry.originalText).length;
  if (cardState.status === "running") {
    const secs = Math.floor((Date.now() - cardState.startedAt) / 1000);
    badge.textContent = `${done}/${total} described · ${secs} s`;
  } else if (cardState.status === "ready") {
    badge.textContent = edited > 0
      ? `${ready}/${total} description${total === 1 ? "" : "s"} · ${edited} edited`
      : `${ready}/${total} description${total === 1 ? "" : "s"}`;
  } else {
    badge.textContent = "Failed";
  }
}

function buildDescribeEntryElement(cardState, entry) {
  const box = document.createElement("div");
  box.className = "stage1-describe-entry";
  box.dataset.entryKey = entry.key;
  box.dataset.status = entry.status;

  const head = document.createElement("div");
  head.className = "stage1-describe-entry-head";

  const titleWrap = document.createElement("label");
  titleWrap.className = "stage1-describe-entry-title";
  if (entry.status === "ready") {
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.className = "stage1-describe-entry-include";
    cb.checked = entry.included !== false;
    cb.setAttribute("aria-label", `Include ${entry.label} when visualizing all`);
    cb.addEventListener("change", () => {
      entry.included = cb.checked;
      box.classList.toggle("excluded", !entry.included);
      refreshStage1CardPicker(cardState);
      saveStage1TraySnapshot();
    });
    titleWrap.appendChild(cb);
  }
  const nameSpan = document.createElement("strong");
  nameSpan.textContent = `2. ${entry.label}`;
  titleWrap.appendChild(nameSpan);
  if (entry.key === "describe-ideogram") {
    const fixedNote = document.createElement("span");
    fixedNote.className = "stage1-describe-entry-fixed";
    fixedNote.textContent = "(fixed captioner)";
    titleWrap.appendChild(fixedNote);
  }

  const meta = document.createElement("div");
  meta.className = "stage1-part-meta";
  if (entry.status === "running") {
    const waitBadge = document.createElement("span");
    waitBadge.className = "stage1-describe-entry-state";
    waitBadge.textContent = "Describing…";
    meta.appendChild(waitBadge);
  } else if (entry.status === "error") {
    const errBadge = document.createElement("span");
    errBadge.className = "stage1-describe-entry-state error";
    errBadge.textContent = "Failed";
    meta.appendChild(errBadge);
  } else {
    const originalText = typeof entry.originalText === "string" ? entry.originalText : entry.text;
    const isModified = entry.text !== originalText;
    const charsBadge = document.createElement("span");
    charsBadge.className = "stage1-describe-entry-chars";
    charsBadge.textContent = `${entry.text.length.toLocaleString()} chars`;
    const editedTag = document.createElement("span");
    editedTag.className = "stage1-rewrite-edited-badge";
    editedTag.textContent = "edited";
    editedTag.hidden = !isModified;
    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "stage1-part-reset";
    resetBtn.textContent = "reset";
    resetBtn.title = `Restore ${entry.label}'s exact description`;
    resetBtn.hidden = !isModified;
    const useBtn = document.createElement("button");
    useBtn.type = "button";
    useBtn.className = "stage1-describe-entry-use";
    useBtn.textContent = "use in prompt";
    useBtn.title = `Load ${entry.label}'s description into the main prompt box`;
    useBtn.addEventListener("click", () => {
      if (typeof MultiImageTextEntry !== "undefined") {
        MultiImageTextEntry.replace(promptBox, entry.text);
      } else {
        promptBox.value = entry.text;
      }
      if (typeof clearPromptAdviceLink === "function") clearPromptAdviceLink();
      updatePromptLimitNotice?.();
      trackTelemetry("stage1.card_action", { mode: "describe", action: "use_in_composer" });
      setStage1CardActionStatus(cardState, `Loaded ${entry.label}'s description into the prompt box.`, "done");
      promptBox.focus();
    });
    const vizBtn = document.createElement("button");
    vizBtn.type = "button";
    vizBtn.className = "stage1-describe-entry-viz";
    vizBtn.textContent = "visualize";
    vizBtn.title = `Render only ${entry.label}'s description (text-only) to the chosen visualizer model(s)`;
    vizBtn.addEventListener("click", () => { void visualizeDescribeEntry(cardState, entry); });
    meta.append(charsBadge, editedTag, resetBtn, useBtn, vizBtn);
  }
  head.append(titleWrap, meta);
  box.appendChild(head);

  box.classList.toggle("excluded", entry.status === "ready" && entry.included === false);

  if (entry.status === "running") {
    const waiting = document.createElement("p");
    waiting.className = "stage1-describe-entry-wait";
    waiting.textContent = `Waiting for ${entry.label}…`;
    box.appendChild(waiting);
    return box;
  }
  if (entry.status === "error") {
    const errP = document.createElement("p");
    errP.className = "stage1-describe-entry-err";
    errP.textContent = entry.error || "Describe failed.";
    box.appendChild(errP);
    return box;
  }

  const textarea = document.createElement("textarea");
  textarea.className = "stage1-describe-entry-text";
  textarea.rows = 3;
  textarea.value = entry.text;
  textarea.setAttribute("aria-label", `Description from ${entry.label}`);
  const charsBadge = box.querySelector(".stage1-describe-entry-chars");
  const editedTag = box.querySelector(".stage1-rewrite-edited-badge");
  const resetBtn = box.querySelector(".stage1-part-reset");
  const originalText = typeof entry.originalText === "string" ? entry.originalText : entry.text;
  const syncEdit = () => {
    entry.text = textarea.value;
    const modified = entry.text !== originalText;
    if (charsBadge) charsBadge.textContent = `${entry.text.length.toLocaleString()} chars`;
    if (editedTag) editedTag.hidden = !modified;
    if (resetBtn) resetBtn.hidden = !modified;
    updateStage1DescribeCardBadge(cardState);
    refreshStage1CardPicker(cardState);
    saveStage1TraySnapshot();
  };
  textarea.addEventListener("input", syncEdit);
  resetBtn?.addEventListener("click", () => {
    textarea.value = originalText;
    syncEdit();
    textarea.focus();
  });
  box.appendChild(textarea);

  const commentsText = typeof entry.comments === "string"
    ? entry.comments.trim()
    : (Array.isArray(entry.comments) ? entry.comments.join(" · ").trim() : "");
  if (commentsText) {
    const commentsP = document.createElement("p");
    commentsP.className = "stage1-describe-entry-comments";
    commentsP.textContent = `Notes: ${commentsText}`;
    box.appendChild(commentsP);
  }
  return box;
}

function buildDescribeEntriesFromApi(apiData, inputIndex, editedTextsByKey, excludedKeys) {
  const excludedSet = new Set(Array.isArray(excludedKeys) ? excludedKeys : []);
  const editedMap = editedTextsByKey && typeof editedTextsByKey === "object" ? editedTextsByKey : {};
  const entries = [];
  for (const item of apiData.items || []) {
    const textItem = Array.isArray(item.texts)
      ? item.texts.find((t) => t.inputIndex === inputIndex)
      : null;
    const isPending = !apiData.done && !item.ok && (!item.texts || item.texts.length === 0)
      && item.error === "Waiting for description...";
    if (isPending) {
      entries.push({
        key: item.key,
        label: item.label || genLabel(item.key),
        status: "running",
        text: "",
        originalText: "",
        comments: "",
        error: "",
        included: true,
        rendering: false,
        renderedCount: 0,
        lastVizJobId: "",
      });
    } else if (item.ok && textItem && typeof textItem.text === "string" && textItem.text.trim()) {
      const original = textItem.text;
      const edited = typeof editedMap[item.key] === "string" ? editedMap[item.key] : original;
      entries.push({
        key: item.key,
        label: item.label || genLabel(item.key),
        status: "ready",
        text: edited,
        originalText: original,
        comments: typeof textItem.comments === "string" ? textItem.comments.trim() : "",
        error: "",
        included: !excludedSet.has(item.key),
        rendering: false,
        renderedCount: 0,
        lastVizJobId: "",
      });
    } else {
      entries.push({
        key: item.key,
        label: item.label || genLabel(item.key),
        status: "error",
        text: "",
        originalText: "",
        comments: "",
        error: item.error || "No description recorded for this image.",
        included: false,
        rendering: false,
        renderedCount: 0,
        lastVizJobId: "",
      });
    }
  }
  return entries;
}

function findApiLayoutMap(apiData, inputIndex) {
  const list = Array.isArray(apiData?.layoutMaps) ? apiData.layoutMaps : [];
  const raw = list.find((m) => Number(m.inputIndex) === Number(inputIndex)) || null;
  if (!raw) return null;
  if (!raw.ok) {
    return { ok: false, error: raw.error || "Gemini 3.8 layout map failed." };
  }
  return {
    ok: true,
    error: "",
    summary: raw.summary || "",
    sourceWidth: raw.sourceWidth || 512,
    sourceHeight: raw.sourceHeight || 512,
    regions: Array.isArray(raw.regions) ? raw.regions : [],
    sketchLegend: raw.sketchLegend || buildLayoutLegendFallbackFromRegions(raw.regions, raw.summary || ""),
    sketchUrl: raw.sketchUrl || `api/jobs/${encodeURIComponent(apiData.jobId)}/layout-map-sketch/${Number(inputIndex) || 0}`,
  };
}

function createDescribeCardStateFromApi(apiData, {
  inputIndex = 0,
  initialGens = null,
  selectedShape = "auto",
  editedTextsByKey = null,
  excludedKeys = null,
  autoRender = false,
  capturedOptions = null,
  layoutEnabled = undefined,
} = {}) {
  const inputCount = Math.max(1, Number(apiData.inputCount) || 1);
  const clampedIdx = Math.min(Math.max(0, Number(inputIndex) || 0), inputCount - 1);
  const resolvedGens = Array.isArray(initialGens)
    ? initialGens.filter((key) => !isDescribeGenKey(key))
    : checkedGeneratorKeys().filter((key) => !isDescribeGenKey(key));
  const entries = buildDescribeEntriesFromApi(apiData, clampedIdx, editedTextsByKey, excludedKeys);
  const layoutMap = findApiLayoutMap(apiData, clampedIdx);
  const hasRunning = entries.some((entry) => entry.status === "running");
  const hasReady = entries.some((entry) => entry.status === "ready");
  return {
    id: `s1-${++stage1CardSeq}`,
    kind: "describe",
    describeJobId: apiData.jobId || "",
    sourceInputIndex: clampedIdx,
    inputCount,
    apiData,
    user: currentUsername(),
    instruction: apiData.prompt || "",
    imageMeta: null,
    describeKeys: entries.map((entry) => entry.key),
    entries,
    layoutRequested: false,
    layoutMap,
    customSketch: null,
    layoutEnabled: typeof layoutEnabled === "boolean" ? layoutEnabled : Boolean(layoutMap?.ok),
    status: hasRunning ? "running" : (hasReady ? "ready" : "error"),
    selectedGens: new Set(resolvedGens),
    autoRender: !!autoRender,
    autoVisualized: false,
    capturedOptions: capturedOptions || null,
    requestedShape: "auto",
    selectedShape: isKnownShapeKey(selectedShape) ? selectedShape : "auto",
    shapeCustomized: selectedShape && selectedShape !== "auto",
    error: null,
    rendering: false,
    renderHistory: [],
    actionStatus: null,
    startedAt: Date.now(),
    controller: null,
    timer: 0,
    el: null,
    pickerHost: null,
  };
}

function replaceCardCustomSketch(cardState, next) {
  if (cardState.customSketch?.previewUrl) {
    URL.revokeObjectURL(cardState.customSketch.previewUrl);
  }
  if (!next || !next.file) {
    cardState.customSketch = null;
  } else {
    cardState.customSketch = {
      file: next.file,
      state: next.state,
      legendParagraph: next.legendParagraph || "",
      previewUrl: URL.createObjectURL(next.file),
    };
    cardState.layoutEnabled = true;
  }
}

async function openCardLayoutSketchEditor(cardState) {
  if (typeof window.openSketchEditorForCallback !== "function") {
    throw new Error("Sketch editor is not loaded.");
  }
  if (cardState.customSketch?.file && cardState.customSketch?.state) {
    await window.openSketchEditorForCallback({
      blob: cardState.customSketch.file,
      state: cardState.customSketch.state,
      notice: "Editing your custom Stage-1 layout sketch. Attach Sketch to update it.",
      onAttach: (result) => {
        replaceCardCustomSketch(cardState, result);
        refreshDescribeLayoutBox(cardState);
        refreshStage1CardPicker(cardState);
        saveStage1TraySnapshot();
      },
    });
    return;
  }
  if (cardState.layoutMap?.ok && cardState.layoutMap.sketchUrl) {
    const resp = await fetch(apiUrl(cardState.layoutMap.sketchUrl));
    if (!resp.ok) {
      throw new Error(`Could not load Gemini layout sketch (HTTP ${resp.status}).`);
    }
    const blob = await resp.blob();
    const state = buildSketchStateFromLayoutMap(cardState.layoutMap);
    await window.openSketchEditorForCallback({
      blob,
      state,
      notice: "Editing Gemini 3.8 Flash layout map. Attach Sketch to use your edited version.",
      onAttach: (result) => {
        replaceCardCustomSketch(cardState, result);
        refreshDescribeLayoutBox(cardState);
        refreshStage1CardPicker(cardState);
        saveStage1TraySnapshot();
      },
    });
    return;
  }
  await window.openSketchEditorForCallback({
    width: cardState.imageMeta?.width || 0,
    height: cardState.imageMeta?.height || 0,
    notice: "Draw colored regions to lay out the visualized scene. Attach Sketch to use it with sketch-capable visualizers.",
    onAttach: (result) => {
      replaceCardCustomSketch(cardState, result);
      refreshDescribeLayoutBox(cardState);
      refreshStage1CardPicker(cardState);
      saveStage1TraySnapshot();
    },
  });
}

function buildDescribeLayoutBox(cardState) {
  const box = document.createElement("div");
  box.className = "stage1-describe-layout-box";

  if (cardState.customSketch) {
    const head = document.createElement("div");
    head.className = "stage1-describe-layout-head";
    const label = document.createElement("label");
    label.className = "stage1-describe-layout-send-label";
    const toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.className = "stage1-describe-layout-send";
    toggle.checked = !!cardState.layoutEnabled;
    toggle.addEventListener("change", () => {
      cardState.layoutEnabled = toggle.checked;
      refreshDescribeLayoutBox(cardState);
      refreshStage1CardPicker(cardState);
      saveStage1TraySnapshot();
    });
    const span = document.createElement("span");
    span.textContent = "Send custom sketch map to visualizer (sketch-capable only)";
    label.append(toggle, span);
    head.appendChild(label);

    const actions = document.createElement("div");
    actions.className = "stage1-describe-layout-actions";
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "stage1-describe-layout-edit";
    editBtn.textContent = "Edit in sketch editor";
    editBtn.addEventListener("click", () => {
      openCardLayoutSketchEditor(cardState).catch((err) => {
        setStage1CardActionStatus(cardState, `Sketch editor failed: ${err.message || err}`, "error");
      });
    });
    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "stage1-describe-layout-reset";
    resetBtn.textContent = cardState.layoutMap?.ok ? "Reset to Gemini map" : "Remove custom sketch";
    resetBtn.addEventListener("click", () => {
      replaceCardCustomSketch(cardState, null);
      if (!cardState.layoutMap?.ok) cardState.layoutEnabled = false;
      else cardState.layoutEnabled = true;
      refreshDescribeLayoutBox(cardState);
      refreshStage1CardPicker(cardState);
      saveStage1TraySnapshot();
    });
    actions.append(editBtn, resetBtn);
    head.appendChild(actions);
    box.appendChild(head);

    const preview = document.createElement("div");
    preview.className = "stage1-describe-layout-preview";
    const img = document.createElement("img");
    img.src = cardState.customSketch.previewUrl;
    img.alt = "Custom layout sketch map";
    preview.appendChild(img);

    const chips = document.createElement("div");
    chips.className = "stage1-describe-layout-regions";
    const meanings = Array.isArray(cardState.customSketch.state?.meanings)
      ? cardState.customSketch.state.meanings
      : [];
    meanings.forEach((meaning, idx) => {
      if (!meaning) return;
      const chip = document.createElement("span");
      chip.className = "stage1-layout-region-chip";
      const dot = document.createElement("span");
      dot.className = "stage1-layout-swatch";
      dot.style.background = Stage1LayoutPalette[idx]?.hex || "#888";
      const txt = document.createElement("span");
      txt.textContent = meaning;
      chip.append(dot, txt);
      chips.appendChild(chip);
    });
    preview.appendChild(chips);
    box.appendChild(preview);
    return box;
  }

  if (cardState.layoutRequested && !cardState.layoutMap) {
    const waitLine = document.createElement("p");
    waitLine.className = "stage1-describe-layout-status";
    waitLine.textContent = "Running Gemini 3.8 Flash layout map…";
    box.appendChild(waitLine);
    return box;
  }

  if (cardState.layoutMap && !cardState.layoutMap.ok) {
    const errRow = document.createElement("div");
    errRow.className = "stage1-describe-layout-head";
    const errText = document.createElement("span");
    errText.className = "stage1-describe-layout-error";
    errText.textContent = `Gemini 3.8 layout map failed: ${cardState.layoutMap.error}`;
    const drawBtn = document.createElement("button");
    drawBtn.type = "button";
    drawBtn.className = "stage1-describe-layout-draw";
    drawBtn.textContent = "Sketch layout map";
    drawBtn.addEventListener("click", () => {
      openCardLayoutSketchEditor(cardState).catch((err) => {
        setStage1CardActionStatus(cardState, `Sketch editor failed: ${err.message || err}`, "error");
      });
    });
    errRow.append(errText, drawBtn);
    box.appendChild(errRow);
    return box;
  }

  if (cardState.layoutMap?.ok) {
    const head = document.createElement("div");
    head.className = "stage1-describe-layout-head";
    const label = document.createElement("label");
    label.className = "stage1-describe-layout-send-label";
    const toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.className = "stage1-describe-layout-send";
    toggle.checked = !!cardState.layoutEnabled;
    toggle.addEventListener("change", () => {
      cardState.layoutEnabled = toggle.checked;
      refreshDescribeLayoutBox(cardState);
      refreshStage1CardPicker(cardState);
      saveStage1TraySnapshot();
    });
    const span = document.createElement("span");
    span.textContent = "Send Gemini 3.8 layout map to visualizer (sketch-capable only)";
    label.append(toggle, span);
    head.appendChild(label);

    const actions = document.createElement("div");
    actions.className = "stage1-describe-layout-actions";
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "stage1-describe-layout-edit";
    editBtn.textContent = "Edit in sketch editor";
    editBtn.addEventListener("click", () => {
      openCardLayoutSketchEditor(cardState).catch((err) => {
        setStage1CardActionStatus(cardState, `Sketch editor failed: ${err.message || err}`, "error");
      });
    });
    actions.appendChild(editBtn);
    head.appendChild(actions);
    box.appendChild(head);

    const preview = document.createElement("div");
    preview.className = "stage1-describe-layout-preview";
    const img = document.createElement("img");
    img.src = apiUrl(cardState.layoutMap.sketchUrl);
    img.alt = "Clean 8-color Gemini 3.8 layout map";
    preview.appendChild(img);

    const meta = document.createElement("div");
    meta.className = "stage1-describe-layout-meta";
    if (cardState.layoutMap.summary) {
      const sum = document.createElement("p");
      sum.className = "stage1-describe-layout-summary";
      sum.textContent = cardState.layoutMap.summary;
      meta.appendChild(sum);
    }
    const chips = document.createElement("div");
    chips.className = "stage1-describe-layout-regions";
    (cardState.layoutMap.regions || []).forEach((region, idx) => {
      const chip = document.createElement("span");
      chip.className = "stage1-layout-region-chip";
      const dot = document.createElement("span");
      dot.className = "stage1-layout-swatch";
      dot.style.background = Stage1LayoutPalette[idx]?.hex || "#888";
      const txt = document.createElement("span");
      txt.textContent = region.label || `Region ${idx + 1}`;
      chip.append(dot, txt);
      chips.appendChild(chip);
    });
    meta.appendChild(chips);
    preview.appendChild(meta);
    box.appendChild(preview);
    return box;
  }

  const idleRow = document.createElement("div");
  idleRow.className = "stage1-describe-layout-head";
  const drawBtn = document.createElement("button");
  drawBtn.type = "button";
  drawBtn.className = "stage1-describe-layout-draw";
  drawBtn.textContent = "+ Sketch layout map";
  drawBtn.title = "Draw an 8-color spatial layout sketch to send alongside these descriptions";
  drawBtn.addEventListener("click", () => {
    openCardLayoutSketchEditor(cardState).catch((err) => {
      setStage1CardActionStatus(cardState, `Sketch editor failed: ${err.message || err}`, "error");
    });
  });
  const idleNote = document.createElement("span");
  idleNote.className = "stage1-describe-layout-idle-note";
  idleNote.textContent = "Optional: guide composition with a custom 8-color spatial sketch.";
  idleRow.append(drawBtn, idleNote);
  box.appendChild(idleRow);
  return box;
}

function refreshDescribeLayoutBox(cardState) {
  if (!cardState.el?.isConnected) return;
  const existing = cardState.el.querySelector(":scope > .stage1-card-body > .stage1-describe-layout-box");
  const next = buildDescribeLayoutBox(cardState);
  if (existing) existing.replaceWith(next);
  const note = cardState.el.querySelector(".stage1-describe-source-note");
  if (note) {
    note.textContent = cardUsesDescribeLayoutSketch(cardState)
      ? "Visualizations send each description plus the clean layout sketch without re-attaching the original image."
      : "Visualizations run text-only from each description without re-attaching this image.";
  }
}

function syncDescribeEntryDom(cardState, entryKey) {
  if (!cardState.el?.isConnected) return;
  const host = cardState.el.querySelector(":scope > .stage1-card-body > .stage1-describe-entries");
  const entry = cardState.entries.find((e) => e.key === entryKey);
  if (!host || !entry) {
    paintStage1DescribeCard(cardState);
    return;
  }
  const existing = [...host.children].find((node) => node.dataset.entryKey === entryKey);
  const nextNode = buildDescribeEntryElement(cardState, entry);
  if (existing) existing.replaceWith(nextNode);
  else host.appendChild(nextNode);
  cardState.el.dataset.status = cardState.status;
  updateStage1DescribeCardBadge(cardState);
  refreshStage1CardPicker(cardState);
}

function paintStage1DescribeCard(cardState) {
  const card = cardState.el;
  if (!card) return;
  card.dataset.status = cardState.status;
  card.dataset.kind = "describe";
  cardState.pickerHost = null;
  card.replaceChildren();

  const head = document.createElement("div");
  head.className = "stage1-card-head";

  const title = document.createElement("h4");
  title.className = "stage1-card-title";
  title.textContent = "Describe → Visualize";

  const badge = document.createElement("span");
  badge.className = "stage1-card-badge";

  const headRight = document.createElement("div");
  headRight.className = "stage1-card-head-actions";
  if (cardState.describeJobId && el(`job-${cardState.describeJobId}`)) {
    const viewJobBtn = document.createElement("button");
    viewJobBtn.type = "button";
    viewJobBtn.className = "stage1-card-retry";
    viewJobBtn.textContent = "view describe job";
    viewJobBtn.addEventListener("click", () => {
      el(`job-${cardState.describeJobId}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
    headRight.appendChild(viewJobBtn);
  }
  const bailBtn = document.createElement("button");
  bailBtn.type = "button";
  bailBtn.className = "stage1-card-bail";
  bailBtn.textContent = "Bail";
  bailBtn.title = "Discard this Describe step card";
  bailBtn.addEventListener("click", () => {
    trackTelemetry("stage1.card_action", {
      mode: "describe",
      action: "bail",
      rendered: cardState.renderHistory.length > 0,
    });
    removeStage1Card(cardState);
  });
  headRight.appendChild(bailBtn);

  head.append(title, badge, headRight);
  card.appendChild(head);
  updateStage1DescribeCardBadge(cardState);

  const sourceWrap = document.createElement("div");
  sourceWrap.className = "stage1-describe-card-source";
  if (cardState.describeJobId) {
    const thumbUrl = apiUrl(
      `api/jobs/${encodeURIComponent(cardState.describeJobId)}/images/input/${cardState.sourceInputIndex || 0}`);
    const thumbLink = document.createElement("a");
    thumbLink.className = "stage1-describe-source-thumb-link";
    thumbLink.href = thumbUrl;
    thumbLink.target = "_blank";
    thumbLink.rel = "noopener";
    thumbLink.title = "Open source input image";
    const thumbImg = document.createElement("img");
    thumbImg.className = "stage1-describe-source-thumb";
    thumbImg.src = `${thumbUrl}?thumb=1`;
    thumbImg.alt = "Source image sent to describers";
    thumbLink.appendChild(thumbImg);
    sourceWrap.appendChild(thumbLink);
  }

  const sourceText = document.createElement("div");
  sourceText.className = "stage1-describe-source-meta";
  const step1Line = document.createElement("div");
  step1Line.className = "stage1-describe-source-heading";
  const step1Strong = document.createElement("strong");
  step1Strong.textContent = cardState.inputCount >= 2
    ? `1. Source image (${cardState.sourceInputIndex + 1} of ${cardState.inputCount})`
    : "1. Source image";
  step1Line.appendChild(step1Strong);
  if (cardState.inputCount >= 2 && cardState.apiData) {
    const inputSelect = document.createElement("select");
    inputSelect.className = "stage1-describe-input-select";
    inputSelect.setAttribute("aria-label", "Choose described input image");
    for (let i = 0; i < cardState.inputCount; i++) {
      const opt = document.createElement("option");
      opt.value = String(i);
      opt.textContent = `Input image ${i + 1}`;
      inputSelect.appendChild(opt);
    }
    inputSelect.value = String(cardState.sourceInputIndex || 0);
    inputSelect.addEventListener("change", () => {
      const nextIdx = Number(inputSelect.value) || 0;
      cardState.sourceInputIndex = nextIdx;
      cardState.entries = buildDescribeEntriesFromApi(cardState.apiData, nextIdx, null, null);
      cardState.layoutMap = findApiLayoutMap(cardState.apiData, nextIdx);
      if (cardState.layoutMap?.ok && !cardState.customSketch) {
        cardState.layoutEnabled = true;
      }
      const hasReady = cardState.entries.some((e) => e.status === "ready");
      const hasRunning = cardState.entries.some((e) => e.status === "running");
      cardState.status = hasRunning ? "running" : (hasReady ? "ready" : "error");
      paintStage1DescribeCard(cardState);
      saveStage1TraySnapshot();
    });
    step1Line.appendChild(inputSelect);
  }
  const instrLine = document.createElement("p");
  instrLine.className = "stage1-describe-source-instr";
  const instrCollapsed = (cardState.instruction || "").replace(/\s+/g, " ").trim();
  const instrPreview = instrCollapsed.length > 180 ? `${instrCollapsed.slice(0, 180)}…` : instrCollapsed;
  instrLine.textContent = instrPreview ? `Instruction: ${instrPreview}` : "Instruction: (server default)";
  if (cardState.instruction) instrLine.title = cardState.instruction;
  const textOnlyNote = document.createElement("p");
  textOnlyNote.className = "stage1-describe-source-note";
  textOnlyNote.textContent = cardUsesDescribeLayoutSketch(cardState)
    ? "Visualizations send each description plus the clean layout sketch without re-attaching the original image."
    : "Visualizations run text-only from each description without re-attaching this image.";
  sourceText.append(step1Line, instrLine, textOnlyNote);
  sourceWrap.appendChild(sourceText);
  card.appendChild(sourceWrap);

  const body = document.createElement("div");
  body.className = "stage1-card-body";

  if (cardState.autoRender && cardState.status === "running" && cardState.selectedGens.size > 0) {
    const autoNote = document.createElement("p");
    autoNote.className = "stage1-card-auto-note";
    autoNote.textContent = cardUsesDescribeLayoutSketch(cardState)
      ? `Auto-visualize is on — will render each description + layout sketch to ${[...cardState.selectedGens].map(genLabel).join(", ")}.`
      : `Auto-visualize is on — will render each completed description (text-only) to ${[...cardState.selectedGens].map(genLabel).join(", ")}.`;
    body.appendChild(autoNote);
  }

  const entriesHost = document.createElement("div");
  entriesHost.className = "stage1-describe-entries";
  for (const entry of cardState.entries) {
    entriesHost.appendChild(buildDescribeEntryElement(cardState, entry));
  }
  body.appendChild(entriesHost);

  body.appendChild(buildDescribeLayoutBox(cardState));

  const picker = buildStage1ChildPicker(cardState);
  cardState.pickerHost = picker;
  body.appendChild(picker);

  const actions = document.createElement("div");
  actions.className = "stage1-card-actions";
  const renderBtn = document.createElement("button");
  renderBtn.type = "button";
  renderBtn.className = "stage1-card-render primary";
  renderBtn.addEventListener("click", () => renderStage1DescribeCard(cardState, { auto: false }));
  actions.appendChild(renderBtn);

  const actionStatus = document.createElement("span");
  actionStatus.className = "stage1-card-action-status";
  actionStatus.setAttribute("role", "status");
  actionStatus.hidden = true;
  actions.appendChild(actionStatus);
  body.appendChild(actions);

  card.appendChild(body);
  refreshStage1CardPicker(cardState);
  if (cardState.actionStatus) {
    setStage1CardActionStatus(
      cardState,
      cardState.actionStatus.text,
      cardState.actionStatus.mode,
      cardState.actionStatus.jobId);
  }
}

async function submitDescribeVisualizationJob({
  cardState,
  entry,
  gens,
  opts,
  user,
  groupId = "",
  groupIndex = 0,
  groupCount = 0,
}) {
  const usesLayout = cardUsesDescribeLayoutSketch(cardState);
  const layoutMode = !usesLayout
    ? ""
    : cardState.customSketch
      ? "custom-sketch"
      : "gemini-layout";
  const submittedPrompt = effectiveDescribeEntryPrompt(cardState, entry);
  const form = new FormData();
  form.append("prompt", submittedPrompt);
  form.append("user", user);
  form.append("generators", gens.join(","));
  for (const [name, value] of Object.entries(opts)) {
    form.append(name, value);
  }
  form.append("generatorExtraTexts", JSON.stringify(generatorExtraTextsFor(gens)));
  form.append("describeJobId", cardState.describeJobId);
  form.append("describeGenerator", entry.key);
  form.append("describeInputIndex", String(cardState.sourceInputIndex || 0));
  if (layoutMode) {
    form.append("describeLayoutMode", layoutMode);
  }
  if (layoutMode === "custom-sketch" && cardState.customSketch?.file) {
    form.append("images", cardState.customSketch.file, "sketch.png");
    form.append("sketchComposer", JSON.stringify({ ...cardState.customSketch.state, inputIndex: 0 }));
  }
  if (groupId) {
    form.append("describeGroupId", groupId);
    form.append("describeGroupIndex", String(groupIndex));
    form.append("describeGroupCount", String(groupCount));
  }
  const response = await fetch(apiUrl("api/jobs"), { method: "POST", body: form });
  if (response.status === 401) { location.reload(); return null; }
  const parsed = await readApiResponse(response);
  if (!parsed.ok) {
    trackSubmitError({
      stage: "stage1_describe_viz",
      status: parsed.status,
      reason: parsed.code || "http_error",
      json: parsed.json,
      hasImage: usesLayout,
      shape: opts.shape || "auto",
      genCount: gens.length,
    });
    const err = new Error(parsed.error || `HTTP ${parsed.status}`);
    err._submitTelemetryTracked = true;
    throw err;
  }
  const body = parsed.data;
  ownedJobIds.add(body.id);
  addJobCard(
    body.id,
    body.prompt || submittedPrompt,
    gens,
    usesLayout,
    Date.now(),
    usesLayout ? 1 : 0,
    {
      user: body.user || user,
      originalUser: body.originalUser || body.user || user,
      ownerId: body.ownerId || "",
      canHide: authInfo.localVisibilityManagement === true || !!authInfo.user,
      describeViz: body.describeViz || null,
    });
  entry.renderedCount = (entry.renderedCount || 0) + 1;
  entry.lastVizJobId = body.id;
  return body;
}

async function visualizeDescribeEntry(cardState, entry) {
  if (cardState.rendering || entry.rendering) return;
  if (entry.status !== "ready" || !String(entry.text || "").trim()) return;
  const gens = [...cardState.selectedGens];
  if (!gens.length) {
    setStage1CardActionStatus(cardState, "Pick at least one visualizer image model first.", "error");
    return;
  }
  const user = currentUsername();
  if (!user) {
    setStage1CardActionStatus(cardState, "Choose a username first, at the top of the page.", "error");
    return;
  }
  const shape = effectiveShapeForCard(cardState);
  const opts = { ...currentOutputOptions(true), shape };
  entry.rendering = true;
  refreshStage1CardRenderState(cardState);
  setStage1CardActionStatus(
    cardState,
    `Starting ${entry.label} visualization to ${gens.map(genLabel).join(", ")}…`,
    "done");
  try {
    const body = await submitDescribeVisualizationJob({ cardState, entry, gens, opts, user });
    if (!body) return;
    trackTelemetry("stage1.card_action", {
      mode: "describe",
      action: "render_one",
      genCount: gens.length,
      parts: 1,
      group: false,
    });
    cardState.lastJobId = body.id;
    cardState.renderHistory.push(`${entry.label} × ${gens.map(genLabel).join(", ")}`);
    setStage1CardActionStatus(
      cardState,
      `Started ${entry.label} visualization for ${gens.map(genLabel).join(", ")}.`,
      "done",
      body.id);
  } catch (error) {
    if (!error?._submitTelemetryTracked) {
      trackSubmitError({
        stage: "stage1_describe_viz",
        status: 0,
        reason: "network_error",
        json: false,
        hasImage: cardUsesDescribeLayoutSketch(cardState),
        shape: opts.shape || "auto",
        genCount: gens.length,
      });
    }
    setStage1CardActionStatus(cardState, `Could not start visualization: ${error.message || error}`, "error");
  } finally {
    entry.rendering = false;
    refreshStage1CardRenderState(cardState);
  }
}

async function renderStage1DescribeCard(cardState, { auto = false } = {}) {
  if (cardState.rendering) return;
  if (cardState.entries.some((entry) => entry.status === "running")) return;
  const readyEntries = cardState.entries.filter(
    (entry) => entry.included && entry.status === "ready" && String(entry.text || "").trim());
  if (!readyEntries.length) return;
  const gens = [...cardState.selectedGens];
  if (!gens.length) return;
  const user = currentUsername();
  if (!user) {
    setStage1CardActionStatus(cardState, "Choose a username first, at the top of the page.", "error");
    return;
  }
  if (auto) cardState.autoVisualized = true;
  const shape = effectiveShapeForCard(cardState);
  const opts = auto && cardState.capturedOptions
    ? { ...cardState.capturedOptions, shape }
    : { ...currentOutputOptions(true), shape };

  cardState.rendering = true;
  setStage1CardActionStatus(
    cardState,
    auto
      ? `Auto-visualizing ${readyEntries.length} description${readyEntries.length === 1 ? "" : "s"} to ${gens.map(genLabel).join(", ")}…`
      : `Starting ${readyEntries.length} visualization job${readyEntries.length === 1 ? "" : "s"}…`,
    auto ? "done" : "");
  refreshStage1CardRenderState(cardState);

  const useGroup = readyEntries.length >= 2;
  const groupId = useGroup ? generateRewriteBatchId() : "";
  const startedIds = [];
  try {
    for (let idx = 0; idx < readyEntries.length; idx++) {
      const entry = readyEntries[idx];
      const body = await submitDescribeVisualizationJob({
        cardState,
        entry,
        gens,
        opts,
        user,
        groupId,
        groupIndex: useGroup ? idx + 1 : 0,
        groupCount: useGroup ? readyEntries.length : 0,
      });
      if (!body) return;
      startedIds.push(body.id);
    }
    trackTelemetry("stage1.card_action", {
      mode: "describe",
      action: auto ? "auto_render" : "render",
      genCount: gens.length,
      parts: startedIds.length,
      group: useGroup,
    });
    cardState.lastJobId = startedIds[0] || cardState.lastJobId;
    cardState.renderHistory.push(`${startedIds.length} × ${gens.map(genLabel).join(", ")}`);
    setStage1CardActionStatus(
      cardState,
      auto
        ? `Auto-started ${startedIds.length} text-only visualization job${startedIds.length === 1 ? "" : "s"} (${gens.map(genLabel).join(", ")}).`
        : `Started ${startedIds.length} visualization job${startedIds.length === 1 ? "" : "s"} for ${gens.map(genLabel).join(", ")}.`,
      "done",
      startedIds[0] || "");
  } catch (error) {
    if (!error?._submitTelemetryTracked) {
      trackSubmitError({
        stage: "stage1_describe_viz",
        status: 0,
        reason: "network_error",
        json: false,
        hasImage: cardUsesDescribeLayoutSketch(cardState),
        shape: opts.shape || "auto",
        genCount: gens.length,
      });
    }
    const prefix = startedIds.length > 0
      ? `Started ${startedIds.length} of ${readyEntries.length} jobs before error: `
      : "Could not start visualization jobs: ";
    setStage1CardActionStatus(
      cardState,
      `${prefix}${error.message || error}`,
      "error",
      startedIds[0] || "");
  } finally {
    cardState.rendering = false;
    refreshStage1CardRenderState(cardState);
  }
}

function finalizeDescribeCardIfComplete(cardState) {
  const hasRunning = cardState.entries.some((entry) => entry.status === "running");
  const layoutPending = !!cardState.layoutRequested && !cardState.layoutMap && !cardState.customSketch;
  if (hasRunning || layoutPending) return;
  if (cardState.timer) {
    clearInterval(cardState.timer);
    cardState.timer = 0;
  }
  const readyCount = cardState.entries.filter((entry) => entry.status === "ready").length;
  cardState.status = readyCount > 0 ? "ready" : "error";
  if (cardState.el?.isConnected) {
    cardState.el.dataset.status = cardState.status;
    updateStage1DescribeCardBadge(cardState);
    cardState.el.querySelector(".stage1-card-auto-note")?.remove();
    refreshDescribeLayoutBox(cardState);
    refreshStage1CardPicker(cardState);
    updateStage1TrayHeader();
    if (cardState.status === "ready") saveStage1TraySnapshot();
  }
  trackTelemetry("stage1.card_done", {
    mode: "describe",
    describerCount: cardState.entries.length,
    readyCount,
    durMs: Math.max(0, Date.now() - cardState.startedAt),
  });
  const usesLayout = cardUsesDescribeLayoutSketch(cardState);
  const nonSketchSelected = usesLayout
    ? [...cardState.selectedGens].filter((key) => {
      const g = generators.find((item) => item.key === key);
      return g && !g.sketchCapable;
    })
    : [];
  if (cardState.status === "ready"
      && cardState.autoRender
      && !cardState.autoVisualized
      && cardState.renderHistory.length === 0
      && cardState.el?.isConnected) {
    if (cardState.selectedGens.size === 0) {
      cardState.autoVisualized = true;
      setStage1CardActionStatus(
        cardState,
        "Auto-visualize paused: select at least one visualizer image model below, then click Visualize.",
        "error");
    } else if (nonSketchSelected.length > 0) {
      cardState.autoVisualized = true;
      setStage1CardActionStatus(
        cardState,
        `Auto-visualize paused: layout map requires sketch-capable endpoints (${nonSketchSelected.map(genLabel).join(", ")} cannot accept sketches).`,
        "error");
    } else if (checkStage1CardPromptLimits(cardState).some((issue) => issue.action === "fail")) {
      cardState.autoVisualized = true;
      setStage1CardActionStatus(
        cardState,
        "Auto-visualize paused: a description exceeds a selected visualizer's limit. Adjust models or edit text below.",
        "error");
    } else {
      void renderStage1DescribeCard(cardState, { auto: true });
    }
  }
}

function hydrateDescribeLayoutMapFromApi(cardState) {
  if (!cardState.describeJobId || cardState._layoutHydrating) return;
  cardState._layoutHydrating = true;
  fetch(apiUrl(`api/jobs/${encodeURIComponent(cardState.describeJobId)}/describe-results`))
    .then((resp) => readApiResponse(resp))
    .then((parsed) => {
      if (!parsed.ok) return;
      const lm = findApiLayoutMap(parsed.data, cardState.sourceInputIndex || 0);
      if (!lm) return;
      cardState.layoutMap = lm;
      if (lm.ok && !cardState.customSketch) cardState.layoutEnabled = true;
      refreshDescribeLayoutBox(cardState);
      refreshStage1CardPicker(cardState);
      finalizeDescribeCardIfComplete(cardState);
    })
    .catch(() => {})
    .finally(() => {
      cardState._layoutHydrating = false;
    });
}

function syncStage1DescribeCardFromJobDom(cardState) {
  const jobCard = el(`job-${cardState.describeJobId}`);
  if (!jobCard) return;
  let updatedAny = false;
  for (const entry of cardState.entries) {
    if (entry.status !== "running") continue;
    const cell = jobCard.querySelector(`.cell[data-gen="${CSS.escape(entry.key)}"]`);
    if (!cell) continue;
    if (cell.dataset.state === "done") {
      const blocks = [...cell.querySelectorAll(".describe-result")];
      const block = blocks[cardState.sourceInputIndex || 0] || blocks[0];
      const textEl = block?.querySelector(".describe-text");
      const text = textEl ? textEl.textContent : "";
      if (text && text.trim()) {
        entry.status = "ready";
        entry.text = text;
        entry.originalText = text;
        entry.error = "";
        entry.included = true;
        updatedAny = true;
        syncDescribeEntryDom(cardState, entry.key);
      }
    } else if (cell.dataset.state === "error") {
      entry.status = "error";
      entry.error = cell.querySelector(".cell-status")?.textContent || "Describe failed.";
      entry.included = false;
      updatedAny = true;
      syncDescribeEntryDom(cardState, entry.key);
    }
  }
  if (cardState.layoutRequested && !cardState.layoutMap) {
    const layoutCell = jobCard.querySelector('.cell[data-gen="layout-map"]');
    if (layoutCell?.dataset.state === "done") {
      hydrateDescribeLayoutMapFromApi(cardState);
    } else if (layoutCell?.dataset.state === "error") {
      cardState.layoutMap = {
        ok: false,
        error: layoutCell.querySelector(".cell-status")?.textContent || "Gemini 3.8 layout map failed.",
      };
      refreshDescribeLayoutBox(cardState);
      refreshStage1CardPicker(cardState);
      updatedAny = true;
    }
  }
  if (jobCard.dataset.state === "done" || jobCard.dataset.state === "error") {
    for (const entry of cardState.entries) {
      if (entry.status === "running") {
        entry.status = "error";
        entry.error = "No description recorded before job finished.";
        entry.included = false;
        syncDescribeEntryDom(cardState, entry.key);
      }
    }
    if (cardState.layoutRequested && !cardState.layoutMap) {
      const layoutCell = jobCard.querySelector('.cell[data-gen="layout-map"]');
      if (layoutCell?.dataset.state === "done") {
        hydrateDescribeLayoutMapFromApi(cardState);
        return;
      }
      cardState.layoutMap = { ok: false, error: "Gemini 3.8 layout map did not complete." };
      refreshDescribeLayoutBox(cardState);
      refreshStage1CardPicker(cardState);
    }
    finalizeDescribeCardIfComplete(cardState);
  } else if (updatedAny) {
    saveStage1TraySnapshot();
  }
}

window.onStage1DescribeJobEvent = function onStage1DescribeJobEvent(jobId, evt) {
  if (!jobId || !evt) return;
  const matching = stage1Cards.filter((card) => card.kind === "describe" && card.describeJobId === jobId);
  if (!matching.length) return;
  for (const cardState of matching) {
    if (evt.type === "gen-result" && evt.gen === "layout-map" && cardState.layoutRequested) {
      if (evt.ok && Array.isArray(evt.layouts)) {
        const idx = cardState.sourceInputIndex || 0;
        const matched = evt.layouts.find((l) => Number(l.inputIndex) === idx) || (idx === 0 ? evt.layouts[0] : null);
        if (matched && Array.isArray(matched.regions) && matched.regions.length > 0) {
          cardState.layoutMap = {
            ok: true,
            error: "",
            summary: matched.summary || "",
            sourceWidth: matched.sourceWidth || 512,
            sourceHeight: matched.sourceHeight || 512,
            regions: matched.regions,
            sketchLegend: buildLayoutLegendFallbackFromRegions(matched.regions, matched.summary || ""),
            sketchUrl: `api/jobs/${encodeURIComponent(cardState.describeJobId)}/layout-map-sketch/${idx}`,
          };
          if (!cardState.customSketch) cardState.layoutEnabled = true;
        } else {
          cardState.layoutMap = { ok: false, error: "Layout map returned no spatial regions." };
        }
      } else {
        cardState.layoutMap = { ok: false, error: evt.error || "Gemini 3.8 layout map failed." };
      }
      refreshDescribeLayoutBox(cardState);
      refreshStage1CardPicker(cardState);
      finalizeDescribeCardIfComplete(cardState);
      saveStage1TraySnapshot();
    } else if (evt.type === "gen-result" && evt.gen && cardState.describeKeys.includes(evt.gen)) {
      let entry = cardState.entries.find((e) => e.key === evt.gen);
      if (!entry) {
        entry = {
          key: evt.gen,
          label: evt.label || genLabel(evt.gen),
          status: "running",
          text: "",
          originalText: "",
          comments: "",
          error: "",
          included: true,
          rendering: false,
          renderedCount: 0,
          lastVizJobId: "",
        };
        cardState.entries.push(entry);
      }
      if (evt.ok && evt.resultKind === "text" && Array.isArray(evt.texts)) {
        const idx = cardState.sourceInputIndex || 0;
        const matchedText = evt.texts.find((t) => t.inputIndex === idx) || (idx === 0 ? evt.texts[0] : null);
        if (matchedText && typeof matchedText.text === "string" && matchedText.text.trim()) {
          entry.status = "ready";
          entry.text = matchedText.text;
          entry.originalText = matchedText.text;
          entry.comments = typeof matchedText.comments === "string" ? matchedText.comments.trim() : "";
          entry.error = "";
          entry.included = true;
        } else {
          entry.status = "error";
          entry.error = "No description returned for this input image.";
          entry.included = false;
        }
      } else {
        entry.status = "error";
        entry.error = evt.error || "Describe failed.";
        entry.included = false;
      }
      syncDescribeEntryDom(cardState, entry.key);
      if (entry.status === "ready") saveStage1TraySnapshot();
      finalizeDescribeCardIfComplete(cardState);
    } else if (evt.type === "job-done") {
      for (const entry of cardState.entries) {
        if (entry.status === "running") {
          entry.status = "error";
          entry.error = "No description recorded before job finished.";
          entry.included = false;
          syncDescribeEntryDom(cardState, entry.key);
        }
      }
      if (cardState.layoutRequested && !cardState.layoutMap) {
        cardState.layoutMap = { ok: false, error: "Gemini 3.8 layout map did not complete." };
        refreshDescribeLayoutBox(cardState);
        refreshStage1CardPicker(cardState);
      }
      finalizeDescribeCardIfComplete(cardState);
    }
  }
};

window.openDescribeJobInStage1 = async function openDescribeJobInStage1(jobId, inputIndex = 0) {
  if (!jobId) throw new Error("Describe job has no id.");
  const targetIdx = Math.max(0, Number(inputIndex) || 0);
  const existing = stage1Cards.find((card) =>
    card.kind === "describe"
    && card.describeJobId === jobId
    && card.sourceInputIndex === targetIdx);
  if (existing?.el) {
    setStage1Mode("describe");
    existing.el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    return existing;
  }
  const resp = await fetch(apiUrl(`api/jobs/${encodeURIComponent(jobId)}/describe-results`));
  const parsed = await readApiResponse(resp);
  if (!parsed.ok) {
    throw new Error(parsed.error || `HTTP ${parsed.status}`);
  }
  const cardState = createDescribeCardStateFromApi(parsed.data, { inputIndex: targetIdx });
  setStage1Mode("describe");
  addStage1Card(cardState);
  saveStage1TraySnapshot();
  trackTelemetry("stage1.card_action", {
    mode: "describe",
    action: "open_from_history",
    entries: cardState.entries.length,
  });
  stage1ResultsSection.scrollIntoView({ behavior: "smooth", block: "nearest" });
  return cardState;
};

async function startStage1DescribeRun(via = "click") {
  const triggerVia = typeof via === "string" && via ? via : "click";
  stage1Error.textContent = "";
  const images = Array.isArray(inputImageItems) ? [...inputImageItems] : [];
  if (images.length !== 1) {
    refreshStage1DescribeImageNotice();
    stage1Error.textContent = images.length === 0
      ? "Attach 1 image above before running Stage-1 Describe."
      : `Stage-1 Describe → Visualize takes 1 image at a time (${images.length} attached).`;
    return;
  }
  const user = currentUsername();
  if (!user) {
    stage1Error.textContent = "Choose a username first, at the top of the page.";
    return;
  }
  const selectedDescribers = selectedAvailableDescribeKeys();
  if (!selectedDescribers.length) {
    stage1Error.textContent = "Select at least one describe endpoint first.";
    return;
  }
  const initialGens = checkedGeneratorKeys().filter((key) => !isDescribeGenKey(key));
  const autoRender = !!promptSplitSettings.stage1AutoRender;
  const layoutGen = generators.find((g) => g.key === "layout-map");
  const useLayoutMap = !!promptSplitSettings.describeUseLayoutMap && !!layoutGen?.available;
  const hasPendingSketch = !!stage1PendingDescribeSketch;
  if (autoRender && !initialGens.length) {
    stage1Error.textContent =
      "Select at least one visualizer image model below to auto-visualize, or uncheck auto-render to review descriptions first.";
    return;
  }
  if (autoRender && (useLayoutMap || hasPendingSketch)) {
    const nonSketch = initialGens.filter((key) => {
      const g = generators.find((item) => item.key === key);
      return g && !g.sketchCapable;
    });
    if (nonSketch.length > 0) {
      stage1Error.textContent =
        `Cannot auto-visualize with layout map: ${nonSketch.map(genLabel).join(", ")} cannot follow sketches. Uncheck them or uncheck auto-render.`;
      return;
    }
  }

  const instruction = stage1DescribeInstruction ? stage1DescribeInstruction.value : "";
  const imageMeta = { name: images[0]?.name || "", size: images[0]?.file?.size || 0 };
  const duplicate = stage1Cards.find((card) =>
    card.kind === "describe"
    && card.status === "running"
    && !!card.layoutRequested === useLayoutMap
    && card.instruction === instruction
    && card.describeKeys.join(",") === selectedDescribers.join(",")
    && card.imageMeta?.name === imageMeta.name
    && card.imageMeta?.size === imageMeta.size);
  if (duplicate?.el) {
    stage1Error.textContent = "This image is already being described with these endpoints.";
    duplicate.el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    return;
  }

  const requestGens = useLayoutMap ? [...selectedDescribers, "layout-map"] : [...selectedDescribers];
  const capturedOptions = currentOutputOptions(true);
  stage1RunBtn.disabled = true;
  try {
    const form = new FormData();
    form.append("prompt", instruction);
    form.append("user", user);
    form.append("generators", requestGens.join(","));
    form.append("shape", "auto");
    form.append("n", "1");
    form.append("generatorExtraTexts", "{}");
    appendInputImages(form, images);
    const response = await fetch(apiUrl("api/jobs"), { method: "POST", body: form });
    if (response.status === 401) { location.reload(); return; }
    const parsed = await readApiResponse(response);
    if (!parsed.ok) {
      trackSubmitError({
        stage: "stage1_describe",
        status: parsed.status,
        reason: parsed.code || "http_error",
        json: parsed.json,
        hasImage: true,
        shape: "auto",
        genCount: requestGens.length,
      });
      const err = new Error(parsed.error || `HTTP ${parsed.status}`);
      err._submitTelemetryTracked = true;
      throw err;
    }
    const body = parsed.data;
    ownedJobIds.add(body.id);
    const pendingSketch = clonePendingDescribeSketchForCard();
    if (pendingSketch) setPendingDescribeSketch(null);
    const recordedPrompt = body.prompt || instruction || describeConfig?.defaultInstruction || "";
    if (typeof addJobCard === "function") {
      addJobCard(
        body.id,
        recordedPrompt,
        requestGens,
        true,
        Date.now(),
        1,
        {
          user: body.user || user,
          originalUser: body.originalUser || body.user || user,
          ownerId: body.ownerId || "",
          canHide: authInfo.localVisibilityManagement === true || !!authInfo.user,
        });
    }
    const cardState = {
      id: `s1-${++stage1CardSeq}`,
      kind: "describe",
      describeJobId: body.id,
      sourceInputIndex: 0,
      inputCount: 1,
      apiData: null,
      user,
      instruction: recordedPrompt,
      imageMeta,
      describeKeys: [...selectedDescribers],
      entries: selectedDescribers.map((key) => ({
        key,
        label: genLabel(key),
        status: "running",
        text: "",
        originalText: "",
        comments: "",
        error: "",
        included: true,
        rendering: false,
        renderedCount: 0,
        lastVizJobId: "",
      })),
      layoutRequested: useLayoutMap,
      layoutMap: null,
      customSketch: pendingSketch,
      layoutEnabled: Boolean(pendingSketch) || useLayoutMap,
      status: "running",
      selectedGens: new Set(initialGens),
      autoRender,
      autoVisualized: false,
      capturedOptions,
      requestedShape: "auto",
      selectedShape: "auto",
      shapeCustomized: false,
      error: null,
      rendering: false,
      renderHistory: [],
      actionStatus: null,
      startedAt: Date.now(),
      controller: null,
      timer: 0,
      el: null,
      pickerHost: null,
    };
    addStage1Card(cardState);
    cardState.timer = setInterval(() => {
      if (cardState.status !== "running") return;
      updateStage1DescribeCardBadge(cardState);
    }, 1000);
    trackTelemetry("stage1.run", {
      mode: "describe",
      via: triggerVia,
      describerCount: selectedDescribers.length,
      layoutRequested: useLayoutMap,
      hasCustomSketch: !!pendingSketch,
      autoRender,
      hasImage: true,
      genCount: initialGens.length,
      chars: recordedPrompt.length,
    });
    stage1ResultsSection.scrollIntoView({ behavior: "smooth", block: "nearest" });
    syncStage1DescribeCardFromJobDom(cardState);
  } catch (error) {
    if (!error?._submitTelemetryTracked) {
      trackSubmitError({
        stage: "stage1_describe",
        status: 0,
        reason: "network_error",
        json: false,
        hasImage: true,
        shape: "auto",
        genCount: requestGens.length,
      });
    }
    stage1Error.textContent = `Could not start describe job: ${error.message || error}`;
  } finally {
    renderStage1ActionRow();
  }
}

function paintStage1Card(cardState) {
  if (cardState.kind === "describe") {
    paintStage1DescribeCard(cardState);
    return;
  }
  const card = cardState.el;
  card.dataset.status = cardState.status;
  card.dataset.kind = cardState.kind;
  cardState.pickerHost = null;
  card.replaceChildren();

  // Header row (single-line)
  const head = document.createElement("div");
  head.className = "stage1-card-head";

  const title = document.createElement("h4");
  title.className = "stage1-card-title";
  const prefix = cardState.kind === "split" ? "Split" : "Rewrite";
  title.textContent = `${prefix} · ${cardState.modelLabel}`;

  const badge = document.createElement("span");
  badge.className = "stage1-card-badge";
  if (cardState.status === "running") {
    const secs = Math.max(0, Math.floor((Date.now() - cardState.startedAt) / 1000));
    badge.textContent = cardState.reconnecting
      ? `Reconnecting… ${secs} s`
      : (cardState.kind === "split" ? `Planning… ${secs} s` : `Writing… ${secs} s`);
  } else if (cardState.status === "ready") {
    if (cardState.kind === "split") {
      badge.textContent = cardState.plan.imageCount === 1
        ? "1 image (no split)"
        : `${cardState.plan.imageCount} parts`;
    } else {
      badge.textContent = `${cardState.rewriteText.length.toLocaleString()} chars`;
    }
  } else if (cardState.status === "cancelled") {
    badge.textContent = "Cancelled";
  } else {
    badge.textContent = "Failed";
  }

  const headRight = document.createElement("div");
  headRight.className = "stage1-card-head-actions";
  if (cardState.status === "running") {
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "stage1-card-cancel";
    cancelBtn.textContent = "cancel";
    cancelBtn.addEventListener("click", () => cancelStage1Card(cardState));
    headRight.appendChild(cancelBtn);
  } else if (cardState.canRetry) {
    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.className = "stage1-card-retry";
    retryBtn.textContent = cardState.kind === "split" ? "retry split" : "retry rewrite";
    retryBtn.addEventListener("click", () => {
      trackTelemetry("stage1.card_action", { mode: cardState.kind, action: "retry" });
      runStage1Card(cardState);
    });
    headRight.appendChild(retryBtn);
  }
  const bailBtn = document.createElement("button");
  bailBtn.type = "button";
  bailBtn.className = "stage1-card-bail";
  bailBtn.textContent = "Bail";
  bailBtn.title = "Discard this text step result without generating images";
  bailBtn.addEventListener("click", () => {
    trackTelemetry("stage1.card_action", { mode: cardState.kind, action: "bail", rendered: cardState.renderHistory.length > 0 });
    removeStage1Card(cardState);
  });
  headRight.appendChild(bailBtn);

  head.append(title, badge, headRight);
  card.appendChild(head);

  // Compact source preview line
  const sourceLine = document.createElement("div");
  sourceLine.className = "stage1-card-source";
  const sourceLabel = document.createElement("strong");
  sourceLabel.textContent = cardState.kind === "rewrite" ? "1. User prompt:" : "Source:";
  const sourceSnippet = document.createElement("span");
  sourceSnippet.className = "stage1-card-source-text";
  const singleLine = cardState.sourcePrompt.replace(/\s+/g, " ").trim();
  sourceSnippet.textContent = singleLine.length > 160 ? `${singleLine.slice(0, 160)}…` : singleLine;
  sourceSnippet.title = cardState.sourcePrompt;
  sourceLine.append(sourceLabel, sourceSnippet);
  if (cardState.images.length > 0) {
    const imgBadge = document.createElement("span");
    imgBadge.className = "stage1-card-img-badge";
    imgBadge.textContent = cardState.images.length === 1
      ? "1 input image"
      : `${cardState.images.length} input images`;
    sourceLine.appendChild(imgBadge);
  }
  card.appendChild(sourceLine);

  // Body
  const body = document.createElement("div");
  body.className = "stage1-card-body";

  if (cardState.status === "running") {
    const waiting = document.createElement("p");
    waiting.className = "stage1-card-waiting";
    waiting.textContent = stage1RunningWaitingMessage(cardState);
    body.appendChild(waiting);
    if (cardState.isVisualTest) {
      const liveVisual = buildStage1VisualTestSection(cardState);
      if (liveVisual) body.appendChild(liveVisual);
    }
    card.appendChild(body);
    return;
  }

  if (cardState.status === "cancelled") {
    const note = document.createElement("p");
    note.className = "stage1-card-info";
    note.textContent = "Cancelled. Nothing was sent to image models.";
    body.appendChild(note);
    card.appendChild(body);
    return;
  }

  if (cardState.status === "error") {
    const err = document.createElement("p");
    err.className = "stage1-card-error";
    err.replaceChildren(...promptSplitErrorNodes(cardState.error));
    body.appendChild(err);
    card.appendChild(body);
    return;
  }

  // Ready state
  if (cardState.kind === "split") {
    const reasonEl = document.createElement("p");
    reasonEl.className = "stage1-card-reason";
    reasonEl.textContent = cardState.plan.reason;
    body.appendChild(reasonEl);

    if (cardState.plan.imageCount >= 2) {
      if (!Array.isArray(cardState.originalPartPrompts)
          || cardState.originalPartPrompts.length !== cardState.plan.images.length) {
        cardState.originalPartPrompts = cardState.plan.images.map((part) => part.prompt);
      }
      const partsWrap = document.createElement("div");
      partsWrap.className = "stage1-parts";
      cardState.plan.images.forEach((part, idx) => {
        const originalText = cardState.originalPartPrompts[idx] ?? part.prompt;
        const partBox = document.createElement("div");
        partBox.className = "stage1-part";
        const partHead = document.createElement("div");
        partHead.className = "stage1-part-head";
        const partTitle = document.createElement("span");
        partTitle.textContent = `part ${idx + 1} of ${cardState.plan.imageCount} · ${part.title}`;
        const partMeta = document.createElement("span");
        partMeta.className = "stage1-part-meta";
        const partChars = document.createElement("span");
        partChars.className = "stage1-part-chars";
        partChars.textContent = `${part.prompt.length.toLocaleString()} chars`;
        const resetBtn = document.createElement("button");
        resetBtn.type = "button";
        resetBtn.className = "stage1-part-reset";
        resetBtn.textContent = "reset";
        resetBtn.title = "Restore this part's prompt from the model's split output";
        resetBtn.hidden = part.prompt === originalText;
        partMeta.append(partChars, resetBtn);
        partHead.append(partTitle, partMeta);

        const partPrompt = document.createElement("textarea");
        partPrompt.className = "stage1-part-prompt";
        partPrompt.rows = Math.min(6, Math.max(3, Math.ceil((part.prompt.length || 1) / 95)));
        partPrompt.value = part.prompt;
        partPrompt.setAttribute("aria-label", `Part ${idx + 1} of ${cardState.plan.imageCount}: ${part.title}`);
        const syncPartEdit = () => {
          part.prompt = partPrompt.value;
          partChars.textContent = `${part.prompt.length.toLocaleString()} chars`;
          resetBtn.hidden = part.prompt === originalText;
          refreshStage1CardRenderState(cardState);
          saveStage1TraySnapshot();
        };
        partPrompt.addEventListener("input", syncPartEdit);
        resetBtn.addEventListener("click", () => {
          partPrompt.value = originalText;
          syncPartEdit();
          partPrompt.focus();
        });
        partBox.append(partHead, partPrompt);
        partsWrap.appendChild(partBox);
      });
      body.appendChild(partsWrap);
    } else {
      const oneNote = document.createElement("p");
      oneNote.className = "stage1-card-info";
      oneNote.textContent = `${cardState.modelLabel} recommends one image instead of splitting. Choose image models below to render the original prompt, retry, or Bail.`;
      body.appendChild(oneNote);
    }
  } else {
    if (cardState.isVisualTest) {
      const visualSection = buildStage1VisualTestSection(cardState);
      if (visualSection) body.appendChild(visualSection);
    }
    const originalText = typeof cardState.originalRewriteText === "string"
      ? cardState.originalRewriteText
      : cardState.rewriteText;
    const rewriteHead = document.createElement("div");
    rewriteHead.className = "stage1-part-head";
    const rewriteTitle = document.createElement("span");
    rewriteTitle.textContent = `2. Rewritten prompt · ${cardState.modelLabel}`;
    const rewriteMeta = document.createElement("span");
    rewriteMeta.className = "stage1-part-meta";
    const editedTag = document.createElement("span");
    editedTag.className = "stage1-rewrite-edited-badge";
    editedTag.textContent = "edited";
    editedTag.hidden = cardState.rewriteText === originalText;
    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "stage1-part-reset";
    resetBtn.textContent = "reset";
    resetBtn.title = `Restore ${cardState.modelLabel}'s exact rewritten prompt`;
    resetBtn.hidden = cardState.rewriteText === originalText;
    rewriteMeta.append(editedTag, resetBtn);
    rewriteHead.append(rewriteTitle, rewriteMeta);

    const textarea = document.createElement("textarea");
    textarea.className = "stage1-rewrite-text";
    textarea.rows = 4;
    textarea.value = cardState.rewriteText;
    textarea.setAttribute("aria-label", `Rewritten prompt from ${cardState.modelLabel}`);
    const syncRewriteEdit = () => {
      cardState.rewriteText = textarea.value;
      const modified = cardState.rewriteText !== originalText;
      editedTag.hidden = !modified;
      resetBtn.hidden = !modified;
      badge.textContent = modified
        ? `${cardState.rewriteText.length.toLocaleString()} chars · edited`
        : `${cardState.rewriteText.length.toLocaleString()} chars`;
      refreshStage1CardRenderState(cardState);
      saveStage1TraySnapshot();
    };
    textarea.addEventListener("input", syncRewriteEdit);
    resetBtn.addEventListener("click", () => {
      textarea.value = originalText;
      syncRewriteEdit();
      textarea.focus();
    });
    body.append(rewriteHead, textarea);
  }

  const picker = buildStage1ChildPicker(cardState);
  body.appendChild(picker);

  const actions = document.createElement("div");
  actions.className = "stage1-card-actions";

  const renderBtn = document.createElement("button");
  renderBtn.type = "button";
  renderBtn.className = "stage1-card-render primary";
  renderBtn.addEventListener("click", () => renderStage1Card(cardState));
  actions.appendChild(renderBtn);

  if (cardState.kind === "split" && cardState.plan?.imageCount >= 2) {
    const copyAllBtn = document.createElement("button");
    copyAllBtn.type = "button";
    copyAllBtn.className = "stage1-card-copy-all";
    copyAllBtn.textContent = "copy all pages";
    copyAllBtn.title = "Copy all split page prompts as one combined text block";
    copyAllBtn.addEventListener("click", async () => {
      const text = formatSplitPagesCopyBlock(
        cardState.plan.images.map((part, idx) => ({
          index: idx + 1,
          title: part.title,
          prompt: part.prompt,
        })));
      try {
        if (!navigator.clipboard?.writeText) throw new Error("Clipboard API unavailable");
        await navigator.clipboard.writeText(text);
        setStage1CardActionStatus(
          cardState,
          `Copied all ${cardState.plan.images.length} pages to the clipboard.`,
          "done");
      } catch {
        setStage1CardActionStatus(cardState, "Could not copy pages to the clipboard.", "error");
      }
    });
    actions.appendChild(copyAllBtn);
  }

  if (cardState.kind === "rewrite") {
    const useBtn = document.createElement("button");
    useBtn.type = "button";
    useBtn.className = "stage1-card-use-prompt";
    useBtn.textContent = "Use in prompt";
    useBtn.addEventListener("click", () => {
      trackTelemetry("stage1.card_action", { mode: "rewrite", action: "use_in_composer" });
      applyClaudeEdit(cardState.rewriteText, cardState.exchangeId);
      setStage1CardActionStatus(cardState, "Loaded into the prompt box. Use undo edit under the prompt to revert.", "done");
      promptBox.focus();
    });
    actions.appendChild(useBtn);
  }

  const actionStatus = document.createElement("span");
  actionStatus.className = "stage1-card-action-status";
  actionStatus.setAttribute("role", "status");
  actionStatus.hidden = true;
  actions.appendChild(actionStatus);

  body.appendChild(actions);
  card.appendChild(body);
  refreshStage1CardPicker(cardState);
}

function stage1RunningWaitingMessage(cardState) {
  if (cardState.reconnecting) {
    return `Connection paused — ${cardState.modelLabel} is still running on the server. Waiting to reconnect…`;
  }
  if (cardState.isVisualTest && cardState.visualStageDetail) {
    return cardState.visualStageDetail;
  }
  if (cardState.autoRender && cardState.selectedGens.size > 0) {
    const targetNames = [...cardState.selectedGens].map(genLabel).join(", ");
    return cardState.kind === "split"
      ? `${cardState.modelLabel} is splitting this prompt. Pages will auto-render to ${targetNames} as soon as ready.`
      : `${cardState.modelLabel} is rewriting this prompt. Output will auto-render to ${targetNames} as soon as ready.`;
  }
  return cardState.kind === "split"
    ? `${cardState.modelLabel} is deciding how to split this prompt.`
    : `${cardState.modelLabel} is rewriting this prompt.`;
}

function updateStage1RunningCardStatusDom(cardState) {
  if (cardState.status !== "running") return;
  const badge = cardState.el?.querySelector(".stage1-card-badge");
  if (badge) {
    const secs = Math.max(0, Math.floor((Date.now() - cardState.startedAt) / 1000));
    badge.textContent = cardState.reconnecting
      ? `Reconnecting… ${secs} s`
      : (cardState.kind === "split" ? `Planning… ${secs} s` : `Writing… ${secs} s`);
  }
  const waiting = cardState.el?.querySelector(".stage1-card-waiting");
  if (waiting) {
    waiting.textContent = stage1RunningWaitingMessage(cardState);
  }
}

function startStage1RunningTimer(cardState) {
  if (cardState.timer) {
    clearInterval(cardState.timer);
    cardState.timer = 0;
  }
  cardState.timer = setInterval(() => {
    updateStage1RunningCardStatusDom(cardState);
  }, 1000);
}

function applyStage1SucceededRecord(cardState, record) {
  if (cardState.kind === "split") {
    cardState.plan = {
      exchangeId: record.exchangeId || cardState.exchangeId,
      modelKey: record.modelKey || cardState.modelKey,
      model: record.model || "",
      modelLabel: record.modelLabel || cardState.modelLabel,
      imageCount: record.imageCount,
      reason: record.reason || "",
      suggestedShape: record.suggestedShape || null,
      images: Array.isArray(record.images) ? record.images : [],
    };
    cardState.originalPartPrompts = Array.isArray(record.images)
      ? record.images.map((part) => part.prompt)
      : null;
    cardState.exchangeId = record.exchangeId || cardState.exchangeId;
    cardState.modelLabel = record.modelLabel || cardState.modelLabel;
    if (record.imageCount >= 2) {
      cardState.selectedShape = resolveInitialSeriesShape(
        cardState.requestedShape || "auto",
        cardState.images.length > 0,
        record.suggestedShape);
      cardState.shapeCustomized = false;
    } else {
      cardState.selectedShape = null;
      cardState.shapeCustomized = false;
    }
  } else {
    const text = record.resultPrompt || record.replacement || "";
    cardState.rewriteText = text;
    cardState.originalRewriteText = text;
    cardState.exchangeId = record.exchangeId || cardState.exchangeId;
    cardState.modelLabel = record.modelLabel || cardState.modelLabel;
    if (cardState.isVisualTest || record.purpose === "rewrite-visual") {
      cardState.isVisualTest = true;
      cardState.visualRounds = Array.isArray(record.rounds) ? record.rounds : [];
      cardState.visualStageDetail = record.stageDetail || "";
      cardState.visualConverged = !!record.converged;
      cardState.visualSelectedRound = Number(record.selectedRound) || 0;
      cardState.visualCommunicationOutcome = record.communicationOutcome || "";
      cardState.visualStopReason = record.stopReason || "";
      cardState.visualSuggestedUntestedPrompt = record.suggestedUntestedPrompt || "";
      cardState.visualTotalCostUsd = typeof record.totalCostUsd === "number" ? record.totalCostUsd : 0;
    }
  }
  cardState.reconnecting = false;
  cardState.status = "ready";
}

async function pollStage1ExchangeUntilDone(cardState, controller) {
  const pollUrl = cardState.kind === "split"
    ? apiUrl(`api/prompt/split/${encodeURIComponent(cardState.exchangeId)}`)
    : cardState.isVisualTest
      ? apiUrl(`api/prompt/rewrite-visual/${encodeURIComponent(cardState.exchangeId)}`)
      : apiUrl(`api/prompt/exchange/${encodeURIComponent(cardState.exchangeId)}`);
  const record = await window.MultiImagePromptExchangePoller.poll({
    url: pollUrl,
    signal: controller.signal,
    onPending(pendingRec) {
      if (!cardState.isVisualTest || !pendingRec) return;
      const prevRoundCount = Array.isArray(cardState.visualRounds) ? cardState.visualRounds.length : 0;
      const nextRounds = Array.isArray(pendingRec.rounds) ? pendingRec.rounds : [];
      cardState.visualStageDetail = pendingRec.stageDetail || "";
      cardState.visualRounds = nextRounds;
      if (nextRounds.length !== prevRoundCount && cardState.el?.isConnected) {
        paintStage1Card(cardState);
      } else {
        updateStage1RunningCardStatusDom(cardState);
      }
    },
    onReconnectState(reconnecting) {
      cardState.reconnecting = reconnecting;
      updateStage1RunningCardStatusDom(cardState);
    },
  });
  applyStage1SucceededRecord(cardState, record);
}

function finishStage1CardRun(cardState) {
  if (cardState.timer) {
    clearInterval(cardState.timer);
    cardState.timer = 0;
  }
  cardState.reconnecting = false;
  cardState.controller = null;
  if (cardState.el?.isConnected) {
    paintStage1Card(cardState);
    updateStage1TrayHeader();
    saveStage1TraySnapshot();
  }
  trackTelemetry("stage1.card_done", {
    mode: cardState.kind,
    model: cardState.modelKey || "",
    status: cardState.status,
    durMs: Math.max(0, Date.now() - cardState.startedAt),
    parts: cardState.plan?.imageCount ?? (cardState.status === "ready" ? 1 : 0),
  });
  promptRewrites.refreshHistory();
  if (cardState.status === "ready"
      && cardState.autoRender
      && cardState.renderHistory.length === 0
      && cardState.el?.isConnected) {
    if (cardState.selectedGens.size === 0) {
      setStage1CardActionStatus(
        cardState,
        "Auto-render paused: no compatible image models remain selected. Pick image models below and click Render.",
        "error");
    } else if (checkStage1CardPromptLimits(cardState).some((issue) => issue.action === "fail")) {
      setStage1CardActionStatus(
        cardState,
        "Auto-render paused: a prompt exceeds a selected image model's limit. Adjust image models below and click Render.",
        "error");
    } else {
      void renderStage1Card(cardState, { auto: true });
    }
  }
}

async function resumeStage1CardPoll(cardState) {
  if (!cardState.exchangeId) return;
  const controller = new AbortController();
  cardState.controller = controller;
  cardState.status = "running";
  cardState.reconnecting = false;
  startStage1RunningTimer(cardState);
  paintStage1Card(cardState);
  updateStage1TrayHeader();
  try {
    await pollStage1ExchangeUntilDone(cardState, controller);
  } catch (error) {
    if (error?.name === "AbortError") {
      cardState.status = "cancelled";
    } else {
      cardState.status = "error";
      cardState.error = error;
    }
  } finally {
    finishStage1CardRun(cardState);
  }
}

async function runStage1Card(cardState) {
  cancelStage1Card(cardState);
  if (cardState.timer) {
    clearInterval(cardState.timer);
    cardState.timer = 0;
  }
  const controller = new AbortController();
  cardState.controller = controller;
  cardState.status = "running";
  cardState.reconnecting = false;
  cardState.error = null;
  cardState.plan = null;
  cardState.exchangeId = "";
  cardState.startedAt = Date.now();
  paintStage1Card(cardState);
  updateStage1TrayHeader();
  startStage1RunningTimer(cardState);

  try {
    let response;
    if (cardState.kind === "rewrite" && cardState.isVisualTest) {
      cardState.visualRounds = [];
      cardState.visualStageDetail = "Starting visual draft test...";
      const form = new FormData();
      form.append("model", cardState.modelKey);
      form.append("instruction", cardState.instruction || "");
      form.append("prompt", cardState.sourcePrompt);
      form.append("user", cardState.user || "");
      form.append("maxRounds", String(cardState.visualConfig?.maxRounds || 2));
      form.append("draftGenerator", cardState.visualConfig?.draftGenerator || "gpt26-sunburst");
      form.append("shape", cardState.requestedShape || "auto");
      form.append("reviewerModels", JSON.stringify(cardState.visualConfig?.reviewerModels || []));
      form.append("naiveViewerPrompt", cardState.visualConfig?.naiveViewerPrompt || "");
      form.append("testInitialPromptDirectly", cardState.visualConfig?.testInitialPromptDirectly ? "true" : "false");
      if (Array.isArray(cardState.images) && cardState.images.length > 0) {
        appendInputImages(form, cardState.images);
      }
      response = await fetch(apiUrl("api/prompt/rewrite-visual"), {
        method: "POST",
        body: form,
        signal: controller.signal,
      });
    } else if (cardState.kind === "split") {
      const initialGens = [...cardState.selectedGens];
      const form = new URLSearchParams({
        model: cardState.modelKey,
        prompt: cardState.sourcePrompt,
        instruction: cardState.instruction,
        styleNote: cardState.styleNote,
        user: cardState.user,
        generators: initialGens.join(","),
        generatorExtraTexts: JSON.stringify(generatorExtraTextsFor(initialGens)),
        imageAttached: String(cardState.images.length > 0),
        shape: cardState.requestedShape || "auto",
      });
      response = await fetch(apiUrl("api/prompt/split"), {
        method: "POST",
        body: form,
        signal: controller.signal,
      });
    } else {
      const form = new URLSearchParams({
        model: cardState.modelKey,
        instruction: cardState.instruction,
        prompt: cardState.sourcePrompt,
        user: cardState.user,
      });
      response = await fetch(apiUrl("api/prompt/advice"), {
        method: "POST",
        body: form,
        signal: controller.signal,
      });
    }
    if (response.status === 401) { location.reload(); return; }
    const parsed = await readApiResponse(response);
    if (!parsed.ok) {
      const failure = new Error(parsed.error || `HTTP ${response.status}`);
      failure.providerHint = parsed.data?.errorHint || "";
      failure.providerHintUrl = parsed.data?.errorHintUrl || "";
      throw failure;
    }
    const accepted = parsed.data;
    if (!accepted.exchangeId) {
      throw new Error("Server did not return an exchange id.");
    }
    cardState.exchangeId = accepted.exchangeId;
    cardState.modelLabel = accepted.modelLabel || cardState.modelLabel;
    if (Number.isFinite(accepted.createdAtUnixMs)) {
      cardState.startedAt = accepted.createdAtUnixMs;
    }
    if (controller.signal.aborted) {
      cancelPromptExchangeOnServer(cardState.exchangeId);
      cardState.status = "cancelled";
      return;
    }
    saveStage1TraySnapshot();
    await pollStage1ExchangeUntilDone(cardState, controller);
  } catch (error) {
    if (error?.name === "AbortError") {
      cardState.status = "cancelled";
    } else {
      cardState.status = "error";
      cardState.error = error;
    }
  } finally {
    finishStage1CardRun(cardState);
  }
}

function addStage1Card(cardState) {
  const elCard = document.createElement("article");
  elCard.className = "stage1-card";
  elCard.dataset.cardId = cardState.id;
  cardState.el = elCard;
  stage1Cards.unshift(cardState);
  stage1ResultsList.prepend(elCard);
  paintStage1Card(cardState);
  updateStage1TrayHeader();
}

async function startStage1Run(via = "click", { autoRenderOverride = null } = {}) {
  const triggerVia = typeof via === "string" && via ? via : "click";
  stage1Error.textContent = "";
  const rawMode = stage1Mode;
  if (rawMode === "describe") {
    await startStage1DescribeRun(triggerVia);
    return;
  }
  const visualActive = isStage1VisualDevActive();
  if (rawMode !== "split" && rawMode !== "rewrite" && !visualActive) return;
  const mode = rawMode === "split" ? "split" : "rewrite";
  const testInitialPromptDirectly = rawMode === "direct" && visualActive;

  const rawPrompt = promptBox.value.trim();
  if (!rawPrompt) {
    stage1Error.textContent = "Write a prompt first.";
    return;
  }
  const user = currentUsername();
  if (!user) {
    stage1Error.textContent = "Choose a username first, at the top of the page.";
    return;
  }
  if (mode === "split" && attachedSketchSubmission()) {
    stage1Error.textContent = "A composition sketch lays out one image. Remove the sketch to split the prompt.";
    return;
  }
  const instruction = mode === "split"
    ? stage1SplitInstruction.value.trim()
    : (testInitialPromptDirectly ? "" : stage1RewriteInstruction.value.trim());
  if (mode === "split" && !instruction) {
    stage1Error.textContent = "Write a split instruction first.";
    return;
  }
  const styleNote = mode === "split" ? stage1SplitStyle.value.trim() : "";

  const writers = ensureStage1WritersForMode(mode)
    .map((key) => stage1FindWriter(mode, key))
    .filter((entry) => entry && entry.available);
  if (!writers.length) {
    stage1Error.textContent = "Select at least one available text model.";
    return;
  }

  const initialGens = checkedGeneratorKeys().filter((key) => !isDescribeGenKey(key));
  const autoRender = autoRenderOverride !== null
    ? !!autoRenderOverride
    : (visualActive ? true : !!promptSplitSettings.stage1AutoRender);
  if (autoRender && !initialGens.length) {
    stage1Error.textContent = visualActive
      ? "Select at least one final image model below for Draft & render, or click Develop prompt only."
      : "Select at least one image model below to auto-render, or uncheck auto-render to review first.";
    return;
  }

  let isVisualTest = false;
  let visualConfig = null;
  if (visualActive) {
    isVisualTest = true;
    const maxRounds = Number.parseInt(stage1RewriteVisualRounds?.value || "", 10);
    if (!Number.isFinite(maxRounds) || maxRounds < 1) {
      stage1Error.textContent = "Enter at least 1 visual test round.";
      return;
    }
    const draftGenerator = String(stage1RewriteVisualGenerator?.value || "").trim();
    if (!draftGenerator) {
      stage1Error.textContent = "Choose an available draft image maker.";
      return;
    }
    const reviewerModels = [...stage1VisualReviewerSelection].filter(Boolean);
    if (reviewerModels.length === 0) {
      stage1Error.textContent = "Select at least one naive image reviewer model.";
      return;
    }
    const naiveViewerPrompt = String(stage1RewriteVisualPrompt?.value || "").trim() || defaultRewriteVisualNaivePrompt();
    const autoRetrospective = stage1VisualAutoRetro ? !!stage1VisualAutoRetro.checked : true;
    visualConfig = {
      maxRounds,
      draftGenerator,
      reviewerModels,
      naiveViewerPrompt,
      testInitialPromptDirectly,
      autoRetrospective,
    };
  }

  let resolved;
  try {
    resolved = typeof resolveComposerSubmission === "function"
      ? await resolveComposerSubmission(promptBox.value)
      : { prompt: rawPrompt, images: [...inputImageItems], expandedCharacters: [], attachedCharacterPhotos: 0 };
  } catch (err) {
    stage1Error.textContent = err instanceof Error ? err.message : String(err);
    return;
  }
  const prompt = resolved.prompt;
  const capturedImages = resolved.images;
  const capturedOptions = currentOutputOptions(true);
  const requestedShape = capturedOptions.shape || "auto";

  // Prevent accidental duplicate requests for models already running on this exact input.
  const alreadyRunning = [];
  const writersToStart = [];
  for (const writer of writers) {
    const modelKey = writer.key || writer.model;
    const duplicate = stage1Cards.some((card) =>
      card.status === "running"
      && card.kind === mode
      && card.modelKey === modelKey
      && card.sourcePrompt === prompt
      && card.instruction === instruction
      && card.styleNote === styleNote
      && (mode !== "split" || (card.requestedShape || "auto") === requestedShape));
    if (duplicate) alreadyRunning.push(writer);
    else writersToStart.push(writer);
  }
  if (!writersToStart.length) {
    stage1Error.textContent = alreadyRunning.length === 1
      ? `${alreadyRunning[0].label} is already running for this exact prompt.`
      : "All selected text models are already running for this exact prompt.";
    stage1ResultsSection.scrollIntoView({ behavior: "smooth", block: "nearest" });
    return;
  }
  if (alreadyRunning.length > 0) {
    stage1RunNote.textContent = `Skipped ${alreadyRunning.map((w) => w.label).join(", ")} (already running for this prompt).`;
  }

  const revision = promptRewrites.revision;

  let rewriteBatchId = "";
  let rewriteBatchCount = 0;
  if (mode === "rewrite" && writers.length >= 2) {
    const existingBatchCard = stage1Cards.find((card) =>
      card.kind === "rewrite"
      && card.batchId
      && card.sourcePrompt === prompt
      && card.instruction === instruction);
    rewriteBatchId = existingBatchCard ? existingBatchCard.batchId : generateRewriteBatchId();
    rewriteBatchCount = Math.min(32, Math.max(writers.length, existingBatchCard?.batchCount || 0));
  }

  // Add cards in reverse so Writer 1 appears first at the top-left of the tray.
  const created = [];
  for (let i = writersToStart.length - 1; i >= 0; i--) {
    const writer = writersToStart[i];
    const writerOrder = writers.indexOf(writer);
    const cardState = {
      id: `s1-${++stage1CardSeq}`,
      kind: mode,
      isVisualTest,
      visualConfig,
      visualRounds: [],
      visualStageDetail: "",
      visualConverged: false,
      visualTotalCostUsd: 0,
      modelKey: writer.key || writer.model,
      modelLabel: writer.label,
      user,
      rawPrompt,
      sourcePrompt: prompt,
      revision,
      instruction,
      styleNote,
      images: capturedImages,
      selectedGens: new Set(initialGens),
      autoRender,
      capturedOptions,
      requestedShape,
      selectedShape: null,
      shapeCustomized: false,
      status: "running",
      plan: null,
      originalPartPrompts: null,
      rewriteText: "",
      originalRewriteText: "",
      batchId: rewriteBatchId,
      batchIndex: rewriteBatchId ? (writerOrder >= 0 ? writerOrder + 1 : i + 1) : 0,
      batchCount: rewriteBatchCount,
      exchangeId: "",
      sourceJobId: "",
      lastJobId: "",
      error: null,
      rendering: false,
      renderHistory: [],
      canRetry: true,
      startedAt: Date.now(),
      controller: null,
      timer: 0,
      el: null,
      pickerHost: null,
    };
    addStage1Card(cardState);
    created.unshift(cardState);
  }

  trackTelemetry("stage1.run", {
    mode,
    via: triggerVia,
    writerCount: created.length,
    firstModel: created[0]?.modelKey || "",
    autoRender,
    chars: prompt.length,
    hasImage: capturedImages.length > 0,
    genCount: initialGens.length,
  });
  stage1ResultsSection.scrollIntoView({ behavior: "smooth", block: "nearest" });
  for (const cardState of created) {
    runStage1Card(cardState);
  }
}

// ---------- Feed Split-Group Round-Trip Controls ----------

async function fetchSplitExchangeRecord(exchangeId, primaryJobId, { bypassCache = false } = {}) {
  if (!exchangeId) throw new Error("This split group has no recorded exchange id.");
  if (!bypassCache) {
    const cached = splitGroupExchangeCache.get(exchangeId);
    if (cached && cached.status === "succeeded") return cached;
  }
  const query = primaryJobId ? `?jobId=${encodeURIComponent(primaryJobId)}` : "";
  const response = await fetch(apiUrl(`api/prompt/split/${encodeURIComponent(exchangeId)}${query}`));
  if (response.status === 401) { location.reload(); throw new Error("Reloading session…"); }
  const parsed = await readApiResponse(response);
  if (!parsed.ok) throw new Error(parsed.error || `HTTP ${response.status}`);
  if (parsed.data.status === "succeeded") {
    splitGroupExchangeCache.set(exchangeId, parsed.data);
  }
  return parsed.data;
}

async function fetchPrimaryJobInputBlobs(primaryJobId) {
  if (!primaryJobId) return [];
  const card = el(`job-${primaryJobId}`);
  if (!card) return [];
  const inputCount = Math.max(
    0,
    parseInt(card.dataset.inputCount || (card.querySelector(".job-input-thumb") ? "1" : "0"), 10) || 0);
  const blobs = [];
  for (let i = 0; i < inputCount; i++) {
    const resp = await fetch(apiUrl(`api/jobs/${encodeURIComponent(primaryJobId)}/images/input/${i}`));
    if (!resp.ok) throw new Error(`input image ${i} fetch returned HTTP ${resp.status}`);
    const blob = await resp.blob();
    if (!blob.type.startsWith("image/")) {
      throw new Error(`input image ${i} returned ${blob.type || "an unknown content type"}`);
    }
    blobs.push(blob);
  }
  return blobs;
}

function setComposerFromSplitSource(sourcePrompt, blobs) {
  if (blobs.length > 0) setImagesFromBlobs(blobs);
  else clearImage();
  MultiImageTextEntry.replace(promptBox, sourcePrompt);
  if (mcpheeCtl) mcpheeCtl.refresh();
  if (mcpheePanel && !mcpheePanelContainer.hidden) mcpheePanel.refresh();
}

function restoreComposerOutputOptionsFromCard(jobCard) {
  const recorded = jobCard?.dataset || {};
  if (recorded.optShape) el("opt-shape").value = recorded.optShape;
  if (recorded.optDetail) el("opt-detail").value = recorded.optDetail;
  if (recorded.optQuality) el("opt-quality").value = recorded.optQuality;
  if (recorded.optModeration) el("opt-moderation").value = recorded.optModeration;
  if (recorded.optN) el("opt-n").value = recorded.optN;
  if (typeof updateShapeOptionLabel === "function") updateShapeOptionLabel();
}

function restoreComposerImageMakersFromCard(jobCard) {
  if (!jobCard) return [];
  const recorded = [...jobCard.querySelectorAll(".cell")]
    .map((c) => c.dataset.gen)
    .filter((key) => key && !isDescribeGenKey(key));
  if (recorded.length > 0) {
    applyComposerImageSelection(recorded);
  }
  return recorded;
}

window.restoreRewriteSetupFromJob = async function restoreRewriteSetupFromJob({
  jobId = "",
  card = null,
  rewrite = null,
  writerKeys = [],
  openRewrite = true,
} = {}) {
  const jobCard = card || (jobId ? el(`job-${jobId}`) : null);
  const blobs = jobId ? await fetchPrimaryJobInputBlobs(jobId) : [];
  let restoredSketch = null;
  let sketchNotice = "";
  if (blobs.length > 0 && jobCard?.dataset?.sketchComposer) {
    let parsed;
    try {
      parsed = JSON.parse(jobCard.dataset.sketchComposer);
    } catch {
      parsed = null;
    }
    if (parsed && typeof normalizeRecordedSketchState === "function" && typeof prepareRestoredSketch === "function") {
      const state = normalizeRecordedSketchState(parsed, blobs.length);
      restoredSketch = await prepareRestoredSketch(blobs[state.inputIndex], state);
    }
  } else if (blobs.length > 0 && typeof promptHasSketchLegend === "function"
      && promptHasSketchLegend(rewrite?.sourcePrompt || "")) {
    sketchNotice = jobCard?.dataset?.sketchComposerKnown === "true"
      ? "This prompt has composition guidance but no linked editable sketch. The editor starts blank; existing attachments are unchanged."
      : "This job predates recorded sketch identity, so no attachment can safely be chosen for editing. The editor starts blank; existing attachments are unchanged.";
  }
  if (blobs.length > 0) {
    setImagesFromBlobs(blobs, { restoredSketch, sketchNotice });
  } else {
    clearImage();
  }
  MultiImageTextEntry.replace(promptBox, rewrite?.sourcePrompt || "");
  if (typeof clearPromptAdviceLink === "function") clearPromptAdviceLink();
  if (mcpheeCtl) mcpheeCtl.refresh();
  if (mcpheePanel && !mcpheePanelContainer.hidden) mcpheePanel.refresh();
  restoreComposerOutputOptionsFromCard(jobCard);
  setStage1Mode(openRewrite ? "rewrite" : "direct");
  restoreComposerImageMakersFromCard(jobCard);

  if (openRewrite) {
    const resolvedWriters = [];
    for (const rawKey of writerKeys || []) {
      const found = stage1FindWriter("rewrite", rawKey);
      if (found?.available && !resolvedWriters.includes(found.key)) {
        resolvedWriters.push(found.key);
      }
    }
    if (resolvedWriters.length > 0) {
      stage1WritersByMode.rewrite = resolvedWriters;
      stage1WritersCustomized.rewrite = true;
      renderStage1Writers();
    }
    MultiImageTextEntry.replace(stage1RewriteInstruction, rewrite?.instruction || "");
    stage1RewriteClearBtn.hidden = stage1RewriteInstruction.value.length === 0;
    renderStage1PresetSelector("rewrite");
    renderStage1ActionRow();
    stage1Bar.scrollIntoView({ behavior: "smooth", block: "nearest" });
    promptBox.focus({ preventScroll: true });
    return;
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
  promptBox.focus({ preventScroll: true });
};

window.restoreDescribeSetupFromJob = async function restoreDescribeSetupFromJob({
  sourceJobId = "",
  sourceInputIndex = 0,
  vizCard = null,
  describerKeys = [],
  instruction = "",
  layoutMode = "",
} = {}) {
  const blob = await fetchJobInputImageBlob(sourceJobId, sourceInputIndex);
  setImagesFromBlobs([blob]);
  setPendingDescribeSketch(null);
  const availDescribers = new Set(stage1AvailableDescribeOptions().map((g) => g.key));
  const resolvedDescribers = [...new Set((describerKeys || []).filter((k) => availDescribers.has(k)))];
  if (resolvedDescribers.length > 0) {
    setStage1DescribeModels(resolvedDescribers);
  }
  promptSplitSettings.describeUseLayoutMap = layoutMode === "gemini-layout";
  if (stage1DescribeLayoutToggle) {
    stage1DescribeLayoutToggle.checked = !!promptSplitSettings.describeUseLayoutMap;
  }
  if (vizCard) {
    restoreComposerOutputOptionsFromCard(vizCard);
    const recordedViz = [...vizCard.querySelectorAll(".cell")]
      .map((c) => c.dataset.gen)
      .filter((key) => key && !isDescribeGenKey(key));
    if (recordedViz.length > 0) {
      promptSplitSettings.describeVisualizers = recordedViz;
    }
  }
  try {
    persistPersonalConfigurationSnapshot();
  } catch {}
  setStage1Mode("describe");
  if (vizCard) {
    const recordedViz = [...vizCard.querySelectorAll(".cell")]
      .map((c) => c.dataset.gen)
      .filter((key) => key && !isDescribeGenKey(key));
    if (recordedViz.length > 0) {
      applyComposerImageSelection(recordedViz);
    }
  }
  if (stage1DescribeInstruction) {
    const instr = instruction || describeConfig?.defaultInstruction || "";
    MultiImageTextEntry.replace(stage1DescribeInstruction, instr);
    saveStage1DescribeSettings();
    renderStage1PresetSelector("describe");
  }
  refreshStage1DescribeImageNotice();
  renderStage1ActionRow();
  stage1Bar.scrollIntoView({ behavior: "smooth", block: "nearest" });
  stage1DescribeInstruction?.focus({ preventScroll: true });
};

function collectSplitSeriesPageVariants(group, gen) {
  const partsHost = group.querySelector(":scope > .split-group-parts");
  const expectedCount = Number(group.dataset.splitCount || partsHost?.dataset.splitCount || 0);
  if (!partsHost || expectedCount < 2) return null;
  const cards = [...partsHost.querySelectorAll(":scope > .job")]
    .sort((a, b) => Number(a.dataset.splitIndex || 0) - Number(b.dataset.splitIndex || 0));
  if (cards.length !== expectedCount) return null;
  const variants = [];
  for (let i = 0; i < expectedCount; i++) {
    const card = cards[i];
    if (Number(card.dataset.splitIndex) !== i + 1) return null;
    if (card.dataset.state !== "done" || card.dataset.canHide === "false") return null;
    const cell = card.querySelector(`.cell[data-gen="${CSS.escape(gen)}"]`);
    if (!cell || cell.dataset.state !== "done") return null;
    const anchors = [...cell.querySelectorAll('a[data-viewer-image="true"]:not([data-result-kind="text"])')]
      .sort((a, b) => Number(a.dataset.imageIndex || 0) - Number(b.dataset.imageIndex || 0));
    if (!anchors.length) return null;
    const thumbs = anchors.map((a) => a.querySelector("img")?.src || a.href);
    variants.push({
      index: i + 1,
      title: card.dataset.splitTitle || "",
      jobId: card.dataset.jobId || "",
      thumbs,
    });
  }
  return variants;
}

function refreshSplitGroupSheets(group) {
  if (!group) return;
  const groupId = group.dataset.splitGroup || "";
  const partsHost = group.querySelector(":scope > .split-group-parts");
  const expectedCount = Number(group.dataset.splitCount || partsHost?.dataset.splitCount || 0);
  const cards = partsHost ? [...partsHost.querySelectorAll(":scope > .job")] : [];
  const makers = partsHost ? [...partsHost.querySelectorAll(":scope > .split-maker")] : [];

  const allPresent = expectedCount >= 2 && cards.length === expectedCount;
  const allDone = allPresent && cards.every((c) => c.dataset.state === "done");
  const hasHidden = cards.some((c) =>
    isPromptHidden(c.dataset.jobId)
    || [...hiddenImageKeys].some((key) => key.startsWith(`${c.dataset.jobId}|`)));
  const ready = !!groupId && allDone && !hasHidden && makers.length > 0;

  for (const link of group.querySelectorAll(":scope > .split-group-head .split-group-sheet-link")) {
    link.hidden = !ready;
  }

  const showPerMakerSheets = ready && makers.length >= 2;
  for (const maker of makers) {
    const gen = maker.dataset.gen || "";
    const existingSheets = maker.querySelector(":scope > .split-maker-sheets");
    if (!showPerMakerSheets) {
      existingSheets?.remove();
    } else if (!existingSheets && gen) {
      const wrap = document.createElement("span");
      wrap.className = "split-maker-sheets";

      const fullLink = document.createElement("a");
      fullLink.className = "split-maker-sheet-full";
      fullLink.href = apiUrl(`api/split-groups/${encodeURIComponent(groupId)}/contact-sheet?text=full&gen=${encodeURIComponent(gen)}`);
      fullLink.target = "_blank";
      fullLink.rel = "noopener";
      fullLink.textContent = "sheet (full text)";
      fullLink.title = `Open one PNG with all pages from ${genLabel(gen)} plus full prompts`;

      const noTextLink = document.createElement("a");
      noTextLink.className = "split-maker-sheet-notext";
      noTextLink.href = apiUrl(`api/split-groups/${encodeURIComponent(groupId)}/contact-sheet?text=none&gen=${encodeURIComponent(gen)}`);
      noTextLink.target = "_blank";
      noTextLink.rel = "noopener";
      noTextLink.textContent = "sheet (no text)";
      noTextLink.title = `Open one PNG with all pages from ${genLabel(gen)} without full prompts`;

      wrap.append(fullLink, noTextLink);
      maker.appendChild(wrap);
    }

    const existingShare = maker.querySelector(":scope > .split-maker-series-share");
    const canShareSeries = ready && !!gen && vibecodersAvailable
      && !!collectSplitSeriesPageVariants(group, gen);
    if (!canShareSeries) {
      existingShare?.remove();
    } else if (!existingShare) {
      const shareBtn = document.createElement("button");
      shareBtn.type = "button";
      shareBtn.className = "split-maker-series-share";
      shareBtn.dataset.vibecodersSeriesSend = "true";
      shareBtn.dataset.splitGroup = groupId;
      shareBtn.dataset.generator = gen;
      shareBtn.addEventListener("click", () => {
        const variants = collectSplitSeriesPageVariants(group, gen);
        if (!variants) return;
        sendSeriesToVibecoders(groupId, gen, variants);
      });
      paintVibecodersSeriesButton(shareBtn);
      maker.appendChild(shareBtn);
    } else {
      paintVibecodersSeriesButton(existingShare);
    }
  }
}

function enhanceSplitGroupHeader(group, split, card) {
  if (split.exchangeId && !group.dataset.splitExchangeId) {
    group.dataset.splitExchangeId = split.exchangeId;
  }
  if (split.count && !group.dataset.splitCount) {
    group.dataset.splitCount = String(split.count);
  }
  if (!group.dataset.splitPrimaryJobId || split.index === 1) {
    group.dataset.splitPrimaryJobId = card.dataset.jobId;
  }
  if (group.dataset.splitControlsWired === "true") return;
  group.dataset.splitControlsWired = "true";

  const heading = group.querySelector(":scope > h3");
  if (!heading) return;

  const headRow = document.createElement("div");
  headRow.className = "split-group-head";
  heading.before(headRow);
  headRow.appendChild(heading);

  const actions = document.createElement("div");
  actions.className = "split-group-actions";

  const groupId = group.dataset.splitGroup || split.groupId || "";

  const sheetFullLink = document.createElement("a");
  sheetFullLink.className = "split-group-sheet-link split-group-sheet-full";
  sheetFullLink.href = apiUrl(`api/split-groups/${encodeURIComponent(groupId)}/contact-sheet?text=full`);
  sheetFullLink.target = "_blank";
  sheetFullLink.rel = "noopener";
  sheetFullLink.textContent = "contact sheet (full text)";
  sheetFullLink.title = "Open one combined PNG with every page from every model plus all full prompts";
  sheetFullLink.hidden = true;

  const sheetNoTextLink = document.createElement("a");
  sheetNoTextLink.className = "split-group-sheet-link split-group-sheet-notext";
  sheetNoTextLink.href = apiUrl(`api/split-groups/${encodeURIComponent(groupId)}/contact-sheet?text=none`);
  sheetNoTextLink.target = "_blank";
  sheetNoTextLink.rel = "noopener";
  sheetNoTextLink.textContent = "contact sheet (no text)";
  sheetNoTextLink.title = "Open one combined PNG with every page from every model without the full prompt text";
  sheetNoTextLink.hidden = true;

  const copyAllBtn = document.createElement("button");
  copyAllBtn.type = "button";
  copyAllBtn.className = "split-group-copy-all";
  copyAllBtn.textContent = "copy all pages";
  copyAllBtn.title = "Copy the text of all pages in this series as one combined block";

  const copyNote = document.createElement("span");
  copyNote.className = "split-group-copy-note";
  copyNote.setAttribute("role", "status");
  copyNote.hidden = true;

  const sourceBtn = document.createElement("button");
  sourceBtn.type = "button";
  sourceBtn.className = "split-group-source-btn";
  sourceBtn.textContent = "source prompt";
  sourceBtn.setAttribute("aria-expanded", "false");

  const resplitBtn = document.createElement("button");
  resplitBtn.type = "button";
  resplitBtn.className = "split-group-resplit";
  resplitBtn.textContent = "re-split";
  resplitBtn.title = "Load the original prompt, inputs, and split instructions into Stage 1 to split again";

  const rerenderBtn = document.createElement("button");
  rerenderBtn.type = "button";
  rerenderBtn.className = "split-group-rerender";
  rerenderBtn.textContent = "re-render plan";
  rerenderBtn.title = "Open this saved split plan in the Stage-1 review tray to pick new image models without re-calling the text model";

  const setSourceBtn = document.createElement("button");
  setSourceBtn.type = "button";
  setSourceBtn.className = "split-group-set-source";
  setSourceBtn.textContent = "set source active";
  setSourceBtn.title = "Load the original unsplit prompt and input images into the composer";

  actions.append(
    sheetFullLink,
    sheetNoTextLink,
    copyAllBtn,
    copyNote,
    sourceBtn,
    resplitBtn,
    rerenderBtn,
    setSourceBtn);
  headRow.appendChild(actions);

  const actionError = document.createElement("p");
  actionError.className = "split-group-action-error";
  actionError.setAttribute("role", "alert");
  actionError.hidden = true;

  const sourcePanel = document.createElement("div");
  sourcePanel.className = "split-group-source-panel";
  sourcePanel.hidden = true;

  const reason = group.querySelector(":scope > .split-group-reason");
  if (reason) reason.after(actionError, sourcePanel);
  else headRow.after(actionError, sourcePanel);

  const showGroupError = (text) => {
    actionError.textContent = text;
    actionError.hidden = !text;
  };

  let copyNoteTimer = 0;
  copyAllBtn.addEventListener("click", async () => {
    showGroupError("");
    const partCards = [...group.querySelectorAll(".split-group-parts > .job")]
      .sort((a, b) => Number(a.dataset.splitIndex || 0) - Number(b.dataset.splitIndex || 0));
    const pages = partCards.map((partCard, idx) => ({
      index: Number(partCard.dataset.splitIndex || idx + 1),
      title: partCard.dataset.splitTitle || "",
      prompt: partCard.querySelector(".job-prompt")?.textContent || "",
    })).filter((p) => p.prompt.length > 0);
    if (!pages.length) {
      showGroupError("No page prompts are loaded for this series.");
      return;
    }
    const block = formatSplitPagesCopyBlock(pages);
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard API unavailable");
      await navigator.clipboard.writeText(block);
      copyNote.textContent = `copied ${pages.length} pages`;
      copyNote.hidden = false;
      if (copyNoteTimer) clearTimeout(copyNoteTimer);
      copyNoteTimer = setTimeout(() => {
        copyNote.hidden = true;
        copyNoteTimer = 0;
      }, 2000);
    } catch {
      showGroupError("Could not copy all pages to the clipboard.");
    }
  });

  sourceBtn.addEventListener("click", async () => {
    if (!sourcePanel.hidden) {
      sourcePanel.hidden = true;
      sourceBtn.setAttribute("aria-expanded", "false");
      return;
    }
    showGroupError("");
    sourceBtn.disabled = true;
    try {
      const record = await fetchSplitExchangeRecord(
        group.dataset.splitExchangeId,
        group.dataset.splitPrimaryJobId);
      sourcePanel.replaceChildren();
      const fields = [
        ["Original source prompt", record.sourcePrompt],
        ["Split instruction", record.instruction],
        ["Style note", record.styleNote],
        ["Suggested series AR", record.suggestedShape ? stage1ShapeLabel(record.suggestedShape, false) : ""],
      ];
      for (const [label, value] of fields) {
        if (!value) continue;
        const block = document.createElement("div");
        block.className = "split-source-block";
        const headingEl = document.createElement("strong");
        headingEl.textContent = label;
        const textEl = document.createElement("pre");
        textEl.className = "split-source-text";
        textEl.textContent = value;
        block.append(headingEl, textEl);
        sourcePanel.appendChild(block);
      }
      sourcePanel.hidden = false;
      sourceBtn.setAttribute("aria-expanded", "true");
    } catch (error) {
      showGroupError(`Could not load source prompt: ${error.message || error}`);
    } finally {
      sourceBtn.disabled = false;
    }
  });

  setSourceBtn.addEventListener("click", async () => {
    showGroupError("");
    setSourceBtn.disabled = true;
    try {
      const primaryJobId = group.dataset.splitPrimaryJobId;
      const [record, blobs] = await Promise.all([
        fetchSplitExchangeRecord(group.dataset.splitExchangeId, primaryJobId),
        fetchPrimaryJobInputBlobs(primaryJobId),
      ]);
      setComposerFromSplitSource(record.sourcePrompt, blobs);
      window.scrollTo({ top: 0, behavior: "smooth" });
      promptBox.focus({ preventScroll: true });
    } catch (error) {
      showGroupError(`Could not load source prompt: ${error.message || error}`);
    } finally {
      setSourceBtn.disabled = false;
    }
  });

  resplitBtn.addEventListener("click", async () => {
    showGroupError("");
    resplitBtn.disabled = true;
    try {
      const primaryJobId = group.dataset.splitPrimaryJobId;
      const [record, blobs] = await Promise.all([
        fetchSplitExchangeRecord(group.dataset.splitExchangeId, primaryJobId),
        fetchPrimaryJobInputBlobs(primaryJobId),
      ]);
      setComposerFromSplitSource(record.sourcePrompt, blobs);
      if (record.modelKey) {
        const found = stage1FindWriter("split", record.modelKey);
        if (found?.available) {
          stage1WritersByMode.split = [found.key];
          stage1WritersCustomized.split = true;
        }
      }
      setStage1Mode("split");
      const nextInstruction = record.instruction || promptSplitConfig?.defaultInstruction || "";
      stage1SyncingSplitInputs = true;
      try {
        MultiImageTextEntry.replace(stage1SplitInstruction, nextInstruction);
        MultiImageTextEntry.replace(stage1SplitStyle, record.styleNote || "");
      } finally {
        stage1SyncingSplitInputs = false;
      }
      stage1Bar.scrollIntoView({ behavior: "smooth", block: "nearest" });
      stage1SplitInstruction.focus();
    } catch (error) {
      showGroupError(`Could not prepare re-split: ${error.message || error}`);
    } finally {
      resplitBtn.disabled = false;
    }
  });

  rerenderBtn.addEventListener("click", async () => {
    showGroupError("");
    rerenderBtn.disabled = true;
    try {
      const primaryJobId = group.dataset.splitPrimaryJobId;
      const [record, blobs] = await Promise.all([
        fetchSplitExchangeRecord(group.dataset.splitExchangeId, primaryJobId),
        fetchPrimaryJobInputBlobs(primaryJobId),
      ]);
      if (record.status !== "succeeded" || !Array.isArray(record.images) || record.images.length < 2) {
        throw new Error("This saved split has no multi-part plan to re-render.");
      }
      const composerGens = checkedGeneratorKeys().filter((key) => !isDescribeGenKey(key));
      const groupGens = [...group.querySelectorAll(".split-maker")]
        .map((node) => node.dataset.gen)
        .filter((key) => key && generators.some((g) => g.key === key && g.available));
      const initialGens = composerGens.length ? composerGens : groupGens;
      const cardState = createReadySplitCardState(record, {
        blobs,
        initialGens,
        sourceJobId: primaryJobId || "",
        fallbackModelLabel: split.modelLabel,
      });
      if (!cardState.plan.reason && split.reason) cardState.plan.reason = split.reason;
      addStage1Card(cardState);
      saveStage1TraySnapshot();
      stage1ResultsSection.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (error) {
      showGroupError(`Could not open saved split plan: ${error.message || error}`);
    } finally {
      rerenderBtn.disabled = false;
    }
  });
}

// ---------- Feed Rewrite-Group Round-Trip Controls ----------

function refreshRewriteGroupHeader(group) {
  if (!group) return;
  const groupId = group.dataset.rewriteGroup || "";
  const itemsHost = group.querySelector(":scope > .rewrite-group-items");
  const cards = itemsHost ? [...itemsHost.querySelectorAll(":scope > .job")] : [];
  const visibleCards = cards.filter((c) => !isPromptHidden(c.dataset.jobId));
  const expectedCount = Number(group.dataset.rewriteExpectedCount || 0);

  const heading = group.querySelector(":scope > .rewrite-group-head > h3");
  if (heading) {
    const countLabel = expectedCount > visibleCards.length
      ? `${visibleCards.length} of ${expectedCount} text models`
      : `${visibleCards.length} text model${visibleCards.length === 1 ? "" : "s"}`;
    heading.textContent = `Rewrite comparison · ${countLabel}`;
  }

  const flowLine = group.querySelector(":scope > .rewrite-group-flow");
  if (flowLine) {
    const writers = [];
    const endpoints = [];
    for (const card of visibleCards) {
      let rw = null;
      try { rw = card.dataset.rewrite ? JSON.parse(card.dataset.rewrite) : null; } catch {}
      if (rw?.modelLabel) {
        const name = rw.edited ? `${rw.modelLabel} (edited)` : rw.modelLabel;
        if (!writers.includes(name)) writers.push(name);
      }
      for (const cell of card.querySelectorAll(".job-cells > .cell")) {
        const label = genLabel(cell.dataset.gen);
        if (label && !endpoints.includes(label)) endpoints.push(label);
      }
    }
    flowLine.replaceChildren();
    const s1 = document.createElement("span");
    s1.className = "rewrite-flow-step";
    s1.textContent = "1. User prompt";
    const a1 = document.createElement("span");
    a1.className = "rewrite-flow-arrow";
    a1.textContent = "⇒";
    const s2 = document.createElement("span");
    s2.className = "rewrite-flow-step";
    s2.textContent = writers.length ? `2. ${writers.join(" · ")}` : "2. Text rewrite";
    const a2 = document.createElement("span");
    a2.className = "rewrite-flow-arrow";
    a2.textContent = "⇒";
    const s3 = document.createElement("span");
    s3.className = "rewrite-flow-step";
    s3.textContent = endpoints.length ? `3. ${endpoints.join(" · ")}` : "3. Image endpoints";
    flowLine.append(s1, a1, s2, a2, s3);
  }

  if (itemsHost) {
    const maxCellsPerCard = visibleCards.reduce(
      (max, c) => Math.max(max, c.querySelectorAll(".job-cells > .cell").length),
      0);
    const useColumns = visibleCards.length >= 2 && maxCellsPerCard <= 1;
    itemsHost.dataset.layout = useColumns ? "columns" : "rows";
    itemsHost.style.setProperty(
      "--rewrite-columns",
      String(Math.min(4, Math.max(1, visibleCards.length))));
  }

  const allDone = visibleCards.length >= 2 && visibleCards.every((c) => c.dataset.state === "done");
  const hasHiddenImage = visibleCards.some((c) =>
    [...hiddenImageKeys].some((key) => key.startsWith(`${c.dataset.jobId}|`)));
  const ready = !!groupId && allDone && !hasHiddenImage;
  for (const link of group.querySelectorAll(":scope > .rewrite-group-head .rewrite-group-sheet-link")) {
    link.hidden = !ready;
  }
}

function enhanceRewriteGroupHeader(group, rewrite, card) {
  if (rewrite.groupCount && !group.dataset.rewriteExpectedCount) {
    group.dataset.rewriteExpectedCount = String(rewrite.groupCount);
  }
  if (!group.dataset.rewritePrimaryJobId || rewrite.groupIndex === 1) {
    group.dataset.rewritePrimaryJobId = card.dataset.jobId;
  }
  if (group.dataset.rewriteControlsWired === "true") return;
  group.dataset.rewriteControlsWired = "true";

  const headRow = group.querySelector(":scope > .rewrite-group-head");
  if (!headRow) return;

  const groupId = group.dataset.rewriteGroup || rewrite.groupId || "";
  const actions = document.createElement("div");
  actions.className = "rewrite-group-actions";

  const sheetFullLink = document.createElement("a");
  sheetFullLink.className = "rewrite-group-sheet-link rewrite-group-sheet-full";
  sheetFullLink.href = apiUrl(`api/rewrite-groups/${encodeURIComponent(groupId)}/contact-sheet?text=full`);
  sheetFullLink.target = "_blank";
  sheetFullLink.rel = "noopener";
  sheetFullLink.textContent = "contact sheet (full text)";
  sheetFullLink.title = "Open one combined PNG showing the user prompt, each writer model's rewrite, and every rendered image";
  sheetFullLink.hidden = true;

  const sheetNoTextLink = document.createElement("a");
  sheetNoTextLink.className = "rewrite-group-sheet-link rewrite-group-sheet-notext";
  sheetNoTextLink.href = apiUrl(`api/rewrite-groups/${encodeURIComponent(groupId)}/contact-sheet?text=none`);
  sheetNoTextLink.target = "_blank";
  sheetNoTextLink.rel = "noopener";
  sheetNoTextLink.textContent = "contact sheet (no text)";
  sheetNoTextLink.title = "Open one combined PNG comparing all writer models' rendered images with Writer => Endpoint labels";
  sheetNoTextLink.hidden = true;

  const rerewriteBtn = document.createElement("button");
  rerewriteBtn.type = "button";
  rerewriteBtn.className = "rewrite-group-rerewrite";
  rerewriteBtn.textContent = "re-rewrite";
  rerewriteBtn.title = "Load the original user prompt, inputs, editing instruction, and writer models into Stage 1 Rewrite";

  const setSourceBtn = document.createElement("button");
  setSourceBtn.type = "button";
  setSourceBtn.className = "rewrite-group-set-source";
  setSourceBtn.textContent = "set source active";
  setSourceBtn.title = "Load the original user prompt and input images into the composer";

  actions.append(sheetFullLink, sheetNoTextLink, rerewriteBtn, setSourceBtn);
  headRow.appendChild(actions);

  const actionError = document.createElement("p");
  actionError.className = "rewrite-group-action-error";
  actionError.setAttribute("role", "alert");
  actionError.hidden = true;
  headRow.after(actionError);

  const showError = (text) => {
    actionError.textContent = text;
    actionError.hidden = !text;
  };

  setSourceBtn.addEventListener("click", async () => {
    showError("");
    setSourceBtn.disabled = true;
    try {
      const primaryJobId = group.dataset.rewritePrimaryJobId;
      await window.restoreRewriteSetupFromJob({
        jobId: primaryJobId,
        card: primaryJobId ? el(`job-${primaryJobId}`) : null,
        rewrite,
        openRewrite: false,
      });
    } catch (error) {
      showError(`Could not load user prompt: ${error.message || error}`);
    } finally {
      setSourceBtn.disabled = false;
    }
  });

  rerewriteBtn.addEventListener("click", async () => {
    showError("");
    rerewriteBtn.disabled = true;
    try {
      const primaryJobId = group.dataset.rewritePrimaryJobId;
      const writerKeys = [];
      for (const jobCard of group.querySelectorAll(".rewrite-group-items > .job")) {
        let rw = null;
        try { rw = jobCard.dataset.rewrite ? JSON.parse(jobCard.dataset.rewrite) : null; } catch {}
        if (!rw?.model) continue;
        const found = stage1FindWriter("rewrite", rw.model);
        if (found?.available && !writerKeys.includes(found.key)) {
          writerKeys.push(found.key);
        }
      }
      await window.restoreRewriteSetupFromJob({
        jobId: primaryJobId,
        card: primaryJobId ? el(`job-${primaryJobId}`) : null,
        rewrite,
        writerKeys,
        openRewrite: true,
      });
    } catch (error) {
      showError(`Could not prepare re-rewrite: ${error.message || error}`);
    } finally {
      rerewriteBtn.disabled = false;
    }
  });
}

async function fetchJobInputImageBlob(jobId, inputIndex = 0) {
  if (!jobId) throw new Error("Missing source job id.");
  const idx = Math.max(0, Number(inputIndex) || 0);
  const resp = await fetch(apiUrl(`api/jobs/${encodeURIComponent(jobId)}/images/input/${idx}`));
  if (!resp.ok) throw new Error(`input image ${idx} fetch returned HTTP ${resp.status}`);
  const blob = await resp.blob();
  if (!blob.type.startsWith("image/")) {
    throw new Error(`input image ${idx} returned ${blob.type || "an unknown content type"}`);
  }
  return blob;
}

function refreshDescribeVizGroupHeader(group) {
  if (!group) return;
  const groupId = group.dataset.describeVizGroup || "";
  const itemsHost = group.querySelector(":scope > .describe-viz-group-items");
  const cards = itemsHost ? [...itemsHost.querySelectorAll(":scope > .job")] : [];
  const visibleCards = cards.filter((c) => !isPromptHidden(c.dataset.jobId));
  const expectedCount = Number(group.dataset.describeVizExpectedCount || 0);

  const heading = group.querySelector(":scope > .describe-viz-group-head > h3");
  if (heading) {
    const countLabel = expectedCount > visibleCards.length
      ? `${visibleCards.length} of ${expectedCount} descriptions`
      : `${visibleCards.length} description${visibleCards.length === 1 ? "" : "s"}`;
    heading.textContent = `Describe → Visualize comparison · ${countLabel}`;
  }

  const flowLine = group.querySelector(":scope > .describe-viz-group-flow");
  if (flowLine) {
    const describers = [];
    const endpoints = [];
    for (const card of visibleCards) {
      let dv = null;
      try { dv = card.dataset.describeViz ? JSON.parse(card.dataset.describeViz) : null; } catch {}
      if (dv?.describerLabel) {
        const name = dv.edited ? `${dv.describerLabel} (edited)` : dv.describerLabel;
        if (!describers.includes(name)) describers.push(name);
      }
      for (const cell of card.querySelectorAll(".job-cells > .cell")) {
        const label = genLabel(cell.dataset.gen);
        if (label && !endpoints.includes(label)) endpoints.push(label);
      }
    }
    flowLine.replaceChildren();
    const s1 = document.createElement("span");
    s1.className = "rewrite-flow-step";
    s1.textContent = "1. Source image";
    const a1 = document.createElement("span");
    a1.className = "rewrite-flow-arrow";
    a1.textContent = "⇒";
    const s2 = document.createElement("span");
    s2.className = "rewrite-flow-step";
    s2.textContent = describers.length ? `2. ${describers.join(" · ")}` : "2. Image descriptions";
    const a2 = document.createElement("span");
    a2.className = "rewrite-flow-arrow";
    a2.textContent = "⇒";
    const s3 = document.createElement("span");
    s3.className = "rewrite-flow-step";
    s3.textContent = endpoints.length ? `3. ${endpoints.join(" · ")}` : "3. Visualizer endpoints";
    flowLine.append(s1, a1, s2, a2, s3);
  }

  if (itemsHost) {
    const maxCellsPerCard = visibleCards.reduce(
      (max, c) => Math.max(max, c.querySelectorAll(".job-cells > .cell").length),
      0);
    const useColumns = visibleCards.length >= 2 && maxCellsPerCard <= 1;
    itemsHost.dataset.layout = useColumns ? "columns" : "rows";
    itemsHost.style.setProperty(
      "--describe-viz-columns",
      String(Math.min(4, Math.max(1, visibleCards.length))));
  }

  const allDone = visibleCards.length >= 2 && visibleCards.every((c) => c.dataset.state === "done");
  const hasHiddenImage = visibleCards.some((c) =>
    [...hiddenImageKeys].some((key) => key.startsWith(`${c.dataset.jobId}|`)));
  const ready = !!groupId && allDone && !hasHiddenImage;
  for (const link of group.querySelectorAll(":scope > .describe-viz-group-head .describe-viz-group-sheet-link")) {
    link.hidden = !ready;
  }
}

function enhanceDescribeVizGroupHeader(group, describeViz) {
  if (describeViz.groupCount && !group.dataset.describeVizExpectedCount) {
    group.dataset.describeVizExpectedCount = String(describeViz.groupCount);
  }
  if (!group.dataset.describeVizSourceJobId && describeViz.sourceJobId) {
    group.dataset.describeVizSourceJobId = describeViz.sourceJobId;
    group.dataset.describeVizSourceInputIndex = String(describeViz.sourceInputIndex || 0);
  }
  if (group.dataset.describeVizControlsWired === "true") return;
  group.dataset.describeVizControlsWired = "true";

  const headRow = group.querySelector(":scope > .describe-viz-group-head");
  if (!headRow) return;

  const groupId = group.dataset.describeVizGroup || describeViz.groupId || "";
  const actions = document.createElement("div");
  actions.className = "describe-viz-group-actions";

  const sheetFullLink = document.createElement("a");
  sheetFullLink.className = "describe-viz-group-sheet-link describe-viz-group-sheet-full";
  sheetFullLink.href = apiUrl(`api/describe-viz-groups/${encodeURIComponent(groupId)}/contact-sheet?text=full`);
  sheetFullLink.target = "_blank";
  sheetFullLink.rel = "noopener";
  sheetFullLink.textContent = "contact sheet (full text)";
  sheetFullLink.title = "Open one combined PNG showing the source image, each describer's prompt, and every visualized image";
  sheetFullLink.hidden = true;

  const sheetNoTextLink = document.createElement("a");
  sheetNoTextLink.className = "describe-viz-group-sheet-link describe-viz-group-sheet-notext";
  sheetNoTextLink.href = apiUrl(`api/describe-viz-groups/${encodeURIComponent(groupId)}/contact-sheet?text=none`);
  sheetNoTextLink.target = "_blank";
  sheetNoTextLink.rel = "noopener";
  sheetNoTextLink.textContent = "contact sheet (no text)";
  sheetNoTextLink.title = "Open one combined PNG showing the source image and each Describer => Visualizer panel";
  sheetNoTextLink.hidden = true;

  const revisBtn = document.createElement("button");
  revisBtn.type = "button";
  revisBtn.className = "describe-viz-group-revis";
  revisBtn.textContent = "re-visualize descriptions";
  revisBtn.title = "Load the recorded descriptions back into Stage 1 to edit or re-visualize with different image models";

  const redescBtn = document.createElement("button");
  redescBtn.type = "button";
  redescBtn.className = "describe-viz-group-redesc";
  redescBtn.textContent = "re-describe image";
  redescBtn.title = "Load the source image and describe instruction back into Stage 1 Describe";

  actions.append(sheetFullLink, sheetNoTextLink, revisBtn, redescBtn);
  headRow.appendChild(actions);

  const actionError = document.createElement("p");
  actionError.className = "describe-viz-group-action-error";
  actionError.setAttribute("role", "alert");
  actionError.hidden = true;
  headRow.after(actionError);

  const showError = (text) => {
    actionError.textContent = text;
    actionError.hidden = !text;
  };

  revisBtn.addEventListener("click", async () => {
    showError("");
    revisBtn.disabled = true;
    try {
      const sourceId = group.dataset.describeVizSourceJobId || describeViz.sourceJobId;
      const inputIdx = Number(group.dataset.describeVizSourceInputIndex ?? describeViz.sourceInputIndex ?? 0) || 0;
      await window.openDescribeJobInStage1(sourceId, inputIdx);
    } catch (error) {
      showError(`Could not open descriptions: ${error.message || error}`);
    } finally {
      revisBtn.disabled = false;
    }
  });

  redescBtn.addEventListener("click", async () => {
    showError("");
    redescBtn.disabled = true;
    try {
      const sourceId = group.dataset.describeVizSourceJobId || describeViz.sourceJobId;
      const inputIdx = Number(group.dataset.describeVizSourceInputIndex ?? describeViz.sourceInputIndex ?? 0) || 0;
      const cards = [...group.querySelectorAll(":scope > .describe-viz-group-items > .job")];
      const describerKeys = [];
      for (const jobCard of cards) {
        let dv = null;
        try { dv = jobCard.dataset.describeViz ? JSON.parse(jobCard.dataset.describeViz) : null; } catch {}
        if (dv?.describerKey && !describerKeys.includes(dv.describerKey)) {
          describerKeys.push(dv.describerKey);
        }
      }
      await window.restoreDescribeSetupFromJob({
        sourceJobId: sourceId,
        sourceInputIndex: inputIdx,
        vizCard: cards[0] || null,
        describerKeys,
        instruction: describeViz.instruction || "",
        layoutMode: describeViz.layoutMode || "",
      });
    } catch (error) {
      showError(`Could not prepare re-describe: ${error.message || error}`);
    } finally {
      redescBtn.disabled = false;
    }
  });
}

// ---------- Wire DOM Listeners ----------

for (const tab of stage1Bar.querySelectorAll("[data-stage1-mode]")) {
  tab.addEventListener("click", () => setStage1Mode(tab.dataset.stage1Mode));
}

if (promptSplitBtn) {
  promptSplitBtn.addEventListener("click", () => {
    setStage1Mode("split", { focus: true });
  });
}

stage1AddWriterBtn.addEventListener("click", () => {
  const wMode = activeStage1WriterMode();
  if (!wMode) return;
  const writers = ensureStage1WritersForMode(wMode);
  const next = stage1AvailableWriterOptions(wMode)
    .find((entry) => !writers.includes(entry.key));
  if (!next) return;
  writers.push(next.key);
  stage1WritersCustomized[wMode] = true;
  renderStage1Writers();
  renderStage1ActionRow();
});

stage1MakeDefaultBtn.addEventListener("click", () => {
  const wMode = activeStage1WriterMode();
  if (!wMode) return;
  const writers = ensureStage1WritersForMode(wMode);
  const firstKey = writers[0];
  const entry = stage1FindWriter(wMode, firstKey);
  if (!entry?.available) return;
  const slot = stage1SlotForMode(wMode);
  promptToolModels[slot] = entry.key;
  if (writers.length === 1) stage1WritersCustomized[wMode] = false;
  renderPromptAssistantModelSelectors();
  applyPromptAssistantModels();
  try {
    persistPersonalConfigurationSnapshot();
    stage1MakeDefaultBtn.hidden = true;
    stage1RunNote.textContent = `${entry.label} saved as default.`;
  } catch (error) {
    stage1Error.textContent = `Could not save default model: ${error.message || error}`;
  }
});

stage1RewriteInstruction.addEventListener("input", () => {
  stage1RewriteClearBtn.hidden = stage1RewriteInstruction.value.length === 0;
  renderStage1PresetSelector("rewrite");
});
stage1RewriteClearBtn.addEventListener("click", () => {
  MultiImageTextEntry.replace(stage1RewriteInstruction, "");
  stage1RewriteClearBtn.hidden = true;
  renderStage1PresetSelector("rewrite");
  stage1RewriteInstruction.focus();
});

stage1SplitInstruction.addEventListener("input", () => {
  saveStage1SplitSettings();
  renderStage1PresetSelector("split");
});
stage1SplitStyle.addEventListener("input", saveStage1SplitSettings);
stage1SplitDefaultBtn.addEventListener("click", () => {
  const def = promptSplitConfig?.defaultInstruction || "";
  MultiImageTextEntry.replace(stage1SplitInstruction, def);
  saveStage1SplitSettings();
  renderStage1PresetSelector("split");
  stage1SplitInstruction.focus();
});

for (const mode of ["split", "rewrite", "describe"]) {
  const dom = stage1PresetDom(mode);
  dom.select?.addEventListener("change", () => applyStage1PresetSelection(mode));
  dom.saveBtn?.addEventListener("click", () => openStage1PresetSaveBar(mode));
  dom.deleteBtn?.addEventListener("click", () => deleteSelectedStage1PersonalPreset(mode));
  dom.confirmBtn?.addEventListener("click", () => saveStage1PersonalPreset(mode));
  dom.cancelBtn?.addEventListener("click", () => {
    if (dom.bar) dom.bar.hidden = true;
    stage1Error.textContent = "";
  });
  dom.nameInput?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      saveStage1PersonalPreset(mode);
    } else if (event.key === "Escape") {
      event.preventDefault();
      if (dom.bar) dom.bar.hidden = true;
      stage1Error.textContent = "";
    }
  });
}
refreshStage1PresetSelectors();

stage1DescribeInstruction?.addEventListener("input", () => {
  saveStage1DescribeSettings();
  renderStage1PresetSelector("describe");
});
stage1DescribeDefaultBtn?.addEventListener("click", () => {
  const def = describeConfig?.defaultInstruction || "";
  if (stage1DescribeInstruction) {
    MultiImageTextEntry.replace(stage1DescribeInstruction, def);
    saveStage1DescribeSettings();
    renderStage1PresetSelector("describe");
    stage1DescribeInstruction.focus();
  }
});
stage1DescribeModelsDefaultBtn?.addEventListener("click", () => {
  setStage1DescribeModels(stage1DefaultDescribeSelection());
});
stage1DescribeModelsAllBtn?.addEventListener("click", () => {
  setStage1DescribeModels(stage1AvailableDescribeOptions().map((g) => g.key));
});
stage1DescribeModelsNoneBtn?.addEventListener("click", () => {
  setStage1DescribeModels([], { explicitEmpty: true });
});

stage1RunBtn.addEventListener("click", () => {
  if (isStage1VisualDevActive()) {
    startStage1Run("click", { autoRenderOverride: true });
  } else {
    startStage1Run("click");
  }
});
if (stage1RunDevelopOnlyBtn) {
  stage1RunDevelopOnlyBtn.addEventListener("click", () => {
    startStage1Run("click_develop_only", { autoRenderOverride: false });
  });
}
for (const stage1Field of [
  stage1RewriteInstruction,
  stage1SplitInstruction,
  stage1SplitStyle,
  stage1DescribeInstruction,
]) {
  stage1Field?.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      startStage1Run("ctrl_enter");
    }
  });
}
if (stage1AutoRenderInput) {
  stage1AutoRenderInput.addEventListener("change", saveStage1AutoRenderSetting);
}
if (stage1DescribeLayoutToggle) {
  stage1DescribeLayoutToggle.addEventListener("change", () => {
    promptSplitSettings.describeUseLayoutMap = !!stage1DescribeLayoutToggle.checked;
    try {
      persistPersonalConfigurationSnapshot();
      stage1Error.textContent = "";
    } catch (error) {
      stage1Error.textContent = `Could not save layout toggle: ${error.message || error}`;
    }
    trackTelemetry("stage1.describe_layout_toggle", { enabled: !!stage1DescribeLayoutToggle.checked });
    renderStage1ActionRow();
  });
}
if (stage1DescribeSketchBtn) {
  stage1DescribeSketchBtn.addEventListener("click", () => {
    if (typeof window.openSketchEditorForCallback !== "function") return;
    trackTelemetry("stage1.describe_sketch_open", { hasExisting: !!stage1PendingDescribeSketch });
    const opts = stage1PendingDescribeSketch
      ? {
        blob: stage1PendingDescribeSketch.file,
        state: stage1PendingDescribeSketch.state,
        notice: "Editing custom Stage-1 Describe layout sketch. Attach Sketch to save it for this run.",
        onAttach: (result) => setPendingDescribeSketch(result),
      }
      : {
        notice: "Draw an 8-color layout sketch for Stage-1 Describe visualizers. Attach Sketch to use it.",
        onAttach: (result) => setPendingDescribeSketch(result),
      };
    window.openSketchEditorForCallback(opts).catch((error) => {
      stage1Error.textContent = `Could not open sketch editor: ${error.message || error}`;
    });
  });
}

if (stage1ResultsCancelRunningBtn) {
  stage1ResultsCancelRunningBtn.addEventListener("click", () => {
    for (const card of [...stage1Cards]) {
      if (card.status === "running") cancelStage1Card(card);
    }
  });
}

stage1ResultsClearBtn.addEventListener("click", () => {
  for (const card of [...stage1Cards]) {
    if (card.status !== "running") removeStage1Card(card);
  }
});

el("opt-shape").addEventListener("change", refreshAllStage1CardPickers);
if (stage1AutoRenderInput) {
  stage1AutoRenderInput.checked = !!promptSplitSettings.stage1AutoRender;
}
