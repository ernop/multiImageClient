using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using MultiImageClient;
using Xunit;

namespace MultiImageClient.Tests;

public sealed class RewriteVisualLoopTests
{
    private sealed class FakeChatClient : IManagerChatClient
    {
        private readonly Func<string, IReadOnlyList<ManagerChatMessage>, Task<ManagerChatReply>> _handler;
        public string Model { get; }

        public FakeChatClient(string model, Func<string, IReadOnlyList<ManagerChatMessage>, Task<ManagerChatReply>> handler)
        {
            Model = model;
            _handler = handler;
        }

        public Task<ManagerChatReply> CompleteAsync(
            string systemPrompt,
            IReadOnlyList<ManagerChatMessage> history,
            CancellationToken ct = default)
            => _handler(systemPrompt, history);
    }

    private static readonly byte[] TinyPng =
        Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==");

    private static ManagerChatReply MakeReply(string model, string text, int inTok = 300, int outTok = 80) => new()
    {
        Text = text,
        Model = model,
        InputTokens = inTok,
        OutputTokens = outTok,
        RequestBytes = 100,
        Ms = 10,
        ProviderReasoning = "",
        RawResponse = "{}",
        RedactedRequest = "{}",
    };

    [Fact]
    public void ValidateRequest_RejectsBadInputsAndAcceptsValidPlan()
    {
        var settings = new Settings
        {
            GoogleGeminiApiKey = "g-key",
            AnthropicApiKey = "c-key",
            OpenAIApiKey = "o-key",
        };

        Assert.False(RewriteVisualLoop.ValidateRequest(
            new RewriteVisualRequest(ManagerCatalog.KeyGemini4Neon, "", "", "ernie", 2, UiJobRunner.KeyGpt26Sunburst, "auto", new[] { ManagerCatalog.KeyClaudeOpus55 }),
            settings, null).Ok);

        Assert.False(RewriteVisualLoop.ValidateRequest(
            new RewriteVisualRequest(ManagerCatalog.KeyGemini4Neon, "A lighthouse keeper", "", "ernie", 0, UiJobRunner.KeyGpt26Sunburst, "auto", new[] { ManagerCatalog.KeyClaudeOpus55 }),
            settings, null).Ok);

        Assert.False(RewriteVisualLoop.ValidateRequest(
            new RewriteVisualRequest(ManagerCatalog.KeyGemini4Neon, "A lighthouse keeper", "", "ernie", 2, UiJobRunner.KeyGpt26Sunburst, "auto", Array.Empty<string>()),
            settings, null).Ok);

        var (ok, plan, errCode, errMsg) = RewriteVisualLoop.ValidateRequest(
            new RewriteVisualRequest(
                ManagerCatalog.KeyGemini4Neon,
                "A lighthouse keeper signaling a submarine",
                "",
                "ernie",
                3,
                UiJobRunner.KeyGpt26Sunburst,
                "16:9",
                new[] { ManagerCatalog.KeyClaudeOpus55 },
                TestInitialPromptDirectly: true),
            settings, null);
        Assert.True(ok, $"{errCode}: {errMsg}");
        Assert.NotNull(plan);
        Assert.Equal(3, plan!.MaxRounds);
        Assert.True(plan.TestInitialPromptDirectly);
        Assert.Equal(RewriteVisualLoop.DefaultNaiveViewerPrompt, plan.NaiveViewerPrompt);
    }

