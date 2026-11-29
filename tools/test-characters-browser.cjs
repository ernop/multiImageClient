// Composer visual character gallery, private/public creation, dock, and
// image-to-character flows against a local auth-off test server.
// Creates and deletes test characters; never presses paid model buttons and
// submits no image job.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const base = process.env.MIC_UI_BASE_URL || 'http://127.0.0.1:5960/';
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(base).hostname), 'Use a local test server.');

const biscuit = 'a small cream Shiba Inu with a red collar and a curled tail';
const zuzu = 'a cheerful girl of about eight with two puffy black braids and a yellow raincoat';

// Minimal valid 2x2 PNG bytes for photo staging tests.
const samplePngBase64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP8z8AARAwMDAwAAB4BA/2xX9MAAAAASUVORK5CYII=';

async function addCharacter(page, name, kind, description, visibility = 'private') {
  await page.locator('#character-new').click();
  await page.locator('#character-name').fill(name);
  await page.locator('#character-kind').selectOption(kind);
  await page.locator('#character-visibility').selectOption(visibility);
  await page.locator('#character-description').fill(description);
  await page.locator('#character-save').click();
  await page.waitForFunction((n) => document.querySelector('#character-status').textContent === `Saved @${n}.`, name);
}

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('dialog', (dialog) => dialog.accept());
  await page.goto(base);
  await page.waitForFunction(() => typeof mcphee !== 'undefined' && mcphee && !document.querySelector('#mcphee-enabled-toggle').disabled);
  await page.evaluate(() => { localStorage.clear(); });
  await page.reload();
  await page.waitForFunction(() => typeof mcphee !== 'undefined' && mcphee && !document.querySelector('#mcphee-enabled-toggle').disabled);

  await page.locator('#characters-toggle').click();
  for (const name of ['Biscuit', 'Zuzu', 'Rogue', 'Rogue Card', 'PhotoBuddy']) {
    const existing = await page.evaluate((n) => characters.find((c) => c.name === n)?.id || '', name);
    if (existing) {
      await page.evaluate((id) => openCharacterEditor(id), existing);
      await page.locator('#character-delete').click();
      await page.waitForFunction((n) => !characters.some((c) => c.name === n), name);
    }
  }
  await addCharacter(page, 'Biscuit', 'character', biscuit, 'private');
  await addCharacter(page, 'Zuzu', 'character', zuzu, 'public');

  // Visual gallery cards render visibility badges and filter tabs work.
  assert.equal(await page.locator('.character-card').count(), 2);
  assert.equal(await page.locator('.character-card', { hasText: '@Biscuit' }).locator('.character-vis-badge').textContent(), 'private');
  assert.equal(await page.locator('.character-card', { hasText: '@Zuzu' }).locator('.character-vis-badge').textContent(), 'public');
  await page.locator('#character-filter-tabs [data-character-filter="public"]').click();
  assert.equal(await page.locator('.character-card').count(), 1);
  assert.ok((await page.locator('.character-card').first().textContent()).includes('@Zuzu'));
  await page.locator('#character-filter-tabs [data-character-filter="all"]').click();
  assert.equal(await page.locator('.character-card').count(), 2);

  // A second character with the same name is refused, never merged.
  await page.locator('#character-new').click();
  await page.locator('#character-name').fill('biscuit');
  await page.locator('#character-description').fill('another dog');
  await page.locator('#character-save').click();
  await page.waitForFunction(() => document.querySelector('#character-status').textContent.includes('already have a character named Biscuit'));
  await page.locator('#character-cancel').click();

  // Names are not misspellings; mentions show in the strip under the prompt.
  const prompt = page.locator('#prompt');
  await prompt.fill('Zuzu and Biscuit fly a kite on a bright sunny beach. Biscuit barks.');
  await page.waitForFunction(() => document.querySelectorAll('#character-strip .character-chip').length === 3, null, { timeout: 5000 });
  assert.deepEqual(await page.locator('#character-strip .character-chip').allTextContents(),
    ['describe Zuzu', 'describe Biscuit', 'describe all 2']);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('.mcphee-backdrop .mcphee-mark-misspelled')]
    .map((m) => m.textContent).filter((w) => /zuzu|biscuit/i.test(w)).length), 0);

  await page.locator('#character-strip .character-chip', { hasText: 'describe Biscuit' }).click();
  assert.equal(await prompt.inputValue(), `Zuzu and Biscuit (${biscuit}) fly a kite on a bright sunny beach. Biscuit barks.`);
  assert.deepEqual(await page.locator('#character-strip .character-chip').allTextContents(),
    ['describe Zuzu', 'Biscuit ✓', 'undo']);

  await page.locator('#character-strip .character-chip', { hasText: 'undo' }).click();
  assert.equal(await prompt.inputValue(), 'Zuzu and Biscuit fly a kite on a bright sunny beach. Biscuit barks.');

  // Visual card insert puts @Name at cursor (auto-expands on send).
  await prompt.fill('A picnic with  in the park.');
  await prompt.evaluate((box) => box.setSelectionRange(14, 14));
  await page.locator('.character-card', { hasText: '@Zuzu' }).getByRole('button', { name: 'insert @tag' }).click();
  assert.equal(await prompt.inputValue(), 'A picnic with @Zuzu in the park.');

  // Closing the gallery reveals the visual character dock under the prompt.
  await page.locator('#characters-toggle').click();
  await page.waitForFunction(() => !document.querySelector('#character-dock').hidden);
  assert.equal(await page.locator('#character-dock .character-dock-chip').count(), 2);

  // Attaching an image to the composer reveals "save as character" and stages the photo.
  await page.evaluate((b64) => {
    const raw = atob(b64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    appendImage(new File([bytes], 'buddy.png', { type: 'image/png' }));
  }, samplePngBase64);
  await page.waitForFunction(() => !document.querySelector('#paste-save-character').hidden);
  await page.locator('#paste-save-character').click();
  await page.waitForFunction(() => !document.querySelector('#character-form').hidden && !document.querySelector('#character-photo-preview').hidden);
  await page.locator('#character-name').fill('PhotoBuddy');
  await page.locator('#character-visibility').selectOption('public');
  await page.locator('#character-description').fill('a bright green square mascot');
  await page.locator('#character-save').click();
  await page.waitForFunction(() => document.querySelector('#character-status').textContent === 'Saved @PhotoBuddy.');
  await page.waitForFunction(() => characters.some((c) => c.name === 'PhotoBuddy' && c.hasImage && c.visibility === 'public'));
  await page.locator('#clear-image').click();

  // Save screenshots in light & dark mode for visual verification.
  await page.locator('#character-cancel').click();
  await page.screenshot({ path: '/tmp/mic-characters-gallery-light.png', fullPage: false });
  await page.locator('#dark-mode-toggle').click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await page.screenshot({ path: '/tmp/mic-characters-gallery-dark.png', fullPage: false });
  await page.locator('#dark-mode-toggle').click();

  // Rename keeps the same record; delete removes all test characters.
  await addCharacter(page, 'Rogue', 'object', 'a playing card showing a masked figure with a curved dagger');
  await page.locator('#character-name').fill('Rogue Card');
  await page.locator('#character-save').click();
  await page.waitForFunction(() => document.querySelector('#character-status').textContent === 'Saved @Rogue Card.');
  assert.equal(await page.evaluate(() => characters.filter((c) => c.name.startsWith('Rogue')).length), 1);
  await page.locator('#character-delete').click();
  await page.waitForFunction(() => !characters.some((c) => c.name.startsWith('Rogue')));

  for (const name of ['Biscuit', 'Zuzu', 'PhotoBuddy']) {
    const id = await page.evaluate((n) => characters.find((c) => c.name === n).id, name);
    await page.evaluate((i) => openCharacterEditor(i), id);
    await page.locator('#character-delete').click();
    await page.waitForFunction((n) => !characters.some((c) => c.name === n), name);
  }
  await prompt.fill('');
  assert.deepEqual(errors, [], 'no uncaught page errors');
  await browser.close();
  console.log('characters browser test passed');
})().catch((err) => { console.error(err); process.exit(1); });
