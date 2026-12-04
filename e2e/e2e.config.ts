// The e2e config. `bun run e2e:desktop up` starts the warm session; this reads its state file (the daemon's socket, the token
// file, the persistent test bundle), so `run`, `shot` and `live` all launch the SAME test copy the same way. The launch
// arguments are built in one place: e2e/desktop/harness/launch.ts. Telemetry is off (E2E_TELEMETRY_DISABLED=1, set by the
// harness; set it yourself when you call the e2e CLI by hand).
import type { E2EConfig } from 'e2e';
import { desktop } from '@e2e-dev/desktop';
import { ACCENTS, launchArguments } from './desktop/harness/launch.ts';
import { readState } from './desktop/harness/state.ts';
import { deskControlDir } from './desktop/harness/paths.ts';

const state = readState();
if (!state) throw new Error('no desktop e2e session: run `bun run e2e:desktop up` first (see e2e/README.md)');

/** The persistent test copy, launched with its own daemon and token file; `extra` adds launch arguments (an accent). */
const target = (name: string, extra: Record<string, string | number> = {}) => ({
  name,
  // Default logical input only: keys and typing go to the app's own event queue, never the real keyboard or pointer.
  engine: desktop(),
  app: { appPath: state.bundlePath, launchArguments: launchArguments({ ...state, deskControl: deskControlDir(state.sessionDir) }, extra) },
});

export default {
  projectId: 'capcomd-desktop',
  tests: 'desktop/tests/**/*.e2e.ts',
  targets: [
    // The Mac's own accent.
    target('desktop'),
    // The same app under two explicit system accents (the accent test compares them).
    ...Object.entries(ACCENTS).map(([name, args]) => target(name, args)),
  ],
  workers: 1,
  retries: 0,
  timeout: 60_000,
  actionTimeout: 10_000,
  assertionTimeout: 5_000,
  reporters: ['list'],
  // No model, no agent steps: the replay cache has nothing to do.
  cache: 'off',
} satisfies E2EConfig;
