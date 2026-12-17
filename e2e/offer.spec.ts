/**
 * The offer screen (issue #434): an owner opens it from a project, reads a vendor's pay estimate
 * from their rate card and, as an admin, the margin at the client's price, then offers the job with a
 * deadline. The vendor finds it in their feed. The rate and the price are set through the API, as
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

  const table = page.getByRole('table', { name: 'Vendors for this job' });
  const row = table.getByRole('row').nth(1);
  const cells = row.getByRole('cell');
  // Pay estimate, then margin: both in euros, and the margin below the price.
  await expect(cells.nth(2)).toContainText('€');
  await expect(cells.nth(3)).toContainText('€');
  await expect(cells.nth(3)).not.toContainText('1,000.00');

  await page.getByLabel('Deadline').fill('2099-01-31');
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
