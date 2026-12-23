import { describe, expect, it } from 'vitest';
import type { CapturedPayload } from '../../src/core/types';
import { facebook } from '../../src/platforms/facebook';

const PAGE = 'https://www.facebook.com/juniper.bakery';
const pay = (body: unknown, pageUrl = PAGE): CapturedPayload => {
  const url = 'https://www.facebook.com/api/graphql/';
  expect(facebook.meta.capture.some((re) => re.test(url)), `${url} is captured`).toBe(true);
  return { url, source: 'network', pageUrl, body: typeof body === 'string' ? body : JSON.stringify(body) };
};
const lines = (...docs: unknown[]) => docs.map((d) => JSON.stringify(d)).join('\r\n');
const actor = { __typename: 'User', id: '100', name: 'Juniper Bakery', url: 'https://www.facebook.com/juniper.bakery?__tn__=-UC' };
const img = (n: string, w: number, h: number) => ({ uri: `https://scontent.example/${n}.jpg`, width: w, height: h });

const story = (id: string, text: string, extra: object = {}, contentExtra: object = {}) => ({
  __typename: 'Story', id: btoa(`S:_I100:${id}:${id}`), post_id: id,
  comet_sections: {
    content: { story: {
      id: btoa(`S:_I100:${id}:${id}`), actors: [actor],
      comet_sections: { message: { story: { message: { text } } } }, attachments: [], ...contentExtra,
    } },
    context_layout: { story: { comet_sections: { metadata: [
      { story: { creation_time: 1700000000, url: `https://www.facebook.com/juniper.bakery/posts/${id}?__cft__[0]=x` } },
    ] } } },
    feedback: { story: { ufi: { feedback: {
      id: btoa(`feedback:${id}`), reaction_count: { count: 12 }, share_count: { count: 3 },
      comment_rendering_instance: { comments: { total_count: 0 } },
    } } } },
  }, ...extra,
});
const feed = (...edges: object[]) => ({ data: { node: { timeline_list_feed_units: { edges } } } });
const comment = (id: string, text: string, extra: object = {}) => ({
  __typename: 'Comment', id: btoa(`comment:501_${id}`), legacy_fbid: id, body: { text }, created_time: 1700000100,
  author: { __typename: 'User', id: '200', name: 'Tomas Reed', url: 'https://www.facebook.com/tomas.reed' },
  feedback: { id: btoa(`feedback:501_${id}`), reactors: { count: 2 }, replies_fields: { total_count: 1 } }, ...extra,
});

describe('facebook detect', () => {
  const type = (path: string) => facebook.detect(new URL(path, 'https://www.facebook.com'))?.type ?? null;
  it.each([
    ['/', 'feed'], ['/watch', 'feed'], ['/groups/feed/', 'feed'],
    ['/juniper.bakery', 'profile'], ['/profile.php?id=100', 'profile'], ['/people/Tomas-Reed/200/', 'profile'],
    ['/juniper.bakery/posts/pfbid0abc', 'post'], ['/permalink.php?story_fbid=5&id=1', 'post'], ['/photo/?fbid=9', 'post'],
    ['/watch/?v=9', 'post'], ['/reel/123', 'post'], ['/groups/55/posts/66/', 'post'], ['/groups/55/permalink/66/', 'post'],
    ['/groups/55', 'group'], ['/groups/55/search/?q=rye', 'search'], ['/search/posts?q=rye', 'search'], ['/hashtag/rye', 'search'],
    ['/login/', null], ['/login.php', null], ['/settings', null], ['/messages/t/1', null], ['/marketplace', null],
    ['/groups/55/members', null], ['/juniper.bakery/friends', null], ['/%E0%A4%A', null],
  ])('%s -> %s', (path, want) => expect(type(path)).toBe(want));
  it('ignores other hosts', () => expect(facebook.detect(new URL('https://example.com/a'))).toBeNull());
});

