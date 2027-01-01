/**
 * The segment grid (v1-spec.md §7.1; backlog #28): source left, target
 * right, a status/origin/QA gutter, and only the rows on screen in the
 * DOM. Clicking a target opens it in the tag-aware editor (§7.2; backlog
 * #29) — one row at a time. Ctrl+Enter in it confirms the segment and
 * opens the next one still to do (§7.3; backlog #30). The QA panel under
 * it lists the file's findings, jumps to their segments and dismisses
 * them (backlog #33). The filter bar above it narrows the rows shown, and
 * the progress line counts segments and words confirmed (backlog #34).
 * Two regions that are read and not drawn say a confirmation gained, lost
 * or refused to a screen reader (issue #391, `announce.ts`).
 */
import type { FormatEntry, QaIssue, Segment, SegmentStatus, Token } from '@cat-tool/core';
import {
  HOLD_POLL_MS,
  HOLD_RENEW_MS,
  isBlankTarget,
  withoutHiddenTags,
  type ErrorCategory,
  type ErrorSeverity,
} from '@cat-tool/core/model';
import {
  defaultRangeExtractor,
  useVirtualizer,
  type Range,
} from '@tanstack/react-virtual';
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { flushSync } from 'react-dom';

import {
  api,
  ApiError,
  type Account,
  type FileSegments,
  type ProjectDetail,
  type Restructured,
  type RevisionErrorView,
} from './api.js';
import {
  originBadge,
  qaMarks,
  replaceIssues,
  REVISED_BADGE,
  STATUS_BADGE,
  statusOf,
  type QaMark,
} from './gutter.js';
import { AddTermDialog } from './AddTermDialog.js';
import {
  failedAnnouncement,
  revisionAnnouncement,
  savedAnnouncement,
} from './announce.js';
import { ConcordanceDialog } from './ConcordanceDialog.js';
import { FindReplaceDialog } from './FindReplaceDialog.js';
import { draftFromSelection, type TermDraft, type TermSide } from './add-term.js';
import { nextUnconfirmed } from './advance.js';
import { heldByOthers, heldLabel, holdNote, holdRefusal } from './holds.js';
import { markVersions, nextUnrevised, revisedIds } from './revision.js';
import { nextMarked } from './commands.js';
import { isCursorKey, moveCursor, segmentToOpen } from './grid-entry.js';
import { formatCombo, resolveKey } from './shortcuts.js';
import { FilterBar } from './FilterBar.js';
import { CommandPalette, type PaletteCommand } from './CommandPalette.js';
import { startFromSelection, type ConcordanceStart } from './concordance.js';
import { GlossaryPanel } from './GlossaryPanel.js';
import { ResourcesPanel } from './ResourcesPanel.js';
import { JobPayable } from './JobPayable.js';
import { parseProjectKey } from './project-key.js';
import { NO_FILTER, progress, visibleSegments, type SegmentFilter } from './filter.js';
import {
  browserStorage,
  createDrafts,
  draftText,
  recoverDrafts,
  sameTarget,
} from './drafts.js';
import { estimateRowHeight } from './layout.js';
import { toPieces } from './pieces.js';
import {
  loadFullTags,
  loadShortcuts,
  loadGlossaryPanel,
  loadResourcesPanel,
  loadQaPanel,
  saveFullTags,
  saveGlossaryPanel,
  saveResourcesPanel,
  saveQaPanel,
} from './prefs.js';
import { withIssue } from './qa-panel.js';
import { QaModeBar } from './QaModeBar.js';
import { QaPanel } from './QaPanel.js';
import { RevisionErrorsPanel } from './RevisionErrorsPanel.js';
import { ReadingView } from './ReadingView.js';
import { afterEdit, LIVE_QA, type QaModeView } from './qa-mode.js';
import { createPageHide, createSaveQueue } from './save-queue.js';
import { useSession } from './session-context.js';
import { splitOffset, type SourceChild } from './split-point.js';
import { createPrefetcher, planPrefetch } from './suggestions.js';
import { pairGroups } from './tags.js';
import { TargetEditor, type CommitOptions } from './TargetEditor.js';
import { useLoad } from './use-load.js';

interface GridData {
  /** Whose drafts this browser may offer back (`drafts.ts`). */
  readonly account: Account;
  readonly detail: ProjectDetail;
  readonly file: FileSegments;
  readonly issues: readonly QaIssue[];
  /** Live or deferred QA, and whether the findings are out of date (issue #361). */
  readonly qaMode: QaModeView;
  /** The drafts the project holds, as tokens only (`api.suggestions`). */
  readonly suggestions: ReadonlyArray<{
    readonly segmentId: number;
    readonly tokens: Token[];
  }>;
}

/** Why a segment's last write failed: a new object for each failure. */
interface SaveFailure {
  readonly message: string;
}

/** One thing said to a screen reader; `n` makes a repeat of the same words a new node. */
interface Said {
  readonly text: string;
  readonly n: number;
}

/**
 * How long an announcement stays in its region. Long enough to be read, short enough that
 * someone reading the page afterwards does not meet a stale "Segment 12 confirmed".
 */
const ANNOUNCEMENT_MS = 7000;

export function Grid({ project, fileId }: { project: string; fileId: number }) {
  // Bumped after a find-and-replace wrote segments: the grid loads them again (§7.8).
  const [reloads, setReloads] = useState(0);
  const data = useLoad(
    useCallback(
      async (token: string, signal: AbortSignal): Promise<GridData> => {
        const [account, detail, file, qa, drafts, qaMode] = await Promise.all([
          api.me(token, signal),
          api.project(token, project, signal),
          api.segments(token, project, fileId, signal),
          api.qaIssues(token, project, fileId, signal),
          // Drafts are an extra: the grid never waits on them or fails for them.
          api.suggestions(token, project, signal).catch(() => ({ suggestions: [] })),
          // The mode is an extra too: a project is live until the server says otherwise.
          api.qaMode(token, project, signal).catch(() => LIVE_QA),
        ]);
        return {
          account,
          detail,
          file,
          issues: qa.issues,
          qaMode,
          suggestions: drafts.suggestions,
        };
      },
      // `reloads` is not read: a new one makes a new load.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [project, fileId, reloads],
    ),
  );
  if (data.state === 'loading') return <p className="muted">Loading segments{'…'}</p>;
  if (data.state === 'error') return <p className="error">{data.message}</p>;
  return (
    <SegmentGrid
      project={project}
      data={data.data}
      onReplaced={() => setReloads((n) => n + 1)}
    />
  );
}

