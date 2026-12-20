import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRunner,
  formatMarket,
  formatSummary,
  marketIdFromHref,
  parseLevel,
  toCountry,
} from '../src/markets.js';

test('maps Betfair country labels to project codes and rejects others', () => {
  assert.equal(toCountry('GB'), 'GB');
  assert.equal(toCountry('IRE'), 'IE');
  assert.equal(toCountry('AUS'), null);
  assert.equal(toCountry('FRA'), null);
  assert.equal(toCountry('ANTEPOST'), null);
  assert.equal(toCountry('constructor'), null);
});

test('reads the market id from a Betfair market link', () => {
  assert.equal(
    marketIdFromHref('horse-racing/market/1.267008378?nodeId=36447052'),
    '1.267008378'
  );
  assert.equal(marketIdFromHref('en/horse-racing/specials-betting-27088631'), null);
  assert.equal(marketIdFromHref(null), null);
});

test('parses a price cell into price and amount, keeping the cell text', () => {
  assert.deepEqual(parseLevel('3.35 £307'), { price: 3.35, size: 307, text: '3.35 £307' });
  assert.deepEqual(parseLevel('5 £1012'), { price: 5, size: 1012, text: '5 £1012' });
  assert.deepEqual(parseLevel('5  £1,012'), { price: 5, size: 1012, text: '5 £1,012' });
});

test('returns no level for an empty cell', () => {
  assert.equal(parseLevel(''), null);
  assert.equal(parseLevel('   '), null);
  assert.equal(parseLevel(undefined), null);
});

test('keeps the text of a cell it cannot parse, with no price', () => {
  assert.deepEqual(parseLevel('evens £5'), { price: null, size: null, text: 'evens £5' });
});

test('builds a runner with the best back first and the best lay first', () => {
  const runner = buildRunner({
    saddleCloth: '8',
    name: 'Feet Of A Dancer',
    jockey: "S. F. O'Keeffe",
    backCells: ['5.3 £24', '', '5.1 £56'],
    layCells: ['5.4 £58', '', ''],
  });

  assert.equal(runner.saddleCloth, '8');
  assert.equal(runner.name, 'Feet Of A Dancer');
  assert.equal(runner.jockey, "S. F. O'Keeffe");
  assert.deepEqual(
    runner.back.map((level) => [level.price, level.size]),
    [
      [5.3, 24],
      [5.1, 56],
    ]
  );
  assert.deepEqual(
    runner.lay.map((level) => [level.price, level.size]),
    [[5.4, 58]]
  );
});

test('gives an empty ladder when a runner has no prices', () => {
  const runner = buildRunner({ name: 'Impose Toi', backCells: ['', ''], layCells: [''] });
  assert.deepEqual(runner.back, []);
  assert.deepEqual(runner.lay, []);
});

test('puts an unparsed level after the priced levels', () => {
  const runner = buildRunner({
    name: 'X',
    backCells: ['evens £5', '4 £10'],
    layCells: [],
  });
  assert.deepEqual(
    runner.back.map((level) => level.text),
    ['4 £10', 'evens £5']
  );
});

test('formats a market with its runners and their levels', () => {
  const text = formatMarket({
    country: 'GB',
    marketId: '1.267008378',
    meeting: 'Ascot 19th Dec',
    race: '14:20 3m Grd1 Hrd',
    runners: [
      buildRunner({
        saddleCloth: '5',
        name: 'Soldier Reeves',
        jockey: 'Harry Skelton',
        backCells: ['3.25 £220', '3.3 £814', '3.35 £307'],
        layCells: ['3.4 £860', '3.45 £1401', '3.5 £2521'],
      }),
      buildRunner({ saddleCloth: '2', name: 'Impose Toi', backCells: [''], layCells: [''] }),
    ],
  });

  assert.equal(
    text,
    [
      'GB win market 1.267008378: Ascot 19th Dec, 14:20 3m Grd1 Hrd',
      '  5 Soldier Reeves (Harry Skelton)',
      '      back: 3.35 £307 | 3.3 £814 | 3.25 £220',
      '      lay:  3.4 £860 | 3.45 £1401 | 3.5 £2521',
      '  2 Impose Toi',
      '      back: none',
      '      lay:  none',
    ].join('\n')
  );
});

test('summarises the number of markets and runners read', () => {
  const market = (runners) => ({ runners: runners.map(() => ({})) });
  assert.equal(
    formatSummary([market([1, 2]), market([1])]),
    'Read 2 GB or IE horse race win market(s), 3 runner(s) in total.'
  );
});
