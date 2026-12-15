import { expect, test } from '@playwright/test';

// Every read off this page fails: a project that can't be read is not a project that doesn't exist.
test('a project that cannot be read says so and offers another try', async ({ page, baseURL }) => {
  const origin = new URL(baseURL).origin;
  let attempts = 0;
  await page.route((url) => url.origin !== origin, (route) => { attempts++; return route.abort(); });
  await page.goto('/#base:1');
  await expect(page.getByText('Could not load this project')).toBeVisible({ timeout: 40_000 });
  await expect(page.getByText('This juicebox is empty')).toHaveCount(0);
  const before = attempts;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect.poll(() => attempts).toBeGreaterThan(before);
});
