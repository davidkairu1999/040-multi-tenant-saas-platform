import { useEffect, useId, useRef } from 'react';
import type { ReactNode } from 'react';

export default function Dialog({ title, onClose, children, busy = false }: { title: string; onClose: () => void; children: ReactNode; busy?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  useEffect(() => {
    ref.current?.showModal();
    // React's autofocus runs before a native dialog becomes visible.
    ref.current?.querySelector<HTMLElement>('input, select, textarea')?.focus();
  }, []);
  return <dialog ref={ref} aria-labelledby={headingId} onClose={onClose} onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="dialog-heading"><h2 id={headingId}>{title}</h2><button type="button" className="icon-button" aria-label="Close dialog" onClick={onClose} disabled={busy}>×</button></div>
    {children}
  </dialog>;
}
