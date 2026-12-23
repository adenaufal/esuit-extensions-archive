import { describe, expect, it } from 'vitest';
import type { CapturedPayload } from '../../src/core/types';
import { approxCount, extractAssigned, youtube } from '../../src/platforms/youtube';

const V1 = 'aaaaaaaaaa1', V2 = 'aaaaaaaaaa2', V3 = 'aaaaaaaaaa3', V4 = 'aaaaaaaaaa4';
const HOME = 'https://www.youtube.com/';
const WATCH = `${HOME}watch?v=${V1}`;
const payload = (data: unknown, pageUrl = HOME, endpoint = 'browse'): CapturedPayload => {
  const url = `${HOME}youtubei/v1/${endpoint}?prettyPrint=false`;
  // A fixture the extension would never capture proves nothing.
  expect(youtube.meta.capture.some((re) => re.test(url)), `${url} is not captured`).toBe(true);
  return { url, pageUrl, source: 'network', body: typeof data === 'string' ? data : JSON.stringify(data) };
};
const chan = (name: string, handle: string, id = 'UCfictional') => ({
  runs: [{ text: name, navigationEndpoint: { browseEndpoint: { browseId: id, canonicalBaseUrl: `/@${handle}` } } }],
});
const video = (videoId: string, extra: object = {}) => ({
  videoRenderer: {
    videoId, title: { runs: [{ text: 'Baking ' }, { text: 'bread' }] }, ownerText: chan('Mira Okapi', 'miraokapi'),
    viewCountText: { simpleText: '1,234,567 views' }, publishedTimeText: { simpleText: '2 days ago' },
    thumbnail: { thumbnails: [{ url: 'https://i.example/s.jpg', width: 168, height: 94 }, { url: 'https://i.example/l.jpg', width: 720, height: 404 }] },
    ...extra,
  },
});
const lockup = (contentId: string, metadataRows: unknown[], contentType = 'LOCKUP_CONTENT_TYPE_VIDEO') => ({
  lockupViewModel: {
    contentId, contentType,
    contentImage: { thumbnailViewModel: { image: { sources: [{ url: 'https://i.example/k.jpg', width: 360, height: 202 }] } } },
    metadata: { lockupMetadataViewModel: { title: { content: 'Kite day' }, metadata: { contentMetadataViewModel: { metadataRows } } } },
  },
});
const part = (content: string, browse?: object) => ({
  text: { content, ...(browse && { commandRuns: [{ onTap: { innertubeCommand: { browseEndpoint: browse } } }] }) },
});
const entity = (commentId: string, extra: object = {}) => ({
  payload: { commentEntityPayload: {
    properties: { commentId, content: { content: `text of ${commentId}` }, publishedTime: '2 days ago' },
    author: { channelId: 'UCteo', displayName: '@teo.fig' },
    toolbar: { likeCountNotliked: '1.2K', replyCount: '3' }, ...extra,
  } },
});

describe('approxCount', () => {
  it.each([
    ['1.2K views', 1200], ['1,234 views', 1234], ['1.234 Aufrufe', 1234], ['1,2 Mio. Aufrufe', 1_200_000], ['79', 79],
    ['123 rb x ditonton', 123_000], ['1,2 M x ditonton', 1_200_000_000], ['3.4B views', 3_400_000_000], ['No views', 0],
    ['12万 回視聴', 120_000], ['1.234K views', 1234], ['7 zork views', null], ['1,2 B görüntüleme', null],
    ['2 days ago', null], ['1,234 watching', null], [' ', null], [undefined, null], ['1,2 mil M', null],
    ['1.234 tys. wyświetleń', null], ['1,234 lakh', null], ['1,234 lakh views', null], ['5000 kites', null],
    ['1.234 Zuschauer', null], ['1,2 mil espectadores', null], ['12 rb menonton', null], ['1234 人が視聴中', null],
    ['1.234 wyświetleń', 1234], ['1,2 mil visualizaciones', 1200], ['1,2 M de vues', 1_200_000], ['1.2万回視聴', 12_000], ['12 Aufrufe', 12],
  ])('%s -> %s', (text, want) => expect(approxCount(text)).toBe(want));
});

