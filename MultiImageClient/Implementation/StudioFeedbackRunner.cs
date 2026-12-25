#nullable enable
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace MultiImageClient
{
    public sealed record StudioFeedbackRequest(
        IReadOnlyList<string>? ReviewerModels,
        string? AuthorModel,
        string? InputMode,
        string? FocusInstruction,
        bool Rerender = false,
        string? Generator = null,
        string? Shape = null,
        string? Detail = null,
        string? SplitWriter = null,
        string? CritiquePrompt = null,
        string? RevisionPrompt = null);

    public sealed record StudioBlindCritique(
        string ColdRead,
        string StoryAndMotivations,
        string WhatToPreserve,
        string ConfusingParts,
        string ConcreteImprovements);

    public sealed record StudioFeedbackReviewResult(
        string ReviewerKey,
        string ReviewerLabel,
        string ReviewerModel,
        StudioBlindCritique Critique,
        int? InputTokens,
        int? OutputTokens,
        double CostUsd,
        string ProviderReasoning);

    public sealed record StudioFeedbackRevision(
        string RevisionSummary,
        string Title,
        string StudioNote,
        string StyleNote,
        string RevisedPrompt,
        string RevisedSplitInstruction,
        int? InputTokens,
        int? OutputTokens,
        double CostUsd,
        string ProviderReasoning);

    public sealed class StudioFeedbackJobState
    {
        private readonly object _gate = new();

        public StudioFeedbackJobState(string feedbackJobId, string creationId, int reviewsTotal)
        {
            FeedbackJobId = feedbackJobId;
            CreationId = creationId;
            ReviewsTotal = reviewsTotal;
            CreatedAtUtc = DateTimeOffset.UtcNow;
            Status = "running";
            Stage = "starting";
            StageDetail = "Preparing feedback request...";
        }

        public string FeedbackJobId { get; }
        public string CreationId { get; }
        public DateTimeOffset CreatedAtUtc { get; }
        public string Status { get; private set; }
        public string Stage { get; private set; }
        public string StageDetail { get; private set; }
        public int ReviewsDone { get; private set; }
        public int ReviewsTotal { get; }
        public string ErrorCode { get; private set; } = "";
        public string Error { get; private set; } = "";
        public string RevisedCreationId { get; private set; } = "";
        public double AddedCostUsd { get; private set; }

        public void SetStage(string stage, string detail)
        {
            lock (_gate)
            {
                Stage = stage;
                StageDetail = detail;
            }
        }

        public int IncrementReviewsDone()
        {
            lock (_gate)
            {
                ReviewsDone += 1;
                return ReviewsDone;
            }
        }

        public void AddCost(double usd)
        {
            if (!double.IsFinite(usd) || usd <= 0) return;
            lock (_gate)
            {
                AddedCostUsd = Math.Round(AddedCostUsd + usd, 4);
            }
        }

        public void MarkSucceeded(string stageDetail, string revisedCreationId = "")
        {
            lock (_gate)
            {
                Status = "succeeded";
                Stage = "done";
                StageDetail = stageDetail;
                RevisedCreationId = revisedCreationId;
            }
        }

        public void MarkFailed(string errorCode, string error)
        {
            lock (_gate)
            {
                Status = "failed";
                Stage = "failed";
                ErrorCode = errorCode;
                Error = error;
                StageDetail = error;
            }
        }

        public object ToStatusJson(StudioCreation? creation)
        {
            lock (_gate)
            {
                return new
                {
                    ok = Status != "failed",
                    feedbackJobId = FeedbackJobId,
                    creationId = CreationId,
                    status = Status,
                    stage = Stage,
                    stageDetail = StageDetail,
                    reviewsDone = ReviewsDone,
                    reviewsTotal = ReviewsTotal,
                    errorCode = ErrorCode,
                    error = Error,
                    revisedCreationId = RevisedCreationId,
                    addedCostUsd = AddedCostUsd,
                    creation,
                };
            }
        }
    }

    public sealed record StudioValidatedFeedbackPlan(
        IReadOnlyList<ManagerDefinition> Reviewers,
        ManagerDefinition Author,
        string InputMode,
        string FocusInstruction,
        bool Rerender,
        string Generator,
        string Shape,
        string Detail,
        ManagerDefinition? SplitWriter,
        string CritiquePrompt = "",
        string RevisionPrompt = "");

    /// On-demand blind-reader critique, author revision, and optional re-render
    /// workflow for AI Art Studio creations. Fail-closed throughout (no silent
    /// fallbacks or model substitutions).
    public static class StudioFeedbackRunner
    {
        public const string ModeImagesAndPrompt = "images_and_prompt";
        public const string ModeImagesOnly = "images_only";
        public const string ModePromptOnly = "prompt_only";

        private const long MaxRemoteImageBytes = 50L * 1024 * 1024;
        private static readonly HttpClient RemoteImageHttp = new()
        {
            Timeout = TimeSpan.FromSeconds(60),
        };
        private static readonly Regex LocalJobImageUrlRegex = new(
            @"\A/?api/jobs/([^/]+)/images/([^/]+)/(\d+)\z",
            RegexOptions.Compiled | RegexOptions.CultureInvariant);

        public const string DefaultCritiquePrompt =
            "You are a fresh first-time reader seeing this piece with zero hidden author notes.\n"
            + "Skip generic praise and texture/color inventories. Focus strictly on whether the piece communicates its point, "
            + "whether character motivations and Page 1 setup (for comics) are immediately clear, whether it slipped into the cliché "
            + "of a young woman shaking up a boring stodgy male hierarchy, what specific working elements must be preserved, "
            + "and exactly what is wrong and what to change it TO.";

        public const string DefaultBlindImagesPrompt =
            "You are looking at this image (or multi-page comic sequence in viewing order) for the first time with no title or explanation. Give a direct, honest, plain-English reading:\n"
            + "1. Main point / story: In 1–3 sentences, what is this about and what (if anything) is it trying to say or show? Say plainly if it feels unclear or purely atmospheric.\n"
            + "2. Perspective & tone: Who, if anyone, appears to be speaking or framing the scene, and does it read as sincere, ironic, or satirical? If it mocks or criticizes something, name the target and who gets sympathy.\n"
            + "3. Story, character motivations & Page 1 (for multi-page sequences): Does Page 1 clearly explain what is going on (who is who, setting, stakes)? Do characters' motivations make sense? Flag any beat that forced guessing.\n"
            + "4. Key cues & conflicts: Name the 2–3 visual details or readable text lines that drove your reading, and flag anything ambiguous, contradictory, or tacked on.\n"
            + "Skip generic praise and do not write a long inventory of surface textures or colors unless a specific detail caused confusion.";

        public const string DefaultRevisionPrompt =
            "Revise this creation based on the fresh reader feedback below.\n"
            + "Fix every missed point, inverted satire target, unclear character motivation, or confusing Page 1 setup. "
            + "Preserve only the specific working visual/story elements needed to communicate the goal, and state plainly in revision_summary what was wrong with the old version and what you changed it TO.\n"
            + "Do NOT inject unsolicited modern moralizing or fall back on the cliché of a young woman shaking up a stodgy male hierarchy.";

        private const string BlindReaderSystemPrompt =
            "You are a fresh, observant reader giving direct diagnostic feedback on an artwork or comic. "
            + "Evaluate only what is actually shown or written — do not invent hidden lore or add filler praise of textures/colors. "
            + "Return ONLY one valid JSON object with no text outside JSON.";

        private const string NaiveViewerSystemPrompt =
            "You are a fresh first-time viewer seeing this image or comic with zero prior context. "
            + "Answer plainly, concisely, and concretely based only on what is directly visible or readable. "
            + "Skip generic praise and surface-texture inventories; focus on main point, perspective/tone, character motivations, Page 1 clarity, key cues, and ambiguities.";

        private const string RevisionAuthorSystemPrompt =
            "You are revising an artwork or comic script based on fresh stateless viewer feedback and owner notes. "
            + "Diagnose what failed in the old version, state plainly what you are changing it TO, preserve working communicative elements, "
            + "and stay faithful to the premise without preachy morals or stock AI clichés (never a young woman shaking up a stodgy male hierarchy). "
            + "Return ONLY one valid JSON object with no text outside JSON.";

        public static (bool Ok, StudioValidatedFeedbackPlan? Plan, string ErrorCode, string Error) ValidateRequest(
            StudioCreation creation,
            StudioFeedbackRequest req,
            Settings settings,
            UiJobRunner? runner)
        {
            var inputMode = (req.InputMode ?? "").Trim().ToLowerInvariant();
            if (inputMode is not (ModeImagesAndPrompt or ModeImagesOnly or ModePromptOnly))
            {
                return (false, null, "invalid_input_mode", "inputMode must be images_and_prompt, images_only, or prompt_only.");
            }
            if (inputMode != ModePromptOnly && creation.Pages.Count == 0)
            {
                return (false, null, "no_rendered_pages", "This creation has no rendered images to inspect; choose prompt_only instead.");
            }

            if (req.ReviewerModels == null || req.ReviewerModels.Count == 0)
            {
                return (false, null, "missing_reviewers", "Choose at least one reviewer model.");
            }
            var reviewers = new List<ManagerDefinition>();
            var seenReviewerKeys = new HashSet<string>(StringComparer.Ordinal);
            foreach (var rawKey in req.ReviewerModels)
            {
                var def = ManagerCatalog.FindByKeyOrModel(rawKey);
                if (def == null)
                    return (false, null, "unknown_reviewer_model", $"Unknown reviewer model '{rawKey}'.");
                if (!seenReviewerKeys.Add(def.Key))
                    return (false, null, "duplicate_reviewer_model", $"Duplicate reviewer model '{def.Label}'.");
                var prob = ManagerCatalog.DescribeAvailabilityProblem(def, settings);
                if (prob != null)
                    return (false, null, "unavailable_reviewer_model", $"Reviewer model {def.Label} is unavailable: {prob}");
                reviewers.Add(def);
            }

            var authorDef = ManagerCatalog.FindByKeyOrModel(req.AuthorModel);
            if (authorDef == null)
                return (false, null, "invalid_author_model", $"Unknown revision author model '{req.AuthorModel ?? ""}'.");
            var authorProb = ManagerCatalog.DescribeAvailabilityProblem(authorDef, settings);
            if (authorProb != null)
                return (false, null, "unavailable_author_model", $"Revision author model {authorDef.Label} is unavailable: {authorProb}");

            var focus = (req.FocusInstruction ?? "").Trim();
            var generator = "";
            var shape = "";
            var detail = "";
            ManagerDefinition? splitWriter = null;

            if (req.Rerender)
            {
                if (runner == null)
                    return (false, null, "rerender_unavailable", "Image runner is not configured on this instance.");
                generator = (req.Generator ?? "").Trim();
                if (generator.Length == 0)
                    return (false, null, "missing_generator", "Choose an image generator to re-render.");
                if (UiJobRunner.IsAnalysisKey(generator) || !UiJobRunner.IsImageGeneratorKey(generator))
                    return (false, null, "invalid_generator", $"'{generator}' is not a supported image generator.");
                if (!runner.IsAvailable(generator))
                    return (false, null, "unavailable_generator", $"{generator} is unavailable: {runner.DescribeAvailabilityProblem(generator)}");

                shape = (req.Shape ?? "").Trim().ToLowerInvariant();
                if (shape.Length == 0)
                    return (false, null, "missing_shape", "shape is required for re-render (positive integer W:H or auto).");
                if (!UiShapeMapping.IsKnownShape(shape))
                    return (false, null, "unknown_shape", $"Unknown shape '{shape}'. Expected positive integer W:H or one of: {string.Join(", ", UiShapeMapping.Shapes)}.");

                detail = (req.Detail ?? "").Trim().ToLowerInvariant();
                if (!UiShapeMapping.IsKnownDetail(detail))
                    return (false, null, "invalid_detail", $"detail must be {string.Join(", ", UiShapeMapping.Details)}.");

                if (string.Equals(creation.Kind, "comic", StringComparison.Ordinal))
                {
                    var splitRaw = (req.SplitWriter ?? "").Trim();
                    splitWriter = ManagerCatalog.FindByKeyOrModel(splitRaw);
                    if (splitWriter == null)
                        return (false, null, "invalid_split_writer", $"Unknown comic split writer '{splitRaw}'.");
                    var splitProb = ManagerCatalog.DescribeAvailabilityProblem(splitWriter, settings);
                    if (splitProb != null)
                        return (false, null, "unavailable_split_writer", $"Comic split writer {splitWriter.Label} is unavailable: {splitProb}");
                }
            }

            var critiquePrompt = string.IsNullOrWhiteSpace(req.CritiquePrompt)
                ? (inputMode == ModeImagesOnly ? DefaultBlindImagesPrompt : DefaultCritiquePrompt)
                : req.CritiquePrompt.Trim();
            var revisionPrompt = string.IsNullOrWhiteSpace(req.RevisionPrompt)
                ? DefaultRevisionPrompt
                : req.RevisionPrompt.Trim();

            return (true, new StudioValidatedFeedbackPlan(
                Reviewers: reviewers,
                Author: authorDef,
                InputMode: inputMode,
                FocusInstruction: focus,
                Rerender: req.Rerender,
                Generator: generator,
                Shape: shape,
                Detail: detail,
                SplitWriter: splitWriter,
                CritiquePrompt: critiquePrompt,
                RevisionPrompt: revisionPrompt), "", "");
        }

        public static string BuildBlindCritiquePrompt(
            StudioCreation creation,
            string inputMode,
            string focusInstruction,
            int attachedImageCount,
            string? critiquePromptOverride = null)
        {
            var sb = new StringBuilder();
            if (inputMode == ModeImagesOnly)
            {
                // Zero-leakage blind visual mode: send only the neutral viewer prompt
                // (never title, style label, prompt, or test framing).
                var basePrompt = string.IsNullOrWhiteSpace(critiquePromptOverride)
                    ? DefaultBlindImagesPrompt
                    : critiquePromptOverride.Trim();
                sb.AppendLine(basePrompt);
                if (!string.IsNullOrWhiteSpace(focusInstruction))
                {
                    sb.AppendLine();
                    sb.AppendLine(focusInstruction.Trim());
                }
                return sb.ToString().TrimEnd();
            }

            var opening = string.IsNullOrWhiteSpace(critiquePromptOverride)
                ? DefaultCritiquePrompt
                : critiquePromptOverride.Trim();
            sb.AppendLine(opening);
            sb.AppendLine();
            sb.Append("FORMAT: ").Append(creation.Kind);
            if (attachedImageCount > 0)
                sb.Append($" ({attachedImageCount} rendered image(s) attached in viewing order)");
            sb.AppendLine();
            sb.Append("TITLE: ").AppendLine(creation.Title);
            sb.Append("STYLE LABEL: ").AppendLine(creation.StyleLabel);

            sb.AppendLine();
            sb.AppendLine("SOURCE PROMPT / SCRIPT:");
            sb.AppendLine(creation.SourcePrompt);
            if (creation.Pages.Count > 0)
            {
                var pagePrompts = creation.Pages
                    .Where(p => !string.IsNullOrWhiteSpace(p.Prompt))
                    .ToList();
                if (pagePrompts.Count > 0)
                {
                    sb.AppendLine();
                    sb.AppendLine("RENDERED PAGE PROMPTS:");
                    foreach (var p in pagePrompts)
                    {
                        var label = string.IsNullOrWhiteSpace(p.Title)
                            ? $"Page {p.PageNum}"
                            : $"Page {p.PageNum} — {p.Title}";
                        sb.Append('[').Append(label).AppendLine("]");
                        sb.AppendLine(p.Prompt);
                        sb.AppendLine();
                    }
                }
            }

            if (!string.IsNullOrWhiteSpace(focusInstruction))
            {
                sb.AppendLine();
                sb.AppendLine("OWNER'S SPECIFIC FEEDBACK REQUEST:");
                sb.AppendLine(focusInstruction.Trim());
            }

            sb.AppendLine();
            sb.AppendLine("Respond with ONLY one JSON object (no markdown outside JSON) with exact keys:");
            sb.AppendLine("{");
            sb.AppendLine("  \"cold_read\": \"<what literally happens beat by beat or what the artwork communicates, in your own words>\",");
            sb.AppendLine("  \"story_and_motivations\": \"<whether the piece has a real point, whether character motivations make sense, and for comics whether Page 1 clearly explains what is going on; call out any young-woman-vs-stodgy-male-hierarchy cliché>\",");
            sb.AppendLine("  \"what_to_preserve\": \"<specific visual or narrative elements doing real communicative work that revisions must not break>\",");
            sb.AppendLine("  \"confusing_parts\": \"<exact places where causality, target of satire, Page 1 setup, or visual layout forced guessing>\",");
            sb.AppendLine("  \"concrete_improvements\": \"<actionable edits stating what is wrong and what to change it TO while preserving the premise>\"");
            sb.AppendLine("}");
            return sb.ToString();
        }

        public static string BuildRevisionPrompt(
            StudioCreation creation,
            IReadOnlyList<StudioFeedbackReviewResult> reviews,
            string inputMode,
            string focusInstruction,
            int attachedImageCount,
            string? revisionPromptOverride = null)
        {
            var sb = new StringBuilder();
            var opening = string.IsNullOrWhiteSpace(revisionPromptOverride)
                ? DefaultRevisionPrompt
                : revisionPromptOverride.Trim();
            sb.AppendLine(opening);
            if (inputMode == ModeImagesOnly)
            {
                sb.AppendLine("Note: The naive viewers below saw ONLY the rendered image(s) with no title, prompt, or hint that it was a test. Do not blame or scold them — compare what they actually took away against your intended concept, identify any mismatch, and revise the prompt so a fresh viewer gets it cleanly.");
            }
            sb.AppendLine();
            sb.Append("KIND: ").AppendLine(creation.Kind);
            sb.Append("TITLE: ").AppendLine(creation.Title);
            sb.Append("STYLE LABEL: ").AppendLine(creation.StyleLabel);
            if (!string.IsNullOrWhiteSpace(creation.StudioNote))
            {
                sb.Append("ORIGINAL ARTIST NOTE: ").AppendLine(creation.StudioNote);
            }
            if (attachedImageCount > 0)
            {
                sb.AppendLine($"ATTACHED IMAGES: {attachedImageCount} rendered image(s) from the current version are attached in order so you can see what actually rendered.");
            }
            sb.AppendLine();
            sb.AppendLine("ORIGINAL SOURCE PROMPT / SCRIPT:");
            sb.AppendLine(creation.SourcePrompt);

            var pagePrompts = creation.Pages.Where(p => !string.IsNullOrWhiteSpace(p.Prompt)).ToList();
            if (pagePrompts.Count > 0)
            {
                sb.AppendLine();
                sb.AppendLine("CURRENT RENDERED PAGE PROMPTS:");
                foreach (var p in pagePrompts)
                {
                    var label = string.IsNullOrWhiteSpace(p.Title)
                        ? $"Page {p.PageNum}"
                        : $"Page {p.PageNum} — {p.Title}";
                    sb.Append('[').Append(label).AppendLine("]");
                    sb.AppendLine(p.Prompt);
                    sb.AppendLine();
                }
            }

            if (!string.IsNullOrWhiteSpace(focusInstruction))
            {
                sb.AppendLine("OWNER'S SPECIFIC REVISION REQUEST:");
                sb.AppendLine(focusInstruction.Trim());
                sb.AppendLine();
            }

            sb.AppendLine($"READER FEEDBACK ({reviews.Count} reviewer(s), mode={inputMode}):");
            for (var i = 0; i < reviews.Count; i++)
            {
                var rv = reviews[i];
                sb.AppendLine();
                sb.AppendLine($"=== REVIEWER #{i + 1}: {rv.ReviewerLabel} ===");
                sb.AppendLine(FormatCritiqueText(rv.Critique));
            }

            sb.AppendLine();
            sb.AppendLine("Respond with ONLY one JSON object (no markdown outside JSON) with exact keys:");
            sb.AppendLine("{");
            sb.AppendLine("  \"revision_summary\": \"<concise summary of what you changed based on feedback and what you deliberately preserved>\",");
            sb.AppendLine("  \"title\": \"<refined or preserved title>\",");
            sb.AppendLine("  \"studio_note\": \"<updated concise artist note>\",");
            sb.AppendLine("  \"style_note\": \"<artistic medium, palette, lighting, and visual consistency note>\",");
            sb.AppendLine(creation.Kind == "comic"
                ? "  \"revised_prompt\": \"<complete revised multi-page comic script with clear page-by-page beats, dialogue/captions, and visual action>\","
                : "  \"revised_prompt\": \"<complete revised standalone image generation prompt ready to render>\",");
            sb.AppendLine(creation.Kind == "comic"
                ? "  \"revised_split_instruction\": \"<clear page-count and visual storytelling split instruction for the comic splitter>\""
                : "  \"revised_split_instruction\": \"\"");
            sb.AppendLine("}");
            return sb.ToString();
        }

        public static StudioBlindCritique ParseCritiqueJson(string? rawText, string reviewerLabel)
        {
            using var doc = ParseStrictJsonObject(rawText, $"Reviewer {reviewerLabel}");
            var root = doc.RootElement;
            return new StudioBlindCritique(
                ColdRead: RequireTextOrListField(root, "cold_read", $"Reviewer {reviewerLabel}"),
                StoryAndMotivations: RequireTextOrListField(root, "story_and_motivations", $"Reviewer {reviewerLabel}"),
                WhatToPreserve: RequireTextOrListField(root, "what_to_preserve", $"Reviewer {reviewerLabel}"),
                ConfusingParts: RequireTextOrListField(root, "confusing_parts", $"Reviewer {reviewerLabel}"),
                ConcreteImprovements: RequireTextOrListField(root, "concrete_improvements", $"Reviewer {reviewerLabel}"));
        }

        public static StudioFeedbackRevision ParseRevisionJson(
            string? rawText,
            string authorLabel,
            string creationKind,
            int? inputTokens,
            int? outputTokens,
            double costUsd,
            string providerReasoning)
        {
            using var doc = ParseStrictJsonObject(rawText, $"Author {authorLabel}");
            var root = doc.RootElement;
            var summary = RequireTextOrListField(root, "revision_summary", $"Author {authorLabel}");
            var title = RequireTextOrListField(root, "title", $"Author {authorLabel}");
            var studioNote = RequireTextOrListField(root, "studio_note", $"Author {authorLabel}");
            var styleNote = RequireTextOrListField(root, "style_note", $"Author {authorLabel}");
            var revisedPrompt = RequireTextOrListField(root, "revised_prompt", $"Author {authorLabel}");
            var splitInst = OptionalTextField(root, "revised_split_instruction", $"Author {authorLabel}");
            if (string.Equals(creationKind, "comic", StringComparison.Ordinal) && string.IsNullOrWhiteSpace(splitInst))
            {
                throw new InvalidDataException($"Author {authorLabel} returned empty 'revised_split_instruction' for comic revision.");
            }
            return new StudioFeedbackRevision(
                RevisionSummary: summary,
                Title: title,
                StudioNote: studioNote,
                StyleNote: styleNote,
                RevisedPrompt: revisedPrompt,
                RevisedSplitInstruction: splitInst,
                InputTokens: inputTokens,
                OutputTokens: outputTokens,
                CostUsd: costUsd,
                ProviderReasoning: providerReasoning);
        }

        public static string FormatCritiqueText(StudioBlindCritique critique)
        {
            if (string.IsNullOrWhiteSpace(critique.StoryAndMotivations)
                && string.IsNullOrWhiteSpace(critique.WhatToPreserve)
                && string.IsNullOrWhiteSpace(critique.ConfusingParts)
                && string.IsNullOrWhiteSpace(critique.ConcreteImprovements))
            {
                return critique.ColdRead.Trim();
            }

            return new StringBuilder()
                .AppendLine("Cold read (did they get it?):")
                .AppendLine(critique.ColdRead)
                .AppendLine()
                .AppendLine("Story, point & motivations:")
                .AppendLine(critique.StoryAndMotivations)
                .AppendLine()
                .AppendLine("Preserve (working elements):")
                .AppendLine(critique.WhatToPreserve)
                .AppendLine()
                .AppendLine("Unclear / confusing / clichéd:")
                .AppendLine(critique.ConfusingParts)
                .AppendLine()
                .AppendLine("Concrete improvements:")
                .Append(critique.ConcreteImprovements)
                .ToString();
        }

        public static object BuildFeedbackDetailsSection(
            StudioValidatedFeedbackPlan plan,
            IReadOnlyList<StudioFeedbackReviewResult> reviews,
            StudioFeedbackRevision revision,
            int imagesInspectedCount,
            double llmCostUsd,
            string createdAtUtc,
            string rerenderNote = "",
            string originalSourcePrompt = "")
        {
            var kvItems = new List<string[]>
            {
                new[] { "Run at (UTC)", createdAtUtc },
                new[] { "Input mode", plan.InputMode + (imagesInspectedCount > 0 ? $" ({imagesInspectedCount} image(s) sent)" : "") },
                new[] { "Reviewers", string.Join(", ", reviews.Select(r => $"{r.ReviewerLabel} ({r.ReviewerModel})")) },
                new[] { "Revision author", $"{plan.Author.Label} ({plan.Author.Model})" },
                new[] { "LLM cost", $"${llmCostUsd:F4}" },
            };
            if (!string.IsNullOrWhiteSpace(rerenderNote))
            {
                kvItems.Add(new[] { "Re-render", rerenderNote });
            }

            var blocks = new List<object>
            {
                new { type = "kv", items = kvItems },
            };

            if (!string.IsNullOrWhiteSpace(plan.FocusInstruction))
            {
                blocks.Add(new { type = "text", label = "Owner Feedback Request", text = plan.FocusInstruction });
            }

            var defaultReviewerPrompt = plan.InputMode == ModeImagesOnly ? DefaultBlindImagesPrompt : DefaultCritiquePrompt;
            if (!string.IsNullOrWhiteSpace(plan.CritiquePrompt) && !string.Equals(plan.CritiquePrompt, defaultReviewerPrompt, StringComparison.Ordinal))
            {
                blocks.Add(new { type = "text", label = "Custom Reviewer Prompt", text = plan.CritiquePrompt });
            }
            if (!string.IsNullOrWhiteSpace(plan.RevisionPrompt) && !string.Equals(plan.RevisionPrompt, DefaultRevisionPrompt, StringComparison.Ordinal))
            {
                blocks.Add(new { type = "text", label = "Custom Revision Prompt", text = plan.RevisionPrompt });
            }

            foreach (var rv in reviews)
            {
                blocks.Add(new
                {
                    type = "text",
                    label = plan.InputMode == ModeImagesOnly
                        ? $"Fresh Stateless Viewer: {rv.ReviewerLabel}"
                        : $"Fresh Stateless Reader: {rv.ReviewerLabel}",
                    text = FormatCritiqueText(rv.Critique),
                });
            }

            blocks.Add(new
            {
                type = "text",
                label = $"Author Revision Summary ({plan.Author.Label})",
                text = revision.RevisionSummary,
            });
            if (!string.IsNullOrWhiteSpace(originalSourcePrompt)
                && !string.Equals(originalSourcePrompt.Trim(), revision.RevisedPrompt.Trim(), StringComparison.Ordinal))
            {
                blocks.Add(new
                {
                    type = "diff",
                    label = "Prompt Diff (Before -> Revised)",
                    before = originalSourcePrompt,
                    after = revision.RevisedPrompt,
                });
            }
            blocks.Add(new
            {
                type = "code",
                label = "Revised Prompt / Script",
                text = revision.RevisedPrompt,
            });
            if (!string.IsNullOrWhiteSpace(revision.RevisedSplitInstruction))
            {
                blocks.Add(new
                {
                    type = "text",
                    label = "Revised Comic Split Instruction",
                    text = revision.RevisedSplitInstruction,
                });
            }

            foreach (var rv in reviews)
            {
                if (!string.IsNullOrWhiteSpace(rv.ProviderReasoning))
                {
                    blocks.Add(new
                    {
                        type = "code",
                        label = $"Reasoning · {rv.ReviewerLabel}",
                        text = rv.ProviderReasoning,
                    });
                }
            }
            if (!string.IsNullOrWhiteSpace(revision.ProviderReasoning))
            {
                blocks.Add(new
                {
                    type = "code",
                    label = $"Reasoning · {plan.Author.Label}",
                    text = revision.ProviderReasoning,
                });
            }

            return new
            {
                title = "Reader Feedback & Revision",
                badge = $"{reviews.Count} reviewer{(reviews.Count == 1 ? "" : "s")} · {plan.Author.Label}",
                blocks,
            };
        }

        public static async Task<(IReadOnlyList<StudioFeedbackReviewResult> Reviews, StudioFeedbackRevision Revision, double TotalLlmCostUsd, int ImagesInspectedCount)> ExecuteCritiqueAndRevisionAsync(
            StudioCreation creation,
            StudioValidatedFeedbackPlan plan,
            Settings settings,
            UiJobRegistry? jobs,
            UiJobRunner? runner,
            StudioFeedbackJobState? jobState,
            Func<ManagerDefinition, IManagerChatClient>? clientFactory = null,
            Func<StudioPageInput, CancellationToken, Task<(UiGoalLoopImageInfo Info, byte[] Raw)>>? imageLoader = null,
            CancellationToken ct = default)
        {
            var loadedImages = new List<(StudioPageInput Page, UiGoalLoopImageInfo Info, byte[] Raw)>();
            if (plan.InputMode != ModePromptOnly)
            {
                jobState?.SetStage("loading_images", $"Loading {creation.Pages.Count} rendered image(s)...");
                var loader = imageLoader ?? ((page, token) => LoadStudioPageImageAsync(page, jobs, runner, token));
                foreach (var page in creation.Pages)
                {
                    var (info, raw) = await loader(page, ct);
                    loadedImages.Add((page, info, raw));
                }
            }

            jobState?.SetStage(
                "reviewing",
                $"Requesting feedback from {plan.Reviewers.Count} model{(plan.Reviewers.Count == 1 ? "" : "s")}...");
            var isNaiveBlindImages = string.Equals(plan.InputMode, ModeImagesOnly, StringComparison.Ordinal);
            var critiquePrompt = BuildBlindCritiquePrompt(
                creation,
                plan.InputMode,
                plan.FocusInstruction,
                loadedImages.Count,
                plan.CritiquePrompt);
            var buildJsonClient = clientFactory ?? (def => ManagerCatalog.Build(def, settings, expectJson: true));
            var buildReviewerClient = clientFactory ?? (def => ManagerCatalog.Build(def, settings, expectJson: !isNaiveBlindImages));

            var reviewTasks = plan.Reviewers.Select(async def =>
            {
                var client = buildReviewerClient(def);
                var chatImages = BuildConformedChatImages(def, loadedImages, $"reviewer {def.Label}");
                var reply = await client.CompleteAsync(
                    isNaiveBlindImages ? NaiveViewerSystemPrompt : BlindReaderSystemPrompt,
                    new[] { new ManagerChatMessage { Role = "user", Text = critiquePrompt, Images = chatImages } },
                    ct);
                if (!string.IsNullOrWhiteSpace(reply.ProviderStop))
                {
                    throw new InvalidOperationException($"Reviewer {def.Label} stopped early ({reply.ProviderStop}).");
                }
                StudioBlindCritique critique;
                if (isNaiveBlindImages)
                {
                    var plain = (reply.Text ?? "").Trim();
                    if (plain.Length == 0)
                        throw new InvalidDataException($"Reviewer {def.Label} returned an empty response.");
                    critique = new StudioBlindCritique(plain, "", "", "", "");
                }
                else
                {
                    critique = ParseCritiqueJson(reply.Text, def.Label);
                }
                var costUsd = (double)(ManagerCatalog.EstimateCostUsd(def, reply.InputTokens, reply.OutputTokens, DateTimeOffset.UtcNow) ?? 0m);
                jobState?.AddCost(costUsd);
                var doneCount = jobState?.IncrementReviewsDone() ?? 0;
                if (jobState != null)
                {
                    jobState.SetStage("reviewing", $"Received feedback {doneCount}/{plan.Reviewers.Count} ({def.Label})...");
                }
                return new StudioFeedbackReviewResult(
                    ReviewerKey: def.Key,
                    ReviewerLabel: def.Label,
                    ReviewerModel: def.Model,
                    Critique: critique,
                    InputTokens: reply.InputTokens,
                    OutputTokens: reply.OutputTokens,
                    CostUsd: Math.Round(costUsd, 6),
                    ProviderReasoning: (reply.ProviderReasoning ?? "").Trim());
            }).ToArray();

            var reviews = await Task.WhenAll(reviewTasks);

            jobState?.SetStage("revising", $"{plan.Author.Label} incorporating feedback into revised prompt...");
            var revisionPrompt = BuildRevisionPrompt(
                creation,
                reviews,
                plan.InputMode,
                plan.FocusInstruction,
                loadedImages.Count,
                plan.RevisionPrompt);
            var authorClient = buildJsonClient(plan.Author);
            var authorImages = BuildConformedChatImages(plan.Author, loadedImages, $"revision author {plan.Author.Label}");
            var authorReply = await authorClient.CompleteAsync(
                RevisionAuthorSystemPrompt,
                new[] { new ManagerChatMessage { Role = "user", Text = revisionPrompt, Images = authorImages } },
                ct);
            if (!string.IsNullOrWhiteSpace(authorReply.ProviderStop))
            {
                throw new InvalidOperationException($"Revision author {plan.Author.Label} stopped early ({authorReply.ProviderStop}).");
            }
            var authorCostUsd = (double)(ManagerCatalog.EstimateCostUsd(plan.Author, authorReply.InputTokens, authorReply.OutputTokens, DateTimeOffset.UtcNow) ?? 0m);
            jobState?.AddCost(authorCostUsd);
            var revision = ParseRevisionJson(
                authorReply.Text,
                plan.Author.Label,
                creation.Kind,
                authorReply.InputTokens,
                authorReply.OutputTokens,
                Math.Round(authorCostUsd, 6),
                (authorReply.ProviderReasoning ?? "").Trim());

            var totalLlmCost = Math.Round(reviews.Sum(r => r.CostUsd) + revision.CostUsd, 6);
            return (reviews, revision, totalLlmCost, loadedImages.Count);
        }

        private static IReadOnlyList<ManagerChatImage> BuildConformedChatImages(
            ManagerDefinition definition,
            IReadOnlyList<(StudioPageInput Page, UiGoalLoopImageInfo Info, byte[] Raw)> loadedImages,
            string targetLabel)
        {
            if (loadedImages.Count == 0)
                return Array.Empty<ManagerChatImage>();

            var pressure = UiGoalLoopImageTransport.RequestBudgetPressure(
                definition.ImageLimits,
                loadedImages.Select(x => x.Info.RawBytes));
            var count = loadedImages.Count;
            var result = new List<ManagerChatImage>(count);
            for (var i = 0; i < count; i++)
            {
                var item = loadedImages[i];
                var idx = i + 1;
                result.Add(new ManagerChatImage
                {
                    Load = _ =>
                    {
                        var plan = UiGoalLoopImageTransport.Make(definition.ImageLimits, item.Info, count, pressure);
                        var payload = UiGoalLoopImageTransport.Apply(
                            plan,
                            definition.ImageLimits,
                            item.Info,
                            item.Raw,
                            $"studio page {item.Page.PageNum} (#{idx}) for {targetLabel}");
                        return Task.FromResult(payload);
                    },
                });
            }
            return result;
        }

        public static async Task<(UiGoalLoopImageInfo Info, byte[] Raw)> LoadStudioPageImageAsync(
            StudioPageInput page,
            UiJobRegistry? jobs,
            UiJobRunner? runner,
            CancellationToken ct)
        {
            var url = (page.ImageUrl ?? "").Trim();
            if (url.Length == 0)
                throw new InvalidOperationException($"Studio page {page.PageNum} has no imageUrl.");

            byte[] raw;
            var localMatch = LocalJobImageUrlRegex.Match(url);
            if (localMatch.Success)
            {
                if (jobs == null || runner == null)
                    throw new InvalidOperationException($"Cannot read local image '{url}': job registry/runner unavailable.");
                var jobId = Uri.UnescapeDataString(localMatch.Groups[1].Value);
                var genKey = Uri.UnescapeDataString(localMatch.Groups[2].Value);
                var imgIndex = int.Parse(localMatch.Groups[3].Value, CultureInfo.InvariantCulture);
                var job = jobs.Get(jobId)
                    ?? throw new InvalidOperationException($"Local job '{jobId}' for page {page.PageNum} was not found.");
                var bytes = await runner.TryGetImageBytesIncludingHostedAsync(job, genKey, imgIndex)
                    ?? throw new InvalidOperationException($"No readable image bytes for {jobId}/{genKey}/{imgIndex}.");
                raw = bytes.Bytes;
            }
            else if (url.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            {
                if (!Uri.TryCreate(url, UriKind.Absolute, out var uri)
                    || !string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase)
                    || uri.IsLoopback)
                {
                    throw new InvalidOperationException($"Refused invalid remote studio image URL for page {page.PageNum}: '{url}'.");
                }
                using var resp = await RemoteImageHttp.GetAsync(uri, HttpCompletionOption.ResponseHeadersRead, ct);
                if (!resp.IsSuccessStatusCode)
                {
                    throw new InvalidOperationException(
                        $"Downloading page {page.PageNum} image from {uri.Host} returned HTTP {(int)resp.StatusCode}.");
                }
                if (resp.Content.Headers.ContentLength is > MaxRemoteImageBytes)
                {
                    throw new InvalidOperationException($"Page {page.PageNum} image exceeds {MaxRemoteImageBytes:N0} byte limit.");
                }
                using var ms = new MemoryStream();
                await using var stream = await resp.Content.ReadAsStreamAsync(ct);
                var buf = new byte[16384];
                int read;
                while ((read = await stream.ReadAsync(buf, 0, buf.Length, ct)) > 0)
                {
                    if (ms.Length + read > MaxRemoteImageBytes)
                        throw new InvalidOperationException($"Page {page.PageNum} image exceeds {MaxRemoteImageBytes:N0} byte limit.");
                    ms.Write(buf, 0, read);
                }
                raw = ms.ToArray();
            }
            else
            {
                throw new InvalidOperationException($"Unsupported studio page image URL '{url}'.");
            }

            if (raw.Length == 0)
                throw new InvalidOperationException($"Page {page.PageNum} image is empty (0 bytes).");

            string mime;
            try
            {
                mime = DescriberImageFormat.DetectMime(raw);
            }
            catch (InvalidOperationException)
            {
                mime = "image/unknown";
            }

            RasterInfo identified;
            try
            {
                identified = Raster.Identify(raw);
            }
            catch (InvalidDataException ex)
            {
                throw new InvalidOperationException($"Page {page.PageNum} image is not a decodable raster image: {ex.Message}", ex);
            }
            return (new UiGoalLoopImageInfo(mime, identified.Width, identified.Height, raw.LongLength), raw);
        }

        private static JsonDocument ParseStrictJsonObject(string? rawText, string source)
        {
            var stripped = UiGoalLoopProtocol.StripMarkdownFence(rawText ?? "").Trim();
            if (stripped.Length == 0)
                throw new InvalidDataException($"{source} returned an empty response.");
            JsonDocument doc;
            try
            {
                doc = JsonDocument.Parse(stripped);
            }
            catch (JsonException ex)
            {
                throw new InvalidDataException($"{source} returned invalid JSON: {ex.Message}", ex);
            }
            if (doc.RootElement.ValueKind != JsonValueKind.Object)
            {
                doc.Dispose();
                throw new InvalidDataException($"{source} must return a JSON object.");
            }
            return doc;
        }

        private static string RequireTextOrListField(JsonElement root, string field, string source)
        {
            if (!root.TryGetProperty(field, out var el))
                throw new InvalidDataException($"{source} JSON is missing required field '{field}'.");
            string val;
            if (el.ValueKind == JsonValueKind.String)
            {
                val = (el.GetString() ?? "").Trim();
            }
            else if (el.ValueKind == JsonValueKind.Array)
            {
                var lines = new List<string>();
                foreach (var item in el.EnumerateArray())
                {
                    if (item.ValueKind != JsonValueKind.String)
                        throw new InvalidDataException($"{source} field '{field}' array must contain only strings.");
                    var s = (item.GetString() ?? "").Trim();
                    if (s.Length > 0) lines.Add("- " + s);
                }
                val = string.Join("\n", lines);
            }
            else
            {
                throw new InvalidDataException($"{source} field '{field}' must be a non-empty string or string array.");
            }
            if (val.Length == 0)
                throw new InvalidDataException($"{source} returned empty required field '{field}'.");
            return val;
        }

        private static string OptionalTextField(JsonElement root, string field, string source)
        {
            if (!root.TryGetProperty(field, out var el) || el.ValueKind == JsonValueKind.Null)
                return "";
            if (el.ValueKind != JsonValueKind.String)
                throw new InvalidDataException($"{source} field '{field}' must be a string.");
            return (el.GetString() ?? "").Trim();
        }
    }
}
