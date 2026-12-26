/**
 * A vendor's competence records on the roster screen (issue #334, vendor-spec.md's #334 note):
 * staff open a vendor's records, keep a new one, and withdraw one. A record is never edited, so
 * the screen offers no edit: a mistake is a withdrawal and a new record. The wording is
 * `competence-view.ts`'s.
 */
import { useState, type FormEvent } from 'react';

import { api, type CompetenceView } from './api.js';
import {
  COMPETENCE_CAVEAT,
  competenceLine,
  competenceStateLabel,
  readCompetenceForm,
} from './competence-view.js';
import { formatDeadline } from './jobs.js';
import { useAction } from './use-action.js';

const EMPTY = {
  role: 'translator',
  src: '',
  tgt: '',
  specialty: '',
  qualification: '',
  evidenceRef: '',
  validUntil: '',
};

export function VendorCompetences({
  accountId,
  name,
}: {
  accountId: number;
  name: string;
}) {
  const action = useAction();
  const [records, setRecords] = useState<CompetenceView[] | null>(null);
  const toggle = async () => {
    if (records) return setRecords(null);
    const answer = await action.run((token) => api.competences(token, accountId));
    if (answer) setRecords(answer.competences);
  };
  const today = new Date().toISOString().slice(0, 10);
  return (
    <div className="competences">
      <button
        type="button"
        className="link"
        disabled={action.busy}
        aria-expanded={records !== null}
        onClick={() => void toggle()}
      >
        {records ? 'Hide competence records' : 'Competence records'}
      </button>
      {action.error && (
        <span className="error" role="alert">
          {action.error}
        </span>
      )}
      {records && (
        <div className="competence-panel">
          <h3>Competence records of {name}</h3>
          {records.length === 0 ? (
            <p className="muted">No record kept yet.</p>
          ) : (
            <ul>
              {records.map((r) => (
                <CompetenceEntry
                  key={r.id}
                  accountId={accountId}
                  record={r}
                  state={competenceStateLabel(r, today)}
                  onChanged={(next) =>
                    setRecords(
                      (all) => all && all.map((x) => (x.id === next.id ? next : x)),
                    )
                  }
                />
              ))}
            </ul>
          )}
          <CompetenceForm
            accountId={accountId}
            onKept={(kept) => setRecords((all) => [...(all ?? []), kept])}
          />
          <p className="muted">{COMPETENCE_CAVEAT}</p>
        </div>
      )}
    </div>
  );
}

function CompetenceEntry({
  accountId,
  record,
  state,
  onChanged,
}: {
  accountId: number;
  record: CompetenceView;
  state: string;
  onChanged: (next: CompetenceView) => void;
}) {
  const action = useAction();
  const withdraw = async () => {
    const answer = await action.run((token) =>
      api.withdrawCompetence(token, accountId, record.id),
    );
    if (answer) onChanged(answer.competence);
  };
  return (
    <li>
      <span>{competenceLine(record)}</span>{' '}
      <span className="muted">
        ({state}; kept by {record.recordedBy} on {formatDeadline(record.recordedAt)}
        {record.withdrawn &&
          `; withdrawn by ${record.withdrawn.by} on ${formatDeadline(record.withdrawn.at)}`}
        )
      </span>{' '}
      {!record.withdrawn && (
        <button
          type="button"
          className="link"
          disabled={action.busy}
          onClick={() => void withdraw()}
        >
          Withdraw
        </button>
      )}
      {action.error && (
        <span className="error" role="alert">
          {action.error}
        </span>
      )}
    </li>
  );
}

function CompetenceForm({
  accountId,
  onKept,
}: {
  accountId: number;
  onKept: (kept: CompetenceView) => void;
}) {
  const action = useAction();
  const [form, setForm] = useState(EMPTY);
  const [problem, setProblem] = useState<string | null>(null);
  const field = (key: keyof typeof EMPTY) => ({
    id: `competence-${accountId}-${key}`,
    value: form[key],
    onChange: (e: { target: { value: string } }) =>
      setForm((f) => ({ ...f, [key]: e.target.value })),
  });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const draft = readCompetenceForm(form);
    if (typeof draft === 'string') return setProblem(draft);
    setProblem(null);
    const answer = await action.run((token) =>
      api.recordCompetence(token, accountId, draft),
    );
    if (answer) {
      onKept(answer.competence);
      setForm(EMPTY);
    }
  };
  const id = (key: string) => `competence-${accountId}-${key}`;
  return (
    <form className="competence-form" onSubmit={(e) => void submit(e)}>
      <h4>Keep a record</h4>
      <label htmlFor={id('role')}>Role</label>
      <select {...field('role')}>
        <option value="translator">Translator</option>
        <option value="reviser">Reviser</option>
      </select>
      <label htmlFor={id('src')}>From</label>
      <input {...field('src')} size={6} placeholder="en" />
      <label htmlFor={id('tgt')}>Into</label>
      <input {...field('tgt')} size={6} placeholder="de" />
      <label htmlFor={id('specialty')}>Specialty (optional)</label>
      <input {...field('specialty')} />
      <label htmlFor={id('qualification')}>Qualification, in your words</label>
      <input {...field('qualification')} maxLength={200} />
      <label htmlFor={id('evidenceRef')}>Where the evidence is filed</label>
      <input {...field('evidenceRef')} maxLength={200} />
      <label htmlFor={id('validUntil')}>Holds until (optional)</label>
      <input {...field('validUntil')} type="date" />
      <button type="submit" disabled={action.busy}>
        Keep record
      </button>
      {(problem ?? action.error) && (
        <p className="error" role="alert">
          {problem ?? action.error}
        </p>
      )}
    </form>
  );
}
