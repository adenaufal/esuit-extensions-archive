import { browser } from 'wxt/browser';
import { brand } from '../brand';
import type { Item, MediaAsset } from './types';

const CONCURRENCY = 3;
const EXTENSIONS: Record<MediaAsset['type'], string[]> = {
  image: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'heic'],
  video: ['mp4', 'webm', 'mov', 'm4v'],
  audio: ['m4a', 'mp3', 'aac', 'ogg', 'opus', 'wav', 'webm'],
};

export interface DownloadProgress { done: number; total: number; failed: number }
export interface DownloadOptions {
  onProgress?: (progress: DownloadProgress) => void;
  signal?: AbortSignal;
  /** Folder name for this export. Defaults to the current date and time. */
  session?: string;
}
export interface DownloadResult { saved: number; failed: { url: string; reason: string }[] }

export function safeSegment(value: string, fallback: string): string {
  const clean = value.normalize('NFKC')
    .replace(/[\p{C}\p{Zl}\p{Zp}<>:"/\\|?*~%]+/gu, '-')
    .replace(/\s+/g, ' ');
  const short = [...clean].slice(0, 80).join('').replace(/^[.\s-]+|[.\s-]+$/g, '');
  if (!short) return fallback;
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(short) ? `${short.replace('.', '-')}-` : short;
}

export function mediaExtension(asset: MediaAsset): string {
  const allowed = EXTENSIONS[asset.type];
  try {
    const u = new URL(asset.url);
    const candidates = [/\.([a-z0-9]{2,5})$/i.exec(u.pathname)?.[1], u.searchParams.get('format')];
    for (const c of candidates) if (c && allowed.includes(c.toLowerCase())) return c.toLowerCase();
  } catch { /* fall through */ }
  return allowed[0] ?? 'bin';
}

export function planDownloads(items: Item[], session: string): { url: string; filename: string }[] {
  const seen = new Set<string>();
  return items.flatMap((item) => {
    const nativeId = safeSegment(item.id.split(':').slice(2).join(':'), 'item');
    const handle = safeSegment(item.author.handle ?? item.author.name ?? '', 'unknown');
    return item.media.flatMap((asset, index) => {
      if (!asset.downloadable || !asset.url.startsWith('https://') || seen.has(asset.url)) return [];
      seen.add(asset.url);
      const file = `${handle}_${nativeId}_${index + 1}.${mediaExtension(asset)}`;
      return [{ url: asset.url, filename: [brand.slug, item.platform, safeSegment(session, 'export'), file].join('/') }];
    });
  });
}

function plainReason(code: string | undefined): string {
  if (!code) return 'The download stopped before it finished.';
  if (code.startsWith('USER_')) return 'The download was cancelled.';
  if (code === 'FILE_NO_SPACE') return 'There is not enough disk space.';
  if (code.startsWith('FILE_')) return 'The browser could not write the file to your disk.';
  if (code.startsWith('NETWORK_')) return 'The connection failed.';
  if (/^SERVER_(FORBIDDEN|UNAUTHORIZED|BAD_CONTENT)$/.test(code)) {
    return 'The site refused the file. The link has probably expired; export the page again for a fresh one.';
  }
  return code.startsWith('SERVER_') ? 'The site could not send the file.' : 'The download stopped before it finished.';
}

const STOPPED = 'You stopped before this file was saved.';

/** Call from an extension page: the queue lives only as long as the caller does. */
export async function downloadMedia(items: Item[], opts: DownloadOptions = {}): Promise<DownloadResult> {
  const { onProgress, signal } = opts;
  const session = opts.session ?? new Date().toISOString().slice(0, 19).replace('T', ' ').replaceAll(':', '-');
  const queue = planDownloads(items, session);
  const total = queue.length;
  const result: DownloadResult = { saved: 0, failed: [] };

  // A small file can finish before downloads.download() returns its id, so outcomes are kept until asked for.
  const outcomes = new Map<number, string | null>();
  const waiting = new Map<number, (failure: string | null) => void>();
  const active = new Set<number>();
  const settle = (id: number, failure: string | null) => {
    const resolve = waiting.get(id);
    if (resolve) { waiting.delete(id); resolve(failure); } else outcomes.set(id, failure);
  };
  const onChanged = (delta: { id: number; state?: { current?: string }; error?: { current?: string } }) => {
    if (delta.state?.current === 'complete') settle(delta.id, null);
    else if (delta.state?.current === 'interrupted') settle(delta.id, plainReason(delta.error?.current));
  };
  const onAbort = () => {
    for (const id of active) {
      void Promise.resolve(browser.downloads.cancel(id)).catch(() => {});
      settle(id, STOPPED);
    }
  };

  const save = async (url: string, filename: string): Promise<string | null> => {
    let id: number | undefined;
    try {
      id = await browser.downloads.download({ url, filename, conflictAction: 'uniquify', saveAs: false });
      if (id === undefined) return 'The browser refused to start this download.';
      const known = outcomes.get(id);
      if (known !== undefined) return known;
      if (signal?.aborted) {
        await Promise.resolve(browser.downloads.cancel(id)).catch(() => {});
        return STOPPED;
      }
      const started = id;
      active.add(started);
      return await new Promise<string | null>((resolve) => { waiting.set(started, resolve); });
    } catch {
      return 'The browser refused to start this download.';
    } finally {
      if (id !== undefined) active.delete(id);
    }
  };

  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const failure = signal?.aborted ? STOPPED : await save(next.url, next.filename);
      if (failure === null) result.saved++;
      else result.failed.push({ url: next.url, reason: failure });
      onProgress?.({ done: result.saved + result.failed.length, total, failed: result.failed.length });
    }
  };

  browser.downloads.onChanged.addListener(onChanged);
  signal?.addEventListener('abort', onAbort);
  try {
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  } finally {
    browser.downloads.onChanged.removeListener(onChanged);
    signal?.removeEventListener('abort', onAbort);
  }
  return result;
}
