import { test } from '@e2e-dev/desktop';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'e2e';
import { resetFixtures, setFxLogin } from '../harness/daemon.ts';
import { medianColor, readPng } from '../harness/pixels.ts';
import { readState } from '../harness/state.ts';
import { openSetupCard, pickUnset } from './screens.ts';
import { appWindow, GOAL_FIELD, maybeShot, projects } from './support.ts';

// The setup card: what the composer shows for a folder that is not set up (Repository, Target branch, Changes land as,
// Agents, and the buttons Cancel and Set Up). The card appears only for a folder the user PICKS in the macOS Open panel:
// `openSetupCard` drives that panel (the copy's own window) and picks the `unset` fixture. See screens.ts.

test('Choose Project Folder applies defaults and returns to the composer without a setup form', { tags: ['setup'] }, async ({ app, screen, desktop }) => {
  const session = readState()!.sessionDir;
  resetFixtures(session);
  setFxLogin(session, true);
  try {
    await pickUnset(app, screen, desktop);
    const win = appWindow(screen);
    const folder = join(projects.unset, '.capcomd');
    await expect.poll(() => existsSync(join(folder, 'profiles', 'fx-worker.yaml'))).toBe(true);
    const config = JSON.parse(readFileSync(join(folder, 'config.json'), 'utf8'));
    expect(config.env.CAPCOMD_MERGE_TARGET).toBe('main');
    expect(config.driver.maxRunBudget).toBe('usd=5');
    await win.getByRole('textbox', GOAL_FIELD).fill('Add a README');
    await expect(win.getByRole('button', 'Start the project')).toBeEnabled();
    await expect(win.getByRole('button', 'Set Up')).toHaveCount(0);
    await expect(win.getByText('Spend cap', { exact: true })).toHaveCount(0);
    await maybeShot(app, 'auto-setup');
    await win.getByRole('textbox', GOAL_FIELD).fill('');
  } finally {
    resetFixtures(session);
  }
});

test('Refresh logins updates fx on the open card and keeps manual agent choices', { tags: ['setup'] }, async ({ app, screen, desktop }) => {
  const session = readState()!.sessionDir;
  await openSetupCard(app, screen, desktop);
  const win = appWindow(screen);
  await expect(win.getByRole('switch', 'fx')).toBeDisabled();
  await win.getByRole('switch', 'Codex').tap();
  setFxLogin(session, true);
  try {
    await win.getByRole('button', 'Refresh logins').tap();
    await expect(win.getByRole('switch', 'fx')).toBeEnabled();
    await expect(win.getByRole('switch', 'Codex')).not.toBeChecked();
    await maybeShot(app, 'refreshed-logins');
  } finally {
    setFxLogin(session, false);
  }
});

test('Set Up with Options shows the setup card with its four rows and Set Up', { tags: ['setup'] }, async ({ app, screen, desktop }) => {
  await openSetupCard(app, screen, desktop);
  const win = appWindow(screen);
  await maybeShot(app, 'setup-card');
  for (const row of ['Repository', 'Target branch', 'Changes land as', 'Agents']) await expect(win.getByText(row, { exact: true })).toBeVisible();
  await expect(win.getByText(/Repository: e2e-fixtures\/unset/)).toBeVisible();
  await expect(win.getByRole('button', 'Set Up')).toBeEnabled();
  await expect(win.getByRole('button', 'Cancel')).toBeEnabled();
});

test('the setup card offers three agents as toggles: Claude Code and Codex on, fx off until it has a login', { tags: ['setup'] }, async ({ app, screen, desktop }) => {
  await openSetupCard(app, screen, desktop);
  const win = appWindow(screen);
  await maybeShot(app, 'setup-card-agents');
  for (const agent of ['Claude Code', 'Codex']) {
    const toggle = win.getByRole('switch', agent);
    await expect(toggle).toBeVisible();
    await expect(toggle).toBeChecked();
  }
  // fx is offered like the other two, but the throwaway daemon has no login for it: off, and it can't be chosen.
  const fx = win.getByRole('switch', 'fx');
  await expect(fx).toBeVisible();
  await expect(fx).not.toBeChecked();
  await expect(fx).toBeDisabled();
  await win.getByRole('switch', 'Codex').tap();
  await expect(win.getByRole('switch', 'Codex')).not.toBeChecked();
  await expect(win.getByRole('switch', 'Claude Code')).toBeChecked();
  await expect(win.getByRole('button', 'Set Up')).toBeEnabled();
});

// With fx logged in on the daemon (its plan login: `capcomd auth login fx`; here the throwaway daemon's own ledger) the
// daemon suggests it, like the other two, and it can be switched off.
test('with an fx login the setup card has fx on, and it can be switched off', { tags: ['setup'] }, async ({ app, screen, desktop }) => {
  const session = readState()!.sessionDir;
  setFxLogin(session, true);
  try {
    await openSetupCard(app, screen, desktop);
    const win = appWindow(screen);
    for (const agent of ['Claude Code', 'Codex', 'fx']) {
      const toggle = win.getByRole('switch', agent);
      await expect(toggle).toBeVisible();
      await expect(toggle).toBeChecked();
      await expect(toggle).toBeEnabled();
    }
    await maybeShot(app, 'setup-card-fx-on');
    await win.getByRole('switch', 'fx').tap();
    await expect(win.getByRole('switch', 'fx')).not.toBeChecked();
    await expect(win.getByRole('switch', 'Claude Code')).toBeChecked();
  } finally {
    setFxLogin(session, false);
  }
});

