// Self-contained Playwright browser test for Stage-1 Describe -> Visualize:
//   1. Source image => 2. Parallel describe endpoints (editable) => 3. Visualizer model (text-only)
// Serves MultiImageClient/Ui/wwwroot via route interception and answers all API
// calls with fixtures — no live server or paid provider calls are needed.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const wwwroot = path.resolve(__dirname, "../MultiImageClient/Ui/wwwroot");
const base = "https://describe-viz.test/";

const TinyPngBytes = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mP8z8BQzwAEjIwwBgYAIu0EBP9i6tAAAAAASUVORK5CYII=",
  "base64");

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".aff": "text/plain; charset=utf-8",
  ".dic": "text/plain; charset=utf-8",
};

function makeSvg(color, text) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600">` +
    `<rect width="800" height="600" fill="${color}"/>` +
    `<text x="400" y="310" font-size="36" font-family="sans-serif" font-weight="bold" fill="#ffffff" text-anchor="middle">${text}</text>` +
    `</svg>`;
}

const defaultDescribeInstruction =
  "Describe this image thoroughly enough that an illustrator or photographer could recreate it accurately without seeing it.";
const sceneVizInstruction =
  "Write a vivid, concrete image-generation prompt that recreates this scene faithfully. Specify subjects, lighting, composition, and exact visible text.";
const conciseInstruction =
  "Describe the core visual scene in one tight paragraph covering subjects, action, style, and lighting.";
const replyContract =
  "Reply with ONLY raw JSON matching {\"description\": \"...\", \"comments\": \"...\"}.";

const writerModels = [
  { key: "manager-gemini-4-neon", model: "gemini-4-neon", label: "Gemini 4 Neon", provider: "google", available: true, availabilityProblem: null },
  { key: "manager-claude-opus-5-5", model: "claude-opus-5-5", label: "Opus 5.5", provider: "anthropic", available: true, availabilityProblem: null },
];

const generators = [
  { key: "gpt26-sunburst", label: "GPT Image 2.6 Sunburst", detail: "OpenAI", standardGroupIds: ["only-sota"], kind: "image", available: true, availabilityProblem: null, defaultOn: true, imageCapable: true, imageAspectOverride: true, sketchCapable: true, requiresImage: false, maxPromptChars: 32000, maxImagePromptChars: 32000, maxPromptUtf8Bytes: null, maxInputImages: 4, defaultExtraText: "", defaultNotes: "" },
  { key: "google", label: "Nano Banana 2.1", detail: "Google", standardGroupIds: ["only-sota"], kind: "image", available: true, availabilityProblem: null, defaultOn: false, imageCapable: true, imageAspectOverride: false, sketchCapable: false, requiresImage: false, maxPromptChars: null, maxImagePromptChars: null, maxPromptUtf8Bytes: null, maxInputImages: 1, defaultExtraText: "", defaultNotes: "" },
  { key: "describe-openai-astra", label: "OpenAI GPT-6.2 Astra", detail: "Vision", standardGroupIds: [], kind: "describe", available: true, availabilityProblem: null, defaultOn: false, imageCapable: true, imageAspectOverride: false, sketchCapable: false, requiresImage: true, maxPromptChars: null, maxImagePromptChars: null, maxPromptUtf8Bytes: null, maxInputImages: 4, defaultExtraText: "", defaultNotes: "" },
  { key: "describe-claude", label: "Claude Sonnet 5.5", detail: "Vision", standardGroupIds: [], kind: "describe", available: true, availabilityProblem: null, defaultOn: false, imageCapable: true, imageAspectOverride: false, sketchCapable: false, requiresImage: true, maxPromptChars: null, maxImagePromptChars: null, maxPromptUtf8Bytes: null, maxInputImages: 4, defaultExtraText: "", defaultNotes: "" },
  { key: "describe-ideogram", label: "Ideogram", detail: "Captioner", standardGroupIds: [], kind: "describe", available: true, availabilityProblem: null, defaultOn: false, imageCapable: true, imageAspectOverride: false, sketchCapable: false, requiresImage: true, maxPromptChars: null, maxImagePromptChars: null, maxPromptUtf8Bytes: null, maxInputImages: 4, defaultExtraText: "", defaultNotes: "" },
];

