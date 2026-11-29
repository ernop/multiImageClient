const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const base = process.env.MIC_UI_BASE_URL || 'http://127.0.0.1:5960/';
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(base).hostname), 'Use a local test server.');
const shotsDir = process.env.MIC_DARK_MODE_SHOTS_DIR || '';
if (shotsDir) fs.mkdirSync(shotsDir, { recursive: true });

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    // Never mutate server state or contact external origins.
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(base).origin) return route.abort();
      if (route.request().method() !== 'GET') return route.abort();
      return route.continue();
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));

    await page.goto(base);
    await page.waitForFunction(() => document.querySelectorAll('#gens-row .gen-toggle').length > 0);

    // 1. Default is light mode.
    const lightState = await page.evaluate(() => ({
      theme: document.documentElement.getAttribute('data-theme'),
      bg: getComputedStyle(document.body).backgroundColor,
      ink: getComputedStyle(document.body).color,
      pressed: document.getElementById('dark-mode-toggle').getAttribute('aria-pressed'),
      checked: document.getElementById('dark-mode-enabled').checked,
    }));
    assert.equal(lightState.theme, null);
    assert.equal(lightState.bg, 'rgb(245, 247, 252)');
    assert.equal(lightState.ink, 'rgb(0, 0, 0)');
    assert.equal(lightState.pressed, 'false');
    assert.equal(lightState.checked, false);

    // 2. Toggle dark mode via header button.
    await page.locator('#dark-mode-toggle').click();
    const darkState = await page.evaluate(() => ({
      theme: document.documentElement.getAttribute('data-theme'),
      bg: getComputedStyle(document.body).backgroundColor,
      ink: getComputedStyle(document.body).color,
      cardBg: getComputedStyle(document.getElementById('composer')).backgroundColor,
      promptColor: getComputedStyle(document.getElementById('prompt')).color,
      backdropBg: document.querySelector('.mcphee-backdrop')
        ? getComputedStyle(document.querySelector('.mcphee-backdrop')).backgroundColor
        : null,
      pressed: document.getElementById('dark-mode-toggle').getAttribute('aria-pressed'),
      checked: document.getElementById('dark-mode-enabled').checked,
    }));
    assert.equal(darkState.theme, 'dark');
    assert.equal(darkState.bg, 'rgb(14, 17, 24)');
    assert.equal(darkState.ink, 'rgb(248, 250, 255)');
    assert.equal(darkState.cardBg, 'rgb(22, 27, 38)');
    assert.equal(darkState.promptColor, 'rgb(248, 250, 255)');
    if (darkState.backdropBg !== null) {
      assert.equal(darkState.backdropBg, 'rgb(22, 27, 38)', 'McPhee backdrop must switch to dark immediately without reload');
    }
    assert.equal(darkState.pressed, 'true');
    assert.equal(darkState.checked, true);

    // 3. Sketch drawing canvas must remain white in dark mode.
    await page.locator('#sketch-open').click();
    await page.waitForFunction(() => document.getElementById('sketch-dialog').open);
    const sketchColors = await page.evaluate(() => ({
      dialogBg: getComputedStyle(document.getElementById('sketch-dialog')).backgroundColor,
      canvasBg: getComputedStyle(document.getElementById('sketch-canvas')).backgroundColor,
    }));
    assert.equal(sketchColors.dialogBg, 'rgb(22, 27, 38)');
    assert.equal(sketchColors.canvasBg, 'rgb(255, 255, 255)');
    await page.locator('#sketch-close').click();

    // 4. Personal config export/import round-trip + invalid darkMode rejection.
    await page.evaluate(() => {
      const config = buildPersonalConfiguration();
      if (config.version !== PersonalConfigurationSchema.Version) throw Error('expected version ' + PersonalConfigurationSchema.Version + ', got ' + config.version);
      if (config.uiSettings.darkMode !== true) throw Error('expected exported darkMode=true');
      const roundTripped = normalizeImportedPersonalConfiguration(config);
      if (roundTripped.uiSettings.darkMode !== true) throw Error('round-trip lost darkMode');
      const invalid = structuredClone(config);
      invalid.uiSettings.darkMode = 'yes';
      let rejected = false;
      try { normalizeImportedPersonalConfiguration(invalid); } catch { rejected = true; }
      if (!rejected) throw Error('non-boolean darkMode accepted');
    });

    if (shotsDir) {
      await page.screenshot({ path: path.join(shotsDir, 'composer-dark-desktop.png') });
      await page.locator('#settings-toggle').click();
      await page.screenshot({ path: path.join(shotsDir, 'settings-dark-desktop.png') });
      await page.locator('#settings-close').click();
    }

    // 5. Persistence across reload (zero-flash load from theme.js).
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('#gens-row .gen-toggle').length > 0);
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark');
    assert.equal(await page.locator('#dark-mode-toggle').getAttribute('aria-pressed'), 'true');

    // 6. Phone layout check in dark mode (390px): 46px header, zero horizontal overflow.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const phoneMetrics = await page.evaluate(() => ({
      header: document.querySelector('body > header').getBoundingClientRect().height,
      overflow: document.documentElement.scrollWidth > innerWidth,
      theme: document.documentElement.getAttribute('data-theme'),
    }));
    assert.equal(phoneMetrics.header, 46, 'Phone header remains 46px with dark mode button');
    assert.equal(phoneMetrics.overflow, false, 'Phone dark mode has no sideways overflow');
    assert.equal(phoneMetrics.theme, 'dark');
    if (shotsDir) {
      await page.screenshot({ path: path.join(shotsDir, 'composer-dark-phone.png') });
    }

    // 7. Secondary pages inherit dark mode immediately and can toggle it.
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto(new URL('goal.html', base).href);
    await page.waitForSelector('#dark-mode-toggle');
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark');
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(14, 17, 24)');
    if (shotsDir) {
      await page.screenshot({ path: path.join(shotsDir, 'goal-dark-desktop.png') });
    }
    // Toggle off from goal.html and verify composer returns to light mode.
    await page.locator('#dark-mode-toggle').click();
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), null);
    await page.goto(base);
    await page.waitForFunction(() => document.querySelectorAll('#gens-row .gen-toggle').length > 0);
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), null);
    assert.equal(await page.locator('#dark-mode-enabled').isChecked(), false);

    // 8. Toggle on from Settings checkbox and verify sync.
    await page.locator('#settings-toggle').click();
    await page.locator('#dark-mode-enabled').check();
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark');
    assert.equal(await page.locator('#dark-mode-toggle').getAttribute('aria-pressed'), 'true');

    assert.deepEqual(errors, [], 'No page errors during dark-mode verification');
    console.log('PASS test-dark-mode-browser: desktop, phone (46px header), sketch canvas, goal.html, reload, and v9 config round-trip.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
