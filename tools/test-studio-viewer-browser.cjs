const { chromium, devices } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const base = process.env.MIC_UI_BASE_URL || 'http://127.0.0.1:5960/';
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(base).hostname), 'Use a local test server.');
const shotsDir = process.env.MIC_STUDIO_VIEWER_SHOTS_DIR || '';
if (shotsDir) fs.mkdirSync(shotsDir, { recursive: true });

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
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const pngCartoon = makePng(600, 400, (x, y, w, h) => {
  if (x < 8 || x >= w - 8 || y < 8 || y >= h - 8) return [244, 232, 206];
  if (y > h * 0.8) return [250, 245, 235];
  return [186 - Math.round(40 * x / w), 174 - Math.round(30 * y / h), 146];
});
const pngComic1 = makePng(420, 600, (x, y, w, h) => [
  Math.round(32 + 120 * (x / w)),
  Math.round(64 + 130 * (y / h)),
  165,
]);
const pngComic2 = makePng(420, 600, (x, y, w, h) => [
  175,
  Math.round(52 + 120 * (x / w)),
  Math.round(80 + 110 * (y / h)),
]);

function makeSampleCreations() {
  return [
    {
      id: 'st-sky-01',
      createdAtUtc: '2026-12-14T13:00:00Z',
      title: 'Prior Use of the Sky',
      kind: 'single',
      mode: '',
      styleLabel: 'Far Side Gag Cartoon',
      authorModel: 'gemini-4-neon',
      imageModels: ['google3'],
      splitWriterModel: '',
      studioNote: 'A zoning-board hearing where the Moon sits quietly with a briefcase and necktie.',
      sparks: ['zoning', 'easements'],
      sourcePrompt: "A single-panel Far Side style gag cartoon: 'The Moon's easement predates the subdivision.'",
      planningTrace: {
        triggeredBy: 'schedule',
        ideationClient: 'llm-kit',
        authorProvider: 'google',
        teaser: 'Plate I: The Moon files an adverse-possession brief.',
        ideationTokens: { input: 3200, output: 640, costUsd: 0.041 },
        styleNote: 'Ink crosshatch with warm watercolor wash.',
        shape: 'landscape',
        sources: [
          { category: 'my writing', label: 'zoning board sketch', year: 2024 },
          { category: 'older prompt', label: 'sky easement note', year: 2023 },
        ],
        ideationSteps: [
          { stepIndex: 0, thinking: 'Drafting zoning hearing gag for lunar easement.', toolCalls: [] },
        ],
        contextSummary: {
          sampledFamilies: ['my_writing_voice', 'older_prompts'],
          notes: ['Zoning board sketch about lunar easement'],
          gmailQuery: 'lunar easement',
          emails: ['[email] Zoning agenda memo'],
        },
        renderJobs: [
          { jobId: 'studio-test-sky', pageNum: 1, generator: 'google3', size: '600x400', detail: '2K', costUsd: 0.04, ok: true },
        ],
      },
      pages: [
        {
          pageNum: 1,
          title: 'Prior Use of the Sky',
          imageUrl: '/api/jobs/studio-test-sky/images/google3/0',
          prompt: "A single-panel Far Side style gag cartoon: 'The Moon's easement predates the subdivision.'",
          width: 600,
          height: 400,
          generator: 'google3',
        },
      ],
      estimatedCostUsd: 0.04,
      localJobIds: ['studio-test-sky'],
      seenAtUtc: null,
      rating: '',
      replies: [],
      status: 'published',
      errorMessage: '',
    },
    {
      id: 'st-comic-02',
      createdAtUtc: '2026-12-14T12:00:00Z',
      title: 'Night Ferry to Alameda',
      kind: 'comic',
      mode: 'arc',
      styleLabel: 'Ligne Claire Nocturne',
      authorModel: 'Gemini 4 Neon',
      imageModels: ['GPT Image 2.6 Flare'],
      splitWriterModel: 'Gemini 4 Neon',
      studioNote: 'Two-page fog crossing across the estuary.',
      sparks: ['ferry', 'fog'],
      sourcePrompt: 'A quiet two-page ligne claire comic about the last ferry across the bay.',
      pages: [
        {
          pageNum: 1,
          title: 'Boarding',
          imageUrl: '/api/jobs/studio-test-comic/images/gpt26-flare/0',
          prompt: 'Page 1: passengers stepping aboard under sodium lamps.',
          width: 420,
          height: 600,
          generator: 'gpt26-flare',
        },
        {
          pageNum: 2,
          title: 'Mid-Channel',
          imageUrl: '/api/jobs/studio-test-comic/images/gpt26-flare/1',
          prompt: 'Page 2: crane silhouettes emerging through bay fog.',
          width: 420,
          height: 600,
          generator: 'gpt26-flare',
        },
      ],
      planningTrace: {
        planningNotes: 'Long rationale exploring estuary atmosphere and pacing across two silent panels.',
        splitInstruction: 'Keep each page wordless with strong silhouette contrast.',
        splitPlan: { imageCount: 2, suggestedShape: 'portrait', reason: 'Two beats fit boarding and mid-channel.' },
        contextSummary: {
          miicRecentCount: 12,
          miicFavoritesCount: 5,
          xBookmarksCount: 12,
          xLikesCount: 6,
          chatsCount: 16,
          commitsCount: 10,
          miicRecentSamples: ['[vibecoders] Full multi-line prompt\nwith second line preserved intact.'],
          miicArchiveSamples: [
            '[2022 · gdocs-midjourney-all] A vast, dark seascape filled with blues and purples, depicting the Kraken sleeping deep below the surface.',
            '[2022 · gdocs-midjourney-all] Ancient brass astrolabe floating above a misty harbor at dawn... [truncated]',
          ],
          miicFavorites: ['[ave] Favorited prompt preserved in full.'],
        },
      },
      estimatedCostUsd: 0.08,
      localJobIds: ['studio-test-comic'],
      seenAtUtc: null,
      rating: '',
      replies: [],
      status: 'published',
      errorMessage: '',
    },
    {
      id: 'st-rejected-03',
      createdAtUtc: '2026-12-14T11:00:00Z',
      title: 'Rejected Test Concept',
      kind: 'single',
      mode: 'surprise',
      styleLabel: 'Woodcut',
      authorModel: 'Gemini 4 Neon',
      imageModels: ['Nano Banana 3'],
      splitWriterModel: '',
      studioNote: 'Attempt rejected by upstream safety filter.',
      sparks: ['woodcut'],
      sourcePrompt: 'An engraving of a lighthouse in a gale.',
      pages: [],
      planningTrace: {
        planningNotes: 'Detailed author rationale that must stay collapsed until expanded.',
      },
      estimatedCostUsd: 0,
      localJobIds: [],
      seenAtUtc: null,
      rating: '',
      replies: [],
      status: 'rejected',
      errorMessage: 'Upstream provider rejected request.',
    },
    {
      id: 'st-multi-04',
      createdAtUtc: '2026-12-14T10:00:00Z',
      title: 'The Afternoon Enters the Treasury',
      kind: 'single',
      mode: 'Idea Escalation',
      styleLabel: 'Cel Animation Film Still',
      authorModel: 'gpt-6-astra',
      imageModels: ['gpt26-sunburst', 'google3', 'ideogram-v46'],
      splitWriterModel: '',
      studioNote: 'Three SOTA takes on the same treasury scene.',
      sparks: ['treasury'],
      sourcePrompt: 'Remove the gold. It is obstructing the afternoon.',
      pages: [
        {
          pageNum: 1,
          title: 'gpt26-sunburst',
          imageUrl: '/api/jobs/studio-test-sky/images/google3/0',
          prompt: 'Remove the gold. It is obstructing the afternoon.',
          width: 600,
          height: 400,
          generator: 'gpt26-sunburst',
        },
        {
          pageNum: 2,
          title: 'google3',
          imageUrl: '/api/jobs/studio-test-comic/images/gpt26-flare/0',
          prompt: 'Remove the gold. It is obstructing the afternoon.',
          width: 420,
          height: 600,
          generator: 'google3',
        },
        {
          pageNum: 3,
          title: 'ideogram-v46',
          imageUrl: '/api/jobs/studio-test-sky/images/google3/0',
          prompt: 'Remove the gold. It is obstructing the afternoon.',
          width: 600,
          height: 400,
          generator: 'ideogram-v46',
        },
        {
          pageNum: 4,
          title: 'Explainer',
          imageUrl: '/api/jobs/studio-test-comic/images/gpt26-flare/0',
          prompt: 'Add concise callout labels explaining the projected afternoon mural.',
          width: 420,
          height: 600,
          generator: 'google3',
        },
      ],
      planningTrace: {
        explainerPrompt: 'Add concise callout labels explaining the projected afternoon mural.',
        renderJobs: [
          { jobId: 'job-multi', pageNum: 1, generator: 'gpt26-sunburst', ok: true, costUsd: 0.25 },
          { jobId: 'job-multi', pageNum: 2, generator: 'google3', ok: true, costUsd: 0.058 },
          { jobId: 'job-multi', pageNum: 3, generator: 'ideogram-v46', ok: true, costUsd: 0.125 },
          { jobId: 'job-multi-exp', pageNum: 4, generator: 'google3', role: 'explainer', ok: true, costUsd: 0.058 },
          { jobId: 'job-multi', pageNum: 0, generator: 'gpt26-flare', ok: false, error: 'safety filter' },
        ],
      },
      estimatedCostUsd: 0.433,
      localJobIds: ['job-multi'],
      seenAtUtc: '2026-12-14T10:05:00Z',
      rating: '',
      replies: [],
      status: 'published',
      errorMessage: '',
    },
  ];
}

