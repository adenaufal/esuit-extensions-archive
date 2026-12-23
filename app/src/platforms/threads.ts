import type { CapturedPayload, Item, PlatformAdapter, Surface } from '../core/types';
import { attempt, isAd, isPrivatePage, mediaAssets, mediaPk, publicDocs, shortcodeToId, toAuthor } from './instagram';
import { threadsMeta } from './meta';
import { count, dedupe, embeddedScripts, get, isObj, isoFromSeconds, makeItem, str, walk, type Obj } from './util';

const BASE = 'https://www.threads.com';
const HOSTS = new Set(['www.threads.com', 'www.threads.net']);

interface PageRef { id: string; handle: string | null }

function pageRef(pageUrl: string): PageRef | null {
  try {
    const path = decodeURIComponent(new URL(pageUrl).pathname);
    const m = /^\/(?:@([\w.]+)\/post|t)\/([\w-]+)/.exec(path);
    const id = m?.[2] ? shortcodeToId(m[2]) : null;
    return id ? { id, handle: m?.[1] ?? null } : null;
  } catch { return null; }
}

function detect(url: URL): Surface | null {
  if (!HOSTS.has(url.hostname)) return null;
  if (pageRef(url.href)) return { type: 'post', label: 'This post and its replies', kinds: ['post', 'comment'] };
  const [a, b, c] = url.pathname.split('/').filter(Boolean);
  if (!a || a === 'for_you' || a === 'following' || (a === 'custom_feed' && b)) {
    return { type: 'feed', label: 'Your feed', kinds: ['post', 'comment'] };
  }
  if (a === 'search') {
    const q = url.searchParams.get('q');
    return q ? { type: 'search', label: `Search: ${q}`, kinds: ['post', 'comment'] } : null;
  }
  const handle = /^(?:@|%40)([\w.]+)$/i.exec(a)?.[1];
  return handle && !c && (!b || ['replies', 'media', 'reposts'].includes(b))
    ? { type: 'profile', label: `Posts from @${handle}`, kinds: ['post', 'comment'] } : null;
}

const isPost = (o: Obj): boolean =>
  mediaPk(o) !== null && str(o.code) !== null && isObj(o.user) && isObj(o.text_post_app_info);

function readText(o: Obj): string {
  const caption = str(get(o, 'caption', 'text'));
  if (caption) return caption;
  const parts = get(o, 'text_post_app_info', 'text_fragments', 'fragments');
  return Array.isArray(parts) ? parts.map((p) => str(get(p, 'plaintext')) ?? '').join('') : '';
}

/** null means unknown. */
interface Reply { postId: string | null; parentId: string | null }

function readPost(o: Obj, reply: Reply | null): Item | null {
  const id = mediaPk(o), code = str(o.code);
  if (!id || !code) return null;
  const info = o.text_post_app_info;
  if (get(info, 'is_post_unavailable') === true) return null;
  const author = toAuthor(o.user, `${BASE}/@`);
  const inline = get(info, 'linked_inline_media');
  const own = mediaAssets(o);
  const c = encodeURIComponent(code);
  return makeItem({
    platform: 'threads', kind: reply ? 'comment' : 'post', nativeId: id,
    url: author.url ? `${author.url}/post/${c}` : `${BASE}/t/${c}`,
    author, text: readText(o), createdAt: isoFromSeconds(o.taken_at),
    postId: reply ? reply.postId : id, parentId: reply?.parentId ?? null,
    metrics: {
      likes: o.like_and_view_counts_disabled === true ? null : count(o.like_count),
      comments: count(get(info, 'direct_reply_count')), shares: count(get(info, 'repost_count')), views: count(o.view_count),
    },
    media: own.length || !isObj(inline) ? own : mediaAssets(inline),
  });
}

const sameUser = (a: unknown, b: unknown): boolean => {
  const idA = str(get(a, 'pk')) ?? str(get(a, 'id')), idB = str(get(b, 'pk')) ?? str(get(b, 'id'));
  if (idA && idB) return idA === idB;
  const nameA = str(get(a, 'username')), nameB = str(get(b, 'username'));
  return nameA !== null && nameA === nameB;
};

