import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from './api.ts';
import { useMeta, type TypeInfo, type Value } from './meta.tsx';
import { Dialog, Field, Notice, onSubmit, useAction, UserSelect, ValueInput } from './ui.tsx';

/** `linkTo` also links the new record, so adding a deal from a company page keeps them together. */
export function CreateDialog({ type, stageId, linkTo, onClose, onCreated }: {
  type: TypeInfo; stageId?: string; onClose: () => void; onCreated?: (id: string) => unknown;
  linkTo?: (id: string) => Promise<unknown>;
}) {
  const meta = useMeta();
  const navigate = useNavigate();
  const { busy, error, run } = useAction();
  const [values, setValues] = useState<Record<string, Value>>({});
  const [ownerId, setOwnerId] = useState<string | null>(meta.me.id);
  const pipelines = meta.pipelines.filter((p) => p.object_type_id === type.id);
  const [stage, setStage] = useState(stageId ?? pipelines[0]?.stages[0]?.id);
  const properties = type.properties.filter((p) => !p.archived);
  // Kept so that retrying after a failed link does not add the record a second time.
  const created = useRef<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? properties : properties.filter((p, i) => i < 6 || p.is_required);
  return (
    <Dialog title={`New ${type.singular.toLowerCase()}`} onClose={onClose}>
      <form onSubmit={onSubmit(() => run(async () => {
        created.current ??= (await api('POST', `/records/${type.key}`, { properties: values, ownerId, ...(type.has_pipeline ? { stageId: stage } : {}) })).id as string;
        const id = created.current;
        if (linkTo) await linkTo(id);
        onClose();
        if (onCreated) await onCreated(id);
        else navigate(`/${type.key}/${id}`);
      }))}>
        {shown.map((p, i) => (
          <Field key={p.id} label={p.is_required ? `${p.label} (required)` : p.label}>
            {(id) => <ValueInput id={id} autoFocus={i === 0} property={p} value={values[p.key] ?? null} onChange={(v) => setValues({ ...values, [p.key]: v })} />}
          </Field>
        ))}
        {type.has_pipeline && (
          <Field label="Stage">{(id) => (
            <select id={id} value={stage} onChange={(e) => setStage(e.target.value)}>
              {pipelines.map((p) => <optgroup key={p.id} label={p.name}>{p.stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</optgroup>)}
            </select>
          )}</Field>
        )}
        <Field label="Owner">{(id) => <UserSelect id={id} users={meta.users} value={ownerId} onChange={setOwnerId} />}</Field>
        {!showAll && shown.length < properties.length && <button type="button" className="quiet" onClick={() => setShowAll(true)}>Show all fields</button>}
        {error && <Notice>{error.message} {error.existing && <Link to={`/${type.key}/${error.existing.id}`} onClick={onClose}>Open {error.existing.name}</Link>}</Notice>}
        <footer><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>Add {type.singular.toLowerCase()}</button></footer>
      </form>
    </Dialog>
  );
}
