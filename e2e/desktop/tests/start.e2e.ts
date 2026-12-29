import { test } from '@e2e-dev/desktop';
import { expect } from 'e2e';
import { spawnSync } from 'node:child_process';
import { readState } from '../harness/state.ts';
import { appWindow, GOAL_FIELD, maybeShot, openConnected } from './support.ts';

// The owner's report (2026-12-04): "stuck loading doesn't say much", "not working when hit enter". A start can take many
// seconds (the daemon creates the run), and the composer showed a spinner that said nothing. Now the conversation opens at once, with the message and the agent thinking (2026-12-26:
// how capcomd starts an agent is not something to read).
//
// The slow start is a REAL one against the throwaway daemon: the daemon's processes are stopped (SIGSTOP) while Start is
// pressed, so the request sits unanswered exactly as a busy daemon's would, and continued (SIGCONT) afterwards. The test
// always continues them, whatever the assertions say, and `down` checks nothing is left.
// Start is sent with Return, as the owner did (it is enabled once the goal branch row has its answer: Return before that is ignored).

/** The daemon's process and its `serve` child (the wrapper the harness started, and the bun that holds the API socket). */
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

test('a start opens the conversation at once, says when it is slow, and keeps the goal', { tags: ['composer', 'start'] }, async ({ app, screen, desktop }) => {
  await openConnected(app, screen, { project: 'plain' });
  const win = appWindow(screen);
  const goal = win.getByRole('textbox', GOAL_FIELD);
  await goal.fill('say hello');
  // The goal branch row asks the daemon about the goal first (Start waits for the answer): stop the daemon after that.
  await expect(win.getByRole('button', 'Start the project')).toBeEnabled();
  const pids = daemonPids();
  signal(pids, 'SIGSTOP');
  try {
    await desktop.keyboard.press('Enter');
    // At once: the message, and the agent at it. There is no Start button to press again.
    await expect(win.getByText('say hello').first()).toBeVisible();
    await expect(win.getByRole('status', 'Thinking')).toBeVisible();
    await expect(win.getByRole('button', 'Start the project')).toHaveCount(0);
    // A few seconds on, a line says it is still going, and that the message is safe.
    await expect(win.getByText(/^This is taking longer than usual\./)).toBeVisible({ timeout: 15_000 });
    await maybeShot(app, 'slow-start');
  } finally {
    signal(pids, 'SIGCONT');
  }
  // The daemon answers (it made the run): the line goes.
  await expect(win.getByText(/^This is taking longer than usual\./)).toHaveCount(0, { timeout: 30_000 });
});
