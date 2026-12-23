import { useMemo, useState } from 'preact/hooks';
import { exportFilename, exportItems } from '../../core/export';
import type { Session } from '../../core/messages';
import type { Item, ItemKind } from '../../core/types';
import { httpsUrl } from '../../platforms/util';
import { errorText, formatDate, formatNumber, kindLabels, platformLabel, plural } from '../../ui/format';
import { ItemsTable } from './ItemsTable';

const formats = [['csv', 'CSV'], ['xlsx', 'Excel'], ['json', 'JSON']] as const;
const kinds: ItemKind[] = ['post', 'comment', 'reaction'];

function saveBlob(blob: Blob, filename: string) {
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
}

function countFiles(items: Item[]): number {
  const urls = new Set<string>();
  for (const item of items) for (const m of item.media) if (m.downloadable) urls.add(m.url);
  return urls.size;
}

interface Props {
  session: Session;
  items: Item[];
  downloading: boolean;
  onDownload(items: Item[], total: number): void;
  onDelete(): void;
}

export function SessionView({ session, items, downloading, onDownload, onDelete }: Props) {
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<ItemKind | 'all'>('all');
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

  const indexed = useMemo(
    () => items.map((item) => ({
      item,
      haystack: [item.text, item.author.name, item.author.handle, item.reaction].join('\n').toLowerCase(),
    })),
    [items],
  );
  const needle = query.trim().toLowerCase();
  const shown = useMemo(
    () => indexed.filter((r) => (kind === 'all' || r.item.kind === kind) && r.haystack.includes(needle)).map((r) => r.item),
    [indexed, needle, kind],
  );
  const files = useMemo(() => countFiles(shown), [shown]);
  const filtered = needle !== '' || kind !== 'all';
  const source = httpsUrl(session.pageUrl);

  function save(format: 'csv' | 'json' | 'xlsx', label: string) {
    try {
      saveBlob(exportItems(shown, format), exportFilename(session, format));
      setMessage({ error: false, text: `${plural(shown.length, 'item')} exported as ${label}.` });
    } catch (e) {
      setMessage({ error: true, text: `Could not create the ${label} file. ${errorText(e)}` });
    }
  }

  return (
    <>
      <div class="session-head">
        <div>
          <h1 tabIndex={-1} dir="auto">{session.label}</h1>
          <p class="muted">
            {platformLabel(session.platform)}, saved {formatDate(session.updatedAt)}.{' '}
            {source && <a href={source} target="_blank" rel="noopener noreferrer">Open source page</a>}
          </p>
        </div>
        <button type="button" class="danger" onClick={onDelete}>Delete session</button>
      </div>

      {items.length === 0 ? (
        <p>This session has no items. The export may have stopped before anything loaded.</p>
      ) : (
        <>
          <div class="toolbar">
            <form role="search" onSubmit={(e) => e.preventDefault()}>
              <div class="field grow">
                <label for="query">Search text and authors</label>
                <input id="query" type="search" value={query} onInput={(e) => setQuery(e.currentTarget.value)} />
              </div>
              <div class="field">
                <label for="kind">Type</label>
                <select id="kind" value={kind} onChange={(e) => setKind(e.currentTarget.value as ItemKind | 'all')}>
                  <option value="all">All types</option>
                  {kinds.map((k) => <option key={k} value={k}>{kindLabels[k].many}</option>)}
                </select>
              </div>
            </form>
            <div class="field" role="group" aria-labelledby="export-label">
              <span id="export-label" class="group-label">Export {plural(shown.length, 'item')}</span>
              <div class="joined">
                {formats.map(([format, label]) => (
                  <button key={format} type="button" class="primary" disabled={shown.length === 0} onClick={() => save(format, label)}>{label}</button>
                ))}
              </div>
            </div>
            <button type="button" disabled={files === 0 || downloading} onClick={() => onDownload(shown, files)}>
              {files === 0 ? 'No media to download' : `Download ${plural(files, 'media file')}`}
            </button>
          </div>

          <div class="counts">
            <p role="status">{filtered ? `${formatNumber(shown.length)} of ${plural(items.length, 'item')} match` : plural(items.length, 'item')}</p>
            {filtered && <button type="button" onClick={() => { setQuery(''); setKind('all'); document.getElementById('query')?.focus(); }}>Clear filters</button>}
            <p role={message?.error ? 'alert' : 'status'} class={message?.error ? 'error' : 'muted'}>{message?.text}</p>
          </div>

          {shown.length === 0
            ? <p>No items match. Try a different word or type.</p>
            : <ItemsTable key={`${kind}:${needle}`} items={shown} caption={`Items in ${session.label}`} />}
        </>
      )}
    </>
  );
}
