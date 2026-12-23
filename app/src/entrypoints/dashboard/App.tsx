import { useEffect, useRef, useState } from 'preact/hooks';
import { brand } from '../../brand';
import { deleteEverything, deleteSession, getItems, listSessions } from '../../core/db';
import type { Session } from '../../core/messages';
import type { Item } from '../../core/types';
import { platformMetas } from '../../platforms/meta';
import { errorText, formatDate, platformLabel, plural } from '../../ui/format';
import icon from '../../ui/icon.svg';
import { ConfirmDialog } from './ConfirmDialog';
import { DownloadPanel } from './DownloadPanel';
import { SessionView } from './SessionView';
import { useDownload } from './useDownload';

const hashId = (): string | null => new URLSearchParams(location.hash.slice(1)).get('session');
const siteList = new Intl.ListFormat('en', { type: 'disjunction' }).format(platformMetas.map((m) => m.label));

type Pending = { type: 'one'; session: Session } | { type: 'all' };

export function App() {
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [loaded, setLoaded] = useState<{ id: string; items: Item[] } | null>(null);
  const [linked, setLinked] = useState(hashId);
  const [version, setVersion] = useState(0);
  const [listError, setListError] = useState<string | null>(null);
  const [itemsError, setItemsError] = useState<string | null>(null);
  const error = listError ?? itemsError;
  const [pending, setPending] = useState<Pending | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const main = useRef<HTMLElement>(null);
  const media = useDownload();

  const selected = linked === null ? sessions?.[0] : sessions?.find((s) => s.id === linked);
  const selectedId = selected?.id;
  const reload = () => setVersion((v) => v + 1);

  useEffect(() => {
    const onHash = () => setLinked(hashId());
    // Another tab may still be adding items, so refresh whenever this one comes back.
    window.addEventListener('hashchange', onHash);
    window.addEventListener('focus', reload);
    return () => {
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('focus', reload);
    };
  }, []);

  useEffect(() => {
    let live = true;
    listSessions().then(
      (list) => {
        if (!live) return;
        setSessions([...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
        setListError(null);
      },
      (e) => { if (live) setListError(errorText(e)); },
    );
    return () => { live = false; };
  }, [version]);

  useEffect(() => {
    setItemsError(null);
    if (!selectedId) return;
    let live = true;
    getItems(selectedId).then(
      (items) => { if (live) { setLoaded({ id: selectedId, items }); } },
      (e) => { if (live) setItemsError(errorText(e)); },
    );
    return () => { live = false; };
  }, [selectedId, selected?.count, version]);

  async function confirmDelete() {
    if (!pending) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      if (pending.type === 'all') await deleteEverything();
      else await deleteSession(pending.session.id);
      setSessions((list) => (pending.type === 'all' ? [] : (list ?? []).filter((s) => s.id !== pending.session.id)));
      history.replaceState(null, '', location.pathname + location.search);
      setLinked(null);
      setPending(null);
      setTimeout(() => main.current?.focus());
    } catch (e) {
      setDeleteError(errorText(e));
    } finally {
      setDeleting(false);
    }
  }

  function content() {
    if (error) {
      return (
        <div class="message" role="alert">
          <h1>Could not load your results</h1>
          <p>{error}</p>
          <button type="button" onClick={() => { setListError(null); reload(); }}>Try again</button>
        </div>
      );
    }
    if (!sessions) return <p role="status">Loading sessions</p>;
    if (sessions.length === 0) {
      return (
        <div class="message">
          <h1>Nothing saved yet</h1>
          <p>Open a page on {siteList}. Click the {brand.name} button in your browser toolbar, then choose Start export.</p>
        </div>
      );
    }
    if (!selected) {
      return (
        <div class="message">
          <h1>Session not found</h1>
          <p>It may have been deleted. Choose another session from the list.</p>
        </div>
      );
    }
    if (loaded?.id !== selected.id) return <p role="status">Loading items</p>;
    return (
      <SessionView
        key={selected.id} session={selected} items={loaded.items} downloading={media.active}
        onDownload={(items, total) => void media.start(items, selected.label, total)}
        onDelete={() => setPending({ type: 'one', session: selected })}
      />
    );
  }

  return (
    <div class="shell">
      <aside>
        <p class="brand"><img src={icon} alt="" width={28} height={28} />{brand.name}</p>
        {sessions && sessions.length > 0 && (
          <>
            <nav aria-labelledby="sessions-title">
              <h2 id="sessions-title">Saved sessions</h2>
              <ul>
                {sessions.map((s) => (
                  <li key={s.id}>
                    <a href={`#session=${encodeURIComponent(s.id)}`} aria-current={s.id === selectedId ? 'page' : undefined}>
                      <span class="name" dir="auto">{s.label}</span>
                      <span class="meta">{platformLabel(s.platform)}, {plural(s.count, 'item')}</span>
                      <span class="meta">{formatDate(s.updatedAt)}</span>
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
            <button type="button" class="danger" onClick={() => setPending({ type: 'all' })}>Delete all sessions</button>
          </>
        )}
      </aside>
      <main ref={main} tabIndex={-1}>
        {media.download && <DownloadPanel download={media.download} onCancel={media.cancel} onDismiss={media.dismiss} />}
        {content()}
      </main>
      {pending && (
        <ConfirmDialog
          title={pending.type === 'all' ? 'Delete all sessions?' : 'Delete this session?'}
          body={`${pending.type === 'all'
            ? `This removes ${plural(sessions?.length ?? 0, 'session')} and every saved item`
            : `This removes "${pending.session.label}" and its ${plural(pending.session.count, 'item')}`} from this browser. Files you already exported are not affected. You cannot undo this.`}
          action={pending.type === 'all' ? 'Delete all' : 'Delete session'}
          busy={deleting} error={deleteError}
          onConfirm={() => void confirmDelete()}
          onCancel={() => { setPending(null); setDeleteError(null); }}
        />
      )}
    </div>
  );
}
