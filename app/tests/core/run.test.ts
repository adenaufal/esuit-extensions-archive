import { describe, expect, it, vi } from 'vitest';
import {
  MAX_IDLE_ROUNDS, MIN_DELAY_MS, PayloadBuffer, RunController, abortableWait, autoScroll, normaliseOptions, pageKey, readPageMessage,
  type RunDeps,
} from '../../src/core/run';
import { PAGE_CHANNEL, type BackgroundRequest, type BackgroundResponse } from '../../src/core/messages';
import type { CapturedPayload, Item } from '../../src/core/types';
import { makeItem } from '../../src/platforms/util';
import { adapter, post } from './helpers';

const PAGE = 'https://x.com/nasa';
const payload = (items: Item[], pageUrl = PAGE): CapturedPayload =>
  ({ url: 'https://x.com/i/api/graphql/a', body: JSON.stringify(items), source: 'network', pageUrl });

function setup(over: Partial<RunDeps> = {}) {
  const buffer = new PayloadBuffer();
  const saved = new Map<string, Item>();
  const requests: BackgroundRequest[] = [];
  const waits: number[] = [];
  const state = { href: PAGE };
  const deps: RunDeps = {
    adapter, buffer, href: () => state.href, embedded: () => [], scroll: vi.fn(), freshLoad: () => true, loginWall: () => false,
    wait: async (ms) => { waits.push(ms); }, now: () => new Date('2026-01-02T03:04:05Z'), random: () => 0, newId: () => 's1',
    send: async (r): Promise<BackgroundResponse> => {
      requests.push(r);
      if (r.type === 'session:append') for (const i of r.items) saved.set(i.id, i);
      return { ok: true, count: saved.size };
    },
    ...over,
  };
  return { buffer, saved, requests, waits, state, deps, run: new RunController(deps) };
}

describe('RunController', () => {
  it('saves data captured before start, then stops at the end of the page with growing waits', async () => {
    const t = setup();
    t.buffer.push(payload([post('1'), post('2')]));
    expect(t.run.start({ maxItems: 10, delayMs: 2000 }).state).toBe('running');
    await t.run.whenFinished();
    expect(t.run.status()).toMatchObject({ state: 'done', count: 2, sessionId: 's1', platform: 'x' });
    expect(t.run.status().reason).toMatch(/No new items/);
    expect(t.waits).toEqual([2000, 3000, 4500, 6750, 10125]);
    expect(t.requests.map((r) => r.type)).toEqual(['session:create', 'session:append']);
  });

  it('keeps going while scrolling brings items and stops exactly at the limit', async () => {
    const t = setup();
    let n = 0;
    t.deps.scroll = () => t.buffer.push(payload([post(`a${n++}`), post(`a${n++}`)]));
    t.run.start({ maxItems: 5, delayMs: 2000 });
    await t.run.whenFinished();
    expect(t.saved.size).toBe(5);
    expect(t.run.status().reason).toBe('Reached your limit of 5 items.');
  });

  it('batches appends, one at a time', async () => {
    const t = setup();
    t.buffer.push(payload(Array.from({ length: 450 }, (_, i) => post(String(i)))));
    t.run.start({ maxItems: 1000, delayMs: 2000 });
    await t.run.whenFinished();
    expect(t.requests.flatMap((r) => (r.type === 'session:append' ? [r.items.length] : []))).toEqual([200, 200, 50]);
  });

  it('ignores other pages, other kinds, unparseable payloads and duplicates, but saves richer copies', async () => {
    const t = setup();
    t.buffer.push(payload([post('other')], 'https://x.com/esa'));
    t.buffer.push({ ...payload([]), body: '{broken' });
    t.buffer.push(payload([post('1'), makeItem({ platform: 'x', kind: 'comment', nativeId: 'c' })]));
    const rich = post('1', { metrics: { likes: 9, comments: null, shares: null, views: null } });
    t.deps.scroll = (idle) => { if (idle === 0) t.buffer.push(payload([rich])); };
    t.run.start({ maxItems: 10, delayMs: 2000 });
    await t.run.whenFinished();
    expect([...t.saved.keys()]).toEqual(['x:post:1']);
    expect(t.saved.get('x:post:1')?.metrics.likes).toBe(9);
    expect(t.requests).toHaveLength(3);
  });

  it('reads embedded data, including data that arrives while the page is still loading', async () => {
    let calls = 0;
    const t = setup({ embedded: () => [payload([post('1')]), ...(++calls > 1 ? [{ ...payload([post('2')]) }] : [])] });
    t.run.start({ maxItems: 10, delayMs: 2000 });
    await t.run.whenFinished();
    expect(t.saved.size).toBe(2);
  });

  it('saves what was captured when the user stops', async () => {
    const t = setup({ wait: abortableWait });
    t.buffer.push(payload([post('1')]));
    t.run.start({ maxItems: 10, delayMs: 2000 });
    await vi.waitFor(() => expect(t.saved.size).toBe(1));
    t.buffer.push(payload([post('2')]));
    expect(await t.run.stop()).toMatchObject({ state: 'done', count: 2, reason: 'You stopped the export.' });
  });

  it('stops on navigation, then goes idle once the user moves on', async () => {
    const t = setup();
    t.buffer.push(payload([post('1')]));
    t.deps.scroll = () => { t.state.href = 'https://x.com/esa'; };
    t.run.start({ maxItems: 10, delayMs: 2000 });
    await t.run.whenFinished();
    expect(t.run.status()).toMatchObject({ state: 'done', count: 1, reason: expect.stringMatching(/different address/) });
    t.state.href = 'https://x.com/other';
    expect(t.run.status()).toMatchObject({ state: 'idle', count: 0, reason: null });
  });

  it.each([
    ['an error answer', async () => ({ ok: false as const, error: 'Disk full.' }), /Disk full/],
    ['no answer', async () => undefined, /did not answer/],
    ['a rejected send', async () => { throw new Error('context gone'); }, /Reload the page.*context gone/],
  ])('reports a storage failure from %s', async (_name, send, reason) => {
    const t = setup({ send });
    t.buffer.push(payload([post('1')]));
    t.run.start({ maxItems: 10, delayMs: 2000 });
    await t.run.whenFinished();
    expect(t.run.status()).toMatchObject({ state: 'error', count: 0, reason: expect.stringMatching(reason) });
  });

  it('explains login walls, empty pages and unsupported pages without creating a session', async () => {
    const wall = setup({ loginWall: () => true });
    wall.run.start({ maxItems: 10, delayMs: 2000 });
    await wall.run.whenFinished();
    expect(wall.run.status()).toMatchObject({ state: 'error', reason: expect.stringMatching(/log in/) });

    const empty = setup();
    empty.run.start({ maxItems: 10, delayMs: 2000 });
    await empty.run.whenFinished();
    expect(empty.run.status()).toMatchObject({ state: 'error', sessionId: null, reason: expect.stringMatching(/No posts/) });
    expect(empty.waits).toHaveLength(MAX_IDLE_ROUNDS);
    expect(empty.requests).toEqual([]);

    const none = setup();
    none.state.href = 'https://x.com/';
    expect(none.run.start({ maxItems: 10, delayMs: 2000 })).toMatchObject({ state: 'error', surface: null });
  });

  it('does not start twice, and can run again over the same captured data', async () => {
    const t = setup();
    t.buffer.push(payload([post('1'), post('2')]));
    t.run.start({ maxItems: 1, delayMs: 2000 });
    t.run.start({ maxItems: 99, delayMs: 2000 });
    await t.run.whenFinished();
    expect(t.saved.size).toBe(1);
    t.run.start({ maxItems: 2, delayMs: 2000 });
    await t.run.whenFinished();
    expect(t.saved.size).toBe(2);
  });
});

