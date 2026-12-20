import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRunner } from '../src/markets.js';
import {
  bestOffer,
  formatChange,
  formatIsoTime,
  lastStateFromLines,
  meetingFolder,
  raceDateFromMeetingLabel,
  raceFilePath,
  raceTimeFromLabel,
  recordChanges,
} from '../src/odds-records.js';

const DEC_19_AFTERNOON = new Date('2026-12-19T12:00:00Z');

test('writes ISO 8601 times with the UK offset, GMT and BST', () => {
  assert.equal(formatIsoTime(new Date('2026-12-19T14:20:05.123Z')), '2026-12-19T14:20:05.123+00:00');
  assert.equal(formatIsoTime(new Date('2026-07-01T13:00:00Z')), '2026-07-01T14:00:00.000+01:00');
  assert.equal(formatIsoTime(new Date('2026-03-29T00:59:59.999Z')), '2026-03-29T00:59:59.999+00:00');
  assert.equal(formatIsoTime(new Date('2026-03-29T01:00:00.000Z')), '2026-03-29T02:00:00.000+01:00');
});

test('reads the race date from the meeting label and takes the year nearest today', () => {
  assert.deepEqual(raceDateFromMeetingLabel('Ascot 19th Dec', DEC_19_AFTERNOON), {
    year: 2026,
    month: 12,
    day: 19,
  });
  // Listed on 31 December, a meeting on 2 January is next year.
  assert.deepEqual(
    raceDateFromMeetingLabel('Fakenham 2nd Jan', new Date('2026-12-31T10:00:00Z')),
    { year: 2027, month: 1, day: 2 }
  );
  // And the reverse: a 30 December meeting listed on 2 January is last year.
  assert.deepEqual(
    raceDateFromMeetingLabel('Wolverhampton 30th Dec', new Date('2027-01-02T10:00:00Z')),
    { year: 2026, month: 12, day: 30 }
  );
  assert.equal(raceDateFromMeetingLabel('Ascot', DEC_19_AFTERNOON), null);
  assert.equal(raceDateFromMeetingLabel('Ascot 31st Feb', DEC_19_AFTERNOON), null);
});

test('names the meeting folder in lower case with no date', () => {
  assert.equal(meetingFolder('Ascot 19th Dec'), 'ascot');
  assert.equal(meetingFolder('Newcastle (AW) 5th Jan'), 'newcastle-aw');
  assert.equal(meetingFolder('Curragh 3rd Mar'), 'curragh');
  assert.equal(meetingFolder('19th Dec'), null);
});

test('reads the race time as HHMM from the race label', () => {
  assert.equal(raceTimeFromLabel('14:20 3m Grd1 Hrd'), '1420');
  assert.equal(raceTimeFromLabel('12:35 3m Nov Hcap Hrd'), '1235');
  assert.equal(raceTimeFromLabel('9:05 Flat'), null);
  assert.equal(raceTimeFromLabel('Race 3'), null);
  assert.equal(raceTimeFromLabel('25:00 Flat'), null);
});

test('builds the race file path as year/month/day/meeting/racetime.json, zero padded', () => {
  assert.equal(
    raceFilePath({
      dataDir: 'data',
      meeting: 'Ascot 19th Dec',
      race: '14:20 3m Grd1 Hrd',
      now: DEC_19_AFTERNOON,
    }),
    ['data', '2026', '12', '19', 'ascot', '1420.json'].join('/')
  );
  assert.equal(
    raceFilePath({
      dataDir: '/var/races',
      meeting: 'Fakenham 2nd Jan',
      race: '13:00 2m Hcap Chs',
      now: new Date('2026-12-31T10:00:00Z'),
    }),
    '/var/races/2027/01/02/fakenham/1300.json'
  );
});

test('refuses to choose a file when the labels do not give a date, folder or time', () => {
  assert.throws(
    () => raceFilePath({ dataDir: 'data', meeting: 'Ascot', race: '14:20 Flat', now: DEC_19_AFTERNOON }),
    /no date in the meeting name/
  );
  assert.throws(
    () => raceFilePath({ dataDir: 'data', meeting: 'Ascot 19th Dec', race: 'Flat', now: DEC_19_AFTERNOON }),
    /no start time/
  );
});

test('the best offer is the first priced level, or null when a side has none', () => {
  const runner = buildRunner({
    name: 'Feet Of A Dancer',
    backCells: ['5.1 £56', '', '5.3 £24'],
    layCells: [''],
  });
  assert.deepEqual(bestOffer(runner.back), { odds: 5.3, available: 24 });
  assert.equal(bestOffer(runner.lay), null);
  assert.equal(bestOffer([]), null);
});

function market(cells) {
  return buildRunner({ saddleCloth: '5', name: 'Soldier Reeves', ...cells });
}

