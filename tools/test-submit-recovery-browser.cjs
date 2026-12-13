// Self-contained Playwright browser test for job submit error recovery,
// non-JSON proxy error handling, submit-error telemetry, and inline AR
// compatibility notices on both desktop and phone viewports.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const wwwroot = path.resolve(__dirname, "../MultiImageClient/Ui/wwwroot");
const base = "https://submit-recovery.test/";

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

// Minimal valid 1x1 PNG bytes for attachment testing.
const tinyPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
  "base64");

const nginx400Html =
  "<html>\r\n" +
  "<head><title>400 Bad Request</title></head>\r\n" +
  "<body>\r\n" +
  "<center><h1>400 Bad Request</h1></center>\r\n" +
  "<hr><center>nginx</center>\r\n" +
  "</body>\r\n" +
  "</html>\r\n";

const writerModels = [
  { key: "manager-gemini-4-neon", model: "gemini-4-neon", label: "Gemini 4 Neon", provider: "google", available: true, availabilityProblem: null },
];

const generators = [
  { key: "gpt26-sunburst", label: "GPT Image 2.6 Sunburst", detail: "OpenAI", standardGroupIds: ["only-sota"], kind: "image", available: true, availabilityProblem: null, defaultOn: true, imageCapable: true, imageAspectOverride: true, sketchCapable: true, requiresImage: false, maxPromptChars: 32000, maxImagePromptChars: 32000, maxPromptUtf8Bytes: null, maxInputImages: 4, defaultExtraText: "", defaultNotes: "" },
  { key: "ideogram-v46", label: "Ideogram 4.6", detail: "Ideogram", standardGroupIds: ["only-sota"], kind: "image", available: true, availabilityProblem: null, defaultOn: true, imageCapable: true, imageAspectOverride: false, sketchCapable: false, requiresImage: false, maxPromptChars: 10000, maxImagePromptChars: 10000, maxPromptUtf8Bytes: null, maxInputImages: 1, defaultExtraText: "", defaultNotes: "" },
  { key: "recraft-v41-pro", label: "Recraft V4.1 Pro", detail: "Recraft", standardGroupIds: ["only-sota"], kind: "image", available: true, availabilityProblem: null, defaultOn: true, imageCapable: true, imageAspectOverride: false, sketchCapable: false, requiresImage: false, maxPromptChars: 10000, maxImagePromptChars: 10000, maxPromptUtf8Bytes: null, maxInputImages: 1, defaultExtraText: "", defaultNotes: "" },
];

