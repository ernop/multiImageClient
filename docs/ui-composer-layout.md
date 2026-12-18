# UI composer top-row layout

Settled 2026-09-03.

## Requirement

The image/prompt row must not leave unused vertical space beside the paste zone.
The two paste-zone actions must share one row.

## Behavior

- `#compose-top` stretches the image column and the prompt column to the same height.
- `#prompt` grows to fill the right column above `#prompt-tools`.
- McPhee wraps `#prompt` in `.mcphee-host`. That host grows with the textarea so spelling marks stay aligned.
- The empty paste zone keeps a 180 px floor so the drop target stays usable.
- **load a previous image** and **sketch a composition** sit side by side under the paste zone.
- Prompt-scoped actions stay immediately under the prompt. They do not move into a distant toolbar.
- Do not copy `#prompt` height onto `#paste-zone` in JavaScript. That equal-height sync left the action row unused and looped with CSS stretch.

## Rationale

The prompt field had a fixed 180 px height while the left column was taller.
The two action buttons each took a full row. That wasted vertical space in the typing field.
Stretching the row and sharing the button line gives that space to the prompt.

## Prompt drafts — 2026-09-12

Save composer text and new-loop goal text synchronously on each input event.
Keep one current draft per field in browser session storage.
Separate drafts by tab, page directory, environment, and authenticated account.
Restore exact text and selection after reload, before editor initialization.
Shared text entry expands restored fields and reveals the saved caret when focused (2026-09-20).
Restore focus only when another control has not received focus.
Never replace text already restored by the browser or edited during startup.

Save programmatic prompt changes from history, inspiration, sketches, viewer activation, and rewrites through the same input events.
Save again when the page leaves or becomes hidden.
Manual clearing removes the saved text.
Successful goal submission clears only the exact submitted text; newer edits remain.
Show a nearby message when browser storage cannot save or restore the draft.

Server restarts do not require a browser reload solely because the build changed.
Existing authentication reloads remain; restoring drafts makes these reloads preserve typed text.
This change saves text, not attachment bytes or generator selections.
Existing open pages need the new script before they can save drafts.

Implementation: `text-drafts.js`, `index.html`, `app.js`, `goal.html`, and `goal.js`.
Browser coverage: `tools/test-text-drafts-browser.cjs`.


## Shared text entry — 2026-09-20

Application code owns textarea growth and caret visibility.
McPhee continues to own spelling marks and corrections.
Typing must never leave the caret below the visible page or enclosing panel.

| Requirement | Behavior |
|---|---|
| Immediate growth | Measure wrapped text synchronously on input, including Enter, paste, and composition input. |
| Room to continue | Reserve two blank lines below the text. Remove textarea height caps and internal vertical scrolling. |
| Visible typing | Scroll enclosing panels, then the page, to keep the active line clear of their edges. |
| Visible viewport | Account for the browser's visual viewport, the site's sticky header, and marked sticky bottom bars (2026-10-08). |
| Stable editing | Preserve native text, selection, undo, manual enlargement, and the composer's stretched row. |
| Clearing | Restore the field's original height when its text becomes empty. |
| Replacement | Replacing the whole text, such as an AI rewrite, fits the field to the new text. A dragged height stays (2026-11-03). |
| Shared coverage | Apply automatically to editable textareas, including dynamically inserted and initially hidden fields. |
| Read-only output | Leave read-only textareas unchanged. |
| Layout changes | Recalculate after field resizing, viewport changes, and font loading. These passes never scroll to the caret (2026-10-08). |
| Pointer placement | A click or tap places the caret where the user is looking. Never scroll to a caret that a pointer placed (2026-11-02). |

`Ui/wwwroot/text-entry.js` implements this behavior once.
It measures text separately from the live field to avoid flex sizing feedback and spelling-overlay disruption.
It releases observations and field references when an editor leaves the document.
It does not copy prompt height onto the paste zone.

