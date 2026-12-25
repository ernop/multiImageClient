#nullable enable
using System;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Data.Sqlite;
using Xunit;

namespace MultiImageClient;

public sealed class UiStudioTests
{
    private sealed class TempStudioDir : IDisposable
    {
        public string Root { get; } = Path.Combine(Path.GetTempPath(), "mic-studio-test-" + Guid.NewGuid().ToString("N"));
        public string DbPath => Path.Combine(Root, "studio.sqlite3");

        public TempStudioDir() => Directory.CreateDirectory(Root);

        public void Dispose()
        {
            try { if (Directory.Exists(Root)) Directory.Delete(Root, recursive: true); } catch { }
        }
    }

    private static StudioCreationUpsert SampleCreation(string id = "st-001", string kind = "comic", int pages = 2)
    {
        using var detailsDoc = JsonDocument.Parse(
            """
            {
              "teaser": "A seawall diary meets three years later.",
              "sources": [
                { "category": "my writing", "id": "note:1", "label": "1953 flood diary", "year": 2024, "url": "", "imageUrl": "" }
              ],
              "renderJobs": [
                { "jobId": "abc123", "pageNum": 1, "generator": "google3", "role": "primary", "detail": "high", "size": "1024x1536", "costUsd": 0.058, "ok": true }
              ],
              "sections": [
                {
                  "title": "Run & Parameters",
                  "badge": "Gemini 4 Neon · 2:3",
                  "blocks": [
                    { "type": "kv", "items": [["Triggered by", "schedule"], ["Aspect ratio", "2:3"]] }
                  ]
                },
                {
                  "title": "Model Reasoning",
                  "badge": "1 block",
                  "blocks": [
                    { "type": "code", "label": "Gemini 4 Neon", "text": "Checking historical sea wall heights." }
                  ]
                }
              ]
            }
            """);
        return new(
            Id: id,
            CreatedAtUtc: "2026-12-10T18:00:00Z",
            Title: kind == "comic" ? "After the Sea Wall Held" : "Far Side Bench",
            Kind: kind,
            StyleLabel: kind == "comic" ? "1970s Marvel" : "Far Side Single Panel",
            AuthorModel: "gemini-4-neon",
            ImageModels: new[] { "google3" },
            SplitWriterModel: kind == "comic" ? "manager-gemini-4-neon" : "",
            StudioNote: "Question from the night watch.",
            SourcePrompt: "A town prepares for a flood and shows life three years later.",
            Pages: Enumerable.Range(1, pages).Select(i => new StudioPageInput(
                PageNum: i,
                Title: $"Page {i}",
                ImageUrl: $"https://f004.backblazeb2.com/file/mic-images-theprimary/ui/{id}/p{i}.png",
                Prompt: $"Prompt for page {i}",
                Width: 1024,
                Height: 1536,
                Generator: "google3")).ToList(),
            EstimatedCostUsd: 0.116,
            LocalJobIds: new[] { "abc123" },
            Details: detailsDoc.RootElement.Clone());
    }

    [Fact]
    public void OpenAspectRatioMappingSupportsArbitraryPositiveRatios()
    {
        Assert.True(UiShapeMapping.IsKnownShape("4:1"));
        Assert.True(UiShapeMapping.IsKnownShape("1:8"));
        Assert.True(UiShapeMapping.IsKnownShape("4:5"));
        Assert.True(UiShapeMapping.IsKnownShape("21:9"));
        Assert.False(UiShapeMapping.IsKnownShape("0:4"));
        Assert.False(UiShapeMapping.IsKnownShape("-2:3"));
        Assert.False(UiShapeMapping.IsKnownShape("tallish"));

        Assert.Equal("4:1", UiShapeMapping.GoogleAspect("4:1", includeExtremeRatios: true));
        Assert.Equal("21:9", UiShapeMapping.GoogleAspect("4:1", includeExtremeRatios: false));
        Assert.Equal("4:5", UiShapeMapping.GoogleAspect("4:5", includeExtremeRatios: true));
        Assert.Equal("21:9", UiShapeMapping.GrokAspect("21:9"));
        Assert.Equal("1536x1024", UiShapeMapping.Gpt1Size("16:9"));
        Assert.Equal("1024x1536", UiShapeMapping.Gpt1Size("2:3"));
        Assert.Equal("1024x1024", UiShapeMapping.Gpt1Size("1:1"));
        var gpt2 = UiShapeMapping.Gpt2Size("4:5", "high");
        Assert.True(GptImage2Generator.TryNormalizeSize(gpt2, out var normGpt2, out _, out _) && normGpt2 == gpt2);
        Assert.Equal("3072x1024", UiShapeMapping.IdeogramV46Size("3:1", "high"));
        Assert.Equal("5120x2880", UiShapeMapping.IdeogramV46Size("16:9", "max"));
    }

