/**
 * Helpers the vendor tests share: a JSON request made with the session a page holds, and a vendor
 * invited through the Vendors screen and signed up in a browser context of their own.
 */
import { expect, type Browser, type Page } from '@playwright/test';

/** A JSON request from the page, with the session that page holds. */
export function call<T>(
  page: Page,
  method: string,
  url: string,
  body?: unknown,
): Promise<T> {
  return page.evaluate(
    async ({ method, url, body }) => {
      const res = await fetch(url, {
        method,
        headers: {
          authorization: `Bearer ${localStorage.getItem('cat-tool.session')}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${await res.text()}`);
      return (await res.json()) as T;
    },
    { method, url, body },
  );
}

/** Invites a vendor through the Vendors screen and signs them up in a page of their own. */
export async function inviteVendor(page: Page, browser: Browser, who: string) {
  await page.goto('/#/vendors');
  await page.getByLabel('Email').fill(`${who}@example.test`);
  await page.getByRole('button', { name: 'Create link' }).click();
  const link = await page.getByRole('textbox', { name: 'Invitation link' }).inputValue();
  const context = await browser.newContext();
  const vendor = await context.newPage();
  await vendor.goto(link);
  await vendor.getByLabel('Password', { exact: true }).fill(`${who}-password`);
  await vendor.getByLabel('Repeat the password').fill(`${who}-password`);
  await vendor.getByRole('button', { name: 'Set password and join' }).click();
  await expect(vendor.getByText('None planned')).toBeVisible();
  return { context, vendor };
}
