// Reads GB and IE horse racing win markets from the Betfair Exchange website,
// through a page opened in the Chrome session that index.js connected to.
//
// This code only reads. It expands navigation nodes and reads prices. It never
// clicks a price button, never logs in and never changes an account.
//
// Page structure (checked on the live site, 2026-12-19; Betfair can change it):
// - The Horse Racing navigation lists countries as `a.navigation-link.MENU`
//   (text "GB", "IRE", ...). Opening one country shows its meetings as
//   `a.navigation-link.MEETING`, and opening a meeting shows its races as
//   `a.navigation-link.RACE`, whose href holds the market id.
// - Opening one country hides the others, so each country is read on a fresh
//   page load.
// - A market page has a tab strip (`a.market-tab-label`, selected one in
//   `li.generic-tab-selected`). The "Win" tab is the win market.
// - Each runner is a `tr.runner-line` with `p.saddle-cloth`, `h3.runner-name`
//   and `h4.jockey-name`. Its back prices are `td.back-cell`, lay prices
//   `td.lay-cell`, and each cell's text is "price amount", e.g. "3.35 £307".

import { buildRunner, marketIdFromHref, toCountry, WIN_LABEL } from './markets.js';

export const HORSE_RACING_URL = 'https://www.betfair.com/exchange/plus/en/horse-racing-betting-7';

export function marketUrl(marketId) {
  return `https://www.betfair.com/exchange/plus/horse-racing/market/${marketId}`;
}

// How a market page shows that the market has gone in-play. The market's own
// header holds its status: marketview-header > div.market-status > span.market-
// status-label. Before the off that label reads "Going In-Play", which is not
// in-play and does not stop a watch. Once the market is in-play it reads
// "In-Play" (class market-inplay). Both were seen on live markets on 2026-12-21
// (UTC); see the README, "Betfair page structure".
export const MARKET_STATUS_SELECTOR = 'marketview-header .market-status-label';
export const IN_PLAY_LABEL = 'In-Play';

// Betfair's labels for the countries in scope.
const COUNTRY_MENU_LABELS = ['GB', 'IRE'];

const NAV_TIMEOUT_MS = 30000;
const MEETING_TIMEOUT_MS = 10000;
const RACE_TIMEOUT_MS = 10000;
const MARKET_TIMEOUT_MS = 20000;

// A page that cannot be loaded (Betfair unreachable, a timeout) is tried this
// many times in all, waiting LOAD_RETRY_DELAYS_MS between the tries. A scan that
// reads nothing because of problems is tried SCAN_ATTEMPTS times in all, waiting
// SCAN_RETRY_DELAYS_MS between them. After that the failure is reported.
export const LOAD_ATTEMPTS = 3;
export const LOAD_RETRY_DELAYS_MS = [2000, 5000];
export const SCAN_ATTEMPTS = 3;
export const SCAN_RETRY_DELAYS_MS = [10000, 30000];

// Chrome shows a failed load as an error page, and it finishes doing so a moment
// after goto has rejected. A navigation that starts before then is interrupted by
// it, so the page is given this long to settle after every failed load.
const LOAD_SETTLE_MS = 1000;

// Reads every GB and IE horse racing win market that the Horse Racing
// navigation lists. Returns [{ country, meeting, race, marketId, runners }].
// Markets that are not win markets are visited only to tell them apart, and
// are not returned.
//
// A page that cannot be read is reported through onWarning and skipped, and the
// other pages are still read. Returns [] when Betfair lists no GB or IE win
// market. Throws when problems were reported and no market could be read, so the
// caller can tell a failed scan from an empty list.
export async function scanWinMarkets(
  context,
  { onWarning = () => {}, retryDelaysMs = LOAD_RETRY_DELAYS_MS } = {}
) {
  let problems = 0;
  const opts = {
    onWarning: (message) => {
      problems += 1;
      onWarning(message);
    },
    retryDelaysMs,
  };

  const page = await context.newPage();
  try {
    const races = [];
    for (const menuLabel of COUNTRY_MENU_LABELS) {
      const country = toCountry(menuLabel);
      try {
        for (const race of await listCountryRaces(page, menuLabel, opts)) {
          races.push({ ...race, country });
        }
      } catch (err) {
        opts.onWarning(`Could not list the ${menuLabel} races: ${err.message}. Skipping them.`);
      }
    }

    // Each race is read once. A market is listed once, under its win market id.
    const visited = new Set();
    const listed = new Set();
    const markets = [];
    for (const race of races) {
      if (visited.has(race.marketId)) continue;
      visited.add(race.marketId);
      let market = null;
      try {
        market = await readWinMarket(page, race, opts);
      } catch (err) {
        opts.onWarning(`Could not read ${race.meeting}, ${race.race}: ${err.message}. Skipping it.`);
      }
      if (market && !listed.has(market.marketId)) {
        listed.add(market.marketId);
        markets.push(market);
      }
    }

    if (markets.length === 0 && problems > 0) {
      throw new Error('no win market could be read');
    }
    return markets;
  } finally {
    // Close only the tab this program opened. The browser stays open.
    await page.close().catch(() => {});
  }
}

