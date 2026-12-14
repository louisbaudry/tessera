/**
 * What the margin report says about a project (issue #154, `vendor-spec.md`'s #154 note), and how
 * the screen reads the price and client number an admin types. Pure, so it is proved in node.
 *
 * The margin itself is the server's (`projectMargin`, `vendor-core/src/margin.ts`): this module words
 * it and never subtracts. Nothing is converted, so a pay in another currency is said in words, never
 * as an amount.
 */
import { isCurrencyCode } from '@cat-tool/core/model';
import {
  parseMicros,
  type MarginGap,
  type MarginPrice,
  type MarginTotal,
  type PayInCurrency,
} from '@cat-tool/vendor-core';

import { formatMicros } from './jobs.js';

/** One project of `GET /api/margins`. */
export interface MarginProject {
  readonly name: string;
  readonly clientId: number | null;
  readonly srcLang: string | null;
  readonly tgtLang: string | null;
  readonly price: MarginPrice | null;
  readonly pay: readonly PayInCurrency[];
  readonly payables: number;
  readonly incomplete: number;
  readonly open: number;
  readonly marginMicros: number | null;
  readonly gap: MarginGap | null;
}

/** `GET /api/margins`. */
export interface MarginsView {
  readonly projects: MarginProject[];
  readonly totals: MarginTotal[];
}

/** A `Record` over the gaps, so a new one fails this typecheck until it is worded. */
const GAP_TEXT: Record<MarginGap, string> = {
  no_price: 'No price yet',
  currency_mismatch: 'Not worked out: paid in another currency',
};

/** The client number as the table shows it. */
export const clientText = (clientId: number | null): string =>
  clientId === null ? 'None' : `Client ${clientId}`;

/** The pair as `en → de`, or a dash for a project with none. */
export const pairText = (p: Pick<MarginProject, 'srcLang' | 'tgtLang'>): string =>
  p.srcLang === null || p.tgtLang === null ? '—' : `${p.srcLang} → ${p.tgtLang}`;

/** The price, or "None". */
export const priceText = (price: MarginPrice | null, locale?: string): string =>
  price === null ? 'None' : formatMicros(price.amountMicros, price.currency, locale);

/** The pay per currency joined with a plus, never added; "Nothing yet" with none. */
export const payText = (pay: readonly PayInCurrency[], locale?: string): string =>
  pay.length === 0
    ? 'Nothing yet'
    : pay.map((p) => formatMicros(p.totalMicros, p.currency, locale)).join(' + ');

/** The margin in the price's currency, or why there is none. */
export function marginText(p: MarginProject, locale?: string): string {
  if (p.gap !== null || p.marginMicros === null || p.price === null)
    return GAP_TEXT[p.gap ?? 'no_price'];
  return formatMicros(p.marginMicros, p.price.currency, locale);
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What may still move a project's margin, one sentence each; none for a settled one. */
export function marginNotes(p: MarginProject): string[] {
  const notes: string[] = [];
  if (p.open > 0)
    notes.push(
      `${plural(p.open, 'job', 'jobs')} not delivered yet, so ${p.open === 1 ? 'its' : 'their'} pay is not counted.`,
    );
  if (p.incomplete > 0)
    notes.push(
      `${plural(p.incomplete, 'payable has', 'payables have')} words with no rate, so the pay is too low.`,
    );
  return notes;
}

/** Whether a project's margin is negative: the jobs cost more than the client pays. */
export const isLoss = (p: MarginProject): boolean =>
  p.marginMicros !== null && p.marginMicros < 0;

/** A total's line: the sums, and how many of its projects may still move. */
export function totalLine(t: MarginTotal, locale?: string): string {
  const money = (micros: number) => formatMicros(micros, t.currency, locale);
  const base = `${plural(t.projects, 'project', 'projects')}: ${money(t.priceMicros)} price, ${money(t.payMicros)} pay, ${money(t.marginMicros)} margin`;
  return t.provisional === 0 ? `${base}.` : `${base}; ${t.provisional} may still move.`;
}

/** Projects left out of every total, worded once: no price, or paid in another currency. */
export function leftOutLine(projects: readonly MarginProject[]): string | null {
  const unpriced = projects.filter((p) => p.gap === 'no_price').length;
  const mixed = projects.filter((p) => p.gap === 'currency_mismatch').length;
  const parts = [
    ...(unpriced > 0
      ? [`${plural(unpriced, 'project has', 'projects have')} no price`]
      : []),
    ...(mixed > 0
      ? [
          `${plural(mixed, 'project was', 'projects were')} paid in a currency other than its price`,
        ]
      : []),
  ];
  return parts.length === 0 ? null : `Not in the totals: ${parts.join(', and ')}.`;
}

/** The amount field's text for a price: the plain decimal, never a formatted figure. */
export function amountText(price: MarginPrice | null): string {
  if (price === null) return '';
  const whole = Math.floor(price.amountMicros / 1_000_000);
  const frac = String(price.amountMicros % 1_000_000)
    .padStart(6, '0')
    .replace(/0+$/, '');
  return frac === '' ? String(whole) : `${whole}.${frac}`;
}

/**
 * The price an admin typed: an amount (a decimal with up to six places, no sign, no comma) and an
 * ISO 4217 code. An empty amount clears the price.
 *
 * @returns `{ price }` to send, or `{ error }` to show.
 */
export function readPrice(
  amount: string,
  currency: string,
): { readonly price: MarginPrice | null } | { readonly error: string } {
  if (amount.trim() === '') return { price: null };
  const amountMicros = parseMicros(amount);
  if (amountMicros === null)
    return {
      error:
        'A price is an amount such as 1250 or 1250.50, with a point and no comma. Leave it empty for no price.',
    };
  const code = currency.trim().toUpperCase();
  if (!isCurrencyCode(code))
    return { error: 'A currency is a three-letter code, such as EUR or USD.' };
  return { price: { amountMicros, currency: code } };
}

/**
 * The portal client number an admin typed: a positive whole number, or empty for none.
 *
 * @returns `{ clientId }` to send, or `{ error }` to show.
 */
export function readClient(
  text: string,
): { readonly clientId: number | null } | { readonly error: string } {
  const t = text.trim();
  if (t === '') return { clientId: null };
  if (!/^[1-9]\d{0,14}$/.test(t))
    return { error: 'A client number is a whole number above zero, or empty for none.' };
  return { clientId: Number(t) };
}
