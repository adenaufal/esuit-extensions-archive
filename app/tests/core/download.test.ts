import { beforeEach, describe, expect, it, vi } from 'vitest';
import { browser } from 'wxt/browser';
import { downloadMedia, mediaExtension, planDownloads, safeSegment } from '../../src/core/download';
import type { MediaAsset } from '../../src/core/types';
import { post } from './helpers';

const image = (url: string, downloadable = true): MediaAsset => ({ type: 'image', url, width: null, height: null, downloadable });
const withImages = (n: number) => [post('1', { media: Array.from({ length: n }, (_, i) => image(`https://cdn.test/${i}.jpg`)) })];

type Delta = { id: number; state?: { current: string }; error?: { current: string } };
let listeners: Set<(d: Delta) => void>;
let nextId: number;
const fire = (d: Delta) => { for (const l of [...listeners]) l(d); };
const download = vi.fn<(o: { url: string; filename: string }) => Promise<number>>();
const cancel = vi.fn(async () => {});

beforeEach(() => {
  listeners = new Set();
  nextId = 0;
  download.mockReset().mockImplementation(async () => ++nextId);
  cancel.mockClear();
  Object.defineProperty(browser, 'downloads', {
    configurable: true,
    value: {
      download, cancel,
      onChanged: { addListener: (l: (d: Delta) => void) => listeners.add(l), removeListener: (l: (d: Delta) => void) => listeners.delete(l) },
    },
  });
});

describe('planning', () => {
  it('sanitises paths and skips assets that cannot be saved', () => {
    const item = post('9/9', {
      author: { id: null, handle: '../..\\evil', name: null, url: null },
      media: [image('https://cdn.test/a.PNG?x=1'), image('https://cdn.test/b', false), image('http://cdn.test/c.jpg'), image('https://cdn.test/a.PNG?x=1')],
    });
    expect(planDownloads([item], 'My: export').map((p) => p.filename)).toEqual(['social-exporter/x/My- export/evil_9-9_1.png']);
  });

  it('handles reserved, hidden and empty names', () => {
    expect(['CON', '.hidden', '...', 'a\u202Eb', 'ok.'].map((s) => safeSegment(s, 'none'))).toEqual(['CON-', 'hidden', 'none', 'a-b', 'ok']);
  });

  it('never takes an executable extension from the URL', () => {
    expect(mediaExtension(image('https://cdn.test/a.exe'))).toBe('jpg');
    expect(mediaExtension(image('https://cdn.test/a?format=webp'))).toBe('webp');
  });
});

describe('downloadMedia', () => {
  it('runs three at a time and waits for completion', async () => {
    const onProgress = vi.fn();
    const done = downloadMedia(withImages(5), { onProgress, session: 's' });
    await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(3));
    await new Promise((r) => setTimeout(r, 5));
    expect(download).toHaveBeenCalledTimes(3);
    fire({ id: 1, state: { current: 'complete' } });
    fire({ id: 2, state: { current: 'interrupted' }, error: { current: 'SERVER_FORBIDDEN' } });
    await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(5));
    await new Promise((r) => setTimeout(r, 0));
    for (const id of [3, 4, 5]) fire({ id, state: { current: 'complete' } });
    expect(await done).toEqual({ saved: 4, failed: [{ url: 'https://cdn.test/1.jpg', reason: expect.stringMatching(/refused/) }] });
    expect(onProgress).toHaveBeenLastCalledWith({ done: 5, total: 5, failed: 1 });
    expect(listeners.size).toBe(0);
  });

  it('handles a download that completes before its id is known, and one that cannot start', async () => {
    download.mockImplementationOnce(async () => { fire({ id: 77, state: { current: 'complete' } }); return 77; });
    download.mockImplementationOnce(async () => { throw new Error('Invalid filename'); });
    expect(await downloadMedia(withImages(2), {})).toMatchObject({ saved: 1, failed: [{ url: 'https://cdn.test/1.jpg' }] });
  });

  it('cancels running downloads and reports the rest when aborted', async () => {
    const stop = new AbortController();
    const done = downloadMedia(withImages(5), { signal: stop.signal });
    await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(3));
    await new Promise((r) => setTimeout(r, 0));
    stop.abort();
    const result = await done;
    expect(result.saved).toBe(0);
    expect(result.failed).toHaveLength(5);
    expect(cancel).toHaveBeenCalledTimes(3);
    expect(download).toHaveBeenCalledTimes(3);
  });
});
