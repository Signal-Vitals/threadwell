import { useEffect, useRef, useState } from 'react';
import { NavLink, useParams } from 'react-router-dom';
import qrcode from 'qrcode-generator';
import { api, useData } from './api.ts';
import { useMeta, useReloadMeta, type ObjectPermission, type Pipeline, type Property, type Role, type Team, type User } from './meta.tsx';
import { Dialog, Field, Loading, Notice, onSubmit, useAction } from './ui.tsx';

const tabs = [['fields', 'Fields'], ['pipelines', 'Pipelines'], ['people', 'People'], ['roles', 'Roles'], ['account', 'Account'], ['sign-ins', 'Sign-ins']] as const;

export function SettingsPage() {
  const meta = useMeta();
  const tab = useParams().tab ?? (meta.me.isAdmin ? 'fields' : 'password');
  // On a phone the tabs scroll, so bring the open one into view.
  const tabsRef = useRef<HTMLElement>(null);
  useEffect(() => { tabsRef.current?.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'center' }); }, [tab]);
  return (
    <>
      <header className="page"><h1>Settings</h1></header>
      <nav ref={tabsRef} className="subnav" aria-label="Settings">
        {meta.me.isAdmin && tabs.map(([key, label]) => <NavLink key={key} to={`/settings/${key}`} className={tab === key ? 'active' : ''}>{label}</NavLink>)}
        <NavLink to="/settings/password" className={tab === 'password' ? 'active' : ''}>Your sign-in</NavLink>
      </nav>
      {tab === 'password' || !meta.me.isAdmin ? <><Password /><TwoStep /></> : tab === 'pipelines' ? <Pipelines /> : tab === 'people' ? <People /> : tab === 'roles' ? <Roles /> : tab === 'account' ? <Account /> : tab === 'sign-ins' ? <SignIns /> : <Fields />}
    </>
  );
}

function useSave() {
  const reload = useReloadMeta();
  const action = useAction();
  return { ...action, save: (method: string, path: string, body: unknown) => action.run(async () => { await api(method, path, body); await reload(); }) };
}

const typeLabels: Record<Property['type'], string> = {
  text: 'Short text', longtext: 'Long text', number: 'Number', currency: 'Money', date: 'Date', boolean: 'Yes or no',
  select: 'Choose one', multiselect: 'Choose several', email: 'Email', phone: 'Phone', url: 'Web address',
};

