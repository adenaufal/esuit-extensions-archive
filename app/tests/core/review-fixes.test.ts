import { describe, expect, it } from 'vitest';
import { PayloadBuffer, pageKey } from '../../src/core/run';
import { instagramMeta, PRIVATE_PATH, redditMeta, xMeta, youtubeMeta } from '../../src/platforms/meta';
import { makeItem, mergeItems } from '../../src/platforms/util';
import type { PlatformMeta } from '../../src/core/types';

const captures = (m: PlatformMeta, url: string) => m.capture.some((re) => re.test(url));

describe('pageKey', () => {
  const yt = 'https://www.youtube.com';
  it('separates playlists and search tabs', () => {
    expect(pageKey(`${yt}/playlist?list=A`)).not.toBe(pageKey(`${yt}/playlist?list=B`));
    expect(pageKey('https://x.com/search?q=tea&f=top')).not.toBe(pageKey('https://x.com/search?q=tea&f=live'));
    expect(pageKey(`${yt}/results?search_query=a&sp=1`)).not.toBe(pageKey(`${yt}/results?search_query=a&sp=2`));
  });
  it('ignores the queue and timestamp of a video', () => {
    expect(pageKey(`${yt}/watch?v=1&list=A&t=5`)).toBe(pageKey(`${yt}/watch?v=1`));
  });
});

describe('PayloadBuffer', () => {
  const p = (pageUrl: string, body: string) => ({ url: 'https://x.com/i/api/graphql/a/B', body, pageUrl, source: 'network' as const });
  it('drops data from other pages before data from the open page', () => {
    const b = new PayloadBuffer(3);
    for (const [u, t] of [['nasa', '1'], ['esa', '2'], ['nasa', '3'], ['nasa', '4']] as const) b.push(p(`https://x.com/${u}`, t));
    expect(b.readAfter(0).payloads.map((x) => x.body)).toEqual(['1', '3', '4']);
  });
  it('keeps the timeline through 100 small background responses', () => {
    const b = new PayloadBuffer();
    b.push(p('https://x.com/nasa', 'timeline'));
    for (let i = 0; i < 100; i++) b.push(p('https://x.com/nasa', '{}'));
    expect(b.readAfter(0).payloads[0]?.body).toBe('timeline');
  });
});

describe('capture rules', () => {
  it('refuses X direct-message operations but keeps timelines', () => {
    const op = (n: string) => `https://x.com/i/api/graphql/abc_DE-1/${n}?variables=%7B%7D`;
    for (const n of ['DmAllSearchSlice', 'GetInitialXChatPageQuery', 'GetInboxPageRequestQuery', 'useDMReactionMutation', 'dmFoo']) {
      expect(captures(xMeta, op(n)), n).toBe(false);
    }
    for (const n of ['UserTweets', 'TweetDetail', 'HomeTimeline', 'SearchTimeline', 'Bookmarks', 'Likes', 'Favoriters']) {
      expect(captures(xMeta, op(n)), n).toBe(true);
    }
  });
  it('covers the endpoints adapters rely on', () => {
    expect(captures(youtubeMeta, 'https://www.youtube.com/youtubei/v1/reel/reel_item_watch')).toBe(true);
    expect(captures(youtubeMeta, 'https://www.youtube.com/youtubei/v1/player?x=1')).toBe(true);
    expect(captures(instagramMeta, 'https://www.instagram.com/api/v1/locations/1/sections/')).toBe(true);
    expect(captures(redditMeta, 'https://gql.reddit.com/')).toBe(true);
  });
  it('knows message pages', () => {
    for (const p of ['/messages', '/messages/t/1', '/direct/inbox/', '/i/chat']) expect(PRIVATE_PATH.test(p), p).toBe(true);
    for (const p of ['/messagesfan', '/directors', '/nasa']) expect(PRIVATE_PATH.test(p), p).toBe(false);
  });
});

describe('mergeItems', () => {
  const at = (likes: number, createdAt: string) =>
    makeItem({ platform: 'youtube', kind: 'post', nativeId: '1', metrics: { likes }, createdAt });
  it('keeps exact values over later rounded ones, and takes real changes', () => {
    const exact = at(1234, '2026-01-02T03:04:05.000Z');
    expect(mergeItems(exact, at(1200, '2026-01-02T00:00:00.000Z'))).toEqual(exact);
    expect(mergeItems(exact, at(1250, '2026-01-02T03:04:05.000Z')).metrics.likes).toBe(1250);
  });
});
