/**
 * The vendor record per language pair, with the QA count fixed at delivery (issue #197):
 * a vendor invited through the Vendors screen is offered a job, delivers it, and the owner
 * reads their record under the job's pair on the roster. The offer and the vendor's moves
 * go through the API, as an owner's offer does today (there is no offer screen yet).
 * The second test (issue #423) declines a job on the vendor's own job screen, with a
 * reason and a note, and reads the decline and the specialty named at offer on the roster.
 * The third (issue #209) reads the vendor's reminder: an overdue job and one due soon, marked
 * and put first in their group of the vendor's feed.
 * The fourth (issue #427) sends a delivered job back for rework through the API (there is no
 * owner screen for a job yet): the vendor reads the note on their job screen and the marker in
 * their feed, delivers again, and the owner reads the round on the roster.
 */
import { expect, test, type Browser, type Page } from '@playwright/test';

import { makeProject, signIn } from './editor.js';

/** A JSON request from the page, with the session that page holds. */
function call<T>(page: Page, method: string, url: string, body?: unknown): Promise<T> {
  return page.evaluate(
    async ({ method, url, body }) => {
      const res = await fetch(url, {
        method,
        headers: {
          authorization: `Bearer ${localStorage.getItem('cat-tool.session')}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${await res.text()}`);
      return (await res.json()) as T;
    },
    { method, url, body },
  );
}

/** Invites a vendor through the Vendors screen and signs them up in a page of their own. */
async function inviteVendor(page: Page, browser: Browser, who: string) {
  await page.goto('/#/vendors');
  await page.getByLabel('Email').fill(`${who}@example.test`);
  await page.getByRole('button', { name: 'Create link' }).click();
  const link = await page.getByRole('textbox', { name: 'Invitation link' }).inputValue();
  const context = await browser.newContext();
  const vendor = await context.newPage();
  await vendor.goto(link);
  await vendor.getByLabel('Password', { exact: true }).fill(`${who}-password`);
  await vendor.getByLabel('Repeat the password').fill(`${who}-password`);
  await vendor.getByRole('button', { name: 'Set password and join' }).click();
  await expect(vendor.getByText('None planned')).toBeVisible();
  return { context, vendor };
}

test('the owner reads a vendor’s record by language pair, with the QA count from delivery', async ({
  page,
  browser,
}) => {
  await signIn(page);
  await makeProject(page, 'e2e-record');
  const { context, vendor } = await inviteVendor(page, browser, 'record-vendor');

  const me = await call<{ id: number }>(vendor, 'GET', '/api/me');
  await call(page, 'POST', '/api/assignments', {
    project: 'e2e-record',
    channel: 'direct',
    vendors: [me.id],
  });
  const feed = await call<{ needsResponse: Array<{ id: number; tenantId: number }> }>(
    vendor,
    'GET',
    '/api/vendor/feed',
  );
  const job = feed.needsResponse[0]!;
  for (const verb of ['accept', 'start', 'deliver']) {
    await call(
      vendor,
      'POST',
      `/api/assignments/${job.id}/${verb}?tenant=${job.tenantId}`,
      {},
    );
  }
  await context.close();

  const { vendors } = await call<{
    vendors: Array<{ accountId: number; displayName: string | null }>;
  }>(page, 'GET', '/api/vendors');
  const entry = vendors.find((v) => v.accountId === me.id)!;
  const name = entry.displayName ?? `Vendor #${me.id}`;

  // Still on the Vendors screen from the invitation: read the roster again.
  await page.reload();
  const row = page
    .getByRole('region', { name: 'Your vendors' })
    .getByRole('listitem')
    .filter({ hasText: name });
  await expect(row.first()).toContainText('Accepted 1 of 1 offer answered');
  await expect(row.first()).toContainText(
    /0 blocking QA findings in [\d,.\s]+ words over 1 delivery/,
  );
  await row.first().getByText('By language pair').click();
  await expect(row.first().getByText('en \u2192 de')).toBeVisible();
});

test('a vendor declines with a reason and a note, and the owner reads it by specialty', async ({
  page,
  browser,
}) => {
  await signIn(page);
  await makeProject(page, 'e2e-decline');
  const { context, vendor } = await inviteVendor(page, browser, 'decline-vendor');
  const me = await call<{ id: number }>(vendor, 'GET', '/api/me');
  await call(page, 'POST', '/api/assignments', {
    project: 'e2e-decline',
    channel: 'direct',
    vendors: [me.id],
    specialty: 'Legal',
  });
  const feed = await call<{ needsResponse: Array<{ id: number; tenantId: number }> }>(
    vendor,
    'GET',
    '/api/vendor/feed',
  );
  const job = feed.needsResponse[0]!;

  await vendor.goto(`/#/jobs/${job.tenantId}/${job.id}`);
  await expect(vendor.getByText('specialty: legal')).toBeVisible();
  await vendor.getByRole('button', { name: 'Decline' }).click();
  await vendor.getByLabel('Reason (optional)').selectOption('rate');
  await vendor
    .getByLabel('Note to the project manager (optional)')
    .fill('Below my minimum for contracts.');
  await vendor.getByRole('button', { name: 'Yes, decline' }).click();
  await expect(vendor.getByText('Declined', { exact: true })).toBeVisible();
  await context.close();

  const assignment = await call<{
    assignment: { declineReason: string | null; events: Array<{ note: string | null }> };
  }>(page, 'GET', `/api/assignments/${job.id}`);
  expect(assignment.assignment.declineReason).toBe('rate');
  expect(assignment.assignment.events.at(-1)!.note).toBe(
    'Below my minimum for contracts.',
  );

  const { vendors } = await call<{
    vendors: Array<{ accountId: number; displayName: string | null }>;
  }>(page, 'GET', '/api/vendors');
  const entry = vendors.find((v) => v.accountId === me.id)!;
  const name = entry.displayName ?? `Vendor #${me.id}`;
  await page.reload();
  const row = page
    .getByRole('region', { name: 'Your vendors' })
    .getByRole('listitem')
    .filter({ hasText: name })
    .first();
  await expect(row).toContainText('Declined 1: 1 rate');
  await row.getByText('By specialty').click();
  await expect(row.getByText('legal', { exact: true })).toBeVisible();
});

test('a vendor’s feed marks an overdue job and one due soon, and lists them first', async ({
  page,
  browser,
}) => {
  await signIn(page);
  await makeProject(page, 'e2e-deadline');
  const { context, vendor } = await inviteVendor(page, browser, 'deadline-vendor');
  const me = await call<{ id: number }>(vendor, 'GET', '/api/me');
  const hour = 3_600_000;
  // Offered in this order, so the server's list (newest first) is due soon, overdue, none.
  for (const deadline of [
    null,
    new Date(Date.now() - hour).toISOString(),
    new Date(Date.now() + 2 * hour).toISOString(),
  ]) {
    await call(page, 'POST', '/api/assignments', {
      project: 'e2e-deadline',
      channel: 'direct',
      vendors: [me.id],
      deadline,
    });
  }

  // The vendor's page is already on the feed it loaded at sign-up: read it again.
  await vendor.goto('/#/');
  await vendor.reload();
  const rows = vendor
    .getByRole('region', { name: 'Needs your answer' })
    .getByRole('listitem');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText('Overdue');
  await expect(rows.nth(1)).toContainText('Due soon');
  await expect(rows.nth(2)).toContainText('No deadline');
  await expect(rows.nth(2)).not.toContainText(/Overdue|Due soon/);
  await context.close();
});

test('a job sent back for rework shows the vendor the note, and the owner the round', async ({
  page,
  browser,
}) => {
  await signIn(page);
  await makeProject(page, 'e2e-rework');
  const { context, vendor } = await inviteVendor(page, browser, 'rework-vendor');
  const me = await call<{ id: number }>(vendor, 'GET', '/api/me');
  const { assignment } = await call<{ assignment: { id: number } }>(
    page,
    'POST',
    '/api/assignments',
    { project: 'e2e-rework', channel: 'direct', vendors: [me.id] },
  );
  const feed = await call<{ needsResponse: Array<{ id: number; tenantId: number }> }>(
    vendor,
    'GET',
    '/api/vendor/feed',
  );
  const tenantId = feed.needsResponse[0]!.tenantId;
  const move = (verb: string) =>
    call(
      vendor,
      'POST',
      `/api/assignments/${assignment.id}/${verb}?tenant=${tenantId}`,
      {},
    );
  for (const verb of ['accept', 'start', 'deliver']) await move(verb);

  await call(page, 'POST', `/api/assignments/${assignment.id}/rework`, {
    note: 'Use the client glossary for the product names.',
  });

  await vendor.goto('/#/');
  await vendor.reload();
  const row = vendor.getByRole('region', { name: 'Under way' }).getByRole('listitem');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('sent back');
  await row.getByRole('link', { name: 'e2e-rework' }).click();
  const rework = vendor.getByRole('region', { name: 'Rework' });
  await expect(
    rework.getByRole('heading', { name: 'Sent back for rework' }),
  ).toBeVisible();
  await expect(rework).toContainText('Use the client glossary for the product names.');

  await move('deliver');
  await context.close();

  const { vendors } = await call<{
    vendors: Array<{ accountId: number; displayName: string | null }>;
  }>(page, 'GET', '/api/vendors');
  const entry = vendors.find((v) => v.accountId === me.id)!;
  const name = entry.displayName ?? `Vendor #${me.id}`;
  await page.goto('/#/vendors');
  await page.reload();
  const vendorRow = page
    .getByRole('region', { name: 'Your vendors' })
    .getByRole('listitem')
    .filter({ hasText: name });
  await expect(vendorRow.first()).toContainText('Sent back 1 of 1 delivery (1 round)');
});
