import { Archive, ArchiveRestore, CalendarDays, Ellipsis, Link2, ListChecks, Mail, NotebookPen, Pencil, Phone, Plus, Trash2, Unlink } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { api, useData } from './api.ts';
import { moveBody } from './board.tsx';
import { CreateDialog } from './create.tsx';
import type { Row } from './list.tsx';
import { day, duration, moment, today, useFormat, useMeta, type LinkType, type Property, type TypeInfo, type Value } from './meta.tsx';
import { Dialog, Field, Loading, Menu, Notice, onSubmit, StageTag, useAction, UserSelect, ValueInput } from './ui.tsx';

interface FullRecord {
  id: string; name: string; owner_id: string | null; stage_id: string | null; properties: Record<string, Value>;
  source: string; created_by: string | null; created_at: string; archived_at: string | null;
  can_edit: boolean; can_delete: boolean; stage_times: { stage_id: string; seconds: number }[];
}
interface Activity {
  id: string; kind: string; subject: string; body: string; at: string; due_on: string | null; done_at: string | null;
  author_id: string | null; assignee_id: string | null;
}
interface Change { id: string; field: string; old_value: Value; new_value: Value; source: string; user_id: string | null; at: string }
interface Linked {
  link_id: string; link_type_id: string; is_primary: boolean; outgoing: boolean; id: string; name: string; type: string;
  stage_id: string | null; properties: Record<string, Value>;
}

export function RecordPage() {
  const meta = useMeta();
  const { type: key, id } = useParams();
  const type = meta.types.find((t) => t.key === key);
  if (!type) return <Navigate to="/" replace />;
  return <RecordView key={id} type={type} id={id!} />;
}

function RecordView({ type, id }: { type: TypeInfo; id: string }) {
  const path = `/records/${type.key}/${id}`;
  const record = useData<FullRecord>(path);
  const timeline = useData<{ activities: Activity[]; changes: Change[] }>(`${path}/timeline`);
  const links = useData<Linked[]>(`${path}/links`);
  const action = useAction();
  // Only narrow screens show these as tabs. Wider ones show all three side by side.
  const [tab, setTab] = useState<'activity' | 'details' | 'linked'>('activity');
  if (record.error && !record.data) return <><Notice>{record.error}</Notice><Link to={`/${type.key}`}>Back to {type.plural.toLowerCase()}</Link></>;
  if (!record.data) return <Loading />;
  const data = record.data;
  const save = (body: object) => action.run(async () => { await api('PATCH', path, body); await Promise.all([record.reload(), timeline.reload()]); });
  const editable = data.can_edit && !data.archived_at;
  const archive = () => action.run(async () => {
    await api(data.archived_at ? 'POST' : 'DELETE', data.archived_at ? `${path}/restore` : path);
    await Promise.all([record.reload(), timeline.reload()]);
  });
  return (
    <>
      <header className="page">
        <div className="title"><Link className="muted" to={`/${type.key}`}>{type.plural}</Link><h1>{data.name}</h1></div>
        {data.properties.email && <a className="button" href={`mailto:${data.properties.email}`}><Mail />Email</a>}
        {data.properties.phone && <a className="button" href={`tel:${String(data.properties.phone).replace(/[^\d+]/g, '')}`}><Phone />Call</a>}
        {data.can_delete && (
          <Menu label="More actions" icon={<Ellipsis />}>
            <button disabled={action.busy} onClick={() => void archive()}>{data.archived_at ? <ArchiveRestore /> : <Archive />}{data.archived_at ? 'Restore' : 'Archive'}</button>
          </Menu>
        )}
      </header>
      {data.archived_at && <p className="notice calm">Archived on {moment(data.archived_at)}. It no longer appears in lists or totals.</p>}
      {action.error && <Notice>{action.error.message} {action.error.existing && <Link to={`/${type.key}/${action.error.existing.id}`}>Open {action.error.existing.name}</Link>}</Notice>}
      {type.has_pipeline && <StageBar type={type} record={data} editable={editable} save={save} />}
      <div className="switch narrow-only" role="group" aria-label="Section">
        {([['activity', 'Activity'], ['details', 'Details'], ['linked', 'Linked']] as const).map(([key, label]) => <button key={key} aria-pressed={tab === key} onClick={() => setTab(key)}>{label}</button>)}
      </div>
      <div className="record" data-tab={tab}>
        <Details type={type} record={data} editable={editable} save={save} />
        <div className="activity">
          {!data.archived_at && <LogForm path={path} onSaved={timeline.reload} />}
          {timeline.error && <Notice>{timeline.error}</Notice>}
          {timeline.data && <Timeline type={type} {...timeline.data} reload={timeline.reload} />}
        </div>
        <Links type={type} record={data} links={links.data ?? []} editable={editable} reload={links.reload} />
      </div>
    </>
  );
}