describe('facebook posts', () => {
  it('reads fields that live in sibling branches, with the best media', () => {
    const [p, ...rest] = facebook.parse(pay(feed({ node: story('501', 'Fresh rye today', {}, {
      attachments: [{ styles: { attachment: { all_subattachments: { nodes: [
        { media: { __typename: 'Photo', id: '9', image: img('small', 200, 200), viewer_image: img('big', 2000, 1500) } },
        { media: { __typename: 'Photo', id: '9', image: img('small', 200, 200) } },
        { media: { __typename: 'Video', id: '10', width: 720, height: 1280, thumbnailImage: img('t', 10, 10),
          videoDeliveryResponseFragment: { videoDeliveryResponseResult: { progressive_urls: [
            { progressive_url: 'https://video.example/sd.mp4', metadata: { quality: 'SD' } },
            { progressive_url: 'https://video.example/hd.mp4', metadata: { quality: 'HD' } }] } } } },
        { media: { __typename: 'Video', id: '11', thumbnailImage: img('only', 10, 10) } },
        { media: { __typename: 'Photo', id: '12', image: { uri: 'http://insecure.example/a.jpg' } } },
      ] } } } }],
    }) })));
    expect(rest).toEqual([]);
    expect(p).toMatchObject({
      id: 'facebook:post:501', text: 'Fresh rye today', createdAt: '2023-11-14T22:13:20.000Z',
      url: 'https://www.facebook.com/juniper.bakery/posts/501',
      author: { id: '100', name: 'Juniper Bakery', handle: 'juniper.bakery', url: 'https://www.facebook.com/juniper.bakery' },
      metrics: { likes: 12, comments: 0, shares: 3, views: null },
    });
    expect(p?.media.map((m) => [m.type, m.url, m.downloadable])).toEqual([
      ['image', 'https://scontent.example/big.jpg', true], ['video', 'https://video.example/hd.mp4', true],
      ['video', 'https://scontent.example/only.jpg', false],
    ]);
  });

  it('joins streamed edges and deferred fields across newline documents', () => {
    const late = { ...story('502', 'Second'), comet_sections: { content: story('502', 'Second').comet_sections.content } };
    const out = facebook.parse(pay(lines(
      feed({ node: story('501', 'First') }),
      { label: 'Feed$stream$edges', path: ['node', 'timeline_list_feed_units', 'edges', 1], data: { node: late, cursor: 'c' } },
      { label: 'Feed$defer$ufi', path: ['node', 'timeline_list_feed_units', 'edges', 1, 'node'], data: { ufi: { feedback: { id: btoa('feedback:502'), reaction_count: { count: 7 } } } } },
      { label: 'Feed$defer$page_info', path: ['node', 'timeline_list_feed_units'], data: { page_info: { has_next_page: true } } },
    )));
    expect(out.map((i) => [i.id, i.metrics.likes])).toEqual([['facebook:post:501', 12], ['facebook:post:502', 7]]);
  });

  it('drops ads however they are marked, including a late marker', () => {
    expect(facebook.parse(pay(feed(
      { category: 'SPONSORED', node: story('1', 'ad') }, { node: story('2', 'ad', { sponsored_data: { ad_id: '5' } }) },
      { node: story('3', 'ad', { th_dat_spo: { ad_id: '5' } }) }, { category: 'ORGANIC', node: story('4', 'ok', { sponsored_data: null }) },
    ))).map((i) => i.text)).toEqual(['ok']);
    expect(facebook.parse(pay(lines(feed({ node: story('1', 'ad') }),
      { label: 'x', path: ['node', 'timeline_list_feed_units', 'edges', 0, 'node'], data: { sponsored_data: { ad_id: '5' } } })))).toEqual([]);
  });

  it('keeps a reshared post separate from the sharer', () => {
    const original = { ...story('900', 'Original words'), actors: [{ id: '300', name: 'Mira Vale' }],
      attachments: [{ media: { __typename: 'Photo', id: '77', image: img('orig', 5, 5) } }] };
    const out = facebook.parse(pay(feed({ node: story('501', '', {}, { attached_story: original }) })));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: 'facebook:post:501', text: '', media: [], author: { id: '100' } });
  });

  it('leaves unknown counts null', () => {
    const [p] = facebook.parse(pay({ data: { node: { __typename: 'Story', post_id: '7', message: { text: 'x' }, feedback: { i18n_reaction_count: '1.2K' } } } }));
    expect(p?.metrics).toEqual({ likes: null, comments: null, shares: null, views: null });
    expect(p?.url).toBe('https://www.facebook.com/7');
  });
});

