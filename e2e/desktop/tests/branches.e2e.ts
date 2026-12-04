import { test } from '@e2e-dev/desktop';
import { expect } from 'e2e';
import { spawnSync } from 'node:child_process';
import { readState } from '../harness/state.ts';
import { appWindow, branchesLine, deskCommand, deskState, GOAL_FIELD, maybeShot, openConnected, rememberProject, resetDeskControl } from './support.ts';

// The owner's report (2026-12-04): "If I reopen capcomd the branches load, but if I remove the selected folder and open it again
// it gets stuck again": the base chip stayed on "Pick a branch" with a spinner, and its menu on "Reading the branches…", for good.
//
// Picking a folder goes through the macOS folder panel, which logical input cannot reach: the app's debug control picks it
// (`folder <path>`, as Choose Project Folder… would). Removing it is the chip's own × (an accessibility press).

const READ = /branches true reading false base (?!-)\S+/; // the row is shown, nothing is being read, a base is chosen

test('the base chip shows the branches again after the folder is removed and picked again', { tags: ['composer'] }, async ({ app, screen }) => {
  await openConnected(app, screen, { project: 'plain' });
  const win = appWindow(screen);
  await expect.poll(branchesLine).toMatch(READ);
  // Opening Home asks the daemon what it can do and then looks at the branches once more (a trailing sync, which would
  // hide the bug if the folder were removed before it ran): wait until the run options (the model chip) are in.
  await expect.poll(deskState).toMatch(/home shown .* chip "Claude Code"/);
  await maybeShot(app, 'branches-first');
  const folder = /new repo (\S+) /.exec(branchesLine())![1]; // as the app spells it: the same string must come back

  // The folder chip's ×: back to the default project, no branch row.
  await win.getByRole('button', /Remove/).first().click();
  await expect.poll(branchesLine).toMatch(/branches false/);

  // The same folder again: the branches are asked for again (the stuck app asked nothing and spun).
  deskCommand(`folder ${folder}`);
  await expect.poll(branchesLine, { timeout: 15_000 }).toMatch(READ);
  await maybeShot(app, 'branches-again');
});

// The second hole: capcomd was not answering when the app opened (it was starting, or busy), so the app could not tell what the
// daemon could do. The base chip then stayed on "Pick a branch" with a spinner. The daemon's processes are stopped (SIGSTOP)
// while the app opens and continued afterwards, always, whatever the assertions say; `down` checks nothing is left.
const daemonPids = (): number[] => {
  const s = readState();
  if (!s) throw new Error('no e2e session');
  const kids = spawnSync('pgrep', ['-P', String(s.pid)], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).map(Number);
  return [s.pid, ...kids];
};
const signal = (pids: number[], sig: 'SIGSTOP' | 'SIGCONT') =>
  pids.forEach((p) => {
    try {
      process.kill(p, sig);
    } catch {
      /* gone */
    }
  });

test('a daemon that is not answering when the app opens still ends with the branches read', { tags: ['composer'] }, async ({ app, screen }) => {
  rememberProject('plain');
  resetDeskControl();
  const pids = daemonPids();
  signal(pids, 'SIGSTOP');
  try {
    await app.open(); // the app is up and asking a daemon that cannot answer
    // Long enough for its first reads (the health read waits 10 s) to give up: this is the one place the suite waits on a
    // clock, because the fault IS a duration (nothing on screen says "the read failed").
    await new Promise((done) => setTimeout(done, 12_000));
  } finally {
    signal(pids, 'SIGCONT');
  }
  await appWindow(screen).getByRole('textbox', GOAL_FIELD).waitFor({ timeout: 30_000 });
  await expect.poll(branchesLine, { timeout: 30_000 }).toMatch(READ);
  await maybeShot(app, 'branches-after-a-late-daemon');
});

// The owner's report (2026-12-04): typing "I need to" showed "→ feat/i-need-to" next to the base branch: a name made from a half-typed
// goal ("it generates lame names"). The row now says "named when you start" and the app asks the daemon nothing about the goal while
// it is typed; the daemon names the branch from the whole goal when the run starts (`resolveGoalBranch`), unless the person typed one.
test('typing the goal does not name the branch: the row says it is named when you start', { tags: ['composer'] }, async ({ app, screen }) => {
  await openConnected(app, screen, { project: 'plain' });
  const win = appWindow(screen);
  await expect.poll(branchesLine).toMatch(READ);
  await win.getByRole('textbox', GOAL_FIELD).fill('I need to');
  // The old suggestion arrived 400 ms after the last keystroke plus the daemon's answer: wait past it (the fault is a delay, so
  // this one wait is on a clock; the positive assertions below are on the tree).
  await new Promise((done) => setTimeout(done, 1500));
  expect(branchesLine()).toMatch(/goalBranch - /);
  const chip = win.getByRole('button', 'Goal branch');
  await expect(chip).toBeVisible();
  await expect(chip).toHaveValue('named when you start');
  await maybeShot(app, 'branch-named-when-you-start');
});