    [Fact]
    public async Task ExecuteAsync_UsesZeroLeakageNaiveViewerTrajectoryMemoryAndConvergesOnRound2()
    {
        var settings = new Settings
        {
            GoogleGeminiApiKey = "g-key",
            AnthropicApiKey = "c-key",
            OpenAIApiKey = "o-key",
        };
        var userGoal = "A clockmaker accidentally freezing time in a crowded railway station while a single pigeon keeps flying.";
        var (ok, plan, errCode, errMsg) = RewriteVisualLoop.ValidateRequest(
            new RewriteVisualRequest(
                Model: ManagerCatalog.KeyGemini4Neon,
                Prompt: userGoal,
                Instruction: "",
                User: "ernie",
                MaxRounds: 4,
                DraftGenerator: UiJobRunner.KeyGpt26Sunburst,
                Shape: "16:9",
                ReviewerModels: new[] { ManagerCatalog.KeyClaudeOpus55 }),
            settings,
            null);
        Assert.True(ok, $"{errCode}: {errMsg}");

        var session = new RewriteVisualSessionState("ex-vis-1", "ernie", plan!, 1_700_000_000_000L);
        var renderedPrompts = new List<string>();
        var designerCallCount = 0;
        var naiveViewerCalls = 0;
        var r2SawTrajectory = false;
        var r2ImageCount = 0;

        IManagerChatClient FakeFactory(ManagerDefinition def, bool expectJson) => new FakeChatClient(def.Model, async (sys, history) =>
        {
            var msg = history.Single();
            if (def.Key == ManagerCatalog.KeyClaudeOpus55)
            {
                naiveViewerCalls++;
                // Strictly zero leakage: no user goal, no prompt, no test framing, plain prose (expectJson=false).
                Assert.False(expectJson);
                Assert.DoesNotContain("clockmaker", msg.Text, StringComparison.OrdinalIgnoreCase);
                Assert.DoesNotContain("pigeon", msg.Text, StringComparison.OrdinalIgnoreCase);
                Assert.DoesNotContain("test", msg.Text, StringComparison.OrdinalIgnoreCase);
                Assert.DoesNotContain("test", sys, StringComparison.OrdinalIgnoreCase);
                Assert.Single(msg.Images);
                var imgPayload = await msg.Images[0].Load(CancellationToken.None);
                Assert.Equal("image/png", imgPayload.Mime);

                var replyText = naiveViewerCalls == 1
                    ? "A busy vintage train station with people standing around a man holding a pocket watch."
                    : "Everyone in a grand train station is frozen mid-stride with spilled coffee hanging in midair while a clockmaker stares at his glowing watch and one pigeon flies past in motion blur.";
                return MakeReply(def.Model, replyText, 500, 80);
            }

            designerCallCount++;
            Assert.True(expectJson);
            if (designerCallCount == 1)
            {
                // Step 0: separates DesignBrief from executable render_prompt.
                return MakeReply(def.Model, JsonSerializer.Serialize(new
                {
                    design_brief = new
                    {
                        communication_goal = "Convey that a clockmaker accidentally froze time in a crowded station while one pigeon stays unfrozen.",
                        essential_beats = new[]
                        {
                            new { id = "frozen_time", meaning = "Commuters and spilled liquids are visibly frozen mid-motion" },
                            new { id = "flying_pigeon", meaning = "A single pigeon still flies freely across the hall" },
                        },
                        supporting_beats = new[] { "Grand vaulted railway concourse" },
                        emotional_intent = new[] { "stunned surprise", "magical stillness" },
                        visual_strategy = "Contrast frozen mid-air motion with one crisp motion-blurred bird.",
                    },
                    render_prompt = "Initial draft prompt: a clockmaker in a vintage train station holding a brass watch.",
                }), 200, 90);
            }

            if (designerCallCount == 2)
            {
                Assert.Single(msg.Images);
                return MakeReply(def.Model, JsonSerializer.Serialize(new
                {
                    comparison = "Viewer saw the station and watch, but missed that time is frozen and saw no flying pigeon.",
                    landed = "Train station setting and clockmaker with watch.",
                    gaps = "Frozen motion cues and flying pigeon were missing.",
                    communication_outcome = "weak",
                    converged = false,
                    stop_reason = "continue",
                    preferred_round = 1,
                    preferred_reason = "Only round so far.",
                    revision_type = "replace_visual_device",
                    hypothesis = "Replacing static crowd with mid-stride frozen commuters and suspended coffee plus motion-blurred pigeon will make frozen time unmistakable.",
                    beat_assessments = new[]
                    {
                        new { beat = "frozen_time", status = "missing", evidence = "Viewer described people simply standing around." },
                        new { beat = "flying_pigeon", status = "missing", evidence = "No bird mentioned." },
                    },
                    next_prompt = "Revised prompt: commuters frozen mid-stride with coffee droplets suspended in midair around a stunned clockmaker holding a glowing brass watch, while a single pigeon cuts across the hall with motion-blurred wings.",
                }), 700, 160);
            }

            // Round 2 comparison MUST receive prior trajectory summary AND 2 images (best prior R1 draft + current R2 draft).
            r2SawTrajectory = msg.Text.Contains("PRIOR TRAJECTORY", StringComparison.Ordinal);
            r2ImageCount = msg.Images.Count;
            return MakeReply(def.Model, JsonSerializer.Serialize(new
            {
                comparison = "Viewer clearly took away both frozen time and the lone flying pigeon.",
                landed = "Frozen commuters, suspended coffee, stunned clockmaker, flying pigeon.",
                gaps = "None",
                communication_outcome = "strong",
                converged = true,
                stop_reason = "target_met",
                preferred_round = 2,
                preferred_reason = "Both essential beats landed unambiguously.",
                revision_type = "keep_best",
                hypothesis = "Target met cleanly.",
                beat_assessments = new[]
                {
                    new { beat = "frozen_time", status = "landed", evidence = "Viewer saw frozen commuters and midair coffee." },
                    new { beat = "flying_pigeon", status = "landed", evidence = "Viewer saw single pigeon flying in motion blur." },
                },
                next_prompt = "Revised prompt: commuters frozen mid-stride with coffee droplets suspended in midair around a stunned clockmaker holding a glowing brass watch, while a single pigeon cuts across the hall with motion-blurred wings.",
            }), 750, 140);
        });

        var result = await RewriteVisualLoop.ExecuteAsync(
            plan!,
            settings,
            session,
            (prompt, roundNum, _) =>
            {
                renderedPrompts.Add(prompt);
                return Task.FromResult(new RewriteVisualDraftResult(
                    JobId: $"job-draft-{roundNum}",
                    ImageUrl: $"/api/jobs/job-draft-{roundNum}/images/gpt26-sunburst/0",
                    ThumbUrl: $"/api/jobs/job-draft-{roundNum}/images/gpt26-sunburst/0?thumb=1",
                    Size: "1536x864",
                    Width: 1536,
                    Height: 864,
                    CostUsd: 0.03,
                    ImageInfo: new UiGoalLoopImageInfo("image/png", 1, 1, TinyPng.Length),
                    RawBytes: TinyPng));
            },
            clientFactory: FakeFactory);

        Assert.True(result.Converged);
        Assert.Equal(2, result.SelectedRound);
        Assert.Equal("strong", result.CommunicationOutcome);
        Assert.Equal("target_met", result.StopReason);
        Assert.Equal("", result.SuggestedUntestedPrompt);
        Assert.Equal(2, result.Rounds.Count); // Stopped early instead of running all 4 rounds!
        Assert.Equal(2, renderedPrompts.Count);
        Assert.True(r2SawTrajectory);
        Assert.Equal(2, r2ImageCount);
        Assert.NotNull(result.DesignBrief);
        Assert.Contains("Initial draft prompt", result.Rounds[0].PromptBefore, StringComparison.Ordinal);
        Assert.Contains("motion-blurred wings", result.Rounds[0].PromptAfter, StringComparison.Ordinal);
        Assert.Contains("motion-blurred wings", result.FinalPrompt, StringComparison.Ordinal);
        Assert.Equal("succeeded", session.Status);

        // Verify DirectedPromptRewrite.ResolveJobRewrite accepts rewrite-visual provenance
        var resolved = DirectedPromptRewrite.ResolveJobRewrite(
            "ex-vis-1",
            result.FinalPrompt,
            "",
            0,
            0,
            _ => new UiClaudePromptExchangeRecord
            {
                Id = "ex-vis-1",
                Model = plan!.Designer.Model,
                Purpose = RewriteVisualLoop.Purpose,
                Status = "succeeded",
                OriginalPrompt = userGoal,
                ResultPrompt = result.FinalPrompt,
                Instruction = DirectedPromptRewrite.Instruction,
            });
        Assert.Equal("ex-vis-1", resolved.ExchangeId);
        Assert.False(resolved.Edited);
        Assert.True(resolved.IsVisualTest);
    }

