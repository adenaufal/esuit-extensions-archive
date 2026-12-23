import { describe, expect, it } from 'vitest';
import type { CapturedPayload } from '../../src/core/types';
import { reddit } from '../../src/platforms/reddit';

const R = 'https://www.reddit.com/';
const payload = (body: unknown, url = `${R}svc/shreddit/community-more-posts/hot/`, pageUrl = `${R}r/kites/`): CapturedPayload => {
  // A fixture the extension would never capture proves nothing.
  if (url !== 'bad url') expect(reddit.meta.capture.some((re) => re.test(url)), `${url} is not captured`).toBe(true);
  return { url, pageUrl, source: 'network', body: typeof body === 'string' ? body : JSON.stringify(body) };
};
const post = (id: string, attrs = '', inner = '') => `<shreddit-post id="t3_${id}" permalink="/r/kites/comments/${id}/a_title/" post-title="Kites &amp; wind"
  author="mira_okapi" author-id="t2_mira" score="150" comment-count="36" created-timestamp="2026-09-22T19:34:03.310000+0000" ${attrs}>${inner}</shreddit-post>`;
const comment = (id: string, attrs = '', inner = '') => `<shreddit-comment author="teo_fig" score="-4" thingId="t1_${id}" postId="t3_abc1" created="2026-09-22T20:00:00.000000+0000"
  permalink="/r/kites/comments/abc1/comment/${id}/" ${attrs}><div slot="comment"><p>Text ${id}</p></div>${inner}</shreddit-comment>`;

