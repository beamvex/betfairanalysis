// Watches one Betfair win market and appends every change to its best back or
// best lay price or amount to the race file (see odds-records.js).
//
// The page's own JavaScript updates the odds. A MutationObserver installed in
// the page reports the runners, and whether the market is in-play, when the page
// changes, so nothing here polls the page. Node compares each report with the
// last state it knows and appends only the changes.
//
// A watch ends in one of these ways. None of them affects another watch:
// - The market goes in-play. The watch stops, its tab is closed, and nothing
//   more is recorded for it. onInPlay is called once. A market that is already
//   in-play when the watch starts is handled the same way.
// - The tab crashes. Odds cannot be read from a crashed tab, so the watch ends,
//   the crash is reported, and onCrash is called once.
//
// The market page is loaded with retries, as src/betfair.js loads its pages. If
// it still cannot be loaded, the watch is not started and the error is thrown.
//
// Otherwise the watch carries on while odds cannot be read, and reports each
// problem once through onWarning:
// - The page shows no runners for a while. The page layout may have changed, or
//   the market may not be available as a guest.
// - The page moves away from the market, for example to a log-in page.
// - A request the page makes to Betfair fails, for example because the network
//   dropped or Betfair cannot be reached. The page may keep showing old odds.
//   The loss is cleared, through onInfo, when a request to Betfair succeeds.
// The observer stays in place, so records resume if runners come back, and
// onInfo says so.
//
// The only timer is a one-shot wait that starts while no runners are shown. It
// never reads the page on an interval. The lost connection is seen from the
// page's own request events.
//
// The selectors are the ones src/betfair.js reads a market page with.

import {
  gotoWithRetry,
  IN_PLAY_LABEL,
  LOAD_RETRY_DELAYS_MS,
  MARKET_STATUS_SELECTOR,
  marketUrl,
} from './betfair.js';
import { buildRunner } from './markets.js';
import { formatIsoTime, raceFilePath, recordChanges } from './odds-records.js';
import { RaceFile } from './race-file.js';

const EXPOSED_NAME = '__betfairOddsChanged';
const NAV_TIMEOUT_MS = 30000;

// Requests the page makes to Betfair that count for a lost connection: its data
// calls and its own document. Images, scripts and requests to other hosts do not.
const BETFAIR_REQUEST_TYPES = new Set(['xhr', 'fetch', 'document']);
// The failures that mean Betfair cannot be reached. A generic failure
// (net::ERR_FAILED) does not count: Chrome gives it for many causes, and on the
// live site it came up for a Betfair host while the connection was fine.
const CONNECTION_LOST_FAILURES = new Set([
  'net::ERR_INTERNET_DISCONNECTED',
  'net::ERR_NAME_NOT_RESOLVED',
  'net::ERR_NETWORK_CHANGED',
  'net::ERR_ADDRESS_UNREACHABLE',
  'net::ERR_CONNECTION_REFUSED',
  'net::ERR_CONNECTION_TIMED_OUT',
  'net::ERR_TIMED_OUT',
]);

// How long the page may show no runners before odds are reported as unreadable.
export const UNREADABLE_AFTER_MS = 20000;

// The states a watch can be in. Only a 'monitoring' watch records changes.
export const WATCH_STATUS = Object.freeze({
  MONITORING: 'monitoring',
  IN_PLAY: 'in-play',
  CRASHED: 'crashed',
  CLOSED: 'closed',
});

// Counts the watches of one run. `allStopped` resolves once the run has started
// every market (seal() has been called) and each watch it started has stopped,
// either because its market went in-play or because its tab crashed, so there is
// nothing left to monitor. A market that failed to start is not counted; index.js
// reports it.
export function createRunTracker() {
  let started = 0;
  let stopped = 0;
  let sealed = false;
  let resolveAllStopped;
  const allStopped = new Promise((resolve) => {
    resolveAllStopped = resolve;
  });
  const check = () => {
    if (sealed && started > 0 && stopped === started) resolveAllStopped();
  };
  return {
    allStopped,
    // A watch that was started. Called once watchMarket has resolved.
    watchStarted() {
      started += 1;
    },
    // A watch that has stopped. May come before watchStarted for the same watch,
    // when the market is in-play, or its tab crashes, while its page loads; seal()
    // settles that.
    watchStopped() {
      stopped += 1;
      check();
    },
    // Called once every market has been started or has failed to start.
    seal() {
      sealed = true;
      check();
    },
  };
}