The composer and goal pages load the module after draft restoration.
Coverage includes image prompts, new goals, fork editors, video prompts, rewrite instructions, and provider configuration text.
Other editable multiline fields on those pages receive the same behavior.
The Workflow Lab links the same source through its project file.
The experimental Django text-input page loads the same file through its prefixed static directory.
There are no separate sizing implementations or copied library files.

Load the shared script after page markup on future pages with editable multiline fields.
Replace a whole text through `MultiImageTextEntry.replace(field, text)`, which also dispatches the bubbling `input` event (2026-11-03).
After a smaller programmatic edit in an already visible field, dispatch a bubbling `input` event.
Use `data-text-entry="fixed"` only for a deliberately fixed editor with its own caret visibility contract.
Future prompt editors must use the shared module; the binding rule appears in `AGENTS.md`.

Browser regression: `tools/test-text-entry-browser.cjs` exercises Chromium and Firefox without submitting generation requests.
It checks Enter, wrapping, spare lines, page/panel scrolling, undo, draft restoration, resizing, spelling, and dynamic/hidden fields.
Since 2026-10-08 it also checks that typing stays above the sticky phone Generate row at 390×640.
Since 2026-11-02 it also checks that clicks and taps leave the page still.
Since 2026-11-03 it also checks that a shorter AI rewrite fits the field to its text.

Validation passed in Firefox and Chromium on 2026-09-20.
Checks include synchronous input growth, actual video/rewrite dialogs, and the existing draft restoration suite.
The local UI restarted successfully. The Workflow Lab build and its shared asset paths also passed verification.
Django verification covered Python syntax and the static source path; its server was not started.

## Pointer caret placement — 2026-11-02

Owner report: clicking the lower part of a prompt taller than the screen made the page jump up.
The text the owner wanted to see and edit then left its place on the screen.

Requirement: a click or tap never scrolls the page or an enclosing panel.
The caret lands where the pointer placed it, and the page stays still.

| Event | Behavior |
|---|---|
| Pointer pressed in a field | No reveal while it stays pressed, including the focus and drag selection it causes. |
| Pointer released | Record the field's selection. No reveal while the selection stays the same. |
| Touch tap | Record the selection again on `click`, because the tap moves the caret after the pointer is released. |
| Typing or composition input | Clear the record. Reveal the caret as before. |
| Arrow keys or programmatic selection | The selection differs from the record, so reveal the caret as before. |
| Focus leaves the field | Clear the record. Keyboard focus later reveals the caret as before. |

Two causes moved the page:

- Chromium focuses a clicked field before it moves the caret. The focus pass revealed the previous caret, often far above the click. The next pass revealed the clicked caret near the bottom edge. The net move in the regression test was 289 px.
- McPhee's overlay check collapsed the prompt for one layout pass. Firefox then clamped the page's scroll position whenever the view reached past the prompt's bottom edge. McPhee 3.12.2 fixes this; see [mcphee-integration.md](mcphee-integration.md).

Rationale: the reveal exists so typing never runs off the screen.
A pointer already shows the user where the caret is, so a reveal can only move the text being read.
Keeping the two-line reveal margin for clicks would also scroll a click near the bottom edge.

`tools/test-text-entry-browser.cjs` now covers both engines.
It clicks the lower part of a blurred prompt with its caret at the start.
It clicks with the view 250 px past the prompt's bottom edge.
It clicks a focused prompt 10 px above the bottom of the view.
It taps a phone-sized touch view.
Each case requires an unchanged page position and the caret on the clicked line.
Arrow-key movement after the clicks must still reveal the caret.
With the previous `text-entry.js`, Chromium failed the first case.
With McPhee 3.12.0, Firefox failed the second case by 250 px.
A matrix of 12 clicks also passed: both engines, an old caret at either end, and the view inside or past the bottom edge.
None moved the page, every caret landed on the clicked character, and no console warning appeared.

Implementation: `text-entry.js`, McPhee 3.12.2, and asset versions in `index.html`, `goal.html`, the Workflow Lab page, and the Django text-input template.

