using IdeogramAPIClient;

using OpenAI.Images;

using RecraftAPIClient;

using System;
using System.Collections.Generic;
using System.Linq;

namespace MultiImageClient
{
    /// Declares which image generators are active for the current run.
    ///
    /// Design rules:
    ///   1. Only generators in the list returned by GetAll() are ever constructed.
    ///      If you don't use Recraft, you never need a Recraft API key.
    ///   2. Each generator is built by its own factory method so you can read the
    ///      active set at a glance and tweak one line at a time.
    ///   3. Add a new variant by adding a factory method below, then adding a call
    ///      in GetAll().
    ///
    /// Keep the factory methods even when commented out of GetAll() — they're the
    /// menu of things you can flip on.
    public class GeneratorGroups
    {
        private readonly Settings _settings;
        private readonly int _concurrency;
        private readonly MultiClientRunStats _stats;
        private readonly bool _fast;
        private readonly bool _quickTest;
        private readonly Flux2KleinResolution _localFlux2KleinResolution;

        public GeneratorGroups(Settings settings, int concurrency, MultiClientRunStats stats, bool fast = false, bool quickTest = false, Flux2KleinResolution localFlux2KleinResolution = Flux2KleinResolution._1024x1024)
        {
            _settings = settings;
            _concurrency = concurrency;
            _stats = stats;
            _fast = fast;
            _quickTest = quickTest;
            _localFlux2KleinResolution = localFlux2KleinResolution;
        }

        /// The active generator set for the current run.
        /// Edit this list to pick which generators hit each prompt.
        ///
        /// DEFAULT MODE: gpt-image-2 random-AR + random-quality with moderation=low.
        /// Each call rolls a fresh {square|portrait|landscape} x {low|medium|high}
        /// so a single batch exercises the full option space of the endpoint.
        ///
        /// FAST MODE (--fast): a single fixed gpt-image-2 low/square/moderation=low
        /// call per prompt — cheapest (~$0.02) and usually completes in 10-15s.
        /// Intended for iteration and smoke-testing, not production runs.
        public IEnumerable<IImageGenerator> GetAll()
        {
            if (_quickTest)
            {
                return new List<IImageGenerator>
                {
                    GptImage2QuickTest(),
                };
            }

            if (_fast)
            {
                return new List<IImageGenerator>
                {
                    GptImage2FastTest(),
                };
            }

            return new List<IImageGenerator>
            {
                GptImage26Sunburst_Square(),
                GptImage26Flare_Square(),
                // --- fixed gpt-image-2 variants, useful for targeted tests ---
                // GptImage2HighSquare(),
                // GptImage2MediumPortrait(),
                // GptImage2HighWide(),
                // GptImage2High2K(),
                // GptImage2HighQhdWide(),        // 2560x1440 QHD, cookbook's recommended upper reliability boundary
                // GptImage2LogoVariants(n: 4),   // one call -> N candidates; see cookbook 4.5
                // --- other OpenAI image models ---
                // GptImage1HighSquare(),
                // GptImageMiniHighWide(),
                // --- non-OpenAI providers (require extra keys in settings.json) ---
                // IdeogramV4_Square(),         // Ideogram 4.0 (2026-06-03), current flagship
                // Ideogram_V3_Wide_Quality(),
                // RecraftV41AnyStyle(),        // Recraft V4.1 (2026), current flagship
                // RecraftV4AnyStyle(),
                // BFLv11_3_2(),
                // BFLv11Ultra_1_1(),
                // BFLFlux2ProPreview_Square(), // BFL's latest [pro], lands improvements first
                // BFLFlux2Pro_Square(),
                // BFLFlux2Max_Square(),
                // BFLFlux2Flex_Square(),       // typography-tuned; enable when you have text prompts
                // BFLFlux2Klein9b_Square(),    // sub-second cheap draft variant
                // LocalFlux2Klein_Custom(), // LOCAL ComfyUI: FLUX.2 Klein 4B/custom workflow
                // LocalZImageTurbo_Custom(), // LOCAL ComfyUI: Z-Image/Z-Image-Turbo custom workflow
                // RecraftV4ProRealisticPortrait(),
                // RecraftAnyStyle(),           // legacy V3
                // xAI Grok Imagine (launched 2026-01-28). Pro is 3.5x the price
                // ($0.08 for medium 2k vs $0.02), so
                // we default to the cheap tier here and keep Pro as a toggle.
                GrokImagine_Square(),
                // GrokImaginePro_Square(),
                // GrokVideo_Wide(),            // VIDEO: mp4 saved to day\Video\, card in the grid
                // GeminiNanoBanana3(),         // gemini-nano-banana-3 (Nano Banana 3), 1:1 2K
                // GeminiNanoBanana(),          // gemini-nano-banana-2.1 (Nano Banana 2.1), 1:1 2K
                // GeminiNanoBananaPro(),       // gemini-3-pro-image (Nano Banana Pro), 1:1 2K
                // GeminiNanoBananaTallPortrait(), // 9:16 2K — replacement for the old Imagen 2:5 slot
                // GeminiNanoBananaPro4K(),     // pro tier at 4K (~2x token cost)
                // GoogleImagen4_2_5(),         // DEAD 2026-06-24..30 (Imagen shutdown) — do not re-enable
            };
        }

        /// One representative generator per provider — the "contact sheet"
        /// acceptance set used by --all-providers. Each entry is the current
        /// flagship (June 2026) for that provider:
        ///   OpenAI   gpt-image-2 (low, square), gpt-image-1, and
        ///            gpt-image-1-mini
        ///   Ideogram Ideogram 4.0 (DEFAULT speed, 2048x2048)
        ///   BFL      flux-2-pro-preview (latest [pro])
        ///   Krea     Krea 2 Medium
        ///   Recraft  V4.1 (any style)
        ///   xAI      grok-imagine-image (high, 2k)
        ///   Google   gemini-3-pro-image (Nano Banana Pro)
        /// includeVideo additionally appends the xAI grok-imagine-video
        /// generator (mp4 saved to disk, PNG card in the grid).
        public IEnumerable<IImageGenerator> GetOnePerProvider(bool includeVideo = false)
        {
            return GetOnePerProviderCatalog(includeVideo).Select(p => p.CreateGenerator()).ToList();
        }

