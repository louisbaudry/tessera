/**
 * An order's uploads counted by match band against the client's own memory (issue #159,
 * `planning/portal-v0-spec.md` §4c). Advice for the admin, like the word count (§4) and an update
 * order's changed words (§4a): nothing here prices, and the admin confirms the words per band.
 *
 * The memory is the `.ctm` linked to the client (§9), opened read-only (`openReadOnly`), because the
 * CAT server may have it open. Each DOCX upload is segmented with `core`'s rules, the path the update
 * order's comparison takes, and each countable sentence's words go to a band: `exact` when the memory
 * holds the sentence by hash, else the band of the best FS-2 score from the floor up, else
 * `no_match`. No semantic match is consulted (`semantic-matching-spec.md` §4).
 */

import {
  assembleFile,
  countDocxWords,
  FUZZY_FLOOR,
  fuzzyOrigin,
  hasSpacedWords,
  operandOfSource,
  rulesFor,
  segmentWords,
  type AssembledSegment,
} from '@cat-tool/core';
import {
  PRICE_BANDS,
  type BandWordCounts,
  type BandWords,
  type PriceBand,
} from '@cat-tool/portal-core';
import { tierForOrigin } from '@cat-tool/vendor-core';
import type Database from 'better-sqlite3';

import { openReadOnly, ReadOnlyOpenError } from '../read-only.js';
import { retrieveFuzzy } from '../tm/fuzzy.js';
import { retrievePair } from '../tm/retrieve.js';
import { TM_APPLICATION_ID, TM_MIGRATIONS } from '../tm/schema.js';
import { ClientResourceError } from './client-resources.js';

/** One upload to count: its bytes, and for an update order the earlier version it replaces. */
export interface BandUpload {
  readonly fileId: number;
  /** The client's name for the file, used only to tell a DOCX from anything else. */
  readonly filename: string;
  readonly bytes: Uint8Array;
  /**
   * The earlier order's version of this file (§4a): its sentences are left out, so the bands split
   * the changed words the update is quoted on. Absent when there is no earlier version; `null` when
   * there is one that cannot be read, which leaves the file not counted rather than all new, as the
   * changed-word count does.
   */
  readonly baseBytes?: Uint8Array | null;
}

/** One file's words per band for each target language, or `null` when it could not be counted. */
export type FileBands = Readonly<Record<string, BandWords>> | null;

const isCountable = (s: AssembledSegment): boolean => !s.locked && !s.fallbackCopy;

/** The sentences of a DOCX, or `null` for a file that is not one or will not segment. */
function sentences(
  filename: string,
  bytes: Uint8Array,
  srcLang: string,
): readonly AssembledSegment[] | null {
  if (!/\.docx$/i.test(filename) || !hasSpacedWords(srcLang)) return null;
  // The word counter first, as `countChangedDocxWords` does: it declines a package that would
  // inflate past its cap without inflating it, and `assembleFile` reads a package whole.
  if (countDocxWords(bytes, srcLang) === null) return null;
  try {
    return assembleFile(bytes, rulesFor(srcLang)).segments.filter(isCountable);
  } catch {
    // `rulesFor` throws for a language with no rules; a DOCX that will not parse throws from the
    // importer: either way there is no count, as with the word count itself.
    return null;
  }
}

/** The vendor tier of a fuzzy score, read as a band; `ice` cannot come from a score. */
function bandOfScore(score: number): PriceBand {
  const tier = tierForOrigin(fuzzyOrigin(score));
  return tier === 'ice' ? 'exact' : tier;
}

/**
 * Counts each upload's words by band against an open memory, for each target language.
 *
 * @param memory - The client's `.ctm`, open (read-only in practice).
 * @param srcLang - The order's source language.
 * @param tgtLangs - The order's target languages: a match is for one pair.
 * @param uploads - The order's files.
 * @returns One entry per upload, in order: its bands per target, or `null` when not counted.
 */
export function countBands(
  memory: Database.Database,
  srcLang: string,
  tgtLangs: readonly string[],
  uploads: readonly BandUpload[],
): FileBands[] {
  // A sentence repeated across the upload or the files is looked up once per target.
  const cache = new Map<string, PriceBand>();
  const bandOf = (segment: AssembledSegment, tgtLang: string): PriceBand => {
    const key = `${tgtLang}\u0000${segment.sourceHash}`;
    const known = cache.get(key);
    if (known) return known;
    let band: PriceBand = 'no_match';
    if (
      retrievePair(memory, { srcLang, srcHash: segment.sourceHash, tgtLang }).length > 0
    ) {
      band = 'exact';
    } else {
      const source = operandOfSource(segment.sourceTokens, segment.formatTable);
      const [top] = retrieveFuzzy(memory, {
        srcLang,
        tgtLang,
        source,
        minScore: FUZZY_FLOOR,
        limit: 1,
      });
      if (top) band = bandOfScore(top.score);
    }
    cache.set(key, band);
    return band;
  };

  return uploads.map((upload) => {
    const segments = sentences(upload.filename, upload.bytes, srcLang);
    if (segments === null) return null;
    let known = new Set<string>();
    if (upload.baseBytes === null) return null;
    if (upload.baseBytes !== undefined) {
      const base = sentences(upload.filename, upload.baseBytes, srcLang);
      // An earlier version that cannot be read leaves no figure, as the changed-word count does.
      if (base === null) return null;
      known = new Set(base.map((s) => s.sourceHash));
    }
    const byTarget: Record<string, BandWords> = {};
    for (const tgtLang of tgtLangs) {
      const words: Partial<Record<PriceBand, number>> = {};
      for (const segment of segments) {
        if (known.has(segment.sourceHash)) continue;
        const n = segmentWords(segment);
        if (n === 0) continue;
        const band = bandOf(segment, tgtLang);
        words[band] = (words[band] ?? 0) + n;
      }
      byTarget[tgtLang] = words;
    }
    return byTarget;
  });
}

