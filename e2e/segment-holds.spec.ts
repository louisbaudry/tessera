/**
 * Segment holds in a real browser (issue #173, `v1-spec.md` §7.15): a vendor on a grant opens a
 * segment, and the owner, staff of the tenant, sees the row in use by them and cannot open it;
 * once the vendor leaves it, it opens for the owner, and the vendor then sees it in use by
 * "someone else", never the owner's address; and a grid left with a segment open releases it. The rules are tested through the API; this holds
 * the editor's claim, release and poll together.
 */
import { expect, test } from '@playwright/test';

import { account, EDITOR_SETTLE_MS, makeProject, signIn } from './editor.js';
import { call, inviteVendor } from './vendors.js';

// The rows learn of another's hold by a poll every 10 s (HOLD_POLL_MS).
const POLLED = { timeout: 15_000 };

test('a segment open in one editor is in use for the other, and opens once left', async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  await signIn(page);
  await makeProject(page, 'e2e-holds');
  const who = 'holds-vendor';
  const { context, vendor } = await inviteVendor(page, browser, who);
  const { id } = await call<{ id: number }>(vendor, 'GET', '/api/me');
  await call(page, 'PUT', `/api/projects/e2e-holds/revisers/${id}`);

  // The vendor opens the first segment from their feed.
  await vendor.goto('/#/');
  await vendor.reload();
  await vendor
    .getByRole('region', { name: 'Projects to revise' })
    .getByRole('link', { name: 'e2e-holds' })
    .click();
  await vendor.getByRole('link', { name: 'prose-short.docx' }).click();
  await vendor.getByRole('rowgroup').focus();
  await vendor.keyboard.press('ArrowDown');
  await vendor.keyboard.press('Enter');
  await expect(vendor.locator('.row.active')).toHaveCount(1);

  // The owner sees who has it, and clicking it opens nothing.
  await page.goto('/#/p/e2e-holds');
  await page.getByRole('link', { name: 'prose-short.docx' }).click();
  const first = page.locator('.row:not(.head)').first();
  await expect(first.getByText(`In use by ${who}@example.test`)).toBeVisible(POLLED);
  await first.locator('.cell.target').click();
  await expect(page.locator('.row.active')).toHaveCount(0);
  await expect(
    page.getByRole('status').filter({ hasText: 'Segment 1 is open in' }),
  ).toHaveText(
    `Segment 1 is open in the editor of ${who}@example.test. It opens for you once they leave it.`,
  );

  // The vendor leaves it; the owner's next poll frees the row, and it opens.
  await vendor.keyboard.press('Escape');
  await expect(vendor.locator('.row.active')).toHaveCount(0);
  await expect(first.getByText(/^In use by/)).toHaveCount(0, POLLED);
  await first.locator('.cell.target').click();
  await expect(page.locator('.row.active')).toHaveCount(1);
  await page.waitForTimeout(EDITOR_SETTLE_MS);

  // Now the vendor is told only that someone else has it.
  const theirs = vendor.locator('.row:not(.head)').first();
  await expect(theirs.getByText('In use by someone else')).toBeVisible(POLLED);
  await expect(vendor.getByText(account().email)).toHaveCount(0);

  // The owner leaves the file with the segment still open: the grid that held it releases it.
  await page.goto('/#/p/e2e-holds');
  await expect(theirs.getByText(/^In use by/)).toHaveCount(0, POLLED);
  await context.close();
});
