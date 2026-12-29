import { test } from '@e2e-dev/desktop';
import { expect } from 'e2e';
import { appWindow, GOAL_FIELD, maybeShot, openConnected, type DesktopFixture } from './support.ts';

// Rune exposes an accessibility text field. Send individual logical key events
// because the driver's pressSequentially requires an AppKit field editor.
async function typeKeys(desktop: DesktopFixture, text: string) {
  for (const key of text) await desktop.keyboard.press(key === ' ' ? 'Space' : key);
}

// The owner's report (2026-12-02): Shift+Return in the goal field submitted, so there was no way to type a line break.
test('Shift+Return adds a line break in the goal field and does not submit', { tags: ['composer'] }, async ({ app, screen, desktop }) => {
  await openConnected(app, screen);
  const goal = appWindow(screen).getByRole('textbox', GOAL_FIELD);
  await goal.fill('first line');
  await desktop.keyboard.press('Shift+Enter'); // not bound to the goal locator: a submit changes the active window
  // The line break must appear. On the bug the app submits instead: the field disappears behind the folder panel, an
  // "Open" window of the app, and this wait times out (the failure screenshot shows the panel).
  await expect(goal).toHaveValue('first line\n');
  await typeKeys(desktop, 'second line');
  await maybeShot(app, 'after-shift-return');
  await expect(goal).toHaveValue('first line\nsecond line');
});

test('Option+Return adds a line break in the goal field', { tags: ['composer'] }, async ({ app, screen, desktop }) => {
  await openConnected(app, screen);
  const goal = appWindow(screen).getByRole('textbox', GOAL_FIELD);
  await goal.fill('first line');
  await goal.press('Alt+Enter');
  await typeKeys(desktop, 'second line');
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
    await typeKeys(desktop, line);
  }
  await expect(goal).toHaveValue('one\ntwo\nthree\nfour');
  const after = (await goal.boundingBox())!.height;
  expect(after).toBeGreaterThan(before);
});

// A pasted prompt is mostly wrapped text with few line breaks: the box stops growing and scrolls, above its own controls.
test('a long pasted prompt stays inside the goal box', { tags: ['composer'] }, async ({ app, screen }) => {
  await openConnected(app, screen, { project: 'plain' });
  const win = appWindow(screen);
  const goal = win.getByRole('textbox', GOAL_FIELD);
  const add = win.getByTestId('add');
  await expect(win.getByTestId('branch')).toHaveValue('main');
  const top = (await add.boundingBox())!.y;
  const prompt = `Continue this work.\n\n${'A long paragraph that wraps over many lines in the goal box. '.repeat(24)}`;
  await goal.fill(prompt);
  await expect(goal).toHaveValue(prompt);
  await maybeShot(app, 'long-prompt');
  // The controls keep their place at the bottom of the window, and still work. The position accessibility reports
  // trails what is drawn for a moment after a paste this long.
  await expect.poll(async () => Math.abs((await add.boundingBox())!.y - top), { timeout: 3_000 }).toBeLessThanOrEqual(1);
  await expect(win.getByTestId('start')).toBeEnabled();
});

// Return alone still sends: the goal is submitted, never a line break. The throwaway daemon has no GitHub login, so the app
// answers with its reason under the project chips (a refusal is a send that reached the app's start path).
test('Return without Shift still sends the goal', { tags: ['composer'] }, async ({ app, screen, desktop }) => {
  await openConnected(app, screen, { project: 'plain' });
  const win = appWindow(screen);
  const goal = win.getByRole('textbox', GOAL_FIELD);
  await goal.fill('say hello');
  await expect(win.getByTestId('branch')).toHaveValue('main');
  await expect(goal).toHaveValue('say hello');
  await desktop.keyboard.press('Enter');
  await win.getByTestId('thread-menu').waitFor({ timeout: 30_000 });
  await expect(win.getByRole('button', /^say hello$/).first()).toBeVisible();
});
