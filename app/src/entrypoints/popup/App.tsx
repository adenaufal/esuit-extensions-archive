import { useEffect, useRef, useState } from 'preact/hooks';
import { browser } from 'wxt/browser';
import { brand } from '../../brand';
import type { RunStatus, StartOptions, TabRequest } from '../../core/messages';
import type { PlatformMeta } from '../../core/types';
import { platformMetas } from '../../platforms/meta';
import { formatNumber, kindLabels, plural } from '../../ui/format';
import icon from '../../ui/icon.svg';
import { workingPages } from './pages';

const MAX_ITEMS = 10_000;
const REPLY_TIMEOUT_MS = 3000;
/** A page that is mid-run can be slow to answer while it parses or saves. */
const BUSY_REPLY_TIMEOUT_MS = 15_000;

type View =
  | { name: 'loading' }
  | { name: 'unsupported' }
  | { name: 'reload'; meta: PlatformMeta; interrupted: boolean }
  | { name: 'ready'; meta: PlatformMeta; tabId: number; status: RunStatus };

function metaFor(url: string | undefined): PlatformMeta | undefined {
  if (!url || !URL.canParse(url)) return undefined;
  const { origin } = new URL(url);
  return platformMetas.find((m) => m.matches.some((pattern) => pattern === `${origin}/*`));
}

/** null when no content script answered. */
async function ask(tabId: number, request: TabRequest, timeoutMs = REPLY_TIMEOUT_MS): Promise<RunStatus | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); });
  try {
    const reply = browser.tabs.sendMessage(tabId, request) as Promise<RunStatus | undefined>;
    return (await Promise.race([reply, timeout])) ?? null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const resultsUrl = (sessionId?: string | null): string =>
  browser.runtime.getURL('/dashboard.html') + (sessionId ? `#session=${encodeURIComponent(sessionId)}` : '');

export function App() {
  const [view, setView] = useState<View>({ name: 'loading' });
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      const meta = metaFor(tab?.url);
      if (!meta || tab?.id === undefined) {
        if (live) setView({ name: 'unsupported' });
        return;
      }
      const status = await ask(tab.id, { type: 'status' });
      if (live) setView(status ? { name: 'ready', meta, tabId: tab.id, status } : { name: 'reload', meta, interrupted: false });
    })().catch(() => { if (live) setView({ name: 'unsupported' }); });
    return () => { live = false; };
  }, []);

  const running = view.name === 'ready' && view.status.state === 'running';

  useEffect(() => {
    if (view.name !== 'ready' || !running || busy) return;
    let live = true;
    const timer = setTimeout(async () => {
      const status = await ask(view.tabId, { type: 'status' }, BUSY_REPLY_TIMEOUT_MS);
      if (live) setView(status ? { ...view, status } : { name: 'reload', meta: view.meta, interrupted: true });
    }, 1000);
    return () => { live = false; clearTimeout(timer); };
  }, [view, running, busy]);

  // The control that had focus is gone after a state change, so focus moves to the new heading.
  const step = view.name === 'ready' ? view.status.state : view.name;
  const previousStep = useRef(step);
  useEffect(() => {
    if (previousStep.current !== step && previousStep.current !== 'loading') heading.current?.focus();
    previousStep.current = step;
  }, [step]);

  async function send(request: TabRequest) {
    if (view.name !== 'ready' || busy) return;
    setBusy(true);
    const status = await ask(view.tabId, request, BUSY_REPLY_TIMEOUT_MS);
    setView(status ? { ...view, status } : { name: 'reload', meta: view.meta, interrupted: request.type === 'stop' });
    setBusy(false);
  }

  function body() {
    switch (view.name) {
      case 'loading':
        return <p role="status">Checking this page</p>;
      case 'unsupported':
        return (
          <>
            <h1 ref={heading} tabIndex={-1}>This site is not supported</h1>
            <p>Open one of these sites, then open this popup again.</p>
            <ul class="sites">{platformMetas.map((m) => <li key={m.id}>{m.label}</li>)}</ul>
          </>
        );
      case 'reload':
        return (
          <>
            <h1 ref={heading} tabIndex={-1}>{view.interrupted ? 'The page stopped responding' : 'Reload this page to start'}</h1>
            <p>
              {view.interrupted
                ? 'The export was interrupted. Items saved so far are in your results. Reload the page to start again.'
                : `${brand.name} can only read ${view.meta.label} pages loaded after it was installed or updated. Reload the page, then open this popup again.`}
            </p>
          </>
        );
      case 'ready':
        return <Ready meta={view.meta} status={view.status} busy={busy} heading={heading} send={send} />;
    }
  }

  return (
    <>
      <header>
        <img src={icon} alt="" width={24} height={24} />
        {brand.name}
      </header>
      <main aria-busy={view.name === 'loading'}>{body()}</main>
      <footer><a href={resultsUrl()} target="_blank" rel="noopener">All results</a></footer>
    </>
  );
}

