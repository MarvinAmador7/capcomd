import { test } from '@e2e-dev/desktop';
import { expect } from 'e2e';
import { appWindow, maybeShot, openConnected } from './support.ts';

test('the place switch shows Local and Cloud', { tags: ['place'] }, async ({ app, screen }) => {
  await openConnected(app, screen);
  await maybeShot(app, 'place-switch');
  const where = appWindow(screen).getByRole('group', 'Where it runs');
  await expect(where.getByRole('button', 'Local')).toBeVisible();
  await expect(where.getByRole('button', 'Cloud')).toBeVisible();
});

test('the Local menu offers Worktree and Isolated, and Isolated says why it is unavailable', { tags: ['place'] }, async ({ app, screen }) => {
  await openConnected(app, screen);
  const where = appWindow(screen).getByRole('group', 'Where it runs');
  await where.getByRole('button', 'Local').tap();
  await maybeShot(app, 'local-menu');
  await expect(where.getByRole('menuitem', /^Worktree/)).toBeEnabled();
  const isolated = where.getByRole('menuitem', /^Isolated/);
  // Docker is off on the throwaway daemon (CAPCOMD_DOCKER_BIN=/usr/bin/false): the item is disabled and says why.
  await expect(isolated).toBeDisabled();
  await expect(isolated).toHaveAccessibleName(/docker isn't running/i);
});

test('Cloud without a boxd key opens Settings on Accounts', { tags: ['place', 'settings'] }, async ({ app, screen, desktop }) => {
  await openConnected(app, screen);
  const where = appWindow(screen).getByRole('group', 'Where it runs');
  const settings = await desktop.waitForWindow(() => where.getByRole('button', 'Cloud').tap());
  expect(await settings.title()).toMatch(/settings/i);
  await expect(screen.getByTestId('settings-title')).toContainText('Accounts');
  await maybeShot(app, 'cloud-opens-accounts');
});
