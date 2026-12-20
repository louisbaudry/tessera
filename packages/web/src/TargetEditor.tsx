/**
 * The editable target (v1-spec.md §7.2; backlog #29): one segment's
 * target as text and atomic tag chips, in a ProseMirror view over
 * `target-doc.ts`. Only the grid's active row has one; every other row
 * shows read-only chips.
 *
 * `Ctrl+,` places the next unplaced tag, `Ctrl+Shift+,` opens the tag
 * list; both are literal Ctrl on every platform, as in Trados — on a Mac,
 * Cmd+, is the browser's own settings — and both have a button in the
 * row for a keyboard layout where they misfire. So does Ctrl+Ins, copy
 * source (a Mac keyboard has no Insert key); Ctrl+Enter confirms the
 * segment and moves on (backlog #30, v1-spec.md §7.3). Merge/split is not
 * here yet.
 *
 * The editor sends what the translator placed when it leaves the segment
 * — blur, Esc, the row going away, the page going away — and only if the
 * document changed, or if the last write of the segment failed: the edit
 * then lives only in the grid's copy, and leaving sends it again. It
 * never re-reads the segment after opening it: a save's answer updates
 * the grid, not the text under the caret.
 *
 * A draft suggestion (backlog #138, `translation-engine-spec.md` D33) shows as a
 * strip above an empty target, with no mark of where it came from; `Ctrl+.` (or
 * its button) takes it. Taking it is a write the server makes and the grid
 * queues (`save-queue.ts`), so the text appears when the server has stored it
 * (`accepted`), under the caret, as an ordinary target to edit.
 *
 * Between those writes it autosaves (backlog #31): a moment after each
 * keystroke (`DRAFT_DELAY_MS`) the target goes to `onDraft`, which keeps
 * it in this browser and never sends it (`drafts.ts`) — the audited write
 * stays at the segment boundary.
 */
import type { Segment, Token } from '@cat-tool/core';
import { isBlankTarget, withoutHiddenTags } from '@cat-tool/core/model';
import { baseKeymap } from 'prosemirror-commands';
import { history, redo, undo } from 'prosemirror-history';
import { keymap } from 'prosemirror-keymap';
import type { Node as PmNode } from 'prosemirror-model';
import { TextSelection, type Command } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import 'prosemirror-view/style/prosemirror.css';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';

import { DRAFT_DELAY_MS } from './drafts.js';
import { loadShortcuts } from './prefs.js';
import { cmdAliasOf, formatCombo, pmKeyName } from './shortcuts.js';
import { fullTagLabel, tagLabel, tagTitle, toPieces } from './pieces.js';
import { describeFormat } from './tag-label.js';
import {
  choicesIn,
  clipboardSegment,
  copySource,
  createTargetState,
  docFromTokens,
  nextUnplaced,
  pasteOwn,
  pasteText,
  planInsert,
  SegmentClipboard,
  TAG_OP,
  targetFromDoc,
} from './target-doc.js';
import { pairGroups, paletteOf, type PaletteTag, type TagChoice } from './tags.js';

export interface CommitOptions {
  /** The page is going away: the request must outlive it. */
  readonly urgent: boolean;
}

