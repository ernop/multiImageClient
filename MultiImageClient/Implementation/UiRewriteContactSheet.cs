#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

using SkiaSharp;

namespace MultiImageClient
{
    public sealed record UiRewriteContactSheetCell(
        string JobId,
        string GeneratorKey,
        string EndpointLabel,
        bool Ok,
        string Error,
        int ElapsedMs,
        string RecordedSize,
        int ImageCount);

    public sealed record UiRewriteContactSheetWriter(
        int Order,
        string JobId,
        string Model,
        string ModelLabel,
        bool Edited,
        string RewrittenPrompt,
        IReadOnlyList<UiRewriteContactSheetCell> Cells);

    public sealed record UiRewriteContactSheetData(
        string GroupId,
        string SourcePrompt,
        string Instruction,
        int InputCount,
        string InputRoleText,
        IReadOnlyList<UiRewriteContactSheetWriter> Writers);

    // Builds one combined comparison PNG for a multi-model Stage-1 Rewrite group,
    // showing the complete chain: User prompt => Writer model => Image endpoint(s).
    // Uses the same bounded single-canvas two-pass renderer and PixelWorkGate as
    // UiSplitContactSheet so memory stays bounded on the shared host.
    public static class UiRewriteContactSheet
    {
        private const int Margin = 44;
        private const int Gap = 20;
        private const int SubGap = 8;
        private const int CardPad = 20;
        private const int MaxPixels = 32_000_000;
        private const int MaxSectionChars = 100_000;
        private const int MinCellEdge = 256;
        private const int InputMaxEdge = 260;

        private static readonly SKColor Ink = SKColors.Black;
        private static readonly SKColor Accent = SKColor.Parse("075787");
        private static readonly SKColor ErrorRed = SKColor.Parse("A22222");
        private static readonly SKColor BandFill = SKColor.Parse("E8EEFA");
        private static readonly SKColor SourceFill = SKColor.Parse("EEF5FB");
        private static readonly SKColor PanelFill = SKColor.Parse("F3F7FA");
        private static readonly SKColor ErrorFill = SKColor.Parse("FDECEA");
        private static readonly SKColor BorderColor = SKColor.Parse("B8C8D8");
        private static readonly SKColor DividerColor = SKColor.Parse("7A8FA6");

