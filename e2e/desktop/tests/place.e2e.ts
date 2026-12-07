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

// The Apple badge hangs 3 pt past This Mac's edge in a 2 pt ring (Theme.Composer2); Cloud must start past it with room to spare
// (the owner's screenshot, 2026-12-07: the ring sat on the Cloud capsule). The badge is decoration, so the check is the gap
// between the two buttons: segment gap 2 + overhang 3 + ring 2 + clearance 4.
test('This Mac leaves room for its Apple badge before Cloud', { tags: ['place'] }, async ({ app, screen }) => {
  await openConnected(app, screen, { project: 'apple' });
  const where = appWindow(screen).getByRole('group', 'Where it runs');
  const [local, cloud] = [(await where.getByRole('button', 'This Mac').boundingBox())!, (await where.getByRole('button', 'Cloud').boundingBox())!];
  const gap = cloud.x - (local.x + local.width);
  expect(gap).toBeGreaterThanOrEqual(11 - 1); // points; 1 is the rounding of a frame
  await maybeShot(app, 'place-badge-room');
});
