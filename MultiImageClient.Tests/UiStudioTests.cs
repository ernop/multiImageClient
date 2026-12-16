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
        using var traceDoc = JsonDocument.Parse(
            """
            {
              "triggeredBy": "schedule",
              "planningNotes": "Chose the flood diary spark after rejecting a static diagram.",
              "ideationSteps": [
                { "stepIndex": 1, "thinking": "Checking historical sea wall heights.", "toolCalls": [{ "name": "search_web", "summary": "1953 sea wall" }] }
              ],
              "splitPlan": { "model": "manager-gemini-4-neon", "imageCount": 2, "suggestedShape": "portrait", "reason": "Before and after eras" }
            }
            """);
        return new(
            Id: id,
            CreatedAtUtc: "2026-12-10T18:00:00Z",
            Title: kind == "comic" ? "After the Sea Wall Held" : "Far Side Bench",
            Kind: kind,
            Mode: kind == "comic" ? "Historical Echo" : "Single-Panel Wit",
            StyleLabel: kind == "comic" ? "1970s Marvel" : "Far Side Single Panel",
            AuthorModel: "gemini-4-neon-xhigh",
            ImageModels: new[] { "google3" },
            SplitWriterModel: kind == "comic" ? "manager-gemini-4-neon" : "",
            StudioNote: "Question from the night watch.",
            Sparks: new[] { "1953 flood diary", "Bay seawall" },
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
            PlanningTrace: traceDoc.RootElement.Clone());
    }

    [Fact]
    public void StorePersistsCreationsPreservesRatingsAndTracksFeedbackAcrossReopen()
    {
        using var tmp = new TempStudioDir();
        var store = new UiStudioStore(tmp.DbPath);

        Assert.Equal(1, store.UpsertCreation(SampleCreation("st-a", "comic", 3)));
        Assert.Equal(2, store.UpsertCreation(SampleCreation("st-b", "single", 1)));

        var (foundSeen, seenAt, unreadAfterSeen) = store.MarkSeen("st-a");
        Assert.True(foundSeen);
        Assert.False(string.IsNullOrEmpty(seenAt));
        Assert.Equal(1, unreadAfterSeen);

        // Idempotent MarkSeen preserves original timestamp
        var (_, seenAt2, _) = store.MarkSeen("st-a");
        Assert.Equal(seenAt, seenAt2);

        var (foundRating, rating, _) = store.SetRating("st-a", "love");
        Assert.True(foundRating);
        Assert.Equal("love", rating);

        // Upsert on existing image creation preserves seen_at_utc and rating
        var updatedCreation = SampleCreation("st-a", "comic", 3) with { Title = "Revised Title" };
        Assert.Equal(1, store.UpsertCreation(updatedCreation));

        var reply = store.AddReply("st-b", "Turn page 2 into an aftermath museum tour.");
        Assert.NotNull(reply);
        var idea = store.AddIdea("Draw a Victorian weather bureau predicting meme tides.");
        Assert.Equal("queued", idea.Status);

        // Reopen DB cleanly from disk
        var reopened = new UiStudioStore(tmp.DbPath);
        var fetched = reopened.GetCreation("st-a");
        Assert.NotNull(fetched);
        Assert.Equal("Revised Title", fetched!.Title);
        Assert.Equal("love", fetched.Rating);
        Assert.Equal(seenAt, fetched.SeenAtUtc);
        Assert.Equal(3, fetched.Pages.Count);
        Assert.True(fetched.PlanningTrace.HasValue);
        Assert.Equal("Before and after eras", fetched.PlanningTrace!.Value.GetProperty("splitPlan").GetProperty("reason").GetString());

        var loved = reopened.ListCreations("loved", 10);
        Assert.Single(loved.Creations);
        Assert.Equal("st-a", loved.Creations[0].Id);
        Assert.Equal(0, loved.UnreadCount);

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
        using (var badTraceDoc = JsonDocument.Parse("[1, 2, 3]"))
        {
            Assert.Throws<InvalidDataException>(() => store.UpsertCreation(SampleCreation("st-bad-trace") with
            {
                PlanningTrace = badTraceDoc.RootElement.Clone(),
            }));
        }
        var largeValidString = JsonSerializer.Serialize(new { padding = new string('x', 250_000) });
        using (var largeValidDoc = JsonDocument.Parse(largeValidString))
        {
            store.UpsertCreation(SampleCreation("st-large-trace") with
            {
                PlanningTrace = largeValidDoc.RootElement.Clone(),
            });
            var storedLarge = store.GetCreation("st-large-trace");
            Assert.NotNull(storedLarge);
            Assert.True(storedLarge!.PlanningTrace.HasValue);
            Assert.Equal(250_000, storedLarge.PlanningTrace!.Value.GetProperty("padding").GetString()!.Length);
        }
        var giantString = JsonSerializer.Serialize(new { padding = new string('x', 515_000) });
        using (var giantDoc = JsonDocument.Parse(giantString))
        {
            Assert.Throws<InvalidDataException>(() => store.UpsertCreation(SampleCreation("st-huge-trace") with
            {
                PlanningTrace = giantDoc.RootElement.Clone(),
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
        Assert.Throws<InvalidDataException>(() => store.ListCreations("all", 99));
        Assert.Throws<InvalidDataException>(() => store.SetRating("st-x", "great"));
        Assert.Throws<InvalidDataException>(() => store.AddIdea("   "));
        Assert.Null(store.AddReply("missing-creation", "hello"));

        // Wrong status or empty published fails closed
        Assert.Throws<InvalidDataException>(() => store.UpsertCreation(SampleCreation("st-bad-status") with
        {
            Status = "unknown",
        }));
        Assert.Throws<InvalidDataException>(() => store.UpsertCreation(SampleCreation("st-empty-published", "single", 1) with
        {
            Status = "published",
            Pages = Array.Empty<StudioPageInput>(),
        }));

        // Rejected image creations can persist with zero rendered pages and surface their exact reason
        store.UpsertCreation(SampleCreation("st-rejected-1", "single", 1) with
        {
            Pages = Array.Empty<StudioPageInput>(),
            Status = "rejected",
            ErrorMessage = "gpt26-flare: Your request was rejected by the safety system.",
        });
        var rejected = store.GetCreation("st-rejected-1");
        Assert.NotNull(rejected);
        Assert.Equal("rejected", rejected!.Status);
        Assert.Contains("safety system", rejected.ErrorMessage);
        Assert.Empty(rejected.Pages);

        // Wrong schema_version fails closed on reopen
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

        // 1. Unauthenticated -> 401
        using (var r = await http.GetAsync("/api/admin/studio/creations"))
            Assert.Equal(HttpStatusCode.Unauthorized, r.StatusCode);

        // 2. Non-admin member cookie -> 403 on both API and studio.html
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

        // 3. Invalid Bearer -> 401 fail-closed even with valid owner cookie
        using (var req = new HttpRequestMessage(HttpMethod.Get, "/api/admin/studio/creations"))
        {
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", "wrong-token");
            req.Headers.Add("Cookie", $"{auth.SessionCookieName}={ownerCookie}");
            using var r = await http.SendAsync(req);
            Assert.Equal(HttpStatusCode.Unauthorized, r.StatusCode);
        }

        // 4. Valid Bearer does NOT grant access outside /api/admin/studio/*
        using (var req = new HttpRequestMessage(HttpMethod.Get, "/api/admin/summary"))
        {
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            using var r = await http.SendAsync(req);
            Assert.Equal(HttpStatusCode.Unauthorized, r.StatusCode);
        }

        // 5. Valid Bearer publishes image creation & lists it
        var creationJson = JsonSerializer.Serialize(SampleCreation("http-st-1", "single", 1));
        using (var req = new HttpRequestMessage(HttpMethod.Post, "/api/admin/studio/creations"))
        {
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            req.Content = new StringContent(creationJson, Encoding.UTF8, "application/json");
            using var r = await http.SendAsync(req);
            Assert.Equal(HttpStatusCode.OK, r.StatusCode);
        }

        // 6. Owner cookie write without X-Mic-Manage -> 403 CSRF guard
        using (var req = new HttpRequestMessage(HttpMethod.Post, "/api/admin/studio/ideas"))
        {
            req.Headers.Add("Cookie", $"{auth.SessionCookieName}={ownerCookie}");
            req.Content = new StringContent("{\"body\":\"No CSRF header\"}", Encoding.UTF8, "application/json");
            using var r = await http.SendAsync(req);
            Assert.Equal(HttpStatusCode.Forbidden, r.StatusCode);
        }

        // 7. Owner cookie write WITH X-Mic-Manage: 1 -> 200 OK
        using (var req = new HttpRequestMessage(HttpMethod.Post, "/api/admin/studio/ideas"))
        {
            req.Headers.Add("Cookie", $"{auth.SessionCookieName}={ownerCookie}");
            req.Headers.Add("X-Mic-Manage", "1");
            req.Content = new StringContent("{\"body\":\"Flood aftermath comic\"}", Encoding.UTF8, "application/json");
            using var r = await http.SendAsync(req);
            Assert.Equal(HttpStatusCode.OK, r.StatusCode);
        }

        // 8. Regenerate route fails closed without runner configured (503) and enforces CSRF (403)
        using (var req = new HttpRequestMessage(HttpMethod.Post, "/api/admin/studio/creations/http-st-1/regenerate"))
        {
            req.Headers.Add("Cookie", $"{auth.SessionCookieName}={ownerCookie}");
            req.Content = new StringContent("{\"generator\":\"google3\",\"prompt\":\"hello\"}", Encoding.UTF8, "application/json");
            using var r = await http.SendAsync(req);
            Assert.Equal(HttpStatusCode.Forbidden, r.StatusCode);
        }
        using (var req = new HttpRequestMessage(HttpMethod.Post, "/api/admin/studio/creations/http-st-1/regenerate"))
        {
            req.Headers.Add("Cookie", $"{auth.SessionCookieName}={ownerCookie}");
            req.Headers.Add("X-Mic-Manage", "1");
            req.Content = new StringContent("{\"generator\":\"google3\",\"prompt\":\"hello\"}", Encoding.UTF8, "application/json");
            using var r = await http.SendAsync(req);
            Assert.Equal(HttpStatusCode.ServiceUnavailable, r.StatusCode);
        }

        await app.StopAsync();
    }

    [Fact]
    public void StoreAllowsEmptyModeAndAppendsRegeneratedPagesAtomically()
    {
        using var tmp = new TempStudioDir();
        var store = new UiStudioStore(tmp.DbPath);

        // Mode is optional for new AI Art Studio image creations
        var initial = SampleCreation("st-regen-1", "single", 1) with { Mode = "" };
        store.UpsertCreation(initial);
        var fetched = store.GetCreation("st-regen-1");
        Assert.NotNull(fetched);
        Assert.Equal("", fetched!.Mode);

        // Appending a regenerated take updates pages, imageModels, localJobIds, cost, and planningTrace.renderJobs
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
            new { jobId = "job-regen-99", generator = "gpt26-flare", role = "regenerated", ok = true });
        Assert.NotNull(updated);
        Assert.Equal(2, updated!.Pages.Count);
        Assert.Equal(2, updated.Pages[1].PageNum);
        Assert.Equal("Regen · GPT Image 2.6 Flare", updated.Pages[1].Title);
        Assert.Contains("gpt26-flare", updated.ImageModels);
        Assert.Contains("job-regen-99", updated.LocalJobIds);
        Assert.True(updated.EstimatedCostUsd > initial.EstimatedCostUsd);
        Assert.True(updated.PlanningTrace.HasValue);
        Assert.Equal(1, updated.PlanningTrace!.Value.GetProperty("renderJobs").GetArrayLength());

        // Appending a regenerated page onto a rejected image creation promotes it to published
        store.UpsertCreation(SampleCreation("st-rejected-regen", "single", 1) with
        {
            Mode = "",
            Pages = Array.Empty<StudioPageInput>(),
            Status = "rejected",
            ErrorMessage = "upstream safety filter",
        });
        var promoted = store.AppendRegeneratedPage(
            "st-rejected-regen",
            regenPage,
            "job-regen-100",
            0.09,
            new { jobId = "job-regen-100", generator = "gpt26-flare", role = "regenerated", ok = true });
        Assert.NotNull(promoted);
        Assert.Equal("published", promoted!.Status);
        Assert.Equal("", promoted.ErrorMessage);
        Assert.Single(promoted.Pages);

        // Missing image creation returns null
        Assert.Null(store.AppendRegeneratedPage("no-such-creation", regenPage, "job-x", 0.0, null));
    }

    [Fact]
    public void StoreMigratesV3DatabaseToV4PreservingAllRowsAndForeignKeys()
    {
        using var tmp = new TempStudioDir();
        var csb = new SqliteConnectionStringBuilder { DataSource = tmp.DbPath, Pooling = false };
        using (var conn = new SqliteConnection(csb.ConnectionString))
        {
            conn.Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText =
                """
                CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                INSERT INTO meta (key, value) VALUES ('schema_version', '3');
                CREATE TABLE studio_drops (
                    id TEXT PRIMARY KEY,
                    created_at_utc TEXT NOT NULL,
                    title TEXT NOT NULL,
                    kind TEXT NOT NULL CHECK(kind IN ('single', 'comic')),
                    mode TEXT NOT NULL,
                    style_label TEXT NOT NULL,
                    author_model TEXT NOT NULL,
                    image_models_json TEXT NOT NULL,
                    split_writer_model TEXT NOT NULL DEFAULT '',
                    studio_note TEXT NOT NULL,
                    sparks_json TEXT NOT NULL,
                    source_prompt TEXT NOT NULL,
                    pages_json TEXT NOT NULL,
                    estimated_cost_usd REAL NOT NULL DEFAULT 0,
                    local_job_ids_json TEXT NOT NULL DEFAULT '[]',
                    planning_trace_json TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'published' CHECK(status IN ('published', 'rejected', 'failed')),
                    error_message TEXT NOT NULL DEFAULT '',
                    seen_at_utc TEXT,
                    rating TEXT NOT NULL DEFAULT '' CHECK(rating IN ('', 'love', 'meh')),
                    rating_updated_at_utc TEXT
                );
                CREATE INDEX ix_studio_drops_created ON studio_drops(created_at_utc DESC, id DESC);
                CREATE INDEX ix_studio_drops_seen ON studio_drops(seen_at_utc, created_at_utc DESC);
                INSERT INTO studio_drops (
                    id, created_at_utc, title, kind, mode, style_label,
                    author_model, image_models_json, studio_note, sparks_json,
                    source_prompt, pages_json, estimated_cost_usd, planning_trace_json, rating
                ) VALUES (
                    'st-legacy-1', '2026-12-15T10:00:00Z', 'Preserved Piece', 'single', '', 'Ink',
                    'gemini-4-neon', '["google3"]', 'Note', '["spark1"]',
                    'Prompt', '[{"pageNum":1,"title":"p1","imageUrl":"https://example.com/1.png","prompt":"Prompt"}]',
                    0.05, '{"contextSummary":{"dropReplies":["reply-a"]}}', 'love'
                );
                CREATE TABLE studio_drop_replies (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    drop_id TEXT NOT NULL REFERENCES studio_drops(id) ON DELETE CASCADE,
                    created_at_utc TEXT NOT NULL,
                    body TEXT NOT NULL,
                    consumed_at_utc TEXT,
                    consumed_by_drop_id TEXT
                );
                CREATE INDEX ix_studio_replies_drop ON studio_drop_replies(drop_id, id);
                INSERT INTO studio_drop_replies (drop_id, created_at_utc, body, consumed_by_drop_id)
                VALUES ('st-legacy-1', '2026-12-15T10:05:00Z', 'Keep reply', 'st-next');
                CREATE TABLE studio_ideas (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    created_at_utc TEXT NOT NULL,
                    body TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued', 'consumed')),
                    consumed_at_utc TEXT,
                    consumed_by_drop_id TEXT
                );
                INSERT INTO studio_ideas (created_at_utc, body, status, consumed_by_drop_id)
                VALUES ('2026-12-15T10:06:00Z', 'Keep idea', 'consumed', 'st-legacy-1');
                """;
            cmd.ExecuteNonQuery();
        }

        var migrated = new UiStudioStore(tmp.DbPath);
        var item = migrated.GetCreation("st-legacy-1");
        Assert.NotNull(item);
        Assert.Equal("Preserved Piece", item!.Title);
        Assert.Equal("love", item.Rating);
        Assert.Single(item.Replies);
        Assert.Equal("Keep reply", item.Replies[0].Body);
        Assert.Equal("st-next", item.Replies[0].ConsumedByCreationId);
        Assert.True(item.PlanningTrace.HasValue);
        Assert.Equal("reply-a", item.PlanningTrace!.Value.GetProperty("contextSummary").GetProperty("creationReplies")[0].GetString());
        Assert.Equal("st-legacy-1", migrated.ListIdeas(10)[0].ConsumedByCreationId);

        // Verify foreign key integrity and new replies work post-migration
        Assert.NotNull(migrated.AddReply("st-legacy-1", "Post-migration reply"));
        using var checkConn = new SqliteConnection(csb.ConnectionString);
        checkConn.Open();
        using var fkCmd = checkConn.CreateCommand();
        fkCmd.CommandText = "PRAGMA foreign_key_check;";
        using var r = fkCmd.ExecuteReader();
        Assert.False(r.Read());
    }
}
