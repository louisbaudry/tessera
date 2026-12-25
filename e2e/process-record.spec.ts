/**
 * A job's process record in a real browser (issue #335): a job offered, delivered and signed
 * off through the API, then opened from the project screen's Jobs section, read, and downloaded
 * as JSON. What the record holds is tested through the API and in node; this holds the section,
 * the record and the download together.
 */
import { expect, test } from '@playwright/test';

import { makeProject, signIn } from './editor.js';
import { call, inviteVendor } from './vendors.js';

test('staff open a signed-off job’s process record and download it', async ({
  page,
  browser,
}) => {
  await signIn(page);
  await makeProject(page, 'e2e-process');
  const { context, vendor } = await inviteVendor(page, browser, 'process-vendor');
  const me = await call<{ id: number }>(vendor, 'GET', '/api/me');
  await call(page, 'POST', '/api/assignments', {
    project: 'e2e-process',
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
  await call(page, 'POST', `/api/assignments/${job.id}/review`, {});
  await context.close();

  await page.goto('/#/p/e2e-process');
  const jobs = page.getByRole('region', { name: 'Jobs' });
  await jobs.getByRole('button', { name: 'Process record' }).click();
  await expect(
    jobs.getByRole('heading', { level: 3, name: `Process record of job ${job.id}` }),
  ).toBeVisible();
  await expect(
    jobs.getByRole('definition').filter({ hasText: /^process-vendor@example\.test$/ }),
  ).toBeVisible();
  await expect(
    jobs.getByRole('definition').filter({ hasText: 'none accepted' }),
  ).toBeVisible();
  await expect(
    jobs.getByRole('listitem').filter({ hasText: /^Reviewed: / }),
  ).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    jobs.getByRole('button', { name: 'Download (JSON)' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe(
    `process-record-e2e-process-job-${job.id}.json`,
  );
  const record = JSON.parse(
    await (
      await download.createReadStream()
    )
      .toArray()
      .then((c) => Buffer.concat(c).toString()),
  ) as { status: string; assignmentId: number };
  expect(record).toMatchObject({ status: 'reviewed', assignmentId: job.id });
});
