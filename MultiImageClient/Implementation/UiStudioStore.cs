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
        string StyleLabel,
        string AuthorModel,
        IReadOnlyList<string> ImageModels,
        string? SplitWriterModel,
        string StudioNote,
        string SourcePrompt,
        IReadOnlyList<StudioPageInput> Pages,
        double EstimatedCostUsd,
        IReadOnlyList<string>? LocalJobIds,
        JsonElement? Details = null,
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
        string StyleLabel,
        string AuthorModel,
        IReadOnlyList<string> ImageModels,
        string SplitWriterModel,
        string StudioNote,
        string SourcePrompt,
        IReadOnlyList<StudioPageInput> Pages,
        double EstimatedCostUsd,
        IReadOnlyList<string> LocalJobIds,
        string? SeenAtUtc,
        string Rating,
        string? RatingUpdatedAtUtc,
        IReadOnlyList<StudioCreationReply> Replies,
        JsonElement? Details = null,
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
        string StyleLabel,
        string Rating,
        string? RatingUpdatedAtUtc);

    /// Disk-backed SQLite store for the owner-only AI Art Studio viewer and
    /// two-way feedback inbox. Uses a pipeline-agnostic details_json column so
    /// the viewer requires zero legacy shims as the generation pipeline evolves.
    public sealed class UiStudioStore
    {
        public const string FileName = "studio.sqlite3";
        private const string SchemaVersion = "5";

        private static readonly Regex CreationIdRegex = new(@"\A[A-Za-z0-9_-]{4,64}\z", RegexOptions.Compiled);
        private static readonly HashSet<string> AllowedFilters = new(StringComparer.Ordinal) { "unread", "all", "loved" };
        private static readonly HashSet<string> AllowedKinds = new(StringComparer.Ordinal) { "single", "comic" };
        private static readonly HashSet<string> AllowedStatuses = new(StringComparer.Ordinal) { "published", "rejected", "failed" };
        private static readonly HashSet<string> AllowedRatings = new(StringComparer.Ordinal) { "", "love", "meh" };
        private static readonly JsonSerializerOptions ReadJsonOptions = new() { PropertyNameCaseInsensitive = true };

        // One-shot v4 -> v5 backfill helper map (removed in Commit 2 along with MigrateV4ToV5IfNeeded).
        private static readonly Dictionary<string, string> LegacyAuthorModelMap = new(StringComparer.OrdinalIgnoreCase)
        {
            ["opus"] = "claude-opus-5-5",
            ["sonnet"] = "claude-sonnet-5-5",
            ["haiku"] = "claude-haiku-5-5",
            ["gemini-4-neon-xhigh"] = "gemini-4-neon",
            ["gemini-4-neon-high"] = "gemini-4-neon",
        };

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
                        MigrateV4ToV5IfNeeded(conn);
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
                    INSERT OR IGNORE INTO meta (key, value) VALUES ('schema_version', '5');

                    CREATE TABLE IF NOT EXISTS studio_creations (
                        id TEXT PRIMARY KEY,
                        created_at_utc TEXT NOT NULL,
                        title TEXT NOT NULL,
                        kind TEXT NOT NULL CHECK(kind IN ('single', 'comic')),
                        style_label TEXT NOT NULL,
                        author_model TEXT NOT NULL,
                        image_models_json TEXT NOT NULL,
                        split_writer_model TEXT NOT NULL DEFAULT '',
                        studio_note TEXT NOT NULL,
                        source_prompt TEXT NOT NULL,
                        pages_json TEXT NOT NULL,
                        estimated_cost_usd REAL NOT NULL DEFAULT 0,
                        local_job_ids_json TEXT NOT NULL DEFAULT '[]',
                        details_json TEXT NOT NULL DEFAULT '',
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

        // One-shot atomic migration from schema v4 -> v5: normalizes legacy author slugs,
        // converts mode/sparks/planning_trace into self-describing details_json, and drops
        // mode, sparks_json, and planning_trace_json. Deleted in Commit 2 once deployed.
        private static void MigrateV4ToV5IfNeeded(SqliteConnection conn)
        {
            string? ver;
            using (var vcmd = conn.CreateCommand())
            {
                vcmd.CommandText = "SELECT value FROM meta WHERE key = 'schema_version';";
                ver = vcmd.ExecuteScalar() as string;
            }
            if (!string.Equals(ver, "4", StringComparison.Ordinal))
                return;

            using (var fkOff = conn.CreateCommand())
            {
                fkOff.CommandText = "PRAGMA foreign_keys = OFF;";
                fkOff.ExecuteNonQuery();
            }

            try
            {
                using var tx = conn.BeginTransaction(deferred: false);
                using (var recheck = conn.CreateCommand())
                {
                    recheck.Transaction = tx;
                    recheck.CommandText = "SELECT value FROM meta WHERE key = 'schema_version';";
                    if (!string.Equals(recheck.ExecuteScalar() as string, "4", StringComparison.Ordinal))
                    {
                        tx.Commit();
                        return;
                    }
                }

                using (var createCmd = conn.CreateCommand())
                {
                    createCmd.Transaction = tx;
                    createCmd.CommandText =
                        """
                        CREATE TABLE studio_creations_v5 (
                            id TEXT PRIMARY KEY,
                            created_at_utc TEXT NOT NULL,
                            title TEXT NOT NULL,
                            kind TEXT NOT NULL CHECK(kind IN ('single', 'comic')),
                            style_label TEXT NOT NULL,
                            author_model TEXT NOT NULL,
                            image_models_json TEXT NOT NULL,
                            split_writer_model TEXT NOT NULL DEFAULT '',
                            studio_note TEXT NOT NULL,
                            source_prompt TEXT NOT NULL,
                            pages_json TEXT NOT NULL,
                            estimated_cost_usd REAL NOT NULL DEFAULT 0,
                            local_job_ids_json TEXT NOT NULL DEFAULT '[]',
                            details_json TEXT NOT NULL DEFAULT '',
                            status TEXT NOT NULL DEFAULT 'published' CHECK(status IN ('published', 'rejected', 'failed')),
                            error_message TEXT NOT NULL DEFAULT '',
                            seen_at_utc TEXT,
                            rating TEXT NOT NULL DEFAULT '' CHECK(rating IN ('', 'love', 'meh')),
                            rating_updated_at_utc TEXT
                        );
                        """;
                    createCmd.ExecuteNonQuery();
                }

                var rows = new List<(
                    string Id, string CreatedAt, string Title, string Kind, string Mode, string StyleLabel,
                    string AuthorModel, string ImageModelsJson, string SplitWriter, string Note, string SparksJson,
                    string SourcePrompt, string PagesJson, double Cost, string LocalJobsJson, string PlanningTraceJson,
                    string Status, string ErrorMessage, string? SeenAt, string Rating, string? RatingAt)>();

                using (var readCmd = conn.CreateCommand())
                {
                    readCmd.Transaction = tx;
                    readCmd.CommandText =
                        """
                        SELECT
                            id, created_at_utc, title, kind, mode, style_label,
                            author_model, image_models_json, split_writer_model, studio_note,
                            sparks_json, source_prompt, pages_json, estimated_cost_usd,
                            local_job_ids_json, planning_trace_json, status, error_message,
                            seen_at_utc, rating, rating_updated_at_utc
                        FROM studio_creations;
                        """;
                    using var r = readCmd.ExecuteReader();
                    while (r.Read())
                    {
                        rows.Add((
                            r.GetString(0), r.GetString(1), r.GetString(2), r.GetString(3), r.GetString(4), r.GetString(5),
                            r.GetString(6), r.GetString(7), r.GetString(8), r.GetString(9), r.GetString(10),
                            r.GetString(11), r.GetString(12), r.GetDouble(13), r.GetString(14), r.GetString(15),
                            r.GetString(16), r.GetString(17),
                            r.IsDBNull(18) ? null : r.GetString(18),
                            r.GetString(19),
                            r.IsDBNull(20) ? null : r.GetString(20)));
                    }
                }

                foreach (var row in rows)
                {
                    var normalizedAuthor = LegacyAuthorModelMap.TryGetValue(row.AuthorModel.Trim(), out var mapped)
                        ? mapped
                        : row.AuthorModel.Trim();
                    var detailsJson = ConvertV4RowToV5DetailsJson(
                        row.Kind, row.Mode, normalizedAuthor, row.SplitWriter,
                        row.SparksJson, row.SourcePrompt, row.PlanningTraceJson);

                    using var ins = conn.CreateCommand();
                    ins.Transaction = tx;
                    ins.CommandText =
                        """
                        INSERT INTO studio_creations_v5 (
                            id, created_at_utc, title, kind, style_label, author_model,
                            image_models_json, split_writer_model, studio_note, source_prompt,
                            pages_json, estimated_cost_usd, local_job_ids_json, details_json,
                            status, error_message, seen_at_utc, rating, rating_updated_at_utc
                        ) VALUES (
                            @id, @created, @title, @kind, @style, @author,
                            @imageModels, @splitWriter, @note, @sourcePrompt,
                            @pages, @cost, @localJobs, @details,
                            @status, @errorMessage, @seenAt, @rating, @ratingAt
                        );
                        """;
                    ins.Parameters.AddWithValue("@id", row.Id);
                    ins.Parameters.AddWithValue("@created", row.CreatedAt);
                    ins.Parameters.AddWithValue("@title", row.Title);
                    ins.Parameters.AddWithValue("@kind", row.Kind);
                    ins.Parameters.AddWithValue("@style", row.StyleLabel);
                    ins.Parameters.AddWithValue("@author", normalizedAuthor);
                    ins.Parameters.AddWithValue("@imageModels", row.ImageModelsJson);
                    ins.Parameters.AddWithValue("@splitWriter", row.SplitWriter);
                    ins.Parameters.AddWithValue("@note", row.Note);
                    ins.Parameters.AddWithValue("@sourcePrompt", row.SourcePrompt);
                    ins.Parameters.AddWithValue("@pages", row.PagesJson);
                    ins.Parameters.AddWithValue("@cost", row.Cost);
                    ins.Parameters.AddWithValue("@localJobs", row.LocalJobsJson);
                    ins.Parameters.AddWithValue("@details", detailsJson);
                    ins.Parameters.AddWithValue("@status", row.Status);
                    ins.Parameters.AddWithValue("@errorMessage", row.ErrorMessage);
                    ins.Parameters.AddWithValue("@seenAt", (object?)row.SeenAt ?? DBNull.Value);
                    ins.Parameters.AddWithValue("@rating", row.Rating);
                    ins.Parameters.AddWithValue("@ratingAt", (object?)row.RatingAt ?? DBNull.Value);
                    ins.ExecuteNonQuery();
                }

                using (var swapCmd = conn.CreateCommand())
                {
                    swapCmd.Transaction = tx;
                    swapCmd.CommandText =
                        """
                        DROP TABLE studio_creations;
                        ALTER TABLE studio_creations_v5 RENAME TO studio_creations;
                        CREATE INDEX ix_studio_creations_created
                            ON studio_creations(created_at_utc DESC, id DESC);
                        CREATE INDEX ix_studio_creations_seen
                            ON studio_creations(seen_at_utc, created_at_utc DESC);
                        UPDATE meta SET value = '5' WHERE key = 'schema_version';
                        """;
                    swapCmd.ExecuteNonQuery();
                }

                tx.Commit();
            }
            finally
            {
                using var fkOn = conn.CreateCommand();
                fkOn.CommandText = "PRAGMA foreign_keys = ON;";
                fkOn.ExecuteNonQuery();
            }

            using (var fkCheck = conn.CreateCommand())
            {
                fkCheck.CommandText = "PRAGMA foreign_key_check;";
                using var r = fkCheck.ExecuteReader();
                if (r.Read())
                    throw new InvalidDataException("Foreign key violation detected after v4->v5 studio migration.");
            }
        }

        private static string ConvertV4RowToV5DetailsJson(
            string kind,
            string mode,
            string authorModel,
            string splitWriter,
            string sparksJson,
            string sourcePrompt,
            string planningTraceJson)
        {
            var teaser = "";
            var sources = new List<object>();
            var renderJobs = new List<JsonElement>();
            var sections = new List<object>();

            JsonElement? traceRoot = null;
            JsonDocument? traceDoc = null;
            if (!string.IsNullOrWhiteSpace(planningTraceJson))
            {
                traceDoc = JsonDocument.Parse(planningTraceJson);
                if (traceDoc.RootElement.ValueKind == JsonValueKind.Object)
                    traceRoot = traceDoc.RootElement;
            }

            try
            {
                string StrProp(string name)
                {
                    if (traceRoot.HasValue
                        && traceRoot.Value.TryGetProperty(name, out var el)
                        && el.ValueKind == JsonValueKind.String)
                    {
                        return (el.GetString() ?? "").Trim();
                    }
                    return "";
                }

                teaser = StrProp("teaser");

                if (traceRoot.HasValue
                    && traceRoot.Value.TryGetProperty("sources", out var srcArr)
                    && srcArr.ValueKind == JsonValueKind.Array)
                {
                    foreach (var s in srcArr.EnumerateArray())
                    {
                        if (s.ValueKind != JsonValueKind.Object) continue;
                        var cat = s.TryGetProperty("category", out var cEl) && cEl.ValueKind == JsonValueKind.String
                            ? (cEl.GetString() ?? "").Trim() : "";
                        var id = s.TryGetProperty("id", out var idEl) && idEl.ValueKind == JsonValueKind.String
                            ? (idEl.GetString() ?? "").Trim() : "";
                        var lbl = s.TryGetProperty("label", out var lEl) && lEl.ValueKind == JsonValueKind.String
                            ? (lEl.GetString() ?? "").Trim() : "";
                        int? yr = null;
                        if (s.TryGetProperty("year", out var yEl) && yEl.ValueKind == JsonValueKind.Number && yEl.TryGetInt32(out var yi))
                            yr = yi;
                        if (cat.Length == 0 && lbl.Length == 0) continue;
                        sources.Add(new { category = cat, id, label = lbl, year = yr, url = "", imageUrl = "" });
                    }
                }
                if (sources.Count == 0 && !string.IsNullOrWhiteSpace(sparksJson))
                {
                    var sparks = JsonSerializer.Deserialize<List<string>>(sparksJson, ReadJsonOptions) ?? new List<string>();
                    foreach (var sp in sparks)
                    {
                        var clean = (sp ?? "").Trim();
                        if (clean.Length > 0)
                            sources.Add(new { category = "", id = "", label = clean, year = (int?)null, url = "", imageUrl = "" });
                    }
                }

                if (traceRoot.HasValue
                    && traceRoot.Value.TryGetProperty("renderJobs", out var rjArr)
                    && rjArr.ValueKind == JsonValueKind.Array)
                {
                    foreach (var rj in rjArr.EnumerateArray())
                        renderJobs.Add(rj.Clone());
                }

                // Section 1: Run & Parameters
                var runKv = new List<string[]>();
                var triggeredBy = StrProp("triggeredBy");
                if (triggeredBy.Length > 0) runKv.Add(new[] { "Triggered by", triggeredBy });
                if (mode.Trim().Length > 0) runKv.Add(new[] { "Mode (historical)", mode.Trim() });
                var authorLbl = StrProp("authorModelLabel");
                runKv.Add(new[] { "Author model", authorLbl.Length > 0 ? $"{authorLbl} ({authorModel})" : authorModel });
                var shape = StrProp("shape");
                if (shape.Length > 0) runKv.Add(new[] { "Aspect ratio", shape });
                var engine = string.Join(" · ", new[] { StrProp("ideationClient"), StrProp("authorProvider") }.Where(x => x.Length > 0));
                if (engine.Length > 0) runKv.Add(new[] { "Engine", engine });
                if (traceRoot.HasValue
                    && traceRoot.Value.TryGetProperty("ideationTokens", out var tokEl)
                    && tokEl.ValueKind == JsonValueKind.Object)
                {
                    var bits = new List<string>();
                    if (tokEl.TryGetProperty("input", out var iEl) && iEl.TryGetInt64(out var iVal)) bits.Add($"{iVal:N0} in");
                    if (tokEl.TryGetProperty("output", out var oEl) && oEl.TryGetInt64(out var oVal)) bits.Add($"{oVal:N0} out");
                    if (tokEl.TryGetProperty("costUsd", out var cEl) && cEl.TryGetDouble(out var cVal)) bits.Add($"${cVal:F4}");
                    if (bits.Count > 0) runKv.Add(new[] { "Ideation tokens", string.Join(" / ", bits) });
                }
                if (splitWriter.Trim().Length > 0)
                {
                    var swLbl = StrProp("splitWriterLabel");
                    runKv.Add(new[] { "Comic split writer", swLbl.Length > 0 ? $"{swLbl} ({splitWriter})" : splitWriter });
                }
                if (traceRoot.HasValue
                    && traceRoot.Value.TryGetProperty("splitPlan", out var spEl)
                    && spEl.ValueKind == JsonValueKind.Object)
                {
                    var cnt = spEl.TryGetProperty("imageCount", out var icEl) && icEl.TryGetInt32(out var ic) ? ic : 0;
                    var spShape = spEl.TryGetProperty("suggestedShape", out var ssEl) && ssEl.ValueKind == JsonValueKind.String
                        ? (ssEl.GetString() ?? "").Trim() : "";
                    var spReason = spEl.TryGetProperty("reason", out var srEl) && srEl.ValueKind == JsonValueKind.String
                        ? (srEl.GetString() ?? "").Trim() : "";
                    var desc = $"{cnt} pages" + (spShape.Length > 0 ? $" · shape {spShape}" : "") + (spReason.Length > 0 ? $" — {spReason}" : "");
                    runKv.Add(new[] { "Split plan", desc });
                }
                var convId = StrProp("ideationConversationId");
                if (convId.Length > 0) runKv.Add(new[] { "Session", convId });
                var renderErr = StrProp("renderError");
                if (renderErr.Length > 0) runKv.Add(new[] { "Render error", renderErr });
                if (runKv.Count > 0)
                {
                    sections.Add(new
                    {
                        title = "Run & Parameters",
                        badge = string.Join(" · ", new[] { authorLbl.Length > 0 ? authorLbl : authorModel, shape }.Where(x => x.Length > 0)),
                        blocks = new object[] { new { type = "kv", items = runKv } },
                    });
                }

                // Section 2: Prompt & Style
                var promptBlocks = new List<object>();
                var styleNote = StrProp("styleNote");
                if (styleNote.Length > 0) promptBlocks.Add(new { type = "text", label = "Style Note", text = styleNote });
                var splitInst = StrProp("splitInstruction");
                if (splitInst.Length > 0) promptBlocks.Add(new { type = "text", label = "Comic Split Instruction", text = splitInst });
                if (sourcePrompt.Trim().Length > 0) promptBlocks.Add(new { type = "code", label = "Source Prompt", text = sourcePrompt.Trim() });
                var expPrompt = StrProp("explainerPrompt");
                if (expPrompt.Length > 0) promptBlocks.Add(new { type = "code", label = "Descriptor / Explainer Edit", text = expPrompt });
                if (promptBlocks.Count > 0)
                {
                    sections.Add(new
                    {
                        title = "Prompt & Style",
                        badge = expPrompt.Length > 0 ? "single + descriptor" : kind,
                        blocks = promptBlocks,
                    });
                }

                // Section 3: Sampled Context (flattened cleanly from historical contextSummary)
                if (traceRoot.HasValue
                    && traceRoot.Value.TryGetProperty("contextSummary", out var ctxEl)
                    && ctxEl.ValueKind == JsonValueKind.Object)
                {
                    var ctxItems = new List<object>();
                    var ctxBlocks = new List<object>();
                    if (ctxEl.TryGetProperty("gmailQuery", out var gqEl) && gqEl.ValueKind == JsonValueKind.String)
                    {
                        var gq = (gqEl.GetString() ?? "").Trim();
                        if (gq.Length > 0) ctxBlocks.Add(new { type = "text", label = "Live Gmail Query", text = gq });
                    }
                    var groupLabels = new (string Key, string Prefix)[]
                    {
                        ("phoneIdeas", "phone idea"),
                        ("creationReplies", "reply"),
                        ("miicRecentSamples", "recent prompt"),
                        ("miicArchiveSamples", "older prompt"),
                        ("miicFavorites", "favorite prompt"),
                        ("miicExchanges", "prompt rewrite"),
                        ("miicGoalLoops", "goal loop"),
                        ("ownTweets", "my tweet"),
                        ("xBookmarks", "tweet bookmark"),
                        ("xLikes", "tweet like"),
                        ("chats", "AI chat"),
                        ("chatgptChats", "ChatGPT"),
                        ("grokChats", "Grok"),
                        ("notes", "note"),
                        ("recordings", "recording"),
                        ("youtube", "YouTube"),
                        ("emails", "email"),
                        ("rephoto", "rephoto"),
                        ("placesTravel", "places"),
                        ("strava", "Strava"),
                        ("mattersEvents", "writing / event"),
                        ("manifoldMarkets", "Manifold"),
                        ("gitCommits", "git commit"),
                    };
                    foreach (var (gKey, prefix) in groupLabels)
                    {
                        if (!ctxEl.TryGetProperty(gKey, out var arr) || arr.ValueKind != JsonValueKind.Array) continue;
                        foreach (var item in arr.EnumerateArray())
                        {
                            var txt = item.ValueKind == JsonValueKind.String ? (item.GetString() ?? "").Trim() : item.GetRawText();
                            if (txt.Length > 0)
                                ctxItems.Add(new { label = $"[{prefix}] {txt}", url = "", imageUrl = "" });
                        }
                    }
                    if (ctxItems.Count > 0)
                        ctxBlocks.Add(new { type = "items", items = ctxItems });
                    if (ctxBlocks.Count > 0)
                    {
                        sections.Add(new
                        {
                            title = "Sampled Context & Inputs",
                            badge = $"{ctxItems.Count} items",
                            blocks = ctxBlocks,
                        });
                    }
                }

                // Section 4: Model Reasoning
                var reasonBlocks = new List<object>();
                var planNotes = StrProp("planningNotes");
                if (planNotes.Length > 0)
                    reasonBlocks.Add(new { type = "text", label = "Planning Notes", text = planNotes });
                if (traceRoot.HasValue
                    && traceRoot.Value.TryGetProperty("ideationSteps", out var stepsEl)
                    && stepsEl.ValueKind == JsonValueKind.Array)
                {
                    var idx = 0;
                    foreach (var step in stepsEl.EnumerateArray())
                    {
                        idx++;
                        if (step.ValueKind != JsonValueKind.Object) continue;
                        var lines = new List<string>();
                        if (step.TryGetProperty("toolCalls", out var tcEl) && tcEl.ValueKind == JsonValueKind.Array)
                        {
                            foreach (var tc in tcEl.EnumerateArray())
                            {
                                if (tc.ValueKind != JsonValueKind.Object) continue;
                                var tName = tc.TryGetProperty("name", out var nEl) ? (nEl.GetString() ?? "") : "";
                                var tSum = tc.TryGetProperty("summary", out var sEl) ? (sEl.GetString() ?? "") : "";
                                if (tName.Length > 0 || tSum.Length > 0)
                                    lines.Add($"[tool] {tName}: {tSum}".Trim());
                            }
                        }
                        if (step.TryGetProperty("thinking", out var thEl) && thEl.ValueKind == JsonValueKind.String)
                        {
                            var th = (thEl.GetString() ?? "").Trim();
                            if (th.Length > 0) lines.Add(th);
                        }
                        if (lines.Count > 0)
                            reasonBlocks.Add(new { type = "code", label = $"Step {idx}", text = string.Join("\n\n", lines) });
                    }
                }
                if (reasonBlocks.Count > 0)
                {
                    sections.Add(new
                    {
                        title = "Model Reasoning",
                        badge = $"{reasonBlocks.Count} block{(reasonBlocks.Count == 1 ? "" : "s")}",
                        blocks = reasonBlocks,
                    });
                }

                return JsonSerializer.Serialize(new
                {
                    teaser,
                    sources,
                    renderJobs,
                    sections,
                });
            }
            finally
            {
                traceDoc?.Dispose();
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

        private static string ValidateRequiredText(string? raw, string field)
        {
            var trimmed = (raw ?? "").Trim();
            if (trimmed.Length == 0)
                throw new InvalidDataException($"{field} must be non-empty.");
            return trimmed;
        }

        private static string ValidateOptionalText(string? raw)
            => (raw ?? "").Trim();

        private static List<string> ValidateStringList(IReadOnlyList<string>? items, string field, bool requiredNonEmpty)
        {
            var clean = new List<string>();
            if (items != null)
            {
                foreach (var item in items)
                {
                    var s = (item ?? "").Trim();
                    if (s.Length == 0) continue;
                    clean.Add(s);
                }
            }
            if (requiredNonEmpty && clean.Count == 0)
                throw new InvalidDataException($"{field} must contain at least one non-empty item.");
            return clean;
        }

        private static List<StudioPageInput> ValidatePages(IReadOnlyList<StudioPageInput>? pages, bool allowEmpty)
        {
            if (pages == null || pages.Count == 0)
            {
                if (allowEmpty) return new List<StudioPageInput>();
                throw new InvalidDataException("pages must contain at least one page.");
            }
            var clean = new List<StudioPageInput>(pages.Count);
            foreach (var page in pages)
            {
                if (page.PageNum < 1)
                    throw new InvalidDataException("Each page's pageNum must be >= 1.");
                var url = ValidateRequiredText(page.ImageUrl, "page.imageUrl");
                if (!url.StartsWith("https://", StringComparison.OrdinalIgnoreCase)
                    && !url.StartsWith("/api/jobs/", StringComparison.Ordinal)
                    && !url.StartsWith("api/jobs/", StringComparison.Ordinal))
                {
                    throw new InvalidDataException("page.imageUrl must start with https:// or /api/jobs/.");
                }
                clean.Add(new StudioPageInput(
                    PageNum: page.PageNum,
                    Title: ValidateOptionalText(page.Title),
                    ImageUrl: url,
                    Prompt: ValidateOptionalText(page.Prompt),
                    Width: page.Width is > 0 ? page.Width : null,
                    Height: page.Height is > 0 ? page.Height : null,
                    Generator: ValidateOptionalText(page.Generator)));
            }
            return clean;
        }

        private static string ValidateDetailsJson(JsonElement? details)
        {
            if (!details.HasValue
                || details.Value.ValueKind == JsonValueKind.Null
                || details.Value.ValueKind == JsonValueKind.Undefined)
            {
                return "";
            }
            if (details.Value.ValueKind != JsonValueKind.Object)
                throw new InvalidDataException("details must be a JSON object.");
            return details.Value.GetRawText();
        }

        private static JsonElement? ParseDetails(string? raw)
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
            var title = ValidateRequiredText(input.Title, "title");
            var kind = (input.Kind ?? "").Trim().ToLowerInvariant();
            if (!AllowedKinds.Contains(kind))
                throw new InvalidDataException("kind must be 'single' or 'comic'.");
            var status = string.IsNullOrWhiteSpace(input.Status) ? "published" : input.Status.Trim().ToLowerInvariant();
            if (!AllowedStatuses.Contains(status))
                throw new InvalidDataException("status must be 'published', 'rejected', or 'failed'.");
            var errorMessage = ValidateOptionalText(input.ErrorMessage);
            var styleLabel = ValidateRequiredText(input.StyleLabel, "styleLabel");
            var authorModel = ValidateRequiredText(input.AuthorModel, "authorModel");
            var imageModels = ValidateStringList(input.ImageModels, "imageModels", requiredNonEmpty: true);
            var splitWriter = ValidateOptionalText(input.SplitWriterModel);
            var studioNote = ValidateOptionalText(input.StudioNote);
            var sourcePrompt = ValidateOptionalText(input.SourcePrompt);
            var pages = ValidatePages(input.Pages, allowEmpty: status != "published");
            if (!double.IsFinite(input.EstimatedCostUsd) || input.EstimatedCostUsd < 0)
                throw new InvalidDataException("estimatedCostUsd must be a finite number >= 0.");
            var localJobIds = ValidateStringList(input.LocalJobIds, "localJobIds", requiredNonEmpty: false);
            var detailsJson = ValidateDetailsJson(input.Details);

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
                        id, created_at_utc, title, kind, style_label,
                        author_model, image_models_json, split_writer_model, studio_note,
                        source_prompt, pages_json, estimated_cost_usd,
                        local_job_ids_json, details_json, status, error_message
                    ) VALUES (
                        @id, @created, @title, @kind, @style,
                        @author, @imageModels, @splitWriter, @note,
                        @sourcePrompt, @pages, @cost, @localJobs, @details,
                        @status, @errorMessage
                    )
                    ON CONFLICT(id) DO UPDATE SET
                        created_at_utc = excluded.created_at_utc,
                        title = excluded.title,
                        kind = excluded.kind,
                        style_label = excluded.style_label,
                        author_model = excluded.author_model,
                        image_models_json = excluded.image_models_json,
                        split_writer_model = excluded.split_writer_model,
                        studio_note = excluded.studio_note,
                        source_prompt = excluded.source_prompt,
                        pages_json = excluded.pages_json,
                        estimated_cost_usd = excluded.estimated_cost_usd,
                        local_job_ids_json = excluded.local_job_ids_json,
                        details_json = excluded.details_json,
                        status = excluded.status,
                        error_message = excluded.error_message;
                    """;
                cmd.Parameters.AddWithValue("@id", id);
                cmd.Parameters.AddWithValue("@created", createdAt);
                cmd.Parameters.AddWithValue("@title", title);
                cmd.Parameters.AddWithValue("@kind", kind);
                cmd.Parameters.AddWithValue("@style", styleLabel);
                cmd.Parameters.AddWithValue("@author", authorModel);
                cmd.Parameters.AddWithValue("@imageModels", JsonSerializer.Serialize(imageModels));
                cmd.Parameters.AddWithValue("@splitWriter", splitWriter);
                cmd.Parameters.AddWithValue("@note", studioNote);
                cmd.Parameters.AddWithValue("@sourcePrompt", sourcePrompt);
                cmd.Parameters.AddWithValue("@pages", JsonSerializer.Serialize(pages));
                cmd.Parameters.AddWithValue("@cost", input.EstimatedCostUsd);
                cmd.Parameters.AddWithValue("@localJobs", JsonSerializer.Serialize(localJobIds));
                cmd.Parameters.AddWithValue("@details", detailsJson);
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

        public StudioCreationsPage ListCreations(string filter = "all", int limit = 30, string? beforeCreatedUtc = null)
        {
            var cleanFilter = (filter ?? "all").Trim().ToLowerInvariant();
            if (!AllowedFilters.Contains(cleanFilter))
                throw new InvalidDataException($"Unknown filter '{filter}'. Expected unread, all, or loved.");
            if (limit < 1)
                throw new InvalidDataException("limit must be >= 1.");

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
                    id, created_at_utc, title, kind, style_label,
                    author_model, image_models_json, split_writer_model, studio_note,
                    source_prompt, pages_json, estimated_cost_usd,
                    local_job_ids_json, seen_at_utc, rating, rating_updated_at_utc,
                    details_json, status, error_message
                FROM studio_creations
                {whereSql}
                ORDER BY created_at_utc DESC, id DESC
                LIMIT @limit;
                """;
            cmd.Parameters.AddWithValue("@limit", limit);

            var rawRows = new List<(string Id, string CreatedAt, string Title, string Kind, string Style, string Author, string ImageModelsJson, string SplitWriter, string Note, string SourcePrompt, string PagesJson, double Cost, string LocalJobsJson, string? SeenAt, string Rating, string? RatingAt, string DetailsJson, string Status, string ErrorMessage)>();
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
                        reader.GetDouble(11),
                        reader.GetString(12),
                        reader.IsDBNull(13) ? null : reader.GetString(13),
                        reader.GetString(14),
                        reader.IsDBNull(15) ? null : reader.GetString(15),
                        reader.GetString(16),
                        reader.GetString(17),
                        reader.GetString(18)));
                }
            }

            var repliesByCreation = FetchRepliesByCreation(conn, rawRows.Select(r => r.Id).ToList());
            var creations = rawRows.Select(r => new StudioCreation(
                Id: r.Id,
                CreatedAtUtc: r.CreatedAt,
                Title: r.Title,
                Kind: r.Kind,
                StyleLabel: r.Style,
                AuthorModel: r.Author,
                ImageModels: JsonSerializer.Deserialize<List<string>>(r.ImageModelsJson, ReadJsonOptions) ?? new List<string>(),
                SplitWriterModel: r.SplitWriter,
                StudioNote: r.Note,
                SourcePrompt: r.SourcePrompt,
                Pages: JsonSerializer.Deserialize<List<StudioPageInput>>(r.PagesJson, ReadJsonOptions) ?? new List<StudioPageInput>(),
                EstimatedCostUsd: r.Cost,
                LocalJobIds: JsonSerializer.Deserialize<List<string>>(r.LocalJobsJson, ReadJsonOptions) ?? new List<string>(),
                SeenAtUtc: r.SeenAt,
                Rating: r.Rating,
                RatingUpdatedAtUtc: r.RatingAt,
                Replies: repliesByCreation.TryGetValue(r.Id, out var list) ? list : Array.Empty<StudioCreationReply>(),
                Details: ParseDetails(r.DetailsJson),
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
                    id, created_at_utc, title, kind, style_label,
                    author_model, image_models_json, split_writer_model, studio_note,
                    source_prompt, pages_json, estimated_cost_usd,
                    local_job_ids_json, seen_at_utc, rating, rating_updated_at_utc,
                    details_json, status, error_message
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
            var style = reader.GetString(4);
            var author = reader.GetString(5);
            var imageModelsJson = reader.GetString(6);
            var splitWriter = reader.GetString(7);
            var note = reader.GetString(8);
            var sourcePrompt = reader.GetString(9);
            var pagesJson = reader.GetString(10);
            var cost = reader.GetDouble(11);
            var localJobsJson = reader.GetString(12);
            var seenAt = reader.IsDBNull(13) ? null : reader.GetString(13);
            var rating = reader.GetString(14);
            var ratingAt = reader.IsDBNull(15) ? null : reader.GetString(15);
            var detailsJson = reader.GetString(16);
            var status = reader.GetString(17);
            var errorMessage = reader.GetString(18);
            reader.Close();

            var repliesByCreation = FetchRepliesByCreation(conn, new[] { rowId });
            return new StudioCreation(
                Id: rowId,
                CreatedAtUtc: createdAt,
                Title: title,
                Kind: kind,
                StyleLabel: style,
                AuthorModel: author,
                ImageModels: JsonSerializer.Deserialize<List<string>>(imageModelsJson, ReadJsonOptions) ?? new List<string>(),
                SplitWriterModel: splitWriter,
                StudioNote: note,
                SourcePrompt: sourcePrompt,
                Pages: JsonSerializer.Deserialize<List<StudioPageInput>>(pagesJson, ReadJsonOptions) ?? new List<StudioPageInput>(),
                EstimatedCostUsd: cost,
                LocalJobIds: JsonSerializer.Deserialize<List<string>>(localJobsJson, ReadJsonOptions) ?? new List<string>(),
                SeenAtUtc: seenAt,
                Rating: rating,
                RatingUpdatedAtUtc: ratingAt,
                Replies: repliesByCreation.TryGetValue(rowId, out var list) ? list : Array.Empty<StudioCreationReply>(),
                Details: ParseDetails(detailsJson),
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
            var cleanBody = ValidateRequiredText(body, "body");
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
            var cleanBody = ValidateRequiredText(body, "body");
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
            if (limit < 1)
                throw new InvalidDataException("limit must be >= 1.");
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
            if (limit < 1)
                throw new InvalidDataException("limit must be >= 1.");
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
                    SELECT id, title, kind, style_label, rating, rating_updated_at_utc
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
                        reader.IsDBNull(5) ? null : reader.GetString(5)));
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

            var cleanIdeaIds = (ideaIds ?? Array.Empty<long>()).Where(id => id > 0).Distinct().ToList();
            var cleanReplyIds = (replyIds ?? Array.Empty<long>()).Where(id => id > 0).Distinct().ToList();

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
            var cleanJobId = ValidateRequiredText(jobId, "jobId");
            if (!double.IsFinite(addedCostUsd) || addedCostUsd < 0)
                throw new InvalidDataException("addedCostUsd must be a finite number >= 0.");

            lock (_writeGate)
            {
                using var conn = OpenConnection();
                VerifySchemaVersion(conn);
                using var tx = conn.BeginTransaction();

                string imageModelsJson;
                string pagesJson;
                string localJobsJson;
                string detailsJson;
                double existingCost;
                using (var readCmd = conn.CreateCommand())
                {
                    readCmd.Transaction = tx;
                    readCmd.CommandText =
                        """
                        SELECT image_models_json, pages_json, local_job_ids_json,
                               estimated_cost_usd, details_json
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
                    detailsJson = r.GetString(4);
                }

                var pages = JsonSerializer.Deserialize<List<StudioPageInput>>(pagesJson, ReadJsonOptions) ?? new List<StudioPageInput>();
                var nextPageNum = pages.Count + 1;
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

                var updatedDetailsJson = AppendRenderJobToDetails(detailsJson, renderJobMeta, nextPageNum);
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
                            details_json = @details,
                            status = 'published',
                            error_message = ''
                        WHERE id = @id;
                        """;
                    upd.Parameters.AddWithValue("@pages", JsonSerializer.Serialize(pages));
                    upd.Parameters.AddWithValue("@imageModels", JsonSerializer.Serialize(imageModels));
                    upd.Parameters.AddWithValue("@localJobs", JsonSerializer.Serialize(localJobs));
                    upd.Parameters.AddWithValue("@cost", nextCost);
                    upd.Parameters.AddWithValue("@details", updatedDetailsJson);
                    upd.Parameters.AddWithValue("@id", cleanId);
                    upd.ExecuteNonQuery();
                }

                tx.Commit();
            }

            return GetCreation(cleanId);
        }

        private static string AppendRenderJobToDetails(string existingJson, object? renderJobMeta, int pageNum)
        {
            if (renderJobMeta == null) return existingJson;
            Dictionary<string, object?> detailsObj;
            if (string.IsNullOrWhiteSpace(existingJson))
            {
                detailsObj = new Dictionary<string, object?>(StringComparer.Ordinal);
            }
            else
            {
                using var doc = JsonDocument.Parse(existingJson);
                if (doc.RootElement.ValueKind != JsonValueKind.Object)
                    throw new InvalidDataException("Stored details_json is not a JSON object.");
                detailsObj = new Dictionary<string, object?>(StringComparer.Ordinal);
                foreach (var prop in doc.RootElement.EnumerateObject())
                {
                    detailsObj[prop.Name] = prop.Value.Clone();
                }
            }

            var renderJobs = new List<JsonElement>();
            if (detailsObj.TryGetValue("renderJobs", out var existingJobsObj)
                && existingJobsObj is JsonElement existingJobsEl
                && existingJobsEl.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in existingJobsEl.EnumerateArray())
                    renderJobs.Add(item.Clone());
            }

            var metaDict = new Dictionary<string, object?>(StringComparer.Ordinal);
            using (var metaDoc = JsonDocument.Parse(JsonSerializer.Serialize(renderJobMeta)))
            {
                foreach (var prop in metaDoc.RootElement.EnumerateObject())
                    metaDict[prop.Name] = prop.Value.Clone();
            }
            metaDict["pageNum"] = pageNum;
            renderJobs.Add(JsonSerializer.SerializeToElement(metaDict));
            detailsObj["renderJobs"] = renderJobs;

            return JsonSerializer.Serialize(detailsObj);
        }
    }
}
