// Browser test for Stage-1 text pipeline (Direct / Rewrite / Split multi-page),
// intermediate review tray with independent child-model pickers, and feed
// split-group round-trip controls.
// Reads the local server's configuration and history; every POST and fixture GET
// is answered here, so no provider call, job, or message leaves the test.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../MultiImageClient/Ui/wwwroot');
const base = 'http://127.0.0.1:5960/';
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="gold"/></svg>';
const defaultInstruction = 'The following prompt may be better served by having 2, 3, or more images. ' +
  'Please make a decision about that and return your recommendation.';
const reason = 'Twelve panels read better as three pages of four panels.';
const parts = [
  { title: 'Panels 1 to 4', prompt: 'Shared preface: ink and watercolor, bright daylight.\n\nPanels 1 to 4: the dog sees the sea.' },
  { title: 'Panels 5 to 8', prompt: 'Shared preface: ink and watercolor, bright daylight.\n\nPanels 5 to 8: the dog paddles out.' },
  { title: 'Panels 9 to 12', prompt: 'Shared preface: ink and watercolor, bright daylight.\n\nPanels 9 to 12: the dog rides a wave.' },
];
const altParts = [
  { title: 'Act 1: Shore', prompt: 'Bright daylight watercolor. Dog looks at waves.' },
  { title: 'Act 2: Surfing', prompt: 'Bright daylight watercolor. Dog rides crest.' },
];
const split = (index, exchangeId = 'fixture-exchange', groupId = 'fixturegrp1') => ({
  groupId, exchangeId, index, count: 3, title: parts[index - 1].title,
  model: 'claude-opus-5-5', modelLabel: 'Opus 5.5', reason,
});

