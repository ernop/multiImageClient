# MultiImageClient — Agent Entry Point

Start here. Cross-project rules are inherited automatically from `~/proj/AGENTS.md` (`~/proj/mybrowser/config/agent-rules/global-rules.md`).

## Core Intention (Owner: Ernest)

- **MultiImageClient (`miic`)** is a .NET 10 web UI (`--ui`) and CLI orchestrator for honest, fast, side-by-side image/video generation, editing, image description, prompt rewriting/splitting, and goal loops across OpenAI, Google, xAI, Ideogram, Recraft, and BFL — running both locally and on two shared production instances (AVE and Vibecoders).
- **AI Art Studio** (`studio.html` / `UiStudioStore.cs` / `UiWorkflow.Studio.cs` / `StudioFeedbackRunner.cs` here + `overseer/studio.py` / `studio_config.py` / `idea_cloud.py` / `studio-config.json` in `~/proj/mybrowser/utilities/overseer/`) is Ernest's private, mobile-first gallery and periodic creative studio. Creative guidance stays visible and user-editable rather than buried in hidden code rules, arbitrary caps, or unsolicited moralizing.
- Preserve exact provenance and identity; fail loudly instead of guessing or substituting; keep viewing fast and artwork-first on desktop and phone.

## Requirements System (SpaceX 5-Step Algorithm)

Applies to all of MultiImageClient **and** both halves of AI Art Studio (`miic` and `~/proj/mybrowser/utilities/overseer/`). Follow Elon Musk's SpaceX 5-step algorithm in strict order:

1. **Make every requirement less dumb.**
   - Assume every requirement, cap, default, and prompt rule is partly wrong — especially when it came from a smart person, a prior agent, or Ernest himself. Smart people's rules go unquestioned longest.
   - **Attach a named owner or physical constraint, never a department or vague document.** Every rule must state *who* owns it (e.g., `Owner: Ernest`, with date and why) or *what* external/physical constraint forces it (measured provider API limit, host RAM bound, security boundary) — never "the PRD", "policy", "safety", "best practice", or an undated leftover.
   - **Physics vs. convention.** Hard external reality (provider limits, host RAM/disk bounds, auth/CSRF boundaries) is fixed; everything else is a recommendation that must keep earning its place.
   - **Revalidate before obeying or extending.** Before enforcing, copying, or building on an existing rule, limit, prompt directive, or check, trace who created it and whether its cause still holds. If not, question it openly with Ernest instead of complying silently.
2. **Try very hard to delete the part, rule, or process.**
   - Default bias is deletion: strip arbitrary caps, hidden prompt prose, stale rules, and redundant steps.
   - If you never have to put ~10% of deleted things back later, you are not deleting enough.
   - Never add "just in case" limits, fallbacks, or defensive rules.
3. **Simplify or optimize** — only *after* steps 1 and 2. Never optimize something that should not exist.
4. **Accelerate cycle time** — only *after* steps 1–3.
5. **Automate** — always last. Never lock an unvalidated requirement into tests, linters, hooks, or hardcoded prompts before questioning and deleting.

## Recording Requirements and Decisions

Record settled product/technical decisions in checked-in Markdown in the same change as the code. Chat transcripts are not a record.

1. Put feature specs, contracts, APIs, and file lists in the feature's canonical `docs/<feature>.md` (create a new doc only when none exists). Delete or mark superseded statements; never leave contradictions.
2. Put standing cross-feature rules that must bind future agents in this `AGENTS.md` (with named owner/constraint, date, and reason). **Never create `.cursorrules` or `.cursor/rules/` silos** (retired 2026-12-18).
3. Keep the `Documentation Index` below to **one line per doc** — do not append feature changelogs into `AGENTS.md`.

## Production Release Identity & Deploy

Owner: Ernest (`2026-10-11`, `2026-10-12`, `2026-11-08`, `2026-12-08`). Full procedure: [deploy/README.md](deploy/README.md).

