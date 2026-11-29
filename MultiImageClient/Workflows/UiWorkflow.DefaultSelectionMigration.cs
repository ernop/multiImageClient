#nullable enable
using System;
using System.Collections.Generic;
using System.Linq;

namespace MultiImageClient
{
    // Owner decision 2026-10-10: Ideogram 4.5 joins every saved default selection
    // list once, and a later removal stays removed. Each instance migrates its own
    // account rows. Only the writer of an environment list migrates that list.
    // See docs/ideogram-45-support.md.
    //
    // Owner decision 2026-11-28: GPT Image 2.6 (sunburst + flare) and Ideogram 4.6
    // supersede GPT Image 2 / 2.5 and Ideogram 4.0 / 4.5 as defaults and SOTA
    // everywhere for everyone. Each instance runs this migration once so later
    // user changes stick. See docs/model-catalog-2026-11.md.
    public partial class UiWorkflow
    {
        public const string Ideogram45AccountDefaultsMigration = "2026-10-10-ideogram-v45-account-defaults";
        public const string Ideogram45EnvironmentDefaultsMigration = "2026-10-10-ideogram-v45-environment-defaults";
        public const string Gpt26AndIdeogram46AccountDefaultsMigration = "2026-11-28-gpt26-ideogram46-account-defaults";
        public const string Gpt26AndIdeogram46EnvironmentDefaultsMigration = "2026-11-28-gpt26-ideogram46-environment-defaults";

        public static readonly IReadOnlyList<UiCommunityStore.DefaultSelectionUpgradeGroup> Gpt26AndIdeogram46UpgradeGroups =
        [
            new(
                [UiJobRunner.KeyGpt2, UiJobRunner.KeyGpt25Sunburst, UiJobRunner.KeyGpt25Flare],
                [UiJobRunner.KeyGpt26Sunburst, UiJobRunner.KeyGpt26Flare]),
            new(
                [UiJobRunner.KeyIdeogram, UiJobRunner.KeyIdeogramV45],
                [UiJobRunner.KeyIdeogramV46]),
        ];

        public static int AddIdeogram45ToAccountDefaultsOnce(UiCommunityStore community) =>
            community.AddDefaultSelectedKeyOnce(
                Ideogram45AccountDefaultsMigration,
                UiJobRunner.KeyIdeogramV45,
                DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());

        public static int UpgradeGpt26AndIdeogram46AccountDefaultsOnce(UiCommunityStore community) =>
            community.UpgradeDefaultSelectedKeysOnce(
                Gpt26AndIdeogram46AccountDefaultsMigration,
                Gpt26AndIdeogram46UpgradeGroups,
                DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());

        // In registry mode the controller writes the registry. The login-link list
        // there has no editor, and older servers refuse to start when it holds an
        // unknown key, so it stays unchanged.
        public static int AddIdeogram45ToEnvironmentDefaultsOnce(
            Settings settings, UiCommunityStore community, UiEnvironmentRegistry? environments, UiLoginLinks? loginLinks)
        {
            if (environments != null ? !settings.UiEnvironmentController : loginLinks == null) return 0;
            if (community.MigrationApplied(Ideogram45EnvironmentDefaultsMigration)) return 0;
            var key = UiJobRunner.KeyIdeogramV45;
            var changed = 0;
            if (environments != null)
            {
                foreach (var environment in environments.Read().Environments)
                {
                    if (environment.DefaultGenerators == null
                        || environment.DefaultGenerators.Contains(key, StringComparer.Ordinal)) continue;
                    environment.DefaultGenerators.Add(key);
                    environments.Save(environment);
                    changed++;
                }
            }
            else
            {
                var defaults = loginLinks!.Defaults();
                if (defaults != null && !defaults.Contains(key, StringComparer.Ordinal))
                {
                    loginLinks.SetDefaults([.. defaults, key]);
                    changed++;
                }
            }
            community.RecordMigration(Ideogram45EnvironmentDefaultsMigration, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            return changed;
        }

        public static int UpgradeGpt26AndIdeogram46EnvironmentDefaultsOnce(
            Settings settings, UiCommunityStore community, UiEnvironmentRegistry? environments, UiLoginLinks? loginLinks)
        {
            if (environments != null ? !settings.UiEnvironmentController : loginLinks == null) return 0;
            if (community.MigrationApplied(Gpt26AndIdeogram46EnvironmentDefaultsMigration)) return 0;
            var changed = 0;
            if (environments != null)
            {
                foreach (var environment in environments.Read().Environments)
                {
                    if (environment.DefaultGenerators == null) continue;
                    var upgraded = UiCommunityStore.UpgradeDefaultSelectedList(
                        environment.DefaultGenerators,
                        Array.Empty<string>(),
                        Gpt26AndIdeogram46UpgradeGroups);
                    if (upgraded.SequenceEqual(environment.DefaultGenerators, StringComparer.Ordinal)) continue;
                    environment.DefaultGenerators = upgraded;
                    environments.Save(environment);
                    changed++;
                }
            }
            else
            {
                var defaults = loginLinks!.Defaults();
                if (defaults != null)
                {
                    var upgraded = UiCommunityStore.UpgradeDefaultSelectedList(
                        defaults,
                        Array.Empty<string>(),
                        Gpt26AndIdeogram46UpgradeGroups);
                    if (!upgraded.SequenceEqual(defaults, StringComparer.Ordinal))
                    {
                        loginLinks.SetDefaults(upgraded);
                        changed++;
                    }
                }
            }
            community.RecordMigration(Gpt26AndIdeogram46EnvironmentDefaultsMigration, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            return changed;
        }
    }
}
