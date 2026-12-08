#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Microsoft.Data.Sqlite;
using Xunit;

namespace MultiImageClient
{
    public sealed class DefaultSelectionMigrationTests : IDisposable
    {
        private const string Key = UiJobRunner.KeyIdeogramV45;
        private readonly string _root = Directory.CreateTempSubdirectory("mic-default-migration-").FullName;

        public void Dispose()
        {
            try { Directory.Delete(_root, true); } catch (IOException) { }
        }

        private Settings Settings(bool controller = false) => new()
        {
            ImageDownloadBaseFolder = _root,
            UiCommunityDbPath = Path.Combine(_root, "community.sqlite3"),
            UiEnvironmentController = controller,
        };

        private static UiGeneratorPreferencesRecord Preferences(
            string login, List<string> selected, List<string>? hidden = null) => new()
        {
            Login = login,
            DefaultView = "only-sota",
            ShowImageSection = true,
            ShowDescribeSection = false,
            HiddenGeneratorKeys = hidden ?? new List<string>(),
            DefaultSelectedKeys = selected,
            Presets = new List<UiGeneratorPresetRecord> { new() { Id = "p1", Name = "Mine", GeneratorKeys = new List<string> { "gpt2" } } },
            EndpointConfigurations = new List<UiGeneratorEndpointConfigurationRecord> { new() { Key = "gpt2", Notes = "Private" } },
            UpdatedAtUnixMs = 1234,
        };

        private UiEnvironmentRegistry Registry()
        {
            var path = Path.Combine(_root, "registry.json");
            File.WriteAllText(path, """
                {"version":1,"environments":[
                  {"id":"original","slug":"private-path","name":"Original","original":true,"members":["alice"],"defaultGenerators":["gpt2","ideogram"]},
                  {"id":"vibecoders-ai-generation","slug":"vibecoders-ai-generation","name":"Vibecoders","members":["bob"],"defaultGenerators":["gpt25-sunburst"]},
                  {"id":"third","slug":"third","name":"Third","members":[]}]}
                """);
            return new UiEnvironmentRegistry(path);
        }

        private UiLoginLinks LoginLinks(string defaults)
        {
            var path = Path.Combine(_root, "links.json");
            File.WriteAllText(path, "{\"version\":1,\"accounts\":[],\"defaultGenerators\":" + defaults + "}");
            return new UiLoginLinks(path);
        }

        [Fact]
        public void AccountListsGainTheKeyOnceAndKeepLaterRemovals()
        {
            var store = new UiCommunityStore(Settings());
            store.SaveGeneratorPreferences(Preferences("alice", new List<string> { "gpt2" }));
            store.SaveGeneratorPreferences(Preferences("bob", new List<string> { "gpt2" }, new List<string> { Key }));
            store.SaveGeneratorPreferences(Preferences("carol", new List<string> { Key, "ideogram" }));
            store.SaveGeneratorPreferences(Preferences("dave", new List<string>()));

            Assert.Equal(2, UiWorkflow.AddIdeogram45ToAccountDefaultsOnce(store));

            var alice = store.GetGeneratorPreferences("alice")!;
            Assert.Equal(new[] { "gpt2", Key }, alice.DefaultSelectedKeys);
            Assert.Equal("only-sota", alice.DefaultView);
            Assert.False(alice.ShowDescribeSection);
            Assert.Equal("Mine", Assert.Single(alice.Presets).Name);
            Assert.Equal("Private", Assert.Single(alice.EndpointConfigurations).Notes);
            Assert.Equal(1234, alice.UpdatedAtUnixMs);
            Assert.Equal(new[] { "gpt2" }, store.GetGeneratorPreferences("bob")!.DefaultSelectedKeys);
            Assert.Equal(new[] { Key, "ideogram" }, store.GetGeneratorPreferences("carol")!.DefaultSelectedKeys);
            Assert.Equal(new[] { Key }, store.GetGeneratorPreferences("dave")!.DefaultSelectedKeys);
            Assert.True(store.MigrationApplied(UiWorkflow.Ideogram45AccountDefaultsMigration));

            store.SaveGeneratorPreferences(Preferences("alice", new List<string> { "gpt2" }));
            var restarted = new UiCommunityStore(Settings());
            Assert.Equal(0, UiWorkflow.AddIdeogram45ToAccountDefaultsOnce(restarted));
            Assert.Equal(new[] { "gpt2" }, restarted.GetGeneratorPreferences("alice")!.DefaultSelectedKeys);
        }

