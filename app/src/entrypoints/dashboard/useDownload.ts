import { useEffect, useRef, useState } from 'preact/hooks';
import { downloadMedia } from '../../core/download';
import type { Item } from '../../core/types';
import { errorText } from '../../ui/format';

export interface Download {
  state: 'running' | 'stopping' | 'cancelled' | 'done' | 'error';
  label: string;
  done: number;
  total: number;
  saved: number;
  failed: { url: string; reason: string }[];
  error: string | null;
}

/** One media download at a time. It outlives switching between sessions. */
export function useDownload() {
  const [download, setDownload] = useState<Download | null>(null);
  const controller = useRef<AbortController | null>(null);
  const active = download?.state === 'running' || download?.state === 'stopping';

  useEffect(() => {
    if (!active) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [active]);

  async function start(items: Item[], label: string, total: number) {
    if (controller.current) return;
    const abort = new AbortController();
    controller.current = abort;
    const patch = (p: Partial<Download>) => setDownload((d) => (d ? { ...d, ...p } : d));
    setDownload({ state: 'running', label, done: 0, total, saved: 0, failed: [], error: null });
    try {
      const result = await downloadMedia(items, {
        session: label, signal: abort.signal,
        onProgress: ({ done, total }) => patch({ done, total }),
      });
      patch({ ...result, state: abort.signal.aborted ? 'cancelled' : 'done' });
    } catch (e) {
      patch(abort.signal.aborted ? { state: 'cancelled' } : { state: 'error', error: errorText(e) });
    } finally {
      controller.current = null;
    }
  }

  return {
    download,
    active,
    start,
    cancel() {
      controller.current?.abort();
      setDownload((d) => (d?.state === 'running' ? { ...d, state: 'stopping' } : d));
    },
    dismiss: () => setDownload(null),
  };
}