## Replacing the prompt — 2026-11-03

Owner request: when an AI rewrite makes the prompt shorter, shrink a prompt box that the longer text had stretched.

Requirement: replacing the whole prompt fits the box to the new text.
Typing and deleting still never shrink the box.

| Action | Behavior |
|---|---|
| AI rewrite, Claude advice, restored version, **undo Claude edit** | Fit the box to the new text. |
| **set as active prompt** in the viewer, set active on a job card, a reused shared prompt | Fit the box to the new text. |
| Typing, deleting, paste, spelling corrections | Grow only, as before. Only clearing the text resets the height. |
| Character descriptions, inspirations, sketch legend | Edit the text in place. Grow only, as before. |
| Height the user dragged | Keep it. A replacement removes only the growth that the application added. |

The box's top edge decides what stays still on screen.
When that edge is above the visible area, the bottom edge keeps its place.
The buttons under the prompt then stay where the user clicked.
When the top edge is in view, the page does not scroll, and the box grows or shrinks downward.
The page cannot scroll above its top, so a short result there moves the bottom edge up.

Rationale: shrinking during typing or deleting would pull the text away from the caret.
A replacement changes the whole text at once, so a fitted box hides nothing that the user is editing.
The rewrite buttons sit under the prompt, so a still bottom edge keeps them in place.

`text-entry.js` exports `MultiImageTextEntry.replace(field, text)`.
The module records each height it grows a field to, so it can tell that growth from a dragged height.
`replace` fits the box and corrects the page scroll first.
It then dispatches the bubbling `input` event, so revealing a focused caret is the last scroll.
`applyClaudeEdit`, `applyViewedPromptToComposer`, and `setActiveFromJob` in `app.js` use it.

`tools/test-text-entry-browser.cjs` covers this in Chromium and Firefox.
It clicks **flesh out · Sonnet 5.5** with a fixed local reply, so no provider receives the request.
The shorter result must be as tall as the same text typed into an empty prompt.
Its bottom edge must stay within 1 px of its old place.
The spelling overlay must stay visible.
Replacements with the box's top in view must leave the page still.
Typing over a long prompt must keep its height, and a dragged height must survive a replacement.
With the previous `text-entry.js` and `app.js`, the rewritten box stayed 2,775 px tall instead of 975 px.

## Phone layout — 2026-10-08

Owner report: on mobile browsers the prompt was very narrow and took too much vertical space.
The rest of the page also worked poorly.

Phone use cases, in priority order:

1. Write a prompt and press Generate.
2. Attach an image.
3. Watch results arrive in job cards.
4. Step through results in the viewer.
5. Browse the archive and favorites.
6. Reach settings, logs, and activity.