        public static UiRewriteContactSheetData Read(
            IReadOnlyList<UiJob> groupJobs,
            Func<UiJob, (List<string> Events, bool Done)> readEvents,
            Func<IReadOnlyList<string>, string> inputRoleTextBuilder)
        {
            if (groupJobs == null || groupJobs.Count < 2)
                throw new InvalidDataException("A rewrite comparison sheet requires at least two completed jobs.");

            var firstRewrite = groupJobs[0].Rewrite
                ?? throw new InvalidDataException("The first job has no rewrite metadata.");
            if (string.IsNullOrWhiteSpace(firstRewrite.GroupId))
                throw new InvalidDataException("The rewrite jobs do not belong to a rewrite comparison group.");

            var ordered = groupJobs
                .OrderBy(j => j.Rewrite?.GroupIndex ?? int.MaxValue)
                .ThenBy(j => j.CreatedAt)
                .ThenBy(j => j.Id, StringComparer.Ordinal)
                .ToList();

            var writers = new List<UiRewriteContactSheetWriter>(ordered.Count);
            var allImageKeys = new List<string>();
            for (var i = 0; i < ordered.Count; i++)
            {
                var job = ordered[i];
                var rewrite = job.Rewrite
                    ?? throw new InvalidDataException($"Job {job.Id} is missing rewrite metadata.");
                if (!string.Equals(rewrite.GroupId, firstRewrite.GroupId, StringComparison.Ordinal))
                    throw new InvalidDataException($"Job {job.Id} belongs to a different rewrite group.");
                if (!string.Equals(rewrite.SourcePrompt, firstRewrite.SourcePrompt, StringComparison.Ordinal))
                    throw new InvalidDataException($"Job {job.Id} has a different user prompt than the rest of the group.");

                var (events, done) = readEvents(job);
                if (!done)
                    throw new InvalidOperationException("Wait for every model in this rewrite group to finish before making its comparison sheet.");

                var imageKeys = job.GeneratorKeys
                    .Where(k => !UiJobRunner.IsAnalysisKey(k)
                        && !string.Equals(k, UiJobRunner.KeyGrokWebVideo, StringComparison.OrdinalIgnoreCase))
                    .Distinct(StringComparer.Ordinal)
                    .ToArray();
                if (imageKeys.Length == 0)
                    throw new InvalidDataException($"Job {job.Id} has no image endpoints.");

                foreach (var key in imageKeys)
                {
                    if (!allImageKeys.Contains(key, StringComparer.Ordinal))
                        allImageKeys.Add(key);
                }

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

                    var cells = new List<UiRewriteContactSheetCell>(imageKeys.Length);
                    foreach (var key in imageKeys)
                    {
                        var endpointLabel = GeneratorPresentation.UiDisplayName(key);
                        if (!resultsByGen.TryGetValue(key, out var result))
                        {
                            throw new InvalidDataException(
                                $"Job {job.Id} ({DirectedPromptRewrite.ModelLabel(rewrite.Model)}) is missing the recorded result for {endpointLabel}.");
                        }
                        var ok = result.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True;
                        var error = result.TryGetProperty("error", out var errEl) ? errEl.GetString() ?? "" : "";
                        var ms = result.TryGetProperty("ms", out var msEl) && msEl.TryGetInt32(out var parsedMs) ? parsedMs : 0;
                        var size = result.TryGetProperty("size", out var sizeEl) ? sizeEl.GetString() ?? "" : "";
                        if (!ok)
                        {
                            cells.Add(new UiRewriteContactSheetCell(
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
                        cells.Add(new UiRewriteContactSheetCell(
                            job.Id,
                            key,
                            endpointLabel,
                            Ok: true,
                            Error: "",
                            ElapsedMs: ms,
                            RecordedSize: size,
                            ImageCount: imageCount));
                    }

                    writers.Add(new UiRewriteContactSheetWriter(
                        Order: rewrite.GroupIndex > 0 ? rewrite.GroupIndex : i + 1,
                        JobId: job.Id,
                        Model: rewrite.Model,
                        ModelLabel: DirectedPromptRewrite.ModelLabel(rewrite.Model),
                        Edited: rewrite.Edited,
                        RewrittenPrompt: job.Prompt,
                        Cells: cells));
                }
                finally
                {
                    foreach (var d in docs) d.Dispose();
                }
            }

            var inputCount = ordered[0].InputImageCount;
            var inputRoleText = inputCount > 0 ? inputRoleTextBuilder(allImageKeys) : "";
            return new UiRewriteContactSheetData(
                GroupId: firstRewrite.GroupId,
                SourcePrompt: firstRewrite.SourcePrompt,
                Instruction: firstRewrite.Instruction,
                InputCount: inputCount,
                InputRoleText: inputRoleText,
                Writers: writers);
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
            UiRewriteContactSheetData data,
            IReadOnlyList<string> inputPaths,
            IReadOnlyDictionary<(string JobId, string GeneratorKey), IReadOnlyList<string>> cellImagePaths,
            bool includeText,
            string outputPath,
            CancellationToken cancellationToken = default)
            => PixelWorkGate.RunAsync(() => Task.Run(
                () => Render(data, inputPaths, cellImagePaths, includeText, outputPath, cancellationToken),
                cancellationToken));

        private static void Render(
            UiRewriteContactSheetData data,
            IReadOnlyList<string> inputPaths,
            IReadOnlyDictionary<(string JobId, string GeneratorKey), IReadOnlyList<string>> cellImagePaths,
            bool includeText,
            string outputPath,
            CancellationToken cancellationToken)
        {
            if (inputPaths.Count != data.InputCount)
                throw new InvalidDataException("The rewrite sheet inputs do not match the recorded input count.");

            var inputMetas = new List<ImageMeta>(inputPaths.Count);
            foreach (var path in inputPaths)
            {
                cancellationToken.ThrowIfCancellationRequested();
                inputMetas.Add(InspectImage(path));
            }

            var cellMetas = new Dictionary<(string JobId, string GeneratorKey), List<ImageMeta>>();
            var totalCells = 0;
            foreach (var writer in data.Writers)
            {
                foreach (var cell in writer.Cells)
                {
                    totalCells++;
                    if (!cell.Ok) continue;
                    cancellationToken.ThrowIfCancellationRequested();
                    if (!cellImagePaths.TryGetValue((cell.JobId, cell.GeneratorKey), out var paths)
                        || paths.Count != cell.ImageCount)
                    {
                        throw new InvalidDataException(
                            $"{writer.ModelLabel} ({cell.EndpointLabel}) is missing recorded image files.");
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
                var candidate = BuildLayoutPlan(data, inputMetas, cellMetas, includeText, cellEdge);
                if ((long)candidate.Width * candidate.Height <= MaxPixels)
                {
                    chosen = candidate;
                    break;
                }
                if (cellEdge <= MinCellEdge)
                {
                    throw new InvalidDataException(
                        "The rewrite comparison sheet exceeds 32 megapixels. Try the no-text sheet.");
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
            UiRewriteContactSheetData data,
            IReadOnlyList<ImageMeta> inputMetas,
            IReadOnlyDictionary<(string JobId, string GeneratorKey), List<ImageMeta>> cellMetas,
            bool includeText,
            int cellEdge)
        {
            var singleEndpointPerWriter = data.Writers.All(w => w.Cells.Count == 1);
            var columns = singleEndpointPerWriter
                ? Math.Min(4, data.Writers.Count)
                : Math.Min(4, data.Writers.Max(w => w.Cells.Count));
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
                    throw new InvalidDataException("A text section exceeds the rewrite contact sheet limit; no text was shortened.");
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
            var writerNames = string.Join(" · ", data.Writers.Select(w => w.ModelLabel));
            y = AddText($"Rewrite comparison · {data.Writers.Count} text models", titleFont, Ink, Margin, y, contentWidth) + 6;
            y = AddText($"Process: 1. User prompt => 2. Rewritten by ({writerNames}) => 3. Image endpoint", smallFont, Accent, Margin, y, contentWidth) + 14;

            // Step 1 box right at top in full-text mode (and when concise in no-text mode)
            if (includeText || data.SourcePrompt.Length <= 600)
            {
                var boxTop = y;
                var innerX = Margin + CardPad;
                var innerW = contentWidth - CardPad * 2;
                var curY = boxTop + CardPad;
                curY = AddText("1. USER PROMPT", headingFont, Accent, innerX, curY, innerW) + 6;
                curY = AddText(data.SourcePrompt, bodyFont, Ink, innerX, curY, innerW) + 6;
                if (!string.IsNullOrWhiteSpace(data.Instruction))
                {
                    curY = AddText($"Editing instruction: {data.Instruction}", smallFont, Ink, innerX, curY, innerW) + 4;
                }
                var boxH = curY + CardPad - boxTop;
                panels.Add(new PanelPlacement(SKRectI.Create(Margin, boxTop, contentWidth, boxH), SourceFill, Accent, 2f));
                y = boxTop + boxH + Gap;
            }

            if (inputMetas.Count > 0)
            {
                var stripTop = y;
                var innerX = Margin + CardPad;
                var innerW = contentWidth - CardPad * 2;
                var labelBottom = AddText(
                    inputMetas.Count == 1 ? "INPUT IMAGE" : $"INPUT IMAGES ({inputMetas.Count})",
                    headingFont,
                    Ink,
                    innerX,
                    stripTop + CardPad,
                    innerW) + 8;

                var thumbX = innerX;
                var thumbRowBottom = labelBottom;
                foreach (var meta in inputMetas)
                {
                    var scale = Math.Min((double)InputMaxEdge / meta.Width, (double)InputMaxEdge / meta.Height);
                    var tw = Math.Max(1, (int)Math.Round(meta.Width * scale));
                    var th = Math.Max(1, (int)Math.Round(meta.Height * scale));
                    images.Add(new ImagePlacement(meta.Path, SKRectI.Create(thumbX, labelBottom, tw, th), GoldFrame: true));
                    thumbX += tw + 16;
                    thumbRowBottom = Math.Max(thumbRowBottom, labelBottom + th);
                }

                var afterThumbs = thumbRowBottom + 10;
                if (!string.IsNullOrWhiteSpace(data.InputRoleText))
                {
                    afterThumbs = AddText(data.InputRoleText, smallFont, Ink, innerX, afterThumbs, innerW) + 4;
                }
                var stripH = afterThumbs + CardPad - stripTop;
                panels.Add(new PanelPlacement(SKRectI.Create(Margin, stripTop, contentWidth, stripH), PanelFill, BorderColor, 1.5f));
                y = stripTop + stripH + Gap;
            }

            if (singleEndpointPerWriter)
            {
                var flat = data.Writers.Select(w => (Writer: w, Cell: w.Cells[0])).ToList();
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
                foreach (var writer in data.Writers)
                {
                    var writerLabel = writer.Edited ? $"{writer.ModelLabel} (edited)" : writer.ModelLabel;
                    var endpointList = string.Join(", ", writer.Cells.Select(c => c.EndpointLabel));
                    var bandText = $"2. Rewritten by {writerLabel}  =>  3. {endpointList}";
                    var bandTextH = MeasureText(bandText, headingFont, contentWidth - 28);
                    var bandH = bandTextH + 18;
                    panels.Add(new PanelPlacement(SKRectI.Create(Margin, y, contentWidth, bandH), BandFill, BorderColor, 1.5f));
                    AddText(bandText, headingFont, Accent, Margin + 14, y + 9, contentWidth - 28);
                    y += bandH + 12;

                    var rowPairs = writer.Cells.Select(c => (Writer: writer, Cell: c)).ToList();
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
                y = AddText("REWRITTEN PROMPTS", sectionFont, Ink, Margin, y, contentWidth) + 12;

                foreach (var writer in data.Writers)
                {
                    var writerLabel = writer.Edited ? $"{writer.ModelLabel} (edited)" : writer.ModelLabel;
                    var endpointList = string.Join(", ", writer.Cells.Select(c => c.EndpointLabel));
                    var boxTop = y;
                    var innerX = Margin + CardPad;
                    var innerW = contentWidth - CardPad * 2;
                    var curY = boxTop + CardPad;
                    curY = AddText($"2. Rewritten by {writerLabel}  =>  3. {endpointList}", headingFont, Accent, innerX, curY, innerW) + 8;
                    curY = AddText(writer.RewrittenPrompt, bodyFont, Ink, innerX, curY, innerW);
                    var boxH = curY + CardPad - boxTop;
                    panels.Add(new PanelPlacement(SKRectI.Create(Margin, boxTop, contentWidth, boxH), PanelFill, BorderColor, 1.5f));
                    y = boxTop + boxH + 14;
                }
            }

            var totalHeight = checked(y + Margin - Gap);
            return new LayoutPlan(width, totalHeight, panels, lines, texts, images);
        }

        private static int LayoutCellRow(
            IReadOnlyList<(UiRewriteContactSheetWriter Writer, UiRewriteContactSheetCell Cell)> rowItems,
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
            // Header band above each cell clearly names Writer => Endpoint
            var headerTexts = new string[rowItems.Count];
            var headerHeights = new int[rowItems.Count];
            for (var c = 0; c < rowItems.Count; c++)
            {
                var (writer, cell) = rowItems[c];
                var writerLabel = writer.Edited ? $"{writer.ModelLabel} (edited)" : writer.ModelLabel;
                headerTexts[c] = $"{writerLabel}  =>  {cell.EndpointLabel}";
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
            UiRewriteContactSheetCell cell,
            IReadOnlyDictionary<(string JobId, string GeneratorKey), List<ImageMeta>> cellMetas)
        {
            var pieces = new List<string>();
            if (cell.Ok)
            {
                if (cellMetas.TryGetValue((cell.JobId, cell.GeneratorKey), out var metas) && metas.Count > 0)
                {
                    pieces.Add(metas.Count == 1
                        ? $"{metas[0].Width}×{metas[0].Height}"
                        : $"{metas.Count} imgs ({metas[0].Width}×{metas[0].Height})");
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
                throw new InvalidDataException("An image file needed for the rewrite comparison sheet is missing.");
            if (Path.GetExtension(path).Equals(".svg", StringComparison.OrdinalIgnoreCase))
            {
                var (w, h) = SvgRaster.IntrinsicSize(path);
                return new ImageMeta(path, w, h, IsSvg: true);
            }
            var info = Raster.Identify(path);
            if (info.Width <= 0 || info.Height <= 0)
                throw new InvalidDataException("A rewrite comparison sheet image has invalid dimensions.");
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