    [Fact]
    public async Task ExecuteAsync_DirectModeTestsUserPromptFirstAndSelectsBestTestedRoundOnRegression()
    {
        var settings = new Settings
        {
            GoogleGeminiApiKey = "g-key",
            AnthropicApiKey = "c-key",
            OpenAIApiKey = "o-key",
        };
        var exactUserPrompt = "A quiet boy watching a tiny stray kitten sleep inside his bicycle basket under warm porch light.";
        var (ok, plan, errCode, errMsg) = RewriteVisualLoop.ValidateRequest(
            new RewriteVisualRequest(
                Model: ManagerCatalog.KeyGemini4Neon,
                Prompt: exactUserPrompt,
                Instruction: "",
                User: "ernie",
                MaxRounds: 2,
                DraftGenerator: UiJobRunner.KeyGpt26Sunburst,
                Shape: "3:2",
                ReviewerModels: new[] { ManagerCatalog.KeyClaudeOpus55 },
                TestInitialPromptDirectly: true),
            settings,
            null);
        Assert.True(ok, $"{errCode}: {errMsg}");

        var renderedPrompts = new List<string>();
        var designerCalls = 0;

        IManagerChatClient FakeFactory(ManagerDefinition def, bool expectJson) => new FakeChatClient(def.Model, (sys, history) =>
        {
            if (def.Key == ManagerCatalog.KeyClaudeOpus55)
            {
                return Task.FromResult(MakeReply(def.Model, "A boy looks warmly at a kitten curled in a bicycle basket on a porch."));
            }
            designerCalls++;
            if (designerCalls == 1)
            {
                // Round 1 compare: tries an R2 variation
                return Task.FromResult(MakeReply(def.Model, JsonSerializer.Serialize(new
                {
                    comparison = "Mood landed nicely; trying a slightly closer composition.",
                    landed = "Boy, kitten, basket, porch light.",
                    gaps = "Trying closer emotional framing.",
                    communication_outcome = "substantial",
                    converged = false,
                    stop_reason = "continue",
                    preferred_round = 1,
                    preferred_reason = "R1 already reads clearly.",
                    revision_type = "recompose",
                    hypothesis = "Closer framing may heighten tenderness.",
                    next_prompt = "Over-complicated R2 prompt with three extra props and crowded background.",
                })));
            }
            // Round 2 regressed: designer picks preferred_round=1 and proposes an untested R3 thought
            return Task.FromResult(MakeReply(def.Model, JsonSerializer.Serialize(new
            {
                comparison = "R2 became crowded; R1 communicated the quiet moment better.",
                landed = "Kitten still visible.",
                gaps = "Extra props distracted from the boy's expression.",
                communication_outcome = "partial",
                converged = false,
                stop_reason = "diminishing_returns",
                preferred_round = 1,
                preferred_reason = "R1 was cleaner and landed better with the blind viewer.",
                revision_type = "keep_best",
                hypothesis = "Keep R1.",
                next_prompt = "Untested R3 idea that must NOT replace the tested R1 winner.",
            })));
        });

        var result = await RewriteVisualLoop.ExecuteAsync(
            plan!,
            settings,
            null,
            (prompt, roundNum, _) =>
            {
                renderedPrompts.Add(prompt);
                return Task.FromResult(new RewriteVisualDraftResult(
                    JobId: $"direct-draft-{roundNum}",
                    ImageUrl: $"/api/jobs/direct-draft-{roundNum}/images/gpt26-sunburst/0",
                    ThumbUrl: $"/api/jobs/direct-draft-{roundNum}/images/gpt26-sunburst/0?thumb=1",
                    Size: "1536x1024",
                    Width: 1536,
                    Height: 1024,
                    CostUsd: 0.02,
                    ImageInfo: new UiGoalLoopImageInfo("image/png", 1, 1, TinyPng.Length),
                    RawBytes: TinyPng));
            },
            clientFactory: FakeFactory);

        // Step 0 was skipped: Round 1 rendered the user's exact prompt verbatim!
        Assert.Equal(2, renderedPrompts.Count);
        Assert.Equal(exactUserPrompt, renderedPrompts[0]);
        Assert.Equal(2, designerCalls); // Only R1 compare + R2 compare (no Step 0 call)
        // Best-tested-candidate invariant: FinalPrompt MUST be R1's tested prompt, NOT R2 and NOT the untested R3 idea!
        Assert.Equal(1, result.SelectedRound);
        Assert.Equal(exactUserPrompt, result.FinalPrompt);
        Assert.Contains("Untested R3 idea", result.SuggestedUntestedPrompt, StringComparison.Ordinal);
    }

