import { test } from '@e2e-dev/desktop';
import { expect } from 'e2e';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { daemonEnv } from '../harness/daemon.ts';
import { readState } from '../harness/state.ts';
import { appWindow, deskCommand, maybeShot, openConnected, projects } from './support.ts';

// Use the same throwaway run for the CLI writer and the native reader.
test('the run board distinguishes a blocked task, a decision and an exhibit', { tags: ['board'], timeout: 60_000 }, async ({ app, screen }) => {
  const session = readState();
  if (!session) throw new Error('No desktop session');
  const cli = (...args: string[]) => JSON.parse(execFileSync('bun', [join(session.src, 'src/cli/index.ts'), ...args, '--json'], {
    env: daemonEnv(session.sessionDir), cwd: projects.plain, encoding: 'utf8', timeout: 15_000,
  })) as { runId: string };
  const label = 'Review desktop ' + Date.now();
  const { runId } = cli('run', 'new', '--label', label);
  try {
    cli('task', 'plan', runId, '--key', 'plan', '--data', JSON.stringify({ version: 2, tasks: [
      { task: 'wrk-mac', title: 'Check the native run board', workers: ['driver'], outcomes: [{ id: 'screen', expect: 'Read outcomes' }] },
      { task: 'wrk-ship', title: 'Verify the release build', workers: ['driver'], outcomes: [{ id: 'ready', expect: 'Reviewed', requires: ['wrk-mac.screen'] }] },
    ] }));
    cli('task', 'claim', runId, 'wrk-mac', '--key', 'claim');
    cli('task', 'submit', runId, 'wrk-mac', '--key', 'submit', '--epoch', '1', '--data',
      JSON.stringify({ outcome: 'screen', revision: 1, artifact: 'sample.png' }));
    cli('evidence', 'add', 'README.md', '--run-id', runId, '--summary', 'Desktop test exhibit');
    await openConnected(app, screen);
    const win = appWindow(screen);
    await win.getByRole('group', label).getByRole('button', 'Run board').tap();
    await expect(screen.getByText('Needs wrk-mac.screen')).toBeVisible();
    await expect(screen.getByText('Submitted')).toBeVisible();
    await maybeShot(app, 'tasks');
    await screen.getByRole('radio', 'Decisions').tap();
    await expect(screen.getByText('1 pending decision')).toBeVisible();
    await expect(screen.getByText('Verify the release build')).toHaveCount(0);
    await maybeShot(app, 'decisions');
    await screen.getByRole('radio', 'Evidence').tap();
    await expect(screen.getByText('Desktop test exhibit')).toBeVisible();
    await expect(screen.getByText(/^Exhibit$/)).toBeVisible();
    await maybeShot(app, 'evidence');
    await screen.getByRole('button', 'Done').tap();
    await expect(screen.getByRole('button', 'Done')).toHaveCount(0);
    const history = win.getByRole('button', 'Run history');
    const frame = await history.boundingBox();
    if (!frame) throw new Error('No Run history button frame');
    deskCommand('hit @' + Math.round(frame.x + frame.width / 2) + ',' + Math.round(frame.y + frame.height / 2));
    await history.tap();
    await screen.getByRole('textbox', 'Find a run by title or ID').fill(runId);
    await maybeShot(app, 'history');
    await win.getByRole('dialog').getByRole('button', new RegExp(runId)).tap();
    await expect(screen.getByText('Needs wrk-mac.screen')).toBeVisible();
  } finally {
    cli('run', 'archive', runId);
  }
});
