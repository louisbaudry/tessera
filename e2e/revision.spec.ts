/**
 * The revision step in a real browser (issue #171, `v1-spec.md` §7.12): a confirmed segment
 * marked revised from the row cursor and from the open editor, the mark kept by the server
 * across a reload, a segment not confirmed refused, and an edit that drops the mark. The
 * rules themselves are tested in node and through the API; this holds the key, the badge,
 * the announcement and the progress line together.
 */
import { expect, type Page, test } from '@playwright/test';

import { EDITOR_SETTLE_MS, openEditor } from './editor.js';

const segmentRow = (page: Page, n: number) => page.getByRole('row').nth(n);

/** Types into the open segment and confirms it; the next one opens. */
async function typeAndConfirm(page: Page, text: string): Promise<void> {
  await expect(page.getByRole('textbox', { name: 'Target' })).toBeFocused();
  await page.waitForTimeout(EDITOR_SETTLE_MS);
  await page.keyboard.type(text);
  await page.keyboard.press('Control+Enter');
}

test('a reviser marks confirmed segments, and an edit takes the mark away', async ({
  page,
}) => {
  await openEditor(page, 'e2e-revise');
  const said = page.locator('.grid > [role="status"]');
  const alerted = page.locator('.grid > [role="alert"]');

  await page.getByRole('rowgroup').focus();
  await page.keyboard.press('Enter');
  await typeAndConfirm(page, 'Erster Satz.');
  await typeAndConfirm(page, 'Zweiter Satz.');
  await expect(segmentRow(page, 2).getByRole('img', { name: 'Confirmed' })).toBeVisible();

  // From the row cursor: the mark lands, is said, and the cursor moves to the next
  // confirmed segment not yet revised.
  await page.keyboard.press('Escape');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(page.locator('.row.cursor')).toHaveAttribute('aria-rowindex', '2');
  await page.keyboard.press('Control+Shift+Enter');
  await expect(segmentRow(page, 1).getByRole('img', { name: 'Revised' })).toBeVisible();
  await expect(said).toHaveText('Segment 1 revised.');
  await expect(page.locator('.row.cursor')).toHaveAttribute('aria-rowindex', '3');

  // From the open editor: the same key marks its segment, and with nothing left to revise
  // below, the editor closes.
  await page.keyboard.press('Enter');
  await expect(page.getByRole('textbox', { name: 'Target' })).toBeFocused();
  await page.waitForTimeout(EDITOR_SETTLE_MS);
  await page.keyboard.press('Control+Shift+Enter');
  await expect(segmentRow(page, 2).getByRole('img', { name: 'Revised' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Target' })).toHaveCount(0);
  await expect(page.locator('.progress')).toContainText('2 revised');

  // The marks are the server's: a reload shows them again.
  await page.reload();
  await expect(segmentRow(page, 1).getByRole('img', { name: 'Revised' })).toBeVisible();
  await expect(segmentRow(page, 2).getByRole('img', { name: 'Revised' })).toBeVisible();

  // A segment that is not confirmed is refused, on the page and aloud.
  await page.getByRole('rowgroup').focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('.row.cursor')).toHaveAttribute('aria-rowindex', '4');
  await page.keyboard.press('Control+Shift+Enter');
  await expect(alerted).toHaveText(
    /^Segment 3: Not revised: segment \d+ is not confirmed$/,
  );

  // An edit of a revised segment drops its mark at once: it is not confirmed any more.
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect(page.locator('.row.active')).toHaveAttribute('aria-rowindex', '2');
  await page.waitForTimeout(EDITOR_SETTLE_MS);
  await page.keyboard.type(' Mehr.');
  await page.keyboard.press('Escape');
  await expect(
    segmentRow(page, 1).getByRole('img', { name: 'Translated' }),
  ).toBeVisible();
  await expect(page.locator('.progress')).toContainText('1 revised');
});
