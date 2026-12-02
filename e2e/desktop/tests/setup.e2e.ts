import { test } from '@e2e-dev/desktop';
import { expect } from 'e2e';
import { medianColor, readPng } from '../harness/pixels.ts';
import { openSetupCard } from './screens.ts';
import { appWindow, GOAL_FIELD, maybeShot } from './support.ts';

// The setup card: what the composer shows for a folder that is not set up (Repository, Target branch, Changes land as,
// Agents, and the buttons Cancel and Set Up). The card appears only for a folder the user PICKS in the macOS Open panel:
// `openSetupCard` drives that panel (the copy's own window) and picks the `unset` fixture. See screens.ts.

test('a project that is not set up shows the setup card with its four rows and Set Up', { tags: ['setup'] }, async ({ app, screen, desktop }) => {
  await openSetupCard(app, screen, desktop);
  const win = appWindow(screen);
  await maybeShot(app, 'setup-card');
  for (const row of ['Repository', 'Target branch', 'Changes land as', 'Agents']) await expect(win.getByText(row, { exact: true })).toBeVisible();
  await expect(win.getByText(/Repository: e2e-fixtures\/unset/)).toBeVisible();
  await expect(win.getByRole('button', 'Set Up')).toBeEnabled();
  await expect(win.getByRole('button', 'Cancel')).toBeEnabled();
});

test('the setup card offers both agents, on, as toggles', { tags: ['setup'] }, async ({ app, screen, desktop }) => {
  await openSetupCard(app, screen, desktop);
  const win = appWindow(screen);
  for (const agent of ['Claude Code', 'Codex']) {
    const toggle = win.getByRole('switch', agent);
    await expect(toggle).toBeVisible();
    await expect(toggle).toBeChecked();
  }
  await win.getByRole('switch', 'Codex').tap();
  await expect(win.getByRole('switch', 'Codex')).not.toBeChecked();
  await expect(win.getByRole('switch', 'Claude Code')).toBeChecked();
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

// known-red until PR #331 (the setup card's hand-drawn menus and buttons) is merged: then remove the tag.
test('Target branch and Changes land as are system pop-up buttons, with their value', { tags: ['setup', 'known-red'] }, async ({ app, screen, desktop }) => {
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
// known-red until PR #331 is merged: then remove the tag.
test('Set Up is drawn by the system: in a background window it is not a fixed blue', { tags: ['setup', 'known-red'] }, async ({ app, screen, desktop }) => {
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
