import { test } from '@e2e-dev/desktop';
import { expect } from 'e2e';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { sessionPaths } from '../harness/paths.ts';
import { appWindow, maybeShot, openConnected, projects } from './support.ts';

const ROOT = join(import.meta.dirname, '../../..');
/** Run a little of capcomd on the test daemon's own files, as an agent's page would land there. */
const inside = (code: string) => execFileSync('bun', ['-e', `import * as A from ${JSON.stringify(join(ROOT, 'src/artifacts/service.ts'))};\n${code}\nprocess.exit(0)`], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, CAPCOMD_HOME: sessionPaths().data } }).trim();
const page = () => inside(`const a = await A.make({ runId: 'run-e2e', agentId: 'agt-e2e', agent: 'Selene', project: ${JSON.stringify(projects.plain)} }, { name: 'Open deals', files: [{ path: 'page.html', text: '<!doctype html><title>Open deals</title><h1>Open deals</h1><p>Orbit rollout</p>' }] }); console.log(a.id);`).split('\n').at(-1)!;

// Nothing here reaches Cloudflare: this daemon has no stand-in for it, so a key is never given.
test('Sharing a page asks for Cloudflare first, and what was typed is still there', { tags: ['share'] }, async ({ app, screen }) => {
  const id = page();
  try {
    await openConnected(app, screen, { project: 'plain' });
    const main = appWindow(screen);
    await main.getByRole('button', /^Artifacts/).tap();
    await main.getByTestId(`library-${id}`).tap();
    await main.getByTestId('artifact-share').tap();
    await expect(main.getByTestId('share-go')).toBeDisabled();
    await main.getByTestId('share-email').fill('ana@atlas.test');
    await maybeShot(app, 'share-typed');
    await main.getByTestId('share-go').tap();
    await expect(main.getByTestId('share-cloudflare')).toBeVisible(); // never pressed: it opens the browser
    await maybeShot(app, 'share-connect');
    await main.getByTestId('share-later').tap();
    await expect(main.getByTestId('share-email')).toHaveValue('ana@atlas.test');
  } finally {
    inside(`await A.drop(${JSON.stringify(id)})`);
  }
});
