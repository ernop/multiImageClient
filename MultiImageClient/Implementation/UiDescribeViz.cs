#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

using SkiaSharp;

namespace MultiImageClient
{
    public sealed record UiJobDescribeViz(
        string SourceJobId,
        int SourceInputIndex,
        string DescriberKey,
        string DescriberLabel,
        string Instruction,
        bool Edited,
        string GroupId = "",
        int GroupIndex = 0,
        int GroupCount = 0,
        string LayoutMode = "");

    public sealed record UiDescribeResultEntry(int InputIndex, string Text, string Comments);

    public sealed record UiDescribeResultItem(
        string Key,
        string Label,
        bool Ok,
        string Error,
        IReadOnlyList<UiDescribeResultEntry> Texts);

    public sealed record UiDescribeLayoutMapInfo(
        int InputIndex,
        bool Ok,
        string Error,
        string Summary,
        int SourceWidth,
        int SourceHeight,
        IReadOnlyList<UiLayoutMapRegion> Regions,
        string SketchLegend);

    public static class UiDescribeViz
    {
        public const int MaxGroupEntries = 16;

        public const string SceneVizInstruction =
            "Write a vivid, concrete image-generation prompt that recreates this scene faithfully. "
            + "Specify the main subjects, poses, expressions, clothing, setting, foreground, midground, "
            + "and background layout, artistic medium or photography style, camera angle, framing, "
            + "lighting, color palette, and any exact visible text. Avoid meta-phrases like 'this image shows'.";

        public const string ConciseVisualInstruction =
            "Describe the core visual scene in one tight paragraph covering the subjects, action, "
            + "setting, style, lighting, and exact visible text so an image generator can recreate it.";

        public static readonly IReadOnlyList<PromptInstructionPreset> BuiltinPresets = new[]
        {
            new PromptInstructionPreset("default", "Standard detailed description (default)", UiJobRunner.DefaultDescribeInstruction),
            new PromptInstructionPreset("scene-viz", "Visual scene prompt (for image generation)", SceneVizInstruction),
            new PromptInstructionPreset("concise-visual", "Concise visual summary", ConciseVisualInstruction),
        };

        public static bool IsValidGroupId(string groupId)
        {
            if (string.IsNullOrEmpty(groupId) || groupId.Length < 8 || groupId.Length > 32)
            {
                return false;
            }
            foreach (var ch in groupId)
            {
                var ok = (ch >= 'a' && ch <= 'z')
                    || (ch >= '0' && ch <= '9')
                    || ch == '-'
                    || ch == '_';
                if (!ok) return false;
            }
            return true;
        }

        public static string CleanDescriberLabel(string key, string recordedLabel)
        {
            var trimmed = (recordedLabel ?? "").Trim();
            if (string.Equals(key, UiJobRunner.KeyDescribeIdeogram, StringComparison.Ordinal))
            {
                trimmed = trimmed.Replace(" (fixed instruction; the prompt is not sent)", "", StringComparison.Ordinal).Trim();
            }
            return trimmed;
        }

        public const string LayoutModeGemini = "gemini-layout";
        public const string LayoutModeCustomSketch = "custom-sketch";

        public static string NormalizeAndValidateLayoutMode(string? layoutMode)
        {
            var trimmed = (layoutMode ?? "").Trim().ToLowerInvariant();
            if (trimmed.Length == 0 || trimmed == LayoutModeGemini || trimmed == LayoutModeCustomSketch)
            {
                return trimmed;
            }
            throw new InvalidDataException(
                $"Unknown describe layout mode '{layoutMode}'. Expected empty, '{LayoutModeGemini}', or '{LayoutModeCustomSketch}'.");
        }

        public static string LayoutSuffixText(string? layoutMode) => layoutMode switch
        {
            LayoutModeGemini => " (+ Gemini 3.8 layout map)",
            LayoutModeCustomSketch => " (+ custom sketch map)",
            _ => "",
        };

        public static UiJobDescribeViz ValidateJobDescribeViz(UiJobDescribeViz info)
        {
            var normalizedLayoutMode = NormalizeAndValidateLayoutMode(info.LayoutMode);
            if (string.IsNullOrWhiteSpace(info.SourceJobId)
                || info.SourceJobId.Length > 64
                || info.SourceInputIndex < 0
                || info.SourceInputIndex >= UiJobRunner.MaxInputImages
                || !UiJobRunner.IsDescribeKey(info.DescriberKey)
                || string.IsNullOrWhiteSpace(info.DescriberLabel)
                || info.DescriberLabel.Length > 160
                || info.Instruction == null
                || info.Instruction.Length > 100_000)
            {
                throw new InvalidDataException(
                    $"Describe visualization metadata is invalid for source job '{info.SourceJobId}' / '{info.DescriberKey}'.");
            }

            if (string.IsNullOrEmpty(info.GroupId))
            {
                if (info.GroupIndex != 0 || info.GroupCount != 0)
                {
                    throw new InvalidDataException(
                        "Describe comparison group index and count require a group id.");
                }
            }
            else
            {
                if (!IsValidGroupId(info.GroupId)
                    || info.GroupCount < 2
                    || info.GroupCount > MaxGroupEntries
                    || info.GroupIndex < 1
                    || info.GroupIndex > info.GroupCount)
                {
                    throw new InvalidDataException(
                        $"Describe comparison group metadata is invalid: group '{info.GroupId}', slot {info.GroupIndex} of {info.GroupCount}.");
                }
            }

            return info with { LayoutMode = normalizedLayoutMode };
        }

