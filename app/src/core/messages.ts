import type { Item, PlatformId, Surface } from './types';

/** window.postMessage envelope from the page-world interceptor to the collector. */
export const PAGE_CHANNEL = 'postrow:payload';
export interface PageMessage { channel: typeof PAGE_CHANNEL; url: string; body: string; pageUrl: string }

export type RunState = 'idle' | 'running' | 'done' | 'error';
export interface RunStatus {
  state: RunState;
  platform: PlatformId | null;
  surface: Surface | null;
  sessionId: string | null;
  /** Unique items saved in this run. */
  count: number;
  /** Why it stopped, in plain words. null while running or idle. */
  reason: string | null;
}
export interface StartOptions { maxItems: number; /** Pause between scrolls, ms. */ delayMs: number }

export interface Session {
  id: string; platform: PlatformId; label: string; pageUrl: string;
  startedAt: string; updatedAt: string; count: number;
}

/** popup -> collector (tabs.sendMessage). Every one answers with RunStatus. */
export type TabRequest = { type: 'status' } | { type: 'start'; options: StartOptions } | { type: 'stop' };

/** collector -> background (runtime.sendMessage). */
export type BackgroundRequest =
  | { type: 'session:create'; session: Session }
  | { type: 'session:append'; sessionId: string; items: Item[] };
/** Total unique items in the session after the write. */
export type BackgroundResponse = { ok: true; count: number } | { ok: false; error: string };
