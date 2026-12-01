using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;

using SkiaSharp;

namespace MultiImageClient;

public sealed class DirectedPromptRewriteTests
{
    [Fact]
    public void DefaultsUseGemini4NeonAndEveryCatalogModelResolves()
    {
        Assert.Equal(new[] { "gemini-4-neon", "claude-opus-5-5" }, DirectedPromptRewrite.Models);
        Assert.Equal("gemini-4-neon", DirectedPromptRewrite.AdviceModel);
        Assert.Equal("gemini-4-neon", DirectedPromptRewrite.CondenseModel);
        Assert.Equal(ManagerCatalog.KeyGemini4Neon, DirectedPromptRewrite.DefaultAdviceKey);
        Assert.Equal(ManagerCatalog.KeyGemini4Neon, DirectedPromptRewrite.DefaultFleshOutPrimaryKey);
        Assert.Equal(ManagerCatalog.KeyClaudeOpus55, DirectedPromptRewrite.DefaultFleshOutSecondaryKey);
        Assert.Equal(ManagerCatalog.KeyGemini4Neon, DirectedPromptRewrite.DefaultCondenseKey);
        Assert.Equal(ManagerCatalog.KeyGemini4Neon, PromptSplit.ModelKey);
        Assert.Equal(ManagerCatalog.KeyGemini4Neon, PromptSubjectSynthesis.DefaultModelKey);

        foreach (var entry in ManagerCatalog.All)
        {
            Assert.Same(entry, DirectedPromptRewrite.ResolveModel(entry.Key));
            Assert.Same(entry, DirectedPromptRewrite.ResolveModel(entry.Model));
        }

        Assert.Null(DirectedPromptRewrite.ResolveModel(""));
        Assert.Null(DirectedPromptRewrite.ResolveModel("not-a-real-model"));
    }

