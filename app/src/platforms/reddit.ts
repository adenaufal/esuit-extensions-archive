import type { Author, CapturedPayload, Item, MediaAsset, PlatformAdapter, Surface } from '../core/types';
import { redditMeta } from './meta';
import { count, dedupe, get, httpsUrl, isObj, isoFromDate, isoFromSeconds, makeItem, parseJsonDocs, str, walk } from './util';
import type { Obj } from './util';

const ORIGIN = 'https://www.reddit.com';
const COMMENTS = 'shreddit-comment, shreddit-profile-comment';
const SEARCH_UNITS = '[data-testid="search-post-unit"], [data-testid="sdui-post-unit"], [data-testid="search-sdui-post"]';
const ADS = 'shreddit-ad-post, shreddit-comments-page-ad, shreddit-comment-tree-ad, [is-promoted], [promoted]:not([promoted="false"])';
const PRIVATE_PATH = /^\/(svc\/shreddit\/)?(message|messages|chat|inbox|notifications?|modmail|mail|settings|account)([/.?-]|$)/i;

const bareId = (v: unknown, prefix: 't1' | 't3'): string | null => {
  const m = /^(?:(t\d)_)?([a-z0-9]+)$/i.exec(str(v) ?? '');
  return m && (!m[1] || m[1].toLowerCase() === prefix) ? m[2]!.toLowerCase() : null;
};

/** Votes are net of downvotes, so a known score can be below zero. */
const score = (v: unknown): number | null => {
  const n = typeof v === 'string' && /^-?\d+$/.test(v) ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};

/** Reddit writes "+0000" with microseconds, which not every engine accepts. */
const stamp = (v: string | null): string | null =>
  isoFromDate(v?.replace(/(\.\d{3})\d+/, '$1').replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));

function author(name: string | null, id: string | null = null): Partial<Author> {
  if (!name || name === '[deleted]' || name === '[removed]') return {};
  return { id, handle: name, name, url: `${ORIGIN}/user/${encodeURIComponent(name)}/` };
}

function redditUrl(v: unknown): URL | null {
  if (typeof v !== 'string' || !v) return null;
  try {
    const u = new URL(v, ORIGIN);
    return u.protocol === 'https:' && /(^|\.)reddit\.com$/.test(u.hostname) ? u : null;
  } catch {
    return null;
  }
}

const postIdIn = (path: string | undefined): string | null =>
  /(?:^|\/)(?:comments|gallery)\/([a-z0-9]+)/i.exec(path ?? '')?.[1]?.toLowerCase() ?? null;

const permalink = (v: unknown, id: string): string => redditUrl(v)?.href ?? `${ORIGIN}/comments/${id}/`;

const isRedditMedia = (u: string): boolean => /(^|\.)(redd\.it|redditmedia\.com|redditstatic\.com)$/.test(new URL(u).hostname);

/** The outside address a link post points to; it is the post's whole content. */
function outsideLink(v: unknown): string | null {
  const u = httpsUrl(v);
  return u && !redditUrl(u) && !isRedditMedia(u) ? u : null;
}

const joinText = (...parts: (string | null)[]): string => parts.filter(Boolean).join('\n\n');

function image(url: unknown, width: unknown = null, height: unknown = null): MediaAsset | null {
  const u = httpsUrl(url);
  return u ? { type: 'image', url: u, width: count(width), height: count(height), downloadable: true } : null;
}

// --- HTML (new Reddit) ---------------------------------------------------

const BLOCK = /^(P|DIV|LI|UL|OL|BLOCKQUOTE|PRE|H[1-6]|TABLE|TR|HR)$/;

/** A loop, because a regex anchored on the line end is quadratic on long runs of spaces. */
function trimBlanks(line: string): string {
  const blank = (i: number) => line[i] === ' ' || line[i] === '\t';
  let start = 0;
  let end = line.length;
  while (start < end && blank(start)) start++;
  while (end > start && blank(end - 1)) end--;
  return line.slice(start, end);
}