    [Fact]
    public void StorePersistsCreationsPreservesRatingsAndSupportsUncappedPagesAndLimits()
    {
        using var tmp = new TempStudioDir();
        var store = new UiStudioStore(tmp.DbPath);

        Assert.Equal(1, store.UpsertCreation(SampleCreation("st-a", "comic", 3)));
        Assert.Equal(2, store.UpsertCreation(SampleCreation("st-b", "single", 1)));
        // Uncapped page count (> old 24 cap) and cost (> old 500 cap) work cleanly
        Assert.Equal(3, store.UpsertCreation(SampleCreation("st-big", "comic", 30) with { EstimatedCostUsd = 650.0 }));

        var (foundSeen, seenAt, unreadAfterSeen) = store.MarkSeen("st-a");
        Assert.True(foundSeen);
        Assert.False(string.IsNullOrEmpty(seenAt));
        Assert.Equal(2, unreadAfterSeen);

        var (_, seenAt2, _) = store.MarkSeen("st-a");
        Assert.Equal(seenAt, seenAt2);

        var (foundRating, rating, _) = store.SetRating("st-a", "love");
        Assert.True(foundRating);
        Assert.Equal("love", rating);

        var updatedCreation = SampleCreation("st-a", "comic", 3) with { Title = "Revised Title" };
        Assert.Equal(2, store.UpsertCreation(updatedCreation));

        var reply = store.AddReply("st-b", "Turn page 2 into an aftermath museum tour.");
        Assert.NotNull(reply);
        var idea = store.AddIdea("Draw a Victorian weather bureau predicting meme tides.");
        Assert.Equal("queued", idea.Status);

        var reopened = new UiStudioStore(tmp.DbPath);
        var fetched = reopened.GetCreation("st-a");
        Assert.NotNull(fetched);
        Assert.Equal("Revised Title", fetched!.Title);
        Assert.Equal("love", fetched.Rating);
        Assert.Equal(seenAt, fetched.SeenAtUtc);
        Assert.Equal(3, fetched.Pages.Count);
        Assert.True(fetched.Details.HasValue);
        Assert.Equal("A seawall diary meets three years later.", fetched.Details!.Value.GetProperty("teaser").GetString());

        // Uncapped limit (> old 50 cap) works cleanly
        var all = reopened.ListCreations("all", 200);
        Assert.Equal(3, all.Creations.Count);
        Assert.Equal(30, reopened.GetCreation("st-big")!.Pages.Count);

        var loved = reopened.ListCreations("loved", 10);
        Assert.Single(loved.Creations);
        Assert.Equal("st-a", loved.Creations[0].Id);

        var feedback = reopened.GetFeedback(unconsumedOnly: true, limit: 25);
        Assert.Single(feedback.Ideas);
        Assert.Single(feedback.Replies);
        Assert.Single(feedback.RecentRatings);

        var (ackedIdeas, ackedReplies) = reopened.AckFeedback(
            new[] { idea.Id },
            new[] { reply!.Id },
            "st-c");
        Assert.Equal(1, ackedIdeas);
        Assert.Equal(1, ackedReplies);

        var feedbackAfterAck = reopened.GetFeedback(unconsumedOnly: true, limit: 25);
        Assert.Empty(feedbackAfterAck.Ideas);
        Assert.Empty(feedbackAfterAck.Replies);

        var ideasList = reopened.ListIdeas(10);
        Assert.Single(ideasList);
        Assert.Equal("consumed", ideasList[0].Status);
        Assert.Equal("st-c", ideasList[0].ConsumedByCreationId);
    }

    [Fact]
    public void StoreAndValidationFailClosedOnBadInputsAndWrongSchemaVersion()
    {
        using var tmp = new TempStudioDir();
        var store = new UiStudioStore(tmp.DbPath);

        Assert.Throws<InvalidDataException>(() => store.UpsertCreation(SampleCreation("bad id!")));
        using (var badDetailsDoc = JsonDocument.Parse("[1, 2, 3]"))
        {
            Assert.Throws<InvalidDataException>(() => store.UpsertCreation(SampleCreation("st-bad-details") with
            {
                Details = badDetailsDoc.RootElement.Clone(),
            }));
        }
        Assert.Throws<InvalidDataException>(() => store.UpsertCreation(SampleCreation("st-bad-url") with
        {
            Pages = new[] { new StudioPageInput(1, "p1", "javascript:alert(1)") },
        }));
        Assert.Throws<InvalidDataException>(() => store.UpsertCreation(SampleCreation("st-empty-pages", "single", 1) with
        {
            Pages = Array.Empty<StudioPageInput>(),
        }));
        Assert.Throws<InvalidDataException>(() => store.ListCreations("bogus", 10));
        Assert.Throws<InvalidDataException>(() => store.ListCreations("all", 0));
        Assert.Throws<InvalidDataException>(() => store.SetRating("st-x", "great"));
        Assert.Throws<InvalidDataException>(() => store.AddIdea("   "));
        Assert.Null(store.AddReply("missing-creation", "hello"));

        Assert.Throws<InvalidDataException>(() => store.UpsertCreation(SampleCreation("st-bad-status") with
        {
            Status = "unknown",
        }));
        Assert.Throws<InvalidDataException>(() => store.UpsertCreation(SampleCreation("st-blank-status") with
        {
            Status = "",
        }));
        Assert.Throws<InvalidDataException>(() => store.UpsertCreation(SampleCreation("st-blank-time") with
        {
            CreatedAtUtc = "",
        }));
        Assert.Throws<InvalidDataException>(() => store.UpsertCreation(SampleCreation("st-bad-width") with
        {
            Pages = new[] { new StudioPageInput(1, "p1", "https://example.com/1.png", "p", Width: 0, Height: 100) },
        }));
        Assert.Throws<InvalidDataException>(() => store.AckFeedback(new long[] { 0 }, null, null));
        Assert.Throws<ArgumentException>(() => UiShapeMapping.GoogleAspect("bogus"));
        Assert.Throws<ArgumentException>(() => UiShapeMapping.GoogleImageSize("bogus-tier"));
        Assert.Equal("8K", UiShapeMapping.GoogleImageSize("ultra", supports8k: true));
        Assert.Equal("4K", UiShapeMapping.GoogleImageSize("ultra", supports8k: false));
        Assert.Throws<InvalidDataException>(() => store.UpsertCreation(SampleCreation("st-empty-published", "single", 1) with
        {
            Status = "published",
            Pages = Array.Empty<StudioPageInput>(),
        }));
        Assert.Throws<InvalidDataException>(() => store.UpsertCreation(SampleCreation("st-empty-models-published", "single", 1) with
        {
            Status = "published",
            ImageModels = Array.Empty<string>(),
        }));

        store.UpsertCreation(SampleCreation("st-rejected-1", "single", 1) with
        {
            Pages = Array.Empty<StudioPageInput>(),
            ImageModels = Array.Empty<string>(),
            Status = "rejected",
            ErrorMessage = "gpt26-flare: Your request was rejected by the safety system.",
        });
        var rejected = store.GetCreation("st-rejected-1");
        Assert.NotNull(rejected);
        Assert.Equal("rejected", rejected!.Status);
        Assert.Contains("safety system", rejected.ErrorMessage);
        Assert.Empty(rejected.Pages);
        Assert.Empty(rejected.ImageModels);

        var csb = new SqliteConnectionStringBuilder { DataSource = tmp.DbPath, Pooling = false };
        using (var conn = new SqliteConnection(csb.ConnectionString))
        {
            conn.Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = "UPDATE meta SET value = '999' WHERE key = 'schema_version';";
            cmd.ExecuteNonQuery();
        }
        Assert.Throws<InvalidDataException>(() => new UiStudioStore(tmp.DbPath));
    }

