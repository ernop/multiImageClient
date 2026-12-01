# UI describe endpoints

Reviewed 2026-09-03; updated 2026-11-19 (see [docs/model-catalog-2026-11.md](model-catalog-2026-11.md)). These are the `--ui` image→text targets plus layout-map.

The composer heading no longer carries an extra “image → text…” note. The
chips and their catalog `detail` strings remain the instruction.

## Current wired models

| UI key | Model / endpoint | Why this ID |
|---|---|---|
| `describe-ideogram` | Ideogram `POST /describe`, `describe_model_version=V_3` | Official caption API. Default was already V_3; we now send it. `POST /v1/ideogram-v4/describe` returns structured *generation* prompts, not this caption path. |
| `describe-openai` | `gpt-6.2-sol` | Upgraded 2026-11-19 from `gpt-5.6-sol`. Everyday frontier vision model on Responses API (`reasoning.effort=low`, no `temperature`). |
| `describe-openai-astra` | `gpt-6.2-astra` | Added 2026-11-19. OpenAI flagship reasoning vision model (`reasoning.effort=low`). |
| `describe-claude` | `claude-sonnet-5-5` | Upgraded 2026-11-19 from `claude-sonnet-5`. Sends `thinking: { type: "between_tools" }` (Sonnet 5.5 rejects `disabled` with HTTP 400). |
| `describe-gemini` | `gemini-3.8-flash` | Since 2026-10-30 (owner choice). Google deprecated `gemini-3.5-flash` and sends its requests to `gemini-3.6-flash`. 3.8 Flash is the newest Flash at the same price. See `docs/nano-banana-2-1-and-gemini-3-8-flash.md`. |
| `describe-gemini-neon` | `gemini-4-neon` | Added 2026-11-19. Flagship Gemini 4 vision model (`thinkingLevel=low`, `maxOutputTokens=64000`, no `temperature`). |
| `describe-gemini-carbon` | `gemini-4-carbon` | Added 2026-11-19. Balanced Gemini 4 vision model (`thinkingLevel=low`, `maxOutputTokens=32768`, no `temperature`). |
| `describe-gemini-hydrogen` | `gemini-4-hydrogen` | Added 2026-11-19. Fast lower-cost Gemini 4 vision model (`thinkingLevel=low`, `maxOutputTokens=64000`, no `temperature`). |
| `describe-gemini-argon` | `gemini-4-argon` | Added 2026-10-29 (owner request). Gemini 4 Argon reasoning model (`maxOutputTokens=32768`). See `docs/gemini-4-argon-support.md`. |
| `describe-grok` | `grok-4.7` | Upgraded 2026-11-19 from `grok-4.6`. xAI flagship (`reasoning.effort=low`, `store=false`). |
| `layout-map` | `gemini-3.8-flash` | Same Gemini call as describe. Layout-map asks for JSON boxes in the prompt. That is not Google’s old image-segmentation API. |

Request-shape notes that are part of the upgrade, not optional polish:

- OpenAI GPT-5.x: `reasoning.effort=low` so the 1200-token cap is not spent on thinking.
- Claude 5: omit `temperature` (non-default sampling is HTTP 400). Send `thinking: {type: disabled}` so adaptive thinking cannot empty the JSON reply.
- Gemini 3.x: `thinkingConfig.thinkingLevel=low`. Do not send `thinkingBudget` (HTTP 400). Skip `thought: true` parts when reading the reply. Send no `temperature`; 3.6 and later ignore it (2026-10-30).
- Gemini 4 Argon: `thinkingLevel=low` and no `temperature`. Send `maxOutputTokens` 32,768, because thinking counts against it. Wait up to 20 minutes.
- Grok 4.6: `reasoning.effort=low` for the same output-cap reason. Default reasoning on this model is high.

## In-family alternatives not wired

- **OpenAI:** `gpt-5.6-terra` / `gpt-5.6-luna` are cheaper. GPT-5.5 scored ~83.2% MMMU-Pro vs Sol ~83.0% in the same aggregator tables. Official “start here” remains Sol.
- **Anthropic:** Opus 5 is larger and more expensive. Fable 5.1 is a different product class. This chooser stays on Sonnet.
- **Google:** `gemini-3.1-pro-preview` if a Pro-class ID is required. `gemini-3.6-flash` / `gemini-3.8-flash` exist; 3.8 had public regression reports on 2026-09-03 and is not the documented GA “most intelligent Flash”. Do not guess a Flash ID from forum threads.
- **xAI:** none newer than Grok 4.6 as of this review.
- **Ideogram:** keep `/describe` V_3. Do not silently switch to v4 describe.

## Outside the current provider set

These score well on public vision boards. They are **not** drop-in chips.

