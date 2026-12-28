# betfairanalysis

## chrome-debug-connect

A Node.js app that uses Playwright to connect to a local Chrome that is already
running with remote debugging enabled. It prints the open tabs, then reads the
GB and IE horse racing win markets on Betfair through that session and prints
the back and lay prices, with the amounts available, for every runner. It then
watches those markets and appends every change to the best back or best lay
price or amount to the race's file (see [Odds records](#odds-records)). It runs
until stopped, and it disconnects without closing the browser or its tabs.

### Requirements

- Node.js 24 (the version is pinned in `.nvmrc`)
- Google Chrome (or another Chromium build) started with remote debugging enabled

### Start Chrome with remote debugging

Quit any running Chrome first, then start it with a debugging port. The command
name differs by operating system.

```
google-chrome --remote-debugging-port=9222 --user-data-dir=/tmp/chrome-debug-profile
```

Chrome 136 and later ignore `--remote-debugging-port` unless `--user-data-dir`
points to a non-default profile directory, so keep the `--user-data-dir` flag.

### Install and run

From the repository root:

```
npm install
npm start
```

The app connects to `http://localhost:9222` by default. To use another endpoint,
set `CHROME_CDP_URL`:

```
CHROME_CDP_URL=http://localhost:9333 npm start
```

### Behaviour

- Connected: prints `Connected to Chrome at <endpoint>.`, then the number of
  open tabs and each tab's URL.
- Win markets: opens its own tab on the Betfair Horse Racing page, expands the
  GB and IRE countries, and reads each race's win market. It prints the market,
  then each runner with its best back and lay levels first (up to three each
  side, as the site shows them), with the amount at each price. Betfair's IRE
  label is shown as IE.
- Monitoring: after the listing, it opens one tab per win market, prints
  `Monitoring N win market(s).` and keeps running. Each change is printed as it
  is written, and appended to the race's file. Ctrl+C or SIGTERM stops it, and
  it closes only the tabs it opened. If Chrome disconnects, it stops and exits
  with status 1.
