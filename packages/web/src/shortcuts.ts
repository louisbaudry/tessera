/**
 * Assignable editor shortcuts (issue #193, follow-up to backlog #115): the
 * editor's actions, the key each one uses, and the rules for changing a key.
 * Pure, so every rule is provable in node; the handlers in `Grid.tsx` and
 * `TargetEditor.tsx` read the resolved key, and a settings screen (not yet
 * built) would write it through `parseBindings`/`serializeBindings`.
 *
 * A key is a physical key (`KeyboardEvent.code`, so a layout that moves a
 * letter does not move the shortcut) plus Ctrl, Shift, Alt and Meta. A binding
 * must hold at least one of Ctrl, Alt or Meta, so a letter never types over
 * the text; a key the browser, the OS or ProseMirror owns is refused; and two
 * actions cannot share a key. Stored bindings that fail any rule fall back to
 * the defaults as a whole, never partly: a half-read set would bind a key the
 * person did not choose. An action the stored set does not name at all was
 * added after it was saved (`revise`, issue #171), so it takes its default and
 * the person's own keys stay; only if that default collides with one of them
 * does the set fall back.
 */

/** A physical key, as `KeyboardEvent.code` names it. */
export interface Combo {
  readonly ctrl: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
  readonly code: string;
}

/** The keyboard facts a resolve reads: a `KeyboardEvent` has all of them. */
export interface KeyFacts {
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly code: string;
}

/** The editor's actions a key can be given to. */
export const SHORTCUT_ACTIONS = [
  'merge',
  'split',
  'filter',
  'palette',
  'confirm',
  'nextTag',
  'tagList',
  'copySource',
  'acceptDraft',
  'addTerm',
  'concordance',
  'findReplace',
  'revise',
] as const;
export type ShortcutAction = (typeof SHORTCUT_ACTIONS)[number];

/** Each action's title, as the palette and the settings screen show it. */
export const SHORTCUT_TITLES: Readonly<Record<ShortcutAction, string>> = {
  merge: 'Merge with the next segment',
  split: 'Split at the caret',
  filter: 'Show the filter bar',
  palette: 'Open the command palette',
  confirm: 'Confirm the segment',
  nextTag: 'Place the next tag',
  tagList: 'Open the tag list',
  copySource: 'Copy the source',
  acceptDraft: 'Take the draft',
  addTerm: 'Add a term',
  concordance: 'Concordance search',
  findReplace: 'Find and replace',
  revise: 'Mark the segment revised',
};

/** The keys the editor uses today, so nothing changes until a person changes it. */
export const DEFAULT_BINDINGS: Readonly<Record<ShortcutAction, Combo>> = {
  merge: { ctrl: true, shift: false, alt: false, meta: false, code: 'KeyM' },
  split: { ctrl: true, shift: true, alt: false, meta: false, code: 'KeyM' },
  filter: { ctrl: true, shift: true, alt: false, meta: false, code: 'KeyF' },
  palette: { ctrl: true, shift: false, alt: false, meta: false, code: 'KeyK' },
  confirm: { ctrl: true, shift: false, alt: false, meta: false, code: 'Enter' },
  nextTag: { ctrl: true, shift: false, alt: false, meta: false, code: 'Comma' },
  tagList: { ctrl: true, shift: true, alt: false, meta: false, code: 'Comma' },
  copySource: { ctrl: true, shift: false, alt: false, meta: false, code: 'Insert' },
  acceptDraft: { ctrl: true, shift: false, alt: false, meta: false, code: 'Period' },
  addTerm: { ctrl: true, shift: true, alt: false, meta: false, code: 'KeyD' },
  concordance: { ctrl: true, shift: true, alt: false, meta: false, code: 'KeyL' },
  findReplace: { ctrl: true, shift: true, alt: false, meta: false, code: 'KeyH' },
  revise: { ctrl: true, shift: true, alt: false, meta: false, code: 'Enter' },
};

/**
 * Ctrl combinations the browser, the OS or ProseMirror already uses in a text
 * editor, without Shift. A binding that matches one is refused, because the
 * page would never see the key or the person would lose a standard action.
 * Ctrl+Insert is not here: the editor has always used it for copy source, and
 * it is the default.
 */
const RESERVED_CTRL_CODES: ReadonlySet<string> = new Set([
  'KeyA',
  'KeyB',
  'KeyC',
  'KeyF',
  'KeyI',
  'KeyN',
  'KeyP',
  'KeyR',
  'KeyS',
  'KeyT',
  'KeyU',
  'KeyV',
  'KeyW',
  'KeyX',
  'KeyY',
  'KeyZ',
  'Digit0',
  'Digit1',
  'Digit2',
  'Digit3',
  'Digit4',
  'Digit5',
  'Digit6',
  'Digit7',
  'Digit8',
  'Digit9',
  'Tab',
  'Backspace',
  'Delete',
  'Home',
  'End',
]);