interface TargetEditorProps {
  readonly segment: Segment;
  /** The segment's project, which a copy names with it (`segmentCopyKey`). */
  readonly project: string;
  /** The target language, for the browser's spell checker. */
  readonly tgtLang: string;
  /** Where the click that opened the editor landed, to put the caret there. */
  readonly clickAt?: { readonly x: number; readonly y: number };
  /**
   * The last write of this target failed, if it did — a new object for
   * each failure, so an open editor hears of one: leaving then sends the
   * target again, changed or not.
   */
  readonly failed?: object;
  /** The visible target, when the editor leaves it changed (or `failed`). */
  readonly onCommit: (segmentId: number, tokens: Token[], options: CommitOptions) => void;
  /**
   * The target as typed, a moment after a keystroke changed it: kept
   * where a crash cannot take it, never sent (`drafts.ts`).
   */
  readonly onDraft: (segmentId: number, tokens: Token[]) => void;
  /** Esc: done with this segment. */
  readonly onLeave: () => void;
  /**
   * A draft for this segment, if the page has one. Shown only while the target
   * is empty; there is nothing about it to show but its text.
   */
  readonly suggestion?: readonly Token[];
  /**
   * The target the server stored when the translator took the draft: a new
   * object for each, so an open editor hears of one. It is put in the editor
   * only if the target is still empty (the translator may have typed since).
   */
  readonly accepted?: { readonly tokens: readonly Token[] };
  /** `Ctrl+.` or the button: take the draft. The grid queues the write. */
  readonly onAccept: (segmentId: number) => void;
  /**
   * Ctrl+Enter, after the editor has sent any change (`onCommit`): confirm
   * this segment and go to the next one. Never called for a target with
   * nothing visible in it, which there is nothing to confirm in.
   */
  readonly onConfirm: (segmentId: number) => void;
  /**
   * `Ctrl+Shift+Enter` unless changed, after the editor has sent any change: mark this
   * segment revised and go on (issue #171, §7.12). Absent where the session may not
   * revise, and then the key does nothing.
   */
  readonly onRevise?: (segmentId: number) => void;
  /**
   * Hands the grid this editor's leave for the page going away (urgent),
   * and returns its release. The grid's one `pagehide` listener calls it
   * before sending the writes still waiting (`createPageHide`), so this
   * segment's write replaces a waiting one of its own rather than race it.
   */
  readonly registerPageHide: (leaveNow: () => void) => () => void;
}

/** Swallows a key the editor must not pass to the browser. */
const swallow: Command = () => true;

/** The chips a document holds, by role and id. */
function chipKeys(doc: PmNode): Map<string, string> {
  const keys = new Map<string, string>();
  doc.forEach((node) => {
    if (node.type.name !== 'tag') return;
    const a = node.attrs as { role: string; id: number; label: string; title: string };
    if (a.role !== 'close') keys.set(`${a.role}${a.id}`, `${a.label} ${a.title}`);
  });
  return keys;
}

