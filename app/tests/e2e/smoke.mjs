// Loads the built extension in Chromium against a fake x.com. No real site is contacted.
// Run `npm run build` first. Uses a global Playwright install if the project has none.
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const load = () => {
  const local = createRequire(import.meta.url);
  try { return local('playwright'); } catch { return local(join(execSync('npm root -g').toString().trim(), 'playwright')); }
};
const { chromium } = load();
const ext = resolve(import.meta.dirname, '../../.output/chrome-mv3');
const profile = mkdtempSync(join(tmpdir(), 'exporter-e2e-'));

const tweet = (id, user, text) => ({ entryId: `tweet-${id}`, content: { itemContent: { tweet_results: { result: {
  __typename: 'Tweet', rest_id: id,
  core: { user_results: { result: { __typename: 'User', rest_id: `u${user}`, core: { screen_name: user, name: user } } } },
  legacy: { id_str: id, full_text: text, created_at: 'Wed Jan 07 10:00:00 +0000 2026', favorite_count: 5, conversation_id_str: id },
} } } } });
const timeline = (...entries) => JSON.stringify({ data: { user: { result: { timeline: { timeline: { instructions: [{ type: 'TimelineAddEntries', entries }] } } } } } });
const bodies = {
  first: timeline(tweet('101', 'tide_lab', '=HYPERLINK("https://a.example")'), tweet('102', 'tide_lab', 'Second, with a comma')),
  dup: timeline(tweet('102', 'tide_lab', 'Second, with a comma'), tweet('103', 'tide_lab', 'Third')),
  slow: timeline(tweet('201', 'tide_lab', 'Belongs to tide_lab')),
  other: timeline(tweet('301', 'other_user', 'Belongs to other_user')),
};

const context = await chromium.launchPersistentContext(profile, {
  channel: 'chromium', args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});
try {
  await context.route('https://x.com/**', async (route) => {
    const name = new URL(route.request().url()).searchParams.get('body');
    if (!name) return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>x</title><div style="height:4000px"></div>' });
    if (name === 'slow') await new Promise((r) => setTimeout(r, 800));
    return route.fulfill({ contentType: 'application/json', body: bodies[name] ?? '{"data":{"secret":1}}' });
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const id = new URL(worker.url()).host;
  const page = await context.newPage();
  await page.goto('https://x.com/tide_lab');
  const hit = (body, op = 'UserTweets') => page.evaluate(([b, o]) => fetch(`/i/api/graphql/h/${o}?body=${b}`).then((r) => r.text()), [body, op]);
  const ask = (message) => worker.evaluate(async (m) => {
    const tabs = await chrome.tabs.query({ url: 'https://x.com/*' });
    return chrome.tabs.sendMessage(tabs[0].id, m);
  }, message);

  assert.equal(await hit('first'), bodies.first, 'the page still receives its own response');
  for (let i = 0; i < 70; i++) void hit('noise', 'Badge');
  await hit('dup');
  const seen = await page.evaluate(() => new Promise((done) => {
    const got = [];
    addEventListener('message', (e) => got.push(e.data?.url));
    fetch('/i/api/graphql/h/GetInboxPageRequestQuery?body=noise').then(() => setTimeout(() => done(got), 300));
  }));
  assert.ok(!seen.some((u) => u?.includes('Inbox')), 'direct-message responses are never copied');

  await ask({ type: 'start', options: { maxItems: 100, delayMs: 1500 } });
  await page.waitForTimeout(500);
  const first = await ask({ type: 'stop' });
  assert.equal(first.count, 3, `three unique posts saved, got ${JSON.stringify(first)}`);

  await page.evaluate(() => {
    void fetch('/i/api/graphql/h/UserTweets?body=slow');
    history.pushState({}, '', '/other_user');
  });
  await page.waitForTimeout(1200);
  await hit('other');
  await ask({ type: 'start', options: { maxItems: 100, delayMs: 1500 } });
  await page.waitForTimeout(500);
  const second = await ask({ type: 'stop' });
  assert.equal(second.count, 1, 'a late response for the previous page is not mixed in');
  assert.match(second.reason, /may be missing/);

  const dash = await context.newPage();
  await dash.goto(`chrome-extension://${id}/dashboard.html#session=${first.sessionId}`);
  await dash.getByText('Third', { exact: true }).waitFor();
  const [download] = await Promise.all([dash.waitForEvent('download'), dash.getByRole('button', { name: /csv/i }).click()]);
  const { readFileSync } = await import('node:fs');
  const csv = readFileSync(await download.path(), 'utf8');
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.match(csv, /'=HYPERLINK/, 'formulas are neutralised');
  assert.match(csv, /"Second, with a comma"/);
  console.log('e2e passed:', download.suggestedFilename());
} finally {
  await context.close();
  rmSync(profile, { recursive: true, force: true });
}