    [Fact]
    public async Task ExecuteAsync_PassesAttachedInputImagesToDesignerOnlyAndKeepsNaiveViewerBlind()
    {
        var settings = new Settings
        {
            GoogleGeminiApiKey = "g-key",
            AnthropicApiKey = "c-key",
            OpenAIApiKey = "o-key",
        };
        var attachedInput = new RewriteVisualInputImage(
            Path: "/tmp/source-sign.png",
            Info: new UiGoalLoopImageInfo("image/png", 1, 1, TinyPng.Length),
            RawBytes: TinyPng,
            Width: 1,
            Height: 1);

        // Text-only draft maker must be rejected when input images are attached.
        var textOnlyTarget = UiTargetCatalog.All.FirstOrDefault(t => t.Kind == UiTargetKind.Image && !t.ImageCapable);
        if (textOnlyTarget != null)
        {
            var rej = RewriteVisualLoop.ValidateRequest(
                new RewriteVisualRequest(
                    Model: ManagerCatalog.KeyGemini4Neon,
                    Prompt: "Edit the attached sign",
                    Instruction: "",
                    User: "ernie",
                    MaxRounds: 2,
                    DraftGenerator: textOnlyTarget.Key,
                    Shape: "auto",
                    ReviewerModels: new[] { ManagerCatalog.KeyClaudeOpus55 }),
                settings,
                null,
                new[] { attachedInput });
            Assert.False(rej.Ok);
            Assert.Equal("draft_generator_text_only", rej.ErrorCode);
        }

        var (ok, plan, errCode, errMsg) = RewriteVisualLoop.ValidateRequest(
            new RewriteVisualRequest(
                Model: ManagerCatalog.KeyGemini4Neon,
                Prompt: "Change the attached sign to reverse the blame.",
                Instruction: "",
                User: "ernie",
                MaxRounds: 2,
                DraftGenerator: UiJobRunner.KeyGpt26Sunburst,
                Shape: "auto",
                ReviewerModels: new[] { ManagerCatalog.KeyClaudeOpus55 }),
            settings,
            null,
            new[] { attachedInput });
        Assert.True(ok, $"{errCode}: {errMsg}");
        Assert.Single(plan!.InputImages!);

        var initImagesSeen = 0;
        var viewerImagesSeen = 0;
        var compareImagesSeen = 0;
        var designerCall = 0;
        IManagerChatClient FakeFactory(ManagerDefinition def, bool expectJson) => new FakeChatClient(def.Model, (sys, history) =>
        {
            var msg = history.Single();
            if (def.Key == ManagerCatalog.KeyClaudeOpus55)
            {
                viewerImagesSeen = msg.Images.Count;
                Assert.Single(msg.Images); // ONLY the rendered draft, NEVER the original input!
                return Task.FromResult(MakeReply(def.Model, "A street sign with handwritten text reversing the warning."));
            }
            designerCall++;
            if (designerCall == 1)
            {
                initImagesSeen = msg.Images.Count;
                Assert.Contains("original source input image", msg.Text, StringComparison.OrdinalIgnoreCase);
                return Task.FromResult(MakeReply(def.Model, JsonSerializer.Serialize(new
                {
                    design_brief = new
                    {
                        communication_goal = "Reverse the warning sign cleanly.",
                        essential_beats = new[] { new { id = "reversed_sign", meaning = "Sign blames the original author" } },
                        supporting_beats = Array.Empty<string>(),
                        emotional_intent = new[] { "dry humor" },
                        visual_strategy = "Keep exact post and wall, replace text naturally.",
                    },
                    render_prompt = "Edit the attached sign keeping its exact post and wall.",
                })));
            }
            compareImagesSeen = msg.Images.Count; // 1 original input + 1 draft = 2 images!
            Assert.Contains("ORIGINAL source input image", msg.Text, StringComparison.Ordinal);
            return Task.FromResult(MakeReply(def.Model, JsonSerializer.Serialize(new
            {
                comparison = "Viewer understood the reversed sign.",
                landed = "Reversed warning.",
                gaps = "None",
                communication_outcome = "strong",
                converged = true,
                stop_reason = "target_met",
                preferred_round = 1,
                preferred_reason = "Clear on first draft.",
                revision_type = "keep_best",
                hypothesis = "Done.",
                next_prompt = "Edit the attached sign keeping its exact post and wall.",
            })));
        });

        var result = await RewriteVisualLoop.ExecuteAsync(
            plan,
            settings,
            null,
            (prompt, roundNum, _) => Task.FromResult(new RewriteVisualDraftResult(
                JobId: $"draft-{roundNum}",
                ImageUrl: $"/api/jobs/draft-{roundNum}/images/gpt26-sunburst/0",
                ThumbUrl: $"/api/jobs/draft-{roundNum}/images/gpt26-sunburst/0?thumb=1",
                Size: "1024x1024",
                Width: 1024,
                Height: 1024,
                CostUsd: 0.02,
                ImageInfo: new UiGoalLoopImageInfo("image/png", 1, 1, TinyPng.Length),
                RawBytes: TinyPng)),
            clientFactory: FakeFactory);

        Assert.True(result.Converged);
        Assert.Single(result.Rounds);
        Assert.Equal(1, initImagesSeen);
        Assert.Equal(1, viewerImagesSeen);
        Assert.Equal(2, compareImagesSeen);
    }

