import { existsSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

/** The 3D specimen (view=model). Reduced motion keeps the fish still, so two
 * stills of the same model are identical and a changed still means a rebuild. */

const hasExporter = existsSync(new URL('../model/export/index.ts', import.meta.url));

const FORMAT_LABELS: Record<string, string> = { glb: 'GLB · glTF model', png: 'PNG still' };

async function download(page: Page, format: 'glb' | 'png') {
  await page.getByText('Format', { exact: true }).click();
  await page.getByRole('option', { name: FORMAT_LABELS[format], exact: true }).click();
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download 3D', exact: true }).click();
  const file = await pending;
  expect(file.suggestedFilename()).toBe(`Biggus-fishus.${format}`);
  return new Uint8Array(await Bun.file((await file.path())!).arrayBuffer());
}

async function settled(page: Page) {
  await expect(page.locator('.model')).toHaveAttribute('aria-busy', 'false', { timeout: 90_000 });
}

/** How much of a still is fish rather than backdrop: the backdrop is a vertical
 * gradient, so compare each pixel with the left edge of its row. */
async function coverage(page: Page, png: Uint8Array) {
  return page.evaluate(async bytes => {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const { data, width, height } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    let marked = 0;
    const colours = new Set<number>();
    for (let y = 0; y < height; y++) {
      const e = y * width * 4;
      for (let x = 0; x < width; x++) {
        const i = e + x * 4;
        if (Math.abs(data[i] - data[e]) + Math.abs(data[i + 1] - data[e + 1]) + Math.abs(data[i + 2] - data[e + 2]) > 30) marked++;
        colours.add((data[i] >> 4) << 8 | (data[i + 1] >> 4) << 4 | data[i + 2] >> 4);
      }
    }
    return { fraction: marked / (width * height), colours: colours.size };
  }, [...png]);
}

test('the 3D specimen renders, follows the dials, exports, and switches views', async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/?view=model');
  const canvas = page.getByRole('img', { name: '3D model of a procedural fish named Biggus fishus', exact: true });
  await expect(canvas).toBeVisible({ timeout: 60_000 });
  await settled(page);
  await expect(page.getByRole('alert')).toHaveCount(0);

  // The still is a real render of a fish, not a blank backdrop.
  await page.getByText('Save', { exact: true }).click();
  const first = await download(page, 'png');
  expect([...first.slice(1, 4)].map(c => String.fromCharCode(c)).join('')).toBe('PNG');
  const drawn = await coverage(page, first);
  expect(drawn.fraction).toBeGreaterThan(0.03);
  expect(drawn.colours).toBeGreaterThan(40);
  // Nothing moves under reduced motion: the same model gives the same still.
  expect(await download(page, 'png')).toEqual(first);

  // An anatomy dial rebuilds the model; Reset brings the same fish back.
  const slider = page.getByRole('slider').first();
  await slider.focus();
  for (let i = 0; i < 6; i++) await slider.press('ArrowRight');
  await expect.poll(async () => {
    if (await page.locator('.model').getAttribute('aria-busy') !== 'false') return false;
    return JSON.stringify([...await download(page, 'png')]) !== JSON.stringify([...first]);
  }, { timeout: 90_000, intervals: [1000] }).toBe(true);
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect.poll(async () => {
    if (await page.locator('.model').getAttribute('aria-busy') !== 'false') return false;
    return JSON.stringify([...await download(page, 'png')]) === JSON.stringify([...first]);
  }, { timeout: 90_000, intervals: [1000] }).toBe(true);

  // A form gene rebuilds it too.
  const compression = page.getByRole('slider', { name: 'Compression', exact: true });
  await compression.focus();
  for (let i = 0; i < 10; i++) await compression.press('ArrowRight');
  await expect.poll(async () => {
    if (await page.locator('.model').getAttribute('aria-busy') !== 'false') return false;
    return JSON.stringify([...await download(page, 'png')]) !== JSON.stringify([...first]);
  }, { timeout: 90_000, intervals: [1000] }).toBe(true);
  await page.getByRole('button', { name: 'Reset form', exact: true }).click();

  // A look restyles the same model.
  await page.getByText('Look', { exact: true }).last().click();
  await page.getByRole('option', { name: 'Ink · engraved', exact: true }).click();
  await expect.poll(async () => JSON.stringify([...await download(page, 'png')]) !== JSON.stringify([...first]), { timeout: 30_000, intervals: [500] }).toBe(true);
  await page.getByRole('button', { name: 'Reset look', exact: true }).click();

  if (hasExporter) {
    const glb = await download(page, 'glb');
    expect(new TextDecoder().decode(glb.slice(0, 4))).toBe('glTF');
    expect(new DataView(glb.buffer, glb.byteOffset).getUint32(8, true)).toBe(glb.byteLength);
  }

  await page.getByText('View', { exact: true }).click();
  await page.getByRole('option', { name: 'Line drawing', exact: true }).click();
  await expect(page.getByRole('img', { name: 'Procedural fish drawing named Biggus fishus' })).toBeVisible();
  await expect(page.locator('#fish-model')).toHaveCount(0);
  await expect(page.getByText('Reset form', { exact: true })).toHaveCount(0);
  await page.getByText('View', { exact: true }).click();
  await page.getByRole('option', { name: '3D specimen · three.js', exact: true }).click();
  await expect(canvas).toBeVisible();
  await settled(page);
  expect(errors).toEqual([]);
});

test('the GLB download is skipped cleanly when the exporter is absent', async ({ page }) => {
  test.skip(hasExporter, 'model/export is present: the main test downloads a GLB.');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/?view=model');
  await settled(page);
  await page.getByText('Save', { exact: true }).click();
  await page.getByText('Format', { exact: true }).click();
  await page.getByRole('option', { name: FORMAT_LABELS.glb, exact: true }).click();
  const downloads: string[] = [];
  page.on('download', d => downloads.push(d.suggestedFilename()));
  await page.getByRole('button', { name: 'Download 3D', exact: true }).click();
  await page.waitForTimeout(1000);
  expect(downloads).toEqual([]);
});
