import { chooseFolderInPanel } from './screens.ts';
import { test } from '@e2e-dev/desktop';
import { expect } from 'e2e';
import { spawnSync } from 'node:child_process';
import { readState } from '../harness/state.ts';
import { projects } from './support.ts';
import { appWindow, GOAL_FIELD, maybeShot, openConnected, rememberProject } from './support.ts';

// The owner's report (2026-12-04): "If I reopen capcomd the branches load, but if I remove the selected folder and open it again
// it gets stuck again": the base chip stayed on "Pick a branch" with a spinner, and its menu on "Reading the branches…", for good.
//
// Pick the same known folder twice with the Rune picker.

const READ = /^main$/;

test('the base chip shows the branches again after the folder is removed and picked again', { tags: ['composer'] }, async ({ app, screen, desktop }) => {
  await openConnected(app, screen, { project: 'plain' });
  const win = appWindow(screen);
  await expect(win.getByTestId('branch')).toHaveValue(READ);
  // Opening Home asks the daemon what it can do and then looks at the branches once more (a trailing sync, which would
  // hide the bug if the folder were removed before it ran): wait until the run options (the model chip) are in.
  await expect(win.getByTestId('planner')).toHaveAccessibleName(/Claude Code/);
  await maybeShot(app, 'branches-first');

  // Back to a new project: no branch beside the goal.
  await win.getByTestId('repo').tap();
  await win.getByTestId('project-name').waitFor();
  await desktop.keyboard.press('Enter');
  await expect(win.getByTestId('branch')).toHaveCount(0);
  await expect(win.getByTestId('repo')).toHaveAccessibleName('New project');
  await maybeShot(app, 'no-project');

  // The same folder again: the branches are asked for again (the stuck app asked nothing and spun).
  await chooseFolderInPanel(screen, desktop, 'plain');
  await expect(win.getByTestId('branch')).toHaveValue(READ, { timeout: 15_000 });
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
  await expect(appWindow(screen).getByTestId('branch')).toHaveValue(READ, { timeout: 30_000 });
  await maybeShot(app, 'branches-after-a-late-daemon');
});

// The owner's report (2026-12-04): typing "I need to" showed "→ feat/i-need-to" next to the base branch: a name made from a half-typed
// goal ("it generates lame names"). The branch menu now says "named when you start" and the app asks the daemon nothing about the goal while
// it is typed; the daemon names the branch from the whole goal when the run starts (`resolveGoalBranch`), unless the person typed one.
test('typing the goal does not name the branch: its menu says it is named when you start', { tags: ['composer'] }, async ({ app, screen }) => {
  await openConnected(app, screen, { project: 'plain' });
  const win = appWindow(screen);
  await expect(win.getByTestId('branch')).toHaveValue(READ);
  await win.getByRole('textbox', GOAL_FIELD).fill('I need to');
  // The old suggestion arrived 400 ms after the last keystroke plus the daemon's answer: wait past it (the fault is a delay, so
  // this one wait is on a clock; the positive assertions below are on the tree).
  await new Promise((done) => setTimeout(done, 1500));
  await expect(win.getByTestId('goal-branch')).toHaveCount(0);
  await win.getByTestId('branch').tap();
  const chip = win.getByRole('button', 'Goal branch');
  await expect(chip).toBeVisible();
  await expect(chip).toHaveValue('named when you start');
  await maybeShot(app, 'branch-named-when-you-start');
});

// The owner (2026-12-26): the base branch is a dropdown with a search, chosen with Return or a click, not a page of its own.
test('the base branch is a searchable dropdown: type and Return, or click', { tags: ['composer'] }, async ({ app, screen, desktop }) => {
  const git = (...args: string[]) => {
    const r = spawnSync('git', ['-C', projects.plain, ...args], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
  };
  // Only branches of the remote are offered: runs start from it.
  const made = ['feat/search-me', 'fix/other'].map((b) => `refs/remotes/origin/${b}`);
  for (const ref of made) git('update-ref', ref, 'HEAD');
  try {
    await openConnected(app, screen, { project: 'plain' });
    const win = appWindow(screen);
    await expect(win.getByTestId('branch')).toHaveValue(READ);
    await win.getByTestId('branch').tap();
    await expect(win.getByTestId('branch-query')).toBeVisible();
    await expect(win.getByTestId('branch-2')).toBeVisible();
    await maybeShot(app, 'branch-menu');
    // The search has the keyboard as soon as it opens.
    // One key at a time: the driver's `type` wants an AppKit field (see composer.e2e.ts).
    for (const key of 'search') await desktop.keyboard.press(key);
    await expect(win.getByTestId('branch-1')).toHaveCount(0);
    await desktop.keyboard.press('Enter');
    await expect(win.getByTestId('branch')).toHaveValue('feat/search-me');
    await expect(win.getByTestId('branch-query')).toHaveCount(0);
    await expect(win.getByRole('textbox', GOAL_FIELD)).toHaveValue('');
    await win.getByTestId('branch').tap();
    await win.getByTestId('branch-0').waitFor();
    await win.getByTestId('branch-list').getByText('main', { exact: true }).tap();
    await expect(win.getByTestId('branch')).toHaveValue(READ);
  } finally {
    for (const ref of made) git('update-ref', '-d', ref);
  }
});
