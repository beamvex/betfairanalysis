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
