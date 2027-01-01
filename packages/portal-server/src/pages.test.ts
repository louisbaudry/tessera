/**
 * The portal's two page scripts print server data into `innerHTML`, so any text a person can type
 * must reach the page as text, never as markup (issue #323). The admin page shows what a client
 * typed (language fields and notes are free text at `POST /api/client/orders`), and the admin's
 * session token sits in that page's `sessionStorage`, so one unescaped field there is a way into
 * the admin session.
 *
 * Each script is run as shipped, in a `vm` context with a stub browser: elements record every
 * `innerHTML` they are given, `fetch` answers canned JSON. No DOM library, because only the HTML
 * string that is built matters here.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { PRICE_BAND_LABELS, PRICE_BANDS } from '@cat-tool/portal-core';
import { describe, expect, it } from 'vitest';

const publicDir = join(dirname(fileURLToPath(import.meta.url)), 'public');

/** Markup that would run if it reached a page; the name says which field carried it. */
const PWN = (field: string) => `<i data-pwn="${field}">x</i>`;

type Canned = Record<string, { status?: number; json: unknown }>;

/**
 * What the server answers whatever the test: the match bands (issue #159), the server's own list,
 * which every rates screen asks for. A test may still override it.
 */
const ALWAYS: Canned = {
  '/api/admin/price-bands': {
    json: PRICE_BANDS.map((band) => ({
      band,
      label: PRICE_BAND_LABELS[band],
      discountable: band !== 'no_match',
    })),
  },
};

/** Loads `file` as a browser would and returns every HTML string it assigned, plus its context. */
async function loadPage(
  file: 'admin.js' | 'client.js',
  canned: Canned,
  storage: Record<string, string>,
  currency: string | null = 'USD',
): Promise<{
  renders: string[];
  context: Record<string, (...args: unknown[]) => unknown>;
  /** The element the page got for `selector` under its root: the same one each time. */
  select: (selector: string) => StubElement;
  /** Every request the page made, in order, with the body it sent. */
  requests: Array<{ path: string; method: string; body: unknown }>;
}> {
  const requests: Array<{ path: string; method: string; body: unknown }> = [];
  const renders: string[] = [];
  const element = (): unknown => {
    const own: Record<string | symbol, unknown> = {};
    // A listener the script registers is kept, so a test can fire it as the browser would.
    const listeners: Record<string, () => void> = {};
    own.listeners = listeners;
    own.addEventListener = (type: string, fn: () => void) => void (listeners[type] = fn);
    const stub: unknown = new Proxy(function () {}, {
      get(_t, prop) {
        if (prop === 'then' || typeof prop === 'symbol') return undefined;
        if (prop in own) return own[prop];
        if (prop === 'querySelectorAll') return () => [];
        if (prop === 'dataset') return {};
        if (prop === 'options') return [];
        return () => element();
      },
      set(_t, prop, value) {
        own[prop] = value;
        if (prop === 'innerHTML') renders.push(String(value));
        return true;
      },
      apply: () => element(),
    });
    return stub;
  };
  const app = element();
  // One element per selector under the page's root, so a test can reach the element the script
  // wired (a real page re-queries after a render; the last render is what a test reads).
  const selected = new Map<string, unknown>();
  const select = (selector: string): unknown => {
    if (!selected.has(selector)) selected.set(selector, element());
    return selected.get(selector);
  };
  (app as { querySelector: unknown }).querySelector = select;
  const store = (init: Record<string, string>) => ({
    getItem: (k: string) => init[k] ?? null,
    setItem: (k: string, v: string) => void (init[k] = v),
    removeItem: (k: string) => void delete init[k],
  });
  const sandbox = {
    document: {
      getElementById: () => app,
      createElement: () => element(),
      // the `<meta name="portal-currency">` the server fills (issue #327); absent when null
      querySelector: (selector: string) =>
        selector === 'meta[name="portal-currency"]' && currency !== null
          ? { content: currency }
          : null,
    },
    sessionStorage: store({ ...storage }),
    localStorage: store({ ...storage }),
    location: { hash: '', origin: 'https://portal.test' },
    Option: class {},
    console,
    fetch: async (path: string, init?: { method?: string; body?: unknown }) => {
      requests.push({ path, method: init?.method ?? 'GET', body: init?.body });
      const hit = canned[path.split('?')[0]!] ?? ALWAYS[path.split('?')[0]!];
      const status = hit?.status ?? (hit ? 200 : 404);
      return { ok: status < 400, status, json: async () => hit?.json ?? {} };
    },
  };
  const context = vm.createContext(sandbox);
  vm.runInContext(readFileSync(join(publicDir, file), 'utf8'), context);
  // the script starts rendering on load; let its awaits settle
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
  return { renders, context: context as never, select: select as never, requests };
}

/** What a test reads from, and does to, an element the page script was handed. */
interface StubElement {
  innerHTML: string;
  value: string;
  checked: boolean;
  hidden: boolean;
  listeners: Record<string, (event?: unknown) => unknown>;
}

/** The values a `<select>` was last filled with, in order. */
function optionValues(el: StubElement): string[] {
  return [...String(el.innerHTML).matchAll(/<option value="([^"]*)"/g)].map((m) => m[1]!);
}