        [Fact]
        public void MalformedAccountRowsFailWithoutChangingOrRecordingAnything()
        {
            var settings = Settings();
            var store = new UiCommunityStore(settings);
            store.SaveGeneratorPreferences(Preferences("alice", new List<string> { "gpt2" }));
            using (var connection = new SqliteConnection("Data Source=" + settings.UiCommunityDbPath))
            {
                connection.Open();
                using var command = connection.CreateCommand();
                command.CommandText = """
                    INSERT INTO ui_generator_preferences(login, show_image_section, show_describe_section,
                        hidden_generator_keys_json, default_selected_keys_json, presets_json, updated_at_unix_ms)
                    VALUES('broken', 1, 1, '[]', '{not json', '[]', 1);
                    """;
                command.ExecuteNonQuery();
            }

            var error = Assert.Throws<InvalidDataException>(() => UiWorkflow.AddIdeogram45ToAccountDefaultsOnce(store));
            Assert.Contains("'broken'", error.Message);
            Assert.Equal(new[] { "gpt2" }, store.GetGeneratorPreferences("alice")!.DefaultSelectedKeys);
            Assert.False(store.MigrationApplied(UiWorkflow.Ideogram45AccountDefaultsMigration));
        }

        [Fact]
        public void ControllerAddsTheKeyOnceToEveryRegistryList()
        {
            var settings = Settings(controller: true);
            var store = new UiCommunityStore(settings);
            var registry = Registry();

            Assert.Equal(2, UiWorkflow.AddIdeogram45ToEnvironmentDefaultsOnce(settings, store, registry, LoginLinks("[\"gpt2\"]")));

            Assert.Equal(new[] { "gpt2", "ideogram", Key }, registry.Get("original").DefaultGenerators);
            var vibecoders = registry.Get("vibecoders-ai-generation");
            Assert.Equal(new[] { "gpt25-sunburst", Key }, vibecoders.DefaultGenerators);
            Assert.Equal(new[] { "bob" }, vibecoders.Members);
            Assert.Null(registry.Get("third").DefaultGenerators);
            Assert.Equal("private-path", registry.Get("original").Slug);
            Assert.Equal(new[] { "gpt2" }, new UiLoginLinks(Path.Combine(_root, "links.json")).Defaults());

            vibecoders.DefaultGenerators = new List<string> { "gpt25-sunburst" };
            registry.Save(vibecoders);
            Assert.Equal(0, UiWorkflow.AddIdeogram45ToEnvironmentDefaultsOnce(settings, store, registry, null));
            Assert.Equal(new[] { "gpt25-sunburst" }, registry.Get("vibecoders-ai-generation").DefaultGenerators);
        }

        [Fact]
        public void OnlyTheListWriterMigratesEnvironmentLists()
        {
            var settings = Settings();
            var store = new UiCommunityStore(settings);
            var registry = Registry();
            Assert.Equal(0, UiWorkflow.AddIdeogram45ToEnvironmentDefaultsOnce(settings, store, registry, LoginLinks("[\"gpt2\"]")));
            Assert.Equal(new[] { "gpt2", "ideogram" }, registry.Get("original").DefaultGenerators);
            Assert.Equal(new[] { "gpt2" }, new UiLoginLinks(Path.Combine(_root, "links.json")).Defaults());
            Assert.False(store.MigrationApplied(UiWorkflow.Ideogram45EnvironmentDefaultsMigration));

            Assert.Equal(0, UiWorkflow.AddIdeogram45ToEnvironmentDefaultsOnce(settings, store, null, null));
            Assert.False(store.MigrationApplied(UiWorkflow.Ideogram45EnvironmentDefaultsMigration));
        }

        [Fact]
        public void StandaloneLoginLinkInstancesMigrateTheirOwnListOnce()
        {
            var settings = Settings();
            var store = new UiCommunityStore(settings);
            var links = LoginLinks("[\"gpt2\"]");

            Assert.Equal(1, UiWorkflow.AddIdeogram45ToEnvironmentDefaultsOnce(settings, store, null, links));
            Assert.Equal(new[] { "gpt2", Key }, links.Defaults());

            links.SetDefaults(new List<string> { "gpt2" });
            Assert.Equal(0, UiWorkflow.AddIdeogram45ToEnvironmentDefaultsOnce(settings, store, null, links));
            Assert.Equal(new[] { "gpt2" }, links.Defaults());
        }

