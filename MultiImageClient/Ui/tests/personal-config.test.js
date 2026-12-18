"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const schema = require("../wwwroot/personal-config.js");

function fields(values = { name: "ernie", enabled: true }) {
  return [
    {
      name: "creatingAs",
      scope: "browser",
      read: () => values.name,
      normalize: (value) => {
        if (typeof value !== "string") throw new Error("creatingAs must be text");
        return value.trim();
      },
    },
    {
      name: "generatorPreferences",
      scope: "account",
      read: () => ({ enabled: values.enabled }),
      normalize: (value) => {
        if (!value || typeof value.enabled !== "boolean") {
          throw new Error("generatorPreferences are malformed");
        }
        return { enabled: value.enabled };
      },
    },
  ];
}

test("build and normalize round-trip every registered field", () => {
  const registry = fields();
  const document = schema.build(registry);
  assert.deepEqual(schema.normalize(document, registry), document);
  assert.deepEqual(schema.browserFields(registry), ["creatingAs"]);
});

test("rejects missing, unknown, malformed, and duplicate fields", () => {
  const registry = fields();
  const document = schema.build(registry);
  assert.throws(
    () => schema.normalize({ ...document, creatingAs: undefined, surprise: true }, registry),
    /unknown surprise/);
  const missing = { ...document };
  delete missing.creatingAs;
  assert.throws(() => schema.normalize(missing, registry), /missing creatingAs/);
  assert.throws(
    () => schema.normalize({ ...document, generatorPreferences: { enabled: "yes" } }, registry),
    /malformed/);
  assert.throws(
    () => schema.assertRegistry([...registry, registry[0]]),
    /duplicate creatingAs/);
});

test("additive optional fields with defaultValue fill automatically without a version bump", () => {
  const registry = [
    ...fields(),
    {
      name: "optionalFeature",
      scope: "browser",
      defaultValue: () => ({ enabled: false }),
      read: () => ({ enabled: true }),
      normalize: (value) => {
        if (!value || typeof value.enabled !== "boolean") throw new Error("optionalFeature malformed");
        return { enabled: value.enabled };
      },
    },
  ];
  const existingDoc = schema.build(fields());
  const normalized = schema.normalize(existingDoc, registry);
  assert.deepEqual(normalized.optionalFeature, { enabled: false });
  assert.throws(
    () => schema.normalize({ ...existingDoc, optionalFeature: { enabled: "bad" } }, registry),
    /optionalFeature malformed/);
});

test("rejects unsupported versions unless an exact migration is supplied", () => {
  const registry = fields();
  const old = { ...schema.build(registry), version: 1, oldName: "ernie" };
  delete old.creatingAs;
  assert.throws(() => schema.normalize(old, registry), /unsupported configuration version 1/);
  const migrated = schema.normalize(old, registry, (source, targetVersion) => {
    assert.equal(targetVersion, schema.Version);
    const { oldName, ...rest } = source;
    return { ...rest, version: targetVersion, creatingAs: oldName };
  });
  assert.equal(migrated.creatingAs, "ernie");
});

test("stored document parsing fails closed", () => {
  assert.equal(schema.parseStored(null), null);
  assert.throws(() => schema.parseStored("{"), /not valid JSON/);
  assert.throws(
    () => schema.parseStored(JSON.stringify({ format: schema.Format, version: 99 })),
    /unsupported/);
});

