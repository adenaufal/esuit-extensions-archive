import type { Author, CapturedPayload, Item, MediaAsset, PlatformAdapter, Surface } from '../core/types';
import { instagramMeta } from './meta';
import {
  count, dedupe, embeddedScripts, get, httpsUrl, isObj, isoFromSeconds, makeItem, parseJsonDocs, str, walk, type Json, type Obj,
} from './util';

const BASE = 'https://www.instagram.com';
const RESERVED = new Set([
  'about', 'accounts', 'ads', 'api', 'archive', 'business', 'challenge', 'create', 'developer', 'direct', 'directory',
  'emails', 'explore', 'graphql', 'invites', 'legal', 'login', 'notifications', 'oauth', 'press', 'privacy', 'professional_dashboard',
  'push', 'qr', 'session', 'settings', 'stories', 'terms', 'web', 'your_activity', 'p', 'tv',
]);

function decodeSegment(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

function detect(url: URL): Surface | null {
  if (url.hostname !== 'www.instagram.com') return null;
  const [a, b, c] = url.pathname.split('/').filter(Boolean).map(decodeSegment);
  if (!a) return { type: 'feed', label: 'Your feed', kinds: ['post'] };
  if (shortcodeFromPage(url.href)) {
    return { type: 'post', label: 'This post and its comments', kinds: ['post', 'comment', 'reaction'] };
  }
  if (a === 'reels' || (a === 'reel' && !b)) return { type: 'feed', label: 'Reels feed', kinds: ['post'] };
  if (a === 'explore') {
    if (!b) return { type: 'feed', label: 'Explore feed', kinds: ['post'] };
    if (b === 'tags' && c) return { type: 'search', label: `Posts tagged #${c}`, kinds: ['post'] };
    if (b === 'locations' && c) return { type: 'search', label: `Posts from location ${c}`, kinds: ['post'] };
    if (b === 'search') return { type: 'search', label: `Search: ${url.searchParams.get('q') ?? ''}`.trim(), kinds: ['post'] };
    return null;
  }
  if (RESERVED.has(a.toLowerCase()) || !/^[\w.]{1,30}$/.test(a)) return null;
  return !b || ['reels', 'tagged', 'reposts', 'feed'].includes(b)
    ? { type: 'profile', label: `Posts from @${a}`, kinds: ['post'] } : null;
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** A shortcode is the numeric media id written in URL-safe base 64. */
export function shortcodeToId(code: string): string | null {
  // Codes for private accounts carry a 28-character access suffix.
  const core = code.length > 28 ? code.slice(0, -28) : code;
  if (!core || core.length > 12) return null;
  let n = 0n;
  for (const ch of core) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) return null;
    n = n * 64n + BigInt(i);
  }
  return n.toString();
}

export function idToShortcode(id: string): string | null {
  if (!/^\d{1,20}$/.test(id)) return null;
  let n = BigInt(id), out = '';
  while (n > 0n) { out = (ALPHABET[Number(n % 64n)] ?? '') + out; n /= 64n; }
  return out || null;
}

function shortcodeFromPage(pageUrl: string): string | null {
  try {
    const path = new URL(pageUrl).pathname;
    return /^\/(?:[\w.]+\/)?(?:p|reel|tv)\/([\w-]+)/.exec(path)?.[1] ?? /^\/reels\/([\w-]{8,})\/?$/.exec(path)?.[1] ?? null;
  } catch { return null; }
}

/** Marked ads. Paid partnerships (sponsor_tags, is_paid_partnership) are the author's own posts and are kept. */
export const isAd = (o: Obj): boolean =>
  o.is_ad === true || o.is_sponsored === true || o.product_type === 'ad' || isObj(o.ad) || isObj(o.injected)
  || isObj(o.ad_info) || (o.ad_id !== undefined && str(o.ad_id) !== null && str(o.ad_id) !== '0')
  || (o.ad_action !== undefined && str(o.ad_action) !== null);

const isContainer = (v: unknown): boolean => typeof v === 'object' && v !== null;

