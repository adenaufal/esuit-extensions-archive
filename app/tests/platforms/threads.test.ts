import { describe, expect, it } from 'vitest';
import type { CapturedPayload } from '../../src/core/types';
import { idToShortcode } from '../../src/platforms/instagram';
import { threads } from '../../src/platforms/threads';

const PROFILE = 'https://www.threads.com/@nora.pike';
const POST_PAGE = `${PROFILE}/post/${idToShortcode('1000')}`;
const pay = (body: unknown, pageUrl = PROFILE): CapturedPayload => {
  const url = 'https://www.threads.com/graphql/query';
  expect(threads.meta.capture.some((re) => re.test(url)), `${url} is captured`).toBe(true);
  return { url, pageUrl, source: 'network', body: typeof body === 'string' ? body : JSON.stringify(body) };
};
const nora = { pk: '1', username: 'nora.pike' }, eli = { pk: '2', username: 'eli_s' }, bo = { pk: '3', username: 'bo.t' };
const post = (pk: string, user: object, replyTo: object | null = null, info: object = {}, extra: object = {}) => ({ post: {
  pk, id: `${pk}_x`, code: idToShortcode(pk), user, caption: { text: `Text ${pk}` }, taken_at: 1700000000, like_count: 4, media_type: 19,
  text_post_app_info: { reply_to_author: replyTo, is_reply: !!replyTo, direct_reply_count: 2, repost_count: 1, is_post_unavailable: false, share_info: { quoted_post: null, reposted_post: null }, ...info }, ...extra,
} });
const conn = (...chains: object[][]) => ({ data: { data: { edges: chains.map((thread_items) => ({ node: { id: 'n', thread_items } })) } } });
const ids = (body: unknown, page = PROFILE) => threads.parse(pay(body, page)).map((i) => [i.id, i.postId, i.parentId]);

describe('threads detect', () => {
  it.each([
    ['/', 'feed'], ['/for_you', 'feed'], ['/@nora.pike', 'profile'], ['/@nora.pike/replies', 'profile'],
    ['/@nora.pike/post/C8O-JbtAKrp', 'post'], ['/@nora.pike/post/C8O-JbtAKrp/media', 'post'], ['/t/C8O-JbtAKrp', 'post'], ['/search?q=rye', 'search'],
    ['/search', null], ['/login', null], ['/settings/account', null], ['/activity', null], ['/messages/1', null], ['/@nora.pike/followers', null], ['/%E0%A4%A', null],
  ])('%s -> %s', (path, want) => expect(threads.detect(new URL(path, 'https://www.threads.com'))?.type ?? null).toBe(want));
  it('accepts the old domain', () => expect(threads.detect(new URL('https://www.threads.net/@nora.pike'))?.type).toBe('profile'));
});

it.each(['/', '/@nora.pike', '/search?q=rye', '/@nora.pike/post/C8O-JbtAKrp'])('offers posts and replies on %s', (path) => {
  expect(threads.detect(new URL(path, PROFILE))?.kinds).toEqual(['post', 'comment']);
});