function StageBar({ type, record, editable, save }: { type: TypeInfo; record: FullRecord; editable: boolean; save: (body: object) => Promise<boolean> }) {
  const meta = useMeta();
  const { stage: find } = useFormat();
  const current = find(record.stage_id);
  const here = useRef<HTMLLIElement>(null);
  useEffect(() => { const item = here.current; if (item) item.parentElement!.scrollLeft = item.offsetLeft - item.parentElement!.offsetLeft - 40; }, [record.stage_id]);
  const pipeline = meta.pipelines.find((p) => p.object_type_id === type.id && p.id === current?.pipeline_id);
  if (!pipeline) return null;
  return (
    <ol className="stages">{pipeline.stages.map((s, i) => {
      const time = record.stage_times.find((t) => t.stage_id === s.id);
      return (
        <li key={s.id} ref={s.id === record.stage_id ? here : undefined} className={`${s.state}${i < pipeline.stages.findIndex((x) => x.id === record.stage_id) && s.state === 'open' ? ' passed' : ''}`}>
          <button disabled={!editable} aria-current={s.id === record.stage_id ? 'step' : undefined} onClick={() => s.id !== record.stage_id && void save(moveBody(current, s))}>
            {s.name}<small>{time ? duration(time.seconds) : '\u00a0'}</small>
          </button>
        </li>
      );
    })}</ol>
  );
}

function Details({ type, record, editable, save }: { type: TypeInfo; record: FullRecord; editable: boolean; save: (body: object) => Promise<boolean> }) {
  const meta = useMeta();
  const { value, user } = useFormat();
  const [editing, setEditing] = useState<{ key: string; value: Value } | null>(null);
  const show = (p: Property) => {
    const raw = record.properties[p.key];
    const text = value(p, raw);
    if (!text) return null;
    if (p.type === 'email') return <a href={`mailto:${text}`}>{text}</a>;
    if (p.type === 'phone') return <a href={`tel:${text.replace(/[^\d+]/g, '')}`}>{text}</a>;
    if (p.type === 'url') return <a href={text} target="_blank" rel="noreferrer">{text}</a>;
    return text;
  };
  return (
    <section className="details" aria-label="Details">
      <h2>Details</h2>
      <Field label="Owner">{(id) => editable
        ? <UserSelect id={id} users={meta.users} value={record.owner_id} onChange={(ownerId) => void save({ ownerId })} />
        : <output id={id}>{user(record.owner_id)}</output>}</Field>
      <dl>{type.properties.filter((p) => !p.archived).map((p) => (
        <div key={p.id}>
          <dt>{p.label}</dt>
          <dd>{editing?.key === p.key ? (
            <form onKeyDown={(e) => { if (e.key === 'Escape') setEditing(null); }}
              onSubmit={onSubmit(async () => { if (await save({ properties: { [p.key]: editing.value } })) setEditing(null); })}>
              <div role="group" aria-label={p.label}><ValueInput property={p} autoFocus value={editing.value} onChange={(v) => setEditing({ key: p.key, value: v })} /></div>
              <button className="primary">Save</button><button type="button" onClick={() => setEditing(null)}>Cancel</button>
            </form>
          ) : <><span className="value">{show(p) ?? <span className="muted">Not set</span>}</span>
            {editable && <button className="quiet icon" title={`Edit ${p.label}`} aria-label={`Edit ${p.label}`} onClick={() => setEditing({ key: p.key, value: record.properties[p.key] ?? null })}><Pencil /></button>}</>}</dd>
        </div>
      ))}</dl>
      <p className="muted">Added {moment(record.created_at)} by {user(record.created_by)}{record.source === 'import' ? ' from an import' : ''}</p>
    </section>
  );
}

const kinds = [['note', 'Note', NotebookPen], ['call', 'Call', Phone], ['email', 'Email', Mail], ['meeting', 'Meeting', CalendarDays], ['task', 'Task', ListChecks]] as const;