const order = {
  id: 1,
  clientId: 7,
  srcLang: PWN('src'),
  tgtLangs: [PWN('tgt')],
  status: 'submitted',
  notes: PWN('notes'),
  wordCount: null,
  price: null,
  previousOrderId: null,
};
const detail = {
  order,
  sourceFiles: [
    { id: 1, filename: PWN('file'), contentType: 'x', byteSize: 1, wordCount: null },
  ],
  deliveredFiles: [],
  suggestedWordCount: null,
  needsFileWordCounts: false,
  suggestedFileWordCounts: [],
  events: [
    {
      createdAt: '2026-01-01T00:00:00Z',
      fromStatus: null,
      toStatus: 'submitted',
      note: PWN('event'),
    },
  ],
};

/** No page may hold a live copy of a payload, and the text must still be shown, escaped. */
function expectOnlyText(renders: string[], fields: readonly string[]): void {
  const all = renders.join('\n');
  for (const field of fields) {
    expect(all, `${field} reached a page as markup`).not.toContain(
      `<i data-pwn="${field}"`,
    );
    expect(all, `${field} was never rendered: the test did not reach it`).toContain(
      `&lt;i data-pwn=&quot;${field}&quot;`,
    );
  }
}

describe('the admin page', () => {
  it('shows what a client typed as text, in the order list and in an order', async () => {
    const { renders, context } = await loadPage(
      'admin.js',
      {
        '/api/admin/orders': { json: [order] },
        '/api/admin/orders/1': { json: detail },
      },
      { portal_admin_token: 't' },
    );
    await (context.renderOrderDetail as (id: number) => Promise<void>)(1);
    expectOnlyText(renders, ['src', 'tgt', 'notes', 'event', 'file']);
  });

  it('shows an error message as text', async () => {
    const { renders } = await loadPage(
      'admin.js',
      { '/api/admin/orders': { status: 500, json: { error: PWN('err') } } },
      { portal_admin_token: 't' },
    );
    expectOnlyText(renders, ['err']);
  });
});