        public static IReadOnlyList<UiDescribeResultItem> ReadDescribeResults(UiJob job)
        {
            if (job == null) throw new ArgumentNullException(nameof(job));
            var describeKeys = job.GeneratorKeys
                .Where(UiJobRunner.IsDescribeKey)
                .Distinct(StringComparer.Ordinal)
                .ToList();
            if (describeKeys.Count == 0)
            {
                return Array.Empty<UiDescribeResultItem>();
            }

            var (events, done) = job.ReadFrom(0);
            var resultsByKey = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
            var docs = new List<JsonDocument>(events.Count);
            try
            {
                foreach (var line in events)
                {
                    var doc = JsonDocument.Parse(line);
                    docs.Add(doc);
                    var root = doc.RootElement;
                    if (root.TryGetProperty("type", out var typeEl)
                        && typeEl.GetString() == "gen-result"
                        && root.TryGetProperty("gen", out var genEl)
                        && genEl.GetString() is { Length: > 0 } genKey
                        && describeKeys.Contains(genKey, StringComparer.Ordinal))
                    {
                        resultsByKey[genKey] = root;
                    }
                }

                var items = new List<UiDescribeResultItem>(describeKeys.Count);
                foreach (var key in describeKeys)
                {
                    if (!resultsByKey.TryGetValue(key, out var evt))
                    {
                        items.Add(new UiDescribeResultItem(
                            key,
                            GeneratorPresentation.UiDisplayName(key),
                            Ok: false,
                            Error: done ? "No recorded description result." : "Waiting for description...",
                            Texts: Array.Empty<UiDescribeResultEntry>()));
                        continue;
                    }

                    var ok = evt.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True;
                    var rawLabel = evt.TryGetProperty("label", out var labelEl) ? labelEl.GetString() ?? "" : "";
                    var label = string.IsNullOrWhiteSpace(rawLabel)
                        ? GeneratorPresentation.UiDisplayName(key)
                        : CleanDescriberLabel(key, rawLabel);
                    var error = ok ? "" : (evt.TryGetProperty("error", out var errEl) ? errEl.GetString() ?? "" : "");
                    var texts = new List<UiDescribeResultEntry>();

                    if (ok && evt.TryGetProperty("texts", out var textsEl) && textsEl.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var entry in textsEl.EnumerateArray())
                        {
                            if (!entry.TryGetProperty("inputIndex", out var idxEl) || !idxEl.TryGetInt32(out var inputIdx))
                            {
                                continue;
                            }
                            if (inputIdx < 0) continue;
                            var text = entry.TryGetProperty("text", out var txtEl) ? txtEl.GetString() ?? "" : "";
                            if (string.IsNullOrWhiteSpace(text)) continue;
                            var comments = entry.TryGetProperty("comments", out var cEl) && cEl.ValueKind == JsonValueKind.String
                                ? (cEl.GetString() ?? "").Trim()
                                : "";
                            texts.Add(new UiDescribeResultEntry(inputIdx, text, comments));
                        }
                    }

                    if (ok && texts.Count == 0)
                    {
                        ok = false;
                        error = "Describe completed without returning text.";
                    }

                    items.Add(new UiDescribeResultItem(key, label, ok, error, texts));
                }
                return items;
            }
            finally
            {
                foreach (var doc in docs) doc.Dispose();
            }
        }

        public static UiDescribeLayoutMapInfo? ReadLayoutMap(UiJob job, int inputIndex)
        {
            if (job == null) throw new ArgumentNullException(nameof(job));
            if (!job.GeneratorKeys.Contains(UiJobRunner.KeyLayoutMap, StringComparer.Ordinal))
            {
                return null;
            }
            if (inputIndex < 0 || inputIndex >= job.InputImageCount)
            {
                return new UiDescribeLayoutMapInfo(
                    inputIndex,
                    Ok: false,
                    Error: $"Input image index {inputIndex} is outside this job.",
                    Summary: "",
                    SourceWidth: 0,
                    SourceHeight: 0,
                    Regions: Array.Empty<UiLayoutMapRegion>(),
                    SketchLegend: "");
            }

            var (events, done) = job.ReadFrom(0);
            JsonElement? matched = null;
            var docs = new List<JsonDocument>(events.Count);
            try
            {
                foreach (var line in events)
                {
                    var doc = JsonDocument.Parse(line);
                    docs.Add(doc);
                    var root = doc.RootElement;
                    if (root.TryGetProperty("type", out var typeEl)
                        && typeEl.GetString() == "gen-result"
                        && root.TryGetProperty("gen", out var genEl)
                        && string.Equals(genEl.GetString(), UiJobRunner.KeyLayoutMap, StringComparison.Ordinal))
                    {
                        matched = root;
                    }
                }

                if (matched == null)
                {
                    return new UiDescribeLayoutMapInfo(
                        inputIndex,
                        Ok: false,
                        Error: done ? "No recorded layout map result." : "Waiting for layout map...",
                        Summary: "",
                        SourceWidth: 0,
                        SourceHeight: 0,
                        Regions: Array.Empty<UiLayoutMapRegion>(),
                        SketchLegend: "");
                }

                var evt = matched.Value;
                var ok = evt.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True;
                if (!ok)
                {
                    var err = evt.TryGetProperty("error", out var errEl) ? errEl.GetString() ?? "" : "";
                    return new UiDescribeLayoutMapInfo(
                        inputIndex,
                        Ok: false,
                        Error: string.IsNullOrWhiteSpace(err) ? "Layout map failed." : err,
                        Summary: "",
                        SourceWidth: 0,
                        SourceHeight: 0,
                        Regions: Array.Empty<UiLayoutMapRegion>(),
                        SketchLegend: "");
                }

                if (!evt.TryGetProperty("layouts", out var layoutsEl) || layoutsEl.ValueKind != JsonValueKind.Array)
                {
                    return new UiDescribeLayoutMapInfo(
                        inputIndex,
                        Ok: false,
                        Error: "This layout map predates interactive sketch conversion.",
                        Summary: "",
                        SourceWidth: 0,
                        SourceHeight: 0,
                        Regions: Array.Empty<UiLayoutMapRegion>(),
                        SketchLegend: "");
                }

                foreach (var item in layoutsEl.EnumerateArray())
                {
                    if (!item.TryGetProperty("inputIndex", out var idxEl)
                        || !idxEl.TryGetInt32(out var idx)
                        || idx != inputIndex)
                    {
                        continue;
                    }
                    var summary = item.TryGetProperty("summary", out var sumEl) ? sumEl.GetString() ?? "" : "";
                    var srcW = item.TryGetProperty("sourceWidth", out var wEl) && wEl.TryGetInt32(out var parsedW) ? parsedW : 0;
                    var srcH = item.TryGetProperty("sourceHeight", out var hEl) && hEl.TryGetInt32(out var parsedH) ? parsedH : 0;
                    if (srcW <= 0 || srcH <= 0)
                    {
                        break;
                    }
                    if (!item.TryGetProperty("regions", out var regEl) || regEl.ValueKind != JsonValueKind.Array)
                    {
                        break;
                    }
                    var regions = new List<UiLayoutMapRegion>();
                    foreach (var reg in regEl.EnumerateArray())
                    {
                        var label = reg.TryGetProperty("label", out var lEl) ? lEl.GetString() ?? "" : "";
                        var ymin = reg.TryGetProperty("ymin", out var y0) && y0.TryGetInt32(out var vY0) ? vY0 : -1;
                        var xmin = reg.TryGetProperty("xmin", out var x0) && x0.TryGetInt32(out var vX0) ? vX0 : -1;
                        var ymax = reg.TryGetProperty("ymax", out var y1) && y1.TryGetInt32(out var vY1) ? vY1 : -1;
                        var xmax = reg.TryGetProperty("xmax", out var x1) && x1.TryGetInt32(out var vX1) ? vX1 : -1;
                        if (string.IsNullOrWhiteSpace(label)
                            || xmin < 0 || xmax > 1000 || xmin >= xmax
                            || ymin < 0 || ymax > 1000 || ymin >= ymax)
                        {
                            regions.Clear();
                            break;
                        }
                        regions.Add(new UiLayoutMapRegion(label.Trim(), ymin, xmin, ymax, xmax));
                    }
                    if (regions.Count == 0 || regions.Count > UiLayoutMapRenderer.MaxRegions)
                    {
                        break;
                    }
                    var legend = UiLayoutMapRenderer.BuildSketchLegendParagraph(regions, summary);
                    return new UiDescribeLayoutMapInfo(
                        inputIndex,
                        Ok: true,
                        Error: "",
                        Summary: summary.Trim(),
                        SourceWidth: srcW,
                        SourceHeight: srcH,
                        Regions: regions,
                        SketchLegend: legend);
                }

                return new UiDescribeLayoutMapInfo(
                    inputIndex,
                    Ok: false,
                    Error: $"Layout map metadata for input image {inputIndex} is missing or incomplete.",
                    Summary: "",
                    SourceWidth: 0,
                    SourceHeight: 0,
                    Regions: Array.Empty<UiLayoutMapRegion>(),
                    SketchLegend: "");
            }
            finally
            {
                foreach (var doc in docs) doc.Dispose();
            }
        }