- **Two production instances on one hostname:** the original private site **AVE** (`multiimageclient-ui.service`) and **Vibecoders AI Generation** (`multiimageclient-env-vibecoders-ai-generation.service`), each at `https://multiimageclient.alpha.fuseki.net/<private-path>/`. Never print, log, or commit either secret path. Changing DNS, paths, TLS, or nginx is a separate migration, never part of a release.
- **`tpbeta` is host infrastructure, not the product target.** Never deploy or restart neighboring sites, vhosts, or services.
- **Publish both instances together:** Every production release deploys the exact same commit to AVE and Vibecoders; never release one alone. Stop and report failure if AVE fails before touching Vibecoders.
- **Release idle gate (hard):** Never deploy or restart while either instance has unfinished jobs or goal loops. `receive-release.sh` exits `75` if busy; wait or pass `--wait-minutes N`, never bypass or restart by hand.
- **No recovery build copies:** Never keep old build backups locally or on `tpbeta`. Recover by rebuilding from git.
- **Root helper integrity:** If any of the 5 root-owned helpers (`/usr/local/sbin/multiimageclient-{release,update}`, `/usr/local/lib/multiimageclient-update/{check-unfinished-work.py,create-environment.py,update-vibecoders.sh}`) differs from `deploy-helpers.sha256`, `receive-release.sh` aborts before touching `/opt`. Run `deploy/install-agent-deploy.sh` as root via `tpbeta-root`, then rerun release. Root steps must never run unprivileged-writable files (`deploy/test_release_helper.py`).
- **Local UI restart:**
  - On hostname **`PC`**: `multi-image-client.service` (systemd `--user` unit) owns `:5960`. Run `systemctl --user restart multi-image-client.service` — **never** `tools/restart-local-ui.sh` on `PC` (it spawns a second copy beside the unit).
  - On other Linux hosts without that systemd unit: run `tools/restart-local-ui.sh`.
  - Never use `tools/start-ui.sh` on Linux (Surface/WSL launcher).
- **Default commit-and-push sequence** (Owner: Ernest, `2026-11-08`, updated `2026-12-30`): commit task files → if the commit only changes Markdown docs (`*.md`) and/or `android/`, push without restarting local `:5960` or redeploying AVE/Vibecoders (`ci.yml` skips the `release` job automatically on doc-only / `android/`-only pushes). Otherwise: run `bash tools/release-gate.sh` → push branch → restart local UI → if `origin/master` updated, deploy both AVE and Vibecoders via `.github/workflows/ci.yml` (`release` job) or `bash deploy/agent-redeploy.sh` → verify local `/healthz` and production build hashes/services.
- **Global admin account:** `ernie` (`UiLoginLinks.OwnerLogin`).

## Shared-Site Resident Memory

Physics (`tpbeta` is a 4 GiB swapless host; `MemoryHigh=2048M`, `MemoryMax=2560M`, GC heap limit 62.5% of `memory.high`) + Owner: Ernest (`2026-09-09`, `2026-11-19`). Details: [docs/shared-host-memory-budget.md](docs/shared-host-memory-budget.md).

- **Disk is source of truth** for images, job events, history, card thumbs, prompt archive, and `studio.sqlite3`. Keep hot SQLite caches (`index-cache.sqlite3`, `studio.sqlite3`, `prompt-archive.sqlite3`, `ui-community.sqlite3`) on local NVMe, never NAS.
- **Never hold full image/video bytes resident** after a durable path exists; stream responses with `Results.File(path)`. Ephemeral RAM is allowed only while an operation is in flight (e.g., streaming partials) and must be dropped on completion.
- **Lazy archive hydration & bounded caches:** Keep only today's jobs resident; load archive days on demand with cold eviction; every new in-process cache must declare a byte or entry cap.
- **Single-flight full-size pixel work:** All full-size image decoding (contact sheets, card previews, manager-image conversions) must run through `Utils/PixelWorkGate.cs` (one task at a time per process).
- **Idle-release Chromium:** `MetaWebClient` releases Playwright Chromium after idle; `grok-web` starts no browser processes (unsigned HTTP/WebSocket since 2026-10-23).
- **Instance lifecycle:** AVE sleeps after 15 idle minutes via systemd socket activation (never while jobs/loops are active); Vibecoders stays resident.
- **Live production bounds:** 1 contact-sheet finalizer, 14 aggregate provider requests, 64 pending jobs, 4 concurrent Grok-web image requests (local/AVE), 3 GiB free-disk reserve.