/** Ctrl+Shift combinations the browser or the editor owns (reopen a tab, the dev tools, a window). */
const RESERVED_CTRL_SHIFT_CODES: ReadonlySet<string> = new Set([
  'KeyC',
  'KeyI',
  'KeyJ',
  'KeyN',
  'KeyT',
  'KeyW',
  // The editor's own redo (`Shift-Mod-z`), beside undo in the same keymap.
  'KeyZ',
]);

/** Keys the browser owns on their own, whatever the modifiers. */
const RESERVED_ALONE_CODES: ReadonlySet<string> = new Set(['F5', 'F11', 'F12', 'Escape']);

/** Codes a binding may name: letters, digits, function keys and a few punctuation keys. */
const ASSIGNABLE_CODE =
  /^(Key[A-Z]|Digit[0-9]|F([1-9]|1[0-2])|Enter|Insert|Comma|Period|Space|Slash|Semicolon|Quote|BracketLeft|BracketRight|Backslash|Minus|Equal)$/;

/** Why a combo cannot be given to an action, or null when it can. */
export function refusalOf(
  action: ShortcutAction,
  combo: Combo,
  bindings: Readonly<Record<ShortcutAction, Combo>>,
): string | null {
  if (!ASSIGNABLE_CODE.test(combo.code))
    return `"${combo.code}" cannot be a shortcut key`;
  if (!combo.ctrl && !combo.alt && !combo.meta) {
    return 'a shortcut needs Ctrl, Alt or Meta, or it would type over the text';
  }
  // Meta is Cmd on a Mac and does what Ctrl does, so both reserve the same keys.
  if ((combo.ctrl || combo.meta) && !combo.alt) {
    const reserved = combo.shift ? RESERVED_CTRL_SHIFT_CODES : RESERVED_CTRL_CODES;
    if (reserved.has(combo.code)) {
      return `${formatCombo(combo)} is a standard key of the browser or the editor`;
    }
  }
  if (RESERVED_ALONE_CODES.has(combo.code)) return `${combo.code} is the browser's own`;
  for (const other of SHORTCUT_ACTIONS) {
    if (other === action) continue;
    if (sameCombo(bindings[other], combo)) {
      return `${formatCombo(combo)} is already the key of "${SHORTCUT_TITLES[other]}"`;
    }
  }
  return null;
}

/** Whether two combos are the same key with the same modifiers. */
export function sameCombo(a: Combo, b: Combo): boolean {
  return (
    a.code === b.code &&
    a.ctrl === b.ctrl &&
    a.shift === b.shift &&
    a.alt === b.alt &&
    a.meta === b.meta
  );
}

/** How a punctuation key reads in a tooltip, so the hints stay `Ctrl+,` and not `Ctrl+Comma`. */
const DISPLAY_KEYS: Readonly<Record<string, string>> = {
  Comma: ',',
  Period: '.',
  Slash: '/',
  Semicolon: ';',
  Quote: "'",
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Minus: '-',
  Equal: '=',
};

/** A combo as a person reads it: `Ctrl+Shift+M`, `Alt+Enter`. */
export function formatCombo(combo: Combo): string {
  const parts: string[] = [];
  if (combo.ctrl) parts.push('Ctrl');
  if (combo.meta) parts.push('Meta');
  if (combo.alt) parts.push('Alt');
  if (combo.shift) parts.push('Shift');
  parts.push(
    DISPLAY_KEYS[combo.code] ?? combo.code.replace(/^Key/, '').replace(/^Digit/, ''),
  );
  return parts.join('+');
}

/**
 * Actions whose Ctrl key also answers to Cmd on a Mac, as they always did: the
 * palette (`Ctrl+K` or `Cmd+K`) and confirm (`Ctrl+Enter` or `Cmd+Enter`). The
 * others are literal Ctrl on every platform, as the editor's tooltips say.
 */
const CMD_ALIASED: ReadonlySet<ShortcutAction> = new Set(['palette', 'confirm']);

/**
 * The Cmd form of an aliased action's key (`Cmd+Enter` for `Ctrl+Enter`), or null
 * when there is none: the action is not one of the aliased two, its key is not a
 * plain Ctrl key, or another action has that Cmd key itself. An explicit binding
 * always wins over the implicit alias, as `resolveKey`'s exact match does.
 */
export function cmdAliasOf(
  bindings: Readonly<Record<ShortcutAction, Combo>>,
  action: ShortcutAction,
): Combo | null {
  const own = bindings[action];
  if (!CMD_ALIASED.has(action) || !own.ctrl || own.meta || own.alt) return null;
  const alias: Combo = { ...own, ctrl: false, meta: true };
  for (const other of SHORTCUT_ACTIONS) {
    if (sameCombo(bindings[other], alias)) return null;
  }
  return alias;
}

