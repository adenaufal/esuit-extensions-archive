import { describe, expect, it } from 'vitest';
import type { CapturedPayload } from '../../src/core/types';
import { tiktok } from '../../src/platforms/tiktok';

const PROFILE = 'https://www.tiktok.com/@mira.pots';
const VIDEO_PAGE = `${PROFILE}/video/7300000000000000001?lang=en`;
const raw = (body: unknown, url = 'https://www.tiktok.com/api/post/item_list/?aid=1988', pageUrl = PROFILE): CapturedPayload =>
  ({ url, body: typeof body === 'string' ? body : JSON.stringify(body), source: 'network', pageUrl });
/** A payload the extension would really capture. Use `raw` for deliberately bad URLs. */
const cap = (...args: Parameters<typeof raw>): CapturedPayload => {
  const p = raw(...args);
  expect(tiktok.meta.capture.some((r) => r.test(p.url)), `capture must match ${p.url}`).toBe(true);
  return p;
};

const stream = (host: string, w: number, h: number, bitrate: number, path = 'v.mp4') =>
  ({ Bitrate: bitrate, PlayAddr: { UrlList: [`https://${host}/${path}`], Width: w, Height: h } });

const post = (id: string, extra: object = {}) => ({
  id, desc: 'Glazing day #pottery', createTime: 1700000000,
  author: { id: '6900000000000000001', uniqueId: 'mira.pots', nickname: 'Mira Pots', secUid: 'MS4x' },
  stats: { diggCount: 1200, commentCount: 34, shareCount: 5, playCount: 90000 },
  statsV2: { diggCount: '1234', commentCount: '34', shareCount: '5', playCount: '90123' },
  music: { id: '71', title: 'original sound', authorName: 'Mira', playUrl: 'https://sf16.tiktokcdn.com/a.mp3' },
  video: {
    id, width: 576, height: 1024, playAddr: 'https://v16-webapp-prime.tiktok.com/low.mp4?tk=tt_chain_token',
    cover: 'https://p16.tiktokcdn.com/c.jpg',
    bitrateInfo: [
      stream('v16-webapp-prime.tiktok.com', 576, 1024, 500000, 'mid.mp4'),
      stream('v16-webapp-prime.tiktok.com', 1080, 1920, 900000, 'best.mp4'),
      stream('v16-webapp-prime.tiktok.com', 2160, 3840, 950000, 'media-video-hvc1/x.mp4'),
    ],
  },
  ...extra,
});

const comment = (cid: string, extra: object = {}) => ({
  cid, text: 'What clay is this?', aweme_id: '7300000000000000001', create_time: 1700000100,
  digg_count: 7, reply_comment_total: 1, reply_id: '0', reply_to_reply_id: '0', reply_comment: null,
  user: { uid: '6900000000000000002', unique_id: 'ovenlight', nickname: 'Oven Light' }, ...extra,
});

