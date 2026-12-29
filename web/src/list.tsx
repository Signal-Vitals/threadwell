import { Archive, ArchiveRestore, Download, Ellipsis, ListFilter, Search, Upload, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom';
import { api, useData } from './api.ts';
import { EditCell, moveInTable } from './cell.tsx';
import { LedgerPage, type Grouping } from './ledger.tsx';
import { lately, moment, useFormat, useMeta, useNarrow, type Property, type TypeInfo, type Value } from './meta.tsx';
import { Loading, Menu, Notice, onSubmit, StageTag, UserSelect, ValueInput } from './ui.tsx';

export interface Filter { field: string; op: string; value?: Value }
export interface Row {
  id: string; name: string; owner_id: string | null; stage_id: string | null; properties: Record<string, Value>;
  updated_at: string; can_edit?: boolean; primary: { id: string; name: string; type: string }[];
}

const opLabels: Record<string, string> = {
  is: 'is', is_not: 'is not', contains: 'contains', more: 'is more than', less: 'is less than', empty: 'is empty', filled: 'is filled in',
};
function opsFor(field: string, property?: Property) {
  if (field === 'owner' || field === 'stage') return ['is', 'is_not', 'empty', 'filled'];
  switch (property?.type) {
    case 'number': case 'currency': case 'date': return ['is', 'more', 'less', 'is_not', 'empty', 'filled'];
    case 'select': case 'multiselect': case 'boolean': return ['is', 'is_not', 'empty', 'filled'];
    default: return ['contains', 'is', 'is_not', 'empty', 'filled'];
  }
}
const readFilters = (text: string | null): Filter[] => { try { const f = JSON.parse(text || '[]'); return Array.isArray(f) ? f : []; } catch { return []; } };

/** Filters, and optionally a search box, kept in the address so a view can be bookmarked, shared or exported. */
export function Toolbar({ type, searchable, children }: { type: TypeInfo; searchable?: boolean; children?: ReactNode }) {
  const meta = useMeta();
  const { user, stage, value: show } = useFormat();
  const [params, setParams] = useSearchParams();
  const filters = readFilters(params.get('filters'));
  const [search, setSearch] = useState(params.get('search') ?? '');
  const [draft, setDraft] = useState<Filter | null>(null);
  const properties = type.properties.filter((p) => !p.archived);

  const change = (updates: Record<string, string | null>) => setParams((current) => {
    const next = new URLSearchParams(current);
    for (const [key, value] of Object.entries({ page: null, ...updates })) if (value) next.set(key, value); else next.delete(key);
    return next;
  }, { replace: true });
  useEffect(() => {
    if (search === (params.get('search') ?? '')) return;
    const timer = setTimeout(() => change({ search }), 250);
    return () => clearTimeout(timer);
  });
  const save = (next: Filter[]) => change({ filters: next.length ? JSON.stringify(next) : null });
  const describe = (f: Filter) => {
    const property = properties.find((p) => p.key === f.field);
    const label = f.field === 'owner' ? 'Owner' : f.field === 'stage' ? 'Stage' : property?.label ?? f.field;
    const text = f.op === 'empty' || f.op === 'filled' ? '' : f.field === 'owner' ? user(String(f.value)) : f.field === 'stage' ? stage(String(f.value))?.name
      : property && f.op !== 'contains' ? show(property, property.type === 'boolean' ? String(f.value) === 'true' : f.value) : String(f.value);
    return `${label} ${opLabels[f.op] ?? f.op} ${text ?? ''}`.trim();
  };
  const property = draft && properties.find((p) => p.key === draft.field);
  const needsValue = draft && !['empty', 'filled'].includes(draft.op);
  return (
    <div className="toolbar">
      {searchable && <div className="search"><Search /><input type="search" aria-label={`Search ${type.plural.toLowerCase()}`} placeholder={`Search ${type.plural.toLowerCase()}`} value={search} onChange={(e) => setSearch(e.target.value)} /></div>}
      {(filters.length > 0 || (!searchable && search)) && (
        <div className="chips">
          {!searchable && search && <button className="chip" onClick={() => setSearch('')} aria-label={`Remove search: ${search}`}>Matches “{search}”<X /></button>}
          {filters.map((f, i) => (
            <button key={i} className="chip" onClick={() => save(filters.filter((_, j) => j !== i))} aria-label={`Remove filter: ${describe(f)}`}>{describe(f)}<X /></button>
          ))}
        </div>
      )}
      {!draft ? <button className="add-filter" onClick={() => setDraft({ field: 'owner', op: 'is', value: null })}><ListFilter />Add filter</button> : (
        <form className="filter" onSubmit={onSubmit(() => {
          if (needsValue && (draft.value === null || draft.value === '' || draft.value === undefined)) return;
          save([...filters, draft]);
          setDraft(null);
        })}>
          <select aria-label="Field" autoFocus value={draft.field} onChange={(e) => {
            const field = e.target.value;
            setDraft({ field, op: opsFor(field, properties.find((p) => p.key === field))[0], value: null });
          }}>
            <option value="owner">Owner</option>
            {type.has_pipeline && <option value="stage">Stage</option>}
            {properties.map((p) => <option key={p.id} value={p.key}>{p.label}</option>)}
          </select>
          <select aria-label="Condition" value={draft.op} onChange={(e) => setDraft({ ...draft, op: e.target.value })}>
            {opsFor(draft.field, property ?? undefined).map((op) => <option key={op} value={op}>{opLabels[op]}</option>)}
          </select>
          {needsValue && draft.field === 'owner' && <span><UserSelect users={meta.users} empty="Choose a person" value={(draft.value as string) ?? null} onChange={(value) => setDraft({ ...draft, value })} /></span>}
          {needsValue && draft.field === 'stage' && (
            <select aria-label="Stage" value={(draft.value as string) ?? ''} onChange={(e) => setDraft({ ...draft, value: e.target.value })}>
              <option value="">Choose a stage</option>
              {meta.pipelines.filter((p) => p.object_type_id === type.id).map((p) => <optgroup key={p.id} label={p.name}>{p.stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</optgroup>)}
            </select>
          )}
          {needsValue && property && <span><ValueInput property={draft.op === 'contains' ? { ...property, type: 'text' } : property} value={draft.value ?? null} onChange={(value) => setDraft({ ...draft, value })} /></span>}
          <button className="primary">Apply</button><button type="button" onClick={() => setDraft(null)}>Cancel</button>
        </form>
      )}
      {children}
    </div>
  );
}

/** Switches between the ledger's groupings and the board, carrying the search and filters across. */
export function ViewSwitch({ type, view }: { type: TypeInfo; view?: Grouping | 'board' }) {
  const [params] = useSearchParams();
  const link = (key: Grouping | 'board', label: string) => {
    const kept = new URLSearchParams([...params].filter(([k]) => ['search', 'filters', 'pipeline'].includes(k)));
    if (key === 'month' || key === 'owner') kept.set('by', key);
    return <Link to={`/${type.key}${key === 'board' ? '/board' : ''}?${kept}`} aria-current={view === key ? 'page' : undefined}>{label}</Link>;
  };
  return <div className="switch" role="group" aria-label="View">{link('stage', 'By stage')}{link('month', 'By month')}{link('owner', 'By owner')}{link('board', 'Board')}</div>;
}

const defaultColumns: Record<string, string[]> = {
  contact: ['email', 'phone', 'lifecycle'], company: ['domain', 'industry', 'lifecycle', 'city'], deal: ['amount', 'close_date', 'priority'],
};

export function ListPage() {
  const meta = useMeta();
  const type = meta.types.find((t) => t.key === useParams().type);
  const [params] = useSearchParams();
  if (!type) return <Navigate to="/" replace />;
  if (type.has_pipeline && params.get('view') !== 'all' && params.get('archived') !== 'true') return <LedgerPage key={type.key} type={type} />;
  return <List key={type.key} type={type} />;
}

function List({ type }: { type: TypeInfo }) {
  const meta = useMeta();
  const { user, value } = useFormat();
  const narrow = useNarrow();
  const [params, setParams] = useSearchParams();
  const query = new URLSearchParams([...params].filter(([key]) => !['new', 'pipeline', 'view', 'by'].includes(key))).toString();
  const { data, error, loading, reload } = useData<{ rows: Row[]; total: number; page: number; pageSize: number }>(`/records/${type.key}?${query}`);
  const archived = params.get('archived') === 'true';
  const columns = (defaultColumns[type.key] ?? type.properties.slice(0, 4).map((p) => p.key))
    .map((key) => type.properties.find((p) => p.key === key)).filter((p): p is Property => !!p);
  const custom = type.properties.filter((p) => !p.is_builtin && !p.archived).slice(0, 2);
  const shown = [...columns, ...custom];
  const set = (key: string, next: string | null) => setParams((current) => {
    const copy = new URLSearchParams(current);
    if (key !== 'page') copy.delete('page');
    if (next) copy.set(key, next); else copy.delete(key);
    return copy;
  });
  const sort = params.get('sort') ?? '';
  const header = (key: string, label: string, numeric = false) => {
    const direction = sort === key ? 'ascending' : sort === `-${key}` ? 'descending' : undefined;
    return (
      <th key={key} aria-sort={direction} className={numeric ? 'number' : undefined}>
        <button className="sort" onClick={() => set('sort', direction === 'ascending' ? `-${key}` : key)}>{label}{direction && <span aria-hidden="true">{direction === 'ascending' ? ' ↑' : ' ↓'}</span>}</button>
      </th>
    );
  };
  const editable = (r: Row) => !!r.can_edit && !narrow;
  const patch = async (r: Row, body: object) => { await api('PATCH', `/records/${type.key}/${r.id}`, body); await reload(); };
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const filtered = !!(params.get('search') || params.get('filters'));
  const hasPrimary = meta.linkTypes.some((l) => l.from_type_id === type.id && l.has_primary && l.from_type_id !== l.to_type_id);
  return (
    <>
      <header className="page">
        <h1>{archived ? `Archived ${type.plural.toLowerCase()}` : type.has_pipeline ? `All ${type.plural.toLowerCase()}` : type.plural}</h1>
        <Toolbar type={type} searchable>
          {/* Phones have no column headings to tap, so they sort from here. */}
          <select className="narrow-only" aria-label="Sort by" value={sort} onChange={(e) => set('sort', e.target.value || null)}>
            <option value="">Newest first</option><option value="_name">Name</option><option value="-_updated">Last changed</option>
            {shown.map((p) => [<option key={p.key} value={p.key}>{p.label}, low to high</option>, <option key={`-${p.key}`} value={`-${p.key}`}>{p.label}, high to low</option>])}
            {['_updated', '-_name'].includes(sort) && <option value={sort}>{sort === '-_name' ? 'Name, Z to A' : 'Oldest change'}</option>}
          </select>
        </Toolbar>
        <Menu label="More actions" icon={<Ellipsis />}>
          {meta.can[type.key].create && <Link to={`/${type.key}/import`}><Upload />Import</Link>}
          <a href={`/api/export/${type.key}?${query}`}><Download />Export</a>
          <button onClick={() => set('archived', archived ? null : 'true')}>{archived ? <ArchiveRestore /> : <Archive />}{archived ? 'Back to active' : 'Archived'}</button>
        </Menu>
        {type.has_pipeline && !archived && <ViewSwitch type={type} />}
      </header>
      {error && <Notice>{error}</Notice>}
      {!data && !error && <Loading rows={8} />}
      {data && (data.total === 0 ? (
        <p className="blank">{filtered ? 'Nothing matches this search. Remove a filter or change the search.' : archived ? 'Nothing is archived.'
          : <>No {type.plural.toLowerCase()} yet.{meta.can[type.key].create && <> <Link to={`/${type.key}?new=1`}>Add one</Link>, or <Link to={`/${type.key}/import`}>import a CSV file</Link>.</>}</>}</p>
      ) : (
        <>
          <div className="scroll" aria-busy={loading}>
            <table className="list" onKeyDown={moveInTable}>
              <thead><tr>
                {header('_name', 'Name')}
                {hasPrimary && <th>Company</th>}
                {type.has_pipeline && <th>Stage</th>}
                {shown.map((p) => header(p.key, p.label, p.type === 'number' || p.type === 'currency'))}
                <th>Owner</th>{header('_updated', 'Last changed')}
              </tr></thead>
              <tbody>{data.rows.map((r) => (
                <tr key={r.id}>
                  <th scope="row"><Link to={`/${type.key}/${r.id}`}>{r.name}</Link></th>
                  {hasPrimary && <td className="company">{r.primary.filter((p) => p.type === 'company').map((p) => <Link key={p.id} to={`/company/${p.id}`}>{p.name}</Link>)}</td>}
                  {type.has_pipeline && <td><StageTag id={r.stage_id} /></td>}
                  {shown.map((p) => {
                    const text = value(p, r.properties[p.key]);
                    const className = p.type === 'number' || p.type === 'currency' ? 'number' : '';
                    if (!editable(r)) return <td key={p.id} className={className} title={text || undefined}>{text}</td>;
                    return (
                      <EditCell key={p.id} label={`${p.label}, ${r.name}`} text={text} className={className} value={r.properties[p.key] ?? null}
                        editor={(v, onChange) => <ValueInput property={p} value={v} onChange={onChange} />} onSave={(v) => patch(r, { properties: { [p.key]: v } })} />
                    );
                  })}
                  {editable(r) ? (
                    <EditCell label={`Owner, ${r.name}`} text={user(r.owner_id)} value={r.owner_id}
                      editor={(v, onChange) => <UserSelect users={meta.users} value={v as string | null} onChange={onChange} />} onSave={(ownerId) => patch(r, { ownerId })} />
                  ) : <td className="owner">{user(r.owner_id)}</td>}<td className="muted changed" title={moment(r.updated_at)}>{lately(r.updated_at)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <footer className="pager">
            <span className="muted">{data.total.toLocaleString()} {(data.total === 1 ? type.singular : type.plural).toLowerCase()}</span>
            {pages > 1 && <>
              <button disabled={data.page <= 1} onClick={() => set('page', String(data.page - 1))}>Previous</button>
              <span>Page {data.page} of {pages}</span>
              <button disabled={data.page >= pages} onClick={() => set('page', String(data.page + 1))}>Next</button>
            </>}
          </footer>
        </>
      ))}
    </>
  );
}