| Requirement | Behavior |
|---|---|
| No sideways overflow | No row may be wider than the screen. One wide row widens the layout viewport, and fixed panels and the viewer then sit off-screen. |
| One-row header | The header is one 46 px row that scrolls sideways. Navigation comes first; RAM and build diagnostics come last. The environment switcher replaces the title. |
| Filter rows | Creator chips and favorites chips each form one sideways-scrolling row. |
| Full-width prompt | In portrait, a 64 px paste zone sits above a full-width prompt. The prompt shows six lines of 16 px text and grows with the text. |
| Landscape phones | Landscape keeps the paste zone beside the prompt. All other phone rules apply. |
| Reachable Generate | The Generate row sticks to the screen bottom while the composer is visible. The collapsed activity bar sits beside it. |
| Caret above Generate | Typing keeps the caret line above the sticky Generate row. A soft keyboard covers that row, so the row then does not count. |
| Touch input | Touch screens use 16 px form text, which stops iOS zoom on focus. Tap targets grow to 30–40 px. The paste zone says **tap to choose an image**. |
| Popovers | The input library, inspiration, and option help open as full-width fixed panels with internal scrolling. |
| Job cards | The prompt takes the first line beside the input thumbnail. Prompt actions and job status follow on the next line. Result cells fill the width. |
| Long job prompts | A job prompt shows at most six lines. **show full prompt** appears under a clamped prompt; **show less** restores six lines. Short prompts get no toggle. Copy, viewer captions, video prompts, and **set active** still use the complete text. |
| Collapse keeps place | Collapsing keeps the prompt and its toggle on screen. Chromium and Firefox do this through scroll anchoring. Safari has no scroll anchoring, so `app.js` scrolls the prompt start back below the header. |
| Viewer size | The viewer window always fits the screen. Its minimum size is 300×260 px. |
| Viewer status | The bottom bar takes at most 36% of the screen height. It scrolls as one region; the prompt has no separate scroll box. |
| Viewer chrome identity | A different item's chrome starts scrolled to its top, which shows its generator and place in the list. The same item keeps its scroll position when the original replaces the preview. This applies on every screen. |
| Viewer gestures | Swipe the image left for the next item and right for the previous item. Pinch zoom works normally. While the page is zoomed in, a swipe pans. |
| Back closes the viewer | The phone or browser Back control closes the viewer. The page keeps its address and scroll position. Opening adds one same-address history entry; any close removes it. |
| Activity while viewing | On phones the activity bar hides while the viewer is open. It otherwise shows through the translucent backdrop behind the preload ticks. |
| No gray text | Placeholders use the accent color on every page that loads `style.css`. The night filter toggle stays quiet through small text, not opacity. |

The `?` viewer glossary names the new controls **Touch swipe stepping** and **Back-button exit**.

Media queries:

- Phones in both orientations: `(max-width: 700px), (pointer: coarse) and (max-height: 500px)`.
- Portrait only: `(max-width: 700px)`. It adds the single-column composer, the narrow chip grid, and the dialog and log column changes.
- Touch screens: `(hover: none) and (pointer: coarse)`.
- `PhoneLayoutQuery` in `app.js` must equal the phone query. It selects the viewer minimum size.

Shared text entry changes:

- Only editing and caret movement scroll to the caret. Mobile address bars resize the viewport during every scroll; revealing on resize pulled the page back to a focused field.
- `selectionchange` events from the measuring mirror are ignored. Reacting to them reran sizing on every frame.
- A page marks each sticky bottom bar with `data-text-entry-inset="bottom"`. The composer marks `#send-row`.

Rationale:

- The old phone rules sat in the middle of `style.css`, so later base rules overrode them. Phone rules now stay at the end of the file.
- The header was wider than the screen. Fixed panels and the viewer then sat partly off-screen.
- Landscape phones are about 400 px tall. Under the desktop rules they overflowed sideways: a 961 px layout on an 863 px screen.
- On a Pixel 7, the old job-card prompt column was 13 px wide, about one letter per line. A 123-character prompt stood 1,638 px tall.
- Full width alone left a 2,663-character prompt 1,029 px tall. Its first result started 1,136 px below the top of the prompt, past the first screen. The six-line clamp moves it to 269 px.
- Flesh-out and goal-loop prompts are often that long, so the clamp serves the job feed and archive use cases.
- A fade over the last line would render gray text. The clamp ends with an ellipsis instead.

Verification used Playwright emulation of Pixel 7, iPhone 13, Galaxy S8, Pixel 7 landscape, and a 1400×900 desktop.
Every run blocked requests other than GET, so no job was submitted.
Checks covered sideways overflow, header height, the sticky Generate row, and the caret position beside it.
Without the bottom-bar marker, the regression test fails at 390×640: the caret line ends 11 px behind the Generate row.
Further checks covered scrolling away from a focused prompt, job card layout, and viewer fit for portrait and landscape images.
Swipes step through items; vertical swipes do not. Back and Escape both remove the viewer history entry.
The desktop layout above 700 px did not change.