    [Fact]
    public async Task AvailabilityChecksExactProviderKeyAndRejectsUnknownModels()
    {
        var openAiOnly = new Settings { OpenAIApiKey = "sk-test" };
        Assert.All(DirectedPromptRewrite.Models, model => Assert.NotNull(DirectedPromptRewrite.AvailabilityProblem(model, openAiOnly)));
        Assert.Null(DirectedPromptRewrite.AvailabilityProblem(ManagerCatalog.KeyGpt62Sol, openAiOnly));
        Assert.NotNull(DirectedPromptRewrite.AvailabilityProblem(ManagerCatalog.KeyGemini4Neon, openAiOnly));

        var googleOnly = new Settings { GoogleGeminiApiKey = "AIza-test" };
        Assert.Null(DirectedPromptRewrite.AvailabilityProblem(ManagerCatalog.KeyGemini4Neon, googleOnly));
        Assert.NotNull(DirectedPromptRewrite.AvailabilityProblem(ManagerCatalog.KeyGpt62Sol, googleOnly));

        var allKeys = new Settings
        {
            AnthropicApiKey = "sk-ant-test",
            OpenAIApiKey = "sk-test",
            GoogleGeminiApiKey = "AIza-test",
            XAIGrokApiKey = "xai-test",
        };
        Assert.Equal("Unknown rewrite model.", DirectedPromptRewrite.AvailabilityProblem("no-such-model", allKeys));
        var rejected = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            DirectedPromptRewrite.RewriteAsync("no-such-model", DirectedPromptRewrite.Instruction, "A red apple.", allKeys, CancellationToken.None));
        Assert.Equal("Unknown rewrite model.", rejected.Message);
    }

    [Fact]
    public void EveryDefaultRewriteModelHasAShortCatalogLabel()
        => Assert.Equal(new[] { "Gemini 4 Neon", "Opus 5.5" },
            DirectedPromptRewrite.Models.Select(model => ManagerCatalog.All.Single(m => m.Model == model).Label));

    [Fact]
    public void ValidateReplyPreservesExactTextAndRejectsEmptyReplies()
    {
        static ManagerChatReply MakeReply(string text) => new()
        {
            Text = text,
            ProviderReasoning = "",
            RawResponse = "{}",
            RedactedRequest = "{}",
            RequestBytes = 2,
            Ms = 10,
            Model = "gemini-4-neon",
        };

        Assert.Equal("  Expanded\nprompt  ", DirectedPromptRewrite.ValidateReply(MakeReply("  Expanded\nprompt  ")));
        Assert.Throws<InvalidDataException>(() => DirectedPromptRewrite.ValidateReply(MakeReply("   \n  ")));
    }

    [Fact]
    public void HistoryPagesPreserveTimestampTiesAndExactUserIdentity()
    {
        var folder = Path.Combine(Path.GetTempPath(), "mic-rewrite-tests", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        try
        {
            var settings = new Settings { ImageDownloadBaseFolder = folder, UiCommunityDbPath = Path.Combine(folder, "community.sqlite3") };
            var store = new UiCommunityStore(settings);
            for (var i = 0; i < 25; i++)
            {
                var item = store.StartClaudePromptExchange("login:alice", "Alice", DirectedPromptRewrite.OpusModel,
                    "Expand", $" original {i}\n", "system", "wire", 1000);
                store.CompleteClaudePromptExchange(item.Id, "raw", $" replacement {i}\n", "", 2000);
            }
            var first = store.ReadClaudePromptExchanges("login:alice", 20);
            var second = new UiCommunityStore(settings).ReadClaudePromptExchanges("login:alice", 20, first[^1].RequestedAtUnixMs, first[^1].Id);
            Assert.Equal(20, first.Count);
            Assert.Equal(5, second.Count);
            Assert.Equal(25, first.Concat(second).Select(x => x.Id).Distinct().Count());
            Assert.Empty(store.ReadClaudePromptExchanges("login:bob", 1, exchangeId: first[0].Id));
            var exact = Assert.Single(store.ReadClaudePromptExchanges("login:alice", 1, exchangeId: first[0].Id));
            Assert.Equal(first[0].OriginalPrompt, exact.OriginalPrompt);
            Assert.EndsWith("\n", exact.ResultPrompt);
        }
        finally { Directory.Delete(folder, true); }
    }

    [Fact]
    public void ResolveJobRewriteValidatesExactExchangeEditStateAndGroupMetadata()
    {
        var standardExchange = new UiClaudePromptExchangeRecord
        {
            Id = "ex-std-1",
            Model = DirectedPromptRewrite.NeonModel,
            Instruction = DirectedPromptRewrite.Instruction,
            OriginalPrompt = "  A fox reading a newspaper on a park bench  ",
            ResultPrompt = "A bright sunlit red fox sits on a wooden park bench reading a broadsheet.",
            Status = "succeeded",
            Purpose = "",
        };
        var customExchange = new UiClaudePromptExchangeRecord
        {
            Id = "ex-custom-2",
            Model = DirectedPromptRewrite.OpusModel,
            Instruction = "Make it a 4-panel Sunday comic strip.",
            OriginalPrompt = "A fox reading a newspaper on a park bench",
            ResultPrompt = "A bright four-panel comic strip of a red fox reading a broadsheet.",
            Status = "succeeded",
            Purpose = "",
        };

        // Verbatim standard flesh-out in a 4-model comparison batch
        var resolved1 = DirectedPromptRewrite.ResolveJobRewrite(
            standardExchange.Id,
            "A bright sunlit red fox sits on a wooden park bench reading a broadsheet.",
            "batch1234567",
            1,
            4,
            id => id == standardExchange.Id ? standardExchange : null);
        Assert.Equal("ex-std-1", resolved1.ExchangeId);
        Assert.Equal("gemini-4-neon", resolved1.Model);
        Assert.Equal("A fox reading a newspaper on a park bench", resolved1.SourcePrompt);
        Assert.Equal("", resolved1.Instruction);
        Assert.False(resolved1.Edited);
        Assert.Equal("batch1234567", resolved1.GroupId);
        Assert.Equal(1, resolved1.GroupIndex);
        Assert.Equal(4, resolved1.GroupCount);

        // Edited custom instruction standalone rewrite
        var resolved2 = DirectedPromptRewrite.ResolveJobRewrite(
            customExchange.Id,
            "A bright four-panel comic strip of a red fox reading a broadsheet with glasses.",
            "",
            0,
            0,
            id => id == customExchange.Id ? customExchange : null);
        Assert.Equal("claude-opus-5-5", resolved2.Model);
        Assert.Equal("Make it a 4-panel Sunday comic strip.", resolved2.Instruction);
        Assert.True(resolved2.Edited);
        Assert.Equal("", resolved2.GroupId);

        // Single-job contact sheet prompt documents all three steps
        var sheetPrompt = DirectedPromptRewrite.FormatContactSheetPrompt(
            "A bright four-panel comic strip of a red fox reading a broadsheet with glasses.",
            resolved2,
            new[] { UiJobRunner.KeyGpt26Sunburst, UiJobRunner.KeyIdeogramV46 });
        Assert.Contains("User prompt => Rewritten by Opus 5.5 (edited) =>", sheetPrompt);
        Assert.Contains("1. User prompt:\nA fox reading a newspaper on a park bench", sheetPrompt);
        Assert.Contains("Editing instruction:\nMake it a 4-panel Sunday comic strip.", sheetPrompt);
        Assert.Contains("2. Rewritten prompt (Opus 5.5 (edited)):", sheetPrompt);

        // Fail closed on missing, non-rewrite, failed, or malformed group inputs
        Assert.Throws<InvalidDataException>(() => DirectedPromptRewrite.ResolveJobRewrite(
            "missing", "p", "", 0, 0, _ => null));
        Assert.Throws<InvalidDataException>(() => DirectedPromptRewrite.ResolveJobRewrite(
            "split-1", "p", "", 0, 0, _ => new UiClaudePromptExchangeRecord
            {
                Id = "split-1", Model = DirectedPromptRewrite.NeonModel, OriginalPrompt = "a", ResultPrompt = "b",
                Status = "succeeded", Purpose = PromptSplit.Purpose,
            }));
        Assert.Throws<InvalidDataException>(() => DirectedPromptRewrite.ResolveJobRewrite(
            "restore-1", "p", "", 0, 0, _ => new UiClaudePromptExchangeRecord
            {
                Id = "restore-1", Model = "restore", OriginalPrompt = "a", ResultPrompt = "b",
                Status = "succeeded", Purpose = "",
            }));
        Assert.Throws<InvalidDataException>(() => DirectedPromptRewrite.ResolveJobRewrite(
            "fail-1", "p", "", 0, 0, _ => new UiClaudePromptExchangeRecord
            {
                Id = "fail-1", Model = DirectedPromptRewrite.NeonModel, OriginalPrompt = "a", ResultPrompt = "",
                Status = "failed", Purpose = "",
            }));
        Assert.Throws<InvalidDataException>(() => DirectedPromptRewrite.ResolveJobRewrite(
            standardExchange.Id, standardExchange.ResultPrompt, "BAD GROUP!", 1, 4, _ => standardExchange));
        Assert.Throws<InvalidDataException>(() => DirectedPromptRewrite.ResolveJobRewrite(
            standardExchange.Id, standardExchange.ResultPrompt, "batch1234567", 5, 4, _ => standardExchange));
        Assert.Throws<InvalidDataException>(() => DirectedPromptRewrite.ResolveJobRewrite(
            standardExchange.Id, standardExchange.ResultPrompt, "", 1, 2, _ => standardExchange));

        // 5+ writers up to MaxRewriteGroupWriters (32) succeed; 33 fails closed.
        var manyGroup = DirectedPromptRewrite.ResolveJobRewrite(
            standardExchange.Id, standardExchange.ResultPrompt, "batch1234567", 5, 6, _ => standardExchange);
        Assert.Equal(5, manyGroup.GroupIndex);
        Assert.Equal(6, manyGroup.GroupCount);
        DirectedPromptRewrite.ValidateJobRewrite(manyGroup with
        {
            GroupIndex = 32,
            GroupCount = DirectedPromptRewrite.MaxRewriteGroupWriters,
        });
        Assert.Throws<InvalidDataException>(() => DirectedPromptRewrite.ResolveJobRewrite(
            standardExchange.Id, standardExchange.ResultPrompt, "batch1234567", 33, 33, _ => standardExchange));
    }

    [Fact]
    public async Task RewriteGroupPersistsAcrossRestartOrdersBySlotAndRendersComparisonSheets()
    {
        var folder = Path.Combine(Path.GetTempPath(), "mic-rewrite-group-tests", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        try
        {
            var settings = new Settings
            {
                ImageDownloadBaseFolder = folder,
                EnableGenerationArchive = false,
            };
            var reg1 = new UiJobRegistry(settings);

            string MakePng(string name, SKColor color)
            {
                var path = Path.Combine(folder, name);
                using var bmp = Raster.Create(320, 240, color);
                Raster.SavePng(bmp, path);
                return path;
            }

            var groupId = "rwtest123456";
            var sourcePrompt = "A friendly robot baking croissants in a sunlit bakery";
            // Add slots out of order (4, 2, 1, 3) with four distinct text writers and endpoints
            var specs = new[]
            {
                (Slot: 4, Model: "grok-4.7", Gen: UiJobRunner.KeyGrokApi, Color: SKColors.DarkOrange, Prompt: "Grok rewrite: sunlit robotic boulangerie.", Edited: false),
                (Slot: 2, Model: "claude-opus-5-5", Gen: UiJobRunner.KeyIdeogramV46, Color: SKColors.CornflowerBlue, Prompt: "Opus rewrite: warm copper automaton shaping butter croissants.", Edited: true),
                (Slot: 1, Model: "gemini-4-neon", Gen: UiJobRunner.KeyBflFlux3, Color: SKColors.ForestGreen, Prompt: "Neon rewrite: cheerful studio robot glazing golden pastries.", Edited: false),
                (Slot: 3, Model: "gpt-6.2-astra", Gen: UiJobRunner.KeyGpt26Sunburst, Color: SKColors.MediumPurple, Prompt: "Astra rewrite: crisp bright daylight bakery with a pastry robot.", Edited: false),
            };

            foreach (var s in specs)
            {
                var job = new UiJob
                {
                    Prompt = s.Prompt,
                    CreatedBy = "Ernest",
                    CreatorLogin = UiLoginLinks.OwnerLogin,
                    GeneratorKeys = new[] { s.Gen },
                    Rewrite = new UiJobRewrite(
                        $"ex-{s.Slot}",
                        s.Model,
                        sourcePrompt,
                        "Show bright morning light.",
                        s.Edited,
                        groupId,
                        s.Slot,
                        4),
                };
                reg1.Add(job);
                var imgPath = MakePng($"slot-{s.Slot}.png", s.Color);
                job.StoreImagePath(s.Gen, 0, imgPath, "image/png");
                job.Emit(new
                {
                    type = "gen-result",
                    gen = s.Gen,
                    ok = true,
                    error = "",
                    ms = 1200 + s.Slot * 250,
                    images = new[] { $"/api/jobs/{job.Id}/images/{s.Gen}/0" },
                    size = "320x240",
                });
                job.Emit(new { type = "job-done" });
                job.MarkDone();
            }

            // Fresh registry reads job.json + SQLite v3 cache and returns slots 1..4 in order
            var reg2 = new UiJobRegistry(settings);
            var ordered = reg2.ListByRewriteGroup(groupId);
            Assert.Equal(4, ordered.Count);
            Assert.Equal(new[] { 1, 2, 3, 4 }, ordered.Select(j => j.Rewrite!.GroupIndex).ToArray());
            Assert.Equal(new[] { "gemini-4-neon", "claude-opus-5-5", "gpt-6.2-astra", "grok-4.7" },
                ordered.Select(j => j.Rewrite!.Model).ToArray());
            Assert.True(ordered[1].Rewrite!.Edited);
            Assert.Equal(sourcePrompt, ordered[0].Rewrite!.SourcePrompt);

            // Render comparison contact sheets (both full-text and no-text)
            var data = UiRewriteContactSheet.Read(
                ordered,
                j => j.ReadFrom(0),
                keys => $"Input sent to {keys.Count} endpoint(s).");
            Assert.Equal(4, data.Writers.Count);
            Assert.Equal("Gemini 4 Neon", data.Writers[0].ModelLabel);
            Assert.Equal("Opus 5.5", data.Writers[1].ModelLabel);

            var cellPaths = new Dictionary<(string JobId, string GeneratorKey), IReadOnlyList<string>>();
            foreach (var job in ordered)
            {
                var gen = job.GeneratorKeys[0];
                Assert.True(job.TryGetImagePath(gen, 0, out var p, out _));
                cellPaths[(job.Id, gen)] = new[] { p };
            }

            var fullPath = Path.Combine(folder, "comparison-full.png");
            var noTextPath = Path.Combine(folder, "comparison-notext.png");
            await UiRewriteContactSheet.RenderAsync(data, Array.Empty<string>(), cellPaths, includeText: true, fullPath);
            await UiRewriteContactSheet.RenderAsync(data, Array.Empty<string>(), cellPaths, includeText: false, noTextPath);

            var fullInfo = Raster.Identify(fullPath);
            var noTextInfo = Raster.Identify(noTextPath);
            Assert.True(fullInfo.Width >= 1200 && fullInfo.Height > noTextInfo.Height);
            Assert.True((long)fullInfo.Width * fullInfo.Height <= 32_000_000);
            Assert.True(noTextInfo.Width >= 1200 && noTextInfo.Height > 200);

            // Public share captures and renders 3-step rewrite lineage
            var snapshot = UiPublicShares.Capture(ordered[1]);
            Assert.NotNull(snapshot.Rewrite);
            Assert.Equal("Opus 5.5", snapshot.Rewrite!.ModelLabel);
            Assert.Equal(sourcePrompt, snapshot.Rewrite.SourcePrompt);
            Assert.True(snapshot.Rewrite.Edited);
            var html = UiPublicShares.Html(
                new UiPublicShareRecord { Token = "tok", Snapshot = snapshot },
                "https://example.invalid/public/tok/asset/",
                null);
            Assert.Contains("User prompt &rArr; Rewritten by Opus 5.5 (edited) &rArr;", html);
            Assert.Contains("1. User prompt", html);
            Assert.Contains("2. Rewritten prompt (Opus 5.5 (edited))", html);

            // Multi-endpoint-per-writer comparison sheet (2 writers x 2 endpoints)
            var multiGroupId = "rwmulti98765";
            var multiJobs = new List<UiJob>();
            var multiCellPaths = new Dictionary<(string JobId, string GeneratorKey), IReadOnlyList<string>>();
            for (var slot = 1; slot <= 2; slot++)
            {
                var model = slot == 1 ? DirectedPromptRewrite.NeonModel : DirectedPromptRewrite.OpusModel;
                var gens = new[] { UiJobRunner.KeyGpt26Sunburst, UiJobRunner.KeyIdeogramV46 };
                var job = new UiJob
                {
                    Prompt = $"Writer {slot} multi-endpoint rewrite.",
                    CreatedBy = "Ernest",
                    CreatorLogin = UiLoginLinks.OwnerLogin,
                    GeneratorKeys = gens,
                    Rewrite = new UiJobRewrite($"ex-m-{slot}", model, sourcePrompt, "", false, multiGroupId, slot, 2),
                };
                reg2.Add(job);
                foreach (var gen in gens)
                {
                    var imgPath = MakePng($"multi-{slot}-{gen}.png", slot == 1 ? SKColors.SteelBlue : SKColors.SeaGreen);
                    job.StoreImagePath(gen, 0, imgPath, "image/png");
                    job.Emit(new
                    {
                        type = "gen-result",
                        gen,
                        ok = true,
                        error = "",
                        ms = 1500,
                        images = new[] { $"/api/jobs/{job.Id}/images/{gen}/0" },
                        size = "320x240",
                    });
                    multiCellPaths[(job.Id, gen)] = new[] { imgPath };
                }
                job.Emit(new { type = "job-done" });
                job.MarkDone();
                multiJobs.Add(job);
            }
            var multiData = UiRewriteContactSheet.Read(multiJobs, j => j.ReadFrom(0), _ => "");
            var multiSheetPath = Path.Combine(folder, "comparison-multi.png");
            await UiRewriteContactSheet.RenderAsync(multiData, Array.Empty<string>(), multiCellPaths, includeText: true, multiSheetPath);
            var multiInfo = Raster.Identify(multiSheetPath);
            Assert.True(multiInfo.Width >= 1200 && multiInfo.Height > 400);
            Assert.True((long)multiInfo.Width * multiInfo.Height <= 32_000_000);

            // Fail closed when fewer than 2 jobs are given to UiRewriteContactSheet.Read
            Assert.Throws<InvalidDataException>(() => UiRewriteContactSheet.Read(
                new[] { ordered[0] }, j => j.ReadFrom(0), _ => ""));
        }
        finally
        {
            if (Directory.Exists(folder)) Directory.Delete(folder, true);
        }
    }
}
