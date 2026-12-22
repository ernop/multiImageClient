#nullable enable
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace MultiImageClient
{
    // Multi-turn text+image chat against the frontier text models used as the
    // goal loop "manager". The conversation is client-held: every call sends
    // the complete history (system prompt, user turns with images, assistant
    // turns as plain text). Assistant turns are replayed as TEXT ONLY — never
    // provider thinking/reasoning blocks — so a forked or edited history is
    // always a valid request on every provider (Claude 5 rejects thinking
    // blocks whose prefix changed). Every provider failure throws; nothing here
    // substitutes or retries with a different model.
    //
    // Images travel at the renderer's full resolution (owner requirement
    // 2026-09-04). Because the whole history is resent on every call, a
    // 30-turn loop can carry 30 multi-megabyte originals in one request. To
    // keep the shared-site process within its memory budget, image bytes are
    // loaded one at a time while the JSON body is streamed to a temp file,
    // and the request is sent from that file.

    // One image payload, produced on demand by the loader so that at most one
    // image's bytes are resident while the request body is written.
    public sealed class ManagerChatImagePayload
    {
        public required byte[] Bytes { get; init; }
        public required string Mime { get; init; }
        // Human label written into the redacted wire copy instead of the
        // base64: identity, dimensions, and exactly what conformance (if any)
        // was applied for this call.
        public required string Label { get; init; }
    }

    public sealed class ManagerChatImage
    {
        public required Func<CancellationToken, Task<ManagerChatImagePayload>> Load { get; init; }
    }

    public sealed class ManagerChatMessage
    {
        // "user" or "assistant".
        public required string Role { get; init; }
        public required string Text { get; init; }
        public IReadOnlyList<ManagerChatImage> Images { get; init; } = Array.Empty<ManagerChatImage>();
    }

    public sealed class ManagerChatReply
    {
        public required string Text { get; init; }
        // Provider-native reasoning where the API returns it (OpenAI reasoning
        // summaries, Claude thinking blocks, Gemini thought parts). Empty when
        // the provider returned none.
        public required string ProviderReasoning { get; init; }
        public required string RawResponse { get; init; }
        // Exact request JSON with every base64 image payload replaced by a
        // short placeholder — what the UI shows as "everything sent".
        public required string RedactedRequest { get; init; }
        // Exact byte length of the request body that was sent.
        public required long RequestBytes { get; init; }
        // The provider's own statement that this reply is not a normal
        // completion: a refusal, a safety block, or a length cut-off. Null on
        // an ordinary end-of-turn. The caller treats a non-null value as the
        // step's error and never parses Text as a design.
        public string? ProviderStop { get; init; }
        public int? InputTokens { get; init; }
        public int? OutputTokens { get; init; }
        public required long Ms { get; init; }
        public required string Model { get; init; }
    }

    public interface IManagerChatClient
    {
        string Model { get; }
        Task<ManagerChatReply> CompleteAsync(
            string systemPrompt,
            IReadOnlyList<ManagerChatMessage> history,
            CancellationToken ct);
    }

    // The provider's PUBLISHED hard limits on image input. These are the only
    // reasons an image is ever changed before it reaches the manager; there is
    // no app-side resolution preference. Null = the provider publishes no such
    // limit. Sources are cited per definition below (all read 2026-09-04).
    public sealed class ManagerImageLimits
    {
        // Per-image cap on the base64-encoded size (Anthropic states its cap
        // this way and rejects with the encoded byte count).
        public long? MaxImageBase64Bytes { get; init; }
        // Per-image cap on the raw file size.
        public long? MaxImageRawBytes { get; init; }
        // Per-image cap on either pixel dimension.
        public int? MaxEdgePx { get; init; }
        // Stricter per-image pixel cap that applies when the request carries
        // more than ManyImagesThreshold images (Anthropic: 2000 px above 20).
        public int? MaxEdgePxWhenMany { get; init; }
        public int? ManyImagesThreshold { get; init; }
        // Per-image cap on 32x32 patches after the provider's own resizing
        // (OpenAI rejects, rather than resizes, above this).
        public int? MaxPatches32 { get; init; }
        // Cap on the whole request body.
        public long? MaxRequestBytes { get; init; }
        // Image MIME types the provider accepts.
        public required IReadOnlyList<string> AcceptedMimes { get; init; }
        public required string Source { get; init; }

        public static readonly IReadOnlyList<string> PngJpegWebp = new[] { "image/png", "image/jpeg", "image/webp" };
        public static readonly IReadOnlyList<string> PngJpeg = new[] { "image/png", "image/jpeg" };

        public int? EffectiveMaxEdgePx(int imagesInRequest)
        {
            if (MaxEdgePxWhenMany != null && ManyImagesThreshold != null && imagesInRequest > ManyImagesThreshold.Value)
            {
                return MaxEdgePx == null ? MaxEdgePxWhenMany : Math.Min(MaxEdgePx.Value, MaxEdgePxWhenMany.Value);
            }
            return MaxEdgePx;
        }

        public static long Base64Length(long rawBytes) => (rawBytes + 2) / 3 * 4;

        public static int Patches32(int width, int height)
            => (int)Math.Ceiling(width / 32.0) * (int)Math.Ceiling(height / 32.0);
    }

    public sealed class ManagerDefinition
    {
        public required string Key { get; init; }
        public required string Label { get; init; }
        public required string Provider { get; init; }
        public required string Model { get; init; }
        public required string SettingsKeyName { get; init; }
        // Published USD per million tokens (input, output). Null = no verified
        // price on file; the UI then shows token counts without a dollar figure.
        // Read them through PricesAt so a published price change applies.
        public decimal? InputUsdPerMTok { get; init; }
        public decimal? OutputUsdPerMTok { get; init; }
        public ManagerPriceChange? PriceChange { get; init; }
        // Sent as the provider's output-token cap. Thinking counts against it
        // on every provider in the catalog.
        public int MaxOutputTokens { get; init; } = ManagerChatHttp.MaxOutputTokens;
        public required string Detail { get; init; }
        public required ManagerImageLimits ImageLimits { get; init; }

        public (decimal? InputUsdPerMTok, decimal? OutputUsdPerMTok) PricesAt(DateTimeOffset at)
            => PriceChange != null && at >= PriceChange.StartsAt
                ? (PriceChange.InputUsdPerMTok, PriceChange.OutputUsdPerMTok)
                : (InputUsdPerMTok, OutputUsdPerMTok);
    }

    // A published future price: calls from StartsAt on use these rates.
    public sealed record ManagerPriceChange(DateTimeOffset StartsAt, decimal InputUsdPerMTok, decimal OutputUsdPerMTok);

    public static class ManagerCatalog
    {
        public const string KeyGpt63Astra = "manager-gpt-6.3-astra";
        public const string KeyGpt62Astra = "manager-gpt-6.2-astra";
        public const string KeyGpt62Sol = "manager-gpt-6.2-sol";
        public const string KeyGpt61Terra = "manager-gpt-6.1-terra";
        public const string KeyGpt6Astra = "manager-gpt-6-astra";
        public const string KeyGpt56Sol = "manager-gpt-5.6-sol";
        public const string KeyClaudeFable52 = "manager-claude-fable-5-2";
        public const string KeyClaudeFable51 = "manager-claude-fable-5-1";
        public const string KeyClaudeOpus56 = "manager-claude-opus-5-6";
        public const string KeyClaudeOpus55 = "manager-claude-opus-5-5";
        public const string KeyClaudeSonnet55 = "manager-claude-sonnet-5-5";
        public const string KeyClaudeHaiku55 = "manager-claude-haiku-5-5";
        public const string KeyClaudeOpus5 = "manager-claude-opus-5";
        public const string KeyClaudeSonnet5 = "manager-claude-sonnet-5";
        // Saved goal loops store this key; it kept its 3.5 name when the
        // entry moved to gemini-3.8-flash on 2026-10-30.
        public const string KeyGeminiFlash = "manager-gemini-3.5-flash";
        public const string KeyGemini4Neon = "manager-gemini-4-neon";
        public const string KeyGemini4Carbon = "manager-gemini-4-carbon";
        public const string KeyGemini4Hydrogen = "manager-gemini-4-hydrogen";
        public const string KeyGemini4Argon = "manager-gemini-4-argon";
        public const string KeyGrok47 = "manager-grok-4.7";
        public const string KeyGrok46 = "manager-grok-4.6";

        // Preselected in the goal form's manager selector when available.
        public const string DefaultKey = KeyGemini4Neon;

        // developers.openai.com/api/docs/guides/images-vision (2026-09-04):
        // 512 MB total payload, 1,500 images, 30,000 patches per image after
        // the detail level's resizing; detail "original" preserves dimensions
        // for gpt-5.6-*. Live-verified same day: an 8.4 MB 2496x1664 PNG at
        // "original" = 6,010 image tokens (2,924 at "high").
        public static readonly ManagerImageLimits OpenAiLimits = new()
        {
            MaxPatches32 = 30_000,
            MaxRequestBytes = 512L * 1024 * 1024,
            AcceptedMimes = ManagerImageLimits.PngJpegWebp,
            Source = "OpenAI images-vision guide: 512 MB request, 30,000 patches/image, detail original",
        };

        // platform.claude.com/docs/en/build-with-claude/vision (2026-09-04):
        // 10 MB base64-encoded per image on the direct API, 8000x8000 px,
        // 2000 px per side when a request carries more than 20 images, 32 MB
        // per request. Live-verified same day: 11,174,516 base64 bytes
        // rejected with "image exceeds 10 MB maximum ... > 10485760 bytes".
        public static readonly ManagerImageLimits AnthropicLimits = new()
        {
            MaxImageBase64Bytes = 10L * 1024 * 1024,
            MaxEdgePx = 8000,
            MaxEdgePxWhenMany = 2000,
            ManyImagesThreshold = 20,
            MaxRequestBytes = 32L * 1024 * 1024,
            AcceptedMimes = ManagerImageLimits.PngJpegWebp,
            Source = "Anthropic vision docs: 10 MB base64/image, 8000 px (2000 px above 20 images), 32 MB request",
        };

        // ai.google.dev/gemini-api/docs/file-input-methods (2026-09-04):
        // inline data 100 MB per request (raised from 20 MB); png/jpeg/webp/
        // bmp. Per-part mediaResolution MEDIA_RESOLUTION_ULTRA_HIGH is the
        // highest vision budget (2,240 tokens); live-verified on v1beta.
        public static readonly ManagerImageLimits GeminiLimits = new()
        {
            MaxRequestBytes = 100L * 1024 * 1024,
            AcceptedMimes = ManagerImageLimits.PngJpegWebp,
            Source = "Gemini file-input-methods: 100 MB inline request; ULTRA_HIGH media resolution",
        };

        // docs.x.ai/developers/models (2026-09-04): 20 MiB per image, no image
        // count limit, jpg/jpeg or png only. Live-verified same day: an 11 MB
        // image fails with "Response is too large to store" unless
        // store=false; the detail field has no effect on token count.
        // Request cap probed live 2026-09-12 from the production host: an
        // 81.9 MB critique request was rejected HTTP 413 "length limit
        // exceeded"; synthetic bodies of 48 MiB passed the size check (failed
        // later as invalid_image, as intended) and 50 MiB returned 413. The
        // limit is undocumented, so the cap below is the largest verified
        // passing size, 48 MiB.
        public static readonly ManagerImageLimits XaiLimits = new()
        {
            MaxImageRawBytes = 20L * 1024 * 1024,
            MaxRequestBytes = 48L * 1024 * 1024,
            AcceptedMimes = ManagerImageLimits.PngJpeg,
            Source = "xAI models page: 20 MiB/image, jpg/png only; store=false required for large images; 48 MiB request cap probed 2026-09-12 (HTTP 413 at 50 MiB)",
        };

        // Model IDs updated 2026-11-19: added GPT-6.2 Astra ($8/$40), GPT-6.2
        // Sol ($2/$10), GPT-6.1 Terra ($1/$5), Claude Fable 5.2 ($8/$40),
        // Claude Haiku 5.5 ($0.10/$0.50), Gemini 4 Neon ($3/$15, 65K cap),
        // Gemini 4 Carbon ($2/$10 through 2026-11-30, $4/$20 from 2026-12-01,
        // 32K cap), Gemini 4 Hydrogen ($1.50/$7.50, 65K cap), and Grok 4.7
        // ($2/$6). Existing keys stay intact so saved loops and prompt history
        // keep their exact recorded model identity.
        public static readonly IReadOnlyList<ManagerDefinition> All = new[]
        {
            new ManagerDefinition
            {
                Key = KeyGpt63Astra, Label = "GPT-6.3 Astra", Provider = "openai", Model = "gpt-6.3-astra",
                SettingsKeyName = nameof(Settings.OpenAIApiKey),
                InputUsdPerMTok = 8m, OutputUsdPerMTok = 40m,
                Detail = "OpenAI Responses API flagship (2026-12) with reasoning summaries, JSON output, and full-resolution image input. Above 272K input tokens bills 2x input and 1.5x output.",
                ImageLimits = OpenAiLimits,
            },
            new ManagerDefinition
            {
                Key = KeyGpt62Astra, Label = "GPT-6.2 Astra", Provider = "openai", Model = "gpt-6.2-astra",
                SettingsKeyName = nameof(Settings.OpenAIApiKey),
                InputUsdPerMTok = 8m, OutputUsdPerMTok = 40m,
                Detail = "OpenAI Responses API flagship (2026-11-18) with reasoning summaries, JSON output, and full-resolution image input. Above 272K input tokens bills 2x input and 1.5x output.",
                ImageLimits = OpenAiLimits,
            },
            new ManagerDefinition
            {
                Key = KeyGpt62Sol, Label = "GPT-6.2 Sol", Provider = "openai", Model = "gpt-6.2-sol",
                SettingsKeyName = nameof(Settings.OpenAIApiKey),
                InputUsdPerMTok = 2m, OutputUsdPerMTok = 10m,
                Detail = "OpenAI Responses API everyday frontier model (2026-11-18) with reasoning summaries, JSON output, and full-resolution image input. Above 272K input tokens bills 2x input and 1.5x output.",
                ImageLimits = OpenAiLimits,
            },
            new ManagerDefinition
            {
                Key = KeyGpt61Terra, Label = "GPT-6.1 Terra", Provider = "openai", Model = "gpt-6.1-terra",
                SettingsKeyName = nameof(Settings.OpenAIApiKey),
                InputUsdPerMTok = 1m, OutputUsdPerMTok = 5m,
                Detail = "OpenAI Responses API fast lower-cost GPT-6 model with reasoning summaries and full-resolution image input.",
                ImageLimits = OpenAiLimits,
            },
            new ManagerDefinition
            {
                Key = KeyGpt6Astra, Label = "GPT-6 Astra", Provider = "openai", Model = "gpt-6-astra",
                SettingsKeyName = nameof(Settings.OpenAIApiKey),
                InputUsdPerMTok = 10m, OutputUsdPerMTok = 50m,
                Detail = "OpenAI Responses API with reasoning summaries, JSON output, and full-resolution image input.",
                ImageLimits = OpenAiLimits,
            },
            new ManagerDefinition
            {
                Key = KeyGpt56Sol, Label = "GPT-5.6 Sol", Provider = "openai", Model = "gpt-5.6-sol",
                SettingsKeyName = nameof(Settings.OpenAIApiKey),
                Detail = "OpenAI Responses API with reasoning summaries; JSON object output mode; images at detail original (full resolution).",
                ImageLimits = OpenAiLimits,
            },
            new ManagerDefinition
            {
                Key = KeyClaudeFable52, Label = "Fable 5.2", Provider = "anthropic", Model = "claude-fable-5-2",
                SettingsKeyName = nameof(Settings.AnthropicApiKey),
                InputUsdPerMTok = 8m, OutputUsdPerMTok = 40m,
                Detail = "Anthropic Messages API flagship (2026-11-09). Adaptive thinking is always on; thinking blocks are shown as provider reasoning.",
                ImageLimits = AnthropicLimits,
            },
            new ManagerDefinition
            {
                Key = KeyClaudeOpus56, Label = "Opus 5.6", Provider = "anthropic", Model = "claude-opus-5-6",
                SettingsKeyName = nameof(Settings.AnthropicApiKey),
                InputUsdPerMTok = 4m, OutputUsdPerMTok = 20m,
                Detail = "Anthropic Messages API flagship (2026-12). 1M context, 128K output. Adaptive thinking is always on; thinking blocks are requested with display=summarized and shown as provider reasoning.",
                ImageLimits = AnthropicLimits,
            },
            new ManagerDefinition
            {
                Key = KeyClaudeOpus55, Label = "Opus 5.5", Provider = "anthropic", Model = "claude-opus-5-5",
                SettingsKeyName = nameof(Settings.AnthropicApiKey),
                InputUsdPerMTok = 4m, OutputUsdPerMTok = 20m,
                Detail = "Anthropic Messages API with adaptive thinking.",
                ImageLimits = AnthropicLimits,
            },
            new ManagerDefinition
            {
                Key = KeyClaudeSonnet55, Label = "Sonnet 5.5", Provider = "anthropic", Model = "claude-sonnet-5-5",
                SettingsKeyName = nameof(Settings.AnthropicApiKey),
                InputUsdPerMTok = 2m, OutputUsdPerMTok = 10m,
                Detail = "Anthropic Messages API with adaptive thinking.",
                ImageLimits = AnthropicLimits,
            },
            new ManagerDefinition
            {
                Key = KeyClaudeHaiku55, Label = "Haiku 5.5", Provider = "anthropic", Model = "claude-haiku-5-5",
                SettingsKeyName = nameof(Settings.AnthropicApiKey),
                InputUsdPerMTok = 0.10m, OutputUsdPerMTok = 0.50m,
                Detail = "Anthropic Messages API fast low-cost tier with adaptive thinking.",
                ImageLimits = AnthropicLimits,
            },
            new ManagerDefinition
            {
                Key = KeyClaudeFable51, Label = "Fable 5.1", Provider = "anthropic", Model = "claude-fable-5-1",
                SettingsKeyName = nameof(Settings.AnthropicApiKey),
                InputUsdPerMTok = 10m, OutputUsdPerMTok = 50m,
                Detail = "Anthropic Messages API. Adaptive thinking is always on; thinking blocks are shown as provider reasoning.",
                ImageLimits = AnthropicLimits,
            },
            new ManagerDefinition
            {
                Key = KeyClaudeOpus5, Label = "Opus 5", Provider = "anthropic", Model = "claude-opus-5",
                SettingsKeyName = nameof(Settings.AnthropicApiKey),
                InputUsdPerMTok = 5m, OutputUsdPerMTok = 25m,
                Detail = "Anthropic Messages API with adaptive thinking.",
                ImageLimits = AnthropicLimits,
            },
            new ManagerDefinition
            {
                Key = KeyClaudeSonnet5, Label = "Sonnet 5", Provider = "anthropic", Model = "claude-sonnet-5",
                SettingsKeyName = nameof(Settings.AnthropicApiKey),
                InputUsdPerMTok = 2m, OutputUsdPerMTok = 10m,
                Detail = "Anthropic Messages API with adaptive thinking.",
                ImageLimits = AnthropicLimits,
            },
            new ManagerDefinition
            {
                Key = KeyGemini4Neon, Label = "Gemini 4 Neon", Provider = "google", Model = "gemini-4-neon",
                SettingsKeyName = nameof(Settings.GoogleGeminiApiKey),
                InputUsdPerMTok = 3m, OutputUsdPerMTok = 15m,
                Detail = "Google generateContent flagship Gemini 4 model with high thinking level, thought parts returned, and MEDIA_RESOLUTION_ULTRA_HIGH image input. $3 in / $15 out per million tokens.",
                ImageLimits = GeminiLimits,
            },
            new ManagerDefinition
            {
                Key = KeyGemini4Carbon, Label = "Gemini 4 Carbon", Provider = "google", Model = "gemini-4-carbon",
                SettingsKeyName = nameof(Settings.GoogleGeminiApiKey),
                InputUsdPerMTok = 2m, OutputUsdPerMTok = 10m,
                PriceChange = new ManagerPriceChange(new DateTimeOffset(2026, 12, 1, 0, 0, 0, TimeSpan.FromHours(-8)), 4m, 20m),
                MaxOutputTokens = ManagerChatHttp.Gemini4MaxOutputTokens,
                Detail = "Google generateContent Gemini 4 Carbon model with high thinking level and MEDIA_RESOLUTION_ULTRA_HIGH image input. One reply holds at most 32,768 tokens, thinking included. Introductory price $2 in / $10 out per million tokens through 2026-11-30, then $4 / $20.",
                ImageLimits = GeminiLimits,
            },
            new ManagerDefinition
            {
                Key = KeyGemini4Hydrogen, Label = "Gemini 4 Hydrogen", Provider = "google", Model = "gemini-4-hydrogen",
                SettingsKeyName = nameof(Settings.GoogleGeminiApiKey),
                InputUsdPerMTok = 1.50m, OutputUsdPerMTok = 7.50m,
                Detail = "Google generateContent fast lower-cost Gemini 4 model with high thinking level and MEDIA_RESOLUTION_ULTRA_HIGH image input. $1.50 in / $7.50 out per million tokens.",
                ImageLimits = GeminiLimits,
            },
            new ManagerDefinition
            {
                Key = KeyGemini4Argon, Label = "Gemini 4 Argon", Provider = "google", Model = "gemini-4-argon",
                SettingsKeyName = nameof(Settings.GoogleGeminiApiKey),
                InputUsdPerMTok = 2m, OutputUsdPerMTok = 10m,
                // The pricing page names a date only. Google Cloud billing
                // days run on Pacific time, so the change starts 08:00 UTC.
                PriceChange = new ManagerPriceChange(new DateTimeOffset(2026, 12, 1, 0, 0, 0, TimeSpan.FromHours(-8)), 4m, 20m),
                MaxOutputTokens = ManagerChatHttp.Gemini4MaxOutputTokens,
                Detail = "Google generateContent with high thinking level and thought parts returned; JSON MIME output mode; images at MEDIA_RESOLUTION_ULTRA_HIGH. One reply holds at most 32,768 tokens, thinking included. Introductory price $2 in / $10 out per million tokens through 2026-11-30, then $4 / $20.",
                ImageLimits = GeminiLimits,
            },
            new ManagerDefinition
            {
                Key = KeyGeminiFlash, Label = "Gemini 3.8 Flash", Provider = "google", Model = "gemini-3.8-flash",
                SettingsKeyName = nameof(Settings.GoogleGeminiApiKey),
                InputUsdPerMTok = 0.75m, OutputUsdPerMTok = 3.75m,
                PriceChange = new ManagerPriceChange(new DateTimeOffset(2027, 1, 1, 0, 0, 0, TimeSpan.FromHours(-8)), 1.50m, 7.50m),
                Detail = "Google generateContent with high thinking level and thought parts returned; JSON MIME output mode; images at MEDIA_RESOLUTION_ULTRA_HIGH. Introductory price $0.75 in / $3.75 out per million tokens through 2026; $1.50 / $7.50 from 2027-01-01.",
                ImageLimits = GeminiLimits,
            },
            new ManagerDefinition
            {
                Key = KeyGrok47, Label = "Grok 4.7", Provider = "xai", Model = "grok-4.7",
                SettingsKeyName = nameof(Settings.XAIGrokApiKey),
                InputUsdPerMTok = 2m, OutputUsdPerMTok = 6m,
                Detail = "xAI Responses API flagship (api.x.ai), store=false so large images are accepted. $2 in / $6 out per million tokens.",
                ImageLimits = XaiLimits,
            },
            new ManagerDefinition
            {
                Key = KeyGrok46, Label = "Grok 4.6", Provider = "xai", Model = "grok-4.6",
                SettingsKeyName = nameof(Settings.XAIGrokApiKey),
                Detail = "xAI Responses API (api.x.ai), store=false so large images are accepted.",
                ImageLimits = XaiLimits,
            },
        };

        public static ManagerDefinition? Find(string key)
            => All.FirstOrDefault(m => string.Equals(m.Key, key, StringComparison.Ordinal));

        public static ManagerDefinition? FindByModel(string model)
            => All.FirstOrDefault(m => string.Equals(m.Model, model, StringComparison.Ordinal));

        public static ManagerDefinition? FindByKeyOrModel(string? keyOrModel)
        {
            var trimmed = (keyOrModel ?? "").Trim();
            if (trimmed.Length == 0) return null;
            return Find(trimmed) ?? FindByModel(trimmed);
        }

        public static string? DescribeAvailabilityProblem(ManagerDefinition definition, Settings settings)
        {
            var value = definition.SettingsKeyName switch
            {
                nameof(Settings.OpenAIApiKey) => settings.OpenAIApiKey,
                nameof(Settings.AnthropicApiKey) => settings.AnthropicApiKey,
                nameof(Settings.GoogleGeminiApiKey) => settings.GoogleGeminiApiKey,
                nameof(Settings.XAIGrokApiKey) => settings.XAIGrokApiKey,
                _ => throw new InvalidOperationException($"Manager {definition.Key} names an unknown settings key {definition.SettingsKeyName}."),
            };
            return ProviderKeyValidator.DescribeTextKeyProblem(definition.SettingsKeyName, value);
        }

        public static IManagerChatClient Build(ManagerDefinition definition, Settings settings, bool expectJson = true)
        {
            var problem = DescribeAvailabilityProblem(definition, settings);
            if (problem != null)
            {
                throw new InvalidOperationException($"Manager {definition.Label} is not available: {problem}");
            }
            return definition.Provider switch
            {
                "openai" => new ResponsesApiManagerClient(
                    "https://api.openai.com/v1/responses", settings.OpenAIApiKey, definition, includeReasoningSummary: true, expectJson: expectJson),
                "xai" => new ResponsesApiManagerClient(
                    "https://api.x.ai/v1/responses", settings.XAIGrokApiKey, definition, includeReasoningSummary: false, expectJson: expectJson),
                "anthropic" => new AnthropicMessagesManagerClient(settings.AnthropicApiKey, definition),
                "google" => new GeminiManagerClient(settings.GoogleGeminiApiKey, definition, expectJson: expectJson),
                _ => throw new InvalidOperationException($"Manager {definition.Key} has unknown provider {definition.Provider}."),
            };
        }

        public static decimal? EstimateCostUsd(ManagerDefinition definition, int? inputTokens, int? outputTokens, DateTimeOffset at)
        {
            var (inputUsdPerMTok, outputUsdPerMTok) = definition.PricesAt(at);
            if (inputUsdPerMTok == null || outputUsdPerMTok == null
                || inputTokens == null || outputTokens == null)
            {
                return null;
            }
            // GPT-6 Astra, GPT-6.2 Astra/Sol, and GPT-6.3 Astra apply 2x input / 1.5x output
            // rates to the complete request above 272K input tokens.
            bool longContext = (definition.Key is KeyGpt6Astra or KeyGpt62Astra or KeyGpt63Astra or KeyGpt62Sol)
                && inputTokens.Value > 272_000;
            return (inputTokens.Value * inputUsdPerMTok.Value * (longContext ? 2m : 1m)
                + outputTokens.Value * outputUsdPerMTok.Value * (longContext ? 1.5m : 1m)) / 1_000_000m;
        }
    }

    internal static class ManagerChatHttp
    {
        public static readonly HttpClient Client = new()
        {
            Timeout = TimeSpan.FromMinutes(20),
        };

        // Output cap sent on every manager/critic call. Production loops on
        // 2026-09-12 hit the earlier 16,000 cap on Fable 5.1 (adaptive
        // thinking counts against max_tokens, so a long review plus the JSON
        // reply was cut off with stop_reason "max_tokens"). Published maxima:
        // Anthropic Claude 5 128K output; OpenAI Responses 128K
        // max_output_tokens; Gemini 3.8 Flash 65,536 maxOutputTokens; xAI
        // grok-4.6 accepted 65,536 live the same day. 64,000 fits every
        // provider without a per-provider table.
        public const int MaxOutputTokens = 64000;

        // Gemini 4 returns at most 32,768 tokens per non-streaming REST call,
        // thinking included. Google's long-decode guide (2026-10-29) states a
        // 400 above that and asks callers with lower caps to raise them to
        // 32,768. Longer output needs a continuationToken loop, which this
        // app does not run; a reply that reaches the cap ends MAX_TOKENS.
        public const int Gemini4MaxOutputTokens = 32_768;

        // Relaxed escaping keeps prompts and placeholders readable in the
        // stored copy (no \u003C for "<", no escaped non-ASCII); the body
        // remains valid JSON for every provider.
        private static readonly JsonWriterOptions WriterOptions = new()
        {
            Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
            Indented = false,
        };

        public static string Placeholder(ManagerChatImagePayload image, int ordinal)
            => $"<image {ordinal}: {image.Label}, {image.Mime}, {image.Bytes.Length:N0} bytes — base64 omitted from this copy>";

        // Writes the request body twice through the provider's writer: once
        // for real into a temp file (images loaded one at a time, base64
        // streamed by Utf8JsonWriter), once redacted into memory using the
        // labels collected during the real pass. Enforces the provider's
        // published request-size cap on the exact file length, then sends
        // the file. Nothing larger than one image plus the writer buffer is
        // resident at any point.
        public static async Task<ManagerChatReply> SendAsync(
            HttpRequestMessage request,
            string providerName,
            ManagerDefinition definition,
            Func<Utf8JsonWriter, Func<int, ManagerChatImage, Task<ManagerChatImagePayload>>, bool, Task> writePayload,
            Func<string, JsonElement, ManagerChatReply> parse,
            CancellationToken ct)
        {
            var tempPath = Path.Combine(Path.GetTempPath(), $"mic-manager-{Guid.NewGuid():N}.json");
            var labels = new List<ManagerChatImagePayload>();
            try
            {
                long requestBytes;
                await using (var file = new FileStream(tempPath, FileMode.CreateNew, FileAccess.Write, FileShare.None, 1 << 16, useAsync: true))
                await using (var writer = new Utf8JsonWriter(file, WriterOptions))
                {
                    await writePayload(writer, async (ordinal, image) =>
                    {
                        var payload = await image.Load(ct);
                        labels.Add(payload);
                        return payload;
                    }, false);
                    await writer.FlushAsync(ct);
                    requestBytes = file.Length;
                }

                var cap = definition.ImageLimits.MaxRequestBytes;
                if (cap != null && requestBytes > cap.Value)
                {
                    throw new InvalidOperationException(
                        $"{providerName}: the request body would be {requestBytes:N0} bytes with {labels.Count} image(s) at full resolution, "
                        + $"over the provider's published {cap.Value:N0}-byte request cap ({definition.ImageLimits.Source}). "
                        + "The loop stops rather than shrink or drop images; fork from an earlier entry to continue with fewer images.");
                }

                string redacted;
                using (var ms = new MemoryStream())
                {
                    await using (var writer = new Utf8JsonWriter(ms, WriterOptions))
                    {
                        await writePayload(writer, (ordinal, image) =>
                        {
                            var payload = labels[ordinal - 1];
                            return Task.FromResult(new ManagerChatImagePayload
                            {
                                Bytes = Encoding.UTF8.GetBytes(Placeholder(payload, ordinal)),
                                Mime = payload.Mime,
                                Label = payload.Label,
                            });
                        }, true);
                        await writer.FlushAsync(ct);
                    }
                    redacted = Encoding.UTF8.GetString(ms.ToArray());
                }

                var sw = Stopwatch.StartNew();
                string body;
                await using (var send = new FileStream(tempPath, FileMode.Open, FileAccess.Read, FileShare.Read, 1 << 16, useAsync: true))
                {
                    request.Content = new StreamContent(send);
                    request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/json") { CharSet = "utf-8" };
                    request.Content.Headers.ContentLength = requestBytes;
                    using var response = await Client.SendAsync(request, ct);
                    body = await response.Content.ReadAsStringAsync(ct);
                    sw.Stop();
                    if (!response.IsSuccessStatusCode)
                    {
                        throw new InvalidOperationException($"{providerName} returned HTTP {(int)response.StatusCode}: {body}");
                    }
                }

                using var doc = JsonDocument.Parse(body);
                var reply = parse(body, doc.RootElement);
                return new ManagerChatReply
                {
                    Text = reply.Text,
                    ProviderReasoning = reply.ProviderReasoning,
                    RawResponse = body,
                    RedactedRequest = redacted,
                    RequestBytes = requestBytes,
                    ProviderStop = reply.ProviderStop,
                    InputTokens = reply.InputTokens,
                    OutputTokens = reply.OutputTokens,
                    Ms = sw.ElapsedMilliseconds,
                    Model = reply.Model,
                };
            }
            finally
            {
                try { File.Delete(tempPath); } catch (IOException) { } catch (UnauthorizedAccessException) { }
            }
        }

        // Writes a data URI string value: "data:<mime>;base64,<...>". The
        // base64 string for one image is transient; nothing else is retained.
        public static void WriteDataUri(Utf8JsonWriter writer, string propertyName, ManagerChatImagePayload payload, bool redacted)
        {
            if (redacted)
            {
                writer.WriteString(propertyName, Encoding.UTF8.GetString(payload.Bytes));
                return;
            }
            writer.WriteString(propertyName, "data:" + payload.Mime + ";base64," + Convert.ToBase64String(payload.Bytes));
        }

        public static void WriteBase64OrPlaceholder(Utf8JsonWriter writer, string propertyName, ManagerChatImagePayload payload, bool redacted)
        {
            if (redacted)
            {
                writer.WriteString(propertyName, Encoding.UTF8.GetString(payload.Bytes));
                return;
            }
            writer.WriteBase64String(propertyName, payload.Bytes);
        }

        public static string? ReadString(JsonElement parent, string name)
        {
            if (parent.ValueKind == JsonValueKind.Object
                && parent.TryGetProperty(name, out var v)
                && v.ValueKind == JsonValueKind.String)
            {
                return v.GetString();
            }
            return null;
        }

        public static int? ReadInt(JsonElement parent, string name)
        {
            if (parent.ValueKind == JsonValueKind.Object
                && parent.TryGetProperty(name, out var v)
                && v.ValueKind == JsonValueKind.Number
                && v.TryGetInt32(out var i))
            {
                return i;
            }
            return null;
        }

        public static ManagerChatReply Partial(string model, string text, string reasoning, string? stop, int? inputTokens, int? outputTokens)
            => new()
            {
                Text = text,
                ProviderReasoning = reasoning,
                RawResponse = "",
                RedactedRequest = "",
                RequestBytes = 0,
                ProviderStop = stop,
                InputTokens = inputTokens,
                OutputTokens = outputTokens,
                Ms = 0,
                Model = model,
            };
    }

    /// OpenAI-compatible Responses API (api.openai.com and api.x.ai). System
    /// prompt travels as `instructions`; images as data-URI `input_image`
    /// parts; assistant turns as `output_text` parts. OpenAI gpt-5.6 gets
    /// `detail: "original"` (full resolution). xAI gets no detail field (no
    /// effect, verified) and `store: false` (required for large images).
    public sealed class ResponsesApiManagerClient : IManagerChatClient
    {
        private readonly string _endpoint;
        private readonly string _apiKey;
        private readonly ManagerDefinition _definition;
        private readonly bool _includeReasoningSummary;
        private readonly bool _expectJson;

        public string Model => _definition.Model;

        public ResponsesApiManagerClient(string endpoint, string apiKey, ManagerDefinition definition, bool includeReasoningSummary, bool expectJson = true)
        {
            _endpoint = endpoint;
            _apiKey = apiKey;
            _definition = definition;
            _includeReasoningSummary = includeReasoningSummary;
            _expectJson = expectJson;
        }

        private bool IsXai => _definition.Provider == "xai";

        public async Task<ManagerChatReply> CompleteAsync(
            string systemPrompt, IReadOnlyList<ManagerChatMessage> history, CancellationToken ct)
        {
            var request = new HttpRequestMessage(HttpMethod.Post, _endpoint);
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _apiKey);
            return await ManagerChatHttp.SendAsync(
                request,
                $"{_endpoint} ({Model})",
                _definition,
                (writer, load, redacted) => WritePayloadAsync(writer, systemPrompt, history, load, redacted),
                (body, root) => Parse(root),
                ct);
        }

        private async Task WritePayloadAsync(
            Utf8JsonWriter w, string systemPrompt, IReadOnlyList<ManagerChatMessage> history,
            Func<int, ManagerChatImage, Task<ManagerChatImagePayload>> load, bool redacted)
        {
            w.WriteStartObject();
            w.WriteString("model", Model);
            w.WriteString("instructions", systemPrompt);
            w.WritePropertyName("input");
            w.WriteStartArray();
            var ordinal = 0;
            foreach (var message in history)
            {
                w.WriteStartObject();
                if (message.Role == "assistant")
                {
                    w.WriteString("role", "assistant");
                    w.WritePropertyName("content");
                    w.WriteStartArray();
                    w.WriteStartObject();
                    w.WriteString("type", "output_text");
                    w.WriteString("text", message.Text);
                    w.WriteEndObject();
                    w.WriteEndArray();
                    w.WriteEndObject();
                    continue;
                }
                w.WriteString("role", "user");
                w.WritePropertyName("content");
                w.WriteStartArray();
                w.WriteStartObject();
                w.WriteString("type", "input_text");
                w.WriteString("text", message.Text);
                w.WriteEndObject();
                foreach (var image in message.Images)
                {
                    ordinal++;
                    var payload = await load(ordinal, image);
                    w.WriteStartObject();
                    w.WriteString("type", "input_image");
                    ManagerChatHttp.WriteDataUri(w, "image_url", payload, redacted);
                    if (!IsXai)
                    {
                        w.WriteString("detail", "original");
                    }
                    w.WriteEndObject();
                    await w.FlushAsync();
                }
                w.WriteEndArray();
                w.WriteEndObject();
            }
            w.WriteEndArray();
            w.WriteNumber("max_output_tokens", _definition.MaxOutputTokens);
            if (_expectJson)
            {
                w.WritePropertyName("text");
                w.WriteStartObject();
                w.WritePropertyName("format");
                w.WriteStartObject();
                w.WriteString("type", "json_object");
                w.WriteEndObject();
                w.WriteEndObject();
            }
            if (Model.StartsWith("gpt-5", StringComparison.Ordinal) || Model.StartsWith("gpt-6", StringComparison.Ordinal))
            {
                w.WritePropertyName("reasoning");
                w.WriteStartObject();
                w.WriteString("effort", "medium");
                if (_includeReasoningSummary)
                {
                    w.WriteString("summary", "auto");
                }
                w.WriteEndObject();
            }
            else if (Model.StartsWith("grok-4", StringComparison.Ordinal))
            {
                w.WritePropertyName("reasoning");
                w.WriteStartObject();
                w.WriteString("effort", "medium");
                w.WriteEndObject();
            }
            if (IsXai)
            {
                w.WriteBoolean("store", false);
            }
            w.WriteEndObject();
        }

        private ManagerChatReply Parse(JsonElement root)
        {
            var text = new List<string>();
            var reasoning = new List<string>();
            if (root.TryGetProperty("output", out var output) && output.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in output.EnumerateArray())
                {
                    var type = item.TryGetProperty("type", out var t) ? t.GetString() : null;
                    if (type == "reasoning" && item.TryGetProperty("summary", out var summary)
                        && summary.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var part in summary.EnumerateArray())
                        {
                            if (part.TryGetProperty("text", out var st) && st.ValueKind == JsonValueKind.String)
                            {
                                reasoning.Add(st.GetString() ?? "");
                            }
                        }
                        continue;
                    }
                    if (!item.TryGetProperty("content", out var content) || content.ValueKind != JsonValueKind.Array)
                    {
                        continue;
                    }
                    foreach (var part in content.EnumerateArray())
                    {
                        if (part.TryGetProperty("text", out var pt) && pt.ValueKind == JsonValueKind.String)
                        {
                            text.Add(pt.GetString() ?? "");
                        }
                    }
                }
            }
            var usage = root.TryGetProperty("usage", out var u) ? u : default;
            return ManagerChatHttp.Partial(
                Model,
                string.Join(Environment.NewLine, text).Trim(),
                string.Join(Environment.NewLine + Environment.NewLine, reasoning).Trim(),
                DescribeStop(root),
                ManagerChatHttp.ReadInt(usage, "input_tokens"),
                ManagerChatHttp.ReadInt(usage, "output_tokens"));
        }

        // Responses API: a non-"completed" status (incomplete with
        // incomplete_details.reason such as max_output_tokens or
        // content_filter, or failed with an error object) or a "refusal"
        // content part means the model did not answer.
        public static string? DescribeStop(JsonElement root)
        {
            var status = ManagerChatHttp.ReadString(root, "status");
            if (status != null && status != "completed")
            {
                var reason = root.TryGetProperty("incomplete_details", out var inc)
                    ? ManagerChatHttp.ReadString(inc, "reason")
                    : null;
                var error = root.TryGetProperty("error", out var err) && err.ValueKind == JsonValueKind.Object
                    ? ManagerChatHttp.ReadString(err, "message")
                    : null;
                return $"provider status \"{status}\""
                    + (reason != null ? $" ({reason})" : "")
                    + (error != null ? $": {error}" : "");
            }
            if (root.TryGetProperty("output", out var output) && output.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in output.EnumerateArray())
                {
                    if (!item.TryGetProperty("content", out var content) || content.ValueKind != JsonValueKind.Array)
                    {
                        continue;
                    }
                    foreach (var part in content.EnumerateArray())
                    {
                        if (ManagerChatHttp.ReadString(part, "type") == "refusal")
                        {
                            var refusal = ManagerChatHttp.ReadString(part, "refusal");
                            return "provider refusal" + (string.IsNullOrWhiteSpace(refusal) ? "" : $": {refusal}");
                        }
                    }
                }
            }
            return null;
        }
    }

    /// Anthropic Messages API. Claude 5 models run adaptive thinking by default
    /// (both thinking.type=enabled and temperature return 400 on Opus 5.6 / Fable
    /// 5.x). Requesting thinking {type: "adaptive", display: "summarized"} ensures
    /// Opus 5.6 returns visible summarized thinking text instead of empty blocks.
    /// Thinking blocks are captured as provider reasoning and never sent back.
    public sealed class AnthropicMessagesManagerClient : IManagerChatClient
    {
        private readonly string _apiKey;
        private readonly ManagerDefinition _definition;

        public string Model => _definition.Model;

        public AnthropicMessagesManagerClient(string apiKey, ManagerDefinition definition)
        {
            _apiKey = apiKey;
            _definition = definition;
        }

        public async Task<ManagerChatReply> CompleteAsync(
            string systemPrompt, IReadOnlyList<ManagerChatMessage> history, CancellationToken ct)
        {
            var request = new HttpRequestMessage(HttpMethod.Post, "https://api.anthropic.com/v1/messages");
            request.Headers.Add("x-api-key", _apiKey);
            request.Headers.Add("anthropic-version", "2023-06-01");
            return await ManagerChatHttp.SendAsync(
                request,
                $"Anthropic ({Model})",
                _definition,
                (writer, load, redacted) => WritePayloadAsync(writer, systemPrompt, history, load, redacted),
                (body, root) => Parse(root),
                ct);
        }

        public async Task WritePayloadAsync(
            Utf8JsonWriter w, string systemPrompt, IReadOnlyList<ManagerChatMessage> history,
            Func<int, ManagerChatImage, Task<ManagerChatImagePayload>> load, bool redacted)
        {
            w.WriteStartObject();
            w.WriteString("model", Model);
            w.WriteNumber("max_tokens", _definition.MaxOutputTokens);
            w.WritePropertyName("thinking");
            w.WriteStartObject();
            w.WriteString("type", "adaptive");
            w.WriteString("display", "summarized");
            w.WriteEndObject();
            w.WriteString("system", systemPrompt);
            w.WritePropertyName("messages");
            w.WriteStartArray();
            var ordinal = 0;
            foreach (var message in history)
            {
                w.WriteStartObject();
                if (message.Role == "assistant")
                {
                    w.WriteString("role", "assistant");
                    w.WritePropertyName("content");
                    w.WriteStartArray();
                    w.WriteStartObject();
                    w.WriteString("type", "text");
                    w.WriteString("text", message.Text);
                    w.WriteEndObject();
                    w.WriteEndArray();
                    w.WriteEndObject();
                    continue;
                }
                w.WriteString("role", "user");
                w.WritePropertyName("content");
                w.WriteStartArray();
                foreach (var image in message.Images)
                {
                    ordinal++;
                    var payload = await load(ordinal, image);
                    w.WriteStartObject();
                    w.WriteString("type", "image");
                    w.WritePropertyName("source");
                    w.WriteStartObject();
                    w.WriteString("type", "base64");
                    w.WriteString("media_type", payload.Mime);
                    ManagerChatHttp.WriteBase64OrPlaceholder(w, "data", payload, redacted);
                    w.WriteEndObject();
                    w.WriteEndObject();
                    await w.FlushAsync();
                }
                w.WriteStartObject();
                w.WriteString("type", "text");
                w.WriteString("text", message.Text);
                w.WriteEndObject();
                w.WriteEndArray();
                w.WriteEndObject();
            }
            w.WriteEndArray();
            w.WriteEndObject();
        }

        private ManagerChatReply Parse(JsonElement root)
        {
            var text = new List<string>();
            var thinking = new List<string>();
            if (root.TryGetProperty("content", out var content) && content.ValueKind == JsonValueKind.Array)
            {
                foreach (var part in content.EnumerateArray())
                {
                    var type = part.TryGetProperty("type", out var t) ? t.GetString() : null;
                    if (type == "text" && part.TryGetProperty("text", out var pt) && pt.ValueKind == JsonValueKind.String)
                    {
                        text.Add(pt.GetString() ?? "");
                    }
                    else if (type == "thinking" && part.TryGetProperty("thinking", out var th) && th.ValueKind == JsonValueKind.String)
                    {
                        thinking.Add(th.GetString() ?? "");
                    }
                }
            }
            var usage = root.TryGetProperty("usage", out var u) ? u : default;
            return ManagerChatHttp.Partial(
                Model,
                string.Join(Environment.NewLine, text).Trim(),
                string.Join(Environment.NewLine + Environment.NewLine, thinking).Trim(),
                DescribeStop(root),
                ManagerChatHttp.ReadInt(usage, "input_tokens"),
                ManagerChatHttp.ReadInt(usage, "output_tokens"));
        }

        // Messages API: stop_reason "end_turn" (or "stop_sequence") is a
        // normal completion. "refusal" arrives with an empty content array
        // and stop_details {category, explanation} — observed live on Fable
        // 5.1 as category "reasoning_extraction" (2026-09-04). "max_tokens"
        // means the JSON reply was cut off.
        public static string? DescribeStop(JsonElement root)
        {
            var stop = ManagerChatHttp.ReadString(root, "stop_reason");
            if (stop == null || stop == "end_turn" || stop == "stop_sequence")
            {
                return null;
            }
            var sb = new StringBuilder("provider stop_reason \"" + stop + "\"");
            if (root.TryGetProperty("stop_details", out var details) && details.ValueKind == JsonValueKind.Object)
            {
                var category = ManagerChatHttp.ReadString(details, "category");
                var explanation = ManagerChatHttp.ReadString(details, "explanation");
                if (category != null)
                {
                    sb.Append(" (").Append(category).Append(')');
                }
                if (!string.IsNullOrWhiteSpace(explanation))
                {
                    sb.Append(": ").Append(explanation.Trim());
                }
            }
            return sb.ToString();
        }
    }

    /// Google generateContent. Roles are user/model; images are inline_data
    /// parts at MEDIA_RESOLUTION_ULTRA_HIGH (the highest vision budget, per
    /// part only); thought parts (thought: true) are captured as provider
    /// reasoning and excluded from the reply text.
    public sealed class GeminiManagerClient : IManagerChatClient
    {
        private readonly string _apiKey;
        private readonly ManagerDefinition _definition;
        private readonly bool _expectJson;

        public string Model => _definition.Model;

        public GeminiManagerClient(string apiKey, ManagerDefinition definition, bool expectJson = true)
        {
            _apiKey = apiKey;
            _definition = definition;
            _expectJson = expectJson;
        }

        public async Task<ManagerChatReply> CompleteAsync(
            string systemPrompt, IReadOnlyList<ManagerChatMessage> history, CancellationToken ct)
        {
            var url = "https://generativelanguage.googleapis.com/v1beta/models/"
                + Uri.EscapeDataString(Model)
                + ":generateContent?key=" + Uri.EscapeDataString(_apiKey);
            var request = new HttpRequestMessage(HttpMethod.Post, url);
            return await ManagerChatHttp.SendAsync(
                request,
                $"Gemini ({Model})",
                _definition,
                (writer, load, redacted) => WritePayloadAsync(writer, systemPrompt, history, load, redacted),
                (body, root) => Parse(root),
                ct);
        }

        private async Task WritePayloadAsync(
            Utf8JsonWriter w, string systemPrompt, IReadOnlyList<ManagerChatMessage> history,
            Func<int, ManagerChatImage, Task<ManagerChatImagePayload>> load, bool redacted)
        {
            w.WriteStartObject();
            w.WritePropertyName("systemInstruction");
            w.WriteStartObject();
            w.WritePropertyName("parts");
            w.WriteStartArray();
            w.WriteStartObject();
            w.WriteString("text", systemPrompt);
            w.WriteEndObject();
            w.WriteEndArray();
            w.WriteEndObject();

            w.WritePropertyName("contents");
            w.WriteStartArray();
            var ordinal = 0;
            foreach (var message in history)
            {
                w.WriteStartObject();
                w.WriteString("role", message.Role == "assistant" ? "model" : "user");
                w.WritePropertyName("parts");
                w.WriteStartArray();
                w.WriteStartObject();
                w.WriteString("text", message.Text);
                w.WriteEndObject();
                if (message.Role != "assistant")
                {
                    foreach (var image in message.Images)
                    {
                        ordinal++;
                        var payload = await load(ordinal, image);
                        w.WriteStartObject();
                        w.WritePropertyName("inline_data");
                        w.WriteStartObject();
                        w.WriteString("mime_type", payload.Mime);
                        ManagerChatHttp.WriteBase64OrPlaceholder(w, "data", payload, redacted);
                        w.WriteEndObject();
                        w.WritePropertyName("mediaResolution");
                        w.WriteStartObject();
                        w.WriteString("level", "MEDIA_RESOLUTION_ULTRA_HIGH");
                        w.WriteEndObject();
                        w.WriteEndObject();
                        await w.FlushAsync();
                    }
                }
                w.WriteEndArray();
                w.WriteEndObject();
            }
            w.WriteEndArray();

            w.WritePropertyName("generationConfig");
            w.WriteStartObject();
            w.WriteNumber("maxOutputTokens", _definition.MaxOutputTokens);
            if (_expectJson)
            {
                w.WriteString("responseMimeType", "application/json");
            }
            w.WritePropertyName("thinkingConfig");
            w.WriteStartObject();
            w.WriteString("thinkingLevel", "high");
            w.WriteBoolean("includeThoughts", true);
            w.WriteEndObject();
            w.WriteEndObject();
            w.WriteEndObject();
        }

        private ManagerChatReply Parse(JsonElement root)
        {
            var text = new List<string>();
            var thoughts = new List<string>();
            if (root.TryGetProperty("candidates", out var candidates)
                && candidates.ValueKind == JsonValueKind.Array
                && candidates.GetArrayLength() > 0
                && candidates[0].TryGetProperty("content", out var content)
                && content.TryGetProperty("parts", out var parts)
                && parts.ValueKind == JsonValueKind.Array)
            {
                foreach (var part in parts.EnumerateArray())
                {
                    if (!part.TryGetProperty("text", out var pt) || pt.ValueKind != JsonValueKind.String)
                    {
                        continue;
                    }
                    if (part.TryGetProperty("thought", out var thought) && thought.ValueKind == JsonValueKind.True)
                    {
                        thoughts.Add(pt.GetString() ?? "");
                    }
                    else
                    {
                        text.Add(pt.GetString() ?? "");
                    }
                }
            }
            var usage = root.TryGetProperty("usageMetadata", out var u) ? u : default;
            return ManagerChatHttp.Partial(
                Model,
                string.Join("\n", text).Trim(),
                string.Join("\n\n", thoughts).Trim(),
                DescribeStop(root),
                ManagerChatHttp.ReadInt(usage, "promptTokenCount"),
                OutputTokens(usage));
        }

        // Google bills thinking as output, but candidatesTokenCount leaves it
        // out; thoughtsTokenCount carries it. The API omits zero counts.
        public static int? OutputTokens(JsonElement usage)
        {
            if (usage.ValueKind != JsonValueKind.Object)
            {
                return null;
            }
            return (ManagerChatHttp.ReadInt(usage, "candidatesTokenCount") ?? 0)
                + (ManagerChatHttp.ReadInt(usage, "thoughtsTokenCount") ?? 0);
        }

        // generateContent: a blocked prompt carries promptFeedback.blockReason
        // and no candidates; a candidate that ended for any reason other than
        // STOP (MAX_TOKENS, SAFETY, RECITATION, PROHIBITED_CONTENT, ...) did
        // not produce a normal answer.
        public static string? DescribeStop(JsonElement root)
        {
            if (root.TryGetProperty("promptFeedback", out var feedback) && feedback.ValueKind == JsonValueKind.Object)
            {
                var block = ManagerChatHttp.ReadString(feedback, "blockReason");
                if (block != null)
                {
                    var message = ManagerChatHttp.ReadString(feedback, "blockReasonMessage");
                    return $"provider blocked the prompt ({block})" + (string.IsNullOrWhiteSpace(message) ? "" : $": {message}");
                }
            }
            if (!root.TryGetProperty("candidates", out var candidates)
                || candidates.ValueKind != JsonValueKind.Array
                || candidates.GetArrayLength() == 0)
            {
                return "provider returned no candidates";
            }
            var finish = ManagerChatHttp.ReadString(candidates[0], "finishReason");
            if (finish == null || finish == "STOP")
            {
                return null;
            }
            var finishMessage = ManagerChatHttp.ReadString(candidates[0], "finishMessage");
            return $"provider finishReason \"{finish}\"" + (string.IsNullOrWhiteSpace(finishMessage) ? "" : $": {finishMessage}");
        }
    }
}
