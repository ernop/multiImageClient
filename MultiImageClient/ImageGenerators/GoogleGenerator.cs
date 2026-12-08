using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;

namespace MultiImageClient
{
    public class GoogleGenerator : IImageGenerator
    {
        private static readonly SocketsHttpHandler SharedHandler = new()
        {
            PooledConnectionLifetime = TimeSpan.FromMinutes(10),
        };

        public const int MaxInputImages = 14;

        private SemaphoreSlim _googleSemaphore;
        private HttpClient _httpClient;
        private string _apiKey;
        private MultiClientRunStats _stats;
        private string _name;
        private ImageGeneratorApiType _apiType;
        private string _aspectRatio;
        private string _imageSize;
        private IReadOnlyList<string> _inputImagePaths;
        private string _thinkingLevel;
        private string _background;

        public ImageGeneratorApiType ApiType => _apiType;

        /// Gemini image-model slug per tier. June 2026 status: all dedicated
        /// Imagen endpoints shut down 2026-06-24..30; Gemini Image ("Nano
        /// Banana") models are Google's official replacement.
        ///   GoogleNanoBanana    -> gemini-nano-banana-2.1 ("Nano Banana 2.1",
        ///                          fast/cheap tier; since 2026-10-30, replacing
        ///                          the deprecated gemini-3.1-flash-image)
        ///   GoogleNanoBananaPro -> gemini-3-pro-image ("Nano Banana Pro",
        ///                          reasoning/"thinking" tier, hi-fi text, up to 4K)
        ///   GoogleNanoBanana3   -> gemini-nano-banana-3 ("Nano Banana 3",
        ///                          GA 2026-12-08, native alpha, up to 8K,
        ///                          configurable thinking MINIMAL/MEDIUM/HIGH)
        public static string ModelFor(ImageGeneratorApiType apiType) => apiType switch
        {
            ImageGeneratorApiType.GoogleNanoBanana3 => "gemini-nano-banana-3",
            ImageGeneratorApiType.GoogleNanoBananaPro => "gemini-3-pro-image",
            ImageGeneratorApiType.GoogleNanoBanana => "gemini-nano-banana-2.1",
            _ => throw new ArgumentOutOfRangeException(
                nameof(apiType),
                apiType,
                "Unsupported Google Gemini image generator type."),
        };

