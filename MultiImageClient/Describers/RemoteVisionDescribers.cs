using System;
using System.Collections.Generic;
using System.IO;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;

using IdeogramAPIClient;

namespace MultiImageClient
{
    // Remote image→text describers for the UI's describe targets. Request
    // shapes mirror the proven Python harness in tools/describe-eval
    // (describe_openai / describe_claude / describe_gemini / describe_ideogram);
    // GrokVisionDescriber already covers the xAI /v1/responses shape.
    // All of these throw on HTTP failure and return the extracted text as-is;
    // the caller treats blank text as a hard failure (fail closed — a
    // successful describe with no description is not a success).

    // Claude and Gemini validate the declared media type against the actual
    // bytes, so the data-URI/mime label must be the file's true type, never a
    // guessed "image/png". UI inputs are conformed to exactly these three
    // formats at upload time; anything else is a hard error here.
    internal static class DescriberImageFormat
    {
        public static string DetectMime(byte[] bytes)
        {
            if (bytes.Length >= 8
                && bytes[0] == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47)
            {
                return "image/png";
            }
            if (bytes.Length >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF)
            {
                return "image/jpeg";
            }
            if (bytes.Length >= 12
                && bytes[0] == 'R' && bytes[1] == 'I' && bytes[2] == 'F' && bytes[3] == 'F'
                && bytes[8] == 'W' && bytes[9] == 'E' && bytes[10] == 'B' && bytes[11] == 'P')
            {
                return "image/webp";
            }
            throw new InvalidOperationException(
                "Describe input must be PNG, JPEG, or WEBP; the provided bytes are none of those.");
        }
    }

    /// OpenAI Responses API vision describe (same request shape as the xAI
    /// /v1/responses transport in GrokVisionDescriber).
    public sealed class OpenAIVisionDescriber : ILocalVisionModel
    {
        private static readonly HttpClient HttpClient = new()
        {
            Timeout = TimeSpan.FromMinutes(5),
        };

        public static readonly string DefaultModel = LlmKitCatalog.DefaultModel("miic_describe_openai");
        public static readonly string AstraModel = LlmKitCatalog.DefaultModel("miic_describe_openai_astra");

        private readonly string _apiKey;
        private readonly string _model;

        public OpenAIVisionDescriber(string apiKey, string model = null)
        {
            _apiKey = apiKey;
            _model = model ?? DefaultModel;
        }

        // When set, the Responses API is asked for a JSON object natively
        // (text.format json_object) in addition to whatever the prompt demands.
        // The UI describe targets use this for their {description, comments}
        // reply contract.
        public bool RequestJsonOutput { get; init; }

        public string GetModelName() => _model;

        public async Task<string> DescribeImageAsync(byte[] imageBytes, string prompt, int maxTokens = 0, float temperature = 0.8f)
        {
            var mime = DescriberImageFormat.DetectMime(imageBytes);
            var dataUri = $"data:{mime};base64," + Convert.ToBase64String(imageBytes);
            var payload = new Dictionary<string, object>
            {
                ["model"] = _model,
                ["input"] = new[]
                {
                    new
                    {
                        role = "user",
                        content = new object[]
                        {
                            new { type = "input_text", text = prompt },
                            new { type = "input_image", image_url = dataUri, detail = "high" },
                        },
                    },
                },
            };
            if (maxTokens > 0)
            {
                payload["max_output_tokens"] = maxTokens;
            }
            if (RequestJsonOutput)
            {
                payload["text"] = new { format = new { type = "json_object" } };
            }
            // Low reasoning effort keeps image descriptions fast without a long thinking dump.
            if (_model.StartsWith("gpt-5", StringComparison.Ordinal)
                || _model.StartsWith("gpt-6", StringComparison.Ordinal))
            {
                payload["reasoning"] = new { effort = "low" };
            }

            using var request = new HttpRequestMessage(HttpMethod.Post, "https://api.openai.com/v1/responses")
            {
                Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json"),
            };
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _apiKey);