        public IReadOnlyList<ProviderPreset> GetOnePerProviderCatalog(bool includeVideo = false)
        {
            var list = new List<ProviderPreset>
            {
                new("workflow.mock.local", "Workflow Mock local PNG (free)", "Workflow", () => new MockWorkflowImageGenerator()),
                new("openai.gpt-image-2.6-sunburst.square", "gpt-image-2.6 sunburst square", "OpenAI", GptImage26Sunburst_Square),
                new("openai.gpt-image-2.6-flare.square", "gpt-image-2.6 flare square", "OpenAI", GptImage26Flare_Square),
                new("openai.gpt-image-2.low.square", "gpt-image-2 low square", "OpenAI", GptImage2LowSquare),
                new("openai.gpt-image-1-mini.low.square", "gpt-image-1-mini low square", "OpenAI", GptImageMiniLowSquare),
                new("ideogram.v46.square", "Ideogram 4.6 square", "Ideogram", IdeogramV46_Square),
                new("ideogram.v4.default.square", "Ideogram 4.0 DEFAULT square", "Ideogram", IdeogramV4_Square),
                new("bfl.flux-2-pro-preview.square", "BFL Flux 2 Pro Preview square", "BFL", BFLFlux2ProPreview_Square),
                new("krea.krea-2-medium.square", "Krea 2 Medium square", "Krea", Krea2Medium_Square),
                new("recraft.v4-1.any.square", "Recraft V4.1 any square", "Recraft", RecraftV41AnyStyle),
                new("xai.grok-imagine.high.2k.square", "xAI Grok Imagine high 2k square", "xAI", GrokImagine_Square),
                new("xai.grok-imagine.high.1k.square", "xAI Grok Imagine high 1k square", "xAI", GrokImagine1k_Square),
                new("google.nano-banana-3.square", "Google Nano Banana 3 square", "Google", GeminiNanoBanana3),
                new("google.nano-banana-pro.square", "Google Nano Banana Pro square", "Google", GeminiNanoBananaPro),
                new("local.flux-2-klein-4b.uncensored.comfyui", "Local FLUX.2 Klein 4B custom ComfyUI", "Local", LocalFlux2Klein_Custom),
                new("local.z-image-turbo.comfyui", "Local Z-Image Turbo custom ComfyUI", "Local", LocalZImageTurbo_Custom),
            };

            if (includeVideo)
            {
                list.Add(new ProviderPreset("xai.grok-imagine-video.wide", "xAI Grok Imagine Video wide", "xAI", GrokVideo_Wide));
            }

            return list;
        }

        public IReadOnlyList<ProviderPreset> ResolvePresets(IEnumerable<string> providerPresetIds, bool includeVideo = false)
        {
            var catalog = GetOnePerProviderCatalog(includeVideo);
            var ids = providerPresetIds
                .Where(id => !string.IsNullOrWhiteSpace(id))
                .ToHashSet(StringComparer.OrdinalIgnoreCase);

            if (ids.Count == 0)
            {
                return catalog;
            }

            return catalog.Where(p => ids.Contains(p.Id)).ToList();
        }

        /// User-facing short names for --showcase --gens (and consistent with
        /// the REPL's :gens vocabulary). One canonical config per name.
        /// "grok-web" and "meta-web" are deliberately NOT built here — they need
        /// a cookie client and per-run flags, so ShowcaseWorkflow builds them
        /// itself. They are listed for help/validation completeness only.
        public static readonly string[] ShortNames =
            {
                "gpt2", "gpt25-sunburst", "gpt25-flare", "gpt26-sunburst", "gpt26-flare",
                "grok-api", "grok-api-pro", "grok-web", "meta-web",
                "ideogram-v46", "ideogram-v45", "ideogram", "ideogram-v4", "ideogram-v3", "ideogram-v2",
                "recraft", "recraft-v41-flash",
                "bfl-flux3", "bfl-flux3-klein",
                "bfl", "bfl-pro", "bfl-max", "bfl-flex", "bfl-klein4",
                "bfl-klein9-preview", "bfl-klein9", "bfl-kontext-pro", "bfl-kontext-max",
                "bfl-1.1-ultra", "bfl-1.1", "bfl-flux-pro", "bfl-dev",
                "krea", "krea-turbo", "krea-large",
                "google3", "google", "googlepro", "local-klein", "local-zimage"
            };

