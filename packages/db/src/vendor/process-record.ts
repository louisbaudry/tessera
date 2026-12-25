/**
 * A job's process record (issue #335, vendor-spec.md's #335 note): for one assignment, the
 * process it went through, put together when asked from what is already recorded and never
 * stored as a second copy. The roster gives the job, its steps and the counts frozen at
 * delivery (blocking QA) and at sign-off (revision errors); the project's `audit_event` gives
 * who edited, confirmed and revised during the job, the QA dismissals, and which accepted
 * targets were machine drafts and from which engine.
 *
 * It holds no client text and no file name: counts, ids, actors and times only. A step's note
 * is left out for that reason (it is free text). The job's window is its offer to its sign-off
 * or its decline (or to now, while open), across the whole project, which holds while a project
 * has one job at a time, as the revision error count at sign-off does (#449).
 */

import { MT_DRAFT_ORIGIN, type ErrorCounts } from '@cat-tool/core';
import {
  isTerminal,
  type AssignmentChannel,
  type AssignmentStatus,
} from '@cat-tool/vendor-core';
import type Database from 'better-sqlite3';

import { getAssignment, listAssignmentEvents } from './assignments.js';
import { getRevisionErrors } from './revision-errors.js';
import type { LanguagePair } from './vendors.js';

/** Who did something, as the log kept them: the label at the time, else the actor. */
export interface ProcessActor {
  /** The `kind:id` actor string. */
  readonly actor: string;
  readonly label: string | null;
}

/** One state change of the job. */
export interface ProcessStep extends ProcessActor {
  readonly from: AssignmentStatus | null;
  readonly to: AssignmentStatus;
  readonly at: string;
}

/** One person's work in the project during the job, in distinct segments. */
export interface ProcessWork extends ProcessActor {
  readonly edited: number;
  readonly confirmed: number;
}

/** One person's revision marks during the job, in distinct segments. */
export interface ProcessReviser extends ProcessActor {
  readonly marked: number;
}

/** The process one job went through. */
export interface ProcessRecord {
  readonly assignmentId: number;
  readonly projectName: string;
  readonly pair: LanguagePair | null;
  readonly specialty: string | null;
  readonly channel: AssignmentChannel;
  readonly status: AssignmentStatus;
  readonly offeredAt: string;
  readonly deadline: string | null;
  /** The job's state changes, oldest first, with no note. */
  readonly steps: readonly ProcessStep[];
  /** The vendor who last accepted the job, or null while nobody has. */
  readonly translator: ProcessActor | null;
  /** The span the project's log was read over: offer to sign-off or decline, or to now (`until` null). */
  readonly window: { readonly from: string; readonly until: string | null };
  /** Who edited and confirmed segments during the job, by actor. */
  readonly work: readonly ProcessWork[];
  readonly revision: {
    /** Who marked segments revised during the job, by actor. */
    readonly revisers: readonly ProcessReviser[];
    /** Segments revised now, of the confirmed ones, across the project. */
    readonly revisedNow: number;
    readonly confirmedNow: number;
    /** The revision errors frozen at sign-off, or null when none were counted (#449). */
    readonly errorsAtSignOff: ErrorCounts | null;
  };
  readonly qa: {
    /** Blocking findings counted at the first delivery, or null when none was taken. */
    readonly blockingAtDelivery: number | null;
    /** Findings set aside during the job, by rule. */
    readonly dismissed: ReadonlyArray<{ readonly rule: string; readonly count: number }>;
  };
  readonly machineDrafts: {
    /** Distinct segments whose accepted target during the job was a machine draft. */
    readonly acceptedSegments: number;
    /** The engines and models those drafts came from. */
    readonly engines: ReadonlyArray<{ readonly engine: string; readonly model: string }>;
  };
  /** The PM's sign-off (`reviewed`), or null while the job is open. */
  readonly release: (ProcessActor & { readonly at: string }) | null;
}

/** The latest event that moved the job to `to`, if any. */
function lastTo<T extends { to: AssignmentStatus }>(
  steps: readonly T[],
  to: AssignmentStatus,
) {
  for (let i = steps.length - 1; i >= 0; i--) if (steps[i]!.to === to) return steps[i]!;
  return null;
}

const byActor = <T extends ProcessActor>(rows: T[]): T[] =>
  rows.sort((a, b) => (a.actor < b.actor ? -1 : a.actor > b.actor ? 1 : 0));

/**
 * The process record of one job.
 *
 * @param roster The tenant's `.ctv`.
 * @param project The job's project database, or null when the project is gone: the record then
 *   holds what the roster alone knows, with empty project facts.
 * @param assignmentId The job.
 * @returns The record, or null for no such job.
 */