// scanWinMarkets, tried again when it fails, after the waits in
// scanRetryDelaysMs. Throws once SCAN_ATTEMPTS scans have failed.
export async function scanWinMarketsWithRetry(
  context,
  {
    onWarning = () => {},
    retryDelaysMs = LOAD_RETRY_DELAYS_MS,
    scanRetryDelaysMs = SCAN_RETRY_DELAYS_MS,
  } = {}
) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await scanWinMarkets(context, { onWarning, retryDelaysMs });
    } catch (err) {
      if (attempt >= SCAN_ATTEMPTS) {
        throw new Error(
          `Could not read the Betfair horse racing pages after ${attempt} tries: ${err.message}`
        );
      }
      const delayMs = scanRetryDelaysMs[attempt - 1] ?? 0;
      onWarning(
        `The Betfair horse racing pages could not be read (try ${attempt} of ${SCAN_ATTEMPTS}): ${err.message}. ` +
          `Trying again in ${delayMs / 1000} s.`
      );
      await sleep(delayMs);
    }
  }
}

// Opens url in the page. A load that fails (Betfair unreachable, a timeout) is
// reported through onWarning and tried again after the waits in retryDelaysMs,
// until LOAD_ATTEMPTS tries have failed; then it throws. After a failure,
// isWanted() is checked: when it returns false the caller has stopped waiting for
// this page, so the failure is not an error and nothing is thrown.
export async function gotoWithRetry(
  page,
  url,
  what,
  { onWarning = () => {}, retryDelaysMs = LOAD_RETRY_DELAYS_MS, isWanted = () => true } = {}
) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
      return;
    } catch (err) {
      if (!isWanted()) return;
      const reason = firstLine(err.message);
      // The page must settle before any later navigation, including the one that
      // reports this failure, so that the next market is not interrupted.
      await sleep(LOAD_SETTLE_MS);
      if (!isWanted()) return;
      if (attempt >= LOAD_ATTEMPTS) {
        throw new Error(`could not open ${what} after ${attempt} tries: ${reason}`);
      }
      onWarning(`Could not open ${what} (try ${attempt} of ${LOAD_ATTEMPTS}): ${reason}. Trying again.`);
      await sleep(retryDelaysMs[attempt - 1] ?? 0);
      if (!isWanted()) return;
    }
  }
}

async function listCountryRaces(page, menuLabel, opts) {
  if (!(await openCountryMeetings(page, menuLabel, opts))) return []; // None listed today.

  const meetings = await page.evaluate(() =>
    [...document.querySelectorAll('a.navigation-link.MEETING')].map((a) => ({
      nodeId: a.dataset.nodeid,
      label: a.textContent.replace(/\s+/g, ' ').trim(),
    }))
  );

  const races = [];
  for (const meeting of meetings) {
    // Opening a meeting hides the others, so each meeting is opened on a fresh
    // page load of the country. A meeting that fails is reported and skipped.
    try {
      if (!(await openCountryMeetings(page, menuLabel, opts))) continue;
      await page.evaluate(clickNodeById, meeting.nodeId);
      // Race node ids look like "36447052.1420": the meeting id, then the time.
      const prefix = meeting.nodeId.split(':')[1];
      const racesShown = await waitFor(page, hasRaceWithPrefix, prefix, RACE_TIMEOUT_MS);
      if (!racesShown) {
        opts.onWarning(`No races shown for ${meeting.label}.`);
        continue;
      }
      for (const link of await readRaceLinks(page, prefix)) {
        const marketId = marketIdFromHref(link.href);
        if (!marketId) {
          opts.onWarning(`No market link for ${meeting.label}, ${link.label}.`);
          continue;
        }
        races.push({ meeting: meeting.label, race: link.label, marketId });
      }
    } catch (err) {
      opts.onWarning(`Could not list the races for ${meeting.label}: ${err.message}. Skipping it.`);
    }
  }
  return races;
}

// Loads the Horse Racing page, opens the country and waits for its meetings.
// Returns false when Betfair lists no meetings for the country. Throws when the
// page cannot be opened, or shows no country menu (its layout may have changed).
async function openCountryMeetings(page, menuLabel, opts) {
  await gotoWithRetry(page, HORSE_RACING_URL, 'the Horse Racing page', opts);
  const menuShown = await waitFor(
    page,
    () => document.querySelectorAll('a.navigation-link.MENU').length > 0,
    null,
    NAV_TIMEOUT_MS
  );
  if (!menuShown) {
    throw new Error('the Horse Racing page shows no country menu, so its layout may have changed');
  }
  const opened = await page.evaluate(clickMenuByText, menuLabel);
  if (!opened) return false;
  return waitFor(
    page,
    () => document.querySelectorAll('a.navigation-link.MEETING').length > 0,
    null,
    MEETING_TIMEOUT_MS
  );
}

