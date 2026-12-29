import '@fontsource-variable/schibsted-grotesk/wght.css';
import { CircleUser, House, LogOut, Plus, Search, Settings } from 'lucide-react';
import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Link, NavLink, Route, Routes, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from './api.ts';
import { BoardPage } from './board.tsx';
import { CreateDialog } from './create.tsx';
import { Finder } from './find.tsx';
import { HomePage } from './home.tsx';
import { ImportPage } from './import.tsx';
import { ListPage } from './list.tsx';
import { MetaContext, useMeta, type Meta } from './meta.tsx';
import { RecordPage } from './record.tsx';
import { SettingsPage } from './settings.tsx';
import { SignIn } from './signin.tsx';
import { TasksPage } from './tasks.tsx';
import { Menu } from './ui.tsx';
import './style.css';

function App() {
  const [meta, setMeta] = useState<Meta | null>(null);
  const [state, setState] = useState<'loading' | 'out' | 'in' | 'failed'>('loading');
  const load = useCallback(async () => {
    try {
      setMeta(await api<Meta>('GET', '/meta'));
      setState('in');
    } catch (error) {
      setState((current) => ((error as { status: number }).status === 401 ? 'out' : current === 'in' ? 'in' : 'failed'));
    }
  }, []);
  useEffect(() => {
    void load();
    const out = () => { setMeta(null); setState('out'); };
    window.addEventListener('signed-out', out);
    return () => window.removeEventListener('signed-out', out);
  }, [load]);

  if (state === 'loading') return null;
  if (state === 'failed') return <main className="center"><p>The server could not be reached.</p><button onClick={() => void load()}>Try again</button></main>;
  if (state === 'out' || !meta) return <SignIn onDone={load} />;
  return (
    <MetaContext value={{ meta, reload: load }}>
      <Shell onSignOut={() => { setMeta(null); setState('out'); }} />
    </MetaContext>
  );
}

function Shell({ onSignOut }: { onSignOut: () => void }) {
  const meta = useMeta();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  // Each page starts at its top. Search and filter changes keep the place.
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  const [params, setParams] = useSearchParams();
  const [finding, setFinding] = useState(false);
  useEffect(() => {
    const open = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement).closest?.('input, select, textarea, dialog');
      if ((e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing)) { e.preventDefault(); setFinding(true); }
    };
    document.addEventListener('keydown', open);
    return () => document.removeEventListener('keydown', open);
  }, []);
  // Deals lead, because they are what people work through each day.
  const types = meta.types.filter((t) => meta.can[t.key].view !== 'none').sort((a, b) => Number(b.has_pipeline) - Number(a.has_pipeline));
  // The add button follows the page: a contact on the contacts page, otherwise a deal.
  const adding = [types.find((t) => t.key === pathname.split('/')[1]), ...types].find((t) => t && meta.can[t.key].create);
  const setNew = (value: string | null) => setParams((current) => {
    const next = new URLSearchParams(current);
    if (value) next.set('new', value); else next.delete('new');
    return next;
  }, { replace: true });
  const me = meta.users.find((u) => u.id === meta.me.id)!;
  const signOut = async () => {
    await api('POST', '/auth/logout').catch(() => {});
    onSignOut();
    navigate('/');
  };
  return (
    <div className="shell">
      <a className="skip" href="#main">Skip to content</a>
      <header className="topbar">
        <Link className="brand" to="/home" title="Home">{meta.account.name}<span className="sr">, home</span></Link>
        <nav aria-label="Main">
          {types.map((t) => <NavLink key={t.key} to={`/${t.key}`}>{t.plural}</NavLink>)}
          <NavLink to="/tasks">Tasks</NavLink>
          {adding && <button className="primary add-tab" aria-label={`New ${adding.singular.toLowerCase()}`} onClick={() => setNew('1')}><Plus /></button>}
        </nav>
        <button className="find" title="Find or type a command (Ctrl+K)" aria-label="Find or type a command" onClick={() => setFinding(true)}><Search /><span>Find or type a command</span></button>
        {adding && <button className="primary add" onClick={() => setNew('1')}>New {adding.singular.toLowerCase()}</button>}
        <Menu label="Your account" icon={<CircleUser />}>
          <p className="muted">{me.name}</p>
          <Link to="/home"><House />Home</Link>
          <Link to="/settings"><Settings />Settings</Link>
          <button onClick={() => void signOut()}><LogOut />Sign out</button>
        </Menu>
      </header>
      <main id="main" tabIndex={-1}>
        <Routes>
          <Route path="/" element={<Navigate to={types[0]?.has_pipeline ? `/${types[0].key}` : '/home'} replace />} />
          <Route path="/home" element={<HomePage />} />
          <Route path="/tasks" element={<TasksPage />} />
          <Route path="/settings/:tab?" element={<SettingsPage />} />
          <Route path="/:type" element={<ListPage />} />
          <Route path="/:type/board" element={<BoardPage />} />
          <Route path="/:type/import" element={<ImportPage />} />
          <Route path="/:type/:id" element={<RecordPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
      {finding && <Finder onClose={() => setFinding(false)} onSignOut={() => void signOut()} />}
      {params.get('new') && adding && <CreateDialog key={adding.key} type={adding} onClose={() => setNew(null)} />}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><BrowserRouter><App /></BrowserRouter></StrictMode>);