    [Fact]
    public void BearerTokenComparisonIsExactAndFailClosed()
    {
        Assert.True(UiWorkflow.IsStudioBearerTokenValid("Bearer secret-token-123", "secret-token-123"));
        Assert.True(UiWorkflow.IsStudioBearerTokenValid("bearer secret-token-123 ", "secret-token-123"));
        Assert.False(UiWorkflow.IsStudioBearerTokenValid("Bearer wrong-token", "secret-token-123"));
        Assert.False(UiWorkflow.IsStudioBearerTokenValid("Basic c2VjcmV0", "secret-token-123"));
        Assert.False(UiWorkflow.IsStudioBearerTokenValid("Bearer secret-token-123", ""));
        Assert.False(UiWorkflow.IsStudioBearerTokenValid("", "secret-token-123"));
    }

    [Fact]
    public async Task StudioRoutesEnforceAdminOnlyAndBearerScopingOverHttp()
    {
        using var tmp = new TempStudioDir();
        var authPath = Path.Combine(tmp.Root, "auth.json");
        var salt = Convert.ToBase64String(RandomNumberGenerator.GetBytes(16));
        static string Hash(string pw, string s)
        {
            var saltBytes = Convert.FromBase64String(s);
            var dk = Rfc2898DeriveBytes.Pbkdf2(pw, saltBytes, UiAuth.Pbkdf2Iterations, HashAlgorithmName.SHA256, 32);
            return $"{UiAuth.PasswordHashPrefix}${UiAuth.Pbkdf2Iterations}${s}${Convert.ToBase64String(dk)}";
        }
        File.WriteAllText(authPath, JsonSerializer.Serialize(new
        {
            version = 2,
            enabled = true,
            secret = "test-secret-0123456789abcdef0123456789abcdef",
            accounts = new[]
            {
                new { username = UiLoginLinks.OwnerLogin, passwordHash = Hash("owner-pass", salt) },
                new { username = "austin", passwordHash = Hash("member-pass", salt) },
            },
        }));

        var auth = UiAuth.CreateFromSettings(new Settings { UiAuthFilePath = authPath });
        Assert.NotNull(auth);
        Assert.True(auth!.TryLogin(UiLoginLinks.OwnerLogin, "owner-pass", "127.0.0.1", out var ownerCookie, out _));
        Assert.True(auth.TryLogin("austin", "member-pass", "127.0.0.1", out var memberCookie, out _));

        var token = "studio-bearer-token-abcdef";
        var settings = new Settings
        {
            ImageDownloadBaseFolder = tmp.Root,
            UiStudioDbPath = tmp.DbPath,
            UiStudioSyncToken = token,
        };
        var studio = new UiStudioStore(tmp.DbPath);

        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        await using var app = builder.Build();
        app.Use(async (ctx, next) =>
        {
            var path = ctx.Request.Path.Value ?? "/";
            var bearerOutcome = await UiWorkflow.TryHandleStudioBearerAuthAsync(ctx, path, settings.UiStudioSyncToken, "127.0.0.1");
            if (bearerOutcome == false) return;
            if (bearerOutcome == true) { await next(); return; }

            if (auth.TryValidateCookie(ctx.Request.Cookies[auth.SessionCookieName], out var user))
            {
                ctx.Items["micUser"] = user;
                var admin = user == UiLoginLinks.OwnerLogin;
                if (!admin && (path.StartsWith("/api/admin/", StringComparison.OrdinalIgnoreCase) || path is "/studio.html"))
                {
                    ctx.Response.StatusCode = 403;
                    return;
                }
                await next();
                return;
            }
            ctx.Response.StatusCode = 401;
        });
        UiWorkflow.MapStudioRoutes(app, settings, auth, studio);
        app.MapGet("/api/admin/summary", (HttpContext ctx) =>
            (ctx.Items["micUser"] as string) == UiLoginLinks.OwnerLogin ? Results.Ok("admin") : Results.StatusCode(403));
        app.MapGet("/studio.html", () => Results.Text("studio-page"));

        await app.StartAsync();
        using var http = new HttpClient { BaseAddress = new Uri(app.Urls.Single()) };

        using (var r = await http.GetAsync("/api/admin/studio/creations"))
            Assert.Equal(HttpStatusCode.Unauthorized, r.StatusCode);

        using (var req = new HttpRequestMessage(HttpMethod.Get, "/api/admin/studio/creations"))
        {
            req.Headers.Add("Cookie", $"{auth.SessionCookieName}={memberCookie}");
            using var r = await http.SendAsync(req);
            Assert.Equal(HttpStatusCode.Forbidden, r.StatusCode);
        }
        using (var req = new HttpRequestMessage(HttpMethod.Get, "/studio.html"))
        {
            req.Headers.Add("Cookie", $"{auth.SessionCookieName}={memberCookie}");
            using var r = await http.SendAsync(req);
            Assert.Equal(HttpStatusCode.Forbidden, r.StatusCode);
        }

        using (var req = new HttpRequestMessage(HttpMethod.Get, "/api/admin/studio/creations"))
        {
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", "wrong-token");
            req.Headers.Add("Cookie", $"{auth.SessionCookieName}={ownerCookie}");
            using var r = await http.SendAsync(req);
            Assert.Equal(HttpStatusCode.Unauthorized, r.StatusCode);
        }

        using (var req = new HttpRequestMessage(HttpMethod.Get, "/api/admin/summary"))
        {
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            using var r = await http.SendAsync(req);
            Assert.Equal(HttpStatusCode.Unauthorized, r.StatusCode);
        }

        var creationJson = JsonSerializer.Serialize(SampleCreation("http-st-1", "single", 1));
        using (var req = new HttpRequestMessage(HttpMethod.Post, "/api/admin/studio/creations"))
        {
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            req.Content = new StringContent(creationJson, Encoding.UTF8, "application/json");
            using var r = await http.SendAsync(req);
            Assert.Equal(HttpStatusCode.OK, r.StatusCode);
        }

        using (var req = new HttpRequestMessage(HttpMethod.Post, "/api/admin/studio/ideas"))
        {
            req.Headers.Add("Cookie", $"{auth.SessionCookieName}={ownerCookie}");
            req.Content = new StringContent("{\"body\":\"No CSRF header\"}", Encoding.UTF8, "application/json");
            using var r = await http.SendAsync(req);
            Assert.Equal(HttpStatusCode.Forbidden, r.StatusCode);
        }

        using (var req = new HttpRequestMessage(HttpMethod.Post, "/api/admin/studio/ideas"))
        {
            req.Headers.Add("Cookie", $"{auth.SessionCookieName}={ownerCookie}");
            req.Headers.Add("X-Mic-Manage", "1");
            req.Content = new StringContent("{\"body\":\"Flood aftermath comic\"}", Encoding.UTF8, "application/json");
            using var r = await http.SendAsync(req);
            Assert.Equal(HttpStatusCode.OK, r.StatusCode);
        }

        using (var req = new HttpRequestMessage(HttpMethod.Post, "/api/admin/studio/creations/http-st-1/regenerate"))
        {
            req.Headers.Add("Cookie", $"{auth.SessionCookieName}={ownerCookie}");
            req.Content = new StringContent("{\"generator\":\"google3\",\"prompt\":\"hello\",\"detail\":\"high\"}", Encoding.UTF8, "application/json");
            using var r = await http.SendAsync(req);
            Assert.Equal(HttpStatusCode.Forbidden, r.StatusCode);
        }
        using (var req = new HttpRequestMessage(HttpMethod.Post, "/api/admin/studio/creations/http-st-1/regenerate"))
        {
            req.Headers.Add("Cookie", $"{auth.SessionCookieName}={ownerCookie}");
            req.Headers.Add("X-Mic-Manage", "1");
            req.Content = new StringContent("{\"generator\":\"google3\",\"prompt\":\"hello\",\"detail\":\"high\"}", Encoding.UTF8, "application/json");
            using var r = await http.SendAsync(req);
            Assert.Equal(HttpStatusCode.ServiceUnavailable, r.StatusCode);
        }

        using (var req = new HttpRequestMessage(HttpMethod.Post, "/api/admin/studio/creations/http-st-1/feedback"))
        {
            req.Headers.Add("Cookie", $"{auth.SessionCookieName}={ownerCookie}");
            req.Content = new StringContent("{\"inputMode\":\"prompt_only\"}", Encoding.UTF8, "application/json");
            using var r = await http.SendAsync(req);
            Assert.Equal(HttpStatusCode.Forbidden, r.StatusCode);
        }
        using (var req = new HttpRequestMessage(HttpMethod.Post, "/api/admin/studio/creations/http-st-1/feedback"))
        {
            req.Headers.Add("Cookie", $"{auth.SessionCookieName}={ownerCookie}");
            req.Headers.Add("X-Mic-Manage", "1");
            req.Content = new StringContent("{\"inputMode\":\"invalid_mode\"}", Encoding.UTF8, "application/json");
            using var r = await http.SendAsync(req);
            Assert.Equal(HttpStatusCode.BadRequest, r.StatusCode);
        }

        await app.StopAsync();
    }

