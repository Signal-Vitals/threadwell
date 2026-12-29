import { useState } from 'react';
import { api, ApiError, useData } from './api.ts';
import { Field, Notice, onSubmit, useAction } from './ui.tsx';

const currencies = Intl.supportedValuesOf('currency');

export function SignIn({ onDone }: { onDone: () => Promise<void> }) {
  const { data } = useData<{ signupOpen: boolean; needsSetupCode: boolean }>('/auth/status');
  const [wantsSetup, setWantsSetup] = useState(false);
  const [form, setForm] = useState({ company: '', currency: 'USD', name: '', email: '', password: '', setupCode: '', code: '' });
  const [needsCode, setNeedsCode] = useState(false);
  const { busy, error, run, clear } = useAction();
  if (!data) return null;
  const setup = data.signupOpen && !wantsSetup;
  const input = (key: keyof typeof form, label: string, type = 'text', autoComplete?: string, hint?: string) => (
    <Field label={label} hint={hint}>
      {(id) => <input id={id} type={type} required autoComplete={autoComplete} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />}
    </Field>
  );
  const send = async () => {
    try {
      await api('POST', setup ? '/auth/setup' : '/auth/login', form);
    } catch (e) {
      const asksForCode = e instanceof ApiError && e.needsCode;
      if (asksForCode) { setForm({ ...form, code: '' }); setNeedsCode(true); }
      // The first time is not a mistake: the password was right, and the code is the next step.
      if (asksForCode && !needsCode) return;
      throw e;
    }
    await onDone();
  };
  if (needsCode) {
    return (
      <main className="center">
        <form className="card signin" onSubmit={onSubmit(() => run(send))}>
          <header><h1>Enter your code</h1><p className="muted">Open your authenticator app and type the six digits it shows. No phone? Use a recovery code.</p></header>
          <Field label="Code">{(id) => <input id={id} autoFocus required autoComplete="one-time-code" autoCapitalize="characters" spellCheck={false} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} />}</Field>
          {error && <Notice>{error.message}</Notice>}
          <button className="primary" disabled={busy}>Sign in</button>
          <button type="button" className="quiet" onClick={() => { clear(); setNeedsCode(false); setForm({ ...form, password: '', code: '' }); }}>Back</button>
        </form>
      </main>
    );
  }
  return (
    <main className="center">
      <form className="card signin" onSubmit={onSubmit(() => run(send))}>
        <header><h1>{setup ? 'Set up your CRM' : 'Sign in'}</h1>{setup && <p className="muted">You will be its administrator, and can add your team afterwards.</p>}</header>
        {setup && <>
          {data.needsSetupCode && input('setupCode', 'Setup code', 'text', 'off', 'Shown in the server\u2019s log. With Docker, run: docker compose logs app')}
          {input('company', 'Company name', 'text', 'organization')}
          <Field label="Currency">{(id) => (
            <select id={id} value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })}>
              {currencies.map((c) => <option key={c}>{c}</option>)}
            </select>
          )}</Field>
          {input('name', 'Your name', 'text', 'name')}
        </>}
        {input('email', 'Email', 'email', 'username')}
        {input('password', 'Password', 'password', setup ? 'new-password' : 'current-password', setup ? 'At least 10 characters. Three or four unrelated words work well.' : undefined)}
        {error && <Notice>{error.message}</Notice>}
        <button className="primary" disabled={busy}>{setup ? 'Create account' : 'Sign in'}</button>
        {data.signupOpen && <button type="button" className="quiet" onClick={() => setWantsSetup(!wantsSetup)}>{setup ? 'I already have a sign-in' : 'Set up a new account'}</button>}
      </form>
    </main>
  );
}
