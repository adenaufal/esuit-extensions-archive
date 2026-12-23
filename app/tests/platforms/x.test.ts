import { describe, expect, it } from 'vitest';
import type { CapturedPayload } from '../../src/core/types';
import { x } from '../../src/platforms/x';

const HOME = 'https://x.com/home';
const gql = (op: string, variables?: object) =>
  `https://x.com/i/api/graphql/AbC123/${op}${variables ? `?variables=${encodeURIComponent(JSON.stringify(variables))}` : ''}`;
const raw = (body: unknown, op = 'UserTweets', pageUrl = 'https://x.com/tide_lab', variables?: object): CapturedPayload =>
  ({ url: gql(op, variables), body: typeof body === 'string' ? body : JSON.stringify(body), source: 'network', pageUrl });
/** A payload the extension would really capture. Use `raw` for requests that capture may refuse. */
const cap = (...args: Parameters<typeof raw>): CapturedPayload => {
  const p = raw(...args);
  expect(x.meta.capture.some((r) => r.test(p.url)), `capture must match ${p.url}`).toBe(true);
  return p;
};

const legacyUser = (id: string, screen_name: string, name: string) =>
  ({ result: { __typename: 'User', rest_id: id, legacy: { screen_name, name } } });
const coreUser = (id: string, screen_name: string, name: string) =>
  ({ result: { __typename: 'User', rest_id: id, core: { screen_name, name }, legacy: { followers_count: 3 } } });
const ada = legacyUser('11', 'tide_lab', 'Tide Lab');
const bo = coreUser('22', 'bo_example', 'Bo Example');

const tweet = (id: string, text: string, user: object = ada, legacy: object = {}, extra: object = {}) => ({
  __typename: 'Tweet', rest_id: id, core: { user_results: user }, views: { count: '900', state: 'EnabledWithCount' },
  legacy: {
    id_str: id, full_text: text, created_at: 'Tue Nov 14 22:13:20 +0000 2023', conversation_id_str: id,
    favorite_count: 10, reply_count: 2, retweet_count: 3, quote_count: 1, ...legacy,
  }, ...extra,
});
const entry = (result: unknown, extra: object = {}, entryId = 'tweet-1') => ({
  entryId, content: { entryType: 'TimelineTimelineItem', itemContent: { itemType: 'TimelineTweet', tweet_results: { result }, ...extra } },
});
const timeline = (...entries: unknown[]) => ({ data: { user: { result: { timeline: { timeline: {
  instructions: [{ type: 'TimelineClearCache' }, { type: 'TimelineAddEntries', entries }] } } } } } });
const ids = (p: CapturedPayload) => x.parse(p).map((i) => i.id);

