#nullable enable
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.RegularExpressions;

using Microsoft.Data.Sqlite;

namespace MultiImageClient
{
    public sealed record StudioPageInput(
        int PageNum,
        string Title,
        string ImageUrl,
        string Prompt = "",
        int? Width = null,
        int? Height = null,
        string Generator = "");

    public sealed record StudioCreationUpsert(
        string Id,
        string? CreatedAtUtc,
        string Title,
        string Kind,
        string Mode,
        string StyleLabel,
        string AuthorModel,
        IReadOnlyList<string> ImageModels,
        string? SplitWriterModel,
        string StudioNote,
        IReadOnlyList<string>? Sparks,
        string SourcePrompt,
        IReadOnlyList<StudioPageInput> Pages,
        double EstimatedCostUsd,
        IReadOnlyList<string>? LocalJobIds,
        JsonElement? PlanningTrace = null,
        string Status = "published",
        string ErrorMessage = "");

    public sealed record StudioCreationReply(
        long Id,
        string CreationId,
        string CreatedAtUtc,
        string Body,
        string? ConsumedAtUtc,
        string? ConsumedByCreationId);

    public sealed record StudioCreation(
        string Id,
        string CreatedAtUtc,
        string Title,
        string Kind,
        string Mode,
        string StyleLabel,
        string AuthorModel,
        IReadOnlyList<string> ImageModels,
        string SplitWriterModel,
        string StudioNote,
        IReadOnlyList<string> Sparks,
        string SourcePrompt,
        IReadOnlyList<StudioPageInput> Pages,
        double EstimatedCostUsd,
        IReadOnlyList<string> LocalJobIds,
        string? SeenAtUtc,
        string Rating,
        string? RatingUpdatedAtUtc,
        IReadOnlyList<StudioCreationReply> Replies,
        JsonElement? PlanningTrace = null,
        string Status = "published",
        string ErrorMessage = "");

    public sealed record StudioIdea(
        long Id,
        string CreatedAtUtc,
        string Body,
        string Status,
        string? ConsumedAtUtc,
        string? ConsumedByCreationId);

    public sealed record StudioCreationsPage(
        IReadOnlyList<StudioCreation> Creations,
        int UnreadCount,
        int TotalCount,
        int LovedCount);

    public sealed record StudioFeedbackPayload(
        IReadOnlyList<StudioIdea> Ideas,
        IReadOnlyList<StudioCreationReply> Replies,
        IReadOnlyList<StudioCreationRatingSummary> RecentRatings);

    public sealed record StudioCreationRatingSummary(
        string CreationId,
        string Title,
        string Kind,
        string Mode,
        string StyleLabel,
        string Rating,
        string? RatingUpdatedAtUtc);

    /// Disk-backed SQLite store for the owner-only AI Art Studio viewer and
    /// two-way feedback inbox. Zero creation or idea lists are kept resident in memory.
    public sealed class UiStudioStore
    {
        public const string FileName = "studio.sqlite3";
        private const string SchemaVersion = "4";
        private const int MaxPageSize = 50;
        private const int MaxCreationPages = 24;
        private const int MaxBodyChars = 4000;
        private const int MaxPlanningTraceChars = 512_000;

        private static readonly Regex CreationIdRegex = new(@"\A[A-Za-z0-9_-]{4,64}\z", RegexOptions.Compiled);
        private static readonly HashSet<string> AllowedFilters = new(StringComparer.Ordinal) { "unread", "all", "loved" };
        private static readonly HashSet<string> AllowedKinds = new(StringComparer.Ordinal) { "single", "comic" };
        private static readonly HashSet<string> AllowedStatuses = new(StringComparer.Ordinal) { "published", "rejected", "failed" };
        private static readonly HashSet<string> AllowedRatings = new(StringComparer.Ordinal) { "", "love", "meh" };
        private static readonly JsonSerializerOptions ReadJsonOptions = new() { PropertyNameCaseInsensitive = true };

        private readonly string _dbPath;
        private readonly string _connectionString;
        private readonly object _writeGate = new();

        public UiStudioStore(string dbPath)
        {
            if (string.IsNullOrWhiteSpace(dbPath))
                throw new ArgumentException("Studio DB path is required.", nameof(dbPath));
            GenerationArchive.EnsureSqliteAvailable();
            _dbPath = Path.GetFullPath(dbPath.Trim());
            var dir = Path.GetDirectoryName(_dbPath);
            if (!string.IsNullOrWhiteSpace(dir))
            {
                Directory.CreateDirectory(dir);
            }
            _connectionString = new SqliteConnectionStringBuilder
            {
                DataSource = _dbPath,
                Mode = SqliteOpenMode.ReadWriteCreate,
                ForeignKeys = true,
                DefaultTimeout = 15,
                Pooling = false,
            }.ToString();

            EnsureSchema();
        }

        public string DbPath => _dbPath;

        public static string ResolveDbPath(Settings settings)
        {
            if (!string.IsNullOrWhiteSpace(settings.UiStudioDbPath))
                return settings.UiStudioDbPath.Trim();
            return Path.Combine(settings.ImageDownloadBaseFolder, FileName);
        }

        private SqliteConnection OpenConnection()
        {
            var conn = new SqliteConnection(_connectionString);
            conn.Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = "PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;";
            cmd.ExecuteNonQuery();
            return conn;
        }

