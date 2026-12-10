#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;

using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;

namespace MultiImageClient
{
    public partial class UiWorkflow
    {
        private const int MaxStudioBodyBytes = 512 * 1024;

        private sealed record StudioRatingRequest(string? Rating);
        private sealed record StudioTextBodyRequest(string? Body);
        private sealed record StudioAckRequest(IReadOnlyList<long>? IdeaIds, IReadOnlyList<long>? ReplyIds, string? DropId);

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
                return (false, default, RejectStudio(ctx, 413, "payload_too_large", "Request payload exceeds 512 KiB limit."));
            }
            string raw;
            using (var ms = new MemoryStream())
            {
                var buffer = new byte[4096];
                int read;
                while ((read = await ctx.Request.Body.ReadAsync(buffer, 0, buffer.Length, ctx.RequestAborted)) > 0)
                {
                    if (ms.Length + read > MaxStudioBodyBytes)
                        return (false, default, RejectStudio(ctx, 413, "payload_too_large", "Request payload exceeds 512 KiB limit."));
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
            UiStudioStore studio)
        {
            app.MapGet("/api/admin/studio/drops", (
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
                    var page = studio.ListDrops(
                        filter: string.IsNullOrWhiteSpace(filter) ? "all" : filter,
                        limit: limit ?? 25,
                        beforeCreatedUtc: before);
                    var ideas = studio.ListIdeas(25);
                    return Results.Json(new
                    {
                        drops = page.Drops,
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

            app.MapGet("/api/admin/studio/drops/{id}", (HttpContext ctx, string id) =>
            {
                ctx.Response.Headers.CacheControl = "no-store";
                if (!IsPromptArchiveAdmin(ctx, auth))
                    return RejectStudio(ctx, 403, "forbidden", "Admin access required.");
                try
                {
                    var drop = studio.GetDrop(id);
                    if (drop == null)
                        return RejectStudio(ctx, 404, "drop_not_found", "Drop not found.");
                    return Results.Json(new { drop });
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

            app.MapPost("/api/admin/studio/drops", async (HttpContext ctx) =>
            {
                ctx.Response.Headers.CacheControl = "no-store";
                if (!IsPromptArchiveAdmin(ctx, auth))
                    return RejectStudio(ctx, 403, "forbidden", "Admin access required.");
                if (!HasStudioWritePrivilege(ctx))
                    return RejectStudio(ctx, 403, "missing_manage_header", "Write requests require X-Mic-Manage: 1 or bearer token.");
                var (ok, input, err) = await ReadStudioJsonAsync<StudioDropUpsert>(ctx);
                if (!ok || input == null) return err!;
                try
                {
                    var unreadCount = studio.UpsertDrop(input);
                    Logger.Log($"UI studio: published drop '{input.Id}' ({input.Kind}, {input.Pages.Count} page(s))");
                    return Results.Json(new { ok = true, id = input.Id.Trim(), unreadCount });
                }
                catch (InvalidDataException ex)
                {
                    return RejectStudio(ctx, 400, "invalid_drop", ex.Message);
                }
                catch (Exception ex)
                {
                    return RejectStudio(ctx, 500, "studio_write_failed", ex.Message);
                }
            });

            app.MapPost("/api/admin/studio/drops/{id}/seen", (HttpContext ctx, string id) =>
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
                        return RejectStudio(ctx, 404, "drop_not_found", "Drop not found.");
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

            app.MapPost("/api/admin/studio/drops/{id}/rating", async (HttpContext ctx, string id) =>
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
                        return RejectStudio(ctx, 404, "drop_not_found", "Drop not found.");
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

            app.MapPost("/api/admin/studio/drops/{id}/reply", async (HttpContext ctx, string id) =>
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
                        return RejectStudio(ctx, 404, "drop_not_found", "Drop not found.");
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
                        limit: limit ?? 25);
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
                    var (ackedIdeas, ackedReplies) = studio.AckFeedback(req.IdeaIds, req.ReplyIds, req.DropId);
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
        }
    }
}
