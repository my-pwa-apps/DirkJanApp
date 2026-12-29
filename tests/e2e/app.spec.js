const { test, expect } = require('@playwright/test');
const { openApp } = require('../support/dirkjan-mocks.cjs');

test('core comic workflow boots with mocked DirkJan content', async ({ page }) => {
  const result = await openApp(page);

  await expect(page).toHaveTitle(/Daily DirkJan Comics/);
  await expect(page.locator('h1.visually-hidden')).toHaveText(/Daily DirkJan Comics/);
  await expect(page.locator('h1.visually-hidden')).toHaveCSS('clip-path', /inset/);
  await expect(page.getByRole('button', { name: 'Instellingen' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Favoriet toevoegen' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delen' })).toBeVisible();

  await page.getByRole('button', { name: 'Instellingen' }).click();
  await expect(page.locator('#settingsDIV')).toHaveClass(/visible/);
  await expect(page.locator('#swipe')).toBeChecked();
  await expect(page.getByRole('radio', { name: 'Vandaag' })).toBeChecked();
  await expect(page.getByRole('radio', { name: 'Nieuwste beschikbaar' })).not.toBeChecked();
  await expect(page.getByRole('radio', { name: 'Laatst gelezen strip' })).not.toBeChecked();
  await expect(page.locator('#startlatest')).not.toBeChecked();
  await page.getByRole('button', { name: 'Sluiten' }).click();
  await expect(page.locator('#settingsDIV')).not.toHaveClass(/visible/);

  await page.locator('#favheart').click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('favs') || '[]').length)).toBe(1);
  await page.locator('#favheart').click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('favs') || '[]').length)).toBe(0);

  expect(result.errors).toEqual([]);
});

test('private proxy failure exposes recovery without contacting public proxies', async ({ page }) => {
  const result = await openApp(page, { proxyAlwaysFails: true, expectComic: false });

  await expect(page.locator('#comic-status')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Opnieuw proberen' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Naar nieuwste' })).toBeEnabled();
  expect(result.proxyRequests.length).toBeGreaterThanOrEqual(1);
  expect(result.publicProxyRequests).toEqual([]);
  expect(result.errors).toEqual([]);
});

test('temporary metadata and image throttling recover automatically', async ({ page }) => {
  let metadataAttempts = 0;
  let imageAttempts = 0;
  await page.route('**/-/comic-metadata?date=20260502', route => {
    metadataAttempts++;
    if (metadataAttempts > 1) return route.fallback();
    return route.fulfill({
      status: 429, body: 'Too Many Requests',
      headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'Retry-After', 'Retry-After': '0' }
    });
  });
  await page.route('**/*20260502-dirkjan-test.png*', route => {
    imageAttempts++;
    expect(route.request().headers()['cache-control']).toBeUndefined();
    if (imageAttempts > 1) return route.fallback();
    return route.fulfill({
      status: 429, body: 'Too Many Requests',
      headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'Retry-After', 'Retry-After': '0' }
    });
  });
  const result = await openApp(page, { expectComic: false });
  await expect(page.locator('#comic')).toHaveAttribute('alt', /02-05-2026 door Mark Retera/);
  await expect.poll(() => page.locator('#comic').evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
  await expect(page.locator('#comic-status')).not.toBeVisible();
  expect(metadataAttempts).toBe(2);
  expect(imageAttempts).toBe(2);
  expect(result.errors).toEqual([]);
});

test('throttled latest discovery does not probe more archive dates', async ({ page }) => {
  await page.route('**/-/comic-metadata?date=20260508', async route => {
    await page.waitForFunction(() => document.querySelector('#comic').naturalWidth > 0);
    return route.fulfill({
      status: 429,
      body: 'Too Many Requests',
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers': 'Retry-After',
        'Retry-After': '60'
      }
    });
  });
  const result = await openApp(page);
  const discoveryError = await page.evaluate(() => window.discoverLatestAvailableComic().catch(error => error.name));
  expect(discoveryError).toBe('RateLimitError');
  expect(result.proxyRequests.some(url => /2026050[5-7]/.test(url))).toBe(false);
  await expect.poll(() => page.locator('#comic').evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
  expect(result.errors).toEqual([]);
});