        private void EnsureSchema()
        {
            lock (_writeGate)
            {
                var existed = File.Exists(_dbPath);
                using var conn = OpenConnection();
                using (var pragmaCmd = conn.CreateCommand())
                {
                    pragmaCmd.CommandText = "PRAGMA journal_mode = DELETE; PRAGMA synchronous = NORMAL;";
                    pragmaCmd.ExecuteNonQuery();
                }

                if (!existed && !OperatingSystem.IsWindows())
                {
                    SetCreatedFileModeIfSharedDir(_dbPath);
                }

                using (var checkCmd = conn.CreateCommand())
                {
                    checkCmd.CommandText = "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta';";
                    var hasMeta = checkCmd.ExecuteScalar() as string != null;
                    if (hasMeta)
                    {
                        MigrateV3ToV4IfNeeded(conn);
                        VerifySchemaVersion(conn);
                    }
                    else
                    {
                        // Refuse an unknown populated DB that lacks a meta table
                        checkCmd.CommandText = "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%';";
                        var otherTables = Convert.ToInt32(checkCmd.ExecuteScalar(), CultureInfo.InvariantCulture);
                        if (otherTables > 0)
                            throw new InvalidDataException($"Unexpected studio SQLite database missing meta table at {_dbPath}.");
                    }
                }

                using var cmd = conn.CreateCommand();
                cmd.CommandText =
                    """
                    CREATE TABLE IF NOT EXISTS meta (
                        key TEXT PRIMARY KEY,
                        value TEXT NOT NULL
                    );
                    INSERT OR IGNORE INTO meta (key, value) VALUES ('schema_version', '4');

                    CREATE TABLE IF NOT EXISTS studio_creations (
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
                    CREATE INDEX IF NOT EXISTS ix_studio_creations_created
                        ON studio_creations(created_at_utc DESC, id DESC);
                    CREATE INDEX IF NOT EXISTS ix_studio_creations_seen
                        ON studio_creations(seen_at_utc, created_at_utc DESC);

                    CREATE TABLE IF NOT EXISTS studio_creation_replies (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        creation_id TEXT NOT NULL REFERENCES studio_creations(id) ON DELETE CASCADE,
                        created_at_utc TEXT NOT NULL,
                        body TEXT NOT NULL,
                        consumed_at_utc TEXT,
                        consumed_by_creation_id TEXT
                    );
                    CREATE INDEX IF NOT EXISTS ix_studio_replies_creation
                        ON studio_creation_replies(creation_id, id);

                    CREATE TABLE IF NOT EXISTS studio_ideas (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        created_at_utc TEXT NOT NULL,
                        body TEXT NOT NULL,
                        status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued', 'consumed')),
                        consumed_at_utc TEXT,
                        consumed_by_creation_id TEXT
                    );
                    CREATE INDEX IF NOT EXISTS ix_studio_ideas_status
                        ON studio_ideas(status, id DESC);
                    """;
                cmd.ExecuteNonQuery();
                VerifySchemaVersion(conn);
            }
        }

        private static void SetCreatedFileModeIfSharedDir(string filePath)
        {
            var dir = Path.GetDirectoryName(filePath);
            if (string.IsNullOrEmpty(dir) || !Directory.Exists(dir)) return;
            var dirMode = File.GetUnixFileMode(dir);
            var sharedGroupDir = (dirMode & UnixFileMode.SetGroup) != 0;
            var mode = sharedGroupDir
                ? (UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.GroupRead | UnixFileMode.GroupWrite)
                : (UnixFileMode.UserRead | UnixFileMode.UserWrite);
            File.SetUnixFileMode(filePath, mode);
        }

        private static void MigrateV3ToV4IfNeeded(SqliteConnection conn)
        {
            using (var peekCmd = conn.CreateCommand())
            {
                peekCmd.CommandText = "SELECT value FROM meta WHERE key = 'schema_version';";
                if (!string.Equals(peekCmd.ExecuteScalar() as string, "3", StringComparison.Ordinal))
                    return;
            }

            using var tx = conn.BeginTransaction(deferred: false);
            using (var verCmd = conn.CreateCommand())
            {
                verCmd.Transaction = tx;
                verCmd.CommandText = "SELECT value FROM meta WHERE key = 'schema_version';";
                if (!string.Equals(verCmd.ExecuteScalar() as string, "3", StringComparison.Ordinal))
                {
                    tx.Rollback();
                    return;
                }
            }

            using var migCmd = conn.CreateCommand();
            migCmd.Transaction = tx;
            migCmd.CommandText =
                """
                DROP INDEX IF EXISTS ix_studio_drops_created;
                DROP INDEX IF EXISTS ix_studio_drops_seen;
                DROP INDEX IF EXISTS ix_studio_replies_drop;
                ALTER TABLE studio_drops RENAME TO studio_creations;
                ALTER TABLE studio_drop_replies RENAME TO studio_creation_replies;
                ALTER TABLE studio_creation_replies RENAME COLUMN drop_id TO creation_id;
                ALTER TABLE studio_creation_replies RENAME COLUMN consumed_by_drop_id TO consumed_by_creation_id;
                ALTER TABLE studio_ideas RENAME COLUMN consumed_by_drop_id TO consumed_by_creation_id;
                UPDATE studio_creations
                SET planning_trace_json = REPLACE(planning_trace_json, '"dropReplies":', '"creationReplies":')
                WHERE instr(planning_trace_json, '"dropReplies":') > 0;
                UPDATE meta SET value = '4' WHERE key = 'schema_version';
                """;
            migCmd.ExecuteNonQuery();
            tx.Commit();
        }

        private static void VerifySchemaVersion(SqliteConnection conn)
        {
            using var cmd = conn.CreateCommand();
            cmd.CommandText = "SELECT value FROM meta WHERE key = 'schema_version';";
            var ver = cmd.ExecuteScalar() as string;
            if (!string.Equals(ver, SchemaVersion, StringComparison.Ordinal))
            {
                throw new InvalidDataException($"Unsupported studio schema_version '{ver ?? "<null>"}' (expected '{SchemaVersion}').");
            }
        }

        private static string NowIsoUtc() =>
            DateTimeOffset.UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ", CultureInfo.InvariantCulture);

        private static string NormalizeUtc(string? raw, string fieldName)
        {
            if (string.IsNullOrWhiteSpace(raw)) return NowIsoUtc();
            if (!DateTimeOffset.TryParse(
                raw.Trim(),
                CultureInfo.InvariantCulture,
                DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal,
                out var parsed))
            {
                throw new InvalidDataException($"{fieldName} must be a valid UTC ISO-8601 timestamp.");
            }
            return parsed.UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ssZ", CultureInfo.InvariantCulture);
        }

        private static string ValidateCreationId(string? id)
        {
            var trimmed = (id ?? "").Trim();
            if (!CreationIdRegex.IsMatch(trimmed))
                throw new InvalidDataException("Creation id must be 4 to 64 characters matching [A-Za-z0-9_-].");
            return trimmed;
        }

