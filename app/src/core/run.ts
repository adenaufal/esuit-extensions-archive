import { dedupe, mergeItems } from '../platforms/util';
import {
  PAGE_CHANNEL,
  type BackgroundRequest, type BackgroundResponse, type PageMessage, type RunStatus, type StartOptions,
} from './messages';
import type { CapturedPayload, Item, PlatformAdapter, Surface } from './types';

export const MIN_DELAY_MS = 1500;
export const MAX_ITEMS_LIMIT = 100_000;
export const MAX_IDLE_ROUNDS = 5;
export const MAX_BODY_LENGTH = 8 * 1024 * 1024;
const MAX_WAIT_MS = 20_000;
const BATCH_SIZE = 200;

/** Query parameters that identify the content itself, e.g. two videos that share the path /watch. */
const IDENTITY_PARAMS = ['v', 'q', 'search_query', 'fbid', 'story_fbid', 'id'];
/** Tabs, filters and sort orders that change which results a search page lists. */
const SEARCH_PARAMS = ['f', 'sp', 'type', 'sort', 't', 'filter', 'serp_type', 'filters'];

export function pageKey(href: string): string {
  try {
    const u = new URL(href);
    const names = [...IDENTITY_PARAMS];
    if (/\/(search|results)(\/|$)/.test(u.pathname)) names.push(...SEARCH_PARAMS);
    // On /watch, `list` only says what plays next.
    if (u.pathname === '/playlist') names.push('list');
    const params = names.filter((p) => u.searchParams.has(p))
      .map((p) => `${p}=${encodeURIComponent(u.searchParams.get(p) ?? '')}`);
    return `${u.pathname.replace(/\/+$/, '') || '/'}?${params.join('&')}`;
  } catch {
    return '';
  }
}

/** Returns a payload only for a well-formed message about this site that the adapter wants. */
export function readPageMessage(data: unknown, origin: string, capture: RegExp[]): CapturedPayload | null {
  if (typeof data !== 'object' || data === null) return null;
  const m = data as Partial<Record<keyof PageMessage, unknown>>;
  if (m.channel !== PAGE_CHANNEL) return null;
  const { url, body, pageUrl } = m;
  if (typeof url !== 'string' || typeof body !== 'string' || typeof pageUrl !== 'string') return null;
  if (body === '' || body.length > MAX_BODY_LENGTH || url.length > 20_000 || pageUrl.length > 20_000) return null;
  try {
    if (new URL(pageUrl).origin !== origin) return null;
  } catch {
    return null;
  }
  return capture.some((re) => re.test(url)) ? { url, body, pageUrl, source: 'network' } : null;
}

/**
 * Keeps the newest payloads. Reading does not remove them, so a second run on
 * the same page still sees what loaded before the first one.
 */
export class PayloadBuffer {
  private entries: { seq: number; key: string; payload: CapturedPayload }[] = [];
  private seq = 0;
  private size = 0;

  constructor(private readonly maxCount = 1000, private readonly maxSize = 24 * 1024 * 1024) {}

  get length(): number { return this.entries.length; }

  push(payload: CapturedPayload): void {
    if (payload.body.length > this.maxSize) return;
    const key = pageKey(payload.pageUrl);
    this.entries.push({ seq: ++this.seq, key, payload });
    this.size += payload.body.length;
    while (this.entries.length > this.maxCount || this.size > this.maxSize) {
      // Background traffic is constant, so give up other pages' data before this page's.
      const other = this.entries.findIndex((e) => e.key !== key);
      this.size -= this.entries.splice(Math.max(0, other), 1)[0]?.payload.body.length ?? 0;
    }
  }

  readAfter(cursor: number): { cursor: number; payloads: CapturedPayload[] } {
    return { cursor: this.seq, payloads: this.entries.filter((e) => e.seq > cursor).map((e) => e.payload) };
  }
}

export interface RunDeps {
  adapter: PlatformAdapter;
  href(): string;
  buffer: Pick<PayloadBuffer, 'readAfter'>;
  /** Payloads embedded in the HTML of the page that is open now. */
  embedded(): CapturedPayload[];
  /** True when the open page is the one the server sent, not one reached by in-app navigation. */
  freshLoad(): boolean;
  /** idleRounds is how many scrolls in a row brought nothing new. */
  scroll(idleRounds: number): void;
  loginWall(): boolean;
  wait(ms: number, signal: AbortSignal): Promise<void>;
  now(): Date;
  random(): number;
  newId(): string;
  send(request: BackgroundRequest): Promise<BackgroundResponse | undefined>;
}

interface Run {
  key: string;
  pageUrl: string;
  surface: Surface;
  sessionId: string;
  created: boolean;
  maxItems: number;
  delayMs: number;
  cursor: number;
  known: Map<string, Item>;
  embeddedSeen: Set<string>;
  abort: AbortController;
}

