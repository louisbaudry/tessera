/**
 * What the roster says about a vendor's record (backlog #123; `vendor-spec.md`, its
 * #123 and #197 notes): the counts in words, each with the number it is out of. Never a
 * percentage on its own and never one figure for the person: a rate without its
 * sample is what this screen must not show, and nothing here ranks anyone. The
 * counting is `vendor-core`'s; this is only how a count reads.
 */
import {
  blockingPerThousandWords,
  DECLINE_REASONS,
  type DeclineReason,
  type RecordPair,
  type VendorRecord,
} from '@cat-tool/vendor-core';

/** Said once beside the figures: they inform a person's choice, they never make it. */
export const RECORD_CAVEAT =
  'Counted from each job’s history. Small numbers say little, and a hard file, a tight deadline, a QA finding the source already carried or a busy month is not a bad vendor. Nothing here ranks or excludes anyone.';

const plural = (n: number, one: string, many: string): string =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** "Accepted 4 of 5 offers answered", or why there is nothing to say yet. */
export function acceptanceLabel(record: VendorRecord): string {
  if (record.answered === 0) return 'No offer answered yet';
  return `Accepted ${record.accepted.toLocaleString()} of ${plural(record.answered, 'offer answered', 'offers answered')}`;
}

/**
 * "On time 3 of 4 deliveries with a deadline". A delivery that had no deadline is not in
 * that sample, and the label says so rather than showing a smaller number without a reason.
 */
export function onTimeLabel(record: VendorRecord): string {
  if (record.delivered === 0) return 'Nothing delivered yet';
  if (record.timed === 0) {
    return `${plural(record.delivered, 'delivery', 'deliveries')}, none with a deadline`;
  }
  const base = `On time ${record.onTime.toLocaleString()} of ${plural(record.timed, 'delivery', 'deliveries')} with a deadline`;
  const untimed = record.delivered - record.timed;
  return untimed === 0 ? base : `${base} (${untimed.toLocaleString()} without one)`;
}

/**
 * "2 blocking QA findings in 12,400 words over 3 deliveries (0.16 per 1,000 words)", or
 * null when nothing was delivered (the on-time label already says so). The rate per
 * thousand words is only ever printed after the counts it comes from (issue #197).
 */
export function qaLabel(record: VendorRecord): string | null {
  if (record.delivered === 0) return null;
  if (record.qaJobs === 0) return 'No QA count from a delivery yet';
  const rate = blockingPerThousandWords(record)!;
  const perThousand = rate.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return (
    `${plural(record.qaBlocking, 'blocking QA finding', 'blocking QA findings')} in ` +
    `${plural(record.qaWords, 'word', 'words')} over ` +
    `${plural(record.qaJobs, 'delivery', 'deliveries')} (${perThousand} per 1,000 words)`
  );
}

/** A pair as the roster names it: "en → de". */
export function pairLabel(pair: RecordPair): string {
  return `${pair.src} \u2192 ${pair.tgt}`;
}

/**
 * What the pair lines leave out, or null when they leave out nothing: offers answered
 * before the pair was recorded with each job (issue #197), which are in the totals above.
 */
export function unpairedLabel(unpaired: number): string | null {
  if (unpaired === 0) return null;
  return `${plural(unpaired, 'offer', 'offers')} answered before the pair was recorded, in the totals only`;
}

/** A decline's reason as the roster counts it: short, beside a number (issue #423). */
export const DECLINE_REASON_SHORT: Record<DeclineReason, string> = {
  no_capacity: 'no capacity',
  rate: 'rate',
  subject: 'outside their field',
  language_pair: 'not their pair',
  other: 'other',
};

/**
 * "Declined 3: 2 no capacity, 1 rate", with the declines that gave no reason named as
 * such, so the parts always add up to the declines (issue #423). Null with no decline.
 */
export function declinesLabel(record: VendorRecord): string | null {
  const declined = record.answered - record.accepted;
  if (declined === 0) return null;
  const parts = DECLINE_REASONS.filter((r) => record.declineReasons[r] > 0).map(
    (r) => `${record.declineReasons[r].toLocaleString()} ${DECLINE_REASON_SHORT[r]}`,
  );
  const given = DECLINE_REASONS.reduce((n, r) => n + record.declineReasons[r], 0);
  if (declined - given > 0)
    parts.push(`${(declined - given).toLocaleString()} no reason given`);
  return `Declined ${declined.toLocaleString()}: ${parts.join(', ')}`;
}

/**
 * "Sent back 1 of 4 deliveries (2 rounds)": how many delivered jobs the PM sent back for
 * rework, out of the deliveries, and how many rounds that took (issue #427). Null when
 * nothing was delivered or nothing was sent back, so the line says nothing of a vendor
 * whose work was never questioned.
 */
export function reworkLabel(record: VendorRecord): string | null {
  if (record.delivered === 0 || record.reworked === 0) return null;
  return (
    `Sent back ${record.reworked.toLocaleString()} of ` +
    `${plural(record.delivered, 'delivery', 'deliveries')} ` +
    `(${plural(record.reworkRounds, 'round', 'rounds')})`
  );
}

/**
 * What the specialty lines leave out, or null when nothing: offers answered that named
 * no specialty at offer (issue #423), which are in the totals above.
 */
export function unspecifiedLabel(unspecified: number): string | null {
  if (unspecified === 0) return null;
  return `${plural(unspecified, 'offer', 'offers')} answered with no specialty named, in the totals only`;
}