const isPrivate = (o: Obj): boolean =>
  'thread_key' in o || 'slide_messages' in o || 'message_thread' in o || 'thread_v2_id' in o
  || 'message_id' in o || 'sender_id' in o || isContainer(o.messages)
  || ('thread_id' in o && 'items' in o) || ('item_type' in o && ('client_context' in o || 'thread_id' in o || 'item_id' in o))
  || (typeof o.__typename === 'string' && /SlideThread|Direct|Messag|Mailbox|Inbox/.test(o.__typename));
// "direct_reply..." and "redirect..." are public fields.
const PRIVATE_KEY = /(?<!re)direct(?!_repl)|inbox|mailbox|messages|message_thread|slide_/i;

/** Deletes private messages from a parsed body in place, so no reader can reach them. */
export function scrubPrivate(root: Json, isPrivateObj: (o: Obj) => boolean, privateKey: RegExp): void {
  walk(root, (o) => {
    const all = isPrivateObj(o);
    for (const k of Object.keys(o)) if (all || (privateKey.test(k) && isContainer(o[k]))) delete o[k];
  }, Infinity);
}

/** A streamed patch names its place in the response; one that belongs under messages is private. */
export const isPrivatePatch = (doc: Json, privateKey: RegExp): boolean => {
  const path = get(doc, 'path');
  return Array.isArray(path) && path.some((k) => typeof k === 'string' && privateKey.test(k));
};

/** Every document in a response, without its private messages. Shared with Threads. */
export function publicDocs(body: string): Json[] {
  const docs = parseJsonDocs(body).filter((d) => !isPrivatePatch(d, PRIVATE_KEY));
  for (const d of docs) scrubPrivate(d, isPrivate, PRIVATE_KEY);
  return docs;
}

/** One unreadable item (such as a broken username) must not cost the others. */
export function attempt<T>(read: () => T | null): T | null {
  try { return read(); } catch { return null; }
}

export const isPrivatePage = (pageUrl: string): boolean => {
  try { return /^\/(direct|messages)(\/|$)/.test(new URL(pageUrl).pathname); } catch { return false; }
};

/** "123_456" (media_owner) and "123" both mean media 123. */
export const mediaPk = (o: Obj): string | null => str(o.pk) ?? str(o.id)?.split('_')[0] ?? null;

export function toAuthor(v: unknown, base = `${BASE}/`): Author {
  const handle = str(get(v, 'username'));
  return {
    id: str(get(v, 'pk')) ?? str(get(v, 'id')), handle, name: str(get(v, 'full_name')),
    url: handle ? `${base}${encodeURIComponent(handle)}` + (base.endsWith('@') ? '' : '/') : null,
  };
}

interface Rendition { url: string; width: number | null; height: number | null }

function largest(list: unknown[]): Rendition | null {
  let best: Rendition | null = null, bestArea = -1;
  for (const c of list) {
    const url = httpsUrl(get(c, 'url')) ?? httpsUrl(get(c, 'src'));
    if (!url) continue;
    const width = count(get(c, 'width')) ?? count(get(c, 'config_width'));
    const height = count(get(c, 'height')) ?? count(get(c, 'config_height'));
    const area = (width ?? 0) * (height ?? 0);
    if (area > bestArea) { best = { url, width, height }; bestArea = area; }
  }
  return best;
}

const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Reads one media node, or every slide of a carousel. Shared with Threads, which uses the same fields. */
export function mediaAssets(o: Obj): MediaAsset[] {
  const slides = arr(o.carousel_media).length
    ? arr(o.carousel_media) : arr(get(o, 'edge_sidecar_to_children', 'edges')).map((e) => get(e, 'node'));
  const out: MediaAsset[] = [];
  for (const s of slides.length ? slides : [o]) {
    if (!isObj(s)) continue;
    const dims = { width: get(s, 'dimensions', 'width'), height: get(s, 'dimensions', 'height') };
    const video = largest([...arr(s.video_versions), { url: s.video_url, ...dims }]);
    const image = largest([...arr(get(s, 'image_versions2', 'candidates')), ...arr(s.display_resources), { url: s.display_url, ...dims }]);
    const audio = httpsUrl(get(s, 'audio', 'audio_src'));
    if (video) out.push({ type: 'video', ...video, downloadable: true });
    else if (image) {
      const isVideo = s.media_type === 2 || s.is_video === true;
      out.push({ type: isVideo ? 'video' : 'image', ...image, downloadable: !isVideo });
    }
    if (audio) out.push({ type: 'audio', url: audio, width: null, height: null, downloadable: true });
  }
  return out;
}

