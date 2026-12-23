import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunStatus } from '../../src/core/messages';
import { button, click, flush, input } from './helpers';

const { query, sendMessage } = vi.hoisted(() => ({ query: vi.fn(), sendMessage: vi.fn() }));
vi.mock('wxt/browser', () => ({
  browser: { tabs: { query, sendMessage }, runtime: { getURL: (p: string) => `chrome-extension://abc${p}` } },
}));
import { App } from '../../src/entrypoints/popup/App';

const status = (s: Partial<RunStatus> = {}): RunStatus => ({
  state: 'idle', platform: 'instagram', sessionId: null, count: 0, reason: null,
  surface: { type: 'profile', label: 'Posts from @nasa', kinds: ['post'] }, ...s,
});
let root: HTMLElement;
const mount = async () => { await act(() => render(<App />, root)); await flush(); };
const h1 = () => document.querySelector('h1')?.textContent;

beforeEach(() => {
  root = document.body.appendChild(document.createElement('div'));
  query.mockReset().mockResolvedValue([{ id: 7, url: 'https://www.instagram.com/nasa/' }]);
  sendMessage.mockReset().mockResolvedValue(status());
});
afterEach(() => { vi.useRealTimers(); render(null, root); root.remove(); });

describe('popup', () => {
  it.each([undefined, 'https://example.com/', 'https://www.instagram.com.evil.test/', 'about:blank'])('lists sites when the tab is %s', async (url) => {
    query.mockResolvedValue([{ id: 7, url }]);
    await mount();
    expect(h1()).toBe('This site is not supported');
    expect(root.textContent).toContain('Reddit');
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('asks for a reload when no content script answers', async () => {
    sendMessage.mockRejectedValue(new Error('Could not establish connection'));
    await mount();
    expect(h1()).toBe('Reload this page to start');
  });

  it('says which pages work when there is nothing to export', async () => {
    sendMessage.mockResolvedValue(status({ surface: null }));
    await mount();
    expect(h1()).toBe('Nothing to export on this page');
    expect(root.querySelectorAll('li').length).toBeGreaterThan(0);
    expect(root.querySelector('form')).toBeNull();
  });

  it('starts with the chosen limit, polls each second and stops', async () => {
    await mount();
    expect(h1()).toBe('Posts from @nasa');
    await input(root.querySelector<HTMLInputElement>('#max')!, '250');
    vi.useFakeTimers();
    sendMessage.mockResolvedValue(status({ state: 'running', sessionId: 's1', count: 0 }));
    await act(async () => { button('Start export').click(); await vi.advanceTimersByTimeAsync(0); });
    expect(sendMessage).toHaveBeenLastCalledWith(7, { type: 'start', options: { maxItems: 250, delayMs: 2500 } });
    expect(document.activeElement).toBe(root.querySelector('h1'));

    sendMessage.mockResolvedValue(status({ state: 'running', sessionId: 's1', count: 1234 }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(root.querySelector('.count')?.textContent).toContain('1,234');

    sendMessage.mockResolvedValue(status({ state: 'done', sessionId: 's 1', count: 1240, reason: 'Stopped by you.' }));
    await act(async () => { button('Stop').click(); await vi.advanceTimersByTimeAsync(0); });
    expect(sendMessage).toHaveBeenLastCalledWith(7, { type: 'stop' });
    expect(h1()).toBe('1,240 items saved');
    expect(root.textContent).toContain('Stopped by you.');
    expect(root.querySelector<HTMLAnchorElement>('a.primary')?.href).toBe('chrome-extension://abc/dashboard.html#session=s%201');
    const calls = sendMessage.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(sendMessage).toHaveBeenCalledTimes(calls);
  });

  it('shows the reason for an error', async () => {
    sendMessage.mockResolvedValue(status({ state: 'error', reason: 'Storage is full.', sessionId: 's1', count: 3 }));
    await mount();
    expect(h1()).toBe('The export stopped with an error');
    expect(root.querySelector('.error')?.textContent).toBe('Storage is full.');
    expect(root.textContent).toContain('3 items were saved');
  });

  it('offers no results link when nothing was saved', async () => {
    sendMessage.mockResolvedValue(status({ state: 'done', sessionId: 's1', count: 0 }));
    await mount();
    expect(h1()).toBe('No items were saved');
    expect(root.textContent).not.toContain('Open results');
    await click(button('Export again'));
  });
});
