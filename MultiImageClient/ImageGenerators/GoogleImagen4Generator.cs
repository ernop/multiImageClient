using System;
using System.Collections.Generic;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Google.Apis.Auth.OAuth2;
using System.IO;
using Google.Cloud.AIPlatform.V1;
using Google.Protobuf.WellKnownTypes;
using System.Linq;

namespace MultiImageClient
{
    /// DEPRECATED — Google is shutting down ALL Imagen endpoints (including
    /// imagen-4.0-generate-001 used here) on 2026-06-24..30. This generator
    /// Migrate to GoogleGenerator with GoogleNanoBanana3 (gemini-nano-banana-3),
    /// GoogleNanoBanana (gemini-nano-banana-2.1), or GoogleNanoBananaPro
    /// (gemini-3-pro-image), which is Google's official replacement path.
    /// Kept for reference until the shutdown actually lands.
    [Obsolete("All Google Imagen endpoints shut down 2026-06-24..30; use GoogleGenerator (Gemini image models) instead.")]
    public class GoogleImagen4Generator : IImageGenerator
    {
        private readonly SemaphoreSlim _googleSemaphore;
        private readonly string _apiKey;
        private readonly MultiClientRunStats _stats;
        private readonly string _name;
        private readonly string _aspectRatio;
        private readonly string _safetyFilterLevel;
        private readonly string _location;
        private readonly string _projectId;
        private readonly string _googleServiceAccountKeyPath;

        private PredictionServiceClient _predictionServiceClient;
        private GoogleCredential _credential;
        private readonly object _clientLock = new object();

        public ImageGeneratorApiType ApiType => ImageGeneratorApiType.GoogleImagen4;

        /// Constructor is intentionally cheap: it only stores fields. Credential
        /// loading and client construction happen lazily on first use so that
        /// users who never call Imagen 4 don't need any Google Cloud setup.
        public GoogleImagen4Generator(string apiKey, int maxConcurrency,
            MultiClientRunStats stats, string name,
            string aspectRatio,
            string safetyFilterLevel,
            string location,
            string projectId,
            string googleServiceAccountKeyPath)
        {
            _apiKey = apiKey;
            _googleSemaphore = new SemaphoreSlim(maxConcurrency);
            _location = location;
            _projectId = projectId;
            _googleServiceAccountKeyPath = googleServiceAccountKeyPath;
            _name = string.IsNullOrEmpty(name) ? "" : name;
            _stats = stats;
            _aspectRatio = aspectRatio;
            _safetyFilterLevel = safetyFilterLevel;
        }

        private PredictionServiceClient EnsureClient()
        {
            if (_predictionServiceClient != null) return _predictionServiceClient;
            lock (_clientLock)
            {
                if (_predictionServiceClient != null) return _predictionServiceClient;

                if (string.IsNullOrWhiteSpace(_location))
                {
                    throw new InvalidOperationException(
                        "settings.json: GoogleCloudLocation is required to use the Imagen 4 generator (e.g. \"us-central1\").");
                }
                if (string.IsNullOrWhiteSpace(_projectId))
                {
                    throw new InvalidOperationException(
                        "settings.json: GoogleCloudProjectId is required to use the Imagen 4 generator.");
                }
                if (string.IsNullOrWhiteSpace(_googleServiceAccountKeyPath))
                {
                    throw new InvalidOperationException(
                        "settings.json: GoogleServiceAccountKeyPath is required to use the Imagen 4 generator (absolute path to a service-account JSON key file).");
                }
                if (!File.Exists(_googleServiceAccountKeyPath))
                {
                    throw new InvalidOperationException(
                        $"settings.json: GoogleServiceAccountKeyPath='{_googleServiceAccountKeyPath}' does not exist. Point it at a real service-account JSON file.");
                }

                _credential = GoogleCredential.FromFile(_googleServiceAccountKeyPath)
                    .CreateScoped("https://www.googleapis.com/auth/cloud-platform");

                _predictionServiceClient = new PredictionServiceClientBuilder
                {
                    Endpoint = $"{_location}-aiplatform.googleapis.com",
                    Credential = _credential
                }.Build();

                return _predictionServiceClient;
            }
        }

        public string GetFilenamePart(PromptDetails pd)
        {
            var namePart = string.IsNullOrEmpty(_name) ? "" : $"-{_name}";
            return $"google-imagen4{namePart}";
        }

        public decimal GetCost()
        {
            // Imagen 4 pricing (higher than Imagen 3)
            return 0.04m;
        }

        public List<string> GetRightParts()
        {
            var namePart = string.IsNullOrEmpty(_name) ? "" : _name;
            return new List<string> { "imagen4", namePart };
        }