        [Fact]
        public void AnUnsetLoginLinkListStaysUnset()
        {
            var settings = Settings();
            var store = new UiCommunityStore(settings);
            var links = LoginLinks("null");
            Assert.Equal(0, UiWorkflow.AddIdeogram45ToEnvironmentDefaultsOnce(settings, store, null, links));
            Assert.Null(links.Defaults());
            Assert.True(store.MigrationApplied(UiWorkflow.Ideogram45EnvironmentDefaultsMigration));
        }

        [Fact]
        public void CatalogMarksGpt26AndIdeogram46AsDefaultAndSotaAndRetiresPriorFromSota()
        {
            var defaultKeys = UiTargetCatalog.UiConfigTargets
                .Where(t => t.DefaultSelected)
                .Select(t => t.Key)
                .ToHashSet(StringComparer.Ordinal);
            Assert.Contains(UiJobRunner.KeyGpt26Sunburst, defaultKeys);
            Assert.Contains(UiJobRunner.KeyGpt26Flare, defaultKeys);
            Assert.Contains(UiJobRunner.KeyIdeogramV46, defaultKeys);
            Assert.DoesNotContain(UiJobRunner.KeyGpt2, defaultKeys);
            Assert.DoesNotContain(UiJobRunner.KeyGpt25Sunburst, defaultKeys);
            Assert.DoesNotContain(UiJobRunner.KeyGpt25Flare, defaultKeys);
            Assert.DoesNotContain(UiJobRunner.KeyIdeogramV45, defaultKeys);
            Assert.DoesNotContain(UiJobRunner.KeyIdeogram, defaultKeys);

            var sota = UiTargetCatalog.StandardGroups.Single(g => g.Id == "only-sota").GeneratorKeys;
            Assert.Contains(UiJobRunner.KeyGpt26Sunburst, sota);
            Assert.Contains(UiJobRunner.KeyGpt26Flare, sota);
            Assert.Contains(UiJobRunner.KeyIdeogramV46, sota);
            Assert.DoesNotContain(UiJobRunner.KeyGpt2, sota);
            Assert.DoesNotContain(UiJobRunner.KeyGpt25Sunburst, sota);
            Assert.DoesNotContain(UiJobRunner.KeyGpt25Flare, sota);
            Assert.DoesNotContain(UiJobRunner.KeyIdeogramV45, sota);
            Assert.DoesNotContain(UiJobRunner.KeyIdeogram, sota);
        }

        [Fact]
        public void Gpt26AndIdeogram46AccountMigrationUpgradesOnceRespectsHiddenAndKeepsLaterRemovals()
        {
            var store = new UiCommunityStore(Settings());
            store.SaveGeneratorPreferences(Preferences(
                "austin",
                new List<string> { "gpt2", "grok-web", "ideogram", "bfl", "google", "ideogram-v45" }));
            store.SaveGeneratorPreferences(Preferences(
                "ernie",
                new List<string> { "grok-web", "ideogram", "google", "gpt25-flare", "gpt25-sunburst", "ideogram-v45" },
                new List<string> { UiJobRunner.KeyGpt26Flare }));
            store.SaveGeneratorPreferences(Preferences(
                "already",
                new List<string> { UiJobRunner.KeyGpt26Sunburst, UiJobRunner.KeyGpt26Flare, UiJobRunner.KeyIdeogramV46 }));

            Assert.Equal(2, UiWorkflow.UpgradeGpt26AndIdeogram46AccountDefaultsOnce(store));
            Assert.Equal(
                new[] { UiJobRunner.KeyGpt26Sunburst, UiJobRunner.KeyGpt26Flare, "grok-web", UiJobRunner.KeyIdeogramV46, "bfl", "google" },
                store.GetGeneratorPreferences("austin")!.DefaultSelectedKeys);
            Assert.Equal(
                new[] { "grok-web", UiJobRunner.KeyIdeogramV46, "google", UiJobRunner.KeyGpt26Sunburst },
                store.GetGeneratorPreferences("ernie")!.DefaultSelectedKeys);
            Assert.Equal(
                new[] { UiJobRunner.KeyGpt26Sunburst, UiJobRunner.KeyGpt26Flare, UiJobRunner.KeyIdeogramV46 },
                store.GetGeneratorPreferences("already")!.DefaultSelectedKeys);
            Assert.True(store.MigrationApplied(UiWorkflow.Gpt26AndIdeogram46AccountDefaultsMigration));

            // Later removal by the user stays removed on restart.
            store.SaveGeneratorPreferences(Preferences("austin", new List<string> { "grok-web" }));
            var restarted = new UiCommunityStore(Settings());
            Assert.Equal(0, UiWorkflow.UpgradeGpt26AndIdeogram46AccountDefaultsOnce(restarted));
            Assert.Equal(new[] { "grok-web" }, restarted.GetGeneratorPreferences("austin")!.DefaultSelectedKeys);
        }

