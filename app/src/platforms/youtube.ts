import type { Author, CapturedPayload, Item, MediaAsset, PlatformAdapter, Surface } from '../core/types';
import { youtubeMeta } from './meta';
import { count, dedupe, get, httpsUrl, isObj, isoFromDate, makeItem, parseJsonDocs, str, walk } from './util';
import type { Obj } from './util';

const ORIGIN = 'https://www.youtube.com';
const VIDEO_ID = /^[\w-]{11}$/;
const AD_KEY = /^(ad[A-Z]|promoted|inFeedAd|searchPyv|sponsored)/;
/** Suggestions that sit beside the video the user opened, not part of the page being saved. */
const SIDE_KEY = /^(secondaryResults|playerOverlays|autoplay)$/;

/** Responses about single videos. Neighbouring Shorts are prefetched through these too. */
const PLAYER_URL = /\/youtubei\/v1\/(player|reel\/)/;

const videoId = (v: unknown): string | null => (typeof v === 'string' && VIDEO_ID.test(v) ? v : null);
const watchUrl = (id: string): string => `${ORIGIN}/watch?v=${id}`;

/** Reads the text wrappers YouTube uses: plain string, simpleText, runs, or view-model content. */
function txt(v: unknown): string | null {
  if (!isObj(v)) return str(v);
  if (Array.isArray(v.runs)) return v.runs.map((r) => str(get(r, 'text')) ?? '').join('') || null;
  return str(v.simpleText) ?? str(v.content);
}

/** Abbreviations follow the interface language, so unknown ones must yield null, not a number 1000x off. */
const MULTIPLIERS: Record<string, number> = {
  K: 1e3, k: 1e3, rb: 1e3, ribu: 1e3, mil: 1e3, Tsd: 1e3, 천: 1e3,
  万: 1e4, 萬: 1e4, 만: 1e4,
  M: 1e6, jt: 1e6, juta: 1e6, Mio: 1e6, mi: 1e6, Mn: 1e6,
  億: 1e8, 亿: 1e8, 억: 1e8,
  B: 1e9, Mrd: 1e9, Md: 1e9, bi: 1e9,
};

/** Words that may follow a count. Any other word may be an unknown unit, or people watching live. */
const COUNT_NOUN = new RegExp(`^(${[
  'views?', 'likes?', 'comments?', 'repl(y|ies)', 'ditonton', 'tayangan', 'penayangan', 'suka', 'komentar', 'balasan',
  'aufrufe?', 'visualizaci(ón|ones)', 'vistas?', 'visualiza(ção|ções)', 'vues?', 'visualizzazion[ei]', 'görüntüleme',
  'weergaven?', 'visning(ar|er)?', 'wyświetle(nie|nia|ń)', 'просмотр(а|ов)?', 'xem', '回視聴', '회', '次观看', '次觀看',
].join('|')})$`, 'iu');
const COUNT_FILLER = /^(x|de|di|lượt)$/i;

/** True when nothing, or only a known noun, follows the number and its unit. */
function namesCount(tail: string): boolean {
  const words = tail.normalize('NFC').match(/\p{L}+/gu) ?? [];
  return words.length === 0
    || (words.some((w) => COUNT_NOUN.test(w)) && words.every((w) => COUNT_NOUN.test(w) || COUNT_FILLER.test(w)));
}

export function approxCount(v: unknown): number | null {
  const s = txt(v)?.trim();
  if (!s) return null;
  if (/^no (views|likes|comments)$/i.test(s)) return 0;
  if (/\b(watching|waiting|ago)\b/i.test(s)) return null;
  const m = /^(\d[\d.,\u00a0\u202f]*)(\s*)([万萬만億亿억천]|\p{L}+)?(.*)$/u.exec(s);
  if (!m) return null;
  const num = m[1]!.replace(/[.,\u00a0\u202f]+$/, '');
  const unit = m[3];
  const rest = m[4] ?? '';
  let mult = unit !== undefined && Object.hasOwn(MULTIPLIERS, unit) ? MULTIPLIERS[unit]! : null;
  // "B" is thousand in Turkish and "M" is billion in Indonesian.
  if (unit === 'B' && (m[2] !== '' || num.includes(','))) return null;
  if (unit === 'M' && /ditonton/.test(rest)) mult = 1e9;
  // Also rejects stacked units such as "mil M".
  if (!namesCount(mult === null ? (unit ?? '') + rest : rest)) return null;

  const grouped = /^\d{1,3}(?:([.,\u00a0\u202f])\d{3})(?:\1\d{3})*$/.test(num);
  if (mult !== null) {
    const decimal = grouped && !/^\d+\.\d+$/.test(num) ? num.replace(/\D/g, '') : num.replace(',', '.');
    const n = Number(decimal);
    return Number.isFinite(n) ? Math.round(n * mult) : null;
  }
  if (!grouped && !/^\d+$/.test(num)) return null;
  return Number(num.replace(/\D/g, ''));
}

