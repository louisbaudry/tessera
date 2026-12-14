/**
 * A project's margin (issue #154, `vendor-spec.md`'s #154 note): the price the client pays, typed by
 * an admin, less the pay that locked when each job was delivered. Pure and shared, so the server and
 * the screen never subtract on their own.
 *
 * **Nothing is converted.** The margin is read in the price's currency, and a payable in any other
 * currency leaves it unset (`currency_mismatch`) rather than counting a sum of two currencies. A
 * payable with no currency is one where no tier had a rate: it owes nothing and blocks nothing. A
 * payable that left a tier unpriced is counted as incomplete (the margin is then too high), and a job
 * with no payable yet is counted as open (the margin is provisional): both are flags beside a margin,
 * never a reason to hide it.
 */

/** A client's price for a project: integer micros of an ISO 4217 currency. */
export interface MarginPrice {
  readonly amountMicros: number;
  readonly currency: string;
}

/** The part of a locked payable a margin reads (a `LedgerRow` is one). */
export interface MarginPayable {
  /** ISO 4217, or null when no tier had a rate. */
  readonly currency: string | null;
  readonly totalMicros: number;
  /** False when some tier had words and no rate: the total leaves them out. */
  readonly complete: boolean;
}

/** Why a project has no margin. */
export type MarginGap = 'no_price' | 'currency_mismatch';

/** What was paid in one currency. */
export interface PayInCurrency {
  readonly currency: string;
  readonly totalMicros: number;
}

export interface ProjectMargin {
  readonly price: MarginPrice | null;
  /** The locked pay per currency, in code order; a payable with no currency is not listed. */
  readonly pay: readonly PayInCurrency[];
  /** How many payables locked. */
  readonly payables: number;
  /** How many of them left a tier unpriced, so the pay is understated. */
  readonly incomplete: number;
  /** Jobs on the project with no payable yet (offered, claimed, accepted or in progress). */
  readonly open: number;
  /** Price less pay, in the price's currency; null when `gap` says why. Can be negative. */
  readonly marginMicros: number | null;
  readonly gap: MarginGap | null;
}

/**
 * The margin of one project.
 *
 * @param price - The client's price, or null when none was typed.
 * @param payables - Every payable locked for the project's jobs.
 * @param open - How many of the project's jobs are still to be delivered.
 * @returns The pay per currency, the counts, and the margin or the reason it is unset.
 */
export function projectMargin(
  price: MarginPrice | null,
  payables: readonly MarginPayable[],
  open: number,
): ProjectMargin {
  const byCurrency = new Map<string, number>();
  for (const p of payables) {
    if (p.currency === null) continue;
    byCurrency.set(p.currency, (byCurrency.get(p.currency) ?? 0) + p.totalMicros);
  }
  const pay = [...byCurrency]
    .map(([currency, totalMicros]) => ({ currency, totalMicros }))
    .sort((a, b) => (a.currency < b.currency ? -1 : a.currency > b.currency ? 1 : 0));
  const gap: MarginGap | null =
    price === null
      ? 'no_price'
      : pay.some((p) => p.currency !== price.currency)
        ? 'currency_mismatch'
        : null;
  return {
    price,
    pay,
    payables: payables.length,
    incomplete: payables.filter((p) => !p.complete).length,
    open,
    marginMicros:
      gap === null && price !== null
        ? price.amountMicros - (byCurrency.get(price.currency) ?? 0)
        : null,
    gap,
  };
}

/** The sums over the projects priced in one currency whose margin is set. */
export interface MarginTotal {
  readonly currency: string;
  readonly projects: number;
  readonly priceMicros: number;
  readonly payMicros: number;
  readonly marginMicros: number;
  /** How many of those projects have an incomplete payable or a job still open. */
  readonly provisional: number;
}

/**
 * Totals per price currency, in code order, over the projects whose margin is set. A project with no
 * price or a currency mismatch is left out (the caller counts it apart), so no total ever adds two
 * currencies.
 */
export function marginTotals(margins: readonly ProjectMargin[]): MarginTotal[] {
  const groups = new Map<string, MarginTotal>();
  for (const m of margins) {
    if (m.marginMicros === null || m.price === null) continue;
    const { currency, amountMicros } = m.price;
    const g = groups.get(currency) ?? {
      currency,
      projects: 0,
      priceMicros: 0,
      payMicros: 0,
      marginMicros: 0,
      provisional: 0,
    };
    groups.set(currency, {
      currency,
      projects: g.projects + 1,
      priceMicros: g.priceMicros + amountMicros,
      payMicros: g.payMicros + (amountMicros - m.marginMicros),
      marginMicros: g.marginMicros + m.marginMicros,
      provisional: g.provisional + (isProvisional(m) ? 1 : 0),
    });
  }
  return [...groups.values()].sort((a, b) =>
    a.currency < b.currency ? -1 : a.currency > b.currency ? 1 : 0,
  );
}

/** Whether a margin may still move: a job is open, or a payable left a tier unpriced. */
export function isProvisional(m: Pick<ProjectMargin, 'open' | 'incomplete'>): boolean {
  return m.open > 0 || m.incomplete > 0;
}

/**
 * An amount typed as a decimal (`"1250"`, `"1250.5"`, `"0.000001"`) as integer micros, with no
 * float in the way; null for anything else (a sign, a comma, more than six decimals, an amount past
 * a safe integer of micros).
 */
export function parseMicros(text: string): number | null {
  const m = /^(\d{1,15})(?:\.(\d{1,6}))?$/.exec(text.trim());
  if (!m) return null;
  const whole = Number(m[1]);
  const frac = Number((m[2] ?? '').padEnd(6, '0'));
  const micros = whole * 1_000_000 + frac;
  return Number.isSafeInteger(micros) ? micros : null;
}
