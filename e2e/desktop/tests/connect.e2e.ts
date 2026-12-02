import { test } from '@e2e-dev/desktop';
import { expect } from 'e2e';
import { appWindow, GOAL_FIELD, maybeShot, openConnected } from './support.ts';

test('first launch connects with the harness token and shows the composer, with no Keychain wait', { tags: ['connect', 'smoke'] }, async ({ app, screen }) => {
  await openConnected(app, screen);
  await maybeShot(app, 'connected');
  const win = appWindow(screen);
  await expect(win.getByRole('textbox', GOAL_FIELD)).toBeVisible();
  // The harness hands the token over as a file: an app that still waits for the Keychain would prompt the maintainer.
  await expect(win.getByText(/Waiting for Keychain/)).toBeHidden();
});

test('quit and relaunch keeps working', { tags: ['connect', 'smoke'] }, async ({ app, screen }) => {
  await openConnected(app, screen);
  await app.restart();
  await expect(appWindow(screen).getByRole('textbox', GOAL_FIELD)).toBeVisible();
});
