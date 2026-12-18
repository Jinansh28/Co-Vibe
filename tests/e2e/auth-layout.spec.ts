import { expect, test } from '@playwright/test';

test('desktop authentication uses the keyboard switcher and retains the email', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.getByText('Real-time collaboration', { exact: true })).toBeVisible();
  const email = page.getByLabel('Email Address');
  await email.fill('developer@example.invalid');
  await page.getByRole('tab', { name: 'Sign In' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Sign Up' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(email).toBeFocused();
  await expect(email).toHaveValue('developer@example.invalid');
  await expect(page.getByRole('button', { name: 'Create Account' })).toBeInViewport();
});

test('mobile keeps the password and action reachable when the viewport shrinks', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByText('Real-time collaboration', { exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Sign In' })).toBeInViewport();
  await page.getByRole('tab', { name: 'Sign Up' }).click();
  await page.getByLabel('Email Address').fill('developer@example.invalid');
  const password = page.getByLabel('Password', { exact: true });
  await password.focus();
  await page.setViewportSize({ width: 320, height: 320 });
  await expect(password).toBeFocused();
  await expect(password).toBeInViewport({ ratio: 1 });
  const submit = page.getByRole('button', { name: 'Create Account' });
  await submit.scrollIntoViewIfNeeded();
  await expect(submit).toBeInViewport({ ratio: 1 });
  await submit.click();
  await expect(page.getByRole('alert')).toHaveText('Enter your password.');
  await expect(password).toBeFocused();
  const screen = page.getByRole('main');
  expect(await screen.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});
