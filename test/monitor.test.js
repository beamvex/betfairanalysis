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
import { watchMarket, WATCH_STATUS } from '../src/monitor.js';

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

// The complete market header of a live market, saved from the page: one after the
// market went in-play (label "In-Play"), and one before the off (label "Going
// In-Play", which is not in-play). Both were captured on 2026-12-21 (UTC), see
// the fixture files and the README.
const IN_PLAY_MARKER = await readFile(new URL('./fixtures/market-header-in-play.html', import.meta.url), 'utf8');
const GOING_IN_PLAY_MARKER = await readFile(
  new URL('./fixtures/market-header-going-in-play.html', import.meta.url),
  'utf8'
);
const SECOND_MARKET = {
  marketId: '1.267010001',
  country: 'GB',
  meeting: 'Fakenham 20th Dec',
  race: '13:00 2m Hcap Chs',
};

async function fixtureHtml() {
  return readFile(FIXTURE, 'utf8');
}

// A browser context whose Betfair URLs are answered by bodyFor(url).
async function contextServing(bodyFor) {
  const context = await browser.newContext();
  await context.route('https://www.betfair.com/**', (route) =>
    route.fulfill({ contentType: 'text/html; charset=utf-8', body: bodyFor(route.request().url()) })
  );
  return context;
}

// Every message from the watches, in the order they happened. until(predicate)
// resolves once predicate(items) is true, and rejects after WAIT_MS.
function eventsCollector() {
  const items = [];
  const listeners = new Set();
  return {
    items,
    add(item) {
      items.push(item);
      for (const listener of [...listeners]) listener();
    },
    until(predicate) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          listeners.delete(check);
          reject(new Error('the expected event did not happen'));
        }, WAIT_MS);
        const check = () => {
          if (!predicate(items)) return;
          clearTimeout(timer);
          listeners.delete(check);
          resolve();
        };
        listeners.add(check);
        check();
      });
    },
  };
}

// The options that send a watch's messages to `events`, tagged with its market.
function watchOptions(events, market, dataDir) {
  return {
    dataDir,
    now: NOW,
    onRecord: (record) => events.add({ kind: 'record', market: market.marketId, record }),
    onWarning: (message) => events.add({ kind: 'warning', market: market.marketId, message }),
    onInfo: (message) => events.add({ kind: 'info', market: market.marketId, message }),
    onInPlay: () => events.add({ kind: 'in-play', market: market.marketId }),
    onCrash: () => events.add({ kind: 'crash', market: market.marketId }),
  };
}

function hasEvent(items, kind, marketId) {
  return items.some((item) => item.kind === kind && item.market === marketId);
}

function recordsOf(items, marketId) {
  return items.filter((item) => item.kind === 'record' && item.market === marketId);
}