/** The action a key press asks for under `bindings`, or null when none does. */
export function resolveKey(
  event: KeyFacts,
  bindings: Readonly<Record<ShortcutAction, Combo>>,
): ShortcutAction | null {
  const find = (pressed: Combo): ShortcutAction | null => {
    for (const action of SHORTCUT_ACTIONS) {
      if (sameCombo(bindings[action], pressed)) return action;
    }
    return null;
  };
  const exact = find({
    ctrl: event.ctrlKey,
    shift: event.shiftKey,
    alt: event.altKey,
    meta: event.metaKey,
    code: event.code,
  });
  if (exact !== null) return exact;
  // Cmd where the binding says Ctrl, for the two actions that have always taken it.
  if (event.metaKey && !event.ctrlKey) {
    const aliased = find({
      ctrl: true,
      shift: event.shiftKey,
      alt: event.altKey,
      meta: false,
      code: event.code,
    });
    if (aliased !== null && CMD_ALIASED.has(aliased)) return aliased;
  }
  return null;
}

/**
 * The key's name in ProseMirror's keymap notation (`Ctrl-,`, `Shift-Ctrl-d`,
 * `Ctrl-Enter`), for the actions the target editor handles itself. Modifier
 * order does not matter to ProseMirror, which normalises it.
 */
export function pmKeyName(combo: Combo): string {
  const named: Record<string, string> = {
    Comma: ',',
    Period: '.',
    Slash: '/',
    Semicolon: ';',
    Quote: "'",
    BracketLeft: '[',
    BracketRight: ']',
    Backslash: '\\',
    Minus: '-',
    Equal: '=',
    Space: 'Space',
  };
  let key = named[combo.code] ?? combo.code;
  if (/^Key[A-Z]$/.test(combo.code)) key = combo.code.slice(3).toLowerCase();
  else if (/^Digit[0-9]$/.test(combo.code)) key = combo.code.slice(5);
  const mods = [
    combo.alt ? 'Alt' : '',
    combo.ctrl ? 'Ctrl' : '',
    combo.meta ? 'Meta' : '',
    combo.shift ? 'Shift' : '',
  ].filter(Boolean);
  return [...mods, key].join('-');
}

/**
 * Bindings after one action is given a combo, or the reason it cannot be.
 * Nothing changes on a refusal, so the editor never runs on a half-made change.
 */
export function assignKey(
  bindings: Readonly<Record<ShortcutAction, Combo>>,
  action: ShortcutAction,
  combo: Combo,
): { ok: true; bindings: Record<ShortcutAction, Combo> } | { ok: false; reason: string } {
  const reason = refusalOf(action, combo, bindings);
  if (reason !== null) return { ok: false, reason };
  return { ok: true, bindings: { ...bindings, [action]: combo } };
}

/** The defaults, as a fresh object the caller may change. */
export function resetBindings(): Record<ShortcutAction, Combo> {
  return { ...DEFAULT_BINDINGS };
}

/** The bindings as JSON for a browser store. */
export function serializeBindings(
  bindings: Readonly<Record<ShortcutAction, Combo>>,
): string {
  return JSON.stringify(bindings);
}

const isCombo = (v: unknown): v is Combo => {
  if (typeof v !== 'object' || v === null) return false;
  const c = v as Record<string, unknown>;
  return (
    typeof c.code === 'string' &&
    typeof c.ctrl === 'boolean' &&
    typeof c.shift === 'boolean' &&
    typeof c.alt === 'boolean' &&
    typeof c.meta === 'boolean'
  );
};

/**
 * The bindings a store holds, or the defaults when the store is empty, not
 * JSON, missing an action, or holds a combo a rule refuses. The whole set
 * falls back, never one entry: a partial read could bind a key the person did
 * not choose.
 */
export function parseBindings(text: string | null): {
  bindings: Record<ShortcutAction, Combo>;
  fellBack: boolean;
} {
  if (text === null) return { bindings: resetBindings(), fellBack: false };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { bindings: resetBindings(), fellBack: true };
  }
  if (typeof raw !== 'object' || raw === null)
    return { bindings: resetBindings(), fellBack: true };
  const candidate = {} as Record<ShortcutAction, Combo>;
  for (const action of SHORTCUT_ACTIONS) {
    const value = (raw as Record<string, unknown>)[action];
    if (value === undefined && !Object.hasOwn(raw, action)) {
      candidate[action] = DEFAULT_BINDINGS[action];
      continue;
    }
    if (!isCombo(value)) return { bindings: resetBindings(), fellBack: true };
    candidate[action] = value;
  }
  for (const action of SHORTCUT_ACTIONS) {
    if (refusalOf(action, candidate[action], candidate) !== null) {
      return { bindings: resetBindings(), fellBack: true };
    }
  }
  return { bindings: candidate, fellBack: false };
}