export function TargetEditor({
  segment,
  project,
  tgtLang,
  clickAt,
  failed,
  onCommit,
  onDraft,
  onLeave,
  suggestion,
  accepted,
  onAccept,
  onConfirm,
  onRevise,
  registerPageHide,
}: TargetEditorProps) {
  // The segment as the editor opened it. A save replaces the grid's copy;
  // the editor keeps its own state (caret, undo) rather than restart.
  const [opened] = useState(segment);
  const [firstClick] = useState(clickAt);
  // The keys, read once as the editor opens (issue #193): the keymap and the tooltips agree.
  const [shortcuts] = useState(loadShortcuts);
  const formats = opened.formatTable;
  const groups = useMemo(
    () => pairGroups(opened.sourceTokens, opened.formatTable),
    [opened],
  );
  const palette = useMemo(
    () => paletteOf(opened.sourceTokens, opened.formatTable),
    [opened],
  );
  // The document as last rendered, for the unplaced list and the tag list.
  const [doc, setDoc] = useState<PmNode>(
    () =>
      docFromTokens(
        withoutHiddenTags(opened.targetTokens ?? [], opened.formatTable),
        opened.formatTable,
        pairGroups(opened.sourceTokens, opened.formatTable),
      ).doc,
  );
  const [note, setNote] = useState<string | null>(null);
  const [listOpen, setListOpen] = useState(false);

  const shell = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  // What was last sent, to tell a change from a click-through; null when
  // the next leave must send whatever is there.
  const committed = useRef<PmNode | null>(null);
  const callbacks = useRef({ onCommit, onDraft, onLeave, onConfirm, onAccept, onRevise });
  useEffect(() => {
    callbacks.current = { onCommit, onDraft, onLeave, onConfirm, onAccept, onRevise };
  });
  // The draft on offer, and whether taking it is already on its way, for the key.
  const suggestionNow = useRef(suggestion);
  const accepting = useRef(false);
  // What `accepted` and `failed` were when the draft was asked for: while neither
  // has changed since, the write is still on its way and the button waits.
  const [waitingOn, setWaitingOn] = useState<{
    readonly accepted: object | undefined;
    readonly failed: object | undefined;
  } | null>(null);
  const acceptingNow =
    waitingOn !== null && waitingOn.accepted === accepted && waitingOn.failed === failed;
  useEffect(() => {
    suggestionNow.current = suggestion;
  });
  // Set below, where the document is known: take the draft if it is on offer.
  const acceptNow = useRef<() => boolean>(() => false);
  // Set with the editor below: send what changed, then confirm.
  const confirmNow = useRef<(editor: EditorView) => void>(() => undefined);
  // Set with the editor below: send what changed, then mark the segment revised.
  const reviseNow = useRef<(editor: EditorView) => void>(() => undefined);

  useEffect(() => {
    const visible = withoutHiddenTags(opened.targetTokens ?? [], opened.formatTable);
    const place =
      (tag: PaletteTag | undefined): Command =>
      (state, dispatch) => {
        if (!tag) {
          setNote('Every tag is placed.');
          return true;
        }
        const plan = planInsert(state, tag, opened.formatTable);
        if (!plan.ok) setNote(plan.reason);
        else dispatch?.(plan.tr);
        return true;
      };
    const keys = shortcuts;
    const confirmKey: Command = (_state, _dispatch, editor) => {
      if (editor) confirmNow.current(editor);
      return true;
    };
    const keyHandlers: Record<string, Command> = {
      [pmKeyName(keys.nextTag)]: (state, dispatch) =>
        place(nextUnplaced(state, palette, opened.formatTable))(state, dispatch),
      [pmKeyName(keys.tagList)]: () => {
        setListOpen(true);
        return true;
      },
      [pmKeyName(keys.copySource)]: (state, dispatch) => {
        dispatch?.(copySource(state, opened.sourceTokens, opened.formatTable, groups));
        return true;
      },
      // A key that does nothing when no draft is on offer, so it never swallows a
      // keystroke for nothing.
      [pmKeyName(keys.acceptDraft)]: () => acceptNow.current(),
      [pmKeyName(keys.confirm)]: confirmKey,
      // Handled here, not by the grid's listener, so the text goes before the mark. A
      // session that may not revise gets nothing from the key (`onRevise` absent).
      [pmKeyName(keys.revise)]: (_state, _dispatch, editor) => {
        if (!editor || !callbacks.current.onRevise) return false;
        reviseNow.current(editor);
        return true;
      },
    };
    // Cmd on a Mac where confirm is bound to Ctrl, unless an action of its own has that key.
    const cmdConfirm = cmdAliasOf(keys, 'confirm');
    if (cmdConfirm) keyHandlers[pmKeyName(cmdConfirm)] = confirmKey;
    const loaded = createTargetState(visible, opened.formatTable, groups, [
      history(),
      keymap({
        // The keys the person may have changed (issue #193), named as ProseMirror names
        // them. The rest below are the editor's own and are not assignable.
        ...keyHandlers,
        // Fixed, not assignable: Esc leaves the segment, and leaving saves (§7.2).
        Escape: () => {
          callbacks.current.onLeave();
          return true;
        },
        'Mod-z': undo,
        'Mod-y': redo,
        'Shift-Mod-z': redo,
        // One line: a line break is a tag, not a keystroke.
        Enter: swallow,
        'Shift-Enter': swallow,
        // Formatting is tags, never the browser's own bold.
        'Mod-b': swallow,
        'Mod-i': swallow,
        'Mod-u': swallow,
      }),
      keymap(baseKeymap),
    ]);
    // A stored target the editor had to repair has never been saved as
    // shown; one whose last write failed is resent (the effect below).
    committed.current = loaded.repaired ? null : loaded.state.doc;
    // The draft waiting for typing to pause; a commit makes it moot.
    let drafting: ReturnType<typeof setTimeout> | undefined;
    const draftLater = (editor: EditorView) => {
      clearTimeout(drafting);
      drafting = setTimeout(() => {
        const doc = editor.state.doc;
        if (committed.current && doc.eq(committed.current)) return;
        callbacks.current.onDraft(opened.id, targetFromDoc(doc));
      }, DRAFT_DELAY_MS);
    };
    const commit = (editor: EditorView, urgent = false) => {
      clearTimeout(drafting);
      const doc = editor.state.doc;
      if (committed.current && doc.eq(committed.current)) return;
      committed.current = doc;
      callbacks.current.onCommit(opened.id, targetFromDoc(doc), { urgent });
    };

    confirmNow.current = (editor) => {
      if (isBlankTarget(targetFromDoc(editor.state.doc), opened.formatTable)) {
        setNote('Nothing to confirm: the target is empty.');
        return;
      }
      // Whatever changed goes first; the queue then confirms after it.
      commit(editor);
      callbacks.current.onConfirm(opened.id);
    };
    reviseNow.current = (editor) => {
      // An edit goes first; the server then refuses the mark if it left the segment
      // unconfirmed, and the grid says so.
      commit(editor);
      callbacks.current.onRevise?.(opened.id);
    };

    const clipboard = new SegmentClipboard(project, opened.id);
    const editor = new EditorView(host.current!, {
      state: loaded.state,
      attributes: {
        class: 'target-editor',
        spellcheck: 'true',
        lang: tgtLang,
        role: 'textbox',
        'aria-label': 'Target',
      },
      dispatchTransaction(tr) {
        const before = editor.state.doc;
        editor.updateState(editor.state.apply(tr));
        const after = editor.state.doc;
        if (before === after) return;
        setDoc(after);
        draftLater(editor);
        // A chip deleted by a keystroke takes its partner with it; say so,
        // since the translator may not have seen it go.
        const gone = [...chipKeys(before)].filter(([key]) => !chipKeys(after).has(key));
        setNote(
          gone.length > 0 && !tr.getMeta(TAG_OP)
            ? `Removed ${gone.map(([, what]) => what).join(', ')} — Ctrl+Z restores it.`
            : null,
        );
      },
      handlePaste(editorView, event, slice) {
        // This segment's own copy arrives parsed, chips and all, and
        // `pasteOwn` filters it; anything else — another segment's copy
        // too, whose tag ids name other tags — as one line of plain text.
        const html = event.clipboardData?.getData('text/html') ?? '';
        editorView.dispatch(
          clipboardSegment(html) === clipboard.key
            ? pasteOwn(editorView.state, slice, palette, opened.formatTable)
            : pasteText(
                editorView.state,
                event.clipboardData?.getData('text/plain') ?? '',
              ),
        );
        return true;
      },
      // Every copy marked as this segment's (`SegmentClipboard`).
      clipboardSerializer: clipboard,
      // Dragging would move chips around unchecked; nothing is dropped.
      handleDrop: () => true,
      // Copied text is the words, not the chips' numbers.
      clipboardTextSerializer: (slice) =>
        slice.content.textBetween(0, slice.content.size, '', ''),
      handleDOMEvents: {
        blur(editorView, event) {
          // Focus moving into this editor's own tag list or toolbar is
          // not leaving the segment.
          const to = (event as FocusEvent).relatedTarget as Node | null;
          if (!to || !shell.current?.contains(to)) commit(editorView);
          return false;
        },
      },
    });
    view.current = editor;
    if (firstClick) {
      const at = editor.posAtCoords({ left: firstClick.x, top: firstClick.y });
      if (at) {
        editor.dispatch(
          editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at.pos)),
        );
      }
    }
    editor.focus();

    const release = registerPageHide(() => commit(editor, true));
    return () => {
      release();
      commit(editor);
      clearTimeout(drafting);
      editor.destroy();
      view.current = null;
    };
  }, [
    opened,
    project,
    groups,
    palette,
    tgtLang,
    firstClick,
    registerPageHide,
    shortcuts,
  ]);

  // After the one above: a failed write is sent again on leaving, whether
  // it failed before the editor opened or while it is open.
  useEffect(() => {
    if (failed) committed.current = null;
  }, [failed]);

  // Taking the draft: only while it is on offer and the target is still empty.
  const tryAccept = (): boolean => {
    const editor = view.current;
    if (!editor || !suggestionNow.current || accepting.current) return false;
    if (!isBlankTarget(targetFromDoc(editor.state.doc), formats)) return false;
    accepting.current = true;
    setWaitingOn({ accepted, failed });
    callbacks.current.onAccept(opened.id);
    return true;
  };
  useEffect(() => {
    acceptNow.current = tryAccept;
  });

  // The server stored the draft as the target: show it, as an ordinary target. A
  // translator who typed while the write was on its way keeps their own text (the
  // server's draft stays a write they will overwrite or keep, as any other).
  useEffect(() => {
    if (!accepted) return;
    accepting.current = false;
    const editor = view.current;
    if (!editor) return;
    if (!isBlankTarget(targetFromDoc(editor.state.doc), formats)) return;
    const next = docFromTokens(
      withoutHiddenTags(accepted.tokens, formats),
      formats,
      groups,
    ).doc;
    const tr = editor.state.tr.replaceWith(
      0,
      editor.state.doc.content.size,
      next.content,
    );
    editor.dispatch(tr);
    // The server stored exactly this, so leaving is not a change to send.
    committed.current = editor.state.doc;
    editor.dispatch(editor.state.tr.setSelection(TextSelection.atEnd(editor.state.doc)));
    editor.focus();
  }, [accepted, formats, groups]);

  // A failed write ends the wait, so the key can be tried again.
  useEffect(() => {
    if (failed) accepting.current = false;
  }, [failed]);

  const insert = (tag: PaletteTag) => {
    const editor = view.current;
    if (!editor) return;
    const plan = planInsert(editor.state, tag, formats);
    if (plan.ok) editor.dispatch(plan.tr);
    else setNote(plan.reason);
    editor.focus();
  };

  const copyFromSource = () => {
    const editor = view.current;
    if (!editor) return;
    editor.dispatch(copySource(editor.state, opened.sourceTokens, formats, groups));
    editor.focus();
  };

  const choices = choicesIn(doc, palette, formats);
  const unplaced = choices.filter((c) => !c.placed).map((c) => c.tag);

  const offered =
    suggestion !== undefined && isBlankTarget(targetFromDoc(doc), formats)
      ? suggestion
      : null;

  return (
    <div className="editor-shell" ref={shell}>
      {offered && (
        <div className="suggestion" role="note" aria-label="Suggestion">
          <span className="suggestion-label">Suggestion</span>
          <span className="suggestion-text" lang={tgtLang}>
            {toPieces(offered, formats, groups).map((piece, i) =>
              piece.kind === 'text' ? (
                <span key={i}>{piece.text}</span>
              ) : (
                <span key={i} className={`chip chip-${piece.role}`} title={piece.title}>
                  <span className="chip-short">{piece.label}</span>
                  <span className="chip-full">{piece.full}</span>
                </span>
              ),
            )}
          </span>
          <button
            type="button"
            className="link"
            disabled={acceptingNow}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              tryAccept();
              view.current?.focus();
            }}
            title={`Use suggestion (${formatCombo(shortcuts.acceptDraft)})`}
          >
            Use suggestion
          </button>
        </div>
      )}
      <div ref={host} />
      <div className="editor-bar">
        {unplaced.length > 0 && (
          <span className="unplaced">
            {unplaced.map((tag) => (
              <button
                key={`${tag.role}${tag.id}`}
                type="button"
                className="chip chip-button"
                title={`Place ${describeFormat(formats.find((f) => f.id === tag.fmt))} (Ctrl+,)`}
                // Keep the caret where it is in the editor.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insert(tag)}
              >
                <ChipText tag={tag} formats={formats} />
              </button>
            ))}
          </span>
        )}
        {palette.length > 0 && (
          <button
            type="button"
            className="link"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setListOpen(true)}
            title="Tag list (Ctrl+Shift+,)"
          >
            {unplaced.length > 0 ? 'Tags…' : 'All tags placed · list…'}
          </button>
        )}
        <button
          type="button"
          className="link"
          onMouseDown={(e) => e.preventDefault()}
          onClick={copyFromSource}
          title="Copy source to target (Ctrl+Ins)"
        >
          Copy source
        </button>
        {note && (
          <span className="editor-note" role="status">
            {note}
          </span>
        )}
      </div>
      {listOpen && (
        <TagList
          choices={choices}
          formats={formats}
          onChoose={(tag) => {
            setListOpen(false);
            insert(tag);
          }}
          onClose={() => {
            setListOpen(false);
            view.current?.focus();
          }}
        />
      )}
    </div>
  );
}

