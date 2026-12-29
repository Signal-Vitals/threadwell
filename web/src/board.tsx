import { Clock } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom';
import { api, useData } from './api.ts';
import { Toolbar, ViewSwitch, type Row } from './list.tsx';
import { duration, shortDay, today, useFormat, useMeta, type Stage, type TypeInfo } from './meta.tsx';
import { Loading, Notice, useAction } from './ui.tsx';

interface Card extends Row { entered_at: string; slow: boolean }
interface Board { cards: Card[]; totals: Record<string, { count: number; amount: number }> }

/** Moving to a won or lost stage sets the close date to the user's own today, not the server's. */
export const moveBody = (from: Stage | undefined, to: Stage) => ({
  stageId: to.id, ...(to.state !== 'open' && from?.state === 'open' ? { properties: { close_date: today() } } : {}),
});

export function BoardPage() {
  const meta = useMeta();
  const type = meta.types.find((t) => t.key === useParams().type);
  if (!type?.has_pipeline) return <Navigate to="/" replace />;
  return <BoardView type={type} />;
}

function BoardView({ type }: { type: TypeInfo }) {
  const meta = useMeta();
  const { money, user, stage: findStage } = useFormat();
  const [params, setParams] = useSearchParams();
  const pipelines = meta.pipelines.filter((p) => p.object_type_id === type.id);
  const pipeline = pipelines.find((p) => p.id === params.get('pipeline')) ?? pipelines[0];
  const query = new URLSearchParams([...params].filter(([key]) => key === 'search' || key === 'filters'));
  const { data, error, reload } = useData<Board>(pipeline ? `/board/${type.key}/${pipeline.id}?${query}` : null);
  const [moving, setMoving] = useState<Record<string, string>>({});
  const [over, setOver] = useState<string | null>(null);
  const action = useAction();
  const boardRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(0);
  if (!pipeline) return <p className="card empty">There is no pipeline yet. An administrator can add one in Settings.</p>;

  const move = async (card: Card, stageId: string) => {
    if (card.stage_id === stageId) return;
    setMoving((m) => ({ ...m, [card.id]: stageId }));
    await action.run(() => api('PATCH', `/records/${type.key}/${card.id}`, moveBody(findStage(card.stage_id), findStage(stageId)!)));
    await reload();
    setMoving(({ [card.id]: _, ...rest }) => rest);
  };
  const canEdit = meta.can[type.key].edit !== 'none';
  return (
    <>
      <header className="page">
        <h1>{type.plural}</h1>
        {pipelines.length > 1 && (
          <select aria-label="Pipeline" value={pipeline.id} onChange={(e) => setParams((p) => { const n = new URLSearchParams(p); n.set('pipeline', e.target.value); return n; })}>
            {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
        <Toolbar type={type} />
        <ViewSwitch type={type} view="board" />
      </header>
      {(action.error || error) && <Notice>{action.error?.message ?? error}</Notice>}
      {!data && !error && <Loading rows={4} />}
      {data && (
        <nav className="stage-tabs narrow-only" aria-label="Stages">
          {pipeline.stages.map((s, i) => (
            <button key={s.id} aria-pressed={i === visible} onClick={() => boardRef.current?.children[i].scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'start' })}>
              {s.name} <span>{data.totals[s.id]?.count ?? 0}</span>
            </button>
          ))}
        </nav>
      )}
      {data && (
        <div className="board" ref={boardRef} onScroll={(e) => {
          const el = e.currentTarget;
          const step = (el.children[0] as HTMLElement).offsetWidth;
          // The last columns may never reach the left edge, so the far end always counts as the last one.
          const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 2;
          setVisible(atEnd && el.scrollLeft > 0 ? pipeline.stages.length - 1 : Math.round(el.scrollLeft / step));
        }}>
          {pipeline.stages.map((stage) => {
            const cards = data.cards.filter((c) => (moving[c.id] ?? c.stage_id) === stage.id);
            const total = data.totals[stage.id] ?? { count: 0, amount: 0 };
            return (
              <section key={stage.id} aria-label={stage.name} className={over === stage.id ? 'column over' : 'column'}
                onDragOver={(e) => { if (canEdit) { e.preventDefault(); setOver(stage.id); } }}
                onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null); }}
                onDrop={(e) => {
                  e.preventDefault();
                  setOver(null);
                  const card = data.cards.find((c) => c.id === e.dataTransfer.getData('text/plain'));
                  if (card) void move(card, stage.id);
                }}>
                <header><h2>{stage.name} <span>{total.count}</span></h2><strong>{money(total.amount)}</strong></header>
                {cards.map((card) => (
                  <article key={card.id} className="deal" draggable={canEdit} onDragStart={(e) => { e.dataTransfer.setData('text/plain', card.id); e.dataTransfer.effectAllowed = 'move'; }}>
                    <Link to={`/${type.key}/${card.id}`} draggable={false}>{card.name}</Link>
                    {card.properties.amount != null && <strong>{money(Number(card.properties.amount))}</strong>}
                    {card.primary[0] && <span className="muted">{card.primary[0].name}</span>}
                    <span className="muted">{user(card.owner_id)}, {card.properties.close_date ? `closes ${shortDay(String(card.properties.close_date))}`.replaceAll(' ', '\u00a0') : 'no close date'}</span>
                    {card.slow && <span className="late"><Clock />Slow: {duration((Date.now() - Date.parse(card.entered_at)) / 1000)} here</span>}
                    {canEdit && (
                      <select aria-label={`Move ${card.name} to another stage`} value={moving[card.id] ?? card.stage_id ?? ''} onChange={(e) => void move(card, e.target.value)}>
                        {pipeline.stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                      </select>
                    )}
                  </article>
                ))}
                {total.count > 100 && <p className="muted">Showing the latest 100. The table shows the rest.</p>}
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}
