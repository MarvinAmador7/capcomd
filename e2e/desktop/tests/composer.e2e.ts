import { test } from '@e2e-dev/desktop';
import { expect } from 'e2e';
import { appWindow, GOAL_FIELD, maybeShot, openConnected } from './support.ts';

// KNOWN RED: the owner's report (2026-12-02), seen on 0.15.0-beta.1 and still there with PR #329. Shift+Return in the goal
// field SUBMITS: with a project that has no repository it opens the folder panel ("Choose the project's folder.") instead
// of adding a line. Remove the tag when a build under test passes.
test('Shift+Return adds a line break in the goal field and does not submit', { tags: ['composer', 'known-red'] }, async ({ app, screen, desktop }) => {
  await openConnected(app, screen);
  const goal = appWindow(screen).getByRole('textbox', GOAL_FIELD);
  await goal.fill('first line');
  await desktop.keyboard.press('Shift+Enter'); // not bound to the goal locator: a submit changes the active window
  // The line break must appear. On the bug the app submits instead: the field disappears behind the folder panel, an
  // "Open" window of the app, and this wait times out (the failure screenshot shows the panel).
  await expect(goal).toHaveValue('first line\n');
  await goal.pressSequentially('second line');
  await maybeShot(app, 'after-shift-return');
  await expect(goal).toHaveValue('first line\nsecond line');
});

test('Option+Return adds a line break in the goal field', { tags: ['composer'] }, async ({ app, screen }) => {
  await openConnected(app, screen);
  const goal = appWindow(screen).getByRole('textbox', GOAL_FIELD);
  await goal.fill('first line');
  await goal.press('Alt+Enter');
  await goal.pressSequentially('second line');
  await expect(goal).toHaveValue('first line\nsecond line');
});

// Needs a driver (the model menu lists the driver's models and effort levels): the throwaway daemon has none.
test('the model menu lists all six effort levels without overflowing', { tags: ['composer'], skip: true }, async () => {
  // SKIPPED: no driver on the throwaway daemon, so the model menu has nothing to list. Wire a fake driver, then write it.
});
