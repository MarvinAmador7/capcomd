import { test } from '@e2e-dev/desktop';
import { expect } from 'e2e';
import { appWindow, maybeShot, openConnected } from './support.ts';

// The Settings window carries accessibility identifiers (`settings-page-<name>`, `settings-title`): the model for the
// rest of the app.
const PAGES = ['General', 'Notifications', 'Interface', 'Shortcuts', 'Runs', 'Accounts', 'About'];

test.for(PAGES)('Settings opens the %s page without a crash', { tags: ['settings'] }, async (page, { app, screen, desktop }) => {
  await openConnected(app, screen);
  const main = appWindow(screen);
  const settings = await desktop.waitForWindow(() => main.getByRole('button', 'Settings').tap());
  // `screen` now reads the Settings window (the active one).
  await screen.getByTestId(`settings-page-${page.toLowerCase()}`).tap();
  await expect(screen.getByTestId('settings-title')).toContainText(page);
  if (page === 'General') {
    const nav = (await screen.getByTestId('settings-page-general').boundingBox())!;
    const title = (await screen.getByTestId('settings-title').boundingBox())!;
    const content = (await screen.getByTestId('settings-content').boundingBox())!;
    expect(Math.abs(nav.height - 28)).toBeLessThanOrEqual(1);
    expect(title.x).toBeGreaterThan(nav.x + nav.width);
    expect(title.y + title.height).toBeLessThanOrEqual(content.y);
    await expect(screen.getByRole('switch', 'Start capcomd when I log in')).toBeVisible();
  }
  if (page === 'Notifications') {
    // An isolated launch must never ask macOS for notification permission.
    await expect(screen.getByTestId('notify-approvals')).toBeDisabled();
    await screen.getByTestId('badge').tap();
    await expect(screen.getByTestId('badge')).toBeChecked();
    await screen.getByTestId('badge').tap();
  }
  if (page === 'Runs') {
    await screen.getByTestId('refresh-sandboxes/docker').waitFor();
    await expect(screen.getByText('Isolated (Docker)', { exact: true })).toBeVisible();
  }
  if (page === 'Accounts') await screen.getByTestId('cloud-check').waitFor();
  await maybeShot(app, `settings-${page.toLowerCase()}`);
  expect(await settings.isClosed()).toBe(false);
});
