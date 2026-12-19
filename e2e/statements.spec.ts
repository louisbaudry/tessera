/**
 * A statement of locked payables (issue #158): the owner issues one for a vendor and a period on
 * the Statements screen and lands on its printable page; the vendor disputes it with a note on
 * their Payments screen; the owner reads the dispute and withdraws the statement. The job is
 * offered and delivered through the API (the offer screen has its own test).
 */
import { expect, test } from '@playwright/test';

import { makeProject, signIn } from './editor.js';
import { call, inviteVendor } from './vendors.js';

test('the owner issues a statement, the vendor disputes it, and the owner withdraws it', async ({
  page,
  browser,
}) => {
  await signIn(page);
  await makeProject(page, 'e2e-statement');
  const { context, vendor } = await inviteVendor(page, browser, 'statement-vendor');
  const me = await call<{ id: number }>(vendor, 'GET', '/api/me');
  await call(page, 'POST', '/api/assignments', {
    project: 'e2e-statement',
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

  await page.goto('/#/statements');
  await page.getByLabel('Vendor').selectOption(String(me.id));
  await page.getByRole('button', { name: 'Issue statement' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^Statement #\d+$/);
  const lines = page.getByRole('table', { name: 'Payables on this statement' });
  await expect(lines.getByRole('row').filter({ hasText: 'e2e-statement' })).toHaveCount(
    1,
  );
  await expect(page.getByText('Awaiting the vendor')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Print' })).toBeVisible();

  await vendor.goto('/#/payments');
  const card = vendor.getByRole('article', { name: /^Statement \d+$/ });
  await expect(card).toContainText('Awaiting your answer');
  await expect(card.getByRole('row').filter({ hasText: 'e2e-statement' })).toHaveCount(1);
  await card.getByRole('button', { name: 'Dispute' }).click();
  await card.getByLabel('What is wrong').fill('The job is missing its second file');
  await card.getByRole('button', { name: 'Send dispute' }).click();
  await expect(card).toContainText('You disputed it');
  await expect(card.getByRole('button', { name: 'Confirm statement' })).toHaveCount(0);
  await context.close();

  await page.reload();
  await expect(page.getByText('The job is missing its second file')).toBeVisible();
  await page.getByRole('button', { name: 'Withdraw', exact: true }).click();
  await page.getByRole('button', { name: 'Withdraw statement' }).click();
  await expect(page.locator('.statement-head')).toContainText('Withdrawn');
  await expect(page.getByRole('button', { name: 'Withdraw', exact: true })).toHaveCount(
    0,
  );
});
