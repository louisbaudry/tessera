/**
 * A project's revisers (issue #447, `v1-spec.md` §7.12): the roster vendors its staff have given
 * the `reviser` scope, who open the project and mark segments revised, and the form that gives
 * or withdraws it. A plain grant, as Louis chose: no offer and no pay. The server refuses the
 * project's translator and says why; this screen only shows the answer.
 */
import { useCallback, useState } from 'react';

import { api, type ProjectReviser } from './api.js';
import { reviserChoices, vendorLabel } from './revision.js';
import { useAction } from './use-action.js';
import { useLoad } from './use-load.js';

export function ProjectRevisers({ project }: { project: string }) {
  const loaded = useLoad(
    useCallback(
      (token, signal) =>
        Promise.all([
          api.revisers(token, project, signal),
          api.rosterVendors(token, signal),
        ]),
      [project],
    ),
  );
  // What the last change answered, over what was loaded.
  const [changed, setChanged] = useState<readonly ProjectReviser[] | null>(null);
  const [picked, setPicked] = useState('');
  const action = useAction();

  if (loaded.state === 'loading')
    return <p className="muted">Loading revisers{'\u2026'}</p>;
  if (loaded.state === 'error') return <p className="error">{loaded.message}</p>;

  const [{ revisers: initial }, { vendors }] = loaded.data;
  const revisers = changed ?? initial;
  const choices = reviserChoices(
    vendors,
    revisers.map((r) => r.accountId),
  );
  const choice = choices.some((c) => String(c.accountId) === picked)
    ? Number(picked)
    : (choices[0]?.accountId ?? null);

  const change = async (accountId: number, on: boolean) => {
    const answer = await action.run((t) => api.setReviser(t, project, accountId, on));
    if (answer) setChanged(answer.revisers);
  };

  return (
    <section className="panel" aria-label="Revisers">
      <h2>Revisers</h2>
      <p className="hint">
        A reviser is a vendor who opens this project, corrects it and marks segments
        revised. They see nothing else of yours, and the project{'\u2019'}s translator
        cannot be one.
      </p>
      {revisers.length === 0 ? (
        <p className="muted">No vendor revises this project.</p>
      ) : (
        <ul>
          {revisers.map((r) => {
            const label = vendorLabel(r.accountId, r.displayName);
            return (
              <li key={r.accountId}>
                <span>{label}</span>
                <button
                  type="button"
                  className="link"
                  disabled={action.busy}
                  aria-label={`Withdraw ${label}'s reviser access`}
                  onClick={() => void change(r.accountId, false)}
                >
                  Withdraw
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {choice === null ? (
        <p className="muted">
          {vendors.length === 0
            ? 'Your roster has no vendor yet.'
            : 'Every vendor on your roster revises this project.'}
        </p>
      ) : (
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            void change(choice, true);
          }}
        >
          <label>
            Vendor{' '}
            <select value={choice} onChange={(e) => setPicked(e.target.value)}>
              {choices.map((c) => (
                <option key={c.accountId} value={c.accountId}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" disabled={action.busy}>
            Make reviser
          </button>
        </form>
      )}
      {action.error && (
        <p className="error" role="alert">
          {action.error}
        </p>
      )}
    </section>
  );
}