// Opens the market's page in `context` and starts watching it. Resolves once the
// page has loaded, including when the market is already in-play. Rejects if the
// page cannot be opened, and then closes its tab. `ready` resolves after the
// first report from the page has been handled, or when the watch ends. `close()`
// closes the page only.
export async function watchMarket(
  context,
  market,
  {
    dataDir,
    now = new Date(),
    unreadableAfterMs = UNREADABLE_AFTER_MS,
    retryDelaysMs = LOAD_RETRY_DELAYS_MS,
    onRecord = () => {},
    onWarning = () => {},
    onInfo = () => {},
    onInPlay = () => {},
    onCrash = () => {},
  } = {}
) {
  const label = `${market.marketId} (${market.meeting}, ${market.race})`;
  const raceFile = new RaceFile(
    raceFilePath({ dataDir, meeting: market.meeting, race: market.race, now })
  );
  let state = await raceFile.lastState();

  let status = WATCH_STATUS.MONITORING;
  // True once the first page load has finished.
  let loaded = false;
  // True while the last report from the page had runners.
  let runnersShown = false;
  // True once a problem reading odds has been reported and not yet cleared.
  let reportedUnreadable = false;
  let unreadableTimer = null;

  let markReady;
  const ready = new Promise((resolve) => {
    markReady = resolve;
  });

  const cancelUnreadableTimer = () => {
    clearTimeout(unreadableTimer);
    unreadableTimer = null;
  };

  // Starts the one-shot wait that reports the page as unreadable if no runners
  // appear in time.
  const waitForRunners = () => {
    if (status !== WATCH_STATUS.MONITORING || runnersShown || reportedUnreadable) return;
    if (unreadableTimer) return;
    unreadableTimer = setTimeout(() => {
      unreadableTimer = null;
      if (status !== WATCH_STATUS.MONITORING || runnersShown || reportedUnreadable) return;
      reportedUnreadable = true;
      onWarning(
        `Cannot read odds for ${label}: no runners have been shown for ${unreadableAfterMs / 1000} s. ` +
          'The page may still be loading, its layout may have changed, or the market may not be ' +
          'available as a guest. Still watching; records resume when runners appear.'
      );
    }, unreadableAfterMs);
  };

  const showRunners = () => {
    runnersShown = true;
    cancelUnreadableTimer();
    if (reportedUnreadable) {
      reportedUnreadable = false;
      onInfo(`Odds can be read again for ${label}. Recording resumes.`);
    }
  };

  const noRunners = () => {
    runnersShown = false;
    waitForRunners();
  };

  const stopForInPlay = () => {
    if (status !== WATCH_STATUS.MONITORING) return;
    status = WATCH_STATUS.IN_PLAY;
    cancelUnreadableTimer();
    onInfo(`Stopped monitoring ${label}: the market has gone in-play. No more records will be written for it.`);
    markReady();
    onInPlay(market);
    void closeTab();
  };

  // Called by the page each time its runner rows or market status change (not on
  // a timer). It handles one report at a time, in the order they arrive.
  const onPageUpdate = async (update) => {
    if (status !== WATCH_STATUS.MONITORING) return;
    try {
      // The update that shows the market in-play is not recorded: records stop
      // at the in-play change.
      if (update?.inPlay) {
        stopForInPlay();
        return;
      }
      const rawRunners = Array.isArray(update?.runners) ? update.runners : [];
      if (rawRunners.length === 0) {
        noRunners();
        return;
      }
      showRunners();
      const { records, state: next } = recordChanges(
        state,
        rawRunners.map(buildRunner),
        formatIsoTime(new Date())
      );
      state = next;
      try {
        await raceFile.append(records);
        records.forEach((record) => onRecord(record));
      } catch (err) {
        onWarning(`Could not record ${records.length} change(s) for ${label}: ${err.message}`);
      }
    } catch (err) {
      onWarning(`Could not process the odds for ${label}: ${err.message}`);
    } finally {
      markReady();
    }
  };

  const page = await context.newPage();
  const closeTab = () => page.close().catch(() => {});

  page.on('crash', () => {
    if (status !== WATCH_STATUS.MONITORING) return;
    status = WATCH_STATUS.CRASHED;
    cancelUnreadableTimer();
    markReady();
    onWarning(
      `The tab for ${label} crashed. Odds can no longer be read for it, so it is no longer monitored. Other markets are not affected.`
    );
    onCrash(market);
  });

  // A redirect away from the market, for example to a log-in page, means its odds
  // cannot be read from this tab.
  page.on('framenavigated', (frame) => {
    if (!loaded || status !== WATCH_STATUS.MONITORING || frame !== page.mainFrame()) return;
    if (frame.url().includes(`market/${market.marketId}`)) return;
    runnersShown = false;
    reportedUnreadable = true;
    cancelUnreadableTimer();
    onWarning(
      `The tab for ${label} moved to ${frame.url()}, where the market is not shown, so its odds cannot be read there. ` +
        'Still watching; records resume if the market is shown again.'
    );
  });

  // A request the page makes to Betfair that fails (the network dropped, or
  // Betfair cannot be reached) means the odds on the page may be out of date. The
  // page's own requests are watched, so nothing here polls. The loss is reported
  // once, and cleared when a request to Betfair succeeds again.
  let connectionLost = false;
  page.on('requestfailed', (request) => {
    if (!loaded || status !== WATCH_STATUS.MONITORING || !isBetfairRequest(request)) return;
    const reason = request.failure()?.errorText;
    if (connectionLost || !CONNECTION_LOST_FAILURES.has(reason)) return;
    connectionLost = true;
    onWarning(
      `Lost the connection to Betfair for ${label}: a request to ${new URL(request.url()).host} failed ` +
        `(${reason}). The odds shown may be out of date. Still watching; a new loss is reported when it happens.`
    );
  });
  page.on('requestfinished', (request) => {
    if (!connectionLost || status !== WATCH_STATUS.MONITORING || !isBetfairRequest(request)) return;
    connectionLost = false;
    onInfo(`Betfair can be reached again for ${label}.`);
  });

  try {
    // Exposed before the page loads, so the function exists by the time the
    // page makes its first report.
    await page.exposeFunction(EXPOSED_NAME, onPageUpdate);
    await page.addInitScript(observeRunnerRows, {
      exposedName: EXPOSED_NAME,
      statusSelector: MARKET_STATUS_SELECTOR,
      inPlayLabel: IN_PLAY_LABEL,
    });
    // A page that fails to load is tried again. If the market goes in-play or
    // the tab crashes while it loads, the retry stops and the watch ends as below.
    await gotoWithRetry(page, marketUrl(market.marketId), `the page for market ${market.marketId}`, {
      onWarning,
      retryDelaysMs,
      isWanted: () => status === WATCH_STATUS.MONITORING,
    });
  } catch (err) {
    // A market that goes in-play, or whose tab crashes, during the load stops the
    // watch, and that makes this navigation fail. That is not an error for this
    // watch: it is returned in its stopped state, as it would be later on.
    if (status === WATCH_STATUS.MONITORING) {
      await closeTab();
      throw err;
    }
  }
  loaded = true;
  // A page that never shows runners, for example a page that did not load at
  // all, sends no report, so the wait starts here as well.
  waitForRunners();

  return {
    file: raceFile.file,
    page,
    ready,
    get status() {
      return status;
    },
    async close() {
      if (status === WATCH_STATUS.MONITORING) status = WATCH_STATUS.CLOSED;
      cancelUnreadableTimer();
      markReady();
      await closeTab();
    },
  };
}

