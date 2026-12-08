/**
 * The vendor record per language pair, with the QA count fixed at delivery (issue #197):
 * a vendor invited through the Vendors screen is offered a job, delivers it, and the owner
 * reads their record under the job's pair on the roster. The offer and the vendor's moves
 * go through the API, as an owner's offer does today (there is no offer screen yet).
 * The second test (issue #423) declines a job on the vendor's own job screen, with a
 * reason and a note, and reads the decline and the specialty named at offer on the roster.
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
