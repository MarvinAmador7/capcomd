import { test } from '@e2e-dev/desktop';
import { expect } from 'e2e';
import { openAccounts } from './screens.ts';
import { maybeShot } from './support.ts';

// Settings › Accounts: one row per AI (its logins in one summary line, one Log In… button), the places behind a "Places N"
// disclosure that starts closed. This Mac's login is not capcomd's to manage: no button, "Uses your Mac's own login".
const AIS = [['claude', 'Claude Code'], ['codex', 'Codex']] as const;
const MAC = "Uses your Mac's own login";

test('Accounts shows one row per AI with one login button each, and Places closed', { tags: ['settings', 'accounts'] }, async ({ app, screen, desktop }) => {
  await openAccounts(app, screen, desktop);
  for (const [id, name] of AIS) {
    await expect(screen.getByTestId(`accounts-summary-${id}`)).toHaveCount(1);
    // One button for the AI, whichever place it acts on ("Log in to Codex on Cloud", "… again").
    await expect(screen.getByRole('button', new RegExp(`^Log in to ${name} on `))).toHaveCount(1);
    await expect(screen.getByTestId(`accounts-places-${id}`)).toHaveCount(1);
  }
  // Closed: no place is listed, and the old names are gone from the page.
  await expect(screen.getByText(MAC)).toHaveCount(0);
  await expect(screen.getByText('This Mac', { exact: true })).toHaveCount(0);
  for (const old of ['Local', 'Local Docker', 'Local · Docker']) await expect(screen.getByText(old, { exact: true })).toHaveCount(0);
  await maybeShot(app, 'accounts-closed');
});

test('Places opens under an AI; This Mac has no button and says it uses the Mac\'s own login', { tags: ['settings', 'accounts'] }, async ({ app, screen, desktop }) => {
  await openAccounts(app, screen, desktop);
  await screen.getByTestId('accounts-places-claude').tap();
  await expect(screen.getByText('This Mac', { exact: true })).toHaveCount(1);
  await expect(screen.getByText(MAC)).toHaveCount(1);
  await expect(screen.getByText('Isolated (Docker)', { exact: true })).toHaveCount(1);
  await expect(screen.getByRole('button', /^Log in to Claude Code on This Mac/)).toHaveCount(0);
  // The other places keep their own button, beside the row's.
  await expect(screen.getByRole('button', /^Log in to Claude Code on Isolated \(Docker\)/).first()).toBeVisible();
  for (const old of ['Local', 'Local Docker', 'Local · Docker']) await expect(screen.getByText(old, { exact: true })).toHaveCount(0);
  // Codex's places stay closed: one disclosure does not open another.
  await expect(screen.getByRole('button', /^Log in to Codex on /)).toHaveCount(1);
  await maybeShot(app, 'accounts-places-open');
  // And it closes again.
  await screen.getByTestId('accounts-places-claude').tap();
  await expect(screen.getByText(MAC)).toHaveCount(0);
});
