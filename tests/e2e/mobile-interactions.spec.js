const { test, expect } = require('@playwright/test');
const { openApp } = require('../support/dirkjan-mocks.cjs');

async function swipe(page, startX, startY, endX, endY) {
  await page.evaluate(({ startX, startY, endX, endY }) => {
    const dispatchTouch = (type, x, y, property) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, property, {
        value: [{ clientX: x, clientY: y }]
      });
      const shell = document.getElementById('fullscreen-shell');
      const target = (shell && !shell.hidden && document.getElementById('rotated-comic'))
        || document.getElementById('comic');
      target.dispatchEvent(event);
    };
    dispatchTouch('touchstart', startX, startY, 'touches');
    dispatchTouch('touchend', endX, endY, 'changedTouches');
  }, { startX, startY, endX, endY });
}

async function setOrientation(page, type) {
  await page.evaluate(orientationType => {
    Object.defineProperty(screen, 'orientation', {
      configurable: true,
      value: { type: orientationType, lock: () => Promise.resolve(), unlock: () => {} }
    });
    window.dispatchEvent(new Event('orientationchange'));
  }, type);
}

// A real phone profile: desktop emulation always reports a landscape screen orientation
test.use({
  userAgent: 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36',
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true
});

test('tapping the strip in a phone browser shows it sideways until tapped again', async ({ page }) => {
  await page.route('**/*wp-content*', route => route.fulfill({
    status: 200,
    contentType: 'image/svg+xml',
    headers: { 'Access-Control-Allow-Origin': '*' },
    body: `<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="476"><!--${' '.repeat(600)}--><rect width="1440" height="476" fill="#ccc"/></svg>`
  }));
  const result = await openApp(page);
  const comic = page.locator('#comic');
  const shell = page.locator('#fullscreen-shell');
  const fullscreenComic = page.locator('#rotated-comic');

  await comic.click();
  await expect(fullscreenComic).toHaveClass(/is-rotated/);
  // Poll: the strip turns with a short transition
  await expect.poll(async () => {
    const box = await fullscreenComic.boundingBox();
    return box.height > box.width * 2 && box.height > 700;
  }).toBe(true);

  // Sideways, "swipe left" for the reader is an upward swipe on the screen
  await page.waitForTimeout(400);
  await swipe(page, 200, 600, 200, 200);
  await expect(page.locator('#DatePicker')).toHaveValue('2026-05-04');

  await page.waitForTimeout(600);
  await page.locator('#comic-overlay').click({ position: { x: 5, y: 5 } });
  await expect(shell).toHaveAttribute('hidden', '');
  expect(result.errors).toEqual([]);
});

test('turning the phone while the next strip loads still shows that strip', async ({ page }) => {
  const result = await openApp(page);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route('**/-/comic-metadata?date=20260501', async route => {
    await held;
    await route.fallback();
  });
  await page.locator('#Previous').click();
  await setOrientation(page, 'landscape-primary');
  await expect(page.locator('#fullscreen-shell')).not.toHaveAttribute('hidden');
  const before = await page.locator('#rotated-comic').getAttribute('src');
  release();
  await expect(page.locator('#comic-announcer')).toHaveText(/01-05-2026 geladen/);
  await expect(page.locator('#rotated-comic')).not.toHaveAttribute('src', before);
  expect(result.errors).toEqual([]);
});

test('swipes that start on the toolbar do not change the comic', async ({ page }) => {
  const result = await openApp(page);
  await page.locator('.toolbar').evaluate(toolbar => {
    const touch = (type, x, property) => {
      const event = new Event(type, { bubbles: true });
      Object.defineProperty(event, property, { value: [{ clientX: x, clientY: 200 }] });
      toolbar.dispatchEvent(event);
    };
    touch('touchstart', 330, 'touches');
    touch('touchend', 40, 'changedTouches');
  });
  await page.waitForTimeout(400);
  await expect(page.locator('#DatePicker')).toHaveValue('2026-05-02');
  expect(result.errors).toEqual([]);
});

test('portrait swipes navigate both directions and disabled swipe stays put', async ({ page }) => {
  const result = await openApp(page);
  await expect(page.locator('#DatePicker')).toHaveValue('2026-05-02');

  await swipe(page, 330, 420, 60, 420);
  await expect(page.locator('#DatePicker')).toHaveValue('2026-05-04');
  await expect(page.locator('#comic-status')).toBeHidden();
  await swipe(page, 60, 420, 330, 420);
  await expect(page.locator('#DatePicker')).toHaveValue('2026-05-02');
  await expect(page.locator('#comic-status')).toBeHidden();

  await page.locator('#swipe').evaluate(element => { element.checked = false; });
  await swipe(page, 330, 420, 60, 420);
  await expect(page.locator('#DatePicker')).toHaveValue('2026-05-02');
  expect(result.errors).toEqual([]);
});

test('rapid swipes cancel stale work and settle on the latest navigation', async ({ page }) => {
  const result = await openApp(page);
  await swipe(page, 330, 420, 60, 420);
  await swipe(page, 330, 420, 60, 420);

  await expect(page.locator('#DatePicker')).toHaveValue('2026-05-05');
  await expect(page.locator('#comic-announcer')).toHaveText(/05-05-2026 geladen/);
  expect(result.errors).toEqual([]);
});

test('orientation enters and exits fullscreen while closing open settings', async ({ page }) => {
  const result = await openApp(page);
  const settings = page.locator('#settings');
  await settings.click();
  await expect(page.locator('#settingsDIV')).toHaveClass(/visible/);

  await setOrientation(page, 'landscape-primary');
  await expect(page.locator('#fullscreen-shell')).not.toHaveAttribute('hidden');
  await expect(page.locator('#rotated-comic')).toBeVisible();
  await expect(page.locator('#fullscreen-toolbar')).toHaveCount(0);
  await expect(page.locator('#settingsDIV')).not.toHaveClass(/visible/);
  await expect(page.locator('#settingsDIV')).toHaveAttribute('inert', '');
  await expect(settings).toHaveAttribute('aria-expanded', 'false');

  await setOrientation(page, 'portrait-primary');
  await expect(page.locator('#fullscreen-shell')).toHaveAttribute('hidden', '');
  await expect(page.locator('#rotated-comic')).toBeHidden();
  await expect(page.locator('#comic')).toBeVisible();
  expect(result.errors).toEqual([]);
});