        private static string ValidateRequiredText(string? raw, string field, int maxChars)
        {
            var trimmed = (raw ?? "").Trim();
            if (trimmed.Length == 0 || trimmed.Length > maxChars)
                throw new InvalidDataException($"{field} must be between 1 and {maxChars} characters.");
            return trimmed;
        }

        private static string ValidateOptionalText(string? raw, string field, int maxChars)
        {
            var trimmed = (raw ?? "").Trim();
            if (trimmed.Length > maxChars)
                throw new InvalidDataException($"{field} must be at most {maxChars} characters.");
            return trimmed;
        }

        private static List<string> ValidateStringList(IReadOnlyList<string>? items, string field, bool requiredNonEmpty, int maxItems, int maxChars)
        {
            var clean = new List<string>();
            if (items != null)
            {
                foreach (var item in items)
                {
                    var s = (item ?? "").Trim();
                    if (s.Length == 0) continue;
                    if (s.Length > maxChars)
                        throw new InvalidDataException($"{field} entries must be at most {maxChars} characters.");
                    clean.Add(s);
                }
            }
            if (requiredNonEmpty && clean.Count == 0)
                throw new InvalidDataException($"{field} must contain at least one non-empty item.");
            if (clean.Count > maxItems)
                throw new InvalidDataException($"{field} accepts at most {maxItems} items.");
            return clean;
        }

        private static List<StudioPageInput> ValidatePages(IReadOnlyList<StudioPageInput>? pages, bool allowEmpty)
        {
            if (pages == null || pages.Count == 0)
            {
                if (allowEmpty) return new List<StudioPageInput>();
                throw new InvalidDataException("pages must contain at least one page.");
            }
            if (pages.Count > MaxCreationPages)
                throw new InvalidDataException($"pages supports at most {MaxCreationPages} pages.");
            var clean = new List<StudioPageInput>(pages.Count);
            foreach (var page in pages)
            {
                if (page.PageNum < 1 || page.PageNum > 24)
                    throw new InvalidDataException("Each page's pageNum must be between 1 and 24.");
                var url = ValidateRequiredText(page.ImageUrl, "page.imageUrl", 2000);
                if (!url.StartsWith("https://", StringComparison.OrdinalIgnoreCase)
                    && !url.StartsWith("/api/jobs/", StringComparison.Ordinal)
                    && !url.StartsWith("api/jobs/", StringComparison.Ordinal))
                {
                    throw new InvalidDataException("page.imageUrl must start with https:// or /api/jobs/.");
                }
                clean.Add(new StudioPageInput(
                    PageNum: page.PageNum,
                    Title: ValidateOptionalText(page.Title, "page.title", 160),
                    ImageUrl: url,
                    Prompt: ValidateOptionalText(page.Prompt, "page.prompt", 32_000),
                    Width: page.Width is > 0 and <= 32768 ? page.Width : null,
                    Height: page.Height is > 0 and <= 32768 ? page.Height : null,
                    Generator: ValidateOptionalText(page.Generator, "page.generator", 80)));
            }
            return clean;
        }

        private static string ValidatePlanningTraceJson(JsonElement? trace)
        {
            if (!trace.HasValue
                || trace.Value.ValueKind == JsonValueKind.Null
                || trace.Value.ValueKind == JsonValueKind.Undefined)
            {
                return "";
            }
            if (trace.Value.ValueKind != JsonValueKind.Object)
                throw new InvalidDataException("planningTrace must be a JSON object.");
            var raw = trace.Value.GetRawText();
            if (raw.Length > MaxPlanningTraceChars)
                throw new InvalidDataException($"planningTrace must be at most {MaxPlanningTraceChars} characters.");
            return raw;
        }

        private static JsonElement? ParsePlanningTrace(string? raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return null;
            using var doc = JsonDocument.Parse(raw);
            return doc.RootElement.Clone();
        }

