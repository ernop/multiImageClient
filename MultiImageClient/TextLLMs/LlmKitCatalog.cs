#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text.Json;

namespace MultiImageClient
{
    public sealed record LlmKitModel(
        string Id,
        string Label,
        string Provider,
        string MiicKey,
        decimal? InputUsdPerMTok,
        decimal? OutputUsdPerMTok,
        IReadOnlyList<string> Roles);

    /// Reads the synced canonical llm-kit/llm_kit/models.json embedded resource.
    public static class LlmKitCatalog
    {
        private const string ResourceSuffix = ".llm-kit-models.json";

        private static readonly Lazy<(IReadOnlyDictionary<string, string> Defaults, IReadOnlyList<LlmKitModel> Models)> Loaded =
            new(Load);

        public static IReadOnlyDictionary<string, string> Defaults => Loaded.Value.Defaults;
        public static IReadOnlyList<LlmKitModel> Models => Loaded.Value.Models;

        public static string DefaultModel(string key)
            => Defaults.TryGetValue(key, out var value)
                ? value
                : throw new KeyNotFoundException($"Missing default '{key}' in embedded llm-kit-models.json.");

        public static IReadOnlyList<LlmKitModel> ModelsForRole(string role)
            => Models.Where(m => m.Roles.Contains(role, StringComparer.Ordinal)).ToList();

        private static (IReadOnlyDictionary<string, string>, IReadOnlyList<LlmKitModel>) Load()
        {
            var asm = typeof(LlmKitCatalog).Assembly;
            var name = asm.GetManifestResourceNames()
                .FirstOrDefault(n => n.EndsWith(ResourceSuffix, StringComparison.Ordinal))
                ?? throw new InvalidOperationException("Embedded resource llm-kit-models.json not found.");

            using var stream = asm.GetManifestResourceStream(name)
                ?? throw new InvalidOperationException($"Could not open embedded resource '{name}'.");
            using var doc = JsonDocument.Parse(stream);
            var root = doc.RootElement;

            var defaults = new Dictionary<string, string>(StringComparer.Ordinal);
            if (root.TryGetProperty("defaults", out var defsEl) && defsEl.ValueKind == JsonValueKind.Object)
            {
                foreach (var prop in defsEl.EnumerateObject())
                {
                    if (prop.Value.GetString() is string v)
                    {
                        defaults[prop.Name] = v;
                    }
                }
            }

            var models = new List<LlmKitModel>();
            foreach (var el in root.GetProperty("models").EnumerateArray())
            {
                decimal? inUsd = null;
                decimal? outUsd = null;
                if (el.TryGetProperty("pricing", out var prEl) && prEl.ValueKind == JsonValueKind.Object)
                {
                    inUsd = decimal.Parse(prEl.GetProperty("input_per_m").GetString()!, System.Globalization.CultureInfo.InvariantCulture);
                    outUsd = decimal.Parse(prEl.GetProperty("output_per_m").GetString()!, System.Globalization.CultureInfo.InvariantCulture);
                }

                var roles = el.TryGetProperty("roles", out var rolesEl) && rolesEl.ValueKind == JsonValueKind.Array
                    ? rolesEl.EnumerateArray().Select(r => r.GetString() ?? "").Where(r => r.Length > 0).ToList()
                    : new List<string>();

                models.Add(new LlmKitModel(
                    Id: el.GetProperty("id").GetString()!,
                    Label: el.GetProperty("label").GetString()!,
                    Provider: el.GetProperty("provider").GetString()!,
                    MiicKey: el.TryGetProperty("miic_key", out var mk) ? (mk.GetString() ?? "") : "",
                    InputUsdPerMTok: inUsd,
                    OutputUsdPerMTok: outUsd,
                    Roles: roles));
            }

            return (defaults, models);
        }
    }
}
