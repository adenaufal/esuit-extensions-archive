import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../../src/core/messages';
import type { Item } from '../../src/core/types';
import { button, click, flush, input, item } from './helpers';

const m = vi.hoisted(() => ({
  listSessions: vi.fn(), getItems: vi.fn(), deleteSession: vi.fn(), deleteEverything: vi.fn(),
  exportItems: vi.fn(), exportFilename: vi.fn(), downloadMedia: vi.fn(),
}));
vi.mock('../../src/core/db', () => m);
vi.mock('../../src/core/export', () => m);
vi.mock('../../src/core/download', () => m);
import { App } from '../../src/entrypoints/dashboard/App';

/** act() batches renders, so each load step (list, then items) needs its own flush. */
const settle = async () => { for (let i = 0; i < 3; i++) await flush(); };

const session = (id: string, count = 2): Session => ({
  id, platform: 'instagram', label: `Posts from @${id}`, pageUrl: `https://www.instagram.com/${id}/`,
  startedAt: '2026-01-01T00:00:00Z', updatedAt: id === 'new' ? '2026-02-02T00:00:00Z' : '2026-01-02T00:00:00Z', count,
});
let root: HTMLElement;
const mount = async () => { await act(() => render(<App />, root)); await settle(); };
const h1 = () => root.querySelector('h1')?.textContent;
const rows = () => root.querySelectorAll('tbody tr');

beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  location.hash = '';
  for (const f of Object.values(m)) f.mockReset();
  m.listSessions.mockResolvedValue([session('old'), session('new')]);
  m.getItems.mockResolvedValue([item(1), item(2, { kind: 'comment' })]);
  m.deleteSession.mockResolvedValue(undefined);
  m.deleteEverything.mockResolvedValue(undefined);
  m.exportItems.mockReturnValue(new Blob(['x']));
  m.exportFilename.mockReturnValue('file.csv');
  root = document.body.appendChild(document.createElement('div'));
});
afterEach(() => { render(null, root); root.remove(); vi.restoreAllMocks(); });

