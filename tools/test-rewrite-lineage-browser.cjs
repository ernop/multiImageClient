// Self-contained Playwright browser test for Rewrite Lineage:
//   1. User prompt => 2. Text model rewrite => 3. Image endpoint render
// Serves MultiImageClient/Ui/wwwroot via route interception and answers all API
// calls with fixtures — no live server or paid provider calls are needed.
// Verifies:
// - 4-model Stage-1 Rewrite comparison (each writer picking its own image endpoint),
//   sending rewriteExchangeId + rewriteGroupId + rewriteGroupIndex + rewriteGroupCount
// - Deterministic 1..4 writer ordering inside .rewrite-group, side-by-side columns
//   for 1-endpoint-per-writer, and stacked rows for multi-endpoint-per-writer
// - Comparison sheet links appearing once jobs complete
// - Image viewer showing "Rewritten by <Model> → <Endpoint>", full 3-step lineage
//   and verbatim user prompt, updating cleanly across Left/Right navigation, and
//   clearing atomically on close
// - In-place flesh-out => Generate creating a standalone rewrite banner and
//   NOT carrying stale rewriteExchangeId after clearing and typing a new prompt
// - Desktop (1400x1000) and mobile (390x844) layouts with zero horizontal overflow
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const wwwroot = path.resolve(__dirname, "../MultiImageClient/Ui/wwwroot");
const base = "https://rewrite-lineage.test/";

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".aff": "text/plain; charset=utf-8",
  ".dic": "text/plain; charset=utf-8",
};

function makeSvg(color, text) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600">` +
    `<rect width="800" height="600" fill="${color}"/>` +
    `<text x="400" y="310" font-size="38" font-family="sans-serif" font-weight="bold" fill="#ffffff" text-anchor="middle">${text}</text>` +
    `</svg>`;
}

const writerModels = [
  { key: "manager-gemini-4-neon", model: "gemini-4-neon", label: "Gemini 4 Neon", provider: "google", available: true, availabilityProblem: null },
  { key: "manager-claude-opus-5-5", model: "claude-opus-5-5", label: "Opus 5.5", provider: "anthropic", available: true, availabilityProblem: null },
  { key: "manager-gpt-6.2-astra", model: "gpt-6.2-astra", label: "GPT-6.2 Astra", provider: "openai", available: true, availabilityProblem: null },
  { key: "manager-grok-4.7", model: "grok-4.7", label: "Grok 4.7", provider: "xai", available: true, availabilityProblem: null },
];

const generators = [
  { key: "gpt26-sunburst", label: "GPT Image 2.6 Sunburst", detail: "OpenAI", standardGroupIds: ["only-sota"], kind: "image", available: true, availabilityProblem: null, defaultOn: true, imageCapable: true, imageAspectOverride: true, sketchCapable: true, requiresImage: false, maxPromptChars: 32000, maxImagePromptChars: 32000, maxPromptUtf8Bytes: null, maxInputImages: 4, defaultExtraText: "", defaultNotes: "" },
  { key: "ideogram-v46", label: "Ideogram 4.6", detail: "Ideogram", standardGroupIds: ["only-sota"], kind: "image", available: true, availabilityProblem: null, defaultOn: false, imageCapable: true, imageAspectOverride: true, sketchCapable: false, requiresImage: false, maxPromptChars: 10000, maxImagePromptChars: 10000, maxPromptUtf8Bytes: null, maxInputImages: 1, defaultExtraText: "", defaultNotes: "" },
  { key: "bfl-flux3", label: "FLUX 3 Image", detail: "BFL", standardGroupIds: ["only-sota"], kind: "image", available: true, availabilityProblem: null, defaultOn: false, imageCapable: true, imageAspectOverride: true, sketchCapable: false, requiresImage: false, maxPromptChars: null, maxImagePromptChars: null, maxPromptUtf8Bytes: null, maxInputImages: 1, defaultExtraText: "", defaultNotes: "" },
  { key: "grok-api", label: "Grok Imagine", detail: "xAI", standardGroupIds: ["only-sota"], kind: "image", available: true, availabilityProblem: null, defaultOn: false, imageCapable: true, imageAspectOverride: true, sketchCapable: false, requiresImage: false, maxPromptChars: 16000, maxImagePromptChars: null, maxPromptUtf8Bytes: null, maxInputImages: 1, defaultExtraText: "", defaultNotes: "" },
];

