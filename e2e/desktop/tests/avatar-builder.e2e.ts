import { test } from '@e2e-dev/desktop';
import { expect } from 'e2e';
import { openAvatarStudio } from './screens.ts';
import { appWindow, maybeShot, openConnected } from './support.ts';

test('Avatar Studio switches shapes, looks, and faces without crashing', { tags: ['avatar-builder'] }, async ({ app, screen }) => {
  await openAvatarStudio(app, screen);
  const win = appWindow(screen);

  for (const shape of ['squircle', 'hexagon', 'heart', 'cat'] as const) {
    await win.getByTestId(`avatar-shape-${shape}`).tap();
  }
  await maybeShot(app, 'avatar-builder-style');

  await win.getByTestId('avatar-tab-look').tap();
  await win.getByTestId('avatar-mode-flat').tap();
  await win.getByTestId('avatar-color-coral').tap();
  await win.getByTestId('avatar-mode-skin').tap();
  await win.getByTestId('avatar-skin-adularia-moon').tap();
  await maybeShot(app, 'avatar-builder-surface');

  await win.getByTestId('avatar-tab-face').tap();
  await win.getByTestId('avatar-eyes-capsule').tap();
  await win.getByTestId('avatar-builder-done').tap();
  await expect(win.getByTestId('team-customize-avatar')).toBeVisible();
});

test('Settings › General › Bot Avatars switches global default mode', { tags: ['avatar-builder', 'settings'] }, async ({ app, screen, desktop }) => {
  await openConnected(app, screen);
  const main = appWindow(screen);
  const settings = await desktop.waitForWindow(() => main.getByRole('button', 'Settings').tap());
  await screen.getByTestId('settings-page-general').tap();

  for (const mode of ['flat', 'skin'] as const) {
    await screen.getByTestId(`settings-avatar-mode-${mode}`).tap();
  }
  await maybeShot(app, 'settings-bot-avatars');
  expect(await settings.isClosed()).toBe(false);
});
