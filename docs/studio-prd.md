# Private Admin-Only Overseer AI Art Studio

Date: 2026-12-10 (updated 2026-12-24)

## Goal

Provide an owner-only (`ernie`) mobile-friendly subpage (`studio.html`) inside MultiImageClient (shared across local, AVE, and Vibecoders) where Overseer's periodic **AI Art Studio** publishes single images (with optional descriptor edits) and multi-page comics, displays canonical `llm-kit` writer/reviser/image-tool provenance and generalized source badges, lets Ernest regenerate any image creation inline with a chosen image model and optional prompt edit, and lets him submit new seed ideas, ratings, and replies on the go without notifications.

## Requirements Discipline

Follow the SpaceX 5-step requirements system in `../AGENTS.md` (`## Requirements System (SpaceX 5-Step Algorithm)`): question every rule, cap, default, and prompt directive across both `miic` Studio and Overseer (`~/proj/mybrowser/utilities/overseer/`); attach a named owner or physical/security constraint; delete unvalidated limits instead of preserving or optimizing them.

## Security and Storage Contract

| Requirement | Settled Behavior |
|---|---|
| Admin-only isolation | Accessible only to `ernie` (`UiLoginLinks.OwnerLogin`) on authenticated instances, and locally when `UiAuth` is not enforced. Non-admin users receive HTTP `403` on `/studio.html` and every `/api/admin/studio/*` endpoint, `studio: null` in `/api/config`, and hidden `#studio-link`. |
| Scoped automation bearer token | `Settings.UiStudioSyncToken` authorizes Bearer access strictly on `/api/admin/studio/*` using `CryptographicOperations.FixedTimeEquals`. Invalid Bearer headers fail closed with HTTP `401` (`invalid_studio_token`) without falling through to cookies. Bearer tokens never grant access to HTML pages or any non-studio endpoint. |
| Browser CSRF guard | Cookie-authenticated write endpoints under `/api/admin/studio/*` require `X-Mic-Manage: 1` (failing closed with HTTP `403` `missing_manage_header`). |
| Disk-backed storage (resident memory rule) | Zero image creations, replies, or ideas remain cached in process memory. Storage lives in SQLite (`studio.sqlite3` or `Settings.UiStudioDbPath`, `PRAGMA journal_mode = DELETE`) with schema version `5` (`studio_creations`, `studio_creation_replies`, `studio_ideas`) verified on open, persisting a pipeline-agnostic `details_json` object (`{ teaser, sources, renderJobs, sections }`) and `status` (`published` / `rejected` / `failed`) + `errorMessage` with zero legacy `mode`, `sparks_json`, or `planning_trace_json` columns. On `tpbeta`, AVE and Vibecoders share `/var/lib/multiimageclient-studio/studio.sqlite3` via Linux group `mic-studio` and POSIX default ACLs. |
| Fail-closed validation | Wrong `schema_version`, invalid creation IDs, `limit < 1`, `pageNum < 1`, non-`https://` / non-`/api/jobs/` image URLs, empty required bodies, non-object `details`, unknown aspect ratio shapes (accepts `auto`, canonical named shapes, or any positive integer `W:H`), missing/invalid `detail` on regenerate, and oversized HTTP payloads (`> 16 MiB`) fail closed with structured `{ error, code }` JSON and log diagnostics via `Logger.Log` without echoing secrets or prompt text. |

## HTTP API (`Cache-Control: no-store`)

