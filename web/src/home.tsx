import { Link } from 'react-router-dom';
import { useData } from './api.ts';
import { lately, moment, useFormat, useMeta } from './meta.tsx';
import { TaskList, type Task } from './tasks.tsx';
import { Loading, Notice } from './ui.tsx';

interface Home {
  stages: { id: string; count: number; amount: number; weighted: number }[];
  won: { count: number; amount: number };
  recent: { id: string; name: string; type: string; updated_at: string }[];
  tasks: Task[];
}

export function HomePage() {
  const meta = useMeta();
  const { money, stage } = useFormat();
  const { data, error, reload } = useData<Home>('/home');
  if (error) return <Notice>{error}</Notice>;
  if (!data) return <Loading />;
  const sum = (key: 'count' | 'amount' | 'weighted') => data.stages.reduce((total, s) => total + s[key], 0);
  return (
    <>
      <header className="page"><h1>Home</h1></header>
      {meta.can.deal?.view !== 'none' && (
        <section className="pipeline" aria-labelledby="pipeline-title">
          <h2 id="pipeline-title">Open deals</h2>
          {sum('count') === 0 ? <p className="blank">No open deals yet. <Link to="/deal?new=1">Add a deal</Link></p> : (
            <table className="summary">
              <thead><tr><th>Stage</th><th className="number">Deals</th><th className="number">Amount</th><th className="number">Chance</th><th className="number">Likely</th></tr></thead>
              <tbody>{[...data.stages].reverse().map((s) => (
                <tr key={s.id}><th scope="row">{stage(s.id)?.name}</th><td className="number">{s.count}</td><td className="number amount">{money(s.amount)}</td><td className="number">{stage(s.id)?.probability}%</td><td className="number">{money(Math.round(s.weighted))}</td></tr>
              ))}</tbody>
              <tfoot><tr><th scope="row">Total</th><td className="number">{sum('count')}</td><td className="number amount">{money(sum('amount'))}</td><td /><td className="number">{money(Math.round(sum('weighted')))}</td></tr></tfoot>
            </table>
          )}
          <p className="aside"><strong>{money(data.won.amount)}</strong> won in the last 30 days</p>
        </section>
      )}
      <div className="halves">
        <section><h2>Your tasks</h2><TaskList tasks={data.tasks} onChange={reload} empty="Nothing due. Tasks you add on a record show up here." /></section>
        <section>
          <h2>Recently changed</h2>
          {data.recent.length === 0 ? <p className="empty">No records yet. <Link to="/contact/import">Import contacts</Link></p> : (
            <ul className="rows">{data.recent.map((r) => (
              <li key={r.id}><Link className="named" to={`/${r.type}/${r.id}`}>{r.name}</Link><span className="muted" title={moment(r.updated_at)}>{lately(r.updated_at)}</span></li>
            ))}</ul>
          )}
        </section>
      </div>
    </>
  );
}
