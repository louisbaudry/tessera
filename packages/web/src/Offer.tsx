/**
 * Offering a project to a vendor (issue #434, `vendor-spec.md`'s #434 note): every roster vendor with
 * whether they fit the job, what their card would pay for it now, and for an admin the margin that
 * leaves at the client's price, each with an Offer button. Fit and estimate are advice: nothing here
 * hides, sorts or refuses a vendor. The one gate is the server's, the client's vendor pool, and this
 * screen asks before overriding it. The pay is the server's to work out; this screen only words it.
 */
import { useCallback, useState } from 'react';

import { api, ApiError } from './api.js';
import {
  deadlineFor,
  estimateNote,
  estimateText,
  isLoss,
  marginText,
  offerRows,
  wordsLine,
  type OfferRow,
} from './offer-view.js';
import { priceText } from './margins-view.js';
import { useSession } from './session-context.js';
import { useLoad } from './use-load.js';

/** Where one vendor's offer stands on this screen. */
type Sent =
  | { readonly state: 'sending' }
  | { readonly state: 'sent'; readonly id: number }
  | { readonly state: 'outside_pool' }
  | { readonly state: 'failed'; readonly message: string };

export function Offer({ project }: { project: string }) {
  const { token, signOut } = useSession();

  const estimates = useLoad(
    useCallback(
      (t: string, signal: AbortSignal) => api.offerEstimates(t, project, signal),
      [project],
    ),
  );
  const [deadline, setDeadline] = useState('');
  // The fit is read again whenever the deadline changes: time off is judged over the job's days,
  // which end at the deadline (issue #439). The estimate does not depend on it, so it is not reloaded.
  const fit = useLoad(
    useCallback(
      (t: string, signal: AbortSignal) => api.eligibility(t, project, deadline, signal),
      [project, deadline],
    ),
  );
  const [instructions, setInstructions] = useState('');
  const [sent, setSent] = useState<ReadonlyMap<number, Sent>>(new Map());

  const mark = (accountId: number, state: Sent) =>
    setSent((m) => new Map(m).set(accountId, state));

  const offer = (row: OfferRow, overrideClientPool: boolean) => {
    mark(row.accountId, { state: 'sending' });
    api
      .offerTo(token, {
        project,
        accountId: row.accountId,
        deadline: deadlineFor(deadline),
        instructions: instructions.trim() === '' ? null : instructions,
        overrideClientPool,
      })
      .then(
        ({ assignment }) => mark(row.accountId, { state: 'sent', id: assignment.id }),
        (err: unknown) => {
          if (err instanceof ApiError && err.status === 401) return signOut();
          const outside =
            err instanceof ApiError &&
            err.status === 409 &&
            Array.isArray(
              (err.body as { outsideClientPool?: unknown } | null)?.outsideClientPool,
            );
          mark(
            row.accountId,
            outside
              ? { state: 'outside_pool' }
              : {
                  state: 'failed',
                  message: err instanceof Error ? err.message : String(err),
                },
          );
        },
      );
  };

  const fitData = fit.state === 'done' ? fit.data : null;
  const estData = estimates.state === 'done' ? estimates.data : null;
  const rows = offerRows(fitData, estData);
  // The price is in the estimates only for an admin; its absence is what hides the column.
  const price = estData?.price;
  const showsMargin = estData !== null && 'price' in estData;

  return (
    <div className="page offer">
      <h1>Offer {project}</h1>
      <p className="muted">
        Every vendor on your roster, with whether they fit this job and what their rate
        card would pay for it today. Both are advice: you can offer the job to anyone. The
        pay locks when the job is delivered, from the rates of the day it was offered, so
        it can differ from this estimate if the rates or the memories change.
      </p>

      <h2>The job</h2>
      <div className="inline-form">
        <label htmlFor="offer-deadline">Deadline</label>
        <input
          id="offer-deadline"
          type="date"
          value={deadline}
          onChange={(e) => setDeadline(e.target.value)}
        />
        <label htmlFor="offer-instructions">Instructions</label>
        <input
          id="offer-instructions"
          value={instructions}
          placeholder="None"
          onChange={(e) => setInstructions(e.target.value)}
        />
      </div>
      {estimates.state === 'loading' && (
        <p className="muted" role="status">
          Working out the pay from the project{'\u2019'}s memories{'\u2026'}
        </p>
      )}
      {estimates.state === 'error' && (
        <p className="error" role="alert">
          The pay could not be worked out: {estimates.message}
        </p>
      )}
      {estData && !estData.perWord && (
        <p className="muted">
          {estData.pair.src} has no word count, so a rate per word prices nothing here.
        </p>
      )}
      {estData && wordsLine(estData) && <p className="muted">{wordsLine(estData)}</p>}
      {showsMargin && (
        <p>
          The client pays: <strong>{priceText(price ?? null)}</strong>
          {price === null && ' (set it on the Margins page)'}
        </p>
      )}

      <h2>Vendors</h2>
      {fit.state === 'loading' && <p className="muted">Loading{'\u2026'}</p>}
      {fit.state === 'error' && (
        <p className="error" role="alert">
          {fit.message}
        </p>
      )}
      {fit.state !== 'loading' && rows.length === 0 && (
        <p className="muted">There is nobody on your roster yet.</p>
      )}
      {rows.length > 0 && (
        <table className="ledger" aria-label="Vendors for this job">
          <thead>
            <tr>
              <th>Vendor</th>
              <th>Fit</th>
              <th>Pay estimate</th>
              {showsMargin && <th>Margin</th>}
              <th>Offer</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const e = row.estimate;
              const note = e ? estimateNote(e) : null;
              const state = sent.get(row.accountId);
              return (
                <tr key={row.accountId}>
                  <td>
                    {row.name}
                    {row.record && <div className="muted">{row.record}</div>}
                  </td>
                  <td>{row.fit}</td>
                  <td className="num">
                    {e
                      ? estimateText(e)
                      : estimates.state === 'loading'
                        ? '\u2026'
                        : '\u2014'}
                    {note && <div className="muted">{note}</div>}
                  </td>
                  {showsMargin && (
                    <td className={e && isLoss(e) ? 'num error' : 'num'}>
                      {e ? marginText(e, price) : '\u2014'}
                    </td>
                  )}
                  <td>
                    <OfferCell
                      name={row.name}
                      state={state}
                      onOffer={(override) => offer(row, override)}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** One vendor's Offer button, and what came of it. */
function OfferCell({
  name,
  state,
  onOffer,
}: {
  name: string;
  state: Sent | undefined;
  onOffer: (overrideClientPool: boolean) => void;
}) {
  if (state?.state === 'sent') return <span role="status">Offered (job {state.id})</span>;
  if (state?.state === 'outside_pool') {
    return (
      <div role="alert">
        <p>
          {name} is not in this client{'\u2019'}s vendor pool.
        </p>
        <button type="button" onClick={() => onOffer(true)}>
          Offer anyway
        </button>
      </div>
    );
  }
  return (
    <>
      <button
        type="button"
        disabled={state?.state === 'sending'}
        aria-label={`Offer to ${name}`}
        onClick={() => onOffer(false)}
      >
        Offer
      </button>
      {state?.state === 'failed' && (
        <p className="error" role="alert">
          {state.message}
        </p>
      )}
    </>
  );
}