(async () => {
  const browser = await chromium.launch({ headless: true });
  const state = {
    split: 'plan',
    jobs: 'ok',
    splitRequests: [],
    adviceRequests: [],
    jobRequests: [],
    splitGetRequests: [],
    cancelRequests: [],
    splitExchanges: new Map(),
    adviceExchanges: new Map(),
    dropNextSplitPolls: 0,
    held: [],
    jobSeq: 0,
  };
  try {
    const context = await browser.newContext({
      viewport: { width: 1400, height: 1000 },
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== new URL(base).origin) return route.abort();
      if (url.pathname === '/api/config' && request.method() === 'GET') {
        const response = await route.fetch();
        const json = await response.json();
        json.promptSplit = {
          available: true, availabilityProblem: null, key: 'manager-claude-opus-5-5',
          model: 'claude-opus-5-5', label: 'Opus 5.5',
          defaultInstruction, maxImages: 8, maxInstructionChars: 4000, maxStyleNoteChars: 2000,
          presets: [
            { id: 'default', name: 'Faithful split (default)', text: defaultInstruction },
            { id: 'story-8-pages', name: '8-page visual story (show, don\'t tell)', text: 'Develop this premise into an 8-page story with clear panels and dialogue.' },
          ],
        };
        json.claudeAdvice = {
          ...(json.claudeAdvice || {}),
          available: true,
          rewritePresets: [
            { id: 'default', name: 'Standard flesh-out (default)', text: '' },
            { id: 'story-page', name: 'Multi-panel story page (show, don\'t tell)', text: 'Turn this short premise into a rich single-page multi-panel visual story.' },
          ],
        };
        json.promptAssistantDefaults = {
          ...(json.promptAssistantDefaults || {}),
          advice: 'manager-claude-opus-5-5',
          fleshOutPrimary: 'manager-claude-opus-5-5',
          fleshOutSecondary: 'manager-claude-sonnet-5-5',
          condense: 'manager-claude-sonnet-5-5',
          split: 'manager-claude-opus-5-5',
          characterWriter: 'manager-claude-opus-5-5',
        };
        if (!Array.isArray(json.promptAssistantModels) || json.promptAssistantModels.filter(m => m.available).length < 2) {
          json.promptAssistantModels = [
            { key: 'manager-claude-opus-5-5', model: 'claude-opus-5-5', label: 'Opus 5.5', provider: 'anthropic', available: true, availabilityProblem: null },
            { key: 'manager-claude-sonnet-5-5', model: 'claude-sonnet-5-5', label: 'Sonnet 5.5', provider: 'anthropic', available: true, availabilityProblem: null },
            { key: 'manager-gemini-4-neon', model: 'gemini-4-neon', label: 'Gemini 4 Neon', provider: 'google', available: true, availabilityProblem: null },
          ];
        }
        return route.fulfill({ response, json });
      }
      if (url.pathname === '/api/prompt/split' && request.method() === 'POST') {
        const params = new URLSearchParams(request.postData() || '');
        state.splitRequests.push(params);
        const now = Date.now();
        const modelParam = params.get('model') || 'manager-claude-opus-5-5';
        const isSecond = modelParam !== 'manager-claude-opus-5-5' && modelParam !== 'claude-opus-5-5';
        if (state.split === 'hold') {
          const id = 'fixture-held';
          state.splitExchanges.set(id, {
            exchangeId: id,
            status: 'pending',
            model: 'claude-opus-5-5',
            modelKey: 'manager-claude-opus-5-5',
            modelLabel: 'Opus 5.5',
            sourcePrompt: params.get('prompt') || '',
            instruction: params.get('instruction') || defaultInstruction,
            styleNote: params.get('styleNote') || '',
            createdAtUnixMs: now,
            error: '',
            cancelled: false,
            imageCount: 0,
            reason: '',
            suggestedShape: null,
            images: [],
          });
          return route.fulfill({ status: 202, json: {
            exchangeId: id,
            status: 'pending',
            modelKey: 'manager-claude-opus-5-5',
            model: 'claude-opus-5-5',
            modelLabel: 'Opus 5.5',
            partBudget: 31000,
            createdAtUnixMs: now,
          } });
        }
        if (state.split === 'fail') {
          const id = 'fixture-failed';
          state.splitExchanges.set(id, {
            exchangeId: id,
            status: 'failed',
            model: 'claude-opus-5-5',
            modelKey: 'manager-claude-opus-5-5',
            modelLabel: 'Opus 5.5',
            sourcePrompt: params.get('prompt') || '',
            instruction: params.get('instruction') || defaultInstruction,
            styleNote: params.get('styleNote') || '',
            createdAtUnixMs: now,
            error: 'Opus 5.5 request failed: overloaded',
            cancelled: false,
            errorHint: 'Check the provider status page.',
            errorHintUrl: 'https://status.anthropic.com/',
            imageCount: 0,
            reason: '',
            suggestedShape: null,
            images: [],
          });
          return route.fulfill({ status: 202, json: {
            exchangeId: id,
            status: 'pending',
            modelKey: 'manager-claude-opus-5-5',
            model: 'claude-opus-5-5',
            modelLabel: 'Opus 5.5',
            partBudget: 31000,
            createdAtUnixMs: now,
          } });
        }
        const one = state.split === 'one';
        if (isSecond && !one) {
          const id = 'fixture-exchange-b';
          state.splitExchanges.set(id, {
            exchangeId: id,
            status: 'succeeded',
            modelKey: modelParam,
            model: modelParam,
            modelLabel: 'Alt Writer',
            sourcePrompt: params.get('prompt') || '',
            instruction: params.get('instruction') || defaultInstruction,
            styleNote: params.get('styleNote') || '',
            createdAtUnixMs: now,
            error: '',
            imageCount: 2,
            reason: 'Two clear acts fit two scenes.',
            suggestedShape: 'wide',
            images: altParts,
          });
          return route.fulfill({ status: 202, json: {
            exchangeId: id,
            status: 'pending',
            modelKey: modelParam,
            model: modelParam,
            modelLabel: 'Alt Writer',
            partBudget: 10000,
            createdAtUnixMs: now,
          } });
        }
        const id = 'fixture-exchange';
        state.splitExchanges.set(id, {
          exchangeId: id,
          status: 'succeeded',
          model: 'claude-opus-5-5',
          modelKey: 'manager-claude-opus-5-5',
          modelLabel: 'Opus 5.5',
          sourcePrompt: 'A twelve-panel comic about a dog learning to surf.',
          instruction: defaultInstruction,
          styleNote: 'Ink and watercolor.',
          createdAtUnixMs: now,
          error: '',
          imageCount: one ? 1 : 3,
          reason: one ? 'One clear scene fits one image.' : reason,
          suggestedShape: one ? 'auto' : 'portrait',
          images: one ? [] : parts,
        });
        return route.fulfill({ status: 202, json: {
          exchangeId: id,
          status: 'pending',
          modelKey: 'manager-claude-opus-5-5',
          model: 'claude-opus-5-5',
          modelLabel: 'Opus 5.5',
          partBudget: 31000,
          createdAtUnixMs: now,
        } });
      }
      const splitGetMatch = /^\/api\/prompt\/split\/([^/]+)$/.exec(url.pathname);
      if (splitGetMatch && request.method() === 'GET') {
        const id = decodeURIComponent(splitGetMatch[1]);
        if (url.search) state.splitGetRequests.push(url.search);
        if (!url.search && state.dropNextSplitPolls > 0) {
          state.dropNextSplitPolls -= 1;
          return route.abort('internetdisconnected');
        }
        const stored = state.splitExchanges.get(id);
        if (stored) return route.fulfill({ json: stored });
        if (id === 'fixture-exchange') {
          return route.fulfill({ json: {
            exchangeId: 'fixture-exchange',
            status: 'succeeded',
            model: 'claude-opus-5-5',
            modelKey: 'manager-claude-opus-5-5',
            modelLabel: 'Opus 5.5',
            sourcePrompt: 'A twelve-panel comic about a dog learning to surf.',
            instruction: defaultInstruction,
            styleNote: 'Ink and watercolor.',
            createdAtUnixMs: Date.now() - 5000,
            error: '',
            imageCount: 3,
            reason,
            suggestedShape: 'portrait',
            images: parts,
          } });
        }
        return route.fulfill({ status: 404, json: { error: `Split ${id} was not found.` } });
      }
      if (url.pathname === '/api/prompt/advice' && request.method() === 'POST') {
        const params = new URLSearchParams(request.postData() || '');
        state.adviceRequests.push(params);
        const id = 'fixture-rewrite-1';
        state.adviceExchanges.set(id, {
          exchangeId: id,
          status: 'succeeded',
          model: params.get('model') || 'claude-opus-5-5',
          modelKey: 'manager-claude-opus-5-5',
          modelLabel: 'Opus 5.5',
          sourcePrompt: params.get('prompt') || '',
          instruction: params.get('instruction') || '',
          resultPrompt: 'A crisp sunlit coastal comic about a Shiba Inu learning to surf.',
          replacement: 'A crisp sunlit coastal comic about a Shiba Inu learning to surf.',
          error: '',
          createdAtUnixMs: Date.now(),
        });
        return route.fulfill({ status: 202, json: {
          status: 'pending',
          model: params.get('model') || 'claude-opus-5-5',
          modelKey: 'manager-claude-opus-5-5',
          modelLabel: 'Opus 5.5',
          originalPrompt: params.get('prompt') || '',
          exchangeId: id,
          createdAtUnixMs: Date.now(),
        } });
      }
      const exCancelMatch = /^\/api\/prompt\/exchange\/([^/]+)\/cancel$/.exec(url.pathname);
      if (exCancelMatch && request.method() === 'POST') {
        const id = decodeURIComponent(exCancelMatch[1]);
        state.cancelRequests.push(id);
        const rec = state.splitExchanges.get(id) || state.adviceExchanges.get(id);
        if (rec && rec.status === 'pending') {
          rec.status = 'failed';
          rec.cancelled = true;
          rec.error = 'The split was cancelled before Opus 5.5 replied.';
        }
        return route.fulfill({ json: { exchangeId: id, cancelled: true, status: rec?.status || 'failed' } });
      }
      const exGetMatch = /^\/api\/prompt\/exchange\/([^/]+)$/.exec(url.pathname);
      if (exGetMatch && request.method() === 'GET') {
        const id = decodeURIComponent(exGetMatch[1]);
        const rec = state.adviceExchanges.get(id);
        if (!rec) return route.fulfill({ status: 404, json: { error: `Exchange ${id} was not found.` } });
        return route.fulfill({ json: rec });
      }
      if (url.pathname === '/api/jobs' && request.method() === 'POST') {
        const raw = request.postDataBuffer().toString('utf8');
        state.jobRequests.push(raw);
        if (state.jobs === 'busy') {
          return route.fulfill({ status: 503, json: {
            error: 'The UI queue has no room for 3 more jobs (64 pending jobs at most). Nothing was started. Try again after jobs finish.',
          } });
        }
        const hasSplit = raw.includes('name="splitExchangeId"');
        if (hasSplit) {
          const isFirstBatch = state.jobSeq === 0;
          state.jobSeq += 1;
          const groupId = isFirstBatch ? 'fixturegrp1' : `fixturegrp${state.jobSeq}`;
          const prefix = isFirstBatch ? 'splitfx' : `splitfx${state.jobSeq}_`;
          // Out of order on purpose: the feed must sort parts by index.
          return route.fulfill({ json: {
            jobs: [2, 3, 1].map(index => ({ id: `${prefix}${index}`, split: split(index, 'fixture-exchange', groupId) })),
            user: 'Fixture', originalUser: 'Fixture', ownerId: '',
          } });
        }
        state.jobSeq += 1;
        return route.fulfill({ json: {
          id: `plainfx${state.jobSeq}`,
          user: 'Fixture', originalUser: 'Fixture', ownerId: '',
        } });
      }
      if (url.pathname === '/api/generator-preferences' && request.method() === 'POST') return route.fulfill({ json: {} });
      if (url.pathname.startsWith('/fixture/')) return route.fulfill({ contentType: 'image/svg+xml', body: svg });
      if (request.method() !== 'GET') return route.fulfill({ status: 400, json: { error: 'Test request captured' } });
      const relative = url.pathname.slice(1) || 'index.html';
      const file = path.resolve(root, relative);
      if (file.startsWith(root + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
        return route.fulfill({ path: file });
      }
      return route.continue();
    });

    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.stack));
    const ready = async () => {
      await page.waitForFunction(() => generatorPreferences !== null && promptSplitConfig?.available === true);
      await page.evaluate(() => {
        const listed = key => allGeneratorInputs().some(input => input.value === key);
        const images = generators
          .filter(g => g.kind !== 'describe' && g.available && !g.requiresImage && listed(g.key))
          .slice(0, 3);
        if (images.length < 2) throw new Error('This test needs at least two available, listed image generators.');
        const describe = generators.find(g => g.kind === 'describe' && listed(g.key));
        for (const input of allGeneratorInputs()) {
          input.checked = images.slice(0, 2).some(g => g.key === input.value) || input.value === describe?.key;
          input.closest('.gen-toggle')?.classList.toggle('checked', input.checked);
        }
        window.fixtureImageKeys = images.slice(0, 2).map(g => g.key);
        window.fixtureImageLabels = fixtureImageKeys.map(genLabel);
        window.fixtureThirdKey = images[2]?.key || '';
        window.fixtureDescribeKey = describe?.key || '';
        usernameInput.value = 'Fixture';
        el('opt-n').value = '3';
        promptBox.value = 'A twelve-panel comic about a dog learning to surf.';
        promptBox.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };
    const openSplitStage = async () => {
      await page.locator('#prompt-split').click();
      await page.waitForFunction(() => !el('stage1-body').hidden && !el('stage1-split-fields').hidden);
    };

    await page.goto(base);
    await ready();
    assert.equal(await page.locator('#prompt-split').isEnabled(), true);
    assert.equal(await page.locator('#stage1-body').isHidden(), true);

    // Saved Stage-1 split text: unchanged default instruction stores as empty.
    await openSplitStage();
    assert.equal(await page.locator('#stage1-split-instruction').inputValue(), defaultInstruction);
    assert.equal(await page.locator('#stage1-split-style').inputValue(), '');
    await page.locator('#stage1-split-style').fill('Ink and watercolor, warm palette.');
    await page.reload();
    await ready();
    await openSplitStage();
    assert.equal(await page.locator('#stage1-split-style').inputValue(), 'Ink and watercolor, warm palette.');
    assert.deepEqual(await page.evaluate(() => {
      const { splitInstruction, splitStyleNote } = buildPersonalConfiguration().promptTools;
      return { splitInstruction, splitStyleNote };
    }), { splitInstruction: '', splitStyleNote: 'Ink and watercolor, warm palette.' });
    await page.locator('#stage1-split-instruction').fill('Split only when the panels cannot fit.');
    assert.equal(await page.evaluate(() => buildPersonalConfiguration().promptTools.splitInstruction),
      'Split only when the panels cannot fit.');
    await page.locator('#stage1-split-default').click();
    assert.equal(await page.locator('#stage1-split-instruction').inputValue(), defaultInstruction);
    assert.equal(await page.evaluate(() => buildPersonalConfiguration().promptTools.splitInstruction), '');

    // Portable configuration: round trip, version 4/6/7 migration, strict rejection.
    await page.evaluate(() => {
      const config = buildPersonalConfiguration();
      const normalized = normalizeImportedPersonalConfiguration(config);
      if (JSON.stringify(normalized.promptTools) !== JSON.stringify(config.promptTools)) throw Error('round trip');
      const stripPostV8 = (doc) => {
        delete doc.uiSettings.darkMode;
        delete doc.promptTools.describeInstruction;
        delete doc.promptTools.describePresets;
        delete doc.promptTools.describeModels;
        delete doc.promptTools.describeVisualizers;
        delete doc.promptTools.describeUseLayoutMap;
      };
      const old = structuredClone(config);
      old.version = 4;
      stripPostV8(old);
      delete old.promptTools.splitInstruction;
      delete old.promptTools.splitStyleNote;
      delete old.promptTools.models;
      delete old.promptTools.stage1AutoRender;
      delete old.promptTools.splitPresets;
      delete old.promptTools.rewritePresets;
      const migrated = normalizeImportedPersonalConfiguration(old).promptTools;
      if (migrated.splitInstruction !== '' || migrated.splitStyleNote !== '' || migrated.models.split !== '' || migrated.stage1AutoRender !== false || migrated.splitPresets.length !== 0 || migrated.rewritePresets.length !== 0) throw Error('migration');
      const v6 = structuredClone(config);
      v6.version = 6;
      stripPostV8(v6);
      delete v6.promptTools.stage1AutoRender;
      delete v6.promptTools.splitPresets;
      delete v6.promptTools.rewritePresets;
      const fromV6 = normalizeImportedPersonalConfiguration(v6).promptTools;
      if (fromV6.stage1AutoRender !== false || fromV6.splitPresets.length !== 0 || fromV6.rewritePresets.length !== 0) throw Error('v6 migration');
      const v7 = structuredClone(config);
      v7.version = 7;
      stripPostV8(v7);
      delete v7.promptTools.splitPresets;
      delete v7.promptTools.rewritePresets;
      const fromV7 = normalizeImportedPersonalConfiguration(v7).promptTools;
      if (fromV7.splitPresets.length !== 0 || fromV7.rewritePresets.length !== 0) throw Error('v7 migration');
      const changes = [
        c => { c.promptTools.splitInstruction = 42; },
        c => { c.promptTools.splitInstruction = 'x'.repeat(4001); },
        c => { c.promptTools.splitStyleNote = 'x'.repeat(2001); },
        c => { delete c.promptTools.splitStyleNote; },
        c => { delete c.promptTools.models; },
        c => { delete c.promptTools.stage1AutoRender; },
        c => { c.promptTools.stage1AutoRender = 'yes'; },
        c => { delete c.promptTools.splitPresets; },
        c => { delete c.promptTools.rewritePresets; },
        c => { c.promptTools.splitPresets = [{ name: '', text: 'x' }]; },
        c => { c.promptTools.splitPresets = [{ name: 'A', text: 'x' }, { name: 'a', text: 'y' }]; },
        c => { c.promptTools.rewritePresets = [{ name: 'A', text: 'x', extra: 1 }]; },
        c => { c.promptTools.models.advice = 'not-a-real-model'; },
        c => { c.promptTools.surprise = ''; },
        c => { c.version = 4; },
        c => { c.version = 9; },
      ];
      for (const change of changes) {
        const invalid = structuredClone(config);
        change(invalid);
        let rejected = false;
        try { normalizeImportedPersonalConfiguration(invalid); } catch { rejected = true; }
        if (!rejected) throw Error(`accepted: ${change}`);
      }
      const imported = structuredClone(config);
      imported.promptTools.splitInstruction = 'Imported instruction.';
      imported.promptTools.splitStyleNote = 'Imported style.';
      imported.promptTools.stage1AutoRender = true;
      imported.promptTools.splitPresets = [{ name: 'Imported Epic', text: 'Write an epic 8-page story.' }];
      imported.promptTools.rewritePresets = [{ name: 'Imported Rewrite', text: 'Make a dramatic comic sheet.' }];
      el('config-import-json').value = JSON.stringify(imported);
    });
    const reloaded = page.waitForEvent('framenavigated');
    await page.evaluate(() => { importPersonalConfiguration(); });
    await reloaded;
    await page.waitForLoadState('load');
    await ready();
    assert.deepEqual(await page.evaluate(() => ({ ...promptSplitSettings })),
      {
        instruction: 'Imported instruction.',
        styleNote: 'Imported style.',
        stage1AutoRender: true,
        splitPresets: [{ name: 'Imported Epic', text: 'Write an epic 8-page story.' }],
        rewritePresets: [{ name: 'Imported Rewrite', text: 'Make a dramatic comic sheet.' }],
        describeInstruction: '',
        describePresets: [],
        describeModels: [],
        describeVisualizers: ['gpt26-flare'],
        describeUseLayoutMap: false,
      });
    await openSplitStage();
    assert.equal(await page.locator('#stage1-split-instruction').inputValue(), 'Imported instruction.');
    assert.equal(await page.locator('#stage1-auto-render').isChecked(), true);

    // Built-in & personal presets for Split and Rewrite: select built-in, save custom, persist, delete.
    await page.locator('#stage1-split-preset').selectOption('builtin:story-8-pages');
    assert.match(await page.locator('#stage1-split-instruction').inputValue(), /8-page story/);
    await page.locator('#stage1-split-instruction').fill('My fearless 8-page heroine arc with vivid dialogue.');
    await page.locator('#stage1-split-preset-save').click();
    await page.locator('#stage1-split-preset-name').fill('Heroine 8-page');
    await page.locator('#stage1-split-preset-confirm').click();
    assert.equal(await page.locator('#stage1-split-preset-delete').isVisible(), true);
    assert.equal(await page.evaluate(() => promptSplitSettings.splitPresets.length), 2);
    // Delete the newly added personal preset and verify clean removal.
    await page.locator('#stage1-split-preset-delete').click();
    assert.equal(await page.evaluate(() => promptSplitSettings.splitPresets.length), 1);

    // Switch to Rewrite mode, verify built-in + imported personal presets work too.
    await page.locator('#stage1-bar button[data-stage1-mode="rewrite"]').click();
    await page.locator('#stage1-rewrite-preset').selectOption('builtin:story-page');
    assert.match(await page.locator('#stage1-rewrite-instruction').inputValue(), /single-page multi-panel/);
    await page.locator('#stage1-rewrite-preset').selectOption('personal:0');
    assert.equal(await page.locator('#stage1-rewrite-instruction').inputValue(), 'Make a dramatic comic sheet.');
    await page.locator('#stage1-rewrite-clear').click();
    assert.equal(await page.locator('#stage1-rewrite-instruction').inputValue(), '');

    // Return to Split mode and reset auto-render/defaults for the manual review assertions below.
    await openSplitStage();
    await page.locator('#stage1-auto-render').uncheck();
    assert.equal(await page.evaluate(() => promptSplitSettings.stage1AutoRender), false);
    await page.locator('#stage1-split-default').click();
    await page.locator('#stage1-split-style').fill('');

    // Splitting with zero image generators checked in composer succeeds (user picks child models on review card).
    await page.evaluate(() => { for (const input of allGeneratorInputs()) input.checked = false; });
    state.split = 'plan';
    await page.locator('#stage1-run').click();
    await page.waitForFunction(() => document.querySelectorAll('#stage1-results-list .stage1-card[data-status="ready"]').length === 1);
    assert.equal(state.splitRequests.at(-1).get('generators'), '');
    assert.equal(state.jobRequests.length, 0);
    assert.equal(await page.locator('.stage1-card .stage1-card-render').isDisabled(), true);
    await page.locator('.stage1-card .stage1-card-bail').click();
    assert.equal(await page.locator('#stage1-results').isHidden(), true);
    await ready();

    // Provider failure shows message + provider hint inside review card; Bail dismisses cleanly.
    state.split = 'fail';
    await page.locator('#stage1-run').click();
    await page.waitForFunction(() => document.querySelector('.stage1-card')?.dataset.status === 'error');
    const failText = await page.locator('.stage1-card .stage1-card-error').textContent();
    assert.match(failText, /Opus 5\.5 request failed: overloaded Check the provider status page\. status\.anthropic\.com/);
    assert.equal(state.jobRequests.length, 0);
    await page.locator('.stage1-card .stage1-card-bail').click();

    // One-image recommendation shows reason and optional Render unsplit; nothing auto-sent.
    state.split = 'one';
    await page.locator('#stage1-run').click();
    await page.waitForFunction(() => document.querySelector('.stage1-card')?.dataset.status === 'ready');
    assert.equal(await page.locator('.stage1-card .stage1-card-badge').textContent(), '1 image (no split)');
    assert.equal(await page.locator('.stage1-card .stage1-card-reason').textContent(), 'One clear scene fits one image.');
    assert.match(await page.locator('.stage1-card .stage1-card-render').textContent(), /Render unsplit/);
    assert.equal(state.jobRequests.length, 0);
    await page.locator('.stage1-card .stage1-card-bail').click();

    // Cancel while waiting: live timer shows, cancel stops without generating.
    state.split = 'hold';
    await page.locator('#stage1-run').click();
    await page.waitForFunction(() => document.querySelector('.stage1-card')?.dataset.status === 'running');
    assert.match(await page.locator('.stage1-card .stage1-card-badge').textContent(), /Planning… \d+ s/);
    await page.locator('.stage1-card .stage1-card-cancel').click();
    await page.waitForFunction(() => document.querySelector('.stage1-card')?.dataset.status === 'cancelled');
    assert.equal(state.jobRequests.length, 0);
    await page.locator('.stage1-card .stage1-card-bail').click();

    // Multi-writer parallel split (2 text models) -> 2 independent review cards!
    // User bails on Model 2 and renders Model 1 (testing 503 retry + second child-model render).
    state.split = 'plan';
    state.jobs = 'busy';
    await page.locator('#stage1-split-style').fill('Ink and watercolor.');
    await page.locator('#stage1-add-writer').click();
    assert.equal(await page.locator('#stage1-writer-chips .stage1-writer-chip').count(), 2);
    assert.equal(await page.locator('#stage1-run').textContent(), 'Split with 2 models');
    await page.locator('#stage1-run').click();
    await page.waitForFunction(() => document.querySelectorAll('#stage1-results-list .stage1-card[data-status="ready"]').length === 2);
    assert.equal(state.jobRequests.length, 0); // Intermediate step: NOTHING generated automatically!

    // Screenshot the Stage-1 bar + 2-card review tray before bailing on the 2nd card.
    await page.locator('#stage1-bar').screenshot({ path: '/tmp/stage1-bar.png' });
    await page.locator('#stage1-results').screenshot({ path: '/tmp/stage1-results.png' });

    const card1 = page.locator('#stage1-results-list .stage1-card').nth(0);
    const card2 = page.locator('#stage1-results-list .stage1-card').nth(1);
    assert.equal(await card1.locator('.stage1-card-badge').textContent(), '3 parts');
    assert.equal(await card2.locator('.stage1-card-badge').textContent(), '2 parts');
    // Series AR dropdown defaults to each splitter's suggested shape when composer AR is auto.
    assert.equal(state.splitRequests.at(-1).get('shape'), 'auto');
    assert.equal(await card1.locator('.stage1-series-ar-select').inputValue(), 'portrait');
    assert.match(await card1.locator('.stage1-series-ar-note').textContent(), /applies to all pages/);
    assert.equal(await card2.locator('.stage1-series-ar-select').inputValue(), 'wide');

    // Bail on Card 2 independently while keeping Card 1 intact.
    await card2.locator('.stage1-card-bail').click();
    assert.equal(await page.locator('#stage1-results-list .stage1-card').count(), 1);

    // Stage-1 split review card: copy all pages grabs every page in one formatted block.
    const expectedCopyBlock = parts
      .map((p, idx) => `Page ${idx + 1} (${p.title}):\n${p.prompt}`)
      .join('\n\n');
    await card1.locator('.stage1-card-copy-all').click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), expectedCopyBlock);
    assert.match(await card1.locator('.stage1-card-action-status').textContent(), /Copied all 3 pages/);

    // Render Card 1 -> 503 busy error stays on card; retry sends identical splitExchangeId request with suggested shape=portrait.
    const imageKeys = await page.evaluate(() => fixtureImageKeys.join(','));
    await card1.locator('.stage1-card-render').click();
    await page.waitForFunction(() => document.querySelector('.stage1-card-action-status')?.dataset.mode === 'error');
    assert.match(await card1.locator('.stage1-card-action-status').textContent(), /The UI queue has no room/);
    state.jobs = 'ok';
    await card1.locator('.stage1-card-render').click();
    await page.waitForFunction(() => document.querySelector('.stage1-card-action-status')?.dataset.mode === 'done');
    assert.equal(state.jobRequests.length, 2);
    const withoutBoundary = body => body.replaceAll(/-+WebKitFormBoundary\w+/g, '--boundary');
    assert.equal(withoutBoundary(state.jobRequests[0]), withoutBoundary(state.jobRequests[1]));
    const form = state.jobRequests[1];
    const field = name => (new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)\\r\\n`).exec(form) || [])[1];
    assert.equal(field('n'), '1');
    assert.equal(field('shape'), 'portrait');
    assert.equal(field('splitExchangeId'), 'fixture-exchange');
    assert.equal(field('generators'), imageKeys);
    assert.equal(field('prompt'), 'A twelve-panel comic about a dog learning to surf.');
    assert.equal(field('condensedPrompts'), undefined);
    assert.equal(field('sketchComposer'), undefined);

    // Card 1 stays open so user can pick different child models and override Series AR to auto at $0 LLM cost!
    const splitsBeforeRerender = state.splitRequests.length;
    await card1.locator('.stage1-series-ar-select').selectOption('auto');
    assert.match(await card1.locator('.stage1-series-ar-note').textContent(), /picks per page/);
    await card1.locator('.stage1-child-quick button', { hasText: 'none' }).click();
    assert.equal(await card1.locator('.stage1-card-render').isDisabled(), true);
    const firstKey = await page.evaluate(() => fixtureImageKeys[0]);
    await card1.locator(`.stage1-gen-pill input[value="${firstKey}"]`).check();
    assert.equal(await card1.locator('.stage1-card-render').textContent(), 'Render 3 parts × 1 model');
    await card1.locator('.stage1-card-render').click();
    await page.waitForFunction(() => !!document.querySelector('#jobs > .split-group[data-split-group="fixturegrp2"]'));
    assert.equal(state.splitRequests.length, splitsBeforeRerender); // Zero extra LLM split calls!
    const rerenderField = name => (new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)\\r\\n`).exec(state.jobRequests.at(-1)) || [])[1];
    assert.equal(rerenderField('shape'), 'auto');
    // Remove the second render group so layout tests target fixturegrp1 cleanly.
    await page.evaluate(() => {
      document.querySelector('#jobs > .split-group[data-split-group="fixturegrp2"]')?.remove();
    });
    await card1.locator('.stage1-card-bail').click();

    // Stage-1 Rewrite mode: runs through /api/prompt/advice into a review card with editable text + Use in prompt.
    await page.locator('#stage1-modes button[data-stage1-mode="rewrite"]').click();
    await page.locator('#stage1-rewrite-instruction').fill('Make it brighter and punchier.');
    await page.locator('#stage1-run').click();
    await page.waitForFunction(() => document.querySelector('.stage1-card[data-kind="rewrite"]')?.dataset.status === 'ready');
    assert.equal(state.adviceRequests.at(-1).get('instruction'), 'Make it brighter and punchier.');
    const rewriteCard = page.locator('.stage1-card[data-kind="rewrite"]');
    assert.equal(await rewriteCard.locator('.stage1-rewrite-text').inputValue(),
      'A crisp sunlit coastal comic about a Shiba Inu learning to surf.');
    await rewriteCard.locator('.stage1-card-use-prompt').click();
    assert.equal(await page.locator('#prompt').inputValue(),
      'A crisp sunlit coastal comic about a Shiba Inu learning to surf.');
    await rewriteCard.locator('.stage1-card-bail').click();
    await page.locator('#stage1-modes button[data-stage1-mode="direct"]').click();

    // Feed split-group round-trip controls on fixturegrp1:
    // 1) source prompt disclosure (lazy GET)
    const group = page.locator('#jobs > .split-group[data-split-group="fixturegrp1"]');
    assert.equal(await group.locator('h3').textContent(), 'Opus 5.5 split one prompt into 3 images');
    assert.equal(await group.locator('.split-group-reason').textContent(), reason);
    await group.locator('.split-group-source-btn').click();
    await page.waitForFunction(() => !document.querySelector('.split-group[data-split-group="fixturegrp1"] .split-group-source-panel').hidden);
    assert.equal(state.splitGetRequests.length, 1);
    assert.match(await group.locator('.split-group-source-panel').textContent(), /A twelve-panel comic about a dog learning to surf\./);
    assert.match(await group.locator('.split-group-source-panel').textContent(), /Ink and watercolor\./);
    await group.locator('.split-group-source-btn').click();
    assert.equal(await group.locator('.split-group-source-panel').isHidden(), true);

    // 2) set source active restores the unsplit source prompt into #prompt.
    await group.locator('.split-group-set-source').click();
    assert.equal(await page.locator('#prompt').inputValue(), 'A twelve-panel comic about a dog learning to surf.');

    // 3) re-split loads source prompt + instruction + style note into Stage-1 Split mode.
    await group.locator('.split-group-resplit').click();
    await page.waitForFunction(() => !el('stage1-body').hidden && !el('stage1-split-fields').hidden);
    assert.equal(await page.locator('#stage1-split-style').inputValue(), 'Ink and watercolor.');
    await page.locator('#stage1-modes button[data-stage1-mode="direct"]').click();

    // 4) re-render plan opens a ready-to-render card in #stage1-results at $0 LLM cost.
    const splitsBeforePlanCard = state.splitRequests.length;
    await group.locator('.split-group-rerender').click();
    await page.waitForFunction(() => document.querySelectorAll('#stage1-results-list .stage1-card[data-status="ready"]').length === 1);
    assert.equal(state.splitRequests.length, splitsBeforePlanCard);
    await page.locator('#stage1-results-list .stage1-card .stage1-card-bail').click();

    // Verify feed group parts, order, and replayed announcement idempotence.
    const cards = group.locator('.split-group-parts > .job');
    assert.deepEqual(await cards.evaluateAll(nodes => nodes.map(node => node.dataset.jobId)), ['splitfx1', 'splitfx2', 'splitfx3']);
    assert.deepEqual(await cards.locator('.job-split-part').allTextContents(),
      ['part 1 of 3 · Panels 1 to 4', 'part 2 of 3 · Panels 5 to 8', 'part 3 of 3 · Panels 9 to 12']);
    assert.deepEqual(await cards.locator('.job-prompt').allTextContents(), parts.map(part => part.prompt));
    assert.equal(await page.evaluate(() => ['splitfx1', 'splitfx2', 'splitfx3'].every(id => ownedJobIds.has(id))), true);

    await page.evaluate(() => addJobCard('splitfx2', 'ignored', fixtureImageKeys, false, Date.now(), 0, {
      user: 'Fixture', split: { groupId: 'fixturegrp1', exchangeId: 'fixture-exchange', index: 2, count: 3,
        title: 'Panels 5 to 8', model: 'claude-opus-5-5', modelLabel: 'Opus 5.5', reason: 'ignored' },
    }));
    assert.equal(await cards.count(), 3);

    // Each image generator gets one row: its heading, then its parts in part order.
    const [keyA, keyB] = await page.evaluate(() => fixtureImageKeys);
    const [labelA, labelB] = await page.evaluate(() => fixtureImageLabels);
    const makers = group.locator('.split-maker');
    assert.deepEqual(await makers.evaluateAll(nodes => nodes.map(node => node.dataset.gen)), [keyA, keyB]);
    assert.deepEqual(await makers.allTextContents(), [labelA, labelB]);
    for (const key of [keyA, keyB]) {
      assert.deepEqual(await group.locator(`.cell[data-gen="${key}"] .cell-part`).allTextContents(),
        ['part 1', 'part 2', 'part 3']);
    }

    // Generator A returns two images for part 1; every other cell returns one.
    await page.evaluate(() => {
      for (const id of ['splitfx1', 'splitfx2', 'splitfx3']) {
        for (const gen of fixtureImageKeys) {
          const count = id === 'splitfx1' && gen === fixtureImageKeys[0] ? 2 : 1;
          applyJobEvent(id, el(`job-${id}`), {
            type: 'gen-result', gen, ok: true, size: '800x600', cost: 0, ms: 1000,
            images: Array.from({ length: count }, (_, n) => `fixture/${id}-${gen}-${n}.svg`),
          });
        }
      }
    });

    const layout = () => page.evaluate(keys => {
      const box = node => {
        const rect = node.getBoundingClientRect();
        return { left: Math.round(rect.left), top: Math.round(rect.top), bottom: Math.round(rect.bottom) };
      };
      const grid = document.querySelector('.split-group[data-split-group="fixturegrp1"] .split-group-parts');
      const ids = ['splitfx1', 'splitfx2', 'splitfx3'];
      return {
        heads: ids.map(id => box(el(`job-${id}`).querySelector('.split-part-head'))),
        makers: keys.map(key => box(grid.querySelector(`.split-maker[data-gen="${key}"]`))),
        rows: keys.map(key => ids.map(id => box(el(`job-${id}`).querySelector(`.cell[data-gen="${key}"]`)))),
      };
    }, [keyA, keyB]);
    const waitForColumns = columns => page.waitForFunction(value =>
      document.querySelector('.split-group[data-split-group="fixturegrp1"] .split-group-parts').dataset.columns === value,
    String(columns));

    // Wide screen: the part heads share one line, and each generator row puts part i under head i.
    await waitForColumns(3);
    const wide = await layout();
    assert.ok(wide.heads.every(head => head.top === wide.heads[0].top), JSON.stringify(wide.heads));
    assert.ok(wide.heads[0].left < wide.heads[1].left && wide.heads[1].left < wide.heads[2].left);
    let above = Math.max(...wide.heads.map(head => head.bottom));
    for (const [index, row] of wide.rows.entries()) {
      assert.ok(wide.makers[index].top >= above, `generator ${index + 1} heading sits below the line above it`);
      assert.ok(row.every(cell => cell.top === row[0].top && cell.top >= wide.makers[index].bottom), JSON.stringify(row));
      assert.deepEqual(row.map(cell => cell.left), wide.heads.map(head => head.left));
      above = Math.max(...row.map(cell => cell.bottom));
    }

    // Narrower screen: two columns, so part 3 wraps under part 1 in every row.
    await page.setViewportSize({ width: 760, height: 1000 });
    await waitForColumns(2);
    const medium = await layout();
    assert.equal(medium.heads[1].top, medium.heads[0].top);
    assert.equal(medium.heads[2].left, medium.heads[0].left);
    assert.ok(medium.heads[2].top >= medium.heads[0].bottom);
    above = Math.max(...medium.heads.map(head => head.bottom));
    for (const [index, row] of medium.rows.entries()) {
      assert.ok(medium.makers[index].top >= above, `generator ${index + 1} heading sits below the line above it`);
      assert.equal(row[1].top, row[0].top);
      assert.equal(row[2].left, row[0].left);
      assert.ok(row[2].top >= row[0].bottom, JSON.stringify(row));
      above = Math.max(...row.map(cell => cell.bottom));
    }

    // Phone: one column; the part heads stack, then each generator's parts in order.
    await page.setViewportSize({ width: 390, height: 900 });
    await waitForColumns(1);
    const narrow = await layout();
    const stack = [...narrow.heads, narrow.makers[0], ...narrow.rows[0], narrow.makers[1], ...narrow.rows[1]];
    for (let index = 1; index < stack.length; index++) {
      assert.ok(stack[index].top >= stack[index - 1].bottom, `stacked item ${index} sits below item ${index - 1}`);
    }
    await page.setViewportSize({ width: 1400, height: 1000 });
    await waitForColumns(3);

    // The viewer walks generator A's parts in order, then generator B's.
    const viewerShows = (label, part) => page.waitForFunction(text =>
      el('image-viewer-generator').textContent === text, `${label} · ${part}`);
    const viewerItem = () => page.evaluate(() =>
      `${imageViewerState.jobId} ${imageViewerState.generator} ${imageViewerState.imageIndex}`);
    await page.locator(`#job-splitfx2 .cell[data-gen="${keyA}"] a[data-viewer-image="true"]`).click();
    await viewerShows(labelA, 'part 2 of 3 · Panels 5 to 8');
    await page.keyboard.press('ArrowRight');
    await viewerShows(labelA, 'part 3 of 3 · Panels 9 to 12');
    await page.keyboard.press('ArrowRight');
    await viewerShows(labelB, 'part 1 of 3 · Panels 1 to 4');
    await page.keyboard.press('ArrowLeft');
    await viewerShows(labelA, 'part 3 of 3 · Panels 9 to 12');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await viewerShows(labelA, 'part 1 of 3 · Panels 1 to 4');
    assert.equal(await viewerItem(), `splitfx1 ${keyA} 1`);
    await page.keyboard.press('Control+ArrowRight');
    await viewerShows(labelA, 'part 2 of 3 · Panels 5 to 8');
    await page.keyboard.press('Control+ArrowLeft');
    await viewerShows(labelA, 'part 1 of 3 · Panels 1 to 4');
    assert.equal(await viewerItem(), `splitfx1 ${keyA} 0`);
    await page.keyboard.press('Escape');

    // A hidden part leaves its column empty; the viewer skips it.
    await page.evaluate(() => el('job-splitfx2').classList.add('night-hidden'));
    const filtered = await layout();
    for (const [index, row] of filtered.rows.entries()) {
      assert.equal(row[0].left, wide.rows[index][0].left);
      assert.equal(row[2].left, wide.rows[index][2].left);
      assert.equal(row[2].top, row[0].top);
    }
    assert.deepEqual(await page.evaluate(() => getImageViewerPrompts()
      .filter(prompt => prompt.jobId.startsWith('splitfx'))
      .map(prompt => `${prompt.jobId} ${prompt.items.map(item => `${item.generator}#${item.imageIndex}`).join(',')}`)),
    [`splitfx1 ${keyA}#0,${keyA}#1`, `splitfx3 ${keyA}#0`, `splitfx1 ${keyB}#0`, `splitfx3 ${keyB}#0`]);
    await page.evaluate(() => el('job-splitfx2').classList.remove('night-hidden'));

    // A group whose parts are all filtered out disappears with them.
    await page.evaluate(() => {
      for (const id of ['splitfx1', 'splitfx2', 'splitfx3']) el(`job-${id}`).classList.add('night-hidden');
    });
    assert.equal(await group.evaluate(node => getComputedStyle(node).display), 'none');
    await page.evaluate(() => el('job-splitfx2').classList.remove('night-hidden'));
    assert.equal(await group.evaluate(node => getComputedStyle(node).display), 'flex');
    await page.evaluate(() => {
      for (const id of ['splitfx1', 'splitfx3']) el(`job-${id}`).classList.remove('night-hidden');
    });

    // Feed split-group copy all pages button copies every page in page order.
    await page.evaluate(() => navigator.clipboard.writeText('cleared'));
    await group.locator('.split-group-copy-all').click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), expectedCopyBlock);
    assert.equal(await group.locator('.split-group-copy-note').textContent(), 'copied 3 pages');

    // Series contact-sheet links stay hidden until all parts finish, then appear on the group
    // header and inline on each generator heading; hiding an image hides the links again.
    assert.equal(await group.locator('.split-group-sheet-full').isHidden(), true);
    assert.equal(await group.locator('.split-group-sheet-notext').isHidden(), true);
    assert.equal(await group.locator('.split-maker-sheets').count(), 0);
    await page.evaluate(() => {
      for (const id of ['splitfx1', 'splitfx2', 'splitfx3']) {
        applyJobEvent(id, el(`job-${id}`), { type: 'job-done' });
      }
    });
    assert.equal(await group.locator('.split-group-sheet-full').isHidden(), false);
    assert.equal(await group.locator('.split-group-sheet-notext').isHidden(), false);
    assert.match(await group.locator('.split-group-sheet-full').getAttribute('href'),
      /api\/split-groups\/fixturegrp1\/contact-sheet\?text=full$/);
    assert.match(await group.locator('.split-group-sheet-notext').getAttribute('href'),
      /api\/split-groups\/fixturegrp1\/contact-sheet\?text=none$/);
    assert.equal(await group.locator('.split-maker-sheets').count(), 2);
    assert.match(await group.locator(`.split-maker[data-gen="${keyA}"] .split-maker-sheet-full`).getAttribute('href'),
      new RegExp(`api/split-groups/fixturegrp1/contact-sheet\\?text=full&gen=${encodeURIComponent(keyA)}$`));
    assert.match(await group.locator(`.split-maker[data-gen="${keyB}"] .split-maker-sheet-notext`).getAttribute('href'),
      new RegExp(`api/split-groups/fixturegrp1/contact-sheet\\?text=none&gen=${encodeURIComponent(keyB)}$`));
    await page.evaluate((gen) => {
      hiddenImageKeys.add(`splitfx1|${gen}|0`);
      refreshSplitGroupSheets(document.querySelector('.split-group[data-split-group="fixturegrp1"]'));
    }, keyA);
    assert.equal(await group.locator('.split-group-sheet-full').isHidden(), true);
    assert.equal(await group.locator('.split-maker-sheets').count(), 0);
    await page.evaluate((gen) => {
      hiddenImageKeys.delete(`splitfx1|${gen}|0`);
      refreshSplitGroupSheets(document.querySelector('.split-group[data-split-group="fixturegrp1"]'));
    }, keyA);
    assert.equal(await group.locator('.split-group-sheet-full').isHidden(), false);
    assert.equal(await group.locator('.split-maker-sheets').count(), 2);

    // Direct #prompt-field-actions: copy, select all, clear, undo clear, paste, undo paste.
    await page.locator('#prompt').fill('First prompt draft for mobile copy-paste check.');
    assert.equal(await page.locator('#prompt-copy').isDisabled(), false);
    assert.equal(await page.locator('#prompt-select-all').isDisabled(), false);
    assert.equal(await page.locator('#prompt-clear').isDisabled(), false);
    assert.equal(await page.locator('#prompt-field-undo').isHidden(), true);

    await page.locator('#prompt-copy').click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()),
      'First prompt draft for mobile copy-paste check.');

    await page.locator('#prompt-select-all').click();
    const sel = await page.evaluate(() => [el('prompt').selectionStart, el('prompt').selectionEnd]);
    assert.deepEqual(sel, [0, 'First prompt draft for mobile copy-paste check.'.length]);

    await page.locator('#prompt-clear').click();
    assert.equal(await page.locator('#prompt').inputValue(), '');
    assert.equal(await page.locator('#prompt-clear').isDisabled(), true);
    assert.equal(await page.locator('#prompt-copy').isDisabled(), true);
    assert.equal(await page.locator('#prompt-field-undo').isHidden(), false);
    assert.equal(await page.locator('#prompt-field-undo').textContent(), 'undo clear');

    await page.locator('#prompt-field-undo').click();
    assert.equal(await page.locator('#prompt').inputValue(),
      'First prompt draft for mobile copy-paste check.');
    assert.equal(await page.locator('#prompt-field-undo').isHidden(), true);

    await page.evaluate(() => navigator.clipboard.writeText(' Second sentence.'));
    await page.evaluate(() => {
      const box = el('prompt');
      box.setSelectionRange(box.value.length, box.value.length);
    });
    await page.locator('#prompt-paste').click();
    await page.waitForFunction(() => el('prompt-field-status').textContent === 'pasted'
      || el('prompt-field-status').classList.contains('err'));
    assert.equal(await page.locator('#prompt-field-status').textContent(), 'pasted');
    assert.equal(await page.locator('#prompt').inputValue(),
      'First prompt draft for mobile copy-paste check. Second sentence.');
    assert.equal(await page.locator('#prompt-field-undo').textContent(), 'undo paste');
    await page.locator('#prompt-field-undo').click();
    assert.equal(await page.locator('#prompt').inputValue(),
      'First prompt draft for mobile copy-paste check.');
    assert.equal(await page.locator('#prompt-field-undo').isHidden(), true);

    // Phone width check: #prompt-field-actions fits inside viewport without horizontal overflow.
    await page.setViewportSize({ width: 390, height: 900 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const phoneOverflow = await page.evaluate(() => {
      const bar = el('prompt-field-actions').getBoundingClientRect();
      return { overflowX: document.documentElement.scrollWidth - window.innerWidth, barRight: Math.round(bar.right) };
    });
    assert.ok(phoneOverflow.overflowX <= 1, JSON.stringify(phoneOverflow));
    assert.ok(phoneOverflow.barRight <= 390, JSON.stringify(phoneOverflow));
    await page.setViewportSize({ width: 1400, height: 1000 });
    await waitForColumns(3);

    const groupBox = await page.evaluate(() => {
      const header = document.querySelector('body > header').getBoundingClientRect().bottom;
      const node = document.querySelector('.split-group[data-split-group="fixturegrp1"]');
      window.scrollTo(0, node.getBoundingClientRect().top + window.scrollY - header - 12);
      const box = node.getBoundingClientRect();
      return { x: box.left, y: box.top, width: box.width, height: Math.min(box.height, window.innerHeight - box.top) };
    });
    await page.screenshot({ path: '/tmp/prompt-split-group.png', clip: groupBox });

    // Direct auto-render (Split multi-page and Rewrite) + duplicate in-flight guard + cancel running.
    await page.locator('[data-stage1-mode="split"]').click();
    await page.locator('#stage1-auto-render').check();
    assert.equal(await page.evaluate(() => promptSplitSettings.stage1AutoRender), true);

    // Zero checked image models fails closed before any split call.
    await page.evaluate(() => {
      for (const input of allGeneratorInputs()) input.checked = false;
      updateGeneratorCount();
    });
    const splitCallsBeforeGuard = state.splitRequests.length;
    await page.locator('#stage1-run').click();
    assert.equal(state.splitRequests.length, splitCallsBeforeGuard);
    assert.match(await page.locator('#stage1-error').textContent(), /Select at least one image model/i);

    // Select one available image model and verify button shows live render count.
    await page.evaluate(() => {
      const first = allGeneratorInputs().find((input) => input.dataset.kind !== 'describe' && !input.disabled);
      if (first) first.checked = true;
      updateGeneratorCount();
    });
    assert.match(await page.locator('#stage1-run').textContent(), /& render \(1\)/);

    // Hold split to verify duplicate in-flight guard and tray "cancel running" -> explicit server cancel.
    state.split = 'hold';
    await page.locator('#prompt').fill('Story for auto-render and duplicate guard.');
    const splitsBeforeHold = state.splitRequests.length;
    const cancelsBeforeHold = state.cancelRequests.length;
    await page.locator('#stage1-run').click();
    await page.waitForFunction(() => document.querySelectorAll('#stage1-results-list .stage1-card[data-status="running"]').length === 1);
    assert.equal(await page.locator('#stage1-results-cancel-running').isVisible(), true);
    // Clicking Run again on the exact same prompt must NOT fire a duplicate request.
    await page.locator('#stage1-run').click();
    assert.equal(state.splitRequests.length, splitsBeforeHold + 1);
    assert.match(await page.locator('#stage1-error').textContent(), /already running/i);
    await page.locator('#stage1-results-cancel-running').click();
    await page.waitForFunction(() => document.querySelectorAll('#stage1-results-list .stage1-card[data-status="running"]').length === 0);
    assert.equal(await page.locator('#stage1-results-cancel-running').isHidden(), true);
    assert.equal(state.cancelRequests.length, cancelsBeforeHold + 1);
    assert.equal(state.cancelRequests.at(-1), 'fixture-held');
    await page.locator('#stage1-results-clear').click();
    state.held.length = 0;

    // Mobile disconnect resilience: two dropped GET polls show Reconnecting… then finish cleanly when network returns.
    state.split = 'plan';
    state.dropNextSplitPolls = 2;
    await page.locator('#stage1-auto-render').uncheck();
    await page.locator('#stage1-run').click();
    await page.waitForFunction(() => {
      const badge = document.querySelector('#stage1-results-list .stage1-card[data-status="running"] .stage1-card-badge');
      return badge && /Reconnecting…/.test(badge.textContent || '');
    });
    await page.waitForFunction(() => document.querySelectorAll('#stage1-results-list .stage1-card[data-status="ready"]').length === 1, { timeout: 10000 });
    await page.locator('#stage1-results-clear').click();

    // Reload resilience: a running split persisted in sessionStorage resumes polling after reload and finishes.
    state.split = 'hold';
    await page.locator('#stage1-run').click();
    await page.waitForFunction(() => document.querySelectorAll('#stage1-results-list .stage1-card[data-status="running"]').length === 1);
    await page.reload();
    await ready();
    await page.waitForFunction(() => document.querySelectorAll('#stage1-results-list .stage1-card[data-status="running"]').length === 1);
    const heldRecord = state.splitExchanges.get('fixture-held');
    heldRecord.status = 'succeeded';
    heldRecord.imageCount = 3;
    heldRecord.reason = reason;
    heldRecord.suggestedShape = 'portrait';
    heldRecord.images = parts;
    await page.waitForFunction(() => document.querySelectorAll('#stage1-results-list .stage1-card[data-status="ready"]').length === 1, { timeout: 10000 });
    await page.locator('#stage1-results-clear').click();
    await page.locator('#stage1-modes button[data-stage1-mode="split"]').click();
    await page.locator('#stage1-auto-render').check();
    await page.locator('#prompt').fill('Story for auto-render and duplicate guard.');

    // Auto-render Split multi-page: submits pages to /api/jobs automatically with splitter's suggested shape (portrait).
    state.split = 'plan';
    await page.locator('#opt-shape').selectOption('auto');
    const jobsBeforeAutoSplit = state.jobRequests.length;
    await page.locator('#stage1-run').click();
    await page.waitForFunction((n) => window.__stage1AutoSplitCheck ? true : document.querySelectorAll('#stage1-results-list .stage1-card[data-status="ready"]').length === 1, jobsBeforeAutoSplit);
    await page.waitForFunction(() => {
      const status = document.querySelector('#stage1-results-list .stage1-card .stage1-card-action-status');
      return status && !status.hidden && /Auto-started 3 jobs/i.test(status.textContent || '');
    });
    assert.equal(state.jobRequests.length, jobsBeforeAutoSplit + 1);
    assert.match(state.jobRequests.at(-1), /name="splitExchangeId"/);
    assert.match(state.jobRequests.at(-1), /name="shape"\r\n\r\nportrait\r\n/);
    await page.locator('#stage1-results-clear').click();

    // Explicit composer output AR (landscape) always wins over the splitter's suggestedShape (portrait).
    await page.locator('#stage1-auto-render').uncheck();
    await page.locator('#opt-shape').selectOption('landscape');
    await page.locator('#stage1-run').click();
    await page.waitForFunction(() => document.querySelectorAll('#stage1-results-list .stage1-card[data-status="ready"]').length === 1);
    assert.equal(state.splitRequests.at(-1).get('shape'), 'landscape');
    const explicitCard = page.locator('#stage1-results-list .stage1-card').first();
    assert.equal(await explicitCard.locator('.stage1-series-ar-select').inputValue(), 'landscape');
    assert.match(await explicitCard.locator('.stage1-series-ar-note').textContent(), /from composer \(model suggested portrait 2:3\)/);
    await page.locator('#stage1-results-clear').click();

    // Attached input image + composer auto keeps "auto" (match input image), ignoring suggestedShape.
    await page.locator('#opt-shape').selectOption('auto');
    await page.evaluate(() => {
      const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+1f8AAAAASUVORK5CYII='), c => c.charCodeAt(0));
      setImagesFromBlobs([new Blob([bytes], { type: 'image/png' })]);
    });
    await page.locator('#stage1-run').click();
    await page.waitForFunction(() => document.querySelectorAll('#stage1-results-list .stage1-card[data-status="ready"]').length === 1);
    assert.equal(state.splitRequests.at(-1).get('imageAttached'), 'true');
    const attachedCard = page.locator('#stage1-results-list .stage1-card').first();
    assert.equal(await attachedCard.locator('.stage1-series-ar-select').inputValue(), 'auto');
    assert.match(await attachedCard.locator('.stage1-series-ar-note').textContent(), /matches attached image/);
    await page.evaluate(() => clearImage());
    await page.locator('#stage1-results-clear').click();

    // Auto-render Rewrite: submits rewritten prompt to /api/jobs automatically with zero intermediate click.
    await page.locator('#stage1-auto-render').check();
    await page.locator('[data-stage1-mode="rewrite"]').click();
    const jobsBeforeAutoRewrite = state.jobRequests.length;
    await page.locator('#stage1-run').click();
    await page.waitForFunction(() => {
      const statuses = [...document.querySelectorAll('#stage1-results-list .stage1-card[data-kind="rewrite"] .stage1-card-action-status')];
      return statuses.some((s) => !s.hidden && /Auto-started job/i.test(s.textContent || ''));
    });
    assert.equal(state.jobRequests.length, jobsBeforeAutoRewrite + 1);
    assert.match(state.jobRequests.at(-1), /Shiba Inu learning to surf/);
    await page.locator('#stage1-auto-render').uncheck();
    await page.locator('#stage1-results-clear').click();

    assert.deepEqual(errors, []);
    console.log('PASS: Stage-1 pipeline (Direct/Rewrite/Split), direct auto-render, duplicate guard, cancel running, ' +
      'multi-writer parallel split, intermediate review cards, copy-all-pages, series contact-sheet links, ' +
      'prompt field actions with undo, layout at 3 widths, and viewer order.');
  } finally {
    for (const route of state.held) await route.abort().catch(() => {});
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
