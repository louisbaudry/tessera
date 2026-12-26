/**
 * A vendor's competence records in a real browser (issue #334): a vendor invited through the
 * Vendors screen, a record kept for them from the roster, then withdrawn. The rules are tested in
 * node and through the API; this holds the panel, the form and the withdrawal together.
 */
import { expect, test } from '@playwright/test';

import { signIn } from './editor.js';
import { call, inviteVendor } from './vendors.js';

test('staff keep a competence record for a vendor and withdraw it', async ({
  page,
  browser,
}) => {
  await signIn(page);
  const { context, vendor } = await inviteVendor(page, browser, 'competence-vendor');
  const me = await call<{ id: number }>(vendor, 'GET', '/api/me');
  await context.close();
  const { vendors } = await call<{
    vendors: Array<{ accountId: number; displayName: string | null }>;
  }>(page, 'GET', '/api/vendors');
  const entry = vendors.find((v) => v.accountId === me.id)!;
  const name = entry.displayName ?? `Vendor #${me.id}`;

  await page.reload();
  const row = page
    .getByRole('region', { name: 'Your vendors' })
    .getByRole('listitem')
    .filter({ hasText: name });
  await row.getByRole('button', { name: 'Competence records' }).click();
  await expect(
    row.getByRole('heading', { level: 3, name: `Competence records of ${name}` }),
  ).toBeVisible();
  await expect(row.getByText('No record kept yet.')).toBeVisible();

  await row.getByLabel('Role').selectOption('reviser');
  await row.getByLabel('From').fill('en');
  await row.getByLabel('Into').fill('de');
  await row.getByLabel('Qualification, in your words').fill('Five years revising');
  // Refused before the request, with the server's own rule.
  await row.getByRole('button', { name: 'Keep record' }).click();
  await expect(row.getByRole('alert')).toHaveText('The evidence reference is empty.');
  await row.getByLabel('Where the evidence is filed').fill('Folder 3');
  await row.getByRole('button', { name: 'Keep record' }).click();

  const kept = row.getByRole('listitem').filter({ hasText: 'Five years revising' });
  await expect(kept).toContainText('Reviser, en \u2192 de');
  await expect(kept).toContainText('(current;');
  await kept.getByRole('button', { name: 'Withdraw' }).click();
  await expect(kept).toContainText('(withdrawn;');
  await expect(kept.getByRole('button', { name: 'Withdraw' })).toHaveCount(0);

  // Read again from the server: the record outlives its withdrawal.
  await page.reload();
  await row.getByRole('button', { name: 'Competence records' }).click();
  await expect(
    row.getByRole('listitem').filter({ hasText: 'Five years revising' }),
  ).toContainText('withdrawn by');
});
