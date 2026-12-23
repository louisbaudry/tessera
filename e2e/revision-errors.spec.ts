/**
 * Revision errors in a real browser (issue #449, `v1-spec.md` §7.14): an error recorded on the
 * segment under the cursor from the editor's panel, kept by the server across a reload, and
 * withdrawn; then the admin's scoring form on the Vendors screen. The freeze at sign-off and the
 * score are tested through the API and in node; this holds the panel and the form together.
 */
import { expect, test } from '@playwright/test';

import { openEditor, signIn } from './editor.js';

test('a reviser records an error in a segment, and withdraws it', async ({ page }) => {
  await openEditor(page, 'e2e-errors');
  await page.getByRole('rowgroup').focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('.row.cursor')).toHaveAttribute('aria-rowindex', '2');

  await page.getByLabel('Revision errors').check();
  const panel = page.getByRole('region', { name: 'Revision errors' });
  await expect(panel.getByText('No revision error recorded in this file.')).toBeVisible();
  await expect(panel.getByText('Record an error in segment 1:')).toBeVisible();
  await panel.getByLabel('Category').selectOption('accuracy');
  await panel.getByLabel('Severity').selectOption('major');
  await panel.getByLabel('Note').fill('the date is wrong');
  await panel.getByRole('button', { name: 'Record error' }).click();
  await expect(panel.getByRole('listitem')).toHaveText(
    /^Segment 1 Accuracy, major — the date is wrong Withdraw$/,
  );
  await expect(panel.getByLabel('Note')).toHaveValue('');

  // The error is the server's: a reload lists it again.
  await page.reload();
  await page.getByLabel('Revision errors').check();
  await expect(panel.getByRole('listitem')).toHaveCount(1);
  await panel
    .getByRole('button', { name: 'Withdraw the accuracy error in segment 1' })
    .click();
  await expect(panel.getByText('No revision error recorded in this file.')).toBeVisible();
});

test('the admin sets the weights and the pass mark the revision score is read under', async ({
  page,
}) => {
  await signIn(page);
  await page.goto('/#/vendors');
  const form = page.getByRole('region', { name: 'Revision score' });
  await expect(form.getByLabel('Minor')).toHaveValue('1');
  await expect(form.getByLabel('Major')).toHaveValue('5');
  await expect(form.getByLabel('Critical')).toHaveValue('10');

  // A weight below the one under it is refused before anything is sent.
  await form.getByLabel('Major').fill('0');
  await expect(form.getByRole('button', { name: 'Save' })).toBeDisabled();
  await form.getByLabel('Major').fill('4');
  await form.getByLabel(/^Pass mark/).fill('8');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByRole('status')).toHaveText('Saved.');

  await page.reload();
  await expect(form.getByLabel('Major')).toHaveValue('4');
  await expect(form.getByLabel(/^Pass mark/)).toHaveValue('8');
});