test("version 2 migration preserves endpoint settings and declares empty global directives", () => {
  const old = { format: schema.Format, version: 2,
    uiSettings: { showCosts: true },
    promptTools: { claudeAdviceInstruction: "Keep my instruction" },
    generatorPreferences: { hiddenGeneratorKeys: [], defaultSelectedKeys: ["gpt2"],
      endpointConfigurations: [{ key: "gpt2", extraText: "", notes: "Private" }] } };
  const migrated = schema.parseStored(JSON.stringify(old));
  assert.equal(migrated.version, schema.Version);
  assert.deepEqual(migrated.uiSettings, { showCosts: true, darkMode: false });
  assert.deepEqual(migrated.promptTools, {
    claudeAdviceInstruction: "Keep my instruction",
    globalAppendText: "",
    splitInstruction: "",
    splitStyleNote: "",
    models: schema.defaultPromptAssistantModels(),
    stage1AutoRender: false,
    splitPresets: [],
    rewritePresets: [],
    describeInstruction: "",
    describePresets: [],
    describeModels: [],
    describeVisualizers: ["gpt26-flare"],
    describeUseLayoutMap: false,
  });
  assert.deepEqual(migrated.generatorPreferences,
    { ...old.generatorPreferences, defaultSelectedKeys: ["gpt26-sunburst", "gpt26-flare", "ideogram-v46", "google3"] });
  assert.equal(old.version, 2);
  assert.equal(schema.migrateVersion2(old).version, 3);
  assert.throws(() => schema.migrateVersion2({ ...old, promptTools: { ...old.promptTools, surprise: true } }), /invalid/);
  assert.throws(() => schema.migrateVersion2({ ...old, promptTools: {} }), /invalid/);
});

function version3Document(generatorPreferences) {
  return { format: schema.Format, version: 3, creatingAs: "ernie",
    uiSettings: { showCosts: false },
    promptTools: { claudeAdviceInstruction: "Keep my instruction", globalAppendText: "" },
    generatorPreferences };
}

test("version 3 migration adds Ideogram 4.5 once to the saved default list", () => {
  const old = version3Document({ defaultView: "only-sota", hiddenGeneratorKeys: ["recraft"],
    defaultSelectedKeys: ["gpt2", "ideogram"], presets: [], endpointConfigurations: [] });
  const migrated = schema.migrateVersion3(old);
  assert.equal(migrated.version, 4);
  assert.deepEqual(migrated, { ...old, version: 4,
    generatorPreferences: { ...old.generatorPreferences, defaultSelectedKeys: ["gpt2", "ideogram", "ideogram-v45"] } });
  assert.deepEqual(schema.parseStored(JSON.stringify(old)), {
    ...migrated,
    version: 13,
    generatorPreferences: {
      ...old.generatorPreferences,
      defaultSelectedKeys: ["gpt26-sunburst", "gpt26-flare", "ideogram-v46", "google3"],
    },
    uiSettings: { showCosts: false, darkMode: false },
    promptTools: {
      ...old.promptTools,
      splitInstruction: "",
      splitStyleNote: "",
      models: schema.defaultPromptAssistantModels(),
      stage1AutoRender: false,
      splitPresets: [],
      rewritePresets: [],
      describeInstruction: "",
      describePresets: [],
      describeModels: [],
      describeVisualizers: ["gpt26-flare"],
      describeUseLayoutMap: false,
    },
  });
  assert.deepEqual(old.generatorPreferences.defaultSelectedKeys, ["gpt2", "ideogram"]);
  const empty = schema.migrateVersion3(version3Document({ hiddenGeneratorKeys: [], defaultSelectedKeys: [] }));
  assert.deepEqual(empty.generatorPreferences.defaultSelectedKeys, ["ideogram-v45"]);
});

test("version 3 migration leaves a present or hidden Ideogram 4.5 unchanged", () => {
  const present = { hiddenGeneratorKeys: [], defaultSelectedKeys: ["ideogram-v45", "gpt2"] };
  assert.deepEqual(schema.migrateVersion3(version3Document(present)).generatorPreferences, present);
  const hidden = { hiddenGeneratorKeys: ["ideogram-v45"], defaultSelectedKeys: ["gpt2"] };
  assert.deepEqual(schema.migrateVersion3(version3Document(hidden)).generatorPreferences, hidden);
});

