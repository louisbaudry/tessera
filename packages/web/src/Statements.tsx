/**
 * The owner's statements of locked payables (issue #158; `vendor-spec.md`, the
 * #158 note): issue one for a vendor and a period, and see each one's state. A
 * statement lists the payables that locked in the period and are on no other live
 * statement; its lines never change once issued, and the vendor confirms or
 * disputes it. It is not an invoice: no tax, no number series, no legal claim.
 */
import { useCallback, useState, type FormEvent } from 'react';

import { api, type RosterVendor } from './api.js';
import { formatDeadline } from './jobs.js';
import { todayUtc } from './payables.js';
import { formatRoute } from './route.js';
import { periodLabel, periodProblem, statementStatusLabel } from './statements-view.js';
import { useAction } from './use-action.js';
import { useLoad } from './use-load.js';

export function Statements() {
  // Bumped after an issue, so the list is read again from the server.
  const [version, setVersion] = useState(0);
  return (
    <div className="page statements">
      <h1>Statements</h1>
      <p className="muted">
        A statement lists a vendor&rsquo;s locked payables for a period, for them to
        confirm or dispute. It records what is owed; it is not an invoice.
      </p>
      <IssueForm onIssued={() => setVersion((v) => v + 1)} />
      <StatementList key={version} />
    </div>
  );
}

function IssueForm({ onIssued }: { onIssued: () => void }) {
  const vendors = useLoad(
    useCallback((token, signal) => api.rosterVendors(token, signal), []),
  );
  const list: readonly RosterVendor[] =
    vendors.state === 'done' ? vendors.data.vendors : [];
  const today = todayUtc();
  const [vendor, setVendor] = useState('');
  const [from, setFrom] = useState(`${today.slice(0, 8)}01`);
  const [to, setTo] = useState(today);
  const action = useAction();
  const problem = vendor === '' ? 'Pick a vendor.' : periodProblem(from, to, today);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (problem !== null) return;
    const done = await action.run((token) =>
      api.issueStatement(token, { vendor: Number(vendor), from, to }),
    );
    if (done) {
      onIssued();
      window.location.hash = formatRoute({ screen: 'statement', id: done.statement.id });
    }
  };

  return (
    <section>
      <h2>Issue a statement</h2>
      <form className="ledger-filters" onSubmit={(e) => void submit(e)}>
        <label>
          Vendor
          <select value={vendor} onChange={(e) => setVendor(e.target.value)}>
            <option value="">Choose a vendor</option>
            {list.map((v) => (
              <option key={v.accountId} value={String(v.accountId)}>
                {v.displayName}
              </option>
            ))}
          </select>
        </label>
        <label>
          Locked from
          <input
            type="date"
            value={from}
            max={to || undefined}
            onChange={(e) => setFrom(e.target.value)}
          />
        </label>
        <label>
          to
          <input
            type="date"
            value={to}
            min={from || undefined}
            max={today}
            onChange={(e) => setTo(e.target.value)}
          />
        </label>
        <button type="submit" disabled={action.busy || problem !== null}>
          Issue statement
        </button>
        {vendor !== '' && problem && <span className="error">{problem}</span>}
        {action.error && (
          <span className="error" role="alert">
            {action.error}
          </span>
        )}
      </form>
    </section>
  );
}

function StatementList() {
  const load = useLoad(useCallback((token, signal) => api.statements(token, signal), []));
  if (load.state === 'loading') return <p className="muted">Loading{'…'}</p>;
  if (load.state === 'error') return <p className="error">{load.message}</p>;
  const { statements } = load.data;
  return (
    <section>
      <h2>Issued</h2>
      {statements.length === 0 ? (
        <p className="muted">No statement yet.</p>
      ) : (
        <table className="ledger" aria-label="Statements">
          <thead>
            <tr>
              <th>Statement</th>
              <th>Vendor</th>
              <th>Period</th>
              <th className="num">Jobs</th>
              <th>Issued</th>
              <th>State</th>
            </tr>
          </thead>
          <tbody>
            {statements.map((s) => (
              <tr key={s.id}>
                <td>
                  <a href={formatRoute({ screen: 'statement', id: s.id })}>#{s.id}</a>
                </td>
                <td>{s.vendor ?? 'No longer on the roster'}</td>
                <td>{periodLabel(s.periodFrom, s.periodTo)}</td>
                <td className="num">{s.lines}</td>
                <td className="when">{formatDeadline(s.issuedAt)}</td>
                <td>
                  <span
                    className={
                      s.status === 'confirmed' ? 'chip status-delivered' : 'chip'
                    }
                  >
                    {statementStatusLabel(s.status)}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
