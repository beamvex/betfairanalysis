// Pure helpers for Betfair horse racing win markets: country mapping, price
// parsing, the best-first order of each runner's back and lay levels, and the
// text printed for the user. Nothing here touches the browser.

export const WIN_LABEL = 'Win';

export const NOTHING_TO_MONITOR =
  'No GB or IE horse race win markets are available. Nothing to monitor.';

// Betfair's country menu labels for the countries in scope. Betfair calls
// Ireland "IRE"; this project stores it as "IE".
const COUNTRY_BY_BETFAIR_LABEL = { GB: 'GB', IRE: 'IE' };

export function toCountry(betfairLabel) {
  return Object.hasOwn(COUNTRY_BY_BETFAIR_LABEL, betfairLabel)
    ? COUNTRY_BY_BETFAIR_LABEL[betfairLabel]
    : null;
}

export function marketIdFromHref(href) {
  const match = /market\/(1\.\d+)/.exec(href || '');
  return match ? match[1] : null;
}

// A price cell reads like "3.35 £307": the decimal price, then the amount
// available at that price. The currency symbol is not stored; the cell text is
// kept so the output shows exactly what the site showed.
const PRICE_CELL = /^(\d+(?:\.\d+)?)\s*[£€]?\s*(\d[\d,]*(?:\.\d+)?)$/;

// Returns null for an empty cell (no offer at that level), otherwise
// { price, size, text }. A cell that does not match the expected shape keeps its
// text with price and size null, so nothing is silently dropped.
export function parseLevel(cellText) {
  const text = (cellText || '').replace(/\s+/g, ' ').trim();
  if (text === '') return null;
  const match = PRICE_CELL.exec(text);
  if (!match) return { price: null, size: null, text };
  return { price: Number(match[1]), size: Number(match[2].replace(/,/g, '')), text };
}

// Best back is the highest back price, best lay the lowest lay price. Levels
// without a price go last.
function bestFirst(side) {
  return (a, b) => {
    if (a.price === null || b.price === null) {
      return (a.price === null) - (b.price === null);
    }
    return side === 'back' ? b.price - a.price : a.price - b.price;
  };
}

function parseLevels(cells) {
  return cells.map(parseLevel).filter((level) => level !== null);
}

export function buildRunner({
  saddleCloth = null,
  name = null,
  jockey = null,
  backCells = [],
  layCells = [],
}) {
  return {
    saddleCloth,
    name,
    jockey,
    back: parseLevels(backCells).sort(bestFirst('back')),
    lay: parseLevels(layCells).sort(bestFirst('lay')),
  };
}

function formatRunner(runner) {
  const number = runner.saddleCloth ?? '-';
  const name = runner.name ?? '(name not shown)';
  const jockey = runner.jockey ? ` (${runner.jockey})` : '';
  const back = runner.back.map((level) => level.text).join(' | ') || 'none';
  const lay = runner.lay.map((level) => level.text).join(' | ') || 'none';
  return `  ${number} ${name}${jockey}\n      back: ${back}\n      lay:  ${lay}`;
}

export function formatMarket(market) {
  const header = `${market.country} win market ${market.marketId}: ${market.meeting}, ${market.race}`;
  const runners = market.runners.length
    ? market.runners.map(formatRunner)
    : ['  No runners shown.'];
  return [header, ...runners].join('\n');
}

export function formatSummary(markets) {
  const runnerCount = markets.reduce((total, market) => total + market.runners.length, 0);
  return `Read ${markets.length} GB or IE horse race win market(s), ${runnerCount} runner(s) in total.`;
}