describe('threads parse', () => {
  it('reads a profile page, a next page and duplicates', () => {
    const out = threads.parse(pay(conn([post('1000', nora)], [post('1000', nora)], [post('1001', nora, null, {}, { like_and_view_counts_disabled: true,
      image_versions2: { candidates: [{ url: 'https://cdn.example/s.jpg', width: 1, height: 1 }, { url: 'https://cdn.example/l.jpg', width: 9, height: 9 }] } })])));
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ kind: 'post', text: 'Text 1000', url: POST_PAGE, author: { id: '1', handle: 'nora.pike', url: PROFILE },
      createdAt: '2023-11-14T22:13:20.000Z', metrics: { likes: 4, comments: 2, shares: 1, views: null }, media: [] });
    expect(out[1]?.metrics.likes).toBeNull();
    expect(out[1]?.media.map((m) => m.url)).toEqual(['https://cdn.example/l.jpg']);
    expect(ids(conn([post('1002', nora)]))).toEqual([['threads:post:1002', '1002', null]]);
  });

  it('reports replies as comments away from a post page', () => {
    expect(ids(conn([post('900', eli), post('1000', nora, eli), post('1001', nora, nora)], [post('1100', nora, bo)], [post('1200', nora, null, { is_reply: true })]))).toEqual([
      ['threads:post:900', '900', null], ['threads:comment:1000', '900', null], ['threads:comment:1001', '900', '1000'],
      ['threads:comment:1100', null, null], ['threads:comment:1200', null, null],
    ]);
  });

  it('does not guess a parent on a page that names no author', () => {
    expect(ids(conn([post('2000', eli, nora)]), `https://www.threads.com/t/${idToShortcode('1000')}`)).toEqual([['threads:comment:2000', null, null]]);
  });

  it('never makes an opened self-reply its own parent', () => {
    expect(ids(conn([post('1000', nora, nora)]), POST_PAGE)).toEqual([['threads:comment:1000', null, null]]);
  });

  it('drops suggested threads on a post page, with their replies', () => {
    expect(ids(conn([post('1000', nora)], [post('4000', bo), post('4001', eli, bo), post('4002', bo, nora)],
      [post('1005', nora, null, { share_info: { reposted_post: post('6000', bo).post } })]), POST_PAGE)).toEqual([['threads:post:1000', '1000', null]]);
  });

  it('loses only the unreadable post, not the whole response', () => {
    expect(ids(conn([post('1', eli)], [post('2', { pk: '9', username: '\ud800' })], [post('3', bo)])).map((i) => i[0])).toEqual(['threads:post:1', 'threads:post:3']);
  });

  it('links replies on a post page only when the parent is known', () => {
    expect(ids(conn(
      [post('900', bo), post('1000', nora, bo)],
      [post('2000', eli, nora), post('2001', nora, eli), post('2002', eli, nora)],
      [post('3000', bo, eli)], [post('4000', bo)],
    ), POST_PAGE)).toEqual([
      ['threads:post:900', '900', null], ['threads:comment:1000', '900', null],
      ['threads:comment:2000', '900', '1000'], ['threads:comment:2001', '900', '2000'], ['threads:comment:2002', '900', '2001'],
      ['threads:comment:3000', null, null],
    ]);
  });

  it('links later reply pages that do not repeat the main post', () => {
    expect(ids(conn([post('2000', eli, nora)]), POST_PAGE)).toEqual([['threads:comment:2000', '1000', null]]);
  });

  it('does not emit quoted posts, and credits bare reposts to the original author', () => {
    const quoted = post('5000', eli).post;
    const out = threads.parse(pay(conn(
      [post('1000', nora, null, { share_info: { quoted_post: quoted } })],
      [post('1001', nora, null, { share_info: { reposted_post: post('6000', bo).post } })],
    )));
    expect(out.map((i) => [i.id, i.author.handle])).toEqual([['threads:post:1000', 'nora.pike'], ['threads:post:6000', 'bo.t']]);
  });

  it('drops ads, unavailable posts and messages', () => {
    expect(ids(conn([post('1', eli, null, {}, { ad_id: '7' })], [post('2', eli, null, { is_post_unavailable: true })]))).toEqual([]);
    expect(ids({ data: { threads: [{ messages: [{ share: conn([post('1', eli)]) }] }] } })).toEqual([]);
    expect(ids({ data: { slide_messages: conn([post('1', eli)]) } })).toEqual([]);
    expect(ids(conn([post('1', eli)]), 'https://www.threads.com/messages/1')).toEqual([]);
  });

  it('uses text fragments when there is no caption', () => {
    expect(threads.parse(pay(conn([post('1', eli, null, { text_fragments: { fragments: [{ plaintext: 'Hi ' }, null, { plaintext: 'there' }] } }, { caption: null })])))[0]?.text).toBe('Hi there');
  });

  it.each(['', 'null', '{', '{"thread_items":[null,1,{"post":null}]}', '{"thread_items":{"post":[]}}', '['.repeat(100000)])('survives %#', (body) => {
    expect(threads.parse(pay(body, POST_PAGE))).toEqual([]);
  });

  it('reads embedded scripts', () => {
    const doc = document.implementation.createHTMLDocument();
    for (const data of [{ require: [[{ __bbox: { result: conn([post('1000', nora)]) } }]] }, { config: 1 }]) {
      const s = doc.createElement('script');
      s.type = 'application/json'; s.textContent = JSON.stringify(data); doc.body.append(s);
    }
    const found = threads.readEmbedded(doc, POST_PAGE);
    expect(found).toHaveLength(1);
    expect(found.flatMap((p) => threads.parse(p)).map((i) => i.id)).toEqual(['threads:post:1000']);
  });
});
