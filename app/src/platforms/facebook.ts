import type { Author, CapturedPayload, Item, MediaAsset, Metrics, PlatformAdapter, Surface } from '../core/types';
import { isPrivatePatch, scrubPrivate } from './instagram';
import { facebookMeta } from './meta';
import {
  count, dedupe, embeddedScripts, get, httpsUrl, isObj, isoFromSeconds, makeItem, parseJsonDocs, str, walk,
  type Json, type Obj,
} from './util';

const HOSTS = new Set(['www.facebook.com', 'web.facebook.com']);
const BASE = 'https://www.facebook.com';

// First path segments that are app pages, not profile names.
const RESERVED = new Set([
  'ads', 'adsmanager', 'ajax', 'api', 'bookmarks', 'business', 'checkpoint', 'composer', 'creatorstudio', 'dialog',
  'events', 'fundraisers', 'friends', 'games', 'gaming', 'help', 'jobs', 'legal', 'live', 'login', 'logout', 'marketplace', 'me',
  'memories', 'messages', 'messenger_media', 'notifications', 'onthisday', 'pages', 'plugins', 'policies', 'policy',
  'privacy', 'professional_dashboard', 'recover', 'reg', 'saved', 'settings', 'sharer', 'signup', 'stories', 'support',
  'terms', 'two_factor', 'two_step_verification',
]);

const ALL_KINDS = ['post', 'comment', 'reaction'] as const;
const surface = (type: Surface['type'], label: string): Surface => ({ type, label, kinds: [...ALL_KINDS] });

