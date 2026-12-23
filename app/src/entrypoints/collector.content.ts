import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import type { BackgroundResponse, TabRequest } from '../core/messages';
import { PayloadBuffer, RunController, abortableWait, autoScroll, pageKey, readPageMessage } from '../core/run';
import { adapterFor } from '../platforms/index';
import { platformMetas } from '../platforms/meta';

function isTabRequest(m: unknown): m is TabRequest {
  return typeof m === 'object' && m !== null && 'type' in m
    && (m.type === 'status' || m.type === 'start' || m.type === 'stop');
}

function loginWall(): boolean {
  if (/^\/(accounts\/login|login|checkpoint|i\/flow\/login)(\/|$|\.)/.test(location.pathname)) return true;
  return [...document.querySelectorAll('input[type="password"]')].some((el) => el.getClientRects().length > 0);
}

export default defineContentScript({
  matches: platformMetas.flatMap((m) => m.matches),
  runAt: 'document_start',
  main(ctx) {
    const adapter = adapterFor(new URL(location.href));
    if (!adapter) return;

    const buffer = new PayloadBuffer();
    // Embedded JSON describes the page the server sent, not one reached by in-app navigation.
    const loadedKey = pageKey(location.href);
    const freshLoad = () => pageKey(location.href) === loadedKey;

    ctx.addEventListener(window, 'message', (event) => {
      if (event.source !== window || event.origin !== location.origin) return;
      const payload = readPageMessage(event.data, location.origin, adapter.meta.capture);
      if (payload) buffer.push(payload);
    });

    const controller = new RunController({
      adapter,
      buffer,
      freshLoad,
      href: () => location.href,
      embedded() {
        if (!freshLoad()) return [];
        try {
          return adapter.readEmbedded(document, location.href);
        } catch {
          return [];
        }
      },
      scroll: (idleRounds) => autoScroll(document, idleRounds),
      loginWall,
      wait: abortableWait,
      now: () => new Date(),
      random: Math.random,
      newId: () => crypto.randomUUID(),
      send: (request) => browser.runtime.sendMessage(request) as Promise<BackgroundResponse | undefined>,
    });

    const onMessage: Parameters<typeof browser.runtime.onMessage.addListener>[0] = (message: unknown, sender, sendResponse) => {
      if (sender.id !== browser.runtime.id || !isTabRequest(message)) return;
      if (message.type === 'stop') {
        void controller.stop().then(sendResponse);
        return true;
      }
      sendResponse(message.type === 'start' ? controller.start(message.options) : controller.status());
    };
    browser.runtime.onMessage.addListener(onMessage);
    ctx.onInvalidated(() => void controller.stop());
  },
});