export function processRecord(
  roster: Database.Database,
  project: Database.Database | null,
  assignmentId: number,
): ProcessRecord | null {
  const assignment = getAssignment(roster, assignmentId);
  if (!assignment) return null;
  const events = listAssignmentEvents(roster, assignmentId);
  const steps: ProcessStep[] = events.map((e) => ({
    from: e.from,
    to: e.to,
    actor: e.actor,
    label: e.actorLabel,
    at: e.at,
  }));
  const accepted = lastTo(steps, 'accepted');
  const reviewed = lastTo(steps, 'reviewed');
  const from = assignment.createdAt;
  // A job ends at its sign-off or at its decline (the two terminal states): a declined job
  // left open would take in the work of the job reposted after it.
  const ended = isTerminal(assignment.status) ? (steps[steps.length - 1] ?? null) : null;
  const until = ended?.at ?? null;
  const delivery = roster
    .prepare('SELECT blocking FROM assignment_delivery_qa WHERE assignment_id = ?')
    .get(assignmentId) as { blocking: number } | undefined;

  const record = {
    assignmentId,
    projectName: assignment.projectName,
    pair: assignment.pair,
    specialty: assignment.specialty,
    channel: assignment.channel,
    status: assignment.status,
    offeredAt: from,
    deadline: assignment.deadline,
    steps,
    translator: accepted ? { actor: accepted.actor, label: accepted.label } : null,
    window: { from, until },
    release: reviewed
      ? { actor: reviewed.actor, label: reviewed.label, at: reviewed.at }
      : null,
  };
  const qaAtDelivery = delivery?.blocking ?? null;
  const errorsAtSignOff = getRevisionErrors(roster, assignmentId);
  if (!project) {
    return {
      ...record,
      work: [],
      revision: { revisers: [], revisedNow: 0, confirmedNow: 0, errorsAtSignOff },
      qa: { blockingAtDelivery: qaAtDelivery, dismissed: [] },
      machineDrafts: { acceptedSegments: 0, engines: [] },
    };
  }

  // The project's log inside the window. `at` is ISO 8601 throughout, so text order is time
  // order. The label kept is the latest one the log holds for that actor in the window.
  const inWindow = `at > @from AND (@until IS NULL OR at <= @until)`;
  const params = { from, until };
  // An edit is a target write that changed the tokens: a confirm writes the status through
  // the same event with the text unchanged, and that is a confirmation, not an edit. The
  // previous tokens are the segment's last state in the whole log, before the window too.
  const work = project
    .prepare(
      `WITH states AS (
         SELECT at, actor, actor_label, action, subject_id,
                json_extract(detail, '$.target_tokens') AS tokens,
                LAG(json_extract(detail, '$.target_tokens'))
                  OVER (PARTITION BY subject_id ORDER BY id) AS before
           FROM audit_event
          WHERE subject_type = 'segment'
            AND action IN ('segment.baseline', 'segment.target_set')
       ),
       acts AS (
         SELECT 'edit' AS kind, actor, actor_label, subject_id FROM states
          WHERE action = 'segment.target_set' AND tokens IS NOT before AND ${inWindow}
         UNION ALL
         SELECT 'confirm', actor, actor_label, subject_id FROM audit_event
          WHERE action = 'segment.confirmed' AND ${inWindow}
       )
       SELECT actor, MAX(actor_label) AS label,
              COUNT(DISTINCT CASE WHEN kind = 'edit' THEN subject_id END) AS edited,
              COUNT(DISTINCT CASE WHEN kind = 'confirm' THEN subject_id END) AS confirmed
         FROM acts GROUP BY actor`,
    )
    .all(params) as ProcessWork[];
  const revisers = project
    .prepare(
      `SELECT actor, MAX(actor_label) AS label, COUNT(DISTINCT subject_id) AS marked
         FROM audit_event WHERE action = 'segment.revised' AND ${inWindow}
        GROUP BY actor`,
    )
    .all(params) as ProcessReviser[];
  const now = project
    .prepare(
      `SELECT COUNT(*) AS confirmed,
              COALESCE(SUM(CASE WHEN r.version = s.updated_at AND s.locked = 0 THEN 1 ELSE 0 END), 0)
                AS revised
         FROM segment s LEFT JOIN segment_revision r ON r.segment_id = s.id
        WHERE s.status = 'confirmed'`,
    )
    .get() as { confirmed: number; revised: number };
  const dismissed = project
    .prepare(
      `SELECT json_extract(detail, '$.rule') AS rule, COUNT(*) AS count
         FROM audit_event WHERE action = 'qa.dismissed' AND ${inWindow}
        GROUP BY rule ORDER BY rule`,
    )
    .all(params) as Array<{ rule: string; count: number }>;
  // An accepted draft is a target written with the draft origin; its provenance names the
  // engine. Counted from the log, never from a segment's origin now, which an edit clears.
  const drafted = `action = 'segment.target_set' AND json_extract(detail, '$.origin') = @origin
                   AND ${inWindow}`;
  const draftParams = { ...params, origin: MT_DRAFT_ORIGIN };
  const accepted_ = project
    .prepare(`SELECT COUNT(DISTINCT subject_id) AS n FROM audit_event WHERE ${drafted}`)
    .get(draftParams) as { n: number };
  const engines = project
    .prepare(
      `SELECT DISTINCT json_extract(detail, '$.provenance.engine') AS engine,
                       json_extract(detail, '$.provenance.model') AS model
         FROM audit_event WHERE ${drafted}
          AND json_extract(detail, '$.provenance.engine') IS NOT NULL
        ORDER BY engine, model`,
    )
    .all(draftParams) as Array<{ engine: string; model: string }>;

  return {
    ...record,
    work: byActor(work),
    revision: {
      revisers: byActor(revisers),
      revisedNow: now.revised,
      confirmedNow: now.confirmed,
      errorsAtSignOff,
    },
    qa: { blockingAtDelivery: qaAtDelivery, dismissed },
    machineDrafts: { acceptedSegments: accepted_.n, engines },
  };
}
