import { formatNumber, plural } from '../../ui/format';
import type { Download } from './useDownload';

interface Props { download: Download; onCancel(): void; onDismiss(): void }

export function DownloadPanel({ download: d, onCancel, onDismiss }: Props) {
  const active = d.state === 'running' || d.state === 'stopping';
  const quarter = d.total > 0 ? Math.floor((d.done / d.total) * 4) * 25 : 0;
  const summary = {
    running: `Downloading media: ${d.label}`,
    stopping: 'Stopping the download',
    cancelled: d.saved > 0 ? `Download cancelled. ${plural(d.saved, 'file')} saved.` : 'Download cancelled.',
    done: `${plural(d.saved, 'file')} saved.${d.failed.length ? ` ${plural(d.failed.length, 'file')} could not be saved.` : ''}`,
    error: `The download stopped. ${d.error}`,
  }[d.state];

  return (
    <section class="download" aria-label="Media download">
      <div class="download-row">
        <p class={d.state === 'error' ? 'error' : undefined} dir="auto">{summary}</p>
        {active && <span class="num muted">{formatNumber(d.done)} of {formatNumber(d.total)}</span>}
        {active
          ? <button type="button" disabled={d.state === 'stopping'} onClick={onCancel}>Cancel download</button>
          : <button type="button" onClick={onDismiss}>Dismiss</button>}
      </div>
      {active && <progress aria-label="Media download progress" value={d.done} max={Math.max(1, d.total)} />}
      <p class="sr-only" role="status">{summary}{d.state === 'running' && quarter > 0 ? `, ${quarter}% done` : ''}</p>
      {!active && d.failed.length > 0 && (
        <details>
          <summary>{d.state === 'cancelled' ? 'Files not saved' : 'Files that could not be saved'}</summary>
          <ul>{d.failed.slice(0, 100).map((f, i) => <li key={i}><span class="url">{f.url}</span> {f.reason}</li>)}</ul>
          {d.failed.length > 100 && <p class="muted">And {formatNumber(d.failed.length - 100)} more.</p>}
        </details>
      )}
    </section>
  );
}
