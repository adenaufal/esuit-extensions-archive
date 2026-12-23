import { describe, expect, it } from 'vitest';
import type { CapturedPayload } from '../../src/core/types';
import { idToShortcode, instagram, shortcodeToId } from '../../src/platforms/instagram';

const POST_ID = '3390920896561588969';
const CODE = 'C8O-JbtAKrp';
const POST_PAGE = `https://www.instagram.com/p/${CODE}/`;
const GQL = 'https://www.instagram.com/graphql/query';
const pay = (body: unknown, url = GQL, pageUrl = 'https://www.instagram.com/lena.fields/'): CapturedPayload => {
  expect(instagram.meta.capture.some((re) => re.test(url)), `${url} is captured`).toBe(true);
  return { url, pageUrl, source: 'network', body: typeof body === 'string' ? body : JSON.stringify(body) };
};
const user = { pk: '11', username: 'lena.fields', full_name: 'Lena Fields' };
const img = (n: string, width: number, height: number) => ({ url: `https://cdn.example/${n}.jpg`, width, height });
const media = (pk: string, extra: object = {}) => ({
  pk, id: `${pk}_11`, code: idToShortcode(pk), taken_at: 1700000000, media_type: 1, user, caption: { pk: '1', text: `Post ${pk}`, user, created_at: 1 },
  like_count: 5, comment_count: 2, image_versions2: { candidates: [img('s', 320, 320), img('l', 1080, 1350)] }, ad_id: null, ...extra,
});
const comment = (pk: string, extra: object = {}) => ({
  pk, user: { pk: '22', username: 'omar_k' }, text: `Comment ${pk}`, created_at: 1700000100, comment_like_count: 0, child_comment_count: 0, parent_comment_id: null, ...extra,
});

it('converts shortcodes both ways', () => {
  expect(shortcodeToId(CODE)).toBe(POST_ID);
  expect(idToShortcode(POST_ID)).toBe(CODE);
  expect(shortcodeToId(CODE + 'x'.repeat(28))).toBe(POST_ID);
  expect(shortcodeToId('no spaces!')).toBeNull();
});

describe('instagram detect', () => {
  it.each([
    ['/', 'feed'], ['/reels/', 'feed'], ['/explore/', 'feed'], ['/lena.fields/', 'profile'], ['/lena.fields/reels/', 'profile'],
    ['/p/C8O-JbtAKrp/', 'post'], ['/lena.fields/p/C8O-JbtAKrp/', 'post'], ['/reel/C8O-JbtAKrp/', 'post'], ['/reels/C8O-JbtAKrp/', 'post'],
    ['/explore/tags/rye/', 'search'], ['/explore/locations/1/x/', 'search'], ['/explore/search/keyword/?q=rye', 'search'],
    ['/accounts/login/', null], ['/accounts/edit/', null], ['/direct/inbox/', null], ['/stories/lena.fields/1/', null],
    ['/lena.fields/followers/', null], ['/lena.fields/saved/', null], ['/%E0%A4%A', null],
  ])('%s -> %s', (path, want) => expect(instagram.detect(new URL(path, 'https://www.instagram.com'))?.type ?? null).toBe(want));
});

