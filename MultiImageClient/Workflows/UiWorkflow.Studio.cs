#nullable enable
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;

namespace MultiImageClient
{
    public partial class UiWorkflow
    {
        private const int MaxStudioBodyBytes = 16 * 1024 * 1024;
        private static readonly Regex StudioSizeRegex = new(@"\A\s*(\d+)x(\d+)\s*\z", RegexOptions.Compiled);

        private sealed record StudioRatingRequest(string? Rating);
        private sealed record StudioTextBodyRequest(string? Body);
        private sealed record StudioAckRequest(IReadOnlyList<long>? IdeaIds, IReadOnlyList<long>? ReplyIds, string? CreationId);
        private sealed record StudioRegeneratePagePrompt(string? Title, string? Prompt);
        private sealed record StudioRegenerateRequest(
            string? Prompt,
            string? Generator,
            string? Shape,
            int? SourcePageNum,
            string? Detail,
            string? Mode = null,
            int? SourceImagePageIndex = null,
            IReadOnlyList<StudioRegeneratePagePrompt>? PagePrompts = null,
            string? SplitWriter = null,
            string? SplitInstruction = null,
            string? StyleNote = null);

        private sealed class StudioComicRegenJobState
        {
            private readonly object _gate = new();

            public StudioComicRegenJobState(string jobId, string creationId, string mode, string generator, string generatorLabel, int pagesTotal)
            {
                JobId = jobId;
                CreationId = creationId;
                Mode = mode;
                Generator = generator;
                GeneratorLabel = generatorLabel;
                PagesTotal = pagesTotal;
                CreatedAtUtc = DateTimeOffset.UtcNow;
                Status = "running";
                Stage = mode == "comic_resplit" ? "splitting" : "rendering";
                StageDetail = mode == "comic_resplit"
                    ? "Splitting script into comic pages..."
                    : $"Starting {pagesTotal}-page comic render with {generatorLabel}...";
            }

            public string JobId { get; }
            public string CreationId { get; }
            public string Mode { get; }
            public string Generator { get; }
            public string GeneratorLabel { get; }
            public DateTimeOffset CreatedAtUtc { get; }
            public string Status { get; private set; }
            public string Stage { get; private set; }
            public string StageDetail { get; private set; }
            public int PagesDone { get; private set; }
            public int PagesTotal { get; private set; }
            public string ErrorCode { get; private set; } = "";
            public string Error { get; private set; } = "";
            public string RegeneratedCreationId { get; private set; } = "";

            public void SetStage(string stage, string detail, int? pagesTotal = null)
            {
                lock (_gate)
                {
                    Stage = stage;
                    StageDetail = detail;
                    if (pagesTotal.HasValue) PagesTotal = pagesTotal.Value;
                }
            }

            public int IncrementPagesDone(string generatorLabel)
            {
                lock (_gate)
                {
                    PagesDone += 1;
                    StageDetail = $"Rendered page {PagesDone} / {PagesTotal} with {generatorLabel}...";
                    return PagesDone;
                }
            }

            public void MarkSucceeded(string detail, string regeneratedCreationId)
            {
                lock (_gate)
                {
                    Status = "succeeded";
                    Stage = "done";
                    StageDetail = detail;
                    RegeneratedCreationId = regeneratedCreationId;
                }
            }

            public void MarkFailed(string code, string error)
            {
                lock (_gate)
                {
                    Status = "failed";
                    Stage = "failed";
                    ErrorCode = code;
                    Error = error;
                    StageDetail = error;
                }
            }

            public object ToStatusJson(StudioCreation? creation, StudioCreation? regeneratedCreation)
            {
                lock (_gate)
                {
                    return new
                    {
                        ok = Status != "failed",
                        status = Status,
                        mode = Mode,
                        jobId = JobId,
                        creationId = CreationId,
                        generator = Generator,
                        generatorLabel = GeneratorLabel,
                        stage = Stage,
                        stageDetail = StageDetail,
                        pagesDone = PagesDone,
                        pagesTotal = PagesTotal,
                        code = ErrorCode,
                        error = Error,
                        regeneratedCreationId = RegeneratedCreationId,
                        regeneratedCreation,
                        creation,
                    };
                }
            }
        }