        public int UpsertCreation(StudioCreationUpsert input)
        {
            if (input == null) throw new InvalidDataException("Request body is required.");
            var id = ValidateCreationId(input.Id);
            var createdAt = NormalizeUtc(input.CreatedAtUtc, "createdAtUtc");
            var title = ValidateRequiredText(input.Title, "title", 160);
            var kind = (input.Kind ?? "").Trim().ToLowerInvariant();
            if (!AllowedKinds.Contains(kind))
                throw new InvalidDataException("kind must be 'single' or 'comic'.");
            var status = string.IsNullOrWhiteSpace(input.Status) ? "published" : input.Status.Trim().ToLowerInvariant();
            if (!AllowedStatuses.Contains(status))
                throw new InvalidDataException("status must be 'published', 'rejected', or 'failed'.");
            var errorMessage = ValidateOptionalText(input.ErrorMessage, "errorMessage", 4000);
            var mode = ValidateOptionalText(input.Mode, "mode", 80);
            var styleLabel = ValidateRequiredText(input.StyleLabel, "styleLabel", 160);
            var authorModel = ValidateRequiredText(input.AuthorModel, "authorModel", 120);
            var imageModels = ValidateStringList(input.ImageModels, "imageModels", requiredNonEmpty: true, maxItems: 16, maxChars: 80);
            var splitWriter = ValidateOptionalText(input.SplitWriterModel, "splitWriterModel", 120);
            var studioNote = ValidateOptionalText(input.StudioNote, "studioNote", 8000);
            var sparks = ValidateStringList(input.Sparks, "sparks", requiredNonEmpty: false, maxItems: 20, maxChars: 400);
            var sourcePrompt = ValidateOptionalText(input.SourcePrompt, "sourcePrompt", 32_000);
            var pages = ValidatePages(input.Pages, allowEmpty: status != "published");
            if (!double.IsFinite(input.EstimatedCostUsd) || input.EstimatedCostUsd < 0 || input.EstimatedCostUsd > 500)
                throw new InvalidDataException("estimatedCostUsd must be between 0 and 500.");
            var localJobIds = ValidateStringList(input.LocalJobIds, "localJobIds", requiredNonEmpty: false, maxItems: 24, maxChars: 64);
            var planningTraceJson = ValidatePlanningTraceJson(input.PlanningTrace);

            lock (_writeGate)
            {
                using var conn = OpenConnection();
                VerifySchemaVersion(conn);
                using var tx = conn.BeginTransaction();
                using var cmd = conn.CreateCommand();
                cmd.Transaction = tx;
                cmd.CommandText =
                    """
                    INSERT INTO studio_creations (
                        id, created_at_utc, title, kind, mode, style_label,
                        author_model, image_models_json, split_writer_model, studio_note,
                        sparks_json, source_prompt, pages_json, estimated_cost_usd,
                        local_job_ids_json, planning_trace_json, status, error_message
                    ) VALUES (
                        @id, @created, @title, @kind, @mode, @style,
                        @author, @imageModels, @splitWriter, @note,
                        @sparks, @sourcePrompt, @pages, @cost, @localJobs, @planningTrace,
                        @status, @errorMessage
                    )
                    ON CONFLICT(id) DO UPDATE SET
                        created_at_utc = excluded.created_at_utc,
                        title = excluded.title,
                        kind = excluded.kind,
                        mode = excluded.mode,
                        style_label = excluded.style_label,
                        author_model = excluded.author_model,
                        image_models_json = excluded.image_models_json,
                        split_writer_model = excluded.split_writer_model,
                        studio_note = excluded.studio_note,
                        sparks_json = excluded.sparks_json,
                        source_prompt = excluded.source_prompt,
                        pages_json = excluded.pages_json,
                        estimated_cost_usd = excluded.estimated_cost_usd,
                        local_job_ids_json = excluded.local_job_ids_json,
                        planning_trace_json = excluded.planning_trace_json,
                        status = excluded.status,
                        error_message = excluded.error_message;
                    """;
                cmd.Parameters.AddWithValue("@id", id);
                cmd.Parameters.AddWithValue("@created", createdAt);
                cmd.Parameters.AddWithValue("@title", title);
                cmd.Parameters.AddWithValue("@kind", kind);
                cmd.Parameters.AddWithValue("@mode", mode);
                cmd.Parameters.AddWithValue("@style", styleLabel);
                cmd.Parameters.AddWithValue("@author", authorModel);
                cmd.Parameters.AddWithValue("@imageModels", JsonSerializer.Serialize(imageModels));
                cmd.Parameters.AddWithValue("@splitWriter", splitWriter);
                cmd.Parameters.AddWithValue("@note", studioNote);
                cmd.Parameters.AddWithValue("@sparks", JsonSerializer.Serialize(sparks));
                cmd.Parameters.AddWithValue("@sourcePrompt", sourcePrompt);
                cmd.Parameters.AddWithValue("@pages", JsonSerializer.Serialize(pages));
                cmd.Parameters.AddWithValue("@cost", input.EstimatedCostUsd);
                cmd.Parameters.AddWithValue("@localJobs", JsonSerializer.Serialize(localJobIds));
                cmd.Parameters.AddWithValue("@planningTrace", planningTraceJson);
                cmd.Parameters.AddWithValue("@status", status);
                cmd.Parameters.AddWithValue("@errorMessage", errorMessage);
                cmd.ExecuteNonQuery();
                tx.Commit();
                return CountUnread(conn);
            }
        }

        public int GetUnreadCount()
        {
            using var conn = OpenConnection();
            VerifySchemaVersion(conn);
            return CountUnread(conn);
        }

        private static int CountUnread(SqliteConnection conn)
        {
            using var cmd = conn.CreateCommand();
            cmd.CommandText = "SELECT COUNT(*) FROM studio_creations WHERE seen_at_utc IS NULL;";
            return Convert.ToInt32(cmd.ExecuteScalar(), CultureInfo.InvariantCulture);
        }

        public StudioCreationsPage ListCreations(string filter = "all", int limit = 25, string? beforeCreatedUtc = null)
        {
            var cleanFilter = (filter ?? "all").Trim().ToLowerInvariant();
            if (!AllowedFilters.Contains(cleanFilter))
                throw new InvalidDataException($"Unknown filter '{filter}'. Expected unread, all, or loved.");
            if (limit < 1 || limit > MaxPageSize)
                throw new InvalidDataException($"limit must be between 1 and {MaxPageSize}.");

            string? normalizedBefore = null;
            if (!string.IsNullOrWhiteSpace(beforeCreatedUtc))
                normalizedBefore = NormalizeUtc(beforeCreatedUtc, "before");

            using var conn = OpenConnection();
            VerifySchemaVersion(conn);

            int unreadCount;
            int totalCount;
            int lovedCount;
            using (var countsCmd = conn.CreateCommand())
            {
                countsCmd.CommandText =
                    """
                    SELECT
                        COUNT(*),
                        COALESCE(SUM(CASE WHEN seen_at_utc IS NULL THEN 1 ELSE 0 END), 0),
                        COALESCE(SUM(CASE WHEN rating = 'love' THEN 1 ELSE 0 END), 0)
                    FROM studio_creations;
                    """;
                using var r = countsCmd.ExecuteReader();
                r.Read();
                totalCount = r.GetInt32(0);
                unreadCount = r.GetInt32(1);
                lovedCount = r.GetInt32(2);
            }

            var clauses = new List<string>();
            using var cmd = conn.CreateCommand();
            if (cleanFilter == "unread") clauses.Add("seen_at_utc IS NULL");
            else if (cleanFilter == "loved") clauses.Add("rating = 'love'");
            if (normalizedBefore != null)
            {
                clauses.Add("created_at_utc < @before");
                cmd.Parameters.AddWithValue("@before", normalizedBefore);
            }
            var whereSql = clauses.Count > 0 ? "WHERE " + string.Join(" AND ", clauses) : "";
            cmd.CommandText =
                $"""
                SELECT
                    id, created_at_utc, title, kind, mode, style_label,
                    author_model, image_models_json, split_writer_model, studio_note,
                    sparks_json, source_prompt, pages_json, estimated_cost_usd,
                    local_job_ids_json, seen_at_utc, rating, rating_updated_at_utc,
                    planning_trace_json, status, error_message
                FROM studio_creations
                {whereSql}
                ORDER BY created_at_utc DESC, id DESC
                LIMIT @limit;
                """;
            cmd.Parameters.AddWithValue("@limit", limit);

            var rawRows = new List<(string Id, string CreatedAt, string Title, string Kind, string Mode, string Style, string Author, string ImageModelsJson, string SplitWriter, string Note, string SparksJson, string SourcePrompt, string PagesJson, double Cost, string LocalJobsJson, string? SeenAt, string Rating, string? RatingAt, string PlanningTraceJson, string Status, string ErrorMessage)>();
            using (var reader = cmd.ExecuteReader())
            {
                while (reader.Read())
                {
                    rawRows.Add((
                        reader.GetString(0),
                        reader.GetString(1),
                        reader.GetString(2),
                        reader.GetString(3),
                        reader.GetString(4),
                        reader.GetString(5),
                        reader.GetString(6),
                        reader.GetString(7),
                        reader.GetString(8),
                        reader.GetString(9),
                        reader.GetString(10),
                        reader.GetString(11),
                        reader.GetString(12),
                        reader.GetDouble(13),
                        reader.GetString(14),
                        reader.IsDBNull(15) ? null : reader.GetString(15),
                        reader.GetString(16),
                        reader.IsDBNull(17) ? null : reader.GetString(17),
                        reader.GetString(18),
                        reader.GetString(19),
                        reader.GetString(20)));
                }
            }

            var repliesByCreation = FetchRepliesByCreation(conn, rawRows.Select(r => r.Id).ToList());
            var creations = rawRows.Select(r => new StudioCreation(
                Id: r.Id,
                CreatedAtUtc: r.CreatedAt,
                Title: r.Title,
                Kind: r.Kind,
                Mode: r.Mode,
                StyleLabel: r.Style,
                AuthorModel: r.Author,
                ImageModels: JsonSerializer.Deserialize<List<string>>(r.ImageModelsJson, ReadJsonOptions) ?? new List<string>(),
                SplitWriterModel: r.SplitWriter,
                StudioNote: r.Note,
                Sparks: JsonSerializer.Deserialize<List<string>>(r.SparksJson, ReadJsonOptions) ?? new List<string>(),
                SourcePrompt: r.SourcePrompt,
                Pages: JsonSerializer.Deserialize<List<StudioPageInput>>(r.PagesJson, ReadJsonOptions) ?? new List<StudioPageInput>(),
                EstimatedCostUsd: r.Cost,
                LocalJobIds: JsonSerializer.Deserialize<List<string>>(r.LocalJobsJson, ReadJsonOptions) ?? new List<string>(),
                SeenAtUtc: r.SeenAt,
                Rating: r.Rating,
                RatingUpdatedAtUtc: r.RatingAt,
                Replies: repliesByCreation.TryGetValue(r.Id, out var list) ? list : Array.Empty<StudioCreationReply>(),
                PlanningTrace: ParsePlanningTrace(r.PlanningTraceJson),
                Status: r.Status,
                ErrorMessage: r.ErrorMessage)).ToList();

            return new StudioCreationsPage(creations, unreadCount, totalCount, lovedCount);
        }