        /// aspectRatio: "1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4",
        ///   "9:16", "16:9", "21:9" (plus "1:4", "4:1", "1:8", "8:1" on
        ///   2.1/3) — or null to let the model decide (1:1 default).
        /// imageSize: "1K", "2K", "4K" (plus "8K" on GoogleNanoBanana3; K must
        ///   be uppercase) — or null for the API default (1K). Pro bills 2K
        ///   like 1K; on 2.1 and 3 each size step costs more.
        /// inputImagePath / inputImagePaths: up to 14 visual reference/guide
        ///   images sent in order alongside the prompt (Gemini is natively
        ///   multimodal).
        /// thinkingLevel: "MINIMAL", "MEDIUM", or "HIGH" (2.1/3 only; null omits).
        /// background: "AUTO", "TRANSPARENT", or "OPAQUE" (GoogleNanoBanana3
        ///   only; null omits and lets the model choose per prompt/input alpha).
        public GoogleGenerator(ImageGeneratorApiType apiType, string apiKey, int maxConcurrency,
            MultiClientRunStats stats, string name = "",
            string aspectRatio = null, string imageSize = null, string inputImagePath = null,
            IReadOnlyList<string> inputImagePaths = null, string thinkingLevel = null,
            string background = null)
        {
            if (apiType != ImageGeneratorApiType.GoogleNanoBanana
                && apiType != ImageGeneratorApiType.GoogleNanoBananaPro
                && apiType != ImageGeneratorApiType.GoogleNanoBanana3)
            {
                throw new ArgumentException(
                    $"GoogleGenerator only supports GoogleNanoBanana, GoogleNanoBananaPro, or GoogleNanoBanana3, got {apiType}.",
                    nameof(apiType));
            }

            IReadOnlyList<string> normalizedPaths;
            if (inputImagePaths != null)
            {
                normalizedPaths = inputImagePaths
                    .Where(p => !string.IsNullOrWhiteSpace(p))
                    .ToArray();
            }
            else if (!string.IsNullOrWhiteSpace(inputImagePath))
            {
                normalizedPaths = new[] { inputImagePath };
            }
            else
            {
                normalizedPaths = Array.Empty<string>();
            }
            if (normalizedPaths.Count > MaxInputImages)
            {
                throw new ArgumentOutOfRangeException(
                    nameof(inputImagePaths),
                    $"Google Gemini image generation accepts at most {MaxInputImages} reference images; received {normalizedPaths.Count}.");
            }

            string normalizedSize = null;
            if (!string.IsNullOrWhiteSpace(imageSize))
            {
                normalizedSize = imageSize.Trim();
                if (normalizedSize is not ("1K" or "2K" or "4K" or "8K"))
                {
                    throw new ArgumentException(
                        $"Unsupported Google imageSize '{imageSize}'. Expected 1K, 2K, 4K, or 8K.",
                        nameof(imageSize));
                }
                if (normalizedSize == "8K" && apiType != ImageGeneratorApiType.GoogleNanoBanana3)
                {
                    throw new ArgumentException(
                        $"Only GoogleNanoBanana3 supports 8K imageSize, got {apiType}.",
                        nameof(imageSize));
                }
            }

            string normalizedThinkingLevel = null;
            if (!string.IsNullOrWhiteSpace(thinkingLevel))
            {
                if (apiType == ImageGeneratorApiType.GoogleNanoBananaPro)
                {
                    throw new ArgumentException(
                        "Nano Banana Pro does not support thinkingConfig.thinkingLevel.",
                        nameof(thinkingLevel));
                }
                normalizedThinkingLevel = thinkingLevel.Trim().ToUpperInvariant();
                if (normalizedThinkingLevel is not ("MINIMAL" or "MEDIUM" or "HIGH"))
                {
                    throw new ArgumentException(
                        $"Unsupported Google thinkingLevel '{thinkingLevel}'. Expected MINIMAL, MEDIUM, or HIGH.",
                        nameof(thinkingLevel));
                }
            }

            string normalizedBackground = null;
            if (!string.IsNullOrWhiteSpace(background))
            {
                if (apiType != ImageGeneratorApiType.GoogleNanoBanana3)
                {
                    throw new ArgumentException(
                        $"Only GoogleNanoBanana3 supports imageConfig.background, got {apiType}.",
                        nameof(background));
                }
                normalizedBackground = background.Trim().ToUpperInvariant();
                if (normalizedBackground is not ("AUTO" or "TRANSPARENT" or "OPAQUE"))
                {
                    throw new ArgumentException(
                        $"Unsupported Google background '{background}'. Expected AUTO, TRANSPARENT, or OPAQUE.",
                        nameof(background));
                }
            }

            _apiKey = apiKey;
            _googleSemaphore = new SemaphoreSlim(maxConcurrency);
            // Default HttpClient.Timeout is 100s. Nano Banana Pro at 4K and
            // Nano Banana 3 at 4K/8K or HIGH thinking often need longer under
            // load; a short timeout aborts a still-running provider call and
            // wastes the work. Ten minutes matches the B2 client's ceiling.
            _httpClient = new HttpClient(SharedHandler, disposeHandler: false) { Timeout = TimeSpan.FromMinutes(10) };
            _name = string.IsNullOrEmpty(name) ? "" : name;
            _stats = stats;
            _apiType = apiType;
            _aspectRatio = aspectRatio;
            _imageSize = normalizedSize;
            _inputImagePaths = normalizedPaths;
            _thinkingLevel = normalizedThinkingLevel;
            _background = normalizedBackground;
        }

        public string GetFilenamePart(PromptDetails pd)
        {
            return $"{_apiType}";
        }

