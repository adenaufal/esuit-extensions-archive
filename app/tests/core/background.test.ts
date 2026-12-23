import { beforeEach, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { appendItems, createSession } from '../../src/core/db';
import background from '../../src/entrypoints/background';
import { post } from './helpers';

vi.mock('../../src/core/db', () => ({ appendItems: vi.fn(), createSession: vi.fn() }));

type Listener = (m: unknown, sender: { id?: string }, send: (r: unknown) => void) => unknown;
let listener: Listener;

beforeEach(() => {
  vi.resetAllMocks();
  fakeBrowser.reset();
  vi.spyOn(fakeBrowser.runtime.onMessage, 'addListener').mockImplementation((l) => { listener = l as Listener; });
  void background.main();
});

const send = (m: unknown, id: string = fakeBrowser.runtime.id) =>
  new Promise((resolve) => { if (listener(m, { id }, resolve) !== true) resolve('ignored'); });
const append = (id: string) => ({ type: 'session:append', sessionId: 's', items: [post(id)] });

it('ignores other senders and malformed requests', async () => {
  expect(await send(append('1'), 'someone-else')).toBe('ignored');
  for (const m of [null, 'x', { type: 'nope' }, { type: 'session:append', sessionId: 's' }, { type: 'session:create', session: {} }]) {
    expect(await send(m)).toBe('ignored');
  }
  expect(appendItems).not.toHaveBeenCalled();
  expect(createSession).not.toHaveBeenCalled();
});

it('runs appends one after another and survives a failure', async () => {
  const log: string[] = [];
  let calls = 0;
  vi.mocked(appendItems).mockImplementation(async () => {
    const n = ++calls;
    log.push(`start ${n}`);
    await new Promise((r) => setTimeout(r, 5));
    log.push(`end ${n}`);
    if (n === 1) throw new Error('boom');
    return n;
  });
  expect(await Promise.all([send(append('1')), send(append('2'))])).toEqual([{ ok: false, error: 'boom' }, { ok: true, count: 2 }]);
  expect(log).toEqual(['start 1', 'end 1', 'start 2', 'end 2']);
});