describe('x.parse posts', () => {
  it('reads a timeline with both author shapes', () => {
    const items = x.parse(cap(timeline(entry(tweet('100', 'Low tide &amp; calm')), entry(tweet('101', 'Hello', bo)))));
    expect(items[0]).toEqual({
      id: 'x:post:100', platform: 'x', kind: 'post', url: 'https://x.com/tide_lab/status/100',
      author: { id: '11', handle: 'tide_lab', name: 'Tide Lab', url: 'https://x.com/tide_lab' },
      text: 'Low tide & calm', createdAt: '2023-11-14T22:13:20.000Z', postId: null, parentId: null, reaction: null,
      metrics: { likes: 10, comments: 2, shares: 3, views: 900 }, media: [],
    });
    expect(items[1]?.author).toEqual({ id: '22', handle: 'bo_example', name: 'Bo Example', url: 'https://x.com/bo_example' });
  });

  it('reads a later page delivered as module items, a pinned entry and a visibility wrapper', () => {
    const body = { data: { instructions: [
      { type: 'TimelinePinEntry', entry: entry(tweet('1', 'pinned')) },
      { type: 'TimelineAddToModule', moduleItems: [{ entryId: 'g-2', item: { itemContent: { tweet_results: { result: tweet('2', 'two') } } } }] },
      { type: 'TimelineAddEntries', entries: [
        entry({ __typename: 'TweetWithVisibilityResults', tweet: { ...tweet('3', 'three'), __typename: undefined } }),
        entry({ __typename: 'TweetTombstone', tombstone: { text: { text: 'Unavailable' } } }),
        entry({ __typename: 'TweetPreviewDisplay', tweet: tweet('4', 'subscribers only') }),
        { entryId: 'cursor-bottom-1', content: { cursorType: 'Bottom', value: 'abc' } },
      ] },
    ] } };
    expect(ids(cap(body))).toEqual(['x:post:1', 'x:post:2', 'x:post:3']);
  });

  it('skips promoted entries but keeps the same post when it is also organic', () => {
    expect(ids(cap(timeline(
      entry(tweet('5', 'ad'), { promotedMetadata: { advertiser_results: {} } }),
      entry(tweet('6', 'ad'), {}, 'promoted-tweet-6-abc'),
      entry(tweet('7', 'both'), { promotedMetadata: {} }), entry(tweet('7', 'both')), entry(tweet('7', 'both')),
    )))).toEqual(['x:post:7']);
  });

  it('prefers long note text and expands links', () => {
    const [item] = x.parse(cap(timeline(entry(tweet('8', 'Short… https://t.co/aaaaaaaaaa', ada, {
      entities: { media: [{ type: 'photo', url: 'https://t.co/cccccccccc', media_url_https: 'https://pbs.twimg.com/media/P1.jpg' }] },
    }, {
      note_tweet: { note_tweet_results: { result: {
        text: 'The whole long text, see https://t.co/bbbbbbbbbb https://t.co/cccccccccc',
        entity_set: { urls: [{ url: 'https://t.co/bbbbbbbbbb', expanded_url: 'https://example.org/tides?a=1&b=2' }] },
      } } },
    })))));
    expect(item?.text).toBe('The whole long text, see https://example.org/tides?a=1&b=2');
  });

  it('attributes reposts and quotes correctly', () => {
    const source = tweet('30', 'Original words', bo);
    const items = x.parse(cap(timeline(
      entry(tweet('31', 'RT @bo_example: Original wo…', ada, { retweeted_status_result: { result: source } })),
      entry(tweet('32', 'My take', ada, { is_quote_status: true }, { quoted_status_result: { result: tweet('33', 'Quoted words', bo) } })),
      entry(tweet('34', 'RT @gone: x', ada, { retweeted_status_result: {} })),
    )));
    expect(items.map((i) => [i.id, i.author.handle, i.text])).toEqual([
      ['x:post:30', 'bo_example', 'Original words'], ['x:post:32', 'tide_lab', 'My take'],
    ]);
  });

  it('picks the best media', () => {
    const video = (variants: object[], extra: object = {}) => ({ type: 'video', media_url_https: 'https://pbs.twimg.com/t.jpg',
      original_info: { width: 1920, height: 1080 }, video_info: { variants }, ...extra });
    const hls = { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/a.m3u8' };
    const mp4 = (size: string, bitrate: number) => ({ content_type: 'video/mp4', bitrate, url: `https://video.twimg.com/vid/avc1/${size}/a.mp4` });
    const [item] = x.parse(cap(timeline(entry(tweet('40', 'media', ada, { extended_entities: { media: [
      { type: 'photo', media_url_https: 'https://pbs.twimg.com/media/P1.jpg', original_info: { width: 4000, height: 3000 } },
      video([mp4('480x270', 256000), hls, mp4('1280x720', 2176000)]), video([hls]), video([]),
      video([mp4('480x270', 1)], { allow_download_status: { allow_download: false } }),
      { type: 'photo', media_url_https: 'http://pbs.twimg.com/media/insecure.jpg' },
    ] } })))));
    expect(item?.media).toEqual([
      { type: 'image', url: 'https://pbs.twimg.com/media/P1.jpg?name=orig', width: 4000, height: 3000, downloadable: true },
      { type: 'video', url: 'https://video.twimg.com/vid/avc1/1280x720/a.mp4', width: 1280, height: 720, downloadable: true },
      { type: 'video', url: 'https://video.twimg.com/a.m3u8', width: 1920, height: 1080, downloadable: false },
      { type: 'image', url: 'https://pbs.twimg.com/t.jpg', width: null, height: null, downloadable: false },
      { type: 'video', url: 'https://video.twimg.com/vid/avc1/480x270/a.mp4', width: 480, height: 270, downloadable: false },
    ]);
  });
});

describe('x.parse replies', () => {
  const PAGE = 'https://x.com/tide_lab/status/200';

  it('links replies to the root and the direct parent', () => {
    const on = (id: string, to: string) => tweet(id, `reply ${id}`, bo, { conversation_id_str: '200', in_reply_to_status_id_str: to });
    const items = x.parse(cap(timeline(entry(tweet('200', 'root')), entry(on('201', '200')), entry(on('202', '201'))), 'TweetDetail', PAGE));
    expect(items.map((i) => [i.id, i.postId, i.parentId])).toEqual([
      ['x:post:200', null, null], ['x:comment:201', '200', null], ['x:comment:202', '200', '201'],
    ]);
  });

  const modern = (id: string, to?: string) => ({
    __typename: 'Tweet', rest_id: id, core: { user_results: bo }, legacy: { lang: 'en' },
    details: { full_text: `modern ${id} https://t.co/mmmmmmmmmm`, created_at_ms: 1700000000123 },
    counts: { favorite_count: 5, reply_count: 1, retweet_count: 0 }, views: { state: 'Enabled' },
    media_entities: [{ url: 'https://t.co/mmmmmmmmmm', media_results: { result: { media_info: {
      __typename: 'ApiImage', original_img_url: 'https://pbs.twimg.com/media/M.jpg', original_img_width: 960, original_img_height: 1280 } } } }],
    ...(to ? { reply_to_results: { rest_id: to } } : {}),
  });
  const wrap = (t: unknown) => ({ entry_id: 'tweet', content: { content: { __typename: 'TimelineTweet', tweet_results: { result: t } } } });

  it('reads the newer details/counts shape and climbs to the root', () => {
    const items = x.parse(cap(timeline(...[modern('200'), modern('201', '200'), modern('202', '201')].map(wrap)), 'TweetDetail', PAGE));
    expect(items.map((i) => [i.id, i.postId, i.parentId])).toEqual([
      ['x:post:200', null, null], ['x:comment:201', '200', null], ['x:comment:202', '200', '201'],
    ]);
    expect(items[0]).toMatchObject({
      text: 'modern 200', createdAt: '2023-11-14T22:13:20.123Z', metrics: { likes: 5, comments: 1, shares: 0, views: null },
      media: [{ url: 'https://pbs.twimg.com/media/M.jpg?name=orig', width: 960, height: 1280 }],
    });
  });

  it('does not guess a root it cannot see, or loop on a cycle', () => {
    expect(x.parse(cap(timeline(wrap(modern('301', '300'))), 'TweetDetail', PAGE))[0]).toMatchObject({ postId: null, parentId: '300' });
    expect(x.parse(cap(timeline(wrap(modern('210', '200'))), 'TweetDetail', PAGE))[0]).toMatchObject({ postId: '200', parentId: null });
    expect(x.parse(cap(timeline(wrap(modern('401', '402')), wrap(modern('402', '401')))))).toHaveLength(2);
  });
});

describe('x.parse on a post page', () => {
  const PAGE = 'https://x.com/bob/status/200';
  const reply = (id: string, to: string, root: string) =>
    tweet(id, `reply ${id}`, bo, { conversation_id_str: root, in_reply_to_status_id_str: to });

  it('leaves out "Discover more", also when it grows later', () => {
    const more = { entryId: 'tweetdetailrelatedtweets-5', content: { items: [
      { entryId: 'tweetdetailrelatedtweets-5-tweet-777', item: { itemContent: { tweet_results: { result: tweet('777', 'related') } } } },
      { entryId: 'tweetdetailrelatedtweets-5-tweet-778', item: { itemContent: { tweet_results: { result: reply('778', '700', '700') } } } },
    ] } };
    expect(ids(cap(timeline(entry(tweet('200', 'root')), more), 'TweetDetail', PAGE))).toEqual(['x:post:200']);
    const grow = (key: string) => ({ data: { instructions: [{ type: 'TimelineAddToModule', [key]: 'tweetdetailrelatedtweets-5',
      moduleItems: [{ item: { itemContent: { tweet_results: { result: reply('779', '700', '700') } } } }] }] } });
    expect(ids(cap(grow('moduleEntryId'), 'TweetDetail', PAGE))).toEqual([]);
    expect(ids(cap(grow('module_entry_id'), 'TweetDetail', PAGE))).toEqual([]);
  });

  it('keeps ancestors and replies, and drops other conversations', () => {
    expect(ids(cap(timeline(
      entry(tweet('100', 'root')), entry(reply('150', '100', '100')), entry(reply('200', '150', '100')), entry(reply('201', '200', '100')),
      entry(tweet('777', 'other')), entry(reply('778', '777', '777')),
    ), 'TweetDetail', PAGE))).toEqual(['x:post:100', 'x:comment:150', 'x:comment:200', 'x:comment:201']);
  });

  it('keeps later pages of replies when the opened post is itself a reply', () => {
    expect(ids(cap(timeline(entry(reply('201', '200', '100')), entry(tweet('777', 'other'))), 'TweetDetail', PAGE))).toEqual(['x:comment:201']);
  });

  it('drops timelines loaded in the background, but keeps replies to this post', () => {
    expect(ids(cap(timeline(entry(tweet('777', 'other')), entry(reply('778', '700', '700')), entry(reply('201', '200', '200'))), 'HomeTimeline', PAGE)))
      .toEqual(['x:comment:201']);
  });

  it('keeps quoting posts on the quotes page', () => {
    expect(ids(cap(timeline(entry(tweet('300', 'quote'))), 'SearchTimeline', `${PAGE}/quotes`))).toEqual(['x:post:300']);
  });
});

describe('x.parse likes', () => {
  const users = { data: { favoriters_timeline: { timeline: { instructions: [{ entries: [ada, bo, bo, { result: { __typename: 'UserUnavailable' } }]
    .map((u) => ({ content: { itemContent: { itemType: 'TimelineUser', user_results: u } } })) }] } } } };

  it('emits a reaction per user when the post is known', () => {
    const items = x.parse(cap(users, 'Favoriters', HOME, { tweetId: '200' }));
    expect(items.map((i) => i.id)).toEqual(['x:reaction:200:like:11', 'x:reaction:200:like:22']);
    expect(items[1]).toMatchObject({ kind: 'reaction', reaction: 'like', postId: '200', author: { handle: 'bo_example' } });
    expect(ids(cap(users, 'Retweeters', 'https://x.com/tide_lab/status/201/retweets'))).toEqual(['x:reaction:201:repost:11', 'x:reaction:201:repost:22']);
  });

  it('emits nothing when the post is unknown or the list is not a likes list', () => {
    expect(ids(cap(users, 'Favoriters', HOME))).toEqual([]);
    expect(ids(cap(users, 'Followers', 'https://x.com/tide_lab/status/200'))).toEqual([]);
  });
});

describe('x privacy', () => {
  const body = timeline(entry(tweet('100', 'shared in a message')));
  it.each(['DmAllSearchSlice', 'GetInitialXChatPageQuery', 'GetInboxPageRequestQuery', 'GetConversationPageQuery', 'useSendMessageMutation'])(
    'ignores %s', (op) => expect(ids(raw(body, op, HOME))).toEqual([]));
  it('ignores everything on message pages and in message nodes', () => {
    expect(ids(cap(body, 'UserTweets', 'https://x.com/messages/1-2'))).toEqual([]);
    expect(ids(cap(body, 'UserTweets', 'https://x.com/i/chat/1-2'))).toEqual([]);
    expect(ids(cap({ data: { __typename: 'XChatMessage', t: tweet('1', 'x') } }))).toEqual([]);
  });
});

describe('x embedded data', () => {
  it('reads JSON scripts and the initial state only when they carry posts', () => {
    const state = JSON.stringify({ settings: 'a "}" b', p: timeline(entry(tweet('100', 'embedded {'))) });
    const doc = new DOMParser().parseFromString(
      `<script type="application/json">${JSON.stringify({ data: { tweetResult: { result: tweet('101', 'one') } } })}</script>
       <script type="application/json">{"session":"secret"}</script>
       <script>window.__INITIAL_STATE__=${state};window.__META_DATA__={"a":1};</script>
       <script>window.__INITIAL_STATE__ = {"session":{}</script>`, 'text/html');
    const payloads = x.readEmbedded(doc, HOME);
    expect(payloads).toHaveLength(2);
    expect(payloads.flatMap(x.parse).map((i) => i.id)).toEqual(['x:post:101', 'x:post:100']);
  });
});

describe('x hostile input', () => {
  it('keeps valid posts next to a deeply nested wrapper', () => {
    const depth = 20_000;
    const nested = '{"__typename":"TweetWithVisibilityResults","tweet":'.repeat(depth) + '{}' + '}'.repeat(depth);
    expect(ids(cap(`{"a":${JSON.stringify(tweet('1', 'fine'))},"b":${nested},"c":${JSON.stringify(tweet('2', 'fine'))}}`)))
      .toEqual(['x:post:1', 'x:post:2']);
  });

  it.each(['', 'null', '<html>', '{"data":{"tweet_results":', '{"errors":[{"message":"no"}]}',
    JSON.stringify({ rest_id: 5, legacy: { full_text: 'x' } }), JSON.stringify({ rest_id: '5', legacy: { full_text: null } })])(
    'returns nothing for %s', (body) => expect(x.parse(cap(body))).toEqual([]));

  it('survives wrong types', () => {
    const [item] = x.parse({ url: 'nope', pageUrl: 'nope', source: 'network', body: JSON.stringify({
      rest_id: '5', core: 3, views: [], legacy: { full_text: 'x', created_at: 'never', favorite_count: -1, extended_entities: { media: [null, 4, { type: 'video' }] }, entities: { urls: {} } },
    }) });
    expect(item).toMatchObject({ url: 'https://x.com/i/status/5', createdAt: null, media: [], metrics: { likes: null, views: null } });
    expect(x.parse(cap('['.repeat(50000)))).toEqual([]);
    expect(x.parse(null as never)).toEqual([]);
  });
});

describe('x.detect', () => {
  const at = (path: string) => { const s = x.detect(new URL(path, 'https://x.com')); return s && `${s.type}:${s.kinds.join()}`; };
  it.each([
    ['/tide_lab', 'profile:post,comment'], ['/tide_lab/with_replies', 'profile:post,comment'], ['/tide_lab/media', 'profile:post,comment'],
    ['/tide_lab/status/200', 'post:post,comment'], ['/tide_lab/status/200/photo/1', 'post:post,comment'], ['/i/web/status/200', 'post:post,comment'],
    ['/tide_lab/status/200/likes', 'post:reaction'], ['/tide_lab/status/200/retweets', 'post:reaction'], ['/home', 'feed:post,comment'],
    ['/i/communities/55', 'group:post,comment'], ['/i/lists/55', 'feed:post,comment'], ['/search?q=tide&f=live', 'search:post,comment'],
    ['/hashtag/tide', 'search:post,comment'], ['https://twitter.com/tide_lab', 'profile:post,comment'],
    ['/', null], ['/messages', null], ['/messages/1-2', null], ['/i/chat', null], ['/settings/account', null], ['/login', null],
    ['/i/flow/login', null], ['/notifications', null], ['/compose/post', null], ['/search', null], ['/search?q=tide&f=user', null],
    ['/tide_lab/followers', null], ['/i/communities/55/members', null], ['/%', null],
  ])('%s -> %s', (path, want) => expect(at(path)).toBe(want));
});
