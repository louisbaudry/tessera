/**
 * The tenant's error scoring (issue #449, `vendor-spec.md`'s #449 note): the points each
 * severity weighs and an optional pass mark, which every vendor's revision score is read
 * under. An admin's alone, as the server holds; the rules are `core`'s
 * (`errorScoringProblem`), asked here only to say what the server would refuse.
 */
import {
  errorScoringProblem,
  ERROR_SEVERITIES,
  type ErrorSeverity,
} from '@cat-tool/core/model';
import { useCallback, useState, type FormEvent } from 'react';

import { api, type ErrorScoring } from './api.js';
import { SEVERITY_LABEL } from './revision-errors.js';
import { useAction } from './use-action.js';
import { useLoad } from './use-load.js';

export function ErrorScoringForm({ onSaved }: { onSaved: () => void }) {
  const loaded = useLoad(
    useCallback((token, signal) => api.errorScoring(token, signal), []),
  );
  if (loaded.state === 'loading') return null;
  if (loaded.state === 'error') return <p className="error">{loaded.message}</p>;
  return <Fields initial={loaded.data.scoring} onSaved={onSaved} />;
}

function Fields({ initial, onSaved }: { initial: ErrorScoring; onSaved: () => void }) {
  const [weights, setWeights] = useState<Record<ErrorSeverity, string>>({
    minor: String(initial.weights.minor),
    major: String(initial.weights.major),
    critical: String(initial.weights.critical),
  });
  const [passMark, setPassMark] = useState(
    initial.passMark === null ? '' : String(initial.passMark),
  );
  const [saved, setSaved] = useState(false);
  const action = useAction();

  const asked: ErrorScoring = {
    weights: {
      minor: Number(weights.minor),
      major: Number(weights.major),
      critical: Number(weights.critical),
    },
    passMark: passMark.trim() === '' ? null : Number(passMark),
  };
  const blank = ERROR_SEVERITIES.some((s) => weights[s].trim() === '');
  const problem = blank
    ? 'Give a weight for each severity.'
    : errorScoringProblem(asked.weights, asked.passMark);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (problem !== null) return;
    setSaved(false);
    const answer = await action.run((t) => api.setErrorScoring(t, asked));
    if (answer) {
      setSaved(true);
      onSaved();
    }
  };

  return (
    <section className="panel" aria-label="Revision score">
      <h2>Revision score</h2>
      <p className="hint">
        Each error a reviser records weighs these points by its severity; a vendor
        {'\u2019'}s score is the points per 1,000 words of the jobs signed off. A pass
        mark, if you set one, is only shown beside the score: nothing is refused or sorted
        by it.
      </p>
      <form className="inline-form" onSubmit={(e) => void submit(e)}>
        {ERROR_SEVERITIES.map((s) => (
          <label key={s}>
            {SEVERITY_LABEL[s]}{' '}
            <input
              type="number"
              min={0}
              max={100}
              step={1}
              inputMode="numeric"
              value={weights[s]}
              onChange={(e) => {
                setSaved(false);
                setWeights((w) => ({ ...w, [s]: e.target.value }));
              }}
            />
          </label>
        ))}
        <label>
          Pass mark (points per 1,000 words, empty for none){' '}
          <input
            type="number"
            min={0}
            max={1000}
            step="any"
            value={passMark}
            onChange={(e) => {
              setSaved(false);
              setPassMark(e.target.value);
            }}
          />
        </label>
        <button type="submit" disabled={action.busy || problem !== null}>
          Save
        </button>
      </form>
      {problem !== null && <p className="muted">{problem}</p>}
      {saved && (
        <p className="muted" role="status">
          Saved.
        </p>
      )}
      {action.error && (
        <p className="error" role="alert">
          {action.error}
        </p>
      )}
    </section>
  );
}