- In-play: when a market goes in-play, the program stops watching that race. It
  closes that race's tab, prints `Stopped monitoring <market>: the market has
  gone in-play. No more records will be written for it.`, and writes no more
  records for it. The records already written are kept, and the update that
  showed in-play is not recorded. The other markets carry on. When every
  monitored market has stopped (gone in-play, or its tab has crashed), it prints
  `Nothing left to monitor: every monitored race has gone in-play or its tab has
  crashed.` and exits with status 0. A market that is `Going In-Play` (the state
  before the off) is still monitored.
- Failures: when odds cannot be read, the program says so and keeps running.
  Each problem is reported once:
  - no runners are shown for 20 s: the page may still be loading, its layout may
    have changed, or the market may not be available as a guest;
  - the tab moves to another page, for example a log-in page;
  - a request the page makes to Betfair fails with a connection error: the
    network dropped, the name did not resolve, or the connection was refused or
    timed out. The odds on the page may be out of date. It is reported as
    `Lost the connection to Betfair for <market>`, and cleared with `Betfair can
    be reached again for <market>.` when a request to Betfair succeeds. A generic
    browser failure (`net::ERR_FAILED`) is not counted. The page's requests are
    watched, so nothing polls for this; it is only seen when the page makes a
    request to Betfair during the outage;
  - the tab crashes. That market is no longer monitored, its crash is reported
    once, and the others carry on.

  When runners appear again, it prints `Odds can be read again for <market>.
  Recording resumes.`

  A page that cannot be loaded is tried again: three tries in all, with a short
  wait between them, and each failed try is reported. A market whose page still
  cannot be opened is reported as `Could not read <meeting>, <race>: ...`,
  skipped, and the others are read. A market whose page cannot be opened when
  monitoring starts is reported as `Not monitoring <market>: ...`, and the others
  are monitored. If the Betfair pages are read but no market can be read at all,
  the whole scan is tried again: three scans in all, waiting 10 s and then 30 s.
  If it still reads nothing, it prints `Could not read the Betfair horse racing
  pages after 3 tries: ... Nothing to monitor.` and exits with status 1. If no
  market can be monitored, it exits with status 1.
- Log file: the start and end of monitoring, each race that goes in-play, each
  problem reading odds, and each error are also appended to `monitor.log` under
  `RACE_DATA_DIR`. Each line has the time and a level (`INFO`, `WARNING` or
  `ERROR`). The records themselves are in the race files, not in this log. If
  the log cannot be written, that is printed once on the console, and the
  program carries on.
- Nothing to monitor: if no GB or IE horse racing win market is listed, it
  prints `No GB or IE horse race win markets are available. Nothing to monitor.`
  and exits with status 0.
- Place, each-way and other non-win markets, and other sports and countries, are
  not read or printed.
- Not connected: prints `Could not connect to Chrome at <endpoint>.` with a hint
  to start Chrome with remote debugging, then exits with status 1.
- The app never launches Chrome, never logs in, never clicks a price button and
  never closes Chrome or the tabs that were already open. The tabs it opens for
  Betfair are closed when it finishes.

### Odds records

Records go under `RACE_DATA_DIR` (default `data`, relative to the directory you
start the app from; `data/` is git-ignored):

```
RACE_DATA_DIR=/path/to/races npm start
```

Each race has one file, `<year>/<month>/<day>/<meeting>/<racetime>.json`. For
example, the 14:20 race at Ascot on 19 December 2026 is:

```
data/2026/12/19/ascot/1420.json
```

- Dates and race times are UK local time (Europe/London). The date comes from
  the meeting name, for example `Ascot 19th Dec`. Betfair gives no year, so the
  year is the one that puts the date nearest to today. The race time comes from
  the race name, for example `14:20`.
- The meeting folder is the meeting name in lower case, with the date removed
  and spaces and punctuation replaced by hyphens, for example `newcastle-aw`.
- The file is JSON Lines: one record per line, and records are only appended.
  Each record is one runner's best back and best lay when they change, with an
  ISO 8601 time that carries the UK offset. A side with no offer is `null`:

  ```
  {"time":"2026-12-19T14:20:05.123+00:00","runner":{"saddleCloth":"5","name":"Soldier Reeves"},"back":{"odds":3.35,"available":307},"lay":{"odds":3.4,"available":860}}
  ```

- The first read of each runner is recorded. After that, a record is written only
  when the runner's best back or best lay price or amount changes. A change to a
  lower level of the ladder is not recorded.
- Each change is found from the page's own updates through a `MutationObserver`
  inside the page. Nothing polls the page on a timer.
- A restart reads the last record of each runner from the existing file, so it
  appends only what differs from that. Earlier records are never changed or
  deleted. The time on a record is when the program saw the change, which after
  a restart can be later than when the price actually moved.
- A race whose name or meeting label gives no date or start time is not
  monitored, and a warning says why.
- Records stop when the market goes in-play (see [Behaviour](#behaviour)). A
  market that is already in-play when the program starts gets no records.

### Tests

Install the Chromium build that Playwright uses once, then run the tests. On a
bare Debian or Ubuntu machine, the browser also needs its system libraries:

```
npx playwright install chromium
npx playwright install-deps chromium   # only if Chromium fails to start
npm test
```

The tests run the page-reading and monitoring code against trimmed copies of
Betfair's markup in `test/fixtures/`. They do not contact Betfair.

### Betfair page structure

The selectors that read Betfair are in `src/betfair.js`, with notes on the markup
they depend on. Betfair can change its page structure without warning. If the
program stops finding markets, check those selectors against the live page
first.

The in-play check reads the market's status label in its header
(`MARKET_STATUS_SELECTOR` and `IN_PLAY_LABEL` in `src/betfair.js`). Before the off
the label reads `Going In-Play`, which does not stop a race. Once the market is
in-play it reads `In-Play` (class `market-inplay`). Both were seen on live
Wolverhampton markets on 2026-12-21 (UTC), and the complete headers are kept in
`test/fixtures/market-header-in-play.html` and
`test/fixtures/market-header-going-in-play.html`.

After the off the label is not steady. On 2026-12-21, the 16:30 Wolverhampton
market showed `In-Play` and `Going In-Play` in turn for about a minute, and two
tabs on the same market changed at different times. The watch stops at the first
`In-Play` that its own tab shows. In that run, the watch's own tab showed
`In-Play` at 16:31:46 UTC and wrote no records after that, but another tab had
shown `In-Play` at 16:31:03, and the watch wrote records up to 16:31:31. So
records can be written for a short time after a market has gone in-play
elsewhere.
