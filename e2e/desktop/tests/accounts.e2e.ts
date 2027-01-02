import { test } from '@e2e-dev/desktop';
import { expect } from 'e2e';
import { openAccounts } from './screens.ts';
import { maybeShot } from './support.ts';

// Settings › Accounts: for each AI, who is signed in on This Mac, Docker and Cloud. This Mac's login is not capcomd's to
// manage, so it has no button.
const AIS = [['claude', 'Claude Code'], ['codex', 'Codex'], ['fx', 'fx']] as const;

test('Accounts shows each AI in each place, with a sign-in button where capcomd keeps the login', { tags: ['settings', 'accounts'] }, async ({ app, screen, desktop }) => {
  await openAccounts(app, screen, desktop);
  for (const [id, name] of AIS) {
    await expect(screen.getByTestId(`login-${id}-host`)).toHaveCount(0);
    for (const [place, label] of [['docker', 'Docker'], ['boxd', 'Cloud']]) await expect(screen.getByTestId(`login-${id}-${place}`)).toHaveAccessibleName(`Sign in to ${name} on ${label}`);
  }
  await maybeShot(app, 'accounts');
});
