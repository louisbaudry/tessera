/**
 * A project's style guide (issue #148, `translation-engine-spec.md` D44): the
 * client's rules for tone, register and conventions, as the tenant's staff typed
 * them. Here only what both the server and the editor must agree on, the size a
 * guide may have and the check on it, so the form refuses what the route would.
 *
 * A guide is a version, never an edit: the project file keeps every version
 * (`db/project/style-guide.ts`) and an AI draft records the one it was made
 * with. An empty guide is a version too, the one that says there is none.
 */

/** The most a style guide may hold, in code points (a literal in project v29's CHECK too). */
export const STYLE_GUIDE_MAX_CHARS = 8000;

/**
 * Why a text cannot be a style guide, or null when it can. Nothing is repaired:
 * the guide is stored as typed, and a text that breaks a rule is refused whole.
 *
 * @param text The guide as typed.
 * @returns A sentence for the person, or null.
 */
export function styleGuideProblem(text: string): string | null {
  if ([...text].length > STYLE_GUIDE_MAX_CHARS) {
    return `a style guide holds at most ${STYLE_GUIDE_MAX_CHARS} characters`;
  }
  // A control character other than a tab or a line break is never typed; it would
  // reach the engine's prompt unseen.
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(text)) {
    return 'a style guide cannot hold control characters';
  }
  return null;
}

/** Whether a guide says anything: an empty or all-space guide is no guide. */
export function hasStyleGuide(text: string | null | undefined): text is string {
  return typeof text === 'string' && text.trim() !== '';
}
