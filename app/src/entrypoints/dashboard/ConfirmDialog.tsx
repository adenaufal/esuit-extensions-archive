import { useLayoutEffect, useRef } from 'preact/hooks';

interface Props {
  title: string;
  body: string;
  action: string;
  busy: boolean;
  error: string | null;
  onConfirm(): void;
  onCancel(): void;
}

export function ConfirmDialog({ title, body, action, busy, error, onConfirm, onCancel }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const opener = document.activeElement as HTMLElement | null;
    dialog.showModal();
    return () => {
      dialog.close();
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  return (
    <dialog
      ref={ref} aria-labelledby="confirm-title" aria-describedby="confirm-body"
      onCancel={(e) => { e.preventDefault(); if (!busy) onCancel(); }}
    >
      <h2 id="confirm-title">{title}</h2>
      <p id="confirm-body">{body}</p>
      {error && <p class="error" role="alert">Could not delete. {error}</p>}
      <div class="dialog-actions">
        <button type="button" disabled={busy} onClick={onCancel}>Cancel</button>
        <button type="button" class="danger-solid" disabled={busy} onClick={onConfirm}>{action}</button>
      </div>
    </dialog>
  );
}
