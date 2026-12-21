using System;
using System.IO;
using System.Text.Json;
using MultiImageClient;
using Xunit;

namespace MultiImageClient.Tests;

public sealed class JobSubmitDiagnosticsTests
{
    [Fact]
    public void FormatJobSubmitRejectionLogProducesSingleLineBoundedMetadata()
    {
        var line = UiWorkflow.FormatJobSubmitRejectionLog(
            400,
            "aspect_override_conflict",
            "ernieMultiZone",
            3,
            "landscape",
            1,
            "These generators cannot override aspect ratio\nwhen an input image is attached:\trecraft-v41-pro.");

        Assert.DoesNotContain('\n', line);
        Assert.DoesNotContain('\r', line);
        Assert.DoesNotContain('\t', line);
        Assert.StartsWith(
            "UI job submit rejected [HTTP 400 aspect_override_conflict] user='ernieMultiZone' gens=3 shape='landscape' inputs=1: ",
            line);
        Assert.Contains("recraft-v41-pro.", line);
    }

    [Fact]
    public void FormatJobSubmitRejectionLogUsesFallbacksAndTruncatesLongErrors()
    {
        var huge = new string('x', 400);
        var line = UiWorkflow.FormatJobSubmitRejectionLog(400, "", "", 0, "", 0, huge);

        Assert.Contains("[HTTP 400 unknown]", line);
        Assert.Contains("user='-'", line);
        Assert.Contains("shape='-'", line);
        Assert.EndsWith("...", line);
        Assert.True(line.Length < 340);
    }

    [Fact]
    public void TelemetryStoreRecordsAndSummarizesSubmitErrorsByReason()
    {
        var dir = Path.Combine(Path.GetTempPath(), "mic-submit-diag-tests", Guid.NewGuid().ToString("N"));
        try
        {
            var now = new DateTimeOffset(2026, 11, 29, 22, 30, 0, TimeSpan.Zero);
            var store = new UiTelemetryStore(dir, clock: () => now);
            var batch = UiTelemetryStore.ParseBatchJson("""
            {
              "tab": "abcd1234",
              "page": "composer",
              "events": [
                {
                  "ev": "composer.submit_error",
                  "seq": 0,
                  "d": {
                    "stage": "direct",
                    "status": 400,
                    "reason": "non_json_response",
                    "json": false,
                    "hasImage": true,
                    "shape": "landscape",
                    "genCount": 4
                  }
                },
                {
                  "ev": "composer.submit_error",
                  "seq": 1,
                  "d": {
                    "stage": "direct",
                    "status": 400,
                    "reason": "aspect_override_conflict",
                    "json": true,
                    "hasImage": true,
                    "shape": "landscape",
                    "genCount": 2
                  }
                }
              ]
            }
            """);

            Assert.Equal(2, store.RecordBatch("ernieMultiZone", "admin", batch));

            var summaryJson = JsonSerializer.Serialize(store.BuildSummary(7));
            using var doc = JsonDocument.Parse(summaryJson);
            var breakdown = doc.RootElement.GetProperty("actionBreakdown")
                .GetProperty("composer.submit_error");
            Assert.Equal(2, breakdown.GetArrayLength());
            Assert.Contains(
                breakdown.EnumerateArray(),
                item => item.GetProperty("name").GetString() == "non_json_response"
                    && item.GetProperty("count").GetInt64() == 1);
            Assert.Contains(
                breakdown.EnumerateArray(),
                item => item.GetProperty("name").GetString() == "aspect_override_conflict"
                    && item.GetProperty("count").GetInt64() == 1);
        }
        finally
        {
            if (Directory.Exists(dir)) Directory.Delete(dir, true);
        }
    }

    [Fact]
    public void PostApiJobsRoutesEveryBadRequestThroughLoggedRejectHelper()
    {
        var repoRoot = FindRepoRoot();
        var source = File.ReadAllText(Path.Combine(repoRoot, "MultiImageClient", "Workflows", "UiWorkflow.cs"));
        var start = source.IndexOf("app.MapPost(\"/api/jobs\"", StringComparison.Ordinal);
        var end = source.IndexOf("MapGoalLoopRoutes(", start, StringComparison.Ordinal);
        Assert.True(start > 0 && end > start, "Could not locate POST /api/jobs handler in UiWorkflow.cs.");
        var handlerBody = source[start..end];

        Assert.DoesNotContain("Results.BadRequest(", handlerBody);
        Assert.Contains("\"malformed_form\"", handlerBody);
        Assert.Contains("\"aspect_override_conflict\"", handlerBody);
        Assert.Contains("\"invalid_input_image\"", handlerBody);
    }

