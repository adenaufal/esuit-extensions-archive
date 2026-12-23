import type { Author, CapturedPayload, Item, ItemKind, MediaAsset, Metrics, PlatformId } from '../core/types';

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type Obj = { [k: string]: Json };

export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Safe deep read: get(o, 'a', 0, 'b'). Returns undefined on any miss. */
export function get(v: unknown, ...path: (string | number)[]): Json | undefined {
  let cur: unknown = v;
  for (const key of path) {
    if (Array.isArray(cur) && typeof key === 'number') cur = cur[key];
    else if (isObj(cur) && Object.hasOwn(cur, key)) cur = cur[key];
    else return undefined;
  }
  return cur as Json | undefined;
}

export const str = (v: unknown): string | null =>
  typeof v === 'string' && v !== '' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : null;

/** Exact non-negative counts only. Use a platform-specific parser for "1.2K". */
export function count(v: unknown): number | null {
  const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null;
}

export function isoFromSeconds(v: unknown): string | null {
  const n = count(v);
  if (n === null || n === 0) return null;
  const d = new Date(n * 1000);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function isoFromDate(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function httpsUrl(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

/** Parses plain JSON, `for (;;);`-prefixed JSON, and newline-delimited JSON. */
export function parseJsonDocs(body: string): Json[] {
  const clean = body.replace(/^\s*(for\s*\(;;\);|\)\]\}')/, '');
  try {
    return [JSON.parse(clean) as Json];
  } catch {
    const out: Json[] = [];
    for (const line of clean.split('\n')) {
      if (!line.trim()) continue;
      try { out.push(JSON.parse(line) as Json); } catch { /* skip the bad line */ }
    }
    return out;
  }
}

/** Iterative pre-order walk over every object. Return false from visit to skip children. */
export function walk(root: unknown, visit: (o: Obj) => void | false, maxNodes = 500_000): void {
  const stack: unknown[] = [root];
  let seen = 0;
  while (stack.length && seen++ < maxNodes) {
    const cur = stack.pop();
    if (Array.isArray(cur)) {
      for (let i = cur.length - 1; i >= 0; i--) stack.push(cur[i]);
    } else if (isObj(cur)) {
      if (visit(cur) === false) continue;
      const vals = Object.values(cur);
      for (let i = vals.length - 1; i >= 0; i--) if (typeof vals[i] === 'object') stack.push(vals[i]);
    }
  }
}

export interface ItemInput {
  platform: PlatformId; kind: ItemKind; nativeId: string;
  url?: string | null; author?: Partial<Author>; text?: string | null; createdAt?: string | null;
  postId?: string | null; parentId?: string | null; reaction?: string | null;
  metrics?: Partial<Metrics>; media?: MediaAsset[];
}

export function makeItem(i: ItemInput): Item {
  return {
    id: `${i.platform}:${i.kind}:${i.nativeId}`,
    platform: i.platform, kind: i.kind, url: i.url ?? null,
    author: { id: null, handle: null, name: null, url: null, ...i.author },
    text: i.text ?? '', createdAt: i.createdAt ?? null,
    postId: i.postId ?? null, parentId: i.parentId ?? null, reaction: i.reaction ?? null,
    metrics: { likes: null, comments: null, shares: null, views: null, ...i.metrics },
    media: i.media ?? [],
  };
}

/** First occurrence wins its position; later duplicates fill in missing fields. */
export function dedupe(items: Item[]): Item[] {
  const map = new Map<string, Item>();
  for (const it of items) {
    const old = map.get(it.id);
    map.set(it.id, old ? mergeItems(old, it) : it);
  }
  return [...map.values()];
}

/** True when b looks like a shortened form of a, such as 1200 ("1.2K") for 1234. */
const isRounded = (a: number | null, b: number | null): boolean =>
  a !== null && b !== null && b >= 1000 && b % 100 === 0 && a % 100 !== 0 && Math.abs(a - b) < b * 0.1;

export function mergeItems(a: Item, b: Item): Item {
  const fill = <T extends object>(x: T, y: T): T =>
    Object.fromEntries(Object.keys(x).map((k) => [k, y[k as keyof T] ?? x[k as keyof T]])) as T;
  const metrics = fill(a.metrics, b.metrics);
  for (const k of Object.keys(metrics) as (keyof Metrics)[]) if (isRounded(a.metrics[k], b.metrics[k])) metrics[k] = a.metrics[k];
  const dayOnly = b.createdAt?.endsWith('T00:00:00.000Z') && a.createdAt?.slice(0, 10) === b.createdAt.slice(0, 10);
  return {
    ...fill(a, b),
    createdAt: dayOnly ? a.createdAt : b.createdAt ?? a.createdAt,
    author: fill(a.author, b.author), metrics,
    text: b.text.length >= a.text.length ? b.text : a.text,
    media: b.media.length >= a.media.length ? b.media : a.media,
  };
}

/** Wraps every `<script type="application/json">` matching the selector as an embedded payload. */
export function embeddedScripts(doc: Document, pageUrl: string, selector: string): CapturedPayload[] {
  return [...doc.querySelectorAll<HTMLScriptElement>(selector)]
    .map((s) => s.textContent ?? '')
    .filter((body) => body.length > 2)
    .map((body) => ({ url: pageUrl, body, source: 'embedded' as const, pageUrl }));
}
