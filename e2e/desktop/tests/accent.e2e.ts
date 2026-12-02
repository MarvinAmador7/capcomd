import { test } from '@e2e-dev/desktop';
import { expect } from 'e2e';
import { medianColor, readPng } from '../harness/pixels.ts';
import { appWindow, openConnected, samplesDir, writeSample } from './support.ts';

// The accent check, half of it: sample the colour of the toolbar's Follow pill under THIS target's system accent
// (Blue or Red, set by launch arguments) and write it for the harness, which compares the two (harness/accent.ts).
// Runs only with `run --accent`: an inactive window paints grey, so the app must be in front (--headed), which takes the
// maintainer's focus. Expected RED while the pill is a fixed blue. UNRUN so far: the first GUI runs were all background (logical input).
const wanted = process.env.E2E_ACCENT === '1';

test('samples the Follow pill colour under this accent', { tags: ['accent'], skip: !wanted }, async ({ app, screen }) => {
  await openConnected(app, screen);
  const win = appWindow(screen);
  const button = win.getByRole('switch', 'Follow');
  await expect(button).toBeVisible();
  const [winBox, box] = [await win.boundingBox(), await button.boundingBox()];
  expect(winBox).not.toBeNull();
  expect(box).not.toBeNull();
  const png = readPng(await app.screenshot('accent'));
  // Boxes are in points relative to the screen; the screenshot is the window in pixels: scale by their widths.
  const scale = png.width / winBox!.width;
  const color = medianColor(png, { x: (box!.x - winBox!.x) * scale, y: (box!.y - winBox!.y) * scale, width: box!.width * scale, height: box!.height * scale });
  writeSample(samplesDir, `${process.env.E2E_TARGET_NAME ?? 'accent'}.json`, { what: 'the Follow pill', color });
});
