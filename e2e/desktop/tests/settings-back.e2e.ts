import { test } from '@e2e-dev/desktop';
import { expect } from 'e2e';
import { appWindow, openConnected, type AppFixture, type DesktopFixture, type Screen } from './support.ts';

// Rune has a single surface. Its pointer hit test is exercised by
// settings_history_accepts_pointer_at_centers in rune/src/tests.rs.
const title = (screen: Screen) => screen.getByTestId('settings-title');

/** Open Settings, then Accounts, then General: Back has somewhere to go. */
async function openSettingsWithHistory(app: AppFixture, screen: Screen, desktop: DesktopFixture) {
  await openConnected(app, screen);
  await desktop.waitForWindow(() => appWindow(screen).getByRole('button', 'Settings').tap());
  await screen.getByTestId('settings-page-accounts').tap();
  await expect(title(screen)).toContainText('Accounts');
  await screen.getByTestId('settings-page-general').tap();
  await expect(title(screen)).toContainText('General');
}

test('Settings toolbar controls have distinct, unobstructed frames', { tags: ['settings'] }, async ({ app, screen, desktop }) => {
  await openSettingsWithHistory(app, screen, desktop);
  const back = (await screen.getByTestId('back').boundingBox())!;
  const page = (await screen.getByTestId('settings-content').boundingBox())!;
  const heading = (await title(screen).boundingBox())!;
  expect(back.width).toBeGreaterThan(20);
  // Back sits above the scrolling page beside its title.
  expect(back.x).toBeGreaterThanOrEqual(page.x);
  expect(back.x + back.width).toBeLessThanOrEqual(heading.x);
  expect(back.y + back.height).toBeLessThanOrEqual(page.y);
});

test('Back returns to the page before', { tags: ['settings'] }, async ({ app, screen, desktop }) => {
  await openSettingsWithHistory(app, screen, desktop);
  await screen.getByTestId('back').tap();
  await expect(title(screen)).toContainText('Accounts');
});

test('⌘[ and ⌘] go back and forward', { tags: ['settings'] }, async ({ app, screen, desktop }) => {
  await openSettingsWithHistory(app, screen, desktop);
  await desktop.keyboard.press('Meta+[');
  await expect(title(screen)).toContainText('Accounts');
  await desktop.keyboard.press('Meta+]');
  await expect(title(screen)).toContainText('General');
});