interface ReadyProps {
  meta: PlatformMeta;
  status: RunStatus;
  busy: boolean;
  heading: preact.RefObject<HTMLHeadingElement | null>;
  send(request: TabRequest): Promise<void>;
}

function Ready({ meta, status, busy, heading, send }: ReadyProps) {
  // Kept here so the choices survive a run and can be reused for the next one.
  const [options, setOptions] = useState<StartOptions>({ maxItems: 500, delayMs: 2500 });
  const { state, surface, count, sessionId, reason } = status;

  if (state === 'running') {
    const announced = Math.floor(count / 100) * 100;
    return (
      <>
        <h1 ref={heading} tabIndex={-1}>Saving items</h1>
        {surface && <p>{surface.label}</p>}
        <p class="count num">{formatNumber(count)} <span>{count === 1 ? 'item saved' : 'items saved'}</span></p>
        <p class="sr-only" role="status">{announced > 0 ? `${formatNumber(announced)} items saved` : ''}</p>
        <p class="muted">Keep the {meta.label} tab open and in view while it scrolls. You can close this popup.</p>
        <div class="actions">
          <button type="button" disabled={busy} onClick={() => send({ type: 'stop' })}>Stop</button>
        </div>
      </>
    );
  }

  const finished = state === 'done' || state === 'error';
  return (
    <>
      {finished && (
        <>
          <h1 ref={heading} tabIndex={-1}>
            {state === 'error' ? 'The export stopped with an error' : count > 0 ? `${plural(count, 'item')} saved` : 'No items were saved'}
          </h1>
          {reason && <p class={state === 'error' ? 'error' : undefined}>{reason}</p>}
          {state === 'error' && count > 0 && <p>{plural(count, 'item was', 'items were')} saved before it stopped.</p>}
          {sessionId && count > 0 && (
            <div class="actions">
              <a class="button primary" href={resultsUrl(sessionId)} target="_blank" rel="noopener">Open results</a>
            </div>
          )}
        </>
      )}
      {!surface && !finished && (
        <>
          <h1 ref={heading} tabIndex={-1}>Nothing to export on this page</h1>
          <p>On {meta.label}, open one of these pages:</p>
          <ul class="sites">{workingPages[meta.id].map((p) => <li key={p}>{p}</li>)}</ul>
        </>
      )}
      {surface && (
        <form onSubmit={(e) => { e.preventDefault(); void send({ type: 'start', options }); }}>
          {!finished && <h1 ref={heading} tabIndex={-1}>{surface.label}</h1>}
          <p>
            {finished ? `Export again: ${surface.label}. ` : ''}
            Saves {new Intl.ListFormat('en').format(surface.kinds.map((k) => kindLabels[k].many.toLowerCase()))} as the page scrolls.
          </p>
          <div class="fields">
            <div>
              <label for="max">Maximum items</label>
              <input
                id="max" type="number" required min={1} max={MAX_ITEMS} step={1} value={options.maxItems}
                aria-describedby="max-hint"
                onInput={(e) => setOptions({ ...options, maxItems: e.currentTarget.valueAsNumber })}
              />
              <span id="max-hint" class="muted">1 to {formatNumber(MAX_ITEMS)}</span>
            </div>
            <div>
              <label for="delay">Scroll speed</label>
              <select id="delay" value={String(options.delayMs)} onChange={(e) => setOptions({ ...options, delayMs: Number(e.currentTarget.value) })}>
                <option value="2500">Normal</option>
                <option value="5000">Slow</option>
              </select>
            </div>
          </div>
          <div class="actions">
            <button type="submit" class={finished && sessionId && count > 0 ? undefined : 'primary'} disabled={busy}>
              {finished ? 'Export again' : 'Start export'}
            </button>
          </div>
        </form>
      )}
    </>
  );
}