        public IImageGenerator BuildByShortName(string name)
        {
            switch (name.Trim().ToLowerInvariant())
            {
                case "gpt2": return GptImage2RandomMinimalSafety();
                case "gpt25-sunburst": case "sunburst": return GptImage25Sunburst_Square();
                case "gpt25-flare": case "flare": return GptImage25Flare_Square();
                case "gpt26-sunburst": return GptImage26Sunburst_Square();
                case "gpt26-flare": return GptImage26Flare_Square();
                case "grok-api": case "grok": return GrokImagine_Square();
                case "grok-api-pro": case "grokpro": return GrokImaginePro_Square();
                case "ideogram-v46": return IdeogramV46_Square();
                case "ideogram-v45": return IdeogramV45_Square();
                case "ideogram": case "ideogram-v4": return IdeogramV4_Square();
                case "ideogram-v3": return IdeogramV3_Square();
                case "ideogram-v2": return IdeogramV2_Square();
                case "recraft": return RecraftV41AnyStyle();
                case "recraft-v41-flash": return RecraftV41FlashV2_Square();
                case "bfl-flux3": return BFLFlux3_Square();
                case "bfl-flux3-klein": return BFLFlux3Klein_Square();
                case "bfl": return BFLFlux2ProPreview_Square();
                case "bfl-pro": return BFLFlux2Pro_Square();
                case "bfl-max": return BFLFlux2Max_Square();
                case "bfl-flex": return BFLFlux2Flex_Square();
                case "bfl-klein4": return BFLFlux2Klein4b_Square();
                case "bfl-klein9-preview": return BFLFlux2Klein9bPreview_Square();
                case "bfl-klein9": return BFLFlux2Klein9b_Square();
                case "bfl-kontext-pro": return BFLKontextPro_Square();
                case "bfl-kontext-max": return BFLKontextMax_Square();
                case "bfl-1.1-ultra": return BFLv11Ultra_1_1();
                case "bfl-1.1": return BFLv11_3_2();
                case "bfl-flux-pro": return BFLFluxPro_Square();
                case "bfl-dev": return BFLFluxDev_Square();
                case "krea": case "krea-medium": return Krea2Medium_Square();
                case "krea-turbo": return Krea2MediumTurbo_Square();
                case "krea-large": return Krea2Large_Square();
                case "google3": case "nanobanana3": return GeminiNanoBanana3();
                case "google": case "nanobanana": return GeminiNanoBanana();
                case "googlepro": case "nanobananapro": return GeminiNanoBananaPro();
                case "local-klein": return LocalFlux2Klein_Custom();
                case "local-zimage": return LocalZImageTurbo_Custom();
                default:
                    throw new ArgumentException(
                        $"Unknown generator short name '{name}'. Known: {string.Join(", ", ShortNames)}.");
            }
        }

        /// Review set for comparing providers across the same sampled prompt
        /// list. This intentionally returns one generator per requested provider
        /// slot so callers can build one contact sheet per generator.
        public IEnumerable<IImageGenerator> GetProviderSampleReviewSet()
        {
            return new List<IImageGenerator>
            {
                GrokImagine_Square(),
                IdeogramV46_Square(),
                RecraftV41AnyStyle(),
                BFLFlux2ProPreview_Square(),
                Krea2Medium_Square(),
                LocalFlux2Klein_Custom(),
                LocalZImageTurbo_Custom(),
                GeminiNanoBanana3(),
                GptImage26Sunburst_Square(),
            };
        }

        // DALL·E 3: RETIRED. OpenAI shut down dall-e-2/dall-e-3 on the API
        // 2026-05-12 (model_not_found ever since); Dalle3Generator was removed.
        // gpt-image-* is the replacement family.

        // ---------- OpenAI: gpt-image-1 / gpt-image-1-mini ----------

        private GptImageOneGenerator GptImage1HighSquare() =>
            new GptImageOneGenerator(_settings.OpenAIApiKey, _concurrency,
                "1024x1024", "low", OpenAIGPTImageOneQuality.high,
                ImageGeneratorApiType.GptImage1, _stats, "");

        private GptImageOneGenerator GptImage1LowSquare() =>
            new GptImageOneGenerator(_settings.OpenAIApiKey, _concurrency,
                "1024x1024", "low", OpenAIGPTImageOneQuality.low,
                ImageGeneratorApiType.GptImage1, _stats, "");

        private GptImageOneGenerator GptImageMiniLowSquare() =>
            new GptImageOneGenerator(_settings.OpenAIApiKey, _concurrency,
                "1024x1024", "low", OpenAIGPTImageOneQuality.low,
                ImageGeneratorApiType.GptImage1Mini, _stats, "");

        private GptImageOneGenerator GptImageMiniHighWide() =>
            new GptImageOneGenerator(_settings.OpenAIApiKey, _concurrency,
                "1536x1024", "low", OpenAIGPTImageOneQuality.high,
                ImageGeneratorApiType.GptImage1Mini, _stats, "");

        // ---------- OpenAI: gpt-image-2 (released 2026-04-21) ----------
        // Quality: low / medium / high / auto.
        // Size can be any of 1024x1024, 1536x1024, 1024x1536, 2048x2048,
        // 2048x1152, 2560x1440 (QHD — cookbook's recommended upper
        // reliability boundary), 3824x2144 (near-4K), or "auto". Cookbook
        // enforces max edge STRICTLY < 3840 so the legacy 3840x2160 is
        // treated as experimental in our size validator. Moderation is
        // "auto" (default) or "low" (minimal safety, permissible content
        // only).
        //
        // Default for batch runs: random AR x random quality with moderation="low".
        // The size pool sticks to the three canonical 1024-edge aspect ratios so
        // per-call cost stays bounded. Quality pool is low/medium/high (no "auto"
        // — we want explicit control and predictable billing).
        //
        // Variant factories take an optional `n` (images per call) to support
        // cookbook patterns like logo-variant generation (section 4.5) where
        // one round-trip returns N candidates. N=1 preserves prior behavior.
        // --fast: lowest quality, smallest size, permissive moderation. Deterministic
        // fixed variant so test runs are cheap and consistent across invocations.
        private GptImage2Generator GptImage2FastTest() =>
            new GptImage2Generator(_settings.OpenAIApiKey, _concurrency,
                "1024x1024", "low", OpenAIGPTImageOneQuality.low, _stats, "fast");

        // --quick-test: identical cheapest config as --fast, but saves each
        // streamed partial PNG under the day folder and pops it up in the
        // default image viewer as it arrives. Intended for interactive
        // development where watching the refinement trajectory is the point.
        private GptImage2Generator GptImage2QuickTest() =>
            new GptImage2Generator(_settings.OpenAIApiKey, _concurrency,
                sizePool: new[] { "1024x1024" },
                moderation: "low",
                qualityPool: new[] { OpenAIGPTImageOneQuality.low },
                stats: _stats,
                name: "quick",
                partialSaveFolder: _settings.ImageDownloadBaseFolder,
                popUpPartials: true);

        private GptImage2Generator GptImage2RandomMinimalSafety(int n = 1) =>
            new GptImage2Generator(_settings.OpenAIApiKey, _concurrency,
                sizePool: new[] { "1024x1024", "1024x1536", "1536x1024" },
                moderation: "low",
                qualityPool: new[]
                {
                    OpenAIGPTImageOneQuality.low,
                    OpenAIGPTImageOneQuality.medium,
                    OpenAIGPTImageOneQuality.high,
                },
                stats: _stats, name: "", imageCount: n);

