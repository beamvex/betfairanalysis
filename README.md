# betfairanalysis

## chrome-debug-connect

A Node.js app that uses Playwright to connect to a local Chrome that is already
running with remote debugging enabled. It prints the open tabs, then reads the
GB and IE horse racing win markets on Betfair through that session and prints
the back and lay prices, with the amounts available, for every runner. It
disconnects without closing the browser or its tabs.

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
- Nothing to monitor: if no GB or IE horse racing win market is listed, it
  prints `No GB or IE horse race win markets are available. Nothing to monitor.`
  and exits with status 0.
- Place, each-way and other non-win markets, and other sports and countries, are
  not read or printed.
- Not connected: prints `Could not connect to Chrome at <endpoint>.` with a hint
  to start Chrome with remote debugging, then exits with status 1.
- The app never launches Chrome, never logs in, never clicks a price button and
  never closes Chrome or the tabs that were already open. The tab it opens for
  Betfair is closed when it finishes.

### Tests

Install the Chromium build that Playwright uses once, then run the tests:

```
npx playwright install chromium
npm test
```

The tests run the page-reading code against trimmed copies of Betfair's markup
in `test/fixtures/`. They do not contact Betfair.

### Betfair page structure

The selectors that read Betfair are in `src/betfair.js`, with notes on the markup
they depend on. Betfair can change its page structure without warning. If the
program stops finding markets, check those selectors against the live page
first.