        public StudioCreation? GetCreation(string id)
        {
            var cleanId = ValidateCreationId(id);
            using var conn = OpenConnection();
            VerifySchemaVersion(conn);
            using var cmd = conn.CreateCommand();
            cmd.CommandText =
                """
                SELECT
                    id, created_at_utc, title, kind, mode, style_label,
                    author_model, image_models_json, split_writer_model, studio_note,
                    sparks_json, source_prompt, pages_json, estimated_cost_usd,
                    local_job_ids_json, seen_at_utc, rating, rating_updated_at_utc,
                    planning_trace_json, status, error_message
                FROM studio_creations
                WHERE id = @id
                LIMIT 1;
                """;
            cmd.Parameters.AddWithValue("@id", cleanId);
            using var reader = cmd.ExecuteReader();
            if (!reader.Read()) return null;

            var rowId = reader.GetString(0);
            var createdAt = reader.GetString(1);
            var title = reader.GetString(2);
            var kind = reader.GetString(3);
            var mode = reader.GetString(4);
            var style = reader.GetString(5);
            var author = reader.GetString(6);
            var imageModelsJson = reader.GetString(7);
            var splitWriter = reader.GetString(8);
            var note = reader.GetString(9);
            var sparksJson = reader.GetString(10);
            var sourcePrompt = reader.GetString(11);
            var pagesJson = reader.GetString(12);
            var cost = reader.GetDouble(13);
            var localJobsJson = reader.GetString(14);
            var seenAt = reader.IsDBNull(15) ? null : reader.GetString(15);
            var rating = reader.GetString(16);
            var ratingAt = reader.IsDBNull(17) ? null : reader.GetString(17);
            var planningTraceJson = reader.GetString(18);
            var status = reader.GetString(19);
            var errorMessage = reader.GetString(20);
            reader.Close();

            var repliesByCreation = FetchRepliesByCreation(conn, new[] { rowId });
            return new StudioCreation(
                Id: rowId,
                CreatedAtUtc: createdAt,
                Title: title,
                Kind: kind,
                Mode: mode,
                StyleLabel: style,
                AuthorModel: author,
                ImageModels: JsonSerializer.Deserialize<List<string>>(imageModelsJson, ReadJsonOptions) ?? new List<string>(),
                SplitWriterModel: splitWriter,
                StudioNote: note,
                Sparks: JsonSerializer.Deserialize<List<string>>(sparksJson, ReadJsonOptions) ?? new List<string>(),
                SourcePrompt: sourcePrompt,
                Pages: JsonSerializer.Deserialize<List<StudioPageInput>>(pagesJson, ReadJsonOptions) ?? new List<StudioPageInput>(),
                EstimatedCostUsd: cost,
                LocalJobIds: JsonSerializer.Deserialize<List<string>>(localJobsJson, ReadJsonOptions) ?? new List<string>(),
                SeenAtUtc: seenAt,
                Rating: rating,
                RatingUpdatedAtUtc: ratingAt,
                Replies: repliesByCreation.TryGetValue(rowId, out var list) ? list : Array.Empty<StudioCreationReply>(),
                PlanningTrace: ParsePlanningTrace(planningTraceJson),
                Status: status,
                ErrorMessage: errorMessage);
        }