describe('instagram posts', () => {
  it('reads an api/v1 feed page and its next page', () => {
    const out = [media('100'), media('101')].flatMap((m, i) =>
      instagram.parse(pay({ items: [m], more_available: true, next_max_id: `p${i}` }, 'https://www.instagram.com/api/v1/feed/user/11/?max_id=1')));
    expect(out.map((i) => i.id)).toEqual(['instagram:post:100', 'instagram:post:101']);
    expect(out[0]).toMatchObject({
      url: `https://www.instagram.com/p/${idToShortcode('100')}/`, text: 'Post 100', createdAt: '2023-11-14T22:13:20.000Z',
      author: { id: '11', handle: 'lena.fields', name: 'Lena Fields', url: 'https://www.instagram.com/lena.fields/' },
      metrics: { likes: 5, comments: 2, shares: null, views: null },
      media: [{ type: 'image', url: 'https://cdn.example/l.jpg', width: 1080, height: 1350, downloadable: true }],
    });
  });

  it('reads the GraphQL timeline, carousels, hidden likes and duplicates', () => {
    const carousel = media('102', {
      media_type: 8, like_and_view_counts_disabled: true, like_count: 3,
      carousel_media: [
        { id: '1021_11', media_type: 1, image_versions2: { candidates: [img('a', 10, 10)] } },
        { id: '1022_11', media_type: 2, image_versions2: { candidates: [img('b', 10, 10)] }, video_versions: [
          { url: 'https://cdn.example/lo.mp4', width: 480, height: 854 }, { url: 'https://cdn.example/hi.mp4', width: 720, height: 1280 }] },
        { id: '1023_11', media_type: 2, image_versions2: { candidates: [img('c', 10, 10)] } },
      ],
    });
    const out = instagram.parse(pay({ data: { xdt_api__v1__feed__user_timeline_graphql_connection: { edges: [{ node: carousel }, { node: carousel }], page_info: {} } } }));
    expect(out).toHaveLength(1);
    expect(out[0]?.metrics.likes).toBeNull();
    expect(out[0]?.media.map((m) => [m.type, m.url, m.downloadable])).toEqual([
      ['image', 'https://cdn.example/a.jpg', true], ['video', 'https://cdn.example/hi.mp4', true], ['video', 'https://cdn.example/c.jpg', false],
    ]);
  });

  it('reads the older shortcode_media shape with nested comments', () => {
    const out = instagram.parse(pay({ data: { xdt_shortcode_media: {
      __typename: 'XDTGraphImage', id: '100', shortcode: 'Bk', display_url: 'https://cdn.example/d.jpg', dimensions: { width: 1, height: 2 },
      taken_at_timestamp: 1700000000, owner: { id: '11', username: 'lena.fields' }, is_ad: false,
      edge_media_to_caption: { edges: [{ node: { text: 'Old shape' } }] }, edge_media_preview_like: { count: -1 },
      edge_media_to_parent_comment: { count: 2, edges: [{ node: { id: '7', text: 'Hey', created_at: 1700000001, owner: { id: '22', username: 'omar_k' }, edge_liked_by: { count: 1 },
        edge_threaded_comments: { count: 1, edges: [{ node: { id: '8', text: 'Yo', created_at: 1700000002, owner: { id: '11', username: 'lena.fields' }, edge_liked_by: { count: 0 } } }] } } }] },
    } } }));
    expect(out.map((i) => [i.id, i.postId, i.parentId])).toEqual([
      ['instagram:post:100', '100', null], ['instagram:comment:7', '100', null], ['instagram:comment:8', '100', '7'],
    ]);
    expect(out[0]).toMatchObject({ text: 'Old shape', metrics: { likes: null, comments: 2 } });
  });

  it('drops ads and story frames, keeps paid partnerships', () => {
    expect(instagram.parse(pay({ feed_items: [
      { media_or_ad: media('1', { ad_id: '99' }) }, { media_or_ad: media('2', { is_ad: true }) }, { media_or_ad: media('3', { injected: { label: 'Sponsored' } }) },
      { node: { ad: { items: [media('4')] } } }, media('5', { product_type: 'story' }), { media_or_ad: media('6', { is_paid_partnership: true }) },
    ] })).map((i) => i.id)).toEqual(['instagram:post:6']);
  });
});

it('keeps only the opened post, its comments and its likers on a post page', () => {
  const other = media('300', { preview_comments: [comment('90')], edge_liked_by: { edges: [{ node: { id: '5', username: 'ivy.o' } }] } });
  const body = { data: { a: [other, media('301'), media(POST_ID, { preview_comments: [comment('70')] })] } };
  expect(instagram.parse(pay(body, GQL, POST_PAGE)).map((i) => i.id)).toEqual([`instagram:post:${POST_ID}`, 'instagram:comment:70']);
  expect(instagram.parse(pay(body)).filter((i) => i.kind === 'post')).toHaveLength(3);
});

describe('instagram comments and likers', () => {
  const api = `https://www.instagram.com/api/v1/media/${POST_ID}`;
  it('reads api comments with replies, ignoring the caption', () => {
    const body = { caption: { pk: '1', text: 'cap', user, comment_like_count: 0 }, next_min_id: 'x',
      comments: [comment('70', { preview_child_comments: [comment('71')] }), comment('72')] };
    const out = instagram.parse(pay(body, `${api}/comments/?can_support_threading=true`, POST_PAGE));
    expect(out.map((c) => [c.id, c.postId, c.parentId])).toEqual([
      ['instagram:comment:70', POST_ID, null], ['instagram:comment:71', POST_ID, '70'], ['instagram:comment:72', POST_ID, null],
    ]);
    expect(out[1]?.url).toBe(`https://www.instagram.com/p/${CODE}/c/70/r/71/`);
    const replies = instagram.parse(pay({ child_comments: [comment('73')] }, `${api}/comments/70/child_comments/?max_id=`, POST_PAGE));
    expect(replies[0]).toMatchObject({ postId: POST_ID, parentId: '70' });
  });
  it('takes the post from the page for GraphQL comments', () => {
    const body = { data: { xdt_api__v1__media__media_id__comments__connection: { edges: [{ node: comment('70') }, { node: comment('74', { parent_comment_id: '70' }) }] } } };
    expect(instagram.parse(pay(body, GQL, POST_PAGE)).map((c) => [c.postId, c.parentId])).toEqual([[POST_ID, null], [POST_ID, '70']]);
  });
  it('reads likers of posts and comments, but not other user lists', () => {
    const users = [{ pk: '5', username: 'ivy.o', full_name: 'Ivy O' }, { pk: '5', username: 'ivy.o' }, { pk: '6' }];
    const out = instagram.parse(pay({ users, user_count: 2 }, `${api}/likers/`, POST_PAGE));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: `instagram:reaction:${POST_ID}_5`, kind: 'reaction', reaction: 'like', postId: POST_ID, author: { handle: 'ivy.o', name: 'Ivy O' } });
    expect(instagram.parse(pay({ users }, 'https://www.instagram.com/api/v1/media/70/comment_likers/', POST_PAGE))[0]).toMatchObject({ postId: POST_ID, parentId: '70' });
    expect(instagram.parse(pay({ data: { xdt_api__v1__likes__media_id__likers: { users } } }, GQL, POST_PAGE))).toHaveLength(1);
    expect(instagram.parse(pay({ users }, 'https://www.instagram.com/api/v1/users/search/'))).toEqual([]);
  });
});