        public string GetGeneratorSpecPart()
        {
            if (string.IsNullOrEmpty(_name))
            {
                return "google-imagen4";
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
                var client = EnsureClient();
                _stats.GoogleRequestCount++;

                // Google Gemini API endpoint for Imagen 4
                var apiUrl = $"https://{_location}-aiplatform.googleapis.com/v1/projects/{_projectId}/locations/{_location}/publishers/google/models/imagen-4.0-generate-001:predict";

                // Construct the instance for the predict request
                var instance = new Google.Protobuf.WellKnownTypes.Value
                {
                    StructValue = new Google.Protobuf.WellKnownTypes.Struct
                    {
                        Fields = 
                        {
                            { "prompt", Google.Protobuf.WellKnownTypes.Value.ForString(promptDetails.Prompt) },
                            { "numberOfImages", Google.Protobuf.WellKnownTypes.Value.ForNumber(1) },
                            { "aspectRatio", Google.Protobuf.WellKnownTypes.Value.ForString(_aspectRatio) },
                            { "enhancePrompt", Google.Protobuf.WellKnownTypes.Value.ForBool(false) },
                            { "includeRaiReason", Google.Protobuf.WellKnownTypes.Value.ForBool(true) },
                            { "safetyFilterLevel", Google.Protobuf.WellKnownTypes.Value.ForString(_safetyFilterLevel) },
                            { "safetySetting", Google.Protobuf.WellKnownTypes.Value.ForString("block_only_high") },
                            { "personGeneration", Google.Protobuf.WellKnownTypes.Value.ForString("ALLOW_ALL") },
                            { "addWatermark", Google.Protobuf.WellKnownTypes.Value.ForBool(false) }
                        }
                    }
                };

                var instances = new List<Google.Protobuf.WellKnownTypes.Value> { instance };

                // Imagen 4 does not use a separate 'config' field in parameters.
                // Parameters are directly specified in the instance.
                var parameters = new Google.Protobuf.WellKnownTypes.Value(); // No parameters needed for now.

                var endpoint = EndpointName.FromProjectLocationPublisherModel(_projectId, _location, "google", "imagen-4.0-generate-001");
                var traceRequest = new
                {
                    endpoint = endpoint.ToString(),
                    instances = new[]
                    {
                        new
                        {
                            prompt = promptDetails.Prompt,
                            numberOfImages = 1,
                            aspectRatio = _aspectRatio,
                            enhancePrompt = false,
                            includeRaiReason = true,
                            safetyFilterLevel = _safetyFilterLevel,
                            safetySetting = "block_only_high",
                            personGeneration = "ALLOW_ALL",
                            addWatermark = false,
                        },
                    },
                    parameters = new { },
                };
                var startedAtUtc = DateTime.UtcNow;
                PredictResponse response;
                try
                {
                    response = await client.PredictAsync(endpoint, instances, parameters);
                }
                catch (Exception ex)
                {
                    GenerationTrace.RecordProviderCall(
                        "google-imagen4",
                        "grpc",
                        "Predict",
                        apiUrl,
                        startedAtUtc,
                        request: traceRequest,
                        error: ex,
                        metadata: new
                        {
                            model = "imagen-4.0-generate-001",
                            location = _location,
                        });
                    throw;
                }

                GenerationTrace.RecordProviderCall(
                    "google-imagen4",
                    "grpc",
                    "Predict",
                    apiUrl,
                    startedAtUtc,
                    request: traceRequest,
                    response: new
                    {
                        predictions = response?.Predictions?
                            .Select(prediction => TraceProtobufValue(prediction, ""))
                            .ToList(),
                    },
                    metadata: new
                    {
                        model = "imagen-4.0-generate-001",
                        location = _location,
                    });
                
                var base64Images = new List<CreatedBase64Image>();
                string commonMimeType = "image/png"; // Default or first detected mime type

                if (response?.Predictions != null && response.Predictions.Any())
                {
                    foreach (var prediction in response.Predictions)
                    {
                        if (prediction?.StructValue?.Fields != null)
                        {
                            var predictionFields = prediction.StructValue.Fields;
                            if (predictionFields.ContainsKey("bytesBase64Encoded") && predictionFields.ContainsKey("mimeType"))
                            {
                                var imageData = predictionFields["bytesBase64Encoded"].StringValue;
                                var newPrompt = predictionFields["prompt"].StringValue;
                                var currentMimeType = predictionFields["mimeType"].StringValue;

                                if (!string.IsNullOrEmpty(imageData))
                                {
                                    var bd = new CreatedBase64Image
                                    {
                                        bytesBase64 = imageData,
                                        newPrompt = newPrompt,
                                    };

                                    base64Images.Add(bd);
                                    if (!string.IsNullOrEmpty(currentMimeType) && (commonMimeType == "image/png"))
                                    {
                                        commonMimeType = currentMimeType; // Use the first valid mime type found if default
                                    }
                                }
                            }
                        }
                    }
                }

                if (base64Images.Count == 0)
                {
                    return new TaskProcessResult 
                    {
                        IsSuccess = false,
                        ErrorMessage = "No image data returned from Google Imagen 4 API",
                        PromptDetails = promptDetails,
                        ImageGenerator = ImageGeneratorApiType.GoogleImagen4,
                        ImageGeneratorDescription = generator.GetGeneratorSpecPart()
                    };
                }

                return new TaskProcessResult 
                { 
                    IsSuccess = true, 
                    Base64ImageDatas = base64Images,
                    ContentType = commonMimeType,
                    ErrorMessage = "", 
                    PromptDetails = promptDetails, 
                    ImageGenerator = ImageGeneratorApiType.GoogleImagen4, 
                    ImageGeneratorDescription = generator.GetGeneratorSpecPart() 
                };
            }
            catch (Exception ex)
            {
                var errorMessage = $"Google Imagen 4 Generator error: {ex.Message}";
                return new TaskProcessResult 
                { 
                    IsSuccess = false, 
                    ErrorMessage = errorMessage.Split("Support").FirstOrDefault(), 
                    PromptDetails = promptDetails, 
                    ImageGenerator = ImageGeneratorApiType.GoogleImagen4, 
                    ImageGeneratorDescription = generator.GetGeneratorSpecPart() 
                };
            }
            finally
            {
                _googleSemaphore.Release();
            }
        }