describe('youtube.parse', () => {
  it('reads videoRenderer inside richItemRenderer', () => {
    const items = youtube.parse(payload({ contents: [{ richItemRenderer: { content: video(V1) } }] }));
    expect(items).toEqual([{
      id: `youtube:post:${V1}`, platform: 'youtube', kind: 'post', url: WATCH, text: 'Baking bread',
      author: { id: 'UCfictional', handle: 'miraokapi', name: 'Mira Okapi', url: 'https://www.youtube.com/@miraokapi' },
      createdAt: null, postId: null, parentId: null, reaction: null,
      metrics: { likes: null, comments: null, shares: null, views: 1234567 },
      media: [{ type: 'image', url: 'https://i.example/l.jpg', width: 720, height: 404, downloadable: true }],
    }]);
  });

  it('reads lockups, skips playlists, and ignores numbers in description lines', () => {
    const items = youtube.parse(payload({ onResponseReceivedActions: [{ appendContinuationItemsAction: { continuationItems: [
      lockup(V1, [{ metadataParts: [part('Mira Okapi', { browseId: 'UCm', canonicalBaseUrl: '/@miraokapi' })] }, { metadataParts: [part('79K views'), part('2y ago')] }]),
      lockup(V2, [{ metadataParts: [part('Mira and Teo')] }, { metadataParts: [part('2y ago'), part('79K')] }, { metadataParts: [part('5000 kites')] }]),
      lockup(V3, [{ metadataParts: [part('A list')] }], 'LOCKUP_CONTENT_TYPE_PLAYLIST'),
    ] } }] }));
    expect(items.map((i) => [i.author.name, i.author.handle, i.metrics.views])).toEqual([
      ['Mira Okapi', 'miraokapi', 79000], ['Mira and Teo', null, 79000],
    ]);
  });

  it('leaves views empty for live lockups in any language', () => {
    const live = (overlay: object, ...rows: unknown[]) => {
      const l = lockup(V1, rows);
      Object.assign(l.lockupViewModel.contentImage.thumbnailViewModel, { overlays: [overlay] });
      return l;
    };
    const badge = { thumbnailOverlayBadgeViewModel: { thumbnailBadges: [{ thumbnailBadgeViewModel: { text: 'EN DIRECT', badgeStyle: 'THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE' } }] } };
    const byline = { metadataParts: [part('Mira Okapi', { browseId: 'UCm', canonicalBaseUrl: '/@miraokapi' })] };
    for (const text of ['1.234 Zuschauer', '1,2 mil espectadores', '12 rb menonton', '1,234 views']) {
      const [item] = youtube.parse(payload(live(badge, byline, { metadataParts: [part(text), part('x')] })));
      expect([item?.author.name, item?.metrics.views]).toEqual(['Mira Okapi', null]);
    }
  });

  it('does not take a count in an unknown language for the channel name', () => {
    const rows = (text: string) => [{ metadataParts: [part(text)] }, { metadataParts: [part('a'), part('b')] }];
    for (const text of ['1.234 Zuschauer', '1,2 mil espectadores', '12 rb menonton', '1.234 zork']) {
      expect(youtube.parse(payload(lockup(V1, rows(text))))[0]).toMatchObject({ author: { name: null }, metrics: { views: null } });
    }
    expect(youtube.parse(payload(lockup(V1, rows('7 Kites Club'))))[0]?.author.name).toBe('7 Kites Club');
  });

  it('reads shorts lockups and names the owner only on upload tabs', () => {
    const data = { onResponseReceivedActions: [{ shortsLockupViewModel: {
      onTap: { innertubeCommand: { reelWatchEndpoint: { videoId: V1 } } },
      overlayMetadata: { primaryText: { content: 'Tiny kite' }, secondaryText: { content: '1.2M views' } },
      thumbnail: { sources: [{ url: 'http://i.example/insecure.jpg', width: 9 }, { url: 'https://i.example/p.jpg', width: 405, height: 720 }] },
    } }] };
    const [onTab] = youtube.parse(payload(data, `${HOME}@miraokapi/shorts`));
    expect(onTab).toMatchObject({ url: `${HOME}shorts/${V1}`, author: { handle: 'miraokapi' }, metrics: { views: 1_200_000 } });
    expect(onTab?.media.map((m) => m.url)).toEqual(['https://i.example/p.jpg']);
    expect(youtube.parse(payload(data, `${HOME}@miraokapi`))[0]?.author.handle).toBeNull();
    // A whole new page can arrive while the address bar still shows the previous channel.
    expect(youtube.parse(payload({ contents: data }, `${HOME}@miraokapi/shorts`))[0]?.author.handle).toBeNull();
  });

  it('drops ads', () => {
    expect(youtube.parse(payload([
      { adSlotRenderer: { content: video(V1) } },
      { promotedVideoRenderer: { videoId: V2, title: { simpleText: 'Buy' } } },
      video(V3, { badges: [{ metadataBadgeRenderer: { style: 'BADGE_STYLE_TYPE_AD' } }] }),
      lockup(V4, [{ metadataParts: [part('Sponsored'), part('Brand')] }]),
    ]))).toEqual([]);
  });

  it('reads the opened video without its suggestions', () => {
    const items = youtube.parse(payload({
      currentVideoEndpoint: { watchEndpoint: { videoId: V1 } },
      contents: { twoColumnWatchNextResults: {
        results: [
          { videoPrimaryInfoRenderer: {
            title: { runs: [{ text: 'Baking bread' }] }, dateText: { simpleText: 'Dec 1, 2026' },
            viewCount: { videoViewCountRenderer: { viewCount: { simpleText: '4,321 views' } } },
            videoActions: { x: { likeButtonViewModel: { likeButtonViewModel: { toggle: { defaultButtonViewModel: { buttonViewModel: {
              title: '1.2K', accessibilityText: 'like this video along with 1,234 other people' } } } } } } },
          } },
          { videoSecondaryInfoRenderer: { owner: { videoOwnerRenderer: { title: chan('Mira Okapi', 'miraokapi') } }, attributedDescription: { content: 'Flour, water.' } } },
          { commentsEntryPointHeaderRenderer: { commentCount: { simpleText: '56' } } },
        ],
        secondaryResults: { results: [video(V2)] },
      } },
    }, WATCH));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      text: 'Baking bread\n\nFlour, water.', author: { name: 'Mira Okapi' }, createdAt: '2026-12-01T00:00:00.000Z',
      metrics: { views: 4321, likes: 1234, comments: 56, shares: null },
    });
  });

  it('reads comment entities and replies, taking the video id from the comment link', () => {
    const items = youtube.parse(payload({
      threads: [{ url: `/watch?v=${V2}&lc=Ugabc` }],
      frameworkUpdates: { entityBatchUpdate: { mutations: [entity('Ugabc'), entity('Ugabc.r1', { toolbar: { likeCountNotliked: ' ', replyCount: '' } })] } },
    }, WATCH));
    expect(items[0]).toMatchObject({
      id: 'youtube:comment:Ugabc', kind: 'comment', postId: V2, parentId: null, createdAt: null, text: 'text of Ugabc',
      url: `${HOME}watch?v=${V2}&lc=Ugabc`, author: { id: 'UCteo', handle: 'teo.fig' }, metrics: { likes: 1200, comments: 3 },
    });
    expect(items[1]).toMatchObject({ postId: V2, parentId: 'Ugabc', metrics: { likes: null, comments: null } });
  });

  it('attributes a comment without its own link to the page, not to a linked video', () => {
    const [item] = youtube.parse(payload([{ url: `/watch?v=${V2}&lc=UgOther` }, entity('UgMine')], WATCH));
    expect(item).toMatchObject({ id: 'youtube:comment:UgMine', postId: V1, url: `${WATCH}&lc=UgMine` });
  });

  it('uses linked videos off a post page only when they agree', () => {
    const links = (...ids: string[]) => ids.map((v, i) => ({ url: `/watch?v=${v}&lc=Ug${i}` }));
    expect(youtube.parse(payload([links(V2, V2), entity('UgMine')]))[0]?.postId).toBe(V2);
    expect(youtube.parse(payload([links(V2, V3), entity('UgMine')]))[0]?.postId).toBeNull();
  });

  it('keeps other items when one link is malformed', () => {
    const items = youtube.parse(payload([video(V1), { url: 'https://[bad?lc=1' }, video(V2)]));
    expect(items.map((i) => i.id)).toEqual([`youtube:post:${V1}`, `youtube:post:${V2}`]);
  });

  describe('player and reel responses', () => {
    const details = (videoId: string, title = `Short ${videoId}`) => ({ videoDetails: { videoId, title, channelId: 'UCm', author: 'Mira Okapi', viewCount: '4321' } });
    const SHORT = `${HOME}shorts/${V1}`;

    it.each(['player', 'reel/reel_item_watch', 'reel/reel_watch_sequence'])('keeps only the opened video from %s', (endpoint) => {
      const data = { entries: [details(V2), { playerResponse: details(V1) }, details(V3)] };
      for (const page of [SHORT, WATCH]) {
        const items = youtube.parse(payload(data, page, endpoint));
        expect(items.map((i) => i.id)).toEqual([`youtube:post:${V1}`]);
        expect(items[0]).toMatchObject({ text: `Short ${V1}`, author: { id: 'UCm' }, metrics: { views: 4321 } });
      }
      expect(youtube.parse(payload(data, HOME, endpoint))).toEqual([]);
    });

    it('drops cards and comments of prefetched Shorts', () => {
      expect(youtube.parse(payload([video(V2), entity('UgOther'), details(V2)], SHORT, 'reel/reel_item_watch'))).toEqual([]);
    });

    it('drops other videos described in any other response', () => {
      expect(youtube.parse(payload(details(V2), SHORT, 'next'))).toEqual([]);
    });

    it('never reads streamingData', () => {
      const data = { streamingData: { ...details(V1, 'from stream'), url: `/watch?v=${V2}&lc=Ugabc` }, ...details(V1, 'T') };
      expect(youtube.parse(payload(data, SHORT, 'player')).map((i) => i.text)).toEqual(['T']);
      expect(youtube.parse(payload([data, entity('Ugabc')], WATCH, 'next')).map((i) => [i.kind, i.text, i.postId])).toEqual([
        ['post', 'T', null], ['comment', 'text of Ugabc', V1]]);
    });
  });

  it('reads commentRenderer and merges it with the entity for the same comment', () => {
    const items = youtube.parse(payload([
      { commentRenderer: {
        commentId: 'Ugabc', authorText: { simpleText: '@teo.fig' }, authorEndpoint: { browseEndpoint: { browseId: 'UCteo', canonicalBaseUrl: '/@teo.fig' } },
        contentText: { runs: [{ text: 'text of ' }, { text: 'Ugabc' }] }, voteCount: { simpleText: '7' }, replyCount: 2,
      } },
      entity('Ugabc', { toolbar: {} }),
    ], WATCH));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ postId: V1, metrics: { likes: 7, comments: 2 }, text: 'text of Ugabc' });
  });

  it('keeps a reshared channel post under the resharer', () => {
    const original = { backstagePostRenderer: { postId: 'Ugkxorig', authorText: { simpleText: 'Someone Else' }, contentText: { simpleText: 'original' } } };
    const items = youtube.parse(payload({ sharedPostRenderer: {
      postId: 'Ugkxshare', displayName: { simpleText: 'Mira Okapi' }, content: { simpleText: 'look' }, originalPost: original } }));
    expect(items.map((i) => [i.id, i.author.name, i.text])).toEqual([['youtube:post:Ugkxshare', 'Mira Okapi', 'look']]);
  });

  it('merges duplicate videos', () => {
    expect(youtube.parse(payload([video(V1), video(V1), video(V2)])).map((i) => i.id)).toEqual([`youtube:post:${V1}`, `youtube:post:${V2}`]);
  });

  it.each([
    '', '{', 'null', '[]', '<html>', '{"videoRenderer":null}', '{"videoRenderer":{"videoId":{},"title":[]}}',
    '{"lockupViewModel":{"contentId":"aaaaaaaaaa1","contentType":5}}', '{"url":"https://[bad?lc=1"}',
    '{"commentEntityPayload":{"properties":[]}}', '{"videoPrimaryInfoRenderer":{}}', JSON.stringify(video(V1)).slice(0, -20),
    '{"videoRenderer":{"videoId":"../../../ab","title":"x"}}',
  ])('returns [] for %s', (body) => expect(youtube.parse(payload(body, 'not a url'))).toEqual([]));

  it('survives extreme nesting', () => {
    expect(() => youtube.parse(payload('['.repeat(50_000) + ']'.repeat(50_000)))).not.toThrow();
  });
});