        [Fact]
        public void Gpt26AndIdeogram46EnvironmentMigrationUpgradesRegistryAndStandaloneOnce()
        {
            var settings = Settings(controller: true);
            var store = new UiCommunityStore(settings);
            var registry = Registry();

            Assert.Equal(2, UiWorkflow.UpgradeGpt26AndIdeogram46EnvironmentDefaultsOnce(settings, store, registry, null));
            Assert.Equal(
                new[] { UiJobRunner.KeyGpt26Sunburst, UiJobRunner.KeyGpt26Flare, UiJobRunner.KeyIdeogramV46 },
                registry.Get("original").DefaultGenerators);
            Assert.Equal(
                new[] { UiJobRunner.KeyGpt26Sunburst, UiJobRunner.KeyGpt26Flare, UiJobRunner.KeyIdeogramV46 },
                registry.Get("vibecoders-ai-generation").DefaultGenerators);
            Assert.Null(registry.Get("third").DefaultGenerators);
            Assert.True(store.MigrationApplied(UiWorkflow.Gpt26AndIdeogram46EnvironmentDefaultsMigration));

            var original = registry.Get("original");
            original.DefaultGenerators = new List<string> { UiJobRunner.KeyGpt26Sunburst };
            registry.Save(original);
            Assert.Equal(0, UiWorkflow.UpgradeGpt26AndIdeogram46EnvironmentDefaultsOnce(settings, store, registry, null));
            Assert.Equal(new[] { UiJobRunner.KeyGpt26Sunburst }, registry.Get("original").DefaultGenerators);

            var standaloneRoot = Directory.CreateTempSubdirectory("mic-default-migration-standalone-").FullName;
            try
            {
                var standaloneSettings = new Settings
                {
                    ImageDownloadBaseFolder = standaloneRoot,
                    UiCommunityDbPath = Path.Combine(standaloneRoot, "community.sqlite3"),
                };
                var standaloneStore = new UiCommunityStore(standaloneSettings);
                var linksPath = Path.Combine(standaloneRoot, "links.json");
                File.WriteAllText(linksPath, "{\"version\":1,\"accounts\":[],\"defaultGenerators\":[\"gpt2\",\"ideogram-v45\"]}");
                var links = new UiLoginLinks(linksPath);

                Assert.Equal(1, UiWorkflow.UpgradeGpt26AndIdeogram46EnvironmentDefaultsOnce(standaloneSettings, standaloneStore, null, links));
                Assert.Equal(
                    new[] { UiJobRunner.KeyGpt26Sunburst, UiJobRunner.KeyGpt26Flare, UiJobRunner.KeyIdeogramV46 },
                    links.Defaults());
                Assert.Equal(0, UiWorkflow.UpgradeGpt26AndIdeogram46EnvironmentDefaultsOnce(standaloneSettings, standaloneStore, null, links));
            }
            finally
            {
                try { Directory.Delete(standaloneRoot, true); } catch (IOException) { }
            }
        }

        [Fact]
        public void CatalogMarksNanoBanana3AsDefaultAndIncludesAllThreeNanoBananaModelsInSota()
        {
            var defaultKeys = UiTargetCatalog.UiConfigTargets
                .Where(t => t.DefaultSelected)
                .Select(t => t.Key)
                .ToHashSet(StringComparer.Ordinal);
            Assert.Contains(UiJobRunner.KeyGoogle3, defaultKeys);
            Assert.DoesNotContain(UiJobRunner.KeyGoogle, defaultKeys);
            Assert.DoesNotContain(UiJobRunner.KeyGooglePro, defaultKeys);

            var sota = UiTargetCatalog.StandardGroups.Single(g => g.Id == "only-sota").GeneratorKeys;
            Assert.Contains(UiJobRunner.KeyGoogle3, sota);
            Assert.Contains(UiJobRunner.KeyGoogle, sota);
            Assert.Contains(UiJobRunner.KeyGooglePro, sota);

            var thinking = UiTargetCatalog.StandardGroups.Single(g => g.Id == "thinking-ones").GeneratorKeys;
            Assert.Contains(UiJobRunner.KeyGoogle3, thinking);

            var textOk = UiTargetCatalog.StandardGroups.Single(g => g.Id == "text-ok").GeneratorKeys;
            Assert.Contains(UiJobRunner.KeyGoogle3, textOk);

            var famousPeople = UiTargetCatalog.StandardGroups.Single(g => g.Id == "can-do-famous-people").GeneratorKeys;
            Assert.DoesNotContain(UiJobRunner.KeyGoogle3, famousPeople);
        }

