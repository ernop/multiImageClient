#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace MultiImageClient
{
    // Verified provenance for a job whose prompt came from a saved text-model
    // rewrite exchange. GroupId links parallel Stage-1 Rewrite comparisons from
    // one run; GroupId is empty for standalone single-model rewrites.
    public sealed record UiJobRewrite(
        string ExchangeId,
        string Model,
        string SourcePrompt,
        string Instruction,
        bool Edited,
        string GroupId = "",
        int GroupIndex = 0,
        int GroupCount = 0);

    public static class DirectedPromptRewrite
    {
        public const string NeonModel = "gemini-4-neon";
        public const string OpusModel = "claude-opus-5-5";
        public const string SonnetModel = "claude-sonnet-5-5";
        public const string DefaultAdviceKey = ManagerCatalog.KeyGemini4Neon;
        public const string DefaultFleshOutPrimaryKey = ManagerCatalog.KeyGemini4Neon;
        public const string DefaultFleshOutSecondaryKey = ManagerCatalog.KeyClaudeOpus55;
        public const string DefaultCondenseKey = ManagerCatalog.KeyGemini4Neon;
        // Default two quick-button models for flesh-out; any model in
        // ManagerCatalog.All may be chosen locally in Settings (2026-11-19).
        public static readonly IReadOnlyList<string> Models = new[] { NeonModel, OpusModel };
        public const string AdviceModel = NeonModel;
        public const string Instruction =
            "Carefully consider the user's intent and flesh it out very well. "
            + "The replacement text will be sent to intelligent image-generation endpoints. "
            + "Develop one coherent, specific image prompt with rich, purposeful visual details. "
            + "Explore subject, action, setting, composition, spatial relationships, materials, color, lighting, and expressive details where relevant. "
            + "Preserve explicit constraints, names, counts, requested wording, style, and the central idea. "
            + "Resolve underspecified details creatively without contradicting the source or replacing its concept. "
            + "Use clear natural language suited to intelligent image models; avoid keyword piles and generic quality slogans. "
            + "Default to bright, clear normal daytime lighting unless the source explicitly requests darkness or another lighting condition. "
            + "Keep the composition readable and visually organized. "
            + "Return only the complete expanded prompt, without commentary or alternative proposals.";

        public const string StoryPageInstruction =
            "Develop this premise into a single detailed multi-panel visual story page (for example 4 to 6 clearly ordered panels in a readable comic grid). "
            + "Do not merely repeat abstract themes or narrate what characters are thinking. "
            + "Show character traits, conflict, humor, relationships, and change through concrete scenes, physical actions, body language, visual details, and turning points. "
            + "Use pithy, well-written captions, dialogue, and speech bubbles alongside purposeful cinematography, varied camera angles, consistent character appearance across panels, and a surprising, satisfying payoff in the final panel.";

        public static readonly IReadOnlyList<PromptInstructionPreset> BuiltinPresets = new[]
        {
            new PromptInstructionPreset("default", "Standard flesh-out (default)", ""),
            new PromptInstructionPreset("story-page", "Multi-panel story page (show, don't tell)", StoryPageInstruction),
        };

        // Condensing shortens the prompt only for selected targets over their
        // prompt limit. See docs/prompt-length-limits.md.
        public const string CondenseModel = NeonModel;
        public const string CondensePurpose = "condense";

        // Models count characters poorly, so the request aims 10% under the
        // budget. The server still rejects a reply over the budget.
        public static string CondenseInstruction(int budget, int sourceCharacters)
        {
            var aim = budget * 9 / 10;
            var percent = (int)Math.Round(100.0 * aim / sourceCharacters);
            return $"Condense this image-generation prompt to at most {budget:N0} characters. "
                + "Count every letter, space, punctuation mark, and line break. "
                + $"The source has {sourceCharacters:N0} characters. "
                + $"Aim for about {aim:N0} characters, about {percent}% of the source. "
                + "Keep everything that changes the image: subjects, names, counts, actions, positions, spatial relationships, setting, style, materials, colors, lighting, mood, and composition. "
                + "Keep requested on-image text word for word. "
                + "Remove repetition, filler, and wording that does not change the image. "
                + "Merge descriptions that overlap. "
                + "Do not add subjects, objects, or details. "
                + "Keep any lighting the source states. "
                + "If it states none, describe bright, clear daytime light in a few words. "
                + "Never make the scene dim, murky, or dark unless the source asks for that. "
                + "Return only the condensed prompt.";
        }

        private static readonly SemaphoreSlim Slots = new(8, 8);

        public static IDisposable? TryBeginSlot(out string problem)
        {
            if (!Slots.Wait(0))
            {
                problem = "Eight prompt rewrites are already running. Try again after one finishes.";
                return null;
            }
            problem = "";
            return new SlotLease();
        }

        private sealed class SlotLease : IDisposable
        {
            private int _released;
            public void Dispose()
            {
                if (Interlocked.Exchange(ref _released, 1) == 0)
                {
                    Slots.Release();
                }
            }
        }

        public static bool IsCancelledError(string? error)
            => !string.IsNullOrWhiteSpace(error)
                && error.Contains("was cancelled before", StringComparison.Ordinal);

        // Resolves either a ManagerCatalog key (e.g. "manager-gemini-4-neon")
        // or an exact provider model ID (e.g. "gemini-4-neon"). Returns null
        // for any unknown identifier.
        public static ManagerDefinition? ResolveModel(string? modelOrKey)
            => ManagerCatalog.FindByKeyOrModel(modelOrKey);

        public static string? AvailabilityProblem(string modelOrKey, Settings settings)
        {
            var definition = ResolveModel(modelOrKey);
            return definition == null
                ? "Unknown rewrite model."
                : ManagerCatalog.DescribeAvailabilityProblem(definition, settings);
        }

        public static async Task<ClaudePromptAdviceResult> RewriteAsync(
            string modelOrKey,
            string instruction,
            string prompt,
            Settings settings,
            CancellationToken ct,
            bool slotAlreadyHeld = false)
        {
            var definition = ResolveModel(modelOrKey)
                ?? throw new InvalidOperationException("Unknown rewrite model.");
            var problem = ManagerCatalog.DescribeAvailabilityProblem(definition, settings);
            if (problem != null) throw new InvalidOperationException(problem);
            IDisposable? slotLease = null;
            if (!slotAlreadyHeld)
            {
                slotLease = TryBeginSlot(out var busy);
                if (slotLease == null) throw new InvalidOperationException(busy);
            }
            var wire = ClaudeService.BuildPromptAdviceWirePrompt(instruction, prompt);
            var raw = "";
            try
            {
                var client = ManagerCatalog.Build(definition, settings, expectJson: false);
                var reply = await client.CompleteAsync(
                    ClaudeService.PromptAdviceSystemPrompt,
                    new[] { new ManagerChatMessage { Role = "user", Text = wire } },
                    ct);
                raw = reply.RawResponse;
                var replacement = ValidateReply(reply);
                return new ClaudePromptAdviceResult
                {
                    Model = definition.Model,
                    WirePrompt = wire,
                    RawResponse = raw,
                    ResultPrompt = replacement,
                };
            }
            catch (Exception ex)
            {
                return new ClaudePromptAdviceResult
                {
                    Model = definition.Model,
                    WirePrompt = wire,
                    RawResponse = raw,
                    Error = ct.IsCancellationRequested
                        ? $"The rewrite was cancelled before {definition.Label} replied."
                        : ex.Message,
                };
            }
            finally { slotLease?.Dispose(); }
        }

        public static string ValidateReply(ManagerChatReply reply)
        {
            if (reply == null) throw new InvalidDataException("The rewrite returned no reply.");
            if (!string.IsNullOrWhiteSpace(reply.ProviderStop))
                throw new InvalidDataException($"The rewrite did not finish ({reply.ProviderStop}).");
            var text = reply.Text;
            if (string.IsNullOrWhiteSpace(text) || text.Length > 100_000)
                throw new InvalidDataException("The replacement must contain between 1 and 100,000 characters.");
            return text;
        }

        public const int MaxRewriteGroupWriters = 32;

        public static bool IsValidRewriteGroupId(string groupId)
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

        public static UiJobRewrite ValidateJobRewrite(UiJobRewrite rewrite)
        {
            if (string.IsNullOrWhiteSpace(rewrite.ExchangeId)
                || rewrite.ExchangeId.Length > 80
                || string.IsNullOrWhiteSpace(rewrite.Model)
                || rewrite.Model.Length > 120
                || string.IsNullOrWhiteSpace(rewrite.SourcePrompt)
                || rewrite.SourcePrompt.Length > 100_000
                || (rewrite.Instruction?.Length ?? 0) > 4_000)
            {
                throw new InvalidDataException(
                    $"Rewrite metadata is invalid for exchange '{rewrite.ExchangeId}'.");
            }
            if (string.IsNullOrEmpty(rewrite.GroupId))
            {
                if (rewrite.GroupIndex != 0 || rewrite.GroupCount != 0)
                {
                    throw new InvalidDataException(
                        "Rewrite group index and count require a rewrite group id.");
                }
            }
            else
            {
                if (!IsValidRewriteGroupId(rewrite.GroupId)
                    || rewrite.GroupCount < 2
                    || rewrite.GroupCount > MaxRewriteGroupWriters
                    || rewrite.GroupIndex < 1
                    || rewrite.GroupIndex > rewrite.GroupCount)
                {
                    throw new InvalidDataException(
                        $"Rewrite group metadata is invalid: group '{rewrite.GroupId}', slot {rewrite.GroupIndex} of {rewrite.GroupCount}.");
                }
            }
            return rewrite;
        }

        public static UiJobRewrite ResolveJobRewrite(
            string exchangeId,
            string submittedPrompt,
            string groupId,
            int groupIndex,
            int groupCount,
            Func<string, UiClaudePromptExchangeRecord?> readExchange)
        {
            var exchange = readExchange(exchangeId)
                ?? throw new InvalidDataException($"Rewrite {exchangeId} is not one of your saved prompt versions.");
            if (exchange.Purpose.Length > 0
                || string.Equals(exchange.Model, "restore", StringComparison.Ordinal))
            {
                throw new InvalidDataException($"Saved prompt version {exchangeId} is not a prompt rewrite.");
            }
            if (!string.Equals(exchange.Status, "succeeded", StringComparison.Ordinal))
            {
                throw new InvalidDataException($"Rewrite {exchangeId} did not complete.");
            }
            var sourcePrompt = UiJobRunner.PromptFromFormField(exchange.OriginalPrompt);
            var resultPrompt = UiJobRunner.PromptFromFormField(exchange.ResultPrompt);
            if (sourcePrompt.Length == 0 || resultPrompt.Length == 0)
            {
                throw new InvalidDataException($"Rewrite {exchangeId} is missing its recorded prompt text.");
            }
            var rawInstruction = (exchange.Instruction ?? "").Trim();
            var customInstruction = string.Equals(rawInstruction, Instruction, StringComparison.Ordinal)
                ? ""
                : rawInstruction;
            var edited = !string.Equals(submittedPrompt, resultPrompt, StringComparison.Ordinal);
            return ValidateJobRewrite(new UiJobRewrite(
                exchange.Id,
                exchange.Model,
                sourcePrompt,
                customInstruction,
                edited,
                groupId,
                groupIndex,
                groupCount));
        }

        public static string ModelLabel(string model)
            => ManagerCatalog.All.FirstOrDefault(entry => entry.Model == model)?.Label ?? model;

        public static object? ToMetadata(UiJobRewrite? rewrite) => rewrite == null ? null : new
        {
            exchangeId = rewrite.ExchangeId,
            model = rewrite.Model,
            modelLabel = ModelLabel(rewrite.Model),
            sourcePrompt = rewrite.SourcePrompt,
            instruction = rewrite.Instruction,
            edited = rewrite.Edited,
            groupId = rewrite.GroupId,
            groupIndex = rewrite.GroupIndex,
            groupCount = rewrite.GroupCount,
        };

        public static string FormatContactSheetPrompt(
            string renderedPrompt,
            UiJobRewrite rewrite,
            IReadOnlyList<string> generatorKeys)
        {
            var writer = ModelLabel(rewrite.Model);
            var writerWithEdit = rewrite.Edited ? $"{writer} (edited)" : writer;
            var endpoints = generatorKeys.Count > 0
                ? string.Join(", ", generatorKeys.Select(GeneratorPresentation.UiDisplayName))
                : "image endpoints";
            var sb = new StringBuilder();
            sb.Append($"Process: User prompt => Rewritten by {writerWithEdit} => {endpoints}");
            sb.Append("\n\n1. User prompt:\n");
            sb.Append(rewrite.SourcePrompt);
            if (!string.IsNullOrWhiteSpace(rewrite.Instruction))
            {
                sb.Append("\n\nEditing instruction:\n");
                sb.Append(rewrite.Instruction);
            }
            sb.Append($"\n\n2. Rewritten prompt ({writerWithEdit}):\n");
            sb.Append(renderedPrompt);
            return sb.ToString();
        }
    }
}
