import { defineContentScript } from 'wxt/utils/define-content-script';
import { PAGE_CHANNEL, type PageMessage } from '../core/messages';
import { PRIVATE_PATH, platformMetas } from '../platforms/meta';

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_READ_MS = 60_000;

/** pageUrl is read when the request starts: the user may be on another page when it ends. */
interface Seen { url: string; pageUrl: string }

async function readCapped(res: Response): Promise<string | null> {
  const reader = res.body?.getReader();
  if (!reader) return null;
  // Cancelling the page's copy does not stop ours, so an endless stream needs a limit.
  let expired = false;
  const timer = setTimeout(() => { expired = true; void reader.cancel().catch(() => {}); }, MAX_READ_MS);
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (expired) return null;
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) {
        void reader.cancel().catch(() => {});
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Runs in the page's own world, so nothing here may throw into or delay the
 * page's requests. The page always gets its original promise back. One known
 * side effect: a captured fetch that fails without a handler no longer fires
 * `unhandledrejection`.
 */
export default defineContentScript({
  matches: platformMetas.flatMap((m) => m.matches),
  runAt: 'document_start',
  world: 'MAIN',
  main() {
    const meta = platformMetas.find((m) => m.matches.some((p) => p.startsWith(`${location.origin}/`)));
    if (!meta) return;

    const post = window.postMessage.bind(window);
    const wanted = (input: unknown): string | null => {
      if (PRIVATE_PATH.test(location.pathname)) return null;
      const raw = typeof input === 'string' ? input
        : input instanceof URL ? input.href
          : input instanceof Request ? input.url : null;
      if (raw === null) return null;
      const url = new URL(raw, document.baseURI).href;
      return meta.capture.some((re) => re.test(url)) ? url : null;
    };
    const emit = ({ url, pageUrl }: Seen, body: string | null) => {
      if (!body || body.length > MAX_BYTES) return;
      const message: PageMessage = { channel: PAGE_CHANNEL, url, body, pageUrl };
      post(message, location.origin);
    };

    const observe = async (seen: Seen, res: Response) => {
      try {
        if (!res.ok || res.bodyUsed) return;
        const type = res.headers.get('content-type') ?? '';
        if (type && !/json|text|javascript/i.test(type)) return;
        if (Number(res.headers.get('content-length')) > MAX_BYTES) return;
        emit(seen, await readCapped(res.clone()));
      } catch { /* the page aborted, or the body could not be copied */ }
    };

    // Proxies keep the native name, length and properties.
    window.fetch = new Proxy(window.fetch, {
      apply(target, self, args) {
        const promise = Reflect.apply(target, self, args) as Promise<Response>;
        try {
          const url = wanted(args[0]);
          if (url) {
            const seen = { url, pageUrl: location.href };
            promise.then((res) => observe(seen, res), () => {});
          }
        } catch { /* never surface our errors */ }
        return promise;
      },
    });

    const urls = new WeakMap<XMLHttpRequest, Seen>();
    const listening = new WeakSet<XMLHttpRequest>();
    const onLoad = (event: ProgressEvent) => {
      try {
        const xhr = event.target as XMLHttpRequest;
        const seen = urls.get(xhr);
        if (!seen || xhr.status < 200 || xhr.status > 299 || event.loaded > MAX_BYTES) return;
        const kind = xhr.responseType;
        if (kind !== '' && kind !== 'text' && kind !== 'json') return;
        const value: unknown = kind === 'json' ? xhr.response : xhr.responseText;
        // Serialising can be slow; let the page's own load handlers go first.
        setTimeout(() => {
          try {
            emit(seen, typeof value === 'string' && kind !== 'json' ? value : JSON.stringify(value));
          } catch { /* not serialisable */ }
        }, 0);
      } catch { /* never surface our errors */ }
    };

    const proto = XMLHttpRequest.prototype;
    proto.open = new Proxy(proto.open, {
      apply(target, self: XMLHttpRequest, args) {
        const result: unknown = Reflect.apply(target, self, args);
        try {
          const url = wanted(args[1] instanceof URL ? args[1] : String(args[1]));
          if (url) urls.set(self, { url, pageUrl: location.href });
          else urls.delete(self);
        } catch { /* never surface our errors */ }
        return result;
      },
    });
    proto.send = new Proxy(proto.send, {
      apply(target, self: XMLHttpRequest, args) {
        try {
          if (urls.has(self) && !listening.has(self)) {
            self.addEventListener('load', onLoad);
            listening.add(self);
          }
        } catch { /* never surface our errors */ }
        return Reflect.apply(target, self, args);
      },
    });
  },
});