    [Fact]
    public void PostApiVideoJobsRoutesEveryRejectionThroughLoggedRejectHelper()
    {
        var repoRoot = FindRepoRoot();
        var source = File.ReadAllText(Path.Combine(repoRoot, "MultiImageClient", "Workflows", "UiWorkflow.cs"));
        var start = source.IndexOf("app.MapPost(\"/api/video-jobs\"", StringComparison.Ordinal);
        var end = source.IndexOf("app.MapGet(\"/api/events/poll\"", start, StringComparison.Ordinal);
        Assert.True(start > 0 && end > start, "Could not locate POST /api/video-jobs handler in UiWorkflow.cs.");
        var handlerBody = source[start..end];

        Assert.DoesNotContain("Results.BadRequest(", handlerBody);
        Assert.DoesNotContain("Results.NotFound(", handlerBody);
        Assert.Contains("RejectVideoSubmit(", handlerBody);
        Assert.Contains("\"malformed_form\"", handlerBody);
    }

    [Fact]
    public void BrowserJobSubmitCallersUseSafeResponseParsingAndErrorTelemetry()
    {
        var repoRoot = FindRepoRoot();
        var wwwroot = Path.Combine(repoRoot, "MultiImageClient", "Ui", "wwwroot");
        var matchedSubmitSites = 0;

        foreach (var file in Directory.GetFiles(wwwroot, "*.js"))
        {
            var lines = File.ReadAllLines(file);
            for (var i = 0; i < lines.Length; i++)
            {
                var line = lines[i];
                var isJobPost = (line.Contains("api/jobs\"", StringComparison.Ordinal)
                    || line.Contains("api/video-jobs\"", StringComparison.Ordinal))
                    && line.Contains("method: \"POST\"", StringComparison.Ordinal);
                if (!isJobPost) continue;

                matchedSubmitSites++;
                var window = string.Join("\n", lines[i..Math.Min(lines.Length, i + 18)]);
                Assert.Contains("readApiResponse(", window);
                Assert.Contains("trackSubmitError(", window);
                Assert.DoesNotContain(".json()", window);
            }
        }

        Assert.True(matchedSubmitSites >= 4, $"Expected at least 4 job/video submit sites, found {matchedSubmitSites}.");
    }

    [Fact]
    public void PromptExchangePostRoutesRunDetachedFromRequestAbortedAndLogRejections()
    {
        var repoRoot = FindRepoRoot();
        var source = File.ReadAllText(Path.Combine(repoRoot, "MultiImageClient", "Workflows", "UiWorkflow.PromptTools.cs"));
        var start = source.IndexOf("app.MapPost(\"/api/prompt/advice\"", StringComparison.Ordinal);
        var end = source.IndexOf("app.MapGet(\"/api/prompt/split/{exchangeId}\"", start, StringComparison.Ordinal);
        Assert.True(start > 0 && end > start, "Could not locate prompt exchange POST routes.");
        var body = source[start..end];

        Assert.DoesNotContain("RequestAborted", body);
        Assert.DoesNotContain("Results.BadRequest(", body);
        Assert.DoesNotContain("Results.Conflict(", body);
        Assert.Contains("promptExchangeRunner.Start(", body);
        Assert.Contains("statusCode: 202", body);
    }

    [Fact]
    public void BrowserPromptExchangeCallersUseSafeParsingInsteadOfBareJson()
    {
        var repoRoot = FindRepoRoot();
        var wwwroot = Path.Combine(repoRoot, "MultiImageClient", "Ui", "wwwroot");
        var matched = 0;

        foreach (var fileName in new[] { "app.js", "prompt-pipeline.js" })
        {
            var lines = File.ReadAllLines(Path.Combine(wwwroot, fileName));
            for (var i = 0; i < lines.Length; i++)
            {
                var line = lines[i];
                var isPromptPost = (line.Contains("api/prompt/split\"", StringComparison.Ordinal)
                    || line.Contains("api/prompt/advice\"", StringComparison.Ordinal)
                    || line.Contains("api/prompt/condense\"", StringComparison.Ordinal)
                    || line.Contains("api/prompt/rewrite-visual\"", StringComparison.Ordinal))
                    && line.Contains("fetch(", StringComparison.Ordinal);
                if (!isPromptPost) continue;

                matched++;
                var window = string.Join("\n", lines[i..Math.Min(lines.Length, i + 40)]);
                Assert.Contains("readApiResponse(", window);
                Assert.DoesNotContain("response.json()", window);
            }
        }

        Assert.True(matched >= 4, $"Expected at least 4 prompt tool submit sites, found {matched}.");
    }

    private static string FindRepoRoot()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir != null)
        {
            if (File.Exists(Path.Combine(dir.FullName, "MultiImageClient", "Workflows", "UiWorkflow.cs")))
            {
                return dir.FullName;
            }
            dir = dir.Parent;
        }
        throw new DirectoryNotFoundException("Could not locate repository root from test directory.");
    }
}