    [Fact]
    public void StoreAppendsRegeneratedPagesAtomicallyIntoDetailsRenderJobs()
    {
        using var tmp = new TempStudioDir();
        var store = new UiStudioStore(tmp.DbPath);

        var initial = SampleCreation("st-regen-1", "single", 1);
        store.UpsertCreation(initial);

        var regenPage = new StudioPageInput(
            PageNum: 1,
            Title: "Regen · GPT Image 2.6 Flare",
            ImageUrl: "/api/jobs/job-regen-99/images/gpt26-flare/0",
            Prompt: "Edited prompt for regen",
            Width: 1024,
            Height: 1024,
            Generator: "gpt26-flare");
        var updated = store.AppendRegeneratedPage(
            "st-regen-1",
            regenPage,
            "job-regen-99",
            0.09,
            new { jobId = "job-regen-99", generator = "gpt26-flare", role = "regenerated", detail = "high", ok = true });
        Assert.NotNull(updated);
        Assert.Equal(2, updated!.Pages.Count);
        Assert.Equal(2, updated.Pages[1].PageNum);
        Assert.Equal("Regen · GPT Image 2.6 Flare", updated.Pages[1].Title);
        Assert.Contains("gpt26-flare", updated.ImageModels);
        Assert.Contains("job-regen-99", updated.LocalJobIds);
        Assert.True(updated.EstimatedCostUsd > initial.EstimatedCostUsd);
        Assert.True(updated.Details.HasValue);
        Assert.Equal(2, updated.Details!.Value.GetProperty("renderJobs").GetArrayLength());
        Assert.Equal(2, updated.Details!.Value.GetProperty("renderJobs")[1].GetProperty("pageNum").GetInt32());

        store.UpsertCreation(SampleCreation("st-rejected-regen", "single", 1) with
        {
            Pages = Array.Empty<StudioPageInput>(),
            Status = "rejected",
            ErrorMessage = "upstream safety filter",
        });
        var promoted = store.AppendRegeneratedPage(
            "st-rejected-regen",
            regenPage,
            "job-regen-100",
            0.09,
            new { jobId = "job-regen-100", generator = "gpt26-flare", role = "regenerated", detail = "high", ok = true });
        Assert.NotNull(promoted);
        Assert.Equal("published", promoted!.Status);
        Assert.Equal("", promoted.ErrorMessage);
        Assert.Single(promoted.Pages);

        Assert.Null(store.AppendRegeneratedPage("no-such-creation", regenPage, "job-x", 0.0, null));
    }

