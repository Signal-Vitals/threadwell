import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, useData } from './api.ts';
import { daysLate, shortDay, today, useFormat, useMeta } from './meta.tsx';
import { Loading, Notice, useAction } from './ui.tsx';

export interface Task {
  id: string; subject: string; body: string; due_on: string | null; done_at: string | null;
  assignee_id: string | null; record_id: string; record_name: string; type: string;
}

export function TaskList({ tasks, onChange, empty, showAssignee }: { tasks: Task[]; onChange: () => unknown; empty: string; showAssignee?: boolean }) {
  const meta = useMeta();
  const { user } = useFormat();
  const { busy, error, run } = useAction();
  if (!tasks.length) return <p className="empty">{empty}</p>;
  return (
    <>
      {error && <Notice>{error.message}</Notice>}
      <ul className="rows tasks">{tasks.map((t) => {
        const late = !t.done_at && t.due_on !== null && t.due_on < today();
        return (
          <li key={t.id}>
            <input type="checkbox" aria-label={`${t.subject}, done`} checked={!!t.done_at} disabled={busy || (!meta.me.isAdmin && t.assignee_id !== meta.me.id)}
              onChange={(e) => { const done = e.target.checked; void run(async () => { await api('PATCH', `/activities/${t.id}`, { done }); await onChange(); }); }} />
            <div>
              <span className={t.done_at ? 'done' : undefined}>{t.subject}</span>
              <span className="muted"><Link to={`/${t.type}/${t.record_id}`}>{t.record_name}</Link>{showAssignee && `, ${user(t.assignee_id)}`}</span>
            </div>
            {t.due_on && <span className={late ? 'late' : 'muted'}>{!t.done_at && t.due_on === today() ? 'Today' : shortDay(t.due_on)}{late ? `, ${daysLate(t.due_on)} day${daysLate(t.due_on) === 1 ? '' : 's'} late` : ''}</span>}
          </li>
        );
      })}</ul>
    </>
  );
}

export function TasksPage() {
  const [everyone, setEveryone] = useState(false);
  const [done, setDone] = useState(false);
  const { data, error, reload } = useData<Task[]>(`/tasks?everyone=${everyone}&done=${done}`);
  return (
    <div className="column-page">
      <header className="page">
        <h1>Tasks</h1>
        <label className="inline"><input type="checkbox" checked={everyone} onChange={(e) => setEveryone(e.target.checked)} />Everyone's</label>
        <div className="switch" role="group" aria-label="Status">
          <button aria-pressed={!done} onClick={() => setDone(false)}>Open</button><button aria-pressed={done} onClick={() => setDone(true)}>Completed</button>
        </div>
      </header>
      {error && <Notice>{error}</Notice>}
      {!data && !error && <Loading />}
      {data && <TaskList tasks={data} onChange={reload} showAssignee={everyone} empty={done ? 'No completed tasks.' : 'No open tasks. Add one from any contact, company or deal.'} />}
    </div>
  );
}
