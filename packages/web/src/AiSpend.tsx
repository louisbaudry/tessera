/**
 * An owner's view of what their draft runs spent (issue #150, `planning/translation-engine-spec.md`,
 * the #150 note): per project and in total, by engine, in tokens (characters for DeepL), with
 * how many replies were kept. Read only. Units, never text, and no price: Tessera holds none,
 * so an owner with a price list multiplies. A pm never reaches it (the shell hides it and
 * the server refuses it). Each project opens onto its per-call log: one line per reply, with
 * the segment's number and nothing of its text.
 *
 * It is also where an admin sets a project's spend limit (spec D43): each project shows what
 * it used against its limit in each unit, with a field to set, change or remove it, and a
 * project nothing was drafted in yet can be given one. The limit is held by the server's
 * draft run; this screen only sets it and words what the server reports.
 */
import { useCallback, useState, type FormEvent } from 'react';

import type { AiUsageUnit } from '@cat-tool/core';

import { api, ApiError } from './api.js';
import {
  appendPage,
  callOutcome,
  callTime,
  engineLabel,
  limitFieldLabel,
  limitLine,
  limitText,
  outcomeSummary,
  parseLimit,
  SPEND_UNITS,
  unitsLabel,
  withLimits,
  type CallRow,
  type SpendLimits,
  type SpendUnitState,
  type SpendUsage,
  type SpendView,
} from './ai-spend-view.js';
import { useSession } from './session-context.js';
import { useLoad } from './use-load.js';