        private static Dictionary<string, List<StudioCreationReply>> FetchRepliesByCreation(SqliteConnection conn, IReadOnlyList<string> creationIds)
        {
            var result = new Dictionary<string, List<StudioCreationReply>>(StringComparer.Ordinal);
            if (creationIds.Count == 0) return result;
            using var cmd = conn.CreateCommand();
            var paramNames = new List<string>(creationIds.Count);
            for (var i = 0; i < creationIds.Count; i++)
            {
                var p = $"@c{i}";
                paramNames.Add(p);
                cmd.Parameters.AddWithValue(p, creationIds[i]);
            }
            cmd.CommandText =
                $"""
                SELECT id, creation_id, created_at_utc, body, consumed_at_utc, consumed_by_creation_id
                FROM studio_creation_replies
                WHERE creation_id IN ({string.Join(", ", paramNames)})
                ORDER BY id ASC;
                """;
            using var reader = cmd.ExecuteReader();
            while (reader.Read())
            {
                var reply = new StudioCreationReply(
                    Id: reader.GetInt64(0),
                    CreationId: reader.GetString(1),
                    CreatedAtUtc: reader.GetString(2),
                    Body: reader.GetString(3),
                    ConsumedAtUtc: reader.IsDBNull(4) ? null : reader.GetString(4),
                    ConsumedByCreationId: reader.IsDBNull(5) ? null : reader.GetString(5));
                if (!result.TryGetValue(reply.CreationId, out var list))
                {
                    list = new List<StudioCreationReply>();
                    result[reply.CreationId] = list;
                }
                list.Add(reply);
            }
            return result;
        }

        public (bool Found, string? SeenAtUtc, int UnreadCount) MarkSeen(string id)
        {
            var cleanId = ValidateCreationId(id);
            lock (_writeGate)
            {
                using var conn = OpenConnection();
                VerifySchemaVersion(conn);
                var now = NowIsoUtc();
                using var tx = conn.BeginTransaction();
                using var cmd = conn.CreateCommand();
                cmd.Transaction = tx;
                cmd.CommandText = "UPDATE studio_creations SET seen_at_utc = COALESCE(seen_at_utc, @now) WHERE id = @id;";
                cmd.Parameters.AddWithValue("@now", now);
                cmd.Parameters.AddWithValue("@id", cleanId);
                var updated = cmd.ExecuteNonQuery();
                if (updated == 0)
                    return (false, null, CountUnread(conn));

                cmd.CommandText = "SELECT seen_at_utc FROM studio_creations WHERE id = @id;";
                var seenAt = cmd.ExecuteScalar() as string;
                tx.Commit();
                return (true, seenAt, CountUnread(conn));
            }
        }

        public (bool Found, string Rating, string? RatingUpdatedAtUtc) SetRating(string id, string? rating)
        {
            var cleanId = ValidateCreationId(id);
            var cleanRating = (rating ?? "").Trim().ToLowerInvariant();
            if (!AllowedRatings.Contains(cleanRating))
                throw new InvalidDataException("rating must be '', 'love', or 'meh'.");

            lock (_writeGate)
            {
                using var conn = OpenConnection();
                VerifySchemaVersion(conn);
                var now = cleanRating.Length > 0 ? NowIsoUtc() : null;
                using var tx = conn.BeginTransaction();
                using var cmd = conn.CreateCommand();
                cmd.Transaction = tx;
                cmd.CommandText =
                    """
                    UPDATE studio_creations
                    SET rating = @rating,
                        rating_updated_at_utc = @at,
                        seen_at_utc = COALESCE(seen_at_utc, @seenNow)
                    WHERE id = @id;
                    """;
                cmd.Parameters.AddWithValue("@rating", cleanRating);
                cmd.Parameters.AddWithValue("@at", (object?)now ?? DBNull.Value);
                cmd.Parameters.AddWithValue("@seenNow", NowIsoUtc());
                cmd.Parameters.AddWithValue("@id", cleanId);
                var updated = cmd.ExecuteNonQuery();
                if (updated == 0)
                    return (false, "", null);
                tx.Commit();
                return (true, cleanRating, now);
            }
        }

        public StudioCreationReply? AddReply(string creationId, string? body)
        {
            var cleanId = ValidateCreationId(creationId);
            var cleanBody = ValidateRequiredText(body, "body", MaxBodyChars);
            lock (_writeGate)
            {
                using var conn = OpenConnection();
                VerifySchemaVersion(conn);
                using var tx = conn.BeginTransaction();
                using var checkCmd = conn.CreateCommand();
                checkCmd.Transaction = tx;
                checkCmd.CommandText = "SELECT 1 FROM studio_creations WHERE id = @id;";
                checkCmd.Parameters.AddWithValue("@id", cleanId);
                if (checkCmd.ExecuteScalar() == null)
                    return null;

                var now = NowIsoUtc();
                using var cmd = conn.CreateCommand();
                cmd.Transaction = tx;
                cmd.CommandText =
                    """
                    INSERT INTO studio_creation_replies (creation_id, created_at_utc, body)
                    VALUES (@creationId, @now, @body);
                    SELECT last_insert_rowid();
                    """;
                cmd.Parameters.AddWithValue("@creationId", cleanId);
                cmd.Parameters.AddWithValue("@now", now);
                cmd.Parameters.AddWithValue("@body", cleanBody);
                var newId = Convert.ToInt64(cmd.ExecuteScalar(), CultureInfo.InvariantCulture);

                using var markSeen = conn.CreateCommand();
                markSeen.Transaction = tx;
                markSeen.CommandText = "UPDATE studio_creations SET seen_at_utc = COALESCE(seen_at_utc, @now) WHERE id = @id;";
                markSeen.Parameters.AddWithValue("@now", now);
                markSeen.Parameters.AddWithValue("@id", cleanId);
                markSeen.ExecuteNonQuery();

                tx.Commit();
                return new StudioCreationReply(newId, cleanId, now, cleanBody, null, null);
            }
        }

        public StudioIdea AddIdea(string? body)
        {
            var cleanBody = ValidateRequiredText(body, "body", MaxBodyChars);
            lock (_writeGate)
            {
                using var conn = OpenConnection();
                VerifySchemaVersion(conn);
                var now = NowIsoUtc();
                using var tx = conn.BeginTransaction();
                using var cmd = conn.CreateCommand();
                cmd.Transaction = tx;
                cmd.CommandText =
                    """
                    INSERT INTO studio_ideas (created_at_utc, body, status)
                    VALUES (@now, @body, 'queued');
                    SELECT last_insert_rowid();
                    """;
                cmd.Parameters.AddWithValue("@now", now);
                cmd.Parameters.AddWithValue("@body", cleanBody);
                var newId = Convert.ToInt64(cmd.ExecuteScalar(), CultureInfo.InvariantCulture);
                tx.Commit();
                return new StudioIdea(newId, now, cleanBody, "queued", null, null);
            }
        }

