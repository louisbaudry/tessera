/**
 * One statement of locked payables, as the owner reads and prints it (issue #158;
 * `vendor-spec.md`, the #158 note). The page is the printable copy: the browser's
 * own print, with the application's chrome hidden by the print styles, so no PDF
 * library. Its lines are the payables frozen at issue, with their live paid state;
 * the CSV is the pay run's columns for those lines.
 */
import { useCallback, useState } from 'react';

import { api, type StatementDetail } from './api.js';
import { formatDeadline } from './jobs.js';
import { amountLabel, amountNote, statusLabel, totalLines } from './payables.js';
import {
  ownerCanWithdraw,
  periodLabel,
  statementStatusLabel,
} from './statements-view.js';
import { useAction } from './use-action.js';
import { useLoad } from './use-load.js';

export function Statement({ id }: { id: number }) {
  // Bumped after a withdrawal. It is the body's key, so the statement is read again
  // from the server rather than patched here.
  const [version, setVersion] = useState(0);
  return (
    <StatementBody key={version} id={id} onChanged={() => setVersion((v) => v + 1)} />
  );
}

function StatementBody({ id, onChanged }: { id: number; onChanged: () => void }) {
  const load = useLoad(
    useCallback((token, signal) => api.statement(token, id, signal), [id]),
  );
  if (load.state === 'loading') return <p className="muted">Loading{'…'}</p>;
  if (load.state === 'error') return <p className="error">{load.message}</p>;
  const s = load.data.statement;
  return (
    <div className="page statement">
      <h1>Statement #{s.id}</h1>
      <dl className="statement-head">
        <dt>Vendor</dt>
        <dd>{s.vendor ?? 'No longer on the roster'}</dd>
        <dt>Payables locked</dt>
        <dd>{periodLabel(s.periodFrom, s.periodTo)}</dd>
        <dt>Issued</dt>
        <dd>
          {formatDeadline(s.issuedAt)}
          {s.issuedBy ? ` by ${s.issuedBy}` : ''}
        </dd>
        <dt>State</dt>
        <dd>{statementStatusLabel(s.status)}</dd>
      </dl>
      <div className="ledger-actions no-print">
        <button type="button" onClick={() => window.print()}>
          Print
        </button>
        <DownloadCsv id={s.id} />
        {ownerCanWithdraw(s.status) && <WithdrawButton id={s.id} onDone={onChanged} />}
      </div>
      <Lines statement={s} />
      {s.events.length > 0 && (
        <section>
          <h2>History</h2>
          <ul className="statement-events">
            {s.events.map((e, i) => (
              <li key={i}>
                {formatDeadline(e.at)}: {statementStatusLabel(e.kind)}
                {e.note ? ` \u2014 ${e.note}` : ''}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function Lines({ statement }: { statement: StatementDetail }) {
  return (
    <section>
      <h2>Jobs</h2>
      <table className="ledger totals" aria-label="Totals by currency">
        <thead>
          <tr>
            <th>Currency</th>
            <th className="num">Jobs</th>
            <th className="num">Unpaid</th>
            <th className="num">Paid</th>
            <th className="num">Total</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {totalLines(statement.totals).map((l) => (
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
      <table className="ledger" aria-label="Payables on this statement">
        <thead>
          <tr>
            <th>Job</th>
            <th className="num">Words</th>
            <th className="num">Amount</th>
            <th>Locked</th>
            <th>Paid</th>
          </tr>
        </thead>
        <tbody>
          {statement.payables.map((row) => {
            const note = amountNote(row);
            return (
              <tr key={row.assignment}>
                <td>{row.project}</td>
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
                <td>{statusLabel(row)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

/** The statement's lines as CSV, fetched with the session's token and saved by the browser. */
function DownloadCsv({ id }: { id: number }) {
  const action = useAction();
  const download = async () => {
    const text = await action.run((token) => api.statementCsv(token, id));
    if (text === null) return;
    const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `statement-${id}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <>
      <button type="button" disabled={action.busy} onClick={() => void download()}>
        Download CSV
      </button>
      {action.error && <span className="error">{action.error}</span>}
    </>
  );
}

/** Withdraws the statement so its payables can be stated again. A second click confirms. */
function WithdrawButton({ id, onDone }: { id: number; onDone: () => void }) {
  const action = useAction();
  const [confirming, setConfirming] = useState(false);
  const withdraw = async () => {
    const done = await action.run((token) => api.withdrawStatement(token, id));
    if (done) onDone();
  };
  if (!confirming) {
    return (
      <button type="button" className="link" onClick={() => setConfirming(true)}>
        Withdraw
      </button>
    );
  }
  return (
    <span className="reopen-confirm">
      <button type="button" disabled={action.busy} onClick={() => void withdraw()}>
        Withdraw statement
      </button>
      <button
        type="button"
        className="link"
        disabled={action.busy}
        onClick={() => setConfirming(false)}
      >
        Keep
      </button>
      {action.error && <span className="error">{action.error}</span>}
    </span>
  );
}
