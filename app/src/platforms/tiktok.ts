import type { Author, CapturedPayload, Item, MediaAsset, PlatformAdapter, Surface } from '../core/types';
import { tiktokMeta } from './meta';
import {
  count, dedupe, embeddedScripts, get, httpsUrl, isObj, isoFromSeconds, makeItem, parseJsonDocs, str, walk,
  type Json, type Obj,
} from './util';

const ORIGIN = 'https://www.tiktok.com';

function toUrl(s: string): URL | null {
  try { return new URL(s); } catch { return null; }
}

const list = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);

/** Ids exceed 2^53, so a JSON number has already lost digits. "0" is TikTok's "none". */
const idOf = (v: unknown): string | null => (typeof v === 'string' && /^[1-9]\d*$/.test(v) ? v : null);

const mediaUrl = (v: unknown): string | null =>
  httpsUrl(typeof v === 'string' && v.startsWith('//') ? `https:${v}` : v);

const firstUrl = (v: unknown): string | null => {
  for (const u of list(v)) {
    const ok = mediaUrl(u);
    if (ok) return ok;
  }
  return null;
};

const profileUrl = (handle: string | null) => (handle ? `${ORIGIN}/@${encodeURIComponent(handle)}` : null);

const isAd = (o: Obj): boolean =>
  [o.isAd, o.is_ad, o.is_ads].some((v) => v === true || v === 1) || isObj(o.adInfo) || isObj(o.ad_info);

const isAdWrapper = (o: Obj): boolean => isAd(o) && (isObj(o.item) || isObj(o.itemStruct));

const isPost = (o: Obj): boolean =>
  idOf(o.id) !== null &&
  (isObj(o.author) || typeof o.author === 'string') &&
  (isObj(o.video) || isObj(o.imagePost)) &&
  (typeof o.desc === 'string' || count(o.createTime) !== null);

const isComment = (o: Obj): boolean => idOf(o.cid) !== null && typeof o.text === 'string' && isObj(o.user);

/** Older embedded state stores the author as a bare handle with sibling fields. */
function postAuthor(o: Obj): Author {
  const a = o.author;
  const handle = isObj(a) ? str(a.uniqueId) : str(a);
  return {
    id: isObj(a) ? idOf(a.id) : idOf(o.authorId),
    handle,
    name: isObj(a) ? str(a.nickname) : str(o.nickname),
    url: profileUrl(handle),
  };
}

/**
 * TikTok's own video hosts answer only when the page's Referer and tt_chain_token cookie are sent,
 * and an extension download cannot set Referer.
 */
function isSessionBound(url: string): boolean {
  const u = new URL(url);
  return /(^|\.)tiktok\.com$/.test(u.hostname) || u.searchParams.has('tk');
}

function videoMedia(video: Obj): MediaAsset[] {
  const width = count(video.width);
  const height = count(video.height);
  const options = list(video.bitrateInfo).flatMap((b) => {
    const url = firstUrl(get(b, 'PlayAddr', 'UrlList'));
    if (!url) return [];
    const w = count(get(b, 'PlayAddr', 'Width'));
    const h = count(get(b, 'PlayAddr', 'Height'));
    // Streams under this path carry no audio track.
    const silent = url.includes('/media-video-hvc1/');
    return [{ url, w, h, silent, area: (w ?? 0) * (h ?? 0), bitrate: count(get(b, 'Bitrate')) ?? 0 }];
  });
  options.sort((a, b) => Number(a.silent) - Number(b.silent) || b.area - a.area || b.bitrate - a.bitrate);
  const best = options[0];
  const asset = (url: string, w: number | null, h: number | null): MediaAsset => ({
    type: 'video', url, width: w || null, height: h || null, downloadable: !isSessionBound(url),
  });
  if (best && !best.silent) return [asset(best.url, best.w ?? width, best.h ?? height)];

  const play =
    mediaUrl(video.playAddr) ??
    firstUrl(list(video.playAddr).map((p) => get(p, 'src') ?? null)) ??
    mediaUrl(video.downloadAddr) ??
    best?.url;
  if (play) return [asset(play, width, height)];

  const cover = mediaUrl(video.originCover) ?? mediaUrl(video.cover);
  return cover ? [{ type: 'image', url: cover, width: null, height: null, downloadable: false }] : [];
}

function imageMedia(post: Obj): MediaAsset[] {
  return list(post.images).flatMap((img): MediaAsset[] => {
    const url = firstUrl(get(img, 'imageURL', 'urlList'));
    if (!url) return [];
    return [{
      type: 'image', url,
      width: count(get(img, 'imageWidth')) || null,
      height: count(get(img, 'imageHeight')) || null,
      downloadable: true,
    }];
  });
}

function postItem(o: Obj): Item | null {
  const id = idOf(o.id);
  if (!id) return null;
  const author = postAuthor(o);
  const photo = isObj(o.imagePost);
  // statsV2 holds exact counts as strings; stats can be rounded.
  const stat = (key: string) => count(get(o, 'statsV2', key)) ?? count(get(o, 'stats', key));
  const text = str(o.desc) ??
    list(o.contents).map((c) => str(get(c, 'desc'))).filter((t) => t !== null).join('\n');
  return makeItem({
    platform: 'tiktok', kind: 'post', nativeId: id,
    url: author.url && `${author.url}/${photo ? 'photo' : 'video'}/${id}`,
    author, text,
    createdAt: isoFromSeconds(o.createTime),
    metrics: {
      likes: stat('diggCount'), comments: stat('commentCount'),
      shares: stat('shareCount'), views: stat('playCount'),
    },
    media: isObj(o.imagePost) ? imageMedia(o.imagePost) : isObj(o.video) ? videoMedia(o.video) : [],
  });
}