describe('the admin order list names each client (issue #413)', () => {
  it('shows the client’s name, as text', async () => {
    const { renders } = await loadPage(
      'admin.js',
      {
        '/api/admin/orders': { json: [{ ...order, clientName: PWN('client') }] },
        '/api/admin/clients': { json: [] },
      },
      { portal_admin_token: 't' },
    );
    expectOnlyText(renders, ['client']);
    expect(renders.join('\n')).not.toContain('client #7');
  });

  it('falls back to the client’s number when the list carries no name', async () => {
    const { renders } = await loadPage(
      'admin.js',
      {
        '/api/admin/orders': { json: [{ ...order, clientName: null }, order] },
        '/api/admin/clients': { json: [] },
      },
      { portal_admin_token: 't' },
    );
    expect(renders.join('\n').match(/<td>client #7<\/td>/g)).toHaveLength(2);
  });
});

describe('the deliver form says whether the client is emailed (issue #414)', () => {
  const deliverLabel = async (sendsEmail?: boolean) => {
    const { renders, context } = await loadPage(
      'admin.js',
      {
        '/api/admin/orders': { json: [order] },
        '/api/admin/clients': { json: [] },
        '/api/admin/orders/1': {
          json: sendsEmail === undefined ? detail : { ...detail, sendsEmail },
        },
      },
      { portal_admin_token: 't' },
    );
    const before = renders.length;
    await (context.renderOrderDetail as (id: number) => Promise<void>)(1);
    return renders.slice(before).join('\n');
  };

  it('says the client is notified when mail is on', async () => {
    const page = await deliverLabel(true);
    expect(page).toContain('Mark order delivered (notifies client)');
    expect(page).not.toContain('mail is off');
  });

  it('says the client is not emailed when mail is off', async () => {
    const page = await deliverLabel(false);
    expect(page).toContain(
      'Mark order delivered (mail is off: the client is not emailed)',
    );
    expect(page).not.toContain('notifies client');
  });

  it('claims no email when the order carries no answer', async () => {
    const page = await deliverLabel();
    expect(page).toContain('mail is off: the client is not emailed');
    expect(page).not.toContain('notifies client');
  });
});

describe('the admin deadlines screen and due date (issue #179)', () => {
  it('shows the deadline groups and an order’s due date as text', async () => {
    const due = { ...order, dueAt: PWN('due'), clientName: PWN('client') };
    const { renders, context } = await loadPage(
      'admin.js',
      {
        '/api/admin/orders': { json: [order] },
        '/api/admin/orders/1': {
          json: { ...detail, order: { ...order, dueAt: PWN('due') } },
        },
        '/api/admin/deadlines': {
          json: { overdue: [due], today: [], later: [], undated: [] },
        },
      },
      { portal_admin_token: 't' },
    );
    await (context.renderDeadlines as () => Promise<void>)();
    expect(renders.at(-1)).toContain('Overdue (1)');
    expect(renders.at(-1)).toContain('data-nav="deadlines"');
    expectOnlyText(renders, ['due', 'client', 'src', 'tgt']);
    const before = renders.length;
    await (context.renderOrderDetail as (id: number) => Promise<void>)(1);
    const page = renders.slice(before).join('\n');
    expect(page).toContain('id="due-form"');
    // No price yet: no quote to open.
    expect(page).not.toContain('id="quote"');
  });
});

describe('the admin clients and rates screens (issue #328)', () => {
  const pwnClient = {
    id: 3,
    name: PWN('name'),
    email: 'c@example.com',
    accessToken: 'tok-abc_123',
  };
  const pwnRate = {
    srcLang: PWN('src'),
    tgtLang: PWN('tgt'),
    ratePerWord: 0.1,
    minimumPrice: 20,
    minWordsPerFile: 0,
  };
  const canned: Canned = {
    '/api/admin/clients': { json: [pwnClient] },
    '/api/admin/rates': { json: [pwnRate] },
    // The default rates screen also shows the portal's rush default (issue #160).
    '/api/admin/rush': { json: { defaultPercent: null, maxPercent: 300 } },
  };

  it('shows a client as text, and a new client’s link built from the page’s address and the token', async () => {
    const { renders, context } = await loadPage('admin.js', canned, {
      portal_admin_token: 't',
    });
    await (context.renderClients as (made?: unknown) => Promise<void>)(pwnClient);
    expectOnlyText(renders, ['name']);
    const page = renders.at(-1)!;
    expect(page).toContain('value="https://portal.test/client.html#token=tok-abc_123"');
    expect(page).toContain('id="new-client"');
  });

  it('keeps a hostile token out of the link’s markup', async () => {
    const { renders, context } = await loadPage('admin.js', canned, {
      portal_admin_token: 't',
    });
    const hostile = { ...pwnClient, accessToken: '"><i data-pwn="tok">' };
    await (context.renderClients as (made?: unknown) => Promise<void>)(hostile);
    expect(renders.at(-1)).not.toContain('<i data-pwn="tok"');
  });

  it('shows rates as text', async () => {
    const { renders, context } = await loadPage('admin.js', canned, {
      portal_admin_token: 't',
    });
    await (context.renderRates as () => Promise<void>)();
    expectOnlyText(renders, ['src', 'tgt']);
    expect(renders.at(-1)).toContain('id="new-rate"');
  });

  it('puts the same navigation on every list screen', async () => {
    const { renders, context } = await loadPage('admin.js', canned, {
      portal_admin_token: 't',
    });
    await (context.renderClients as () => Promise<void>)();
    await (context.renderRates as () => Promise<void>)();
    for (const html of renders.slice(-2)) {
      for (const tab of ['orders', 'deadlines', 'clients', 'rates']) {
        expect(html).toContain(`data-nav="${tab}"`);
      }
      expect(html).toContain('id="logout"');
    }
  });
});

describe('the client page', () => {
  const canned: Canned = {
    '/api/client/me': { json: { id: 7, name: PWN('name') } },
    '/api/client/orders': { json: [order] },
    '/api/client/rates': { json: [{ srcLang: 'en', tgtLang: 'es', ratePerWord: 0.1 }] },
    '/api/client/resources': { json: [] },
    '/api/client/plan': { json: { plan: null } },
    '/api/client/orders/1': { json: detail },
  };

  it('shows names and the request list as text', async () => {
    const { renders } = await loadPage('client.js', canned, { portal_client_token: 't' });
    expectOnlyText(renders, ['name', 'src', 'tgt']);
  });

  it('shows a request, its notes and its history as text', async () => {
    const { renders, context } = await loadPage('client.js', canned, {
      portal_client_token: 't',
    });
    await (context.renderOrderDetail as (id: number) => Promise<void>)(1);
    expectOnlyText(renders, ['src', 'tgt', 'notes', 'event', 'file']);
  });

  it('shows an error message as text', async () => {
    const { renders } = await loadPage(
      'client.js',
      { '/api/client/me': { status: 500, json: { error: PWN('err') } } },
      { portal_client_token: 't' },
    );
    expectOnlyText(renders, ['err']);
  });
});

describe('a client plan on the pages (issue #220)', () => {
  const plan = {
    id: 3,
    startsOn: '2027-01-15',
    endsOn: '2028-01-15',
    months: 12,
    monthlyWords: 1000,
    carryOverMonths: 1,
    rate: 0.1,
    overageRate: null,
    currency: 'EUR',
    endedOn: null,
    balance: { month: 0, available: 400, months: [] },
  };
  const canned: Canned = {
    '/api/client/me': { json: { id: 7, name: 'Client' } },
    '/api/client/orders': { json: [order] },
    '/api/client/rates': { json: [] },
    '/api/client/resources': { json: [] },
    '/api/client/plan': { json: { plan } },
    '/api/client/orders/1': {
      json: { ...detail, plan: { lines: [{ tgtLang: 'fr', words: 600, covered: 600 }] } },
    },
  };

  it('shows the client its plan and what is left of it', async () => {
    const { renders } = await loadPage('client.js', canned, { portal_client_token: 't' });
    const home = renders.find((html) => html.includes('Welcome'))!;
    expect(home).toContain('Your plan');
    expect(home).toContain('<strong>400</strong>');
  });

  it('says on a request what the plan covers', async () => {
    const { renders, context } = await loadPage('client.js', canned, {
      portal_client_token: 't',
    });
    await (context.renderOrderDetail as (id: number) => Promise<void>)(1);
    expect(renders.at(-1)).toContain('Covered by your plan: fr: 600 of 600 words');
  });

  it('lists a client’s plans for the admin, with the server’s balance', async () => {
    const { renders, context } = await loadPage(
      'admin.js',
      { '/api/admin/clients/7/plans': { json: { plans: [plan] } } },
      { portal_admin_token: 't' },
    );
    await (context.renderPlans as (c: unknown) => Promise<void>)({
      id: 7,
      name: 'Client',
    });
    const html = renders.at(-1)!;
    expect(html).toContain('Plan for Client');
    expect(html).toContain('data-end-plan="3"');
    expect(html).toContain('<td>400</td>');
  });
});

describe('the client’s order form offers only pairs that have a rate (issue #412)', () => {
  const rate = (srcLang: string, tgtLang: string) => ({
    srcLang,
    tgtLang,
    ratePerWord: 0.1,
  });
  // en is priced into es and fr, fr into en; nothing is priced from es.
  const rates = [rate('en', 'fr'), rate('en', 'es'), rate('fr', 'en')];
  const delivered = (id: number, srcLang: string, tgtLangs: string[]) => ({
    ...order,
    id,
    srcLang,
    tgtLangs,
    status: 'delivered',
    notes: null,
  });
  const page = (clientRates: unknown[], orders: unknown[] = []) =>
    loadPage(
      'client.js',
      {
        '/api/client/me': { json: { id: 7, name: 'Client' } },
        '/api/client/orders': { json: orders },
        '/api/client/rates': { json: clientRates },
        '/api/client/resources': { json: [] },
        '/api/client/plan': { json: { plan: null } },
      },
      { portal_client_token: 't' },
    );

  it('lists as sources only the languages a rate starts from', async () => {
    const { select } = await page(rates);
    expect(optionValues(select('select[name="srcLang"]'))).toEqual(['en', 'fr']);
  });

  it('offers the first source’s priced targets, never the source itself', async () => {
    const { select } = await page(rates);
    expect(optionValues(select('select[name="tgtLangs"]'))).toEqual(['es', 'fr']);
  });

  it('changes the target list with the source, and never offers an unpriced direction', async () => {
    const { select } = await page(rates);
    const src = select('select[name="srcLang"]');
    const tgt = select('select[name="tgtLangs"]');
    src.value = 'fr';
    src.listeners.change!();
    // fr to en is priced; fr to es is not, and fr is never its own target
    expect(optionValues(tgt)).toEqual(['en']);
    src.value = 'en';
    src.listeners.change!();
    expect(optionValues(tgt)).toEqual(['es', 'fr']);
  });

  it('says so, with no form, when the client has no rate at all', async () => {
    const { renders } = await page([]);
    const all = renders.join('\n');
    expect(all).toContain('No language pair is priced for you yet');
    expect(all).not.toContain('id="new-order"');
  });

  it('ignores a rate from a language to itself', async () => {
    const { select } = await page([rate('de', 'de'), rate('en', 'en'), rate('en', 'es')]);
    expect(optionValues(select('select[name="srcLang"]'))).toEqual(['en']);
    expect(optionValues(select('select[name="tgtLangs"]'))).toEqual(['es']);
  });

  it('shows a rate’s languages as text', async () => {
    const { renders } = await page([rate(PWN('rsrc'), PWN('rtgt'))]);
    expectOnlyText(renders, ['rsrc', 'rtgt']);
  });

  it('fills the targets of a delivered request’s source when it is picked for an update', async () => {
    const { select } = await page(rates, [delivered(5, 'fr', ['en'])]);
    const update = select('select[name="updateOf"]');
    update.value = '5';
    update.listeners.change!();
    expect(select('select[name="srcLang"]').value).toBe('fr');
    expect(optionValues(select('select[name="tgtLangs"]'))).toEqual(['en']);
  });

  it('offers an update only of a delivered request whose source still has a rate', async () => {
    const { context } = await page(rates);
    const updatable = context.updatableOrders as (
      orders: unknown[],
      sources: string[],
    ) => { id: number }[];
    const orders = [
      delivered(5, 'fr', ['en']),
      delivered(6, 'es', ['en']),
      { ...delivered(7, 'en', ['es']), status: 'in_progress' },
    ];
    expect(updatable(orders, ['en', 'fr']).map((o) => o.id)).toEqual([5]);
  });
});

describe('a delivery date and a rush surcharge (issue #160)', () => {
  const dated = {
    ...order,
    srcLang: 'en',
    tgtLangs: ['es'],
    notes: null,
    wordCount: 1000,
    price: 125,
    requestedDate: '2026-12-20',
    deliveryDate: '2026-12-22',
    rushPercent: 25,
  };
  const plain = {
    ...dated,
    price: 100,
    requestedDate: null,
    deliveryDate: null,
    rushPercent: null,
  };
  const adminDetail = (o: object, defaultRushPercent: number | null = null) =>
    loadPage(
      'admin.js',
      {
        '/api/admin/orders': { json: [o] },
        '/api/admin/clients': { json: [] },
        '/api/admin/orders/1': {
          json: {
            ...detail,
            order: o,
            events: [],
            defaultRushPercent,
            rushPercentMax: 300,
          },
        },
      },
      { portal_admin_token: 't' },
    );
  const openDetail = async (o: object, defaultRushPercent: number | null = null) => {
    const page = await adminDetail(o, defaultRushPercent);
    const before = page.renders.length;
    await (page.context.renderOrderDetail as (id: number) => Promise<void>)(1);
    return { ...page, html: page.renders.slice(before).join('\n') };
  };

  describe('the admin’s pricing form', () => {
    it('shows what the client asked for, and the terms the order has', async () => {
      const { html } = await openDetail(dated);
      expect(html).toContain('Client asked for delivery by 2026-12-20');
      expect(html).toMatch(/id="delivery-date"[^>]*value="2026-12-22"/);
      expect(html).toMatch(/id="rush"[^>]*checked/);
      expect(html).toMatch(/id="rush-percent"[^>]*value="25"/);
      expect(html).toContain('Delivery by 2026-12-22');
      expect(html).toContain('includes a 25% rush surcharge');
    });

    it('never copies the client’s date into the field: a date is promised only when typed', async () => {
      const { html } = await openDetail({ ...plain, requestedDate: '2026-12-20' });
      expect(html).toContain('Client asked for delivery by 2026-12-20');
      expect(html).toMatch(/id="delivery-date"[^>]*value=""/);
      expect(html).not.toMatch(/id="rush"[^>]*checked/);
      expect(html).not.toContain('rush surcharge)');
      expect(html).not.toContain('Delivery by');
    });

    it('shows the dates as text', async () => {
      const { renders } = await openDetail({
        ...dated,
        requestedDate: PWN('asked'),
        deliveryDate: PWN('promised'),
      });
      expectOnlyText(renders, ['asked', 'promised']);
    });

    it('reads the terms from the form: no date and no rush unless given', async () => {
      const { context } = await adminDetail(plain);
      const terms = context.pricingTerms as (
        date: string,
        rush: boolean,
        percent: string,
        max: number,
      ) => unknown;
      expect(terms('', false, '', 300)).toEqual({
        deliveryDate: null,
        rushPercent: null,
      });
      expect(terms('2026-12-22', true, '25', 300)).toEqual({
        deliveryDate: '2026-12-22',
        rushPercent: 25,
      });
      // The box decides: a percentage left in the field of an order that is not rush is ignored.
      expect(terms('', false, '25', 300)).toEqual({
        deliveryDate: null,
        rushPercent: null,
      });
      for (const bad of ['', '0', '12.5', '301', 'ten', '-5']) {
        expect(terms('', true, bad, 300), bad).toEqual({
          error: 'A rush surcharge is a whole percentage from 1 to 300.',
        });
      }
      // The limit is the one the server sent; the page holds no copy of it.
      expect(terms('', true, '150', 100)).toEqual({
        error: 'A rush surcharge is a whole percentage from 1 to 100.',
      });
    });

    it('takes the percentage field’s limit from the server, and disables it while not rush', async () => {
      const off = await openDetail(plain);
      expect(off.html).toMatch(/id="rush-percent"[^>]*max="300"[^>]*disabled/);
      const on = await openDetail(dated);
      expect(on.html).toMatch(/id="rush-percent"[^>]*max="300"/);
      expect(on.html).not.toMatch(/id="rush-percent"[^>]*disabled/);
    });

    it('sends the date and the rush percentage with the word count', async () => {
      const { select, requests } = await openDetail(plain, 25);
      select('#delivery-date').value = '2026-12-22';
      select('#rush').checked = true;
      select('#rush-percent').value = '40';
      await select('#wc-form').listeners.submit!({
        preventDefault: () => {},
        target: { wordCount: { value: '1000' }, querySelectorAll: () => [] },
      });
      const sent = requests.filter((r) => r.method === 'PATCH');
      expect(sent).toHaveLength(1);
      expect(JSON.parse(String(sent[0]!.body))).toEqual({
        wordCount: 1000,
        deliveryDate: '2026-12-22',
        rushPercent: 40,
      });
    });

    it('sends nothing and says why when the rush percentage is not one', async () => {
      const { select, requests } = await openDetail(plain);
      select('#delivery-date').value = '';
      select('#rush').checked = true;
      select('#rush-percent').value = '';
      await select('#wc-form').listeners.submit!({
        preventDefault: () => {},
        target: { wordCount: { value: '1000' }, querySelectorAll: () => [] },
      });
      expect(requests.filter((r) => r.method === 'PATCH')).toEqual([]);
    });

    it('fills the portal’s default when an order is marked rush, and leaves a typed value alone', async () => {
      const { select } = await openDetail(plain, 25);
      const rush = select('#rush');
      const percent = select('#rush-percent');
      percent.value = '';
      rush.checked = true;
      rush.listeners.change!();
      expect(percent.value).toBe('25');
      expect(select('#rush-field').hidden).toBe(false);
      expect((percent as unknown as { disabled: boolean }).disabled).toBe(false);
      // Unticked, the field goes away; ticked again, what was typed stays.
      rush.checked = false;
      rush.listeners.change!();
      // Hidden and disabled, so a bad value left in it cannot block the browser's own check.
      expect(select('#rush-field').hidden).toBe(true);
      expect((percent as unknown as { disabled: boolean }).disabled).toBe(true);
      percent.value = '40';
      rush.checked = true;
      rush.listeners.change!();
      expect(percent.value).toBe('40');
    });

    it('fills nothing when the portal has no default', async () => {
      const { select } = await openDetail(plain, null);
      const percent = select('#rush-percent');
      percent.value = '';
      select('#rush').checked = true;
      select('#rush').listeners.change!();
      expect(percent.value).toBe('');
    });

    it('records an approval for the price and the date the page showed', async () => {
      const { context } = await adminDetail(dated);
      const payload = context.approvalPayload as (o: object, how: string) => unknown;
      expect(payload(dated, 'by email')).toEqual({
        note: 'by email',
        price: 125,
        deliveryDate: '2026-12-22',
      });
      expect(payload(plain, 'by phone')).toEqual({
        note: 'by phone',
        price: 100,
        deliveryDate: null,
      });
    });
  });

  describe('the admin’s rates screen', () => {
    const rates = (defaultPercent: number | null) =>
      loadPage(
        'admin.js',
        {
          '/api/admin/orders': { json: [] },
          '/api/admin/clients': { json: [] },
          '/api/admin/rates': { json: [] },
          '/api/admin/rush': { json: { defaultPercent, maxPercent: 300 } },
        },
        { portal_admin_token: 't' },
      );

    it('shows the portal’s default rush percentage in a field of its own', async () => {
      const { renders, context } = await rates(25);
      await (context.renderRates as () => Promise<void>)();
      expect(renders.at(-1)).toMatch(/id="rush-default"[^>]*value="25"/);
      const none = await rates(null);
      await (none.context.renderRates as () => Promise<void>)();
      expect(none.renders.at(-1)).toMatch(/id="rush-default"[^>]*value=""/);
    });

    it('keeps it off a client’s own rates screen: it is the portal’s, not a client’s', async () => {
      const client = { id: 3, name: 'Client', email: 'c@example.com', accessToken: 't' };
      const { renders, context } = await loadPage(
        'admin.js',
        {
          '/api/admin/orders': { json: [] },
          '/api/admin/clients': { json: [client] },
          '/api/admin/clients/3/rates': { json: { own: [], effective: [] } },
        },
        { portal_admin_token: 't' },
      );
      await (context.renderRates as (c: unknown) => Promise<void>)(client);
      expect(renders.at(-1)).not.toContain('rush-default');
    });
  });

  it('asks for the client’s date when the admin enters an order for them', async () => {
    const { renders } = await loadPage(
      'admin.js',
      {
        '/api/admin/orders': { json: [] },
        '/api/admin/clients': {
          json: [{ id: 3, name: 'Client', email: 'c@example.com', accessToken: 't' }],
        },
      },
      { portal_admin_token: 't' },
    );
    expect(renders.join('\n')).toMatch(/id="enter-date"[^>]*name="requestedDate"/);
  });

  describe('the client page', () => {
    const client = (orders: object[]) =>
      loadPage(
        'client.js',
        {
          '/api/client/me': { json: { id: 7, name: 'Client' } },
          '/api/client/orders': { json: orders },
          '/api/client/rates': {
            json: [{ srcLang: 'en', tgtLang: 'es', ratePerWord: 0.1 }],
          },
          '/api/client/resources': { json: [] },
          '/api/client/plan': { json: { plan: null } },
          '/api/client/orders/1': {
            json: { ...detail, order: orders[0], events: [] },
          },
        },
        { portal_client_token: 't' },
      );

    it('asks for a delivery date on the order form, as a wish', async () => {
      const { renders } = await client([]);
      const all = renders.join('\n');
      expect(all).toMatch(/id="order-date"[^>]*name="requestedDate"/);
      expect(all).toContain('We confirm the delivery date with the price');
    });

    it('shows the delivery date and the rush surcharge with the price, and puts the date on the approval', async () => {
      const { renders } = await client([dated]);
      const all = renders.join('\n');
      expect(all).toContain('Delivery by 2026-12-22');
      expect(all).toContain('includes a 25% rush surcharge');
      expect(all).toMatch(/data-approve="1"[^>]*data-delivery="2026-12-22"/);
      expect(all).toMatch(/Approve [^<]*, delivery by 2026-12-22</);
    });

    it('says what was asked for while no date is confirmed, and promises none', async () => {
      const { renders } = await client([{ ...plain, requestedDate: '2026-12-20' }]);
      const all = renders.join('\n');
      expect(all).toContain('You asked for delivery by 2026-12-20');
      expect(all).not.toContain('Delivery by');
      expect(all).toMatch(/data-approve="1"[^>]*data-delivery=""/);
    });

    it('approves the price and the date the button showed', async () => {
      const { context } = await client([dated]);
      const approval = context.approvalOf as (price: string, delivery: string) => unknown;
      expect(approval('125', '2026-12-22')).toEqual({
        price: 125,
        deliveryDate: '2026-12-22',
      });
      // No date on the button is no date seen, said outright.
      expect(approval('100', '')).toEqual({ price: 100, deliveryDate: null });
    });

    it('shows the terms in the order too, as text', async () => {
      const page = await client([{ ...dated, deliveryDate: PWN('promised') }]);
      await (page.context.renderOrderDetail as (id: number) => Promise<void>)(1);
      expectOnlyText(page.renders, ['promised']);
    });
  });
});

describe('prices, in the portal’s currency (issue #327)', () => {
  const priced = {
    ...order,
    srcLang: 'en',
    tgtLangs: ['de'],
    notes: null,
    wordCount: 1000,
    price: 1234.5,
  };
  const pricedDetail = { ...detail, order: priced, events: [] };
  const amount = (n: number, currency: string) =>
    new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(n);

  /** Every amount shows the configured currency, and no page writes a symbol of its own. */
  function expectCurrency(renders: string[], currency: string): void {
    const all = renders.join('\n');
    expect(all).toContain(amount(1234.5, currency));
    expect(all, 'a hard-coded dollar sign').not.toMatch(/\$\d/);
  }

  it('shows the client the currency in the list, on the approve button and in the order', async () => {
    const { renders, context } = await loadPage(
      'client.js',
      {
        '/api/client/me': { json: { id: 7, name: 'Client' } },
        '/api/client/orders': { json: [priced] },
        '/api/client/rates': { json: [] },
        '/api/client/resources': { json: [] },
        '/api/client/plan': { json: { plan: null } },
        '/api/client/orders/1': { json: pricedDetail },
      },
      { portal_client_token: 't' },
      'EUR',
    );
    const list = renders.join('\n');
    expect(list).toMatch(
      new RegExp(
        `data-approve="1"[^>]*>Approve ${amount(1234.5, 'EUR').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}<`,
      ),
    );
    await (context.renderOrderDetail as (id: number) => Promise<void>)(1);
    expectCurrency(renders, 'EUR');
  });

  it('shows the admin the currency in the order list, the order and the rates', async () => {
    const { renders, context } = await loadPage(
      'admin.js',
      {
        '/api/admin/orders': { json: [priced] },
        '/api/admin/orders/1': { json: pricedDetail },
        '/api/admin/rates': {
          json: [
            {
              srcLang: 'en',
              tgtLang: 'de',
              ratePerWord: 0.085,
              minimumPrice: 1234.5,
              minWordsPerFile: 0,
            },
          ],
        },
        '/api/admin/rush': { json: { defaultPercent: null, maxPercent: 300 } },
      },
      { portal_admin_token: 't' },
      'JPY',
    );
    await (context.renderOrderDetail as (id: number) => Promise<void>)(1);
    await (context.renderRates as () => Promise<void>)();
    expectCurrency(renders, 'JPY');
    const rates = renders.at(-1)!;
    // a per-word rate keeps the places it was set with, even in a currency with none
    expect(rates).toContain(
      new Intl.NumberFormat(undefined, {
        style: 'currency',
        currency: 'JPY',
        maximumFractionDigits: 4,
      }).format(0.085),
    );
    expect(rates).toContain('Price per word (JPY)');
  });

  it('shows a bare amount, never a guessed symbol, if the page carries no currency', async () => {
    const { renders } = await loadPage(
      'client.js',
      {
        '/api/client/me': { json: { id: 7, name: 'Client' } },
        '/api/client/orders': { json: [priced] },
        '/api/client/rates': { json: [] },
        '/api/client/resources': { json: [] },
        '/api/client/plan': { json: { plan: null } },
      },
      { portal_client_token: 't' },
      null,
    );
    const all = renders.join('\n');
    expect(all).toContain('1234.50');
    expect(all).not.toMatch(/\$\d/);
  });
});

describe('a client’s own rates screen (issue #331)', () => {
  const client = { id: 3, name: PWN('name'), email: 'c@example.com', accessToken: 't' };
  const own = {
    srcLang: 'en',
    tgtLang: 'fr',
    ratePerWord: 0.09,
    minimumPrice: 10,
    minWordsPerFile: 0,
  };
  const deflt = {
    srcLang: 'en',
    tgtLang: 'de',
    ratePerWord: 0.1,
    minimumPrice: 20,
    minWordsPerFile: 0,
  };

  it('names the client as text and marks which rates are its own', async () => {
    const { renders, context } = await loadPage(
      'admin.js',
      {
        '/api/admin/clients/3/rates': { json: { own: [own], effective: [deflt, own] } },
        '/api/admin/clients': { json: [client] },
      },
      { portal_admin_token: 't' },
    );
    await (context.renderRates as (c: unknown) => Promise<void>)(client);
    expectOnlyText(renders, ['name']);
    const page = renders.at(-1)!;
    expect(page).toContain('data-remove-src="en" data-remove-tgt="fr"');
    expect(page).not.toContain('data-remove-tgt="de"');
    expect(page).toContain('<td class="muted">Default</td>');
  });

  it('is reached from a Rates button on each client', async () => {
    const { renders, context } = await loadPage(
      'admin.js',
      { '/api/admin/clients': { json: [client] } },
      { portal_admin_token: 't' },
    );
    await (context.renderClients as () => Promise<void>)();
    expect(renders.at(-1)).toContain('data-client-rates="3"');
  });
});

describe('a client’s contacts screen (issue #318)', () => {
  const client = { id: 3, name: PWN('name'), email: 'c@example.com', accessToken: 't' };

  it('shows the client and each contact as text, with a button to disable or enable', async () => {
    const { renders, context } = await loadPage(
      'admin.js',
      {
        '/api/admin/clients/3/contacts': {
          json: [
            {
              id: 1,
              clientId: 3,
              email: PWN('mail'),
              createdAt: '2026-11-03T00:00:00Z',
              disabledAt: null,
            },
            {
              id: 2,
              clientId: 3,
              email: 'off@example.com',
              createdAt: '2026-11-03T00:00:00Z',
              disabledAt: '2026-11-03T01:00:00Z',
            },
          ],
        },
        '/api/admin/clients': { json: [client] },
      },
      { portal_admin_token: 't' },
    );
    await (context.renderContacts as (c: unknown) => Promise<void>)(client);
    expectOnlyText(renders, ['name', 'mail']);
    const page = renders.at(-1)!;
    expect(page).toContain('data-contact="1" data-verb="disable"');
    expect(page).toContain('data-contact="2" data-verb="enable"');
    // only an active contact can be sent a sign-in link
    expect(page).toContain('data-signin-link="1"');
    expect(page).not.toContain('data-signin-link="2"');
    expect(page).toContain('id="new-contact"');
  });

  it('is reached from a Contacts button on each client', async () => {
    const { renders, context } = await loadPage(
      'admin.js',
      { '/api/admin/clients': { json: [client] } },
      { portal_admin_token: 't' },
    );
    await (context.renderClients as () => Promise<void>)();
    expect(renders.at(-1)).toContain('data-client-contacts="3"');
    expect(renders.at(-1)).toContain('data-link-switch="3" data-enabled="true"');
  });
});

describe('pricing by match band (issue #159)', () => {
  const tgt = order.tgtLangs[0]!;
  const bandDetail = {
    ...detail,
    pricesByBand: true,
    hasClientMemory: true,
    priceBands: ALWAYS['/api/admin/price-bands']!.json,
    bandWords: null,
    memoryAnalysis: {
      analysedAt: '2026-12-31T09:30:00.000Z',
      files: [{ fileId: 1, bands: { [tgt]: { exact: 9, no_match: 6 } } }],
      suggested: { byTarget: { [tgt]: { exact: 9, no_match: 6 } } },
    },
  };

  it('pre-fills the words per band from the count against the memory, as text', async () => {
    const { renders, context } = await loadPage(
      'admin.js',
      { '/api/admin/orders/1': { json: bandDetail } },
      { portal_admin_token: 't' },
    );
    await (context.renderOrderDetail as (id: number) => Promise<void>)(1);
    const page = renders.join('\n');
    expect(page).toMatch(/data-band="exact" value="9"/);
    expect(page).toMatch(/data-band="no_match" value="6"/);
    expect(page).toMatch(/data-band="fuzzy_95_99" value="0"/);
    expect(page).toContain('Count against the client’s memory');
    expect(page).toContain('Exact match: 9; New words: 6');
    expectOnlyText(renders, ['file', 'tgt']);
  });

  it('asks for the count when there is none, and offers nothing without a memory', async () => {
    const none = await loadPage(
      'admin.js',
      { '/api/admin/orders/1': { json: { ...bandDetail, memoryAnalysis: null } } },
      { portal_admin_token: 't' },
    );
    await (none.context.renderOrderDetail as (id: number) => Promise<void>)(1);
    expect(none.renders.join('\n')).toContain('No count against the client’s memory yet');
    const noMemory = await loadPage(
      'admin.js',
      {
        '/api/admin/orders/1': {
          json: { ...bandDetail, hasClientMemory: false, memoryAnalysis: null },
        },
      },
      { portal_admin_token: 't' },
    );
    await (noMemory.context.renderOrderDetail as (id: number) => Promise<void>)(1);
    expect(noMemory.renders.join('\n')).toContain('No memory is linked to this client');
    expect(noMemory.renders.join('\n')).not.toContain('id="memory-analysis"');
  });

  it('shows a rate’s band percentages and a field for each band that can be discounted', async () => {
    const { renders, context } = await loadPage(
      'admin.js',
      {
        '/api/admin/rates': {
          json: [
            {
              srcLang: 'en',
              tgtLang: 'fr',
              ratePerWord: 0.2,
              minimumPrice: 10,
              minWordsPerFile: 0,
              bandPercents: { exact: 30 },
            },
          ],
        },
        '/api/admin/rush': { json: { defaultPercent: null, maxPercent: 300 } },
      },
      { portal_admin_token: 't' },
    );
    await (context.renderRates as () => Promise<void>)();
    const page = renders.at(-1)!;
    expect(page).toContain('Exact match: 30%');
    expect(page).toContain('name="band_fuzzy_50_74"');
    expect(page).not.toContain('name="band_no_match"');
  });
});
