"use strict";

// History stays on disk. Each browser page holds at most 20 complete exchanges.
window.createPromptRewrites = function ({ apiUrl, promptBox, username, applyPrompt, resolvePrompt }) {
  const panel = document.getElementById("prompt-rewrite-history");
  const list = document.getElementById("prompt-rewrite-list");
  const status = document.getElementById("prompt-rewrite-status");
  const toggle = document.getElementById("prompt-history-toggle");
  const newer = document.getElementById("prompt-history-newer");
  const older = document.getElementById("prompt-history-older");
  const buttons = [...document.querySelectorAll("[data-rewrite-model]")];
  let catalog = [], activeButtons = null, busy = false, revision = 0, historyRequest = 0;
  let cursors = [null], page = 0, nextCursor = null;
  let lastSubmittedPrompt = null;
  const originalTitle = promptBox.title;
  function refreshDraft() {
    const pending = !!promptBox.value.trim() && promptBox.value.trim() !== lastSubmittedPrompt;
    promptBox.classList.toggle("prompt-not-submitted", pending);
    promptBox.title = pending ? "Changed prompt · not yet submitted for images" : originalTitle;
    for (const section of list.querySelectorAll("section")) {
      section.classList.toggle("prompt-not-submitted",
        pending && section.querySelector("pre").textContent === promptBox.value);
    }
  }
  function submitted(prompt, sourceRevision) {
    // A late acceptance belongs to the submitted version, never a newer edit.
    if (sourceRevision !== revision || promptBox.value.trim() !== prompt) return;
    lastSubmittedPrompt = prompt;
    refreshDraft();
  }
  promptBox.addEventListener("input", () => { revision++; refreshDraft(); });
  document.getElementById("username-input").addEventListener("input", () => {
    historyRequest++;
    lastSubmittedPrompt = null;
    promptBox.classList.remove("prompt-not-submitted");
    promptBox.title = originalTitle;
    list.replaceChildren();
    status.textContent = "";
    hide();
    cursors = [null]; page = 0; nextCursor = null;
  });

  function configure(models, buttonModels) {
    catalog = models || [];
    if (Array.isArray(buttonModels)) activeButtons = buttonModels;
    buttons.forEach((button, index) => {
      const assigned = activeButtons?.[index]
        || catalog.find(item => item.model === button.dataset.rewriteModel || item.key === button.dataset.rewriteModel);
      if (assigned) {
        button.dataset.rewriteModel = assigned.model;
        button.textContent = `flesh out · ${assigned.label}`;
      }
      button.disabled = busy || !assigned?.available;
      button.title = assigned?.available
        ? `Ask ${assigned.label} to expand the current prompt while preserving its intent and explicit details.`
        : assigned?.availabilityProblem || "Rewrite configuration is unavailable.";
    });
    for (const button of list.querySelectorAll("button")) button.disabled = busy;
  }

  async function readResponse(response) {
    if (response.status === 401) { location.reload(); throw new Error("Sign in again."); }
    const poller = window.MultiImagePromptExchangePoller;
    if (poller && typeof poller.parseJsonResponse === "function") {
      const parsed = await poller.parseJsonResponse(response);
      if (!parsed.ok) throw new Error(parsed.error || `HTTP ${parsed.status}`);
      return parsed.data;
    }
    const raw = await response.text().catch(() => "");
    let body = null;
    try { body = raw.trim() ? JSON.parse(raw) : null; } catch { body = null; }
    if (!response.ok) {
      throw new Error((body && typeof body.error === "string" && body.error) || `HTTP ${response.status}`);
    }
    if (!body || typeof body !== "object") {
      throw new Error(`Server returned an unexpected non-JSON response (HTTP ${response.status}).`);
    }
    return body;
  }

  function show() {
    panel.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
  }

  function hide() {
    panel.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
  }

  function version(text, label, exchangeId, side) {
    const section = document.createElement("section");
    const heading = document.createElement("div");
    heading.className = "prompt-version-heading";
    const name = document.createElement("strong");
    name.textContent = label;
    const restore = document.createElement("button");
    restore.type = "button";
    restore.textContent = "restore this version";
    restore.disabled = busy;
    restore.addEventListener("click", () => run("restore", { exchangeId, side }));
    const pre = document.createElement("pre");
    pre.textContent = text;
    heading.append(name, restore);
    section.append(heading, pre);
    return section;
  }

  // A split's result holds one prompt per image, so its parts have no
  // restore button. Each part's job card has set active instead, and a
  // multi-part split can reopen directly in Stage 1 without re-running the LLM.
  function splitParts(resultPrompt, exchange) {
    let plan;
    try {
      plan = JSON.parse(resultPrompt);
    } catch (error) {
      const failure = document.createElement("p");
      failure.textContent = `The saved split could not be read: ${error.message}`;
      return [failure];
    }
    const headerRow = document.createElement("div");
    headerRow.className = "prompt-split-history-bar";
    const reason = document.createElement("p");
    reason.textContent = plan.imageCount === 1
      ? `Recommended one image. ${plan.reason}`
      : `Recommended ${plan.imageCount} images. ${plan.reason}`;
    headerRow.appendChild(reason);
    if (plan.imageCount >= 2 && exchange?.id && typeof window.openSavedSplitInStage1 === "function") {
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "prompt-split-open-stage1";
      openBtn.textContent = "open in Stage 1";
      openBtn.title = "Open this saved split plan in Stage 1 to edit or render without calling the text model again";
      openBtn.addEventListener("click", async () => {
        openBtn.disabled = true;
        const prev = openBtn.textContent;
        openBtn.textContent = "opening…";
        try {
          await window.openSavedSplitInStage1(exchange.id);
        } catch (error) {
          status.textContent = `Could not open split in Stage 1: ${error.message || error}`;
        } finally {
          openBtn.textContent = prev;
          openBtn.disabled = false;
        }
      });
      headerRow.appendChild(openBtn);
    }
    return [headerRow, ...plan.images.map((part, index) => {
      const section = document.createElement("section");
      const heading = document.createElement("div");
      heading.className = "prompt-version-heading";
      const name = document.createElement("strong");
      name.textContent = `Part ${index + 1} of ${plan.imageCount} · ${part.title}`;
      const pre = document.createElement("pre");
      pre.textContent = part.prompt;
      heading.append(name);
      section.append(heading, pre);
      return section;
    })];
  }

  async function loadHistory(reset = false) {
    if (reset) { cursors = [null]; page = 0; }
    const request = ++historyRequest;
    const actor = username();
    const query = new URLSearchParams({ user: actor, limit: "20" });
    if (cursors[page]) {
      query.set("beforeTime", cursors[page].time);
      query.set("beforeId", cursors[page].id);
    }
    newer.disabled = older.disabled = true;
    list.textContent = "Loading saved prompt versions…";
    try {
      const body = await readResponse(await fetch(apiUrl(`api/prompt/advice/history?${query}`)));
      if (request !== historyRequest || actor !== username()) return;
      list.replaceChildren();
      for (const exchange of body.exchanges) {
        const article = document.createElement("article");
        article.className = "prompt-rewrite-exchange";
        const heading = document.createElement("h3");
        const condensed = exchange.purpose === "condense";
        const split = exchange.purpose === "split";
        const modelLabel = catalog.find(item => item.model === exchange.model || item.key === exchange.model)?.label || exchange.model;
        const kind = exchange.model === "restore" ? "Restored version"
          : condensed ? `Condensed for prompt limits · ${modelLabel}`
          : split ? `Split into images · ${modelLabel}` : modelLabel;
        heading.textContent = `${kind} · ${new Date(exchange.requestedAtUnixMs).toLocaleString()}`;
        article.append(heading, version(exchange.originalPrompt,
          split ? "Split source · exact prompt" : "Before this change · exact source", exchange.id, "original"));
        if (exchange.status === "succeeded" && split) {
          article.append(...splitParts(exchange.resultPrompt, exchange));
        } else if (exchange.status === "succeeded") {
          article.append(version(exchange.resultPrompt,
            condensed ? "Condensed prompt · the prompt box kept the full prompt" : "Replacement", exchange.id, "result"));
        } else {
          const failure = document.createElement("p");
          failure.textContent = exchange.error || "Request pending. Refresh history to check its result.";
          article.append(failure);
        }
        const details = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = "Instruction and complete exchange";
        const wire = document.createElement("pre");
        wire.textContent = [exchange.instruction, exchange.systemPrompt, exchange.wirePrompt, exchange.rawResponse].filter(Boolean).join("\n\n");
        details.append(summary, wire);
        article.append(details);
        list.append(article);
      }
      refreshDraft();
      if (!body.exchanges.length) list.textContent = "No saved prompt versions yet.";
      const last = body.exchanges.at(-1);
      nextCursor = body.exchanges.length === 20 ? { time: last.requestedAtUnixMs, id: last.id } : null;
      newer.disabled = page === 0;
      older.disabled = !nextCursor;
    } catch (error) {
      if (request !== historyRequest || actor !== username()) return;
      list.textContent = `History unavailable: ${error.message}`;
    }
  }

  async function refreshHistory() {
    if (!panel.hidden) await loadHistory(true);
  }

  async function run(model, extra = {}) {
    if (busy) return;
    const original = promptBox.value;
    if (model !== "restore" && !original.trim()) {
      status.textContent = "Write a prompt first.";
      return;
    }
    const actor = username(), sourceRevision = revision;
    busy = true;
    configure(catalog);
    const entry = catalog.find(item => item.model === model || item.key === model);
    const label = entry?.label || model;
    const runningText = model === "restore"
      ? "Restoring saved text…"
      : `${label} is expanding the prompt…`;
    status.textContent = runningText;
    try {
      const sentPrompt = model === "restore"
        ? original
        : (typeof resolvePrompt === "function" ? resolvePrompt(original) : original);
      const form = new URLSearchParams();
      Object.entries({ model, prompt: sentPrompt, user: actor, ...extra }).forEach(([key, value]) => form.append(key, value));
      let body = await readResponse(await fetch(apiUrl("api/prompt/advice"), { method: "POST", body: form }));
      if (model !== "restore") {
        if (!body.exchangeId) {
          throw new Error("Server did not return an exchange id.");
        }
        const poller = window.MultiImagePromptExchangePoller;
        if (!poller || typeof poller.poll !== "function") {
          throw new Error("Prompt exchange poller is unavailable. Reload the page.");
        }
        const record = await poller.poll({
          url: apiUrl(`api/prompt/exchange/${encodeURIComponent(body.exchangeId)}`),
          onReconnectState(reconnecting) {
            if (actor !== username()) return;
            status.textContent = reconnecting
              ? `Reconnecting… ${label} is still expanding on the server.`
              : runningText;
          },
        });
        body = {
          exchangeId: record.exchangeId || body.exchangeId,
          replacement: record.resultPrompt || record.replacement || "",
        };
      }
      if (actor !== username()) return;
      if (promptBox.value === original && sourceRevision === revision) {
        applyPrompt(body.replacement, model === "restore" ? null : body.exchangeId);
        revision++;
        status.textContent = model === "restore" ? "Saved version restored." : "Expanded prompt applied.";
      } else {
        status.textContent = "Your prompt changed during the request, so it was not replaced. The reply is saved in prompt history.";
      }
    } catch (error) {
      if (actor === username()) status.textContent = error.message;
    } finally {
      busy = false;
      configure(catalog);
      if (actor === username()) await refreshHistory();
    }
  }

  for (const button of buttons) button.addEventListener("click", () => run(button.dataset.rewriteModel));
  toggle.addEventListener("click", () => {
    if (panel.hidden) { show(); loadHistory(true); }
    else hide();
  });
  document.getElementById("prompt-history-refresh").addEventListener("click", () => loadHistory(true));
  newer.addEventListener("click", () => { if (page > 0) { page--; loadHistory(); } });
  older.addEventListener("click", () => { if (nextCursor) { cursors[++page] = nextCursor; loadHistory(); } });
  return { configure, refreshHistory, run, submitted, get busy() { return busy; }, get revision() { return revision; } };
};