describe('reddit.parse HTML', () => {
  it('reads a post', () => {
    const body = '<div slot="text-body"><div class="md"><p>First\n  <b>bold</b> line.</p><ul><li>one</li><li>two</li></ul></div></div>';
    expect(reddit.parse(payload(post('abc1', 'post-type="text"', body)))).toEqual([{
      id: 'reddit:post:abc1', platform: 'reddit', kind: 'post', url: `${R}r/kites/comments/abc1/a_title/`,
      author: { id: 't2_mira', handle: 'mira_okapi', name: 'mira_okapi', url: `${R}user/mira_okapi/` },
      text: 'Kites & wind\n\nFirst bold line.\n\none\n\ntwo', createdAt: '2026-09-22T19:34:03.310Z',
      postId: null, parentId: null, reaction: null,
      metrics: { likes: 150, comments: 36, shares: null, views: null }, media: [],
    }]);
  });

  it('reads long runs of spaces in code blocks quickly', () => {
    const body = (code: string) => payload(post('abc1', '', `<div slot="text-body"><pre>${code}</pre></div>`));
    expect(reddit.parse(body('a  b \t\n \t c\n\n\n\nd'))[0]?.text).toBe('Kites & wind\n\na  b\nc\n\nd');
    const gap = ' '.repeat(200_000);
    const started = performance.now();
    expect(reddit.parse(body(`x${gap}y`))[0]?.text).toBe(`Kites & wind\n\nx${gap}y`);
    // The quadratic version needs over 20 s here.
    expect(performance.now() - started).toBeLessThan(3000);
  }, 120_000);

  it('reads nested comments without mixing their text', () => {
    const items = reddit.parse(payload(comment('c1', 'depth="0"', comment('c2', 'depth="1" parentid="t1_c1"', comment('c3')))));
    expect(items.map((i) => [i.id, i.text, i.parentId, i.postId])).toEqual([
      ['reddit:comment:c1', 'Text c1', null, 'abc1'], ['reddit:comment:c2', 'Text c2', 'c1', 'abc1'], ['reddit:comment:c3', 'Text c3', 'c2', 'abc1'],
    ]);
    expect(items[0]).toMatchObject({ createdAt: '2026-09-22T20:00:00.000Z', metrics: { likes: -4 } });
  });

  it('drops ads and suggested posts', () => {
    const html = `<shreddit-ad-post>${post('ad1')}</shreddit-ad-post>${post('ad2', 'is-promoted')}${post('ad3', 'promoted')}${post('ok1')}`;
    expect(reddit.parse(payload(html)).map((i) => i.id)).toEqual(['reddit:post:ok1']);
    expect(reddit.parse(payload(post('x1'), `${R}svc/shreddit/related-posts/abc1`))).toEqual([]);
  });

  it('does not emit the original of a crosspost', () => {
    const items = reddit.parse(payload(post('new1', 'post-type="crosspost"', post('orig1', '', '<div slot="text-body">theirs</div>'))));
    expect(items.map((i) => i.id)).toEqual(['reddit:post:new1']);
    expect(items[0]?.text).toBe('Kites & wind');
  });

  it('picks the best gallery source once per picture and ignores other images', () => {
    const img = '<img src="https://preview.redd.it/p1.jpg?width=108" srcset="https://preview.redd.it/p1.jpg?width=320 320w, https://preview.redd.it/p1.jpg?width=1080 1080w">';
    const html = post('g1', 'post-type="gallery"', `<img src="https://preview.redd.it/avatar.png"><div slot="post-media-container"><img src="https://preview.redd.it/p1.jpg?blur=40">${img}<img src="http://preview.redd.it/p2.jpg"></div>`);
    expect(reddit.parse(payload(html))[0]?.media).toEqual([
      { type: 'image', url: 'https://preview.redd.it/p1.jpg?width=1080', width: 1080, height: null, downloadable: true }]);
    const single = reddit.parse(payload(post('i1', 'post-type="image" content-href="https://i.redd.it/full.jpg"')))[0];
    expect(single?.media[0]).toMatchObject({ url: 'https://i.redd.it/full.jpg', downloadable: true });
  });

  it('prefers complete video files and marks streams as not downloadable', () => {
    const packaged = JSON.stringify({ playbackMp4s: { permutations: [360, 720].map((height) => ({ source: { url: `https://packaged-media.redd.it/v/${height}.mp4`, dimensions: { width: height * 2, height } } })) } });
    const wrap = (attrs: string) => post('v1', 'post-type="video"', `<div slot="post-media-container"><shreddit-player-2 src="https://v.redd.it/v/HLSPlaylist.m3u8" ${attrs}></shreddit-player-2></div>`);
    expect(reddit.parse(payload(wrap(`packaged-media-json='${packaged}'`)))[0]?.media).toEqual([
      { type: 'video', url: 'https://packaged-media.redd.it/v/720.mp4', width: 1440, height: 720, downloadable: true }]);
    expect(reddit.parse(payload(wrap('packaged-media-json="{bad"')))[0]?.media[0]).toMatchObject({ type: 'video', downloadable: false });
  });

  it('keeps unknown counts null, deleted authors empty, and outside links in the text', () => {
    const [a] = reddit.parse(payload('<shreddit-post id="t3_n1" post-title="T" author="[deleted]" content-href="https://news.example/story" permalink="//evil.example/x"></shreddit-post>'));
    expect(a).toMatchObject({ url: `${R}comments/n1/`, author: { handle: null, url: null }, createdAt: null, text: 'T\n\nhttps://news.example/story', metrics: { likes: null, comments: null } });
  });

  it('reads search cards', () => {
    const card = (extra = '') => `<div data-testid="search-post-unit" ${extra}><a data-testid="post-title-text" href="/r/kites/comments/s1/t/">Found kite</a>
      <faceplate-timeago ts="2026-09-22T19:34:03.310000+0000"></faceplate-timeago><span><faceplate-number number="12"></faceplate-number> votes</span><span><faceplate-number number="3"></faceplate-number> comments</span></div>`;
    expect(reddit.parse(payload(card()))[0]).toMatchObject({ id: 'reddit:post:s1', text: 'Found kite', author: { handle: null }, metrics: { likes: 12, comments: 3 } });
    expect(reddit.parse(payload(card('is-promoted')))).toEqual([]);
  });

  it('merges duplicates and does not run markup', () => {
    const html = `${post('d1')}${post('d1')}<script>window.__ran = 1</script><img src=x onerror="window.__ran = 1">`;
    expect(reddit.parse(payload(html))).toHaveLength(1);
    expect('__ran' in window).toBe(false);
  });
});

