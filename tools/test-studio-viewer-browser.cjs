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
      styleLabel: 'Far Side Gag Cartoon',
      authorModel: 'gemini-4-neon',
      imageModels: ['google3'],
      splitWriterModel: '',
      studioNote: 'A zoning-board hearing where the Moon sits quietly with a briefcase and necktie.',
      sourcePrompt: "A single-panel Far Side style gag cartoon: 'The Moon's easement predates the subdivision.'",
      details: {
        teaser: 'Plate I: The Moon files an adverse-possession brief.',
        sources: [
          { category: 'my writing', id: 'note:1', label: 'zoning board sketch', year: 2024, url: 'https://example.com/note/1', imageUrl: '' },
          { category: 'older prompt', id: 'pa:2', label: 'sky easement note', year: 2023, url: '', imageUrl: '' },
        ],
        renderJobs: [
          { jobId: 'studio-test-sky', pageNum: 1, generator: 'google3', role: 'primary', size: '600x400', detail: 'high', costUsd: 0.04, ok: true },
        ],
        sections: [
          {
            title: 'Run & Parameters',
            badge: 'Gemini 4 Neon · 3:2',
            blocks: [
              { type: 'kv', items: [['Triggered by', 'schedule'], ['Aspect ratio', '3:2'], ['Temporal era', 'Unconstrained (50.0%)'], ['Ideation tokens', '3,200 in / 640 out ($0.0410)']] },
            ],
          },
          {
            title: 'Sampled Idea Cloud & Inputs',
            badge: '2 items · 50,000 eligible',
            blocks: [
              { type: 'text', label: 'Live Gmail Query', text: 'lunar easement' },
              {
                type: 'items',
                items: [
                  { label: '[my writing · 2024] Zoning board sketch about lunar easement', url: 'https://example.com/note/1', imageUrl: '' },
                  { label: '[email] Zoning agenda memo', url: 'https://mail.google.com/mail/u/0/#all/abc', imageUrl: '' },
                ],
              },
            ],
          },
          {
            title: 'Prompt & Style',
            badge: 'single',
            blocks: [
              { type: 'text', label: 'Style Note', text: 'Ink crosshatch with warm watercolor wash.' },
              { type: 'code', label: 'Source Prompt', text: "A single-panel Far Side style gag cartoon: 'The Moon's easement predates the subdivision.'" },
            ],
          },
          {
            title: 'Model Reasoning',
            badge: '44 chars',
            blocks: [
              { type: 'code', label: 'Gemini 4 Neon', text: 'Drafting zoning hearing gag for lunar easement.' },
            ],
          },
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
      styleLabel: 'Ligne Claire Nocturne',
      authorModel: 'gemini-4-neon',
      imageModels: ['gpt26-flare'],
      splitWriterModel: 'manager-gemini-4-neon',
      studioNote: 'Two-page fog crossing across the estuary.',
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
      details: {
        teaser: '',
        sources: [{ category: 'places & travel', id: 'place:1', label: 'Alameda ferry', year: 2026, url: '', imageUrl: '' }],
        renderJobs: [
          { jobId: 'studio-test-comic', pageNum: 1, generator: 'gpt26-flare', role: 'primary', size: '420x600', detail: 'high', costUsd: 0.04, ok: true },
          { jobId: 'studio-test-comic-2', pageNum: 2, generator: 'gpt26-flare', role: 'primary', size: '420x600', detail: 'high', costUsd: 0.04, ok: true },
        ],
        sections: [
          {
            title: 'Run & Parameters',
            badge: 'Gemini 4 Neon · 2:3',
            blocks: [
              { type: 'kv', items: [['Split plan', '2 pages · shape 2:3 — Two beats fit boarding and mid-channel.']] },
            ],
          },
          {
            title: 'Sampled Idea Cloud & Inputs',
            badge: '1 item',
            blocks: [
              { type: 'items', items: [{ label: '[recent prompt] Full multi-line prompt\nwith second line preserved intact.', url: '', imageUrl: '' }] },
            ],
          },
          {
            title: 'Prompt & Style',
            badge: 'comic',
            blocks: [
              { type: 'text', label: 'Comic Split Instruction', text: 'Keep each page wordless with strong silhouette contrast.' },
            ],
          },
        ],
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
      styleLabel: 'Woodcut',
      authorModel: 'gemini-4-neon',
      imageModels: ['google3'],
      splitWriterModel: '',
      studioNote: 'Attempt rejected by upstream safety filter.',
      sourcePrompt: 'An engraving of a lighthouse in a gale.',
      pages: [],
      details: {
        teaser: '',
        sources: [],
        renderJobs: [],
        sections: [
          { title: 'Model Reasoning', badge: '1 block', blocks: [{ type: 'text', label: 'Notes', text: 'Detailed author rationale.' }] },
        ],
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
      styleLabel: 'Cel Animation Film Still',
      authorModel: 'gpt-6.3-astra',
      imageModels: ['gpt26-sunburst', 'google3'],
      splitWriterModel: '',
      studioNote: 'Primary take plus companion Descriptor Take 2.',
      sourcePrompt: 'Remove the gold. It is obstructing the afternoon.',
      pages: [
        {
          pageNum: 1,
          title: 'The Afternoon Enters the Treasury',
          imageUrl: '/api/jobs/studio-test-sky/images/google3/0',
          prompt: 'Remove the gold. It is obstructing the afternoon.',
          width: 600,
          height: 400,
          generator: 'gpt26-sunburst',
        },
        {
          pageNum: 2,
          title: 'Descriptor',
          imageUrl: '/api/jobs/studio-test-comic/images/gpt26-flare/0',
          prompt: 'Add concise callout labels explaining the projected afternoon mural.',
          width: 420,
          height: 600,
          generator: 'google3',
        },
      ],
      details: {
        teaser: '',
        sources: [{ category: 'older prompt', id: 's:1', role: 'anchor', contribution: 'Core gold-vs-afternoon conceit', label: 'treasury note', year: 2026, url: 'https://example.com/src/1', imageUrl: '' }],
        summary: {
          creativeIntent: {
            mode: 'satire',
            goal: 'Show officials prioritizing abstract decor over gold reserves.',
            surfaceClaim: 'Gold obstructs the afternoon.',
            actualTarget: 'Aesthetic bureaucracy.',
            unwantedMisreadings: ['A heist movie'],
            textDependency: 'essential',
          },
          roles: {
            author: 'GPT-6.3 Astra',
            draftGenerator: 'gpt26-sunburst',
            reviewers: ['Opus 5.6', 'Gemini 4 Neon'],
            finalGenerators: ['gpt26-sunburst'],
            splitWriter: '',
            descriptorGenerator: 'google3',
          },
          usedCount: 1,
          sampledCount: 2,
          blindVerdict: {
            status: 'understood',
            roundsRun: 1,
            selectedRound: 1,
            summary: 'Round 1 of 1 selected (understood by fresh viewers)',
            finalCheckTarget: 'Descriptor Take 2 (google3)',
            finalCheckModel: 'Gemini 4 Neon',
          },
        },
        renderJobs: [
          { jobId: 'job-multi', pageNum: 1, generator: 'gpt26-sunburst', role: 'primary', detail: 'standard', ok: true, costUsd: 0.25 },
          { jobId: 'job-multi-desc', pageNum: 2, generator: 'google3', role: 'descriptor', detail: 'high', ok: true, costUsd: 0.058 },
        ],
        sections: [
          {
            title: 'Sampled Idea Cloud & Inputs',
            badge: '1 used / 2 sampled',
            blocks: [
              {
                type: 'items',
                label: 'Used Inspirations (1 of 2)',
                items: [
                  {
                    label: '[older prompt · 2mo ago] Remove the gold. It is obstructing the afternoon.',
                    meta: 'older prompt · 2mo ago',
                    text: 'Remove the gold. It is obstructing the afternoon. ' + 'Detailed treasury context sentence. '.repeat(12),
                    role: 'anchor',
                    contribution: 'Core gold-vs-afternoon conceit',
                    url: 'https://example.com/src/1',
                    imageUrl: '',
                    used: true,
                  },
                ],
              },
              {
                type: 'items',
                label: 'Other Sampled Items — Not Used (1)',
                collapsibleGroup: true,
                items: [
                  {
                    label: '[email · 1mo ago] Unused newsletter promo text.',
                    meta: 'email · 1mo ago',
                    text: 'Unused newsletter promo text.',
                    url: '',
                    imageUrl: '',
                    used: false,
                  },
                ],
              },
            ],
          },
          {
            title: 'Draft & Critique Debate',
            badge: '1 round · understood',
            blocks: [
              {
                type: 'round',
                round: 1,
                visualRound: 1,
                stage: 'visual',
                specTag: 'gpt26-sunburst · standard/low · with Descriptor',
                testedDescriptor: true,
                understoodWell: true,
                selectedForFinal: true,
                isFinalRound: false,
                revisionApplied: false,
                revisionType: 'keep_best',
                authorLabel: 'GPT-6.3 Astra',
                images: [{ label: 'Draft Round 1', url: '/api/jobs/studio-test-sky/images/google3/0', imageUrl: '/api/jobs/studio-test-sky/images/google3/0' }],
                viewers: [{ model: 'Opus 5.6', stateless: true, text: 'Fresh reading: officials clearing gold bars to admire afternoon light.' }],
                problemDiagnosed: '',
                intendedChange: 'Keep Round 1 winner for final render.',
                preserveElements: ['Sunlight beam across vault floor'],
                comparison: 'Viewer caught the joke immediately.',
                revisionSummary: 'Keeping Round 1.',
                promptDiff: null,
              },
            ],
          },
          {
            title: 'Prompt & Style',
            badge: 'single + descriptor',
            blocks: [
              { type: 'code', label: 'Descriptor Take 2 Edit', text: 'Add concise callout labels explaining the projected afternoon mural.' },
            ],
          },
        ],
      },
      estimatedCostUsd: 0.308,
      localJobIds: ['job-multi', 'job-multi-desc'],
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
      let failComicPage2 = run.phone;
      const regenRequests = [];
      const feedbackRequests = [];

      await context.route('**/*', (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.origin !== new URL(base).origin) return route.abort();
        const fbStartMatch = /^\/api\/admin\/studio\/creations\/([^/]+)\/feedback$/.exec(url.pathname);
        if (fbStartMatch && req.method() === 'POST') {
          const creation = creations.find((d) => d.id === decodeURIComponent(fbStartMatch[1]));
          const body = JSON.parse(req.postData() || '{}');
          feedbackRequests.push(body);
          if (!creation) {
            return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'Image creation not found.' }) });
          }
          creation._pendingFeedback = { feedbackJobId: 'fb-test-01', body };
          return route.fulfill({
            status: 202,
            contentType: 'application/json',
            body: JSON.stringify({
              ok: true,
              feedbackJobId: 'fb-test-01',
              creationId: creation.id,
              status: 'running',
              stage: 'reviewing',
              stageDetail: 'Requesting feedback from 1 model...',
              reviewsDone: 0,
              reviewsTotal: (body.reviewerModels || []).length,
              creation,
            }),
          });
        }
        const fbPollMatch = /^\/api\/admin\/studio\/creations\/([^/]+)\/feedback\/([^/]+)$/.exec(url.pathname);
        if (fbPollMatch && req.method() === 'GET') {
          const creation = creations.find((d) => d.id === decodeURIComponent(fbPollMatch[1]));
          if (!creation) {
            return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'Image creation not found.' }) });
          }
          if (creation._pendingFeedback) {
            const fbBody = creation._pendingFeedback.body;
            creation.details.sections.push({
              title: 'Reader Feedback & Revision',
              badge: `${(fbBody.reviewerModels || []).length} reviewer · Gemini 4 Neon`,
              blocks: [
                { type: 'kv', items: [['Input mode', fbBody.inputMode], ['LLM cost', '$0.0310']] },
                { type: 'text', label: 'Blind Reader: Claude Opus 5.5', text: 'Cold read (did they get it?):\nThe Moon attends a zoning hearing.\n\nWhat was awesome:\nThe briefcase detail.' },
                { type: 'text', label: 'Author Revision Summary (Gemini 4 Neon)', text: 'Made the easement ledger bold and visible on the table.' },
                { type: 'code', label: 'Revised Prompt / Script', text: 'Revised prompt with larger easement ledger in foreground.' },
              ],
            });
            delete creation._pendingFeedback;
          }
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              ok: true,
              feedbackJobId: fbPollMatch[2],
              creationId: creation.id,
              status: 'succeeded',
              stage: 'done',
              stageDetail: 'Saved feedback from 1 reviewer and revision.',
              reviewsDone: 1,
              reviewsTotal: 1,
              revisedCreationId: '',
              creation,
            }),
          });
        }
        const regenStartMatch = /^\/api\/admin\/studio\/creations\/([^/]+)\/regenerate$/.exec(url.pathname);
        if (regenStartMatch && req.method() === 'POST') {
          const creation = creations.find((d) => d.id === decodeURIComponent(regenStartMatch[1]));
          const body = JSON.parse(req.postData() || '{}');
          regenRequests.push(body);
          if (!creation) {
            return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'Image creation not found.' }) });
          }
          const mode = body.mode || 'base';
          const isFullComic = mode === 'comic_all_pages' || mode === 'comic_resplit';
          const nextJobId = `${isFullComic ? 'cregen' : 'regen'}-job-${String(regenRequests.length).padStart(2, '0')}`;
          creation._pendingRegen = {
            jobId: nextJobId,
            mode,
            sourceImagePageIndex: body.sourceImagePageIndex ?? null,
            generator: body.generator,
            prompt: body.prompt,
            pagePrompts: Array.isArray(body.pagePrompts) ? body.pagePrompts : null,
            splitWriter: body.splitWriter || '',
            splitInstruction: body.splitInstruction || '',
            styleNote: body.styleNote || '',
            shape: body.shape,
            detail: body.detail,
          };
          return route.fulfill({
            status: 202,
            contentType: 'application/json',
            body: JSON.stringify({
              ok: true,
              status: 'running',
              mode,
              jobId: nextJobId,
              creationId: creation.id,
              generator: body.generator,
              generatorLabel: body.generator === 'gpt26-flare' ? 'gpt-image-2.6 flare (fast)' : body.generator,
            }),
          });
        }
        const regenPollMatch = /^\/api\/admin\/studio\/creations\/([^/]+)\/regenerate\/([^/]+)$/.exec(url.pathname);
        if (regenPollMatch && req.method() === 'GET') {
          const creation = creations.find((d) => d.id === decodeURIComponent(regenPollMatch[1]));
          if (!creation) {
            return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'Image creation not found.' }) });
          }
          let regeneratedCreation = null;
          let regeneratedCreationId = '';
          if (creation._pendingRegen) {
            const pending = creation._pendingRegen;
            const gen = pending.generator;
            const label = gen === 'gpt26-flare' ? 'gpt-image-2.6 flare (fast)' : (gen === 'google3' ? 'Nano Banana 3' : gen);
            const isFullComic = pending.mode === 'comic_all_pages' || pending.mode === 'comic_resplit';
            if (isFullComic) {
              const newId = `regen-comic-${String(regenRequests.length).padStart(2, '0')}`;
              const pageSpecs = Array.isArray(pending.pagePrompts) && pending.pagePrompts.length > 0
                ? pending.pagePrompts
                : [
                    { title: 'Page 1', prompt: 'Re-split page 1' },
                    { title: 'Page 2', prompt: 'Re-split page 2' },
                  ];
              const newPages = pageSpecs.map((p, idx) => ({
                pageNum: idx + 1,
                title: p.title || `Page ${idx + 1}`,
                imageUrl: idx === 0
                  ? '/api/jobs/studio-test-sky/images/google3/0'
                  : '/api/jobs/studio-test-comic/images/gpt26-flare/1',
                prompt: p.prompt || '',
                width: 420,
                height: 600,
                generator: gen,
              }));
              regeneratedCreation = {
                id: newId,
                createdAtUtc: '2026-12-25T03:40:00Z',
                title: `${creation.title} (${label})`,
                kind: 'comic',
                styleLabel: creation.styleLabel,
                authorModel: creation.authorModel,
                imageModels: [gen],
                splitWriterModel: pending.mode === 'comic_resplit' ? pending.splitWriter : creation.splitWriterModel,
                studioNote: creation.studioNote,
                sourcePrompt: pending.mode === 'comic_resplit' ? (pending.prompt || creation.sourcePrompt) : creation.sourcePrompt,
                pages: newPages,
                details: {
                  teaser: creation.details?.teaser || '',
                  sources: creation.details?.sources || [],
                  regeneratedFromId: creation.id,
                  regenerationMode: pending.mode,
                  renderJobs: newPages.map((p, idx) => ({
                    jobId: `${pending.jobId}-p${idx + 1}`,
                    pageNum: idx + 1,
                    generator: gen,
                    role: 'primary',
                    detail: pending.detail,
                    size: '420x600',
                    costUsd: 0.05,
                    ok: true,
                  })),
                  sections: [
                    {
                      title: 'Regeneration',
                      badge: `${newPages.length} pages · ${label}`,
                      blocks: [
                        { type: 'kv', items: [['Source comic', creation.id], ['Mode', pending.mode], ['Image model', label]] },
                      ],
                    },
                  ],
                },
                estimatedCostUsd: 0.05 * newPages.length,
                localJobIds: newPages.map((_, idx) => `${pending.jobId}-p${idx + 1}`),
                seenAtUtc: null,
                rating: '',
                replies: [],
                status: 'published',
                errorMessage: '',
              };
              regeneratedCreationId = newId;
              creations.unshift(regeneratedCreation);
              if (!Array.isArray(creation.details.comicRegens)) creation.details.comicRegens = [];
              creation.details.comicRegens.push({
                regeneratedCreationId: newId,
                mode: pending.mode,
                generator: gen,
                pageCount: newPages.length,
                createdAtUtc: regeneratedCreation.createdAtUtc,
              });
            } else {
              const isDesc = pending.mode === 'descriptor';
              const nextPageNum = creation.pages.length + 1;
              creation.pages = [
                ...creation.pages,
                {
                  pageNum: nextPageNum,
                  title: isDesc ? `Descriptor · ${label}` : `Regen · ${label}`,
                  imageUrl: '/api/jobs/studio-test-comic/images/gpt26-flare/0',
                  prompt: pending.prompt,
                  width: 420,
                  height: 600,
                  generator: gen,
                },
              ];
              creation.details.renderJobs.push({
                jobId: pending.jobId,
                pageNum: nextPageNum,
                generator: gen,
                role: isDesc ? 'descriptor' : 'regenerated',
                sourceImagePageIndex: pending.sourceImagePageIndex,
                detail: pending.detail,
                size: '420x600',
                costUsd: 0.04,
                ok: true,
              });
              if (!creation.imageModels.includes(gen)) creation.imageModels.push(gen);
              creation.localJobIds.push(pending.jobId);
            }
            delete creation._pendingRegen;
          }
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              ok: true,
              status: 'succeeded',
              stage: 'done',
              stageDetail: regeneratedCreation ? `Published new ${regeneratedCreation.pages.length}-page comic.` : '',
              jobId: regenPollMatch[2],
              creationId: creation.id,
              regeneratedCreationId,
              regeneratedCreation,
              creation,
            }),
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

      assert.equal(await page.locator('#studio-lightbox').count(), 0, `${run.name}: legacy #studio-lightbox removed.`);

      // Default collapsed sections keep the initial page short.
      const initialCollapsed = await page.evaluate(() => ({
        ideaPanelOpen: document.getElementById('studio-idea-panel').open,
        ideaBadge: document.getElementById('studio-ideas-summary-badge').textContent,
        openDrawers: document.querySelectorAll('.studio-drawer').length,
        rejectedHasBox: Boolean(document.querySelector('#creation-st-rejected-03 .studio-rejection-box')),
      }));
      assert.equal(initialCollapsed.ideaPanelOpen, false);
      assert.equal(initialCollapsed.ideaBadge, '1 queued');
      assert.equal(initialCollapsed.openDrawers, 0);
      assert.equal(initialCollapsed.rejectedHasBox, true);

      // Opening Prompt & reasoning renders generic details.sections accordions, all collapsed by default.
      await page.locator('#creation-st-comic-02 .studio-actions button', { hasText: 'Prompt & reasoning' }).click();
      const traceStates = await page.evaluate(() => {
        const secs = [...document.querySelectorAll('#creation-st-comic-02 details.studio-trace-section')];
        return { total: secs.length, openCount: secs.filter((d) => d.open).length };
      });
      assert.ok(traceStates.total >= 4, `${run.name}: comic reasoning drawer renders generic details sections + final prompts.`);
      assert.equal(traceStates.openCount, 0, `${run.name}: every section accordion starts collapsed.`);

      // Page prompt button opens Final image prompts + ONLY active page.
      await page.locator('#creation-st-comic-02 .studio-actions button', { hasText: 'Prompt & reasoning' }).click();
      await page.locator('#creation-st-comic-02 .studio-comic-bar button', { hasText: 'Page prompt' }).click();
      const pagePromptState = await page.evaluate(() => ({
        finalOpen: Boolean(document.getElementById('creation-st-comic-02-final-prompts')?.open),
        p1Open: Boolean(document.getElementById('creation-st-comic-02-prompt-p1')?.open),
        p2Open: Boolean(document.getElementById('creation-st-comic-02-prompt-p2')?.open),
      }));
      assert.equal(pagePromptState.finalOpen, true);
      assert.equal(pagePromptState.p1Open, true);
      assert.equal(pagePromptState.p2Open, false);
      await page.locator('#creation-st-comic-02 .studio-actions button', { hasText: 'Prompt & reasoning' }).click();

      // Teaser subtitle & provenance pills.
      assert.ok((await page.title()).includes('AI Art Studio'));
      assert.equal(await page.locator('#creation-st-sky-01 .studio-teaser').textContent(), 'Plate I: The Moon files an adverse-possession brief.');
      const skyHeader = await page.locator('#creation-st-sky-01 .studio-creation-meta').textContent();
      assert.ok(skyHeader.includes('wrote: Gemini 4 Neon'));
      assert.ok(skyHeader.includes('img: Nano Banana 3'));
      assert.ok(skyHeader.includes('my writing (2024)'));
      assert.ok(skyHeader.includes('older prompt (2023)'));

      // Single + Descriptor take switcher + Compare all grid.
      const multiHeader = await page.locator('#creation-st-multi-04 .studio-creation-meta').textContent();
      assert.ok(multiHeader.includes('single · 1 take + descriptor'), `${run.name}: shows single + descriptor label (got: ${multiHeader}).`);
      await page.locator('#creation-st-multi-04 .studio-variant-tab', { hasText: 'Descriptor (Nano Banana 3)' }).click();
      await page.locator('#creation-st-multi-04 .studio-variant-tab', { hasText: 'Compare all' }).click();
      assert.equal(await page.locator('#creation-st-multi-04 .studio-variants-grid .studio-page-frame').count(), 2);
      await page.locator('#creation-st-multi-04 .studio-variant-tab', { hasText: 'Single view' }).click();

      if (run.phone) {
        const headerMetrics = await page.evaluate(() => ({
          height: Math.round(document.querySelector('body.studio-page header').getBoundingClientRect().height),
          overflow: document.documentElement.scrollWidth > innerWidth,
        }));
        assert.equal(headerMetrics.height, 46);
        assert.equal(headerMetrics.overflow, false);
      }

      // Open MultiImageViewer.
      await page.locator('#creation-st-sky-01 .studio-media-img').click();
      await page.waitForFunction(() => !document.querySelector('.miv-overlay').hidden);
      await page.waitForFunction(() => document.querySelector('.miv-dims').textContent.includes('600×400'));
      assert.equal(await page.locator('.miv-title').textContent(), 'Prior Use of the Sky');

      if (!run.phone) {
        const readStageClearance = () => page.evaluate(() => {
          const overlay = document.querySelector('.miv-overlay');
          const stage = document.querySelector('.miv-stage');
          const status = document.querySelector('.miv-status');
          const place = document.querySelector('.miv-place');
          const hud = document.querySelector('.miv-hud');
          const overlap = (a, b) =>
            a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0 &&
            a.left < b.right - 0.5 && a.right > b.left + 0.5 &&
            a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
          const stageRect = stage.getBoundingClientRect();
          const placeRect = place.getBoundingClientRect();
          const hudRect = hud.getBoundingClientRect();
          const currentTick = hud.querySelector('.miv-tick.current');
          return {
            sideStatus: document.querySelector('.miv-window').classList.contains('side-status'),
            placeInStatus: status.contains(place) && !stage.contains(place),
            hudOnOverlay: hud.parentElement === overlay && !stage.contains(hud),
            placeVisible: getComputedStyle(place).display !== 'none' && placeRect.width > 0 && placeRect.height > 0,
            hudVisible: !hud.hidden && getComputedStyle(hud).display !== 'none' && hudRect.width > 0 && hudRect.height > 0,
            placeOverlapsStage: overlap(placeRect, stageRect),
            hudOverlapsStage: overlap(hudRect, stageRect),
            tickCount: hud.querySelectorAll('.miv-tick').length,
            currentTickText: currentTick ? currentTick.textContent : '',
          };
        });

        assert.equal(await page.locator('.miv-place').textContent(), '1 / 5');
        const landscapeClear = await readStageClearance();
        assert.equal(landscapeClear.placeInStatus, true, `${run.name}: .miv-place lives in .miv-status, not .miv-stage.`);
        assert.equal(landscapeClear.hudOnOverlay, true, `${run.name}: .miv-hud lives on .miv-overlay, not .miv-stage.`);
        assert.equal(landscapeClear.placeVisible, true, `${run.name}: .miv-place visible on desktop.`);
        assert.equal(landscapeClear.hudVisible, true, `${run.name}: .miv-hud visible on desktop.`);
        assert.equal(landscapeClear.placeOverlapsStage, false, `${run.name}: .miv-place must not overlap .miv-stage.`);
        assert.equal(landscapeClear.hudOverlapsStage, false, `${run.name}: .miv-hud must not overlap .miv-stage.`);
        assert.equal(landscapeClear.currentTickText, '1');
        if (shotsDir) {
          await page.screenshot({ path: path.join(shotsDir, 'desktop-viewer-landscape.png') });
        }

        await page.keyboard.press('ArrowRight');
        await page.waitForFunction(() => document.querySelector('.miv-place').textContent === '2 / 5');
        await page.waitForFunction(() => document.querySelector('.miv-dims').textContent.includes('420×600'));
        assert.ok((await page.locator('.miv-title').textContent()).includes('Night Ferry to Alameda'));
        const portraitClear = await readStageClearance();
        assert.equal(portraitClear.sideStatus, true, `${run.name}: portrait image uses side-status layout.`);
        assert.equal(portraitClear.placeOverlapsStage, false, `${run.name}: portrait .miv-place must not overlap .miv-stage.`);
        assert.equal(portraitClear.hudOverlapsStage, false, `${run.name}: portrait .miv-hud must not overlap .miv-stage.`);
        assert.equal(portraitClear.currentTickText, '2');
        if (shotsDir) {
          await page.screenshot({ path: path.join(shotsDir, 'desktop-viewer-portrait.png') });
        }

        await page.keyboard.press('ArrowLeft');
        await page.waitForFunction(() => document.querySelector('.miv-place').textContent === '1 / 5');

        // Wide 4:1 aspect (bottom-status layout) & tight 740x680 desktop with full 21-tick preload runway:
        // verify neither .miv-place nor .miv-hud ever overlaps .miv-stage in bottom-status or narrow desktop.
        await page.evaluate(() => {
          document.documentElement.setAttribute('data-theme', 'dark');
        });
        if (shotsDir) {
          await page.screenshot({ path: path.join(shotsDir, 'desktop-viewer-dark.png') });
        }
        await page.evaluate(() => {
          document.documentElement.removeAttribute('data-theme');
        });

        // Viewer renders generic details.sections accordions cleanly.
        const viewerLayout = await page.evaluate(() => {
          const accs = [...document.querySelectorAll('.miv-status details.studio-trace-section')];
          return {
            statusText: document.querySelector('.miv-status').textContent,
            accordionCount: accs.length,
            openAccordions: accs.filter((a) => a.open).length,
          };
        });
        assert.equal(viewerLayout.accordionCount, 5, `${run.name}: 4 details sections + Render Jobs accordion.`);
        assert.equal(viewerLayout.openAccordions, 0);
        assert.ok(viewerLayout.statusText.includes('endpoint: google3'));

        await page.locator('.miv-status details[data-viewer-section="sec-1"] > summary').click();
        const sampledText = await page.locator('.miv-status details[data-viewer-section="sec-1"]').textContent();
        assert.ok(sampledText.includes('lunar easement'));
        assert.ok(sampledText.includes('Zoning agenda memo'));

        // Inline Regenerate with SOTA-first dropdown + separator bar + ✓ done markers + taller prompt + custom W:H & Descriptor edit mode.
        await page.locator('.miv-actions button', { hasText: 'Regenerate' }).click();
        await page.waitForSelector('[data-viewer-regen="st-sky-01"]');
        const regenUi = await page.evaluate(() => {
          const form = document.querySelector('[data-viewer-regen="st-sky-01"]');
          const sel = form.querySelector('[data-regen-model="st-sky-01"]');
          const groups = [...sel.querySelectorAll('optgroup')].map((g) => g.label);
          const hasSeparator = Boolean(sel.querySelector('option[data-sota-separator="1"][disabled]'));
          const g3Opt = sel.querySelector('option[value="google3"]');
          const ta = form.querySelector('[data-regen-prompt="st-sky-01"]');
          const rect = ta.getBoundingClientRect();
          return {
            groups,
            hasSeparator,
            g3Text: g3Opt ? g3Opt.textContent : '',
            taRows: ta.rows,
            taHeight: rect.height,
          };
        });
        if (regenUi.groups.length >= 2) {
          assert.equal(regenUi.groups[0], 'SOTA Models', `${run.name}: SOTA Models optgroup must appear first.`);
          assert.equal(regenUi.hasSeparator, true, `${run.name}: separator bar must divide SOTA and Other Models.`);
        }
        assert.ok(regenUi.g3Text.includes('✓ done'), `${run.name}: already-done generator must be marked ✓ done (got '${regenUi.g3Text}').`);
        assert.ok(regenUi.taRows >= 10 && regenUi.taHeight >= 190, `${run.name}: prompt textarea must give generous height (rows=${regenUi.taRows}, h=${regenUi.taHeight}).`);

        await page.locator('[data-viewer-regen="st-sky-01"] [data-regen-model="st-sky-01"]').selectOption('gpt26-flare');
        await page.locator('[data-viewer-regen="st-sky-01"] [data-regen-shape="st-sky-01"]').fill('4:1');
        await page.locator('[data-viewer-regen="st-sky-01"] [data-regen-detail="st-sky-01"]').selectOption('max');
        await page.locator('[data-viewer-regen="st-sky-01"] [data-regen-prompt="st-sky-01"]').fill('Wide lunar panorama');
        await page.locator('[data-viewer-regen="st-sky-01"] button', { hasText: 'Generate' }).click();
        await page.waitForFunction(() =>
          document.querySelector('.miv-place').textContent === '2 / 6' &&
          document.querySelector('.miv-title').textContent.includes('Regen · gpt-image-2.6 flare (fast)'),
        { timeout: 6000 });
        assert.equal(regenRequests[0].mode, 'base');
        assert.equal(regenRequests[0].shape, '4:1');
        assert.equal(regenRequests[0].detail, 'max');
        const wideClear = await readStageClearance();
        assert.equal(wideClear.placeOverlapsStage, false, `${run.name}: wide regen .miv-place must not overlap .miv-stage.`);
        assert.equal(wideClear.hudOverlapsStage, false, `${run.name}: wide regen .miv-hud must not overlap .miv-stage.`);

        // Reopen Regenerate on Take 2 and switch via the prominent Descriptor image toggle button!
        await page.locator('.miv-actions button', { hasText: 'Regenerate' }).click();
        await page.waitForSelector('[data-viewer-regen="st-sky-01"]');
        const baseModeAttr = await page.locator('[data-viewer-regen="st-sky-01"] [data-regen-mode-group="st-sky-01"]').getAttribute('data-active-mode');
        assert.equal(baseModeAttr, 'base');
        await page.locator('[data-viewer-regen="st-sky-01"] [data-regen-mode-btn="descriptor"]').click();
        const descModeAttr = await page.locator('[data-viewer-regen="st-sky-01"] [data-regen-mode-group="st-sky-01"]').getAttribute('data-active-mode');
        assert.equal(descModeAttr, 'descriptor');
        const descNoteText = await page.locator('[data-viewer-regen="st-sky-01"] [data-regen-mode-note="st-sky-01"]').textContent();
        assert.ok(descNoteText.includes('Descriptor image'), `Expected Descriptor banner, got: ${descNoteText}`);
        const descBtnText = await page.locator('[data-viewer-regen="st-sky-01"] button.studio-btn-primary').textContent();
        assert.equal(descBtnText, 'Generate Descriptor');
        await page.locator('[data-viewer-regen="st-sky-01"] [data-regen-model="st-sky-01"]').selectOption('google3');
        await page.locator('[data-viewer-regen="st-sky-01"] [data-regen-prompt="st-sky-01"]').fill('Add 4 crisp callouts labeling the Moon briefcase, gavel, easement map, and clerk.');
        await page.locator('[data-viewer-regen="st-sky-01"] button.studio-btn-primary').click();
        await page.waitForFunction(() =>
          document.querySelector('.miv-place').textContent === '3 / 7' &&
          document.querySelector('.miv-title').textContent.includes('Descriptor'),
        { timeout: 6000 });
        assert.equal(regenRequests[1].mode, 'descriptor');
        assert.equal(regenRequests[1].sourceImagePageIndex, 1);

        // Inline Feedback & revise inside the full-page viewer (blind visual test -> auto-opens Reader Feedback & Revision section).
        await page.locator('.miv-actions button', { hasText: 'Feedback & revise' }).click();
        await page.waitForSelector('[data-viewer-feedback="st-sky-01"]');
        await page.locator('[data-viewer-feedback="st-sky-01"] [data-feedback-mode="st-sky-01"]').selectOption('images_only');
        await page.locator('[data-viewer-feedback="st-sky-01"] [data-feedback-focus="st-sky-01"]').fill('Check if the zoning joke lands visually without text.');
        await page.locator('[data-viewer-feedback="st-sky-01"] [data-feedback-submit="st-sky-01"]').click();
        await page.waitForFunction(() => {
          const secs = [...document.querySelectorAll('.miv-status details.studio-trace-section')];
          return secs.some((d) => d.open && d.textContent.includes('Reader Feedback & Revision') && d.textContent.includes('easement ledger'));
        }, { timeout: 6000 });
        assert.equal(feedbackRequests.length, 1);
        assert.equal(feedbackRequests[0].inputMode, 'images_only');
        assert.equal(feedbackRequests[0].focusInstruction, 'Check if the zoning joke lands visually without text.');
        assert.ok(feedbackRequests[0].reviewerModels.length >= 1);

        await page.keyboard.press('Escape');
        await page.waitForFunction(() => document.querySelector('.miv-overlay').hidden);

        // Card-level Feedback & revise drawer toggles cleanly and reveals re-render controls when checked.
        await page.locator('#creation-st-comic-02 .studio-actions button', { hasText: 'Feedback & revise' }).click();
        await page.waitForSelector('[data-feedback-drawer="st-comic-02"]');
        await page.locator('[data-feedback-drawer="st-comic-02"] [data-feedback-rerender="st-comic-02"]').check();
        assert.equal(await page.locator('[data-feedback-drawer="st-comic-02"] [data-feedback-split-writer="st-comic-02"]').isVisible(), true);
        await page.locator('#creation-st-comic-02 .studio-actions button', { hasText: 'Feedback & revise' }).click();

        // Background scroll sync: navigating inside the viewer scrolls the feed behind it,
        // and clicking outside on the backdrop lands cleanly on the viewed card below the sticky header.
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
        await page.locator('#creation-st-sky-01 .studio-media-img').click();
        await page.waitForFunction(() => !document.querySelector('.miv-overlay').hidden);
        const startScrollY = await page.evaluate(() => window.scrollY);
        // Step forward across cards to the last creation (st-multi-04, take 2).
        for (let step = 0; step < 4; step++) {
          await page.keyboard.press('ArrowRight');
        }
        await page.waitForFunction(() => document.querySelector('.miv-title').textContent.includes('The Afternoon Enters the Treasury'));
        // Verify new compact summary card, collapsed creative goal toggle, clipped long Idea Cloud item + Open source pill, collapsed unused group, and structured Round card!
        const summaryCheck = await page.evaluate(() => {
          const card = document.querySelector('.miv-status .studio-summary-card');
          const intentDet = card?.querySelector('details.studio-intent-toggle');
          return {
            hasCard: Boolean(card),
            cardText: card?.textContent || '',
            intentOpenInitially: Boolean(intentDet?.open),
          };
        });
        assert.equal(summaryCheck.hasCard, true, `${run.name}: st-multi-04 renders .studio-summary-card.`);
        assert.equal(summaryCheck.intentOpenInitially, false, `${run.name}: creative goal starts collapsed for blind-first viewing.`);
        assert.ok(summaryCheck.cardText.includes('GPT-6.3 Astra') && summaryCheck.cardText.includes('Opus 5.6'));
        await page.locator('.miv-status details[data-viewer-section="sec-0"] > summary').click();
        const cloudCheck = await page.evaluate(() => {
          const sec = document.querySelector('.miv-status details[data-viewer-section="sec-0"]');
          const toggleBtn = sec?.querySelector('button.studio-context-toggle');
          const sourceLink = sec?.querySelector('a.studio-source-link-pill');
          const unusedGrp = sec?.querySelector('details.studio-nested-group');
          return {
            hasToggle: Boolean(toggleBtn),
            toggleText: toggleBtn?.textContent || '',
            sourceLinkText: sourceLink?.textContent || '',
            unusedOpen: Boolean(unusedGrp?.open),
          };
        });
        assert.equal(cloudCheck.hasToggle, true, `${run.name}: long Idea Cloud item clips with Show full text toggle.`);
        assert.equal(cloudCheck.sourceLinkText, 'Open source', `${run.name}: external link uses compact pill instead of wrapping full body.`);
        assert.equal(cloudCheck.unusedOpen, false, `${run.name}: unused sampled items start collapsed.`);
        await page.locator('.miv-status details[data-viewer-section="sec-1"] > summary').click();
        const roundCardText = await page.locator('.miv-status details[data-viewer-section="sec-1"] .studio-round-card').textContent();
        assert.ok(roundCardText.includes('Fresh Stateless Viewer · Opus 5.6') && roundCardText.includes('Selected for final'));
        const scrollWhileOpen = await page.evaluate(() => window.scrollY);
        assert.ok(scrollWhileOpen > startScrollY + 200, `${run.name}: background feed should scroll while moving inside viewer (start=${startScrollY}, open=${scrollWhileOpen}).`);
        // Click outside on the backdrop to close.
        await page.mouse.click(8, 8);
        await page.waitForFunction(() => document.querySelector('.miv-overlay').hidden);
        const landedDesktop = await page.evaluate(() => {
          const header = document.querySelector('body.studio-page header');
          const card = document.getElementById('creation-st-multi-04');
          const hRect = header.getBoundingClientRect();
          const cRect = card.getBoundingClientRect();
          const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
          return {
            scrollY: window.scrollY,
            maxScroll,
            headerBottom: hRect.bottom,
            cardTop: cRect.top,
            cardBottom: cRect.bottom,
            activeId: document.activeElement?.id || '',
          };
        });
        assert.ok(landedDesktop.cardTop >= landedDesktop.headerBottom - 2, `${run.name}: landed card should sit below sticky header (cardTop=${landedDesktop.cardTop}, headerBottom=${landedDesktop.headerBottom}).`);
        assert.ok(
          landedDesktop.cardTop <= landedDesktop.headerBottom + 40 || Math.abs(landedDesktop.scrollY - landedDesktop.maxScroll) <= 4,
          `${run.name}: landed card should align near top below sticky header (cardTop=${landedDesktop.cardTop}, headerBottom=${landedDesktop.headerBottom}, scrollY=${landedDesktop.scrollY}/${landedDesktop.maxScroll}).`,
        );
        assert.equal(landedDesktop.activeId, 'creation-st-multi-04', `${run.name}: keyboard focus should move to the landed creation card.`);

        // All-pages mode scrolls to the exact page frame navigated to inside the viewer.
        await page.locator('#creation-st-comic-02 .studio-comic-bar button', { hasText: 'All pages' }).click();
        await page.locator('#creation-st-comic-02-page-0 .studio-media-img').click();
        await page.waitForFunction(() => !document.querySelector('.miv-overlay').hidden);
        await page.keyboard.press('ArrowRight');
        await page.waitForFunction(() => document.querySelector('.miv-title').textContent.includes('Mid-Channel'));
        await page.mouse.click(8, 8);
        await page.waitForFunction(() => document.querySelector('.miv-overlay').hidden);
        const landedAllPages = await page.evaluate(() => {
          const header = document.querySelector('body.studio-page header');
          const frame = document.getElementById('creation-st-comic-02-page-1');
          return {
            headerBottom: header.getBoundingClientRect().bottom,
            frameTop: frame.getBoundingClientRect().top,
            activeId: document.activeElement?.id || '',
          };
        });
        assert.ok(landedAllPages.frameTop >= landedAllPages.headerBottom - 2 && landedAllPages.frameTop <= landedAllPages.headerBottom + 40,
          `${run.name}: All-pages close should land directly on Page 2 frame (frameTop=${landedAllPages.frameTop}, headerBottom=${landedAllPages.headerBottom}).`);
        assert.equal(landedAllPages.activeId, 'creation-st-comic-02-page-1');

        // Opening and immediately closing without navigating should preserve exact scroll offset.
        await page.evaluate(() => window.scrollTo({ top: 220, behavior: 'instant' }));
        await page.locator('#creation-st-sky-01 .studio-media-img').click();
        await page.waitForFunction(() => !document.querySelector('.miv-overlay').hidden);
        const scrollBeforeClose = await page.evaluate(() => window.scrollY);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => document.querySelector('.miv-overlay').hidden);
        const unchangedScrollY = await page.evaluate(() => window.scrollY);
        assert.ok(Math.abs(unchangedScrollY - scrollBeforeClose) <= 2, `${run.name}: closing without navigating should preserve scrollY (before=${scrollBeforeClose}, after=${unchangedScrollY}).`);

        // Full-comic regeneration on st-comic-02: defaults to Entire comic (all pages), supports re-split sub-mode,
        // publishes a new linked 2-page comic at the top of the feed, and updates ✓ done markers on the original comic.
        await page.locator('#creation-st-comic-02 .studio-actions button', { hasText: 'Regenerate' }).click();
        const comicRegenBox = page.locator('[data-regen-drawer="st-comic-02"]');
        await comicRegenBox.waitFor({ state: 'visible' });
        const comicModeCheck = await comicRegenBox.evaluate((root) => {
          const bar = root.querySelector('[data-regen-mode-group="st-comic-02"]');
          const modeBtns = [...root.querySelectorAll('[data-regen-mode-btn]')].map((b) => b.dataset.regenModeBtn);
          const pageTas = [...root.querySelectorAll('textarea[data-regen-page-prompt]')].map((t) => t.value);
          const flareOpt = root.querySelector('select[data-regen-model="st-comic-02"] option[value="gpt26-flare"]');
          const genBtnText = root.querySelector('button.studio-btn-primary')?.textContent?.trim() || '';
          return {
            activeMode: bar?.dataset.activeMode || '',
            modeBtns,
            pageTas,
            flareDone: flareOpt?.dataset.alreadyDone || '',
            genBtnText,
          };
        });
        assert.equal(comicModeCheck.activeMode, 'comic_all_pages', `${run.name}: comic Regenerate should default to comic_all_pages.`);
        assert.deepEqual(comicModeCheck.modeBtns, ['comic', 'base', 'descriptor'], `${run.name}: comic Regenerate shows 3-button toggle bar.`);
        assert.equal(comicModeCheck.pageTas.length, 2, `${run.name}: comic_all_pages renders editable prompts for all 2 core pages.`);
        assert.ok(comicModeCheck.pageTas[0].includes('sodium lamps') && comicModeCheck.pageTas[1].includes('bay fog'));
        assert.equal(comicModeCheck.flareDone, '1', `${run.name}: gpt26-flare should be marked ✓ done for full comic.`);
        assert.equal(comicModeCheck.genBtnText, 'Generate 2-page comic');

        // Switch to Re-split sub-mode and verify saved Comic Split Instruction + split writer + button label.
        await comicRegenBox.locator('[data-regen-comic-sub="comic_resplit"]').click();
        assert.equal(await comicRegenBox.locator('[data-regen-mode-group="st-comic-02"]').getAttribute('data-active-mode'), 'comic_resplit');
        assert.equal(await comicRegenBox.locator('[data-regen-split-writer="st-comic-02"]').isVisible(), true);
        assert.ok((await comicRegenBox.locator('[data-regen-split-instruction="st-comic-02"]').inputValue()).includes('silhouette contrast'));
        assert.equal((await comicRegenBox.locator('button.studio-btn-primary').textContent()).trim(), 'Split & generate comic');

        // Switch back to Keep existing 2 page prompts, edit Page 2, choose google3, and generate the full comic.
        await comicRegenBox.locator('[data-regen-comic-sub="comic_all_pages"]').click();
        await comicRegenBox.locator('textarea[data-regen-page-prompt="1"]').fill('Page 2 edited: gantry cranes glowing amber in thick harbor mist.');
        await comicRegenBox.locator('select[data-regen-model="st-comic-02"]').selectOption('google3');
        const regenCountBeforeComic = regenRequests.length;
        await comicRegenBox.locator('button.studio-btn-primary', { hasText: 'Generate 2-page comic' }).click();
        await page.waitForSelector('#creation-regen-comic-03', { timeout: 10000 });
        assert.equal(regenRequests.length, regenCountBeforeComic + 1);
        const comicReq = regenRequests[regenRequests.length - 1];
        assert.equal(comicReq.mode, 'comic_all_pages');
        assert.equal(comicReq.generator, 'google3');
        assert.equal(comicReq.pagePrompts.length, 2);
        assert.ok(comicReq.pagePrompts[1].prompt.includes('gantry cranes glowing amber'));
        assert.ok((await page.locator('#creation-regen-comic-03 h2').textContent()).includes('Night Ferry to Alameda (Nano Banana 3)'));
        assert.equal(await page.locator('#creation-regen-comic-03 .studio-comic-bar').isVisible(), true);
        // Reopening Regenerate on original st-comic-02 now shows google3 as ✓ done in full-comic mode too.
        await page.locator('#creation-st-comic-02 .studio-actions button', { hasText: 'Regenerate' }).click();
        await page.locator('[data-regen-drawer="st-comic-02"]').waitFor({ state: 'visible' });
        const google3DoneAfter = await page.locator('[data-regen-drawer="st-comic-02"] select[data-regen-model="st-comic-02"] option[value="google3"]').getAttribute('data-already-done');
        assert.equal(google3DoneAfter, '1', `${run.name}: google3 should now be marked ✓ done on st-comic-02 after full-comic regen.`);

        // Feedback completion auto-opened Prompt & reasoning on st-sky-01; Open in composer loads sourcePrompt cleanly.
        const skySourcePrompt = creations.find((c) => c.id === 'st-sky-01').sourcePrompt;
        assert.equal(await page.locator('#creation-st-sky-01 .studio-actions button', { hasText: 'Prompt & reasoning' }).getAttribute('aria-expanded'), 'true');
        await Promise.all([
          page.waitForURL((u) => !u.pathname.endsWith('studio.html')),
          page.locator('#creation-st-sky-01 a', { hasText: 'Open in composer' }).click(),
        ]);
        await page.waitForFunction((expected) => {
          const box = document.getElementById('prompt');
          return Boolean(box && box.value === expected);
        }, skySourcePrompt, { timeout: 10000 });
        assert.equal((await page.locator('#send-error').textContent()).trim(), '');
        assert.deepEqual(errors, []);
        console.log(`PASS ${run.name}: Studio v5 details, open W:H regen, viewer, and Open in composer.`);
        await context.close();
        continue;
      }

      // Phone portrait & landscape fullscreen checks.
      const fs = await page.evaluate(() => ({
        mobileFs: document.querySelector('.miv-overlay').classList.contains('mobile-fullscreen'),
        statusDisplay: getComputedStyle(document.querySelector('.miv-status')).display,
      }));
      assert.equal(fs.mobileFs, true);
      assert.equal(fs.statusDisplay, 'none');

      await dispatchStageSwipe(page, 'left');
      await page.waitForFunction(() => document.querySelector('.miv-place').textContent === '2 / 5');
      await page.locator('.miv-mobile-details').click();
      const phoneDetailsClear = await page.evaluate(() => {
        const stage = document.querySelector('.miv-stage');
        const status = document.querySelector('.miv-status');
        const place = document.querySelector('.miv-place');
        const hud = document.querySelector('.miv-hud');
        const stageRect = stage.getBoundingClientRect();
        const placeRect = place.getBoundingClientRect();
        const overlaps =
          stageRect.width > 0 && stageRect.height > 0 && placeRect.width > 0 && placeRect.height > 0 &&
          placeRect.left < stageRect.right - 0.5 && placeRect.right > stageRect.left + 0.5 &&
          placeRect.top < stageRect.bottom - 0.5 && placeRect.bottom > stageRect.top + 0.5;
        return {
          placeInStatus: status.contains(place) && !stage.contains(place),
          placeOverlapsStage: overlaps,
          hudHidden: hud.hidden || getComputedStyle(hud).display === 'none',
        };
      });
      assert.equal(phoneDetailsClear.placeInStatus, true, `${run.name}: phone details .miv-place stays in .miv-status.`);
      assert.equal(phoneDetailsClear.placeOverlapsStage, false, `${run.name}: phone details .miv-place must not overlap .miv-stage.`);
      assert.equal(phoneDetailsClear.hudHidden, true, `${run.name}: phone details keeps .miv-hud hidden.`);
      if (shotsDir && run.name === 'Pixel 7 portrait') {
        await page.screenshot({ path: path.join(shotsDir, 'phone-details-viewer.png') });
      }
      await page.locator('.miv-actions button', { hasText: 'Love' }).click();
      await page.waitForFunction(() =>
        [...document.querySelectorAll('.miv-actions button')].some((b) => b.textContent === 'Loved'));

      await page.locator('.miv-enter-fullscreen').click();
      await dispatchStageSwipe(page, 'left');
      await page.waitForFunction(() => !document.querySelector('.miv-failed').hidden);
      failComicPage2 = false;
      await page.locator('.miv-failed-retry').click();
      await page.waitForFunction(() =>
        document.querySelector('.miv-failed').hidden &&
        document.querySelector('.miv-dims').textContent.includes('420×600'));

      await page.goBack();
      await page.waitForFunction(() => document.querySelector('.miv-overlay').hidden);
      const landedPhone = await page.evaluate(() => {
        const header = document.querySelector('body.studio-page header');
        const card = document.getElementById('creation-st-comic-02');
        const comicBar = card.querySelector('.studio-comic-bar strong')?.textContent || '';
        const hRect = header.getBoundingClientRect();
        const cRect = card.getBoundingClientRect();
        const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        return {
          scrollY: window.scrollY,
          maxScroll,
          headerBottom: hRect.bottom,
          cardTop: cRect.top,
          comicBar,
          activeId: document.activeElement?.id || '',
        };
      });
      assert.ok(landedPhone.scrollY > 100, `${run.name}: phone back-close should scroll feed to st-comic-02 (scrollY=${landedPhone.scrollY}).`);
      assert.ok(landedPhone.cardTop >= landedPhone.headerBottom - 2, `${run.name}: phone landed card should sit below sticky header (cardTop=${landedPhone.cardTop}, headerBottom=${landedPhone.headerBottom}).`);
      assert.ok(
        landedPhone.cardTop <= landedPhone.headerBottom + 40 || Math.abs(landedPhone.scrollY - landedPhone.maxScroll) <= 4,
        `${run.name}: phone landed card should align below header (cardTop=${landedPhone.cardTop}, headerBottom=${landedPhone.headerBottom}).`,
      );
      assert.ok(landedPhone.comicBar.includes('Page 2 of 2'), `${run.name}: phone landed comic card should show synced Page 2 of 2 (got: ${landedPhone.comicBar}).`);
      assert.equal(landedPhone.activeId, 'creation-st-comic-02');
      assert.deepEqual(errors, []);
      console.log(`PASS ${run.name}: Studio v5 mobile fullscreen, swipe, details, rating, and error retry.`);
      await context.close();
    }

    // Stress-test full 21-tick preload runway + N/M indicator across both tight side-status (740x680)
    // and ultra-wide 4:1 bottom-status (1400x900) layouts.
    const stressCtx = await browser.newContext({ viewport: { width: 740, height: 680 } });
    const stressPage = await stressCtx.newPage();
    const stressErrors = [];
    stressPage.on('pageerror', (err) => stressErrors.push(err.message));
    const pngWide = makePng(1200, 300, (x, y, w, h) => [
      Math.round(40 + 140 * (x / w)),
      Math.round(80 + 90 * (y / h)),
      150,
    ]);
    await stressPage.route('**/stress-viewer-img/*', (route) => {
      const body = route.request().url().includes('/wide-') ? pngWide : pngComic1;
      return route.fulfill({ status: 200, contentType: 'image/png', body });
    });
    const wwwroot = path.resolve(__dirname, '../MultiImageClient/Ui/wwwroot');
    await stressPage.goto(new URL('healthz', base).href);
    await stressPage.setContent('<html><body></body></html>');
    await stressPage.addStyleTag({ path: path.join(wwwroot, 'viewer.css') });
    await stressPage.addScriptTag({ path: path.join(wwwroot, 'viewer.js') });
    await stressPage.evaluate(() => {
      window.stressViewer = window.MultiImageViewer.create({
        items: () => Array.from({ length: 25 }, (_, i) => ({
          id: `item-${i}`,
          url: i === 13 ? `/stress-viewer-img/wide-${i}` : `/stress-viewer-img/tall-${i}`,
          width: i === 13 ? 1200 : 420,
          height: i === 13 ? 300 : 600,
          title: `Stress item ${i + 1}`,
          prompt: `Prompt for item ${i + 1}`,
        })),
      });
      window.stressViewer.open('item-12');
    });
    await stressPage.waitForFunction(() =>
      document.querySelector('.miv-place')?.textContent === '13 / 25' &&
      document.querySelectorAll('.miv-tick').length === 21);
    const readStressClearance = () => stressPage.evaluate(() => {
      const stage = document.querySelector('.miv-stage').getBoundingClientRect();
      const place = document.querySelector('.miv-place').getBoundingClientRect();
      const hud = document.querySelector('.miv-hud').getBoundingClientRect();
      const overlap = (a, b) =>
        a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0 &&
        a.left < b.right - 0.5 && a.right > b.left + 0.5 &&
        a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
      return {
        sideStatus: document.querySelector('.miv-window').classList.contains('side-status'),
        ticks: document.querySelectorAll('.miv-tick').length,
        currentText: document.querySelector('.miv-tick.current')?.textContent || '',
        placeOverlapsStage: overlap(place, stage),
        hudOverlapsStage: overlap(hud, stage),
      };
    });
    const tightSide = await readStressClearance();
    assert.equal(tightSide.sideStatus, true, '740x680 portrait uses side-status layout.');
    assert.equal(tightSide.ticks, 21, '21 preload ticks rendered for middle item.');
    assert.equal(tightSide.currentText, '13');
    assert.equal(tightSide.placeOverlapsStage, false, '740x680 .miv-place must not overlap .miv-stage.');
    assert.equal(tightSide.hudOverlapsStage, false, '740x680 21-tick .miv-hud must not overlap .miv-stage.');

    await stressPage.setViewportSize({ width: 1400, height: 900 });
    await stressPage.evaluate(() => window.stressViewer.open('item-13'));
    await stressPage.waitForFunction(() =>
      document.querySelector('.miv-place')?.textContent === '14 / 25' &&
      document.querySelector('.miv-dims')?.textContent.includes('1200×300'));
    const wideBottom = await readStressClearance();
    assert.equal(wideBottom.sideStatus, false, '1400x900 4:1 panorama uses bottom-status layout.');
    assert.equal(wideBottom.ticks, 21);
    assert.equal(wideBottom.currentText, '14');
    assert.equal(wideBottom.placeOverlapsStage, false, 'Bottom-status .miv-place must not overlap .miv-stage.');
    assert.equal(wideBottom.hudOverlapsStage, false, 'Bottom-status 21-tick .miv-hud must not overlap .miv-stage.');
    if (shotsDir) {
      await stressPage.screenshot({ path: path.join(shotsDir, 'desktop-viewer-bottom-status.png') });
    }
    assert.deepEqual(stressErrors, []);
    await stressCtx.close();
    console.log('PASS Stress 21-tick preload runway: zero stage overlap in tight 740x680 side-status and 4:1 bottom-status.');
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
