const { chromium, devices } = require('playwright');
const assert = require('node:assert/strict');

const base = process.env.MIC_UI_BASE_URL || 'http://127.0.0.1:5960/';
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(base).hostname), 'Use a local test server.');

function device(name) {
  const { defaultBrowserType, ...options } = devices[name];
  return options;
}

const runs = [
  { name: 'Small phone 360x740', options: { viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, compact: true },
  { name: 'Pixel 7 portrait', options: device('Pixel 7'), compact: true },
  { name: 'Phone landscape 770x277', options: { viewport: { width: 770, height: 277 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, compact: true },
  { name: 'Desktop 1400x900', options: { viewport: { width: 1400, height: 900 } }, compact: false },
];

const sampleStats = {
  exists: true,
  totalPrompts: 19372,
  totalOccurrences: 29032,
  sources: [
    {
      id: 'gdocs-midjourney-all',
      label: 'Google Docs — Midjourney All Lifetime Export (2022–2023)',
      category: 'google-doc',
      uniquePrompts: 6842,
      totalOccurrences: 7100,
      earliestUtc: '2022-08-10T04:35:14Z',
      latestUtc: '2023-11-15T12:00:00Z',
    },
    {
      id: 'mic-vibecoders',
      label: 'MultiImageClient Vibecoders',
      category: 'mic',
      uniquePrompts: 1200,
      totalOccurrences: 1500,
      earliestUtc: '2025-01-01T00:00:00Z',
      latestUtc: '2026-12-14T16:00:00Z',
    },
  ],
  years: [
    { year: 0, count: 2269 },
    { year: 2022, count: 4100 },
    { year: 2026, count: 1800 },
  ],
};

const sampleItems = [
  {
    id: 4882,
    promptText: 'A vast, dark seascape filled with blues and purples, depicting the Kraken sleeping deep below the surface.',
    kind: 'image',
    charLen: 108,
    firstSeenUtc: '2022-11-25T23:15:14Z',
    lastSeenUtc: '2022-11-25T23:16:29Z',
    occurrenceCount: 2,
    sources: ['gdocs-midjourney-all'],
    models: ['Midjourney v4'],
  },
];

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const run of runs) {
      const context = await browser.newContext(run.options);
      const searchQueries = [];

      await context.route('**/*', (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.origin !== new URL(base).origin) return route.abort();
        if (url.pathname === '/api/admin/prompt-archive/stats') {
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(sampleStats) });
        }
        if (url.pathname === '/api/admin/prompt-archive/random') {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ exists: true, matchingCount: 19233, exhaustedSeen: false, items: sampleItems }),
          });
        }
        if (url.pathname === '/api/admin/prompt-archive/search') {
          searchQueries.push(Object.fromEntries(url.searchParams.entries()));
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ exists: true, totalMatching: 1, page: 1, pageSize: 25, totalPages: 1, items: sampleItems }),
          });
        }
        if (req.method() !== 'GET') return route.abort();
        return route.continue();
      });

      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (err) => errors.push(err.message));

      await page.goto(new URL('prompt-archive.html', base).href);
      await page.waitForSelector('.pa-card');

      const initial = await page.evaluate(() => {
        const header = document.querySelector('header').getBoundingClientRect();
        const query = document.getElementById('pa-query').getBoundingClientRect();
        const btn = document.getElementById('pa-search-btn').getBoundingClientRect();
        return {
          innerWidth,
          innerHeight,
          scrollWidth: document.documentElement.scrollWidth,
          headerH: Math.round(header.height),
          queryTop: Math.round(query.top),
          queryBottom: Math.round(query.bottom),
          queryW: Math.round(query.width),
          btnRight: Math.round(btn.right),
          filtersOpen: document.getElementById('pa-filters-panel').open,
        };
      });

      assert.equal(initial.scrollWidth > initial.innerWidth, false, `${run.name}: no horizontal overflow on load.`);
      assert.equal(initial.filtersOpen, !run.compact, `${run.name}: filters start collapsed on mobile and open on desktop.`);
      assert.ok(initial.queryTop >= 0 && initial.queryBottom <= initial.innerHeight, `${run.name}: search input is immediately visible above the fold.`);
      assert.ok(initial.queryW >= 180, `${run.name}: search input is usable width (${initial.queryW}px).`);
      assert.ok(initial.btnRight <= initial.innerWidth + 1, `${run.name}: Search button fits inside viewport.`);
      if (run.compact) {
        assert.equal(initial.headerH, 46, `${run.name}: mobile header stays a single 46px row.`);
        // Expanding filters with long Source labels must not overflow the viewport.
        await page.locator('#pa-filters-panel > summary').click();
        const expanded = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth,
          srcRight: Math.round(document.getElementById('pa-source').getBoundingClientRect().right),
        }));
        assert.equal(expanded.scrollWidth > expanded.innerWidth, false, `${run.name}: no horizontal overflow when Filters & eras is expanded.`);
        assert.ok(expanded.srcRight <= expanded.innerWidth + 1, `${run.name}: Source select stays inside viewport.`);
      }

      // Typing a query and selecting a filter runs ranked search (not random).
      await page.fill('#pa-query', 'kraken');
      await page.selectOption('#pa-year', '2022');
      await page.waitForFunction(() => document.getElementById('pa-status').textContent.includes('1 matching prompts'));
      assert.equal(searchQueries.at(-1)?.q, 'kraken', `${run.name}: changing a filter with text in search box runs search.`);
      assert.equal(searchQueries.at(-1)?.year, '2022');

      // Submitting the search form on mobile collapses Filters & eras so results stay visible.
      await page.click('#pa-search-btn');
      await page.waitForFunction(() => new URL(location.href).searchParams.get('q') === 'kraken');
      if (run.compact) {
        assert.equal(await page.evaluate(() => document.getElementById('pa-filters-panel').open), false, `${run.name}: Search collapses mobile filters.`);
      }

      // Clearing search removes ?q= and returns to random recall.
      await page.click('#pa-clear-query');
      await page.waitForFunction(() => !new URL(location.href).searchParams.has('q'));

      assert.deepEqual(errors, []);
      console.log(`PASS ${run.name}: prompt-archive mobile/desktop search visible above fold, zero overflow, filters & search work.`);
      await context.close();
    }
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
