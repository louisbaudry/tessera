/**
 * How a job's process record reads (issue #335, vendor-spec.md's #335 note): one line per
 * fact a tenant shows an auditor, the file name of its download, and the project's jobs out
 * of the tenant's list. The record itself is the server's, read from the logs; this only
 * words it. Pure, so it is tested without a DOM.
 *
 * Nothing here names a standard: whether a job with machine drafts is post-editing is the
 * tenant's call, and the record states what happened, not what it conforms to.
 */
import type { OwnJob, ProcessActor, ProcessRecord } from './api.js';
import { severityBreakdown } from './revision-errors.js';

/** One line of the record as a person reads it. */
export interface RecordLine {
  readonly label: string;
  readonly value: string;
}

/** A person as the log kept them: the label at the time, else the actor. */
export const personName = (p: ProcessActor): string => p.label ?? p.actor;

const plural = (n: number, one: string, many: string): string =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;

const day = (iso: string): string => iso.slice(0, 10);

/** "Vera (2 segments edited, 2 confirmed)", or a dash for nobody. */
function people<T extends ProcessActor>(
  rows: readonly T[],
  what: (row: T) => string,
): string {
  return rows.length === 0
    ? '\u2014'
    : rows.map((r) => `${personName(r)} (${what(r)})`).join('; ');
}

/**
 * The record as lines, in the order a job runs: who translated, who worked in the project,
 * who revised, QA, machine drafts, who released it, and the span the log was read over.
 *
 * @param record The server's record.
 * @returns The lines, none of them empty.
 */
export function recordLines(record: ProcessRecord): RecordLine[] {
  const { revision, qa, machineDrafts } = record;
  const errors =
    revision.errorsAtSignOff === null
      ? 'not counted (the job is not signed off)'
      : severityBreakdown(revision.errorsAtSignOff);
  const dismissed =
    qa.dismissed.length === 0
      ? 'none set aside'
      : qa.dismissed
          .map((d) => `${d.rule} \u00d7${d.count.toLocaleString()}`)
          .join(', ') + ' set aside';
  return [
    {
      label: 'Translator',
      value:
        record.translator === null ? 'nobody accepted it' : personName(record.translator),
    },
    {
      label: 'Work in the project',
      value: people(
        record.work,
        (w) =>
          `${plural(w.edited, 'segment', 'segments')} edited, ${w.confirmed.toLocaleString()} confirmed`,
      ),
    },
    {
      label: 'Revision',
      value: people(
        revision.revisers,
        (r) => `${plural(r.marked, 'segment', 'segments')} marked revised`,
      ),
    },
    {
      label: 'Revised now',
      value: `${revision.revisedNow.toLocaleString()} of ${plural(revision.confirmedNow, 'confirmed segment', 'confirmed segments')}`,
    },
    { label: 'Revision errors at sign-off', value: errors },
    {
      label: 'QA',
      value: `${
        qa.blockingAtDelivery === null
          ? 'blocking findings not counted at delivery'
          : `${plural(qa.blockingAtDelivery, 'blocking finding', 'blocking findings')} at delivery`
      }; ${dismissed}`,
    },
    {
      label: 'Machine drafts',
      value:
        machineDrafts.acceptedSegments === 0
          ? 'none accepted'
          : `used: ${plural(machineDrafts.acceptedSegments, 'segment', 'segments')} from a draft` +
            (machineDrafts.engines.length === 0
              ? ''
              : ` (${machineDrafts.engines.map((e) => `${e.engine}, ${e.model}`).join('; ')})`),
    },
    {
      label: 'Released',
      value:
        record.release === null
          ? 'not yet signed off'
          : `${personName(record.release)}, ${day(record.release.at)}`,
    },
    {
      label: 'Read over',
      value: `${day(record.window.from)} to ${
        record.window.until === null ? 'now' : day(record.window.until)
      }, the whole project`,
    },
  ];
}

/** What the record cannot tell apart, said once under it. */
export const RECORD_CAVEAT =
  'Read from the logs over the job\u2019s span, across the whole project: work by another job running on the same project at the same time would be counted here too. It states what was recorded, not conformance to any standard.';

/**
 * The download's file name: the project's slug and the job's number, both already safe in a
 * file name (a slug is `isSlug`'s alphabet).
 */
export const recordFileName = (record: ProcessRecord): string =>
  `process-record-${record.projectName}-job-${record.assignmentId}.json`;

/** The project's jobs out of the tenant's list, in the list's order (newest first). */
export const projectJobs = (jobs: readonly OwnJob[], project: string): OwnJob[] =>
  jobs.filter((j) => j.project === project);

/**
 * One step of the job, "Accepted: Vera, 2026-03-02".
 *
 * @param step A state change from the record.
 * @param label The status as a person reads it (`STATUS_LABEL`).
 * @returns The line.
 */
export const stepLine = (step: ProcessRecord['steps'][number], label: string): string =>
  `${label}: ${personName(step)}, ${day(step.at)}`;