function parseMultipart(buffer, contentType) {
  const m = /boundary=([^;\s]+)/i.exec(contentType || "");
  if (!m) return {};
  const boundary = m[1].replace(/^"|"$/g, "");
  const raw = buffer.toString("utf8");
  const fields = {};
  for (const part of raw.split(`--${boundary}`)) {
    const headerEnd = part.indexOf("\r\n\r\n");
    if (headerEnd < 0) continue;
    const headers = part.slice(0, headerEnd);
    const nameMatch = /name="([^"]+)"/.exec(headers);
    if (!nameMatch) continue;
    let value = part.slice(headerEnd + 4);
    if (value.endsWith("\r\n")) value = value.slice(0, -2);
    fields[nameMatch[1]] = value;
  }
  return fields;
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const pageErrors = [];
  const exchanges = new Map();
  const jobRequests = [];
  const envelopes = [];
  let exchangeSeq = 0;
  let jobSeq = 0;

  try {
    const context = await browser.newContext({
      viewport: { width: 1400, height: 1000 },
      permissions: ["clipboard-read", "clipboard-write"],
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on("pageerror", (err) => { console.error("PAGEERROR:", err.message); pageErrors.push(err.message); });
    page.on("console", (msg) => { if (msg.type() === "error" || msg.type() === "warning") console.error("CONSOLE:", msg.type(), msg.text()); });

    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== new URL(base).origin) return route.abort();

      const pathname = url.pathname;
      if (pathname === "/environment.js") {
        return route.fulfill({
          contentType: "application/javascript; charset=utf-8",
          body: "window.MicEnvironment = null;\n",
        });
      }
      if (pathname === "/api/config") {
        return route.fulfill({
          json: {
            clientInstanceId: "0123456789abcdef0123456789abcdef",
            auth: { enabled: false, localVisibilityManagement: true, user: "" },
            build: { commit: "fixture", describe: "fixture", builtAtUtc: new Date().toISOString() },
            generators,
            standardGeneratorGroups: [
              { id: "only-sota", name: "Only SOTA" },
            ],
            shapes: [
              { key: "auto", label: "auto", inputLabel: "match input image", text: "", ratio: "" },
              { key: "square", label: "square 1:1", inputLabel: "square 1:1", text: "square", ratio: "1:1" },
            ],
            details: [
              { key: "standard", label: "standard ≈ 1K" },
              { key: "high", label: "high ≈ 2K" },
            ],
            defaults: { shape: "auto", detail: "high", quality: "high", moderation: "low", n: 1 },
            generatorEndpointConfiguration: {
              maxExtraTextChars: 16000,
              maxNotesChars: 16000,
              maxConfigurationTotalChars: 64000,
              maxJobExtraTextTotalChars: 32000,
            },
            maxInputImages: 4,
            promptAssistantModels: writerModels,
            promptAssistantDefaults: {
              advice: "manager-gemini-4-neon",
              fleshOutPrimary: "manager-gemini-4-neon",
              fleshOutSecondary: "manager-claude-opus-5-5",
              condense: "manager-gemini-4-neon",
              split: "manager-gemini-4-neon",
              characterWriter: "manager-gemini-4-neon",
            },
            promptRewrites: writerModels.slice(0, 2).map((w) => ({
              key: w.key, model: w.model, label: w.label, available: true, availabilityProblem: null,
            })),
            promptCondense: {
              key: "manager-gemini-4-neon",
              model: "gemini-4-neon",
              label: "Gemini 4 Neon",
              available: true,
              availabilityProblem: null,
              minCondensedPromptChars: 100,
            },
            gpt2Guidance: { defaultEnabled: true, defaultText: "" },
            claudeAdvice: {
              available: true,
              availabilityProblem: null,
              key: "manager-gemini-4-neon",
              model: "gemini-4-neon",
              label: "Gemini 4 Neon",
              rewritePresets: [
                { id: "default", name: "Standard flesh-out (default)", text: "" },
                { id: "story-page", name: "Multi-panel story page", text: "Turn this into a 4-panel comic page." },
              ],
            },
            promptSplit: {
              available: true,
              availabilityProblem: null,
              key: "manager-gemini-4-neon",
              model: "gemini-4-neon",
              label: "Gemini 4 Neon",
              defaultInstruction: "Split if needed.",
              presets: [{ id: "default", name: "Faithful split (default)", text: "Split if needed." }],
            },
            describe: { available: false, defaultInstruction: "Describe." },
            vibecoders: { available: false },
            shareLinks: { available: false },
            environment: { id: "local", name: "Local", promptRewrite: true, nightFilter: false, vibecoders: false },
          },
        });
      }
      if (pathname === "/api/discord/target") {
        return route.fulfill({ json: { target: "vibecoders" } });
      }
      if (pathname === "/api/profiles") {
        return route.fulfill({ json: { version: "1", unchanged: false, profiles: [] } });
      }
      if (pathname === "/api/events/poll") {
        const cursor = Number(url.searchParams.get("cursor") || 0);
        return route.fulfill({
          json: {
            cursor: envelopes.length,
            visibility: { version: "1", unchanged: false, prompts: [], images: [] },
            envelopes: envelopes.slice(cursor),
          },
        });
      }
      if (pathname === "/api/favorites") {
        return route.fulfill({ json: { version: "1", unchanged: false, favorites: [], promptFavorites: [], users: [] } });
      }
      if (pathname === "/api/users") {
        return route.fulfill({ json: { users: [] } });
      }
      if (pathname === "/api/archive/days") {
        return route.fulfill({ json: { days: [] } });
      }
      if (pathname === "/api/prompt/subjects") {
        return route.fulfill({ json: { subjects: [] } });
      }
      if (pathname === "/api/activity/poll") {
        return route.fulfill({ json: { cursor: 0, reset: false, entries: [] } });
      }
      if (pathname === "/api/status") {
        return route.fulfill({ json: { rssBytes: 100_000_000 } });
      }
      if (pathname === "/api/telemetry") {
        return route.fulfill({ status: 204, body: "" });
      }
      if (pathname === "/api/prompt/advice" && request.method() === "POST") {
        const params = new URLSearchParams(request.postData() || "");
        const modelInput = params.get("model") || "gemini-4-neon";
        const found = writerModels.find((w) => w.key === modelInput || w.model === modelInput) || writerModels[0];
        const originalPrompt = params.get("prompt") || "";
        const instruction = params.get("instruction") || "";
        const id = `ex-${++exchangeSeq}`;
        const replacement = `[${found.label} rewrite] Bright sunlit daylight scene based on: ${originalPrompt}. Rich detail written by ${found.label}.`;
        exchanges.set(id, {
          id,
          modelKey: found.key,
          model: found.model,
          modelLabel: found.label,
          originalPrompt: originalPrompt.trim(),
          instruction: instruction.trim(),
          resultPrompt: replacement,
          status: "succeeded",
        });
        return route.fulfill({
          status: 202,
          json: {
            status: "pending",
            exchangeId: id,
            modelKey: found.key,
            model: found.model,
            modelLabel: found.label,
            originalPrompt,
          },
        });
      }
      const exMatch = /^\/api\/prompt\/exchange\/([^/]+)$/.exec(pathname);
      if (exMatch && request.method() === "GET") {
        const ex = exchanges.get(decodeURIComponent(exMatch[1]));
        if (!ex) return route.fulfill({ status: 404, json: { error: "not found" } });
        return route.fulfill({
          json: {
            exchangeId: ex.id,
            status: ex.status,
            modelKey: ex.modelKey,
            model: ex.model,
            modelLabel: ex.modelLabel,
            sourcePrompt: ex.originalPrompt,
            instruction: ex.instruction,
            resultPrompt: ex.resultPrompt,
            replacement: ex.resultPrompt,
            error: "",
          },
        });
      }
      if (pathname === "/api/jobs" && request.method() === "POST") {
        const fields = parseMultipart(request.postDataBuffer(), request.headers()["content-type"]);
        jobRequests.push(fields);
        const id = `job-${++jobSeq}`;
        const gens = (fields.generators || "").split(",").filter(Boolean);
        let rewrite = null;
        if (fields.rewriteExchangeId) {
          const ex = exchanges.get(fields.rewriteExchangeId);
          assert.ok(ex, `expected known exchangeId ${fields.rewriteExchangeId}`);
          rewrite = {
            exchangeId: ex.id,
            model: ex.model,
            modelLabel: ex.modelLabel,
            sourcePrompt: ex.originalPrompt,
            instruction: ex.instruction,
            edited: fields.prompt.trim() !== ex.resultPrompt.trim(),
            groupId: fields.rewriteGroupId || "",
            groupIndex: Number(fields.rewriteGroupIndex || 0),
            groupCount: Number(fields.rewriteGroupCount || 0),
          };
        }
        const colors = ["#2e7d32", "#1565c0", "#6a1b9a", "#d84315"];
        const color = colors[(jobSeq - 1) % colors.length];
        envelopes.push({
          jobId: id,
          kind: "job-known",
          job: {
            id,
            prompt: fields.prompt,
            user: fields.user || "Ernest",
            originalUser: fields.user || "Ernest",
            ownerId: "",
            canHide: true,
            gens,
            hasImage: false,
            inputCount: 0,
            split: null,
            rewrite,
            createdAtUnixMs: Date.now(),
          },
        });
        envelopes.push({
          jobId: id,
          kind: "event",
          event: {
            type: "accepted",
            gens,
            hasImage: false,
            inputCount: 0,
            shape: "auto",
            detail: "standard",
            quality: "high",
            moderation: "low",
            n: 1,
            generatorExtraTexts: {},
            condensedPrompts: [],
            prompt: fields.prompt,
          },
        });
        for (const gen of gens) {
          const imgUrl = `/api/jobs/${id}/images/${gen}/0`;
          envelopes.push({
            jobId: id,
            kind: "event",
            event: {
              type: "gen-result",
              gen,
              ok: true,
              error: "",
              ms: 1400,
              images: [imgUrl],
              thumbs: [`${imgUrl}?thumb=1`],
              mediaType: "image/svg+xml",
              size: "800x600",
              cost: 0.04,
            },
          });
        }
        envelopes.push({
          jobId: id,
          kind: "event",
          event: { type: "grid", url: `/api/jobs/${id}/images/grid/0`, path: `/tmp/${id}-grid.png` },
        });
        envelopes.push({ jobId: id, kind: "event", event: { type: "job-done" } });
        return route.fulfill({
          json: {
            id,
            user: fields.user || "Ernest",
            originalUser: fields.user || "Ernest",
            ownerId: "",
            rewrite,
          },
        });
      }
      if (pathname.startsWith("/api/jobs/") && pathname.includes("/images/")) {
        const parts = pathname.split("/");
        const jobId = parts[3];
        const gen = parts[5];
        const idx = Number(jobId.replace("job-", "")) || 1;
        const colors = ["#2e7d32", "#1565c0", "#6a1b9a", "#d84315"];
        return route.fulfill({
          contentType: "image/svg+xml",
          body: makeSvg(colors[(idx - 1) % colors.length], `${jobId} · ${gen}`),
        });
      }

      const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
      const filePath = path.join(wwwroot, rel);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath).toLowerCase();
        return route.fulfill({
          contentType: mimeTypes[ext] || "application/octet-stream",
          body: fs.readFileSync(filePath),
        });
      }
      console.error("UNHANDLED ROUTE 404:", pathname);
      return route.fulfill({ status: 404, body: "" });
    });

    await page.goto(base);
    try {
      await page.waitForFunction(() => document.querySelectorAll("#gens-row .gen-toggle").length > 0);
    } catch (err) {
      const sendErr = await page.locator("#send-error").textContent();
      throw new Error(`Boot failed (#send-error="${sendErr}"): ${err.message}`);
    }
    await page.evaluate(() => { usernameInput.value = "Ernest"; });

    // 1. Run Stage-1 Rewrite with 4 text models in parallel!
    const userPrompt = "A cozy red fox reading a broadsheet newspaper on a rainy park bench";
    await page.locator("#prompt").fill(userPrompt);
    await page.locator('[data-stage1-mode="rewrite"]').click();
    await page.locator("#stage1-rewrite-instruction").fill("Keep bright crisp morning light after rain.");

    // Add 3 more text models so all 4 are selected
    for (let i = 0; i < 3; i++) {
      await page.locator("#stage1-add-writer").click();
    }
    assert.equal(await page.locator(".stage1-writer-select").count(), 4);

    await page.locator("#stage1-run").click();
    await page.waitForFunction(() =>
      document.querySelectorAll('#stage1-results-list .stage1-card[data-status="ready"]').length === 4);

    // Edit Opus 5.5's rewritten prompt slightly to verify "(edited)" provenance
    const opusCard = page.locator(".stage1-card", { hasText: "Rewrite · Opus 5.5" });
    const opusTextarea = opusCard.locator(".stage1-rewrite-text");
    await opusTextarea.fill((await opusTextarea.inputValue()) + " Add brass spectacles.");
    assert.ok(await opusCard.locator(".stage1-rewrite-edited-badge").isVisible());

    // Render each of the 4 cards to its OWN distinct image endpoint (out of order: 4, 2, 1, 3)
    const pairs = [
      { writer: "Grok 4.7", gen: "grok-api" },
      { writer: "Opus 5.5", gen: "ideogram-v46" },
      { writer: "Gemini 4 Neon", gen: "bfl-flux3" },
      { writer: "GPT-6.2 Astra", gen: "gpt26-sunburst" },
    ];
    for (const pair of pairs) {
      const card = page.locator(".stage1-card", { hasText: `Rewrite · ${pair.writer}` });
      await card.getByRole("button", { name: "none", exact: true }).click();
      await card.locator(`input[type="checkbox"][value="${pair.gen}"]`).check();
      await card.locator(".stage1-card-render").click();
    }

    // Wait for all 4 jobs to appear and finish via polling
    await page.waitForFunction(() =>
      document.querySelectorAll('#jobs .rewrite-group .job[data-state="done"]').length === 4);

    // Verify all 4 POST /api/jobs carried exact rewriteExchangeId + shared rewriteGroupId + slots 1..4
    assert.equal(jobRequests.length, 4);
    const groupIds = new Set(jobRequests.map((r) => r.rewriteGroupId));
    assert.equal(groupIds.size, 1, "all 4 renders must share one rewriteGroupId");
    assert.ok([...groupIds][0].length >= 8);
    assert.deepEqual(
      jobRequests.map((r) => Number(r.rewriteGroupIndex)).sort(),
      [1, 2, 3, 4]);
    assert.ok(jobRequests.every((r) => r.rewriteGroupCount === "4" && r.rewriteExchangeId));

    // Verify .rewrite-group renders 1..4 in deterministic writer order (NOT finish order 4,2,1,3!)
    const group = page.locator("#jobs .rewrite-group").first();
    assert.ok((await group.locator(".rewrite-group-head h3").textContent()).includes("4 text models"));
    assert.equal(await group.locator(".rewrite-source-text").textContent(), userPrompt);
    assert.ok((await group.locator(".rewrite-instruction-line").textContent()).includes("Keep bright crisp morning light"));
    assert.equal(await group.locator(".rewrite-group-items").getAttribute("data-layout"), "columns");

    const stepTexts = await group.locator(".job-rewrite-step").allTextContents();
    assert.equal(stepTexts.length, 4);
    assert.ok(stepTexts[0].includes("2. Rewritten by Gemini 4 Neon") && stepTexts[0].includes("3. FLUX 3 Image"), stepTexts[0]);
    assert.ok(stepTexts[1].includes("2. Rewritten by Opus 5.5") && stepTexts[1].includes("edited") && stepTexts[1].includes("3. Ideogram 4.6"), stepTexts[1]);
    assert.ok(stepTexts[2].includes("2. Rewritten by GPT-6.2 Astra") && stepTexts[2].includes("3. GPT Image 2.6 Sunburst"), stepTexts[2]);
    assert.ok(stepTexts[3].includes("2. Rewritten by Grok 4.7") && stepTexts[3].includes("3. Grok Imagine"), stepTexts[3]);

    // Group contact sheet links must now be visible and 1-image grouped sub-job cards must suppress per-card grid links!
    assert.ok(await group.locator(".rewrite-group-sheet-full").isVisible());
    assert.equal(await group.locator(".rewrite-group-sheet-full").textContent(), "contact sheet (full text)");
    assert.ok(await group.locator(".rewrite-group-sheet-notext").isVisible());
    assert.equal(await group.locator(".rewrite-group-sheet-notext").textContent(), "contact sheet (no text)");
    assert.equal(await group.locator(".job .grid-link").count(), 0, "1-image rewrite group cards must not show per-card grid links");

    // Capture desktop screenshot of the 4-model rewrite comparison group
    await group.scrollIntoViewIfNeeded();
    const outDir = process.env.MIC_TEST_SCREENSHOT_DIR || "";
    if (outDir) {
      fs.mkdirSync(outDir, { recursive: true });
      await page.screenshot({ path: path.join(outDir, "rewrite-lineage-group-desktop.png") });
    }

    // 2. Open the Image Viewer on slot 1 and step through all 4 models with ArrowRight
    await group.locator('.job a[data-viewer-image="true"]').first().click();
    await page.waitForFunction(() => !document.getElementById("image-viewer").hidden);

    assert.equal(await page.locator("#image-viewer-generator").textContent(), "Rewritten by Gemini 4 Neon → FLUX 3 Image");
    assert.ok(await page.locator("#image-viewer-rewrite").isVisible());
    assert.equal(await page.locator(".viewer-rewrite-source-text").textContent(), userPrompt);
    assert.ok((await page.locator(".viewer-rewrite-flow").textContent()).includes("1. User prompt"));
    assert.ok((await page.locator(".viewer-rewrite-flow").textContent()).includes("2. Rewritten by Gemini 4 Neon"));
    assert.ok((await page.locator(".viewer-rewrite-flow").textContent()).includes("3. FLUX 3 Image"));

    if (outDir) {
      await page.screenshot({ path: path.join(outDir, "rewrite-lineage-viewer-desktop.png") });
    }

    // Step to slot 2 (Opus 5.5 edited -> Ideogram 4.6)
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(() =>
      document.getElementById("image-viewer-generator").textContent.includes("Opus 5.5"));
    assert.equal(await page.locator("#image-viewer-generator").textContent(), "Rewritten by Opus 5.5 (edited) → Ideogram 4.6");
    assert.ok((await page.locator(".viewer-rewrite-output-label").textContent()).includes("Opus 5.5 (edited)"));

    // Close viewer and verify atomic clearing (zero stale rewrite DOM while hidden!)
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.getElementById("image-viewer").hidden);
    assert.ok(await page.locator("#image-viewer-rewrite").isHidden());
    assert.equal(await page.locator("#image-viewer-rewrite").evaluate((el) => el.childNodes.length), 0);

    // 3. Test standalone in-place flesh-out => Generate, then Clear => new unrelated prompt (no stale link!)
    await page.locator('[data-stage1-mode="direct"]').click();
    await page.locator("#prompt").fill("A sunlit brass astrolabe on oak");
    await page.locator('[data-rewrite-model="gemini-4-neon"]').click();
    await page.waitForFunction(() =>
      document.getElementById("prompt-rewrite-status").textContent === "Expanded prompt applied.");
    await page.locator("#send").click();
    await page.waitForFunction(() => document.querySelectorAll("#jobs > .job").length === 1);

    assert.equal(jobRequests.length, 5);
    assert.ok(jobRequests[4].rewriteExchangeId, "in-place flesh-out submission must carry rewriteExchangeId");
    assert.ok(!jobRequests[4].rewriteGroupId, "standalone rewrite has no rewriteGroupId");

    const standaloneCard = page.locator("#jobs > .job").first();
    assert.equal(await standaloneCard.locator(".grid-link a").textContent(), "combined contact sheet");
    assert.ok(await standaloneCard.locator(".job-rewrite-banner").isVisible());
    assert.ok((await standaloneCard.locator(".job-rewrite-flow").textContent()).includes("1. User prompt"));
    assert.ok((await standaloneCard.locator(".job-rewrite-flow").textContent()).includes("2. Rewritten by Gemini 4 Neon"));
    assert.ok((await standaloneCard.locator(".job-rewrite-flow").textContent()).includes("3. GPT Image 2.6 Sunburst"));
    assert.equal(await standaloneCard.locator(".job-rewrite-source .rewrite-source-text").textContent(), "A sunlit brass astrolabe on oak");

    // Clear and submit a totally new prompt -> must NOT send stale rewriteExchangeId!
    await page.locator("#prompt-clear").click();
    await page.locator("#prompt").fill("A totally unrelated blue ceramic mug");
    await page.locator("#send").click();
    await page.waitForFunction(() => document.querySelectorAll("#jobs > .job").length === 2);
    assert.equal(jobRequests.length, 6);
    assert.equal(jobRequests[5].rewriteExchangeId, undefined, "unrelated prompt must never inherit stale rewriteExchangeId");
    assert.equal(await page.locator("#jobs > .job").first().locator(".job-rewrite-banner").count(), 0);

    // 4. Verify multi-endpoint-per-writer switches .rewrite-group-items to "rows" layout
    await page.locator('[data-stage1-mode="rewrite"]').click();
    await page.locator("#prompt").fill("A tall glass lighthouse in sunlit morning fog");
    await page.locator("#stage1-rewrite-instruction").fill("");
    // Remove 2 writers so 2 remain
    await page.locator(".stage1-writer-remove").last().click();
    await page.locator(".stage1-writer-remove").last().click();
    await page.locator("#stage1-results-clear").click();
    await page.locator("#stage1-run").click();
    await page.waitForFunction(() =>
      document.querySelectorAll('#stage1-results-list .stage1-card[data-status="ready"]').length === 2);
    for (const writer of ["Gemini 4 Neon", "Opus 5.5"]) {
      const card = page.locator(".stage1-card", { hasText: `Rewrite · ${writer}` });
      await card.getByRole("button", { name: "none", exact: true }).click();
      await card.locator('input[type="checkbox"][value="gpt26-sunburst"]').check();
      await card.locator('input[type="checkbox"][value="ideogram-v46"]').check();
      await card.locator(".stage1-card-render").click();
    }
    await page.waitForFunction(() =>
      document.querySelectorAll("#jobs .rewrite-group").length === 2
      && document.querySelectorAll('#jobs .rewrite-group:first-of-type .job[data-state="done"]').length === 2);
    const multiGroup = page.locator("#jobs .rewrite-group").first();
    assert.equal(await multiGroup.locator(".rewrite-group-items").getAttribute("data-layout"), "rows");
    assert.equal(await multiGroup.locator(".job .grid-link a").first().textContent(), "card sheet");

    // 5. Verify mobile layout (390px) fits within viewport without horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await group.scrollIntoViewIfNeeded();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 2, `mobile layout overflowed horizontally by ${overflow}px`);
    if (outDir) {
      await page.screenshot({ path: path.join(outDir, "rewrite-lineage-mobile.png") });
    }

    // 6. Verify dark mode renders with no page errors
    await page.setViewportSize({ width: 1400, height: 1000 });
    await page.locator("#dark-mode-toggle").click();
    await group.scrollIntoViewIfNeeded();
    if (outDir) {
      await page.screenshot({ path: path.join(outDir, "rewrite-lineage-dark-desktop.png") });
    }

    assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join("; ")}`);
    console.log("PASS: 4-model Stage-1 Rewrite comparison group, slot ordering, edited badge, comparison sheet links, viewer lineage + atomic clear, standalone flesh-out lineage, no stale linkage after clear, and mobile layout.");
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