function LogForm({ path, onSaved }: { path: string; onSaved: () => Promise<void> }) {
  const meta = useMeta();
  const [kind, setKind] = useState<string>('note');
  const blank = { subject: '', body: '', dueOn: '', assigneeId: meta.me.id as string | null };
  const [form, setForm] = useState(blank);
  const { busy, error, run } = useAction();
  const task = kind === 'task';
  return (
    <form className="log" onSubmit={onSubmit(async () => {
      if (await run(async () => { await api('POST', `${path}/activities`, { kind, ...form }); await onSaved(); })) setForm(blank);
    })}>
      <div className="tabs" role="group" aria-label="What to log">
        {kinds.map(([key, label, Icon]) => <button type="button" key={key} aria-pressed={kind === key} onClick={() => setKind(key)}><Icon />{label}</button>)}
      </div>
      {kind !== 'note' && <input aria-label={task ? 'Task title' : 'Subject'} placeholder={task ? 'What needs doing?' : 'Subject'} value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} />}
      <textarea aria-label="Notes" rows={3} placeholder={task ? 'Details (optional)' : kind === 'note' ? 'Write a note' : 'What was said?'} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} />
      {task && (
        <div className="pair">
          <Field label="Due">{(id) => <input id={id} type="date" value={form.dueOn} onChange={(e) => setForm({ ...form, dueOn: e.target.value })} />}</Field>
          <Field label="Assigned to">{(id) => <UserSelect id={id} users={meta.users} value={form.assigneeId} onChange={(assigneeId) => setForm({ ...form, assigneeId })} />}</Field>
        </div>
      )}
      {error && <Notice>{error.message}</Notice>}
      <button className="primary" disabled={busy}>{task ? 'Add task' : `Log ${kind}`}</button>
      {kind === 'email' && <p className="hint">This records an email you already sent. It does not send one.</p>}
    </form>
  );
}

function KindIcon({ kind }: { kind: string }) {
  const Icon = kinds.find(([k]) => k === kind)?.[2] ?? NotebookPen;
  return <span className="kind" aria-hidden="true"><Icon /></span>;
}

