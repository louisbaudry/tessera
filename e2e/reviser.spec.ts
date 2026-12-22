/**
 * A reviser on a grant in a real browser (issue #447, `v1-spec.md` §7.12): the owner makes a
 * roster vendor a project's reviser from the project page, the vendor finds the project in
 * their feed, opens it and gets the revise key (refused here on a segment not confirmed, which
 * proves the key and the route reach each other), and the owner withdraws it. The rules are
 * tested through the API; this holds the screens together.
 */
import { expect, test } from '@playwright/test';

import { makeProject, signIn } from './editor.js';
import { call, inviteVendor } from './vendors.js';

test('the owner makes a vendor a reviser, who opens the project from their feed and revises', async ({
  page,
  browser,
}) => {
  await signIn(page);
  await makeProject(page, 'e2e-reviser');
  const { context, vendor } = await inviteVendor(page, browser, 'reviser-vendor');
  const { id } = await call<{ id: number }>(vendor, 'GET', '/api/me');

  // The owner gives the scope from the project page.
  await page.goto('/#/p/e2e-reviser');
  const revisers = page.getByRole('region', { name: 'Revisers' });
  await expect(revisers.getByText('No vendor revises this project.')).toBeVisible();
  await revisers.getByLabel('Vendor').selectOption(String(id));
  await revisers.getByRole('button', { name: 'Make reviser' }).click();
  const withdraw = revisers.getByRole('button', { name: /^Withdraw .* reviser access$/ });
  await expect(withdraw).toBeVisible();

  // The vendor finds it in their feed, beside the jobs, and opens its file. They are on their
  // home already, so a reload reads the feed again (a hash `goto` to the same page would not).
  await vendor.goto('/#/');
  await vendor.reload();
  const toRevise = vendor.getByRole('region', { name: 'Projects to revise' });
  await toRevise.getByRole('link', { name: 'e2e-reviser' }).click();
  await vendor.getByRole('link', { name: 'prose-short.docx' }).click();
  await expect(vendor.getByRole('rowgroup')).toBeVisible();

  // The revise key is theirs: the server answers it, here refusing a segment nobody confirmed.
  await vendor.getByRole('rowgroup').focus();
  await vendor.keyboard.press('ArrowDown');
  await vendor.keyboard.press('Control+Shift+Enter');
  await expect(vendor.locator('.grid > [role="alert"]')).toHaveText(
    /^Segment 1: Not revised: segment \d+ is not confirmed$/,
  );

  // Withdrawn, the project leaves the vendor's feed.
  await withdraw.click();
  await expect(revisers.getByText('No vendor revises this project.')).toBeVisible();
  await vendor.goto('/#/');
  await vendor.reload();
  await expect(vendor.getByText('None planned')).toBeVisible();
  await expect(vendor.getByRole('region', { name: 'Projects to revise' })).toHaveCount(0);
  await context.close();
});
