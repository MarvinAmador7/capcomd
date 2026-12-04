// Shared by the desktop tests. Rules for a test here:
//  - assert the DESIRED behaviour; a known bug is a test tagged `known-red` (see README), never a weakened assertion;
//  - wait on the accessibility tree (locators, `expect`, `waitFor`), never on a timer: there is no sleep in this suite;
//  - scope every locator to the app's window (`appWindow`), so a key can never be posted into another app's panel;
//  - logical input only (the default): nothing here touches the real keyboard or pointer.
import type { DesktopFixtures } from '@e2e-dev/desktop';
import type { TestFixtures } from 'e2e';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deskControlDir } from '../harness/paths.ts';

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
export const TEST_DOMAIN = 'dev.capcomd.app.e2e';

/**
 * Make a fixture project the composer's remembered checkout (the app's `startRepo` preference), as if the user had picked
 * its folder before. Set BEFORE the app launches. (Picking through the macOS folder panel is not reachable with logical
 * input: its Cmd+Shift+G sheet does not open.)
 */
export function rememberProject(name: 'plain' | 'apple' | 'unset'): void {
  const path = projects[name];
  if (!path) throw new Error(`no fixture project "${name}" (E2E_PROJECTS_JSON is empty: run through bun run e2e:desktop)`);
  execFileSync('defaults', ['write', TEST_DOMAIN, 'capcomd.startRepo', realpathSync(path)]); // as the app keeps it: a project's root, symlinks resolved
}

/** Launch (fresh) and wait until the app has connected and shows the goal field. */
export async function openConnected(app: AppFixture, screen: Screen, o: { project?: 'plain' | 'apple' | 'unset' } = {}): Promise<void> {
  if (o.project) rememberProject(o.project);
  resetDeskControl(); // the debug control writes its state.txt here once the app is up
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

/**
 * The app's debug control (DeskDebug, debug builds only; the harness launches the test copy with `-capcomd.deskControl <dir>`):
 * the way to do what logical input cannot reach, such as picking a folder (the macOS folder panel). A command is a line in
 * `<dir>/cmd`, which the app runs and deletes; `<dir>/state.txt` is the model's state. Files only: nothing is typed or clicked.
 */
export function deskCommand(...lines: string[]): void {
  const dir = deskControlDir();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'cmd'), lines.join('\n') + '\n');
}

/** An empty control folder for a new launch: the last test's state.txt must not be read as this app's (it is rewritten every half second). */
export function resetDeskControl(): void {
  const dir = deskControlDir();
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
}

/** The model's state as the app last wrote it (every half second); '' before the first write. */
export function deskState(): string {
  const f = join(deskControlDir(), 'state.txt');
  return existsSync(f) ? readFileSync(f, 'utf8') : '';
}

/** The new project column's line about its branches: `new repo <path> branches <on> reading <spinner> base <branch> ...`. */
export const branchesLine = (): string => deskState().split('\n').find((l) => l.startsWith('new repo ')) ?? '';
