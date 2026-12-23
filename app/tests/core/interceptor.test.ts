import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { PAGE_CHANNEL } from '../../src/core/messages';
import { platformMetas } from '../../src/platforms/meta';
import interceptor from '../../src/entrypoints/interceptor.content';

const API = 'https://x.com/i/api/graphql/abc/UserTweets';
const post = vi.fn();
const nativeFetch = Object.assign(vi.fn<(input: unknown, init?: unknown) => Promise<Response>>(), { marker: 'kept' });
const settle = () => new Promise((r) => setTimeout(r, 20));

class FakeXhr extends EventTarget {
  responseType = ''; status = 200; responseText = ''; response: unknown = null;
  open(..._args: unknown[]) {}
  send() {}
}

beforeAll(() => {
  vi.stubGlobal('location', { origin: 'https://x.com', href: 'https://x.com/nasa' });
  vi.stubGlobal('fetch', nativeFetch);
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
  window.postMessage = post;
  void (interceptor.main as () => void)();
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => { post.mockClear(); nativeFetch.mockReset(); });

it('covers every platform in the page world', () => {
  expect(interceptor).toMatchObject({ world: 'MAIN', runAt: 'document_start', matches: platformMetas.flatMap((m) => m.matches) });
});

it('copies a matching response and leaves the page its own promise and body', async () => {
  const promise = Promise.resolve(new Response('{"a":1}', { headers: { 'content-type': 'application/json' } }));
  nativeFetch.mockReturnValue(promise);
  const returned = fetch(API, { method: 'POST' });
  expect(returned).toBe(promise);
  expect(nativeFetch).toHaveBeenCalledWith(API, { method: 'POST' });
  expect(await (await returned).text()).toBe('{"a":1}');
  await settle();
  expect(post).toHaveBeenCalledExactlyOnceWith({ channel: PAGE_CHANNEL, url: API, body: '{"a":1}', pageUrl: 'https://x.com/nasa' }, 'https://x.com');
  expect((fetch as typeof nativeFetch).marker).toBe('kept');
});

it('ignores other URLs, media, failures and bodies over 8 MB', async () => {
  nativeFetch.mockResolvedValueOnce(new Response('{}'));
  await fetch('https://x.com/other');
  nativeFetch.mockResolvedValueOnce(new Response('x', { headers: { 'content-type': 'video/mp4' } }));
  await fetch(API);
  nativeFetch.mockResolvedValueOnce(new Response('{}', { status: 500 }));
  await fetch(API);
  nativeFetch.mockResolvedValueOnce(new Response('x'.repeat(8 * 1024 * 1024 + 1)));
  const big = await fetch(API);
  expect((await big.text()).length).toBe(8 * 1024 * 1024 + 1);
  await settle();
  expect(post).not.toHaveBeenCalled();
});

it('passes rejections and thrown errors through unchanged', async () => {
  const error = new TypeError('offline');
  nativeFetch.mockRejectedValueOnce(error);
  await expect(fetch(API)).rejects.toBe(error);
  nativeFetch.mockImplementationOnce(() => { throw error; });
  expect(() => fetch(API)).toThrow(error);
});

it('copies text and json XHR responses, once each, after the page has handled them', async () => {
  const load = (xhr: FakeXhr) => xhr.dispatchEvent(Object.assign(new Event('load'), { loaded: 10 }));
  const xhr = new XMLHttpRequest() as unknown as FakeXhr;
  xhr.open('GET', '/i/api/graphql/relative');
  xhr.send();
  xhr.responseText = '{"n":1}';
  load(xhr);
  expect(post).not.toHaveBeenCalled();
  xhr.open('GET', API);
  xhr.send();
  xhr.responseType = 'json';
  xhr.response = { n: 2 };
  load(xhr);
  xhr.responseType = 'arraybuffer';
  load(xhr);
  xhr.responseType = '';
  xhr.open('GET', 'https://x.com/other');
  xhr.send();
  load(xhr);
  await settle();
  expect(post.mock.calls.map(([m]) => (m as { body: string }).body)).toEqual(['{"n":2}']);
});