test("a removal after the version 4, version 10, and version 13 migrations stays removed", () => {
  const storage = memoryStorage([[schema.StorageKey, JSON.stringify(version3Document(
    { hiddenGeneratorKeys: [], defaultSelectedKeys: ["gpt2"] }))]]);
  const migrated = schema.parseStored(storage.getItem(schema.StorageKey));
  assert.deepEqual(
    migrated.generatorPreferences.defaultSelectedKeys,
    ["gpt26-sunburst", "gpt26-flare", "ideogram-v46", "google3"]);
  schema.saveGeneratorPreferences(storage, { hiddenGeneratorKeys: [], defaultSelectedKeys: ["gpt2"] });
  const saved = schema.parseStored(storage.getItem(schema.StorageKey));
  assert.equal(saved.version, schema.Version);
  assert.deepEqual(saved.generatorPreferences.defaultSelectedKeys, ["gpt2"]);
});

function version4Document(promptTools = { claudeAdviceInstruction: "Keep my instruction", globalAppendText: "Daylight." }) {
  return { format: schema.Format, version: 4, creatingAs: "ernie", uiSettings: { showCosts: false }, promptTools,
    generatorPreferences: { hiddenGeneratorKeys: [], defaultSelectedKeys: ["gpt2"] } };
}

test("version 4 -> 5 -> 6 -> 7 -> 8 -> 9 -> 10 -> 11 -> 12 -> 13 migrations preserve fields and upgrade defaults", () => {
  const old = version4Document();
  const v5 = schema.migrateVersion4(old);
  assert.deepEqual(v5, { ...old, version: 5,
    promptTools: { ...old.promptTools, splitInstruction: "", splitStyleNote: "" } });
  const v6 = schema.migrateVersion5(v5);
  assert.deepEqual(v6, {
    ...v5,
    version: 6,
    promptTools: { ...v5.promptTools, models: schema.defaultPromptAssistantModels() },
  });
  const v7 = schema.migrateVersion6(v6);
  assert.deepEqual(v7, {
    ...v6,
    version: 7,
    promptTools: { ...v6.promptTools, stage1AutoRender: false },
  });
  const v8 = schema.migrateVersion7(v7);
  assert.deepEqual(v8, {
    ...v7,
    version: 8,
    promptTools: { ...v7.promptTools, splitPresets: [], rewritePresets: [] },
  });
  const v9 = schema.migrateVersion8(v8);
  assert.deepEqual(v9, {
    ...v8,
    version: 9,
    uiSettings: { ...v8.uiSettings, darkMode: false },
  });
  const v10 = schema.migrateVersion9(v9);
  assert.deepEqual(v10, {
    ...v9,
    version: 10,
    generatorPreferences: {
      ...v9.generatorPreferences,
      defaultSelectedKeys: ["gpt26-sunburst", "gpt26-flare", "ideogram-v46"],
    },
  });
  const v11 = schema.migrateVersion10(v10);
  const v12 = schema.migrateVersion11(v11);
  const v12Expected = {
    ...v11,
    version: 12,
    promptTools: {
      ...v11.promptTools,
      describeVisualizers: ["gpt26-flare"],
      describeUseLayoutMap: false,
    },
  };
  assert.deepEqual(v12, v12Expected);
  const v13Expected = {
    ...v12,
    version: 13,
    generatorPreferences: {
      ...v12.generatorPreferences,
      defaultSelectedKeys: ["gpt26-sunburst", "gpt26-flare", "ideogram-v46", "google3"],
    },
  };
  const migrated = schema.parseStored(JSON.stringify(old));
  assert.deepEqual(migrated, v13Expected);
  assert.equal(old.version, 4);
  assert.deepEqual(old.promptTools, { claudeAdviceInstruction: "Keep my instruction", globalAppendText: "Daylight." });
  assert.deepEqual(schema.migrateVersion12(v12), migrated);
  // Version 12 docs without generatorPreferences migrate cleanly to 13.
  const v12WithoutPrefs = { ...v12 };
  delete v12WithoutPrefs.generatorPreferences;
  assert.deepEqual(schema.migrateVersion12(v12WithoutPrefs), { ...v12WithoutPrefs, version: 13 });
  // Version 12 replaces google with google3 in place and respects hidden keys.
  const customV12 = {
    ...v12,
    generatorPreferences: {
      hiddenGeneratorKeys: [],
      defaultSelectedKeys: ["grok-web", "google", "ideogram-v46"],
    },
  };
  assert.deepEqual(
    schema.migrateVersion12(customV12).generatorPreferences.defaultSelectedKeys,
    ["grok-web", "google3", "ideogram-v46"]);
  const hiddenV12 = {
    ...v12,
    generatorPreferences: {
      hiddenGeneratorKeys: ["google3"],
      defaultSelectedKeys: ["grok-web", "google", "ideogram-v46"],
    },
  };
  assert.deepEqual(
    schema.migrateVersion12(hiddenV12).generatorPreferences.defaultSelectedKeys,
    ["grok-web", "ideogram-v46"]);
  assert.throws(() => schema.migrateVersion12({ ...v12, generatorPreferences: { defaultSelectedKeys: [] } }), /lack the default or hidden list/);
  assert.throws(() => schema.migrateVersion12({ ...v12, version: 11 }), /invalid version 12/);
  assert.throws(() => schema.migrateVersion12({ ...v12, format: "other" }), /invalid version 12/);
  for (const promptTools of [
    undefined,
    [],
    { ...v11.promptTools, describeVisualizers: ["gpt26-flare"] },
    { ...v11.promptTools, describeUseLayoutMap: false },
  ]) {
    assert.throws(() => schema.migrateVersion11({ ...v11, promptTools }), /invalid version 11/);
  }
  assert.throws(() => schema.migrateVersion11({ ...v11, version: 10 }), /invalid version 11/);
  assert.throws(() => schema.migrateVersion11({ ...v11, format: "other" }), /invalid version 11/);
  for (const promptTools of [
    undefined,
    [],
    { ...v10.promptTools, describeInstruction: "" },
    { ...v10.promptTools, describePresets: [] },
    { ...v10.promptTools, describeModels: [] },
  ]) {
    assert.throws(() => schema.migrateVersion10({ ...v10, promptTools }), /invalid version 10/);
  }
  assert.throws(() => schema.migrateVersion10({ ...v10, version: 9 }), /invalid version 10/);
  assert.throws(() => schema.migrateVersion10({ ...v10, format: "other" }), /invalid version 10/);
  // Version 9 docs without generatorPreferences (e.g., companion-page darkMode save) migrate cleanly.
  const withoutPrefs = { ...v9 };
  delete withoutPrefs.generatorPreferences;
  assert.deepEqual(schema.migrateVersion9(withoutPrefs), { ...withoutPrefs, version: 10 });
  // Version 9 respects hidden keys and replaces superseded GPT/Ideogram keys in place.
  const customV9 = {
    ...v9,
    generatorPreferences: {
      hiddenGeneratorKeys: ["gpt26-flare"],
      defaultSelectedKeys: ["grok-web", "gpt25-sunburst", "gpt25-flare", "google", "ideogram", "ideogram-v45"],
    },
  };
  assert.deepEqual(
    schema.migrateVersion9(customV9).generatorPreferences.defaultSelectedKeys,
    ["grok-web", "gpt26-sunburst", "google", "ideogram-v46"]);
  assert.throws(() => schema.migrateVersion9({ ...v9, generatorPreferences: { defaultSelectedKeys: [] } }), /lack the default or hidden list/);
  assert.throws(() => schema.migrateVersion9({ ...v9, version: 8 }), /invalid version 9/);
  assert.throws(() => schema.migrateVersion9({ ...v9, format: "other" }), /invalid version 9/);
  for (const promptTools of [undefined, [], { ...old.promptTools, splitInstruction: "Mine" },
    { ...old.promptTools, splitStyleNote: "" }]) {
    assert.throws(() => schema.migrateVersion4({ ...old, promptTools }), /invalid version 4/);
  }
  assert.throws(() => schema.migrateVersion4({ ...old, version: 3 }), /invalid version 4/);
  assert.throws(() => schema.migrateVersion4({ ...old, format: "other" }), /invalid version 4/);
  for (const promptTools of [undefined, [], { ...v5.promptTools, models: {} }]) {
    assert.throws(() => schema.migrateVersion5({ ...v5, promptTools }), /invalid version 5/);
  }
  assert.throws(() => schema.migrateVersion5({ ...v5, version: 4 }), /invalid version 5/);
  assert.throws(() => schema.migrateVersion5({ ...v5, format: "other" }), /invalid version 5/);
  for (const promptTools of [undefined, [], { ...v6.promptTools, stage1AutoRender: false }]) {
    assert.throws(() => schema.migrateVersion6({ ...v6, promptTools }), /invalid version 6/);
  }
  assert.throws(() => schema.migrateVersion6({ ...v6, version: 5 }), /invalid version 6/);
  assert.throws(() => schema.migrateVersion6({ ...v6, format: "other" }), /invalid version 6/);
  for (const promptTools of [
    undefined,
    [],
    { ...v7.promptTools, splitPresets: [] },
    { ...v7.promptTools, rewritePresets: [] },
  ]) {
    assert.throws(() => schema.migrateVersion7({ ...v7, promptTools }), /invalid version 7/);
  }
  assert.throws(() => schema.migrateVersion7({ ...v7, version: 6 }), /invalid version 7/);
  assert.throws(() => schema.migrateVersion7({ ...v7, format: "other" }), /invalid version 7/);
  for (const uiSettings of [undefined, [], { ...v8.uiSettings, darkMode: false }]) {
    assert.throws(() => schema.migrateVersion8({ ...v8, uiSettings }), /invalid version 8/);
  }
  assert.throws(() => schema.migrateVersion8({ ...v8, version: 7 }), /invalid version 8/);
  assert.throws(() => schema.migrateVersion8({ ...v8, format: "other" }), /invalid version 8/);
});

