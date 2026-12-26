/**
 * The owner's vendors (backlog #111; `vendor-spec.md` §3, the #111 note): who is on
 * their roster, and the invitations that put someone there. An invitation makes a
 * one-time link that the owner passes on themselves: the server has no mail sender,
 * and the link is shown once, in the response that created it, because only its hash
 * is kept. A lost link is replaced by inviting the address again.
 */
import type { VendorRecord } from '@cat-tool/vendor-core';
import { useCallback, useState, type FormEvent } from 'react';

import { api, type ErrorScoring, type InvitationView, type RosterEntry } from './api.js';
import { ErrorScoringForm } from './ErrorScoringForm.js';
import { formatDeadline } from './jobs.js';
import {
  canWithdraw,
  inviteLink,
  inviteProblem,
  INVITATION_STATUS_LABEL,
  INVITATION_TTL_DAYS,
} from './invitations.js';
import { useAction } from './use-action.js';
import { VendorCompetences } from './VendorCompetences.js';
import { Webhooks } from './Webhooks.js';
import {
  acceptanceLabel,
  declinesLabel,
  onTimeLabel,
  pairLabel,
  qaLabel,
  reworkLabel,
  revisionCategories,
  revisionLabel,
  RECORD_CAVEAT,
  SCORE_CAVEAT,
  unpairedLabel,
  unspecifiedLabel,
} from './vendor-record.js';
import { useLoad } from './use-load.js';

export function Vendors({ canManageWebhooks }: { canManageWebhooks: boolean }) {
  // Bumped after a write, which is part of each list's key: the lists are read
  // again from the server instead of patched, so what shows is what is stored.
  const [version, setVersion] = useState(0);
  const [fresh, setFresh] = useState<{ email: string; link: string } | null>(null);
  return (
    <div className="page vendors">
      <h1>Vendors</h1>
      <Invite
        onInvited={(email, link) => {
          setFresh({ email, link });
          setVersion((v) => v + 1);
        }}
      />
      {fresh && <FreshLink email={fresh.email} link={fresh.link} />}
      <Invitations key={`i${version}`} onChanged={() => setVersion((v) => v + 1)} />
      <Roster key={`r${version}`} />
      {canManageWebhooks && <ErrorScoringForm onSaved={() => setVersion((v) => v + 1)} />}
      {canManageWebhooks && <Webhooks />}
    </div>
  );
}

function Invite({ onInvited }: { onInvited: (email: string, link: string) => void }) {
  const action = useAction();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const problem = inviteProblem(email);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (problem !== null) return;
    const done = await action.run((token) =>
      api.invite(token, {
        email,
        ...(name.trim() === '' ? {} : { displayName: name.trim() }),
      }),
    );
    if (done) {
      onInvited(done.invitation.email, inviteLink(window.location, done.token));
      setEmail('');
      setName('');
    }
  };

  return (
    <form className="panel form" onSubmit={(e) => void submit(e)}>
      <h2>Invite a vendor</h2>
      <p className="muted">
        Enter the address of someone you work with. You get a link to pass on, valid for{' '}
        {INVITATION_TTL_DAYS} days and good for one use: whoever opens it sets a password
        and joins your roster.
      </p>
      <label>
        Email
        <input
          type="email"
          value={email}
          required
          onChange={(e) => setEmail(e.target.value)}
        />
      </label>
      <label>
        <span>
          Name on your roster <span className="muted">(optional)</span>
        </span>
        <input
          type="text"
          value={name}
          maxLength={120}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <div className="actions">
        <button type="submit" disabled={action.busy || problem !== null}>
          Create link
        </button>
        {email !== '' && problem && <span className="muted">{problem}</span>}
        {action.error && <span className="error">{action.error}</span>}
      </div>
    </form>
  );
}

/** The link, once. Closing it or inviting again forgets it: it is not stored anywhere readable. */
function FreshLink({ email, link }: { email: string; link: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      // No clipboard permission: the box below can be selected by hand.
    }
  };
  return (
    <section className="panel fresh-link" aria-label="New invitation link">
      <h2>Link for {email}</h2>
      <p className="muted">
        Copy it now and send it yourself. It is not shown again; if it is lost, invite the
        address again.
      </p>
      <div className="copy-row">
        <input
          type="text"
          readOnly
          value={link}
          aria-label="Invitation link"
          onFocus={(e) => e.currentTarget.select()}
        />
        <button type="button" onClick={() => void copy()}>
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </section>
  );
}

function Invitations({ onChanged }: { onChanged: () => void }) {
  const list = useLoad(
    useCallback((token, signal) => api.invitations(token, signal), []),
  );
  if (list.state === 'loading') return <p className="muted">Loading{'…'}</p>;
  if (list.state === 'error') return <p className="error">{list.message}</p>;
  const { invitations } = list.data;
  if (invitations.length === 0) return null;
  return (
    <section className="list" aria-label="Invitations">
      <h2>Invitations</h2>
      <table className="ledger" aria-label="Invitations">
        <thead>
          <tr>
            <th>Address</th>
            <th>Name</th>
            <th>Status</th>
            <th>Sent</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {invitations.map((i) => (
            <InvitationLine key={i.id} invitation={i} onChanged={onChanged} />
          ))}
        </tbody>
      </table>
    </section>
  );
}