describe('helpers', () => {
  it('enforces the minimum delay and sane limits', () => {
    expect(normaliseOptions({ maxItems: -5, delayMs: 10 })).toEqual({ maxItems: 1, delayMs: MIN_DELAY_MS });
    expect(normaliseOptions({ maxItems: NaN, delayMs: Infinity })).toEqual({ maxItems: 500, delayMs: 2500 });
  });

  it('jitters upwards only', async () => {
    const t = setup({ random: () => 1 });
    t.run.start({ maxItems: 1, delayMs: 0 });
    await t.run.whenFinished();
    expect(t.waits[0]).toBe(2100);
  });

  it('tells pages apart by path and content parameters', () => {
    expect(pageKey('https://a.com/x/?utm=1#h')).toBe(pageKey('https://a.com/x'));
    expect(pageKey('https://a.com/watch?v=1')).not.toBe(pageKey('https://a.com/watch?v=2'));
  });

  it('bounds the buffer by count and size', () => {
    const p = (body: string) => ({ ...payload([]), body });
    const b = new PayloadBuffer(3, 10);
    for (const x of ['1', '2', '3', '4']) b.push(p(x));
    expect(b.readAfter(0).payloads.map((x) => x.body)).toEqual(['2', '3', '4']);
    b.push(p('123456789'));
    expect(b.readAfter(0).payloads.map((x) => x.body)).toEqual(['4', '123456789']);
    b.push(p('x'.repeat(11)));
    expect(b.length).toBe(2);
    expect(b.readAfter(b.readAfter(0).cursor).payloads).toEqual([]);
  });

  it('accepts only well-formed messages for captured URLs', () => {
    const good = { channel: PAGE_CHANNEL, url: 'https://x.com/i/api/graphql/q', body: '{}', pageUrl: PAGE };
    const read = (m: unknown) => readPageMessage(m, 'https://x.com', adapter.meta.capture);
    expect(read(good)).toEqual({ url: good.url, body: '{}', pageUrl: PAGE, source: 'network' });
    for (const bad of [
      null, 'x', {}, { ...good, channel: 'other' }, { ...good, body: 5 }, { ...good, body: '' },
      { ...good, url: 'https://evil.test/i/api/graphql/' }, { ...good, pageUrl: 'https://evil.test/' }, { ...good, pageUrl: 'nope' },
    ]) expect(read(bad)).toBeNull();
  });

  it('scrolls an open dialog before the page and tries another area when idle', () => {
    document.body.innerHTML = '<div id="panel" style="overflow-y:auto"></div><div role="dialog"><div id="in" style="overflow-y:auto"></div></div>';
    const size = (el: Element, area: number) => {
      Object.defineProperties(el, { clientHeight: { value: 200 }, scrollHeight: { value: 1000 } });
      el.getBoundingClientRect = () => new DOMRect(0, 0, area, area);
    };
    const [panel, dialog, inner] = [document.querySelector('#panel')!, document.querySelector('[role=dialog]')!, document.querySelector('#in')!];
    vi.stubGlobal('DOMRect', class { constructor(public x: number, public y: number, public width: number, public height: number) {} });
    size(panel, 500); size(inner, 100);
    dialog.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
    autoScroll(document, 0);
    expect([inner.scrollTop, panel.scrollTop]).toEqual([1000, 0]);
    autoScroll(document, 1);
    expect(panel.scrollTop).toBe(1000);
    vi.unstubAllGlobals();
  });
});