        // Logo/variant exploration per cookbook 4.5: one API call, N
        // candidates returned in the same round-trip. Filenames pick up the
        // imgN suffix automatically via FileNameGenerator so the grid shows
        // all variants side-by-side. Kept off by default (in the commented
        // GetAll block) because it multiplies per-prompt cost linearly.
        private GptImage2Generator GptImage2LogoVariants(int n = 4) =>
            new GptImage2Generator(_settings.OpenAIApiKey, _concurrency,
                sizePool: new[] { "1024x1024" },
                moderation: "low",
                qualityPool: new[] { OpenAIGPTImageOneQuality.medium },
                stats: _stats, name: "variants", imageCount: n);

        // ---------- OpenAI: gpt-image-2.5 (released 2026-09-08) ----------
        // Two models on the same Images API surface as gpt-image-2:
        // gpt-image-2.5-sunburst (most capable: editing precision,
        // instruction following, text) and gpt-image-2.5-flare (fast
        // everyday tier). Both add quality tiers xhigh and max above high.
        // CLI defaults use high square for predictable cost.
        private GptImage2Generator GptImage25Sunburst_Square() =>
            new GptImage2Generator(_settings.OpenAIApiKey, _concurrency,
                sizePool: new[] { "1024x1024" },
                moderation: "low",
                qualityPool: new[] { OpenAIGPTImageOneQuality.high },
                stats: _stats, name: "",
                modelId: GptImage2Generator.SunburstModelId,
                apiType: ImageGeneratorApiType.GptImage25Sunburst);

        private GptImage2Generator GptImage25Flare_Square() =>
            new GptImage2Generator(_settings.OpenAIApiKey, _concurrency,
                sizePool: new[] { "1024x1024" },
                moderation: "low",
                qualityPool: new[] { OpenAIGPTImageOneQuality.high },
                stats: _stats, name: "",
                modelId: GptImage2Generator.FlareModelId,
                apiType: ImageGeneratorApiType.GptImage25Flare);

        private GptImage2Generator GptImage26Sunburst_Square() =>
            new GptImage2Generator(_settings.OpenAIApiKey, _concurrency,
                sizePool: new[] { "1024x1024" },
                moderation: "low",
                qualityPool: new[] { OpenAIGPTImageOneQuality.high },
                stats: _stats, name: "",
                modelId: GptImage2Generator.Sunburst26ModelId,
                apiType: ImageGeneratorApiType.GptImage26Sunburst);

        private GptImage2Generator GptImage26Flare_Square() =>
            new GptImage2Generator(_settings.OpenAIApiKey, _concurrency,
                sizePool: new[] { "1024x1024" },
                moderation: "low",
                qualityPool: new[] { OpenAIGPTImageOneQuality.high },
                stats: _stats, name: "",
                modelId: GptImage2Generator.Flare26ModelId,
                apiType: ImageGeneratorApiType.GptImage26Flare);

        private IdeogramV45Generator IdeogramV46_Square() =>
            new IdeogramV45Generator(_settings.IdeogramApiKey, _concurrency,
                "2048x2048", IdeogramAPIClient.IdeogramV45Quality.medium, _stats, "v46",
                apiType: ImageGeneratorApiType.IdeogramV46);

        private BFLGenerator BFLFlux3_Square() =>
            new BFLGenerator(ImageGeneratorApiType.BFLFlux3, _settings.BFLApiKey,
                _concurrency, "1:1", false, 1024, 1024, _stats, "flux3",
                flux3Resolution: "1k");

        private BFLGenerator BFLFlux3Klein_Square() =>
            new BFLGenerator(ImageGeneratorApiType.BFLFlux3Klein, _settings.BFLApiKey,
                _concurrency, "1:1", false, 1024, 1024, _stats, "flux3-klein",
                flux3Resolution: "1k");

        private RecraftGenerator RecraftV41FlashV2_Square() =>
            new RecraftGenerator(_settings.RecraftApiKey, _concurrency,
                RecraftImageSize._1024x1024, RecraftStyle.any, null, null, null,
                _stats, "recraft-v41-flash", model: RecraftModel.recraftv4_1_flash_v2);

        private GptImage2Generator GptImage2HighSquare() =>
            new GptImage2Generator(_settings.OpenAIApiKey, _concurrency,
                "1024x1024", "low", OpenAIGPTImageOneQuality.high, _stats, "");

        private GptImage2Generator GptImage2LowSquare() =>
            new GptImage2Generator(_settings.OpenAIApiKey, _concurrency,
                "1024x1024", "low", OpenAIGPTImageOneQuality.low, _stats, "");

        private GptImage2Generator GptImage2MediumPortrait() =>
            new GptImage2Generator(_settings.OpenAIApiKey, _concurrency,
                "1024x1536", "low", OpenAIGPTImageOneQuality.medium, _stats, "");

        private GptImage2Generator GptImage2HighWide() =>
            new GptImage2Generator(_settings.OpenAIApiKey, _concurrency,
                "1536x1024", "low", OpenAIGPTImageOneQuality.high, _stats, "");

        private GptImage2Generator GptImage2High2K() =>
            new GptImage2Generator(_settings.OpenAIApiKey, _concurrency,
                "2048x2048", "low", OpenAIGPTImageOneQuality.high, _stats, "");

        // Cookbook "recommended upper reliability boundary" at 2K / QHD.
        // Use when you want more detail than 2048 square but don't want to
        // tip into the experimental near-4K territory.
        private GptImage2Generator GptImage2HighQhdWide() =>
            new GptImage2Generator(_settings.OpenAIApiKey, _concurrency,
                "2560x1440", "low", OpenAIGPTImageOneQuality.high, _stats, "");

