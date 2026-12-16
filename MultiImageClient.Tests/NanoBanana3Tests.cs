using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Xunit;

namespace MultiImageClient.Tests
{
    public sealed class NanoBanana3Tests
    {
        [Fact]
        public void ModelSlugMappingSupportsNanoBanana3AndFailsClosedOnOtherTypes()
        {
            Assert.Equal("gemini-nano-banana-3", GoogleGenerator.ModelFor(ImageGeneratorApiType.GoogleNanoBanana3));
            Assert.Equal("gemini-nano-banana-2.1", GoogleGenerator.ModelFor(ImageGeneratorApiType.GoogleNanoBanana));
            Assert.Equal("gemini-3-pro-image", GoogleGenerator.ModelFor(ImageGeneratorApiType.GoogleNanoBananaPro));
            Assert.Throws<ArgumentOutOfRangeException>(() => GoogleGenerator.ModelFor(ImageGeneratorApiType.GptImage2));
        }

        [Theory]
        [InlineData(null, "0.0411")]
        [InlineData("1K", "0.0411")]
        [InlineData("2K", "0.0579")]
        [InlineData("4K", "0.1209")]
        [InlineData("8K", "0.3477")]
        public void CostEstimateCoversAllNanoBanana3Resolutions(string? imageSize, string expected)
        {
            var generator = new GoogleGenerator(
                ImageGeneratorApiType.GoogleNanoBanana3,
                "unused",
                1,
                new MultiClientRunStats(),
                imageSize: imageSize);
            Assert.Equal(decimal.Parse(expected, CultureInfo.InvariantCulture), generator.GetCost());
            generator.Dispose();
        }

        [Fact]
        public void ConstructorValidatesSizesReferencesThinkingAndBackgroundFailClosed()
        {
            Assert.Throws<ArgumentException>(() => new GoogleGenerator(
                ImageGeneratorApiType.GoogleNanoBanana, "unused", 1, new MultiClientRunStats(), imageSize: "8K"));
            Assert.Throws<ArgumentException>(() => new GoogleGenerator(
                ImageGeneratorApiType.GoogleNanoBananaPro, "unused", 1, new MultiClientRunStats(), imageSize: "8K"));
            Assert.Throws<ArgumentException>(() => new GoogleGenerator(
                ImageGeneratorApiType.GoogleNanoBanana3, "unused", 1, new MultiClientRunStats(), imageSize: "512"));

            var fifteenPaths = Enumerable.Range(0, 15).Select(i => $"img_{i}.png").ToArray();
            Assert.Throws<ArgumentOutOfRangeException>(() => new GoogleGenerator(
                ImageGeneratorApiType.GoogleNanoBanana3, "unused", 1, new MultiClientRunStats(), inputImagePaths: fifteenPaths));

            var fourteenPaths = Enumerable.Range(0, 14).Select(i => $"img_{i}.png").ToArray();
            var maxRefGen = new GoogleGenerator(
                ImageGeneratorApiType.GoogleNanoBanana3, "unused", 1, new MultiClientRunStats(), inputImagePaths: fourteenPaths);
            maxRefGen.Dispose();

            Assert.Throws<ArgumentException>(() => new GoogleGenerator(
                ImageGeneratorApiType.GoogleNanoBananaPro, "unused", 1, new MultiClientRunStats(), thinkingLevel: "MEDIUM"));
            Assert.Throws<ArgumentException>(() => new GoogleGenerator(
                ImageGeneratorApiType.GoogleNanoBanana3, "unused", 1, new MultiClientRunStats(), thinkingLevel: "XHIGH"));

            Assert.Throws<ArgumentException>(() => new GoogleGenerator(
                ImageGeneratorApiType.GoogleNanoBanana, "unused", 1, new MultiClientRunStats(), background: "TRANSPARENT"));
            Assert.Throws<ArgumentException>(() => new GoogleGenerator(
                ImageGeneratorApiType.GoogleNanoBanana3, "unused", 1, new MultiClientRunStats(), background: "CHECKERBOARD"));

            var configured = new GoogleGenerator(
                ImageGeneratorApiType.GoogleNanoBanana3,
                "unused",
                1,
                new MultiClientRunStats(),
                aspectRatio: "16:9",
                imageSize: "4K",
                thinkingLevel: "high",
                background: "transparent");
            var rightParts = configured.GetRightParts();
            configured.Dispose();
            Assert.Contains("HIGH", rightParts);
            Assert.Contains("TRANSPARENT", rightParts);
        }

