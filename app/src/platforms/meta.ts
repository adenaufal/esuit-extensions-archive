import type { PlatformMeta } from '../core/types';

export const facebookMeta: PlatformMeta = {
  id: 'facebook', label: 'Facebook',
  matches: ['https://www.facebook.com/*', 'https://web.facebook.com/*'],
  capture: [/^https:\/\/(www|web)\.facebook\.com\/api\/graphql\/?/],
};
export const instagramMeta: PlatformMeta = {
  id: 'instagram', label: 'Instagram',
  matches: ['https://www.instagram.com/*'],
  capture: [/^https:\/\/www\.instagram\.com\/(graphql\/query|api\/graphql|api\/v1\/(feed|media|users|tags|clips|discover|fbsearch|locations))/],
};
export const threadsMeta: PlatformMeta = {
  id: 'threads', label: 'Threads',
  matches: ['https://www.threads.com/*', 'https://www.threads.net/*'],
  capture: [/^https:\/\/www\.threads\.(com|net)\/(graphql\/query|api\/graphql)/],
};
export const tiktokMeta: PlatformMeta = {
  id: 'tiktok', label: 'TikTok',
  matches: ['https://www.tiktok.com/*'],
  capture: [/^https:\/\/www\.tiktok\.com\/api\/(post\/item_list|comment\/list|search|challenge\/item_list|recommend\/item_list|favorite\/item_list|following\/item_list|explore\/item_list|music\/item_list|repost\/item_list)/],
};
export const xMeta: PlatformMeta = {
  id: 'x', label: 'X',
  matches: ['https://x.com/*', 'https://twitter.com/*'],
  // The operation name is the last path part. Direct-message operations are refused here, before the body is read.
  capture: [/^https:\/\/((api\.)?x|(api\.)?twitter)\.com\/(i\/api\/)?graphql\/(?![^/?]+\/(?:dm|[^/?]*(?:DM[A-Z_]|Dm[A-Z]|DirectMessage|XChat|Inbox|GetConversation|(?:Send|Get|Edit|Delete)Message)))/],
};
export const youtubeMeta: PlatformMeta = {
  id: 'youtube', label: 'YouTube',
  matches: ['https://www.youtube.com/*'],
  capture: [/^https:\/\/www\.youtube\.com\/youtubei\/v1\/(browse|next|search|player|reel\/)/],
};
export const redditMeta: PlatformMeta = {
  id: 'reddit', label: 'Reddit',
  matches: ['https://www.reddit.com/*'],
  capture: [/^https:\/\/www\.reddit\.com\/(svc\/shreddit\/|gql|graphql|.*\.json)/, /^https:\/\/gql\.reddit\.com\//],
};

export const platformMetas: PlatformMeta[] = [
  facebookMeta, instagramMeta, threadsMeta, tiktokMeta, xMeta, youtubeMeta, redditMeta,
];

/** Message pages. Nothing is captured while one of these is open. */
export const PRIVATE_PATH = /^\/(messages|direct|i\/chat|chat|message)(\/|$)/;