function Fields() {
  const meta = useMeta();
  const [key, setKey] = useState('contact');
  const type = meta.types.find((t) => t.key === key)!;
  const [editing, setEditing] = useState<Property | 'new' | null>(null);
  const { busy, error, save } = useSave();
  return (
    <section className="card">
      <header className="section">
        <div className="tabs" role="group" aria-label="Record type">{meta.types.map((t) => <button key={t.key} aria-pressed={t.key === key} onClick={() => setKey(t.key)}>{t.plural}</button>)}</div>
        <button className="primary" onClick={() => setEditing('new')}>Add field</button>
      </header>
      {error && <Notice>{error.message}</Notice>}
      <table className="stack">
        <thead><tr><th>Field</th><th>Type</th><th>Rules</th><th /></tr></thead>
        <tbody>{type.properties.map((p) => (
          <tr key={p.id} className={p.archived ? 'muted' : undefined}>
            <th scope="row">{p.label}</th><td data-label="Type">{typeLabels[p.type]}</td>
            <td data-label="Rules">{[p.is_required && 'Required', p.is_unique && 'No duplicates', p.archived && 'Archived'].filter(Boolean).join(', ')}</td>
            <td className="actions"><button className="quiet" aria-label={`Edit ${p.label}`} onClick={() => setEditing(p)}>Edit</button>
              {!p.is_builtin && <button className="quiet" aria-label={`${p.archived ? 'Restore' : 'Archive'} ${p.label}`} disabled={busy} onClick={() => void save('PATCH', `/settings/property/${p.id}`, { archived: !p.archived })}>{p.archived ? 'Restore' : 'Archive'}</button>}</td>
          </tr>
        ))}</tbody>
      </table>
      {editing && <FieldDialog typeKey={key} property={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </section>
  );
}

function FieldDialog({ typeKey, property, onClose }: { typeKey: string; property: Property | null; onClose: () => void }) {
  const [label, setLabel] = useState(property?.label ?? '');
  const [type, setType] = useState<Property['type']>(property?.type ?? 'text');
  const [options, setOptions] = useState(property?.options.length ? property.options : [{ value: '', label: '' }]);
  const { busy, error, save } = useSave();
  const hasOptions = type === 'select' || type === 'multiselect';
  return (
    <Dialog title={property ? `Edit ${property.label}` : 'Add a field'} onClose={onClose}>
      <form onSubmit={onSubmit(async () => {
        const body = { label, type, ...(hasOptions ? { options: options.filter((o) => o.label.trim()) } : {}) };
        if (await save(property ? 'PATCH' : 'POST', property ? `/settings/property/${property.id}` : `/settings/properties/${typeKey}`, body)) onClose();
      })}>
        <Field label="Name">{(id) => <input id={id} autoFocus required value={label} onChange={(e) => setLabel(e.target.value)} />}</Field>
        <Field label="Type" hint={property ? undefined : 'The type cannot be changed later.'}>{(id) => (
          <select id={id} disabled={!!property} value={type} onChange={(e) => setType(e.target.value as Property['type'])}>
            {Object.entries(typeLabels).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
          </select>
        )}</Field>
        {hasOptions && (
          <fieldset><legend>Options</legend>
            {options.map((o, i) => (
              <div className="option" key={i}>
                <input aria-label={`Option ${i + 1}`} value={o.label} onChange={(e) => setOptions(options.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
                <button type="button" className="quiet" aria-label={`Remove option ${o.label || i + 1}`} onClick={() => setOptions(options.filter((_, j) => j !== i))}>Remove</button>
              </div>
            ))}
            <button type="button" onClick={() => setOptions([...options, { value: '', label: '' }])}>Add option</button>
          </fieldset>
        )}
        {error && <Notice>{error.message}</Notice>}
        <footer><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>Save</button></footer>
      </form>
    </Dialog>
  );
}

function Pipelines() {
  const meta = useMeta();
  const deal = meta.types.find((t) => t.has_pipeline)!;
  const { busy, error, save } = useSave();
  const [name, setName] = useState('');
  return (
    <>
      {meta.pipelines.map((p) => <PipelineEditor key={p.id} pipeline={p} />)}
      <form className="card inline-form" onSubmit={onSubmit(async () => { if (await save('POST', `/settings/pipelines/${deal.key}`, { name })) setName(''); })}>
        <Field label="Add another pipeline">{(id) => <input id={id} required placeholder="Renewals, for example" value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        <button disabled={busy}>Add pipeline</button>
        {error && <Notice>{error.message}</Notice>}
      </form>
    </>
  );
}

type DraftStage = { id?: string; name: string; probability: number | string; state: string };
function PipelineEditor({ pipeline }: { pipeline: Pipeline }) {
  const [name, setName] = useState(pipeline.name);
  const [stages, setStages] = useState<DraftStage[]>(pipeline.stages);
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  const reload = useReloadMeta();
  const change = (next: DraftStage[]) => { setStages(next); setSaved(false); };
  const edit = (i: number, patch: Partial<DraftStage>) => change(stages.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const shift = (i: number, by: number) => { const next = [...stages]; [next[i], next[i + by]] = [next[i + by], next[i]]; change(next); };
  return (
    <form className="card" onSubmit={onSubmit(async () => {
      if (await run(async () => {
        await api('PUT', `/settings/pipeline/${pipeline.id}`, { name, stages });
        // Newly added stages need their ids, or saving again would add them twice.
        const fresh = await api('GET', '/meta');
        setStages(fresh.pipelines.find((p: Pipeline) => p.id === pipeline.id).stages);
        await reload();
      })) setSaved(true);
    })}>
      <Field label="Pipeline name">{(id) => <input id={id} required value={name} onChange={(e) => { setName(e.target.value); setSaved(false); }} />}</Field>
      <table className="stack">
        <thead><tr><th>Stage</th><th>Counts as</th><th>Chance of winning</th><th /></tr></thead>
        <tbody>{stages.map((s, i) => (
          <tr key={s.id ?? `new${i}`}>
            <td className="wide"><input aria-label={`Name of stage ${i + 1}`} required value={s.name} onChange={(e) => edit(i, { name: e.target.value })} /></td>
            <td data-label="Counts as"><select aria-label={`State of ${s.name}`} value={s.state} onChange={(e) => edit(i, { state: e.target.value, probability: e.target.value === 'won' ? 100 : e.target.value === 'lost' ? 0 : s.probability })}>
              <option value="open">Open</option><option value="won">Won</option><option value="lost">Lost</option></select></td>
            <td data-label="Chance of winning"><input aria-label={`Chance of winning at ${s.name}, percent`} className="percent" type="number" min={0} max={100} disabled={s.state !== 'open'} value={s.probability} onChange={(e) => edit(i, { probability: e.target.value })} /> %</td>
            <td className="actions">
              <button type="button" className="quiet" aria-label={`Move ${s.name} up`} disabled={i === 0} onClick={() => shift(i, -1)}>↑</button>
              <button type="button" className="quiet" aria-label={`Move ${s.name} down`} disabled={i === stages.length - 1} onClick={() => shift(i, 1)}>↓</button>
              <button type="button" className="quiet" aria-label={`Remove ${s.name}`} onClick={() => change(stages.filter((_, j) => j !== i))}>Remove</button>
            </td>
          </tr>
        ))}</tbody>
      </table>
      {error && <Notice>{error.message}</Notice>}
      <footer>{saved && <span role="status" className="muted">Saved</span>}<button type="button" onClick={() => change([...stages, { name: '', probability: 50, state: 'open' }])}>Add stage</button><button className="primary" disabled={busy}>Save pipeline</button></footer>
    </form>
  );
}

function People() {
  const meta = useMeta();
  const [editing, setEditing] = useState<User | 'new' | null>(null);
  return (
    <>
      <section className="card">
        <header className="section"><h2>People</h2><button className="primary" onClick={() => setEditing('new')}>Add person</button></header>
        <table className="stack">
          <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Team</th><th>Two-step sign-in</th><th /></tr></thead>
          <tbody>{meta.users.map((u) => (
            <tr key={u.id} className={u.active ? undefined : 'muted'}>
              <th scope="row">{u.name}{u.active ? '' : ' (inactive)'}</th><td data-label="Email">{u.email}</td><td data-label="Role">{meta.roles.find((r) => r.id === u.role_id)?.name}</td>
              <td data-label="Team">{meta.teams.find((t) => t.id === u.team_id)?.name}</td><td data-label="Two-step sign-in">{u.two_step ? 'On' : 'Off'}</td>
              <td className="actions"><button className="quiet" aria-label={`Edit ${u.name}`} onClick={() => setEditing(u)}>Edit</button></td>
            </tr>
          ))}</tbody>
        </table>
      </section>
      <Teams />
      {editing && <PersonDialog user={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

const personName = (u: User) => `${u.name}${u.active ? '' : ' (inactive)'}`;

function Teams() {
  const meta = useMeta();
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<Team | null>(null);
  const [removing, setRemoving] = useState<Team | null>(null);
  const { busy, error, save } = useSave();
  return (
    <section className="card">
      <h2>Teams</h2>
      {meta.teams.length > 0 && (
        <table className="stack">
          <thead><tr><th>Team</th><th>People</th><th /></tr></thead>
          <tbody>{meta.teams.map((t) => (
            <tr key={t.id}>
              <th scope="row">{t.name}</th>
              <td data-label="People">{meta.users.filter((u) => u.team_id === t.id).map(personName).join(', ') || <span className="muted">Nobody yet</span>}</td>
              <td className="actions">
                <button className="quiet" aria-label={`Edit team ${t.name}`} onClick={() => setEditing(t)}>Edit</button>
                <button className="quiet" aria-label={`Remove team ${t.name}`} onClick={() => setRemoving(t)}>Remove</button>
              </td>
            </tr>
          ))}</tbody>
        </table>
      )}
      <form className="inline-form" onSubmit={onSubmit(async () => { if (await save('POST', '/settings/teams', { name })) setName(''); })}>
        <Field label="Add a team" hint="Teams let a role see its teammates’ records. To put someone in a team, edit the person.">
          {(id) => <input id={id} required maxLength={100} placeholder="New team name" value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        <button disabled={busy}>Add team</button>
        {error && <Notice>{error.message}</Notice>}
      </form>
      {editing && <TeamDialog team={editing} onClose={() => setEditing(null)} />}
      {removing && <RemoveTeamDialog team={removing} onClose={() => setRemoving(null)} />}
    </section>
  );
}

function TeamDialog({ team, onClose }: { team: Team; onClose: () => void }) {
  const [name, setName] = useState(team.name);
  const { busy, error, save } = useSave();
  return (
    <Dialog title={`Edit ${team.name}`} onClose={onClose}>
      <form onSubmit={onSubmit(async () => { if (await save('PATCH', `/settings/teams/${team.id}`, { name })) onClose(); })}>
        <Field label="Name" hint="The people in it stay the same.">{(id) => <input id={id} autoFocus required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        {error && <Notice>{error.message}</Notice>}
        <footer><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>Save</button></footer>
      </form>
    </Dialog>
  );
}

function RemoveTeamDialog({ team, onClose }: { team: Team; onClose: () => void }) {
  const meta = useMeta();
  const { busy, error, save } = useSave();
  const people = meta.users.filter((u) => u.team_id === team.id);
  // Only these people reach fewer records afterwards: their role says "Their team's" somewhere.
  const losing = people.filter((u) => {
    const role = meta.roles.find((r) => r.id === u.role_id);
    return role && !role.is_admin && Object.values(role.permissions).some((p) => [p.view, p.edit, p.delete].includes('team'));
  });
  return (
    <Dialog title={`Remove ${team.name}?`} onClose={onClose}>
      <form onSubmit={onSubmit(async () => { if (await save('DELETE', `/settings/teams/${team.id}`, undefined)) onClose(); })}>
        {people.length ? <p>No longer in a team after this: <strong>{people.map(personName).join(', ')}</strong>. Their sign-in and role stay the same.</p> : <p>Nobody is in this team.</p>}
        {losing.length > 0 && <Notice>Some access will be lost: {losing.map(personName).join(', ')}. Wherever their role says “Their team’s” for seeing, editing or archiving, that will no longer include records their teammates own.</Notice>}
        <p>No people or records are deleted. The team itself cannot be brought back, but you can add a new one.</p>
        {error && <Notice>{error.message}</Notice>}
        <footer><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>Remove team</button></footer>
      </form>
    </Dialog>
  );
}

function PersonDialog({ user, onClose }: { user: User | null; onClose: () => void }) {
  const meta = useMeta();
  const [form, setForm] = useState({
    name: user?.name ?? '', email: user?.email ?? '', password: '', active: user?.active ?? true, teamId: user?.team_id ?? '',
    twoStep: user?.two_step ?? false,
    roleId: user?.role_id ?? meta.roles.find((r) => !r.is_admin)?.id ?? meta.roles[0].id,
  });
  const { busy, error, save } = useSave();
  return (
    <Dialog title={user ? `Edit ${user.name}` : 'Add a person'} onClose={onClose}>
      <form onSubmit={onSubmit(async () => {
        const { password, twoStep, ...rest } = form;
        const body = { ...rest, ...(password || !user ? { password } : {}), ...(user?.two_step && !twoStep ? { twoStep } : {}) };
        if (await save(user ? 'PATCH' : 'POST', `/settings/users${user ? `/${user.id}` : ''}`, body)) onClose();
      })}>
        <Field label="Name">{(id) => <input id={id} autoFocus required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}</Field>
        <Field label="Email">{(id) => <input id={id} type="email" required disabled={!!user} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />}</Field>
        <Field label="Role">{(id) => <select id={id} value={form.roleId} onChange={(e) => setForm({ ...form, roleId: e.target.value })}>{meta.roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>}</Field>
        <Field label="Team">{(id) => <select id={id} value={form.teamId} onChange={(e) => setForm({ ...form, teamId: e.target.value })}><option value="">No team</option>{meta.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>}</Field>
        <Field label={user ? 'New password (optional)' : 'First password'} hint={user ? 'Setting one signs them out everywhere.' : 'At least 10 characters. Share it privately and ask them to change it.'}>
          {(id) => <input id={id} type="password" autoComplete="new-password" required={!user} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />}</Field>
        {user && <label className="inline"><input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} />Can sign in</label>}
        {user?.two_step && user.id !== meta.me.id && <label className="inline"><input type="checkbox" checked={form.twoStep} onChange={(e) => setForm({ ...form, twoStep: e.target.checked })} />Two-step sign-in (untick if they lost their phone)</label>}
        {error && <Notice>{error.message}</Notice>}
        <footer><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>Save</button></footer>
      </form>
    </Dialog>
  );
}

const describeScope = { all: 'Everyone’s', team: 'Their team’s', own: 'Their own', none: 'None' };
function Roles() {
  const meta = useMeta();
  const [editing, setEditing] = useState<Role | 'new' | null>(null);
  return (
    <section className="card">
      <header className="section"><h2>Roles</h2><button className="primary" onClick={() => setEditing('new')}>Add role</button></header>
      <table className="stack">
        <thead><tr><th>Role</th>{meta.types.map((t) => <th key={t.key}>{t.plural} they can see</th>)}<th /></tr></thead>
        <tbody>{meta.roles.map((r) => (
          <tr key={r.id}><th scope="row">{r.name}</th>{meta.types.map((t) => <td key={t.key} data-label={`${t.plural} they can see`}>{r.is_admin ? 'Everyone’s' : describeScope[r.permissions[t.key]?.view ?? 'none']}</td>)}
            <td className="actions">{r.is_admin ? <span className="muted">Full access</span> : <button className="quiet" aria-label={`Edit ${r.name}`} onClick={() => setEditing(r)}>Edit</button>}</td></tr>
        ))}</tbody>
      </table>
      {editing && <RoleDialog role={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </section>
  );
}

function RoleDialog({ role, onClose }: { role: Role | null; onClose: () => void }) {
  const meta = useMeta();
  const start: ObjectPermission = { view: 'all', edit: 'own', delete: 'none', create: true, unassigned: true };
  const [name, setName] = useState(role?.name ?? '');
  const [permissions, setPermissions] = useState(Object.fromEntries(meta.types.map((t) => [t.key, role?.permissions[t.key] ?? start])));
  const { busy, error, save } = useSave();
  const set = (key: string, patch: Partial<ObjectPermission>) => setPermissions({ ...permissions, [key]: { ...permissions[key], ...patch } });
  return (
    <Dialog title={role ? `Edit ${role.name}` : 'Add a role'} onClose={onClose}>
      <form onSubmit={onSubmit(async () => { if (await save(role ? 'PUT' : 'POST', `/settings/roles${role ? `/${role.id}` : ''}`, { name, permissions })) onClose(); })}>
        <Field label="Name">{(id) => <input id={id} autoFocus required value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        {meta.types.map((t) => (
          <fieldset key={t.key}><legend>{t.plural}</legend>
            <div className="triple">{(['view', 'edit', 'delete'] as const).map((action) => (
              <Field key={action} label={{ view: 'See', edit: 'Edit', delete: 'Archive' }[action]}>{(id) => (
                <select id={id} value={permissions[t.key][action]} onChange={(e) => set(t.key, { [action]: e.target.value })}>
                  {Object.entries(describeScope).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </select>
              )}</Field>
            ))}</div>
            <label className="inline"><input type="checkbox" checked={permissions[t.key].create} onChange={(e) => set(t.key, { create: e.target.checked })} />Can add new</label>
            <label className="inline"><input type="checkbox" checked={permissions[t.key].unassigned} onChange={(e) => set(t.key, { unassigned: e.target.checked })} />Include records nobody owns</label>
          </fieldset>
        ))}
        {error && <Notice>{error.message}</Notice>}
        <footer><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>Save</button></footer>
      </form>
    </Dialog>
  );
}

function Account() {
  const meta = useMeta();
  const [form, setForm] = useState({ name: meta.account.name, currency: meta.account.currency });
  const { busy, error, save } = useSave();
  return (
    <form className="card narrow" onSubmit={onSubmit(() => save('PUT', '/settings/account', form))}>
      <Field label="Company name">{(id) => <input id={id} required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}</Field>
      <Field label="Currency" hint="Changes how amounts are shown. It does not convert them.">{(id) => (
        <select id={id} value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })}>{Intl.supportedValuesOf('currency').map((c) => <option key={c}>{c}</option>)}</select>
      )}</Field>
      {error && <Notice>{error.message}</Notice>}
      <footer><button className="primary" disabled={busy || (form.name === meta.account.name && form.currency === meta.account.currency)}>Save</button></footer>
    </form>
  );
}

function Password() {
  const [form, setForm] = useState({ current: '', password: '' });
  const [done, setDone] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <form className="card narrow" onSubmit={onSubmit(async () => {
      if (await run(() => api('POST', '/auth/password', form))) { setForm({ current: '', password: '' }); setDone(true); }
    })}>
      <Field label="Current password">{(id) => <input id={id} type="password" autoComplete="current-password" required value={form.current} onChange={(e) => setForm({ ...form, current: e.target.value })} />}</Field>
      <Field label="New password" hint="At least 10 characters. Other devices will be signed out.">{(id) => <input id={id} type="password" autoComplete="new-password" required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />}</Field>
      {error && <Notice>{error.message}</Notice>}
      {done && !error && <p role="status">Your password was changed.</p>}
      <footer><button className="primary" disabled={busy}>Change password</button></footer>
    </form>
  );
}

function QrCode({ text }: { text: string }) {
  const code = qrcode(0, 'M');
  code.addData(text);
  code.make();
  const size = code.getModuleCount();
  const dark = Array.from({ length: size * size }, (_, i) => [i % size, Math.floor(i / size)]).filter(([x, y]) => code.isDark(y, x));
  return (
    <svg className="qr" role="img" aria-label="QR code for your authenticator app" viewBox={`-4 -4 ${size + 8} ${size + 8}`} shapeRendering="crispEdges">
      <rect x={-4} y={-4} width={size + 8} height={size + 8} fill="#fff" />
      <path fill="#000" d={dark.map(([x, y]) => `M${x} ${y}h1v1h-1z`).join('')} />
    </svg>
  );
}

function TwoStep() {
  const meta = useMeta();
  const reload = useReloadMeta();
  const me = meta.users.find((u) => u.id === meta.me.id)!;
  const [current, setCurrent] = useState('');
  const [secret, setSecret] = useState('');
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const { busy, error, run } = useAction();
  const reset = () => { setCurrent(''); setSecret(''); setCode(''); };
  const codeField = (label: string) => (
    <Field label={label}>{(id) => <input id={id} required autoComplete="one-time-code" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} />}</Field>
  );
  const passwordField = <Field label="Password">{(id) => <input id={id} type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />}</Field>;

  if (recovery) {
    return (
      <section className="card narrow">
        <h2>Save your recovery codes</h2>
        <p>Two-step sign-in is on. If you lose your phone, each of these signs you in once. Keep them somewhere other than your phone. They are not shown again.</p>
        <ul className="codes">{recovery.map((c) => <li key={c}><code>{c}</code></li>)}</ul>
        <footer><button className="primary" onClick={() => { setRecovery(null); void reload(); }}>I have saved them</button></footer>
      </section>
    );
  }
  if (me.two_step) {
    return (
      <form className="card narrow" onSubmit={onSubmit(async () => { if (await run(async () => { await api('POST', '/auth/two-step/off', { current, code }); await reload(); })) reset(); })}>
        <h2>Two-step sign-in is on</h2>
        <p className="muted">To turn it off, or move it to a new phone, enter your password and a code.</p>
        {passwordField}
        {codeField('Code from your app, or a recovery code')}
        {error && <Notice>{error.message}</Notice>}
        <footer><button disabled={busy}>Turn off</button></footer>
      </form>
    );
  }
  if (!secret) {
    return (
      <form className="card narrow" onSubmit={onSubmit(() => run(async () => setSecret((await api('POST', '/auth/two-step/start', { current })).secret)))}>
        <h2>Two-step sign-in</h2>
        <p className="muted">Asks for a code from an app on your phone as well as your password, so a stolen password is not enough. Works with Google Authenticator, Microsoft Authenticator, 1Password and similar apps.</p>
        {passwordField}
        {error && <Notice>{error.message}</Notice>}
        <footer><button className="primary" disabled={busy}>Set up</button></footer>
      </form>
    );
  }
  const label = `${encodeURIComponent(meta.account.name)}:${encodeURIComponent(me.email)}`;
  return (
    <form className="card narrow" onSubmit={onSubmit(async () => {
      if (await run(async () => setRecovery((await api('POST', '/auth/two-step/on', { current, secret, code })).recoveryCodes))) reset();
    })}>
      <h2>Two-step sign-in</h2>
      <p>Scan this with your authenticator app, then enter the six digits it shows.</p>
      <QrCode text={`otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(meta.account.name)}`} />
      <p className="hint">Cannot scan it? Type this key into the app: <code>{secret.match(/.{4}/g)!.join(' ')}</code></p>
      {codeField('Six-digit code')}
      {error && <Notice>{error.message}</Notice>}
      <footer><button type="button" onClick={reset}>Cancel</button><button className="primary" disabled={busy}>Turn on</button></footer>
    </form>
  );
}

interface SignInEvent { id: string; user_id: string; kind: string; ip: string; agent: string; at: string }
const eventLabels: Record<string, string> = {
  signed_in: 'Signed in', wrong_password: 'Wrong password', wrong_code: 'Wrong code', blocked: 'Blocked after too many tries', recovery_code_used: 'Used a recovery code',
  password_changed: 'Changed their password', password_reset: 'Password was reset', two_step_on: 'Turned on two-step sign-in', two_step_off: 'Two-step sign-in was turned off',
};
/** Enough of the browser's description to recognise a device by. */
const device = (agent: string) => {
  const system = /iPhone|iPad|Android|Windows|Mac OS X|CrOS|Linux/.exec(agent)?.[0].replace('Mac OS X', 'Mac').replace('CrOS', 'Chromebook');
  const browser = /Edg|OPR|Firefox|Chrome|Safari/.exec(agent.includes('Edg') ? 'Edg' : agent.includes('OPR') ? 'OPR' : agent)?.[0].replace('Edg', 'Edge').replace('OPR', 'Opera');
  return [browser, system].filter(Boolean).join(' on ') || agent.slice(0, 40) || 'Unknown';
};

function SignIns() {
  const meta = useMeta();
  const { data, error } = useData<SignInEvent[]>('/settings/sign-ins');
  if (error) return <Notice>{error}</Notice>;
  if (!data) return <Loading />;
  return (
    <section className="card">
      <p className="muted">The latest 200, kept for 180 days. Tries with an email nobody uses are only in the server’s own log.</p>
      <table className="stack">
        <thead><tr><th>Who</th><th>What</th><th>When</th><th>Address</th><th>Device</th></tr></thead>
        <tbody>{data.map((e) => (
          <tr key={e.id}><th scope="row">{meta.users.find((u) => u.id === e.user_id)?.name}</th><td data-label="What">{eventLabels[e.kind] ?? e.kind}</td>
            <td data-label="When">{new Date(e.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</td><td data-label="Address">{e.ip}</td><td data-label="Device">{device(e.agent)}</td></tr>
        ))}</tbody>
      </table>
    </section>
  );
}
