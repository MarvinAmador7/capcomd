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
  await maybeShot(app, `settings-${page.toLowerCase()}`);
  await expect(screen.getByTestId('settings-title')).toContainText(page);
  expect(await settings.isClosed()).toBe(false);
});
