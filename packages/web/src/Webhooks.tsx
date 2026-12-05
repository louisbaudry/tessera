/**
 * The owner's webhook endpoints (backlog #125; `vendor-spec.md`, its #125 note):
 * where Tessera posts signed events about assignments and payables, with what has
 * become of what was sent. The signing secret is shown once, in the response that
 * creates an endpoint, and never again. What the lines say is `webhooks.ts`'s.
 */
import { useCallback, useState, type FormEvent } from 'react';

import type { WebhookFilterableEvent } from '@cat-tool/vendor-core';

import { api, type FailedWebhookView, type WebhookView } from './api.js';
import { useAction } from './use-action.js';
import { useLoad } from './use-load.js';
import {
  choiceFrom,
  choiceProblem,
  CHOOSABLE_EVENTS,
  deliverySummary,
  EVENT_LABELS,
  eventsSummary,
  eventsToSave,
  failedLine,
  lastAnswer,
  leadProblem,
  leadSummary,
  needsAttention,
  redeliveredNote,
  SIGNATURE_HELP,
  urlProblem,
  type EventChoice,
} from './webhooks.js';

export function Webhooks() {
  // Read again after every write, so what shows is what is stored.
  const [version, setVersion] = useState(0);
  const [fresh, setFresh] = useState<{ host: string; secret: string } | null>(null);
  const list = useLoad(
    useCallback(
      (token, signal) => {
        void version;
        return api.webhooks(token, signal);
      },
      [version],
    ),
  );
  // The last list read stays on screen while the next one loads, so an endpoint's
  // line (and what it just said) is not torn down and rebuilt by every write.
  const [endpoints, setEndpoints] = useState<readonly WebhookView[]>([]);
  if (list.state === 'done' && list.data.webhooks !== endpoints) {
    setEndpoints(list.data.webhooks);
  }
  return (
    <section className="list webhooks" aria-label="Webhooks">
      <h2>Webhooks</h2>
      <p className="muted">
        Tessera posts a signed message to your address when an assignment changes or a
        payable locks. The message carries ids and states only, never a name, a note or an
        amount: read the details from the API.
      </p>
      <ReminderLead />
      <Add
        existing={endpoints.length}
        onAdded={(host, secret) => {
          setFresh({ host, secret });
          setVersion((v) => v + 1);
        }}
      />
      {fresh && <FreshSecret host={fresh.host} secret={fresh.secret} />}
      {list.state === 'error' && <p className="error">{list.message}</p>}
      {endpoints.length > 0 && (
        <ul>
          {endpoints.map((w) => (
            <Endpoint key={w.id} webhook={w} onChanged={() => setVersion((v) => v + 1)} />
          ))}
        </ul>
      )}
    </section>
  );
}

function Add({
  existing,
  onAdded,
}: {
  existing: number;
  onAdded: (host: string, secret: string) => void;
}) {
  const action = useAction();
  const [url, setUrl] = useState('');
  const problem = urlProblem(url, existing);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (problem !== null) return;
    const done = await action.run((token) => api.addWebhook(token, url.trim()));
    if (done) {
      onAdded(done.webhook.host, done.secret);
      setUrl('');
    }
  };
  return (
    <form className="panel form" onSubmit={(e) => void submit(e)}>
      <label>
        Address that receives the events
        <input
          type="url"
          value={url}
          placeholder="https://example.com/hooks/tessera"
          onChange={(e) => setUrl(e.target.value)}
        />
      </label>
      <div className="actions">
        <button type="submit" disabled={action.busy || problem !== null}>
          Add address
        </button>
        {url !== '' && problem && <span className="muted">{problem}</span>}
        {action.error && <span className="error">{action.error}</span>}
      </div>
    </form>
  );
}

/** The secret, once. Closing the page or adding another forgets it: only the server's copy remains. */
function FreshSecret({ host, secret }: { host: string; secret: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
    } catch {
      // No clipboard permission: the box below can be selected by hand.
    }
  };
  return (
    <section className="panel fresh-link" aria-label="New signing secret">
      <h2>Signing secret for {host}</h2>
      <p className="muted">
        Copy it now and keep it where the receiver can read it. It is not shown again; if
        it is lost, remove the address and add it again.
      </p>
      <div className="copy-row">
        <input
          type="text"
          readOnly
          value={secret}
          aria-label="Signing secret"
          onFocus={(e) => e.currentTarget.select()}
        />
        <button type="button" onClick={() => void copy()}>
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <ul className="muted">
        {SIGNATURE_HELP.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </section>
  );
}