describe('instagram safety', () => {
  it('never reads direct messages', () => {
    expect(instagram.parse(pay({ inbox: { threads: [{ thread_id: '1', items: [{ item_type: 'media_share', media_share: media('1') }] }] } }))).toEqual([]);
    expect(instagram.parse(pay({ data: { x: { slide_messages: { edges: [{ node: media('1') }] } } } }))).toEqual([]);
    expect(instagram.parse(pay({ items: [media('1')] }, GQL, 'https://www.instagram.com/direct/t/1/'))).toEqual([]);
  });
  it('stops at message containers without a known marker', () => {
    const dm = { pk: '5', text: 'secret', user, parent_comment_id: null };
    for (const body of [
      { threads: [{ messages: [dm] }] }, { threads: [{ last: media('1'), messages: [] }] },
      { direct_inbox: { threads: [{ content: { xma: media('1') } }] } }, { inbox: [media('1')] }, { mailbox: { a: media('1') } },
      { a: { message_id: 'm', content: media('1') } }, { a: { sender_id: '1', content: media('1') } },
      { a: { __typename: 'XDTDirectMediaShare', xma: media('1') } }, { a: { __typename: 'XFBMessage', xma: media('1') } },
      { path: ['viewer', 'direct_inbox', 0], data: { x: media('1') } },
    ]) for (const page of [POST_PAGE.replace(CODE, idToShortcode('1') ?? ''), 'https://www.instagram.com/']) {
      expect(instagram.parse(pay(body, GQL, page)), JSON.stringify(body).slice(0, 80)).toEqual([]);
    }
  });
  it('drops a comment whose post is unknown', () => {
    expect(instagram.parse(pay({ a: [comment('5')] }, GQL, 'https://www.instagram.com/'))).toEqual([]);
    expect(instagram.parse(pay({ a: [comment('5', { media_id: '9_1' })] }, GQL, 'https://www.instagram.com/'))[0]?.postId).toBe('9');
  });
  it('loses only the unreadable item, not the whole response', () => {
    const bad = { pk: '9', username: '\ud800' };
    expect(instagram.parse(pay({ items: [media('1'), media('2', { user: bad }), media('3', { code: '\ud800' }), media('4')] })).map((i) => i.id))
      .toEqual(['instagram:post:1', 'instagram:post:4']);
    expect(instagram.parse(pay({ users: [bad, { pk: '5', username: 'ivy.o' }] }, `https://www.instagram.com/api/v1/media/${POST_ID}/likers/`, POST_PAGE))).toHaveLength(1);
    expect(instagram.parse(pay({ comments: [comment('1', { user: bad }), comment('2')] }, `https://www.instagram.com/api/v1/media/${POST_ID}/comments/`, POST_PAGE))).toHaveLength(1);
  });
  it.each(['', 'null', '{', '<html>', '{"items":[{"pk":{},"code":[],"taken_at":null}]}', '{"users":7,"comments":[null,{"text":"x","pk":1,"user":null}]}', '['.repeat(100000)])('survives %#', (body) => {
    expect(instagram.parse(pay(body, 'https://www.instagram.com/api/v1/media/1/likers/', 'not a url'))).toEqual([]);
  });
  it('reads embedded scripts, including the logged-out post shape', () => {
    const doc = document.implementation.createHTMLDocument();
    for (const data of [{ a: { xig_polaris_media: { if_not_gated_logged_out: media(POST_ID), comments_connection: { edges: [{ node: comment('70') }] } } } }, { config: 1 }]) {
      const s = doc.createElement('script');
      s.type = 'application/json'; s.textContent = JSON.stringify(data); doc.body.append(s);
    }
    const found = instagram.readEmbedded(doc, POST_PAGE);
    expect(found).toHaveLength(1);
    expect(found.flatMap((p) => instagram.parse(p)).map((i) => [i.kind, i.postId])).toEqual([['post', POST_ID], ['comment', POST_ID]]);
  });
});