interface Context { postId: string | null; replyTo: string | null; pagePost: { id: string; url: string } | null }

function context(p: CapturedPayload): Context {
  const page = toUrl(p.pageUrl);
  const m = page?.pathname.match(/^(\/@[^/]+\/(?:video|photo)\/(\d+))/);
  const pagePost = m?.[1] && m[2] ? { id: m[2], url: ORIGIN + m[1] } : null;
  const api = p.source === 'network' ? toUrl(p.url) : null;
  const q = api?.pathname.startsWith('/api/comment/') ? api.searchParams : null;
  return {
    postId: idOf(q?.get('aweme_id')) ?? idOf(q?.get('item_id')) ?? pagePost?.id ?? null,
    replyTo: idOf(q?.get('comment_id')),
    pagePost,
  };
}

function commentItem(o: Obj, ctx: Context): Item | null {
  const id = idOf(o.cid);
  if (!id) return null;
  const handle = str(get(o, 'user', 'unique_id'));
  const postId = idOf(o.aweme_id) ?? ctx.postId;
  const parentId = idOf(o.reply_to_reply_id) ?? idOf(o.reply_id) ?? ctx.replyTo;
  return makeItem({
    platform: 'tiktok', kind: 'comment', nativeId: id,
    // The web app exposes no stable comment permalink, so link the post when its address is known.
    url: ctx.pagePost && ctx.pagePost.id === postId ? ctx.pagePost.url : null,
    author: { id: idOf(get(o, 'user', 'uid')), handle, name: str(get(o, 'user', 'nickname')), url: profileUrl(handle) },
    text: str(o.text),
    createdAt: isoFromSeconds(o.create_time),
    postId,
    parentId: parentId === id ? null : parentId,
    metrics: { likes: count(o.digg_count), comments: count(o.reply_comment_total) },
    media: list(o.image_list).flatMap((img): MediaAsset[] => {
      const url = firstUrl(get(img, 'origin_url', 'url_list')) ?? firstUrl(get(img, 'crop_url', 'url_list'));
      return url ? [{ type: 'image', url, width: null, height: null, downloadable: true }] : [];
    }),
  });
}

function parse(payload: CapturedPayload): Item[] {
  const items: Item[] = [];
  // One unreadable item must not cost the others.
  const add = (read: () => Item | null) => {
    try {
      const it = read();
      if (it) items.push(it);
    } catch { /* skip it */ }
  };
  try {
    if (/^\/messages(\/|$)/.test(toUrl(payload.pageUrl)?.pathname ?? '')) return [];
    const ctx = context(payload);
    for (const doc of parseJsonDocs(payload.body)) {
      walk(doc, (o) => {
        if (isAdWrapper(o)) return false;
        if (isPost(o)) {
          // A post page also loads suggested posts and more from the same author.
          const wanted = !ctx.pagePost || ctx.pagePost.id === o.id;
          if (wanted && !isAd(o)) add(() => postItem(o));
          return false;
        }
        if (isComment(o)) {
          // no_show marks comments TikTok hides from the viewer.
          if (o.no_show === true) return false;
          add(() => commentItem(o, ctx));
        }
        return undefined;
      });
    }
  } catch { /* keep what was read before the failure */ }
  return dedupe(items);
}

function decode(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

const canCapture = (path: string) => tiktokMeta.capture.some((r) => r.test(ORIGIN + path));

function detect(url: URL): Surface | null {
  if (url.hostname !== 'www.tiktok.com') return null;
  const [a = '', b = '', c = ''] = url.pathname.split('/').filter(Boolean).map(decode);

  if (/^@[\w.-]+$/.test(a)) {
    if (!b) return { type: 'profile', label: `Posts from ${a}`, kinds: ['post'] };
    if ((b === 'video' || b === 'photo') && /^\d+$/.test(c)) {
      return { type: 'post', label: `Post by ${a} and its comments`, kinds: ['post', 'comment'] };
    }
    return null;
  }
  if (a === 'tag' && b) return { type: 'search', label: `Posts tagged #${b}`, kinds: ['post'] };
  if (a === 'search' && (!b || b === 'video' || b === 'photo')) {
    const q = url.searchParams.get('q')?.trim();
    return q ? { type: 'search', label: `Search results for "${q}"`, kinds: ['post'] } : null;
  }
  if (!a || (a === 'foryou' && !b)) return { type: 'feed', label: 'For You feed', kinds: ['post'] };
  // These pages use endpoints that only count once the capture list includes them.
  if (a === 'following' && canCapture('/api/following/item_list/')) {
    return { type: 'feed', label: 'Following feed', kinds: ['post'] };
  }
  if (a === 'explore' && canCapture('/api/explore/item_list/')) {
    return { type: 'feed', label: 'Explore feed', kinds: ['post'] };
  }
  if (a === 'music' && b && canCapture('/api/music/item_list/')) {
    return { type: 'search', label: 'Posts using this sound', kinds: ['post'] };
  }
  return null;
}

function readEmbedded(doc: Document, pageUrl: string): CapturedPayload[] {
  try {
    return embeddedScripts(doc, pageUrl, 'script#__UNIVERSAL_DATA_FOR_REHYDRATION__, script#SIGI_STATE');
  } catch {
    return [];
  }
}

export const tiktok: PlatformAdapter = { meta: tiktokMeta, detect, parse, readEmbedded };
