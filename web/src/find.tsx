import { Search } from 'lucide-react';
import { useEffect, useId, useState, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from './api.ts';
import type { Row } from './list.tsx';
import { useMeta } from './meta.tsx';
import { Dialog } from './ui.tsx';

interface Choice { id: string; name: string; kind: string; go: () => void }

/** One box that finds any record by name and runs common commands. Opens from the top bar, with Ctrl+K, or with a slash. */
export function Finder({ onClose, onSignOut }: { onClose: () => void; onSignOut: () => void }) {
  const meta = useMeta();
  const navigate = useNavigate();
  const listId = useId();
  const [text, setText] = useState('');
  const [found, setFound] = useState<{ text: string; choices: Choice[] }>({ text: '', choices: [] });
  const [at, setAt] = useState(0);
  const [failed, setFailed] = useState(false);
  const types = meta.types.filter((t) => meta.can[t.key].view !== 'none');
  const wanted = text.trim();
  const goTo = (path: string) => () => { onClose(); navigate(path); };

  const commands: Choice[] = [
    ...types.filter((t) => meta.can[t.key].create).map((t) => ({ name: `New ${t.singular.toLowerCase()}`, go: goTo(`/${t.key}?new=1`) })),
    ...types.filter((t) => t.has_pipeline).flatMap((t) => [['stage', ''], ['month', '?by=month'], ['owner', '?by=owner'], ['board', '/board']].map(([by, path]) => (
      { name: by === 'board' ? `${t.plural} board` : `${t.plural} by ${by}`, go: goTo(`/${t.key}${path}`) }))),
    ...types.filter((t) => !t.has_pipeline).map((t) => ({ name: t.plural, go: goTo(`/${t.key}`) })),
    { name: 'Tasks', go: goTo('/tasks') }, { name: 'Home', go: goTo('/home') },
    ...types.filter((t) => meta.can[t.key].create).map((t) => ({ name: `Import ${t.plural.toLowerCase()}`, go: goTo(`/${t.key}/import`) })),
    { name: 'Settings', go: goTo('/settings') }, { name: 'Sign out', go: onSignOut },
  ].filter((c) => c.name.toLowerCase().includes(wanted.toLowerCase())).map((c) => ({ ...c, id: c.name, kind: 'Command' }));

  useEffect(() => {
    if (!wanted) return;
    let stale = false;
    const timer = setTimeout(async () => {
      try {
        const lists = await Promise.all(types.map(async (t) => {
          const { rows } = await api<{ rows: Row[] }>('GET', `/records/${t.key}?${new URLSearchParams({ search: wanted })}`);
          return rows.slice(0, 5).map((r) => ({ id: r.id, name: r.name, kind: t.singular, go: goTo(`/${t.key}/${r.id}`) }));
        }));
        if (!stale) { setFound({ text: wanted, choices: lists.flat() }); setFailed(false); }
      } catch { if (!stale) setFailed(true); }
    }, 150);
    return () => { stale = true; clearTimeout(timer); };
  }, [wanted]);

  const choices = [...(wanted ? found.choices : []), ...commands];
  const current = Math.min(at, choices.length - 1);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setAt((current + (e.key === 'ArrowDown' ? 1 : -1) + choices.length) % Math.max(1, choices.length));
    } else if (e.key === 'Escape') {
      // Browsers spend the first Escape in a search box on emptying it. Here one press closes the box.
      e.preventDefault();
      onClose();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choices[current]?.go();
    }
  };
  useEffect(() => { document.getElementById(`${listId}-${current}`)?.scrollIntoView({ block: 'nearest' }); }, [current, listId]);
  return (
    <Dialog title="Find or type a command" onClose={onClose} className="finder" focusAlways>
      <div className="search"><Search />
        <input type="search" role="combobox" aria-expanded aria-controls={listId} aria-activedescendant={choices.length ? `${listId}-${current}` : undefined}
          aria-label="Find or type a command" placeholder="A name, email or command" value={text} onKeyDown={onKeyDown}
          onChange={(e) => { setText(e.target.value); setAt(0); }} />
      </div>
      {failed && <p className="aside">The records could not be searched. Try again.</p>}
      <ul id={listId} role="listbox" aria-label="Matches">{choices.map((c, i) => (
        <li key={`${c.kind}${c.id}`} id={`${listId}-${i}`} role="option" aria-selected={i === current} onMouseMove={() => { if (i !== current) setAt(i); }} onClick={c.go}>
          <span>{c.name}</span><span className="muted">{c.kind}</span>
        </li>
      ))}</ul>
      {!choices.length && found.text === wanted && <p className="empty">Nothing matches “{wanted}”.</p>}
    </Dialog>
  );
}
