// Helpers for two screens that need more than `openConnected`: the project setup card and the model menu.
import { execFileSync } from 'node:child_process';
import { dirname } from 'node:path';
import { appWindow, openConnected, projects, TEST_DOMAIN, type AppFixture, type DesktopFixture, type Screen } from './support.ts';

// ── the setup card ──────────────────────────────────────────────────────────────────────────

/**
 * Choose a fixture project through the macOS Open panel, as a user does: the "+" menu's Choose Project Folder… opens it, a row
 * is picked, "Use This Project" ends it. The panel is the TEST COPY's own window (testid `open-panel`; the app is not
 * sandboxed), so everything stays scoped to it. Two things make it reachable without the panel's Cmd+Shift+G sheet (which does
 * not open under logical input): the panel starts in the fixtures' folder because the copy's `NSNavLastRootDirectory` is set
 * to it before launch, and its rows and buttons are in the accessibility tree.
 */
export async function chooseFolderInPanel(screen: Screen, desktop: DesktopFixture, name: 'plain' | 'apple' | 'unset'): Promise<void> {
  const win = appWindow(screen);
  await win.getByRole('button', 'Add a project folder').tap();
  await desktop.waitForWindow(() => win.getByRole('menuitem', /Choose Project Folder/).tap());
  const panel = screen.getByTestId('open-panel');
  await panel.getByRole('treeitem', /Folder$/).first().waitFor();
  await panel.getByRole('cell', name).tap();
  await panel.getByRole('button', /^Use This Project$/).tap();
}

/** Launch, connect, and pick the `unset` fixture in the Open panel: the composer then shows the project's setup card. */
export async function openSetupCard(app: AppFixture, screen: Screen, desktop: DesktopFixture): Promise<void> {
  execFileSync('defaults', ['write', TEST_DOMAIN, 'NSNavLastRootDirectory', dirname(projects.unset)]);
  await openConnected(app, screen);
  await chooseFolderInPanel(screen, desktop, 'unset');
  await appWindow(screen).getByRole('button', 'Set Up').waitFor();
}

// ── Settings › Accounts ─────────────────────────────────────────────────────────────────────

/** Launch, connect, open Settings on Accounts and wait for its rows (`screen` then reads the Settings window). */
export async function openAccounts(app: AppFixture, screen: Screen, desktop: DesktopFixture): Promise<void> {
  await openConnected(app, screen);
  await desktop.waitForWindow(() => appWindow(screen).getByRole('button', 'Settings').tap());
  await screen.getByTestId('settings-page-accounts').tap();
  await screen.getByTestId('accounts-places-claude').waitFor();
}

// ── the model menu ──────────────────────────────────────────────────────────────────────────

/** The model chip in the composer's tool row ("Planner: Claude Code, …"). */
export const modelChip = (screen: Screen) => appWindow(screen).getByRole('button', /^Planner:/);

/** Roles the Effort control can have: the system's segmented control (a radio group) or a pop-up button (a menu Picker). */
export const EFFORT_ROLES = ['radiogroup', 'popupbutton', 'combobox', 'menubutton'] as const;

/** The Effort control of the open model menu, whichever form it takes (the roles above); fails if there is none. */
export async function effortControl(screen: Screen) {
  const win = appWindow(screen);
  await win.getByRole('heading', 'Effort').waitFor();
  for (const role of EFFORT_ROLES) {
    const l = win.getByRole(role as never, /Effort/);
    if ((await l.count()) > 0) return { role, locator: l.first() };
  }
  throw new Error('the model menu has an Effort heading but no Effort control (radiogroup, popupbutton, combobox or menubutton)');
}