function Endpoint({
  webhook,
  onChanged,
}: {
  webhook: WebhookView;
  onChanged: () => void;
}) {
  const action = useAction();
  const [note, setNote] = useState<string | null>(null);
  const answer = lastAnswer(webhook);
  return (
    <li className="endpoint-row">
      <span>
        {webhook.host}
        {needsAttention(webhook) && <span className="chip warn"> needs attention</span>}
      </span>
      <span className="muted record">
        {deliverySummary(webhook)}
        {answer ? ` · ${answer}` : ''}
        {/* Always in the page, so what it says is heard when it changes. */}
        <span role="status">{note ? ` · ${note}` : ''}</span>
        {action.error && <span className="error"> {action.error}</span>}
      </span>
      <span className="row-actions">
        <button
          type="button"
          className="link"
          disabled={action.busy}
          onClick={() =>
            void action
              .run((token) => api.testWebhook(token, webhook.id))
              .then((done) => {
                if (done) {
                  setNote('test queued');
                  window.setTimeout(onChanged, 1500);
                }
              })
          }
        >
          Send a test
        </button>
        <button
          type="button"
          className="link"
          disabled={action.busy}
          onClick={() =>
            void action
              .run((token) => api.removeWebhook(token, webhook.id))
              .then((done) => {
                if (done) onChanged();
              })
          }
        >
          Remove
        </button>
      </span>
      <div className="endpoint-more">
        <EventFilter
          endpointId={webhook.id}
          host={webhook.host}
          events={webhook.events}
          onSaved={onChanged}
        />
        {webhook.failed > 0 && (
          <FailedDeliveries
            endpointId={webhook.id}
            host={webhook.host}
            count={webhook.failed}
            onChanged={(said) => {
              // Said on the endpoint's line: the section closes once nothing has failed.
              setNote(said);
              onChanged();
            }}
          />
        )}
      </div>
    </li>
  );
}

/**
 * Which events an endpoint is sent (issue #206): every one, new ones included, or
 * only those ticked. Folded under the endpoint; a change applies to events from now on.
 */