/** A large or abbreviated number followed by any words: a statistic, though maybe not one we can name. */
function looksLikeCount(text: string): boolean {
  const m = /^(\d[\d.,\u00a0\u202f]*)\s*([万萬만億亿억천]|\p{L}+)?/u.exec(text.trim());
  return m !== null && (m[1]!.replace(/\D/g, '').length > 3 || (m[2] !== undefined && Object.hasOwn(MULTIPLIERS, m[2])));
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** "Premiered Dec 1, 2026" names a real day; "2 days ago" does not and stays null. */
function absoluteDate(v: unknown): string | null {
  const m = /^(?:Premiered|Streamed live on|Published on)?\s*([A-Z][a-z]{2,8}) (\d{1,2}), (\d{4})$/.exec(txt(v) ?? '');
  const month = m ? MONTHS.indexOf(m[1]!.slice(0, 3).toLowerCase()) : -1;
  return m && month >= 0 ? new Date(Date.UTC(Number(m[3]), month, Number(m[2]))).toISOString() : null;
}

function bestImage(...lists: unknown[]): MediaAsset[] {
  let best: MediaAsset | null = null;
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const t of list) {
      const raw = get(t, 'url');
      const url = httpsUrl(typeof raw === 'string' && raw.startsWith('//') ? `https:${raw}` : raw);
      if (!url) continue;
      const width = count(get(t, 'width'));
      if (!best || (width ?? 0) > (best.width ?? 0)) {
        best = { type: 'image', url, width, height: count(get(t, 'height')), downloadable: true };
      }
    }
  }
  return best ? [best] : [];
}

