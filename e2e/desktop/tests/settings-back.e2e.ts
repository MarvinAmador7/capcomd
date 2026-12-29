import { test } from '@e2e-dev/desktop';
import { expect } from 'e2e';
import { appWindow, openConnected, type AppFixture, type DesktopFixture, type Screen } from './support.ts';

// Rune has a single surface. Its pointer hit test is exercised by
// settings_history_accepts_pointer_at_centers in rune/src/tests.rs.
const title = (screen: Screen) => screen.getByTestId('settings-title');

/** Open Settings, then Accounts, then General: Back has somewhere to go, and Forward has not. */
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
  const forward = (await screen.getByTestId('forward').boundingBox())!;
  const page = (await screen.getByTestId('settings-content').boundingBox())!;
  const heading = (await title(screen).boundingBox())!;
  expect(back.width).toBeGreaterThan(20);
  expect(forward.width).toBeGreaterThan(20);
  expect(back.x + back.width).toBeLessThanOrEqual(forward.x);
  // The navigation capsule now sits above the scrolling page beside its title.
  expect(back.x).toBeGreaterThanOrEqual(page.x);
  expect(forward.x + forward.width).toBeLessThanOrEqual(heading.x);
  expect(back.y + back.height).toBeLessThanOrEqual(page.y);
  expect(forward.y + forward.height).toBeLessThanOrEqual(page.y);
});

test('Back and Forward traverse the Settings pages', { tags: ['settings'] }, async ({ app, screen, desktop }) => {
  await openSettingsWithHistory(app, screen, desktop);
  await screen.getByTestId('back').tap();
  await expect(title(screen)).toContainText('Accounts');
  await screen.getByTestId('forward').tap();
  await expect(title(screen)).toContainText('General');
});

test('⌘[ and ⌘] go back and forward', { tags: ['settings'] }, async ({ app, screen, desktop }) => {
  await openSettingsWithHistory(app, screen, desktop);
  await desktop.keyboard.press('Meta+[');
  await expect(title(screen)).toContainText('Accounts');
  await desktop.keyboard.press('Meta+]');
  await expect(title(screen)).toContainText('General');
});