    private sealed class FakeManagerChatClient : IManagerChatClient
    {
        private readonly Func<string, System.Collections.Generic.IReadOnlyList<ManagerChatMessage>, Task<ManagerChatReply>> _handler;
        public FakeManagerChatClient(
            string model,
            Func<string, System.Collections.Generic.IReadOnlyList<ManagerChatMessage>, Task<ManagerChatReply>> handler)
        {
            Model = model;
            _handler = handler;
        }
        public string Model { get; }
        public Task<ManagerChatReply> CompleteAsync(
            string systemPrompt,
            System.Collections.Generic.IReadOnlyList<ManagerChatMessage> history,
            CancellationToken ct) => _handler(systemPrompt, history);
    }

    [Fact]
    public async Task FeedbackRunnerValidatesFailClosedAndExecutesBlindCritiqueRevisionAndStorePersistence()
    {
        using var tmp = new TempStudioDir();
        var store = new UiStudioStore(tmp.DbPath);
        store.UpsertCreation(SampleCreation("st-fb-1", "comic", 2));
        var creation = store.GetCreation("st-fb-1")!;

        var settings = new Settings
        {
            OpenAIApiKey = "sk-test-openai-key-1234567890",
            AnthropicApiKey = "sk-ant-test-anthropic-key-1234567890",
            GoogleGeminiApiKey = "AIzaSyTestGeminiKey123456789012345",
        };

        // Fail-closed validation checks
        Assert.False(StudioFeedbackRunner.ValidateRequest(
            creation,
            new StudioFeedbackRequest(new[] { ManagerCatalog.KeyClaudeOpus55 }, ManagerCatalog.KeyGemini4Neon, "bogus", ""),
            settings,
            null).Ok);
        Assert.False(StudioFeedbackRunner.ValidateRequest(
            creation,
            new StudioFeedbackRequest(Array.Empty<string>(), ManagerCatalog.KeyGemini4Neon, "prompt_only", ""),
            settings,
            null).Ok);
        Assert.False(StudioFeedbackRunner.ValidateRequest(
            creation,
            new StudioFeedbackRequest(new[] { ManagerCatalog.KeyClaudeOpus55, ManagerCatalog.KeyClaudeOpus55 }, ManagerCatalog.KeyGemini4Neon, "prompt_only", ""),
            settings,
            null).Ok);
        Assert.False(StudioFeedbackRunner.ValidateRequest(
            creation,
            new StudioFeedbackRequest(new[] { "nonexistent-model" }, ManagerCatalog.KeyGemini4Neon, "prompt_only", ""),
            settings,
            null).Ok);
        Assert.False(StudioFeedbackRunner.ValidateRequest(
            creation,
            new StudioFeedbackRequest(new[] { ManagerCatalog.KeyGrok47 }, ManagerCatalog.KeyGemini4Neon, "prompt_only", ""),
            settings,
            null).Ok); // xAI key missing

        var (ok, plan, errCode, errMsg) = StudioFeedbackRunner.ValidateRequest(
            creation,
            new StudioFeedbackRequest(
                ReviewerModels: new[] { ManagerCatalog.KeyClaudeOpus55 },
                AuthorModel: ManagerCatalog.KeyGemini4Neon,
                InputMode: StudioFeedbackRunner.ModeImagesOnly,
                FocusInstruction: "Check if the three-year gap is immediately obvious on page 2.",
                Rerender: false),
            settings,
            null);
        Assert.True(ok, $"{errCode}: {errMsg}");
        Assert.NotNull(plan);

        // Build minimal valid 1x1 PNG bytes for blind visual test
        var tinyPng = Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==");
        var sawBlindReviewerCall = false;
        var sawRevisionAuthorCall = false;

        IManagerChatClient FakeFactory(ManagerDefinition def) => new FakeManagerChatClient(def.Model, async (_, history) =>
        {
            var msg = history.Single();
            if (def.Key == ManagerCatalog.KeyClaudeOpus55)
            {
                sawBlindReviewerCall = true;
                // Strictly zero-leakage naive blind visual viewer: NO studioNote, NO sourcePrompt, NO title, NO "TEST" framing!
                Assert.DoesNotContain(creation.StudioNote, msg.Text, StringComparison.Ordinal);
                Assert.DoesNotContain(creation.SourcePrompt, msg.Text, StringComparison.Ordinal);
                Assert.DoesNotContain(creation.Title, msg.Text, StringComparison.Ordinal);
                Assert.DoesNotContain("BLIND VISUAL TEST", msg.Text, StringComparison.Ordinal);
                Assert.Equal(2, msg.Images.Count);
                var payload0 = await msg.Images[0].Load(CancellationToken.None);
                Assert.Equal("image/png", payload0.Mime);
                return new ManagerChatReply
                {
                    Text = "Page 1 shows workers sandbagging a sea wall in a storm; page 2 shows a sunny coastal promenade. I can't tell how much time passed — a dated brass high-water plaque on the wall would anchor the time jump.",
                    ProviderReasoning = "Checked whether the time skip reads without text.",
                    RawResponse = "{}",
                    RedactedRequest = "{}",
                    RequestBytes = 100,
                    InputTokens = 1500,
                    OutputTokens = 300,
                    Ms = 200,
                    Model = def.Model,
                };
            }
            sawRevisionAuthorCall = true;
            Assert.Contains("brass high-water plaque", msg.Text, StringComparison.Ordinal);
            Assert.Contains(creation.SourcePrompt, msg.Text, StringComparison.Ordinal);
            Assert.Equal(2, msg.Images.Count);
            return new ManagerChatReply
            {
                Text = JsonSerializer.Serialize(new
                {
                    revision_summary = "Added a weathered brass 1953 high-water plaque beside the café terrace on page 2 while preserving the teal-to-amber palette.",
                    title = "After the Sea Wall Held",
                    studio_note = "Updated with explicit flood-line visual cue.",
                    style_note = "1970s ink and teal-to-amber watercolor wash.",
                    revised_prompt = "Revised 2-page comic script: Page 1 sandbagging storm; Page 2 sunny promenade with a weathered brass high-water plaque dated 3 years earlier.",
                    revised_split_instruction = "2 pages, crisp 1970s ink; make the dated brass plaque clearly legible in panel 1 of page 2.",
                }),
                ProviderReasoning = "Anchored the three-year jump visually via the plaque.",
                RawResponse = "{}",
                RedactedRequest = "{}",
                RequestBytes = 100,
                InputTokens = 2000,
                OutputTokens = 450,
                Ms = 250,
                Model = def.Model,
            };
        });

        var jobState = new StudioFeedbackJobState("fb-test001", creation.Id, 1);
        var (reviews, revision, llmCostUsd, imagesInspected) = await StudioFeedbackRunner.ExecuteCritiqueAndRevisionAsync(
            creation,
            plan!,
            settings,
            jobs: null,
            runner: null,
            jobState: jobState,
            clientFactory: FakeFactory,
            imageLoader: (_, _) => Task.FromResult((new UiGoalLoopImageInfo("image/png", 1, 1, tinyPng.Length), tinyPng)));

        Assert.True(sawBlindReviewerCall);
        Assert.True(sawRevisionAuthorCall);
        Assert.Single(reviews);
        Assert.Equal(2, imagesInspected);
        Assert.True(llmCostUsd > 0);

        var section = StudioFeedbackRunner.BuildFeedbackDetailsSection(
            plan!,
            reviews,
            revision,
            imagesInspected,
            llmCostUsd,
            "2026-12-17T19:00:00Z",
            "Prompt revision only",
            creation.SourcePrompt);
        var updated = store.AppendFeedbackSection("st-fb-1", section, llmCostUsd);
        Assert.NotNull(updated);
        Assert.True(updated!.EstimatedCostUsd > creation.EstimatedCostUsd);
        var sectionsEl = updated.Details!.Value.GetProperty("sections");
        Assert.Equal(3, sectionsEl.GetArrayLength());
        var addedSec = sectionsEl[2];
        Assert.Equal("Reader Feedback & Revision", addedSec.GetProperty("title").GetString());
        var addedRaw = addedSec.GetRawText();
        Assert.Contains("brass high-water plaque", addedRaw, StringComparison.Ordinal);
        Assert.Contains("Revised 2-page comic script", addedRaw, StringComparison.Ordinal);
        Assert.Contains("Checked whether the time skip reads", addedRaw, StringComparison.Ordinal);
        Assert.Contains("\"type\":\"diff\"", addedRaw, StringComparison.Ordinal);

        // Editable custom critique/revision prompt overrides & praise-free schema checks
        var (customOk, customPlan, _, _) = StudioFeedbackRunner.ValidateRequest(
            creation,
            new StudioFeedbackRequest(
                ReviewerModels: new[] { ManagerCatalog.KeyClaudeOpus55 },
                AuthorModel: ManagerCatalog.KeyGemini4Neon,
                InputMode: StudioFeedbackRunner.ModeImagesAndPrompt,
                FocusInstruction: "",
                CritiquePrompt: "Custom reviewer prompt wording for R2.4.",
                RevisionPrompt: "Custom revision prompt wording for R2.4."),
            settings,
            null);
        Assert.True(customOk);
        var builtCrit = StudioFeedbackRunner.BuildBlindCritiquePrompt(creation, StudioFeedbackRunner.ModeImagesAndPrompt, "", 1, customPlan!.CritiquePrompt);
        Assert.Contains("Custom reviewer prompt wording for R2.4.", builtCrit, StringComparison.Ordinal);
        Assert.Contains("\"story_and_motivations\"", builtCrit, StringComparison.Ordinal);
        Assert.Contains("\"what_to_preserve\"", builtCrit, StringComparison.Ordinal);
        Assert.DoesNotContain("\"what_was_awesome\"", builtCrit, StringComparison.Ordinal);
        Assert.DoesNotContain("\"what_was_beautiful\"", builtCrit, StringComparison.Ordinal);
        Assert.Contains("Page 1", StudioFeedbackRunner.DefaultBlindImagesPrompt, StringComparison.Ordinal);
        Assert.DoesNotContain("male hierarchy", StudioFeedbackRunner.DefaultCritiquePrompt, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("male hierarchy", StudioFeedbackRunner.DefaultRevisionPrompt, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("Custom revision prompt wording for R2.4.", StudioFeedbackRunner.BuildRevisionPrompt(creation, reviews, StudioFeedbackRunner.ModeImagesAndPrompt, "", 1, customPlan.RevisionPrompt), StringComparison.Ordinal);

        var parsedCrit = StudioFeedbackRunner.ParseCritiqueJson(
            JsonSerializer.Serialize(new
            {
                cold_read = "Workers sandbag a sea wall, then a sunny promenade appears.",
                story_and_motivations = "Clear stakes on Page 1; time jump unclear.",
                what_to_preserve = "Teal-to-amber lighting shift.",
                confusing_parts = "Three-year gap lacks a visual anchor.",
                concrete_improvements = "Add a dated brass plaque on page 2.",
            }),
            "TestModel");
        Assert.Equal("Teal-to-amber lighting shift.", parsedCrit.WhatToPreserve);
        Assert.Contains("Preserve (working elements):", StudioFeedbackRunner.FormatCritiqueText(parsedCrit), StringComparison.Ordinal);

        // Fail-closed JSON parser checks
        Assert.Throws<InvalidDataException>(() => StudioFeedbackRunner.ParseCritiqueJson("{\"cold_read\":\"ok\"}", "TestModel"));
        Assert.Throws<InvalidDataException>(() => StudioFeedbackRunner.ParseRevisionJson(
            JsonSerializer.Serialize(new
            {
                revision_summary = "ok",
                title = "t",
                studio_note = "n",
                style_note = "s",
                revised_prompt = "p",
                revised_split_instruction = "",
            }),
            "TestAuthor",
            "comic",
            10,
            10,
            0.01,
            ""));
        Assert.Null(store.AppendFeedbackSection("no-such-creation", section, 0.0));
        Assert.Throws<InvalidDataException>(() => store.AppendFeedbackSection("st-fb-1", section, -1.0));
    }

    [Fact]
    public async Task RegenerateDescriptorModeValidatesFailClosed()
    {
        using var tmp = new TempStudioDir();
        var store = new UiStudioStore(tmp.DbPath);
        store.UpsertCreation(SampleCreation("st-desc-1", "single", 1));
        store.UpsertCreation(SampleCreation("st-desc-empty", "single", 1) with
        {
            Status = "rejected",
            Pages = Array.Empty<StudioPageInput>(),
            ImageModels = Array.Empty<string>(),
            ErrorMessage = "filtered",
        });

        var settings = new Settings
        {
            ImageDownloadBaseFolder = tmp.Root,
            GoogleGeminiApiKey = "AIzaTestKey123456",
            IdeogramApiKey = "ideo-test-key",
        };
        var jobs = new UiJobRegistry(settings);
        var runner = new UiJobRunner(settings, new MultiClientRunStats(), new RunOptions());
        var activeJobs = new System.Collections.Concurrent.ConcurrentDictionary<string, Task>(StringComparer.Ordinal);

        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        await using var app = builder.Build();
        UiWorkflow.MapStudioRoutes(
            app,
            settings,
            auth: null,
            studio: store,
            jobs: jobs,
            runner: runner,
            activeJobs: activeJobs,
            community: null,
            promptArchive: null,
            allowEmptyArchiveCreator: true);
        await app.StartAsync();
        using var http = new HttpClient { BaseAddress = new Uri(app.Urls.Single()) };

        // 1. Unknown mode fails closed (HTTP 400 invalid_mode)
        using (var req = new HttpRequestMessage(HttpMethod.Post, "/api/admin/studio/creations/st-desc-1/regenerate"))
        {
            req.Headers.Add("X-Mic-Manage", "1");
            req.Content = new StringContent(
                JsonSerializer.Serialize(new { mode = "mystery", generator = "google3", prompt = "Add labels", shape = "auto", detail = "high" }),
                Encoding.UTF8,
                "application/json");
            using var r = await http.SendAsync(req);
            Assert.Equal(HttpStatusCode.BadRequest, r.StatusCode);
            Assert.Contains("invalid_mode", await r.Content.ReadAsStringAsync());
        }

        // 2. Text-only generator rejected in descriptor mode (HTTP 400 generator_not_image_capable)
        using (var req = new HttpRequestMessage(HttpMethod.Post, "/api/admin/studio/creations/st-desc-1/regenerate"))
        {
            req.Headers.Add("X-Mic-Manage", "1");
            req.Content = new StringContent(
                JsonSerializer.Serialize(new { mode = "descriptor", generator = UiJobRunner.KeyIdeogramV2, prompt = "Add labels", shape = "auto", detail = "high" }),
                Encoding.UTF8,
                "application/json");
            using var r = await http.SendAsync(req);
            Assert.Equal(HttpStatusCode.BadRequest, r.StatusCode);
            Assert.Contains("generator_not_image_capable", await r.Content.ReadAsStringAsync());
        }

        // 3. Out-of-bounds sourceImagePageIndex fails closed (HTTP 400 invalid_source_image_page_index)
        using (var req = new HttpRequestMessage(HttpMethod.Post, "/api/admin/studio/creations/st-desc-1/regenerate"))
        {
            req.Headers.Add("X-Mic-Manage", "1");
            req.Content = new StringContent(
                JsonSerializer.Serialize(new { mode = "descriptor", generator = "google3", prompt = "Add labels", shape = "auto", detail = "high", sourceImagePageIndex = 5 }),
                Encoding.UTF8,
                "application/json");
            using var r = await http.SendAsync(req);
            Assert.Equal(HttpStatusCode.BadRequest, r.StatusCode);
            Assert.Contains("invalid_source_image_page_index", await r.Content.ReadAsStringAsync());
        }

        // 4. Creation with 0 pages fails closed in descriptor mode (HTTP 400 no_source_image)
        using (var req = new HttpRequestMessage(HttpMethod.Post, "/api/admin/studio/creations/st-desc-empty/regenerate"))
        {
            req.Headers.Add("X-Mic-Manage", "1");
            req.Content = new StringContent(
                JsonSerializer.Serialize(new { mode = "descriptor", generator = "google3", prompt = "Add labels", shape = "auto", detail = "high" }),
                Encoding.UTF8,
                "application/json");
            using var r = await http.SendAsync(req);
            Assert.Equal(HttpStatusCode.BadRequest, r.StatusCode);
            Assert.Contains("no_source_image", await r.Content.ReadAsStringAsync());
        }

        // 5. Full-comic regeneration validation fails closed on missing page prompts, blank page prompt, missing split instruction, and unknown split writer
        store.UpsertCreation(SampleCreation("st-comic-regen-1", "comic", 2));
        using (var req = new HttpRequestMessage(HttpMethod.Post, "/api/admin/studio/creations/st-comic-regen-1/regenerate"))
        {
            req.Headers.Add("X-Mic-Manage", "1");
            req.Content = new StringContent(
                JsonSerializer.Serialize(new { mode = "comic_all_pages", generator = "google3", shape = "auto", detail = "high", pagePrompts = Array.Empty<object>() }),
                Encoding.UTF8,
                "application/json");
            using var r = await http.SendAsync(req);
            Assert.Equal(HttpStatusCode.BadRequest, r.StatusCode);
            Assert.Contains("missing_page_prompts", await r.Content.ReadAsStringAsync());
        }

        using (var req = new HttpRequestMessage(HttpMethod.Post, "/api/admin/studio/creations/st-comic-regen-1/regenerate"))
        {
            req.Headers.Add("X-Mic-Manage", "1");
            req.Content = new StringContent(
                JsonSerializer.Serialize(new
                {
                    mode = "comic_all_pages",
                    generator = "google3",
                    shape = "auto",
                    detail = "high",
                    pagePrompts = new object[]
                    {
                        new { title = "Page 1", prompt = "Opening seawall frame" },
                        new { title = "Page 2", prompt = "   " },
                    },
                }),
                Encoding.UTF8,
                "application/json");
            using var r = await http.SendAsync(req);
            Assert.Equal(HttpStatusCode.BadRequest, r.StatusCode);
            Assert.Contains("missing_page_prompt", await r.Content.ReadAsStringAsync());
        }

        using (var req = new HttpRequestMessage(HttpMethod.Post, "/api/admin/studio/creations/st-comic-regen-1/regenerate"))
        {
            req.Headers.Add("X-Mic-Manage", "1");
            req.Content = new StringContent(
                JsonSerializer.Serialize(new
                {
                    mode = "comic_resplit",
                    generator = "google3",
                    shape = "auto",
                    detail = "high",
                    prompt = "Two-page seawall story",
                    splitInstruction = "   ",
                    splitWriter = ManagerCatalog.KeyGemini4Neon,
                }),
                Encoding.UTF8,
                "application/json");
            using var r = await http.SendAsync(req);
            Assert.Equal(HttpStatusCode.BadRequest, r.StatusCode);
            Assert.Contains("missing_split_instruction", await r.Content.ReadAsStringAsync());
        }

        using (var req = new HttpRequestMessage(HttpMethod.Post, "/api/admin/studio/creations/st-comic-regen-1/regenerate"))
        {
            req.Headers.Add("X-Mic-Manage", "1");
            req.Content = new StringContent(
                JsonSerializer.Serialize(new
                {
                    mode = "comic_resplit",
                    generator = "google3",
                    shape = "auto",
                    detail = "high",
                    prompt = "Two-page seawall story",
                    splitInstruction = "Keep two quiet pages.",
                    splitWriter = "manager-does-not-exist",
                }),
                Encoding.UTF8,
                "application/json");
            using var r = await http.SendAsync(req);
            Assert.Equal(HttpStatusCode.BadRequest, r.StatusCode);
            Assert.Contains("invalid_split_writer", await r.Content.ReadAsStringAsync());
        }

        // 6. Store.RecordLinkedComicRegen records linked comic runs atomically without altering original pages or cost
        var beforeLink = store.GetCreation("st-comic-regen-1")!;
        var linked = store.RecordLinkedComicRegen(
            "st-comic-regen-1",
            new
            {
                regeneratedCreationId = "regen-20261225-033500-abcdef",
                mode = "comic_all_pages",
                generator = "google3",
                pageCount = 2,
                createdAtUtc = "2026-12-25T03:35:00Z",
            });
        Assert.NotNull(linked);
        Assert.Equal(beforeLink.Pages.Count, linked!.Pages.Count);
        Assert.Equal(beforeLink.EstimatedCostUsd, linked.EstimatedCostUsd);
        Assert.True(linked.Details.HasValue);
        var comicRegensEl = linked.Details!.Value.GetProperty("comicRegens");
        Assert.Equal(1, comicRegensEl.GetArrayLength());
        Assert.Equal("regen-20261225-033500-abcdef", comicRegensEl[0].GetProperty("regeneratedCreationId").GetString());
        Assert.Equal("google3", comicRegensEl[0].GetProperty("generator").GetString());
        Assert.Null(store.RecordLinkedComicRegen("no-such-comic", new { regeneratedCreationId = "x" }));

        await app.StopAsync();
    }
}
