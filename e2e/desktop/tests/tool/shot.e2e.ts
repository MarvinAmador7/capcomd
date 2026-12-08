import { test } from '@e2e-dev/desktop';
import { writeFileSync } from 'node:fs';
import { modelChip, openAccounts, openSetupCard } from '../screens.ts';
import { appWindow, openConnected } from '../support.ts';

// `bun run e2e:desktop shot [screen]`: not a test, a tool (tag `tool`, never in a suite run). Launches the test copy at a
// screen and writes one screenshot and the accessibility tree for the harness to print.
//   home (default) | sidebar | project:<plain|apple|unset> | settings
//   settings:accounts (Settings on Accounts) | settings:accounts-places (the same, Claude Code's Places open)
//   setup-card (the `unset` fixture picked in the Open panel) | model-menu (the model chip opened)
const spec = process.env.E2E_SHOT ?? 'home';
const out = process.env.E2E_SHOT_OUT ?? '';

test(`shot ${spec}`, { tags: ['tool'] }, async ({ app, screen, desktop }) => {
  const project = spec.startsWith('project:') ? (spec.slice('project:'.length) as 'plain' | 'apple' | 'unset') : undefined;
  if (spec === 'setup-card') await openSetupCard(app, screen, desktop);
  else {
    await openConnected(app, screen, { project });
    if (project) { /* the app launched on it */ } else if (spec === 'settings:accounts' || spec === 'settings:accounts-places') {
      await openAccounts(app, screen, desktop);
      if (spec.endsWith('-places')) { await screen.getByTestId('accounts-places-claude').tap(); await screen.getByText('This Mac', { exact: true }).waitFor(); }
    } else if (spec === 'settings') await desktop.waitForWindow(() => appWindow(screen).getByRole('button', 'Settings').tap());
    else if (spec === 'sidebar') await appWindow(screen).getByRole('button', 'Show the sidebar').tap();
    else if (spec === 'model-menu') await modelChip(screen).tap();
    else if (spec !== 'home') throw new Error(`unknown screen "${spec}": home, sidebar, project:<name>, settings, settings:accounts, settings:accounts-places, setup-card or model-menu`);
  }
  const screenshot = await app.screenshot(spec.replace(/\W+/g, '-'));
  const tree = await screen.tree();
  if (out) writeFileSync(out, JSON.stringify({ screen: spec, screenshot, tree }));
});