function richText(root: Element): string {
  const read = (n: Node, pre: boolean): string => {
    if (n.nodeType === 3) return pre ? n.nodeValue ?? '' : (n.nodeValue ?? '').replace(/\s+/g, ' ');
    if (n.nodeType !== 1) return '';
    const tag = (n as Element).tagName;
    if (tag === 'BR') return '\n';
    if (/^(SCRIPT|STYLE|TEMPLATE|BUTTON|SVG)$/i.test(tag)) return '';
    const inner = [...n.childNodes].map((c) => read(c, pre || tag === 'PRE')).join('');
    if (tag === 'LI') return `\n${inner.trim()}\n`;
    return BLOCK.test(tag) ? `\n\n${inner}\n\n` : inner;
  };
  return read(root, false).split('\n').map(trimBlanks).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** First match that sits in this element itself, not in a nested post or comment. */
function owned(el: Element, selector: string, ownerTags: string): Element | null {
  return [...el.querySelectorAll(selector)].find((x) => x.parentElement?.closest(ownerTags) === el) ?? null;
}

function bestSource(img: Element): MediaAsset | null {
  const set = img.getAttribute('srcset') ?? img.getAttribute('data-lazy-srcset') ?? '';
  let best = image(img.getAttribute('src') ?? img.getAttribute('data-lazy-src'), img.getAttribute('width'), img.getAttribute('height'));
  let top = 0;
  for (const m of set.matchAll(/(https:\/\/\S+)\s+(\d+)w/g)) {
    const w = Number(m[2]);
    const candidate = w > top ? image(m[1], w) : null;
    if (candidate) { best = candidate; top = w; }
  }
  return best;
}

function htmlMedia(el: Element): MediaAsset[] {
  const type = el.getAttribute('post-type');
  const box = owned(el, '[slot="post-media-container"]', 'shreddit-post');
  const player = box?.querySelector('shreddit-player, shreddit-player-2');
  if (player) return playerMedia(player);

  const href = httpsUrl(el.getAttribute('content-href'));
  if (href && new URL(href).hostname === 'i.redd.it') return [image(href)!];
  if (!box || type === 'link') return [];

  // The same picture is repeated as a blurred backdrop, so key on the path.
  const byPath = new Map<string, MediaAsset>();
  for (const img of box.querySelectorAll('img')) {
    const a = bestSource(img);
    if (!a || !isRedditMedia(a.url)) continue;
    const key = new URL(a.url).pathname;
    const old = byPath.get(key);
    if (!old || (a.width ?? 0) > (old.width ?? 0)) byPath.set(key, a);
  }
  return [...byPath.values()];
}

function playerMedia(player: Element): MediaAsset[] {
  // Complete files with sound, when Reddit offers them.
  const packaged = parseJsonDocs(player.getAttribute('packaged-media-json') ?? '')[0];
  const options = get(packaged, 'playbackMp4s', 'permutations');
  let best: MediaAsset | null = null;
  for (const p of Array.isArray(options) ? options : []) {
    const url = httpsUrl(get(p, 'source', 'url'));
    const height = count(get(p, 'source', 'dimensions', 'height'));
    if (url && (!best || (height ?? 0) > (best.height ?? 0))) {
      best = { type: 'video', url, width: count(get(p, 'source', 'dimensions', 'width')), height, downloadable: true };
    }
  }
  if (best) return [best];
  const src = httpsUrl(player.getAttribute('src'));
  if (!src) return [];
  // preview.redd.it serves silent GIF conversions as one MP4; other addresses are streaming manifests.
  const whole = new URL(src).hostname === 'preview.redd.it';
  return [{ type: 'video', url: src, width: null, height: null, downloadable: whole }];
}

function htmlPost(el: Element): Item | null {
  const link = redditUrl(el.getAttribute('permalink'));
  const id = bareId(el.getAttribute('id'), 't3') ?? postIdIn(link?.pathname);
  const title = el.getAttribute('post-title');
  if (!id || (!title && !link)) return null;
  const body = owned(el, '[slot="text-body"]', 'shreddit-post');
  const hidden = el.hasAttribute('score-hidden') || el.hasAttribute('is-score-hidden');
  return makeItem({
    platform: 'reddit', kind: 'post', nativeId: id, url: permalink(link?.href, id),
    author: author(el.getAttribute('author'), str(el.getAttribute('author-id'))),
    text: joinText(title, body && richText(body), outsideLink(el.getAttribute('content-href'))),
    createdAt: stamp(el.getAttribute('created-timestamp')),
    metrics: { likes: hidden ? null : score(el.getAttribute('score')), comments: count(el.getAttribute('comment-count')) },
    media: htmlMedia(el),
  });
}

function htmlComment(el: Element): Item | null {
  const link = redditUrl(el.getAttribute('permalink') ?? el.getAttribute('href'));
  const id = bareId(el.getAttribute('thingid') ?? el.getAttribute('comment-id') ?? el.getAttribute('id'), 't1');
  if (!id) return null;
  const enclosing = el.parentElement?.closest('shreddit-comment');
  const parent = el.getAttribute('parentid');
  const parentId = parent !== null ? (/^t3_/i.test(parent) ? null : bareId(parent, 't1'))
    : bareId(enclosing?.getAttribute('thingid'), 't1');
  const postId = bareId(el.getAttribute('postid'), 't3') ?? postIdIn(link?.pathname) ?? bareId(enclosing?.getAttribute('postid'), 't3');
  const body = owned(el, '[slot="comment"]', COMMENTS) ?? owned(el, '[id$="-comment-rtjson-content"]', COMMENTS);
  const hidden = el.hasAttribute('score-hidden') || el.hasAttribute('is-score-hidden');
  const time = el.getAttribute('created') ?? owned(el, 'faceplate-timeago[ts]', COMMENTS)?.getAttribute('ts') ?? null;
  return makeItem({
    platform: 'reddit', kind: 'comment', nativeId: id,
    url: link?.href ?? (postId ? `${ORIGIN}/comments/${postId}/comment/${id}/` : null),
    author: author(el.getAttribute('author')),
    text: body ? richText(body) : '',
    createdAt: stamp(time), postId, parentId,
    metrics: { likes: hidden ? null : score(el.getAttribute('score')) },
  });
}

/** Search results are plain cards rather than shreddit-post elements. */
function searchCard(el: Element): Item | null {
  const a = el.querySelector('a[data-testid="post-title-text"], a[data-testid="post-title"]');
  const link = redditUrl(a?.getAttribute('href'));
  const id = postIdIn(link?.pathname);
  if (!a || !link || !id) return null;
  const title = richText(a) || a.getAttribute('aria-label');
  if (!title) return null;
  const metrics: { likes?: number | null; comments?: number | null } = {};
  for (const n of el.querySelectorAll('faceplate-number')) {
    const label = n.parentElement?.textContent ?? '';
    if (/\bvotes?\b/i.test(label)) metrics.likes ??= score(n.getAttribute('number'));
    else if (/\bcomments?\b/i.test(label)) metrics.comments ??= count(n.getAttribute('number'));
  }
  return makeItem({
    platform: 'reddit', kind: 'post', nativeId: id, url: link.href, text: title,
    createdAt: stamp(el.querySelector('faceplate-timeago[ts]')?.getAttribute('ts') ?? null), metrics,
  });
}

const isAdElement = (el: Element): boolean => el.closest(ADS) !== null || el.querySelector(':scope > shreddit-ad-post') !== null;

/** Only outermost posts: one nested in another post is the original of a crosspost. */
const isNestedPost = (el: Element): boolean => el.parentElement?.closest('shreddit-post') != null;

function parseHtml(body: string, out: Item[]): void {
  const doc = new DOMParser().parseFromString(body, 'text/html');
  for (const el of doc.querySelectorAll(`shreddit-post, ${COMMENTS}, ${SEARCH_UNITS}`)) {
    if (isAdElement(el)) continue;
    const tag = el.localName;
    let item: Item | null = null;
    if (tag === 'shreddit-post') item = isNestedPost(el) ? null : htmlPost(el);
    else if (tag === 'shreddit-comment' || tag === 'shreddit-profile-comment') item = htmlComment(el);
    else if (!el.querySelector('shreddit-post')) item = searchCard(el);
    if (item) out.push(item);
  }
}

// --- JSON (classic listings and GraphQL) ---------------------------------

const unescapeHtml = (s: string): string =>
  s.replace(/&(lt|gt|quot|#39|amp);/g, (_, e: string) => ({ lt: '<', gt: '>', quot: '"', '#39': "'", amp: '&' })[e] ?? '');

function listingMedia(d: Obj, clean: (v: unknown) => string | null): MediaAsset[] {
  const video = [get(d, 'secure_media', 'reddit_video'), get(d, 'media', 'reddit_video'), get(d, 'preview', 'reddit_video_preview')].find(isObj);
  if (video) {
    const url = httpsUrl(clean(video.fallback_url));
    // The single-file version carries no sound track, so it is only complete for silent clips.
    const silent = video.is_gif === true || video.has_audio === false;
    return url ? [{ type: 'video', url, width: count(video.width), height: count(video.height), downloadable: silent }] : [];
  }
  const order = get(d, 'gallery_data', 'items');
  if (Array.isArray(order)) {
    return order.flatMap((g) => {
      const best = get(d, 'media_metadata', str(get(g, 'media_id')) ?? '', 's');
      const a = image(clean(get(best, 'u')) ?? clean(get(best, 'gif')), get(best, 'x'), get(best, 'y'));
      return a ? [a] : [];
    });
  }
  const source = get(d, 'preview', 'images', 0, 'source');
  const direct = httpsUrl(clean(d.url_overridden_by_dest) ?? clean(d.url));
  if (direct && new URL(direct).hostname === 'i.redd.it') return [image(direct, get(source, 'width'), get(source, 'height'))!];
  const preview = outsideLink(direct) ? null : image(clean(get(source, 'url')), get(source, 'width'), get(source, 'height'));
  return preview ? [preview] : [];
}

function listingPost(d: Obj, clean: (v: unknown) => string | null): Item | null {
  const id = bareId(d.id ?? d.name, 't3');
  if (!id || !str(d.title) || d.promoted === true || d.is_created_from_ads_ui === true) return null;
  return makeItem({
    platform: 'reddit', kind: 'post', nativeId: id, url: permalink(d.permalink, id),
    author: author(str(d.author), str(d.author_fullname)),
    text: joinText(clean(d.title), clean(d.selftext), d.is_self === true ? null : outsideLink(clean(d.url_overridden_by_dest) ?? clean(d.url))),
    createdAt: isoFromSeconds(d.created_utc),
    metrics: {
      likes: d.hide_score === true ? null : score(d.score), comments: count(d.num_comments),
      shares: count(d.num_crossposts), views: count(d.view_count),
    },
    media: listingMedia(d, clean),
  });
}

function listingComment(d: Obj, clean: (v: unknown) => string | null): Item | null {
  const id = bareId(d.id ?? d.name, 't1');
  // Inbox entries reuse the comment type but carry a recipient.
  if (!id || typeof d.body !== 'string' || str(d.dest) !== null) return null;
  const postId = bareId(d.link_id, 't3') ?? postIdIn(str(d.permalink) ?? undefined);
  const parent = str(d.parent_id) ?? '';
  return makeItem({
    platform: 'reddit', kind: 'comment', nativeId: id,
    url: redditUrl(d.permalink)?.href ?? (postId ? `${ORIGIN}/comments/${postId}/comment/${id}/` : null),
    author: author(str(d.author), str(d.author_fullname)), text: clean(d.body),
    createdAt: isoFromSeconds(d.created_utc), postId,
    parentId: parent.startsWith('t1_') ? bareId(parent, 't1') : null,
    metrics: { likes: d.score_hidden === true ? null : score(d.score) },
  });
}

function graphNode(o: Obj): Item | null {
  const full = typeof o.id === 'string' ? o.id : '';
  const created = str(o.createdAt);
  if (!created) return null;
  const by = author(str(get(o, 'authorInfo', 'name')), str(get(o, 'authorInfo', 'id')));
  const text = str(get(o, 'content', 'markdown')) ?? str(get(o, 'content', 'preview'));
  const createdAt = stamp(created);
  if (full.startsWith('t3_') && str(o.title)) {
    const id = bareId(full, 't3');
    if (!id) return null;
    const still = get(o, 'media', 'still', 'source');
    const pic = image(get(still, 'url'), get(still, 'dimensions', 'width'), get(still, 'dimensions', 'height'));
    return makeItem({
      platform: 'reddit', kind: 'post', nativeId: id, url: permalink(o.permalink, id), author: by,
      text: joinText(str(o.title), text, outsideLink(o.url)), createdAt,
      metrics: { likes: o.isScoreHidden === true ? null : score(o.score), comments: count(o.commentCount) },
      media: pic ? [pic] : [],
    });
  }
  const id = full.startsWith('t1_') ? bareId(full, 't1') : null;
  if (!id || text === null) return null;
  const link = redditUrl(o.permalink);
  return makeItem({
    platform: 'reddit', kind: 'comment', nativeId: id, url: link?.href ?? null, author: by, text, createdAt,
    postId: bareId(get(o, 'postInfo', 'id'), 't3') ?? postIdIn(link?.pathname),
    parentId: bareId(get(o, 'parent', 'id'), 't1'),
    metrics: { likes: o.isScoreHidden === true ? null : score(o.score) },
  });
}

function parseJson(payload: CapturedPayload, out: Item[]): void {
  // Listings escape HTML entities unless the request asked for raw_json=1.
  const raw = /[?&]raw_json=1(&|$)/.test(payload.url);
  const clean = (v: unknown): string | null => {
    const s = str(v);
    return s === null || raw ? s : unescapeHtml(s);
  };
  for (const doc of parseJsonDocs(payload.body)) {
    const skip = new WeakSet<object>();
    walk(doc, (o) => {
      if (skip.has(o)) return false;
      if (o.kind === 't4' || o.isSponsored === true || /^(AdPost|PrivateMessage)$/.test(str(o.__typename) ?? '')) return false;
      if (isObj(o.crosspostRoot)) skip.add(o.crosspostRoot);
      let item: Item | null = null;
      if (o.kind === 't3' && isObj(o.data)) item = listingPost(o.data, clean);
      else if (o.kind === 't1' && isObj(o.data)) item = listingComment(o.data, clean);
      else item = graphNode(o);
      if (item) out.push(item);
    });
  }
}

// --- Adapter -------------------------------------------------------------

function isPrivate(href: string): boolean {
  try { return PRIVATE_PATH.test(new URL(href).pathname); } catch { return false; }
}

function detect(url: URL): Surface | null {
  if (url.hostname !== 'www.reddit.com') return null;
  const seg = url.pathname.split('/').filter(Boolean);
  const [a = '', b = '', c = ''] = seg;
  const sort = /^(best|hot|new|top|rising|controversial)$/;
  const feed = (label: string): Surface => ({ type: 'feed', label, kinds: ['post'] });

  if (seg.length === 0 || (seg.length === 1 && sort.test(a))) return feed('Posts on the home page');
  const post = /^\/(?:(?:r|user|u)\/[^/]+\/)?(?:comments|gallery)\/[a-z0-9]+/i.test(url.pathname);
  if (post) return { type: 'post', label: 'This post and its comments', kinds: ['post', 'comment'] };

  const inSub = a === 'r' && b !== '';
  if (a === 'search' || (inSub && c === 'search')) {
    const q = url.searchParams.get('q');
    // These tabs list people, communities or comments, not posts.
    const tab = url.searchParams.get('type') ?? '';
    if (!q || /^(people|user|communities|sr|comments?)$/i.test(tab)) return null;
    return { type: 'search', label: `Search results for "${q}"${inSub ? ` in r/${b}` : ''}`, kinds: ['post'] };
  }
  if (inSub && (c === '' || sort.test(c))) {
    return /^(all|popular)$/i.test(b) ? feed(`Posts in r/${b}`) : { type: 'group', label: `Posts in r/${b}`, kinds: ['post'] };
  }
  if ((a === 'user' || a === 'u') && b) {
    if (c === 'm' && seg[3]) return feed(`Posts in the custom feed ${seg[3]}`);
    if (b === 'me') return null;
    if (c === '' || c === 'overview') return { type: 'profile', label: `Posts and comments from u/${b}`, kinds: ['post', 'comment'] };
    if (c === 'submitted') return { type: 'profile', label: `Posts from u/${b}`, kinds: ['post'] };
    if (c === 'comments') return { type: 'profile', label: `Comments from u/${b}`, kinds: ['comment'] };
  }
  return null;
}

export const reddit: PlatformAdapter = {
  meta: redditMeta,
  detect,
  parse(payload) {
    const out: Item[] = [];
    try {
      if (isPrivate(payload.url) || isPrivate(payload.pageUrl)) return [];
      if (/^\s*</.test(payload.body)) {
        // Suggested posts beside or below the one being read are not part of the page.
        if (/\/svc\/shreddit\/[^?]*(related|recommend|right-rail)/i.test(payload.url)) return [];
        parseHtml(payload.body, out);
      } else parseJson(payload, out);
    } catch { /* keep what was read before the bad node */ }
    return dedupe(out);
  },
  readEmbedded(doc, pageUrl) {
    try {
      if (isPrivate(pageUrl)) return [];
      const selector = `shreddit-post, ${COMMENTS}, ${SEARCH_UNITS}`;
      const pagePost = postIdIn(new URL(pageUrl).pathname);
      const body = [...doc.querySelectorAll(selector)]
        .filter((el) => !isAdElement(el) && el.parentElement?.closest(selector) == null)
        .filter((el) => !pagePost || el.localName !== 'shreddit-post' || bareId(el.getAttribute('id'), 't3') === pagePost)
        .map((el) => el.outerHTML)
        .join('\n');
      return body ? [{ url: pageUrl, body, source: 'embedded', pageUrl }] : [];
    } catch {
      return [];
    }
  },
};