function chipLabels(tag: PaletteTag, formats: Segment['formatTable']) {
  const role = tag.role === 'pair' ? 'open' : 'ph';
  const words = describeFormat(formats.find((f) => f.id === tag.fmt));
  const last = tag.members.length > 0 ? tag.members[tag.members.length - 1] : undefined;
  return {
    role,
    short: tagLabel(role, tag.id, last),
    full: fullTagLabel(role, tag.id, words, last),
    title: tagTitle(words, tag.members),
  };
}

function ChipText({
  tag,
  formats,
}: {
  tag: PaletteTag;
  formats: Segment['formatTable'];
}) {
  const labels = chipLabels(tag, formats);
  return (
    <>
      <span className="chip-short">{labels.short}</span>
      <span className="chip-full">{labels.full}</span>
    </>
  );
}

/**
 * Every tag the source has for the translator to place, placed ones
 * marked — choosing one of those moves it. Arrow keys and Enter, or a
 * tag's number; Esc returns to the editor.
 */
function TagList({
  choices,
  formats,
  onChoose,
  onClose,
}: {
  choices: readonly TagChoice[];
  formats: Segment['formatTable'];
  onChoose: (tag: PaletteTag) => void;
  onClose: () => void;
}) {
  const palette = choices.map((c) => c.tag);
  const [active, setActive] = useState(() =>
    Math.max(
      0,
      choices.findIndex((c) => !c.placed),
    ),
  );
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => list.current?.focus(), []);

  const onKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    if (e.key === 'ArrowDown') setActive((i) => Math.min(palette.length - 1, i + 1));
    else if (e.key === 'ArrowUp') setActive((i) => Math.max(0, i - 1));
    else if (e.key === 'Enter' && palette[active]) onChoose(palette[active]);
    else if (e.key === 'Escape') onClose();
    else if (/^\d$/.test(e.key)) {
      const i = palette.findIndex((t) => String(t.id).startsWith(e.key));
      if (i >= 0) setActive(i);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <ul
      className="tag-list"
      role="listbox"
      aria-label="Tags"
      tabIndex={0}
      ref={list}
      aria-activedescendant={`tag-option-${active}`}
      onKeyDown={onKeyDown}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onClose();
      }}
    >
      {choices.map(({ tag, placed: isPlaced }, i) => {
        const labels = chipLabels(tag, formats);
        return (
          <li
            key={`${tag.role}${tag.id}`}
            id={`tag-option-${i}`}
            role="option"
            aria-selected={i === active}
            className={i === active ? 'active' : undefined}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onChoose(tag)}
          >
            <span className={`chip chip-${labels.role}`}>{labels.short}</span>
            <span>{labels.title}</span>
            {isPlaced && <span className="muted">placed {'✓'}</span>}
          </li>
        );
      })}
    </ul>
  );
}