    [Fact]
    public async Task DesignerRetrospectiveRunner_BuildsEvidenceAndParsesCandidReview()
    {
        var settings = new Settings { GoogleGeminiApiKey = "g-key" };
        var designer = ManagerCatalog.All.Single(m => m.Key == ManagerCatalog.KeyGemini4Neon);
        var info = new UiGoalLoopImageInfo("image/png", 1, 1, TinyPng.Length);

        var evidence = new DesignerRetrospectiveEvidence(
            JobId: "job-final-1",
            ExchangeId: "ex-1",
            OriginalDesigner: designer,
            Reviewer: designer,
            OriginalPrompt: "Make the boy's quiet dream about getting a kitten feel emotional without spelling it out.",
            Instruction: "",
            SelectedTestedPrompt: "A boy at his bedroom window imagining a kitten curled beside his lamp.",
            SelectedRound: 2,
            FinalSubmittedPrompt: "A boy at his bedroom window imagining a kitten curled beside his lamp.",
            UserEditedFinalPrompt: false,
            DesignBriefSummary: "Communication goal: show unspoken longing for a kitten.",
            StopReason: "target_met",
            CommunicationOutcome: "strong",
            DraftCostUsd: 0.09,
            FinalRenderCostUsd: 0.24,
            InputImages: new[] { new RewriteVisualInputImage("/tmp/in.png", info, TinyPng, 1, 1) },
            Drafts: new[]
            {
                new DesignerRetrospectiveDraftSnapshot(1, "d1", "GPT Image 2.6 Sunburst", "Short R1 prompt.", 3, "Missed emotion.", "Bedroom.", "No kitten cue.", "weak", "recompose", "Add kitten cue.", 1, new[] { ("Opus 5.5", "A boy by a window.") }, info, TinyPng),
                new DesignerRetrospectiveDraftSnapshot(2, "d2", "GPT Image 2.6 Sunburst", "A boy at his bedroom window imagining a kitten curled beside his lamp.", 12, "Landed clearly.", "Longing and kitten.", "None", "strong", "keep_best", "Keep R2.", 2, new[] { ("Opus 5.5", "A boy wistfully picturing a kitten in his room.") }, info, TinyPng),
            },
            FinalImages: new[]
            {
                new DesignerRetrospectiveFinalImage(UiJobRunner.KeyGpt26Flare, "GPT Image 2.6 Flare", 0, "/api/jobs/job-final-1/images/gpt26-flare/0", "/api/jobs/job-final-1/images/gpt26-flare/0?thumb=1", "1536x1024", 0.12, "A boy at his bedroom window imagining a kitten curled beside his lamp.", false, info, TinyPng),
            },
            FailedMakers: new[] { (UiJobRunner.KeyGoogle3, "Nano Banana 3", "Temporary provider timeout") });

        var (promptText, attached, inspectedDrafts, inspectedFinals) = DesignerRetrospectiveRunner.BuildPromptAndImages(evidence);
        Assert.Equal(4, attached.Count); // 1 input + 1 final + 2 drafts
        Assert.Equal(2, inspectedDrafts);
        Assert.Equal(1, inspectedFinals);
        Assert.Contains("NOT blind-tested", promptText, StringComparison.Ordinal);
        Assert.Contains("<naive_viewer_observation", promptText, StringComparison.Ordinal);
        Assert.Contains("Temporary provider timeout", promptText, StringComparison.Ordinal);

        IManagerChatClient FakeFactory(ManagerDefinition def, bool expectJson) => new FakeChatClient(def.Model, (sys, history) =>
        {
            Assert.True(expectJson);
            Assert.Equal(4, history.Single().Images.Count);
            return Task.FromResult(MakeReply(def.Model, JsonSerializer.Serialize(new
            {
                headline = "Round 2 fixed the missing kitten cue, though the prompt could be tightened.",
                verdict = new
                {
                    communication = "strong",
                    development_value = "high",
                    transfer = "consistent",
                    summary = "Blind testing exposed the missing visual cue on R1 and the R2 redesign carried over cleanly to the final render.",
                    evidence_limitations = new[] { "Final image was reviewed by the original designer, not blind-tested." },
                },
                what_worked = new[] { new { observation = "Warm window light framed the boy's focus.", significance = "Anchored the emotional tone.", evidence_refs = new[] { "R2", "Final: GPT Image 2.6 Flare" } } },
                what_failed = new[] { new { observation = "R1 omitted any tangible sign of the kitten.", significance = "Left blind viewer with a generic bedroom scene.", evidence_refs = new[] { "R1" } } },
                trajectory_review = new
                {
                    best_draft_round = 2,
                    most_useful_change = "Adding the visible imagined kitten cue.",
                    least_useful_change = "None",
                    unnecessary_complexity = "Extra desk clutter could be trimmed.",
                    feedback_reading_critique = "Accurately diagnosed the missing subject.",
                    prompt_writing_critique = "Keep future R1 prompts grounded in one unmistakable visual anchor.",
                },
                final_image_reviews = new[]
                {
                    new { maker_key = UiJobRunner.KeyGpt26Flare, maker_label = "GPT Image 2.6 Flare", communication = "strong", strongest_aspect = "Expression and warm lighting", principal_problem = "Slight background clutter", prompt_adherence = "Followed framing closely" },
                },
                alternative_strategies = new[]
                {
                    new
                    {
                        title = "Minimalist single-anchor version",
                        level = "simplify",
                        strategy = "Strip background props so only the boy and his chalk sketch of a kitten remain.",
                        intended_improvement = "Even faster emotional read.",
                        possible_tradeoffs = new[] { "Less environmental richness" },
                        prompt = "A quiet boy at dusk tracing a tiny kitten on a fogged bedroom windowpane.",
                    },
                },
                recommended_next_action = new { action = "keep", explanation = "The final render hits the emotional brief cleanly." },
            }), 1200, 400));
        });

        var (resultJson, costUsd) = await DesignerRetrospectiveRunner.ExecuteAsync(evidence, settings, clientFactory: FakeFactory);
        Assert.True(costUsd >= 0);
        using var doc = JsonDocument.Parse(resultJson);
        var root = doc.RootElement;
        Assert.Equal("Round 2 fixed the missing kitten cue, though the prompt could be tightened.", root.GetProperty("headline").GetString());
        Assert.Equal("strong", root.GetProperty("verdict").GetProperty("communication").GetString());
        Assert.False(root.GetProperty("stats").GetProperty("finalImagesBlindTested").GetBoolean());
        Assert.Equal(4.0, root.GetProperty("stats").GetProperty("promptGrowthRatio").GetDouble());
        Assert.False(root.GetProperty("alternativeStrategies")[0].GetProperty("tested").GetBoolean());
    }