(async () => {
  const browser = await chromium.launch({ headless: true });
  const pageErrors = [];
  const telemetryEvents = [];
  let nextJobResponse = null;

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on("pageerror", (err) => { console.error("PAGEERROR:", err.message); pageErrors.push(err.message); });

    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== new URL(base).origin) return route.abort();

      const pathname = url.pathname;
      if (pathname === "/environment.js") {
        return route.fulfill({ contentType: "application/javascript; charset=utf-8", body: "window.MicEnvironment = null;\n" });
      }
      if (pathname === "/api/config") {
        return route.fulfill({
          json: {
            clientInstanceId: "0123456789abcdef0123456789abcdef",
            auth: { enabled: false, localVisibilityManagement: true, user: "" },
            build: { commit: "fixture", describe: "fixture", builtAtUtc: new Date().toISOString() },
            generators,
            standardGeneratorGroups: [{ id: "only-sota", name: "Only SOTA" }],
            shapes: [
              { key: "auto", label: "auto", inputLabel: "match input image", text: "", ratio: "" },
              { key: "landscape", label: "landscape 3:2", inputLabel: "landscape 3:2", text: "landscape", ratio: "3:2" },
              { key: "square", label: "square 1:1", inputLabel: "square 1:1", text: "square", ratio: "1:1" },
            ],
            details: [{ key: "standard", label: "standard" }],
            defaults: { shape: "auto", detail: "standard", quality: "high", moderation: "low", n: 1 },
            maxInputImages: 5,
            describe: { defaultInstruction: "Describe this image." },
            promptAssistantModels: writerModels,
            promptAssistantDefaults: {
              advice: "manager-gemini-4-neon",
              fleshOutPrimary: "manager-gemini-4-neon",
              fleshOutSecondary: "manager-gemini-4-neon",
              split: "manager-gemini-4-neon",
              condense: "manager-gemini-4-neon",
              characterWriter: "manager-gemini-4-neon",
            },
            promptRewrites: writerModels.map((w) => ({
              key: w.key, model: w.model, label: w.label, available: true, availabilityProblem: null,
            })),
            claudeAdvice: {
              available: true,
              availabilityProblem: null,
              key: "manager-gemini-4-neon",
              model: "gemini-4-neon",
              label: "Gemini 4 Neon",
              rewritePresets: [],
            },
            promptSplit: { available: true, models: writerModels, defaultModel: "manager-gemini-4-neon", defaultInstruction: "Split", maxInstructionChars: 4000, maxStyleChars: 2000 },
            promptCharacters: { available: true, models: writerModels, defaultModel: "manager-gemini-4-neon", maxNameChars: 80, maxQueryChars: 200, maxDescriptionChars: 2000, maxNotesChars: 1000 },
            generatorPreferences: {
              showImageSection: true,
              showDescribeSection: true,
              defaultView: "only-sota",
              hiddenGeneratorKeys: [],
              defaultSelectedKeys: ["gpt26-sunburst", "ideogram-v46", "recraft-v41-pro"],
              presets: [],
              endpointConfigurations: [],
            },
          },
        });
      }
      if (pathname === "/api/telemetry" && request.method() === "POST") {
        const body = JSON.parse(request.postData() || "{}");
        if (Array.isArray(body.events)) telemetryEvents.push(...body.events);
        return route.fulfill({ json: { accepted: body.events?.length || 0 } });
      }
      if (pathname === "/api/jobs" && request.method() === "POST") {
        if (nextJobResponse) {
          const reply = nextJobResponse;
          nextJobResponse = null;
          return route.fulfill(reply);
        }
        return route.fulfill({ json: { id: "job-ok-1", user: "ernie", originalUser: "ernie", ownerId: "u1" } });
      }
      if (pathname === "/api/prompt/advice" && request.method() === "POST") {
        return route.fulfill({
          status: 202,
          json: {
            status: "pending",
            exchangeId: "ex-ar-1",
            modelKey: "manager-gemini-4-neon",
            model: "gemini-4-neon",
            modelLabel: "Gemini 4 Neon",
            originalPrompt: "Red bicycle by the canal",
          },
        });
      }
      if (pathname === "/api/prompt/exchange/ex-ar-1" && request.method() === "GET") {
        return route.fulfill({
          json: {
            exchangeId: "ex-ar-1",
            status: "succeeded",
            modelKey: "manager-gemini-4-neon",
            model: "gemini-4-neon",
            modelLabel: "Gemini 4 Neon",
            sourcePrompt: "Red bicycle by the canal",
            instruction: "",
            resultPrompt: "A crimson Dutch bicycle leaning beside a misty morning canal.",
            replacement: "A crimson Dutch bicycle leaning beside a misty morning canal.",
            error: "",
          },
        });
      }
      if (pathname === "/api/events/poll") {
        return route.fulfill({ json: { cursor: 0, visibilityVersion: "v1", events: [] } });
      }
      if (pathname === "/api/status") {
        return route.fulfill({ json: { ok: true, cgroup: null, activeJobs: 0, pendingJobs: 0 } });
      }
      if (pathname === "/api/users") {
        return route.fulfill({ json: { users: ["ernie"] } });
      }
      if (pathname === "/api/profiles") {
        return route.fulfill({ json: { version: 1, profiles: [] } });
      }
      if (pathname === "/api/favorites") {
        return route.fulfill({ json: { version: "v1", favorites: [] } });
      }
      if (pathname === "/api/archive/days") {
        return route.fulfill({ json: { days: [] } });
      }
      if (pathname === "/api/prompt/subjects") {
        return route.fulfill({ json: { subjects: [] } });
      }
      if (pathname === "/api/activity/poll") {
        return route.fulfill({ json: { cursor: 0, items: [] } });
      }
      if (pathname === "/api/requests") {
        return route.fulfill({ json: { cursor: 0, requests: [] } });
      }

      const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
      const filePath = path.join(wwwroot, rel);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath).toLowerCase();
        return route.fulfill({ contentType: mimeTypes[ext] || "application/octet-stream", body: fs.readFileSync(filePath) });
      }
      return route.fulfill({ status: 404, body: "not found" });
    });

    await page.goto(base, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('#gens-row input[value="ideogram-v46"]');
    await page.evaluate(() => {
      localStorage.setItem("multiimageclient.username", "ernie");
      const input = document.getElementById("username-input");
      if (input) {
        input.value = "ernie";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });

    // 1. Attach an image and select explicit AR ("landscape") => inline AR notice appears,
    // disables Ideogram 4.6 + Recraft V4.1 Pro, and one-tap fix restores both checked models.
    await page.setInputFiles("#file-input", {
      name: "photo.png",
      mimeType: "image/png",
      buffer: tinyPng,
    });
    await page.selectOption("#opt-shape", "landscape");

    const noticeVisible = await page.locator("#aspect-compat-notice").isVisible();
    assert.equal(noticeVisible, true, "Inline #aspect-compat-notice should appear when explicit AR disables models.");
    const noticeText = await page.locator("#aspect-compat-notice").textContent();
    assert.match(noticeText, /Ideogram 4\.6/);
    assert.match(noticeText, /Recraft V4\.1 Pro/);
    assert.equal(await page.locator('#gens-row input[value="ideogram-v46"]').isDisabled(), true);
    assert.equal(await page.locator('#gens-row input[value="ideogram-v46"]').isChecked(), false);

    // Verify phone viewport (370x696) fits #aspect-compat-notice and main composer cleanly.
    await page.setViewportSize({ width: 370, height: 696 });
    const phoneNoticeBox = await page.evaluate(() => new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const notice = document.getElementById("aspect-compat-notice");
        const main = document.querySelector("main");
        resolve({
          innerW: window.innerWidth,
          mainScrollW: main ? main.scrollWidth : 0,
          noticeRight: notice ? notice.getBoundingClientRect().right : 0,
        });
      }));
    }));
    assert.ok(phoneNoticeBox.noticeRight <= phoneNoticeBox.innerW + 1, `#aspect-compat-notice overflowed phone width: ${JSON.stringify(phoneNoticeBox)}`);
    assert.ok(phoneNoticeBox.mainScrollW <= phoneNoticeBox.innerW + 1, `main overflowed phone width: ${JSON.stringify(phoneNoticeBox)}`);

    await page.click("#aspect-compat-notice .aspect-compat-fix");
    assert.equal(await page.locator("#opt-shape").inputValue(), "auto");
    assert.equal(await page.locator("#aspect-compat-notice").isHidden(), true);
    assert.equal(await page.locator('#gens-row input[value="ideogram-v46"]').isDisabled(), false);
    assert.equal(await page.locator('#gens-row input[value="ideogram-v46"]').isChecked(), true, "One-tap fix should restore previously checked Ideogram 4.6.");
    assert.equal(await page.locator('#gens-row input[value="recraft-v41-pro"]').isChecked(), true, "One-tap fix should restore previously checked Recraft V4.1 Pro.");

    // 2. Non-JSON 150-byte nginx HTTP 400 HTML response -> readable error + Reload page button + telemetry.
    await page.fill("#prompt", "Red bicycle by the canal");
    assert.equal(Buffer.byteLength(nginx400Html, "utf8"), 150);
    nextJobResponse = { status: 400, contentType: "text/html; charset=utf-8", body: nginx400Html };
    await page.click("#send");
    await page.waitForSelector("#send-error .send-error-text");

    const nonJsonErr = await page.locator("#send-error .send-error-text").textContent();
    assert.doesNotMatch(nonJsonErr, /SyntaxError|JSON\.parse/i, "Must never expose raw JSON parse crash on HTML 400.");
    assert.match(nonJsonErr, /HTTP 400, non-JSON response/);
    assert.equal(await page.locator("#send-error .send-error-action").textContent(), "Reload page");

    const phoneErrorBox = await page.evaluate(() => {
      const err = document.getElementById("send-error");
      const btn = err?.querySelector(".send-error-action");
      return {
        innerW: window.innerWidth,
        errRight: err ? err.getBoundingClientRect().right : 0,
        btnRight: btn ? btn.getBoundingClientRect().right : 0,
      };
    });
    assert.ok(phoneErrorBox.errRight <= phoneErrorBox.innerW + 1, `#send-error overflowed phone width: ${JSON.stringify(phoneErrorBox)}`);
    assert.ok(phoneErrorBox.btnRight <= phoneErrorBox.innerW + 1, `.send-error-action overflowed phone width: ${JSON.stringify(phoneErrorBox)}`);

    // 3. Structured JSON HTTP 400 aspect_override_conflict -> both recovery buttons work.
    await page.setViewportSize({ width: 1280, height: 900 });
    nextJobResponse = {
      status: 400,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify({
        error: "These generators cannot override aspect ratio when an input image is attached: recraft-v41-pro. Choose match input image or deselect them.",
        code: "aspect_override_conflict",
        incompatibleGenerators: ["recraft-v41-pro"],
      }),
    };
    await page.click("#send");
    await page.waitForFunction(() => document.querySelectorAll("#send-error .send-error-action").length === 2);
    const btnLabels = await page.locator("#send-error .send-error-action").allTextContents();
    assert.deepEqual(btnLabels, ["Switch to match input image", "Deselect incompatible"]);

    await page.locator("#send-error .send-error-action", { hasText: "Deselect incompatible" }).click();
    assert.equal(await page.locator('#gens-row input[value="recraft-v41-pro"]').isChecked(), false);
    assert.equal(await page.locator('#gens-row input[value="gpt26-sunburst"]').isChecked(), true);
    assert.equal(await page.locator("#send-error").textContent(), "");

    // 4. Structured JSON HTTP 400 invalid_input_image -> Clear attached images recovery button works.
    nextJobResponse = {
      status: 400,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify({
        error: "Uploaded image could not be read: Heif images are not accepted; use PNG, JPEG, WebP, GIF, or BMP.",
        code: "invalid_input_image",
      }),
    };
    await page.click("#send");
    await page.waitForSelector("#send-error .send-error-action");
    assert.equal(await page.locator("#send-error .send-error-action").textContent(), "Clear attached images");
    await page.locator("#send-error .send-error-action").click();
    assert.equal(await page.locator("#input-thumbs").isHidden(), true, "Clear attached images should remove inputs.");
    assert.equal(await page.locator("#send-error").textContent(), "");

    // 5. Stage 1 rewrite card with attached image + explicit AR shows inline notice & handles non-JSON 400 cleanly.
    await page.setInputFiles("#file-input", {
      name: "photo2.png",
      mimeType: "image/png",
      buffer: tinyPng,
    });
    await page.selectOption("#opt-shape", "landscape");
    await page.click('[data-stage1-mode="rewrite"]');
    await page.click("#stage1-run");
    await page.waitForSelector(".stage1-card .stage1-aspect-notice");
    const s1Notice = await page.locator(".stage1-card .stage1-aspect-notice").textContent();
    assert.match(s1Notice, /Ideogram 4\.6/);
    assert.match(s1Notice, /Use match input image/);

    nextJobResponse = { status: 400, contentType: "text/html; charset=utf-8", body: nginx400Html };
    await page.click(".stage1-card .stage1-card-render");
    await page.waitForSelector('.stage1-card .stage1-card-action-status[data-mode="error"]');
    const s1Err = await page.locator(".stage1-card .stage1-card-action-status").textContent();
    assert.doesNotMatch(s1Err, /SyntaxError|JSON\.parse/i);
    assert.match(s1Err, /HTTP 400, non-JSON response/);

    // Flush telemetry and verify all submit errors + aspect_match_fix were recorded cleanly.
    await page.evaluate(() => window.MultiImageTelemetry.flush({ keepalive: false }));
    const submitErrs = telemetryEvents.filter((e) => e.ev === "composer.submit_error");
    assert.equal(submitErrs.length, 4, `Expected 4 composer.submit_error events, got ${submitErrs.length}: ${JSON.stringify(submitErrs)}`);
    assert.deepEqual(
      submitErrs.map((e) => [e.d.stage, e.d.status, e.d.reason, e.d.json]),
      [
        ["direct", 400, "non_json_response", false],
        ["direct", 400, "aspect_override_conflict", true],
        ["direct", 400, "invalid_input_image", true],
        ["stage1_rewrite", 400, "non_json_response", false],
      ]);
    assert.ok(
      telemetryEvents.some((e) => e.ev === "composer.tool" && e.d?.tool === "aspect_match_fix"),
      "Expected composer.tool aspect_match_fix telemetry event.");

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join("; ")}`);
    console.log("PASS: submit recovery, non-JSON 400 handling, AR notices, and telemetry verified across desktop and phone.");
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