            using var response = await HttpClient.SendAsync(request);
            var body = await response.Content.ReadAsStringAsync();
            if (!response.IsSuccessStatusCode)
            {
                throw new InvalidOperationException($"OpenAI vision describe returned {(int)response.StatusCode}: {body}");
            }
            return ExtractResponsesText(body);
        }

        // Shared with the xAI Responses transport: prefer output_text, else
        // concatenate every text part in the output array.
        internal static string ExtractResponsesText(string body)
        {
            using var doc = JsonDocument.Parse(body);
            var root = doc.RootElement;
            if (root.TryGetProperty("output_text", out var outputText) && outputText.ValueKind == JsonValueKind.String)
            {
                return outputText.GetString() ?? "";
            }

            var chunks = new List<string>();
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
                        if (part.TryGetProperty("text", out var text) && text.ValueKind == JsonValueKind.String)
                        {
                            chunks.Add(text.GetString() ?? "");
                        }
                    }
                }
            }
            return string.Join(Environment.NewLine, chunks).Trim();
        }
    }

    /// Anthropic Messages API vision describe.
    public sealed class ClaudeVisionDescriber : ILocalVisionModel
    {
        private static readonly HttpClient HttpClient = new()
        {
            Timeout = TimeSpan.FromMinutes(5),
        };

        public const string DefaultModel = "claude-sonnet-5-5";

        private readonly string _apiKey;
        private readonly string _model;

        public ClaudeVisionDescriber(string apiKey, string model = DefaultModel)
        {
            _apiKey = apiKey;
            _model = model;
        }

        public string GetModelName() => _model;

        public static Dictionary<string, object> BuildPayload(string model, byte[] imageBytes, string prompt, int maxTokens, float temperature)
        {
            var mime = DescriberImageFormat.DetectMime(imageBytes);
            var usesAlwaysOnThinking = model.StartsWith("claude-fable-5", StringComparison.Ordinal)
                || string.Equals(model, "claude-opus-5-5", StringComparison.Ordinal);
            // Anthropic /v1/messages requires max_tokens on the wire; when caller passes <= 0,
            // send the model's published output limit from the catalog rather than an invented cap.
            var catalogMax = ManagerCatalog.FindByKeyOrModel(model)?.MaxOutputTokens ?? ManagerChatHttp.MaxOutputTokens;
            var effectiveMaxTokens = maxTokens <= 0
                ? catalogMax
                : (usesAlwaysOnThinking ? Math.Max(maxTokens, 16_000) : maxTokens);
            var payload = new Dictionary<string, object>
            {
                ["model"] = model,
                ["max_tokens"] = effectiveMaxTokens,
                ["messages"] = new[]
                {
                    new
                    {
                        role = "user",
                        content = new object[]
                        {
                            new
                            {
                                type = "image",
                                source = new { type = "base64", media_type = mime, data = Convert.ToBase64String(imageBytes) },
                            },
                            new { type = "text", text = prompt },
                        },
                    },
                },
            };
            // Claude 5.x rejects non-default temperature/top_p/top_k (HTTP 400).
            // claude-sonnet-5-5 also rejects thinking.type="disabled" (HTTP 400)
            // and uses thinking.type="between_tools" for text-only captions
            // without up-front thinking (live-verified 2026-11-19). Fable 5.x
            // and Opus 5.5 keep default adaptive thinking with an expanded cap.
            if (string.Equals(model, "claude-sonnet-5-5", StringComparison.Ordinal))
            {
                payload["thinking"] = new { type = "between_tools" };
            }
            else if (usesAlwaysOnThinking)
            {
                // Omit thinking field so adaptive thinking uses its default.
            }
            else if (UsesClaude5RequestShape(model))
            {
                payload["thinking"] = new { type = "disabled" };
            }
            else
            {
                payload["temperature"] = temperature;
            }
            return payload;
        }

        public async Task<string> DescribeImageAsync(byte[] imageBytes, string prompt, int maxTokens = 512, float temperature = 0.8f)
        {
            var payload = BuildPayload(_model, imageBytes, prompt, maxTokens, temperature);

            using var request = new HttpRequestMessage(HttpMethod.Post, "https://api.anthropic.com/v1/messages")
            {
                Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json"),
            };
            request.Headers.Add("x-api-key", _apiKey);
            request.Headers.Add("anthropic-version", "2023-06-01");

            using var response = await HttpClient.SendAsync(request);
            var body = await response.Content.ReadAsStringAsync();
            if (!response.IsSuccessStatusCode)
            {
                throw new InvalidOperationException($"Claude vision describe returned {(int)response.StatusCode}: {body}");
            }

            using var doc = JsonDocument.Parse(body);
            var chunks = new List<string>();
            if (doc.RootElement.TryGetProperty("content", out var content) && content.ValueKind == JsonValueKind.Array)
            {
                foreach (var part in content.EnumerateArray())
                {
                    if (part.TryGetProperty("type", out var type) && type.GetString() == "text"
                        && part.TryGetProperty("text", out var text) && text.ValueKind == JsonValueKind.String)
                    {
                        chunks.Add(text.GetString() ?? "");
                    }
                }
            }
            return string.Join(Environment.NewLine, chunks).Trim();
        }

        private static bool UsesClaude5RequestShape(string model) =>
            model.StartsWith("claude-sonnet-5", StringComparison.Ordinal)
            || model.StartsWith("claude-opus-5", StringComparison.Ordinal)
            || model.StartsWith("claude-haiku-5", StringComparison.Ordinal)
            || model.StartsWith("claude-fable-5", StringComparison.Ordinal);
    }

    /// Google Generative Language generateContent vision describe.
    public sealed class GeminiVisionDescriber : ILocalVisionModel
    {
        private static readonly HttpClient HttpClient = new()
        {
            Timeout = TimeSpan.FromMinutes(5),
        };

        // Google's long-decode guide (2026-10-29): Gemini 4 thinks longer than
        // 3.x, the server closes a non-streaming call after 10 minutes, and a
        // 5-minute client timeout stops requests early. Google asks for 20.
        private static readonly HttpClient Gemini4HttpClient = new()
        {
            Timeout = TimeSpan.FromMinutes(20),
        };

        public const string DefaultModel = "gemini-3.8-flash";
        public const string NeonModel = "gemini-4-neon";
        public const string CarbonModel = "gemini-4-carbon";
        public const string HydrogenModel = "gemini-4-hydrogen";
        public const string ArgonModel = "gemini-4-argon";

        private readonly string _apiKey;
        private readonly string _model;

        public GeminiVisionDescriber(string apiKey, string model = DefaultModel)
        {
            _apiKey = apiKey;
            _model = model;
        }

        // Asks Gemini for application/json output natively; used by the UI
        // describe targets' {description, comments} reply contract.
        public bool RequestJsonOutput { get; init; }

        // gemini-2.5-pro (legacy) cannot run with thinkingBudget 0: HTTP 400
        // "Budget 0 is invalid. This model only works in thinking mode."
        // Gemini 3.x rejects thinkingBudget and takes thinkingLevel instead.
        // Describe uses low thinking so the JSON object still fits the cap.
        // Gemini 3.6 and later ignore temperature, and Google's migration
        // guides say to remove it, so Gemini 3 and 4 requests omit it.
        // Gemini 4's thinking counts against maxOutputTokens, so it gets the
        // whole non-streaming cap instead of maxTokens.
        private const int ThinkingBudgetTokens = 1024;

        public string GetModelName() => _model;

        private static bool IsGemini4(string model) => model.StartsWith("gemini-4", StringComparison.Ordinal);

        public static Dictionary<string, object> GenerationConfig(string model, int maxTokens, float temperature, bool requestJsonOutput)
        {
            var config = IsGemini4(model)
                ? new Dictionary<string, object>
                {
                    ["thinkingConfig"] = new { thinkingLevel = "low" },
                }
                : model.StartsWith("gemini-3", StringComparison.Ordinal)
                    ? new Dictionary<string, object>
                    {
                        ["thinkingConfig"] = new { thinkingLevel = "low" },
                    }
                    : new Dictionary<string, object>
                    {
                        ["temperature"] = temperature,
                        ["thinkingConfig"] = new { thinkingBudget = ThinkingBudgetTokens },
                    };
            if (maxTokens > 0)
            {
                if (IsGemini4(model))
                {
                    config["maxOutputTokens"] = model is ArgonModel or CarbonModel
                        ? ManagerChatHttp.Gemini4MaxOutputTokens
                        : ManagerChatHttp.MaxOutputTokens;
                }
                else
                {
                    config["maxOutputTokens"] = maxTokens + ThinkingBudgetTokens;
                }
            }
            if (requestJsonOutput)
            {
                config["responseMimeType"] = "application/json";
            }
            return config;
        }

        public async Task<string> DescribeImageAsync(byte[] imageBytes, string prompt, int maxTokens = 0, float temperature = 0.8f)
        {
            var mime = DescriberImageFormat.DetectMime(imageBytes);
            var generationConfig = GenerationConfig(_model, maxTokens, temperature, RequestJsonOutput);
            var payload = new
            {
                contents = new[]
                {
                    new
                    {
                        role = "user",
                        parts = new object[]
                        {
                            new { text = prompt },
                            new { inline_data = new { mime_type = mime, data = Convert.ToBase64String(imageBytes) } },
                        },
                    },
                },
                generationConfig,
            };

            var url = "https://generativelanguage.googleapis.com/v1beta/models/"
                + Uri.EscapeDataString(_model)
                + ":generateContent?key=" + Uri.EscapeDataString(_apiKey);
            using var request = new HttpRequestMessage(HttpMethod.Post, url)
            {
                Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json"),
            };

            using var response = await (IsGemini4(_model) ? Gemini4HttpClient : HttpClient).SendAsync(request);
            var body = await response.Content.ReadAsStringAsync();
            if (!response.IsSuccessStatusCode)
            {
                throw new InvalidOperationException($"Gemini vision describe returned {(int)response.StatusCode}: {body}");
            }

            using var doc = JsonDocument.Parse(body);
            var chunks = new List<string>();
            if (doc.RootElement.TryGetProperty("candidates", out var candidates)
                && candidates.ValueKind == JsonValueKind.Array
                && candidates.GetArrayLength() > 0
                && candidates[0].TryGetProperty("content", out var content)
                && content.TryGetProperty("parts", out var parts)
                && parts.ValueKind == JsonValueKind.Array)
            {
                foreach (var part in parts.EnumerateArray())
                {
                    if (part.TryGetProperty("thought", out var thought)
                        && thought.ValueKind == JsonValueKind.True)
                    {
                        continue;
                    }
                    if (part.TryGetProperty("text", out var text) && text.ValueKind == JsonValueKind.String)
                    {
                        chunks.Add(text.GetString() ?? "");
                    }
                }
            }
            return string.Join("\n", chunks).Trim();
        }
    }

    /// Ideogram /describe. Takes NO instruction: the endpoint accepts only the
    /// image plus describe_model_version V_3 (the current API default). The
    /// caller's prompt is deliberately unused — the UI labels this target as
    /// fixed-instruction. POST /v1/ideogram-v4/describe is a different product
    /// (structured generation prompts), not this caption path.
    public sealed class IdeogramDescriber : ILocalVisionModel
    {
        private readonly IdeogramClient _client;

        public IdeogramDescriber(string apiKey)
        {
            _client = new IdeogramClient(apiKey);
        }

        public string GetModelName() => "ideogram-describe";

        public async Task<string> DescribeImageAsync(byte[] imageBytes, string prompt, int maxTokens = 512, float temperature = 0.8f)
        {
            var response = await _client.DescribeImageAsync(new IdeogramDescribeRequest
            {
                ImageFile = imageBytes,
                DescribeModelVersion = "V_3",
            });
            if (response.Descriptions == null || response.Descriptions.Count == 0)
            {
                throw new InvalidDataException("Ideogram describe returned no descriptions.");
            }
            var chunks = new List<string>();
            foreach (var d in response.Descriptions)
            {
                if (!string.IsNullOrWhiteSpace(d.Text))
                {
                    chunks.Add(d.Text.Trim());
                }
            }
            return string.Join("\n", chunks).Trim();
        }
    }
}