        public static bool IsStudioBearerTokenValid(string? authorizationHeader, string? configuredToken)
        {
            if (string.IsNullOrWhiteSpace(configuredToken)) return false;
            if (string.IsNullOrWhiteSpace(authorizationHeader)) return false;
            var header = authorizationHeader.Trim();
            const string prefix = "Bearer ";
            if (!header.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return false;
            var presented = header[prefix.Length..].Trim();
            if (presented.Length == 0) return false;
            var expectedBytes = Encoding.UTF8.GetBytes(configuredToken.Trim());
            var presentedBytes = Encoding.UTF8.GetBytes(presented);
            return CryptographicOperations.FixedTimeEquals(expectedBytes, presentedBytes);
        }

        public static async Task<bool?> TryHandleStudioBearerAuthAsync(
            HttpContext ctx,
            string path,
            string? configuredToken,
            string clientIp)
        {
            if (!path.StartsWith("/api/admin/studio/", StringComparison.OrdinalIgnoreCase))
                return null;
            if (!ctx.Request.Headers.TryGetValue("Authorization", out var authHeaders) || authHeaders.Count == 0)
                return null;
            var authHeader = authHeaders.ToString();
            if (!IsStudioBearerTokenValid(authHeader, configuredToken))
            {
                Logger.Log($"UI studio: rejected invalid bearer token on {path} from {clientIp}.");
                ctx.Response.StatusCode = 401;
                ctx.Response.Headers.CacheControl = "no-store";
                await ctx.Response.WriteAsJsonAsync(new { error = "Invalid studio bearer token.", code = "invalid_studio_token" });
                return false;
            }
            ctx.Items["micUser"] = UiLoginLinks.OwnerLogin;
            ctx.Items["micStudioTokenAuth"] = true;
            return true;
        }

        private static bool HasStudioWritePrivilege(HttpContext ctx)
        {
            if (ctx.Items["micStudioTokenAuth"] as bool? == true)
                return true;
            return string.Equals(ctx.Request.Headers["X-Mic-Manage"].ToString(), "1", StringComparison.Ordinal);
        }

        private static IResult RejectStudio(HttpContext ctx, int statusCode, string code, string error)
        {
            var actor = ctx.Items["micUser"] as string ?? "anonymous";
            Logger.Log($"UI studio: rejected {ctx.Request.Method} {ctx.Request.Path.Value} -> {statusCode} ({code}, actor='{actor}'): {SanitizeSingleLineLogField(error, 200)}");
            return Results.Json(new { error, code }, statusCode: statusCode);
        }

        private static async Task<(bool Ok, T? Value, IResult? ErrorResult)> ReadStudioJsonAsync<T>(HttpContext ctx)
        {
            if (ctx.Request.ContentLength is > MaxStudioBodyBytes)
            {
                return (false, default, RejectStudio(ctx, 413, "payload_too_large", "Request payload exceeds 16 MiB limit."));
            }
            string raw;
            using (var ms = new MemoryStream())
            {
                var buffer = new byte[4096];
                int read;
                while ((read = await ctx.Request.Body.ReadAsync(buffer, 0, buffer.Length, ctx.RequestAborted)) > 0)
                {
                    if (ms.Length + read > MaxStudioBodyBytes)
                        return (false, default, RejectStudio(ctx, 413, "payload_too_large", "Request payload exceeds 16 MiB limit."));
                    ms.Write(buffer, 0, read);
                }
                raw = Encoding.UTF8.GetString(ms.ToArray());
            }
            if (string.IsNullOrWhiteSpace(raw))
                return (false, default, RejectStudio(ctx, 400, "empty_body", "JSON request body is required."));
            try
            {
                var parsed = JsonSerializer.Deserialize<T>(raw, new JsonSerializerOptions
                {
                    PropertyNameCaseInsensitive = true,
                });
                if (parsed == null)
                    return (false, default, RejectStudio(ctx, 400, "invalid_json", "Request body must be a JSON object."));
                return (true, parsed, null);
            }
            catch (JsonException ex)
            {
                return (false, default, RejectStudio(ctx, 400, "invalid_json", $"Malformed JSON request body: {ex.Message}"));
            }
        }

        public static void MapStudioRoutes(
            WebApplication app,
            Settings settings,
            UiAuth? auth,
            UiStudioStore studio,
            UiJobRegistry? jobs = null,
            UiJobRunner? runner = null,
            ConcurrentDictionary<string, Task>? activeJobs = null,
            UiCommunityStore? community = null,
            UiPromptArchive? promptArchive = null,
            bool allowEmptyArchiveCreator = false)
        {
            var feedbackJobs = new ConcurrentDictionary<string, StudioFeedbackJobState>(StringComparer.Ordinal);
            var comicRegenJobs = new ConcurrentDictionary<string, StudioComicRegenJobState>(StringComparer.Ordinal);

            app.MapGet("/api/admin/studio/creations", (
                HttpContext ctx,
                string? filter,
                int? limit,
                string? before) =>
            {
                ctx.Response.Headers.CacheControl = "no-store";
                if (!IsPromptArchiveAdmin(ctx, auth))
                    return RejectStudio(ctx, 403, "forbidden", "Admin access required.");
                try
                {
                    var page = studio.ListCreations(
                        filter: string.IsNullOrWhiteSpace(filter) ? "all" : filter,
                        limit: limit ?? 25,
                        beforeCreatedUtc: before);
                    var ideas = studio.ListIdeas();
                    return Results.Json(new
                    {
                        creations = page.Creations,
                        unreadCount = page.UnreadCount,
                        totalCount = page.TotalCount,
                        lovedCount = page.LovedCount,
                        ideas,
                    });
                }
                catch (InvalidDataException ex)
                {
                    return RejectStudio(ctx, 400, "invalid_query", ex.Message);
                }
                catch (Exception ex)
                {
                    return RejectStudio(ctx, 500, "studio_read_failed", ex.Message);
                }
            });

            app.MapGet("/api/admin/studio/creations/{id}", (HttpContext ctx, string id) =>
            {
                ctx.Response.Headers.CacheControl = "no-store";
                if (!IsPromptArchiveAdmin(ctx, auth))
                    return RejectStudio(ctx, 403, "forbidden", "Admin access required.");
                try
                {
                    var creation = studio.GetCreation(id);
                    if (creation == null)
                        return RejectStudio(ctx, 404, "creation_not_found", "Image creation not found.");
                    return Results.Json(new { creation });
                }
                catch (InvalidDataException ex)
                {
                    return RejectStudio(ctx, 400, "invalid_id", ex.Message);
                }
                catch (Exception ex)
                {
                    return RejectStudio(ctx, 500, "studio_read_failed", ex.Message);
                }
            });

            app.MapPost("/api/admin/studio/creations", async (HttpContext ctx) =>
            {
                ctx.Response.Headers.CacheControl = "no-store";
                if (!IsPromptArchiveAdmin(ctx, auth))
                    return RejectStudio(ctx, 403, "forbidden", "Admin access required.");
                if (!HasStudioWritePrivilege(ctx))
                    return RejectStudio(ctx, 403, "missing_manage_header", "Write requests require X-Mic-Manage: 1 or bearer token.");
                var (ok, input, err) = await ReadStudioJsonAsync<StudioCreationUpsert>(ctx);
                if (!ok || input == null) return err!;
                try
                {
                    var unreadCount = studio.UpsertCreation(input);
                    Logger.Log($"UI studio: published image creation '{input.Id}' ({input.Kind}, {input.Pages.Count} page(s))");
                    return Results.Json(new { ok = true, id = input.Id.Trim(), unreadCount });
                }
                catch (InvalidDataException ex)
                {
                    return RejectStudio(ctx, 400, "invalid_creation", ex.Message);
                }
                catch (Exception ex)
                {
                    return RejectStudio(ctx, 500, "studio_write_failed", ex.Message);
                }
            });

            app.MapPost("/api/admin/studio/creations/{id}/seen", (HttpContext ctx, string id) =>
            {
                ctx.Response.Headers.CacheControl = "no-store";
                if (!IsPromptArchiveAdmin(ctx, auth))
                    return RejectStudio(ctx, 403, "forbidden", "Admin access required.");
                if (!HasStudioWritePrivilege(ctx))
                    return RejectStudio(ctx, 403, "missing_manage_header", "Write requests require X-Mic-Manage: 1 or bearer token.");
                try
                {
                    var (found, seenAtUtc, unreadCount) = studio.MarkSeen(id);
                    if (!found)
                        return RejectStudio(ctx, 404, "creation_not_found", "Image creation not found.");
                    return Results.Json(new { ok = true, id, seenAtUtc, unreadCount });
                }
                catch (InvalidDataException ex)
                {
                    return RejectStudio(ctx, 400, "invalid_id", ex.Message);
                }
                catch (Exception ex)
                {
                    return RejectStudio(ctx, 500, "studio_write_failed", ex.Message);
                }
            });

            app.MapPost("/api/admin/studio/creations/{id}/rating", async (HttpContext ctx, string id) =>
            {
                ctx.Response.Headers.CacheControl = "no-store";
                if (!IsPromptArchiveAdmin(ctx, auth))
                    return RejectStudio(ctx, 403, "forbidden", "Admin access required.");
                if (!HasStudioWritePrivilege(ctx))
                    return RejectStudio(ctx, 403, "missing_manage_header", "Write requests require X-Mic-Manage: 1 or bearer token.");
                var (ok, req, err) = await ReadStudioJsonAsync<StudioRatingRequest>(ctx);
                if (!ok || req == null) return err!;
                try
                {
                    var (found, rating, updatedAt) = studio.SetRating(id, req.Rating);
                    if (!found)
                        return RejectStudio(ctx, 404, "creation_not_found", "Image creation not found.");
                    return Results.Json(new { ok = true, id, rating, ratingUpdatedAtUtc = updatedAt, unreadCount = studio.GetUnreadCount() });
                }
                catch (InvalidDataException ex)
                {
                    return RejectStudio(ctx, 400, "invalid_rating", ex.Message);
                }
                catch (Exception ex)
                {
                    return RejectStudio(ctx, 500, "studio_write_failed", ex.Message);
                }
            });

            app.MapPost("/api/admin/studio/creations/{id}/reply", async (HttpContext ctx, string id) =>
            {
                ctx.Response.Headers.CacheControl = "no-store";
                if (!IsPromptArchiveAdmin(ctx, auth))
                    return RejectStudio(ctx, 403, "forbidden", "Admin access required.");
                if (!HasStudioWritePrivilege(ctx))
                    return RejectStudio(ctx, 403, "missing_manage_header", "Write requests require X-Mic-Manage: 1 or bearer token.");
                var (ok, req, err) = await ReadStudioJsonAsync<StudioTextBodyRequest>(ctx);
                if (!ok || req == null) return err!;
                try
                {
                    var reply = studio.AddReply(id, req.Body);
                    if (reply == null)
                        return RejectStudio(ctx, 404, "creation_not_found", "Image creation not found.");
                    return Results.Json(new { ok = true, reply, unreadCount = studio.GetUnreadCount() });
                }
                catch (InvalidDataException ex)
                {
                    return RejectStudio(ctx, 400, "invalid_reply", ex.Message);
                }
                catch (Exception ex)
                {
                    return RejectStudio(ctx, 500, "studio_write_failed", ex.Message);
                }
            });

            app.MapGet("/api/admin/studio/ideas", (HttpContext ctx, int? limit) =>
            {
                ctx.Response.Headers.CacheControl = "no-store";
                if (!IsPromptArchiveAdmin(ctx, auth))
                    return RejectStudio(ctx, 403, "forbidden", "Admin access required.");
                try
                {
                    return Results.Json(new { ideas = studio.ListIdeas(limit ?? 25) });
                }
                catch (InvalidDataException ex)
                {
                    return RejectStudio(ctx, 400, "invalid_query", ex.Message);
                }
                catch (Exception ex)
                {
                    return RejectStudio(ctx, 500, "studio_read_failed", ex.Message);
                }
            });

            app.MapPost("/api/admin/studio/ideas", async (HttpContext ctx) =>
            {
                ctx.Response.Headers.CacheControl = "no-store";
                if (!IsPromptArchiveAdmin(ctx, auth))
                    return RejectStudio(ctx, 403, "forbidden", "Admin access required.");
                if (!HasStudioWritePrivilege(ctx))
                    return RejectStudio(ctx, 403, "missing_manage_header", "Write requests require X-Mic-Manage: 1 or bearer token.");
                var (ok, req, err) = await ReadStudioJsonAsync<StudioTextBodyRequest>(ctx);
                if (!ok || req == null) return err!;
                try
                {
                    var idea = studio.AddIdea(req.Body);
                    Logger.Log($"UI studio: queued new owner idea #{idea.Id}");
                    return Results.Json(new { ok = true, idea });
                }
                catch (InvalidDataException ex)
                {
                    return RejectStudio(ctx, 400, "invalid_idea", ex.Message);
                }
                catch (Exception ex)
                {
                    return RejectStudio(ctx, 500, "studio_write_failed", ex.Message);
                }
            });

            app.MapGet("/api/admin/studio/feedback", (HttpContext ctx, int? unconsumed, int? limit) =>
            {
                ctx.Response.Headers.CacheControl = "no-store";
                if (!IsPromptArchiveAdmin(ctx, auth))
                    return RejectStudio(ctx, 403, "forbidden", "Admin access required.");
                try
                {
                    var payload = studio.GetFeedback(
                        unconsumedOnly: (unconsumed ?? 1) != 0,
                        limit: limit);
                    return Results.Json(payload);
                }
                catch (InvalidDataException ex)
                {
                    return RejectStudio(ctx, 400, "invalid_query", ex.Message);
                }
                catch (Exception ex)
                {
                    return RejectStudio(ctx, 500, "studio_read_failed", ex.Message);
                }
            });

            app.MapPost("/api/admin/studio/feedback/ack", async (HttpContext ctx) =>
            {
                ctx.Response.Headers.CacheControl = "no-store";
                if (!IsPromptArchiveAdmin(ctx, auth))
                    return RejectStudio(ctx, 403, "forbidden", "Admin access required.");
                if (!HasStudioWritePrivilege(ctx))
                    return RejectStudio(ctx, 403, "missing_manage_header", "Write requests require X-Mic-Manage: 1 or bearer token.");
                var (ok, req, err) = await ReadStudioJsonAsync<StudioAckRequest>(ctx);
                if (!ok || req == null) return err!;
                try
                {
                    var (ackedIdeas, ackedReplies) = studio.AckFeedback(req.IdeaIds, req.ReplyIds, req.CreationId);
                    return Results.Json(new { ok = true, ackedIdeas, ackedReplies });
                }
                catch (InvalidDataException ex)
                {
                    return RejectStudio(ctx, 400, "invalid_ack", ex.Message);
                }
                catch (Exception ex)
                {
                    return RejectStudio(ctx, 500, "studio_write_failed", ex.Message);
                }
            });

            app.MapPost("/api/admin/studio/creations/{id}/regenerate", async (HttpContext ctx, string id) =>
            {
                ctx.Response.Headers.CacheControl = "no-store";
                if (!IsPromptArchiveAdmin(ctx, auth))
                    return RejectStudio(ctx, 403, "forbidden", "Admin access required.");
                if (!HasStudioWritePrivilege(ctx))
                    return RejectStudio(ctx, 403, "missing_manage_header", "Write requests require X-Mic-Manage: 1 or bearer token.");
                if (jobs == null || runner == null || activeJobs == null)
                    return RejectStudio(ctx, 503, "regen_unavailable", "Image runner is not configured on this instance.");
                var diskProblem = DescribeDiskCapacityProblem(settings);
                if (diskProblem != null)
                    return RejectStudio(ctx, 503, "disk_capacity", diskProblem);

                var (ok, req, err) = await ReadStudioJsonAsync<StudioRegenerateRequest>(ctx);
                if (!ok || req == null) return err!;

                StudioCreation? creation;
                try
                {
                    creation = studio.GetCreation(id);
                }
                catch (InvalidDataException ex)
                {
                    return RejectStudio(ctx, 400, "invalid_id", ex.Message);
                }
                if (creation == null)
                    return RejectStudio(ctx, 404, "creation_not_found", "Image creation not found.");

                var modeRaw = (req.Mode ?? "base").Trim().ToLowerInvariant();
                if (modeRaw is not ("base" or "descriptor" or "comic_all_pages" or "comic_resplit"))
                    return RejectStudio(ctx, 400, "invalid_mode", "mode must be 'base', 'descriptor', 'comic_all_pages', or 'comic_resplit'.");
                var isDescriptor = string.Equals(modeRaw, "descriptor", StringComparison.Ordinal);
                var isFullComic = modeRaw is "comic_all_pages" or "comic_resplit";

                var generator = (req.Generator ?? "").Trim();
                if (generator.Length == 0)
                    return RejectStudio(ctx, 400, "missing_generator", "Choose an image model first.");
                if (UiJobRunner.IsAnalysisKey(generator) || !UiJobRunner.IsImageGeneratorKey(generator))
                    return RejectStudio(ctx, 400, "invalid_generator", $"'{generator}' is not a supported image generator.");
                if (!runner.IsAvailable(generator))
                    return RejectStudio(ctx, 400, "unavailable_generator", $"{generator} is unavailable: {runner.DescribeAvailabilityProblem(generator)}");
                if (isDescriptor && !UiJobRunner.IsImageCapable(generator))
                    return RejectStudio(ctx, 400, "generator_not_image_capable", $"{GeneratorPresentation.UiDisplayName(generator)} does not support image-to-image editing required for Descriptor takes.");

                var shape = (req.Shape ?? "").Trim().ToLowerInvariant();
                if (shape.Length == 0)
                    return RejectStudio(ctx, 400, "missing_shape", "shape is required (positive integer W:H or auto).");
                if (!UiShapeMapping.IsKnownShape(shape))
                    return RejectStudio(ctx, 400, "unknown_shape", $"Unknown shape '{shape}'. Expected positive integer W:H or one of: {string.Join(", ", UiShapeMapping.Shapes)}.");

                var detail = (req.Detail ?? "").Trim().ToLowerInvariant();
                if (detail.Length == 0)
                    return RejectStudio(ctx, 400, "missing_detail", $"detail is required ({string.Join(", ", UiShapeMapping.Details)}).");
                if (!UiShapeMapping.IsKnownDetail(detail))
                    return RejectStudio(ctx, 400, "invalid_detail", $"detail must be {string.Join(", ", UiShapeMapping.Details)}.");

                if (isFullComic)
                {
                    var genDisplay = GeneratorPresentation.UiDisplayName(generator);
                    var maxPageChars = UiJobRunner.MaxPromptCharsFor(generator, imageSent: false);
                    var validatedPagePrompts = new List<(string Title, string Prompt)>();
                    ManagerDefinition? splitDef = null;
                    var sourceScript = "";
                    var splitInstruction = "";
                    var styleNote = (req.StyleNote ?? "").Trim();

                    if (string.Equals(modeRaw, "comic_all_pages", StringComparison.Ordinal))
                    {
                        if (req.PagePrompts == null || req.PagePrompts.Count == 0)
                            return RejectStudio(ctx, 400, "missing_page_prompts", "At least one page prompt is required to regenerate the entire comic.");
                        for (var i = 0; i < req.PagePrompts.Count; i++)
                        {
                            var pp = req.PagePrompts[i];
                            var cleanP = UiJobRunner.PromptFromFormField(pp?.Prompt ?? "");
                            if (cleanP.Length == 0)
                                return RejectStudio(ctx, 400, "missing_page_prompt", $"Page {i + 1} prompt cannot be empty.");
                            if (maxPageChars.HasValue && cleanP.EnumerateRunes().Count() > maxPageChars.Value)
                            {
                                return RejectStudio(
                                    ctx,
                                    400,
                                    "prompt_too_long",
                                    $"Page {i + 1} prompt has {cleanP.EnumerateRunes().Count():N0} characters; {genDisplay} accepts at most {maxPageChars.Value:N0}.");
                            }
                            var cleanT = (pp?.Title ?? "").Trim();
                            validatedPagePrompts.Add((cleanT.Length > 0 ? cleanT : $"Page {i + 1}", cleanP));
                        }
                    }
                    else
                    {
                        sourceScript = UiJobRunner.PromptFromFormField(req.Prompt ?? "");
                        if (sourceScript.Length == 0)
                            return RejectStudio(ctx, 400, "missing_prompt", "Source comic script/prompt is required to re-split.");
                        splitInstruction = (req.SplitInstruction ?? "").Trim();
                        if (splitInstruction.Length == 0)
                            return RejectStudio(ctx, 400, "missing_split_instruction", "Comic split instruction is required to re-split.");
                        var splitRaw = (req.SplitWriter ?? "").Trim();
                        splitDef = ManagerCatalog.FindByKeyOrModel(splitRaw);
                        if (splitDef == null)
                            return RejectStudio(ctx, 400, "invalid_split_writer", $"Unknown comic split writer '{splitRaw}'.");
                        var splitProb = ManagerCatalog.DescribeAvailabilityProblem(splitDef, settings);
                        if (splitProb != null)
                            return RejectStudio(ctx, 400, "unavailable_split_writer", $"Comic split writer {splitDef.Label} is unavailable: {splitProb}");
                    }

                    if (comicRegenJobs.Count > 100)
                    {
                        var cutoff = DateTimeOffset.UtcNow.AddHours(-24);
                        foreach (var kv in comicRegenJobs)
                        {
                            if (kv.Value.Status != "running" && kv.Value.CreatedAtUtc < cutoff)
                                comicRegenJobs.TryRemove(kv.Key, out _);
                        }
                    }

                    var comicJobId = $"cregen-{Guid.NewGuid():N}"[..19];
                    var comicState = new StudioComicRegenJobState(
                        comicJobId,
                        creation.Id,
                        modeRaw,
                        generator,
                        genDisplay,
                        validatedPagePrompts.Count);
                    comicRegenJobs[comicJobId] = comicState;

                    var comicAuthUser = ctx.Items["micUser"] as string ?? "";
                    var comicCreatedBy = string.IsNullOrWhiteSpace(comicAuthUser) ? "studio-regen" : comicAuthUser;
                    var sourceCreation = creation;

                    _ = Task.Run(async () =>
                    {
                        try
                        {
                            var pagesToRender = new List<(string Title, string Prompt)>(validatedPagePrompts);
                            var resolvedShape = shape;
                            var splitCostUsd = 0.0;
                            var splitSummary = "";
                            var usedSplitWriterKey = sourceCreation.SplitWriterModel;

                            if (string.Equals(modeRaw, "comic_resplit", StringComparison.Ordinal))
                            {
                                comicState.SetStage("splitting", $"{splitDef!.Label} splitting comic script into pages...");
                                var partBudget = maxPageChars ?? PromptSplit.DefaultUnconstrainedPartBudget;
                                var splitMsg = PromptSplit.BuildUserMessage(
                                    splitInstruction,
                                    styleNote,
                                    partBudget,
                                    sourceScript,
                                    shape,
                                    imageAttached: false);
                                var splitClient = ManagerCatalog.Build(splitDef, settings, expectJson: true);
                                var splitOutcome = await PromptSplit.RequestAsync(splitClient, splitMsg, partBudget, splitDef.Label, CancellationToken.None);
                                splitCostUsd = (double)(ManagerCatalog.EstimateCostUsd(splitDef, splitOutcome.InputTokens, splitOutcome.OutputTokens, DateTimeOffset.UtcNow) ?? 0m);
                                if (!string.IsNullOrWhiteSpace(splitOutcome.Error) || splitOutcome.Plan == null || splitOutcome.Plan.Parts.Count == 0)
                                {
                                    throw new InvalidOperationException($"Comic split via {splitDef.Label} failed: {splitOutcome.Error ?? "no split pages returned"}.");
                                }
                                var splitPlan = splitOutcome.Plan;
                                resolvedShape = shape != "auto" ? shape : (splitPlan.SuggestedShape ?? "").Trim();
                                if (string.IsNullOrWhiteSpace(resolvedShape) || !UiShapeMapping.IsKnownShape(resolvedShape))
                                {
                                    throw new InvalidOperationException($"Comic split via {splitDef.Label} returned invalid suggested shape '{splitPlan.SuggestedShape}'.");
                                }
                                pagesToRender = splitPlan.Parts.Select(p => (p.Title, p.Prompt)).ToList();
                                splitSummary = $"{splitPlan.ImageCount} pages · shape {resolvedShape} — {splitPlan.Reason}";
                                usedSplitWriterKey = splitDef.Key;
                            }

                            var totalPages = pagesToRender.Count;
                            comicState.SetStage("rendering", $"Rendering {totalPages}-page comic with {genDisplay}...", pagesTotal: totalPages);

                            var pageSlots = new (string JobId, string ImageUrl, string Size, int? Width, int? Height, double CostUsd)[totalPages];
                            using var gate = new SemaphoreSlim(Math.Max(1, runner.MaxPendingJobs));
                            var pageTasks = new Task[totalPages];
                            for (var pIdx = 0; pIdx < totalPages; pIdx++)
                            {
                                var capturedIdx = pIdx;
                                var capturedPrompt = pagesToRender[capturedIdx].Prompt;
                                pageTasks[capturedIdx] = Task.Run(async () =>
                                {
                                    await gate.WaitAsync();
                                    try
                                    {
                                        var rendered = await RunStudioFeedbackRenderJobAsync(
                                            capturedPrompt,
                                            generator,
                                            resolvedShape,
                                            detail,
                                            comicAuthUser,
                                            comicCreatedBy,
                                            jobs,
                                            runner,
                                            activeJobs,
                                            community,
                                            promptArchive,
                                            allowEmptyArchiveCreator);
                                        pageSlots[capturedIdx] = rendered;
                                        comicState.IncrementPagesDone(genDisplay);
                                    }
                                    finally
                                    {
                                        gate.Release();
                                    }
                                });
                            }
                            await Task.WhenAll(pageTasks);

                            var renderedPages = new List<StudioPageInput>(totalPages);
                            var localJobIds = new List<string>(totalPages);
                            var renderJobsMeta = new List<object>(totalPages);
                            var renderCostTotal = 0.0;
                            for (var pIdx = 0; pIdx < totalPages; pIdx++)
                            {
                                var slot = pageSlots[pIdx];
                                renderCostTotal += slot.CostUsd;
                                localJobIds.Add(slot.JobId);
                                renderedPages.Add(new StudioPageInput(
                                    PageNum: pIdx + 1,
                                    Title: pagesToRender[pIdx].Title,
                                    ImageUrl: slot.ImageUrl,
                                    Prompt: pagesToRender[pIdx].Prompt,
                                    Width: slot.Width,
                                    Height: slot.Height,
                                    Generator: generator));
                                renderJobsMeta.Add(new
                                {
                                    jobId = slot.JobId,
                                    generator,
                                    role = "comic-page",
                                    pageNum = pIdx + 1,
                                    detail,
                                    shape = resolvedShape,
                                    size = slot.Size,
                                    costUsd = Math.Round(slot.CostUsd, 4),
                                    ok = true,
                                });
                            }

                            var origTeaser = "";
                            object origSources = Array.Empty<object>();
                            if (sourceCreation.Details.HasValue && sourceCreation.Details.Value.ValueKind == JsonValueKind.Object)
                            {
                                var detEl = sourceCreation.Details.Value;
                                if (detEl.TryGetProperty("teaser", out var tEl) && tEl.ValueKind == JsonValueKind.String)
                                    origTeaser = tEl.GetString() ?? "";
                                if (detEl.TryGetProperty("sources", out var sEl) && sEl.ValueKind == JsonValueKind.Array)
                                    origSources = sEl.Clone();
                            }

                            var nowUtc = DateTimeOffset.UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ", CultureInfo.InvariantCulture);
                            var stamp = DateTimeOffset.UtcNow.ToString("yyyyMMdd-HHmmss", CultureInfo.InvariantCulture);
                            var newCreationId = $"regen-{stamp}-{Guid.NewGuid().ToString("N")[..6]}";
                            var newTitle = $"{sourceCreation.Title} · {genDisplay}";
                            var totalCost = Math.Round(splitCostUsd + renderCostTotal, 4);

                            var prepRows = new List<string[]>
                            {
                                new[] { "Triggered by", $"studio full-comic regenerate ({comicCreatedBy})" },
                                new[] { "Regenerated from", $"{sourceCreation.Title} ({sourceCreation.Id})" },
                                new[] { "Regeneration mode", modeRaw == "comic_resplit" ? "Re-split from source script" : "Re-render existing page prompts" },
                                new[] { "Generator", $"{genDisplay} ({generator})" },
                                new[] { "Render detail", detail },
                                new[] { "Aspect ratio", resolvedShape },
                            };
                            if (splitDef != null)
                            {
                                prepRows.Add(new[] { "Comic split writer", $"{splitDef.Label} ({splitDef.Key})" });
                                prepRows.Add(new[] { "Split plan", splitSummary });
                            }

                            var promptBlocks = new List<object>();
                            if (!string.IsNullOrWhiteSpace(styleNote))
                                promptBlocks.Add(new { type = "text", label = "Style Note", text = styleNote });
                            if (!string.IsNullOrWhiteSpace(splitInstruction))
                                promptBlocks.Add(new { type = "text", label = "Comic Split Instruction", text = splitInstruction });
                            var finalSourcePrompt = string.IsNullOrWhiteSpace(sourceScript) ? sourceCreation.SourcePrompt : sourceScript;
                            if (!string.IsNullOrWhiteSpace(finalSourcePrompt))
                                promptBlocks.Add(new { type = "code", label = "Source Prompt", text = finalSourcePrompt });

                            var newDetailsObj = new
                            {
                                teaser = origTeaser,
                                sources = origSources,
                                regeneratedFromId = sourceCreation.Id,
                                renderJobs = renderJobsMeta,
                                sections = new object[]
                                {
                                    new
                                    {
                                        title = "Preparation & Random Choices",
                                        badge = $"Regenerated from {sourceCreation.Id}",
                                        blocks = new object[]
                                        {
                                            new { type = "kv", items = prepRows },
                                        },
                                    },
                                    new
                                    {
                                        title = "Prompt & Style",
                                        badge = $"comic ({totalPages}p)",
                                        blocks = promptBlocks,
                                    },
                                },
                            };

                            var upsert = new StudioCreationUpsert(
                                Id: newCreationId,
                                CreatedAtUtc: nowUtc,
                                Title: newTitle,
                                Kind: "comic",
                                StyleLabel: sourceCreation.StyleLabel,
                                AuthorModel: sourceCreation.AuthorModel,
                                ImageModels: new[] { generator },
                                SplitWriterModel: usedSplitWriterKey,
                                StudioNote: sourceCreation.StudioNote,
                                SourcePrompt: finalSourcePrompt,
                                Pages: renderedPages,
                                EstimatedCostUsd: totalCost,
                                LocalJobIds: localJobIds,
                                Details: JsonSerializer.SerializeToElement(newDetailsObj));
                            studio.UpsertCreation(upsert);
                            studio.RecordLinkedComicRegen(sourceCreation.Id, new
                            {
                                regeneratedCreationId = newCreationId,
                                generator,
                                mode = modeRaw,
                                pageCount = totalPages,
                                createdAtUtc = nowUtc,
                                costUsd = totalCost,
                            });
                            Logger.Log($"UI studio full-comic regen ({modeRaw}): published '{newCreationId}' ({totalPages} pages on {generator}, ${totalCost:F4}) from '{sourceCreation.Id}'.");
                            comicState.MarkSucceeded($"Published {totalPages}-page comic '{newTitle}'.", newCreationId);
                        }
                        catch (Exception ex)
                        {
                            Logger.Log($"UI studio full-comic regen '{comicJobId}' ({modeRaw}) from '{sourceCreation.Id}' failed: {ex}");
                            comicState.MarkFailed("comic_regen_failed", ex.Message);
                        }
                    });

                    Logger.Log($"UI studio full-comic regen ({modeRaw}): started '{comicJobId}' ({generator}, shape={shape}, pages={validatedPagePrompts.Count}) for '{creation.Id}'.");
                    return Results.Json(comicState.ToStatusJson(creation, null), statusCode: 202);
                }

                var prompt = UiJobRunner.PromptFromFormField(req.Prompt ?? "");
                if (prompt.Length == 0)
                    return RejectStudio(ctx, 400, "missing_prompt", "Prompt is required.");
                var maxChars = UiJobRunner.MaxPromptCharsFor(generator, imageSent: isDescriptor);
                if (maxChars.HasValue && prompt.EnumerateRunes().Count() > maxChars.Value)
                {
                    return RejectStudio(
                        ctx,
                        400,
                        "prompt_too_long",
                        $"Prompt has {prompt.EnumerateRunes().Count():N0} characters; {GeneratorPresentation.UiDisplayName(generator)} accepts at most {maxChars.Value:N0}.");
                }

                if (req.SourcePageNum.HasValue && req.SourcePageNum.Value <= 0)
                    return RejectStudio(ctx, 400, "invalid_source_page_num", "sourcePageNum must be >= 1 when specified.");

                int? resolvedSourceImagePageIdx = null;
                var inputImagePaths = Array.Empty<string>();
                if (isDescriptor)
                {
                    if (creation.Pages.Count == 0)
                        return RejectStudio(ctx, 400, "no_source_image", "Cannot generate a Descriptor take because this creation has no rendered image yet.");
                    var srcIdx = req.SourceImagePageIndex ?? 0;
                    if (srcIdx < 0 || srcIdx >= creation.Pages.Count)
                        return RejectStudio(ctx, 400, "invalid_source_image_page_index", $"sourceImagePageIndex must be between 0 and {creation.Pages.Count - 1}.");
                    resolvedSourceImagePageIdx = srcIdx;
                    var sourcePage = creation.Pages[srcIdx];
                    try
                    {
                        var (_, rawBytes) = await StudioFeedbackRunner.LoadStudioPageImageAsync(sourcePage, jobs, runner, ctx.RequestAborted);
                        var (savedPath, _, _, _, _) = await SaveConformedInputImageAsync(rawBytes, "studio_desc", settings);
                        inputImagePaths = new[] { savedPath };
                    }
                    catch (Exception ex)
                    {
                        return RejectStudio(ctx, 502, "source_image_load_failed", $"Could not load source image for Descriptor edit: {ex.Message}");
                    }
                }

                if (!runner.TryAcquireJobAdmission(out var admission))
                {
                    return RejectStudio(
                        ctx,
                        503,
                        "queue_full",
                        $"The UI queue is full ({runner.MaxPendingJobs} pending jobs). Try again after a job finishes.");
                }

                var authUser = ctx.Items["micUser"] as string ?? "";
                var createdBy = string.IsNullOrWhiteSpace(authUser) ? "studio-regen" : authUser;
                var genKeys = new List<string> { generator };
                var job = new UiJob
                {
                    Prompt = prompt,
                    CreatedBy = createdBy,
                    CreatorLogin = authUser,
                    GeneratorKeys = genKeys,
                    InputImagePaths = inputImagePaths,
                };
                var spec = new UiJobSpec
                {
                    GeneratorKeys = genKeys,
                    Quality = "high",
                    Moderation = "low",
                    ImageCount = 1,
                    Shape = shape,
                    Detail = detail,
                    GeneratorExtraTexts = new Dictionary<string, string>(StringComparer.Ordinal),
                    CondensedPrompts = new Dictionary<string, UiCondensedPrompt>(StringComparer.Ordinal),
                };

                jobs.Add(job);
                promptArchive?.TryRecordLiveJob(job, allowEmptyArchiveCreator);
                try
                {
                    community?.RecordGenerationStart(
                        job.CreatorLogin,
                        job.CreatedBy,
                        job.Id,
                        new DateTimeOffset(UiJobStorage.EnsureUtc(job.CreatedAt)).ToUnixTimeMilliseconds());
                }
                catch (Exception ex)
                {
                    admission?.Dispose();
                    return RejectStudio(ctx, 500, "community_record_failed", $"Could not record generation start: {ex.Message}");
                }

                job.Emit(new
                {
                    type = "accepted",
                    gens = genKeys,
                    hasImage = inputImagePaths.Length > 0,
                    inputCount = inputImagePaths.Length,
                    shape,
                    detail = spec.Detail,
                    quality = spec.Quality,
                    moderation = spec.Moderation,
                    n = 1,
                    generatorExtraTexts = spec.GeneratorExtraTexts,
                    prompt,
                    at = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                });

                var sourcePageNum = req.SourcePageNum;
                var targetCreationId = creation.Id;
                var genDisplayName = GeneratorPresentation.UiDisplayName(generator);
                activeJobs[job.Id] = Task.Run(async () =>
                {
                    try
                    {
                        await runner.RunJobAsync(job, spec);
                        var parsedResult = ExtractStudioGenResult(job, generator);
                        if (parsedResult.Ok && !string.IsNullOrWhiteSpace(parsedResult.ImageUrl))
                        {
                            var takeTitle = isDescriptor
                                ? (sourcePageNum.HasValue
                                    ? $"Page {sourcePageNum.Value} Descriptor · {genDisplayName}"
                                    : $"Descriptor · {genDisplayName}")
                                : (sourcePageNum.HasValue
                                    ? $"Page {sourcePageNum.Value} regen · {genDisplayName}"
                                    : $"Regen · {genDisplayName}");
                            var newPage = new StudioPageInput(
                                PageNum: 1,
                                Title: takeTitle,
                                ImageUrl: parsedResult.ImageUrl,
                                Prompt: prompt,
                                Width: parsedResult.Width,
                                Height: parsedResult.Height,
                                Generator: generator);
                            var renderJobMeta = new
                            {
                                jobId = job.Id,
                                generator,
                                role = isDescriptor ? "descriptor" : "regenerated",
                                sourcePageNum,
                                sourceImagePageIndex = resolvedSourceImagePageIdx,
                                detail,
                                shape,
                                size = parsedResult.Size,
                                costUsd = Math.Round(parsedResult.CostUsd, 4),
                                ok = true,
                            };
                            studio.AppendRegeneratedPage(targetCreationId, newPage, job.Id, parsedResult.CostUsd, renderJobMeta);
                            Logger.Log($"UI studio regen ({modeRaw}): attached job '{job.Id}' ({generator}) to creation '{targetCreationId}'.");
                        }
                        else
                        {
                            Logger.Log($"UI studio regen ({modeRaw}): job '{job.Id}' ({generator}) for creation '{targetCreationId}' failed: {SanitizeSingleLineLogField(parsedResult.Error, 200)}");
                        }
                    }
                    catch (Exception ex)
                    {
                        Logger.Log($"UI studio regen ({modeRaw}): job '{job.Id}' for creation '{targetCreationId}' threw: {ex}");
                    }
                    finally
                    {
                        admission?.Dispose();
                        activeJobs.TryRemove(job.Id, out _);
                    }
                });

                Logger.Log($"UI studio regen ({modeRaw}): started job '{job.Id}' ({generator}, shape={shape}, inputs={inputImagePaths.Length}) for creation '{targetCreationId}'.");
                return Results.Json(new
                {
                    ok = true,
                    status = "running",
                    mode = modeRaw,
                    jobId = job.Id,
                    creationId = targetCreationId,
                    generator,
                    generatorLabel = genDisplayName,
                }, statusCode: 202);
            });

            app.MapGet("/api/admin/studio/creations/{id}/regenerate/{jobId}", (HttpContext ctx, string id, string jobId) =>
            {
                ctx.Response.Headers.CacheControl = "no-store";
                if (!IsPromptArchiveAdmin(ctx, auth))
                    return RejectStudio(ctx, 403, "forbidden", "Admin access required.");
                if (jobs == null)
                    return RejectStudio(ctx, 503, "regen_unavailable", "Image runner is not configured on this instance.");

                StudioCreation? creation;
                try
                {
                    creation = studio.GetCreation(id);
                }
                catch (InvalidDataException ex)
                {
                    return RejectStudio(ctx, 400, "invalid_id", ex.Message);
                }
                if (creation == null)
                    return RejectStudio(ctx, 404, "creation_not_found", "Image creation not found.");

                var cleanJobId = (jobId ?? "").Trim();
                if (cleanJobId.Length == 0 || cleanJobId.Length > 64)
                    return RejectStudio(ctx, 400, "invalid_job_id", "Invalid job id.");

                if (comicRegenJobs.TryGetValue(cleanJobId, out var comicState)
                    && string.Equals(comicState.CreationId, creation.Id, StringComparison.Ordinal))
                {
                    StudioCreation? regenCreation = null;
                    if (!string.IsNullOrWhiteSpace(comicState.RegeneratedCreationId))
                        regenCreation = studio.GetCreation(comicState.RegeneratedCreationId);
                    return Results.Json(comicState.ToStatusJson(creation, regenCreation));
                }

                if (creation.LocalJobIds.Contains(cleanJobId, StringComparer.Ordinal))
                {
                    return Results.Json(new
                    {
                        ok = true,
                        status = "succeeded",
                        jobId = cleanJobId,
                        creationId = creation.Id,
                        creation,
                    });
                }

                var job = jobs.Get(cleanJobId);
                if (job == null)
                    return RejectStudio(ctx, 404, "job_not_found", "Regeneration job not found.");

                var isActive = activeJobs?.ContainsKey(cleanJobId) == true;
                if (!job.IsDone || isActive)
                {
                    return Results.Json(new
                    {
                        ok = true,
                        status = "running",
                        jobId = cleanJobId,
                        creationId = creation.Id,
                    });
                }

                var genKey = job.GeneratorKeys.FirstOrDefault();
                if (string.IsNullOrWhiteSpace(genKey))
                    return RejectStudio(ctx, 500, "corrupt_regen_job", $"Regeneration job '{cleanJobId}' has no recorded generator key.");
                var result = ExtractStudioGenResult(job, genKey);
                if (result.Ok && !string.IsNullOrWhiteSpace(result.ImageUrl))
                {
                    // Re-read once in case the background continuation just committed.
                    var refreshed = studio.GetCreation(id);
                    if (refreshed != null && refreshed.LocalJobIds.Contains(cleanJobId, StringComparer.Ordinal))
                    {
                        return Results.Json(new
                        {
                            ok = true,
                            status = "succeeded",
                            jobId = cleanJobId,
                            creationId = refreshed.Id,
                            creation = refreshed,
                        });
                    }
                }

                var errorText = string.IsNullOrWhiteSpace(result.Error)
                    ? "Image generation finished without producing an image."
                    : result.Error;
                return Results.Json(new
                {
                    ok = false,
                    status = "failed",
                    jobId = cleanJobId,
                    creationId = creation.Id,
                    code = "regen_failed",
                    error = errorText,
                    creation,
                });
            });

            app.MapPost("/api/admin/studio/creations/{id}/feedback", async (HttpContext ctx, string id) =>
            {
                ctx.Response.Headers.CacheControl = "no-store";
                if (!IsPromptArchiveAdmin(ctx, auth))
                    return RejectStudio(ctx, 403, "forbidden", "Admin access required.");
                if (!HasStudioWritePrivilege(ctx))
                    return RejectStudio(ctx, 403, "missing_manage_header", "Write requests require X-Mic-Manage: 1 or bearer token.");

                var (ok, req, err) = await ReadStudioJsonAsync<StudioFeedbackRequest>(ctx);
                if (!ok || req == null) return err!;

                StudioCreation? creation;
                try
                {
                    creation = studio.GetCreation(id);
                }
                catch (InvalidDataException ex)
                {
                    return RejectStudio(ctx, 400, "invalid_id", ex.Message);
                }
                if (creation == null)
                    return RejectStudio(ctx, 404, "creation_not_found", "Image creation not found.");

                if (req.Rerender)
                {
                    if (jobs == null || runner == null || activeJobs == null)
                        return RejectStudio(ctx, 503, "rerender_unavailable", "Image runner is not configured on this instance.");
                    var diskProblem = DescribeDiskCapacityProblem(settings);
                    if (diskProblem != null)
                        return RejectStudio(ctx, 503, "disk_capacity", diskProblem);
                }

                var (valid, plan, errCode, errMsg) = StudioFeedbackRunner.ValidateRequest(creation, req, settings, runner);
                if (!valid || plan == null)
                {
                    var statusCode = errCode == "rerender_unavailable" ? 503 : 400;
                    return RejectStudio(ctx, statusCode, errCode, errMsg);
                }

                // Prune finished feedback status records older than 24h if map grows.
                if (feedbackJobs.Count > 100)
                {
                    var cutoff = DateTimeOffset.UtcNow.AddHours(-24);
                    foreach (var kv in feedbackJobs)
                    {
                        if (kv.Value.Status != "running" && kv.Value.CreatedAtUtc < cutoff)
                            feedbackJobs.TryRemove(kv.Key, out _);
                    }
                }

                var feedbackJobId = $"fb-{Guid.NewGuid():N}"[..15];
                var jobState = new StudioFeedbackJobState(feedbackJobId, creation.Id, plan.Reviewers.Count);
                feedbackJobs[feedbackJobId] = jobState;

                var authUser = ctx.Items["micUser"] as string ?? "";
                var createdBy = string.IsNullOrWhiteSpace(authUser) ? "studio-feedback" : authUser;
                var targetCreation = creation;

                _ = Task.Run(async () =>
                {
                    try
                    {
                        var (reviews, revision, llmCostUsd, imagesInspected) = await StudioFeedbackRunner.ExecuteCritiqueAndRevisionAsync(
                            targetCreation,
                            plan,
                            settings,
                            jobs,
                            runner,
                            jobState,
                            ct: CancellationToken.None);

                        var nowUtc = DateTimeOffset.UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ", CultureInfo.InvariantCulture);
                        var rerenderSummary = plan.Rerender
                            ? (targetCreation.Kind == "comic"
                                ? $"Splitting via {plan.SplitWriter!.Label} and rendering revised comic via {GeneratorPresentation.UiDisplayName(plan.Generator)}"
                                : $"Rendering revised take via {GeneratorPresentation.UiDisplayName(plan.Generator)}")
                            : "Prompt revision only (no re-render requested)";
                        var feedbackSection = StudioFeedbackRunner.BuildFeedbackDetailsSection(
                            plan,
                            reviews,
                            revision,
                            imagesInspected,
                            llmCostUsd,
                            nowUtc,
                            rerenderSummary,
                            targetCreation.SourcePrompt);

                        studio.AppendFeedbackSection(targetCreation.Id, feedbackSection, llmCostUsd);
                        Logger.Log($"UI studio feedback '{feedbackJobId}': saved {reviews.Count} critique(s) + {plan.Author.Label} revision on '{targetCreation.Id}' (${llmCostUsd:F4}).");

                        if (!plan.Rerender)
                        {
                            jobState.MarkSucceeded($"Saved feedback from {reviews.Count} reviewer{(reviews.Count == 1 ? "" : "s")} and {plan.Author.Label}'s revision.");
                            return;
                        }

                        var genDisplayName = GeneratorPresentation.UiDisplayName(plan.Generator);
                        if (string.Equals(targetCreation.Kind, "single", StringComparison.Ordinal))
                        {
                            var maxChars = UiJobRunner.MaxPromptCharsFor(plan.Generator, imageSent: false);
                            if (maxChars.HasValue && revision.RevisedPrompt.EnumerateRunes().Count() > maxChars.Value)
                            {
                                throw new InvalidOperationException(
                                    $"Revised prompt has {revision.RevisedPrompt.EnumerateRunes().Count():N0} characters; {genDisplayName} accepts at most {maxChars.Value:N0}. Feedback and revised prompt were still saved.");
                            }
                            jobState.SetStage("rendering", $"Rendering revised artwork with {genDisplayName}...");
                            var rendered = await RunStudioFeedbackRenderJobAsync(
                                revision.RevisedPrompt,
                                plan.Generator,
                                plan.Shape,
                                plan.Detail,
                                authUser,
                                createdBy,
                                jobs!,
                                runner!,
                                activeJobs!,
                                community,
                                promptArchive,
                                allowEmptyArchiveCreator);
                            jobState.AddCost(rendered.CostUsd);

                            var newPage = new StudioPageInput(
                                PageNum: 1,
                                Title: $"Feedback revised · {genDisplayName}",
                                ImageUrl: rendered.ImageUrl,
                                Prompt: revision.RevisedPrompt,
                                Width: rendered.Width,
                                Height: rendered.Height,
                                Generator: plan.Generator);
                            var renderJobMeta = new
                            {
                                jobId = rendered.JobId,
                                generator = plan.Generator,
                                role = "feedback-revised",
                                feedbackJobId,
                                detail = plan.Detail,
                                shape = plan.Shape,
                                size = rendered.Size,
                                costUsd = Math.Round(rendered.CostUsd, 4),
                                ok = true,
                            };
                            studio.AppendRegeneratedPage(targetCreation.Id, newPage, rendered.JobId, rendered.CostUsd, renderJobMeta);
                            Logger.Log($"UI studio feedback '{feedbackJobId}': attached revised render '{rendered.JobId}' to '{targetCreation.Id}'.");
                            jobState.MarkSucceeded($"Feedback incorporated and revised take rendered with {genDisplayName}.");
                            return;
                        }

                        // Multi-page comic re-render: split revised script via PromptSplit, render every page, publish linked revised comic.
                        var splitDef = plan.SplitWriter!;
                        jobState.SetStage("splitting", $"{splitDef.Label} splitting revised comic into pages...");
                        var partBudget = UiJobRunner.MaxPromptCharsFor(plan.Generator, imageSent: false)
                            ?? PromptSplit.DefaultUnconstrainedPartBudget;
                        var splitMsg = PromptSplit.BuildUserMessage(
                            revision.RevisedSplitInstruction,
                            revision.StyleNote,
                            partBudget,
                            revision.RevisedPrompt,
                            plan.Shape,
                            imageAttached: false);
                        var splitClient = ManagerCatalog.Build(splitDef, settings, expectJson: true);
                        var splitOutcome = await PromptSplit.RequestAsync(splitClient, splitMsg, partBudget, splitDef.Label, CancellationToken.None);
                        var splitCostUsd = (double)(ManagerCatalog.EstimateCostUsd(splitDef, splitOutcome.InputTokens, splitOutcome.OutputTokens, DateTimeOffset.UtcNow) ?? 0m);
                        jobState.AddCost(splitCostUsd);
                        if (!string.IsNullOrWhiteSpace(splitOutcome.Error) || splitOutcome.Plan == null || splitOutcome.Plan.Parts.Count == 0)
                        {
                            throw new InvalidOperationException(
                                $"Comic split via {splitDef.Label} failed: {splitOutcome.Error ?? "no split pages returned"}. Feedback and revised script were still saved on the original creation.");
                        }

                        var splitPlan = splitOutcome.Plan;
                        var resolvedShape = plan.Shape != "auto" ? plan.Shape : (splitPlan.SuggestedShape ?? "").Trim();
                        if (string.IsNullOrWhiteSpace(resolvedShape) || !UiShapeMapping.IsKnownShape(resolvedShape))
                        {
                            throw new InvalidOperationException(
                                $"Comic split via {splitDef.Label} returned invalid suggested shape '{splitPlan.SuggestedShape}'. Feedback and revised script were still saved.");
                        }
                        var renderedPages = new List<StudioPageInput>(splitPlan.Parts.Count);
                        var localJobIds = new List<string>(splitPlan.Parts.Count);
                        var renderJobsMeta = new List<object>(splitPlan.Parts.Count);
                        var renderCostTotal = 0.0;

                        for (var idx = 0; idx < splitPlan.Parts.Count; idx++)
                        {
                            var part = splitPlan.Parts[idx];
                            jobState.SetStage("rendering", $"Rendering revised comic page {idx + 1}/{splitPlan.Parts.Count} with {genDisplayName}...");
                            var rendered = await RunStudioFeedbackRenderJobAsync(
                                part.Prompt,
                                plan.Generator,
                                resolvedShape,
                                plan.Detail,
                                authUser,
                                createdBy,
                                jobs!,
                                runner!,
                                activeJobs!,
                                community,
                                promptArchive,
                                allowEmptyArchiveCreator);
                            renderCostTotal += rendered.CostUsd;
                            jobState.AddCost(rendered.CostUsd);
                            localJobIds.Add(rendered.JobId);
                            renderedPages.Add(new StudioPageInput(
                                PageNum: idx + 1,
                                Title: part.Title,
                                ImageUrl: rendered.ImageUrl,
                                Prompt: part.Prompt,
                                Width: rendered.Width,
                                Height: rendered.Height,
                                Generator: plan.Generator));
                            renderJobsMeta.Add(new
                            {
                                jobId = rendered.JobId,
                                generator = plan.Generator,
                                role = "comic-page",
                                pageNum = idx + 1,
                                detail = plan.Detail,
                                shape = resolvedShape,
                                size = rendered.Size,
                                costUsd = Math.Round(rendered.CostUsd, 4),
                                ok = true,
                            });
                        }

                        var revStamp = DateTimeOffset.UtcNow.ToString("yyyyMMdd-HHmmss", CultureInfo.InvariantCulture);
                        var revCreationId = $"rev-{revStamp}-{Guid.NewGuid().ToString("N")[..6]}";
                        var revTitle = revision.Title.EndsWith("(Revised)", StringComparison.OrdinalIgnoreCase)
                            ? revision.Title
                            : $"{revision.Title} (Revised)";
                        var totalNewCost = Math.Round(llmCostUsd + splitCostUsd + renderCostTotal, 4);
                        var revDetailsObj = new
                        {
                            teaser = "",
                            sources = Array.Empty<object>(),
                            renderJobs = renderJobsMeta,
                            sections = new object[]
                            {
                                new
                                {
                                    title = "Preparation & Random Choices",
                                    badge = $"Revised from {targetCreation.Id}",
                                    blocks = new object[]
                                    {
                                        new
                                        {
                                            type = "kv",
                                            items = new[]
                                            {
                                                new[] { "Triggered by", $"on-demand feedback & revision ({authUser})" },
                                                new[] { "Revised from", $"{targetCreation.Title} ({targetCreation.Id})" },
                                                new[] { "Revision author", $"{plan.Author.Label} ({plan.Author.Model})" },
                                                new[] { "Comic split writer", $"{splitDef.Label} ({splitDef.Key})" },
                                                new[] { "Split plan", $"{splitPlan.ImageCount} pages · shape {resolvedShape} — {splitPlan.Reason}" },
                                                new[] { "Generator", $"{genDisplayName} ({plan.Generator})" },
                                                new[] { "Render detail", plan.Detail },
                                            },
                                        },
                                    },
                                },
                                StudioFeedbackRunner.BuildFeedbackDetailsSection(
                                    plan,
                                    reviews,
                                    revision,
                                    imagesInspected,
                                    llmCostUsd,
                                    nowUtc,
                                    $"Rendered {renderedPages.Count}-page revised comic ({revCreationId}) via {genDisplayName}"),
                                new
                                {
                                    title = "Prompt & Style",
                                    badge = "comic (revised)",
                                    blocks = new object[]
                                    {
                                        new { type = "text", label = "Style Note", text = revision.StyleNote },
                                        new { type = "text", label = "Comic Split Instruction", text = revision.RevisedSplitInstruction },
                                        new { type = "code", label = "Revised Source Prompt", text = revision.RevisedPrompt },
                                    },
                                },
                            },
                        };

                        var upsert = new StudioCreationUpsert(
                            Id: revCreationId,
                            CreatedAtUtc: DateTimeOffset.UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ", CultureInfo.InvariantCulture),
                            Title: revTitle,
                            Kind: "comic",
                            StyleLabel: targetCreation.StyleLabel,
                            AuthorModel: plan.Author.Model,
                            ImageModels: new[] { plan.Generator },
                            SplitWriterModel: splitDef.Key,
                            StudioNote: revision.StudioNote,
                            SourcePrompt: revision.RevisedPrompt,
                            Pages: renderedPages,
                            EstimatedCostUsd: totalNewCost,
                            LocalJobIds: localJobIds,
                            Details: JsonSerializer.SerializeToElement(revDetailsObj));
                        studio.UpsertCreation(upsert);
                        Logger.Log($"UI studio feedback '{feedbackJobId}': published revised comic '{revCreationId}' ({renderedPages.Count} pages, ${totalNewCost:F4}).");
                        jobState.MarkSucceeded(
                            $"Published {renderedPages.Count}-page revised comic '{revTitle}'.",
                            revisedCreationId: revCreationId);
                    }
                    catch (Exception ex)
                    {
                        var code = ex is InvalidDataException ? "invalid_model_reply" : "feedback_failed";
                        Logger.Log($"UI studio feedback '{feedbackJobId}' on '{targetCreation.Id}' failed ({code}): {ex}");
                        jobState.MarkFailed(code, ex.Message);
                    }
                });

                Logger.Log($"UI studio feedback: started '{feedbackJobId}' on '{targetCreation.Id}' (mode={plan.InputMode}, reviewers={plan.Reviewers.Count}, author={plan.Author.Key}, rerender={plan.Rerender}).");
                return Results.Json(jobState.ToStatusJson(targetCreation), statusCode: 202);
            });

            app.MapGet("/api/admin/studio/creations/{id}/feedback/{feedbackJobId}", (HttpContext ctx, string id, string feedbackJobId) =>
            {
                ctx.Response.Headers.CacheControl = "no-store";
                if (!IsPromptArchiveAdmin(ctx, auth))
                    return RejectStudio(ctx, 403, "forbidden", "Admin access required.");

                StudioCreation? creation;
                try
                {
                    creation = studio.GetCreation(id);
                }
                catch (InvalidDataException ex)
                {
                    return RejectStudio(ctx, 400, "invalid_id", ex.Message);
                }
                if (creation == null)
                    return RejectStudio(ctx, 404, "creation_not_found", "Image creation not found.");

                var cleanFid = (feedbackJobId ?? "").Trim();
                if (!feedbackJobs.TryGetValue(cleanFid, out var state)
                    || !string.Equals(state.CreationId, creation.Id, StringComparison.Ordinal))
                {
                    return RejectStudio(ctx, 404, "feedback_job_not_found", "Feedback job not found.");
                }

                return Results.Json(state.ToStatusJson(creation));
            });
        }

        private static async Task<(string JobId, string ImageUrl, string Size, int? Width, int? Height, double CostUsd)> RunStudioFeedbackRenderJobAsync(
            string prompt,
            string generator,
            string shape,
            string detail,
            string authUser,
            string createdBy,
            UiJobRegistry jobs,
            UiJobRunner runner,
            ConcurrentDictionary<string, Task> activeJobs,
            UiCommunityStore? community,
            UiPromptArchive? promptArchive,
            bool allowEmptyArchiveCreator)
        {
            if (!runner.TryAcquireJobAdmission(out var admission))
            {
                throw new InvalidOperationException($"The UI queue is full ({runner.MaxPendingJobs} pending jobs). Try again shortly.");
            }

            var genKeys = new List<string> { generator };
            var job = new UiJob
            {
                Prompt = prompt,
                CreatedBy = createdBy,
                CreatorLogin = authUser,
                GeneratorKeys = genKeys,
            };
            var spec = new UiJobSpec
            {
                GeneratorKeys = genKeys,
                Quality = "high",
                Moderation = "low",
                ImageCount = 1,
                Shape = shape,
                Detail = detail,
                GeneratorExtraTexts = new Dictionary<string, string>(StringComparer.Ordinal),
                CondensedPrompts = new Dictionary<string, UiCondensedPrompt>(StringComparer.Ordinal),
            };

            try
            {
                jobs.Add(job);
                promptArchive?.TryRecordLiveJob(job, allowEmptyArchiveCreator);
                community?.RecordGenerationStart(
                    job.CreatorLogin,
                    job.CreatedBy,
                    job.Id,
                    new DateTimeOffset(UiJobStorage.EnsureUtc(job.CreatedAt)).ToUnixTimeMilliseconds());

                job.Emit(new
                {
                    type = "accepted",
                    gens = genKeys,
                    hasImage = false,
                    inputCount = 0,
                    shape,
                    detail = spec.Detail,
                    quality = spec.Quality,
                    moderation = spec.Moderation,
                    n = 1,
                    generatorExtraTexts = spec.GeneratorExtraTexts,
                    prompt,
                    at = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                });

                var runTask = runner.RunJobAsync(job, spec);
                activeJobs[job.Id] = runTask;
                try
                {
                    await runTask;
                }
                finally
                {
                    activeJobs.TryRemove(job.Id, out _);
                }

                var parsed = ExtractStudioGenResult(job, generator);
                if (!parsed.Ok || string.IsNullOrWhiteSpace(parsed.ImageUrl))
                {
                    var err = string.IsNullOrWhiteSpace(parsed.Error)
                        ? "Image generation finished without producing an image."
                        : parsed.Error;
                    throw new InvalidOperationException(err);
                }
                return (job.Id, parsed.ImageUrl, parsed.Size, parsed.Width, parsed.Height, parsed.CostUsd);
            }
            finally
            {
                admission?.Dispose();
            }
        }

        private static (bool Ok, string ImageUrl, string Size, int? Width, int? Height, double CostUsd, string Error) ExtractStudioGenResult(
            UiJob job,
            string generator)
        {
            var (events, _) = job.ReadFrom(0);
            var errorText = "";
            var costTotal = 0.0;
            foreach (var rawLine in events)
            {
                if (string.IsNullOrWhiteSpace(rawLine)) continue;
                using var doc = JsonDocument.Parse(rawLine);
                    var root = doc.RootElement;
                    if (!root.TryGetProperty("type", out var typeEl)
                        || !string.Equals(typeEl.GetString(), "gen-result", StringComparison.Ordinal))
                    {
                        continue;
                    }
                    if (!string.IsNullOrWhiteSpace(generator)
                        && root.TryGetProperty("gen", out var genEl)
                        && !string.Equals(genEl.GetString(), generator, StringComparison.Ordinal))
                    {
                        continue;
                    }
                    if (root.TryGetProperty("cost", out var costEl) && costEl.TryGetDouble(out var c) && double.IsFinite(c) && c > 0)
                    {
                        costTotal += c;
                    }
                    var isOk = root.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True;
                    if (!isOk)
                    {
                        if (root.TryGetProperty("error", out var errEl) && errEl.ValueKind == JsonValueKind.String)
                            errorText = (errEl.GetString() ?? "").Trim();
                        continue;
                    }
                    string? imageUrl = null;
                    if (root.TryGetProperty("images", out var imgsEl) && imgsEl.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var item in imgsEl.EnumerateArray())
                        {
                            var u = (item.GetString() ?? "").Trim();
                            if (u.StartsWith("https://", StringComparison.OrdinalIgnoreCase)
                                || u.StartsWith("/api/jobs/", StringComparison.Ordinal)
                                || u.StartsWith("api/jobs/", StringComparison.Ordinal))
                            {
                                imageUrl = u;
                                break;
                            }
                        }
                    }
                    var size = root.TryGetProperty("size", out var sizeEl) && sizeEl.ValueKind == JsonValueKind.String
                        ? (sizeEl.GetString() ?? "").Trim()
                        : "";
                    int? w = null;
                    int? h = null;
                    var match = StudioSizeRegex.Match(size);
                    if (match.Success
                        && int.TryParse(match.Groups[1].Value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var pw)
                        && int.TryParse(match.Groups[2].Value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var ph))
                    {
                        w = pw;
                        h = ph;
                    }
                    if (!string.IsNullOrWhiteSpace(imageUrl))
                    {
                        return (true, imageUrl, size, w, h, costTotal, "");
                    }
            }
            return (false, "", "", null, null, costTotal, errorText);
        }
    }
}
