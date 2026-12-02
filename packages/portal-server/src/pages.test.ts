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

import { describe, expect, it } from 'vitest';

const publicDir = join(dirname(fileURLToPath(import.meta.url)), 'public');

/** Markup that would run if it reached a page; the name says which field carried it. */
const PWN = (field: string) => `<i data-pwn="${field}">x</i>`;

type Canned = Record<string, { status?: number; json: unknown }>;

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
}> {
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
    fetch: async (path: string) => {
      const hit = canned[path.split('?')[0]!];
      const status = hit?.status ?? (hit ? 200 : 404);
      return { ok: status < 400, status, json: async () => hit?.json ?? {} };
    },
  };
  const context = vm.createContext(sandbox);
  vm.runInContext(readFileSync(join(publicDir, file), 'utf8'), context);
  // the script starts rendering on load; let its awaits settle
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
  return { renders, context: context as never, select: select as never };
}

/** What a test reads from, and does to, an element the page script was handed. */
interface StubElement {
  innerHTML: string;
  value: string;
  listeners: Record<string, () => void>;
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
