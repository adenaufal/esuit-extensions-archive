import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { appendItems, createSession } from '../core/db';
import type { BackgroundRequest, BackgroundResponse } from '../core/messages';

function isRequest(m: unknown): m is BackgroundRequest {
  if (typeof m !== 'object' || m === null || !('type' in m)) return false;
  if (m.type === 'session:create') {
    return 'session' in m && typeof m.session === 'object' && m.session !== null
      && 'id' in m.session && typeof m.session.id === 'string';
  }
  return m.type === 'session:append' && 'sessionId' in m && typeof m.sessionId === 'string'
    && 'items' in m && Array.isArray(m.items);
}

async function handle(request: BackgroundRequest): Promise<BackgroundResponse> {
  try {
    if (request.type === 'session:create') {
      await createSession(request.session);
      return { ok: true, count: 0 };
    }
    return { ok: true, count: await appendItems(request.sessionId, request.items) };
  } catch (e) {
    const full = e instanceof DOMException && e.name === 'QuotaExceededError';
    return { ok: false, error: full ? 'The disk space for this browser is full.' : e instanceof Error ? e.message : String(e) };
  }
}

export default defineBackground(() => {
  let queue: Promise<unknown> = Promise.resolve();

  browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (sender.id !== browser.runtime.id || !isRequest(message)) return;
    const job = queue.then(() => handle(message));
    queue = job;
    void job.then(sendResponse);
    return true;
  });
});