## Fail-Closed & Error Observability

Inherits `global-rules.md` (*Primary path only* and *Observable errors & recovery*), plus `miic`-specific rules:

- **Trust/version boundary scope (Owner: Ernest, 2026-10-06):** Enforce fail-closed checks at external boundaries (provider/external replies, incoming server requests, stored records). This server and its browser code ship together — browser code does not re-check replies from this server; fix shared-code defects at source. See [docs/fail-closed-policy.md](docs/fail-closed-policy.md).
- **UI submit diagnostics & recovery (Owner: Ernest, 2026-11-29):** Log every 4xx/5xx submit rejection via `UiWorkflow.FormatJobSubmitRejectionLog` (zero prompt text, extra text, or secrets), return `{ error, code }` JSON, record privacy-safe `composer.submit_error` telemetry, parse `fetch` via `readApiResponse` (never bare `.json()`), show mobile-visible inline recovery controls (never tooltip-only), and keep `JobSubmitDiagnosticsTests` green.

## UI, Viewer & Display Rules

- **Zero persistent HTTP connections (Physics: browser ~6-socket HTTP/1.1 pool on localhost):** Use short polling (`/api/events/poll`, `/api/logs/poll`, `/api/activity/poll`), never SSE or WebSockets. New poll loops must check `MultiImageTabActivity.shouldPoll()`, register a resume handler, and reset process-scoped cursors in `adoptRestartedServerProcess`. See [docs/ui-polling-prd.md](docs/ui-polling-prd.md).
- **Atomic preloading viewers (Owner: Ernest, 2026-08-31):** Applies to both `#image-viewer` and shared `MultiImageViewer` (`viewer.js`). Visible media and all item-specific chrome swap atomically. Clear retained state while hidden before opening a new item. During open navigation, drop prior pixels immediately, paint the target's card thumb + chrome with a preview badge (or a wordless pulsing fill if undecoded), and swap to full resolution only after decode if the selection version is still current. The runway HUD tracks the painted item.
- **Viewer keyboard safety (Owner: Ernest):** Image-viewer shortcuts must never run while a higher modal dialog is open or when the event originates inside `input`, `textarea`, `select`, or `contenteditable`.
- **Model display names (Owner: Ernest, 2026-09-05):** Use the shortest correct model name preserving version and distinguishing variant (e.g., `Opus 5.5`, `GPT-6.3 Astra`, `Nano Banana 3`), omit redundant provider parentheses, preserve transport distinctions (`grok-api`, `grok-web`), and never truncate or ellipsize (wrap if needed). Keep exact wire IDs in requests and stored records.
- **Controls live next to their input (Owner: Ernest):** Field-scoped actions (copy/paste/clear/spelling/rewrite-this-field) sit immediately down/right of the field they act on; whole-form submit stays in the send row.
- **Shared text entry & phone layout (Owner: Ernest, 2026-09-20 / 2026-10-08 / 2026-12-14):** Load `text-entry.js` for editable multiline fields (replace via `MultiImageTextEntry.replace`; never scroll on passive viewport resize or pointer click). Keep phone rules at the end of `style.css` and keep `PhoneLayoutQuery` in lockstep across `style.css`, `viewer.css`, `app.js`, `image-viewer.js`, and `viewer.js`; no phone row may exceed viewport width (`tools/test-phone-layout-browser.cjs`).
- **Literal user voice (Owner: Ernest, 2026-09-05):** Keep user-supplied goal text verbatim and describe generated artifacts literally without slogans or added emphasis.
- **No mid-gray UI/sheet text (Owner: Ernest, 2026-12-18):** Never render text in mid-gray in `miic` UI CSS or contact-sheet labels (use font size or semantic colors for contrast). Applies strictly to our own UI chrome and contact sheets — never to generated artwork.
- **No hidden prompt defaults in code (Owner: Ernest, 2026-12-18):** Never hardcode daytime-lighting, anti-murk, or style mandates inside C# prompt builders or endpoint defaults. All per-endpoint and global prompt modifiers belong in user-visible Generator configuration (per-endpoint / global extra text).
- **Portable personal configuration (Owner: Ernest, simplified 2026-12-18):** Durable UI/account settings join `personalConfigurationFields()` (`personal-config.js`) for export/import. Additive optional fields declare `defaultValue` so they fill automatically on load/import without forcing a schema version bump + migrator; bump `Version` only on breaking renames/removals or one-time default migrations.
- **Sketch Composer tool-set floor (Owner: Ernest, 2026-12-18):** Keep the MS Paint-class tool floor (paste/load, crop, rotate, flip, rect/free select, pencil, brush, eraser, fill, line, shapes, undo/redo, palette mapping/dither) and the `4096 px` / `16 MP` canvas RAM guard without arbitrary action/meaning count caps.

