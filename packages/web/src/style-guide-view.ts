/**
 * What the Resources panel's style guide form shows (issue #148): whether the text differs
 * from the guide in force, how much room is left, and why it cannot be saved. The check is
 * core's (`styleGuideProblem`), so the form refuses exactly what the route would.
 */
import { STYLE_GUIDE_MAX_CHARS, styleGuideProblem } from '@cat-tool/core/model';

/** The form's state for a draft text against the saved one. */
export interface StyleGuideFormState {
  /** The draft differs from the guide in force. */
  readonly dirty: boolean;
  /** Characters still free, in code points; negative when over. */
  readonly remaining: number;
  /** Why it cannot be saved, or null. */
  readonly problem: string | null;
  /** Whether Save may be pressed. */
  readonly canSave: boolean;
}

/**
 * The form's state.
 *
 * @param saved The guide in force (empty when none).
 * @param draft What the person has typed.
 */
export function styleGuideFormState(saved: string, draft: string): StyleGuideFormState {
  const problem = styleGuideProblem(draft);
  const dirty = draft !== saved;
  return {
    dirty,
    remaining: STYLE_GUIDE_MAX_CHARS - [...draft].length,
    problem,
    canSave: dirty && problem === null,
  };
}

/** The line under the guide: when it was last changed, or that there is none. */
export function styleGuideCaption(
  version: number | null,
  updatedAt: string | null,
): string {
  if (version === null || updatedAt === null) return 'No style guide yet.';
  return `Version ${version}, saved ${updatedAt.slice(0, 10)}.`;
}