test('startup fetches only the displayed image and reuses latest discovery metadata', async ({ page }) => {
  await page.clock.install();
  const result = await openApp(page, { initialStorage: { startmode: 'latest' } });
  await expect(page.locator('#comic-announcer')).toHaveText(/08-05-2026 geladen/);
  await page.clock.fastForward(30000);
  expect(result.proxyRequests).toEqual([
    'https://dirkjan.nl/cartoon/20260508',
    'https://dirkjan.nl/wp-content/uploads/20260508-dirkjan-test.png'
  ]);
  expect(result.errors).toEqual([]);
});

test('background discovery stops at the first published comic and later searches reuse the misses', async ({ page }) => {
  const result = await openApp(page, { unavailableDates: ['20260508'] });
  await expect(page.locator('#comic-announcer')).toHaveText(/02-05-2026 geladen/);
  await expect(page.locator('#DatePicker')).toHaveAttribute('max', '2026-05-07');
  expect(result.proxyRequests.some(url => /2026050[4-6]/.test(url))).toBe(false);
  await expect(page.locator('#comic-date')).toHaveText('zaterdag 2 mei 2026');
  await page.getByRole('button', { name: 'Nieuwste' }).click();
  await expect(page.locator('#comic-announcer')).toHaveText(/07-05-2026 geladen/);
  expect(result.proxyRequests.filter(url => url === 'https://dirkjan.nl/cartoon/20260508')).toHaveLength(1);
  expect(result.errors).toEqual([]);
});

test('cooldown suppresses navigation and retry traffic until expiry', async ({ page }) => {
  await page.clock.install();
  const requests = [];
  page.on('request', request => {
    if (request.url().includes('corsproxy.garfieldapp.workers.dev')) requests.push(request.url());
  });
  await page.route('**/-/comic-metadata?date=20260508', async route => {
    await page.waitForFunction(() => document.querySelector('#comic').naturalWidth > 0);
    return route.fulfill({
      status: 429, body: 'Too Many Requests',
      headers: {
        'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'Retry-After', 'Retry-After': '60'
      }
    });
  });
  const result = await openApp(page);
  await expect.poll(() => page.evaluate(() => Number(localStorage.getItem('comicCooldownUntil')) > Date.now())).toBe(true);
  const before = requests.length;
  await page.locator('#DatePicker').fill('2026-04-30');
  await page.locator('#DatePicker').dispatchEvent('input');
  await expect(page.locator('#comic-status')).toContainText('te veel verzoeken');
  await page.getByRole('button', { name: 'Opnieuw proberen' }).click();
  expect(requests).toHaveLength(before);
  await page.clock.fastForward(61000);
  await page.getByRole('button', { name: 'Opnieuw proberen' }).click();
  await expect(page.locator('#comic-announcer')).toHaveText(/30-04-2026 geladen/);
  expect(requests).toHaveLength(before + 2);
  expect(result.errors).toEqual([]);
});

test('stale future last comic is clamped before startup fetches', async ({ page }) => {
  const result = await openApp(page, {
    initialStorage: {
      startmode: 'last',
      lastcomic: 'Sat May 09 2026 00:00:00 GMT+0200'
    }
  });

  await expect(page.locator('#DatePicker')).toHaveValue('2026-05-08');
  expect(result.proxyRequests.some(url => url.includes('20260509'))).toBe(false);
  expect(result.proxyRequests.some(url => url.includes('20260508'))).toBe(true);
  expect(result.errors).toEqual([]);
});