## Provider, Media, Prompt-Limit & Security Invariants

- **Verbatim raw image saving (Owner: Ernest):** `ImageSaving.SaveImageAsync` writes raw provider bytes verbatim via `File.WriteAllBytesAsync`. Never resize or re-encode raw outputs (in-memory copies for thumbnails/sheets are fine).
- **SkiaSharp only & upload EXIF (Owner: Ernest, 2026-11-04):** All raster/SVG/text rendering goes through `Utils/{Raster,SvgRaster,TextLayout}.cs` (`SkiaSharp`, `SkiaSharp.HarfBuzz`, `Svg.Skia`). Do not reintroduce ImageSharp or Magick.NET. Accept PNG/JPEG/WebP/GIF/BMP (convert GIF/BMP to PNG; refuse >134,217,728 px pre-decode); uploads preserve EXIF including GPS; thumbnails strip EXIF.
- **Prompt length limits (Physics + Owner: Ernest, 2026-10-12 / 2026-10-26):** Every UI target must declare its published limit in `UiTargetCatalog` or be listed with a reason in `PromptLimitTests.KeysWithoutAPublishedLimit`. Count Unicode code points after LF normalization (`UiJobRunner.PromptFromFormField`). Over-limit targets fail closed without truncation — sole owner-approved exception: `grok-web` text-to-image truncates to 8,192 UTF-8 bytes without splitting code points (`grok-web` edits send full prompt). Never condense automatically without user click. See [docs/prompt-length-limits.md](docs/prompt-length-limits.md).
- **Provider billing recovery links (`ProviderActionHintsTests`):** Every remote API UI target must have researched official billing/key-management URLs in `ProviderActionHints`. Match HTTP status codes only as whole numbers.
- **Provider naming:** `grok-api` = official `api.x.ai` API; `grok-web` = consumer `grok.com` cookie session; `meta-web` = consumer `meta.ai` Playwright session (not exposed in `--ui`).
- **Verified provider API gotchas (Physics):**
  - **OpenAI `gpt-image-2` / `2.5` / `2.6`:** Never send `input_fidelity` on `/generations` or `/edits` (rejected). Sizes must be multiples of 16, max edge strictly `< 3840` (`3824x2144` max 16:9), pixels `655,360..8,294,400`, aspect ≤ 3:1. Stream only when `n=1` via pooled `Utf8SseLineReader` + `GetBytesFromBase64()` + 4-min `StreamStallTimeout` reset only on `data:` lines.
  - **xAI `/v1/images/edits`:** Image input must be `{type:"image_url", url:"data:..."}` (not `base64`); request body cap 48 MiB.
  - **Gemini 3.x / 4.x:** Send `thinkingLevel` (never `thinkingBudget`, HTTP 400); skip `part.thought == true`.
  - **BFL/FLUX:** Never echo `image_prompt` bytes in error text; FLUX 1.1 remix `< 256×256` fails closed.
  - **Ideogram / Recraft:** Sniff true magic-byte MIME on upload (never hardcode `image/png`); Recraft image-to-image inputs must be `< 10 MB`, `< 16 MP`, `256..4096 px`.
