using System;
using System.Collections.Generic;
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
            new RewriteVisualRequest(ManagerCatalog.KeyGemini4Neon, "A lighthouse keeper signaling a submarine", "", "ernie", 3, UiJobRunner.KeyGpt26Sunburst, "16:9", new[] { ManagerCatalog.KeyClaudeOpus55 }),
            settings, null);
        Assert.True(ok, $"{errCode}: {errMsg}");
        Assert.NotNull(plan);
        Assert.Equal(3, plan!.MaxRounds);
        Assert.Equal(RewriteVisualLoop.DefaultNaiveViewerPrompt, plan.NaiveViewerPrompt);
    }

    [Fact]
    public async Task ExecuteAsync_UsesZeroLeakageNaiveViewerAndConvergesOnRound2()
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

        var tinyPng = Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==");
        var session = new RewriteVisualSessionState("ex-vis-1", "ernie", plan!, 1_700_000_000_000L);
        var renderedPrompts = new List<string>();
        var designerCompareCount = 0;
        var naiveViewerCalls = 0;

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
                return new ManagerChatReply { Text = replyText, Model = def.Model, InputTokens = 500, OutputTokens = 80, RequestBytes = 100, Ms = 10, ProviderReasoning = "", RawResponse = "{}", RedactedRequest = "{}" };
            }

            if (!expectJson)
            {
                return new ManagerChatReply
                {
                    Text = "Initial draft prompt: a clockmaker in a vintage train station holding a brass watch.",
                    Model = def.Model,
                    InputTokens = 200,
                    OutputTokens = 60,
                    RequestBytes = 100,
                    Ms = 10,
                    ProviderReasoning = "",
                    RawResponse = "{}",
                    RedactedRequest = "{}",
                };
            }

            designerCompareCount++;
            Assert.Single(msg.Images);
            if (designerCompareCount == 1)
            {
                return new ManagerChatReply
                {
                    Text = JsonSerializer.Serialize(new
                    {
                        comparison = "Viewer saw the station and watch, but missed that time is frozen and saw no flying pigeon.",
                        landed = "Train station setting and clockmaker with watch.",
                        gaps = "Frozen motion cues and flying pigeon were missing.",
                        converged = false,
                        next_prompt = "Revised prompt: commuters frozen mid-stride with coffee droplets suspended in midair around a stunned clockmaker holding a glowing brass watch, while a single pigeon cuts across the hall with motion-blurred wings.",
                    }),
                    Model = def.Model,
                    InputTokens = 700,
                    OutputTokens = 140,
                    RequestBytes = 100,
                    Ms = 10,
                    ProviderReasoning = "",
                    RawResponse = "{}",
                    RedactedRequest = "{}",
                };
            }

            return new ManagerChatReply
            {
                Text = JsonSerializer.Serialize(new
                {
                    comparison = "Viewer clearly took away both frozen time and the lone flying pigeon.",
                    landed = "Frozen commuters, suspended coffee, stunned clockmaker, flying pigeon.",
                    gaps = "None",
                    converged = true,
                    next_prompt = "Revised prompt: commuters frozen mid-stride with coffee droplets suspended in midair around a stunned clockmaker holding a glowing brass watch, while a single pigeon cuts across the hall with motion-blurred wings.",
                }),
                Model = def.Model,
                InputTokens = 750,
                OutputTokens = 120,
                RequestBytes = 100,
                Ms = 10,
                ProviderReasoning = "",
                RawResponse = "{}",
                RedactedRequest = "{}",
            };
        });

        var (finalPrompt, converged, rounds) = await RewriteVisualLoop.ExecuteAsync(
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
                    ImageInfo: new UiGoalLoopImageInfo("image/png", 1, 1, tinyPng.Length),
                    RawBytes: tinyPng));
            },
            clientFactory: FakeFactory);

        Assert.True(converged);
        Assert.Equal(2, rounds.Count); // Stopped early instead of running all 4 rounds!
        Assert.Equal(2, renderedPrompts.Count);
        Assert.Contains("Initial draft prompt", rounds[0].PromptBefore, StringComparison.Ordinal);
        Assert.Contains("motion-blurred wings", rounds[0].PromptAfter, StringComparison.Ordinal);
        Assert.Contains("motion-blurred wings", finalPrompt, StringComparison.Ordinal);
        Assert.Equal("succeeded", session.Status);

        // Verify DirectedPromptRewrite.ResolveJobRewrite accepts rewrite-visual provenance
        var resolved = DirectedPromptRewrite.ResolveJobRewrite(
            "ex-vis-1",
            finalPrompt,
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
                ResultPrompt = finalPrompt,
                Instruction = DirectedPromptRewrite.Instruction,
            });
        Assert.Equal("ex-vis-1", resolved.ExchangeId);
        Assert.False(resolved.Edited);
    }
}