function decodeSegment(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

function detect(url: URL): Surface | null {
  if (!HOSTS.has(url.hostname)) return null;
  const seg = url.pathname.split('/').filter(Boolean).map(decodeSegment);
  const [a, b, c, d] = seg;
  const q = url.searchParams;
  const post = surface('post', 'This post and its comments');

  if (!a || a === 'home.php') return surface('feed', 'Your feed');
  if (RESERVED.has(a.toLowerCase())) return null;

  if (a === 'groups') {
    if (!b || b === 'feed') return surface('feed', 'Posts from your groups');
    if (['discover', 'joins', 'create', 'notifications'].includes(b)) return null;
    if ((c === 'posts' || c === 'permalink') && d) return post;
    if (c === 'search') return surface('search', `Group search: ${q.get('q') ?? ''}`.trim());
    return !c || ['announcements', 'buy_sell_discussion', 'featured'].includes(c)
      ? surface('group', `Posts in group ${b}`) : null;
  }
  if (a === 'search') {
    return b && ['top', 'posts', 'videos', 'photos'].includes(b)
      ? surface('search', `Search: ${q.get('q') ?? ''}`.trim()) : null;
  }
  if (a === 'hashtag') return b ? surface('search', `Posts tagged #${b}`) : null;

  if (a === 'permalink.php' || a === 'story.php') return q.has('story_fbid') ? post : null;
  if (a === 'photo.php' || a === 'photo') return q.has('fbid') ? post : null;
  if (a === 'watch') return q.has('v') ? post : b ? null : surface('feed', 'Video feed');
  if (a === 'reel') return b ? post : surface('feed', 'Reels feed');
  if (a === 'share') return b ? post : null;
  if (a === 'videos') return b ? post : null;

  if (a === 'profile.php') return q.has('id') ? surface('profile', `Posts from profile ${q.get('id')}`) : null;
  if (a === 'people') return b && c ? surface('profile', `Posts from ${b.replace(/-/g, ' ')}`) : null;
  if (!/^[\p{L}\p{N}.\-_]+$/u.test(a) || a.endsWith('.php')) return null;
  if (b && c && ['posts', 'videos', 'photos'].includes(b)) return post;
  return !b || ['posts', 'reels', 'videos', 'photos'].includes(b) ? surface('profile', `Posts from ${a}`) : null;
}

/** Relay global ids are base64 of e.g. "feedback:POST_COMMENT" or "S:_I<owner>:<post>:<post>". */
function decodeId(v: unknown): string {
  const s = str(v);
  if (!s || s.length > 500) return '';
  try { return atob(s); } catch { return ''; }
}

const storyPostId = (id: unknown): string | null => /^S:_I\d+:(?:VK:)?(\d+)/.exec(decodeId(id))?.[1] ?? null;
const targetIds = (id: unknown): RegExpExecArray | null =>
  /^(?:feedback|comment):(\d+)(?:_(\d+))?$/.exec(decodeId(id));

const isComment = (o: Obj): boolean =>
  o.__typename === 'Comment' || (isObj(o.author) && 'body' in o && ('legacy_fbid' in o || !!targetIds(o.id)?.[2]));
const isStory = (o: Obj): boolean =>
  o.__typename === 'Story' || isObj(o.comet_sections)
  || ('post_id' in o && ('actors' in o || 'message' in o || 'creation_time' in o));
const isAd = (o: Obj): boolean =>
  o.category === 'SPONSORED' || o.is_sponsored === true || isObj(o.sponsored_data) || isObj(o.th_dat_spo)
  || (o.ad_id !== undefined && str(o.ad_id) !== null && str(o.ad_id) !== '0');
const isPrivate = (o: Obj): boolean =>
  'thread_key' in o || 'message_thread' in o || 'message_threads' in o || 'message_sender' in o
  || 'message_id' in o || 'sender_id' in o || (typeof o.messages === 'object' && o.messages !== null)
  // A public story names the component that draws its text "...MessageRenderingStrategy".
  || (typeof o.__typename === 'string' && !/^Comet\w*Story/.test(o.__typename)
    && /Messag|Mailbox|Inbox|SlideThread|Direct(Thread|Media)/.test(o.__typename));
const PRIVATE_KEY = /inbox|mailbox|messages|message_thread|slide_/i;

const isPrivatePage = (pageUrl: string): boolean => {
  try { return /^\/(messages|messenger_media)(\/|$)/.test(new URL(pageUrl).pathname); } catch { return false; }
};

function cleanUrl(v: unknown): string | null {
  const href = httpsUrl(v);
  if (!href) return null;
  const u = new URL(href);
  if (!/(^|\.)facebook\.com$/.test(u.hostname)) return null;
  for (const k of [...u.searchParams.keys()]) if (k.startsWith('__')) u.searchParams.delete(k);
  return u.href;
}

function toAuthor(v: unknown): Author {
  const url = cleanUrl(get(v, 'url')) ?? cleanUrl(get(v, 'profile_url'));
  const seg = url ? new URL(url).pathname.split('/').filter(Boolean) : [];
  const only = seg.length === 1 ? seg[0] ?? '' : '';
  return {
    id: str(get(v, 'id')), name: str(get(v, 'name')), url,
    handle: only && !only.endsWith('.php') && !/^\d+$/.test(only) ? decodeSegment(only) : null,
  };
}

const IMAGE_KEYS = [
  'viewer_image', 'photo_image', 'full_image', 'image', 'placeholder_image', 'thumbnailImage', 'large_share_image',
  'flexible_height_share_image',
];

function bestImage(parts: Obj[]): { url: string; width: number | null; height: number | null } | null {
  let best: { url: string; width: number | null; height: number | null } | null = null;
  let bestArea = -1;
  for (const p of parts) {
    for (const img of [...IMAGE_KEYS.map((k) => p[k]), get(p, 'preferred_thumbnail', 'image')]) {
      const url = httpsUrl(get(img, 'uri'));
      if (!url) continue;
      const width = count(get(img, 'width')), height = count(get(img, 'height'));
      const area = (width ?? 0) * (height ?? 0);
      if (area > bestArea) { best = { url, width, height }; bestArea = area; }
    }
  }
  return best;
}

function bestVideo(parts: Obj[]): string | null {
  const hd: unknown[] = [], sd: unknown[] = [];
  for (const p of parts) {
    const list = get(p, 'videoDeliveryResponseFragment', 'videoDeliveryResponseResult', 'progressive_urls');
    if (Array.isArray(list)) {
      for (const e of list) (get(e, 'metadata', 'quality') === 'HD' ? hd : sd).push(get(e, 'progressive_url'));
    }
    hd.push(p.playable_url_quality_hd, p.browser_native_hd_url, get(p, 'videoDeliveryLegacyFields', 'browser_native_hd_url'));
    sd.push(p.playable_url, p.browser_native_sd_url, get(p, 'videoDeliveryLegacyFields', 'browser_native_sd_url'));
  }
  for (const v of [...hd, ...sd]) {
    const url = httpsUrl(v);
    if (url) return url;
  }
  return null;
}

const VIDEO_KEYS = ['videoDeliveryResponseFragment', 'videoDeliveryLegacyFields', 'playable_url', 'browser_native_sd_url'];
const isVideoPart = (o: Obj): boolean => o.__typename === 'Video' || VIDEO_KEYS.some((k) => k in o);

/** One photo or video is described by several fragments sharing an id; group them first. */
class MediaBag {
  private parts = new Map<string, Obj[]>();
  add(o: Obj): void {
    const id = str(o.id);
    if (!id || !(o.__typename === 'Photo' || 'photo_image' in o || 'viewer_image' in o || isVideoPart(o))) return;
    const list = this.parts.get(id);
    if (list) list.push(o); else this.parts.set(id, [o]);
  }
  ids(): Iterable<string> { return this.parts.keys(); }
  assets(): MediaAsset[] {
    const out: MediaAsset[] = [];
    for (const parts of this.parts.values()) {
      const image = bestImage(parts);
      if (parts.some(isVideoPart)) {
        const url = bestVideo(parts);
        const dims = parts.find((p) => count(p.width) !== null && count(p.height) !== null);
        if (url) out.push({ type: 'video', url, width: count(dims?.width), height: count(dims?.height), downloadable: true });
        else if (image) out.push({ type: 'video', ...image, downloadable: false });
      } else if (image) out.push({ type: 'image', ...image, downloadable: true });
    }
    return out;
  }
}

function firstCount(...vals: unknown[]): number | null {
  for (const v of vals) {
    const n = count(v);
    if (n !== null) return n;
  }
  return null;
}

const reactionCount = (fb: unknown): number | null => firstCount(
  get(fb, 'reaction_count', 'count'), get(fb, 'reactors', 'count'), get(fb, 'unified_reactors', 'count'),
  get(fb, 'i18n_reaction_count'), get(fb, 'reactors', 'count_reduced'));

function readMetrics(m: Metrics, o: Obj): void {
  m.likes ??= reactionCount(o);
  m.comments ??= firstCount(
    o.total_comment_count, get(o, 'comment_rendering_instance', 'comments', 'total_count'),
    get(o, 'comment_count', 'total_count'), get(o, 'comments', 'total_count'));
  m.shares ??= firstCount(get(o, 'share_count', 'count'), o.i18n_share_count);
  m.views ??= firstCount(o.video_view_count, o.play_count);
}

/** Objects under these keys describe someone else's content. */
const FOREIGN_KEYS = ['attached_story', 'interesting_top_level_comments', 'parent_story'];

function skipForeign(o: Obj, skip: Set<unknown>): void {
  for (const k of FOREIGN_KEYS) {
    const v = o[k];
    if (Array.isArray(v)) v.forEach((x) => skip.add(x)); else if (v) skip.add(v);
  }
}

interface StoryResult {
  item: Item | null;
  ad: boolean;
  /** Ids that name this story: its post id, its photos and videos, and those in its links. */
  refs: Set<string>;
  /** Everything that was read. Without an item, none of it can be a story on its own. */
  seen: Set<Obj>;
}

function readStory(root: Obj): StoryResult {
  const refs = new Set<string>(), seen = new Set<Obj>();
  const skip = new Set<unknown>();
  const bag = new MediaBag();
  const metrics: Metrics = { likes: null, comments: null, shares: null, views: null };
  let postId = str(root.post_id) ?? storyPostId(root.id);
  let author: Author | null = null;
  let text = '', url: string | null = null, createdAt: string | null = null;
  let ad = false;

  walk(root, (o) => {
    if (skip.has(o)) return false;
    if (isAd(o)) { ad = true; return false; }
    if (isComment(o)) return false;
    skipForeign(o, skip);

    if (o !== root && isStory(o)) {
      const other = str(o.post_id) ?? storyPostId(o.id);
      if (postId && other && other !== postId) return false;
      // Two undecodable, different story ids: assume different stories.
      if (!other && str(o.id) && str(root.id) && o.id !== root.id) return false;
      postId ??= other;
    }
    seen.add(o);

    if (Array.isArray(o.actors)) {
      const a = toAuthor(o.actors[0]);
      if (!author) { if (a.id || a.name) author = a; }
      else if (a.id === author.id) author = { ...author, name: author.name ?? a.name, url: author.url ?? a.url, handle: author.handle ?? a.handle };
    }
    if (o.__typename === undefined || o.__typename === 'Story') {
      const t = str(get(o, 'message', 'text')) ?? '';
      if (t.length > text.length) text = t;
      createdAt ??= isoFromSeconds(o.creation_time);
      if (isStory(o) || 'creation_time' in o) {
        for (const link of [o.permalink_url, o.wwwURL, o.url].map(cleanUrl)) {
          url ??= link;
          const ref = link && pageRef(link);
          if (ref) refs.add(ref);
        }
      }
    }
    if (!targetIds(o.id)?.[2]) readMetrics(metrics, o);
    bag.add(o);
    return undefined;
  }, 100_000);

  if (postId) refs.add(postId);
  for (const id of bag.ids()) refs.add(id);
  const item = ad || !postId || !(author || text || createdAt) ? null : makeItem({
    platform: 'facebook', kind: 'post', nativeId: postId, url: url ?? `${BASE}/${postId}`,
    author: author ?? {}, text, createdAt, postId, metrics, media: bag.assets(),
  });
  return { item, ad, refs, seen };
}

function commentUrl(o: Obj): string | null {
  const links = o.comment_action_links;
  const found = cleanUrl(get(o, 'feedback', 'url')) ?? cleanUrl(o.url);
  if (found || !Array.isArray(links)) return found;
  for (const l of links) {
    const u = cleanUrl(get(l, 'comment', 'url'));
    if (u) return u;
  }
  return null;
}

function readComment(o: Obj): Item | null {
  const ids = targetIds(o.id) ?? targetIds(get(o, 'feedback', 'id'));
  const nativeId = str(o.legacy_fbid) ?? ids?.[2] ?? null;
  const postId = ids?.[1] ?? null;
  // Text that belongs to no known post may not be a public comment at all.
  if (!nativeId || !postId || !(isObj(o.author) || isObj(o.body))) return null;

  const url = commentUrl(o);
  const params = url ? new URL(url).searchParams : null;
  let parentId: string | null = null;
  for (const k of ['comment_direct_parent', 'comment_parent']) {
    parentId ??= str(get(o, k, 'legacy_fbid')) ?? targetIds(get(o, k, 'id'))?.[2] ?? null;
  }
  if (!parentId && params?.has('reply_comment_id')) {
    const p = params.get('comment_id');
    parentId = p && /^\d+$/.test(p) ? p : targetIds(p)?.[2] ?? null;
  }
  if (parentId === nativeId) parentId = null;

  const bag = new MediaBag();
  walk(o.attachments, (m) => {
    if (isComment(m) || isStory(m)) return false;
    bag.add(m);
    return undefined;
  }, 5_000);

  const fb = o.feedback;
  const fallback = `${BASE}/${postId}?comment_id=${parentId ?? nativeId}${parentId ? `&reply_comment_id=${nativeId}` : ''}`;
  return makeItem({
    platform: 'facebook', kind: 'comment', nativeId, url: url ?? fallback, author: toAuthor(o.author),
    text: str(get(o, 'body', 'text')) ?? str(get(o, 'preferred_body', 'text')), createdAt: isoFromSeconds(o.created_time),
    postId, parentId,
    metrics: {
      likes: reactionCount(fb),
      comments: firstCount(get(fb, 'replies_fields', 'total_count'), get(fb, 'replies_fields', 'count'), get(fb, 'total_reply_count')),
    },
    media: bag.assets(),
  });
}

// Facebook identifies the reaction in a reactors list only by these fixed ids.
const REACTIONS: Record<string, string> = {
  '1635855486666999': 'like', '1678524932434102': 'love', '613557422527858': 'care', '115940658764963': 'haha',
  '478547315650144': 'wow', '908563459236466': 'sad', '444813342392137': 'angry',
};

function reactionName(edge: Json): string | null {
  const info = get(edge, 'feedback_reaction_info') ?? get(edge, 'feedback_reaction');
  const id = str(get(info, 'id')) ?? str(get(info, 'key'));
  return (id && Object.hasOwn(REACTIONS, id) ? REACTIONS[id] : null)
    ?? str(get(info, 'reaction_type'))?.toLowerCase() ?? str(get(info, 'localized_name'))?.toLowerCase() ?? null;
}

/** The post, photo or video id in a permalink. Newer links carry an opaque "pfbid..." instead of a number. */
function pageRef(href: string): string | null {
  try {
    const u = new URL(href);
    const m = /\/(?:posts|permalink|videos|reel|photos)\/(?:[^/]+\/)?(\d+|pfbid\w+)\/?$/.exec(u.pathname);
    const id = m?.[1] ?? u.searchParams.get('story_fbid') ?? u.searchParams.get('fbid') ?? u.searchParams.get('v');
    return id && /^(\d+|pfbid\w+)$/.test(id) ? id : null;
  } catch { return null; }
}

/** What the page shows when it is a single post; null on lists and on links that name no id. */
function openedRef(pageUrl: string): string | null {
  try { return detect(new URL(pageUrl))?.type === 'post' ? pageRef(pageUrl) : null; } catch { return null; }
}

function readReactors(o: Obj, pageUrl: string): Item[] {
  const edges = get(o, 'reactors', 'edges');
  if (!Array.isArray(edges)) return [];
  const ids = targetIds(o.id);
  const pageId = pageRef(pageUrl);
  const postId = ids?.[1] ?? (pageId && /^\d+$/.test(pageId) ? pageId : null);
  if (!postId) return [];
  const commentId = ids?.[2] ?? null;
  const out: Item[] = [];
  for (const e of edges) {
    const author = toAuthor(get(e, 'node'));
    if (!author.id || !author.name) continue;
    out.push(makeItem({
      platform: 'facebook', kind: 'reaction',
      nativeId: [postId, commentId, author.id].filter(Boolean).join('_'),
      url: `${BASE}/${postId}`, author, postId, parentId: commentId, reaction: reactionName(e),
    }));
  }
  return out;
}

const unsafeKey = (k: string): boolean => k === '__proto__' || k === 'constructor' || k === 'prototype';

function mergeInto(target: Obj, src: Obj, depth = 0): void {
  for (const [k, v] of Object.entries(src)) {
    if (unsafeKey(k)) continue;
    const old = Object.hasOwn(target, k) ? target[k] : undefined;
    if (isObj(old) && isObj(v) && depth < 50) mergeInto(old, v, depth + 1);
    else if (v !== null || old === undefined) target[k] = v;
  }
}

/** Applies @stream/@defer patches to the document they belong to. Returns the roots left to read. */
function joinDocs(docs: Json[]): Json[] {
  const roots: Json[] = [];
  let base: Json | undefined;
  for (const doc of docs) {
    if (isPrivatePatch(doc, PRIVATE_KEY)) continue;
    const path = get(doc, 'path');
    const data = get(doc, 'data');
    if (!Array.isArray(path) || !isObj(data)) {
      if (isObj(data)) base = data;
      roots.push(doc);
      continue;
    }
    const keys = path.filter((k): k is string | number => typeof k === 'string' || typeof k === 'number');
    const target = get(base, ...keys);
    const last = keys.at(-1);
    const parent = get(base, ...keys.slice(0, -1));
    if (isObj(target)) mergeInto(target, data);
    else if (Array.isArray(parent) && last === parent.length) parent.push(data);
    else if (!keys.includes('attached_story')) roots.push(data);
  }
  return roots;
}

function parse(payload: CapturedPayload): Item[] {
  const items: Item[] = [];
  try {
    if (isPrivatePage(payload.pageUrl)) return [];
    const opened = openedRef(payload.pageUrl);
    const roots = joinDocs(parseJsonDocs(payload.body));
    for (const root of roots) scrubPrivate(root, isPrivate, PRIVATE_KEY);

    // Ads, and posts that are not the opened one: neither they nor their comments are exported.
    const dropped = new Set<Obj>();
    const droppedIds = new Set<string>(), keptIds = new Set<string>();
    for (const root of roots) {
      const foreign = new Set<unknown>(), openedStories = new Set<unknown>(), noStory = new Set<Obj>();
      walk(root, (o) => {
        if (foreign.has(o) || isAd(o) || isComment(o)) return false;
        skipForeign(o, foreign);
        if (opened && o.creation_story && str(o.id) === opened) openedStories.add(o.creation_story);
        if (!isStory(o) || noStory.has(o)) return undefined;
        const { item, ad, refs, seen } = readStory(o);
        if (!item && !ad) {
          for (const s of seen) noStory.add(s);
          return undefined;
        }
        const keep = item && (!opened || refs.has(opened) || openedStories.has(o));
        if (keep) items.push(item); else dropped.add(o);
        for (const id of refs) (keep ? keptIds : droppedIds).add(id);
        return false;
      });
    }
    const wanted = (i: Item): boolean => !i.postId || keptIds.has(i.postId) || !droppedIds.has(i.postId);
    for (const root of roots) {
      walk(root, (o) => {
        if (isAd(o) || dropped.has(o)) return false;
        if (isComment(o)) {
          const c = readComment(o);
          if (c && wanted(c)) items.push(c);
        }
        if ('reactors' in o) items.push(...readReactors(o, payload.pageUrl).filter(wanted));
        return undefined;
      });
    }
  } catch { /* keep what was read before the failure */ }
  return dedupe(items);
}

function readEmbedded(doc: Document, pageUrl: string): CapturedPayload[] {
  try {
    if (isPrivatePage(pageUrl)) return [];
    return embeddedScripts(doc, pageUrl, 'script[type="application/json"][data-sjs]')
      .filter((p) => /"post_id"|"comet_sections"|"legacy_fbid"|"reactors"/.test(p.body));
  } catch { return []; }
}

export const facebook: PlatformAdapter = { meta: facebookMeta, detect, parse, readEmbedded };
