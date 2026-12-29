import { Archive, Download, Ellipsis, Table2, Upload } from 'lucide-react';
import { useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, useData } from './api.ts';
import { moveBody } from './board.tsx';
import { EditCell, moveInTable } from './cell.tsx';
import { Toolbar, ViewSwitch, type Row } from './list.tsx';
import { ago, daysLate, monthName, shortDay, useFormat, useMeta, useNarrow, type Property, type TypeInfo, type Value } from './meta.tsx';
import { Loading, Menu, Notice, ValueInput } from './ui.tsx';

interface LedgerRow extends Row {
  contact: { id: string; name: string } | null;
  next_task: { subject: string; due_on: string | null } | null;
  last_contact: string | null;
}
interface Ledger { rows: LedgerRow[]; total: number; won: { count: number; amount: number } }
export type Grouping = 'stage' | 'month' | 'owner';

/** Open deals as one table, grouped, totalled and edited in place. */
export function LedgerPage({ type }: { type: TypeInfo }) {
  const meta = useMeta();
  const { money, stage: findStage, user } = useFormat();
  const [params, setParams] = useSearchParams();
  const narrow = useNarrow();
  const pipelines = meta.pipelines.filter((p) => p.object_type_id === type.id);
  const pipeline = pipelines.find((p) => p.id === params.get('pipeline')) ?? pipelines[0];
  const query = new URLSearchParams([...params].filter(([key]) => key === 'search' || key === 'filters'));
  const { data, error, loading, reload } = useData<Ledger>(pipeline ? `/ledger/${type.key}/${pipeline.id}?${query}` : null);
  const by = (['month', 'owner'] as const).find((g) => g === params.get('by')) ?? 'stage';
  const sort = params.get('sort') ?? '';
  const plural = type.plural.toLowerCase();

  const amount = (r: LedgerRow) => Number(r.properties.amount ?? 0);
  const chance = (r: LedgerRow) => findStage(r.stage_id)?.probability ?? 0;
  const likely = (r: LedgerRow) => (amount(r) * chance(r)) / 100;
  const company = (r: LedgerRow) => r.primary.find((p) => p.type === 'company');
  const text = (r: LedgerRow, key: string) => (r.properties[key] == null ? '' : String(r.properties[key]));
  const sum = (rows: LedgerRow[], of: (r: LedgerRow) => number) => rows.reduce((total, r) => total + of(r), 0);

  const groups = useMemo(() => {
    const sorts: Record<string, (r: LedgerRow) => string | number> = {
      name: (r) => r.name.toLowerCase(), company: (r) => company(r)?.name.toLowerCase() ?? '', contact: (r) => r.contact?.name.toLowerCase() ?? '',
      amount, chance, likely, closes: (r) => text(r, 'close_date'), contacted: (r) => r.last_contact ?? '',
    };
    const value = sorts[sort.replace(/^-/, '')];
    const direction = sort.startsWith('-') ? -1 : 1;
    // Rows arrive by closing date. Empty values stay last in either direction.
    const sorted = !value ? data?.rows ?? [] : [...data?.rows ?? []].sort((a, b) => {
      const [x, y] = [value(a), value(b)];
      if (x === y) return 0;
      if (x === '' || y === '') return x === '' ? 1 : -1;
      return (x < y ? -1 : 1) * direction;
    });
    const keyOf = (r: LedgerRow) => (by === 'stage' ? r.stage_id : by === 'owner' ? r.owner_id : text(r, 'close_date').slice(0, 7)) ?? '';
    const found = new Map<string, LedgerRow[]>();
    for (const row of sorted) found.set(keyOf(row), [...found.get(keyOf(row)) ?? [], row]);
    const title = (key: string) => (by === 'stage' ? findStage(key)?.name ?? '' : by === 'owner' ? (key ? user(key) : 'No owner') : key ? monthName(key) : 'No closing date');
    const stages = pipeline?.stages.map((s) => s.id) ?? [];
    return [...found].map(([key, rows]) => ({ key, title: title(key), rows })).sort((a, b) => (
      by === 'stage' ? stages.indexOf(b.key) - stages.indexOf(a.key)
        : !a.key || !b.key ? (a.key ? -1 : 1)
          : by === 'owner' ? a.title.localeCompare(b.title) : a.key.localeCompare(b.key)));
  }, [data, by, sort, meta]);

  if (!pipeline) return <><header className="page"><h1>Open {plural}</h1></header><p className="blank">There is no pipeline yet. An administrator can add one in Settings.</p></>;

  const set = (key: string, next: string | null) => setParams((current) => {
    const copy = new URLSearchParams(current);
    if (next) copy.set(key, next); else copy.delete(key);
    return copy;
  }, { replace: true });
  const header = (key: string, label: string, className = '') => {
    const direction = sort === key ? 'ascending' : sort === `-${key}` ? 'descending' : undefined;
    return (
      <th key={key} aria-sort={direction} className={className}>
        <button className="sort" onClick={() => set('sort', direction === 'ascending' ? `-${key}` : key)}>{label}{direction && <span aria-hidden="true">{direction === 'ascending' ? ' ↑' : ' ↓'}</span>}</button>
      </th>
    );
  };
  const patch = async (r: LedgerRow, body: object) => { await api('PATCH', `/records/${type.key}/${r.id}`, body); await reload(); };
  const property = (key: string): Property | undefined => type.properties.find((p) => p.key === key && !p.archived);
  const field = (r: LedgerRow, key: string, label: string, shown: string, className = '', children?: React.ReactNode) => {
    const p = property(key);
    if (!p || !r.can_edit || narrow) return <td className={className} title={shown || undefined}>{children ?? shown}</td>;
    return (
      <EditCell label={`${label}, ${r.name}`} text={shown} className={className} value={r.properties[key] ?? null}
        editor={(value, onChange) => <ValueInput property={p} value={value} onChange={onChange} />}
        onSave={(value: Value) => patch(r, { properties: { [key]: value } })}>{children}</EditCell>
    );
  };
  const filtered = !!(params.get('search') || params.get('filters'));
  const rows = data?.rows ?? [];
  const canCreate = meta.can[type.key].create;
  const canEdit = !narrow && rows.some((r) => r.can_edit);

  return (
    <>
      <header className="page">
        <h1>Open {plural}</h1>
        {pipelines.length > 1 && (
          <select aria-label="Pipeline" value={pipeline.id} onChange={(e) => set('pipeline', e.target.value)}>
            {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
        <Toolbar type={type} />
        <Menu label="More actions" icon={<Ellipsis />}>
          <Link to={`/${type.key}?view=all`}><Table2 />All {plural}, with won and lost</Link>
          {canCreate && <Link to={`/${type.key}/import`}><Upload />Import</Link>}
          <a href={`/api/export/${type.key}?${query}`}><Download />Export</a>
          <Link to={`/${type.key}?archived=true`}><Archive />Archived</Link>
        </Menu>
        <ViewSwitch type={type} view={by} />
      </header>
      {error && <Notice>{error}</Notice>}
      {!data && !error && <Loading rows={8} />}
      {data && rows.length === 0 && (
        <p className="blank">{filtered ? 'Nothing matches. Remove a filter to see more.'
          : <>No open {plural} yet.{canCreate && <> <Link to={`/${type.key}?new=1`}>Add one</Link>, or <Link to={`/${type.key}/import`}>import a CSV file</Link>.</>}</>}</p>
      )}
      {rows.length > 0 && (
        <table className="ledger" aria-busy={loading} onKeyDown={moveInTable}>
          <thead><tr>
            {header('name', type.singular)}{header('company', 'Company')}{header('contact', 'Contact', 'over-1200')}
            {header('amount', 'Amount', 'number')}
            {by === 'stage' ? header('chance', 'Chance', 'number over-900') : header('chance', 'Stage')}
            {header('likely', 'Likely', 'number over-1200')}{header('closes', 'Closes')}<th>Next step</th>{header('contacted', 'Last contact', 'over-900')}
          </tr></thead>
          {groups.map((group) => (
            <tbody key={group.key}>
              <tr className="group">
                <th scope="rowgroup">{group.title} <span>{group.rows.length}</span></th><td /><td className="over-1200" />
                <td className="number amount">{money(sum(group.rows, amount))}</td>
                {by === 'stage' ? <td className="number over-900">{chance(group.rows[0])}%</td> : <td />}
                <td className="number over-1200">{money(Math.round(sum(group.rows, likely)))}</td><td /><td /><td className="over-900" />
              </tr>
              {group.rows.map((r) => {
                const at = company(r);
                const stage = findStage(r.stage_id)!;
                const closes = text(r, 'close_date');
                const wrote = text(r, 'next_step');
                const late = daysLate(r.next_task?.due_on);
                const lateText = late > 0 ? `${wrote ? ', task ' : ', '}${late} day${late === 1 ? '' : 's'} late` : '';
                const next = (wrote || r.next_task?.subject || '') + lateText;
                const chanceText = by === 'stage' ? `${stage.probability}%` : `${stage.name}, ${stage.probability}%`;
                const chanceClass = by === 'stage' ? 'number over-900' : 'stage-cell';
                return (
                  <tr key={r.id}>
                    <th scope="row"><Link to={`/${type.key}/${r.id}`} title={r.name}>{r.name}</Link></th>
                    <td className="company">{at && (narrow ? at.name : <Link to={`/company/${at.id}`}>{at.name}</Link>)}</td>
                    <td className="over-1200">{r.contact && <Link to={`/contact/${r.contact.id}`}>{r.contact.name}</Link>}</td>
                    {field(r, 'amount', 'Amount', r.properties.amount == null ? '' : money(amount(r)), 'number amount')}
                    {r.can_edit && !narrow ? (
                      <EditCell label={`Stage, ${r.name}`} text={by === 'stage' ? `${stage.name}, ${chanceText}` : chanceText} className={chanceClass} value={r.stage_id}
                        editor={(value, onChange) => (
                          <select aria-label="Stage" value={String(value)} onChange={(e) => onChange(e.target.value)}>
                            {pipeline.stages.map((s) => <option key={s.id} value={s.id}>{s.name}{s.state === 'open' ? `, ${s.probability}%` : ''}</option>)}
                          </select>
                        )}
                        onSave={(id) => patch(r, moveBody(stage, findStage(String(id))!))}>{chanceText}</EditCell>
                    ) : <td className={chanceClass}>{chanceText}</td>}
                    <td className="number over-1200">{r.properties.amount == null ? '' : money(Math.round(likely(r)))}</td>
                    {field(r, 'close_date', 'Closes', closes && shortDay(closes), 'closes', closes ? <span className={daysLate(closes) > 0 ? 'late' : undefined}>{shortDay(closes)}</span> : undefined)}
                    {field(r, 'next_step', 'Next step', next, late > 0 ? 'next is-late' : 'next', <span className={late > 0 ? 'late' : undefined}>{next}</span>)}
                    <td className="over-900">{r.last_contact ? ago(r.last_contact) : <span className="muted">None yet</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          ))}
        </table>
      )}
      {data && data.total > rows.length && <p className="aside">Showing the first {rows.length.toLocaleString()} of {data.total.toLocaleString()} by closing date. The totals cover only these. Add a filter to narrow them down.</p>}
      {data && (
        <section className="totals" aria-label="Totals">
          <span><strong>{money(sum(rows, amount))}</strong> {data.total > rows.length ? `first ${rows.length.toLocaleString()} of ${data.total.toLocaleString()}` : rows.length.toLocaleString()} open {(data.total === 1 ? type.singular : type.plural).toLowerCase()}</span>
          <span><strong>{money(Math.round(sum(rows, likely)))}</strong> likely</span>
          {!filtered && <span className="won"><strong>{money(data.won.amount)}</strong> won in the last 30 days</span>}
          {canEdit && <span className="tip">Click a cell to edit it</span>}
        </section>
      )}
    </>
  );
}
