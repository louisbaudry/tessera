/**
 * An admin's margin report (issue #154, `vendor-spec.md`'s #154 note): each project's client price,
 * typed here, against the pay that locked when its jobs were delivered, with totals per currency.
 * Nothing is converted: a project paid in a currency other than its price says so and has no margin.
 * The margin is the server's; this screen words it and sets the price and the client number. A pm
 * never reaches it (the shell hides it and the server refuses it).
 */
import { useCallback, useState, type FormEvent } from 'react';

import { api, ApiError } from './api.js';
import {
  amountText,
  clientText,
  isLoss,
  leftOutLine,
  marginNotes,
  marginText,
  pairText,
  payText,
  priceText,
  readClient,
  readPrice,
  totalLine,
  type MarginProject,
} from './margins-view.js';
import { useSession } from './session-context.js';
import { useLoad } from './use-load.js';

/** The client number and price of one project, saved together. */
function PriceForm({
  project,
  onSaved,
}: {
  project: MarginProject;
  onSaved: () => void;
}) {
  const { token, signOut } = useSession();
  const [client, setClient] = useState(
    project.clientId === null ? '' : String(project.clientId),
  );
  const [amount, setAmount] = useState(amountText(project.price));
  const [currency, setCurrency] = useState(project.price?.currency ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = (e: FormEvent) => {
    e.preventDefault();
    const c = readClient(client);
    if ('error' in c) return setError(c.error);
    const p = readPrice(amount, currency);
    if ('error' in p) return setError(p.error);
    setBusy(true);
    setError(null);
    // Each is its own setting with its own log entry, so only what changed is sent.
    const priceChanged =
      (p.price === null) !== (project.price === null) ||
      (p.price !== null &&
        project.price !== null &&
        (p.price.amountMicros !== project.price.amountMicros ||
          p.price.currency !== project.price.currency));
    Promise.all([
      c.clientId !== project.clientId
        ? api.setPortalClient(token, project.name, c.clientId)
        : null,
      priceChanged ? api.setClientPrice(token, project.name, p.price) : null,
    ]).then(
      () => {
        setBusy(false);
        onSaved();
      },
      (err: unknown) => {
        if (err instanceof ApiError && err.status === 401) return signOut();
        setError(err instanceof Error ? err.message : String(err));
        setBusy(false);
      },
    );
  };

  const id = (field: string) => `margin-${field}-${project.name}`;
  return (
    <form className="inline-form" onSubmit={save}>
      <label htmlFor={id('client')}>Portal client number</label>
      <input
        id={id('client')}
        inputMode="numeric"
        value={client}
        placeholder="None"
        onChange={(e) => setClient(e.target.value)}
      />
      <label htmlFor={id('amount')}>Price the client pays</label>
      <input
        id={id('amount')}
        inputMode="decimal"
        value={amount}
        placeholder="No price"
        onChange={(e) => setAmount(e.target.value)}
      />
      <label htmlFor={id('currency')}>Currency</label>
      <input
        id={id('currency')}
        value={currency}
        placeholder="EUR"
        maxLength={3}
        size={4}
        onChange={(e) => setCurrency(e.target.value)}
      />
      <button type="submit" disabled={busy}>
        Save
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

/** Picks a project and opens its form. */
function SetPrice({
  projects,
  onSaved,
}: {
  projects: MarginProject[];
  onSaved: () => void;
}) {
  const [picked, setPicked] = useState('');
  const project = projects.find((p) => p.name === picked) ?? null;
  return (
    <section>
      <h2>Set a price</h2>
      <p className="muted">
        What the client pays for the whole project, as agreed with them. Leave the price
        empty to remove it.
      </p>
      <div className="inline-form">
        <label htmlFor="margin-project">Project</label>
        <select
          id="margin-project"
          value={project?.name ?? ''}
          onChange={(e) => setPicked(e.target.value)}
        >
          <option value="">Choose a project</option>
          {projects.map((p) => (
            <option key={p.name} value={p.name}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
      {project && <PriceForm key={project.name} project={project} onSaved={onSaved} />}
    </section>
  );
}

export function Margins() {
  // A save reloads the report: the margin is the server's to work out.
  const [version, setVersion] = useState(0);
  const report = useLoad(
    useCallback(
      (token: string, signal: AbortSignal) => api.margins(token, signal),
      // eslint-disable-next-line react-hooks/exhaustive-deps -- `version` is the reload key
      [version],
    ),
  );
  if (report.state === 'loading') return <p className="muted">Loading{'…'}</p>;
  if (report.state === 'error') return <p className="error">{report.message}</p>;
  const { projects, totals } = report.data;
  const leftOut = leftOutLine(projects);

  return (
    <div className="page margins">
      <h1>Margins</h1>
      <p className="muted">
        What each project earns: the price the client pays, which you type here, less what
        its jobs cost when they were delivered. Amounts are never converted, so a project
        paid in a currency other than its price has no margin, and totals are kept per
        currency.
      </p>
      {projects.length === 0 ? (
        <p className="muted">There are no projects yet.</p>
      ) : (
        <>
          <h2>Totals</h2>
          {totals.length === 0 ? (
            <p className="muted">No project has a margin yet.</p>
          ) : (
            <ul>
              {totals.map((t) => (
                <li key={t.currency}>
                  <strong>{t.currency}</strong> {totalLine(t)}
                </li>
              ))}
            </ul>
          )}
          {leftOut && <p className="muted">{leftOut}</p>}
          <h2>Projects</h2>
          <table className="ledger" aria-label="Margin by project">
            <thead>
              <tr>
                <th>Project</th>
                <th>Client</th>
                <th>Pair</th>
                <th>Price</th>
                <th>Pay</th>
                <th>Margin</th>
              </tr>
            </thead>
            <tbody>
              {projects.map((p) => {
                const notes = marginNotes(p);
                return (
                  <tr key={p.name}>
                    <td>{p.name}</td>
                    <td>{clientText(p.clientId)}</td>
                    <td>{pairText(p)}</td>
                    <td className="num">{priceText(p.price)}</td>
                    <td className="num">{payText(p.pay)}</td>
                    <td className={isLoss(p) ? 'num error' : 'num'}>
                      {marginText(p)}
                      {notes.map((n) => (
                        <span key={n} className="muted">
                          <br />
                          {n}
                        </span>
                      ))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <SetPrice projects={projects} onSaved={() => setVersion((v) => v + 1)} />
        </>
      )}
    </div>
  );
}