const isReply = (o: Obj): boolean =>
  isObj(get(o, 'text_post_app_info', 'reply_to_author')) || get(o, 'text_post_app_info', 'is_reply') === true;

/** The opened post, as far as the payload describes it. */
interface Page { id: string; user: Obj | null; reply: Reply | null }

const chainPosts = (o: Obj): Obj[] =>
  Array.isArray(o.thread_items) ? o.thread_items.map((i) => get(i, 'post')).filter((p): p is Obj => isObj(p) && isPost(p)) : [];

/** A thread lists a conversation chain in order, so each entry may answer the one before it. */
function linkReplies(posts: Obj[], page: Page | null, replies: Map<Obj, Reply>): void {
  const main = page ? posts.findIndex((p) => mediaPk(p) === page.id) : -1;
  posts.forEach((post, i) => {
    if (!isReply(post)) return;
    const to = get(post, 'text_post_app_info', 'reply_to_author');
    const prev = posts[i - 1];
    let reply: Reply = { postId: null, parentId: null };
    if (prev && sameUser(to, prev.user)) {
      const up = replies.get(prev);
      reply = up ? { postId: up.postId, parentId: mediaPk(prev) } : { postId: mediaPk(prev), parentId: null };
    } else if (page?.user && i > main && sameUser(to, page.user)) {
      reply = page.reply ? { postId: page.reply.postId, parentId: page.id } : { postId: page.id, parentId: null };
    }
    replies.set(post, reply);
  });
}

function parse(payload: CapturedPayload): Item[] {
  const items: Item[] = [];
  try {
    if (isPrivatePage(payload.pageUrl)) return [];
    const ref = pageRef(payload.pageUrl);
    for (const root of publicDocs(payload.body)) {
      const replies = new Map<Obj, Reply>();
      const page: Page | null = ref && { id: ref.id, user: ref.handle ? { username: ref.handle } : null, reply: null };
      // The posts the opened one answers, which the page shows above it.
      const above = new Set<Obj>();
      // Suggested threads that the page lists under the opened one.
      const unrelated = new Set<Obj>();
      if (page) {
        walk(root, (o) => {
          const posts = chainPosts(o);
          const main = posts.findIndex((p) => mediaPk(p) === page.id);
          if (main >= 0) {
            linkReplies(posts.slice(0, main + 1), null, replies);
            for (const p of posts.slice(0, main)) above.add(p);
          } else if (posts[0] && !isReply(posts[0])) for (const p of posts) unrelated.add(p);
          if (isPost(o) && mediaPk(o) === page.id) {
            if (isObj(o.user)) page.user = o.user;
            const reply = isReply(o) ? replies.get(o) ?? { postId: null, parentId: null } : null;
            if (!page.reply?.postId) page.reply = reply;
          }
        });
      }
      walk(root, (o) => {
        if (isAd(o)) return false;
        linkReplies(chainPosts(o), page, replies);
        if (!isPost(o)) return undefined;
        // A bare repost has no content of its own: keep the original, credited to its own author.
        const original = get(o, 'text_post_app_info', 'share_info', 'reposted_post');
        const target = isObj(original) ? original : o;
        if (unrelated.has(o) || (target !== o && (isAd(target) || !isPost(target)))) return false;
        const reply = isReply(target) ? replies.get(target) ?? { postId: null, parentId: null } : null;
        if (page && !reply && mediaPk(target) !== page.id && !above.has(o)) return false;
        const item = attempt(() => readPost(target, reply));
        if (item) items.push(item);
        // Stops before share_info.quoted_post, which is someone else's post.
        return false;
      });
    }
  } catch { /* keep what was read before the failure */ }
  return dedupe(items);
}

function readEmbedded(doc: Document, pageUrl: string): CapturedPayload[] {
  try {
    if (isPrivatePage(pageUrl)) return [];
    return embeddedScripts(doc, pageUrl, 'script[type="application/json"]').filter((p) => p.body.includes('"text_post_app_info"'));
  } catch { return []; }
}

export const threads: PlatformAdapter = { meta: threadsMeta, detect, parse, readEmbedded };