- `GET /api/admin/studio/creations?filter=unread|all|loved&limit=25&before=...`
- `GET /api/admin/studio/creations/{id}`
- `POST /api/admin/studio/creations` — idempotently upserts an image creation while preserving existing `seen_at_utc` and `rating`.
- `POST /api/admin/studio/creations/{id}/seen` — idempotently marks seen and returns updated `unreadCount`.
- `POST /api/admin/studio/creations/{id}/rating` — sets `""`, `"love"`, or `"meh"`.
- `POST /api/admin/studio/creations/{id}/reply` — appends a text reply on an image creation.
- `POST /api/admin/studio/creations/{id}/regenerate` — starts a connection-independent `UiJobRunner` regeneration (HTTP `202` `{ jobId }`) for a chosen image model, shape, and optional edited prompt, and atomically appends the finished image take to the creation via `UiStudioStore.AppendRegeneratedPage`.
- `GET /api/admin/studio/creations/{id}/regenerate/{jobId}` — polls disk-backed job and creation status (`running` / `succeeded` / `failed`).
- `GET /api/admin/studio/ideas` / `POST /api/admin/studio/ideas` — lists or queues a new owner idea/feedback entry (`status = 'queued' | 'consumed'`).
- `GET /api/admin/studio/feedback?unconsumed=1&limit=25` / `POST /api/admin/studio/feedback/ack` — Overseer polling and atomic acknowledgment after publishing an image creation.

## Pipeline-Agnostic Storage (Schema v5) & Open Ratios — 2026-12-16

- Migrated all existing creations cleanly to schema v5 (`details_json`: `{ teaser, sources, renderJobs, sections }`), normalized historical `author_model` slugs, dropped `mode`, `sparks_json`, and `planning_trace_json`, and deleted all legacy UI shims (`LEGACY_LLM_LABELS`, `sparks`, `sampledFamilies`, 18-group context renderer, truncated-trace workarounds).
- `UiShapeMapping` and `PromptSplit` accept open positive-integer `W:H` aspect ratios (e.g., `4:1`, `4:5`, `21:9`, `1:8`) alongside named shapes and `auto`, mapping any ratio to each generator's closest supported aspect/resolution. Removed `PromptSplit.MaxImages = 8`, `UiStudioStore` page/limit/cost caps, and hidden `PromptSplit` shape/layout/daytime-lighting mandates.
- Every creation card and `MultiImageViewer` sidebar renders `creation.details.sections` generically as collapsed-by-default accordions (supporting `kv`, `text`, `code`, and `items` blocks with clickable URLs and inline thumbnails), clickable source tags, exact per-page render job provenance, inline Regenerate (with free `W:H` aspect input and explicit `detail` selector), and feed `"Load more"` pagination.

## Image Viewer and Mobile Layout — 2026-12-14 (updated 2026-12-17)

- Studio uses the shared `MultiImageViewer` (`viewer.js`, `viewer.css`) instead of a separate lightbox, matching the main composer viewer's fullscreen and navigation behavior.
- The `N / M` location counter (`.miv-place`) lives inside the `.miv-status` details header and the preload runway HUD (`.miv-hud`) sits at the `.miv-overlay` viewport lower-right corner outside `.miv-window` (matching `#image-viewer-position` and `#image-viewer-preload`), leaving `.miv-stage` completely unobstructed in desktop, fullscreen, and mobile views.
- Walking order spans every rendered page of every visible image creation in feed order (`groupId = creation.id`), supporting swipe stepping, keyboard arrows, `Ctrl+Left/Right` and `Ctrl+Wheel` creation jumps, `PageUp`/`PageDown`, `Ctrl+PageUp`/`Ctrl+PageDown` halfway jumps, `Home`/`End`, wheel stepping, mouse side buttons, `f` fullscreen, `?` shortcut help, phone Back-button exit, and atomic preview-first preloading.
- On portrait and landscape phones (`PhoneLayoutQuery`), tapping any Studio image opens directly into edge-to-edge `#000` `.mobile-fullscreen` with safe-area padding, subtle top-right frosted `details` and `×` controls that hide on stage tap, sticky `fullscreen`/`close ×` controls in details mode, deduplicated creation/page titles, live Love/Meh/Mark seen actions, and inline retry/details recovery on load failure.
- On phones, Studio's `<header>` uses a single 46 px horizontally scrolling row matching the composer header.
- To keep the initial page short and artwork-first, the top **New idea or direction** panel (`#studio-idea-panel`) starts collapsed (showing a summary badge with the queued count), every creation's **Prompt & reasoning** drawer (including rejected/failed creations, whose compact rejection reason box stays bounded to `8em`) starts closed, and every nested `<details class="studio-trace-section">` inside **Prompt & reasoning** starts collapsed until expanded (while a comic card's **Page prompt** button opens only `Final image prompts` and the active page).

