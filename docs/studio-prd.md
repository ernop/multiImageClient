# Private Admin-Only Overseer Creative Studio

Date: 2026-12-10

## Goal

Provide an owner-only (`ernie`) mobile-friendly subpage (`studio.html`) inside MultiImageClient (shared across local, AVE, and Vibecoders) where Overseer's periodic Creative Studio publishes surprising single images and change-driven multi-page comics, and where Ernest submits new seed ideas, ratings, and replies on the go without notifications.

## Security and Storage Contract

| Requirement | Settled Behavior |
|---|---|
| Admin-only isolation | Accessible only to `ernie` (`UiLoginLinks.OwnerLogin`) on authenticated instances, and locally when `UiAuth` is not enforced. Non-admin users receive HTTP `403` on `/studio.html` and every `/api/admin/studio/*` endpoint, `studio: null` in `/api/config`, and hidden `#studio-link`. |
| Scoped automation bearer token | `Settings.UiStudioSyncToken` authorizes Bearer access strictly on `/api/admin/studio/*` using `CryptographicOperations.FixedTimeEquals`. Invalid Bearer headers fail closed with HTTP `401` (`invalid_studio_token`) without falling through to cookies. Bearer tokens never grant access to HTML pages or any non-studio endpoint. |
| Browser CSRF guard | Cookie-authenticated write endpoints under `/api/admin/studio/*` require `X-Mic-Manage: 1` (failing closed with HTTP `403` `missing_manage_header`). |
| Disk-backed storage (resident memory rule) | Zero drops, replies, or ideas remain cached in process memory. Storage lives in SQLite (`studio.sqlite3` or `Settings.UiStudioDbPath`, `PRAGMA journal_mode = DELETE`) with schema version `3` verified/migrated on open, persisting optional `planningTrace` JSON (`<= 512k` chars) and `status` (`published` / `rejected` / `failed`) + `errorMessage` so rejected/failed attempts remain inspectable alongside prompts. On `tpbeta`, AVE and Vibecoders share `/var/lib/multiimageclient-studio/studio.sqlite3` via Linux group `mic-studio` and POSIX default ACLs. |
| Fail-closed validation | Wrong `schema_version`, invalid drop IDs, out-of-range limits (`> 50`) or page counts (`1..12`), non-`https://` / non-`/api/jobs/` image URLs, empty bodies, invalid `planningTrace`, and oversized payloads (`> 1 MiB`) fail closed with structured `{ error, code }` JSON and log diagnostics via `Logger.Log` without echoing secrets or prompt text. |

## HTTP API (`Cache-Control: no-store`)

- `GET /api/admin/studio/drops?filter=unread|all|loved&limit=25&before=...`
- `GET /api/admin/studio/drops/{id}`
- `POST /api/admin/studio/drops` — idempotently upserts a drop while preserving existing `seen_at_utc` and `rating`.
- `POST /api/admin/studio/drops/{id}/seen` — idempotently marks seen and returns updated `unreadCount`.
- `POST /api/admin/studio/drops/{id}/rating` — sets `""`, `"love"`, or `"meh"`.
- `POST /api/admin/studio/drops/{id}/reply` — appends a text reply on a drop.
- `GET /api/admin/studio/ideas` / `POST /api/admin/studio/ideas` — lists or queues a new owner idea/feedback entry (`status = 'queued' | 'consumed'`).
- `GET /api/admin/studio/feedback?unconsumed=1&limit=25` / `POST /api/admin/studio/feedback/ack` — Overseer polling and atomic acknowledgment after publishing a drop.

## Image Viewer and Mobile Layout — 2026-12-14

- Studio uses the shared `MultiImageViewer` (`viewer.js`, `viewer.css`) instead of a separate lightbox, matching the main composer viewer's fullscreen and navigation behavior.
- Walking order spans every rendered page of every visible drop in feed order (`groupId = drop.id`), supporting swipe stepping, keyboard arrows, `Ctrl+Left/Right` and `Ctrl+Wheel` drop jumps, `PageUp`/`PageDown`, `Ctrl+PageUp`/`Ctrl+PageDown` halfway jumps, `Home`/`End`, wheel stepping, mouse side buttons, `f` fullscreen, `?` shortcut help, phone Back-button exit, and atomic preview-first preloading.
- On portrait and landscape phones (`PhoneLayoutQuery`), tapping any Studio image opens directly into edge-to-edge `#000` `.mobile-fullscreen` with safe-area padding, subtle top-right frosted `details` and `×` controls that hide on stage tap, sticky `fullscreen`/`close ×` controls in details mode, deduplicated drop/page titles, live Love/Meh/Mark seen actions, and inline retry/details recovery on load failure.
- On phones, Studio's `<header>` uses a single 46 px horizontally scrolling row matching the composer header.
- To keep the initial page short and artwork-first, the top **New idea or direction** panel (`#studio-idea-panel`) starts collapsed (showing a summary badge with the queued count), every drop's **Prompt & reasoning** drawer (including rejected/failed drops, whose compact rejection reason box stays bounded to `8em`) starts closed, and every nested `<details class="studio-trace-section">` inside **Prompt & reasoning** starts collapsed until expanded (while a comic card's **Page prompt** button opens only `Final image prompts` and the active page).

## Files

- `ImageGenerationClasses/Settings.cs` (`UiStudioDbPath`, `UiStudioSyncToken`)
- `MultiImageClient/Implementation/UiStudioStore.cs`
- `MultiImageClient/Workflows/UiWorkflow.Studio.cs`, `UiWorkflow.cs`
- `MultiImageClient/Ui/wwwroot/studio.html`, `studio.js`, `viewer.js`, `viewer.css`, `index.html`, `app.js`, `environment-storage.js`
- `MultiImageClient.Tests/UiStudioTests.cs`
- `tools/test-studio-viewer-browser.cjs`