/**
 * Counts an order's uploads against the client's memory file and stores the counts as the order's
 * analysis, replacing any earlier one whole, in one transaction.
 *
 * @param db - The portal database.
 * @param orderId - The order the uploads are files of.
 * @param memoryPath - The client's linked `.ctm` (`getClientResource`), never a path from a request.
 * @throws ClientResourceError (`unreadable`) when the memory cannot be opened.
 */
export function analyseOrderAgainstMemory(
  db: Database.Database,
  orderId: number,
  memoryPath: string,
  order: { readonly srcLang: string; readonly tgtLangs: readonly string[] },
  uploads: readonly BandUpload[],
  now: Date = new Date(),
): OrderMemoryAnalysis {
  let memory: Database.Database;
  try {
    memory = openReadOnly(memoryPath, {
      applicationId: TM_APPLICATION_ID,
      migrations: TM_MIGRATIONS,
      what: 'memory',
    });
  } catch (err) {
    if (err instanceof ReadOnlyOpenError) {
      throw new ClientResourceError(err.message, 'unreadable');
    }
    throw err;
  }
  let counts: FileBands[];
  try {
    counts = countBands(memory, order.srcLang, order.tgtLangs, uploads);
  } finally {
    memory.close();
  }
  db.transaction(() => {
    db.prepare(
      `DELETE FROM source_file_band
        WHERE source_file_id IN (SELECT id FROM source_file WHERE order_id = ?)`,
    ).run(orderId);
    const insert = db.prepare(
      `INSERT INTO source_file_band (source_file_id, tgt_lang, band, words)
       VALUES (?, ?, ?, ?)`,
    );
    uploads.forEach((upload, i) => {
      const bands = counts[i];
      if (!bands) return;
      for (const [tgtLang, words] of Object.entries(bands)) {
        for (const band of PRICE_BANDS) {
          // A counted target with no words at all still needs a row, or it reads as not counted.
          const n = words[band] ?? 0;
          if (n > 0 || band === 'no_match') insert.run(upload.fileId, tgtLang, band, n);
        }
      }
    });
    db.prepare(
      `INSERT INTO order_memory_analysis (order_id, analysed_at) VALUES (?, ?)
       ON CONFLICT (order_id) DO UPDATE SET analysed_at = excluded.analysed_at`,
    ).run(orderId, now.toISOString());
  })();
  return getOrderMemoryAnalysis(db, orderId)!;
}

/** An order's stored analysis against the client's memory (§4c). */
export interface OrderMemoryAnalysis {
  readonly analysedAt: string;
  /** Every source file of the order, in upload order, with its bands or `null` if not counted. */
  readonly files: ReadonlyArray<{ readonly fileId: number; readonly bands: FileBands }>;
  /**
   * The order's words per band for each target, summed over the counted files: what the pricing
   * form pre-fills. `null` when any file was not counted, since the bands would then miss words.
   */
  readonly suggested: BandWordCounts | null;
}

/**
 * The order's analysis, or `null` when none has been run.
 *
 * @param db - The portal database.
 * @param orderId - The order.
 */
export function getOrderMemoryAnalysis(
  db: Database.Database,
  orderId: number,
): OrderMemoryAnalysis | null {
  const run = db
    .prepare('SELECT analysed_at FROM order_memory_analysis WHERE order_id = ?')
    .get(orderId) as { analysed_at: string } | undefined;
  if (!run) return null;
  const fileIds = (
    db
      .prepare('SELECT id FROM source_file WHERE order_id = ? ORDER BY id')
      .all(orderId) as Array<{
      id: number;
    }>
  ).map((r) => r.id);
  const rows = db
    .prepare(
      `SELECT b.source_file_id AS file_id, b.tgt_lang, b.band, b.words
         FROM source_file_band b JOIN source_file f ON f.id = b.source_file_id
        WHERE f.order_id = ?`,
    )
    .all(orderId) as Array<{
    file_id: number;
    tgt_lang: string;
    band: PriceBand;
    words: number;
  }>;
  const byFile = new Map<number, Record<string, Partial<Record<PriceBand, number>>>>();
  for (const row of rows) {
    const file = byFile.get(row.file_id) ?? {};
    const words = (file[row.tgt_lang] ??= {});
    if (row.words > 0) words[row.band] = row.words;
    byFile.set(row.file_id, file);
  }
  const files = fileIds.map((fileId) => ({ fileId, bands: byFile.get(fileId) ?? null }));
  let suggested: BandWordCounts | null = null;
  if (files.length > 0 && files.every((f) => f.bands !== null)) {
    const byTarget: Record<string, Partial<Record<PriceBand, number>>> = {};
    for (const { bands } of files) {
      for (const [tgtLang, words] of Object.entries(bands!)) {
        const sum = (byTarget[tgtLang] ??= {});
        for (const [band, n] of Object.entries(words) as Array<[PriceBand, number]>) {
          sum[band] = (sum[band] ?? 0) + n;
        }
      }
    }
    suggested = { byTarget };
  }
  return { analysedAt: run.analysed_at, files, suggested };
}
