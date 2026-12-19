/**
 * A vendor's own payment record (backlog #113; `vendor-spec.md`, the #112
 * note): per job the amount that locked at delivery, whether the owner has
 * paid it, the day it was paid and how long that took, with one total per
 * currency. Their rows only, across every owner who engages them; the server
 * never sends another vendor's row or an owner's total. Below it, the statements
 * owners have issued them (issue #158), each to confirm or to dispute with a note.
 */
import { useCallback, useState, type FormEvent } from 'react';

import { api, type VendorPaymentRow, type VendorStatement } from './api.js';
import { formatDeadline } from './jobs.js';
import { amountLabel, amountNote, statusLabel, totalLines } from './payables.js';
import { formatRoute } from './route.js';
import {
  disputeProblem,
  periodLabel,
  vendorCanAnswer,
  vendorStatusLabel,
} from './statements-view.js';
import { useAction } from './use-action.js';
import { useLoad } from './use-load.js';

export function Payments() {
  const load = useLoad(
    useCallback((token, signal) => api.vendorPayments(token, signal), []),
  );
  if (load.state === 'loading') return <p className="muted">Loading{'…'}</p>;
  if (load.state === 'error') return <p className="error">{load.message}</p>;
  const { payments, totals } = load.data;
  return (
    <div className="page payments">
      <h1>Your payments</h1>
      {payments.length === 0 ? (
        <p className="muted">
          Nothing yet. The amount of a job is recorded here when you deliver it.
        </p>
      ) : (
        <>
          <table className="ledger totals" aria-label="Totals by currency">
            <thead>
              <tr>
                <th>Currency</th>
                <th className="num">Jobs</th>
                <th className="num">Awaiting payment</th>
                <th className="num">Paid</th>
                <th className="num">Total</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {totalLines(totals).map((l) => (
                <tr key={l.key}>
                  <th scope="row">{l.currency ?? 'No currency'}</th>
                  <td className="num">{l.count}</td>
                  <td className="num">{l.unpaid}</td>
                  <td className="num">{l.paid}</td>
                  <td className="num">{l.total}</td>
                  <td className="muted">{l.incomplete}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <table className="ledger" aria-label="Payments">
            <thead>
              <tr>
                <th>Job</th>
                <th className="num">Words</th>
                <th className="num">Amount</th>
                <th>Delivered</th>
                <th>Payment</th>
              </tr>
            </thead>
            <tbody>
              {payments.map((row) => (
                <PaymentLine key={`${row.tenantId}/${row.assignment}`} row={row} />
              ))}
            </tbody>
          </table>
        </>
      )}
      <VendorStatements />
    </div>
  );
}

/** The statements owners issued this vendor, newest first. */
function VendorStatements() {
  // Bumped after an answer, so the list is read again from the server.
  const [version, setVersion] = useState(0);
  return <StatementList key={version} onChanged={() => setVersion((v) => v + 1)} />;
}

function StatementList({ onChanged }: { onChanged: () => void }) {
  const load = useLoad(
    useCallback((token, signal) => api.vendorStatements(token, signal), []),
  );
  return (
    <section>
      <h2>Statements</h2>
      {load.state === 'loading' && <p className="muted">Loading{'…'}</p>}
      {load.state === 'error' && <p className="error">{load.message}</p>}
      {load.state === 'done' && load.data.statements.length === 0 && (
        <p className="muted">
          No statement yet. An owner may send you one listing the jobs of a period, for
          you to confirm or dispute.
        </p>
      )}
      {load.state === 'done' &&
        load.data.statements.map((s) => (
          <VendorStatementCard
            key={`${s.tenantId}/${s.id}`}
            statement={s}
            onChanged={onChanged}
          />
        ))}
    </section>
  );
}

function VendorStatementCard({
  statement: s,
  onChanged,
}: {
  statement: VendorStatement;
  onChanged: () => void;
}) {
  const dispute = s.events.find((e) => e.kind === 'disputed');
  return (
    <article className="statement-card" aria-label={`Statement ${s.id}`}>
      <h3>
        Statement #{s.id}: {periodLabel(s.periodFrom, s.periodTo)}
      </h3>
      <p>
        <span className={s.status === 'confirmed' ? 'chip status-delivered' : 'chip'}>
          {vendorStatusLabel(s.status)}
        </span>{' '}
        <span className="muted">issued {formatDeadline(s.issuedAt)}</span>
      </p>
      {dispute?.note && <p className="muted">Your note: {dispute.note}</p>}
      <table className="ledger" aria-label={`Jobs on statement ${s.id}`}>
        <thead>
          <tr>
            <th>Job</th>
            <th className="num">Words</th>
            <th className="num">Amount</th>
            <th>Delivered</th>
            <th>Payment</th>
          </tr>
        </thead>
        <tbody>
          {s.payables.map((row) => (
            <PaymentLine key={row.assignment} row={row} />
          ))}
        </tbody>
      </table>
      <p>
        Total:{' '}
        {totalLines(s.totals)
          .map((l) => (l.currency === null ? 'not priced' : l.total))
          .join(' + ')}
      </p>
      {vendorCanAnswer(s.status) && <Answer statement={s} onChanged={onChanged} />}
    </article>
  );
}

/** Confirm, or dispute with a note saying what is wrong. Either is final for the vendor. */
function Answer({
  statement: s,
  onChanged,
}: {
  statement: VendorStatement;
  onChanged: () => void;
}) {
  const action = useAction();
  const [disputing, setDisputing] = useState(false);
  const [note, setNote] = useState('');
  const problem = disputeProblem(note);
  const confirm = async () => {
    const done = await action.run((token) =>
      api.answerStatement(token, s.tenantId, s.id, 'confirm'),
    );
    if (done) onChanged();
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (problem !== null) return;
    const done = await action.run((token) =>
      api.answerStatement(token, s.tenantId, s.id, 'dispute', note.trim()),
    );
    if (done) onChanged();
  };
  if (!disputing) {
    return (
      <div className="ledger-actions">
        <button type="button" disabled={action.busy} onClick={() => void confirm()}>
          Confirm statement
        </button>
        <button type="button" className="link" onClick={() => setDisputing(true)}>
          Dispute
        </button>
        {action.error && (
          <span className="error" role="alert">
            {action.error}
          </span>
        )}
      </div>
    );
  }
  return (
    <form className="pay-form" onSubmit={(e) => void submit(e)}>
      <label className="grow">
        What is wrong
        <input
          type="text"
          value={note}
          maxLength={2000}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      <button type="submit" disabled={action.busy || problem !== null}>
        Send dispute
      </button>
      <button
        type="button"
        className="link"
        disabled={action.busy}
        onClick={() => setDisputing(false)}
      >
        Cancel
      </button>
      {action.error && (
        <span className="error" role="alert">
          {action.error}
        </span>
      )}
    </form>
  );
}

function PaymentLine({ row }: { row: VendorPaymentRow }) {
  const note = amountNote(row);
  return (
    <tr>
      <td>
        <a
          href={formatRoute({
            screen: 'job',
            tenantId: row.tenantId,
            id: row.assignment,
          })}
        >
          {row.project}
        </a>
      </td>
      <td className="num">{row.words}</td>
      <td className="num">
        {amountLabel(row)}
        {note && (
          <span className="flag" title={note}>
            {' '}
            incomplete
          </span>
        )}
      </td>
      <td className="when">{formatDeadline(row.lockedAt)}</td>
      <td>
        <span className={row.status === 'paid' ? 'chip status-delivered' : 'chip'}>
          {statusLabel(row)}
        </span>
      </td>
    </tr>
  );
}
