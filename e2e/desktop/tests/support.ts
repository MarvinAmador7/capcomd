// Shared by the desktop tests. Rules for a test here:
//  - assert the DESIRED behaviour; a known bug is a test tagged `known-red` (see README), never a weakened assertion;
//  - wait on the accessibility tree (locators, `expect`, `waitFor`), never on a timer: there is no sleep in this suite;
//  - scope every locator to the app's window (`appWindow`), so a key can never be posted into another app's panel;
//  - logical input only (the default): nothing here touches the real keyboard or pointer.
import type { DesktopFixtures } from '@e2e-dev/desktop';
import type { TestFixtures } from 'e2e';

import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TEST_BUNDLE_ID, SESSION_DIR } from '../harness/paths.ts';

export type Screen = TestFixtures['screen'];
export type DesktopFixture = DesktopFixtures['desktop'];
export type AppFixture = TestFixtures['app'];
/** The fixture projects' folders, from the harness (E2E_PROJECTS_JSON). */
export const projects = JSON.parse(process.env.E2E_PROJECTS_JSON ?? '{}') as { plain: string; apple: string; unset: string };
/** `run --shots`: keep a screenshot of every test, not only of failures. */
export const keepShots = process.env.E2E_SHOTS === '1';

/** The goal field's accessible name in the connected Home. */
export const GOAL_FIELD = 'Describe a project for your agents';

/** The app's main window (testid `main`): every query goes through it. */
export const appWindow = (screen: Screen) => screen.getByTestId('main');

/** The test copy's defaults domain (its bundle id): its own preferences, never the maintainer's app's. */
export const TEST_DOMAIN = TEST_BUNDLE_ID;

/**
 * Make a fixture project the composer's remembered checkout (the app's `desktop.json` preference), as if the user had picked
 * its folder before. Set BEFORE the app launches. (Picking through the macOS folder panel is not reachable with logical
 * input: its Cmd+Shift+G sheet does not open.)
 */
export function rememberProject(name: 'plain' | 'apple' | 'unset', prefs: Record<string, unknown> = {}): void {
  const path = projects[name];
  if (!path) throw new Error(`no fixture project "${name}" (E2E_PROJECTS_JSON is empty: run through bun run e2e:desktop)`);
  writeFileSync(join(SESSION_DIR, 'desktop.json'), JSON.stringify({ repo: realpathSync(path), finished: true, ...prefs }));
}

/**
 * A set-up project whose remote is a folder on this machine, so a run can really start with no network or login, made the
 * composer's remembered checkout. `refusePush`: the remote takes reads only. Returns its clean-up.
 */
export function localProject(name: string, o: { refusePush?: boolean } = {}): () => void {
  const base = join(SESSION_DIR, 'projects'), remote = join(base, `${name}.git`), dir = join(base, name);
  const done = () => { for (const d of [remote, dir]) rmSync(d, { recursive: true, force: true }); };
  done();
  execFileSync('git', ['clone', '-q', '--bare', projects.plain, remote]);
  execFileSync('git', ['clone', '-q', remote, dir]);
  if (o.refusePush) writeFileSync(join(remote, 'hooks', 'pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  mkdirSync(join(dir, '.capcomd'), { recursive: true });
  writeFileSync(join(dir, '.capcomd', 'config.json'), JSON.stringify({ env: { CAPCOMD_REPO: remote, CAPCOMD_MERGE_MODE: 'direct', CAPCOMD_MERGE_TARGET: 'main' } }));
  writeFileSync(join(SESSION_DIR, 'desktop.json'), JSON.stringify({ repo: realpathSync(dir), finished: true }));
  return done;
}

/** Launch (fresh) and wait until the app has connected and shows the goal field. */
export async function openConnected(app: AppFixture, screen: Screen, o: { project?: 'plain' | 'apple' | 'unset' } = {}): Promise<void> {
  if (o.project) rememberProject(o.project);
  await app.open();
  await appWindow(screen).getByRole('textbox', GOAL_FIELD).waitFor();
}

/** A screenshot, only when the run asked for them (`--shots`). Failures get theirs from e2e itself. */
export async function maybeShot(app: AppFixture, name: string): Promise<void> {
  if (keepShots) await app.screenshot(name);
}

/** Write something for the harness to read after the run (samples for the accent check, the shot tool's output). */
export function writeSample(dir: string, file: string, value: unknown): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, file), JSON.stringify(value));
}

export const samplesDir = process.env.E2E_SAMPLES_DIR ?? '';
