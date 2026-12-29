import { test } from '@e2e-dev/desktop';
import { expect } from 'e2e';
import { modelChip } from './screens.ts';
import { appWindow, maybeShot, openConnected } from './support.ts';

// The place is one switch (the owner, 2026-12-26): a press turns Local (This Mac for an Apple project) into Cloud and back.
// The Rust tests cover turning it with a boxd key (the throwaway daemon has none) and its right-click menu (the driver has no
// right-click).
test('the place is one switch, in line with the model button', { tags: ['place'] }, async ({ app, screen }) => {
  await openConnected(app, screen, { project: 'apple' });
  const place = appWindow(screen).getByTestId('place');
  await expect(place).toHaveValue(/^(This Mac|Isolated)$/);
  const [switched, model] = [(await place.boundingBox())!, (await modelChip(screen).boundingBox())!];
  expect(Math.abs(switched.height - model.height)).toBeLessThanOrEqual(1); // points: the rounding of a frame
  expect(Math.abs(switched.y - model.y)).toBeLessThanOrEqual(1);
  await maybeShot(app, 'place-switch');
});

test('turning to Cloud without a boxd key opens Settings on Accounts', { tags: ['place', 'settings'] }, async ({ app, screen, desktop }) => {
  await openConnected(app, screen, { project: 'plain' });
  const place = appWindow(screen).getByTestId('place');
  await expect(place).toHaveValue(/^(Local|Isolated)$/);
  // Docker is off here: if it is the default, the first press gives way to this Mac.
  if (await place.getAttribute('value') === 'Isolated') await place.tap();
  await expect(place).toHaveValue('Local');
  const settings = await desktop.waitForWindow(() => place.tap());
  expect(await settings.title()).toMatch(/settings/i);
  await expect(screen.getByTestId('settings-title')).toContainText('Accounts');
  await maybeShot(app, 'cloud-opens-accounts');
});
