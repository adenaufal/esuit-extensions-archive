import { makeItem } from '../../src/platforms/util';
import type { Item, PlatformAdapter } from '../../src/core/types';

export const post = (nativeId: string, extra: Partial<Item> = {}): Item =>
  ({ ...makeItem({ platform: 'x', kind: 'post', nativeId, text: `text ${nativeId}`, author: { handle: 'nasa' } }), ...extra });

/** Payload bodies are JSON arrays of Items. */
export const adapter: PlatformAdapter = {
  meta: { id: 'x', label: 'X', matches: ['https://x.com/*'], capture: [/^https:\/\/x\.com\/i\/api\/graphql\//] },
  detect: (url) => (url.pathname === '/' ? null : { type: 'profile', label: 'Posts from @nasa', kinds: ['post'] }),
  parse: (p) => JSON.parse(p.body) as Item[],
  readEmbedded: () => [],
};
