"use strict";

(function publishPersonalConfigurationSchema(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.MultiImagePersonalConfiguration = api;
  }
})(typeof globalThis === "object" ? globalThis : this, function createPersonalConfigurationSchema() {
  const Format = "MultiImageClient personalized configuration";
  const Version = 13;
  // Owner decision 2026-10-10: version 4 adds Ideogram 4.5 once to each saved
  // default list. The version records that the addition happened, so a later
  // removal stays removed. See docs/ideogram-45-support.md.
  const Version4DefaultKey = "ideogram-v45";
  // Owner decision 2026-11-28: version 10 upgrades superseded GPT (gpt2,
  // gpt25-*) and Ideogram (ideogram, ideogram-v45) defaults once to
  // gpt26-sunburst, gpt26-flare, and ideogram-v46, skipping explicitly hidden
  // keys so later removals stick. See docs/model-catalog-2026-11.md.
  const Version10UpgradeGroups = Object.freeze([
    Object.freeze({
      removeKeys: Object.freeze(["gpt2", "gpt25-sunburst", "gpt25-flare"]),
      addKeys: Object.freeze(["gpt26-sunburst", "gpt26-flare"]),
    }),
    Object.freeze({
      removeKeys: Object.freeze(["ideogram", "ideogram-v45"]),
      addKeys: Object.freeze(["ideogram-v46"]),
    }),
  ]);
  // 2026-12-08: version 13 upgrades saved Google Nano Banana 2.1 (google)
  // defaults once to Nano Banana 3 (google3), skipping explicitly hidden keys
  // so later removals stick. See docs/nano-banana-3-support.md.
  const Version13UpgradeGroups = Object.freeze([
    Object.freeze({
      removeKeys: Object.freeze(["google"]),
      addKeys: Object.freeze(["google3"]),
    }),
  ]);
  // Version 5 (2026-11-03) adds the split dialog's instruction and style
  // note. An empty instruction means the server's default instruction.
  // See docs/prompt-split-prd.md.
  // Version 6 (2026-11-19) adds per-tool model overrides under
  // promptTools.models. Empty string means the server default for that tool.
  // Version 7 (2026-11-20) adds promptTools.stage1AutoRender (boolean, default
  // false) to let Stage-1 Rewrite and Split multi-page send results directly
  // to the selected image models without waiting for the review step.
  // Version 8 (2026-11-20) adds saved personal instruction presets under
  // promptTools.splitPresets and promptTools.rewritePresets (arrays of
  // { name, text }, initially empty).
  // Version 9 (2026-11-28) adds uiSettings.darkMode (boolean, default false)
  // for the opt-in dark mode toggle across composer and companion pages.
  // Version 10 (2026-11-28) upgrades saved defaultSelectedKeys once so GPT
  // Image 2.6 (sunburst + flare) and Ideogram 4.6 supersede prior GPT 2/2.5
  // and Ideogram 4.0/4.5 defaults.
  // Version 11 (2026-12-01) adds promptTools.describeInstruction (string,
  // "" = server default), promptTools.describePresets (array of { name, text }),
  // and promptTools.describeModels (array of describe-* keys, [] = default).
  // Version 12 (2026-12-01) adds promptTools.describeVisualizers (array of
  // image generator keys, default ["gpt26-flare"]) and
  // promptTools.describeUseLayoutMap (boolean, default false).
  const PromptAssistantModelSlots = Object.freeze([
    "advice",
    "fleshOutPrimary",
    "fleshOutSecondary",
    "condense",
    "split",
    "characterWriter",
  ]);
  function defaultPromptAssistantModels() {
    return Object.fromEntries(PromptAssistantModelSlots.map((slot) => [slot, ""]));
  }
  const StorageKey = "mic_personal_configuration_v2";
  const Scopes = new Set(["browser", "account", "hybrid"]);

  function assertRegistry(fields) {
    if (!Array.isArray(fields) || fields.length === 0) {
      throw new Error("personal configuration field registry is empty");
    }
    const names = new Set();
    for (const field of fields) {
      if (!field || typeof field.name !== "string" || !field.name ||
          typeof field.read !== "function" || typeof field.normalize !== "function" ||
          !Scopes.has(field.scope)) {
        throw new Error("personal configuration field registry contains a malformed entry");
      }
      if (names.has(field.name)) {
        throw new Error(`personal configuration field registry contains duplicate ${field.name}`);
      }
      names.add(field.name);
    }
    return names;
  }

  function requireDocumentFields(raw, fields) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("configuration must be an object");
    }
    const fieldByName = new Map(fields.map((field) => [field.name, field]));
    const expected = new Set(["format", "version", ...fieldByName.keys()]);
    const actual = Object.keys(raw);
    const missing = [...expected].filter((key) => {
      if (Object.hasOwn(raw, key)) return false;
      const descriptor = fieldByName.get(key);
      // Additive optional fields declaring defaultValue fill automatically on
      // load/import without forcing a new schema version + migrator.
      return !(descriptor && Object.hasOwn(descriptor, "defaultValue"));
    });
    const unknown = actual.filter((key) => !expected.has(key));
    if (missing.length || unknown.length) {
      const details = [
        missing.length ? `missing ${missing.join(", ")}` : "",
        unknown.length ? `unknown ${unknown.join(", ")}` : "",
      ].filter(Boolean).join("; ");
      throw new Error(`configuration has the wrong fields: ${details}`);
    }
  }

  function build(fields) {
    assertRegistry(fields);
    const document = { format: Format, version: Version };
    for (const field of fields) {
      document[field.name] = field.read();
    }
    return document;
  }

  function normalize(raw, fields, migrate) {
    assertRegistry(fields);
    let candidate = raw;
    if (candidate?.version !== Version) {
      if (typeof migrate !== "function") {
        throw new Error(
          `unsupported configuration version ${String(candidate?.version)}; expected ${Version}`);
      }
      candidate = migrate(candidate, Version);
    }
    requireDocumentFields(candidate, fields);
    if (candidate.format !== Format) {
      throw new Error(`format must be exactly "${Format}"`);
    }
    if (candidate.version !== Version) {
      throw new Error(
        `unsupported configuration version ${String(candidate.version)}; expected ${Version}`);
    }
    const normalized = { format: Format, version: Version };
    for (const field of fields) {
      const rawValue = Object.hasOwn(candidate, field.name)
        ? candidate[field.name]
        : (typeof field.defaultValue === "function" ? field.defaultValue() : field.defaultValue);
      normalized[field.name] = field.normalize(rawValue);
    }
    return normalized;
  }

  function parseStored(text) {
    if (text === null) return null;
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw new Error(`stored personal configuration is not valid JSON: ${error.message || error}`);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("stored personal configuration must be an object");
    }
    if (parsed.format !== Format) {
      throw new Error(`stored personal configuration format must be exactly "${Format}"`);
    }
    if (parsed.version === 2) parsed = migrateVersion2(parsed);
    if (parsed.version === 3) parsed = migrateVersion3(parsed);
    if (parsed.version === 4) parsed = migrateVersion4(parsed);
    if (parsed.version === 5) parsed = migrateVersion5(parsed);
    if (parsed.version === 6) parsed = migrateVersion6(parsed);
    if (parsed.version === 7) parsed = migrateVersion7(parsed);
    if (parsed.version === 8) parsed = migrateVersion8(parsed);
    if (parsed.version === 9) parsed = migrateVersion9(parsed);
    if (parsed.version === 10) parsed = migrateVersion10(parsed);
    if (parsed.version === 11) parsed = migrateVersion11(parsed);
    if (parsed.version === 12) parsed = migrateVersion12(parsed);
    if (parsed.version !== Version) {
      throw new Error(
        `stored personal configuration version ${String(parsed.version)} is unsupported; expected ${Version}`);
    }
    return parsed;
  }

  function migrateVersion2(raw) {
    if (raw?.format !== Format || raw?.version !== 2 ||
        !raw.promptTools || typeof raw.promptTools !== "object" || Array.isArray(raw.promptTools) ||
        Object.keys(raw.promptTools).length !== 1 ||
        typeof raw.promptTools.claudeAdviceInstruction !== "string") {
      throw new Error("invalid version 2 prompt tools");
    }
    return { ...raw, version: 3, promptTools: { ...raw.promptTools, globalAppendText: "" } };
  }

  function addVersion4DefaultKey(preferences) {
    if (!preferences || typeof preferences !== "object" || Array.isArray(preferences) ||
        !Array.isArray(preferences.defaultSelectedKeys) ||
        !Array.isArray(preferences.hiddenGeneratorKeys)) {
      throw new Error("saved generator preferences lack the default or hidden list");
    }
    if (preferences.defaultSelectedKeys.includes(Version4DefaultKey) ||
        preferences.hiddenGeneratorKeys.includes(Version4DefaultKey)) {
      return preferences;
    }
    return { ...preferences, defaultSelectedKeys: [...preferences.defaultSelectedKeys, Version4DefaultKey] };
  }

  function migrateVersion3(raw) {
    if (raw?.format !== Format || raw?.version !== 3) {
      throw new Error("invalid version 3 configuration");
    }
    return { ...raw, version: 4, generatorPreferences: addVersion4DefaultKey(raw.generatorPreferences) };
  }

  function migrateVersion4(raw) {
    if (raw?.format !== Format || raw?.version !== 4 ||
        !raw.promptTools || typeof raw.promptTools !== "object" || Array.isArray(raw.promptTools) ||
        Object.hasOwn(raw.promptTools, "splitInstruction") ||
        Object.hasOwn(raw.promptTools, "splitStyleNote")) {
      throw new Error("invalid version 4 prompt tools");
    }
    return { ...raw, version: 5, promptTools: { ...raw.promptTools, splitInstruction: "", splitStyleNote: "" } };
  }

  function migrateVersion5(raw) {
    if (raw?.format !== Format || raw?.version !== 5 ||
        !raw.promptTools || typeof raw.promptTools !== "object" || Array.isArray(raw.promptTools) ||
        Object.hasOwn(raw.promptTools, "models")) {
      throw new Error("invalid version 5 prompt tools");
    }
    return {
      ...raw,
      version: 6,
      promptTools: {
        ...raw.promptTools,
        models: defaultPromptAssistantModels(),
      },
    };
  }

  function migrateVersion6(raw) {
    if (raw?.format !== Format || raw?.version !== 6 ||
        !raw.promptTools || typeof raw.promptTools !== "object" || Array.isArray(raw.promptTools) ||
        Object.hasOwn(raw.promptTools, "stage1AutoRender")) {
      throw new Error("invalid version 6 prompt tools");
    }
    return {
      ...raw,
      version: 7,
      promptTools: {
        ...raw.promptTools,
        stage1AutoRender: false,
      },
    };
  }

  function migrateVersion7(raw) {
    if (raw?.format !== Format || raw?.version !== 7 ||
        !raw.promptTools || typeof raw.promptTools !== "object" || Array.isArray(raw.promptTools) ||
        Object.hasOwn(raw.promptTools, "splitPresets") ||
        Object.hasOwn(raw.promptTools, "rewritePresets")) {
      throw new Error("invalid version 7 prompt tools");
    }
    return {
      ...raw,
      version: 8,
      promptTools: {
        ...raw.promptTools,
        splitPresets: [],
        rewritePresets: [],
      },
    };
  }

  function migrateVersion8(raw) {
    if (raw?.format !== Format || raw?.version !== 8 ||
        !raw.uiSettings || typeof raw.uiSettings !== "object" || Array.isArray(raw.uiSettings) ||
        Object.hasOwn(raw.uiSettings, "darkMode")) {
      throw new Error("invalid version 8 uiSettings");
    }
    return {
      ...raw,
      version: 9,
      uiSettings: {
        ...raw.uiSettings,
        darkMode: false,
      },
    };
  }

  function upgradeDefaultSelectedKeys(preferences, groups) {
    if (!preferences || typeof preferences !== "object" || Array.isArray(preferences) ||
        !Array.isArray(preferences.defaultSelectedKeys) ||
        !Array.isArray(preferences.hiddenGeneratorKeys)) {
      throw new Error("saved generator preferences lack the default or hidden list");
    }
    const hidden = new Set(preferences.hiddenGeneratorKeys);
    const result = [];
    const emitted = new Set();
    const groupEmitted = groups.map(() => false);

    function emitGroup(index) {
      if (groupEmitted[index]) return;
      groupEmitted[index] = true;
      for (const addKey of groups[index].addKeys) {
        if (!hidden.has(addKey) && !emitted.has(addKey)) {
          emitted.add(addKey);
          result.push(addKey);
        }
      }
    }

    for (const key of preferences.defaultSelectedKeys) {
      let matchedGroup = -1;
      for (let i = 0; i < groups.length; i++) {
        if (groups[i].removeKeys.includes(key)) {
          matchedGroup = i;
          break;
        }
      }
      if (matchedGroup >= 0) {
        emitGroup(matchedGroup);
        continue;
      }
      if (!emitted.has(key)) {
        emitted.add(key);
        result.push(key);
      }
    }
    for (let i = 0; i < groups.length; i++) {
      emitGroup(i);
    }
    if (result.length === preferences.defaultSelectedKeys.length &&
        result.every((key, i) => key === preferences.defaultSelectedKeys[i])) {
      return preferences;
    }
    return { ...preferences, defaultSelectedKeys: result };
  }

  function upgradeVersion10DefaultKeys(preferences) {
    return upgradeDefaultSelectedKeys(preferences, Version10UpgradeGroups);
  }

  function upgradeVersion13DefaultKeys(preferences) {
    return upgradeDefaultSelectedKeys(preferences, Version13UpgradeGroups);
  }

  function migrateVersion9(raw) {
    if (raw?.format !== Format || raw?.version !== 9) {
      throw new Error("invalid version 9 configuration");
    }
    if (!Object.hasOwn(raw, "generatorPreferences")) {
      return { ...raw, version: 10 };
    }
    return {
      ...raw,
      version: 10,
      generatorPreferences: upgradeVersion10DefaultKeys(raw.generatorPreferences),
    };
  }

  function migrateVersion10(raw) {
    if (raw?.format !== Format || raw?.version !== 10 ||
        !raw.promptTools || typeof raw.promptTools !== "object" || Array.isArray(raw.promptTools) ||
        Object.hasOwn(raw.promptTools, "describeInstruction") ||
        Object.hasOwn(raw.promptTools, "describePresets") ||
        Object.hasOwn(raw.promptTools, "describeModels")) {
      throw new Error("invalid version 10 prompt tools");
    }
    return {
      ...raw,
      version: 11,
      promptTools: {
        ...raw.promptTools,
        describeInstruction: "",
        describePresets: [],
        describeModels: [],
      },
    };
  }

  function migrateVersion11(raw) {
    if (raw?.format !== Format || raw?.version !== 11 ||
        !raw.promptTools || typeof raw.promptTools !== "object" || Array.isArray(raw.promptTools) ||
        Object.hasOwn(raw.promptTools, "describeVisualizers") ||
        Object.hasOwn(raw.promptTools, "describeUseLayoutMap")) {
      throw new Error("invalid version 11 prompt tools");
    }
    return {
      ...raw,
      version: 12,
      promptTools: {
        ...raw.promptTools,
        describeVisualizers: ["gpt26-flare"],
        describeUseLayoutMap: false,
      },
    };
  }

  function migrateVersion12(raw) {
    if (raw?.format !== Format || raw?.version !== 12) {
      throw new Error("invalid version 12 configuration");
    }
    if (!Object.hasOwn(raw, "generatorPreferences")) {
      return { ...raw, version: 13 };
    }
    return {
      ...raw,
      version: 13,
      generatorPreferences: upgradeVersion13DefaultKeys(raw.generatorPreferences),
    };
  }

  function buildInitialDocument(storage) {
    const json = (key, initial) => {
      const raw = storage.getItem(key);
      return raw === null ? initial : JSON.parse(raw);
    };
    const ui = json("mic_ui_settings_v1", {});
    const library = json("multi-image-client.inspiration-library.v1", {});
    const audio = json("mic_video_audio_v1", {});
    return {
      format: Format,
      version: Version,
      creatingAs: storage.getItem("mic_username") || "",
      peopleFilters: json("mic_user_filter_v1", []),
      uiSettings: {
        nightHideEnabled: ui.nightHideEnabled === true,
        nightWords: ui.nightWords ?? "",
        darkMode: ui.darkMode === true,
        showCosts: ui.showCosts === true,
        contentMaxWidth: ui.contentMaxWidth ?? 1280,
        describeExpanded: ui.describeExpanded !== false,
        activityOwnGens: ui.activityOwnGens !== false,
        activityReturning: ui.activityReturning !== false,
        activityMyFavorites: ui.activityMyFavorites !== false,
        activitySharedFavorites: ui.activitySharedFavorites !== false,
        activityRequestAlerts: ui.activityRequestAlerts !== false,
        activitySound: ui.activitySound === true,
        activityBrowserPopup: ui.activityBrowserPopup !== false,
        activityExpanded: ui.activityExpanded === true,
        activityLeft: ui.activityLeft ?? null,
        activityTop: ui.activityTop ?? null,
        activityWidth: ui.activityWidth ?? null,
        activityHeight: ui.activityHeight ?? null,
      },
      promptTools: {
        globalAppendText: "",
        claudeAdviceInstruction: storage.getItem("mic_claude_advice_instruction_v1") ||
          "Fix spelling and obvious typos. Improve organization only where needed, while preserving the meaning and useful detail.",
        splitInstruction: "",
        splitStyleNote: "",
        models: defaultPromptAssistantModels(),
        stage1AutoRender: false,
        splitPresets: [],
        rewritePresets: [],
        describeInstruction: "",
        describePresets: [],
        describeModels: [],
        describeVisualizers: ["gpt26-flare"],
        describeUseLayoutMap: false,
      },
      spelling: {
        enabled: storage.getItem("mic_mcphee_enabled") !== "false",
        customDictionary: json("mic_spellwell_custom_dict", []),
        ignoredWords: json("mic_spellwell_custom_dict:ignored", []),
        notRareWords: json("mic_spellwell_custom_dict:notrare", []),
        formality: storage.getItem("mic_mcphee_formality") || "standard",
        ruleOverrides: json("mic_mcphee_rule_overrides", {}),
      },
      inspirationLibrary: {
        custom: library.custom ?? [], favorites: library.favorites ?? [], recent: library.recent ?? [],
      },
      viewer: {
        compareWithInput: storage.getItem("imageViewerCompareInput") === "true",
        closeHandback: storage.getItem("imageViewerReturnSync") === "true",
      },
      videoAudio: { volume: audio.volume ?? 0.5, muted: audio.muted ?? false },
      costSummaryCollapsed: storage.getItem("multi-image-client.cost-summary-collapsed") === "true",
    };
  }

  // A first visit can start on the goal page before the composer writes its
  // complete document. Preserve legacy browser fields during that migration.
  function saveGeneratorPreferences(storage, preferences) {
    const stored = parseStored(storage.getItem(StorageKey));
    const document = stored || buildInitialDocument(storage);
    document.generatorPreferences = preferences;
    storage.setItem(StorageKey, JSON.stringify(document));
  }

  function readDarkMode(storage) {
    const stored = parseStored(storage.getItem(StorageKey));
    if (stored === null) return false;
    if (!stored.uiSettings || typeof stored.uiSettings !== "object" || Array.isArray(stored.uiSettings)) {
      throw new Error("stored personal configuration lacks uiSettings");
    }
    return stored.uiSettings.darkMode === true;
  }

  function saveDarkMode(storage, enabled) {
    if (typeof enabled !== "boolean") {
      throw new Error("darkMode must be true or false");
    }
    const stored = parseStored(storage.getItem(StorageKey));
    const document = stored || buildInitialDocument(storage);
    if (!document.uiSettings || typeof document.uiSettings !== "object" || Array.isArray(document.uiSettings)) {
      throw new Error("stored personal configuration lacks uiSettings");
    }
    document.uiSettings.darkMode = enabled;
    storage.setItem(StorageKey, JSON.stringify(document));
    return enabled;
  }

  function browserFields(fields) {
    assertRegistry(fields);
    return fields.filter((field) => field.scope !== "account").map((field) => field.name);
  }

  return Object.freeze({
    Format,
    Version,
    StorageKey,
    PromptAssistantModelSlots,
    defaultPromptAssistantModels,
    assertRegistry,
    build,
    normalize,
    parseStored,
    migrateVersion2,
    migrateVersion3,
    migrateVersion4,
    migrateVersion5,
    migrateVersion6,
    migrateVersion7,
    migrateVersion8,
    migrateVersion9,
    migrateVersion10,
    migrateVersion11,
    migrateVersion12,
    addVersion4DefaultKey,
    upgradeVersion10DefaultKeys,
    upgradeVersion13DefaultKeys,
    browserFields,
    saveGeneratorPreferences,
    readDarkMode,
    saveDarkMode,
  });
});