describe('facebook post pages', () => {
  const on = (path: string, ...edges: object[]) =>
    facebook.parse(pay(feed(...edges), `https://www.facebook.com${path}`)).map((i) => i.id);
  const video = { attachments: [{ media: { __typename: 'Video', id: '88', playable_url: 'https://video.example/a.mp4' } }] };

  it('drops suggested posts and their comments', () => {
    const other = story('502', 'Suggested', { extra_ufi: { c: comment('801', 'nested', { id: btoa('comment:502_801') }) } });
    const loose = { node: comment('802', 'loose', { id: btoa('comment:502_802') }) };
    expect(on('/juniper.bakery/posts/501', { node: story('501', 'Main') }, { node: other }, loose, { node: comment('701', 'ok') }))
      .toEqual(['facebook:post:501', 'facebook:comment:701']);
    expect(on('/juniper.bakery', { node: story('501', 'Main') }, { node: story('502', 'Also mine') })).toHaveLength(2);
  });
  it('matches the opened post by permalink or by its photo or video', () => {
    const pfbid = story('501', 'Main', { permalink_url: 'https://www.facebook.com/juniper.bakery/posts/pfbid0abc' });
    const other = { node: story('502', 'Other', { permalink_url: 'https://www.facebook.com/juniper.bakery/posts/pfbid0zzz' }) };
    expect(on('/juniper.bakery/posts/pfbid0abc', other, { node: pfbid })).toEqual(['facebook:post:501']);
    expect(on('/permalink.php?story_fbid=pfbid0abc&id=100', other, { node: pfbid })).toEqual(['facebook:post:501']);
    for (const path of ['/reel/88', '/watch/?v=88', '/juniper.bakery/videos/a-title/88/', '/photo/?fbid=88']) {
      expect(on(path, other, { node: story('501', 'Main', {}, video) }), path).toEqual(['facebook:post:501']);
    }
    expect(on('/photo/?fbid=99', other, { node: { __typename: 'Photo', id: '99', creation_story: story('501', 'Main') } })).toEqual(['facebook:post:501']);
  });
});

describe('facebook comments and reactions', () => {
  it('drops comments and reactors of an ad, wherever the marker sits', () => {
    const base = story('1', 'ad');
    const ad = { ...base, comet_sections: { ...base.comet_sections, context: { sponsored_data: { ad_id: '5' } },
      extra: { c: comment('71', 'on the ad', { id: btoa('comment:1_71') }), f: { id: btoa('feedback:1'), reactors: { edges: [{ node: { id: '9', name: 'Ivy' } }] } } } } };
    const loose = { node: comment('72', 'also on the ad', { id: btoa('comment:1_72') }) };
    expect(facebook.parse(pay(feed({ node: ad }, loose, { node: comment('701', 'ok') }))).map((i) => i.id)).toEqual(['facebook:comment:701']);
  });

  it('drops comments and reactions whose post is unknown', () => {
    expect(facebook.parse(pay({ a: { __typename: 'Comment', legacy_fbid: '5', body: { text: 'secret' }, author: { id: '1', name: 'A' } },
      b: { id: 'x', reactors: { edges: [{ node: { id: '1', name: 'A' } }] } } }))).toEqual([]);
  });

  it('links comments and replies', () => {
    const reply = comment('702', 'Agreed', { comment_direct_parent: { id: btoa('comment:501_701') } });
    const viaUrl = comment('703', 'Me too', { feedback: { url: 'https://www.facebook.com/x/posts/501?comment_id=701&reply_comment_id=703&__cft__[0]=z' } });
    const top = comment('701', 'Lovely');
    const out = facebook.parse(pay({ data: { node: { comments: { edges: [
      { node: { ...top, feedback: { ...top.feedback, replies_connection: { edges: [{ node: reply }, { node: viaUrl }] } } } }, { node: top },
    ] } } } }));
    expect(out.map((c) => [c.id, c.postId, c.parentId])).toEqual([
      ['facebook:comment:701', '501', null], ['facebook:comment:702', '501', '701'], ['facebook:comment:703', '501', '701'],
    ]);
    expect(out[0]).toMatchObject({ text: 'Lovely', author: { handle: 'tomas.reed' }, metrics: { likes: 2, comments: 1 } });
    expect(out[2]?.url).toBe('https://www.facebook.com/x/posts/501?comment_id=701&reply_comment_id=703');
  });

  it('does not mix an embedded top comment into its post', () => {
    const out = facebook.parse(pay(feed({ node: story('501', 'Hi', { interesting_top_level_comments: [{ comment: comment('701', 'A much longer comment text') }] }) })));
    expect(out.map((i) => [i.kind, i.text])).toEqual([['post', 'Hi'], ['comment', 'A much longer comment text']]);
  });

  it('lists who reacted, with the reaction', () => {
    const edge = (id: string, reaction: string) => ({ node: { __typename: 'User', id, name: `Person ${id}`, url: `https://www.facebook.com/p.${id}` }, feedback_reaction_info: { id: reaction } });
    const dialog = (target: string) => ({ data: { node: { __typename: 'Feedback', id: btoa(target), reactors: { count: 3, edges: [edge('1', '1635855486666999'), edge('2', '1678524932434102'), edge('3', '42'), edge('1', '1635855486666999')] } } } });
    const out = facebook.parse(pay(dialog('feedback:501')));
    expect(out.map((r) => [r.id, r.reaction, r.postId])).toEqual([
      ['facebook:reaction:501_1', 'like', '501'], ['facebook:reaction:501_2', 'love', '501'], ['facebook:reaction:501_3', null, '501'],
    ]);
    expect(facebook.parse(pay(dialog('feedback:501_701')))[0]).toMatchObject({ id: 'facebook:reaction:501_701_1', postId: '501', parentId: '701' });
  });
});