describe('reddit.parse JSON', () => {
  const json = (children: unknown[], url = `${R}r/kites/hot.json?after=t3_zz`) => payload({ kind: 'Listing', data: { after: 't3_next', children } }, url);
  const t3 = (id: string, extra: object = {}) => ({ kind: 't3', data: {
    id, name: `t3_${id}`, title: 'A &amp; B', selftext: '', author: 'mira_okapi', author_fullname: 't2_mira', permalink: `/r/kites/comments/${id}/a/`,
    created_utc: 1790000000, score: 5, num_comments: 2, view_count: null, num_crossposts: 1, ...extra } });

  it('reads listing pages, skipping ads and crosspost originals', () => {
    const items = reddit.parse(json([
      t3('p1', { crosspost_parent_list: [t3('orig').data] }), t3('p2', { promoted: true }), t3('p3', { hide_score: true }), { kind: 'more', data: { id: 'x' } },
    ]));
    expect(items.map((i) => i.id)).toEqual(['reddit:post:p1', 'reddit:post:p3']);
    expect(items[0]).toMatchObject({ text: 'A & B', createdAt: new Date(1790000000000).toISOString(), metrics: { likes: 5, comments: 2, shares: 1, views: null } });
    expect(items[1]?.metrics.likes).toBeNull();
  });

  it('leaves text alone when the request asked for raw_json', () => {
    expect(reddit.parse(json([t3('p1')], `${R}r/kites.json?raw_json=1`))[0]?.text).toBe('A &amp; B');
  });

  it('reads galleries in order and video fallbacks', () => {
    const s = (n: number) => ({ s: { u: `https://preview.redd.it/${n}.jpg?a=1&amp;s=2`, x: 100 * n, y: 50 } });
    const [g, v, silent] = reddit.parse(json([
      t3('g', { gallery_data: { items: [{ media_id: 'm2' }, { media_id: 'm1' }, { media_id: 'gone' }] }, media_metadata: { m1: s(1), m2: s(2) } }),
      t3('v', { secure_media: { reddit_video: { fallback_url: 'https://v.redd.it/x/DASH_720.mp4', width: 1280, height: 720, has_audio: true } } }),
      t3('w', { secure_media: { reddit_video: { fallback_url: 'https://v.redd.it/x/DASH_720.mp4', is_gif: true } } }),
    ]));
    expect(g?.media.map((m) => m.url)).toEqual(['https://preview.redd.it/2.jpg?a=1&s=2', 'https://preview.redd.it/1.jpg?a=1&s=2']);
    expect(v?.media[0]?.downloadable).toBe(false);
    expect(silent?.media[0]?.downloadable).toBe(true);
  });

  it('reads comment trees', () => {
    const t1 = (id: string, parent_id: string, replies: unknown = '') => ({ kind: 't1', data: {
      id, link_id: 't3_p1', parent_id, author: 'teo_fig', body: `b${id}`, created_utc: 1790000000, score: -2, replies } });
    const items = reddit.parse(payload([
      { kind: 'Listing', data: { children: [t3('p1')] } },
      { kind: 'Listing', data: { children: [t1('c1', 't3_p1', { kind: 'Listing', data: { children: [t1('c2', 't1_c1')] } })] } },
    ], `${R}comments/p1.json`));
    expect(items.map((i) => [i.id, i.postId, i.parentId])).toEqual([
      ['reddit:post:p1', null, null], ['reddit:comment:c1', 'p1', null], ['reddit:comment:c2', 'p1', 'c1']]);
    expect(items[1]?.metrics.likes).toBe(-2);
  });

  it('never captures private messages', () => {
    const dm = { kind: 't4', data: { id: 'm1', body: 'secret', author: 'teo_fig', dest: 'mira_okapi' } };
    expect(reddit.parse(json([dm, { kind: 't1', data: { ...dm.data, id: 'c1' } }]))).toEqual([]);
    expect(reddit.parse(json([t3('p1')], `${R}message/inbox.json`))).toEqual([]);
    expect(reddit.parse(payload(post('p1'), `${R}svc/shreddit/notifications/x`))).toEqual([]);
  });

  it('reads GraphQL nodes but not ads or crosspost originals', () => {
    const node = { __typename: 'SubredditPost', id: 't3_q1', title: 'Q', createdAt: '2026-09-22T19:34:03.310000+0000', score: 1, commentCount: 0, authorInfo: { id: 't2_a', name: 'mira_okapi' } };
    const items = reddit.parse(payload({ data: [
      { ...node, crosspostRoot: { ...node, id: 't3_orig' } }, { ...node, id: 't3_ad', __typename: 'AdPost' },
      { __typename: 'Comment', id: 't1_c9', createdAt: '2026-09-22T19:34:03Z', content: { markdown: 'hey' }, postInfo: { id: 't3_q1' }, parent: { id: 't1_c8' }, score: 2 },
    ] }, 'https://gql.reddit.com/'));
    expect(items.map((i) => [i.id, i.postId, i.parentId])).toEqual([['reddit:post:q1', null, null], ['reddit:comment:c9', 'q1', 'c8']]);
  });

  it.each(['', '{', 'null', '<', '<shreddit-post>', '<shreddit-comment thingid="???">', '<shreddit-post id="t3_a', '{"kind":"t3","data":null}',
    '{"kind":"t3","data":{"id":{},"title":1}}', '{"kind":"t1","data":{"id":"a","body":7}}', '{"id":"t3_","title":"x","createdAt":"never"}',
  ])('returns [] for %s', (body) => expect(reddit.parse(payload(body, 'bad url', 'bad url'))).toEqual([]));
});

