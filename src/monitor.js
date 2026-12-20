// Watches one Betfair win market and appends every change to its best back or
// best lay price or amount to the race file (see odds-records.js).
//
// The page's own JavaScript updates the odds. A MutationObserver installed in
// the page reports the runners when the page changes them, so nothing here
// polls or runs on a timer. Node compares each report with the last state it
// knows and appends only the changes.
//
// The selectors are the ones src/betfair.js reads a market page with.

import { marketUrl } from './betfair.js';
import { buildRunner } from './markets.js';
import { formatIsoTime, raceFilePath, recordChanges } from './odds-records.js';
import { RaceFile } from './race-file.js';

const EXPOSED_NAME = '__betfairOddsChanged';
const NAV_TIMEOUT_MS = 30000;

// Opens the market's page in `context` and starts watching it. Resolves once the
// page has loaded. `ready` resolves after the first report from the page has
// been handled and any changes written. `close()` closes the page only.
export async function watchMarket(
  context,
  market,
  { dataDir, now = new Date(), onRecord = () => {}, onWarning = () => {} } = {}
) {
  const raceFile = new RaceFile(
    raceFilePath({ dataDir, meeting: market.meeting, race: market.race, now })
  );
  let state = await raceFile.lastState();

  let markReady;
  const ready = new Promise((resolve) => {
    markReady = resolve;
  });

  // Called by the page each time its runner rows change (not on a timer).
  const onReport = async (rawRunners) => {
    if (!Array.isArray(rawRunners)) return;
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
      onWarning(`Could not record ${records.length} change(s) for ${market.marketId}: ${err.message}`);
    } finally {
      markReady();
    }
  };

  const page = await context.newPage();
  try {
    // Exposed before the page loads, so the function exists by the time the
    // page makes its first report.
    await page.exposeFunction(EXPOSED_NAME, onReport);
    await page.addInitScript(observeRunnerRows, EXPOSED_NAME);
    await page.goto(marketUrl(market.marketId), {
      waitUntil: 'domcontentloaded',
      timeout: NAV_TIMEOUT_MS,
    });
  } catch (err) {
    await page.close().catch(() => {});
    throw err;
  }

  return {
    file: raceFile.file,
    page,
    ready,
    async close() {
      await page.close().catch(() => {});
    },
  };
}

// Runs inside the page, before the page's own scripts, for each document in the
// tab. It reports the runners whenever the DOM changes, and only when the report
// differs from the previous one. Kept self-contained: it is serialised into the
// page and cannot use anything from this module.
function observeRunnerRows(exposedName) {
  if (window.top !== window) return;

  const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const cells = (row, selector) => [...row.querySelectorAll(selector)].map((cell) => text(cell));

  let lastReport = null;
  const report = () => {
    const rows = [...document.querySelectorAll('tr.runner-line')];
    if (rows.length === 0 || typeof window[exposedName] !== 'function') return;
    const runners = rows.map((row) => ({
      saddleCloth: text(row.querySelector('p.saddle-cloth')) || null,
      name: text(row.querySelector('h3.runner-name')) || null,
      jockey: text(row.querySelector('h4.jockey-name')) || null,
      backCells: cells(row, 'td.back-cell'),
      layCells: cells(row, 'td.lay-cell'),
    }));
    const json = JSON.stringify(runners);
    if (json === lastReport) return;
    lastReport = json;
    Promise.resolve(window[exposedName](runners)).catch(() => {});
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
