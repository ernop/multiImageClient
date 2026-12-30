# MultiImageClient Android App (`android/`)

Date: 2026-12-30.
Package: `com.fuseki.miic` (launcher label: **MIIC**).

Native Kotlin + Jetpack Compose Android client for **AVE**, **Vibecoders**, and optional custom/local instances (such as `http://multi-image-client.localhost/` at home over `phone-port`), talking directly to the existing HTTP APIs.

## Authentication and Environment Auto-Discovery

- No secret AVE URL paths or credentials are stored in source code.
- Sign in once via either:
  1. **Device sign-in link (recommended):** Open **Administration → Sign in another device** on desktop, copy the 5-minute single-use `enter.html#owner.<token>` link (or any personal login link), and paste it into the app (`POST /api/auth/link`).
  2. **Password / URL:** Defaults to the public Vibecoders entry URL with standard username/password (`POST /api/auth/login`), or blank credentials for open local PC mode.
- After sign-in, the app fetches `/environment.js`, parses `window.MicEnvironment`, and automatically discovers all accessible environments (`AVE` and `Vibecoders`) sharing the root-path `mic_auth` cookie stored in private app preferences (`PersistentCookieJar`).
- Top-bar environment chips switch between **AVE** and **Vibecoders** in one tap while keeping prompt drafts, selected generators, shape, and detail persisted per environment.

## Implemented Surfaces

- **Compose:**
  - Stage-1 mode bar: **Direct**, **Rewrite** (text rewrite + visual draft test loop with round thumbnails, Cancel, Use in composer, Render now), **Split** (multi-page story split with editable per-page prompts and Render all), and **Describe**.
  - Direct field-scoped prompt controls directly beneath the prompt (`Copy`, `Paste`, `{a|b}`, `Clear`, and bounded `Undo ...` restore), live `{a|b|c}` pipe fanout expansion & preview (confirming above 16 variants, failing closed above 1,000), `@Character` tag insertion/auto-expansion with reference photo attachment, and per-model prompt-length limit warnings.
  - Image attachments from Android photo picker, archived Previous Inputs (`/api/input-images`), viewer **Use as input**, and Android Share-sheet intake (`ACTION_SEND` / `ACTION_SEND_MULTIPLE` for images and text).
  - Generator picker with standard groups (`only SOTA`, `All`, etc.) and non-truncated wrapped model labels, Shape (`auto` / named / custom `W:H`), Detail (`1K`..`8K`), per-model count, inline aspect-conflict recovery (`Switch to match input image`), and sticky bottom Generate bar.
- **Feed, Archive, and Favorites:**
  - Live short-polling feed (`/api/events/poll`, paused automatically when backgrounded, transparent `clientInstanceId` adoption on AVE idle-sleep wakeups).
  - Creator filter chips, **Favorites** grid (`/api/favorites`), expandable lazy-loaded **Archive** days (`/api/archive/days/{day}`), 6-line clamped prompts with `show full prompt`, live streaming partials, and favorite/set-active/delete controls.
- **Native Fullscreen Viewer (`FullscreenViewer`):**
  - Edge-to-edge solid `#000000` `HorizontalPager` with pinch zoom (`1x..6x`), double-tap zoom, pan, tap-to-hide top-right frosted controls (`details` / `×`), thumbnail-first preview decode, and neighbor prefetching.
  - Details sheet with copy/use-in-composer/use-as-input, Favorite toggle, preview-confirmed **Send to Vibecoders** Discord posting, Save to `Pictures/MIIC` (MediaStore), Android Share sheet, and Delete.
- **AI Art Studio (admin-only, when `config.studio.available == true`):**
  - **Unread / All / Loved** filters with pagination (`Load more`), collapsible **New idea or direction** panel, single/comic creation cards with take/page switcher, Love/Meh/Mark seen, inline replies, collapsible schema-v5 provenance accordions (`summary`, `kv`, `items`, `text`, `code`, `round`, `salon`), inline **Regenerate** (`base`, `descriptor`, `comic_all_pages`), and **Feedback & revise**.
- **More:**
  - Environment & custom server list (including one-tap Local PC at home), Characters browser, recent uploaded inputs, opt-in dark mode (light mode default, zero mid-gray UI text), browser shortcuts (Custom Tabs) for **Goal Loops**, **Prompt Archive**, and **Administration**, build info, and sign out.

## Build, Signing, and Deploy

- **One-time signing key (gitignored):** `cd android && ./new-signing-key.sh` creates `android/signing/miic.p12` and `password.txt`. Never commit `android/signing/` or replace an existing key while installed on the phone.
- **Unit tests + signed release APK:** `cd android && ./build.sh` (outputs `android/out/miic-<version>.apk`, verified against `signing/expected-cert.sha256`).
- **Build + ADB install (prefers USB over wireless ADB):** `cd android && ./install.sh` (or `./install.sh --no-build`).
- **CI behavior:** `.github/workflows/ci.yml` treats `android/`-only and `*.md`-only pushes as non-server changes so Android updates do not trigger AVE/Vibecoders backend redeploys.