const MEDIA_KEYS = ['taken_at', 'taken_at_timestamp', 'image_versions2', 'video_versions', 'carousel_media', 'display_url'];
const isMedia = (o: Obj): boolean =>
  str(o.code ?? o.shortcode) !== null && mediaPk(o) !== null && MEDIA_KEYS.some((k) => k in o);
const isStoryFrame = (o: Obj): boolean => o.product_type === 'story' || 'expiring_at' in o;

const COMMENT_KEYS = ['comment_like_count', 'child_comment_count', 'parent_comment_id', 'edge_threaded_comments', 'edge_liked_by'];
const isComment = (o: Obj): boolean =>
  typeof o.text === 'string' && mediaPk(o) !== null && (isObj(o.user) || isObj(o.owner))
  && (o.__typename === 'XDTCommentDict' || COMMENT_KEYS.some((k) => k in o));

function firstCount(...vals: unknown[]): number | null {
  for (const v of vals) {
    const n = count(v);
    if (n !== null) return n;
  }
  return null;
}

function readMedia(o: Obj): Item | null {
  const id = mediaPk(o), code = str(o.code ?? o.shortcode);
  if (!id || !code) return null;
  // With hidden counts the site sends a placeholder number, not the real one.
  const hidden = o.like_and_view_counts_disabled === true;
  return makeItem({
    platform: 'instagram', kind: 'post', nativeId: id, url: `${BASE}/p/${encodeURIComponent(code)}/`,
    author: toAuthor(isObj(o.user) ? o.user : o.owner), postId: id,
    text: str(get(o, 'caption', 'text')) ?? str(get(o, 'edge_media_to_caption', 'edges', 0, 'node', 'text')),
    createdAt: isoFromSeconds(o.taken_at) ?? isoFromSeconds(o.taken_at_timestamp),
    metrics: {
      likes: hidden ? null : firstCount(o.like_count, get(o, 'edge_media_preview_like', 'count'), get(o, 'edge_liked_by', 'count')),
      comments: firstCount(o.comment_count, get(o, 'edge_media_to_parent_comment', 'count'), get(o, 'edge_media_to_comment', 'count')),
      shares: firstCount(o.reshare_count),
      views: hidden ? null : firstCount(o.play_count, o.ig_play_count, o.view_count, o.video_play_count, o.video_view_count),
    },
    media: mediaAssets(o),
  });
}

function readComment(o: Obj, postId: string | null, knownParent: string | null): Item | null {
  const id = mediaPk(o);
  if (!id) return null;
  const parent = str(o.parent_comment_id) ?? knownParent;
  const parentId = parent === '0' || parent === id ? null : parent;
  const code = postId ? idToShortcode(postId) : null;
  return makeItem({
    platform: 'instagram', kind: 'comment', nativeId: id,
    url: code ? `${BASE}/p/${code}/c/${parentId ? `${parentId}/r/${id}` : id}/` : null,
    author: toAuthor(isObj(o.user) ? o.user : o.owner), text: str(o.text),
    createdAt: isoFromSeconds(o.created_at) ?? isoFromSeconds(o.created_at_utc), postId, parentId,
    metrics: {
      likes: firstCount(o.comment_like_count, get(o, 'edge_liked_by', 'count')),
      comments: firstCount(o.child_comment_count, get(o, 'edge_threaded_comments', 'count')),
    },
  });
}