function device(name) {
  const { defaultBrowserType, ...options } = devices[name];
  return options;
}

const runs = [
  { name: 'Compact phone landscape 770x277', options: { viewport: { width: 770, height: 277 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, phone: true, landscape: true },
  { name: 'Pixel 7 portrait', options: device('Pixel 7'), phone: true, landscape: false },
  { name: 'Desktop 1400x900', options: { viewport: { width: 1400, height: 900 } }, phone: false, landscape: false },
];

async function dispatchStageSwipe(page, direction) {
  await page.evaluate((dir) => {
    const stage = document.querySelector('.miv-stage');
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
  const browser = await chromium.launch({ headless: true });
  try {
    for (const run of runs) {
      const context = await browser.newContext(run.options);
      const creations = makeSampleCreations();
      // On phone runs, fail page 2 initially so swiping to it exercises inline retry recovery.
      let failComicPage2 = run.phone;
      const seenPosts = [];
      const ratingPosts = [];

      await context.route('**/*', (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.origin !== new URL(base).origin) return route.abort();
        const regenStartMatch = /^\/api\/admin\/studio\/creations\/([^/]+)\/regenerate$/.exec(url.pathname);
        if (regenStartMatch && req.method() === 'POST') {
          const creation = creations.find((d) => d.id === decodeURIComponent(regenStartMatch[1]));
          const body = JSON.parse(req.postData() || '{}');
          if (!creation) {
            return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'Image creation not found.' }) });
          }
          creation._pendingRegen = {
            jobId: 'regen-job-01',
            generator: body.generator,
            prompt: body.prompt,
          };
          return route.fulfill({
            status: 202,
            contentType: 'application/json',
            body: JSON.stringify({
              ok: true,
              status: 'running',
              jobId: 'regen-job-01',
              creationId: creation.id,
              generator: body.generator,
              generatorLabel: body.generator === 'gpt26-flare' ? 'gpt-image-2.6 flare' : body.generator,
            }),
          });
        }
        const regenPollMatch = /^\/api\/admin\/studio\/creations\/([^/]+)\/regenerate\/([^/]+)$/.exec(url.pathname);
        if (regenPollMatch && req.method() === 'GET') {
          const creation = creations.find((d) => d.id === decodeURIComponent(regenPollMatch[1]));
          if (!creation) {
            return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'Image creation not found.' }) });
          }
          if (creation._pendingRegen) {
            const gen = creation._pendingRegen.generator;
            const label = gen === 'gpt26-flare' ? 'gpt-image-2.6 flare' : gen;
            creation.pages = [
              ...creation.pages,
              {
                pageNum: creation.pages.length + 1,
                title: `Regen · ${label}`,
                imageUrl: '/api/jobs/studio-test-comic/images/gpt26-flare/0',
                prompt: creation._pendingRegen.prompt,
                width: 420,
                height: 600,
                generator: gen,
              },
            ];
            if (!creation.imageModels.includes(gen)) creation.imageModels.push(gen);
            creation.localJobIds.push('regen-job-01');
            delete creation._pendingRegen;
          }
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ ok: true, status: 'succeeded', jobId: regenPollMatch[2], creationId: creation.id, creation }),
          });
        }
        if (url.pathname === '/api/admin/studio/creations' && req.method() === 'GET') {
          const unreadCount = creations.filter((d) => !d.seenAtUtc).length;
          const lovedCount = creations.filter((d) => d.rating === 'love').length;
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              creations,
              unreadCount,
              totalCount: creations.length,
              lovedCount,
              ideas: [
                { id: 1, createdAtUtc: '2026-12-14T13:30:00Z', body: 'Try an architectural cutaway of a foghorn station.', status: 'queued', consumedByCreationId: null },
              ],
            }),
          });
        }
        if (url.pathname === '/api/admin/prompt-archive/stats' && req.method() === 'GET') {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ exists: true, totalPrompts: 14713, totalOccurrences: 18000, sources: [], years: [2022] }),
          });
        }
        if (url.pathname === '/api/admin/prompt-archive/search' && req.method() === 'GET') {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              exists: true,
              totalMatching: 1,
              page: 1,
              pageSize: 25,
              totalPages: 1,
              items: [{
                id: 4242,
                promptText: 'Ancient brass astrolabe floating above a misty harbor at dawn with full restored text.',
                kind: 'image',
                charLen: 86,
                occurrenceCount: 1,
                sources: ['gdocs-midjourney-all'],
                models: ['midjourney'],
              }],
            }),
          });
        }
        const creationGetMatch = /^\/api\/admin\/studio\/creations\/([^/]+)$/.exec(url.pathname);
        if (creationGetMatch && req.method() === 'GET') {
          const creation = creations.find((d) => d.id === decodeURIComponent(creationGetMatch[1]));
          if (!creation) {
            return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'Image creation not found.', code: 'creation_not_found' }) });
          }
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ creation }) });
        }
        const seenMatch = /^\/api\/admin\/studio\/creations\/([^/]+)\/seen$/.exec(url.pathname);
        if (seenMatch && req.method() === 'POST') {
          const creation = creations.find((d) => d.id === decodeURIComponent(seenMatch[1]));
          if (creation && !creation.seenAtUtc) creation.seenAtUtc = '2026-12-14T14:00:00Z';
          seenPosts.push(creation?.id || seenMatch[1]);
          const unreadCount = creations.filter((d) => !d.seenAtUtc).length;
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ ok: true, id: creation?.id, seenAtUtc: creation?.seenAtUtc, unreadCount }),
          });
        }
        const rateMatch = /^\/api\/admin\/studio\/creations\/([^/]+)\/rating$/.exec(url.pathname);
        if (rateMatch && req.method() === 'POST') {
          const creation = creations.find((d) => d.id === decodeURIComponent(rateMatch[1]));
          const body = JSON.parse(req.postData() || '{}');
          if (creation) {
            creation.rating = body.rating || '';
            if (!creation.seenAtUtc) creation.seenAtUtc = '2026-12-14T14:00:00Z';
          }
          ratingPosts.push({ id: creation?.id, rating: creation?.rating });
          const unreadCount = creations.filter((d) => !d.seenAtUtc).length;
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ ok: true, id: creation?.id, rating: creation?.rating, unreadCount }),
          });
        }
        if (url.pathname === '/api/jobs/studio-test-sky/images/google3/0') {
          return route.fulfill({ status: 200, contentType: 'image/png', body: pngCartoon });
        }
        if (url.pathname === '/api/jobs/studio-test-comic/images/gpt26-flare/0') {
          return route.fulfill({ status: 200, contentType: 'image/png', body: pngComic1 });
        }
        if (url.pathname === '/api/jobs/studio-test-comic/images/gpt26-flare/1') {
          if (failComicPage2 && !url.searchParams.has('thumb')) {
            return route.fulfill({ status: 500, contentType: 'text/plain', body: 'simulated failure' });
          }
          return route.fulfill({ status: 200, contentType: 'image/png', body: pngComic2 });
        }
        if (req.method() !== 'GET') return route.abort();
        return route.continue();
      });

      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (err) => errors.push(err.message));

      await page.goto(new URL('studio.html', base).href);
      await page.waitForSelector('#creation-st-sky-01 .studio-media-img');

      // Legacy #studio-lightbox must be gone.
      assert.equal(await page.locator('#studio-lightbox').count(), 0, `${run.name}: legacy #studio-lightbox removed.`);

      // Default collapsed sections keep the initial page short: idea panel closed with queued badge,
      // and zero drawers open by default (including on rejected creations).
      const initialCollapsed = await page.evaluate(() => ({
        ideaPanelOpen: document.getElementById('studio-idea-panel').open,
        ideaBadge: document.getElementById('studio-ideas-summary-badge').textContent,
        openDrawers: document.querySelectorAll('.studio-drawer').length,
        rejectedHasBox: Boolean(document.querySelector('#creation-st-rejected-03 .studio-rejection-box')),
      }));
      assert.equal(initialCollapsed.ideaPanelOpen, false, `${run.name}: New idea panel starts collapsed.`);
      assert.equal(initialCollapsed.ideaBadge, '1 queued', `${run.name}: collapsed New idea summary shows queued count.`);
      assert.equal(initialCollapsed.openDrawers, 0, `${run.name}: no Prompt & reasoning drawer opens by default (including rejected creations).`);
      assert.equal(initialCollapsed.rejectedHasBox, true, `${run.name}: rejected creation keeps compact rejection box visible.`);

      // Opening Prompt & reasoning on the comic creation leaves all nested trace/prompt accordions closed by default.
      await page.locator('#creation-st-comic-02 .studio-actions button', { hasText: 'Prompt & reasoning' }).click();
      const traceStates = await page.evaluate(() => {
        const secs = [...document.querySelectorAll('#creation-st-comic-02 details.studio-trace-section')];
        return { total: secs.length, openCount: secs.filter((d) => d.open).length };
      });
      assert.ok(traceStates.total >= 4, `${run.name}: comic reasoning drawer renders trace/prompt accordions.`);
      assert.equal(traceStates.openCount, 0, `${run.name}: every trace/prompt accordion starts collapsed inside Prompt & reasoning.`);

      // Long context summary badge wraps cleanly without overlapping the summary title on mobile.
      const ctxSummaryLayout = await page.evaluate(() => {
        const sum = document.querySelector('#creation-st-comic-02-context > summary');
        const title = sum.querySelector('.studio-trace-summary-title').getBoundingClientRect();
        const pill = sum.querySelector('.studio-pill').getBoundingClientRect();
        const sumRect = sum.getBoundingClientRect();
        const horizOverlap = Math.min(title.right, pill.right) - Math.max(title.left, pill.left);
        const vertOverlap = Math.min(title.bottom, pill.bottom) - Math.max(title.top, pill.top);
        return {
          overlaps: horizOverlap > 1 && vertOverlap > 1,
          pillOverflowsRight: pill.right > sumRect.right + 1,
          titleWidth: Math.round(title.width),
        };
      });
      assert.equal(ctxSummaryLayout.overlaps, false, `${run.name}: Context fed into ideation badge must not overlap title.`);
      assert.equal(ctxSummaryLayout.pillOverflowsRight, false, `${run.name}: Context summary badge stays within summary box.`);
      assert.ok(ctxSummaryLayout.titleWidth >= 140, `${run.name}: Context summary title stays wide enough to read.`);

      // Expanding Context fed into ideation renders favorites, multi-line prompts, rerun actions, and archive lookup on truncated items.
      await page.locator('#creation-st-comic-02-context > summary').click();
      const ctxText = await page.locator('#creation-st-comic-02-context').textContent();
      assert.ok(ctxText.includes('Favorited MultiImageClient prompts'), `${run.name}: renders favorited prompts group.`);
      assert.ok(ctxText.includes('with second line preserved intact.'), `${run.name}: renders full multi-line prompt text.`);
      const rerunHref = await page.locator('#creation-st-comic-02-context a', { hasText: 'Rerun in composer' }).nth(1).getAttribute('href');
      assert.equal(rerunHref, './?studioCreation=st-comic-02&ctxGroup=miicArchiveSamples&ctxIndex=0', `${run.name}: archive prompt links to composer rerun.`);
      const findHref = await page.locator('#creation-st-comic-02-context a', { hasText: 'Find full prompt in archive' }).first().getAttribute('href');
      assert.ok(findHref && findHref.startsWith('prompt-archive.html?q='), `${run.name}: truncated older trace item links to Prompt Archive search.`);
      if (run.phone) {
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${run.name}: expanded context actions stay within viewport width.`);
      }

      // Close drawer, then click "Page prompt" -> opens Final image prompts + ONLY the active page's prompt.
      await page.locator('#creation-st-comic-02 .studio-actions button', { hasText: 'Prompt & reasoning' }).click();
      await page.locator('#creation-st-comic-02 .studio-comic-bar button', { hasText: 'Page prompt' }).click();
      const pagePromptState = await page.evaluate(() => ({
        finalOpen: Boolean(document.getElementById('creation-st-comic-02-final-prompts')?.open),
        p1Open: Boolean(document.getElementById('creation-st-comic-02-prompt-p1')?.open),
        p2Open: Boolean(document.getElementById('creation-st-comic-02-prompt-p2')?.open),
        processOpen: Boolean(document.getElementById('creation-st-comic-02-process')?.open),
      }));
      assert.equal(pagePromptState.finalOpen, true, `${run.name}: Page prompt opens Final image prompts.`);
      assert.equal(pagePromptState.p1Open, true, `${run.name}: Page prompt opens the active page.`);
      assert.equal(pagePromptState.p2Open, false, `${run.name}: Page prompt keeps non-active pages closed.`);
      assert.equal(pagePromptState.processOpen, false, `${run.name}: Page prompt keeps Synthesis & process closed.`);
      await page.locator('#creation-st-comic-02 .studio-actions button', { hasText: 'Prompt & reasoning' }).click();

      // AI Art Studio rename, teaser subtitle & provenance pills (writer, image tool, generalized sources).
      assert.ok((await page.title()).includes('AI Art Studio'), `${run.name}: page title says AI Art Studio.`);
      const skyTeaser = await page.locator('#creation-st-sky-01 .studio-teaser').textContent();
      assert.equal(skyTeaser, 'Plate I: The Moon files an adverse-possession brief.', `${run.name}: creation card shows 1-line teaser subtitle.`);
      const skyHeader = await page.locator('#creation-st-sky-01 .studio-creation-meta').textContent();
      assert.ok(skyHeader.includes('wrote: Gemini 4 Neon'), `${run.name}: shows canonical writer model label.`);
      assert.ok(skyHeader.includes('img: Nano Banana 3'), `${run.name}: shows canonical image tool label.`);
      assert.ok(skyHeader.includes('my writing (2024)'), `${run.name}: shows generalized source category badge.`);
      assert.ok(skyHeader.includes('older prompt (2023)'), `${run.name}: shows older prompt source badge.`);

      // Multi-model single creation renders model-take switcher tabs + Explainer tab + Compare all grid + partial failure trace.
      const multiHeader = await page.locator('#creation-st-multi-04 .studio-creation-meta').textContent();
      assert.ok(multiHeader.includes('single · 3 takes + explainer'), `${run.name}: multi-model single creation shows take count plus explainer.`);
      await page.locator('#creation-st-multi-04 .studio-variant-tab', { hasText: 'Explainer (Nano Banana 3)' }).click();
      assert.equal(
        await page.locator('#creation-st-multi-04 .studio-variant-tab', { hasText: 'Explainer (Nano Banana 3)' }).getAttribute('aria-pressed'),
        'true',
        `${run.name}: clicking Explainer tab switches active take.`
      );
      await page.locator('#creation-st-multi-04 .studio-variant-tab', { hasText: 'Compare all' }).click();
      assert.equal(await page.locator('#creation-st-multi-04 .studio-variants-grid .studio-page-frame').count(), 4, `${run.name}: Compare all renders all 3 model takes plus explainer.`);
      if (run.phone) {
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${run.name}: Compare all grid causes no sideways overflow.`);
      }
      await page.locator('#creation-st-multi-04 .studio-variant-tab', { hasText: 'Single view' }).click();
      await page.locator('#creation-st-multi-04 .studio-variant-tab', { hasText: 'gpt-image-2.6 sunburst' }).click();
      await page.locator('#creation-st-multi-04 .studio-actions button', { hasText: 'Prompt & reasoning' }).click();
      await page.locator('#creation-st-multi-04-final-prompts > summary').click();
      const multiFinalText = await page.locator('#creation-st-multi-04-final-prompts').textContent();
      assert.ok(multiFinalText.includes('gpt-image-2.6 flare failed: safety filter'), `${run.name}: partial generator failure is visible in Final image prompt.`);
      assert.ok(multiFinalText.includes('Explainer edit prompt'), `${run.name}: Explainer edit prompt is shown in Final image prompt.`);
      await page.locator('#creation-st-multi-04 .studio-actions button', { hasText: 'Prompt & reasoning' }).click();

      if (run.phone) {
        const headerMetrics = await page.evaluate(() => ({
          height: Math.round(document.querySelector('body.studio-page header').getBoundingClientRect().height),
          overflow: document.documentElement.scrollWidth > innerWidth,
        }));
        assert.equal(headerMetrics.height, 46, `${run.name}: Studio phone header is a single 46 px row.`);
        assert.equal(headerMetrics.overflow, false, `${run.name}: Studio page has no sideways overflow.`);
      }

      // Click first creation's image to open shared MultiImageViewer.
      await page.locator('#creation-st-sky-01 .studio-media-img').click();
      await page.waitForFunction(() => !document.querySelector('.miv-overlay').hidden);
      await page.waitForFunction(() =>
        document.querySelector('.miv-dims').textContent.includes('600×400'));

      // Deduplicated title: must NOT repeat "Prior Use of the Sky — Prior Use of the Sky".
      const title1 = await page.locator('.miv-title').textContent();
      assert.equal(title1, 'Prior Use of the Sky', `${run.name}: identical creation/page title is deduplicated.`);

      if (!run.phone) {
        const desktop = await page.evaluate(() => ({
          mobileFs: document.querySelector('.miv-overlay').classList.contains('mobile-fullscreen'),
          statusDisplay: getComputedStyle(document.querySelector('.miv-status')).display,
          controlsDisplay: getComputedStyle(document.querySelector('.miv-mobile-controls')).display,
          stageBg: getComputedStyle(document.querySelector('.miv-stage')).backgroundColor,
          place: document.querySelector('.miv-place').textContent,
        }));
        assert.equal(desktop.mobileFs, false);
        assert.notEqual(desktop.statusDisplay, 'none');
        assert.equal(desktop.controlsDisplay, 'none');
        assert.equal(desktop.stageBg, 'rgb(0, 0, 0)');
        assert.equal(desktop.place, '1 / 7');

        // ArrowRight crosses from single creation into comic creation page 1, then page 2.
        await page.keyboard.press('ArrowRight');
        await page.waitForFunction(() => document.querySelector('.miv-place').textContent === '2 / 7');
        assert.ok((await page.locator('.miv-title').textContent()).includes('Night Ferry to Alameda'));

        await page.keyboard.press('ArrowRight');
        await page.waitForFunction(() => document.querySelector('.miv-place').textContent === '3 / 7');
        assert.ok((await page.locator('.miv-title').textContent()).includes('Mid-Channel'));

        // Next crosses into the multi-model single creation's Take 1/4, then jumps to Explainer (7 / 7).
        await page.keyboard.press('ArrowRight');
        await page.waitForFunction(() => document.querySelector('.miv-place').textContent === '4 / 7');
        assert.equal(await page.locator('.miv-title').textContent(), 'The Afternoon Enters the Treasury — gpt-image-2.6 sunburst');
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('ArrowRight');
        await page.waitForFunction(() => document.querySelector('.miv-place').textContent === '7 / 7');
        assert.equal(await page.locator('.miv-title').textContent(), 'The Afternoon Enters the Treasury — Explainer (Nano Banana 3)');

        // Ctrl+ArrowLeft jumps cleanly back to the first creation's start.
        await page.keyboard.press('Control+ArrowLeft');
        await page.keyboard.press('Control+ArrowLeft');
        await page.keyboard.press('Control+ArrowLeft');
        await page.waitForFunction(() => document.querySelector('.miv-place').textContent === '1 / 7');
        assert.equal(await page.locator('.miv-title').textContent(), 'Prior Use of the Sky');

        // Viewer details show Teaser, Artist note, Written by, Image tool (with endpoint), and Sources ABOVE the prompt.
        const viewerLayout = await page.evaluate(() => {
          const teaserEl = document.querySelector('.miv-status .studio-teaser');
          const noteEl = document.querySelector('.miv-status .studio-note-callout');
          const metaEl = document.querySelector('.miv-meta');
          const promptEl = document.querySelector('.miv-prompt');
          const accs = [...document.querySelectorAll('.miv-status details.studio-trace-section')];
          return {
            statusText: document.querySelector('.miv-status').textContent,
            teaserText: teaserEl?.textContent || '',
            noteAboveMeta: Boolean(noteEl && metaEl && noteEl.getBoundingClientRect().bottom <= metaEl.getBoundingClientRect().top + 2),
            metaAbovePrompt: Boolean(metaEl && promptEl && metaEl.getBoundingClientRect().bottom <= promptEl.getBoundingClientRect().top + 2),
            accordionCount: accs.length,
            openAccordions: accs.filter((a) => a.open).length,
          };
        });
        assert.equal(viewerLayout.teaserText, 'Plate I: The Moon files an adverse-possession brief.', `${run.name}: viewer details show teaser subtitle.`);
        assert.equal(viewerLayout.noteAboveMeta, true, `${run.name}: Artist note appears above provenance metadata.`);
        assert.equal(viewerLayout.metaAbovePrompt, true, `${run.name}: provenance metadata appears above prompt.`);
        assert.equal(viewerLayout.accordionCount, 3, `${run.name}: viewer renders 3 deep-dive accordions.`);
        assert.equal(viewerLayout.openAccordions, 0, `${run.name}: viewer deep-dive accordions start collapsed.`);
        assert.ok(viewerLayout.statusText.includes('Written by'), `${run.name}: viewer details show Written by.`);
        assert.ok(viewerLayout.statusText.includes('Gemini 4 Neon'), `${run.name}: viewer details show writer model.`);
        assert.ok(viewerLayout.statusText.includes('Image tool'), `${run.name}: viewer details show Image tool.`);
        assert.ok(viewerLayout.statusText.includes('Nano Banana 3'), `${run.name}: viewer details show image tool name.`);
        assert.ok(viewerLayout.statusText.includes('endpoint: google3'), `${run.name}: viewer details identify exact endpoint key.`);
        assert.ok(viewerLayout.statusText.includes('Sources'), `${run.name}: viewer details show Sources.`);
        assert.ok(viewerLayout.statusText.includes('my writing (2024)'), `${run.name}: viewer details show structured source.`);

        // Expand all 3 shared deep-dive accordions and verify prompt transformation, contents, and synthesis process without repeating top metadata.
        await page.locator('.miv-status details[data-viewer-section="transform"] > summary').click();
        const transformText = await page.locator('.miv-status details[data-viewer-section="transform"]').textContent();
        assert.ok(transformText.includes('Ink crosshatch with warm watercolor wash.'), `${run.name}: Prompt transformation shows style note.`);
        assert.ok(transformText.includes('No PromptSplit ran'), `${run.name}: Prompt transformation explains direct single render.`);

        await page.locator('.miv-status details[data-viewer-section="contents"] > summary').click();
        const contentsText = await page.locator('.miv-status details[data-viewer-section="contents"]').textContent();
        assert.ok(contentsText.includes('Zoning board sketch about lunar easement'), `${run.name}: Contents accordion shows sampled note.`);
        assert.ok(contentsText.includes('lunar easement'), `${run.name}: Contents accordion shows live Gmail query.`);
        assert.ok(contentsText.includes('Zoning agenda memo'), `${run.name}: Contents accordion shows sampled email.`);
        assert.equal(contentsText.includes('Cited sparks'), false, `${run.name}: Contents accordion does not duplicate top Sources row.`);

        await page.locator('.miv-status details[data-viewer-section="process"] > summary').click();
        const processText = await page.locator('.miv-status details[data-viewer-section="process"]').textContent();
        assert.ok(processText.includes('llm-kit'), `${run.name}: Synthesis accordion shows llm-kit engine.`);
        assert.ok(processText.includes('3,200 in'), `${run.name}: Synthesis accordion shows ideation tokens.`);
        assert.ok(processText.includes('Drafting zoning hearing gag'), `${run.name}: Synthesis accordion shows model thinking trace.`);
        assert.ok(processText.includes('studio-test-sky'), `${run.name}: Synthesis accordion shows render job ID.`);
        assert.equal(processText.includes('Total cost'), false, `${run.name}: Synthesis accordion does not duplicate top provenance table.`);

        // Atomic step check: stepping to comic creation clears previous creation's open accordions and shows comic's reviser/split plan.
        await page.keyboard.press('ArrowRight');
        await page.waitForFunction(() => document.querySelector('.miv-place').textContent === '2 / 7');
        const comicViewerState = await page.evaluate(() => ({
          openAccordions: [...document.querySelectorAll('.miv-status details.studio-trace-section')].filter((a) => a.open).length,
          statusText: document.querySelector('.miv-status').textContent,
        }));
        assert.equal(comicViewerState.openAccordions, 0, `${run.name}: stepping items atomically clears open accordions.`);
        assert.ok(comicViewerState.statusText.includes('Revised / split by'), `${run.name}: comic item shows Revised / split by.`);
        await page.locator('.miv-status details[data-viewer-section="transform"] > summary').click();
        const comicTransformText = await page.locator('.miv-status details[data-viewer-section="transform"]').textContent();
        assert.ok(comicTransformText.includes('Two beats fit boarding and mid-channel.'), `${run.name}: comic Prompt transformation shows PromptSplit decision.`);

        // Step back to first creation and test inline Regenerate right inside the viewer!
        await page.keyboard.press('ArrowLeft');
        await page.waitForFunction(() => document.querySelector('.miv-place').textContent === '1 / 7');

        // Love action inside viewer updates button state live.
        await page.locator('.miv-actions button', { hasText: 'Love' }).click();
        await page.waitForFunction(() =>
          [...document.querySelectorAll('.miv-actions button')].some((b) => b.textContent === 'Loved'));

        await page.locator('.miv-actions button', { hasText: 'Regenerate' }).click();
        await page.waitForSelector('[data-viewer-regen="st-sky-01"]');
        assert.equal(await page.evaluate(() => document.querySelector('.miv-overlay').hidden), false, `${run.name}: clicking Regenerate inside viewer keeps viewer open.`);
        await page.locator('[data-viewer-regen="st-sky-01"] [data-regen-model="st-sky-01"]').selectOption('gpt26-flare');
        const viewerPromptBox = page.locator('[data-viewer-regen="st-sky-01"] [data-regen-prompt="st-sky-01"]');
        await viewerPromptBox.fill('Viewer regen prompt');
        // Typing space/f/? and ArrowRight in the prompt box must NOT navigate away or close the viewer.
        await viewerPromptBox.type(' with f? test');
        await page.keyboard.press('ArrowRight');
        assert.equal(await page.locator('.miv-place').textContent(), '1 / 7', `${run.name}: typing/arrows in viewer regen prompt does not step items.`);
        assert.equal(await page.evaluate(() => document.querySelector('.miv-help').hidden), true, `${run.name}: typing ? in viewer regen prompt does not open help.`);

        await page.locator('[data-viewer-regen="st-sky-01"] button', { hasText: 'Generate' }).click();
        await page.waitForFunction(() =>
          document.querySelector('.miv-place').textContent === '2 / 8' &&
          document.querySelector('.miv-title').textContent.includes('Regen · gpt-image-2.6 flare'),
        { timeout: 6000 });
        const regenViewerText = await page.locator('.miv-status').textContent();
        assert.ok(regenViewerText.includes('endpoint: gpt26-flare'), `${run.name}: viewer switches to new regen take with endpoint metadata.`);
        assert.ok(regenViewerText.includes('Viewer regen prompt with f? test'), `${run.name}: new regen take displays edited prompt.`);

        await page.keyboard.press('Escape');
        await page.waitForFunction(() => document.querySelector('.miv-overlay').hidden);

        // Feed card synced with the take generated inside the viewer, and feed Regenerate drawer shares the same form component.
        assert.equal(
          await page.evaluate(() => [...document.querySelectorAll('#creation-st-sky-01 .studio-variant-tab')].some((t) => t.textContent.includes('Regen · gpt-image-2.6 flare'))),
          true,
          `${run.name}: feed card reflects take generated inside viewer.`
        );
        await page.locator('#creation-st-sky-01 .studio-actions button', { hasText: 'Regenerate' }).click();
        await page.waitForSelector('[data-regen-drawer="st-sky-01"]');
        assert.equal(await page.locator('[data-regen-drawer="st-sky-01"] button', { hasText: 'Reset prompt' }).count(), 1, `${run.name}: feed card and viewer share the same Regenerate component.`);
        await page.locator('[data-regen-drawer="st-sky-01"] button', { hasText: 'Close' }).click();

        // Clicking "Open in composer" from a Studio creation loads its sourcePrompt into #prompt without error.
        await page.locator('#creation-st-sky-01 .studio-actions button', { hasText: 'Prompt & reasoning' }).click();
        await Promise.all([
          page.waitForURL((u) => !u.pathname.endsWith('studio.html')),
          page.locator('#creation-st-sky-01 a', { hasText: 'Open in composer' }).click(),
        ]);
        await page.waitForFunction((expected) => {
          const box = document.getElementById('prompt');
          return Boolean(box && box.value === expected);
        }, creations[0].sourcePrompt, { timeout: 10000 });
        assert.equal((await page.locator('#send-error').textContent()).trim(), '', `${run.name}: Open in composer must not show an error.`);
        assert.equal(new URL(page.url()).searchParams.has('studioCreation'), false, `${run.name}: studioCreation query param is cleared after loading.`);

        // Rerunning an old archive prompt from Studio Context loads the raw prompt text without the [year · source] prefix.
        await page.goto(new URL('studio.html', base).href);
        await page.waitForSelector('#creation-st-comic-02 .studio-actions button');
        await page.locator('#creation-st-comic-02 .studio-actions button', { hasText: 'Prompt & reasoning' }).click();
        await page.locator('#creation-st-comic-02-context > summary').click();
        await Promise.all([
          page.waitForURL((u) => !u.pathname.endsWith('studio.html')),
          page.locator('#creation-st-comic-02-context a[href*="ctxGroup=miicArchiveSamples"]').first().click(),
        ]);
        const expectedArchivePrompt = 'A vast, dark seascape filled with blues and purples, depicting the Kraken sleeping deep below the surface.';
        await page.waitForFunction((expected) => {
          const box = document.getElementById('prompt');
          return Boolean(box && box.value === expected);
        }, expectedArchivePrompt, { timeout: 10000 });
        assert.equal((await page.locator('#send-error').textContent()).trim(), '', `${run.name}: Rerun in composer from context shows no error.`);
        assert.equal(new URL(page.url()).searchParams.has('ctxGroup'), false, `${run.name}: ctxGroup query param is cleared after loading.`);

        // Clicking "Find full prompt in archive" on a truncated pre-fix item opens prompt-archive.html and runs search.
        await page.goto(new URL('studio.html', base).href);
        await page.waitForSelector('#creation-st-comic-02 .studio-actions button');
        await page.locator('#creation-st-comic-02 .studio-actions button', { hasText: 'Prompt & reasoning' }).click();
        await page.locator('#creation-st-comic-02-context > summary').click();
        await Promise.all([
          page.waitForURL((u) => u.pathname.endsWith('prompt-archive.html')),
          page.locator('#creation-st-comic-02-context a', { hasText: 'Find full prompt in archive' }).first().click(),
        ]);
        await page.waitForSelector('.pa-card');
        assert.ok((await page.locator('#pa-query').inputValue()).includes('astrolabe'), `${run.name}: prompt-archive.html fills search box from ?q=.`);
        assert.equal(await page.locator('#pa-sort').inputValue(), 'relevance', `${run.name}: ?q= search sorts by relevance.`);
        assert.ok((await page.locator('.pa-card').first().textContent()).includes('full restored text'), `${run.name}: prompt-archive.html renders search result.`);

        assert.deepEqual(errors, []);
        console.log(`PASS ${run.name}: Studio viewer, Open in composer, Rerun old context prompt, and Find in archive.`);
        await context.close();
        continue;
      }

      // Phone portrait & compact landscape checks: opens edge-to-edge #000 fullscreen.
      const fs = await page.evaluate(() => {
        const overlay = document.querySelector('.miv-overlay');
        const win = document.querySelector('.miv-window');
        const stage = document.querySelector('.miv-stage');
        const status = document.querySelector('.miv-status');
        const controls = document.querySelector('.miv-mobile-controls');
        const img = document.querySelector('.miv-img');
        const winRect = win.getBoundingClientRect();
        const imgRect = img.getBoundingClientRect();
        return {
          mobileFs: overlay.classList.contains('mobile-fullscreen'),
          winW: Math.round(winRect.width),
          winH: Math.round(winRect.height),
          winTop: Math.round(winRect.top),
          winLeft: Math.round(winRect.left),
          imgH: Math.round(imgRect.height),
          innerWidth,
          innerHeight,
          stageBg: getComputedStyle(stage).backgroundColor,
          statusDisplay: getComputedStyle(status).display,
          controlsDisplay: getComputedStyle(controls).display,
          placeDisplay: getComputedStyle(document.querySelector('.miv-place')).display,
          hudDisplay: getComputedStyle(document.querySelector('.miv-hud')).display,
        };
      });
      assert.equal(fs.mobileFs, true, `${run.name}: opens directly into mobile-fullscreen.`);
      assert.equal(fs.winTop, 0);
      assert.equal(fs.winLeft, 0);
      assert.equal(fs.winW, fs.innerWidth);
      assert.equal(fs.winH, fs.innerHeight);
      assert.equal(fs.imgH, fs.innerHeight, `${run.name}: fullscreen image uses full viewport height (no top/bottom bars).`);
      assert.equal(fs.stageBg, 'rgb(0, 0, 0)');
      assert.equal(fs.statusDisplay, 'none');
      assert.equal(fs.controlsDisplay, 'flex');
      assert.equal(fs.placeDisplay, 'none');
      assert.equal(fs.hudDisplay, 'none');

      if (shotsDir && run.landscape) {
        await page.screenshot({ path: path.join(shotsDir, 'studio-770x277-fullscreen.png') });
      }

      // Stage tap toggles subtle corner controls cleanly.
      await page.locator('.miv-stage').click({ position: { x: 100, y: 120 } });
      await page.waitForFunction(() => document.querySelector('.miv-overlay').classList.contains('mobile-chrome-hidden'));
      await page.locator('.miv-stage').click({ position: { x: 100, y: 120 } });
      await page.waitForFunction(() => !document.querySelector('.miv-overlay').classList.contains('mobile-chrome-hidden'));

      // Swipe left crosses from single-image creation 1 into multi-page comic creation 2 page 1!
      await dispatchStageSwipe(page, 'left');
      await page.waitForFunction(() => document.querySelector('.miv-place').textContent === '2 / 7');
      assert.equal(
        await page.evaluate(() => document.querySelector('.miv-overlay').classList.contains('mobile-fullscreen')),
        true,
        `${run.name}: swipe keeps uncluttered fullscreen.`
      );
      assert.equal(
        await page.evaluate(() => document.querySelector('.miv-overlay').classList.contains('mobile-chrome-hidden')),
        false,
        `${run.name}: swipe does not accidentally toggle chrome.`
      );

      // Tap details -> side/bottom details fits strictly inside viewport with sticky bar and no HUD overlap.
      await page.locator('.miv-mobile-details').click();
      const details = await page.evaluate(() => {
        const winRect = document.querySelector('.miv-window').getBoundingClientRect();
        const barStyle = getComputedStyle(document.querySelector('.miv-mobile-status-bar'));
        const hudDisplay = getComputedStyle(document.querySelector('.miv-hud')).display;
        return {
          mobileFs: document.querySelector('.miv-overlay').classList.contains('mobile-fullscreen'),
          sideStatus: document.querySelector('.miv-window').classList.contains('side-status'),
          barDisplay: barStyle.display,
          barPosition: barStyle.position,
          hudDisplay,
          winTop: Math.round(winRect.top),
          winBottom: Math.round(winRect.bottom),
          winLeft: Math.round(winRect.left),
          winRight: Math.round(winRect.right),
          innerWidth,
          innerHeight,
        };
      });
      assert.equal(details.mobileFs, false);
      assert.equal(details.barDisplay, 'flex');
      assert.equal(details.barPosition, 'sticky');
      assert.equal(details.hudDisplay, 'none');
      assert.ok(details.winTop >= 0 && details.winBottom <= details.innerHeight + 1,
        `${run.name}: Studio details window stays within vertical viewport (${details.winTop}..${details.winBottom} vs ${details.innerHeight}).`);
      assert.ok(details.winLeft >= 0 && details.winRight <= details.innerWidth + 1,
        `${run.name}: Studio details window stays within horizontal viewport.`);
      if (run.landscape) {
        assert.equal(details.sideStatus, true, `${run.name}: landscape details uses side column beside image.`);
        if (shotsDir) {
          await page.screenshot({ path: path.join(shotsDir, 'studio-770x277-details.png') });
        }
      }

      // Tap Love inside details view -> updates live button label.
      await page.locator('.miv-actions button', { hasText: 'Love' }).click();
      await page.waitForFunction(() =>
        [...document.querySelectorAll('.miv-actions button')].some((b) => b.textContent === 'Loved'));

      // Tap Regenerate inside mobile viewer details -> stays open inline without sideways overflow.
      await page.locator('.miv-actions button', { hasText: 'Regenerate' }).click();
      await page.waitForSelector('[data-viewer-regen="st-comic-02"]');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${run.name}: in-viewer Regenerate causes no horizontal overflow.`);
      await page.locator('[data-viewer-regen="st-comic-02"] button', { hasText: 'Close' }).click();
      await page.waitForFunction(() => !document.querySelector('[data-viewer-regen="st-comic-02"]'));

      // Return to fullscreen via sticky fullscreen button, then test load error + retry recovery on page 2.
      await page.locator('.miv-enter-fullscreen').click();
      assert.equal(await page.evaluate(() => document.querySelector('.miv-overlay').classList.contains('mobile-fullscreen')), true);

      await dispatchStageSwipe(page, 'left');
      await page.waitForFunction(() => !document.querySelector('.miv-failed').hidden);
      assert.equal(await page.locator('.miv-failed-retry').isVisible(), true);
      assert.equal(await page.locator('.miv-failed-details').isVisible(), true);

      failComicPage2 = false;
      await page.locator('.miv-failed-retry').click();
      await page.waitForFunction(() =>
        document.querySelector('.miv-failed').hidden &&
        document.querySelector('.miv-dims').textContent.includes('420×600'));

      // Phone Back button closes the viewer cleanly.
      await page.goBack();
      await page.waitForFunction(() => document.querySelector('.miv-overlay').hidden);
      // Comic card synced to page 2 after viewing page 2 and closing.
      assert.ok((await page.locator('#creation-st-comic-02 .studio-comic-bar').textContent()).includes('Page 2 of 2'));

      assert.deepEqual(errors, []);
      console.log(`PASS ${run.name}: Studio mobile fullscreen, cross-creation swipe, landscape details fit, live rating, error retry, Back exit.`);
      await context.close();
    }
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
