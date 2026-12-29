import { test } from '@e2e-dev/desktop';
import { expect } from 'e2e';
import { appWindow, maybeShot, openConnected } from './support.ts';

// The Settings window carries accessibility identifiers (`settings-page-<name>`, `settings-title`): the model for the
// rest of the app.
const PAGES = ['capcomd', 'General', 'Notifications', 'Interface', 'Shortcuts', 'New Threads', 'Accounts', 'This Mac', 'Docker', 'Cloud', 'About'];

test.for(PAGES)('Settings opens the %s page without a crash', { tags: ['settings'] }, async (page, { app, screen, desktop }) => {
  const id = page.toLowerCase().replaceAll(' ', '-');
  await openConnected(app, screen);
  const main = appWindow(screen);
  const settings = await desktop.waitForWindow(() => main.getByRole('button', 'Settings').tap());
  // `screen` now reads the Settings window (the active one).
  await screen.getByTestId(`settings-page-${id}`).tap();
  await expect(screen.getByTestId('settings-title')).toContainText(page);
  if (page === 'General') {
    const nav = (await screen.getByTestId('settings-page-general').boundingBox())!;
    const title = (await screen.getByTestId('settings-title').boundingBox())!;
    const content = (await screen.getByTestId('settings-content').boundingBox())!;
    expect(Math.abs(nav.height - 32)).toBeLessThanOrEqual(1);
    expect(title.x).toBeGreaterThan(nav.x + nav.width);
    expect(title.y + title.height).toBeLessThanOrEqual(content.y);
    await expect(screen.getByRole('switch', 'Open at login')).toBeDisabled(); // only the installed app may
  }
  if (page === 'Notifications') {
    // An isolated launch must never ask macOS for notification permission.
    await expect(screen.getByTestId('notify-approvals')).toBeDisabled();
    await expect(screen.getByTestId('notify-approvals')).toBeChecked();
    await screen.getByTestId('badge').tap();
    await expect(screen.getByTestId('badge')).not.toBeChecked();
    await screen.getByTestId('badge').tap();
  }
  if (page === 'capcomd') await expect(screen.getByText('capcomd is running')).toBeVisible();
  if (page === 'New Threads') await expect(screen.getByRole('radio', 'This Mac')).toBeVisible();
  if (page === 'This Mac') await expect(screen.getByRole('radio', 'Full access')).toBeChecked();
  if (page === 'Cloud') await screen.getByTestId('cloud-connect').waitFor();
  await maybeShot(app, `settings-${id}`);
  expect(await settings.isClosed()).toBe(false);
});

test('Settings search leads to one setting, and a choice is made in its menu', { tags: ['settings'] }, async ({ app, screen, desktop }) => {
  await openConnected(app, screen);
  await desktop.waitForWindow(() => appWindow(screen).getByRole('button', 'Settings').tap());
  await screen.getByTestId('settings-query').fill('spending');
  await screen.getByTestId('found-capped').tap();
  await expect(screen.getByTestId('settings-title')).toContainText('General');
  await screen.getByTestId('capped').tap();
  await screen.getByTestId('cap').tap();
  await screen.getByTestId('cap-50').tap();
  await expect(screen.getByTestId('cap')).toHaveValue('$50');
  await screen.getByTestId('capped').tap();
  await expect(screen.getByTestId('cap')).toHaveCount(0);
});
