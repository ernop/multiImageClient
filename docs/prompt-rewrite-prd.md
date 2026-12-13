# Directed prompt rewrites

Settled 2026-09-05. Updated 2026-10-06 (defaults Opus 5.5 / Sonnet 5.5, in-place editing), 2026-11-19 (configurable per-tool models across all providers; inline Stage-1 Rewrite mode with parallel multi-writer review cards and per-card child image model pickers; see [docs/model-catalog-2026-11.md](model-catalog-2026-11.md) and [docs/prompt-split-prd.md](prompt-split-prd.md)), 2026-11-29 (end-to-end rewrite lineage across jobs, feed comparison groups, image viewer, contact sheets, favorites, and public shares), 2026-12-01 (unlimited Stage-1 text writers with Gemini 4 Neon as default 1, plus full setup restoration via `restore rewrite setup` / `re-rewrite`), and **2026-12-13 (connection-independent async `POST /api/prompt/advice` returning HTTP 202 + resilient polling over `GET /api/prompt/exchange/{exchangeId}` + explicit `POST /api/prompt/exchange/{exchangeId}/cancel`; see [docs/prompt-split-prd.md](prompt-split-prd.md))**.

## Rewrite lineage and multi-model comparison (2026-11-29)

Every rendered rewrite records and displays the exact three-step process: **1. User prompt ⇒ 2. Text model that rewrote it ⇒ 3. Image endpoint(s) that rendered the image**.

