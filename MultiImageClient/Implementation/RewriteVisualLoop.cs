#nullable enable
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace MultiImageClient
{
    public sealed record RewriteVisualRequest(
        string? Model,
        string? Prompt,
        string? Instruction,
        string? User,
        int? MaxRounds,
        string? DraftGenerator,
        string? Shape,
        IReadOnlyList<string>? ReviewerModels,
        string? NaiveViewerPrompt = null);

    public sealed record RewriteVisualNaiveReading(
        string ReviewerKey,
        string ReviewerLabel,
        string ReviewerModel,
        string Takeaway,
        double CostUsd);

    public sealed record RewriteVisualRound(
        int Round,
        string PromptBefore,
        string PromptAfter,
        string DraftJobId,
        string DraftGenerator,
        string DraftGeneratorLabel,
        string DraftImageUrl,
        string DraftThumbUrl,
        string DraftSize,
        int? DraftWidth,
        int? DraftHeight,
        double DraftCostUsd,
        IReadOnlyList<RewriteVisualNaiveReading> NaiveReadings,
        string Comparison,
        string Landed,
        string Gaps,
        bool Converged,
        double DesignerCostUsd);

    public sealed record RewriteVisualComparisonDecision(
        string Comparison,
        string Landed,
        string Gaps,
        bool Converged,
        string NextPrompt);

    public sealed record RewriteVisualInputImage(
        string Path,
        UiGoalLoopImageInfo Info,
        byte[] RawBytes,
        int Width,
        int Height);

    public sealed record RewriteVisualDraftResult(
        string JobId,
        string ImageUrl,
        string ThumbUrl,
        string Size,
        int? Width,
        int? Height,
        double CostUsd,
        UiGoalLoopImageInfo ImageInfo,
        byte[] RawBytes);

    public sealed record RewriteVisualValidatedPlan(
        ManagerDefinition Designer,
        string SourcePrompt,
        string Instruction,
        int MaxRounds,
        string DraftGenerator,
        string Shape,
        IReadOnlyList<ManagerDefinition> Reviewers,
        string NaiveViewerPrompt,
        IReadOnlyList<RewriteVisualInputImage>? InputImages = null);

    public sealed class RewriteVisualSessionState
    {
        private readonly object _gate = new();
        private readonly List<RewriteVisualRound> _rounds = new();

        public RewriteVisualSessionState(
            string exchangeId,
            string identityKey,
            RewriteVisualValidatedPlan plan,
            long createdAtUnixMs)
        {
            ExchangeId = exchangeId;
            IdentityKey = identityKey;
            ModelKey = plan.Designer.Key;
            Model = plan.Designer.Model;
            ModelLabel = plan.Designer.Label;
            SourcePrompt = plan.SourcePrompt;
            Instruction = plan.Instruction;
            MaxRounds = plan.MaxRounds;
            DraftGenerator = plan.DraftGenerator;
            DraftGeneratorLabel = GeneratorPresentation.UiDisplayName(plan.DraftGenerator);
            Shape = plan.Shape;
            ReviewerKeys = plan.Reviewers.Select(r => r.Key).ToArray();
            ReviewerLabels = plan.Reviewers.Select(r => r.Label).ToArray();
            NaiveViewerPrompt = plan.NaiveViewerPrompt;
            InputCount = plan.InputImages?.Count ?? 0;
            CreatedAtUnixMs = createdAtUnixMs;
            Status = "pending";
            Stage = "starting";
            StageDetail = "Starting visual rewrite test...";
        }

        public string ExchangeId { get; }
        public string IdentityKey { get; }
        public string ModelKey { get; }
        public string Model { get; }
        public string ModelLabel { get; }
        public string SourcePrompt { get; }
        public string Instruction { get; }
        public int MaxRounds { get; }
        public string DraftGenerator { get; }
        public string DraftGeneratorLabel { get; }
        public string Shape { get; }
        public string[] ReviewerKeys { get; }
        public string[] ReviewerLabels { get; }
        public string NaiveViewerPrompt { get; }
        public int InputCount { get; }
        public long CreatedAtUnixMs { get; }

        public string Status { get; private set; }
        public string Stage { get; private set; }
        public string StageDetail { get; private set; }
        public int CurrentRound { get; private set; }
        public string InitialPrompt { get; private set; } = "";
        public string ResultPrompt { get; private set; } = "";
        public bool Converged { get; private set; }
        public double TotalCostUsd { get; private set; }
        public string Error { get; private set; } = "";
        public bool Cancelled { get; private set; }
        public long? CompletedAtUnixMs { get; private set; }

        public void SetStage(string stage, string detail, int? round = null)
        {
            lock (_gate)
            {
                Stage = stage;
                StageDetail = detail;
                if (round.HasValue) CurrentRound = round.Value;
            }
        }

        public void SetInitialPrompt(string prompt, double costUsd)
        {
            lock (_gate)
            {
                InitialPrompt = prompt;
                ResultPrompt = prompt;
                if (double.IsFinite(costUsd) && costUsd > 0)
                    TotalCostUsd = Math.Round(TotalCostUsd + costUsd, 6);
            }
        }

        public void AddRound(RewriteVisualRound round)
        {
            lock (_gate)
            {
                _rounds.Add(round);
                CurrentRound = round.Round;
                ResultPrompt = string.IsNullOrWhiteSpace(round.PromptAfter) ? round.PromptBefore : round.PromptAfter;
                Converged = round.Converged;
                var roundCost = round.DraftCostUsd
                    + round.DesignerCostUsd
                    + round.NaiveReadings.Sum(r => r.CostUsd);
                if (double.IsFinite(roundCost) && roundCost > 0)
                    TotalCostUsd = Math.Round(TotalCostUsd + roundCost, 6);
            }
        }

        public void MarkSucceeded(string finalPrompt, bool converged)
        {
            lock (_gate)
            {
                Status = "succeeded";
                Stage = "done";
                Converged = converged;
                ResultPrompt = finalPrompt;
                StageDetail = converged
                    ? $"Converged after {_rounds.Count} round{(_rounds.Count == 1 ? "" : "s")}."
                    : $"Completed {_rounds.Count} test round{(_rounds.Count == 1 ? "" : "s")}.";
                CompletedAtUnixMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            }
        }

        public void MarkFailed(string error, bool cancelled)
        {
            lock (_gate)
            {
                Status = "failed";
                Stage = cancelled ? "cancelled" : "failed";
                Cancelled = cancelled;
                Error = error;
                StageDetail = error;
                CompletedAtUnixMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            }
        }

        public object ToStatusJson(string errorHint = "", string errorHintUrl = "")
        {
            lock (_gate)
            {
                return new
                {
                    exchangeId = ExchangeId,
                    status = Status,
                    purpose = RewriteVisualLoop.Purpose,
                    stage = Stage,
                    stageDetail = StageDetail,
                    currentRound = CurrentRound,
                    maxRounds = MaxRounds,
                    modelKey = ModelKey,
                    model = Model,
                    modelLabel = ModelLabel,
                    sourcePrompt = SourcePrompt,
                    instruction = Instruction,
                    initialPrompt = InitialPrompt,
                    resultPrompt = ResultPrompt,
                    replacement = ResultPrompt,
                    draftGenerator = DraftGenerator,
                    draftGeneratorLabel = DraftGeneratorLabel,
                    shape = Shape,
                    reviewerKeys = ReviewerKeys,
                    reviewerLabels = ReviewerLabels,
                    naiveViewerPrompt = NaiveViewerPrompt,
                    inputCount = InputCount,
                    converged = Converged,
                    totalCostUsd = Math.Round(TotalCostUsd, 4),
                    rounds = _rounds.Select(r => new
                    {
                        round = r.Round,
                        promptBefore = r.PromptBefore,
                        promptAfter = r.PromptAfter,
                        draftJobId = r.DraftJobId,
                        draftGenerator = r.DraftGenerator,
                        draftGeneratorLabel = r.DraftGeneratorLabel,
                        draftImageUrl = r.DraftImageUrl,
                        draftThumbUrl = r.DraftThumbUrl,
                        draftSize = r.DraftSize,
                        draftWidth = r.DraftWidth,
                        draftHeight = r.DraftHeight,
                        draftCostUsd = Math.Round(r.DraftCostUsd, 4),
                        naiveReadings = r.NaiveReadings.Select(nr => new
                        {
                            reviewerKey = nr.ReviewerKey,
                            reviewerLabel = nr.ReviewerLabel,
                            reviewerModel = nr.ReviewerModel,
                            takeaway = nr.Takeaway,
                            costUsd = Math.Round(nr.CostUsd, 4),
                        }).ToArray(),
                        comparison = r.Comparison,
                        landed = r.Landed,
                        gaps = r.Gaps,
                        converged = r.Converged,
                        designerCostUsd = Math.Round(r.DesignerCostUsd, 4),
                    }).ToArray(),
                    error = Error,
                    cancelled = Cancelled,
                    errorHint,
                    errorHintUrl,
                    createdAtUnixMs = CreatedAtUnixMs,
                    completedAtUnixMs = CompletedAtUnixMs,
                };
            }
        }
    }

    public static class RewriteVisualLoop
    {
        public const string Purpose = "rewrite-visual";
        public const int DefaultRounds = 2;
        public const string DefaultDraftGenerator = UiJobRunner.KeyGpt26Sunburst;
        public const string DefaultDraftDetail = "standard";
        public const string DefaultDraftQuality = "low";

        public const string DefaultNaiveViewerPrompt =
            "Look closely at this image. In plain, concrete terms, what do you see happening here, and what do you take away from it?";

        private const string NaiveViewerSystemPrompt =
            "Respond plainly and concretely in natural prose based only on what is directly visible in the image.";

        private const string DesignerCompareSystemPrompt =
            "You design visual image-generation prompts and refine them using honest feedback from naive first-time viewers. "
            + "Return ONLY one valid JSON object with no text outside JSON.";

        public static (bool Ok, RewriteVisualValidatedPlan? Plan, string ErrorCode, string Error) ValidateRequest(
            RewriteVisualRequest req,
            Settings settings,
            UiJobRunner? runner,
            IReadOnlyList<RewriteVisualInputImage>? inputImages = null)
        {
            var prompt = UiJobRunner.PromptFromFormField(req.Prompt);
            if (prompt.Length == 0)
                return (false, null, "empty_prompt", "Write an initial prompt or goal first.");

            var modelInput = (req.Model ?? "").Trim();
            if (modelInput.Length == 0) modelInput = DirectedPromptRewrite.AdviceModel;
            var designer = DirectedPromptRewrite.ResolveModel(modelInput);
            if (designer == null)
                return (false, null, "unknown_model", $"Unknown rewrite designer model '{modelInput}'.");
            var designerProb = ManagerCatalog.DescribeAvailabilityProblem(designer, settings);
            if (designerProb != null)
                return (false, null, "unavailable_model", $"Designer model {designer.Label} is unavailable: {designerProb}");

            var rounds = req.MaxRounds ?? DefaultRounds;
            if (rounds < 1)
                return (false, null, "invalid_rounds", "Rounds must be at least 1.");

            var draftGen = (req.DraftGenerator ?? "").Trim();
            if (draftGen.Length == 0) draftGen = DefaultDraftGenerator;
            if (UiJobRunner.IsAnalysisKey(draftGen) || !UiJobRunner.IsImageGeneratorKey(draftGen))
                return (false, null, "invalid_draft_generator", $"'{draftGen}' is not a supported image generator for drafts.");
            if (runner != null && !runner.IsAvailable(draftGen))
                return (false, null, "unavailable_draft_generator", $"{draftGen} is unavailable: {runner.DescribeAvailabilityProblem(draftGen)}");

            var inputs = inputImages ?? Array.Empty<RewriteVisualInputImage>();
            if (inputs.Count > 0)
            {
                var draftTarget = UiTargetCatalog.Find(draftGen);
                if (draftTarget == null || !draftTarget.ImageCapable || draftTarget.MaxInputImages <= 0)
                {
                    return (false, null, "draft_generator_text_only",
                        $"Draft maker {GeneratorPresentation.UiDisplayName(draftGen)} is text-only and cannot edit the {inputs.Count} attached input image(s). Choose an image-capable draft maker (such as GPT Image 2.6 Sunburst).");
                }
                if (inputs.Count > draftTarget.MaxInputImages)
                {
                    return (false, null, "too_many_input_images",
                        $"Draft maker {draftTarget.DisplayName} accepts at most {draftTarget.MaxInputImages} input image(s), but {inputs.Count} were attached.");
                }
            }

            var shape = (req.Shape ?? "auto").Trim().ToLowerInvariant();
            if (shape.Length == 0) shape = "auto";
            if (!UiShapeMapping.IsKnownShape(shape))
                return (false, null, "unknown_shape", $"Unknown shape '{shape}'.");

            if (req.ReviewerModels == null || req.ReviewerModels.Count == 0)
                return (false, null, "missing_reviewers", "Choose at least one naive image reviewer model.");
            var reviewers = new List<ManagerDefinition>();
            var seen = new HashSet<string>(StringComparer.Ordinal);
            foreach (var rawKey in req.ReviewerModels)
            {
                var def = ManagerCatalog.FindByKeyOrModel(rawKey);
                if (def == null)
                    return (false, null, "unknown_reviewer_model", $"Unknown reviewer model '{rawKey}'.");
                if (!seen.Add(def.Key))
                    return (false, null, "duplicate_reviewer_model", $"Duplicate reviewer model '{def.Label}'.");
                var prob = ManagerCatalog.DescribeAvailabilityProblem(def, settings);
                if (prob != null)
                    return (false, null, "unavailable_reviewer_model", $"Reviewer model {def.Label} is unavailable: {prob}");
                reviewers.Add(def);
            }

            var naivePrompt = string.IsNullOrWhiteSpace(req.NaiveViewerPrompt)
                ? DefaultNaiveViewerPrompt
                : req.NaiveViewerPrompt.Trim();
            var instruction = (req.Instruction ?? "").Trim();

            return (true, new RewriteVisualValidatedPlan(
                Designer: designer,
                SourcePrompt: prompt,
                Instruction: instruction,
                MaxRounds: rounds,
                DraftGenerator: draftGen,
                Shape: shape,
                Reviewers: reviewers,
                NaiveViewerPrompt: naivePrompt,
                InputImages: inputs), "", "");
        }

        public static string BuildInitialDesignPrompt(string sourcePrompt, string instruction, int inputImageCount = 0)
        {
            var effectiveInstruction = string.IsNullOrWhiteSpace(instruction)
                ? DirectedPromptRewrite.Instruction
                : instruction.Trim();
            if (inputImageCount > 0)
            {
                var imgNote = inputImageCount == 1
                    ? "The user attached 1 original source input image to this request (included visually above). Inspect the actual image carefully and write the prompt so an image-editing model accurately transforms/references what is really in it rather than inventing a different background or text."
                    : $"The user attached {inputImageCount} original source input images to this request (included visually above in order). Inspect the actual images carefully and write the prompt so an image-editing model accurately uses what is really in them.";
                effectiveInstruction = effectiveInstruction + "\n\n" + imgNote;
            }
            return ClaudeService.BuildPromptAdviceWirePrompt(effectiveInstruction, sourcePrompt);
        }

        public static string BuildDesignerComparePrompt(
            string sourcePrompt,
            string instruction,
            string currentPrompt,
            int round,
            int maxRounds,
            IReadOnlyList<RewriteVisualNaiveReading> readings,
            int inputImageCount = 0)
        {
            var sb = new StringBuilder();
            sb.AppendLine($"Visual test round {round} of {maxRounds}.");
            if (inputImageCount > 0)
            {
                sb.AppendLine(inputImageCount == 1
                    ? "Attached images: image #1 is the user's ORIGINAL source input image; image #2 (final image) is the low-resolution edited draft generated from the current prompt."
                    : $"Attached images: images #1 through #{inputImageCount} are the user's ORIGINAL source input images; the final image (#{inputImageCount + 1}) is the low-resolution edited draft generated from the current prompt.");
                sb.AppendLine("Below is the user's goal, the exact image prompt used to generate this draft, and verbatim takeaways from naive viewers who saw ONLY the generated draft image (not the original input, no prompt, no goal, and no hint that it was a test).");
            }
            else
            {
                sb.AppendLine("Below is the user's goal, the exact image prompt used to generate the attached low-resolution draft, and verbatim takeaways from naive viewers who saw ONLY the draft image (with zero prompt, zero goal, and no hint that it was a test).");
            }
            sb.AppendLine("Do NOT blame, scold, or argue with the naive viewers — they are an honest mirror of what actually comes across visually.");
            sb.AppendLine("Compare what they actually took away against the user's goal. Decide honestly whether the visual already meets the goal cleanly (converged=true) or needs prompt revisions so a fresh viewer gets it cleanly (converged=false).");
            sb.AppendLine();
            sb.AppendLine("USER GOAL / INITIAL PROMPT:");
            sb.AppendLine(sourcePrompt);
            if (!string.IsNullOrWhiteSpace(instruction))
            {
                sb.AppendLine();
                sb.AppendLine("USER EDITING INSTRUCTION:");
                sb.AppendLine(instruction.Trim());
            }
            sb.AppendLine();
            sb.AppendLine("CURRENT IMAGE PROMPT RENDERED FOR THIS DRAFT:");
            sb.AppendLine(currentPrompt);
            sb.AppendLine();
            sb.AppendLine($"NAIVE VIEWER TAKEAWAYS ({readings.Count}):");
            for (var i = 0; i < readings.Count; i++)
            {
                var r = readings[i];
                sb.AppendLine($"=== VIEWER #{i + 1} ({r.ReviewerLabel}) ===");
                sb.AppendLine(r.Takeaway);
                sb.AppendLine();
            }
            sb.AppendLine("Respond with ONLY one JSON object (no markdown outside JSON) with exact keys:");
            sb.AppendLine("{");
            sb.AppendLine("  \"comparison\": \"<concise comparison of what the naive viewer(s) took away vs the user's goal>\",");
            sb.AppendLine("  \"landed\": \"<specific elements from the goal that the viewer(s) clearly got right>\",");
            sb.AppendLine("  \"gaps\": \"<specific elements that were missed, ambiguous, or misread — or 'None' if converged>\",");
            sb.AppendLine("  \"converged\": true or false,");
            sb.AppendLine("  \"next_prompt\": \"<if converged is false, the complete revised image generation prompt ready to render next; if converged is true, either the exact current prompt or minor polish>\"");
            sb.AppendLine("}");
            return sb.ToString();
        }

        public static RewriteVisualComparisonDecision ParseComparisonJson(string? rawText, string designerLabel)
        {
            var clean = StripMarkdownFences((rawText ?? "").Trim());
            JsonDocument doc;
            try
            {
                doc = JsonDocument.Parse(clean);
            }
            catch (JsonException ex)
            {
                throw new InvalidDataException($"Designer {designerLabel} returned invalid JSON: {ex.Message}");
            }
            using (doc)
            {
                if (doc.RootElement.ValueKind != JsonValueKind.Object)
                    throw new InvalidDataException($"Designer {designerLabel} must return a JSON object.");
                var root = doc.RootElement;
                var comparison = RequireStringField(root, "comparison", designerLabel);
                var landed = OptionalStringField(root, "landed");
                var gaps = OptionalStringField(root, "gaps");
                if (!root.TryGetProperty("converged", out var convEl)
                    || (convEl.ValueKind != JsonValueKind.True && convEl.ValueKind != JsonValueKind.False))
                {
                    throw new InvalidDataException($"Designer {designerLabel} response is missing boolean 'converged'.");
                }
                var converged = convEl.GetBoolean();
                var nextPrompt = OptionalStringField(root, "next_prompt");
                if (!converged && string.IsNullOrWhiteSpace(nextPrompt))
                {
                    throw new InvalidDataException($"Designer {designerLabel} set converged=false but returned empty 'next_prompt'.");
                }
                return new RewriteVisualComparisonDecision(comparison, landed, gaps, converged, nextPrompt);
            }
        }

        public static async Task<(string FinalPrompt, bool Converged, IReadOnlyList<RewriteVisualRound> Rounds)> ExecuteAsync(
            RewriteVisualValidatedPlan plan,
            Settings settings,
            RewriteVisualSessionState? sessionState,
            Func<string, int, CancellationToken, Task<RewriteVisualDraftResult>> draftRenderer,
            Func<ManagerDefinition, bool, IManagerChatClient>? clientFactory = null,
            CancellationToken ct = default)
        {
            var buildClient = clientFactory ?? ((def, expectJson) => ManagerCatalog.Build(def, settings, expectJson: expectJson));
            var inputImages = plan.InputImages ?? Array.Empty<RewriteVisualInputImage>();

            sessionState?.SetStage("designing", $"{plan.Designer.Label} drafting initial prompt...", 0);
            var initClient = buildClient(plan.Designer, false);
            var initAttachedImages = inputImages.Count > 0
                ? BuildConformedImages(
                    plan.Designer,
                    inputImages.Select((img, idx) => (img.Info, img.RawBytes, $"input #{idx + 1} for {plan.Designer.Label}")).ToArray())
                : Array.Empty<ManagerChatImage>();
            var initReply = await initClient.CompleteAsync(
                ClaudeService.PromptAdviceSystemPrompt,
                new[]
                {
                    new ManagerChatMessage
                    {
                        Role = "user",
                        Text = BuildInitialDesignPrompt(plan.SourcePrompt, plan.Instruction, inputImages.Count),
                        Images = initAttachedImages,
                    },
                },
                ct);
            if (!string.IsNullOrWhiteSpace(initReply.ProviderStop))
                throw new InvalidOperationException($"Designer {plan.Designer.Label} stopped early ({initReply.ProviderStop}).");
            var currentPrompt = (initReply.Text ?? "").Trim();
            if (currentPrompt.Length == 0)
                throw new InvalidDataException($"Designer {plan.Designer.Label} returned an empty initial prompt.");
            var initCost = (double)(ManagerCatalog.EstimateCostUsd(plan.Designer, initReply.InputTokens, initReply.OutputTokens, DateTimeOffset.UtcNow) ?? 0m);
            sessionState?.SetInitialPrompt(currentPrompt, initCost);

            var rounds = new List<RewriteVisualRound>();
            var converged = false;

            for (var round = 1; round <= plan.MaxRounds; round++)
            {
                ct.ThrowIfCancellationRequested();
                var promptBefore = currentPrompt;
                sessionState?.SetStage(
                    "drafting",
                    $"Round {round}/{plan.MaxRounds}: rendering low-res draft with {GeneratorPresentation.UiDisplayName(plan.DraftGenerator)}...",
                    round);

                var draft = await draftRenderer(promptBefore, round, ct);
                ct.ThrowIfCancellationRequested();

                sessionState?.SetStage(
                    "reviewing",
                    $"Round {round}/{plan.MaxRounds}: asking {plan.Reviewers.Count} naive viewer{(plan.Reviewers.Count == 1 ? "" : "s")}...",
                    round);

                var readingTasks = plan.Reviewers.Select(async def =>
                {
                    var viewerClient = buildClient(def, false);
                    var chatImages = BuildSingleConformedImage(def, draft.ImageInfo, draft.RawBytes, $"round {round} naive viewer {def.Label}");
                    // Zero leakage: send ONLY the neutral viewer prompt + draft image (no original input, no goal, no prompt, no test framing).
                    var reply = await viewerClient.CompleteAsync(
                        NaiveViewerSystemPrompt,
                        new[] { new ManagerChatMessage { Role = "user", Text = plan.NaiveViewerPrompt, Images = chatImages } },
                        ct);
                    if (!string.IsNullOrWhiteSpace(reply.ProviderStop))
                        throw new InvalidOperationException($"Naive viewer {def.Label} stopped early ({reply.ProviderStop}).");
                    var takeaway = (reply.Text ?? "").Trim();
                    if (takeaway.Length == 0)
                        throw new InvalidDataException($"Naive viewer {def.Label} returned an empty response.");
                    var cost = (double)(ManagerCatalog.EstimateCostUsd(def, reply.InputTokens, reply.OutputTokens, DateTimeOffset.UtcNow) ?? 0m);
                    return new RewriteVisualNaiveReading(def.Key, def.Label, def.Model, takeaway, Math.Round(cost, 6));
                }).ToArray();

                var readings = await Task.WhenAll(readingTasks);
                ct.ThrowIfCancellationRequested();

                sessionState?.SetStage(
                    "comparing",
                    $"Round {round}/{plan.MaxRounds}: {plan.Designer.Label} comparing naive takeaways against your goal...",
                    round);

                var compareClient = buildClient(plan.Designer, true);
                var compareImageSpecs = new List<(UiGoalLoopImageInfo Info, byte[] RawBytes, string Label)>(inputImages.Count + 1);
                for (var i = 0; i < inputImages.Count; i++)
                {
                    compareImageSpecs.Add((inputImages[i].Info, inputImages[i].RawBytes, $"round {round} original input #{i + 1} for {plan.Designer.Label}"));
                }
                compareImageSpecs.Add((draft.ImageInfo, draft.RawBytes, $"round {round} draft for {plan.Designer.Label}"));
                var compareImages = BuildConformedImages(plan.Designer, compareImageSpecs);
                var comparePrompt = BuildDesignerComparePrompt(plan.SourcePrompt, plan.Instruction, promptBefore, round, plan.MaxRounds, readings, inputImages.Count);
                var compareReply = await compareClient.CompleteAsync(
                    DesignerCompareSystemPrompt,
                    new[] { new ManagerChatMessage { Role = "user", Text = comparePrompt, Images = compareImages } },
                    ct);
                if (!string.IsNullOrWhiteSpace(compareReply.ProviderStop))
                    throw new InvalidOperationException($"Designer {plan.Designer.Label} stopped early during comparison ({compareReply.ProviderStop}).");

                var decision = ParseComparisonJson(compareReply.Text, plan.Designer.Label);
                var designerCost = (double)(ManagerCatalog.EstimateCostUsd(plan.Designer, compareReply.InputTokens, compareReply.OutputTokens, DateTimeOffset.UtcNow) ?? 0m);
                var promptAfter = string.IsNullOrWhiteSpace(decision.NextPrompt) ? promptBefore : decision.NextPrompt.Trim();

                var roundRecord = new RewriteVisualRound(
                    Round: round,
                    PromptBefore: promptBefore,
                    PromptAfter: promptAfter,
                    DraftJobId: draft.JobId,
                    DraftGenerator: plan.DraftGenerator,
                    DraftGeneratorLabel: GeneratorPresentation.UiDisplayName(plan.DraftGenerator),
                    DraftImageUrl: draft.ImageUrl,
                    DraftThumbUrl: draft.ThumbUrl,
                    DraftSize: draft.Size,
                    DraftWidth: draft.Width,
                    DraftHeight: draft.Height,
                    DraftCostUsd: Math.Round(draft.CostUsd, 6),
                    NaiveReadings: readings,
                    Comparison: decision.Comparison,
                    Landed: decision.Landed,
                    Gaps: decision.Gaps,
                    Converged: decision.Converged,
                    DesignerCostUsd: Math.Round(designerCost, 6));

                rounds.Add(roundRecord);
                sessionState?.AddRound(roundRecord);
                currentPrompt = promptAfter;
                converged = decision.Converged;
                if (converged) break;
            }

            sessionState?.MarkSucceeded(currentPrompt, converged);
            return (currentPrompt, converged, rounds);
        }

        private static IReadOnlyList<ManagerChatImage> BuildSingleConformedImage(
            ManagerDefinition definition,
            UiGoalLoopImageInfo info,
            byte[] rawBytes,
            string label)
            => BuildConformedImages(definition, new[] { (info, rawBytes, label) });

        private static IReadOnlyList<ManagerChatImage> BuildConformedImages(
            ManagerDefinition definition,
            IReadOnlyList<(UiGoalLoopImageInfo Info, byte[] RawBytes, string Label)> specs)
        {
            var pressure = UiGoalLoopImageTransport.RequestBudgetPressure(
                definition.ImageLimits,
                specs.Select(s => s.Info.RawBytes).ToArray());
            var count = specs.Count;
            var list = new List<ManagerChatImage>(count);
            foreach (var spec in specs)
            {
                var captured = spec;
                list.Add(new ManagerChatImage
                {
                    Load = _ =>
                    {
                        var transportPlan = UiGoalLoopImageTransport.Make(definition.ImageLimits, captured.Info, count, pressure);
                        var payload = UiGoalLoopImageTransport.Apply(transportPlan, definition.ImageLimits, captured.Info, captured.RawBytes, captured.Label);
                        return Task.FromResult(payload);
                    },
                });
            }
            return list;
        }

        private static string StripMarkdownFences(string text)
        {
            if (!text.StartsWith("```", StringComparison.Ordinal)) return text;
            var firstNl = text.IndexOf('\n');
            if (firstNl < 0) return text;
            var inner = text[(firstNl + 1)..];
            var lastFence = inner.LastIndexOf("```", StringComparison.Ordinal);
            return lastFence >= 0 ? inner[..lastFence].Trim() : inner.Trim();
        }

        private static string RequireStringField(JsonElement root, string name, string owner)
        {
            var value = OptionalStringField(root, name);
            if (value.Length == 0)
                throw new InvalidDataException($"Designer {owner} response is missing non-empty '{name}'.");
            return value;
        }

        private static string OptionalStringField(JsonElement root, string name)
        {
            if (!root.TryGetProperty(name, out var el)) return "";
            if (el.ValueKind == JsonValueKind.String) return (el.GetString() ?? "").Trim();
            if (el.ValueKind == JsonValueKind.Array)
            {
                var lines = new List<string>();
                foreach (var item in el.EnumerateArray())
                {
                    var s = item.ValueKind == JsonValueKind.String ? (item.GetString() ?? "").Trim() : item.ToString().Trim();
                    if (s.Length > 0) lines.Add("- " + s);
                }
                return string.Join("\n", lines);
            }
            return el.ValueKind == JsonValueKind.Null ? "" : el.ToString().Trim();
        }
    }
}