// True for a request the page makes to Betfair's own hosts, of a type that carries
// the market's data, as opposed to images or other hosts.
function isBetfairRequest(request) {
  if (!BETFAIR_REQUEST_TYPES.has(request.resourceType())) return false;
  try {
    const { hostname } = new URL(request.url());
    return hostname === 'betfair.com' || hostname.endsWith('.betfair.com');
  } catch {
    return false;
  }
}

// Runs inside the page, before the page's own scripts, for each document in the
// tab. It reports the runners and whether the market is in-play whenever the DOM
// changes, and only when the report differs from the previous one. Kept
// self-contained: it is serialised into the page and cannot use anything from
// this module.
function observeRunnerRows({ exposedName, statusSelector, inPlayLabel }) {
  if (window.top !== window) return;

  const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const cells = (row, selector) => [...row.querySelectorAll(selector)].map((cell) => text(cell));

  let lastReport = null;
  const report = () => {
    if (typeof window[exposedName] !== 'function') return;
    // Exact match, so "Going In-Play" (the state before the off) does not count.
    const inPlay = [...document.querySelectorAll(statusSelector)].some(
      (el) => text(el).toLowerCase() === inPlayLabel.toLowerCase()
    );
    const runners = [...document.querySelectorAll('tr.runner-line')].map((row) => ({
      saddleCloth: text(row.querySelector('p.saddle-cloth')) || null,
      name: text(row.querySelector('h3.runner-name')) || null,
      jockey: text(row.querySelector('h4.jockey-name')) || null,
      backCells: cells(row, 'td.back-cell'),
      layCells: cells(row, 'td.lay-cell'),
    }));
    const update = { inPlay, runners };
    const json = JSON.stringify(update);
    if (json === lastReport) return;
    lastReport = json;
    Promise.resolve(window[exposedName](update)).catch(() => {});
  };

  // Observing starts once the HTML is parsed, so the first report describes the
  // whole document. Before that, a large page arriving in chunks could be
  // reported while the parser is still adding its rows.
  const start = () => {
    new MutationObserver(report).observe(document, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
    report();
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
}