/** Some sites request a page's first items before they change the address, so those items cannot be tied to it. */
export const PARTIAL_NOTE = 'The first items may be missing. To be sure, reload the page and export again.';

class StorageError extends Error {}

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function normaliseOptions(o: Partial<StartOptions> | undefined): StartOptions {
  const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : fallback);
  return {
    maxItems: Math.min(MAX_ITEMS_LIMIT, Math.max(1, num(o?.maxItems, 500))),
    delayMs: Math.min(MAX_WAIT_MS, Math.max(MIN_DELAY_MS, num(o?.delayMs, 2500))),
  };
}

export class RunController {
  private run: Run | null = null;
  private finished: Promise<void> = Promise.resolve();
  private last: RunStatus;
  private endKey: string | null = null;

  constructor(private readonly deps: RunDeps) {
    this.last = this.idle();
  }

  status(): RunStatus {
    if (this.run) return { ...this.last };
    // A finished run stops being relevant once the user opens another page.
    if (this.endKey !== null && this.endKey !== pageKey(this.deps.href())) {
      this.endKey = null;
      this.last = this.idle();
    }
    return { ...this.last, surface: this.detect() };
  }

  start(options: Partial<StartOptions> | undefined): RunStatus {
    if (this.run) return this.status();
    const pageUrl = this.deps.href();
    const surface = this.detect();
    if (!surface) {
      this.endKey = pageKey(pageUrl);
      this.last = {
        ...this.idle(), state: 'error',
        reason: 'There is nothing to export on this page. Open a profile, post, group or search page and try again.',
      };
      return this.status();
    }
    const run: Run = {
      key: pageKey(pageUrl), pageUrl, surface, sessionId: this.deps.newId(), created: false,
      ...normaliseOptions(options), cursor: 0, known: new Map(), embeddedSeen: new Set(), abort: new AbortController(),
    };
    const freshLoad = this.deps.freshLoad();
    this.run = run;
    this.last = { ...this.idle(), state: 'running', surface };
    this.finished = this.loop(run)
      .catch((e: unknown) => e instanceof StorageError
        ? { state: 'error' as const, reason: `Could not save to this browser, so the export stopped. ${e.message}` }
        : { state: 'error' as const, reason: `Something went wrong while reading this page: ${errorText(e)}` })
      .then(({ state, reason }) => {
        const partial = state === 'done' && !freshLoad;
        this.last = { ...this.last, state, reason: partial ? `${reason} ${PARTIAL_NOTE}` : reason };
        this.endKey = pageKey(this.deps.href());
        this.run = null;
      });
    return this.status();
  }

  /** Resolves once everything already captured is saved. */
  async stop(): Promise<RunStatus> {
    this.run?.abort.abort();
    await this.finished;
    return this.status();
  }

  whenFinished(): Promise<void> { return this.finished; }

  private idle(): RunStatus {
    return { state: 'idle', platform: this.deps.adapter.meta.id, surface: null, sessionId: null, count: 0, reason: null };
  }

  private detect(): Surface | null {
    try {
      return this.deps.adapter.detect(new URL(this.deps.href()));
    } catch {
      return null;
    }
  }

  private async loop(run: Run): Promise<{ state: 'done' | 'error'; reason: string }> {
    let idle = 0;
    for (let round = 0; ; round++) {
      const gained = await this.drain(run, round < 2);
      idle = gained > 0 || round === 0 ? 0 : idle + 1;

      const end = this.endReason(run, idle);
      if (end) return end;

      this.deps.scroll(idle);
      const base = Math.min(MAX_WAIT_MS, run.delayMs * 1.5 ** idle);
      await this.deps.wait(Math.round(base * (1 + this.deps.random() * 0.4)), run.abort.signal);
    }
  }

  private endReason(run: Run, idle: number): { state: 'done' | 'error'; reason: string } | null {
    const saved = run.known.size;
    if (saved >= run.maxItems) return { state: 'done', reason: `Reached your limit of ${run.maxItems} items.` };
    if (run.abort.signal.aborted) return { state: 'done', reason: 'You stopped the export.' };
    const state = saved > 0 ? 'done' : 'error';
    if (pageKey(this.deps.href()) !== run.key) {
      return { state, reason: 'The page changed to a different address, so the export stopped.' };
    }
    if (idle >= 2 && this.deps.loginWall()) {
      return { state, reason: 'The site is asking you to log in before it shows more. Log in, then start again.' };
    }
    if (idle < MAX_IDLE_ROUNDS) return null;
    return saved > 0
      ? { state, reason: `No new items appeared after ${idle} more scrolls. This is probably everything the page will show.` }
      : { state, reason: 'No posts or comments were found on this page. Reload it, check that you can see the content, then try again.' };
  }