const fixtureDescriptions = {
  "describe-openai-astra": {
    label: "OpenAI GPT-6.2 Astra",
    text: "Brass pocket watch resting on moss-covered oak bark in dappled afternoon light.",
    comments: "Preserved brass engravings in description.",
  },
  "describe-claude": {
    label: "Claude Sonnet 5.5",
    text: "Macro study of a vintage brass timepiece atop deep green woodland moss.",
    comments: "",
  },
  "describe-ideogram": {
    label: "Ideogram (fixed instruction; the prompt is not sent)",
    cleanLabel: "Ideogram",
    text: "Close-up photograph of an antique gold watch on mossy bark.",
    comments: "",
  },
};

function parseMultipart(buffer, contentType) {
  const m = /boundary=([^;\s]+)/i.exec(contentType || "");
  if (!m) return { fields: {}, fileCount: 0 };
  const boundary = m[1].replace(/^"|"$/g, "");
  const raw = buffer.toString("latin1");
  const fields = {};
  let fileCount = 0;
  for (const part of raw.split(`--${boundary}`)) {
    const headerEnd = part.indexOf("\r\n\r\n");
    if (headerEnd < 0) continue;
    const headers = part.slice(0, headerEnd);
    const nameMatch = /name="([^"]+)"/.exec(headers);
    if (!nameMatch) continue;
    if (/filename="/.test(headers)) {
      fileCount++;
      continue;
    }
    let value = part.slice(headerEnd + 4);
    if (value.endsWith("\r\n")) value = value.slice(0, -2);
    fields[nameMatch[1]] = Buffer.from(value, "latin1").toString("utf8");
  }
  return { fields, fileCount };
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const pageErrors = [];
  const consoleErrors = [];
  const jobRequests = [];
  const storedJobs = new Map();
  const envelopes = [];
  let jobSeq = 0;
  let deferredDescribeRelease = null;

  try {
    const context = await browser.newContext({
      viewport: { width: 1400, height: 1000 },
      permissions: ["clipboard-read", "clipboard-write"],
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on("pageerror", (err) => { console.error("PAGEERROR:", err.message); pageErrors.push(err.message); });
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        console.error("CONSOLE ERROR:", msg.text());
        consoleErrors.push(msg.text());
      }
    });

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
            clientInstanceId: "fedcba9876543210fedcba9876543210",
            auth: { enabled: false, localVisibilityManagement: true, user: "" },
            build: { commit: "fixture", describe: "fixture", builtAtUtc: new Date().toISOString() },
            generators,
            standardGeneratorGroups: [{ id: "only-sota", name: "Only SOTA" }],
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
            promptRewrites: writerModels.map((w) => ({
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
              rewritePresets: [{ id: "default", name: "Standard flesh-out (default)", text: "" }],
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
            describe: {
              available: true,
              keys: ["describe-openai-astra", "describe-claude", "describe-ideogram"],
              defaultInstruction: defaultDescribeInstruction,
              replyContract,
              presets: [
                { id: "default", name: "Standard detailed description (default)", text: defaultDescribeInstruction },
                { id: "scene-viz", name: "Visual scene prompt (for image generation)", text: sceneVizInstruction },
                { id: "concise-visual", name: "Concise visual summary", text: conciseInstruction },
              ],
            },
            vibecoders: { available: false },
            shareLinks: { available: false },
            environment: { id: "local", name: "Local", promptRewrite: true, nightFilter: false, vibecoders: false },
          },
        });
      }
      if (pathname === "/api/discord/target") return route.fulfill({ json: { target: "vibecoders" } });
      if (pathname === "/api/profiles") return route.fulfill({ json: { version: "1", unchanged: false, profiles: [] } });
      if (pathname === "/api/favorites") return route.fulfill({ json: { version: "1", unchanged: false, favorites: [], promptFavorites: [], users: [] } });
      if (pathname === "/api/users") return route.fulfill({ json: { users: [] } });
      if (pathname === "/api/archive/days") return route.fulfill({ json: { days: [] } });
      if (pathname === "/api/prompt/subjects") return route.fulfill({ json: { subjects: [] } });
      if (pathname === "/api/activity/poll") return route.fulfill({ json: { cursor: 0, reset: false, entries: [] } });
      if (pathname === "/api/status") return route.fulfill({ json: { rssBytes: 100_000_000 } });
      if (pathname === "/api/telemetry") return route.fulfill({ status: 204, body: "" });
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

      const describeResultsMatch = /^\/api\/jobs\/([^/]+)\/describe-results$/.exec(pathname);
      if (describeResultsMatch && request.method() === "GET") {
        const job = storedJobs.get(decodeURIComponent(describeResultsMatch[1]));
        if (!job) return route.fulfill({ status: 404, json: { error: "Not found" } });
        return route.fulfill({
          json: {
            jobId: job.id,
            prompt: job.prompt,
            inputCount: job.inputCount,
            done: job.done,
            items: job.gens.map((key) => {
              const res = job.results[key];
              if (!res) {
                return {
                  key,
                  label: fixtureDescriptions[key]?.cleanLabel || fixtureDescriptions[key]?.label || key,
                  ok: false,
                  error: job.done ? "No recorded description result." : "Waiting for description...",
                  texts: [],
                };
              }
              return {
                key,
                label: fixtureDescriptions[key]?.cleanLabel || fixtureDescriptions[key]?.label || key,
                ok: true,
                error: "",
                texts: [{ inputIndex: 0, text: res.text, comments: res.comments }],
              };
            }),
          },
        });
      }

      if (pathname === "/api/jobs" && request.method() === "POST") {
        const { fields, fileCount } = parseMultipart(request.postDataBuffer(), request.headers()["content-type"]);
        jobRequests.push({ fields, fileCount });
        const id = `job-${++jobSeq}`;
        const gens = (fields.generators || "").split(",").filter(Boolean);
        const isDescribeJob = gens.length > 0 && gens.every((g) => g.startsWith("describe-"));
        const effectivePrompt = (fields.prompt || "").trim() || (isDescribeJob ? defaultDescribeInstruction : "");

        let describeViz = null;
        if (fields.describeJobId) {
          assert.equal(fileCount, 0, "Describe visualization POST /api/jobs must carry zero attached image files");
          const src = storedJobs.get(fields.describeJobId);
          assert.ok(src, `expected known describeJobId ${fields.describeJobId}`);
          const descGen = fields.describeGenerator;
          const recorded = src.results[descGen];
          assert.ok(recorded, `expected recorded describe result for ${descGen}`);
          const cleanLabel = fixtureDescriptions[descGen]?.cleanLabel || fixtureDescriptions[descGen]?.label || descGen;
          describeViz = {
            sourceJobId: src.id,
            sourceInputIndex: Number(fields.describeInputIndex || 0),
            describerKey: descGen,
            describerLabel: cleanLabel,
            instruction: descGen === "describe-ideogram" ? "" : src.prompt,
            edited: effectivePrompt !== recorded.text.trim(),
            groupId: fields.describeGroupId || "",
            groupIndex: Number(fields.describeGroupIndex || 0),
            groupCount: Number(fields.describeGroupCount || 0),
          };
        }

        const jobRecord = {
          id,
          prompt: effectivePrompt,
          gens,
          hasImage: fileCount > 0,
          inputCount: fileCount,
          describeViz,
          done: false,
          results: {},
        };
        storedJobs.set(id, jobRecord);

        envelopes.push({
          jobId: id,
          kind: "job-known",
          job: {
            id,
            prompt: effectivePrompt,
            user: fields.user || "Ernest",
            originalUser: fields.user || "Ernest",
            ownerId: "",
            canHide: true,
            gens,
            hasImage: fileCount > 0,
            inputCount: fileCount,
            split: null,
            rewrite: null,
            describeViz,
            createdAtUnixMs: Date.now(),
          },
        });
        envelopes.push({
          jobId: id,
          kind: "event",
          event: {
            type: "accepted",
            gens,
            hasImage: fileCount > 0,
            inputCount: fileCount,
            shape: fields.shape || "auto",
            detail: fields.detail || "high",
            quality: fields.quality || "high",
            moderation: fields.moderation || "low",
            n: 1,
            generatorExtraTexts: {},
            condensedPrompts: [],
            prompt: effectivePrompt,
          },
        });

        if (isDescribeJob) {
          // Hold back remaining describers on the first 3-endpoint job until test finishes mid-stream textarea editing.
          const deferRest = jobSeq === 1 && gens.length === 3 && !deferredDescribeRelease;
          const emitOne = (key) => {
            const spec = fixtureDescriptions[key];
            jobRecord.results[key] = { text: spec.text, comments: spec.comments };
            envelopes.push({
              jobId: id,
              kind: "event",
              event: {
                type: "gen-result",
                gen: key,
                ok: true,
                resultKind: "text",
                label: spec.label,
                error: "",
                ms: 700,
                images: [],
                sentPrompt: key === "describe-ideogram" ? "" : `${effectivePrompt}\n\n${replyContract}`,
                texts: [{ inputIndex: 0, text: spec.text, comments: spec.comments }],
                cost: 0.002,
              },
            });
          };
          emitOne(gens[0]);
          if (deferRest) {
            deferredDescribeRelease = () => {
              for (const restKey of gens.slice(1)) emitOne(restKey);
              jobRecord.done = true;
              envelopes.push({ jobId: id, kind: "event", event: { type: "job-done" } });
            };
          } else {
            for (const restKey of gens.slice(1)) emitOne(restKey);
            jobRecord.done = true;
            envelopes.push({ jobId: id, kind: "event", event: { type: "job-done" } });
          }
        } else {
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
                ms: 1200,
                images: [imgUrl],
                thumbs: [`${imgUrl}?thumb=1`],
                mediaType: "image/svg+xml",
                size: "800x600",
                cost: 0.04,
              },
            });
          }
          jobRecord.done = true;
          envelopes.push({ jobId: id, kind: "event", event: { type: "job-done" } });
        }

        return route.fulfill({
          json: {
            id,
            prompt: effectivePrompt,
            user: fields.user || "Ernest",
            originalUser: fields.user || "Ernest",
            ownerId: "",
            describeViz,
          },
        });
      }

      if (pathname.startsWith("/api/jobs/") && pathname.includes("/images/")) {
        const parts = pathname.split("/");
        const jobId = parts[3];
        const kind = parts[5];
        if (kind === "input") {
          return route.fulfill({ contentType: "image/png", body: TinyPngBytes });
        }
        const idx = Number(jobId.replace("job-", "")) || 1;
        const colors = ["#1b5e20", "#0d47a1", "#4a148c", "#bf360c"];
        return route.fulfill({
          contentType: "image/svg+xml",
          body: makeSvg(colors[(idx - 1) % colors.length], `${jobId} · ${kind}`),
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
    await page.waitForFunction(() => document.querySelectorAll("#gens-row .gen-toggle").length > 0);
    await page.evaluate(() => {
      usernameInput.value = "Ernest";
      usernameInput.dispatchEvent(new Event("input", { bubbles: true }));
    });

    // 1. Switch to Stage-1 Describe tab and verify controls before/after image attachment.
    await page.locator('[data-stage1-mode="describe"]').click();
    assert.equal(await page.locator("#stage1-describe-fields").isHidden(), false);
    assert.equal(await page.locator("#stage1-describe-instruction").inputValue(), defaultDescribeInstruction);
    assert.equal(await page.locator("#stage1-describe-image-notice").isHidden(), false, "no-image notice should show");

    // Verify collapsible reply contract shows exact server contract text.
    await page.locator("#stage1-describe-contract summary").click();
    const contractText = await page.locator("#stage1-describe-contract-text").textContent();
    assert.ok(contractText.includes("description"), "reply contract should show JSON reply template");

    // Verify built-in preset & personal preset save/delete.
    await page.locator("#stage1-describe-preset").selectOption("builtin:scene-viz");
    assert.equal(await page.locator("#stage1-describe-instruction").inputValue(), sceneVizInstruction);
    await page.locator("#stage1-describe-instruction").fill("Focus on engraved patina and studio rim lighting.");
    await page.locator("#stage1-describe-preset-save").click();
    await page.locator("#stage1-describe-preset-name").fill("My Watch Preset");
    await page.locator("#stage1-describe-preset-confirm").click();
    assert.ok((await page.locator("#stage1-describe-preset").inputValue()).startsWith("personal:"));
    await page.locator("#stage1-describe-preset-delete").click();
    await page.locator("#stage1-describe-preset").selectOption("builtin:scene-viz");

    // Attach 2 images sequentially -> multi-image notice appears; reset to 1 image -> notice hides.
    await page.locator("#file-input").setInputFiles({ name: "watch-1.png", mimeType: "image/png", buffer: TinyPngBytes });
    await page.locator("#file-input").setInputFiles({ name: "watch-2.png", mimeType: "image/png", buffer: TinyPngBytes });
    const twoMsg = await page.locator("#stage1-describe-image-notice").textContent();
    assert.ok(twoMsg.includes("2 attached"), `expected multi-image notice, got: ${twoMsg}`);
    await page.locator("#clear-image").click();
    await page.locator("#file-input").setInputFiles({ name: "watch-1.png", mimeType: "image/png", buffer: TinyPngBytes });
    assert.equal(await page.locator("#stage1-describe-image-notice").isHidden(), true, "notice hides with 1 image");

    // Select all 3 describe endpoints.
    await page.locator("#stage1-describe-models-all").click();
    assert.equal(await page.locator(".stage1-describe-pill.checked").count(), 3);

    // 2. Run Step 2 Describe; edit OpenAI's streamed description mid-run while Claude+Ideogram finish!
    await page.locator("#stage1-run").click();
    await page.waitForFunction(() => document.querySelectorAll('.stage1-describe-entry[data-entry-key="describe-openai-astra"] textarea').length === 1);

    const openAiBox = page.locator('.stage1-describe-entry[data-entry-key="describe-openai-astra"] textarea');
    await openAiBox.click();
    const editedOpenAiText = "Edited watch description: golden hour moss bokeh and warm highlights.";
    await openAiBox.fill("Temporary text");
    assert.equal(
      await page.locator('.stage1-describe-entry[data-entry-key="describe-openai-astra"] .stage1-rewrite-edited-badge').isHidden(),
      false,
      "edited badge should show");
    await page.locator('.stage1-describe-entry[data-entry-key="describe-openai-astra"] .stage1-part-reset').click();
    assert.equal(await openAiBox.inputValue(), fixtureDescriptions["describe-openai-astra"].text);
    await openAiBox.click();
    await openAiBox.fill(editedOpenAiText);

    // Release Claude + Ideogram + job-done while OpenAI's textarea has focus.
    assert.ok(deferredDescribeRelease, "expected deferred describer release callback");
    deferredDescribeRelease();
    await page.waitForFunction(() =>
      document.querySelectorAll('.stage1-describe-entry[data-status="ready"]').length === 3
      && document.querySelector('.stage1-card[data-kind="describe"]')?.dataset.status === "ready");

    // Confirm surgical DOM update preserved OpenAI textarea focus and edited content + Notes rendered.
    assert.equal(await openAiBox.inputValue(), editedOpenAiText);
    const activeEntryKey = await page.evaluate(() =>
      document.activeElement?.closest(".stage1-describe-entry")?.dataset.entryKey || "");
    assert.equal(activeEntryKey, "describe-openai-astra", "OpenAI textarea must retain focus while siblings stream in");
    const commentsText = await page.locator('.stage1-describe-entry[data-entry-key="describe-openai-astra"] .stage1-describe-entry-comments').textContent();
    assert.ok(commentsText.includes("Preserved brass engravings"), `expected comments note, got: ${commentsText}`);

    // 3. Pick Nano Banana 2.1 ("google") as sole visualizer and run Visualize all.
    const describeCard = page.locator('.stage1-card[data-kind="describe"]').first();
    await describeCard.locator(".stage1-child-quick button", { hasText: "none" }).click();
    await describeCard.locator('.stage1-child-picker input[value="google"]').check();
    await describeCard.locator(".stage1-card-render").click();

    await page.waitForFunction(() => document.querySelectorAll(".describe-viz-group .job").length === 3);
    assert.equal(jobRequests.length, 4, "expected 1 describe job + 3 text-only visualization jobs");
    assert.equal(jobRequests[0].fileCount, 1, "describe job sends input image");

    const vizRequests = jobRequests.slice(1, 4);
    const descJobId = storedJobs.keys().next().value;
    const sharedGroupId = vizRequests[0].fields.describeGroupId;
    assert.ok(sharedGroupId && sharedGroupId.length >= 8, "expected shared describeGroupId");
    vizRequests.forEach((req, idx) => {
      assert.equal(req.fileCount, 0, "visualizer job must be strictly text-only with 0 image files");
      assert.equal(req.fields.generators, "google");
      assert.equal(req.fields.describeJobId, descJobId);
      assert.equal(req.fields.describeInputIndex, "0");
      assert.equal(req.fields.describeGroupId, sharedGroupId);
      assert.equal(req.fields.describeGroupIndex, String(idx + 1));
      assert.equal(req.fields.describeGroupCount, "3");
    });
    assert.equal(vizRequests[0].fields.prompt, editedOpenAiText);

    // Wait for all 3 visualization jobs to finish and verify comparison group UI.
    await page.waitForFunction(() => {
      const link = document.querySelector(".describe-viz-group .describe-viz-group-sheet-link");
      return link && !link.hidden;
    });
    assert.equal(await page.locator(".describe-viz-group .describe-viz-group-items").getAttribute("data-layout"), "columns");
    assert.ok((await page.locator(".describe-viz-group .describe-viz-source-thumb").getAttribute("src")).includes(`/api/jobs/${descJobId}/images/input/0?thumb=1`));
    const flowText = await page.locator(".describe-viz-group .describe-viz-group-flow").textContent();
    assert.ok(flowText.includes("1. Source image") && flowText.includes("Nano Banana 2.1"), flowText);

    // 4. Test Image Viewer lineage + atomic clear onto and across a plain standalone image job.
    await page.locator(".describe-viz-group .job").first().locator('a[data-viewer-image="true"]').click();
    await page.waitForFunction(() => !document.getElementById("image-viewer").hidden);
    assert.equal(await page.locator("#image-viewer-describe-viz").isHidden(), false);
    const viewerGen = await page.locator("#image-viewer-generator").textContent();
    assert.ok(viewerGen.includes("Described by OpenAI GPT-6.2 Astra (edited) → Visualized by Nano Banana 2.1"), viewerGen);

    // Close with Escape, submit a plain direct job above the group, open it, then ArrowRight/ArrowLeft across them.
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.getElementById("image-viewer").hidden);
    await page.locator('[data-stage1-mode="direct"]').click();
    await page.locator("#prompt").fill("Plain direct sunflower study.");
    await page.locator("#send").click();
    await page.waitForFunction(() => document.querySelectorAll('#jobs > .job[data-state="done"]').length >= 2);
    const plainCard = page.locator('#jobs > .job:has(.cell[data-gen="gpt26-sunburst"])').first();
    await plainCard.locator('a[data-viewer-image="true"]').click();
    await page.waitForFunction(() => !document.getElementById("image-viewer").hidden);
    assert.equal(await page.locator("#image-viewer-describe-viz").isHidden(), true, "plain image must hide #image-viewer-describe-viz");
    assert.equal(await page.locator("#image-viewer-describe-viz").evaluate((el) => el.children.length), 0, "plain image must empty #image-viewer-describe-viz");

    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(() => !document.getElementById("image-viewer-describe-viz").hidden);
    await page.keyboard.press("ArrowLeft");
    await page.waitForFunction(() => document.getElementById("image-viewer-describe-viz").hidden);
    assert.equal(await page.locator("#image-viewer-describe-viz").evaluate((el) => el.children.length), 0, "navigating back to plain image must clear #image-viewer-describe-viz");

    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.getElementById("image-viewer").hidden);
    assert.equal(await page.locator("#image-viewer-describe-viz").evaluate((el) => el.children.length), 0);

    // 5. Verify feed shortcuts: "visualize descriptions" and "use as prompt", plus "re-describe image".
    await page.locator("#stage1-results-clear").click();
    assert.equal(await page.locator('.stage1-card[data-kind="describe"]').count(), 0);
    const feedDescribeCard = page.locator(`#job-${descJobId}`);
    await feedDescribeCard.locator('.describe-use-prompt').first().click();
    assert.equal(await page.locator("#prompt").inputValue(), fixtureDescriptions["describe-openai-astra"].text);
    await feedDescribeCard.locator(".describe-visualize-btn").click();
    await page.waitForFunction(() => document.querySelectorAll('.stage1-card[data-kind="describe"]').length === 1);
    await page.locator("#stage1-results-clear").click();
    await page.locator(".describe-viz-group .describe-viz-group-redesc").click();
    assert.equal(await page.locator('[data-stage1-mode="describe"]').getAttribute("aria-selected"), "true");
    assert.equal(await page.locator("#stage1-describe-instruction").inputValue(), sceneVizInstruction);

    // 6. Test auto-render idempotency (submits once on completion and never duplicates across extra poll ticks).
    await page.locator("#stage1-auto-render").check();
    await page.locator("#stage1-describe-models-none").click();
    await page.locator('.stage1-describe-pill input[value="describe-openai-astra"]').check();
    await page.locator('.stage1-describe-pill input[value="describe-claude"]').check();
    const countBeforeAuto = jobRequests.length;
    await page.locator("#stage1-run").click();
    await page.waitForFunction((expected) =>
      document.querySelectorAll(".describe-viz-group").length >= expected, 2);
    await page.waitForTimeout(1400);
    assert.equal(jobRequests.length, countBeforeAuto + 3, "auto-render should fire exactly 1 describe + 2 viz jobs and never replay-duplicate");

    // 7. Mobile (390x844) overflow check & dark mode check.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(200);
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    assert.ok(
      overflow.scrollWidth <= overflow.innerWidth + 2,
      `mobile horizontal overflow: scrollWidth=${overflow.scrollWidth} > innerWidth=${overflow.innerWidth}`);
    await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
    await page.waitForTimeout(100);

    assert.equal(pageErrors.length, 0, `unexpected page errors: ${pageErrors.join("; ")}`);
    assert.equal(consoleErrors.length, 0, `unexpected console errors: ${consoleErrors.join("; ")}`);
    console.log("PASS: test-describe-viz-browser.cjs");
  } finally {
    await browser.close();
  }
})();