        // ---------- Ideogram ----------
        // V1 is intentionally not exposed: a live /generate request using V_1
        // returned "selected model version is no longer supported" on 2026-08-04.

        private IdeogramGenerator Ideogram_V2_Design_16_10() =>
            new IdeogramGenerator(_settings.IdeogramApiKey, _concurrency,
                IdeogramMagicPromptOption.ON, IdeogramAspectRatio.ASPECT_16_10,
                IdeogramStyleType.DESIGN, "", IdeogramModel.V_2, _stats, "");

        private IdeogramGenerator Ideogram_V2Turbo_Square() =>
            new IdeogramGenerator(_settings.IdeogramApiKey, _concurrency,
                IdeogramMagicPromptOption.OFF, IdeogramAspectRatio.ASPECT_1_1,
                null, "", IdeogramModel.V_2_TURBO, _stats, "");

        private IdeogramGenerator IdeogramV2_Square() =>
            new IdeogramGenerator(_settings.IdeogramApiKey, _concurrency,
                IdeogramMagicPromptOption.ON, IdeogramAspectRatio.ASPECT_1_1,
                null, "", IdeogramModel.V_2, _stats, "v2");

        private IdeogramV3Generator IdeogramV3_Square() =>
            new IdeogramV3Generator(_settings.IdeogramApiKey, _concurrency,
                IdeogramV3StyleType.AUTO, IdeogramMagicPromptOption.ON,
                IdeogramAspectRatio.ASPECT_1_1, IdeogramRenderingSpeed.QUALITY,
                "", _stats, "v3");

        private IdeogramV3Generator Ideogram_V3_Wide_Quality() =>
            new IdeogramV3Generator(_settings.IdeogramApiKey, _concurrency,
                IdeogramV3StyleType.AUTO, IdeogramMagicPromptOption.ON,
                IdeogramAspectRatio.ASPECT_16_10, IdeogramRenderingSpeed.QUALITY,
                "", _stats, "");

        // ---------- Ideogram 4.0 (released 2026-06-03) ----------
        // Multipart endpoints /v1/ideogram-v4/generate and /remix; 1K and
        // 2K-native resolutions. FLASH remains in Ideogram's shared enum but
        // the current v4 endpoint rejects it.

        private IdeogramV4Generator IdeogramV4_Square() =>
            new IdeogramV4Generator(_settings.IdeogramApiKey, _concurrency,
                "2048x2048", IdeogramRenderingSpeed.DEFAULT, _stats, "");

        private IdeogramV4Generator IdeogramV4_Wide_Quality() =>
            new IdeogramV4Generator(_settings.IdeogramApiKey, _concurrency,
                "2560x1440", IdeogramRenderingSpeed.QUALITY, _stats, "");

        private IdeogramV45Generator IdeogramV45_Square() =>
            new IdeogramV45Generator(_settings.IdeogramApiKey, _concurrency,
                "2048x2048", IdeogramV45Quality.high, _stats, "");

        // ---------- Black Forest Labs (Flux) ----------

        private BFLGenerator BFLv11_3_2() =>
            new BFLGenerator(ImageGeneratorApiType.BFLv11, _settings.BFLApiKey,
                _concurrency, "3:2", false, 1024, 1024, _stats, "");

        private BFLGenerator BFLv11Ultra_1_1() =>
            new BFLGenerator(ImageGeneratorApiType.BFLv11Ultra, _settings.BFLApiKey,
                _concurrency, "1:1", false, 1024, 1024, _stats, "");

        private BFLGenerator BFLv11Ultra_3_2_Upsampled() =>
            new BFLGenerator(ImageGeneratorApiType.BFLv11Ultra, _settings.BFLApiKey,
                _concurrency, "3:2", true, 1024, 1024, _stats, "");

        private BFLGenerator BFLFluxPro_Square() =>
            new BFLGenerator(ImageGeneratorApiType.BFLFluxPro, _settings.BFLApiKey,
                _concurrency, "1:1", false, 1024, 1024, _stats, "");

        private BFLGenerator BFLFluxDev_Square() =>
            new BFLGenerator(ImageGeneratorApiType.BFLFluxDev, _settings.BFLApiKey,
                _concurrency, "1:1", false, 1024, 1024, _stats, "");

        private BFLGenerator BFLKontextPro_Square() =>
            new BFLGenerator(ImageGeneratorApiType.BFLFluxKontextPro, _settings.BFLApiKey,
                _concurrency, "1:1", false, 1024, 1024, _stats, "");

        private BFLGenerator BFLKontextMax_Square() =>
            new BFLGenerator(ImageGeneratorApiType.BFLFluxKontextMax, _settings.BFLApiKey,
                _concurrency, "1:1", false, 1024, 1024, _stats, "");

        // ---------- Black Forest Labs (FLUX.2 — current generation) ----------
        //
        // FLUX.2 is megapixel-priced. 1024x1024 is roughly 1 MP so the per-image
        // cost tracks the headline rate in the docs (pro $0.03, max $0.07, etc.).
        // Klein is the cheap fast tier; flex is the typography-tuned variant with
        // adjustable steps/guidance (BFLGenerator sets sensible defaults).

        private BFLGenerator BFLFlux2Pro_Square() =>
            new BFLGenerator(ImageGeneratorApiType.BFLFlux2Pro, _settings.BFLApiKey,
                _concurrency, "1:1", false, 1024, 1024, _stats, "");

        // flux-2-pro-preview: where BFL lands the latest [pro] improvements
        // first (~2x speed at no quality cost as of mid-2026). Same wire
        // contract and price as flux-2-pro; prefer this unless a run needs
        // pinned-model reproducibility.
        private BFLGenerator BFLFlux2ProPreview_Square() =>
            new BFLGenerator(ImageGeneratorApiType.BFLFlux2ProPreview, _settings.BFLApiKey,
                _concurrency, "1:1", false, 1024, 1024, _stats, "");

        private BFLGenerator BFLFlux2Pro_Wide() =>
            new BFLGenerator(ImageGeneratorApiType.BFLFlux2Pro, _settings.BFLApiKey,
                _concurrency, "16:9", false, 1536, 864, _stats, "");