describe('facebook safety', () => {
  it('never reads private messages', () => {
    expect(facebook.parse(pay({ data: { viewer: { message_threads: { nodes: [{ thread_key: { id: 1 }, last: story('1', 'secret') }] } } } }))).toEqual([]);
    expect(facebook.parse(pay(feed({ node: story('1', 'x') }), 'https://www.facebook.com/messages/t/1'))).toEqual([]);
  });
  it('stops at message containers without a known marker', () => {
    const s = story('77', 'secret');
    for (const body of [
      { viewer: { threads: { nodes: [{ messages: { nodes: [{ __typename: 'XFBMessage', share: s }] } }] } } },
      { viewer: { threads: { nodes: [{ last: s, messages: { nodes: [] } }] } } },
      { a: { __typename: 'XFBMessage', share: s } }, { a: { message_id: 'm', share: s } }, { a: { sender_id: '1', share: s } },
      { lightspeed_inbox: { x: s } }, { mailbox: [s] },
    ]) expect(facebook.parse(pay({ data: body })), JSON.stringify(body).slice(0, 80)).toEqual([]);
    expect(facebook.parse(pay(lines({ data: { viewer: { id: '1' } } },
      { label: 'x', path: ['viewer', 'message_threads', 'nodes', 3], data: { share: s } })))).toEqual([]);
  });
  it('still reads a public post that names its message renderer', () => {
    const s = story('501', 'Hi', { style: { __typename: 'CometFeedStoryDefaultMessageRenderingStrategy' } });
    (s.comet_sections.content.story.comet_sections.message as Record<string, unknown>).__typename = 'CometFeedStoryDefaultMessageRenderingStrategy';
    expect(facebook.parse(pay(feed({ node: s })))[0]?.text).toBe('Hi');
  });
  it.each([
    ['ids that differ', (i: number, inner: object) => ({ comet_sections: {}, id: `n${i}`, story: inner })],
    ['one shared id', (_: number, inner: object) => ({ comet_sections: {}, id: 'n', story: inner })],
    ['no ids', (_: number, inner: object) => ({ __typename: 'Story', story: inner })],
    ['a post id but no content', (i: number, inner: object) => ({ __typename: 'Story', post_id: `${i + 1}`, story: inner })],
  ])('reads deeply nested story shells in linear time: %s', (_, wrap) => {
    let nested: object = {};
    for (let i = 0; i < 2000; i++) nested = wrap(i, nested);
    const body = pay([nested, story('5000', 'valid')]);
    const t = performance.now();
    const out = facebook.parse(body);
    expect(performance.now() - t).toBeLessThan(200);
    expect(out.map((i) => i.id)).toEqual(['facebook:post:5000']);
  });
  it.each(['', 'null', '[]', '{', '<html>', '{"data":{"node":{"post_id":{},"actors":1,"message":[]}}}',
    '{"data":{}}\n{"path":["__proto__"],"data":{"polluted":1}}', '{"data":{"a":{}}}\n{"path":["a"],"data":{"__proto__":{"polluted":1}}}',
    '{"data":{"node":{"__typename":"Comment","id":5}}}', '{"reactors":{"edges":[null,1,{}]}}', '['.repeat(100000)])('survives %#', (body) => {
    expect(facebook.parse(pay(body))).toEqual([]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
  it('keeps good lines when the last one is truncated', () => {
    expect(facebook.parse(pay(`${JSON.stringify(feed({ node: story('501', 'ok') }))}\n{"label":"x","da`))).toHaveLength(1);
  });
  it('reads embedded scripts', () => {
    const doc = document.implementation.createHTMLDocument();
    const wrapped = { require: [['ScheduledServerJS', 'handle', null, [{ __bbox: { result: feed({ node: story('501', 'First load') }) } }]]] };
    for (const [data, sjs] of [[wrapped, true], [{ other: 'x' }, true], [wrapped, false]] as const) {
      const s = doc.createElement('script');
      s.type = 'application/json';
      if (sjs) s.setAttribute('data-sjs', '');
      s.textContent = JSON.stringify(data);
      doc.body.append(s);
    }
    const found = facebook.readEmbedded(doc, PAGE);
    expect(found).toHaveLength(1);
    expect(found.flatMap((p) => facebook.parse(p)).map((i) => i.text)).toEqual(['First load']);
  });
});