describe('tiktok.parse posts', () => {
  it('reads an item list', () => {
    const [item, ...rest] = tiktok.parse(cap({ itemList: [post('7300000000000000001')], hasMore: true, cursor: '1' }));
    expect(rest).toEqual([]);
    expect(item).toEqual({
      id: 'tiktok:post:7300000000000000001', platform: 'tiktok', kind: 'post',
      url: `${PROFILE}/video/7300000000000000001`,
      author: { id: '6900000000000000001', handle: 'mira.pots', name: 'Mira Pots', url: PROFILE },
      text: 'Glazing day #pottery', createdAt: '2023-11-14T22:13:20.000Z',
      postId: null, parentId: null, reaction: null,
      metrics: { likes: 1234, comments: 34, shares: 5, views: 90123 },
      media: [{
        type: 'video', url: 'https://v16-webapp-prime.tiktok.com/best.mp4', width: 1080, height: 1920, downloadable: false,
      }],
    });
  });

  it('reads search results, skips sponsored ones and drops duplicates', () => {
    const items = tiktok.parse(cap({ data: [
      { type: 1, item: post('1') }, { type: 1, item: post('1') }, { type: 1, item: post('2', { isAd: true }) },
      { type: 1, isAd: true, item: post('3') }, { type: 4, user_list: [{ user_info: { uid: '9', unique_id: 'z' } }] },
      { type: 1, item: post('4', { isAd: false, adAuthorization: true }) },
    ] }, 'https://www.tiktok.com/api/search/general/full/?keyword=pots'));
    expect(items.map((i) => i.id)).toEqual(['tiktok:post:1', 'tiktok:post:4']);
  });

  it('reads photo posts', () => {
    const imagePost = { images: [
      { imageURL: { urlList: ['http://p16.tiktokcdn.com/no.jpg', 'https://p16.tiktokcdn.com/1.jpg'] }, imageWidth: 1080, imageHeight: 1440 },
      { imageURL: { urlList: ['javascript:alert(1)'] } },
    ] };
    const [item] = tiktok.parse(cap({ itemList: [post('5', { imagePost })] }));
    expect(item?.url).toBe(`${PROFILE}/photo/5`);
    expect(item?.media).toEqual([
      { type: 'image', url: 'https://p16.tiktokcdn.com/1.jpg', width: 1080, height: 1440, downloadable: true },
    ]);
  });

  it('keeps only the opened post on a post page', () => {
    const body = { itemList: [post('7300000000000000001'), post('2')] };
    expect(tiktok.parse(cap(body, undefined, VIDEO_PAGE)).map((i) => i.id)).toEqual(['tiktok:post:7300000000000000001']);
    expect(tiktok.parse(cap(body, undefined, `${PROFILE}/photo/2`)).map((i) => i.id)).toEqual(['tiktok:post:2']);
  });

  it('marks unbound video downloadable and falls back to the cover', () => {
    const items = tiktok.parse(cap({ itemList: [
      post('6', { video: { playAddr: '//v77.tiktokcdn.com/a.mp4', width: 0, height: 0 } }),
      post('7', { video: { cover: 'https://p16.tiktokcdn.com/c.jpg' }, stats: undefined, statsV2: undefined }),
    ] }));
    expect(items[0]?.media).toEqual([{ type: 'video', url: 'https://v77.tiktokcdn.com/a.mp4', width: null, height: null, downloadable: true }]);
    expect(items[1]?.media).toEqual([{ type: 'image', url: 'https://p16.tiktokcdn.com/c.jpg', width: null, height: null, downloadable: false }]);
    expect(items[1]?.metrics).toEqual({ likes: null, comments: null, shares: null, views: null });
  });
});

describe('tiktok.parse comments', () => {
  const LIST = 'https://www.tiktok.com/api/comment/list/?aweme_id=7300000000000000001&cursor=0';

  it('reads comments with inline replies', () => {
    const reply = comment('102', { reply_id: '101', reply_to_reply_id: '0', text: 'Stoneware!', reply_comment_total: undefined });
    const nested = comment('103', { reply_id: '101', reply_to_reply_id: '102' });
    const items = tiktok.parse(cap({ comments: [comment('101', { reply_comment: [reply, nested] })], total: 3 }, LIST, VIDEO_PAGE));
    expect(items.map((i) => [i.id, i.parentId])).toEqual([
      ['tiktok:comment:101', null], ['tiktok:comment:102', '101'], ['tiktok:comment:103', '102'],
    ]);
    expect(items[0]).toMatchObject({
      kind: 'comment', postId: '7300000000000000001', url: `${PROFILE}/video/7300000000000000001`,
      author: { id: '6900000000000000002', handle: 'ovenlight', name: 'Oven Light' },
      metrics: { likes: 7, comments: 1, shares: null, views: null }, createdAt: '2023-11-14T22:15:00.000Z',
    });
    expect(items[1]?.metrics.comments).toBeNull();
  });

  it('takes missing ids of a reply page from the request', () => {
    const url = 'https://www.tiktok.com/api/comment/list/reply/?item_id=7300000000000000009&comment_id=101&cursor=3';
    const [item] = tiktok.parse(cap({ comments: [comment('110', { aweme_id: undefined, reply_id: undefined, reply_to_reply_id: undefined })] }, url, VIDEO_PAGE));
    expect(item).toMatchObject({ postId: '7300000000000000009', parentId: '101', url: null });
  });

  it('skips hidden comments and reads attached images', () => {
    const items = tiktok.parse(cap({ comments: [
      comment('120', { no_show: true }),
      comment('121', { image_list: [{ origin_url: { url_list: ['https://p16.tiktokcdn.com/i.jpg'] } }] }),
    ] }, LIST, VIDEO_PAGE));
    expect(items).toHaveLength(1);
    expect(items[0]?.media[0]?.url).toBe('https://p16.tiktokcdn.com/i.jpg');
  });
});

