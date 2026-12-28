// Connects Playwright to a Chrome that is already running with remote
// debugging enabled, lists its open tabs, then reads the GB and IE horse racing
// win markets on Betfair through that session and prints the back and lay
// prices for every runner. It then watches those markets and appends every
// change to a runner's best back or lay price or amount to the race's file
// under RACE_DATA_DIR (default ./data). A market that goes in-play stops being
// watched, and the others carry on. A market whose tab crashes stops too, and
// the others carry on. A page that cannot be loaded is tried again before it is
// reported and skipped. Failures are reported on the console and in monitor.log
// under RACE_DATA_DIR. It runs until Ctrl+C, or until every watched market has
// stopped, by going in-play or by its tab crashing. It disconnects without
// closing the browser or the tabs that were already open.

import { chromium } from 'playwright';
import { scanWinMarketsWithRetry } from './src/betfair.js';
import { formatChange } from './src/odds-records.js';
import { createRunTracker, watchMarket } from './src/monitor.js';
import { createLog } from './src/monitor-log.js';
import { formatMarket, formatSummary, NOTHING_TO_MONITOR } from './src/markets.js';

const endpoint = process.env.CHROME_CDP_URL || 'http://localhost:9222';
const DEFAULT_DATA_DIR = 'data';
const dataDir = process.env.RACE_DATA_DIR || DEFAULT_DATA_DIR;
const log = createLog({ dataDir });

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

  let markets;
  try {
    markets = await scanWinMarketsWithRetry(context, {
      onWarning: (message) => log.warning(message),
    });
  } catch (err) {
    log.error(`${err.message}. Nothing to monitor.`);
    return 1;
  }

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
// until Ctrl+C, SIGTERM, Chrome going away, or every watched market having
// stopped (gone in-play, or its tab crashed). A market that cannot be watched is
// reported, and the others carry on.
async function monitor(browser, context, markets) {
  const watchers = [];
  const tracker = createRunTracker();

  for (const market of markets) {
    try {
      watchers.push(
        await watchMarket(context, market, {
          dataDir,
          onRecord: (record) => console.log(formatChange(market, record)),
          onWarning: (message) => log.warning(message),
          onInfo: (message) => log.info(message),
          onInPlay: () => tracker.watchStopped(),
          onCrash: () => tracker.watchStopped(),
        })
      );
      tracker.watchStarted();
    } catch (err) {
      log.warning(
        `Not monitoring ${market.marketId} (${market.meeting}, ${market.race}): ${err.message}`
      );
    }
  }
  tracker.seal();

  if (watchers.length === 0) {
    log.warning('No market could be monitored.');
    return 1;
  }

  log.info(
    `Monitoring ${watchers.length} win market(s). Changes are appended under ${dataDir}. Press Ctrl+C to stop.`
  );

  const everyMarketStopped = tracker.allStopped.then(() => ({
    code: 0,
    message: 'Nothing left to monitor: every monitored race has gone in-play or its tab has crashed.',
  }));
  const { code, level = 'info', message } = await untilStopped(browser, everyMarketStopped);
  if (level === 'warning') {
    log.warning(message);
  } else {
    log.info(message);
  }
  await Promise.all(watchers.map((watcher) => watcher.close()));
  return code;
}

// Resolves when the process is asked to stop, Chrome disconnects, or every
// watched market has stopped. Nothing here closes the browser.
function untilStopped(browser, everyMarketStopped) {
  return new Promise((resolve) => {
    process.once('SIGINT', () => resolve({ code: 0, message: 'Stopped with Ctrl+C.' }));
    process.once('SIGTERM', () => resolve({ code: 0, message: 'Stopped by SIGTERM.' }));
    browser.once('disconnected', () =>
      resolve({ code: 1, level: 'warning', message: 'Chrome disconnected. Monitoring stopped.' })
    );
    everyMarketStopped.then(resolve);
  });
}

// Flush the log before exiting, so the last messages reach the file.
run()
  .then(async (code) => {
    await log.flush();
    process.exit(code);
  })
  .catch(async (err) => {
    log.error(`Unexpected error: ${err.message}`);
    await log.flush();
    process.exit(1);
  });