        public decimal GetCost()
        {
            // Google's price list bills Nano Banana 2.1 and Nano Banana 3
            // image output at $30 per 1M tokens: 1,120 tokens at 1K, 1,680 at
            // 2K, 3,780 at 4K, and 11,340 at 8K (Nano Banana 3). Thinking and
            // text output cost $7.50 per 1M; the estimate adds 1,000 tokens.
            // Pro images cost 1,120 tokens at 1K and 2K and 2,000 at 4K, plus
            // thinking tokens (~$0.13/image at 1K/2K).
            if (_apiType is ImageGeneratorApiType.GoogleNanoBanana or ImageGeneratorApiType.GoogleNanoBanana3)
            {
                var imageTokens = _imageSize switch
                {
                    "8K" => 11340m,
                    "4K" => 3780m,
                    "2K" => 1680m,
                    _ => 1120m,
                };
                return (30m * imageTokens + 7.50m * 1000m) / 1000000m;
            }
            else if (_apiType == ImageGeneratorApiType.GoogleNanoBananaPro)
            {
                var sizeMultiplier = _imageSize == "4K" ? (2000m / 1120m) : 1m;
                return 0.13m * sizeMultiplier;
            }
            else
            {
                throw new InvalidOperationException($"Unsupported Google image generator type '{_apiType}'.");
            }
        }

        public List<string> GetRightParts()
        {
            var parts = new List<string> { _apiType.ToString() };
            if (!string.IsNullOrEmpty(_aspectRatio))
            {
                parts.Add(_aspectRatio);
            }
            if (!string.IsNullOrEmpty(_imageSize))
            {
                parts.Add(_imageSize);
            }
            if (!string.IsNullOrEmpty(_thinkingLevel))
            {
                parts.Add(_thinkingLevel);
            }
            if (!string.IsNullOrEmpty(_background))
            {
                parts.Add(_background);
            }
            return parts;
        }

        public string GetGeneratorSpecPart()
        {
            if (string.IsNullOrEmpty(_name))
            {
                return $"google-{_apiType.ToString()}";
            }
            else
            {
                return _name;
            }
        }

