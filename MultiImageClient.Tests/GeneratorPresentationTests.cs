using System;
using System.Linq;

using MultiImageClient;

using Xunit;

namespace MultiImageClient.Tests
{
    public class GeneratorPresentationTests
    {
        [Fact]
        public void GoogleContactSheetLabelsKeepCatalogProviderAndExactModel()
        {
            Assert.Equal(
                "Nano Banana 3 — Google · gemini-nano-banana-3",
                GeneratorPresentation.UiContactSheetLabel(UiJobRunner.KeyGoogle3, "google3 ui"));
            Assert.Equal(
                "Nano Banana 2.1 — Google · gemini-nano-banana-2.1",
                GeneratorPresentation.UiContactSheetLabel(UiJobRunner.KeyGoogle, "google ui"));
            Assert.Equal(
                "Nano Banana Pro — Google · gemini-3-pro-image",
                GeneratorPresentation.UiContactSheetLabel(UiJobRunner.KeyGooglePro, "googlepro ui"));
        }

        [Fact]
        public void UiCatalogAndContactSheetMappingsCoverEveryTarget()
        {
            var keys = UiJobRunner.ImageGeneratorKeys
                .Concat(UiJobRunner.DescribeKeys)
                .Append(UiJobRunner.KeyLayoutMap)
                .Append(UiJobRunner.KeyGrokWebVideo)
                .Distinct(StringComparer.Ordinal);

            foreach (var key in keys)
            {
                var displayName = GeneratorPresentation.UiDisplayName(key);
                var contactSheetLabel = GeneratorPresentation.UiContactSheetLabel(key);

                Assert.False(string.IsNullOrWhiteSpace(displayName));
                Assert.StartsWith(displayName + " — ", contactSheetLabel);
                Assert.False(contactSheetLabel.Contains(" ui", StringComparison.OrdinalIgnoreCase));
            }
        }

        [Fact]
        public void ConfigurableEndpointsIncludeImageDescribeAndLayoutMap()
        {
            Assert.True(UiJobRunner.IsConfigurableEndpointKey(UiJobRunner.KeyGpt2));
            Assert.True(UiJobRunner.IsConfigurableEndpointKey(UiJobRunner.KeyDescribeClaude));
            Assert.True(UiJobRunner.IsConfigurableEndpointKey(UiJobRunner.KeyLayoutMap));
            Assert.False(UiJobRunner.IsConfigurableEndpointKey(UiJobRunner.KeyGrokWebVideo));
            Assert.False(UiJobRunner.IsConfigurableEndpointKey("not-a-real-key"));
            Assert.Equal(
                UiJobRunner.ImageGeneratorKeys.Length + UiJobRunner.DescribeKeys.Length + 1,
                UiJobRunner.ConfigurableEndpointCount);
        }

        [Fact]
        public void ApiMappingsCoverEveryPersistedGeneratorType()
        {
            foreach (var apiType in Enum.GetValues<ImageGeneratorApiType>())
            {
                var result = new TaskProcessResult
                {
                    ImageGenerator = apiType,
                    ImageGeneratorDescription = apiType.ToString(),
                };

                var label = GeneratorPresentation.ContactSheetLabel(result);

                Assert.Contains(" — ", label);
                Assert.False(label.Contains(" ui", StringComparison.OrdinalIgnoreCase));
            }
        }

        [Fact]
        public void ContactSheetKeepsUsefulPerCallDetailAfterCanonicalName()
        {
            var result = new TaskProcessResult
            {
                GeneratorKey = UiJobRunner.KeyGpt2,
                ImageGenerator = ImageGeneratorApiType.GptImage2,
                ImageGeneratorDescription = "gpt-image-2 ui high landscape",
            };

            Assert.Equal(
                "gpt-image-2 — OpenAI · high landscape",
                GeneratorPresentation.ContactSheetLabel(result));
        }

        [Fact]
        public void CliGoogleInternalDescriptionDoesNotReplaceOrRepeatItsPublicName()
        {
            var result = new TaskProcessResult
            {
                ImageGenerator = ImageGeneratorApiType.GoogleNanoBananaPro,
                ImageGeneratorDescription = "google-GoogleNanoBananaPro",
            };

            Assert.Equal(
                "Nano Banana Pro — Google · gemini-3-pro-image",
                GeneratorPresentation.ContactSheetLabel(result));
        }

        [Fact]
        public void UnknownLegacyApiTypePreservesItsExactRecordedDescription()
        {
            var result = new TaskProcessResult
            {
                ImageGenerator = (ImageGeneratorApiType)999,
                ImageGeneratorDescription = "legacy custom producer",
            };

            Assert.Equal(
                "legacy custom producer",
                GeneratorPresentation.ContactSheetLabel(result));
        }

        [Fact]
        public void DescribeDisplayNamesUseCurrentProviderModels()
        {
            Assert.Equal("gpt-6.2-sol", OpenAIVisionDescriber.DefaultModel);
            Assert.Equal("gpt-6.2-astra", OpenAIVisionDescriber.AstraModel);
            Assert.Equal("claude-sonnet-5-5", ClaudeVisionDescriber.DefaultModel);
            Assert.Equal("gemini-3.8-flash", GeminiVisionDescriber.DefaultModel);
            Assert.Equal("gemini-4-neon", GeminiVisionDescriber.NeonModel);
            Assert.Equal("gemini-4-carbon", GeminiVisionDescriber.CarbonModel);
            Assert.Equal("gemini-4-hydrogen", GeminiVisionDescriber.HydrogenModel);
            Assert.Equal("grok-4.7", GrokVisionDescriber.DefaultModel);
            Assert.Equal(
                "OpenAI describe (gpt-6.2-sol)",
                GeneratorPresentation.UiDisplayName(UiJobRunner.KeyDescribeOpenAi));
            Assert.Equal(
                "OpenAI describe (gpt-6.2-astra)",
                GeneratorPresentation.UiDisplayName(UiJobRunner.KeyDescribeOpenAiAstra));
            Assert.Equal(
                "Claude describe (claude-sonnet-5-5)",
                GeneratorPresentation.UiDisplayName(UiJobRunner.KeyDescribeClaude));
            Assert.Equal(
                "Gemini describe (gemini-3.8-flash)",
                GeneratorPresentation.UiDisplayName(UiJobRunner.KeyDescribeGemini));
            Assert.Equal(
                "Gemini describe (gemini-4-neon)",
                GeneratorPresentation.UiDisplayName(UiJobRunner.KeyDescribeGeminiNeon));
            Assert.Equal(
                "Gemini describe (gemini-4-carbon)",
                GeneratorPresentation.UiDisplayName(UiJobRunner.KeyDescribeGeminiCarbon));
            Assert.Equal(
                "Gemini describe (gemini-4-hydrogen)",
                GeneratorPresentation.UiDisplayName(UiJobRunner.KeyDescribeGeminiHydrogen));
            Assert.Equal(
                "Gemini describe (gemini-4-argon)",
                GeneratorPresentation.UiDisplayName(UiJobRunner.KeyDescribeGeminiArgon));
            Assert.Equal(
                "Grok describe (grok-4.7)",
                GeneratorPresentation.UiDisplayName(UiJobRunner.KeyDescribeGrok));
            Assert.Equal(
                "Layout map (gemini-3.8-flash)",
                GeneratorPresentation.UiDisplayName(UiJobRunner.KeyLayoutMap));
        }
    }
}