test("version 3 migration rejects documents without default or hidden lists", () => {
  for (const preferences of [undefined, [], { defaultSelectedKeys: ["gpt2"] }, { hiddenGeneratorKeys: [] }]) {
    assert.throws(() => schema.parseStored(JSON.stringify(version3Document(preferences))), /lack the default or hidden list/);
  }
  assert.throws(() => schema.migrateVersion3({ ...version3Document({ hiddenGeneratorKeys: [], defaultSelectedKeys: [] }),
    version: 2 }), /invalid version 3/);
  assert.throws(() => schema.migrateVersion3({ ...version3Document({ hiddenGeneratorKeys: [], defaultSelectedKeys: [] }),
    format: "other" }), /invalid version 3/);
});

function memoryStorage(entries = []) {
  const values = new Map(entries);
  return {
    getItem: (key) => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, value),
  };
}

test("chooser saves preserve unrelated canonical fields and ignore obsolete legacy values", () => {
  const original = schema.build(fields());
  const storage = memoryStorage([
    [schema.StorageKey, JSON.stringify(original)],
    ["mic_ui_settings_v1", "malformed obsolete value"],
  ]);
  schema.saveGeneratorPreferences(storage, { enabled: false });
  const saved = schema.parseStored(storage.getItem(schema.StorageKey));
  assert.deepEqual(saved, { ...original, generatorPreferences: { enabled: false } });
  assert.deepEqual(schema.normalize(saved, fields()), saved);
});