function readLikers(users: unknown[], postId: string | null, commentId: string | null): Item[] {
  const code = postId ? idToShortcode(postId) : null;
  return users.flatMap((u) => {
    const author = attempt(() => toAuthor(u));
    if (!author?.id || !author.handle || !(postId || commentId)) return [];
    return [makeItem({
      platform: 'instagram', kind: 'reaction', nativeId: [postId, commentId, author.id].filter(Boolean).join('_'),
      url: code ? `${BASE}/p/${code}/` : null, author, postId, parentId: commentId, reaction: 'like',
    })];
  });
}

function parse(payload: CapturedPayload): Item[] {
  const items: Item[] = [];
  const pageCode = shortcodeFromPage(payload.pageUrl);
  const pagePost = pageCode ? shortcodeToId(pageCode) : null;
  try {
    if (isPrivatePage(payload.pageUrl)) return [];
    const api = /\/api\/v1\/media\/(\d+)(?:_\d+)?\/(comments|likers|comment_likers)(?:\/(\d+)\/child_comments)?/.exec(payload.url);
    const contextPost = (api && api[2] !== 'comment_likers' ? api[1] : null) ?? pagePost;

    for (const root of publicDocs(payload.body)) {
      const insidePost = new Map<Obj, string>();
      const parentOf = new Map<unknown, string>();
      const captions = new Set<unknown>();

      walk(root, (o) => {
        if (isAd(o)) return false;
        if (!isMedia(o)) return undefined;
        const id = mediaPk(o);
        if (id) walk(o, (c) => { if (isComment(c)) insidePost.set(c, id); }, 50_000);
        if (!isStoryFrame(o)) {
          const item = attempt(() => readMedia(o));
          if (item) items.push(item);
        }
        return false;
      });

      walk(root, (o) => {
        if (isAd(o)) return false;
        if (o.caption) captions.add(o.caption);
        if (isComment(o) && !captions.has(o)) {
          const id = mediaPk(o) ?? '';
          const replies = [
            ...arr(o.preview_child_comments), ...arr(o.child_comments),
            ...arr(get(o, 'edge_threaded_comments', 'edges')).map((e) => get(e, 'node')),
          ];
          for (const r of replies) parentOf.set(r, id);
          const postId = str(o.media_id)?.split('_')[0] ?? insidePost.get(o) ?? contextPost;
          // Text that belongs to no known post may not be a public comment at all.
          const c = postId ? attempt(() => readComment(o, postId, parentOf.get(o) ?? api?.[3] ?? null)) : null;
          if (c) items.push(c);
        }
        for (const [k, v] of Object.entries(o)) {
          if (/likers$/.test(k) && isObj(v)) items.push(...readLikers(arr(v.users), contextPost, null));
        }
        const likedBy = get(o, 'edge_liked_by', 'edges');
        if (Array.isArray(likedBy) && !isComment(o)) {
          items.push(...readLikers(likedBy.map((e) => get(e, 'node')), mediaPk(o) ?? contextPost, null));
        }
        return undefined;
      });

      if (api?.[2] === 'likers') items.push(...readLikers(arr(get(root, 'users')), contextPost, null));
      if (api?.[2] === 'comment_likers') items.push(...readLikers(arr(get(root, 'users')), pagePost, api[1] ?? null));
    }
  } catch { /* keep what was read before the failure */ }
  // An opened post also loads suggestions; only the post itself belongs to the export.
  return dedupe(pageCode ? items.filter((i) => pagePost !== null && i.postId === pagePost) : items);
}

function readEmbedded(doc: Document, pageUrl: string): CapturedPayload[] {
  try {
    if (isPrivatePage(pageUrl)) return [];
    return embeddedScripts(doc, pageUrl, 'script[type="application/json"]')
      .filter((p) => /"(taken_at|taken_at_timestamp|image_versions2|comment_like_count|child_comment_count)"/.test(p.body));
  } catch { return []; }
}

export const instagram: PlatformAdapter = { meta: instagramMeta, detect, parse, readEmbedded };
