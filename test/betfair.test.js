// Runs the page-reading code against saved copies of Betfair's markup, in
// headless Chromium. Needs the browser: npx playwright install chromium.
// Nothing here contacts Betfair: the scan tests route its URLs to the fixtures.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { marketIdFromHref } from '../src/markets.js';
import {
  HORSE_RACING_URL,
  readMarketPage,
  readRaceLinks,
  scanWinMarkets,
  scanWinMarketsWithRetry,
} from '../src/betfair.js';

let browser;
let page;

before(async () => {
  browser = await chromium.launch();
  page = await browser.newPage();
});

after(async () => {
  await browser.close();
});

async function fixture(name) {
  return readFile(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
}

async function loadFixture(name) {
  await page.setContent(await fixture(name));
}

// The win fixture with the Each Way tab selected. Its Win tab points at the
// win market 1.267008358, as on the live site, so the page can be followed.
function eachWayPage(winHtml) {
  const edited = winHtml
    .replace(
      'generic-tab generic-tab-selected small">\n        <a class="market-tab-label" href="horse-racing/market/1.267008378">Win',
      'generic-tab small">\n        <a class="market-tab-label" href="horse-racing/market/1.267008358">Win'
    )
    .replace(
      'generic-tab small">\n        <a class="market-tab-label" href="horse-racing/market/1.267008377">Each Way',
      'generic-tab generic-tab-selected small">\n        <a class="market-tab-label" href="horse-racing/market/1.267008357">Each Way'
    );
  assert.notEqual(edited, winHtml, 'the fixture must have changed');
  return edited;
}

test('reads the Win market id and the selected Win tab', async () => {
  await loadFixture('market-win.html');
  const view = await readMarketPage(page);
  assert.equal(view.label, 'Win');
  assert.equal(view.winMarketId, '1.267008378');
});

test('reads every runner with its best back and lay first, amounts included', async () => {
  await loadFixture('market-win.html');
  const { runners } = await readMarketPage(page);

  assert.equal(runners.length, 3);

  const soldier = runners[0];
  assert.equal(soldier.saddleCloth, '5');
  assert.equal(soldier.name, 'Soldier Reeves');
  assert.equal(soldier.jockey, 'Harry Skelton');
  assert.deepEqual(
    soldier.back.map((level) => [level.price, level.size]),
    [
      [3.35, 307],
      [3.3, 814],
      [3.25, 220],
    ]
  );
  assert.deepEqual(
    soldier.lay.map((level) => [level.price, level.size]),
    [
      [3.4, 860],
      [3.45, 1401],
      [3.5, 2521],
    ]
  );

  // The DOM lists this runner's back cells worst first and has an empty cell in
  // the middle. Empty cells are dropped and the levels are sorted by price.
  const feet = runners[1];
  assert.equal(feet.name, 'Feet Of A Dancer');
  assert.deepEqual(
    feet.back.map((level) => [level.price, level.size]),
    [
      [5.3, 24],
      [5.1, 56],
    ]
  );
  assert.deepEqual(
    feet.lay.map((level) => [level.price, level.size]),
    [[5.4, 58]]
  );

  // A runner with no prices shows empty ladders, not an error.
  const impose = runners[2];
  assert.equal(impose.name, 'Impose Toi');
  assert.equal(impose.jockey, null);
  assert.deepEqual(impose.back, []);
  assert.deepEqual(impose.lay, []);
});

test('reports a market that is not the Win tab as not Win', async () => {
  await page.setContent(eachWayPage(await fixture('market-win.html')));

  const view = await readMarketPage(page);
  assert.equal(view.label, 'Each Way');
  // The Win tab is still found, so the caller can follow it.
  assert.equal(view.winMarketId, '1.267008358');
});

test('lists the races under one meeting with their market ids', async () => {
  await loadFixture('horse-racing-nav.html');

  const ascot = await readRaceLinks(page, '36447052');
  assert.deepEqual(
    ascot.map((race) => [race.label, marketIdFromHref(race.href)]),
    [
      ['12:35 3m Nov Hcap Hrd', '1.267008358'],
      ['14:20 3m Grd1 Hrd', '1.267008378'],
    ]
  );

  const fakenham = await readRaceLinks(page, '36450471');
  assert.deepEqual(
    fakenham.map((race) => [race.label, marketIdFromHref(race.href)]),
    [['13:00 2m Hcap Chs', '1.267010001']]
  );

  assert.deepEqual(await readRaceLinks(page, '99999999'), []);
});

// The scan tests run the whole flow in a browser context whose Betfair URLs are
// answered from the fixtures.

test('reports no markets when Betfair lists no GB or IE meetings', async () => {
  const context = await browser.newContext();
  try {
    await context.route('https://www.betfair.com/**', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<ul><li><a class="navigation-link MENU">AUS</a></li></ul>',
      })
    );
    const warnings = [];
    const markets = await scanWinMarkets(context, { onWarning: (m) => warnings.push(m) });
    assert.deepEqual(markets, []);
    assert.deepEqual(warnings, []);
  } finally {
    await context.close();
  }
});

