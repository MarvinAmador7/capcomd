// Helpers for two screens that need more than `openConnected`: the project setup card and the model menu.
import { appWindow, GOAL_FIELD, openConnected, type AppFixture, type DesktopFixture, type Screen } from './support.ts';

// ── the setup card ──────────────────────────────────────────────────────────────────────────

/** Choose a registered fixture on the Project folder page (Settings). The composer's own menu and picker are in rune.e2e.ts. */
export async function chooseFolderInPanel(screen: Screen, desktop: DesktopFixture, name: 'plain' | 'apple' | 'unset', review = false): Promise<void> {
  const win = appWindow(screen);
  await desktop.keyboard.press('Meta+,');
  await screen.getByTestId('settings-page-general').tap();
  await screen.getByTestId('choose').tap();
  await win.getByRole('button', 'Browse for a project folder…').waitFor();
  await win.getByRole('button', review ? 'Review setup options' : 'Use suggested settings').tap();
  await win.getByRole('button', name).tap();
}

/** The ordinary picker applies defaults. Set Up with Options opens the review card instead. */
export async function pickUnset(app: AppFixture, screen: Screen, desktop: DesktopFixture, review = false): Promise<void> {
  await openConnected(app, screen);
  await chooseFolderInPanel(screen, desktop, 'unset', review);
}

export async function openSetupCard(app: AppFixture, screen: Screen, desktop: DesktopFixture): Promise<void> {
  await pickUnset(app, screen, desktop, true);
  const win = appWindow(screen);
  // These fixtures exercise setup alone. Ensure a stray character from the picker cannot start a run.
  await win.getByRole('button', /^Set Up( and Start)?$/).waitFor();
  if (await win.getByRole('button', /^Set Up and Start$/).count()) await win.getByRole('textbox', GOAL_FIELD).fill('');
  await win.getByRole('button', /^Set Up$/).waitFor();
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
