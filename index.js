// Connects Playwright to a Chrome that is already running with remote
// debugging enabled, lists its open tabs, then reads the GB and IE horse racing
// win markets on Betfair through that session and prints the back and lay
// prices for every runner. It then watches those markets and appends every
// change to a runner's best back or lay price or amount to the race's file
// under RACE_DATA_DIR (default ./data). It runs until Ctrl+C. It disconnects
// without closing the browser or the tabs that were already open.

import { chromium } from 'playwright';
import { scanWinMarkets } from './src/betfair.js';
import { formatChange } from './src/odds-records.js';
import { watchMarket } from './src/monitor.js';
import { formatMarket, formatSummary, NOTHING_TO_MONITOR } from './src/markets.js';

const endpoint = process.env.CHROME_CDP_URL || 'http://localhost:9222';
const DEFAULT_DATA_DIR = 'data';

async function connect() {
  return chromium.connectOverCDP(endpoint, { timeout: 10000 });
}

function listTabs(browser) {
  return browser.contexts().flatMap((context) => context.pages());
}

async function run() {
  let browser;
  try {
    browser = await connect();
  } catch (err) {
    console.error(`Could not connect to Chrome at ${endpoint}.`);
    console.error('Start Chrome with remote debugging enabled, for example:');
    console.error(
      '  google-chrome --remote-debugging-port=9222 --user-data-dir=/tmp/chrome-debug-profile'
    );
    console.error(`Reason: ${err.message}`);
    return 1;
  }

  console.log(`Connected to Chrome at ${endpoint}.`);

  const tabs = listTabs(browser);
  console.log(`Open tabs: ${tabs.length}`);
  tabs.forEach((page, index) => {
    console.log(`${index + 1}. ${page.url()}`);
  });

  const [context] = browser.contexts();
  if (!context) {
    console.error('Chrome has no browser context to read Betfair in.');
    return 1;
  }

  const markets = await scanWinMarkets(context, {
    onWarning: (message) => console.warn(`Warning: ${message}`),
  });

  if (markets.length === 0) {
    console.log(NOTHING_TO_MONITOR);
    return 0;
  }

  for (const market of markets) {
    console.log(`\n${formatMarket(market)}`);
  }
  console.log(`\n${formatSummary(markets)}`);

  // browser.close() is deliberately not called. On a connection made with
  // connectOverCDP it may close the user's browser, so the process exits
  // instead. That drops the connection and leaves Chrome and its tabs running.
  return monitor(browser, context, markets);
}

// Watches each market's page and appends every change to its race file. Runs
// until Ctrl+C, SIGTERM, or Chrome going away.
async function monitor(browser, context, markets) {
  const dataDir = process.env.RACE_DATA_DIR || DEFAULT_DATA_DIR;
  const watchers = [];
  for (const market of markets) {
    try {
      watchers.push(
        await watchMarket(context, market, {
          dataDir,
          onRecord: (record) => console.log(formatChange(market, record)),
          onWarning: (message) => console.warn(`Warning: ${message}`),
        })
      );
    } catch (err) {
      console.warn(
        `Warning: not monitoring ${market.marketId} (${market.meeting}, ${market.race}): ${err.message}`
      );
    }
  }

  if (watchers.length === 0) {
    console.log('No market could be monitored.');
    return 1;
  }

  console.log(
    `Monitoring ${watchers.length} win market(s). Changes are appended under ${dataDir}. Press Ctrl+C to stop.`
  );
  const { code, message } = await untilStopped(browser);
  console.log(message);
  await Promise.all(watchers.map((watcher) => watcher.close()));
  return code;
}

// Resolves when the process is asked to stop or Chrome disconnects. Nothing
// here closes the browser.
function untilStopped(browser) {
  return new Promise((resolve) => {
    process.once('SIGINT', () => resolve({ code: 0, message: 'Stopped with Ctrl+C.' }));
    process.once('SIGTERM', () => resolve({ code: 0, message: 'Stopped by SIGTERM.' }));
    browser.once('disconnected', () =>
      resolve({ code: 1, message: 'Chrome disconnected. Monitoring stopped.' })
    );
  });
}

run()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(`Unexpected error: ${err.message}`);
    process.exit(1);
  });
