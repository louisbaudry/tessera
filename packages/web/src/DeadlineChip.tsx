/**
 * A job's deadline state as a chip (issue #209, vendor-spec.md's #209 note):
 * "Overdue" or "Due soon", in words so it never rests on colour alone, and
 * nothing at all when the job is neither.
 */
import type { DeadlineState } from '@cat-tool/vendor-core';

import { DEADLINE_STATE_LABEL } from './jobs.js';

/** Renders the chip for `state`, or nothing for null. */
export function DeadlineChip({ state }: { state: DeadlineState | null }) {
  if (state === null) return null;
  return <span className={`chip deadline-${state}`}>{DEADLINE_STATE_LABEL[state]}</span>;
}