test("chooser saves preserve the complete spelling checker configuration", () => {
  const original = schema.build(fields());
  original.spelling = {
    enabled: true, customDictionary: ["myword"], ignoredWords: ["name"], notRareWords: ["term"],
    formality: "standard", ruleOverrides: {
      rules: { culture: false }, params: { obscureRank: 12000 },
      checkers: { spell2026: { enabled: false }, spell: { enabled: true, order: 0 },
        echo: { order: 9, params: { echoWindowWords: 7 } } },
    },
  };
  const storage = memoryStorage([[schema.StorageKey, JSON.stringify(original)]]);
  schema.saveGeneratorPreferences(storage, { enabled: false });
  const saved = schema.parseStored(storage.getItem(schema.StorageKey));
  assert.deepEqual(saved.spelling, original.spelling);
  assert.deepEqual(saved.generatorPreferences, { enabled: false });
});

test("first chooser save preserves legacy browser preferences in the complete document", () => {
  const storage = memoryStorage([
    ["mic_username", "Alice"],
    ["mic_user_filter_v1", '["Bob"]'],
    ["mic_ui_settings_v1", '{"showCosts":true,"activitySound":true}'],
    ["mic_spellwell_custom_dict", '["specialword"]'],
    ["mic_video_audio_v1", '{"volume":0.3,"muted":true}'],
  ]);
  schema.saveGeneratorPreferences(storage, { enabled: true });
  const saved = schema.parseStored(storage.getItem(schema.StorageKey));
  assert.equal(saved.creatingAs, "Alice");
  assert.deepEqual(saved.peopleFilters, ["Bob"]);
  assert.equal(saved.uiSettings.showCosts, true);
  assert.equal(saved.uiSettings.darkMode, false);
  assert.equal(saved.uiSettings.activitySound, true);
  assert.deepEqual(saved.spelling.customDictionary, ["specialword"]);
  assert.deepEqual(saved.videoAudio, { volume: 0.3, muted: true });
  assert.deepEqual(Object.keys(saved.promptTools).sort(),
    [
      "claudeAdviceInstruction",
      "describeInstruction",
      "describeModels",
      "describePresets",
      "describeUseLayoutMap",
      "describeVisualizers",
      "globalAppendText",
      "models",
      "rewritePresets",
      "splitInstruction",
      "splitPresets",
      "splitStyleNote",
      "stage1AutoRender",
    ]);
  assert.equal(saved.promptTools.splitInstruction, "");
  assert.equal(saved.promptTools.splitStyleNote, "");
  assert.deepEqual(saved.promptTools.models, schema.defaultPromptAssistantModels());
  assert.equal(saved.promptTools.stage1AutoRender, false);
  assert.deepEqual(saved.promptTools.splitPresets, []);
  assert.deepEqual(saved.promptTools.rewritePresets, []);
  assert.equal(saved.promptTools.describeInstruction, "");
  assert.deepEqual(saved.promptTools.describePresets, []);
  assert.deepEqual(saved.promptTools.describeModels, []);
  assert.deepEqual(saved.promptTools.describeVisualizers, ["gpt26-flare"]);
  assert.equal(saved.promptTools.describeUseLayoutMap, false);
  assert.deepEqual(Object.keys(saved).sort(), [
    "format", "version", "creatingAs", "peopleFilters", "generatorPreferences", "uiSettings",
    "promptTools", "spelling", "inspirationLibrary", "viewer", "videoAudio", "costSummaryCollapsed",
  ].sort());
});