test('random shortcut opens a random comic instead of the latest startup comic', async ({ page }) => {
  await page.addInitScript(() => { Math.random = () => 0.1; });
  const result = await openApp(page, {
    path: '/?random=true',
    initialStorage: {
      startmode: 'latest'
    }
  });

  await expect(page.locator('#DatePicker')).not.toHaveValue('2026-05-08');
  await expect(page.locator('#DatePicker')).not.toHaveValue('2026-05-02');
  expect(result.errors).toEqual([]);
});

test('startup shows today when last comic is not remembered', async ({ page }) => {
  const result = await openApp(page);

  await expect(page.locator('#DatePicker')).toHaveValue('2026-05-02');
  expect(result.proxyRequests.some(url => url.includes('20260502'))).toBe(true);
  expect(result.proxyRequests.some(url => url.includes('20260509'))).toBe(false);
  expect(result.proxyRequests.some(url => url.includes('20260508'))).toBe(true);
});

test('latest button advances from today to newer prepublished comic', async ({ page }) => {
  const result = await openApp(page);

  await expect(page.locator('#DatePicker')).toHaveValue('2026-05-02');
  await page.getByRole('button', { name: 'Nieuwste' }).click();
  await expect(page.locator('#DatePicker')).toHaveValue('2026-05-08');
  expect(result.proxyRequests.some(url => url.includes('20260509'))).toBe(false);
});

test('startup can be configured to show latest available comic', async ({ page }) => {
  const result = await openApp(page, {
    initialStorage: {
      startmode: 'latest'
    }
  });

  await expect(page.locator('#DatePicker')).toHaveValue('2026-05-08');
  expect(result.proxyRequests.some(url => url.includes('20260508'))).toBe(true);
  expect(result.proxyRequests.some(url => url.includes('20260509'))).toBe(false);
  expect(result.errors).toEqual([]);
});

test('startup mode radio setting persists user choice', async ({ page }) => {
  const result = await openApp(page);

  await page.getByRole('button', { name: 'Instellingen' }).click();
  await page.getByText('Nieuwste beschikbaar').click();
  await expect(page.getByRole('radio', { name: 'Nieuwste beschikbaar' })).toBeChecked();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('startmode'))).toBe('latest');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('startlatest'))).toBe('true');
  await page.getByText('Laatst gelezen strip').click();
  await expect(page.getByRole('radio', { name: 'Laatst gelezen strip' })).toBeChecked();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('startmode'))).toBe('last');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('lastdate'))).toBe('true');
  await page.getByText('Vandaag').click();
  await expect(page.getByRole('radio', { name: 'Vandaag' })).toBeChecked();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('startmode'))).toBe('today');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('startlatest'))).toBe('false');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('lastdate'))).toBe('false');
  expect(result.errors).toEqual([]);
});

test('latest startup setting overrides remembered older comic', async ({ page }) => {
  const result = await openApp(page, {
    initialStorage: {
      startmode: 'latest',
      lastcomic: 'Fri May 01 2026 00:00:00 GMT+0200'
    }
  });

  await expect(page.locator('#DatePicker')).toHaveValue('2026-05-08');
  expect(result.proxyRequests.some(url => url.includes('20260508'))).toBe(true);
  expect(result.proxyRequests.some(url => url.includes('20260509'))).toBe(false);
  expect(result.errors).toEqual([]);
});

test('remembered older comic stays put while newer comic remains available', async ({ page }) => {
  const result = await openApp(page, {
    initialStorage: {
      startmode: 'last',
      lastcomic: 'Fri May 01 2026 00:00:00 GMT+0200'
    }
  });

  await expect(page.locator('#DatePicker')).toHaveValue('2026-05-01');
  expect(result.proxyRequests.some(url => url.includes('20260501'))).toBe(true);
  expect(result.proxyRequests.some(url => url.includes('20260508'))).toBe(true);
  expect(result.proxyRequests.some(url => url.includes('20260509'))).toBe(false);
  await page.getByRole('button', { name: 'Nieuwste' }).click();
  await expect(page.locator('#DatePicker')).toHaveValue('2026-05-08');
  expect(result.errors).toEqual([]);
});