- **Qwen3.8 Max / Qwen3-VL** — strong MMBench / competitive MMMU-Pro. No DashScope key in this app. Local Qwen describers were removed from `--ui` because no local server exists here.
- **ByteDance Seed 2.1** — high MMMU-Pro. Image generation is in `docs/provider-onboarding.md`; there is no describe target.
- **Kimi K3** — appears on MMMU-Pro. No key, no billing URL, no `ProviderActionHints` row.

Do not add a remote describe target without researched billing/key URLs in `ProviderActionHints` and the rest of the onboarding checklist.

Public MMMU-Pro / MMBench tables are aggregator scores. They are not a live, identity-preserving eval of this app’s JSON caption contract. Treat them as ranking evidence, not as a substitute for a failed provider call.

## Cost ceilings

`DescribeCostEstimate` is still an estimate, not a bill. After the 2026-09-03 model bump: OpenAI $0.04, Claude/Gemini/Grok/layout-map $0.03, Ideogram the published $0.01.

## Describe comparison sheet (2026-09-10)

Completed jobs with describe or layout results expose **describe sheet** beside their job controls.
The control opens one PNG in a new browser tab.
Use the browser's image-save control to retain it.
The export also works for existing archived jobs.
It makes no provider calls.

| Requirement | Behavior |
|---|---|
| Input text | Show the complete recorded job prompt once at the top. This includes a recorded default instruction. |
| Input images | Show every recorded attachment, in input order, without cropping. |
| Correlation | Group each input with its own descriptions and layout map. Validate every returned input index. |
| Endpoint names | Use recorded model labels, preserving historical model identity. |
| Descriptions | Show complete returned descriptions with separate model-comment labels. Preserve paragraphs and punctuation. |
| Extra instructions | Show recorded endpoint-specific input text beside that endpoint. |
| Ideogram | State that its fixed instruction does not receive input text. |
| Layout output | Place the complete rendered map beside its input. Include its existing numbered legend and summary. |
| Readability | Use dark text, blue labels, white space, and two or three reading columns when needed. |
| Long output | Grow the canvas without shortening text or shrinking body text below 26 pixels. |
| Failed endpoints | Include the recorded failure, clearly labeled in red. |
| Missing results | Reject incomplete, ambiguous, or unmatched records. Never select another job or substitute previews. |
| Mixed jobs | Include all describe and layout results. Generated images retain their existing separate contact sheet. |
| Hidden media | Refuse the sheet when its job contains hidden images or the whole job is hidden. |

The layout image already contains its returned region labels and summary.
The sheet uses that exact saved image, including for older jobs without a saved raw layout reply.
Raw JSON syntax and fixed response-format instructions do not appear on the sheet.
The existing sent/returned controls retain the recorded describe exchanges.

### API and resource limits

`GET /api/jobs/{id}/describe-sheet` returns `image/png` with an inline filename and `Cache-Control: no-store`.
The route uses the existing authentication gate.
It returns 404 for hidden or unknown jobs, 409 for running jobs, and 422 for incomplete records or oversized sheets.
It returns 503 when image finalization is busy.

Rendering shares the existing finalization limit and does not queue excess requests.
The canvas is limited to 32 megapixels.
Rendering decodes one source at a time at its display size.
Hosted layout retrieval uses the recorded object identity and verifies its checksum.
Temporary source files are deleted after rendering.
The response streams from a temporary file, which is deleted when the response stream closes.
No new resident image cache, durable size variant, or hosted sheet object exists.

### Files and verification

- `MultiImageClient/Implementation/UiDescribeSheet.cs`: exact result reader and PNG layout.
- `MultiImageClient/Implementation/UiJobs.cs`: bounded rendering and hosted-map retrieval.
- `MultiImageClient/Workflows/UiWorkflow.cs`: export route and visibility checks.
- `MultiImageClient/Ui/wwwroot/app.js`, `style.css`, `index.html`: live and archive export control.
- `MultiImageClient.Tests/DescribeSheetTests.cs`: identity, complete output, failures, multiple inputs, and rendering limits.

Verification on 2026-09-10: all 388 application tests passed.
The four export regressions also passed after the final image-alignment adjustment.
Browser verification opened a 2400×2518 PNG from an archived job's **describe sheet** control.
Visual inspection covered complete text, model comments, and a labeled layout-map fixture.
The fixture's layout labels were synthetic; verification made no provider calls.

## Describe → Visualize pipeline and lineage (2026-12-01)

Stage 1 includes a `Describe` tab beside `Direct`, `Rewrite`, and `Split multi-page`.
This pipeline runs one image through selected `describe-*` endpoints, shows editable descriptions, and visualizes each description text-only.

### Workflow and rules