Browser regression: `tools/test-phone-layout-browser.cjs` runs against the local UI and blocks requests other than GET.
It covers Pixel 7, Galaxy S8, and Pixel 7 landscape in Chromium, Firefox at 390 px, and a desktop control.
It checks the phone query against the CSS, the header, composer orientation, sideways overflow, and the sticky Generate row.
It builds synthetic job cards and checks the six-line clamp, both toggle labels, short prompts, and collapse with and without scroll anchoring.
Without the `app.js` collapse scroll, the pass without scroll anchoring fails: the prompt start ends 610 px above the screen.

Implementation: `style.css`, `index.html`, `app.js`, `text-entry.js`, and asset versions in every page that loads them.

## Sketch window size — 2026-10-20

The sketch window opens centered at the full viewport height and up to 1500 px wide, with a 14 px margin on each side.
That keeps the drawing surface at least as large as the earlier scrolling dialog drew it.
The closed window is hidden; only an open window uses the flex layout.
**full screen** expands it to the viewport.
**restore** returns the size from before that expansion.
Drag the bottom-right grip to change width and height.
The top-left corner stays in place.
Arrow keys on the grip move an edge by 24 px, or by 80 px with Shift.
The window stays inside the viewport.
Its floor is 640×420 px, or the viewport when the viewport is smaller.

The drawing surface fills the free space on both axes and keeps the canvas pixel aspect ratio.
Changing the window does not change the sketch's pixel size.
The legend and the action list use the side column.
A shorter window scrolls those lists.
A taller window shows more actions.
Under 900 px of window width, the legend stacks under the drawing surface and takes about a third of the height.
Tool groups reflow to two columns under 1100 px and to one column under 720 px of window width.

The size lasts until the page reloads.
It is not part of portable personal configuration.
A reload opens the default size again.

## Direct prompt field buttons — 2026-11-20

Owner request: add direct buttons on the main `#prompt` input area to clear the text with button-based undo, select all, copy, and paste, because native text selection and copy/paste handles are painful on mobile screens.

### Placement and behavior

- `#prompt-field-actions` sits directly beneath `<textarea id="prompt">` inside `#compose-right` (above `#prompt-tools`, following the UI control placement rule).
- Controls:
  - **copy** (`#prompt-copy`): writes `#prompt.value` to the clipboard via `navigator.clipboard.writeText` and shows a brief status (`copied`). Disabled when `#prompt` is empty.
  - **paste** (`#prompt-paste`): reads clipboard text via `navigator.clipboard.readText`, snapshots the current prompt and selection onto the undo stack, inserts at the current selection via `MultiImageTextEntry.replace`, and reveals **undo paste**. Shows a clear error message if the browser denies or lacks clipboard read access.
  - **select all** (`#prompt-select-all`): focuses `#prompt` without scrolling (`preventScroll: true`), selects `[0, value.length]`, and reports the character count. Disabled when `#prompt` is empty.
  - **clear** (`#prompt-clear`): snapshots the current prompt and selection onto the undo stack, clears `#prompt` via `MultiImageTextEntry.replace`, and reveals **undo clear**. Disabled when `#prompt` is empty.
  - **undo clear** / **undo paste** (`#prompt-field-undo`): hidden until `clear` or `paste` pushes a snapshot onto the bounded in-memory stack (max 20 entries). Restores exact previous text and selection via `MultiImageTextEntry.replace` so drafts, textarea height, McPhee, and prompt-length checks stay in sync.
- Styling: high-contrast `#000` ink on light cards and pure `#fff` on the accent undo button; disabled buttons use `#000` text on `#eee` with a dashed border (no gray text or opacity dimming). On portrait phones (`<= 700px`), the four primary buttons share one full-width row; touch screens apply `min-height: 36px`.
- Session-only undo stack; not part of portable personal configuration.

Implementation: `index.html`, `app.js`, `style.css`.
Browser coverage: `tools/test-prompt-split-browser.cjs` (copy, select all, clear, undo clear, paste, undo paste, and 390 px phone fit).

## Visual polish, starter copy removal, and contrast audit — 2026-11-20

Owner request: remove obvious starter filler text (`#getting-started`: "enter prompt, choose image generators, and click generate") and review/improve layout, style, and visual hierarchy.

