const { chromium, firefox, devices } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const base = process.env.MIC_UI_BASE_URL || 'http://127.0.0.1:5960/';
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(base).hostname), 'Use a local test server.');
const shotsDir = process.env.MIC_MOBILE_VIEWER_SHOTS_DIR || '';
if (shotsDir) fs.mkdirSync(shotsDir, { recursive: true });

// Generate deterministic portrait (320x480 bright sky) and landscape (480x320 dusk)
// PNGs in memory so screenshots verify contrast over both light and dark edges.
function makePng(width, height, pixelFn) {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[i] = c >>> 0;
  }
  function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function chunk(type, data) {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 4, 'ascii');
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  }
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 3 + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixelFn(x, y, width, height);
      const p = rowStart + 1 + x * 3;
      raw[p] = r;
      raw[p + 1] = g;
      raw[p + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const pngPortrait = makePng(320, 480, (x, y, w, h) => {
  // Bright sunlit sky in the upper right, warm terracotta below.
  const t = y / h;
  if (t < 0.45) return [Math.round(215 + 35 * (x / w)), Math.round(228 + 24 * (x / w)), 245];
  return [Math.round(206 - 40 * (t - 0.45)), Math.round(126 - 30 * (t - 0.45)), 88];
});
const pngLandscape = makePng(480, 320, (x, y, w, h) => {
  // Deep night indigo in upper right, golden horizon below.
  const t = y / h;
  if (t < 0.65) return [18, 26, Math.round(52 + 30 * (1 - x / w))];
  return [225, Math.round(170 - 60 * (t - 0.65)), 70];
});

function device(name) {
  const { defaultBrowserType, ...options } = devices[name];
  return options;
}

const runs = [
  { name: 'Pixel 7', engine: chromium, options: device('Pixel 7'), phone: true, portrait: true, touch: true },
  { name: 'Galaxy S8', engine: chromium, options: device('Galaxy S8'), phone: true, portrait: true, touch: true },
  { name: 'Pixel 7 landscape', engine: chromium, options: device('Pixel 7 landscape'), phone: true, portrait: false, touch: true },
  { name: 'Compact phone landscape 770x277', engine: chromium, options: { viewport: { width: 770, height: 277 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, phone: true, portrait: false, touch: true },
  { name: 'Large phone landscape 1080x520', engine: chromium, options: { viewport: { width: 1080, height: 520 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, phone: true, portrait: false, touch: true },
  { name: 'Firefox 390 px', engine: firefox, options: { viewport: { width: 390, height: 740 } }, phone: true, portrait: true, touch: false },
  { name: 'desktop', engine: chromium, options: { viewport: { width: 1400, height: 900 } }, phone: false, portrait: false, touch: false },
];

async function seedSyntheticJobs(page) {
  await page.evaluate(() => {
    const descJobId = 'mobile-viewer-test-describe';
    const descCard = addJobCard(
      descJobId,
      'Describe the scene clearly.',
      ['describe-gemini'],
      true,
      Date.now() - 1000,
      1,
      { user: 'ernie' }
    );
    applyJobEvent(descJobId, descCard, {
      type: 'gen-result',
      gen: 'describe-gemini',
      ok: true,
      resultKind: 'text',
      label: 'Gemini 3.8 Flash',
      texts: [
        {
          inputIndex: 0,
          text: 'A terracotta courtyard bathed in midday sun with potted lemon trees.',
          comments: '',
        },
      ],
      images: [],
    });

    const jobId = 'mobile-viewer-test-job';
    const card = addJobCard(
      jobId,
      'A sunlit terracotta courtyard with citrus trees, stoneware pots, and tiled steps.',
      ['google3', 'gpt26-flare'],
      false,
      Date.now(),
      0,
      { user: 'ernie' }
    );
    applyJobEvent(jobId, card, {
      type: 'gen-result',
      gen: 'google3',
      ok: true,
      label: 'Nano Banana 3',
      size: '320x480',
      images: ['/api/jobs/mobile-viewer-test-job/images/google3/0'],
      thumbs: ['/api/jobs/mobile-viewer-test-job/images/google3/0?thumb=1'],
    });
    applyJobEvent(jobId, card, {
      type: 'gen-result',
      gen: 'gpt26-flare',
      ok: true,
      label: 'GPT Image 2.6 Flare',
      size: '480x320',
      images: ['/api/jobs/mobile-viewer-test-job/images/gpt26-flare/0'],
      thumbs: ['/api/jobs/mobile-viewer-test-job/images/gpt26-flare/0?thumb=1'],
    });
  });
}

async function dispatchHorizontalSwipe(page, direction) {
  // direction: 'left' => next image, 'right' => previous image
  await page.evaluate((dir) => {
    const stage = document.getElementById('image-viewer-stage');
    const rect = stage.getBoundingClientRect();
    const y = Math.round(rect.top + rect.height / 2);
    const startX = dir === 'left' ? Math.round(rect.width * 0.78) : Math.round(rect.width * 0.22);
    const endX = dir === 'left' ? Math.round(rect.width * 0.22) : Math.round(rect.width * 0.78);
    const startTouch = { clientX: startX, clientY: y };
    const endTouch = { clientX: endX, clientY: y };
    const startEv = new Event('touchstart', { bubbles: true, cancelable: true });
    Object.defineProperty(startEv, 'touches', { value: [startTouch] });
    stage.dispatchEvent(startEv);
    const endEv = new Event('touchend', { bubbles: true, cancelable: true });
    Object.defineProperty(endEv, 'touches', { value: [] });
    Object.defineProperty(endEv, 'changedTouches', { value: [endTouch] });
    stage.dispatchEvent(endEv);
  }, direction);
}

(async () => {
  for (const run of runs) {
    const browser = await run.engine.launch({ headless: true });
    try {
      const context = await browser.newContext(run.options);
      let failSecondOriginal = false;
      await context.route('**/*', (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.origin !== new URL(base).origin) return route.abort();
        if (req.method() !== 'GET') return route.abort();
        if (url.pathname === '/api/jobs/mobile-viewer-test-job/images/google3/0') {
          return route.fulfill({ status: 200, contentType: 'image/png', body: pngPortrait });
        }
        if (url.pathname === '/api/jobs/mobile-viewer-test-job/images/gpt26-flare/0') {
          if (failSecondOriginal && !url.searchParams.has('thumb')) {
            return route.fulfill({ status: 500, contentType: 'text/plain', body: 'simulated failure' });
          }
          return route.fulfill({ status: 200, contentType: 'image/png', body: pngLandscape });
        }
        if (url.pathname === '/api/jobs/mobile-viewer-test-describe/images/input/0') {
          return route.fulfill({ status: 200, contentType: 'image/png', body: pngPortrait });
        }
        return route.continue();
      });

      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (err) => errors.push(err.message));

      await page.goto(base);
      await page.waitForFunction(() => document.querySelectorAll('#gens-row .gen-toggle').length > 0);
      await seedSyntheticJobs(page);

      const firstLink = page.locator('#job-mobile-viewer-test-job a[data-viewer-image="true"]').first();
      const describeLink = page.locator('#job-mobile-viewer-test-describe a[data-viewer-image="true"]').first();
      await firstLink.waitFor({ state: 'visible' });

      if (!run.phone) {
        // Desktop control: never enters mobile fullscreen, details visible, black stage in light & dark mode.
        await firstLink.click();
        await page.waitForFunction(() => !document.getElementById('image-viewer').hidden);
        await page.waitForFunction(() =>
          document.getElementById('image-viewer-dimensions').textContent.includes('×'));

        const desktopState = await page.evaluate(() => ({
          mobileFs: document.getElementById('image-viewer').classList.contains('mobile-fullscreen'),
          statusDisplay: getComputedStyle(document.getElementById('image-viewer-status')).display,
          controlsDisplay: getComputedStyle(document.getElementById('image-viewer-mobile-controls')).display,
          barDisplay: getComputedStyle(document.getElementById('image-viewer-mobile-status-bar')).display,
          stageBg: getComputedStyle(document.getElementById('image-viewer-stage')).backgroundColor,
        }));
        assert.equal(desktopState.mobileFs, false, 'Desktop must not enter mobile fullscreen.');
        assert.notEqual(desktopState.statusDisplay, 'none', 'Desktop must show status panel.');
        assert.equal(desktopState.controlsDisplay, 'none', 'Desktop must hide mobile corner controls.');
        assert.equal(desktopState.barDisplay, 'none', 'Desktop must hide mobile details bar.');
        assert.equal(desktopState.stageBg, 'rgb(0, 0, 0)', 'Desktop stage must stay black.');

        // Close, switch to dark mode, reopen and verify dark-mode stage stays black (not white --ink).
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => document.getElementById('image-viewer').hidden);
        await page.locator('#dark-mode-toggle').click();
        await firstLink.click();
        await page.waitForFunction(() => !document.getElementById('image-viewer').hidden);
        const darkStageBg = await page.evaluate(() =>
          getComputedStyle(document.getElementById('image-viewer-stage')).backgroundColor);
        assert.equal(darkStageBg, 'rgb(0, 0, 0)', 'Dark mode stage must stay black.');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => document.getElementById('image-viewer').hidden);
        assert.deepEqual(errors, []);
        console.log(`PASS ${run.name}: desktop viewer unchanged, mobile controls hidden, black stage in light and dark themes.`);
        continue;
      }

      // 1. Phone opens directly into uncluttered edge-to-edge fullscreen.
      await firstLink.click();
      await page.waitForFunction(() => !document.getElementById('image-viewer').hidden);
      await page.waitForFunction(() =>
        document.getElementById('image-viewer-dimensions').textContent.includes('×'));

      const fsState = await page.evaluate(() => {
        const viewer = document.getElementById('image-viewer');
        const win = document.getElementById('image-viewer-window');
        const stage = document.getElementById('image-viewer-stage');
        const status = document.getElementById('image-viewer-status');
        const preload = document.getElementById('image-viewer-preload');
        const controls = document.getElementById('image-viewer-mobile-controls');
        const detailsBtn = document.getElementById('image-viewer-mobile-details');
        const closeBtn = document.getElementById('image-viewer-mobile-close');
        const winRect = win.getBoundingClientRect();
        const detailsRect = detailsBtn.getBoundingClientRect();
        const closeRect = closeBtn.getBoundingClientRect();
        return {
          mobileFs: viewer.classList.contains('mobile-fullscreen'),
          chromeHidden: viewer.classList.contains('mobile-chrome-hidden'),
          winWidth: Math.round(winRect.width),
          winHeight: Math.round(winRect.height),
          winLeft: Math.round(winRect.left),
          winTop: Math.round(winRect.top),
          winBorder: getComputedStyle(win).borderTopWidth,
          innerWidth,
          innerHeight,
          docClientWidth: document.documentElement.clientWidth,
          docScrollWidth: document.documentElement.scrollWidth,
          stageBg: getComputedStyle(stage).backgroundColor,
          statusDisplay: getComputedStyle(status).display,
          preloadHidden: preload.hidden || getComputedStyle(preload).display === 'none',
          controlsDisplay: getComputedStyle(controls).display,
          controlsVisibility: getComputedStyle(controls).visibility,
          detailsColor: getComputedStyle(detailsBtn).color,
          closeColor: getComputedStyle(closeBtn).color,
          detailsHeight: Math.round(detailsRect.height),
          closeHeight: Math.round(closeRect.height),
          closeRight: Math.round(closeRect.right),
          closeTop: Math.round(closeRect.top),
        };
      });

      assert.equal(fsState.mobileFs, true, `${run.name}: phone opens directly in mobile-fullscreen.`);
      assert.equal(fsState.chromeHidden, false, `${run.name}: subtle exit controls start visible.`);
      assert.equal(fsState.winLeft, 0, `${run.name}: fullscreen window flush left.`);
      assert.equal(fsState.winTop, 0, `${run.name}: fullscreen window flush top.`);
      assert.equal(fsState.winWidth, fsState.innerWidth, `${run.name}: fullscreen fills viewport width.`);
      assert.equal(fsState.winHeight, fsState.innerHeight, `${run.name}: fullscreen fills viewport height.`);
      assert.equal(fsState.winBorder, '0px', `${run.name}: fullscreen has no border.`);
      assert.equal(fsState.stageBg, 'rgb(0, 0, 0)', `${run.name}: fullscreen stage is black.`);
      assert.equal(fsState.statusDisplay, 'none', `${run.name}: status bar hidden in fullscreen.`);
      assert.equal(fsState.preloadHidden, true, `${run.name}: preload strip hidden in fullscreen.`);
      assert.equal(fsState.controlsDisplay, 'flex', `${run.name}: subtle corner controls rendered.`);
      assert.equal(fsState.controlsVisibility, 'visible', `${run.name}: subtle corner controls visible.`);
      assert.equal(fsState.detailsColor, 'rgb(255, 255, 255)', `${run.name}: crisp white text (no gray).`);
      assert.equal(fsState.closeColor, 'rgb(255, 255, 255)', `${run.name}: crisp white close icon.`);
      assert.ok(fsState.detailsHeight >= 34 && fsState.closeHeight >= 34, `${run.name}: touch-sized corner controls.`);
      assert.equal(fsState.docScrollWidth, fsState.docClientWidth, `${run.name}: no page horizontal overflow widens fullscreen.`);
      assert.ok(fsState.closeRight <= fsState.docClientWidth - 6 && fsState.closeTop >= 0, `${run.name}: controls inset cleanly inside viewport.`);

      if (shotsDir && (run.name === 'Pixel 7' || run.name === 'Pixel 7 landscape' || run.name === 'Compact phone landscape 770x277')) {
        const tag = run.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
        await page.screenshot({ path: path.join(shotsDir, `${tag}-fullscreen.png`) });
      }

      // 2. Tap stage to hide subtle controls completely, tap again to reveal.
      await page.locator('#image-viewer-stage').click({ position: { x: 100, y: 180 } });
      await page.waitForFunction(() => {
        const controls = document.getElementById('image-viewer-mobile-controls');
        const style = getComputedStyle(controls);
        return style.visibility === 'hidden' && Number(style.opacity) === 0;
      });
      const hiddenChrome = await page.evaluate(() => {
        const viewer = document.getElementById('image-viewer');
        const controls = document.getElementById('image-viewer-mobile-controls');
        return {
          chromeHidden: viewer.classList.contains('mobile-chrome-hidden'),
          inert: controls.inert,
          ariaHidden: controls.getAttribute('aria-hidden'),
          visibility: getComputedStyle(controls).visibility,
          opacity: Number(getComputedStyle(controls).opacity),
        };
      });
      assert.equal(hiddenChrome.chromeHidden, true, `${run.name}: stage tap hides subtle controls.`);
      assert.equal(hiddenChrome.inert, true, `${run.name}: hidden corner controls are inert.`);
      assert.equal(hiddenChrome.ariaHidden, 'true', `${run.name}: hidden corner controls are aria-hidden.`);
      assert.equal(hiddenChrome.visibility, 'hidden', `${run.name}: hidden corner controls are visibility:hidden.`);
      assert.equal(hiddenChrome.opacity, 0, `${run.name}: hidden corner controls fade to opacity 0.`);

      if (shotsDir && run.name === 'Pixel 7') {
        await page.screenshot({ path: path.join(shotsDir, 'pixel-7-fullscreen-pure.png') });
      }

      await page.locator('#image-viewer-stage').click({ position: { x: 100, y: 180 } });
      await page.waitForFunction(() => {
        const controls = document.getElementById('image-viewer-mobile-controls');
        const style = getComputedStyle(controls);
        return style.visibility === 'visible' && Number(style.opacity) === 1;
      });
      assert.equal(
        await page.evaluate(() => document.getElementById('image-viewer').classList.contains('mobile-chrome-hidden')),
        false,
        `${run.name}: second stage tap restores subtle controls.`
      );

      // 3. Horizontal swipe steps images while staying in uncluttered fullscreen without toggling controls.
      const totalItems = await page.evaluate(() => getImageViewerFlatItems().length);
      const labels = await page.evaluate(() => ({
        first: genLabel('google3'),
        second: genLabel('gpt26-flare'),
      }));
      const startPosText = await page.locator('#image-viewer-position').textContent();
      const startMatch = /^(\d+)\s*\/\s*(\d+)$/.exec(startPosText || '');
      assert.ok(startMatch, `${run.name}: position indicator reads N / total, got "${startPosText}"`);
      const startIdx = Number(startMatch[1]);
      assert.equal(Number(startMatch[2]), totalItems);
      await dispatchHorizontalSwipe(page, 'left');
      await page.waitForFunction((expected) =>
        document.getElementById('image-viewer-generator').textContent.includes(expected), labels.second);
      const afterSwipe = await page.evaluate(() => ({
        mobileFs: document.getElementById('image-viewer').classList.contains('mobile-fullscreen'),
        chromeHidden: document.getElementById('image-viewer').classList.contains('mobile-chrome-hidden'),
        pos: document.getElementById('image-viewer-position').textContent,
      }));
      assert.equal(afterSwipe.mobileFs, true, `${run.name}: swipe stays in uncluttered fullscreen.`);
      assert.equal(afterSwipe.chromeHidden, false, `${run.name}: swipe does not toggle controls.`);
      assert.equal(afterSwipe.pos, `${startIdx + 1} / ${totalItems}`, `${run.name}: swipe advances by one item.`);

      if (shotsDir && run.name === 'Pixel 7') {
        await page.screenshot({ path: path.join(shotsDir, 'pixel-7-fullscreen-dark-image.png') });
      }

      await dispatchHorizontalSwipe(page, 'right');
      await page.waitForFunction((expected) =>
        document.getElementById('image-viewer-generator').textContent.includes(expected), labels.first);
      assert.equal(await page.locator('#image-viewer-position').textContent(), `${startIdx} / ${totalItems}`);

      // 4. Tap details -> full status panel with fullscreen & close buttons; tap fullscreen -> back to uncluttered.
      await page.locator('#image-viewer-mobile-details').click();
      const detailsState = await page.evaluate(() => {
        const winRect = document.getElementById('image-viewer-window').getBoundingClientRect();
        const preload = document.getElementById('image-viewer-preload');
        const barStyle = getComputedStyle(document.getElementById('image-viewer-mobile-status-bar'));
        return {
          mobileFs: document.getElementById('image-viewer').classList.contains('mobile-fullscreen'),
          statusDisplay: getComputedStyle(document.getElementById('image-viewer-status')).display,
          barDisplay: barStyle.display,
          barPosition: barStyle.position,
          preloadHidden: preload.hidden || getComputedStyle(preload).display === 'none',
          winTop: Math.round(winRect.top),
          winLeft: Math.round(winRect.left),
          winBottom: Math.round(winRect.bottom),
          winRight: Math.round(winRect.right),
          innerWidth,
          innerHeight,
          overflow: document.documentElement.scrollWidth <= innerWidth,
          promptText: document.getElementById('image-viewer-prompt').textContent,
        };
      });
      assert.equal(detailsState.mobileFs, false, `${run.name}: details button exits mobile-fullscreen.`);
      assert.notEqual(detailsState.statusDisplay, 'none', `${run.name}: details button reveals status bar.`);
      assert.equal(detailsState.barDisplay, 'flex', `${run.name}: details mode shows phone header bar.`);
      assert.equal(detailsState.barPosition, 'sticky', `${run.name}: phone details bar stays sticky while scrolling.`);
      assert.equal(detailsState.preloadHidden, true, `${run.name}: preload HUD stays hidden on phones to avoid covering details buttons.`);
      assert.ok(detailsState.winTop >= 0 && detailsState.winBottom <= detailsState.innerHeight + 1,
        `${run.name}: details window stays within vertical viewport (${detailsState.winTop}..${detailsState.winBottom} vs ${detailsState.innerHeight}).`);
      assert.ok(detailsState.winLeft >= 0 && detailsState.winRight <= detailsState.innerWidth + 1,
        `${run.name}: details window stays within horizontal viewport (${detailsState.winLeft}..${detailsState.winRight} vs ${detailsState.innerWidth}).`);
      assert.equal(detailsState.overflow, true, `${run.name}: no horizontal overflow in details mode.`);
      assert.ok(detailsState.promptText.includes('terracotta courtyard'));

      if (shotsDir && (run.name === 'Pixel 7' || run.name === 'Pixel 7 landscape' || run.name === 'Compact phone landscape 770x277')) {
        const tag = run.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
        await page.screenshot({ path: path.join(shotsDir, `${tag}-details.png`) });
      }

      await page.locator('#image-viewer-enter-fullscreen').click();
      assert.equal(
        await page.evaluate(() => document.getElementById('image-viewer').classList.contains('mobile-fullscreen')),
        true,
        `${run.name}: fullscreen button returns to uncluttered fullscreen.`
      );

      // Tap details, then tap the stage itself to return to uncluttered fullscreen.
      await page.locator('#image-viewer-mobile-details').click();
      assert.equal(
        await page.evaluate(() => document.getElementById('image-viewer').classList.contains('mobile-fullscreen')),
        false
      );
      await page.locator('#image-viewer-stage').click({ position: { x: 80, y: 80 } });
      assert.equal(
        await page.evaluate(() => document.getElementById('image-viewer').classList.contains('mobile-fullscreen')),
        true,
        `${run.name}: tapping image in details view returns to uncluttered fullscreen.`
      );

      // 5. Subtle × closes viewer cleanly.
      await page.locator('#image-viewer-mobile-close').click();
      await page.waitForFunction(() => document.getElementById('image-viewer').hidden);
      const closedState = await page.evaluate(() => ({
        mobileFs: document.getElementById('image-viewer').classList.contains('mobile-fullscreen'),
        chromeHidden: document.getElementById('image-viewer').classList.contains('mobile-chrome-hidden'),
        imgSrc: document.getElementById('image-viewer-image').getAttribute('src'),
        prompt: document.getElementById('image-viewer-prompt').textContent,
      }));
      assert.equal(closedState.mobileFs, false);
      assert.equal(closedState.chromeHidden, false);
      assert.equal(closedState.imgSrc, null);
      assert.equal(closedState.prompt, '');

      // 6. Close from details bar & Back-button exit both work.
      await firstLink.click();
      await page.waitForFunction(() => !document.getElementById('image-viewer').hidden);
      await page.locator('#image-viewer-mobile-details').click();
      await page.locator('#image-viewer-details-close').click();
      await page.waitForFunction(() => document.getElementById('image-viewer').hidden);

      await firstLink.click();
      await page.waitForFunction(() => !document.getElementById('image-viewer').hidden);
      await page.goBack();
      await page.waitForFunction(() => document.getElementById('image-viewer').hidden);

      // 7. Describe (text) anchor opens directly with details visible so description is readable.
      await describeLink.click();
      await page.waitForFunction(() => !document.getElementById('image-viewer').hidden);
      const descState = await page.evaluate(() => ({
        mobileFs: document.getElementById('image-viewer').classList.contains('mobile-fullscreen'),
        describeVisible: !document.getElementById('image-viewer-describe').hidden,
        describeText: document.getElementById('image-viewer-describe').textContent,
      }));
      assert.equal(descState.mobileFs, false, `${run.name}: describe item opens with details visible.`);
      assert.equal(descState.describeVisible, true);
      assert.ok(descState.describeText.includes('potted lemon trees'));
      await page.locator('#image-viewer-details-close').click();
      await page.waitForFunction(() => document.getElementById('image-viewer').hidden);

      // 8. Load error inside mobile fullscreen shows visible stage error + retry recovery + reveals controls.
      failSecondOriginal = true;
      await page.evaluate(() => {
        // Clear cached second image so the failure hits fetch deterministically.
        for (const [url, entry] of [...imageViewerCache]) {
          if (url.includes('/gpt26-flare/0')) discardImageViewerCacheEntry(url, entry);
        }
      });
      const secondLink = page.locator('#job-mobile-viewer-test-job a[data-viewer-image="true"]').nth(1);
      await secondLink.click();
      await page.waitForFunction(() => !document.getElementById('image-viewer-stage-error').hidden);
      const errState = await page.evaluate(() => ({
        mobileFs: document.getElementById('image-viewer').classList.contains('mobile-fullscreen'),
        chromeHidden: document.getElementById('image-viewer').classList.contains('mobile-chrome-hidden'),
        text: document.getElementById('image-viewer-stage-error-text').textContent,
        retryHidden: document.getElementById('image-viewer-stage-retry').hidden,
        detailsHidden: document.getElementById('image-viewer-stage-details').hidden,
      }));
      assert.equal(errState.mobileFs, true);
      assert.equal(errState.chromeHidden, false);
      assert.ok(errState.text.includes('HTTP 500'), `${run.name}: stage error reports status.`);
      assert.equal(errState.retryHidden, false, `${run.name}: retry button visible on load failure.`);
      assert.equal(errState.detailsHidden, false, `${run.name}: details button visible on fullscreen error.`);

      failSecondOriginal = false;
      await page.locator('#image-viewer-stage-retry').click();
      await page.waitForFunction(() =>
        document.getElementById('image-viewer-stage-error').hidden &&
        document.getElementById('image-viewer-dimensions').textContent.includes('×'));
      await page.locator('#image-viewer-mobile-close').click();
      await page.waitForFunction(() => document.getElementById('image-viewer').hidden);

      // 9. Dark mode keeps black stage on mobile (fullscreen & details).
      if (run.name === 'Pixel 7') {
        await page.locator('#dark-mode-toggle').click();
        await firstLink.click();
        await page.waitForFunction(() => !document.getElementById('image-viewer').hidden);
        assert.equal(
          await page.evaluate(() => getComputedStyle(document.getElementById('image-viewer-stage')).backgroundColor),
          'rgb(0, 0, 0)'
        );
        await page.locator('#image-viewer-mobile-details').click();
        assert.equal(
          await page.evaluate(() => getComputedStyle(document.getElementById('image-viewer-stage')).backgroundColor),
          'rgb(0, 0, 0)'
        );
        if (shotsDir) {
          await page.screenshot({ path: path.join(shotsDir, 'pixel-7-details-dark.png') });
        }
        await page.locator('#image-viewer-details-close').click();
        await page.waitForFunction(() => document.getElementById('image-viewer').hidden);
      }

      // 10. Rotating from portrait to compact landscape keeps mobile fullscreen; resizing to desktop exits it.
      if (run.name === 'Pixel 7') {
        await firstLink.click();
        await page.waitForFunction(() =>
          document.getElementById('image-viewer').classList.contains('mobile-fullscreen'));
        await page.setViewportSize({ width: 770, height: 277 });
        await page.waitForFunction(() => {
          const rect = document.getElementById('image-viewer-window').getBoundingClientRect();
          return Math.round(rect.width) === 770 && Math.round(rect.height) === 277;
        });
        assert.equal(
          await page.evaluate(() => document.getElementById('image-viewer').classList.contains('mobile-fullscreen')),
          true,
          'Rotating a phone from portrait to landscape keeps uncluttered mobile fullscreen.'
        );
        await page.locator('#image-viewer-mobile-close').click();
        await page.waitForFunction(() => document.getElementById('image-viewer').hidden);
      }

      if (run.name === 'Firefox 390 px') {
        await firstLink.click();
        await page.waitForFunction(() =>
          document.getElementById('image-viewer').classList.contains('mobile-fullscreen'));
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.waitForFunction(() =>
          !document.getElementById('image-viewer').classList.contains('mobile-fullscreen'));
        assert.notEqual(
          await page.evaluate(() => getComputedStyle(document.getElementById('image-viewer-status')).display),
          'none',
          'Expanding to desktop width restores status panel.'
        );
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => document.getElementById('image-viewer').hidden);
      }

      assert.deepEqual(errors, []);
      console.log(`PASS ${run.name}: uncluttered fullscreen, tap chrome toggle, swipe stepping, details/exit toggles, Back exit, describe open, error recovery.`);
    } finally {
      await browser.close();
    }
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