        private BFLGenerator BFLFlux2Max_Square() =>
            new BFLGenerator(ImageGeneratorApiType.BFLFlux2Max, _settings.BFLApiKey,
                _concurrency, "1:1", false, 1024, 1024, _stats, "");

        private BFLGenerator BFLFlux2Flex_Square() =>
            new BFLGenerator(ImageGeneratorApiType.BFLFlux2Flex, _settings.BFLApiKey,
                _concurrency, "1:1", false, 1024, 1024, _stats, "");

        private BFLGenerator BFLFlux2Klein4b_Square() =>
            new BFLGenerator(ImageGeneratorApiType.BFLFlux2Klein4b, _settings.BFLApiKey,
                _concurrency, "1:1", false, 1024, 1024, _stats, "");

        private BFLGenerator BFLFlux2Klein9b_Square() =>
            new BFLGenerator(ImageGeneratorApiType.BFLFlux2Klein9b, _settings.BFLApiKey,
                _concurrency, "1:1", false, 1024, 1024, _stats, "");

        private BFLGenerator BFLFlux2Klein9bPreview_Square() =>
            new BFLGenerator(ImageGeneratorApiType.BFLFlux2Klein9bPreview, _settings.BFLApiKey,
                _concurrency, "1:1", false, 1024, 1024, _stats, "");

        // ---------- Krea 2 (Krea's own foundation image model) ----------

        private Krea2Generator Krea2MediumTurbo_Square() =>
            new Krea2Generator(_settings.KreaApiKey, _concurrency,
                Krea2Variant.MediumTurbo, "1:1", _stats);

        private Krea2Generator Krea2Medium_Square() =>
            new Krea2Generator(_settings.KreaApiKey, _concurrency,
                Krea2Variant.Medium, "1:1", _stats);

        private Krea2Generator Krea2Large_Square() =>
            new Krea2Generator(_settings.KreaApiKey, _concurrency,
                Krea2Variant.Large, "1:1", _stats);

        // ---------- Local ComfyUI: FLUX.2 Klein and Z-Image ----------

        private ComfyUIFlux2KleinGenerator LocalFlux2Klein_Custom()
        {
            var workflowPath = !string.IsNullOrWhiteSpace(_settings.ComfyUIWorkflowPath)
                ? _settings.ComfyUIWorkflowPath
                : _settings.ComfyUIFlux2KleinWorkflowPath;
            var workflowName = !string.IsNullOrWhiteSpace(_settings.ComfyUIWorkflowName)
                ? _settings.ComfyUIWorkflowName
                : "custom";
            var isKlein9b = _settings.ComfyUIDiffusionModelName.Contains("9b", StringComparison.OrdinalIgnoreCase)
                || workflowName.Contains("9b", StringComparison.OrdinalIgnoreCase);
            var modelName = isKlein9b ? "FLUX.2 Klein 9B" : "FLUX.2 Klein 4B";
            var filenamePrefix = isKlein9b ? "local_flux2_klein_9b" : "local_flux2_klein_4b";

            return new ComfyUIFlux2KleinGenerator(
                _settings.ComfyUIBaseUrl,
                workflowPath,
                _concurrency,
                _stats,
                name: workflowName,
                pollIntervalMs: _settings.ComfyUIPollIntervalMs,
                timeoutSeconds: _settings.ComfyUITimeoutSeconds,
                resolution: _localFlux2KleinResolution,
                diffusionModelName: _settings.ComfyUIDiffusionModelName,
                checkpointName: _settings.ComfyUICheckpointName,
                vaeName: _settings.ComfyUIVaeName,
                textEncoderName: _settings.ComfyUITextEncoderName,
                textEncoder2Name: _settings.ComfyUITextEncoder2Name,
                loraName: _settings.ComfyUILoraName,
                loraModelStrength: _settings.ComfyUILoraModelStrength,
                loraClipStrength: _settings.ComfyUILoraClipStrength,
                modelName: modelName,
                filenamePrefix: filenamePrefix);
        }

        private ComfyUIFlux2KleinGenerator LocalZImageTurbo_Custom()
        {
            var workflowName = !string.IsNullOrWhiteSpace(_settings.ComfyUIZImageWorkflowName)
                ? _settings.ComfyUIZImageWorkflowName
                : "z-image-turbo";

            return new ComfyUIFlux2KleinGenerator(
                _settings.ComfyUIBaseUrl,
                _settings.ComfyUIZImageWorkflowPath,
                _concurrency,
                _stats,
                name: workflowName,
                pollIntervalMs: _settings.ComfyUIPollIntervalMs,
                timeoutSeconds: _settings.ComfyUITimeoutSeconds,
                resolution: _localFlux2KleinResolution,
                diffusionModelName: _settings.ComfyUIZImageDiffusionModelName,
                checkpointName: _settings.ComfyUIZImageCheckpointName,
                vaeName: _settings.ComfyUIZImageVaeName,
                textEncoderName: _settings.ComfyUIZImageTextEncoderName,
                textEncoder2Name: _settings.ComfyUIZImageTextEncoder2Name,
                loraName: _settings.ComfyUIZImageLoraName,
                loraModelStrength: _settings.ComfyUIZImageLoraModelStrength,
                loraClipStrength: _settings.ComfyUIZImageLoraClipStrength,
                apiType: ImageGeneratorApiType.LocalZImage,
                modelName: "Z-Image Turbo",
                filenamePrefix: "local_z_image_turbo",
                workflowPathSettingName: nameof(Settings.ComfyUIZImageWorkflowPath),
                warnWhenUncensoredWithoutAblatedEncoder: false);
        }

        // ---------- Recraft ----------

        private RecraftGenerator RecraftAnyStyle() =>
            new RecraftGenerator(_settings.RecraftApiKey, _concurrency,
                RecraftImageSize._1365x1024, RecraftStyle.any, null, null, null,
                _stats, "");

