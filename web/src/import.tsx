import { useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { api } from './api.ts';
import { useMeta } from './meta.tsx';
import { Field, Notice, onSubmit, useAction } from './ui.tsx';

interface Preview { headers: string[]; mapping: (string | null)[]; sample: string[][]; rows: number }
interface Result { created: number; updated: number; unchanged: number; companiesCreated: number; failed: number; errors: { row: number; message: string }[] }

export function ImportPage() {
  const meta = useMeta();
  const type = meta.types.find((t) => t.key === useParams().type);
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [dateOrder, setDateOrder] = useState('ymd');
  const [result, setResult] = useState<Result | null>(null);
  const { busy, error, run } = useAction();
  if (!type || !meta.can[type.key].create) return <Navigate to="/" replace />;
  const fields = type.properties.filter((p) => !p.archived);
  const choose = (file: File | undefined) => file && run(async () => {
    const content = await file.text();
    setPreview(await api('POST', `/import/${type.key}/preview`, { text: content }));
    setText(content);
  });
  const restart = () => { setPreview(null); setResult(null); setText(''); };
  const unique = fields.filter((p) => p.is_unique).map((p) => p.label.toLowerCase()).join(' or ');
  const hasDate = preview?.mapping.some((key) => fields.find((p) => p.key === key)?.type === 'date');
  return (
    <>
      <header className="page"><div><Link className="muted" to={`/${type.key}`}>{type.plural}</Link><h1>Import {type.plural.toLowerCase()}</h1></div></header>
      {error && <Notice>{error.message}</Notice>}
      {result ? (
        <section className="card">
          <h2>Import finished</h2>
          <p>{result.created} added, {result.updated} updated, {result.unchanged} already up to date{result.companiesCreated ? `, ${result.companiesCreated} new companies` : ''}.</p>
          {result.failed > 0 && <>
            <h3>{result.failed} row{result.failed === 1 ? ' was' : 's were'} skipped</h3>
            <table><thead><tr><th>Row</th><th>Problem</th></tr></thead><tbody>{result.errors.map((e) => <tr key={e.row}><td>{e.row}</td><td>{e.message}</td></tr>)}</tbody></table>
            {result.failed > result.errors.length && <p className="muted">Only the first {result.errors.length} are listed.</p>}
            <p>{unique ? `Fix these rows in the file and import it again. Rows whose ${unique} is already here are matched, not added twice.` : 'Fix these rows, then import a file holding only them. Importing the whole file again would add the others twice.'}</p>
          </>}
          <div className="actions"><Link className="button primary" to={`/${type.key}`}>See {type.plural.toLowerCase()}</Link><button onClick={restart}>Import another file</button></div>
        </section>
      ) : !preview ? (
        <section className="card">
          <Field label="CSV file" hint={`The first row must hold column names. Up to 10,000 rows. ${unique ? `Rows with a known ${unique} update that ${type.singular.toLowerCase()} instead of adding another.` : 'Every row adds a new record.'}`}>
            {(id) => <input id={id} type="file" accept=".csv,text/csv" disabled={busy} onChange={(e) => void choose(e.target.files?.[0])} />}
          </Field>
        </section>
      ) : (
        <form className="card" onSubmit={onSubmit(() => run(async () => setResult(await api('POST', `/import/${type.key}`, { text, mapping: preview.mapping, dateOrder }))))}>
          <h2>Match columns to fields</h2>
          <p>{preview.rows.toLocaleString()} row{preview.rows === 1 ? '' : 's'} found. Blank cells never erase what is already there. You will own every new record.</p>
          <table className="stack">
            <thead><tr><th>Column in file</th><th>Example</th><th>Goes into</th></tr></thead>
            <tbody>{preview.headers.map((header, i) => (
              <tr key={i}>
                <th scope="row">{header || `Column ${i + 1}`}</th><td data-label="Example" className="muted">{preview.sample.map((r) => r[i]).filter(Boolean).slice(0, 2).join(', ')}</td>
                <td data-label="Goes into"><select aria-label={`Field for ${header}`} value={preview.mapping[i] ?? ''} onChange={(e) => setPreview({ ...preview, mapping: preview.mapping.map((m, j) => (j === i ? e.target.value || null : m)) })}>
                  <option value="">Skip this column</option>
                  {fields.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
                  {type.key !== 'company' && <option value="_company">Company (link by name)</option>}
                </select></td>
              </tr>
            ))}</tbody>
          </table>
          {hasDate && <Field label="Dates in the file look like">{(id) => (
            <select id={id} value={dateOrder} onChange={(e) => setDateOrder(e.target.value)}>
              <option value="ymd">2026-03-31</option><option value="dmy">31/03/2026</option><option value="mdy">03/31/2026</option>
            </select>
          )}</Field>}
          <footer><button type="button" onClick={restart}>Choose another file</button><button className="primary" disabled={busy}>{busy ? 'Importing…' : 'Import'}</button></footer>
        </form>
      )}
    </>
  );
}