        public async Task<TaskProcessResult> ProcessPromptAsync(IImageGenerator generator, PromptDetails promptDetails)
        {
            await _googleSemaphore.WaitAsync();
            try
            {
                _stats.GoogleRequestCount++;

                // Google Gemini API endpoint for native image generation (Nano Banana).
                // Model slug per tier — see ModelFor(). The old
                // gemini-2.5-flash-image-preview slug was retired with the
                // June 2026 Imagen/preview shutdown wave.
                var apiUrl = $"https://generativelanguage.googleapis.com/v1beta/models/{ModelFor(_apiType)}:generateContent";

                var encodedReferences = new List<(string MimeType, string Base64)>(_inputImagePaths.Count);
                foreach (var path in _inputImagePaths)
                {
                    var refBytes = await File.ReadAllBytesAsync(path);
                    encodedReferences.Add((MimeFromPath(path), Convert.ToBase64String(refBytes)));
                }
                var hasReference = encodedReferences.Count > 0;
                var referenceCount = encodedReferences.Count;

                var json = BuildRequestJson(promptDetails.Prompt, encodedReferences);
                var content = new StringContent(json, Encoding.UTF8, "application/json");
                var traceRequest = SanitizeGeminiJson(json);

                // Set API key in header as required by Gemini API
                var request = new HttpRequestMessage(HttpMethod.Post, apiUrl)
                {
                    Content = content
                };
                request.Headers.Add("x-goog-api-key", _apiKey);

                var startedAtUtc = DateTime.UtcNow;
                HttpResponseMessage response = null;
                byte[] responseBytes = null;
                string responseContent = null;
                try
                {
                    // Headers-read so the body can be buffered once as UTF-8 bytes.
                    // Default HttpClient.Timeout is only 100s; Pro@4K and 3@4K/8K
                    // often need longer (ctor sets 10 minutes). Still fail closed on stall.
                    response = await _httpClient.SendAsync(
                        request, HttpCompletionOption.ResponseHeadersRead);
                    responseBytes = await response.Content.ReadAsByteArrayAsync();
                }
                catch (Exception ex)
                {
                    GenerationTrace.RecordProviderCall(
                        "google-gemini",
                        "http",
                        "POST",
                        apiUrl,
                        startedAtUtc,
                        request: traceRequest,
                        response: responseBytes == null
                            ? null
                            : SanitizeGeminiJson(Encoding.UTF8.GetString(responseBytes)),
                        statusCode: response == null ? null : (int)response.StatusCode,
                        error: ex,
                        metadata: new
                        {
                            model = ModelFor(_apiType),
                            apiType = _apiType.ToString(),
                            hasReference,
                            referenceCount,
                            thinkingLevel = _thinkingLevel,
                            background = _background,
                        });
                    response?.Dispose();
                    throw;
                }

                using (response)
                {
                    try
                    {
                        responseContent = Encoding.UTF8.GetString(responseBytes ?? Array.Empty<byte>());
                    }
                    catch (DecoderFallbackException)
                    {
                        responseContent = "";
                    }
                    responseBytes = null;

                    var providerError = response.IsSuccessStatusCode
                        ? null
                        : new HttpRequestException(
                            $"Google Gemini API error: {response.StatusCode} - {responseContent}");
                    GenerationTrace.RecordProviderCall(
                        "google-gemini",
                        "http",
                        "POST",
                        apiUrl,
                        startedAtUtc,
                        request: traceRequest,
                        response: SanitizeGeminiJson(responseContent),
                        statusCode: (int)response.StatusCode,
                        error: providerError,
                        metadata: new
                        {
                            model = ModelFor(_apiType),
                            apiType = _apiType.ToString(),
                            hasReference,
                            referenceCount,
                            thinkingLevel = _thinkingLevel,
                            background = _background,
                        });

                    if (!response.IsSuccessStatusCode)
                    {
                        var errorMessage = $"Google Gemini API error: {response.StatusCode} - {responseContent}";
                        return new TaskProcessResult
                        {
                            IsSuccess = false,
                            ErrorMessage = errorMessage,
                            PromptDetails = promptDetails,
                            ImageGenerator = GetImageGeneratorType(),
                            ImageGeneratorDescription = generator.GetGeneratorSpecPart()
                        };
                    }

                    // Parse Gemini native image generation response. Keep only a
                    // short diagnostic prefix of the raw JSON for the no-image
                    // failure path; drop the multi-MB string afterward.
                    var responseData = JsonSerializer.Deserialize<GeminiGenerateContentResponse>(responseContent);
                    var diagnosticPrefix = responseContent.Length > 700
                        ? responseContent[..700] + "..."
                        : responseContent;
                    responseContent = null;

                    if (responseData?.candidates?.Length > 0)
                    {
                        // Gemini image models typically return image/jpeg, or
                        // image/png when transparent/RGBA; trust each part's
                        // declared mime type so downstream handling stays exact.
                        var (base64Images, textResponses, contentType) =
                            ExtractResponseParts(responseData, promptDetails.Prompt);

                        if (base64Images.Count > 0)
                        {
                            return new TaskProcessResult
                            {
                                IsSuccess = true,
                                Base64ImageDatas = base64Images,
                                ContentType = contentType ?? "image/png",
                                ErrorMessage = "",
                                PromptDetails = promptDetails,
                                ImageGenerator = GetImageGeneratorType(),
                                ImageGeneratorDescription = generator.GetGeneratorSpecPart()
                            };
                        }

                        if (textResponses.Count > 0)
                        {
                            var returnedText = string.Join(" ", textResponses);
                            if (returnedText.Length > 500)
                            {
                                returnedText = returnedText[..500] + "...";
                            }
                            Logger.Log($"Gemini image model {ModelFor(_apiType)} returned text instead of an image: {returnedText}");
                            return new TaskProcessResult
                            {
                                IsSuccess = false,
                                ErrorMessage = $"Google {ModelFor(_apiType)} returned text instead of image output: {returnedText}",
                                PromptDetails = promptDetails,
                                ImageGenerator = GetImageGeneratorType(),
                                ImageGeneratorDescription = generator.GetGeneratorSpecPart()
                            };
                        }
                    }

                    // A blocked request comes back 200 with promptFeedback.blockReason
                    // set and no candidates — translate that into something readable
                    // instead of dumping the raw JSON.
                    var blockReason = responseData?.promptFeedback?.blockReason;
                    var finishReason = responseData?.candidates?
                        .Select(c => c?.finishReason)
                        .FirstOrDefault(r => !string.IsNullOrEmpty(r) && r != "STOP");
                    if (!string.IsNullOrEmpty(blockReason) || !string.IsNullOrEmpty(finishReason))
                    {
                        var reason = !string.IsNullOrEmpty(blockReason)
                            ? $"blockReason={blockReason}"
                            : $"finishReason={finishReason}";
                        var hint = blockReason == "OTHER"
                            ? " \"OTHER\" usually means the input image tripped a filter (recognizable real people/celebrities are the most common trigger, also children or watermarked content); rewording the prompt or using a different input image usually clears it."
                            : " The prompt and/or input image was refused by Gemini's safety filters; reword or swap the image and retry.";
                        var blockedMessage = $"Google {ModelFor(_apiType)} refused this request before generating anything ({reason}).{hint}";
                        Logger.Log(blockedMessage);
                        return new TaskProcessResult
                        {
                            IsSuccess = false,
                            ErrorMessage = blockedMessage,
                            PromptDetails = promptDetails,
                            ImageGenerator = GetImageGeneratorType(),
                            ImageGeneratorDescription = generator.GetGeneratorSpecPart()
                        };
                    }

                    Logger.Log($"Gemini image model {ModelFor(_apiType)} returned no image data. Response: {diagnosticPrefix}");
                    return new TaskProcessResult
                    {
                        IsSuccess = false,
                        ErrorMessage = $"Google {ModelFor(_apiType)} returned no image data. Response: {diagnosticPrefix}",
                        PromptDetails = promptDetails,
                        ImageGenerator = GetImageGeneratorType(),
                        ImageGeneratorDescription = generator.GetGeneratorSpecPart()
                    };
                }
            }
            catch (Exception ex)
            {
                var errorMessage = $"Google Gemini image generator error: {ex.Message}";
                return new TaskProcessResult
                {
                    IsSuccess = false,
                    ErrorMessage = errorMessage,
                    PromptDetails = promptDetails,
                    ImageGenerator = GetImageGeneratorType(),
                    ImageGeneratorDescription = generator.GetGeneratorSpecPart()
                };
            }
            finally
            {
                _googleSemaphore.Release();
            }
        }