        [Fact]
        public void NanoBanana3AccountAndEnvironmentMigrationsUpgradeOnceRespectHiddenAndKeepLaterRemovals()
        {
            var store = new UiCommunityStore(Settings());
            store.SaveGeneratorPreferences(Preferences(
                "austin",
                new List<string> { "gpt26-sunburst", "google", "ideogram-v46" }));
            store.SaveGeneratorPreferences(Preferences(
                "ernie",
                new List<string> { "gpt26-sunburst", "google" },
                new List<string> { UiJobRunner.KeyGoogle3 }));
            store.SaveGeneratorPreferences(Preferences(
                "already",
                new List<string> { "gpt26-sunburst", UiJobRunner.KeyGoogle3 }));

            Assert.Equal(2, UiWorkflow.UpgradeNanoBanana3AccountDefaultsOnce(store));
            Assert.Equal(
                new[] { "gpt26-sunburst", UiJobRunner.KeyGoogle3, "ideogram-v46" },
                store.GetGeneratorPreferences("austin")!.DefaultSelectedKeys);
            Assert.Equal(
                new[] { "gpt26-sunburst" },
                store.GetGeneratorPreferences("ernie")!.DefaultSelectedKeys);
            Assert.Equal(
                new[] { "gpt26-sunburst", UiJobRunner.KeyGoogle3 },
                store.GetGeneratorPreferences("already")!.DefaultSelectedKeys);
            Assert.True(store.MigrationApplied(UiWorkflow.NanoBanana3AccountDefaultsMigration));

            store.SaveGeneratorPreferences(Preferences("austin", new List<string> { "gpt26-sunburst" }));
            var restarted = new UiCommunityStore(Settings());
            Assert.Equal(0, UiWorkflow.UpgradeNanoBanana3AccountDefaultsOnce(restarted));
            Assert.Equal(new[] { "gpt26-sunburst" }, restarted.GetGeneratorPreferences("austin")!.DefaultSelectedKeys);

            var settings = Settings(controller: true);
            var envStore = new UiCommunityStore(settings);
            var regPath = Path.Combine(_root, "nb3-registry.json");
            File.WriteAllText(regPath, """
                {"version":1,"environments":[
                  {"id":"original","slug":"private-path","name":"Original","original":true,"members":["alice"],"defaultGenerators":["gpt26-sunburst","google"]},
                  {"id":"vibecoders","slug":"vibecoders","name":"Vibecoders","members":["bob"],"defaultGenerators":["gpt26-flare"]},
                  {"id":"third","slug":"third","name":"Third","members":[]}]}
                """);
            var registry = new UiEnvironmentRegistry(regPath);

            Assert.Equal(2, UiWorkflow.UpgradeNanoBanana3EnvironmentDefaultsOnce(settings, envStore, registry, null));
            Assert.Equal(
                new[] { "gpt26-sunburst", UiJobRunner.KeyGoogle3 },
                registry.Get("original").DefaultGenerators);
            Assert.Equal(
                new[] { "gpt26-flare", UiJobRunner.KeyGoogle3 },
                registry.Get("vibecoders").DefaultGenerators);
            Assert.Null(registry.Get("third").DefaultGenerators);
            Assert.True(envStore.MigrationApplied(UiWorkflow.NanoBanana3EnvironmentDefaultsMigration));

            var original = registry.Get("original");
            original.DefaultGenerators = new List<string> { "gpt26-sunburst" };
            registry.Save(original);
            Assert.Equal(0, UiWorkflow.UpgradeNanoBanana3EnvironmentDefaultsOnce(settings, envStore, registry, null));
            Assert.Equal(new[] { "gpt26-sunburst" }, registry.Get("original").DefaultGenerators);
        }
    }
}