/** A project's replies, loaded when asked for and a page older each time. */
function CallLog({ name }: { name: string }) {
  const { token, signOut } = useSession();
  const [rows, setRows] = useState<CallRow[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = (before: number | null) => {
    setBusy(true);
    setError(null);
    api.aiCalls(token, name, before).then(
      (page) => {
        setRows((shown) => appendPage(before === null ? [] : (shown ?? []), page));
        setNext(page.next);
        setBusy(false);
      },
      (err: unknown) => {
        if (err instanceof ApiError && err.status === 401) return signOut();
        setError(err instanceof Error ? err.message : String(err));
        setBusy(false);
      },
    );
  };

  if (rows === null)
    return (
      <>
        <button type="button" disabled={busy} onClick={() => load(null)}>
          Show each reply
        </button>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </>
    );
  return (
    <>
      <table className="ledger" aria-label={`${name}: each reply`}>
        <thead>
          <tr>
            <th>When</th>
            <th>Segment</th>
            <th>Engine</th>
            <th>Used</th>
            <th>Reply</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => (
            <tr key={c.id}>
              <td>{callTime(c.at)}</td>
              <td className="num">{c.segmentId}</td>
              <td>{engineLabel(c.engine, c.model)}</td>
              <td>{unitsLabel(c)}</td>
              <td>{callOutcome(c.outcome)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {next !== null && (
        <button type="button" disabled={busy} onClick={() => load(next)}>
          Older replies
        </button>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

function SpendTable({ usage, label }: { usage: SpendUsage; label: string }) {
  return (
    <table className="ledger" aria-label={label}>
      <thead>
        <tr>
          <th>Engine</th>
          <th>Used</th>
          <th>Replies</th>
        </tr>
      </thead>
      <tbody>
        {usage.rows.map((r) => (
          <tr key={`${r.engine}/${r.model}/${r.unit}`}>
            <td>{engineLabel(r.engine, r.model)}</td>
            <td>{unitsLabel(r)}</td>
            <td>{outcomeSummary(r)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** One unit's limit for a project: what was used against it, and a field to change it. */
function LimitField({
  name,
  unit,
  state,
  onChanged,
}: {
  name: string;
  unit: AiUsageUnit;
  state: SpendUnitState;
  onChanged: (limits: SpendLimits) => void;
}) {
  const { token, signOut } = useSession();
  const [text, setText] = useState(limitText(state.limit));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = `ai-limit-${name}-${unit}`;

  const save = (e: FormEvent) => {
    e.preventDefault();
    const limit = parseLimit(text);
    if (limit === undefined) {
      setError(
        'A limit is a whole number above zero. Leave the field empty for no limit.',
      );
      return;
    }
    setBusy(true);
    setError(null);
    api.setAiLimit(token, name, { unit, limit }).then(
      (limits) => {
        setText(limitText(limits[unit].limit));
        setBusy(false);
        onChanged(limits);
      },
      (err: unknown) => {
        if (err instanceof ApiError && err.status === 401) return signOut();
        setError(err instanceof Error ? err.message : String(err));
        setBusy(false);
      },
    );
  };

  return (
    <form className="inline-form ai-limit" onSubmit={save}>
      <p className={state.reached ? 'error' : undefined}>{limitLine(unit, state)}</p>
      <label htmlFor={id}>{limitFieldLabel(unit, name)}</label>
      <input
        id={id}
        inputMode="numeric"
        value={text}
        placeholder="No limit"
        onChange={(e) => setText(e.target.value)}
      />
      <button type="submit" disabled={busy}>
        Save limit
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

/** A project's limits, one field per unit. */
function Limits({
  name,
  limits,
  onChanged,
}: {
  name: string;
  limits: SpendLimits;
  onChanged: (limits: SpendLimits) => void;
}) {
  return (
    <>
      {SPEND_UNITS.map((unit) => (
        <LimitField
          key={unit}
          name={name}
          unit={unit}
          state={limits[unit]}
          onChanged={onChanged}
        />
      ))}
    </>
  );
}

/** Picks a project nothing was drafted in and gives it its first limit. */
function LimitAnother({
  others,
  onChanged,
}: {
  others: string[];
  onChanged: (name: string, limits: SpendLimits) => void;
}) {
  const [picked, setPicked] = useState('');
  // A project that was limited leaves the list; fall back to no choice.
  const name = others.includes(picked) ? picked : '';
  const none: SpendUnitState = { limit: null, spent: 0, reached: false };
  return (
    <section>
      <h2>Limit another project</h2>
      <p className="muted">
        A project nothing was drafted in yet. Give it a limit before its first run.
      </p>
      <div className="inline-form">
        <label htmlFor="ai-limit-other">Project</label>
        <select
          id="ai-limit-other"
          value={name}
          onChange={(e) => setPicked(e.target.value)}
        >
          <option value="">Choose a project</option>
          {others.map((other) => (
            <option key={other} value={other}>
              {other}
            </option>
          ))}
        </select>
      </div>
      {name !== '' && (
        <Limits
          key={name}
          name={name}
          limits={{ tokens: none, characters: none }}
          onChanged={(limits) => onChanged(name, limits)}
        />
      )}
    </section>
  );
}

export function AiSpend() {
  const spend = useLoad(useCallback((token, signal) => api.aiSpend(token, signal), []));
  // Limits changed on this screen, laid over what was loaded, so a save needs no reload.
  const [changed, setChanged] = useState<SpendView | null>(null);
  if (spend.state === 'loading') return <p className="muted">Loading{'…'}</p>;
  if (spend.state === 'error') return <p className="error">{spend.message}</p>;
  const loaded = spend.data;
  const { projects, others, total } = changed ?? loaded;
  // Applied to the latest state, not to the view this render saw: two saves answered one
  // after the other would otherwise each start from the same view, and the second would
  // put the first project's old limit back on the screen.
  const setLimits = (name: string, limits: SpendLimits) =>
    setChanged((latest) => withLimits(latest ?? loaded, name, limits));

  return (
    <div className="page ai-spend">
      <h1>AI spend</h1>
      <p className="muted">
        What your machine-translation drafts used, by project. Counted in tokens, or in
        characters for DeepL, and never priced here: check the units against your engine’s
        price list. A reply that was refused or dropped was still paid for, so it is
        counted. Spend from before this record began is not shown.
      </p>
      <p className="muted">
        A project can be given a limit in each unit. Once it has used that much, drafting
        stops for it until you raise or remove the limit. The reply that crosses the limit
        is still made, so a project can end slightly over.
      </p>
      {total.calls === 0 ? (
        <p className="muted">Nothing has been drafted yet.</p>
      ) : (
        <>
          <h2>All projects</h2>
          <SpendTable usage={total} label="All projects" />
        </>
      )}
      {projects.map((p) => (
        <section key={p.name}>
          <h2>{p.name}</h2>
          {p.usage.calls === 0 ? (
            <p className="muted">Nothing has been drafted in this project yet.</p>
          ) : (
            <>
              <SpendTable usage={p.usage} label={p.name} />
              <CallLog name={p.name} />
            </>
          )}
          <Limits
            name={p.name}
            limits={p.limits}
            onChanged={(limits) => setLimits(p.name, limits)}
          />
        </section>
      ))}
      {others.length > 0 && <LimitAnother others={others} onChanged={setLimits} />}
    </div>
  );
}