        public string BuildRequestJson(
            string prompt,
            IReadOnlyList<(string MimeType, string Base64)> encodedReferences = null)
        {
            var generationConfig = new Dictionary<string, object>
            {
                ["responseModalities"] = new[] { "IMAGE" }
            };
            var imageConfig = new Dictionary<string, object>();
            if (!string.IsNullOrEmpty(_aspectRatio))
            {
                imageConfig["aspectRatio"] = _aspectRatio;
            }
            if (!string.IsNullOrEmpty(_imageSize))
            {
                imageConfig["imageSize"] = _imageSize;
            }
            if (!string.IsNullOrEmpty(_background))
            {
                imageConfig["background"] = _background;
            }
            if (imageConfig.Count > 0)
            {
                generationConfig["imageConfig"] = imageConfig;
            }
            if (!string.IsNullOrEmpty(_thinkingLevel))
            {
                generationConfig["thinkingConfig"] = new Dictionary<string, object>
                {
                    ["thinkingLevel"] = _thinkingLevel,
                };
            }

            var refs = encodedReferences ?? Array.Empty<(string MimeType, string Base64)>();
            var instruction = refs.Count switch
            {
                0 => "Create an image that visually fulfills the following request. "
                    + "Return image output, not a prose explanation: ",
                1 => "Using the attached image as a visual reference and guide (style, subject, and composition), "
                    + "create a new image that fulfills the following request. Return image output, not a prose explanation: ",
                _ => "Using the attached images in order as visual references and guides (style, subjects, and composition), "
                    + "create a new image that fulfills the following request. Return image output, not a prose explanation: ",
            };

            var parts = new List<object>(1 + refs.Count)
            {
                new { text = instruction + prompt }
            };
            foreach (var reference in refs)
            {
                parts.Add(new
                {
                    inlineData = new
                    {
                        mimeType = reference.MimeType,
                        data = reference.Base64
                    }
                });
            }

            var requestBody = new
            {
                contents = new[]
                {
                    new { parts = parts.ToArray() }
                },
                generationConfig
            };

            return JsonSerializer.Serialize(requestBody);
        }