        public IReadOnlyList<StudioIdea> ListIdeas(int limit = 25)
        {
            if (limit < 1 || limit > MaxPageSize)
                throw new InvalidDataException($"limit must be between 1 and {MaxPageSize}.");
            using var conn = OpenConnection();
            VerifySchemaVersion(conn);
            using var cmd = conn.CreateCommand();
            cmd.CommandText =
                """
                SELECT id, created_at_utc, body, status, consumed_at_utc, consumed_by_creation_id
                FROM studio_ideas
                ORDER BY CASE WHEN status = 'queued' THEN 0 ELSE 1 END, id DESC
                LIMIT @limit;
                """;
            cmd.Parameters.AddWithValue("@limit", limit);
            var list = new List<StudioIdea>();
            using var reader = cmd.ExecuteReader();
            while (reader.Read())
            {
                list.Add(new StudioIdea(
                    Id: reader.GetInt64(0),
                    CreatedAtUtc: reader.GetString(1),
                    Body: reader.GetString(2),
                    Status: reader.GetString(3),
                    ConsumedAtUtc: reader.IsDBNull(4) ? null : reader.GetString(4),
                    ConsumedByCreationId: reader.IsDBNull(5) ? null : reader.GetString(5)));
            }
            return list;
        }

        public StudioFeedbackPayload GetFeedback(bool unconsumedOnly = true, int limit = 25)
        {
            if (limit < 1 || limit > MaxPageSize)
                throw new InvalidDataException($"limit must be between 1 and {MaxPageSize}.");
            using var conn = OpenConnection();
            VerifySchemaVersion(conn);

            var ideas = new List<StudioIdea>();
            using (var cmd = conn.CreateCommand())
            {
                var where = unconsumedOnly ? "WHERE status = 'queued'" : "";
                cmd.CommandText =
                    $"""
                    SELECT id, created_at_utc, body, status, consumed_at_utc, consumed_by_creation_id
                    FROM studio_ideas
                    {where}
                    ORDER BY id ASC
                    LIMIT @limit;
                    """;
                cmd.Parameters.AddWithValue("@limit", limit);
                using var reader = cmd.ExecuteReader();
                while (reader.Read())
                {
                    ideas.Add(new StudioIdea(
                        reader.GetInt64(0),
                        reader.GetString(1),
                        reader.GetString(2),
                        reader.GetString(3),
                        reader.IsDBNull(4) ? null : reader.GetString(4),
                        reader.IsDBNull(5) ? null : reader.GetString(5)));
                }
            }

            var replies = new List<StudioCreationReply>();
            using (var cmd = conn.CreateCommand())
            {
                var where = unconsumedOnly ? "WHERE consumed_at_utc IS NULL" : "";
                cmd.CommandText =
                    $"""
                    SELECT id, creation_id, created_at_utc, body, consumed_at_utc, consumed_by_creation_id
                    FROM studio_creation_replies
                    {where}
                    ORDER BY id ASC
                    LIMIT @limit;
                    """;
                cmd.Parameters.AddWithValue("@limit", limit);
                using var reader = cmd.ExecuteReader();
                while (reader.Read())
                {
                    replies.Add(new StudioCreationReply(
                        reader.GetInt64(0),
                        reader.GetString(1),
                        reader.GetString(2),
                        reader.GetString(3),
                        reader.IsDBNull(4) ? null : reader.GetString(4),
                        reader.IsDBNull(5) ? null : reader.GetString(5)));
                }
            }

            var ratings = new List<StudioCreationRatingSummary>();
            using (var cmd = conn.CreateCommand())
            {
                cmd.CommandText =
                    """
                    SELECT id, title, kind, mode, style_label, rating, rating_updated_at_utc
                    FROM studio_creations
                    WHERE rating != ''
                    ORDER BY rating_updated_at_utc DESC, created_at_utc DESC
                    LIMIT @limit;
                    """;
                cmd.Parameters.AddWithValue("@limit", limit);
                using var reader = cmd.ExecuteReader();
                while (reader.Read())
                {
                    ratings.Add(new StudioCreationRatingSummary(
                        reader.GetString(0),
                        reader.GetString(1),
                        reader.GetString(2),
                        reader.GetString(3),
                        reader.GetString(4),
                        reader.GetString(5),
                        reader.IsDBNull(6) ? null : reader.GetString(6)));
                }
            }

            return new StudioFeedbackPayload(ideas, replies, ratings);
        }

        public (int AckedIdeas, int AckedReplies) AckFeedback(
            IReadOnlyList<long>? ideaIds,
            IReadOnlyList<long>? replyIds,
            string? creationId)
        {
            string? cleanCreationId = null;
            if (!string.IsNullOrWhiteSpace(creationId))
                cleanCreationId = ValidateCreationId(creationId);

            var cleanIdeaIds = (ideaIds ?? Array.Empty<long>()).Where(id => id > 0).Distinct().Take(100).ToList();
            var cleanReplyIds = (replyIds ?? Array.Empty<long>()).Where(id => id > 0).Distinct().Take(100).ToList();

            lock (_writeGate)
            {
                using var conn = OpenConnection();
                VerifySchemaVersion(conn);
                var now = NowIsoUtc();
                using var tx = conn.BeginTransaction();
                var ackedIdeas = 0;
                var ackedReplies = 0;

                foreach (var ideaId in cleanIdeaIds)
                {
                    using var cmd = conn.CreateCommand();
                    cmd.Transaction = tx;
                    cmd.CommandText =
                        """
                        UPDATE studio_ideas
                        SET status = 'consumed',
                            consumed_at_utc = @now,
                            consumed_by_creation_id = @creationId
                        WHERE id = @id AND status = 'queued';
                        """;
                    cmd.Parameters.AddWithValue("@now", now);
                    cmd.Parameters.AddWithValue("@creationId", (object?)cleanCreationId ?? DBNull.Value);
                    cmd.Parameters.AddWithValue("@id", ideaId);
                    ackedIdeas += cmd.ExecuteNonQuery();
                }

                foreach (var replyId in cleanReplyIds)
                {
                    using var cmd = conn.CreateCommand();
                    cmd.Transaction = tx;
                    cmd.CommandText =
                        """
                        UPDATE studio_creation_replies
                        SET consumed_at_utc = @now,
                            consumed_by_creation_id = @creationId
                        WHERE id = @id AND consumed_at_utc IS NULL;
                        """;
                    cmd.Parameters.AddWithValue("@now", now);
                    cmd.Parameters.AddWithValue("@creationId", (object?)cleanCreationId ?? DBNull.Value);
                    cmd.Parameters.AddWithValue("@id", replyId);
                    ackedReplies += cmd.ExecuteNonQuery();
                }

                tx.Commit();
                return (ackedIdeas, ackedReplies);
            }
        }