function InvitationLine({
  invitation,
  onChanged,
}: {
  invitation: InvitationView;
  onChanged: () => void;
}) {
  const action = useAction();
  const withdraw = async () => {
    const done = await action.run((token) => api.revokeInvitation(token, invitation.id));
    if (done) onChanged();
  };
  return (
    <tr>
      <td>{invitation.email}</td>
      <td>{invitation.displayName ?? '—'}</td>
      <td>
        <span className={`chip invite-${invitation.status}`}>
          {INVITATION_STATUS_LABEL[invitation.status]}
        </span>
        {invitation.status === 'pending' && (
          <span className="muted"> until {formatDeadline(invitation.expiresAt)}</span>
        )}
      </td>
      <td className="when">{formatDeadline(invitation.createdAt)}</td>
      <td>
        {canWithdraw(invitation.status) && (
          <button
            type="button"
            className="link"
            disabled={action.busy}
            onClick={() => void withdraw()}
          >
            Withdraw
          </button>
        )}
        {action.error && <span className="error">{action.error}</span>}
      </td>
    </tr>
  );
}

/**
 * One record as a line of counts: acceptance, the declines by reason when there are any
 * (issue #423), on time, the jobs sent back for rework when any were (issue #427), and
 * the QA count when there is one.
 */
function recordLine(record: VendorRecord): string {
  const qa = qaLabel(record);
  const declines = declinesLabel(record);
  const rework = reworkLabel(record);
  return [
    acceptanceLabel(record),
    ...(declines ? [declines] : []),
    onTimeLabel(record),
    ...(rework ? [rework] : []),
    ...(qa ? [qa] : []),
  ].join(' \u00b7 ');
}

/**
 * The revision errors and their score (issue #449), on a line of their own under the
 * counts: the score is read after what it is made of, never alone, and orders nothing.
 */
function RevisionLine({
  record,
  passMark,
}: {
  record: RosterEntry['record'];
  passMark: number | null;
}) {
  // An older server sends no score: say nothing rather than a score of nothing.
  if (record.revisionJobs === undefined) return null;
  const label = revisionLabel(record, passMark);
  if (label === null) return null;
  const categories = revisionCategories(record);
  return (
    <span className="record-revision">
      {label}
      {categories && <> ({categories})</>}
    </span>
  );
}

function Roster() {
  const roster = useLoad(
    useCallback((token, signal) => api.rosterVendors(token, signal), []),
  );
  if (roster.state !== 'done') return null;
  const { vendors } = roster.data;
  const scoring: ErrorScoring | undefined = roster.data.scoring;
  return (
    <section className="list" aria-label="Your vendors">
      <h2>
        Your vendors <span className="muted">{vendors.length}</span>
      </h2>
      {vendors.length === 0 ? (
        <p className="muted">No one on your roster yet. Invite someone above.</p>
      ) : (
        <ul>
          {vendors.map((v) => (
            <li key={v.accountId}>
              <span>{v.displayName ?? `Vendor #${v.accountId}`}</span>
              <span className="muted record">
                {recordLine(v.record)}
                <RevisionLine record={v.record} passMark={scoring?.passMark ?? null} />
                {v.recordByPair.pairs.length > 0 && (
                  <details className="record-pairs">
                    <summary>By language pair</summary>
                    <ul>
                      {v.recordByPair.pairs.map((p) => (
                        <li key={`${p.pair.src}>${p.pair.tgt}`}>
                          <strong>{pairLabel(p.pair)}</strong> {recordLine(p.record)}
                        </li>
                      ))}
                      {unpairedLabel(v.recordByPair.unpaired) && (
                        <li>{unpairedLabel(v.recordByPair.unpaired)}</li>
                      )}
                    </ul>
                  </details>
                )}
                {v.recordBySpecialty.specialties.length > 0 && (
                  <details className="record-pairs">
                    <summary>By specialty</summary>
                    <ul>
                      {v.recordBySpecialty.specialties.map((s) => (
                        <li key={s.specialty}>
                          <strong>{s.specialty}</strong> {recordLine(s.record)}
                        </li>
                      ))}
                      {unspecifiedLabel(v.recordBySpecialty.unspecified) && (
                        <li>{unspecifiedLabel(v.recordBySpecialty.unspecified)}</li>
                      )}
                    </ul>
                  </details>
                )}
              </span>
              <VendorCompetences
                accountId={v.accountId}
                name={v.displayName ?? `Vendor #${v.accountId}`}
              />
            </li>
          ))}
        </ul>
      )}
      {vendors.length > 0 && <p className="muted">{RECORD_CAVEAT}</p>}
      {vendors.length > 0 && <p className="muted">{SCORE_CAVEAT}</p>}
    </section>
  );
}