// Reads the race links under one meeting. Exported so the DOM can be tested
// against a saved page.
export async function readRaceLinks(page, meetingPrefix) {
  return page.evaluate((prefix) =>
    [...document.querySelectorAll('a.navigation-link.RACE')]
      .filter((a) => (a.dataset.nodeid || '').startsWith(`${prefix}.`))
      .map((a) => ({
        label: a.textContent.replace(/\s+/g, ' ').trim(),
        href: a.getAttribute('href'),
      })),
    meetingPrefix
  );
}

// Opens the race's market. A race page opens on whichever market is selected,
// so if that is not the Win market, the Win tab is followed once.
async function readWinMarket(page, race, opts) {
  let marketId = race.marketId;
  for (let hop = 0; hop < 2; hop += 1) {
    const view = await openMarket(page, marketId, opts);
    if (!view) return null;
    if (view.label === WIN_LABEL) {
      return {
        country: race.country,
        meeting: race.meeting,
        race: race.race,
        marketId,
        runners: view.runners,
      };
    }
    if (!view.winMarketId || view.winMarketId === marketId) return null;
    marketId = view.winMarketId;
  }
  return null;
}

// Betfair sometimes renders the runners after the timeout, so a market is
// loaded up to twice before it is reported as having no runners. A page that
// cannot be loaded at all is tried again by gotoWithRetry, then throws.
async function openMarket(page, marketId, opts) {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    await gotoWithRetry(page, marketUrl(marketId), `market ${marketId}`, opts);
    const loaded = await waitFor(
      page,
      () => document.querySelector('tr.runner-line') !== null,
      null,
      MARKET_TIMEOUT_MS
    );
    if (loaded) return readMarketPage(page);
  }
  opts.onWarning(`Market ${marketId} shows no runners.`);
  return null;
}

// Reads the open market page: which tab is selected, the Win market's id, and
// every runner with its back and lay levels (best first).
export async function readMarketPage(page) {
  const view = await page.evaluate(() => {
    const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
    const selected = document.querySelector('li.generic-tab-selected a.market-tab-label');
    const winTab = [...document.querySelectorAll('a.market-tab-label')].find(
      (a) => text(a) === 'Win'
    );
    const winMatch = winTab ? /market\/(1\.\d+)/.exec(winTab.getAttribute('href') || '') : null;
    return {
      selectedLabel: selected ? text(selected) : null,
      titleLabel: /\bWin Betting Odds\b/.test(document.title) ? 'Win' : null,
      winMarketId: winMatch ? winMatch[1] : null,
      runners: [...document.querySelectorAll('tr.runner-line')].map((row) => ({
        saddleCloth: text(row.querySelector('p.saddle-cloth')) || null,
        name: text(row.querySelector('h3.runner-name')) || null,
        jockey: text(row.querySelector('h4.jockey-name')) || null,
        backCells: [...row.querySelectorAll('td.back-cell')].map((cell) => text(cell)),
        layCells: [...row.querySelectorAll('td.lay-cell')].map((cell) => text(cell)),
      })),
    };
  });

  return {
    label: view.selectedLabel ?? view.titleLabel,
    winMarketId: view.winMarketId,
    runners: view.runners.map(buildRunner),
  };
}

// The helpers below run inside the page, so they must not use variables from
// this module.

function clickMenuByText(text) {
  const menu = [...document.querySelectorAll('a.navigation-link.MENU')].find(
    (a) => a.textContent.replace(/\s+/g, ' ').trim() === text
  );
  if (!menu) return false;
  menu.click();
  return true;
}

function clickNodeById(nodeId) {
  const node = [...document.querySelectorAll('a.navigation-link')].find(
    (a) => a.dataset.nodeid === nodeId
  );
  if (node) node.click();
}

function hasRaceWithPrefix(prefix) {
  return [...document.querySelectorAll('a.navigation-link.RACE')].some((a) =>
    (a.dataset.nodeid || '').startsWith(`${prefix}.`)
  );
}

// Returns true when the condition is met, false on timeout, and rethrows any
// other error.
async function waitFor(page, condition, arg, timeout) {
  try {
    await page.waitForFunction(condition, arg, { timeout });
    return true;
  } catch (err) {
    if (err.name === 'TimeoutError') return false;
    throw err;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// The first line of a Playwright error message, without its call log.
function firstLine(message) {
  return String(message).split('\n')[0];
}