        [Fact]
        public void BuildRequestJsonEmitsNanoBanana3FieldsAndOrderedReferencesWithoutMaxOutputTokens()
        {
            var generator = new GoogleGenerator(
                ImageGeneratorApiType.GoogleNanoBanana3,
                "unused",
                1,
                new MultiClientRunStats(),
                aspectRatio: "1:8",
                imageSize: "4K",
                thinkingLevel: "high",
                background: "transparent");

            var json = generator.BuildRequestJson(
                "Bright layered scene.",
                new[]
                {
                    ("image/png", "QUFB"),
                    ("image/jpeg", "QkJC"),
                });
            generator.Dispose();

            using var doc = JsonDocument.Parse(json);
            var genConfig = doc.RootElement.GetProperty("generationConfig");
            Assert.Equal(new[] { "IMAGE" }, genConfig.GetProperty("responseModalities").EnumerateArray().Select(e => e.GetString()).ToArray());
            Assert.False(genConfig.TryGetProperty("maxOutputTokens", out _));
            Assert.False(genConfig.TryGetProperty("temperature", out _));
            Assert.False(genConfig.TryGetProperty("topP", out _));

            var imageConfig = genConfig.GetProperty("imageConfig");
            Assert.Equal("1:8", imageConfig.GetProperty("aspectRatio").GetString());
            Assert.Equal("4K", imageConfig.GetProperty("imageSize").GetString());
            Assert.Equal("TRANSPARENT", imageConfig.GetProperty("background").GetString());
            Assert.Equal("HIGH", genConfig.GetProperty("thinkingConfig").GetProperty("thinkingLevel").GetString());

            var parts = doc.RootElement.GetProperty("contents")[0].GetProperty("parts").EnumerateArray().ToArray();
            Assert.Equal(3, parts.Length);
            Assert.Contains("in order", parts[0].GetProperty("text").GetString(), StringComparison.Ordinal);
            Assert.Equal("image/png", parts[1].GetProperty("inlineData").GetProperty("mimeType").GetString());
            Assert.Equal("QUFB", parts[1].GetProperty("inlineData").GetProperty("data").GetString());
            Assert.Equal("image/jpeg", parts[2].GetProperty("inlineData").GetProperty("mimeType").GetString());
            Assert.Equal("QkJC", parts[2].GetProperty("inlineData").GetProperty("data").GetString());
        }

        [Fact]
        public async Task ExtractResponsePartsFiltersThoughtPartsAndPreservesMixedImageMimeTypesOnSave()
        {
            var jpegBytes = new byte[] { 0xFF, 0xD8, 0xFF, 0xD9 };
            var pngBytes = new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A };

            var response = new GeminiGenerateContentResponse
            {
                candidates =
                [
                    new GeminiCandidate
                    {
                        content = new GeminiContent
                        {
                            parts =
                            [
                                new GeminiPart { thought = true, text = "interim reasoning" },
                                new GeminiPart
                                {
                                    thought = true,
                                    inlineData = new GeminiInlineData { mimeType = "image/png", data = Convert.ToBase64String(pngBytes) },
                                },
                                new GeminiPart
                                {
                                    thought = false,
                                    inlineData = new GeminiInlineData { mimeType = "image/jpeg", data = Convert.ToBase64String(jpegBytes) },
                                },
                                new GeminiPart
                                {
                                    inlineData = new GeminiInlineData { mimeType = "image/png", data = Convert.ToBase64String(pngBytes) },
                                },
                            ],
                        },
                    },
                ],
            };

            var (images, texts, firstContentType) = GoogleGenerator.ExtractResponseParts(response, "layered object");
            Assert.Empty(texts);
            Assert.Equal("image/jpeg", firstContentType);
            Assert.Equal(2, images.Count);
            Assert.Equal("image/jpeg", images[0].contentType);
            Assert.Equal("image/png", images[1].contentType);