describe('reddit.readEmbedded', () => {
  const page = (html: string) => new DOMParser().parseFromString(html, 'text/html');

  it('copies outermost posts and comments, and round-trips through parse', () => {
    const html = `<main>${post('abc1')}<shreddit-ad-post>${post('ad1')}</shreddit-ad-post>${comment('c1', '', comment('c2'))}<aside>${post('other')}</aside></main>`;
    const found = reddit.readEmbedded(page(html), `${R}r/kites/comments/abc1/a/`);
    expect(found).toHaveLength(1);
    expect(found[0]?.source).toBe('embedded');
    expect(reddit.parse(found[0]!).map((i) => [i.id, i.parentId])).toEqual([
      ['reddit:post:abc1', null], ['reddit:comment:c1', null], ['reddit:comment:c2', 'c1']]);
  });

  it('returns [] for empty, private or invalid pages', () => {
    expect(reddit.readEmbedded(page('<p>hi</p>'), R)).toEqual([]);
    expect(reddit.readEmbedded(page(post('a')), `${R}message/inbox`)).toEqual([]);
    expect(reddit.readEmbedded(page(post('a')), 'nope')).toEqual([]);
  });
});

describe('reddit.detect', () => {
  it.each([
    ['', 'feed'], ['new/', 'feed'], ['r/popular/', 'feed'], ['r/kites/', 'group'], ['r/kites/top/?t=week', 'group'],
    ['r/kites/comments/abc1/a_title/', 'post'], ['comments/abc1', 'post'], ['user/mira/comments/abc1/x/', 'post'], ['r/kites/comments/abc1/comment/c1/', 'post'],
    ['user/mira_okapi/', 'profile'], ['u/mira_okapi/submitted/', 'profile'], ['user/mira_okapi/comments/', 'profile'], ['user/mira/m/fun/', 'feed'],
    ['search/?q=kites', 'search'], ['r/kites/search/?q=red', 'search'],
    ['search/?q=a&type=posts', 'search'], ['search/?q=a&type=link', 'search'], ['search/?q=a&type=media', 'search'],
    ['search/?q=a&type=people', null], ['search/?q=a&type=communities', null], ['search/?q=a&type=comments', null], ['r/kites/search/?q=a&type=comments', null],
    ['search/?q=a&type=user', null], ['search/?q=a&type=sr', null], ['search/?q=a&type=comment', null],
    ['login/', null], ['settings/account', null], ['message/inbox/', null], ['chat', null], ['user/mira_okapi/saved/', null], ['r/kites/submit', null], ['search/', null],
  ])('%s -> %s', (path, type) => expect(reddit.detect(new URL(R + path))?.type ?? null).toBe(type));
});
