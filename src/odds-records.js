// Pure helpers for the odds change log: where each race's file is, how record
// times are written, and which price changes become records. Nothing here
// touches the browser or the disk.
//
// Race file: <dataDir>/<year>/<month>/<day>/<meeting>/<racetime>.json
// - The date and race time are UK local time (Europe/London), which is the time
//   Betfair shows for GB and IE racing. Year is 4 digits; month and day are 2.
// - The meeting folder is the meeting name in lower case, words joined by
//   hyphens, without the date (Betfair's "Ascot 19th Dec" gives "ascot").
// - The racetime is the start time as HHMM, e.g. "1420" for "14:20 3m Grd1 Hrd".
//
// The file is JSON Lines: one record per line, appended when a best price or
// amount changes. A record is one runner, with its best back and best lay (the
// top of each side's ladder), or null where that side has no offer:
//   {"time":"2026-12-19T14:20:05.123+00:00","runner":{"saddleCloth":"5",
//    "name":"Soldier Reeves"},"back":{"odds":3.35,"available":307},
//    "lay":{"odds":3.4,"available":860}}

import { join } from 'node:path';

export const RACE_TIME_ZONE = 'Europe/London';

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

// "19th Dec" in "Ascot 19th Dec". Betfair gives no year.
const MEETING_DATE =
  /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i;

// "14:20" at the start of "14:20 3m Grd1 Hrd".
const RACE_START = /^(\d{2}):(\d{2})\b/;

const zoneFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: RACE_TIME_ZONE,
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric',
  hourCycle: 'h23',
});

function pad(value, width = 2) {
  return String(value).padStart(width, '0');
}

// Calendar and clock fields of a date in RACE_TIME_ZONE.
function zonedParts(date) {
  const parts = {};
  for (const { type, value } of zoneFormat.formatToParts(date)) {
    parts[type] = Number(value);
  }
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute,
    second: parts.second,
  };
}

// ISO 8601 with milliseconds and the local offset, e.g.
// "2026-12-19T14:20:05.123+00:00" or "2026-07-01T14:00:00.000+01:00".
export function formatIsoTime(date) {
  const p = zonedParts(date);
  const millis = date.getUTCMilliseconds();
  const wholeSecondsMs = date.getTime() - millis;
  const localAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const offsetMinutes = Math.round((localAsUtc - wholeSecondsMs) / 60000);
  const sign = offsetMinutes < 0 ? '-' : '+';
  const absMinutes = Math.abs(offsetMinutes);
  return (
    `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}` +
    `.${pad(millis, 3)}${sign}${pad(Math.floor(absMinutes / 60))}:${pad(absMinutes % 60)}`
  );
}

// The race date from a meeting label such as "Ascot 19th Dec". The label has no
// year, so the year is the one that puts the date nearest to `now`. That handles
// a meeting on 2nd January listed on 31 December. Returns null if there is no
// valid date in the label.
export function raceDateFromMeetingLabel(label, now) {
  const match = MEETING_DATE.exec(label ?? '');
  if (!match) return null;
  const day = Number(match[1]);
  const month = MONTHS[match[2].toLowerCase()];

  const today = zonedParts(now);
  const todayMs = Date.UTC(today.year, today.month - 1, today.day);
  let year = today.year;
  let nearest = Infinity;
  for (const candidate of [today.year - 1, today.year, today.year + 1]) {
    const distance = Math.abs(Date.UTC(candidate, month - 1, day) - todayMs);
    if (distance < nearest) {
      nearest = distance;
      year = candidate;
    }
  }

  // Reject dates such as 31 February, which Date.UTC would roll over.
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return { year, month, day };
}

// "Ascot 19th Dec" -> "ascot". Returns null if nothing is left.
export function meetingFolder(label) {
  const name = (label ?? '')
    .replace(MEETING_DATE, ' ')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return name || null;
}

// "14:20 3m Grd1 Hrd" -> "1420". Returns null if the label has no start time.
export function raceTimeFromLabel(label) {
  const match = RACE_START.exec((label ?? '').trim());
  if (!match) return null;
  if (Number(match[1]) > 23 || Number(match[2]) > 59) return null;
  return `${match[1]}${match[2]}`;
}

// Path of the file for one race. Throws when the meeting or race label does not
// give a date, a folder name or a start time, so nothing is written to a wrong
// place.
export function raceFilePath({ dataDir, meeting, race, now }) {
  const date = raceDateFromMeetingLabel(meeting, now);
  if (!date) throw new Error(`no date in the meeting name "${meeting}"`);
  const folder = meetingFolder(meeting);
  if (!folder) throw new Error(`no meeting name in "${meeting}"`);
  const raceTime = raceTimeFromLabel(race);
  if (!raceTime) throw new Error(`no start time in the race name "${race}"`);
  return join(dataDir, pad(date.year, 4), pad(date.month), pad(date.day), folder, `${raceTime}.json`);
}

// The best level on one side of a ladder, as stored in a record. The ladder is
// already sorted best first and unparsed levels come last (see markets.js).
export function bestOffer(levels) {
  const level = levels.find((item) => item.price !== null);
  return level ? { odds: level.price, available: level.size } : null;
}

// Runners are identified by saddle cloth and name. Betfair can reorder rows by
// price, so the row position is not used.
export function runnerKey(runner) {
  return `${runner.saddleCloth ?? ''}|${runner.name ?? ''}`;
}

function sameOffer(a, b) {
  const x = a ?? null;
  const y = b ?? null;
  if (x === null || y === null) return x === y;
  return x.odds === y.odds && x.available === y.available;
}

// `previous` maps each runner key to its last state, { back, lay }. `runners`
// are the runners on the page now (buildRunner output). Returns the records for
// every runner whose best back or best lay differs from its last state, and the
// new state. A runner seen for the first time always gets a record. A runner
// missing from `runners` keeps its last state.
export function recordChanges(previous, runners, time) {
  const state = new Map(previous);
  const records = [];
  for (const runner of runners) {
    const key = runnerKey(runner);
    const current = { back: bestOffer(runner.back), lay: bestOffer(runner.lay) };
    const last = state.get(key);
    if (last && sameOffer(last.back, current.back) && sameOffer(last.lay, current.lay)) continue;
    state.set(key, current);
    records.push({
      time,
      runner: { saddleCloth: runner.saddleCloth, name: runner.name },
      back: current.back,
      lay: current.lay,
    });
  }
  return { records, state };
}

// The last state of each runner in the text of a race file. Lines that are not
// records are skipped, for example a partly written line after a crash.
export function lastStateFromLines(text) {
  const state = new Map();
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (!record || typeof record !== 'object' || !record.runner) continue;
    state.set(runnerKey(record.runner), { back: record.back ?? null, lay: record.lay ?? null });
  }
  return state;
}

function formatOffer(offer) {
  return offer ? `${offer.odds} (${offer.available})` : 'none';
}

// One line for the console, for a record just written.
export function formatChange(market, record) {
  const runner =
    [record.runner.saddleCloth, record.runner.name].filter(Boolean).join(' ') || '(runner not named)';
  return (
    `${record.time} ${market.meeting}, ${market.race}: ${runner}` +
    ` back ${formatOffer(record.back)} lay ${formatOffer(record.lay)}`
  );
}
