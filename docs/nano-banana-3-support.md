# Google Nano Banana 3 (2026-12-08)

Status: **implemented 2026-12-08.**

## Provider facts (verified 2026-12-08)

Sources:
- [Nano Banana 3 model page](https://ai.google.dev/gemini-api/docs/models/gemini-nano-banana-3)
- [Image generation guide](https://ai.google.dev/gemini-api/docs/image-generation)
- [GenerateContent API reference](https://ai.google.dev/api/generate-content)
- [Pricing](https://ai.google.dev/gemini-api/docs/pricing#gemini-nano-banana-3)
- [Release notes](https://ai.google.dev/gemini-api/docs/changelog#12-08-2026)

Facts:
- Model slug: `gemini-nano-banana-3` (GA 2026-12-08, Paid tier only).
- `models.list` exposes `generateContent`, `countTokens`, and `batchGenerateContent` with `131,072` input tokens, `65,536` output tokens, and `thinking: true`.
- `gemini-nano-banana-2.1` (`google`) and `gemini-3-pro-image` (`googlepro`) remain live with no announced shutdown date.
- Supported resolutions: `1K` (default), `2K`, `4K`, and `8K`.
- Supported aspect ratios: `1:1`, `1:4`, `4:1`, `1:8`, `8:1`, `2:3`, `3:2`, `3:4`, `4:3`, `4:5`, `5:4`, `9:16`, `16:9`, and `21:9`.
- Reference inputs: up to `14` images (`4` character resemblance, `10` object fidelity).
- Configurable thinking levels: `MINIMAL`, `MEDIUM` (default), and `HIGH`. Google forbids `maxOutputTokens`, `temperature`, and `topP` on image requests.
- Native alpha transparency: `imageConfig.background` (`AUTO`, `TRANSPARENT`, `OPAQUE`). In `AUTO` (or omitted), transparent prompts and RGBA inputs return `image/png` with alpha, and opaque scenes return `image/jpeg`.
- Specialized modes: prompt-driven layer decomposition, object segmentation, promptable dense perception maps, `task = UPSCALE` (image-only input, rejects prompts and `aspectRatio`), `task = SVG_LAYERING` (returns `image/svg+xml` + preview PNG), hard-mask editing (`BASE_IMAGE` + `MASK`), and Web/Image Search grounding.
- Pricing (Standard): `$1.50` per 1M input tokens (`1,120` tokens per input image), `$7.50` per 1M text/thinking output tokens, `$30.00` per 1M image output tokens (`1,120` tokens / `$0.0336` at `1K`; `1,680` tokens / `$0.0504` at `2K`; `3,780` tokens / `$0.113` at `4K`; `11,340` tokens / `$0.3402` at `8K`). Search grounding adds `$14` per 1,000 queries after 5,000 free monthly queries.

## Architectural decisions

### Dedicated key `google3` beside `google` and `googlepro`
- Added UI key `google3` (`ImageGeneratorApiType.GoogleNanoBanana3 = 61`, label `Nano Banana 3`, provider `Google · gemini-nano-banana-3`).
- `google` stays on `gemini-nano-banana-2.1` and `googlepro` stays on `gemini-3-pro-image`.
- Existing archives keep exact producer identity and users can compare 3, 2.1, and Pro side by side.

### Default and SOTA promotion
- `google3` becomes `DefaultSelected = true`, while `google3`, `google` (Nano Banana 2.1), and `googlepro` (Nano Banana Pro) are all members of `only-sota` across local, AVE, and Vibecoders.
- `google3` joins `thinking-ones` and `text-ok`. It stays out of `can-do-famous-people` until tested.
- One-time migrations replace `google` with `google3` once in account preferences (`2026-12-08-nano-banana-3-account-defaults`), environment defaults (`2026-12-08-nano-banana-3-environment-defaults`), and browser configuration v13 (`migrateVersion12` in `personal-config.js`), respecting hidden keys and keeping later user removals.
- New environments in `admin.js` and `deploy/environment-controller.py` seed `google3` instead of `google`.

### Thinking, references, ratios, transparency, and 8K memory guard
- Composer `quality` maps to `thinkingConfig.thinkingLevel` on `google3`: `low -> MINIMAL`, `medium`/`high` -> `MEDIUM`, `xhigh`/`max` -> `HIGH`.
- `GoogleGenerator` and `GeminiPart` skip `part.thought == true` so interim reasoning text or images never enter saved results.
- `GoogleGenerator` accepts up to `14` ordered reference images; `UiTargetCatalog` sets `MaxInputImages = 14` on `google3`, `google`, and `googlepro` (composer enforces per-target provider API limits with no global 5-image cap as of 2026-12-18).
- `UiShapeMapping.GoogleAspect` matches input ratios against all 14 ratios (including `1:4`, `4:1`, `1:8`, `8:1`) when `includeExtremeRatios: true` (`google3`).
- `CreatedBase64Image`, `TaskProcessResult`, `ImageManager`, and `UiJobRunner` now preserve per-image MIME types so mixed multi-image replies (such as opaque `image/jpeg` + transparent `image/png` layers) save and upload with their exact extension and Content-Type.
- UI `detail` supports `standard -> 1K`, `high -> 2K`, `max -> 4K`, and opt-in `ultra -> 8K` (`$0.3477` estimate on `google3`, mapping to `4K` on `google`/`googlepro` and max supported tier on other generators; updated 2026-12-18 by owner decision). Full-size decoding stays serialized through `PixelWorkGate`.

### Cost estimates (image tokens + 1,000 thinking allowance)
- `1K`: `$0.0411`
- `2K`: `$0.0579`
- `4K`: `$0.1209`
- `8K`: `$0.3477`

## Deferred capabilities (with trade-offs)

- **`task = SVG_LAYERING`:** Deferred until live SVG samples are checked against `SvgRaster.cs`, which refuses `<image>` and external `href` references.
- **`task = UPSCALE`:** Rejects user text and `aspectRatio` with HTTP 400 (`INVALID_ARGUMENT`). Belongs as a future viewer/card action button rather than a prompt-composer target.
- **Hard mask editing (`BASE_IMAGE` + binary `MASK`):** Requires a binary mask painter over an attached photo, separate from the 8-color layout sketch editor.
- **Google Web/Image Search grounding:** Adds `$14/1,000` search billing after 5,000 monthly queries and blocks real-world people images from search. Left off by default.

## Live verification (2026-12-08)

All three calls hit `POST https://generativelanguage.googleapis.com/v1beta/models/gemini-nano-banana-3:generateContent` with `Settings.GoogleGeminiApiKey`:

1. `1K` `16:9` text-to-image (`thinkingLevel: MEDIUM`): HTTP 200 in `6.36 s`, `modelVersion: gemini-nano-banana-3`, returned `1344x756` `image/jpeg` (`442,596` bytes); `35` input, `1,120` image, and `463` thinking tokens (`1,618` total).
2. `1K` `1:1` transparent icon (`thinkingLevel: MINIMAL`, `background: TRANSPARENT`): HTTP 200 in `4.84 s`, `modelVersion: gemini-nano-banana-3`, returned `1024x1024` 8-bit RGBA `image/png` (`1,900,198` bytes, color type `6`); `39` input, `1,120` image, and `258` thinking tokens (`1,417` total).
3. `1K` `1:1` two-image reference call (`thinkingLevel: MEDIUM`): HTTP 200 in `13.29 s`, `modelVersion: gemini-nano-banana-3`, returned `1024x1024` `image/jpeg` (`439,923` bytes); `2,305` input (`2,240` image + `65` text), `1,120` image, and `1,088` thinking tokens (`4,513` total).

## Files

- `MultiImageClient/Enums/ImageGeneratorApiType.cs`, `GeneratorApiTypeExtensions.cs`, `ProviderKeyValidator.cs`, `GeneratorPresentation.cs`
- `MultiImageClient/Implementation/CreatedBase64Image.cs`, `TaskProcessResult.cs`, `ImageManager.cs`
- `MultiImageClient/ImageGenerators/GoogleGenerator.cs`, `GoogleImagen4Generator.cs`
- `MultiImageClient/Implementation/UiShapeMapping.cs`, `UiTargetCatalog.cs`, `UiJobRunner.cs`
- `MultiImageClient/Workflows/GeneratorGroups.cs`, `ReplWorkflow.cs`, `UiWorkflow.DefaultSelectionMigration.cs`, `UiWorkflow.cs`
- `MultiImageClient/Ui/wwwroot/personal-config.js`, `app.js`, `admin.js`, `index.html`, `goal.html`, `admin.html`, `recap.html`, `prompt-archive.html`
- `deploy/environment-controller.py`
- `MultiImageClient.Tests/NanoBanana3Tests.cs`, `PromptLimitTests.cs`, `ProviderActionHintsTests.cs`, `GeneratorPresentationTests.cs`, `DefaultSelectionMigrationTests.cs`
- `MultiImageClient/Ui/tests/personal-config.test.js`
