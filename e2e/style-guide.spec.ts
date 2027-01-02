/**
 * A project's style guide in a real browser (issue #148, `translation-engine-spec.md` D44):
 * the owner writes it in the editor's Resources panel, and a vendor on a grant reads the
 * version in force there, read-only. The store and the routes are tested through the API;
 * this holds the panel's form and the grantee's view together.
 */
import { expect, test } from '@playwright/test';

import { makeProject, signIn } from './editor.js';
import { call, inviteVendor } from './vendors.js';

test('the owner saves a style guide and a vendor on a grant reads it', async ({
  page,
  browser,
}) => {
  test.setTimeout(60_000);
  await signIn(page);
  await makeProject(page, 'e2e-style-guide');
  await page.getByRole('link', { name: 'prose-short.docx' }).click();
  await page.getByLabel('Resources', { exact: true }).check();

  const panel = page.getByRole('region', { name: 'Style guide' });
  await expect(panel.getByText('No style guide yet.')).toBeVisible();
  const save = panel.getByRole('button', { name: 'Save style guide' });
  await expect(save).toBeDisabled();
  await panel
    .getByLabel(/Rules for tone/)
    .fill('Use the formal address.\nKeep product names in English.');
  await save.click();
  await expect(panel.getByText(/^Version \d+, saved /)).toBeVisible();
  await expect(save).toBeDisabled();

  const who = 'style-guide-vendor';
  const { context, vendor } = await inviteVendor(page, browser, who);
  const { id } = await call<{ id: number }>(vendor, 'GET', '/api/me');
  await call(page, 'PUT', `/api/projects/e2e-style-guide/revisers/${id}`);

  await vendor.goto('/#/');
  await vendor.reload();
  await vendor
    .getByRole('region', { name: 'Projects to revise' })
    .getByRole('link', { name: 'e2e-style-guide' })
    .click();
  await vendor.getByRole('link', { name: 'prose-short.docx' }).click();
  await vendor.getByLabel('Resources', { exact: true }).check();
  const theirs = vendor.getByRole('region', { name: 'Style guide' });
  await expect(
    theirs.getByText('Use the formal address.', { exact: false }),
  ).toBeVisible();
  await expect(theirs.getByRole('textbox')).toHaveCount(0);
  await expect(theirs.getByRole('button')).toHaveCount(0);
  await context.close();
});