- **Fail-closed server provenance (`UiJobRewrite`, `DirectedPromptRewrite.ResolveJobRewrite`, `POST /api/jobs`):**
  - `POST /api/jobs` accepts optional `rewriteExchangeId` and optional comparison-group fields (`rewriteGroupId`, `rewriteGroupIndex`, `rewriteGroupCount`).
  - The server resolves `rewriteExchangeId` strictly against the caller's saved succeeded non-split, non-condense, non-restore prompt exchange in `ui_claude_prompt_exchanges` (and enforces account + exact `SourcePrompt` matching across jobs sharing a `rewriteGroupId`).
  - `UiJobRewrite` stores exact `ExchangeId`, `Model`, `SourcePrompt`, custom `Instruction` (empty for standard flesh-out), `Edited` (true when the submitted text differs from the model's exact reply), and optional group fields in `job.json`, with `rewrite_group_id` indexed in `UiHistoryIndexCache` (schema version 3).
  - Live `job-known` envelopes, `/api/jobs`, `/api/archive/days/{day}`, `POST /api/jobs`, and `/api/favorites` include `rewrite` metadata (`modelLabel` resolved from `ManagerCatalog`).
- **Stage-1 multi-model comparison groups (`.rewrite-group`, `prompt-pipeline.js`, `app.js`):**
  - Stage-1 **Rewrite** defaults to 1 writer (**Gemini 4 Neon**) and allows adding all configured available text models from `ManagerCatalog.All` without the earlier 4-writer cap (`MaxRewriteGroupWriters = 32` on `DirectedPromptRewrite`). Running 2+ text models assigns a shared `batchId` and 1-based writer slot (`1..N`) persisted in the Stage-1 tray snapshot.
  - Rendering those cards (manually or via auto-render, whether to shared image endpoints or each writer's own image endpoint) groups the resulting jobs under one `.rewrite-group` showing **1. User prompt** (with custom editing instruction when set, **copy user prompt**, **re-rewrite**, and **set source active**) and orders writer cards deterministically by slot (`1..N`). **re-rewrite** and the standalone card **restore rewrite setup** button (`window.restoreRewriteSetupFromJob`) restore the full original setup: source prompt, input images and recorded sketch state, output options (`opt-shape`, `opt-detail`, `opt-quality`, `opt-moderation`, `opt-n`), image makers (`#gens-row`), writer model(s), and editing instruction. **set source active** restores source prompt, inputs/sketch, output options, and image makers in Direct mode.
  - Groups where each writer rendered to 1 image endpoint lay out side-by-side in equal-height columns; groups where any writer rendered to 2+ endpoints stack one full-width lane per writer. Each card clearly heads its prompt with **2. Rewritten by `<Writer Model>`** (`edited` when modified) **⇒ 3. `<Endpoints>`**.
  - Standalone rewrites (1-model Stage-1 Rewrite, or in-place **flesh out** / **prompt advice** / **Use in prompt** followed by **Generate** when the composer text still matches the applied rewrite) show an inline three-step `.job-rewrite-banner` above the card's prompt. Clearing the prompt or loading another prompt clears the link so unrelated prompts never inherit stale provenance.
- **Image viewer (`image-viewer.js`, `index.html`):**
  - The viewer header shows `Rewritten by <Writer Model> → <Image Endpoint>` and `#image-viewer-rewrite` displays the three-step flow, verbatim **1. User prompt** (with **use user prompt**), optional editing instruction, and **2. Rewritten prompt (`<Writer Model>`)** above `#image-viewer-prompt`.
  - `clearImageViewerPresentation()` and empty-selection rendering clear `#image-viewer-rewrite` synchronously so hidden/loading transitions never flash stale lineage.
- **Contact sheets and public shares (`UiJobRunner.cs`, `UiRewriteContactSheet.cs`, `UiPublicShares.cs`):**
  - Single-job contact sheets (`grid`) for rewritten jobs format the prompt panel through `DirectedPromptRewrite.FormatContactSheetPrompt` (`Process: User prompt => Rewritten by <Model> => <Endpoints>`, `1. User prompt`, optional `Editing instruction`, `2. Rewritten prompt`).
  - Completed multi-model rewrite groups (`>= 2` jobs) expose on-demand **contact sheet (full text)** and **contact sheet (no text)** links (`GET /api/rewrite-groups/{groupId}/contact-sheet?text=full|none`), rendered via `UiRewriteContactSheet` inside `_finalizationLimit` and `PixelWorkGate` (32 MP cap, reduced-size decoding, visibility-checked before and after rendering). Grouped sub-jobs with 1 output image skip redundant per-card `grid` sheets (`UiJobRunner.ShouldBuildPerJobContactSheet`); grouped sub-jobs with 2+ images label theirs **card sheet**.
  - Public prompt shares (`UiPublicShares.Capture` / `Html`) preserve optional `Rewrite` metadata and display the three-step process on shared pages.

### Verification (2026-11-29)

- Full C# test suite: 770/770 passed (`~/.dotnet/dotnet test MultiImageClient.Tests/MultiImageClient.Tests.csproj`), including `ResolveJobRewriteValidatesExactExchangeEditStateAndGroupMetadata` and `RewriteGroupPersistsAcrossRestartOrdersBySlotAndRendersComparisonSheets`.
- Browser and JS tests passed: `tools/test-rewrite-lineage-browser.cjs` (4-model parallel rewrite to 4 distinct endpoints, slot ordering, edited badge, comparison sheet links, viewer stepping + atomic clear, multi-endpoint rows layout, standalone flesh-out, no stale linkage after clear, mobile 390px overflow check, and dark mode), `tools/test-prompt-rewrites.cjs`, and `MultiImageClient/Ui/tests/personal-config.test.js` (15/15).

## Stage-1 Rewrite mode (2026-11-19)

Alongside the immediate in-place **flesh out** buttons and **prompt advice** dialog, `#stage1-bar` above `#endpoint-picker` offers a **Rewrite** mode. Users pick 1 to 4 text models in parallel (`POST /api/prompt/advice`, blank editing instruction runs standard flesh-out, non-blank runs custom instruction). Each writer produces an independent review card in `#stage1-results` with an editable prompt textarea, its own child image model picker (**Render × M models** directly without replacing `#prompt`), **Use in prompt** (undoable via **undo edit**), **retry rewrite**, and **Bail**.

## Requirements and behavior

| Requirement | Behavior |
|---|---|
| Immediate expansion | Two buttons beside **prompt advice** start a rewrite without opening a dialog. |
| Configurable model choice (2026-11-19) | Defaults remain **Opus 5.5** (`claude-opus-5-5`) for advice and primary flesh-out and **Sonnet 5.5** (`claude-sonnet-5-5`) for secondary flesh-out and condensing. Settings → **Prompt assistant models** overrides any tool locally with any configured model in `ManagerCatalog.All` (OpenAI, Anthropic, Google, xAI); stored in personal configuration version 6. |
| Fail-closed validation | The server resolves models strictly against `ManagerCatalog.All` and rejects unknown or unconfigured provider models with HTTP 400. Supersedes the 2026-10-06 Anthropic-only restriction. |
| Preserve intent | Expand one coherent image prompt while preserving explicit subjects, constraints, counts, names, style, and requested text. |
| Explore specifics | Develop relevant composition, action, setting, spatial relationships, materials, color, lighting, and expressive details. |
| Lighting defaults | Use bright daytime lighting unless the source explicitly requests another condition. |
| In-place result | Replace the composer text with the complete response. Leave prompt history closed (2026-10-06). |
| One-click undo | **undo Claude edit** restores the text from before the latest applied flesh out or advice edit. |
| Restorable history | Every source and successful replacement in **prompt history** has a restore button. |
| Preserve displaced text | A restore records the current composer text before applying the selected saved version. |
| Durable history | Retain all exchanges in SQLite, including failures, manual source edits, advice, rewrites, and restores. |
| Bounded reads | Display 20 complete exchanges per page, newest first. Older/newer controls reach the entire history. |
| Readable versions | Source and replacement text remain expanded, without clipping or inner scroll boxes. Wire details may collapse. |
| Concurrent editing | Keep edits made during a provider request. Prompt history keeps the reply for explicit restoration. |
| Failure behavior | Preserve the composer on errors. Reject incomplete, refused, empty, oversized, or wrong-model replies. |
| Identity | Scope history and restore lookup to the resolved account or local display identity. |

Each rewrite uses only the current prompt and the fixed direction.
Images attached to the composer are not sent to these text rewrite calls.
Earlier prompts remain available for restoration but do not enter the provider conversation automatically.
Manual typing becomes durable when a rewrite, advice call, or restore captures it as source text.
History is a sequence of saved changes, not a record of every keystroke.
The ordinary Claude advice dialog retains its custom instruction.
Since 2026-10-06 it uses Opus 5.5 instead of Haiku 4.5.
Its undo control now uses the same durable restoration path.

## Anthropic-only model pair (2026-10-06)

The owner limited **flesh out** to two models for now: Opus 5.5 and Sonnet 5.5.
This decision supersedes the 2026-09-05 Fable 5.1 and GPT-6 Astra pair.

- The area has no OpenAI support.
- The change removes the GPT-6 Astra button, the OpenAI request path, and the OpenAI key check.
- The change also removes the Fable 5.1 button.
- The server rejects any other `model` value with "Unknown rewrite model." It makes no provider call.
- This rejection includes `gpt-6-astra` and `claude-fable-5-1`.
- Availability depends only on `AnthropicApiKey`.
- Failure messages use the Anthropic billing and key recovery links.
- Saved exchanges keep their recorded model identifiers.
- Older Fable 5.1 and GPT-6 Astra versions remain restorable. Restoration makes no provider call.

## Advice uses Opus 5.5 (2026-10-06)

The owner moved **get Claude's advice** from Haiku 4.5 to Opus 5.5.
This decision supersedes the earlier Haiku advice model.

- Advice keeps its dialog, editable instruction, default instruction, and saved instruction.
- Advice sends `claude-opus-5-5` through the same Anthropic Messages request as flesh out.
- The request omits `temperature`. Opus 5.5 rejects it with HTTP 400: "`temperature` is deprecated for this model."
- The old Haiku request used temperature 0 and 8,192 output tokens.
- Advice now uses the flesh-out reply contract below, including exact reply text. The old Haiku path trimmed surrounding whitespace.
- Advice keeps its refusal-phrase check. A matching reply fails and leaves the prompt unchanged.
- Advice and flesh out share the two-call limit per server process.
- `/api/config` `claudeAdvice` adds `model` and `label`. The dialog submit button reads **send to Opus 5.5**.
- Saved advice records store `claude-opus-5-5`. Older Haiku records remain restorable.
- CLI batch rewrites through `ClaudeService.RewritePromptAsync` still use Haiku 4.5. They are outside this area.

## In-place edits (2026-10-06)

The owner asked for one-click edits.
A rewrite button only changes the prompt text.
The owner then chooses **Generate** as usual.
This decision supersedes the 2026-09-05 inline history display.

- Flesh out and advice replace the composer text in place.
- They do not open prompt history.
- Before this change, each rewrite opened prompt history with the newest 20 saved exchanges.
- That list included records from earlier months. One click therefore appeared to add many rows.
- Prompt history opens only from the **prompt history** button.
- An open history list refreshes after each rewrite, advice call, or restore.
- **undo Claude edit** appears after each applied flesh out or advice edit.
- Undo uses the saved restoration path. It restores the text from before that edit.
- The undo button disappears after any restore.
- The status line under the prompt tools shows progress, errors, and concurrent edits.
- Progress uses the short model name, for example "Opus 5.5 is expanding the prompt…".
- `/api/config` `promptRewrites[]` adds `label` from the shared manager catalog.
- The page does not re-check replies from this server. The server and page ship together.
- Provider replies keep their strict server-side checks.

## Condensing for prompt limits (2026-10-26)

A red prompt-limit line can condense the prompt with Sonnet 5.5.
[prompt-length-limits.md](prompt-length-limits.md#condensing-for-over-limit-targets-2026-10-26) holds the full contract.

- Condensing uses this area's Messages request, reply checks, and two-call limit.
- Its result never replaces the composer text.
- Only the over-limit targets the user condensed for receive it.
- Each request is saved in this area's history with `purpose = 'condense'`.
- Prompt edits (advice, flesh out, restore) keep an empty `purpose`.
- The history API returns `purpose` for every exchange.
- Prompt history labels these entries **Condensed for prompt limits**.
- Their result reads **Condensed prompt · the prompt box kept the full prompt**.
- Restoring a condensed result is an explicit edit: the composer then sends it to every target.

## Splitting into several images (2026-11-03)

**consider splitting into multiple images** asks Opus 5.5 whether the prompt needs several images.
[prompt-split-prd.md](prompt-split-prd.md) holds the full contract.

- Splitting uses the manager catalog client for its 64,000-token output cap, not this area's Messages request.
- It has its own limit: one split per account and two per server.
- Each request is saved in this area's history with `purpose = 'split'`.
- Prompt history labels these entries **Split into images · Opus 5.5** and shows each part read-only.
- The source prompt stays restorable. The server refuses to restore a split's result.
- The prompt-rewrite environment switch also controls splitting.

## Provider contract

- Use Anthropic Messages for flesh out and advice.
- Send no `thinking` field. Claude 5 models keep their default adaptive thinking.
- Send no `temperature` field. Claude 5.5 models reject it.
- Allow 16,000 output tokens and five minutes per call.
- Admit at most two flesh-out or advice calls per process. Reject excess calls without an in-memory queue.
- Bound buffered provider JSON to 2 MiB.
- Require `stop_reason` `end_turn` and the requested model identity.
- Extract only final text blocks. Exclude thinking blocks from the replacement.
- Retain the full response in the saved exchange, including unsuccessful responses.
- Reject replacement text above 100,000 characters. Never truncate it.
- Never switch models after a failure.

Both identifiers match the shared goal-loop manager catalog.
That catalog live-verified both identifiers on 2026-10-02.
Both models use the Messages contract already implemented by the goal-loop client.

## API and storage

`GET /api/config` adds `promptRewrites[]` with `model`, `label`, `available`, and `availabilityProblem`.
Its `claudeAdvice` object reports `available`, `availabilityProblem`, `model`, and `label`.
Both labels come from the shared manager catalog.
Availability checks the existing provider key settings; it does not prove account access to a model.

`POST /api/prompt/advice` accepts form fields `prompt`, `instruction`, and `user`.
The browser uses URL-encoded forms to preserve exact newlines; multipart forms remain accepted.
An omitted `model` selects custom advice through Opus 5.5.
An exact directed model selects the fixed expansion instruction; client instructions cannot override it.

`model=restore` additionally requires `exchangeId` and `side=original|result`.
The server resolves that exact record within the current user's history.
A failed exchange has no restorable result.
Restoration needs no provider key and makes no provider call.

Successful responses contain `replacement`, `model`, `originalPrompt`, and `exchangeId`.
Provider failures return HTTP 502 with the saved exchange identifier.

`GET /api/prompt/advice/history` retains `user` and `limit`.
Optional `beforeTime` and `beforeId` form a complete cursor; both must be supplied together.
Ordering uses descending request time and record ID, including equal timestamps.
The existing `ui_claude_prompt_exchanges` table holds all model choices and restores.
Since 2026-10-26 it also holds condensed prompts, marked by its `purpose` column.
Since 2026-11-03 it also holds split plans, with `purpose = 'split'`.
Startup adds that column to older databases with an empty default.
Its historical name remains unchanged to preserve existing records.
No new server history cache exists.

## Files

- `TextLLMs/DirectedPromptRewrite.cs`: fixed direction, flesh-out and advice models, shared request body, bounded HTTP calls, strict output parsing.
- `TextLLMs/ClaudeService.cs`: system prompt, wire format, and advice refusal phrases.
- `Workflows/UiWorkflow.cs`: availability, model labels, rewrite/advice/restore handling, and paged history API.
- `Implementation/UiCommunity.cs`: exact record lookup and stable history pagination.
- `Ui/wwwroot/prompt-rewrites.js`: in-place rewrite controls, the prompt history panel, restoration, and concurrent-edit protection.
- `Ui/wwwroot/app.js`, `index.html`, `style.css`: composer integration, the shared undo button, and layout.
- `MultiImageClient.Tests/DirectedPromptRewriteTests.cs`: Anthropic-only model set, advice model, model labels, request body without `temperature`, completion contracts, identity, exact text, and durable pagination.
- `tools/test-prompt-rewrites.cjs`: browser regression for in-place edits with history closed, undo identity, history, restoration, failures, and layout.

## Verification

2026-10-06, in-place edits:

- The full solution passed 519 C# tests. The JavaScript suites passed 30 tests.
- The browser regression confirms that flesh out leaves prompt history closed and sends no history request.
- It also checks the undo exchange identity. History opens only from its button.
- The restarted local server labelled both flesh-out models and advice with short names.
- One live Sonnet 5.5 flesh out replaced the prompt in place. Prompt history stayed closed.
- **undo Claude edit** appeared and restored the exact source text.
- One live Opus 5.5 advice call fixed two typos in place. The page sent no history request.
- Opening **prompt history** then showed the three saved exchanges for the test user.

2026-10-06, advice on Opus 5.5:

- A direct Opus 5.5 call with `temperature` 0 returned HTTP 400.
- The full solution passed 518 C# tests. The JavaScript suites passed 30 tests. The browser regression passed.
- The restarted local server reported advice as `claude-opus-5-5` with the label Opus 5.5.
- The advice dialog showed **send to Opus 5.5**.
- One live advice call fixed three typos in 2.6 seconds and changed nothing else.
- The saved record stored `claude-opus-5-5`, `end_turn`, and one text block.
- The call used 224 input and 27 output tokens, about $0.0014.

2026-10-06, Opus 5.5 and Sonnet 5.5:

- The full solution passed 515 C# tests. The JavaScript suites passed 30 tests.
- The browser regression passed with both models. It checks that the page offers exactly these two models.
- The regression's identity step now opens the Settings panel first. The creating-as field moved there on 2026-09-09.
- Desktop and 390-pixel layouts show both labels in full.
- The restarted local server advertised only the two models.
- It rejected `gpt-6-astra` and `claude-fable-5-1` with HTTP 400.
- One live call per model succeeded through `POST /api/prompt/advice`.
- Each reply echoed its exact model identifier and stopped with `end_turn`.
- Each call used 454 input and 588 output tokens. The pair cost about $0.02.

2026-09-05, Fable 5.1 and GPT-6 Astra (superseded):

- The project build passed.
- All 19 directed-rewrite and community tests passed.
- Browser fixtures tested both models, restoration, delayed replies, provider failure, pagination, newline preservation, and identity clearing.
- Desktop and 390-pixel layouts kept the new controls within the viewport.
- Browser verification used simulated provider replies only.

Run the browser regression with `node tools/test-prompt-rewrites.cjs` in an environment that provides Playwright.
Set `NODE_PATH` to a `node_modules` directory that contains `playwright` when the repository has none.

## Unsubmitted prompt highlight (2026-09-05)

Use one subtle amber tint and left edge for changed composer text awaiting image submission.
Apply the same treatment to the exact matching version in visible prompt history.
Typing, advice, rewrites, and restores mark the current text as changed.
Clear the treatment only when an image-generation job accepts that same composer version.
Describe-only jobs and rejected submissions do not clear it.
A delayed acceptance cannot clear a newer edit.
The cue means “not yet submitted for images”; it does not claim that generation succeeded.
Keep the cue within the current page session; do not infer global generation history.
Use a hover title to explain the color without adding another visible label.
