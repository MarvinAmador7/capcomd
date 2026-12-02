import { test } from '@e2e-dev/desktop';
import { expect } from 'e2e';
import { appWindow, GOAL_FIELD, maybeShot, openConnected } from './support.ts';

// The owner's report (2026-12-02): Shift+Return in the goal field submitted, so there was no way to type a line break.
test('Shift+Return adds a line break in the goal field and does not submit', { tags: ['composer'] }, async ({ app, screen, desktop }) => {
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

test('Shift+Return breaks the line at the caret, not only at the end', { tags: ['composer'] }, async ({ app, screen, desktop }) => {
  await openConnected(app, screen);
  const goal = appWindow(screen).getByRole('textbox', GOAL_FIELD);
  await goal.fill('ab');
  await desktop.keyboard.press('ArrowLeft');
  await desktop.keyboard.press('Shift+Enter');
  await expect(goal).toHaveValue('a\nb');
});

test('the goal field grows with each line break', { tags: ['composer'] }, async ({ app, screen, desktop }) => {
  await openConnected(app, screen);
  const goal = appWindow(screen).getByRole('textbox', GOAL_FIELD);
  await goal.fill('one');
  const before = (await goal.boundingBox())!.height;
  for (const line of ['two', 'three', 'four']) {
    await desktop.keyboard.press('Shift+Enter');
    await goal.pressSequentially(line);
  }
  await expect(goal).toHaveValue('one\ntwo\nthree\nfour');
  const after = (await goal.boundingBox())!.height;
  expect(after).toBeGreaterThan(before);
});

// Return alone still sends: the goal is submitted, never a line break. The throwaway daemon has no GitHub login, so the app
// answers with its reason under the project chips (a refusal is a send that reached the app's start path).
test('Return without Shift still sends the goal', { tags: ['composer'] }, async ({ app, screen, desktop }) => {
  await openConnected(app, screen, { project: 'plain' });
  const win = appWindow(screen);
  const goal = win.getByRole('textbox', GOAL_FIELD);
  const reason = win.getByText(/GitHub: no login/);
  await goal.fill('say hello');
  await expect(reason).toHaveCount(0); // nothing was sent yet
  await desktop.keyboard.press('Enter');
  await expect(reason).toBeVisible();
  await expect(goal).toHaveValue('say hello'); // and no line break was left behind
});

// Needs a driver (the model menu lists the driver's models and effort levels): the throwaway daemon has none.
test('the model menu lists all six effort levels without overflowing', { tags: ['composer'], skip: true }, async () => {
  // SKIPPED: no driver on the throwaway daemon, so the model menu has nothing to list. Wire a fake driver, then write it.
});