test('latest navigation falls back to the nearest available comic instead of random', async ({ page }) => {
  const result = await openApp(page, {
    unavailableDates: ['20260508']
  });

  await expect(page.locator('#DatePicker')).toHaveValue('2026-05-02');
  await page.getByRole('button', { name: 'Nieuwste' }).click();
  await expect(page.locator('#DatePicker')).toHaveValue('2026-05-07');
  expect(result.proxyRequests.some(url => url.includes('20260508'))).toBe(true);
  expect(result.proxyRequests.some(url => url.includes('20260507'))).toBe(true);
  expect(result.errors).toEqual([]);
});

test('unavailable manual date falls back without persisting the failed date', async ({ page }) => {
  const result = await openApp(page, {
    unavailableDates: ['20260504']
  });

  await page.locator('#DatePicker').fill('2026-05-04');
  await page.locator('#DatePicker').dispatchEvent('input');

  await expect(page.locator('#DatePicker')).toHaveValue('2026-05-02');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('lastcomic'))).not.toContain('May 04 2026');
  expect(result.errors).toEqual([]);
});

test('http 404 Saturday skips forward while navigating next', async ({ page }) => {
  const result = await openApp(page, {
    httpNotFoundDates: ['20260418']
  });

  await page.locator('#DatePicker').fill('2026-04-17');
  await page.locator('#DatePicker').dispatchEvent('input');
  await expect(page.locator('#DatePicker')).toHaveValue('2026-04-17');
  await expect(page.locator('#comic-announcer')).toHaveText(/17-04-2026 geladen/);

  await page.getByRole('button', { name: 'Volgende' }).click();
  await expect(page.locator('#DatePicker')).toHaveValue('2026-04-20');
  await expect(page.locator('#comic-announcer')).toHaveText(/20-04-2026 geladen/);
  expect(result.proxyRequests.some(url => url.includes('20260418'))).toBe(true);
  expect(result.proxyRequests.some(url => url.includes('20260420'))).toBe(true);
  expect(result.errors).toEqual([]);
});

test('http 404 Saturday skips backward while navigating previous', async ({ page }) => {
  const result = await openApp(page, {
    httpNotFoundDates: ['20260418']
  });

  await page.locator('#DatePicker').fill('2026-04-20');
  await page.locator('#DatePicker').dispatchEvent('input');
  await expect(page.locator('#DatePicker')).toHaveValue('2026-04-20');
  await expect(page.locator('#comic-announcer')).toHaveText(/20-04-2026 geladen/);

  await page.getByRole('button', { name: 'Vorige' }).click();
  await expect(page.locator('#DatePicker')).toHaveValue('2026-04-17');
  expect(result.proxyRequests.some(url => url.includes('20260418'))).toBe(true);
  expect(result.proxyRequests.some(url => url.includes('20260417'))).toBe(true);
  expect(result.errors).toEqual([]);
});

test('corrupt localStorage favorites recover without breaking boot', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('favs', '{bad json');
    localStorage.setItem('showfavs', 'true');
    localStorage.setItem('lastdate', 'false');
  });

  const result = await openApp(page);

  await expect(page.locator('#comic')).toHaveJSProperty('complete', true);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('favs') || '[]'))).toEqual([]);
  expect(result.errors).toEqual([]);
});

test('basic app shell performance budget stays bounded', async ({ page }) => {
  const startedAt = Date.now();
  const result = await openApp(page);
  const loadDuration = Date.now() - startedAt;
  const resourceCount = await page.evaluate(() => performance.getEntriesByType('resource').length);

  expect(loadDuration).toBeLessThan(10_000);
  expect(resourceCount).toBeLessThan(80);
  expect(result.errors).toEqual([]);
});
