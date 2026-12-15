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

    private static StudioDropUpsert SampleDrop(string id = "drop-001", string kind = "comic", int pages = 2)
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
    public void StorePersistsDropsPreservesRatingsAndTracksFeedbackAcrossReopen()
    {
        using var tmp = new TempStudioDir();
        var store = new UiStudioStore(tmp.DbPath);

        Assert.Equal(1, store.UpsertDrop(SampleDrop("drop-a", "comic", 3)));
        Assert.Equal(2, store.UpsertDrop(SampleDrop("drop-b", "single", 1)));

        var (foundSeen, seenAt, unreadAfterSeen) = store.MarkSeen("drop-a");
        Assert.True(foundSeen);
        Assert.False(string.IsNullOrEmpty(seenAt));
        Assert.Equal(1, unreadAfterSeen);

        // Idempotent MarkSeen preserves original timestamp
        var (_, seenAt2, _) = store.MarkSeen("drop-a");
        Assert.Equal(seenAt, seenAt2);

        var (foundRating, rating, _) = store.SetRating("drop-a", "love");
        Assert.True(foundRating);
        Assert.Equal("love", rating);

        // Upsert on existing drop preserves seen_at_utc and rating
        var updatedDrop = SampleDrop("drop-a", "comic", 3) with { Title = "Revised Title" };
        Assert.Equal(1, store.UpsertDrop(updatedDrop));

        var reply = store.AddReply("drop-b", "Turn page 2 into an aftermath museum tour.");
        Assert.NotNull(reply);
        var idea = store.AddIdea("Draw a Victorian weather bureau predicting meme tides.");
        Assert.Equal("queued", idea.Status);

        // Reopen DB cleanly from disk
        var reopened = new UiStudioStore(tmp.DbPath);
        var fetched = reopened.GetDrop("drop-a");
        Assert.NotNull(fetched);
        Assert.Equal("Revised Title", fetched!.Title);
        Assert.Equal("love", fetched.Rating);
        Assert.Equal(seenAt, fetched.SeenAtUtc);
        Assert.Equal(3, fetched.Pages.Count);
        Assert.True(fetched.PlanningTrace.HasValue);
        Assert.Equal("Before and after eras", fetched.PlanningTrace!.Value.GetProperty("splitPlan").GetProperty("reason").GetString());

        var loved = reopened.ListDrops("loved", 10);
        Assert.Single(loved.Drops);
        Assert.Equal("drop-a", loved.Drops[0].Id);
        Assert.Equal(0, loved.UnreadCount);

        var feedback = reopened.GetFeedback(unconsumedOnly: true, limit: 25);
        Assert.Single(feedback.Ideas);
        Assert.Single(feedback.Replies);
        Assert.Single(feedback.RecentRatings);

        var (ackedIdeas, ackedReplies) = reopened.AckFeedback(
            new[] { idea.Id },
            new[] { reply!.Id },
            "drop-c");
        Assert.Equal(1, ackedIdeas);
        Assert.Equal(1, ackedReplies);

        var feedbackAfterAck = reopened.GetFeedback(unconsumedOnly: true, limit: 25);
        Assert.Empty(feedbackAfterAck.Ideas);
        Assert.Empty(feedbackAfterAck.Replies);

        var ideasList = reopened.ListIdeas(10);
        Assert.Single(ideasList);
        Assert.Equal("consumed", ideasList[0].Status);
        Assert.Equal("drop-c", ideasList[0].ConsumedByDropId);
    }

    [Fact]
    public void StoreAndValidationFailClosedOnBadInputsAndWrongSchemaVersion()
    {
        using var tmp = new TempStudioDir();
        var store = new UiStudioStore(tmp.DbPath);

        Assert.Throws<InvalidDataException>(() => store.UpsertDrop(SampleDrop("bad id!")));
        using (var badTraceDoc = JsonDocument.Parse("[1, 2, 3]"))
        {
            Assert.Throws<InvalidDataException>(() => store.UpsertDrop(SampleDrop("drop-bad-trace") with
            {
                PlanningTrace = badTraceDoc.RootElement.Clone(),
            }));
        }
        var largeValidString = JsonSerializer.Serialize(new { padding = new string('x', 250_000) });
        using (var largeValidDoc = JsonDocument.Parse(largeValidString))
        {
            store.UpsertDrop(SampleDrop("drop-large-trace") with
            {
                PlanningTrace = largeValidDoc.RootElement.Clone(),
            });
            var storedLarge = store.GetDrop("drop-large-trace");
            Assert.NotNull(storedLarge);
            Assert.True(storedLarge!.PlanningTrace.HasValue);
            Assert.Equal(250_000, storedLarge.PlanningTrace!.Value.GetProperty("padding").GetString()!.Length);
        }
        var giantString = JsonSerializer.Serialize(new { padding = new string('x', 515_000) });
        using (var giantDoc = JsonDocument.Parse(giantString))
        {
            Assert.Throws<InvalidDataException>(() => store.UpsertDrop(SampleDrop("drop-huge-trace") with
            {
                PlanningTrace = giantDoc.RootElement.Clone(),
            }));
        }
        Assert.Throws<InvalidDataException>(() => store.UpsertDrop(SampleDrop("drop-bad-url") with
        {
            Pages = new[] { new StudioPageInput(1, "p1", "javascript:alert(1)") },
        }));
        Assert.Throws<InvalidDataException>(() => store.UpsertDrop(SampleDrop("drop-empty-pages", "single", 1) with
        {
            Pages = Array.Empty<StudioPageInput>(),
        }));
        Assert.Throws<InvalidDataException>(() => store.ListDrops("bogus", 10));
        Assert.Throws<InvalidDataException>(() => store.ListDrops("all", 99));
        Assert.Throws<InvalidDataException>(() => store.SetRating("drop-x", "great"));
        Assert.Throws<InvalidDataException>(() => store.AddIdea("   "));
        Assert.Null(store.AddReply("missing-drop", "hello"));

        // Wrong schema_version fails closed on reopen
        Assert.Throws<InvalidDataException>(() => store.UpsertDrop(SampleDrop("drop-bad-status") with
        {
            Status = "unknown",
        }));
        Assert.Throws<InvalidDataException>(() => store.UpsertDrop(SampleDrop("drop-empty-published", "single", 1) with
        {
            Status = "published",
            Pages = Array.Empty<StudioPageInput>(),
        }));

        // Rejected drops can persist with zero rendered pages and surface their exact reason
        store.UpsertDrop(SampleDrop("drop-rejected-1", "single", 1) with
        {
            Pages = Array.Empty<StudioPageInput>(),
            Status = "rejected",
            ErrorMessage = "gpt26-flare: Your request was rejected by the safety system.",
        });
        var rejected = store.GetDrop("drop-rejected-1");
        Assert.NotNull(rejected);
        Assert.Equal("rejected", rejected!.Status);
        Assert.Contains("safety system", rejected.ErrorMessage);
        Assert.Empty(rejected.Pages);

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
    public void StoreMigratesV1DatabaseToV2WithoutLosingExistingRows()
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
                INSERT INTO meta (key, value) VALUES ('schema_version', '1');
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
                    seen_at_utc TEXT,
                    rating TEXT NOT NULL DEFAULT '' CHECK(rating IN ('', 'love', 'meh')),
                    rating_updated_at_utc TEXT
                );
                INSERT INTO studio_drops (
                    id, created_at_utc, title, kind, mode, style_label,
                    author_model, image_models_json, studio_note, sparks_json,
                    source_prompt, pages_json, estimated_cost_usd, rating
                ) VALUES (
                    'legacy-drop-1', '2026-12-10T10:00:00Z', 'Legacy Drop', 'single', 'Deadpan', 'Cel',
                    'opus', '["gpt26-sunburst"]', 'Old note', '["spark1"]',
                    'Old prompt', '[{"pageNum":1,"title":"p1","imageUrl":"https://example.com/1.png","prompt":"Old prompt"}]',
                    0.25, 'love'
                );
                CREATE TABLE studio_drop_replies (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    drop_id TEXT NOT NULL REFERENCES studio_drops(id) ON DELETE CASCADE,
                    created_at_utc TEXT NOT NULL,
                    body TEXT NOT NULL,
                    consumed_at_utc TEXT,
                    consumed_by_drop_id TEXT
                );
                INSERT INTO studio_drop_replies (drop_id, created_at_utc, body) VALUES ('legacy-drop-1', '2026-12-10T10:05:00Z', 'Keep me');
                CREATE TABLE studio_ideas (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    created_at_utc TEXT NOT NULL,
                    body TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued', 'consumed')),
                    consumed_at_utc TEXT,
                    consumed_by_drop_id TEXT
                );
                INSERT INTO studio_ideas (created_at_utc, body) VALUES ('2026-12-10T10:06:00Z', 'Existing idea');
                """;
            cmd.ExecuteNonQuery();
        }

        var migrated = new UiStudioStore(tmp.DbPath);
        var legacy = migrated.GetDrop("legacy-drop-1");
        Assert.NotNull(legacy);
        Assert.Equal("Legacy Drop", legacy!.Title);
        Assert.Equal("love", legacy.Rating);
        Assert.Null(legacy.PlanningTrace);
        Assert.Single(legacy.Replies);
        Assert.Equal("Keep me", legacy.Replies[0].Body);
        Assert.Single(migrated.ListIdeas(10));

        // Verify schema_version updated to 3 and new planningTrace + status writes work
        migrated.UpsertDrop(SampleDrop("new-after-v2", "comic", 2));
        var updated = migrated.GetDrop("new-after-v2");
        Assert.NotNull(updated);
        Assert.Equal("published", updated!.Status);
        Assert.True(updated.PlanningTrace.HasValue);

        using var v3Conn = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = tmp.DbPath, Pooling = false }.ConnectionString);
        v3Conn.Open();
        using var verCmd = v3Conn.CreateCommand();
        verCmd.CommandText = "SELECT value FROM meta WHERE key = 'schema_version';";
        Assert.Equal("3", verCmd.ExecuteScalar() as string);
    }

    [Fact]
    public void StoreMigratesV2DatabaseToV3WithoutLosingExistingRows()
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
                INSERT INTO meta (key, value) VALUES ('schema_version', '2');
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
                    seen_at_utc TEXT,
                    rating TEXT NOT NULL DEFAULT '' CHECK(rating IN ('', 'love', 'meh')),
                    rating_updated_at_utc TEXT
                );
                INSERT INTO studio_drops (
                    id, created_at_utc, title, kind, mode, style_label,
                    author_model, image_models_json, studio_note, sparks_json,
                    source_prompt, pages_json, estimated_cost_usd, planning_trace_json
                ) VALUES (
                    'v2-drop-1', '2026-12-10T11:00:00Z', 'V2 Drop', 'single', 'Deadpan', 'Cel',
                    'gpt-6-astra', '["gpt26-sunburst"]', 'Note', '["spark1"]',
                    'Prompt', '[{"pageNum":1,"title":"p1","imageUrl":"https://example.com/1.png","prompt":"Prompt"}]',
                    0.25, '{"planningNotes":"From v2"}'
                );
                """;
            cmd.ExecuteNonQuery();
        }

        var migrated = new UiStudioStore(tmp.DbPath);
        var v2 = migrated.GetDrop("v2-drop-1");
        Assert.NotNull(v2);
        Assert.Equal("published", v2!.Status);
        Assert.Equal("", v2.ErrorMessage);
        Assert.Equal("From v2", v2.PlanningTrace!.Value.GetProperty("planningNotes").GetString());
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
        using (var r = await http.GetAsync("/api/admin/studio/drops"))
            Assert.Equal(HttpStatusCode.Unauthorized, r.StatusCode);

        // 2. Non-admin member cookie -> 403 on both API and studio.html
        using (var req = new HttpRequestMessage(HttpMethod.Get, "/api/admin/studio/drops"))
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
        using (var req = new HttpRequestMessage(HttpMethod.Get, "/api/admin/studio/drops"))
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

        // 5. Valid Bearer publishes drop & lists it
        var dropJson = JsonSerializer.Serialize(SampleDrop("http-drop-1", "single", 1));
        using (var req = new HttpRequestMessage(HttpMethod.Post, "/api/admin/studio/drops"))
        {
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            req.Content = new StringContent(dropJson, Encoding.UTF8, "application/json");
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
        using (var req = new HttpRequestMessage(HttpMethod.Post, "/api/admin/studio/drops/http-drop-1/regenerate"))
        {
            req.Headers.Add("Cookie", $"{auth.SessionCookieName}={ownerCookie}");
            req.Content = new StringContent("{\"generator\":\"google3\",\"prompt\":\"hello\"}", Encoding.UTF8, "application/json");
            using var r = await http.SendAsync(req);
            Assert.Equal(HttpStatusCode.Forbidden, r.StatusCode);
        }
        using (var req = new HttpRequestMessage(HttpMethod.Post, "/api/admin/studio/drops/http-drop-1/regenerate"))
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

        // Mode is optional for new AI Art Studio drops
        var initial = SampleDrop("drop-regen-1", "single", 1) with { Mode = "" };
        store.UpsertDrop(initial);
        var fetched = store.GetDrop("drop-regen-1");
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
            "drop-regen-1",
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

        // Appending a regenerated page onto a rejected drop promotes it to published
        store.UpsertDrop(SampleDrop("drop-rejected-regen", "single", 1) with
        {
            Mode = "",
            Pages = Array.Empty<StudioPageInput>(),
            Status = "rejected",
            ErrorMessage = "upstream safety filter",
        });
        var promoted = store.AppendRegeneratedPage(
            "drop-rejected-regen",
            regenPage,
            "job-regen-100",
            0.09,
            new { jobId = "job-regen-100", generator = "gpt26-flare", role = "regenerated", ok = true });
        Assert.NotNull(promoted);
        Assert.Equal("published", promoted!.Status);
        Assert.Equal("", promoted.ErrorMessage);
        Assert.Single(promoted.Pages);

        // Missing drop returns null
        Assert.Null(store.AppendRegeneratedPage("no-such-drop", regenPage, "job-x", 0.0, null));
    }
}
