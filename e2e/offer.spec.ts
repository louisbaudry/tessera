/**
 * The offer screen (issue #434): an owner opens it from a project, reads a vendor's pay estimate
 * from their rate card and, as an admin, the margin at the client's price, then offers the job with a
 * deadline. The vendor finds it in their feed. The fit is read for the job's days, so time off before
 * the chosen deadline is named once a deadline is picked (issue #439). The rate and the price are set through the API, as
 * their own screens are tested elsewhere.
 */
import { expect, test } from '@playwright/test';

import { makeProject, signIn } from './editor.js';
import { call, inviteVendor } from './vendors.js';

test('an owner reads the pay estimate and the margin, and offers the job', async ({
  page,
  browser,
}) => {
  await signIn(page);
  await makeProject(page, 'e2e-offer');
  const { context, vendor } = await inviteVendor(page, browser, 'offer-vendor');
  // Away for a few days inside the job's window, not today (issue #439).
  await vendor.getByLabel('From').fill('2099-01-10');
  await vendor.getByLabel('To').fill('2099-01-12');
  await vendor.getByRole('button', { name: 'Add' }).click();
  await expect(
    vendor.getByRole('list', { name: 'Planned time off' }).getByRole('listitem'),
  ).toHaveCount(1);
  const me = await call<{ id: number }>(vendor, 'GET', '/api/me');
  await call(page, 'PUT', `/api/vendors/${me.id}/rates`, {
    src: 'en',
    tgt: 'de',
    tier: 'no_match',
    rateMicros: 100_000,
    currency: 'EUR',
    effectiveFrom: new Date().toISOString().slice(0, 10),
  });
  await call(page, 'PUT', '/api/projects/e2e-offer/client-price', {
    price: { amountMicros: 1_000_000_000, currency: 'EUR' },
  });

  await page.goto('/#/p/e2e-offer');
  await page.getByRole('link', { name: /Offer to a vendor/ }).click();
  await expect(page).toHaveURL(/#\/p\/e2e-offer\/offer$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Offer e2e-offer');
  await expect(page.getByText(/words to translate/)).toBeVisible();
  await expect(page.getByText('The client pays:')).toContainText('1,000.00');

  // This vendor's row by name: specs share one roster, and an earlier spec may have invited others.
  const { vendors } = await call<{
    vendors: Array<{ accountId: number; displayName: string | null }>;
  }>(page, 'GET', '/api/vendors');
  // `offer-view.ts` names a vendor with no display name by account.
  const name =
    vendors.find((v) => v.accountId === me.id)?.displayName ?? `Account ${me.id}`;
  const table = page.getByRole('table', { name: 'Vendors for this job' });
  const row = table
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name, exact: false }) });
  const cells = row.getByRole('cell');
  // Pay estimate, then margin: both in euros, and the margin below the price.
  await expect(cells.nth(2)).toContainText('€');
  await expect(cells.nth(3)).toContainText('€');
  await expect(cells.nth(3)).not.toContainText('1,000.00');

  // The fit is read for the job's days: today alone until a deadline is chosen, then up to it.
  await expect(cells.nth(1)).not.toContainText('time off');
  await page.getByLabel('Deadline').fill('2099-01-31');
  await expect(cells.nth(1)).toContainText('has time off in the job\u2019s days');
  await row.getByRole('button', { name: /^Offer to / }).click();
  await expect(row.getByText(/^Offered \(job \d+\)$/)).toBeVisible();

  const feed = await call<{ needsResponse: Array<{ deadline: string | null }> }>(
    vendor,
    'GET',
    '/api/vendor/feed',
  );
  expect(feed.needsResponse.map((j) => j.deadline)).toEqual(['2099-01-31T23:59:59.000Z']);
  await context.close();
});
