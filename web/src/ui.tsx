import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { ApiError } from './api.ts';
import { useFormat, type Property, type User, type Value } from './meta.tsx';

export function Field({ label, hint, children }: { label: string; hint?: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {hint && <p className="hint">{hint}</p>}
    </div>
  );
}

export function Notice({ children }: { children: ReactNode }) {
  return <p className="notice" role="alert">{children}</p>;
}

/** Placeholder rows, shown only if loading takes long enough to notice. */
export function Loading({ rows = 6 }: { rows?: number }) {
  return <div className="loading" role="status" aria-label="Loading">{Array.from({ length: rows }, (_, i) => <span key={i} />)}</div>;
}

/** A stage's name with its chance of winning. */
export function StageTag({ id }: { id: string | null }) {
  const stage = useFormat().stage(id);
  if (!stage) return null;
  return <span className={`stage ${stage.state}`}>{stage.name}{stage.state === 'open' && <small> {stage.probability}%</small>}</span>;
}

/** A button that opens a short list of actions. Closes on choice, Escape, or a tap elsewhere. */
export function Menu({ label, icon, children }: { label: string; icon: ReactNode; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (event: Event) => {
      const menu = ref.current;
      if (!menu?.open) return;
      if (event instanceof KeyboardEvent) {
        if (event.key !== 'Escape') return;
        menu.querySelector('summary')!.focus();
      } else if (menu.contains(event.target as Node)) return;
      menu.open = false;
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', close); };
  }, []);
  return (
    <details className="menu" ref={ref}>
      <summary aria-label={label} title={label}>{icon}</summary>
      <div onClick={() => { ref.current!.open = false; }}>{children}</div>
    </details>
  );
}

/** Runs an action, holding its busy and error state so a form cannot be sent twice. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const run = async (work: () => Promise<unknown>) => {
    if (busy) return false;
    setBusy(true);
    setError(null);
    try {
      await work();
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError(0, { error: 'Something went wrong on this page.' }));
      if (!(e instanceof ApiError)) console.error(e);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, clear: () => setError(null) };
}

export const onSubmit = (work: () => unknown) => (event: FormEvent) => { event.preventDefault(); void work(); };

export function Dialog({ title, onClose, children, className, focusAlways }: { title: string; onClose: () => void; children: ReactNode; className?: string; focusAlways?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal();
    // Start in the first box, except on touch screens, where that would throw the keyboard over the form.
    const first = matchMedia('(pointer: coarse)').matches && !focusAlways ? null : dialog.querySelector<HTMLElement>('input, select, textarea');
    (first ?? dialog).focus();
  }, []);
  return (
    <dialog ref={ref} className={className} tabIndex={-1} aria-labelledby={id} onClose={onClose} onCancel={onClose}>
      <header><h2 id={id}>{title}</h2><button type="button" className="quiet" aria-label="Close" onClick={onClose}><X /></button></header>
      {children}
    </dialog>
  );
}

/** The right control for a field's type. Values are kept as text until the server checks them. */
export function ValueInput({ property, value, onChange, id, autoFocus }: {
  property: Property; value: Value; onChange: (value: Value) => void; id?: string; autoFocus?: boolean;
}) {
  const shared = { id, autoFocus, 'aria-label': id ? undefined : property.label };
  const text = value === null || value === undefined ? '' : String(value);
  switch (property.type) {
    case 'longtext':
      return <textarea {...shared} rows={4} value={text} onChange={(e) => onChange(e.target.value)} />;
    case 'select':
      return (
        <select {...shared} value={text} onChange={(e) => onChange(e.target.value || null)}>
          <option value="">Not set</option>
          {property.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      );
    case 'boolean':
      return (
        <select {...shared} value={text} onChange={(e) => onChange(e.target.value === '' ? null : e.target.value === 'true')}>
          <option value="">Not set</option><option value="true">Yes</option><option value="false">No</option>
        </select>
      );
    case 'multiselect': {
      const chosen = Array.isArray(value) ? value : [];
      return (
        <div className="checks" role="group" aria-label={property.label}>
          {property.options.map((o) => (
            <label key={o.value}>
              <input type="checkbox" checked={chosen.includes(o.value)}
                onChange={(e) => onChange(e.target.checked ? [...chosen, o.value] : chosen.filter((v) => v !== o.value))} />
              {o.label}
            </label>
          ))}
        </div>
      );
    }
    default: {
      const type = { date: 'date', email: 'email', phone: 'tel' }[property.type as string] ?? 'text';
      const numeric = property.type === 'number' || property.type === 'currency';
      return <input {...shared} type={type} inputMode={numeric ? 'decimal' : undefined} value={text} onChange={(e) => onChange(e.target.value)} />;
    }
  }
}

export function UserSelect({ users, value, onChange, id, empty = 'Nobody' }: {
  users: User[]; value: string | null; onChange: (id: string | null) => void; id?: string; empty?: string;
}) {
  return (
    <select id={id} aria-label={id ? undefined : 'Person'} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">{empty}</option>
      {users.filter((u) => u.active || u.id === value).map((u) => <option key={u.id} value={u.id}>{u.name}{u.active ? '' : ' (inactive)'}</option>)}
    </select>
  );
}