## Sidebar Provenance, Critique Presentation & Feedback Design (Owner: Ernest, 2026-12-24)

*Status: settled product-design requirements from Ernest's 2026-12-24 review; implementation pending across `studio.js`, `studio.html`, `StudioFeedbackRunner.cs`, and Overseer's [`STUDIO_DESIGN.md`](../../mybrowser/utilities/overseer/STUDIO_DESIGN.md).*

1. **Trim ultra-dense Idea Cloud dumps without losing original inputs:**
   - Measured baseline (2026-12-24): `Sampled Idea Cloud & Inputs` dumped full raw text verbatim (`white-space: pre-wrap`, median 7.2K chars, max 5.64M chars; median 3 of 10 items actually used) and wrapped multi-thousand-character transcripts inside a single `<a>` hyperlink when a URL existed.
   - Separate **Used inspirations** (with each source's role and where it contributed) from a collapsed **Other sampled items (not used)** drawer.
   - Render each item as a compact 2-line preview with character count and explicit `Expand` toggle, and move external links to a small `Open source` pill rather than linking the entire body text.
2. **Surface the actual creative story, basic prompts, and model roles:**
   - Add a compact top summary showing: declared creative goal/intent (with an optional blind-view hide toggle so Ernest can interpret the art unprimed first), used inspirations with roles, explicit model roles (concept/composition author, draft generator, blind reviewers, final generator, Descriptor editor), and whether blind viewers understood the piece.
   - Include a collapsed **Pipeline instructions used** reference block so the basic ideation and reviewer prompts are inspectable inside Studio without leaving for Overseer's `/studio-config`.
3. **Explain WHY every revision happened (not just raw text diffs):**
   - Present each critique round in `Draft & Critique Debate` as a structured card: draft image thumbnail, **fresh stateless naive viewer takeaways**, **what was wrong with the prior image**, **what the edit was trying to change it TO** (`revision_hypothesis`), and whether that revision was rendered/used.
   - Keep raw prompt diffs collapsed behind a click. Never display an unrendered/discarded revision diff as if it produced the final image — stamp any unused rewrite explicitly as unrendered/not used (or eliminate final-round unrendered diffs in Overseer).
   - Label every naive viewer entry explicitly as a fresh stateless viewer call so repeated model names across rounds never look like a continued reviewer conversation.
4. **Descriptor ("with explanation") variant prominence:**
   - Ernest strongly values the Descriptor Take 2 variant (native-medium emblazoned text makes conceptual/satirical artwork more useful and interesting). Keep it prominent and surface its blind-check verdict alongside Take 1 when evaluated.
5. **Remove pointless texture/color praise from on-demand `Feedback & revise` (`StudioFeedbackRunner.cs`):**
   - Replace mandatory `what_was_awesome` and `what_was_beautiful` fields with goal-directed comprehension checks (perceived topic/thesis, speaker/irony, satirical target/sympathy, driving cues, ambiguities) plus an actionable `preserve` list of visual elements that revisions must keep intact. Keep blind `images_only` calls strictly stateless and generically prepped for maximum diagnostic usefulness.

## Files

- `ImageGenerationClasses/Settings.cs` (`UiStudioDbPath`, `UiStudioSyncToken`)
- `MultiImageClient/Implementation/UiStudioStore.cs`
- `MultiImageClient/Workflows/UiWorkflow.Studio.cs`, `UiWorkflow.cs`
- `MultiImageClient/Ui/wwwroot/studio.html`, `studio.js`, `viewer.js`, `viewer.css`, `index.html`, `app.js`, `environment-storage.js`
- `MultiImageClient.Tests/UiStudioTests.cs`
- `tools/test-studio-viewer-browser.cjs`
