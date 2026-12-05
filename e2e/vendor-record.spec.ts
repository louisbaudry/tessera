/**
 * The vendor record per language pair, with the QA count fixed at delivery (issue #197):
 * a vendor invited through the Vendors screen is offered a job, delivers it, and the owner
 * reads their record under the job's pair on the roster. The offer and the vendor's moves
 * go through the API, as an owner's offer does today (there is no offer screen yet).
 */
import { expect, test, type Page } from '@playwright/test';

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

test('the owner reads a vendor’s record by language pair, with the QA count from delivery', async ({
  page,
  browser,
}) => {
  await signIn(page);
  await makeProject(page, 'e2e-record');
  await page.goto('/#/vendors');
  await page.getByLabel('Email').fill('record-vendor@example.test');
  await page.getByRole('button', { name: 'Create link' }).click();
  const link = await page.getByRole('textbox', { name: 'Invitation link' }).inputValue();

  const context = await browser.newContext();
  const vendor = await context.newPage();
  await vendor.goto(link);
  await vendor.getByLabel('Password', { exact: true }).fill('record-vendor-password');
  await vendor.getByLabel('Repeat the password').fill('record-vendor-password');
  await vendor.getByRole('button', { name: 'Set password and join' }).click();
  await expect(vendor.getByText('None planned')).toBeVisible();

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
