import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

async function loadFinder({ published, now = '2026-12-29T12:00:00' }) {
  const context = vm.createContext({ Date });
  for (const file of ['date-utils.js', 'latest-comic.js']) {
    vm.runInContext(await readFile(new URL(`../../${file}`, import.meta.url), 'utf8'), context);
  }
  const requested = [];
  let state = {};
  let clock = Date.parse(now);
  const key = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const dates = context.createDateUtils(() => new Date(clock));
  const createFinder = () => context.LATEST_COMIC.createLatestComicFinder({
    dates,
    load: () => JSON.parse(JSON.stringify(state)),
    save: next => { state = next; },
    backgroundTtlMs: 3600000,
  explicitTtlMs: 15 * 60000,
    now: () => clock,
    exists: async date => { requested.push(key(date)); return published.has(key(date)); }
  });
  return { createFinder, requested, key, advance: ms => { clock += ms; } };
}

test('an unpublished date is not requested again on every launch', async () => {
  const published = new Set(['2026-12-29', '2026-12-30', '2026-12-31']);
  const { createFinder, requested, key, advance } = await loadFinder({ published });

  assert.equal(key(await createFinder().find()), '2026-12-31');
  assert.deepEqual(requested, ['2027-01-01', '2026-12-31']);

  advance(30 * 60000);
  assert.equal(key(await createFinder().find()), '2026-12-31');
  assert.equal(requested.length, 2, 'a later visit must reuse what was learned');

  await createFinder().find({ explicit: true });
  assert.deepEqual(requested.slice(2), ['2027-01-01'], 'asking re-checks only the unpublished date');

  published.add('2027-01-01');
  advance(2 * 3600000);
  assert.equal(key(await createFinder().find()), '2027-01-01');
  assert.equal(requested.length, 4);
});

test('a comic published later is found even when several dates were missing', async () => {
  const published = new Set(['2026-12-29']);
  const { createFinder, requested, key, advance } = await loadFinder({ published });

  assert.equal(key(await createFinder().find()), '2026-12-29');
  const firstSearch = requested.length;
  advance(2 * 3600000);
  await createFinder().find();
  assert.deepEqual(requested.slice(firstSearch), ['2026-12-30'], 'only the next date is re-checked');

  published.add('2026-12-30').add('2026-12-31');
  advance(2 * 3600000);
  assert.equal(key(await createFinder().find()), '2026-12-31');
});

test('a quiet Saturday evening costs one request, not a walk down from next Friday', async () => {
  const published = new Set(['2027-01-02']);
  const { createFinder, requested } = await loadFinder({ published, now: '2027-01-02T20:00:00' });
  const finder = createFinder();

  finder.remember(new Date(2027, 0, 2));
  await Promise.all([finder.find(), finder.find()]);
  assert.deepEqual(requested, ['2027-01-04']);
});

test('knowledge from an earlier week is not treated as the newest comic', async () => {
  const published = new Set(['2026-12-29']);
  const { createFinder, advance, key } = await loadFinder({ published });
  const finder = createFinder();

  finder.remember(new Date(2026, 11, 29));
  advance(3 * 86400000);
  assert.equal(finder.known(), null);
  assert.equal(key(await finder.find()), '2026-12-29');
});