- Removed `<p id="getting-started">` from `index.html`, its styles from `style.css`, and verbose obvious copy from Stage-1 Direct mode.
- Switched `--ink` to `#000000` and replaced low-opacity faded disabled/collapsed styles (`.gen-toggle.unavailable`, disabled prompt/send/history buttons, collapsed `#activity-panel`) with pure `#000` ink + dashed/hatched surfaces so no gray text renders on any light background.
- Unified header control rhythm (`#night-toggle` bordered button matching header links; `#ram-status` and `#build-info` tabular diagnostic pills) and raised `#settings-panel` `z-index` above `#activity-panel` (1110 vs 1100) while widening `#username-input` to `196px`.
- Left-aligned `#prompt-tools` directly beneath `#prompt-field-actions` (eliminating the right-flush gap on desktop) and gave portrait phones (`<= 700px`) a compact 2-column grid for `#prompt-tools`.
- Aligned `#people-bar` and `#favorites-bar` label columns (`min-width: 64px`), widened `#gens-row` grid minimum to `196px` with uniform `.gen-toggle` height so multi-word SOTA model names sit on one line, added visible scale ticks and numerical labels (`960`–`2560 px`) under the `#content-width` slider, and removed the inherited `max-width` cap on `prompt-archive.html`'s `.pa-main`.

## Opt-in dark mode — 2026-11-28

Owner request: add a toggleable dark mode for users who prefer dark surfaces while keeping the default bright light theme unchanged.

- **Default:** off (`uiSettings.darkMode: false`). Light mode stays pixel-identical unless the user enables dark mode.
- **Controls:** every page header (`index.html`, `goal.html`, `recap.html`, `admin.html`, `prompt-archive.html`) exposes a `dark mode` toggle button (`#dark-mode-toggle`, `aria-pressed`). Composer Preferences/Settings also includes a synchronized **dark mode** checkbox (`#dark-mode-enabled`).
- **Persistence and zero-flash load:** `personal-config.js` bumps the canonical portable personal configuration schema to **version 9** (`migrateVersion8` adds `uiSettings.darkMode: false` to version 8 documents). `personal-config.js` and `theme.js` load synchronously in `<head>` right after `environment.js` on every page, applying `data-theme="dark"` on `<html>` before first paint so reloads and page switches never flash white. `storage` listeners keep open tabs in the same environment synchronized.
- **Palette and contrast:** obsidian surfaces (`--paper: #0e1118`, `--card: #161b26`, subtle `#1d2434`), crisp near-white ink (`--ink: #f8faff`, no murky gray text), high-contrast cobalt/periwinkle/emerald/amber/red semantic tokens, dark online/local header tints, and dark overrides for vendored McPhee 3.14.0 inside `style.css` (leaving `mcphee/mcphee.css` and `mcphee/mcphee.js` untouched, including `.mcphee-backdrop` live theme switching). The sketch drawing canvas (`#sketch-canvas`) stays white because white marks background space for sketch prompts. Generated images and videos stay unfiltered.
- **Phone layout:** `#dark-mode-toggle` sits in the single 46 px horizontally-scrolling phone header (`order: 1`) with zero horizontal page overflow.

Implementation: `personal-config.js`, `theme.js`, `style.css`, `goal.css`, `viewer.css`, `index.html`, `goal.html`, `recap.html`, `admin.html`, `prompt-archive.html`, `app.js`.
Tests: `Ui/tests/personal-config.test.js`, `tools/test-dark-mode-browser.cjs`, `tools/test-phone-layout-browser.cjs`, `tools/test-global-append-preload.cjs`, `tools/test-mcphee-browser.cjs`.

## Inline `{a|b|c}` pipe fanout — 2026-11-28

Owner request (2026-11-28): allow pipe (`|`) prompt fanout inside the composer so users can run several phrasing, style, or character variations in one click.

