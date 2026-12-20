// Runs the market watcher in headless Chromium against the saved market page.
// The page's own script is simulated by changing the page's DOM, which is what
// Betfair's script does. Nothing here contacts Betfair: the page is routed to
// the fixture.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { watchMarket } from '../src/monitor.js';

const FIXTURE = new URL('./fixtures/market-win.html', import.meta.url);
const MARKET = { marketId: '1.267008378', country: 'GB', meeting: 'Ascot 19th Dec', race: '14:20 3m Grd1 Hrd' };
const NOW = new Date('2026-12-19T12:00:00Z');
const WAIT_MS = 5000;

let browser;

before(async () => {
  browser = await chromium.launch();
});

after(async () => {
  await browser.close();
});

async function openContext() {
  const html = await readFile(FIXTURE, 'utf8');
  const context = await browser.newContext();
  // Betfair serves UTF-8; declare it, or the £ in the prices is read wrongly.
  await context.route('https://www.betfair.com/**', (route) =>
    route.fulfill({ contentType: 'text/html; charset=utf-8', body: html })
  );
  return context;
}

async function tempDir() {
  return mkdtemp(join(tmpdir(), 'monitor-'));
}

// Collects records as they are written. `seen` resolves once a record matching
// the predicate has been written (or already was), and rejects after WAIT_MS.
function recorder() {
  const records = [];
  let waiting = null;
  return {
    records,
    onRecord(record) {
      records.push(record);
      if (waiting && waiting.match(record)) waiting.resolve();
    },
    seen(match) {
      return new Promise((resolve, reject) => {
        if (records.some(match)) return resolve();
        const timer = setTimeout(() => reject(new Error('no matching record was written')), WAIT_MS);
        waiting = {
          match,
          resolve: () => {
            clearTimeout(timer);
            waiting = null;
            resolve();
          },
        };
      });
    },
  };
}

// Sets the text of one price button in a runner row, as the page's script would.
// `column` is the td position in the row: 2 to 4 are the back cells, 5 to 7 the lay.
async function setPrice(page, rowIndex, column, text) {
  await page.evaluate(
    ([rowIndex, column, text]) => {
      const row = document.querySelectorAll('tr.runner-line')[rowIndex];
      row.querySelector(`td:nth-child(${column}) button`).textContent = text;
    },
    [rowIndex, column, text]
  );
}

function linesOf(text) {
  return text.split('\n').filter((line) => line !== '').map((line) => JSON.parse(line));
}

test('records the first read of each runner, then each change to its best back or lay', async () => {
  const dataDir = await tempDir();
  const context = await openContext();
  const warnings = [];
  const rec = recorder();
  let watch;
  try {
    watch = await watchMarket(context, MARKET, {
      dataDir,
      now: NOW,
      onRecord: (record) => rec.onRecord(record),
      onWarning: (message) => warnings.push(message),
    });
    await watch.ready;

    assert.deepEqual(
      rec.records.map((r) => [r.runner.saddleCloth, r.runner.name, r.back, r.lay]),
      [
        ['5', 'Soldier Reeves', { odds: 3.35, available: 307 }, { odds: 3.4, available: 860 }],
        ['8', 'Feet Of A Dancer', { odds: 5.3, available: 24 }, { odds: 5.4, available: 58 }],
        ['2', 'Impose Toi', null, null],
      ]
    );

    // Feet's second back level (5.1) is not its best price, so nothing is written.
    await setPrice(watch.page, 1, 4, '5.1 £99');
    // Feet's best back amount changes.
    await setPrice(watch.page, 1, 2, '5.3 £30');
    // Soldier's best back price moves from 3.35 to 3.4.
    await setPrice(watch.page, 0, 4, '3.4 £500');
    await rec.seen((r) => r.runner.name === 'Soldier Reeves' && r.back?.odds === 3.4);

    assert.equal(rec.records.length, 5);
    assert.deepEqual(
      rec.records.slice(3).map((r) => [r.runner.name, r.back, r.lay]),
      [
        ['Feet Of A Dancer', { odds: 5.3, available: 30 }, { odds: 5.4, available: 58 }],
        ['Soldier Reeves', { odds: 3.4, available: 500 }, { odds: 3.4, available: 860 }],
      ]
    );

    // Every record is on disk, one per line, with an ISO 8601 time that has an offset.
    const onDisk = linesOf(await readFile(join(dataDir, '2026', '12', '19', 'ascot', '1420.json'), 'utf8'));
    assert.deepEqual(onDisk, rec.records);
    for (const record of onDisk) {
      // The time is when the change was seen, so only its format is checked here.
      assert.match(record.time, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}$/);
    }
    assert.deepEqual(warnings, []);
  } finally {
    await watch?.close();
    await context.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('after a restart, keeps the file and appends only what changed since its last record', async () => {
  const dataDir = await tempDir();
  const file = join(dataDir, '2026', '12', '19', 'ascot', '1420.json');
  try {
    // First run: Soldier's best back moves to 3.4 and that is recorded.
    let context = await openContext();
    let rec = recorder();
    let watch = await watchMarket(context, MARKET, { dataDir, now: NOW, onRecord: (r) => rec.onRecord(r) });
    await watch.ready;
    await setPrice(watch.page, 0, 4, '3.4 £500');
    await rec.seen((r) => r.back?.odds === 3.4);
    await watch.close();
    await context.close();
    const beforeRestart = await readFile(file, 'utf8');
    assert.equal(linesOf(beforeRestart).length, 4);

    // Restart on the original page: Soldier's best back is 3.35 again, which is
    // a change since the last record. Nothing else has changed.
    context = await openContext();
    rec = recorder();
    watch = await watchMarket(context, MARKET, { dataDir, now: NOW, onRecord: (r) => rec.onRecord(r) });
    await watch.ready;
    assert.deepEqual(
      rec.records.map((r) => [r.runner.name, r.back.odds]),
      [['Soldier Reeves', 3.35]]
    );
    await watch.close();
    await context.close();

    const afterRestart = await readFile(file, 'utf8');
    assert.ok(afterRestart.startsWith(beforeRestart), 'the records from before the restart are kept');
    assert.equal(linesOf(afterRestart).length, 5);

    // A second restart with nothing changed appends nothing.
    context = await openContext();
    rec = recorder();
    watch = await watchMarket(context, MARKET, { dataDir, now: NOW, onRecord: (r) => rec.onRecord(r) });
    await watch.ready;
    assert.deepEqual(rec.records, []);
    await watch.close();
    await context.close();
    assert.equal(await readFile(file, 'utf8'), afterRestart);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('does not open a page for a market whose labels give no race file', async () => {
  const dataDir = await tempDir();
  const context = await openContext();
  try {
    await assert.rejects(
      watchMarket(context, { ...MARKET, meeting: 'Ascot' }, { dataDir, now: NOW }),
      /no date in the meeting name/
    );
    assert.equal(context.pages().length, 0);
  } finally {
    await context.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
