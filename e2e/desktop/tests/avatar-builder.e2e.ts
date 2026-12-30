import { test } from '@e2e-dev/desktop';
import { expect } from 'e2e';
import { openAvatarStudio } from './screens.ts';
import { appWindow, maybeShot, openConnected } from './support.ts';

test('Avatar Studio switches collections, surfaces, and traits without crashing', { tags: ['avatar-builder'] }, async ({ app, screen }) => {
  await openAvatarStudio(app, screen);
  const win = appWindow(screen);

  // Switch across all 4 collections in Style tab
  for (const col of ['sculpted', 'geometric', 'aura', 'pixel'] as const) {
    await win.getByTestId(`avatar-collection-${col}`).tap();
  }
  await maybeShot(app, 'avatar-builder-style');

  // Open Surface tab and switch finish & texture
  await win.getByTestId('avatar-tab-surface').tap();
  await win.getByTestId('avatar-finish-metallic').tap();
  await win.getByTestId('avatar-texture-brushed').tap();
  await maybeShot(app, 'avatar-builder-surface');

  // Open Traits tab and close Studio cleanly
  await win.getByTestId('avatar-tab-traits').tap();
  await win.getByTestId('avatar-builder-done').tap();
  await expect(win.getByTestId('team-customize-avatar')).toBeVisible();
});

test('Settings › General › Bot Avatars switches global default collection', { tags: ['avatar-builder', 'settings'] }, async ({ app, screen, desktop }) => {
  await openConnected(app, screen);
  const main = appWindow(screen);
  const settings = await desktop.waitForWindow(() => main.getByRole('button', 'Settings').tap());
  await screen.getByTestId('settings-page-general').tap();

  for (const col of ['sculpted', 'geometric', 'aura', 'pixel'] as const) {
    await screen.getByTestId(`settings-avatar-collection-${col}`).tap();
  }
  await maybeShot(app, 'settings-bot-avatars');
  expect(await settings.isClosed()).toBe(false);
});
