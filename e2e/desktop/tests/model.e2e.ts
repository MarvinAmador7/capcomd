import { test } from '@e2e-dev/desktop';
import { expect } from 'e2e';
import { effortControl, modelChip } from './screens.ts';
import { appWindow, maybeShot, openConnected, type Screen } from './support.ts';

// The model menu (the chip by Start): the throwaway daemon has a Claude Code driver (Auto + five levels = six choices, the
// longest list but fx's) and a Codex driver (four), see harness/daemon.ts. The owner's report on 0.15.0-beta.1: Claude's six
// segments ran past the menu's right edge.
//
// What "inside the menu" means here. The menu's own group frame is no help: the accessibility frame of the group GROWS with
// its overflowing content (on 0.15.0-beta.1 it is 371 pt wide while the visible card is 340 pt). The model rows are laid out to
// the card's inner width, so the Effort control must lie between the left and right edges of the rows: that is the check. The
// screenshot (`--shots`) shows the card itself.
const TOLERANCE = 1; // points: the rounding of a frame

async function rowsExtent(screen: Screen) {
  const rows = appWindow(screen).getByRole('group', 'Planner model').getByRole('button');
  const n = await rows.count();
  expect(n).toBeGreaterThan(0);
  let left = Infinity, right = -Infinity;
  for (let i = 0; i < n; i++) {
    const b = (await rows.nth(i).boundingBox())!;
    left = Math.min(left, b.x); right = Math.max(right, b.x + b.width);
  }
  return { left, right };
}

async function expectEffortInsideMenu(screen: Screen) {
  const { role, locator } = await effortControl(screen);
  const [box, rows] = [(await locator.boundingBox())!, await rowsExtent(screen)];
  expect(box).not.toBeNull();
  const detail = `Effort ${role} spans x ${box.x.toFixed(1)}..${(box.x + box.width).toFixed(1)}, the menu's rows ${rows.left.toFixed(1)}..${rows.right.toFixed(1)}`;
  expect(box.x, `${detail}: its left edge is outside`).toBeGreaterThanOrEqual(rows.left - TOLERANCE);
  expect(box.x + box.width, `${detail}: its right edge is outside the menu`).toBeLessThanOrEqual(rows.right + TOLERANCE);
}

test('the model menu is available and offers Claude Code and Codex with an Effort control', { tags: ['model'] }, async ({ app, screen }) => {
  await openConnected(app, screen);
  const chip = modelChip(screen);
  await expect(chip).toBeEnabled();
  await chip.tap();
  const menu = appWindow(screen).getByRole('group', 'Planner model');
  await expect(menu.getByRole('heading', 'Claude Code')).toBeVisible();
  await expect(menu.getByRole('heading', 'Codex')).toBeVisible();
  await effortControl(screen);
});

// Claude Code: Auto, Low, Medium, High, Extra high, Max.
// known-red until PR #333 (the Effort row falls back to a pop-up when its segments do not fit) is merged: then remove the tag.
test("Claude Code's Effort control (six choices) fits inside the model menu", { tags: ['model', 'known-red'] }, async ({ app, screen }) => {
  await openConnected(app, screen);
  await modelChip(screen).tap();
  const { role, locator } = await effortControl(screen);
  if (role === 'radiogroup') await expect(locator.getByRole('radio')).toHaveCount(6);
  await maybeShot(app, 'effort-claude');
  await expectEffortInsideMenu(screen);
});

// Whatever form the control takes, all six choices are there to pick (a pop-up that fits must still list every level).
test("Claude Code's Effort control lists Auto, Low, Medium, High, Extra high and Max", { tags: ['model'] }, async ({ app, screen }) => {
  await openConnected(app, screen);
  const win = appWindow(screen);
  await modelChip(screen).tap();
  const { role, locator } = await effortControl(screen);
  const levels = ['Auto', 'Low', 'Medium', 'High', 'Extra high', 'Max'];
  if (role === 'radiogroup') {
    for (const l of levels) await expect(locator.getByRole('radio', l)).toBeVisible();
    return;
  }
  await locator.tap();
  for (const l of levels) await expect(win.getByRole('menuitem', new RegExp(`^${l}$`))).toBeVisible();
  await maybeShot(app, 'effort-claude-popup');
  await win.getByRole('menuitem', /^High$/).tap(); // close it on the choice it had
});

test("Claude Code's Effort control can pick Max, whatever form it takes", { tags: ['model'] }, async ({ app, screen }) => {
  await openConnected(app, screen);
  const win = appWindow(screen);
  await modelChip(screen).tap();
  const { role, locator } = await effortControl(screen);
  // The menu stays open after an Effort pick, and the chip is behind it: read the choice back from the control.
  if (role === 'radiogroup') {
    await locator.getByRole('radio', 'Max').tap();
    await expect(locator.getByRole('radio', 'Max')).toBeChecked();
  } else {
    await locator.tap();
    await win.getByRole('menuitem', /^Max$/).tap();
    await expect(win.getByRole(role as never, /Effort/).first()).toHaveValue(/Max/);
  }
});

// Codex: Minimal, Low, Medium, High (no Auto).
test("Codex's Effort control (four choices) fits inside the model menu", { tags: ['model'] }, async ({ app, screen }) => {
  await openConnected(app, screen);
  const win = appWindow(screen);
  await modelChip(screen).tap();
  await win.getByRole('button', /^GPT-5\.6/).tap(); // picking a model closes the menu
  await expect(modelChip(screen)).toHaveAccessibleName(/Codex/);
  await modelChip(screen).tap();
  const { role, locator } = await effortControl(screen);
  if (role === 'radiogroup') await expect(locator.getByRole('radio')).toHaveCount(4);
  await maybeShot(app, 'effort-codex');
  await expectEffortInsideMenu(screen);
});