describe('tiktok embedded data', () => {
  it('reads rehydration and older state', () => {
    const universal = { __DEFAULT_SCOPE__: {
      'webapp.app-context': { user: { uid: '5', uniqueId: 'viewer' }, isAd: true },
      'webapp.video-detail': { itemInfo: { itemStruct: post('7300000000000000001') } },
    } };
    const sigi = { ItemModule: { 8: { ...post('8'), author: 'mira.pots', authorId: '6900000000000000001', nickname: 'Mira Pots' } } };
    const doc = new DOMParser().parseFromString(
      `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify(universal)}</script>
       <script id="SIGI_STATE" type="application/json">${JSON.stringify(sigi)}</script><script type="application/json">{"id":"1"}</script>`, 'text/html');
    const payloads = tiktok.readEmbedded(doc, VIDEO_PAGE);
    expect(payloads.map((p) => p.source)).toEqual(['embedded', 'embedded']);
    // The older state is read as on a profile page: a post page yields only its own post.
    const items = payloads.flatMap((p, i) => tiktok.parse(i === 1 ? { ...p, pageUrl: PROFILE } : p));
    expect(items.map((i) => i.id)).toEqual(['tiktok:post:7300000000000000001', 'tiktok:post:8']);
    expect(items[1]?.author).toEqual({ id: '6900000000000000001', handle: 'mira.pots', name: 'Mira Pots', url: PROFILE });
  });
});

describe('tiktok hostile input', () => {
  it('skips only the item with an unusable handle', () => {
    const bad = post('2', { author: { id: '9', uniqueId: '\ud800' } });
    expect(tiktok.parse(cap({ itemList: [post('1'), bad, post('3')] })).map((i) => i.id)).toEqual(['tiktok:post:1', 'tiktok:post:3']);
    const user = { uid: '9', unique_id: '\ud800' };
    const comments = [comment('101'), comment('102', { user, reply_comment: [comment('103')] }), comment('104')];
    expect(tiktok.parse(cap({ comments }, 'https://www.tiktok.com/api/comment/list/', VIDEO_PAGE)).map((i) => i.id))
      .toEqual(['tiktok:comment:101', 'tiktok:comment:103', 'tiktok:comment:104']);
  });

  it.each([
    '', 'null', '<html>', '{"itemList":[{"id":"1","author":', '[[[[]]]]', '{"itemList":{"id":"1","author":{},"video":{}}}',
    JSON.stringify({ comments: [{ cid: 5, text: 'x', user: {} }, { cid: '5', text: null, user: 3 }] }),
  ])('returns nothing for %s', (body) => expect(tiktok.parse(cap(body))).toEqual([]));

  it('survives wrong types and bad URLs', () => {
    const odd = post('9', { author: { id: {}, uniqueId: [] }, createTime: 'soon', video: { bitrateInfo: 'no', playAddr: 4 }, stats: [], statsV2: { diggCount: -1 } });
    const [item] = tiktok.parse(raw({ itemList: [null, 3, odd] }, 'not a url', 'also not'));
    expect(item).toMatchObject({ url: null, createdAt: null, media: [], metrics: { likes: null } });
    expect(tiktok.parse(cap('['.repeat(50000)))).toEqual([]);
    expect(tiktok.parse(null as never)).toEqual([]);
  });

  it('never reads the messages page', () =>
    expect(tiktok.parse(cap({ itemList: [post('1')] }, undefined, 'https://www.tiktok.com/messages?lang=en'))).toEqual([]));
});

describe('tiktok.detect', () => {
  const at = (path: string) => tiktok.detect(new URL(path, 'https://www.tiktok.com'))?.type ?? null;
  it.each([
    ['/@mira.pots', 'profile'], ['/@mira.pots?lang=en', 'profile'], ['/@mira.pots/video/73', 'post'], ['/@mira.pots/photo/73', 'post'],
    ['/', 'feed'], ['/foryou', 'feed'], ['/tag/pottery', 'search'], ['/search?q=clay', 'search'], ['/search/video?q=clay', 'search'],
    ['/@mira.pots/live', null], ['/search/user?q=clay', null], ['/search', null], ['/messages', null], ['/login', null],
    ['/login/phone-or-email', null], ['/setting', null], ['/tiktokstudio/upload', null], ['/tag/%', 'search'],
  ])('%s -> %s', (path, type) => expect(at(path)).toBe(type));
});
