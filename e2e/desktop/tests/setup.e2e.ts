import { test } from '@e2e-dev/desktop';

// SKIPPED: the setup card (Repository / Target branch / Changes land as / Agents, and Set Up) shows only for a folder the user
// PICKS in the macOS folder panel (the composer's project chip). Under logical input the panel's "Go to the folder" sheet
// (Cmd+Shift+G, or typing "/") does not open, so a test cannot send the panel to a fixture folder; a project remembered
// through the app's `startRepo` preference skips the card (the composer shows "Starts from main" and a GitHub login error
// for the fixture's fake origin instead). Unblock it with either an accessibility-driven way to choose the folder (an
// identifier on the panel's path field, or a launch argument that starts the setup flow on a folder), then write: open,
// choose the `unset` fixture, expect the four rows and an enabled Set Up button, and keep the tree of the card.
test('a project that is not set up shows the setup card, and Set Up is reachable', { tags: ['setup'], skip: true }, async () => {});
