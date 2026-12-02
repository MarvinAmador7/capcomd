import { test } from '@e2e-dev/desktop';
import { writeFileSync } from 'node:fs';
import { appWindow, openConnected } from '../support.ts';

// `bun run e2e:desktop shot [screen]`: not a test, a tool (tag `tool`, never in a suite run). Launches the test copy at a
// screen and writes one screenshot and the accessibility tree for the harness to print.
//   home (default) | sidebar | project:<plain|apple|unset> | settings
const spec = process.env.E2E_SHOT ?? 'home';
const out = process.env.E2E_SHOT_OUT ?? '';

test(`shot ${spec}`, { tags: ['tool'] }, async ({ app, screen, desktop }) => {
  const project = spec.startsWith('project:') ? (spec.slice('project:'.length) as 'plain' | 'apple' | 'unset') : undefined;
  await openConnected(app, screen, { project });
  if (project) { /* the app launched on it */ } else if (spec === 'settings') await desktop.waitForWindow(() => appWindow(screen).getByRole('button', 'Settings').tap());
  else if (spec === 'sidebar') await appWindow(screen).getByRole('button', 'Show the sidebar').tap();
  else if (spec !== 'home') throw new Error(`unknown screen "${spec}": home, sidebar, project:<name> or settings`);
  const screenshot = await app.screenshot(spec.replace(/\W+/g, '-'));
  const tree = await screen.tree();
  if (out) writeFileSync(out, JSON.stringify({ screen: spec, screenshot, tree }));
});