- **Step 1 (input image and instruction):** Users attach one image, pick one or more `describe-*` endpoints, and edit the describe instruction.
- **Instruction visibility:** The default instruction loads from server configuration beside three built-in presets, personal presets, and the expandable JSON reply contract (`UiJobRunner.DescribeJsonReplyContract`).
- **Fixed captioners:** `describe-ideogram` displays a notice because its server endpoint does not accept instruction text.
- **Step 2 (review and edit):** Descriptions stream into the `#stage1-results` card without disturbing active textarea focus.
- **Per-entry editing:** Each ready description supports inclusion toggles, inline edits with an `edited` badge, exact `reset`, `use in prompt`, and single-entry `visualize`.
- **Auto-visualize:** Checking `auto-render` submits each completed description automatically after the describe job finishes.
- **Step 3 (text-only visualization):** Each visualization posts separately to `POST /api/jobs` with zero attached images so image generators render from description text rather than running image edits.
- **Existing jobs:** Completed describe cards in the feed expose a `visualize descriptions` button beside `describe sheet` (`GET /api/jobs/{id}/describe-results`) and a `use as prompt` button on each `.describe-result`.

### Verified lineage and comparison layout

- **Server verification (`UiDescribeViz`):** `POST /api/jobs` validates `describeJobId`, `describeGenerator`, `describeInputIndex`, optional `describeLayoutMode` (`""`, `"gemini-layout"`, or `"custom-sketch"`), and comparison group slots against recorded describe job events, rejecting non-sketch endpoints with HTTP 400 `sketch_unsupported` when a layout map or custom sketch is attached, stripping trailing `Composition sketch legend:` suffixes before computing `edited`, and rejecting failed describers or missing entries.
- **Per-mode visualizer swap and bulk scope:** Switching into Stage-1 **Describe** hides the bottom `#describe-section`, stashes `#gens-row` from Direct/Rewrite/Split mode, and swaps `#gens-row` to the user's saved Describe visualizers (default `gpt26-flare`, persisted in `personal-config.js` Version 12 as `promptTools.describeVisualizers`); leaving Describe restores the prior image-maker selection. Top `#gen-controls` bulk buttons (`Enable all`, `Disable all`, `Toggle all`, `Enable image-capable`, `Disable text-only`) operate strictly on `#gens-row` and never toggle `#describe-row` or Stage-1 describers.
- **Gemini 3.8 layout map and custom sketch editor:** Checking **also use layout map (Gemini 3.8 Flash)** (`promptTools.describeUseLayoutMap`, default `false`) includes `layout-map` alongside the selected describers, exposes a clean borderless/text-free 8-color spatial sketch (`UiLayoutMapRenderer.RenderCleanSketchMap`, `GET /api/jobs/{id}/layout-map-sketch/{inputIndex}`), and lets users edit that map or draw one before running (**Sketch layout** / **Edit in sketch editor**) through `sketch-composer.js` without modifying composer attachments or prompt text. Non-sketch visualizers show an inline warning with a one-tap **Deselect non-sketch endpoints** button.
- **Comparison grouping:** Visualizing 2+ descriptions together assigns one `describeGroupId`.
- **UI presentation:** `.describe-viz-group` aligns descriptions side by side when one image generator is used, shows the source thumbnail, displays `+ Gemini 3.8 layout map` or `+ custom sketch map` badges when active, and links full-text and no-text whole-run contact sheets (**contact sheet (full text)** / **contact sheet (no text)** via `GET /api/describe-viz-groups/{groupId}/contact-sheet?text=full|none`). Grouped sub-jobs with 1 output image skip redundant per-card `grid` sheets (`UiJobRunner.ShouldBuildPerJobContactSheet`); grouped sub-jobs with 2+ images label theirs **card sheet**. Standalone cards and groups include **re-describe** (`window.restoreDescribeSetupFromJob`) to restore the original image, describers, visualizers, output options, instruction, and layout toggle.
- **Viewer and public shares:** `#image-viewer` opens visualized outputs full-frame by default; upper-right `#image-viewer-describe-viz` displays a clickable thumbnail of the original source image (`press c to compare`), `Converted by <Describer>`, `Visualized by <Visualizer>`, optional layout sketch preview, and `Converted text (<Describer>):`. Pressing `c` (or clicking the thumbnail) compares `original image` side by side against `visualized output`, and closing or navigating clears all viewer chrome atomically. `UiPublicShares` preserves `LayoutMode` and renders the three-step process summary.
- **Persistence and personal config:** `UiHistoryIndexCache` SchemaVersion `4` stores `describe_viz_group_id`, and `personal-config.js` Version `12` persists `describeInstruction`, `describePresets`, `describeModels`, `describeVisualizers` (default `["gpt26-flare"]`), and `describeUseLayoutMap` (default `false`).