        public StudioCreation? AppendRegeneratedPage(
            string creationId,
            StudioPageInput page,
            string jobId,
            double addedCostUsd,
            object? renderJobMeta = null)
        {
            var cleanId = ValidateCreationId(creationId);
            var cleanJobId = ValidateRequiredText(jobId, "jobId", 64);
            if (!double.IsFinite(addedCostUsd) || addedCostUsd < 0 || addedCostUsd > 500)
                throw new InvalidDataException("addedCostUsd must be between 0 and 500.");

            lock (_writeGate)
            {
                using var conn = OpenConnection();
                VerifySchemaVersion(conn);
                using var tx = conn.BeginTransaction();

                string imageModelsJson;
                string pagesJson;
                string localJobsJson;
                string planningTraceJson;
                double existingCost;
                using (var readCmd = conn.CreateCommand())
                {
                    readCmd.Transaction = tx;
                    readCmd.CommandText =
                        """
                        SELECT image_models_json, pages_json, local_job_ids_json,
                               estimated_cost_usd, planning_trace_json
                        FROM studio_creations
                        WHERE id = @id
                        LIMIT 1;
                        """;
                    readCmd.Parameters.AddWithValue("@id", cleanId);
                    using var r = readCmd.ExecuteReader();
                    if (!r.Read())
                        return null;
                    imageModelsJson = r.GetString(0);
                    pagesJson = r.GetString(1);
                    localJobsJson = r.GetString(2);
                    existingCost = r.GetDouble(3);
                    planningTraceJson = r.GetString(4);
                }

                var pages = JsonSerializer.Deserialize<List<StudioPageInput>>(pagesJson, ReadJsonOptions) ?? new List<StudioPageInput>();
                var nextPageNum = pages.Count + 1;
                if (nextPageNum > MaxCreationPages)
                    throw new InvalidDataException($"Image creation already has the maximum of {MaxCreationPages} pages/takes.");

                var validatedList = ValidatePages(new[] { page with { PageNum = nextPageNum } }, allowEmpty: false);
                var validatedPage = validatedList[0];
                pages.Add(validatedPage);

                var imageModels = JsonSerializer.Deserialize<List<string>>(imageModelsJson, ReadJsonOptions) ?? new List<string>();
                if (!string.IsNullOrWhiteSpace(validatedPage.Generator)
                    && !imageModels.Contains(validatedPage.Generator, StringComparer.Ordinal))
                {
                    imageModels.Add(validatedPage.Generator);
                }

                var localJobs = JsonSerializer.Deserialize<List<string>>(localJobsJson, ReadJsonOptions) ?? new List<string>();
                if (!localJobs.Contains(cleanJobId, StringComparer.Ordinal))
                {
                    localJobs.Add(cleanJobId);
                }

                var updatedTraceJson = AppendRenderJobToPlanningTrace(planningTraceJson, renderJobMeta);
                var nextCost = Math.Round(existingCost + addedCostUsd, 4);

                using (var upd = conn.CreateCommand())
                {
                    upd.Transaction = tx;
                    upd.CommandText =
                        """
                        UPDATE studio_creations
                        SET pages_json = @pages,
                            image_models_json = @imageModels,
                            local_job_ids_json = @localJobs,
                            estimated_cost_usd = @cost,
                            planning_trace_json = @trace,
                            status = 'published',
                            error_message = ''
                        WHERE id = @id;
                        """;
                    upd.Parameters.AddWithValue("@pages", JsonSerializer.Serialize(pages));
                    upd.Parameters.AddWithValue("@imageModels", JsonSerializer.Serialize(imageModels));
                    upd.Parameters.AddWithValue("@localJobs", JsonSerializer.Serialize(localJobs));
                    upd.Parameters.AddWithValue("@cost", nextCost);
                    upd.Parameters.AddWithValue("@trace", updatedTraceJson);
                    upd.Parameters.AddWithValue("@id", cleanId);
                    upd.ExecuteNonQuery();
                }

                tx.Commit();
            }

            return GetCreation(cleanId);
        }

        private static string AppendRenderJobToPlanningTrace(string existingJson, object? renderJobMeta)
        {
            if (renderJobMeta == null) return existingJson;
            Dictionary<string, object?> traceObj;
            if (string.IsNullOrWhiteSpace(existingJson))
            {
                traceObj = new Dictionary<string, object?>(StringComparer.Ordinal);
            }
            else
            {
                using var doc = JsonDocument.Parse(existingJson);
                if (doc.RootElement.ValueKind != JsonValueKind.Object)
                    return existingJson;
                traceObj = new Dictionary<string, object?>(StringComparer.Ordinal);
                foreach (var prop in doc.RootElement.EnumerateObject())
                {
                    traceObj[prop.Name] = prop.Value.Clone();
                }
            }

            var renderJobs = new List<JsonElement>();
            if (traceObj.TryGetValue("renderJobs", out var existingJobsObj)
                && existingJobsObj is JsonElement existingJobsEl
                && existingJobsEl.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in existingJobsEl.EnumerateArray())
                    renderJobs.Add(item.Clone());
            }
            renderJobs.Add(JsonSerializer.SerializeToElement(renderJobMeta));
            traceObj["renderJobs"] = renderJobs;

            var serialized = JsonSerializer.Serialize(traceObj);
            return serialized.Length <= MaxPlanningTraceChars ? serialized : existingJson;
        }
    }
}