function EventFilter({
  endpointId,
  host,
  events,
  onSaved,
}: {
  endpointId: number;
  host: string;
  events: readonly WebhookFilterableEvent[] | null;
  onSaved: () => void;
}) {
  const action = useAction();
  const [choice, setChoice] = useState<EventChoice>(() => choiceFrom(events));
  const problem = choiceProblem(choice);
  const toggle = (e: WebhookFilterableEvent) => {
    const chosen = new Set(choice.chosen);
    if (chosen.has(e)) chosen.delete(e);
    else chosen.add(e);
    setChoice({ every: false, chosen });
  };
  const save = async (ev: FormEvent) => {
    ev.preventDefault();
    if (problem !== null) return;
    const done = await action.run((token) =>
      api.setWebhookEvents(token, endpointId, eventsToSave(choice)),
    );
    if (done) onSaved();
  };
  return (
    <details className="endpoint-events">
      <summary>Events: {eventsSummary(events)}</summary>
      <form onSubmit={(e) => void save(e)}>
        <fieldset>
          <legend>Events sent to {host}</legend>
          <label>
            <input
              type="radio"
              name={`events-${endpointId}`}
              checked={choice.every}
              onChange={() => setChoice({ every: true, chosen: choice.chosen })}
            />
            Every event, including any added later
          </label>
          <label>
            <input
              type="radio"
              name={`events-${endpointId}`}
              checked={!choice.every}
              onChange={() => setChoice({ every: false, chosen: choice.chosen })}
            />
            Only these:
          </label>
          <div className="event-boxes">
            {CHOOSABLE_EVENTS.map((e) => (
              <label key={e}>
                <input
                  type="checkbox"
                  checked={!choice.every && choice.chosen.has(e)}
                  disabled={choice.every}
                  onChange={() => toggle(e)}
                />
                {EVENT_LABELS[e]}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="actions">
          <button type="submit" disabled={action.busy || problem !== null}>
            Save events
          </button>
          <span className="muted">
            {problem ?? 'A test is always sent. A change applies to events from now on.'}
          </span>
          {action.error && <span className="error">{action.error}</span>}
        </div>
      </form>
    </details>
  );
}

/**
 * The deliveries that failed for good (issue #206), read when the section is
 * opened, each with "Send again", and one button for all of them.
 */
function FailedDeliveries({
  endpointId,
  host,
  count,
  onChanged,
}: {
  endpointId: number;
  host: string;
  count: number;
  /** After a redelivery, with what it did in words. */
  onChanged: (said: string) => void;
}) {
  const [open, setOpen] = useState(false);
  // Read again after a redelivery, so a row sent again leaves the list.
  const [version, setVersion] = useState(0);
  const action = useAction();
  const failed = useLoad(
    useCallback(
      (token, signal) => {
        void version;
        return open
          ? api.failedWebhooks(token, endpointId, signal)
          : Promise.resolve({ failed: [] as FailedWebhookView[] });
      },
      [open, endpointId, version],
    ),
  );
  const rows = failed.state === 'done' ? failed.data.failed : [];
  const redeliver = (delivery?: string) =>
    void action
      .run((token) => api.redeliverWebhook(token, endpointId, delivery))
      .then((done) => {
        if (done) {
          setVersion((v) => v + 1);
          onChanged(redeliveredNote(done));
        }
      });
  return (
    <details className="endpoint-failed" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Failed deliveries ({count.toLocaleString()})</summary>
      <div className="actions">
        <button
          type="button"
          disabled={action.busy}
          aria-label={`Send all failed deliveries to ${host} again`}
          onClick={() => redeliver()}
        >
          Send all again
        </button>
        {action.error && (
          <span className="error" role="alert">
            {action.error}
          </span>
        )}
      </div>
      {failed.state === 'error' && <p className="error">{failed.message}</p>}
      {rows.length > 0 && (
        <ul>
          {rows.map((f) => (
            <li key={f.id}>
              <span>
                {failedLine(f)}
                {f.failedAt && (
                  <span className="muted">
                    {' '}
                    · {new Date(f.failedAt).toLocaleString()}
                  </span>
                )}
              </span>
              <button
                type="button"
                className="link"
                disabled={action.busy}
                onClick={() => redeliver(f.id)}
              >
                Send again
              </button>
            </li>
          ))}
        </ul>
      )}
      {count > rows.length && rows.length > 0 && (
        <p className="muted">The newest {rows.length} are shown.</p>
      )}
    </details>
  );
}

/**
 * How long before a job's deadline the reminder goes (issue #155). A job that is
 * past its deadline unfinished is always reported; only the reminder can be
 * turned off.
 */
function ReminderLead() {
  const action = useAction();
  const [version, setVersion] = useState(0);
  const [text, setText] = useState<string | null>(null);
  const current = useLoad(
    useCallback(
      (token, signal) => {
        void version;
        return api.reminderLead(token, signal);
      },
      [version],
    ),
  );
  const stored = current.state === 'done' ? current.data.leadHours : null;
  const shown = text ?? (stored === null ? '' : String(stored));
  const problem = text === null ? null : leadProblem(text);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (text === null || problem !== null) return;
    const done = await action.run((token) => api.setReminderLead(token, Number(text)));
    if (done) {
      setText(null);
      setVersion((v) => v + 1);
    }
  };
  return (
    <form className="panel form" onSubmit={(e) => void save(e)}>
      <label>
        Hours before a deadline to send a reminder
        <input
          type="text"
          inputMode="numeric"
          value={shown}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <div className="actions">
        <button type="submit" disabled={action.busy || text === null || problem !== null}>
          Save
        </button>
        <span className="muted">
          {problem ?? (stored === null ? '' : leadSummary(stored))}
        </span>
        {action.error && <span className="error">{action.error}</span>}
      </div>
    </form>
  );
}