test("chooser saves reject malformed or unsupported canonical documents without replacing them", () => {
  for (const raw of ['{', JSON.stringify({format:schema.Format,version:99})]) {
    const storage = memoryStorage([[schema.StorageKey, raw]]);
    assert.throws(() => schema.saveGeneratorPreferences(storage, { enabled: true }));
    assert.equal(storage.getItem(schema.StorageKey), raw);
  }
});

test("dark mode read and save round-trip through the canonical document and fail closed on invalid input", () => {
  const fresh = memoryStorage();
  assert.equal(schema.readDarkMode(fresh), false);
  assert.equal(schema.saveDarkMode(fresh, true), true);
  assert.equal(schema.readDarkMode(fresh), true);
  const saved = schema.parseStored(fresh.getItem(schema.StorageKey));
  assert.equal(saved.version, schema.Version);
  assert.equal(saved.uiSettings.darkMode, true);
  assert.equal(Object.hasOwn(saved, "generatorPreferences"), false);
  assert.equal(schema.saveDarkMode(fresh, false), false);
  assert.equal(schema.readDarkMode(fresh), false);

  for (const bad of ["true", 1, null, undefined]) {
    assert.throws(() => schema.saveDarkMode(fresh, bad), /true or false/);
  }
  for (const raw of ['{', JSON.stringify({ format: schema.Format, version: 99 })]) {
    const broken = memoryStorage([[schema.StorageKey, raw]]);
    assert.throws(() => schema.readDarkMode(broken));
    assert.throws(() => schema.saveDarkMode(broken, true));
    assert.equal(broken.getItem(schema.StorageKey), raw);
  }
});
