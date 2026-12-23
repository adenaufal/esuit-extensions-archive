import type { Author, CapturedPayload, Item, MediaAsset, PlatformAdapter, Surface } from '../core/types';
import { xMeta } from './meta';
import {
  count, dedupe, embeddedScripts, get, httpsUrl, isObj, isoFromDate, makeItem, parseJsonDocs, str, walk,
  type Json, type Obj,
} from './util';

const ORIGIN = 'https://x.com';
const HANDLE = /^\w{1,15}$/;

function toUrl(s: string): URL | null {
  try { return new URL(s); } catch { return null; }
}

const list = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);

/** Ids exceed 2^53, so a JSON number has already lost digits. */
const idOf = (v: unknown): string | null => (typeof v === 'string' && /^[1-9]\d*$/.test(v) ? v : null);

// Two generations of the schema are in use: `legacy.*` and the newer `details`/`counts`/`media_entities`.

/** Returns the tweet object itself, or null for tombstones, previews and anything else. */
function asTweet(node: unknown): Obj | null {
  let o = node;
  for (let i = 0; i < 4 && isObj(o) && o.__typename === 'TweetWithVisibilityResults'; i++) o = o.tweet;
  if (!isObj(o)) return null;
  if (typeof o.__typename === 'string' && o.__typename !== 'Tweet') return null;
  const hasText = [get(o, 'legacy', 'full_text'), get(o, 'details', 'full_text')].some((t) => typeof t === 'string');
  return idOf(o.rest_id) && hasText ? o : null;
}

function authorOf(user: unknown, fallbackId: unknown = null): Author {
  const handle = str(get(user, 'core', 'screen_name')) ?? str(get(user, 'legacy', 'screen_name'));
  return {
    id: idOf(get(user, 'rest_id')) ?? idOf(fallbackId),
    handle,
    name: str(get(user, 'core', 'name')) ?? str(get(user, 'legacy', 'name')),
    url: handle && HANDLE.test(handle) ? `${ORIGIN}/${handle}` : null,
  };
}

const mediaEntities = (t: Obj): Json[] =>
  [get(t, 'legacy', 'extended_entities', 'media'), t.media_entities, get(t, 'legacy', 'entities', 'media')]
    .map(list).find((m) => m.length > 0) ?? [];

function textOf(t: Obj): string {
  const note = get(t, 'note_tweet', 'note_tweet_results', 'result');
  const raw = str(get(note, 'text')) ?? str(get(t, 'details', 'full_text')) ?? str(get(t, 'legacy', 'full_text')) ?? '';
  const links = new Map<string, string>();
  for (const u of [
    ...list(get(t, 'legacy', 'entities', 'urls')), ...list(t.url_entities), ...list(get(note, 'entity_set', 'urls')),
  ]) {
    const short = str(get(u, 'url'));
    const full = str(get(u, 'expanded_url'));
    if (short && full) links.set(short, full);
  }
  // The trailing link to attached media is not part of what the author wrote.
  for (const m of mediaEntities(t)) {
    const short = str(get(m, 'url'));
    if (short) links.set(short, '');
  }
  return raw
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/https?:\/\/t\.co\/\w+/g, (s) => links.get(s) ?? s)
    .trim();
}

