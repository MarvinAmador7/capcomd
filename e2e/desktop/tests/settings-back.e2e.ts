import { test } from '@e2e-dev/desktop';
import { expect } from 'e2e';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { deskControlDir } from '../harness/paths.ts';
import { appWindow, deskCommand, openConnected, type AppFixture, type DesktopFixture, type Screen } from './support.ts';

// The owner's report (2026-12-04): "back button not working at all": the Back chevron in the Settings toolbar looks enabled and a
// click does nothing. An accessibility press (`tap`) DOES work, because it skips AppKit's hit-testing, so it proves nothing about a
// click. The cause: the page's scroll view (an AppKit view) was stretched up under the toolbar, so AppKit's hit-test found it, not
// the buttons, at their centre.
//
// What these tests can and cannot do: the test copy runs behind everything and is never the key window, and a mouse event posted
// to it from outside (CGEventPostToPid) does not arrive, so a real click cannot be delivered. They ask the app's debug control
// instead, which runs AppKit's own hit-test at a point (`hit`) and hands a click to the view it finds (`hitclick`). The last
// word is a person's click in a window they are using: do it by hand once.

const title = (screen: Screen) => screen.getByTestId('settings-title');
const hitFile = () => join(deskControlDir(), 'hit.txt');

/** Open Settings, then Accounts, then General: Back has somewhere to go, and Forward has not. */
async function openSettingsWithHistory(app: AppFixture, screen: Screen, desktop: DesktopFixture) {
  await openConnected(app, screen);
  await desktop.waitForWindow(() => appWindow(screen).getByRole('button', 'Settings').tap());
  await screen.getByTestId('settings-page-accounts').tap();
  await expect(title(screen)).toContainText('Accounts');
  await screen.getByTestId('settings-page-general').tap();
  await expect(title(screen)).toContainText('General');
}

type Target = ReturnType<Screen['getByRole']>;

/** The middle of a Settings control, in points from the window's top left (its accessibility frame is window-relative). */
async function centre(target: Target): Promise<string> {
  const b = await target.boundingBox();
  if (!b) throw new Error('no frame for the control');
  return `@${Math.round(b.x + b.width / 2)},${Math.round(b.y + b.height / 2)}`;
}

/** Which view AppKit's hit-test finds at that point of the Settings window, innermost first, with each view's frame. */
async function viewAt(point: string): Promise<string> {
  rmSync(hitFile(), { force: true });
  deskCommand('target settings', `hit ${point}`, 'target main');
  await expect.poll(() => { try { return readFileSync(hitFile(), 'utf8'); } catch { return ''; } }).toContain(`hit ${point}:`);
  return readFileSync(hitFile(), 'utf8');
}

test('the Back and Forward buttons are what a click at their centre lands on, not the page behind them', { tags: ['settings'] }, async ({ app, screen, desktop }) => {
  await openSettingsWithHistory(app, screen, desktop);
  for (const name of ['Back', 'Forward']) {
    const hit = await viewAt(await centre(screen.getByRole('button', name).first()));
    // The bug: the page's scroll view ("HostingScrollView"), stretched up under the toolbar, took the click.
    expect(hit, `${name}: ${hit}`).not.toMatch(/→ HostingScrollView/);
    expect(hit, `${name}: ${hit}`).toMatch(/→ Pad/); // the pad over the capsule (NavClickPad)
  }
});

test('a click handed to the view found at Back and at Forward goes back and forward', { tags: ['settings'] }, async ({ app, screen, desktop }) => {
  await openSettingsWithHistory(app, screen, desktop);
  deskCommand('target settings', `hitclick ${await centre(screen.getByRole('button', 'Back').first())}`, 'target main');
  await expect(title(screen)).toContainText('Accounts');
  deskCommand('target settings', `hitclick ${await centre(screen.getByRole('button', 'Forward').first())}`, 'target main');
  await expect(title(screen)).toContainText('General');
});

test('⌘[ and ⌘] go back and forward', { tags: ['settings'] }, async ({ app, screen, desktop }) => {
  await openSettingsWithHistory(app, screen, desktop);
  deskCommand('target settings', 'key [ cmd', 'target main');
  await expect(title(screen)).toContainText('Accounts');
  deskCommand('target settings', 'key ] cmd', 'target main');
  await expect(title(screen)).toContainText('General');
});