        private static string StripSketchLegendSuffix(string prompt)
        {
            const string marker = "\n\nComposition sketch legend:";
            var idx = prompt.LastIndexOf(marker, StringComparison.Ordinal);
            if (idx >= 0)
            {
                return UiJobRunner.PromptFromFormField(prompt[..idx]);
            }
            if (prompt.StartsWith("Composition sketch legend:", StringComparison.Ordinal))
            {
                return "";
            }
            return prompt;
        }

        public static UiJobDescribeViz ResolveJobDescribeViz(
            UiJob sourceJob,
            string describerKey,
            int sourceInputIndex,
            string submittedPrompt,
            string groupId,
            int groupIndex,
            int groupCount,
            string layoutMode = "")
        {
            if (sourceJob == null) throw new ArgumentNullException(nameof(sourceJob));
            if (!UiJobRunner.IsDescribeKey(describerKey))
            {
                throw new InvalidDataException($"'{describerKey}' is not a describe endpoint.");
            }
            if (sourceInputIndex < 0 || sourceInputIndex >= sourceJob.InputImageCount)
            {
                throw new InvalidDataException(
                    $"Source job {sourceJob.Id} does not have input image index {sourceInputIndex}.");
            }

            var (events, _) = sourceJob.ReadFrom(0);
            JsonElement? matched = null;
            var docs = new List<JsonDocument>(events.Count);
            try
            {
                foreach (var line in events)
                {
                    var doc = JsonDocument.Parse(line);
                    docs.Add(doc);
                    var root = doc.RootElement;
                    if (root.TryGetProperty("type", out var typeEl)
                        && typeEl.GetString() == "gen-result"
                        && root.TryGetProperty("gen", out var genEl)
                        && string.Equals(genEl.GetString(), describerKey, StringComparison.Ordinal))
                    {
                        matched = root;
                    }
                }

                if (matched == null)
                {
                    throw new InvalidDataException(
                        $"Source job {sourceJob.Id} has no completed result for '{describerKey}'.");
                }
                var evt = matched.Value;
                if (!evt.TryGetProperty("ok", out var okEl) || okEl.ValueKind != JsonValueKind.True)
                {
                    throw new InvalidDataException(
                        $"Describe endpoint '{describerKey}' did not succeed on job {sourceJob.Id}.");
                }
                if (!evt.TryGetProperty("resultKind", out var kindEl)
                    || !string.Equals(kindEl.GetString(), "text", StringComparison.Ordinal))
                {
                    throw new InvalidDataException(
                        $"Result for '{describerKey}' on job {sourceJob.Id} is not a text description.");
                }
                var rawLabel = evt.TryGetProperty("label", out var labelEl) ? labelEl.GetString() ?? "" : "";
                var label = CleanDescriberLabel(describerKey, rawLabel);
                if (string.IsNullOrWhiteSpace(label))
                {
                    throw new InvalidDataException(
                        $"Describe result for '{describerKey}' on job {sourceJob.Id} is missing its model label.");
                }
                if (!evt.TryGetProperty("texts", out var textsEl) || textsEl.ValueKind != JsonValueKind.Array)
                {
                    throw new InvalidDataException(
                        $"Describe result for '{describerKey}' on job {sourceJob.Id} is missing description texts.");
                }

                string? recordedText = null;
                foreach (var entry in textsEl.EnumerateArray())
                {
                    if (entry.TryGetProperty("inputIndex", out var idxEl)
                        && idxEl.TryGetInt32(out var idx)
                        && idx == sourceInputIndex)
                    {
                        recordedText = entry.TryGetProperty("text", out var txtEl) ? txtEl.GetString() : null;
                        break;
                    }
                }
                var normalizedRecorded = UiJobRunner.PromptFromFormField(recordedText);
                if (normalizedRecorded.Length == 0)
                {
                    throw new InvalidDataException(
                        $"Describe result for '{describerKey}' input {sourceInputIndex} on job {sourceJob.Id} has no description text.");
                }

                var normalizedLayoutMode = NormalizeAndValidateLayoutMode(layoutMode);
                var comparePrompt = normalizedLayoutMode.Length > 0
                    ? StripSketchLegendSuffix(submittedPrompt)
                    : submittedPrompt;
                var edited = !string.Equals(comparePrompt, normalizedRecorded, StringComparison.Ordinal);
                var instruction = string.Equals(describerKey, UiJobRunner.KeyDescribeIdeogram, StringComparison.Ordinal)
                    ? ""
                    : sourceJob.Prompt;

                return ValidateJobDescribeViz(new UiJobDescribeViz(
                    sourceJob.Id,
                    sourceInputIndex,
                    describerKey,
                    label,
                    instruction,
                    edited,
                    groupId,
                    groupIndex,
                    groupCount,
                    normalizedLayoutMode));
            }
            finally
            {
                foreach (var doc in docs) doc.Dispose();
            }
        }

        public static object? ToMetadata(UiJobDescribeViz? info) => info == null ? null : new
        {
            sourceJobId = info.SourceJobId,
            sourceInputIndex = info.SourceInputIndex,
            describerKey = info.DescriberKey,
            describerLabel = info.DescriberLabel,
            instruction = info.Instruction,
            edited = info.Edited,
            groupId = info.GroupId,
            groupIndex = info.GroupIndex,
            groupCount = info.GroupCount,
            layoutMode = info.LayoutMode,
        };

