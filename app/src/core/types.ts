export type PlatformId = 'facebook' | 'instagram' | 'threads' | 'tiktok' | 'x' | 'youtube' | 'reddit';
export type ItemKind = 'post' | 'comment' | 'reaction';

export interface Author {
  id: string | null;
  handle: string | null;
  name: string | null;
  url: string | null;
}

export interface MediaAsset {
  type: 'image' | 'video' | 'audio';
  url: string;
  width: number | null;
  height: number | null;
  /** False for previews, formats that cannot be saved as one file, and URLs that only work inside the site. */
  downloadable: boolean;
}

/** null means "the site did not tell us". Never write 0 for an unknown count. */
export interface Metrics {
  likes: number | null;
  comments: number | null;
  shares: number | null;
  views: number | null;
}

export interface Item {
  /** `${platform}:${kind}:${nativeId}`. Stable across captures; used for dedupe. */
  id: string;
  platform: PlatformId;
  kind: ItemKind;
  url: string | null;
  author: Author;
  text: string;
  /** ISO 8601 UTC. */
  createdAt: string | null;
  /** Native id of the post a comment or reaction belongs to. */
  postId: string | null;
  /** Native id of the comment this one replies to. */
  parentId: string | null;
  /** Only for kind "reaction", e.g. "like", "love". */
  reaction: string | null;
  metrics: Metrics;
  media: MediaAsset[];
}

export interface CapturedPayload {
  url: string;
  /** Raw response text. Untrusted: may be truncated, non-JSON or hostile. */
  body: string;
  source: 'network' | 'embedded';
  /** location.href when the payload was seen. */
  pageUrl: string;
}

/** What the current page offers. */
export interface Surface {
  type: 'profile' | 'post' | 'feed' | 'group' | 'search';
  /** Short human label, e.g. "Posts from @nasa". */
  label: string;
  kinds: ItemKind[];
}

export interface PlatformMeta {
  id: PlatformId;
  label: string;
  /** Extension match patterns. */
  matches: string[];
  /** Tested against the absolute response URL in the page's world. */
  capture: RegExp[];
}

export interface PlatformAdapter {
  meta: PlatformMeta;
  /** null when the page has nothing to export. Must not throw. */
  detect(url: URL): Surface | null;
  /** Pure. Must not throw on malformed input; returns [] instead. */
  parse(payload: CapturedPayload): Item[];
  /** Reads JSON the server embedded in the first HTML response. Must not throw. */
  readEmbedded(doc: Document, pageUrl: string): CapturedPayload[];
}