- **Syntax (`prompt-fanout.js`):**
  - Any curly-brace group containing an unescaped `|` (`{red|blue|green}`) expands deterministically; multiple groups take the Cartesian product; nested groups expand recursively.
  - Braces without `|` (`{name}`) and bare pipes outside braces (`OPEN | 24 HRS`) pass through unchanged so prose, signs, and JSON do not accidentally fan out.
  - Escape literal syntax characters with `\{`, `\|`, or `\}`.
  - Optional empty branches (`a {small|} fox` or `a {small |}fox`) preserve clean word spacing without double spaces or fused words.
  - Unclosed fanout braces (`{a|b`), all-empty groups (`{|}`), and expansions exceeding **16 variants** (`MaxVariants = 16`) fail closed with an explicit error and submit zero jobs.
- **Composer integration:**
  - `#prompt-field-actions` includes a **`{a|b}`** button (`#prompt-fanout-insert`) that wraps selected text as `{selected|}` or inserts `{option A|option B}` for fast entry on desktop and phone keyboards.
  - `#prompt-fanout-notice` appears under `#prompt` whenever fanout syntax or an error is active, showing exact variant/render counts, a **preview variants** toggle listing every expanded prompt, and updating `#send` to `Generate (N variants)`.
  - At submit time, pipe expansion runs first, then `@Character` expansion and reference photo attachment run independently per variant (so `{@Ernie|@Austin}` sends each character's own description and reference photo to its own job). Prompt-length checks inspect the longest expanded variant for each selected model.

Implementation: `prompt-fanout.js`, `index.html`, `app.js`, `style.css`.
Tests: `Ui/tests/prompt-fanout.test.js`, `tools/test-pipe-fanout-browser.cjs`.

## Mobile uncluttered fullscreen viewer — 2026-12-11

Owner request (2026-12-11): open mobile image viewing directly in an uncluttered edge-to-edge fullscreen mode with subtle exit UI, plus a toggle to inspect the full details panel.

- **Default entry on phones (`PhoneLayoutQuery`):**
  - Tapping a generated image on portrait or landscape phones opens `#image-viewer` directly in `.mobile-fullscreen` mode: solid `#000` full-viewport stage (`inset: 0`, zero border or outer margin) with `#image-viewer-status`, `#image-viewer-preload`, and `#image-viewer-resize` hidden.
  - Opening a describe (`resultKind === "text"`) item directly keeps the details panel visible so the returned text reads immediately.
  - Desktop viewports (`!PhoneLayoutQuery.matches`) remain unchanged, and resizing a phone viewer past the phone media query automatically exits `.mobile-fullscreen` into normal shrink-wrapped layout.
  - `#image-viewer-stage` uses an explicit `#000` background so dark mode (`--ink: #f8faff`) keeps a dark viewing stage.
  - `.copy-prompt-wrap` wraps within narrow phone and multi-column group headers (`flex-wrap: wrap; max-width: 100%`) so no card widens the mobile layout viewport and clips fullscreen corner controls.
- **Subtle exit and details controls:**
  - `#image-viewer-mobile-controls` sits in the safe-area top-right corner with two translucent dark-glass buttons in crisp `#fff` ink (no gray text): **details** (`#image-viewer-mobile-details`) and **×** (`#image-viewer-mobile-close`).
  - Tapping the image stage in mobile fullscreen toggles `.mobile-chrome-hidden` (setting `inert` and `aria-hidden="true"` on the corner controls) for zero-chrome inspection; horizontal swipe stepping suppresses trailing stage clicks so swipes never accidentally toggle controls.
  - Tapping **details** switches to the full `#image-viewer-status` panel, which exposes a phone-only header row (`#image-viewer-mobile-status-bar`) with **fullscreen** (`#image-viewer-enter-fullscreen`) and **close ×** (`#image-viewer-details-close`). Tapping the image stage in mobile details view also returns to uncluttered fullscreen when not zoomed in.
  - Phone Back, **×**, **close ×**, and Escape close the viewer cleanly while preserving the single viewer history entry.
- **Preloading and failure observability:**
  - Atomic preview-first presentation stays intact: `#image-viewer-awaiting-pixels` and `#image-viewer-preview-badge` (repositioned to top-left in mobile fullscreen so they never collide with top-right controls) remain visible until full-resolution pixels decode.
  - Load or missing-item failures render an inline `#image-viewer-stage-error` banner with one-tap **retry** / **details** recovery and reveal the corner controls so fullscreen never strands users on a blank stage.

Implementation: `index.html`, `style.css`, `image-viewer.js`.
Tests: `tools/test-mobile-viewer-fullscreen-browser.cjs`, `tools/test-phone-layout-browser.cjs`.

## Landscape phone viewer fixes and shared viewer parity — 2026-12-14

Owner request (2026-12-14): bring Creative Studio's image viewer to parity with the main composer's fullscreen and easy navigation, and fix viewer behavior on phones in landscape mode.

- **Phone media query and dynamic viewports:**
  - Widened `PhoneLayoutQuery` in lockstep across `style.css`, `viewer.css`, `image-viewer.js`, and `viewer.js` to `(max-width: 700px), (pointer: coarse) and (max-height: 560px), (hover: none) and (any-pointer: coarse) and (max-height: 560px)` so larger phones and stylus/pointer edge cases stay in phone mode when rotated to landscape without affecting tablets or desktops.
  - Added `viewport-fit=cover` to `index.html`, `goal.html`, and `recap.html` (matching `studio.html`), added safe-area padding inside `.mobile-fullscreen` stages (solid `#000` behind notches while keeping pixels and corner buttons clear of cutouts) and horizontal safe-area padding on phone headers and main content.
  - Switched phone viewer sizing to `dvh` (with `vh` fallback) and visible `window.visualViewport` dimensions, and wired `visualViewport.resize` and `orientationchange` listeners so dynamic mobile toolbars and portrait↔landscape rotations refit cleanly.
- **Compact landscape details layout:**
  - Fixed `#image-viewer-window` bottom clipping on short landscape viewports (such as 770×277) by matching compact landscape margins (`8 px`), lowering the landscape minimum height to `180 px`, adapting the side-column width (`--image-viewer-side-width` / `--miv-side-width`), pinning `#image-viewer-mobile-status-bar` / `.miv-mobile-status-bar` as `position: sticky; top: 0;`, and hiding the floating preload runway HUD on phones so it never overlaps details buttons.
- **Shared `MultiImageViewer` parity (`viewer.js`, `viewer.css`):**
  - Added uncluttered mobile fullscreen, tap-to-hide corner controls, sticky mobile details header, passive touch swipe stepping, Back-button history exit, `Ctrl+Arrow`/`Ctrl+Wheel` group jumps, `Ctrl+PageUp`/`Ctrl+PageDown` halfway jumps, inline stage error recovery (`retry`/`details`), focus trapping, and live chrome refresh on `viewer.refresh()`.
  - Replaced Studio's legacy `#studio-lightbox` in `studio.html` and `studio.js` with `MultiImageViewer` walking all visible image creations and pages in feed order.
  - **2026-12-17 (unobstructed image stage):** moved `.miv-place` (`N / M` counter) out of `.miv-stage` into `.miv-status-top-controls` inside `.miv-status` and moved `.miv-hud` (preload runway) out of `.miv-stage` onto `.miv-overlay` (viewport lower-right corner, matching `#image-viewer-position` and `#image-viewer-preload`), with strict zero-overlap Playwright assertions in `tools/test-studio-viewer-browser.cjs`.

Implementation: `viewer.js`, `viewer.css`, `studio.html`, `studio.js`, `index.html`, `style.css`, `image-viewer.js`, `goal.html`, `recap.html`.
Tests: `tools/test-studio-viewer-browser.cjs`, `tools/test-mobile-viewer-fullscreen-browser.cjs`, `tools/test-phone-layout-browser.cjs`, `tools/test-global-append-preload.cjs`.