        public static string FormatContactSheetPrompt(
            string renderedPrompt,
            UiJobDescribeViz info,
            IReadOnlyList<string> generatorKeys)
        {
            var describerWithEdit = info.Edited ? $"{info.DescriberLabel} (edited)" : info.DescriberLabel;
            var layoutSuffix = LayoutSuffixText(info.LayoutMode);
            var endpoints = generatorKeys.Count > 0
                ? string.Join(", ", generatorKeys.Select(GeneratorPresentation.UiDisplayName))
                : "image endpoints";
            var sb = new StringBuilder();
            sb.Append($"Process: Source image => Described by {describerWithEdit}{layoutSuffix} => Visualized by {endpoints}");
            if (!string.IsNullOrWhiteSpace(info.Instruction))
            {
                sb.Append("\n\nDescribe instruction:\n");
                sb.Append(info.Instruction);
            }
            else if (string.Equals(info.DescriberKey, UiJobRunner.KeyDescribeIdeogram, StringComparison.Ordinal))
            {
                sb.Append("\n\nDescribe instruction:\n(Fixed built-in Ideogram /describe instruction; user prompt is not sent)");
            }
            sb.Append($"\n\nDescription prompt ({describerWithEdit}):\n");
            sb.Append(renderedPrompt);
            return sb.ToString();
        }
    }

    public sealed record UiDescribeVizContactSheetCell(
        string JobId,
        string GeneratorKey,
        string EndpointLabel,
        bool Ok,
        string Error,
        int ElapsedMs,
        string RecordedSize,
        int ImageCount);

    public sealed record UiDescribeVizContactSheetEntry(
        int Order,
        string JobId,
        string DescriberKey,
        string DescriberLabel,
        bool Edited,
        string DescriptionPrompt,
        IReadOnlyList<UiDescribeVizContactSheetCell> Cells,
        string LayoutMode = "");

    public sealed record UiDescribeVizContactSheetData(
        string GroupId,
        string SourceJobId,
        int SourceInputIndex,
        string Instruction,
        bool HasFixedInstructionEndpoint,
        bool HasOnlyFixedInstructionEndpoint,
        IReadOnlyList<UiDescribeVizContactSheetEntry> Entries);

    // Builds one combined comparison PNG for a Describe -> Visualize comparison group,
    // showing the full chain: 1. Source image => 2. Described by <Describer> => 3. Visualized by <Endpoints>.
    // Uses the bounded two-pass renderer and PixelWorkGate so memory stays bounded on the shared host.
    public static class UiDescribeVizContactSheet
    {
        private const int Margin = 44;
        private const int Gap = 20;
        private const int SubGap = 8;
        private const int CardPad = 20;
        private const int MaxPixels = 32_000_000;
        private const int MaxSectionChars = 100_000;
        private const int MinCellEdge = 256;
        private const int SourceImageMaxEdge = 360;

        private static readonly SKColor Ink = SKColors.Black;
        private static readonly SKColor Accent = SKColor.Parse("075787");
        private static readonly SKColor ErrorRed = SKColor.Parse("A22222");
        private static readonly SKColor BandFill = SKColor.Parse("E8EEFA");
        private static readonly SKColor SourceFill = SKColor.Parse("EEF5FB");
        private static readonly SKColor PanelFill = SKColor.Parse("F3F7FA");
        private static readonly SKColor ErrorFill = SKColor.Parse("FDECEA");
        private static readonly SKColor BorderColor = SKColor.Parse("B8C8D8");
        private static readonly SKColor DividerColor = SKColor.Parse("7A8FA6");

        public static UiDescribeVizContactSheetData Read(
            IReadOnlyList<UiJob> groupJobs,
            UiJob sourceJob,
            Func<UiJob, (List<string> Events, bool Done)> readEvents)
        {
            if (groupJobs == null || groupJobs.Count < 2)
                throw new InvalidDataException("A describe visualization comparison sheet requires at least two completed jobs.");
            if (sourceJob == null)
                throw new ArgumentNullException(nameof(sourceJob));

            var firstInfo = groupJobs[0].DescribeViz
                ?? throw new InvalidDataException("The first job has no describe visualization metadata.");
            if (string.IsNullOrWhiteSpace(firstInfo.GroupId))
                throw new InvalidDataException("The visualization jobs do not belong to a comparison group.");
            if (!string.Equals(firstInfo.SourceJobId, sourceJob.Id, StringComparison.Ordinal))
                throw new InvalidDataException("The provided source describe job does not match this comparison group.");

            var ordered = groupJobs
                .OrderBy(j => j.DescribeViz?.GroupIndex ?? int.MaxValue)
                .ThenBy(j => j.CreatedAt)
                .ThenBy(j => j.Id, StringComparer.Ordinal)
                .ToList();

            var entries = new List<UiDescribeVizContactSheetEntry>(ordered.Count);
            string sharedInstruction = "";
            var hasFixedEndpoint = false;
            var allFixedEndpoint = true;

            for (var i = 0; i < ordered.Count; i++)
            {
                var job = ordered[i];
                var info = job.DescribeViz
                    ?? throw new InvalidDataException($"Job {job.Id} is missing describe visualization metadata.");
                if (!string.Equals(info.GroupId, firstInfo.GroupId, StringComparison.Ordinal))
                    throw new InvalidDataException($"Job {job.Id} belongs to a different describe visualization group.");
                if (!string.Equals(info.SourceJobId, firstInfo.SourceJobId, StringComparison.Ordinal)
                    || info.SourceInputIndex != firstInfo.SourceInputIndex)
                {
                    throw new InvalidDataException($"Job {job.Id} references a different source image than the rest of the group.");
                }

                if (string.Equals(info.DescriberKey, UiJobRunner.KeyDescribeIdeogram, StringComparison.Ordinal))
                {
                    hasFixedEndpoint = true;
                }
                else
                {
                    allFixedEndpoint = false;
                    if (string.IsNullOrEmpty(sharedInstruction))
                    {
                        sharedInstruction = info.Instruction;
                    }
                    else if (!string.Equals(sharedInstruction, info.Instruction, StringComparison.Ordinal))
                    {
                        throw new InvalidDataException($"Job {job.Id} has a different describe instruction than the rest of the group.");
                    }
                }

                var (events, done) = readEvents(job);
                if (!done)
                    throw new InvalidOperationException("Wait for every visualization job in this group to finish before making its comparison sheet.");

                var imageKeys = job.GeneratorKeys
                    .Where(k => !UiJobRunner.IsAnalysisKey(k)
                        && !string.Equals(k, UiJobRunner.KeyGrokWebVideo, StringComparison.OrdinalIgnoreCase))
                    .Distinct(StringComparer.Ordinal)
                    .ToArray();
                if (imageKeys.Length == 0)
                    throw new InvalidDataException($"Job {job.Id} has no image endpoints.");

                var resultsByGen = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
                var docs = new List<JsonDocument>();
                try
                {
                    foreach (var line in events)
                    {
                        var doc = JsonDocument.Parse(line);
                        docs.Add(doc);
                        var root = doc.RootElement;
                        var type = root.TryGetProperty("type", out var t) ? t.GetString() : null;
                        if (type == "gen-result"
                            && root.TryGetProperty("gen", out var genEl)
                            && genEl.GetString() is { Length: > 0 } genKey)
                        {
                            resultsByGen[genKey] = root;
                        }
                    }

                    var cells = new List<UiDescribeVizContactSheetCell>(imageKeys.Length);
                    foreach (var key in imageKeys)
                    {
                        var endpointLabel = GeneratorPresentation.UiDisplayName(key);
                        if (!resultsByGen.TryGetValue(key, out var result))
                        {
                            throw new InvalidDataException(
                                $"Job {job.Id} ({info.DescriberLabel}) is missing the recorded result for {endpointLabel}.");
                        }
                        var ok = result.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True;
                        var error = result.TryGetProperty("error", out var errEl) ? errEl.GetString() ?? "" : "";
                        var ms = result.TryGetProperty("ms", out var msEl) && msEl.TryGetInt32(out var parsedMs) ? parsedMs : 0;
                        var size = result.TryGetProperty("size", out var sizeEl) ? sizeEl.GetString() ?? "" : "";
                        if (!ok)
                        {
                            cells.Add(new UiDescribeVizContactSheetCell(
                                job.Id,
                                key,
                                endpointLabel,
                                Ok: false,
                                Error: string.IsNullOrWhiteSpace(error) ? "Generation failed." : error,
                                ElapsedMs: ms,
                                RecordedSize: size,
                                ImageCount: 0));
                            continue;
                        }
                        var imageCount = 0;
                        if (result.TryGetProperty("images", out var imagesEl) && imagesEl.ValueKind == JsonValueKind.Array)
                        {
                            foreach (var item in imagesEl.EnumerateArray())
                            {
                                if (item.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(item.GetString()))
                                    imageCount++;
                            }
                        }
                        if (imageCount == 0)
                        {
                            throw new InvalidDataException(
                                $"Job {job.Id} ({endpointLabel}) succeeded without any recorded image URL.");
                        }
                        cells.Add(new UiDescribeVizContactSheetCell(
                            job.Id,
                            key,
                            endpointLabel,
                            Ok: true,
                            Error: "",
                            ElapsedMs: ms,
                            RecordedSize: size,
                            ImageCount: imageCount));
                    }

                    entries.Add(new UiDescribeVizContactSheetEntry(
                        Order: info.GroupIndex > 0 ? info.GroupIndex : i + 1,
                        JobId: job.Id,
                        DescriberKey: info.DescriberKey,
                        DescriberLabel: info.DescriberLabel,
                        Edited: info.Edited,
                        DescriptionPrompt: job.Prompt,
                        Cells: cells,
                        LayoutMode: info.LayoutMode));
                }
                finally
                {
                    foreach (var d in docs) d.Dispose();
                }
            }

            if (string.IsNullOrWhiteSpace(sharedInstruction) && !allFixedEndpoint)
            {
                sharedInstruction = sourceJob.Prompt;
            }

            return new UiDescribeVizContactSheetData(
                GroupId: firstInfo.GroupId,
                SourceJobId: firstInfo.SourceJobId,
                SourceInputIndex: firstInfo.SourceInputIndex,
                Instruction: sharedInstruction,
                HasFixedInstructionEndpoint: hasFixedEndpoint,
                HasOnlyFixedInstructionEndpoint: allFixedEndpoint,
                Entries: entries);
        }

        private sealed record ImageMeta(string Path, int Width, int Height, bool IsSvg);
        private sealed record PanelPlacement(SKRectI Bounds, SKColor Fill, SKColor? Border, float BorderWidth);
        private sealed record LinePlacement(SKPoint Start, SKPoint End, SKColor Color, float Thickness);
        private sealed record TextPlacement(string Text, SheetFont Font, SKColor Color, SKRectI Bounds, HorizontalAlignment Align, SKRectI? Clip = null);
        private sealed record ImagePlacement(string Path, SKRectI Bounds, bool GoldFrame);
        private sealed record LayoutPlan(
            int Width,
            int Height,
            List<PanelPlacement> Panels,
            List<LinePlacement> Lines,
            List<TextPlacement> Texts,
            List<ImagePlacement> Images);

        public static Task RenderAsync(
            UiDescribeVizContactSheetData data,
            string sourceImagePath,
            IReadOnlyDictionary<(string JobId, string GeneratorKey), IReadOnlyList<string>> cellImagePaths,
            bool includeText,
            string outputPath,
            CancellationToken cancellationToken = default)
            => PixelWorkGate.RunAsync(() => Task.Run(
                () => Render(data, sourceImagePath, cellImagePaths, includeText, outputPath, cancellationToken),
                cancellationToken));

        private static void Render(
            UiDescribeVizContactSheetData data,
            string sourceImagePath,
            IReadOnlyDictionary<(string JobId, string GeneratorKey), IReadOnlyList<string>> cellImagePaths,
            bool includeText,
            string outputPath,
            CancellationToken cancellationToken)
        {
            var sourceMeta = InspectImage(sourceImagePath);

            var cellMetas = new Dictionary<(string JobId, string GeneratorKey), List<ImageMeta>>();
            var totalCells = 0;
            foreach (var entry in data.Entries)
            {
                foreach (var cell in entry.Cells)
                {
                    totalCells++;
                    if (!cell.Ok) continue;
                    cancellationToken.ThrowIfCancellationRequested();
                    if (!cellImagePaths.TryGetValue((cell.JobId, cell.GeneratorKey), out var paths)
                        || paths.Count != cell.ImageCount)
                    {
                        throw new InvalidDataException(
                            $"{entry.DescriberLabel} ({cell.EndpointLabel}) is missing recorded image files.");
                    }
                    var list = new List<ImageMeta>(paths.Count);
                    foreach (var p in paths) list.Add(InspectImage(p));
                    cellMetas[(cell.JobId, cell.GeneratorKey)] = list;
                }
            }

            var cellEdge = totalCells <= 4 ? 1024
                : totalCells <= 9 ? 896
                : totalCells <= 16 ? 768
                : 512;

            LayoutPlan? chosen = null;
            while (true)
            {
                cancellationToken.ThrowIfCancellationRequested();
                var candidate = BuildLayoutPlan(data, sourceMeta, cellMetas, includeText, cellEdge);
                if ((long)candidate.Width * candidate.Height <= MaxPixels)
                {
                    chosen = candidate;
                    break;
                }
                if (cellEdge <= MinCellEdge)
                {
                    throw new InvalidDataException(
                        "The describe visualization comparison sheet exceeds 32 megapixels. Try the no-text sheet.");
                }
                var ratio = Math.Sqrt((double)MaxPixels / ((long)candidate.Width * candidate.Height));
                var nextEdge = Math.Min(cellEdge - 64, (int)Math.Floor(cellEdge * Math.Min(0.85, ratio)));
                cellEdge = Math.Max(MinCellEdge, nextEdge);
            }

            using var sheet = Raster.Create(chosen.Width, chosen.Height, SKColors.White);
            using (var canvas = new SKCanvas(sheet))
            {
                foreach (var panel in chosen.Panels)
                {
                    var rect = new SKRect(panel.Bounds.Left, panel.Bounds.Top, panel.Bounds.Right, panel.Bounds.Bottom);
                    canvas.FillRect(rect, panel.Fill);
                    if (panel.Border.HasValue)
                    {
                        var inset = panel.BorderWidth / 2f;
                        canvas.StrokeRect(
                            SKRect.Create(
                                rect.Left + inset,
                                rect.Top + inset,
                                Math.Max(1f, rect.Width - panel.BorderWidth),
                                Math.Max(1f, rect.Height - panel.BorderWidth)),
                            panel.Border.Value,
                            panel.BorderWidth);
                    }
                }

                foreach (var line in chosen.Lines)
                {
                    using var paint = new SKPaint
                    {
                        Color = line.Color,
                        StrokeWidth = line.Thickness,
                        IsAntialias = false,
                        Style = SKPaintStyle.Stroke,
                    };
                    canvas.DrawLine(line.Start, line.End, paint);
                }

                foreach (var text in chosen.Texts)
                {
                    var options = TextOptions(text.Font, text.Bounds.Width, text.Align);
                    options.Origin = text.Align == HorizontalAlignment.Center
                        ? new SKPoint(text.Bounds.Left + text.Bounds.Width / 2f, text.Bounds.Top)
                        : new SKPoint(text.Bounds.Left, text.Bounds.Top);
                    if (text.Clip.HasValue)
                    {
                        var c = text.Clip.Value;
                        canvas.Save();
                        canvas.ClipRect(new SKRect(c.Left, c.Top, c.Right, c.Bottom));
                        canvas.DrawTextStandard(options, text.Text, text.Color);
                        canvas.Restore();
                    }
                    else
                    {
                        canvas.DrawTextStandard(options, text.Text, text.Color);
                    }
                }

                foreach (var img in chosen.Images)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    using var decoded = DecodeForTarget(img.Path, img.Bounds.Width, img.Bounds.Height);
                    using var resized = Raster.Resize(decoded, img.Bounds.Width, img.Bounds.Height);
                    canvas.DrawBitmapAt(resized, img.Bounds.Left, img.Bounds.Top);
                    if (img.GoldFrame)
                    {
                        const float borderWidth = 6f;
                        const float inset = borderWidth / 2f;
                        canvas.StrokeRect(
                            SKRect.Create(
                                img.Bounds.Left + inset,
                                img.Bounds.Top + inset,
                                Math.Max(1f, img.Bounds.Width - borderWidth),
                                Math.Max(1f, img.Bounds.Height - borderWidth)),
                            UIConstants.Gold,
                            borderWidth);
                    }
                }
            }

            cancellationToken.ThrowIfCancellationRequested();
            Raster.SavePng(sheet, outputPath);
        }

        private static LayoutPlan BuildLayoutPlan(
            UiDescribeVizContactSheetData data,
            ImageMeta sourceMeta,
            IReadOnlyDictionary<(string JobId, string GeneratorKey), List<ImageMeta>> cellMetas,
            bool includeText,
            int cellEdge)
        {
            var singleEndpointPerEntry = data.Entries.All(e => e.Cells.Count == 1);
            var columns = singleEndpointPerEntry
                ? Math.Min(4, data.Entries.Count)
                : Math.Min(4, data.Entries.Max(e => e.Cells.Count));
            columns = Math.Max(1, columns);

            var contentWidth = Math.Max(1200, columns * cellEdge + (columns - 1) * Gap);
            var cellWidth = (contentWidth - (columns - 1) * Gap) / columns;
            var width = contentWidth + Margin * 2;

            var titleFont = FontUtils.CreateFont(36, FontStyle.Bold);
            var sectionFont = FontUtils.CreateFont(28, FontStyle.Bold);
            var headingFont = FontUtils.CreateFont(24, FontStyle.Bold);
            var captionFont = FontUtils.CreateFont(19, FontStyle.Bold);
            var bodyFont = FontUtils.CreateFont(22, FontStyle.Regular);
            var smallFont = FontUtils.CreateFont(18, FontStyle.Regular);

            var panels = new List<PanelPlacement>();
            var lines = new List<LinePlacement>();
            var texts = new List<TextPlacement>();
            var images = new List<ImagePlacement>();

            int MeasureText(string text, SheetFont font, int wrap)
            {
                if (text.Length == 0) return 0;
                if (text.Length > MaxSectionChars)
                    throw new InvalidDataException("A text section exceeds the describe visualization contact sheet limit; no text was shortened.");
                var opts = TextOptions(font, wrap);
                var bounds = TextLayout.Measure(text, opts);
                return checked((int)Math.Ceiling(bounds.Height + font.Size * 0.45f + 6));
            }

            int AddText(string text, SheetFont font, SKColor color, int x, int y, int wrap, HorizontalAlignment align = HorizontalAlignment.Left)
            {
                if (text.Length == 0) return y;
                var h = MeasureText(text, font, wrap);
                texts.Add(new TextPlacement(text, font, color, SKRectI.Create(x, y, wrap, h), align));
                return checked(y + h);
            }

            var y = Margin;
            var describerNames = string.Join(" · ", data.Entries.Select(e => e.DescriberLabel));
            var visualizerNames = string.Join(", ", data.Entries
                .SelectMany(e => e.Cells)
                .Select(c => c.EndpointLabel)
                .Distinct(StringComparer.Ordinal));
            y = AddText($"Describe \u2192 Visualize · {data.Entries.Count} describe endpoints", titleFont, Ink, Margin, y, contentWidth) + 6;
            y = AddText(
                $"Process: 1. Source image => 2. Described by ({describerNames}) => 3. Visualized by {visualizerNames}",
                smallFont,
                Accent,
                Margin,
                y,
                contentWidth) + 14;

            // Step 1 box: Source image beside describe instruction
            {
                var boxTop = y;
                var innerX = Margin + CardPad;
                var innerW = contentWidth - CardPad * 2;
                var scale = Math.Min((double)SourceImageMaxEdge / sourceMeta.Width, (double)SourceImageMaxEdge / sourceMeta.Height);
                var imgW = Math.Max(1, (int)Math.Round(sourceMeta.Width * scale));
                var imgH = Math.Max(1, (int)Math.Round(sourceMeta.Height * scale));

                var headBottom = AddText("1. SOURCE IMAGE", headingFont, Accent, innerX, boxTop + CardPad, innerW) + 8;
                images.Add(new ImagePlacement(sourceMeta.Path, SKRectI.Create(innerX, headBottom, imgW, imgH), GoldFrame: true));

                var textX = innerX + imgW + 24;
                var textW = Math.Max(260, innerW - imgW - 24);
                var textY = headBottom;
                if (data.HasOnlyFixedInstructionEndpoint)
                {
                    textY = AddText("Describe instruction", captionFont, Accent, textX, textY, textW) + 4;
                    textY = AddText(
                        "Ideogram /describe uses a fixed built-in instruction; user prompt text is not sent.",
                        smallFont,
                        Ink,
                        textX,
                        textY,
                        textW) + 4;
                }
                else if (!string.IsNullOrWhiteSpace(data.Instruction))
                {
                    textY = AddText("Describe instruction", captionFont, Accent, textX, textY, textW) + 4;
                    textY = AddText(data.Instruction, bodyFont, Ink, textX, textY, textW) + 6;
                    if (data.HasFixedInstructionEndpoint)
                    {
                        textY = AddText(
                            "Note: Ideogram /describe ignores this instruction and uses its fixed built-in captioner.",
                            smallFont,
                            Accent,
                            textX,
                            textY,
                            textW) + 4;
                    }
                }
                var boxH = Math.Max(headBottom + imgH, textY) + CardPad - boxTop;
                panels.Add(new PanelPlacement(SKRectI.Create(Margin, boxTop, contentWidth, boxH), SourceFill, Accent, 2f));
                y = boxTop + boxH + Gap;
            }

            if (singleEndpointPerEntry)
            {
                var flat = data.Entries.Select(e => (Entry: e, Cell: e.Cells[0])).ToList();
                for (var offset = 0; offset < flat.Count; offset += columns)
                {
                    var slice = flat.Skip(offset).Take(columns).ToList();
                    y = LayoutCellRow(
                        slice,
                        cellMetas,
                        cellWidth,
                        cellEdge,
                        Margin,
                        y,
                        captionFont,
                        smallFont,
                        panels,
                        texts,
                        images,
                        MeasureText,
                        AddText) + Gap;
                }
            }
            else
            {
                foreach (var entry in data.Entries)
                {
                    var describerLabel = (entry.Edited ? $"{entry.DescriberLabel} (edited)" : entry.DescriberLabel)
                        + UiDescribeViz.LayoutSuffixText(entry.LayoutMode);
                    var endpointList = string.Join(", ", entry.Cells.Select(c => c.EndpointLabel));
                    var bandText = $"2. Described by {describerLabel}  =>  3. Visualized by {endpointList}";
                    var bandTextH = MeasureText(bandText, headingFont, contentWidth - 28);
                    var bandH = bandTextH + 18;
                    panels.Add(new PanelPlacement(SKRectI.Create(Margin, y, contentWidth, bandH), BandFill, BorderColor, 1.5f));
                    AddText(bandText, headingFont, Accent, Margin + 14, y + 9, contentWidth - 28);
                    y += bandH + 12;

                    var rowPairs = entry.Cells.Select(c => (Entry: entry, Cell: c)).ToList();
                    for (var offset = 0; offset < rowPairs.Count; offset += columns)
                    {
                        var slice = rowPairs.Skip(offset).Take(columns).ToList();
                        y = LayoutCellRow(
                            slice,
                            cellMetas,
                            cellWidth,
                            cellEdge,
                            Margin,
                            y,
                            captionFont,
                            smallFont,
                            panels,
                            texts,
                            images,
                            MeasureText,
                            AddText) + Gap;
                    }
                }
            }

            if (includeText)
            {
                lines.Add(new LinePlacement(new SKPoint(Margin, y), new SKPoint(Margin + contentWidth, y), DividerColor, 2f));
                y += 18;
                y = AddText("DESCRIPTIONS SENT TO VISUALIZER", sectionFont, Ink, Margin, y, contentWidth) + 12;

                foreach (var entry in data.Entries)
                {
                    var describerLabel = (entry.Edited ? $"{entry.DescriberLabel} (edited)" : entry.DescriberLabel)
                        + UiDescribeViz.LayoutSuffixText(entry.LayoutMode);
                    var endpointList = string.Join(", ", entry.Cells.Select(c => c.EndpointLabel));
                    var boxTop = y;
                    var innerX = Margin + CardPad;
                    var innerW = contentWidth - CardPad * 2;
                    var curY = boxTop + CardPad;
                    curY = AddText($"2. Described by {describerLabel}  =>  3. Visualized by {endpointList}", headingFont, Accent, innerX, curY, innerW) + 6;
                    if (string.Equals(entry.DescriberKey, UiJobRunner.KeyDescribeIdeogram, StringComparison.Ordinal))
                    {
                        curY = AddText("Fixed built-in captioner (describe instruction not sent)", smallFont, Accent, innerX, curY, innerW) + 6;
                    }
                    curY = AddText(entry.DescriptionPrompt, bodyFont, Ink, innerX, curY, innerW);
                    var boxH = curY + CardPad - boxTop;
                    panels.Add(new PanelPlacement(SKRectI.Create(Margin, boxTop, contentWidth, boxH), PanelFill, BorderColor, 1.5f));
                    y = boxTop + boxH + 14;
                }
            }

            var totalHeight = checked(y + Margin - Gap);
            return new LayoutPlan(width, totalHeight, panels, lines, texts, images);
        }

        private static int LayoutCellRow(
            IReadOnlyList<(UiDescribeVizContactSheetEntry Entry, UiDescribeVizContactSheetCell Cell)> rowItems,
            IReadOnlyDictionary<(string JobId, string GeneratorKey), List<ImageMeta>> cellMetas,
            int cellWidth,
            int cellMaxHeight,
            int leftMargin,
            int rowTop,
            SheetFont captionFont,
            SheetFont smallFont,
            List<PanelPlacement> panels,
            List<TextPlacement> texts,
            List<ImagePlacement> images,
            Func<string, SheetFont, int, int> measureText,
            Func<string, SheetFont, SKColor, int, int, int, HorizontalAlignment, int> addText)
        {
            var headerTexts = new string[rowItems.Count];
            var headerHeights = new int[rowItems.Count];
            for (var c = 0; c < rowItems.Count; c++)
            {
                var (entry, cell) = rowItems[c];
                var describerLabel = (entry.Edited ? $"{entry.DescriberLabel} (edited)" : entry.DescriberLabel)
                    + UiDescribeViz.LayoutSuffixText(entry.LayoutMode);
                headerTexts[c] = $"{describerLabel}  =>  {cell.EndpointLabel}";
                headerHeights[c] = measureText(headerTexts[c], captionFont, Math.Max(1, cellWidth - 16));
            }
            var bandH = headerHeights.Max() + 14;
            var imageTop = rowTop + bandH + 8;

            var cellImageHeights = new int[rowItems.Count];
            var cellLayouts = new List<List<(ImageMeta Meta, int RelX, int RelY, int W, int H)>>(rowItems.Count);
            for (var c = 0; c < rowItems.Count; c++)
            {
                var cell = rowItems[c].Cell;
                if (!cell.Ok)
                {
                    cellLayouts.Add(new List<(ImageMeta, int, int, int, int)>());
                    cellImageHeights[c] = Math.Min(cellWidth, Math.Max(220, cellMaxHeight / 2));
                    continue;
                }
                var metas = cellMetas[(cell.JobId, cell.GeneratorKey)];
                if (metas.Count == 1)
                {
                    var m = metas[0];
                    var scale = Math.Min((double)cellWidth / m.Width, (double)cellMaxHeight / m.Height);
                    var w = Math.Max(1, (int)Math.Round(m.Width * scale));
                    var h = Math.Max(1, (int)Math.Round(m.Height * scale));
                    var relX = (cellWidth - w) / 2;
                    cellLayouts.Add(new List<(ImageMeta, int, int, int, int)> { (m, relX, 0, w, h) });
                    cellImageHeights[c] = h;
                }
                else
                {
                    var subCols = metas.Count <= 2 ? metas.Count : 2;
                    var subRows = (int)Math.Ceiling(metas.Count / (double)subCols);
                    var subBoxW = Math.Max(1, (cellWidth - (subCols - 1) * SubGap) / subCols);
                    var subBoxMaxH = Math.Max(1, (cellMaxHeight - (subRows - 1) * SubGap) / subRows);
                    var placed = new List<(ImageMeta, int, int, int, int)>(metas.Count);
                    var subY = 0;
                    for (var sr = 0; sr < subRows; sr++)
                    {
                        var rowSlice = metas.Skip(sr * subCols).Take(subCols).ToList();
                        var rowSized = new List<(ImageMeta Meta, int W, int H)>(rowSlice.Count);
                        foreach (var m in rowSlice)
                        {
                            var scale = Math.Min((double)subBoxW / m.Width, (double)subBoxMaxH / m.Height);
                            var w = Math.Max(1, (int)Math.Round(m.Width * scale));
                            var h = Math.Max(1, (int)Math.Round(m.Height * scale));
                            rowSized.Add((m, w, h));
                        }
                        var subRowH = rowSized.Max(x => x.H);
                        for (var sc = 0; sc < rowSized.Count; sc++)
                        {
                            var (m, w, h) = rowSized[sc];
                            var relX = sc * (subBoxW + SubGap) + (subBoxW - w) / 2;
                            var relY = subY + (subRowH - h) / 2;
                            placed.Add((m, relX, relY, w, h));
                        }
                        subY += subRowH + SubGap;
                    }
                    cellLayouts.Add(placed);
                    cellImageHeights[c] = Math.Max(1, subY - SubGap);
                }
            }

            var rowImageH = cellImageHeights.Max();
            var captions = new string[rowItems.Count];
            var captionHeights = new int[rowItems.Count];
            for (var c = 0; c < rowItems.Count; c++)
            {
                captions[c] = BuildCellCaption(rowItems[c].Cell, cellMetas);
                captionHeights[c] = measureText(captions[c], smallFont, Math.Max(1, cellWidth - 12));
            }
            var rowCaptionH = captionHeights.Max() + 10;

            for (var c = 0; c < rowItems.Count; c++)
            {
                var cell = rowItems[c].Cell;
                var colX = leftMargin + c * (cellWidth + Gap);
                panels.Add(new PanelPlacement(SKRectI.Create(colX, rowTop, cellWidth, bandH), BandFill, BorderColor, 1.5f));
                addText(headerTexts[c], captionFont, Accent, colX + 8, rowTop + 7, Math.Max(1, cellWidth - 16), HorizontalAlignment.Center);

                if (!cell.Ok)
                {
                    var errRect = SKRectI.Create(colX, imageTop, cellWidth, rowImageH);
                    panels.Add(new PanelPlacement(errRect, ErrorFill, ErrorRed, 2f));
                    var errPad = 14;
                    var clip = SKRectI.Create(colX + 4, imageTop + 4, Math.Max(1, cellWidth - 8), Math.Max(1, rowImageH - 8));
                    var headH = measureText("FAILED", captionFont, Math.Max(1, cellWidth - errPad * 2));
                    texts.Add(new TextPlacement("FAILED", captionFont, ErrorRed, SKRectI.Create(colX + errPad, imageTop + errPad, Math.Max(1, cellWidth - errPad * 2), headH), HorizontalAlignment.Center, clip));
                    var errY = imageTop + errPad + headH + 8;
                    var errorText = cell.Error.Length > 600 ? cell.Error[..600] + "…" : cell.Error;
                    var errH = measureText(errorText, smallFont, Math.Max(1, cellWidth - errPad * 2));
                    texts.Add(new TextPlacement(errorText, smallFont, Ink, SKRectI.Create(colX + errPad, errY, Math.Max(1, cellWidth - errPad * 2), errH), HorizontalAlignment.Left, clip));
                }
                else
                {
                    var verticalOffset = (rowImageH - cellImageHeights[c]) / 2;
                    foreach (var (meta, relX, relY, w, h) in cellLayouts[c])
                    {
                        images.Add(new ImagePlacement(
                            meta.Path,
                            SKRectI.Create(colX + relX, imageTop + verticalOffset + relY, w, h),
                            GoldFrame: false));
                    }
                }

                addText(
                    captions[c],
                    smallFont,
                    cell.Ok ? Ink : ErrorRed,
                    colX + 6,
                    imageTop + rowImageH + 6,
                    Math.Max(1, cellWidth - 12),
                    HorizontalAlignment.Center);
            }

            return checked(imageTop + rowImageH + rowCaptionH);
        }

        private static string BuildCellCaption(
            UiDescribeVizContactSheetCell cell,
            IReadOnlyDictionary<(string JobId, string GeneratorKey), List<ImageMeta>> cellMetas)
        {
            var pieces = new List<string>();
            if (cell.Ok)
            {
                if (cellMetas.TryGetValue((cell.JobId, cell.GeneratorKey), out var metas) && metas.Count > 0)
                {
                    pieces.Add(metas.Count == 1
                        ? $"{metas[0].Width}\u00d7{metas[0].Height}"
                        : $"{metas.Count} imgs ({metas[0].Width}\u00d7{metas[0].Height})");
                }
                else if (!string.IsNullOrWhiteSpace(cell.RecordedSize))
                {
                    pieces.Add(cell.RecordedSize);
                }
            }
            else
            {
                pieces.Add("failed");
            }

            if (cell.ElapsedMs > 0)
            {
                var secs = Math.Max(1, (int)Math.Round(cell.ElapsedMs / 1000.0));
                pieces.Add(secs >= 60 ? $"{secs / 60}m {secs % 60}s" : $"{secs}s");
            }
            return string.Join(" · ", pieces);
        }

        private static ImageMeta InspectImage(string path)
        {
            if (string.IsNullOrWhiteSpace(path) || !File.Exists(path))
                throw new InvalidDataException("An image file needed for the describe visualization comparison sheet is missing.");
            if (Path.GetExtension(path).Equals(".svg", StringComparison.OrdinalIgnoreCase))
            {
                var (w, h) = SvgRaster.IntrinsicSize(path);
                return new ImageMeta(path, w, h, IsSvg: true);
            }
            var info = Raster.Identify(path);
            if (info.Width <= 0 || info.Height <= 0)
                throw new InvalidDataException("A describe visualization comparison sheet image has invalid dimensions.");
            return new ImageMeta(path, info.Width, info.Height, IsSvg: false);
        }

        private static SKBitmap DecodeForTarget(string path, int targetWidth, int targetHeight)
        {
            if (Path.GetExtension(path).Equals(".svg", StringComparison.OrdinalIgnoreCase))
            {
                return SvgRaster.Rasterize(path);
            }
            return Raster.DecodeForBox(path, targetWidth, targetHeight);
        }

        private static TextBlockOptions TextOptions(SheetFont font, int width, HorizontalAlignment align = HorizontalAlignment.Left) => new(font)
        {
            Dpi = 72,
            WrappingLength = Math.Max(1, width),
            LineSpacing = 1.25f,
            HorizontalAlignment = align,
            VerticalAlignment = VerticalAlignment.Top,
        };
    }
}