const T1 = '2026-12-19T14:20:01.000+00:00';
const T2 = '2026-12-19T14:20:09.000+00:00';

test('records a runner the first time it is seen, then only changes to its best back or lay', () => {
  const first = recordChanges(
    new Map(),
    [market({ backCells: ['3.25 £220', '3.3 £814', '3.35 £307'], layCells: ['3.4 £860', '3.5 £2521'] })],
    T1
  );
  assert.deepEqual(first.records, [
    {
      time: T1,
      runner: { saddleCloth: '5', name: 'Soldier Reeves' },
      back: { odds: 3.35, available: 307 },
      lay: { odds: 3.4, available: 860 },
    },
  ]);

  // Nothing changed: no record.
  const same = recordChanges(
    first.state,
    [market({ backCells: ['3.25 £220', '3.3 £814', '3.35 £307'], layCells: ['3.4 £860', '3.5 £2521'] })],
    T2
  );
  assert.deepEqual(same.records, []);

  // A change to the second back level is not the best price: no record.
  const second = recordChanges(
    first.state,
    [market({ backCells: ['3.25 £220', '3.3 £900', '3.35 £307'], layCells: ['3.4 £860', '3.5 £2521'] })],
    T2
  );
  assert.deepEqual(second.records, []);

  // A change to the best back amount is recorded.
  const amount = recordChanges(
    first.state,
    [market({ backCells: ['3.25 £220', '3.3 £814', '3.35 £300'], layCells: ['3.4 £860', '3.5 £2521'] })],
    T2
  );
  assert.equal(amount.records.length, 1);
  assert.deepEqual(amount.records[0].back, { odds: 3.35, available: 300 });
  assert.deepEqual(amount.records[0].lay, { odds: 3.4, available: 860 });
});

test('records a side going empty as null, and a runner missing from the page keeps its state', () => {
  const start = recordChanges(
    new Map(),
    [market({ backCells: ['3.35 £307'], layCells: ['3.4 £860'] }), buildRunner({ name: 'Impose Toi' })],
    T1
  );
  assert.equal(start.records.length, 2);
  assert.deepEqual(start.records[1].back, null);

  const lay = recordChanges(start.state, [market({ backCells: ['3.35 £307'], layCells: [''] })], T2);
  assert.deepEqual(lay.records.map((r) => r.lay), [null]);

  const absent = recordChanges(start.state, [buildRunner({ name: 'Impose Toi' })], T2);
  assert.deepEqual(absent.records, []);
  assert.ok(absent.state.has('5|Soldier Reeves'));
});

test('a runner that moves to another row is not recorded again, but a new runner is', () => {
  const start = recordChanges(new Map(), [market({ backCells: ['3.35 £307'], layCells: ['3.4 £860'] })], T1);
  const reordered = recordChanges(
    start.state,
    [
      buildRunner({ name: 'Impose Toi', saddleCloth: '2', backCells: ['9 £5'], layCells: [''] }),
      market({ backCells: ['3.35 £307'], layCells: ['3.4 £860'] }),
    ],
    T2
  );
  assert.deepEqual(
    reordered.records.map((r) => r.runner.name),
    ['Impose Toi'],
    'only the new runner is recorded'
  );
});

test('reads the last state of each runner from the lines of a race file', () => {
  const text = [
    JSON.stringify({ time: T1, runner: { saddleCloth: '5', name: 'Soldier Reeves' }, back: { odds: 3.35, available: 307 }, lay: null }),
    'this line was cut off mid-write {"time"',
    '',
    JSON.stringify({ time: T2, runner: { saddleCloth: '5', name: 'Soldier Reeves' }, back: { odds: 3.4, available: 500 }, lay: { odds: 3.45, available: 10 } }),
    JSON.stringify({ time: T2, runner: { saddleCloth: '2', name: 'Impose Toi' }, back: null, lay: null }),
    '',
  ].join('\n');
  const state = lastStateFromLines(text);
  assert.equal(state.size, 2);
  assert.deepEqual(state.get('5|Soldier Reeves'), {
    back: { odds: 3.4, available: 500 },
    lay: { odds: 3.45, available: 10 },
  });
  assert.deepEqual(state.get('2|Impose Toi'), { back: null, lay: null });
});

test('formats a change for the console', () => {
  const line = formatChange(
    { meeting: 'Ascot 19th Dec', race: '14:20 3m Grd1 Hrd' },
    {
      time: T2,
      runner: { saddleCloth: '5', name: 'Soldier Reeves' },
      back: { odds: 3.4, available: 500 },
      lay: null,
    }
  );
  assert.equal(
    line,
    `${T2} Ascot 19th Dec, 14:20 3m Grd1 Hrd: 5 Soldier Reeves back 3.4 (500) lay none`
  );
});
