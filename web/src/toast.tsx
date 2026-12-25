import { useSyncExternalStore } from 'react';
import { Icon } from './ui.tsx';

type Kind = 'info' | 'success' | 'error';
interface Toast { id: number; text: string; kind: Kind }

let toasts: Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const set = (next: Toast[]) => {
  toasts = next;
  listeners.forEach((l) => l());
};
const dismiss = (id: number) => set(toasts.filter((t) => t.id !== id));

export function toast(text: string, kind: Kind = 'info'): void {
  const id = nextId++;
  set([...toasts.filter((t) => t.text !== text).slice(-2), { id, text, kind }]);
  setTimeout(() => dismiss(id), kind === 'error' ? 8000 : 5000);
}

export function Toasts() {
  const list = useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => toasts);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`}>
          {t.kind === 'success' && <Icon name="check" />}
          <span>{t.text}</span>
          <button className="icon-button small" onClick={() => dismiss(t.id)} aria-label="Dismiss"><Icon name="x" /></button>
        </div>
      ))}
    </div>
  );
}