function waitForClose(page) {
  return new Promise((resolve, reject) => {
    if (page.isClosed()) return resolve();
    const timer = setTimeout(() => reject(new Error('the tab was not closed')), WAIT_MS);
    page.once('close', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function withInPlayMarker(html) {
  const edited = html.replace(
    '<ul class="market-tabs">',
    `${IN_PLAY_MARKER}\n    <ul class="market-tabs">`
  );
  assert.notEqual(edited, html, 'the fixture must have changed');
  return edited;
}

function withoutRunners(html) {
  const edited = html.replace(/<table>[\s\S]*<\/table>/, '');
  assert.notEqual(edited, html, 'the fixture must have changed');
  return edited;
}

async function restoreRunnerTable(page, html) {
  const table = html.match(/<table>[\s\S]*<\/table>/)[0];
  await page.evaluate((table) => document.body.insertAdjacentHTML('beforeend', table), table);
}

test('"Going In-Play" and an In-Play label outside the market header do not stop the watch', async () => {
  const dataDir = await tempDir();
  const file = join(dataDir, '2026', '12', '19', 'ascot', '1420.json');
  const context = await openContext();
  const events = eventsCollector();
  let watch;
  try {
    watch = await watchMarket(context, MARKET, watchOptions(events, MARKET, dataDir));
    await watch.ready;
    await events.until(() => recordsOf(events.items, MARKET.marketId).length === 3);

    // The header says "Going In-Play", and a sidebar elsewhere says "In-Play".
    // Soldier's best back still moves to 3.4, and that is recorded.
    await watch.page.evaluate(
      ([going, sidebar]) => {
        document.body.insertAdjacentHTML('afterbegin', going);
        document.body.insertAdjacentHTML('beforeend', sidebar);
        const cell = document.querySelectorAll('tr.runner-line')[0].querySelector('td:nth-child(4) button');
        cell.textContent = '3.4 £500';
      },
      [GOING_IN_PLAY_MARKER, '<div class="sidebar"><span class="market-status-label">In-Play</span></div>']
    );
    await events.until(() =>
      recordsOf(events.items, MARKET.marketId).some((item) => item.record.back?.odds === 3.4)
    );

    assert.equal(watch.status, WATCH_STATUS.MONITORING);
    assert.equal(linesOf(await readFile(file, 'utf8')).length, 4);
    assert.deepEqual(
      events.items.filter((item) => item.kind === 'in-play' || item.kind === 'warning'),
      []
    );
  } finally {
    await watch?.close();
    await context.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('a market that is already in-play when watching starts is not recorded, and its tab is closed', async () => {
  const dataDir = await tempDir();
  const file = join(dataDir, '2026', '12', '19', 'ascot', '1420.json');
  const html = withInPlayMarker(await fixtureHtml());
  const context = await contextServing(() => html);
  const events = eventsCollector();
  let watch;
  try {
    watch = await watchMarket(context, MARKET, watchOptions(events, MARKET, dataDir));
    await watch.ready;
    await events.until((items) => hasEvent(items, 'in-play', MARKET.marketId));
    assert.equal(watch.status, WATCH_STATUS.IN_PLAY);
    await waitForClose(watch.page);
    assert.deepEqual(recordsOf(events.items, MARKET.marketId), []);
    await assert.rejects(readFile(file, 'utf8'), { code: 'ENOENT' });
  } finally {
    await watch?.close();
    await context.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('stops recording a market that goes in-play, keeps the records already written, and does not record the in-play update', async () => {
  const dataDir = await tempDir();
  const file = join(dataDir, '2026', '12', '19', 'ascot', '1420.json');
  const context = await openContext();
  const events = eventsCollector();
  let watch;
  try {
    watch = await watchMarket(context, MARKET, watchOptions(events, MARKET, dataDir));
    await watch.ready;
    await events.until(() => recordsOf(events.items, MARKET.marketId).length === 3);

    // Soldier's best back moves to 3.4 and that is recorded.
    await setPrice(watch.page, 0, 4, '3.4 £500');
    await events.until(() =>
      recordsOf(events.items, MARKET.marketId).some((item) => item.record.back?.odds === 3.4)
    );
    assert.equal(linesOf(await readFile(file, 'utf8')).length, 4);

    // In one page update, Soldier's best back moves to 3.5 and the market goes
    // in-play. The 3.5 is not recorded.
    await watch.page.evaluate((marker) => {
      const cell = document.querySelectorAll('tr.runner-line')[0].querySelector('td:nth-child(4) button');
      cell.textContent = '3.5 £600';
      document.body.insertAdjacentHTML('afterbegin', marker);
    }, IN_PLAY_MARKER);
    await events.until((items) => hasEvent(items, 'in-play', MARKET.marketId));

    assert.equal(watch.status, WATCH_STATUS.IN_PLAY);
    assert.equal(
      recordsOf(events.items, MARKET.marketId).some((item) => item.record.back?.odds === 3.5),
      false
    );
    assert.equal(linesOf(await readFile(file, 'utf8')).length, 4);
    assert.ok(
      events.items.some((item) => item.kind === 'info' && /gone in-play/.test(item.message)),
      'the stop is reported'
    );
    assert.deepEqual(
      events.items.filter((item) => item.kind === 'warning'),
      []
    );
    await waitForClose(watch.page);
  } finally {
    await watch?.close();
    await context.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('a market that goes in-play leaves the other markets monitored', async () => {
  const dataDir = await tempDir();
  const ascotFile = join(dataDir, '2026', '12', '19', 'ascot', '1420.json');
  const fakenhamFile = join(dataDir, '2026', '12', '20', 'fakenham', '1300.json');
  const context = await openContext();
  const events = eventsCollector();
  let ascot;
  let fakenham;
  try {
    ascot = await watchMarket(context, MARKET, watchOptions(events, MARKET, dataDir));
    fakenham = await watchMarket(context, SECOND_MARKET, watchOptions(events, SECOND_MARKET, dataDir));
    await ascot.ready;
    await fakenham.ready;
    await events.until(() => recordsOf(events.items, SECOND_MARKET.marketId).length === 3);

    await ascot.page.evaluate((marker) => document.body.insertAdjacentHTML('afterbegin', marker), IN_PLAY_MARKER);
    await events.until((items) => hasEvent(items, 'in-play', MARKET.marketId));

    await setPrice(fakenham.page, 0, 4, '3.4 £500');
    await events.until(() =>
      recordsOf(events.items, SECOND_MARKET.marketId).some((item) => item.record.back?.odds === 3.4)
    );

    assert.equal(ascot.status, WATCH_STATUS.IN_PLAY);
    assert.equal(fakenham.status, WATCH_STATUS.MONITORING);
    assert.equal(linesOf(await readFile(fakenhamFile, 'utf8')).length, 4);
    assert.equal(linesOf(await readFile(ascotFile, 'utf8')).length, 3);
    assert.deepEqual(
      events.items.filter((item) => item.kind === 'warning'),
      []
    );
  } finally {
    await ascot?.close();
    await fakenham?.close();
    await context.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('a tab that crashes stops its market, is reported, and the other markets carry on', async () => {
  const dataDir = await tempDir();
  const ascotFile = join(dataDir, '2026', '12', '19', 'ascot', '1420.json');
  const fakenhamFile = join(dataDir, '2026', '12', '20', 'fakenham', '1300.json');
  const context = await openContext();
  const events = eventsCollector();
  let ascot;
  let fakenham;
  try {
    ascot = await watchMarket(context, MARKET, watchOptions(events, MARKET, dataDir));
    fakenham = await watchMarket(context, SECOND_MARKET, watchOptions(events, SECOND_MARKET, dataDir));
    await ascot.ready;
    await fakenham.ready;
    await events.until(() => recordsOf(events.items, MARKET.marketId).length === 3);
    await events.until(() => recordsOf(events.items, SECOND_MARKET.marketId).length === 3);

    // The renderer of the Ascot tab dies. The command does not return while the
    // tab is open, so it is not awaited; the crash event is awaited instead.
    const cdp = await context.newCDPSession(ascot.page);
    cdp.send('Page.crash').catch(() => {});
    await events.until((items) => hasEvent(items, 'crash', MARKET.marketId));

    assert.equal(ascot.status, WATCH_STATUS.CRASHED);
    assert.equal(events.items.filter((item) => item.kind === 'crash').length, 1);
    const warnings = events.items.filter((item) => item.kind === 'warning' && item.market === MARKET.marketId);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0].message, /crashed/);
    assert.match(warnings[0].message, /no longer monitored/);

    // Fakenham is still monitored, and its changes are still recorded.
    assert.equal(fakenham.status, WATCH_STATUS.MONITORING);
    await setPrice(fakenham.page, 0, 4, '3.4 £500');
    await events.until(() =>
      recordsOf(events.items, SECOND_MARKET.marketId).some((item) => item.record.back?.odds === 3.4)
    );
    assert.equal(linesOf(await readFile(fakenhamFile, 'utf8')).length, 4);
    assert.equal(linesOf(await readFile(ascotFile, 'utf8')).length, 3);
    assert.equal(
      events.items.filter((item) => item.kind === 'warning' && item.market === SECOND_MARKET.marketId).length,
      0
    );
  } finally {
    await ascot?.close();
    await fakenham?.close();
    await context.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('reports a page with no runners once, and resumes when the runners come back', async () => {
  const dataDir = await tempDir();
  const html = await fixtureHtml();
  const context = await contextServing(() => withoutRunners(html));
  const events = eventsCollector();
  let watch;
  try {
    watch = await watchMarket(context, MARKET, {
      ...watchOptions(events, MARKET, dataDir),
      unreadableAfterMs: 50,
    });
    await watch.ready;
    await events.until((items) => items.some((item) => item.kind === 'warning'));
    const [warning] = events.items.filter((item) => item.kind === 'warning');
    assert.match(warning.message, /no runners have been shown for 0\.05 s/);
    assert.match(warning.message, /layout may have changed/);
    assert.match(warning.message, /guest/);
    assert.equal(watch.status, WATCH_STATUS.MONITORING);

    await restoreRunnerTable(watch.page, html);
    await events.until((items) =>
      items.some((item) => item.kind === 'info' && /can be read again/.test(item.message))
    );
    await events.until(() => recordsOf(events.items, MARKET.marketId).length === 3);
    assert.equal(events.items.filter((item) => item.kind === 'warning').length, 1);
  } finally {
    await watch?.close();
    await context.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('reports a page that moves away from its market, and the other markets carry on', async () => {
  const dataDir = await tempDir();
  const html = await fixtureHtml();
  const context = await contextServing((url) =>
    url.includes('/login') ? '<p>Log in to see this market.</p>' : html
  );
  const events = eventsCollector();
  let ascot;
  let fakenham;
  try {
    ascot = await watchMarket(context, MARKET, watchOptions(events, MARKET, dataDir));
    fakenham = await watchMarket(context, SECOND_MARKET, watchOptions(events, SECOND_MARKET, dataDir));
    await ascot.ready;
    await fakenham.ready;

    await ascot.page.goto('https://www.betfair.com/login');
    await events.until((items) => items.some((item) => item.kind === 'warning' && item.market === MARKET.marketId));
    assert.match(
      events.items.find((item) => item.kind === 'warning').message,
      /moved to https:\/\/www\.betfair\.com\/login/
    );
    assert.equal(ascot.status, WATCH_STATUS.MONITORING);

    await setPrice(fakenham.page, 0, 4, '3.4 £500');
    await events.until(() =>
      recordsOf(events.items, SECOND_MARKET.marketId).some((item) => item.record.back?.odds === 3.4)
    );
    assert.equal(
      events.items.filter((item) => item.kind === 'warning' && item.market === MARKET.marketId).length,
      1
    );
    assert.equal(
      events.items.filter((item) => item.kind === 'warning' && item.market === SECOND_MARKET.marketId).length,
      0
    );
  } finally {
    await ascot?.close();
    await fakenham?.close();
    await context.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('a market whose page cannot be opened fails to start, and its tab is closed', async () => {
  const dataDir = await tempDir();
  const html = await fixtureHtml();
  const context = await browser.newContext();
  await context.route('https://www.betfair.com/**', (route) =>
    route.request().url().includes(`market/${MARKET.marketId}`)
      ? route.abort()
      : route.fulfill({ contentType: 'text/html; charset=utf-8', body: html })
  );
  try {
    await assert.rejects(watchMarket(context, MARKET, { dataDir, now: NOW }));
    assert.equal(context.pages().length, 0);
  } finally {
    await context.close();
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