        public static (List<CreatedBase64Image> Images, List<string> Texts, string FirstContentType) ExtractResponseParts(
            GeminiGenerateContentResponse responseData,
            string prompt)
        {
            var base64Images = new List<CreatedBase64Image>();
            var textResponses = new List<string>();
            string contentType = null;

            if (responseData?.candidates == null)
            {
                return (base64Images, textResponses, contentType);
            }

            foreach (var candidate in responseData.candidates)
            {
                if (candidate?.content?.parts == null)
                {
                    continue;
                }
                foreach (var part in candidate.content.parts)
                {
                    if (part == null || part.thought)
                    {
                        continue;
                    }
                    if (part.inlineData != null && !string.IsNullOrEmpty(part.inlineData.data))
                    {
                        base64Images.Add(new CreatedBase64Image
                        {
                            bytesBase64 = part.inlineData.data,
                            newPrompt = prompt,
                            contentType = part.inlineData.mimeType,
                        });
                        contentType ??= part.inlineData.mimeType;
                    }
                    else if (!string.IsNullOrEmpty(part.text))
                    {
                        textResponses.Add(part.text);
                    }
                }
            }

            return (base64Images, textResponses, contentType);
        }

        private static JsonNode SanitizeGeminiJson(string json)
        {
            JsonNode node;
            try
            {
                node = JsonNode.Parse(json);
            }
            catch (JsonException)
            {
                return JsonValue.Create(json);
            }

            ReplaceBinaryValues(node);
            return node;
        }

        private static void ReplaceBinaryValues(JsonNode node)
        {
            if (node is JsonObject obj)
            {
                foreach (var property in obj.ToList())
                {
                    if (property.Value is JsonValue value
                        && IsBinaryField(property.Key)
                        && value.TryGetValue<string>(out var encoded))
                    {
                        obj[property.Key] = new JsonObject
                        {
                            ["_redacted"] = "binary",
                            ["encoding"] = "base64",
                            ["encodedLength"] = encoded.Length,
                            ["approximateByteLength"] = encoded.Length * 3L / 4L,
                        };
                    }
                    else if (property.Value != null)
                    {
                        ReplaceBinaryValues(property.Value);
                    }
                }
                return;
            }

            if (node is JsonArray array)
            {
                foreach (var item in array)
                {
                    if (item != null)
                    {
                        ReplaceBinaryValues(item);
                    }
                }
            }
        }

        private static bool IsBinaryField(string name)
            => name.Equals("data", StringComparison.OrdinalIgnoreCase)
                || name.Contains("base64", StringComparison.OrdinalIgnoreCase)
                || name.Equals("bytesBase64Encoded", StringComparison.OrdinalIgnoreCase);

        private static string MimeFromPath(string path)
        {
            var ext = Path.GetExtension(path)?.ToLowerInvariant();
            return ext switch
            {
                ".jpg" or ".jpeg" => "image/jpeg",
                ".webp" => "image/webp",
                ".gif" => "image/gif",
                _ => "image/png",
            };
        }

        private ImageGeneratorApiType GetImageGeneratorType()
        {
            return _apiType;
        }

        public void Dispose()
        {
            _httpClient?.Dispose();
            _googleSemaphore?.Dispose();
        }
    }

}