test('Cancel closes the setup card and gives the composer back', { tags: ['setup'] }, async ({ app, screen, desktop }) => {
  await openSetupCard(app, screen, desktop);
  const win = appWindow(screen);
  await win.getByRole('button', 'Cancel').tap();
  await expect(win.getByRole('button', 'Set Up')).toHaveCount(0);
  await expect(win.getByRole('textbox', GOAL_FIELD)).toBeVisible();
});

// ── system controls (PR #331; the owner's report on 0.15.0-beta.1: Set Up was a fixed blue on a Graphite Mac) ──
//
// What the accessibility tree can and cannot tell apart (printed on 0.15.0-beta.1 and on #331; README, "Setup card"):
//   Target branch / Changes land as   main: role `button` (a SwiftUI Menu drawn by hand)   #331: role `combobox` with a value
//   Set Up, Cancel, Log In…           `button` in both     Claude Code / Codex   `switch` in both (no difference)
// So the pop-ups are checked by role; the buttons and toggles only by their pixels (next test) and by `run --accent`.

test('Target branch and Changes land as are system pop-up buttons, with their value', { tags: ['setup'] }, async ({ app, screen, desktop }) => {
  await openSetupCard(app, screen, desktop);
  const win = appWindow(screen);
  // A system pop-up button (a menu-style Picker) is a `combobox` whose value is the choice. A hand-drawn Menu is a plain `button`.
  const branch = win.getByRole('combobox', /^Target branch/);
  await expect(branch).toHaveCount(1);
  await expect(branch).toHaveValue('main');
  const land = win.getByRole('combobox', /^Changes land as/);
  await expect(land).toHaveCount(1);
  await expect(land).toHaveValue(/^Pushes to main$/);
});

// A background window draws system controls inactive (grey), and a hand-drawn blue stays blue: so in this run (the copy is
// never brought to the front) the system prominent button is NOT the old fixed blue (#0A84FF-ish) and the hand-drawn one is.
// This does not judge the accent (that needs the app in front: `run --accent`): it tells the drawn button from the system's.
test('Set Up is drawn by the system: in a background window it is not a fixed blue', { tags: ['setup'] }, async ({ app, screen, desktop }) => {
  await openSetupCard(app, screen, desktop);
  const win = appWindow(screen);
  const [winBox, box] = [(await win.boundingBox())!, (await win.getByRole('button', 'Set Up').boundingBox())!];
  const png = readPng(await app.screenshot('set-up-button'));
  const scale = png.width / winBox.width;
  const [r, g, b] = medianColor(png, { x: (box.x - winBox.x) * scale, y: (box.y - winBox.y) * scale, width: box.width * scale, height: box.height * scale });
  const blueness = b - Math.max(r, g);
  expect(blueness, `Set Up's fill is rgb(${r},${g},${b}): a fixed blue (blue channel ${blueness} above the others)`).toBeLessThan(60);
});

// Return presses the default button when the goal field is not being typed in (`defaultKey: !focused`): Set Up is the default action.
test('Return activates Set Up, the default action', { tags: ['setup'] }, async ({ app, screen, desktop }) => {
  await openSetupCard(app, screen, desktop);
  const win = appWindow(screen);
  await desktop.keyboard.press('Enter');
  // The card goes away when the folder is set up (or shows the daemon's refusal under a row: either way it was pressed).
  await expect(win.getByRole('button', 'Set Up')).toHaveCount(0);
});

// Set Up with fx chosen writes its worker into the project's own profiles (the daemon's POST /v1/projects, on the real fixture
// folder, which the test puts back).
test('Set Up with fx chosen writes an fx worker profile', { tags: ['setup'] }, async ({ app, screen, desktop }) => {
  const session = readState()!.sessionDir;
  resetFixtures(session); // an earlier test may have set the folder up
  setFxLogin(session, true);
  try {
    await openSetupCard(app, screen, desktop);
    const win = appWindow(screen);
    await expect(win.getByRole('switch', 'fx')).toBeChecked();
    await win.getByRole('button', 'Set Up').tap();
    await expect(win.getByRole('button', 'Set Up')).toHaveCount(0);
    const profile = join(projects.unset, '.capcomd', 'profiles', 'fx-worker.yaml');
    await expect.poll(() => existsSync(profile)).toBe(true);
    expect(readFileSync(profile, 'utf8')).toMatch(/provider: fx/);
  } finally {
    setFxLogin(session, false);
    resetFixtures(session); // the folder is a set-up project now: the next test needs the unset one again
  }
});