function createdAt(t: Obj): string | null {
  const ms = count(get(t, 'details', 'created_at_ms'));
  if (ms) {
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return isoFromDate(get(t, 'legacy', 'created_at'));
}

/** pbs.twimg.com serves the uploaded size only when asked for by name. */
function originalPhoto(url: string): string {
  const u = new URL(url);
  if (u.hostname !== 'pbs.twimg.com' || !u.pathname.startsWith('/media/')) return url;
  u.searchParams.set('name', 'orig');
  return u.href;
}

function mediaAsset(m: Json): MediaAsset | null {
  const info = get(m, 'media_results', 'result', 'media_info');
  const image =
    httpsUrl(get(m, 'media_url_https')) ??
    httpsUrl(get(info, 'original_img_url')) ??
    httpsUrl(get(info, 'preview_image', 'original_img_url'));
  const width = count(get(m, 'original_info', 'width')) ?? count(get(info, 'original_img_width'));
  const height = count(get(m, 'original_info', 'height')) ?? count(get(info, 'original_img_height'));

  const isVideo =
    ['video', 'animated_gif'].includes(str(get(m, 'type')) ?? '') ||
    ['ApiVideo', 'ApiGif'].includes(str(get(info, '__typename')) ?? '');
  if (!isVideo) {
    return image ? { type: 'image', url: originalPhoto(image), width, height, downloadable: true } : null;
  }

  const variants = [...list(get(m, 'video_info', 'variants')), ...list(get(info, 'variants'))].flatMap((v) => {
    const url = httpsUrl(get(v, 'url'));
    return url
      ? [{ url, type: get(v, 'content_type'), rate: count(get(v, 'bitrate')) ?? count(get(v, 'bit_rate')) ?? 0 }]
      : [];
  });
  const mp4 = variants.filter((v) => v.type === 'video/mp4').sort((a, b) => b.rate - a.rate)[0];
  if (mp4) {
    const size = mp4.url.match(/\/(\d+)x(\d+)\//);
    const allowed =
      get(m, 'allow_download_status', 'allow_download') ??
      get(m, 'media_results', 'result', 'allow_download_status', 'allow_download');
    return {
      type: 'video', url: mp4.url,
      width: size ? Number(size[1]) : width, height: size ? Number(size[2]) : height,
      // The author can turn downloads off for a video.
      downloadable: allowed !== false,
    };
  }
  const stream = variants[0];
  if (stream) return { type: 'video', url: stream.url, width, height, downloadable: false };
  return image ? { type: 'image', url: image, width: null, height: null, downloadable: false } : null;
}

const replyTarget = (t: Obj): string | null =>
  idOf(get(t, 'legacy', 'in_reply_to_status_id_str')) ?? idOf(get(t, 'reply_to_results', 'rest_id'));

const REPOST_KEYS = [
  'retweeted_status_result', 'retweeted_status_results', 'retweeted_tweet_results', 'reposted_status_results',
];

/**
 * A repost wrapper repeats the original's text, media and counts under the reposter's name, so
 * only the original is reported. Returns null when the original is unavailable.
 */
function original(t: Obj): Obj | null {
  for (const holder of [t.legacy, t]) {
    for (const key of REPOST_KEYS) {
      const node = get(holder, key);
      if (isObj(node)) return asTweet(node.result);
    }
  }
  return t;
}

function tweetItem(t: Obj, thread: { postId: string | null; parentId: string | null } | null): Item | null {
  const id = idOf(t.rest_id);
  if (!id) return null;
  const author = authorOf(get(t, 'core', 'user_results', 'result'), get(t, 'legacy', 'user_id_str'));
  const metric = (key: string) => count(get(t, 'legacy', key)) ?? count(get(t, 'counts', key));
  return makeItem({
    platform: 'x', kind: thread ? 'comment' : 'post', nativeId: id,
    url: `${author.url ?? `${ORIGIN}/i`}/status/${id}`,
    author, text: textOf(t), createdAt: createdAt(t),
    postId: thread?.postId, parentId: thread?.parentId,
    metrics: {
      likes: metric('favorite_count'), comments: metric('reply_count'),
      shares: metric('retweet_count'), views: count(get(t, 'views', 'count')),
    },
    media: mediaEntities(t).map(mediaAsset).filter((m) => m !== null),
  });
}

/** Finds the conversation root. The newer schema only names the direct parent, so climb through this payload. */
function threadOf(t: Obj, byId: Map<string, Obj>, pagePost: string | null) {
  const target = replyTarget(t);
  if (!target) return null;
  let postId = idOf(get(t, 'legacy', 'conversation_id_str'));
  if (!postId) {
    const seen = new Set<string>();
    let cur = target;
    while (!seen.has(cur)) {
      seen.add(cur);
      const node = byId.get(cur);
      const known = node && idOf(get(node, 'legacy', 'conversation_id_str'));
      const up = node && replyTarget(node);
      if (known) { postId = known; break; }
      if (node && !up) { postId = cur; break; }
      if (!up) { postId = cur === pagePost ? cur : null; break; }
      cur = up;
    }
  }
  return { postId, parentId: target === postId ? null : target };
}

/**
 * Decides what belongs to the opened post: itself, the posts above it and the replies.
 * `isThread` says the response is a conversation, so replies whose root is unknown can be trusted.
 */
function conversationFilter(byId: Map<string, Obj>, pagePost: string, isThread: boolean): (it: Item) => boolean {
  const lineage = new Set([pagePost]);
  const opened = byId.get(pagePost);
  for (let up = opened && replyTarget(opened); up && !lineage.has(up);) {
    lineage.add(up);
    const node = byId.get(up);
    up = node && replyTarget(node);
  }
  const root = opened ? (replyTarget(opened) ? threadOf(opened, byId, pagePost)?.postId ?? null : pagePost) : null;
  if (root) lineage.add(root);
  return (it) => {
    if (lineage.has(it.id.slice(it.id.lastIndexOf(':') + 1))) return true;
    if (it.kind === 'post') return false;
    if ([it.postId, it.parentId].some((id) => id !== null && lineage.has(id))) return true;
    return isThread && (it.postId === null || root === null);
  };
}

/** The "Discover more" list under a post. */
const isRelated = (o: Obj): boolean =>
  [o.entryId, o.entry_id, o.moduleEntryId, o.module_entry_id].some((e) => typeof e === 'string' && /relatedtweets/i.test(e));

const isPromoted = (o: Obj): boolean =>
  isObj(o.promotedMetadata) || isObj(o.promoted_metadata) ||
  [o.entryId, o.entry_id].some((e) => typeof e === 'string' && /promoted/i.test(e));

const isPrivateMessage = (o: Obj): boolean =>
  typeof o.__typename === 'string' && /^(XChat|Dm|DM|DirectMessage)/.test(o.__typename);

const PRIVATE_PAGE = /^\/(messages|i\/chat)(\/|$)/;
const PRIVATE_OPERATION = /^dm|DM[A-Z_]|Dm[A-Z]|DirectMessage|XChat|Inbox|GetConversation|(Send|Get|Edit|Delete)Message/;

function likersOf(p: CapturedPayload, operation: string, pagePost: string | null) {
  const reaction = operation === 'Favoriters' ? 'like' : operation === 'Retweeters' ? 'repost' : null;
  if (!reaction) return null;
  let postId: string | null = null;
  try {
    postId = idOf(get(JSON.parse(toUrl(p.url)?.searchParams.get('variables') ?? 'null'), 'tweetId'));
  } catch { /* POST requests carry the variables in the body instead */ }
  postId ??= pagePost;
  return postId && { postId, reaction };
}

function reactionItem(user: unknown, on: { postId: string; reaction: string }): Item | null {
  const author = authorOf(user);
  if (!author.id || !author.handle) return null;
  return makeItem({
    platform: 'x', kind: 'reaction', nativeId: `${on.postId}:${on.reaction}:${author.id}`,
    url: author.url, author, postId: on.postId, reaction: on.reaction,
  });
}

function parse(payload: CapturedPayload): Item[] {
  const items: Item[] = [];
  try {
    const page = toUrl(payload.pageUrl)?.pathname ?? '';
    const operation = payload.source === 'network'
      ? toUrl(payload.url)?.pathname.split('/').filter(Boolean).pop() ?? '' : '';
    if (PRIVATE_PAGE.test(page) || PRIVATE_OPERATION.test(operation)) return [];

    const pagePost = page.match(/\/status\/(\d+)/)?.[1] ?? null;
    const likers = likersOf(payload, operation, pagePost);
    const tweets: Obj[] = [];
    for (const doc of parseJsonDocs(payload.body)) {
      walk(doc, (o) => {
        if (isPromoted(o) || isRelated(o) || isPrivateMessage(o)) return false;
        const tweet = asTweet(o);
        if (tweet) {
          const source = original(tweet);
          if (source) tweets.push(source);
        }
        // Never descend into a tweet: quoted posts inside it belong to someone else.
        if (tweet || (typeof o.__typename === 'string' && /^Tweet/.test(o.__typename))) return false;
        if (likers && isObj(o.user_results)) {
          const it = reactionItem(o.user_results.result, likers);
          if (it) items.push(it);
          return false;
        }
        return undefined;
      });
    }
    const byId = new Map(tweets.map((t) => [String(t.rest_id), t]));
    // The quotes page lists other people's posts on purpose.
    const belongs = pagePost && !/\/status\/\d+\/quotes(\/|$)/.test(page)
      ? conversationFilter(byId, pagePost, /^Tweet(Detail|Result)/.test(operation)) : () => true;
    for (const t of tweets) {
      // One unreadable post must not cost the others.
      try {
        const it = tweetItem(t, threadOf(t, byId, pagePost));
        if (it && belongs(it)) items.push(it);
      } catch { /* skip it */ }
    }
  } catch { /* keep what was read before the failure */ }
  return dedupe(items);
}

function decode(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

const RESERVED = new Set([
  'account', 'compose', 'download', 'explore', 'hashtag', 'home', 'i', 'intent', 'jobs', 'login', 'logout',
  'messages', 'notifications', 'oauth', 'privacy', 'search', 'settings', 'share', 'signup', 'tos',
]);

function detectPost(handle: string | null, view: string): Surface | null {
  const by = handle ? `post by @${handle}` : 'this post';
  switch (view) {
    case '': case 'photo': case 'video':
      return { type: 'post', label: handle ? `Post by @${handle} and its replies` : 'Post and its replies', kinds: ['post', 'comment'] };
    case 'quotes': return { type: 'post', label: `Quotes of ${by}`, kinds: ['post', 'comment'] };
    case 'likes': return { type: 'post', label: `Likes on ${by}`, kinds: ['reaction'] };
    case 'retweets': case 'reposts': return { type: 'post', label: `Reposts of ${by}`, kinds: ['reaction'] };
    default: return null;
  }
}

function detect(url: URL): Surface | null {
  if (url.hostname !== 'x.com' && url.hostname !== 'twitter.com') return null;
  const [a = '', b = '', c = '', d = ''] = url.pathname.split('/').filter(Boolean).map(decode);
  const kinds: Surface['kinds'] = ['post', 'comment'];
  const isId = (s: string) => /^\d+$/.test(s);

  if (a === 'home' && !b) return { type: 'feed', label: 'Home timeline', kinds };
  if (a === 'explore') return { type: 'feed', label: 'Explore', kinds };
  if (a === 'search') {
    const q = url.searchParams.get('q')?.trim();
    // The People and Lists tabs hold no posts.
    if (!q || ['user', 'list'].includes(url.searchParams.get('f') ?? '')) return null;
    return { type: 'search', label: `Search results for "${q}"`, kinds };
  }
  if (a === 'hashtag' && b) return { type: 'search', label: `Posts tagged #${b}`, kinds };
  if (a === 'i') {
    if (b === 'status' && isId(c)) return detectPost(null, d);
    if (b === 'web' && c === 'status' && isId(d)) return detectPost(null, '');
    if (b === 'communities' && isId(c) && (!d || d === 'media')) return { type: 'group', label: 'Community posts', kinds };
    if (b === 'lists' && isId(c) && !d) return { type: 'feed', label: 'List timeline', kinds };
    if (b === 'bookmarks') return { type: 'feed', label: 'Your bookmarks', kinds };
    return null;
  }
  if (!HANDLE.test(a) || RESERVED.has(a.toLowerCase())) return null;
  if (b === 'status' && isId(c)) return detectPost(a, d);
  switch (b) {
    case '': case 'highlights': case 'articles': return { type: 'profile', label: `Posts from @${a}`, kinds };
    case 'with_replies': return { type: 'profile', label: `Posts and replies from @${a}`, kinds };
    case 'media': return { type: 'profile', label: `Media posts from @${a}`, kinds };
    case 'likes': return { type: 'profile', label: `Posts liked by @${a}`, kinds };
    default: return null;
  }
}

/** Returns the object literal that starts at `from`, ignoring braces inside strings. */
function sliceObject(s: string, from: number): string | null {
  let depth = 0;
  let quoted = false;
  for (let i = from; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '\\') i++;
      else if (ch === '"') quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return s.slice(from, i + 1);
  }
  return null;
}

function readEmbedded(doc: Document, pageUrl: string): CapturedPayload[] {
  try {
    const out = embeddedScripts(doc, pageUrl, 'script[type="application/json"]');
    for (const script of doc.querySelectorAll('script:not([src])')) {
      const text = script.textContent ?? '';
      const start = text.match(/window\.__INITIAL_STATE__\s*=\s*(?=\{)/);
      const body = start && sliceObject(text, (start.index ?? 0) + start[0].length);
      if (body) out.push({ url: pageUrl, body, source: 'embedded', pageUrl });
    }
    // The initial state also holds account settings. Pass it on only when it carries posts.
    return out.filter((p) => /"tweet_?results?"/i.test(p.body));
  } catch {
    return [];
  }
}

export const x: PlatformAdapter = { meta: xMeta, detect, parse, readEmbedded };
