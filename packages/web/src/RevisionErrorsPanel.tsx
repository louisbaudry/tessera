/**
 * The revision errors panel (issue #449, `v1-spec.md` §7.14): the errors revisers recorded
 * on the file's segments, each a jump to its segment, and for whoever may revise, a form
 * that records one on the segment in hand (the open one, else the row under the cursor)
 * and a way to take one back. Docked under the grid like the QA panel. What it lists is
 * `revision-errors.ts`'s; this is rendering.
 */
import type { ErrorCategory, ErrorSeverity } from '@cat-tool/core/model';
import { useMemo, useState, type FormEvent } from 'react';

import type { RevisionErrorView } from './api.js';
import {
  CATEGORY_CHOICES,
  CATEGORY_HINT,
  CATEGORY_LABEL,
  panelErrors,
  SEVERITY_CHOICES,
  SEVERITY_LABEL,
} from './revision-errors.js';

export function RevisionErrorsPanel({
  errors,
  positions,
  target,
  canRevise,
  busy,
  failure,
  onRecord,
  onWithdraw,
  onJump,
}: {
  errors: readonly RevisionErrorView[];
  /** Segment id → index in the file. */
  positions: ReadonlyMap<number, number>;
  /** The segment an error would be recorded on, or null with none in hand. */
  target: number | null;
  canRevise: boolean;
  busy: boolean;
  /** Why the last write was refused, if it was. */
  failure: string | null;
  /** Resolves true once stored, so the form clears its note. */
  onRecord: (
    segmentId: number,
    error: { category: ErrorCategory; severity: ErrorSeverity; note: string | null },
  ) => Promise<boolean>;
  onWithdraw: (error: RevisionErrorView) => void;
  onJump: (segmentId: number) => void;
}) {
  const [category, setCategory] = useState<ErrorCategory>('accuracy');
  const [severity, setSeverity] = useState<ErrorSeverity>('minor');
  const [note, setNote] = useState('');
  const shown = useMemo(() => panelErrors(errors, positions), [errors, positions]);
  const targetNumber = target === null ? null : (positions.get(target) ?? null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (target === null) return;
    const trimmed = note.trim();
    if (
      await onRecord(target, {
        category,
        severity,
        note: trimmed === '' ? null : trimmed,
      })
    ) {
      setNote('');
    }
  };

  return (
    <section className="qa-panel revision-errors" aria-label="Revision errors">
      {canRevise && (
        <form className="inline-form" onSubmit={(e) => void submit(e)}>
          <span>
            {targetNumber === null
              ? 'Open a segment, or move to one, to record an error in it.'
              : `Record an error in segment ${targetNumber + 1}:`}
          </span>
          <label>
            Category{' '}
            <select
              value={category}
              title={CATEGORY_HINT[category]}
              onChange={(e) => setCategory(e.target.value as ErrorCategory)}
            >
              {CATEGORY_CHOICES.map((c) => (
                <option key={c} value={c} title={CATEGORY_HINT[c]}>
                  {CATEGORY_LABEL[c]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Severity{' '}
            <select
              value={severity}
              onChange={(e) => setSeverity(e.target.value as ErrorSeverity)}
            >
              {SEVERITY_CHOICES.map((s) => (
                <option key={s} value={s}>
                  {SEVERITY_LABEL[s]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Note{' '}
            <input
              type="text"
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <button type="submit" disabled={busy || target === null}>
            Record error
          </button>
        </form>
      )}
      {failure && (
        <p className="error" role="alert">
          {failure}
        </p>
      )}
      {shown.length === 0 ? (
        <p className="muted">No revision error recorded in this file.</p>
      ) : (
        <ul className="qa-list">
          {shown.map((e) => (
            <li key={e.id}>
              <button type="button" className="link" onClick={() => onJump(e.segmentId)}>
                Segment {e.position}
              </button>{' '}
              <strong>{CATEGORY_LABEL[e.category]}</strong>,{' '}
              {SEVERITY_LABEL[e.severity].toLowerCase()}
              {e.note && (
                <span className="muted">
                  {' '}
                  {'\u2014'} {e.note}
                </span>
              )}
              {canRevise && (
                <>
                  {' '}
                  <button
                    type="button"
                    className="link"
                    disabled={busy}
                    aria-label={`Withdraw the ${CATEGORY_LABEL[e.category].toLowerCase()} error in segment ${e.position}`}
                    onClick={() => onWithdraw(e)}
                  >
                    Withdraw
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
