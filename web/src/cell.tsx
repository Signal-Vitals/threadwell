import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { Value } from './meta.tsx';
import { useAction } from './ui.tsx';

/**
 * A table cell that turns into its own editor. Click it, or press Enter on it, to edit. Enter and leaving the cell save,
 * Escape puts the old value back. If the server refuses the value, the editor stays open and says why.
 */
export function EditCell({ label, text, children, value, editor, onSave, className = '' }: {
  label: string; text: string; children?: ReactNode; value: Value; className?: string;
  editor: (value: Value, onChange: (value: Value) => void) => ReactNode; onSave: (value: Value) => Promise<unknown>;
}) {
  const [draft, setDraft] = useState<{ value: Value } | null>(null);
  const { error, run, clear } = useAction();
  const cell = useRef<HTMLTableCellElement>(null);
  const saving = useRef(false);
  const pickerOpen = useRef(false);
  const editing = draft !== null;

  useLayoutEffect(() => {
    if (!editing) return;
    const input = cell.current!.querySelector<HTMLInputElement>('input, select, textarea');
    input?.focus();
    if (input?.tagName === 'SELECT') {
      // With the choices already showing, picking one is the whole edit. Otherwise wait for Enter or for leaving the cell.
      try { input.showPicker(); pickerOpen.current = true; } catch { pickerOpen.current = false; }
    } else if (input?.type === 'text') input.select();
  }, [editing]);

  const close = () => {
    const keepFocus = cell.current?.contains(document.activeElement);
    setDraft(null);
    clear();
    if (keepFocus) requestAnimationFrame(() => cell.current?.querySelector('button')?.focus());
  };
  const commit = async (next: Value) => {
    if (saving.current) return;
    if (String(next ?? '') === String(value ?? '')) return close();
    saving.current = true;
    if (await run(() => onSave(next))) close();
    saving.current = false;
  };
  const change = (next: Value) => {
    setDraft({ value: next });
    if (pickerOpen.current && cell.current?.querySelector('select')) void commit(next);
  };
  if (!draft) {
    return (
      <td ref={cell} className={`edit ${className}`}>
        <button className="cell" title={text || undefined} aria-label={`${label}: ${text || 'not set'}`} onClick={() => setDraft({ value })}>{children ?? text}</button>
      </td>
    );
  }
  return (
    <td ref={cell} className={`editing ${className}`}
      onBlur={(e) => { if (!cell.current?.contains(e.relatedTarget as Node)) void commit(draft.value); }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
        if (e.key === 'Enter' && (e.target as HTMLElement).tagName !== 'TEXTAREA') { e.preventDefault(); void commit(draft.value); }
      }}>
      {editor(draft.value, change)}
      {error && <p role="alert">{error.message}</p>}
    </td>
  );
}

const steps: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };

/** Arrow keys move between the links and editable cells of a table, skipping cells that hold neither. */
export function moveInTable(event: KeyboardEvent<HTMLTableElement>) {
  const step = steps[event.key];
  const from = (event.target as HTMLElement).closest<HTMLTableCellElement>('th, td');
  if (!step || !from || from.classList.contains('editing') || event.altKey || event.ctrlKey || event.metaKey) return;
  const rows = [...event.currentTarget.rows].filter((r) => r.parentElement!.tagName === 'TBODY');
  let row = rows.indexOf(from.parentElement as HTMLTableRowElement);
  let column = from.cellIndex;
  if (row < 0) return;
  event.preventDefault();
  for (;;) {
    row += step[0];
    column += step[1];
    const cell = rows[row]?.cells[column];
    if (!cell) return;
    const target = [...cell.querySelectorAll<HTMLElement>('a, button')].find((el) => el.offsetParent);
    if (target) { target.focus(); target.scrollIntoView({ block: 'nearest', inline: 'nearest' }); return; }
  }
}