        private RecraftGenerator RecraftRealisticStudioPortrait() =>
            new RecraftGenerator(_settings.RecraftApiKey, _concurrency,
                RecraftImageSize._2048x1024, RecraftStyle.realistic_image,
                null, null, RecraftRealisticImageSubstyle.studio_portrait,
                _stats, "");

        private RecraftGenerator RecraftVectorLineArt() =>
            new RecraftGenerator(_settings.RecraftApiKey, _concurrency,
                RecraftImageSize._1365x1024, RecraftStyle.vector_illustration,
                RecraftVectorIllustrationSubstyle.line_art, null, null,
                _stats, "");

        // ---------- Recraft V4 (drop-in upgrade over V3) ----------
        // V4 raster is priced identically to V3 at $0.04/image and claims better
        // prompt adherence + text rendering. V4 Pro is $0.25 for high-res, print-
        // ready output. Pass model: RecraftModel.recraftv4 or .recraftv4_pro to
        // RecraftGenerator and everything else (style/substyle/artistic_level)
        // works the same.
        //
        // IMPORTANT: V4/V4.1 use a DIFFERENT size set than V2/V3. The old
        // 1365x1024 / 2048x1024 etc. are rejected with invalid_request_parameter.
        // Standard models: 1:1 is 1024x1024 (others: 1536x768, 1280x832,
        // 1216x896, ...). Pro models: 1:1 is 2048x2048 (others: 3072x1536,
        // 2560x1664, 2432x1792, ...). See recraft.ai/docs appendix.

        private RecraftGenerator RecraftV4AnyStyle() =>
            new RecraftGenerator(_settings.RecraftApiKey, _concurrency,
                RecraftImageSize._1024x1024, RecraftStyle.any, null, null, null,
                _stats, "", model: RecraftModel.recraftv4);

        private RecraftGenerator RecraftV4RealisticStudioPortrait() =>
            new RecraftGenerator(_settings.RecraftApiKey, _concurrency,
                RecraftImageSize._1024x1024, RecraftStyle.realistic_image,
                null, null, RecraftRealisticImageSubstyle.studio_portrait,
                _stats, "", model: RecraftModel.recraftv4);

        private RecraftGenerator RecraftV4VectorLineArt() =>
            new RecraftGenerator(_settings.RecraftApiKey, _concurrency,
                RecraftImageSize._1024x1024, RecraftStyle.vector_illustration,
                RecraftVectorIllustrationSubstyle.line_art, null, null,
                _stats, "", model: RecraftModel.recraftv4);

        private RecraftGenerator RecraftV4ProRealisticPortrait() =>
            new RecraftGenerator(_settings.RecraftApiKey, _concurrency,
                RecraftImageSize._2048x2048, RecraftStyle.realistic_image,
                null, null, RecraftRealisticImageSubstyle.studio_portrait,
                _stats, "", model: RecraftModel.recraftv4_pro);

        private RecraftGenerator RecraftV4ProAnyStyle() =>
            new RecraftGenerator(_settings.RecraftApiKey, _concurrency,
                RecraftImageSize._2048x2048, RecraftStyle.any, null, null, null,
                _stats, "", model: RecraftModel.recraftv4_pro);

        // ---------- Recraft V4.1 (2026, current flagship) ----------
        // Drop-in over V4: better photorealism, new illustration styles, and
        // strong short-prompt aesthetics. API model strings: recraftv4_1 /
        // recraftv4_1_pro (the API's own default model is now recraftv4_1).
        // Same style/substyle/artistic_level plumbing as V3/V4, and the same
        // V4 size set (1024x1024 standard / 2048x2048 pro for 1:1).

        private RecraftGenerator RecraftV41AnyStyle() =>
            new RecraftGenerator(_settings.RecraftApiKey, _concurrency,
                RecraftImageSize._1024x1024, RecraftStyle.any, null, null, null,
                _stats, "", model: RecraftModel.recraftv4_1);

        private RecraftGenerator RecraftV41RealisticStudioPortrait() =>
            new RecraftGenerator(_settings.RecraftApiKey, _concurrency,
                RecraftImageSize._1024x1024, RecraftStyle.realistic_image,
                null, null, RecraftRealisticImageSubstyle.studio_portrait,
                _stats, "", model: RecraftModel.recraftv4_1);

        private RecraftGenerator RecraftV41ProAnyStyle() =>
            new RecraftGenerator(_settings.RecraftApiKey, _concurrency,
                RecraftImageSize._2048x2048, RecraftStyle.any, null, null, null,
                _stats, "", model: RecraftModel.recraftv4_1_pro);

        // ---------- xAI Grok Imagine ----------
        //
        // Two models, same REST endpoint:
        //   grok-imagine-image       legacy 1.0, $0.02/image
        //   grok-imagine-image-2.0   current model, $0.04-$0.08/image
        //
        // aspect_ratio accepts the xAI-documented set ("1:1", "3:4", "4:3",
        // "16:9", "9:16", "2:3", "3:2", "9:19.5", "19.5:9", "9:20", "20:9",
        // "1:2", "2:1", "21:9", "5:2", "auto"). The 2.0 model accepts
        // low|medium|auto quality. The 1.0 model accepts no quality field.

        // The legacy model receives no unsupported quality field.
        public GrokImagineGenerator GrokImagine_Square() =>
            new GrokImagineGenerator(_settings.XAIGrokApiKey, _concurrency,
                ImageGeneratorApiType.GrokImagine, _stats, "",
                aspectRatio: "1:1", quality: "", resolution: "2k", settings: _settings, baseUrl: _settings.XAIBaseUrl);

        public GrokImagineGenerator GrokImagine1k_Square() =>
            new GrokImagineGenerator(_settings.XAIGrokApiKey, _concurrency,
                ImageGeneratorApiType.GrokImagine, _stats, "1k",
                aspectRatio: "1:1", quality: "", resolution: "1k", settings: _settings, baseUrl: _settings.XAIBaseUrl);