        private static object TraceProtobufValue(Google.Protobuf.WellKnownTypes.Value value, string fieldName)
        {
            if (value == null)
            {
                return null;
            }

            return value.KindCase switch
            {
                Google.Protobuf.WellKnownTypes.Value.KindOneofCase.NullValue => null,
                Google.Protobuf.WellKnownTypes.Value.KindOneofCase.NumberValue => value.NumberValue,
                Google.Protobuf.WellKnownTypes.Value.KindOneofCase.StringValue
                    when IsBinaryField(fieldName) => new
                    {
                        _redacted = "binary",
                        encoding = "base64",
                        encodedLength = value.StringValue.Length,
                        approximateByteLength = value.StringValue.Length * 3L / 4L,
                    },
                Google.Protobuf.WellKnownTypes.Value.KindOneofCase.StringValue => value.StringValue,
                Google.Protobuf.WellKnownTypes.Value.KindOneofCase.BoolValue => value.BoolValue,
                Google.Protobuf.WellKnownTypes.Value.KindOneofCase.StructValue =>
                    value.StructValue.Fields.ToDictionary(
                        pair => pair.Key,
                        pair => TraceProtobufValue(pair.Value, pair.Key)),
                Google.Protobuf.WellKnownTypes.Value.KindOneofCase.ListValue =>
                    value.ListValue.Values.Select(item => TraceProtobufValue(item, fieldName)).ToList(),
                _ => null,
            };
        }

        private static bool IsBinaryField(string name)
            => name.Contains("base64", StringComparison.OrdinalIgnoreCase)
                || name.Equals("bytesBase64Encoded", StringComparison.OrdinalIgnoreCase);

        public void Dispose()
        {
            _googleSemaphore?.Dispose();
        }
    }

    // Shared response models for Google Imagen API
    public class GoogleImagenResponse
    {
        public GoogleImagenGeneratedImage[] GeneratedImages { get; set; }
    }

    public class GoogleImagenGeneratedImage
    {
        public string BytesBase64Encoded { get; set; }
        public string MimeType { get; set; }
    }

    // Response models for Gemini native image generation (Nano Banana)
    public class GeminiGenerateContentResponse
    {
        public GeminiCandidate[] candidates { get; set; }
        public GeminiPromptFeedback promptFeedback { get; set; }
        public GeminiUsageMetadata usageMetadata { get; set; }
    }

    public class GeminiUsageMetadata
    {
        public int promptTokenCount { get; set; }
        public int candidatesTokenCount { get; set; }
        public int thoughtsTokenCount { get; set; }
        public int totalTokenCount { get; set; }
    }

    // Present when the request was refused before generation. blockReason
    // values seen in the wild: SAFETY, PROHIBITED_CONTENT, IMAGE_SAFETY,
    // BLOCKLIST, and the catch-all OTHER (which in practice usually means the
    // input image tripped a filter — recognizable real people are the most
    // common trigger).
    public class GeminiPromptFeedback
    {
        public string blockReason { get; set; }
    }

    public class GeminiCandidate
    {
        public GeminiContent content { get; set; }
        public string finishReason { get; set; }
    }

    public class GeminiContent
    {
        public GeminiPart[] parts { get; set; }
    }

    public class GeminiPart
    {
        public bool thought { get; set; }
        public string text { get; set; }
        public GeminiInlineData inlineData { get; set; }
    }

    public class GeminiInlineData
    {
        public string mimeType { get; set; }
        public string data { get; set; }
    }
}