  /** Saves everything new and returns how many items were not known before. */
  private async drain(run: Run, withEmbedded: boolean): Promise<number> {
    const { cursor, payloads } = this.deps.buffer.readAfter(run.cursor);
    run.cursor = cursor;
    const mine = payloads.filter((p) => pageKey(p.pageUrl) === run.key);
    if (withEmbedded && pageKey(this.deps.href()) === run.key) {
      const fresh = this.deps.embedded().filter((p) => !run.embeddedSeen.has(p.body));
      for (const p of fresh) run.embeddedSeen.add(p.body);
      mine.unshift(...fresh);
    }

    const found = dedupe(mine.flatMap((p) => this.parse(p)).filter((i) => run.surface.kinds.includes(i.kind)));
    const changed: Item[] = [];
    let gained = 0;
    for (const item of found) {
      const old = run.known.get(item.id);
      if (!old && run.known.size >= run.maxItems) continue;
      const next = old ? mergeItems(old, item) : item;
      if (old && JSON.stringify(old) === JSON.stringify(next)) continue;
      if (!old) gained++;
      run.known.set(item.id, next);
      changed.push(next);
    }
    for (let i = 0; i < changed.length; i += BATCH_SIZE) await this.save(run, changed.slice(i, i + BATCH_SIZE));
    return gained;
  }

  private parse(payload: CapturedPayload): Item[] {
    try {
      return this.deps.adapter.parse(payload);
    } catch {
      return [];
    }
  }

  private async save(run: Run, items: Item[]): Promise<void> {
    if (!run.created) {
      const at = this.deps.now().toISOString();
      await this.request({
        type: 'session:create',
        session: {
          id: run.sessionId, platform: this.deps.adapter.meta.id, label: run.surface.label,
          pageUrl: run.pageUrl, startedAt: at, updatedAt: at, count: 0,
        },
      });
      run.created = true;
      this.last = { ...this.last, sessionId: run.sessionId };
    }
    const count = await this.request({ type: 'session:append', sessionId: run.sessionId, items });
    this.last = { ...this.last, count };
  }

  private async request(req: BackgroundRequest): Promise<number> {
    let res: BackgroundResponse | undefined;
    try {
      res = await this.deps.send(req);
    } catch (e) {
      throw new StorageError(`Reload the page and try again. (${errorText(e)})`);
    }
    if (!res) throw new StorageError('The extension did not answer. Reload the page and try again.');
    if (!res.ok) throw new StorageError(res.error);
    return res.count;
  }
}

export function abortableWait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });
}

const visibleArea = (el: Element): number => {
  const r = el.getBoundingClientRect();
  return Math.max(0, r.width) * Math.max(0, r.height);
};

function canScroll(el: Element): boolean {
  return el.clientHeight >= 150 && el.scrollHeight - el.clientHeight >= 50
    && /auto|scroll|overlay/.test(getComputedStyle(el).overflowY);
}

function largestScrollable(els: Iterable<Element>): Element | null {
  let best: Element | null = null;
  let bestArea = 0;
  for (const el of els) {
    if (!canScroll(el)) continue;
    const area = visibleArea(el);
    if (area > bestArea) [best, bestArea] = [el, area];
  }
  return best;
}

/** The scrolling area inside a dialog, or the overlay that scrolls the dialog itself. */
function dialogScroller(dialog: Element): Element | null {
  const inside = largestScrollable([dialog, ...dialog.querySelectorAll('*')]);
  if (inside) return inside;
  for (let el = dialog.parentElement; el && el !== dialog.ownerDocument.body; el = el.parentElement) {
    if (canScroll(el)) return el;
  }
  return null;
}

/** An open dialog first, then the page, then the largest scrolling panel. */
export function scrollTargets(doc: Document): Element[] {
  const inDialog = largestScrollable(
    [...doc.querySelectorAll('dialog[open], [role="dialog"], [aria-modal="true"]')]
      .flatMap((d) => (visibleArea(d) > 0 ? dialogScroller(d) ?? [] : [])),
  );
  const page = doc.scrollingElement ?? doc.documentElement;
  const panel = largestScrollable(doc.querySelectorAll('body *'));
  const pageScrolls = page.scrollHeight - page.clientHeight > 50;
  const targets = [inDialog, pageScrolls ? page : null, panel].filter((t): t is Element => !!t);
  return targets.length ? [...new Set(targets)] : [page];
}

/** Goes to the end; when stuck there, moves up first so lazy loaders fire again. */
export function autoScroll(doc: Document, idleRounds: number): void {
  const targets = scrollTargets(doc);
  const el = targets[idleRounds % targets.length];
  if (!el) return;
  const end = el.scrollHeight - el.clientHeight;
  if (el.scrollTop >= end - 5) {
    el.scrollTop = Math.max(0, end - el.clientHeight);
    const raf = doc.defaultView?.requestAnimationFrame;
    if (raf) return void raf.call(doc.defaultView, () => { el.scrollTop = el.scrollHeight; });
  }
  el.scrollTop = el.scrollHeight;
}