describe('youtube.readEmbedded', () => {
  const page = (...scripts: string[]) => {
    const doc = document.implementation.createHTMLDocument('');
    for (const code of scripts) { const s = doc.createElement('script'); s.textContent = code; doc.body.append(s); }
    return doc;
  };

  it('matches braces outside strings', () => {
    expect(extractAssigned('var ytInitialData = {"a":"}\\"{","b":{}};foo={}', 'ytInitialData')).toBe('{"a":"}\\"{","b":{}}');
    expect(extractAssigned('window["ytInitialData"] = {"a":1};', 'ytInitialData')).toBe('{"a":1}');
    expect(extractAssigned('var ytInitialData = {"a":{', 'ytInitialData')).toBeNull();
  });

  it('round-trips first-load data', () => {
    const found = youtube.readEmbedded(page(`var ytInitialData = ${JSON.stringify({ contents: [video(V1)] })};`), HOME);
    expect(found).toHaveLength(1);
    expect(found.flatMap((p) => youtube.parse(p))).toHaveLength(1);
  });

  it('never copies stream addresses from the player response', () => {
    const player = {
      videoDetails: { videoId: V1, title: 'Baking bread', shortDescription: 'Flour.', channelId: 'UCm', author: 'Mira Okapi', viewCount: '4321' },
      microformat: { playerMicroformatRenderer: { publishDate: '2026-12-01T08:00:00-08:00', likeCount: '99', ownerProfileUrl: 'http://www.youtube.com/@miraokapi' } },
      streamingData: { adaptiveFormats: [{ url: 'https://stream.example/secret' }] },
    };
    const doc = page(`var ytInitialPlayerResponse = ${JSON.stringify(player)};var x;`);
    const found = youtube.readEmbedded(doc, WATCH);
    expect(found).toHaveLength(1);
    expect(found[0]?.body).not.toContain('stream');
    const [item] = youtube.parse(found[0]!);
    expect(item).toMatchObject({ createdAt: '2026-12-01T16:00:00.000Z', author: { handle: 'miraokapi', id: 'UCm' }, metrics: { views: 4321, likes: 99 } });
    expect(youtube.readEmbedded(doc, `${HOME}watch?v=${V2}`)).toEqual([]);
  });

  it('ignores data left over from a previous page', () => {
    const channelData = { contents: [video(V1)], metadata: { channelMetadataRenderer: { externalId: 'UCm', vanityChannelUrl: 'http://www.youtube.com/@miraokapi' } } };
    const doc = page(`var ytInitialData = ${JSON.stringify(channelData)};`);
    expect(youtube.readEmbedded(doc, `${HOME}@MiraOkapi/videos`)).toHaveLength(1);
    for (const path of ['', '@other', `watch?v=${V1}`, 'results?search_query=x']) expect(youtube.readEmbedded(doc, HOME + path)).toEqual([]);
  });

  it('returns [] when data is missing or cut off', () => {
    expect(youtube.readEmbedded(page('var ytInitialData = {"a":'), HOME)).toEqual([]);
    expect(youtube.readEmbedded(page(), 'nope')).toEqual([]);
  });
});

describe('youtube.detect', () => {
  it.each([
    ['', 'feed'], ['feed/subscriptions', 'feed'], ['@miraokapi', 'profile'], ['@miraokapi/videos', 'profile'], ['channel/UCx', 'profile'],
    ['@miraokapi/shorts', 'profile'], ['@miraokapi/streams', 'profile'], ['@miraokapi/featured/', 'profile'], ['@miraokapi/posts', 'profile'], ['c/mira/community', 'profile'],
    ['@miraokapi/playlists', null], ['@miraokapi/about', null], ['channel/UCx/playlists', null], ['user/mira/about', null], ['@miraokapi/search?query=a', null],
    [`watch?v=${V1}`, 'post'], [`shorts/${V1}`, 'post'], ['post/Ugkxabc', 'post'], ['results?search_query=kites', 'search'],
    ['hashtag/kites', 'search'], ['playlist?list=PLx', 'feed'],
    ['account', null], ['feed/history', null], ['watch', null], ['results', null], ['shorts', null], ['feed/notifications', null], ['@%E0%A4%A', 'profile'],
  ])('%s -> %s', (path, type) => expect(youtube.detect(new URL(HOME + path))?.type ?? null).toBe(type));
});
