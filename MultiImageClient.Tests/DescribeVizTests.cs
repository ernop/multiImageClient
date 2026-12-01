using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading.Tasks;

using Microsoft.Data.Sqlite;
using SkiaSharp;

namespace MultiImageClient;

public sealed class DescribeVizTests
{
    private static string CreateTempFolder(string prefix)
    {
        var folder = Path.Combine(Path.GetTempPath(), prefix, Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        return folder;
    }

    private static string MakePng(string folder, string name, SKColor color, int width = 320, int height = 240)
    {
        var path = Path.Combine(folder, name);
        using var bmp = Raster.Create(width, height, color);
        Raster.SavePng(bmp, path);
        return path;
    }

    [Fact]
    public void ResolveJobDescribeVizValidatesEditedStateAndIdeogramLabel()
    {
        var folder = CreateTempFolder("mic-describe-viz-resolve");
        try
        {
            var settings = new Settings
            {
                ImageDownloadBaseFolder = folder,
                EnableGenerationArchive = false,
            };
            var registry = new UiJobRegistry(settings);
            var sourcePng = MakePng(folder, "source.png", SKColors.CadetBlue);

            var describeJob = new UiJob
            {
                Prompt = UiDescribeViz.SceneVizInstruction,
                CreatedBy = "Ernest",
                CreatorLogin = UiLoginLinks.OwnerLogin,
                InputImagePaths = new[] { sourcePng },
                GeneratorKeys = new[] { UiJobRunner.KeyDescribeOpenAiAstra, UiJobRunner.KeyDescribeIdeogram },
            };
            registry.Add(describeJob);

            const string openAiText = "A wooden lighthouse above choppy blue waves.\nCrisp morning light.";
            describeJob.Emit(new
            {
                type = "gen-result",
                gen = UiJobRunner.KeyDescribeOpenAiAstra,
                ok = true,
                resultKind = "text",
                label = "OpenAI GPT-6.2 Astra",
                error = "",
                ms = 850,
                texts = new[]
                {
                    new { inputIndex = 0, text = openAiText, comments = "Avoided meta-phrases." },
                },
            });
            describeJob.Emit(new
            {
                type = "gen-result",
                gen = UiJobRunner.KeyDescribeIdeogram,
                ok = true,
                resultKind = "text",
                label = "Ideogram (fixed instruction; the prompt is not sent)",
                error = "",
                ms = 620,
                texts = new[]
                {
                    new { inputIndex = 0, text = "Coastal wooden lighthouse on rocky cliff.", comments = "" },
                },
            });
            describeJob.Emit(new { type = "job-done" });
            describeJob.MarkDone();

            var unedited = UiDescribeViz.ResolveJobDescribeViz(
                describeJob,
                UiJobRunner.KeyDescribeOpenAiAstra,
                0,
                openAiText,
                "",
                0,
                0);
            Assert.Equal(describeJob.Id, unedited.SourceJobId);
            Assert.Equal(0, unedited.SourceInputIndex);
            Assert.Equal(UiJobRunner.KeyDescribeOpenAiAstra, unedited.DescriberKey);
            Assert.Equal("OpenAI GPT-6.2 Astra", unedited.DescriberLabel);
            Assert.Equal(UiDescribeViz.SceneVizInstruction, unedited.Instruction);
            Assert.False(unedited.Edited);

            var edited = UiDescribeViz.ResolveJobDescribeViz(
                describeJob,
                UiJobRunner.KeyDescribeOpenAiAstra,
                0,
                openAiText + " Dramatic clouds.",
                "dvgrp1234",
                1,
                2);
            Assert.True(edited.Edited);
            Assert.Equal("dvgrp1234", edited.GroupId);
            Assert.Equal(1, edited.GroupIndex);
            Assert.Equal(2, edited.GroupCount);

            var ideogram = UiDescribeViz.ResolveJobDescribeViz(
                describeJob,
                UiJobRunner.KeyDescribeIdeogram,
                0,
                "Coastal wooden lighthouse on rocky cliff.",
                "dvgrp1234",
                2,
                2);
            Assert.Equal("Ideogram", ideogram.DescriberLabel);
            Assert.Equal("", ideogram.Instruction);
            Assert.False(ideogram.Edited);
        }
        finally
        {
            if (Directory.Exists(folder)) Directory.Delete(folder, true);
        }
    }

    [Fact]
    public void ResolveJobDescribeVizFailsClosedOnInvalidOrIncompleteInputs()
    {
        var folder = CreateTempFolder("mic-describe-viz-invalid");
        try
        {
            var settings = new Settings
            {
                ImageDownloadBaseFolder = folder,
                EnableGenerationArchive = false,
            };
            var registry = new UiJobRegistry(settings);
            var sourcePng = MakePng(folder, "source.png", SKColors.SlateGray);

            var describeJob = new UiJob
            {
                Prompt = UiJobRunner.DefaultDescribeInstruction,
                CreatedBy = "Ernest",
                CreatorLogin = UiLoginLinks.OwnerLogin,
                InputImagePaths = new[] { sourcePng },
                GeneratorKeys = new[]
                {
                    UiJobRunner.KeyDescribeOpenAiAstra,
                    UiJobRunner.KeyDescribeClaude,
                    UiJobRunner.KeyLayoutMap,
                },
            };
            registry.Add(describeJob);

            describeJob.Emit(new
            {
                type = "gen-result",
                gen = UiJobRunner.KeyDescribeOpenAiAstra,
                ok = true,
                resultKind = "text",
                label = "OpenAI GPT-6.2 Astra",
                texts = new[] { new { inputIndex = 0, text = "Valid description.", comments = "" } },
            });
            describeJob.Emit(new
            {
                type = "gen-result",
                gen = UiJobRunner.KeyDescribeClaude,
                ok = false,
                resultKind = "text",
                label = "Claude Sonnet 5.5",
                error = "Rate limit exceeded",
            });
            describeJob.Emit(new
            {
                type = "gen-result",
                gen = UiJobRunner.KeyLayoutMap,
                ok = true,
                resultKind = "text",
                label = "Layout Map",
                texts = new[] { new { inputIndex = 0, text = "top-left box", comments = "" } },
            });

            // layout-map is not a text describe endpoint
            Assert.Throws<InvalidDataException>(() => UiDescribeViz.ResolveJobDescribeViz(
                describeJob, UiJobRunner.KeyLayoutMap, 0, "top-left box", "", 0, 0));

            // failed describer rejected
            Assert.Throws<InvalidDataException>(() => UiDescribeViz.ResolveJobDescribeViz(
                describeJob, UiJobRunner.KeyDescribeClaude, 0, "Fallback text", "", 0, 0));

            // missing describer result rejected
            Assert.Throws<InvalidDataException>(() => UiDescribeViz.ResolveJobDescribeViz(
                describeJob, UiJobRunner.KeyDescribeGrok, 0, "Fallback text", "", 0, 0));

            // invalid input index rejected
            Assert.Throws<InvalidDataException>(() => UiDescribeViz.ResolveJobDescribeViz(
                describeJob, UiJobRunner.KeyDescribeOpenAiAstra, -1, "Valid description.", "", 0, 0));
            Assert.Throws<InvalidDataException>(() => UiDescribeViz.ResolveJobDescribeViz(
                describeJob, UiJobRunner.KeyDescribeOpenAiAstra, 1, "Valid description.", "", 0, 0));

            // invalid group bounds / characters rejected
            Assert.Throws<InvalidDataException>(() => UiDescribeViz.ResolveJobDescribeViz(
                describeJob, UiJobRunner.KeyDescribeOpenAiAstra, 0, "Valid description.", "", 1, 2));
            Assert.Throws<InvalidDataException>(() => UiDescribeViz.ResolveJobDescribeViz(
                describeJob, UiJobRunner.KeyDescribeOpenAiAstra, 0, "Valid description.", "short", 1, 2));
            Assert.Throws<InvalidDataException>(() => UiDescribeViz.ResolveJobDescribeViz(
                describeJob, UiJobRunner.KeyDescribeOpenAiAstra, 0, "Valid description.", "UPPERCASE12", 1, 2));
            Assert.Throws<InvalidDataException>(() => UiDescribeViz.ResolveJobDescribeViz(
                describeJob, UiJobRunner.KeyDescribeOpenAiAstra, 0, "Valid description.", "validgroup1", 3, 2));
            Assert.Throws<InvalidDataException>(() => UiDescribeViz.ResolveJobDescribeViz(
                describeJob, UiJobRunner.KeyDescribeOpenAiAstra, 0, "Valid description.", "validgroup1", 1, 1));
        }
        finally
        {
            if (Directory.Exists(folder)) Directory.Delete(folder, true);
        }
    }

    [Fact]
    public void ReadDescribeResultsHandlesRunningMixedAndNonDescribeJobs()
    {
        var folder = CreateTempFolder("mic-describe-viz-results");
        try
        {
            var settings = new Settings
            {
                ImageDownloadBaseFolder = folder,
                EnableGenerationArchive = false,
            };
            var registry = new UiJobRegistry(settings);
            var sourcePng = MakePng(folder, "source.png", SKColors.ForestGreen);

            var nonDescribe = new UiJob
            {
                Prompt = "A plain prompt",
                CreatedBy = "Ernest",
                GeneratorKeys = new[] { UiJobRunner.KeyGoogle },
            };
            registry.Add(nonDescribe);
            Assert.Empty(UiDescribeViz.ReadDescribeResults(nonDescribe));

            var describeJob = new UiJob
            {
                Prompt = "Describe textures cleanly.",
                CreatedBy = "Ernest",
                InputImagePaths = new[] { sourcePng },
                GeneratorKeys = new[]
                {
                    UiJobRunner.KeyDescribeOpenAiAstra,
                    UiJobRunner.KeyDescribeClaude,
                    UiJobRunner.KeyDescribeIdeogram,
                },
            };
            registry.Add(describeJob);
            describeJob.Emit(new
            {
                type = "gen-result",
                gen = UiJobRunner.KeyDescribeOpenAiAstra,
                ok = true,
                resultKind = "text",
                label = "OpenAI GPT-6.2 Astra",
                error = "",
                texts = new[] { new { inputIndex = 0, text = "Weathered pine planks.", comments = "Note one" } },
            });

            // Still running: Claude and Ideogram should appear as pending
            var whileRunning = UiDescribeViz.ReadDescribeResults(describeJob);
            Assert.Equal(3, whileRunning.Count);
            Assert.True(whileRunning[0].Ok);
            Assert.Equal("Weathered pine planks.", whileRunning[0].Texts[0].Text);
            Assert.Equal("Note one", whileRunning[0].Texts[0].Comments);
            Assert.False(whileRunning[1].Ok);
            Assert.Equal("Waiting for description...", whileRunning[1].Error);

            describeJob.Emit(new
            {
                type = "gen-result",
                gen = UiJobRunner.KeyDescribeClaude,
                ok = false,
                resultKind = "text",
                label = "Claude Sonnet 5.5",
                error = "Upstream timeout",
            });
            describeJob.Emit(new
            {
                type = "gen-result",
                gen = UiJobRunner.KeyDescribeIdeogram,
                ok = true,
                resultKind = "text",
                label = "Ideogram (fixed instruction; the prompt is not sent)",
                texts = new[] { new { inputIndex = 0, text = "Rustic green door.", comments = "" } },
            });
            describeJob.Emit(new { type = "job-done" });
            describeJob.MarkDone();

            var doneResults = UiDescribeViz.ReadDescribeResults(describeJob);
            Assert.Equal(3, doneResults.Count);
            Assert.True(doneResults[0].Ok);
            Assert.False(doneResults[1].Ok);
            Assert.Equal("Upstream timeout", doneResults[1].Error);
            Assert.True(doneResults[2].Ok);
            Assert.Equal("Ideogram", doneResults[2].Label);
        }
        finally
        {
            if (Directory.Exists(folder)) Directory.Delete(folder, true);
        }
    }

    [Fact]
    public void FormatContactSheetPromptFormatsThreeStepChain()
    {
        var openAiInfo = new UiJobDescribeViz(
            "src123",
            0,
            UiJobRunner.KeyDescribeOpenAiAstra,
            "OpenAI GPT-6.2 Astra",
            "Write a bright visual scene prompt.",
            Edited: true);
        var formatted = UiDescribeViz.FormatContactSheetPrompt(
            "Sunlight through glass.",
            openAiInfo,
            new[] { UiJobRunner.KeyGoogle });
        Assert.Contains("Source image => Described by OpenAI GPT-6.2 Astra (edited) => Visualized by Nano Banana 2.1", formatted);
        Assert.Contains("Describe instruction:\nWrite a bright visual scene prompt.", formatted);
        Assert.Contains("Description prompt (OpenAI GPT-6.2 Astra (edited)):\nSunlight through glass.", formatted);

        var ideogramInfo = new UiJobDescribeViz(
            "src123",
            0,
            UiJobRunner.KeyDescribeIdeogram,
            "Ideogram",
            "",
            Edited: false);
        var formattedIdeogram = UiDescribeViz.FormatContactSheetPrompt(
            "Glass conservatory.",
            ideogramInfo,
            new[] { UiJobRunner.KeyGoogle });
        Assert.Contains("Source image => Described by Ideogram => Visualized by Nano Banana 2.1", formattedIdeogram);
        Assert.Contains("Fixed built-in Ideogram /describe instruction", formattedIdeogram);
    }

    [Fact]
    public async Task DescribeVizGroupPersistsAcrossRestartOrdersBySlotRendersContactSheetsAndPublicShares()
    {
        var folder = CreateTempFolder("mic-describe-viz-group");
        try
        {
            var settings = new Settings
            {
                ImageDownloadBaseFolder = folder,
                EnableGenerationArchive = false,
            };
            var reg1 = new UiJobRegistry(settings);
            var sourcePng = MakePng(folder, "source.png", SKColors.SteelBlue, 400, 300);

            var sourceJob = new UiJob
            {
                Prompt = UiDescribeViz.SceneVizInstruction,
                CreatedBy = "Ernest",
                CreatorLogin = UiLoginLinks.OwnerLogin,
                InputImagePaths = new[] { sourcePng },
                GeneratorKeys = new[]
                {
                    UiJobRunner.KeyDescribeOpenAiAstra,
                    UiJobRunner.KeyDescribeClaude,
                    UiJobRunner.KeyDescribeIdeogram,
                },
            };
            reg1.Add(sourceJob);

            const string openAiDesc = "Steel-blue harbor lighthouse at sunrise with gulls.";
            const string claudeDesc = "Painted wooden pier leading to a cobalt beacon tower.";
            const string ideogramDesc = "Minimalist blue maritime beacon by calm water.";
            sourceJob.Emit(new
            {
                type = "gen-result",
                gen = UiJobRunner.KeyDescribeOpenAiAstra,
                ok = true,
                resultKind = "text",
                label = "OpenAI GPT-6.2 Astra",
                texts = new[] { new { inputIndex = 0, text = openAiDesc, comments = "" } },
            });
            sourceJob.Emit(new
            {
                type = "gen-result",
                gen = UiJobRunner.KeyDescribeClaude,
                ok = true,
                resultKind = "text",
                label = "Claude Sonnet 5.5",
                texts = new[] { new { inputIndex = 0, text = claudeDesc, comments = "" } },
            });
            sourceJob.Emit(new
            {
                type = "gen-result",
                gen = UiJobRunner.KeyDescribeIdeogram,
                ok = true,
                resultKind = "text",
                label = "Ideogram (fixed instruction; the prompt is not sent)",
                texts = new[] { new { inputIndex = 0, text = ideogramDesc, comments = "" } },
            });
            sourceJob.Emit(new { type = "job-done" });
            sourceJob.MarkDone();

            const string groupId = "dvtest123456";
            // Add visualization jobs out of order (slots 3, 1, 2) using Nano Banana 2.1
            var specs = new[]
            {
                (Slot: 3, Key: UiJobRunner.KeyDescribeIdeogram, Prompt: ideogramDesc, Color: SKColors.CornflowerBlue),
                (Slot: 1, Key: UiJobRunner.KeyDescribeOpenAiAstra, Prompt: openAiDesc + " Extra warm clouds.", Color: SKColors.DarkOrange),
                (Slot: 2, Key: UiJobRunner.KeyDescribeClaude, Prompt: claudeDesc, Color: SKColors.ForestGreen),
            };

            foreach (var s in specs)
            {
                var info = UiDescribeViz.ResolveJobDescribeViz(
                    sourceJob, s.Key, 0, s.Prompt, groupId, s.Slot, 3);
                var vizJob = new UiJob
                {
                    Prompt = s.Prompt,
                    CreatedBy = "Ernest",
                    CreatorLogin = UiLoginLinks.OwnerLogin,
                    GeneratorKeys = new[] { UiJobRunner.KeyGoogle },
                    DescribeViz = info,
                };
                reg1.Add(vizJob);
                var outPng = MakePng(folder, $"viz-{s.Slot}.png", s.Color, 320, 240);
                vizJob.StoreImagePath(UiJobRunner.KeyGoogle, 0, outPng, "image/png");
                vizJob.Emit(new
                {
                    type = "gen-result",
                    gen = UiJobRunner.KeyGoogle,
                    ok = true,
                    error = "",
                    ms = 1100 + s.Slot * 200,
                    images = new[] { $"/api/jobs/{vizJob.Id}/images/{UiJobRunner.KeyGoogle}/0" },
                    size = "320x240",
                });
                vizJob.Emit(new { type = "job-done" });
                vizJob.MarkDone();
            }

            // Verify SQLite history cache is SchemaVersion 4
            var cachePath = UiHistoryIndexCache.CachePath(Path.Combine(folder, "UiHistory"));
            Assert.True(File.Exists(cachePath));
            using (var conn = new SqliteConnection($"Data Source={cachePath};Mode=ReadOnly"))
            {
                conn.Open();
                using var cmd = conn.CreateCommand();
                cmd.CommandText = "SELECT value FROM meta WHERE key = 'schema_version';";
                Assert.Equal("4", cmd.ExecuteScalar() as string);
            }

            // Fresh registry reads job.json + index-cache.sqlite3 and returns slots 1..3 in order
            var reg2 = new UiJobRegistry(settings);
            var ordered = reg2.ListByDescribeVizGroup(groupId);
            Assert.Equal(3, ordered.Count);
            Assert.Equal(new[] { 1, 2, 3 }, ordered.Select(j => j.DescribeViz!.GroupIndex).ToArray());
            Assert.Equal(
                new[]
                {
                    UiJobRunner.KeyDescribeOpenAiAstra,
                    UiJobRunner.KeyDescribeClaude,
                    UiJobRunner.KeyDescribeIdeogram,
                },
                ordered.Select(j => j.DescribeViz!.DescriberKey).ToArray());
            Assert.True(ordered[0].DescribeViz!.Edited);
            Assert.False(ordered[1].DescribeViz!.Edited);
            Assert.Equal("Ideogram", ordered[2].DescribeViz!.DescriberLabel);
            Assert.Equal("", ordered[2].DescribeViz!.Instruction);

            var data = UiDescribeVizContactSheet.Read(ordered, sourceJob, j => j.ReadFrom(0));
            Assert.Equal(3, data.Entries.Count);
            Assert.Equal(UiDescribeViz.SceneVizInstruction, data.Instruction);
            Assert.True(data.HasFixedInstructionEndpoint);
            Assert.False(data.HasOnlyFixedInstructionEndpoint);

            var cellPaths = new Dictionary<(string JobId, string GeneratorKey), IReadOnlyList<string>>();
            foreach (var job in ordered)
            {
                Assert.True(job.TryGetImagePath(UiJobRunner.KeyGoogle, 0, out var p, out _));
                cellPaths[(job.Id, UiJobRunner.KeyGoogle)] = new[] { p };
            }

            var fullPath = Path.Combine(folder, "describe-viz-full.png");
            var noTextPath = Path.Combine(folder, "describe-viz-notext.png");
            await UiDescribeVizContactSheet.RenderAsync(data, sourcePng, cellPaths, includeText: true, fullPath);
            await UiDescribeVizContactSheet.RenderAsync(data, sourcePng, cellPaths, includeText: false, noTextPath);

            var fullInfo = Raster.Identify(fullPath);
            var noTextInfo = Raster.Identify(noTextPath);
            Assert.True(fullInfo.Width >= 900 && fullInfo.Height > noTextInfo.Height);
            Assert.True((long)fullInfo.Width * fullInfo.Height <= 32_000_000);
            Assert.True(noTextInfo.Width >= 900 && noTextInfo.Height > 200);

            // Fail-closed guards on UiDescribeVizContactSheet.Read
            Assert.Throws<InvalidDataException>(() => UiDescribeVizContactSheet.Read(
                new[] { ordered[0] }, sourceJob, j => j.ReadFrom(0)));
            Assert.Throws<InvalidDataException>(() => UiDescribeVizContactSheet.Read(
                ordered, ordered[0], j => j.ReadFrom(0)));

            // Public share captures and renders 3-step Describe -> Visualize lineage
            var snapshot = UiPublicShares.Capture(ordered[0]);
            Assert.NotNull(snapshot.DescribeViz);
            Assert.Equal("OpenAI GPT-6.2 Astra", snapshot.DescribeViz!.DescriberLabel);
            Assert.True(snapshot.DescribeViz.Edited);
            var html = UiPublicShares.Html(
                new UiPublicShareRecord { Token = "dvtok", Snapshot = snapshot },
                "https://example.invalid/public/dvtok/asset/",
                null);
            Assert.Contains("Source image &rArr; Described by OpenAI GPT-6.2 Astra (edited) &rArr; Visualized by Nano Banana 2.1", html);
            Assert.Contains("<details><summary>Describe instruction</summary>", html);
            Assert.Contains("2. Description prompt (OpenAI GPT-6.2 Astra (edited))", html);

            // Ideogram fixed-captioner notice on public share when Instruction is empty
            var ideogramSnap = UiPublicShares.Capture(ordered[2]);
            var ideogramHtml = UiPublicShares.Html(
                new UiPublicShareRecord { Token = "dvtok2", Snapshot = ideogramSnap },
                "https://example.invalid/public/dvtok2/asset/",
                null);
            Assert.Contains("Ideogram /describe used its fixed built-in captioner", ideogramHtml);
        }
        finally
        {
            if (Directory.Exists(folder)) Directory.Delete(folder, true);
        }
    }

    [Fact]
    public void CleanLayoutSketchRendersEightPaletteColorsAndResolvePreservesUneditedState()
    {
        var regions = new List<UiLayoutMapRegion>
        {
            new("Brass watch", 100, 100, 600, 500),
            new("Oak moss", 200, 500, 900, 950),
        };
        using var cleanSketch = UiLayoutMapRenderer.RenderCleanSketchMap(800, 600, regions);
        Assert.Equal(1024, cleanSketch.Width);
        Assert.Equal(768, cleanSketch.Height);
        // Red #E53935 inside region 0; Blue #1E88E5 inside region 1
        var c0 = cleanSketch.GetPixel(250, 200);
        var c1 = cleanSketch.GetPixel(700, 400);
        Assert.Equal(SKColor.Parse("E53935"), c0);
        Assert.Equal(SKColor.Parse("1E88E5"), c1);

        var legend = UiLayoutMapRenderer.BuildSketchLegendParagraph(regions, "Watch left over moss.");
        Assert.Contains("Composition sketch legend:", legend);
        Assert.Contains("red = Brass watch", legend);
        Assert.Contains("blue = Oak moss", legend);

        var sketchState = UiLayoutMapRenderer.BuildSketchComposerState(800, 600, regions);
        Assert.Equal("landscape", sketchState.Aspect);
        Assert.NotNull(sketchState.Palette);
        Assert.Equal(8, sketchState.Palette!.Count);
        Assert.Equal("Brass watch", sketchState.Meanings[0]);
        Assert.Equal("Oak moss", sketchState.Meanings[1]);

        var folder = CreateTempFolder("mic-describe-layout-resolve");
        try
        {
            var settings = new Settings
            {
                ImageDownloadBaseFolder = folder,
                EnableGenerationArchive = false,
            };
            var registry = new UiJobRegistry(settings);
            var sourcePng = MakePng(folder, "source.png", SKColors.CadetBlue, 800, 600);
            var describeJob = new UiJob
            {
                Prompt = UiDescribeViz.SceneVizInstruction,
                CreatedBy = "Ernest",
                CreatorLogin = UiLoginLinks.OwnerLogin,
                InputImagePaths = new[] { sourcePng },
                GeneratorKeys = new[] { UiJobRunner.KeyDescribeOpenAiAstra, UiJobRunner.KeyLayoutMap },
            };
            registry.Add(describeJob);

            const string descText = "A detailed brass watch over damp green moss.";
            describeJob.Emit(new
            {
                type = "gen-result",
                gen = UiJobRunner.KeyDescribeOpenAiAstra,
                ok = true,
                resultKind = "text",
                label = "OpenAI GPT-6.2 Astra",
                texts = new[] { new { inputIndex = 0, text = descText, comments = "" } },
            });
            describeJob.Emit(new
            {
                type = "gen-result",
                gen = UiJobRunner.KeyLayoutMap,
                ok = true,
                error = "",
                label = "Layout map (Gemini 3.8 Flash)",
                images = new[] { $"/api/jobs/{describeJob.Id}/images/{UiJobRunner.KeyLayoutMap}/0" },
                layouts = new[]
                {
                    new
                    {
                        inputIndex = 0,
                        summary = "Watch left over moss.",
                        sourceWidth = 800,
                        sourceHeight = 600,
                        regions = new[]
                        {
                            new { label = "Brass watch", ymin = 100, xmin = 100, ymax = 600, xmax = 500 },
                            new { label = "Oak moss", ymin = 200, xmin = 500, ymax = 900, xmax = 950 },
                        },
                    },
                },
            });
            describeJob.Emit(new { type = "job-done" });
            describeJob.MarkDone();

            var mapInfo = UiDescribeViz.ReadLayoutMap(describeJob, 0);
            Assert.NotNull(mapInfo);
            Assert.True(mapInfo!.Ok);
            Assert.Equal(2, mapInfo.Regions.Count);
            Assert.Equal(800, mapInfo.SourceWidth);
            Assert.Contains("red = Brass watch", mapInfo.SketchLegend);

            var withLegendPrompt = $"{descText}\n\n{mapInfo.SketchLegend}";
            var resolvedGemini = UiDescribeViz.ResolveJobDescribeViz(
                describeJob,
                UiJobRunner.KeyDescribeOpenAiAstra,
                0,
                withLegendPrompt,
                "dvlay1234567",
                1,
                2,
                UiDescribeViz.LayoutModeGemini);
            Assert.False(resolvedGemini.Edited);
            Assert.Equal(UiDescribeViz.LayoutModeGemini, resolvedGemini.LayoutMode);

            var resolvedEditedCustom = UiDescribeViz.ResolveJobDescribeViz(
                describeJob,
                UiJobRunner.KeyDescribeOpenAiAstra,
                0,
                $"{descText} Added rain.\n\n{legend}",
                "",
                0,
                0,
                UiDescribeViz.LayoutModeCustomSketch);
            Assert.True(resolvedEditedCustom.Edited);
            Assert.Equal(UiDescribeViz.LayoutModeCustomSketch, resolvedEditedCustom.LayoutMode);

            Assert.Throws<InvalidDataException>(() => UiDescribeViz.ResolveJobDescribeViz(
                describeJob, UiJobRunner.KeyDescribeOpenAiAstra, 0, descText, "", 0, 0, "bogus-mode"));

            var vizJob = new UiJob
            {
                Prompt = withLegendPrompt,
                CreatedBy = "Ernest",
                CreatorLogin = UiLoginLinks.OwnerLogin,
                GeneratorKeys = new[] { UiJobRunner.KeyGpt26Flare },
                DescribeViz = resolvedGemini,
            };
            registry.Add(vizJob);
            var flareImg = MakePng(folder, "flare.png", SKColors.Goldenrod);
            vizJob.StoreImagePath(UiJobRunner.KeyGpt26Flare, 0, flareImg, "image/png");
            vizJob.Emit(new
            {
                type = "gen-result",
                gen = UiJobRunner.KeyGpt26Flare,
                ok = true,
                error = "",
                ms = 900,
                images = new[] { $"/api/jobs/{vizJob.Id}/images/{UiJobRunner.KeyGpt26Flare}/0" },
                size = "320x240",
            });
            vizJob.Emit(new { type = "job-done" });
            vizJob.MarkDone();
            var snap = UiPublicShares.Capture(vizJob);
            Assert.Equal(UiDescribeViz.LayoutModeGemini, snap.DescribeViz!.LayoutMode);
            var shareHtml = UiPublicShares.Html(
                new UiPublicShareRecord { Token = "dvlaytok", Snapshot = snap },
                "https://example.invalid/public/dvlaytok/asset/",
                null);
            Assert.Contains("(+ Gemini 3.8 layout map)", shareHtml);
        }
        finally
        {
            if (Directory.Exists(folder)) Directory.Delete(folder, true);
        }
    }

    [Fact]
    public void ShouldBuildPerJobContactSheetSkipsSingleImageGroupedSubJobs()
    {
        TaskProcessResult MakeResult(string genKey, int imageCount)
        {
            var r = new TaskProcessResult
            {
                GeneratorKey = genKey,
                ImageGeneratorDescription = genKey,
                IsSuccess = imageCount > 0,
            };
            for (var i = 0; i < imageCount; i++)
            {
                r.SetSavedRawImagePath(i, $"/tmp/fake-{genKey}-{i}.png");
            }
            return r;
        }

        // Empty results never build a sheet.
        Assert.False(UiJobRunner.ShouldBuildPerJobContactSheet(
            new UiJob { Prompt = "standalone empty" },
            Array.Empty<TaskProcessResult>()));

        // Standalone 1-image direct job still builds a combined contact sheet.
        Assert.True(UiJobRunner.ShouldBuildPerJobContactSheet(
            new UiJob { Prompt = "standalone direct" },
            new[] { MakeResult(UiJobRunner.KeyGpt26Flare, 1) }));

        // Grouped 1-image Split, Rewrite, and DescribeViz sub-jobs skip redundant per-card grids.
        Assert.False(UiJobRunner.ShouldBuildPerJobContactSheet(
            new UiJob
            {
                Prompt = "split part",
                Split = new UiJobSplit("spgrp1", "ex-1", 1, 3, "Part 1", "gemini-4-neon", "reason"),
            },
            new[] { MakeResult(UiJobRunner.KeyGpt26Flare, 1) }));
        Assert.False(UiJobRunner.ShouldBuildPerJobContactSheet(
            new UiJob
            {
                Prompt = "rewrite slot",
                Rewrite = new UiJobRewrite("ex-2", "gemini-4-neon", "src", "", false, "rwgrp1", 1, 3),
            },
            new[] { MakeResult(UiJobRunner.KeyGpt26Flare, 1) }));
        Assert.False(UiJobRunner.ShouldBuildPerJobContactSheet(
            new UiJob
            {
                Prompt = "describe viz slot",
                DescribeViz = new UiJobDescribeViz("src1", 0, UiJobRunner.KeyDescribeOpenAiAstra, "OpenAI GPT-6.2 Astra", "", false, "dvgrp1", 1, 3),
            },
            new[] { MakeResult(UiJobRunner.KeyGpt26Flare, 1) }));

        // Grouped sub-jobs with 2+ output images (either 2 endpoints or n>=2) still build a card sheet.
        Assert.True(UiJobRunner.ShouldBuildPerJobContactSheet(
            new UiJob
            {
                Prompt = "describe viz multi-endpoint",
                DescribeViz = new UiJobDescribeViz("src1", 0, UiJobRunner.KeyDescribeOpenAiAstra, "OpenAI GPT-6.2 Astra", "", false, "dvgrp1", 1, 3),
            },
            new[] { MakeResult(UiJobRunner.KeyGpt26Flare, 1), MakeResult(UiJobRunner.KeyIdeogramV46, 1) }));
        Assert.True(UiJobRunner.ShouldBuildPerJobContactSheet(
            new UiJob
            {
                Prompt = "rewrite multi-variant",
                Rewrite = new UiJobRewrite("ex-2", "gemini-4-neon", "src", "", false, "rwgrp1", 1, 3),
            },
            new[] { MakeResult(UiJobRunner.KeyGpt26Flare, 2) }));
    }
}