describe('dashboard', () => {
  it('opens the newest session, or the linked one', async () => {
    await mount();
    expect(h1()).toBe('Posts from @new');
    location.hash = '#session=old';
    await act(() => { window.dispatchEvent(new Event('hashchange')); });
    await settle();
    expect(h1()).toBe('Posts from @old');
    expect(root.querySelector('[aria-current=page]')?.textContent).toContain('@old');
  });

  it('handles an unknown link, no sessions and a load error', async () => {
    location.hash = '#session=gone';
    await mount();
    expect(h1()).toBe('Session not found');
    render(null, root);
    location.hash = '';
    m.listSessions.mockResolvedValue([]);
    await mount();
    expect(h1()).toBe('Nothing saved yet');
    render(null, root);
    m.listSessions.mockRejectedValueOnce(new Error('Blocked.'));
    await mount();
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Blocked.');
    m.listSessions.mockResolvedValue([session('new')]);
    await click(button('Try again'));
    await settle();
    expect(h1()).toBe('Posts from @new');
  });

  it('keeps an item load error visible and recovers', async () => {
    m.getItems.mockRejectedValueOnce(new Error('Read failed.'));
    await mount();
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Read failed.');
    await click(button('Try again'));
    await settle();
    expect(rows()).toHaveLength(2);
  });

  it('pages 10,000 rows and filters across all of them', async () => {
    m.getItems.mockResolvedValue(Array.from({ length: 10_000 }, (_, i) => item(i, i === 9999 ? { text: 'Needle', kind: 'comment' } : {})));
    await mount();
    expect(rows()).toHaveLength(100);
    await click(button('Next'));
    expect(rows()[0]?.textContent).toContain('Item number 100');
    expect(root.querySelector('.pager')?.textContent).toContain('Page 2 of 100');
    await input(root.querySelector<HTMLInputElement>('#query')!, 'needle');
    expect(rows()).toHaveLength(1);
    await input(root.querySelector<HTMLSelectElement>('#kind')!, 'post');
    expect(root.textContent).toContain('No items match');
    expect(button('CSV').disabled).toBe(true);
    await click(button('Clear filters'));
    expect(rows()).toHaveLength(100);
  });

  it('exports what the filter shows and reports a failure', async () => {
    await mount();
    await input(root.querySelector<HTMLSelectElement>('#kind')!, 'comment');
    await click(button('Excel'));
    expect(m.exportItems.mock.calls[0]).toEqual([[expect.objectContaining({ id: 'instagram:comment:2' })], 'xlsx']);
    expect(root.textContent).toContain('1 item exported as Excel.');
    m.exportItems.mockImplementation(() => { throw new Error('Too big.'); });
    await click(button('JSON'));
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Too big.');
  });

  it('renders hostile captured data as text and drops unsafe links', async () => {
    m.getItems.mockResolvedValue([
      item(1, { text: '<img src=x onerror=alert(1)>', url: 'javascript:alert(1)', author: { name: 'A', url: 'http://plain.test/' } }),
      item(2, { url: 'https://www.instagram.com/p/2/' }),
    ]);
    await mount();
    expect(root.querySelector('td img')).toBeNull();
    const links = [...root.querySelectorAll<HTMLAnchorElement>('td a')];
    expect(links.map((a) => a.href)).toEqual(['https://www.instagram.com/p/2/']);
    expect(links[0]?.rel).toBe('noopener noreferrer');
  });

  it('shows unknown counts as not available, never 0', async () => {
    m.getItems.mockResolvedValue([item(1, { metrics: { likes: 0 } })]);
    await mount();
    const cells = [...root.querySelectorAll('tbody .num')].map((c) => c.textContent);
    expect(cells.slice(1, 3)).toEqual(['0', '-Not available']);
  });

  it('deletes only after confirmation and keeps the dialog open on failure', async () => {
    await mount();
    await click(button('Delete session'));
    const dialog = () => root.querySelector('dialog')!;
    expect(dialog().open).toBe(true);
    await click(button('Cancel'));
    expect(m.deleteSession).not.toHaveBeenCalled();
    await click(button('Delete session'));
    m.deleteSession.mockRejectedValueOnce(new Error('Locked.'));
    const confirm = () => dialog().querySelector<HTMLButtonElement>('.danger-solid')!;
    await click(confirm());
    expect(dialog().textContent).toContain('Locked.');
    await click(confirm());
    expect(m.deleteSession).toHaveBeenLastCalledWith('new');
    await settle();
    expect(h1()).toBe('Posts from @old');
    await click(button('Delete all sessions'));
    await click(confirm());
    expect(m.deleteEverything).toHaveBeenCalledOnce();
    expect(h1()).toBe('Nothing saved yet');
  });

  it('shows download progress, cancels, and lists failures', async () => {
    const media = [{ type: 'image' as const, url: 'https://cdn.test/a.jpg', width: null, height: null, downloadable: true }];
    m.getItems.mockResolvedValue([item(1, { media }), item(2, { media })]);
    let finish!: () => void;
    let signal!: AbortSignal;
    m.downloadMedia.mockImplementation((_: Item[], o: { onProgress(p: { done: number; total: number; failed: number }): void; signal: AbortSignal }) => {
      signal = o.signal;
      o.onProgress({ done: 1, total: 2, failed: 0 });
      return new Promise((r) => { finish = () => r({ saved: 1, failed: [{ url: 'https://cdn.test/a.jpg', reason: 'Expired' }] }); });
    });
    await mount();
    await click(button('Download 1 media file'));
    expect(root.querySelector('progress')?.value).toBe(1);
    expect(button('Download 1 media file').disabled).toBe(true);
    await click(button('Cancel download'));
    expect(signal.aborted).toBe(true);
    await act(async () => finish());
    await settle();
    expect(root.querySelector('.download')?.textContent).toContain('Download cancelled. 1 file saved.');
    expect(root.querySelector('details')?.textContent).toContain('Expired');
    await click(button('Dismiss'));
    expect(root.querySelector('.download')).toBeNull();
  });
});
