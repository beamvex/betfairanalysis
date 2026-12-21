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
// status-label. On a live pre-race page (checked 2026-12-21) that label read
// "Going In-Play". No market was in-play when this was checked, so the label that
// an in-play market shows is UNVERIFIED and is assumed to be "In-Play". Confirm it
// on a live in-play market before relying on the stop (see the README, "Betfair
// page structure"). "Going In-Play" is not in-play and does not stop a watch.
export const MARKET_STATUS_SELECTOR = 'marketview-header .market-status-label';
export const IN_PLAY_LABEL = 'In-Play';

// Betfair's labels for the countries in scope.
const COUNTRY_MENU_LABELS = ['GB', 'IRE'];

const NAV_TIMEOUT_MS = 30000;
const MEETING_TIMEOUT_MS = 10000;
const RACE_TIMEOUT_MS = 10000;
const MARKET_TIMEOUT_MS = 20000;

// Reads every GB and IE horse racing win market that the Horse Racing
// navigation lists. Returns [{ country, meeting, race, marketId, runners }].
// Markets that are not win markets are visited only to tell them apart, and
// are not returned.
export async function scanWinMarkets(context, { onWarning = () => {} } = {}) {
  const page = await context.newPage();
  try {
    const races = [];
    for (const menuLabel of COUNTRY_MENU_LABELS) {
      const country = toCountry(menuLabel);
      for (const race of await listCountryRaces(page, menuLabel, onWarning)) {
        races.push({ ...race, country });
      }
    }

    // Each race is read once. A market is listed once, under its win market id.
    const visited = new Set();
    const listed = new Set();
    const markets = [];
    for (const race of races) {
      if (visited.has(race.marketId)) continue;
      visited.add(race.marketId);
      const market = await readWinMarket(page, race, onWarning);
      if (market && !listed.has(market.marketId)) {
        listed.add(market.marketId);
        markets.push(market);
      }
    }
    return markets;
  } finally {
    // Close only the tab this program opened. The browser stays open.
    await page.close().catch(() => {});
  }
}

async function listCountryRaces(page, menuLabel, onWarning) {
  if (!(await openCountryMeetings(page, menuLabel))) return []; // None listed today.

  const meetings = await page.evaluate(() =>
    [...document.querySelectorAll('a.navigation-link.MEETING')].map((a) => ({
      nodeId: a.dataset.nodeid,
      label: a.textContent.replace(/\s+/g, ' ').trim(),
    }))
  );

  const races = [];
  for (const meeting of meetings) {
    // Opening a meeting hides the others, so each meeting is opened on a fresh
    // page load of the country.
    if (!(await openCountryMeetings(page, menuLabel))) continue;
    await page.evaluate(clickNodeById, meeting.nodeId);
    // Race node ids look like "36447052.1420": the meeting id, then the time.
    const prefix = meeting.nodeId.split(':')[1];
    const racesShown = await waitFor(page, hasRaceWithPrefix, prefix, RACE_TIMEOUT_MS);
    if (!racesShown) {
      onWarning(`No races shown for ${meeting.label}.`);
      continue;
    }
    for (const link of await readRaceLinks(page, prefix)) {
      const marketId = marketIdFromHref(link.href);
      if (!marketId) {
        onWarning(`No market link for ${meeting.label}, ${link.label}.`);
        continue;
      }
      races.push({ meeting: meeting.label, race: link.label, marketId });
    }
  }
  return races;
}

// Loads the Horse Racing page, opens the country and waits for its meetings.
// Returns false when Betfair lists no meetings for the country.
async function openCountryMeetings(page, menuLabel) {
  await page.goto(HORSE_RACING_URL, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
  await page.waitForFunction(
    () => document.querySelectorAll('a.navigation-link.MENU').length > 0,
    null,
    { timeout: NAV_TIMEOUT_MS }
  );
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
async function readWinMarket(page, race, onWarning) {
  let marketId = race.marketId;
  for (let hop = 0; hop < 2; hop += 1) {
    const view = await openMarket(page, marketId, onWarning);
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
// loaded up to twice before it is reported as having no runners.
async function openMarket(page, marketId, onWarning) {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    await page.goto(marketUrl(marketId), { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
    const loaded = await waitFor(
      page,
      () => document.querySelector('tr.runner-line') !== null,
      null,
      MARKET_TIMEOUT_MS
    );
    if (loaded) return readMarketPage(page);
  }
  onWarning(`Market ${marketId} shows no runners.`);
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
