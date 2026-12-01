using System.Text;
using System.Text.Json;

namespace MultiImageClient.Tests;

public class GrokWebPromptTests
{
    [Theory]
    [InlineData("a", 8192)]
    [InlineData("é", 4096)]
    [InlineData("界", 2730)]
    [InlineData("😀", 2048)]
    public void TruncationPreservesCompleteUnicodeCharacters(string unit, int count)
    {
        var expected = string.Concat(Enumerable.Repeat(unit, count));
        var result = GrokWebClient.TruncateImagePrompt(expected + unit);
        Assert.Equal(expected, result);
        Assert.True(Encoding.UTF8.GetByteCount(result) <= GrokWebClient.MaxPromptUtf8Bytes);
        Assert.Equal(expected, GrokWebClient.TruncateImagePrompt(expected));
    }

    [Fact]
    public void TruncationKeepsPrefixWhenNextCharacterDoesNotFit()
    {
        var prefix = new string('a', 8191);
        Assert.Equal(prefix, GrokWebClient.TruncateImagePrompt(prefix + "😀z"));
        Assert.Equal("", GrokWebClient.TruncateImagePrompt(""));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("asset-1")]
    public void ChatPayloadAttachesOnlyTheGivenSourceAsset(string? assetId)
    {
        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(
            GrokWebClient.BuildImageChatPayload("a red apple", assetId, GrokWebClient.DefaultChatModel)));
        var root = doc.RootElement;

        Assert.Equal("a red apple", root.GetProperty("message").GetString());
        Assert.Equal("grok-3", root.GetProperty("modelName").GetString());
        Assert.False(root.GetProperty("temporary").GetBoolean());
        Assert.True(root.GetProperty("enableImageGeneration").GetBoolean());
        Assert.Equal(
            assetId == null ? Array.Empty<string>() : new[] { assetId },
            root.GetProperty("fileAttachments").EnumerateArray().Select(e => e.GetString()!).ToArray());
    }

    [Fact]
    public void GrokWebSideBySideDefaultsOffAndCanOptInOnCli()
    {
        Assert.False(new RunOptions().GrokWebSideBySide);
        Assert.True(RunOptions.Parse(new[] { "--grok-web-side-by-side" }).GrokWebSideBySide);
        Assert.False(RunOptions.Parse(new[] { "--grok-web-side-by-side", "--grok-web-no-side-by-side" }).GrokWebSideBySide);
    }

    [Fact]
    public void GrokWebImagineGeneratorDefaultsToSingleImage()
    {
        using var client = new GrokWebClient("sso=test");
        var stats = new MultiClientRunStats();

        var single = new GrokWebImagineGenerator(client, maxConcurrency: 1, stats, pro: true);
        Assert.Contains("single", single.GetRightParts());
        Assert.DoesNotContain("side-by-side", single.GetRightParts());
        Assert.DoesNotContain("side-by-side", single.GetGeneratorSpecPart(), StringComparison.OrdinalIgnoreCase);

        var sideBySide = new GrokWebImagineGenerator(client, maxConcurrency: 1, stats, pro: true, enableSideBySide: true);
        Assert.Contains("side-by-side", sideBySide.GetRightParts());
        Assert.Contains("side-by-side", sideBySide.GetGeneratorSpecPart(), StringComparison.OrdinalIgnoreCase);

        var detail = UiTargetCatalog.Find(UiJobRunner.KeyGrokWeb)!.Detail;
        Assert.Contains("1 image per call", detail);
        Assert.DoesNotContain("side-by-side", detail, StringComparison.OrdinalIgnoreCase);
    }
}
