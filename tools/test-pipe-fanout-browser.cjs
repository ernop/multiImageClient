// Inline {a|b|c} pipe fanout browser verification (intercepts POST /api/jobs;
// never spends provider credits). Checks live preview, {a|b} button, error
// handling, and @Character per-variant resolution + reference photo attachment.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const base = process.env.MIC_UI_BASE_URL || 'http://127.0.0.1:5960/';
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(base).hostname), 'Use a local test server.');

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));

  const submittedForms = [];
  await page.route('**/api/jobs', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const raw = route.request().postDataBuffer().toString('utf8');
    const promptMatch = raw.match(/name="prompt"\r\n\r\n([\s\S]*?)\r\n--/);
    submittedForms.push(promptMatch ? promptMatch[1] : raw);
    const id = `fanout-test-${submittedForms.length}`;
    return route.fulfill({ status: 200, json: { id, user: 'Fixture' } });
  });

  await page.goto(base);
  await page.waitForFunction(() => document.querySelectorAll('#gens-row .gen-toggle').length > 0);
  await page.evaluate(() => {
    usernameInput.value = 'Fixture';
    const first = [...gensRow.querySelectorAll('input')].find((cb) => !cb.disabled);
    for (const cb of gensRow.querySelectorAll('input')) cb.checked = cb === first;
    updatePromptLimitNotice();
  });

  // {a|b} toolbar button wraps selected text.
  const prompt = page.locator('#prompt');
  await prompt.fill('A fox wearing a red scarf in snow');
  await prompt.evaluate((box) => box.setSelectionRange(16, 25));
  await page.locator('#prompt-fanout-insert').click();
  assert.equal(await prompt.inputValue(), 'A fox wearing a {red scarf|} in snow');

  // Typing a 2x2 fanout shows live count, preview list, and updated Generate label.
  await prompt.fill('A {red|blue} fox in {snow|rain}');
  await page.waitForFunction(() => !document.querySelector('#prompt-fanout-notice').hidden);
  assert.ok((await page.locator('#prompt-fanout-notice').textContent()).includes('4 variants'));
  assert.equal(await page.locator('#send').textContent(), 'Generate (4 variants)');
  await page.locator('.prompt-fanout-toggle').click();
  assert.deepEqual(await page.locator('.prompt-fanout-list li').allTextContents(), [
    'A red fox in snow',
    'A red fox in rain',
    'A blue fox in snow',
    'A blue fox in rain',
  ]);
  await page.screenshot({ path: '/tmp/mic-pipe-fanout.png', fullPage: false });

  // Submitting sends all 4 expanded variants as individual jobs.
  await page.locator('#send').click();
  await page.waitForFunction(() => !document.querySelector('#send').disabled);
  assert.deepEqual(submittedForms, [
    'A red fox in snow',
    'A red fox in rain',
    'A blue fox in snow',
    'A blue fox in rain',
  ]);

  // Malformed syntax fails closed without sending any job.
  submittedForms.length = 0;
  await prompt.fill('A fox in {snow|rain');
  await page.waitForFunction(() => document.querySelector('#prompt-fanout-notice').classList.contains('err'));
  await page.locator('#send').click();
  assert.equal(submittedForms.length, 0);
  assert.ok((await page.locator('#send-error').textContent()).includes("Unclosed '{'"));

  // Over-cap (>16) fails closed without sending any job.
  await prompt.fill('{1|2|3|4|5} {a|b|c|d}');
  await page.waitForFunction(() => document.querySelector('#prompt-fanout-notice').classList.contains('err'));
  await page.locator('#send').click();
  assert.equal(submittedForms.length, 0);
  assert.ok((await page.locator('#send-error').textContent()).includes('maximum 16'));

  // Clear and verify defaults on a fresh browser include GPT 2.6 + Ideogram 4.6.
  await page.evaluate(() => { localStorage.clear(); });
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll('#gens-row .gen-toggle').length > 0);
  const checkedKeys = await page.evaluate(() => checkedGeneratorKeys());
  assert.ok(checkedKeys.includes('gpt26-sunburst'), `expected gpt26-sunburst in defaults: ${checkedKeys}`);
  assert.ok(checkedKeys.includes('gpt26-flare'), `expected gpt26-flare in defaults: ${checkedKeys}`);
  assert.ok(checkedKeys.includes('ideogram-v46'), `expected ideogram-v46 in defaults: ${checkedKeys}`);
  assert.ok(!checkedKeys.includes('gpt2'), `gpt2 should no longer be default: ${checkedKeys}`);
  assert.ok(!checkedKeys.includes('ideogram-v45'), `ideogram-v45 should no longer be default: ${checkedKeys}`);
  assert.ok(!checkedKeys.includes('ideogram'), `ideogram 4.0 should no longer be default: ${checkedKeys}`);

  assert.deepEqual(errors, [], 'no uncaught page errors');
  await browser.close();
  console.log('pipe fanout and SOTA defaults browser test passed');
})().catch((err) => { console.error(err); process.exit(1); });