- **Security & privacy boundaries (Owner: Ernest):**
  - **AI Art Studio** (`/studio.html`, `/api/admin/studio/*`): owner-only (`ernie`), HTTP 403 for non-admins, scoped `UiStudioSyncToken` Bearer auth (`FixedTimeEquals`, never falls through to cookies), `X-Mic-Manage: 1` CSRF guard on cookie writes, shared `studio.sqlite3` on `tpbeta`.
  - **Prompt Archive** (`/prompt-archive.html`, `/api/admin/prompt-archive/*`): owner-only (`ernie`), HTTP 403 for non-admins.
  - **Discord sharing & account requests:** Never post private MIC paths, reusable login links, or tokens in channels. Vibecoders posts require preview + confirmation into daily California-date threads. Account requests require owner **Test** (to Brouhahaha) before **Confirmed, send to user**.
  - **Unauthenticated local `--ui`:** Refuses non-localhost `Host` headers (DNS rebinding) and cross-site writes.

## C# Coding Conventions (Owner: Ernest, revalidated 2026-12-18)

- Use **one namespace level only** (`MultiImageClient`); never use nested namespaces.
- Use `PascalCase` for constants (no `ALL_CAPS`); keep single-file constants `private const`, and consider merging files before centralizing constants.
- Never add obvious one-line `/// <summary>` XML doc blocks; use them only for non-obvious design/behavior.
- 4-space indentation, `PascalCase` public types/methods, `camelCase` locals, `Async` suffix. Route all app config through gitignored `settings.json` + `ImageGenerationClasses/Settings.cs` (no env-var app config per `global-rules.md`).

## Project Layout, Build & Tests

- **Layout:** `MultiImageClient/` (`Program.cs`, `Workflows/`, `Implementation/`, `ImageGenerators/`, `Describers/`, `TextLLMs/`, `Utils/`, `Ui/wwwroot/`), `ImageGenerationClasses/` (`Settings.cs`, shared contracts), provider clients (`BFLApi/`, `IdeogramAPI/`, `RecraftAPI/`, `XAIGrokAPI/`), `FableBot/`, `MultiImageClient.Tests/`, `android/` (native Kotlin/Compose Android app `com.fuseki.miic`), `deploy/`, `tools/`.
- **Related repos:** Overseer AI Art Studio (`~/proj/mybrowser/utilities/overseer/`), `~/proj/llm-kit/` (canonical model catalog synced into `miic`), `~/proj/mcphee/` (upstream spelling library — fix defects upstream, never patch vendored copy).
- **Toolchain (Physics: Ubuntu `dotnet-sdk-10.0` crashed MSBuild 6/25 runs):** Build with Microsoft's .NET 10 SDK in `~/.dotnet`. `Directory.Build.rsp` turns off worker reuse/compiler server; `tools/install-build-helper-reaper.sh` reaps orphaned helpers. Monthly patches: `deploy/update-dotnet.sh` locally and `--runtime-only --prune` as `tparkour` on `tpbeta`.
- **CLI run modes:** See `MultiImageClient/RunOptions.cs` (`--ui`, `--showcase`, `--repl`, `--b2-smoke`, `--b2-backfill`, `--ui-storage-cleanup`, `--open-images`, `--meta-web`, etc.).
- **Checks:**
  - Full release gate: `bash tools/release-gate.sh`
  - C# unit tests: `~/.dotnet/dotnet test MultiImageClient.sln --no-restore`
  - JS syntax & unit tests: `for f in MultiImageClient/Ui/wwwroot/*.js; do node --check "$f"; done && node --test MultiImageClient/Ui/tests/*.test.js`
  - Deploy tests: `python3 -m unittest discover -s deploy -p 'test_*.py'`
  - Local launcher tests: `python3 -m unittest discover -s tools/tests -p 'test_restart_local_ui.py'`
  - Browser suites (against local `:5960`): `node tools/test-phone-layout-browser.cjs`, `node tools/test-studio-viewer-browser.cjs`, `node tools/test-mobile-viewer-fullscreen-browser.cjs`, etc.

## Documentation Index

### AI Art Studio & Overseer
- [docs/studio-prd.md](docs/studio-prd.md) — Private admin-only AI Art Studio (`studio.html`, schema v5, open `W:H` ratios, inline Regenerate, Feedback & revise, shared `MultiImageViewer`, Overseer sync).