function handleOf(v: unknown): string | null {
  const m = /(?:^|\/)@([^/?#]+)/.exec(typeof v === 'string' ? v : '');
  if (!m) return null;
  try { return decodeURIComponent(m[1]!); } catch { return m[1]!; }
}

function channel(browse: unknown, name: string | null): Partial<Author> {
  const rawId = str(get(browse, 'browseId'));
  const id = rawId?.startsWith('UC') ? rawId : null;
  const handle = handleOf(get(browse, 'canonicalBaseUrl')) ?? (name?.startsWith('@') ? name.slice(1) : null);
  return { id, handle, name, url: handle ? `${ORIGIN}/@${handle}` : id ? `${ORIGIN}/channel/${id}` : null };
}

function byline(...texts: unknown[]): Partial<Author> | null {
  for (const t of texts) {
    const name = txt(t);
    if (!name) continue;
    const runs = get(t, 'runs');
    const linked = Array.isArray(runs) ? runs.find((r) => isObj(get(r, 'navigationEndpoint', 'browseEndpoint'))) : undefined;
    return channel(get(linked, 'navigationEndpoint', 'browseEndpoint'), name);
  }
  return null;
}

function isAd(node: Obj): boolean {
  let ad = false;
  walk(node, (o) => {
    if (ad) return false;
    for (const [k, v] of Object.entries(o)) {
      if (AD_KEY.test(k) || (/style$/i.test(k) && typeof v === 'string' && /_AD(_|$)/.test(v))) ad = true;
      else if ((k === 'content' || k === 'simpleText' || k === 'label') && v === 'Sponsored') ad = true;
    }
  });
  return ad;
}

/** Live and upcoming videos show people watching or waiting where others show views. */
function isLive(...badges: unknown[]): boolean {
  let live = false;
  walk(badges, (o) => {
    if (live) return false;
    live = Object.entries(o).some(([k, v]) => /style$/i.test(k) && typeof v === 'string' && /(^|_)(LIVE|UPCOMING)(_|$)/.test(v));
  });
  return live;
}

function fromVideoRenderer(r: Obj, owner: Partial<Author> | null): Item | null {
  const id = videoId(r.videoId);
  const title = txt(r.title) ?? txt(r.headline);
  if (!id || !title) return null;
  const nav = str(get(r, 'navigationEndpoint', 'commandMetadata', 'webCommandMetadata', 'url')) ?? '';
  const short = nav.startsWith('/shorts/') || isObj(get(r, 'navigationEndpoint', 'reelWatchEndpoint'));
  return makeItem({
    platform: 'youtube', kind: 'post', nativeId: id,
    url: short ? `${ORIGIN}/shorts/${id}` : watchUrl(id),
    author: byline(r.ownerText, r.longBylineText, r.shortBylineText) ?? owner ?? {},
    text: title,
    metrics: { views: isLive(r.thumbnailOverlays, r.badges) ? null : approxCount(r.viewCountText) ?? approxCount(r.shortViewCountText) },
    media: bestImage(get(r, 'thumbnail', 'thumbnails')),
  });
}

function fromLockup(l: Obj, owner: Partial<Author> | null): Item | null {
  const type = str(l.contentType) ?? '';
  const id = videoId(l.contentId);
  if (!id || !/_(VIDEO|SHORTS?)$/.test(type)) return null;
  const meta = get(l, 'metadata', 'lockupMetadataViewModel');
  const title = txt(get(meta, 'title'));
  if (!title) return null;

  let author: Partial<Author> | null = null;
  let views: number | null = null;
  const rows = get(meta, 'metadata', 'contentMetadataViewModel', 'metadataRows');
  const live = isLive(l.contentImage, rows);
  const rowList = Array.isArray(rows) ? rows : [];
  rowList.forEach((row, i) => {
    const raw = get(row, 'metadataParts');
    const parts = Array.isArray(raw) ? raw : [];
    for (const part of parts) {
      const text = txt(get(part, 'text'));
      if (!text) continue;
      const browse = get(part, 'text', 'commandRuns', 0, 'onTap', 'innertubeCommand', 'browseEndpoint');
      if (isObj(browse)) { author ??= channel(browse, text); continue; }
      // A lone unlinked first line above the stats row is a multi-channel byline.
      if (i === 0 && parts.length === 1 && rowList.length > 1 && !(live ? /^\d/.test(text) : looksLikeCount(text))) { author ??= channel(null, text); continue; }
      // Lone parts further down are description snippets, which may start with a number.
      if (!live && (parts.length > 1 || /\bviews?$/i.test(text))) views ??= approxCount(text);
    }
  });

  const avatar = get(meta, 'image', 'decoratedAvatarViewModel');
  const avatarBrowse = get(avatar, 'rendererContext', 'commandContext', 'onTap', 'innertubeCommand', 'browseEndpoint');
  if (isObj(avatarBrowse)) {
    const label = str(get(avatar, 'a11yLabel'));
    const known = author as Partial<Author> | null;
    const name = known?.name ?? (label?.startsWith('Go to channel ') ? label.slice(14) : null);
    if (!known?.id) author = channel(avatarBrowse, name);
  }

  return makeItem({
    platform: 'youtube', kind: 'post', nativeId: id,
    url: type.endsWith('_VIDEO') ? watchUrl(id) : `${ORIGIN}/shorts/${id}`,
    author: author ?? owner ?? {}, text: title, metrics: { views },
    media: bestImage(get(l, 'contentImage', 'thumbnailViewModel', 'image', 'sources')),
  });
}

function fromShortsLockup(s: Obj, owner: Partial<Author> | null): Item | null {
  const id = videoId(get(s, 'onTap', 'innertubeCommand', 'reelWatchEndpoint', 'videoId'));
  const title = txt(get(s, 'overlayMetadata', 'primaryText'));
  if (!id || !title) return null;
  return makeItem({
    platform: 'youtube', kind: 'post', nativeId: id, url: `${ORIGIN}/shorts/${id}`,
    author: owner ?? {}, text: title,
    metrics: { views: approxCount(get(s, 'overlayMetadata', 'secondaryText')) },
    media: bestImage(
      get(s, 'thumbnail', 'sources'),
      get(s, 'thumbnailViewModel', 'thumbnailViewModel', 'image', 'sources'),
      get(s, 'thumbnailViewModel', 'image', 'sources'),
    ),
  });
}

function fromChannelPost(p: Obj): Item | null {
  const id = str(p.postId);
  if (!id) return null;
  const images: MediaAsset[] = [];
  walk(p.backstageAttachment, (o) => {
    if (isObj(o.backstageImageRenderer)) images.push(...bestImage(get(o, 'backstageImageRenderer', 'image', 'thumbnails')));
  });
  return makeItem({
    platform: 'youtube', kind: 'post', nativeId: id, url: `${ORIGIN}/post/${encodeURIComponent(id)}`,
    author: channel(get(p, 'authorEndpoint', 'browseEndpoint') ?? get(p, 'authorText', 'runs', 0, 'navigationEndpoint', 'browseEndpoint')
      ?? get(p, 'endpoint', 'browseEndpoint'), txt(p.authorText) ?? txt(p.displayName)),
    text: txt(p.contentText) ?? txt(p.content),
    metrics: {
      likes: approxCount(p.voteCount),
      comments: approxCount(get(p, 'actionButtons', 'commentActionButtonsRenderer', 'replyButton', 'buttonRenderer', 'text')),
    },
    media: images,
  });
}

/** The opened video: its title and its owner arrive in two sibling renderers. */
function fromWatchPage(primary: Obj, secondary: Obj, id: string, comments: number | null): Item {
  const vc = get(primary, 'viewCount', 'videoViewCountRenderer');
  let likes: number | null = null;
  walk(primary.videoActions, (o) => {
    if (likes !== null) return false;
    if (!isObj(o.likeButtonViewModel)) return;
    walk(o.likeButtonViewModel, (b) => {
      const btn = get(b, 'defaultButtonViewModel', 'buttonViewModel');
      if (likes !== null || !isObj(btn)) return;
      const exact = /along with ([\d,]+) other/.exec(str(btn.accessibilityText) ?? '')?.[1];
      likes = approxCount(exact) ?? approxCount(btn.title);
    });
    return false;
  });
  const owner = get(secondary, 'owner', 'videoOwnerRenderer');
  const description = txt(secondary.attributedDescription) ?? txt(secondary.description);
  return makeItem({
    platform: 'youtube', kind: 'post', nativeId: id, url: watchUrl(id),
    author: byline(get(owner, 'title')) ?? {},
    text: [txt(primary.title), description].filter(Boolean).join('\n\n'),
    createdAt: absoluteDate(primary.dateText),
    metrics: { views: get(vc, 'isLive') === true ? null : approxCount(get(vc, 'viewCount')), likes, comments },
  });
}

function fromPlayer(details: Obj, micro: unknown): Item | null {
  const id = videoId(details.videoId);
  if (!id) return null;
  const owner = str(get(micro, 'ownerProfileUrl'));
  const author = channel(
    { browseId: details.channelId ?? null, canonicalBaseUrl: owner },
    str(details.author) ?? str(get(micro, 'ownerChannelName')),
  );
  return makeItem({
    platform: 'youtube', kind: 'post', nativeId: id, url: watchUrl(id), author,
    text: [str(details.title), str(details.shortDescription)].filter(Boolean).join('\n\n'),
    createdAt: isoFromDate(get(micro, 'publishDate')) ?? isoFromDate(get(micro, 'uploadDate')),
    metrics: { views: count(details.viewCount), likes: count(get(micro, 'likeCount')) },
    media: bestImage(get(details, 'thumbnail', 'thumbnails'), get(micro, 'thumbnail', 'thumbnails')),
  });
}

interface CommentContext { postIds: Map<string, string>; fallback: string | null }

function commentItem(id: string, ctx: CommentContext, rest: Partial<Parameters<typeof makeItem>[0]>): Item {
  const parentId = id.includes('.') ? id.slice(0, id.indexOf('.')) : null;
  const postId = ctx.postIds.get(id) ?? (parentId ? ctx.postIds.get(parentId) : undefined) ?? ctx.fallback;
  const base = postId === null ? null : VIDEO_ID.test(postId) ? `${watchUrl(postId)}&` : `${ORIGIN}/post/${encodeURIComponent(postId)}?`;
  return makeItem({
    platform: 'youtube', kind: 'comment', nativeId: id, postId, parentId,
    url: base && `${base}lc=${encodeURIComponent(id)}`, ...rest,
  });
}

function fromCommentRenderer(c: Obj, ctx: CommentContext): Item | null {
  const id = str(c.commentId);
  if (!id) return null;
  return commentItem(id, ctx, {
    author: channel(get(c, 'authorEndpoint', 'browseEndpoint'), txt(c.authorText)),
    text: txt(c.contentText),
    metrics: { likes: approxCount(c.voteCount), comments: count(c.replyCount) },
  });
}

function fromCommentEntity(e: Obj, ctx: CommentContext): Item | null {
  const id = str(get(e, 'properties', 'commentId'));
  if (!id) return null;
  const a = get(e, 'author');
  const browse = get(a, 'channelCommand', 'innertubeCommand', 'browseEndpoint');
  return commentItem(id, ctx, {
    author: channel(
      { browseId: get(a, 'channelId') ?? get(browse, 'browseId') ?? null, canonicalBaseUrl: get(browse, 'canonicalBaseUrl') ?? null },
      str(get(a, 'displayName')),
    ),
    text: txt(get(e, 'properties', 'content')),
    metrics: {
      likes: approxCount(get(e, 'toolbar', 'likeCountNotliked')) ?? approxCount(get(e, 'toolbar', 'likeCountA11y')),
      comments: approxCount(get(e, 'toolbar', 'replyCount')),
    },
  });
}

function toUrl(href: string, base?: string): URL | null {
  try { return new URL(href, base); } catch { return null; }
}

function pagePostId(href: string): string | null {
  const u = toUrl(href);
  if (!u) return null;
  if (u.pathname === '/watch') return videoId(u.searchParams.get('v'));
  const m = /^\/(shorts|live|post)\/([\w-]+)/.exec(u.pathname);
  return m ? (m[1] === 'post' ? m[2]! : videoId(m[2])) : null;
}

const OWN_TAB = /^\/(?:@[^/]+|(?:channel|c|user)\/[^/]+)\/(?:videos|shorts|streams)\/?$/;

/**
 * Cards on a channel's own upload tabs omit the byline. Only those tabs qualify:
 * the channel home tab also shows other people's videos.
 */
function tabOwner(doc: unknown, pageUrl: string): Partial<Author> | null {
  const meta = get(doc, 'metadata', 'channelMetadataRenderer');
  let tab = '';
  walk(doc, (o) => {
    if (tab) return false;
    const r = o.tabRenderer;
    if (get(r, 'selected') === true) tab = str(get(r, 'endpoint', 'commandMetadata', 'webCommandMetadata', 'url')) ?? '';
  });
  if (isObj(meta)) {
    return OWN_TAB.test(tab)
      ? channel({ browseId: meta.externalId ?? null, canonicalBaseUrl: meta.vanityChannelUrl ?? null }, str(meta.title))
      : null;
  }
  // A full page response may arrive before the address bar changes, so trust the URL for continuations only.
  if (get(doc, 'contents') !== undefined) return null;
  const path = toUrl(pageUrl)?.pathname ?? '';
  const handle = OWN_TAB.test(path) ? handleOf(path) : null;
  return handle ? channel({ canonicalBaseUrl: `/@${handle}` }, null) : null;
}

/**
 * Reads the opened video only: neighbours are prefetched and are not what the user is viewing.
 * Stream addresses are never read.
 */
function parsePlayer(doc: unknown, pageId: string | null, out: Item[]): void {
  const skip = new WeakSet<object>();
  walk(doc, (o) => {
    if (skip.has(o)) return false;
    for (const [k, v] of Object.entries(o)) if (isObj(v) && (k === 'streamingData' || AD_KEY.test(k))) skip.add(v);
    if (!isObj(o.videoDetails) || o.videoDetails.videoId !== pageId) return;
    const item = fromPlayer(o.videoDetails, get(o, 'microformat', 'playerMicroformatRenderer'));
    if (item) out.push(item);
  });
}

function parseDoc(doc: unknown, payload: CapturedPayload, out: Item[]): void {
  const pageId = pagePostId(payload.pageUrl);
  parsePlayer(doc, pageId, out);
  if (PLAYER_URL.test(payload.url)) return;

  const skip = new WeakSet<object>();
  const postIds = new Map<string, string>();
  let commentCount: number | null = null;
  let primary: Obj | null = null;
  let secondary: Obj | null = null;
  walk(doc, (o) => {
    if (skip.has(o)) return false;
    if (isObj(o.streamingData)) skip.add(o.streamingData);
    const link = typeof o.url === 'string' && o.url.includes('lc=') ? toUrl(o.url, ORIGIN) : null;
    const lc = link?.searchParams.get('lc');
    const target = link && pagePostId(link.href);
    if (lc && target) postIds.set(lc, target);
    if (isObj(o.commentsEntryPointHeaderRenderer)) commentCount ??= approxCount(o.commentsEntryPointHeaderRenderer.commentCount);
    if (isObj(o.videoPrimaryInfoRenderer)) primary ??= o.videoPrimaryInfoRenderer;
    if (isObj(o.videoSecondaryInfoRenderer)) secondary ??= o.videoSecondaryInfoRenderer;
  });

  if (primary) {
    const id = videoId(get(doc, 'currentVideoEndpoint', 'watchEndpoint', 'videoId'))
      ?? (payload.source === 'embedded' ? pageId : null);
    if (id && VIDEO_ID.test(id)) out.push(fromWatchPage(primary, secondary ?? {}, id, commentCount));
  }

  // Links may lead to other videos, so the open page comes first, and links count only when they agree.
  const linked = new Set(postIds.values());
  const ctx: CommentContext = { postIds, fallback: pageId ?? (linked.size === 1 ? [...linked][0]! : null) };
  const owner = tabOwner(doc, payload.pageUrl);
  const add = (it: Item | null) => { if (it) out.push(it); };

  walk(doc, (o) => {
    if (skip.has(o) || o.targetId === 'watch-next-feed') return false;
    for (const [k, v] of Object.entries(o)) {
      if (!isObj(v)) {
        if (Array.isArray(v) && (AD_KEY.test(k) || SIDE_KEY.test(k))) for (const e of v) if (isObj(e)) skip.add(e);
        continue;
      }
      if (AD_KEY.test(k) || SIDE_KEY.test(k)) { skip.add(v); continue; }
      switch (k) {
        case 'videoRenderer': case 'compactVideoRenderer': case 'gridVideoRenderer':
        case 'playlistVideoRenderer': case 'reelItemRenderer':
          if (!isAd(v)) add(fromVideoRenderer(v, k === 'playlistVideoRenderer' ? null : owner));
          skip.add(v);
          break;
        case 'lockupViewModel':
          if (!isAd(v)) add(fromLockup(v, owner));
          skip.add(v);
          break;
        case 'shortsLockupViewModel':
          if (!isAd(v)) add(fromShortsLockup(v, owner));
          skip.add(v);
          break;
        case 'backstagePostRenderer': case 'sharedPostRenderer':
          // Attached videos and reshared originals belong to someone else.
          add(fromChannelPost(v));
          skip.add(v);
          break;
        case 'commentRenderer': add(fromCommentRenderer(v, ctx)); break;
        case 'commentEntityPayload': add(fromCommentEntity(v, ctx)); break;
      }
    }
  });
}

/** Extracts the object literal assigned to `name` by matching braces outside strings. */
export function extractAssigned(script: string, name: string): string | null {
  const m = new RegExp(`${name}["']?\\]?\\s*=\\s*\\{`).exec(script);
  if (!m) return null;
  const start = m.index + m[0].length - 1;
  let depth = 0;
  let quoted = false;
  for (let i = start; i < script.length; i++) {
    const c = script[i];
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return script.slice(start, i + 1);
  }
  return null;
}

/**
 * In-app navigation keeps the first page's script tags in the DOM.
 * Returns false when the embedded data clearly describes another page.
 */
function belongsToPage(data: unknown, pageUrl: string): boolean {
  const u = toUrl(pageUrl);
  if (!u) return false;
  const dataVideo = videoId(get(data, 'currentVideoEndpoint', 'watchEndpoint', 'videoId'));
  const pageVideo = pagePostId(pageUrl);
  if (dataVideo) return dataVideo === pageVideo;
  if (u.pathname === '/watch') return false;
  const isSearch = isObj(get(data, 'contents', 'twoColumnSearchResultsRenderer'));
  if (isSearch !== (u.pathname === '/results')) return false;
  const meta = get(data, 'metadata', 'channelMetadataRenderer');
  const onChannel = /^\/(@|(channel|c|user)\/)/.test(u.pathname);
  if (isObj(meta) !== onChannel) return false;
  if (!isObj(meta)) return true;
  const pageHandle = handleOf(u.pathname);
  const dataHandle = handleOf(meta.vanityChannelUrl);
  if (pageHandle && dataHandle) return pageHandle.toLowerCase() === dataHandle.toLowerCase();
  const pageChannel = /^\/channel\/([^/]+)/.exec(u.pathname)?.[1];
  return !pageChannel || !meta.externalId || pageChannel === meta.externalId;
}

function detect(url: URL): Surface | null {
  if (url.hostname !== 'www.youtube.com') return null;
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const posts: Surface['kinds'] = ['post'];
  if (path === '/') return { type: 'feed', label: 'Videos on the home page', kinds: posts };
  if (path === '/results') {
    const q = url.searchParams.get('search_query') ?? url.searchParams.get('q');
    return q ? { type: 'search', label: `Search results for "${q}"`, kinds: posts } : null;
  }
  const feed = /^\/feed\/(subscriptions|trending|explore)$/.exec(path)?.[1];
  if (feed) return { type: 'feed', label: `Videos in ${feed}`, kinds: posts };
  if (path === '/playlist' && url.searchParams.get('list')) return { type: 'feed', label: 'Videos in this playlist', kinds: posts };
  const tag = /^\/hashtag\/([^/]+)/.exec(path)?.[1];
  if (tag) return { type: 'search', label: `Videos tagged #${handleOf(`@${tag}`) ?? tag}`, kinds: posts };
  if (pagePostId(url.href)) {
    return path.startsWith('/post/')
      ? { type: 'post', label: 'This channel post and its comments', kinds: ['post', 'comment'] }
      : { type: 'post', label: 'This video and its comments', kinds: ['post', 'comment'] };
  }
  // Playlists, About and search inside a channel do not list its videos.
  if (!/^\/(@[^/]+|(channel|c|user)\/[^/]+)(\/(featured|videos|shorts|streams|posts|community))?$/.test(path)) return null;
  const handle = /^\/@[^/]+/.test(path) ? handleOf(path) : null;
  if (handle) return { type: 'profile', label: `Videos from @${handle}`, kinds: posts };
  return { type: 'profile', label: 'Videos from this channel', kinds: posts };
}

export const youtube: PlatformAdapter = {
  meta: youtubeMeta,
  detect,
  parse(payload) {
    const out: Item[] = [];
    try {
      for (const doc of parseJsonDocs(payload.body)) parseDoc(doc, payload, out);
    } catch { /* keep what was read before the bad node */ }
    return dedupe(out);
  },
  readEmbedded(doc, pageUrl) {
    const out: CapturedPayload[] = [];
    try {
      let data: string | null = null;
      let player: string | null = null;
      for (const s of doc.querySelectorAll('script:not([src])')) {
        const code = s.textContent ?? '';
        if (!data && code.includes('ytInitialData')) data = extractAssigned(code, 'ytInitialData');
        if (!player && code.includes('ytInitialPlayerResponse')) player = extractAssigned(code, 'ytInitialPlayerResponse');
      }
      if (data && belongsToPage(parseJsonDocs(data)[0], pageUrl)) {
        out.push({ url: pageUrl, body: data, source: 'embedded', pageUrl });
      }
      const p = player ? parseJsonDocs(player)[0] : undefined;
      const id = videoId(get(p, 'videoDetails', 'videoId'));
      if (id && id === pagePostId(pageUrl)) {
        // Copy only the descriptive parts: the rest of this object holds stream addresses.
        const body = JSON.stringify({ videoDetails: get(p, 'videoDetails'), microformat: get(p, 'microformat') });
        out.push({ url: pageUrl, body, source: 'embedded', pageUrl });
      }
    } catch { /* an unreadable page has nothing to offer */ }
    return out;
  },
};