function SegmentGrid({
  project,
  data,
  onReplaced,
}: {
  project: string;
  data: GridData;
  onReplaced: () => void;
}) {
  const { detail, file } = data;
  const { token, signOut } = useSession();
  const [segments, setSegments] = useState(file.segments);
  const [issues, setIssues] = useState(data.issues);
  const [qaMode, setQaMode] = useState(data.qaMode);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [clickAt, setClickAt] = useState<{ x: number; y: number } | undefined>();
  const [unsaved, setUnsaved] = useState<ReadonlyMap<number, SaveFailure>>(new Map());
  const [fullTags, setFullTags] = useState(loadFullTags);
  const [note, setNote] = useState<string | null>(null);
  // What a row's badge shows a sighted translator, said (issue #391, audit N3): a
  // confirmation gained or lost in the polite region, a failed write in the alert one.
  // What is worth saying is `announce.ts`'s; a save that changes neither is silent.
  const [said, setSaid] = useState<{
    readonly status: Said | null;
    readonly alert: Said | null;
  }>({ status: null, alert: null });
  useEffect(() => {
    if (said.status === null && said.alert === null) return;
    const timer = window.setTimeout(
      () => setSaid({ status: null, alert: null }),
      ANNOUNCEMENT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [said]);
  const [qaOpen, setQaOpen] = useState(loadQaPanel);
  // Not kept between visits: the reading view is for a look at the whole, not a working layout.
  const [readingOpen, setReadingOpen] = useState(false);
  const [glossaryOpen, setGlossaryOpen] = useState(loadGlossaryPanel);
  const [resourcesOpen, setResourcesOpen] = useState(loadResourcesPanel);
  // The glossary is the owner's to manage (backlog #45): another account's project has none.
  const { name: projectName, tenantId: projectTenant } = parseProjectKey(project);
  const foreign = projectTenant !== null;
  // The tenant's staff, or a reviser on a grant (issue #447); the routes decide, this only
  // offers the key and the commands. An older server sends no flag: staff only, as before.
  const canRevise = detail.canRevise ?? !foreign;
  // The drafts on offer, by segment, and the target the server last stored for one
  // the translator took (a new object each time: the open editor shows it).
  const [suggestions, setSuggestions] = useState<ReadonlyMap<number, readonly Token[]>>(
    () => new Map(data.suggestions.map((d) => [d.segmentId, d.tokens])),
  );
  const [accepted, setAccepted] = useState<
    { readonly id: number; readonly tokens: readonly Token[] } | undefined
  >();
  const [dismissing, setDismissing] = useState<ReadonlySet<string>>(new Set());
  const marks = useMemo(() => qaMarks(issues), [issues]);
  // The stored revision marks (issue #171, §7.12), and the segments they hold for now: a
  // mark is a version, so an edit here drops the badge with no request.
  const [revisionMarks, setRevisionMarks] = useState(() => markVersions(file.revisions));
  const revised = useMemo(
    () => revisedIds(segments, revisionMarks),
    [segments, revisionMarks],
  );
  const positions = useMemo(() => new Map(segments.map((s, i) => [s.id, i])), [segments]);
  // The errors revisers recorded on the file (issue #449, §7.14), and the panel that lists
  // them. Not kept between visits: it is opened to revise, not as a working layout.
  const [revisionErrors, setRevisionErrors] = useState<readonly RevisionErrorView[]>(
    () => file.revisionErrors ?? [],
  );
  const [errorsOpen, setErrorsOpen] = useState(false);
  const [errorsBusy, setErrorsBusy] = useState(false);
  const [errorsFailure, setErrorsFailure] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState<SegmentFilter>(NO_FILTER);
  // The rows on screen: the filter's, in document order, the open one kept.
  const shown = useMemo(
    () => visibleSegments(segments, marks, filter, activeId, revised),
    [segments, marks, filter, activeId, revised],
  );
  const done = useMemo(
    () => progress(segments, detail.project.srcLang, revised),
    [segments, detail.project.srcLang, revised],
  );

  const activeIndex = useMemo(
    () => (activeId === null ? -1 : shown.findIndex((s) => s.id === activeId)),
    [shown, activeId],
  );
  // The editing row stays in the DOM when scrolled away, so it keeps its
  // caret and undo history instead of being unmounted and saved.
  const rangeExtractor = useCallback(
    (range: Range) => {
      const indexes = defaultRangeExtractor(range);
      if (activeIndex < 0 || indexes.includes(activeIndex)) return indexes;
      return [...indexes, activeIndex].sort((a, b) => a - b);
    },
    [activeIndex],
  );

  // The virtualizer's API is not memoisable, which the React compiler
  // lint knows; nothing here relies on memoising it.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: shown.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => {
      const s = shown[i]!;
      return estimateRowHeight(s.sourceTokens, s.targetTokens);
    },
    getItemKey: (i) => shown[i]!.id,
    overscan: 10,
    rangeExtractor,
  });

  // Writes go through one queue for the grid's life (`save-queue.ts`); the
  // session and the versions this page loaded are read when a write goes.
  const session = useRef({ token, project, signOut });
  useEffect(() => {
    session.current = { token, project, signOut };
  });
  const loadedVersions = useRef(new Map(file.segments.map((s) => [s.id, s.updatedAt])));
  // The segments of this file, for the answers that cover the project's.
  const [inFile] = useState(() => new Set(file.segments.map((s) => s.id)));
  // Keystroke drafts (backlog #31): kept in this browser between the
  // audited writes, cleared once a write says what they say.
  const [drafts] = useState(() =>
    createDrafts(browserStorage(), { account: data.account.id, project }),
  );
  // The rows and their numbers as last drawn, for the answers that arrive later.
  const segmentsNow = useRef(segments);
  const shownNow = useRef(shown);
  const positionsNow = useRef(positions);
  useEffect(() => {
    segmentsNow.current = segments;
    shownNow.current = shown;
    positionsNow.current = positions;
  });
  const numberOf = (segmentId: number): number | undefined => {
    const at = positionsNow.current.get(segmentId);
    return at === undefined ? undefined : at + 1;
  };
  const say = (channel: 'status' | 'alert', text: string) =>
    setSaid((was) => ({ ...was, [channel]: { text, n: (was[channel]?.n ?? 0) + 1 } }));
  const [queue] = useState(() => {
    return createSaveQueue({
      send: (segmentId, tokens, baseUpdatedAt, urgent) =>
        api.saveTarget(
          session.current.token,
          session.current.project,
          segmentId,
          { targetTokens: tokens, baseUpdatedAt },
          { keepalive: urgent },
        ),
      confirm: (segmentId, baseUpdatedAt) =>
        api.confirm(session.current.token, session.current.project, segmentId, {
          baseUpdatedAt,
        }),
      accept: (segmentId, baseUpdatedAt) =>
        api
          .acceptSuggestion(session.current.token, session.current.project, segmentId, {
            baseUpdatedAt,
          })
          .then((result) => {
            // The draft is the target now: the editor shows what the server
            // stored, and the offer is used up.
            setAccepted({
              id: segmentId,
              tokens: withoutHiddenTags(
                result.segment.targetTokens ?? [],
                result.segment.formatTable,
              ),
            });
            setSuggestions((all) => {
              const next = new Map(all);
              next.delete(segmentId);
              return next;
            });
            return result;
          }),
      loadedVersion: (segmentId) => loadedVersions.current.get(segmentId),
      onSaved: (segmentId, result, latest, kind) => {
        const spoken = savedAnnouncement({
          position: numberOf(segmentId),
          kind,
          before: segmentsNow.current.find((s) => s.id === segmentId)?.status,
          after: result.segment.status,
          confirmFollows: queue.pending(segmentId) === 'confirm',
          qa: result.rerun.includes(segmentId)
            ? qaMarks(result.issues.filter((i) => i.segmentId === segmentId)).get(
                segmentId,
              )
            : undefined,
        });
        if (spoken !== null) say('status', spoken);
        // The row takes what the server stored — unless a later edit of
        // it is still on its way, whose text the row already shows.
        setSegments((all) =>
          all.map((s) =>
            s.id !== segmentId
              ? s
              : latest
                ? result.segment
                : { ...result.segment, targetTokens: s.targetTokens },
          ),
        );
        setIssues((all) => replaceIssues(all, result.rerun, result.issues, inFile));
        // A deferred project reran nothing: its findings are now out of date (issue #361).
        setQaMode(afterEdit);
        // A draft this write already says is done with. One typed since
        // now goes over the version this write returned — this tab's own.
        const draft = drafts.read(segmentId);
        if (draft && sameTarget(draft.tokens, result.segment)) drafts.clear(segmentId);
        else if (draft)
          drafts.write(segmentId, { ...draft, base: queue.version(segmentId) });
        if (!latest) return;
        setUnsaved((all) => {
          if (!all.has(segmentId)) return all;
          const next = new Map(all);
          next.delete(segmentId);
          return next;
        });
      },
      onFailed: (segmentId, err, latest, kind) => {
        if (err instanceof ApiError && err.status === 401) {
          session.current.signOut();
          return;
        }
        // A later write of the segment answers for it.
        if (!latest) return;
        const what = err instanceof Error ? err.message : String(err);
        const message =
          kind === 'confirm'
            ? `Not confirmed: ${what}`
            : kind === 'accept'
              ? `Suggestion not used: ${what}`
              : err instanceof ApiError && err.status === 409
                ? `${err.message}: this edit was not saved. Reload the file to see the segment as it is now.`
                : `Not saved: ${what}`;
        setUnsaved((all) => new Map(all).set(segmentId, { message }));
        say('alert', failedAnnouncement(numberOf(segmentId), message));
      },
    });
  });

  // Drafts ahead of the cursor (backlog #138, D37): one request at a time, quiet
  // when there is none, so a segment the batch missed still has one when the
  // translator gets there and nothing waits on it.
  const [prefetcher] = useState(() => {
    const p = createPrefetcher({
      ask: async (segmentId) =>
        (
          await api.askSuggestion(
            session.current.token,
            session.current.project,
            segmentId,
          )
        ).tokens,
      onSuggestion: (segmentId, tokens) =>
        setSuggestions((all) => new Map(all).set(segmentId, tokens)),
    });
    for (const d of data.suggestions) p.have(d.segmentId);
    return p;
  });
  useEffect(() => {
    prefetcher.want(planPrefetch(shown, activeId, prefetcher.settled));
  }, [prefetcher, shown, activeId]);
  const acceptSuggestion = useCallback(
    (segmentId: number) => queue.accept(segmentId),
    [queue],
  );

  // One `pagehide` listener, so the open editor's write goes before the
  // ones still waiting (`createPageHide`), each a `keepalive` request.
  const [pageHide] = useState(() => createPageHide(queue));
  useEffect(() => {
    const onPageHide = () => pageHide.onPageHide();
    window.addEventListener('pagehide', onPageHide);
    return () => window.removeEventListener('pagehide', onPageHide);
  }, [pageHide]);

  // Segments open in someone else's editor (issue #173, §7.15), as the last poll or refusal
  // said: such a row does not open here, and says it is in use.
  const [heldOthers, setHeldOthers] = useState<ReadonlyMap<number, string | null>>(
    new Map(),
  );
  const heldNow = useRef(heldOthers);
  useEffect(() => {
    heldNow.current = heldOthers;
  });
  const activate = useCallback((id: number, at?: { x: number; y: number }) => {
    const held = heldNow.current;
    if (held.has(id)) {
      const at = positionsNow.current.get(id);
      setNote(holdNote(at === undefined ? undefined : at + 1, held.get(id) ?? null));
      return;
    }
    setClickAt(at);
    setActiveId(id);
  }, []);
  // Esc leaves the segment and puts focus on the grid, which Enter reopens at the same
  // segment (issue #193, audit K1 and K2). Without the focus move it fell to the page's top,
  // twenty-five Tab presses from the grid.
  // The row cursor (issue #391, audit K4): the segment the arrow keys are on while no segment
  // is open. Leaving a segment puts the cursor on it, so Esc then Enter returns to it and the
  // arrows carry on from there.
  const [cursorId, setCursorId] = useState<number | null>(null);
  // The segment an error would be recorded on: the open one, else the row under the
  // cursor, kept when focus moves into the panel's form (which closes the editor).
  const [errorTarget, setErrorTarget] = useState<number | null>(null);
  useEffect(() => {
    const inHand = activeId ?? cursorId;
    if (inHand !== null) setErrorTarget(inHand);
  }, [activeId, cursorId]);
  // The cursor's row takes real keyboard focus, which is what tells a screen reader where
  // the cursor is: the rows' own role cannot point at a row (`aria-activedescendant` is not
  // supported on a `rowgroup`). The row may not be in the page yet when the cursor moves to
  // it (the list is virtualised), so the focus is owed until a render finds the row.
  const rowFocusOwed = useRef(false);
  useEffect(() => {
    if (!rowFocusOwed.current || activeId !== null || cursorId === null) return;
    const row = document.getElementById(`segment-row-${cursorId}`);
    if (!row) return;
    rowFocusOwed.current = false;
    row.focus({ preventScroll: true });
  });
  const leave = useCallback(() => {
    setActiveId((id) => {
      if (id !== null) setCursorId(id);
      return null;
    });
    // The rows first, so focus is never lost; then the row left, once it is drawn as a row.
    scrollRef.current?.focus({ preventScroll: true });
    rowFocusOwed.current = true;
  }, []);
  // Enter on the grid itself opens a segment (issue #193, audit K1): the one last left, or
  // the first editable one in view. Only a key pressed on the scroller, never one that
  // bubbled up from the editor inside it.
  // The arrow keys, Page Up/Down, Home and End move the row cursor; Enter opens the row it
  // is on (a locked row does not open), or with no cursor the first editable one in view.
  const openFromGrid = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    // A key pressed on the rows as a whole or on a row itself, never one from inside a row
    // (the editor, a tag button).
    const onRow = (e.target as HTMLElement).getAttribute('role') === 'row';
    if (e.target !== e.currentTarget && !onRow) return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    // While a segment is open these keys are not the cursor's: it is hidden then, and moving
    // it would scroll the open editor away. Esc closes the segment first.
    if (activeId !== null) return;
    const offset = virtualizer.scrollOffset ?? 0;
    const inView = virtualizer.getVirtualItems().find((item) => item.end > offset);
    const cursor = cursorId === null ? -1 : shown.findIndex((s) => s.id === cursorId);
    if (isCursorKey(e.key)) {
      const to = moveCursor(
        shown.length,
        cursor === -1 ? null : cursor,
        inView?.index ?? 0,
        e.key,
      );
      // The key is the grid's either way: it must not also scroll the rows under the cursor.
      e.preventDefault();
      if (to === null) return;
      setCursorId(shown[to]!.id);
      rowFocusOwed.current = true;
      virtualizer.scrollToIndex(to, { align: 'auto' });
      return;
    }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    // A cursor on a locked row is for reading: Enter there opens nothing, and does not jump
    // to some other row either.
    if (cursor !== -1 && statusOf(shown[cursor]!) === 'locked') return;
    const to = segmentToOpen(
      shown.map((s) => ({ id: s.id, editable: statusOf(s) !== 'locked' })),
      cursorId,
      inView?.index ?? 0,
    );
    if (to === null) return;
    activate(shown[to]!.id);
    virtualizer.scrollToIndex(to, { align: 'auto' });
  };
  // Ctrl+Enter: the editor has sent any change; the queue confirms after
  // it. The next segment opens at once — the answer, or a refusal shown on
  // the row, follows — and scrolls into view if it is not.
  // Within the filter: the next segment still to do among those shown.
  const confirmAndAdvance = useCallback(
    (segmentId: number) => {
      queue.confirm(segmentId);
      const all = shownNow.current;
      const to = nextUnconfirmed(
        all,
        all.findIndex((s) => s.id === segmentId),
      );
      if (to === null) {
        setActiveId(null);
        return;
      }
      activate(all[to]!.id);
      virtualizer.scrollToIndex(to, { align: 'auto' });
    },
    [queue, activate, virtualizer],
  );
  // The open editor's target, kept in this browser until a write of it
  // lands; over the version that write would go over.
  const keepDraft = useCallback(
    (segmentId: number, tokens: Token[]) => {
      const segment = segmentsNow.current.find((s) => s.id === segmentId);
      if (!segment) return;
      drafts.write(segmentId, {
        base: queue.version(segmentId),
        sourceHash: segment.sourceHash,
        tokens,
        savedAt: Date.now(),
      });
    },
    [drafts, queue],
  );
  const commit = useCallback(
    (segmentId: number, tokens: Token[], options: CommitOptions) => {
      // Until the answer: the write may never land, and the page with it.
      keepDraft(segmentId, tokens);
      // Shown at once; the server's answer replaces it with what it stored,
      // which for nothing visible but spaces is no target (`isBlankTarget`).
      setSegments((all) =>
        all.map((s) =>
          s.id === segmentId
            ? {
                ...s,
                targetTokens: isBlankTarget(tokens, s.formatTable) ? null : tokens,
              }
            : s,
        ),
      );
      queue.save(segmentId, tokens, options.urgent);
    },
    [queue, keepDraft],
  );

  // The drafts a page that went away left of this file's segments, once
  // (`recoverDrafts`): one still over the stored version is the leave-write
  // that page never made, and goes now; one whose segment was saved
  // elsewhere since is shown, never applied.
  const recovered = useRef(false);
  useEffect(() => {
    if (recovered.current) return;
    recovered.current = true;
    const { resend, conflicts, drop } = recoverDrafts(file.segments, drafts.all());
    for (const id of drop) drafts.clear(id);
    for (const { id } of conflicts) drafts.clear(id);
    for (const { id, tokens } of resend) commit(id, [...tokens], { urgent: false });
    if (conflicts.length > 0) {
      setUnsaved((all) => {
        const next = new Map(all);
        for (const { id, tokens } of conflicts) {
          next.set(id, {
            message: `Not restored: "${draftText(tokens)}", typed before the page closed, was never saved, and the segment has been saved elsewhere since.`,
          });
        }
        return next;
      });
    }
    const said: string[] = [];
    if (resend.length > 0) {
      said.push(`${resend.length.toLocaleString()} unsaved edit(s) restored and sent`);
    }
    if (conflicts.length > 0) {
      said.push(
        `${conflicts.length.toLocaleString()} not restored — their segments changed since (marked !)`,
      );
    }
    if (said.length > 0) setNote(`From before the page closed: ${said.join('; ')}.`);
  }, [file.segments, drafts, commit]);

  // Merge and split (§7.4). Both read the segments as stored, so the open
  // editor is closed first — it sends its change as it goes — and the
  // requests wait for every write of these segments already asked for.
  const activeNow = useRef(activeId);
  useEffect(() => {
    activeNow.current = activeId;
  });

  // The open segment's hold (issue #173, §7.15): taken as it opens and renewed while it stays
  // open; refused, the editor closes and says who has it. It is released once every write of
  // the segment has landed, so no one else can open it between this editor's last keystroke
  // and its save, and only if this editor has not opened it again meanwhile, or has gone (a
  // grid left for another file or screen releases what it held). Each grid is its own tab to
  // the server (`holdTab`), so leaving a segment here never frees it under another tab of the
  // same person. A failure that is not a refusal (offline) leaves the editor open: the hold is
  // a warning, the version check still guards the write.
  const [holdTab] = useState(() => crypto.randomUUID());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (activeId === null) return;
    const id = activeId;
    let done = false;
    const claim = () => {
      const { token: bearer, project: name } = session.current;
      api.claimHold(bearer, name, id, holdTab).catch((err: unknown) => {
        const by = holdRefusal(err);
        if (by === undefined || done) return;
        setHeldOthers((was) => new Map(was).set(id, by));
        if (activeNow.current === id) setActiveId(null);
        setNote(holdNote(numberOf(id), by));
      });
    };
    claim();
    const timer = window.setInterval(claim, HOLD_RENEW_MS);
    return () => {
      done = true;
      window.clearInterval(timer);
      void queue.whenIdle([id]).then(() => {
        if (mounted.current && activeNow.current === id) return;
        const { token: bearer, project: name } = session.current;
        api.releaseHold(bearer, name, id, holdTab).catch(() => {
          // Expiry frees it in a minute (HOLD_TTL_MS).
        });
      });
    };
  }, [activeId, queue, holdTab]);
  // Which rows someone else has open, asked every HOLD_POLL_MS while the file is open.
  useEffect(() => {
    const controller = new AbortController();
    const poll = () => {
      const { token: bearer, project: name } = session.current;
      api
        .holds(bearer, name, controller.signal)
        .then((answer) => setHeldOthers(heldByOthers(answer.holds)))
        .catch(() => {
          // A missed poll keeps the last answer; the server still refuses a held write.
        });
    };
    poll();
    const timer = window.setInterval(poll, HOLD_POLL_MS);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, []);
  // A revision mark given or taken back (issue #171, §7.12): after every write of the
  // segment already asked for, over the version the last one returned, so a reviser who
  // confirms and then marks is not refused as stale. Marking moves on at once to the next
  // confirmed segment not yet revised, as confirm-and-advance does; the answer, or a
  // refusal said on the page, follows. The tenant's staff and a reviser on a grant may
  // (`revise`, issue #447): a translator's grant is offered neither the key nor the commands.
  const revisedNow = useRef(revised);
  useEffect(() => {
    revisedNow.current = revised;
  });
  const cursorNow = useRef(cursorId);
  useEffect(() => {
    cursorNow.current = cursorId;
  });
  const setRevised = useCallback(
    async (segmentId: number, mark: boolean) => {
      try {
        await queue.whenIdle([segmentId]);
        // A write that failed leaves the stored text older than the one on screen;
        // marking it would put the reviser's name on text they did not read.
        if (!queue.landed(segmentId)) throw new Error('the text was not saved');
        const { token: bearer, project: name } = session.current;
        const answer = await api.revise(bearer, name, segmentId, {
          revised: mark,
          baseUpdatedAt: queue.version(segmentId),
        });
        setRevisionMarks((all) => {
          const next = new Map(all);
          if (answer.revised) next.set(segmentId, answer.segment.updatedAt);
          else next.delete(segmentId);
          return next;
        });
        if (answer.changed)
          say('status', revisionAnnouncement(numberOf(segmentId), mark));
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          session.current.signOut();
          return;
        }
        const message = `Not ${mark ? 'revised' : 'unmarked'}: ${
          err instanceof Error ? err.message : String(err)
        }`;
        setNote(message);
        say('alert', failedAnnouncement(numberOf(segmentId), message));
      }
    },
    [queue],
  );
  const reviseAndAdvance = useCallback(
    (segmentId: number) => {
      void setRevised(segmentId, true);
      const all = shownNow.current;
      const to = nextUnrevised(
        all,
        new Set(revisedNow.current).add(segmentId),
        all.findIndex((s) => s.id === segmentId),
      );
      const open = activeNow.current !== null;
      if (to === null) {
        if (open) setActiveId(null);
        return;
      }
      if (open) activate(all[to]!.id);
      else {
        setCursorId(all[to]!.id);
        rowFocusOwed.current = true;
      }
      virtualizer.scrollToIndex(to, { align: 'auto' });
    },
    [setRevised, activate, virtualizer],
  );
  const busy = useRef(false);
  const restructure = useCallback(
    async (kind: 'split' | 'merge') => {
      if (busy.current) return;
      const all = segmentsNow.current;
      const caret = sourceCaret();
      const id =
        kind === 'split' ? caret?.segmentId : (activeNow.current ?? caret?.segmentId);
      if (id === undefined) {
        setNote(
          kind === 'split'
            ? 'Click in the source where the segment should break, then split.'
            : 'Open a segment, or click in its source, to merge it with the next.',
        );
        return;
      }
      const at = all.findIndex((s) => s.id === id);
      const segment = all[at];
      const next = kind === 'merge' ? all[at + 1] : undefined;
      if (!segment || segment.locked || statusOf(segment) === 'locked') {
        setNote('A locked segment cannot be merged or split.');
        return;
      }
      if (kind === 'merge') {
        if (!next || next.part !== segment.part || next.paraKey !== segment.paraKey) {
          setNote(
            'This is the last segment of its paragraph: there is nothing to merge it with.',
          );
          return;
        }
        if (next.locked || statusOf(next) === 'locked') {
          setNote('A locked segment cannot be merged or split.');
          return;
        }
      }
      const involved = next ? [id, next.id] : [id];
      const wasActive =
        activeNow.current !== null && involved.includes(activeNow.current);
      busy.current = true;
      setNote(null);
      try {
        if (wasActive) flushSync(() => setActiveId(null));
        await queue.whenIdle(involved);
        const { token: bearer, project: name } = session.current;
        const result =
          kind === 'split'
            ? await api.split(bearer, name, id, {
                offset: caret!.offset,
                baseUpdatedAt: queue.version(id),
              })
            : await api.merge(bearer, name, id, {
                baseUpdatedAt: queue.version(id),
                nextBaseUpdatedAt: queue.version(next!.id),
              });
        applyRestructure(result);
        if (wasActive) activate(result.segments[0]!.id);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          session.current.signOut();
          return;
        }
        const what = err instanceof Error ? err.message : String(err);
        setNote(
          err instanceof ApiError && err.status === 409
            ? `${what}. Reload the file to see the segment as it is now.`
            : what,
        );
      } finally {
        busy.current = false;
      }
    },
    // `applyRestructure` only touches state setters and refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [queue, activate],
  );
  const applyRestructure = (result: Restructured) => {
    const standing = result.segments;
    setSegments((all) =>
      all.flatMap((s) =>
        result.removed.includes(s.id) ? [] : s.id === standing[0]!.id ? standing : [s],
      ),
    );
    for (const s of standing) {
      loadedVersions.current.set(s.id, s.updatedAt);
      inFile.add(s.id);
    }
    for (const id of result.removed) {
      loadedVersions.current.delete(id);
      inFile.delete(id);
    }
    // Their writes all landed first (`whenIdle`); the rows now read otherwise.
    for (const id of [...standing.map((s) => s.id), ...result.removed]) drafts.clear(id);
    queue.forget([...standing.map((s) => s.id), ...result.removed]);
    setIssues((all) =>
      replaceIssues(
        all.filter((i) => !result.removed.includes(i.segmentId)),
        result.rerun,
        result.issues,
        inFile,
      ),
    );
    setQaMode(afterEdit);
    setUnsaved((all) => {
      if (!result.removed.some((id) => all.has(id))) return all;
      const kept = new Map(all);
      for (const id of result.removed) kept.delete(id);
      return kept;
    });
  };

  // The QA panel (backlog #33). A jump scrolls the segment into view and
  // opens it, as a click on its target would; a locked one is only shown.
  // A segment the filter hides is shown by clearing the filter first;
  // the jump then happens once it is on the list (`pendingJump`).
  // Recording and withdrawing a revision error (issue #449): a plain request each, not the
  // save queue's, since an error is evidence beside the segment and never a change of it.
  const errorWrite = useCallback(
    async <T,>(
      write: (bearer: string, name: string) => Promise<T>,
    ): Promise<T | null> => {
      setErrorsBusy(true);
      setErrorsFailure(null);
      try {
        const { token: bearer, project: name } = session.current;
        return await write(bearer, name);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) session.current.signOut();
        else setErrorsFailure(err instanceof Error ? err.message : String(err));
        return null;
      } finally {
        setErrorsBusy(false);
      }
    },
    [],
  );
  const recordError = useCallback(
    async (
      segmentId: number,
      body: { category: ErrorCategory; severity: ErrorSeverity; note: string | null },
    ): Promise<boolean> => {
      const answer = await errorWrite((bearer, name) =>
        api.recordRevisionError(bearer, name, segmentId, body),
      );
      if (!answer) return false;
      setRevisionErrors((all) => [...all, answer.revisionError]);
      return true;
    },
    [errorWrite],
  );
  const withdrawError = useCallback(
    async (error: RevisionErrorView) => {
      const answer = await errorWrite((bearer, name) =>
        api.withdrawRevisionError(bearer, name, error.id),
      );
      if (answer) setRevisionErrors((all) => all.filter((e) => e.id !== error.id));
    },
    [errorWrite],
  );

  const pendingJump = useRef<number | null>(null);
  const jumpTo = useCallback(
    (segmentId: number) => {
      const at = shownNow.current.findIndex((s) => s.id === segmentId);
      const segment = shownNow.current[at];
      if (!segment) {
        if (!segmentsNow.current.some((s) => s.id === segmentId)) return;
        pendingJump.current = segmentId;
        setFilter(NO_FILTER);
        return;
      }
      virtualizer.scrollToIndex(at, { align: 'center' });
      if (statusOf(segment) !== 'locked') activate(segmentId);
    },
    [virtualizer, activate],
  );
  useEffect(() => {
    const id = pendingJump.current;
    if (id === null || !shown.some((s) => s.id === id)) return;
    pendingJump.current = null;
    jumpTo(id);
  }, [shown, jumpTo]);
  // The command palette (backlog #115): its key opens it, and again closes it.
  const [paletteOpen, setPaletteOpen] = useState(false);
  // Adding a term (backlog #129): Ctrl+Shift+D reads the selection as the box opens, since
  // the DOM keeps one selection and a box that took focus first would lose it. The palette
  // opens the box empty.
  const [addingTerm, setAddingTerm] = useState<{
    draft: TermDraft;
    note: string | null;
  } | null>(null);
  const openAddTerm = useCallback((withSelection: boolean) => {
    const picked = withSelection ? termSelection() : null;
    const next = draftFromSelection(picked?.side ?? null, picked?.text ?? '');
    // A box already open keeps what is typed in it.
    setAddingTerm((open) => open ?? next);
  }, []);
  // Concordance (issue #170): Ctrl+Shift+L reads the selection as the box opens, for the same
  // reason as the add-term key; the palette opens it empty. The owner's memories, so never in
  // a grantee's view (`foreign`): the route is `manage`.
  const [concordance, setConcordance] = useState<ConcordanceStart | null>(null);
  const openConcordance = useCallback((withSelection: boolean) => {
    const start = startFromSelection(withSelection ? termSelection() : null);
    // A box already open keeps what is typed in it.
    setConcordance((open) => open ?? start);
  }, []);
  // Find and replace (issue #170, §7.8): Ctrl+Shift+H, the owner's alone like the concordance
  // box, since it rewrites across the project.
  const [replacing, setReplacing] = useState(false);
  // The editor's keys (issue #193): one listener resolves a key press to an action under the
  // person's bindings (the defaults unless they changed one). Four of them are the owner's
  // alone (`foreign`). Tags, copy source, the draft and confirm are the target editor's own
  // (`TargetEditor.tsx`), which reads the same bindings, so they fall through here.
  const [bindings] = useState(loadShortcuts);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = resolveKey(e, bindings);
      if (action === null) return;
      switch (action) {
        case 'merge':
        case 'split':
          e.preventDefault();
          void restructure(action);
          return;
        case 'filter':
          e.preventDefault();
          filterRef.current?.focus();
          filterRef.current?.select();
          return;
        case 'palette':
          e.preventDefault();
          setPaletteOpen((open) => !open);
          return;
        case 'addTerm':
          if (foreign) return;
          e.preventDefault();
          openAddTerm(true);
          return;
        case 'concordance':
          if (foreign) return;
          e.preventDefault();
          openConcordance(true);
          return;
        case 'findReplace':
          if (foreign) return;
          e.preventDefault();
          setReplacing(true);
          return;
        case 'revise': {
          // The open editor marks its own segment (it sends its text first); here, the row
          // under the cursor.
          if (!canRevise || activeNow.current !== null || cursorNow.current === null)
            return;
          e.preventDefault();
          reviseAndAdvance(cursorNow.current);
          return;
        }
        default:
          return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    bindings,
    restructure,
    foreign,
    canRevise,
    openAddTerm,
    openConcordance,
    reviseAndAdvance,
  ]);
  const commands = useMemo<PaletteCommand[]>(() => {
    const from = () => segmentsNow.current.findIndex((s) => s.id === activeNow.current);
    const goTo = (index: number | null, none: string) => {
      const target = index === null ? undefined : segmentsNow.current[index];
      if (target) jumpTo(target.id);
      else setNote(none);
    };
    const toggle = (
      on: boolean,
      set: (value: boolean) => void,
      save: (value: boolean) => void,
    ) => {
      set(!on);
      save(!on);
    };
    const list: PaletteCommand[] = [
      {
        id: 'next-unconfirmed',
        title: 'Go to next unconfirmed segment',
        keywords: 'todo open next',
        run: () =>
          goTo(
            nextUnconfirmed(segmentsNow.current, from()),
            'No unconfirmed segment below.',
          ),
      },
      {
        id: 'next-qa',
        title: 'Go to next segment with a QA finding',
        keywords: 'issue problem warning error',
        run: () =>
          goTo(nextMarked(segmentsNow.current, marks, from()), 'No QA finding below.'),
      },
      {
        id: 'merge',
        title: 'Merge with next segment',
        hint: formatCombo(bindings.merge),
        run: () => void restructure('merge'),
      },
      {
        id: 'split',
        title: 'Split at source caret',
        hint: formatCombo(bindings.split),
        run: () => void restructure('split'),
      },
      {
        id: 'toggle-full-tags',
        title: 'Toggle full tags',
        keywords: 'show formatting',
        run: () => toggle(fullTags, setFullTags, saveFullTags),
      },
      {
        id: 'toggle-qa',
        title: 'Toggle QA panel',
        keywords: 'quality',
        run: () => toggle(qaOpen, setQaOpen, saveQaPanel),
      },
      {
        id: 'toggle-errors',
        title: 'Toggle revision errors',
        keywords: 'revision error category severity score',
        run: () => setErrorsOpen((open) => !open),
      },
      {
        id: 'toggle-reading',
        title: 'Toggle reading view',
        keywords: 'preview document context',
        run: () => setReadingOpen((open) => !open),
      },
      ...(canRevise
        ? [
            {
              id: 'revise',
              title: 'Mark the segment revised',
              keywords: 'revise revision second reading check',
              hint: formatCombo(bindings.revise),
              run: () => {
                const id = activeNow.current ?? cursorNow.current;
                if (id === null) setNote('Open a segment, or move to one, to revise it.');
                else reviseAndAdvance(id);
              },
            },
            {
              id: 'unrevise',
              title: 'Take back the revision mark',
              keywords: 'unmark revise revision',
              run: () => {
                const id = activeNow.current ?? cursorNow.current;
                if (id === null) setNote('Open a segment, or move to one, to unmark it.');
                else void setRevised(id, false);
              },
            },
            {
              id: 'next-unrevised',
              title: 'Go to next confirmed segment not revised',
              keywords: 'revise revision todo next',
              run: () =>
                goTo(
                  nextUnrevised(segmentsNow.current, revisedNow.current, from()),
                  'No confirmed segment left to revise below.',
                ),
            },
          ]
        : []),
      ...(foreign
        ? []
        : [
            {
              id: 'add-term',
              title: 'Add a term to the glossary',
              keywords: 'terminology define rendering',
              hint: formatCombo(bindings.addTerm),
              run: () => openAddTerm(false),
            },
            {
              id: 'concordance',
              title: 'Search the memories (concordance)',
              keywords: 'find lookup translation memory tm phrase',
              hint: formatCombo(bindings.concordance),
              run: () => openConcordance(false),
            },
            {
              id: 'find-replace',
              title: 'Find and replace across the project',
              keywords: 'search regex regular expression change terminology',
              hint: formatCombo(bindings.findReplace),
              run: () => setReplacing(true),
            },
            {
              id: 'toggle-glossary',
              title: 'Toggle glossary panel',
              keywords: 'terms terminology',
              run: () => toggle(glossaryOpen, setGlossaryOpen, saveGlossaryPanel),
            },
          ]),
      {
        id: 'toggle-resources',
        title: 'Toggle resources panel',
        keywords: 'memories glossaries attached',
        run: () => toggle(resourcesOpen, setResourcesOpen, saveResourcesPanel),
      },
      {
        id: 'focus-filter',
        title: 'Focus the filter',
        keywords: 'search find',
        hint: formatCombo(bindings.filter),
        run: () => {
          filterRef.current?.focus();
          filterRef.current?.select();
        },
      },
      ...(Object.keys(STATUS_BADGE) as SegmentStatus[]).map((status) => ({
        id: `only-${status}`,
        title: `Show only ${STATUS_BADGE[status].title.toLocaleLowerCase()} segments`,
        keywords: 'filter status',
        run: () => setFilter((f) => ({ ...f, statuses: new Set([status]) })),
      })),
      {
        id: 'clear-filter',
        title: 'Clear the filter',
        keywords: 'show all reset',
        run: () => setFilter(NO_FILTER),
      },
    ];
    return list;
  }, [
    bindings,
    jumpTo,
    marks,
    restructure,
    openAddTerm,
    openConcordance,
    foreign,
    canRevise,
    fullTags,
    qaOpen,
    glossaryOpen,
    resourcesOpen,
    reviseAndAdvance,
    setRevised,
  ]);
  // A dismissal waits for the segment's writes already asked for: their
  // answers carry its findings as QA left them, and one landing after the
  // dismissal's would put back the finding as it was before.
  const setDismissed = useCallback(
    async (issue: QaIssue, dismissed: boolean) => {
      const key = `${issue.segmentId}:${issue.rule}`;
      setDismissing((all) => new Set(all).add(key));
      try {
        await queue.whenIdle([issue.segmentId]);
        const { token: bearer, project: name } = session.current;
        const answer = await api.setQaDismissed(
          bearer,
          name,
          issue.segmentId,
          issue.rule,
          dismissed,
        );
        setIssues((all) => withIssue(all, answer.issue));
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          session.current.signOut();
          return;
        }
        setNote(err instanceof Error ? err.message : String(err));
      } finally {
        setDismissing((all) => {
          const next = new Set(all);
          next.delete(key);
          return next;
        });
      }
    },
    [queue],
  );

  const flagged = useMemo(() => {
    let n = 0;
    for (const mark of marks.values()) if (mark.severity === 'error') n++;
    return n;
  }, [marks]);

  return (
    <section className={fullTags ? 'grid full-tags' : 'grid'}>
      <div className="grid-main">
        <div className="grid-meta">
          {/* The screen's title (audit O3): the file is what the screen is about. */}
          <h1>{file.file.relPath}</h1>
          <span className="muted progress">
            <span title="Confirmed segments, of those to translate (locked ones are not)">
              {done.segments.confirmed.toLocaleString()} /{' '}
              {done.segments.total.toLocaleString()} segments
            </span>
            {done.segments.revised > 0 && (
              <span title="Confirmed segments a second person has revised (issue #171)">
                {' · '}
                {done.segments.revised.toLocaleString()} revised
              </span>
            )}
            {' · '}
            {done.words ? (
              <span title="Confirmed words, of the file's words (each text box once)">
                {done.words.confirmed.toLocaleString()} /{' '}
                {done.words.total.toLocaleString()} words
              </span>
            ) : (
              <span
                title={`${detail.project.srcLang} does not space its words: no word count`}
              >
                no word count
              </span>
            )}
            {projectTenant !== null && (
              <JobPayable tenantId={projectTenant} project={projectName} />
            )}
            {flagged > 0 && ` · ${flagged.toLocaleString()} with QA errors`}
            {unsaved.size > 0 && (
              <span className="error"> · {unsaved.size.toLocaleString()} not saved</span>
            )}
          </span>
          <label className="toggle">
            <input
              type="checkbox"
              checked={fullTags}
              onChange={(e) => {
                setFullTags(e.target.checked);
                saveFullTags(e.target.checked);
              }}
            />{' '}
            Show full tags
          </label>
          <label className="toggle">
            <input
              type="checkbox"
              checked={qaOpen}
              onChange={(e) => {
                setQaOpen(e.target.checked);
                saveQaPanel(e.target.checked);
              }}
            />{' '}
            QA panel
          </label>
          <label className="toggle">
            <input
              type="checkbox"
              checked={errorsOpen}
              onChange={(e) => setErrorsOpen(e.target.checked)}
            />{' '}
            Revision errors
          </label>
          <label className="toggle">
            <input
              type="checkbox"
              checked={readingOpen}
              onChange={(e) => setReadingOpen(e.target.checked)}
            />{' '}
            Reading view
          </label>
          {!foreign && (
            <label className="toggle">
              <input
                type="checkbox"
                checked={glossaryOpen}
                onChange={(e) => {
                  setGlossaryOpen(e.target.checked);
                  saveGlossaryPanel(e.target.checked);
                }}
              />{' '}
              Glossary
            </label>
          )}
          <label className="toggle">
            <input
              type="checkbox"
              checked={resourcesOpen}
              onChange={(e) => {
                setResourcesOpen(e.target.checked);
                saveResourcesPanel(e.target.checked);
              }}
            />{' '}
            Resources
          </label>
          <span className="restructure">
            <button
              type="button"
              className="link"
              // Keep the caret where it is: a split reads it.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void restructure('merge')}
              title={`Merge the open segment with the next one of its paragraph (${formatCombo(bindings.merge)})`}
            >
              Merge with next
            </button>
            <button
              type="button"
              className="link"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void restructure('split')}
              title={`Split at the caret you put in a source (${formatCombo(bindings.split)})`}
            >
              Split at source caret
            </button>
          </span>
          {note && (
            <span className="error" role="status">
              {note}
            </span>
          )}
        </div>
        <FilterBar
          ref={filterRef}
          filter={filter}
          segments={segments}
          shown={shown.length}
          keyHint={formatCombo(bindings.filter)}
          onChange={setFilter}
        />
        {/* One table for a screen reader: the header row and the scrolling rows (audit N1). */}
        <div
          className="grid-table"
          role="table"
          aria-label="Segments"
          // The header is row 1, so a segment's row is its position plus one.
          aria-rowcount={segments.length + 1}
        >
          <div className="row head" role="row" aria-rowindex={1}>
            <div className="gutter" role="columnheader">
              #
            </div>
            <div className="cell" role="columnheader">
              Source <span className="muted">{detail.project.srcLang}</span>
            </div>
            <div className="cell" role="columnheader">
              Target <span className="muted">{detail.project.tgtLang}</span>
            </div>
          </div>
          <div
            className="grid-scroll"
            ref={scrollRef}
            role="rowgroup"
            // A tab stop of its own (a scrolling element is one in some browsers only), from
            // which Enter opens a segment (audit K1).
            tabIndex={0}
            aria-label="Segment rows. Arrow keys move between segments; Enter opens one."
            onKeyDown={openFromGrid}
          >
            <div className="grid-body" style={{ height: virtualizer.getTotalSize() }}>
              {virtualizer.getVirtualItems().map((item) => {
                const segment = shown[item.index]!;
                return (
                  <div
                    key={item.key}
                    className={item.index % 2 === 1 ? 'row-slot odd' : 'row-slot'}
                    data-index={item.index}
                    ref={virtualizer.measureElement}
                    style={{ transform: `translateY(${item.start}px)` }}
                  >
                    <SegmentRow
                      segment={segment}
                      project={project}
                      position={positions.get(segment.id)! + 1}
                      mark={marks.get(segment.id)}
                      revised={revised.has(segment.id)}
                      heldBy={
                        heldOthers.has(segment.id)
                          ? heldOthers.get(segment.id)!
                          : undefined
                      }
                      active={segment.id === activeId}
                      cursor={activeId === null && segment.id === cursorId}
                      clickAt={segment.id === activeId ? clickAt : undefined}
                      unsaved={unsaved.get(segment.id)}
                      srcLang={detail.project.srcLang}
                      tgtLang={detail.project.tgtLang}
                      onActivate={activate}
                      onCommit={commit}
                      onDraft={keepDraft}
                      onLeave={leave}
                      suggestion={
                        segment.id === activeId ? suggestions.get(segment.id) : undefined
                      }
                      accepted={accepted?.id === segment.id ? accepted : undefined}
                      onAccept={acceptSuggestion}
                      onConfirm={confirmAndAdvance}
                      onRevise={canRevise ? reviseAndAdvance : undefined}
                      registerPageHide={pageHide.register}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        </div>
        {readingOpen && (
          <ReadingView
            segments={segments}
            srcLang={detail.project.srcLang}
            tgtLang={detail.project.tgtLang}
            onJump={jumpTo}
          />
        )}
        {errorsOpen && (
          <RevisionErrorsPanel
            errors={revisionErrors}
            positions={positions}
            target={errorTarget}
            canRevise={canRevise}
            busy={errorsBusy}
            failure={errorsFailure}
            onJump={jumpTo}
            onRecord={recordError}
            onWithdraw={(e) => void withdrawError(e)}
          />
        )}
        {qaOpen && (
          <QaPanel
            issues={issues}
            positions={positions}
            pending={dismissing}
            onJump={jumpTo}
            onDismiss={(issue, dismissed) => void setDismissed(issue, dismissed)}
            header={
              <QaModeBar
                project={project}
                mode={qaMode}
                canChoose={!foreign}
                onMode={setQaMode}
                onSwept={() =>
                  void api
                    .qaIssues(token, project, file.file.id)
                    .then((fresh) => setIssues(fresh.issues))
                }
              />
            }
          />
        )}
      </div>
      {/* Read, never drawn (audit N3). Both regions are in the page from the start and only
          their text changes, which is what a screen reader listens for. */}
      <div className="visually-hidden" role="status">
        {said.status && <span key={said.status.n}>{said.status.text}</span>}
      </div>
      <div className="visually-hidden" role="alert">
        {said.alert && <span key={said.alert.n}>{said.alert.text}</span>}
      </div>
      {paletteOpen && (
        <CommandPalette commands={commands} onClose={() => setPaletteOpen(false)} />
      )}
      {addingTerm && !foreign && (
        <AddTermDialog
          project={project}
          srcLang={detail.project.srcLang}
          tgtLang={detail.project.tgtLang}
          initial={addingTerm.draft}
          note={addingTerm.note}
          onClose={() => setAddingTerm(null)}
        />
      )}
      {replacing && !foreign && (
        <FindReplaceDialog
          project={project}
          tgtLang={detail.project.tgtLang}
          onClose={(changed) => {
            setReplacing(false);
            if (changed) onReplaced();
          }}
        />
      )}
      {concordance && !foreign && (
        <ConcordanceDialog
          project={project}
          srcLang={detail.project.srcLang}
          tgtLang={detail.project.tgtLang}
          initial={concordance}
          onClose={() => setConcordance(null)}
        />
      )}
      {resourcesOpen && <ResourcesPanel project={project} />}
      {glossaryOpen && !foreign && (
        <GlossaryPanel
          project={project}
          fileId={file.file.id}
          segments={segments}
          positions={positions}
          onJump={jumpTo}
        />
      )}
    </section>
  );
}

/** Memoised: scrolling re-renders the slots, not every row's chips. */
const SegmentRow = memo(function SegmentRow({
  segment,
  project,
  position,
  mark,
  revised,
  heldBy,
  active,
  cursor,
  clickAt,
  unsaved,
  srcLang,
  tgtLang,
  onActivate,
  onCommit,
  onDraft,
  onLeave,
  suggestion,
  accepted,
  onAccept,
  onConfirm,
  onRevise,
  registerPageHide,
}: {
  segment: Segment;
  project: string;
  position: number;
  mark: QaMark | undefined;
  /** A second person's mark holds on this segment (issue #171, §7.12). */
  revised: boolean;
  /**
   * Someone else has this segment open (issue #173): who, for staff, else null; undefined
   * when no one else has.
   */
  heldBy: string | null | undefined;
  active: boolean;
  /** The row cursor is on this row (no segment is open). */
  cursor: boolean;
  clickAt: { x: number; y: number } | undefined;
  /** Why the last write of this target failed, if it did. */
  unsaved: SaveFailure | undefined;
  srcLang: string;
  tgtLang: string;
  onActivate: (segmentId: number, at: { x: number; y: number }) => void;
  onCommit: (segmentId: number, tokens: Token[], options: CommitOptions) => void;
  onDraft: (segmentId: number, tokens: Token[]) => void;
  onLeave: () => void;
  /** The open row's draft, if the page has one. */
  suggestion: readonly Token[] | undefined;
  accepted: { readonly tokens: readonly Token[] } | undefined;
  onAccept: (segmentId: number) => void;
  onConfirm: (segmentId: number) => void;
  /** Marks the segment revised and moves on; absent where the session may not revise. */
  onRevise: ((segmentId: number) => void) | undefined;
  registerPageHide: (leaveNow: () => void) => () => void;
}) {
  const groups = useMemo(
    () => pairGroups(segment.sourceTokens, segment.formatTable),
    [segment.sourceTokens, segment.formatTable],
  );
  const status = statusOf(segment);
  const badge = revised ? REVISED_BADGE : STATUS_BADGE[status];
  const origin = originBadge(segment.origin);
  const editable = status !== 'locked';
  const classes = ['row', `status-${status}`];
  if (active) classes.push('active');
  if (cursor) classes.push('cursor');
  if (revised) classes.push('revised');
  if (heldBy !== undefined) classes.push('held');
  if (unsaved !== undefined) classes.push('unsaved');
  return (
    <div
      className={classes.join(' ')}
      role="row"
      id={`segment-row-${segment.id}`}
      // Focusable by the row cursor, never a tab stop: the rows as a whole are the tab stop.
      tabIndex={-1}
      aria-rowindex={position + 1}
    >
      <div className="gutter" role="cell">
        <span className="ord">{position}</span>
        <span
          className="status"
          // The badge is a glyph or a letter: its meaning is its name (audit N2).
          role="img"
          aria-label={
            unsaved === undefined ? badge.title : `Not saved: ${unsaved.message}`
          }
          title={unsaved === undefined ? badge.title : unsaved.message}
        >
          {unsaved === undefined ? badge.text : '!'}
        </span>
        <span
          className="origin"
          // A short text ("TM", "87%") whose meaning is its name, as for the status (audit N4).
          role={origin ? 'img' : undefined}
          aria-label={origin?.title}
          title={origin?.title}
        >
          {origin?.text}
        </span>
        <span
          className={mark ? `qa qa-${mark.severity}` : 'qa'}
          title={mark?.messages.join('\n')}
          role={mark ? 'img' : undefined}
          aria-label={mark ? `${mark.count} QA ${mark.severity}` : undefined}
        >
          {mark ? mark.count : ''}
        </span>
      </div>
      <div
        className="cell source"
        role="cell"
        lang={srcLang}
        data-segment-id={segment.id}
      >
        <TokenText
          tokens={segment.sourceTokens}
          formats={segment.formatTable}
          groups={groups}
        />
      </div>
      <div
        className={editable ? 'cell target editable' : 'cell target'}
        role="cell"
        lang={tgtLang}
        title={unsaved?.message}
        onClick={
          editable && !active
            ? (e) => onActivate(segment.id, { x: e.clientX, y: e.clientY })
            : undefined
        }
      >
        {active ? (
          <TargetEditor
            segment={segment}
            project={project}
            tgtLang={tgtLang}
            clickAt={clickAt}
            failed={unsaved}
            onCommit={onCommit}
            onDraft={onDraft}
            onLeave={onLeave}
            suggestion={suggestion}
            accepted={accepted}
            onAccept={onAccept}
            onConfirm={onConfirm}
            onRevise={onRevise}
            registerPageHide={registerPageHide}
          />
        ) : (
          <>
            {heldBy !== undefined && (
              <span className="held-note">{heldLabel(heldBy)}</span>
            )}
            {segment.targetTokens && (
              <TokenText
                tokens={segment.targetTokens}
                formats={segment.formatTable}
                groups={groups}
              />
            )}
          </>
        )}
      </div>
      {(segment.unitName || segment.unitNotes) && (
        <UnitContext name={segment.unitName} notes={segment.unitNotes} lang={srcLang} />
      )}
    </div>
  );
});

/**
 * What the file said about a unit: its key and its notes, read-only, under the
 * source and the target (a keyed string's meaning is in where it is shown). Plain
 * text nodes only: the text is the document's, never markup, and a cell of its
 * own so the source cell's children stay the source's pieces (`sourceCaret`).
 */
function UnitContext({
  name,
  notes,
  lang,
}: {
  name: string | null | undefined;
  notes: string | null | undefined;
  lang: string;
}) {
  return (
    <div className="unit-context" role="note" lang={lang}>
      {name ? <code className="unit-name">{name}</code> : null}
      {notes ? <span className="unit-notes">{notes}</span> : null}
    </div>
  );
}

/**
 * The caret the translator put in a source cell: which segment, and the
 * plain-text offset into its source (`splitOffset` — a chip counts no
 * characters). Null when the selection is not in a source. The cell's
 * children are its pieces (`TokenText`), a `<span>` of text or a chip each.
 */
function sourceCaret(): { segmentId: number; offset: number } | null {
  const selection = window.getSelection();
  const anchor = selection?.anchorNode;
  if (!selection || !anchor) return null;
  const cell = (
    anchor instanceof Element ? anchor : anchor.parentElement
  )?.closest<HTMLElement>('.cell.source[data-segment-id]');
  if (!cell) return null;
  const segmentId = Number(cell.dataset.segmentId);
  const pieces = [...cell.children];
  const children: SourceChild[] = pieces.map((el) =>
    el.classList.contains('chip')
      ? { kind: 'chip' }
      : { kind: 'text', length: el.textContent?.length ?? 0 },
  );
  let index: number;
  let within = 0;
  if (anchor === cell) {
    // The caret is between the cell's children: `anchorOffset` of them precede it.
    index = selection.anchorOffset;
  } else {
    let node: Node = anchor;
    while (node.parentNode !== cell) node = node.parentNode!;
    index = pieces.indexOf(node as Element);
    // In a text node the offset counts characters; on the span itself, its
    // child nodes — 0 is its start, anything more its end.
    within =
      anchor.nodeType === Node.TEXT_NODE
        ? selection.anchorOffset
        : selection.anchorOffset > 0
          ? (node.textContent?.length ?? 0)
          : 0;
  }
  return { segmentId, offset: splitOffset(children, index, within) };
}

/**
 * The text the translator has selected inside one cell of a segment, and which
 * side it is on: null when nothing is selected, or the selection runs across
 * cells (a term is on one side of one segment). The target side is the
 * ProseMirror editor, whose selection is a DOM selection like any other.
 */
function termSelection(): { side: TermSide; text: string } | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return null;
  const cellOf = (node: Node | null): HTMLElement | null =>
    (node instanceof Element
      ? node
      : (node?.parentElement ?? null)
    )?.closest<HTMLElement>('.cell.source, .cell.target') ?? null;
  const cell = cellOf(selection.anchorNode);
  if (!cell || cell !== cellOf(selection.focusNode)) return null;
  return {
    side: cell.classList.contains('source') ? 'source' : 'target',
    text: selection.toString(),
  };
}

function TokenText({
  tokens,
  formats,
  groups,
}: {
  tokens: readonly Token[];
  formats: readonly FormatEntry[];
  groups: ReadonlyMap<number, readonly number[]>;
}) {
  return (
    <>
      {toPieces(tokens, formats, groups).map((piece, i) =>
        piece.kind === 'text' ? (
          <span key={i}>{piece.text}</span>
        ) : (
          <span key={i} className={`chip chip-${piece.role}`} title={piece.title}>
            <span className="chip-short">{piece.label}</span>
            <span className="chip-full">{piece.full}</span>
          </span>
        ),
      )}
    </>
  );
}