### Core Web UI, Composer & Viewers
- [docs/ui-composer-layout.md](docs/ui-composer-layout.md) — Composer layout, phone layout, mobile fullscreen viewer, dark mode, pipe fanout, shared `text-entry.js`, drafts, sketch window sizing.
- [docs/android-app.md](docs/android-app.md) — Native Kotlin/Compose Android client (`android/`, `com.fuseki.miic`) for AVE, Vibecoders, and AI Art Studio.
- [docs/ui-viewer-composer-activation.md](docs/ui-viewer-composer-activation.md) — Viewer status-column composer activation and copy-prompt controls.
- [docs/image-download-pipeline.md](docs/image-download-pipeline.md) — Thumbnail-first range preload over 6 slots and viewer cache behavior.
- [docs/ui-polling-prd.md](docs/ui-polling-prd.md) — Idle-tab poll pause, same-build restart token adoption, zero persistent connections.
- [docs/ui-telemetry-prd.md](docs/ui-telemetry-prd.md) — Bounded privacy-safe usage telemetry, submit rejection diagnostics, build freshness badge.
- [docs/ui-visibility-permissions.md](docs/ui-visibility-permissions.md) — Local vs authenticated job/image deletion permissions and running-job guards.
- [docs/layout-template-authoring.md](docs/layout-template-authoring.md) — Composition sketch palette segmentation and server palette verification.
- [docs/mcphee-integration.md](docs/mcphee-integration.md) — Vendored upstream McPhee spelling/origin integration (no local patches).
- [docs/endpoint-extra-text.md](docs/endpoint-extra-text.md) — Per-endpoint extra text, private notes, and global appended directives.

### Prompt Tools, Goal Loops & Archives
- [docs/prompt-split-prd.md](docs/prompt-split-prd.md) — Stage-1 multi-page split, async exchange runner, mobile polling, story presets, series contact sheets.
- [docs/prompt-rewrite-prd.md](docs/prompt-rewrite-prd.md) — Stage-1 parallel rewrites, prompt advice, rewrite lineage, setup restoration, group contact sheets.
- [docs/prompt-length-limits.md](docs/prompt-length-limits.md) — Published per-target prompt limits, LF counting, and explicit Condense workflow.
- [docs/prompt-subject-tags-prd.md](docs/prompt-subject-tags-prd.md) — `@Name` character tags, photo attachments, private/public sharing, synthesis.
- [docs/describe-endpoints.md](docs/describe-endpoints.md) — Stage-1 Describe tab, vision describers, layout map, describe comparison sheets.
- [docs/goal-loop-prd.md](docs/goal-loop-prd.md) — Multi-turn goal loops, independent critics, branching/pursuit protocols, `recap.html`.
- [docs/ideation-mode-prd.md](docs/ideation-mode-prd.md) — Planned Claude-powered Ideation Mode PRD.
- [docs/prompt-archive-prd.md](docs/prompt-archive-prd.md) — Owner-only FTS5 lifetime prompt archive (`prompt-archive.sqlite3`).
- [docs/generation-archive.md](docs/generation-archive.md) — Local SQLite structured generation archive (`generation-history.sqlite3`).

### Workspaces, Sharing & Discord
- [docs/workspaces-prd.md](docs/workspaces-prd.md) — Global accounts, AVE + Vibecoders environments, one-time owner device login, Discord account requests, Vibecoders grok-web cookie.
- [docs/public-prompt-sharing.md](docs/public-prompt-sharing.md) — Confirmed public prompt & multi-page series sharing to Vibecoders daily threads and members-only links.
- [docs/fablebot-discord-prd.md](docs/fablebot-discord-prd.md) — Standalone `FableBot` Discord poster and viewer posting rules.

