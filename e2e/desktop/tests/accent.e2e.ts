import { test } from '@e2e-dev/desktop';
import { expect } from 'e2e';
import { medianColor, readPng } from '../harness/pixels.ts';
import { openSetupCard } from './screens.ts';
import { appWindow, openConnected, samplesDir, writeSample, type AppFixture, type Screen } from './support.ts';

// The accent check, half of it: sample the colour of a control under THIS target's system accent (Blue or Red, set by launch
// arguments) and write it for the harness, which compares the two (harness/accent.ts). Runs only with `run --accent`: an
// inactive window paints grey, so the app must be in front (--headed), which takes the maintainer's focus.
// Two controls: the toolbar's Follow pill (an accent colour the app draws itself) and the setup card's Set Up button (PR #331:
// the system's prominent button). Expected RED (known-red) while a control is a fixed blue.
// UNRUN so far: the first GUI runs were all background (logical input), and a background window draws grey.
const wanted = process.env.E2E_ACCENT === '1';

async function sample(app: AppFixture, screen: Screen, control: ReturnType<ReturnType<typeof appWindow>['getByRole']>, what: string, file: string) {
  const win = appWindow(screen);
  await expect(control).toBeVisible();
  const [winBox, box] = [await win.boundingBox(), await control.boundingBox()];
  expect(winBox).not.toBeNull();
  expect(box).not.toBeNull();
  const png = readPng(await app.screenshot(file));
  // Boxes are in points relative to the screen; the screenshot is the window in pixels: scale by their widths.
  const scale = png.width / winBox!.width;
  const color = medianColor(png, { x: (box!.x - winBox!.x) * scale, y: (box!.y - winBox!.y) * scale, width: box!.width * scale, height: box!.height * scale });
  writeSample(samplesDir, `${process.env.E2E_TARGET_NAME ?? 'accent'}${file === 'accent' ? '' : `.${file}`}.json`, { what, color });
}

test('samples the Follow pill colour under this accent', { tags: ['accent'], skip: !wanted }, async ({ app, screen }) => {
  await openConnected(app, screen);
  await sample(app, screen, appWindow(screen).getByRole('switch', 'Follow'), 'the Follow pill', 'accent');
});

test("samples the setup card's Set Up button colour under this accent", { tags: ['accent'], skip: !wanted }, async ({ app, screen, desktop }) => {
  await openSetupCard(app, screen, desktop);
  await sample(app, screen, appWindow(screen).getByRole('button', 'Set Up'), 'the Set Up button', 'setup');
});