        public GrokImagineGenerator GrokImagine_Wide() =>
            new GrokImagineGenerator(_settings.XAIGrokApiKey, _concurrency,
                ImageGeneratorApiType.GrokImagine, _stats, "",
                aspectRatio: "16:9", quality: "", resolution: "2k", settings: _settings, baseUrl: _settings.XAIBaseUrl);

        public GrokImagineGenerator GrokImagine_Portrait() =>
            new GrokImagineGenerator(_settings.XAIGrokApiKey, _concurrency,
                ImageGeneratorApiType.GrokImagine, _stats, "",
                aspectRatio: "3:4", quality: "", resolution: "2k", settings: _settings, baseUrl: _settings.XAIBaseUrl);

        public GrokImagineGenerator GrokImaginePro_Square() =>
            new GrokImagineGenerator(_settings.XAIGrokApiKey, _concurrency,
                ImageGeneratorApiType.GrokImaginePro, _stats, "",
                aspectRatio: "1:1", quality: "medium", resolution: "2k", settings: _settings, baseUrl: _settings.XAIBaseUrl);

        public GrokImagineGenerator GrokImaginePro_Portrait() =>
            new GrokImagineGenerator(_settings.XAIGrokApiKey, _concurrency,
                ImageGeneratorApiType.GrokImaginePro, _stats, "",
                aspectRatio: "3:4", quality: "medium", resolution: "2k", settings: _settings, baseUrl: _settings.XAIBaseUrl);

        // ---------- xAI Grok Imagine VIDEO ----------
        //
        // grok-imagine-video via the async /v1/videos/generations endpoint
        // (start + poll). Duration 1-15s; resolution 480p/720p/1080p; per-
        // second billing (roughly $0.05/s at 480p). The generator downloads
        // the mp4 itself into {day}\Video\ and contributes a PNG "video card"
        // to combined grids, so it multiplexes alongside image generators.

        public GrokImagineVideoGenerator GrokVideo_Wide() =>
            new GrokImagineVideoGenerator(_settings.XAIGrokApiKey, _concurrency,
                _stats, _settings, "",
                aspectRatio: "16:9", resolution: "480p", durationSeconds: 6);

        public GrokImagineVideoGenerator GrokVideo_Wide720p() =>
            new GrokImagineVideoGenerator(_settings.XAIGrokApiKey, _concurrency,
                _stats, _settings, "",
                aspectRatio: "16:9", resolution: "720p", durationSeconds: 8);

        // ---------- Google ----------
        //
        // June 2026: ALL dedicated Imagen endpoints shut down 06-24..30.
        // Gemini image models ("Nano Banana") are the replacement family:
        //   gemini-nano-banana-3    (Nano Banana 3) — latest, native alpha, up to 8K
        //   gemini-nano-banana-2.1  (Nano Banana 2.1) — fast/cheap tier
        //   gemini-3-pro-image      (Nano Banana Pro) — reasoning tier, 4K-capable
        // All take an optional aspectRatio ("1:1","2:3","3:2","3:4","4:3",
        // "4:5","5:4","9:16","16:9","21:9", plus 1:4/4:1/1:8/8:1 on 2.1/3) and
        // imageSize ("1K","2K","4K", plus "8K" on 3 — uppercase K). 2K is the
        // default here. On Pro it costs the same tokens as 1K; on 2.1 and 3
        // each size step costs more.
        // These need only GoogleGeminiApiKey (AI Studio key) — no Vertex
        // project/service-account setup like the dead Imagen path required.

        private GoogleGenerator GeminiNanoBanana3() =>
            new GoogleGenerator(ImageGeneratorApiType.GoogleNanoBanana3,
                _settings.GoogleGeminiApiKey, _concurrency, _stats,
                aspectRatio: "1:1", imageSize: "2K");

        private GoogleGenerator GeminiNanoBanana3_4K() =>
            new GoogleGenerator(ImageGeneratorApiType.GoogleNanoBanana3,
                _settings.GoogleGeminiApiKey, _concurrency, _stats,
                aspectRatio: "1:1", imageSize: "4K");

        private GoogleGenerator GeminiNanoBanana() =>
            new GoogleGenerator(ImageGeneratorApiType.GoogleNanoBanana,
                _settings.GoogleGeminiApiKey, _concurrency, _stats,
                aspectRatio: "1:1", imageSize: "2K");

        private GoogleGenerator GeminiNanoBananaPro() =>
            new GoogleGenerator(ImageGeneratorApiType.GoogleNanoBananaPro,
                _settings.GoogleGeminiApiKey, _concurrency, _stats,
                aspectRatio: "1:1", imageSize: "2K");

        // Direct replacement for the old GoogleImagen4_2_5() slot: tall
        // portrait output on the cheap flash tier. Imagen's "2:5" has no
        // exact Gemini equivalent; 9:16 is the closest supported ratio.
        private GoogleGenerator GeminiNanoBananaTallPortrait() =>
            new GoogleGenerator(ImageGeneratorApiType.GoogleNanoBanana,
                _settings.GoogleGeminiApiKey, _concurrency, _stats,
                aspectRatio: "9:16", imageSize: "2K");

        private GoogleGenerator GeminiNanoBananaPro4K() =>
            new GoogleGenerator(ImageGeneratorApiType.GoogleNanoBananaPro,
                _settings.GoogleGeminiApiKey, _concurrency, _stats,
                aspectRatio: "1:1", imageSize: "4K");

#pragma warning disable CS0618 // kept until the Imagen shutdown actually lands
        private GoogleImagen4Generator GoogleImagen4_2_5() =>
            new GoogleImagen4Generator(_settings.GoogleGeminiApiKey, _concurrency,
                _stats, "", "2:5", "BLOCK_NONE",
                location: _settings.GoogleCloudLocation,
                projectId: _settings.GoogleCloudProjectId,
                googleServiceAccountKeyPath: _settings.GoogleServiceAccountKeyPath);
#pragma warning restore CS0618
    }
}