### Deployment, Security & Storage
- [deploy/README.md](deploy/README.md) — Production release procedure, CI release job, idle gate, helper-hash verification, .NET host updates.
- [docs/local-ui-server.md](docs/local-ui-server.md) — Local UI launcher, NVMe `index-cache.sqlite3`, DNS-rebinding guard, Microsoft .NET SDK requirement.
- [docs/build-helper-processes.md](docs/build-helper-processes.md) — `Directory.Build.rsp` and `dotnet-build-helper-reaper.timer`.
- [docs/shared-host-memory-budget.md](docs/shared-host-memory-budget.md) — `tpbeta` 4 GiB memory budget, `PixelWorkGate`, GC heap limit, memory guard behavior.
- [docs/shared-site-security.md](docs/shared-site-security.md) — Threat model, auth cookie/PBKDF2 design, SkiaSharp migration, EXIF policy.
- [docs/b2-image-hosting-plan.md](docs/b2-image-hosting-plan.md) — Backblaze B2 storage offload, capability URLs, local raw eviction, thumb expiry.
- [docs/fail-closed-policy.md](docs/fail-closed-policy.md) — Fail-closed policy and 2026-10-06 trust/version-boundary scope.
- [docs/project-organization.md](docs/project-organization.md) — Repository layout notes.
- [docs/workflow-lab-architecture.md](docs/workflow-lab-architecture.md) — Workflow Lab experiment architecture.

### Model Catalog & Provider Notes
- [docs/model-catalog-2026-11.md](docs/model-catalog-2026-11.md) — Current SOTA defaults (`GPT Image 2.6`, `Ideogram 4.6`, `FLUX 3`, `Recraft V4.1`, `Gemini 4 Neon`), `UiTargetCatalog`, prompt-assistant model settings.
- [docs/nano-banana-3-support.md](docs/nano-banana-3-support.md) — Google Nano Banana 3 (`google3`), thinking levels, transparent background, 14 reference images, extreme ratios.
- [docs/nano-banana-2-1-and-gemini-3-8-flash.md](docs/nano-banana-2-1-and-gemini-3-8-flash.md) — Nano Banana 2.1 (`google`) and Gemini 3.8 Flash migration.
- [docs/gemini-4-argon-support.md](docs/gemini-4-argon-support.md) — Gemini 4 Argon text/describe/manager integration.
- [docs/gpt-image-25-support.md](docs/gpt-image-25-support.md) — GPT Image 2.5 Sunburst/Flare quality tiers and pricing.
- [docs/ideogram-45-support.md](docs/ideogram-45-support.md) — Ideogram 4.5 Generate and Precise Edit contract.
- [docs/grok-imagine-2-migration.md](docs/grok-imagine-2-migration.md) — Grok Imagine 2.0 (`grok-api-pro`) migration and edit references.
- [docs/grok-web-chat.md](docs/grok-web-chat.md) — `grok-web chat` text-only and attached-image behavior.
- [docs/grok-web-prompt-limits.md](docs/grok-web-prompt-limits.md) — `grok-web` 8,192-byte truncation rule and `enable_side_by_side` default.
- [docs/grok-web-video-browser-transport.md](docs/grok-web-video-browser-transport.md) — Unsigned `grok-web` app-chat HTTP transport (signer/Playwright removed 2026-10-23).
- [docs/bfl-provider-errors.md](docs/bfl-provider-errors.md) — BFL/FLUX error handling and FLUX 1.1 min-size fail-closed rule.
- [docs/meta-muse-image-web-client.md](docs/meta-muse-image-web-client.md) — `meta-web` Playwright client design and caveats.
- [docs/local-flux2-klein-comfyui.md](docs/local-flux2-klein-comfyui.md) — Local ComfyUI FLUX.2 Klein target (`EnableLocalGenerators`).
- [docs/local-z-image-comfyui.md](docs/local-z-image-comfyui.md) — Local ComfyUI Z-Image target (`EnableLocalGenerators`).
- [docs/provider-onboarding.md](docs/provider-onboarding.md) — Candidate provider pricing, endpoints, and signup notes.
- [docs/grok-archive-restructure-prd.md](docs/grok-archive-restructure-prd.md) — Grok export archive restructure.
- [docs/grok-web-export-archive.md](docs/grok-web-export-archive.md) — Grok web export tool notes.
- [docs/ideogram-history-archive.md](docs/ideogram-history-archive.md) — Ideogram history downloader notes (`tools/ideogram-export/`).