    [Fact]
    public void UiCommunityStore_JobRetrospectivesAreAtomicIdempotentAndRecoverable()
    {
        var tempRoot = Path.Combine(Path.GetTempPath(), $"mic-retro-store-{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempRoot);
        try
        {
            var store = new UiCommunityStore(new Settings
            {
                ImageDownloadBaseFolder = tempRoot,
                UiCommunityDbPath = Path.Combine(tempRoot, "community.sqlite3"),
            });

            Assert.Null(store.GetJobRetrospective("job-1"));

            var (started1, rec1) = store.TryStartJobRetrospective("job-1", "ex-1", "gemini-4-neon", "gemini-4-neon", 1000L);
            Assert.True(started1);
            Assert.Equal("pending", rec1.Status);

            // Second concurrent attempt while pending must NOT start a duplicate!
            var (started2, rec2) = store.TryStartJobRetrospective("job-1", "ex-1", "gemini-4-neon", "gemini-4-neon", 1005L, force: true);
            Assert.False(started2);
            Assert.Equal("pending", rec2.Status);

            // Complete cleanly
            store.CompleteJobRetrospective("job-1", "{\"headline\":\"Solid\"}", "", 0.042, 2000L);
            var loaded = store.GetJobRetrospective("job-1");
            Assert.NotNull(loaded);
            Assert.Equal("succeeded", loaded!.Status);
            Assert.Equal(0.042, loaded.CostUsd, 6);

            // Non-forced call on succeeded must stay idempotent
            var (started3, _) = store.TryStartJobRetrospective("job-1", "ex-1", "gemini-4-neon", "gemini-4-neon", 2100L, force: false);
            Assert.False(started3);

            // Forced re-run transitions cleanly back to pending
            var (started4, rec4) = store.TryStartJobRetrospective("job-1", "ex-1", "gemini-4-neon", "gemini-4-neon", 2200L, force: true);
            Assert.True(started4);
            Assert.Equal("pending", rec4.Status);

            // Server restart recovery fails abandoned pending retrospectives
            var recovered = store.FailAbandonedPendingRetrospectives(2500L, "Server restarted.");
            Assert.Equal(1, recovered);
            var afterRestart = store.GetJobRetrospective("job-1");
            Assert.Equal("failed", afterRestart!.Status);
            Assert.Equal("Server restarted.", afterRestart.Error);
        }
        finally
        {
            try { Directory.Delete(tempRoot, recursive: true); } catch { }
        }
    }

    [Fact]
    public void InternalDraftJobsStayOutOfLiveFeedAndListsButRemainRetrievableById()
    {
        var tempRoot = Path.Combine(Path.GetTempPath(), $"mic-draft-test-{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempRoot);
        try
        {
            var settings = new Settings
            {
                ImageDownloadBaseFolder = tempRoot,
                UiHistoryIndexCacheDbPath = Path.Combine(tempRoot, "index-cache.sqlite3"),
            };
            var registry = new UiJobRegistry(settings);

            var draft = new UiJob
            {
                Prompt = "Internal draft prompt",
                CreatedBy = "ernie",
                CreatorLogin = "ernie",
                GeneratorKeys = new[] { UiJobRunner.KeyGpt26Sunburst },
                IsInternalDraft = true,
            };
            var finalJob = new UiJob
            {
                Prompt = "Visible final prompt",
                CreatedBy = "ernie",
                CreatorLogin = "ernie",
                GeneratorKeys = new[] { UiJobRunner.KeyGpt26Flare },
                IsInternalDraft = false,
            };

            registry.Add(draft);
            registry.Add(finalJob);
            draft.MarkDone();
            finalJob.MarkDone();

            // Internal draft is still directly accessible for /api/jobs/{draftJobId}/images/...
            Assert.NotNull(registry.Get(draft.Id));
            Assert.True(registry.Get(draft.Id)!.IsInternalDraft);

            // Live envelopes and user lists exclude internal drafts.
            var (envelopes, _) = registry.ReadEnvelopes(0);
            Assert.DoesNotContain(envelopes, e => e.Contains(draft.Id, StringComparison.Ordinal));
            Assert.Contains(envelopes, e => e.Contains(finalJob.Id, StringComparison.Ordinal));
            Assert.Empty(registry.ListArchivedDays());
            var users = registry.ListUsers((_, display) => display);
            Assert.Single(users);
            Assert.Single(users[0].JobIds);
            Assert.Equal(finalJob.Id, users[0].JobIds[0]);

            // Reload from disk/cache preserves IsInternalDraft and keeps it out of live feed.
            var reloaded = new UiJobRegistry(settings);
            Assert.NotNull(reloaded.Get(draft.Id));
            Assert.True(reloaded.Get(draft.Id)!.IsInternalDraft);
            var (reloadedEnvelopes, _) = reloaded.ReadEnvelopes(0);
            Assert.DoesNotContain(reloadedEnvelopes, e => e.Contains(draft.Id, StringComparison.Ordinal));
            Assert.Contains(reloadedEnvelopes, e => e.Contains(finalJob.Id, StringComparison.Ordinal));
        }
        finally
        {
            try { Directory.Delete(tempRoot, recursive: true); } catch { }
        }
    }
}