function Timeline({ type, activities, changes, reload }: { type: TypeInfo; activities: Activity[]; changes: Change[]; reload: () => Promise<void> }) {
  const meta = useMeta();
  const { user, value } = useFormat();
  const [showChanges, setShowChanges] = useState(true);
  const { busy, error, run } = useAction();
  const items = [
    ...activities.map((a) => ({ at: a.at, activity: a, change: null })),
    ...(showChanges ? changes.map((c) => ({ at: c.at, activity: null, change: c })) : []),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const describe = (c: Change) => {
    const text = (v: Value) => {
      const property = type.properties.find((p) => p.key === c.field);
      return v === null ? 'nothing' : property ? value(property, v) : String(v);
    };
    if (c.field === '_created') return 'created this record';
    if (c.field === '_archived') return c.new_value ? 'archived this record' : 'restored this record';
    const label = c.field === '_stage' ? 'the stage' : c.field === '_owner' ? 'the owner' : type.properties.find((p) => p.key === c.field)?.label ?? c.field;
    return c.old_value === null ? `set ${label} to ${text(c.new_value)}` : `changed ${label} from ${text(c.old_value)} to ${text(c.new_value)}`;
  };
  return (
    <section aria-label="Timeline">
      <header className="section"><h2>Timeline</h2><label className="inline"><input type="checkbox" checked={showChanges} onChange={(e) => setShowChanges(e.target.checked)} />Show field changes</label></header>
      {error && <Notice>{error.message}</Notice>}
      {!items.length && <p className="empty">Nothing logged yet.</p>}
      <ol className="timeline">{items.map(({ activity: a, change: c }) => a ? (
        <li key={a.id} className="entry"><KindIcon kind={a.kind} />
          <div className="meta"><strong>{kinds.find(([k]) => k === a.kind)?.[1]}</strong> <span className="muted">{user(a.author_id)}, {moment(a.at)}</span>
            {(meta.me.isAdmin || a.author_id === meta.me.id) && (
              <button className="quiet icon" title="Delete" aria-label={`Delete this ${a.kind}`} disabled={busy} onClick={() => { if (confirm('Delete this entry? This cannot be undone.')) void run(async () => { await api('DELETE', `/activities/${a.id}`); await reload(); }); }}><Trash2 /></button>
            )}</div>
          {a.kind === 'task' ? (
            <label className="task">
              <input type="checkbox" checked={!!a.done_at} disabled={busy || !(meta.me.isAdmin || [a.author_id, a.assignee_id].includes(meta.me.id))}
                onChange={(e) => { const done = e.target.checked; void run(async () => { await api('PATCH', `/activities/${a.id}`, { done }); await reload(); }); }} />
              <span>{a.subject}</span>
              <span className={!a.done_at && a.due_on && a.due_on < today() ? 'late' : 'muted'}>{user(a.assignee_id)}{a.due_on ? `, due ${day(a.due_on)}` : ''}</span>
            </label>
          ) : a.subject && <h3>{a.subject}</h3>}
          {a.body && <p className="body">{a.body}</p>}
        </li>
      ) : (
        <li key={`c${c!.id}`} className="change">{user(c!.user_id)} {describe(c!)} <span className="muted">{moment(c!.at)}{c!.source === 'import' ? ', from an import' : ''}</span></li>
      ))}</ol>
    </section>
  );
}

function Links({ type, record, links, editable, reload }: { type: TypeInfo; record: FullRecord; links: Linked[]; editable: boolean; reload: () => Promise<void> }) {
  const meta = useMeta();
  const { value } = useFormat();
  const { busy, error, run } = useAction();
  const [adding, setAdding] = useState<{ link: LinkType; outgoing: boolean; create: boolean } | null>(null);
  const path = `/records/${type.key}/${record.id}/links`;
  const groups = meta.linkTypes.flatMap((link) => [
    ...(link.from_type_id === type.id ? [{ link, outgoing: true, label: link.label, other: link.to_type_id }] : []),
    ...(link.to_type_id === type.id ? [{ link, outgoing: false, label: link.inverse_label, other: link.from_type_id }] : []),
  ]);
  const connect = (otherId: string) => api('POST', path, { linkTypeId: adding!.link.id, outgoing: adding!.outgoing, otherId });
  const otherType = adding && meta.types.find((t) => t.id === (adding.outgoing ? adding.link.to_type_id : adding.link.from_type_id))!;
  return (
    <aside aria-label="Linked records">
      {error && <Notice>{error.message}</Notice>}
      {groups.map(({ link, outgoing, label, other }) => {
        const target = meta.types.find((t) => t.id === other)!;
        const items = links.filter((l) => l.link_type_id === link.id && l.outgoing === outgoing);
        if (meta.can[target.key].view === 'none') return null;
        return (
          <section key={`${link.id}${outgoing}`}>
            <h2>{label}</h2>
            {!items.length && <p className="empty">None yet</p>}
            <ul className="rows">{items.map((l) => (
              <li key={l.link_id}>
                <div>
                  <Link to={`/${l.type}/${l.id}`}>{l.name}</Link>
                  {l.stage_id && <StageTag id={l.stage_id} />}
                  <span className="muted">{[
                    l.is_primary && items.length > 1 && 'Main',
                    ...target.properties.filter((p) => ['amount', 'job_title', 'domain'].includes(p.key)).map((p) => value(p, l.properties[p.key])),
                  ].filter(Boolean).join(', ')}</span>
                </div>
                {editable && <div className="actions">
                  {link.has_primary && outgoing && !l.is_primary && <button className="quiet" disabled={busy} onClick={() => void run(async () => { await api('POST', `${path}/${l.link_id}/primary`); await reload(); })}>Make main</button>}
                  <button className="quiet icon" title="Unlink" disabled={busy} aria-label={`Unlink ${l.name}`} onClick={() => void run(async () => { await api('DELETE', `${path}/${l.link_id}`); await reload(); })}><Unlink /></button>
                </div>}
              </li>
            ))}</ul>
            {editable && <div className="actions">
              <button onClick={() => setAdding({ link, outgoing, create: false })}><Link2 />Link existing</button>
              {meta.can[target.key].create && <button onClick={() => setAdding({ link, outgoing, create: true })}><Plus />Add new</button>}
            </div>}
          </section>
        );
      })}
      {adding && otherType && (adding.create
        ? <CreateDialog type={otherType} onClose={() => setAdding(null)} linkTo={connect} onCreated={reload} />
        : <Picker type={otherType} exclude={[record.id, ...links.filter((l) => l.link_type_id === adding.link.id).map((l) => l.id)]} onClose={() => setAdding(null)} onPick={async (id) => { await connect(id); await reload(); }} />)}
    </aside>
  );
}

function Picker({ type, exclude, onClose, onPick }: { type: TypeInfo; exclude: string[]; onClose: () => void; onPick: (id: string) => Promise<void> }) {
  const [search, setSearch] = useState('');
  const { data, error: loadError } = useData<{ rows: Row[] }>(`/records/${type.key}?${new URLSearchParams({ search })}`);
  const { busy, error, run } = useAction();
  const rows = data?.rows.filter((r) => !exclude.includes(r.id)).slice(0, 10) ?? [];
  return (
    <Dialog title={`Link a ${type.singular.toLowerCase()}`} onClose={onClose}>
      <input type="search" autoFocus aria-label={`Search ${type.plural.toLowerCase()}`} placeholder={`Search ${type.plural.toLowerCase()}`} value={search} onChange={(e) => setSearch(e.target.value)} />
      {(error || loadError) && <Notice>{error?.message ?? loadError}</Notice>}
      {data && !rows.length && <p className="empty">Nothing to link{search ? ' matches that search' : ''}.</p>}
      <ul className="rows">{rows.map((r) => (
        <li key={r.id}><button className="pick" disabled={busy} onClick={async () => { if (await run(() => onPick(r.id))) onClose(); }}>{r.name}<span className="muted">{String(r.properties.email ?? r.properties.domain ?? '')}</span></button></li>
      ))}</ul>
    </Dialog>
  );
}
