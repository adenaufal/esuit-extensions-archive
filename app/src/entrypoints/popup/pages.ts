import type { PlatformId } from '../../core/types';

/** Pages each adapter's detect() accepts, in the words people use on that site. */
export const workingPages: Record<PlatformId, string[]> = {
  facebook: ['Your feed', 'A profile or page', 'A group', 'A single post', 'A hashtag', 'Post search'],
  instagram: ['Your feed', 'A profile', 'A post or reel', 'Explore', 'A hashtag'],
  threads: ['Your feed', 'A profile', 'A single post', 'Search'],
  tiktok: ['For You feed', 'A profile', 'A single video', 'A hashtag', 'Search'],
  x: ['Home timeline', 'A profile', 'A single post', 'Search', 'A list', 'Bookmarks'],
  youtube: ['A channel', 'A video', 'A playlist', 'Search'],
  reddit: ['Home feed', 'A community', 'A single post', 'A user profile', 'Search'],
};