test('reads GB win markets and follows a race that opens on another market', async () => {
  // The 12:35 race opens on its Each Way market (1.267008357), whose Win tab is
  // 1.267008358. The Each Way page must not be returned as a market.
  const nav = (await fixture('horse-racing-nav.html')).replace(
    'market/1.267008358?nodeId=36447052',
    'market/1.267008357?nodeId=36447052'
  );
  const win = await fixture('market-win.html');
  const eachWay = eachWayPage(win);

  const context = await browser.newContext();
  try {
    await context.route('https://www.betfair.com/**', (route) => {
      const url = route.request().url();
      let body = nav;
      if (url.includes('/market/1.267008357')) body = eachWay;
      else if (url.includes('/market/')) body = win;
      route.fulfill({ contentType: 'text/html', body });
    });

    const warnings = [];
    const markets = await scanWinMarkets(context, { onWarning: (m) => warnings.push(m) });

    assert.deepEqual(warnings, []);
    assert.deepEqual(
      markets.map((m) => [m.country, m.marketId, m.meeting, m.race]),
      [
        ['GB', '1.267008358', 'Ascot 19th Dec', '12:35 3m Nov Hcap Hrd'],
        ['GB', '1.267008378', 'Ascot 19th Dec', '14:20 3m Grd1 Hrd'],
        ['GB', '1.267010001', 'Fakenham 20th Dec', '13:00 2m Hcap Chs'],
      ]
    );
    for (const market of markets) {
      assert.equal(market.runners.length, 3);
    }
  } finally {
    await context.close();
  }
});

test('a market page that cannot be opened is tried again, then skipped, and the other markets are read', async () => {
  const nav = await fixture('horse-racing-nav.html');
  const win = await fixture('market-win.html');

  const context = await browser.newContext();
  try {
    await context.route('https://www.betfair.com/**', (route) => {
      const url = route.request().url();
      if (url.includes('/market/1.267008378')) return route.abort();
      route.fulfill({ contentType: 'text/html', body: url.includes('/market/') ? win : nav });
    });

    const warnings = [];
    const markets = await scanWinMarkets(context, {
      onWarning: (m) => warnings.push(m),
      retryDelaysMs: [0, 0],
    });

    assert.deepEqual(markets.map((m) => m.marketId), ['1.267008358', '1.267010001']);
    // Two failed tries are reported as they happen, then the page is given up on.
    assert.equal(warnings.length, 3);
    assert.match(warnings[0], /Could not open market 1\.267008378 \(try 1 of 3\)/);
    assert.match(warnings[1], /Could not open market 1\.267008378 \(try 2 of 3\)/);
    assert.match(
      warnings[2],
      /Could not read Ascot 19th Dec, 14:20 3m Grd1 Hrd: could not open market 1\.267008378 after 3 tries.*Skipping it\./
    );
  } finally {
    await context.close();
  }
});

test('a scan whose Horse Racing page cannot be opened reads nothing, reports both countries and fails', async () => {
  const nav = await fixture('horse-racing-nav.html');

  const context = await browser.newContext();
  try {
    await context.route('https://www.betfair.com/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: nav })
    );
    await context.route(HORSE_RACING_URL, (route) => route.abort());

    const warnings = [];
    await assert.rejects(
      scanWinMarkets(context, { onWarning: (m) => warnings.push(m), retryDelaysMs: [0, 0] }),
      /no win market could be read/
    );
    assert.ok(
      warnings.some((m) =>
        /Could not list the GB races: could not open the Horse Racing page after 3 tries/.test(m)
      )
    );
    assert.ok(warnings.some((m) => /Could not list the IRE races/.test(m)));
  } finally {
    await context.close();
  }
});

test('a scan that reads nothing because Betfair cannot be reached is tried again, and then reads the markets', async () => {
  const nav = await fixture('horse-racing-nav.html');
  const win = await fixture('market-win.html');

  // The first scan's six loads of the Horse Racing page (three tries for each
  // country) all fail. Every later load succeeds.
  let failuresLeft = 6;
  const context = await browser.newContext();
  try {
    await context.route('https://www.betfair.com/**', (route) => {
      const url = route.request().url();
      if (url === HORSE_RACING_URL && failuresLeft > 0) {
        failuresLeft -= 1;
        return route.abort();
      }
      route.fulfill({ contentType: 'text/html', body: url.includes('/market/') ? win : nav });
    });

    const warnings = [];
    const markets = await scanWinMarketsWithRetry(context, {
      onWarning: (m) => warnings.push(m),
      retryDelaysMs: [0, 0],
      scanRetryDelaysMs: [0, 0],
    });

    assert.equal(markets.length, 3);
    assert.equal(failuresLeft, 0);
    assert.ok(
      warnings.some((m) => /The Betfair horse racing pages could not be read \(try 1 of 3\)/.test(m))
    );
  } finally {
    await context.close();
  }
});

test('a scan that still cannot be read after every try fails, and says how many tries were made', async () => {
  const context = await browser.newContext();
  try {
    await context.route('https://www.betfair.com/**', (route) => route.abort());
    await assert.rejects(
      scanWinMarketsWithRetry(context, {
        onWarning: () => {},
        retryDelaysMs: [0, 0],
        scanRetryDelaysMs: [0, 0],
      }),
      /Could not read the Betfair horse racing pages after 3 tries: no win market could be read/
    );
  } finally {
    await context.close();
  }
});
