import type { PlatformAdapter } from '../core/types';
import { facebook } from './facebook';
import { instagram } from './instagram';
import { threads } from './threads';
import { tiktok } from './tiktok';
import { x } from './x';
import { youtube } from './youtube';
import { reddit } from './reddit';

export const adapters: PlatformAdapter[] = [facebook, instagram, threads, tiktok, x, youtube, reddit];

export function adapterFor(url: URL): PlatformAdapter | null {
  return adapters.find((a) => a.meta.matches.some((m) => new URL(m.replace('*', '')).hostname === url.hostname)) ?? null;
}