            var tempDir = Directory.CreateTempSubdirectory("mic-nb3-save-").FullName;
            try
            {
                var settings = new Settings
                {
                    ImageDownloadBaseFolder = tempDir,
                    EnableGenerationArchive = false,
                    SaveJsonLog = false,
                };
                var manager = new ImageManager(settings, new MultiClientRunStats());
                var generator = new GoogleGenerator(
                    ImageGeneratorApiType.GoogleNanoBanana3, "unused", 1, new MultiClientRunStats());
                try
                {
                    var pd = new PromptDetails();
                    pd.ReplacePrompt("layered object", "layered object", TransformationType.InitialPrompt);
                    var result = new TaskProcessResult
                    {
                        IsSuccess = true,
                        Base64ImageDatas = images,
                        ContentType = firstContentType,
                        PromptDetails = pd,
                        ImageGenerator = ImageGeneratorApiType.GoogleNanoBanana3,
                        ImageGeneratorDescription = "google3 ui",
                    };

                    var saved = await manager.ProcessAndSaveAsync(result, generator, saveAnnotatedVariants: false);
                    Assert.True(saved.IsSuccess);
                    Assert.Equal("image/jpeg", saved.GetImageContentType(0));
                    Assert.Equal("image/png", saved.GetImageContentType(1));
                    Assert.EndsWith(".jpg", saved.GetSavedRawImagePath(0), StringComparison.OrdinalIgnoreCase);
                    Assert.EndsWith(".png", saved.GetSavedRawImagePath(1), StringComparison.OrdinalIgnoreCase);
                }
                finally
                {
                    generator.Dispose();
                }
            }
            finally
            {
                try { Directory.Delete(tempDir, true); } catch (IOException) { }
            }
        }

        [Fact]
        public void ShapeMappingSupportsExtremeRatiosAndThinkingLevels()
        {
            Assert.Equal("8:1", UiShapeMapping.GoogleAspect("auto", 800, 100, includeExtremeRatios: true));
            Assert.Equal("1:8", UiShapeMapping.GoogleAspect("auto", 100, 800, includeExtremeRatios: true));
            Assert.Equal("4:1", UiShapeMapping.GoogleAspect("auto", 400, 100, includeExtremeRatios: true));
            Assert.Equal("1:4", UiShapeMapping.GoogleAspect("auto", 100, 400, includeExtremeRatios: true));
            Assert.Equal("21:9", UiShapeMapping.GoogleAspect("auto", 800, 100, includeExtremeRatios: false));

            Assert.Equal("MINIMAL", UiShapeMapping.GoogleThinkingLevel("low"));
            Assert.Equal("MEDIUM", UiShapeMapping.GoogleThinkingLevel("medium"));
            Assert.Equal("MEDIUM", UiShapeMapping.GoogleThinkingLevel("high"));
            Assert.Equal("HIGH", UiShapeMapping.GoogleThinkingLevel("xhigh"));
            Assert.Equal("HIGH", UiShapeMapping.GoogleThinkingLevel("max"));
            Assert.Throws<ArgumentException>(() => UiShapeMapping.GoogleThinkingLevel(""));
            Assert.Throws<ArgumentException>(() => UiShapeMapping.GoogleThinkingLevel("bogus"));
        }

        [Fact]
        public void CatalogAndRunnerExposeNanoBanana3WithMultiInputAndKeyGate()
        {
            Assert.Contains(UiJobRunner.KeyGoogle3, UiJobRunner.ImageGeneratorKeys);
            Assert.Contains(UiJobRunner.KeyGoogle3, UiJobRunner.ImageCapableKeys);
            Assert.Contains(UiJobRunner.KeyGoogle3, UiJobRunner.SketchCapableKeys);
            Assert.Contains(UiJobRunner.KeyGoogle3, UiTargetCatalog.MultiInputImageKeys);
            Assert.Contains(UiJobRunner.KeyGoogle, UiTargetCatalog.MultiInputImageKeys);
            Assert.Contains(UiJobRunner.KeyGooglePro, UiTargetCatalog.MultiInputImageKeys);

            var descriptor = UiTargetCatalog.GetRequired(UiJobRunner.KeyGoogle3);
            Assert.Equal(GoogleGenerator.MaxInputImages, descriptor.MaxInputImages);
            Assert.Equal("Nano Banana 3", descriptor.DisplayName);

            var unconfiguredRunner = new UiJobRunner(
                new Settings
                {
                    ImageDownloadBaseFolder = Path.GetTempPath(),
                    EnableGenerationArchive = false,
                },
                new MultiClientRunStats(),
                new RunOptions());
            Assert.NotNull(unconfiguredRunner.DescribeAvailabilityProblem(UiJobRunner.KeyGoogle3));

            var configuredRunner = new UiJobRunner(
                new Settings
                {
                    GoogleGeminiApiKey = "AIza-test",
                    ImageDownloadBaseFolder = Path.GetTempPath(),
                    EnableGenerationArchive = false,
                },
                new MultiClientRunStats(),
                new RunOptions());
            Assert.Null(configuredRunner.DescribeAvailabilityProblem(UiJobRunner.KeyGoogle3));
        }
    }
}
